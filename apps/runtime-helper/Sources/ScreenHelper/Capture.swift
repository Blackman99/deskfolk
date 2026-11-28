import AppKit
import CoreGraphics
import CoreVideo
import Foundation
import ScreenCaptureKit

struct CaptureConfig {
  var displayId: UInt32
  var gen: UInt32
  var targetW: Int
  var targetH: Int
  var roiX: Float
  var roiY: Float
  var roiW: Float
  var roiH: Float
  var fps: Int
}

struct CapturedMeta {
  let displayId: UInt32
  let displayW: Int
  let displayH: Int
  let roiX: UInt16
  let roiY: UInt16
  let roiW: UInt16
  let roiH: UInt16
  let isRoi: Bool
  let gen: UInt32
}

/// Checks whether macOS's GUI session is currently locked (login window or screen saver).
func isSessionLocked() -> Bool {
  guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
  if let locked = dict["CGSSessionScreenIsLocked"] as? Bool, locked { return true }
  if let onConsole = dict["kCGSSessionOnConsoleKey"] as? Bool, !onConsole { return true }
  return false
}

/// Live macOS ScreenCaptureKit source: captures one display or a zoomed RoI at up to 60 fps,
/// excluding the system cursor so the phone renders the cursor locally at 0 ms latency.
final class ScreenCaptureSource: NSObject, SCStreamOutput, SCStreamDelegate {
  private let queue = DispatchQueue(label: "com.real-bot.screen.capture")
  private var stream: SCStream?
  private var currentDisplay: SCDisplay?
  private var activeMeta: CapturedMeta?
  private var config: CaptureConfig
  private let onFrame: (CVPixelBuffer, CapturedMeta) -> Void
  private let onStatus: (String, String?) -> Void

  init(
    initial: CaptureConfig,
    onFrame: @escaping (CVPixelBuffer, CapturedMeta) -> Void,
    onStatus: @escaping (String, String?) -> Void
  ) {
    self.config = initial
    self.onFrame = onFrame
    self.onStatus = onStatus
    super.init()
  }

  func start() {
    if !CGPreflightScreenCaptureAccess() {
      onStatus("rfb_only", "no_permission")
      return
    }
    if isSessionLocked() {
      onStatus("rfb_only", "locked")
      return
    }
    onStatus("starting", nil)
    Task {
      await self.openStream()
    }
  }

  func update(config next: CaptureConfig) {
    let displayChanged = next.displayId != self.config.displayId
    self.config = next
    Task {
      if displayChanged || self.stream == nil {
        await self.openStream()
      } else {
        await self.reconfigureStream()
      }
    }
  }

  func stop() {
    let s = stream
    stream = nil
    if let s = s {
      Task {
        try? await s.stopCapture()
      }
    }
  }

  private func openStream() async {
    stop()
    do {
      let shareable = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      let mainId = CGMainDisplayID()
      let chosen: SCDisplay? = if config.displayId != 0 {
        shareable.displays.first(where: { $0.displayID == config.displayId }) ?? shareable.displays.first(where: { $0.displayID == mainId }) ?? shareable.displays.first
      } else {
        shareable.displays.first(where: { $0.displayID == mainId }) ?? shareable.displays.first
      }
      guard let display = chosen else {
        onStatus("rfb_only", "stream_error")
        return
      }
      self.currentDisplay = display
      let filter = SCContentFilter(display: display, excludingWindows: [])
      let (scConfig, meta) = buildStreamConfig(display: display, cfg: config)
      self.activeMeta = meta
      let s = SCStream(filter: filter, configuration: scConfig, delegate: self)
      try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
      try await s.startCapture()
      self.stream = s
      onStatus("video", nil)
    } catch {
      onStatus("rfb_only", CGPreflightScreenCaptureAccess() ? "stream_error" : "no_permission")
    }
  }

  private func reconfigureStream() async {
    guard let s = stream, let display = currentDisplay else { return }
    let (scConfig, meta) = buildStreamConfig(display: display, cfg: config)
    self.activeMeta = meta
    try? await s.updateConfiguration(scConfig)
  }

  private func buildStreamConfig(display: SCDisplay, cfg: CaptureConfig) -> (SCStreamConfiguration, CapturedMeta) {
    let sc = SCStreamConfiguration()
    let mode = CGDisplayCopyDisplayMode(display.displayID)
    let pixW = mode?.pixelWidth ?? display.width
    let pixH = mode?.pixelHeight ?? display.height
    let isRoi = cfg.roiW < 0.995 || cfg.roiH < 0.995 || cfg.roiX > 0.005 || cfg.roiY > 0.005

    let roiX = UInt16(max(0, min(pixW - 1, Int(round(Double(cfg.roiX) * Double(pixW))))))
    let roiY = UInt16(max(0, min(pixH - 1, Int(round(Double(cfg.roiY) * Double(pixH))))))
    let roiW = UInt16(max(2, min(pixW - Int(roiX), Int(round(Double(cfg.roiW) * Double(pixW))))))
    let roiH = UInt16(max(2, min(pixH - Int(roiY), Int(round(Double(cfg.roiH) * Double(pixH))))))

    if isRoi {
      // SCStreamConfiguration.sourceRect is in display points.
      let sx = Double(cfg.roiX) * Double(display.width)
      let sy = Double(cfg.roiY) * Double(display.height)
      let sw = max(16.0, Double(cfg.roiW) * Double(display.width))
      let sh = max(16.0, Double(cfg.roiH) * Double(display.height))
      sc.sourceRect = CGRect(x: sx, y: sy, width: sw, height: sh)
    }

    // Never upscale past native pixels of the captured region, and keep aspect ratio + even dims.
    let srcW = Double(roiW)
    let srcH = Double(roiH)
    let scale = min(1.0, min(Double(cfg.targetW) / max(1, srcW), Double(cfg.targetH) / max(1, srcH)))
    let outW = max(128, min(3840, Int(round(srcW * scale)) & ~1))
    let outH = max(128, min(3840, Int(round(srcH * scale)) & ~1))

    sc.width = outW
    sc.height = outH
    sc.pixelFormat = kCVPixelFormatType_32BGRA
    sc.showsCursor = false
    sc.queueDepth = 3
    sc.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(5, min(60, cfg.fps))))
    sc.scalesToFit = true

    let meta = CapturedMeta(
      displayId: display.displayID,
      displayW: pixW,
      displayH: pixH,
      roiX: roiX,
      roiY: roiY,
      roiW: roiW,
      roiH: roiH,
      isRoi: isRoi,
      gen: cfg.gen
    )
    return (sc, meta)
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen,
          let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer),
          let meta = activeMeta else { return }
    onFrame(pixelBuffer, meta)
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    onStatus("rfb_only", isSessionLocked() ? "locked" : "stream_error")
  }
}

/// Synthetic animated test pattern generator used in debug/CI end-to-end tests so VideoToolbox
/// hardware H.264 encoding and the entire video-v1 pipeline run without Screen Recording TCC.
final class TestPatternSource {
  private let queue = DispatchQueue(label: "com.real-bot.screen.testpattern")
  private var timer: DispatchSourceTimer?
  private var tick: UInt32 = 0
  private var config: CaptureConfig
  private let onFrame: (CVPixelBuffer, CapturedMeta) -> Void
  private let onStatus: (String, String?) -> Void

  init(
    initial: CaptureConfig,
    onFrame: @escaping (CVPixelBuffer, CapturedMeta) -> Void,
    onStatus: @escaping (String, String?) -> Void
  ) {
    self.config = initial
    self.onFrame = onFrame
    self.onStatus = onStatus
  }

  func start() {
    onStatus("video", nil)
    let t = DispatchSource.makeTimerSource(queue: queue)
    t.schedule(deadline: .now(), repeating: .milliseconds(max(16, 1000 / max(1, config.fps))))
    t.setEventHandler { [weak self] in
      self?.emitFrame()
    }
    t.resume()
    self.timer = t
  }

  func update(config next: CaptureConfig) {
    queue.async { [weak self] in
      self?.config = next
    }
  }

  func stop() {
    timer?.cancel()
    timer = nil
  }

  private func emitFrame() {
    let w = max(128, min(1920, config.targetW & ~1))
    let h = max(128, min(1080, config.targetH & ~1))
    var pb: CVPixelBuffer?
    let attrs: [CFString: Any] = [
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
    ]
    guard CVPixelBufferCreate(kCFAllocatorDefault, w, h, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb) == kCVReturnSuccess,
          let pixelBuffer = pb else { return }
    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    if let base = CVPixelBufferGetBaseAddress(pixelBuffer) {
      let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
      let shift = Int(tick * 8) % max(1, w)
      for y in 0..<h {
        let row = base.advanced(by: y * bpr).assumingMemoryBound(to: UInt8.self)
        for x in 0..<w {
          let p = x * 4
          let bar = ((x + shift) * 255) / max(1, w)
          row[p] = UInt8(bar & 0xff)         // B
          row[p + 1] = UInt8((y * 255 / max(1, h)) & 0xff) // G
          row[p + 2] = UInt8(((tick * 13) % 256) & 0xff)   // R
          row[p + 3] = 255
        }
      }
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, [])
    tick &+= 1
    let meta = CapturedMeta(
      displayId: 1,
      displayW: 2560,
      displayH: 1440,
      roiX: 0,
      roiY: 0,
      roiW: 2560,
      roiH: 1440,
      isRoi: false,
      gen: config.gen
    )
    onFrame(pixelBuffer, meta)
  }
}
