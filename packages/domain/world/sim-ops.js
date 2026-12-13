/**
 * The `operations` system of the simulation format (docs/factories.md § 2, docs/formats.md § factories): a plant as a
 * seeded discrete-event simulation whose material is entities. Items have BOMs; entities stand in locations (stores,
 * buffers, conveyors, docks) or in machines; stations of machines work routings of ops for released work orders; pools
 * of people, robots and vehicles do the ops, repairs, maintenance and moves that need them; machines fail, are
 * maintained and change tools; inspections pass, rework or scrap. Every change is an event, and the metrics and the
 * playback read only the events. It is one more kernel of the one engine: the engine's fixed step gives it a stretch of
 * time, and it runs every event in that stretch. Pure: no DOM, no network, no clock.
 *
 * Determinism: the whole state is plain data (`save` is a copy of it), events at one moment run in the order they were
 * scheduled, and each random draw comes from a stream of its own (a machine's failures, an op's inspections, an op's
 * cycle spread) from the seed and that thing's id, so an edit of one station leaves the luck of the others alone.
 *
 * Time: `t` is the working clock. Shifts are windows of a repeating period, as a `flow` system's; off shift the
 * working clock stands still and nothing happens.
 */
import { parseST, check as checkPlc, initialState, scan } from './plc/index.js';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A station's unit: a unit of the design, or of a file it places by its placement path (`epa/smt/printer`), as the 3D app keys it. */
const UNIT_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,4}$/;
const PARAM = /^\$[A-Za-z_]\w*$/;
/** The eight machine states, in the order a frame's `<station>.state` indexes them (docs/factories.md § 2). */
export const OPS_STATES = Object.freeze(['idle', 'starved', 'ready', 'active', 'blocked', 'faulted', 'maintenance', 'e-stopped']);
/** Every event an operations system records (docs/formats.md § factories, the events). */
export const OPS_EVENTS = Object.freeze(['set', 'release', 'start', 'consume', 'produce', 'finish', 'inspect', 'rework', 'scrap', 'move', 'unpack', 'state', 'fail', 'repair', 'maintain', 'tool', 'assign', 'done', 'arrive', 'ship', 'dispatch', 'complete', 'close', 'estop', 'signal']);
export const LOCATION_KINDS = Object.freeze(['store', 'buffer', 'conveyor', 'dock']);
export const RESOURCE_KINDS = Object.freeze(['person', 'robot', 'vehicle']);
/** The verbs of a running operations system, commands of its run. */
export const OPS_VERBS = Object.freeze(['ops_estop', 'ops_move', 'ops_done', 'ops_order', 'ops_state', 'ops_signal', 'ops_set', 'ops_events']);
/** What a station's PLC program reads before each start, and the output that permits it (docs/formats.md § factories). */
export const PLC_INPUTS = Object.freeze(['Ready', 'OutFree', 'Permit', 'Starved', 'Blocked']);
export const PLC_RUN = 'Run';
/** A station's program, parsed and checked: inputs only of PLC_INPUTS, and a BOOL output Run. Throws a PlcError's words. */
/** A station's `plc` that names a file (`cell.st`, `../plc/line.st`) rather than holding the program's text. */
export const isPlcRef = v => typeof v === 'string' && !/[\n;]/.test(v) && /\.st$/i.test(v.trim());
/**
 * The scene with each operations station's `plc` ref replaced by its program's text, read by `read(ref)` (a ref from
 * the scene's file; → the text or bytes, or null). A program that does not read is refused by name.
 */
export async function readPlcPrograms(scene, read) {
    const systems = [];
    for (const y of scene?.systems ?? []) {
        if (y?.kind !== 'operations' || !(y.stations ?? []).some(s => isPlcRef(s.plc))) {
            systems.push(y);
            continue;
        }
        const stations = [];
        for (const s of y.stations) {
            if (!isPlcRef(s.plc)) {
                stations.push(s);
                continue;
            }
            const got = await read(s.plc.trim());
            if (got === null || got === undefined)
                throw Error(`system ${y.id}: station ${s.id}: its plc ${s.plc} could not be read here`);
            stations.push({ ...s, plc: typeof got === 'string' ? got : new TextDecoder().decode(got) });
        }
        systems.push({ ...y, stations });
    }
    return { ...scene, systems };
}
export function stationPlc(text) {
    const program = parseST(text);
    checkPlc(program);
    for (const x of program.vars)
        if (x.kind === 'input' && !PLC_INPUTS.includes(x.name))
            throw Error(`its input ${x.name} is not one the plant gives (${PLC_INPUTS.join(', ')})`);
    if (!program.vars.some(x => x.kind === 'output' && x.name === PLC_RUN && x.type === 'BOOL'))
        throw Error(`it has no VAR_OUTPUT ${PLC_RUN} : BOOL (what permits a start)`);
    return program;
}
const SYSTEM_FIELDS = ['id', 'kind', 'seed', 'time_scale', 'window_s', 'shifts', 'record', 'items', 'locations', 'resources', 'stations', 'routings', 'orders', 'inbound', 'outbound', 'moves'];
const MOST = 100000;
const DONE = -1;

const isNum = (v, resolved) => (typeof v === 'number' && Number.isFinite(v)) || (!resolved && typeof v === 'string' && PARAM.test(v));
const fixed = v => typeof v === 'number';

/** Refuses what an operations system may not say, each by name. `resolved`: its `$parameters` are numbers now. */
export function validateOps(y, { resolved = false } = {}) {
    const no = why => { throw Error(`system ${y?.id}: ${why}`); };
    const known = (o, fields, at) => {
        if (!o || typeof o !== 'object' || Array.isArray(o))
            no(`${at} is a record`);
        for (const k of Object.keys(o))
            if (!fields.includes(k))
                no(`${at}: unknown field ${k} (it has ${fields.join(', ')})`);
    };
    const num = (v, at, lo, hi, what) => {
        if (!isNum(v, resolved))
            no(`${at} is ${what}`);
        if (fixed(v) && !(v >= lo && v <= hi))
            no(`${at} is ${what}, not ${v}`);
    };
    const seconds = (v, at, what = 'seconds, 0 or more') => num(v, at, 0, Number.MAX_VALUE, what);
    const positive = (v, at, what) => num(v, at, Number.MIN_VALUE, Number.MAX_VALUE, what);
    const whole = (v, at, lo, hi) => { num(v, at, lo, hi, `a whole number from ${lo} to ${hi}`); if (fixed(v) && !Number.isInteger(v))
        no(`${at} is a whole number from ${lo} to ${hi}, not ${v}`); };
    const list = (v, name, { need = false } = {}) => {
        if (v === undefined && !need)
            return [];
        if (!Array.isArray(v) || (need && !v.length))
            no(`${name} is a list${need ? ' with at least one entry' : ''}`);
        if (v.length > MOST)
            no(`${name}: at most ${MOST}`);
        return v;
    };
    const vec3 = (v, at, positiveOnly) => { if (!(Array.isArray(v) && v.length === 3 && v.every(x => isNum(x, resolved) && (!positiveOnly || !fixed(x) || x > 0))))
        no(`${at} is three ${positiveOnly ? 'sizes above 0' : 'numbers'}, in metres`); };
    known(y, SYSTEM_FIELDS, 'the system');
    if (y.kind !== 'operations')
        no('kind is operations');
    if (y.record !== undefined && typeof y.record !== 'boolean')
        no('record is true or false');
    if (y.seed !== undefined)
        whole(y.seed, 'seed', 0, 4294967295);
    if (y.time_scale !== undefined)
        num(y.time_scale, 'time_scale', 1e-3, 1e6, 'the factory seconds that pass in one engine second (0.001 to 1000000)');
    if (y.window_s !== undefined)
        positive(y.window_s, 'window_s', 'the working seconds the live shares and throughput are read over, more than 0');
    const items = list(y.items, 'items', { need: true }), locations = list(y.locations, 'locations', { need: true }), resources = list(y.resources, 'resources');
    const stations = list(y.stations, 'stations', { need: true }), routings = list(y.routings, 'routings', { need: true }), orders = list(y.orders, 'orders');
    const inbound = list(y.inbound, 'inbound'), outbound = list(y.outbound, 'outbound'), moves = list(y.moves, 'moves');
    const names = new Set();
    for (const [what, xs] of [['item', items], ['location', locations], ['resource', resources], ['station', stations], ['order', orders], ['inbound', inbound], ['outbound', outbound], ['move', moves]])
        for (const x of xs) {
            if (typeof x?.id !== 'string' || !ID.test(x.id))
                no(`a ${what} needs an id of letters, digits, '.', '_' and '-', not ${JSON.stringify(x?.id)}`);
            if (names.has(x.id))
                no(`two things are named ${x.id}: items, locations, resources, stations, orders, inbound, outbound and moves share one set of names`);
            names.add(x.id);
            if (x.label !== undefined && typeof x.label !== 'string')
                no(`${what} ${x.id}: label is text`);
        }
    const itemIds = new Set(items.map(i => i.id)), locIds = new Map(locations.map(l => [l.id, l])), stationIds = new Map(stations.map(s => [s.id, s]));
    const skills = new Set(resources.flatMap(r => Array.isArray(r?.skills) ? r.skills : []));
    const itemRef = (v, at) => { if (!itemIds.has(v))
        no(`${at}: item ${JSON.stringify(v)} is not one of the items`); };
    const locRef = (v, at) => { if (!locIds.has(v))
        no(`${at}: location ${JSON.stringify(v)} is not one of the locations`); };
    const skillRef = (v, at) => { if (typeof v !== 'string' || !skills.has(v))
        no(`${at}: skill ${JSON.stringify(v)} is no resource's`); };
    const lines = (v, at) => { for (const [i, l] of list(v, at).entries()) {
        known(l, ['item', 'qty'], `${at} ${i + 1}`);
        itemRef(l.item, `${at} ${i + 1}`);
        whole(l.qty, `${at} ${i + 1}: qty`, 1, MOST);
    } };
    /** An entity's body: a shape of the scene's bodies, or a pool of the design's units each drawn as its own model. */
    const bodyOk = (b, at) => {
        known(b, ['shape', 'mass', 'color', 'units', 'size'], at);
        if (b.units !== undefined) {
            if (b.shape !== undefined)
                no(`${at}: a body is a shape or units, not both`);
            if (!Array.isArray(b.units) || !b.units.length || b.units.some(u => typeof u !== 'string' || !u) || new Set(b.units).size !== b.units.length)
                no(`${at}: units is a list of the design's units, each once`);
            if (!(Array.isArray(b.size) && b.size.length === 3 && b.size.every(v => typeof v === 'number' && v > 0)))
                no(`${at}: size is the units' [x, y, z] in metres, what a zone's slot holds`);
        }
        else if (!b.shape || typeof b.shape !== 'object' || !['box', 'sphere', 'cylinder', 'capsule'].includes(b.shape.type))
            no(`${at}: shape is a box, sphere, cylinder or capsule of the scene's bodies, or units names the design's units`);
        if (b.mass !== undefined)
            positive(b.mass, `${at}: mass`, 'kilograms, more than 0');
    };
    for (const it of items) {
        const at = `item ${it.id}`;
        known(it, ['id', 'label', 'bom', 'body', 'ideal_cycle_s'], at);
        if (it.bom !== undefined)
            lines(it.bom, `${at}: bom`);
        if (it.body !== undefined)
            bodyOk(it.body, `${at}: body`);
        if (it.ideal_cycle_s !== undefined)
            positive(it.ideal_cycle_s, `${at}: ideal_cycle_s`, 'seconds, more than 0');
    }
    // A BOM that contains itself makes an item of itself.
    const bomOf = new Map(items.map(i => [i.id, (i.bom ?? []).map(l => l.item)]));
    const mark = new Map(), visit = (id, path) => {
        if (mark.get(id) === 2)
            return;
        if (mark.get(id) === 1)
            no(`the BOMs make a loop: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
        mark.set(id, 1);
        for (const c of bomOf.get(id) ?? [])
            visit(c, [...path, id]);
        mark.set(id, 2);
    };
    for (const i of items)
        visit(i.id, []);
    for (const l of locations) {
        const at = `location ${l.id}`;
        known(l, ['id', 'label', 'kind', 'capacity', 'stock', 'zone', 'slots', 'transit_s', 'to', 'drive'], at);
        if (!LOCATION_KINDS.includes(l.kind))
            no(`${at}: kind is one of ${LOCATION_KINDS.join(', ')}`);
        whole(l.capacity, `${at}: capacity`, 1, MOST);
        let n = 0;
        for (const [i, s] of list(l.stock, `${at}: stock`).entries()) {
            known(s, ['item', 'qty', 'lot'], `${at}: stock ${i + 1}`);
            itemRef(s.item, `${at}: stock ${i + 1}`);
            whole(s.qty, `${at}: stock ${i + 1}: qty`, 1, MOST);
            if (s.lot !== undefined && typeof s.lot !== 'string')
                no(`${at}: stock ${i + 1}: lot is text`);
            n += fixed(s.qty) ? s.qty : 0;
        }
        if (fixed(l.capacity) && n > l.capacity)
            no(`${at}: its stock of ${n} is more than its capacity ${l.capacity}`);
        if (l.zone !== undefined) {
            known(l.zone, ['center', 'size'], `${at}: zone`);
            vec3(l.zone.center, `${at}: zone.center`);
            vec3(l.zone.size, `${at}: zone.size`, true);
        }
        if (l.slots !== undefined) {
            known(l.slots, ['pitch', 'yaw'], `${at}: slots`);
            if (l.slots.pitch !== undefined)
                vec3(l.slots.pitch, `${at}: slots.pitch`, true);
            if (l.slots.yaw !== undefined && !(typeof l.slots.yaw === 'number' && Number.isFinite(l.slots.yaw)))
                no(`${at}: slots.yaw is the heading (radians) a body stands at in its zone`);
        }
        if (l.kind === 'conveyor') {
            if (l.transit_s === undefined || l.to === undefined)
                no(`${at}: a conveyor has transit_s and to (where its head goes)`);
            positive(l.transit_s, `${at}: transit_s`, 'the seconds an entity rides it, more than 0');
            locRef(l.to, at);
            if (l.to === l.id)
                no(`${at}: a conveyor's to is another location`);
        }
        else if (l.transit_s !== undefined || l.to !== undefined || l.drive !== undefined)
            no(`${at}: transit_s, to and drive belong to a conveyor`);
        if (l.drive !== undefined) {
            known(l.drive, ['robot', 'joint', 'speed'], `${at}: drive`);
            if (typeof l.drive.robot !== 'string' || typeof l.drive.joint !== 'string')
                no(`${at}: drive names the scene's robot and its joint that moves the belt`);
            num(l.drive.speed, `${at}: drive.speed`, -1e3, 1e3, 'the joint speed the belt runs at');
        }
    }
    for (const r of resources) {
        const at = `resource ${r.id}`;
        known(r, ['id', 'label', 'kind', 'skills', 'members', 'count', 'physical'], at);
        if (!RESOURCE_KINDS.includes(r.kind))
            no(`${at}: kind is one of ${RESOURCE_KINDS.join(', ')}`);
        if (!Array.isArray(r.skills) || !r.skills.length || !r.skills.every(s => typeof s === 'string' && ID.test(s)))
            no(`${at}: skills is a list of at least one skill name`);
        if ((r.members === undefined) === (r.count === undefined))
            no(`${at}: give members (units of the design) or count, one of them`);
        if (r.members !== undefined && (!Array.isArray(r.members) || !r.members.length || !r.members.every(m => typeof m === 'string' && ID.test(m))))
            no(`${at}: members is a list of unit ids`);
        if (r.count !== undefined)
            whole(r.count, `${at}: count`, 1, 10000);
        if (r.physical !== undefined && typeof r.physical !== 'boolean')
            no(`${at}: physical is true or false`);
        if (r.physical && r.members === undefined)
            no(`${at}: a physical resource names its members, the units that do its tasks in the engine`);
    }
    const machineIds = new Set();
    for (const s of stations) {
        const at = `station ${s.id}`;
        known(s, ['id', 'label', 'units', 'machines', 'in', 'out', 'mtbf_s', 'mttr_s', 'repair', 'maintenance', 'tool', 'plc', 'zone'], at);
        if (s.plc !== undefined) {
            if (typeof s.plc !== 'string')
                no(`${at}: plc is its program's structured text (IEC 61131-3, docs/plc.md), or a ref to its .st file`);
            if (isPlcRef(s.plc)) {
                if (resolved)
                    no(`${at}: plc names ${s.plc}, which is not read yet (readPlcPrograms reads it beside the scene's file)`);
            }
            else
                try {
                    stationPlc(s.plc);
                }
                catch (e) {
                    no(`${at}: plc: ${e.message}`);
                }
        }
        if (s.zone !== undefined) {
            known(s.zone, ['center', 'size'], `${at}: zone`);
            vec3(s.zone.center, `${at}: zone.center`);
            vec3(s.zone.size, `${at}: zone.size`, true);
        }
        if ((s.units === undefined) === (s.machines === undefined))
            no(`${at}: give units (its machines, units of the design) or machines (a count), one of them`);
        if (s.units !== undefined && (!Array.isArray(s.units) || !s.units.length || !s.units.every(u => typeof u === 'string' && UNIT_REF.test(u))))
            no(`${at}: units is a list of unit ids (a placed file's unit by its placement path, a/b/unit)`);
        if (s.machines !== undefined)
            whole(s.machines, `${at}: machines`, 1, 1000);
        for (const u of s.units ?? []) {
            if (machineIds.has(u))
                no(`${at}: unit ${u} is a machine of two stations`);
            machineIds.add(u);
        }
        locRef(s.in, `${at}: in`);
        locRef(s.out, `${at}: out`);
        if (s.mtbf_s !== undefined)
            positive(s.mtbf_s, `${at}: mtbf_s`, 'the mean operating seconds between failures, more than 0');
        if ((s.mtbf_s === undefined) !== (s.mttr_s === undefined))
            no(`${at}: mtbf_s and mttr_s come together`);
        if (s.mttr_s !== undefined)
            positive(s.mttr_s, `${at}: mttr_s`, 'the mean seconds a repair takes, more than 0');
        if (s.repair !== undefined)
            skillRef(s.repair, `${at}: repair`);
        if (s.maintenance !== undefined) {
            known(s.maintenance, ['every_s', 'duration_s', 'skill'], `${at}: maintenance`);
            positive(s.maintenance.every_s, `${at}: maintenance.every_s`, 'the operating seconds between maintenances, more than 0');
            positive(s.maintenance.duration_s, `${at}: maintenance.duration_s`, 'the seconds a maintenance takes, more than 0');
            if (s.maintenance.skill !== undefined)
                skillRef(s.maintenance.skill, `${at}: maintenance`);
        }
        if (s.tool !== undefined) {
            known(s.tool, ['life_cycles', 'change_s', 'skill'], `${at}: tool`);
            whole(s.tool.life_cycles, `${at}: tool.life_cycles`, 1, 1e9);
            positive(s.tool.change_s, `${at}: tool.change_s`, 'the seconds a tool change takes, more than 0');
            if (s.tool.skill !== undefined)
                skillRef(s.tool.skill, `${at}: tool`);
        }
    }
    const made = new Set();
    for (const [ri, r] of routings.entries()) {
        const at = `routing ${ri + 1}`;
        known(r, ['item', 'to', 'ops'], at);
        itemRef(r.item, at);
        if (made.has(r.item))
            no(`${at}: item ${r.item} is made by two routings`);
        made.add(r.item);
        locRef(r.to, `${at}: to`);
        const ops = list(r.ops, `${at}: ops`, { need: true }), opIds = new Set();
        for (const op of ops) {
            const where = `${at} op ${op?.id}`;
            known(op, ['id', 'station', 'cycle_s', 'cycle_cv', 'ideal_s', 'setup_s', 'consumes', 'needs', 'load_s', 'inspect', 'rework', 'then', 'body', 'energy_j', 'cell', 'batch', 'batch_min', 'batch_wait_s'], where);
            if (op.batch !== undefined) {
                whole(op.batch, `${where}: batch`, 1, 10000);
                if (op.batch_min !== undefined)
                    whole(op.batch_min, `${where}: batch_min`, 1, fixed(op.batch) ? op.batch : 10000);
                if (op.batch_wait_s !== undefined)
                    seconds(op.batch_wait_s, `${where}: batch_wait_s`);
            }
            else if (op.batch_min !== undefined || op.batch_wait_s !== undefined)
                no(`${where}: batch_min and batch_wait_s belong to a batch op (batch)`);
            if (op.energy_j !== undefined)
                seconds(op.energy_j, `${where}: energy_j`, 'the joules one entity takes, 0 or more');
            if (op.cell !== undefined)
                validateCell(op, stationIds.get(op.station), where, no, num, known);
            if (op.body !== undefined)
                bodyOk(op.body, `${where}: body (what the entity is after this op)`);
            if (typeof op.id !== 'string' || !ID.test(op.id))
                no(`${at}: an op needs an id`);
            if (opIds.has(op.id))
                no(`${at}: two ops are named ${op.id}`);
            opIds.add(op.id);
            if (!stationIds.has(op.station))
                no(`${where}: station ${JSON.stringify(op.station)} is not one of the stations`);
            positive(op.cycle_s, `${where}: cycle_s`, 'the seconds one entity takes, more than 0');
            if (op.cycle_cv !== undefined)
                num(op.cycle_cv, `${where}: cycle_cv`, 0, 4, 'the spread of the cycle time over its mean, 0 to 4');
            if (op.ideal_s !== undefined)
                positive(op.ideal_s, `${where}: ideal_s`, 'the ideal cycle seconds, more than 0');
            if (op.setup_s !== undefined)
                seconds(op.setup_s, `${where}: setup_s`);
            if (op.consumes !== undefined)
                lines(op.consumes, `${where}: consumes`);
            if (op.needs !== undefined)
                skillRef(op.needs, where);
            if (op.load_s !== undefined) {
                seconds(op.load_s, `${where}: load_s`);
                if (op.needs === undefined)
                    no(`${where}: load_s is how long the member its needs names is held; it needs one`);
            }
            if (op.rework !== undefined && typeof op.rework !== 'boolean')
                no(`${where}: rework is true or false`);
            if (op.rework && op.then === undefined)
                no(`${where}: a rework op says then, the op it returns to`);
            if (!op.rework && op.then !== undefined)
                no(`${where}: then belongs to a rework op`);
            if (op.inspect !== undefined) {
                known(op.inspect, ['yield', 'reject', 'rework', 'max_rework'], `${where}: inspect`);
                num(op.inspect.yield, `${where}: inspect.yield`, Number.MIN_VALUE, 1, 'the share that passes, above 0 and at most 1');
                if (op.inspect.reject !== undefined)
                    locRef(op.inspect.reject, `${where}: inspect.reject`);
                if (op.inspect.max_rework !== undefined)
                    whole(op.inspect.max_rework, `${where}: inspect.max_rework`, 0, 100);
            }
        }
        for (const op of ops) {
            if (op.then !== undefined && !opIds.has(op.then))
                no(`${at} op ${op.id}: then names ${JSON.stringify(op.then)}, which is no op of this routing`);
            const rw = op.inspect?.rework;
            if (rw !== undefined && !ops.some(o => o.id === rw && o.rework))
                no(`${at} op ${op.id}: inspect.rework names ${JSON.stringify(rw)}, which is no rework op of this routing`);
        }
        const first = ops.find(o => !o.rework);
        if (!first)
            no(`${at}: every op is a rework op; a routing has a first op`);
        if (first.batch !== undefined && first.batch !== 1)
            no(`${at}: its first op ${first.id} makes its entities one by one; a batch op (batch) comes after it`);
        if (!first.consumes?.length)
            no(`${at}: its first op ${first.id} consumes nothing; an entity is made of entities (material is real)`);
    }
    for (const o of orders) {
        const at = `order ${o.id}`;
        known(o, ['id', 'label', 'item', 'qty', 'release_s', 'due_s', 'priority'], at);
        if (!made.has(o.item))
            no(`${at}: no routing makes ${JSON.stringify(o.item)}`);
        whole(o.qty, `${at}: qty`, 1, 1e7);
        if (o.release_s !== undefined)
            seconds(o.release_s, `${at}: release_s`);
        if (o.due_s !== undefined)
            seconds(o.due_s, `${at}: due_s`);
        if (o.priority !== undefined)
            num(o.priority, `${at}: priority`, -1e9, 1e9, 'a number (higher first)');
    }
    const timing = (x, at) => {
        if ((x.at_s === undefined) === (x.every_s === undefined))
            no(`${at}: give at_s (a list of times) or every_s, one of them`);
        if (x.at_s !== undefined) {
            if (!Array.isArray(x.at_s) || !x.at_s.length)
                no(`${at}: at_s is a list of times`);
            x.at_s.forEach((v, i) => seconds(v, `${at}: at_s ${i + 1}`));
            if (x.first_s !== undefined)
                no(`${at}: first_s goes with every_s`);
        }
        if (x.every_s !== undefined)
            positive(x.every_s, `${at}: every_s`, 'seconds, more than 0');
        if (x.first_s !== undefined)
            seconds(x.first_s, `${at}: first_s`);
    };
    for (const x of inbound) {
        const at = `inbound ${x.id}`;
        known(x, ['id', 'label', 'item', 'qty', 'to', 'at_s', 'every_s', 'first_s'], at);
        itemRef(x.item, at);
        whole(x.qty, `${at}: qty`, 1, MOST);
        locRef(x.to, `${at}: to`);
        timing(x, at);
    }
    for (const x of outbound) {
        const at = `outbound ${x.id}`;
        known(x, ['id', 'label', 'item', 'qty', 'from', 'at_s', 'every_s', 'first_s'], at);
        itemRef(x.item, at);
        whole(x.qty, `${at}: qty`, 1, MOST);
        locRef(x.from, `${at}: from`);
        timing(x, at);
    }
    for (const m of moves) {
        const at = `move ${m.id}`;
        known(m, ['id', 'label', 'item', 'from', 'to', 'lot', 'reorder_at', 'by', 'travel_s', 'unpack', 'take'], at);
        if (m.take !== undefined && m.take !== 'first' && m.take !== 'last')
            no(`${at}: take is first (the oldest, the default) or last (the newest: the top of a pile)`);
        if (m.item !== undefined)
            itemRef(m.item, at);
        if (m.unpack !== undefined) {
            // A pallet broken into its cases at the decant point, a tote into its units: what arrives becomes what it holds.
            known(m.unpack, ['item', 'qty', 'container'], `${at}: unpack`);
            itemRef(m.unpack.item, `${at}: unpack`);
            whole(m.unpack.qty, `${at}: unpack.qty`, 1, MOST);
            if (m.unpack.container !== undefined)
                itemRef(m.unpack.container, `${at}: unpack.container`);
            if (m.item === undefined)
                no(`${at}: a move that unpacks names its item, what it carries`);
        }
        locRef(m.from, `${at}: from`);
        locRef(m.to, `${at}: to`);
        if (m.from === m.to)
            no(`${at}: from and to are two locations`);
        whole(m.lot, `${at}: lot`, 1, MOST);
        whole(m.reorder_at, `${at}: reorder_at`, 0, MOST);
        skillRef(m.by, at);
        seconds(m.travel_s, `${at}: travel_s`);
    }
    if (y.shifts !== undefined) {
        const sh = y.shifts;
        known(sh, ['period_s', 'windows'], 'shifts');
        const period = sh.period_s ?? 86400;
        positive(period, 'shifts: period_s', 'the seconds after which the shifts repeat, more than 0');
        if (!Array.isArray(sh.windows) || !sh.windows.length)
            no('shifts: windows is a list of [from_s, to_s] within the period');
        let end = -Infinity;
        for (const w of sh.windows) {
            if (!(Array.isArray(w) && w.length === 2 && w.every(v => isNum(v, resolved))))
                no('shifts: each window is [from_s, to_s]');
            if (w.every(fixed)) {
                if (!(w[0] >= 0 && w[1] > w[0] && (!fixed(period) || w[1] <= period)))
                    no(`shifts: window [${w}] must start at 0 or later, end after it starts and within the period ${period}`);
                if (w[0] < end)
                    no(`shifts: window [${w}] starts before the one before it ends`);
                end = w[1];
            }
        }
    }
    return y;
}
/** What an op's cell measures and owns while its `measured` gives it (one level owns each value). */
export const CELL_OWNS = Object.freeze(['cycle_s', 'energy_j']);
/** The station's values a cell's measured failures own. */
export const CELL_STATION_OWNS = Object.freeze(['mtbf_s', 'mttr_s']);
/** What a cell reads of its own scene, each an equation of it that keeps a running total: what it measures is how much each grew. */
export const CELL_TOTALS = Object.freeze(['cycles', 'energy_j', 'faults', 'down_s']);
/**
 * An op's cell: the design a level below that does the op's work (`{ design, seconds, cycles, energy_j?, faults?,
 * down_s?, measured? }`). While its `measured` gives a value the cell owns it: the op's `cycle_s` and `energy_j`, and its
 * station's `mtbf_s` and `mttr_s`; a value that differs is refused, and removing the cell gives them back.
 */
function validateCell(op, station, where, no, num, known) {
    const c = op.cell, at = `${where}: cell`;
    if (!c || typeof c !== 'object' || Array.isArray(c))
        no(`${at} is { design, seconds, cycles, energy_j?, faults?, down_s?, measured? }`);
    known(c, ['design', 'seconds', 'cycles', 'energy_j', 'faults', 'down_s', 'measured'], at);
    if (typeof c.design !== 'string' || !c.design)
        no(`${at}: design is the ref of the design (a .3d.tsx) that does the op's work`);
    num(c.seconds, `${at}: seconds`, Number.MIN_VALUE, 86400, 'the scene seconds the cell runs to be measured, more than 0 and at most 86400');
    for (const k of CELL_TOTALS)
        if (c[k] !== undefined && (typeof c[k] !== 'string' || !c[k].trim()))
            no(`${at}: ${k} is an equation of the cell's scene that keeps a running total`);
    if (c.cycles === undefined)
        no(`${at}: cycles is an equation of the cell's scene that counts its finished cycles`);
    if ((c.faults === undefined) !== (c.down_s === undefined))
        no(`${at}: faults and down_s come together (how often it failed, and how long it was down)`);
    const m = c.measured;
    if (m === undefined)
        return;
    known(m ?? {}, [...CELL_OWNS, ...CELL_STATION_OWNS, 'cycles', 'faults', 'seconds', 'reality', 'of', 'run'], `${at}: measured`);
    if (!['simulation', 'physical'].includes(m.reality))
        no(`${at}: measured.reality is simulation or physical: a simulated result is never counted as a measurement of the real cell`);
    if (typeof m.of !== 'string')
        no(`${at}: measured.of is the ref of the file it was measured from`);
    for (const k of CELL_OWNS)
        if (m[k] !== undefined && op[k] !== m[k])
            no(`${where}: ${k} is ${JSON.stringify(op[k])}, but its cell measured ${m[k]}: the cell owns it; measure the cell again, or remove the cell to set it here`);
    for (const k of CELL_STATION_OWNS)
        if (m[k] !== undefined && station?.[k] !== m[k])
            no(`station ${station?.id}: ${k} is ${JSON.stringify(station?.[k])}, but the cell of ${where} measured ${m[k]}: the cell owns it`);
}
/**
 * The edits a cell's measurement makes: the op's values it owns and the measurement itself (`op`), and the station's
 * failures when it measured some (`station`). Both are `ops_set` edits.
 */
export function cellEdits(spec, item, opId, measured) {
    const r = spec.routings.find(x => x.item === item), op = r?.ops.find(o => o.id === opId);
    if (!op?.cell)
        throw Error(`system ${spec.id}: routing ${item} op ${opId} names no cell`);
    const set = { cell: { ...op.cell, measured } };
    for (const k of CELL_OWNS)
        set[k] = measured[k] ?? (op.cell.measured?.[k] !== undefined ? null : op[k] ?? null);
    for (const k of Object.keys(set))
        if (set[k] === null && op[k] === undefined)
            delete set[k];
    const out = [{ routing: item, op: opId, set }];
    if (measured.mtbf_s !== undefined)
        out.unshift({ station: op.station, set: { mtbf_s: measured.mtbf_s, mttr_s: measured.mttr_s } });
    return out;
}
/** The load a plant plans for: what is left over absorbs variation and queueing. Also the line under which no station limits. */
export const PLANNED_LOAD = 0.85;
/** How the bottleneck was named: `bottleneck_rule` in a frame is the index here. */
export const OPS_RULES = Object.freeze(['none', 'active-share', 'demand-limited']);
/** A frame's numbers of the whole plant (`<system>.<name>`). */
export const OPS_TOTALS = Object.freeze(['work_s', 'released', 'completed', 'scrapped', 'wip', 'shipped', 'energy_j', 'throughput_per_h', 'takt_s', 'pitch_s', 'bottleneck', 'bottleneck_rule', 'oee']);
/** A frame's numbers of each station (`<system>.<station>.<name>`): its state now, counts so far, shares over the window. */
export const OPS_STATION = Object.freeze(['state', 'active', 'done', 'machines', 'queue', 'scrap', 'energy_j', 'utilization', 'blocked_share', 'starved_share', 'down_share', 'oee']);
/**
 * The machines a rate needs: CEIL(rate * cycle / (batch * availability * load)), `load` the planned share of a machine's
 * time (0.85: a line planned at 100 % has no slack for variation, and its queues grow without bound). `rate` is
 * entities per second into the station.
 */
export function machinesFor({ rate, cycle_s, batch = 1, availability = 1, load = PLANNED_LOAD }) {
    if (!(rate >= 0 && cycle_s > 0 && batch > 0 && availability > 0 && availability <= 1 && load > 0 && load <= 1))
        throw Error('machinesFor: rate is 0 or more; cycle_s, batch and load are above 0; availability and load are at most 1');
    // The tolerance keeps a ratio that is whole on paper (3.0000000000000004) from asking for one machine more.
    return Math.max(0, Math.ceil(rate * cycle_s / (batch * availability * load) - 1e-9));
}
/** A station's availability from its failures: mtbf / (mtbf + mttr), 1 when it never fails. */
export const availabilityOf = st => st.mtbf_s === undefined ? 1 : st.mtbf_s / (st.mtbf_s + st.mttr_s);
/**
 * Each item's demand, entities a working second: its orders' quantities over the seconds from the first release to the
 * last due (an item with no due has none). Orders of one item in a row (a day's each) are one demand, not their sum.
 */
function demandRates(spec) {
    const by = new Map();
    for (const o of spec.orders ?? [])
        if (o.due_s !== undefined) {
            const d = by.get(o.item) ?? { qty: 0, from: Infinity, to: -Infinity };
            d.qty += o.qty;
            d.from = Math.min(d.from, o.release_s ?? 0);
            d.to = Math.max(d.to, o.due_s);
            by.set(o.item, d);
        }
    return new Map([...by].filter(([, d]) => d.to > d.from).map(([k, d]) => [k, d.qty / (d.to - d.from)]));
}
/**
 * What a plant's numbers say before it runs, per station: the entities it must start an hour for its orders' demand
 * (`rate_per_h`, each op's demand over the yields after it), its `load` at that rate, the `machines_needed` at the planned
 * load, and `finished_per_h`, the finished units an hour it could feed at full use in the orders' mix. The lowest of
 * those is the plant's limit. A setup and a rework are left out.
 */
export function opsSizing(spec) {
    const rates = demandRates(spec), total = [...rates.values()].reduce((a, v) => a + v, 0), by = new Map(spec.stations.map(st => [st.id, { rate: 0, busy: 0, perFinished: 0 }]));
    for (const r of spec.routings) {
        const rate = rates.get(r.item) ?? 0, share = total > 0 ? rate / total : 1 / spec.routings.length, path = r.ops.filter(o => !o.rework);
        let survive = 1;
        for (let i = path.length - 1; i >= 0; i--) {
            const op = path[i], e = by.get(op.station);
            survive *= op.inspect?.yield ?? 1;
            e.rate += rate / survive;
            // A batch op works `batch` at once: one cycle a batch.
            e.busy += rate / survive * op.cycle_s / (op.batch ?? 1);
            e.perFinished += share / survive * op.cycle_s / (op.batch ?? 1);
        }
    }
    return spec.stations.map(st => {
        const e = by.get(st.id), n = machinesOf(st).length, a = availabilityOf(st);
        return { id: st.id, machines: n, rate_per_h: e.rate * 3600, load: e.busy / (a * n), finished_per_h: e.perFinished > 0 ? 3600 * n * a / e.perFinished : Infinity, machines_needed: machinesFor({ rate: e.busy, cycle_s: 1, availability: a }) };
    });
}
/** The station with the lowest `finished_per_h`: the bottleneck the numbers predict, before anything runs. */
export const opsLimit = spec => opsSizing(spec).reduce((a, s) => s.finished_per_h < a.finished_per_h ? s : a);
/** The working seconds a finished unit is due every (the orders' quantities over their release-to-due span), or 0. */
export function opsTakt(spec) {
    const total = [...demandRates(spec).values()].reduce((a, v) => a + v, 0);
    return total > 0 ? 1 / total : 0;
}
/**
 * `spec` with one edit, validated whole (a refusal names what the edit broke). Pure. An edit is one of
 * `{ station, set }` (`machines` or `units`, `in`, `out`, `mtbf_s`, `mttr_s`, `repair`, `zone`, `plc`, `label`),
 * `{ routing, op, set }` (`station`, `cycle_s`, `cycle_cv`, `ideal_s`, `setup_s`, `energy_j`, `needs`, `load_s`, `inspect`,
 * `cell`), `{ location, set }` (`capacity`, `label`, `to`, `transit_s`) or `{ order, set }` (`qty`, `due_s`, `priority`,
 * `release_s`). A value of null removes the field.
 */
export const OPS_EDITS = Object.freeze({
    station: ['label', 'machines', 'units', 'in', 'out', 'mtbf_s', 'mttr_s', 'repair', 'zone', 'plc', 'maintenance', 'tool'],
    op: ['station', 'cycle_s', 'cycle_cv', 'ideal_s', 'setup_s', 'energy_j', 'needs', 'load_s', 'inspect', 'cell', 'body'],
    location: ['label', 'capacity', 'to', 'transit_s', 'zone'],
    order: ['qty', 'due_s', 'priority', 'release_s']
});
export function editOpsSpec(spec, edit, opts) {
    const change = (x, allowed, what) => {
        const out = { ...x };
        for (const [k, v] of Object.entries(edit.set ?? {})) {
            if (!allowed.includes(k))
                throw Error(`system ${spec.id}: ${what}: ${k} cannot be changed here (${allowed.join(', ')})`);
            if (v === null)
                delete out[k];
            else
                out[k] = v;
        }
        return out;
    };
    let next;
    if (edit.station !== undefined) {
        if (!spec.stations.some(s => s.id === edit.station))
            throw Error(`system ${spec.id}: no station ${edit.station}`);
        next = { ...spec, stations: spec.stations.map(s => s.id === edit.station ? change(s, OPS_EDITS.station, `station ${s.id}`) : s) };
        // A count and a list of units are one or the other: setting one takes the other away.
        const st = next.stations.find(s => s.id === edit.station);
        if ('machines' in (edit.set ?? {}) && edit.set.machines !== null)
            delete st.units;
        if ('units' in (edit.set ?? {}) && edit.set.units !== null)
            delete st.machines;
    }
    else if (edit.routing !== undefined) {
        const r = spec.routings.find(x => x.item === edit.routing);
        if (!r?.ops.some(o => o.id === edit.op))
            throw Error(`system ${spec.id}: no op ${edit.op} in the routing of ${edit.routing}`);
        next = { ...spec, routings: spec.routings.map(x => x !== r ? x : { ...x, ops: x.ops.map(o => o.id === edit.op ? change(o, OPS_EDITS.op, `op ${o.id} of ${x.item}`) : o) }) };
    }
    else if (edit.location !== undefined) {
        if (!spec.locations.some(l => l.id === edit.location))
            throw Error(`system ${spec.id}: no location ${edit.location}`);
        next = { ...spec, locations: spec.locations.map(l => l.id === edit.location ? change(l, OPS_EDITS.location, `location ${l.id}`) : l) };
    }
    else if (edit.order !== undefined) {
        if (!(spec.orders ?? []).some(o => o.id === edit.order))
            throw Error(`system ${spec.id}: no order ${edit.order}`);
        next = { ...spec, orders: spec.orders.map(o => o.id === edit.order ? change(o, OPS_EDITS.order, `order ${o.id}`) : o) };
    }
    else
        throw Error(`system ${spec.id}: an edit names a station, a routing's op, a location or an order`);
    return validateOps(next, opts);
}
/** A system with its `$parameters` replaced, as the kernel reads it. */
export function resolvedOps(y, parameters = {}, overrides = {}) {
    const value = v => typeof v === 'string' && PARAM.test(v) ? overrides[v.slice(1)] ?? parameters[v.slice(1)]?.value : Array.isArray(v) ? v.map(value) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) : v;
    return value(y);
}
/** The machines of a station, by id: its units, or `<station>.<k>` for a count. */
export const machinesOf = s => s.units ?? Array.from({ length: s.machines }, (_, k) => `${s.id}.${k + 1}`);
/** The names a frame records for an operations system, in order; an equation reads each as `<system>.<name>`. */
export function opsState(y) {
    return [...OPS_TOTALS, ...y.stations.flatMap(s => OPS_STATION.map(k => `${s.id}.${k}`)),
        ...y.locations.map(l => `${l.id}.count`), ...(y.orders ?? []).map(o => `${o.id}.done`)];
}
function hash(seed, text) {
    let h = (0x811c9dc5 ^ seed) >>> 0;
    for (let i = 0; i < text.length; i++)
        h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return h || 0x9e3779b9;
}
/**
 * The kernel: { spec, names, step(vars, dt), write(vars, slots), reset(), save(), load(state), command(cmd), events(),
 * view() }. `events()` hands over the events made since it was last called, in order. The spec must have its
 * parameters resolved. `sceneSeed` is the scene's seed, used when the system states none.
 */
export function createOps(spec0, sceneSeed = 0) {
    let spec = validateOps(spec0, { resolved: true });
    const seed = (spec.seed ?? sceneSeed ?? 0) >>> 0, names = opsState(spec), scale = spec.time_scale ?? 1, windowS = spec.window_s ?? 3600;
    const period = spec.shifts?.period_s ?? 86400, windows = spec.shifts?.windows ?? [[0, period]], perPeriod = windows.reduce((a, w) => a + w[1] - w[0], 0);
    let routingOf, locSpec, stationSpec, resourceSpec, idealOf, takt;
    /** The maps the kernel reads its plant through, from the spec as it stands (an edit changes them, ops_set). */
    function index() {
        routingOf = new Map(spec.routings.map(r => [r.item, r]));
        locSpec = new Map(spec.locations.map(l => [l.id, l]));
        stationSpec = new Map(spec.stations.map(s => [s.id, s]));
        resourceSpec = new Map((spec.resources ?? []).map(r => [r.id, r]));
        idealOf = (item, op) => { const o = routingOf.get(item).ops[op]; return o.ideal_s ?? o.cycle_s; };
        takt = opsTakt(spec);
    }
    index();
    const firstOp = r => r.ops.findIndex(o => !o.rework);
    let programs = new Map(spec.stations.filter(st => st.plc).map(st => [st.id, stationPlc(st.plc)]));
    /**
     * A station's program scanned with the machine's inputs now; its Run permits the start. A program with a timer that
     * holds a start is scanned again a second later, so a TON's time passes on the working clock.
     */
    function plcPermits(m, ready) {
        const program = programs.get(m.station);
        if (!program)
            return true;
        const st = stationSpec.get(m.station), dt = Math.max(0, S.tau - (m.plc?.at ?? S.tau)) * 1000;
        const state = scan(program, m.plc?.state ?? initialState(program), { Ready: ready, OutFree: room(st.out) > 0, Permit: m.signals.permit === 1, Starved: !ready, Blocked: room(st.out) <= 0 }, dt);
        m.plc = { state, at: S.tau };
        const run = !!state.vals[PLC_RUN];
        if (!run && program.vars.some(x => x.type === 'TON' || x.type === 'TOF') && !(m.plcWake > S.tau)) {
            m.plcWake = S.tau + 1;
            timer(m.plcWake, 'plc', { machine: m.id });
        }
        return run;
    }
    /** The op after `i` on the normal path (rework ops are only reached by a failed inspection), or DONE. */
    const nextOp = (r, i) => { for (let k = i + 1; k < r.ops.length; k++)
        if (!r.ops[k].rework)
            return k; return DONE; };
    let S, out;
    const emit = e => { const rec = { t: S.tau, ev: e.ev, seq: S.seq++, ...e }; rec.ev = e.ev; out.push(rec); return rec; };
    // ---- random streams: plain numbers in the state, one per use
    function draw(key) {
        let r = S.rng[key] ?? hash(seed, key);
        r = (r + 0x6d2b79f5) >>> 0;
        S.rng[key] = r;
        let t = r;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    const exponential = (key, mean) => -mean * Math.log(1 - draw(key));
    // ---- timers: a binary heap of plain records { at, ord, kind, … }; a cancelled one is marked dead and skipped
    const less = (a, b) => a.at < b.at || (a.at === b.at && a.ord < b.ord);
    function push(x) {
        const h = S.heap;
        h.push(x);
        let i = h.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (!less(h[i], h[p]))
                break;
            [h[i], h[p]] = [h[p], h[i]];
            i = p;
        }
    }
    function pop() {
        const h = S.heap, top = h[0], last = h.pop();
        if (h.length) {
            h[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < h.length && less(h[l], h[m]))
                    m = l;
                if (r < h.length && less(h[r], h[m]))
                    m = r;
                if (m === i)
                    break;
                [h[i], h[m]] = [h[m], h[i]];
                i = m;
            }
        }
        return top;
    }
    const timer = (at, kind, fields) => { const x = { at, ord: S.ord++, kind, ...fields }; push(x); return x.ord; };
    // ---- locations and entities
    const room = id => locSpec.get(id).capacity - S.locs[id].q.length - S.locs[id].reserved;
    function newEntity(item, fields) {
        S.serial[item] = (S.serial[item] ?? 0) + 1;
        const id = `${item}#${S.serial[item]}`;
        S.ents[id] = { id, item, lot: null, order: null, op: DONE, loc: null, since: S.tau, rework: 0, born: S.tau, wip: false, stage: null, ...fields };
        if (S.ents[id].wip)
            S.wip[id] = 1;
        return S.ents[id];
    }
    const cut = (list, id) => { const i = list.indexOf(id); if (i >= 0)
        list.splice(i, 1); };
    /** Takes an entity out of its location: its queue, its item's list and the work in process there. */
    function take(e) {
        const l = S.locs[e.loc];
        if (!l)
            return;
        cut(l.q, e.id);
        if (l.items[e.item])
            cut(l.items[e.item], e.id);
        cut(l.wip, e.id);
    }
    /** No longer in process: finished, scrapped, shipped or consumed. */
    function done(e) {
        e.wip = false;
        delete S.wip[e.id];
        const l = S.locs[e.loc];
        if (l)
            cut(l.wip, e.id);
    }
    /** Puts an entity into a location (room was checked or reserved), and what arriving there sets going. */
    function put(e, loc, fields = {}) {
        const from = e.loc;
        e.loc = loc;
        e.since = S.tau;
        const L = S.locs[loc];
        L.q.push(e.id);
        (L.items[e.item] ??= []).push(e.id);
        if (e.wip && e.op !== DONE)
            L.wip.push(e.id);
        if (from !== undefined && from !== null)
            emit({ ev: 'move', entity: e.id, from, to: loc, ...fields });
        const ls = locSpec.get(loc);
        if (ls.kind === 'conveyor') {
            // On a belt that stands, it rides when the belt runs again: the restart adds the time the belt stood.
            const stopped = S.locs[loc].stoppedSince;
            e.arrive = S.tau + ls.transit_s - (stopped === null ? 0 : S.tau - stopped);
            if (stopped === null)
                timer(e.arrive, 'convey', { loc, entity: e.id });
        }
        if (e.wip && e.op === DONE && routingOf.get(e.item)?.to === loc) {
            done(e);
            S.completed++;
            if (e.order) {
                const o = S.orders[e.order];
                o.done++;
                emit({ ev: 'complete', entity: e.id, item: e.item, order: e.order, to: loc });
                if (o.done === o.spec.qty) {
                    o.closed = true;
                    emit({ ev: 'close', order: e.order, late_s: o.spec.due_s === undefined ? 0 : Math.max(0, S.tau - o.spec.due_s) });
                }
            }
            else
                emit({ ev: 'complete', entity: e.id, item: e.item, order: null, to: loc });
        }
        S.dirty = true;
    }
    function gone(e) {
        take(e);
        done(e);
        e.loc = null;
        delete S.ents[e.id];
    }
    // ---- resources
    function freeMember(skill) {
        let best = null;
        for (const m of S.members)
            if (m.free && m.skills.includes(skill) && (best === null || m.since < best.since))
                best = m;
        return best;
    }
    function hold(member, task) { member.free = false; member.task = task; }
    function release(member) {
        member.free = true;
        member.task = null;
        member.since = S.tau;
        S.dirty = true;
    }
    const memberById = id => S.members.find(m => m.id === id);
    const taskSeq = () => `task-${++S.tasks.n}`;
    // ---- machines
    const machineById = id => S.machines.find(m => m.id === id);
    const opOf = job => routingOf.get(job.item).ops[job.op];
    function cycleOf(m, op) {
        if (!op.cycle_cv)
            return op.cycle_s;
        const key = `cycle:${m.station}:${op.id}`, s2 = Math.log(1 + op.cycle_cv * op.cycle_cv), u = Math.max(1 - draw(key), 1e-300), z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * draw(key));
        return op.cycle_s * Math.exp(Math.sqrt(s2) * z - s2 / 2);
    }
    const ttfOf = m => { const st = stationSpec.get(m.station); return st.mtbf_s === undefined ? null : exponential(`fail:${m.id}`, st.mtbf_s); };
    function cancel(m) { m.timer = null; }
    /** Runs what the machine is doing now from `S.tau`: the next phase end, failure, repair or maintenance end. */
    function plan(m) {
        m.since = S.tau;
        if (m.estop)
            return;
        let at = null, what = null;
        if (m.down) {
            if (m.repairing) {
                at = S.tau + m.rem;
                what = 'repair';
            }
        }
        else if (m.pm) {
            if (m.pm.running) {
                at = S.tau + m.pm.left;
                what = 'pm';
            }
        }
        else if (m.job) {
            if (m.ttf !== null && m.ttf < m.job.left) {
                at = S.tau + m.ttf;
                what = 'fail';
            }
            else if (m.job.left !== Infinity) {
                at = S.tau + m.job.left;
                what = 'phase';
            }
        }
        m.timer = at === null ? null : timer(at, 'machine', { machine: m.id, what });
    }
    /** Counts the time since the machine's last plan: work done, operating time, time to failure. */
    function sync(m) {
        const e = S.tau - m.since;
        m.since = S.tau;
        if (e <= 0 || m.estop)
            return;
        if (m.down) {
            if (m.repairing)
                m.rem -= e;
        }
        else if (m.pm) {
            if (m.pm.running)
                m.pm.left -= e;
        }
        else if (m.job) {
            m.job.left -= e;
            m.opTime += e;
            if (m.ttf !== null)
                m.ttf -= e;
        }
    }
    /**
     * The stations some work still needs, once per settling: an op-1 station of a released order with jobs left to
     * start, and every station an op of a work-in-process entity's routing is still to visit (a rework op counts).
     */
    let neededSet = null;
    function needed(station) {
        if (!neededSet) {
            neededSet = new Set();
            for (const o of Object.values(S.orders))
                if (o.released && o.started < o.spec.qty) {
                    const r = routingOf.get(o.spec.item);
                    for (const op of r.ops)
                        neededSet.add(op.station);
                }
            for (const e of Object.keys(S.wip).map(id => S.ents[id]))
                if (e && e.wip && e.op !== DONE) {
                    const r = routingOf.get(e.item);
                    for (let k = e.op; k < r.ops.length; k++)
                        neededSet.add(r.ops[k].station);
                }
        }
        return neededSet.has(station);
    }
    /** Starts the job a machine can take now, or says why it waits (starved, ready). */
    /** Whether more of `item` can still come to its op `k` at `here`: one before it in process, or an order not all started. */
    function moreComing(item, k, here) {
        for (const id of Object.keys(S.wip)) {
            const x = S.ents[id];
            if (x.item === item && x.op !== DONE && (x.op <= k || routingOf.get(item).ops[x.op]?.rework) && !(x.op === k && x.loc === here))
                return true;
        }
        // An entity on a machine is at the op the machine works (a new one has no op until its first ends).
        if (S.machines.some(x => x.job?.item === item && (x.job.op <= k || routingOf.get(item).ops[x.job.op]?.rework)))
            return true;
        return Object.values(S.orders).some(o => o.spec.item === item && o.started < o.spec.qty);
    }
        function tryStart(m) {
        const st = stationSpec.get(m.station), L = S.locs[st.in], inq = L.q;
        const has = (consumes, except) => (consumes ?? []).every(l => (L.items[l.item]?.length ?? 0) - (except && S.ents[except].item === l.item ? 1 : 0) >= l.qty);
        let cand = null, any = false;
        // Work in process first, first in first out: finishing what is started holds less material.
        const batched = new Set();
        for (const id of L.wip) {
            const e = S.ents[id];
            if (!e.wip || e.op === DONE)
                continue;
            const r = routingOf.get(e.item), op = r.ops[e.op];
            if (op.station !== st.id)
                continue;
            any = true;
            if ((op.batch ?? 1) > 1) {
                // A batch op (an oven, a washer): it loads up to `batch` of one op at once, the oldest first; it starts
                // full, or with at least `batch_min` once the oldest has waited `batch_wait_s` (the load rule).
                const key = `${e.item}/${e.op}`;
                if (batched.has(key))
                    continue;
                batched.add(key);
                const lot = L.wip.filter(x => S.ents[x].item === e.item && S.ents[x].op === e.op).slice(0, op.batch);
                // The last of the orders: when no more can come to this op, what waits is the last load, at any fill.
                const last = lot.length < op.batch && !moreComing(e.item, e.op, st.in);
                const min = last ? 1 : op.batch_min ?? op.batch, waited = S.tau - Math.min(...lot.map(x => S.ents[x].since));
                if (lot.length >= op.batch || (lot.length >= min && waited >= (op.batch_wait_s ?? 0))) {
                    cand = { entity: e.id, entities: lot, item: e.item, op: e.op, order: e.order, rule: lot.length >= op.batch ? 'batch-full' : last ? 'batch-last' : 'batch-min-wait' };
                    break;
                }
                if (lot.length >= min && !(m.batchWake > S.tau)) {
                    m.batchWake = S.tau + (op.batch_wait_s ?? 0) - waited;
                    timer(m.batchWake, 'plc', { machine: m.id });
                }
                continue;
            }
            if (has(op.consumes, e.id)) {
                cand = { entity: e.id, item: e.item, op: e.op, order: e.order, rule: 'fifo' };
                break;
            }
        }
        if (!cand) {
            const open = [];
            for (const o of Object.values(S.orders)) {
                const r = routingOf.get(o.spec.item);
                if (o.released && o.started < o.spec.qty && r.ops[firstOp(r)].station === st.id)
                    open.push(o);
            }
            open.sort((a, b) => (b.spec.priority ?? 0) - (a.spec.priority ?? 0) || (a.spec.due_s ?? Infinity) - (b.spec.due_s ?? Infinity) || (a.spec.release_s ?? 0) - (b.spec.release_s ?? 0) || (a.spec.id < b.spec.id ? -1 : 1));
            for (const o of open) {
                any = true;
                const r = routingOf.get(o.spec.item), k = firstOp(r);
                if (has(r.ops[k].consumes)) {
                    cand = { entity: null, item: o.spec.item, op: k, order: o.spec.id, rule: 'priority-due-release' };
                    break;
                }
            }
        }
        if (!cand) {
            m.wait = any || needed(st.id) ? ['starved', 'inputs'] : ['idle', 'no-order'];
            return false;
        }
        if (m.signals.permit === 0) {
            m.wait = ['ready', 'permit'];
            return false;
        }
        if (!plcPermits(m, true)) {
            m.wait = ['ready', 'plc'];
            return false;
        }
        const op = routingOf.get(cand.item).ops[cand.op];
        let member = null;
        if (op.needs !== undefined) {
            member = freeMember(op.needs);
            if (!member) {
                m.wait = ['ready', 'member'];
                return false;
            }
        }
        // Start: take the entity and what the op consumes from the station's in.
        let e;
        const consumed = [];
        for (const l of op.consumes ?? [])
            for (let n = 0; n < l.qty; n++) {
                const id = L.items[l.item].find(x => x !== cand.entity);
                consumed.push(id);
                S.ents[id].loc && take(S.ents[id]);
            }
        if (cand.entities) {
            for (const id of cand.entities) {
                const x = S.ents[id];
                take(x);
                x.loc = `@${m.id}`;
                x.since = S.tau;
            }
            e = S.ents[cand.entity];
        }
        else if (cand.entity) {
            e = S.ents[cand.entity];
            take(e);
        }
        else {
            const o = S.orders[cand.order];
            o.started++;
            // `from`: the first entity it is made of, whose body it is in the scene until an op gives it its own.
            e = newEntity(cand.item, { order: cand.order, wip: true, from: consumed[0] ?? null });
            S.released++;
        }
        e.loc = `@${m.id}`;
        e.since = S.tau;
        // A member bound to a physical unit does the op in the engine (it loads the machine, the machine runs, it
        // unloads): the op has no clock here, and ends when the bridge says its entity stands in the station's out
        // (`ops_done` of its task). The physics owns its setup and its cycle.
        const physical = !!(member && resourceSpec.get(member.resource).physical);
        const setup = !physical && (op.setup_s ?? 0) > 0 && m.lastOp !== null && m.lastOp !== `${cand.item}/${op.id}` ? op.setup_s : 0;
        m.lastOp = `${cand.item}/${op.id}`;
        const task = member ? taskSeq() : null;
        m.job = { entity: e.id, ...(cand.entities ? { entities: [...cand.entities] } : {}), item: cand.item, op: cand.op, phase: setup > 0 ? 'setup' : 'cycle', left: physical ? Infinity : setup > 0 ? setup : cycleOf(m, op), member: member?.id ?? null, task, ...(physical ? { physical: true } : {}) };
        for (const id of cand.entities ?? [e.id])
            emit({ ev: 'start', station: st.id, machine: m.id, op: op.id, entity: id, order: S.ents[id].order, rule: cand.rule, setup, ...(cand.entities ? { batch: cand.entities.length } : {}), ...(member ? { by: member.id } : {}) });
        if (member) {
            hold(member, task);
            emit({ ev: 'assign', task, kind: 'op', resource: member.resource, member: member.id, entities: [e.id], station: st.id, machine: m.id });
            if (physical)
                S.tasks.open[task] = { id: task, op: op.id, station: st.id, machine: m.id, member: member.id, from: st.in, to: st.out, entities: [e.id], physical: true };
            else if (op.load_s !== undefined)
                timer(S.tau + setup + op.load_s, 'unload', { machine: m.id, task });
        }
        for (const id of consumed) {
            emit({ ev: 'consume', entity: id, into: e.id, station: st.id });
            done(S.ents[id]);
            delete S.ents[id];
        }
        if (!cand.entity)
            emit({ ev: 'produce', entity: e.id, item: e.item, order: e.order, station: st.id, consumed });
        plan(m);
        return true;
    }
    function freeOpMember(m, by = null) {
        const j = m.job;
        if (j?.member) {
            const mem = memberById(j.member);
            emit({ ev: 'done', task: j.task, kind: 'op', resource: mem.resource, member: mem.id, ...(by ? { by } : {}) });
            release(mem);
            j.member = null;
        }
    }
    /**
     * A finished op: each entity it worked (one, or a batch's) is inspected and given its next op, and held until the
     * station's out has room for it. The energy and the ideal time are the op's, shared by the batch it worked.
     */
    function finishOp(m, by = null) {
        const st = stationSpec.get(m.station), j = m.job, r = routingOf.get(j.item), op = r.ops[j.op], ids = j.entities ?? [j.entity];
        const ideal = (op.ideal_s ?? op.cycle_s) / (op.batch ?? 1);
        m.cycles++;
        S.energy[st.id] += op.energy_j ?? 0;
        S.energyTotal += op.energy_j ?? 0;
        for (const id of ids) {
            const e = S.ents[id];
            // An op that changes what the entity is (its `body`): the entity is at that stage now, in the plant and the scene.
            if (op.body)
                e.stage = op.id;
            emit({ ev: 'finish', station: st.id, machine: m.id, op: op.id, entity: e.id, ...(op.body ? { stage: op.id } : {}), ...(j.entities ? { batch: ids.length } : {}) });
            m.done++;
            S.stationDone[st.id]++;
            S.ideal[st.id] += ideal;
        }
        freeOpMember(m, by);
        m.job = null;
        m.out = [];
        for (const id of ids) {
            const e = S.ents[id];
            let next = op.rework ? r.ops.findIndex(o => o.id === op.then) : nextOp(r, j.op), dest = st.out;
            if (op.inspect) {
                const pass = draw(`inspect:${j.item}:${op.id}`) < op.inspect.yield;
                emit({ ev: 'inspect', station: st.id, machine: m.id, op: op.id, entity: e.id, pass });
                if (!pass) {
                    S.ideal[st.id] -= ideal;
                    const max = op.inspect.max_rework ?? 1;
                    if (op.inspect.rework !== undefined && e.rework < max) {
                        e.rework++;
                        next = r.ops.findIndex(o => o.id === op.inspect.rework);
                        dest = op.inspect.reject ?? st.out;
                        emit({ ev: 'rework', station: st.id, machine: m.id, op: op.id, entity: e.id });
                    }
                    else {
                        emit({ ev: 'scrap', station: st.id, machine: m.id, op: op.id, entity: e.id });
                        S.scrapped++;
                        S.scrap[st.id]++;
                        if (e.order)
                            S.orders[e.order].scrapped++;
                        gone(e);
                        continue;
                    }
                }
            }
            e.op = next;
            m.out.push({ entity: e.id, to: dest });
        }
        if (!m.out.length) {
            m.out = null;
            m.freeSince = S.tau;
        }
    }
    function fireMachine(x) {
        const m = machineById(x.machine);
        if (m.timer !== x.ord)
            return;
        m.timer = null;
        sync(m);
        if (x.what === 'repair') {
            m.down = false;
            m.repairing = false;
            m.ttf = ttfOf(m);
            if (m.repairBy) {
                const mem = memberById(m.repairBy);
                emit({ ev: 'repair', station: m.station, machine: m.id, by: mem.id });
                emit({ ev: 'done', task: m.repairTask, kind: 'repair', resource: mem.resource, member: mem.id });
                release(mem);
                m.repairBy = null;
            }
            else
                emit({ ev: 'repair', station: m.station, machine: m.id });
            plan(m);
        }
        else if (x.what === 'pm') {
            const p = m.pm;
            m.pm = null;
            m.freeSince = S.tau;
            if (p.kind === 'pm')
                m.opTime = 0;
            else
                m.cycles = 0;
            emit({ ev: p.kind === 'pm' ? 'maintain' : 'tool', station: m.station, machine: m.id, seconds: p.seconds, ...(p.by ? { by: p.by } : {}) });
            if (p.by) {
                const mem = memberById(p.by);
                emit({ ev: 'done', task: p.task, kind: p.kind === 'pm' ? 'maintain' : 'tool', resource: mem.resource, member: mem.id });
                release(mem);
            }
        }
        else if (x.what === 'fail') {
            const st = stationSpec.get(m.station);
            m.down = true;
            m.ttf = null;
            m.rem = exponential(`repair:${m.id}`, st.mttr_s);
            m.repairing = st.repair === undefined;
            emit({ ev: 'fail', station: m.station, machine: m.id });
            plan(m);
        }
        else if (m.job.phase === 'setup') {
            m.job.phase = 'cycle';
            m.job.left = cycleOf(m, opOf(m.job));
            plan(m);
        }
        else
            finishOp(m);
        S.dirty = true;
    }
    /** Maintenance or a tool change that is due, started when the machine is between jobs (and has its member). */
    function tryService(m) {
        const st = stationSpec.get(m.station);
        let kind = null, def = null;
        if (m.pm)
            ({ kind } = m.pm);
        else if (st.maintenance && m.opTime >= st.maintenance.every_s)
            [kind, def] = ['pm', st.maintenance];
        else if (st.tool && m.cycles >= st.tool.life_cycles)
            [kind, def] = ['tool', st.tool];
        if (!kind)
            return false;
        if (!m.pm) {
            const seconds = kind === 'pm' ? def.duration_s : def.change_s;
            m.pm = { kind, left: seconds, seconds, running: false, by: null, task: null, skill: def.skill ?? null };
        }
        if (!m.pm.running) {
            if (m.pm.skill) {
                const mem = freeMember(m.pm.skill);
                if (!mem)
                    return true;
                const task = taskSeq();
                hold(mem, task);
                m.pm.by = mem.id;
                m.pm.task = task;
                emit({ ev: 'assign', task, kind: kind === 'pm' ? 'maintain' : 'tool', resource: mem.resource, member: mem.id });
            }
            m.pm.running = true;
            plan(m);
        }
        return true;
    }
    function tryRepair(m) {
        if (!m.down || m.repairing)
            return;
        const st = stationSpec.get(m.station), mem = freeMember(st.repair);
        if (!mem)
            return;
        const task = taskSeq();
        hold(mem, task);
        m.repairBy = mem.id;
        m.repairTask = task;
        m.repairing = true;
        emit({ ev: 'assign', task, kind: 'repair', resource: mem.resource, member: mem.id });
        plan(m);
    }
    function stateOf(m) {
        if (m.estop)
            return ['e-stopped', null];
        if (m.down)
            return ['faulted', m.repairing ? 'repair' : 'repair-wait'];
        if (m.pm)
            return ['maintenance', m.pm.running ? m.pm.kind : `${m.pm.kind}-wait`];
        if (m.job)
            return ['active', m.job.phase];
        if (m.out)
            return ['blocked', 'out'];
        return m.wait ?? ['idle', 'no-order'];
    }
    /** Adds the time since the machine's state began to its station's totals by state (the live shares read them). */
    function account(m) {
        const d = S.tau - (m.stateSince ?? 0);
        if (d > 0 && m.state) {
            const a = S.acc[m.station];
            a[OPS_STATES.indexOf(m.state)] += d;
            if (m.state === 'maintenance' && (m.reason === 'pm' || m.reason === 'pm-wait'))
                S.pm[m.station] += d;
        }
        m.stateSince = S.tau;
    }
    /** A station's state seconds so far, the running state of each machine counted to now. */
    function accNow(st) {
        const a = [...S.acc[st]];
        for (const m of S.machines)
            if (m.station === st && m.state)
                a[OPS_STATES.indexOf(m.state)] += S.tau - (m.stateSince ?? 0);
        return a;
    }
    function noteStates() {
        for (const m of S.machines.filter(x => !x.gone)) {
            const [state, reason] = stateOf(m);
            if (state !== m.state || reason !== m.reason) {
                account(m);
                emit({ ev: 'state', station: m.station, machine: m.id, state, was: m.state, ...(reason ? { reason } : {}) });
                m.state = state;
                m.reason = reason;
            }
        }
    }
    // ---- conveyors: a belt runs while its head can go on, and stops (every entity on it with it) while its to is full
    function settleConveyor(id) {
        const L = S.locs[id], ls = locSpec.get(id);
        let moved = false;
        while (L.q.length) {
            const e = S.ents[L.q[0]];
            if (L.stoppedSince === null && e.arrive > S.tau)
                break;
            if (room(ls.to) <= 0) {
                if (L.stoppedSince === null) {
                    L.stoppedSince = S.tau;
                    emit({ ev: 'signal', location: id, belt: 'stopped' });
                }
                break;
            }
            if (L.stoppedSince !== null) {
                // The belt starts again: what rides it lost the time it stood.
                const lost = S.tau - L.stoppedSince;
                L.stoppedSince = null;
                emit({ ev: 'signal', location: id, belt: 'running' });
                for (const x of L.q) {
                    const ent = S.ents[x];
                    ent.arrive += lost;
                    if (ent.arrive > S.tau)
                        timer(ent.arrive, 'convey', { loc: id, entity: x });
                }
                if (S.ents[L.q[0]].arrive > S.tau)
                    break;
            }
            take(e);
            put(e, ls.to);
            moved = true;
        }
        return moved;
    }
    // ---- moves: lots asked of a resource at a reorder point
    /** How many of `item` are on their way to `to`: an unpacking move's lot counts as what it holds. */
    function inTransit(to, item) {
        let n = 0;
        for (const t of Object.values(S.tasks.open))
            if (t.to === to) {
                const carried = t.entities.filter(id => S.ents[id]?.loc === `~${t.id}`);
                if (t.unpack)
                    n += !item ? carried.length * t.per : item === t.unpack.item ? carried.length * t.unpack.qty : item === t.unpack.container ? carried.length : 0;
                else
                    n += carried.filter(id => !item || S.ents[id]?.item === item).length;
            }
        return n;
    }
    /** The places a lot of one entity takes at its destination: what it holds when it is unpacked there. */
    const perOf = mv => mv.unpack ? mv.unpack.qty + (mv.unpack.container ? 1 : 0) : 1;
    function tryMoves() {
        let any = false;
        for (const mv of spec.moves ?? []) {
            const want = mv.unpack ? mv.unpack.item : mv.item;
            const atTo = S.locs[mv.to].q.filter(id => !want || S.ents[id].item === want).length + inTransit(mv.to, want);
            if (atTo > mv.reorder_at)
                continue;
            const avail = S.locs[mv.from].q.filter(id => !mv.item || S.ents[id].item === mv.item), per = perOf(mv);
            const n = Math.min(mv.lot, avail.length, Math.floor(room(mv.to) / per));
            if (n <= 0)
                continue;
            const mem = freeMember(mv.by);
            if (!mem)
                continue;
            // A pile is taken from its top (`take: last`), a lane or a rack from its oldest.
            const id = taskSeq(), ents = mv.take === 'last' ? avail.slice(-n).reverse() : avail.slice(0, n), physical = !!resourceSpec.get(mem.resource).physical;
            hold(mem, id);
            S.locs[mv.to].reserved += n * per;
            S.tasks.open[id] = { id, move: mv.id, member: mem.id, from: mv.from, to: mv.to, entities: ents, physical, per, ...(mv.unpack ? { unpack: { ...mv.unpack } } : {}) };
            emit({ ev: 'assign', task: id, kind: 'move', resource: mem.resource, member: mem.id, entities: ents, from: mv.from, to: mv.to });
            for (const x of ents) {
                const e = S.ents[x];
                take(e);
                emit({ ev: 'move', entity: x, from: mv.from, to: `~${id}`, by: mem.id, task: id });
                e.loc = `~${id}`;
                e.since = S.tau;
            }
            if (!physical)
                timer(S.tau + mv.travel_s, 'task', { task: id });
            any = true;
        }
        return any;
    }
    function finishTask(id, by) {
        const t = S.tasks.open[id];
        if (!t)
            throw Error(`system ${spec.id}: no open task ${id}`);
        delete S.tasks.open[id];
        if (t.op !== undefined) {
            // A physical op done: the machine's op finishes now, as its clock would have ended it
            const m = machineById(t.machine);
            sync(m);
            m.timer = null;
            finishOp(m, by);
            plan(m);
            S.dirty = true;
            return;
        }
        S.locs[t.to].reserved -= t.entities.filter(x => S.ents[x]?.loc === `~${id}`).length * (t.per ?? 1);
        for (const x of t.entities) {
            const e = S.ents[x];
            if (e?.loc === `~${id}`) {
                put(e, t.to, { by: t.member, task: id });
                if (t.unpack)
                    unpack(e, t.unpack);
            }
        }
        const mem = memberById(t.member);
        emit({ ev: 'done', task: id, kind: 'move', resource: mem.resource, member: mem.id, ...(by ? { by } : {}) });
        release(mem);
    }
    /**
     * An entity that arrived where it is unpacked becomes what it holds: `qty` entities of `item` at its location (their
     * lot its lot, or its id), and the `container` it came in, empty. It leaves the plant; the `unpack` event names
     * what it became, its genealogy.
     */
    function unpack(e, u) {
        const at = e.loc, lot = e.lot ?? e.id;
        take(e);
        done(e);
        delete S.ents[e.id];
        const made = Array.from({ length: u.qty }, () => newEntity(u.item, { lot })), box = u.container ? newEntity(u.container, { lot }) : null;
        emit({ ev: 'unpack', entity: e.id, at, item: u.item, made: made.map(x => x.id), ...(box ? { container: box.id } : {}) });
        for (const x of box ? [...made, box] : made)
            put(x, at);
    }
    // ---- inbound and outbound
    function deliver(x) {
        const ib = S.inbound[x.inbound], sp = spec.inbound.find(i => i.id === x.inbound);
        ib.n++;
        ib.pending.push({ lot: `${sp.id}-${ib.n}`, left: sp.qty });
        const next = nextTime(sp, ib.n);
        if (next !== null)
            timer(next, 'inbound', { inbound: sp.id });
    }
    function settleInbound() {
        let any = false;
        for (const sp of spec.inbound ?? []) {
            const ib = S.inbound[sp.id];
            while (ib.pending.length && room(sp.to) > 0) {
                const p = ib.pending[0], e = newEntity(sp.item, { lot: p.lot });
                emit({ ev: 'arrive', inbound: sp.id, entity: e.id, item: sp.item, lot: p.lot, to: sp.to });
                e.loc = null;
                put(e, sp.to);
                p.left--;
                any = true;
                if (!p.left)
                    ib.pending.shift();
            }
        }
        return any;
    }
    function dispatch(x) {
        const sp = spec.outbound.find(o => o.id === x.outbound), ob = S.outbound[sp.id];
        ob.n++;
        const ids = S.locs[sp.from].q.filter(id => S.ents[id].item === sp.item).slice(0, sp.qty);
        for (const id of ids) {
            emit({ ev: 'ship', outbound: sp.id, entity: id, from: sp.from });
            gone(S.ents[id]);
            S.shipped++;
        }
        emit({ ev: 'dispatch', outbound: sp.id, qty: sp.qty, shipped: ids.length, short: sp.qty - ids.length });
        const next = nextTime(sp, ob.n);
        if (next !== null)
            timer(next, 'outbound', { outbound: sp.id });
        S.dirty = true;
    }
    /** The time of the (n+1)-th delivery or shipment, or null after the last. */
    function nextTime(sp, n) {
        if (sp.at_s)
            return n < sp.at_s.length ? sp.at_s[n] : null;
        return (sp.first_s ?? sp.every_s) + n * sp.every_s;
    }
    // ---- the loop
    function settle() {
        for (let guard = 0; guard < 100000; guard++) {
            S.dirty = false;
            neededSet = null;
            let changed = false;
            for (const l of spec.locations)
                if (l.kind === 'conveyor' && settleConveyor(l.id))
                    changed = true;
            if (settleInbound())
                changed = true;
            for (const m of S.machines) {
                if (m.estop)
                    continue;
                // What the machine holds goes out, oldest first, as its out has room; it is blocked until all is out.
                while (m.out?.length && room(m.out[0].to) > 0) {
                    const { entity, to } = m.out.shift();
                    if (!m.out.length)
                        m.out = null;
                    m.freeSince = S.tau;
                    put(S.ents[entity], to);
                    changed = true;
                }
            }
            for (const m of S.machines)
                tryRepair(m);
            // The machine that has waited longest goes first for a shared member or input; a tie goes in declared order.
            for (const m of S.machines)
                if (m.retiring && !m.gone && !(m.job || m.out || m.down || m.pm)) {
                    account(m);
                    m.gone = true;
                    emit({ ev: 'state', station: m.station, machine: m.id, state: 'idle', was: m.state, reason: 'removed' });
                    m.state = 'idle';
                    m.reason = 'removed';
                }
            const waiting = S.machines.filter(m => !(m.gone || m.retiring || m.estop || m.down || m.job || m.out)).sort((a, b) => a.freeSince - b.freeSince);
            for (const m of waiting) {
                if (tryService(m))
                    continue;
                if (tryStart(m))
                    changed = true;
            }
            if (tryMoves())
                changed = true;
            if (!changed && !S.dirty)
                break;
        }
        noteStates();
    }
    function fire(x) {
        if (x.kind === 'machine')
            fireMachine(x);
        else if (x.kind === 'convey' || x.kind === 'plc')
            S.dirty = true;
        else if (x.kind === 'unload') {
            const m = machineById(x.machine);
            if (m.job?.task === x.task)
                freeOpMember(m);
        }
        else if (x.kind === 'task') {
            if (S.tasks.open[x.task])
                finishTask(x.task);
        }
        else if (x.kind === 'release') {
            const o = S.orders[x.order];
            o.released = true;
            emit({ ev: 'release', order: o.spec.id, item: o.spec.item, qty: o.spec.qty });
        }
        else if (x.kind === 'inbound')
            deliver(x);
        else if (x.kind === 'outbound')
            dispatch(x);
    }
    function advance(until) {
        while (S.heap.length && S.heap[0].at <= until) {
            const x = pop();
            S.tau = Math.max(S.tau, x.at);
            fire(x);
            settle();
        }
        S.tau = Math.max(S.tau, until);
        for (const m of S.machines)
            sync(m);
    }
    function workAt(wall) {
        const k = Math.floor(wall / period), r = wall - k * period;
        let w = k * perPeriod;
        for (const [a, b] of windows)
            w += Math.max(0, Math.min(r, b) - a);
        return w;
    }
    /** Every BINS-th of the window a snapshot of each station's state seconds and the units finished. */
    const BINS = 30, orderIds = (spec.orders ?? []).map(o => o.id);
    function closeBins() {
        const width = windowS / BINS;
        while (S.tau >= S.nextBin) {
            S.bins.push({ t: S.nextBin, acc: Object.fromEntries(spec.stations.map(st => [st.id, accNow(st.id)])), completed: S.completed });
            if (S.bins.length > BINS + 1)
                S.bins.shift();
            S.nextBin += width;
            bottleneckNow();
        }
    }
    /** The window's shares by station and its throughput: from the oldest snapshot to now. */
    function liveNumbers() {
        const first = S.bins[0], span = first ? S.tau - first.t : 0, shares = new Map(), stationOee = new Map();
        let ideal = 0, planned = 0;
        for (const st of spec.stations) {
            const now = accNow(st.id), was = first?.acc[st.id] ?? now.map(() => 0), d = now.map((v, i) => v - was[i]), sum = d.reduce((a, v) => a + v, 0) || 0;
            const share = i => sum > 0 ? d[i] / sum : 0;
            shares.set(st.id, { utilization: share(3), blocked: share(4), starved: share(1) + share(2), down: share(5) + share(6) + share(7), active: share(3) + share(5) });
            const n = S.machines.filter(m => m.station === st.id && !m.gone).length, plan = Math.max(0, now.reduce((a, v) => a + v, 0) - S.pm[st.id]);
            stationOee.set(st.id, plan > 0 ? Math.max(0, S.ideal[st.id]) / plan : 0);
            ideal += Math.max(0, S.ideal[st.id]);
            planned += plan;
            void n;
        }
        return { shares, rate: span > 0 ? (S.completed - first.completed) / span * 3600 : 0, oee: planned > 0 ? ideal / planned : 0, stationOee };
    }
    /**
     * The bottleneck by its rule (OPS_RULES): `active-share` names the station most of whose time is its own (working or
     * down), least held up by its neighbours, when that share reaches the planned load; under it every station waits
     * for work and the plant is `demand-limited`; before the first snapshot it is `none`.
     */
    function bottleneckNow() {
        if (S.bins.length < 2) {
            S.bottleneck = -1;
            S.rule = 0;
            return;
        }
        const { shares } = liveNumbers();
        let best = -1, bestActive = -1;
        spec.stations.forEach((st, i) => { const a = shares.get(st.id).active; if (a > bestActive + 1e-9) {
            best = i;
            bestActive = a;
        } });
        [S.bottleneck, S.rule] = bestActive >= PLANNED_LOAD ? [best, 1] : [-1, 2];
    }
    function build() {
        out = [];
        S = { tau: 0, seq: 0, ord: 0, steps: 0, heap: [], rng: {}, serial: {}, ents: {}, locs: {}, machines: [], members: [], orders: {}, inbound: {}, outbound: {}, tasks: { n: 0, open: {} },
            released: 0, completed: 0, scrapped: 0, shipped: 0, stationDone: {}, dirty: false, wip: {},
            acc: {}, pm: {}, energy: {}, scrap: {}, ideal: {}, energyTotal: 0, bins: [], nextBin: 0, bottleneck: -1, rule: 0 };
        for (const l of spec.locations)
            S.locs[l.id] = { q: [], items: {}, wip: [], reserved: 0, stoppedSince: null };
        for (const r of spec.resources ?? []) {
            const ids = r.members ?? Array.from({ length: r.count }, (_, k) => `${r.id}.${k + 1}`);
            for (const id of ids)
                S.members.push({ id, resource: r.id, skills: [...r.skills], free: true, since: 0, task: null });
        }
        for (const st of spec.stations) {
            S.stationDone[st.id] = 0;
            S.acc[st.id] = new Array(OPS_STATES.length).fill(0);
            S.pm[st.id] = S.energy[st.id] = S.scrap[st.id] = S.ideal[st.id] = 0;
            for (const id of machinesOf(st))
                S.machines.push({ id, station: st.id, state: null, reason: null, wait: null, job: null, out: null, lastOp: null, opTime: 0, cycles: 0, done: 0, ttf: null, down: false, repairing: false, rem: 0, repairBy: null, repairTask: null, pm: null, estop: false, timer: null, since: 0, freeSince: 0, plc: null, plcWake: 0, stateSince: 0, retiring: false, signals: { permit: 1 } });
        }
        for (const m of S.machines)
            m.ttf = ttfOf(m);
        noteStates();
        for (const l of spec.locations)
            for (const s of l.stock ?? [])
                for (let n = 0; n < s.qty; n++) {
                    const e = newEntity(s.item, { lot: s.lot ?? null });
                    emit({ ev: 'arrive', inbound: null, entity: e.id, item: s.item, lot: e.lot, to: l.id });
                    e.loc = null;
                    put(e, l.id);
                }
        for (const o of spec.orders ?? []) {
            S.orders[o.id] = { spec: o, released: false, started: 0, done: 0, scrapped: 0, closed: false };
            timer(o.release_s ?? 0, 'release', { order: o.id });
        }
        for (const sp of spec.inbound ?? []) {
            S.inbound[sp.id] = { n: 0, pending: [] };
            const at = nextTime(sp, 0);
            if (at !== null)
                timer(at, 'inbound', { inbound: sp.id });
        }
        for (const sp of spec.outbound ?? []) {
            S.outbound[sp.id] = { n: 0 };
            const at = nextTime(sp, 0);
            if (at !== null)
                timer(at, 'outbound', { outbound: sp.id });
        }
        settle();
        advance(0);
    }
    /**
     * A change of the running plant (editOpsSpec's edit): its spec, then its machines where a station's count or units
     * changed. Work under way keeps its time; a machine taken away leaves when it falls idle, so no entity is made or lost.
     */
    function setSpec(edit) {
        const { verb: _v, system: _s, by: _b, ...e } = edit;
        spec = editOpsSpec(spec, e, { resolved: true });
        api.spec = spec;
        index();
        programs = new Map(spec.stations.filter(st => st.plc).map(st => [st.id, stationPlc(st.plc)]));
        if (e.station !== undefined) {
            const st = stationSpec.get(e.station), want = machinesOf(st);
            for (const m of S.machines.filter(x => x.station === st.id && !x.gone))
                m.retiring = !want.includes(m.id);
            for (const id of want)
                if (!S.machines.some(x => x.id === id && !x.gone)) {
                    const m = { id, station: st.id, state: null, reason: null, wait: null, job: null, out: null, lastOp: null, opTime: 0, cycles: 0, done: 0, ttf: null, down: false, repairing: false, rem: 0, repairBy: null, repairTask: null, pm: null, estop: false, timer: null, since: S.tau, freeSince: S.tau, plc: null, plcWake: 0, stateSince: S.tau, retiring: false, signals: { permit: 1 } };
                    m.ttf = ttfOf(m);
                    S.machines.push(m);
                }
            if (e.set?.mtbf_s !== undefined || e.set?.mttr_s !== undefined)
                for (const m of S.machines.filter(x => x.station === st.id && !x.gone && !x.down)) {
                    if (m.job)
                        sync(m);
                    m.ttf = ttfOf(m);
                    if (m.job)
                        plan(m);
                }
        }
        emit({ ev: 'set', edit: e, by: edit.by ?? null });
        S.dirty = true;
        settle();
    }
    function estop({ station, machine, on, by = null }) {
        const ms = S.machines.filter(m => machine !== undefined ? m.id === machine : station === undefined || m.station === station);
        if (!ms.length)
            throw Error(`system ${spec.id}: ${machine ?? station} is no machine or station of it`);
        for (const m of ms) {
            if (m.estop === !!on)
                continue;
            if (on) {
                sync(m);
                m.timer = null;
                m.estop = true;
            }
            else {
                m.estop = false;
                plan(m);
            }
            emit({ ev: 'estop', station: m.station, machine: m.id, on: !!on, by });
        }
        S.dirty = true;
        settle();
    }
    const api = {
        spec, names,
        reset: build,
        step(_vars, dt) {
            S.steps++;
            api.dt = dt;
            advance(workAt(S.steps * dt * scale));
            closeBins();
        },
        /** Advances to working second `t` (a test's or a forecast's clock; the engine steps by `step`). */
        until(t) {
            // In the window's steps, so the live shares and the bottleneck are what a stepped engine reads.
            closeBins();
            while (S.tau < t) {
                advance(Math.min(t, S.nextBin));
                closeBins();
            }
        },
        write(vars, slots) {
            let o = 0;
            const live = liveNumbers(), wip = Object.keys(S.wip).length;
            for (const v of [S.tau, S.released, S.completed, S.scrapped, wip, S.shipped, S.energyTotal, live.rate, takt, live.rate > 0 ? 3600 / live.rate : 0, S.bottleneck, S.rule, live.oee])
                vars[slots[o++]] = v;
            for (const st of spec.stations) {
                const ms = S.machines.filter(m => m.station === st.id && !m.gone), tally = new Array(OPS_STATES.length).fill(0), sh = live.shares.get(st.id);
                for (const m of ms)
                    tally[OPS_STATES.indexOf(m.state)]++;
                for (const v of [tally.indexOf(Math.max(...tally)), tally[3], S.stationDone[st.id], ms.filter(m => !m.retiring).length, S.locs[st.in].q.length, S.scrap[st.id], S.energy[st.id], sh.utilization, sh.blocked, sh.starved, sh.down, live.stationOee.get(st.id)])
                    vars[slots[o++]] = v;
            }
            for (const l of spec.locations)
                vars[slots[o++]] = S.locs[l.id].q.length;
            for (const id of orderIds)
                vars[slots[o++]] = S.orders[id].done;
        },
        /** The live numbers as a record (the inspection surfaces read them): what a frame holds, by name. */
        readout() {
            const vars = new Float64Array(names.length);
            api.write(vars, names.map((_, i) => i));
            return Object.fromEntries(names.map((n, i) => [n, vars[i]]));
        },
        /** The events made since the last call, in order (the run's `operations-<system>` stream). */
        events() { const e = out; out = []; return e; },
        /** What the bridge and the signals read: where every entity is, each machine's state, the belts, open tasks. */
        view() {
            return {
                t: S.tau,
                entities: Object.values(S.ents).map(e => ({ id: e.id, item: e.item, loc: e.loc, order: e.order, op: e.op, stage: e.stage ?? null, from: e.from ?? null })),
                locations: Object.fromEntries(spec.locations.map(l => [l.id, [...S.locs[l.id].q]])),
                machines: S.machines.filter(m => !m.gone).map(m => ({ id: m.id, station: m.station, state: m.state, reason: m.reason, done: m.done, entity: m.job?.entity ?? m.out?.[0]?.entity ?? null, entities: m.job ? (m.job.entities ?? [m.job.entity]) : (m.out ?? []).map(o => o.entity), signals: { ...m.signals } })),
                belts: Object.fromEntries(spec.locations.filter(l => l.kind === 'conveyor').map(l => [l.id, S.locs[l.id].q.length > 0 && S.locs[l.id].stoppedSince === null])),
                tasks: Object.values(S.tasks.open).map(t => ({ ...t, entities: [...t.entities] }))
            };
        },
        /** A command of the run (`OPS_VERBS`): an e-stop, a move a unit made, a physical task done, an order, a signal. */
        command(cmd) {
            if (cmd.verb === 'ops_state')
                return api.save();
            if (cmd.verb === 'ops_estop')
                estop({ station: cmd.station, machine: cmd.machine, on: cmd.on, by: cmd.by ?? null });
            else if (cmd.verb === 'ops_signal') {
                const m = machineById(cmd.machine);
                if (!m)
                    throw Error(`system ${spec.id}: no machine ${cmd.machine}`);
                for (const [k, v] of Object.entries(cmd.set ?? {})) {
                    if (!['permit', 'estop', 'reset'].includes(k) || !(v === 0 || v === 1))
                        throw Error(`system ${spec.id}: a machine's inputs are permit, estop and reset, each 0 or 1`);
                    emit({ ev: 'signal', machine: m.id, station: m.station, input: k, value: v, by: cmd.by ?? null });
                    if (k === 'permit')
                        m.signals.permit = v;
                    if (k === 'estop' && v === 1)
                        estop({ machine: m.id, on: true, by: cmd.by ?? null });
                    if (k === 'reset' && v === 1)
                        estop({ machine: m.id, on: false, by: cmd.by ?? null });
                }
                S.dirty = true;
                settle();
            }
            else if (cmd.verb === 'ops_done') {
                finishTask(cmd.task, cmd.by ?? null);
                settle();
            }
            else if (cmd.verb === 'ops_move') {
                const e = S.ents[cmd.entity];
                if (!e)
                    throw Error(`system ${spec.id}: no entity ${cmd.entity}`);
                if (!locSpec.has(cmd.to))
                    throw Error(`system ${spec.id}: no location ${cmd.to}`);
                if (typeof e.loc === 'string' && e.loc.startsWith('@'))
                    throw Error(`system ${spec.id}: ${e.id} is in machine ${e.loc.slice(1)}; a machine gives it up when its op ends`);
                if (e.loc === cmd.to)
                    return {};
                const task = typeof e.loc === 'string' && e.loc.startsWith('~') ? S.tasks.open[e.loc.slice(1)] : null;
                if (task) {
                    // A physical member put an entity of its task down: where it was meant to go, or elsewhere.
                    S.locs[task.to].reserved -= task.per ?? 1;
                    put(e, cmd.to, { by: cmd.by ?? task.member, task: task.id });
                    if (task.unpack && cmd.to === task.to)
                        unpack(e, task.unpack);
                    if (!task.entities.some(x => S.ents[x]?.loc === `~${task.id}`))
                        finishTask(task.id, cmd.by ?? null);
                }
                else {
                    take(e);
                    // The world wins: what a unit carried there is there, over a capacity if it must be.
                    put(e, cmd.to, { by: cmd.by ?? null, ...(room(cmd.to) < 0 ? { over: true } : {}) });
                }
                settle();
            }
            else if (cmd.verb === 'ops_set')
                setSpec({ ...cmd });
            else if (cmd.verb === 'ops_events')
                return { events: [] };
            else if (cmd.verb === 'ops_order') {
                const o = cmd.order;
                validateOps({ ...spec, orders: [...(spec.orders ?? []), o] }, { resolved: true });
                spec.orders = [...(spec.orders ?? []), o];
                S.orders[o.id] = { spec: o, released: false, started: 0, done: 0, scrapped: 0, closed: false };
                timer(Math.max(S.tau, o.release_s ?? 0), 'release', { order: o.id });
                if ((o.release_s ?? 0) <= S.tau)
                    advance(S.tau);
            }
            else
                throw Error(`system ${spec.id}: unknown command ${cmd.verb} (${OPS_VERBS.join(', ')})`);
            return {};
        },
        save() { return structuredClone({ spec, S, dt: api.dt ?? null }); },
        load(state) {
            if (JSON.stringify(state.spec.stations.map(s => s.id)) !== JSON.stringify(spec.stations.map(s => s.id)))
                throw Error(`system ${spec.id}: this state is of another plant`);
            S = structuredClone(state.S);
            out = [];
            if (state.dt !== null)
                api.dt = state.dt;
        }
    };
    build();
    return api;
}

/** The item of an entity id (`<item>#<n>`). */
export const itemOfEntity = id => id.slice(0, id.lastIndexOf('#'));
const isPlace = loc => typeof loc === 'string' && !loc.startsWith('@') && !loc.startsWith('~');
/**
 * The plant at working second `t`, from its events alone (a run's `operations-<system>` stream): where each entity is
 * (a location, `@<machine>` while a machine holds it, `~<task>` while a member carries it), each machine's state and
 * reason, and how many entities each location holds. The timeline plays a past run back with it.
 */
export function opsReplay(events, t = Infinity) {
    const where = new Map(), machines = {};
    for (const e of events) {
        if (e.t > t)
            break;
        if (e.ev === 'arrive' || e.ev === 'move')
            where.set(e.entity, e.to);
        else if (e.ev === 'start' || e.ev === 'produce')
            where.set(e.entity, `@${e.machine ?? (e.ev === 'produce' ? machineOfProduce(events, e) : e.machine)}`);
        else if (e.ev === 'consume' || e.ev === 'scrap' || e.ev === 'ship')
            where.delete(e.entity);
        else if (e.ev === 'unpack') {
            where.delete(e.entity);
            for (const x of e.container ? [...e.made, e.container] : e.made)
                where.set(x, e.at);
        }
        else if (e.ev === 'state')
            machines[e.machine] = { state: e.state, reason: e.reason ?? null, since: e.t };
    }
    const counts = {};
    for (const loc of where.values())
        if (isPlace(loc))
            counts[loc] = (counts[loc] ?? 0) + 1;
    return { t, entities: Object.fromEntries(where), machines, counts };
}
function machineOfProduce(events, p) {
    for (let i = events.indexOf(p); i >= 0; i--)
        if (events[i].ev === 'start' && events[i].entity === p.entity)
            return events[i].machine;
    return null;
}
const pct = (xs, q) => { if (!xs.length)
    return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]; };
/**
 * The metrics a case study quotes (docs/factories.md § 5), from a run's events alone, over the working-clock window
 * [from, to] (default: 0 to the last event). Per machine: the seconds of each state and reason, utilization,
 * availability, performance, quality and OEE; per station and the plant, the same summed; throughput by item; WIP
 * (mean and at the end); lead time (mean, p50, p95) and queue time (per finished unit, and per location).
 */
export function opsMetrics(events, spec, { from = 0, to } = {}) {
    to = to ?? (events.length ? events[events.length - 1].t : 0);
    const span = Math.max(0, to - from), hours = span / 3600;
    const opOf = new Map(spec.routings.flatMap(r => r.ops.map(o => [`${r.item}/${o.id}`, o])));
    const clip = (a, b) => Math.max(0, Math.min(b, to) - Math.max(a, from));
    const mids = spec.stations.flatMap(s => machinesOf(s).map(id => [id, s.id]));
    const M = Object.fromEntries(mids.map(([id, station]) => [id, { id, station, cur: null, since: 0, seconds: {}, processed: 0, ideal: 0, idealGood: 0, failed: 0 }]));
    const lastFinish = new Map();
    const born = new Map(), lead = [], queueOf = new Map(), queueAt = {}, enter = new Map();
    let wip = 0, wipArea = 0, wipT = from, wipAtFrom = null, thr = {};
    const stepWip = t => { if (t > from) {
        const a = Math.max(wipT, from), b = Math.min(t, to);
        if (b > a)
            wipArea += wip * (b - a);
    } wipT = Math.max(wipT, t); };
    const leave = (id, t) => { const en = enter.get(id); if (en) {
        const d = clip(en.t, t);
        queueOf.set(id, (queueOf.get(id) ?? 0) + d);
        queueAt[en.loc] = (queueAt[en.loc] ?? 0) + d;
        enter.delete(id);
    } };
    const close = (m, t) => { if (m.cur) {
        const k = `${m.cur.state}/${m.cur.reason ?? ''}`;
        m.seconds[k] = (m.seconds[k] ?? 0) + clip(m.since, t);
    } };
    for (const e of events) {
        if (e.t > to)
            break;
        if (e.t >= from && wipAtFrom === null)
            wipAtFrom = wip;
        if (e.ev === 'state' && M[e.machine]) {
            const m = M[e.machine];
            close(m, e.t);
            m.cur = { state: e.state, reason: e.reason ?? null };
            m.since = e.t;
        }
        else if (e.ev === 'finish' && M[e.machine]) {
            const o = opOf.get(`${itemOfEntity(e.entity)}/${e.op}`), m = M[e.machine];
            const ideal = (o.ideal_s ?? o.cycle_s) / (o.batch ?? 1);
            lastFinish.set(e.entity, { m, ideal, counted: e.t >= from });
            if (e.t >= from) {
                m.processed++;
                m.ideal += ideal;
                m.idealGood += ideal;
            }
        }
        else if (e.ev === 'inspect' && !e.pass) {
            const f = lastFinish.get(e.entity);
            if (f?.counted) {
                f.m.failed++;
                f.m.idealGood -= f.ideal;
            }
        }
        else if (e.ev === 'produce') {
            stepWip(e.t);
            wip++;
            born.set(e.entity, e.t);
        }
        else if (e.ev === 'complete' || e.ev === 'scrap') {
            stepWip(e.t);
            if (born.has(e.entity)) {
                wip--;
                if (e.ev === 'complete') {
                    if (e.t >= from) {
                        lead.push(e.t - born.get(e.entity));
                        const it = itemOfEntity(e.entity);
                        thr[it] = (thr[it] ?? 0) + 1;
                    }
                    leave(e.entity, e.t);
                }
                born.delete(e.entity);
            }
            if (e.ev === 'scrap')
                leave(e.entity, e.t);
        }
        if (born.has(e.entity) || e.ev === 'complete') {
            if (e.ev === 'move') {
                leave(e.entity, e.t);
                if (isPlace(e.to))
                    enter.set(e.entity, { t: e.t, loc: e.to });
            }
            else if (e.ev === 'start')
                leave(e.entity, e.t);
        }
    }
    stepWip(to);
    for (const m of Object.values(M))
        close(m, to);
    const sum = (m, state, reasons) => Object.entries(m.seconds).filter(([k]) => k.startsWith(`${state}/`) && (!reasons || reasons.includes(k.slice(state.length + 1)))).reduce((a, [, v]) => a + v, 0);
    const figures = x => {
        const planned = span * x.n - x.pm, a = planned > 0 ? x.run / planned : 0, p = x.run > 0 ? x.ideal / x.run : 0, q = x.ideal > 0 ? x.idealGood / x.ideal : 0;
        return { utilization: span * x.n > 0 ? x.active / (span * x.n) : 0, availability: a, performance: p, quality: q, oee: planned > 0 ? x.idealGood / planned : 0, planned_s: planned, run_s: x.run, processed: x.processed, failed: x.failed };
    };
    const machines = {}, stations = {}, plant = { n: 0, pm: 0, run: 0, active: 0, ideal: 0, idealGood: 0, processed: 0, failed: 0 };
    for (const m of Object.values(M)) {
        const x = { n: 1, pm: sum(m, 'maintenance', ['pm', 'pm-wait']), run: sum(m, 'active', ['cycle']), active: sum(m, 'active'), ideal: m.ideal, idealGood: m.idealGood, processed: m.processed, failed: m.failed };
        machines[m.id] = { station: m.station, seconds: Object.fromEntries(OPS_STATES.map(s => [s, sum(m, s)])), reasons: { ...m.seconds }, ...figures(x) };
        const s = stations[m.station] ?? (stations[m.station] = { n: 0, pm: 0, run: 0, active: 0, ideal: 0, idealGood: 0, processed: 0, failed: 0 });
        for (const k of Object.keys(plant)) {
            s[k] += x[k];
            plant[k] += x[k];
        }
    }
    const lt = lead, qt = [...queueOf.values()];
    return {
        from, to, span_s: span,
        throughput_per_h: Object.fromEntries(Object.entries(thr).map(([k, v]) => [k, hours > 0 ? v / hours : 0])), completed: thr,
        machines, stations: Object.fromEntries(Object.entries(stations).map(([k, x]) => [k, figures(x)])), plant: figures(plant),
        wip: { mean: span > 0 ? wipArea / span : wip, end: wip, start: wipAtFrom ?? wip },
        lead_time_s: { n: lt.length, mean: lt.length ? lt.reduce((a, b) => a + b, 0) / lt.length : 0, p50: pct(lt, 0.5), p95: pct(lt, 0.95) },
        queue_time_s: { mean: qt.length ? qt.reduce((a, b) => a + b, 0) / qt.length : 0, by_location: queueAt }
    };
}

/** The run's stream of a plant's events (docs/formats.md § factories, the events). */
export const opsChannel = system => ({ id: `operations-${system}`, dir: 'out', medium: 'records', format: 'operations-events' });
/**
 * An event as a record of its stream: the stream gives `t` (the run's clock) and `seq`, so the plant's working second
 * is `at_s` and its order `n`. `opsEventsOf` reads the records back into events for `opsMetrics` and `opsReplay`.
 */
// An assign's or a done's `kind` (op, move, repair …) is `task_kind` in its record: a record's own `kind` is `event`.
export function opsRecord({ t, seq, kind, ...e }) { return { src: 'sim', kind: 'event', at_s: t, n: seq, ...e, ...(kind !== undefined ? { task_kind: kind } : {}) }; }
export function opsEventsOf(records) {
    return records.filter(r => r.kind === 'event' && r.at_s !== undefined && r.ev).map(({ t: _t, seq: _s, hlc: _h, salt: _x, src: _src, kind: _k, at_s, n, task_kind, ...e }) => ({ t: at_s, seq: n, ...e, ...(task_kind !== undefined ? { kind: task_kind } : {}) })).sort((a, b) => a.seq - b.seq);
}

/**
 * A machine's PLC-style I/O image from the plant's view (docs/factories.md § 3): its inputs (`permit`) and outputs
 * (`state` as its OPS_STATES index, one 0/1 per state, `good` the ops it finished), as a channel's fields read them.
 */
export function opsSignals(view, machine) {
    const m = view.machines.find(x => x.id === machine);
    if (!m)
        throw Error(`no machine ${machine}`);
    const on = s => m.state === s ? 1 : 0;
    return { permit: m.signals.permit, state: OPS_STATES.indexOf(m.state), ready: on('ready'), running: on('active'), blocked: on('blocked'), starved: on('starved'), faulted: on('faulted'), maintenance: on('maintenance'), estopped: on('e-stopped'), good: m.done };
}
/**
 * An item's routing read from its process flow (`<name>.flow.tsx`, docs/formats.md § a process flow; the document
 * `flows.js` checks): each work step in its order is an op at the station that `stations` names for its tool, its
 * `minutes` the cycle and its `setupMinutes` the setup; a step that visits more tools is one op per visit, in order.
 * `consumes` and `inspect` give an op's BOM lines and its inspection by step id (a flow states neither). A step whose
 * tool no station does, or that takes no time, is refused by name: the routing never guesses a station or a cycle.
 */
export function routingFromFlow(flow, { item, to, stations, consumes = {}, inspect = {} }) {
    const steps = (flow?.steps ?? []).map((s, i) => [s, i]).filter(([s]) => (s.kind ?? 'work') === 'work')
        .sort(([a, i], [b, j]) => (a.order ?? Infinity) - (b.order ?? Infinity) || i - j).map(([s]) => s);
    if (!steps.length)
        throw Error(`flow ${flow?.name ?? ''}: no work step to route`);
    const ops = [];
    for (const s of steps) {
        const legs = [{ tool: s.tool, minutes: s.minutes, setupMinutes: s.setupMinutes }, ...(s.visits ?? [])];
        legs.forEach((leg, k) => {
            const id = k === 0 ? s.id : `${s.id}-${k + 1}`, station = stations[leg.tool];
            if (!station)
                throw Error(`step ${s.id}: no station does its tool ${JSON.stringify(leg.tool)} (stations names each tool's station)`);
            if (!(leg.minutes > 0))
                throw Error(`step ${s.id}: it states no minutes at ${leg.tool}, so its cycle is unknown`);
            ops.push({ id, station, cycle_s: leg.minutes * 60, ...(leg.setupMinutes > 0 ? { setup_s: leg.setupMinutes * 60 } : {}),
                ...(k === 0 && consumes[s.id] ? { consumes: consumes[s.id] } : {}), ...(k === legs.length - 1 && inspect[s.id] ? { inspect: inspect[s.id] } : {}) });
        });
    }
    return { item, to, ops };
}

/** An item id from a part's number or line id (ids are letters, digits, '.', '_' and '-'). */
const itemIdOf = l => String(l.partNumber ?? l.id).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64) || 'part';
/**
 * The items and routing of a product read from its BOM (docs/formats.md § logistics: the lines `logisticsLines` and the
 * `threed_bom` tool give, and the document's `<assemble>` steps). Each part number is an item (its lines merged); the
 * product is an item whose `bom` is them. Each assembly step in order is an op at the station `stations` names for its
 * id, else its fixture, else its `by`, its `minutes` the cycle, consuming the parts it names; the first step also
 * consumes every part no step names, so the whole BOM is used. A made part whose `make` states a device a station runs
 * and its `cycleMinutes` gets a routing of its own, from its stock material (`make.stock`). With no steps the product
 * is one op at `stations.assemble`. A step whose station is not named, or with no minutes, is refused by name.
 */
export function opsFromBom({ product, lines, steps = [], stations = {}, to }) {
    if (!product || typeof product !== 'string' || !ID.test(product))
        throw Error(`opsFromBom: product is the product's item id, not ${JSON.stringify(product)}`);
    const parts = new Map(), lineItem = new Map();
    for (const l of lines ?? []) {
        if (l.sub || l.kind === 'rod' && !l.partNumber)
            continue;
        const id = itemIdOf(l);
        lineItem.set(l.id, id);
        const it = parts.get(id) ?? { id, label: l.name, qty: 0, made: l.made === true, make: l.data?.make };
        it.qty += l.qty ?? 1;
        parts.set(id, it);
    }
    if (!parts.size)
        throw Error(`opsFromBom: ${product} has no part to make it of`);
    const whole = n => Math.max(1, Math.round(n));
    const items = [...parts.values()].map(p => ({ id: p.id, ...(p.label ? { label: p.label } : {}) })), routings = [], raw = new Map();
    items.push({ id: product, bom: [...parts.values()].map(p => ({ item: p.id, qty: whole(p.qty) })) });
    const stationOf = (key, what) => {
        const st = stations[key];
        if (!st)
            throw Error(`${what}: no station does ${JSON.stringify(key)} (stations names each one's station)`);
        return st;
    };
    // A step names a part by its line id, its name or its part number; the part goes in at the first step that names it.
    const byName = new Map();
    for (const l of lines ?? [])
        if (lineItem.has(l.id))
            for (const k of [l.id, l.name, l.partNumber])
                if (k && !byName.has(k))
                    byName.set(k, lineItem.get(l.id));
    const named = new Set(), ops = [];
    const work = (steps ?? []).map((st, k) => [st, k]).filter(([st]) => st.minutes !== 0).sort(([a, i], [b, j]) => (a.order ?? Infinity) - (b.order ?? Infinity) || i - j);
    for (const [step, k] of work) {
        if (!(step.minutes > 0))
            throw Error(`assembly step ${step.id ?? k + 1}: it states no minutes, so its cycle is unknown`);
        const consumes = new Map();
        for (const ref of step.parts ?? []) {
            const id = byName.get(ref) ?? (parts.has(ref) ? ref : null);
            if (!id)
                throw Error(`assembly step ${step.id ?? k + 1}: it names ${ref}, which is no part of the BOM`);
            if (named.has(id))
                continue;
            named.add(id);
            consumes.set(id, whole(parts.get(id).qty));
        }
        ops.push({ id: String(step.id ?? `step-${k + 1}`).replace(/[^A-Za-z0-9._-]+/g, '-'), station: stationOf([step.id, step.fixture, step.by].find(x => x && stations[x]) ?? step.by ?? step.id, `assembly step ${step.id ?? k + 1}`), cycle_s: step.minutes * 60, consumes });
    }
    if (!ops.length)
        ops.push({ id: 'assemble', station: stationOf('assemble', product), cycle_s: 60, consumes: new Map() });
    // Every part no step names goes in at the first step: the BOM is used whole.
    for (const p of parts.values())
        if (!named.has(p.id))
            ops[0].consumes.set(p.id, whole(p.qty));
    routings.push({ item: product, to, ops: ops.map(o => ({ id: o.id, station: o.station, cycle_s: o.cycle_s, ...(o.consumes.size ? { consumes: [...o.consumes].map(([item, qty]) => ({ item, qty })) } : {}) })) });
    for (const p of parts.values()) {
        const device = p.make?.device;
        if (!p.made || !device || !stations[device] || !(p.make.cycleMinutes > 0))
            continue;
        const stock = p.make.stock?.name ? `${itemIdOf({ id: p.make.stock.partNumber ?? p.make.stock.name })}` : `${p.id}-stock`;
        if (!raw.has(stock))
            raw.set(stock, { id: stock, ...(p.make.stock?.name ? { label: p.make.stock.name } : {}) });
        routings.push({ item: p.id, to, ops: [{ id: 'make', station: stations[device], cycle_s: p.make.cycleMinutes * 60, ...(p.make.setupMinutes > 0 ? { setup_s: p.make.setupMinutes * 60 } : {}), consumes: [{ item: stock, qty: 1 }] }] });
    }
    return { items: [...items, ...raw.values()], routings };
}
