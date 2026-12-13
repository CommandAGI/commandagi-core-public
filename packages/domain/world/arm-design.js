/**
 * An arm-design study (docs/formats.md § an arm-design study): a sweep over an arm definition's link lengths and
 * offsets, each variant scored on a declared target workspace. Pure: the definition's document in, numbers out.
 *
 * A variant is the definition with each `<vary>` set to one of its values: one component (`axis`) of the vector its
 * `field` names (VARY_FIELDS): `origin_mm` of the chain link that ends at `joint` (the upper arm of the SO-101 ends at
 * elbow_flex; the field when none is named), `offset_mm` of that link (where the joint's frame stands off its axis), or
 * the kinematics' `tip_mm` (the tool point, in the last joint's frame: the tool's length). The sweep is every
 * combination, in the order the study lists its `<vary>`s. A link whose body names its part (`dynamics.links[].cad`, a
 * `.3d.tsx` with the far joint's origin as parameters) has its body read from that part at the variant's lengths: the
 * caller builds it with the 3D kernel (cadLinks says what to build, cadBody makes the body of what the kernel answers).
 * Any other link an `origin_mm` lengthens, and the last body a `tip_mm` moves, have their body stretched with the
 * length (stretchedBody); an offset changes no body. Each variant is scored by the chain's own kinematics and statics (./sim-robots.js
 * `forward`, `inverse`, `loads`, `positionJacobian`); nothing here is a second solver:
 *   - coverage: the fraction of the workspace's grid points the tool point reaches (inverse within REACH_MM, from
 *     several seeds) at a pose whose collision pieces meet neither the table, the base (`dynamics.base_hulls_mm`), the
 *     study's `<obstacle>`s nor each other, and the volume they stand for (reached points × step³);
 *   - manipulability.min: the least, over the reached points, of the geometric mean of the tool Jacobian's three
 *     singular values ((det J·Jᵀ)^(1/6), mm/rad) at the most manipulable pose found: how far the arm stays from a
 *     singularity where it must work;
 *   - torque.ratio: the greatest, over the reached points and the joints, of the static torque gravity puts on a joint
 *     with the payload at the tool point, over that joint's `max_torque_nm` in the definition;
 *   - torque.dynamic: the greatest torque a joint needs along a trajectory through the reached poses at the servos'
 *     rated speeds (armTrajectory), over its rated torque. The runner steps the best variant's trajectory in the
 *     engine, to say whether its servos follow it.
 * A simulated ranking is a ranking of the declared model. It is not physical evidence (docs/formats.md § an arm-design
 * study says what it leaves out).
 */
import { checkRecord } from './studies.js';
import { hullDistance } from './clearance.js';
import { forward, homeJoints, inverse, loads, placement, positionJacobian, robotModel } from './sim-robots.js';
import { convexDecomposition, convexHull } from './convex.js';

export const ARM_DESIGN = 'arm-design';
/** Millimetres, kilograms, seconds (torques in N·m, gravity in m/s²). */
export const ARM_DESIGN_UNITS = 'mm-kg-s';
/** What a criterion or an objective may read, its unit, and which side of its limit passes. */
export const ARM_QUANTITIES = Object.freeze({
    coverage: Object.freeze({ unit: 'fraction of the workspace', passes: 'least' }),
    'manipulability.min': Object.freeze({ unit: 'mm/rad', passes: 'least' }),
    'torque.ratio': Object.freeze({ unit: 'of the rated torque', passes: 'most' }),
    'torque.dynamic': Object.freeze({ unit: 'of the rated torque', passes: 'most' }),
});
/** The table is the plane z = 0 of the definition's model frame, where its base stands: no collision piece goes below it. */
export const TABLE_Z_MM = 0;
/** The seeds each point is solved from besides the previous point's pose and the home: Halton points of the joint ranges. */
export const SPREAD_SEEDS = 6;
/** The trajectory's time step (s): short enough that the servos step once per step (sim-robots.js substepsFor). */
export const TRAJECTORY_DT = 0.001;
/**
 * The time a trajectory takes a joint to its rated speed (s): a definition declares no acceleration, so a joint
 * accelerates at most at its `max_velocity_rad_s` / RAMP_S.
 */
export const RAMP_S = 0.2;
/** Two poses whose manipulability differs by less than this fraction are as manipulable. */
const TIE = 0.005;
/** A grid point is reached when the inverse kinematics puts the tool point within this many millimetres of it. */
export const REACH_MM = 1;
/** The tool point follows a trajectory in the engine when it stays within this many millimetres of it. */
export const TRACK_MM = 5;
/** With `<workspace down>`, the tool's z axis must point within 3° of straight down (a pick from above), as a goal by tool point holds it. */
export const DOWN_RAD = 3 * Math.PI / 180;
/** The most grid points a workspace may hold: a sweep is variants × points inverse solves. */
export const MAX_POINTS = 20000;
/** The most variants a sweep may hold. */
export const MAX_VARIANTS = 200;
const AXES = ['x', 'y', 'z'];
/** The most `<obstacle>`s a study may declare: each is checked against every link of every solved pose. */
export const MAX_OBSTACLES = 20;
/**
 * An `<obstacle>`'s boxes (mm, the model frame): one solid box from `min` to `max` (a fixture, a wall), or with `wall`
 * a bin open at its top: a floor and four walls `wall` mm thick inside that box. → [{ min, max }].
 */
export function obstacleBoxes({ min, max, wall }) {
    if (!finite(wall))
        return [{ min, max }];
    const [x0, y0, z0] = min, [x1, y1, z1] = max, w = wall;
    return [
        { min: [x0, y0, z0], max: [x1, y1, z0 + w] },
        { min: [x0, y0, z0], max: [x0 + w, y1, z1] },
        { min: [x1 - w, y0, z0], max: [x1, y1, z1] },
        { min: [x0, y0, z0], max: [x1, y0 + w, z1] },
        { min: [x0, y1 - w, z0], max: [x1, y1, z1] },
    ];
}
/** The study's obstacles as collision pieces (mm, the model frame): [{ id, points (a box's 8 corners), c, r }]. */
export function obstaclePieces(obstacles = []) {
    return obstacles.flatMap(o => obstacleBoxes(o).map(({ min, max }) => {
        const points = [0, 1, 2, 3, 4, 5, 6, 7].map(k => [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);
        const c = [0, 1, 2].map(i => (min[i] + max[i]) / 2);
        return { id: o.id, points, c, r: Math.hypot(...[0, 1, 2].map(i => (max[i] - min[i]) / 2)) };
    }));
}
/** What a `<vary field>` may set: a chain link's origin or offset (by its `joint`), or the tool point. */
export const VARY_FIELDS = Object.freeze(['origin_mm', 'offset_mm', 'tip_mm']);
/** The field a `<vary>` sets: `origin_mm` when it names none. */
export const varyField = v => v?.field ?? 'origin_mm';
/** What holds the vector a `<vary>` sets in a kinematics (the link that ends at its joint, or the kinematics for tip_mm), or null. */
const holderOf = (kinematics, v) => varyField(v) === 'tip_mm' ? kinematics : (kinematics?.links ?? []).find(l => l.joint === v.joint) ?? null;
/** What a `<vary>` sets, in words: "elbow_flex origin x", "wrist_flex offset y", "tip z". */
export const varyPlace = v => varyField(v) === 'tip_mm' ? `tip ${v.axis}` : `${v.joint} ${varyField(v) === 'offset_mm' ? 'offset' : 'origin'} ${v.axis}`;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
const round = (x, d = 4) => finite(x) ? Number(x.toFixed(d)) : null;

/** The kinematics channel of a definition (the chain form: kinematics and dynamics on one channel), or null. */
export const armChannel = definition => (definition?.channels ?? []).find(c => c?.kinematics && c?.dynamics) ?? null;

/** The workspace's grid points (mm, the definition's model frame): every `step` from `min` to `max`, both ends kept. */
export function workspacePoints({ min, max, step }) {
    const axis = i => { const n = Math.floor((max[i] - min[i]) / step + 1e-9); return Array.from({ length: n + 1 }, (_, k) => min[i] + k * step); };
    const [xs, ys, zs] = [0, 1, 2].map(axis), out = [];
    for (const x of xs)
        for (const y of ys)
            for (const z of zs)
                out.push([x, y, z]);
    return out;
}

/** Every combination of the study's `<vary>` values, the first `<vary>` slowest → [{ id: v1…, values: { <vary id>: mm } }]. */
export function armVariants(study) {
    let combos = [{}];
    for (const v of study.vary ?? [])
        combos = combos.flatMap(c => v.values.map(x => ({ ...c, [v.id]: x })));
    return combos.map((values, i) => ({ id: `v${i + 1}`, values }));
}

/** The values the definition holds now for each `<vary>` ({ <vary id>: mm }). */
export function writtenValues(definition, study) {
    const k = armChannel(definition)?.kinematics;
    // An offset or a tip the definition does not write is [0, 0, 0] (sim-robots.js reads it so).
    return Object.fromEntries((study.vary ?? []).map(v => { const h = holderOf(k, v), f = varyField(v); return [v.id, (h?.[f] ?? (h && f !== 'origin_mm' ? [0, 0, 0] : undefined))?.[AXES.indexOf(v.axis)]]; }));
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sig = (x, d = 6) => x === 0 ? 0 : Number(x.toPrecision(d));
/**
 * A link's body stretched with its length: the link from its joint to the next joint's origin goes from `from` to `to`
 * (mm, in the link's frame). A point at the near joint stays, a point at the far joint moves with it, and a point
 * between moves in proportion (p + (to − from)·t, t = p·from/|from|² kept in 0..1), so the link's section stays as it
 * is. The mass (and the CAD volume) scale with the length, |to|/|from|: the link is taken as material along its length,
 * which also stretches a servo it carries (an overstatement of the change). The centre moves as its point does; the
 * second moments about it go through the same map (A·S·Aᵀ, A = I + (to − from)·fromᵀ/|from|²) and the mass ratio, and
 * the inertia is written back from them. `body`: a `dynamics.links[]` entry → a new one, rounded as the file writes it.
 */
export function stretchedBody(body, from, to) {
    const L2 = dot3(from, from), d = [0, 1, 2].map(i => to[i] - from[i]), mu = Math.sqrt(dot3(to, to) / L2);
    const move = p => { const t = Math.min(1, Math.max(0, dot3(p, from) / L2)); return p.map((x, i) => x + d[i] * t); };
    const A = [0, 1, 2].map(r => [0, 1, 2].map(c => (r === c ? 1 : 0) + d[r] * from[c] / L2));
    const [ixx, iyy, izz, ixy, ixz, iyz] = body.inertia_kg_m2, I = [[ixx, ixy, ixz], [ixy, iyy, iyz], [ixz, iyz, izz]], half = (ixx + iyy + izz) / 2;
    const S = I.map((row, r) => row.map((x, c) => (r === c ? half : 0) - x));
    const AS = A.map(row => [0, 1, 2].map(c => row.reduce((x, a, k) => x + a * S[k][c], 0)));
    const S2 = AS.map(row => [0, 1, 2].map(c => mu * row.reduce((x, a, k) => x + a * A[c][k], 0)));
    const t2 = S2[0][0] + S2[1][1] + S2[2][2], I2 = S2.map((row, r) => row.map((x, c) => (r === c ? t2 : 0) - x));
    return {
        ...body, mass_kg: sig(body.mass_kg * mu), com_mm: move(body.com_mm).map(x => round(x)),
        inertia_kg_m2: [I2[0][0], I2[1][1], I2[2][2], I2[0][1], I2[0][2], I2[1][2]].map(x => sig(x)),
        ...(finite(body.cad_volume_mm3) ? { cad_volume_mm3: round(body.cad_volume_mm3 * mu, 1) } : {}),
        ...(Array.isArray(body.hulls_mm) ? { hulls_mm: body.hulls_mm.map(h => h.map(p => move(p).map(x => round(x, 2)))) } : {}),
    };
}

/**
 * The parameters a link's part declares for what its length follows (docs/formats.md § a link read from CAD): the
 * origin of the joint at its far end, in the link's own frame (`origin_x`, `origin_y`, `origin_z`: that joint's
 * `origin_mm`), and, on the last body of the chain, the tool point (`tip_x`, `tip_y`, `tip_z`: the kinematics' `tip_mm`).
 */
export const CAD_PARAMETERS = Object.freeze({ origin_mm: Object.freeze(['origin_x', 'origin_y', 'origin_z']), tip_mm: Object.freeze(['tip_x', 'tip_y', 'tip_z']) });

/**
 * What a definition's links read from CAD need built for one variant: each dynamics link with a `cad` (a ref from the
 * definition's folder to its part), and the values of the parameters its length follows in `doc` (the variant's
 * definition, variantDefinition's): CAD_PARAMETERS of the far joint's `origin_mm`, and of `tip_mm` for the last body.
 * `varied`: the parameters a `<vary>` of the study moves (they must be the part's). → [{ after, cad, values, varied }].
 */
export function cadLinks(doc, study = { vary: [] }) {
    const channel = armChannel(doc), links = channel?.kinematics?.links ?? [];
    const varies = (field, joint) => (study.vary ?? []).filter(v => varyField(v) === field && (field === 'tip_mm' || v.joint === joint)).map(v => CAD_PARAMETERS[field][AXES.indexOf(v.axis)]);
    return (channel?.dynamics?.links ?? []).filter(b => typeof b.cad === 'string' && b.cad).map(b => {
        const k = links.findIndex(l => l.joint === b.after), next = links[k + 1];
        if (k < 0)
            throw Error(`dynamics.links (after ${b.after}) reads its body from ${b.cad}, but ${b.after} is no joint of the chain`);
        const [field, vector, joint] = next ? ['origin_mm', next.origin_mm, next.joint] : ['tip_mm', channel.kinematics.tip_mm ?? [0, 0, 0], null];
        return { after: b.after, cad: b.cad, values: Object.fromEntries(CAD_PARAMETERS[field].map((name, i) => [name, vector[i]])), varied: varies(field, joint) };
    });
}

/** At most `k` of `points`, the first the farthest from their centre, then each the farthest from those chosen. */
function farthestPoints(points, k) {
    if (points.length <= k)
        return points;
    const c = [0, 1, 2].map(i => points.reduce((s, p) => s + p[i], 0) / points.length);
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    const near = points.map(p => d2(p, c)), chosen = [];
    let first = near.indexOf(Math.max(...near));
    const best = points.map(() => Infinity);
    for (let n = 0; n < k; n++) {
        chosen.push(points[first]);
        let far = -1, at = -1;
        for (let i = 0; i < points.length; i++) {
            best[i] = Math.min(best[i], d2(points[i], points[first]));
            if (best[i] > far) {
                far = best[i];
                at = i;
            }
        }
        first = at;
    }
    return chosen;
}
/** The most vertices a collision piece keeps (farthest first), as the definitions' imported pieces keep (robot_dynamics.py). */
export const HULL_POINTS = 24;
/** The most convex pieces one body of a link's part is cut into. */
export const CAD_PIECES = 12;
/**
 * A link's body (a `dynamics.links[]` entry) from what the 3D kernel answers of its part (docs/formats.md § a link read
 * from CAD): `bodies`, each { id, grams (its mass: volume × its material's density, or the part's declared mass),
 * volume (mm³), centre (mm), inertia (row-major 3 × 3 about its centre at a density of 1, mm⁵), positions and indices
 * (its triangles, mm) }, all in the link's frame. The mass is their sum; the centre their mass-weighted mean; the inertia
 * each one's at its own density (grams / volume) moved to the link's centre (parallel axes), in kg·m²; the collision
 * pieces each body's triangles cut into convex pieces (convex.js convexDecomposition, at most CAD_PIECES a body, each at
 * most HULL_POINTS of its hull's vertices, farthest first); `cad_volume_mm3` their volumes' sum. A body with no mass is
 * refused by name. → { after, cad, mass_kg, com_mm, inertia_kg_m2, hulls_mm, cad_volume_mm3 }, rounded as the file
 * writes it.
 */
export function cadBody(bodies, { after, cad }) {
    if (!bodies.length)
        throw Error(`${cad} built no body`);
    for (const b of bodies)
        if (!(finite(b.grams) && b.grams > 0 && finite(b.volume) && b.volume > 0))
            throw Error(`${cad}: body ${b.id} has no mass${b.noMass ? ` (${b.noMass})` : ''}: give it an engineering material or a declared mass`);
    const mass = bodies.reduce((s, b) => s + b.grams, 0) / 1000;
    const com = [0, 1, 2].map(i => bodies.reduce((s, b) => s + b.grams * b.centre[i], 0) / (mass * 1000));
    const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const b of bodies) {
        // kg/mm³ times mm⁵ is kg·mm²; the move to the link's centre is m (|d|² δ − d dᵀ); kg·mm² is 1e-6 kg·m².
        const rho = b.grams / 1000 / b.volume, m = b.grams / 1000, d = [0, 1, 2].map(i => b.centre[i] - com[i]), dd = dot3(d, d);
        for (let r = 0; r < 3; r++)
            for (let c = 0; c < 3; c++)
                I[3 * r + c] += (rho * b.inertia[3 * r + c] + m * ((r === c ? dd : 0) - d[r] * d[c])) * 1e-6;
    }
    const hulls = bodies.flatMap(b => {
        const { pieces } = convexDecomposition(b.positions, b.indices, { maxPieces: CAD_PIECES });
        return pieces.map(p => farthestPoints(convexHull(p.flat())?.points ?? p, HULL_POINTS).map(q => q.map(x => round(x, 2) || 0)));
    });
    return {
        after, cad, mass_kg: sig(mass), com_mm: com.map(x => round(x) || 0),
        inertia_kg_m2: [I[0], I[4], I[8], I[1], I[2], I[5]].map(x => sig(x) || 0),
        hulls_mm: hulls, cad_volume_mm3: round(bodies.reduce((s, b) => s + b.volume, 0), 1),
    };
}

/**
 * A link's part (`cad`, a ref from the definition `file`'s folder) as a path in the study's folder: the definition is
 * `file` there. A part outside that folder (an address, a path above it) is refused.
 */
export function linkPartPath(file, cad) {
    const parts = [];
    for (const s of [...file.split('/').slice(0, -1), ...cad.split('/')]) {
        if (s === '..' && parts.length && parts[parts.length - 1] !== '..')
            parts.pop();
        else if (s && s !== '.')
            parts.push(s);
    }
    const at = parts.join('/');
    if (cad.includes('://') || cad.startsWith('/') || at.startsWith('../') || at === '..')
        throw Error(`${file}: a link's part (${cad}) is a path in the study's folder`);
    return at;
}

/**
 * The document the 3D kernel builds for a link's part at a variant's lengths: `graph` (what the part's code declares)
 * with each of `values` that the part declares as a parameter (an `input` node) set. The command line and the study
 * mode build the same text, so their kernels answer the same bodies. → { docText, parameters (the names it declares) }.
 */
export function linkPartDoc(graph, values) {
    const g = structuredClone(graph), parameters = Object.values(g.nodes ?? {}).filter(n => n.type === 'input').map(n => n.id);
    for (const [k, x] of Object.entries(values))
        if (g.nodes[k]?.type === 'input')
            g.nodes[k].inputs.value = x;
    return { docText: JSON.stringify(g), parameters };
}

const fromBase64 = (s, Type) => new Type(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer);
/**
 * The bodies of a link's part (`at`, built at `values`) from the 3D kernel's `observe` answer ({ observation, meshes }),
 * as cadBody takes them. A build in which a feature failed is refused by name.
 * → [{ id, grams, noMass, volume, centre, inertia, positions, indices }].
 */
export function linkPartBodies(at, values, answer) {
    const { observation, meshes = [] } = answer ?? {};
    const failed = Object.entries(observation?.errors ?? {});
    if (!observation || failed.length)
        throw Error(`${at} at ${JSON.stringify(values)} did not build: ${failed.map(([f, why]) => `${f}: ${why}`).join('; ') || 'no observation'}`);
    const mesh = new Map(meshes.map(m => [m.id, m]));
    return observation.bodies.map(b => {
        const m = mesh.get(b.id);
        if (!m)
            throw Error(`${at}: the 3D kernel gave no triangles of body ${b.id}`);
        if (!b.mass.inertia)
            throw Error(`${at}: body ${b.id} has no matrix of inertia (${b.mass.noInertia ?? 'not a solid'})`);
        return { id: b.id, grams: b.mass.grams, noMass: b.mass.noMass, volume: b.mass.volume, centre: b.mass.centerOfMass, inertia: b.mass.inertia, positions: fromBase64(m.positions, Float32Array), indices: fromBase64(m.indices, Uint32Array) };
    });
}

/**
 * The text whose content id is the machine an arm-design study varies (`inputs.part`): the definition's text and, when
 * its links name their parts, each part's text (by its path in the study's folder, sorted), one per line. The planner
 * reruns the study when one changes. `read(path)` → a file's text in the study's folder.
 */
export async function armMachineText(file, text, definition, read) {
    const parts = [...new Set(cadLinks(definition).map(c => linkPartPath(file, c.cad)))].sort();
    return [text, ...await Promise.all(parts.map(p => read(p)))].join('\n');
}

/**
 * The bodies a study's `<vary>`s change (by the joint each comes after): the body each varied `origin_mm` lengthens and
 * the last body when a `tip_mm` is varied. → [after].
 */
export function variedBodies(definition, study) {
    const links = armChannel(definition)?.kinematics?.links ?? [], out = new Set();
    for (const v of study.vary ?? []) {
        const k = links.findIndex(l => l.joint === v.joint);
        const carrier = varyField(v) === 'tip_mm' ? links[links.length - 1]?.joint : varyField(v) === 'origin_mm' && k > 0 ? links[k - 1].joint : null;
        if (carrier && (armChannel(definition).dynamics.links ?? []).some(b => b.after === carrier))
            out.add(carrier);
    }
    return [...out];
}

/**
 * A variant's bodies from the parts a sweep read (its `checks.json` `links`: [{ after, cad, values, body }]): for each
 * of `reads` (cadLinks of the variant's definition) the body read at its values. → { <after>: body }; throws when the
 * sweep read none at those values.
 */
export function sweepBodies(reads, links) {
    return Object.fromEntries(reads.map(r => {
        const hit = links.find(l => l.after === r.after && l.cad === r.cad && Object.entries(r.values).every(([k, x]) => l.values[k] === x));
        if (!hit)
            throw Error(`the sweep read no ${r.cad} at ${JSON.stringify(r.values)}`);
        return [r.after, hit.body];
    }));
}

/**
 * The definition with a variant's values written into its chain (a copy). The body of each link a `<vary>` of
 * `origin_mm` lengthens (the dynamics link after the joint before the varied one), and the chain's last body when a
 * `tip_mm` moves the tool point, is `bodies[after]` when the caller read it from the link's part (cadLinks, cadBody),
 * else stretched to its new length (stretchedBody). `run`: a ref to the run that chose it, kept on each varied link and
 * changed body, and on the kinematics for a varied tip (`run`, as a calibration's joint keeps the run that measured
 * it); null takes their `run` away (values no run chose); absent leaves it as it is.
 */
export function variantDefinition(definition, study, values, { run, bodies = {} } = {}) {
    const doc = structuredClone(definition), channel = armChannel(doc), links = channel.kinematics.links;
    const before = new Map(), marked = new Set(), changed = new Set();
    for (const v of study.vary ?? []) {
        const holder = holderOf(channel.kinematics, v), field = varyField(v);
        if ((field === 'origin_mm' || field === 'tip_mm') && !before.has(holder))
            before.set(holder, [...(holder[field] ?? [0, 0, 0])]);
        holder[field] = (holder[field] ?? [0, 0, 0]).map((x, i) => i === AXES.indexOf(v.axis) ? values[v.id] : x);
        marked.add(holder);
    }
    const mark = o => { if (typeof run === 'string')
        o.run = run;
    else if (run === null)
        delete o.run; };
    for (const o of marked)
        if (!before.has(o))
            mark(o);
    for (const [holder, from] of before) {
        mark(holder);
        // The body a link's origin lengthens is the one after the joint before it; the tool point's is the last joint's.
        const tip = holder === channel.kinematics, k = links.indexOf(holder);
        const carrier = tip ? links[links.length - 1].joint : k > 0 ? links[k - 1].joint : null, to = tip ? holder.tip_mm : holder.origin_mm;
        const at = (channel.dynamics.links ?? []).findIndex(b => b.after === carrier);
        if (at < 0)
            continue;
        if (bodies[carrier])
            channel.dynamics.links[at] = { ...bodies[carrier], after: carrier };
        else if (!from.every((x, i) => x === to[i]) && dot3(from, from) > 0)
            channel.dynamics.links[at] = stretchedBody(channel.dynamics.links[at], from, to);
        mark(channel.dynamics.links[at]);
        changed.add(carrier);
    }
    // A link read from CAD whose length no `<vary>` moves is read at its written length all the same: its part is the body.
    for (const [after, body] of Object.entries(bodies)) {
        const at = (channel.dynamics.links ?? []).findIndex(b => b.after === after);
        if (at >= 0 && !changed.has(after))
            channel.dynamics.links[at] = { ...body, after, ...(channel.dynamics.links[at].run ? { run: channel.dynamics.links[at].run } : {}) };
    }
    return doc;
}

/**
 * What an arm-design study lacks before it runs (the runner's refusal, `study check`). `definition`: the document its
 * part declares, when the caller has read it: the varied joints and the machine are then checked too.
 */
export function armDesignProblems(study, { definition = null } = {}) {
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    add('units', study.units === ARM_DESIGN_UNITS, study.units === ARM_DESIGN_UNITS ? `units ${ARM_DESIGN_UNITS} (mm, kg, s; torques in N·m)` : `units ${study.units ?? '(none)'}: an arm-design study is in ${ARM_DESIGN_UNITS} (mm, kg, s)`);
    const partOk = typeof study.part === 'string' && /(^|\/)definition\.(tsx|jsx|py|rs)$/.test(study.part) && !study.part.includes('://') && !study.part.startsWith('../');
    add('part', partOk, partOk ? `part ${study.part}` : `part ${study.part || '(none)'}: an arm-design study names a device definition (definition.tsx) in its own folder, where its best variant is written`);
    let model = null;
    if (definition) {
        try {
            model = robotModel(definition, study.part);
            add('machine', !!armChannel(definition), armChannel(definition) ? `${model.name}: a chain of ${model.chain} joints (${model.joints.slice(0, model.chain).map(j => j.name).join(', ')})` : `${study.part} declares its machine over its link tree; an arm-design study varies a chain (a channel with kinematics and dynamics)`);
        }
        catch (e) {
            add('machine', false, e.message);
        }
    }
    const vary = study.vary ?? [];
    add('vary', vary.length > 0, vary.length ? vary.map(v => `${v.id}: ${varyPlace(v)} ∈ {${(v.values ?? []).join(', ')}} mm`).join('; ') : 'no <vary>: there is nothing to sweep');
    const ids = new Set(), places = new Set(), links = armChannel(definition)?.kinematics?.links ?? null;
    for (const v of vary) {
        const at = `vary:${v.id}`;
        if (ids.has(v.id))
            add(at, false, `vary ${v.id}: one id names one <vary>`);
        ids.add(v.id);
        if (!VARY_FIELDS.includes(varyField(v)))
            add(at, false, `vary ${v.id}: field is ${VARY_FIELDS.join(', ')}, not ${JSON.stringify(v.field)}`);
        if (!AXES.includes(v.axis))
            add(at, false, `vary ${v.id}: axis is x, y or z (a component of ${varyField(v)}), not ${JSON.stringify(v.axis)}`);
        if (varyField(v) !== 'tip_mm' && !(typeof v.joint === 'string' && v.joint))
            add(at, false, `vary ${v.id}: joint names the chain link whose ${varyField(v)} it sets`);
        if (varyField(v) === 'tip_mm' && v.joint !== undefined)
            add(at, false, `vary ${v.id}: a tip_mm is the tool point's, of no joint (joint ${JSON.stringify(v.joint)})`);
        if (places.has(varyPlace(v)))
            add(at, false, `vary ${v.id}: ${varyPlace(v)} is varied twice`);
        places.add(varyPlace(v));
        if (!(Array.isArray(v.values) && v.values.length >= 1 && v.values.every(finite) && new Set(v.values).size === v.values.length))
            add(at, false, `vary ${v.id}: values is a list of different numbers (mm), not ${JSON.stringify(v.values)}`);
        if (links && varyField(v) !== 'tip_mm' && v.joint && !links.some(l => l.joint === v.joint))
            add(at, false, `vary ${v.id}: the chain has no link that ends at ${v.joint} (its links: ${links.map(l => l.joint).join(', ')})`);
    }
    const count = vary.reduce((n, v) => n * (Array.isArray(v.values) ? v.values.length : 0), vary.length ? 1 : 0);
    if (vary.length)
        add('variants', count >= 2 && count <= MAX_VARIANTS, `${count} variant(s)${count < 2 ? ': a sweep compares at least two' : count > MAX_VARIANTS ? `: at most ${MAX_VARIANTS}` : ''}`);
    const w = study.workspace;
    const wOk = !!w && vec3(w.min) && vec3(w.max) && w.min.every((x, i) => x < w.max[i]) && finite(w.step) && w.step > 0;
    const points = wOk ? workspacePoints(w).length : 0;
    add('workspace', wOk && points <= MAX_POINTS, !w ? 'no <workspace min max step>: the target the arm must reach (mm, the definition\'s model frame)' : !wOk ? `<workspace> is min=[x, y, z] below max=[x, y, z] (mm) and a step above 0, not ${JSON.stringify(w)}` : points > MAX_POINTS ? `${points} grid points: at most ${MAX_POINTS}; a larger step` : `${points} grid points every ${w.step} mm from [${w.min.join(', ')}] to [${w.max.join(', ')}]`);
    const obstacles = study.obstacles ?? [];
    const named = new Set();
    for (const o of obstacles) {
        const at = `obstacle:${o.id}`, box = vec3(o.min) && vec3(o.max) && o.min.every((x, i) => x < o.max[i]);
        if (!(typeof o.id === 'string' && o.id) || named.has(o.id))
            add(at, false, `obstacle ${o.id ?? '(no id)'}: one id names one <obstacle>`);
        named.add(o.id);
        if (!box)
            add(at, false, `obstacle ${o.id}: min=[x, y, z] below max=[x, y, z] (mm, the definition's model frame), not ${JSON.stringify({ min: o.min, max: o.max })}`);
        if (o.wall !== undefined && !(finite(o.wall) && o.wall > 0 && box && [0, 1].every(i => 2 * o.wall < o.max[i] - o.min[i]) && o.wall < o.max[2] - o.min[2]))
            add(at, false, `obstacle ${o.id}: wall is a thickness above 0 (mm) that leaves the bin hollow, not ${JSON.stringify(o.wall)}`);
    }
    if (obstacles.length)
        add('obstacles', obstacles.length <= MAX_OBSTACLES, obstacles.length > MAX_OBSTACLES ? `${obstacles.length} obstacles: at most ${MAX_OBSTACLES}` : obstacles.map(o => `${o.id}: ${finite(o.wall) ? `a bin with ${o.wall} mm walls` : 'a box'} from [${o.min?.join(', ')}] to [${o.max?.join(', ')}] mm`).join('; '));
    const p = study.payload;
    const pOk = !!p && finite(p.mass) && p.mass >= 0 && vec3(p.gravity) && Math.hypot(...p.gravity) > 0;
    add('payload', pOk, pOk ? `${p.mass} kg at the tool point, gravity [${p.gravity.join(', ')}] m/s²` : '<payload mass gravity>: the load at the tool point (kg) and gravity in the definition\'s model frame (m/s², [0, 0, -9.81] when its z is up)');
    const criteria = study.criteria ?? [];
    add('criteria', criteria.length > 0, criteria.length ? criteria.map(c => `${c.id}: ${c.quantity} ${ARM_QUANTITIES[c.quantity]?.passes === 'most' ? '≤' : '≥'} ${c.limit}`).join('; ') : 'no <criterion>: a study without one never passes');
    for (const c of criteria) {
        if (!Object.hasOwn(ARM_QUANTITIES, c.quantity))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: quantity is ${Object.keys(ARM_QUANTITIES).join(', ')}, not ${c.quantity}`);
        if (!(finite(c.limit) && c.limit >= 0))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: limit is a number of at least 0`);
    }
    const objectives = study.objectives ?? [];
    add('objectives', objectives.length > 0, objectives.length ? `ranked by ${objectives.map(o => `${o.goal} ${o.quantity}`).join(', then ')}` : 'no <objective quantity goal>: what ranks two variants that pass the same criteria');
    for (const [i, o] of objectives.entries())
        if (!Object.hasOwn(ARM_QUANTITIES, o.quantity) || !['max', 'min'].includes(o.goal))
            add(`objective:${i + 1}`, false, `objective ${i + 1}: quantity is ${Object.keys(ARM_QUANTITIES).join(', ')} and goal is max or min, not ${JSON.stringify(o)}`);
    return out;
}

/** Each link's collision pieces with their bounding spheres (in its joint's frame, m), kept per model. */
const piecesOf = new WeakMap();
function linkPieces(model) {
    let out = piecesOf.get(model);
    if (!out) {
        out = model.links.filter(l => l.hulls.length).map(l => {
            const pieces = l.hulls.map(h => { const c = [0, 1, 2].map(k => (Math.min(...h.map(p => p[k])) + Math.max(...h.map(p => p[k]))) / 2); return { points: h, c, r: Math.max(...h.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]))) }; });
            const all = l.hulls.flat(), c = [0, 1, 2].map(k => (Math.min(...all.map(p => p[k])) + Math.max(...all.map(p => p[k]))) / 2);
            return { joint: l.joint, pieces, c, r: Math.max(...all.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]))) };
        });
        piecesOf.set(model, out);
    }
    return out;
}
/** The base's collision pieces with their bounding spheres (its frame, m), kept per model. */
const basePiecesOf = new WeakMap();
function basePieces(model) {
    let out = basePiecesOf.get(model);
    if (!out) {
        out = (model.baseHulls ?? []).map(h => { const c = [0, 1, 2].map(k => (Math.min(...h.map(p => p[k])) + Math.max(...h.map(p => p[k]))) / 2); return { points: h, c, r: Math.max(...h.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]))) }; });
        basePiecesOf.set(model, out);
    }
    return out;
}
const atFrame = (f, p) => [0, 1, 2].map(i => f.p[i] + f.R[3 * i] * p[0] + f.R[3 * i + 1] * p[1] + f.R[3 * i + 2] * p[2]);
/**
 * Whether a pose's collision pieces (`dynamics.links[].hulls_mm`) meet the table, the base, an obstacle or each other:
 * the first contact found ({ with: 'table', link, depth_mm } | { with: 'base', link } | { with: 'obstacle', obstacle,
 * link } | { with: 'self', links: [a, b] }), or null. The table is the plane `table` mm (TABLE_Z_MM; null: not
 * checked). The base is the definition's `dynamics.base_hulls_mm`; the link that hangs from the base (the first
 * joint's) is joined to it at its joint and is not checked against it. `obstacles`: obstaclePieces of the study's
 * `<obstacle>`s. Two pieces meet when GJK finds no gap between them; a link and the link it hangs from are joined at
 * their joint and are not checked against each other.
 */
export function armCollision(model, fk, { table = TABLE_Z_MM, obstacles = [] } = {}) {
    const links = linkPieces(model), name = j => model.joints[j].name;
    if (table !== null)
        for (const l of links) {
            const f = fk.frames[l.joint];
            if (atFrame(f, l.c)[2] * 1000 - l.r * 1000 > table)
                continue;
            let low = Infinity;
            for (const piece of l.pieces)
                for (const p of piece.points)
                    low = Math.min(low, atFrame(f, p)[2] * 1000);
            if (low < table)
                return { with: 'table', link: name(l.joint), depth_mm: round(table - low, 2) };
        }
    const placed = links.map(l => ({ ...l, f: fk.frames[l.joint], w: atFrame(fk.frames[l.joint], l.c) }));
    // The fixed things (the base's pieces, then the obstacles), in mm of the model frame, against each link's pieces.
    const fixed = [
        ...basePieces(model).map(p => ({ what: { with: 'base' }, w: atFrame(fk.base, p.c).map(v => v * 1000), r: p.r * 1000, pts: () => p.points.map(q => atFrame(fk.base, q).map(v => v * 1000)), base: true })),
        ...obstacles.map(o => ({ what: { with: 'obstacle', obstacle: o.id }, w: o.c, r: o.r, pts: () => o.points, base: false })),
    ];
    for (const A of placed) {
        const joined = model.joints[A.joint].parent < 0, aw = A.w.map(v => v * 1000), ar = A.r * 1000;
        for (const F of fixed) {
            if ((F.base && joined) || Math.hypot(aw[0] - F.w[0], aw[1] - F.w[1], aw[2] - F.w[2]) > ar + F.r)
                continue;
            for (const x of A.pieces) {
                const xw = atFrame(A.f, x.c).map(v => v * 1000);
                if (Math.hypot(xw[0] - F.w[0], xw[1] - F.w[1], xw[2] - F.w[2]) > x.r * 1000 + F.r)
                    continue;
                F.mm ??= F.pts();
                if (hullDistance(x.points.map(p => atFrame(A.f, p).map(v => v * 1000)), F.mm) <= 1e-6)
                    return { ...F.what, link: name(A.joint) };
            }
        }
    }
    for (let a = 0; a < placed.length; a++)
        for (let b = a + 1; b < placed.length; b++) {
            const A = placed[a], B = placed[b];
            if (model.joints[A.joint].parent === B.joint || model.joints[B.joint].parent === A.joint)
                continue;
            if (Math.hypot(A.w[0] - B.w[0], A.w[1] - B.w[1], A.w[2] - B.w[2]) > A.r + B.r)
                continue;
            const pa = A.pieces.map(p => ({ w: atFrame(A.f, p.c), r: p.r, p })), pb = B.pieces.map(p => ({ w: atFrame(B.f, p.c), r: p.r, p }));
            for (const x of pa)
                for (const y of pb) {
                    if (Math.hypot(x.w[0] - y.w[0], x.w[1] - y.w[1], x.w[2] - y.w[2]) > x.r + y.r)
                        continue;
                    x.mm ??= x.p.points.map(p => atFrame(A.f, p).map(v => v * 1000));
                    y.mm ??= y.p.points.map(p => atFrame(B.f, p).map(v => v * 1000));
                    if (hullDistance(x.mm, y.mm) <= 1e-6)
                        return { with: 'self', links: [name(A.joint), name(B.joint)] };
                }
        }
    return null;
}

/** The geometric mean of the tool Jacobian's singular values at a pose, (det J·Jᵀ)^(1/6) in mm/rad. */
export function manipulability(model, fk) {
    const J = positionJacobian(model, fk);
    const A = [0, 1, 2].map(r => [0, 1, 2].map(s => J.reduce((x, col) => x + col[r] * col[s], 0)));
    const det = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
    return Math.pow(Math.max(det, 0), 1 / 6) * 1000;
}

/** The k-th Halton point in base b (0..1): spread seeds that are the same every time. */
const halton = (k, b) => { let f = 1, r = 0; for (let i = k; i > 0; i = Math.floor(i / b)) {
    f /= b;
    r += f * (i % b);
} return r; };
/**
 * The seeds a point is solved from after the previous point's pose: the home (`start`), then SPREAD_SEEDS poses with
 * each chain joint at a Halton point of its range (the gripper as at home). The same every time.
 */
export function armSeeds(model, start, count = SPREAD_SEEDS) {
    const bases = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29];
    return [start, ...Array.from({ length: count }, (_, k) => Float64Array.from(start, (x, c) => {
            const j = model.joints[c];
            return c < model.chain && Number.isFinite(j.lo) && Number.isFinite(j.hi) ? j.lo + (j.hi - j.lo) * halton(k + 1, bases[c % bases.length]) : x;
        }))];
}

/**
 * One grid point (mm) solved from each of `seeds`: the pose that reaches it (within REACH_MM, and pointing down when
 * the workspace is `down`) with no collision (`obstacles`: obstaclePieces of the study's) and the largest manipulability (of poses within TIE of it, the one
 * nearest the first seed). → { best: { q, w, seed } | null,
 * tried: [{ seed, reached, collision, w }] } (seed: its index in `seeds`).
 */
export function solvePoint(model, place, point, seeds, { down = false, obstacles = [] } = {}) {
    const to = point.map(x => x / 1000), pose = down ? { axis: '-z', along: [0, 0, -1] } : {};
    const tried = [];
    let best = null;
    for (const [i, seed] of seeds.entries()) {
        const r = inverse(model, seed, place, { to, ...pose });
        if (r.error * 1000 > REACH_MM || (down && r.angle > DOWN_RAD)) {
            tried.push({ seed: i, reached: false, collision: null, w: null });
            continue;
        }
        const fk = forward(model, r.q, place), collision = armCollision(model, fk, { obstacles }), w = manipulability(model, fk);
        tried.push({ seed: i, reached: true, collision, w: round(w, 3) });
        if (collision)
            continue;
        // Poses within TIE of the best are as manipulable (a turn of the wrist barely moves the tool point): the one
        // nearest the first seed (the previous point's pose) is kept, so the arm does not turn its wrist between neighbours.
        const away = Math.hypot(...Array.from(r.q, (x, c) => c < model.chain ? x - seeds[0][c] : 0));
        if (!best || w > best.w * (1 + TIE) || (w >= best.w * (1 - TIE) && away < best.away))
            best = { q: r.q, w, seed: i, fk, away };
    }
    return { best, tried };
}

/**
 * One variant's scores: its machine (`definition`, a variant's document) over the workspace's grid points, with the
 * payload at the tool point. Each point is solved from the previous reached point's pose, the home and the spread seeds
 * (armSeeds), and keeps the reaching pose that collides with nothing and is the most manipulable: the same study
 * scores the same way every time. `obstacles`: the study's `<obstacle>`s. → { coverage, sampled, reached, collided (points
 * only colliding poses reach), met ({ table | base | self | <obstacle id>: how many of those points a pose met it at }),
 * volume_mm3, manipulability: { min, at, mean }, torque: { ratio, joint, at, nm, rated }, poses: [{ at, q }] (the
 * reached points in grid order, for armTrajectory) }.
 */
export function scoreVariant(definition, { workspace, payload, obstacles = [] }, where = 'variant') {
    const model = robotModel(definition, where), place = placement({ at: [0, 0, 0] }), home = homeJoints(definition, model);
    const seeds = armSeeds(model, Float64Array.from(model.joints, j => home[j.name])), gravity = payload.gravity;
    const points = workspacePoints(workspace), poses = [], blocks = obstaclePieces(obstacles), met = {};
    let previous = null, collided = 0, wMin = Infinity, wAt = null, wSum = 0, worst = { ratio: 0, joint: null, at: null, nm: 0, rated: null };
    for (const pt of points) {
        const { best, tried } = solvePoint(model, place, pt, previous ? [previous, ...seeds] : seeds, { down: !!workspace.down, obstacles: blocks });
        if (!best) {
            if (tried.some(t => t.reached)) {
                collided++;
                // What the reaching poses met, each thing once per point: the table, the base, an obstacle by its id, the arm itself.
                for (const what of new Set(tried.filter(t => t.reached).map(t => t.collision.with === 'obstacle' ? t.collision.obstacle : t.collision.with)))
                    met[what] = (met[what] ?? 0) + 1;
            }
            continue;
        }
        previous = best.q;
        poses.push({ at: pt, q: Array.from(best.q) });
        wSum += best.w;
        if (best.w < wMin)
            [wMin, wAt] = [best.w, pt];
        const { tau } = loads(model, best.fk, gravity, payload.mass > 0 ? { mass: payload.mass, at: best.fk.tool.p } : null);
        for (const j of model.joints) {
            const ratio = Math.abs(tau[j.index]) / j.maxTorque;
            if (ratio > worst.ratio)
                worst = { ratio, joint: j.name, at: pt, nm: Math.abs(tau[j.index]), rated: j.maxTorque };
        }
    }
    const reached = poses.length;
    return {
        coverage: round(reached / points.length), sampled: points.length, reached, collided, met, volume_mm3: reached * workspace.step ** 3,
        manipulability: { min: reached ? round(wMin, 3) : null, at: wAt, mean: reached ? round(wSum / reached, 3) : null },
        torque: { ratio: reached ? round(worst.ratio) : null, joint: worst.joint, at: worst.at, nm: round(worst.nm), rated: worst.rated },
        poses,
    };
}

/**
 * A trajectory through `poses` (scoreVariant's, in order) at the servos' rated speeds, with the study's `payload`
 * ({ mass, gravity }) at the tool point: from each pose to the next on a
 * minimum-jerk path (10s³ − 15s⁴ + 6s⁵, at rest at both ends, a pick at each point) in the least time that keeps every
 * joint within its `max_velocity_rad_s` and within that speed over RAMP_S in acceleration, sampled every `dt` s. At each sample the torque each joint
 * needs is the model's own joint equation (./sim-robots.js stepRobot) solved for the servo: effective inertia ×
 * acceleration + damping × speed + friction loss − gravity's torque (the links and the payload). → { dt, duration_s,
 * targets: [Float64Array of the chain's angles] (one per sample, the first the first pose), needed: { ratio, joint,
 * at, nm, rated } (at: the grid point the segment goes to) }, or null with fewer than two poses.
 */
export function armTrajectory(model, poses, payload, { dt = TRAJECTORY_DT } = {}) {
    const gravity = payload.gravity;
    if (poses.length < 2)
        return null;
    const n = model.chain, place = placement({ at: [0, 0, 0] }), targets = [Float64Array.from(poses[0].q.slice(0, n))];
    let needed = { ratio: 0, joint: null, at: null, nm: 0, rated: null }, steps = 0;
    const q = Float64Array.from(poses[0].q);
    for (let k = 1; k < poses.length; k++) {
        const a = poses[k - 1].q, b = poses[k].q;
        // Minimum jerk peaks at 1.875·Δ/T in speed and 5.7735·Δ/T² in acceleration.
        const T = Math.max(dt, ...model.joints.slice(0, n).flatMap((j, c) => { const D = Math.abs(b[c] - a[c]); return [1.875 * D / j.maxVelocity, Math.sqrt(5.7735 * D * RAMP_S / j.maxVelocity)]; }));
        const m = Math.ceil(T / dt), span = m * dt;
        for (let s = 1; s <= m; s++) {
            const u = s / m, pos = u ** 3 * (10 - 15 * u + 6 * u * u), vel = 30 * u * u * (1 - u) ** 2 / span, acc = 60 * u * (1 - u) * (1 - 2 * u) / (span * span);
            for (let c = 0; c < n; c++)
                q[c] = a[c] + (b[c] - a[c]) * pos;
            targets.push(Float64Array.from(q.subarray(0, n)));
            const fk = forward(model, q, place), { tau, inertia } = loads(model, fk, gravity, payload.mass > 0 ? { mass: payload.mass, at: fk.tool.p } : null);
            for (let c = 0; c < n; c++) {
                const j = model.joints[c], qd = (b[c] - a[c]) * vel, qdd = (b[c] - a[c]) * acc;
                const nm = Math.abs(inertia[c] * qdd + j.damping * qd + (qd === 0 ? 0 : Math.sign(qd) * j.friction) - tau[c]);
                if (nm / j.maxTorque > needed.ratio)
                    needed = { ratio: nm / j.maxTorque, joint: j.name, at: poses[k].at, nm, rated: j.maxTorque };
            }
        }
        steps += m;
    }
    return { dt, duration_s: round(steps * dt, 3), targets, needed: { ...needed, ratio: round(needed.ratio), nm: round(needed.nm) } };
}

/** A quantity of a variant's scores. */
export function armQuantity(scores, quantity) {
    return quantity === 'coverage' ? scores.coverage : quantity === 'manipulability.min' ? scores.manipulability.min : quantity === 'torque.ratio' ? scores.torque.ratio : quantity === 'torque.dynamic' ? scores.dynamic?.needed?.ratio ?? null : null;
}

/** Each criterion of the study on one variant's scores: [{ id, quantity, limit, value, status, detail }]. */
export function variantCriteria(study, scores) {
    return (study.criteria ?? []).map(c => {
        const value = armQuantity(scores, c.quantity), most = ARM_QUANTITIES[c.quantity]?.passes === 'most';
        const status = value === null ? 'unknown' : (most ? value <= c.limit : value >= c.limit) ? 'pass' : 'fail';
        return { id: c.id, quantity: c.quantity, limit: c.limit, value, status, detail: value === null ? `${c.quantity}: no point of the workspace was reached` : `${c.quantity} ${value} ${most ? '≤' : '≥'} ${c.limit}: ${status}` };
    });
}

/**
 * The variants in rank order: those that pass more of the study's criteria first, then by each `<objective>` in turn
 * (a variant with no value last), then in sweep order. `variants`: [{ id, values, scores, criteria }] → the same
 * entries with `rank` (1 is the best).
 */
export function rankVariants(study, variants) {
    const passed = v => v.criteria.filter(c => c.status === 'pass').length;
    const order = (a, b) => {
        if (passed(a) !== passed(b))
            return passed(b) - passed(a);
        for (const o of study.objectives ?? []) {
            const [x, y] = [armQuantity(a.scores, o.quantity), armQuantity(b.scores, o.quantity)];
            if (x === y)
                continue;
            if (x === null || y === null)
                return x === null ? 1 : -1;
            return o.goal === 'max' ? y - x : x - y;
        }
        return a.index - b.index;
    };
    return variants.map((v, index) => ({ ...v, index })).sort(order).map(({ index, ...v }, i) => ({ ...v, rank: i + 1 }));
}

const STRETCHED = "a varied link's mass and CAD volume scale with its length, and its centre, inertia and collision pieces are stretched along it from the near joint to the far one (stretchedBody); a servo it carries is stretched with it";
/**
 * What the 'assumptions' check says of the variants' bodies. `bodies`: { cad: [{ after, cad, builds }] (the links read
 * from their parts, and how many builds of each the sweep read), stretched: [after] (the changed bodies stretched),
 * unread: why the parts were not read (no 3D kernel was given) | null }, or null (no body is read from CAD).
 */
function bodiesAssumed(bodies) {
    if (!bodies?.cad?.length)
        return `bodies scaled with length, not read from CAD: ${STRETCHED}`;
    const parts = bodies.cad.map(c => `${c.after} from ${c.cad}`).join(', ');
    if (bodies.unread)
        return `bodies not read from CAD, though ${parts} name their parts: ${bodies.unread}; ${STRETCHED}`;
    const rest = bodies.stretched?.length ? `; ${bodies.stretched.join(', ')} stretched with length: ${STRETCHED}` : '';
    return `bodies read from CAD: ${bodies.cad.map(c => `${c.after} from ${c.cad} (${c.builds} build${c.builds === 1 ? '' : 's'})`).join(', ')}, each built by the 3D kernel at the variant's lengths: the mass is each body's volume × its material's density (or the mass its part declares), the centre and the inertia the kernel's from the exact solid, the collision pieces its triangles cut into at most ${CAD_PIECES} convex pieces a body (at most ${HULL_POINTS} vertices each)${rest}`;
}

/**
 * The sweep's verdict: pass when the best variant passes every criterion, fail when it fails one, unknown when one has
 * no value. Its criteria are the best variant's; its checks say what the scores are and what they leave out.
 * `ranked`: rankVariants's answer; `sampling`: the best variant's coverage again on a grid of half the step
 * ({ step, coverage }) or null; `stepped`: its trajectory in the engine (arm-design-run.js stepArmTrajectory) or null.
 */
export function armDesignVerdict(study, ranked, { machine, sampling = null, stepped = null, written = null, bodies = null } = {}) {
    const best = ranked[0], pieces = machine.links.reduce((n, l) => n + l.hulls.length, 0), dyn = best.scores.dynamic;
    const basePieceCount = machine.baseHulls?.length ?? 0, obstacles = study.obstacles ?? [];
    const follows = stepped && stepped.lag_mm <= TRACK_MM && stepped.table_s === 0 && stepped.self_s === 0 && !stepped.obstacle_s;
    const checks = [
        checkRecord('units', 'pass', `units ${ARM_DESIGN_UNITS}: lengths in mm, the payload in kg, torques in N·m`),
        checkRecord('machine', 'pass', `${machine.name}: each joint's rated torque is its max_torque_nm in the definition and its rated speed its max_velocity_rad_s (${machine.joints.slice(0, machine.chain).map(j => `${j.name} ${j.maxTorque} N·m, ${j.maxVelocity} rad/s`).join('; ')})${machine.source?.verified ? `; the dynamics are verified: ${machine.source.verified}` : ''}`),
        checkRecord('reach', 'pass', `a grid point is reached when the chain's inverse kinematics (sim-robots.js inverse: damped least squares within each joint's range) puts the tool point within ${REACH_MM} mm of it from one of ${2 + SPREAD_SEEDS} seeds (the previous reached point's pose, the home and ${SPREAD_SEEDS} Halton points of the joint ranges) at a pose that collides with nothing; of those poses the most manipulable is kept (within ${TIE * 100} %, the nearest the previous one)`),
        checkRecord('collisions', pieces ? 'pass' : 'unknown', pieces ? `at each solved pose the links' ${pieces} collision pieces (dynamics.links[].hulls_mm) are checked against the table (the plane z = ${TABLE_Z_MM} mm of the model frame), ${basePieceCount ? `the base's ${basePieceCount} pieces (dynamics.base_hulls_mm; the link that hangs from the base is joined to it and not checked)` : 'no base (the definition declares no dynamics.base_hulls_mm: a link meeting the base is not seen)'}, ${obstacles.length ? `the study's obstacles (${obstacles.map(o => o.id).join(', ')})` : 'no obstacle'} and each other (GJK; a link and the one it hangs from are joined and not checked); the best variant has ${best.scores.collided} point(s) that only a colliding pose reaches, counted as not reached${Object.keys(best.scores.met ?? {}).length ? ` (${Object.entries(best.scores.met).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}` : `the definition declares no collision pieces (dynamics.links[].hulls_mm): no pose is checked for collision`),
        sampling ? checkRecord('sampling', Math.abs(sampling.coverage - best.scores.coverage) <= 0.05 ? 'pass' : 'unknown', `the best variant's coverage on a grid of ${sampling.step} mm is ${sampling.coverage}, against ${best.scores.coverage} on the study's grid${Math.abs(sampling.coverage - best.scores.coverage) <= 0.05 ? ': the grid resolves it' : ': the grid is too coarse for this workspace; a smaller step'}`) : checkRecord('sampling', 'unknown', 'the coverage was not sampled again on a finer grid'),
        checkRecord('assumptions', bodies?.unread ? 'unknown' : 'pass', `${bodiesAssumed(bodies)}. torque.ratio is static (gravity on the links and the payload at rest); torque.dynamic is the joint equation along a trajectory through the reached poses (a stop at each, in grid order) at the rated speeds, each joint reaching its rated speed in ${RAMP_S} s at most (the definition declares no acceleration); the joints are not coupled beyond their effective inertia (no Coriolis or cross terms)`),
        ...(stepped ? [checkRecord('dynamics', follows ? 'pass' : 'unknown', `the best variant's trajectory (${dyn?.duration_s} s) stepped in the simulation engine with the payload, on a table at z = ${TABLE_Z_MM} mm: the tool point stayed within ${stepped.lag_mm} mm of it; some servo was at its rated torque for ${stepped.saturated_s} s; a link stood on the table for ${stepped.table_s} s${obstacles.length ? `, against an obstacle for ${stepped.obstacle_s} s` : ''} and met another link or the base for ${stepped.self_s} s${follows ? '' : `: the servos do not follow it at their rated speeds (more than ${TRACK_MM} mm, or a contact), so torque.dynamic asks more than they give`}`)] : []),
    ...(written ? [checkRecord('as-written', 'pass', written.id ? `the definition as written is variant ${written.id} (rank ${written.rank})` : `the definition as written (${Object.entries(written.values).map(([k, v]) => `${k} ${v}`).join(', ')}) is none of the variants`)] : []),
    ];
    const criteria = best.criteria;
    const status = criteria.some(c => c.status === 'fail') ? 'fail' : criteria.some(c => c.status === 'unknown') || !criteria.length ? 'unknown' : 'pass';
    return { status, best: best.id, criteria, checks };
}
