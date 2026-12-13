const finite = x => typeof x === 'number' && Number.isFinite(x);
export function wellNames(rows = 8, columns = 12) { if (!Number.isInteger(rows) || rows < 1 || rows > 26 || !Number.isInteger(columns) || columns < 1 || columns > 48)
    throw Error('invalid plate shape'); return Array.from({ length: columns }, (_, c) => Array.from({ length: rows }, (_, r) => `${String.fromCharCode(65 + r)}${c + 1}`)).flat(); }
export function createPlate(id, rows = 8, columns = 12, capacityUl = 200, initialUl = 0) { if (!finite(capacityUl) || !finite(initialUl) || capacityUl <= 0 || initialUl < 0 || initialUl > capacityUl)
    throw Error('invalid plate capacity / volume'); return { id, rows, columns, capacityUl, wells: Object.fromEntries(wellNames(rows, columns).map(n => [n, initialUl])) }; }
export function planTransfer({ channels = 96, volumeUl = 20, rows = 8, columns = 12 }) {
    if (!finite(volumeUl) || volumeUl <= 0 || volumeUl > 1000)
        throw Error('volume must be >0 and <=1000 uL');
    if (![1, 8, 96].includes(channels))
        throw Error('head must have 1, 8 or 96 channels');
    if (channels === 96 && (rows !== 8 || columns !== 12))
        throw Error('96-channel export requires a full 8 x 12 plate');
    if (channels === 8 && rows !== 8)
        throw Error('8-channel head requires 8 rows');
    const wells = wellNames(rows, columns), strokes = [];
    for (let i = 0; i < wells.length; i += channels)
        strokes.push({ wells: wells.slice(i, i + channels), volumeUl, newTips: true });
    return { channels, rows, columns, volumeUl, strokes, tipCount: wells.length, totalVolumeUl: wells.length * volumeUl, liquid: 'water', purpose: 'commissioning dry-run / non-biological water transfer' };
}
export function applyTransfer(source, destination, plan, { deadVolumeUl = 0 } = {}) {
    if (source.id === destination.id)
        throw Error('source and destination must differ');
    if (!finite(deadVolumeUl) || deadVolumeUl < 0)
        throw Error('invalid dead volume');
    if (source.rows !== plan.rows || source.columns !== plan.columns || destination.rows !== plan.rows || destination.columns !== plan.columns)
        throw Error('plate shape mismatch');
    const a = structuredClone(source), b = structuredClone(destination), seen = new Set();
    for (const stroke of plan.strokes) {
        if (!finite(stroke.volumeUl) || stroke.volumeUl <= 0)
            throw Error('invalid transfer volume');
        for (const well of stroke.wells) {
            if (seen.has(well))
                throw Error('duplicate well in matrix transfer');
            seen.add(well);
            if (!finite(a.wells[well]) || !finite(b.wells[well]))
                throw Error('unknown well or volume');
            if (a.wells[well] - stroke.volumeUl < deadVolumeUl)
                throw Error(`${well}: source volume / dead volume exceeded`);
            if (b.wells[well] + stroke.volumeUl > b.capacityUl)
                throw Error(`${well}: destination capacity exceeded`);
            a.wells[well] -= stroke.volumeUl;
            b.wells[well] += stroke.volumeUl;
        }
    }
    return { source: a, destination: b };
}
export function experimentMatrix(rowFactors, columnFactors) { return rowFactors.flatMap((row, r) => columnFactors.map((column, c) => ({ well: `${String.fromCharCode(65 + r)}${c + 1}`, row, column }))); }
/**
 * The labware, tips and pipettes the Opentrons exporter states, as the definitions `opentrons` 9.1.2 ships them
 * (opentrons_shared_data/data/labware/definitions/2/<load name>/1.json; docs.opentrons.com/python-api/pipettes/loading/).
 * `display` is the name the simulator's run log prints; `diameterMm` is the well's, which sets a vertical read's path.
 */
export const LABWARE = Object.freeze({
    corning_96_wellplate_360ul_flat: Object.freeze({ display: 'Corning 96 Well Plate 360 µL Flat', rows: 8, columns: 12, capacityUl: 360, diameterMm: 6.86 }),
    nest_12_reservoir_15ml: Object.freeze({ display: 'NEST 12 Well Reservoir 15 mL', rows: 1, columns: 12, capacityUl: 15000 }),
});
export const TIPS = Object.freeze({ load: 'opentrons_flex_96_tiprack_200ul', display: 'Opentrons Flex 96 Tip Rack 200 µL', capacityUl: 200 });
export const PIPETTES = Object.freeze({ flex_1channel_1000: Object.freeze({ channels: 1, minUl: 5 }), flex_8channel_1000: Object.freeze({ channels: 8, minUl: 5 }) });
const FLEX_SLOTS = ['A1', 'A2', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3'], TRASH_SLOT = 'A3', TIP_SLOTS = ['C1', 'C2', 'C3', 'B1', 'B2', 'B3'];
const ROWS = 'ABCDEFGH';
const ul = v => String(Math.round(v * 100) / 100);
const columnOf = well => Number(well.slice(1)), rowOf = well => well[0];
/** The deck of a plan: each slot's labware and each well's liquid ({ volumeUl, nmol: { component: amount } }). */
function deckOf(plate, sources) {
    const slots = new Map([[plate.slot, { load: plate.labware, lw: LABWARE[plate.labware], role: 'plate' }]]), wells = new Map();
    const well = (slot, name) => `${slot} ${name}`;
    for (const name of wellNames(8, 12))
        wells.set(well(plate.slot, name), { volumeUl: 0, nmol: {} });
    for (const s of sources) {
        const at = slots.get(s.slot);
        if (at && at.load !== s.labware)
            throw Error(`slot ${s.slot} holds ${at.load}, so source ${s.id} cannot be in ${s.labware} there`);
        if (!at)
            slots.set(s.slot, { load: s.labware, lw: LABWARE[s.labware], role: 'sources' });
        if (wells.has(well(s.slot, s.well)))
            throw Error(`source ${s.id}: ${s.slot} ${s.well} already holds another source`);
        wells.set(well(s.slot, s.well), { volumeUl: s.volumeUl, nmol: Object.fromEntries(Object.entries(s.contents ?? {}).map(([k, mM]) => [k, mM * s.volumeUl])), source: s });
    }
    return { slots, wells, key: well };
}
/** The wells one head position touches: a reservoir's trough once per nozzle, a plate's column top to bottom, or one well. */
function touched(deck, slot, well, channels, why) {
    const lw = deck.slots.get(slot)?.lw;
    if (!lw)
        throw Error(`${why}: nothing is loaded on slot ${slot}`);
    if (!wellNames(lw.rows, lw.columns).includes(well))
        throw Error(`${why}: ${well} is not a well of ${lw.display}`);
    if (channels === 1)
        return [deck.key(slot, well)];
    if (lw.rows === 1)
        return Array.from({ length: channels }, () => deck.key(slot, well));
    if (rowOf(well) !== 'A')
        throw Error(`${why}: the 8-channel head cannot reach ${well} alone; it reaches whole columns from row A`);
    return ROWS.split('').map(r => deck.key(slot, `${r}${columnOf(well)}`));
}
const label = (deck, key) => { const w = deck.wells.get(key); return w?.source ? `source ${w.source.id} (${key})` : key; };
/** Moves liquid between the deck's wells and the tips; refuses what a deck cannot do. Shared by the planner and the log replay. */
function liquid(deck, channels, { strict = true } = {}) {
    let tips = null, picked = 0, discardedUl = 0;
    const tipUl = () => Math.max(...tips.map(t => t.volumeUl));
    return {
        get picked() { return picked; },
        get discardedUl() { return discardedUl; },
        get loaded() { return !!tips; },
        pick() { if (tips && strict) throw Error('a tip is picked up while another is on'); tips = Array.from({ length: channels }, () => ({ volumeUl: 0, nmol: {} })); picked++; },
        drop() { if (!tips && strict) throw Error('a tip is dropped that is not on'); if (tips && tipUl() > 1e-9 && strict) throw Error(`a tip is dropped holding ${ul(tipUl())} uL`); tips = null; },
        aspirate(slot, well, v, why) {
            if (!tips)
                throw Error(`${why}: aspirates with no tip`);
            if (strict && v < PIPETTES_MIN - 1e-9)
                throw Error(`${why}: ${ul(v)} uL is under the pipette's ${PIPETTES_MIN} uL`);
            if (strict && tipUl() + v > TIPS.capacityUl + 1e-9)
                throw Error(`${why}: ${ul(tipUl() + v)} uL is more than a ${TIPS.capacityUl} uL tip holds`);
            const keys = touched(deck, slot, well, channels, why);
            keys.forEach((key, i) => {
                const w = deck.wells.get(key), dead = w.source?.deadVolumeUl ?? 0;
                if (strict && w.volumeUl - v < dead - 1e-9)
                    throw Error(w.source ? `${why}: ${label(deck, key)} runs dry: ${ul(w.volumeUl)} uL left, ${ul(v)} uL asked, ${ul(dead)} uL dead volume` : `${why}: ${key} holds ${ul(w.volumeUl)} uL, ${ul(v)} uL asked`);
                const f = w.volumeUl > 0 ? Math.min(1, v / w.volumeUl) : 0, t = tips[i];
                for (const [k, n] of Object.entries(w.nmol)) {
                    t.nmol[k] = (t.nmol[k] ?? 0) + n * f;
                    w.nmol[k] = n * (1 - f);
                }
                w.volumeUl -= v;
                t.volumeUl += v;
            });
        },
        dispense(slot, well, v, why) {
            if (!tips)
                throw Error(`${why}: dispenses with no tip`);
            if (slot === TRASH_SLOT) {
                tips.forEach(t => { const f = t.volumeUl > 0 ? Math.min(1, v / t.volumeUl) : 0; for (const k of Object.keys(t.nmol)) t.nmol[k] *= 1 - f; t.volumeUl -= v; });
                discardedUl += v * channels;
                return;
            }
            const keys = touched(deck, slot, well, channels, why);
            keys.forEach((key, i) => {
                const w = deck.wells.get(key), t = tips[i], cap = deck.slots.get(slot).lw.capacityUl;
                if (strict && v > t.volumeUl + 1e-9)
                    throw Error(`${why}: dispenses ${ul(v)} uL from a tip holding ${ul(t.volumeUl)} uL`);
                if (strict && w.volumeUl + v > cap + 1e-9)
                    throw Error(`${why}: ${label(deck, key)} would hold ${ul(w.volumeUl + v)} uL, over its ${cap} uL`);
                const f = t.volumeUl > 0 ? Math.min(1, v / t.volumeUl) : 0;
                for (const [k, n] of Object.entries(t.nmol)) {
                    w.nmol[k] = (w.nmol[k] ?? 0) + n * f;
                    t.nmol[k] = n * (1 - f);
                }
                t.volumeUl -= v;
                w.volumeUl += v;
            });
        },
        mix(slot, well, times, v, why) {
            if (!tips)
                throw Error(`${why}: mixes with no tip`);
            if (!Number.isInteger(times) || times < 1)
                throw Error(`${why}: a mix is a whole number of strokes`);
            if (v < PIPETTES_MIN - 1e-9 || tipUl() + v > TIPS.capacityUl + 1e-9)
                throw Error(`${why}: a ${ul(v)} uL mix is not a volume the tip can hold (${PIPETTES_MIN}–${TIPS.capacityUl} uL)`);
            for (const key of touched(deck, slot, well, channels, why))
                if (deck.wells.get(key).volumeUl < v - 1e-9)
                    throw Error(`${why}: a ${ul(v)} uL mix in ${key}, which holds ${ul(deck.wells.get(key).volumeUl)} uL`);
            // A mix leaves every volume where it was; the well is taken as mixed through.
        },
    };
}
const PIPETTES_MIN = 5;
/**
 * Plans a plate from a per-well map (docs/formats.md § Opentrons protocols). `plate`: { labware, slot } (a 96-well
 * plate); `sources`: the named reagents, each in one well of a reservoir or plate ({ id, name, labware, slot, well,
 * volumeUl loaded, deadVolumeUl, contents: { component: mM } }); `steps`, in order:
 *   { add: <source id>, volumes: { <well>: uL }, tip: 'each' | 'once', mix?: { times, volumeUl } }
 *   { series: [[<well>, …], …], transferUl, mix: { times, volumeUl }, discard: true | false, tip: 'once' | 'each' }
 * An add moves each well's volume from the source in one stroke (then mixes there). A series carries `transferUl` from
 * each well of a path to the next and mixes it, and with `discard` takes the same out of the last well to the trash, so
 * every well of the path ends with the volume it started with. `pipette`: flex_1channel_1000 (any well) or
 * flex_8channel_1000 (whole columns from row A; a reservoir's trough takes all eight nozzles).
 * Refuses, naming the step and the well, what a robot cannot do as stated: a volume a 200 uL tip cannot hold or the
 * pipette cannot meter, a well over capacity, a reagent with no source, a source that runs dry (its dead volume kept),
 * a well the head cannot reach, a reused tip that would carry another liquid back into a source, more tip racks than
 * the deck holds. → { pipette, channels, plate, sources, ops, expected: { <well>: { volumeUl, mM } }, used, tipPickups, tipRacks }.
 */
export function planPlate({ name = 'plate', pipette = 'flex_1channel_1000', plate, sources = [], steps = [] }) {
    const head = PIPETTES[pipette];
    if (!head)
        throw Error(`pipette ${pipette}: this exporter states ${Object.keys(PIPETTES).join(', ')}`);
    if (plate?.labware !== 'corning_96_wellplate_360ul_flat')
        throw Error('the plate is a corning_96_wellplate_360ul_flat');
    const ids = new Set();
    for (const s of sources) {
        if (typeof s.id !== 'string' || !s.id || ids.has(s.id))
            throw Error(`source ${s.id}: each source has its own id`);
        ids.add(s.id);
        if (!LABWARE[s.labware])
            throw Error(`source ${s.id}: labware ${s.labware} is not one this exporter states (${Object.keys(LABWARE).join(', ')})`);
        if (!finite(s.volumeUl) || s.volumeUl <= 0 || s.volumeUl > LABWARE[s.labware].capacityUl)
            throw Error(`source ${s.id}: ${s.volumeUl} uL does not fit a well of ${LABWARE[s.labware].display} (${LABWARE[s.labware].capacityUl} uL)`);
        if (!finite(s.deadVolumeUl ?? 0) || (s.deadVolumeUl ?? 0) < 0)
            throw Error(`source ${s.id}: invalid dead volume`);
        if (Object.values(s.contents ?? {}).some(c => !finite(c) || c < 0))
            throw Error(`source ${s.id}: a concentration is a finite mM at or above 0`);
    }
    for (const slot of [plate.slot, ...sources.map(s => s.slot)])
        if (!FLEX_SLOTS.includes(slot) || TIP_SLOTS.includes(slot))
            throw Error(`slot ${slot} is not free on the Flex deck: the trash is ${TRASH_SLOT}, the tips take ${TIP_SLOTS.join(', ')}`);
    const deck = deckOf(plate, sources), hand = liquid(deck, head.channels), ops = [], used = {};
    const src = Object.fromEntries(sources.map(s => [s.id, s]));
    const op = (o, why) => { ops.push(o); hand[o.op](...({ pick: [], drop: [], aspirate: [o.slot, o.well, o.volumeUl, why], dispense: [o.slot, o.well, o.volumeUl, why], mix: [o.slot, o.well, o.times, o.volumeUl, why] })[o.op]); };
    const onPlate = well => { if (!wellNames(8, 12).includes(well)) throw Error(`${well} is not a well of the plate`); return well; };
    /** A head's places for a set of wells: each well (1 channel), or each column whose eight wells all ask the same (8). */
    const heads = (wellsOf, why) => {
        if (head.channels === 1)
            return wellsOf.map(onPlate);
        const columns = [...new Set(wellsOf.map(w => columnOf(onPlate(w))))];
        for (const c of columns)
            for (const r of ROWS)
                if (!wellsOf.includes(`${r}${c}`))
                    throw Error(`${why}: the 8-channel head cannot reach ${wellsOf.find(w => columnOf(w) === c)} alone; column ${c} is not asked whole`);
        return columns.map(c => `A${c}`);
    };
    steps.forEach((step, n) => {
        const why = `step ${n + 1}`;
        if (step.add !== undefined) {
            const s = src[step.add];
            if (!s)
                throw Error(`${why}: reagent ${step.add} has no source (sources: ${Object.keys(src).join(', ') || 'none'})`);
            const map = step.volumes ?? {}, order = wellNames(8, 12).filter(w => w in map);
            for (const w of Object.keys(map))
                onPlate(w);
            const places = heads(order, why);
            if (head.channels === 8)
                for (const p of places)
                    if (ROWS.split('').some(r => map[`${r}${columnOf(p)}`] !== map[p]))
                        throw Error(`${why}: the 8-channel head moves one volume down a column; column ${columnOf(p)} asks several`);
            if (!['each', 'once'].includes(step.tip ?? 'each'))
                throw Error(`${why}: tip is 'each' or 'once'`);
            const once = step.tip === 'once';
            if (once && step.mix)
                throw Error(`${why}: a tip that mixes in a well does not go back to the source; use tip 'each'`);
            if (once)
                op({ op: 'pick' }, why);
            for (const p of places) {
                const v = map[p];
                if (!finite(v) || v <= 0)
                    throw Error(`${why}: ${p} asks ${v} uL`);
                if (once)
                    for (const key of touched(deck, plate.slot, p, head.channels, why))
                        if (deck.wells.get(key).volumeUl > 0)
                            throw Error(`${why}: a reused tip would touch ${key}'s liquid and carry it back into source ${s.id}; use tip 'each'`);
                if (!once)
                    op({ op: 'pick' }, why);
                op({ op: 'aspirate', slot: s.slot, well: s.well, volumeUl: v }, `${why}, ${p}`);
                op({ op: 'dispense', slot: plate.slot, well: p, volumeUl: v }, `${why}, ${p}`);
                if (step.mix)
                    op({ op: 'mix', slot: plate.slot, well: p, times: step.mix.times, volumeUl: step.mix.volumeUl }, `${why}, ${p}`);
                if (!once)
                    op({ op: 'drop' }, why);
                used[s.id] = (used[s.id] ?? 0) + v * head.channels;
            }
            if (once)
                op({ op: 'drop' }, why);
        }
        else if (step.series !== undefined) {
            const paths = step.series, v = step.transferUl;
            if (!Array.isArray(paths) || !paths.length || paths.some(p => !Array.isArray(p) || p.length < 2))
                throw Error(`${why}: a series is a list of paths of two wells or more`);
            if (!finite(v) || v <= 0)
                throw Error(`${why}: a series moves a volume above 0`);
            if (!['each', 'once'].includes(step.tip ?? 'once'))
                throw Error(`${why}: tip is 'each' or 'once'`);
            let heads8 = paths;
            if (head.channels === 8) {
                const byColumns = new Map();
                for (const p of paths) {
                    const key = p.map(w => columnOf(onPlate(w))).join(',');
                    if (p.some(w => rowOf(w) !== rowOf(p[0])))
                        throw Error(`${why}: the 8-channel head runs a series along a row; ${p.join(' → ')} changes row`);
                    byColumns.set(key, [...(byColumns.get(key) ?? []), rowOf(p[0])]);
                }
                for (const [key, rows] of byColumns)
                    if (rows.length !== 8 || new Set(rows).size !== 8)
                        throw Error(`${why}: the 8-channel head cannot reach the series along columns ${key} in row ${rows[0]} alone; all eight rows run it together`);
                heads8 = [...byColumns.keys()].map(key => key.split(',').map(c => `A${c}`));
            }
            for (const path of heads8) {
                path.forEach(onPlate);
                const each = step.tip === 'each';
                if (!each)
                    op({ op: 'pick' }, why);
                for (let i = 0; i + 1 < path.length; i++) {
                    if (each)
                        op({ op: 'pick' }, why);
                    op({ op: 'aspirate', slot: plate.slot, well: path[i], volumeUl: v }, `${why}, ${path[i]} → ${path[i + 1]}`);
                    op({ op: 'dispense', slot: plate.slot, well: path[i + 1], volumeUl: v }, `${why}, ${path[i]} → ${path[i + 1]}`);
                    if (step.mix)
                        op({ op: 'mix', slot: plate.slot, well: path[i + 1], times: step.mix.times, volumeUl: step.mix.volumeUl }, `${why}, ${path[i + 1]}`);
                    if (each)
                        op({ op: 'drop' }, why);
                }
                if (step.discard) {
                    if (each)
                        op({ op: 'pick' }, why);
                    op({ op: 'aspirate', slot: plate.slot, well: path.at(-1), volumeUl: v }, `${why}, ${path.at(-1)} → trash`);
                    op({ op: 'dispense', slot: TRASH_SLOT, well: null, volumeUl: v }, `${why}, ${path.at(-1)} → trash`);
                    if (each)
                        op({ op: 'drop' }, why);
                }
                if (!each)
                    op({ op: 'drop' }, why);
            }
        }
        else
            throw Error(`${why}: a step is an add or a series`);
    });
    const tipRacks = Math.ceil(hand.picked * head.channels / 96);
    if (tipRacks > TIP_SLOTS.length)
        throw Error(`${hand.picked * head.channels} tips need ${tipRacks} racks; the deck holds ${TIP_SLOTS.length}`);
    return { name, pipette, channels: head.channels, plate: { ...plate }, sources: sources.map(s => ({ ...s })), ops, expected: plateState(deck, plate.slot), used, tipPickups: hand.picked, tipRacks: Math.max(1, tipRacks), discardedUl: hand.discardedUl };
}
/** Each plate well's volume and concentrations (mM), from the deck's amounts. */
function plateState(deck, slot) {
    return Object.fromEntries(wellNames(8, 12).map(w => {
        const x = deck.wells.get(deck.key(slot, w));
        return [w, { volumeUl: x.volumeUl, mM: Object.fromEntries(Object.entries(x.nmol).filter(([, n]) => n > 0).map(([k, n]) => [k, x.volumeUl > 0 ? n / x.volumeUl : 0])) }];
    }));
}
function protocolPython({ name, description, loads, pipette, pause, body }) {
    return `from opentrons import protocol_api\n\nmetadata = {"protocolName": ${JSON.stringify(name)}, "description": ${JSON.stringify(description)}}\nrequirements = {"robotType": "Flex", "apiLevel": "2.20"}\n\ndef run(protocol: protocol_api.ProtocolContext):\n${loads.map(l => `    ${l}\n`).join('')}    trash = protocol.load_trash_bin("A3")\n    ${pipette}\n    protocol.pause(${JSON.stringify(pause)})\n${body.map(l => `    ${l}\n`).join('')}`;
}
/**
 * Exports a plan as an Opentrons Flex protocol (Python API 2.20). It never sends anything to a robot. Two plans:
 * a full-plate, uniform water transfer (`planTransfer`): the 96-channel head (one stroke), the 8-channel head (twelve
 * column strokes) or a single channel (ninety-six well strokes), 5–200 µL, one fresh tip per stroke from one 96-tip
 * rack; and a per-well map (`planPlate`): every op of the plan, one line each, so the simulator's run log reads back
 * well by well (`replayOpentronsLog`). tests/workbench/opentrons.test.mjs runs both in `opentrons_simulate` against the
 * labware and pipette definitions the Opentrons package ships.
 */
export function exportOpentrons(plan) {
    if (plan.ops)
        return exportPlate(plan);
    if (plan.rows !== 8 || plan.columns !== 12)
        throw Error('this exporter supports a full 8 x 12 plate only');
    if (!{ 96: 1, 8: 12, 1: 96 }[plan.channels] || plan.strokes.length !== { 96: 1, 8: 12, 1: 96 }[plan.channels])
        throw Error('this exporter supports the 96-, 8- and 1-channel full-plate transfers only');
    if (plan.volumeUl < 5 || plan.volumeUl > 200)
        throw Error('export volume must be 5–200 uL for this pipette/tip/labware configuration');
    if (plan.strokes.some(s => s.volumeUl !== plan.volumeUl || s.newTips !== true))
        throw Error('this exporter supports one volume and a fresh tip per stroke only');
    const v = plan.volumeUl, plates = ['source = protocol.load_labware("corning_96_wellplate_360ul_flat", "D1")', 'destination = protocol.load_labware("corning_96_wellplate_360ul_flat", "D2")'];
    if (plan.channels !== 96) {
        // The stroke's first well is where the head goes: the top of a column (8 channels) or the well itself (1).
        const heads = plan.strokes.map(s => `"${s.wells[0]}"`).join(', ');
        return protocolPython({ name: `commandagi ${plan.channels}-channel water transfer`, description: 'Commissioning example. No biological material.', loads: [...plates, 'tips = protocol.load_labware("opentrons_flex_96_tiprack_200ul", "C1")'], pipette: `pipette = protocol.load_instrument("flex_${plan.channels}channel_1000", "left", tip_racks=[tips])`, pause: `Water only. Verify labware identities, offsets, a full rack of fresh tips and at least ${v}+dead-volume uL in EVERY source well. Resume only after review.`, body: [`for well in [${heads}]:`, '    pipette.pick_up_tip()', `    pipette.aspirate(${v}, source[well])`, `    pipette.dispense(${v}, destination[well])`, '    pipette.drop_tip()'] });
    }
    return protocolPython({ name: 'commandagi 96-well water transfer', description: 'Commissioning example. No biological material.', loads: [...plates, 'adapter = protocol.load_adapter("opentrons_flex_96_tiprack_adapter", "C3")', 'tips = adapter.load_labware("opentrons_flex_96_tiprack_200ul")'], pipette: 'pipette = protocol.load_instrument("flex_96channel_1000", tip_racks=[tips])', pause: `Water only. Verify labware identities, offsets, 96 fresh tips and at least ${v}+dead-volume uL in EVERY source well. Resume only after review.`, body: ['pipette.pick_up_tip()', `pipette.aspirate(${v}, source["A1"])`, `pipette.dispense(${v}, destination["A1"])`, 'pipette.drop_tip()'] });
}
function exportPlate(plan) {
    if (!PIPETTES[plan.pipette] || !Array.isArray(plan.ops))
        throw Error('a per-well plan comes from planPlate');
    const slots = [[plan.plate.slot, plan.plate.labware], ...plan.sources.map(s => [s.slot, s.labware])].filter(([slot], i, all) => all.findIndex(([x]) => x === slot) === i);
    const racks = TIP_SLOTS.slice(0, plan.tipRacks);
    const varOf = slot => slot === plan.plate.slot ? 'plate' : `${plan.sources.find(s => s.slot === slot).labware.startsWith('nest_12_reservoir') ? 'reservoir' : 'labware'}_${slot.toLowerCase()}`;
    const at = (slot, well) => slot === TRASH_SLOT ? 'trash' : `${varOf(slot)}[${JSON.stringify(well)}]`;
    const body = plan.ops.map(o => ({
        pick: () => 'pipette.pick_up_tip()',
        drop: () => 'pipette.drop_tip()',
        aspirate: () => `pipette.aspirate(${ul(o.volumeUl)}, ${at(o.slot, o.well)})`,
        dispense: () => `pipette.dispense(${ul(o.volumeUl)}, ${at(o.slot, o.well)})`,
        mix: () => `pipette.mix(${o.times}, ${ul(o.volumeUl)}, ${at(o.slot, o.well)})`,
    })[o.op]());
    const loads = [...slots.map(([slot, load]) => `${varOf(slot)} = protocol.load_labware(${JSON.stringify(load)}, ${JSON.stringify(slot)})`), `tips = [protocol.load_labware(${JSON.stringify(TIPS.load)}, slot) for slot in ${JSON.stringify(racks)}]`];
    const loadList = plan.sources.map(s => `${s.slot} ${s.well}: ${s.name ?? s.id}, ${ul(s.volumeUl)} uL`).join('; ');
    return protocolPython({ name: `commandagi ${plan.name}`, description: 'A per-well plate map. Simulated only; no biological material.', loads, pipette: `pipette = protocol.load_instrument(${JSON.stringify(plan.pipette)}, "left", tip_racks=tips)`, pause: `Verify labware identities, offsets and ${plan.tipRacks} full rack(s) of fresh tips. Load ${loadList}. Resume only after review.`, body });
}
/**
 * Reads back `opentrons_simulate`'s run log (its own lines: "Aspirating 100.0 uL from A1 of … on slot D2 at …") into
 * the plan's deck: every pick-up, aspiration, dispense, mix and drop, in order, moves liquid as the robot would (a mix's
 * strokes are its tab-indented lines), from the sources the plan loads. → { events, plate: { <well>: { volumeUl, mM } },
 * sources: { <id>: uL left }, tips: ['C1 A1', …], discardedUl, problems }. A line about a labware the plan does not
 * load on that slot is a problem, never skipped quietly.
 */
export function replayOpentronsLog(log, plan) {
    const deck = deckOf(plan.plate, plan.sources), hand = liquid(deck, plan.channels, { strict: false }), events = [], tips = [], problems = [];
    const at = (display, slot, line) => { const lw = deck.slots.get(slot)?.lw; if (!lw || lw.display !== display) problems.push(`no ${display} on slot ${slot}: ${line}`); return !!lw && lw.display === display; };
    for (const raw of log.split('\n')) {
        const line = raw.replace(/^\t+/, ''), nested = raw.startsWith('\t');
        let m;
        try {
            if ((m = /^Picking up tip from (\S+) of (.+) on slot (\S+)$/.exec(line))) {
                if (m[2] !== TIPS.display) problems.push(`a tip from ${m[2]}`);
                tips.push(`${m[3]} ${m[1]}`);
                hand.pick();
                events.push({ op: 'pick', slot: m[3], well: m[1] });
            }
            else if ((m = /^Aspirating ([\d.]+) uL from (\S+) of (.+) on slot (\S+) at /.exec(line))) {
                if (at(m[3], m[4], line)) hand.aspirate(m[4], m[2], Number(m[1]), line);
                events.push({ op: 'aspirate', slot: m[4], well: m[2], volumeUl: Number(m[1]), ...(nested ? { inMix: true } : {}) });
            }
            else if ((m = /^Dispensing ([\d.]+) uL into Trash Bin on slot (\S+) at /.exec(line))) {
                hand.dispense(TRASH_SLOT, null, Number(m[1]), line);
                events.push({ op: 'dispense', slot: m[2], well: null, volumeUl: Number(m[1]) });
            }
            else if ((m = /^Dispensing ([\d.]+) uL into (\S+) of (.+) on slot (\S+) at /.exec(line))) {
                if (at(m[3], m[4], line)) hand.dispense(m[4], m[2], Number(m[1]), line);
                events.push({ op: 'dispense', slot: m[4], well: m[2], volumeUl: Number(m[1]), ...(nested ? { inMix: true } : {}) });
            }
            else if ((m = /^Mixing (\d+) times with a volume of ([\d.]+) ul/.exec(line)))
                events.push({ op: 'mix', times: Number(m[1]), volumeUl: Number(m[2]) });
            else if (/^Dropping tip into Trash Bin/.test(line)) {
                hand.drop();
                events.push({ op: 'drop' });
            }
            else if (/^Pausing robot operation/.test(line))
                events.push({ op: 'pause' });
        }
        catch (e) {
            problems.push(e.message);
        }
    }
    const sources = Object.fromEntries(plan.sources.map(s => [s.id, deck.wells.get(deck.key(s.slot, s.well)).volumeUl]));
    return { events, plate: plateState(deck, plan.plate.slot), sources, tips, discardedUl: hand.discardedUl, problems };
}
/** Where two plate states differ, well by well ("A3: <a> uL against <b> uL") (volume within `tol` uL, each concentration within `tol` relative). */
export function plateDifferences(a, b, tol = 1e-6) {
    const out = [];
    for (const w of wellNames(8, 12)) {
        const x = a[w], y = b[w];
        if (Math.abs(x.volumeUl - y.volumeUl) > tol)
            out.push(`${w}: ${ul(x.volumeUl)} uL against ${ul(y.volumeUl)} uL`);
        for (const k of new Set([...Object.keys(x.mM), ...Object.keys(y.mM)])) {
            const p = x.mM[k] ?? 0, q = y.mM[k] ?? 0;
            if (Math.abs(p - q) > tol * Math.max(Math.abs(p), Math.abs(q), 1e-12))
                out.push(`${w}: ${k} ${p} mM against ${q} mM`);
        }
    }
    return out;
}
/**
 * A simulated absorbance reader (a stated physical model, never a measurement): Beer–Lambert through a vertical read,
 * so the path is the liquid's height in the well (its volume over the well's area: 2.71 mm for 100 µL in the Corning
 * 360 µL plate's 6.86 mm wells), plus the plate's and the water's background. Stray light bends the response at high
 * absorbance (observed = −log10((10^−A + s)/(1 + s))), and every read has noise (`noiseOd` + `noiseRelative` × the
 * reading, Gaussian, seeded). The molar absorptivity is the model's dye, a yellow dye's order of magnitude at 450 nm,
 * not a datasheet value; nor are the stray light and the noise the Byonoy Absorbance 96's specification. The learner
 * never sees these numbers: it sees only the readings, and a fit that recovers them says the loop works, not that a
 * reader does.
 */
export const READER = Object.freeze({ instrument: 'Byonoy Absorbance 96 (simulated)', model: 'Beer–Lambert, vertical read, stray light, Gaussian noise', wavelengthNm: 450, epsilonPerMPerCm: Object.freeze({ dye: 26000 }), backgroundOd: 0.04, strayLight: 0.001, noiseOd: 0.003, noiseRelative: 0.01 });
const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/** One read of a plate (`wells`: { <well>: { volumeUl, mM } }) → [{ well, absorbance, pathMm, wavelengthNm }], column by column. */
export function readPlate(wells, { model = READER, labware = 'corning_96_wellplate_360ul_flat', seed = 1 } = {}) {
    const r = rng(seed), gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    const area = Math.PI * (LABWARE[labware].diameterMm / 2) ** 2;
    return wellNames(8, 12).map(well => {
        const w = wells[well], pathMm = w.volumeUl / area;
        const a = model.backgroundOd + Object.entries(w.mM).reduce((s, [k, c]) => s + (model.epsilonPerMPerCm[k] ?? 0) * c * 1e-3 * pathMm / 10, 0);
        const seen = -Math.log10((10 ** -a + model.strayLight) / (1 + model.strayLight));
        return { well, absorbance: Math.round((seen + (model.noiseOd + model.noiseRelative * seen) * gauss()) * 1e4) / 1e4, pathMm: Math.round(pathMm * 1e4) / 1e4, wavelengthNm: model.wavelengthNm };
    });
}
const ols = pts => {
    const n = pts.length, mx = pts.reduce((s, p) => s + p.x, 0) / n, my = pts.reduce((s, p) => s + p.y, 0) / n;
    const sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0), sxy = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
    const b = sxy / sxx, a = my - b * mx, res = pts.map(p => p.y - a - b * p.x), sse = res.reduce((s, e) => s + e * e, 0);
    const syy = pts.reduce((s, p) => s + (p.y - my) ** 2, 0), s2 = sse / Math.max(1, n - 2);
    return { a, b, n, mx, sxx, s2, r2: 1 - sse / syy, rms: Math.sqrt(sse / n), bSe: Math.sqrt(s2 / sxx), predictSe: x => Math.sqrt(s2 * (1 / n + (x - mx) ** 2 / sxx)) };
};
/**
 * The learning step: where a reading stays linear in concentration. `points`: [{ mM, absorbance }] with blanks at 0.
 * Levels are taken from the lowest up; a line is fitted to the levels taken, and the next level joins unless its mean
 * misses the line's prediction by more than `tolerance` of the signal AND by more than three standard errors (its
 * replicates' and the prediction's). → the fit over the linear levels (slope OD/mM, intercept, r², RMS residual, the
 * slope's relative standard error), `linearUpToMm` (the highest level taken), `firstNonlinearMm` (the first refused, or
 * null), the blank's SD and from it the detection and quantitation limits (3 and 10 SD over the slope), and every level.
 */
export function fitLinearRange(points, { tolerance = 0.05 } = {}) {
    const byLevel = new Map();
    for (const p of points) {
        if (!finite(p.mM) || !finite(p.absorbance))
            throw Error('a point is { mM, absorbance }, both finite');
        const k = Math.round(p.mM * 1e9) / 1e9;
        byLevel.set(k, [...(byLevel.get(k) ?? []), p.absorbance]);
    }
    const levels = [...byLevel].sort((x, y) => x[0] - y[0]).map(([mM, ys]) => {
        const mean = ys.reduce((s, y) => s + y, 0) / ys.length, sd = ys.length > 1 ? Math.sqrt(ys.reduce((s, y) => s + (y - mean) ** 2, 0) / (ys.length - 1)) : 0;
        return { mM, n: ys.length, mean, sd, ys };
    });
    if (levels[0]?.mM !== 0 || levels[0].n < 2)
        throw Error('the fit needs a blank level (0 mM) with replicates');
    if (levels.length < 4)
        throw Error('the fit needs a blank and at least three levels');
    const pts = ls => ls.flatMap(l => l.ys.map(y => ({ x: l.mM, y })));
    let taken = 3, firstNonlinearMm = null;
    for (; taken < levels.length; taken++) {
        const f = ols(pts(levels.slice(0, taken))), l = levels[taken], p = f.a + f.b * l.mM;
        const off = l.mean - p, se = Math.sqrt((l.sd / Math.sqrt(l.n)) ** 2 + f.predictSe(l.mM) ** 2);
        if (Math.abs(off) > tolerance * Math.abs(p - f.a) && Math.abs(off) > 3 * se) {
            firstNonlinearMm = l.mM;
            break;
        }
    }
    const f = ols(pts(levels.slice(0, taken))), blankSd = levels[0].sd;
    return {
        slopeOdPerMm: f.b, interceptOd: f.a, r2: f.r2, rmsOd: f.rms, slopeRelSe: f.bSe / f.b, points: f.n,
        linearUpToMm: levels[taken - 1].mM, firstNonlinearMm, blankSdOd: blankSd, lodMm: 3 * blankSd / f.b, loqMm: 10 * blankSd / f.b, tolerance,
        levels: levels.map((l, i) => ({ mM: l.mM, n: l.n, meanOd: l.mean, sdOd: l.sd, linear: i < taken })),
    };
}
/** The dye's round-1 design: a two-fold series from a stock across each row (8 rows, the 8-channel head), the last column blank. */
export function seriesDesign({ round = 1, stockMm = 0.5, finalUl = 100 } = {}) {
    const levels = Array.from({ length: 11 }, (_, i) => stockMm / 2 ** i).concat([0]);
    const reservoir = { labware: 'nest_12_reservoir_15ml', slot: 'D1', deadVolumeUl: 1000 };
    const column = c => ROWS.split('').map(r => `${r}${c}`);
    return {
        round,
        question: 'Up to what dye concentration does the reader stay linear?',
        design: `a two-fold series of the dye from ${stockMm} mM across each row, eleven levels, column 12 blank, eight replicate rows, ${finalUl} uL a well`,
        matrix: experimentMatrix(ROWS.split('').map((_, i) => `replicate-${i + 1}`), levels.map((mM, i) => ({ level: i + 1, dyeMm: mM }))),
        plate: {
            name: `round ${round}: dye series`, pipette: 'flex_8channel_1000', plate: { labware: 'corning_96_wellplate_360ul_flat', slot: 'D2' },
            sources: [
                { id: 'dye', name: `dye stock ${stockMm} mM`, ...reservoir, well: 'A1', volumeUl: 3000, contents: { dye: stockMm } },
                { id: 'water', name: 'water', ...reservoir, well: 'A2', volumeUl: 11000, contents: {} },
            ],
            steps: [
                { add: 'water', volumes: Object.fromEntries(Array.from({ length: 11 }, (_, i) => column(i + 2)).flat().map(w => [w, finalUl])), tip: 'once' },
                { add: 'dye', volumes: Object.fromEntries(column(1).map(w => [w, 2 * finalUl])), tip: 'each' },
                { series: ROWS.split('').map(r => Array.from({ length: 11 }, (_, i) => `${r}${i + 1}`)), transferUl: finalUl, mix: { times: 3, volumeUl: 0.8 * finalUl }, discard: true, tip: 'once' },
            ],
        },
    };
}
/**
 * A design from a list of levels, as a per-well map (the 1-channel head): each column one level, column 12 blank, eight
 * replicate rows; each well gets the dye from whichever stock meters it in at least 5 uL (the strong stock first),
 * then water to `finalUl`. A level is rounded to what 0.1 uL of its stock gives, and the matrix states that level.
 */
export function mapDesign({ round, levelsMm, stocksMm = [0.5, 0.05], finalUl = 100, from = null, question, why }) {
    if (levelsMm.length !== 11)
        throw Error('a map design states eleven levels; column 12 is the blank');
    const reservoir = { labware: 'nest_12_reservoir_15ml', slot: 'D1', deadVolumeUl: 1000 };
    const stocks = [...stocksMm].sort((a, b) => b - a), dye = {}, water = {}, levels = [];
    levelsMm.forEach((mM, i) => {
        const stock = stocks.find(s => Math.round(10 * finalUl * mM / s) / 10 >= PIPETTES_MIN);
        if (mM > stocks[0] || stock === undefined)
            throw Error(`level ${mM} mM: no stock meters it in ${PIPETTES_MIN}–${finalUl} uL (stocks ${stocks.join(', ')} mM)`);
        const v = Math.round(10 * finalUl * mM / stock) / 10, w = Math.round(10 * (finalUl - v)) / 10;
        if (w > 0 && w < PIPETTES_MIN)
            throw Error(`level ${mM} mM: ${w} uL of water is under the pipette's ${PIPETTES_MIN} uL`);
        levels.push({ level: i + 1, dyeMm: v * stock / finalUl, stockMm: stock, dyeUl: v, waterUl: w });
    });
    levels.push({ level: 12, dyeMm: 0, stockMm: null, dyeUl: 0, waterUl: finalUl });
    levels.forEach((l, c) => ROWS.split('').forEach(r => {
        const well = `${r}${c + 1}`;
        if (l.waterUl > 0) water[well] = l.waterUl;
        if (l.dyeUl > 0) (dye[l.stockMm] ??= {})[well] = l.dyeUl;
    }));
    const need = vols => Object.values(vols).reduce((s, v) => s + v, 0);
    const load = v => Math.min(15000, Math.ceil((v * 1.1 + reservoir.deadVolumeUl) / 500) * 500);
    const sources = [{ id: 'water', name: 'water', ...reservoir, well: 'A2', volumeUl: load(need(water)), contents: {} }];
    stocks.forEach((s, i) => { if (dye[s]) sources.push({ id: `dye-${s}`, name: `dye stock ${s} mM`, ...reservoir, well: i === 0 ? 'A1' : `A${i + 2}`, volumeUl: load(need(dye[s])), contents: { dye: s } }); });
    return {
        round, question, design: why, ...(from ? { from } : {}),
        matrix: experimentMatrix(ROWS.split('').map((_, i) => `replicate-${i + 1}`), levels.map(l => ({ level: l.level, dyeMm: l.dyeMm }))),
        plate: {
            name: `round ${round}: dye map`, pipette: 'flex_1channel_1000', plate: { labware: 'corning_96_wellplate_360ul_flat', slot: 'D2' }, sources,
            steps: [
                { add: 'water', volumes: water, tip: 'once' },
                ...stocks.filter(s => dye[s]).map(s => ({ add: `dye-${s}`, volumes: dye[s], tip: 'each', mix: { times: 3, volumeUl: finalUl / 2 } })),
            ],
        },
    };
}
/**
 * The next round from a fit, or the end of the loop. The loop ends when the fit brackets the edge of the linear range
 * within `edgeWithin` of it (the last linear level and the first that is not). Otherwise the next design spreads eleven
 * levels evenly from the quantitation limit to the first level that was not linear (twice the highest level when every
 * level was), so the edge falls between two close levels. `fromRun`: the ref of the run whose fit this is.
 */
export function nextDesign(design, fit, { fromRun, edgeWithin = 0.25, stocksMm = [0.5, 0.05] } = {}) {
    const top = fit.firstNonlinearMm ?? 2 * fit.linearUpToMm;
    if (fit.firstNonlinearMm !== null && (fit.firstNonlinearMm - fit.linearUpToMm) / fit.linearUpToMm <= edgeWithin)
        return { done: true, reason: `the edge is bracketed within ${Math.round(100 * (fit.firstNonlinearMm - fit.linearUpToMm) / fit.linearUpToMm)} % (${fit.linearUpToMm.toPrecision(3)} to ${fit.firstNonlinearMm.toPrecision(3)} mM): no next round` };
    const hi = Math.min(top, Math.max(...stocksMm)), lo = Math.max(fit.loqMm, hi / 100);
    const levelsMm = Array.from({ length: 11 }, (_, i) => lo + (hi - lo) * i / 10);
    return {
        done: false,
        design: mapDesign({
            round: design.round + 1, levelsMm, stocksMm, question: design.question,
            why: `eleven even levels from the quantitation limit (${lo.toPrecision(3)} mM) to the first level round ${design.round} found not linear (${hi.toPrecision(3)} mM), so its edge (between ${fit.linearUpToMm.toPrecision(3)} and ${top.toPrecision(3)} mM) falls between close levels; a per-well map from two stocks, eight replicate rows, column 12 blank`,
            from: { run: fromRun, linearUpToMm: fit.linearUpToMm, firstNonlinearMm: fit.firstNonlinearMm, loqMm: fit.loqMm },
        }),
    };
}
