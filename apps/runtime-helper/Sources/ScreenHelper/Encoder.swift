import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import VideoToolbox

enum VideoCodec: String {
  case h264
  case hevc

  var wireByte: UInt8 {
    switch self {
    case .h264: return 1
    case .hevc: return 2
    }
  }

  var cmType: CMVideoCodecType {
    switch self {
    case .h264: return kCMVideoCodecType_H264
    case .hevc: return kCMVideoCodecType_HEVC
    }
  }

  var atomKey: String {
    switch self {
    case .h264: return "avcC"
    case .hevc: return "hvcC"
    }
  }
}

struct EncodedFrame {
  let codec: VideoCodec
  let width: Int
  let height: Int
  let meta: CapturedMeta
  let ptsUs: UInt64
  let keyframe: Bool
  let description: Data?
  let payload: Data
}

/// Hardware low-latency HEVC / H.264 encoder backed by Apple VideoToolbox (`VTCompressionSession`).
/// Zero B-frames, infinite GOP (keyframes only on demand), closed GOP for HEVC, sRGB transfer
/// signaling, dynamic bitrate updates, and per-frame metadata binding (no zoom/pan race).
final class HardwareEncoder {
  private var session: VTCompressionSession?
  private(set) var codec: VideoCodec = .h264
  private(set) var width: Int = 0
  private(set) var height: Int = 0
  private var bitrateBps: Int = 8_000_000
  private var fps: Int = 60
  private var lastDescription: Data?
  private let onEncoded: (EncodedFrame) -> Void

  init(onEncoded: @escaping (EncodedFrame) -> Void) {
    self.onEncoded = onEncoded
  }

  deinit {
    teardown()
  }

  func configure(codec: VideoCodec, width: Int, height: Int, bitrateBps: Int, fps: Int) -> Bool {
    let evenW = max(128, min(3840, width & ~1))
    let evenH = max(128, min(3840, height & ~1))
    if session != nil && self.codec == codec && self.width == evenW && self.height == evenH {
      updateRate(bitrateBps: bitrateBps, fps: fps)
      return true
    }
    teardown()
    self.codec = codec
    self.width = evenW
    self.height = evenH
    self.bitrateBps = max(350_000, bitrateBps)
    self.fps = max(5, min(60, fps))
    self.lastDescription = nil

    var created: VTCompressionSession?
    // Try requiring hardware + low-latency rate control first; fall back cleanly if unsupported.
    let specs: [[CFString: Any]] = [
      [
        kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
        kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true,
      ],
      [
        kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
      ],
      [
        kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true,
      ],
    ]
    var lastStatus: OSStatus = noErr
    for spec in specs {
      let status = VTCompressionSessionCreate(
        allocator: kCFAllocatorDefault,
        width: Int32(evenW),
        height: Int32(evenH),
        codecType: codec.cmType,
        encoderSpecification: spec as CFDictionary,
        imageBufferAttributes: nil,
        compressedDataAllocator: nil,
        outputCallback: nil,
        refcon: nil,
        compressionSessionOut: &created
      )
      lastStatus = status
      if status == noErr, created != nil { break }
      created = nil
    }
    guard let s = created else {
      FileHandle.standardError.write(Data("real-bot-screen: VTCompressionSessionCreate(\(codec.rawValue)) failed (\(lastStatus))\n".utf8))
      return false
    }

    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 1))
    // Infinite GOP: reliable ordered transport never needs periodic keyframes (which cause visual
    // pulsing). Keyframes are emitted on startup, config change, or explicit client recovery.
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: 0))
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 0.0))

    switch codec {
    case .h264:
      VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_High_AutoLevel)
      VTSessionSetProperty(s, key: kVTCompressionPropertyKey_H264EntropyMode, value: kVTH264EntropyMode_CABAC)
    case .hevc:
      VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_HEVC_Main_AutoLevel)
      // HEVC defaults AllowOpenGOP to true; disable so every sync frame is independently decodable.
      VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowOpenGOP, value: kCFBooleanFalse)
    }

    // Match SCStreamConfiguration.colorSpaceName = CGColorSpace.sRGB end to end.
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_TransferFunction, value: kCVImageBufferTransferFunction_sRGB)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_YCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    applyRate(s)
    VTCompressionSessionPrepareToEncodeFrames(s)
    self.session = s
    return true
  }

  func updateRate(bitrateBps: Int, fps: Int) {
    let clampedBr = max(350_000, bitrateBps)
    let clampedFps = max(5, min(60, fps))
    if abs(clampedBr - self.bitrateBps) < 120_000 && clampedFps == self.fps { return }
    self.bitrateBps = clampedBr
    self.fps = clampedFps
    if let s = session { applyRate(s) }
  }

  private func applyRate(_ s: VTCompressionSession) {
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrateBps))
    let bytesPerSec = max(64_000, (bitrateBps / 8) * 3 / 2)
    let limits: [NSNumber] = [NSNumber(value: bytesPerSec), NSNumber(value: 1.0)]
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: limits as CFArray)
  }

  func encode(pixelBuffer: CVPixelBuffer, meta: CapturedMeta, ptsUs: UInt64, forceKeyframe: Bool) {
    guard let s = session else { return }
    let activeCodec = self.codec
    let activeW = self.width
    let activeH = self.height
    let pts = CMTime(value: Int64(ptsUs), timescale: 1_000_000)
    let props: CFDictionary? = forceKeyframe
      ? ([kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary)
      : nil
    let status = VTCompressionSessionEncodeFrame(
      s,
      imageBuffer: pixelBuffer,
      presentationTimeStamp: pts,
      duration: .invalid,
      frameProperties: props,
      infoFlagsOut: nil
    ) { [weak self] status, _, sampleBuffer in
      guard let self = self, status == noErr, let sb = sampleBuffer else { return }
      self.handleSample(sb, codec: activeCodec, width: activeW, height: activeH, meta: meta, ptsUs: ptsUs)
    }
    if status != noErr {
      // Transient drop; client or next keyframe recovers.
    }
  }

  func flushSync() {
    if let s = session {
      VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
    }
  }

  func teardown() {
    if let s = session {
      VTCompressionSessionInvalidate(s)
      session = nil
    }
    width = 0
    height = 0
    lastDescription = nil
  }

  private func handleSample(
    _ sampleBuffer: CMSampleBuffer,
    codec: VideoCodec,
    width: Int,
    height: Int,
    meta: CapturedMeta,
    ptsUs: UInt64
  ) {
    guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
    var totalLength = 0
    var dataPointer: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(
      dataBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLength, dataPointerOut: &dataPointer
    ) == noErr, let ptr = dataPointer, totalLength > 0 else { return }

    let keyframe = isKeyframe(sampleBuffer)
    var descOut: Data? = nil
    if keyframe || lastDescription == nil {
      if let desc = extractDescription(sampleBuffer, atomKey: codec.atomKey), desc != lastDescription {
        lastDescription = desc
        descOut = desc
      }
    }
    let payload = Data(bytes: ptr, count: totalLength)
    onEncoded(EncodedFrame(
      codec: codec,
      width: width,
      height: height,
      meta: meta,
      ptsUs: ptsUs,
      keyframe: keyframe,
      description: descOut,
      payload: payload
    ))
  }

  private func isKeyframe(_ sb: CMSampleBuffer) -> Bool {
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]],
          let first = attachments.first else { return true }
    let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool ?? false
    return !notSync
  }

  private func extractDescription(_ sb: CMSampleBuffer, atomKey: String) -> Data? {
    guard let fmt = CMSampleBufferGetFormatDescription(sb),
          let atoms = CMFormatDescriptionGetExtension(fmt, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
          let box = atoms[atomKey] as? Data else {
      return nil
    }
    return box
  }
}

/// Encodes a `CVPixelBuffer` (BGRA sRGB) into a crisp lossless PNG patch for static text refinement.
func encodePngPatch(from pixelBuffer: CVPixelBuffer) -> Data? {
  CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
  guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }
  let w = CVPixelBufferGetWidth(pixelBuffer)
  let h = CVPixelBufferGetHeight(pixelBuffer)
  let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
  let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
  guard let ctx = CGContext(
    data: base, width: w, height: h, bitsPerComponent: 8, bytesPerRow: bpr, space: colorSpace, bitmapInfo: bitmapInfo.rawValue
  ), let cgImage = ctx.makeImage() else { return nil }
  let out = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, UTType.png.identifier as CFString, 1, nil) else {
    return nil
  }
  CGImageDestinationAddImage(dest, cgImage, nil)
  guard CGImageDestinationFinalize(dest) else { return nil }
  return out as Data
}
