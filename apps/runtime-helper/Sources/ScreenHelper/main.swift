// `real-bot-screen`: macOS ScreenCaptureKit + VideoToolbox hardware HEVC/H.264 encoder for
// Deskfolk's remote screen `video-v1` (in-band `v: 2`) stream.
//
// Speaks length-prefixed binary frames (`[type:u8][len:u32be][payload]`) over stdin/stdout so it
// can be bridged directly by `real-bot-rtc` (WebRTC DataChannel `video`) or by the daemon (second
// Noise tunnel over the relay). Holds no credentials and carries no entitlements.
//
//   real-bot-screen [--mode direct|relay] [--max-bitrate-kbps N] [--max-fps N]
//                   [--codec auto|hevc|h264] [--test-pattern] [--max-frames N] [--check-permission]
import AppKit
import CoreGraphics
import CoreVideo
import Darwin
import Foundation

var mode = "direct"
var maxBitrateKbps: Int = 25_000
var maxFps: Int = 60
var forcedCodec: String = "auto"
var testPattern = false
var checkPermissionOnly = false
var maxTestFrames = 0

var idx = 1
let args = CommandLine.arguments
while idx < args.count {
  switch args[idx] {
  case "--mode":
    idx += 1
    if idx < args.count {
      mode = args[idx]
      if mode == "relay" {
        maxBitrateKbps = min(maxBitrateKbps, 5_000)
        maxFps = min(maxFps, 60)
      }
    }
  case "--max-bitrate-kbps":
    idx += 1
    if idx < args.count, let v = Int(args[idx]) { maxBitrateKbps = max(350, min(35_000, v)) }
  case "--max-fps":
    idx += 1
    if idx < args.count, let v = Int(args[idx]) { maxFps = max(5, min(60, v)) }
  case "--codec":
    idx += 1
    if idx < args.count { forcedCodec = args[idx].lowercased() }
  case "--test-pattern":
    testPattern = true
  case "--max-frames":
    idx += 1
    if idx < args.count, let v = Int(args[idx]) { maxTestFrames = max(0, v) }
  case "--check-permission":
    checkPermissionOnly = true
  default:
    break
  }
  idx += 1
}

if checkPermissionOnly {
  let granted = CGPreflightScreenCaptureAccess()
  let locked = isSessionLocked()
  let json: [String: Any] = ["permission": granted, "locked": locked]
  if let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
  }
  exit(0)
}

signal(SIGPIPE, SIG_IGN)
signal(SIGTERM, SIG_IGN)
signal(SIGHUP, SIG_IGN)

let writer = WireWriter()
let workQueue = DispatchQueue(label: "com.real-bot.screen.main", qos: .userInteractive)

let startNs = DispatchTime.now().uptimeNanoseconds
func nowUs() -> UInt64 {
  (DispatchTime.now().uptimeNanoseconds - startNs) / 1000
}

var currentConfig = CaptureConfig(
  displayId: 0,
  gen: 0,
  targetW: mode == "relay" ? 1440 : 1920,
  targetH: mode == "relay" ? 900 : 1200,
  roiX: 0,
  roiY: 0,
  roiW: 1,
  roiH: 1,
  fps: maxFps,
  showCursor: true
)

var selectedCodec: VideoCodec = forcedCodec == "hevc" ? .hevc : .h264
var captureStarted = false
var seq: UInt32 = 0
var ackedSeq: UInt32 = 0
var forceNextKeyframe = true
var effectiveCeilingBps = maxBitrateKbps * 1000
var currentBitrateBps = (mode == "relay" ? 1_500 : 8_000) * 1000
let minBitrateBps = 400_000
let serverCeilingBps = maxBitrateKbps * 1000
let pipeBackpressureLimit = mode == "relay" ? 192 * 1024 : 1024 * 1024

// RTT-adaptive BDP congestion control state
var sentAtUs: [UInt32: UInt64] = [:]
var minRttMs: Double = mode == "relay" ? 40.0 : 8.0
var srttMs: Double = mode == "relay" ? 50.0 : 12.0
var lastDecodeMs: Double = 4.0
var lastBackoffAtUs: UInt64 = 0
var healthyAcks: Int = 0
var framesEncodedInWindow: Int = 0
var framesDroppedInWindow: Int = 0

// Pending latest-frame slot so the final frame before SCStream goes idle is NEVER lost.
var pendingFrame: (CVPixelBuffer, CapturedMeta)? = nil
var lastMeta: CapturedMeta?
var lastPixelBuffer: CVPixelBuffer?
var lastSentSeq: UInt32 = 0
var idlePatchTimer: DispatchSourceTimer?
var encodedCount = 0

func allowedInFlightFrames() -> UInt32 {
  let bdp = Int(ceil(((srttMs + lastDecodeMs) / 1000.0) * Double(max(10, currentConfig.fps))))
  let floorLimit = mode == "relay" ? 3 : 4
  return UInt32(max(floorLimit, min(16, bdp + 2)))
}

func canSendNow() -> Bool {
  let inFlight = seq &- ackedSeq
  return inFlight < allowedInFlightFrames() && writer.pendingBytes < pipeBackpressureLimit
}

let encoder = HardwareEncoder { encoded in
  workQueue.async {
    let meta = encoded.meta
    if let desc = encoded.description {
      writer.sendConfig(
        codec: encoded.codec.wireByte,
        displayId: meta.displayId,
        gen: meta.gen,
        width: UInt16(min(encoded.width, Int(UInt16.max))),
        height: UInt16(min(encoded.height, Int(UInt16.max))),
        displayW: UInt16(min(meta.displayW, Int(UInt16.max))),
        displayH: UInt16(min(meta.displayH, Int(UInt16.max))),
        colorSpace: 1, // sRGB
        description: desc
      )
    }
    seq &+= 1
    let thisSeq = seq
    sentAtUs[thisSeq] = nowUs()
    if sentAtUs.count > 128 {
      let cutoff = thisSeq &- 128
      sentAtUs = sentAtUs.filter { $0.key > cutoff || (thisSeq < 128 && $0.key > UInt32.max - 128) }
    }
    writer.sendFrame(
      seq: thisSeq,
      gen: meta.gen,
      ptsUs: encoded.ptsUs,
      keyframe: encoded.keyframe,
      isRoi: meta.isRoi,
      roiX: meta.roiX,
      roiY: meta.roiY,
      roiW: meta.roiW,
      roiH: meta.roiH,
      payload: encoded.payload
    )
    lastSentSeq = thisSeq
    framesEncodedInWindow += 1
    encodedCount += 1
    if maxTestFrames > 0 && encodedCount >= maxTestFrames {
      writer.flushSync()
      exit(0)
    }
  }
}

func maybeBackoffBitrate(reason: String) {
  let now = nowUs()
  if now &- lastBackoffAtUs < 250_000 { return }
  lastBackoffAtUs = now
  healthyAcks = 0
  let reduced = max(minBitrateBps, currentBitrateBps * 85 / 100)
  if reduced != currentBitrateBps {
    currentBitrateBps = reduced
    encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
  }
  _ = reason
}

func scheduleIdlePatch() {
  idlePatchTimer?.cancel()
  let t = DispatchSource.makeTimerSource(queue: workQueue)
  t.schedule(deadline: .now() + .milliseconds(220))
  t.setEventHandler {
    guard let pb = lastPixelBuffer, let meta = lastMeta else { return }
    let inFlight = seq &- ackedSeq
    guard inFlight <= 2 && writer.pendingBytes < pipeBackpressureLimit / 2 else { return }
    let maxBytes = mode == "relay" ? 260_000 : 1_200_000
    if let png = encodePngPatch(from: pb), png.count <= maxBytes {
      writer.sendPatch(
        gen: meta.gen,
        afterSeq: lastSentSeq,
        x: meta.roiX,
        y: meta.roiY,
        w: meta.roiW,
        h: meta.roiH,
        fmt: 1,
        payload: png
      )
    } else {
      // Fallback for busy screens whose PNG exceeds budget: send a fresh high-bitrate refinement frame.
      let w = CVPixelBufferGetWidth(pb)
      let h = CVPixelBufferGetHeight(pb)
      if encoder.configure(codec: selectedCodec, width: w, height: h, bitrateBps: effectiveCeilingBps, fps: currentConfig.fps) {
        encoder.encode(pixelBuffer: pb, meta: meta, ptsUs: nowUs(), forceKeyframe: false)
      }
    }
  }
  t.resume()
  idlePatchTimer = t
}

func submitFrameToEncoder(_ pixelBuffer: CVPixelBuffer, _ meta: CapturedMeta) {
  let w = CVPixelBufferGetWidth(pixelBuffer)
  let h = CVPixelBufferGetHeight(pixelBuffer)
  var configured = encoder.configure(codec: selectedCodec, width: w, height: h, bitrateBps: currentBitrateBps, fps: currentConfig.fps)
  if !configured && selectedCodec == .hevc {
    selectedCodec = .h264
    configured = encoder.configure(codec: .h264, width: w, height: h, bitrateBps: currentBitrateBps, fps: currentConfig.fps)
  }
  guard configured else { return }
  lastMeta = meta
  lastPixelBuffer = pixelBuffer
  let kf = forceNextKeyframe
  forceNextKeyframe = false
  encoder.encode(pixelBuffer: pixelBuffer, meta: meta, ptsUs: nowUs(), forceKeyframe: kf)
  scheduleIdlePatch()
}

func handleCapturedFrame(_ pixelBuffer: CVPixelBuffer, _ meta: CapturedMeta) {
  workQueue.async {
    if !canSendNow() && !forceNextKeyframe {
      // Never lose the latest screen state: keep one pending frame to flush as soon as ACK arrives.
      if pendingFrame != nil { framesDroppedInWindow += 1 }
      pendingFrame = (pixelBuffer, meta)
      if writer.pendingBytes >= pipeBackpressureLimit {
        maybeBackoffBitrate(reason: "pipe")
      }
      return
    }
    pendingFrame = nil
    submitFrameToEncoder(pixelBuffer, meta)
  }
}

func drainPendingIfReady() {
  guard let (pb, meta) = pendingFrame, canSendNow() else { return }
  pendingFrame = nil
  submitFrameToEncoder(pb, meta)
}

func sendStatus(_ state: String, _ reason: String?) {
  var body: [String: Any] = ["state": state]
  if let reason = reason { body["reason"] = reason }
  writer.sendJSON(type: WireType.status, object: body)
}

let liveSource: ScreenCaptureSource? = testPattern
  ? nil
  : ScreenCaptureSource(initial: currentConfig, onFrame: handleCapturedFrame, onStatus: sendStatus)
let patternSource: TestPatternSource? = testPattern
  ? TestPatternSource(initial: currentConfig, onFrame: handleCapturedFrame, onStatus: sendStatus)
  : nil

func startCaptureOnce() {
  guard !captureStarted else { return }
  captureStarted = true
  if testPattern {
    patternSource?.start()
  } else {
    liveSource?.start()
  }
}

func applyViewport(_ vp: ViewportRequest, forceKey: Bool) {
  let prevTargetW = currentConfig.targetW
  let prevTargetH = currentConfig.targetH
  let prevDisplay = currentConfig.displayId
  effectiveCeilingBps = vp.maxBitrateKbps > 0
    ? min(serverCeilingBps, max(minBitrateBps, Int(vp.maxBitrateKbps) * 1000))
    : serverCeilingBps
  currentBitrateBps = min(currentBitrateBps, effectiveCeilingBps)
  // If client raises ceiling (e.g. direct P2P confirmed), bump smoothly instead of staying throttled.
  if currentBitrateBps < effectiveCeilingBps / 2 && writer.pendingBytes < pipeBackpressureLimit / 4 {
    currentBitrateBps = min(effectiveCeilingBps, max(currentBitrateBps, effectiveCeilingBps * 2 / 3))
  }
  currentConfig = CaptureConfig(
    displayId: vp.displayId,
    gen: vp.gen,
    targetW: vp.targetW,
    targetH: vp.targetH,
    roiX: vp.roiX,
    roiY: vp.roiY,
    roiW: vp.roiW,
    roiH: vp.roiH,
    fps: min(maxFps, Int(vp.maxFps)),
    showCursor: vp.showCursor
  )
  // Only force a keyframe when dimensions/display actually change; panning/zooming with stable
  // output size keeps the P-frame chain intact with zero visual pulse!
  if forceKey || prevTargetW != vp.targetW || prevTargetH != vp.targetH || prevDisplay != vp.displayId {
    forceNextKeyframe = true
  }
  encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
  if captureStarted {
    liveSource?.update(config: currentConfig)
    patternSource?.update(config: currentConfig)
  } else {
    liveSource?.setInitialConfig(currentConfig)
    patternSource?.setInitialConfig(currentConfig)
    startCaptureOnce()
  }
}

func shutdown() -> Never {
  liveSource?.stop()
  patternSource?.stop()
  encoder.teardown()
  exit(0)
}

let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
termSource.setEventHandler { shutdown() }
termSource.resume()
let hupSource = DispatchSource.makeSignalSource(signal: SIGHUP, queue: .global())
hupSource.setEventHandler { shutdown() }
hupSource.resume()

if !testPattern {
  let center = DistributedNotificationCenter.default()
  center.addObserver(forName: NSNotification.Name("com.apple.screenIsLocked"), object: nil, queue: nil) { _ in
    workQueue.async {
      liveSource?.stop()
      sendStatus("rfb_only", "locked")
    }
  }
  center.addObserver(forName: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil, queue: nil) { _ in
    workQueue.async {
      forceNextKeyframe = true
      liveSource?.start()
    }
  }
}

// Announce v2 capabilities (HEVC + H.264) and wait briefly (300ms) for CLIENT_HELLO + initial
// viewport so frame 1 captures the exact right display, DPR resolution, codec, and cursor mode.
let advertisedCodecs = forcedCodec == "h264" ? ["h264"] : ["hevc", "h264"]
writer.sendJSON(type: WireType.hello, object: [
  "v": 2,
  "codecs": advertisedCodecs,
  "host": "mac",
  "mode": mode,
  "maxWidth": 3840,
  "maxHeight": 2160,
])

if testPattern {
  startCaptureOnce()
} else {
  workQueue.asyncAfter(deadline: .now() + .milliseconds(300)) {
    startCaptureOnce()
  }
}

// 1 Hz telemetry stream so the phone HUD displays real codec, fps, bitrate, RTT, and drops.
let statsTimer = DispatchSource.makeTimerSource(queue: workQueue)
statsTimer.schedule(deadline: .now() + .seconds(1), repeating: .seconds(1))
statsTimer.setEventHandler {
  guard captureStarted else { return }
  let inFlight = seq &- ackedSeq
  writer.sendJSON(type: WireType.stats, object: [
    "fps": framesEncodedInWindow,
    "dropped": framesDroppedInWindow,
    "bitrateKbps": currentBitrateBps / 1000,
    "inFlight": Int(inFlight),
    "rttMs": Int(round(srttMs)),
    "codec": selectedCodec.rawValue,
    "width": encoder.width,
    "height": encoder.height,
    "mode": mode,
    "pendingKB": writer.pendingBytes / 1024,
  ])
  framesEncodedInWindow = 0
  framesDroppedInWindow = 0
  // Gently decay minRtt upward over time so route changes don't look like permanent queue buildup.
  minRttMs = min(srttMs, minRttMs + 1.0)
}
statsTimer.resume()

// Lightweight cursor position polling when trackpad mode hides Mac's system cursor.
var lastCursorX: UInt16 = 0
var lastCursorY: UInt16 = 0
var lastCursorVisible = false
let cursorTimer = DispatchSource.makeTimerSource(queue: workQueue)
if !testPattern {
  cursorTimer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(33))
  cursorTimer.setEventHandler {
    guard !currentConfig.showCursor, let meta = lastMeta, let loc = CGEvent(source: nil)?.location else { return }
    let bounds = CGDisplayBounds(meta.displayId)
    let onDisplay = bounds.contains(loc)
    let scaleX = bounds.width > 0 ? Double(meta.displayW) / bounds.width : 1.0
    let scaleY = bounds.height > 0 ? Double(meta.displayH) / bounds.height : 1.0
    let px = UInt16(max(0, min(meta.displayW - 1, Int(round((loc.x - bounds.origin.x) * scaleX)))))
    let py = UInt16(max(0, min(meta.displayH - 1, Int(round((loc.y - bounds.origin.y) * scaleY)))))
    let visible = onDisplay
    if px != lastCursorX || py != lastCursorY || visible != lastCursorVisible {
      lastCursorX = px
      lastCursorY = py
      lastCursorVisible = visible
      writer.sendCursorPos(cursorId: 0, x: px, y: py, visible: visible, onDisplay: onDisplay)
    }
  }
  cursorTimer.resume()
}

// Read uplink control frames from stdin until EOF or STOP.
let stdinQueue = DispatchQueue(label: "com.real-bot.screen.stdin")
stdinQueue.async {
  while true {
    guard let header = readExactly(STDIN_FILENO, 5) else { break }
    let type = header[0]
    let len = Int(header[1]) << 24 | Int(header[2]) << 16 | Int(header[3]) << 8 | Int(header[4])
    if len > 64 * 1024 { break }
    guard let payload = readExactly(STDIN_FILENO, len) else { break }
    let msg = decodeUplink(type: type, payload: payload)
    workQueue.async {
      switch msg {
      case .clientHello(let hello):
        if hello.version < 2 {
          sendStatus("rfb_only", "version_mismatch")
          writer.flushSync()
          shutdown()
        }
        if forcedCodec == "auto" {
          selectedCodec = hello.codecs.contains("hevc") ? .hevc : .h264
        }
        forceNextKeyframe = true
        if let vp = hello.initialViewport {
          applyViewport(vp, forceKey: true)
        } else {
          startCaptureOnce()
        }
      case .ack(let ackSeq, let decodeMs):
        if ackSeq > ackedSeq { ackedSeq = ackSeq }
        if decodeMs > 0 { lastDecodeMs = lastDecodeMs * 0.7 + Double(decodeMs) * 0.3 }
        if let sentUs = sentAtUs.removeValue(forKey: ackSeq) {
          let sampleRtt = max(1.0, Double(nowUs() &- sentUs) / 1000.0)
          minRttMs = min(minRttMs, sampleRtt)
          srttMs = srttMs * 0.8 + sampleRtt * 0.2
          let queueDelayMs = max(0.0, sampleRtt - minRttMs)
          if queueDelayMs > 40.0 || writer.pendingBytes >= pipeBackpressureLimit {
            maybeBackoffBitrate(reason: "queue")
          } else {
            healthyAcks += 1
            if healthyAcks >= 6 {
              healthyAcks = 0
              let step = mode == "relay" ? 200_000 : 750_000
              let bumped = min(effectiveCeilingBps, currentBitrateBps + step)
              if bumped != currentBitrateBps {
                currentBitrateBps = bumped
                encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
              }
            }
          }
        }
        drainPendingIfReady()
      case .viewport(let vp):
        applyViewport(vp, forceKey: false)
      case .keyframe:
        forceNextKeyframe = true
        if let pb = lastPixelBuffer, let meta = lastMeta {
          submitFrameToEncoder(pb, meta)
        }
      case .stop:
        shutdown()
      case .unknown:
        break
      }
    }
  }
  shutdown()
}

RunLoop.main.run()
