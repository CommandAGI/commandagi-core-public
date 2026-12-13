package com.commandagi.sensors

import org.json.JSONArray
import org.json.JSONObject

/**
 * Honest BLE force/tactile seam (Android mirror of the iOS CoreBluetooth seam).
 *
 * The real transport would use android.bluetooth.le (BluetoothLeScanner → GATT → characteristic
 * notifications) to a configured force peripheral. Until such a peripheral connects and delivers
 * decoded readings, `isAvailable()` is false and `pullForceJson()` returns null — never faked.
 *
 * `forceServiceUuid` / `forceCharacteristicUuid` and `decode()` are the per-hardware seam points.
 */
class ForceProvider {
  // Set to your hardware's GATT UUIDs to activate scanning + connection.
  private val forceServiceUuid: String? = null

  @Volatile private var connected = false
  private val lock = Any()
  private var latestReadings: List<Map<String, Any>> = emptyList()
  private var latestT: Double = 0.0

  fun isAvailable(): Boolean {
    synchronized(lock) {
      return connected && latestReadings.isNotEmpty()
    }
  }

  fun stop() {
    synchronized(lock) {
      connected = false
      latestReadings = emptyList()
    }
  }

  /** force-v1 JSON: {"readings":[...],"t":..,"frame":..} or null when no peripheral is connected. */
  fun pullForceJson(): String? {
    val (readings, t) = synchronized(lock) { Pair(latestReadings, latestT) }
    if (!connected || readings.isEmpty()) return null

    val arr = JSONArray()
    for (r in readings) arr.put(JSONObject(r))
    val payload = JSONObject()
    payload.put("readings", arr)
    payload.put("t", t)
    payload.put("frame", "glove")
    return payload.toString()
  }

  /** Decode raw GATT bytes → sparse readings. Implement per hardware; [] keeps the seam honest. */
  @Suppress("UNUSED_PARAMETER")
  private fun decode(bytes: ByteArray): List<Map<String, Any>> = emptyList()
}
