/**
 * Firmware releases and staged rollouts (docs/firmware-updates.md), and a definition held to its firmware (docs/devices.md
 * § firmware). Pure: no files, no network, no devices.
 *
 * A release (`.firmware.tsx`) names an image, its SHA-256, its SBOM, the device definition it is for and the hardware
 * revisions it supports. A rollout (`.rollout.tsx`) pushes one release to the units of one world: a canary share, then
 * waves. The channel a unit takes an update on has the format `firmware` (`FIRMWARE_FORMAT`):
 *
 *   command (in)   { verb: 'report' }                                   say what runs now
 *                  { verb: 'update', version, sha256, size, image }     fetch the image (`image`: the host's address of
 *                                                                       it), check its digest, write the other slot,
 *                                                                       boot it; `retryOf` (a seq) when a principal
 *                                                                       sends it again
 *                  { verb: 'rollback' }                                 boot the other slot (the image that ran before)
 *   state (out)    { status: running | updating | unknown, firmware?: { sha256, version?, slot?, securityVersion? },
 *                    previous?: { sha256, version? }, minSecurityVersion?, values?: { bootCount?, … } }
 *                  `minSecurityVersion`: the lowest security version the unit's bootloader boots (its anti-rollback
 *                  eFuse); absent when the unit does not say
 *   reply (out)    { text }                                             what the device said (a refusal, a rollback at
 *                                                                       boot); never proof of what runs
 *
 * What runs is what the device's own state record says (`firmware.sha256`), unknown until it says it. An update's
 * acceptance is not the new image running.
 *
 * A rollout run records its own `rollout` stream (`ROLLOUT_STREAM`): `kind: 'evidence'` records whose `what` is
 * `rollout-plan`, `unit-before`, `wave-start`, `unit-update`, `health`, `wave-end`, `halt`, `retry`, `rollback`,
 * `done`. `rolloutState` folds them.
 */
import { checkRecord } from './studies.js';
import { judge, limitText } from './testplans.js';
import { validateChannels } from './streams.js';

export const FIRMWARE_FORMAT = 'firmware';
export const ROLLOUT_STREAM = Object.freeze({ id: 'rollout', dir: 'out', medium: 'records', format: 'rollout-event' });
/** How long a unit has to report the release's digest after an update when the rollout says no settleMs. */
export const ASSUMED_SETTLE_MS = 60000;
export const SHA256 = /^[0-9a-f]{64}$/;

const finite = x => typeof x === 'number' && Number.isFinite(x);

/**
 * What an SBOM file is: CycloneDX JSON (`bomFormat: "CycloneDX"`) or SPDX JSON (`spdxVersion`), with its component
 * count. → { kind, components } or { problem }.
 */
export function sbomOf(text) {
    let doc;
    try {
        doc = JSON.parse(text);
    }
    catch {
        return { problem: 'the SBOM is not JSON (CycloneDX JSON or SPDX JSON)' };
    }
    if (doc?.bomFormat === 'CycloneDX' && typeof doc.specVersion === 'string')
        return { kind: `CycloneDX ${doc.specVersion}`, components: Array.isArray(doc.components) ? doc.components.length : 0 };
    if (typeof doc?.spdxVersion === 'string')
        return { kind: doc.spdxVersion, components: Array.isArray(doc.packages) ? doc.packages.length : 0 };
    return { problem: 'the SBOM is neither CycloneDX JSON (bomFormat, specVersion) nor SPDX JSON (spdxVersion)' };
}

/**
 * What a release lacks, without sending anything: one check record each. `image`: { sha256, size } of the image file
 * as read now, or null when it is missing; `sbom`: the SBOM file's text, or null.
 */
export function releaseProblems(release, { image = null, sbom = null } = {}) {
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    add('sha256', SHA256.test(release?.sha256 ?? ''), `sha256 ${release?.sha256 ?? '(none)'}`);
    if (!image)
        add('image', false, `the image ${release?.image} is not there`);
    else {
        add('image', image.sha256 === release.sha256, image.sha256 === release.sha256 ? `${release.image}: SHA-256 as the release states` : `${release.image} has SHA-256 ${image.sha256}; the release states ${release.sha256}: the file is not the release`);
        if (release.size !== undefined)
            add('size', image.size === release.size, `${release.image}: ${image.size} bytes${image.size === release.size ? '' : `; the release states ${release.size}`}`);
    }
    if (sbom === null)
        add('sbom', false, `the SBOM ${release?.sbom} is not there`);
    else {
        const s = sbomOf(sbom);
        add('sbom', !s.problem, s.problem ? `${release.sbom}: ${s.problem}` : `${release.sbom}: ${s.kind}, ${s.components} component(s)`);
    }
    const revs = (release?.supports ?? []).map(s => s.revision);
    add('supports', revs.length > 0, revs.length ? `hardware revisions ${revs.join(', ')}` : 'the release names no <supports revision>: it supports no unit');
    if (release?.securityVersion !== undefined)
        add('securityVersion', Number.isInteger(release.securityVersion) && release.securityVersion >= 0, `security version ${release.securityVersion}`);
    return out;
}

/** Why a unit may not take a release, or null: its definition and its hardware revision. `device`: the release's definition address. */
export function ineligible(release, unit, device) {
    if (unit.deviceAddress !== device)
        return `${unit.uid} is a ${unit.deviceAddress}; the release is for ${device}`;
    if (typeof unit.revision !== 'string')
        return `${unit.uid} states no hardware revision (<unit revision="…">), so whether the release supports it is unknown`;
    if (!(release.supports ?? []).some(s => s.revision === unit.revision))
        return `${unit.uid} is revision ${unit.revision}; the release supports ${(release.supports ?? []).map(s => s.revision).join(', ') || 'none'}`;
    return null;
}

/**
 * Why a unit's bootloader would refuse a release, or null: the unit said the lowest security version it boots
 * (`minSecurityVersion`, its anti-rollback eFuse) and the release's is below it (none stated is 0, as ESP-IDF builds
 * it). Nothing is sent to such a unit: the update could only fail at boot. A unit that did not say is not judged here.
 */
export function antiRollback(release, unit) {
    const floor = unit?.minSecurityVersion;
    if (!Number.isInteger(floor))
        return null;
    const sv = Number.isInteger(release?.securityVersion) ? release.securityVersion : 0;
    return sv < floor ? `${release?.version ?? 'the release'} has security version ${sv}${release?.securityVersion === undefined ? ' (it states none)' : ''}; this unit boots nothing below ${floor} (its anti-rollback eFuse): nothing was sent` : null;
}

/** What a rollout lacks in itself: canary and waves (cumulative percentages, increasing, the last 100). */
export function rolloutProblems(rollout) {
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    const c = rollout?.canary, w = rollout?.waves;
    add('canary', finite(c) && c > 0 && c < 100, `canary ${c}%${finite(c) && c > 0 && c < 100 ? '' : ': a share above 0 and below 100'}`);
    const ok = Array.isArray(w) && w.length > 0 && w.every(finite) && w.every((x, i) => x > (i ? w[i - 1] : c)) && w.at(-1) === 100;
    add('waves', ok, `waves ${JSON.stringify(w)}${ok ? '' : ': cumulative percentages, each above the canary and the one before, the last 100'}`);
    add('channel', typeof rollout?.channel === 'string' && !!rollout.channel, `channel ${rollout?.channel ?? '(none)'}`);
    for (const h of rollout?.health ?? []) {
        if (!(finite(h.min) || finite(h.max) || h.equals !== undefined))
            add(`health:${h.id}`, false, `health ${h.id}: ${h.read} has no limit, so it can never pass`);
        if (finite(h.min) && finite(h.max) && h.min > h.max)
            add(`health:${h.id}`, false, `health ${h.id}: min ${h.min} is above max ${h.max}`);
    }
    if (rollout?.settleMs !== undefined && !(finite(rollout.settleMs) && rollout.settleMs >= 0 && rollout.settleMs <= 86400000))
        add('settleMs', false, 'settleMs is 0 to 86400000 ms');
    return out;
}

/**
 * The waves of a rollout over its units (`uids`, in the order given): the canary first, then each wave up to its
 * cumulative share. Each stage holds at least one unit while units remain. → [[uid…], …] (the canary is stage 0).
 */
export function planWaves(uids, canary, waves) {
    const n = uids.length, stages = [], shares = [canary, ...waves];
    let done = 0;
    for (const pct of shares) {
        const upTo = Math.min(n, Math.max(done + 1, Math.ceil(n * pct / 100)));
        if (upTo > done)
            stages.push(uids.slice(done, upTo));
        done = upTo;
    }
    return stages;
}

/** What a unit's firmware channel says runs now, from its records: { sha256, version?, t } or null (unknown). */
export function runningOf(records) {
    for (let i = records.length - 1; i >= 0; i--) {
        const r = records[i];
        if (r.kind === 'state')
            return r.status !== 'unknown' && typeof r.firmware?.sha256 === 'string' ? { sha256: r.firmware.sha256, ...(r.firmware.version ? { version: r.firmware.version } : {}), seq: r.seq, t: r.t } : null;
    }
    return null;
}

/** A health check of one unit: the check's limits against the value its channel reported. */
export const healthOf = (h, reading) => ({ id: h.id, ...judge(h, reading), limit: limitText(h) });

/**
 * The rollout run's state from its `rollout` stream records: { phase: planned | running | halted | done, stages,
 * wave (the stage under way or last done), units: { [uid]: { status, running?, detail? } }, halt? }. `halted` is
 * final for the run: nothing advances it. A unit's status is the newest of `unit-before` (`before`), `unit-update`
 * (updated | already | refused | unhealthy | failed | unknown), `rollback` (rolled-back | unknown) and `retry`.
 */
export function rolloutState(records) {
    const ev = records.filter(r => r.kind === 'evidence');
    const plan = ev.find(r => r.what === 'rollout-plan');
    const state = { phase: plan ? 'planned' : 'none', stages: plan?.stages ?? [], wave: -1, units: {}, health: {} };
    for (const r of ev) {
        if (r.what === 'unit-before')
            state.units[r.uid] = { status: r.status ?? 'before', ...(r.running ? { running: r.running } : {}), ...(r.minSecurityVersion !== undefined ? { minSecurityVersion: r.minSecurityVersion } : {}), ...(r.detail ? { detail: r.detail } : {}) };
        else if (r.what === 'wave-start')
            Object.assign(state, { phase: 'running', wave: r.wave });
        else if (r.what === 'unit-update' || r.what === 'rollback' || r.what === 'retry')
            state.units[r.uid] = { ...state.units[r.uid], status: r.status, ...(r.running !== undefined ? { running: r.running } : {}), ...(r.minSecurityVersion !== undefined ? { minSecurityVersion: r.minSecurityVersion } : {}), ...(r.detail ? { detail: r.detail } : {}) };
        else if (r.what === 'health')
            (state.health[r.uid] ??= []).push({ id: r.check, status: r.status, ...(r.value !== undefined ? { value: r.value } : {}) });
        else if (r.what === 'halt')
            Object.assign(state, { phase: 'halted', halt: { reason: r.reason, ...(r.wave !== undefined ? { wave: r.wave } : {}), t: r.t } });
        else if (r.what === 'done' && state.phase !== 'halted')
            state.phase = 'done';
    }
    const last = ev.filter(r => r.what === 'wave-end').at(-1);
    state.passed = last ? (last.status === 'pass' ? last.wave : last.wave - 1) : -1;
    return state;
}

// ── a definition and its firmware ──────────────────────────────────────────────────────────────────────────────────

/**
 * A DEFINITION AND ITS FIRMWARE (docs/devices.md § firmware). A definition names the firmware its hardware runs and the
 * hardware revision it is:
 *
 *   <device name="…" firmware="../../firmware/cam" revision="A">     a ref to the firmware's project folder (relative to
 *                                                                     the definition.tsx, or an address)
 *   <device name="…" firmware="sha256:<64 hex>" revision="A">        or a release, by the digest of its image
 *
 * The firmware's project folder holds `firmware.tsx` (or .py, .rs): the same <firmware> element as a release, with no
 * image: what the firmware says it gives, its channels as a definition writes them, and the hardware revisions it
 * supports:
 *
 *   <firmware name="ESP32 camera">
 *     <supports revision="A" />
 *     <channel id="cam" dir="out" medium="video" format="video" transport="host-wire" seals="device" />
 *   </firmware>
 *
 * `firmwareProblems` holds the two to each other, channel by channel (`commandagi check <definition.tsx>`). Pure: no
 * file, no network.
 */
/** A release named by the SHA-256 of its image. */
export const FIRMWARE_RELEASE = /^sha256:[0-9a-f]{64}$/;
/** The fields of a channel that the firmware and the definition must agree on (absent on both sides: agreed). */
export const AGREED_FIELDS = Object.freeze(['dir', 'medium', 'format', 'dialect', 'transport']);
const text = x => typeof x === 'string' && x.trim().length > 0;

/** What a definition's `firmware` names: null (none), { release: '<hex>' }, or { ref: '<path or address>' }. */
export function firmwareOf(def) {
    const f = def?.firmware;
    if (f === undefined || f === null)
        return null;
    if (!text(f))
        throw Error('firmware is a ref to the firmware\'s project folder (a path from the definition, or an address) or a release sha256:<64 hex>');
    if (FIRMWARE_RELEASE.test(f))
        return { release: f.slice('sha256:'.length) };
    if (f.startsWith('sha256:'))
        throw Error(`firmware ${f} is not a release digest: sha256: then 64 lower-case hex digits`);
    return { ref: f };
}

/** The problems of a definition's `firmware` and `revision` fields, as words (validateDevices). */
export function firmwareFieldProblems(def) {
    const out = [];
    try {
        firmwareOf(def);
    }
    catch (e) {
        out.push(e.message);
    }
    if (def?.revision !== undefined && !text(def.revision))
        out.push('revision is the hardware revision this definition is (a word, such as A or 1.2)');
    return out;
}

/**
 * A firmware's declaration as read: { name, revisions?, channels }, checked (its channels by the definition's rules).
 * `revisions`: the hardware revisions of its `<supports revision>` elements, absent when it names none.
 */
export function readFirmware(doc) {
    if (!doc || typeof doc !== 'object' || !text(doc.name))
        throw Error('a firmware declares its name (<firmware name="…">)');
    if (doc.supports !== undefined && (!Array.isArray(doc.supports) || !doc.supports.every(s => text(s?.revision))))
        throw Error('a firmware names each hardware revision it supports as <supports revision="A" />');
    const channels = doc.channels ?? [];
    validateChannels(channels);
    const revisions = doc.supports?.length ? doc.supports.map(s => s.revision) : undefined;
    return { ...doc, ...(revisions ? { revisions } : {}), channels };
}

/**
 * Where a definition and the release it names by digest (`firmware="sha256:…"`) disagree → the same problems as
 * `firmwareProblems`. `forThis`: the release's `device` is this definition; `image`: { sha256, size } of the release's
 * image file as read now, or null when this computer has no copy (a warning: its bytes are not checked). An error: a
 * release for another definition, an image whose digest is not the release's, a revision the release does not support.
 */
export function releaseDefinitionProblems(def, release, { forThis, image }) {
    const out = [], name = `release ${release.version}`;
    if (!forThis)
        out.push({ severity: 'error', field: 'device', firmware: release.device, message: `the ${name} is for ${release.device}, not for this definition` });
    if (!image)
        out.push({ severity: 'warning', field: 'image', firmware: release.image, message: `the ${name}'s image ${release.image} is not on this computer: its bytes are not checked` });
    else if (image.sha256 !== release.sha256)
        out.push({ severity: 'error', field: 'image', firmware: release.image, message: `the ${name}'s image ${release.image} has SHA-256 ${image.sha256}, not the release's ${release.sha256}` });
    const revisions = (release.supports ?? []).map(s => s.revision);
    if (!revisions.length)
        out.push({ severity: 'error', field: 'revision', definition: def.revision ?? null, firmware: [], message: `the ${name} names no <supports revision>: it supports no unit` });
    else if (def.revision === undefined)
        out.push({ severity: 'warning', field: 'revision', firmware: revisions, message: `the ${name} supports revision ${revisions.join(', ')}; the definition names no revision` });
    else if (!revisions.includes(def.revision))
        out.push({ severity: 'error', field: 'revision', definition: def.revision, firmware: revisions, message: `revision ${def.revision}: the ${name} supports ${revisions.join(', ')}, not it` });
    return out;
}

/**
 * Where a definition and the firmware it names disagree → [{ severity, channel?, field?, definition?, firmware?, message }].
 * An error: a channel the definition declares that the firmware does not give, a field they disagree on, a revision the
 * firmware is not built for. A warning: a channel the firmware gives that the definition does not declare (nothing
 * reaches it), a firmware that names revisions while the definition names none.
 */
export function firmwareProblems(def, firmware) {
    const fw = readFirmware(firmware), out = [];
    const theirs = new Map(fw.channels.map(c => [c.id, c]));
    for (const c of def.channels ?? []) {
        const f = theirs.get(c.id);
        if (!f) {
            out.push({ severity: 'error', channel: c.id, message: `channel ${c.id}: the definition declares it; the firmware ${fw.name} does not give it` });
            continue;
        }
        for (const field of AGREED_FIELDS)
            if ((c[field] ?? null) !== (f[field] ?? null))
                out.push({ severity: 'error', channel: c.id, field, definition: c[field] ?? null, firmware: f[field] ?? null, message: `channel ${c.id}: ${field} is ${JSON.stringify(c[field] ?? null)} in the definition and ${JSON.stringify(f[field] ?? null)} in the firmware ${fw.name}` });
    }
    const ours = new Set((def.channels ?? []).map(c => c.id));
    for (const f of fw.channels)
        if (!ours.has(f.id))
            out.push({ severity: 'warning', channel: f.id, message: `channel ${f.id}: the firmware ${fw.name} gives it; the definition does not declare it, so nothing reaches it` });
    if (fw.revisions) {
        if (def.revision === undefined)
            out.push({ severity: 'warning', field: 'revision', firmware: fw.revisions, message: `the firmware ${fw.name} is built for revision ${fw.revisions.join(', ')}; the definition names no revision` });
        else if (!fw.revisions.includes(def.revision))
            out.push({ severity: 'error', field: 'revision', definition: def.revision, firmware: fw.revisions, message: `revision ${def.revision}: the firmware ${fw.name} is built for ${fw.revisions.join(', ')}, not for it` });
    }
    return out;
}
