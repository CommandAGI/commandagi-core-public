/**
 * A placed file's scene, come with it (`<externalPart … scene />`; docs/formats.md § simulations, "A placed file's
 * scene"; docs/fpv-walker.md § decisions 4). A 3D document that places another with `scene` steps the placed file's
 * scene beside its own: its bodies, constraints, contacts, forces, robots, policies, agents, holds, faces, batteries,
 * docks, cameras and its `operations` systems, the `<unit>`s its scene drives (placed as robots where its file puts
 * them), the dynamics bindings of its features, and, when the placing file declares none, its `environment`.
 *
 * Every id of the placed scene is put under the placement's id, and every reference inside it is rewritten with it:
 *   - a scene id is `<placement>-<id>` (`place-ana`): a scene id is lower-case letters, digits and `-` (sim.js ID), and
 *     the compile already names the placed file's bodies so (`place/floor` is the scene's `place-floor`);
 *   - a `<unit>` key is `<placement>/<key>` (`place/epa/smt/printer`), as the 3D view keys a placed file's units
 *     (designUnits.ts);
 *   - a body of the placed file's features is `<placement>/<its body id>`, and a body its scene declares in a feature's
 *     place states that feature's bodies here too (`stated`).
 * Positions and headings are carried through the placement (a turn about z and a move; a placement that tilts or scales
 * is refused with `scene`). A file a placed scene names (a robot's definition, a locomotion policy's network) is named
 * from the placing file's folder, so every reader keys it by one ref (docs/formats.md § a person in the scene, "One key
 * for a definition").
 *
 * The fields are classified once, in FIELDS below, from the validators that read them (sim.js validateSim,
 * sim-policies.js, sim-floor.js, sim-ops.js …). A field the table does not name is refused by name: a reference that
 * the table missed would otherwise point at nothing, silently. A unit reference that names nothing after the prefixing
 * is refused by name; a body reference is checked by validateSim on the compiled scene (the bodies of the placed file's
 * features exist only once it is compiled). The placed file is read where it is and never written.
 *
 * Pure: the placed documents come from `read`, which the caller's loader fills (the page's placed parts, the host's
 * files, step-design.ts).
 */
import { isAddress, resolveRef, refFrom } from './addresses.js';
import { deviceKey, splitDeviceKey } from './factory.js';
import { withUnitRobots } from './sim.js';

const MM = 0.001;
const finite = Number.isFinite;

// ---- the field table -----------------------------------------------------------------------------------------------
// Each leaf says what a field is: an `id` (put under the placement), a reference to a `body`, a `unit` (a robot of the
// scene), a unit `key` (a `<unit>` of the file, by its 3D key), a `file` ref, a `device` key, a point (`p3`, `p2`, `pxy`:
// 2 or 3 numbers), a `heading` (radians about z), a `quat` (a turn), a `dir3` (a direction), an `expr` (the expression
// language), a `zone` ({ center, size }: an axis-aligned box), or a `value` (moved as it is: a number, a label, a
// setting, a joint name, something in a body's own frame). `local` is an id of the system or policy it is in (a
// floor's nodes, a plant's stations), named only inside it: it is not put under the placement.
const list = item => ({ list: item });
const obj = fields => ({ obj: fields });
const byType = types => ({ byType: types });
const byKind = kinds => ({ byKind: kinds });

/** A goal of a routine (a person's, a G1's, a vehicle's: sim-humanoid.js GOAL_FIELDS, sim-vehicles.js, sim-locomotion.js). */
const GOAL = obj({
    do: 'value', route: list('p2'), speed: 'value', to: byType({ array: 'pxy', string: 'unit' }), heading: 'heading', seat: 'p3', facing: 'heading',
    activity: 'value', seconds: 'value', at: 'p3', with: 'unit', hand: 'value', body: 'body', hands: 'value', level: 'value',
    handle: 'value', standing: 'value', wait: 'value', reverse: 'value', height: 'value', load: 'value', out: 'value',
    mode: 'value', plan: 'value', task: 'value', forward: 'value', side: 'value', pitch: 'value', crouch: 'value',
});
/** A task or a job of a factory floor (sim-floor.js FLOOR_TASKS): places and tasks are the floor's own ids. */
const TASK = obj({
    id: 'local', kind: 'value', start: 'value', every_s: 'value', label: 'value', priority: 'value', after: list('local'),
    pallet: 'body', cart: 'body', tote: 'body', body: 'body', part: 'body', load: 'body', train: 'body', trailer: 'body',
    from: 'local', to: byType({ string: 'local', array: 'p2' }), source: 'local', dest: 'local', at: 'local', seconds: 'value',
    route: list(byType({ string: 'local', array: 'p2' })), unit: 'unit', jack: 'unit', pin: 'value', axle: 'value', legs: 'value',
    away: list('p2'), program: 'value',
});
const POLICY_COMMON = { id: 'id', kind: 'value', hz: 'value', lookahead: 'value' };
const POLICIES = byKind({
    humanoid: obj({ ...POLICY_COMMON, unit: 'unit', routine: list(GOAL), repeat: 'value' }),
    locomotion: obj({ ...POLICY_COMMON, unit: 'unit', model: 'file', observation: 'value', sensing: 'value', mode: 'value', routine: list(GOAL), repeat: 'value',
        map: obj({ walkable: list('body'), keepout: list(obj({ id: 'value', polygon: list('p2') })) }), speed: 'value', balance_mode: 'value' }),
    // A vehicle's drive, lift, reach, hitch, pedal, handle and seat are in its chassis's frame, by its joints' names.
    vehicle: obj({ ...POLICY_COMMON, unit: 'unit', class: 'value', drive: 'value', lift: 'value', reach: 'value', hitch: 'value', pedal: 'value', handle: 'value',
        capacity_kg: 'value', driver: 'unit', seat: 'value', chassis: 'body' }),
    'pick-place': obj({ ...POLICY_COMMON, robot: 'unit', repeat: 'value', then: 'value', centered: 'value', align: 'value', park: 'value',
        moves: list(obj({ body: 'body', to: 'p3', yaw: 'heading', lower: 'value', not_before: 'value', when: 'expr', after: 'value', then: 'value' })) }),
    conveyor: obj({ ...POLICY_COMMON, robot: 'unit', joint: 'value', speed: 'value', stop_when: 'expr', run_when: 'expr' }),
    floor: obj({
        ...POLICY_COMMON, clock: 'value', shifts: 'value', safety: 'value', traffic: 'value',
        network: obj({ nodes: list(obj({ id: 'local', at: 'p2', kind: 'value', priority: 'value', label: 'value' })), lanes: list(obj({ a: 'local', b: 'local', for: 'value', oneway: 'value', speed: 'value', width: 'value' })) }),
        zones: list(obj({ id: 'local', kind: 'value', area: list('p2'), speed: 'value', classes: 'value', ppe: 'value', label: 'value' })),
        places: list(obj({ id: 'local', kind: 'value', node: 'local', at: 'pxy', facing: 'heading', label: 'value', location: 'local', stand: 'p2', reach: 'value', present: 'value' })),
        workers: list(obj({ unit: 'unit', role: 'value', shift: 'local', breaks: 'value', ppe: 'value', home: 'local', vehicle: 'unit', label: 'value' })),
        vehicles: list(obj({ unit: 'unit', class: 'value', home: 'local', battery: 'value', footprint: 'value', forks: 'value', deck: 'value', label: 'value' })),
        tasks: list(TASK), jobs: list(TASK),
        trucks: list(obj({ id: 'local', pallets: list('body'), from: list('local'), to: list('local'), arrive: 'value', after: list('local'), label: 'value' })),
    }),
});
/** An operations system (sim-ops.js): its items, locations, stations … are its own ids; its bodies are units of the file. */
const BODY_POOL = obj({ units: list('unit'), size: 'value', shape: 'value', mass: 'value', color: 'value', density: 'value', friction: 'value', grade: 'value' });
const SYSTEMS = byKind({
    operations: obj({
        id: 'id', kind: 'value', seed: 'value', time_scale: 'value', window_s: 'value', shifts: 'value', record: 'value',
        items: list(obj({ id: 'local', label: 'value', bom: 'value', body: BODY_POOL, ideal_cycle_s: 'value' })),
        locations: list(obj({ id: 'local', label: 'value', kind: 'value', capacity: 'value', stock: 'value', zone: 'zone', slots: obj({ pitch: 'value', yaw: 'heading' }), transit_s: 'value', to: 'local', drive: 'value' })),
        resources: list(obj({ id: 'local', label: 'value', kind: 'value', skills: 'value', members: list('unit'), count: 'value', physical: 'value' })),
        stations: list(obj({ id: 'local', label: 'value', units: list('key'), machines: 'value', in: 'local', out: 'local', mtbf_s: 'value', mttr_s: 'value', repair: 'local', maintenance: 'value', tool: 'value', plc: 'value', zone: 'zone' })),
        routings: list(obj({ item: 'local', to: 'local', ops: list(obj({ id: 'local', station: 'local', cycle_s: 'value', cycle_cv: 'value', ideal_s: 'value', setup_s: 'value', consumes: 'value', needs: 'value', load_s: 'value', inspect: 'value', rework: 'value', then: 'local', body: BODY_POOL, energy_j: 'value', cell: 'value', batch: 'value', batch_min: 'value', batch_wait_s: 'value' })) })),
        orders: 'value', inbound: 'value', outbound: 'value', moves: 'value',
    }),
});
/** Each list of a scene a placement carries, by its field (sim.js TOP); the rest are its settings (SETTINGS) or refused. */
export const FIELDS = Object.freeze({
    bodies: list(obj({
        id: 'id', shape: 'value', type: 'value', at: 'p3', rot: 'quat', vel: 'dir3', angvel: 'dir3', mass: 'value', density: 'value', friction: 'value',
        restitution: 'value', linear_damping: 'value', angular_damping: 'value', color: 'value', ccd: 'value', motion: 'motion', unit: 'unit', nodes: 'value',
        inertia: 'value', sensor: 'value', stock: 'value', grade: 'value', assist: 'value', robot: 'unit',
    })),
    constraints: list(obj({ id: 'id', type: 'value', a: 'body', b: 'body', anchor_a: 'value', anchor_b: 'value', axis: 'value', limits: 'value', travel: 'value', pitch: 'value', efficiency: 'value', motor: 'value', spring: 'value', engage: 'value', dofs: 'value' })),
    contacts: list(obj({ id: 'id', a: byType({ string: 'body', array: list('body') }), b: byType({ string: 'body', array: list('body') }), collide: 'value', friction: 'value', restitution: 'value', report: 'value' })),
    forces: list(obj({ kind: 'value', bodies: list('body'), body: 'body', k: 'value', force: 'dir3', at: 'p3', strength: 'value', expr: 'expr' })),
    robots: list(obj({ id: 'id', device: 'device', at: 'p3', yaw: 'heading', tilt: 'value', joints: 'value', load: 'value', look: 'value', soc: 'value', ghost: 'value', seat: obj({ by: 'body', at: 'value', in: 'body', standing: 'value' }) })),
    policies: list(POLICIES),
    systems: list(SYSTEMS),
    agents: list(obj({ id: 'id', units: list('agentUnit'), model: 'value', instructions: 'value', label: 'value' })),
    holds: list(obj({ by: 'body', body: 'body', kind: 'value', ride: 'value', standing: 'value', within: 'value', seconds: 'value', stiffness: 'value', damping: 'value' })),
    faces: list(obj({ unit: 'unit', names: 'value' })),
    batteries: list(obj({ id: 'id', unit: 'unit', capacity_wh: 'value', v_full: 'value', v_empty: 'value', r_ohm: 'value', idle_w: 'value', efficiency: 'value', copper_w_per_nm2: 'value', charge_w: 'value', soc: 'value' })),
    docks: list(obj({ id: 'id', at: 'p2', radius_m: 'value', power_w: 'value' })),
    cameras: list(obj({ id: 'id', at: 'p3', look_at: 'p3', up: 'dir3', fov_deg: 'value', width: 'value', height: 'value', hz: 'value' })),
});
/** The settings of a scene: the placing scene's stand; else the placed scene's come with it. */
export const SETTINGS = Object.freeze(['hz', 'record_hz', 'record_dtype', 'iterations', 'length_unit', 'contact_hz', 'balance', 'gravity', 'seed', 'air']);
/** What a placed scene cannot bring yet, and why (docs/next/fpv-walker.md). */
const NOT_CARRIED = {
    grids: 'a grid is a field in the scene\'s own plane',
    particles: 'its sources and sets are in the scene\'s own frame',
    optics: 'a bench is in the scene\'s own plane',
    entities: 'an economic model is not placed',
    relations: 'an economic model is not placed',
    aircraft: 'an aircraft flies in its own scene\'s air',
    interlocks: 'its interlocks name robots of its own world',
    parameters: 'a parameter is named in its own file\'s numbers',
};

// ---- the transform -------------------------------------------------------------------------------------------------
/** A placement as the transform a scene is carried through: a turn about z (rad) and a move (m). Throws for a tilt or a scale. */
export function placementTransform(placement, where) {
    const p = placement ?? {}, q = p.quaternion ?? [0, 0, 0, 1], pos = p.position ?? [0, 0, 0];
    const scale = (p.scale ?? 1) * Math.max(...(p.scaleXYZ ?? [1, 1, 1])), anyScale = [p.scale ?? 1, ...(p.scaleXYZ ?? [1, 1, 1])].some(s => Math.abs(s - 1) > 1e-9);
    if (anyScale || !finite(scale))
        throw Error(`${where}: a placed file's scene comes with it only at its own size (scale 1): its people and machines are made at theirs`);
    const n = Math.hypot(...q);
    if (Math.hypot(q[0], q[1]) > 1e-6 * (n || 1))
        throw Error(`${where}: a placed file's scene comes with it only turned about z (its floor level): this placement tilts it`);
    return { yaw: 2 * Math.atan2(q[2], q[3]), t: pos.map(x => x * MM) };
}
const IDENTITY = { yaw: 0, t: [0, 0, 0] };
const isIdentity = T => T.yaw === 0 && T.t.every(x => x === 0);
const turn = (T, x, y) => { const c = Math.cos(T.yaw), s = Math.sin(T.yaw); return [c * x - s * y, s * x + c * y]; };
const r6 = x => Math.round(x * 1e6) / 1e6;
function point(T, v) {
    if (isIdentity(T))
        return v;
    const [x, y] = turn(T, v[0], v[1]);
    return v.length === 3 ? [r6(x + T.t[0]), r6(y + T.t[1]), r6(v[2] + T.t[2])] : [r6(x + T.t[0]), r6(y + T.t[1])];
}
function quatTurn(T, q) {
    if (!T.yaw)
        return q;
    const h = T.yaw / 2, z = Math.sin(h), w = Math.cos(h), [x1, y1, z1, w1] = q;
    // [0, 0, z, w] ⊗ q
    return [w * x1 - z * y1, w * y1 + z * x1, w * z1 + z * w1, w * w1 - z * z1].map(r6);
}

// ---- carrying one placed scene -------------------------------------------------------------------------------------
const NAME_TOKEN = /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g;
const EXPR_WORDS = new Set(['t', 'pi', 'sin', 'cos', 'tan', 'exp', 'log', 'sqrt', 'abs', 'min', 'max', 'pow', 'floor', 'ceil', 'sign', 'tanh', 'clamp', 'step', 'if', 'hill', 'atan2', 'mod', 'pulse']);

/**
 * One placed scene carried into the placing file's: every id under `id`, every reference rewritten, every position
 * through `T`, every file ref named again by `rebase` (from the placed file's folder to the open design's).
 * `scene`: the placed file's scene, its driven units already placed as robots. → the carried scene (no settings).
 */
export function carryScene(scene, { id, T = IDENTITY, rebase = ref => ref, where = `placement ${id}` }) {
    const ids = new Set();
    for (const [k, v] of Object.entries(scene ?? {}))
        if (Array.isArray(v) && FIELDS[k])
            for (const x of v)
                if (x && typeof x === 'object' && typeof x.id === 'string')
                    ids.add(x.id);
    const under = x => `${id}-${x}`;
    const exprNames = (e, path) => {
        if (typeof e !== 'string')
            return;
        for (const m of e.matchAll(NAME_TOKEN)) {
            const head = m[0].split('.')[0];
            if (!EXPR_WORDS.has(head) && ids.has(head))
                throw Error(`${where}: ${path} names ${head} in an expression; carried, it is ${under(head)}, which the expression language cannot name (a scene id there has no "-")`);
        }
    };
    const leaf = (kind, v, path) => {
        switch (kind) {
            case 'value': case 'local': return v;
            case 'id': case 'body': case 'unit':
                if (typeof v !== 'string')
                    throw Error(`${where}: ${path} names a ${kind === 'id' ? 'thing' : kind} by its id`);
                return under(v);
            case 'agentUnit': {
                if (typeof v !== 'string')
                    throw Error(`${where}: ${path} names a unit`);
                const [u, ...rest] = v.split('.');
                return [under(u), ...rest].join('.');
            }
            case 'key':
                if (typeof v !== 'string')
                    throw Error(`${where}: ${path} names a unit of the file by its key`);
                return `${id}/${v}`;
            case 'file': return typeof v === 'string' && v ? rebase(v) : v;
            case 'device': {
                const { ref, inputs } = splitDeviceKey(v);
                return deviceKey(rebase(ref), inputs ?? undefined);
            }
            case 'p3': case 'p2': case 'pxy':
                if (!Array.isArray(v) || !(v.length === 2 || v.length === 3) || !v.every(finite) || (kind === 'p3' && v.length !== 3) || (kind === 'p2' && v.length !== 2))
                    throw Error(`${where}: ${path} is a point ${kind === 'p2' ? '[x, y]' : kind === 'p3' ? '[x, y, z]' : '[x, y] or [x, y, z]'} in metres`);
                return point(T, v);
            case 'heading':
                if (!finite(v))
                    throw Error(`${where}: ${path} is radians`);
                return T.yaw ? r6(v + T.yaw) : v;
            case 'quat':
                if (!Array.isArray(v) || v.length !== 4 || !v.every(finite))
                    throw Error(`${where}: ${path} is a quaternion [x, y, z, w]`);
                return quatTurn(T, v);
            case 'dir3':
                if (!Array.isArray(v) || v.length !== 3)
                    throw Error(`${where}: ${path} is [x, y, z]`);
                if (!T.yaw || !v.every(finite))
                    return v;
                return [...turn(T, v[0], v[1]).map(r6), v[2]];
            case 'expr': exprNames(v, path); return v;
            case 'motion': {
                if (!Array.isArray(v) || v.length !== 3)
                    throw Error(`${where}: ${path} is [x, y, z] expressions of t`);
                v.forEach((e, i) => exprNames(e, `${path}[${i}]`));
                if (isIdentity(T))
                    return v;
                const c = r6(Math.cos(T.yaw)), s = r6(Math.sin(T.yaw)), [ex, ey, ez] = v.map(e => `(${e})`);
                return [`${T.t[0]} + ${c} * ${ex} - ${s} * ${ey}`, `${T.t[1]} + ${s} * ${ex} + ${c} * ${ey}`, `${T.t[2]} + ${ez}`];
            }
            case 'zone': {
                if (!v || typeof v !== 'object' || !Array.isArray(v.center) || !Array.isArray(v.size) || Object.keys(v).some(k => k !== 'center' && k !== 'size'))
                    throw Error(`${where}: ${path} is { center, size }`);
                const quarter = T.yaw / (Math.PI / 2), k = Math.round(quarter);
                if (Math.abs(quarter - k) > 1e-6)
                    throw Error(`${where}: ${path} is a box along the axes; a placement turned by other than a quarter turn cannot carry it`);
                return { center: point(T, v.center), size: k % 2 ? [v.size[1], v.size[0], v.size[2]] : v.size };
            }
            default: throw Error(`${where}: ${path}: no rule for ${kind}`);
        }
    };
    const walk = (schema, v, path) => {
        if (v === undefined)
            return v;
        if (typeof schema === 'string')
            return leaf(schema, v, path);
        if (schema.byType) {
            const t = Array.isArray(v) ? 'array' : typeof v, s = schema.byType[t];
            if (!s)
                throw Error(`${where}: ${path} is ${Object.keys(schema.byType).join(' or ')}`);
            return walk(s, v, path);
        }
        if (schema.list) {
            if (!Array.isArray(v))
                throw Error(`${where}: ${path} is a list`);
            return v.map((x, i) => walk(schema.list, x, `${path}[${i}]`));
        }
        if (schema.byKind) {
            const s = schema.byKind[v?.kind];
            if (!s)
                throw Error(`${where}: ${path} (${v?.id ?? '?'}) is a ${v?.kind}, which a placement does not carry yet: its fields are not known here as references or places (it carries ${Object.keys(schema.byKind).join(', ')})`);
            return walk(s, v, path);
        }
        if (schema.obj) {
            if (!v || typeof v !== 'object' || Array.isArray(v))
                throw Error(`${where}: ${path} is an object`);
            const out = {};
            for (const [k, x] of Object.entries(v)) {
                if (!(k in schema.obj))
                    throw Error(`${where}: ${path}.${k} is a field a placement does not know: it would not be carried through (a reference to rewrite, a place to move?)`);
                out[k] = walk(schema.obj[k], x, `${path}.${k}`);
            }
            return out;
        }
        throw Error(`${where}: ${path}: no rule`);
    };
    const out = {};
    for (const [k, v] of Object.entries(scene ?? {})) {
        if (SETTINGS.includes(k) || k === 'name' || k === 'description')
            continue;
        if (NOT_CARRIED[k] !== undefined)
            throw Error(`${where}: the placed scene's ${k} cannot come with it: ${NOT_CARRIED[k]}`);
        if (!FIELDS[k])
            throw Error(`${where}: the placed scene has a field ${k} a placement does not know`);
        out[k] = walk(FIELDS[k], v, k);
    }
    return out;
}

// ---- every placement of a document ---------------------------------------------------------------------------------
const isPlacement = f => f?.type === 'externalPart' && !f.suppressed;
/** The `<unit>` keys of a document and of the documents it places, as the 3D view keys them (`<placement>/<id>`). */
function unitKeys(doc, read, at, chain, out = new Set(), prefix = '') {
    for (const u of doc?.placements ?? [])
        out.add(`${prefix}${u.id}`);
    for (const f of Object.values(doc?.features ?? {})) {
        if (!isPlacement(f) || (f.importer ?? '3d') !== '3d' || chain.length > 8)
            continue;
        const got = read(f, at);
        if (got?.doc)
            unitKeys(placingDocument(got.doc), read, got.at, [...chain, got.at], out, `${prefix}${f.id}/`);
    }
    return out;
}

/**
 * A ref of the file at `from` named from the open design's folder (`root`). `from` and `root` are addresses; or, where
 * the reader knows only paths from the open design's folder (the page), `root` is null and `from` such a path.
 */
function toRoot(ref, from, root) {
    if (isAddress(ref))
        return ref;
    if (isAddress(from))
        return root ? refFrom(root, resolveRef(from, ref)) : resolveRef(from, ref);
    const out = [];
    for (const seg of [...String(from).split('/').slice(0, -1), ...ref.split('/')]) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..' && out.length && out[out.length - 1] !== '..')
            out.pop();
        else
            out.push(seg);
    }
    return out.join('/');
}

/**
 * What `doc` brings of its `scene` placements, in the open design's frame (its file refs named from `root`): its own
 * scene as it is, and each carried scene. Recursive: a placed file's own `scene` placements come with it.
 */
function collect(doc, { at, root, read, chain }) {
    doc = placingDocument(doc);
    const placements = Object.values(doc?.features ?? {}).filter(f => isPlacement(f) && f.scene !== undefined);
    const carried = [], stated = {}, bindings = [], units = [];
    let environment;
    for (const f of placements) {
        const where = `placement ${f.id}`;
        if (f.scene !== true && f.scene !== false)
            throw Error(`${where}: scene is true or false`);
        if (!f.scene)
            continue;
        if ((f.importer ?? '') !== '3d')
            throw Error(`${where}: scene brings a placed 3D document's scene; this placement's importer is ${f.importer ?? 'none'}, not 3d`);
        const got = read(f, at);
        if (!got?.doc)
            throw Error(`${where}: ${f.path ?? f.fileName} is not read yet, so its scene cannot come with it`);
        if (chain.includes(got.at))
            throw Error(`${where}: the placed files form a cycle: ${[...chain.slice(chain.indexOf(got.at)), got.at].join(' → ')}`);
        const T = placementTransform(f.placement, where);
        const placed = placingDocument(got.doc);
        const inner = collect(placed, { at: got.at, root, read, chain: [...chain, got.at] });
        // The placed file as it steps alone: its own scene with the units it drives placed as robots, its file refs named
        // from its own folder (named here from the open design's); then what its own placements bring, already so named.
        const own = withUnitRobots(placed.scene ?? {}, (placed.placements ?? []).filter(u => typeof u?.device === 'string'));
        const settings = Object.fromEntries(SETTINGS.filter(k => own[k] !== undefined).map(k => [k, own[k]]));
        for (const c of inner.carried)
            for (const k of SETTINGS)
                if (settings[k] === undefined && c.settings[k] !== undefined)
                    settings[k] = c.settings[k];
        const scene = mergeLists(carryScene(own, { id: f.id, T, rebase: ref => toRoot(ref, got.at, root), where }), inner.carried.map(c => ({ where, scene: carryScene(c.scene, { id: f.id, T, where }) })), where);
        // The placed file's own units, and those its placements' scenes bring, as the carried scene names them: what a
        // plant's members may name though no physics drives them (a reach truck on the plant's clock).
        const unitIds = new Set([...(placed.placements ?? []).map(u => `${f.id}-${u.id}`), ...inner.carried.flatMap(c => [...c.unitIds].map(u => `${f.id}-${u}`))]);
        carried.push({ where, scene, settings, unitIds });
        // A body its own scene declares in a feature's place states that feature's bodies (compile.ts `stated`).
        for (const b of (placed.scene?.bodies ?? []).map(x => x?.id).filter(x => typeof x === 'string'))
            stated[`${f.id}/${b}`] = `${f.id}-${b}`;
        for (const [path, sceneId] of Object.entries(inner.stated))
            stated[`${f.id}/${path}`] = `${f.id}-${sceneId}`;
        for (const b of [...(placed.dynamics?.bindings ?? []), ...inner.bindings]) {
            const feature = String(b.feature);
            if (feature.endsWith('*'))
                bindings.push({ ...b, feature: `${f.id}/${feature}` });
            else
                bindings.push({ ...b, feature: `${f.id}/${feature}` }, { ...b, feature: `${f.id}/${feature}/*` });
        }
        units.push(...[...unitKeys(placed, read, got.at, [...chain, got.at])].map(k => `${f.id}/${k}`));
        const env = placed.environment ?? inner.environment;
        if (doc.environment === undefined && environment === undefined && env !== undefined) {
            if (env?.georeference && !isIdentity(T))
                throw Error(`${where}: its environment's georeference comes with it only where it stands (no move, no turn): its origin is its file's`);
            environment = env;
        }
    }
    return { carried, stated, bindings, units, environment };
}

/** Lists of `first` with each carried scene's joined, every id once (an id two of them use is refused by name). */
function mergeLists(first, carried, where) {
    const taken = new Map(), out = { ...first };
    const claim = (k, x, by) => {
        if (typeof x?.id !== 'string')
            return;
        const was = taken.get(`${k === 'constraints' ? 'c' : 'n'}:${x.id}`);
        if (was)
            throw Error(`${by}: its ${k} ${x.id} is already ${was}: one name, two things`);
        taken.set(`${k === 'constraints' ? 'c' : 'n'}:${x.id}`, `${by}'s ${k}`);
    };
    for (const [k, v] of Object.entries(first))
        if (Array.isArray(v))
            for (const x of v)
                claim(k, x, where);
    for (const c of carried)
        for (const [k, v] of Object.entries(c.scene)) {
            for (const x of v)
                claim(k, x, c.where);
            out[k] = [...(out[k] ?? []), ...v];
        }
    return out;
}

/**
 * The scene, environment and bindings `doc` steps with the scenes its `scene` placements bring (recursively).
 * `at`: the address of `doc`'s file, or null where the reader knows only paths from its folder (the page);
 * `read(feature, holderAt)` → `{ doc, at }`: the placed document and its address (or its path from `doc`'s folder), or
 * null when it is not read (a refusal names it). Every file ref of what comes is named from `doc`'s folder.
 * → { scene, environment, bindings, stated, units }; `stated` maps a placed feature's body path (`place/kit-cart-1`) to
 * the scene body its file states in that feature's place.
 */
export function placedScenes(doc, { at, read }) {
    doc = placingDocument(doc);
    const own = doc?.scene ?? undefined;
    const { carried, stated, bindings, units, environment } = collect(doc, { at, root: at, read, chain: [at ?? '.'] });
    if (!carried.length)
        return { scene: own, environment: doc?.environment, bindings: doc?.dynamics?.bindings ?? [], stated, units };
    const merged = mergeLists(own ?? {}, carried, 'this file');
    for (const k of SETTINGS) {
        if (merged[k] !== undefined)
            continue;
        const given = carried.filter(c => c.settings[k] !== undefined);
        const first = given[0]?.settings[k];
        if (given.some(c => JSON.stringify(c.settings[k]) !== JSON.stringify(first)))
            throw Error(`the placed scenes disagree on ${k} (${given.map(c => `${c.where}: ${JSON.stringify(c.settings[k])}`).join(', ')}): state it in this file's scene`);
        if (first !== undefined)
            merged[k] = first;
    }
    // A unit a carried scene names must be a robot of the scene now (a person, a vehicle, an arm, its lowered bodies'
    // unit), and a unit key a `<unit>` of the files: else the prefixing missed it, which is refused by name.
    const robots = new Set([...(merged.robots ?? []).map(r => r.id), ...(merged.bodies ?? []).map(b => b.unit).filter(Boolean)]);
    const keys = new Set([...(doc?.placements ?? []).map(u => u.id), ...units]);
    for (const c of carried)
        checkUnits(c.scene, new Set([...robots, ...c.unitIds]), keys, c.where);
    return { scene: merged, environment: doc?.environment ?? environment, bindings: [...(doc?.dynamics?.bindings ?? []), ...bindings], stated, units };
}

/** Each unit and unit key a carried scene names, resolved; the first that names nothing is refused by name. */
function checkUnits(scene, robots, keys, where) {
    const visit = (schema, v, path) => {
        if (v === undefined || v === null)
            return;
        if (typeof schema === 'string') {
            if ((schema === 'unit' || schema === 'agentUnit') && !robots.has(String(v).split('.')[0]))
                throw Error(`${where}: ${path} names ${v}, which is no robot or unit of the scene once carried`);
            if (schema === 'key' && !keys.has(v))
                throw Error(`${where}: ${path} names ${v}, which is no <unit> of the placed files`);
            return;
        }
        if (schema.byType)
            return visit(schema.byType[Array.isArray(v) ? 'array' : typeof v], v, path);
        if (schema.list)
            return v.forEach((x, i) => visit(schema.list, x, `${path}[${i}]`));
        if (schema.byKind)
            return visit(schema.byKind[v.kind], v, path);
        if (schema.obj)
            for (const [k, x] of Object.entries(v))
                visit(schema.obj[k], x, `${path}.${k}`);
    };
    for (const [k, v] of Object.entries(scene))
        visit(FIELDS[k], v, k);
}

/**
 * `doc` with what its `scene` placements bring: its scene, its environment and its dynamics' bindings (see
 * placedScenes). → { doc, stated } (`stated` for the compile: sim/compile.ts documentToSimScene `stated`). A document
 * with no `scene` placement is returned as it is.
 */
export function withPlacedScenes(doc, opts) {
    if (!Object.values(doc?.features ?? {}).some(f => isPlacement(f) && f.scene))
        return { doc, stated: {} };
    const { scene, environment, bindings, stated } = placedScenes(doc, opts);
    return {
        doc: { ...doc, ...(scene !== undefined ? { scene } : {}), ...(environment !== undefined ? { environment } : {}), ...(bindings.length ? { dynamics: { ...(doc.dynamics ?? {}), bindings } } : {}) },
        stated,
    };
}

/**
 * What placing scenes reads of a 3D document, from either form it comes in: the 3D app's document, or the graph the
 * SDK declares from the code (`{ nodes, meta }`: a feature is a node of its type with its fields as `inputs`; a slot is a
 * `3d.<field>` node whose `value` port holds it). → { name, features, scene, environment, dynamics, placements }.
 */
export function placingDocument(doc) {
    if (!(doc && typeof doc === 'object' && doc.nodes && typeof doc.nodes === 'object'))
        return doc;
    const nodes = Object.values(doc.nodes), slot = k => doc.nodes[k]?.inputs?.value;
    const dynamics = nodes.find(n => n?.type === '3d.dynamics')?.inputs;
    return {
        name: doc.meta?.name,
        features: Object.fromEntries(nodes.filter(n => n?.type === 'externalPart').map(n => [n.id, { type: 'externalPart', id: n.id, name: n.label, ...n.inputs }])),
        ...(slot('scene') !== undefined ? { scene: slot('scene') } : {}),
        ...(slot('environment') !== undefined ? { environment: slot('environment') } : {}),
        ...(dynamics ? { dynamics } : {}),
        ...(slot('placements') !== undefined ? { placements: slot('placements') } : {}),
    };
}

/**
 * Every 3D document `doc` places, at every depth, read once each by `open(address)` (→ the document, either form) when
 * a placement of `doc` brings a scene; → a `read` for placedScenes (a placement's file by its ref from the file that
 * holds it). A file that does not open is left unread (placedScenes then names it, if its scene was to come); a file
 * on its own path is not opened again (the cycle is placedScenes' refusal).
 */
export async function placedDocuments(doc, { at, open }) {
    const docs = new Map();
    const placements = d => Object.values(placingDocument(d)?.features ?? {}).filter(f => isPlacement(f) && (f.importer ?? '') === '3d');
    if (!placements(doc).some(f => f.scene))
        return () => null;
    const visit = async (d, from, chain) => {
        for (const f of placements(d)) {
            const ref = f.path ?? f.fileName;
            if (typeof ref !== 'string' || !ref)
                continue;
            let addr;
            try {
                addr = resolveRef(from, ref);
            }
            catch {
                continue;
            }
            if (docs.has(addr) || chain.includes(addr) || chain.length > 8)
                continue;
            const got = await Promise.resolve().then(() => open(addr)).catch(() => null);
            docs.set(addr, got ? placingDocument(got) : null);
            if (got)
                await visit(got, addr, [...chain, addr]);
        }
    };
    await visit(doc, at, [at]);
    return (f, holderAt) => {
        const ref = f.path ?? f.fileName;
        let addr;
        try {
            addr = resolveRef(holderAt, ref);
        }
        catch {
            return null;
        }
        const got = docs.get(addr);
        return got ? { doc: got, at: addr } : null;
    };
}
