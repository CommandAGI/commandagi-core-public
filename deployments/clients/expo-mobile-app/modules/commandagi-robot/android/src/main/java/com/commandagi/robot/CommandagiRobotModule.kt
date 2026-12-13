package com.commandagi.robot

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * CommandagiRobotModule (Android): the phone's USB serial ports as bytes (UsbSerialPorts), so the phone can hold a
 * robot's servo buses over USB-OTG. It moves bytes only. The servo-bus session that frames, clamps, checks the coupled
 * limits and records every goal before it is sent runs in JavaScript (the shared driver,
 * packages/runtime/adapters/drivers/servo-bus.js, through modules/commandagi-robot/index.ts). No rule and no number of
 * a robot is here, so nothing on this side can send a goal that the driver refused.
 */
class CommandagiRobotModule : Module() {
  private val ports = UsbSerialPorts(
    onData = { port, bytes -> sendEvent("onSerialData", mapOf("port" to port, "data" to Base64.encodeToString(bytes, Base64.NO_WRAP))) },
    onClose = { port, reason -> sendEvent("onSerialClose", mapOf("port" to port, "reason" to reason)) },
  )

  private val context
    get() = requireNotNull(appContext.reactContext) { "React context unavailable" }

  override fun definition() = ModuleDefinition {
    Name("CommandagiRobot")

    Events("onSerialData", "onSerialClose")

    AsyncFunction("isSerialPresent") {
      runCatching { ports.isPresent(context) }.getOrDefault(false)
    }

    AsyncFunction("isSerialAttached") {
      runCatching { ports.isAttached(context) }.getOrDefault(false)
    }

    AsyncFunction("listPorts") {
      runCatching { ports.list(context) }.getOrDefault(emptyList())
    }

    AsyncFunction("requestSerialPermission") { port: String? ->
      runCatching { ports.requestPermission(context, port) }.getOrDefault(false)
    }

    AsyncFunction("openPort") { port: String, baud: Int ->
      runCatching { ports.open(context, port, baud) }.getOrDefault(false)
    }

    // A failed write rejects: the session then disarms and records the state as unknown.
    AsyncFunction("writePort") { port: String, data: String ->
      ports.write(port, Base64.decode(data, Base64.NO_WRAP))
    }

    AsyncFunction("closePort") { port: String ->
      ports.close(port)
    }

    OnDestroy {
      // Releases the USB handles. Torque is the session's to set (its close), not this side's.
      ports.closeAll()
    }
  }
}
