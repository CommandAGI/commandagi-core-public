package com.commandagi.sensors

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Screen capture via MediaProjection → the phone's display as a CommandAGI `screen` modality.
 *
 * Flow: the OS REQUIRES per-session user consent (`createScreenCaptureIntent()` → an Activity result).
 * The module forwards that result here; `start()` then spins up a foreground service (mandatory on
 * Android 14+ for projection), a `VirtualDisplay`, and an `ImageReader` that the latest frame is
 * JPEG-encoded from on demand in `pullFrame()`. Honest: with no consent / on failure, capture simply
 * never starts and `pullFrame()` returns null — never faked.
 *
 * NOTE: needs on-device verification (MediaProjection can't run in CI). It degrades safely to
 * "unsupported" on any error path, so a failure can't crash the host — the screen channel just won't
 * appear.
 */
class ScreenProvider {
  private var resultCode: Int = Activity.RESULT_CANCELED
  private var resultData: Intent? = null
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var reader: ImageReader? = null
  private val lock = Any()
  private var latestJpeg: String? = null
  private var width = 0
  private var height = 0
  private var dpi = 0
  private var pendingConsent: CountDownLatch? = null

  companion object {
    const val REQUEST_CODE = 0xCA61
    private const val JPEG_QUALITY = 40
    // Cap the captured resolution so frames stay light over the wire (downscale handled by the reader).
    private const val MAX_DIM = 1280
  }

  /**
   * MediaProjection exists on API 21+, and from Android 10 it needs the declared foreground service. The Play build
   * leaves that service out of the manifest (plugins/withPlayManifest.js), so there capture is not supported.
   */
  fun isSupported(context: Context?): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
    val ctx = context ?: return false
    return runCatching {
      @Suppress("DEPRECATION")
      ctx.packageManager.getServiceInfo(ComponentName(ctx, ScreenCaptureService::class.java), 0)
    }.isSuccess
  }

  /** Launch the consent dialog from [activity] and block (bounded) until the result arrives. */
  fun requestConsent(activity: Activity): Boolean {
    if (resultData != null && resultCode == Activity.RESULT_OK) return true
    val mpm = activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager ?: return false
    val latch = CountDownLatch(1)
    pendingConsent = latch
    activity.startActivityForResult(mpm.createScreenCaptureIntent(), REQUEST_CODE)
    latch.await(60, TimeUnit.SECONDS)
    return resultCode == Activity.RESULT_OK && resultData != null
  }

  /** Receive the Activity result the module forwards. */
  fun onConsentResult(code: Int, data: Intent?) {
    resultCode = code
    resultData = if (code == Activity.RESULT_OK) data else null
    pendingConsent?.countDown()
    pendingConsent = null
  }

  /** Begin capture (requesting consent if needed). Returns true once the VirtualDisplay is live. */
  fun start(context: Context, activity: Activity?): Boolean {
    if (projection != null) return true
    if (!isSupported(context)) return false
    if (resultData == null || resultCode != Activity.RESULT_OK) {
      if (activity == null || !requestConsent(activity)) return false
    }
    val mpm = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager ?: return false

    // Android 14+ requires a running mediaProjection foreground service before getMediaProjection().
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      runCatching { ScreenCaptureService.start(context) }
    }

    val metrics = DisplayMetrics()
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    @Suppress("DEPRECATION")
    wm.defaultDisplay.getRealMetrics(metrics)
    dpi = metrics.densityDpi
    val scale = minOf(1f, MAX_DIM.toFloat() / maxOf(metrics.widthPixels, metrics.heightPixels))
    width = (metrics.widthPixels * scale).toInt().coerceAtLeast(2)
    height = (metrics.heightPixels * scale).toInt().coerceAtLeast(2)

    val proj = mpm.getMediaProjection(resultCode, resultData!!) ?: return false
    proj.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() { stop(context) }
    }, Handler(Looper.getMainLooper()))
    val ir = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
    val vd = proj.createVirtualDisplay(
      "cagi-screen",
      width, height, dpi,
      DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
      ir.surface, null, Handler(Looper.getMainLooper()),
    )
    projection = proj
    reader = ir
    virtualDisplay = vd
    return true
  }

  /** Grab the most recent frame as a base64 JPEG, or null if none is ready. */
  fun pullScreenFrameBase64(): String? {
    val ir = reader ?: return null
    val image: Image = ir.acquireLatestImage() ?: synchronized(lock) { return latestJpeg }
    try {
      val plane = image.planes[0]
      val rowStride = plane.rowStride
      val pixelStride = plane.pixelStride
      val rowPadding = rowStride - pixelStride * width
      val bmp = Bitmap.createBitmap(width + rowPadding / pixelStride, height, Bitmap.Config.ARGB_8888)
      bmp.copyPixelsFromBuffer(plane.buffer)
      val cropped = if (rowPadding == 0) bmp else Bitmap.createBitmap(bmp, 0, 0, width, height)
      val out = ByteArrayOutputStream()
      cropped.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
      val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
      synchronized(lock) { latestJpeg = b64 }
      bmp.recycle()
      if (cropped !== bmp) cropped.recycle()
      return b64
    } catch (e: Throwable) {
      return synchronized(lock) { latestJpeg }
    } finally {
      image.close()
    }
  }

  fun stop(context: Context? = null) {
    runCatching { virtualDisplay?.release() }
    runCatching { reader?.close() }
    runCatching { projection?.stop() }
    virtualDisplay = null
    reader = null
    projection = null
    synchronized(lock) { latestJpeg = null }
    if (context != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      runCatching { ScreenCaptureService.stop(context) }
    }
  }
}
