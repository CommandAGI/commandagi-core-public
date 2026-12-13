package com.commandagi.health

import android.content.Intent
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class CommandagiHealthModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val permissionContract = PermissionController.createRequestPermissionResultContract()
  private var pendingPermission: Promise? = null
  private val enabledKey = "edge.health-connect.enabled"

  private val readPermissions = setOf(
    HealthPermission.getReadPermission(StepsRecord::class),
    HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class),
    HealthPermission.getReadPermission(HeartRateRecord::class),
    HealthPermission.getReadPermission(SleepSessionRecord::class),
    HealthPermission.getReadPermission(ExerciseSessionRecord::class),
  )

  override fun definition() = ModuleDefinition {
    Name("CommandagiHealth")

    AsyncFunction("providerId") { "health-connect" }

    AsyncFunction("isAvailable") { integration: String ->
      integration == "health-connect" && sdkAvailable()
    }

    AsyncFunction("status") { integration: String, promise: Promise ->
      resolveStatus(integration, promise)
    }

    AsyncFunction("authorize") { integration: String, _: List<String>, promise: Promise ->
      val activity = appContext.activityProvider?.currentActivity
      if (integration != "health-connect" || !sdkAvailable() || activity == null) {
        resolveStatus(integration, promise)
        return@AsyncFunction
      }
      if (pendingPermission != null) {
        promise.reject("ERR_HEALTH_AUTHORIZATION_BUSY", "A Health Connect permission request is already open", null)
        return@AsyncFunction
      }
      pendingPermission = promise
      activity.startActivityForResult(
        permissionContract.createIntent(activity, readPermissions),
        REQUEST_HEALTH_PERMISSIONS,
      )
    }

    AsyncFunction("disconnect") { integration: String, promise: Promise ->
      if (integration == "health-connect") preferences().edit().putBoolean(enabledKey, false).apply()
      resolveStatus(integration, promise)
    }

    AsyncFunction("summary") {
      integration: String, fromMs: Double, toMs: Double, promise: Promise ->
      if (integration != "health-connect" || !sdkAvailable()) {
        promise.reject("ERR_HEALTH_UNAVAILABLE", "Health Connect is unavailable on this device", null)
        return@AsyncFunction
      }
      if (!preferences().getBoolean(enabledKey, false)) {
        promise.reject("ERR_HEALTH_NOT_CONNECTED", "Health Connect sharing is disabled in CommandAGI", null)
        return@AsyncFunction
      }
      val from = Instant.ofEpochMilli(fromMs.toLong())
      val to = Instant.ofEpochMilli(toMs.toLong())
      if (!from.isBefore(to)) {
        promise.reject("ERR_HEALTH_RANGE", "The health summary time range is invalid", null)
        return@AsyncFunction
      }
      scope.launch {
        try {
          promise.resolve(querySummary(from, to))
        } catch (error: Throwable) {
          promise.reject("ERR_HEALTH_QUERY", error.message ?: "Health Connect query failed", error)
        }
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != REQUEST_HEALTH_PERMISSIONS) return@OnActivityResult
      val promise = pendingPermission ?: return@OnActivityResult
      pendingPermission = null
      val granted = permissionContract.parseResult(payload.resultCode, payload.data as Intent?)
      val enabled = granted.isNotEmpty()
      preferences().edit().putBoolean(enabledKey, enabled).apply()
      resolveStatus("health-connect", promise)
    }

    OnDestroy {
      pendingPermission?.reject("ERR_HEALTH_AUTHORIZATION_CANCELLED", "Health permission request was cancelled", null)
      pendingPermission = null
      scope.cancel()
    }
  }

  private fun context() = requireNotNull(appContext.reactContext)

  private fun preferences() =
    context().getSharedPreferences("commandagi-health", android.content.Context.MODE_PRIVATE)

  private fun sdkAvailable(): Boolean =
    appContext.reactContext?.let {
      HealthConnectClient.getSdkStatus(it) == HealthConnectClient.SDK_AVAILABLE
    } ?: false

  private fun resolveStatus(integration: String, promise: Promise) {
    if (integration != "health-connect" || !sdkAvailable()) {
      promise.resolve(statusBody(emptySet(), false))
      return
    }
    scope.launch {
      try {
        val granted = HealthConnectClient.getOrCreate(context())
          .permissionController
          .getGrantedPermissions()
        promise.resolve(statusBody(granted, true))
      } catch (_: Throwable) {
        promise.resolve(statusBody(emptySet(), true))
      }
    }
  }

  private fun statusBody(granted: Set<String>, available: Boolean): Map<String, Any> = mapOf(
    "provider" to "health-connect",
    "available" to available,
    "sharingEnabled" to
      (preferences().getBoolean(enabledKey, false) && granted.isNotEmpty()),
    "granted" to granted.toList().sorted(),
  )

  private suspend fun querySummary(from: Instant, to: Instant): Map<String, Any> {
    val client = HealthConnectClient.getOrCreate(context())
    val granted = client.permissionController.getGrantedPermissions()
    if (granted.isEmpty()) {
      throw IllegalStateException("No Health Connect read permissions are currently granted")
    }
    val time = TimeRangeFilter.between(from, to)
    val canReadSteps = granted.contains(HealthPermission.getReadPermission(StepsRecord::class))
    val canReadEnergy =
      granted.contains(HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class))
    val canReadHeart = granted.contains(HealthPermission.getReadPermission(HeartRateRecord::class))
    val canReadSleep = granted.contains(HealthPermission.getReadPermission(SleepSessionRecord::class))
    val canReadExercise =
      granted.contains(HealthPermission.getReadPermission(ExerciseSessionRecord::class))

    val steps = if (canReadSteps) client.aggregate(
      AggregateRequest(metrics = setOf(StepsRecord.COUNT_TOTAL), timeRangeFilter = time),
    )[StepsRecord.COUNT_TOTAL] ?: 0L else null
    val energy = if (canReadEnergy) client.aggregate(
      AggregateRequest(
        metrics = setOf(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL),
        timeRangeFilter = time,
      ),
    )[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories ?: 0.0 else null
    val heart = if (canReadHeart) client.readRecords(
      ReadRecordsRequest(recordType = HeartRateRecord::class, timeRangeFilter = time),
    ).records.flatMap { it.samples } else emptyList()
    val sleep = if (canReadSleep) client.readRecords(
      ReadRecordsRequest(recordType = SleepSessionRecord::class, timeRangeFilter = time),
    ).records else emptyList()
    val workouts = if (canReadExercise) client.readRecords(
      ReadRecordsRequest(recordType = ExerciseSessionRecord::class, timeRangeFilter = time),
    ).records else emptyList()

    val body = linkedMapOf<String, Any>(
      "from" to from.toEpochMilli().toDouble(),
      "to" to to.toEpochMilli().toDouble(),
    )
    if (steps != null) body["steps"] = steps
    if (energy != null) body["activeEnergyKcal"] = energy
    if (canReadSleep) {
      body["sleep"] = mapOf(
        "minutes" to sleep.sumOf { Duration.between(it.startTime, it.endTime).toMinutes() },
        "sessions" to sleep.size,
      )
    }
    if (canReadExercise) {
      body["workouts"] = mapOf(
        "minutes" to workouts.sumOf { Duration.between(it.startTime, it.endTime).toMinutes() },
        "sessions" to workouts.size,
      )
    }
    if (heart.isNotEmpty()) {
      body["heartRate"] = mapOf(
        "averageBpm" to heart.map { it.beatsPerMinute }.average(),
        "samples" to heart.size,
      )
    }
    return body
  }

  companion object {
    private const val REQUEST_HEALTH_PERMISSIONS = 7314
  }
}
