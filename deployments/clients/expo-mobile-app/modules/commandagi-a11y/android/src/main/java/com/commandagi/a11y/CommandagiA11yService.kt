package com.commandagi.a11y

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo

/**
 * Android's system-bound accessibility service plus a second, ephemeral CommandAGI control session.
 *
 * The durable OS accessibility grant is never treated as cloud authority by itself. Every tree read and
 * action must also present the current in-memory session token, the device must be unlocked, the token
 * must be unexpired, and (except for safe global navigation) the active package must be in the owner's
 * per-session allowlist. An ongoing notification gives the owner an out-of-app Stop affordance.
 */
class CommandagiA11yService : AccessibilityService() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var sessionToken: String? = null
  @Volatile private var allowedPackages: Set<String> = emptySet()
  @Volatile private var sessionExpiresAt: Long = 0L
  private var expiryRunnable: Runnable? = null
  private var receiverRegistered = false

  private val stopReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == ACTION_STOP_SESSION) stopSession()
    }
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
    registerStopReceiver()
  }

  override fun onUnbind(intent: Intent?): Boolean {
    stopSession()
    unregisterStopReceiver()
    if (instance === this) instance = null
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    stopSession()
    unregisterStopReceiver()
    if (instance === this) instance = null
    super.onDestroy()
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  override fun onInterrupt() {}

  fun startSession(token: String, packages: Collection<String>, expiresAt: Long): Boolean {
    val selected = packages
      .asSequence()
      .map { it.trim() }
      .filter { PACKAGE_NAME.matches(it) }
      .distinct()
      .take(MAX_ALLOWED_PACKAGES)
      .toSet()
    val now = System.currentTimeMillis()
    if (
      !SESSION_TOKEN.matches(token) ||
      selected.isEmpty() ||
      expiresAt <= now ||
      isDeviceLocked() ||
      !notificationsEnabled()
    ) return false
    stopSession()
    sessionToken = token
    allowedPackages = selected
    sessionExpiresAt = expiresAt.coerceAtMost(now + MAX_SESSION_MS)
    val delayMs = (sessionExpiresAt - System.currentTimeMillis()).coerceAtLeast(1L)
    expiryRunnable = Runnable { stopSession() }.also { main.postDelayed(it, delayMs) }
    try {
      showSessionNotification()
    } catch (_: Throwable) {
      stopSession()
      return false
    }
    return true
  }

  /** Tokenless calls are reserved for the owner-facing notification and service teardown. */
  fun stopSession(token: String? = null): Boolean {
    val current = sessionToken
    if (token != null && current != null && token != current) return false
    sessionToken = null
    allowedPackages = emptySet()
    sessionExpiresAt = 0L
    expiryRunnable?.let(main::removeCallbacks)
    expiryRunnable = null
    notificationManager().cancel(NOTIFICATION_ID)
    return current != null
  }

  fun sessionStatus(): Map<String, Any?> {
    enforceExpiry()
    return mapOf(
      "sessionActive" to (sessionToken != null),
      "allowedPackages" to allowedPackages.sorted(),
      "sessionExpiresAt" to sessionExpiresAt.takeIf { it > 0L },
      "activePackageName" to activePackageName(),
      "deviceLocked" to isDeviceLocked(),
    )
  }

  /**
   * Enumerate the interactive windows. Requires only a live session token, not an allowlisted
   * foreground: seeing that a window EXISTS is not the same privilege as reading or driving it, and a
   * caller must be able to see the layout in order to name a pane. The per-window allowlist decision is
   * made in [allowedWindow], on every read and every action.
   */
  fun listWindows(token: String): Map<String, Any?> {
    val (w, h) = screenSize()
    val out = ArrayList<Map<String, Any?>>()
    if (authorized(token, requireAllowedPackage = false)) {
      for (window in windows.orEmpty()) {
        if (out.size >= MAX_WINDOWS) break
        val rect = Rect()
        window.getBoundsInScreen(rect)
        out.add(
          mapOf(
            "windowId" to window.id,
            "packageName" to windowPackage(window),
            "type" to windowTypeName(window.type),
            "layer" to window.layer,
            "active" to window.isActive,
            "focused" to window.isFocused,
            "bounds" to mapOf(
              "left" to rect.left,
              "top" to rect.top,
              "right" to rect.right,
              "bottom" to rect.bottom,
            ),
          ),
        )
      }
    }
    return mapOf("screen" to mapOf("width" to w, "height" to h), "windows" to out)
  }

  /**
   * Read one window's tree, or the foreground when [windowId] is null.
   *
   * Element bounds are normalized against whatever frame was READ — the display for the foreground,
   * the window's own bounds for a named window — so the coordinates a caller gets back are the same
   * ones [tap]/[swipe] expect for that target. `windowId` in the result echoes what was resolved and is
   * null when the caller named a window this session may not read; the JS side treats that as a
   * refusal rather than an empty screen.
   */
  fun captureTree(token: String, windowId: Int?): Map<String, Any?> {
    val (screenW, screenH) = screenSize()
    var packageName: String? = null
    var resolvedWindowId: Int? = null
    var frameW = screenW
    var frameH = screenH
    val elements = ArrayList<Map<String, Any>>()
    if (authorized(token, requireAllowedPackage = false) && screenW > 0 && screenH > 0) {
      if (windowId == null) {
        rootInActiveWindow?.let { root ->
          try {
            val rootPackage = root.packageName?.toString()?.takeIf(PACKAGE_NAME::matches)
            if (rootPackage != null && allowedPackages.contains(rootPackage)) {
              packageName = rootPackage
              collect(root, 0, 0, screenW, screenH, elements, 0)
            }
          } finally {
            root.recycle()
          }
        }
      } else {
        val window = allowedWindow(windowId)
        val rect = Rect()
        window?.getBoundsInScreen(rect)
        if (window != null && rect.width() > 0 && rect.height() > 0) {
          window.root?.let { root ->
            try {
              packageName = root.packageName?.toString()?.takeIf(PACKAGE_NAME::matches)
              resolvedWindowId = window.id
              frameW = rect.width()
              frameH = rect.height()
              collect(root, rect.left, rect.top, frameW, frameH, elements, 0)
            } finally {
              root.recycle()
            }
          }
        }
      }
    }
    return mapOf(
      "viewport" to mapOf("width" to frameW, "height" to frameH),
      "packageName" to packageName,
      "windowId" to resolvedWindowId,
      "elements" to elements,
    )
  }

  private fun collect(
    node: AccessibilityNodeInfo?,
    originX: Int,
    originY: Int,
    w: Int,
    h: Int,
    out: ArrayList<Map<String, Any>>,
    depth: Int,
  ) {
    if (node == null || depth > MAX_TREE_DEPTH || out.size >= MAX_TREE_ELEMENTS) return
    val rect = Rect()
    node.getBoundsInScreen(rect)
    if (rect.width() > 0 && rect.height() > 0) {
      val cls = boundedText(node.className?.toString(), MAX_CLASS_CHARS)
      // Password nodes retain geometry/role for navigation but never disclose their text.
      val text = if (node.isPassword) "" else boundedText(
        node.text?.toString() ?: node.contentDescription?.toString(),
        MAX_TEXT_CHARS,
      )
      val element = HashMap<String, Any>()
      element["bbox"] = mapOf(
        "x" to (rect.left - originX).toDouble() / w,
        "y" to (rect.top - originY).toDouble() / h,
        "width" to rect.width().toDouble() / w,
        "height" to rect.height().toDouble() / h,
      )
      if (cls.isNotEmpty()) {
        element["class_name"] = cls
        element["aria_role"] = cls.substringAfterLast('.')
      }
      if (text.isNotEmpty()) element["text"] = text
      out.add(element)
    }
    for (i in 0 until node.childCount) {
      if (out.size >= MAX_TREE_ELEMENTS) break
      val child = node.getChild(i)
      try {
        collect(child, originX, originY, w, h, out, depth + 1)
      } finally {
        child?.recycle()
      }
    }
  }

  /**
   * Coordinates arrive SCREEN-normalized in both modes; the JS layer has already translated out of the
   * window frame using bounds it read a moment earlier. What this does is re-resolve the named window
   * and confirm the point still lands inside it. A window that closed or moved in between therefore
   * REFUSES, rather than dispatching into whatever is now underneath — which in split-screen is a
   * different app, and would read as a flaky gesture instead of the boundary violation it is.
   */
  private fun gesturePoint(windowId: Int?, nx: Float, ny: Float): FloatArray? {
    val (w, h) = screenSize()
    if (w <= 0 || h <= 0) return null
    val x = nx.coerceIn(0f, 1f) * w
    val y = ny.coerceIn(0f, 1f) * h
    if (windowId == null) return floatArrayOf(x, y)
    val window = allowedWindow(windowId) ?: return null
    val rect = Rect()
    window.getBoundsInScreen(rect)
    if (rect.width() <= 0 || rect.height() <= 0) return null
    if (
      x < rect.left - EDGE_TOLERANCE_PX ||
      x > rect.right + EDGE_TOLERANCE_PX ||
      y < rect.top - EDGE_TOLERANCE_PX ||
      y > rect.bottom + EDGE_TOLERANCE_PX
    ) return null
    return floatArrayOf(x, y)
  }

  /**
   * Resolve a window the caller named and apply the allowlist to THAT window's package.
   *
   * [authorized] gates the foreground, which stops covering what an action reaches the moment a window
   * id can be supplied. Without this, naming a window id would be a way to touch an app the owner never
   * selected. Null means refuse — there is no fall back to the foreground.
   */
  private fun allowedWindow(windowId: Int): AccessibilityWindowInfo? {
    val window = windows.orEmpty().firstOrNull { it.id == windowId } ?: return null
    val packageName = windowPackage(window) ?: return null
    return window.takeIf { allowedPackages.contains(packageName) }
  }

  private fun windowPackage(window: AccessibilityWindowInfo): String? {
    val root = window.root ?: return null
    return try {
      root.packageName?.toString()?.takeIf(PACKAGE_NAME::matches)
    } finally {
      root.recycle()
    }
  }

  private fun windowTypeName(type: Int): String = when (type) {
    AccessibilityWindowInfo.TYPE_APPLICATION -> "application"
    AccessibilityWindowInfo.TYPE_INPUT_METHOD -> "input-method"
    AccessibilityWindowInfo.TYPE_SYSTEM -> "system"
    AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY -> "accessibility-overlay"
    AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER -> "split-screen-divider"
    else -> "other"
  }

  fun tap(token: String, nx: Float, ny: Float, count: Int, windowId: Int?): Boolean {
    if (!authorized(token, requireAllowedPackage = windowId == null)) return false
    val point = gesturePoint(windowId, nx, ny) ?: return false
    val path = Path().apply { moveTo(point[0], point[1]) }
    val builder = GestureDescription.Builder()
    val taps = if (count >= 2) 2 else 1
    for (i in 0 until taps) {
      builder.addStroke(GestureDescription.StrokeDescription(path, (i * 180).toLong(), 60))
    }
    return dispatch(builder.build())
  }

  fun longPress(token: String, nx: Float, ny: Float, windowId: Int?): Boolean {
    if (!authorized(token, requireAllowedPackage = windowId == null)) return false
    val point = gesturePoint(windowId, nx, ny) ?: return false
    val path = Path().apply { moveTo(point[0], point[1]) }
    return dispatch(
      GestureDescription.Builder()
        .addStroke(GestureDescription.StrokeDescription(path, 0, 600))
        .build(),
    )
  }

  fun swipe(
    token: String,
    nx1: Float,
    ny1: Float,
    nx2: Float,
    ny2: Float,
    durationMs: Long,
    windowId: Int?,
  ): Boolean {
    if (!authorized(token, requireAllowedPackage = windowId == null)) return false
    // BOTH endpoints must land in the named window: a swipe that starts in the allowed pane and ends
    // in its neighbour is still a drag delivered to the neighbour.
    val from = gesturePoint(windowId, nx1, ny1) ?: return false
    val to = gesturePoint(windowId, nx2, ny2) ?: return false
    val path = Path().apply {
      moveTo(from[0], from[1])
      lineTo(to[0], to[1])
    }
    val duration = durationMs.coerceIn(30, 4000)
    return dispatch(
      GestureDescription.Builder()
        .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
        .build(),
    )
  }

  /**
   * Typing follows INPUT FOCUS, which is global rather than per-window: naming a window scopes the
   * search for the editable node (and re-checks that window's package), but a window that does not hold
   * input focus has nothing focused to set text on and refuses. In split-screen that means tapping the
   * field in the target pane first, exactly as a person would.
   */
  fun typeText(token: String, text: String, windowId: Int?): Boolean {
    if (!authorized(token, requireAllowedPackage = windowId == null)) return false
    val root =
      if (windowId == null) rootInActiveWindow else allowedWindow(windowId)?.root
    if (root == null) return false
    try {
      val rootPackage = root.packageName?.toString()?.takeIf(PACKAGE_NAME::matches)
      if (rootPackage == null || !allowedPackages.contains(rootPackage)) return false
      val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        ?.takeIf { it.isEditable }
        ?: root.takeIf { it.isFocused && it.isEditable }
        ?: return false
      try {
        if (focused.isPassword) return false
        val safeText = boundedText(text, MAX_TYPE_CHARS, trim = false)
        if (safeText != text) return false
        val args = Bundle().apply {
          putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, safeText)
        }
        return focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
      } finally {
        if (focused !== root) focused.recycle()
      }
    } finally {
      root.recycle()
    }
  }

  fun globalAction(token: String, name: String): Boolean {
    if (!authorized(token, requireAllowedPackage = false)) return false
    val action = when (name.lowercase()) {
      "back" -> GLOBAL_ACTION_BACK
      "home" -> GLOBAL_ACTION_HOME
      "recents" -> GLOBAL_ACTION_RECENTS
      else -> return false
    }
    return try {
      performGlobalAction(action)
    } catch (_: Throwable) {
      false
    }
  }

  private fun authorized(token: String, requireAllowedPackage: Boolean): Boolean {
    enforceExpiry()
    if (sessionToken == null || token != sessionToken || isDeviceLocked()) return false
    return !requireAllowedPackage || allowedPackages.contains(activePackageName())
  }

  private fun enforceExpiry() {
    if (sessionToken != null && System.currentTimeMillis() >= sessionExpiresAt) stopSession()
  }

  private fun activePackageName(): String? =
    rootInActiveWindow?.packageName?.toString()?.takeIf(PACKAGE_NAME::matches)

  private fun isDeviceLocked(): Boolean =
    (getSystemService(KEYGUARD_SERVICE) as? KeyguardManager)?.isDeviceLocked ?: true

  private fun screenSize(): Pair<Int, Int> {
    val windowManager = getSystemService(WINDOW_SERVICE) as? WindowManager
    val metrics = DisplayMetrics()
    @Suppress("DEPRECATION")
    windowManager?.defaultDisplay?.getRealMetrics(metrics)
    val width =
      if (metrics.widthPixels > 0) metrics.widthPixels else resources.displayMetrics.widthPixels
    val height =
      if (metrics.heightPixels > 0) metrics.heightPixels else resources.displayMetrics.heightPixels
    return Pair(width, height)
  }

  private fun dispatch(gesture: GestureDescription): Boolean =
    try {
      dispatchGesture(gesture, null, null)
    } catch (_: Throwable) {
      false
    }

  private fun boundedText(value: String?, maxChars: Int, trim: Boolean = true): String {
    if (value == null) return ""
    val clean = value
      .filter { char ->
        (char >= ' ' || char == '\n' || char == '\t') &&
          char !in '\u202A'..'\u202E' &&
          char !in '\u2066'..'\u2069'
      }
      .let { if (trim) it.trim() else it }
    val bounded = clean.take(maxChars)
    return if (bounded.lastOrNull()?.isHighSurrogate() == true) bounded.dropLast(1) else bounded
  }

  private fun showSessionNotification() {
    val manager = notificationManager()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(
        NotificationChannel(
          NOTIFICATION_CHANNEL,
          getString(R.string.commandagi_a11y_channel),
          NotificationManager.IMPORTANCE_HIGH,
        ).apply {
          description = getString(R.string.commandagi_a11y_channel_description)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        },
      )
    }
    val stopIntent = Intent(ACTION_STOP_SESSION).setPackage(packageName)
    val stopPending = PendingIntent.getBroadcast(
      this,
      0,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    @Suppress("DEPRECATION")
    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
        Notification.Builder(this, NOTIFICATION_CHANNEL)
      else
        Notification.Builder(this)
    manager.notify(
      NOTIFICATION_ID,
      builder
        .setSmallIcon(android.R.drawable.stat_sys_warning)
        .setContentTitle(getString(R.string.commandagi_a11y_active))
        .setContentText(getString(R.string.commandagi_a11y_active_text))
        .setOngoing(true)
        .setCategory(Notification.CATEGORY_SERVICE)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .addAction(android.R.drawable.ic_menu_close_clear_cancel, getString(R.string.commandagi_a11y_stop), stopPending)
        .build(),
    )
  }

  private fun notificationManager(): NotificationManager =
    getSystemService(NOTIFICATION_SERVICE) as NotificationManager

  private fun notificationsEnabled(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      notificationManager().areNotificationsEnabled()
    } else {
      true
    }

  private fun registerStopReceiver() {
    if (receiverRegistered) return
    val filter = IntentFilter(ACTION_STOP_SESSION)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(stopReceiver, filter, RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      registerReceiver(stopReceiver, filter)
    }
    receiverRegistered = true
  }

  private fun unregisterStopReceiver() {
    if (!receiverRegistered) return
    runCatching { unregisterReceiver(stopReceiver) }
    receiverRegistered = false
  }

  companion object {
    private const val MAX_TREE_ELEMENTS = 500
    private const val MAX_TREE_DEPTH = 60
    private const val MAX_TEXT_CHARS = 512
    private const val MAX_CLASS_CHARS = 160
    private const val MAX_TYPE_CHARS = 4000
    private const val MAX_ALLOWED_PACKAGES = 64
    private const val MAX_WINDOWS = 32
    // A window-normalized 1.0 maps to the right/bottom edge; rounding must not read as "outside".
    private const val EDGE_TOLERANCE_PX = 1f
    private const val MAX_SESSION_MS = 30L * 60L * 1000L
    private const val NOTIFICATION_CHANNEL = "commandagi_control_session"
    private const val NOTIFICATION_ID = 0xCA62
    private const val ACTION_STOP_SESSION = "com.commandagi.a11y.STOP_SESSION"
    private val PACKAGE_NAME = Regex("^[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)+$")
    private val SESSION_TOKEN = Regex("^[a-f0-9-]{36}$")

    @Volatile
    var instance: CommandagiA11yService? = null
      private set
  }
}
