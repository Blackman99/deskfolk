import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import VideoToolbox

struct EncodedFrame {
  let ptsUs: UInt64
  let keyframe: Bool
  let avcC: Data?
  let payload: Data
}

/// Hardware low-latency H.264 encoder backed by Apple VideoToolbox (`VTCompressionSession`).
/// Zero B-frames, real-time mode, dynamic bitrate updates, and AVCC `avcC` extraction for WebCodecs.
final class HardwareEncoder {
  private var session: VTCompressionSession?
  private(set) var width: Int = 0
  private(set) var height: Int = 0
  private var bitrateBps: Int = 4_000_000
  private var fps: Int = 60
  private var lastAvcC: Data?
  private let onEncoded: (EncodedFrame) -> Void

  init(onEncoded: @escaping (EncodedFrame) -> Void) {
    self.onEncoded = onEncoded
  }

  deinit {
    teardown()
  }

  func configure(width: Int, height: Int, bitrateBps: Int, fps: Int) -> Bool {
    let evenW = max(128, min(3840, width & ~1))
    let evenH = max(128, min(3840, height & ~1))
    if session != nil && self.width == evenW && self.height == evenH {
      updateRate(bitrateBps: bitrateBps, fps: fps)
      return true
    }
    teardown()
    self.width = evenW
    self.height = evenH
    self.bitrateBps = max(300_000, bitrateBps)
    self.fps = max(5, min(60, fps))
    self.lastAvcC = nil

    var created: VTCompressionSession?
    let encoderSpec: [CFString: Any] = [
      kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true,
    ]
    let status = VTCompressionSessionCreate(
      allocator: kCFAllocatorDefault,
      width: Int32(evenW),
      height: Int32(evenH),
      codecType: kCMVideoCodecType_H264,
      encoderSpecification: encoderSpec as CFDictionary,
      imageBufferAttributes: nil,
      compressedDataAllocator: nil,
      outputCallback: nil,
      refcon: nil,
      compressionSessionOut: &created
    )
    guard status == noErr, let s = created else {
      FileHandle.standardError.write(Data("real-bot-screen: VTCompressionSessionCreate failed (\(status))\n".utf8))
      return false
    }

    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_High_AutoLevel)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_H264EntropyMode, value: kVTH264EntropyMode_CABAC)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: self.fps * 5))
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 5.0))
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_TransferFunction, value: kCVImageBufferTransferFunction_ITU_R_709_2)
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_YCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    applyRate(s)
    VTCompressionSessionPrepareToEncodeFrames(s)
    self.session = s
    return true
  }

  func updateRate(bitrateBps: Int, fps: Int) {
    let clampedBr = max(300_000, bitrateBps)
    let clampedFps = max(5, min(60, fps))
    if abs(clampedBr - self.bitrateBps) < 100_000 && clampedFps == self.fps { return }
    self.bitrateBps = clampedBr
    self.fps = clampedFps
    if let s = session { applyRate(s) }
  }

  private func applyRate(_ s: VTCompressionSession) {
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrateBps))
    let bytesPerSec = max(50_000, (bitrateBps / 8) * 3 / 2)
    let limits: [NSNumber] = [NSNumber(value: bytesPerSec), NSNumber(value: 1.0)]
    VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: limits as CFArray)
  }

  func encode(pixelBuffer: CVPixelBuffer, ptsUs: UInt64, forceKeyframe: Bool) {
    guard let s = session else { return }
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
      self.handleSample(sb, ptsUs: ptsUs)
    }
    if status != noErr {
      // Drop frame on transient encode failure; caller will request keyframe if needed.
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
    lastAvcC = nil
  }

  private func handleSample(_ sampleBuffer: CMSampleBuffer, ptsUs: UInt64) {
    guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
    var totalLength = 0
    var dataPointer: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(
      dataBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLength, dataPointerOut: &dataPointer
    ) == noErr, let ptr = dataPointer, totalLength > 0 else { return }

    let keyframe = isKeyframe(sampleBuffer)
    var avcCOut: Data? = nil
    if keyframe || lastAvcC == nil {
      if let avcC = extractAvcC(sampleBuffer), avcC != lastAvcC {
        lastAvcC = avcC
        avcCOut = avcC
      }
    }
    let payload = Data(bytes: ptr, count: totalLength)
    onEncoded(EncodedFrame(ptsUs: ptsUs, keyframe: keyframe, avcC: avcCOut, payload: payload))
  }

  private func isKeyframe(_ sb: CMSampleBuffer) -> Bool {
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]],
          let first = attachments.first else { return true }
    let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool ?? false
    return !notSync
  }

  private func extractAvcC(_ sb: CMSampleBuffer) -> Data? {
    guard let fmt = CMSampleBufferGetFormatDescription(sb),
          let atoms = CMFormatDescriptionGetExtension(fmt, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
          let avcC = atoms["avcC"] as? Data else {
      return nil
    }
    return avcC
  }
}

/// Encodes a `CVPixelBuffer` (BGRA) into a crisp lossless PNG patch for static text refinement.
func encodePngPatch(from pixelBuffer: CVPixelBuffer) -> Data? {
  CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
  guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }
  let w = CVPixelBufferGetWidth(pixelBuffer)
  let h = CVPixelBufferGetHeight(pixelBuffer)
  let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
  let colorSpace = CGColorSpaceCreateDeviceRGB()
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
