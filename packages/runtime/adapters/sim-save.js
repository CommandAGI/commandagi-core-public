/**
 * A SIMULATION'S SAVE (docs/formats.md § the simulation session, "save and restore"): the whole state of a running
 * SimEngine, for every scene, as plain JSON that crosses a worker's port, a socket or a request unchanged.
 *
 * A save is the engine's history, not a dump of its memory. The engine is deterministic: a scene, its parameter values
 * and the same acts at the same steps give the same bytes (sim-engine.js, "a step is always 1 / hz seconds, in a fixed
 * order"). Its state lives in Rapier's WebAssembly, in typed arrays, and in the closures of the kernels (a neuron
 * network's random stream, a society's agents, a predictor's memory); a dump would need a writer and a reader for each
 * and would break each time a kernel gains a field. The history needs neither, so `save` is never refused:
 *
 *   { scene, step, history, joints, frame }
 *   scene    a digest of the scene and its values as the engine was built: a save restores only into the same scene
 *   step     the step it was saved at
 *   history  every act on the engine since it was built, in order, each at its step: { step, cmd } (a command, the
 *            refused ones too: a refusal may have acted before it refused), { step, start } (a kept rest or a carried
 *            cloth written into it, sim-rest.js `restState`), { step, flight } (an aircraft's inputs), { step, flow }
 *            (a factory resumed from a saved state), { step, provide } (the ref of a definition given while it ran)
 *   joints   each joint's unwrapped turn as the frames read it (an output kept between frames, not physics)
 *   frame    the frame at `step` (base64 of the f64 frame of world/sim.js simLayout): what a restore must reach, and
 *            the starting state another solver reads when a branch goes to a place that runs another engine
 *
 * A restore builds the scene again and replays the history to `step`. It is exact: the restored engine's next frames
 * are byte for byte the ones the saved engine made. It is checked: when the replayed frame is not the saved one (another
 * build of the engine, another machine's arithmetic) the restore is refused and nothing changes. It costs the steps
 * since the scene was built, at the engine's speed with nothing drawn (docs/formats.md gives the measured rate).
 * Typed arrays are written as { ta: <type>, b64 }, and NaN and the infinities as { num }.
 */
import { startAtRest } from './sim-rest.js';
import { loadSnapshot, snapshotOf } from './sim-snapshot.js';
/** FNV-1a over the text, 64 bits as two 32-bit halves: a scene's identity in a save (a check of sameness, not a secret). */
function digestOf(text) {
    let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
/** The digest of the scene and values an engine was built from. */
export function sceneDigest(engine) {
    return engine.digest ??= digestOf(JSON.stringify({ scene: engine.source.scene, values: engine.source.overrides ?? {} }));
}
function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function fromBase64(text) {
    const s = atob(text), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++)
        out[i] = s.charCodeAt(i);
    return out;
}
const f64Text = a => toBase64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const f64Of = text => { const b = fromBase64(text); return new Float64Array(b.buffer, 0, b.byteLength / 8); };
export { toBase64, fromBase64 };
const TYPED = { Float64Array, Float32Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array, Uint8ClampedArray };
/** JSON-safe: each typed array as { ta: <its type>, b64 }, each number JSON cannot hold (NaN, ±Infinity) as { num }. */
export function plain(v) {
    if (ArrayBuffer.isView(v) && TYPED[v.constructor.name])
        return { ta: v.constructor.name, b64: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (typeof v === 'number' && !Number.isFinite(v))
        return { num: String(v) };
    if (Array.isArray(v))
        return v.map(plain);
    if (v && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
    return v;
}
/** The inverse of `plain`. */
export function typed(v) {
    if (Array.isArray(v))
        return v.map(typed);
    if (v && typeof v === 'object') {
        const keys = Object.keys(v);
        if (keys.length === 2 && typeof v.ta === 'string' && typeof v.b64 === 'string' && TYPED[v.ta]) {
            const b = fromBase64(v.b64), T = TYPED[v.ta];
            return new T(b.buffer, 0, b.byteLength / T.BYTES_PER_ELEMENT);
        }
        if (keys.length === 1 && typeof v.num === 'string')
            return Number(v.num);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typed(x)]));
    }
    return v;
}
/** Each joint's unwrapped reading (turn, last angle), which only `frame()` moves. */
const jointsOf = e => Object.fromEntries([...e.jointValues].map(([id, v]) => [id, [v.turn, v.prev]]));
/** The frame at the engine's step, its bytes as base64 (`frame()` moves the joints' unwrapped turns: read them before). */
function frameText(e) {
    return f64Text(e.frame());
}
/** The whole state of the engine now (see the top). */
export function saveSim(engine) {
    const pilots = engine.aircraft.filter(a => a.pilot).map(a => a.id);
    if (pilots.length)
        throw Error(`aircraft ${pilots.join(', ')} fly under a pilot this engine was handed, which a save does not hold`);
    const joints = jointsOf(engine);
    // The engine's own state, read before the frame (which moves the joints' unwrapped turns): a restore loads it.
    let snapshot = null, replays = null;
    try {
        snapshot = plain(snapshotOf(engine));
    }
    catch (e) {
        if (!e.unreadable)
            throw e;
        replays = e.unreadable;
    }
    return { scene: sceneDigest(engine), step: engine.steps, history: plain(engine.history), joints, ...(snapshot ? { snapshot } : { replays }), frame: frameText(engine) };
}
/** One act of the history, as the engine first took it. */
function act(e, entry, devices) {
    if (entry.cmd) {
        try {
            e.apply(entry.cmd);
        }
        catch { /* refused then too: the history keeps it for what it did before it refused */ }
    }
    else if (entry.start) {
        if (!startAtRest(e, entry.start))
            throw Error('a rest it started from does not fit this scene');
    }
    else if (entry.flight)
        e.flightCommand(entry.flight);
    else if (entry.ops)
        e.resumeOps(entry.ops.id, entry.ops.state);
    else if (entry.provide) {
        const def = devices[entry.provide];
        if (!def)
            throw Error(`the definition ${entry.provide} given while it ran is not among this restore's devices`);
        e.provide(entry.provide, def);
    }
}
/**
 * Restore a `saveSim` into a FRESH engine of the same scene (step 0, nothing applied): its snapshot loaded when it has
 * one, else its history replayed. → { ok: true, by: 'snapshot' | 'replay' } or { ok: false, reason }; on a refusal the
 * engine is left where it stopped, for the caller to dispose. `devices`: the definitions a `provide` of the history
 * names. `replay: true` replays even a save with a snapshot (a test holds the two to the same bits).
 */
export function restoreSim(engine, saved, { devices = {}, replay = false } = {}) {
    if (!saved || typeof saved !== 'object' || !Array.isArray(saved.history) || !Number.isInteger(saved.step) || typeof saved.frame !== 'string')
        return { ok: false, reason: 'this is not a saved simulation' };
    if (saved.scene !== sceneDigest(engine))
        return { ok: false, reason: 'it was saved from another scene, or other values' };
    if (engine.steps !== 0 || engine.history.length)
        throw Error('a restore starts from a fresh engine');
    const by = saved.snapshot && !replay ? 'snapshot' : 'replay';
    if (by === 'snapshot') {
        try {
            loadSnapshot(engine, typed(saved.snapshot));
        }
        catch (e) {
            return { ok: false, reason: `the snapshot did not load: ${e instanceof Error ? e.message : String(e)}` };
        }
        engine.history = typed(saved.history);
        if (frameText(engine) !== saved.frame)
            return { ok: false, reason: 'the snapshot did not reach the saved state: another build of the engine' };
        return { ok: true, by };
    }
    try {
        for (const entry of typed(saved.history)) {
            if (!(entry.step <= saved.step))
                return { ok: false, reason: `an act at step ${entry.step} is after the save's step ${saved.step}` };
            while (engine.steps < entry.step)
                engine.step();
            act(engine, entry, devices);
        }
        while (engine.steps < saved.step)
            engine.step();
    }
    catch (e) {
        return { ok: false, reason: `the replay stopped: ${e instanceof Error ? e.message : String(e)}` };
    }
    for (const [id, [turn, prev]] of Object.entries(saved.joints ?? {})) {
        const v = engine.jointValues.get(id);
        if (v) {
            v.turn = turn;
            v.prev = prev;
        }
    }
    if (frameText(engine) !== saved.frame)
        return { ok: false, reason: 'the replay did not reach the saved state: another build of the engine, or another machine\'s arithmetic' };
    return { ok: true, by };
}
/** The frame a save holds (a Float64Array of the scene's layout): where another solver starts a branch from. */
export const savedFrame = saved => f64Of(saved.frame);
