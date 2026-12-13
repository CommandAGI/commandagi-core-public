/**
 * Systems engineering in code (docs/formats.md § requirements, budgets and interfaces): what a product must do, what it
 * may weigh, draw and cost, and what two of its parts agree on, each a code document, each checked by one function on
 * every surface (`commandagi check`, `commandagi trace`, the host's `/systems/check`, the editors). Pure: no DOM, no
 * network, no files. The caller gives `io`:
 *
 *   read(path)        → text | null           a file, by its path from the root the caller chose
 *   run(path)         → { document?, graph? }  what a code file declares (throws with the run's error)
 *   list(dir)         → [{ name, kind }]       a folder's entries ('file' | 'directory'); absent: no folder is listed
 *   pins(path, ref)   → { ref, pins }          one part of a schematic or board in code as it opens: each pin's
 *                                              number, name, net (null when open), noConnect, pad `at` on the board
 *                                              (throws when the circuit has no such part)
 *   designCheck(path) → report | null          optional: `commandagi check`'s report of a 3D document or a circuit
 *                                              (with its logistics roll-up when it declares a cost check)
 *   bom(path)         → { lines } | null       optional: the 3D kernel's bill of materials of a 3D document
 *
 * Paths are posix, relative to the root, never above it. A ref is a path relative to the file that holds it, with an
 * optional `#fragment` that names one element of the file it points at (a budget, a criterion, a side). Nothing is
 * named by a global id: a requirement is `Cam.req.tsx#mass`, never `mass` alone.
 *
 * Every verdict is pass, fail or unknown; unknown is a result, never a pass. A check that could not read what it needs
 * says why.
 */
import { parseDelimited } from './table.js';
import { kernelFile } from './kernels.js';
import { parseRecords } from './streams.js';
import { mergeStrands, strandOf } from './sync.js';
import { TESTPLAN_RESULTS, serialHistory } from './testplans.js';
import { FLOW, checkFlow, flowEvidence } from './flows.js';

export const REQUIREMENTS = /\.req\.(?:[jt]sx|py|rs)$/i;
export const SYSTEM = /\.system\.(?:[jt]sx|py|rs)$/i;
export const INTERFACE = /\.interface\.(?:[jt]sx|py|rs)$/i;
const STUDY = /\.study\.(?:[jt]sx|py|rs)$/i;
const THREED = /\.3d\.(?:[jt]sx|py|rs)$/i;
const CIRCUIT_DOC = /\.(?:sch|pcb)\.(?:[jt]sx|py|rs)$/i;
const CIRCUIT_CODE = /\.circuit\.(?:[jt]sx?|py|rs)$/i;
const FIRMWARE = /\.(?:h|hpp|hh|c|cc|cpp|ino)$/i;
const DEFINITION = /(?:^|\/)definition\.(?:[jt]sx|py|rs)$/i;
const WORLD = /(?:^|\/)world\.(?:[jt]sx|py|rs)$/i;
const TEST_PLAN = /\.testplan\.(?:[jt]sx|py|rs)$/i;

/** The verification methods (the four of systems engineering: test, analysis, inspection, demonstration). */
export const METHODS = ['test', 'analysis', 'inspection', 'demonstration'];
/** What a method accepts as evidence: a test and a demonstration need a physical run. */
const PHYSICAL = new Set(['test', 'demonstration']);
/**
 * The budget quantities this computes from the design's own records (a BOM's masses, the loads and rails, the logistics
 * roll-up, a link's levels and its free-space path loss). Any other quantity (an exhaust flow, a floor area, a gas flow)
 * is a declared quantity: the sum of its contributions in the budget's unit, which names its family (`m3/h`, `m2`, `slm`).
 */
export const QUANTITIES = ['mass', 'power', 'cost', 'thermal', 'rf-link'];
/** The speed of light, m/s: the free-space path loss is 20 log10(4 pi d f / c). */
const LIGHT = 299792458;
/** The fields of a device definition's channel that an interface's `<channel>` holds it to (streams.js). */
export const CHANNEL_FIELDS = ['format', 'dir', 'medium', 'dialect', 'transport'];
/** A declared quantity's name. */
export const QUANTITY_NAME = /^[a-z][a-z0-9-]*$/;
/** Position tolerance of a mated feature, mm (a pin, a pad, a hole). */
export const POSITION_TOLERANCE = 0.05;

// ── refs and paths ────────────────────────────────────────────────────────────────────────────────────────────────

/** A ref split: { path, fragment }. */
export function splitRef(ref) {
    const s = String(ref ?? '');
    const i = s.indexOf('#');
    return i < 0 ? { path: s, fragment: '' } : { path: s.slice(0, i), fragment: s.slice(i + 1) };
}

/** An absolute address (`docs/addresses.md`): a ref may name a file on another drive. */
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
function driveSegments(from) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(from)?.[1]?.toLowerCase();
    if (scheme === 'cloud')
        return /^cloud:\/\/home\/[^/]+/i.test(from) ? 4 : 3;
    if (scheme === 'local')
        return 4;
    return 3;
}

/** The path a ref names from `from`, or an address. Relative refs cannot climb above their root or drive. */
export function refPath(from, ref) {
    const { path } = splitRef(ref);
    if (!path)
        return from;
    if (ADDRESS.test(path))
        return path;
    if (path.startsWith('/'))
        throw Error(`${path}: a ref here is a path relative to its file, or an address`);
    const segs = from.split('/').slice(0, -1);
    const floor = ADDRESS.test(from) ? driveSegments(from) : 0;
    for (const s of path.split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..') {
            if (segs.length <= floor)
                throw Error(`${path} climbs above ${floor ? `the drive of ${from}` : 'the folder this was asked of'}`);
            segs.pop();
        }
        else
            segs.push(s);
    }
    return segs.join('/');
}

const list = v => v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
const round = (v, d = 4) => Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v;

/** One evaluation's memory: each file is read and run once. */
function memo(io) {
    const reads = new Map(), runs = new Map(), checks = new Map();
    return {
        ...io,
        read: p => (reads.has(p) ? reads : reads.set(p, Promise.resolve().then(() => io.read(p)).catch(() => null))).get(p),
        run: p => (runs.has(p) ? runs : runs.set(p, Promise.resolve().then(() => io.run(p)))).get(p),
        ...(io.designCheck ? { designCheck: p => (checks.has(p) ? checks : checks.set(p, Promise.resolve().then(() => io.designCheck(p)))).get(p) } : {}),
        memo: new Map(),
    };
}

/** The document a code file declares, of format `format`, or throws with why not. */
async function documentOf(io, path, format) {
    const text = await io.read(path);
    if (text === null)
        throw Error(`${path} does not exist`);
    if (!text.trim())
        return null;
    const out = await io.run(path);
    if (out?.document?.format !== format)
        throw Error(`${path} declares ${out?.document?.format ?? 'nothing'}, not ${format}`);
    return out.document.document;
}

// ── units ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Units by dimension → factor to the dimension's base unit. Mars Climate Orbiter's two impulse units are here. */
const UNITS = {
    length: { m: 1, mm: 1e-3, um: 1e-6, 'µm': 1e-6, nm: 1e-9, cm: 1e-2, in: 0.0254, ft: 0.3048 },
    area: { m2: 1, 'm²': 1, cm2: 1e-4, 'cm²': 1e-4, mm2: 1e-6, 'mm²': 1e-6, ft2: 0.09290304, 'ft²': 0.09290304 },
    volume: { m3: 1, 'm³': 1, L: 1e-3, mL: 1e-6, cm3: 1e-6, 'cm³': 1e-6, ft3: 0.028316846592, gal: 0.003785411784 },
    // Volume per time. A gas's sccm and slm are volumes at standard conditions per minute: they convert to each other
    // and to the other volume flows as volumes (the gas's own temperature and pressure are not applied).
    flow: { 'm3/s': 1, 'm³/s': 1, 'm3/h': 1 / 3600, 'm³/h': 1 / 3600, 'm3/min': 1 / 60, 'L/s': 1e-3, 'L/min': 1e-3 / 60, 'L/h': 1e-3 / 3600, cfm: 0.028316846592 / 60, slm: 1e-3 / 60, sccm: 1e-6 / 60 },
    mass: { kg: 1, g: 1e-3, mg: 1e-6, lb: 0.45359237, oz: 0.028349523125 },
    power: { W: 1, mW: 1e-3, uW: 1e-6, 'µW': 1e-6, kW: 1e3 },
    current: { A: 1, mA: 1e-3, uA: 1e-6, 'µA': 1e-6 },
    voltage: { V: 1, mV: 1e-3, kV: 1e3 },
    frequency: { Hz: 1, kHz: 1e3, MHz: 1e6, GHz: 1e9 },
    rate: { Bd: 1, kBd: 1e3, MBd: 1e6, 'bit/s': 1, 'kbit/s': 1e3, 'Mbit/s': 1e6, 'B/s': 8, 'kB/s': 8e3, 'MB/s': 8e6, 'MB/h': 8e6 / 3600, 'GB/h': 8e9 / 3600, 'GB/d': 8e9 / 86400 },
    data: { bit: 1, kbit: 1e3, Mbit: 1e6, Gbit: 1e9, B: 8, kB: 8e3, MB: 8e6, GB: 8e9, TB: 8e12 },
    time: { s: 1, ms: 1e-3, us: 1e-6, min: 60, h: 3600 },
    force: { N: 1, kN: 1e3, lbf: 4.4482216152605 },
    impulse: { 'N·s': 1, 'N*s': 1, 'lbf·s': 4.4482216152605, 'lbf*s': 4.4482216152605 },
    temperature: { K: 1 },
    angle: { rad: 1, deg: Math.PI / 180 },
};
/** [dimension, factor] of a unit, or null. */
export function unitOf(unit) {
    for (const [dim, units] of Object.entries(UNITS))
        if (Object.hasOwn(units, unit))
            return [dim, units[unit]];
    return null;
}
/** `value` in `from` expressed in `to`; throws when they measure different things. */
export function convert(value, from, to) {
    if (from === to)
        return value;
    const a = unitOf(from), b = unitOf(to);
    if (!a)
        throw Error(`${from} is not a unit this knows (${Object.values(UNITS).flatMap(u => Object.keys(u)).join(', ')})`);
    if (!b)
        throw Error(`${to} is not a unit this knows`);
    if (a[0] !== b[0])
        throw Error(`${from} measures ${a[0]} and ${to} measures ${b[0]}: they do not convert`);
    return value * a[1] / b[1];
}

// ── circuits: parts, pins and nets from a circuit's op graph ─────────────────────────────────────────────────────

/**
 * The parts of a circuit graph → Map ref → { ref, placement, noConnect, pins: Map number → { number, name, at, net } }.
 * A pin's net is the label of the `eda.net` node whose pins wire to it.
 */
export function circuitParts(graph) {
    const nodes = graph?.nodes ?? {};
    const parts = new Map(), byNode = new Map();
    for (const [id, n] of Object.entries(nodes)) {
        if (!String(n.type).startsWith('eda.part') || typeof n.inputs?.ref !== 'string')
            continue;
        const pins = new Map();
        for (const p of n.inputs.pins ?? [])
            pins.set(String(p.number), { number: String(p.number), name: p.name ?? null, at: p.pad?.at ?? null, port: p.id, net: null });
        const part = { ref: n.inputs.ref, node: id, placement: n.inputs.placement ?? null, noConnect: (n.inputs.noConnect ?? []).map(String), pins };
        parts.set(part.ref, part);
        byNode.set(id, part);
    }
    for (const n of Object.values(nodes)) {
        if (n.type !== 'eda.net')
            continue;
        for (const v of Object.values(n.inputs ?? {})) {
            const w = v?.wire;
            const part = w && byNode.get(w.node);
            const pin = part && [...part.pins.values()].find(p => p.port === w.port);
            if (pin)
                pin.net = n.label ?? n.id;
        }
    }
    return parts;
}

/**
 * A pad's place on its board: its part's placement (rotation in degrees, counter-clockwise) + the pad's offset. A
 * bottom-side part's pads are already mirrored in the graph (the SDK's `component`), so they are not flipped here.
 */
export function padOnBoard(part, pin) {
    if (!pin.at)
        return null;
    const p = part.placement ?? { x: 0, y: 0, rot: 0 };
    const r = (p.rot ?? 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return [round(p.x + pin.at.x * c - pin.at.y * s, 4), round(p.y + pin.at.x * s + pin.at.y * c, 4)];
}

/** The parts of a circuit file: a `.circuit.ts` runs to its graph; a `.sch.tsx` runs, and each code node's file too. */
async function circuitOf(io, path) {
    const key = `circuit:${path}`;
    if (io.memo.has(key))
        return io.memo.get(key);
    const job = (async () => {
        const out = await io.run(path);
        const parts = circuitParts(out?.graph);
        for (const n of Object.values(out?.graph?.nodes ?? {}))
            if (n.type === 'code' && typeof n.inputs?.source === 'string')
                for (const [ref, p] of await circuitOf(io, refPath(path, n.inputs.source)))
                    parts.set(ref, p);
        return parts;
    })();
    io.memo.set(key, job);
    return job;
}

/**
 * The draw each part of a circuit states (its `draw` field, the KiCad property `Draw`: "120 mA", "1.2 W") → Map ref →
 * text. A `.circuit.ts` and a schematic in code run to their graphs; a schematic's code nodes are followed.
 */
async function drawsOf(io, path) {
    const key = `draws:${path}`;
    if (io.memo.has(key))
        return io.memo.get(key);
    const job = (async () => {
        const out = await io.run(path);
        const draws = new Map(), refs = new Set();
        for (const n of Object.values(out?.graph?.nodes ?? {})) {
            if (typeof n.inputs?.ref !== 'string')
                continue;
            refs.add(n.inputs.ref);
            for (const form of Array.isArray(n.inputs.foreign) ? n.inputs.foreign : []) {
                const [head, name, value] = form?.items ?? [];
                if (form?.kind === 'list' && head?.v === 'property' && name?.v === 'Draw' && typeof value?.v === 'string')
                    draws.set(n.inputs.ref, value.v);
            }
        }
        for (const n of Object.values(out?.graph?.nodes ?? {}))
            if (n.type === 'code' && typeof n.inputs?.source === 'string') {
                const inner = await drawsOf(io, refPath(path, n.inputs.source));
                inner.refs.forEach(r => refs.add(r));
                inner.forEach((v, r) => draws.set(r, v));
            }
        draws.refs = refs;
        return draws;
    })();
    io.memo.set(key, job);
    return job;
}

/**
 * The system's loads with each part's own draw in place: a load that states no current or power and names a circuit
 * part (`part="ee/main.circuit.ts#U1"`) takes the part's `draw` as its steady current or power. → { system, missing }:
 * a load whose part states no draw stays without one, and `missing` says why.
 */
async function withDraws(system, path, io) {
    const missing = [], loads = [];
    for (const l of system.loads ?? []) {
        if (l.current !== undefined || l.power !== undefined || typeof l.part !== 'string' || !l.part.includes('#')) {
            loads.push(l);
            continue;
        }
        const { path: file, fragment: ref } = splitRef(l.part);
        let at, draw, why;
        try {
            at = refPath(path, file);
            const draws = await drawsOf(io, at);
            draw = draws.get(ref);
            if (draw === undefined)
                why = draws.refs.has(ref) ? `${ref} of ${at} states no draw (draw="120 mA")` : `${at} has no part ${ref}`;
        }
        catch (e) {
            why = `${l.part}: ${e.message}`;
        }
        const m = typeof draw === 'string' && /^(\d+(?:\.\d+)?) ?(\S+)$/.exec(draw.trim());
        const u = m && unitOf(m[2]);
        if (draw !== undefined && !(u && (u[0] === 'current' || u[0] === 'power')))
            why = `${ref} of ${at} states the draw ${JSON.stringify(draw)}, which is not a current or a power ("120 mA", "1.2 W")`;
        if (why) {
            missing.push({ part: l.part, reason: `load ${l.id} states neither current nor power, and ${why}` });
            loads.push({ ...l, unread: true });
            continue;
        }
        const value = Number(m[1]) * u[1];
        loads.push({ ...l, [u[0]]: value, drawn: `draw="${draw}" of ${ref} in ${at}` });
    }
    return { system: { ...system, loads }, missing };
}

// ── firmware: a C header's defines, as its preprocessor sees them ─────────────────────────────────────────────────

/**
 * The macros a C or C++ file defines when built with `defines` (an object of name → value), and the conditional
 * structure honoured: #define, #undef, #if/#ifdef/#ifndef/#elif/#else/#endif with defined(), integers, !, &&, ||,
 * comparisons and parentheses. An #include is followed before (`withIncludes`), not here. → { macros: Map name → text,
 * errors: [line text] }.
 */
export function preprocess(text, defines = {}) {
    const macros = new Map(Object.entries(defines).map(([k, v]) => [k, String(v)]));
    const errors = [];
    const stack = [];   // { active, taken } per #if level
    const live = () => stack.every(s => s.active);
    const lines = String(text).replace(/\\\r?\n/g, ' ').split(/\r?\n/);
    for (const raw of lines) {
        const line = raw.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
        const m = /^#\s*(\w+)\s*(.*)$/.exec(line);
        if (!m)
            continue;
        const [, dir, rest] = m;
        if (dir === 'if' || dir === 'ifdef' || dir === 'ifndef') {
            const on = live() && (dir === 'ifdef' ? macros.has(rest.trim()) : dir === 'ifndef' ? !macros.has(rest.trim()) : !!evaluate(rest, macros));
            stack.push({ active: on, taken: on, parent: live() });
        }
        else if (dir === 'elif') {
            const top = stack.at(-1);
            if (!top)
                continue;
            const parentLive = stack.slice(0, -1).every(s => s.active);
            top.active = parentLive && !top.taken && !!evaluate(rest, macros);
            top.taken ||= top.active;
        }
        else if (dir === 'else') {
            const top = stack.at(-1);
            if (!top)
                continue;
            const parentLive = stack.slice(0, -1).every(s => s.active);
            top.active = parentLive && !top.taken;
            top.taken = true;
        }
        else if (dir === 'endif')
            stack.pop();
        else if (!live())
            continue;
        else if (dir === 'define') {
            const d = /^(\w+)(\([^)]*\))?\s*(.*)$/.exec(rest);
            if (d && !d[2])
                macros.set(d[1], d[3].trim());
        }
        else if (dir === 'undef')
            macros.delete(rest.trim());
        else if (dir === 'error')
            errors.push(rest.trim());
    }
    return { macros, errors };
}

/** A macro's value as a number (following other macros), or null. */
export function macroNumber(macros, name, seen = new Set()) {
    if (!macros.has(name) || seen.has(name))
        return null;
    seen.add(name);
    const v = macros.get(name).replace(/[uUlL]+$/, '').trim().replace(/^\((.*)\)$/, '$1').trim();
    if (/^-?\s*(0x[0-9a-f]+|\d+(\.\d+)?)$/i.test(v))
        return Number(v.replace(/\s+/g, ''));
    if (/^\w+$/.test(v))
        return macroNumber(macros, v, seen);
    return null;
}

/**
 * A macro's value as a text: a `#define`'s string literal without its quotes (`"8N1"` → `8N1`), else the text it was
 * written as. Null when the file does not define the name. What compares a channel's `format`, `dialect` or `transport`
 * with the interface's parameter: those are texts, not numbers.
 */
export function macroText(macros, name) {
    if (!macros.has(name))
        return null;
    const v = macros.get(name).trim();
    const literal = /^"((?:[^"\\\n]|\\.)*)"$/.exec(v);
    return literal ? literal[1].replace(/\\(["\\])/g, '$1') : v;
}

/** A #if expression's value: integers, defined(X), macros (undefined ones are 0), ! && || == != < <= > >= and ( ). */
function evaluate(expr, macros) {
    const tokens = String(expr).replace(/defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)/g, (_, a, b) => (macros.has(a ?? b) ? ' 1 ' : ' 0 ')).match(/0x[0-9a-f]+|\d+|\w+|&&|\|\||==|!=|<=|>=|[!<>()]/gi) ?? [];
    let i = 0;
    const atom = () => {
        const t = tokens[i++];
        if (t === '(') {
            const v = or();
            i++;
            return v;
        }
        if (t === '!')
            return atom() ? 0 : 1;
        if (/^(0x[0-9a-f]+|\d+)$/i.test(t))
            return Number(t);
        const n = macroNumber(macros, t);
        return n ?? 0;
    };
    const cmp = () => {
        let v = atom();
        while (['==', '!=', '<', '<=', '>', '>='].includes(tokens[i])) {
            const op = tokens[i++], w = atom();
            v = Number(op === '==' ? v === w : op === '!=' ? v !== w : op === '<' ? v < w : op === '<=' ? v <= w : op === '>' ? v > w : v >= w);
        }
        return v;
    };
    const and = () => { let v = cmp(); while (tokens[i] === '&&') { i++; const w = cmp(); v = v && w ? 1 : 0; } return v; };
    const or = () => { let v = and(); while (tokens[i] === '||') { i++; const w = and(); v = v || w ? 1 : 0; } return v; };
    return or();
}

const INCLUDE = /^\s*#\s*include\s*"([^"]+)"/;

/**
 * A source's text with each `#include "file"` replaced by that file's text, read by its path from the including file
 * (as a compiler looks first beside it), and so on down. Each file is read once, as an include guard or `#pragma once`
 * leaves it. `<file>` (a system or toolchain header) is not followed; a quoted file that is not under the root, or is not
 * there, is listed in `missing` (a build may find it on an include path this check does not know).
 * → { text, files (every file read, the first first), missing }.
 */
export async function withIncludes(io, at, text, seen = new Set([at]), missing = []) {
    const out = [];
    for (const line of String(text).split(/\r?\n/)) {
        const m = INCLUDE.exec(line);
        if (!m) {
            out.push(line);
            continue;
        }
        let f;
        try {
            f = refPath(at, m[1]);
        }
        catch {
            missing.push(m[1]);
            out.push('');
            continue;
        }
        if (seen.has(f)) {
            out.push('');
            continue;
        }
        seen.add(f);
        const t = await io.read(f);
        if (t === null) {
            missing.push(f);
            out.push('');
            continue;
        }
        out.push((await withIncludes(io, f, t, seen, missing)).text);
    }
    return { text: out.join('\n'), files: [...seen], missing };
}

/**
 * The constants of the C enums of a source text: `enum { A = 1, B, C = 0x10 }` → A 1, B 2, C 16 (a value that is
 * not an integer or an earlier constant ends what is known of that enum).
 */
export function enumConstants(text) {
    const out = new Map();
    const body = String(text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const m of body.matchAll(/\benum\b[^{;]*\{([^}]*)\}/g)) {
        let next = 0;
        for (const item of m[1].split(',')) {
            const e = /^\s*(\w+)\s*(?:=\s*(.+?))?\s*$/.exec(item);
            if (!e)
                continue;
            if (e[2] !== undefined) {
                const v = e[2].trim();
                const n = /^-?(0x[0-9a-f]+|\d+)[uUlL]*$/i.test(v) ? Number(v.replace(/[uUlL]+$/, '')) : out.get(v);
                if (n === undefined || !Number.isFinite(n))
                    break;
                next = n;
            }
            out.set(e[1], next);
            next += 1;
        }
    }
    return out;
}

/** The C string literals of a source text (escapes undone for \" and \\). */
export function stringLiterals(text) {
    const out = [];
    for (const m of String(text).matchAll(/"((?:[^"\\\n]|\\.)*)"/g))
        out.push(m[1].replace(/\\(["\\])/g, '$1'));
    return out;
}

// ── interfaces ───────────────────────────────────────────────────────────────────────────────────────────────────

const near = (a, b, tol = POSITION_TOLERANCE) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
const fmt = p => `(${p.map(v => round(v, 3)).join(', ')})`;
const verdict = findings => findings.some(f => f.severity === 'error') ? 'fail' : findings.some(f => f.severity === 'unknown') ? 'unknown' : 'pass';

/**
 * Where the interface's frame puts a point on a side: the point mirrored across the y axis when the side is the one
 * seen from the mating part (`face: "back"`), turned by `rotation` degrees counter-clockwise, then moved to `origin`.
 * A 3D side's z is not compared: a hole lies on the face the frame is on, and `origin`'s z only says which.
 */
export function sidePoint(at, side) {
    const x = side.face === 'back' ? -at[0] : at[0], y = at[1];
    const deg = (side.rotation ?? 0) * Math.PI / 180, c = Math.cos(deg), s = Math.sin(deg);
    const origin = side.origin ?? [];
    return [round(x * c - y * s + (origin[0] ?? 0), 4), round(x * s + y * c + (origin[1] ?? 0), 4)];
}

/** The kind of a side by its file, or its own `kind`. */
export function sideKind(side) {
    if (side.kind)
        return side.kind;
    const p = splitRef(side.ref).path;
    return CIRCUIT_CODE.test(p) || CIRCUIT_DOC.test(p) ? 'circuit' : THREED.test(p) ? '3d' : FIRMWARE.test(p) ? 'firmware' : DEFINITION.test(p) ? 'definition' : WORLD.test(p) ? 'unit' : 'unknown';
}

/**
 * One part of a circuit file, with each pin's net and pad, or `{ missing }` saying what the file has instead. A
 * schematic or a board in code (`.sch.*`, `.pcb.*`) is read as every other command reads it (`io.pins`: its library
 * symbols, its sheet's wires and labels, its board joined; a pin left open is on no net); a `.circuit.ts` runs to its
 * graph.
 */
async function partOf(io, path, name) {
    if (!CIRCUIT_DOC.test(path)) {
        const parts = await circuitOf(io, path);
        return parts.get(name) ?? { missing: `${path} has no part ${name} (it has ${[...parts.keys()].slice(0, 12).join(', ')})` };
    }
    let map;
    try {
        map = await io.pins(path, name);
    }
    catch (e) {
        return { missing: `${path}: ${e.message}` };
    }
    // The pads are where the board puts them, so the part's own place is the board's origin.
    const pins = new Map(map.pins.map(p => [p.number, { number: p.number, name: p.name, at: p.at ? { x: p.at[0], y: p.at[1] } : null, net: p.net }]));
    return { ref: map.ref, placement: null, noConnect: map.pins.filter(p => p.noConnect).map(p => p.number), pins };
}

/** One circuit side against the interface's pins: nets, and where the pins are when the interface says. */
async function circuitSide(io, at, iface, side) {
    const findings = [];
    const names = side.parts ?? (side.part ? [side.part] : []);
    if (!names.length)
        return [{ rule: 'no-part', severity: 'error', message: `side ${side.id} names no part (part or parts)` }];
    const chosen = [];
    for (const name of names) {
        const p = await partOf(io, at, name);
        if (p.missing) {
            findings.push({ rule: 'no-part', severity: 'error', message: p.missing });
            continue;
        }
        chosen.push(p);
    }
    if (findings.length)
        return findings;
    // The interface's pin n is the n-th pin of the parts in turn, each part's pins by number; or, where the part numbers
    // its pins another way (a module numbered as its datasheet numbers it), the pin `pins` maps it to.
    const pins = chosen.flatMap(p => [...p.pins.values()].sort((a, b) => Number(a.number) - Number(b.number) || a.number.localeCompare(b.number)).map(pin => ({ part: p, pin })));
    const map = side.pins ?? null;
    if (map && chosen.length !== 1)
        return [{ rule: 'pin-map', severity: 'error', message: `side ${side.id}: pins maps the interface's pins to the pins of one part; it names ${names.length}` }];
    for (const key of Object.keys(map ?? {}))
        if (!(iface.pins ?? []).some(p => String(p.number) === key))
            findings.push({ rule: 'no-such-pin', severity: 'error', message: `side ${side.id}: pins maps the interface's pin ${key}, which the interface does not have (its pins: ${(iface.pins ?? []).map(p => p.number).join(', ') || 'none'})` });
    const pinOf = n => {
        if (!map)
            return pins[n - 1];
        const pin = map[n] === undefined ? undefined : chosen[0].pins.get(String(map[n]));
        return pin && { part: chosen[0], pin };
    };
    for (const want of iface.pins ?? []) {
        const n = Number(want.number);
        const got = pinOf(n);
        const where = got ? `${got.part.ref} pin ${got.pin.number}` : `pin ${want.number}`;
        if (!got) {
            findings.push({ rule: 'pin-missing', severity: 'error', pin: want.number, message: map ? `interface pin ${want.number} (${want.signal}): the side's pins map it to ${map[n] === undefined ? 'no pin' : `${chosen[0].ref} pin ${map[n]}, which the part does not have`}` : `interface pin ${want.number} (${want.signal}): ${names.join(' + ')} has only ${pins.length} pins` });
            continue;
        }
        if (!got.pin.net) {
            const onPurpose = got.part.noConnect.includes(got.pin.number);
            if (want.required || !onPurpose)
                findings.push({ rule: want.required ? 'required-open' : 'open', severity: 'error', pin: want.number, message: `${where} is not connected; the interface's pin ${want.number} carries ${want.signal}${want.required ? ' and is required' : ''}${onPurpose ? '' : ' (and the part does not say it is left open on purpose: noConnect)'}` });
            else
                findings.push({ rule: 'open-on-purpose', severity: 'info', pin: want.number, message: `${where} is left open on purpose (noConnect); the interface's ${want.signal} is not used on this side` });
        }
        else if (want.signal !== undefined && got.pin.net !== want.signal)
            findings.push({ rule: 'wrong-net', severity: 'error', pin: want.number, message: `${where} is on net ${got.pin.net}; the interface's pin ${want.number} is ${want.signal}`, data: { net: got.pin.net, signal: want.signal } });
        if (Array.isArray(want.at)) {
            const pad = padOnBoard(got.part, got.pin);
            const expected = sidePoint(want.at, side);
            if (!pad)
                findings.push({ rule: 'pin-position', severity: 'unknown', pin: want.number, message: `${where} has no pad position to compare` });
            else if (!near(pad, expected))
                findings.push({ rule: 'pin-position', severity: 'error', pin: want.number, message: `${where} is at ${fmt(pad)} mm; the interface puts pin ${want.number} at ${fmt(expected)} mm on this side`, data: { at: pad, expected } });
        }
    }
    // A pin beyond the interface's that carries a net is something the interface does not say.
    const mapped = map ? new Set(Object.values(map).map(String)) : null;
    for (const extra of map ? pins.filter(x => !mapped.has(x.pin.number)) : pins.slice((iface.pins ?? []).length))
        if (extra.pin.net)
            findings.push({ rule: 'undeclared-pin', severity: 'warning', message: `${extra.part.ref} pin ${extra.pin.number} is on net ${extra.pin.net}, and the interface has no such pin` });
    return findings;
}

/** One 3D side against the interface's holes: each hole of the pattern is a hole feature of the document. */
async function threeDSide(io, at, iface, side) {
    const out = await io.run(at);
    const nodes = Object.values(out?.graph?.nodes ?? {});
    const holes = nodes.filter(n => n.type === 'hole').flatMap(n => (n.inputs?.positions ?? []).map(p => ({ id: n.id, at: p, diameter: n.inputs?.diameter ?? null })));
    const findings = [];
    if (!(iface.holes ?? []).length)
        findings.push({ rule: 'no-holes', severity: 'unknown', message: `the interface declares no mating holes for a 3D side to match` });
    for (const want of iface.holes ?? []) {
        const expected = sidePoint(want.at, side);
        const got = holes.find(h => near([h.at[0], h.at[1]], expected));
        if (!got) {
            const nearest = holes.map(h => ({ h, d: Math.hypot(h.at[0] - expected[0], h.at[1] - expected[1]) })).sort((a, b) => a.d - b.d)[0];
            findings.push({ rule: 'hole-missing', severity: 'error', hole: want.id, message: `no hole of ${at} is at ${fmt(expected)} mm for the interface's hole ${want.id}${nearest ? ` (the nearest, ${nearest.h.id}, is at ${fmt(nearest.h.at.slice(0, 2))}, ${round(nearest.d, 3)} mm away)` : ''}`, data: { expected } });
            continue;
        }
        if (want.diameter !== undefined && got.diameter !== null && Math.abs(got.diameter - want.diameter) > POSITION_TOLERANCE)
            findings.push({ rule: 'hole-diameter', severity: 'error', hole: want.id, message: `${got.id} at ${fmt(expected)} is Ø${got.diameter} mm; the interface's hole ${want.id} is Ø${want.diameter} mm`, data: { diameter: got.diameter, expected: want.diameter } });
    }
    return findings;
}

/** One firmware side: its defines (pins by GPIO, parameters with their units) and the messages it sends. */
async function firmwareSide(io, at, iface, side) {
    const findings = [];
    const own = await io.read(at);
    if (own === null)
        return [{ rule: 'unreadable', severity: 'unknown', message: `${at} could not be read` }];
    // What the build sees: the file with the headers it includes, as the preprocessor reads them.
    const { text, missing } = await withIncludes(io, at, own);
    for (const m of missing)
        findings.push({ rule: 'include-not-followed', severity: 'info', message: `${at} includes ${m}, which is not a file under the folder: what it defines is not read here` });
    const { macros, errors } = preprocess(text, side.defines ?? {});
    const enums = enumConstants(text);
    for (const e of errors)
        findings.push({ rule: 'build-error', severity: 'error', message: `${at} stops the build with these defines: #error ${e}` });
    const pinByNumber = new Map((iface.pins ?? []).map(p => [String(p.number), p]));
    for (const [name, number] of Object.entries(side.pins ?? {})) {
        const pin = pinByNumber.get(String(number));
        if (!pin) {
            findings.push({ rule: 'no-such-pin', severity: 'error', message: `${name} names interface pin ${number}, which the interface does not have` });
            continue;
        }
        const v = macroNumber(macros, name);
        if (v === null)
            findings.push({ rule: 'define-missing', severity: 'error', pin: pin.number, message: `${at} does not define ${name} with these defines (${Object.keys(side.defines ?? {}).join(', ') || 'none'}); the interface's pin ${pin.number} is ${pin.signal}` });
        else if (pin.gpio === undefined)
            findings.push({ rule: 'no-gpio', severity: 'unknown', pin: pin.number, message: `the interface's pin ${pin.number} states no gpio to compare ${name} = ${v} with` });
        else if (v !== pin.gpio)
            findings.push({ rule: 'define-value', severity: 'error', pin: pin.number, message: `${name} is ${v} in ${at}; the interface's pin ${pin.number} (${pin.signal}) is GPIO ${pin.gpio}`, data: { value: v, expected: pin.gpio } });
    }
    const params = new Map((iface.params ?? []).map(p => [p.id, p]));
    for (const [name, bind] of Object.entries(side.params ?? {})) {
        const { param: id, unit } = typeof bind === 'string' ? { param: bind, unit: undefined } : bind;
        const p = params.get(id);
        if (!p) {
            findings.push({ rule: 'no-such-param', severity: 'error', message: `${name} names the interface's parameter ${id}, which it does not have` });
            continue;
        }
        // A parameter stated as a text (a channel's format, dialect or transport) is the macro's text, no unit between.
        const text = typeof p.value === 'string';
        if (text && unit !== undefined) {
            findings.push({ rule: 'param-unit', severity: 'error', message: `${name}: the interface's ${id} is a text (${JSON.stringify(p.value)}); it has no unit to state ${unit} in` });
            continue;
        }
        const v = text ? macroText(macros, name) : macroNumber(macros, name);
        if (v === null) {
            findings.push({ rule: 'define-missing', severity: 'error', message: `${at} does not define ${name} (the interface's ${id}: ${p.value}${p.unit ? ` ${p.unit}` : ''})` });
            continue;
        }
        if (text) {
            if (v !== p.value)
                findings.push({ rule: 'param-value', severity: 'error', message: `${name} is ${JSON.stringify(v)} in ${at}; the interface's ${id} is ${JSON.stringify(p.value)}`, data: { value: v, expected: p.value } });
            continue;
        }
        try {
            const inInterface = convert(v, unit ?? p.unit, p.unit ?? unit);
            if (Math.abs(inInterface - p.value) > Math.abs(p.value) * 1e-9)
                findings.push({ rule: 'param-value', severity: 'error', message: `${name} is ${v}${unit ? ` ${unit}` : ''} in ${at}: ${round(inInterface, 6)} ${p.unit ?? ''}; the interface's ${id} is ${p.value} ${p.unit ?? ''}`, data: { value: inInterface, expected: p.value, unit: p.unit } });
        }
        catch (e) {
            findings.push({ rule: 'param-unit', severity: 'error', message: `${name}: ${e.message} (the interface's ${id} is in ${p.unit})` });
        }
    }
    // The messages the firmware sends: each text is a string literal of the side's files.
    const files = [at, ...list(side.files).map(f => refPath(at, f))];
    const literals = [];
    for (const f of files) {
        const t = f === at ? text : await io.read(f);
        if (t === null)
            findings.push({ rule: 'unreadable', severity: 'unknown', message: `${f} could not be read` });
        else
            literals.push(...stringLiterals(t));
    }
    for (const msg of iface.messages ?? []) {
        if (msg.text !== undefined && !literals.some(l => l === msg.text || l.startsWith(msg.text)))
            findings.push({ rule: 'message-missing', severity: 'error', message: msg.id ? `the interface's message ${msg.id} ("${msg.text}") is not a string the firmware sends (${files.join(', ')})` : `"${msg.text}" is not a string the firmware sends`, data: { message: msg.id, text: msg.text } });
        if (msg.code !== undefined && msg.define) {
            // A code is a #define's or an enum constant's.
            const v = macroNumber(macros, msg.define) ?? enums.get(msg.define) ?? null;
            if (v !== msg.code)
                findings.push({ rule: 'message-code', severity: 'error', message: `${msg.define} is ${v ?? 'not defined'} in ${at}; the interface's message ${msg.id} has code ${msg.code}` });
        }
    }
    return findings;
}

/** The unit a channel's field is in, when the side does not say (a definition writes `baud={115200}`). */
const CHANNEL_FIELD_UNITS = { baud: 'Bd' };

/**
 * One device-definition side: a channel of the definition (`channel`) that is the interface's `<channel>` (each field
 * it states: format, dir, medium, dialect, transport) and whose other fields agree with the interface's parameters
 * (`params`: a field of the channel → a parameter, with the field's unit when it is not the interface's).
 * A board's UART and the device it talks to name one interface, so a baud changed on one side is named here. `placed`:
 * a world's unit of that definition, whose own channel fields override the definition's (`<unit channels>`), as the
 * channel opens for that unit (streams.js channelsOf).
 */
async function definitionSide(io, at, iface, side, placed = null) {
    if (!side.channel)
        return [{ rule: 'no-channel', severity: 'error', message: `side ${side.id} names no channel of ${at} (channel)` }];
    const out = await io.run(at);
    if (out?.document?.format !== 'device')
        return [{ rule: 'kind', severity: 'error', message: `${at} declares ${out?.document?.format ?? 'nothing'}, not a device definition` }];
    const channels = out.document.document?.channels ?? [];
    const declared = channels.find(c => c.id === side.channel);
    if (!declared)
        return [{ rule: 'channel-missing', severity: 'error', message: `${at} has no channel ${side.channel} (it has ${channels.map(c => c.id).join(', ') || 'none'})` }];
    const own = (placed?.channels ?? []).find(c => c.id === side.channel);
    const ch = own ? { ...declared, ...own, id: declared.id } : declared;
    // Where the field was read: the unit's own override, else its definition.
    const from = field => own && own[field] !== undefined ? `unit ${placed.uid}` : at;
    const findings = [];
    // The channel the interface states: each field it names is the channel's, as text; a field the channel leaves
    // out is unknown, never a pass.
    for (const field of CHANNEL_FIELDS) {
        const want = iface.channel?.[field];
        if (want === undefined)
            continue;
        const v = ch[field];
        if (v === undefined)
            findings.push({ rule: 'channel-field-missing', severity: 'unknown', message: `channel ${ch.id} of ${at} states no ${field}; the interface's channel says ${JSON.stringify(want)}` });
        else if (v !== want)
            findings.push({ rule: 'channel-field', severity: 'error', message: `channel ${ch.id}'s ${field} is ${JSON.stringify(v)} in ${from(field)}; the interface's channel says ${JSON.stringify(want)}`, data: { field, value: v, expected: want } });
    }
    const params = new Map((iface.params ?? []).map(p => [p.id, p]));
    for (const [field, bind] of Object.entries(side.params ?? {})) {
        const { param: id, unit = CHANNEL_FIELD_UNITS[field] } = typeof bind === 'string' ? { param: bind } : bind;
        // One way to say a channel: its format, dir, medium, dialect and transport are the interface's <channel>.
        if (CHANNEL_FIELDS.includes(field)) {
            const p = params.get(id);
            findings.push({ rule: 'channel-field-param', severity: 'error', message: `side ${side.id}'s params maps the channel's ${field}: say it with the interface's <channel ${field}=${JSON.stringify(p?.value ?? '…')}>` });
            continue;
        }
        const p = params.get(id);
        if (!p) {
            findings.push({ rule: 'no-such-param', severity: 'error', message: `${field} names the interface's parameter ${id}, which it does not have` });
            continue;
        }
        const v = ch[field];
        // A parameter stated as a text (a channel's format, dialect or transport): the field is that text, and no unit
        // converts. A number compares in the interface's unit, as it always has.
        if (typeof p.value === 'string') {
            if (unit !== undefined) {
                findings.push({ rule: 'param-unit', severity: 'error', message: `channel ${ch.id}'s ${field}: the interface's ${id} is a text (${JSON.stringify(p.value)}); it has no unit to state ${unit} in` });
                continue;
            }
            if (typeof v !== 'string')
                findings.push({ rule: 'field-missing', severity: 'error', message: `channel ${ch.id} of ${from(field)} states no ${field}${v === undefined ? '' : ` as a text (it is ${JSON.stringify(v)})`}; the interface's ${id} is ${JSON.stringify(p.value)}` });
            else if (v !== p.value)
                findings.push({ rule: 'param-value', severity: 'error', message: `channel ${ch.id}'s ${field} is ${JSON.stringify(v)} in ${from(field)}; the interface's ${id} is ${JSON.stringify(p.value)}`, data: { value: v, expected: p.value } });
            continue;
        }
        if (typeof v !== 'number') {
            findings.push({ rule: 'field-missing', severity: 'error', message: `channel ${ch.id} of ${from(field)} states no ${field}${v === undefined ? '' : ` as a number (it is ${JSON.stringify(v)})`}; the interface's ${id} is ${p.value} ${p.unit ?? ''}` });
            continue;
        }
        try {
            const inInterface = convert(v, unit ?? p.unit, p.unit ?? unit);
            if (Math.abs(inInterface - p.value) > Math.abs(p.value) * 1e-9)
                findings.push({ rule: 'param-value', severity: 'error', message: `channel ${ch.id}'s ${field} is ${v}${unit ? ` ${unit}` : ''} in ${from(field)}: ${round(inInterface, 6)} ${p.unit ?? ''}; the interface's ${id} is ${p.value} ${p.unit ?? ''}`, data: { value: inInterface, expected: p.value, unit: p.unit } });
        }
        catch (e) {
            findings.push({ rule: 'param-unit', severity: 'error', message: `channel ${ch.id}'s ${field}: ${e.message} (the interface's ${id} is in ${p.unit})` });
        }
    }
    if (!Object.keys(side.params ?? {}).length && !iface.channel)
        findings.push({ rule: 'no-params', severity: 'unknown', message: `side ${side.id} maps no field of channel ${ch.id} to a parameter (params) and the interface states no <channel>, so nothing of the channel is compared` });
    return findings;
}

/**
 * One unit of a world as a side (`worlds/bench/world.tsx#rover-1`): its definition's channel with the unit's own
 * overrides, as the host opens it for that unit. A unit is a real thing, so its own baud is the one that must agree.
 */
async function unitSide(io, at, iface, side) {
    const uid = splitRef(side.ref).fragment;
    if (!uid)
        return [{ rule: 'no-unit', severity: 'error', message: `side ${side.id} names the world ${at} and none of its units (${side.ref}#<uid>)` }];
    const out = await io.run(at);
    if (out?.document?.format !== 'world')
        return [{ rule: 'kind', severity: 'error', message: `${at} declares ${out?.document?.format ?? 'nothing'}, not a world` }];
    const units = out.document.document?.units ?? [];
    const unit = units.find(u => u.uid === uid);
    if (!unit)
        return [{ rule: 'unit-missing', severity: 'error', message: `${at} has no unit ${uid} (it has ${units.map(u => u.uid).join(', ') || 'none'})` }];
    if (!unit.device)
        return [{ rule: 'no-device', severity: 'error', message: `unit ${uid} of ${at} names no device definition` }];
    const def = refPath(at, unit.device);
    if ((await io.read(def)) === null)
        return [{ rule: 'unreadable', severity: 'unknown', message: `${def}, unit ${uid}'s definition, does not exist or could not be read${ADDRESS.test(def) ? ' (an address: a host reads the drives it has)' : ''}` }];
    return definitionSide(io, def, iface, side, unit);
}

/** Check one interface document (`path`, relative to the root): each side against it. → { status, sides } */
export async function checkInterface(path, io, { only } = {}) {
    io = io.memo ? io : memo(io);
    const iface = await documentOf(io, path, 'interface');
    if (!iface)
        return { file: path, kind: 'interface', status: 'unknown', reason: `${path} declares nothing yet`, sides: [] };
    const sides = [];
    for (const side of iface.sides ?? []) {
        if (only && side.id !== only)
            continue;
        const kind = sideKind(side);
        let at = null, findings;
        try {
            at = refPath(path, side.ref);
            if ((await io.read(at)) === null)
                findings = [{ rule: 'unreadable', severity: 'unknown', message: `${at} does not exist or could not be read` }];
            else if (kind === 'circuit')
                findings = await circuitSide(io, at, iface, side);
            else if (kind === '3d')
                findings = await threeDSide(io, at, iface, side);
            else if (kind === 'firmware')
                findings = await firmwareSide(io, at, iface, side);
            else if (kind === 'definition')
                findings = await definitionSide(io, at, iface, side);
            else if (kind === 'unit')
                findings = await unitSide(io, at, iface, side);
            else
                findings = [{ rule: 'kind', severity: 'unknown', message: `${side.ref} is not a circuit, a 3D document, a firmware source, a device definition or a world's unit; say its kind` }];
        }
        catch (e) {
            findings = [{ rule: 'error', severity: 'unknown', message: e.message }];
        }
        sides.push({ id: side.id, ref: side.ref, path: at, kind, status: verdict(findings), findings });
    }
    if (only && !sides.length)
        return { file: path, kind: 'interface', status: 'unknown', reason: `${path} has no side ${only}`, sides };
    const status = !sides.length ? 'unknown' : sides.some(s => s.status === 'fail') ? 'fail' : sides.some(s => s.status === 'unknown') ? 'unknown' : 'pass';
    return { file: path, kind: 'interface', name: iface.name ?? null, status, ...(sides.length ? {} : { reason: 'the interface names no side' }), sides };
}

// ── budgets ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ESTIMATE = /\bestimate/i;

/**
 * The lines of a BOM CSV: [{ name, qty, mass_g?, source }] and its columns. A mass budget reads them. Its price
 * columns are not read: a cost budget reads its design's logistics roll-up (docs/formats.md § logistics), the one
 * source of cost.
 */
export function bomLines(text) {
    const { rows } = parseDelimited(String(text));
    const head = (rows.shift() ?? []).map(h => h.trim());
    const col = name => head.indexOf(name);
    const name = ['part', 'ref', 'item', 'description'].map(col).find(i => i >= 0);
    const lines = [];
    for (const r of rows) {
        if (!r.some(c => c.trim()))
            continue;
        const cell = i => i >= 0 ? (r[i] ?? '').trim() : '';
        const qty = Number(cell(col('qty')) || 1);
        const line = { name: [cell(col('ref')), cell(name)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' ') || `row ${lines.length + 2}`, qty, source: cell(col('source')) || null };
        if (col('mass_g') >= 0)
            line.mass_g = cell(col('mass_g')) === '' ? null : Number(cell(col('mass_g')));
        lines.push(line);
    }
    return { lines, columns: head };
}

/**
 * The power one rail draws in a mode, W, with what makes it up (each load, and each converter's input share). `peak`:
 * each load at its peak (`peakPower`, or `peakCurrent` at its voltage), or at its steady draw when it states no peak.
 */
function railPower(system, rail, mode, seen = new Set(), peak = false) {
    if (seen.has(rail))
        throw Error(`the converters form a loop through ${rail}`);
    seen = new Set([...seen, rail]);
    const r = (system.rails ?? []).find(x => x.id === rail);
    const parts = [], missing = [];
    for (const l of system.loads ?? []) {
        if (l.rail !== rail || l.mode !== mode || l.unread)
            continue;
        let w;
        const power = peak ? l.peakPower ?? (l.peakCurrent === undefined ? l.power : undefined) : l.power;
        const current = peak ? l.peakCurrent ?? l.current : l.current;
        if (power !== undefined)
            w = power;
        else if (current !== undefined) {
            const v = l.voltage ?? r?.voltage;
            if (v === undefined) {
                missing.push({ part: l.part, reason: `load ${l.id} gives a current, and neither it nor rail ${rail} states a voltage` });
                continue;
            }
            w = current * v;
        }
        else {
            missing.push({ part: l.part, reason: `load ${l.id} states neither current nor power` });
            continue;
        }
        // A steady draw is the average over the time the load is on (`duty`); its peak is its worst moment, duty or not.
        const duty = !peak && l.duty !== undefined ? l.duty : undefined;
        if (duty !== undefined)
            w *= duty;
        // An inrush current is a transient at switch-on: at a peak it is the load's worst moment when it is more than the peak.
        if (peak && l.inrushCurrent !== undefined) {
            const v = l.voltage ?? r?.voltage;
            if (v === undefined)
                missing.push({ part: l.part, reason: `load ${l.id} states an inrush current, and neither it nor rail ${rail} states a voltage` });
            else
                w = Math.max(w, l.inrushCurrent * v);
        }
        parts.push({ part: l.part, load: l.id, value: w, source: l.source ?? null, ...(l.drawn ? { drawn: l.drawn } : {}), ...(duty !== undefined ? { duty } : {}), ...(peak && (l.peakPower ?? l.peakCurrent) === undefined ? { steady: true } : {}) });
    }
    let losses = [];
    for (const c of system.converters ?? []) {
        if (c.input !== rail)
            continue;
        const out = railPower(system, c.output, mode, seen, peak);
        missing.push(...out.missing);
        if (!(c.efficiency > 0 && c.efficiency <= 1)) {
            missing.push({ part: c.id, reason: `converter ${c.id}'s efficiency is not a number in (0, 1]` });
            continue;
        }
        // What the converter's output draws is drawn from its input divided by the efficiency, part by part.
        for (const p of out.parts)
            parts.push({ ...p, value: p.value / c.efficiency, via: [c.id, ...(p.via ?? [])], seen: p.seen ?? p.value });
        losses.push({ converter: c.id, value: out.total * (1 / c.efficiency - 1), source: c.source ?? null }, ...out.losses);
    }
    return { total: parts.reduce((s, p) => s + p.value, 0), parts, missing, losses };
}

/**
 * What a system's loads, converters and contributions name that it does not have (a rail, a mode), each
 * `{ part, reason }`: a load on a misspelled rail is in no budget, so a budget it would be in is not judged as passing.
 * `quantity`: the contributions of that quantity (all, when absent); `power`: the loads and converters too.
 */
function strayNames(system, { quantity, power = false } = {}) {
    const rails = new Set((system.rails ?? []).map(r => r.id)), modes = new Set((system.modes ?? []).map(m => m.id));
    const out = [];
    const rail = (part, what, id) => { if (id !== undefined && !rails.has(id)) out.push({ part, reason: `${what} names the rail ${id}, which the system does not have (its rails: ${[...rails].join(', ') || 'none'})` }); };
    const mode = (part, what, id) => { if (id !== undefined && !modes.has(id)) out.push({ part, reason: `${what} names the mode ${id}, which the system does not have (its modes: ${[...modes].join(', ') || 'none'})` }); };
    if (power) {
        for (const l of system.loads ?? []) {
            rail(l.part ?? l.id, `load ${l.id}`, l.rail);
            mode(l.part ?? l.id, `load ${l.id}`, l.mode);
        }
        for (const c of system.converters ?? []) {
            rail(c.id, `converter ${c.id}'s input`, c.input);
            rail(c.id, `converter ${c.id}'s output`, c.output);
        }
    }
    for (const c of (system.contributions ?? []).filter(c => quantity === undefined || c.quantity === quantity)) {
        rail(c.part ?? c.id, `contribution ${c.id}`, c.rail);
        mode(c.part ?? c.id, `contribution ${c.id}`, c.mode);
    }
    return out;
}

/** One budget of a system → { id, quantity, status, total, limit, unit, contributors, missing, estimates, … }. */
async function evaluateBudget(budget, system, path, io) {
    const result = { id: budget.id, quantity: budget.quantity, ...(budget.mode ? { mode: budget.mode } : {}), ...(budget.rail ? { rail: budget.rail } : {}) };
    const contributors = [], missing = [];
    let unit;
    const fail = reason => ({ ...result, status: 'unknown', reason, contributors: [], missing: [] });
    const declared = !QUANTITIES.includes(budget.quantity);
    if (declared && !QUANTITY_NAME.test(String(budget.quantity ?? '')))
        return fail(`quantity is one of ${QUANTITIES.join(', ')}, or the name of a quantity its contributions state (lower-case letters, digits and "-": "exhaust-flow")`);
    if (typeof budget.limit !== 'number')
        return fail('the budget states no limit');
    const contributionsOf = q => (system.contributions ?? []).filter(c => c.quantity === q && (!c.mode || c.mode === budget.mode));
    if (budget.quantity === 'power' || budget.quantity === 'thermal') {
        // A load that names a circuit part reads the draw the part states.
        const drawn = await withDraws(system, path, io);
        system = drawn.system;
        missing.push(...drawn.missing);
    }
    if (budget.quantity === 'rf-link')
        return linkBudget(budget, result, contributionsOf('rf-link'), strayNames(system, { quantity: 'rf-link' }));
    if (declared) {
        // A declared quantity: what its contributions state, each converted into the budget's unit.
        if (!budget.unit)
            return fail(`a budget of ${budget.quantity} states its unit (unit="m3/h"): the unit names what it measures`);
        if (!unitOf(budget.unit))
            return fail(`${budget.unit} is not a unit this knows (${Object.values(UNITS).flatMap(u => Object.keys(u)).join(', ')})`);
        unit = budget.unit;
        missing.push(...strayNames(system, { quantity: budget.quantity }));
        for (const c of contributionsOf(budget.quantity)) {
            if (!c.unit) {
                missing.push({ part: c.part, reason: `contribution ${c.id} states no unit` });
                continue;
            }
            contributors.push({ part: c.part, value: convert(c.value * (c.qty ?? 1), c.unit, unit), qty: c.qty ?? 1, source: c.source ?? null, from: 'contribution' });
        }
    }
    else if (budget.quantity === 'mass') {
        unit = budget.unit ?? 'g';
        for (const b of system.boms ?? []) {
            for (const line of await bomOf(io, path, b)) {
                if (line.error) {
                    missing.push({ part: b.ref, reason: line.error });
                    continue;
                }
                if (line.mass_g === undefined)
                    continue;
                if (line.mass_g === null || !Number.isFinite(line.mass_g)) {
                    missing.push({ part: line.name, reason: `no mass in ${b.ref}` });
                    continue;
                }
                contributors.push({ part: line.name, value: convert(line.mass_g * line.qty, 'g', unit), qty: line.qty, source: line.source, from: b.ref });
            }
        }
        for (const c of contributionsOf('mass'))
            contributors.push({ part: c.part, value: convert(c.value * (c.qty ?? 1), c.unit ?? 'g', unit), qty: c.qty ?? 1, source: c.source ?? null, from: 'contribution' });
    }
    else if (budget.quantity === 'cost') {
        // One source of cost: the logistics roll-up of the design the budget names, at its quantity.
        unit = budget.currency ?? 'USD';
        const per = Number(budget.per ?? 1);
        if (!budget.design)
            return fail('a cost budget names the design whose logistics roll-up it reads (design="cad/Assembly.3d.tsx"; docs/formats.md § logistics)');
        const at = refPath(path, budget.design);
        if (!THREED.test(at) && !CIRCUIT_DOC.test(at))
            return fail(`${budget.design} is not a design with a logistics roll-up (a 3D document, a schematic or a board)`);
        if (!io.designCheck)
            return fail(`${at}'s roll-up runs in commandagi check, not here`);
        const report = await io.designCheck(at);
        if (!report || report.error)
            return fail(`${at}: ${typeof report?.error === 'string' ? report.error : JSON.stringify(report?.error ?? 'not checked')}`);
        const rollup = report.kind === 'circuit' ? report.logistics?.logistics : report.logistics;
        if (!rollup?.quantities)
            return fail(`${at} declares no cost check, so it rolls up no cost (<check id="cost" kind="cost" options={{ quantities: [${per}] }} />)`);
        const row = rollup.quantities.find(q => q.quantity === per);
        if (!row)
            return fail(`${at}'s cost check rolls up a quantity of ${rollup.quantities.map(q => q.quantity).join(', ')}, not ${per}: add ${per} to its quantities`);
        if (row.currency !== unit)
            return fail(row.currency === null ? `${at} is priced in ${Object.keys(row.byCurrency ?? {}).join(' and ')} at ${per}; nothing converts currencies` : `${at} is priced in ${row.currency}, the budget in ${unit}; nothing converts currencies`);
        const source = `the logistics roll-up of ${at} at a quantity of ${per}`;
        // One contributor per line (a part number, a made part), so the largest say where the money goes; a design an
        // item names is opened to its own lines (`<item> / <its line>`, read at qty × this quantity) and its own assembly
        // and inspection (from its row), and what they do not itemise of its price is one contributor of it. Assembly and
        // inspection are their buckets. What the lines do not account for stays one bucket.
        const open = (l, q, times, label, id) => {
            const each = l.unitPrice?.[q];
            if (typeof each !== 'number' || (l.currency ?? unit) !== unit)
                return 0;
            const value = each * l.qty * times, name = label ? `${label} / ${l.name ?? l.id}` : l.name ?? l.id;
            if (l.rollup?.lines?.length) {
                let inner = 0;
                for (const s of l.rollup.lines)
                    inner += open(s, l.qty * q, times * l.qty, name, `${id}/${s.id}`);
                // Its own assembly and inspection are read from its row: a short line opened at its listed price makes
                // the lines worth more than the price, and the difference would lose them.
                const own = l.rollup.quantities?.find(r => r.quantity === l.qty * q);
                const work = own ? ((own.assembly ?? 0) + (own.inspection ?? 0)) * l.qty * times : 0;
                if (work > 1e-6) {
                    contributors.push({ part: `${name}: its assembly and inspection`, value: work, qty: l.qty * times, source, from: at, line: id });
                    inner += work;
                }
                if (value - inner > 1e-6)
                    contributors.push({ part: `${name}: what its lines do not itemise (its assembly, inspection, process)`, value: value - inner, qty: l.qty * times, source, from: at, line: id });
                return value;
            }
            contributors.push({ part: name, value, qty: l.qty * times, source: l.supplier ? `${source}: ${l.supplier}` : source, from: at, line: id });
            return value;
        };
        let lined = 0;
        for (const l of rollup.lines ?? [])
            lined += open(l, per, 1, '', l.id);
        const rest = (row.parts ?? 0) + (row.process ?? 0) - lined;
        if (rest > 1e-6)
            contributors.push({ part: 'parts and process the lines do not itemise', value: rest, source, from: at });
        for (const bucket of ['assembly', 'inspection'])
            if (row[bucket])
                contributors.push({ part: bucket, value: row[bucket], source, from: at });
        // A budget is judged on the high end of the estimate ranges (docs/formats.md § logistics), as a cost target is.
        if (row.totalHigh > row.total)
            contributors.push({ part: 'estimate ranges, to their high ends', value: row.totalHigh - row.total, source: `estimate: the high ends of the ranges in ${at}`, from: at });
        for (const id of row.unpriced ?? [])
            missing.push({ part: id, reason: `no price at a quantity of ${per} in ${at}'s roll-up` });
        for (const p of rollup.pending ?? [])
            missing.push({ part: p.id, reason: `${p.ref ?? p.id}: a design an item names that the roll-up did not price` });
    }
    else if (budget.quantity === 'power') {
        unit = budget.unit ?? 'W';
        if (!budget.mode || !budget.rail)
            return fail('a power budget names its rail and its mode');
        if (!(system.rails ?? []).some(r => r.id === budget.rail))
            return fail(`the system has no rail ${budget.rail}`);
        if (!(system.modes ?? []).some(m => m.id === budget.mode))
            return fail(`the system has no mode ${budget.mode}`);
        const p = railPower(system, budget.rail, budget.mode, new Set(), budget.peak === true);
        missing.push(...strayNames(system, { quantity: 'power', power: true }), ...p.missing);
        for (const c of p.parts)
            contributors.push({ part: c.part, value: convert(c.value, 'W', unit), source: c.source, from: `load ${c.load}${c.drawn ? `: ${c.drawn}` : ''}${c.duty !== undefined ? ` (duty ${c.duty})` : ''}${c.steady ? ' (steady: it states no peak)' : ''}`, ...(c.via ? { via: c.via } : {}), ...(c.steady ? { steady: true } : {}) });
        for (const c of contributionsOf('power'))
            if (c.rail === budget.rail)
                contributors.push({ part: c.part, value: convert(c.value, c.unit ?? 'W', unit), source: c.source ?? null, from: 'contribution' });
    }
    else if (budget.quantity === 'thermal') {
        unit = 'K';
        if (!budget.mode)
            return fail('a thermal budget names its mode');
        if (!(system.modes ?? []).some(m => m.id === budget.mode))
            return fail(`the system has no mode ${budget.mode}`);
        if (typeof budget.resistance !== 'number')
            return fail('a thermal budget states the thermal resistance from the inside to the ambient (resistance, K/W)');
        missing.push(...strayNames(system, { quantity: 'thermal', power: true }));
        // Every watt drawn in the mode is heat inside the enclosure: each load, and each converter's loss.
        const roots = (system.rails ?? []).filter(r => !(system.converters ?? []).some(c => c.output === r.id));
        for (const r of roots) {
            const p = railPower(system, r.id, budget.mode);
            missing.push(...p.missing);
            for (const c of p.parts)
                contributors.push({ part: c.part, value: (c.seen ?? c.value) * budget.resistance, watts: c.seen ?? c.value, source: c.source, from: `load ${c.load}` });
            for (const l of p.losses)
                contributors.push({ part: l.converter, value: l.value * budget.resistance, watts: l.value, source: l.source, from: `converter loss` });
        }
        for (const c of contributionsOf('thermal'))
            contributors.push({ part: c.part, value: convert(c.value, c.unit ?? 'W', 'W') * budget.resistance, watts: convert(c.value, c.unit ?? 'W', 'W'), source: c.source ?? null, from: 'contribution' });
    }
    const total = contributors.reduce((s, c) => s + c.value, 0);
    const limit = budget.limit, allowed = limit * (1 - (budget.margin ?? 0));
    contributors.sort((a, b) => b.value - a.value);
    for (const c of contributors) {
        c.value = round(c.value);
        c.share = total ? round(c.value / total, 3) : 0;
        if (c.watts !== undefined)
            c.watts = round(c.watts);
    }
    const estimates = [...new Set(contributors.filter(c => !c.source || ESTIMATE.test(c.source) || c.steady).map(c => c.part))];
    const status = total > allowed ? 'fail' : missing.length ? 'unknown' : contributors.length ? 'pass' : 'unknown';
    const top = contributors.slice(0, 3).map(c => `${c.part} ${round(c.value, 3)} ${unit}`).join(', ');
    const message = status === 'fail'
        ? `${budget.id}: ${round(total, 3)} ${unit} is over ${budget.margin ? `${round(allowed, 3)} ${unit} (the limit ${limit} less a margin of ${budget.margin * 100} %)` : `the limit of ${limit} ${unit}`}; the largest contributors: ${top}`
        : status === 'unknown'
            ? `${budget.id}: ${contributors.length ? `${round(total, 3)} ${unit} so far, and ` : ''}${missing.length ? `${missing.length} part(s) state no ${budget.quantity}: ${missing.slice(0, 3).map(m => m.part).join(', ')}` : 'nothing contributes to it'}`
            : `${budget.id}: ${round(total, 3)} ${unit} of ${limit} ${unit}${budget.margin ? ` (${round(allowed, 3)} with its margin)` : ''}`;
    return {
        ...result, status, total: round(total), limit, ...(budget.margin ? { allowed: round(allowed) } : {}), unit, margin: round(allowed - total),
        ...(budget.quantity === 'cost' ? { per: Number(budget.per ?? 1), design: budget.design } : {}),
        ...(budget.quantity === 'power' && budget.peak === true ? { peak: true } : {}),
        ...(budget.quantity === 'thermal' ? { resistance: budget.resistance, watts: round(contributors.reduce((s, c) => s + (c.watts ?? 0), 0)) } : {}),
        message, contributors, missing, estimates,
        limits: LIMITS[declared ? 'declared' : budget.quantity === 'power' && budget.peak === true ? 'peak' : budget.quantity],
    };
}

/**
 * A link budget: the margin the link keeps, dB, against its limit (the least margin it must keep). The margin is the
 * power sent (`end="tx"`, dBm), plus every gain and loss in dB, less the free-space path loss at the budget's range and
 * frequency, less the receiver's sensitivity (`end="rx"`, dBm). It passes when the margin is at least the limit.
 */
function linkBudget(budget, result, contributions, stray) {
    const unit = 'dB', missing = [...stray], contributors = [];
    for (const c of contributions) {
        if (c.unit === 'dBm' && (c.end === 'tx' || c.end === 'rx'))
            contributors.push({ part: c.part, value: c.end === 'tx' ? c.value : -c.value, level: c.value, end: c.end, unit: 'dBm', source: c.source ?? null, from: `contribution ${c.id}` });
        else if (c.unit === 'dB' || c.unit === 'dBi')
            contributors.push({ part: c.part, value: c.value, source: c.source ?? null, from: `contribution ${c.id}` });
        else
            missing.push({ part: c.part, reason: `contribution ${c.id} is ${c.value} ${c.unit ?? '(no unit)'}: a link states a level in dBm with its end (tx or rx), or a gain or loss in dB` });
    }
    for (const end of ['tx', 'rx']) {
        const n = contributors.filter(c => c.end === end).length;
        if (n !== 1)
            missing.push({ part: budget.id, reason: n ? `${n} contributions state the ${end} level; a link has one` : `no contribution states the ${end === 'tx' ? 'power sent (end="tx", dBm)' : 'receiver\'s sensitivity (end="rx", dBm)'}` });
    }
    let pathLoss;
    if (budget.frequency !== undefined || budget.range !== undefined) {
        if (!(budget.frequency > 0 && budget.range > 0))
            missing.push({ part: budget.id, reason: 'a link states its frequency (Hz) and its range (m) together, each over 0' });
        else {
            pathLoss = 20 * Math.log10(4 * Math.PI * budget.range * budget.frequency / LIGHT);
            contributors.push({ part: `free-space path loss at ${round(budget.range, 3)} m, ${round(budget.frequency / 1e6, 3)} MHz`, value: -pathLoss, source: 'free space: 20 log10(4 pi d f / c)', from: 'the budget\'s range and frequency' });
        }
    }
    const total = contributors.reduce((s, c) => s + c.value, 0), limit = budget.limit;
    contributors.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    for (const c of contributors)
        c.value = round(c.value);
    const estimates = [...new Set(contributors.filter(c => !c.source || ESTIMATE.test(c.source)).map(c => c.part))];
    const status = missing.length ? 'unknown' : total < limit ? 'fail' : 'pass';
    const losses = contributors.filter(c => c.value < 0).sort((a, b) => a.value - b.value).slice(0, 3).map(c => `${c.part} ${round(-c.value, 3)} dB`).join(', ');
    const message = status === 'fail'
        ? `${budget.id}: a margin of ${round(total, 3)} dB is under the ${limit} dB the link keeps; the largest losses: ${losses}`
        : status === 'unknown'
            ? `${budget.id}: ${missing.slice(0, 3).map(m => m.reason).join('; ')}`
            : `${budget.id}: a margin of ${round(total, 3)} dB, at least ${limit} dB; ${losses}`;
    return {
        ...result, status, total: round(total), limit, unit, margin: round(total - limit),
        ...(budget.frequency !== undefined ? { frequency: budget.frequency } : {}), ...(budget.range !== undefined ? { range: budget.range } : {}),
        ...(pathLoss !== undefined ? { pathLoss: round(pathLoss) } : {}),
        message, contributors, missing, estimates, limits: LIMITS['rf-link'],
    };
}

/** What each budget does not catch. */
const LIMITS = {
    'rf-link': ['the path loss is free space: walls, terrain, shadowing and fading are the losses the file states, or what the limit keeps free', 'one link per budget: the contributions of its mode (or of no mode) are its levels, gains and losses'],
    mass: ['the masses are what the parts state (a BOM\'s mass_g, a contribution); nothing here weighs a part'],
    cost: ['the design\'s logistics roll-up at the budget\'s quantity: what its offers and rates state (freight, duties and certification only when a line states them)', 'nothing converts currencies'],
    power: ['steady draw per mode, scaled by a load\'s duty (the share of time it draws): no inrush', 'a converter is one efficiency at every load'],
    peak: ['every load at its peak at once (conservative): no duty cycle; a load\'s inrush is its peak when more; a load that states no peak counts its steady draw', 'a converter is one efficiency at every load; no capacitor carries a peak'],
    thermal: ['one lumped thermal resistance: no hot spot, no time constant', 'every watt drawn is heat inside (radiated RF power is counted as heat: conservative)'],
    declared: ['the sum of the contributions this file states, each converted into the budget\'s unit: nothing is measured, and no two contributions are judged to share a flow or an area', 'a gas flow in sccm or slm converts as a volume at standard conditions'],
};

/** The lines of one `<bom>` element: a CSV, or a 3D document's bill of materials from the 3D kernel. */
async function bomOf(io, from, b) {
    let at;
    try {
        at = refPath(from, b.ref);
    }
    catch (e) {
        return [{ error: e.message }];
    }
    const key = `bom:${at}`;
    if (io.memo.has(key))
        return io.memo.get(key);
    const job = (async () => {
        if (/\.csv$/i.test(at)) {
            const text = await io.read(at);
            if (text === null)
                return [{ error: `${at} does not exist` }];
            const csv = bomLines(text);
            return csv.columns.includes('mass_g') ? csv.lines : [{ error: `${at} has no mass_g column (its columns: ${csv.columns.join(', ') || 'none'})` }];
        }
        if (THREED.test(at)) {
            if (!io.bom)
                return [{ error: `${at}: the 3D kernel's bill of materials is not reachable here (commandagi check runs it)` }];
            const r = await io.bom(at).catch(e => ({ error: e.message }));
            if (!r || r.error)
                return [{ error: `${at}: ${r?.error ?? 'no bill of materials'}` }];
            const csv = bomLines(r.csv);
            return csv.columns.includes('mass_g') ? csv.lines : [{ error: `${at}: the bill of materials has no mass_g column (its columns: ${csv.columns.join(', ') || 'none'})` }];
        }
        return [{ error: `${at} is not a bill of materials (a .csv, or a 3D document)` }];
    })();
    io.memo.set(key, job);
    return job;
}

/** Check one system document: each budget, and each declared check (an interface, a trace). */
export async function checkSystem(path, io, { only, seen = new Set() } = {}) {
    io = io.memo ? io : memo(io);
    const system = await documentOf(io, path, 'system');
    if (!system)
        return { file: path, kind: 'system', status: 'unknown', reason: `${path} declares nothing yet`, budgets: [], checks: [] };
    const budgets = [];
    for (const b of system.budgets ?? []) {
        if (only && b.id !== only)
            continue;
        try {
            budgets.push(await evaluateBudget(b, system, path, io));
        }
        catch (e) {
            budgets.push({ id: b.id, quantity: b.quantity, status: 'unknown', reason: e.message, contributors: [], missing: [] });
        }
    }
    const checks = [];
    for (const c of system.checks ?? []) {
        if (only && c.id !== only)
            continue;
        let r;
        try {
            const at = refPath(path, c.of);
            r = c.kind === 'interface' ? await checkInterface(at, io)
                : c.kind === 'trace' ? await traceFile(at, io, { seen: new Set([...seen, `${path}#`]) })
                    : { status: 'unknown', reason: `no check of the kind ${c.kind} runs here (interface, trace)` };
        }
        catch (e) {
            r = { status: 'unknown', reason: e.message };
        }
        // Only a trace check rests on runs: it reports the weakest reality under it. An interface check is analysis.
        const reality = c.kind === 'trace' && r.requirements ? weakestReality(r.requirements) : undefined;
        checks.push({ id: c.id, kind: c.kind, of: c.of, status: r.status, ...(reality ? { reality } : {}), ...(r.reason ? { reason: r.reason } : {}), report: r });
    }
    const all = [...budgets, ...checks];
    if (only && !all.length)
        return { file: path, kind: 'system', status: 'unknown', reason: `${path} has no budget or check ${only}`, budgets, checks };
    const status = !all.length ? 'unknown' : all.some(x => x.status === 'fail') ? 'fail' : all.some(x => x.status !== 'pass') ? 'unknown' : 'pass';
    return { file: path, kind: 'system', name: system.name ?? null, status, ...(all.length ? {} : { reason: 'the system declares no budget and no check' }), budgets, checks };
}

// ── requirements and their evidence ─────────────────────────────────────────────────────────────────────────────

const STATUS_OF_CHECK = { passed: 'pass', failed: 'fail', warned: 'unknown', skipped: 'unknown' };

/** The newest sweep of a study among the runs beside it, with its checks.json. */
async function studySweep(io, study) {
    const dir = study.split('/').slice(0, -1).join('/');
    const runsDir = dir ? `${dir}/runs` : 'runs';
    const entries = io.list ? await io.list(runsDir).catch(() => []) : [];
    const name = study.split('/').pop();
    const sweeps = [];
    for (const e of entries.filter(e => e.kind === 'directory')) {
        const text = await io.read(`${runsDir}/${e.name}/run.json`);
        if (!text)
            continue;
        let run;
        try { run = JSON.parse(text); } catch { continue; }
        if (typeof run.of === 'string' && run.of.split('/').pop() === name && run.simulator?.settings?.levels !== undefined)
            sweeps.push({ id: e.name, run, at: `${runsDir}/${e.name}` });
    }
    sweeps.sort((a, b) => String(b.run.started ?? '').localeCompare(String(a.run.started ?? '')));
    return sweeps[0] ?? null;
}

/** The verdict a run states: its result's evidence file's status, else `result.verdict`. */
async function runVerdict(io, runDir) {
    const text = await io.read(`${runDir}/run.json`);
    if (text === null)
        return { status: 'unknown', detail: `${runDir}/run.json does not exist` };
    let run;
    try { run = JSON.parse(text); } catch (e) { return { status: 'unknown', detail: `${runDir}/run.json is not JSON: ${e.message}` }; }
    // A run a surrogate stepped is evidence of the surrogate only, weaker than a simulator's (docs/formats.md § graphs, predictions).
    const reality = run.reality === 'physical' ? 'physical' : run.simulator?.driver === 'surrogate' ? 'surrogate' : 'simulation';
    const ref = run.result?.ref;
    if (ref) {
        const ev = await io.read(`${runDir}/${ref}`);
        try {
            const s = JSON.parse(ev ?? 'null')?.status;
            if (['pass', 'fail', 'unknown'].includes(s))
                return { status: s, detail: run.result.summary ?? `${ref}: ${s}`, reality, run: { at: runDir, started: run.started ?? null } };
        }
        catch { /* not a verdict file */ }
    }
    const v = run.result?.verdict;
    if (['pass', 'fail', 'unknown'].includes(v))
        return { status: v, detail: run.result.summary ?? v, reality, run: { at: runDir, started: run.started ?? null } };
    return { status: 'unknown', detail: `${runDir} states no verdict (result.ref to a file with a status, or result.verdict)`, reality, run: { at: runDir, started: run.started ?? null } };
}

/**
 * A circuit check's counts, as `commandagi check` reports it (docs/formats.md § requirements, budgets and interfaces):
 * the ERC and the DRC state `errors` and `warnings`; the datasheet part checks are one report per declared check, each
 * with its own counts; the layout check is a list of checks, each passing or not. A check that did not run carries
 * `error` instead and is unknown before this is called, never a pass.
 */
function circuitCheckCounts(r) {
    if (Array.isArray(r))
        return { errors: r.reduce((n, c) => n + (Number(c.errors) || 0), 0), warnings: r.reduce((n, c) => n + (Number(c.warnings) || 0), 0), skipped: 0 };
    if (Array.isArray(r.checks))
        return { errors: r.checks.filter(c => !c.pass && c.severity === 'error').length, warnings: r.checks.filter(c => !c.pass && c.severity !== 'error').length, skipped: 0 };
    return { errors: Number(r.errors) || 0, warnings: Number(r.warnings) || 0, skipped: r.skipped?.length ?? 0 };
}

const WEAKEST_FIRST = ['none', 'surrogate', 'simulation', 'analysis', 'physical'];

/** What requirements rest on: the weakest reality of every ref under them, so a pass is physical only if all of it is. */
function weakestReality(rows) {
    const all = rows.flatMap(r => r.verification.length ? r.verification.map(v => v.reality) : ['none']);
    return WEAKEST_FIRST.find(x => all.includes(x)) ?? 'none';
}

/** The evidence one ref gives, as { ref, kind, status, detail, reality, run? }. */
export async function evidenceOf(from, ref, io, seen = new Set()) {
    const { fragment } = splitRef(ref);
    let at;
    try {
        at = refPath(from, ref);
    }
    catch (e) {
        return { ref, kind: 'unknown', status: 'unknown', detail: e.message, reality: 'none' };
    }
    const base = { ref, path: at };
    const key = `${at}#${fragment}`;
    if (seen.has(key))
        return { ...base, kind: 'requirement', status: 'unknown', detail: `${key} verifies itself through a loop of refs`, reality: 'none' };
    seen = new Set([...seen, key]);
    try {
        if (REQUIREMENTS.test(at)) {
            const t = await traceFile(at, io, { only: fragment || undefined, seen });
            const rows = t.requirements;
            if (fragment && !rows.length)
                return { ...base, kind: 'requirement', status: 'unknown', detail: `${at} has no requirement ${fragment}`, reality: 'none' };
            if (!rows.length)
                return { ...base, kind: 'requirement', status: 'unknown', detail: `${at} declares no requirement`, reality: 'none' };
            const st = rows.every(r => r.status === 'verified') ? 'pass' : rows.some(r => r.status === 'failed') ? 'fail' : 'unknown';
            // A requirement that is not verified says why, from its own first evidence that did not pass.
            const why = r => r.status === 'verified' ? '' : `: ${r.verification.find(v => v.status !== 'pass')?.detail ?? r.problems[0] ?? 'nothing verifies it'}`;
            return { ...base, kind: 'requirement', status: st, detail: rows.map(r => `${r.id} ${r.status}${why(r)}`).join('; '), reality: weakestReality(rows) };
        }
        if (SYSTEM.test(at)) {
            const r = await checkSystem(at, io, { only: fragment || undefined, seen });
            const one = fragment ? [...r.budgets, ...r.checks][0] : null;
            return { ...base, kind: one?.quantity ? 'budget' : one ? `${one.kind} check` : 'system', status: one?.status ?? r.status, detail: one?.message ?? one?.reason ?? r.reason ?? `${r.budgets.length} budget(s), ${r.checks.length} check(s): ${r.status}`, reality: one?.kind === 'trace' ? (one.reality ?? 'none') : 'analysis', computed: true };
        }
        if (INTERFACE.test(at)) {
            const r = await checkInterface(at, io, { only: fragment || undefined });
            const errors = r.sides.flatMap(s => s.findings.filter(f => f.severity === 'error' || f.severity === 'unknown').map(f => `${s.id}: ${f.message}`));
            return { ...base, kind: 'interface', status: r.status, detail: r.reason ?? (errors.length ? errors.slice(0, 3).join('; ') : `${r.sides.map(s => `${s.id} ${s.status}`).join(', ')}`), reality: 'analysis', computed: true };
        }
        if (STUDY.test(at)) {
            const sweep = await studySweep(io, at);
            if (!sweep)
                return { ...base, kind: 'study', status: 'unknown', detail: `${at} has not run (no sweep in runs/ beside it)`, reality: 'simulation' };
            const checksText = await io.read(`${sweep.at}/evidence/checks.json`);
            const checks = checksText ? JSON.parse(checksText) : null;
            if (!checks)
                return { ...base, kind: 'study', status: 'unknown', detail: `${sweep.at} has no evidence/checks.json`, reality: 'simulation', run: { at: sweep.at, started: sweep.run.started ?? null } };
            // A sweep of files that changed since says nothing of the files as they are.
            for (const [which, input] of Object.entries(checks.inputs ?? {})) {
                const p = which === 'study' ? at : refPath(at, input.ref);
                const now = await io.read(p);
                if (now === null || (await kernelFile(now)).id !== input.id)
                    return { ...base, kind: 'study', status: 'unknown', detail: `the newest sweep (${sweep.id}) ran on another version of ${p}: run the study again`, reality: 'simulation', run: { at: sweep.at, started: sweep.run.started ?? null } };
            }
            const pick = fragment ? [...(checks.criteria ?? []), ...(checks.checks ?? [])].find(c => c.id === fragment) : null;
            if (fragment && !pick)
                return { ...base, kind: 'study', status: 'unknown', detail: `the sweep has no criterion or check ${fragment}`, reality: 'simulation', run: { at: sweep.at, started: sweep.run.started ?? null } };
            const status = pick ? pick.status : checks.status;
            return { ...base, kind: pick ? 'study criterion' : 'study', status: ['pass', 'fail'].includes(status) ? status : 'unknown', detail: pick ? `${pick.id}: ${pick.detail ?? pick.status}${pick.value !== undefined ? ` (${pick.value} of ${pick.limit})` : ''}` : `verdict ${checks.status}`, reality: 'simulation', run: { at: sweep.at, started: sweep.run.started ?? null } };
        }
        if (THREED.test(at) || CIRCUIT_DOC.test(at)) {
            if (!io.designCheck)
                return { ...base, kind: 'design check', status: 'unknown', detail: `${at}'s declared checks run in commandagi check, not here`, reality: 'analysis' };
            const report = await io.designCheck(at);
            if (!report || report.error)
                return { ...base, kind: 'design check', status: 'unknown', detail: `${at}: ${typeof report?.error === 'string' ? report.error : JSON.stringify(report?.error ?? 'not checked')}`, reality: 'analysis' };
            if (report.kind === 'circuit') {
                const which = fragment || 'erc';
                const r = report[which] ?? (which.startsWith('drc') ? report.drc : null);
                if (!r)
                    return { ...base, kind: 'design check', status: 'unknown', detail: `${at} has no ${which} result`, reality: 'analysis' };
                if (r.error)
                    return { ...base, kind: 'design check', status: 'unknown', detail: `${which}: ${r.error}`, reality: 'analysis' };
                const counts = circuitCheckCounts(r);
                const bad = counts.errors + counts.skipped;
                return { ...base, kind: 'design check', status: bad ? 'fail' : 'pass', detail: `${which}: ${counts.errors} error(s), ${counts.warnings} warning(s)`, reality: 'analysis', computed: true };
            }
            const checks = report.checks ?? [];
            const c = fragment ? checks.find(x => x.id === fragment) : null;
            if (fragment && !c)
                return { ...base, kind: 'design check', status: 'unknown', detail: `${at} declares no check ${fragment} (${checks.map(x => x.id).join(', ') || 'none'})`, reality: 'analysis' };
            const st = c ? STATUS_OF_CHECK[c.status] ?? 'unknown' : (report.problems ? 'fail' : 'pass');
            return { ...base, kind: 'design check', status: st, detail: c ? `${c.id} ${c.status}${c.reason ? ` (${c.reason})` : ''}` : `${report.errors} error(s)`, reality: 'analysis', computed: true };
        }
        if (TEST_PLAN.test(at))
            return { ...base, ...(await testplanEvidence(io, at, fragment)) };
        if (FLOW.test(at))
            return { ...base, ...(await flowEvidence(io, at, fragment)), reality: 'analysis', computed: true };
        if (/(^|\/)runs\/[^/]+(\/run\.json)?$/.test(at)) {
            const dir = at.replace(/\/run\.json$/, '');
            return { ...base, kind: 'run', ...(await runVerdict(io, dir)) };
        }
        return { ...base, kind: 'unknown', status: 'unknown', detail: `${at} is not evidence this reads: a requirement, a system's budget or check, an interface, a study's criterion, a declared check of a 3D document or a circuit, a test plan or its step, a process flow or its step, or a run`, reality: 'none' };
    }
    catch (e) {
        return { ...base, kind: 'unknown', status: 'unknown', detail: e.message, reality: 'none' };
    }
}

/** Every `runs/<id>` folder under `dir` (dot folders and node_modules left out), at most 12 levels down. */
async function runDirs(io, dir, depth = 0) {
    if (!io.list || depth > 12)
        return [];
    const out = [];
    for (const e of await io.list(dir).catch(() => [])) {
        if (e.kind !== 'directory' || e.name.startsWith('.') || e.name === 'node_modules')
            continue;
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (e.name === 'runs')
            out.push(...(await io.list(p).catch(() => [])).filter(r => r.kind === 'directory').map(r => `${p}/${r.name}`));
        else
            out.push(...await runDirs(io, p, depth + 1));
    }
    return out;
}

/**
 * The runs of one test plan under its folder, folded by serial (testplans.js `serialHistory`): each run whose run.json
 * names the plan, with its `results` stream records.
 */
async function testplanHistory(io, plan) {
    const key = `testplan:${plan}`;
    if (io.memo.has(key))
        return io.memo.get(key);
    const job = (async () => {
        const runs = [];
        for (const dir of await runDirs(io, plan.split('/').slice(0, -1).join('/'))) {
            let run;
            try { run = JSON.parse(await io.read(`${dir}/run.json`) ?? 'null'); } catch { continue; }
            if (typeof run?.testplan !== 'string')
                continue;
            try {
                if (refPath(`${dir}/run.json`, run.testplan) !== plan)
                    continue;
            }
            catch { continue; }
            const strands = [];
            for (const e of await io.list(`${dir}/streams`).catch(() => [])) {
                if (e.kind !== 'directory' || strandOf(e.name)?.stream !== TESTPLAN_RESULTS.id)
                    continue;
                let meta = null;
                try { meta = JSON.parse(await io.read(`${dir}/streams/${e.name}/stream.json`) ?? 'null'); } catch { /* no meta */ }
                const { records, erased } = parseRecords(await io.read(`${dir}/streams/${e.name}/records.jsonl`) ?? '');
                strands.push({ dir: e.name, meta, records, erased });
            }
            runs.push({ address: dir, run, records: mergeStrands(strands).flatMap(x => x.records) });
        }
        return serialHistory(runs);
    })();
    io.memo.set(key, job);
    return job;
}

/**
 * What a test plan's runs say (`<name>.testplan.tsx`, or `#<step>` for one step): for each serial, its newest physical
 * run's verdict or step. Only a physical run is test evidence: simulated runs are counted and say nothing.
 */
async function testplanEvidence(io, at, step) {
    const kind = step ? 'test plan step' : 'test plan';
    if (step) {
        const doc = await documentOf(io, at, 'testplan');
        if (!(doc?.steps ?? []).some(s => s.id === step))
            return { kind, status: 'unknown', detail: `${at} has no step ${step}`, reality: 'none' };
    }
    const history = await testplanHistory(io, at);
    const results = [];
    let simulated = 0;
    for (const [k, entries] of Object.entries(history)) {
        if (!k.startsWith('physical:')) {
            simulated += entries.length;
            continue;
        }
        const e = [...entries].reverse().find(x => !step || x.steps.some(s => s.step === step));
        if (!e)
            continue;
        const status = step ? e.steps.find(s => s.step === step).status : e.verdict;
        results.push({ serial: e.unit.serial, status: ['pass', 'fail'].includes(status) ? status : 'unknown', run: { at: e.run, started: e.started ?? null } });
    }
    const what = step ? `step ${step}` : 'the plan';
    if (!results.length)
        return { kind, status: 'unknown', detail: simulated ? `${what} ran only on simulated units (${simulated} run(s)): a test counts a physical run` : `${what} has no physical run under ${at.split('/').slice(0, -1).join('/') || 'the root'}`, reality: simulated ? 'simulation' : 'none' };
    results.sort((a, b) => String(b.run.started).localeCompare(String(a.run.started)));
    const status = results.some(r => r.status === 'fail') ? 'fail' : results.every(r => r.status === 'pass') ? 'pass' : 'unknown';
    return { kind, status, detail: `${what} on ${results.map(r => `${r.serial} ${r.status}`).join(', ')}`, reality: 'physical', run: results[0].run };
}

/** Every file under a folder whose name matches `pattern` (dot folders, node_modules and runs left out). */
async function filesUnder(io, dir, pattern) {
    const out = [];
    const walk = async d => {
        for (const e of (await io.list?.(d).catch(() => [])) ?? []) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'runs')
                continue;
            const p = d ? `${d}/${e.name}` : e.name;
            if (e.kind === 'directory')
                await walk(p);
            else if (pattern.test(e.name))
                out.push(p);
        }
    };
    await walk(dir);
    return out.sort();
}

/**
 * What the test plans under `dir` say they verify, read the other way (a step's `verifies`): `byRequirement` maps
 * `<requirements file>#<id>` to the steps that name it, [{ plan, step, ref }]; `dangling` lists each ref that names no
 * requirement, with why. A trace holds each claim to the requirement's own `verifiedBy`.
 */
async function testplanClaims(io, dir) {
    const key = `claims:${dir}`;
    if (io.memo.has(key))
        return io.memo.get(key);
    const job = (async () => {
        const byRequirement = new Map(), dangling = [];
        for (const plan of await filesUnder(io, dir, TEST_PLAN)) {
            let doc;
            try { doc = await documentOf(io, plan, 'testplan'); }
            catch { continue; } // a plan that does not run is its own check's finding, not the trace's
            for (const s of doc?.steps ?? [])
                for (const ref of list(s.verifies)) {
                    const claim = { plan, step: s.id, ref };
                    try {
                        const at = refPath(plan, ref), { fragment } = splitRef(ref);
                        if (!REQUIREMENTS.test(at) || !fragment)
                            throw Error(`${ref} names no requirement (<name>.req.tsx#<id>)`);
                        const req = await documentOf(io, at, 'requirements');
                        if (!(req?.requirements ?? []).some(r => r.id === fragment))
                            throw Error(`${at} has no requirement ${fragment}`);
                        const k = `${at}#${fragment}`;
                        byRequirement.set(k, [...(byRequirement.get(k) ?? []), claim]);
                    }
                    catch (e) {
                        dangling.push({ ...claim, problem: e.message });
                    }
                }
        }
        return { byRequirement, dangling };
    })();
    io.memo.set(key, job);
    return job;
}

/** Whether one of a requirement's `verifiedBy` refs (from `path`) names the plan's step, or the whole plan. */
function namesStep(path, verifiedBy, { plan, step }) {
    return list(verifiedBy).some(ref => {
        try {
            const { fragment } = splitRef(ref);
            return refPath(path, ref) === plan && (!fragment || fragment === step);
        }
        catch {
            return false;
        }
    });
}

/** One requirement's row of the matrix. */
async function requirementRow(path, req, io, seen, claims = null) {
    const row = { requirement: `${path}#${req.id}`, id: req.id, text: req.text, method: req.method ?? null, design: [], verification: [], status: 'untested', problems: [] };
    if (!METHODS.includes(req.method))
        row.problems.push(`method is one of ${METHODS.join(', ')}${req.method ? ` (got ${req.method})` : ''}`);
    if (req.parent) {
        // A derived requirement names the one it comes from; a parent that is not there is a broken trace.
        row.parent = req.parent;
        try {
            const { fragment } = splitRef(req.parent);
            const doc = await documentOf(io, refPath(path, req.parent), 'requirements');
            if (!fragment || !(doc?.requirements ?? []).some(r => r.id === fragment))
                row.problems.push(`parent ${req.parent} is not a requirement`);
        }
        catch (e) {
            row.problems.push(`parent ${req.parent}: ${e.message}`);
        }
    }
    for (const d of list(req.design)) {
        let at, ok = false;
        try {
            at = refPath(path, d);
            ok = (await io.read(at)) !== null;
        }
        catch (e) {
            at = e.message;
        }
        row.design.push({ ref: d, path: at, exists: ok });
        if (!ok)
            row.problems.push(`design element ${d} does not exist`);
    }
    for (const ref of list(req.verifiedBy)) {
        const ev = await evidenceOf(path, ref, io, seen);
        // A surrogate predicts a simulator; its run is evidence of nothing the simulator would have to show.
        if (ev.status === 'pass' && ev.reality === 'surrogate')
            Object.assign(ev, { status: 'unknown', detail: `${ev.detail}; a surrogate stepped this run, and a surrogate's output is no simulator's evidence` });
        // A test or a demonstration is physical: a computed check, an analysis or a simulation does not count as one.
        if (PHYSICAL.has(req.method) && ev.status === 'pass' && ev.reality !== 'physical')
            Object.assign(ev, { status: 'unknown', detail: `${ev.detail}; a ${req.method} needs a physical run, and this is ${ev.reality === 'simulation' ? 'a simulation' : 'an analysis'}` });
        row.verification.push(ev);
    }
    // The other way: a test plan step that says it verifies this requirement is a broken trace unless the requirement
    // names it back (a step's claim alone verifies nothing, and a reader of the requirement would not see it).
    for (const c of claims?.byRequirement.get(`${path}#${req.id}`) ?? []) {
        (row.claimedBy ??= []).push({ plan: c.plan, step: c.step });
        if (!namesStep(path, req.verifiedBy, c))
            row.problems.push(`${c.plan}#${c.step} says it verifies this requirement, and verifiedBy does not name it`);
    }
    const st = row.verification.map(v => v.status);
    row.status = !st.length ? 'untested' : st.includes('fail') ? 'failed' : st.every(s => s === 'pass') && !row.problems.length ? 'verified' : 'unknown';
    if (row.status === 'verified' && row.problems.length)
        row.status = 'unknown';
    return row;
}

/** The trace of one requirements file → { file, status, requirements: [row] } (pass only when every row is verified). */
export async function traceFile(path, io, { only, seen = new Set(), claimsIn } = {}) {
    io = io.memo ? io : memo(io);
    const doc = await documentOf(io, path, 'requirements');
    // The test plans whose steps may claim this file's requirements: those under the traced folder, else this file's.
    const claims = await testplanClaims(io, claimsIn ?? path.split('/').slice(0, -1).join('/'));
    const rows = [];
    for (const req of doc?.requirements ?? [])
        if (!only || req.id === only)
            rows.push(await requirementRow(path, req, io, seen, claims));
    const counts = Object.fromEntries(['verified', 'failed', 'unknown', 'untested'].map(s => [s, rows.filter(r => r.status === s).length]));
    // A step that claims a requirement this file does not have is this file's broken trace.
    const dangling = only ? [] : claims.dangling.filter(d => { try { return refPath(d.plan, d.ref) === path; } catch { return false; } });
    const status = !rows.length ? 'unknown' : counts.failed ? 'fail' : counts.verified === rows.length && !dangling.length ? 'pass' : 'unknown';
    return { file: path, kind: 'requirements', name: doc?.name ?? null, status, counts, ...(rows.length ? {} : { reason: doc ? 'it declares no requirement' : `${path} declares nothing yet` }), requirements: rows, ...(dangling.length ? { dangling } : {}) };
}

/** Every requirements file under a folder (walked through `io.list`). */
export async function requirementFiles(io, dir = '') {
    return filesUnder(io, dir, REQUIREMENTS);
}

/** The trace of every requirements file under a folder → { status, files: [traceFile] }. */
export async function traceFolder(io, dir = '') {
    io = memo(io);
    const files = [];
    for (const f of await requirementFiles(io, dir))
        files.push(await traceFile(f, io, { claimsIn: dir }));
    // A step whose `verifies` names no requirements file under the folder belongs to no file's trace: the folder's.
    const dangling = (await testplanClaims(io, dir)).dangling.filter(d => !files.some(f => f.dangling?.includes(d)));
    const status = !files.length ? 'unknown' : files.some(f => f.status === 'fail') ? 'fail' : files.every(f => f.status === 'pass') && !dangling.length ? 'pass' : 'unknown';
    return { folder: dir, status, ...(files.length ? {} : { reason: 'no requirements file (<name>.req.tsx) under the folder' }), files, ...(dangling.length ? { dangling } : {}) };
}

/** Check one systems document by its kind: a requirements file (its trace), a system, an interface or a process flow. */
export async function checkSystemsDocument(path, io) {
    if (REQUIREMENTS.test(path))
        return traceFile(path, io);
    if (SYSTEM.test(path))
        return checkSystem(path, io);
    if (INTERFACE.test(path))
        return checkInterface(path, io);
    if (FLOW.test(path))
        return checkFlow(path, io);
    throw Error(`${path} is not a requirements file, a system, an interface or a process flow (.req.tsx, .system.tsx, .interface.tsx, .flow.tsx)`);
}

// ── the matrix as text ───────────────────────────────────────────────────────────────────────────────────────────

/** The trace matrix as plain text: requirement → design → verification → latest evidence. */
export function traceTable(trace) {
    const lines = [];
    const danglingLine = d => `  dangling ${d.plan}#${d.step} verifies ${d.ref}: ${d.problem}`;
    for (const f of trace.files ?? [trace]) {
        lines.push(`${f.file}: ${f.status}${f.counts ? ` (${Object.entries(f.counts).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ')})` : ''}${f.reason ? ` — ${f.reason}` : ''}`);
        for (const r of f.requirements ?? []) {
            lines.push(`  ${r.id} [${r.status}] ${r.method ?? '?'}: ${r.text}`);
            if (r.parent)
                lines.push(`    from     ${r.parent}`);
            for (const d of r.design)
                lines.push(`    design   ${d.ref}${d.exists ? '' : '  (does not exist)'}`);
            for (const v of r.verification)
                lines.push(`    verified ${v.ref} → ${v.status} (${v.kind}${v.run ? `, run ${v.run.at}${v.run.started ? ` ${v.run.started}` : ''}` : v.computed ? ', computed now' : ''}): ${v.detail}`);
            if (!r.verification.length)
                lines.push('    verified by nothing');
            for (const c of r.claimedBy ?? [])
                lines.push(`    claimed  ${c.plan}#${c.step} (a test plan step's verifies)`);
            for (const p of r.problems)
                lines.push(`    problem  ${p}`);
        }
        lines.push(...(f.dangling ?? []).map(danglingLine));
    }
    if (trace.files)
        lines.push(...(trace.dangling ?? []).map(danglingLine));
    return lines.join('\n');
}
