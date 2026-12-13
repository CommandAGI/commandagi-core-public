package com.commandagi.edge

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSession
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.util.UUID

/**
 * User-consented view of Android's active notification center and active media sessions.
 *
 * The OS owns authorization and binds this service only after the user enables notification access.
 * We intentionally persist neither notification nor media content: every list/action request resolves
 * against Android's current active state, so revocation or dismissal takes effect immediately. Media
 * routing also requires its own app-local toggle; it never inherits notification-content sharing.
 */
class CommandagiNotificationListenerService : NotificationListenerService() {
  private val main = Handler(Looper.getMainLooper())
  private val mediaSessions = LinkedHashMap<MediaSession.Token, TrackedMediaSession>()
  private var mediaOrder: List<MediaSession.Token> = emptyList()
  private var activeSessionsListener: MediaSessionManager.OnActiveSessionsChangedListener? = null
  private val mediaEmitRunnable = Runnable {
    synchronized(this) {
      if (mediaSharingEnabled()) emitMediaPlaybackChanged()
    }
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    instance = this
    if (mediaSharingEnabled()) startMediaObservation()
  }

  override fun onListenerDisconnected() {
    stopMediaObservation()
    if (instance === this) instance = null
    super.onListenerDisconnected()
  }

  override fun onDestroy() {
    stopMediaObservation()
    if (instance === this) instance = null
    super.onDestroy()
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    super.onNotificationPosted(sbn)
    if (mediaSharingEnabled()) refreshMediaSessions()
    if (sbn == null || !sharingEnabled()) return
    CommandagiEdgeModule.instance?.emitNotificationPosted(
      mapOf(
        "observedAt" to System.currentTimeMillis().toDouble(),
        "notification" to normalized(sbn),
      ),
    )
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification?) {
    emitRemoved(sbn, null)
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
    emitRemoved(sbn, null)
  }

  override fun onNotificationRemoved(
    sbn: StatusBarNotification?,
    rankingMap: RankingMap?,
    reason: Int,
  ) {
    // Do not call super here: its overload chain invokes the one-argument callback above, which
    // would publish the same removal twice on modern Android.
    emitRemoved(sbn, reason)
  }

  private fun emitRemoved(sbn: StatusBarNotification?, reason: Int?) {
    if (mediaSharingEnabled()) refreshMediaSessions()
    if (sbn == null || !sharingEnabled()) return
    val payload = linkedMapOf<String, Any>(
      "observedAt" to System.currentTimeMillis().toDouble(),
      "notification" to normalized(sbn),
    )
    if (reason != null) payload["reason"] = reason
    CommandagiEdgeModule.instance?.emitNotificationRemoved(
      payload,
    )
  }

  override fun onNotificationRankingUpdate(rankingMap: RankingMap?) {
    super.onNotificationRankingUpdate(rankingMap)
    if (mediaSharingEnabled()) refreshMediaSessions()
    if (rankingMap == null || !sharingEnabled()) return
    CommandagiEdgeModule.instance?.emitNotificationRankingChanged(
      mapOf(
        "observedAt" to System.currentTimeMillis().toDouble(),
        "notificationIds" to rankingMap.orderedKeys.take(MAX_NOTIFICATIONS),
      ),
    )
  }

  fun normalizedNotifications(limit: Int): List<Map<String, Any>> =
    (activeNotifications ?: emptyArray())
      .sortedWith(compareByDescending<StatusBarNotification> { it.postTime }.thenBy { it.key })
      .take(limit.coerceIn(1, MAX_NOTIFICATIONS))
      .map { normalized(it) }

  fun openNotification(key: String): Map<String, Any> {
    val sbn = find(key)
    val pending = sbn.notification.contentIntent
      ?: throw IllegalStateException("notification_has_no_open_action")
    send(pending, null)
    return mapOf("opened" to true, "notificationId" to sbn.key)
  }

  fun dismissNotification(key: String): Map<String, Any> {
    val sbn = find(key)
    if (!sbn.isClearable) throw IllegalStateException("notification_is_not_dismissible")
    cancelNotification(sbn.key)
    return mapOf("dismissed" to true, "notificationId" to sbn.key)
  }

  fun replyToNotification(key: String, actionId: String, text: String): Map<String, Any> {
    val sbn = find(key)
    return replyToNotification(sbn, actionId, text)
  }

  fun replyToNotificationForPackages(
    key: String,
    actionId: String,
    text: String,
    allowedPackages: Set<String>,
  ): Map<String, Any> {
    val sbn = find(key)
    if (!allowedPackages.contains(sbn.packageName)) {
      throw SecurityException("notification_package_not_allowed")
    }
    return replyToNotification(sbn, actionId, text)
  }

  @Synchronized
  fun mediaSessionsSnapshot(): Map<String, Any> {
    require(mediaSharingEnabled()) { "media_session_not_connected" }
    val changed = syncMediaControllers(activeMediaControllers())
    if (changed) scheduleMediaPlaybackChanged()
    return mediaSnapshot()
  }

  @Synchronized
  fun mediaSessionCount(): Int {
    if (!mediaSharingEnabled()) return 0
    val changed = syncMediaControllers(activeMediaControllers())
    if (changed) scheduleMediaPlaybackChanged()
    return mediaOrder.size
  }

  @Synchronized
  fun setMediaObservationEnabled(enabled: Boolean) {
    if (enabled) startMediaObservation() else stopMediaObservation()
  }

  @Synchronized
  fun transportMedia(
    sessionId: String,
    revision: Long,
    action: String,
    positionMs: Long?,
  ): Map<String, Any> {
    require(mediaSharingEnabled()) { "media_session_not_connected" }
    syncMediaControllers(activeMediaControllers())
    val tracked = mediaSessions.values.firstOrNull { it.id == sessionId }
      ?: throw IllegalArgumentException("media_session_not_found")
    if (tracked.revision != revision) {
      throw IllegalStateException("media_session_revision_stale")
    }
    val supported = supportedMediaActions(tracked.controller.playbackState?.actions ?: 0L)
    if (!supported.contains(action)) {
      throw UnsupportedOperationException("media_transport_action_unsupported")
    }
    val controls = tracked.controller.transportControls
    try {
      when (action) {
        "play" -> controls.play()
        "pause" -> controls.pause()
        "stop" -> controls.stop()
        "next" -> controls.skipToNext()
        "previous" -> controls.skipToPrevious()
        "seek" -> {
          val target = positionMs
            ?: throw IllegalArgumentException("media_seek_position_required")
          if (target < 0L || target > MAX_MEDIA_POSITION_MS) {
            throw IllegalArgumentException("media_seek_position_invalid")
          }
          val duration = tracked.controller.metadata?.getLong(MediaMetadata.METADATA_KEY_DURATION)
          if (duration != null && duration > 0L && target > duration) {
            throw IllegalArgumentException("media_seek_position_invalid")
          }
          controls.seekTo(target)
        }
        else -> throw UnsupportedOperationException("media_transport_action_unsupported")
      }
    } catch (error: SecurityException) {
      throw IllegalStateException("media_transport_refused", error)
    }
    return linkedMapOf(
      "requested" to true,
      "sessionId" to tracked.id,
      "revision" to tracked.revision.toDouble(),
      "action" to action,
    )
  }

  private fun replyToNotification(
    sbn: StatusBarNotification,
    actionId: String,
    text: String,
  ): Map<String, Any> {
    val index = actionId.toIntOrNull()
      ?: throw IllegalArgumentException("notification_action_id_invalid")
    val actions = sbn.notification.actions ?: emptyArray()
    val action = actions.getOrNull(index)
      ?: throw IllegalArgumentException("notification_action_not_found")
    val inputs = action.remoteInputs?.filter {
      it.allowFreeFormInput || !it.choices.isNullOrEmpty()
    }.orEmpty()
    if (inputs.isEmpty()) throw IllegalStateException("notification_action_does_not_accept_reply")
    val input = inputs.firstOrNull { it.allowFreeFormInput }
      ?: inputs.firstOrNull { candidate ->
        candidate.choices?.any { choice -> choice.toString() == text } == true
      }
      ?: throw IllegalArgumentException("notification_reply_choice_required")

    val intent = Intent()
    val results = Bundle()
    results.putCharSequence(input.resultKey, text)
    RemoteInput.addResultsToIntent(arrayOf(input), intent, results)
    send(
      action.actionIntent ?: throw IllegalStateException("notification_action_expired"),
      intent,
    )
    return mapOf(
      "replied" to true,
      "notificationId" to sbn.key,
      "actionId" to actionId,
    )
  }

  private fun find(key: String): StatusBarNotification =
    (activeNotifications ?: emptyArray()).firstOrNull { it.key == key }
      ?: throw IllegalArgumentException("notification_not_found")

  private fun send(pending: PendingIntent, fillIn: Intent?) {
    try {
      if (fillIn == null) pending.send() else pending.send(this, 0, fillIn)
    } catch (error: PendingIntent.CanceledException) {
      throw IllegalStateException("notification_action_expired", error)
    }
  }

  private fun normalized(sbn: StatusBarNotification): Map<String, Any> {
    val notification = sbn.notification
    val extras = notification.extras ?: Bundle.EMPTY
    val replyActions = notification.actions.orEmpty().mapIndexedNotNull { index, action ->
      val inputs = action.remoteInputs?.filter {
        it.allowFreeFormInput || !it.choices.isNullOrEmpty()
      }.orEmpty()
      if (inputs.isEmpty()) null else linkedMapOf<String, Any>(
        "id" to index.toString(),
        "title" to clean(action.title ?: "Reply"),
        "allowsFreeForm" to inputs.any { it.allowFreeFormInput },
        "choices" to inputs.flatMap { input ->
          input.choices?.map(::clean).orEmpty()
        }.distinct().take(MAX_CHOICES),
      )
    }
    val body = linkedMapOf<String, Any>(
      "id" to sbn.key,
      "packageName" to sbn.packageName,
      "appLabel" to appLabel(sbn.packageName),
      "postedAt" to sbn.postTime.toDouble(),
      "canOpen" to (notification.contentIntent != null),
      "canDismiss" to sbn.isClearable,
      "replyActions" to replyActions,
    )
    putText(body, "title", extras.getCharSequence(Notification.EXTRA_TITLE))
    putText(
      body,
      "text",
      extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
        ?: extras.getCharSequence(Notification.EXTRA_TEXT),
    )
    putText(body, "subText", extras.getCharSequence(Notification.EXTRA_SUB_TEXT))
    putText(body, "summaryText", extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT))
    putText(body, "conversationTitle", extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE))
    notification.category?.let { body["category"] = clean(it) }
    sbn.groupKey?.takeIf { it.isNotBlank() }?.let { body["groupId"] = clean(it) }
    body["isGroupSummary"] =
      (notification.flags and Notification.FLAG_GROUP_SUMMARY) == Notification.FLAG_GROUP_SUMMARY
    return body
  }

  private fun putText(target: MutableMap<String, Any>, key: String, value: CharSequence?) {
    value?.let(::clean)?.takeIf { it.isNotBlank() }?.let { target[key] = it }
  }

  private fun appLabel(packageName: String): String = try {
    val info = packageManager.getApplicationInfo(packageName, 0)
    clean(packageManager.getApplicationLabel(info))
  } catch (_: Throwable) {
    packageName
  }

  private fun clean(value: CharSequence): String =
    value.toString().replace(WHITESPACE, " ").trim().take(MAX_TEXT_LENGTH)

  @Synchronized
  private fun startMediaObservation() {
    if (!mediaSharingEnabled()) return
    if (activeSessionsListener == null) {
      val listener = MediaSessionManager.OnActiveSessionsChangedListener { controllers ->
        synchronized(this) {
          if (
            mediaSharingEnabled() &&
            syncMediaControllers(controllers.orEmpty())
          ) scheduleMediaPlaybackChanged()
        }
      }
      try {
        mediaSessionManager().addOnActiveSessionsChangedListener(listener, component(this), main)
        activeSessionsListener = listener
      } catch (_: Throwable) {
        return
      }
    }
    if (syncMediaControllers(activeMediaControllers())) scheduleMediaPlaybackChanged()
  }

  @Synchronized
  private fun stopMediaObservation() {
    activeSessionsListener?.let { listener ->
      runCatching { mediaSessionManager().removeOnActiveSessionsChangedListener(listener) }
    }
    activeSessionsListener = null
    main.removeCallbacks(mediaEmitRunnable)
    mediaSessions.values.forEach { tracked ->
      tracked.callback?.let { callback ->
        runCatching { tracked.controller.unregisterCallback(callback) }
      }
    }
    mediaSessions.clear()
    mediaOrder = emptyList()
  }

  @Synchronized
  private fun refreshMediaSessions() {
    if (!mediaSharingEnabled()) {
      stopMediaObservation()
      return
    }
    startMediaObservation()
  }

  private fun activeMediaControllers(): List<MediaController> =
    try {
      mediaSessionManager().getActiveSessions(component(this)).take(MAX_MEDIA_SESSIONS)
    } catch (_: Throwable) {
      emptyList()
    }

  @Synchronized
  private fun syncMediaControllers(controllers: List<MediaController>): Boolean {
    val current = controllers.take(MAX_MEDIA_SESSIONS)
    val tokens = current.map { it.sessionToken }
    var changed = tokens != mediaOrder

    val removed = mediaSessions.keys.filterNot(tokens::contains)
    for (token in removed) {
      mediaSessions.remove(token)?.let { tracked ->
        tracked.callback?.let { callback ->
          runCatching { tracked.controller.unregisterCallback(callback) }
        }
      }
      changed = true
    }

    for (controller in current) {
      val token = controller.sessionToken
      var tracked = mediaSessions[token]
      if (tracked == null) {
        tracked = TrackedMediaSession(controller = controller, id = UUID.randomUUID().toString())
        mediaSessions[token] = tracked
        registerMediaCallback(token, tracked)
        changed = true
      } else if (tracked.controller !== controller) {
        tracked.callback?.let { callback ->
          runCatching { tracked.controller.unregisterCallback(callback) }
        }
        tracked.controller = controller
        registerMediaCallback(token, tracked)
      }
      val fingerprint = mediaSessionBody(tracked, includeRevision = false).toString()
      if (tracked.fingerprint.isNotEmpty() && tracked.fingerprint != fingerprint) {
        tracked.revision += 1L
        changed = true
      }
      tracked.fingerprint = fingerprint
    }
    mediaOrder = tokens
    return changed
  }

  private fun registerMediaCallback(
    token: MediaSession.Token,
    tracked: TrackedMediaSession,
  ) {
    val callback = object : MediaController.Callback() {
      override fun onPlaybackStateChanged(state: PlaybackState?) = mediaChanged(token)
      override fun onMetadataChanged(metadata: MediaMetadata?) = mediaChanged(token)
      override fun onSessionDestroyed() = mediaChanged(token)
    }
    tracked.callback = callback
    runCatching { tracked.controller.registerCallback(callback, main) }
  }

  private fun mediaChanged(token: MediaSession.Token) {
    synchronized(this) {
      if (!mediaSharingEnabled() || !mediaSessions.containsKey(token)) return
      if (syncMediaControllers(activeMediaControllers())) scheduleMediaPlaybackChanged()
    }
  }

  private fun mediaSnapshot(): Map<String, Any> =
    linkedMapOf(
      "capturedAt" to System.currentTimeMillis().toDouble(),
      "sessions" to mediaOrder.mapNotNull { token ->
        mediaSessions[token]?.let { mediaSessionBody(it, includeRevision = true) }
      },
    )

  private fun mediaSessionBody(
    tracked: TrackedMediaSession,
    includeRevision: Boolean,
  ): Map<String, Any> {
    val controller = tracked.controller
    val metadata = controller.metadata
    val playback = controller.playbackState
    val body = linkedMapOf<String, Any>(
      "sessionId" to tracked.id,
      "packageName" to cleanMediaText(controller.packageName, MAX_MEDIA_IDENTIFIER),
      "appLabel" to cleanMediaText(appLabel(controller.packageName), MAX_MEDIA_IDENTIFIER),
      "state" to playbackStateName(playback?.state),
      "supportedActions" to supportedMediaActions(playback?.actions ?: 0L),
    )
    if (includeRevision) body["revision"] = tracked.revision.toDouble()
    (
      mediaText(metadata, MediaMetadata.METADATA_KEY_TITLE, MAX_MEDIA_TEXT)
        ?: mediaText(metadata, MediaMetadata.METADATA_KEY_DISPLAY_TITLE, MAX_MEDIA_TEXT)
    )?.let { body["title"] = it }
    (
      mediaText(metadata, MediaMetadata.METADATA_KEY_ARTIST, MAX_MEDIA_TEXT)
        ?: mediaText(metadata, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, MAX_MEDIA_TEXT)
    )?.let { body["artist"] = it }
    mediaText(metadata, MediaMetadata.METADATA_KEY_ALBUM, MAX_MEDIA_TEXT)
      ?.let { body["album"] = it }
    playback?.position?.takeIf { it >= 0L }?.let {
      body["positionMs"] = it.coerceAtMost(MAX_MEDIA_POSITION_MS).toDouble()
    }
    metadata?.getLong(MediaMetadata.METADATA_KEY_DURATION)?.takeIf { it > 0L }?.let {
      body["durationMs"] = it.coerceAtMost(MAX_MEDIA_POSITION_MS).toDouble()
    }
    playback?.playbackSpeed?.takeIf { it.isFinite() }?.let {
      body["speed"] = it.coerceIn(-MAX_MEDIA_SPEED, MAX_MEDIA_SPEED).toDouble()
    }
    return body
  }

  private fun mediaText(metadata: MediaMetadata?, key: String, limit: Int): String? =
    metadata?.getText(key)?.let { cleanMediaText(it, limit) }?.takeIf { it.isNotBlank() }

  private fun cleanMediaText(value: CharSequence, limit: Int): String {
    val bounded = value.toString()
      .filter { it >= ' ' && it !in '\u202A'..'\u202E' && it !in '\u2066'..'\u2069' }
      .replace(WHITESPACE, " ")
      .trim()
      .take(limit)
    return if (bounded.lastOrNull()?.isHighSurrogate() == true) bounded.dropLast(1) else bounded
  }

  private fun supportedMediaActions(actions: Long): List<String> {
    val supported = ArrayList<String>()
    if (
      actions and PlaybackState.ACTION_PLAY != 0L ||
      actions and PlaybackState.ACTION_PLAY_PAUSE != 0L
    ) supported.add("play")
    if (
      actions and PlaybackState.ACTION_PAUSE != 0L ||
      actions and PlaybackState.ACTION_PLAY_PAUSE != 0L
    ) supported.add("pause")
    if (actions and PlaybackState.ACTION_STOP != 0L) supported.add("stop")
    if (actions and PlaybackState.ACTION_SEEK_TO != 0L) supported.add("seek")
    if (actions and PlaybackState.ACTION_SKIP_TO_NEXT != 0L) supported.add("next")
    if (actions and PlaybackState.ACTION_SKIP_TO_PREVIOUS != 0L) supported.add("previous")
    return supported
  }

  private fun playbackStateName(state: Int?): String =
    when (state) {
      PlaybackState.STATE_PLAYING -> "playing"
      PlaybackState.STATE_PAUSED -> "paused"
      PlaybackState.STATE_STOPPED -> "stopped"
      PlaybackState.STATE_BUFFERING -> "buffering"
      PlaybackState.STATE_CONNECTING -> "connecting"
      PlaybackState.STATE_FAST_FORWARDING -> "fast-forwarding"
      PlaybackState.STATE_REWINDING -> "rewinding"
      PlaybackState.STATE_SKIPPING_TO_NEXT -> "skipping-next"
      PlaybackState.STATE_SKIPPING_TO_PREVIOUS -> "skipping-previous"
      PlaybackState.STATE_SKIPPING_TO_QUEUE_ITEM -> "skipping-queue"
      PlaybackState.STATE_ERROR -> "error"
      else -> "none"
    }

  private fun scheduleMediaPlaybackChanged() {
    main.removeCallbacks(mediaEmitRunnable)
    main.postDelayed(mediaEmitRunnable, MEDIA_EVENT_COALESCE_MS)
  }

  private fun emitMediaPlaybackChanged() {
    CommandagiEdgeModule.instance?.emitMediaPlaybackChanged(
      mapOf(
        "observedAt" to System.currentTimeMillis().toDouble(),
        "sessions" to (mediaSnapshot()["sessions"] ?: emptyList<Any>()),
      ),
    )
  }

  private fun mediaSessionManager(): MediaSessionManager =
    getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager

  private fun sharingEnabled(): Boolean =
    getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .getBoolean(NOTIFICATION_ENABLED_KEY, false)

  private fun mediaSharingEnabled(): Boolean =
    getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .getBoolean(MEDIA_SESSION_ENABLED_KEY, false)

  companion object {
    @Volatile
    var instance: CommandagiNotificationListenerService? = null
      private set

    const val PREFS = "commandagi-edge"
    const val NOTIFICATION_ENABLED_KEY = "notification-center.enabled"
    const val MEDIA_SESSION_ENABLED_KEY = "media-session.enabled"
    private const val MAX_NOTIFICATIONS = 100
    private const val MAX_CHOICES = 20
    private const val MAX_TEXT_LENGTH = 4096
    private const val MAX_MEDIA_SESSIONS = 8
    private const val MAX_MEDIA_TEXT = 512
    private const val MAX_MEDIA_IDENTIFIER = 256
    private const val MAX_MEDIA_POSITION_MS = 7L * 24L * 60L * 60L * 1000L
    private const val MAX_MEDIA_SPEED = 16F
    private const val MEDIA_EVENT_COALESCE_MS = 100L
    private val WHITESPACE = Regex("\\s+")

    fun component(context: Context): ComponentName =
      ComponentName(context, CommandagiNotificationListenerService::class.java)
  }

  private data class TrackedMediaSession(
    var controller: MediaController,
    val id: String,
    var revision: Long = 1L,
    var fingerprint: String = "",
    var callback: MediaController.Callback? = null,
  )
}
