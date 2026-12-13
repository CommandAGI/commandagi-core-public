/**
 * What a milling program does to the stock and what it strikes (docs/devices.md § workholding): the twin's stock
 * removal and the admission gate's collision check, one model for both. Pure: no DOM, no network, no clock.
 *
 * A channel that runs G-code declares its `workholding` in the world (the unit's channel, `<unit channels>`): the stock
 * as a box, the clamps and fixtures as boxes, and the tool with its holder, all in the program's work frame (mm).
 *
 * The stock is a Z-dexel field: one column per cell of a grid over the stock's footprint, each holding the height of its
 * material's top. A 3-axis cutter comes down from above and cannot undercut, so the material left under every cell is
 * one column from the stock's bottom to a top that only falls: the field is exact for it to the cell size, its memory is
 * cells² and not cells³ as a voxel grid's is, and a cut's removed volume is a sum of column changes. A voxel model buys
 * undercuts, which only a machine that tilts the tool makes; that machine needs a dexel per direction (docs/next).
 *
 * The tool is a flat end mill: its cutter (Ø `diameter_mm`, `flute_mm` long from the tip), the shank above it (the same
 * diameter, to `length_mm` from the tip: the stick-out), and the holder (Ø `holder.diameter_mm`, `holder.length_mm`
 * long) above that. Along each move, in program order, before that move cuts:
 *   gouge    the cutter or the shank enters a clamp
 *   holder   the holder enters a clamp, or comes down onto the material left
 *   shank    material stands above the flutes where the cutter passes: the cut is deeper than the flutes are long
 *   rapid    a rapid (G0) would remove material: a rapid into the stock
 * A move whose start the program does not say (its first, from wherever the machine stands; the move after a G28, G30,
 * G53 or a change of offset) is not judged: the reader does not know its path (gcode.js, an unknown position).
 */
import { parseGcode } from './gcode.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
const box = b => b && vec3(b.min_mm) && vec3(b.max_mm) && b.min_mm.every((v, i) => v < b.max_mm[i]);
/** The coarsest grid the field takes, and the most cells: a finer cell is asked for by `cell_mm`. */
export const DEXEL_CELL_MM = 0.5;
const MAX_CELLS = 4_000_000;
/** How deep into a body a tool may come and not be said to strike it: under G-code's rounding of three decimals. */
const TOUCH_MM = 1e-3;
const WCS = /^G5(?:[4-9]|9\.[1-3])$/;

/** What is wrong with a channel's `workholding` (empty when nothing is). */
export function workholdingProblems(w) {
    if (!w || typeof w !== 'object' || Array.isArray(w))
        return ['workholding is { stock: { min_mm, max_mm }, clamps: [{ id, min_mm, max_mm }], tool: { diameter_mm, flute_mm, length_mm, holder: { diameter_mm, length_mm } }, frame?, cell_mm? }'];
    const out = [];
    if (w.frame !== undefined && !(typeof w.frame === 'string' && WCS.test(w.frame)))
        out.push('workholding.frame is the work coordinate system its boxes are in (G54 … G59.3)');
    if (!box(w.stock))
        out.push('workholding.stock is { min_mm: [x, y, z], max_mm: [x, y, z] }, its low corner below its high one');
    if (!Array.isArray(w.clamps) || !w.clamps.every(c => typeof c?.id === 'string' && c.id && box(c)))
        out.push('workholding.clamps lists each clamp or fixture as { id, min_mm: [x, y, z], max_mm: [x, y, z] }');
    else if (new Set(w.clamps.map(c => c.id)).size !== w.clamps.length)
        out.push('workholding.clamps: two clamps have one id');
    const t = w.tool;
    if (!(finite(t?.diameter_mm) && t.diameter_mm > 0 && finite(t.flute_mm) && t.flute_mm > 0 && finite(t.length_mm) && t.length_mm >= t.flute_mm))
        out.push('workholding.tool is { diameter_mm, flute_mm, length_mm (the stick-out from the holder, at least flute_mm), holder }');
    else if (!(finite(t.holder?.diameter_mm) && t.holder.diameter_mm > 0 && finite(t.holder.length_mm) && t.holder.length_mm > 0))
        out.push('workholding.tool.holder is { diameter_mm, length_mm }');
    if (w.cell_mm !== undefined && !(finite(w.cell_mm) && w.cell_mm > 0))
        out.push('workholding.cell_mm is the stock field\'s cell, above 0 mm');
    return out;
}

/** A stock field over `stock` ({ min_mm, max_mm }): every column full. → { min, cell, nx, ny, bottom, top: Float64Array } */
export function createStock(stock, { cellMm = DEXEL_CELL_MM } = {}) {
    const [x0, y0, z0] = stock.min_mm, [x1, y1, z1] = stock.max_mm;
    let cell = cellMm;
    while (Math.ceil((x1 - x0) / cell) * Math.ceil((y1 - y0) / cell) > MAX_CELLS)
        cell *= 2;
    const nx = Math.ceil((x1 - x0) / cell), ny = Math.ceil((y1 - y0) / cell);
    return { min: [x0, y0], max: [x1, y1], cell, nx, ny, bottom: z0, topZ: z1, top: new Float64Array(nx * ny).fill(z1) };
}
/** The material left, mm³. */
export function stockVolume(s) {
    let sum = 0;
    for (const z of s.top)
        sum += z - s.bottom;
    return sum * s.cell * s.cell;
}

/**
 * The columns a disc of radius `r` covers as its centre runs from a to b, each with the interval of the move that covers
 * it: f(i, t0, t1), t in [0, 1] along the move. A column is covered when its centre is within r of the disc's centre.
 */
function swept(s, a, b, r, f) {
    const lo = [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r], hi = [Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r];
    const i0 = Math.max(0, Math.floor((lo[0] - s.min[0]) / s.cell)), i1 = Math.min(s.nx - 1, Math.floor((hi[0] - s.min[0]) / s.cell));
    const j0 = Math.max(0, Math.floor((lo[1] - s.min[1]) / s.cell)), j1 = Math.min(s.ny - 1, Math.floor((hi[1] - s.min[1]) / s.cell));
    const vx = b[0] - a[0], vy = b[1] - a[1], A = vx * vx + vy * vy, r2 = r * r;
    for (let j = j0; j <= j1; j++) {
        const cy = s.min[1] + (j + .5) * s.cell, dy = a[1] - cy;
        for (let i = i0; i <= i1; i++) {
            const cx = s.min[0] + (i + .5) * s.cell, dx = a[0] - cx, C = dx * dx + dy * dy - r2;
            if (A < 1e-12) {
                if (C <= 0)
                    f(j * s.nx + i, 0, 1);
                continue;
            }
            const B = 2 * (dx * vx + dy * vy), disc = B * B - 4 * A * C;
            if (disc < 0)
                continue;
            const q = Math.sqrt(disc), t0 = Math.max(0, (-B - q) / (2 * A)), t1 = Math.min(1, (-B + q) / (2 * A));
            if (t0 <= t1)
                f(j * s.nx + i, t0, t1);
        }
    }
}
/** The lowest the tip comes over a column covered from t0 to t1: z runs straight along the move. */
const lowest = (a, b, t0, t1) => Math.min(a[2] + (b[2] - a[2]) * t0, a[2] + (b[2] - a[2]) * t1);

/** Cut the move a→b with a flat end mill of diameter `d`: every column it covers falls to the tip. → mm³ removed. */
export function cutMove(s, a, b, d) {
    let removed = 0;
    swept(s, a, b, d / 2, (k, t0, t1) => {
        const z = Math.max(s.bottom, lowest(a, b, t0, t1));
        if (z < s.top[k]) {
            removed += s.top[k] - z;
            s.top[k] = z;
        }
    });
    return removed * s.cell * s.cell;
}

/** Whether a cylinder (centre xy, radius r, from z0 to z1) and a box share more than a touch. */
function cylinderInBox(x, y, r, z0, z1, c) {
    if (Math.min(z1, c.max_mm[2]) - Math.max(z0, c.min_mm[2]) <= TOUCH_MM)
        return false;
    const dx = Math.max(c.min_mm[0] - x, 0, x - c.max_mm[0]), dy = Math.max(c.min_mm[1] - y, 0, y - c.max_mm[1]), rr = r - TOUCH_MM;
    return rr > 0 && dx * dx + dy * dy < rr * rr;
}
const round3 = v => Math.round(v * 1000) / 1000;
const where = p => `X${round3(p[0])} Y${round3(p[1])} Z${round3(p[2])}`;

/** The first clamp the tool or its holder enters along a→b, sampled finer than a fifth of the cutter. → event | null */
function clampHit(a, b, tool, clamps) {
    const r = tool.diameter_mm / 2, R = tool.holder.diameter_mm / 2, len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(len / Math.min(.5, r / 5)));
    for (let k = 0; k <= n; k++) {
        const p = a.map((v, i) => v + (b[i] - v) * k / n);
        for (const c of clamps) {
            if (cylinderInBox(p[0], p[1], r, p[2], p[2] + tool.length_mm, c))
                return { kind: 'gouge', clamp: c.id, at: p, text: `the tool enters clamp ${JSON.stringify(c.id)} at ${where(p)}` };
            if (cylinderInBox(p[0], p[1], R, p[2] + tool.length_mm, p[2] + tool.length_mm + tool.holder.length_mm, c))
                return { kind: 'holder', clamp: c.id, at: p, text: `the tool holder strikes clamp ${JSON.stringify(c.id)} with the tip at ${where(p)}` };
        }
    }
    return null;
}

/** What the stock left says of the move a→b before it cuts: the holder, the shank or a rapid in material. → event | null */
function stockHit(s, a, b, rapid, tool) {
    let hit = null;
    const above = (k, z) => s.top[k] - z > TOUCH_MM;
    swept(s, a, b, tool.holder.diameter_mm / 2, (k, t0, t1) => {
        if (!hit && above(k, lowest(a, b, t0, t1) + tool.length_mm))
            hit = { kind: 'holder', at: a, text: `the tool holder comes down onto the stock (its top at Z${round3(s.top[k])})` };
    });
    if (hit)
        return hit;
    swept(s, a, b, tool.diameter_mm / 2, (k, t0, t1) => {
        const z = lowest(a, b, t0, t1);
        if (hit || !above(k, Math.max(s.bottom, z)))
            return;
        if (rapid)
            hit = { kind: 'rapid', at: b, text: `a rapid (G0) goes into the stock (its top at Z${round3(s.top[k])}, the tip to Z${round3(z)})` };
        else if (above(k, z + tool.flute_mm))
            hit = { kind: 'shank', at: b, text: `the cut is deeper than the ${tool.flute_mm} mm flutes: the stock's top at Z${round3(s.top[k])} stands above them with the tip at Z${round3(z)}` };
    });
    return hit;
}

/**
 * A program's segments (gcode.js parseGcode) against `workholding`, in order: each move is checked against the clamps
 * and the stock as the moves before it left it, then cuts. `stop`: end at the first event (the gate's question).
 *   → { stock, initialMm3, removedMm3, events: [{ line, kind, clamp?, at, text }], moves, frames }
 * A move in a frame other than the workholding's `frame` is an event too (kind 'frame'): the boxes are not known there.
 */
export function machine(segments, workholding, { stop = false } = {}) {
    const stock = createStock(workholding.stock, { cellMm: workholding.cell_mm ?? DEXEL_CELL_MM }), initialMm3 = stockVolume(stock);
    const { tool } = workholding, clamps = workholding.clamps ?? [], events = [];
    let removedMm3 = 0, moves = 0;
    for (const seg of segments) {
        if (workholding.frame && seg.frame !== workholding.frame) {
            events.push({ line: seg.line, kind: 'frame', at: seg.from, text: `it moves in ${seg.frame ?? 'the frame the controller is in'} (it selects ${seg.frame ? seg.frame : 'none'}), and the workholding is declared in ${workholding.frame}` });
            if (stop)
                break;
            continue;
        }
        const hit = clampHit(seg.from, seg.to, tool, clamps) ?? stockHit(stock, seg.from, seg.to, seg.rapid, tool);
        if (hit) {
            events.push({ line: seg.line, ...hit });
            if (stop)
                break;
        }
        removedMm3 += cutMove(stock, seg.from, seg.to, tool.diameter_mm);
        moves++;
    }
    return { stock, initialMm3, removedMm3, events, moves };
}

/** A program's text against `workholding`, all of it. → machine()'s answer, with the reader's `warnings`. */
export function machineProgram(text, workholding, options = {}) {
    const parsed = parseGcode(String(text ?? ''), { start: [null, null, null] });
    return { ...machine(parsed.segments, workholding, options), warnings: parsed.warnings };
}

/**
 * Why a program may not run on a channel that declares its workholding, or null (admission.js `programAdmission`): the
 * first move that strikes a clamp, a holder or the stock, with its line, before a byte is sent.
 */
export function workholdingAdmission(channel, program) {
    const w = channel?.workholding;
    if (!w)
        return null;
    let parsed;
    try {
        parsed = parseGcode(String(program ?? ''), { start: [null, null, null] });
    }
    catch (e) {
        return { status: 422, text: `a program refused, not sent: ${e.message}, so it is not known to miss the declared workholding` };
    }
    if (parsed.warnings.length)
        return { status: 422, text: `a program refused, not sent: its moves cannot be read (${parsed.warnings.slice(0, 3).join('; ')}), so it is not known to miss the declared workholding` };
    const e = machine(parsed.segments, w, { stop: true }).events[0];
    return e ? { status: 422, line: e.line, kind: e.kind, text: `a program refused, not sent: line ${e.line}: ${e.text}` } : null;
}

/**
 * The stock field as triangles for a picture: one box per run of equal columns along X, from the bottom to each top.
 * → Float32Array of positions (x, y, z per corner), or null when nothing is left.
 */
export function stockTriangles(s, { minRemovedMm = .01 } = {}) {
    const p = [], c = s.cell;
    const quad = (a, b, cc, d) => p.push(...a, ...b, ...cc, ...a, ...cc, ...d);
    for (let j = 0; j < s.ny; j++) {
        const y0 = s.min[1] + j * c, y1 = Math.min(s.max[1], y0 + c);
        for (let i = 0; i < s.nx;) {
            const z = s.top[j * s.nx + i];
            let k = i + 1;
            while (k < s.nx && Math.abs(s.top[j * s.nx + k] - z) < minRemovedMm)
                k++;
            const x0 = s.min[0] + i * c, x1 = Math.min(s.max[0], s.min[0] + k * c), zb = s.bottom;
            if (z - zb > 1e-6) {
                quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
                quad([x0, y0, zb], [x0, y1, zb], [x1, y1, zb], [x1, y0, zb]);
                quad([x0, y0, zb], [x1, y0, zb], [x1, y0, z], [x0, y0, z]);
                quad([x0, y1, zb], [x0, y1, z], [x1, y1, z], [x1, y1, zb]);
                quad([x0, y0, zb], [x0, y0, z], [x0, y1, z], [x0, y1, zb]);
                quad([x1, y0, zb], [x1, y1, zb], [x1, y1, z], [x1, y0, z]);
            }
            i = k;
        }
    }
    return p.length ? new Float32Array(p) : null;
}
