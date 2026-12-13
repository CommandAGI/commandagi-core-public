/**
 * A recorded run of a society system (sim-society.js), read from the run's own streams: its frames
 * (`streams/sim@<replica>/data.bin`, the aggregates `sys.<id>.<name>`), its commands (`streams/sim-input@<replica>/`,
 * each `act` and the step it took effect at) and its decisions (`streams/decisions@<replica>/`, the step a model
 * decider was asked at). A frame records aggregates only, so an actor's state at a moment is the kernel stepped to that
 * moment from the run's parameters with the run's applied acts; `frameDisagreement` holds it to the frame the run
 * recorded there, so a kernel that has changed since the run was recorded is refused, not drawn. Nothing is copied.
 *
 * Pure: the caller reads the files.
 */
import { createSociety, societyState, FOREIGN } from './sim-society.js';

/** The rows of a run's `data.bin`: each frame a Float64Array of the fields, step 0 first. */
export function framesOf(fields, data) {
    const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data), size = fields.length * 8, count = Math.floor(bytes.byteLength / size);
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * size);
    return Array.from({ length: count }, (_, i) => Float64Array.from(fields, (_f, k) => view.getFloat64(i * size + k * 8, true)));
}

/** A records.jsonl's text as its records (a torn last line, as a stream still growing leaves it, is left out). */
export function recordsOf(text) {
    const out = [];
    for (const line of String(text ?? '').split('\n')) {
        if (!line.trim())
            continue;
        try {
            out.push(JSON.parse(line));
        }
        catch { /* the line a writer has not finished */ }
    }
    return out;
}

/**
 * Every command the run recorded, in its order, with what became of it and the step it was given before:
 * `{ step, cmd, by, decision, negotiation, outcome: 'applied' | 'rejected' | null, reason }`. The step is the one its
 * `applied` event names; a refused command takes the step its decision was asked at, or the step its negotiation ended
 * at (`decisions` records). A refused command of neither has no recorded step (`step: null`).
 */
export function recordedCommands(input, decisions = []) {
    const askedAt = new Map(decisions.filter(r => r.event === 'model-call').map(r => [r.id, r.step]));
    const endedAt = new Map(decisions.filter(r => r.event === 'negotiation-end').map(r => [r.negotiation, r.step]));
    const outcome = new Map(input.filter(r => r.kind === 'event' && r.command !== undefined).map(r => [r.command, r]));
    return input.filter(r => r.kind === 'command').map(r => {
        // The stream's envelope (time, sequence, clock, salt) and the record's own fields are not the command.
        const { t, seq, hlc, salt, id, src, kind, by, ...cmd } = r, o = outcome.get(id);
        const step = o?.event === 'applied' ? o.step
            : cmd.decision !== undefined && askedAt.has(cmd.decision) ? askedAt.get(cmd.decision)
                : cmd.negotiation !== undefined && endedAt.has(cmd.negotiation) ? endedAt.get(cmd.negotiation) : null;
        return { step: Number.isInteger(step) ? step : null, cmd, by, decision: cmd.decision ?? null, negotiation: cmd.negotiation ?? null, outcome: o?.event ?? null, ...(o?.reason ? { reason: o.reason } : {}) };
    });
}

/** The acts of `system` that took effect, by the step they took effect at. */
export function appliedActs(commands, system) {
    const by = new Map();
    for (const c of commands)
        if (c.outcome === 'applied' && c.cmd.verb === 'act' && c.cmd.system === system && c.step !== null)
            by.set(c.step, [...(by.get(c.step) ?? []), c.cmd]);
    return by;
}

/** The kernel of a resolved society system stepped `steps` times, each step's acts given before it (as the engine does). */
export function societyAt(system, acts, steps, { flows = true } = {}) {
    const k = createSociety(system, { flows });
    for (let s = 0; s < steps; s++) {
        for (const cmd of acts.get(s) ?? [])
            k.act(cmd);
        k.step();
    }
    return k;
}

/** The kernel's aggregates by name (what a frame records as `sys.<id>.<name>`). */
export function kernelValues(kernel) {
    const v = {};
    kernel.write(v, kernel.names);
    return v;
}

/**
 * Where the kernel's aggregates differ from a frame's `sys.<id>.*` values: the first name and both numbers, or null when
 * every one is the same number (NaN as NaN).
 */
export function frameDisagreement(kernel, system, values) {
    const now = kernelValues(kernel);
    for (const name of societyState(system)) {
        const recorded = values[`sys.${system.id}.${name}`], computed = now[name];
        if (!(recorded === computed || (Number.isNaN(recorded) && Number.isNaN(computed))))
            return { name, recorded, computed };
    }
    return null;
}

/**
 * The actors as nodes and their relations as edges (`kernel.relations()`), for a graph source: a node's kind is the
 * actor's, its data its state (`cash`, `x_<d>`, `weight`, and a company's or an organisation's own); an edge's data its
 * `weight`. The rest of the world is a node only when money moved to or from it.
 */
export function societyGraph(kernel, system) {
    const declared = new Map(system.actors.map(a => [a.id, a]));
    const edges = kernel.relations().map(r => ({ from: r.from, to: r.to, kind: r.kind, data: { weight: r.weight } }));
    const touched = new Set(edges.flatMap(e => [e.from, e.to]));
    const nodes = kernel.actors().filter(a => a.kind !== FOREIGN || touched.has(a.id)).map(a => {
        const d = declared.get(a.id), { id, kind, x, employer, ...rest } = a;
        const data = { ...rest, ...(x ? Object.fromEntries(x.map((v, i) => [`x_${i}`, v])) : {}), ...(employer !== undefined ? { employer } : {}), ...(d?.ref ? { ref: d.ref } : {}), ...(d?.group ? { group: d.group } : {}) };
        return { id, label: d?.label ?? (kind === FOREIGN ? 'the rest of the world' : id), kind, data };
    });
    return { nodes, edges };
}

/** The aggregates that are a step's flow (summed over a run); every other one is a level (read at the run's end). */
export function societyFlows(system) {
    return new Set(['gdp', 'consumption', 'investment', 'exports', 'imports', 'wages', 'dividends', 'tax', 'transfers', 'government', 'issued', 'acts', ...Object.keys(system.sectors).map(s => `output_${s}`)]);
}

/**
 * Two runs' aggregates of one society system, name by name: a flow's total over the run, a level's last value, and
 * whether the two are the same number. `frames` counts the frames whose every field is equal.
 */
export function compareAggregates(system, a, b) {
    const flows = societyFlows(system), at = (fields, name) => fields.indexOf(`sys.${system.id}.${name}`);
    const same = (x, y) => x === y || (Number.isNaN(x) && Number.isNaN(y));
    const one = (run, name) => {
        const k = at(run.fields, name);
        if (k < 0 || !run.frames.length)
            return null;
        return flows.has(name) ? run.frames.reduce((s, f) => s + f[k], 0) : run.frames[run.frames.length - 1][k];
    };
    const rows = societyState(system).map(name => {
        const original = one(a, name), replay = one(b, name);
        return { name, how: flows.has(name) ? 'total' : 'end', original, replay, equal: same(original, replay) };
    });
    let equalFrames = 0;
    const n = Math.min(a.frames.length, b.frames.length);
    const shared = a.fields.filter(f => b.fields.includes(f)).map(f => [a.fields.indexOf(f), b.fields.indexOf(f)]);
    for (let i = 0; i < n; i++)
        if (a.fields.length === b.fields.length && shared.length === a.fields.length && shared.every(([i1, i2]) => same(a.frames[i][i1], b.frames[i][i2])))
            equalFrames++;
    return { rows, frames: { original: a.frames.length, replay: b.frames.length, equal: equalFrames }, reproduced: a.frames.length === b.frames.length && equalFrames === n && rows.every(r => r.equal) };
}
