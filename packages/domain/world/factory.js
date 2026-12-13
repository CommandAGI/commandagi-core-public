/**
 * The machine contract and the digital-twin model of docs/factories.md (§ the machine contract, § 4): pure checks of a
 * device definition's `params` and `machine`, a unit's `inputs` against them, and the twin level of an asset and of a
 * facility, computed from the definition, its unit and the basis of each value. No file states a level.
 */
/** The model fidelities that reconstruct a real model (models.js FIDELITY less `layout-proxy` and `concept`). */
const GROUNDED = ['manufacturer-cad', 'open-hardware-cad', 'community-cad', 'standard-dimensioned'];

/** The detail levels a machine says it has (`machine.levels`). */
export const MACHINE_LEVELS = Object.freeze(['visual', 'collision', 'articulation', 'operational']);
/** Where a value came from (`machine.basis`): docs/factories.md § 4, the basis of a value. */
export const BASES = Object.freeze(['measured', 'imported', 'published', 'inferred', 'configured', 'simulated']);
/** The fidelity of a twin, best first. */
export const TWIN_LEVELS = Object.freeze(['verified', 'reference', 'synthetic']);
export const INTERFACE_KINDS = Object.freeze(['electrical', 'pneumatic', 'hydraulic', 'coolant', 'data']);
export const SERVICE_KINDS = Object.freeze(['operator', 'maintenance', 'load', 'swing', 'keep-out']);
export const AFFORDANCE_KINDS = Object.freeze(['load', 'unload', 'grasp', 'dock', 'sit', 'push', 'inspect']);
const MACHINE_FIELDS = ['levels', 'ratings', 'tools', 'interfaces', 'service', 'affordances', 'tasks', 'signals', 'basis', 'vehicle'];
/** The classes of a vehicle (factory-traffic.js MOVER_CLASSES' vehicles). */
export const VEHICLE_CLASSES = Object.freeze(['forklift', 'reach-truck', 'tugger', 'pallet-jack', 'amr', 'agv']);
const INTERFACE_FIELDS = { electrical: ['volts', 'phases', 'hz', 'kw'], pneumatic: ['bar', 'l_min'], hydraulic: ['bar', 'l_min'], coolant: ['l_min'], data: ['protocol', 'channel'] };
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
const vec3 = (v, positive) => Array.isArray(v) && v.length === 3 && v.every(x => finite(x) && (!positive || x > 0));
const scalar = v => finite(v) || typeof v === 'string' || typeof v === 'boolean';

/** What a definition's `params` may not say: { <name>: { default, unit?, min?, max?, label? } }. */
export function paramsProblems(params) {
    if (params === undefined)
        return [];
    if (!record(params))
        return ['params is { <name>: { default, unit?, min?, max?, label? } }'];
    const out = [];
    for (const [k, p] of Object.entries(params)) {
        const at = `params.${k}`;
        if (!NAME.test(k)) {
            out.push(`${at}: a parameter's name is a letter or _, then letters, digits or _`);
            continue;
        }
        if (!record(p)) {
            out.push(`${at} is { default, unit?, min?, max?, label? }`);
            continue;
        }
        for (const f of Object.keys(p))
            if (!['default', 'unit', 'min', 'max', 'label'].includes(f))
                out.push(`${at}: unknown field ${f}`);
        if (!scalar(p.default))
            out.push(`${at}: default is a number, a text or true/false`);
        for (const f of ['min', 'max'])
            if (p[f] !== undefined && (!finite(p[f]) || !finite(p.default)))
                out.push(`${at}: ${f} is a number, on a parameter whose default is one`);
        if (finite(p.min) && finite(p.max) && p.min > p.max)
            out.push(`${at}: min ${p.min} is more than max ${p.max}`);
        if (finite(p.default) && ((finite(p.min) && p.default < p.min) || (finite(p.max) && p.default > p.max)))
            out.push(`${at}: default ${p.default} is outside [${p.min ?? '-∞'}, ${p.max ?? '∞'}]`);
        for (const f of ['unit', 'label'])
            if (p[f] !== undefined && typeof p[f] !== 'string')
                out.push(`${at}: ${f} is text`);
    }
    return out;
}
/**
 * A unit's `inputs` against its definition's `params` (docs/formats.md § a unit's inputs): a name the definition does
 * not declare, a value of another type, and a value outside its range are each refused by name.
 */
export function unitInputProblems(inputs, params = {}, where = 'unit') {
    if (inputs === undefined)
        return [];
    if (!record(inputs))
        return [`${where}: inputs is { <parameter>: value }`];
    const out = [];
    for (const [k, v] of Object.entries(inputs)) {
        const p = params?.[k];
        if (!p) {
            out.push(`${where}: inputs.${k}: its definition declares no parameter ${k}${Object.keys(params ?? {}).length ? ` (it has ${Object.keys(params).join(', ')})` : ''}`);
            continue;
        }
        if (typeof v !== typeof p.default)
            out.push(`${where}: inputs.${k} is a ${typeof p.default}, as its default ${JSON.stringify(p.default)} is`);
        else if (finite(v) && ((finite(p.min) && v < p.min) || (finite(p.max) && v > p.max)))
            out.push(`${where}: inputs.${k} ${v} is outside [${p.min ?? '-∞'}, ${p.max ?? '∞'}]${p.unit ? ` ${p.unit}` : ''}`);
        else if (typeof v === 'number' && !Number.isFinite(v))
            out.push(`${where}: inputs.${k} is a finite number`);
    }
    return out;
}
/** The values a unit runs its definition at: each parameter's default, then the unit's inputs. */
export const unitValues = (params = {}, inputs = {}) => ({ ...Object.fromEntries(Object.entries(params).map(([k, p]) => [k, p.default])), ...inputs });
/** What a definition's `machine` may not say (docs/formats.md § factories, a machine's definition). */
export function machineProblems(t) {
    const m = t?.machine, out = [];
    if (m === undefined)
        return out;
    if (!record(m))
        return ['machine is { levels?, ratings?, tools?, interfaces?, service?, affordances?, tasks?, signals?, basis? }'];
    const channels = new Set((t.channels ?? []).map(c => c.id));
    for (const k of Object.keys(m))
        if (!MACHINE_FIELDS.includes(k))
            out.push(`machine: unknown field ${k} (it has ${MACHINE_FIELDS.join(', ')})`);
    const list = (v, name) => { if (v === undefined)
        return []; if (!Array.isArray(v)) {
        out.push(`machine.${name} is a list`);
        return [];
    } return v; };
    const ids = (xs, name) => { const seen = new Set(); for (const [i, x] of xs.entries()) {
        if (!record(x) || typeof x.id !== 'string' || !ID.test(x.id))
            out.push(`machine.${name} ${i + 1}: an id of letters, digits, '.', '_' and '-'`);
        else if (seen.has(x.id))
            out.push(`machine.${name}: two are named ${x.id}`);
        else
            seen.add(x.id);
    } };
    if (m.vehicle !== undefined) {
        // A vehicle's drive: what the floor's vehicle controller drives it by (sim-vehicles.js).
        const v = m.vehicle, pair = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        if (!record(v) || !VEHICLE_CLASSES.includes(v.class))
            out.push(`machine.vehicle.class is one of ${VEHICLE_CLASSES.join(', ')}`);
        else if (!t.dynamics?.floating)
            out.push('machine.vehicle: a vehicle floats (dynamics.floating): it stands on its wheels');
        else {
            const joints = new Set((t.links ?? []).filter(l => l.joint).map(l => l.joint.name));
            const d = v.drive ?? {};
            if (!record(d.wheels) || !Object.keys(d.wheels).length || !Object.entries(d.wheels).every(([j, p]) => joints.has(j) && pair(p)))
                out.push('machine.vehicle.drive.wheels names its driven wheels\' joints, each at [x, y] (m)');
            if (!(Number.isFinite(d.radius) && d.radius > 0))
                out.push('machine.vehicle.drive.radius is the wheels\' radius (m), more than 0');
            if (d.steer !== undefined && !(joints.has(d.steer.joint) && ['front', 'rear'].includes(d.steer.axle)))
                out.push('machine.vehicle.drive.steer is { joint (one of its joints), axle: front | rear }');
            if (v.lift !== undefined && !(joints.has(v.lift.joint) && Array.isArray(v.lift.stages) && v.lift.stages.every(j => joints.has(j)) && Number.isFinite(v.lift.max) && v.lift.max > 0))
                out.push('machine.vehicle.lift is { joint, stages (its joints, lowest first), max (m) }');
        }
    }
    const levels = list(m.levels, 'levels');
    for (const l of levels)
        if (!MACHINE_LEVELS.includes(l))
            out.push(`machine.levels: ${JSON.stringify(l)} is not one of ${MACHINE_LEVELS.join(', ')}`);
    if (levels.includes('visual') && t.model === undefined)
        out.push('machine.levels says visual: a definition drawn as itself has a model');
    if (levels.includes('collision') && !(t.dynamics?.bodies?.length || t.dynamics?.base_hulls_mm?.length || t.dynamics?.base?.hulls_mm?.length || t.root))
        out.push('machine.levels says collision: its collision pieces are dynamics.bodies, dynamics.base_hulls_mm or a free base\'s dynamics.base.hulls_mm, from the model');
    if (levels.includes('articulation') && !(t.links ?? []).some(l => l.joint))
        out.push('machine.levels says articulation: a link with a joint');
    if (levels.includes('operational') && !m.signals && !(m.tasks ?? []).length)
        out.push('machine.levels says operational: it declares signals or tasks');
    if (m.ratings !== undefined) {
        if (!record(m.ratings))
            out.push('machine.ratings is { <name>: number }');
        else
            for (const [k, v] of Object.entries(m.ratings))
                if (!NAME.test(k) || !(finite(v) && v >= 0))
                    out.push(`machine.ratings.${k} is a finite number, 0 or more`);
    }
    const tools = list(m.tools, 'tools');
    ids(tools, 'tools');
    for (const x of tools) {
        if (typeof x?.kind !== 'string' || !x.kind)
            out.push(`machine.tools ${x?.id}: kind is what the tool is`);
        if (x?.life_cycles !== undefined && !(Number.isInteger(x.life_cycles) && x.life_cycles > 0))
            out.push(`machine.tools ${x.id}: life_cycles is a whole number above 0`);
        if (x?.change_s !== undefined && !(finite(x.change_s) && x.change_s > 0))
            out.push(`machine.tools ${x.id}: change_s is seconds above 0`);
    }
    for (const [i, x] of list(m.interfaces, 'interfaces').entries()) {
        const fields = INTERFACE_FIELDS[x?.kind];
        if (!fields) {
            out.push(`machine.interfaces ${i + 1}: kind is one of ${INTERFACE_KINDS.join(', ')}`);
            continue;
        }
        for (const [k, v] of Object.entries(x))
            if (k !== 'kind' && k !== 'id') {
                if (!fields.includes(k))
                    out.push(`machine.interfaces ${i + 1} (${x.kind}): unknown field ${k} (it has ${fields.join(', ')})`);
                else if (k === 'channel' ? !channels.has(v) : k === 'protocol' ? typeof v !== 'string' : !(finite(v) && v >= 0))
                    out.push(`machine.interfaces ${i + 1} (${x.kind}): ${k} is ${k === 'channel' ? 'one of its channels' : k === 'protocol' ? 'text' : 'a number, 0 or more'}`);
            }
    }
    const boxes = (xs, name, kinds, point) => {
        ids(xs, name);
        for (const x of xs) {
            if (!kinds.includes(x?.kind))
                out.push(`machine.${name} ${x?.id}: kind is one of ${kinds.join(', ')}`);
            if (point) {
                if (!vec3(x?.at_mm))
                    out.push(`machine.${name} ${x?.id}: at_mm is three numbers, in the definition's frame`);
                if (x?.size_mm !== undefined && !vec3(x.size_mm, true))
                    out.push(`machine.${name} ${x.id}: size_mm is three sizes above 0`);
                if (x?.facing_deg !== undefined && !finite(x.facing_deg))
                    out.push(`machine.${name} ${x.id}: facing_deg is a number`);
            }
            else if (!vec3(x?.center_mm) || !vec3(x?.size_mm, true))
                out.push(`machine.${name} ${x?.id}: center_mm is three numbers and size_mm three sizes above 0`);
        }
    };
    boxes(list(m.service, 'service'), 'service', SERVICE_KINDS, false);
    boxes(list(m.affordances, 'affordances'), 'affordances', AFFORDANCE_KINDS, true);
    const tasks = list(m.tasks, 'tasks');
    ids(tasks, 'tasks');
    for (const x of tasks) {
        if (typeof x?.verb !== 'string' || !x.verb)
            out.push(`machine.tasks ${x?.id}: verb is the channel verb it is`);
        if (!channels.has(x?.channel))
            out.push(`machine.tasks ${x?.id}: channel ${JSON.stringify(x?.channel)} is not one of its channels`);
        for (const f of ['inputs', 'outputs'])
            if (x?.[f] !== undefined && !(Array.isArray(x[f]) && x[f].every(s => typeof s === 'string')))
                out.push(`machine.tasks ${x.id}: ${f} is a list of item names`);
        if (x?.seconds !== undefined && !(finite(x.seconds) && x.seconds >= 0))
            out.push(`machine.tasks ${x.id}: seconds is 0 or more`);
    }
    if (m.signals !== undefined && !(record(m.signals) && channels.has(m.signals.channel) && Object.keys(m.signals).every(k => k === 'channel')))
        out.push(`machine.signals is { channel }, one of its channels`);
    if (m.basis !== undefined) {
        if (!record(m.basis))
            out.push('machine.basis is { <field path>: { basis, source?, how?, date?, by? } }');
        else
            for (const [k, b] of Object.entries(m.basis)) {
                if (!record(b) || !BASES.includes(b.basis))
                    out.push(`machine.basis.${k}: basis is one of ${BASES.join(', ')}`);
                else
                    for (const f of Object.keys(b))
                        if (!['basis', 'source', 'how', 'date', 'by'].includes(f) || (f !== 'basis' && typeof b[f] !== 'string'))
                            out.push(`machine.basis.${k}: ${f} is ${['basis', 'source', 'how', 'date', 'by'].includes(f) ? 'text' : 'not a field (basis, source, how, date, by)'}`);
                if (record(b) && (b.basis === 'published' || b.basis === 'inferred') && !b.source && !b.how)
                    out.push(`machine.basis.${k}: a ${b.basis} value says its source or how it was inferred`);
                if (record(b) && b.basis === 'measured' && !b.source)
                    out.push(`machine.basis.${k}: a measured value names its source (the report, the calibration, the instrument)`);
            }
    }
    return out;
}
/** The basis of one value of a definition: its `machine.basis` entry, else `configured`. */
export const basisOf = (t, path) => t?.machine?.basis?.[path]?.basis ?? 'configured';
/** Every value a twin of this definition uses: its ratings' paths, and every path its basis names. */
const valuePaths = t => [...new Set([...Object.keys(t?.machine?.ratings ?? {}).map(k => `ratings.${k}`), ...Object.keys(t?.machine?.basis ?? {})])];
/**
 * The twin level of one asset (docs/factories.md § 4): `{ level, why }`. `unit` is the world's or the design's unit
 * that places the definition (a world's real unit has a `serial`); `calibrated`: its calibration is current.
 */
export function twinLevel({ definition: t, unit = {}, calibrated = false }) {
    const paths = valuePaths(t), bases = paths.map(p => [p, basisOf(t, p)]);
    const real = typeof unit.serial === 'string' && unit.serial.length > 0;
    if (real && unit.calibration && calibrated && paths.length && bases.every(([, b]) => b === 'measured' || b === 'imported'))
        return { level: 'verified', why: [`${unit.serial}: every value is measured or imported from this unit, and its calibration is current`] };
    const why = [];
    if (!real)
        why.push('not a real unit: no serial');
    else if (!unit.calibration || !calibrated)
        why.push(`${unit.serial}: no current calibration`);
    for (const [p, b] of bases)
        if (b !== 'measured' && b !== 'imported')
            why.push(`${p} is ${b}`);
    if (!paths.length)
        why.push('it states no value a twin uses (no ratings, no basis)');
    const grounded = t && GROUNDED.includes(t.fidelity) && (t.manufacturer || t.source);
    if (grounded && paths.length && bases.every(([, b]) => b !== 'configured' && b !== 'simulated'))
        return { level: 'reference', why };
    if (!grounded)
        why.push(t?.fidelity === 'concept' ? 'a concept: no real model reconstructed' : t?.fidelity === 'layout-proxy' ? 'a layout proxy: no geometry' : 'no maker or source to ground it');
    return { level: 'synthetic', why };
}
/** A facility's level: its worst asset's (docs/factories.md § 4). */
export function facilityTwinLevel(levels) {
    let worst = 0;
    for (const l of levels) {
        const i = TWIN_LEVELS.indexOf(typeof l === 'string' ? l : l.level);
        if (i < 0)
            throw Error(`${JSON.stringify(l)} is not a twin level (${TWIN_LEVELS.join(', ')})`);
        worst = Math.max(worst, i);
    }
    return levels.length ? TWIN_LEVELS[worst] : 'synthetic';
}
/** How a metric or a value is labelled where it is shown: its basis, its run's reality and the twin level it is about. */
export function metricLabel({ reality, level }) {
    if (reality !== 'physical' && reality !== 'simulation')
        throw Error('a metric comes from a run whose reality is physical or simulation');
    return { basis: reality === 'physical' ? 'measured' : 'simulated', reality, level, text: `${reality === 'physical' ? 'measured' : 'simulated'} · ${level} twin` };
}

/**
 * The key a scene, a viewer and a reader name a unit's definition by: its ref, and the values it runs at when it has
 * `inputs` (`<ref>?inputs=<the values as JSON, keys sorted>`). Two units of one definition at one size share a key, so
 * a definition is read once per size. `splitDeviceKey` gives the ref and the values back.
 */
export function deviceKey(ref, inputs) {
    if (!inputs || !Object.keys(inputs).length)
        return ref;
    const sorted = Object.fromEntries(Object.keys(inputs).sort().map(k => [k, inputs[k]]));
    return `${ref}?inputs=${encodeURIComponent(JSON.stringify(sorted))}`;
}
export function splitDeviceKey(key) {
    const i = typeof key === 'string' ? key.indexOf('?inputs=') : -1;
    return i < 0 ? { ref: key, inputs: null } : { ref: key.slice(0, i), inputs: JSON.parse(decodeURIComponent(key.slice(i + 8))) };
}

/**
 * A definition read at a unit's `inputs`: the inputs held to its params (a name it does not declare, a type, a range
 * refused by name), and its id the key it was read at, so each size is its own definition everywhere it is kept.
 */
export function definitionAt(t, addr, inputs) {
    if (!inputs || !Object.keys(inputs).length)
        return t;
    const problems = unitInputProblems(inputs, t?.params ?? {}, addr);
    if (problems.length)
        throw Error(problems.join('; '));
    return { ...t, id: deviceKey(addr, inputs), inputs: { ...inputs } };
}
/** The axis-aligned box, in the placing file's frame (mm), of a box given in a unit's frame (`center`, `size`). */
function unitBox(u, center, size) {
    const c = Math.cos(u.rotation ?? 0), s = Math.sin(u.rotation ?? 0), p = u.position ?? [0, 0, 0];
    const at = [p[0] + c * center[0] - s * center[1], p[1] + s * center[0] + c * center[1], p[2] + center[2]];
    const half = [(Math.abs(c) * size[0] + Math.abs(s) * size[1]) / 2, (Math.abs(s) * size[0] + Math.abs(c) * size[1]) / 2, size[2] / 2];
    return { lo: at.map((v, i) => v - half[i]), hi: at.map((v, i) => v + half[i]) };
}
const overlaps = (a, b) => [0, 1, 2].every(i => a.lo[i] < b.hi[i] - 1e-6 && b.lo[i] < a.hi[i] - 1e-6);
/**
 * A facility's checks (docs/factories.md § 1): every station's `units` and every resource's `members` are units of the
 * design, a station's machine whose definition says its levels has `operational`, and each unit's service zones are
 * clear of every other unit's body (its definition's `dimensions_mm`, standing on its position), but a unit's own load
 * (what stands on it or inside it) and its host's. `design`: the design as
 * read (`readDesign`: its `units`, its `scene`); `definitionOf(unit)` → its definition (read at its inputs) or null.
 * → [{ rule, message, units? }], empty when it holds.
 */
export function checkFactory(design, definitionOf) {
    const out = [], units = new Map((design?.units ?? []).map(u => [u.uid ?? u.id, u]));
    const plants = (design?.scene?.systems ?? []).filter(y => y?.kind === 'operations');
    for (const y of plants) {
        for (const st of y.stations ?? [])
            for (const id of st.units ?? []) {
                const u = units.get(id);
                if (!u) {
                    out.push({ rule: 'station-unit', message: `system ${y.id}: station ${st.id} names ${id}, which is no unit of the design`, units: [id] });
                    continue;
                }
                const levels = definitionOf(u)?.machine?.levels;
                if (Array.isArray(levels) && !levels.includes('operational'))
                    out.push({ rule: 'not-operational', message: `system ${y.id}: station ${st.id}'s machine ${id} has no operational level (its definition says ${levels.join(', ') || 'none'})`, units: [id] });
            }
        for (const r of y.resources ?? [])
            for (const id of r.members ?? [])
                if (!units.has(id))
                    out.push({ rule: 'resource-member', message: `system ${y.id}: resource ${r.id} names ${id}, which is no unit of the design`, units: [id] });
    }
    const bodies = [...units.values()].map(u => { const d = definitionOf(u)?.dimensions_mm ?? u.size_mm; return d ? { u, box: unitBox(u, [0, 0, d[2] / 2], d) } : null; }).filter(Boolean);
    // A unit that stands on another or inside it (its base point within the other's box, the other the larger: a part on
    // a bench, a pallet in a rack, a bench in a cleanroom) is that unit's load: the two, and two loads of one host, are
    // not held clear of each other.
    const volume = b => (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2]);
    const hostOf = new Map();
    for (const a of bodies) {
        const p = a.u.position ?? [0, 0, 0];
        let host = null;
        for (const b of bodies)
            if (b !== a && volume(b.box) > volume(a.box) && [0, 1].every(i => p[i] > b.box.lo[i] && p[i] < b.box.hi[i]) && p[2] >= b.box.lo[2] - 1e-6 && p[2] <= b.box.hi[2] + 1e-6 && (!host || volume(b.box) < volume(host.box)))
                host = b;
        if (host)
            hostOf.set(a.u, host.u);
    }
    const chain = u => { const out = []; for (let h = hostOf.get(u); h && !out.includes(h); h = hostOf.get(h)) out.push(h); return out; };
    const joined = (a, b) => chain(a).includes(b) || chain(b).includes(a) || (hostOf.has(a) && hostOf.get(a) === hostOf.get(b));
    for (const u of units.values())
        for (const z of definitionOf(u)?.machine?.service ?? []) {
            const box = unitBox(u, z.center_mm, z.size_mm);
            for (const other of bodies)
                if (other.u !== u && !joined(u, other.u) && overlaps(box, other.box))
                    out.push({ rule: 'service-zone', message: `unit ${u.uid ?? u.id}'s ${z.kind} zone ${z.id} runs into unit ${other.u.uid ?? other.u.id}`, units: [u.uid ?? u.id, other.u.uid ?? other.u.id] });
        }
    return out;
}
