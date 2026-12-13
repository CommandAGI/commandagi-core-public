import ReplayKit
import CoreImage

/// Broadcast Upload Extension — captures the entire iOS screen system-wide and writes downscaled BGRA
/// frames into the App Group shared-memory buffer the main app reads (see SharedFrameBuffer.swift). No
/// JPEG/file I/O in the hot path — the main app JPEG-encodes on demand. Ported from command-agi-gamma.
class SampleHandler: RPBroadcastSampleHandler {
  private let sharedBuffer = SharedFrameBuffer()
  private let sharedDefaults = UserDefaults(suiteName: SharedFrameBuffer.appGroupID)
  private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
  private let targetWidth: CGFloat = 960
  private var lastFrameTime: CFTimeInterval = 0

  private static let notifyStarted = CFNotificationName("com.commandagi.mobile.broadcast.started" as CFString)
  private static let notifyStopped = CFNotificationName("com.commandagi.mobile.broadcast.stopped" as CFString)
  private static let notifyFrame = CFNotificationName("com.commandagi.mobile.broadcast.frame" as CFString)

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    _ = sharedBuffer.map()
    sharedDefaults?.set(true, forKey: SharedFrameBuffer.broadcastingKey)
    post(Self.notifyStarted)
  }

  override func broadcastFinished() {
    sharedDefaults?.set(false, forKey: SharedFrameBuffer.broadcastingKey)
    sharedBuffer.unmap()
    post(Self.notifyStopped)
  }

  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with type: RPSampleBufferType) {
    guard type == .video else { return }
    // Rate limit: 2 fps normal, 15 fps burst (set by the app via the shared header).
    let interval: CFTimeInterval = sharedBuffer.burstMode ? 1.0 / 15.0 : 1.0 / 2.0
    let ts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    guard ts - lastFrameTime >= interval else { return }
    lastFrameTime = ts

    guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer), sharedBuffer.isMapped else { return }
    let ci = CIImage(cvPixelBuffer: pixelBuffer)
    let scale = targetWidth / ci.extent.width
    let scaled = ci.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let outW = Int(scaled.extent.width)
    let outH = Int(scaled.extent.height)
    guard outW <= SharedFrameBuffer.maxWidth, outH <= SharedFrameBuffer.maxHeight else { return }
    let bytesPerRow = outW * 4

    var pixels = [UInt8](repeating: 0, count: outH * bytesPerRow)
    pixels.withUnsafeMutableBytes { buf in
      ciContext.render(scaled, toBitmap: buf.baseAddress!, rowBytes: bytesPerRow, bounds: scaled.extent,
                       format: .BGRA8, colorSpace: CGColorSpaceCreateDeviceRGB())
    }
    pixels.withUnsafeBytes { buf in
      sharedBuffer.write(pixelData: buf.baseAddress!, width: outW, height: outH,
                        bytesPerRow: bytesPerRow, timestamp: mach_absolute_time())
    }
    post(Self.notifyFrame)
  }

  private func post(_ name: CFNotificationName) {
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), name, nil, nil, true)
  }
}
