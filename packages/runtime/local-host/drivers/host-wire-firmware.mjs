/**
 * Host driver `host-wire-firmware`: the `firmware` channel (domain/world/firmware.js) of a CommandAGI camera, on the
 * realtime socket the camera already dials (./host-wire.mjs). One device has one socket: this channel joins the hub of
 * that socket (the same device key and port as the device's sealed channels; with no key, the hub that already holds
 * the unit). The device does not seal this channel: this host records it, and seals the run's streams as its own.
 *
 *   host → device  { type: 'firmware_report' }                                  say what runs now
 *                  { type: 'firmware_update', sha256, size, version?, url }    fetch the image, check it, write the
 *                                                                              other slot, boot it
 *                  { type: 'firmware_rollback' }                               boot the other slot
 *   device → host  { type: 'firmware_state', status: running | updating | unknown,
 *                    running?: { sha256?, version?, slot?, partitionSha256?, securityVersion? },
 *                    previous?: { sha256, version? }, minSecurityVersion?, values?: { name: number } }
 *                  { type: 'firmware_reply', text }                            a refusal, a rollback at boot, …
 *
 * `url` is a path on the listener the device dialed (`/v1/firmware/<session>/<device>/<sha256>`): the device GETs it
 * from its own `apiBaseUrl` with its device key, as its other routes (./lan-relay.mjs). The listener serves only an
 * image this host offers now (`services.images`, ./firmware-images.mjs: a rollout under way), only while this channel
 * is open, and only to this device's key; otherwise 404 (an unknown key: 401).
 *
 * `running.sha256` is the SHA-256 of the image FILE the device wrote, which the device hashed as it arrived and kept
 * for its slot. `partitionSha256` is what the ESP-IDF computes over the slot (esp_partition_get_sha256): not the file's
 * digest, recorded for what it is. A unit runs a release only when the device says `running.sha256` is the release's.
 *
 * `running.securityVersion` is the running image's own `secure_version` (esp_app_get_description). `minSecurityVersion`
 * is the anti-rollback eFuse (esp_efuse_read_secure_version): the lowest security version the bootloader boots. The
 * camera says it only when its build enables anti-rollback (CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK); a rollout holds a
 * release's `securityVersion` to it (domain/world/firmware.js `antiRollback`). A unit that does not say it is not judged.
 *
 * Records: each `firmware_state` is a `state` record as the device said it, `src: 'device'`; a `running` state that
 * names no file digest is recorded `unknown`, because nothing proves what runs. Each `firmware_reply` is a `reply`
 * record, never proof of what runs. A lost link records `state: unknown` (and the run's link leave); nothing is
 * resent when the device dials again: the host only asks it to report.
 *
 * Grant: `send`, with no arming gate. An update moves nothing; the device checks the digest and size before it boots
 * the image, and its bootloader takes back an image that does not confirm (ESP-IDF app rollback). Holding a standing
 * grant on the unit is the authority to send it a release, as a rollout does (./rollouts.mjs).
 *
 * Verified: loopback only (tests/workbench/host-wire-firmware.test.mjs: a simulated camera speaking this wire). The
 * camera firmware's side (deployments/clients/firmware/ESP32-32S-OV3660-cam, src/ota.cpp) has not run on a real
 * camera: the download into the OTA slot, the boot, the bootloader's rollback and the digest kept in NVS are
 * unverified on hardware.
 */
import { hubFor } from './host-wire.mjs';
import { FIRMWARE_FORMAT, SHA256 } from '../../../domain/world/firmware.js';

const refuse = (message, status = 409) => Object.assign(Error(message), { status });
const STATUSES = new Set(['running', 'updating', 'unknown']);
const text = (x, n = 120) => typeof x === 'string' ? x.slice(0, n) : undefined;
const now = () => new Date().toISOString();
// ESP-IDF's secure_version and its eFuse field: an integer from 0 (at most 32 on the ESP32, 16 on the ESP32-S3).
const securityVersion = v => Number.isInteger(v) && v >= 0 && v <= 64;

/** A device's `firmware_state` as the channel's state record: only what the device said, in the shapes firmware.js reads. */
export function stateRecord(m) {
    const r = m?.running && typeof m.running === 'object' ? m.running : {};
    const firmware = {
        ...(SHA256.test(r.sha256 ?? '') ? { sha256: r.sha256 } : {}),
        ...(text(r.version) ? { version: text(r.version) } : {}),
        ...(text(r.slot, 16) ? { slot: text(r.slot, 16) } : {}),
        ...(SHA256.test(r.partitionSha256 ?? '') ? { partitionSha256: r.partitionSha256 } : {}),
        ...(securityVersion(r.securityVersion) ? { securityVersion: r.securityVersion } : {}),
    };
    let status = STATUSES.has(m?.status) ? m.status : 'unknown';
    // Running, with no file digest: what runs is not proven.
    if (status === 'running' && !firmware.sha256)
        status = 'unknown';
    const p = m?.previous;
    const values = m?.values && typeof m.values === 'object' ? Object.fromEntries(Object.entries(m.values).filter(([k, v]) => /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k) && typeof v === 'number' && Number.isFinite(v)).slice(0, 32)) : {};
    return {
        src: 'device', kind: 'state', t: now(), status,
        ...(Object.keys(firmware).length ? { firmware } : {}),
        ...(SHA256.test(p?.sha256 ?? '') ? { previous: { sha256: p.sha256, ...(text(p.version) ? { version: text(p.version) } : {}) } } : {}),
        ...(securityVersion(m?.minSecurityVersion) ? { minSecurityVersion: m.minSecurityVersion } : {}),
        ...(Object.keys(values).length ? { values } : {}),
    };
}

export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {} }) {
    if (channel.format !== FIRMWARE_FORMAT)
        throw Error(`${channel.id} is a ${channel.format} channel; this driver takes a ${FIRMWARE_FORMAT} channel`);
    if (channel.seals === 'device')
        throw Error(`${channel.id} says its device seals it; the camera does not seal its firmware channel: this host records it`);
    const hub = await hubFor({ unit, config, services, refused: h => h.firmware && `${unit.uid}.${channel.id} is already open: one recorder per stream` });
    let pending = null, lost = false, status = '';
    const say = s => { status = s; onStatus(s, !!pending); };
    const wire = m => hub.ws?.open ? (hub.ws.send(m), true) : false;
    const fw = {
        connected() {
            if (lost) {
                lost = false;
                onLink('back');
            }
            // A new link: the device says what runs. Nothing sent before the loss is sent again.
            wire({ type: 'firmware_report' });
            say('connected');
        },
        lost() {
            pending = null;
            onRecord({ src: 'device', kind: 'state', t: now(), status: 'unknown' });
            if (!lost) {
                lost = true;
                onLink('lost');
            }
            say('link lost · state unknown');
        },
        message(m) {
            if (m.type === 'firmware_state') {
                const rec = stateRecord(m);
                if (rec.status !== 'updating')
                    pending = null;
                onRecord(rec);
                say(rec.status === 'running' ? `running ${rec.firmware.version ?? rec.firmware.sha256.slice(0, 12)}` : rec.status);
            }
            else if (m.type === 'firmware_reply' && typeof m.text === 'string')
                onRecord({ src: 'device', kind: 'reply', t: now(), text: m.text.slice(0, 500) });
        }
    };
    hub.firmware = fw;
    onLog(`firmware of ${unit.uid ?? 'the device'} on ${hub.link.url} (port ${hub.link.port}): the device fetches images from this listener with its key`);
    if (hub.ws?.open)
        fw.connected();
    else
        say('waiting for the device');
    return {
        get status() { return status; },
        get busy() { return !!pending; },
        async send(r) {
            const verb = r?.verb;
            if (!['report', 'update', 'rollback'].includes(verb))
                throw refuse(`the firmware channel takes report, update and rollback, not ${JSON.stringify(verb ?? r).slice(0, 80)}`, 422);
            if (!hub.ws?.open)
                throw refuse('the device is not connected: nothing was sent');
            if (verb === 'report')
                return wire({ type: 'firmware_report' }), { sent: 'report' };
            if (pending)
                throw refuse(`an ${pending} is under way and the device has not said what runs: nothing was sent`);
            if (verb === 'rollback') {
                pending = 'rollback';
                wire({ type: 'firmware_rollback' });
                say('rollback sent');
                return { sent: 'rollback', note: 'what runs is what the device reports' };
            }
            if (!SHA256.test(r.sha256 ?? ''))
                throw refuse('an update names the image\'s sha256 (64 lowercase hex)', 422);
            const image = services.images?.image?.(r.sha256) ?? null;
            if (!image)
                throw refuse(`this host offers no image ${r.sha256} (a rollout under way offers its release's): nothing was sent`);
            if (r.size !== undefined && r.size !== image.length)
                throw refuse(`the offered image is ${image.length} bytes; the update states ${r.size}: nothing was sent`);
            pending = 'update';
            wire({ type: 'firmware_update', sha256: r.sha256, size: image.length, ...(text(r.version) ? { version: text(r.version) } : {}), url: `/v1/firmware/${hub.link.sessionId}/${hub.link.deviceId}/${r.sha256}` });
            say(`update ${text(r.version) ?? r.sha256.slice(0, 12)} sent`);
            return { sent: 'update', note: 'accepted is not running: what runs is what the device reports' };
        },
        async stop() { return { stopped: true, note: 'an update under way is not interrupted: the device\'s bootloader decides at boot' }; },
        async close() {
            if (hub.firmware === fw)
                hub.firmware = null;
            if (hub.idle())
                await hub.close();
        }
    };
}
