/**
 * The `state` and `firmware` simulators (domain/world/drivers.js SIMULATORS), src 'sim', nothing reaches hardware.
 *
 * A simulated unit is what its channels declare in `simulated` (domain/world/streams.js validateChannels): a `state`
 * channel reports `simulated.values` when it opens and on every `{ verb: 'read' }`; a `firmware` channel starts running
 * `simulated.firmware` ({ sha256, version }) in slot a, or reports `unknown` when the channel declares none. A unit's
 * channels share one simulated unit (by its key): the image it runs adds its values to what its `state` channel reports.
 *
 * An update fetches the image from the host's offered images (`services.images.image(sha256)` → bytes or null), checks
 * its SHA-256, writes the other slot and boots it. A simulated image says what it does when it boots: its bytes are
 * JSON `{ "simulated": { "boots": true | false, "values": { … } } }`. One that does not boot is taken back by the
 * bootloader at boot, as a real dual-slot bootloader does: the unit keeps running the image it ran before and says so.
 * Any other image cannot be simulated, and the simulator says so instead of guessing.
 *
 * Anti-rollback (ESP-IDF `secure_version`): a simulated image may say its `securityVersion`; the unit keeps the lowest
 * security version it boots (`minSecurityVersion`, an eFuse: it starts at the declared image's and only rises). The
 * bootloader refuses to boot an image below it, at an update and at a rollback alike, and the unit says so. An image
 * that confirms at boot raises it to its own.
 */
import { sha256Parts } from '../../domain/world/sha256.js';

/** The simulated units of this process, by unit key: { running: { sha256, version?, securityVersion?, values? } | null, previous, slot, bootCount, minSecurityVersion }. */
const units = new Map();
const unitOf = unit => {
    const key = unit.key ?? unit.uid;
    if (!units.has(key))
        units.set(key, { running: null, previous: null, slot: 'a', bootCount: 0, minSecurityVersion: 0 });
    return units.get(key);
};
const hexOf = bytes => { const h = sha256Parts(); h.update(bytes); return h.hex(); };
const now = () => new Date().toISOString();

export function openState({ unit, channel, onRecord, services = {} }) {
    const sim = unitOf(unit);
    const report = () => onRecord({ src: 'sim', kind: 'state', t: now(), status: 'ok', values: { ...(channel.simulated?.values ?? {}), ...(sim.running?.values ?? {}) } });
    report();
    return {
        status: 'simulation ready',
        busy: false,
        async send(record) {
            if (record?.verb !== 'read') {
                onRecord({ src: 'sim', kind: 'reply', t: now(), text: `the state simulator takes { verb: "read" }, not ${JSON.stringify(record?.verb ?? record).slice(0, 80)}` });
                return { refused: 'unknown verb' };
            }
            report();
            return { read: true };
        },
        async stop() { return { stopped: true }; },
        async close() { }
    };
}

export function openFirmware({ unit, channel, onRecord, settings = {}, services = {} }) {
    const sim = unitOf(unit);
    const wait = services.wait ?? (ms => new Promise(r => setTimeout(r, ms)));
    const stepMs = settings.stepMs ?? 80;
    if (!sim.running && channel.simulated?.firmware && sim.bootCount === 0)
        Object.assign(sim, { running: { ...channel.simulated.firmware }, bootCount: 1, minSecurityVersion: channel.simulated.firmware.securityVersion ?? 0 });
    let busy = false;
    const state = (status = 'running') => sim.running
        ? onRecord({ src: 'sim', kind: 'state', t: now(), status, firmware: { sha256: sim.running.sha256, ...(sim.running.version ? { version: sim.running.version } : {}), slot: sim.slot, ...(sim.running.securityVersion !== undefined ? { securityVersion: sim.running.securityVersion } : {}) }, ...(sim.previous ? { previous: { sha256: sim.previous.sha256, ...(sim.previous.version ? { version: sim.previous.version } : {}) } } : {}), minSecurityVersion: sim.minSecurityVersion, values: { bootCount: sim.bootCount, ...(sim.running.values ?? {}) } })
        : onRecord({ src: 'sim', kind: 'state', t: now(), status: 'unknown' });
    const reply = text => onRecord({ src: 'sim', kind: 'reply', t: now(), text });
    state();
    async function update(r) {
        const bytes = services.images?.image?.(r.sha256) ?? null;
        if (!bytes) {
            reply(`no image ${r.sha256}: the host offers none with that digest; nothing was written`);
            return state(), { refused: 'image not offered' };
        }
        const got = hexOf(bytes);
        if (got !== r.sha256) {
            reply(`the image's SHA-256 is ${got}, not ${r.sha256}: not written`);
            return state(), { refused: 'digest mismatch' };
        }
        let behaviour;
        try {
            behaviour = JSON.parse(new TextDecoder().decode(bytes)).simulated;
        }
        catch { /* not JSON: below */ }
        if (!behaviour || typeof behaviour !== 'object') {
            reply('this image is not a simulated image ({ "simulated": { "boots", "values" } }): what it does when it boots cannot be simulated; nothing was written');
            return state(), { refused: 'not a simulated image' };
        }
        onRecord({ src: 'sim', kind: 'state', t: now(), status: 'updating', ...(sim.running ? { firmware: { sha256: sim.running.sha256, ...(sim.running.version ? { version: sim.running.version } : {}), slot: sim.slot } } : {}) });
        await wait(stepMs);
        const sv = Number.isInteger(behaviour.securityVersion) ? behaviour.securityVersion : 0;
        const next = { sha256: r.sha256, ...(r.version ? { version: r.version } : {}), securityVersion: sv, values: Object.fromEntries(Object.entries(behaviour.values ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) };
        sim.bootCount++;
        if (sv < sim.minSecurityVersion) {
            reply(`the bootloader refused the image ${r.sha256.slice(0, 12)}…: its security version ${sv} is below this unit's ${sim.minSecurityVersion} (anti-rollback eFuse); it boots the image before it`);
            return state(), { booted: false };
        }
        if (behaviour.boots === false) {
            reply(`the image ${r.sha256.slice(0, 12)}… did not confirm at boot; the bootloader went back to the image before it`);
            return state(), { booted: false };
        }
        Object.assign(sim, { previous: sim.running, running: next, slot: sim.slot === 'a' ? 'b' : 'a', minSecurityVersion: Math.max(sim.minSecurityVersion, sv) });
        state();
        return { booted: true };
    }
    return {
        status: 'simulation ready',
        get busy() { return busy; },
        async send(r) {
            if (busy)
                return reply('busy: an update is under way'), { refused: 'busy' };
            if (r?.verb === 'report')
                return state(), { reported: true };
            if (r?.verb === 'update') {
                busy = true;
                try {
                    return await update(r);
                }
                finally {
                    busy = false;
                }
            }
            if (r?.verb === 'rollback') {
                if (!sim.previous) {
                    reply('no image in the other slot: nothing to go back to');
                    return state(), { refused: 'no previous image' };
                }
                await wait(stepMs);
                if ((sim.previous.securityVersion ?? 0) < sim.minSecurityVersion) {
                    sim.bootCount++;
                    reply(`the bootloader refused the image before (${sim.previous.sha256.slice(0, 12)}…): its security version ${sim.previous.securityVersion ?? 0} is below this unit's ${sim.minSecurityVersion} (anti-rollback eFuse); it keeps running this one`);
                    return state(), { refused: 'anti-rollback' };
                }
                Object.assign(sim, { running: sim.previous, previous: sim.running, slot: sim.slot === 'a' ? 'b' : 'a', bootCount: sim.bootCount + 1 });
                state();
                return { rolledBack: true };
            }
            reply(`the firmware simulator takes report, update and rollback, not ${JSON.stringify(r?.verb ?? r).slice(0, 80)}`);
            return { refused: 'unknown verb' };
        },
        async stop() { return { stopped: true, note: 'an update under way is not interrupted: the device decides at boot' }; },
        async close() { }
    };
}

/** Forget the simulated units (a test's own clean start). */
export const resetSimulatedUnits = () => units.clear();
