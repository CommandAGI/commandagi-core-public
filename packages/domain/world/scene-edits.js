/**
 * A person's edits of a design's scene, as the simulation editor makes them (docs/formats.md § simulations,
 * editing the scene): add a body, move it, type its pose or mass, remove it. Each takes the world as its code declares
 * it and gives the next world; the file's code session writes the smallest change (a literal, one element). Pure.
 *
 * A field whose value is a parameter (`"$x"`) or an equation is refused by its name: a number typed over it would take
 * the binding away. A literal the code computes (`at={[0, 0, h]}`) is refused by the code session, by name and line.
 * The result is validated as a scene (sim.js validateSim): an edit that leaves a name dangling (a constraint of a
 * removed body) is refused with the validator's words.
 */
import { sceneOf } from './sim.js';
import { simulatedOnly } from './catalogs.js';
import { editOpsSpec } from './sim-ops.js';

/** The fixed steps per second of the scene the first body writes into a design that has none. */
export const BLANK_HZ = 240;
/** The shapes "add" makes: a 20 cm cube or a 20 cm ball of 1 kg. */
const NEW_SHAPES = { box: { type: 'box', hx: 0.1, hy: 0.1, hz: 0.1 }, sphere: { type: 'sphere', r: 0.1 } };
/** Metres to the millimetre: a dragged place is written as a short literal. */
const mm = v => Math.round(v * 1000) / 1000;
const fixed6 = v => Math.round(v * 1e6) / 1e6;
const bound = v => typeof v === 'string' || (Array.isArray(v) && v.some(bound));

/** The yaw (degrees about z) of a body's `rot`, or null when it is turned about another axis too (only the code says that). */
export function yawOf(rot) {
    if (rot === undefined)
        return 0;
    if (!Array.isArray(rot) || bound(rot) || Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9)
        return null;
    return mm(2 * Math.atan2(rot[2], rot[3]) * 180 / Math.PI);
}
/** The `rot` quaternion [x, y, z, w] of a turn of `deg` degrees about z. */
export const yawRot = deg => [0, 0, fixed6(Math.sin(deg * Math.PI / 360)), fixed6(Math.cos(deg * Math.PI / 360))];

/** Why the body's `field` cannot be written as a number here (a parameter or an equation), or null. */
export function boundField(body, field) {
    const v = body?.[field];
    return v !== undefined && bound(v) ? `body ${body.id}: its ${field} is ${JSON.stringify(v)} (a parameter or an equation); change it in the code` : null;
}

/** The first free id for a new body of `shape` (`box-1`, `box-2` …) among the scene's names. */
function freeId(scene, shape) {
    const taken = new Set(['bodies', 'robots', 'grids', 'particles', 'systems', 'optics', 'constraints', 'contacts'].flatMap(k => (scene[k] ?? []).map(x => x.id)));
    for (let n = 1;; n++)
        if (!taken.has(`${shape}-${n}`))
            return `${shape}-${n}`;
}

/**
 * The world `doc` (as its code declares it) with one scene edit. `op` is one of:
 *   { add: 'box' | 'sphere', at: [x, y, z] }                           a new body of 1 kg, where `at` says (metres)
 *   { body: id, at?: [x, y, z], yaw?: degrees, mass?: kg }            the body's place, its turn about z, its mass
 *   { remove: id }
 * → { doc, id } (the body's id: the new one for `add`). Throws an Error whose message is the refusal.
 */
export function editScene(doc, op) {
    if (!simulatedOnly(doc))
        throw Error('only a design has a scene to edit');
    const scene = doc.scene ?? { hz: BLANK_HZ }, bodies = [...(scene.bodies ?? [])];
    let id;
    if (op.add !== undefined) {
        if (!NEW_SHAPES[op.add])
            throw Error(`a new body is a ${Object.keys(NEW_SHAPES).join(' or a ')}`);
        id = freeId(scene, op.add);
        bodies.push({ id, shape: { ...NEW_SHAPES[op.add] }, at: (op.at ?? [0, 0, 0.5]).map(mm), mass: 1 });
    }
    else {
        id = op.remove ?? op.body;
        const i = bodies.findIndex(b => b.id === id);
        if (i < 0)
            throw Error(`the scene has no body ${id}`);
        if (op.remove !== undefined)
            bodies.splice(i, 1);
        else {
            const b = { ...bodies[i] };
            if (op.at !== undefined) {
                const why = boundField(b, 'at');
                if (why)
                    throw Error(why);
                if (!(Array.isArray(op.at) && op.at.length === 3 && op.at.every(Number.isFinite)))
                    throw Error(`body ${id}: at is [x, y, z] in metres`);
                b.at = op.at.map(mm);
            }
            if (op.yaw !== undefined) {
                if (!Number.isFinite(op.yaw))
                    throw Error(`body ${id}: the turn about z is a number of degrees`);
                if (yawOf(b.rot) === null)
                    throw Error(`body ${id}: its rot ${JSON.stringify(b.rot)} turns it about more than z; change it in the code`);
                b.rot = yawRot(op.yaw);
            }
            if (op.mass !== undefined) {
                const why = boundField(b, 'mass');
                if (why)
                    throw Error(why);
                if (!(Number.isFinite(op.mass) && op.mass > 0))
                    throw Error(`body ${id}: mass is a positive number of kilograms`);
                // A body gives mass or density, not both: a mass typed in takes the density's place.
                delete b.density;
                b.mass = op.mass;
            }
            bodies[i] = b;
        }
    }
    const next = { ...doc, scene: { ...scene, bodies } };
    sceneOf(next);
    return { doc: next, id };
}
/**
 * A plant's system with one edit (sim-ops.js `editOpsSpec`: a station, a routing's op, a location or an order), as its
 * code states it. A field given by a parameter is refused by name, as a body's is: a number typed over it would take the
 * binding away.
 */
export function editOpsSystem(system, edit) {
    const item = edit.station !== undefined ? system.stations.find(x => x.id === edit.station)
        : edit.routing !== undefined ? system.routings.find(r => r.item === edit.routing)?.ops.find(o => o.id === edit.op)
            : edit.location !== undefined ? system.locations.find(x => x.id === edit.location) : (system.orders ?? []).find(x => x.id === edit.order);
    for (const k of Object.keys(edit.set ?? {}))
        if (typeof item?.[k] === 'string' && /^\$[A-Za-z_]\w*$/.test(item[k]))
            throw Error(`${edit.station ?? edit.op ?? edit.location ?? edit.order}: its ${k} is ${JSON.stringify(item[k])} (a parameter); change it in the code`);
    return editOpsSpec(system, edit);
}
/** The design `doc` with one edit ({ system, station | routing + op | location | order, set }) of its plant, for its code. → the next design. */
export function editOps(doc, { system, ...edit }) {
    if (!simulatedOnly(doc))
        throw Error('only a design has a scene to edit');
    const systems = doc.scene?.systems ?? [], i = systems.findIndex(y => y.id === system && y.kind === 'operations');
    if (i < 0)
        throw Error(`the scene has no operations system ${system}`);
    return { ...doc, scene: { ...doc.scene, systems: systems.map((y, k) => k === i ? editOpsSystem(y, edit) : y) } };
}
