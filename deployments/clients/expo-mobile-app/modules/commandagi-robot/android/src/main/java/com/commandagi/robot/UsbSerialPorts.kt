package com.commandagi.robot

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbManager
import android.os.Build
import com.hoho.android.usbserial.driver.UsbSerialDriver
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.driver.UsbSerialProber
import com.hoho.android.usbserial.util.SerialInputOutputManager
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The phone's USB serial ports, as bytes only. Discovery and line set-up for CH340, CP210x, FTDI, PL2303 and CDC-ACM
 * bridges are usb-serial-for-android's. This class lists the ports, asks the person for USB permission, opens a port at
 * a baud rate, writes the bytes JavaScript gives it, and hands back every byte that arrives. It knows no servo protocol
 * and makes no decision: the JavaScript servo-bus session (packages/runtime/adapters/drivers/servo-bus.js) frames,
 * checks and records every goal before it gives the bytes here.
 *
 * A port is "<device name>#<port index>" (a composite board, such as the UpperBody-001 body board, has two ports per
 * device). It never retries a write, never reconnects, and reports a port that ends as closed with the reason.
 */
class UsbSerialPorts(
  private val onData: (String, ByteArray) -> Unit,
  private val onClose: (String, String) -> Unit,
) {
  private class Open(val port: UsbSerialPort, val io: SerialInputOutputManager)

  private val open = HashMap<String, Open>()

  companion object {
    private const val ACTION_USB_PERMISSION = "com.commandagi.robot.USB_PERMISSION"
    private const val WRITE_TIMEOUT_MS = 200
  }

  private fun manager(context: Context) = context.getSystemService(Context.USB_SERVICE) as? UsbManager

  private fun drivers(context: Context): List<UsbSerialDriver> {
    val m = manager(context) ?: return emptyList()
    return UsbSerialProber.getDefaultProber().findAllDrivers(m)
  }

  private fun find(context: Context, id: String): Pair<UsbSerialDriver, Int>? {
    val i = id.lastIndexOf('#')
    if (i < 0) return null
    val name = id.substring(0, i)
    val index = id.substring(i + 1).toIntOrNull() ?: return null
    val d = drivers(context).firstOrNull { it.device.deviceName == name } ?: return null
    return if (index in d.ports.indices) d to index else null
  }

  /** Every port of every compatible board: its id, USB ids, index, and whether permission is granted (names need it). */
  fun list(context: Context): List<Map<String, Any?>> {
    val m = manager(context) ?: return emptyList()
    return drivers(context).flatMap { d ->
      val permitted = m.hasPermission(d.device)
      d.ports.indices.map { index ->
        mapOf(
          "port" to "${d.device.deviceName}#$index",
          "vendorId" to d.device.vendorId,
          "productId" to d.device.productId,
          "index" to index,
          "permitted" to permitted,
          "product" to if (permitted) runCatching { d.device.productName }.getOrNull() else null,
          "serial" to if (permitted) runCatching { d.device.serialNumber }.getOrNull() else null,
        )
      }
    }
  }

  fun isPresent(context: Context): Boolean = drivers(context).isNotEmpty()

  fun isAttached(context: Context): Boolean {
    val m = manager(context) ?: return false
    return drivers(context).any { m.hasPermission(it.device) }
  }

  /** Ask the person for USB permission (the system dialog) for the port's board, or the first board. Returns granted. */
  fun requestPermission(context: Context, id: String?): Boolean {
    val m = manager(context) ?: return false
    val driver = (if (id != null) find(context, id)?.first else drivers(context).firstOrNull()) ?: return false
    if (m.hasPermission(driver.device)) return true
    val latch = CountDownLatch(1)
    var granted = false
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, intent: Intent) {
        if (intent.action == ACTION_USB_PERMISSION) {
          granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
          latch.countDown()
        }
      }
    }
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    val pi = PendingIntent.getBroadcast(context, 0, Intent(ACTION_USB_PERMISSION).setPackage(context.packageName), flags)
    val filter = IntentFilter(ACTION_USB_PERMISSION)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      context.registerReceiver(receiver, filter)
    }
    try {
      m.requestPermission(driver.device, pi)
      latch.await(45, TimeUnit.SECONDS)
    } finally {
      runCatching { context.unregisterReceiver(receiver) }
    }
    return granted
  }

  /** Open one port at `baud`, 8N1, and start handing back what arrives. False when it cannot be opened. */
  fun open(context: Context, id: String, baud: Int): Boolean {
    synchronized(open) { if (open.containsKey(id)) return false }
    val m = manager(context) ?: return false
    val (driver, index) = find(context, id) ?: return false
    if (!m.hasPermission(driver.device)) return false
    val connection = m.openDevice(driver.device) ?: return false
    val port = driver.ports[index]
    port.open(connection)
    port.setParameters(baud, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
    val io = SerialInputOutputManager(port, object : SerialInputOutputManager.Listener {
      override fun onNewData(data: ByteArray) = onData(id, data)
      override fun onRunError(e: Exception) {
        val gone = synchronized(open) { open.remove(id) }
        if (gone != null) {
          runCatching { gone.port.close() }
          onClose(id, "port lost: ${e.message ?: e.javaClass.simpleName}")
        }
      }
    })
    synchronized(open) { open[id] = Open(port, io) }
    io.start()
    return true
  }

  /** Write the bytes once. Throws when the port is not open or the write fails; nothing is retried. */
  fun write(id: String, bytes: ByteArray) {
    val o = synchronized(open) { open[id] } ?: throw IllegalStateException("port $id is not open")
    o.port.write(bytes, WRITE_TIMEOUT_MS)
  }

  fun close(id: String) {
    val o = synchronized(open) { open.remove(id) } ?: return
    runCatching { o.io.stop() }
    runCatching { o.port.close() }
    onClose(id, "closed")
  }

  fun closeAll() {
    val ids = synchronized(open) { open.keys.toList() }
    ids.forEach { close(it) }
  }
}
