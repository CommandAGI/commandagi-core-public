import Foundation
import ReplayKit
import UIKit
import ImageIO
import MobileCoreServices

/// Main-app side of iOS system-wide screen capture. Reads BGRA frames written by the broadcast
/// extension into the App Group {@link SharedFrameBuffer} and JPEG-encodes on demand for the CommandAGI
/// `screen` VisualSource. Starting capture presents the system broadcast picker (only the user can start
/// a broadcast). Mirrors the command-agi-gamma design (SharedFrameBuffer + broadcast extension).
final class ScreenCapture {
  private let buffer = SharedFrameBuffer()
  private let defaults = UserDefaults(suiteName: SharedFrameBuffer.appGroupID)

  static func isSupported() -> Bool {
    // ReplayKit broadcast is iOS 12+. The module being linked at all implies iOS; keep the guard cheap.
    if #available(iOS 12.0, *) { return true }
    return false
  }

  /// Present the system broadcast picker so the user starts a screen broadcast. Returns true once the
  /// picker was shown (frames start flowing after the user confirms — poll `pullJpegBase64`). Idempotent.
  @discardableResult
  func start() -> Bool {
    _ = buffer.map()
    if isBroadcasting() { return true }
    DispatchQueue.main.async { self.presentPicker() }
    return true
  }

  func stop() {
    // The user ends the system broadcast (Control Center / status bar); we just release our mapping.
    buffer.unmap()
  }

  /// The current frame as a base64 JPEG, or nil when no broadcast is active / no frame yet.
  func pullJpegBase64() -> String? {
    guard isBroadcasting() else { return nil }
    if !buffer.isMapped { _ = buffer.map() }
    guard let frame = buffer.readLatestFrame() else { return nil }
    guard let jpeg = Self.encodeJpeg(bgra: frame.pixels, width: frame.width, height: frame.height, quality: 0.5)
    else { return nil }
    return jpeg.base64EncodedString()
  }

  private func isBroadcasting() -> Bool {
    defaults?.bool(forKey: SharedFrameBuffer.broadcastingKey) ?? false
  }

  // MARK: - Broadcast picker

  private func presentPicker() {
    let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 60, height: 60))
    picker.preferredExtension = "com.commandagi.mobile.ScreenBroadcast"
    picker.showsMicrophoneButton = false
    // Programmatically tap the picker's button to open the system sheet.
    for sub in picker.subviews {
      if let button = sub as? UIButton {
        button.sendActions(for: .touchUpInside)
      }
    }
  }

  // MARK: - JPEG encode (BGRA → JPEG)

  private static func encodeJpeg(bgra: Data, width: Int, height: Int, quality: CGFloat) -> Data? {
    let bytesPerRow = width * 4
    guard let provider = CGDataProvider(data: bgra as CFData) else { return nil }
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue).union(.byteOrder32Little)
    guard let cg = CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: bytesPerRow,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: bitmapInfo, provider: provider, decode: nil,
      shouldInterpolate: false, intent: .defaultIntent
    ) else { return nil }
    let out = NSMutableData()
    let type = (kUTTypeJPEG as String) as CFString
    guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, type, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality as String: quality] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return out as Data
  }
}
