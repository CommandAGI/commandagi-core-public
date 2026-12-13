package com.commandagi.edge

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.OpenableColumns
import android.provider.Settings
import android.provider.CalendarContract
import android.provider.ContactsContract
import android.provider.MediaStore
import android.service.notification.NotificationListenerService
import android.util.Base64
import androidx.core.app.NotificationManagerCompat
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt
import kotlin.math.sqrt

class CommandagiEdgeModule : Module() {
  private var contactsObserver: ContentObserver? = null
  private var calendarObserver: ContentObserver? = null
  private var pendingContactPicker: Promise? = null
  private var pendingDocumentPicker: Promise? = null
  private val photoPickerLock = Any()
  private var pendingPhotoPicker: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("CommandagiEdge")
    Events(
      "onNotificationPosted",
      "onNotificationRemoved",
      "onNotificationRankingChanged",
      "onMediaPlaybackChanged",
      "onContactsChanged",
      "onCalendarStoreChanged",
    )

    OnCreate {
      instance = this@CommandagiEdgeModule
    }

    OnDestroy {
      if (instance === this@CommandagiEdgeModule) instance = null
      unregisterPersonalDataObservers()
      pendingContactPicker?.reject(
        "ERR_CONTACT_PICKER_CANCELLED",
        "The contact picker was closed",
        null,
      )
      pendingContactPicker = null
      pendingDocumentPicker?.reject(
        "ERR_DOCUMENT_PICKER_CANCELLED",
        "The document picker was closed",
        null,
      )
      pendingDocumentPicker = null
      val photoPromise = synchronized(photoPickerLock) {
        val pending = pendingPhotoPicker
        pendingPhotoPicker = null
        pending
      }
      photoPromise?.reject(
        "ERR_PHOTO_PICKER_CANCELLED",
        "The photo picker was closed",
        null,
      )
    }

    OnStartObserving {
      registerPersonalDataObservers()
    }

    OnStopObserving {
      unregisterPersonalDataObservers()
    }

    AsyncFunction("notificationStatus") {
      notificationStatus()
    }

    // Foreground Settings code calls these methods directly. The remote provider intentionally never
    // dispatches authorize/disconnect operations to either method.
    AsyncFunction("openNotificationSettings") {
      val context = context()
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      true
    }

    AsyncFunction("setNotificationSharingEnabled") { enabled: Boolean ->
      val context = context()
      preferences().edit().putBoolean(
        CommandagiNotificationListenerService.NOTIFICATION_ENABLED_KEY,
        enabled,
      ).apply()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        val component = CommandagiNotificationListenerService.component(context)
        if (enabled && notificationPermissionGranted()) {
          NotificationListenerService.requestRebind(component)
        } else if (!enabled && !mediaSessionPreferenceEnabled()) {
          CommandagiNotificationListenerService.instance?.requestUnbind()
        }
      }
      notificationStatus()
    }

    AsyncFunction("listNotifications") { limit: Int ->
      requireNotificationBridge().normalizedNotifications(limit.coerceIn(1, 100))
    }

    AsyncFunction("openNotification") { notificationId: String ->
      requireBounded(notificationId, "notification_id", 1024)
      requireNotificationBridge().openNotification(notificationId)
    }

    AsyncFunction("replyToNotification") {
      notificationId: String, actionId: String, text: String ->
      requireBounded(notificationId, "notification_id", 1024)
      requireBounded(actionId, "notification_action_id", 32)
      requireBounded(text, "notification_reply", 4000, allowEmpty = false)
      requireNotificationBridge().replyToNotification(notificationId, actionId, text)
    }

    AsyncFunction("replyToNotificationForPackages") {
      notificationId: String, actionId: String, text: String, packageNames: List<String> ->
      requireBounded(notificationId, "notification_id", 1024)
      requireBounded(actionId, "notification_action_id", 32)
      requireBounded(text, "notification_reply", 4000, allowEmpty = false)
      if (packageNames.isEmpty() || packageNames.size > 10) {
        throw IllegalArgumentException("notification_package_allowlist_invalid")
      }
      packageNames.forEach { requireBounded(it, "notification_package", 256) }
      requireNotificationBridge().replyToNotificationForPackages(
        notificationId,
        actionId,
        text,
        packageNames.toSet(),
      )
    }

    AsyncFunction("dismissNotification") { notificationId: String ->
      requireBounded(notificationId, "notification_id", 1024)
      requireNotificationBridge().dismissNotification(notificationId)
    }

    AsyncFunction("mediaSessionStatus") {
      mediaSessionStatus()
    }

    AsyncFunction("setMediaSessionSharingEnabled") { enabled: Boolean ->
      val context = context()
      preferences().edit().putBoolean(
        CommandagiNotificationListenerService.MEDIA_SESSION_ENABLED_KEY,
        enabled,
      ).apply()
      CommandagiNotificationListenerService.instance?.setMediaObservationEnabled(enabled)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        val component = CommandagiNotificationListenerService.component(context)
        if (enabled && notificationPermissionGranted()) {
          NotificationListenerService.requestRebind(component)
        } else if (!enabled && !notificationPreferenceEnabled()) {
          CommandagiNotificationListenerService.instance?.requestUnbind()
        }
      }
      mediaSessionStatus()
    }

    AsyncFunction("listMediaSessions") {
      requireMediaSessionBridge().mediaSessionsSnapshot()
    }

    AsyncFunction("controlMediaSession") {
        sessionId: String,
        revision: Double,
        action: String,
        positionMs: Double?,
      ->
      requireBounded(sessionId, "media_session_id", 64)
      if (!MEDIA_SESSION_ID.matches(sessionId)) {
        throw IllegalArgumentException("media_session_id_invalid")
      }
      if (
        !revision.isFinite() ||
        revision < 1.0 ||
        revision > MAX_SAFE_REVISION.toDouble() ||
        revision != revision.toLong().toDouble()
      ) {
        throw IllegalArgumentException("media_session_revision_invalid")
      }
      if (!MEDIA_TRANSPORT_ACTIONS.contains(action)) {
        throw IllegalArgumentException("media_transport_action_invalid")
      }
      if (action != "seek" && positionMs != null) {
        throw IllegalArgumentException("media_transport_payload_unsupported")
      }
      if (
        positionMs != null &&
        (
          !positionMs.isFinite() ||
          positionMs < 0.0 ||
          positionMs > MAX_MEDIA_POSITION_MS.toDouble() ||
          positionMs != positionMs.toLong().toDouble()
        )
      ) {
        throw IllegalArgumentException("media_seek_position_invalid")
      }
      requireMediaSessionBridge().transportMedia(
        sessionId,
        revision.toLong(),
        action,
        positionMs?.toLong(),
      )
    }

    AsyncFunction("deviceContextSnapshot") {
      deviceContextSnapshot()
    }

    AsyncFunction("contactsStatus") {
      contactsStatus()
    }

    AsyncFunction("authorizeContacts") { promise: Promise ->
      val permissions = appContext.permissions
      if (permissions == null) {
        promise.reject("ERR_CONTACTS_PERMISSIONS", "Permissions service unavailable", null)
        return@AsyncFunction
      }
      permissions.askForPermissions(
        PermissionsResponseListener {
          val granted = ContactsProvider.permitted(context())
          preferences().edit().putBoolean(CONTACTS_ENABLED_KEY, granted).apply()
          if (granted) registerPersonalDataObservers()
          promise.resolve(contactsStatus())
        },
        Manifest.permission.READ_CONTACTS,
        Manifest.permission.WRITE_CONTACTS,
      )
    }

    AsyncFunction("setContactsSharingEnabled") { enabled: Boolean ->
      preferences().edit().putBoolean(CONTACTS_ENABLED_KEY, enabled).apply()
      contactsStatus()
    }

    AsyncFunction("searchContacts") { query: String, limit: Int ->
      requireContacts()
      ContactsProvider.search(context(), query, limit.coerceIn(1, 100))
    }

    AsyncFunction("upsertContact") { contact: Map<String, Any?> ->
      requireContacts()
      ContactsProvider.upsert(context(), contact)
    }

    AsyncFunction("pickContacts") { promise: Promise ->
      requireContacts()
      if (pendingContactPicker != null) {
        promise.reject("ERR_CONTACT_PICKER_BUSY", "A contact picker is already open", null)
        return@AsyncFunction
      }
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        promise.reject("ERR_CONTACT_PICKER_FOREGROUND", "The contact picker requires a foreground activity", null)
        return@AsyncFunction
      }
      pendingContactPicker = promise
      activity.startActivityForResult(
        Intent(Intent.ACTION_PICK, ContactsContract.Contacts.CONTENT_URI),
        REQUEST_CONTACT_PICKER,
      )
    }

    AsyncFunction("calendarStatus") {
      calendarStatus()
    }

    AsyncFunction("authorizeCalendarReminders") { promise: Promise ->
      val permissions = appContext.permissions
      if (permissions == null) {
        promise.reject("ERR_CALENDAR_PERMISSIONS", "Permissions service unavailable", null)
        return@AsyncFunction
      }
      permissions.askForPermissions(
        PermissionsResponseListener {
          val granted = CalendarProvider.permitted(context())
          preferences().edit().putBoolean(CALENDAR_ENABLED_KEY, granted).apply()
          if (granted) registerPersonalDataObservers()
          promise.resolve(calendarStatus())
        },
        Manifest.permission.READ_CALENDAR,
        Manifest.permission.WRITE_CALENDAR,
      )
    }

    AsyncFunction("setCalendarRemindersSharingEnabled") { enabled: Boolean ->
      preferences().edit().putBoolean(CALENDAR_ENABLED_KEY, enabled).apply()
      calendarStatus()
    }

    AsyncFunction("queryCalendar") { fromMs: Double, toMs: Double, limit: Int ->
      requireCalendar()
      if (!fromMs.isFinite() || !toMs.isFinite() || fromMs >= toMs) {
        throw IllegalArgumentException("calendar_query_invalid_range")
      }
      CalendarProvider.query(context(), fromMs.toLong(), toMs.toLong(), limit.coerceIn(1, 100))
    }

    AsyncFunction("upsertCalendarEvent") { event: Map<String, Any?> ->
      requireCalendar()
      CalendarProvider.upsert(context(), event)
    }

    // A function that only throws has the type Nothing, which the reified AsyncFunction cannot take as its result type.
    AsyncFunction("upsertReminder") { _: Map<String, Any?> ->
      unsupportedReminders()
    }

    // Foreground-only and deliberately non-persistable. The selected content is copied immediately
    // into bounded process memory and no content URI is returned to JavaScript.
    AsyncFunction("pickDocument") { promise: Promise ->
      if (pendingDocumentPicker != null) {
        promise.reject("ERR_DOCUMENT_PICKER_BUSY", "A document picker is already open", null)
        return@AsyncFunction
      }
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        promise.reject(
          "ERR_DOCUMENT_PICKER_FOREGROUND",
          "The document picker requires a foreground activity",
          null,
        )
        return@AsyncFunction
      }
      pendingDocumentPicker = promise
      activity.startActivityForResult(
        Intent(Intent.ACTION_GET_CONTENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
        },
        REQUEST_DOCUMENT_PICKER,
      )
    }

    // Foreground-only Android Photo Picker (API 33+) with a system document-picker fallback. The
    // selected URI is consumed locally and rerasterized as one metadata-free bounded JPEG.
    AsyncFunction("pickPhoto") { promise: Promise ->
      val accepted = synchronized(photoPickerLock) {
        if (pendingPhotoPicker != null) {
          false
        } else {
          pendingPhotoPicker = promise
          true
        }
      }
      if (!accepted) {
        promise.reject("ERR_PHOTO_PICKER_BUSY", "A photo picker is already open", null)
        return@AsyncFunction
      }
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        takePhotoPickerPromise(promise)
        promise.reject(
          "ERR_PHOTO_PICKER_FOREGROUND",
          "The photo picker requires a foreground activity",
          null,
        )
        return@AsyncFunction
      }
      try {
        activity.startActivityForResult(photoPickerIntent(activity), REQUEST_PHOTO_PICKER)
      } catch (error: Throwable) {
        takePhotoPickerPromise(promise)
        promise.reject(
          "ERR_PHOTO_PICKER",
          error.message ?: "Unable to open the photo picker",
          error,
        )
      }
    }

    OnActivityResult { _, payload ->
      when (payload.requestCode) {
        REQUEST_CONTACT_PICKER -> {
          val promise = pendingContactPicker ?: return@OnActivityResult
          pendingContactPicker = null
          val uri = payload.data?.data
          if (uri == null) {
            promise.resolve(emptyList<Any>())
          } else {
            val contact = ContactsProvider.contactFromUri(context(), uri)
            promise.resolve(if (contact == null) emptyList<Any>() else listOf(contact))
          }
        }
        REQUEST_DOCUMENT_PICKER -> {
          val promise = pendingDocumentPicker ?: return@OnActivityResult
          pendingDocumentPicker = null
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
          } else {
            try {
              promise.resolve(copySelectedDocument(uri))
            } catch (error: Throwable) {
              promise.reject(
                "ERR_DOCUMENT_PICKER_READ",
                error.message ?: "Unable to read the selected document",
                error,
              )
            }
          }
        }
        REQUEST_PHOTO_PICKER -> {
          val promise = synchronized(photoPickerLock) { pendingPhotoPicker }
            ?: return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null) {
            if (takePhotoPickerPromise(promise)) promise.resolve(null)
          } else {
            Thread {
              try {
                val selected = copySelectedPhoto(uri)
                if (takePhotoPickerPromise(promise)) promise.resolve(selected)
              } catch (error: Throwable) {
                if (takePhotoPickerPromise(promise)) {
                  promise.reject(
                    "ERR_PHOTO_PICKER_READ",
                    error.message ?: "Unable to read the selected photo",
                    error,
                  )
                }
              }
            }.apply {
              name = "commandagi-photo-picker"
              isDaemon = true
              start()
            }
          }
        }
      }
    }
  }

  private fun context(): Context = requireNotNull(appContext.reactContext)

  private fun preferences() =
    context().getSharedPreferences(
      CommandagiNotificationListenerService.PREFS,
      Context.MODE_PRIVATE,
    )

  private fun notificationPermissionGranted(): Boolean =
    NotificationManagerCompat.getEnabledListenerPackages(context()).contains(context().packageName)

  private fun notificationStatus(): Map<String, Any> {
    val enabled = preferences().getBoolean(
      CommandagiNotificationListenerService.NOTIFICATION_ENABLED_KEY,
      false,
    )
    val granted = notificationPermissionGranted()
    return linkedMapOf(
      "provider" to "android-notification-listener",
      "platformSupported" to true,
      "sharingEnabled" to (enabled && granted),
      "permissionGranted" to granted,
      "serviceConnected" to (CommandagiNotificationListenerService.instance != null),
    )
  }

  private fun mediaSessionStatus(): Map<String, Any> {
    val enabled = mediaSessionPreferenceEnabled()
    val granted = notificationPermissionGranted()
    val service = CommandagiNotificationListenerService.instance
    val activeCount =
      if (enabled && granted && service != null) {
        runCatching { service.mediaSessionCount() }.getOrDefault(0)
      } else {
        0
      }
    return linkedMapOf(
      "provider" to "android-media-session",
      "platformSupported" to true,
      "sharingEnabled" to (enabled && granted),
      "permissionGranted" to granted,
      "serviceConnected" to (service != null),
      "activeSessionCount" to activeCount.coerceIn(0, 8),
    )
  }

  private fun notificationPreferenceEnabled(): Boolean =
    preferences().getBoolean(
      CommandagiNotificationListenerService.NOTIFICATION_ENABLED_KEY,
      false,
    )

  private fun mediaSessionPreferenceEnabled(): Boolean =
    preferences().getBoolean(
      CommandagiNotificationListenerService.MEDIA_SESSION_ENABLED_KEY,
      false,
    )

  private fun contactsStatus(): Map<String, Any> {
    val granted = ContactsProvider.permitted(context())
    val read = check(Manifest.permission.READ_CONTACTS)
    val write = check(Manifest.permission.WRITE_CONTACTS)
    return mapOf(
      "provider" to "android-contacts-provider",
      "platformSupported" to true,
      "sharingEnabled" to
        (preferences().getBoolean(CONTACTS_ENABLED_KEY, false) && granted),
      "permissionStatus" to if (granted) "granted" else if (read || write) "partial" else "denied",
    )
  }

  private fun calendarStatus(): Map<String, Any> {
    val granted = CalendarProvider.permitted(context())
    val read = check(Manifest.permission.READ_CALENDAR)
    val write = check(Manifest.permission.WRITE_CALENDAR)
    return mapOf(
      "provider" to "android-calendar-provider",
      "platformSupported" to true,
      "sharingEnabled" to
        (preferences().getBoolean(CALENDAR_ENABLED_KEY, false) && granted),
      "eventsPermission" to if (granted) "granted" else if (read || write) "partial" else "denied",
      "remindersPermission" to "unsupported",
      "remindersSupported" to false,
      "note" to "Android has no universal reminders provider.",
    )
  }

  private fun requireContacts() {
    if (!preferences().getBoolean(CONTACTS_ENABLED_KEY, false)) {
      throw IllegalStateException("contacts_not_connected")
    }
    if (!ContactsProvider.permitted(context())) {
      throw SecurityException("contacts_permission_not_granted")
    }
  }

  private fun unsupportedReminders(): Any? {
    throw UnsupportedOperationException("android_has_no_universal_reminders_provider")
  }

  private fun requireCalendar() {
    if (!preferences().getBoolean(CALENDAR_ENABLED_KEY, false)) {
      throw IllegalStateException("calendar_not_connected")
    }
    if (!CalendarProvider.permitted(context())) {
      throw SecurityException("calendar_permission_not_granted")
    }
  }

  private fun check(permission: String): Boolean =
    context().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun registerPersonalDataObservers() {
    val resolver = context().contentResolver
    val handler = Handler(Looper.getMainLooper())
    if (contactsObserver == null && check(Manifest.permission.READ_CONTACTS)) {
      val observer = object : ContentObserver(handler) {
        override fun onChange(selfChange: Boolean, uri: Uri?) {
          if (
            preferences().getBoolean(CONTACTS_ENABLED_KEY, false) &&
            ContactsProvider.permitted(context())
          ) {
            try {
              sendEvent(
                "onContactsChanged",
                mapOf("observedAt" to System.currentTimeMillis().toDouble()),
              )
            } catch (_: Throwable) {}
          }
        }
      }
      try {
        resolver.registerContentObserver(ContactsContract.Contacts.CONTENT_URI, true, observer)
        contactsObserver = observer
      } catch (_: SecurityException) {}
    }
    if (calendarObserver == null && check(Manifest.permission.READ_CALENDAR)) {
      val observer = object : ContentObserver(handler) {
        override fun onChange(selfChange: Boolean, uri: Uri?) {
          if (
            preferences().getBoolean(CALENDAR_ENABLED_KEY, false) &&
            CalendarProvider.permitted(context())
          ) {
            try {
              sendEvent(
                "onCalendarStoreChanged",
                mapOf("observedAt" to System.currentTimeMillis().toDouble()),
              )
            } catch (_: Throwable) {}
          }
        }
      }
      try {
        resolver.registerContentObserver(CalendarContract.CONTENT_URI, true, observer)
        calendarObserver = observer
      } catch (_: SecurityException) {}
    }
  }

  private fun unregisterPersonalDataObservers() {
    val resolver = appContext.reactContext?.contentResolver ?: return
    contactsObserver?.let {
      try {
        resolver.unregisterContentObserver(it)
      } catch (_: Throwable) {}
    }
    calendarObserver?.let {
      try {
        resolver.unregisterContentObserver(it)
      } catch (_: Throwable) {}
    }
    contactsObserver = null
    calendarObserver = null
  }

  private fun requireNotificationBridge(): CommandagiNotificationListenerService {
    if (!preferences().getBoolean(
        CommandagiNotificationListenerService.NOTIFICATION_ENABLED_KEY,
        false,
      )) {
      throw IllegalStateException("notification_center_not_connected")
    }
    if (!notificationPermissionGranted()) {
      throw SecurityException("notification_listener_permission_not_granted")
    }
    return CommandagiNotificationListenerService.instance
      ?: throw IllegalStateException("notification_listener_service_not_connected")
  }

  private fun requireMediaSessionBridge(): CommandagiNotificationListenerService {
    if (!mediaSessionPreferenceEnabled()) {
      throw IllegalStateException("media_session_not_connected")
    }
    if (!notificationPermissionGranted()) {
      throw SecurityException("notification_listener_permission_not_granted")
    }
    return CommandagiNotificationListenerService.instance
      ?: throw IllegalStateException("notification_listener_service_not_connected")
  }

  private fun requireBounded(
    value: String,
    field: String,
    maxLength: Int,
    allowEmpty: Boolean = false,
  ) {
    if ((!allowEmpty && value.isBlank()) || value.length > maxLength) {
      throw IllegalArgumentException("${field}_invalid")
    }
  }

  private fun deviceContextSnapshot(): Map<String, Any> {
    val context = context()
    val battery = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val notificationManager =
      context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val body = linkedMapOf<String, Any>(
      "platform" to "android",
      "osVersion" to Build.VERSION.RELEASE,
      "apiLevel" to Build.VERSION.SDK_INT,
      "manufacturer" to Build.MANUFACTURER,
      "model" to Build.MODEL,
      "locale" to Locale.getDefault().toLanguageTag(),
      "timeZone" to TimeZone.getDefault().id,
      "powerSaveMode" to battery.isPowerSaveMode,
      "notificationsEnabled" to notificationManager.areNotificationsEnabled(),
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      body["thermalState"] = battery.currentThermalStatus
    }
    context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let { state ->
      val level = state.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
      val scale = state.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
      if (level >= 0 && scale > 0) body["batteryLevel"] = level.toDouble() / scale.toDouble()
      body["batteryState"] = state.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
    }
    return body
  }

  private fun copySelectedDocument(uri: Uri): Map<String, Any> {
    val resolver = context().contentResolver
    var name = "Selected file"
    var declaredSize: Long? = null
    resolver.query(
      uri,
      arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
      null,
      null,
      null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
          name = cursor.getString(nameIndex)
        }
        val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
          declaredSize = cursor.getLong(sizeIndex)
        }
      }
    }
    if (declaredSize != null && declaredSize!! > MAX_DOCUMENT_BYTES) {
      throw IllegalArgumentException("document_too_large")
    }

    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    resolver.openInputStream(uri)?.use { input ->
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        if (output.size() + count > MAX_DOCUMENT_BYTES) {
          throw IllegalArgumentException("document_too_large")
        }
        output.write(buffer, 0, count)
      }
    } ?: throw IllegalArgumentException("document_unreadable")
    val bytes = output.toByteArray()
    return mapOf(
      "name" to name,
      "mediaType" to (resolver.getType(uri) ?: "application/octet-stream"),
      "sizeBytes" to bytes.size,
      "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
    )
  }

  private fun photoPickerIntent(activity: Activity): Intent {
    val preferred =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        Intent(MediaStore.ACTION_PICK_IMAGES).apply {
          type = "image/*"
        }
      } else {
        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "image/*"
        }
      }
    if (preferred.resolveActivity(activity.packageManager) != null) return preferred
    return Intent(Intent.ACTION_GET_CONTENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "image/*"
    }
  }

  private fun takePhotoPickerPromise(expected: Promise): Boolean =
    synchronized(photoPickerLock) {
      if (pendingPhotoPicker !== expected) {
        false
      } else {
        pendingPhotoPicker = null
        true
      }
    }

  private fun copySelectedPhoto(uri: Uri): Map<String, Any> {
    val resolver = context().contentResolver
    val orientation = runCatching {
      resolver.openInputStream(uri)?.use { stream ->
        ExifInterface(stream).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } ?: ExifInterface.ORIENTATION_NORMAL
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, bounds)
    } ?: throw IllegalArgumentException("photo_selection_unreadable")
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
      throw IllegalArgumentException("photo_selection_decode_failed")
    }

    var sampleSize = 1
    while (
      bounds.outWidth / sampleSize > MAX_PHOTO_DECODE_DIMENSION ||
      bounds.outHeight / sampleSize > MAX_PHOTO_DECODE_DIMENSION
    ) {
      if (sampleSize >= 1 shl 20) {
        throw IllegalArgumentException("photo_selection_dimensions_invalid")
      }
      sampleSize *= 2
    }
    val options = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    var bitmap = resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, options)
    } ?: throw IllegalArgumentException("photo_selection_decode_failed")

    try {
      if (
        bitmap.width > MAX_PHOTO_DECODE_DIMENSION ||
        bitmap.height > MAX_PHOTO_DECODE_DIMENSION
      ) {
        val scale = minOf(
          MAX_PHOTO_DECODE_DIMENSION.toDouble() / bitmap.width.toDouble(),
          MAX_PHOTO_DECODE_DIMENSION.toDouble() / bitmap.height.toDouble(),
        )
        val scaled = Bitmap.createScaledBitmap(
          bitmap,
          maxOf(1, (bitmap.width * scale).roundToInt()),
          maxOf(1, (bitmap.height * scale).roundToInt()),
          true,
        )
        if (scaled !== bitmap) {
          bitmap.recycle()
          bitmap = scaled
        }
      }

      val oriented = orientPhoto(bitmap, orientation)
      if (oriented !== bitmap) {
        bitmap.recycle()
        bitmap = oriented
      }
      val opaque = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
      Canvas(opaque).apply {
        drawColor(Color.WHITE)
        drawBitmap(bitmap, 0f, 0f, null)
      }
      bitmap.recycle()
      bitmap = opaque
      return encodeBoundedPhoto(bitmap)
    } finally {
      if (!bitmap.isRecycled) bitmap.recycle()
    }
  }

  private fun orientPhoto(source: Bitmap, orientation: Int): Bitmap {
    val matrix = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
      ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
      ExifInterface.ORIENTATION_TRANSPOSE -> {
        matrix.setRotate(90f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
      ExifInterface.ORIENTATION_TRANSVERSE -> {
        matrix.setRotate(-90f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
      else -> return source
    }
    return Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
  }

  private fun encodeBoundedPhoto(initial: Bitmap): Map<String, Any> {
    var bitmap = initial
    try {
      repeat(12) {
        var smallestSize = Int.MAX_VALUE
        for (quality in PHOTO_JPEG_QUALITIES) {
          val output = ByteArrayOutputStream()
          if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)) continue
          val bytes = output.toByteArray()
          smallestSize = minOf(smallestSize, bytes.size)
          if (bytes.isNotEmpty() && bytes.size <= MAX_PHOTO_BYTES) {
            return mapOf(
              "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
              "width" to bitmap.width,
              "height" to bitmap.height,
              "sizeBytes" to bytes.size,
              "mediaType" to "image/jpeg",
            )
          }
        }
        if ((bitmap.width <= 1 && bitmap.height <= 1) || smallestSize == Int.MAX_VALUE) {
          throw IllegalArgumentException("photo_selection_transcode_failed")
        }
        val estimatedScale =
          sqrt(MAX_PHOTO_BYTES.toDouble() / maxOf(1, smallestSize).toDouble()) * 0.9
        val scale = minOf(0.85, maxOf(0.1, estimatedScale))
        val width =
          if (bitmap.width > 1) {
            maxOf(1, minOf(bitmap.width - 1, (bitmap.width * scale).roundToInt()))
          } else {
            1
          }
        val height =
          if (bitmap.height > 1) {
            maxOf(1, minOf(bitmap.height - 1, (bitmap.height * scale).roundToInt()))
          } else {
            1
          }
        val scaled = Bitmap.createScaledBitmap(bitmap, width, height, true)
        if (scaled === bitmap) throw IllegalArgumentException("photo_selection_transcode_failed")
        bitmap.recycle()
        bitmap = scaled
      }
      throw IllegalArgumentException("photo_selection_too_large")
    } finally {
      if (bitmap !== initial && !bitmap.isRecycled) bitmap.recycle()
    }
  }

  internal fun emitNotificationPosted(payload: Map<String, Any>) {
    try {
      sendEvent("onNotificationPosted", payload)
    } catch (_: Throwable) {}
  }

  internal fun emitNotificationRemoved(payload: Map<String, Any>) {
    try {
      sendEvent("onNotificationRemoved", payload)
    } catch (_: Throwable) {}
  }

  internal fun emitNotificationRankingChanged(payload: Map<String, Any>) {
    try {
      sendEvent("onNotificationRankingChanged", payload)
    } catch (_: Throwable) {}
  }

  internal fun emitMediaPlaybackChanged(payload: Map<String, Any>) {
    try {
      sendEvent("onMediaPlaybackChanged", payload)
    } catch (_: Throwable) {}
  }

  companion object {
    @Volatile
    var instance: CommandagiEdgeModule? = null
      private set

    private const val CONTACTS_ENABLED_KEY = "contacts.enabled"
    private const val CALENDAR_ENABLED_KEY = "calendar-reminders.enabled"
    private const val REQUEST_CONTACT_PICKER = 7431
    private const val REQUEST_DOCUMENT_PICKER = 7432
    private const val REQUEST_PHOTO_PICKER = 7433
    private const val MAX_DOCUMENT_BYTES = 512 * 1024
    private const val MAX_PHOTO_BYTES = 512 * 1024
    // Bound peak ARGB/orientation/rerasterization buffers before enforcing the 512 KiB wire ceiling.
    private const val MAX_PHOTO_DECODE_DIMENSION = 2048
    private val PHOTO_JPEG_QUALITIES = intArrayOf(90, 80, 70, 60, 50, 40, 30, 20)
    private const val MAX_MEDIA_POSITION_MS = 7L * 24L * 60L * 60L * 1000L
    private const val MAX_SAFE_REVISION = 9_007_199_254_740_991L
    private val MEDIA_SESSION_ID =
      Regex("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
    private val MEDIA_TRANSPORT_ACTIONS =
      setOf("play", "pause", "stop", "seek", "next", "previous")
  }
}
