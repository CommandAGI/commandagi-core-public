package com.commandagi.sensors

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Minimal foreground service required to run MediaProjection on Android 10+ (mandatory on 14+). It
 * does no work itself — it just keeps a `mediaProjection`-typed foreground notification alive while
 * {@link ScreenProvider} mirrors the display, satisfying the platform requirement.
 */
class ScreenCaptureService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val channelId = "cagi_screen_capture"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(NotificationManager::class.java)
      if (nm.getNotificationChannel(channelId) == null) {
        nm.createNotificationChannel(
          NotificationChannel(channelId, getString(R.string.commandagi_screen_channel), NotificationManager.IMPORTANCE_LOW),
        )
      }
    }
    val notification: Notification =
      Notification.Builder(this, channelId)
        .setContentTitle("CommandAGI")
        .setContentText(getString(R.string.commandagi_screen_sharing))
        .setSmallIcon(android.R.drawable.ic_menu_view)
        .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    } else {
      startForeground(NOTIF_ID, notification)
    }
    return START_NOT_STICKY
  }

  companion object {
    private const val NOTIF_ID = 0xCA62

    fun start(context: Context) {
      val intent = Intent(context, ScreenCaptureService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
      else context.startService(intent)
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, ScreenCaptureService::class.java))
    }
  }
}
