// `real-bot-screen`: macOS ScreenCaptureKit + VideoToolbox hardware H.264 encoder for Deskfolk's
// remote screen `video-v1` stream.
//
// Speaks length-prefixed binary frames (`[type:u8][len:u32be][payload]`) over stdin/stdout so it
// can be bridged directly by `real-bot-rtc` (WebRTC DataChannel `video`) or by the daemon (second
// Noise tunnel over the relay). Holds no credentials and carries no entitlements.
//
//   real-bot-screen [--mode direct|relay] [--max-bitrate-kbps N] [--max-fps N]
//                   [--test-pattern] [--check-permission]
import AppKit
import CoreGraphics
import CoreVideo
import Darwin
import Foundation

var mode = "direct"
var maxBitrateKbps: Int = 8000
var maxFps: Int = 60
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
        maxBitrateKbps = min(maxBitrateKbps, 1200)
        maxFps = min(maxFps, 30)
      }
    }
  case "--max-bitrate-kbps":
    idx += 1
    if idx < args.count, let v = Int(args[idx]) { maxBitrateKbps = max(300, min(25_000, v)) }
  case "--max-fps":
    idx += 1
    if idx < args.count, let v = Int(args[idx]) { maxFps = max(5, min(60, v)) }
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
let workQueue = DispatchQueue(label: "com.real-bot.screen.main")

let startNs = DispatchTime.now().uptimeNanoseconds
func nowUs() -> UInt64 {
  (DispatchTime.now().uptimeNanoseconds - startNs) / 1000
}

var currentConfig = CaptureConfig(
  displayId: 0,
  gen: 0,
  targetW: mode == "relay" ? 1280 : 1920,
  targetH: mode == "relay" ? 720 : 1200,
  roiX: 0,
  roiY: 0,
  roiW: 1,
  roiH: 1,
  fps: maxFps
)

var seq: UInt32 = 0
var ackedSeq: UInt32 = 0
var forceNextKeyframe = true
var currentBitrateBps = (mode == "relay" ? 900 : 4000) * 1000
let minBitrateBps = 350_000
let ceilingBitrateBps = maxBitrateKbps * 1000
let maxInFlight: UInt32 = mode == "relay" ? 2 : 4
var lastMeta: CapturedMeta?
var lastPixelBuffer: CVPixelBuffer?
var idlePatchTimer: DispatchSourceTimer?
var lastFrameSentAtUs: UInt64 = 0
var encodedCount = 0

let encoder = HardwareEncoder { encoded in
  workQueue.async {
    guard let meta = lastMeta else { return }
    if let avcC = encoded.avcC {
      writer.sendConfig(
        codec: 1,
        displayId: meta.displayId,
        gen: meta.gen,
        width: UInt16(min(encoder.width, Int(UInt16.max))),
        height: UInt16(min(encoder.height, Int(UInt16.max))),
        displayW: UInt16(min(meta.displayW, Int(UInt16.max))),
        displayH: UInt16(min(meta.displayH, Int(UInt16.max))),
        colorSpace: 0,
        avcC: avcC
      )
    }
    seq &+= 1
    writer.sendFrame(
      seq: seq,
      gen: meta.gen,
      ptsUs: encoded.ptsUs,
      keyframe: encoded.keyframe,
      isRoi: meta.isRoi,
      roiX: meta.roiX,
      roiY: meta.roiY,
      roiW: meta.roiW,
      roiH: meta.roiH,
      avccPayload: encoded.payload
    )
    lastFrameSentAtUs = nowUs()
    encodedCount += 1
    if maxTestFrames > 0 && encodedCount >= maxTestFrames {
      exit(0)
    }
  }
}

func scheduleIdlePatch() {
  idlePatchTimer?.cancel()
  guard mode == "direct" else { return }
  let t = DispatchSource.makeTimerSource(queue: workQueue)
  t.schedule(deadline: .now() + .milliseconds(250))
  t.setEventHandler {
    guard let pb = lastPixelBuffer, let meta = lastMeta else { return }
    let inFlight = seq &- ackedSeq
    guard inFlight <= 1 else { return }
    if let png = encodePngPatch(from: pb), png.count <= 1_500_000 {
      writer.sendPatch(
        gen: meta.gen,
        x: meta.roiX,
        y: meta.roiY,
        w: meta.roiW,
        h: meta.roiH,
        fmt: 1,
        payload: png
      )
    }
  }
  t.resume()
  idlePatchTimer = t
}

func handleCapturedFrame(_ pixelBuffer: CVPixelBuffer, _ meta: CapturedMeta) {
  workQueue.async {
    // Drop non-keyframe frames if the link/decoder already has too many frames in flight.
    let inFlight = seq &- ackedSeq
    if inFlight >= maxInFlight && !forceNextKeyframe {
      // Back off bitrate smoothly under congestion.
      let reduced = max(minBitrateBps, currentBitrateBps * 85 / 100)
      if reduced != currentBitrateBps {
        currentBitrateBps = reduced
        encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
      }
      return
    }
    let w = CVPixelBufferGetWidth(pixelBuffer)
    let h = CVPixelBufferGetHeight(pixelBuffer)
    guard encoder.configure(width: w, height: h, bitrateBps: currentBitrateBps, fps: currentConfig.fps) else {
      return
    }
    lastMeta = meta
    lastPixelBuffer = pixelBuffer
    let kf = forceNextKeyframe
    forceNextKeyframe = false
    encoder.encode(pixelBuffer: pixelBuffer, ptsUs: nowUs(), forceKeyframe: kf)
    scheduleIdlePatch()
  }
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

// Watch macOS screen lock / unlock notifications so the phone immediately falls back to RFB at
// the lock screen (where Screen Sharing can type the Mac password) and resumes video on unlock.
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

// Announce capabilities and start capturing.
writer.sendJSON(type: WireType.hello, object: [
  "v": 1,
  "codecs": ["h264"],
  "host": "mac",
  "mode": mode,
  "maxWidth": mode == "relay" ? 1920 : 3840,
  "maxHeight": mode == "relay" ? 1200 : 2160,
])

if testPattern {
  patternSource?.start()
} else {
  liveSource?.start()
}

// Cursor position & shape polling (lightweight, 30 Hz when live video is active).
var lastCursorX: UInt16 = 0
var lastCursorY: UInt16 = 0
var lastCursorVisible = false
let cursorTimer = DispatchSource.makeTimerSource(queue: workQueue)
if !testPattern {
  cursorTimer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(33))
  cursorTimer.setEventHandler {
    guard let meta = lastMeta, let loc = CGEvent(source: nil)?.location else { return }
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
      case .clientHello:
        forceNextKeyframe = true
      case .ack(let ackSeq, let decodeMs):
        if ackSeq > ackedSeq { ackedSeq = ackSeq }
        let inFlight = seq &- ackedSeq
        if inFlight <= 1 && decodeMs < 18 {
          // Gently probe upward toward ceiling when decoder and link have headroom.
          let bumped = min(ceilingBitrateBps, currentBitrateBps + 250_000)
          if bumped != currentBitrateBps {
            currentBitrateBps = bumped
            encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
          }
        }
      case .viewport(let vp):
        let effectiveBitrate = vp.maxBitrateKbps > 0
          ? min(ceilingBitrateBps, max(minBitrateBps, Int(vp.maxBitrateKbps) * 1000))
          : ceilingBitrateBps
        currentBitrateBps = min(currentBitrateBps, effectiveBitrate)
        currentConfig = CaptureConfig(
          displayId: vp.displayId,
          gen: vp.gen,
          targetW: vp.targetW,
          targetH: vp.targetH,
          roiX: vp.roiX,
          roiY: vp.roiY,
          roiW: vp.roiW,
          roiH: vp.roiH,
          fps: min(maxFps, Int(vp.maxFps))
        )
        forceNextKeyframe = true
        encoder.updateRate(bitrateBps: currentBitrateBps, fps: currentConfig.fps)
        liveSource?.update(config: currentConfig)
        patternSource?.update(config: currentConfig)
      case .keyframe:
        forceNextKeyframe = true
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
