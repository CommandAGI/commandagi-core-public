/**
 * THE FIRMWARE STEP'S RULES (docs/firmware-engineer.md; firmware.js is releases and rollouts). A model agent writes a product's firmware against the board the
 * electronics engineer made (its `result.json`: the microcontroller and each GPIO's net, parts, role and held state);
 * these deterministic rules decide whether it is done. Pure: no file, no process. The host gathers what they read (the
 * board's record, the resistors on each GPIO net from the KiCad board, what the firmware's run did) and writes what
 * they answer.
 *
 * The firmware names every pin through `board.py`, which the step writes from the board's record and the agent may not
 * edit. So a pin the firmware uses is a pin of the board by construction, and the run check proves it again on what
 * the code really made.
 */

/**
 * The stack each microcontroller runs, and why. MicroPython has a port for each of these chips (micropython.org/download,
 * v1.27): its `machine` module drives PWM, I2C, SPI, I2S, ADC and UART on them, which is what our boards wire. `march` is
 * mpy-cross's architecture for the chip's core, so a file that compiles here is bytecode that chip's port loads.
 * A chip with no MicroPython port is refused by name: its firmware is another stack's, which this step does not write.
 */
/**
 * The GPIOs that can wake each chip from deep sleep, from Espressif's datasheets: an ESP32's RTC GPIOs (ext0/ext1), an
 * ESP32-S3's RTC GPIO 0 to 21, an ESP32-C3's GPIO 0 to 5 (its VDD3P3_RTC domain). A chip with none listed (the RP2040
 * wakes from dormant on any GPIO) is not checked.
 */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const FIRMWARE_TARGETS = Object.freeze({
    // Xtensa LX7, 512 KB SRAM (+ PSRAM on -R variants): MicroPython's ESP32_GENERIC_S3; a 200 Hz control loop, I2S
    // audio and an SPI display fit it.
    'ESP32-S3': { stack: 'micropython', port: 'esp32', build: 'ESP32_GENERIC_S3', march: 'xtensawin', wakePins: range(0, 21) },
    // RISC-V RV32IMC, 400 KB SRAM: MicroPython's ESP32_GENERIC_C3; sensing, deep sleep and a valve's pulse fit it.
    'ESP32-C3': { stack: 'micropython', port: 'esp32', build: 'ESP32_GENERIC_C3', march: 'rv32imc', wakePins: range(0, 5) },
    // Xtensa LX6: MicroPython's ESP32_GENERIC.
    'ESP32': { stack: 'micropython', port: 'esp32', build: 'ESP32_GENERIC', march: 'xtensawin', wakePins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39] },
    // Cortex-M0+: MicroPython's RPI_PICO.
    'RP2040': { stack: 'micropython', port: 'rp2', build: 'RPI_PICO', march: 'armv6m' },
});

/** The firmware's target for the board's microcontroller (`result.mcu.chip`), or a refusal naming why. */
export function firmwareTarget(mcu) {
    const chip = mcu?.chip ?? null;
    const t = chip ? FIRMWARE_TARGETS[chip] : null;
    if (t)
        return { chip, ...t };
    return { refused: `the board's microcontroller ${chip ?? mcu?.value ?? '(none)'} has no MicroPython port this step writes for (${Object.keys(FIRMWARE_TARGETS).join(', ')}): its firmware is another stack's` };
}

/**
 * The modules MicroPython's port offers, besides the firmware's own files: what an `import` may name. From the port's
 * own module list (MicroPython v1.27 docs, "MicroPython libraries" and the esp32 / rp2 quick references).
 */
export const PORT_MODULES = Object.freeze({
    common: ['machine', 'micropython', 'time', 'utime', 'math', 'cmath', 'struct', 'ustruct', 'json', 'ujson', 'os', 'uos', 'sys', 'gc', 'array', 'binascii', 'collections', 'errno', 'hashlib', 'heapq', 'io', 'random', 're', 'select', 'socket', 'ssl', 'asyncio', 'uasyncio', 'framebuf', 'neopixel', 'deflate', 'platform', 'vfs', 'builtins', 'uctypes', 'ucollections', 'urandom', 'ubinascii', 'uerrno', 'uselect', 'usocket', 'uhashlib', 'uheapq', 'uio', 'ure'],
    esp32: ['esp', 'esp32', 'network', 'bluetooth', 'espnow', 'aioble', 'onewire', 'ds18x20', 'dht', 'webrepl', 'ntptime', 'requests', 'mip'],
    rp2: ['rp2', 'network', 'bluetooth', 'onewire', 'ds18x20', 'dht', 'ntptime', 'requests', 'mip'],
});

/** A net's name as a Python constant: what `board.py` calls it. */
export function pinName(net) {
    const s = String(net).replace(/^[+~/]+/, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
    return /^[A-Z_]/.test(s) ? s : `N_${s}`;
}

const isGround = net => /^(GND|AGND|DGND|PGND|VSS)\b/i.test(net) || /^GND/i.test(net);
const isSupply = (net, rails) => rails.has(net) || /^\+/.test(net);

/**
 * WHERE EACH GPIO RESTS. A pin's rest level is what the board holds it at while nothing drives it: a resistor from its
 * net to ground holds it low, to a supply holds it high; the board's designer puts those there so a part is off while
 * the chip boots. A net with neither rests low (the chip's own reset state on these ports). `pins`: the board record's
 * [{ gpio, net }]; `resistors`: [{ ref, nets: [a, b] }] (two-pad parts whose reference starts with R); `rails`: the
 * supply nets. → { [gpio]: { level: 0 | 1, by: 'R9 to GND' | null } }.
 */
export function restLevels({ pins, resistors, rails = [] }) {
    const supply = new Set(rails);
    const out = {};
    for (const p of pins) {
        let level = 0, by = null;
        for (const r of resistors) {
            const i = r.nets.indexOf(p.net);
            if (i < 0 || r.nets.length !== 2)
                continue;
            const far = r.nets[1 - i];
            if (isGround(far)) {
                level = 0;
                by = `${r.ref} to ${far}`;
                break;
            }
            if (isSupply(far, supply)) {
                level = 1;
                by = `${r.ref} to ${far}`;
                break;
            }
        }
        out[p.gpio] = { level, by };
    }
    return out;
}

/**
 * `board.py`: the board's pins as named constants, its held pins and each pin's rest level. Written by the step from
 * the board's record; the gate refuses a firmware whose `board.py` is not this text.
 */
export function boardModule({ stem, mcu, pins, rest, target }) {
    const lines = [
        `# The pin map of ${stem} (${mcu.value}, ${mcu.chip}), written by the firmware step from the board's result.json.`,
        '# Do not edit: the firmware gate refuses a board.py that differs from the board. Name every pin by these constants.',
        `# MicroPython ${target.build} (mpy-cross -march=${target.march}).`,
        'from micropython import const',
        '',
        `CHIP = ${JSON.stringify(mcu.chip)}`,
        '',
    ];
    const names = new Map();
    for (const p of pins) {
        let n = pinName(p.net);
        while (names.has(n))
            n = `${n}_${p.gpio}`;
        names.set(n, p);
        const comment = [p.role, p.held ? `held: ${p.held}` : null, `module pin ${p.pin}`].filter(Boolean).join('; ');
        lines.push(`${n} = const(${p.gpio})  # ${comment.replace(/\s+/g, ' ')}`);
    }
    lines.push('', '# Every pin of the board, by its net.');
    lines.push(`PINS = {${[...names].map(([n, p]) => `${JSON.stringify(n)}: ${p.gpio}`).join(', ')}}`);
    lines.push('# A pin read at reset (a strapping pin): leave it at its boot level.');
    lines.push(`STRAPPING = (${[...names].filter(([, p]) => p.held === 'strap').map(([, p]) => `${p.gpio},`).join(' ')})`);
    lines.push('# Where each pin rests when nothing drives it (the board\'s pull resistors); stop() leaves each output here.');
    lines.push(`REST = {${pins.map(p => `${p.gpio}: ${rest[p.gpio]?.level ?? 0}`).join(', ')}}`);
    return `${lines.join('\n')}\n`;
}

/**
 * THE PIN AND STOP RULES over what the firmware's run did (the host's run check, firmware-check.py): `used`, every pin
 * the code made, [{ gpio, as: 'in' | 'out' | 'pwm' | 'bus', file, line }]; `after`, each output's state after `stop()`,
 * { [gpio]: { as, level?, duty?, deinit? } }; `pins` and `rest` as above. → findings.
 */
export function pinFindings({ used, after, pins, rest }) {
    const findings = [];
    const bad = (rule, message, severity = 'error') => findings.push({ severity, rule, message });
    const byGpio = new Map(pins.map(p => [p.gpio, p]));
    for (const u of used) {
        const p = byGpio.get(u.gpio);
        const at = u.file ? ` (${u.file}${u.line ? `:${u.line}` : ''})` : '';
        if (!p) {
            bad('unknown-pin', `the firmware made GPIO${u.gpio}${at}, which no net of the board reaches (the board's GPIOs: ${[...byGpio.keys()].join(', ')})`);
            continue;
        }
        if (p.held && p.held !== 'strap')
            bad('held-pin', `the firmware made GPIO${u.gpio} (${p.net})${at}, which is held (${p.held}) on this module`);
        if (p.held === 'strap' && (u.as === 'out' || u.as === 'pwm'))
            bad('strap-pin', `the firmware drives the strapping pin GPIO${u.gpio} (${p.net})${at}: it must leave it at its boot level`, 'warning');
    }
    for (const [g, s] of Object.entries(after)) {
        const gpio = Number(g), p = byGpio.get(gpio);
        if (!p)
            continue;
        const want = rest[gpio]?.level ?? 0, why = rest[gpio]?.by ? ` (${rest[gpio].by})` : '';
        if (s.as === 'pwm') {
            const off = s.deinit || s.duty === 0;
            if (!off)
                bad('stop', `after stop(), ${p.net} (GPIO${gpio}) still has PWM at duty ${s.duty}: stop() deinitialises it or sets its duty to 0`);
            else if (want === 1)
                bad('stop', `after stop(), ${p.net} (GPIO${gpio}) is a stopped PWM, low, but the board rests it high${why}: stop() drives it high`);
        }
        else if (s.as === 'out' && s.level !== want)
            bad('stop', `after stop(), ${p.net} (GPIO${gpio}) is ${s.level ? 'high' : 'low'}; the board rests it ${want ? 'high' : 'low'}${why}, so stop() leaves it there`);
    }
    return findings;
}

/**
 * The gate's verdict over its parts: each a list of findings; an error fails it. A finding of severity `unavailable`
 * means the tool for that check is not installed: the part is `not_available`, never `pass`, and not `fail` unless
 * another part fails.
 */
export function firmwareVerdict(checks) {
    const verdicts = Object.fromEntries(Object.entries(checks).map(([k, f]) => [k, f.some(x => x.severity === 'error') ? 'fail' : f.some(x => x.severity === 'unavailable') ? 'not_available' : 'pass']));
    const all = Object.values(verdicts);
    return { verdict: all.includes('fail') ? 'fail' : all.includes('not_available') ? 'not_available' : 'pass', verdicts };
}

/**
 * THE WAKE CHECK. Every pin the firmware has wake the chip from deep sleep (`used` entries `as: "wake"`: esp32.wake_on_*,
 * Pin.irq(wake=...)) is one the chip can wake on (`target.wakePins`). One that is not is the board's fault, not the
 * firmware's: the board put that part on that pin. → findings `{ severity: "error", rule: "wake-pin", board: true }`.
 */
export function wakeFindings({ used, pins, target }) {
    if (!target?.wakePins)
        return [];
    const can = new Set(target.wakePins);
    const seen = new Set();
    const out = [];
    for (const u of used ?? []) {
        if (u.as !== 'wake' || can.has(u.gpio) || seen.has(u.gpio))
            continue;
        seen.add(u.gpio);
        const p = (pins ?? []).find(x => x.gpio === u.gpio);
        out.push({ severity: 'error', rule: 'wake-pin', board: true, message: `GPIO${u.gpio}${p ? ` (${p.net}: ${p.parts.join(', ')})` : ''} wakes the ${target.chip} from deep sleep in the firmware, but the ${target.chip} wakes only on GPIO ${target.wakePins.join(', ')}: the board must put that part on one of them (a board fault: the firmware cannot move it)` });
    }
    return out;
}
