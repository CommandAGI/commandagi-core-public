/**
 * SCOUTS (docs/scouts.md): the pure half of a scout's comparison and of a replacement-cost analysis. A comparison's
 * file (`<name>.scout.tsx`, the SDK's `<scout>`) says which configurations run on which cases; the runner
 * (`scripts/workbench/scout.mjs`) makes the calls and records each one; this module plans the calls, scores an answer
 * by its case's check, and decides each candidate against the incumbent on the same cases:
 *
 *   gates first   the workload's needs (tools, structured output, images, context) and an error rate at most
 *                 `errorFloor` over at least `minCalls` calls; a failed gate is "not comparable", never "dominated";
 *   four axes     quality (mean score, points of 100), cost (USD a task), latency (ms a task), reliability (pass^k:
 *                 the share of cases that pass on every repeat, points of 100);
 *   intervals     a paired bootstrap over cases (`resamples`, seeded) of each axis's difference; the level is
 *                 corrected by Holm's method across the comparisons of one run;
 *   verdict       dominates: no axis worse beyond its margin and one better with its interval clear of 0;
 *                 dominated: the same the other way; frontier: better on one axis and worse on another; equivalent:
 *                 every axis within its margin; undecided: too few cases to say (the runner doubles them).
 *
 * Pure: no clock, no network, no file. A seed makes every shuffle and resample the same each run.
 */

import { modelSlug } from './operators/catalog-diff.js';

/**
 * The family of a model: who made its weights, read from its id, not from the provider that serves it. GLM on
 * Fireworks and on DashScope are one family; a judge never grades its own family's answer. A post-trained model is
 * of its base's family (Ultramarine 1 Flash is GLM-5.3 Flash post-trained). An id the table does not know is of its
 * provider's family.
 */
const FAMILIES = [
    [/^claude/, 'anthropic'], [/^(gpt|o\d|codex|chatgpt)/, 'openai'], [/^(glm|ultramarine)/, 'zhipu'], [/^(qwen|qwq)/, 'qwen'],
    [/^kimi/, 'moonshot'], [/^deepseek/, 'deepseek'], [/^(gemini|gemma)/, 'google'], [/^grok/, 'xai'], [/^(llama|meta-llama)/, 'meta'],
    [/^(mistral|magistral|devstral|codestral|ministral|pixtral)/, 'mistral'], [/^minimax/, 'minimax'],
];
export function familyOf(model) {
    const slug = modelSlug(model);
    return FAMILIES.find(([re]) => re.test(slug))?.[1] ?? String(model).split('/')[0];
}

/** What a comparison does when its file does not say (docs/scouts.md § the comparison file). */
export const SCOUT_DEFAULTS = Object.freeze({ repeats: 3, margin: 1, relativeMargin: 0.05, errorFloor: 0.02, minCalls: 50, minCases: 30, resamples: 10000, alpha: 0.05, seed: 1, maxCases: 400, sample: 50 });
export const AXES = Object.freeze(['quality', 'cost', 'latency', 'reliability']);
/** Lower is better on these. */
const LOWER = new Set(['cost', 'latency']);
/** A score at least this passes (a check scores 0 or 1; a judge panel's mean may fall between). */
export const PASS = 0.5;

/** A seeded generator of numbers in [0, 1) (mulberry32). */
export function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A copy of a list in an order the generator gives. */
export function shuffled(list, rand) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/** The settings of a comparison: what its file says, else the defaults. */
export function settingsOf(doc) {
    const s = { ...SCOUT_DEFAULTS };
    for (const k of Object.keys(SCOUT_DEFAULTS)) if (doc?.[k] !== undefined) s[k] = doc[k];
    return s;
}

/** The incumbent configuration: the one the file marks, else the first. */
export const incumbentOf = doc => doc.configurations.find(c => c.incumbent) ?? doc.configurations[0] ?? null;

/**
 * The secrets scan of the corpus (docs/scouts.md § the corpus): a case that carries a credential is never run, and a
 * case drawn from our own runs must pass it before its first call. Every case is scanned; the scan reports the kind of
 * each secret it finds and never its value.
 */
const SECRET_PATTERNS = [
    ['provider key', /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}/],
    ['cloud key', /\bAKIA[0-9A-Z]{16}\b/],
    ['git token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
    ['chat token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
    ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i],
    ['service account line', /\bSVC__[A-Z0-9]+__[A-Za-z0-9_-]+__[A-Z_]+\b/],
    ['assigned secret', /\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["']?[^\s"',}]{8,}/i],
];

export function secretsIn(doc) {
    const found = [];
    for (const w of doc.workloads) {
        for (const c of w.cases) {
            const text = JSON.stringify(c);
            for (const [kind, re] of SECRET_PATTERNS) if (re.test(text)) found.push({ workload: w.id, case: c.id, kind });
        }
    }
    return found;
}

/**
 * The cases each workload runs with `size` cases (its `sample`, else all, at most `maxCases`), chosen by the seed so
 * that a larger size keeps the smaller one's cases: the first n of one fixed order.
 */
export function casesOf(doc, workload, size) {
    const s = settingsOf(doc);
    const order = shuffled(workload.cases, random(s.seed ^ hash(workload.id)));
    return order.slice(0, Math.min(size ?? workload.sample ?? s.sample, s.maxCases, order.length));
}

/**
 * The calls of a run: every configuration on every chosen case of every workload, `repeats` times, each repeat in its
 * own order (docs/scouts.md § the runner). `[{ configuration, workload, case, repeat }]`.
 */
export function planCalls(doc, sizes = {}) {
    const s = settingsOf(doc);
    const calls = [];
    for (const w of doc.workloads) {
        const cases = casesOf(doc, w, sizes[w.id]);
        for (let repeat = 1; repeat <= s.repeats; repeat++)
            for (const c of shuffled(cases, random(s.seed + repeat * 7919 + hash(w.id))))
                for (const conf of doc.configurations) calls.push({ configuration: conf.id, workload: w.id, case: c.id, repeat });
    }
    return calls;
}

function hash(text) {
    let h = 0x811c9dc5;
    for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
    return h;
}

/** The answer a check reads: what follows the last `ANSWER:` to the end of its line, else the whole text, without a code fence. */
export function finalAnswer(text) {
    // A model that writes its reasoning into the answer (`<think>…</think>`) is read after it.
    const t = String(text ?? '').replace(/^[\s\S]*<\/think>/i, '');
    const marked = [...t.matchAll(/\banswer[*_]*\s*:[*_]*\s*(.+)$/gim)].pop();
    return (marked ? marked[1] : t).trim().replace(/^```\w*\s*|\s*```$/g, '').trim();
}
const norm = s => String(s).toLowerCase().replace(/[\s ]+/g, ' ').replace(/^[\s"'`*]+|[\s"'`*.]+$/g, '');
const numberIn = (s) => {
    const m = String(s).replace(/(\d),(?=\d{3}\b)/g, '$1').match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/i);
    return m ? Number(m[0]) : null;
};
/** The JSON an answer holds: its ANSWER line, the whole text, a fenced block, then each object written in it. */
function jsonIn(text) {
    const t = String(text);
    const objects = [...t.matchAll(/\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g)].map(m => m[0]);
    for (const candidate of [finalAnswer(t), t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) ?? [])[1], ...objects.reverse()]) {
        if (!candidate) continue;
        try {
            return JSON.parse(candidate);
        } catch { /* the next form */ }
    }
    return undefined;
}
const holds = (want, got) => {
    if (want && typeof want === 'object' && !Array.isArray(want)) return !!got && typeof got === 'object' && Object.entries(want).every(([k, v]) => holds(v, got[k]));
    if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((v, i) => holds(v, got[i]));
    return typeof want === 'string' && typeof got === 'string' ? norm(want) === norm(got) : want === got;
};

/** A Python literal as two printers may write it: no spaces, one kind of quote. */
const literalOf = s => String(s).trim().replace(/\s+/g, '').replace(/'/g, '"');

/**
 * The expression a `program` check reads: a `expr="…"` the answer holds (the inductor's induced skill writes its
 * program there), else the ANSWER line, else the whole text.
 */
function programText(text) {
    const t = String(text ?? '');
    return t.match(/expr\s*=\s*["']([^"']+)["']/i)?.[1] ?? finalAnswer(t);
}

/**
 * Parse an arithmetic expression in `x` → a function x → number, or null. It reads the two notations a program is
 * written in: infix (`3*x + 1`, `3x + 1`, `x*3 + 1`) and the inductor's prefix operations (`add(mul(x, 3), 1)`,
 * `add(1, add(x, add(x, x)))`). Only `+ - * /`, parentheses and the two-argument `add`, `sub`, `mul`, `div` are read;
 * nothing runs. A regex cannot evaluate a program, so a `program` check replaces the equal forms a case used to name
 * by hand.
 */
function parseProgram(text) {
    const src = String(text ?? '').replace(/\s+/g, '').replace(/[.;,]+$/, '');
    let i = 0;
    const peek = () => src[i];
    const eat = re => { const m = re.exec(src.slice(i)); if (!m || m.index !== 0) return null; i += m[0].length; return m[0]; };
    const num = () => eat(/[-+]?\d+(?:\.\d+)?/);
    const name = () => eat(/[a-z]+/i);
    const OPS = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b };
    function expr() {
        let v = term();
        if (v === null) return null;
        while (peek() === '+' || peek() === '-') {
            const op = src[i++];
            const r = term();
            if (r === null) return null;
            const l = v;
            v = op === '+' ? x => l(x) + r(x) : x => l(x) - r(x);
        }
        return v;
    }
    function term() {
        let v = factor();
        if (v === null) return null;
        while (peek() === '*' || peek() === '/') {
            const op = src[i++];
            const r = factor();
            if (r === null) return null;
            const l = v;
            v = op === '*' ? x => l(x) * r(x) : x => l(x) / r(x);
        }
        return v;
    }
    function factor() {
        if (peek() === '(') { i++; const v = expr(); if (peek() !== ')') return null; i++; return v; }
        const n = num();
        if (n !== null) {
            const k = Number(n);
            if (peek() === 'x' || peek() === '(') { const r = factor(); return r === null ? null : x => k * r(x); }
            return () => k;
        }
        if (peek() === 'x') { i++; return x => x; }
        const fn = name();
        if (fn !== null && peek() === '(') {
            i++;
            const args = [];
            if (peek() !== ')') { args.push(expr()); while (peek() === ',') { i++; args.push(expr()); } }
            if (peek() !== ')') return null;
            i++;
            const f = OPS[fn.toLowerCase()];
            if (!f || args.length !== 2) return null;
            return x => f(args[0](x), args[1](x));
        }
        return null;
    }
    const f = expr();
    return f !== null && i === src.length ? f : null;
}

/**
 * The code an answer holds: its last fenced block, else what follows its `ANSWER:` line, else the whole text. A
 * document is a whole file, so a fence is read as the file it holds, never trimmed to one line.
 */
export function codeIn(text) {
    const t = String(text ?? '').replace(/^[\s\S]*<\/think>/i, '');
    const fenced = [...t.matchAll(/```[a-z]*[ \t]*\r?\n([\s\S]*?)```/gi)].pop();
    if (fenced) return fenced[1].trim();
    const marked = [...t.matchAll(/\banswer[*_]*\s*:[*_]*\s*([\s\S]+)$/gim)].pop();
    return (marked ? marked[1] : t).trim();
}

/**
 * Whether a document read from code says what a `document` check expects. An object matches by its fields; a list of
 * objects that each name an `id` matches by id in any order, because a document's lists are keyed (a channel written
 * second is the same channel); any other list matches in order.
 */
export function holdsDocument(want, got) {
    if (Array.isArray(want)) {
        if (!Array.isArray(got)) return false;
        if (want.every(w => w && typeof w === 'object' && typeof w.id === 'string'))
            return want.every(w => got.some(g => g && typeof g === 'object' && g.id === w.id && holdsDocument(w, g)));
        return want.length === got.length && want.every((v, i) => holdsDocument(v, got[i]));
    }
    if (want && typeof want === 'object') return !!got && typeof got === 'object' && !Array.isArray(got) && Object.entries(want).every(([k, v]) => holdsDocument(v, got[k]));
    return typeof want === 'string' && typeof got === 'string' ? norm(want) === norm(got) : want === got;
}

/**
 * The score of an answer whose case's check is a `document` (docs/scouts.md § scoring, a document check): the
 * answer's code is read by the document's own reader — `read(path, source)` gives the document that file declares, and
 * throws when the reader refuses it — and the document is held to the check's `expect`. The reader runs in the code
 * sandbox: the code is the model's, and nothing it wrote runs on this computer.
 */
export async function documentScore(check, text, read) {
    const { as, expect } = check.document;
    const code = codeIn(text);
    if (!code) return { score: 0, by: 'document' };
    let doc;
    try {
        doc = await read(as, code);
    } catch {
        return { score: 0, by: 'document' };
    }
    if (doc === null || doc === undefined) return { score: 0, by: 'document' };
    return { score: expect === undefined || holdsDocument(expect, doc) ? 1 : 0, by: 'document' };
}

/** The kinds of file a `kernel` check measures, by the end of its name: a solid, or a circuit's schematic. */
export const KERNEL_FILE = /\.(3d|sch)\.(?:[jt]sx|py|rs)$/i;

/**
 * The through holes of one body of the 3D kernel's observation (`threed observe`): its genus, by the Euler–Poincaré
 * formula of one closed shell, V − E + F − (L − F) = 2(1 − G). A face's loops are its edges joined where they share a
 * vertex. A blind hole or a pocket does not change the genus, so it is not counted.
 */
export function throughHolesOf(body) {
    const edges = body.edges ?? [], faces = body.faces ?? [];
    let loops = 0;
    for (const f of faces) {
        const parent = new Map();
        const find = v => { while (parent.get(v) !== v) v = parent.get(v); return v; };
        let lone = 0;
        for (const e of f.edges ?? []) {
            const vs = edges[e]?.vertices ?? [];
            if (!vs.length) { lone++; continue; }
            for (const v of vs) if (!parent.has(v)) parent.set(v, v);
            for (const v of vs.slice(1)) parent.set(find(v), find(vs[0]));
        }
        loops += lone + new Set([...parent.keys()].map(find)).size;
    }
    const chi = (body.vertices ?? []).length - edges.length + 2 * faces.length - loops;
    return Math.max(0, Math.round(1 - chi / 2));
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit3 = a => { const n = Math.hypot(...a) || 1; return a.map(x => x / n); };
/** How far point `p` is from the line through `at` along unit `dir`. */
const offAxis = (p, at, dir) => { const d = sub3(p, at), t = dot3(d, dir); return Math.hypot(d[0] - t * dir[0], d[1] - t * dir[1], d[2] - t * dir[2]); };
/** The points an edge of the observation passes through: its polyline, else its ends and midpoint. */
function edgePoints(e) {
    const p = e?.polyline;
    if (Array.isArray(p) && p.length >= 3 && typeof p[0] === 'number') return Array.from({ length: Math.floor(p.length / 3) }, (_, i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]]);
    return [e?.curve?.start, e?.curve?.end, e?.midpoint].filter(Array.isArray);
}

/**
 * The round holes of one body of the 3D kernel's observation (`threed observe`), read from its B-rep alone: what the
 * part is, never what its code meant. A hole is a whole concave round face (the faces of one cylinder that its seam
 * splits are one), as the holes check reads it (3d-core design-checks). Its diameter is its circles' radius × 2, its
 * axis their normal, its depth its span along the axis. Each end is read from the flat face that meets its circle:
 *   - a face inside the circle (a blind hole's floor, a counterbore's step, a boss's top) is a floor when its outward
 *     normal faces into the round's span, a boss's top when it faces away;
 *   - a face outside it (a hole's mouth, a boss's foot) is a mouth when it faces away from the span, a foot when it
 *     faces into it;
 *   - a cone inside the circle is a drill point's floor when the other end says the round is a hole;
 *   - any other end (a hole that breaks out into a round or a slanted face) is open and says nothing.
 * A hole with no floor is `through`. A round face whose ends disagree or say nothing is `unread`, with the reason; so
 * is a round face that no circle bounds (a cross hole in a shaft).
 */
export function roundHolesOf(body) {
    const faces = body.faces ?? [], edges = body.edges ?? [];
    const circleOf = i => (edges[i]?.curve?.type === 'circle' ? edges[i].curve : null);
    const rounds = [], unread = [];
    for (const f of faces) {
        if (f.type !== 'cylinder') continue;
        const c = (f.edges ?? []).map(circleOf).find(Boolean);
        if (!c) { unread.push({ body: body.id, faces: [f.index], why: 'no circle bounds it' }); continue; }
        const dir = unit3(c.normal), r = c.radius;
        let lo = Infinity, hi = -Infinity;
        for (const e of f.edges ?? []) for (const p of edgePoints(edges[e])) { const t = dot3(sub3(p, c.center), dir); lo = Math.min(lo, t); hi = Math.max(hi, t); }
        const same = rounds.find(o => Math.abs(o.r - r) <= 1e-4 && Math.abs(dot3(o.dir, dir)) > 0.99999 && offAxis(c.center, o.at, o.dir) <= 1e-3);
        if (same) {
            const shift = dot3(sub3(c.center, same.at), same.dir), s = Math.sign(dot3(dir, same.dir));
            same.faces.push(f.index);
            same.area += f.area ?? 0;
            same.lo = Math.min(same.lo, shift + s * lo, shift + s * hi);
            same.hi = Math.max(same.hi, shift + s * lo, shift + s * hi);
        }
        else rounds.push({ faces: [f.index], at: c.center, dir, r, lo, hi, area: f.area ?? 0 });
    }
    const holes = [];
    for (const g of rounds) {
        const length = g.hi - g.lo;
        // A part of a round (a fillet, a slot's end) is not a hole.
        if (!(length > 1e-6) || g.area < 0.99 * 2 * Math.PI * g.r * length) continue;
        const own = new Set(g.faces);
        const ring = g.faces.flatMap(i => faces[i]?.edges ?? []).filter(i => circleOf(i));
        const ends = [{ t: g.lo, d: g.dir }, { t: g.hi, d: g.dir.map(x => -x) }].map(({ t, d }) => {
            const circles = ring.filter(i => Math.abs(dot3(sub3(circleOf(i).center, g.at), g.dir) - t) <= 1e-3);
            let vote = null, floor = false;
            for (const F of faces) {
                if (own.has(F.index) || !(F.edges ?? []).some(i => circles.includes(i))) continue;
                const inside = (F.edges ?? []).every(i => edgePoints(edges[i]).every(p => offAxis(p, g.at, g.dir) <= g.r + 1e-3));
                if (F.type === 'plane' && Math.abs(dot3(unit3(F.normal), g.dir)) > 0.999) {
                    const facing = dot3(F.normal, d) > 0;
                    vote = inside ? facing : !facing;
                    floor = floor || (inside && facing);
                }
                else if (F.type === 'cone' && inside) floor = true;
            }
            return { point: g.at.map((x, k) => x + t * g.dir[k]), d, vote, floor };
        });
        const votes = ends.map(e => e.vote).filter(v => v !== null);
        if (!votes.length || votes.some(v => v !== votes[0])) {
            unread.push({ body: body.id, faces: g.faces, diameter: 2 * g.r, why: votes.length ? 'its ends disagree whether it is a hole or a boss' : 'no flat face across its axis meets either end' });
            continue;
        }
        if (!votes[0]) continue;
        // A blind hole's axis runs from its mouth into the material.
        const mouth = ends[0].floor ? ends[1] : ends[0];
        holes.push({ body: body.id, faces: g.faces, diameter: 2 * g.r, through: !ends[0].floor && !ends[1].floor, depth: length, at: mouth.point, axis: mouth.d });
    }
    return { holes, unread };
}

/**
 * What the kernel measured of a solid, from `threed observe`'s answer: its bodies, their volume (mm³), the size of
 * the box that holds them all ([x, y, z] mm), their through holes (by genus), each round hole (`roundHoles`) and the
 * round faces it could not read (`unread`). With `threed interference`'s report (asked with a clearance larger than
 * the part): `gap`, the smallest distance between two bodies (null for one body), and `clashes`, the pairs that share
 * volume.
 */
export function solidMeasures(observation, interference = null) {
    const bodies = observation?.bodies ?? [];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of bodies) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.bounds.min[i]); hi[i] = Math.max(hi[i], b.bounds.max[i]); }
    const read = bodies.map(roundHolesOf);
    const close = (interference?.close ?? []).map(c => c.distance).filter(Number.isFinite);
    const clashes = interference?.clashes?.length ?? 0;
    return {
        bodies: bodies.length,
        volume: bodies.reduce((s, b) => s + (b.mass?.volume ?? 0), 0),
        bbox: bodies.length ? hi.map((h, i) => h - lo[i]) : [0, 0, 0],
        holes: bodies.reduce((s, b) => s + throughHolesOf(b), 0),
        roundHoles: read.flatMap(r => r.holes),
        unread: read.flatMap(r => r.unread),
        gap: bodies.length < 2 || !interference ? null : clashes ? 0 : close.length ? Math.min(...close) : null,
        clashes,
        pairs: [...(interference?.close ?? []).map(c => pairOf(c, c.distance)), ...(interference?.clashes ?? []).map(c => pairOf(c, 0))],
    };
}

/** A pair of bodies from `threed interference`, each by the names it goes by (its id and its name), and how far apart they are. */
const pairOf = (c, distance) => ({ names: [c.a, c.b].map(x => [x?.id, x?.name].filter(n => typeof n === 'string')), distance });

/** How far a flat face's plane may be from a face selector's point, mm. */
const FACE_REACH = 1;

/**
 * The flat face a selector names, in the kernel's observation: a spec's way of naming a wall or a step, as a PMI anchor
 * names a face (docs/engineering.md § a part against its spec). `{ body?, at, normal? }`: of the planar faces of the body
 * (any body when not said, by its id or name) that face along `normal` (their outward normal, when said), the one whose
 * plane passes nearest the point `at`, within {@link FACE_REACH}; where two lie as near (coplanar faces) the one whose centre
 * is nearer. → `{ body, index }` (the body's id in the build and the face's index, as `threed measure` names them), or null.
 */
export function pickFace(observation, { body, at, normal }) {
    const want = normal ? unit3(normal) : null;
    let best = null;
    for (const b of observation?.bodies ?? []) {
        if (body !== undefined && ![b.id, b.declaredId, b.name].includes(body)) continue;
        for (const f of b.faces ?? []) {
            if (f.type !== 'plane' || !f.normal || !f.center) continue;
            const n = unit3(f.normal);
            if (want && dot3(n, want) < 0.999) continue;
            const off = Math.abs(dot3(n, sub3(at, f.center)));
            if (off > FACE_REACH) continue;
            const near = Math.hypot(...sub3(at, f.center));
            if (!best || off < best.off - 1e-6 || (Math.abs(off - best.off) <= 1e-6 && near < best.near)) best = { body: b.id, index: f.index, off, near };
        }
    }
    return best && { body: best.body, index: best.index };
}

/** A spec with every `{ nominal, class }` size given its deviations at the nominal, by `classes(name, size)` → `{ upper, lower }` or `{ error }`. */
function withClasses(value, classes) {
    if (Array.isArray(value)) return value.map(v => withClasses(v, classes));
    if (!value || typeof value !== 'object') return value;
    if (typeof value.class === 'string' && typeof value.nominal === 'number') {
        const d = classes?.(value.class, value.nominal);
        if (!d || d.error) throw new Error(`the tolerance class ${value.class} at ${value.nominal} mm: ${d?.error ?? 'no resolver of classes was given'}`);
        return { nominal: value.nominal, upper: d.upper, lower: d.lower, class: value.class };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withClasses(v, classes)]));
}

/**
 * What the netlist says of a circuit, from `sch_netlist`'s answer: its parts (a power symbol, `#PWR1`, is not a part),
 * its nets, and the net each pin is on (`R1.2` → `OUT`); a pin wired to nothing is on no net.
 */
export function circuitMeasures(netlist) {
    const pins = {};
    for (const n of netlist?.nets ?? []) for (const t of n.terminals ?? []) pins[`${t.ref}.${t.pin}`] = n.name;
    return { parts: (netlist?.parts ?? []).filter(p => !String(p.ref).startsWith('#')).length, nets: (netlist?.nets ?? []).length, pins };
}

/**
 * A measure a spec allows, and whether `have` is in it. `want` is a number (held within `share` of itself), the
 * deviations a dimension's tolerance states (`{ nominal, upper, lower }`, signed mm, as 3d-core `DimensionTolerance`
 * writes them; an ISO 286 class is written as its deviations at the size), or a range (`{ min, max }`, either one).
 */
function allows(want, have, share) {
    const ok = Number.isFinite(have);
    if (typeof want === 'number') return { pass: ok && Math.abs(have - want) <= Math.max(Math.abs(want) * share, 1e-6), want: `${want} ±${+(share * 100).toFixed(3)}%` };
    if (want.nominal !== undefined) {
        const up = want.upper ?? 0, down = want.lower ?? 0, sign = x => (x >= 0 ? `+${x}` : `${x}`);
        return { pass: ok && have >= want.nominal + down - 1e-9 && have <= want.nominal + up + 1e-9, want: `${want.nominal}${want.class ? ` ${want.class}` : ''} ${sign(up)}/${sign(down)}` };
    }
    return { pass: ok && (want.min === undefined || have >= want.min - 1e-9) && (want.max === undefined || have <= want.max + 1e-9), want: `${want.min ?? '…'} to ${want.max ?? '…'}` };
}
const nominalOf = w => (typeof w === 'number' ? w : w.nominal ?? w.min ?? w.max ?? 0);
const round4 = x => (Number.isFinite(x) ? +x.toFixed(4) : x);

/**
 * Each measure a `kernel` check expects, held against what the kernel measured: `[{ measure, want, got, pass }]`, one
 * line for each thing a person would check by hand. A solid: `bodies` and through `holes` (a count, by genus) exactly;
 * `volume`, `mass` and each side of `bbox` within their tolerance (a number within `tolerance`, a share, 1% when the
 * check names none; the sides in any order unless `oriented`). `holes` as a list of groups (`{ count, diameter,
 * through?, depth?, axis?, at?, position? }`): a group's holes are the round holes of that diameter, through or blind,
 * depth and axis; each point of `at` has one whose axis passes within `position` (0.1 mm) of it; and no hole is left
 * that no group asks for. `mass` (grams) is the volume × the `density` (g/cm³) the spec states. `gap` is the smallest
 * distance between two bodies, with no two bodies sharing volume; `gaps` asks it of each named pair (`{ between: [a, b],
 * gap }`, the bodies by id or name). `faces` (`{ name?, between: [face, face], distance }`, a face as {@link pickFace}
 * reads it) holds the distance the kernel measured between two named faces, `got.faces[n].distance` (`missing` says why
 * there is none). A size that is a class by name (`{ nominal: 30, class: 'H7' }`) is resolved by `classes(name, size)`,
 * which the caller gives (the ISO 286 tables are 3d-core's; this module imports nothing). A circuit: `parts` and `nets`
 * exactly, and each group of `connections` (pins as `R1.2`) on one net that no other group is on.
 */
export function measureVerdicts(spec, got, { tolerance = 0.01, oriented = false, classes } = {}) {
    const expect = withClasses(spec, classes);
    const out = [];
    const line = (measure, want, have, pass) => out.push({ measure, want, got: Array.isArray(have) ? have.map(round4) : round4(have), pass });
    for (const k of ['bodies', 'parts', 'nets']) if (expect[k] !== undefined) line(k, expect[k], got[k], got[k] === expect[k]);
    if (typeof expect.holes === 'number') line('through holes', expect.holes, got.holes, got.holes === expect.holes);
    if (expect.volume !== undefined) { const a = allows(expect.volume, got.volume, tolerance); line('volume mm³', a.want, got.volume, a.pass); }
    if (expect.mass !== undefined) {
        const grams = got.volume * expect.mass.density / 1000;
        const a = allows(expect.mass, grams, tolerance);
        line(`mass g at ${expect.mass.density} g/cm³`, a.want, grams, a.pass);
    }
    if (expect.bbox !== undefined) {
        const want = oriented ? expect.bbox : [...expect.bbox].sort((a, b) => nominalOf(a) - nominalOf(b));
        const have = oriented ? got.bbox : [...got.bbox].sort((a, b) => a - b);
        want.forEach((w, i) => { const a = allows(w, have[i], tolerance); line(oriented ? `size ${'xyz'[i]}` : `size ${i + 1} of 3, smallest first`, a.want, have[i], a.pass); });
    }
    if (Array.isArray(expect.holes)) {
        const pool = [...(got.roundHoles ?? [])];
        expect.holes.forEach((h, n) => {
            const name = `holes[${n}] Ø${nominalOf(h.diameter)} ${h.through === true ? 'through' : h.through === false ? `blind${h.depth !== undefined ? ` ${nominalOf(h.depth)} deep` : ''}` : ''}`.trim();
            const fits = x => allows(h.diameter, x.diameter, tolerance).pass && (h.through === undefined || x.through === h.through)
                && (h.depth === undefined || allows(h.depth, x.depth, tolerance).pass) && (!h.axis || Math.abs(dot3(unit3(h.axis), x.axis)) > 0.9998);
            const found = pool.filter(fits);
            for (const p of h.at ?? []) {
                const at = found.find(x => offAxis(p, x.at, x.axis) <= (h.position ?? 0.1));
                line(`${name} at [${p.map(round4).join(', ')}]`, 'a hole', at ? at.at : 'none', !!at);
            }
            line(`${name} count`, h.count, found.length, found.length === h.count);
            for (const x of found) pool.splice(pool.indexOf(x), 1);
        });
        line('no other hole', 'none', pool.map(x => `Ø${round4(x.diameter)} ${x.through ? 'through' : `blind ${round4(x.depth)}`}`), pool.length === 0);
    }
    if (expect.gap !== undefined) {
        const a = allows(expect.gap, got.gap, tolerance);
        line('smallest gap between bodies mm', a.want, got.gap, a.pass && !got.clashes);
    }
    (expect.gaps ?? []).forEach(({ between, gap }) => {
        const pair = (got.pairs ?? []).find(p => between.every(n => p.names.some(side => side.includes(n))) && p.names.every(side => side.some(n => between.includes(n))));
        const a = allows(gap, pair?.distance, tolerance);
        line(`gap ${between.join(' to ')} mm`, a.want, pair ? pair.distance : 'not measured', a.pass);
    });
    (expect.faces ?? []).forEach((f, n) => {
        const have = got.faces?.[n];
        const a = allows(f.distance, have?.distance, tolerance);
        line(`distance ${f.name ?? `faces[${n}]`} mm`, a.want, have?.distance ?? have?.missing ?? 'not measured', a.pass);
    });
    if (expect.connections !== undefined) {
        const nets = expect.connections.map(group => new Set(group.map(p => got.pins?.[p] ?? null)));
        const names = nets.map(s => [...s][0]);
        line('connections', expect.connections, names, !nets.some(s => s.size !== 1 || s.has(null)) && new Set(names).size === names.length);
    }
    return out;
}

/** Whether a kernel's measures hold everything a `kernel` check expects ({@link measureVerdicts}). */
export function holdsMeasures(expect, got, options = {}) {
    return measureVerdicts(expect, got, options).every(v => v.pass);
}

/**
 * The score of an answer whose case's check is a `kernel` (docs/scouts.md § scoring, a kernel check): the answer's
 * code is the file `as` names, and `measure(path, source)` gives what the kernel measured of it — `threed observe` of a
 * `.3d.tsx`, the netlist of a `.sch.tsx` — or throws when the file does not build. The measures are held to `expect`.
 */
export async function kernelScore(check, text, measure, { classes } = {}) {
    const { as, expect, tolerance, oriented } = check.kernel;
    const code = codeIn(text);
    if (!code) return { score: 0, by: 'kernel' };
    let got;
    try {
        got = await measure(as, code, expect);
    } catch {
        return { score: 0, by: 'kernel' };
    }
    if (!got) return { score: 0, by: 'kernel' };
    return { score: holdsMeasures(expect, got, { tolerance, oriented, classes }) ? 1 : 0, by: 'kernel' };
}

/**
 * The score of an answer by its case's check: 1 or 0, with the check's kind. `tools` are the tool calls the model made,
 * in order (`[{ name, args }]`), for a `tool` check.
 */
export function scoreCheck(check, text, { tools = [] } = {}) {
    // A document check needs the reader, which runs the answer in the sandbox: `documentScore` is its scorer.
    if (check.document !== undefined) throw new Error('a document check is scored by documentScore, which reads the answer in the code sandbox');
    if (check.kernel !== undefined) throw new Error('a kernel check is scored by kernelScore, which builds the answer in the kernel');
    if (check.tool !== undefined) return { score: tools[0]?.name === check.tool ? 1 : 0, by: 'tool' };
    const answer = finalAnswer(text);
    if (check.letter !== undefined) {
        const m = answer.toUpperCase().match(/\b([A-Z])\b/);
        return { score: m?.[1] === check.letter ? 1 : 0, by: 'letter' };
    }
    if (check.literal !== undefined) return { score: literalOf(answer) === literalOf(check.literal) ? 1 : 0, by: 'literal' };
    if (check.exact !== undefined) return { score: norm(answer) === norm(check.exact) ? 1 : 0, by: 'exact' };
    if (check.oneOf) return { score: check.oneOf.some(o => norm(o) === norm(answer)) ? 1 : 0, by: 'oneOf' };
    if (check.number !== undefined) {
        const n = numberIn(answer);
        const tol = check.tolerance ?? Math.abs(check.number) * 1e-9;
        return { score: n !== null && Math.abs(n - check.number) <= tol ? 1 : 0, by: 'number' };
    }
    if (check.contains) return { score: check.contains.every(p => norm(text).includes(norm(p))) ? 1 : 0, by: 'contains' };
    if (check.regex) return { score: new RegExp(check.regex, 'i').test(String(text)) ? 1 : 0, by: 'regex' };
    if (check.json) return { score: holds(check.json, jsonIn(text)) ? 1 : 0, by: 'json' };
    if (check.program !== undefined) {
        const { data, tolerance = 1e-6 } = check.program;
        const f = parseProgram(programText(text));
        if (!f) return { score: 0, by: 'program' };
        const ok = data.every(([x, y]) => { const v = f(x); return Number.isFinite(v) && Math.abs(v - y) <= tolerance; });
        return { score: ok ? 1 : 0, by: 'program' };
    }
    throw new Error('a check names one of exact, oneOf, number, contains, regex, json, letter, literal, tool, program, document, kernel');
}

/**
 * What a case's tool answers to a call: the first of its `results` whose `when` holds of the arguments (each argument
 * contains the text, case ignored), else "unknown". No tool runs: the case is the world the model acts in.
 */
export function toolResult(tool, args) {
    const a = args && typeof args === 'object' ? args : {};
    const hit = (tool?.results ?? []).find(r => Object.entries(r.when ?? {}).every(([k, v]) => String(a[k] ?? '').toLowerCase().includes(String(v).toLowerCase())));
    return hit ? hit.result : 'unknown';
}

/** The prompt a judge is asked, and how its answer is read: a score of 0 to 10 on the last line. */
export function judgePrompt(c, answer) {
    return [
        'You grade one answer against a rubric. Read the task, the rubric and the answer.',
        `TASK:\n${c.prompt}`,
        `RUBRIC:\n${c.rubric}`,
        `ANSWER:\n${String(answer).slice(0, 12000)}`,
        'Reply with one short reason, then a last line "SCORE: n" where n is 0 (fails the rubric) to 10 (meets all of it).',
    ].join('\n\n');
}
export function judgeScore(text) {
    const m = [...String(text ?? '').matchAll(/score\s*:\s*(\d+(?:\.\d+)?)/gi)].pop();
    if (!m) return null;
    const n = Number(m[1]);
    return n >= 0 && n <= 10 ? n / 10 : null;
}

/** The list cost of a call in USD from a catalog row's prices a million tokens, or null when the row gives none. */
export function costOf(usage, row) {
    if (!row || row.inputUsdPerMtok == null || row.outputUsdPerMtok == null) return null;
    const cached = usage.cachedInputTokens ?? 0;
    const cachedPrice = row.cachedInputUsdPerMtok ?? row.inputUsdPerMtok;
    return ((usage.inputTokens - cached) * row.inputUsdPerMtok + cached * cachedPrice + usage.outputTokens * row.outputUsdPerMtok) / 1e6;
}

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export function quantile(xs, q) {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/**
 * Per case, one configuration's values on the four axes, from its calls (`scout.call` data): quality is the mean score
 * ×100, cost the mean USD, latency the mean total ms, reliability 100 when every repeat passed, else 0. A case with a
 * failed call counts its score as 0 (an error is a wrong answer for the task) and its cost and latency as measured.
 */
export function caseValues(calls) {
    const by = new Map();
    for (const c of calls) {
        if (!by.has(c.case)) by.set(c.case, []);
        by.get(c.case).push(c);
    }
    const out = new Map();
    for (const [id, cs] of by) {
        const scores = cs.map(c => (c.error ? 0 : c.score ?? 0));
        const costs = cs.map(c => c.usd).filter(v => typeof v === 'number');
        const times = cs.map(c => c.totalMs).filter(v => typeof v === 'number');
        out.set(id, {
            quality: 100 * mean(scores),
            cost: costs.length === cs.length ? mean(costs) : null,
            latency: times.length ? mean(times) : null,
            reliability: scores.every(s => s >= PASS) ? 100 : 0,
        });
    }
    return out;
}

/** A paired bootstrap of the mean difference: `{ delta, lo, hi, p }`, p the share of resamples on the other side of 0. */
export function pairedBootstrap(diffs, { resamples, level, rand }) {
    const n = diffs.length;
    const delta = mean(diffs);
    if (!n) return { delta: null, lo: null, hi: null, p: null };
    const means = new Float64Array(resamples);
    for (let r = 0; r < resamples; r++) {
        let s = 0;
        for (let i = 0; i < n; i++) s += diffs[Math.floor(rand() * n)];
        means[r] = s / n;
    }
    means.sort();
    const a = (1 - level) / 2;
    const at = q => means[Math.min(resamples - 1, Math.max(0, Math.round(q * (resamples - 1))))];
    const below = means.filter(m => m <= 0).length / resamples, above = means.filter(m => m >= 0).length / resamples;
    return { delta, lo: at(a), hi: at(1 - a), p: Math.min(1, 2 * Math.min(below, above)) };
}

/** Holm's step-down levels: for p-values in any order, the alpha each must be under, in the same order. */
export function holmLevels(ps, alpha) {
    const order = ps.map((p, i) => [p ?? 1, i]).sort((a, b) => a[0] - b[0]);
    const levels = new Array(ps.length);
    order.forEach(([, i], rank) => { levels[i] = alpha / (ps.length - rank); });
    return levels;
}

/**
 * The gate a configuration fails on a workload, or null: a need its catalog row does not meet, or too many errors.
 * `row` is the catalog's (`toolUse`, `structuredOut`, `inModalities`, `contextTokens`); null when the model is not in
 * the catalog, which leaves the needs unknown and so failed.
 */
export function gateOf(workload, row, calls, s, conf = null) {
    // A CLI harness brings its own tools and offers none of a case's: a case with tools cannot be put to it.
    if (conf?.harness && conf.harness !== 'api' && workload.cases.some(c => c.tools)) return `harness: ${conf.harness} offers its own tools, not the case's`;
    for (const need of workload.needs ?? []) {
        const met = need === 'tools' ? row?.toolUse : need === 'structured' ? row?.structuredOut : need === 'image' ? row?.inModalities?.includes('image') : false;
        if (met !== true) return `${need}: ${row ? 'the catalog row does not offer it' : 'the model is not in the catalog'}`;
    }
    if (workload.context && !(row?.contextTokens >= workload.context)) return `context: ${row?.contextTokens ?? 'unknown'} tokens, the workload needs ${workload.context}`;
    const errors = calls.filter(c => c.error).length;
    if (calls.length >= s.minCalls && errors / calls.length > s.errorFloor) return `errors: ${errors} of ${calls.length} calls (above ${s.errorFloor * 100}%)`;
    return null;
}

/**
 * The comparisons of a run: each candidate configuration against the incumbent on each workload, on the cases both
 * have calls for. `calls` are the run's `scout.call` data; `rows` the catalog rows by model id. Each comparison is
 * `{ workload, candidate, incumbent, cases, verdict, axes, reason }` with the intervals at Holm's level.
 */
export function decide(doc, calls, rows = {}) {
    const s = settingsOf(doc);
    const inc = incumbentOf(doc);
    const pending = [];
    for (const w of doc.workloads) {
        const of = conf => calls.filter(c => c.workload === w.id && c.configuration === conf.id);
        const incCalls = of(inc);
        const incGate = gateOf(w, rows[inc.model] ?? null, incCalls, s, inc);
        for (const cand of doc.configurations.filter(c => c.id !== inc.id)) {
            const candCalls = of(cand);
            const a = caseValues(candCalls), b = caseValues(incCalls);
            const shared = [...a.keys()].filter(id => b.has(id)).sort();
            const base = { workload: w.id, candidate: cand.id, incumbent: inc.id, cases: shared.length };
            const gate = gateOf(w, rows[cand.model] ?? null, candCalls, s, cand);
            if (gate || incGate) {
                pending.push({ ...base, verdict: 'not-comparable', axes: {}, reason: gate ? `${cand.id}: ${gate}` : `${inc.id}: ${incGate}` });
                continue;
            }
            const axes = {};
            for (const axis of AXES) {
                const pairs = shared.map(id => [a.get(id)[axis], b.get(id)[axis]]).filter(([x, y]) => x !== null && y !== null);
                axes[axis] = { candidate: mean(pairs.map(p => p[0])), incumbent: mean(pairs.map(p => p[1])), diffs: pairs.map(([x, y]) => x - y) };
            }
            pending.push({ ...base, axes, verdict: null, reason: null });
        }
    }
    // One family of tests: every axis of every comparison of the run, corrected together.
    const tests = pending.flatMap((c, ci) => (c.verdict ? [] : AXES.filter(x => c.axes[x].diffs.length).map(axis => ({ ci, axis }))));
    const firstPass = tests.map(({ ci, axis }) => pairedBootstrap(pending[ci].axes[axis].diffs, { resamples: Math.min(2000, s.resamples), level: 1 - s.alpha, rand: random(s.seed + hash(`${ci}:${axis}`)) }).p);
    const levels = holmLevels(firstPass, s.alpha);
    tests.forEach(({ ci, axis }, i) => {
        const ax = pending[ci].axes[axis];
        const b = pairedBootstrap(ax.diffs, { resamples: s.resamples, level: 1 - levels[i], rand: random(s.seed + hash(`${ci}:${axis}`)) });
        pending[ci].axes[axis] = { candidate: ax.candidate, incumbent: ax.incumbent, delta: b.delta, lo: b.lo, hi: b.hi, p: b.p, level: 1 - levels[i], n: ax.diffs.length };
    });
    return pending.map(c => {
        if (c.verdict) return c;
        const v = verdictOf(c, s);
        // Too few cases decide nothing, however clear the intervals look: a few all-equal scores give an interval of 0.
        if (c.cases < s.minCases && v.verdict !== 'undecided') return { ...c, verdict: 'undecided', reason: `${c.cases} cases, fewer than the ${s.minCases} a verdict needs (it would be: ${v.verdict})` };
        return { ...c, ...v };
    });
}

/** Better, worse or within the margin, for one axis's interval (a lower cost or latency is better). */
export function callOf(axis, ax, s) {
    if (ax.delta === null || ax.delta === undefined) return 'unknown';
    const sign = LOWER.has(axis) ? -1 : 1;
    // The margin: points of 100 for quality and reliability; a share of the incumbent's mean for cost and latency.
    const m = LOWER.has(axis) ? s.relativeMargin * Math.abs(ax.incumbent ?? 0) : s.margin;
    const [lo, hi] = sign > 0 ? [ax.lo, ax.hi] : [-ax.hi, -ax.lo];
    // In order: clear of 0 on the good side; within the margin both ways; not worse than the margin; clear of 0 on
    // the bad side (and past the margin, or it would be the same); not better than the margin.
    if (lo > 0) return 'better';
    if (lo >= -m && hi <= m) return 'same';
    if (lo >= -m) return 'not-worse';
    if (hi < 0) return 'worse';
    if (hi <= m) return 'not-better';
    return 'unclear';
}

function verdictOf(c, s) {
    const calls = {};
    for (const axis of AXES) {
        calls[axis] = callOf(axis, c.axes[axis], s);
        c.axes[axis].call = calls[axis];
    }
    const known = AXES.filter(x => calls[x] !== 'unknown');
    const good = x => ['better', 'same', 'not-worse'].includes(calls[x]);
    const bad = x => ['worse', 'same', 'not-better'].includes(calls[x]);
    const better = known.filter(x => calls[x] === 'better'), worse = known.filter(x => calls[x] === 'worse');
    const unknown = AXES.filter(x => calls[x] === 'unknown');
    const note = unknown.length ? ` (${unknown.join(', ')} not measured)` : '';
    if (better.length && known.every(good)) return { verdict: 'dominates', reason: `better on ${better.join(', ')}; no axis worse beyond its margin${note}` };
    if (worse.length && known.every(bad)) return { verdict: 'dominated', reason: `worse on ${worse.join(', ')}; no axis better${note}` };
    if (better.length && worse.length) return { verdict: 'frontier', reason: `better on ${better.join(', ')}, worse on ${worse.join(', ')}: the owner chooses the trade${note}` };
    if (known.length && known.every(x => calls[x] === 'same')) return { verdict: 'equivalent', reason: `every axis within its margin${note}` };
    const open = known.filter(x => ['unclear', 'not-worse', 'not-better'].includes(calls[x]));
    return { verdict: 'undecided', reason: `${c.cases} cases do not decide ${open.join(', ') || 'any axis'}${note}` };
}

/**
 * The next size of a workload whose comparisons are undecided: double its cases, up to the cases it has and
 * `maxCases`; null when it cannot grow (docs/scouts.md: start at 50, double to 400).
 */
export function grownSize(doc, workload, size) {
    const s = settingsOf(doc);
    const most = Math.min(workload.cases.length, s.maxCases);
    return size >= most ? null : Math.min(most, size * 2);
}

/** The judges of a configuration's answers: the first two of the panel from another family than its own (familyOf). */
export const panelOf = (doc, conf) => doc.judges.filter(j => familyOf(j.model) !== familyOf(conf.model)).slice(0, 2);

/** When a run started, from its id (`2026-10-15T08-38-35Z`, the runner's): ms since the epoch, or null. */
export function runTime(run) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/.exec(String(run ?? ''));
    return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null;
}

/**
 * What one configuration is across runs: the model, the harness, the effort sent and its instructions' hash. A
 * configuration's id is a name in one file; two runs of the same thing match by this, whatever the file calls it.
 */
export const configurationKey = c => [c.model, c.harness ?? 'api', c.effort ?? '', c.instructions ?? ''].join('|');

/**
 * Regression monitoring (`scout.regression`, docs/scouts.md § regressions): each configuration of a run against its
 * own baseline, its calls in the earlier runs of the same comparison within `baselineDays` (30) before it, on the cases
 * both have. The same paired bootstrap and margins as the dominance test, corrected by Holm across every axis of every
 * pair; an axis called `worse` is a regression. Fewer than `minCases` shared cases decide nothing (`undecided`).
 * `calls` are `scout.call` data of every run (each with its `run`); `run` the run to judge.
 * → `[{ configuration, key, model, workload, baselineRuns, cases, axes, verdict: regressed | held | undecided, reason }]`.
 */
export function regressions(doc, calls, run, { baselineDays = 30 } = {}) {
    const s = settingsOf(doc);
    const at = runTime(run);
    if (at === null) throw new Error(`${run} is not a run id of the runner`);
    const from = at - baselineDays * 86400000;
    const earlier = calls.filter(c => c.run !== run && runTime(c.run) !== null && runTime(c.run) >= from && runTime(c.run) < at);
    const now = calls.filter(c => c.run === run);
    const pending = [];
    const seen = new Set();
    for (const c of now) {
        const key = configurationKey(c);
        if (seen.has(`${key}#${c.workload}`)) continue;
        seen.add(`${key}#${c.workload}`);
        const mine = now.filter(x => x.workload === c.workload && configurationKey(x) === key);
        const base = earlier.filter(x => x.workload === c.workload && configurationKey(x) === key);
        const a = caseValues(mine), b = caseValues(base);
        const shared = [...a.keys()].filter(id => b.has(id)).sort();
        const out = { configuration: c.configuration, key, model: c.model, workload: c.workload, baselineRuns: [...new Set(base.map(x => x.run))].sort(), cases: shared.length, axes: {} };
        if (!base.length) {
            pending.push({ ...out, verdict: 'undecided', reason: `no run of this configuration in the ${baselineDays} days before` });
            continue;
        }
        for (const axis of AXES) {
            const pairs = shared.map(id => [a.get(id)[axis], b.get(id)[axis]]).filter(([x, y]) => x !== null && y !== null);
            out.axes[axis] = { candidate: mean(pairs.map(p => p[0])), incumbent: mean(pairs.map(p => p[1])), diffs: pairs.map(([x, y]) => x - y) };
        }
        pending.push(out);
    }
    const tests = pending.flatMap((c, ci) => (c.verdict ? [] : AXES.filter(x => c.axes[x].diffs.length).map(axis => ({ ci, axis }))));
    const seedOf = (ci, axis) => s.seed + hash(`regression:${pending[ci].key}:${pending[ci].workload}:${axis}`);
    const firstPass = tests.map(({ ci, axis }) => pairedBootstrap(pending[ci].axes[axis].diffs, { resamples: Math.min(2000, s.resamples), level: 1 - s.alpha, rand: random(seedOf(ci, axis)) }).p);
    const levels = holmLevels(firstPass, s.alpha);
    tests.forEach(({ ci, axis }, i) => {
        const ax = pending[ci].axes[axis];
        const b = pairedBootstrap(ax.diffs, { resamples: s.resamples, level: 1 - levels[i], rand: random(seedOf(ci, axis)) });
        const done = { now: ax.candidate, baseline: ax.incumbent, delta: b.delta, lo: b.lo, hi: b.hi, p: b.p, level: 1 - levels[i], n: ax.diffs.length };
        done.call = callOf(axis, { ...done, incumbent: ax.incumbent }, s);
        pending[ci].axes[axis] = done;
    });
    return pending.map((c) => {
        if (c.verdict) return c;
        for (const axis of AXES) if (Array.isArray(c.axes[axis]?.diffs)) delete c.axes[axis];
        if (c.cases < s.minCases) return { ...c, verdict: 'undecided', reason: `${c.cases} cases shared with the baseline, fewer than the ${s.minCases} a call needs` };
        const worse = AXES.filter(x => c.axes[x]?.call === 'worse');
        return worse.length
            ? { ...c, verdict: 'regressed', reason: `worse than its own baseline on ${worse.join(', ')}` }
            : { ...c, verdict: 'held', reason: 'no axis worse than its own baseline beyond its margin' };
    });
}

/** Mean, p50 and p95 of one configuration's calls on a workload: what a frontier plots. */
export function summaryOf(calls) {
    const ok = calls.filter(c => !c.error);
    const times = calls.map(c => c.totalMs).filter(Number.isFinite);
    const ttft = ok.map(c => c.ttftMs).filter(Number.isFinite);
    const usd = calls.map(c => c.usd).filter(Number.isFinite);
    return {
        calls: calls.length, errors: calls.length - ok.length,
        quality: ok.length ? 100 * mean(calls.map(c => (c.error ? 0 : c.score ?? 0))) : null,
        usd: usd.length ? usd.reduce((a, b) => a + b, 0) : null,
        usdPerCall: usd.length ? mean(usd) : null,
        p50Ms: quantile(times, 0.5), p95Ms: quantile(times, 0.95), p50TtftMs: quantile(ttft, 0.5),
        tokensOut: ok.reduce((a, c) => a + (c.outputTokens ?? 0), 0),
    };
}

/** Weeks of work an effort stands for, by the scale's convention (docs/scouts.md § replacement). */
export const EFFORT_WEEKS = Object.freeze({ S: 1, M: 4, L: 12, XL: 40 });

/**
 * The sums of a replacement-cost analysis, per layer and in all (docs/scouts.md § replacement): the `must` rows by
 * what we have, the weeks of work to build the missing ones (a partial one counts half), the USD a month and hours a
 * month to run them, and what is not stated (an effort, a cost or labour left out is counted, never taken as 0).
 */
export function replacementSums(doc) {
    const layer = (l) => {
        const must = l.capabilities.filter(c => c.need === 'must');
        const missing = must.filter(c => c.have !== 'built');
        const weeks = missing.reduce((a, c) => a + (c.effort ? EFFORT_WEEKS[c.effort] * (c.have === 'partial' ? 0.5 : 1) : 0), 0);
        return {
            title: l.title, kind: l.kind,
            capabilities: l.capabilities.length, must: must.length,
            built: must.filter(c => c.have === 'built').length, partial: must.filter(c => c.have === 'partial').length, none: must.filter(c => c.have === 'none').length,
            weeks, runUsdPerMonth: must.reduce((a, c) => a + (c.run ?? 0), 0), labourHoursPerMonth: must.reduce((a, c) => a + (c.labour ?? 0), 0),
            unstated: { effort: missing.filter(c => !c.effort).length, run: must.filter(c => c.run === undefined).length, labour: must.filter(c => c.labour === undefined).length },
            unsourced: l.capabilities.filter(c => !c.evidence?.length && !c.ref).length,
        };
    };
    const layers = doc.layers.map(layer);
    const sum = k => layers.reduce((a, l) => a + l[k], 0);
    const hidden = layers.filter(l => l.kind === 'invisible' || l.kind === 'operations');
    const missing = sum('partial') + sum('none');
    return {
        product: doc.product, asOf: doc.asOf, layers,
        total: {
            capabilities: sum('capabilities'), must: sum('must'), built: sum('built'), partial: sum('partial'), none: sum('none'),
            weeks: sum('weeks'), runUsdPerMonth: sum('runUsdPerMonth'), labourHoursPerMonth: sum('labourHoursPerMonth'),
            unstated: { effort: layers.reduce((a, l) => a + l.unstated.effort, 0), run: layers.reduce((a, l) => a + l.unstated.run, 0), labour: layers.reduce((a, l) => a + l.unstated.labour, 0) },
            unsourced: sum('unsourced'),
        },
        // "Feature parity is not operational parity": the share of the missing must rows that are invisible or operations.
        hiddenShare: missing ? hidden.reduce((a, l) => a + l.partial + l.none, 0) / missing : null,
        decision: doc.decision ?? null,
    };
}
