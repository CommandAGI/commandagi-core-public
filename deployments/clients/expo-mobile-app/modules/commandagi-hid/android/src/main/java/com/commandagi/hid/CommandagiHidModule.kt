package com.commandagi.hid

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothHidDevice
import android.bluetooth.BluetoothHidDeviceAppSdpSettings
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/**
 * THIS PHONE, AS A BLUETOOTH MOUSE AND KEYBOARD.
 *
 * `BluetoothHidDevice` (API 28+) lets an app register a HID descriptor and send input reports to a
 * paired host. The host sees an ordinary accessory — which is the entire point: a target that forbids
 * third-party apps from injecting input still accepts a pointer, because a pointer is not an app.
 * That is how an iPhone gets driven without jailbreaking anything, and it is why this module exists at
 * all rather than the control living inside the target.
 *
 * The TS layer speaks `HidControl` and this speaks reports; the mapping between them lives in
 * `../../index.ts` so it is shared with every other provider and cannot drift per-platform.
 *
 * ## What this is NOT
 *
 * Not a scanner and not a pairing UI. Android's own Bluetooth settings own pairing, and duplicating
 * that is both worse and impossible to do well — an app cannot make a host trust it. So `connect`
 * waits for a host to connect to US, and `available` reports honestly whether one has.
 */
class CommandagiHidModule : Module() {

    private var proxy: BluetoothHidDevice? = null
    /** The host currently accepting our reports; null when nothing is connected. */
    private var host: BluetoothDevice? = null
    private var registered = false
    private val executor = Executors.newSingleThreadExecutor()

    /** Buttons currently held, as the mouse report's bitmask — `down`/`up` mutate it so a DRAG is a
     *  real held button rather than a click that happens to be near another click. */
    private var heldButtons = 0

    private val context: Context
        get() = requireNotNull(appContext.reactContext) { "no react context" }

    override fun definition() = ModuleDefinition {
        Name("CommandagiHid")

        /**
         * Can this device be a HID peripheral at all? Asked before anything is offered in the UI, so
         * the answer must be cheap and must never prompt.
         */
        Function("isSupported") {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
                BluetoothAdapter.getDefaultAdapter()?.isEnabled == true
        }

        /** True once a host has connected and reports will actually land somewhere. */
        Function("isConnected") { host != null }

        /** The connected host's name, for a UI that wants to say WHICH device it is driving. */
        Function("connectedHostName") { host?.let { safeName(it) } }

        /**
         * Register as a HID peripheral and start advertising. Resolves when registration succeeds —
         * NOT when a host connects, because the host connects on its own schedule and blocking on a
         * human walking to their Bluetooth settings would be a promise that never settles.
         */
        AsyncFunction("register") { promise: expo.modules.kotlin.Promise ->
            if (registered) {
                promise.resolve(true)
                return@AsyncFunction
            }
            val adapter = BluetoothAdapter.getDefaultAdapter()
            if (adapter == null || !adapter.isEnabled) {
                promise.reject("hid_unavailable", "Bluetooth is off or unavailable", null)
                return@AsyncFunction
            }
            val ok = adapter.getProfileProxy(
                context,
                object : BluetoothProfile.ServiceListener {
                    override fun onServiceConnected(profile: Int, p: BluetoothProfile) {
                        if (profile != BluetoothProfile.HID_DEVICE) return
                        val hid = p as BluetoothHidDevice
                        proxy = hid
                        val sdp = BluetoothHidDeviceAppSdpSettings(
                            "CommandAGI",
                            "CommandAGI relay pointer",
                            "CommandAGI",
                            BluetoothHidDevice.SUBCLASS1_COMBO,
                            HidReports.DESCRIPTOR,
                        )
                        hid.registerApp(sdp, null, null, executor, callback)
                        registered = true
                        promise.resolve(true)
                    }

                    override fun onServiceDisconnected(profile: Int) {
                        if (profile != BluetoothProfile.HID_DEVICE) return
                        proxy = null
                        host = null
                        registered = false
                    }
                },
                BluetoothProfile.HID_DEVICE,
            )
            if (!ok) promise.reject("hid_proxy_failed", "Could not open the HID profile", null)
        }

        /** Stop being a pointer. Unregistering also drops the host, which is what the user expects from
         *  a control labelled "stop" — a lingering pointer they cannot see is worse than none. */
        AsyncFunction("unregister") {
            proxy?.unregisterApp()
            proxy?.let { BluetoothAdapter.getDefaultAdapter()?.closeProfileProxy(BluetoothProfile.HID_DEVICE, it) }
            proxy = null
            host = null
            registered = false
            true
        }

        /** Absolute pointer move, normalised 0..1 — see `HidReports.digitizer`. */
        AsyncFunction("moveTo") { x: Double, y: Double, tipDown: Boolean ->
            send(HidReports.REPORT_ID_DIGITIZER, HidReports.digitizer(tipDown, x, y))
        }

        /** Relative pointer move, in HID mouse units. */
        AsyncFunction("move") { dx: Int, dy: Int ->
            send(HidReports.REPORT_ID_MOUSE, HidReports.mouse(heldButtons, dx, dy, 0))
        }

        /** Press and hold. The held mask persists so a drag is expressible as down → moveTo → up. */
        AsyncFunction("buttonDown") { button: Int ->
            heldButtons = heldButtons or bit(button)
            send(HidReports.REPORT_ID_MOUSE, HidReports.mouse(heldButtons, 0, 0, 0))
        }

        AsyncFunction("buttonUp") { button: Int ->
            heldButtons = heldButtons and bit(button).inv()
            send(HidReports.REPORT_ID_MOUSE, HidReports.mouse(heldButtons, 0, 0, 0))
        }

        AsyncFunction("scroll") { wheel: Int ->
            send(HidReports.REPORT_ID_MOUSE, HidReports.mouse(heldButtons, 0, 0, wheel))
        }

        /**
         * One keystroke: modifiers plus up to six keycodes, then an explicit all-zero report.
         *
         * The release is not optional. HID is level-triggered — a key stays down until a report says
         * otherwise — so omitting it leaves the host with a key held forever, which presents as the
         * device "typing garbage" long after the app stopped.
         */
        AsyncFunction("key") { modifiers: Int, keycodes: IntArray ->
            send(HidReports.REPORT_ID_KEYBOARD, HidReports.keyboard(modifiers, keycodes))
            send(HidReports.REPORT_ID_KEYBOARD, HidReports.keyboard(0, IntArray(0)))
        }
    }

    private val callback = object : BluetoothHidDevice.Callback() {
        override fun onConnectionStateChanged(device: BluetoothDevice?, state: Int) {
            host = if (state == BluetoothProfile.STATE_CONNECTED) device else null
        }
    }

    /**
     * Send one report, or fail loudly.
     *
     * A dropped intent is the worst outcome available here: the agent believes it tapped, the screen
     * did not change, and the next action is computed from a world that never happened. So an
     * unconnected relay throws rather than returning quietly.
     */
    private fun send(reportId: Int, data: ByteArray): Boolean {
        val hid = proxy ?: throw IllegalStateException("HID relay is not registered")
        val target = host ?: throw IllegalStateException("no host is connected to this relay")
        return hid.sendReport(target, reportId, data)
    }

    private fun bit(button: Int): Int = when (button) {
        1 -> 0x02 // right
        2 -> 0x04 // middle
        else -> 0x01 // left
    }

    /** `BluetoothDevice.getName()` needs CONNECT on API 31+ and throws without it; a nameless host is
     *  still a usable host, so this degrades to null rather than taking the module down. */
    private fun safeName(d: BluetoothDevice): String? =
        try {
            d.name
        } catch (_: SecurityException) {
            null
        }
}
