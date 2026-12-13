/**
 * THE LIQUID UNDER A PIPETTE TIP: a volumetric model a simulated run keeps (docs/devices.md § the liquid under the tip).
 * Pure: no DOM, no files, no clock. The host builds one bench per simulated run whose world declares a pipette, and
 * the simulators drive it: the G-code simulator says where the tip is (its carrier's state), the servo hub simulator
 * says how much barrel volume the plunger opened or closed. The bench records what that moved, in the run's own
 * `liquid` stream (LIQUID_LEDGER).
 *
 * The model, and why it is no more than this. Each well is a vertical cylinder declared by its labware's definition
 * (`wells`): a bore, an inside floor, a rim. Its liquid is well mixed (one composition), its surface flat (no
 * meniscus), so volume → height is linear: level = floor + µL / (π r²), 1 mm³ = 1 µL. A draw takes liquid only from
 * the part of the column above the tip's end; the rest of the draw is air. A tip is a stack of slugs from its end up,
 * liquid or air, each well mixed; a push sends the lowest slug out first. A tip keeps a declared film (`retain_ul`)
 * when it empties, and the next liquid it draws mixes with that film: the carryover. The liquid never flows on its
 * own: no fluid dynamics, because a pipette's outcome is set by volumes and heights, which this model holds exactly,
 * and nothing a run records (plunger travel, tool places) could check a flow field. Not modelled: the tip's own volume
 * displacing liquid, a cone or round bottom, surface tension, a drop that clings to the outside, evaporation.
 */
import { csvRows } from './sources/text.js';

/** The run's own stream of the ledger: a state after each settled draw or push, and an event for each. */
export const LIQUID_LEDGER = Object.freeze({ id: 'liquid', dir: 'out', medium: 'records', format: 'liquid-ledger' });
const ROWS = 'ABCDEFGHIJKLMNOP';
const finite = Number.isFinite, positive = v => finite(v) && v > 0, pair = v => Array.isArray(v) && v.length === 2 && v.every(finite);
const EPS = 1e-9;
const r3 = v => Math.round(v * 1000) / 1000;

/** What is wrong with a labware definition's `wells` (empty when nothing is). */
export function wellsProblems(w) {
    if (!w || typeof w !== 'object' || Array.isArray(w))
        return ['wells is { grid: { rows, columns, a1_mm, pitch_mm }, shape: "cylinder", bore_mm, od_mm, floor_mm, rim_mm, capacity_ul }'];
    const out = [], g = w.grid;
    if (!g || !Number.isInteger(g.rows) || g.rows < 1 || g.rows > ROWS.length || !Number.isInteger(g.columns) || g.columns < 1 || g.columns > 48)
        out.push(`wells.grid has whole rows (1..${ROWS.length}) and columns (1..48)`);
    if (!pair(g?.a1_mm) || !pair(g?.pitch_mm) || !g.pitch_mm.every(v => v > 0))
        out.push('wells.grid.a1_mm is [x, y] in the definition\'s frame and pitch_mm [x, y] > 0 (rows run +y, columns +x)');
    if (w.shape !== 'cylinder')
        out.push('wells.shape is "cylinder" (no other well shape is modelled)');
    if (!positive(w.bore_mm) || !positive(w.od_mm) || w.od_mm < w.bore_mm)
        out.push('wells.bore_mm and od_mm are > 0, the outside no smaller than the bore');
    if (!finite(w.floor_mm) || !finite(w.rim_mm) || w.rim_mm <= w.floor_mm)
        out.push('wells.floor_mm (the inside floor) and rim_mm are heights in the definition\'s frame, the rim above the floor');
    else if (!positive(w.capacity_ul) || w.capacity_ul > ulPerMm(w) * (w.rim_mm - w.floor_mm) + EPS)
        out.push('wells.capacity_ul is > 0 and no more than the bore holds up to the rim');
    return out;
}
/** What is wrong with a tip definition's `tip` (empty when nothing is). */
export function tipProblems(t) {
    if (!t || typeof t !== 'object' || !positive(t.capacity_ul) || !finite(t.retain_ul) || t.retain_ul < 0 || t.retain_ul >= t.capacity_ul)
        return ['tip is { capacity_ul > 0, retain_ul (the film it keeps when emptied, 0 ≤ retain_ul < capacity_ul) }'];
    for (const k of ['length_mm', 'rim_od_mm', 'seat_tolerance_mm'])
        if (t[k] !== undefined && !positive(t[k]))
            return [`tip.${k} is > 0 (mm)`];
    return [];
}
/** What a pipette that seats its tips on a cone (`cone_engage_mm`) needs of the tip: its length, its rim and how far off its axis the cone may meet it. */
export function seatProblems(t) {
    const missing = ['length_mm', 'rim_od_mm', 'seat_tolerance_mm'].filter(k => !positive(t?.[k]));
    return missing.length ? [`a pipette with cone_engage_mm seats its tips, so its tip declares ${missing.join(', ')} (mm)`] : [];
}
/** What is wrong with a plunger channel's `pipette` (empty when nothing is): where the tip is, and which tip. */
export function pipetteProblems(p) {
    if (!p || typeof p !== 'object' || typeof p.carrier?.unit !== 'string' || typeof p.carrier?.channel !== 'string' || typeof p.tip !== 'string' || !p.tip)
        return ['pipette is { carrier: { unit, channel } (the unit whose tool carries the tip; its channel declares tool), tip (a ref to the tip\'s definition), cone_engage_mm? }'];
    if (p.cone_engage_mm !== undefined && !positive(p.cone_engage_mm))
        return ['pipette.cone_engage_mm is > 0: how far below a tip\'s rim the adapter cone\'s end is when the tip seals'];
    return [];
}
/** µL per mm of a well's height: its bore's area in mm². */
export const ulPerMm = w => Math.PI * (w.bore_mm / 2) ** 2;
/** The surface's height (mm, the definition's frame) of `ul` in a well. */
export const levelMm = (w, ul) => w.floor_mm + ul / ulPerMm(w);
/** Every well's name, row by row: A1, A2 … */
export const wellNames = w => Array.from({ length: w.grid.rows * w.grid.columns }, (_, i) => `${ROWS[Math.floor(i / w.grid.columns)]}${i % w.grid.columns + 1}`);
/** A well's centre [x, y] in the definition's frame, or null for a name the grid does not have. */
export function wellCentre(w, name) {
    const m = /^([A-P])([1-9][0-9]?)$/.exec(String(name));
    const r = m ? ROWS.indexOf(m[1]) : -1, c = m ? Number(m[2]) - 1 : -1;
    if (r < 0 || r >= w.grid.rows || c < 0 || c >= w.grid.columns)
        return null;
    return [w.grid.a1_mm[0] + c * w.grid.pitch_mm[0], w.grid.a1_mm[1] + r * w.grid.pitch_mm[1]];
}
/** The well nearest the point [x, y] (the definition's frame) and whether the point is in its bore or over its wall; null when over neither. */
export function wellUnder(w, [x, y]) {
    const c = Math.round((x - w.grid.a1_mm[0]) / w.grid.pitch_mm[0]), r = Math.round((y - w.grid.a1_mm[1]) / w.grid.pitch_mm[1]);
    if (r < 0 || r >= w.grid.rows || c < 0 || c >= w.grid.columns)
        return null;
    const name = `${ROWS[r]}${c + 1}`, [cx, cy] = wellCentre(w, name), d = Math.hypot(x - cx, y - cy);
    return d <= w.bore_mm / 2 ? { name, inBore: true } : d <= w.od_mm / 2 ? { name, inBore: false } : null;
}
/** A declared concentration (`1 mM`, `50 µM`, `0.1 %`): its number and unit as written, or null when there is none. */
export function concentrationOf(text) {
    const s = String(text ?? '').trim();
    if (!s)
        return null;
    const m = /^([0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?)\s*(.+)$/.exec(s);
    return m ? { value: Number(m[1]), unit: m[2].trim() } : { text: s };
}
/** A liquid's name in the ledger: its contents, with its concentration when one is declared. */
const liquidName = (contents, concentration) => concentration ? `${contents}, ${concentration}` : contents;
/**
 * What the wells hold at a run's start, from a deck file (`deck.csv` beside the world: beaker, contents,
 * concentration, volume_ul, declared, by, source; docs/devices.md § the LabRat servo hub). The newest declaration of a
 * beaker is what it holds (the later date; on the same date, the later row). `unit` names the labware unit when the
 * file has that column; else every row is of the one unit `labware` names. → { wells: { '<unit>.<well>': { ul, parts } },
 * liquids: { name: { concentration } } }.
 */
export function deckContents(text, labware) {
    const rows = csvRows(String(text ?? '')).filter(r => r.some(c => c.trim()));
    if (!rows.length)
        return { wells: {}, liquids: {} };
    const head = rows[0].map(h => h.trim()), col = n => head.indexOf(n);
    for (const need of ['beaker', 'contents', 'volume_ul'])
        if (col(need) < 0)
            throw Error(`deck.csv: no ${need} column (it has ${head.join(', ')})`);
    const newest = new Map();
    rows.slice(1).forEach((r, i) => {
        const cell = n => col(n) < 0 ? '' : (r[col(n)] ?? '').trim();
        const unit = cell('unit') || (labware.length === 1 ? labware[0].uid : null);
        if (!unit)
            throw Error(`deck.csv row ${i + 2}: name the unit (a unit column): this world has ${labware.length} units with wells`);
        const lab = labware.find(l => l.uid === unit);
        if (!lab || !wellCentre(lab.wells, cell('beaker')))
            throw Error(`deck.csv row ${i + 2}: ${unit}.${cell('beaker')} is not a well of this world`);
        const ul = Number(cell('volume_ul') || 0);
        if (!(ul >= 0) || ul > lab.wells.capacity_ul)
            throw Error(`deck.csv row ${i + 2}: volume_ul ${cell('volume_ul')} is not 0..${lab.wells.capacity_ul}`);
        const key = `${unit}.${cell('beaker')}`, at = cell('declared'), was = newest.get(key);
        if (!was || at >= was.at)
            newest.set(key, { at, ul, contents: cell('contents'), concentration: cell('concentration') });
    });
    const wells = {}, liquids = {};
    for (const [key, d] of newest) {
        if (!d.ul || !d.contents)
            continue;
        const name = liquidName(d.contents, d.concentration);
        liquids[name] = { concentration: concentrationOf(d.concentration) };
        wells[key] = { ul: d.ul, parts: { [name]: d.ul } };
    }
    return { wells, liquids };
}
const scaled = (parts, k) => Object.fromEntries(Object.entries(parts).map(([n, v]) => [n, v * k]));
const added = (a, b) => { const out = { ...a }; for (const [n, v] of Object.entries(b)) out[n] = (out[n] ?? 0) + v; return out; };
const sum = parts => Object.values(parts).reduce((s, v) => s + v, 0);
const rounded = parts => Object.fromEntries(Object.entries(parts).filter(([, v]) => v > 1e-6).map(([n, v]) => [n, r3(v)]));
/**
 * One simulated run's liquid: the wells of its labware, the tip on its pipette, and what spilled.
 *
 *   labware   [{ uid, wells, position, rotation }]: each unit whose definition declares wells, placed (world mm, rad)
 *   carrier   { uid, channel, tool: { origin_mm, sign? }, position, rotation }: the unit whose tool carries the tip; a
 *             state's x, y, z put the tip's end at origin_mm + sign · (x, y, z) in its model's frame (pose.js unitPose)
 *   tip       the tip definition's `tip` { capacity_ul, retain_ul, length_mm?, rim_od_mm?, seat_tolerance_mm? }
 *   seat      { cone_engage_mm, tips: [{ id, end: [x, y, z] }] }: the pipette seats its tips (below), each tip standing
 *             upright with its end at `end` (world mm). Without it, the tip is on the pipette from the start.
 *   start     { wells, liquids } (deckContents), or a ledger state record to continue from
 *   onRecord  each record of the ledger stream
 *
 * Seating a tip (labrat deck.json head.cone_engage). With no tip on, the carrier's tool place is where a seated tip's
 * end would be, so the adapter cone's end is the tip's length less cone_engage_mm above it. A tip seats when the cone's
 * end comes down into its rim within seat_tolerance_mm of its axis and on to cone_engage_mm below the rim: the seal.
 * From then on the tip is on and moves with the carrier. A cone that meets a rim further off its axis than that strikes
 * the rim and does not seat; a cone that leaves a rim before the seal does not seat either. Both are events of the
 * ledger, and the tip stays where it stood. A draw or a push with no tip on moves air through the bare cone: an event,
 * not in the ledger. Nothing pulls a tip off: it stays on until the run ends.
 */
export function createLiquidBench({ labware, carrier, tip, seat = null, start = {}, onRecord = () => { } }) {
    const wells = new Map(), liquids = { ...(start.liquids ?? {}) };
    for (const lab of labware)
        for (const name of wellNames(lab.wells))
            wells.set(`${lab.uid}.${name}`, { lab, name, ul: 0, parts: {} });
    for (const [key, w] of Object.entries(start.wells ?? {})) {
        const well = wells.get(key);
        if (!well)
            throw Error(`the ledger names ${key}, which is not a well of this world`);
        well.parts = { ...(w.parts ?? w.contents ?? {}) };
        well.ul = sum(well.parts);
    }
    let place = null, stack = (start.tip?.slugs ?? []).map(s => ({ ...s })), spilled = { ...(start.spilled ?? {}) }, unplaced = start.unplaced_ul ?? 0, op = null;
    // Seating: the tip on the cone (its id, or null), the tips taken and those that still stand, and the rim the cone is in.
    let on = seat ? start.tip?.on ?? null : undefined, engaging = null;
    const taken = new Set(seat ? start.tip?.taken ?? (on ? [on] : []) : []);
    const standing = new Map((seat?.tips ?? []).filter(t => !taken.has(t.id)).map(t => [t.id, t.end]));
    const rise = seat ? tip.length_mm - seat.cone_engage_mm : 0;
    const turn = ([x, y, z], r) => { const c = Math.cos(r), s = Math.sin(r); return [x * c - y * s, x * s + y * c, z]; };
    /** The tip's end in the world for the carrier's machine place. */
    const tipEnd = ({ x, y, z }) => {
        const sign = carrier.tool.sign ?? [1, 1, 1], local = carrier.tool.origin_mm.map((o, i) => o + sign[i] * [x, y, z][i]);
        return turn(local, carrier.rotation ?? 0).map((v, i) => v + (carrier.position?.[i] ?? 0));
    };
    /** The lowest point of what the carrier holds: the tip's end, or with no tip on, the bare cone's end. */
    const endOf = machine => {
        const p = tipEnd(machine);
        if (on === null)
            p[2] += rise;
        return p;
    };
    /** The cone's end moved from `a` to `b` (world mm) with no tip on: into a standing tip's rim, it seats it or says why not. */
    function engage(a, b) {
        const n = Math.max(1, Math.ceil(Math.hypot(...b.map((v, i) => v - a[i])) / 0.1)), r = tip.rim_od_mm / 2;
        for (let k = 0; k <= n && on === null; k++) {
            const p = a.map((v, i) => v + (b[i] - v) * k / n);
            if (engaging) {
                if (p[2] < standing.get(engaging.id)[2] + tip.length_mm && engaging.said)
                    continue;
                if (p[2] >= standing.get(engaging.id)[2] + tip.length_mm) {
                    if (!engaging.said)
                        onRecord({ src: 'sim', kind: 'event', ev: 'tip-not-seated', tip: engaging.id, why: 'short', short_mm: r3(engaging.deepest), text: `the cone left tip ${engaging.id}'s rim ${r3(engaging.deepest)} mm short of the seal: not seated` });
                    engaging = null;
                    continue;
                }
            }
            else
                for (const [id, end] of standing) {
                    const off = Math.hypot(p[0] - end[0], p[1] - end[1]);
                    if (p[2] >= end[2] + tip.length_mm || off >= r)
                        continue;
                    engaging = { id, off, deepest: Infinity, said: off > tip.seat_tolerance_mm };
                    if (engaging.said)
                        onRecord({ src: 'sim', kind: 'event', ev: 'tip-not-seated', tip: id, why: 'off-axis', off_mm: r3(off), text: `the cone met tip ${id}'s rim ${r3(off)} mm off its axis, past the ${tip.seat_tolerance_mm} mm it centres from: it strikes the rim and does not seat` });
                    break;
                }
            if (!engaging || engaging.said)
                continue;
            const seal = standing.get(engaging.id)[2] + tip.length_mm - seat.cone_engage_mm;
            engaging.deepest = Math.min(engaging.deepest, p[2] - seal);
            if (p[2] <= seal + EPS) {
                on = engaging.id;
                taken.add(on);
                standing.delete(on);
                stack = [];
                onRecord({ src: 'sim', kind: 'event', ev: 'tip-seated', tip: on, off_mm: r3(engaging.off), text: `tip ${on} seated on the cone ${r3(engaging.off)} mm off its axis: it moves with ${carrier.uid} from here` });
                engaging = null;
                onRecord(state());
            }
        }
    }
    /** The well the point `p` (world mm) is in or over, in the labware's frame: { key, well, z, inBore } or null. */
    const where = p => {
        for (const lab of labware) {
            const local = turn(p.map((v, i) => v - (lab.position?.[i] ?? 0)), -(lab.rotation ?? 0)), u = wellUnder(lab.wells, local);
            if (u)
                return { key: `${lab.uid}.${u.name}`, well: wells.get(`${lab.uid}.${u.name}`), z: local[2], inBore: u.inBore };
        }
        return null;
    };
    const liquidIn = () => stack.filter(s => !s.air).reduce((t, s) => t + s.ul, 0);
    const airIn = () => stack.filter(s => s.air).reduce((t, s) => t + s.ul, 0);
    /** A slug drawn in at the tip's end, merged with the one there when it is of the same kind (liquid mixes; air joins air). */
    const enter = slug => {
        const end = stack[0];
        if (end && !!end.air === !!slug.air) {
            end.ul += slug.ul;
            if (!slug.air)
                end.parts = added(end.parts, slug.parts);
        }
        else
            stack.unshift(slug);
    };
    const wellState = w => {
        const decl = w.lab.wells, ul = w.ul;
        const conc = {};
        for (const [n, v] of Object.entries(w.parts))
            if (liquids[n]?.concentration?.value !== undefined && ul > EPS)
                conc[n] = { value: r3(liquids[n].concentration.value * v / ul), unit: liquids[n].concentration.unit };
        return { ul: r3(ul), level_mm: r3(levelMm(decl, ul)), contents: rounded(w.parts), ...(Object.keys(conc).length ? { concentrations: conc } : {}) };
    };
    function state() {
        const values = { 'tip.liquid_ul': r3(liquidIn()), 'tip.air_ul': r3(airIn()), 'spilled_ul': r3(sum(spilled)) };
        const held = {};
        for (const [key, w] of wells)
            if (w.ul > EPS || w.touched) {
                held[key] = wellState(w);
                values[`${key}.ul`] = held[key].ul;
                values[`${key}.level_mm`] = held[key].level_mm;
            }
        if (unplaced)
            values.unplaced_ul = r3(unplaced);
        return { src: 'sim', kind: 'state', status: 'idle', values, wells: held, tip: { ...(seat ? { on, taken: [...taken] } : {}), slugs: stack.map(s => s.air ? { air: true, ul: r3(s.ul) } : { ul: r3(s.ul), parts: rounded(s.parts) }) }, ...(sum(spilled) > EPS ? { spilled: rounded(spilled) } : {}), ...(Object.keys(liquids).length ? { liquids } : {}) };
    }
    /** The open draw or push, recorded as one event and a state once it settles (the plunger stops, turns, or the tip moves). */
    function settle() {
        if (!op)
            return;
        const o = op;
        op = null;
        if (o.kind === 'no-tip')
            onRecord({ src: 'sim', kind: 'event', ev: 'no-tip', ul: r3(o.ul), text: `the plunger moved ${r3(o.ul)} µL with no tip on the cone: air through the bare cone, not in the ledger` });
        else if (o.kind === 'unplaced')
            onRecord({ src: 'sim', kind: 'event', ev: 'unplaced', ul: r3(o.ul), text: `the plunger moved ${r3(o.ul)} µL while the tip's place was unknown (${carrier.uid}.${carrier.channel} has said no place in this run): not in the ledger` });
        else
            onRecord({ src: 'sim', kind: 'event', ev: o.kind, well: o.well, liquid_ul: r3(o.liquid), air_ul: r3(o.air), ...(o.immersion !== undefined ? { immersion_mm: r3(o.immersion) } : {}), ...(o.kind === 'dispense' && !o.well && o.liquid > EPS ? { spilled: true } : {}) });
        onRecord(state());
    }
    function aspirate(ul, at) {
        let liquid = 0, why = null;
        if (!at?.inBore)
            why = at ? `the tip's end is over the wall of ${at.key}` : 'the tip\'s end is over no well';
        else if (at.z >= at.well.lab.wells.rim_mm)
            why = `the tip's end is ${r3(at.z - at.well.lab.wells.rim_mm)} mm above the rim of ${at.key}`;
        else {
            const level = levelMm(at.well.lab.wells, at.well.ul);
            if (op.immersion === undefined)
                op.immersion = level - at.z;
            const above = Math.max(0, Math.min(at.well.ul, (level - at.z) * ulPerMm(at.well.lab.wells)));
            liquid = Math.min(ul, above);
            if (liquid < ul)
                why = level <= at.z + EPS ? `the tip's end is ${r3(at.z - level)} mm above the surface of ${at.key}` : `the surface of ${at.key} fell to the tip's end`;
        }
        if (liquid > EPS) {
            const taken = scaled(at.well.parts, liquid / at.well.ul);
            for (const [n, v] of Object.entries(taken))
                at.well.parts[n] -= v;
            at.well.ul -= liquid;
            at.well.touched = true;
            enter({ ul: liquid, parts: taken });
            op.liquid += liquid;
        }
        const air = ul - liquid;
        if (air > EPS) {
            enter({ air: true, ul: air });
            op.air += air;
            // A draw in a well, below its rim, that meant liquid and took air: an air draw. Above the rim or over no well
            // the draw is air by intent (the cushion an aspirate starts from), and its event says so without a flag.
            if (!op.airSaid && at?.inBore && at.z < at.well.lab.wells.rim_mm) {
                op.airSaid = true;
                onRecord({ src: 'sim', kind: 'event', ev: 'air', well: at?.key ?? null, text: `air drawn: ${why}` });
            }
        }
        // Liquid past the tip's capacity reaches the syringe's barrel: the tip's slugs counted from its end.
        let from = 0;
        for (const s of stack) {
            if (!s.air && from + s.ul > tip.capacity_ul + EPS && !op.overSaid) {
                op.overSaid = true;
                onRecord({ src: 'sim', kind: 'event', ev: 'over-tip', text: `liquid reached ${r3(from + s.ul)} µL up the tip, past its ${tip.capacity_ul} µL: it is in the syringe's barrel` });
            }
            from += s.ul;
        }
    }
    function dispense(ul, at) {
        // Liquid leaves until only the film is left; the rest of the push is air (the tip's, then the barrel's).
        let left = ul, allowed = Math.max(0, liquidIn() - tip.retain_ul), out = {};
        while (left > EPS && stack.length) {
            const s = stack[0];
            if (s.air) {
                const n = Math.min(left, s.ul);
                s.ul -= n;
                left -= n;
            }
            else {
                const n = Math.min(left, s.ul, allowed);
                if (n <= EPS)
                    break;
                const part = scaled(s.parts, n / s.ul);
                for (const [k, v] of Object.entries(part))
                    s.parts[k] -= v;
                s.ul -= n;
                left -= n;
                allowed -= n;
                out = added(out, part);
            }
            if (s.ul <= EPS)
                stack.shift();
        }
        if (left > EPS) {
            // The film stays as one slug at the end; the air above it blows past.
            const film = stack.filter(s => !s.air).reduce((f, s) => ({ ul: f.ul + s.ul, parts: added(f.parts, s.parts) }), { ul: 0, parts: {} });
            stack = film.ul > EPS ? [film] : [];
        }
        const n = sum(out);
        if (n <= EPS)
            return;
        op.liquid += n;
        // A drop falls into the bore the tip's end is over, at any height above the floor; else onto the deck.
        if (at?.inBore) {
            at.well.parts = added(at.well.parts, out);
            at.well.ul += n;
            at.well.touched = true;
            if (at.well.ul > at.well.lab.wells.capacity_ul + EPS && !op.overflowSaid) {
                op.overflowSaid = true;
                onRecord({ src: 'sim', kind: 'event', ev: 'overflow', well: at.key, text: `${at.key} holds ${r3(at.well.ul)} µL, past its ${at.well.lab.wells.capacity_ul} µL` });
            }
        }
        else
            spilled = added(spilled, out);
    }
    return {
        /** The carrier's state (machine x, y, z): where the tip's end is now. A move settles the draw or push before it. */
        at(machine) {
            const p = tipEnd(machine);
            if (place && p.every((v, i) => Math.abs(v - place[i]) < 1e-6))
                return;
            settle();
            const was = place;
            place = p;
            if (on === null) {
                const cone = q => [q[0], q[1], q[2] + rise];
                engage(cone(was ?? p), cone(p));
            }
        },
        /** The plunger opened (`ul` > 0) or closed (< 0) that much barrel volume: through the tip's end, liquid or air. */
        draw(ul) {
            if (!(Math.abs(ul) > EPS))
                return;
            const kind = !place ? 'unplaced' : on === null ? 'no-tip' : ul > 0 ? 'aspirate' : 'dispense', at = place && on !== null ? where(place) : null, key = at?.inBore ? at.key : null;
            if (op && (op.kind !== kind || op.well !== key))
                settle();
            op ??= { kind, well: key, liquid: 0, air: 0, ul: 0 };
            if (kind === 'unplaced' || kind === 'no-tip') {
                if (kind === 'unplaced')
                    unplaced += Math.abs(ul);
                op.ul += Math.abs(ul);
                return;
            }
            if (kind === 'aspirate')
                aspirate(ul, at);
            else
                dispense(-ul, at);
        },
        settle,
        /**
         * Before a program moves the carrier: the first place on its path (G-code segments, machine mm) where the tip's
         * end would strike a well's floor or wall, or null. Checked every 0.25 mm along each segment.
         */
        contact(segments) {
            for (const s of segments) {
                const n = Math.max(1, Math.ceil(Math.hypot(...s.to.map((v, i) => v - s.from[i])) / 0.25));
                for (let k = 0; k <= n; k++) {
                    const m = s.from.map((v, i) => v + (s.to[i] - v) * k / n), at = where(endOf({ x: m[0], y: m[1], z: m[2] }));
                    if (!at || at.z >= at.well.lab.wells.rim_mm)
                        continue;
                    if (!at.inBore || at.z <= at.well.lab.wells.floor_mm) {
                        const hit = { well: at.key, line: s.line, machine: m.map(r3), surface: at.inBore ? 'floor' : 'wall', depth_mm: r3(at.inBore ? at.well.lab.wells.floor_mm - at.z : at.well.lab.wells.rim_mm - at.z) };
                        hit.text = `line ${s.line} would take the tip's end ${at.inBore ? `${hit.depth_mm} mm into the floor` : `into the wall, ${hit.depth_mm} mm below the rim,`} of ${at.key} at machine (${hit.machine.join(', ')}): refused before contact`;
                        settle();
                        onRecord({ src: 'sim', kind: 'event', ev: 'too-deep', ...hit });
                        return hit;
                    }
                }
            }
            return null;
        },
        state,
        /** The run's liquid in total (wells, the tip, spilled): what a draw or a push conserves. */
        total: () => [...wells.values()].reduce((t, w) => t + w.ul, 0) + liquidIn() + sum(spilled),
        well: key => { const w = wells.get(key); return w ? wellState(w) : null; },
        tip: () => ({ ...(seat ? { on } : {}), liquid_ul: liquidIn(), air_ul: airIn(), slugs: stack.map(s => ({ ...s })) }),
    };
}
