package com.commandagi.sensors

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import android.content.Intent

/**
 * CommandagiSensorsModule (Android) — mirrors the iOS sensor bridge so the JS contract is identical
 * cross-platform.
 *
 * LiDAR / depth: ARCore Depth API where the device + Play Services for AR support it. Depth on Android
 * requires an active GL render loop + camera session that ARCore owns; wiring that into a headless
 * Expo module without a hosting GLSurfaceView is non-trivial, so this build reports depth UNSUPPORTED
 * (honest) and is structured so a future render-loop integration can fill `pullPointCloud()` with the
 * same `cagipcd1` packing as iOS. It never fakes data.
 *
 * Force / tactile: a CoreBluetooth-equivalent BLE seam — unavailable until a configured peripheral
 * connects and delivers data (also never faked).
 */
class CommandagiSensorsModule : Module() {
  private val force = ForceProvider()
  private val depth = DepthProvider()
  private val screen = ScreenProvider()

  override fun definition() = ModuleDefinition {
    Name("CommandagiSensors")

    // ── LiDAR / depth ───────────────────────────────────────────────────────
    AsyncFunction("isLidarSupported") {
      depth.isSupported(appContext.reactContext)
    }

    AsyncFunction("startDepth") {
      depth.start()
    }

    AsyncFunction("stopDepth") {
      depth.stop()
    }

    AsyncFunction("pullPointCloud") {
      // Returns base64 cagipcd1 or null. Currently null on Android (see DepthProvider).
      depth.pullPointCloudBase64()
    }

    // ── Force / tactile (BLE seam) ──────────────────────────────────────────
    AsyncFunction("isForceAvailable") {
      force.isAvailable()
    }

    AsyncFunction("pullForce") {
      force.pullForceJson()
    }

    // ── Screen capture (MediaProjection) ─────────────────────────────────────
    AsyncFunction("isScreenCaptureSupported") {
      screen.isSupported(appContext.reactContext)
    }

    AsyncFunction("startScreenCapture") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      screen.start(ctx, appContext.activityProvider?.currentActivity)
    }

    AsyncFunction("stopScreenCapture") {
      screen.stop(appContext.reactContext)
    }

    AsyncFunction("pullScreenFrame") {
      screen.pullScreenFrameBase64()
    }

    // Forward the MediaProjection consent result back to the provider.
    OnActivityResult { _, payload ->
      if (payload.requestCode == ScreenProvider.REQUEST_CODE) {
        screen.onConsentResult(payload.resultCode, payload.data as Intent?)
      }
    }

    // App Store storefront has no Android equivalent we need — Google Play isn't under Apple's
    // anti-steering rules, so Android is never payment-restricted. Return null; the web falls back to
    // the device locale region (and Android is exempt regardless).
    AsyncFunction("storefrontCountry") {
      null
    }

    OnDestroy {
      depth.stop()
      force.stop()
      screen.stop()
    }
  }
}
