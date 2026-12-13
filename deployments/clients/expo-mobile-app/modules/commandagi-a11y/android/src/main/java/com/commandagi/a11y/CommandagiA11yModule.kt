package com.commandagi.a11y

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

/** React Native bridge for the system accessibility grant and ephemeral native control session. */
class CommandagiA11yModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("CommandagiA11y")

    // The Play build leaves the service out of the manifest (plugins/withPlayManifest.js); JS then treats this module
    // as absent (src/CommandagiA11yModule.ts getNativeModule).
    Constants {
      mapOf("serviceDeclared" to serviceDeclared())
    }

    // Backward-compatible readiness probe: listed in Settings is not enough; the service must be bound.
    AsyncFunction("isEnabled") {
      isServiceListed() && CommandagiA11yService.instance != null
    }

    AsyncFunction("status") {
      statusMap()
    }

    AsyncFunction("openSettings") {
      val context = appContext.reactContext ?: return@AsyncFunction null
      context.startActivity(
        Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }

    AsyncFunction("openNotificationSettings") {
      val context = appContext.reactContext ?: return@AsyncFunction null
      val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    AsyncFunction("listControllableApps") {
      val context = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, String>>()
      val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      @Suppress("DEPRECATION")
      context.packageManager.queryIntentActivities(query, 0)
        .asSequence()
        .mapNotNull { info ->
          val packageName = info.activityInfo?.packageName ?: return@mapNotNull null
          if (!PACKAGE_NAME.matches(packageName)) return@mapNotNull null
          val label = info.loadLabel(context.packageManager)?.toString()?.trim().orEmpty()
          mapOf("packageName" to packageName, "label" to label.take(120))
        }
        .distinctBy { it["packageName"] }
        .sortedWith(compareBy({ it["label"]?.lowercase() }, { it["packageName"] }))
        .take(MAX_APPS)
        .toList()
    }

    AsyncFunction("startSession") { packages: List<String> ->
      val service = CommandagiA11yService.instance
      if (
        service == null ||
        !isServiceListed() ||
        isDeviceLocked() ||
        !notificationsEnabled()
      ) {
        return@AsyncFunction mapOf("token" to null, "status" to statusMap())
      }
      val token = UUID.randomUUID().toString()
      val expiresAt = System.currentTimeMillis() + SESSION_MS
      val started = onMain { service.startSession(token, packages, expiresAt) }
      mapOf("token" to token.takeIf { started }, "status" to statusMap())
    }

    AsyncFunction("stopSession") { token: String? ->
      onMain { CommandagiA11yService.instance?.stopSession(token) ?: false }
      statusMap()
    }

    // getWindows() is a main-thread read of live framework state, like every action below it.
    AsyncFunction("listWindows") { token: String ->
      onMain { CommandagiA11yService.instance?.listWindows(token) }
        ?: mapOf("screen" to mapOf("width" to 0, "height" to 0), "windows" to emptyList<Any>())
    }

    AsyncFunction("captureTree") { token: String, windowId: Int? ->
      CommandagiA11yService.instance?.captureTree(token, windowId)
        ?: mapOf(
          "viewport" to mapOf("width" to 0, "height" to 0),
          "packageName" to null,
          "windowId" to null,
          "elements" to emptyList<Any>(),
        )
    }

    AsyncFunction("tap") { token: String, x: Double, y: Double, count: Int, windowId: Int? ->
      onMain {
        CommandagiA11yService.instance?.tap(token, x.toFloat(), y.toFloat(), count, windowId)
          ?: false
      }
    }

    AsyncFunction("longPress") { token: String, x: Double, y: Double, windowId: Int? ->
      onMain {
        CommandagiA11yService.instance?.longPress(token, x.toFloat(), y.toFloat(), windowId) ?: false
      }
    }

    AsyncFunction("swipe") {
        token: String,
        x1: Double,
        y1: Double,
        x2: Double,
        y2: Double,
        durationMs: Double,
        windowId: Int?,
      ->
      onMain {
        CommandagiA11yService.instance?.swipe(
          token,
          x1.toFloat(),
          y1.toFloat(),
          x2.toFloat(),
          y2.toFloat(),
          durationMs.toLong(),
          windowId,
        ) ?: false
      }
    }

    AsyncFunction("typeText") { token: String, text: String, windowId: Int? ->
      onMain { CommandagiA11yService.instance?.typeText(token, text, windowId) ?: false }
    }

    AsyncFunction("globalAction") { token: String, name: String ->
      onMain { CommandagiA11yService.instance?.globalAction(token, name) ?: false }
    }
  }

  private fun statusMap(): Map<String, Any?> {
    val service = CommandagiA11yService.instance
    val session = service?.sessionStatus().orEmpty()
    return mapOf(
      "provider" to "android-accessibility-service",
      "platformSupported" to true,
      "osAuthorized" to isServiceListed(),
      "serviceConnected" to (service != null),
      "notificationsEnabled" to notificationsEnabled(),
      // `embodimentLocked`, not `deviceLocked`. The TS side was renamed with the rest of the platform
      // and this was not, so `raw.embodimentLocked` was always `undefined` — and it is read as
      // `!== false`, which makes undefined mean LOCKED. `startFromForeground()` gates on it, so the
      // accessibility control session could never start on a real device. Nothing caught it because
      // the only callers that supply the key are the Jest fakes, which send the new name.
      "embodimentLocked" to (session["deviceLocked"] ?: isDeviceLocked()),
      "activePackageName" to session["activePackageName"],
      "sessionActive" to (session["sessionActive"] ?: false),
      "allowedPackages" to (session["allowedPackages"] ?: emptyList<String>()),
      "sessionExpiresAt" to session["sessionExpiresAt"],
    )
  }

  private fun serviceDeclared(): Boolean {
    val context = appContext.reactContext ?: return false
    return runCatching {
      @Suppress("DEPRECATION")
      context.packageManager.getServiceInfo(ComponentName(context, CommandagiA11yService::class.java), 0)
    }.isSuccess
  }

  private fun isServiceListed(): Boolean {
    val context = appContext.reactContext ?: return false
    val expected = "${context.packageName}/${CommandagiA11yService::class.java.name}"
    val enabled =
      Settings.Secure.getString(
        context.contentResolver,
        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
      ) ?: return false
    val splitter = TextUtils.SimpleStringSplitter(':')
    splitter.setString(enabled)
    while (splitter.hasNext()) {
      if (splitter.next().equals(expected, ignoreCase = true)) return true
    }
    return false
  }

  private fun notificationsEnabled(): Boolean {
    val context = appContext.reactContext ?: return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)
        ?.areNotificationsEnabled() == true
    } else {
      true
    }
  }

  private fun isDeviceLocked(): Boolean {
    val context = appContext.reactContext ?: return true
    return (context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)
      ?.isDeviceLocked ?: true
  }

  private fun <T> onMain(block: () -> T): T {
    if (Looper.myLooper() == Looper.getMainLooper()) return block()
    var result: T? = null
    var error: Throwable? = null
    val latch = java.util.concurrent.CountDownLatch(1)
    main.post {
      try {
        result = block()
      } catch (throwable: Throwable) {
        error = throwable
      } finally {
        latch.countDown()
      }
    }
    latch.await()
    error?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return result as T
  }

  companion object {
    private const val SESSION_MS = 30L * 60L * 1000L
    private const val MAX_APPS = 200
    private val PACKAGE_NAME = Regex("^[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)+$")
  }
}
