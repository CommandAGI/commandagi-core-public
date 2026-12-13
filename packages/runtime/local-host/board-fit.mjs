/**
 * THE FIT: the designed board in its body (docs/mech-engineer.md § the fit). Programs measure it on the models: the
 * board's outline, its parts' heights and keep-outs (the board part, ./mech-engineer.mjs `boardPartText`), its
 * footprints (the board's `.pcb.tsx` and `.pretty`), and the assembly as the 3D kernel builds it. The model's word is
 * not read. Each check is pass, fail or na, with its numbers; a failed check comes back to the mechanical engineer as
 * a problem that names the check, the part, what was measured and what to change.
 *
 *   board_inside        the board (its outline and every part on it) has the body's printed parts on all six sides
 *   board_clearance     no body other than the board's own within FIT.clearanceMm of its four edges or over its tallest part
 *   board_interference  no body shares space with the board, its parts or its plugs' and antenna's keep-outs
 *   reach               each plug, switch and button on the board is reached from outside (an opening, a plunger, or
 *                       for a button only, a part a later step puts on and a person can take off)
 *   mounting            the screws through the board go through its mounting holes, on their axes
 *   battery             the battery holder the board's power record names is placed, inside the body, clear of all else
 *   visible             each LED and light sensor on the board sees out within its cone, and each placed part with a
 *                       view (a display's active area) sees out through a window at least that large
 *   cables              each part off the board (a connector's part: a servo, a motor, the battery, a sensor, a panel LED
 *                       whose resistor is on the board) is placed and has a way
 *                       for its lead from its connector to the part, inside the body or out through an opening, as
 *                       wide as the cable
 *   cells               the battery's holders take the cells the board's power record names: their count and chemistry
 *
 * One probe file a call (`runs/mechanical/fit/fit.3d.tsx`: the design, the probes in the board's frame placed where the
 * board is and in each viewed part's frame placed where it is, and two checks), run by `commandagi check`, as the access
 * probe is (./mech-engineer.mjs `accessGate`). The cables check reads the assembly's own tessellation (its 3MF) as a
 * grid of free space (./free-space.mjs).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CELL_VOLTS } from '../../domain/world/electronics.js';
import { gridOver, rasterize, distanceTransform, clearanceOf, widestWay, insideOf, cellsInBox, centreOf } from './free-space.mjs';

/**
 *   clearanceMm   the stock nozzle's 0.4 mm line (the printer's definition, nozzle_mm): a gap thinner than one line is
 *                 not printed open, so the wall would bear on the board
 *   reachMm       a plunger's end at most this far over its button's top: the button's travel is 0.25 mm (TS-1187A)
 *                 and a plunger pressed 1 mm reaches it
 *   stemMm        the probe of a button: a 2 mm stem on its axis (a pin, a plunger's stem, a fingertip's centre)
 *   holeMm        a screw is on a hole's axis within the hole's play ((drill − thread) / 2), and at least this
 *   parallelCos   a screw's axis within 5° of the hole's
 */
export const FIT = Object.freeze({ clearanceMm: 0.4, reachMm: 1, stemMm: 2, holeMm: 0.1, parallelCos: Math.cos(5 * Math.PI / 180) });

/**
 * How each kind of footprint is reached from outside, by its library name (a machine name, not words); each row's
 * source is its maker's drawing or the standard. `edge`: out through the board's nearest edge, a probe of `size`
 * (across the edge, up) centred `centre` mm over the board's top; `up`: straight up from the part's top (`height`).
 * `use`: a plug and a slide are reached only through an opening; a button also through a plunger or a part a person
 * takes off (a lid).
 */
export const ACCESS = [
    { match: /^Connector_USB:USB_C_Receptacle/, way: 'edge', size: [12.35, 6.5], centre: 1.655, use: 'plug', source: 'the USB Type-C plug\'s overmold, at most 12.35 x 6.5 mm (USB Type-C specification R2.2 § 3.2.4), on the mouth of a 3.31 mm receptacle (HRO TYPE-C-31-M-12)' },
    { match: /^Button_Switch_SMD:SW_SPDT_Shouhan_MSK12C02/, way: 'edge', size: [4, 3], centre: 0.75, use: 'slide', source: 'Shouhan MSK12C02: its lever out over the board\'s edge, 1.5 mm high; a finger\'s room to slide it' },
    { match: /^Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A/, way: 'up', height: 1.5, use: 'press', source: 'XKB TS-1187A: 5.1 x 5.1 x 1.5 mm, pressed on its top' },
    { match: /^Button_Switch_SMD:SW_SPST_PTS810/, way: 'up', height: 2.5, use: 'press', source: 'C&K PTS810: 4.2 x 3.2 x 2.5 mm, pressed on its top' },
];

/**
 * What on a board is seen from outside, by its footprint's library name: it looks straight up from its top (`height`
 * over the board), within a cone of `coneDeg` (its half angle). The sight line runs from there out of the assembly
 * along the axis and along rays at a third and two thirds of the cone, eight round each: one that meets nothing opaque
 * is the line of sight.
 */
export const SIGHT = [
    { match: /^LED_SMD:LED_0603_/, kind: 'led', height: 0.8, coneDeg: 60, source: 'a 0603 chip LED: 0.8 mm high, a 120° viewing angle (2θ½; Hubei Kento KT-0603R, Kingbright APT1608)' },
    { match: /^LED_SMD:LED_0805_/, kind: 'led', height: 0.8, coneDeg: 60, source: 'a 0805 chip LED: 0.8 mm high, a 120° viewing angle (2θ½; Kingbright APT2012)' },
    { match: /^LED_SMD:LED_1206_/, kind: 'led', height: 1.1, coneDeg: 60, source: 'a 1206 chip LED: 1.1 mm high, a 120° viewing angle (2θ½; Kingbright APT3216)' },
    { match: /^LED_SMD:|^LED_THT:/, kind: 'led', height: 1, coneDeg: 0, source: 'an LED whose package is not a row here: the axis alone is held (the strictest), from 1 mm over the board' },
    { match: /^OptoDevice:/, kind: 'sensor', height: 1, coneDeg: 0, source: 'a light, colour or IR sensor: its datasheet\'s field is not read, so the axis alone is held (the strictest), from 1 mm over the board' },
];

/**
 * The lead a connector takes, by its footprint's library name: one wire's diameter. A lead of n wires is the least
 * circle round n equal circles (`ENCLOSE`), so its way must be that wide.
 */
export const CABLES = [
    { match: /^Connector_JST:JST_PH_/, wireMm: 1.0, source: 'JST PH takes #32 to #24 AWG, insulation 0.8 to 1.5 mm (JST\'s PH catalogue); its leads are #28 AWG, about 1.0 mm (UL 1571)' },
    { match: /^Connector_JST:JST_SH_/, wireMm: 0.8, source: 'JST SH takes #32 to #28 AWG, insulation 0.5 to 0.8 mm (JST\'s SH catalogue): the thickest' },
    { match: /^Connector_JST:JST_XH_/, wireMm: 1.6, source: 'JST XH takes #30 to #22 AWG, insulation 0.8 to 1.6 mm (JST\'s XH catalogue): the thickest' },
    { match: /^Connector_PinHeader_2\.54mm:/, wireMm: 1.0, source: 'a 2.54 mm header takes a hobby servo\'s plug: three #26 AWG wires, about 1.0 mm each (TowerPro SG92R\'s lead)' },
];
/** The least circle round n equal circles of diameter 1 (E. Specht, packomania.com, "circles in a circle"). */
export const ENCLOSE = [0, 1, 2, 2.155, 2.414, 2.701, 3, 3, 3.304, 3.613, 3.813, 3.923, 4.029];
/** A cable leaves through an opening narrower than this as if the body were closed: the closing ball's radius. */
export const BODY_CLOSE_MM = 5;
/** A reference designator of a connector (IEEE 315 / IEC 81346: J a jack, P a plug), as the board's record writes it. */
export const CONNECTOR_REF = /^[JP]\d+$/;

const r3 = v => Math.round(v * 1000) / 1000;
const r1 = v => Math.round(v * 10) / 10;
const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, k) => a.map(v => v * k);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = a => Math.hypot(...a);
const unit = a => mul(a, 1 / (norm(a) || 1));
/** A vector turned by a unit quaternion [x, y, z, w]. */
function turn(q, v) {
    const [x, y, z, w] = q ?? [0, 0, 0, 1];
    const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
    return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])];
}
/** A placement's map of its part's frame into the assembly's: a point, and a direction. */
export function frameOf(placement) {
    const p = placement?.position ?? [0, 0, 0], q = placement?.quaternion ?? [0, 0, 0, 1], s = placement?.scale ?? 1;
    return { point: v => add(p, turn(q, mul(v, s))), dir: v => unit(turn(q, v)) };
}
/** How far a ray from `start` along `dir` runs before it leaves the box (0 when it starts outside). */
function exitOf(box, start, dir) {
    let t = Infinity;
    for (let i = 0; i < 3; i++)
        if (Math.abs(dir[i]) > 1e-9)
            t = Math.min(t, ((dir[i] > 0 ? box.max[i] : box.min[i]) - start[i]) / dir[i]);
    return Number.isFinite(t) ? Math.max(t, 0) : 0;
}
/** An axis-aligned box's extent along a ray: the least and the most of its corners' distances from `start`. */
function along(bounds, start, dir) {
    const ds = [];
    for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]])
        ds.push(dot(sub([x, y, z], start), dir));
    return [Math.min(...ds), Math.max(...ds)];
}
const threadOf = part => Number(String(/-m([0-9.]+(?:-[0-9])?)$/.exec(String(part ?? ''))?.[1] ?? '').replace('-', '.')) || null;

/**
 * The parts of a board a person reaches from outside, from its footprints (the `.pcb.tsx`'s `eda.footprint` nodes)
 * and their courtyards, in the board part's frame (x right, y = −the board's y, its bottom face z = 0, its top 1.6).
 * `courtyard(name)`: the footprint's courtyard box. → [{ ref, footprint, use, way, at, dir, size?, height?, source }]
 */
const footprintsOf = graph => Object.values(graph?.nodes ?? {}).filter(n => n.type === 'eda.footprint').map(n => n.inputs ?? {});
/** A footprint's courtyard where it is placed, in the PCB's coordinates (y down): its x and y spans and its middle. */
function placedCourtyard(placement, court) {
    const a = -(placement.rot ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const corners = [[court.min[0], court.min[1]], [court.max[0], court.min[1]], [court.max[0], court.max[1]], [court.min[0], court.max[1]]].map(([x, y]) => [placement.x + x * c - y * s, placement.y + x * s + y * c]);
    const bx = [Math.min(...corners.map(p => p[0])), Math.max(...corners.map(p => p[0]))], by = [Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[1]))];
    return { bx, by, cx: (bx[0] + bx[1]) / 2, cy: (by[0] + by[1]) / 2 };
}

/**
 * What on a board is seen from outside (`SIGHT`), from its footprints, in the board part's frame: [{ ref, footprint,
 * kind, at (its top's middle), dir (up from its side), coneDeg, source }]
 */
export function sightOf({ graph, courtyard }) {
    const out = [];
    for (const { ref, footprint, placement } of footprintsOf(graph)) {
        const row = SIGHT.find(a => a.match.test(String(footprint ?? '')));
        const court = row && placement ? courtyard(String(footprint).split(':')[1]) : null;
        if (!court)
            continue;
        const { cx, cy } = placedCourtyard(placement, court);
        const bottom = placement.side === 'bottom';
        out.push({ ref, footprint, kind: row.kind, at: [r3(cx), r3(-cy), bottom ? -row.height : 1.6 + row.height], dir: [0, 0, bottom ? -1 : 1], coneDeg: row.coneDeg, source: row.source });
    }
    return out;
}

/** The rays of a cone: its axis, and eight round it at a third and at two thirds of its half angle. */
export function coneRays(dir, coneDeg) {
    const d = unit(dir);
    if (!coneDeg)
        return [{ dir: d, deg: 0 }];
    const helper = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = unit([d[1] * helper[2] - d[2] * helper[1], d[2] * helper[0] - d[0] * helper[2], d[0] * helper[1] - d[1] * helper[0]]);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const out = [{ dir: d, deg: 0 }];
    for (const share of [1 / 3, 2 / 3]) {
        const t = share * coneDeg * Math.PI / 180;
        for (let k = 0; k < 8; k++) {
            const p = k * Math.PI / 4;
            out.push({ dir: unit(add(mul(d, Math.cos(t)), add(mul(u, Math.sin(t) * Math.cos(p)), mul(v, Math.sin(t) * Math.sin(p))))).map(r3), deg: r1(share * coneDeg) });
        }
    }
    return out;
}

export function accessOf({ graph, outline, courtyard }) {
    const width = outline?.widthMm ?? 0, depth = outline?.depthMm ?? 0;
    const out = [];
    for (const { ref, footprint, placement } of footprintsOf(graph)) {
        const row = ACCESS.find(a => a.match.test(String(footprint ?? '')));
        if (!row || !placement)
            continue;
        const court = courtyard(String(footprint).split(':')[1]);
        if (!court)
            continue;
        const { bx, by, cx, cy } = placedCourtyard(placement, court);
        const bottom = placement.side === 'bottom';
        const base = { ref, footprint, use: row.use, way: row.way, source: row.source };
        if (row.way === 'up') {
            out.push({ ...base, height: row.height, at: [r3(cx), r3(-cy), bottom ? -row.height : 1.6 + row.height], dir: [0, 0, bottom ? -1 : 1], size: [FIT.stemMm, FIT.stemMm] });
            continue;
        }
        // Out through the nearest edge of the outline, as the board part draws the plug's keep-out.
        const gaps = { top: by[0], bottom: depth - by[1], left: bx[0], right: width - bx[1] };
        const edge = Object.entries(gaps).sort((p, q) => p[1] - q[1])[0][0];
        const z = bottom ? -row.centre : 1.6 + row.centre;
        const at = edge === 'bottom' ? [cx, -depth, z] : edge === 'top' ? [cx, 0, z] : edge === 'left' ? [0, -cy, z] : [width, -cy, z];
        const dir = edge === 'bottom' ? [0, -1, 0] : edge === 'top' ? [0, 1, 0] : edge === 'left' ? [-1, 0, 0] : [1, 0, 0];
        out.push({ ...base, edge, at: at.map(r3), dir, size: row.size });
    }
    return out;
}

/** A probe's solid in the board's frame: a box `length` long from `at` along an axis direction, `size` across it. */
function probeSolid(id, label, at, dir, size, length) {
    const axis = dir.findIndex(v => Math.abs(v) > 0.5);
    const across = [0, 1, 2].filter(i => i !== axis);
    // Across an edge probe: [along the edge, up]; an up probe: [x, y].
    const extent = [0, 0, 0];
    extent[axis] = length;
    if (axis === 2) { extent[0] = size[0]; extent[1] = size[1]; }
    else { extent[across[0]] = size[0]; extent[2] = size[1]; }
    const center = at.map((v, i) => r3(i === axis ? v + dir[i] * length / 2 : v));
    return `    <box id="${id}" name="${label}" center={${JSON.stringify(center)}} size={${JSON.stringify(extent.map(r3))}} operation="new" />`;
}
/** A sight line's solid: a cylinder from `at` along `dir` (any direction), `length` long. */
const rayCylinder = (id, label, at, dir, radius, length) => `    <cylinder id="${id}" name="${label}" center={${JSON.stringify(at.map(r3))}} axis={${JSON.stringify(dir.map(v => r3(v)))}} radius={${r3(radius)}} height={${r3(length)}} operation="new" />`;
const boxSolid = (id, label, min, max) => `    <box id="${id}" name="${label}" center={${JSON.stringify(min.map((v, i) => r3((v + max[i]) / 2)))}} size={${JSON.stringify(min.map((v, i) => r3(max[i] - v)))}} operation="new" />`;

/** The step a placement goes in at (the least order of the `<assemble>` steps that name it), or null. */
function stepOf(design, p) {
    const names = s => (s.parts ?? []).some(x => x === p.id || x === p.name || x === `${p.name}/*` || x === `${p.id}/*` || String(x).startsWith(`${p.name}/`) || String(x).startsWith(`${p.id}/`));
    const orders = (design.steps ?? []).filter(names).map(s => s.order);
    return orders.length ? Math.min(...orders) : null;
}

/** A lead's cable: its wire's row of `CABLES` and its pins (the footprint's `1xNN`), or null when no row names it. */
export function cableOf(footprint) {
    const row = CABLES.find(c => c.match.test(String(footprint ?? '')));
    const pins = Number(/_1x(\d+)/.exec(String(footprint ?? ''))?.[1] ?? 0);
    if (!row || !pins)
        return null;
    const k = ENCLOSE[pins] ?? 1.2 * Math.sqrt(pins);
    return { wires: pins, diameterMm: r3(row.wireMm * k), source: row.source };
}

/**
 * The parts the board reaches through a lead (its record's coverage, built): every ref a connector (a servo on J3), or
 * a connector with a lead (a footprint of `CABLES`) and the rest on the board (a panel LED on J5 with its resistor R13
 * on the board). Each with `refs`, the connectors its lead plugs into, and `onBoard`, the rest. A connector with no
 * lead (a USB-C receptacle) beside the part's chips is the part on the board, not off it.
 */
export function offBoardParts(record, footprints = []) {
    const lead = r => CONNECTOR_REF.test(r) && !!cableOf(footprints.find(f => f.ref === r)?.footprint);
    return (record?.coverage ?? []).filter(b => b.state === 'built' && (b.refs ?? []).length).flatMap(b => {
        if (b.refs.every(r => CONNECTOR_REF.test(r)))
            return [b];
        const refs = b.refs.filter(lead);
        return refs.length ? [{ ...b, refs, onBoard: b.refs.filter(r => !refs.includes(r)) }] : [];
    });
}

/**
 * THE CABLES CHECK: each part the board reaches through a lead (`offBoardParts`) is placed (finish's coverage), and each of its connectors has a way for its lead to it through the free
 * space of the assembly (`mesh`: the 3MF's objects), at least as wide as the cable. A way starts in the connector's
 * plug keep-out (else over its courtyard) and ends in the part's lead keep-out (`engineering.lead`; else beside the
 * part). When both ends lie in one region inside the body (./free-space.mjs `insideOf`: openings narrower than
 * 2 x BODY_CLOSE_MM are closed), the way stays in it; else it leaves through an opening. The clearance is measured to
 * everything but the part itself. A part of several connectors and placements (four servos on J3 to J6) is paired the
 * way that leaves the narrowest way widest. → { state, numbers, why, fix }
 */
export function cablesCheck({ design, board, record, coverage, mesh, boxes, footprints, courtyard, frame }) {
    const offBoard = offBoardParts(record, footprints);
    if (!offBoard.length)
        return { state: 'na', numbers: { parts: 0 }, why: 'the board reaches no part through connectors only' };
    if (!coverage)
        return { state: 'na', numbers: { parts: offBoard.map(b => b.part) }, why: 'judged at finish, from its coverage' };
    if (!mesh || mesh.error)
        return { state: 'fail', numbers: {}, why: `the assembly's own tessellation (its 3MF) was not read: ${mesh?.error ?? 'no 3MF reader'}`, fix: 'make the design export (commandagi threed export --format 3mf), then check again.' };
    const byName = new Map(design.placed.map(p => [p.name, p]));
    const objects = mesh.map((m, i) => {
        const [pn, ...rest] = String(m.name).split('/');
        const p = byName.get(pn) ?? null, bn = rest.join('/');
        const body = !p ? null : bn ? p.bodies?.find(b => b.name === bn) ?? null : p.bodies?.length === 1 ? p.bodies[0] : p.bodies?.find(b => b.name === pn) ?? null;
        return { i, name: String(m.name), placement: p?.id ?? null, body, reference: !!p && (p.allReference || body?.engineering?.process === 'reference'), positions: m.positions };
    });
    const all = Object.values(boxes);
    if (!all.length)
        return { state: 'fail', numbers: {}, why: 'the assembly\'s shipped parts have no box: nothing to run a lead through', fix: 'make the design build, then check again.' };
    const box = { min: [0, 1, 2].map(a => Math.min(...all.map(b => b.min[a])) - 6), max: [0, 1, 2].map(a => Math.max(...all.map(b => b.max[a])) + 6) };
    const g = gridOver(box);
    const taken = new Uint8Array(g.size), owner = new Int16Array(g.size);
    const leads = new Map();
    for (const o of objects) {
        if (!o.reference)
            rasterize(g, o.positions, c => { taken[c] = 1; owner[c] = o.i + 1; });
        else if (o.body?.engineering?.lead && o.placement) {
            const set = leads.get(o.placement) ?? new Set();
            rasterize(g, o.positions, c => set.add(c));
            leads.set(o.placement, set);
        }
    }
    const free = c => !taken[c];
    const ownerOf = c => (owner[c] ? objects[owner[c] - 1] : null);
    const d2 = distanceTransform(g, c => taken[c] === 1);
    const { outside, label } = insideOf(g, free, d2, BODY_CLOSE_MM);
    const boundsOf = positions => {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < positions.length; i++) { min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); }
        return { min, max };
    };
    // A connector's end: its plug's keep-out, else the room over its courtyard (up to 10 mm, until free cells show).
    const startOf = ref => {
        const plug = objects.find(o => o.placement === board.id && o.reference && String(o.body?.name ?? '').split(' ')[0] === ref && /keep-out/i.test(o.body?.name ?? ''));
        if (plug) {
            const cells = cellsInBox(g, boundsOf(plug.positions)).filter(free);
            if (cells.length)
                return cells;
        }
        const fp = footprints.find(f => f.ref === ref), court = fp?.placement ? courtyard(String(fp.footprint).split(':')[1]) : null;
        if (!court)
            return [];
        const { bx, by } = placedCourtyard(fp.placement, court), bottom = fp.placement.side === 'bottom';
        for (let up = 4; up <= 10; up += 2) {
            const z = bottom ? [-up, 0] : [1.6, 1.6 + up];
            const corners = [];
            for (const x of bx) for (const y of [-by[0], -by[1]]) for (const zz of z) corners.push(frame.point([x, y, zz]));
            const cells = cellsInBox(g, { min: [0, 1, 2].map(a => Math.min(...corners.map(p => p[a]))), max: [0, 1, 2].map(a => Math.max(...corners.map(p => p[a]))) }).filter(free);
            if (cells.length)
                return cells;
        }
        return [];
    };
    // A part's end: its lead's keep-out, else the free cells beside it.
    const goalOf = pid => {
        const lead = [...(leads.get(pid) ?? [])].filter(free);
        if (lead.length)
            return { cells: new Set(lead), at: 'its lead\'s keep-out' };
        const set = new Set(), [n0, n1] = [g.n[0], g.n[0] * g.n[1]];
        for (let c = 0; c < g.size; c++)
            if (taken[c] && ownerOf(c)?.placement === pid)
                for (const m of [c + 1, c - 1, c + n0, c - n0, c + n1, c - n1])
                    if (m >= 0 && m < g.size && free(m))
                        set.add(m);
        return { cells: set, at: 'beside it' };
    };
    const majority = cells => { const n = new Map(); for (const c of cells) if (label[c]) n.set(label[c], (n.get(label[c]) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0; };
    const pt = c => centreOf(g, c).map(r1);

    const unplaced = [], noCable = [], pairs = [];
    const targets = new Map();
    for (const entry of offBoard) {
        const placed = [...new Set((coverage.find(x => x.part === entry.part)?.placements ?? []).map(id => String(id).split('/')[0]))].filter(id => design.placed.some(p => p.id === id));
        if (!placed.length) { unplaced.push({ part: entry.part, refs: entry.refs, onBoard: entry.onBoard ?? [] }); continue; }
        for (const ref of entry.refs) {
            const fp = footprints.find(f => f.ref === ref);
            const cable = cableOf(fp?.footprint);
            if (!cable) { noCable.push({ ref, footprint: fp?.footprint ?? null }); continue; }
            for (const pid of placed) {
                if (!targets.has(pid)) targets.set(pid, []);
                targets.get(pid).push({ entry, ref, cable });
            }
        }
    }
    const results = [];
    for (const [pid, wants] of targets) {
        // Clearance to everything but the part itself: its lead lies against it where it leaves it.
        const dT = distanceTransform(g, c => taken[c] === 1 && ownerOf(c)?.placement !== pid);
        const clear = new Float32Array(g.size);
        for (let c = 0; c < g.size; c++)
            clear[c] = taken[c] ? 0 : clearanceOf(g, dT[c]);
        const goal = goalOf(pid);
        for (const w of wants) {
            const start = startOf(w.ref);
            const base = { part: w.entry.part, ref: w.ref, placement: pid, cableMm: w.cable.diameterMm, wires: w.cable.wires };
            if (!start.length || !goal.cells.size) {
                results.push({ ...base, leastMm: null, way: !start.length ? `no free room at ${w.ref}` : `no free room ${goal.at}` });
                continue;
            }
            const ls = majority(start), lg = majority(goal.cells), inside = ls > 0 && ls === lg;
            const startSet = new Set(start);
            const open = c => !taken[c] && (!inside || label[c] === ls || startSet.has(c) || goal.cells.has(c));
            const found = widestWay(g, start, goal.cells, open, clear);
            if (!found) {
                results.push({ ...base, leastMm: null, way: 'none' });
                continue;
            }
            const exit = inside ? null : found.cells.find(c => outside[c]);
            // What pinches the way where it is narrowest: the nearest body there but the part.
            let pinch = null, best = Infinity;
            const [ci, cj, ck] = [found.at % g.n[0], Math.floor(found.at / g.n[0]) % g.n[1], Math.floor(found.at / (g.n[0] * g.n[1]))];
            const reach = Math.ceil((found.leastMm + 1.5 * g.h) / g.h) + 1;
            for (let k = Math.max(0, ck - reach); k <= Math.min(g.n[2] - 1, ck + reach); k++)
                for (let j = Math.max(0, cj - reach); j <= Math.min(g.n[1] - 1, cj + reach); j++)
                    for (let i = Math.max(0, ci - reach); i <= Math.min(g.n[0] - 1, ci + reach); i++) {
                        const c = i + g.n[0] * (j + g.n[1] * k), o = taken[c] ? ownerOf(c) : null;
                        const dd = (i - ci) ** 2 + (j - cj) ** 2 + (k - ck) ** 2;
                        if (o && o.placement !== pid && dd < best) { best = dd; pinch = o.name; }
                    }
            results.push({ ...base, leastMm: found.leastMm, way: inside ? 'inside' : exit !== undefined && exit !== null ? `out through an opening at ${JSON.stringify(pt(exit))}` : 'outside', lengthMm: r1(found.cells.length * g.h), narrowestAt: pt(found.at), pinchedBy: pinch });
        }
    }
    // Pair each part's connectors with its placements so that the narrowest way is widest.
    const margin = r => (r.leastMm === null ? -Infinity : r.leastMm - r.cableMm / 2);
    const chosen = [];
    for (const entry of offBoard) {
        const rs = results.filter(r => r.part === entry.part);
        const refs = [...new Set(rs.map(r => r.ref))], pids = [...new Set(rs.map(r => r.placement))];
        const get = (ref, pid) => rs.find(r => r.ref === ref && r.placement === pid);
        if (refs.length && refs.length === pids.length && refs.length <= 6) {
            let bestPerm = null, bestScore = -Infinity;
            const permute = (left, acc) => {
                if (!left.length) { const s = Math.min(...acc.map((pid, k) => margin(get(refs[k], pid)))); if (s > bestScore || !bestPerm) { bestScore = s; bestPerm = acc; } return; }
                for (const pid of left) permute(left.filter(x => x !== pid), [...acc, pid]);
            };
            permute(pids, []);
            chosen.push(...bestPerm.map((pid, k) => get(refs[k], pid)).filter(Boolean));
        }
        else {
            const picked = new Set();
            for (const pid of pids) picked.add(rs.filter(r => r.placement === pid).sort((a, b) => margin(b) - margin(a))[0]);
            for (const ref of refs) picked.add(rs.filter(r => r.ref === ref).sort((a, b) => margin(b) - margin(a))[0]);
            chosen.push(...[...picked].filter(Boolean));
        }
    }
    const short = chosen.filter(r => margin(r) < 0);
    const why = [
        ...unplaced.map(u => `"${u.part}" (through ${u.refs.join(', ')}${u.onBoard.length ? `; ${u.onBoard.join(', ')} on the board` : ''}) is placed nowhere in the body, so its lead has no way`),
        ...noCable.map(n => `${n.ref}'s lead is not known (${n.footprint ?? 'no footprint'} is no row of CABLES)`),
        ...short.map(r => r.leastMm === null ? `${r.ref}'s lead (a ${r.cableMm} mm cable) has no way to ${r.placement} (${r.way})` : `${r.ref}'s lead to ${r.placement} (a ${r.cableMm} mm cable, ${r.way}) is pinched to ${r2(2 * r.leastMm)} mm at ${JSON.stringify(r.narrowestAt)} by ${r.pinchedBy ?? 'a part'}`),
    ];
    const fix = [
        ...unplaced.map(u => `place "${u.part}" as a bought part, name it in finish's coverage, and give its lead a way to ${u.refs.join(', ')}.`),
        ...noCable.map(n => `add the lead of ${n.footprint} to CABLES (board-fit.mjs) with its wire's diameter and its source.`),
        ...short.map(r => r.leastMm === null ? `open a way at least ${r.cableMm} mm wide from ${r.ref} to ${r.placement}: a hole or a slot where the lead leaves the case, or move ${r.placement} inside the body.` : `widen the way at ${JSON.stringify(r.narrowestAt)} (move or cut ${r.pinchedBy ?? 'the part there'}) to at least ${r.cableMm} mm.`),
    ];
    return {
        state: why.length ? 'fail' : 'pass',
        numbers: { gridMm: g.h, closeMm: BODY_CLOSE_MM, cables: chosen.map(r => ({ ref: r.ref, placement: r.placement, cableMm: r.cableMm, leastMm: r.leastMm, way: r.way, ...(r.lengthMm ? { lengthMm: r.lengthMm } : {}), ...(r.pinchedBy ? { pinchedBy: r.pinchedBy, narrowestAt: r.narrowestAt } : {}) })), unplaced: unplaced.map(u => u.part) },
        why: why.length ? why.slice(0, 8).join('; ') : null,
        fix: fix.length ? fix.slice(0, 8).join(' ') : null,
    };
}
const r2 = v => Math.round(v * 100) / 100;

/**
 * The fit gate. `design`: ./mech-engineer.mjs `readDesign`; `report`: the design's own `commandagi check`; `boxes`: each
 * placement's shipped box in the assembly; `coverage`: finish's (the battery, cables and cells checks read it; at
 * check it is null); `run`: `commandagi <args>` on the step's 3D service; `graphOf`: a code file's graph;
 * `courtyardOf`: a KiCad footprint's courtyard; `meshesOf`: a 3MF's objects, every body ({ name, positions }).
 * → null when the folder has no designed board (ee/result.json), else { checks, problems }
 */
export async function fitGate({ dir, stem, design, report, boxes = {}, coverage = null, run, graphOf, courtyardOf, meshesOf = null }) {
    const eeDir = path.join(dir, 'ee');
    if (!existsSync(path.join(eeDir, 'result.json')))
        return null;
    const record = JSON.parse(readFileSync(path.join(eeDir, 'result.json'), 'utf8'));
    const checks = [], problems = [];
    const say = (id, state, numbers, why, fix) => {
        checks.push({ id, state, numbers, ...(why ? { why } : {}), ...(fix ? { fix } : {}) });
        if (state === 'fail')
            problems.push(`fit ${id}: ${why}${fix ? ` Fix: ${fix}` : ''}`);
    };
    const ALL = ['board_inside', 'board_clearance', 'board_interference', 'reach', 'mounting', 'battery', 'visible', 'cables', 'cells'];
    const board = design.placed.find(p => p.rel === 'parts/Board.3d.tsx');
    if (!board || !report) {
        const why = !board ? 'the board (parts/Board.3d.tsx) is placed nowhere in the assembly' : 'the design does not build, so nothing of the board\'s fit is measured';
        for (const id of ALL)
            say(id, 'fail', {}, why, !board ? 'place parts/Board.3d.tsx in the assembly as it is.' : 'make the design build, then check again.');
        return { checks, problems };
    }
    const width = record.outline?.widthMm ?? 0, depth = record.outline?.depthMm ?? 0;
    const frame = frameOf(board.placement);
    const B = `design/${board.id}/`;
    // What does not ship (keep-outs, the buyer's own things) blocks nothing; nor do the board's own bodies.
    const refs = new Set(design.placed.flatMap(p => (p.allReference ? [] : p.reference.map(r => `${p.id}/${r}`))));
    const wholeRef = new Set(design.placed.filter(p => p.allReference).map(p => p.id));
    const clamps = new Set(design.fasteners.filter(f => (f.clamped ?? []).some(c => String(c).split('/')[0] === board.id)).map(f => f.id));
    const placementOf = id => design.placed.find(p => p.id === id.split('/')[0]);
    const blocks = id => {
        if (!id.startsWith('design/') || id.startsWith(B))
            return false;
        const own = id.slice('design/'.length);
        return !refs.has(own) && !wholeRef.has(own.split('/')[0]);
    };
    // A body of the design by its id there (`<placement>/<body>`, or the placement's id for a part of one body).
    const bodyOf = own => {
        const [pid, bid] = own.split('/');
        const p = design.placed.find(x => x.id === pid);
        return p?.bodies?.find(b => b.id === bid) ?? (p?.bodies?.length === 1 ? p.bodies[0] : null);
    };
    // A sight line passes what does not ship, a clear part, and the part that looks.
    const hides = (id, looker) => {
        if (!id.startsWith('design/'))
            return false;
        const own = id.slice('design/'.length);
        return own.split('/')[0] !== looker && !refs.has(own) && !wholeRef.has(own.split('/')[0]) && !bodyOf(own)?.engineering?.clear;
    };
    const nameOf = (id, name) => String(name ?? id).replace(/^design\//, '');

    // The board's own extent in its frame, from the kernel: its STEP and the envelopes of the parts the STEP lacks.
    const seen = await run(['threed', 'observe', board.abs, '--folder', dir]);
    const own = (JSON.parse(seen.stdout || 'null')?.bodies ?? []).filter(b => b.bounds && !board.keepOuts.some(k => k.id === String(b.id)));
    const zlo = Math.min(0, ...own.map(b => b.bounds.min[2])), zhi = Math.max(1.6, ...own.map(b => b.bounds.max[2]));
    const solids = own.map(b => String(b.id)).filter(id => !board.keepOuts.some(k => k.id === id));

    // The assembly's shipped box: a probe runs to 2 mm past it.
    const all = Object.values(boxes);
    const outer = all.length ? { min: [0, 1, 2].map(i => Math.min(...all.map(b => b.min[i]))), max: [0, 1, 2].map(i => Math.max(...all.map(b => b.max[i]))) } : { min: [-500, -500, -500], max: [500, 500, 500] };

    // The probes: each in a frame (the board's, `probes`, or a viewed part's), its solid in that frame's file.
    const probes = [];
    const frames = [{ id: 'probes', file: 'FitProbes.3d.tsx', placement: board.placement, frame, lines: [], of: 'the board' }];
    const probe = (kind, label, at, dir, size, extra = {}, f = frames[0]) => {
        const id = `q${probes.length + 1}`, length = r3(exitOf(outer, f.frame.point(at), f.frame.dir(dir)) + 2);
        probes.push({ id, key: `${f.id}/${id}`, kind, label, at, dir, length, start: f.frame.point(at), axis: f.frame.dir(dir), ...extra });
        f.lines.push(extra.radius ? rayCylinder(id, label, at, dir, extra.radius, length) : probeSolid(id, label, at, dir, size, length));
    };
    const c = FIT.clearanceMm;
    // Six sides, three rays a side, from inside the outline at the board's mid-thickness.
    const mid = [width / 2, -depth / 2, 0.8];
    const sides = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
    for (const [side, dir] of Object.entries(sides))
        for (const f of [0.25, 0.5, 0.75]) {
            const at = dir[2] ? [width * f, -depth * (1 - f), 0.8] : dir[0] ? [mid[0], -depth * f, 0.8] : [width * f, mid[1], 0.8];
            probe('side', `side ${side} ${f}`, at, dir, [0.5, 0.5], { side });
        }
    // The clearance slabs: c wide along each edge, from under the board's lowest part to over its tallest; c over that.
    const slab = (side, min, max) => {
        const id = `q${probes.length + 1}`;
        probes.push({ id, key: `probes/${id}`, kind: 'slab', side });
        frames[0].lines.push(boxSolid(id, `clearance ${side}`, min, max));
    };
    slab('left edge', [-c, -depth, zlo], [0, 0, zhi]);
    slab('right edge', [width, -depth, zlo], [width + c, 0, zhi]);
    slab('top edge', [0, 0, zlo], [width, c, zhi]);
    slab('bottom edge', [0, -depth - c, zlo], [width, -depth, zhi]);
    slab('over its tallest part', [0, -depth, zhi], [width, 0, zhi + c]);
    // What a person reaches, and what is seen, from the board's footprints.
    const pcb = existsSync(eeDir) ? readdirSync(eeDir).find(f => /\.pcb\.tsx$/.test(f)) : null;
    let access = [], sight = [], footprints = [], accessError = null;
    const prettyDir = pcb ? path.join(eeDir, `${pcb.replace(/\.pcb\.tsx$/, '')}.pretty`) : null;
    const courtyard = name => { const f = path.join(prettyDir, `${name}.kicad_mod`); return existsSync(f) ? courtyardOf(readFileSync(f, 'utf8')) : null; };
    if (pcb) {
        try {
            const graph = (await graphOf(path.join(eeDir, pcb))).graph;
            footprints = footprintsOf(graph);
            access = accessOf({ graph, outline: record.outline, courtyard });
            sight = sightOf({ graph, courtyard });
        }
        catch (e) {
            accessError = e.message;
        }
    }
    for (const a of access)
        probe('reach', `reach ${a.ref}`, a.at, a.dir, a.size, { access: a });
    // A sight line is a thin cylinder: what it meets stands in the way.
    const RAY = 0.25;
    for (const s of sight)
        for (const [k, r] of coneRays(s.dir, s.coneDeg).entries())
            probe('sight', `sight ${s.ref} ${k}`, s.at, r.dir, null, { radius: RAY, sight: s, deg: r.deg, looker: board.id });
    // A placed part's view: its area (a display's active area) straight out, or its cone, in the part's own frame.
    const viewed = design.placed.flatMap(p => (p.bodies ?? []).filter(b => b.engineering?.view).map(b => ({ placement: p, body: b, view: b.engineering.view })));
    const viewProblems = [];
    for (const [k, v] of viewed.entries()) {
        const f = { id: `view${k + 1}`, file: `FitView${k + 1}.3d.tsx`, placement: v.placement.placement, frame: frameOf(v.placement.placement), lines: [], of: v.placement.name };
        frames.push(f);
        const axis = v.view.facing ?? [0, 0, 1], label = `view ${v.placement.id}`;
        const extra = { view: v, looker: v.placement.id };
        if (v.view.diameter)
            probe('view', label, v.view.at, axis, null, { ...extra, radius: v.view.diameter / 2 }, f);
        else if (v.view.size) {
            if (axis.filter(x => Math.abs(x) > 1e-9).length !== 1)
                viewProblems.push(`${v.placement.id}: its view's size is read across its frame's axes, so it faces along one of them, not ${JSON.stringify(axis)}`);
            else
                probe('view', label, v.view.at, axis, v.view.size, extra, f);
        }
        else
            for (const [j, r] of coneRays(axis, v.view.coneDeg ?? 0).entries())
                probe('view', `${label} ${j}`, v.view.at, r.dir, null, { ...extra, radius: RAY, deg: r.deg }, f);
    }

    // Not a dotfolder: the kernel reads no placed file of one. Removed after, as runs/mechanical/ keeps only answers.
    const probeDir = path.join(dir, 'runs', 'mechanical', 'fit');
    await mkdir(probeDir, { recursive: true });
    let out, mesh = null;
    const against = but => [...design.placed.filter(p => p.id !== but && !p.allReference).map(p => `design/${p.id}`), ...(design.fasteners ?? []).map(f => `design/${f.id}`)];
    const place = p => JSON.stringify({ position: p?.position ?? [0, 0, 0], quaternion: p?.quaternion ?? [0, 0, 0, 1], scale: p?.scale ?? 1 });
    try {
        for (const f of frames) {
            const mine = probes.filter(p => p.key.startsWith(`${f.id}/`));
            await writeFile(path.join(probeDir, f.file), [`// The fit probes of the board (the mechanical engineer's fit gate; removed after), in the frame of ${f.of}.`, 'export default () => (', '  <part name="fit probes">', ...f.lines, ...mine.map(p => `    <body id="${p.id}" name="${p.label ?? p.side}" engineering={{ process: "reference" }} />`), '  </part>', ');', ''].join('\n'));
        }
        await writeFile(path.join(probeDir, 'fit.3d.tsx'), [
            `// The fit probe of ${stem}.3d.tsx (the mechanical engineer's fit gate; removed after): the design, and the probes where the board and each viewed part are.`,
            'export default () => (',
            '  <assembly name="fit">',
            `    <externalPart id="design" name="design" fileName="../../../${stem}.3d.tsx" importer="3d" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`,
            ...frames.map(f => `    <externalPart id="${f.id}" name="${f.id}" fileName="${f.file}" importer="3d" placement={${place(f.placement)}} operation="new" />`),
            // Each probe against what may stand in its way only: never another probe, nor a part that does not ship;
            // the board's probes not against the board (its STEP is the costliest body to cut, and it blocks none).
            `    <check id="fit-probes" kind="interference" bodies={${JSON.stringify(probes.filter(p => p.key.startsWith('probes/')).map(p => p.key))}} against={${JSON.stringify(against(board.id))}} />`,
            ...(frames.length > 1 ? [`    <check id="fit-views" kind="interference" bodies={${JSON.stringify(probes.filter(p => !p.key.startsWith('probes/')).map(p => p.key))}} against={${JSON.stringify(against(null))}} />`] : []),
            `    <check id="fit-gap" kind="clearance" min={10} bodies={${JSON.stringify(solids.map(id => `design/${board.id}/${id}`))}} />`,
            '  </assembly>',
            ');',
            '',
        ].join('\n'));
        out = await run(['check', path.join(probeDir, 'fit.3d.tsx'), '--folder', dir, '--only', ['fit-probes', 'fit-gap', ...(frames.length > 1 ? ['fit-views'] : [])].join(','), '--json']);
        // The cables check's free space: the assembly's own tessellation, at finish (it reads finish's coverage).
        if (coverage && meshesOf) {
            const file = path.join(probeDir, `${stem}.3mf`);
            const exported = await run(['threed', 'export', design.assembly ?? path.join(dir, `${stem}.3d.tsx`), '--format', '3mf', '--out', file, '--folder', dir]);
            mesh = existsSync(file) ? meshesOf(await readFile(file)) : { error: String(exported.stderr ?? '').trim().split('\n').slice(-3).join(' ') || 'no 3MF was written' };
        }
    }
    finally {
        await rm(probeDir, { recursive: true, force: true });
    }
    let probed = null;
    try { probed = JSON.parse(out.stdout); } catch { }
    if (!probed?.checks?.some(x => x.id === 'fit-probes' && x.status !== 'skipped')) {
        const why = `the fit probe did not run: ${String(out.stderr ?? '').trim().split('\n').slice(-3).join(' ')}`;
        for (const id of ALL)
            say(id, 'fail', {}, why);
        return { checks, problems };
    }
    // Each probe's hits: the body it meets, and how far along it the shared space starts and ends.
    const hits = new Map(probes.map(p => [p.id, []]));
    const isProbe = id => frames.some(f => String(id).startsWith(`${f.id}/`));
    for (const f of probed.findings ?? []) {
        if ((f.check !== 'fit-probes' && f.check !== 'fit-views') || f.rule !== 'clash')
            continue;
        const [q, o] = isProbe(f.body?.id) ? [f.body, f.other] : [f.other, f.body];
        if (!isProbe(q?.id) || isProbe(o?.id))
            continue;
        const p = probes.find(x => x.key === q.id);
        if (!p || !(p.looker ? hides(String(o?.id), p.looker) : blocks(String(o?.id))))
            continue;
        const span = p.start && f.data?.bounds ? along(f.data.bounds, p.start, p.axis) : null;
        hits.get(p.id).push({ id: String(o.id).slice('design/'.length), name: nameOf(o.id, o.name), span });
    }

    // board_inside: each side meets a printed part.
    const printed = id => !!placementOf(id)?.printed;
    // The body's walls: the printed placements the side rays meet.
    const closers = new Set(probes.filter(p => p.kind === 'side').flatMap(p => hits.get(p.id).filter(h => printed(h.id)).map(h => h.id.split('/')[0])));
    const open = Object.keys(sides).filter(side => probes.filter(p => p.side === side && p.kind === 'side').every(p => !hits.get(p.id).some(h => printed(h.id))));
    const walls = Object.fromEntries(Object.keys(sides).map(side => {
        const first = probes.filter(p => p.side === side && p.kind === 'side').flatMap(p => hits.get(p.id).filter(h => printed(h.id) && h.span)).sort((a, b) => a.span[0] - b.span[0])[0];
        return [side, first ? `${first.name} at ${r1(first.span[0])} mm` : 'open'];
    }));
    say('board_inside', open.length ? 'fail' : 'pass', { sides: walls }, open.length ? `the board is open to the outside on its ${open.join(', ')} side(s) (rays from its middle along the board's axes meet no printed part)` : null, open.length ? 'close the body around the board on those sides (a wall, a floor or a lid), leaving only the openings its plugs and buttons need.' : null);

    // board_clearance: the slabs, and the least gap the kernel measured to a body that does not touch it.
    const slabHits = probes.filter(p => p.kind === 'slab').flatMap(p => hits.get(p.id).filter(h => !clamps.has(h.id.split('/')[0])).map(h => ({ side: p.side, body: h.name })));
    const gaps = (probed.findings ?? []).filter(f => f.check === 'fit-gap' && f.rule === 'too-near').map(f => {
        const [b, o] = String(f.body?.id).startsWith(B) ? [f.body, f.other] : [f.other, f.body];
        return { body: nameOf(o?.id, o?.name), id: String(o?.id ?? ''), of: nameOf(b?.id, b?.name), mm: f.data?.distance };
    }).filter(g => blocks(g.id) && !clamps.has(g.id.slice('design/'.length).split('/')[0]) && typeof g.mm === 'number').sort((a, b) => a.mm - b.mm);
    const least = gaps[0];
    const tight = gaps.filter(g => g.mm < c);
    const clearFail = slabHits.length > 0 || tight.length > 0;
    say('board_clearance', clearFail ? 'fail' : 'pass', { requiredMm: c, measuredWithinMm: 10, leastGapMm: least ? r3(least.mm) : null, leastTo: least?.body ?? null, within: slabHits.map(h => `${h.body} (${h.side})`).concat(tight.map(g => `${g.body} ${r3(g.mm)} mm from ${g.of}`)).slice(0, 10) },
        clearFail ? `${[...new Set(slabHits.map(h => `${h.body} stands within ${c} mm of the board's ${h.side}`)), ...tight.map(g => `${g.body} is ${r3(g.mm)} mm from ${g.of}`)].slice(0, 6).join('; ')}` : null,
        clearFail ? `move the board or the wall so that ${c} mm (one printed line) stays between them; the board touches only its standoffs and screws.` : null);

    // board_interference: the design's own check, on the board's bodies and keep-outs (an accept never covers a keep-out).
    const ownId = id => String(id ?? '').startsWith(`${board.id}/`);
    const clashes = (report.findings ?? []).filter(f => f.rule === 'clash' && (ownId(f.body?.id) || ownId(f.other?.id)) && (f.severity === 'error' || (f.suppressedBy && /keep-out/i.test(`${f.body?.name} ${f.other?.name}`))));
    const accepted = (report.findings ?? []).filter(f => f.rule === 'clash' && f.suppressedBy && (ownId(f.body?.id) || ownId(f.other?.id)) && !clashes.includes(f));
    say('board_interference', clashes.length ? 'fail' : 'pass', { clashes: clashes.length, sharedMm3: r3(clashes.reduce((s, f) => s + (f.data?.outsideThreads ?? f.data?.volume ?? 0), 0)), accepted: accepted.map(f => `${f.message} (${f.suppressedBy})`).slice(0, 5) },
        clashes.length ? clashes.slice(0, 5).map(f => f.message).join('; ') : null,
        clashes.length ? 'move what stands in the board, its parts or its keep-outs (a plug\'s room, the antenna\'s) out of them.' : null);

    // reach: each plug, slide and button the board places.
    if (accessError || !pcb)
        say('reach', 'fail', {}, accessError ? `the board's footprints were not read: ${accessError}` : 'ee/ holds no .pcb.tsx: the board\'s footprints are not known');
    else if (!access.length)
        say('reach', 'na', { parts: 0 }, 'the board places no plug, switch or button a person reaches');
    else {
        const boardStep = stepOf(design, board);
        const each = [], failed = [];
        for (const p of probes.filter(x => x.kind === 'reach')) {
            const a = p.access;
            const hs = hits.get(p.id).filter(h => h.span).sort((x, y) => x.span[0] - y.span[0]);
            if (!hs.length) {
                each.push({ ref: a.ref, use: a.use, way: 'open' });
                continue;
            }
            const first = hs[0], fp = placementOf(first.id);
            const pid = h => h.id.split('/')[0];
            const later = h => { const pl = placementOf(h.id); const st = pl ? stepOf(design, pl) : null; return st !== null && boardStep !== null && st > boardStep; };
            // A part a later step puts on and a wall of the body (a lid): a person takes it off to reach a button.
            const takenOff = h => a.use === 'press' && later(h) && closers.has(pid(h));
            // A plunger: the first part, printed and not a wall of the body, that runs out at least as far as what it passes.
            const rest = hs.filter(h => pid(h) !== fp?.id);
            if (a.use === 'press' && fp?.printed && !closers.has(fp.id) && rest.every(h => h.span[1] <= first.span[1] + 0.01 || takenOff(h))) {
                if (first.span[0] <= FIT.reachMm) {
                    each.push({ ref: a.ref, use: a.use, way: `through ${first.name}`, gapMm: r3(Math.max(first.span[0], 0)) });
                    continue;
                }
                each.push({ ref: a.ref, use: a.use, way: 'blocked', gapMm: r3(first.span[0]), by: first.name });
                failed.push({ why: `${first.name} stops ${r1(first.span[0])} mm over ${a.ref} (${a.use}); a plunger must come within ${FIT.reachMm} mm of it`, fix: `lengthen ${first.name} by ${r1(first.span[0] - FIT.reachMm / 2)} mm toward ${a.ref}, or move it onto ${a.ref}'s axis.` });
                continue;
            }
            if (hs.every(takenOff)) {
                each.push({ ref: a.ref, use: a.use, way: `under ${[...new Set(hs.map(h => h.name))].join(', ')} (taken off to reach it)` });
                continue;
            }
            const fixed = hs.find(h => !takenOff(h)) ?? first;
            each.push({ ref: a.ref, use: a.use, way: 'blocked', by: fixed.name, atMm: r1(fixed.span[0]) });
            failed.push({
                why: `${a.ref} (${a.use}, ${a.footprint.split(':')[1]}) is not reached from outside: ${fixed.name} closes its way ${r1(fixed.span[0])} mm ${a.way === 'up' ? 'over it' : `past the board's ${a.edge} edge`}`,
                fix: a.use === 'press' ? `open a hole of at least ${FIT.stemMm} mm in ${fixed.name} on ${a.ref}'s axis, or add a plunger that comes within ${FIT.reachMm} mm of it and runs out through the wall.` : `open ${fixed.name} for the ${a.use === 'plug' ? 'plug' : 'lever'} (${a.size.join(' x ')} mm) on ${a.ref}'s axis, past the board's ${a.edge} edge.`,
            });
        }
        say('reach', failed.length ? 'fail' : 'pass', { parts: each }, failed.length ? failed.map(f => f.why).join('; ') : null, failed.length ? failed.map(f => f.fix).join(' ') : null);
    }

    // mounting: the screws through the board, each through a hole on its axis.
    const holes = (board.holes ?? []).map(h => ({ ...h, world: frame.point(h.at), axis: frame.dir(h.axis ?? [0, 0, -1]) }));
    const normal = frame.dir([0, 0, 1]), midPoint = frame.point([0, 0, 0.8]);
    const used = new Map(), stray = [], tooBig = [];
    let worst = 0;
    for (const f of design.fasteners ?? []) {
        const u = unit(f.axis ?? [0, 0, -1]), d = threadOf(f.part);
        const lateral = h => { const v = sub(h.world, f.at); return norm(sub(v, mul(u, dot(v, u)))); };
        const match = holes.map(h => ({ h, off: lateral(h), par: Math.abs(dot(u, h.axis)) })).filter(m => m.par >= FIT.parallelCos && m.off <= Math.max(FIT.holeMm, ((m.h.diameter ?? 0) - (d ?? 0)) / 2)).sort((x, y) => x.off - y.off)[0];
        if (match) {
            used.set(match.h, f.id);
            worst = Math.max(worst, match.off);
            if (d && match.h.diameter && d > match.h.diameter)
                tooBig.push(`${f.id} (M${d}) in a ${match.h.diameter} mm hole`);
            continue;
        }
        // A screw whose axis crosses the board inside its outline, along its own length, and meets no hole.
        const den = dot(u, normal);
        if (Math.abs(den) < 1e-6)
            continue;
        const t = dot(sub(midPoint, f.at), normal) / den;
        if (t < -10 || t > (f.length ?? 0) + 1)
            continue;
        const local = sub(add(f.at, mul(u, t)), frame.point([0, 0, 0]));
        const ex = frame.dir([1, 0, 0]), ey = frame.dir([0, 1, 0]);
        const lx = dot(local, ex), ly = dot(local, ey);
        if (lx >= 0 && lx <= width && ly >= -depth && ly <= 0) {
            const near = holes.map(h => ({ h, off: lateral(h) })).sort((x, y) => x.off - y.off)[0];
            stray.push(`${f.id} crosses the board at (${r1(lx)}, ${r1(-ly)}) mm${near ? `, ${r3(near.off)} mm off the nearest hole (${near.h.diameter} mm)` : ''}`);
        }
    }
    const mountFail = stray.length > 0 || tooBig.length > 0 || (holes.length > 0 && used.size === 0);
    say('mounting', holes.length || stray.length ? (mountFail ? 'fail' : 'pass') : 'na', { holes: holes.length, used: used.size, screws: [...used.values()], worstOffMm: r3(worst) },
        mountFail ? [...stray, ...tooBig, ...(holes.length && !used.size ? [`no screw goes through any of the board's ${holes.length} mounting holes`] : [])].join('; ') : holes.length || stray.length ? null : 'the board has no mounting holes',
        mountFail ? 'put each screw through the board on a mounting hole\'s axis (engineering.mountingHoles of parts/Board.3d.tsx, in the board\'s frame), with a thread no wider than the hole, into a standoff under it.' : null);

    // battery: the holder of the battery the board's power record names.
    const cells = (record.power?.rails ?? []).flatMap(r => r.sources ?? []).filter(s => typeof s.capacityMah === 'number');
    if (!cells.length)
        say('battery', 'na', {}, 'the board\'s power record names no battery');
    else if (!coverage)
        say('battery', 'na', { refs: cells.map(s => s.ref) }, 'judged at finish, from its coverage');
    else {
        const refs = new Set(cells.map(s => s.ref));
        const parts = (record.coverage ?? []).filter(b => (b.refs ?? []).some(r => refs.has(r))).map(b => b.part);
        const placements = parts.flatMap(part => (coverage.find(x => x.part === part)?.placements ?? []).map(id => String(id).split('/')[0])).map(id => design.placed.find(p => p.id === id)).filter(Boolean);
        const body = Object.entries(boxes).filter(([id]) => placementOf(id)?.printed).map(([, b]) => b);
        const shell = body.length ? { min: [0, 1, 2].map(i => Math.min(...body.map(b => b.min[i]))), max: [0, 1, 2].map(i => Math.max(...body.map(b => b.max[i]))) } : null;
        const of = id => (report.findings ?? []).filter(f => f.rule === 'clash' && f.severity === 'error' && [f.body?.id, f.other?.id].some(x => String(x ?? '').split('/')[0] === id));
        const each = placements.map(p => {
            const b = boxes[p.id];
            const outside = b && shell ? Math.max(0, ...[0, 1, 2].flatMap(i => [shell.min[i] - b.min[i], b.max[i] - shell.max[i]])) : null;
            return { placement: p.id, bought: p.bought, clashes: of(p.id).length, outsideMm: outside === null ? null : r3(outside) };
        });
        const why = !placements.length ? `the battery the board is made for (${parts.join(', ') || [...refs].join(', ')}, through ${[...refs].join(', ')}) has no holder placed in the body` : each.filter(e => !e.bought || e.clashes || e.outsideMm === null || e.outsideMm > 0).map(e => `${e.placement}: ${!e.bought ? 'not a bought part' : e.clashes ? `${e.clashes} clash(es)` : e.outsideMm === null ? 'not measured' : `${e.outsideMm} mm outside the body's printed parts`}`).join('; ');
        say('battery', why ? 'fail' : 'pass', { refs: [...refs], capacityMah: cells.map(s => s.capacityMah), holders: each }, why || null, why ? 'place the holder of exactly that battery (a bought part) inside the body, clear of every other part, and name it in finish\'s coverage.' : null);
    }

    // visible: each LED and sensor sees out within its cone; each viewed part sees out through its whole area.
    {
        const items = [], failed = viewProblems.map(why => ({ why, fix: 'face the view along an axis of its part\'s frame, or give it a diameter.' }));
        const firstOn = p => hits.get(p.id).filter(h => h.span).sort((a, b) => a.span[0] - b.span[0])[0] ?? hits.get(p.id)[0];
        // A viewed part the board reaches through a lead (a panel LED on J5): its item names the connectors (`through`).
        // Placed nowhere, the cables check fails it; placed, it is held to its view like a part of the body.
        const leads = coverage ? offBoardParts(record, footprints) : [];
        const throughOf = pid => leads.find(b => (coverage.find(x => x.part === b.part)?.placements ?? []).some(id => String(id).split('/')[0] === pid))?.refs ?? null;
        const rays = (list, label, cone, axisLabel) => {
            const clear = list.filter(p => !hits.get(p.id).length), first = firstOn(list[0]);
            items.push({ [axisLabel[0]]: axisLabel[1], kind: label, rays: list.length, clear: clear.length, ...(clear.length ? { clearAtDeg: Math.min(...clear.map(p => p.deg ?? 0)) } : {}), ...(first ? { axisBy: first.name, atMm: first.span ? r1(Math.max(0, first.span[0])) : null } : {}) });
            return clear.length ? null : first;
        };
        if (accessError || !pcb)
            failed.push({ why: accessError ? `the board's footprints were not read: ${accessError}` : 'ee/ holds no .pcb.tsx: the board\'s LEDs and sensors are not known' });
        for (const s of sight) {
            const first = rays(probes.filter(p => p.kind === 'sight' && p.sight === s), s.kind, s.coneDeg, ['ref', s.ref]);
            if (first !== null)
                failed.push({ why: `${s.ref} (${s.kind}, ${s.footprint.split(':')[1]}) is not seen from outside: ${first?.name ?? 'a part'} stands${first?.span ? ` ${r1(Math.max(0, first.span[0]))} mm` : ''} over it on its axis, and every ray within ±${s.coneDeg}° meets a part`, fix: `open a light hole of at least 1 mm in ${first?.name ?? 'the part over it'} on ${s.ref}'s axis, or make that part clear (engineering.clear).` });
        }
        for (const v of viewed) {
            const list = probes.filter(p => p.kind === 'view' && p.view === v);
            if (!list.length)
                continue;
            const area = v.view.diameter ? `Ø${v.view.diameter} mm` : v.view.size ? `${v.view.size.join(' x ')} mm` : null;
            if (area) {
                const by = [...new Set(hits.get(list[0].id).map(h => h.name))];
                const first = firstOn(list[0]);
                items.push({ placement: v.placement.id, kind: 'area', area, clear: by.length === 0, ...(throughOf(v.placement.id) ? { through: throughOf(v.placement.id) } : {}), ...(by.length ? { by, atMm: first?.span ? r1(Math.max(0, first.span[0])) : null } : {}) });
                if (by.length)
                    failed.push({ why: `${v.placement.id}'s ${area} view is covered by ${by.join(', ')}${first?.span ? `, ${r1(Math.max(0, first.span[0]))} mm in front of it` : ''}`, fix: `open a window of at least ${area} (its whole view) in ${by.join(', ')}, straight in front of ${v.placement.id}, or make that part clear (engineering.clear).` });
                continue;
            }
            const first = rays(list, 'cone', v.view.coneDeg ?? 0, ['placement', v.placement.id]);
            const through = throughOf(v.placement.id);
            if (through)
                items.at(-1).through = through;
            if (first !== null)
                failed.push({ why: `${v.placement.id}${through ? ` (on ${through.join(', ')})` : ''} is not seen from outside: ${first?.name ?? 'a part'} stands in front of it, and every ray within ±${v.view.coneDeg ?? 0}° meets a part`, fix: `open a hole in ${first?.name ?? 'the part in front of it'} on ${v.placement.id}'s axis, or make that part clear (engineering.clear).` });
        }
        if (!items.length && !failed.length)
            say('visible', 'na', { items: 0 }, 'nothing on the board or in the body is to be seen: no LED, light sensor or part with a view');
        else
            say('visible', failed.length ? 'fail' : 'pass', { items }, failed.length ? failed.map(f => f.why).join('; ') : null, failed.length ? failed.map(f => f.fix).filter(Boolean).join(' ') : null);
    }

    // cables: each part off the board has a way for its lead, as wide as the cable.
    {
        const r = cablesCheck({ design, board, record, coverage, mesh, boxes, footprints, courtyard: prettyDir ? courtyard : () => null, frame });
        say('cables', r.state, r.numbers, r.why, r.fix);
    }

    // cells: the battery's holders take the cells the board's power record names.
    if (!cells.length)
        say('cells', 'na', {}, 'the board\'s power record names no battery');
    else if (!coverage)
        say('cells', 'na', { refs: cells.map(s => s.ref) }, 'judged at finish, from its coverage');
    else {
        const each = [], why = [], fix = [];
        for (const s of cells) {
            const parts = (record.coverage ?? []).filter(b => (b.refs ?? []).includes(s.ref)).map(b => b.part);
            const holders = [...new Set(parts.flatMap(part => (coverage.find(x => x.part === part)?.placements ?? []).map(id => String(id).split('/')[0])))].map(id => design.placed.find(p => p.id === id)).filter(Boolean);
            const held = holders.map(p => ({ placement: p.id, ...(p.bodies ?? []).find(b => b.engineering?.cells)?.engineering?.cells }));
            const total = held.reduce((n, h) => n + (h.count ?? 0), 0);
            const needs = s.cells ? `${s.cells} x ${s.chemistry}` : null;
            each.push({ ref: s.ref, needs, holders: held, total, volts: r3(held.reduce((v, h) => v + (h.count ?? 0) * (CELL_VOLTS[h.chemistry] ?? 0), 0)) });
            if (!s.cells) {
                why.push(`the board's power record does not say which cells ${s.ref} takes`);
                fix.push(`state Cells and Chemistry on ${s.ref} in the circuit (docs/eda-engineer.md), so the record names them.`);
                continue;
            }
            if (!holders.length) {
                why.push(`no holder of ${s.ref}'s ${needs} cells is placed`);
                fix.push(`place the holder of ${needs} cells and name it in finish's coverage.`);
                continue;
            }
            const unsaid = held.filter(h => !h.count);
            const wrong = held.filter(h => h.count && h.chemistry !== s.chemistry);
            if (unsaid.length) {
                why.push(`${unsaid.map(h => h.placement).join(', ')} say no cells (engineering.cells)`);
                fix.push(`state the cells each holder takes (engineering.cells: count and chemistry) in its part file.`);
            }
            else if (wrong.length || total !== s.cells) {
                why.push(`${s.ref} needs ${needs}; its holders take ${held.map(h => `${h.placement}: ${h.count} x ${h.chemistry}${h.size ? ` ${h.size}` : ''}`).join(', ')} (${total} in all)`);
                fix.push(`use holders that take ${needs} cells in series in all (for ${s.cells} cells: one holder of ${s.cells}, or holders whose counts add to ${s.cells}).`);
            }
        }
        say('cells', why.length ? 'fail' : 'pass', { batteries: each }, why.length ? why.join('; ') : null, fix.length ? fix.join(' ') : null);
    }
    return { checks, problems };
}
