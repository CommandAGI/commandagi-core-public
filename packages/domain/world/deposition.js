/**
 * What a printer lays down, read from its G-code (docs/devices.md § what a printer lays down): each extruding move of a
 * unit's `gcode` records, or of a sliced program, as one bead, a road as wide as the filament it fed makes it and as
 * high as the layer it lies on. Pure: no DOM, no network. The 3D app draws the beads (3d-design ui/depositLayer.ts)
 * and a replay's clock says how many are there (`laidAt`): scrubbing back takes beads away.
 *
 * The books balance. A bead's cross-section is the area its filament has to fill: the E it fed × the filament's
 * section ÷ the move's length. Its height is the gap to what lies under it, so its width follows. The solid drawn
 * (`beadGeometry` at `beadMatrices`) has that volume exactly: the test holds the drawn volume to the filament fed.
 *
 * What it is not: a model of the melt. A bead does not sag, squash into its neighbour or string, a bridge is as thick
 * as a layer, and a move that feeds filament without travelling over the plate (a blob) is counted in `undrawn_mm`
 * and not drawn. A simulated run's beads are a simulation's; they are never evidence of what a printer made.
 */
import { analyzeGcode } from './gcode.js';
import { programTimeline } from './twin.js';

/**
 * A bead's cross-section, in its own box: across y from −0.5 to 0.5 (its width), z from −1 (what it lies on) to 0 (the
 * nozzle's path). An octagon: the box with each corner cut `cy` across and `cz` up. A slicer's road is a rectangle
 * between two half circles of the layer's height; at 0.45 × 0.2 mm that fills 0.905 of its box, and this fills 0.91.
 * Going round: top left, top right, down the right side, the bottom, up the left side.
 */
const CY = 0.15, CZ = 0.3;
const PROFILE = [[-0.5 + CY, 0], [0.5 - CY, 0], [0.5, -CZ], [0.5, -1 + CZ], [0.5 - CY, -1], [-0.5 + CY, -1], [-0.5, -1 + CZ], [-0.5, -CZ]];
/** The share of its width × height box a bead's cross-section fills. */
export const BEAD_FILL = 1 - 2 * CY * CZ;
/** A filament's diameter when nothing says it (mm): the common one. A definition says its own (`process.print.filament_mm`). */
export const USUAL_FILAMENT_MM = 1.75;
/** A lower level counts as what a bead lies on only when it is this far under it (mm): finer than any layer printed. */
const LEVEL_GAP_MM = 0.02;
/** How far outside a lower level's extent a bead may be and still lie on it (mm): a perimeter's own width. */
const LEVEL_REACH_MM = 1;

/**
 * One bead's solid in its own box: along x from 0 to 1 (its length), the cross-section above. `lod` 'full': the eight
 * sides, rounded by their normals, and both ends (28 triangles, closed, so it has a volume: BEAD_FILL). `lod` 'far':
 * the top and the two sides' upper faces only (10 triangles), for layers far under the nozzle, whose undersides and
 * ends are buried. → { positions, normals, indices }
 */
export function beadGeometry(lod = 'full') {
    const far = lod === 'far', ring = far ? [6, 7, 0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6, 7], n = ring.length;
    const positions = [], normals = [], indices = [];
    // a side's normal at a profile point: the mean of its two edges' normals (the edge turned a quarter, outward)
    const edge = i => { const [ay, az] = PROFILE[i], [by, bz] = PROFILE[(i + 1) % 8], l = Math.hypot(by - ay, bz - az); return [-(bz - az) / l, (by - ay) / l]; };
    for (const x of [0, 1])
        for (const [k, i] of ring.entries()) {
            // the far form's two open rims take their one face's normal: there is no underside to round into
            const a = far && k === 0 ? edge(i) : edge((i + 7) % 8), b = far && k === n - 1 ? a : edge(i), l = Math.hypot(a[0] + b[0], a[1] + b[1]);
            positions.push(x, PROFILE[i][0], PROFILE[i][1]);
            normals.push(0, (a[0] + b[0]) / l, (a[1] + b[1]) / l);
        }
    for (let k = 0; k < (far ? n - 1 : n); k++) {
        const a = k, b = (k + 1) % n;
        indices.push(a, n + b, b, a, n + a, n + b);
    }
    if (!far)
        for (const x of [0, 1]) {
            const first = positions.length / 3;
            for (const [y, z] of PROFILE) {
                positions.push(x, y, z);
                normals.push(x ? 1 : -1, 0, 0);
            }
            for (let k = 1; k < 7; k++)
                indices.push(first, first + (x ? k + 1 : k), first + (x ? k : k + 1));
        }
    return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint16Array(indices) };
}

/**
 * Where a channel's G-code lands on the machine (a definition's link tree, mm, the model's frame as drawn): the link
 * the work lies on, and where G-code's X0 Y0 Z0 and its axes are in that link's frame. The tool's tip is the origin
 * (`dynamics.tool`: the model is drawn with every axis at 0). An axis's joint is the prismatic joint of its name on
 * the channel: on the tool's chain it carries the tip along its axis; on the work's chain it carries the work the other
 * way (a bed-slinger's Y), so the bead goes the opposite way on the work. The work's link is the deepest link such a
 * joint moves off the tool's chain, else the root (a fixed bed).
 * → { node, origin: [x, y, z], x: [..], y: [..], z: [..] }, or { problem } when the tree does not say (no tool, an axis
 * with no joint: a delta's or a SCARA's axes are not the words').
 */
export function depositFrame(definition, channel = 'gcode') {
    const links = definition?.links ?? [], tool = definition?.dynamics?.tool, byNode = new Map(links.map(l => [l.node, l]));
    if (!tool?.node || !Array.isArray(tool.at_mm) || !byNode.has(tool.node))
        return { problem: 'the definition names no tool on its link tree (dynamics.tool)' };
    const chain = node => { const out = []; for (let l = byNode.get(node), guard = 0; l && guard < 256; l = byNode.get(l.parent), guard++) out.push(l); return out; };
    const moved = l => l.joint?.channel === channel && l.joint.type === 'prismatic' && ['x', 'y', 'z'].includes(l.joint.name) && Array.isArray(l.joint.axis);
    const toolChain = new Set(chain(tool.node));
    const off = links.filter(l => moved(l) && !toolChain.has(l)).map(l => ({ l, depth: chain(l.node).length })).sort((a, b) => b.depth - a.depth);
    const work = off[0]?.l ?? links.find(l => !l.parent), workChain = new Set(work ? chain(work.node) : []);
    if (!work)
        return { problem: 'the definition has no root link' };
    const out = { node: work.node, origin: tool.at_mm.slice(0, 3) };
    for (const name of ['x', 'y', 'z']) {
        const l = links.find(l => moved(l) && l.joint.name === name && toolChain.has(l) !== workChain.has(l));
        if (!l)
            return { problem: `no prismatic joint ${name} of ${channel} moves the tool against the work` };
        const s = toolChain.has(l) ? 1 : -1, n = Math.hypot(...l.joint.axis) || 1;
        out[name] = l.joint.axis.map(v => s * v / n);
        // When the model is drawn at a non-zero joint home (e.g. X111 Y111 Z40), tool.at_mm is the drawn tip
        // at home, so G-code zero lies home mm back along each axis from tool.at_mm.
        const home = Number.isFinite(l.joint.home) ? l.joint.home : 0;
        if (home)
            for (let c = 0; c < 3; c++)
                out.origin[c] -= home * out[name][c];
    }
    return out;
}

/**
 * The filament a definition's printer feeds, as its `process.print` says it (dfm.js: a process's values are numbers and
 * names): `filament_mm` its diameter (else the usual one, and `assumed`), `filament_grade` what it is (a row of
 * global/materials/engineering.csv: PLA, PETG …) and `filament_colour` its colour; null where the definition says none.
 */
export function depositFilament(definition) {
    const p = definition?.process?.print ?? {}, said = Number.isFinite(p.filament_mm) && p.filament_mm > 0;
    return { diameter_mm: said ? p.filament_mm : USUAL_FILAMENT_MM, ...(said ? {} : { assumed: true }), grade: typeof p.filament_grade === 'string' ? p.filament_grade : null, colour: typeof p.filament_colour === 'string' ? p.filament_colour : null };
}

/**
 * The beads of a source, in the order they are laid, in G-code's own coordinates (mm).
 *   { records }   a `gcode` channel's records of a run (a simulator's or a driver's: the `command` records' lines are the
 *                 program, read as one, with its modes; G92, M82/M83, G90/G91, arcs). A move starts when its command
 *                 was recorded and ends at the next command, or at the channel's last record. A controller that
 *                 buffers moves is ahead of its tool by its buffer; the records do not say by how much.
 *   { program }   a program's text, timed at its commanded feeds from 0 (twin.js programTimeline: a lower bound).
 * `filament_mm`: the filament's diameter.
 * → { count, segments: Float32Array (8 a bead: x0, y0, z0, x1, y1, z1, width, height; z is the nozzle's, the bead's top),
 *     starts, ends: Float64Array (ms; a record's time, or from the program's start), layers: [{ z, first, count }] (each
 *     run of beads at one height, in order), filament_mm, fed_mm (E fed by the beads), volume_mm3 (theirs),
 *     undrawn_mm (E fed by moves that travel nowhere over the plate), warnings }
 */
export function depositionOf({ records = null, program = null, rapidMmPerMin } = {}, { filament_mm = USUAL_FILAMENT_MM } = {}) {
    let moves, startOf, endOf, warnings;
    if (records) {
        const commands = records.filter(r => r?.kind === 'command' && typeof r.line === 'string'), at = commands.map(r => Date.parse(r.t));
        const a = analyzeGcode(commands.map(r => r.line.replace(/[\r\n]+/g, ' ')).join('\n'));
        const last = records.length ? Date.parse(records[records.length - 1].t) : NaN;
        // a line's moves share its time by their lengths (an arc is many)
        const byLine = new Map();
        for (const [i, mv] of a.moves.entries())
            (byLine.get(mv.line) ?? byLine.set(mv.line, []).get(mv.line)).push(i);
        const t0 = new Float64Array(a.moves.length), t1 = new Float64Array(a.moves.length);
        for (const [line, list] of byLine) {
            const from = at[line - 1], next = at[line], to = Number.isFinite(next) ? next : Number.isFinite(last) ? Math.max(last, from) : from;
            const lengths = list.map(i => Math.hypot(a.moves[i].to[0] - a.moves[i].from[0], a.moves[i].to[1] - a.moves[i].from[1], a.moves[i].to[2] - a.moves[i].from[2])), total = lengths.reduce((s, v) => s + v, 0) || 1;
            let t = from;
            for (const [k, i] of list.entries()) {
                t0[i] = t;
                t += (to - from) * lengths[k] / total;
                t1[i] = t;
            }
        }
        ({ moves, warnings } = a);
        startOf = i => t0[i];
        endOf = i => t1[i];
    }
    else {
        const tl = programTimeline(String(program ?? ''), rapidMmPerMin ? { rapidMmPerMin } : {});
        ({ moves, warnings } = tl);
        startOf = i => moves[i].t0 * 1000;
        endOf = i => (moves[i].t0 + moves[i].dt) * 1000;
    }
    const section = Math.PI * filament_mm * filament_mm / 4;
    const segments = [], starts = [], ends = [], layers = [];
    // The levels laid so far, lowest first: each one's height and its extent over the plate.
    const levels = [];
    const levelAt = z => { let lo = 0, hi = levels.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (levels[mid].z < z) lo = mid + 1; else hi = mid; } return lo; };
    let planarHeight = null, fed = 0, undrawn = 0;
    for (const [i, mv] of moves.entries()) {
        if (mv.type !== 'extrude' || !(mv.e > 0))
            continue;
        const [x0, y0, z0] = mv.from, [x1, y1, z1] = mv.to, length = Math.hypot(x1 - x0, y1 - y0);
        if (length < 1e-6) {
            undrawn += mv.e;
            continue;
        }
        let height;
        if (Math.abs(z1 - z0) < 1e-9) {
            // What lies under it: the highest lower level whose extent reaches under its middle, else the plate. An
            // extent is a box, so a wide first layer (a skirt) reaches under a bridge ten layers up: when a nearer
            // level lies between and the gap is more than a layer and a half, the bead hangs over air (a bridge, an
            // overhang past its support) and is as thick as the last layer laid, never a wall down to what is under it.
            const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, at = levelAt(z1 - LEVEL_GAP_MM + 1e-9);
            let under = 0;
            for (let k = at - 1; k >= 0; k--) {
                const l = levels[k];
                if (mx >= l.x0 - LEVEL_REACH_MM && mx <= l.x1 + LEVEL_REACH_MM && my >= l.y0 - LEVEL_REACH_MM && my <= l.y1 + LEVEL_REACH_MM) {
                    under = l.z;
                    break;
                }
            }
            height = z1 - under;
            if (at > 0 && levels[at - 1].z > under + 1e-9 && planarHeight !== null && height > 1.5 * planarHeight)
                height = planarHeight;
            const k = levelAt(z1 - 1e-6), l = levels[k] && Math.abs(levels[k].z - z1) < 2e-6 ? levels[k] : null;
            if (l) {
                l.x0 = Math.min(l.x0, x0, x1); l.x1 = Math.max(l.x1, x0, x1); l.y0 = Math.min(l.y0, y0, y1); l.y1 = Math.max(l.y1, y0, y1);
            }
            else
                levels.splice(k, 0, { z: z1, x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
            planarHeight = height;
        }
        else
            // A move that climbs as it feeds (a vase's spiral) is as high as the last level layer was.
            height = planarHeight ?? Math.max(z0, z1);
        if (!(height > 0)) {
            undrawn += mv.e;
            continue;
        }
        const width = mv.e * section / length / (BEAD_FILL * height), top = Math.max(z0, z1);
        const layer = layers[layers.length - 1];
        if (layer && Math.abs(layer.z - top) < 1e-6)
            layer.count++;
        else
            layers.push({ z: top, first: starts.length, count: 1 });
        segments.push(x0, y0, z0, x1, y1, z1, width, height);
        starts.push(startOf(i));
        ends.push(endOf(i));
        fed += mv.e;
    }
    return { count: starts.length, segments: new Float32Array(segments), starts: new Float64Array(starts), ends: new Float64Array(ends), layers, filament_mm, fed_mm: fed, volume_mm3: fed * section, undrawn_mm: undrawn, warnings: warnings ?? [] };
}

/**
 * How much of a deposition is laid at `t` (ms, the clock of its `starts`): `whole` beads, and the next one `partial`
 * (0 to 1) of its length. Beads are laid one at a time, in order.
 */
export function laidAt(dep, t) {
    const { starts, ends } = dep;
    let lo = 0, hi = dep.count;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] <= t)
            lo = mid + 1;
        else
            hi = mid;
    }
    if (!lo)
        return { whole: 0, partial: 0 };
    const i = lo - 1;
    if (t >= ends[i] || !(ends[i] > starts[i]))
        return { whole: lo, partial: 0 };
    return { whole: i, partial: (t - starts[i]) / (ends[i] - starts[i]) };
}

/**
 * One bead's matrix (column-major, 16 numbers written at `offset` of `out`): `beadGeometry`'s box carried to the work
 * link's frame of `frame` (depositFrame), `fraction` of its length from its start. Its length lies along the move, its
 * width level and square to it, its height along the machine's Z from the nozzle's path down.
 */
export function beadMatrix(dep, frame, i, fraction, out, offset = 0) {
    const s = dep.segments, k = i * 8, { origin: o, x: X, y: Y, z: Z } = frame;
    const at = (gx, gy, gz, c) => o[c] + X[c] * gx + Y[c] * gy + Z[c] * gz;
    const dx = s[k + 3] - s[k], dy = s[k + 4] - s[k + 1], dz = s[k + 5] - s[k + 2], l = Math.hypot(dx, dy) || 1, w = s[k + 6], h = s[k + 7];
    for (let c = 0; c < 3; c++) {
        out[offset + c] = (X[c] * dx + Y[c] * dy + Z[c] * dz) * fraction;
        out[offset + 4 + c] = (X[c] * -dy + Y[c] * dx) / l * w;
        out[offset + 8 + c] = Z[c] * h;
        out[offset + 12 + c] = at(s[k], s[k + 1], s[k + 2], c);
    }
    out[offset + 3] = out[offset + 7] = out[offset + 11] = 0;
    out[offset + 15] = 1;
    return out;
}

/** Every bead's matrix, whole (16 numbers each, in order). */
export function beadMatrices(dep, frame) {
    const out = new Float32Array(dep.count * 16);
    for (let i = 0; i < dep.count; i++)
        beadMatrix(dep, frame, i, 1, out, i * 16);
    return out;
}

/**
 * The beads in batches for drawing: whole layers together, a batch closed at the first layer's end past `size` beads
 * (a few tens of draws for a print of hundreds of thousands of beads, and a layer never split, so a batch far under
 * the nozzle is all buried or all not). → [{ first, count, top: its highest nozzle height (mm) }]
 */
export function beadBatches(dep, size = 8192) {
    const out = [];
    let open = null;
    for (const l of dep.layers) {
        if (!open)
            out.push(open = { first: l.first, count: 0, top: l.z });
        open.count += l.count;
        open.top = Math.max(open.top, l.z);
        if (open.count >= size)
            open = null;
    }
    return out;
}
