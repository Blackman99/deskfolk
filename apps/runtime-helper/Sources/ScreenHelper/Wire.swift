import Darwin
import Foundation

/// Wire framing for `video-v1`: `[type:u8][len:u32be][payload]`.
enum WireType {
  // Downlink: real-bot-screen -> phone
  static let hello: UInt8 = 0x01
  static let status: UInt8 = 0x02
  static let config: UInt8 = 0x03
  static let frame: UInt8 = 0x04
  static let cursorShape: UInt8 = 0x05
  static let cursorPos: UInt8 = 0x06
  static let patch: UInt8 = 0x07

  // Uplink: phone -> real-bot-screen
  static let clientHello: UInt8 = 0x11
  static let ack: UInt8 = 0x12
  static let viewport: UInt8 = 0x13
  static let keyframe: UInt8 = 0x14
  static let stop: UInt8 = 0x15
}

enum UplinkMessage {
  case clientHello(maxWidth: Int, maxHeight: Int)
  case ack(seq: UInt32, decodeMs: UInt16)
  case viewport(ViewportRequest)
  case keyframe(decoderError: Bool)
  case stop
  case unknown
}

struct ViewportRequest {
  let gen: UInt32
  let displayId: UInt32
  let targetW: Int
  let targetH: Int
  let roiX: Float
  let roiY: Float
  let roiW: Float
  let roiH: Float
  let maxBitrateKbps: UInt32
  let maxFps: UInt8
}

struct WireWriter {
  private let fd: Int32
  private let lock = NSLock()

  init(fd: Int32 = STDOUT_FILENO) {
    self.fd = fd
  }

  func send(type: UInt8, payload: Data) {
    var header = [UInt8](repeating: 0, count: 5)
    let len = UInt32(payload.count)
    header[0] = type
    header[1] = UInt8((len >> 24) & 0xff)
    header[2] = UInt8((len >> 16) & 0xff)
    header[3] = UInt8((len >> 8) & 0xff)
    header[4] = UInt8(len & 0xff)

    lock.lock()
    defer { lock.unlock() }
    header.withUnsafeBytes { raw in
      if let base = raw.baseAddress { writeAll(fd, base, 5) }
    }
    if !payload.isEmpty {
      payload.withUnsafeBytes { raw in
        if let base = raw.baseAddress { writeAll(fd, base, payload.count) }
      }
    }
  }

  func sendJSON(type: UInt8, object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
      return
    }
    send(type: type, payload: data)
  }

  func sendConfig(
    codec: UInt8 = 1,
    displayId: UInt32,
    gen: UInt32,
    width: UInt16,
    height: UInt16,
    displayW: UInt16,
    displayH: UInt16,
    colorSpace: UInt8,
    avcC: Data
  ) {
    var data = Data(capacity: 20 + avcC.count)
    data.append(codec)
    appendBE(&data, displayId)
    appendBE(&data, gen)
    appendBE(&data, width)
    appendBE(&data, height)
    appendBE(&data, displayW)
    appendBE(&data, displayH)
    data.append(colorSpace)
    appendBE(&data, UInt16(min(avcC.count, Int(UInt16.max))))
    data.append(avcC)
    send(type: WireType.config, payload: data)
  }

  func sendFrame(
    seq: UInt32,
    gen: UInt32,
    ptsUs: UInt64,
    keyframe: Bool,
    isRoi: Bool,
    roiX: UInt16,
    roiY: UInt16,
    roiW: UInt16,
    roiH: UInt16,
    avccPayload: Data
  ) {
    var data = Data(capacity: 25 + avccPayload.count)
    appendBE(&data, seq)
    appendBE(&data, gen)
    appendBE(&data, ptsUs)
    var flags: UInt8 = 0
    if keyframe { flags |= 1 }
    if isRoi { flags |= 2 }
    data.append(flags)
    appendBE(&data, roiX)
    appendBE(&data, roiY)
    appendBE(&data, roiW)
    appendBE(&data, roiH)
    data.append(avccPayload)
    send(type: WireType.frame, payload: data)
  }

  func sendCursorShape(cursorId: UInt32, w: UInt16, h: UInt16, hotX: UInt16, hotY: UInt16, rgba: Data) {
    var data = Data(capacity: 12 + rgba.count)
    appendBE(&data, cursorId)
    appendBE(&data, w)
    appendBE(&data, h)
    appendBE(&data, hotX)
    appendBE(&data, hotY)
    data.append(rgba)
    send(type: WireType.cursorShape, payload: data)
  }

  func sendCursorPos(cursorId: UInt32, x: UInt16, y: UInt16, visible: Bool, onDisplay: Bool) {
    var data = Data(capacity: 9)
    appendBE(&data, cursorId)
    appendBE(&data, x)
    appendBE(&data, y)
    var flags: UInt8 = 0
    if visible { flags |= 1 }
    if onDisplay { flags |= 2 }
    data.append(flags)
    send(type: WireType.cursorPos, payload: data)
  }

  func sendPatch(gen: UInt32, x: UInt16, y: UInt16, w: UInt16, h: UInt16, fmt: UInt8, payload: Data) {
    var data = Data(capacity: 13 + payload.count)
    appendBE(&data, gen)
    appendBE(&data, x)
    appendBE(&data, y)
    appendBE(&data, w)
    appendBE(&data, h)
    data.append(fmt)
    data.append(payload)
    send(type: WireType.patch, payload: data)
  }
}

func decodeUplink(type: UInt8, payload: [UInt8]) -> UplinkMessage {
  switch type {
  case WireType.clientHello:
    if let obj = (try? JSONSerialization.jsonObject(with: Data(payload))) as? [String: Any] {
      let maxW = (obj["maxWidth"] as? Int) ?? 1920
      let maxH = (obj["maxHeight"] as? Int) ?? 1920
      return .clientHello(maxWidth: max(128, min(3840, maxW)), maxHeight: max(128, min(3840, maxH)))
    }
    return .clientHello(maxWidth: 1920, maxHeight: 1920)
  case WireType.ack:
    guard payload.count >= 6 else { return .unknown }
    return .ack(seq: readBE32(payload, 0), decodeMs: readBE16(payload, 4))
  case WireType.viewport:
    guard payload.count >= 33 else { return .unknown }
    let gen = readBE32(payload, 0)
    let displayId = readBE32(payload, 4)
    let targetW = max(128, min(3840, Int(readBE16(payload, 8))))
    let targetH = max(128, min(3840, Int(readBE16(payload, 10))))
    let rx = clampUnit(readBEF32(payload, 12), fallback: 0)
    let ry = clampUnit(readBEF32(payload, 16), fallback: 0)
    let rw = max(0.05, min(1.0 - rx, clampUnit(readBEF32(payload, 20), fallback: 1)))
    let rh = max(0.05, min(1.0 - ry, clampUnit(readBEF32(payload, 24), fallback: 1)))
    let maxBr = readBE32(payload, 28)
    let maxFps = max(5, min(60, payload[32]))
    return .viewport(ViewportRequest(
      gen: gen,
      displayId: displayId,
      targetW: targetW & ~1,
      targetH: targetH & ~1,
      roiX: rx,
      roiY: ry,
      roiW: rw,
      roiH: rh,
      maxBitrateKbps: maxBr,
      maxFps: maxFps
    ))
  case WireType.keyframe:
    let decoderError = payload.first == 1
    return .keyframe(decoderError: decoderError)
  case WireType.stop:
    return .stop
  default:
    return .unknown
  }
}

func readExactly(_ fd: Int32, _ count: Int) -> [UInt8]? {
  if count == 0 { return [] }
  var buffer = [UInt8](repeating: 0, count: count)
  var filled = 0
  while filled < count {
    let got = buffer.withUnsafeMutableBytes { raw -> Int in
      read(fd, raw.baseAddress!.advanced(by: filled), count - filled)
    }
    if got == 0 { return nil }
    if got < 0 {
      if errno == EINTR { continue }
      return nil
    }
    filled += got
  }
  return buffer
}

func writeAll(_ fd: Int32, _ bytes: UnsafeRawPointer, _ count: Int) {
  var written = 0
  while written < count {
    let put = write(fd, bytes.advanced(by: written), count - written)
    if put <= 0 {
      if put < 0 && errno == EINTR { continue }
      return
    }
    written += put
  }
}

private func appendBE(_ data: inout Data, _ v: UInt16) {
  var be = v.bigEndian
  withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

private func appendBE(_ data: inout Data, _ v: UInt32) {
  var be = v.bigEndian
  withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

private func appendBE(_ data: inout Data, _ v: UInt64) {
  var be = v.bigEndian
  withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

private func readBE16(_ b: [UInt8], _ at: Int) -> UInt16 {
  (UInt16(b[at]) << 8) | UInt16(b[at + 1])
}

private func readBE32(_ b: [UInt8], _ at: Int) -> UInt32 {
  (UInt32(b[at]) << 24) | (UInt32(b[at + 1]) << 16) | (UInt32(b[at + 2]) << 8) | UInt32(b[at + 3])
}

private func readBEF32(_ b: [UInt8], _ at: Int) -> Float {
  Float(bitPattern: readBE32(b, at))
}

private func clampUnit(_ v: Float, fallback: Float) -> Float {
  guard v.isFinite else { return fallback }
  return max(0, min(1, v))
}
