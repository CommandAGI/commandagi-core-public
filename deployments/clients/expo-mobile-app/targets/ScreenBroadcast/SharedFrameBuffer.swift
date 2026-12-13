import Foundation

/// Zero-copy IPC frame buffer shared between the ReplayKit Broadcast Upload Extension (writer) and the
/// main app / this Expo module (reader), via an mmap'd file in the App Group container.
///
/// Layout: a 64-byte header (magic, seq, w/h, bytesPerRow, timestamp, burstMode) followed by one BGRA
/// buffer. The extension memcpy's each frame and bumps `sequence` last (a single writer, MAP_SHARED
/// coherent pages — no lock needed for the reader to see a complete frame). Ported from the reference
/// design in command-agi-gamma. **This file is duplicated in the broadcast extension target
/// (targets/ScreenBroadcast/SharedFrameBuffer.swift) — keep the two byte-for-byte identical.**
final class SharedFrameBuffer {
  struct Header {
    var magic: UInt32
    var version: UInt32
    var sequence: UInt64
    var width: UInt32
    var height: UInt32
    var bytesPerRow: UInt32
    var bytesPerPixel: UInt32
    var timestamp: UInt64
    var burstMode: UInt32
    var _reserved: UInt32
  }

  static let headerSize = 64
  static let magic: UInt32 = 0x4652_414D  // "FRAM"
  static let currentVersion: UInt32 = 1

  // Keep in sync with the extension + the App Group added by plugins/withScreenBroadcast.js.
  static let appGroupID = "group.com.commandagi.mobile.screencapture"
  static let fileName = "shared_frame_buffer"
  static let broadcastingKey = "isBroadcasting"

  static let maxWidth = 960
  static let maxHeight = 2100
  static let maxBufferSize = maxWidth * maxHeight * 4
  static let totalFileSize = headerSize + maxBufferSize

  private var mappedPtr: UnsafeMutableRawPointer?
  private var mappedSize = 0
  private var fileDescriptor: Int32 = -1

  var isMapped: Bool { mappedPtr != nil }

  deinit { unmap() }

  /// Open (or create) the shared file in the App Group container and mmap it.
  func map() -> Bool {
    guard mappedPtr == nil else { return true }
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupID)
    else { return false }
    let path = container.appendingPathComponent(Self.fileName).path
    let fd = open(path, O_RDWR | O_CREAT, 0o666)
    guard fd >= 0 else { return false }
    if ftruncate(fd, off_t(Self.totalFileSize)) != 0 {
      close(fd)
      return false
    }
    let ptr = mmap(nil, Self.totalFileSize, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
    guard ptr != MAP_FAILED else {
      close(fd)
      return false
    }
    fileDescriptor = fd
    mappedPtr = ptr
    mappedSize = Self.totalFileSize
    return true
  }

  func unmap() {
    if let ptr = mappedPtr { munmap(ptr, mappedSize); mappedPtr = nil }
    if fileDescriptor >= 0 { close(fileDescriptor); fileDescriptor = -1 }
  }

  private var headerPtr: UnsafeMutablePointer<Header>? { mappedPtr?.assumingMemoryBound(to: Header.self) }
  var sequence: UInt64 { headerPtr?.pointee.sequence ?? 0 }
  var burstMode: Bool {
    get { headerPtr?.pointee.burstMode == 1 }
    set { headerPtr?.pointee.burstMode = newValue ? 1 : 0 }
  }

  // ── writer (extension) ──────────────────────────────────────────────────
  func write(pixelData: UnsafeRawPointer, width: Int, height: Int, bytesPerRow: Int, timestamp: UInt64) {
    guard let base = mappedPtr, let header = headerPtr else { return }
    guard width <= Self.maxWidth, height <= Self.maxHeight else { return }
    let dstBytesPerRow = width * 4
    guard height * dstBytesPerRow <= Self.maxBufferSize else { return }
    let seq = header.pointee.sequence
    let dst = base.advanced(by: Self.headerSize)
    for row in 0..<height {
      memcpy(dst.advanced(by: row * dstBytesPerRow), pixelData.advanced(by: row * bytesPerRow), dstBytesPerRow)
    }
    header.pointee.width = UInt32(width)
    header.pointee.height = UInt32(height)
    header.pointee.bytesPerRow = UInt32(dstBytesPerRow)
    header.pointee.bytesPerPixel = 4
    header.pointee.timestamp = timestamp
    header.pointee.magic = Self.magic
    header.pointee.version = Self.currentVersion
    header.pointee.sequence = seq &+ 1  // bump last — memory barrier for the reader
  }

  // ── reader (app) ────────────────────────────────────────────────────────
  struct RawFrame {
    let pixels: Data
    let width: Int
    let height: Int
    let sequence: UInt64
  }

  func readLatestFrame() -> RawFrame? {
    guard let base = mappedPtr, let header = headerPtr else { return nil }
    guard header.pointee.magic == Self.magic, header.pointee.sequence > 0 else { return nil }
    let w = Int(header.pointee.width)
    let h = Int(header.pointee.height)
    let size = h * w * 4
    guard w > 0, h > 0, size <= Self.maxBufferSize else { return nil }
    let data = Data(bytes: base.advanced(by: Self.headerSize), count: size)
    return RawFrame(pixels: data, width: w, height: h, sequence: header.pointee.sequence)
  }
}
