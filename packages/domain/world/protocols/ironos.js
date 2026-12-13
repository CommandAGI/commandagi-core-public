/**
 * IronOS over Bluetooth LE (a PINE64 Pinecil V2): its live data, pure. IronOS 2.21 and later serves the iron's readings
 * as 128-bit GATT characteristics (Ralim/IronOS `Documentation/Bluetooth.md`; the tables are
 * `source/Core/BSP/Pinecilv2/ble_characteristics.h` and the values `ble_handlers.cpp`). Every reading is one unsigned
 * 32-bit number, little-endian.
 *
 *   service d85ef000-…  the live service: one characteristic per reading (d85ef001 … d85ef00e)
 *   service 9eae1000-…  the bulk service, which the iron advertises: the fourteen readings as one 56-byte blob, the
 *                       firmware's build string, the device serial and the settings
 *
 * This module reads the live service only: each value is one four-byte read, which fits the smallest BLE packet, where
 * the bulk blob is a long read whose parts a page cannot ask for by offset. The settings characteristics are not used:
 * nothing here writes to an iron.
 *
 * Two readings are the firmware's own enums, not measurements: the power source (`getPowerSrc`) and the operating mode
 * (`enum class OperatingMode`). Temperatures are °C; the firmware sends volts, handle temperature, tip resistance,
 * uptime, idle time and estimated watts multiplied by ten, which `valuesOf` divides back.
 */
export const SERVICE_LIVE = 'd85ef000-168e-4a71-aa55-33e27f9bc533';
export const SERVICE_BULK = '9eae1000-9d0d-48c5-aa55-33e27f9bc533';
/** The two enum readings, read beside the measured ones. */
export const CHAR_POWER = 'd85ef006-168e-4a71-aa55-33e27f9bc533';
export const CHAR_MODE = 'd85ef00d-168e-4a71-aa55-33e27f9bc533';
/** On the bulk service: the firmware's build string and the serial number the iron reports (on a Pinecil V2, its MAC). */
export const CHAR_BUILD = '9eae1003-9d0d-48c5-aa55-33e27f9bc533';
export const CHAR_SERIAL = '9eae1004-9d0d-48c5-aa55-33e27f9bc533';
/**
 * The measured readings, in the state record's own names. `divisor` is the ten the firmware multiplies by; a key's
 * suffix is its unit, because one state holds temperatures, a voltage, watts and seconds at once.
 */
export const READINGS = Object.freeze([
    { key: 'tip_c', char: 'd85ef001-168e-4a71-aa55-33e27f9bc533' },
    { key: 'setpoint_c', char: 'd85ef002-168e-4a71-aa55-33e27f9bc533' },
    { key: 'input_v', char: 'd85ef003-168e-4a71-aa55-33e27f9bc533', divisor: 10 },
    { key: 'handle_c', char: 'd85ef004-168e-4a71-aa55-33e27f9bc533', divisor: 10 },
    { key: 'pwm', char: 'd85ef005-168e-4a71-aa55-33e27f9bc533' },
    { key: 'tip_ohms', char: 'd85ef007-168e-4a71-aa55-33e27f9bc533', divisor: 10 },
    { key: 'uptime_s', char: 'd85ef008-168e-4a71-aa55-33e27f9bc533', divisor: 10 },
    { key: 'idle_s', char: 'd85ef009-168e-4a71-aa55-33e27f9bc533', divisor: 10 },
    { key: 'max_c', char: 'd85ef00a-168e-4a71-aa55-33e27f9bc533' },
    { key: 'tip_uv', char: 'd85ef00b-168e-4a71-aa55-33e27f9bc533' },
    { key: 'hall', char: 'd85ef00c-168e-4a71-aa55-33e27f9bc533' },
    { key: 'watts', char: 'd85ef00e-168e-4a71-aa55-33e27f9bc533', divisor: 10 }
]);
/** `getPowerSrc` when the iron is not on plain DC: a USB-PD supply with or without the VBUS mod's sense line. */
export const SOURCES = Object.freeze({ 0: 'dc', 1: 'usb', 2: 'usb-pd', 3: 'usb-pd-no-vbus' });
/** `enum class OperatingMode` (`source/Core/Threads/UI/logic/OperatingModes.h`), as a state record's status. */
export const MODES = Object.freeze({
    0: 'idle', 1: 'soldering', 3: 'sleeping', 4: 'settings', 5: 'debug', 6: 'soldering-profile', 7: 'temperature-adjust',
    8: 'usb-pd-debug', 9: 'error: thermal-runaway', 10: 'starting-logo', 11: 'cjc-calibration', 12: 'startup-warnings',
    13: 'initialisation-done', 14: 'hibernating'
});
export const modeName = n => MODES[n] ?? `mode ${n}`;
export const sourceName = n => SOURCES[n] ?? `source ${n}`;
const view = value => value instanceof DataView ? value : ArrayBuffer.isView(value) ? new DataView(value.buffer, value.byteOffset, value.byteLength) : new DataView(value);
/** One reading from a characteristic's value: four bytes, little-endian. A shorter value is not a reading. */
export function reading(value) {
    const v = view(value);
    if (v.byteLength < 4)
        throw Error(`an IronOS reading is four bytes; the iron sent ${v.byteLength}`);
    return v.getUint32(0, true);
}
/** The serial number the iron reports, in hexadecimal: the 64-bit device ID (a Pinecil V2's MAC address). */
export function serial(value) {
    const v = view(value);
    return v.byteLength >= 8 ? v.getBigUint64(0, true).toString(16) : [...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const tenth = v => Math.round(v) / 10;
/** Raw readings ({ tip_c: 214, input_v: 197, … }) to the values a state record holds, in their units. */
export function valuesOf(raw = {}) {
    const values = {};
    for (const r of READINGS)
        if (Number.isFinite(raw[r.key]))
            values[r.key] = r.divisor ? tenth(raw[r.key]) : raw[r.key];
    return values;
}
/**
 * A poll's raw readings ({ tip_c: 214, …, source: 2, mode: 1 }) to a state record's fields: the status is the operating
 * mode (`source` and `mode` are the two enums, read beside the measurements).
 */
export function stateOf(raw = {}) {
    return { status: modeName(raw.mode), values: valuesOf(raw), source: sourceName(raw.source) };
}
