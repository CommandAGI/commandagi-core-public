package com.commandagi.display

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import android.view.ViewGroup
import android.webkit.WebView
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.CountDownLatch

/**
 * CommandagiDisplayModule (Android) — external displays for CommandAGI presence.
 *
 * Enumeration is real and cheap: `DisplayManager` with the PRESENTATION category returns exactly the
 * secondary displays a `Presentation` can own (USB-C/HDMI adapters + system-registered cast displays).
 * Presenting a scene puts a full-bleed `WebView` (loading the same `@commandagi/core` renderer HTML the
 * in-app WebView uses) inside a `Presentation` on the chosen display; `evalExternalJs` drives it live.
 *
 * When no external display is attached, `listExternalDisplays()` returns `[]` and present/eval/clear are
 * no-ops — so the phone's own-screen presence is entirely unaffected by this module.
 */
class CommandagiDisplayModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var presentation: Presentation? = null
  private var webView: WebView? = null
  private var displayListener: DisplayManager.DisplayListener? = null

  override fun definition() = ModuleDefinition {
    Name("CommandagiDisplay")

    Events("onDisplaysChanged")

    OnStartObserving {
      registerDisplayListener()
    }

    OnStopObserving {
      unregisterDisplayListener()
    }

    AsyncFunction("listExternalDisplays") {
      val dm = displayManager() ?: return@AsyncFunction emptyList<Map<String, Any>>()
      val displays = dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
      displays.map { d -> describe(d) }
    }

    AsyncFunction("presentHtml") { displayId: String, html: String ->
      runOnMainSync {
        val dm = displayManager() ?: return@runOnMainSync false
        val target = pickDisplay(dm, displayId) ?: return@runOnMainSync false
        showPresentation(target, html)
      }
    }

    AsyncFunction("evalExternalJs") { js: String ->
      runOnMainSync {
        webView?.evaluateJavascript(js, null)
        true
      }
      Unit
    }

    AsyncFunction("clearExternal") {
      runOnMainSync {
        dismissPresentation()
        true
      }
      Unit
    }

    OnDestroy {
      unregisterDisplayListener()
      main.post { dismissPresentation() }
    }
  }

  // ── enumeration ────────────────────────────────────────────────────────────

  private fun displayManager(): DisplayManager? {
    val ctx = appContext.reactContext ?: return null
    return ctx.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
  }

  private fun describe(d: Display): Map<String, Any> {
    val metrics = DisplayMetrics()
    @Suppress("DEPRECATION")
    d.getRealMetrics(metrics)
    return mapOf(
      "id" to d.displayId.toString(),
      "name" to (d.name ?: "External display"),
      "width" to metrics.widthPixels,
      "height" to metrics.heightPixels,
      "scale" to metrics.density.toDouble(),
    )
  }

  private fun pickDisplay(dm: DisplayManager, displayId: String): Display? {
    val displays = dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
    if (displays.isEmpty()) return null
    if (displayId.isNotEmpty()) {
      val match = displays.firstOrNull { it.displayId.toString() == displayId }
      if (match != null) return match
    }
    return displays.first()
  }

  // ── presentation lifecycle (main thread) ─────────────────────────────────────

  private fun showPresentation(display: Display, html: String): Boolean {
    val outer = appContext.activityProvider?.currentActivity ?: appContext.reactContext ?: return false
    // Reuse the window if we're already presenting on this same display — just reload the WebView.
    val existing = presentation
    if (existing != null && existing.display?.displayId == display.displayId) {
      loadHtml(html)
      return true
    }
    dismissPresentation()
    val wv = WebView(outer.applicationContext).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.mediaPlaybackRequiresUserGesture = false
      setBackgroundColor(0xFF000000.toInt())
    }
    val pres = Presentation(outer, display).apply {
      setContentView(wv)
    }
    return try {
      pres.show()
      presentation = pres
      webView = wv
      loadHtml(html)
      true
    } catch (t: Throwable) {
      // A bad window token / display that vanished mid-show — stay a graceful no-op.
      try { pres.dismiss() } catch (_: Throwable) {}
      presentation = null
      webView = null
      false
    }
  }

  private fun loadHtml(html: String) {
    webView?.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
  }

  private fun dismissPresentation() {
    try { presentation?.dismiss() } catch (_: Throwable) {}
    try { webView?.destroy() } catch (_: Throwable) {}
    presentation = null
    webView = null
  }

  // ── hotplug ──────────────────────────────────────────────────────────────────

  private fun registerDisplayListener() {
    if (displayListener != null) return
    val dm = displayManager() ?: return
    val listener = object : DisplayManager.DisplayListener {
      override fun onDisplayAdded(displayId: Int) = fire()
      override fun onDisplayRemoved(displayId: Int) = fire()
      override fun onDisplayChanged(displayId: Int) = fire()
      private fun fire() {
        try { sendEvent("onDisplaysChanged", emptyMap<String, Any>()) } catch (_: Throwable) {}
      }
    }
    displayListener = listener
    dm.registerDisplayListener(listener, main)
  }

  private fun unregisterDisplayListener() {
    val l = displayListener ?: return
    displayManager()?.unregisterDisplayListener(l)
    displayListener = null
  }

  // ── util ──────────────────────────────────────────────────────────────────────

  /** Run `block` on the main thread and block until it returns (UI ops must not touch a bg thread). */
  private fun <T> runOnMainSync(block: () -> T): T {
    if (Looper.myLooper() == Looper.getMainLooper()) return block()
    var result: T? = null
    var error: Throwable? = null
    val latch = CountDownLatch(1)
    main.post {
      try {
        result = block()
      } catch (t: Throwable) {
        error = t
      } finally {
        latch.countDown()
      }
    }
    latch.await()
    error?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return result as T
  }
}
