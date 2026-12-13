/**
 * A simulation run (docs/worlds-and-runs.md § a simulated run of a scene): a simulated run (`reality: simulation`) of
 * the file whose scene the engine steps (a design, or a world's model), recording what the engine did, recorded as the run's
 * own two streams, each the strand of the replica that runs it (`replica`: a host's id, a browser's id; docs/sync.md
 * § rule 2) — `streams/sim@<replica>/` (one growing `data.bin` of frames laid out by world/sim.js `simLayout`, step 0 first)
 * and `streams/sim-input@<replica>/` (every command a principal gave it, recorded BEFORE the engine gets it, then the step it took
 * effect at), and a stream per tactile skin of its robots (`streams/<robot>.<channel>@<replica>/data.bin`, world/tactile.js).
 * The run's `simulator` says how to run it again: `{ driver: 'sim', settings: { hz, record_hz, param.* } }`.
 * `id` names the run's folder (else its start time), `ofRef` is the ref run.json's `of` writes (relative to run.json; else
 * the file's address), `title` and `description` are written as given. `agents`: the ids of the scene's agents
 * (world/sim-agents.js), members from its start. `seal`: the recorder's key and block feed (a host seals what it
 * records: docs/integrity.md), as RunWriter takes it. Pure adapter over RunWriter. The engine is a session's (sim-session.js) or an in-process SimEngine.
 */
import { RunWriter } from './streams.js';
import { simEncoding, simLayout, simulatorOf, SIM_STATE, SIM_INPUT, SIM_CHECKPOINT, commandRecord } from '../../domain/world/sim.js';
import { opsChannel, opsRecord } from '../../domain/world/sim-ops.js';

/**
 * Extract the latest resumable checkpoint and any subsequent applied commands from a run's recorded streams
 * (`sim-checkpoint` and `sim-input`). Pure: given arrays of parsed records, returns `{ checkpoint, tail, lastStep }`
 * where `checkpoint` is the newest `{ step, t, state, policies }` (or null) and `tail` is `[{ step, cmd, by }]`
 * for every command applied after `checkpoint.step` (or from step 0 when there is no checkpoint).
 */
export function resumeRunState(checkpointRecords = [], inputRecords = []) {
    let checkpoint = null;
    for (const r of checkpointRecords ?? [])
        if (r?.kind === 'event' && r.event === 'checkpoint' && Number.isInteger(r.step) && r.state)
            if (!checkpoint || r.step >= checkpoint.step)
                checkpoint = { step: r.step, t: r.at ?? 0, state: r.state, policies: r.policies ?? null };
    const after = checkpoint ? checkpoint.step : -1;
    const cmds = new Map();
    const tail = [];
    let lastStep = checkpoint ? checkpoint.step : 0;
    for (const r of inputRecords ?? []) {
        if (r?.kind === 'command' && Number.isInteger(r.id)) {
            const { id, seq, ts, hlc, src, kind, by, asked, ...cmd } = r;
            cmds.set(id, { cmd, by: by ?? asked ?? null });
        }
        else if (r?.kind === 'event' && r.event === 'applied' && Number.isInteger(r.command) && Number.isInteger(r.step)) {
            if (r.step > lastStep)
                lastStep = r.step;
            if (r.step > after && cmds.has(r.command)) {
                const c = cmds.get(r.command);
                tail.push({ step: r.step, t: r.at ?? null, cmd: c.cmd, by: c.by });
            }
        }
    }
    return { checkpoint, tail, lastStep };
}

/**
 * Bind a `SimRunRecorder` to an already-open `RunWriter` (freshly started or reopened from disk).
 * Opens `sim`, `sim-input`, tactile streams, and lazily opens `sim-checkpoint` and `operations-*` streams.
 */
export async function attachSimRun(run, { scene, principal, tactile = [] }) {
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a simulation run needs the principal that starts it (person:<id> or agent:<id>)');
    // A scene that records nothing but time (every grid and particle set `record: false`, no bodies or systems) has no
    // state stream: its run is its commands, and a replay recomputes the state from the file (docs/formats.md § simulations).
    const size = simLayout(scene).fields.length, state = size > 1 ? await run.open(null, SIM_STATE, { encoding: simEncoding(scene) }) : null, input = await run.open(null, SIM_INPUT);
    // A robot's tactile skins (world/tactile.js): one stream each, `<robot>.<channel>`, its frames on the run's clock.
    // `tactile`: [{ robot, device (the ref the scene writes), channel (the definition's channel) }].
    const skins = new Map();
    for (const t of tactile)
        skins.set(`${t.robot}.${t.channel.id}`, await run.open({ uid: t.robot, device: t.device }, t.channel));
    // Each operations system's events (world/sim-ops.js): one stream, `operations-<system>`, opened at its first event.
    const plants = new Map();
    // Periodic resumable state checkpoints (`streams/sim-checkpoint@<replica>/`), opened on first write or read.
    let checkpoints = null;
    let commandSeq = (input.records ?? []).reduce((m, r) => (r?.kind === 'command' && Number.isInteger(r.id) ? Math.max(m, r.id) : m), 0);
    let frames = 0;
    async function ensureCheckpoints() {
        return (checkpoints ??= await run.open(null, SIM_CHECKPOINT));
    }
    return {
        run, state, input,
        /** Read the latest checkpoint and any subsequent applied commands from this run's streams. */
        async resumeState() {
            const cp = await ensureCheckpoints();
            return resumeRunState(cp.records ?? [], input.records ?? []);
        },
        /** Write a resumable state checkpoint (`saveSim(engine)` + policy states) into `sim-checkpoint`. */
        async checkpoint({ step, t, state: saved, policies = null }) {
            const cp = await ensureCheckpoints();
            cp.append({ src: 'sim', kind: 'event', event: 'checkpoint', step, at: t, state: saved, ...(policies ? { policies } : {}) });
            await cp.flush();
        },
        /** Append what the skins read: [{ robot, channel (its id), t (s), kpa }] (the engine's `tactile()`, with its time). */
        async taxels(readings) {
            const by = new Map();
            for (const x of readings) {
                const k = `${x.robot}.${x.channel}`;
                if (!skins.has(k))
                    throw Error(`no tactile stream ${k} in this run`);
                by.set(k, [...(by.get(k) ?? []), [x.t, ...x.kpa]]);
            }
            for (const [k, rows] of by)
                await skins.get(k).appendFrames(rows);
        },
        /** Append a plant's events by system: { <system>: [{ t, ev, seq, … }] } (the engine's `drainOpsEvents()`). */
        async ops(bySystem) {
            for (const [system, events] of Object.entries(bySystem ?? {})) {
                if (!events.length)
                    continue;
                if (!plants.has(system))
                    plants.set(system, await run.open(null, opsChannel(system)));
                const s = plants.get(system);
                for (const e of events)
                    s.append(opsRecord(e));
            }
        },
        /** Append frames the engine produced: the bytes of `n` whole f64 frames, or an array of rows. */
        async frames(bytesOrRows) {
            const rows = [];
            if (bytesOrRows instanceof Uint8Array) {
                if (bytesOrRows.byteLength % (size * 8))
                    throw Error('frames are whole: the bytes are not a multiple of the frame size');
                const f = new Float64Array(bytesOrRows.buffer.slice(bytesOrRows.byteOffset, bytesOrRows.byteOffset + bytesOrRows.byteLength));
                for (let i = 0; i < f.length; i += size)
                    rows.push(Array.from(f.subarray(i, i + size)));
            }
            else
                rows.push(...bytesOrRows.map(r => Array.from(r)));
            frames += rows.length;
            if (state)
                await state.appendFrames(rows);
        },
        /**
         * Record a command, then send it. This calls `send(cmd)` (the engine) only after the record exists, and records
         * its answer (the step it took effect at) as its own event. It records a refusal too, and never retries.
         */
        async command(cmd, send, { by = principal } = {}) {
            const id = ++commandSeq;
            input.append({ id, ...commandRecord(cmd), src: 'operator', kind: 'command', by });
            try {
                const r = await send(cmd);
                input.append({ src: 'sim', kind: 'event', event: 'applied', command: id, step: r.step, at: r.t, ...(r.effective ? { effective: r.effective } : {}) });
                return r;
            }
            catch (e) {
                input.append({ src: 'sim', kind: 'event', event: 'rejected', command: id, reason: e.message });
                throw e;
            }
        },
        /**
         * Record several commands of one principal (one decision), then send them together: `send(cmds)` → each one's
         * answer ({ step, t, effective? } or { error }), recorded as each one's event. → the answers.
         */
        async commands(cmds, send, { by = principal } = {}) {
            const ids = cmds.map(cmd => {
                const id = ++commandSeq;
                input.append({ id, ...commandRecord(cmd), src: 'operator', kind: 'command', by });
                return id;
            });
            const rs = await send(cmds);
            rs.forEach((r, i) => input.append(r.error === undefined ? { src: 'sim', kind: 'event', event: 'applied', command: ids[i], step: r.step, at: r.t, ...(r.effective ? { effective: r.effective } : {}) } : { src: 'sim', kind: 'event', event: 'rejected', command: ids[i], reason: r.error }));
            return rs;
        },
        get frameCount() { return frames; },
        async close(opts) {
            await state?.flush();
            await input.flush();
            await checkpoints?.flush();
            for (const s of [...skins.values(), ...plants.values()])
                await s.flush();
            await run.close(opts);
        }
    };
}

export async function startSimRun(sink, { of, ofRef, scene, values = {}, principal, title, description, id, now, replica, kind = 'session', settings: extra = {}, from = null, thread = null, tactile = [], agents = [], seal = null }) {
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a simulation run needs the principal that starts it (person:<id> or agent:<id>)');
    const settings = { ...simulatorOf(scene).settings, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`param.${k}`, v])), ...extra };
    // `from`: the run it goes on from (a robot joined or left a running simulation: { run: <ref>, t }).
    const run = await RunWriter.start(sink, { of, ofRef, reality: 'simulation', kind, title, description, id, now, replica, ...(from ? { from } : {}), ...(thread ? { thread } : {}), simulator: { driver: 'sim', settings }, ...(seal ? { seal } : {}) });
    // The agents the scene attaches to its units are members of its run from the start (`agents`: their ids).
    for (const agent of agents)
        run.join({ agent });
    return attachSimRun(run, { scene, principal, tactile });
}
