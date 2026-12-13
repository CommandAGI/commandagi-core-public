/**
 * ROBOTS OF BODIES placed by their definitions (docs/formats.md § simulations, a robot of bodies; § a person in the
 * scene). A scene's `robots` entry whose definition's machine floats (`dynamics.floating`: a humanoid, a person, a
 * rover) is lowered here into bodies and constraints of the scene, as scripts/workbench/cad/scene_bodies.py writes them
 * for the G1: one body per body of the definition's dynamics (its hull, its mass), with `unit` (the entry's id) and
 * `nodes` (the model nodes it carries), and a motorized revolute constraint per joint of its links. The entry is then
 * no scene robot: what drives it are motor targets of its constraints, and its declared balance aid (`assist`).
 *
 * A placement may give a `look` when the definition declares one (`dynamics.look`): its body and its MakeHuman macros
 * (muscle, weight, proportions; its height picks the height macro and scales the rest), its hair, outfit and footwear,
 * and colours. The look's shape moves each joint and widens each segment as MakeHuman's targets do (lookShape), so the
 * bodies the engine steps are the body a view draws (sim-mesh.js skinnedLook builds the same one). A joint turns about
 * its axis and its further axes (`dofs`); a loose garment (a skirt, a jacket's hem) is a cloth held at its top.
 *
 * Pure: no DOM, no network, no engine. Ids: a body is `<unit>-<node>`, a constraint `<unit>-<joint>` (`_` as `-`).
 */
const finite = Number.isFinite;
import { lowerDeviceSystems, lowerDeviceBehavior } from './sim-behavior.js';
import { resolveMind, resolveMuscles } from './sim-human-state.js';
/** The fields of a look, and what each may be. */
export const LOOK_FIELDS = Object.freeze(['body', 'age_years', 'ethnicity', 'height_m', 'weight', 'muscle', 'proportions', 'skin', 'hair', 'hair_style', 'outfit', 'footwear', 'top', 'bottom', 'shoes', 'cloth_solver']);
/** MakeHuman's ethnicities a look blends (`ethnicity: { african, asian, caucasian }`, weights; absent, an even blend). */
export const ETHNICITIES = Object.freeze(['african', 'asian', 'caucasian']);
/** Age slider for MakeHuman's adult knots (25 at 0.5, 90 at 1); children (< 18) use dedicated pediatric anatomy. */
const ageSlider = years => 0.5 + 0.5 * Math.min(1, Math.max(0, (years - 25) / 65));
/** Pediatric proportion factor: 0 for adults (>= 18), smoothly rising toward 1 for a 3-year-old toddler. */
export const pediatricFactor = years => (finite(years) && years < 18) ? Math.min(1, Math.max(0, (18 - years) / 15)) : 0;
const COLOURS = ['skin', 'hair', 'top', 'bottom', 'shoes'];
/** MakeHuman's macros a look sets (0 to 1 each, 0.5 the average): its muscle, weight and proportions. */
const MACROS = ['muscle', 'weight', 'proportions'];
export const LOOK_BOUNDS = Object.freeze({ age_years: [2, 90], height_m: [0.85, 2.2], weight: [0, 1], muscle: [0, 1], proportions: [0, 1] });
/** The look's choices its definition lists (`dynamics.look.hair_styles`, `outfits`, `footwear`). */
const CHOICES = { hair_style: 'hair_styles', outfit: 'outfits', footwear: 'footwear' };
const rgb = c => Array.isArray(c) && c.length === 3 && c.every(x => finite(x) && x >= 0 && x <= 1);
/** A look's problems (an entry's `look`), [] when none. Its body and its choices are checked against its definition when it is placed. */
export function lookProblems(look, where) {
    if (look === undefined)
        return [];
    if (!look || typeof look !== 'object' || Array.isArray(look))
        return [`${where}: look is { ${LOOK_FIELDS.map(k => `${k}?`).join(', ')} }`];
    const out = [];
    for (const k of Object.keys(look))
        if (!LOOK_FIELDS.includes(k))
            out.push(`${where}: look has no field ${k} (it has ${LOOK_FIELDS.join(', ')})`);
    for (const [k, [lo, hi]] of Object.entries(LOOK_BOUNDS))
        if (look[k] !== undefined && !(finite(look[k]) && look[k] >= lo && look[k] <= hi))
            out.push(`${where}: look.${k} is a number from ${lo} to ${hi}`);
    for (const k of COLOURS)
        if (look[k] !== undefined && !rgb(look[k]))
            out.push(`${where}: look.${k} is [r, g, b], sRGB from 0 to 1`);
    if (look.ethnicity !== undefined) {
        const e = look.ethnicity;
        if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).some(k => !ETHNICITIES.includes(k)) || Object.values(e).some(x => !(finite(x) && x >= 0)) || !(Object.values(e).reduce((a, x) => a + x, 0) > 0))
            out.push(`${where}: look.ethnicity is { ${ETHNICITIES.join(', ')} }: weights of 0 or more, not all 0`);
    }
    for (const k of ['body', ...Object.keys(CHOICES)])
        if (look[k] !== undefined && typeof look[k] !== 'string')
            out.push(`${where}: look.${k} names one of its definition's ${k === 'body' ? 'bodies' : CHOICES[k].replace('_', ' ')}`);
    if (look.cloth_solver !== undefined && look.cloth_solver !== 'vbd' && look.cloth_solver !== 'nedo')
        out.push(`${where}: look.cloth_solver is "vbd" or "nedo"`);
    return out;
}

/** The dynamics of a definition whose machine floats (on the definition or a channel), or null. */
export function floatingDynamics(definition) {
    if (definition?.dynamics?.floating)
        return definition.dynamics;
    return (definition?.channels ?? []).find(c => c?.dynamics?.floating)?.dynamics ?? null;
}
/**
 * The units of a scene that move by themselves: a person (a unit with a balance aid) or a unit a policy drives (a
 * vehicle, a robot). One definition for every reader: a vehicle's protective field watches these, the walk planner
 * treats the ones that are not people as moving obstacles, a floor counts every other unit as inventory. A loose case,
 * pallet load or tote placed as a unit is none of them.
 */
export const DRIVING_POLICIES = Object.freeze(['vehicle', 'humanoid', 'animal', 'locomotion', 'skills', 'drive', 'follow', 'gait']);
export function selfMovingUnits(scene) {
    return new Set([...(scene.policies ?? []).filter(p => DRIVING_POLICIES.includes(p.kind) && p.unit).map(p => p.unit), ...(scene.bodies ?? []).filter(b => b.assist && b.unit).map(b => b.unit)]);
}
export const bodyId = (unit, node) => `${unit}-${String(node).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

// ── small maths ────────────────────────────────────────────────────────────────────────────────────────────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const yawed = (yaw, p) => { const c = Math.cos(yaw), s = Math.sin(yaw); return [c * p[0] - s * p[1], s * p[0] + c * p[1], p[2]]; };
const round = (x, k = 1e5) => Math.round(x * k) / k;

/**
 * A placement's look, complete: the definition's defaults (`dynamics.look`) under what the entry gives. A body, hair
 * style, outfit or footwear the definition does not list is refused by name. → { body, height_m, muscle, weight,
 * proportions, hair_style, outfit, footwear, colours … }, or null for a definition that declares no look.
 */
export function resolveLook(dynamics, look, where = 'robot', id = where) {
    const d = dynamics?.look;
    if (!d) {
        if (look !== undefined)
            throw Error(`${where}: its definition declares no look, so a look cannot be given`);
        return null;
    }
    // A placement that gives no look is still someone: one drawn from the definition's palettes by its id, the same
    // person every time it is placed under that id.
    if (look === undefined || look === null)
        look = variedLook(d, id);
    const bodies = d.bodies ?? [], out = { ...d.defaults, ...look };
    out.body = look.body ?? bodies[0];
    // When a placement gives a partial look (e.g. uniform/vest & height) without naming hair_style or hair colour,
    // pick those deterministically from the definition's palette by person id so offices, warehouses, and factories
    // display diverse natural hairstyles instead of everyone defaulting to one uniform haircut.
    if ((look.hair_style === undefined || look.hair === undefined) && d.palette) {
        const v = variedLook(d, id, out.body);
        if (look.hair_style === undefined && v.hair_style !== undefined)
            out.hair_style = v.hair_style;
        if (look.hair === undefined && v.hair !== undefined)
            out.hair = v.hair;
    }
    if (!bodies.includes(out.body))
        throw Error(`${where}: look.body ${JSON.stringify(look.body)} is not a body of its definition (${bodies.join(', ')})`);
    for (const [k, list] of Object.entries(CHOICES))
        if (out[k] !== undefined && d[list] && !d[list].includes(out[k]))
            throw Error(`${where}: look.${k} ${JSON.stringify(out[k])} is not one of its definition's ${list.replace('_', ' ')} (${d[list].join(', ')})`);
    for (const k of MACROS)
        out[k] = look[k] ?? 0.5;
    out.height_m = look.height_m ?? null;
    return out;
}

/** MakeHuman's tent weights of a slider at its knots (ascending): each knot's share, two at most not 0. */
const tents = (v, knots) => knots.map((k, i) => {
    const lo = knots[i - 1], hi = knots[i + 1];
    if (v <= k)
        return lo === undefined ? 1 : v <= lo ? 0 : (v - lo) / (k - lo);
    return hi === undefined ? 1 : v >= hi ? 0 : (hi - v) / (hi - k);
});
/**
 * A look's body as its definition's shape has it (`dynamics.look.shape`: each body's corners, every combination of
 * its macros' knots, in the order of `shape.axes`; each ethnicity's move at each age knot). The look's age, muscle,
 * weight and proportions and the height macro that comes nearest its `height_m` (MakeHuman's stature between the
 * corners) weigh the corners as MakeHuman's targets weigh them, and its blend of ethnicities adds their moves; what
 * is left of the height scales the whole body (`s`). → { body, sliders, ethnicity, corners: [[index, weight]],
 * races: [[age knot, weight]], coefficients (its place along the shape's components), s, stature_m (s included) },
 * or null for a definition with no shape.
 */
export function lookShape(lookDef, look) {
    const S = lookDef?.shape, sh = S?.[look?.body];
    if (!sh)
        return null;
    const axes = S.axes, K = S.knots, races = S.races ?? ETHNICITIES;
    const given = { age: ageSlider(look.age_years ?? 25), muscle: look.muscle ?? 0.5, weight: look.weight ?? 0.5, proportions: look.proportions ?? 0.5 };
    const t = Object.fromEntries(axes.filter(a => a !== 'height').map(a => [a, tents(given[a], K[a])]));
    const index = at => axes.reduce((a, k) => a * K[k].length + at[k], 0);
    // Each corner of the other macros the look touches, with its weight; the height axis is walked separately.
    const others = axes.filter(a => a !== 'height').reduce((list, a) => list.flatMap(([at, w]) => t[a].flatMap((x, i) => x > 1e-12 ? [[{ ...at, [a]: i }, w * x]] : [])), [[{}, 1]]);
    const total = Object.values(look.ethnicity ?? {}).reduce((a, x) => a + x, 0), mix = Object.fromEntries(races.map(r => [r, total > 0 ? (look.ethnicity[r] ?? 0) / total : 1 / races.length]));
    const ages = t.age ?? [1], raceStature = ages.reduce((a, x, i) => a + x * races.reduce((b, r) => b + mix[r] * (sh.race_statures_mm?.[i]?.[r] ?? 0) - (sh.race_statures_mm?.[i]?.[r] ?? 0) / races.length, 0), 0);
    const statureAt = h => others.reduce((a, [at, w]) => a + w * sh.statures_mm[index({ ...at, height: h })], 0) + raceStature;
    const HK = K.height, Sh = HK.map((_, i) => statureAt(i)), want = look.height_m ? look.height_m * 1000 : statureAt(HK.indexOf(0.5));
    // The height macro whose stature is the look's, in the line between two knots (the ends hold).
    let height = want <= Sh[0] ? HK[0] : HK[HK.length - 1];
    for (let i = 0; i + 1 < HK.length; i++)
        if (want >= Sh[i] && want <= Sh[i + 1])
            height = HK[i] + (HK[i + 1] - HK[i]) * (want - Sh[i]) / ((Sh[i + 1] - Sh[i]) || 1);
    const th = tents(height, HK), stature = th.reduce((a, x, i) => a + x * Sh[i], 0);
    const corners = others.flatMap(([at, w]) => th.flatMap((x, i) => x * w > 1e-12 ? [[index({ ...at, height: i }), x * w]] : []));
    const k = sh.corners[0]?.length ?? 0, coefficients = Array.from({ length: k }, (_, j) => corners.reduce((a, [i, x]) => a + x * sh.corners[i][j], 0));
    // The blend's move: each ethnicity's at each age knot, by its weight (an even blend moves nothing).
    const raceWeights = ages.map((x, i) => [i, x]).filter(([, x]) => x > 1e-12);
    for (const [i, x] of raceWeights)
        for (const r of races)
            for (let j = 0; j < k; j++)
                coefficients[j] += x * (mix[r] - 1 / races.length) * (sh.races?.[i]?.[r]?.[j] ?? 0);
    const s = want / stature;
    const pediatric = pediatricFactor(look.age_years);
    return { body: look.body, sliders: { ...given, height }, ethnicity: mix, corners, races: raceWeights, coefficients, s, stature_m: want / 1000, pediatric };
}

/**
 * Each segment's frame for a look (model frame, metres): its joint's origin in the definition (the body its links and
 * hulls are of), where the look's shape puts that joint, its axis (toward its first child's joint, else its centre of
 * mass), how much longer it is along the axis (`l`) and wider across it (`w`: along x and along y). `point(node, p)` is
 * where a point of that segment at rest (model frame, metres) is for the look: the placement's bodies use it. → {
 * frames: Map, point(node, p), shape (lookShape), mass (each body's mass ratio by node) }.
 */
export function lookFrames(definition, look) {
    const dyn = floatingDynamics(definition), links = definition.links ?? [], byNode = new Map(links.map(l => [l.node, l]));
    const bodies = new Map((dyn?.bodies ?? []).map(b => [b.node, b])), L = dyn?.look, shape = look && L ? lookShape(L, look) : null;
    const mine = shape ? L.shape[look.body] : null, theirs = L?.shape?.[L.bodies?.[0]];
    const origin = node => { const j = byNode.get(node)?.joint; return j ? j.origin_mm.map(v => v / 1000) : (theirs?.joints_mm?.[node] ?? bodies.get(node)?.com_mm ?? [0, 0, 0]).map(v => v / 1000); };
    const sum = (base, moves, node) => base[node].map((x, q) => x + moves.reduce((a, m, k) => a + shape.coefficients[k] * m[node][q], 0));
    const placed = node => shape ? sum(mine.joints_mm, mine.joint_moves, node).map(x => x * shape.s / 1000) : origin(node);
    const widths = node => { if (!shape || !mine.widths_mm[node] || !theirs?.widths_mm?.[node])
        return [1, 1]; const w = sum(mine.widths_mm, mine.width_moves, node); return w.map((x, q) => x * shape.s / theirs.widths_mm[node][q]); };
    const order = [], seen = new Set();
    const visit = l => { if (seen.has(l.node))
        return; if (l.parent !== undefined && byNode.has(l.parent))
        visit(byNode.get(l.parent)); seen.add(l.node); order.push(l); };
    links.forEach(visit);
    const frames = new Map();
    for (const l of order) {
        const o = origin(l.node), kids = links.filter(k => k.parent === l.node && k.joint), com = bodies.get(l.node)?.com_mm?.map(v => v / 1000);
        const toward = kids.length ? origin(kids[0].node) : com ?? add(o, [0, 0, 0.1]);
        const axis = l.parent === undefined ? [0, 0, 1] : unit(sub(toward, o)), at = placed(l.node);
        // Longer along its axis as its joints are apart (a segment that ends nowhere: as its parent is).
        const len = kids.length ? Math.hypot(...sub(placed(kids[0].node), at)) / (Math.hypot(...sub(toward, o)) || 1) : (frames.get(l.parent)?.l ?? shape?.s ?? 1);
        const ped = shape?.pediatric ?? 0;
        let segL = len, segW = widths(l.node);
        // True pediatric biomechanics: toddlers/children have larger head-to-body ratio (~1.30x) and slimmer torso/hips.
        if (ped > 0 && l.node === 'head') {
            const hk = 1 + 0.30 * ped;
            segL *= hk;
            segW = [segW[0] * hk, segW[1] * hk];
        }
        else if (ped > 0 && (l.node === 'chest' || l.node === 'pelvis')) {
            const tk = 1 - 0.10 * ped;
            segW = [segW[0] * tk, segW[1] * tk];
        }
        frames.set(l.node, { o, at, axis, l: segL, w: segW });
    }
    const point = (node, p) => {
        const f = frames.get(node);
        if (!f)
            return p;
        const d = sub(p, f.o), along = dot(d, f.axis), across = sub(d, scale(f.axis, along)), w = f.w;
        return add(f.at, add(scale(f.axis, along * f.l), [across[0] * w[0], across[1] * w[1], across[2] * Math.sqrt(w[0] * w[1])]));
    };
    const mass = new Map([...frames].map(([node, f]) => [node, f.l * f.w[0] * f.w[1]]));
    return { frames, point, shape, mass };
}

/**
 * One placement of a floating definition as bodies and constraints of the scene. `entry`: { id, device, at, yaw?,
 * look? }. Each body of the definition's dynamics is a scene body at its centre (where the look puts it, turned by
 * `yaw`), its hulls as one hull piece each (a machine's floating `base`, a vehicle's chassis, is one of them), its mass as much heavier as the look makes its segment longer and wider;
 * each jointed link a revolute or prismatic constraint (a vehicle's lift) with its range as limits and its servo (`kp`, `kv`, scaled by the person's
 * weight and height) as a position motor, and its further turns (`dofs`) the same way. A link with no body of its own
 * is carried by the nearest one above it (`nodes`). The definition's balance aid (`assist`) goes on its body, scaled
 * the same way. A look whose outfit has a loose part (`dynamics.look.loose`: a skirt, a jacket's hem) adds its cloth,
 * held at its top by the body that carries it. → { bodies, constraints, particles, look, carried: Map(node → body id) }.
 */
export function lowerBodyRobot(definition, entry, where = `robot ${entry.id}`) {
    const dyn = floatingDynamics(definition);
    if (!dyn)
        throw Error(`${where}: its definition's base does not float (dynamics.floating), so it is a scene robot, not bodies`);
    const links = definition.links ?? [], byNode = new Map(links.map(l => [l.node, l]));
    if (!byNode.has(dyn.floating))
        throw Error(`${where}: dynamics.floating names ${dyn.floating}, which is no link`);
    const look = resolveLook(dyn, entry.look, where, entry.id), F = lookFrames(definition, look);
    const own = new Map([...(dyn.base ? [dyn.base] : []), ...(dyn.bodies ?? [])].map(b => [b.node, b]));
    // A look's shape weighs each segment (F.mass); a machine with no look (a G1) has its MJCF's masses as they are: the
    // shape's factor of a link with no mesh volume (the G1's waist roll link) is 0, and a body of no mass breaks the solver.
    const massK = node => look ? (F.mass.get(node) ?? 1) : 1;
    const mass0 = [...own.values()].reduce((a, b) => a + b.mass_kg, 0), mass1 = [...own.values()].reduce((a, b) => a + b.mass_kg * massK(b.node), 0);
    // Servos and the balance aid as strong as the person is heavy and tall (a torque that holds a heavier, longer body).
    const tall = F.shape ? F.shape.stature_m / (dyn.look?.stature_m ?? F.shape.stature_m) : 1, strong = (mass1 / mass0) * tall;
    const yaw = entry.yaw ?? 0, at0 = entry.at ?? [0, 0, 0], q = yaw ? [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)] : null;
    const place = p => add(at0, yawed(yaw, p)).map(v => round(v));
    // The body that carries each node: its own, else the nearest link above it with one.
    const carrier = node => { for (let l = byNode.get(node); l; l = byNode.get(l.parent))
        if (own.has(l.node))
            return l.node; return null; };
    const carried = new Map(links.map(l => [l.node, carrier(l.node)]));
    const bodies = [], centre = new Map();
    for (const b of [...(dyn.base ? [dyn.base] : []), ...(dyn.bodies ?? [])])
        if (byNode.has(b.node))
            centre.set(b.node, F.point(b.node, b.com_mm.map(v => v / 1000)));
    const posed = startingPose(entry.joints, { links, own, carried, centre, F, dyn, byNode, where });
    const hasStart = !!(entry.joints && Object.keys(entry.joints).length);
    const rest = hasStart ? {} : null;
    // A machine's floating base (`dynamics.base`: a vehicle's chassis) is a body of it like the others.
    for (const b of [...(dyn.base ? [dyn.base] : []), ...(dyn.bodies ?? [])]) {
        if (!byNode.has(b.node))
            throw Error(`${where}: dynamics.bodies names ${b.node}, which is no link`);
        // A body its maker gives no collision geometry (the G1's waist links) still has its mass and inertia: it is a
        // 10 mm cube at its centre, inside the shells around it, when its inertia is stated.
        const bare = !(Array.isArray(b.hulls_mm) && b.hulls_mm.length) && Array.isArray(b.inertia_kg_m2);
        if (!(finite(b.mass_kg) && b.mass_kg > 0) || (!bare && !(Array.isArray(b.hulls_mm) && b.hulls_mm.length)))
            throw Error(`${where}: body ${b.node} needs mass_kg and hulls_mm (or inertia_kg_m2)`);
        const c = centre.get(b.node), turn = posed.turn(b.node), bid = bodyId(entry.id, b.node);
        if (rest)
            rest[bid] = { p: place(c), q: q ? q.map(v => round(v, 1e9)) : [0, 0, 0, 1] };
        const hulls = bare ? [[-5, 5].flatMap(x => [-5, 5].flatMap(y => [-5, 5].map(z => [b.com_mm[0] + x, b.com_mm[1] + y, b.com_mm[2] + z])))] : b.hulls_mm;
        const pieces = hulls.map(h => h.map(p => sub(F.point(b.node, p.map(v => v / 1000)), c).map(v => round(v))));
        const nodes = links.filter(l => carried.get(l.node) === b.node).map(l => l.node);
        // A definition that states each body's inertia (`inertia_kg_m2`) has it, with its joint's rotor about the joint's
        // axis (`armature`); else Rapier takes it from the hulls at the body's mass.
        const own_joint = byNode.get(b.node)?.joint, arm = own_joint && dyn.joints?.[own_joint.name]?.armature;
        const inertia = Array.isArray(b.inertia_kg_m2) ? principalInertia(b.inertia_kg_m2.map(x => x * massK(b.node) * tall * tall), arm ? [{ axis: unit(own_joint.axis), inertia: arm * strong * tall }] : []) : null;
        const assist = dyn.assist?.node === b.node ? { ...(dyn.assist.upright ? { upright: scaled(dyn.assist.upright, strong) } : {}), ...(dyn.assist.heading ? { heading: scaled(dyn.assist.heading, strong) } : {}) } : null;
        bodies.push({
            id: bid,
            shape: pieces.length === 1 ? { type: 'hull', points: pieces[0] } : { type: 'hulls', pieces },
            at: place(posed.point(b.node, c)),
            ...(q || turn ? { rot: qmul(q ?? [0, 0, 0, 1], turn ?? [0, 0, 0, 1]).map(v => round(v, 1e9)) } : {}),
            mass: round(b.mass_kg * massK(b.node), 1e4),
            ...(inertia ? { inertia: { principal: inertia.principal.map(x => Number(x.toPrecision(6))), frame: inertia.frame.map(x => round(x, 1e9)) } } : {}),
            friction: b.friction ?? 0.6,
            // The definition's damping of its bodies' turning (`dynamics.angular_damping`): a body's tissue, not air.
            ...(dyn.angular_damping ? { angular_damping: dyn.angular_damping } : {}),
            unit: entry.id, nodes,
            ...(b.node === dyn.floating && entry.device ? { robot: { device: entry.device, at: [...at0], ...(yaw ? { yaw } : {}), ...(entry.ghost ? { ghost: true } : {}) } } : {}),
            ...(assist ? { assist } : {}),
        });
    }
    const servo = name => {
        const dj = dyn.joints?.[name];
        if (!dj)
            throw Error(`${where}: dynamics.joints names no joint ${name}`);
        return dj;
    };
    // A machine of torque actuators (`dynamics.drive: "torque"`, the G1's: a PD law in each joint's driver) has a joint
    // actuator per joint, holding its home at its servo's gains until a `pd` command gives others.
    const torqueOf = dj => { if (!(finite(dj.max_torque_nm) && dj.max_torque_nm > 0))
        throw Error(`${where}: a joint of a torque-driven machine needs max_torque_nm`); return dj.max_torque_nm; };
    const motorOf = (dj, start = 0) => dyn.drive === 'torque'
        ? { pd: { q: 0, dq: 0, tau: 0, kp: round((dj.kp ?? 0) * strong, 1e3), kd: round((dj.kv ?? 0) * strong, 1e3) }, max: round(torqueOf(dj) * strong, 1e3), ...(dj.max_speed_rad_s ? { max_speed: dj.max_speed_rad_s } : {}), ...(dj.friction ? { friction: round(dj.friction * strong, 1e4) } : {}) }
        : dj.drive === 'velocity' ? { velocity: 0, stiffness: 0, damping: round((dj.kv ?? 0) * strong, 1e3) } : { target: start, stiffness: round((dj.kp ?? 0) * strong, 1e3), damping: round((dj.kv ?? 0) * strong, 1e3) };
    const constraints = [], jointMaxTorques = {};
    for (const l of links) {
        if (!l.joint || !own.has(l.node))
            continue;
        const parent = carried.get(l.parent);
        if (!parent)
            throw Error(`${where}: link ${l.node} hangs from nothing with a body`);
        if (l.joint.type !== 'revolute' && l.joint.type !== 'prismatic')
            throw Error(`${where}: link ${l.node}: a ${l.joint.type} joint is not lowered (revolute and prismatic only)`);
        const dj = servo(l.joint.name);
        // A slide's home is millimetres (its link's drawn place), a hinge's degrees.
        const slides = l.joint.type === 'prismatic', o = F.point(l.parent, l.joint.origin_mm.map(v => v / 1000)), home = (l.joint.home ?? 0) * (slides ? 1 / 1000 : Math.PI / 180);
        const cid = bodyId(entry.id, l.joint.name);
        if (finite(dj.max_torque_nm) && dj.max_torque_nm > 0)
            jointMaxTorques[cid] = round(dj.max_torque_nm * strong, 1e3);
        constraints.push({
            id: cid, type: l.joint.type, a: bodyId(entry.id, parent), b: bodyId(entry.id, l.node),
            anchor_a: sub(o, centre.get(parent)).map(v => round(v)), anchor_b: sub(o, centre.get(l.node)).map(v => round(v)),
            axis: l.joint.axis.map(v => round(v, 1e6)),
            ...(dj.continuous ? {} : { limits: [round(dj.range_rad[0] - home, 1e4), round(dj.range_rad[1] - home, 1e4)] }),
            ...(entry.joints?.[l.joint.name] ? { start: entry.joints[l.joint.name] } : {}),
            motor: motorOf(dj, entry.joints?.[l.joint.name] ?? 0),
            // The joint's further turns: a ball joint's abduction and twist, a wrist's deviation, an ankle's roll.
            ...(l.joint.dofs?.length ? { dofs: l.joint.dofs.map(d => {
                const dd = servo(d.name), did = bodyId(entry.id, d.name);
                if (finite(dd.max_torque_nm) && dd.max_torque_nm > 0)
                    jointMaxTorques[did] = round(dd.max_torque_nm * strong, 1e3);
                return { id: did, axis: d.axis.map(v => round(v, 1e6)), limits: dd.range_rad.map(v => round(v, 1e4)), motor: motorOf(dd) };
            }) } : {}),
        });
    }
    const particles = [], restParticles = [];
    const lo = look && dyn.look?.loose?.[look.outfit];
    // A garment and hair are placed on the body that holds them, as the starting pose puts it; their rest rings/strands
    // (unposed, matching the standing skin in sim-mesh.js skinnedLook) bind vertices to particles without a pose offset.
    const placeOn = (node, p) => place(posed.point(carried.get(node) ?? node, p));
    const placeRest = (_, p) => place(p);
    if (lo) {
        const cl = looseCloth(entry, lo, F, placeOn, carried, look.cloth_solver);
        particles.push(cl);
        restParticles.push(hasStart ? looseCloth(entry, lo, F, placeRest, carried, look.cloth_solver) : cl);
    }
    const hs = look && dyn.look?.strands?.[look.hair_style];
    if (hs) {
        const st = hairStrands(entry, hs, look.hair_style, F, placeOn, carried, centre);
        particles.push(st);
        restParticles.push(hasStart ? hairStrands(entry, hs, look.hair_style, F, placeRest, carried, centre) : st);
    }
    return { bodies, constraints, particles, restParticles, look, carried, shape: F.shape, jointMaxTorques, ...(rest ? { rest } : {}) };
}
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; };
/**
 * A robot of bodies' starting pose (its entry's `joints { <joint>: radians }`, each from the place its model draws the
 * link, as a motor's target is): every body turned and moved as its joints put it, from its floating body down
 * (forward kinematics), and the whole set down so its lowest point is as low as at its rest pose (its soles on the
 * ground `at` names). So a person can start seated, its feet on the floor and its hips on the seat, and is moved by
 * nothing but its joints and its contacts from there. A joint's own turn only: its further turns (`dofs`) start at
 * rest. → { turn(node) (the body's turn from its rest, a quaternion in the definition's frame, or null), point(node, p)
 * (a point of that body, as placed at rest, where the pose puts it) }.
 */
function startingPose(joints, { links, own, carried, centre, F, dyn, byNode, where }) {
    const none = { turn: () => null, point: (_, p) => p };
    if (!joints || !Object.keys(joints).length)
        return none;
    const named = new Map(links.filter(l => l.joint && own.has(l.node)).map(l => [l.joint.name, l]));
    for (const [name, v] of Object.entries(joints)) {
        const l = named.get(name);
        if (!l)
            throw Error(`${where}: joints.${name} is not a joint of its bodies (a joint's own turn starts posed; its further turns start at rest)`);
        const range = dyn.joints?.[name]?.range_rad, home = (l.joint.home ?? 0) * Math.PI / 180;
        if (range && !(v >= range[0] - home - 1e-9 && v <= range[1] - home + 1e-9))
            throw Error(`${where}: joints.${name} ${v} is outside its range [${range.join(', ')}] rad`);
    }
    // Each body's turn (R) and centre (P) posed, in the definition's frame, from the floating body (unturned) down.
    const memo = new Map();
    const of = node => {
        if (memo.has(node))
            return memo.get(node);
        const l = byNode.get(node), parent = l?.joint ? carried.get(l.parent) : null;
        let r;
        if (!parent)
            r = { R: [0, 0, 0, 1], P: centre.get(node) };
        else {
            const up = of(parent), o = F.point(l.parent, l.joint.origin_mm.map(v => v / 1000)), a = unit(l.joint.axis), th = joints[l.joint.name] ?? 0;
            const R = qmul(up.R, [a[0] * Math.sin(th / 2), a[1] * Math.sin(th / 2), a[2] * Math.sin(th / 2), Math.cos(th / 2)]);
            const J = add(up.P, qrot(up.R, sub(o, centre.get(parent))));
            r = { R, P: add(J, qrot(R, sub(centre.get(node), o))) };
        }
        memo.set(node, r);
        return r;
    };
    const raw = (node, p) => { const r = of(node); return add(r.P, qrot(r.R, sub(p, centre.get(node)))); };
    // Set down as low as it stood at rest: the lowest point of its hulls.
    let rest = Infinity, now = Infinity;
    for (const b of dyn.bodies ?? [])
        for (const h of b.hulls_mm ?? [])
            for (const p of h) {
                const w = F.point(b.node, p.map(v => v / 1000));
                rest = Math.min(rest, w[2]);
                now = Math.min(now, raw(b.node, w)[2]);
            }
    const dz = finite(rest) && finite(now) ? rest - now : 0;
    return { turn: node => of(node).R, point: (node, p) => add(raw(node, p), [0, 0, dz]) };
}
/**
 * A placed machine that stands where it is put (its definition's dynamics do not float: a mill, a gauge, a cabinet) as
 * bodies and constraints of the scene, for a robot of bodies to work by contact: its frame (`dynamics.base_hulls_mm`)
 * one fixed body `<unit>-base`, each jointed link's body (`dynamics.bodies`: its hulls and mass) a dynamic body, and
 * each link's joint a prismatic or revolute constraint on the body it hangs from, its range as limits and its servo
 * (`kp`, `kv`) as a position motor holding where the model is drawn. A machine of the scene's robots is kinematic: its
 * links go where it is told and take no push, so a hand could not press its button or a vise grip by force. `entry`:
 * { id, at (m), yaw? (rad) }. Each body's hull points are turned by the yaw (no `rot`), so a body's box is in the
 * scene's axes. → { bodies, constraints }.
 */
export function lowerMachine(definition, entry, where = `unit ${entry.id}`) {
    const dyn = definition?.dynamics;
    if (!dyn || dyn.floating !== undefined)
        throw Error(`${where}: a machine that stands where it is put declares dynamics with no floating base`);
    const links = definition.links ?? [], byNode = new Map(links.map(l => [l.node, l])), own = new Map((dyn.bodies ?? []).map(b => [b.node, b]));
    const yaw = entry.yaw ?? 0, at0 = entry.at ?? [0, 0, 0], mm = p => p.map(v => v / 1000);
    const place = p => add(at0, yawed(yaw, p)).map(v => round(v));
    const carrier = node => { for (let l = byNode.get(node); l; l = byNode.get(l.parent))
        if (own.has(l.node))
            return l.node; return 'base'; };
    const centre = new Map([['base', [0, 0, 0]]]);
    const pieces = (hulls, c) => hulls.map(h => h.map(p => yawed(yaw, sub(mm(p), c)).map(v => round(v))));
    const shape = ps => ps.length === 1 ? { type: 'hull', points: ps[0] } : { type: 'hulls', pieces: ps };
    const bodies = [];
    if (dyn.base_hulls_mm?.length)
        bodies.push({ id: bodyId(entry.id, 'base'), type: 'fixed', shape: shape(pieces(dyn.base_hulls_mm, [0, 0, 0])), at: place([0, 0, 0]), friction: 0.6, unit: entry.id });
    for (const b of dyn.bodies ?? []) {
        if (!byNode.has(b.node))
            throw Error(`${where}: dynamics.bodies names ${b.node}, which is no link`);
        if (!(finite(b.mass_kg) && b.mass_kg > 0 && b.hulls_mm?.length))
            throw Error(`${where}: body ${b.node} needs mass_kg and hulls_mm`);
        const c = mm(b.com_mm);
        centre.set(b.node, c);
        bodies.push({ id: bodyId(entry.id, b.node), type: 'dynamic', shape: shape(pieces(b.hulls_mm, c)), at: place(c), mass: round(b.mass_kg, 1e4), friction: b.friction ?? 0.6, unit: entry.id });
    }
    const constraints = [];
    for (const l of links) {
        if (!l.joint || !own.has(l.node))
            continue;
        if (l.joint.type !== 'prismatic' && l.joint.type !== 'revolute')
            throw Error(`${where}: link ${l.node}: a ${l.joint.type} joint is not lowered (revolute and prismatic only)`);
        const dj = dyn.joints?.[l.joint.name];
        if (!dj)
            throw Error(`${where}: dynamics.joints names no joint ${l.joint.name}`);
        const parent = carrier(l.parent), o = mm(l.joint.origin_mm);
        if (parent === 'base' && !dyn.base_hulls_mm?.length)
            throw Error(`${where}: link ${l.node} hangs from a frame with no body (dynamics.base_hulls_mm)`);
        constraints.push({
            id: bodyId(entry.id, l.joint.name), type: l.joint.type, a: bodyId(entry.id, parent), b: bodyId(entry.id, l.node),
            anchor_a: yawed(yaw, sub(o, centre.get(parent))).map(v => round(v)), anchor_b: yawed(yaw, sub(o, centre.get(l.node))).map(v => round(v)),
            axis: yawed(yaw, unit(l.joint.axis)).map(v => round(v, 1e6)),
            ...(dj.continuous ? {} : { limits: dj.range_rad.map(v => round(v, 1e6)) }),
            motor: { target: 0, stiffness: round(dj.kp ?? 0, 1e3), damping: round(dj.kv ?? 0, 1e3) },
        });
    }
    return { bodies, constraints };
}
/**
 * A loose garment's cloth (`dynamics.look.loose[outfit]`): its rings about the body (each ring's radius every 1/n turn,
 * from its top down, mm in the definition's frame), placed as the look's shape puts its holder (`holds`), a cotton
 * fabric; its top ring held on that body, the rest hanging. It meets the person's pelvis, thighs and shins.
 */
function looseCloth(entry, lo, F, place, carried, clothSolver = 'vbd') {
    const useNedo = clothSolver === 'nedo';
    // Subdivide loose garment rings 2x vertically for NeDO so hanging folds have smooth vertical drape resolution.
    let rings = lo.rings;
    if (useNedo && rings.length >= 2) {
        const dense = [];
        for (let i = 0; i < rings.length; i++) {
            dense.push(rings[i]);
            if (i + 1 < rings.length) {
                dense.push({
                    z_mm: 0.5 * (rings[i].z_mm + rings[i + 1].z_mm),
                    radius_mm: rings[i].radius_mm.map((v, k) => 0.5 * (v + rings[i + 1].radius_mm[k])),
                });
            }
        }
        rings = dense;
    }
    const n = rings[0].radius_mm.length, verts = [], idx = [];
    for (const r of rings)
        for (let a = 0; a < n; a++) {
            const th = 2 * Math.PI * a / n, R = r.radius_mm[a];
            verts.push(...place(lo.holds, F.point(lo.holds, [(lo.centre_mm[0] + R * Math.cos(th)) / 1000, (lo.centre_mm[1] + R * Math.sin(th)) / 1000, r.z_mm / 1000])));
        }
    for (let r = 0; r + 1 < rings.length; r++)
        for (let a = 0; a < n; a++) {
            const i = r * n + a, j = r * n + (a + 1) % n, k = (r + 1) * n + (a + 1) % n, l = (r + 1) * n + a;
            idx.push(i, l, k, i, k, j);
        }
    const body = node => bodyId(entry.id, carried.get(node) ?? node);
    return {
        id: `${entry.id}-${lo.mesh.split(':').pop()}-cloth`, kind: 'cloth', radius: useNedo ? 0.018 : 0.025, damping: 0.35, friction: 0.3, ground: true,
        collide: [...new Set(['pelvis', 'thigh_l', 'thigh_r', 'shin_l', 'shin_r'].map(body))],
        cloth: useNedo
            ? {
                mesh: { vertices: verts, indices: idx },
                hold: [{ body: body(lo.holds), vertices: Array.from({ length: n }, (_, a) => a) }],
                fabric: { density: 0.22, stretch: 150, shear: 55, bend: 8e-4 },
                fold: 'fabric',
                solver: 'nedo',
                nedo: { iterations: 10, dat: true, step_hz: 60, query_radius: 0.025, body_contact_radius: 0.024, body_contact_stiffness: 5000 },
            }
            : { mesh: { vertices: verts, indices: idx }, hold: [{ body: body(lo.holds), vertices: Array.from({ length: n }, (_, a) => a) }], fabric: { density: 0.22, stretch: 150, shear: 60, bend: 0 }, fold: 'fabric', max_substeps: 4 },
        unit: entry.id, garment: lo.mesh,
    };
}
const scaled = (x, k) => ({ stiffness: round(x.stiffness * k, 1e3), damping: round(x.damping * k, 1e3), max_nm: round(x.max_nm * k, 1e3) });
/**
 * A body's inertia as the scene states it ({ principal, frame }: its principal moments, kg m², and the quaternion of
 * their axes in the body's frame) from a definition's tensor about the centre of mass, [ixx, iyy, izz, ixy, ixz, iyz]
 * in the model's axes, plus each joint's rotor (`armature`, kg m², about its axis) when one is given. Jacobi's method
 * on the symmetric 3 x 3; the axes are made right-handed.
 */
export function principalInertia([ixx, iyy, izz, ixy, ixz, iyz], extra = []) {
    const A = [[ixx, ixy, ixz], [ixy, iyy, iyz], [ixz, iyz, izz]];
    // A rotor is a disc on its axis: its inertia about the axis, and half that about each axis across it.
    for (const { axis, inertia } of extra)
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                A[i][j] += inertia * ((i === j ? 0.5 : 0) + 0.5 * axis[i] * axis[j]);
    const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
        const off = Math.abs(A[0][1]) + Math.abs(A[0][2]) + Math.abs(A[1][2]);
        if (off < 1e-14 * (Math.abs(A[0][0]) + Math.abs(A[1][1]) + Math.abs(A[2][2]) + 1e-30))
            break;
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
            if (Math.abs(A[p][q]) < 1e-30)
                continue;
            const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), c = Math.cos(th), sn = Math.sin(th);
            for (let k = 0; k < 3; k++) {
                const akp = A[k][p], akq = A[k][q];
                A[k][p] = c * akp - sn * akq;
                A[k][q] = sn * akp + c * akq;
            }
            for (let k = 0; k < 3; k++) {
                const apk = A[p][k], aqk = A[q][k];
                A[p][k] = c * apk - sn * aqk;
                A[q][k] = sn * apk + c * aqk;
            }
            for (let k = 0; k < 3; k++) {
                const vkp = V[k][p], vkq = V[k][q];
                V[k][p] = c * vkp - sn * vkq;
                V[k][q] = sn * vkp + c * vkq;
            }
        }
    }
    // Columns of V are the axes; a left-handed set turns its third axis round.
    const det = V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) - V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) + V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]);
    if (det < 0)
        for (let k = 0; k < 3; k++)
            V[k][2] = -V[k][2];
    const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = [V[0][0], V[0][1], V[0][2], V[1][0], V[1][1], V[1][2], V[2][0], V[2][1], V[2][2]];
    const tr = m00 + m11 + m22;
    let q;
    if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / S, (m02 - m20) / S, (m10 - m01) / S, 0.25 * S]; }
    else if (m00 > m11 && m00 > m22) { const S = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * S, (m01 + m10) / S, (m02 + m20) / S, (m21 - m12) / S]; }
    else if (m11 > m22) { const S = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / S, 0.25 * S, (m12 + m21) / S, (m02 - m20) / S]; }
    else { const S = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / S, (m12 + m21) / S, 0.25 * S, (m10 - m01) / S]; }
    const n = Math.hypot(...q);
    return { principal: [A[0][0], A[1][1], A[2][2]].map(x => Math.max(x, 1e-9)), frame: q.map(x => x / n) };
}
/**
 * Long hair's strands (`dynamics.look.strands[style]`: each a line of nodes from the nape down through a lock, mm in
 * the definition's frame), placed as the look's shape puts the head and the back, a rod of hair's light, limp law;
 * each strand's first node pinned to the head where it hangs from, the rest swinging; meeting the person's upper arms.
 */
function hairStrands(entry, hs, style, F, place, carried, centre) {
    const head = carried.get(hs.holds) ?? hs.holds, hc = centre.get(head);
    const strands = hs.strands_mm.map(st => st.map((q, i) => { const node = i === 0 ? hs.holds : 'chest'; return place(node, F.point(node, q.map(v => v / 1000))); }));
    const attach = [];
    let n = 0;
    for (const st of hs.strands_mm) {
        // The pin in the head's frame: where the nape node is, from the head's centre (the body's axes are the model's,
        // turned with it by the yaw).
        const w = F.point(hs.holds, st[0].map(v => v / 1000));
        attach.push({ node: n, hold: 'pin', body: bodyId(entry.id, head), at: [w[0] - hc[0], w[1] - hc[1], w[2] - hc[2]].map(v => round(v)) });
        n += st.length;
    }
    const body = node => bodyId(entry.id, carried.get(node) ?? node);
    return {
        id: `${entry.id}-hair`, kind: 'rod', damping: 0.3, ground: false,
        // It meets the upper arms only: the torso's hull is convex and stands off the back, and hair that met it hung out
        // behind the person as if blown.
        collide: [...new Set(['upper_arm_l', 'upper_arm_r'].map(body))],
        rod: { strands, section: { d: 0.02 }, law: { density: 0.02, stretch: 200, bend: 2e-5, twist: 1e-5 }, attach, substeps: 8, strand_contact: false },
        unit: entry.id, garment: `hair:${style}`, holds: hs.holds,
    };
}
/** A look drawn from the definition's `palette` by a hash of `id` (FNV-1a): a body, a height about its body's, its macros, its hair, outfit and footwear, colours. */
export function variedLook(d, id, bodyOverride = null) {
    let h = 2166136261;
    for (const ch of String(id))
        h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    const pick = list => { h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; return list?.length ? list[h % list.length] : undefined; };
    const P = d.palette ?? {}, body = bodyOverride ?? pick(d.bodies ?? []), heights = P.height_m?.[body] ?? [d.stature_m];
    const out = { body, height_m: pick(heights) };
    for (const k of ['age_years', 'weight', 'muscle', 'proportions', 'skin', 'hair', 'footwear', 'ethnicity'])
        if (P[k]?.length)
            out[k] = pick(P[k]);
    for (const k of ['hair_style', 'outfit'])
        if (P[k]?.[body]?.length)
            out[k] = pick(P[k][body]);
    return out;
}
/**
 * A scene with every robot of bodies placed: each `robots` entry whose definition floats becomes its bodies and
 * constraints (lowerBodyRobot), and leaves `robots`. `devices`: { <ref>: definition } (sim-devices.js sceneDevices).
 * Idempotent: a scene already placed has no such entry. → { scene, people: [{ id, device, definition, look, at, yaw,
 * carried, cloths: [{ id, garment, vertices (its rings at rest, metres), around }] }] } — what a view needs to draw each one as its model, its loose garments where
 * their cloth is.
 */
export function placeBodyRobots(scene, devices = {}) {
    const people = [], extra = { bodies: [], constraints: [], particles: [], batteries: [], faces: [], holds: [], systems: [], policies: [], minds: [], muscles: [] }, robots = [];
    const existingSystemIds = new Set((scene.systems ?? []).map(y => y?.id));
    const allPolicies = [...(scene.policies ?? [])];
    // A rider (`seat`) is placed after what it rides, in its seat.
    const entries = [...(scene.robots ?? []).filter(r => !r.seat), ...(scene.robots ?? []).filter(r => r.seat)];
    for (const e of entries) {
        const def = devices[e.device], r = e.seat && def && floatingDynamics(def) ? seated(e, def, [...(scene.bodies ?? []), ...extra.bodies], extra.holds) : e;
        if (!def || !floatingDynamics(def)) {
            if (r.look !== undefined)
                throw Error(`robot ${r.id}: a look belongs to a robot of bodies (its definition's base floats)`);
            if (r.ghost !== undefined)
                throw Error(`robot ${r.id}: ghost belongs to a robot of bodies (a person: its definition's base floats)`);
            if (r.seat !== undefined)
                throw Error(`robot ${r.id}: a seat belongs to a robot of bodies (a person: its definition's base floats)`);
            if (def) {
                const sys = lowerDeviceSystems(def, r, existingSystemIds);
                extra.systems.push(...sys);
                const pol = lowerDeviceBehavior(def, r, allPolicies);
                if (pol) {
                    extra.policies.push(pol);
                    allPolicies.push(pol);
                }
            }
            robots.push(r);
            continue;
        }
        const low = lowerBodyRobot(def, r);
        extra.bodies.push(...low.bodies);
        extra.constraints.push(...low.constraints);
        // Its battery (a channel's `battery`: the pack its motors draw from), unless the scene declares one for it.
        const pack = (def.channels ?? []).find(c => c?.battery)?.battery;
        if (pack && !(scene.batteries ?? []).some(b => b.unit === r.id))
            extra.batteries.push({ id: `${r.id}-battery`, unit: r.id, ...Object.fromEntries(Object.entries(pack).filter(([k]) => k !== 'source')), soc: r.soc ?? 100 });
        // A loose garment's cloth is a particle set of the scene; a view draws its garment where its particles are.
        extra.particles.push(...low.particles.map(({ unit: _, garment: __, holds: ___, ...p }) => p));
        // Its face: the units of its expression the definition's model moves (`dynamics.look.faces`).
        const faces = floatingDynamics(def).look?.faces;
        if (faces?.length)
            extra.faces.push({ unit: r.id, names: faces });
        // Device-brought internal systems (ODE/reaction/network, plus human physiology when declared).
        extra.systems.push(...lowerDeviceSystems(def, r, existingSystemIds));
        // Device-brought default behavior policy (skipped if scene already drives this unit or entry.behavior === false).
        const pol = lowerDeviceBehavior(def, r, allPolicies);
        if (pol) {
            extra.policies.push(pol);
            allPolicies.push(pol);
        }
        // Parameterizable mind (personality, emotions, beliefs, thoughts, gaze).
        const wantsMind = r.mind !== false && (r.mind !== undefined || def.mind !== undefined);
        const mind = wantsMind ? resolveMind(def.mind, r.mind) : null;
        if (mind && !(scene.minds ?? []).some(m => m.unit === r.id))
            extra.minds.push({ unit: r.id, ...mind });
        // Physiological Hill-type joint muscle actuators.
        const muscles = resolveMuscles(def.muscles, r.muscles, low.look?.muscle ?? 0.5);
        if (muscles && !(scene.muscles ?? []).some(m => m.unit === r.id))
            extra.muscles.push({ unit: r.id, ...muscles, joints: low.jointMaxTorques });
        const bind = low.restParticles ?? low.particles;
        people.push({ id: r.id, device: r.device, definition: def, look: low.look, at: r.at ?? [0, 0, 0], yaw: r.yaw ?? 0, ...(r.ghost ? { ghost: true } : {}), ...(low.rest ? { rest: low.rest } : {}), ...(mind ? { mind } : {}), ...(muscles ? { muscles } : {}), carried: low.carried, cloths: bind.filter(p => p.kind === 'cloth').map(p => ({ id: p.id, garment: p.garment, vertices: p.cloth.mesh.vertices, around: p.cloth.hold[0].vertices.length })), strands: bind.filter(p => p.kind === 'rod').map(p => ({ id: p.id, garment: p.garment, holds: p.holds, strands: p.rod.strands })) });
    }
    const hasLowered = people.length || extra.systems.length || extra.policies.length;
    if (!hasLowered)
        return { scene, people };
    const { robots: _, ...rest } = scene;
    const batteries = [...(scene.batteries ?? []), ...extra.batteries], holds = [...(scene.holds ?? []), ...extra.holds];
    const systems = [...(scene.systems ?? []), ...extra.systems], policies = [...(scene.policies ?? []), ...extra.policies];
    const minds = [...(scene.minds ?? []), ...extra.minds], muscles = [...(scene.muscles ?? []), ...extra.muscles];
    return { scene: { ...rest, ...(robots.length ? { robots } : {}), bodies: [...(scene.bodies ?? []), ...extra.bodies], constraints: [...(scene.constraints ?? []), ...extra.constraints], ...(extra.particles.length || scene.particles ? { particles: [...(scene.particles ?? []), ...extra.particles] } : {}), ...(extra.faces.length || scene.faces ? { faces: [...(scene.faces ?? []), ...extra.faces] } : {}), ...(batteries.length ? { batteries } : {}), ...(holds.length ? { holds } : {}), ...(systems.length ? { systems } : {}), ...(policies.length ? { policies } : {}), ...(minds.length ? { minds } : {}), ...(muscles.length ? { muscles } : {}) }, people };
}

/**
 * A person placed in a seat (a robot entry's `seat: { by, at, in?, standing? }`; its own `at` is where a design draws it
 * before its scene runs): its pelvis's centre at `at`, a point in the frame of the body `in` (a vehicle's chassis,
 * about its centre), else of `by` (the vehicle's seat or platform), facing the way that body faces (or its own `yaw`),
 * and held by `by` there from the start by a fixed ride hold (the scene's `holds`, as a seat belt holds a driver;
 * `standing`: on a stand-up truck's platform). It does not climb in: a person moves only by its joints' torques, and
 * none of its controllers climbs yet (docs/next/sim-people.md § getting on and off a vehicle). → the entry placed.
 */
function seated(r, def, bodies, holds) {
    const by = bodies.find(b => b.id === (r.seat.in ?? r.seat.by)), at = r.seat.at;
    if (!by || !bodies.some(b => b.id === r.seat.by))
        throw Error(`robot ${r.id}: its seat is on ${by ? r.seat.by : r.seat.in ?? r.seat.by}, which is no body placed before it`);
    if (!(Array.isArray(at) && at.length === 3 && at.every(finite)))
        throw Error(`robot ${r.id}: its seat's at is [x, y, z] (m), in the frame of ${r.seat.by}`);
    const q = by.rot ?? [0, 0, 0, 1], rot = v => { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; };
    const f = rot([1, 0, 0]), yaw = r.yaw ?? Math.atan2(f[1], f[0]), hips = add(by.at, rot(at));
    // Where its pelvis stands from its placement, at its yaw: placed at the origin once.
    const pelvis = lowerBodyRobot(def, { ...r, seat: undefined, at: [0, 0, 0], yaw }).bodies.find(b => b.id === bodyId(r.id, dynamicsOf(def).floating)).at;
    holds.push({ by: r.seat.by, body: bodyId(r.id, dynamicsOf(def).floating), kind: 'fixed', ride: true, within: 1, ...(r.seat.standing ? { standing: true } : {}) });
    const { seat: _, ...rest } = r;
    return { ...rest, at: sub(hips, pelvis).map(v => round(v)), yaw: round(yaw, 1e6) };
}
const dynamicsOf = floatingDynamics;

/** The units of bodies of a scene: each `unit` its bodies name, with its bodies' and its constraints' ids. */
export function bodyUnits(scene) {
    const out = new Map();
    for (const b of scene?.bodies ?? [])
        if (b.unit && b.nodes)
            (out.get(b.unit) ?? out.set(b.unit, { bodies: new Set(), constraints: new Set() }).get(b.unit)).bodies.add(b.id);
    for (const c of scene?.constraints ?? [])
        for (const u of out.values())
            if (u.bodies.has(c.a) && u.bodies.has(c.b))
                for (const id of [c.id, ...(c.dofs ?? []).map(d => d.id)])
                    u.constraints.add(id);
    return out;
}
