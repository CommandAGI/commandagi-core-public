import ExpoModulesCore
import ARKit
import CoreBluetooth
import CoreVideo
import simd
import StoreKit

/**
 * CommandagiSensorsModule — real on-device sensors for CommandAGI worker mode.
 *
 * LiDAR / depth: drives an `ARSession` with `.sceneDepth` (prefers `.smoothedSceneDepth`),
 * keeps the latest depth + confidence + intrinsics + camera transform, and on `pullPointCloud()`
 * subsamples + unprojects into the `cagipcd1` binary format (returned base64).
 *
 * Force / tactile: a CoreBluetooth seam that is honest — `isForceAvailable()` returns true only
 * once a configured force peripheral is actually connected. No peripheral ⇒ no force data (never faked).
 */
public final class CommandagiSensorsModule: Module {
  private let depth = DepthProvider()
  private let force = ForceProvider()
  private let screen = ScreenCapture()

  public func definition() -> ModuleDefinition {
    Name("CommandagiSensors")

    // ── LiDAR / depth ───────────────────────────────────────────────────────
    AsyncFunction("isLidarSupported") { () -> Bool in
      return DepthProvider.isSupported()
    }

    AsyncFunction("startDepth") { () -> Void in
      self.depth.start()
    }

    AsyncFunction("stopDepth") { () -> Void in
      self.depth.stop()
    }

    // Returns a base64 `cagipcd1` blob, or nil if no depth frame is ready / unsupported.
    AsyncFunction("pullPointCloud") { () -> String? in
      return self.depth.pullPointCloudBase64()
    }

    // ── Force / tactile (BLE seam) ──────────────────────────────────────────
    AsyncFunction("isForceAvailable") { () -> Bool in
      return self.force.isAvailable()
    }

    // Returns a `force-v1` JSON string, or nil when no peripheral is connected.
    AsyncFunction("pullForce") { () -> String? in
      return self.force.pullForceJSON()
    }

    // ── Screen capture (system-wide via a ReplayKit Broadcast Upload Extension) ─────────────────────
    // The extension (targets/ScreenBroadcast) captures the whole screen and writes BGRA frames into an
    // App Group shared-memory buffer; this module reads the latest and JPEG-encodes on demand. `start`
    // presents the system broadcast picker (the user taps "Start Broadcast"); frames flow once they do.
    AsyncFunction("isScreenCaptureSupported") { () -> Bool in ScreenCapture.isSupported() }
    AsyncFunction("startScreenCapture") { () -> Bool in self.screen.start() }
    AsyncFunction("stopScreenCapture") { () -> Void in self.screen.stop() }
    AsyncFunction("pullScreenFrame") { () -> String? in self.screen.pullJpegBase64() }

    // ── App Store storefront (jurisdiction for Apple payment rules) ─────────
    // StoreKit 2 `Storefront.current.countryCode` is ISO-3166 alpha-3 (e.g. "USA"). The web uses it
    // to apply Apple's external-payment *allowances* (US/EU/KR) precisely. nil pre-iOS 15.
    AsyncFunction("storefrontCountry") { () async -> String? in
      if #available(iOS 15.0, *) {
        return await Storefront.current?.countryCode
      }
      return nil
    }

    OnDestroy {
      self.depth.stop()
      self.force.stop()
    }
  }
}

// MARK: - Depth (ARKit LiDAR)

private final class DepthProvider: NSObject, ARSessionDelegate {
  private let session = ARSession()
  private var running = false

  // Latest frame snapshot (touched on the AR delegate queue, read on the JS-call queue).
  private let lock = NSLock()
  private var latestDepth: CVPixelBuffer?
  private var latestConfidence: CVPixelBuffer?
  private var latestIntrinsics: simd_float3x3?
  private var intrinsicsRefSize: CGSize = .zero // resolution the intrinsics were authored for
  private var latestTransform: simd_float4x4?
  private var latestCaptured: CVPixelBuffer?

  static func isSupported() -> Bool {
    return ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
  }

  func start() {
    guard DepthProvider.isSupported(), !running else { return }
    let config = ARWorldTrackingConfiguration()
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.smoothedSceneDepth) {
      config.frameSemantics = [.smoothedSceneDepth]
    } else {
      config.frameSemantics = [.sceneDepth]
    }
    session.delegate = self
    session.run(config)
    running = true
  }

  func stop() {
    guard running else { return }
    session.pause()
    running = false
    lock.lock()
    latestDepth = nil
    latestConfidence = nil
    latestIntrinsics = nil
    latestTransform = nil
    latestCaptured = nil
    lock.unlock()
  }

  func session(_ session: ARSession, didUpdate frame: ARFrame) {
    // Prefer the smoothed depth when present.
    let sd = frame.smoothedSceneDepth ?? frame.sceneDepth
    guard let depth = sd?.depthMap else { return }
    lock.lock()
    latestDepth = depth
    latestConfidence = sd?.confidenceMap
    latestIntrinsics = frame.camera.intrinsics
    intrinsicsRefSize = frame.camera.imageResolution
    latestTransform = frame.camera.transform
    latestCaptured = frame.capturedImage
    lock.unlock()
  }

  /// Subsample + unproject the latest depth map → base64 `cagipcd1`.
  func pullPointCloudBase64() -> String? {
    lock.lock()
    let depthOpt = latestDepth
    let confOpt = latestConfidence
    let intrinsicsOpt = latestIntrinsics
    let refSize = intrinsicsRefSize
    let transformOpt = latestTransform
    let capturedOpt = latestCaptured
    lock.unlock()

    guard let depth = depthOpt, var K = intrinsicsOpt else { return nil }

    CVPixelBufferLockBaseAddress(depth, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }

    let width = CVPixelBufferGetWidth(depth)
    let height = CVPixelBufferGetHeight(depth)
    guard width > 0, height > 0,
          let base = CVPixelBufferGetBaseAddress(depth) else { return nil }
    let rowBytes = CVPixelBufferGetBytesPerRow(depth)

    // Intrinsics are authored at the captured-image resolution; scale to the depth-map resolution.
    if refSize.width > 0, refSize.height > 0 {
      let sx = Float(width) / Float(refSize.width)
      let sy = Float(height) / Float(refSize.height)
      K[0][0] *= sx // fx
      K[1][1] *= sy // fy
      K[2][0] *= sx // cx
      K[2][1] *= sy // cy
    }
    let fx = K[0][0], fy = K[1][1], cx = K[2][0], cy = K[2][1]
    guard fx != 0, fy != 0 else { return nil }

    // Confidence map (UInt8 of ARConfidenceLevel 0/1/2), may be lower/equal res.
    var confBase: UnsafeMutableRawPointer?
    var confRowBytes = 0
    var confW = 0, confH = 0
    if let conf = confOpt {
      CVPixelBufferLockBaseAddress(conf, .readOnly)
      confBase = CVPixelBufferGetBaseAddress(conf)
      confRowBytes = CVPixelBufferGetBytesPerRow(conf)
      confW = CVPixelBufferGetWidth(conf)
      confH = CVPixelBufferGetHeight(conf)
    }
    defer {
      if let conf = confOpt { CVPixelBufferUnlockBaseAddress(conf, .readOnly) }
    }

    // Stride so we emit ~10k–50k points regardless of native depth resolution.
    let targetMax = 40_000
    let total = width * height
    var stride = 1
    if total > targetMax {
      stride = Int((Double(total) / Double(targetMax)).squareRoot().rounded(.up))
      if stride < 1 { stride = 1 }
    }

    // Optional RGB sampling from the captured YCbCr image.
    let rgbSampler = capturedOpt.flatMap { YCbCrSampler(pixelBuffer: $0) }

    // Pack into cagipcd1: "CAGIPCD1" + UInt32 count + count*(3*Float32 xyz) + count*(3*UInt8 rgb).
    // We append into separate buffers then assemble (count isn't known until we filter).
    var xyz = Data()
    var rgb = Data()
    xyz.reserveCapacity(targetMax * 12)
    rgb.reserveCapacity(targetMax * 3)
    var count: UInt32 = 0

    let useWorld = transformOpt != nil
    let transform = transformOpt ?? matrix_identity_float4x4

    var v = 0
    while v < height {
      let depthRow = base.advanced(by: v * rowBytes).assumingMemoryBound(to: Float32.self)
      var u = 0
      while u < width {
        let d = depthRow[u]
        // Drop invalid / non-finite depth.
        if d.isFinite && d > 0 {
          // Confidence gate: keep medium+ (>= 1). Map u,v into confidence-map space if sizes differ.
          var keep = true
          if let cb = confBase, confW > 0, confH > 0 {
            let cu = confW == width ? u : Int(Float(u) * Float(confW) / Float(width))
            let cv = confH == height ? v : Int(Float(v) * Float(confH) / Float(height))
            let level = cb.advanced(by: cv * confRowBytes + cu).assumingMemoryBound(to: UInt8.self).pointee
            keep = level >= 1 // ARConfidenceLevel.medium(1) or .high(2)
          }
          if keep {
            // Camera-space unprojection.
            let x = (Float(u) - cx) / fx * d
            let y = (Float(v) - cy) / fy * d
            let z = -d
            var px = x, py = y, pz = z
            if useWorld {
              let world = transform * simd_float4(x, y, z, 1)
              px = world.x; py = world.y; pz = world.z
            }
            var fxv = px, fyv = py, fzv = pz
            withUnsafeBytes(of: &fxv) { xyz.append(contentsOf: $0) }
            withUnsafeBytes(of: &fyv) { xyz.append(contentsOf: $0) }
            withUnsafeBytes(of: &fzv) { xyz.append(contentsOf: $0) }

            // RGB (mid-gray fallback).
            var r: UInt8 = 128, g: UInt8 = 128, b: UInt8 = 128
            if let sampler = rgbSampler {
              // Depth pixel (u,v) maps proportionally into the captured image.
              let (sr, sg, sb) = sampler.sampleNormalized(Float(u) / Float(width), Float(v) / Float(height))
              r = sr; g = sg; b = sb
            }
            rgb.append(r); rgb.append(g); rgb.append(b)
            count += 1
          }
        }
        u += stride
      }
      v += stride
    }

    rgbSampler?.unlock()

    if count == 0 { return nil }

    var out = Data()
    out.reserveCapacity(8 + 4 + xyz.count + rgb.count)
    out.append(contentsOf: Array("CAGIPCD1".utf8)) // 8 ASCII bytes
    var le = count.littleEndian
    withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
    out.append(xyz)
    out.append(rgb)

    return out.base64EncodedString()
  }
}

// MARK: - YCbCr → RGB sampler for ARFrame.capturedImage (biplanar 420f)

private final class YCbCrSampler {
  private let pb: CVPixelBuffer
  private var yBase: UnsafeMutableRawPointer?
  private var cBase: UnsafeMutableRawPointer?
  private var yRow = 0, cRow = 0
  private var w = 0, h = 0
  private var cw = 0, ch = 0
  private var locked = false

  init?(pixelBuffer: CVPixelBuffer) {
    guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 2 else { return nil }
    self.pb = pixelBuffer
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    locked = true
    yBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0)
    cBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 1)
    yRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
    cRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 1)
    w = CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
    h = CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
    cw = CVPixelBufferGetWidthOfPlane(pixelBuffer, 1)
    ch = CVPixelBufferGetHeightOfPlane(pixelBuffer, 1)
    if yBase == nil || cBase == nil { unlock(); return nil }
  }

  func unlock() {
    if locked { CVPixelBufferUnlockBaseAddress(pb, .readOnly); locked = false }
  }

  /// Sample RGB at normalized (nx, ny) in [0,1]. Returns mid-gray if out of range.
  func sampleNormalized(_ nx: Float, _ ny: Float) -> (UInt8, UInt8, UInt8) {
    guard let yb = yBase, let cb = cBase, w > 0, h > 0, cw > 0, ch > 0 else { return (128, 128, 128) }
    let px = min(max(Int(nx * Float(w)), 0), w - 1)
    let py = min(max(Int(ny * Float(h)), 0), h - 1)
    let cx = min(max(Int(nx * Float(cw)), 0), cw - 1)
    let cy = min(max(Int(ny * Float(ch)), 0), ch - 1)

    let yVal = Float(yb.advanced(by: py * yRow + px).assumingMemoryBound(to: UInt8.self).pointee)
    let cbcr = cb.advanced(by: cy * cRow + cx * 2).assumingMemoryBound(to: UInt8.self)
    let cbv = Float(cbcr[0]) - 128.0
    let crv = Float(cbcr[1]) - 128.0

    // BT.601 full-range YCbCr → RGB.
    let r = yVal + 1.402 * crv
    let g = yVal - 0.344136 * cbv - 0.714136 * crv
    let b = yVal + 1.772 * cbv
    func clamp(_ x: Float) -> UInt8 { UInt8(min(max(x, 0), 255)) }
    return (clamp(r), clamp(g), clamp(b))
  }
}

// MARK: - Force (CoreBluetooth seam)

/**
 * Honest BLE force/tactile seam. Real CoreBluetooth scaffold: scans on power-on, connects to a
 * configured force peripheral, discovers its services/characteristics and caches notified readings.
 *
 * Until a peripheral with the configured service UUID actually connects + delivers data,
 * `isAvailable()` is false and `pullForceJSON()` returns nil — never faked.
 *
 * Configure `forceServiceUUID` / `forceCharacteristicUUID` for your specific glove/F-T hardware and
 * implement `decode(_:)` for its wire format; the transport plumbing is complete.
 */
private final class ForceProvider: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  // Placeholder UUIDs — set to your hardware's GATT service/characteristic.
  private let forceServiceUUID: CBUUID? = nil
  private let forceCharacteristicUUID: CBUUID? = nil

  private var central: CBCentralManager?
  private var peripheral: CBPeripheral?
  private var connected = false

  private let lock = NSLock()
  private var latestReadings: [[String: Any]] = []
  private var latestT: Double = 0

  func ensureCentral() {
    if central == nil {
      central = CBCentralManager(delegate: self, queue: nil)
    }
  }

  func isAvailable() -> Bool {
    ensureCentral()
    lock.lock(); defer { lock.unlock() }
    return connected && !latestReadings.isEmpty
  }

  func stop() {
    if let p = peripheral { central?.cancelPeripheralConnection(p) }
    peripheral = nil
    connected = false
    central?.stopScan()
  }

  /// force-v1 JSON: {"readings":[{id,pos?,f?,n?,unit}],"t":..,"frame":..} or nil.
  func pullForceJSON() -> String? {
    lock.lock()
    let readings = latestReadings
    let t = latestT
    lock.unlock()
    guard connected, !readings.isEmpty else { return nil }
    let payload: [String: Any] = ["readings": readings, "t": t, "frame": "glove"]
    guard JSONSerialization.isValidJSONObject(payload),
          let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  // MARK: CBCentralManagerDelegate
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central.state == .poweredOn else { return }
    if let svc = forceServiceUUID {
      central.scanForPeripherals(withServices: [svc])
    }
    // With no configured service UUID we deliberately do not scan — honest "no hardware" state.
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                      advertisementData: [String: Any], rssi RSSI: NSNumber) {
    self.peripheral = peripheral
    peripheral.delegate = self
    central.stopScan()
    central.connect(peripheral)
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    connected = true
    peripheral.discoverServices(forceServiceUUID.map { [$0] })
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                      error: Error?) {
    connected = false
    lock.lock(); latestReadings = []; lock.unlock()
    if let svc = forceServiceUUID { central.scanForPeripherals(withServices: [svc]) }
  }

  // MARK: CBPeripheralDelegate
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    for service in peripheral.services ?? [] {
      peripheral.discoverCharacteristics(forceCharacteristicUUID.map { [$0] }, for: service)
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                  error: Error?) {
    for ch in service.characteristics ?? [] where ch.properties.contains(.notify) {
      peripheral.setNotifyValue(true, for: ch)
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic,
                  error: Error?) {
    guard let data = characteristic.value else { return }
    let readings = decode(data)
    lock.lock()
    latestReadings = readings
    latestT = Date().timeIntervalSince1970
    lock.unlock()
  }

  /// Decode raw GATT bytes → sparse force readings. Implement per your hardware's wire format.
  /// Returns [] for unknown formats (keeps the seam honest — no synthesized data).
  private func decode(_ data: Data) -> [[String: Any]] {
    return []
  }
}
