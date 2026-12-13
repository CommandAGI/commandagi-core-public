package com.commandagi.sensors

import android.content.Context
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config

/**
 * ARCore Depth API depth provider.
 *
 * Capability check uses ArCoreApk + (when a Session exists) `Config.DepthMode`. Producing a point
 * cloud requires `Frame.acquireDepthImage16Bits()` from a live ARCore `Session` that is driven by a
 * GL render loop with a registered camera texture — infrastructure a headless Expo module doesn't own.
 *
 * Rather than fake data, this build reports depth UNSUPPORTED at `start()`/`pullPointCloudBase64()`
 * (isSupported reflects the genuine ArCoreApk availability). When a render-loop host is added, this is
 * the single place to: create a Session, set `config.depthMode = Config.DepthMode.AUTOMATIC` if
 * `session.isDepthModeSupported(...)`, then in the frame callback acquire the 16-bit depth image and
 * unproject with the camera intrinsics into the same `cagipcd1` packing used on iOS.
 */
class DepthProvider {
  @Volatile private var running = false

  /** True only when ARCore is installed/supported on this device. */
  fun isSupported(context: Context?): Boolean {
    if (context == null) return false
    return try {
      when (ArCoreApk.getInstance().checkAvailability(context)) {
        ArCoreApk.Availability.SUPPORTED_INSTALLED,
        ArCoreApk.Availability.SUPPORTED_APK_TOO_OLD,
        ArCoreApk.Availability.SUPPORTED_NOT_INSTALLED -> true
        else -> false
      }
    } catch (t: Throwable) {
      false
    }
  }

  fun start() {
    // No headless render loop available — depth capture isn't started. (Honest no-op.)
    running = false
  }

  fun stop() {
    running = false
  }

  /**
   * Returns base64 `cagipcd1`, or null. Null on this build (no render-loop depth capture); never fakes.
   * Reference for the future GL-driven path: acquireDepthImage16Bits() → DEPTH16 (mm), confidence via
   * acquireRawDepthConfidenceImage(), unproject (u,v,d) with camera intrinsics, pack as cagipcd1.
   */
  fun pullPointCloudBase64(): String? {
    return null
  }

  // Reference: enabling depth once a Session/render loop exists.
  // private fun configureDepth(session: com.google.ar.core.Session, config: Config) {
  //   if (session.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
  //     config.depthMode = Config.DepthMode.AUTOMATIC
  //   }
  // }
}
