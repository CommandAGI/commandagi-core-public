package com.commandagi.hid

/**
 * THE HID DESCRIPTOR AND THE REPORTS — what this device claims to be, and the bytes it sends.
 *
 * Two report IDs on one descriptor, because the two pointer models a host offers are genuinely
 * different and we need both:
 *
 *  - **Report 1, a boot-protocol MOUSE**: relative motion. Universally accepted, including as a boot
 *    device before a driver loads, and the only thing that works when the host will not tell us its
 *    screen size. Its weakness is that it cannot go anywhere directly — it can only move.
 *  - **Report 2, an absolute DIGITIZER**: a pointer at a normalised coordinate. This is what makes
 *    `moveTo(x, y)` mean what an agent intends. iOS accepts it through AssistiveTouch and treats the
 *    pointer as a system-wide input, which is precisely the property that lets an outside device drive
 *    apps that no third-party app may touch from inside.
 *  - **Report 3, a KEYBOARD**: so `type` and `key` are not silently dropped.
 *
 * Absolute coordinates are 0..32767 rather than pixels on purpose: the relay never learns the target's
 * resolution, and a logical range means the same intent lands in the same place on any screen.
 */
object HidReports {
    const val REPORT_ID_MOUSE = 1
    const val REPORT_ID_DIGITIZER = 2
    const val REPORT_ID_KEYBOARD = 3

    /** The logical maximum for an absolute axis. `HidControl.moveTo` is 0..1; this is its integer image. */
    const val ABS_MAX = 32767

    /**
     * The report map. Hand-assembled rather than generated, and commented per item group, because a
     * descriptor is the one place where a single wrong byte produces a device that enumerates, pairs,
     * and then does nothing at all — with no error anywhere to say why.
     */
    val DESCRIPTOR: ByteArray = byteArrayOf(
        // ── Report 1: relative mouse (boot protocol compatible) ─────────────────
        0x05.toByte(), 0x01.toByte(),             // Usage Page (Generic Desktop)
        0x09.toByte(), 0x02.toByte(),             // Usage (Mouse)
        0xA1.toByte(), 0x01.toByte(),             // Collection (Application)
        0x85.toByte(), REPORT_ID_MOUSE.toByte(),  //   Report ID (1)
        0x09.toByte(), 0x01.toByte(),             //   Usage (Pointer)
        0xA1.toByte(), 0x00.toByte(),             //   Collection (Physical)
        0x05.toByte(), 0x09.toByte(),             //     Usage Page (Buttons)
        0x19.toByte(), 0x01.toByte(),             //     Usage Minimum (1)
        0x29.toByte(), 0x03.toByte(),             //     Usage Maximum (3)
        0x15.toByte(), 0x00.toByte(),             //     Logical Minimum (0)
        0x25.toByte(), 0x01.toByte(),             //     Logical Maximum (1)
        0x75.toByte(), 0x01.toByte(),             //     Report Size (1)
        0x95.toByte(), 0x03.toByte(),             //     Report Count (3)
        0x81.toByte(), 0x02.toByte(),             //     Input (Data,Var,Abs)
        0x75.toByte(), 0x05.toByte(),             //     Report Size (5)  — padding to a byte
        0x95.toByte(), 0x01.toByte(),             //     Report Count (1)
        0x81.toByte(), 0x03.toByte(),             //     Input (Const)
        0x05.toByte(), 0x01.toByte(),             //     Usage Page (Generic Desktop)
        0x09.toByte(), 0x30.toByte(),             //     Usage (X)
        0x09.toByte(), 0x31.toByte(),             //     Usage (Y)
        0x09.toByte(), 0x38.toByte(),             //     Usage (Wheel)
        0x15.toByte(), 0x81.toByte(),             //     Logical Minimum (-127)
        0x25.toByte(), 0x7F.toByte(),             //     Logical Maximum (127)
        0x75.toByte(), 0x08.toByte(),             //     Report Size (8)
        0x95.toByte(), 0x03.toByte(),             //     Report Count (3)
        0x81.toByte(), 0x06.toByte(),             //     Input (Data,Var,Rel)
        0xC0.toByte(),                            //   End Collection
        0xC0.toByte(),                            // End Collection

        // ── Report 2: absolute digitizer — what makes moveTo(x,y) land ──────────
        0x05.toByte(), 0x0D.toByte(),                 // Usage Page (Digitizer)
        0x09.toByte(), 0x02.toByte(),                 // Usage (Pen)
        0xA1.toByte(), 0x01.toByte(),                 // Collection (Application)
        0x85.toByte(), REPORT_ID_DIGITIZER.toByte(),  //   Report ID (2)
        0x09.toByte(), 0x20.toByte(),                 //   Usage (Stylus)
        0xA1.toByte(), 0x00.toByte(),                 //   Collection (Physical)
        0x09.toByte(), 0x42.toByte(),                 //     Usage (Tip Switch)
        0x09.toByte(), 0x32.toByte(),                 //     Usage (In Range)
        0x15.toByte(), 0x00.toByte(),                 //     Logical Minimum (0)
        0x25.toByte(), 0x01.toByte(),                 //     Logical Maximum (1)
        0x75.toByte(), 0x01.toByte(),                 //     Report Size (1)
        0x95.toByte(), 0x02.toByte(),                 //     Report Count (2)
        0x81.toByte(), 0x02.toByte(),                 //     Input (Data,Var,Abs)
        0x75.toByte(), 0x06.toByte(),                 //     Report Size (6) — padding
        0x95.toByte(), 0x01.toByte(),                 //     Report Count (1)
        0x81.toByte(), 0x03.toByte(),                 //     Input (Const)
        0x05.toByte(), 0x01.toByte(),                 //     Usage Page (Generic Desktop)
        0x09.toByte(), 0x30.toByte(),                 //     Usage (X)
        0x09.toByte(), 0x31.toByte(),                 //     Usage (Y)
        0x16.toByte(), 0x00.toByte(), 0x00.toByte(),  //     Logical Minimum (0)
        0x26.toByte(), 0xFF.toByte(), 0x7F.toByte(),  //     Logical Maximum (32767)
        0x75.toByte(), 0x10.toByte(),                 //     Report Size (16)
        0x95.toByte(), 0x02.toByte(),                 //     Report Count (2)
        0x81.toByte(), 0x02.toByte(),                 //     Input (Data,Var,Abs)
        0xC0.toByte(),                                //   End Collection
        0xC0.toByte(),                                // End Collection

        // ── Report 3: keyboard ──────────────────────────────────────────────────
        0x05.toByte(), 0x01.toByte(),                // Usage Page (Generic Desktop)
        0x09.toByte(), 0x06.toByte(),                // Usage (Keyboard)
        0xA1.toByte(), 0x01.toByte(),                // Collection (Application)
        0x85.toByte(), REPORT_ID_KEYBOARD.toByte(),  //   Report ID (3)
        0x05.toByte(), 0x07.toByte(),                //   Usage Page (Key Codes)
        0x19.toByte(), 0xE0.toByte(),                //   Usage Minimum (LeftControl)
        0x29.toByte(), 0xE7.toByte(),                //   Usage Maximum (RightGUI)
        0x15.toByte(), 0x00.toByte(),                //   Logical Minimum (0)
        0x25.toByte(), 0x01.toByte(),                //   Logical Maximum (1)
        0x75.toByte(), 0x01.toByte(),                //   Report Size (1)
        0x95.toByte(), 0x08.toByte(),                //   Report Count (8) — the modifier byte
        0x81.toByte(), 0x02.toByte(),                //   Input (Data,Var,Abs)
        0x95.toByte(), 0x01.toByte(),                //   Report Count (1)
        0x75.toByte(), 0x08.toByte(),                //   Report Size (8)
        0x81.toByte(), 0x03.toByte(),                //   Input (Const) — reserved
        0x95.toByte(), 0x06.toByte(),                //   Report Count (6) — six concurrent keys
        0x75.toByte(), 0x08.toByte(),                //   Report Size (8)
        0x15.toByte(), 0x00.toByte(),                //   Logical Minimum (0)
        0x26.toByte(), 0xFF.toByte(), 0x00.toByte(), //   Logical Maximum (255)
        0x05.toByte(), 0x07.toByte(),                //   Usage Page (Key Codes)
        0x19.toByte(), 0x00.toByte(),                //   Usage Minimum (0)
        0x29.toByte(), 0xFF.toByte(),                //   Usage Maximum (255)
        0x81.toByte(), 0x00.toByte(),                //   Input (Data,Array)
        0xC0.toByte(),                               // End Collection
    )

    /** `buttons` is a bitmask: bit0 left, bit1 right, bit2 middle. dx/dy/wheel are signed bytes. */
    fun mouse(buttons: Int, dx: Int, dy: Int, wheel: Int): ByteArray =
        byteArrayOf(
            (buttons and 0x07).toByte(),
            clampI8(dx).toByte(),
            clampI8(dy).toByte(),
            clampI8(wheel).toByte(),
        )

    /**
     * An absolute pointer report. `x`/`y` arrive normalised 0..1 — the vocabulary `HidControl.moveTo`
     * already speaks — and are scaled to the descriptor's logical range here, so no caller has to know
     * what that range is.
     */
    fun digitizer(tipDown: Boolean, x: Double, y: Double): ByteArray {
        val flags = (if (tipDown) 0x01 else 0x00) or 0x02 // in-range is always set: the pen is present
        val ax = (x.coerceIn(0.0, 1.0) * ABS_MAX).toInt()
        val ay = (y.coerceIn(0.0, 1.0) * ABS_MAX).toInt()
        return byteArrayOf(
            flags.toByte(),
            (ax and 0xFF).toByte(), ((ax shr 8) and 0xFF).toByte(),
            (ay and 0xFF).toByte(), ((ay shr 8) and 0xFF).toByte(),
        )
    }

    /** Modifier byte + up to six keycodes. A short array is padded; a longer one is truncated, because
     *  the descriptor fixes the report length and a mismatched length is silently dropped by the host. */
    fun keyboard(modifiers: Int, keycodes: IntArray): ByteArray {
        val out = ByteArray(8)
        out[0] = (modifiers and 0xFF).toByte()
        for (i in 0 until 6) out[2 + i] = keycodes.getOrElse(i) { 0 }.toByte()
        return out
    }

    private fun clampI8(v: Int): Int = v.coerceIn(-127, 127)
}
