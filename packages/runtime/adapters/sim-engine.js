/**
 * The simulation engine: ONE fixed-step path for every simulation scene (world/sim.js). Rapier simulates rigid and
 * articulated bodies (WebAssembly, passed in as `rapier`, so this module has no dependency and runs unchanged in the
 * engine's worker, in Node, in the headless sim host and in a benchmark). Grids, particles, systems and optics are the typed-array
 * kernels of world/sim-kernels.js, sim-particles.js, sim-systems.js and sim-optics.js; one expression language couples
 * them (a body's speed heats a grid, a system's state pushes a body, a heater's temperature drives a reaction).
 *
 * A step is always `1 / hz` seconds, in a fixed order — entities (each one's predictions of the next step and its own
 * updates, from what it sees), systems, then forces and sources, then grids, then particles,
 * then bodies, then optics — so a scene and the commands given to it are deterministic. The engine applies commands
 * (`grab`, `drag`, `release`, and the robots' verbs) between steps and reports the step each took effect at, so a run
 * can say exactly when it landed.
 *
 * Robots (world/sim-robots.js) step with the bodies: each joint toward its target under its servo's torque limit, then
 * each link with a collision hull is posed where its joints put it. The links push the dynamic bodies, and what those
 * bodies push back with comes back to the joints as torque (robotLoads): a load slows a joint, and one beyond its
 * servo's limit stalls it. A link stops on a fixed body (stopOnFixed): a servo whose step would press a link further
 * into a fixed body than it already was stalls at first contact, short of its goal, as a position servo does against a
 * hard stop; the robot's `contact` says where, and its joints read where they stopped, never the goal. The parts no
 * joint moves (`baseHulls`) are a fixed body of the robot. A gripper holds a body by the friction its closing fingers
 * press out of it, nothing else: `held` names the body its jaws all touch. The engine is given the definitions its
 * robots name (`devices`: { <ref as the scene writes it>: the definition it declares }); it reads no files.
 *
 * Aircraft (world/sim-flight.js) step after the robots: each a 6-DOF body of its definition's airframe in the scene's
 * air, on the ground plane z = 0, its own integrator (RK4) and not one of Rapier's bodies, so it meets no body but the
 * ground. Its inputs are set between steps (`flightCommand`), or by a pilot a caller hangs on it (`pilot.step(dt, t)`:
 * the simulated autopilot of flight-autopilot.js), which runs first in its step.
 */
import { convexHull } from '../../domain/world/convex.js';
import { resolveSim, simLayout, compileExpr, validateSim, systemState, recordEvery, JOINT_VALUES, CONTACT_VALUES, contactSide, groundProblem } from '../../domain/world/sim.js';
import { createGrid, stepGrid, gridStats, gridRecorded, stepOde, stepsFor } from '../../domain/world/sim-kernels.js';
import { createParticles, stepParticles, particleStats, writeParticles, PARTICLE_STATS } from '../../domain/world/sim-particles.js';
import { writeClothForces } from '../../domain/world/sim-cloth.js';
import { writeRodForces, seatRod, restTipInBody, SEAT_DEPTH, SLIP_SPEED } from '../../domain/world/sim-rod.js';
import { socketGrid, rodConnectors } from '../../domain/world/sim-touch.js';
import { createSystem } from '../../domain/world/sim-systems.js';
import { createOptics } from '../../domain/world/sim-optics.js';
import { ECONOMIC_SYSTEMS, createEconomy, createPredictor, entityView } from '../../domain/world/sim-entities.js';
import { createSociety } from '../../domain/world/sim-society.js';
import { createOps, OPS_VERBS } from '../../domain/world/sim-ops.js';
import { opsScene, opsPhysical, createOpsBridge } from './sim-ops-bridge.js';
import { TACTILE, taxelGrid, taxelAt, pressures } from '../../domain/world/tactile.js';
import { airframeOf, airOf, flightState, stepFlight, flightValues, flightInputs } from '../../domain/world/sim-flight.js';
import { robotModel, placeRobot, placement, robotState, stepRobot, pullTorques, contactTorques, loads, forward, inverse, quatOf, matrixOf, substepsFor, homeJoints, holdTargets } from '../../domain/world/sim-robots.js';
import { checkPath, pathTime, smoothAt, jointCurve } from '../../domain/world/trajectories.js';
import { interlockRefusal, interlockTrips } from '../../domain/world/declared-bounds.js';
import { placeBodyRobots, bodyUnits, bodyId as bodyIdOf } from '../../domain/world/sim-bodies.js';
import { goalProblem } from '../../domain/world/sim-humanoid.js';
import { physiologySystemId, physiologyCommandProblem, mindCommandProblem, applyMindCommand, stepMind, stepHillMuscle } from '../../domain/world/sim-human-state.js';
import { groundAt } from '../../domain/world/sim-paths.js';
import { mountOf } from '../../domain/world/g1-camera.js';
import { g1Model, lowCmdSet, handCmdSet, locoProblem, UPPER_MOTORS } from '../../domain/world/g1.js';
import { DeviceLifecycleTracker } from '../../domain/world/device-lifecycle.js';
import { MultiphysicsCoupler } from '../../domain/world/multiphysics-coupler.js';
const S = Math.SQRT1_2;
/** How far (m) a robot's link may come into a fixed body before its servo stalls. */
const CONTACT_SLOP = 0.0002;
/** The speed (m/s) above which a contact point slides, and its friction is μN against the slide (robotLoads). */
const SLIP = 0.002;
/** How far past a joint's end (rad or m) a commanded value may lie by rounding alone. */
const ROUNDING = 1e-12;
/**
 * How far (m) a contact may be in before the solver pushes it out, at every length unit. Rapier's own is a thousandth
 * of the length unit (1 mm at 1): inside it nothing pushes back, and its soft contact lets a body at rest drift on into
 * it, about 2 mm/s, so a part a few millimetres across sank more than a millimetre into what held it
 * (tests/workbench/tactile-skin.test.mjs, "nothing sinks"). What remains is the contact's spring (the scene's
 * `contact_hz`, Rapier's 30 Hz by default): a body at rest sags about g/ω², 0.28 mm at 30 Hz and 11 µm at 150.
 */
const ALLOWED_PENETRATION = 0.00001;
/**
 * A person's balance by its joints (a scene of `balance: "joints"`, applyAssists): the torque of its ankles per metre
 * its centre of mass is heading off the middle of its feet, ahead of it (`ankle`) and across it (`across`), in units of
 * its weight (N m per N per m: ahead, at 2.5 a person reaching over a bench fell forward and at 6 its feet rang on the
 * floor; across, at 4 it swayed wider each time and shuffled, at 1 it stood 40 s); the most they add, as metres of its
 * weight's lever (`reach`: more than a foot's length, as they first undo what the ankles' own servos hold; past what
 * the sole bears, the foot rolls); and how hard its hips turn it on the spot, as metres of its weight's lever
 * (`twist`: about what a pair of soles grips the floor by, so its feet do not twist on it).
 */
const BALANCE = Object.freeze({ ankle: 4, across: 1, reach: 0.4, twist: 0.03 });
/**
 * Colliders only where something moves (SimEngine.stepReach). Rapier pays every step for each pair of fixed colliders
 * whose boxes overlap, though two fixed bodies never touch: Factory C's hall, 15,878 fixed bodies in 22,678 colliders
 * (ducts on hangers, trays on brackets, a roof on its trusses), spent 6 of a step's 11 ms on them, and with only the
 * colliders near its people and AMRs it stepped in 5. So in a scene of more than REACH_MIN_FIXED fixed bodies, a fixed
 * body's colliders are in the world only while a moving body or a robot is within REACH_M of its cell (REACH_CELL_M on
 * a side), checked every REACH_EVERY steps, the reach grown by twice the way each mover goes at its speed until the
 * next check. A lidar's rays are cast at the ones out of the world within its range too (lidarScan). A body no mover can
 * reach meets nothing, as before; one a mover comes near is there before it arrives. A body larger than REACH_MAX_CELLS
 * cells (a floor, a wall) and a body a constraint, contact or hold names stay.
 */
const REACH_MIN_FIXED = 256, REACH_M = 1, REACH_CELL_M = 2, REACH_EVERY = 4, REACH_MAX_CELLS = 512, REACH_ROBOT_M = 3;
/** What a robot is told (the `ctrl` bus of host-core/sim-controls.ts). */
export const ROBOT_VERBS = Object.freeze(['ctrl', 'actuator', 'pose', 'ik', 'trajectory', 'grip', 'stop', 'add_robot', 'remove_robot']);
const norm = a => { const n = Math.hypot(...a) || 1; return a.map(v => v / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Rotate vector v by unit quaternion q = {x, y, z, w}. */
/** The Hamilton product a b of two quaternions ({ x, y, z, w }). */
const qmul = (a, b) => ({ w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w });
/** An angle step taken the short way round, in (-π, π]. */
const wrapTurn = d => (d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d);
const NO_CARRY = [0, 0, 0];
/** The force drag's spring on `gr.body` at its point `gr.local` toward `target` (and toward the orientation `q` when given). */
function pullToward(gr, target, q, dt, held) {
    const rb = gr.body.rb, o = rb.rotation(), p = rb.translation(), r = rotate(o, gr.local), point = { x: p.x + r[0], y: p.y + r[1], z: p.z + r[2] }, v = rb.velocityAtPoint(point);
    const c = gr.carry ?? NO_CARRY;
    // The spring is applied over a whole rigid step, so it never asks more of the body than the step can follow (k dt² / m
    // at most a quarter, c dt / m at most one): a 1 kN/m hand on a 0.25 g part closed its gap 58 times over in one step and
    // threw it back and forth. A part held still by its seat (seatParts) does not move under it, so it is not held back.
    const mass = rb.mass(), ks = held ? gr.stiffness : Math.min(gr.stiffness, mass / (4 * dt * dt)), ds = held ? gr.damping : Math.min(gr.damping, mass / dt);
    let fx = ks * (target[0] - point.x) - ds * v.x + c[0], fy = ks * (target[1] - point.y) - ds * v.y + c[1], fz = ks * (target[2] - point.z) - ds * v.z + c[2];
    const m = Math.hypot(fx, fy, fz);
    if (m > gr.max_force) {
        const s = gr.max_force / m;
        fx *= s;
        fy *= s;
        fz *= s;
    }
    gr.force = [fx, fy, fz];
    gr.point = [point.x, point.y, point.z];
    rb.addForceAtPoint({ x: fx, y: fy, z: fz }, point, true);
    if (!q)
        return;
    // The turn that takes the body's orientation to q, as an axis × angle (the shorter way round), against its spin.
    let [ex, ey, ez, ew] = quatMul(q, [-o.x, -o.y, -o.z, o.w]);
    if (ew < 0) { ex = -ex; ey = -ey; ez = -ez; ew = -ew; }
    const sn = Math.hypot(ex, ey, ez), angle = 2 * Math.atan2(sn, ew), k = sn > 1e-9 ? angle / sn : 2, w = rb.angvel();
    let tx = gr.turn_stiffness * ex * k - gr.turn_damping * w.x, ty = gr.turn_stiffness * ey * k - gr.turn_damping * w.y, tz = gr.turn_stiffness * ez * k - gr.turn_damping * w.z;
    const mt = Math.hypot(tx, ty, tz);
    if (mt > gr.max_torque) {
        const s = gr.max_torque / mt;
        tx *= s;
        ty *= s;
        tz *= s;
    }
    rb.addTorque({ x: tx, y: ty, z: tz }, true);
}
/**
 * Where a track's target is at engine time `t`: on the planned motion's one curve through its waypoints
 * (trajectories.js smoothAt: it does not stop at a waypoint on its way, never overshoots one, and two waypoints alone
 * ease in and out); after the last it holds there. A body's orientation turns between waypoints on a slerp.
 */
export function trackAt(tr, t) {
    const pts = tr.points, { v, i, x } = smoothAt(pts, pathTime(pts, t - tr.t0, tr.loop), 'to');
    if (x >= 1)
        return { to: v, q: tr.turns ? orientationAt(pts, i) : null };
    const u = x * x * (3 - 2 * x);
    return { to: v, q: tr.turns ? slerp(orientationAt(pts, i - 1), orientationAt(pts, i), u) : null };
}
/** A waypoint's orientation: its own, else the last one before it that states one (the first point's is the body's). */
const orientationAt = (pts, i) => { for (let j = i; j >= 0; j--) if (pts[j].q) return pts[j].q; return pts[0].q; };
const quatMul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const unit = q => { const n = Math.hypot(...q); return q.map(x => x / n); };
function slerp(a, b, u) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const bb = d < 0 ? b.map(x => -x) : b;
    d = Math.abs(d);
    if (d > 0.9995)
        return unit(a.map((x, i) => x + (bb[i] - x) * u));
    const th = Math.acos(d), s = Math.sin(th);
    return a.map((x, i) => (x * Math.sin((1 - u) * th) + bb[i] * Math.sin(u * th)) / s);
}
/** A body's mean principal moment of inertia (kg m²): what a turning spring's defaults scale with. */
const meanInertia = rb => { const i = rb.raw.principalInertia(), k2 = rb.k * rb.k; return Math.max((i.x + i.y + i.z) / 3 / k2, 1e-9); };
const rotate = (q, v) => { const [x, y, z] = v, tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x); return [x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz, z + q.w * tz + q.x * ty - q.y * tx]; };
/**
 * The box of points ([lo, hi]), in a loop: a spread of every point into `Math.min(...)` overflows the stack on a mesh
 * of tens of thousands of vertices (the exocortex helmet's 64,000-triangle scalp, 2026-11-04).
 */
export function boxOfPoints(pts) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of pts)
        for (let k = 0; k < 3; k++) {
            if (p[k] < lo[k])
                lo[k] = p[k];
            if (p[k] > hi[k])
                hi[k] = p[k];
        }
    return [lo, hi];
}
/** Where a ray from `o` along the unit `d` enters the box [lo, hi] (m from o; 0 inside it), or Infinity when it misses. */
function rayBox(o, d, lo, hi) {
    let t0 = 0, t1 = Infinity;
    for (let i = 0; i < 3; i++) {
        if (Math.abs(d[i]) < 1e-12) {
            if (o[i] < lo[i] || o[i] > hi[i])
                return Infinity;
            continue;
        }
        const a = (lo[i] - o[i]) / d[i], b = (hi[i] - o[i]) / d[i];
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
        if (t0 > t1)
            return Infinity;
    }
    return t0;
}
/** A convex piece's bounding sphere: its points' box centre and the furthest point from it. */
const sphereOf = pts => { const [lo, hi] = boxOfPoints(pts), c = [0, 1, 2].map(k => (lo[k] + hi[k]) / 2); let r = 0; for (const p of pts) r = Math.max(r, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])); return { c, r }; };
/** A body's box in the world ([lo, hi]), from its shape as the scene declares it, turned and placed. */
function worldBox(b) {
    const sh = b.shape, corners = (x, y, z) => [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * x, j * y, k * z])));
    const local = sh.type === 'box' ? corners(sh.hx, sh.hy, sh.hz) : sh.type === 'sphere' ? corners(sh.r, sh.r, sh.r) : sh.type === 'capsule' ? corners(sh.r, sh.r, sh.half + sh.r) : sh.type === 'cylinder' ? corners(sh.r, sh.r, sh.half)
        : sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : sh.type === 'heightfield' ? heightfieldCorners(sh) : Array.from({ length: sh.vertices.length / 3 }, (_, i) => [sh.vertices[3 * i], sh.vertices[3 * i + 1], sh.vertices[3 * i + 2]]);
    const q = b.rot ? { x: b.rot[0], y: b.rot[1], z: b.rot[2], w: b.rot[3] } : null, pts = local.map(p => (q ? rotate(q, p) : p).map((v, i) => v + b.at[i]));
    return boxOfPoints(pts);
}
/** The eight corners of a heightfield's box (body frame, metres). */
function heightfieldCorners(sh) {
    let lo = Infinity, hi = -Infinity;
    for (const h of sh.heights) { if (h < lo) lo = h; if (h > hi) hi = h; }
    return [-1, 1].flatMap(i => [-1, 1].flatMap(j => [lo, hi].map(z => [i * sh.sx / 2, j * sh.sy / 2, z])));
}
/**
 * A heightfield's collider, in Rapier's units (`k` per metre). Rapier's heightfield is a grid in its local x–z plane with
 * heights along y, its rows along z and its columns along x, heights column-major, given as cells (samples − 1). Turned
 * +90 degrees about X, local y is up and local z is south, so row r is the sample row ny − 1 − r. Each cell is two
 * triangles split on its south-west to north-east diagonal: the triangles the 3D app draws terrain with.
 */
export function heightfieldCollider(R, sh, k) {
    const { nx, ny } = sh, heights = new Float32Array(nx * ny);
    for (let ix = 0; ix < nx; ix++)
        for (let iy = 0; iy < ny; iy++)
            heights[ix * ny + (ny - 1 - iy)] = sh.heights[iy * nx + ix] * k;
    return R.ColliderDesc.heightfield(ny - 1, nx - 1, heights, { x: sh.sx * k, y: 1, z: sh.sy * k }).setRotation({ x: S, y: 0, z: 0, w: S });
}
/**
 * Rapier's units per metre. Its narrow phase has tolerances that do not scale with its length unit (on squared
 * distances, near f32's epsilon), so in metres a convex hull a few millimetres across meets a box tilted by a degree
 * with a contact of the wrong normal, millimetres out, and the box falls through it (Rapier 0.19.3 and 0.21.0 alike;
 * tests/workbench/tactile-skin.test.mjs, "any convex hull"). In millimetres those tolerances are microns. Rapier is told
 * lengths, speeds, forces, torques and inertias in its units; everything the engine reads and writes is SI
 * (MetreBody, MetreCollider).
 */
export const RAPIER_UNITS = 1000;
/** How near the ground its lowest body must be (m) for a person to be standing on it (`followGround`): a foot's origin stands 0.1 m up. */
const GROUND_FOLLOW_M = 0.3;
const vec3 = (v, k) => ({ x: v.x * k, y: v.y * k, z: v.z * k });
const unitVec = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** A body's place, turn and speed ({ x, y, z }, { x, y, z, w }, { x, y, z }); the world's frame for none. */
const poseOf = entry => entry ? [entry.rb.translation(), entry.rb.rotation(), entry.rb.linvel()] : [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0 }];
/** A Rapier collider read and written in metres. */
class MetreCollider {
    constructor(raw, k) { this.raw = raw; this.k = k; }
    get handle() { return this.raw.handle; }
    translation() { return vec3(this.raw.translation(), 1 / this.k); }
    rotation() { return this.raw.rotation(); }
    friction() { return this.raw.friction(); }
    setFriction(mu) { this.raw.setFriction(mu); }
    containsPoint(p) { return this.raw.containsPoint(vec3(p, this.k)); }
    /** The contact with another MetreCollider within `prediction` metres: distance and points in metres. */
    contactCollider(other, prediction) {
        const c = this.raw.contactCollider(other.raw, prediction * this.k), s = 1 / this.k;
        return c && { distance: c.distance * s, point1: vec3(c.point1, s), point2: vec3(c.point2, s), normal1: c.normal1, normal2: c.normal2 };
    }
}
/** A held body's number in a frame: its index among the layout's bodies that move (world/sim.js simLayout). */
const heldIndexOf = layout => new Map(layout.bodies.map((b, i) => [b.id, i]));
/** A Rapier rigid body read and written in SI units (metres, m/s, N, N·m, kg·m²). */
class MetreBody {
    constructor(raw, k) { this.raw = raw; this.k = k; this.pieces = new Map(); }
    get handle() { return this.raw.handle; }
    translation() { return vec3(this.raw.translation(), 1 / this.k); }
    rotation() { return this.raw.rotation(); }
    linvel() { return vec3(this.raw.linvel(), 1 / this.k); }
    angvel() { return this.raw.angvel(); }
    mass() { return this.raw.mass(); }
    effectiveAngularInertia() { const M = this.raw.effectiveAngularInertia(), s = 1 / (this.k * this.k); return { m11: M.m11 * s, m22: M.m22 * s, m33: M.m33 * s, m12: M.m12 * s, m13: M.m13 * s, m23: M.m23 * s }; }
    velocityAtPoint(p) { return vec3(this.raw.velocityAtPoint(vec3(p, this.k)), 1 / this.k); }
    setTranslation(p, wake) { this.raw.setTranslation(vec3(p, this.k), wake); }
    setRotation(q, wake) { this.raw.setRotation(q, wake); }
    setLinvel(v, wake) { this.raw.setLinvel(vec3(v, this.k), wake); }
    setAngvel(w, wake) { this.raw.setAngvel(w, wake); }
    setNextKinematicTranslation(p) { this.raw.setNextKinematicTranslation(vec3(p, this.k)); }
    setNextKinematicRotation(q) { this.raw.setNextKinematicRotation(q); }
    addForce(f, wake) { this.raw.addForce(vec3(f, this.k), wake); }
    addTorque(t, wake) { this.raw.addTorque(vec3(t, this.k * this.k), wake); }
    addForceAtPoint(f, p, wake) { this.raw.addForceAtPoint(vec3(f, this.k), vec3(p, this.k), wake); }
    applyImpulse(j, wake) { this.raw.applyImpulse(vec3(j, this.k), wake); }
    applyTorqueImpulse(t, wake) { this.raw.applyTorqueImpulse(vec3(t, this.k * this.k), wake); }
    applyImpulseAtPoint(j, p, wake) { this.raw.applyImpulseAtPoint(vec3(j, this.k), vec3(p, this.k), wake); }
    worldCom() { return vec3(this.raw.worldCom(), 1 / this.k); }
    resetForces(wake) { this.raw.resetForces(wake); }
    resetTorques(wake) { this.raw.resetTorques(wake); }
    wakeUp() { this.raw.wakeUp(); }
    isDynamic() { return this.raw.isDynamic(); }
    /** The body's own colliders (its shape's pieces); a contact pair's copies of them come after (SimEngine.buildContacts). */
    numColliders() { return this.own ?? this.raw.numColliders(); }
    collider(i) { const raw = this.raw.collider(i); return this.pieces.get(raw.handle) ?? this.pieces.set(raw.handle, new MetreCollider(raw, this.k)).get(raw.handle); }
}
/**
 * A convex piece's collider, its points in Rapier's units. Eight points on the corners of a box are a cuboid: Rapier
 * meets a cuboid with a contact of the box's faces, while a box-shaped hull's contact moves between its features, and
 * thin pieces resting on each other jitter (the eyeglasses' folded arms, about 0.7 mm into each other, still moved
 * 2 cm/s after 4 s as hulls and rest as cuboids: 3d-design/src/sim/assetPhysics.test.ts). The shape is the same either
 * way. Any other piece is its hull, or null when its points are degenerate. Rapier is given the points; where its hull
 * of them fails (its collider would hold no shape and throw when added), it is given the hull's own vertices instead
 * (the exocortex helmet's r3-09 resistors, 752 points of a tessellation: "expected instance of OA", and the live world
 * never started), and where that fails too, the hull's own faces (`convexMesh`).
 */
export function convexCollider(R, points) {
    const box = boxOf(points);
    if (!box) {
        const made = desc => {
            let raw;
            try {
                raw = desc?.shape.intoRaw();
            }
            catch { }
            raw?.free?.();
            return raw ? desc : null;
        };
        const direct = made(R.ColliderDesc.convexHull(Float32Array.from(points.flat())));
        if (direct)
            return direct;
        // Where Rapier's hull of the hull's vertices fails too (the care unit's bottom rail, a 5.7 m channel 48 mm
        // across), the hull's own faces are its shape.
        const hull = convexHull(points);
        return hull ? made(R.ColliderDesc.convexHull(Float32Array.from(hull.points.flat()))) ?? made(R.ColliderDesc.convexMesh(Float32Array.from(hull.points.flat()), Uint32Array.from(hull.faces.flat()))) : null;
    }
    const q = quatOf(box.R);
    return R.ColliderDesc.cuboid(...box.half).setTranslation(...box.c).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
}
/** The box whose corners are these eight points, { c, half, R (row-major, its columns the box's axes) }, or null. */
export function boxOf(points) {
    if (points.length !== 8)
        return null;
    const p0 = points[0], d = points.slice(1).map(p => [p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], tol = 1e-6 * Math.hypot(...d[6]);
    if (!(Math.hypot(...d[0]) > tol))
        return null;
    // The edges from p0: the nearest corner, then the nearest square to it, then the nearest square to both.
    const e = [d[0]];
    for (const v of d.slice(1))
        if (e.length < 3 && e.every(a => Math.abs(dot(a, v)) <= tol * Math.hypot(...a)))
            e.push(v);
    if (e.length < 3)
        return null;
    const len = e.map(v => Math.hypot(...v));
    // Every corner is p0 plus a sum of some of the three edges.
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(m => [0, 1, 2].map(k => p0[k] + (m & 1 ? e[0][k] : 0) + (m & 2 ? e[1][k] : 0) + (m & 4 ? e[2][k] : 0)));
    if (!points.every(p => corners.some(c => Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]) <= tol)))
        return null;
    const u = e.map((v, i) => v.map(x => x / len[i]));
    // A right-handed frame: the third axis is the cross of the first two (the box is the same either way).
    u[2] = [u[0][1] * u[1][2] - u[0][2] * u[1][1], u[0][2] * u[1][0] - u[0][0] * u[1][2], u[0][0] * u[1][1] - u[0][1] * u[1][0]];
    return { c: [0, 1, 2].map(k => p0[k] + (e[0][k] + e[1][k] + e[2][k]) / 2), half: len.map(l => l / 2), R: [0, 1, 2].flatMap(r => [u[0][r], u[1][r], u[2][r]]) };
}
/**
 * One field of a sensing channel's `sense`, checked: { field, beams: { from_mm, to_mm, step_mm?, count? } } (lines in
 * the model's frame, the n-th moved by n × step), { field, zones: [{ value, center_mm, size_mm }] } (boxes in the
 * model's frame), or { field, joint: { name, below | above } } (a joint of the machine, its model's units).
 */
/** A stock box's top as a grid of heights (body frame, m), its volume and its first mass. */
function stockOf(b) {
    const { hx, hy, hz } = b.shape, cell = b.stock.cell_mm / 1000, nx = Math.max(1, Math.round(2 * hx / cell)), ny = Math.max(1, Math.round(2 * hy / cell));
    const volume = 8 * hx * hy * hz;
    return { hx, hy, hz, cell: 2 * hx / nx, nx, ny, top: new Float64Array(nx * ny).fill(hz), removed: 0, volume, mass: b.mass ?? (b.density ?? 1000) * volume };
}
function senseOf(x, where, model) {
    const v3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    if (!x || typeof x.field !== 'string' || !x.field)
        throw Error(`${where}: a sensed field names itself (field)`);
    if (x.beams) {
        const b = x.beams, count = b.count ?? 1, step_mm = b.step_mm ?? [0, 0, 0];
        if (!v3(b.from_mm) || !v3(b.to_mm) || !v3(step_mm) || !(Number.isInteger(count) && count >= 1))
            throw Error(`${where}: beams is { from_mm, to_mm, step_mm?, count? }: points in mm and a whole count`);
        return { field: x.field, beams: { from_mm: b.from_mm, to_mm: b.to_mm, step_mm, count } };
    }
    if (x.zones) {
        if (!Array.isArray(x.zones) || !x.zones.length || !x.zones.every(z => Number.isFinite(z?.value) && v3(z.center_mm) && v3(z.size_mm) && z.size_mm.every(s => s > 0)))
            throw Error(`${where}: zones is [{ value, center_mm, size_mm }]`);
        return { field: x.field, zones: x.zones };
    }
    const j = x.joint, index = model.joints.findIndex(m => m.name === j?.name);
    if (index < 0 || (Number.isFinite(j.below) === Number.isFinite(j.above)))
        throw Error(`${where}: joint is { name: a joint of the machine, below | above }`);
    return { field: x.field, joint: { index, ...(Number.isFinite(j.below) ? { below: j.below } : { above: j.above }) } };
}
/**
 * The collision groups (Rapier: 16 membership bits over 16 filter bits; two colliders touch when each one's membership
 * meets the other's filter). Bit 15 (FIXED_GROUP) is the fixed bodies' alone: every other collider is a member of none
 * of it (MOVER_GROUPS), so a ghost, whose filter is that bit alone, touches the fixed bodies and nothing else
 * (docs/fpv-walker.md § decisions 5). Each robot of bodies is a member of 8 of the other 15 groups and filters the rest:
 * a unit never touches itself, and two units with different sets of 8 always touch (neither set holds the other).
 * C(15, 8) = 6435 units; one bit each held only 16, and a hall of 20 people, 6 forklifts and 10 AMRs is 36.
 */
const FIXED_GROUP = 0x8000, MOVER_GROUPS = ((0x7fff << 16) | 0xffff) >>> 0;
/** A robot of bodies' groups: the k-th set of 8, filtering every other group, or (a ghost) the fixed bodies' alone. */
const unitGroups = (k, ghost) => ((UNIT_GROUPS[k] << 16) | (ghost ? FIXED_GROUP : 0xffff & ~UNIT_GROUPS[k])) >>> 0;
const UNIT_GROUPS = (() => {
    const out = [];
    for (let m = 0; m < 1 << 15; m++) {
        let n = 0;
        for (let x = m; x; x &= x - 1)
            n++;
        if (n === 8)
            out.push(m);
    }
    return out;
})();

export class SimEngine {
    /** Build the scene (validated, parameters resolved with `overrides`). `rapier` is an initialised Rapier module. */
    constructor(sourceScene, { rapier, overrides = {}, devices = {}, nedoWeights = null } = {}) {
        // A robot of bodies (its definition floats: a person, a humanoid) is its bodies and constraints (sim-bodies.js).
        const placedBodies = placeBodyRobots(sourceScene, devices);
        sourceScene = placedBodies.scene;
        // Each robot of bodies, with its definition: a G1's LowCmd reads its joints by name (g1.js g1Model).
        // A scene given already placed names each robot of bodies on its root body (`robot`): the same people.
        this.people = placedBodies.people.length ? placedBodies.people : (sourceScene.bodies ?? []).filter(b => b.robot && devices[b.robot.device]).map(b => ({ id: b.unit, device: b.robot.device, definition: devices[b.robot.device], at: b.robot.at, yaw: b.robot.yaw ?? 0, ...(b.robot.ghost ? { ghost: true } : {}) }));
        // An operations system's entities are bodies of the scene: each item's pool of them (sim-ops-bridge.js).
        sourceScene = opsScene(sourceScene);
        // Preserve optional physical-contact charging & thermal parameters on batteries/docks across validateSim.
        const BATTERY_EXTRA_KEYS = ['charger_contact_id', 'contact_body', 'dock_body', 'thermal_mass_j_per_c', 'cooling_w_per_c'];
        const DOCK_EXTRA_KEYS = ['contact_id', 'dock_body', 'contact_body'];
        const batteryExtras = new Map(), dockExtras = new Map();
        const stripExtras = (list, keys, map) => Array.isArray(list) ? list.map(item => {
            if (!item || typeof item !== 'object') return item;
            let cleaned = null, ext = null;
            for (const k of keys) {
                if (k in item) {
                    cleaned ??= { ...item };
                    ext ??= {};
                    ext[k] = item[k];
                    delete cleaned[k];
                }
            }
            if (ext && item.id !== undefined) map.set(item.id, ext);
            return cleaned ?? item;
        }) : list;
        // Preserve optional bidirectional multiphysics coupler config across validateSim.
        const MULTIPHYSICS_TOP_KEYS = ['multiphysics', 'softTissues', 'vibrationStructures', 'thermalFrictionCouplings', 'electromechanicalJoints'];
        const hasMultiphysics = MULTIPHYSICS_TOP_KEYS.some(k => sourceScene[k] !== undefined);
        let multiphysicsConfig = null;
        if (hasMultiphysics) {
            multiphysicsConfig = {
                ...(sourceScene.multiphysics && typeof sourceScene.multiphysics === 'object' ? sourceScene.multiphysics : {}),
            };
            if (sourceScene.softTissues !== undefined)
                multiphysicsConfig.softTissues = [...(multiphysicsConfig.softTissues ?? []), ...sourceScene.softTissues];
            if (sourceScene.vibrationStructures !== undefined)
                multiphysicsConfig.vibrationStructures = [...(multiphysicsConfig.vibrationStructures ?? []), ...sourceScene.vibrationStructures];
            if (sourceScene.thermalFrictionCouplings !== undefined)
                multiphysicsConfig.thermalFrictionCouplings = [...(multiphysicsConfig.thermalFrictionCouplings ?? []), ...sourceScene.thermalFrictionCouplings];
            if (sourceScene.electromechanicalJoints !== undefined)
                multiphysicsConfig.electromechanicalJoints = [...(multiphysicsConfig.electromechanicalJoints ?? []), ...sourceScene.electromechanicalJoints];
        }
        let validatedSource = (sourceScene.batteries || sourceScene.docks || hasMultiphysics)
            ? {
                ...sourceScene,
                ...(sourceScene.batteries ? { batteries: stripExtras(sourceScene.batteries, BATTERY_EXTRA_KEYS, batteryExtras) } : {}),
                ...(sourceScene.docks ? { docks: stripExtras(sourceScene.docks, DOCK_EXTRA_KEYS, dockExtras) } : {}),
            }
            : sourceScene;
        if (hasMultiphysics) {
            for (const k of MULTIPHYSICS_TOP_KEYS)
                delete validatedSource[k];
        }
        validateSim(validatedSource);
        const { scene, values } = resolveSim(validatedSource, overrides);
        if (multiphysicsConfig)
            scene.multiphysics = multiphysicsConfig;
        for (const b of scene.batteries ?? []) {
            const ext = batteryExtras.get(b.id);
            if (ext) Object.assign(b, ext);
        }
        for (const d of scene.docks ?? []) {
            const ext = dockExtras.get(d.id);
            if (ext) Object.assign(d, ext);
        }
        sourceScene = validatedSource;
        if (!rapier && ((scene.bodies ?? []).length || (scene.robots ?? []).length))
            throw Error('a simulation with bodies or robots needs an initialised Rapier module');
        this.devices = { ...devices };
        this.nedoWeights = nedoWeights;
        // What it was built from and every act on it since, in order at its step: its save (sim-save.js).
        this.source = { scene: sourceScene, overrides };
        this.history = [];
        this.R = rapier;
        this.scene = scene;
        this.values = values;
        this.hz = scene.hz;
        this.dt = 1 / scene.hz;
        this.layout = simLayout(scene);
        this.heldIndex = heldIndexOf(this.layout);
        this.recordEvery = Math.max(1, Math.round(scene.hz / (scene.record_hz ?? Math.min(scene.hz, 30))));
        this.step_ = 0;
        this.grab = null;
        this.tracks = new Map();
        this.build();
    }
    build() {
        const { R, scene } = this, g = scene.gravity ?? [0, 0, -9.81], k = this.k = RAPIER_UNITS, L = v => v * k;
        this.gravity = g;
        this.world = R ? new R.World({ x: L(g[0]), y: L(g[1]), z: L(g[2]) }) : null;
        if (this.world) {
            this.world.timestep = this.dt;
            if (scene.iterations)
                this.world.numSolverIterations = scene.iterations;
            this.world.lengthUnit = (scene.length_unit ?? 1) * k;
            this.world.integrationParameters.normalizedAllowedLinearError = ALLOWED_PENETRATION * k / this.world.lengthUnit;
            if (scene.contact_hz)
                this.world.integrationParameters.contact_natural_frequency = scene.contact_hz;
        }
        this.bodies = new Map();
        this.bodyList = [];
        this.bodyByHandle = new Map();
        this.v0 = new Map();
        // The people who are ghosts now (a placement's `ghost`, then the `ghost` command), and each robot of bodies'
        // set of collision groups (unitGroups) by its unit.
        this.ghosts = new Set((this.people ?? []).filter(p => p.ghost).map(p => p.id));
        // The ground sets a `ground` command gave (groundCommand): each set's bodies, by id and Rapier handle.
        this.grounds = new Map();
        const robotGroups = this.unitGroupOf = new Map();
        for (const b of scene.bodies ?? []) {
            const kin = b.type === 'kinematic', desc = (b.type === 'fixed' ? R.RigidBodyDesc.fixed() : kin ? (b.motion ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.kinematicVelocityBased()) : R.RigidBodyDesc.dynamic()).setTranslation(...b.at.map(L));
            if (b.rot)
                desc.setRotation({ x: b.rot[0], y: b.rot[1], z: b.rot[2], w: b.rot[3] });
            if (b.vel && !b.motion)
                desc.setLinvel(...b.vel.map(L));
            if (b.angvel && !b.motion)
                desc.setAngvel({ x: b.angvel[0], y: b.angvel[1], z: b.angvel[2] });
            if (b.linear_damping)
                desc.setLinearDamping(b.linear_damping);
            if (b.angular_damping)
                desc.setAngularDamping(b.angular_damping);
            if (b.ccd)
                desc.setCcdEnabled(true);
            const rb = new MetreBody(this.world.createRigidBody(desc), k), sh = b.shape, cds = this.shapeColliders(b);
            if (b.inertia) {
                // The body's stated mass properties go on its first collider; its other pieces add none.
                // Rapier reads them in the collider's own frame: a piece that is a box is a cuboid placed and turned in
                // the body (convexCollider, its axes ordered by edge length), so the body's centre and the principal axes
                // are both put in the box's frame. Else a vehicle whose first piece stands off its centre had its mass
                // there and fell over, and the axes were turned with the box (a forklift's chassis inertia was 67 % off).
                const c = b.inertia.com ?? [0, 0, 0], f = b.inertia.frame ?? [0, 0, 0, 1], [ix, iy, iz] = b.inertia.principal.map(i => i * k * k);
                const t = cds[0].translation ?? { x: 0, y: 0, z: 0 }, r = cds[0].rotation ?? { x: 0, y: 0, z: 0, w: 1 };
                const cl = rotate({ x: -r.x, y: -r.y, z: -r.z, w: r.w }, [L(c[0]) - t.x, L(c[1]) - t.y, L(c[2]) - t.z]);
                cds[0].setMassProperties(b.mass, { x: cl[0], y: cl[1], z: cl[2] }, { x: ix, y: iy, z: iz }, qmul({ x: -r.x, y: -r.y, z: -r.z, w: r.w }, { x: f[0], y: f[1], z: f[2], w: f[3] }));
                for (const cd of cds.slice(1))
                    cd.setDensity(0);
            }
            else if (b.mass !== undefined) {
                // A stated mass over several pieces: each takes its share of their volume, as one solid of one density.
                const vol = sh.type === 'hulls' ? sh.pieces.map(p => convexHull(p)?.volume ?? 0) : [1], total = vol.reduce((a, v) => a + v, 0) || 1;
                cds.forEach((cd, i) => cd.setMass(b.mass * (vol[i] ?? 0) / total));
            }
            else
                for (const cd of cds)
                    cd.setDensity((b.density ?? 1000) / (k * k * k));
            for (const cd of cds) {
                cd.setFriction(b.friction ?? 0.5).setRestitution(b.restitution ?? 0);
                // A sensor is a place (a reach's target): it takes up no room, so nothing touches it or stops on it.
                if (b.sensor)
                    cd.setSensor(true);
                // The bodies of one robot (a unit's bodies that draw its nodes) do not collide with each other: each such
                // unit is a collision group of its own (Rapier: 16 membership bits over 16 filter bits).
                if (b.nodes) {
                    const k = robotGroups.get(b.unit) ?? robotGroups.set(b.unit, robotGroups.size).get(b.unit);
                    if (k >= UNIT_GROUPS.length)
                        throw Error(`body ${b.id}: a scene has at most ${UNIT_GROUPS.length} robots of bodies`);
                    cd.setCollisionGroups(unitGroups(k, this.ghosts.has(b.unit)));
                }
                else if (b.type !== 'fixed')
                    cd.setCollisionGroups(MOVER_GROUPS);
                try {
                    this.world.createCollider(cd, rb.raw);
                }
                catch (e) {
                    // Rapier names only its own class ("expected instance of B"): the body and its shape are what to fix.
                    throw Error(`body ${b.id}: its ${sh.type} collider could not be made (${e instanceof Error ? e.message : String(e)})`);
                }
            }
            rb.own = cds.length;
            const entry = { id: b.id, rb, spec: b, index: this.bodyList.length, descs: cds, ...(b.stock ? { stock: stockOf(b) } : {}) };
            this.bodyByHandle.set(rb.handle, entry);
            this.bodies.set(b.id, entry);
            this.bodyList.push(entry);
        }
        // The colliders a robot's links stop on: every fixed body's, but a robot's own bodies (a unit's nodes).
        // Each with its box in the world, so a link's piece far from it is never asked for a contact.
        this.linkOf = new Map();
        this.fixedBodies = this.bodyList.filter(b => b.spec.type === 'fixed' && !b.spec.sensor).map(b => ({ body: b, colliders: Array.from({ length: b.rb.numColliders() }, (_, i) => b.rb.collider(i)), box: worldBox(b.spec) }));
        this.buildContacts();
        // Balance aids (a body's `assist`): pure internal joint-torque upright/heading/ankle/stepping control.
        this.assists = this.bodyList.filter(b => b.spec.assist).map(b => ({
            body: b, spec: b.spec.assist, heading: null, vx: 0, vy: 0, gait: 0, crouch: 0, freeArms: true,
            torque: [0, 0, 0], walk: { active: false, swing: 0, u: 0, swStart: null, crouchNow: 0, obsT: 0 }
        }));
        // A person (a unit whose body has a balance aid) moves only by its joints' torques and its contacts: none of its
        // bodies is placed by a path or held in place (personMove refuses the commands that would).
        this.personUnits = new Set(this.assists.map(a => a.body.spec.unit).filter(Boolean));
        for (const b of this.bodyList)
            if (this.personUnits.has(b.spec.unit) && (b.spec.type === 'fixed' || b.spec.type === 'kinematic' || b.spec.motion))
                throw Error(`body ${b.id}: a person's body is never ${b.spec.motion ? 'moved by a motion' : b.spec.type}: a person moves only by its joints' torques and its contacts`);
        // What each unit of bodies is asked to do (`goal`): the newest goal, read by its controller (sensors()).
        this.units = bodyUnits(scene);
        this.goals = new Map();
        // A G1's high-level commands (`loco`) and its arm SDK's (`arm_sdk`): the newest of each, read by its controller.
        this.locos = new Map();
        this.lidarNext = new Map();
        this.armSdks = new Map();
        // Each battery: its charge now (Wh), thermal state (°C), energy ledger (J), and what it gave last step.
        this.batteries = (scene.batteries ?? []).map(b => {
            const wh = b.capacity_wh * (b.soc ?? 100) / 100;
            const open = b.v_empty + (b.v_full - b.v_empty) * (wh / b.capacity_wh);
            return {
                spec: b,
                wh,
                initial_wh: wh,
                voltage: open,
                current: 0,
                power: 0,
                charging: 0,
                temp_c: 22,
                thermal_loss_w: 0,
                energy_in_j: 0,
                energy_out_j: 0,
                thermal_shutdown: false,
            };
        });
        this.docks = scene.docks ?? [];
        // Authoritative actuator effort & energy accounting + persistent device/tissue lifecycle tracker (plain-data state).
        this.actuatorAccounting = {};
        this.lifecycleTracker = new DeviceLifecycleTracker();
        this.lifecycle = this.lifecycleTracker.state;
        // Each person's face (`faces`): its expression's units now, and the path in time a `face` command gave them.
        this.faces = new Map((scene.faces ?? []).map(f => [f.unit, { names: f.names, w: new Float64Array(f.names.length), path: null }]));
        // Each person's mind (`minds`: personality, emotions, beliefs, thoughts, gaze), mutable by `mind` commands.
        this.minds = new Map((scene.minds ?? []).map(m => [m.unit, structuredClone({ personality: m.personality, emotions: m.emotions, beliefs: m.beliefs, thoughts: m.thoughts, gaze: m.gaze ?? null })]));
        // What each unit says of itself (`status`: a controller's report of its goal), and what holds what (`hold`).
        this.statuses = new Map();
        this.holds = new Map();
        this.cutting = (scene.bodies ?? []).some(b => b.stock);
        this.interlocks = scene.interlocks ?? [];
        this.trips = [];
        this.robots = [];
        for (const r of scene.robots ?? [])
            this.robots.push(this.makeRobot(r));
        this.air = scene.air ? airOf(scene.air) : null;
        this.aircraft = (scene.aircraft ?? []).map(entry => {
            const def = this.devices[entry.device];
            if (!def)
                throw Error(`aircraft ${entry.id}: no definition was given for ${entry.device}`);
            const model = airframeOf(def, entry.device);
            return { id: entry.id, entry, model, state: flightState(model, entry, this.air.at(0)), pilot: null };
        });
        this.joints = new Map();
        // Each turn of a joint with dofs (its own and its dofs'), by the id a motor command names.
        this.turns = new Map();
        this.jointValues = new Map();
        this.torqueMotors = [];
        this.pdMotors = [];
        this.screws = [];
        // A mate (`engage`) waits until its anchors meet (stepMates); every other constraint holds from the start.
        this.mates = [];
        for (const c of scene.constraints ?? [])
            c.engage ? this.mates.push({ c, engaged: false }) : this.join(c);
        // What holds what from the start (a driver in its seat, a tool in a hand).
        for (const h of scene.holds ?? [])
            this.holdCommand({ within: 0.6, ...h });
        this.grids = (scene.grids ?? []).map(spec => ({ spec, grid: createGrid(spec), stats: new Float64Array(3), record: recordEvery(spec.record) === 1 }));
        // Refuse now, with the reason, a grid whose stable step this engine's step would overrun by too much.
        for (const gr of this.grids)
            stepsFor(gr.spec, this.dt, gr.grid);
        this.particles = (scene.particles ?? []).map((spec, i) => ({ spec, set: createParticles(spec, { seed: (scene.seed ?? 0) * 1000 + i }), record: recordEvery(spec.record) === 1 }));
        this.benches = [];
        this.buildEquations();
        // Each operations system whose locations the scene shows is joined to the bodies (sim-ops-bridge.js).
        for (const y of this.systems)
            if (y.spec.kind === 'operations' && opsPhysical(y.spec))
                y.bridge = createOpsBridge(this, y);
        this.frameSize = this.layout.fields.length;
        this.tmpFrame = new Float64Array(this.frameSize);
        this._frameLayout = null;
        this.buildReach();
        // Unified bidirectional multiphysics coupler: null (zero step overhead) unless declared on scene.
        this.coupler = (scene.multiphysics && scene.multiphysics.enabled !== false)
            ? new MultiphysicsCoupler(scene.multiphysics, { gravity: this.gravity, dt: this.dt })
            : null;
    }
    /** The collider descriptions of a body's shape (Rapier's units), before its mass, friction and groups are set. */
    shapeColliders(b) {
        const { R } = this, k = this.k, L = v => v * k, sh = b.shape;
        // Capsules and cylinders run along the body's Z; Rapier's run along Y, so the collider is turned +90 degrees about X.
        const hull = (points, what) => {
            const cd = convexCollider(R, points.map(p => p.map(L)));
            if (!cd)
                throw Error(`body ${b.id}: ${what} points are degenerate (all on a plane or a line)`);
            return cd;
        };
        if (sh.type === 'box')
            return [R.ColliderDesc.cuboid(L(sh.hx), L(sh.hy), L(sh.hz))];
        if (sh.type === 'sphere')
            return [R.ColliderDesc.ball(L(sh.r))];
        if (sh.type === 'capsule')
            return [R.ColliderDesc.capsule(L(sh.half), L(sh.r)).setRotation({ x: S, y: 0, z: 0, w: S })];
        if (sh.type === 'cylinder')
            return [R.ColliderDesc.cylinder(L(sh.half), L(sh.r)).setRotation({ x: S, y: 0, z: 0, w: S })];
        if (sh.type === 'hull')
            return [hull(sh.points, 'its hull')];
        if (sh.type === 'hulls')
            return sh.pieces.map((p, i) => hull(p, `its hulls piece ${i + 1}'s`));
        if (sh.type === 'heightfield')
            return [heightfieldCollider(R, sh, k)];
        return [R.ColliderDesc.trimesh(Float32Array.from(sh.vertices, L), Uint32Array.from(sh.indices))];
    }
    /**
     * `ground { id, bodies }` (docs/formats.md § the simulation session, "ground"): the fixed bodies of set `id` are
     * these now (the Matrix's terrain round the walker and its buildings); the set's bodies before are taken out after
     * these are put in, so what stands on a patch given again as it was stands on. `bodies: []` removes the set. A
     * ground's bodies are the world's, not the scene's: no frame holds them (a view draws its own ground), and a `reset`
     * takes them out (the scene starts again as its file says). The people's walk maps read them (`groundBodies`): a
     * heightfield is the ground a map measures heights from, a building's mesh is in the way. → { bodies }.
     */
    groundCommand(cmd) {
        const taken = new Set([...this.bodies.keys(), ...[...this.grounds].filter(([id]) => id !== cmd.id).flatMap(([, g]) => g.bodies.map(b => b.id))]);
        const no = groundProblem(cmd, taken);
        if (no)
            throw Error(no);
        const { R } = this, k = this.k, made = cmd.bodies.map(b => {
            const desc = R.RigidBodyDesc.fixed().setTranslation(b.at[0] * k, b.at[1] * k, b.at[2] * k);
            if (b.rot)
                desc.setRotation({ x: b.rot[0], y: b.rot[1], z: b.rot[2], w: b.rot[3] });
            const cds = this.shapeColliders(b), rb = this.world.createRigidBody(desc);
            for (const cd of cds) {
                cd.setFriction(b.friction ?? 0.5).setRestitution(b.restitution ?? 0);
                if (b.sensor)
                    cd.setSensor(true);
                this.world.createCollider(cd, rb);
            }
            return { id: b.id, handle: rb.handle };
        });
        this.followGround(this.grounds.get(cmd.id)?.specs ?? [], cmd.bodies);
        for (const b of this.grounds.get(cmd.id)?.bodies ?? []) {
            const rb = this.world.getRigidBody(b.handle);
            if (rb)
                this.world.removeRigidBody(rb);
        }
        made.length ? this.grounds.set(cmd.id, { bodies: made, specs: cmd.bodies, n: (this.grounds.get(cmd.id)?.n ?? 0) + 1 }) : this.grounds.delete(cmd.id);
        // What slept on a ground that is gone falls.
        for (const e of this.dynamicList)
            e.rb.wakeUp();
        return { bodies: made.length };
    }
    /**
     * A person standing on a set's ground goes with it when the set is given again higher or lower under it: each of its
     * bodies is moved by the change of the ground (the heightfields', `groundAt`) under its lowest body, when that body
     * was within `GROUND_FOLLOW_M` of the ground it stood on. The first set of an id is measured against the height the
     * person was placed at: a walker's spawn read the ground drawn then, and its first patch may be finer. The Matrix's patch sharpens under a walker (a finer tile
     * stands tens of centimetres off the coarse one it replaces); without this the ground rose through its feet, and the
     * solver left the walker sunk to its knees (tests/workbench/matrix-walk-ground.test.mjs).
     */
    followGround(was, now) {
        if (!this.people?.length)
            return;
        const before = groundAt(was), after = groundAt(now);
        for (const p of this.people) {
            const mine = this.bodyList.filter(e => e.spec.unit === p.id && e.spec.type !== 'fixed');
            if (!mine.length)
                continue;
            const low = mine.map(e => e.rb.translation()).reduce((a, b) => (b.z < a.z ? b : a));
            // The first set is measured against the height the person was placed at (the ground its spawn read).
            const a = was.length ? before(low.x, low.y) : (p.at?.[2] ?? null), b = after(low.x, low.y);
            if (a === null || b === null || Math.abs(low.z - a) > GROUND_FOLLOW_M || Math.abs(b - a) < 1e-4)
                continue;
            for (const e of mine) {
                const t = e.rb.translation();
                e.rb.setTranslation({ x: t.x, y: t.y, z: t.z + b - a }, true);
            }
        }
    }
    /**
     * The bodies of the ground sets now (`ground` commands), as they were given, and a key that changes whenever a set
     * does: what a walk map adds to the scene's own bodies (sim-paths.js mapFor).
     */
    groundBodies() {
        const sets = [...this.grounds].sort(([a], [b]) => (a < b ? -1 : 1));
        return { key: sets.map(([id, g]) => `${id}#${g.n}`).join(';'), bodies: sets.flatMap(([, g]) => g.specs ?? []) };
    }
    /** The grid of the fixed bodies a mover may come near (stepReach); null where the scene is small or what moves cannot be bounded. */
    buildReach() {
        this.reach = null;
        this.dynamicList = this.bodyList.filter(b => b.spec.type !== 'fixed' && b.spec.type !== 'kinematic');
        const scene = this.scene, fixed = this.bodyList.filter(b => b.spec.type === 'fixed' && b.rb.numColliders() > 0);
        if (!this.world || fixed.length <= REACH_MIN_FIXED || (scene.particles ?? []).length || (scene.aircraft ?? []).length)
            return;
        const named = new Set([...(scene.constraints ?? []).flatMap(c => [c.a, c.b]), ...(scene.contacts ?? []).flatMap(c => [c.a, c.b].flat()), ...(scene.holds ?? []).flatMap(h => [h.body, h.by])].filter(x => typeof x === 'string'));
        const cell = v => Math.floor(v / REACH_CELL_M), key = (x, y, z) => ((x + 4096) * 8192 + (y + 4096)) * 8192 + (z + 4096);
        const cells = new Map(), bodies = [];
        for (const b of fixed) {
            if (named.has(b.id))
                continue;
            const [lo, hi] = worldBox(b.spec), l = lo.map(cell), h = hi.map(cell);
            if ((h[0] - l[0] + 1) * (h[1] - l[1] + 1) * (h[2] - l[2] + 1) > REACH_MAX_CELLS)
                continue;
            const i = bodies.length;
            // By handle: a snapshot's world is a new one (sim-snapshot.js rebind). `on` is unknown until the first check sets it.
            bodies.push({ handles: Array.from({ length: b.rb.numColliders() }, (_, c) => b.rb.raw.collider(c).handle), on: null, seen: -1, lo, hi, sensor: !!b.spec.sensor });
            for (let x = l[0]; x <= h[0]; x++)
                for (let y = l[1]; y <= h[1]; y++)
                    for (let z = l[2]; z <= h[2]; z++) {
                        const k = key(x, y, z), list = cells.get(k);
                        list ? list.push(i) : cells.set(k, [i]);
                    }
        }
        // Each mover's reach about where it is: the farthest point of its shape from it.
        const movers = this.bodyList.filter(b => b.spec.type !== 'fixed').map(b => {
            const [lo, hi] = worldBox({ ...b.spec, at: [0, 0, 0], rot: undefined });
            return { rb: b.rb, r: Math.hypot(Math.max(-lo[0], hi[0]), Math.max(-lo[1], hi[1]), Math.max(-lo[2], hi[2])) };
        });
        // `on`: the bodies that may be in the world now (all, until the first check); `marked`: those this check wants.
        this.reach = { cells, bodies, movers, cell, key, check: 0, on: bodies.slice(), marked: [] };
    }
    /** Every fixed body within `r` of [x, y, z] (m) is marked wanted in this check. */
    reachMark(x, y, z, r) {
        const R = this.reach, { cell, key, cells, bodies } = R;
        const x0 = cell(x - r), x1 = cell(x + r), y0 = cell(y - r), y1 = cell(y + r), z0 = cell(z - r), z1 = cell(z + r);
        for (let i = x0; i <= x1; i++)
            for (let j = y0; j <= y1; j++)
                for (let k = z0; k <= z1; k++) {
                    const list = cells.get(key(i, j, k));
                    if (list)
                        for (const n of list) {
                            const b = bodies[n];
                            if (b.seen !== R.check) {
                                b.seen = R.check;
                                R.marked.push(b);
                            }
                        }
                }
    }
    /** Puts in the world the fixed bodies marked in this check and takes out the others. */
    reachApply() {
        const R = this.reach, w = this.world;
        for (const b of R.on)
            if (b.seen !== R.check) {
                b.on = false;
                for (const h of b.handles)
                    w.getCollider(h).setEnabled(false);
            }
        for (const b of R.marked)
            if (b.on !== true) {
                b.on = true;
                for (const h of b.handles)
                    w.getCollider(h).setEnabled(true);
            }
        R.on = R.marked;
        R.marked = [];
    }
    /** Each REACH_EVERY steps, the fixed bodies near a mover in the world and the others out of it (REACH_M). */
    stepReach() {
        const R = this.reach;
        if (!R || this.step_ % REACH_EVERY !== 0)
            return;
        R.check++;
        // The way a mover goes before the next check, from its speed now (twice it): what the world's state holds, so a
        // snapshot's engine puts the same bodies in the world as the engine it was taken of.
        const ahead = 2 * REACH_EVERY * this.dt, k = this.k;
        for (const m of R.movers) {
            const p = m.rb.raw.translation(), v = m.rb.raw.linvel();
            this.reachMark(p.x / k, p.y / k, p.z / k, m.r + REACH_M + ahead * Math.hypot(v.x, v.y, v.z) / k);
        }
        for (const r of this.robots) {
            const p = r.fk?.base?.p;
            if (p)
                this.reachMark(p[0], p[1], p[2], REACH_ROBOT_M);
        }
        this.reachApply();
    }
    /** The fixed bodies within `r` of `o` (m) that are out of the world now: what a lidar's rays meet past the movers' reach. */
    outOfReach(o, r) {
        const R = this.reach;
        if (!R)
            return [];
        R.check++;
        this.reachMark(o[0], o[1], o[2], r);
        const out = R.marked.filter(b => b.on === false && !b.sensor).map(b => ({ ...b, colliders: b.handles.map(h => this.world.getCollider(h)) }));
        R.marked = [];
        return out;
    }
    /**
     * The scene's contact pairs. Rapier mixes two colliders' friction (and restitution) by a rule of the pair's two
     * colliders, and its JavaScript hooks can only let a pair touch or not; nothing sets one pair's coefficient. So a
     * pair with its own coefficients touches through copies: each body of each side gets a copy of its colliders that
     * adds no mass, with the pair's coefficient (and its own for the one the pair leaves unstated), mixed by the mean.
     * The hook lets a copy touch only the other side's copies of the same contact, and keeps the two sides' own
     * colliders apart. Both copies of a pair hold the same coefficient, so the mean is exactly it. A pair that never
     * touches is only kept apart.
     */
    buildContacts() {
        const { R } = this, list = this.scene.contacts ?? [];
        this.contacts = [];
        this.hooks = null;
        this.events?.free();
        this.events = null;
        if (!list.length)
            return;
        // Rapier calls a step's hooks only in a step that is given an event queue; no collider asks for events, so it stays empty.
        this.events = new R.EventQueue(false);
        // A collider's handle -> its body index and the contact it is a copy for (-1: the body's own).
        const owner = new Map(), pairOf = new Map();
        const key = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);
        const AVERAGE = R.CoefficientCombineRule?.Average ?? 0, FILTER = R.ActiveHooks?.FILTER_CONTACT_PAIRS ?? 1, IMPULSES = R.SolverFlags?.COMPUTE_IMPULSE ?? 1;
        const own = new Set();
        list.forEach((c, ci) => {
            const sides = [contactSide(c.a), contactSide(c.b)], copies = c.collide !== false && (c.friction !== undefined || c.restitution !== undefined);
            for (const x of sides[0]) {
                const xi = this.bodies.get(x).index;
                for (const y of sides[1])
                    pairOf.set(key(xi, this.bodies.get(y).index), ci);
            }
            const side = ids => ids.map(id => {
                const e = this.bodies.get(id), base = Array.from({ length: e.rb.numColliders() }, (_, i) => e.rb.collider(i));
                for (const col of base) {
                    col.raw.setActiveHooks(FILTER);
                    own.add(col.handle);
                }
                if (!copies)
                    return { id, rb: e.rb, colliders: base };
                // A copy is made from the body's own collider descriptions, so it has its shape, its place and its groups.
                const made = e.descs.map(cd => {
                    cd.setDensity(0).setFriction(c.friction ?? e.spec.friction ?? 0.5).setFrictionCombineRule(AVERAGE).setRestitution(c.restitution ?? e.spec.restitution ?? 0).setRestitutionCombineRule(AVERAGE).setActiveHooks(FILTER);
                    const raw = this.world.createCollider(cd, e.rb.raw);
                    owner.set(raw.handle, { bodyIdx: e.index, copy: ci });
                    return new MetreCollider(raw, this.k);
                });
                return { id, rb: e.rb, colliders: made };
            });
            const [a, b] = sides.map(side);
            // apart: the two sides' own colliders do not touch (the pair touches through its copies, or never).
            this.contacts.push({ spec: c, a, b, apart: copies || c.collide === false, noCollide: c.collide === false, slot: undefined, bBodies: new Map(b.flatMap(s => s.colliders.map(x => [x.handle, this.bodies.get(s.id).rb]))), state: new Float64Array([0, 0, 0, NaN, NaN, NaN]) });
        });
        for (const e of this.bodyList)
            for (let i = 0; i < e.rb.numColliders(); i++) {
                const h = e.rb.collider(i).handle;
                if (own.has(h))
                    owner.set(h, { bodyIdx: e.index, copy: -1 });
            }
        this.hooks = {
            filterContactPair: (h1, h2) => {
                const p = owner.get(h1), q = owner.get(h2);
                // A copy touches only the other side's copy for the same contact.
                if (p?.copy >= 0 || q?.copy >= 0)
                    return p && q && p.copy === q.copy && pairOf.get(key(p.bodyIdx, q.bodyIdx)) === p.copy ? IMPULSES : null;
                // Two bodies' own colliders: a declared pair touches through its copies, or not at all.
                const ci = p && q ? pairOf.get(key(p.bodyIdx, q.bodyIdx)) : undefined;
                return ci !== undefined && this.contacts[ci].apart ? null : IMPULSES;
            },
            filterIntersectionPair: () => true,
        };
    }
    /**
     * After a step, what each contact pair did in it: the points the solver pushed (an impulse above 0), the normal force
     * on its a side (N), how fast a slides over b there (m/s, the force-weighted mean of each point's speed across the
     * normal) and the force-weighted centre of those points (m; NaN while none). Rapier 0.19.3 writes no friction
     * impulse back to a contact (its tangent impulses read 0 on a block held by friction), so the friction force is not
     * measured; slip says whether the pair sticks.
     */
    measureContacts() {
        // Rapier 0.19.3 sums a contact's impulses over its N substeps and once more (SimEngine.tactile): a body at rest
        // reports (N + 1)/N of its weight × dt.
        const N = this.world.numSolverIterations, perSecond = N / (N + 1) / this.dt, k = this.k;
        for (const c of this.contacts) {
            if (c.noCollide) {
                const st = c.state;
                const slot = c.slot;
                if (slot !== undefined) {
                    this.vars[slot] = st[0];
                    this.vars[slot + 1] = st[1];
                    this.vars[slot + 2] = st[2];
                    this.vars[slot + 3] = st[3];
                    this.vars[slot + 4] = st[4];
                    this.vars[slot + 5] = st[5];
                }
                continue;
            }
            let count = 0, normal = 0, slip = 0, wx = 0, wy = 0, wz = 0, w = 0;
            for (const s of c.a) {
                const A = s.rb;
                for (const col of s.colliders)
                    this.world.contactPairsWith(col.raw, other => {
                        const B = c.bBodies.get(other.handle);
                        if (!B)
                            return;
                        this.world.contactPair(col.raw, other, (m, flipped) => {
                            const nPts = m.numContacts();
                            if (!nPts)
                                return;
                            const ct = col.translation(), cq = col.rotation(), nv = m.normal();
                            for (let i = 0; i < nPts; i++) {
                                const impulse = m.contactImpulse(i) / k;
                                if (!(impulse > 0))
                                    continue;
                                const lp = flipped ? m.localContactPoint2(i) : m.localContactPoint1(i), q = rotate(cq, [lp.x / k, lp.y / k, lp.z / k]);
                                const p = { x: q[0] + ct.x, y: q[1] + ct.y, z: q[2] + ct.z }, va = A.velocityAtPoint(p), vb = B.velocityAtPoint(p);
                                const rx = va.x - vb.x, ry = va.y - vb.y, rz = va.z - vb.z, along = rx * nv.x + ry * nv.y + rz * nv.z;
                                const tang = Math.hypot(rx - along * nv.x, ry - along * nv.y, rz - along * nv.z);
                                count++;
                                // Optional instrumentation before a multi-body report loses the pair IDs.
                                if (this.onContactPoint) {
                                    const id = this.bodyByHandle.get(B.handle)?.id;
                                    this.onContactPoint(s.id, id, impulse * perSecond, tang, [p.x, p.y, p.z]);
                                }
                                normal += impulse;
                                slip += impulse * tang;
                                wx += impulse * p.x;
                                wy += impulse * p.y;
                                wz += impulse * p.z;
                                w += impulse;
                            }
                        });
                    });
            }
            const st = c.state;
            st[0] = count;
            st[1] = normal * perSecond;
            st[2] = w > 0 ? slip / w : 0;
            st[3] = w > 0 ? wx / w : NaN;
            st[4] = w > 0 ? wy / w : NaN;
            st[5] = w > 0 ? wz / w : NaN;
            const slot = c.slot;
            if (slot !== undefined) {
                this.vars[slot] = st[0];
                this.vars[slot + 1] = st[1];
                this.vars[slot + 2] = st[2];
                this.vars[slot + 3] = st[3];
                this.vars[slot + 4] = st[4];
                this.vars[slot + 5] = st[5];
            }
        }
    }
    /**
     * A cloth's vertices held on bodies (`cloth.hold`): each keeps the place in its body's frame it has in the scene as
     * written, and its velocity is that point's of the body. Held vertices weigh nothing to the solver (sim-cloth.js
     * clothPins), so the cloth hangs from them as from a pin that moves.
     */
    holdCloth(p, anchors) {
        const { x, v } = p.set, V = p.spec.cloth.mesh.vertices;
        // Each held vertex's place in its body's frame, from the scene as written (the mesh, the body's `at` and `rot`):
        // the same in a run and in one restored from a snapshot.
        p.held ??= p.spec.cloth.hold.map(h => {
            const b = anchors.find(a => a.id === h.body), at = b.entry.spec.at ?? [0, 0, 0], r = b.entry.spec.rot ?? [0, 0, 0, 1], inv = { x: -r[0], y: -r[1], z: -r[2], w: r[3] };
            return { b, vertices: h.vertices, local: h.vertices.map(i => rotate(inv, [V[3 * i] - at[0], V[3 * i + 1] - at[1], V[3 * i + 2] - at[2]])) };
        });
        for (const h of p.held) {
            const q = { x: h.b.q[0], y: h.b.q[1], z: h.b.q[2], w: h.b.q[3] }, lv = h.b.entry.rb.linvel(), av = h.b.entry.rb.angvel();
            h.vertices.forEach((i, k) => {
                const r = rotate(q, h.local[k]), o = 3 * i;
                x[o] = h.b.p[0] + r[0];
                x[o + 1] = h.b.p[1] + r[1];
                x[o + 2] = h.b.p[2] + r[2];
                v[o] = lv.x + av.y * r[2] - av.z * r[1];
                v[o + 1] = lv.y + av.z * r[0] - av.x * r[2];
                v[o + 2] = lv.z + av.x * r[1] - av.y * r[0];
            });
        }
    }
    /** Create the joint a constraint declares (at the start, or when a mate engages). */
    join(c) {
        const { R, k } = this, slides = c.type === 'prismatic';
        // In Rapier's units: lengths k, a turning motor's stiffness and damping k² (N·m per radian); a sliding one's
        // (N per metre) are unchanged, force and length both k.
        const A = this.bodies.get(c.a).rb.raw, B = this.bodies.get(c.b).rb.raw, a = { x: c.anchor_a[0] * k, y: c.anchor_a[1] * k, z: c.anchor_a[2] * k }, b = { x: c.anchor_b[0] * k, y: c.anchor_b[1] * k, z: c.anchor_b[2] * k }, ax = c.axis ? norm(c.axis) : null, axis = ax && { x: ax[0], y: ax[1], z: ax[2] };
        const id = { x: 0, y: 0, z: 0, w: 1 };
        // A generic joint locks the axes its mask names, in the joint frame whose X is the axis. A universal joint locks
        // the three translations and the twist (the two bends stay free); a cylindrical joint all but the slide along
        // and the turn about its axis; a planar joint the slide along its axis and the two tilts.
        const M = R.JointAxesMask, locked = { universal: M.LinX | M.LinY | M.LinZ | M.AngX, cylindrical: M.LinY | M.LinZ | M.AngY | M.AngZ, screw: M.LinY | M.LinZ | M.AngY | M.AngZ, planar: M.LinX | M.AngY | M.AngZ }[c.type];
        // A revolute joint with further turns (`dofs`) is a generic joint that holds the three slides and every turn
        // but its axis's and its dofs' (jointDofs).
        const dofs = c.dofs ? this.jointDofs(c) : null;
        const data = dofs ? R.JointData.generic(a, b, axis, dofs.mask) : c.type === 'fixed' ? R.JointData.fixed(a, id, b, id) : c.type === 'revolute' ? R.JointData.revolute(a, b, axis) : c.type === 'prismatic' ? R.JointData.prismatic(a, b, axis) : c.type === 'spherical' ? R.JointData.spherical(a, b) : locked !== undefined ? R.JointData.generic(a, b, axis, locked) : R.JointData.spring(c.spring.rest * k, c.spring.stiffness, c.spring.damping, a, b);
        const joint = this.world.createImpulseJoint(data, A, B, true);
        // The two bodies a joint holds do not collide with each other (a joint's anchors often sit on touching faces).
        joint.setContactsEnabled(false);
        // A revolute's or a prismatic's one free axis takes `setLimits`. A generic joint's limits are per axis
        // (the raw set's jointSetLimits): a cylindrical joint's `travel` bounds its slide and its `limits` its
        // turn; a planar joint's `limits` bound its turn about the plane's normal.
        if (dofs) {
            const raw = this.world.impulseJoints.raw;
            for (const d of dofs.turns) {
                d.joint = joint;
                if (d.limits)
                    raw.jointSetLimits(joint.handle, d.raw, ...(d.sign > 0 ? d.limits : [-d.limits[1], -d.limits[0]]));
                if (d.motor) {
                    raw.jointConfigureMotorModel(joint.handle, d.raw, R.MotorModel.ForceBased);
                    this.driveTurn(d, d.motor);
                }
                this.turns.set(d.id, d);
            }
        }
        else if (c.limits && (c.type === 'revolute' || c.type === 'prismatic'))
            joint.setLimits(c.limits[0] * (slides ? k : 1), c.limits[1] * (slides ? k : 1));
        else if ((c.type === 'cylindrical' || c.type === 'planar') && (c.limits || c.travel)) {
            const raw = this.world.impulseJoints.raw;
            if (c.limits)
                raw.jointSetLimits(joint.handle, 3, c.limits[0], c.limits[1]); // RawJointAxis.AngX
            if (c.travel)
                raw.jointSetLimits(joint.handle, 0, c.travel[0] * k, c.travel[1] * k); // RawJointAxis.LinX
        }
        // Rapier has no screw joint: the joint above leaves the turn and the slide free, and stepScrews ties them. It
        // moves b; when only a can move (a nut on a screw held by the world), the two change places. The turn and the
        // slide of a relative to b are those of b relative to a with their signs changed, so slide = lead x turn holds
        // as it is, and the limits change sign.
        if (c.type === 'screw')
        {
            const still = (id) => ['fixed', 'kinematic'].includes(this.bodies.get(id).spec.type);
            const swap = still(c.b) && !still(c.a);
            const k = swap ? { ...c, a: c.b, b: c.a, anchor_a: c.anchor_b, anchor_b: c.anchor_a, ...(c.limits ? { limits: [-c.limits[1], -c.limits[0]] } : {}) } : c;
            const sc = { c: k, A: this.bodies.get(k.a), B: this.bodies.get(k.b), ax, lead: c.pitch / (2 * Math.PI), prev: 0, turn: 0, s0: 0, spin: 0, vax: 0 };
            ({ th: sc.prev, slide: sc.s0 } = this.screwState(sc));
            ({ spin: sc.spin, vax: sc.vax } = this.screwRates(sc, rotate(sc.A.rb.rotation(), ax)));
            this.screws.push(sc);
        }
        if (c.motor && 'pd' in c.motor)
            // A joint actuator: its driver's PD law is applied as a torque each step (applyForces), not by Rapier's motor,
            // which has no torque limit.
            this.pdMotors.push({ id: c.id, c, a: this.bodies.get(c.a), b: this.bodies.get(c.b), axis: ax, max: c.motor.max, max_speed: c.motor.max_speed ?? Infinity, friction: c.motor.friction ?? 0, cmd: { q: 0, dq: 0, tau: 0, kp: 0, kd: 0, ...c.motor.pd }, q: 0, dq: 0, tau: 0, requestedTau: 0, admissibleTau: 0, powerW: 0 });
        else if (c.motor && 'torque' in c.motor)
            this.torqueMotors.push({ id: c.id, a: this.bodies.get(c.a), b: this.bodies.get(c.b), axis: ax, prismatic: c.type === 'prismatic', spec: c.motor, effort: 0, fn: this.env ? compileExpr(typeof c.motor.torque === 'number' ? String(c.motor.torque) : c.motor.torque, this.env(null, null)).fn : null });
        else if (c.motor && !dofs) {
            // Force-based: stiffness is N m / rad (or N / m) and damping N m s / rad, not scaled by the bodies' inertia.
            joint.configureMotorModel(R.MotorModel.ForceBased);
            this.drive(c, joint, c.motor);
        }
        this.joints.set(c.id, joint);
        if (JOINT_VALUES[c.type])
            for (const [vid, vax] of [[c.id, ax ?? [0, 0, 1]], ...(c.dofs ?? []).map(d => [d.id, norm(d.axis)])]) {
                const v = { A: this.bodies.get(c.a), B: this.bodies.get(c.b), c, ax: vax, k0: null, s0: 0, prev: 0, turn: 0 };
                const now = this.jointState(v);
                // Read from where the bodies would be at the joint's 0: placed turned by its `start` (a person's
                // starting pose), its reading starts at that angle.
                const st = vid === c.id && c.start ? c.start : 0;
                v.k0 = st ? qmul(now.k, { x: -vax[0] * Math.sin(st / 2), y: -vax[1] * Math.sin(st / 2), z: -vax[2] * Math.sin(st / 2), w: Math.cos(st / 2) }) : now.k;
                v.s0 = now.slide;
                v.o0 = now.off;
                this.jointValues.set(vid, v);
            }
        return joint;
    }
    /**
     * The turns of a joint with `dofs` as Rapier's generic joint has them. Its frame's X is the joint's axis and its Y
     * and Z the two axes Rapier derives from it (Frisvad's orthonormal basis, as Rapier's `orthonormal_basis`); each dof's
     * axis must lie along one of them, either way (a sign). Any dof axis at right angles works when the joint's axis is
     * along x, y or z of the bodies' frame, as a person's are. → { mask (the axes it holds), turns: [{ id, raw (Rapier's
     * axis), sign, limits, motor, c }] } (the joint's own turn first).
     */
    jointDofs(c) {
        const M = this.R.JointAxesMask, n = norm(c.axis), sg = n[2] >= 0 ? 1 : -1, a = -1 / (sg + n[2]), b = n[0] * n[1] * a;
        const t1 = [1 + sg * n[0] * n[0] * a, sg * b, -sg * n[0]], t2 = [b, sg + n[1] * n[1] * a, -n[1]];
        const turns = [{ id: c.id, raw: 3, sign: 1, limits: c.limits, motor: c.motor, c }];
        for (const d of c.dofs) {
            const u = norm(d.axis), on = [t1, t2].map(t => t[0] * u[0] + t[1] * u[1] + t[2] * u[2]), k = Math.abs(on[0]) > Math.abs(on[1]) ? 0 : 1;
            if (Math.abs(Math.abs(on[k]) - 1) > 1e-6)
                throw Error(`constraint ${c.id}: dof ${d.id}'s axis lies along neither axis the engine derives at right angles to the joint's (${t1.map(x => +x.toFixed(4))} or ${t2.map(x => +x.toFixed(4))}): give the joint an axis along x, y or z of its bodies' frame`);
            turns.push({ id: d.id, raw: 4 + k, sign: Math.sign(on[k]), limits: d.limits, motor: d.motor, c });
        }
        const free = new Set(turns.map(t => t.raw));
        return { mask: M.LinX | M.LinY | M.LinZ | (free.has(3) ? 0 : M.AngX) | (free.has(4) ? 0 : M.AngY) | (free.has(5) ? 0 : M.AngZ), turns };
    }
    /** A turn of a joint with dofs to its goal (force-based, Rapier's units: stiffness and damping k²). */
    driveTurn(d, { velocity, target, stiffness, damping }) {
        const raw = this.world.impulseJoints.raw, g = this.k * this.k;
        if (velocity !== undefined)
            raw.jointConfigureMotorVelocity(d.joint.handle, d.raw, d.sign * velocity, damping * g);
        else
            raw.jointConfigureMotorPosition(d.joint.handle, d.raw, d.sign * (target ?? 0), stiffness * g, damping * g);
    }
    /** What a motor command may name: a constraint with a position or velocity motor, or a turn of a joint's dofs. → { spec, drive(goal), a, b } or null. */
    motorOf(id) {
        const setMuscleTarget = (id, goal) => {
            const jm = this.muscleJoint?.get(id);
            if (jm && goal.target !== undefined)
                jm.target = goal.target;
        };
        const d = this.turns.get(id);
        if (d)
            return { spec: d, driveRaw: goal => this.driveTurn(d, goal), drive: goal => { setMuscleTarget(id, goal); this.driveTurn(d, goal); }, a: d.c.a, b: d.c.b };
        const c = (this.scene.constraints ?? []).find(x => x.id === id), joint = this.joints.get(id);
        if (!c?.motor || 'torque' in c.motor || !joint)
            return c ? { spec: c, drive: null, driveRaw: null, joint, a: c.a, b: c.b } : null;
        return { spec: c, driveRaw: goal => this.drive(c, joint, goal), drive: goal => { setMuscleTarget(id, goal); this.drive(c, joint, goal); }, a: c.a, b: c.b };
    }
    /** A force-based motor's goal, in Rapier's units: a slide's target and speed k, a turn's stiffness and damping k². */
    drive(c, joint, { velocity, target, stiffness, damping }) {
        const k = this.k, slides = c.type === 'prismatic', len = slides ? k : 1, gain = slides ? 1 : k * k;
        if (velocity !== undefined)
            joint.configureMotorVelocity(velocity * len, damping * gain);
        else
            joint.configureMotorPosition((target ?? 0) * len, stiffness * gain, damping * gain);
    }
    /** Current external contact impulses on one body (metres, inward normal, N s).
     * Use the same solver-iteration correction as contact reports and robotLoads. */
    forEachBodyContact(id, visit) {
        const rb = this.bodies.get(id)?.rb;
        if (!rb) return;
        const N = this.world.numSolverIterations, scale = N / (N + 1) / this.k;
        for (let j = 0; j < rb.numColliders(); j++) {
            const col = rb.collider(j);
            this.world.contactPairsWith(col.raw, other => {
                const body = this.bodyByHandle.get(other.parent()?.handle);
                if (!body) return;
                this.world.contactPair(col.raw, other, (m, flipped) => {
                    const n = m.normal(), sign = flipped ? 1 : -1;
                    const ct = col.translation(), cq = col.rotation();
                    for (let i = 0; i < m.numContacts(); i++) {
                        const impulse = m.contactImpulse(i) * scale;
                        if (!(impulse > 0)) continue;
                        const lp = flipped ? m.localContactPoint2(i) : m.localContactPoint1(i);
                        if (!lp) continue;
                        const p = rotate(cq, [lp.x / this.k, lp.y / this.k, lp.z / this.k]);
                        visit(body, [ct.x+p[0], ct.y+p[1], ct.z+p[2]], [sign*n.x, sign*n.y, sign*n.z], impulse);
                    }
                });
            });
        }
    }
    /**
     * A joint's relative rotation now (b's in a's frame), its turn about the axis since it started (radians, in
     * (-pi, pi]; `frame` unwraps it), and its slide along the axis (m, from a's anchor to b's).
     */
    jointState(v) {
        const qa = v.A.rb.rotation(), qb = v.B.rb.rotation(), pa = v.A.rb.translation(), pb = v.B.rb.translation(), ax = v.ax;
        const k = qmul({ x: -qa.x, y: -qa.y, z: -qa.z, w: qa.w }, qb);
        let th = 0;
        if (v.k0) {
            const d = qmul({ x: -v.k0.x, y: -v.k0.y, z: -v.k0.z, w: v.k0.w }, k);
            // A joint with dofs reads each turn as its motor and limits do: the turn's share of the rotation's
            // quaternion, sin(angle / 2) along its axis; a revolute's one turn is exact either way.
            th = v.c.dofs ? 2 * Math.asin(Math.max(-1, Math.min(1, Math.sign(d.w || 1) * (d.x * ax[0] + d.y * ax[1] + d.z * ax[2])))) : 2 * Math.atan2(d.x * ax[0] + d.y * ax[1] + d.z * ax[2], d.w);
            if (th > Math.PI)
                th -= 2 * Math.PI;
            else if (th < -Math.PI)
                th += 2 * Math.PI;
        }
        const wa = rotate(qa, v.c.anchor_a), wb = rotate(qb, v.c.anchor_b), u = rotate(qa, ax);
        const slide = (pb.x + wb[0] - pa.x - wa[0]) * u[0] + (pb.y + wb[1] - pa.y - wa[1]) * u[1] + (pb.z + wb[2] - pa.z - wa[2]) * u[2];
        // b's anchor from a's, in a's axes (a planar joint's two slides).
        const off = rotate({ x: -qa.x, y: -qa.y, z: -qa.z, w: qa.w }, [pb.x + wb[0] - pa.x - wa[0], pb.y + wb[1] - pa.y - wa[1], pb.z + wb[2] - pa.z - wa[2]]);
        return { k, th, slide, off };
    }
    /**
     * After a step: hold every screw to slide = pitch x turn / 2 pi, couple its axial load to its turn, and hold the
     * turn within `limits`. The turn is unwrapped across steps (never re-read from a quaternion's one-turn range) and
     * measured from the joint's start, so the error does not accumulate: each step puts b back on the line, and its
     * velocity along the axis on the lead of its spin.
     *
     * The screw has one degree of freedom, the turn. Its inertia is b's inertia about the axis plus b's mass x lead^2
     * (lead = pitch / 2 pi). In one step Rapier gives b an axial impulse J (gravity, forces, contacts) and a torque
     * impulse T about the axis, each as if b were free. The turn takes T + e x lead x J. When the load drives the
     * motion (back-drive), e is the back-drive `efficiency` (0 when it is 0 or less, or absent: the load cannot turn the
     * screw). When the turn drives against the load (lifting), e is 1: forward losses are not modelled. When neither
     * moves the turn, friction holds it still.
     */
    stepScrews() {
        const dt = this.dt;
        for (const sc of this.screws) {
            const { A, B, lead } = sc, { th, u } = this.screwState(sc);
            let d = th - sc.prev;
            if (d > Math.PI)
                d -= 2 * Math.PI;
            else if (d < -Math.PI)
                d += 2 * Math.PI;
            sc.turn += d;
            sc.prev = th;
            if (B.spec.type === 'fixed' || B.spec.type === 'kinematic')
                continue;
            const { spin: now, vax } = this.screwRates(sc, u);
            const M = B.rb.effectiveAngularInertia(), I = M.m11 * u[0] * u[0] + M.m22 * u[1] * u[1] + M.m33 * u[2] * u[2] + 2 * (M.m12 * u[0] * u[1] + M.m13 * u[0] * u[2] + M.m23 * u[1] * u[2]);
            const m = B.rb.mass(), inertia = I + m * lead * lead;
            const torque = I * (now - sc.spin), load = lead * m * (vax - sc.vax);
            const back = sc.spin + (torque + Math.max(0, sc.c.efficiency ?? 0) * load) / inertia, lift = sc.spin + (torque + load) / inertia;
            let spin = load === 0 || lift * load < 0 ? lift : back * load > 0 ? back : 0;
            // Rapier has already turned b at `now` through this step; the turn moves on by what the coupling changed.
            let turn = sc.turn + (spin - now) * dt;
            const lim = sc.c.limits;
            if (lim && (turn <= lim[0] || turn >= lim[1])) {
                turn = Math.min(lim[1], Math.max(lim[0], turn));
                if ((turn === lim[0] && spin < 0) || (turn === lim[1] && spin > 0))
                    spin = 0;
            }
            if (turn !== sc.turn)
                this.turnScrew(sc, u, turn - sc.turn);
            sc.turn = turn;
            const wb = B.rb.angvel(), dw = spin - now;
            B.rb.setAngvel({ x: wb.x + dw * u[0], y: wb.y + dw * u[1], z: wb.z + dw * u[2] }, true);
            const err = sc.s0 + lead * sc.turn - this.screwState(sc).slide, pb = B.rb.translation();
            B.rb.setTranslation({ x: pb.x + err * u[0], y: pb.y + err * u[1], z: pb.z + err * u[2] }, true);
            const va = A.rb.linvel(), vb = B.rb.linvel();
            const dv = va.x * u[0] + va.y * u[1] + va.z * u[2] + lead * spin - (vb.x * u[0] + vb.y * u[1] + vb.z * u[2]);
            B.rb.setLinvel({ x: vb.x + dv * u[0], y: vb.y + dv * u[1], z: vb.z + dv * u[2] }, true);
            sc.spin = spin;
            sc.vax = lead * spin;
        }
    }
    /** A screw's spin of b relative to a about the axis (rad/s) and b's velocity along it relative to a (m/s). */
    screwRates(sc, u) {
        const va = sc.A.rb.linvel(), vb = sc.B.rb.linvel(), wA = sc.A.rb.angvel(), wB = sc.B.rb.angvel();
        return { spin: (wB.x - wA.x) * u[0] + (wB.y - wA.y) * u[1] + (wB.z - wA.z) * u[2], vax: (vb.x - va.x) * u[0] + (vb.y - va.y) * u[1] + (vb.z - va.z) * u[2] };
    }
    /** Turn b by `phi` radians about the screw's axis line (through b's anchor); the unwrapped reading moves with it. */
    turnScrew(sc, u, phi) {
        const rb = sc.B.rb, qb = rb.rotation(), pb = rb.translation(), s = Math.sin(phi / 2);
        const r = { w: Math.cos(phi / 2), x: u[0] * s, y: u[1] * s, z: u[2] * s };
        const q = { w: r.w * qb.w - r.x * qb.x - r.y * qb.y - r.z * qb.z, x: r.w * qb.x + r.x * qb.w + r.y * qb.z - r.z * qb.y, y: r.w * qb.y - r.x * qb.z + r.y * qb.w + r.z * qb.x, z: r.w * qb.z + r.x * qb.y - r.y * qb.x + r.z * qb.w };
        const wb = rotate(qb, sc.c.anchor_b), arm = rotate(r, [-wb[0], -wb[1], -wb[2]]);
        rb.setRotation(q, true);
        rb.setTranslation({ x: pb.x + wb[0] + arm[0], y: pb.y + wb[1] + arm[1], z: pb.z + wb[2] + arm[2] }, true);
        const th = sc.prev + phi;
        sc.prev = th - 2 * Math.PI * Math.round(th / (2 * Math.PI));
    }
    /** A screw's turn of b relative to a (radians, in (-pi, pi]), its slide along the axis (m), and the axis in the world. */
    screwState(sc) {
        const { A, B, ax } = sc, qa = A.rb.rotation(), qb = B.rb.rotation(), pa = A.rb.translation(), pb = B.rb.translation();
        const k = { x: -qa.x, y: -qa.y, z: -qa.z, w: qa.w };
        const q = { w: k.w * qb.w - k.x * qb.x - k.y * qb.y - k.z * qb.z, x: k.w * qb.x + k.x * qb.w + k.y * qb.z - k.z * qb.y, y: k.w * qb.y - k.x * qb.z + k.y * qb.w + k.z * qb.x, z: k.w * qb.z + k.x * qb.y - k.y * qb.x + k.z * qb.w };
        let th = 2 * Math.atan2(q.x * ax[0] + q.y * ax[1] + q.z * ax[2], q.w);
        if (th > Math.PI)
            th -= 2 * Math.PI;
        else if (th < -Math.PI)
            th += 2 * Math.PI;
        const wa = rotate(qa, sc.c.anchor_a), wb = rotate(qb, sc.c.anchor_b), u = rotate(qa, ax);
        const slide = (pb.x + wb[0] - pa.x - wa[0]) * u[0] + (pb.y + wb[1] - pa.y - wa[1]) * u[1] + (pb.z + wb[2] - pa.z - wa[2]) * u[2];
        return { th, slide, u };
    }
    /**
     * After a step: a mate engages when its anchors, as the two bodies carry them now, are within `engage.within`
     * metres (and its axis within `engage.angle`), and neither body is held by a gripper (a part is placed, then let
     * go, then it seats). Engaged, it is an ordinary joint of the scene and stays one.
     */
    stepMates() {
        for (const m of this.mates) {
            if (m.engaged)
                continue;
            const c = m.c, A = this.bodies.get(c.a), B = this.bodies.get(c.b);
            if (this.robots.some(r => r.held && (r.held.body === A || r.held.body === B)))
                continue;
            const pa = A.rb.translation(), qa = A.rb.rotation(), pb = B.rb.translation(), qb = B.rb.rotation(), wa = rotate(qa, c.anchor_a), wb = rotate(qb, c.anchor_b);
            const d = Math.hypot(pa.x + wa[0] - pb.x - wb[0], pa.y + wa[1] - pb.y - wb[1], pa.z + wa[2] - pb.z - wb[2]);
            if (d > c.engage.within)
                continue;
            if (c.engage.angle !== undefined) {
                const ax = norm(c.axis), ua = rotate(qa, ax), ub = rotate(qb, ax), cos = ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2];
                if (Math.acos(Math.min(1, Math.max(-1, cos))) > c.engage.angle)
                    continue;
            }
            this.join(c);
            m.engaged = true;
            A.rb.wakeUp();
            B.rb.wakeUp();
        }
    }
    /** The mates that hold now (their constraint ids, in the scene's order). */
    engaged() { return this.mates.filter(m => m.engaged).map(m => m.c.id); }
    /** A robot of the scene, built from its definition (see the top): its model, state and kinematic link bodies. */
    makeRobot(entry) {
        const def = this.devices[entry.device];
        if (!def)
            throw Error(`robot ${entry.id}: the engine was not given ${entry.device} (the definition it names is read before the simulation starts)`);
        const model = robotModel(def, entry.device), placed = placeRobot(entry, model), place = placement(entry), state = robotState(model, placed.q);
        state.servoEffort = new Float64Array(model.joints.length);
        const fk = forward(model, state.q, place), { R } = this;
        const links = model.links.map(l => {
            if (!l.hulls.length)
                return { link: l, rb: null, colliders: [] };
            const k = this.k, f = fk.frames[l.joint], q = quatOf(f.R), rb = new MetreBody(this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(...f.p.map(v => v * k)).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })), k);
            const colliders = l.hulls.map(h => {
                const cd = convexCollider(R, h.map(p => p.map(v => v * k)));
                if (!cd)
                    throw Error(`robot ${entry.id}: a link's collision piece in ${entry.device} is degenerate`);
                // A cutter's pieces pass through what they touch: it removes stock (cut), it does not push it.
                return new MetreCollider(this.world.createCollider(cd.setFriction(l.friction ?? 0.5).setSensor(model.cutter?.joint === l.joint).setCollisionGroups(MOVER_GROUPS), rb.raw), k);
            });
            // Each piece's bounding sphere in the link's frame: a cheap test before Rapier is asked for a contact.
            return { link: l, rb, colliders, spheres: l.hulls.map(sphereOf) };
        });
        // The layout lists the joints in the scene's order; the model in the chain's.
        const order = Object.keys(entry.joints).map(n => model.joints.findIndex(j => j.name === n));
        // Its tactile skins (tactile.js): each on the link of the joint it names, which must have a collision body.
        const skins = (def.channels ?? []).filter(c => c?.format === TACTILE).map(c => {
            const joint = model.joints.findIndex(j => j.name === c.skin?.link), link = links.find(l => l.link.joint === joint && l.rb);
            if (!link)
                throw Error(`robot ${entry.id}: the skin of channel ${c.id} is on ${c.skin?.link}, which is no joint of ${entry.device} with a collision body`);
            return { channel: c.id, joint, link, grid: taxelGrid(c.skin) };
        });
        // The channel each joint is on: what a command to it is, for the scene's interlocks.
        const chainChannel = (def.channels ?? []).find(c => c?.kinematics && c?.dynamics)?.id, tree = def.dynamics ?? (def.channels ?? []).find(c => c?.dynamics?.bodies)?.dynamics;
        const treeOwn = def.dynamics ? null : (def.channels ?? []).find(c => c?.dynamics?.bodies)?.id;
        const jointChannel = model.joints.map(j => chainChannel ?? tree?.joints?.[j.name]?.channel ?? treeOwn);
        const channelJoint = model.joints.map(j => chainChannel ? j.name : tree?.joints?.[j.name]?.joint ?? j.name);
        const senses = (def.channels ?? []).filter(c => Array.isArray(c?.sense)).map(c => ({ channel: c.id, fields: c.sense.map((x, i) => senseOf(x, `robot ${entry.id}: channel ${c.id} sense[${i}]`, model)) }));
        const robot = { id: entry.id, entry, model, place, state, links, order, fk, held: null, queue: [], substeps: substepsFor(model, this.dt), contact: null, depths: null, skins, senses, jointChannel, channelJoint, tripped: new Set(), base: this.baseOf(entry, model, place) };
        for (const l of links)
            for (const c of l.colliders)
                this.linkOf.set(c.handle, { robot, link: l });
        return robot;
    }
    /**
     * The parts of a robot no joint moves (its definition's `dynamics.base_hulls_mm`), as one fixed body where the robot
     * stands: frames, beds, guards and fences stop what falls on them and the links of other robots. Its own links are
     * not stopped by it (stopOnFixed skips it): they are drawn inside it at their joints.
     */
    baseOf(entry, model, place) {
        if (!model.baseHulls.length)
            return null;
        const { R } = this, k = this.k, P = place.R, p = [0, 1, 2].map(i => place.p[i] + P[3 * i] * model.base.p[0] + P[3 * i + 1] * model.base.p[1] + P[3 * i + 2] * model.base.p[2]);
        const Rm = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => P[3 * i] * model.base.R[j] + P[3 * i + 1] * model.base.R[3 + j] + P[3 * i + 2] * model.base.R[6 + j])), q = quatOf(Rm);
        const rb = new MetreBody(this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(p[0] * k, p[1] * k, p[2] * k).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })), k);
        const colliders = model.baseHulls.map(h => {
            const cd = convexCollider(R, h.map(x => x.map(v => v * k)));
            if (!cd)
                throw Error(`robot ${entry.id}: a base collision piece in ${entry.device} is degenerate`);
            return new MetreCollider(this.world.createCollider(cd.setFriction(model.baseFriction ?? 0.5), rb.raw), k);
        });
        // Its box in the world, for stopOnFixed's cheap test.
        const pts = model.baseHulls.flat().map(x => [0, 1, 2].map(i => p[i] + Rm[3 * i] * x[0] + Rm[3 * i + 1] * x[1] + Rm[3 * i + 2] * x[2]));
        const base = { body: { spec: { id: `${entry.id}:base`, type: 'fixed' }, robot: entry.id }, rb, colliders, box: boxOfPoints(pts) };
        this.fixedBodies.push(base);
        return base;
    }
    /**
     * How far each link's collision piece is inside each fixed body or another robot's moving link at the joints `q`:
     * { '<piece>:<collider>': { depth (m), link, body } }, the pairs that touch only. The links' bodies are put at `q`
     * (and any nearby other robot's links at its current `fk`) to ask Rapier; `moved` keeps where each was, for the
     * caller to put back.
     */
    fixedDepths(r, q, moved) {
        const out = new Map(), fk = forward(r.model, q, r.place), near = [], nearRobots = [];
        const ownSpheres = [];
        for (const l of r.links) {
            if (!l.rb || r.model.cutter?.joint === l.link.joint)
                continue;
            const f = fk.frames[l.link.joint], R = f.R;
            l.spheres.forEach(({ c, r: rad }, k) => {
                const w = [0, 1, 2].map(i => f.p[i] + R[3 * i] * c[0] + R[3 * i + 1] * c[1] + R[3 * i + 2] * c[2]);
                ownSpheres.push({ l, f, k, w, rad });
                for (const F of this.fixedBodies)
                    if ([0, 1, 2].every(i => w[i] + rad >= F.box[0][i] && w[i] - rad <= F.box[1][i]))
                        near.push({ l, f, k, F });
            });
        }
        if (this.robots.length > 1 && ownSpheres.length && !r.model.cutter) {
            for (const o of this.robots) {
                if (o === r || o.model.cutter)
                    continue;
                for (const ol of o.links) {
                    if (!ol.rb || o.model.cutter?.joint === ol.link.joint)
                        continue;
                    const of = o.fk.frames[ol.link.joint], oR = of.R;
                    ol.spheres.forEach(({ c, r: orad }, ok) => {
                        const ow = [0, 1, 2].map(i => of.p[i] + oR[3 * i] * c[0] + oR[3 * i + 1] * c[1] + oR[3 * i + 2] * c[2]);
                        for (const s of ownSpheres) {
                            const dx = s.w[0] - ow[0], dy = s.w[1] - ow[1], dz = s.w[2] - ow[2], lim = s.rad + orad;
                            if (dx * dx + dy * dy + dz * dz <= lim * lim)
                                nearRobots.push({ l: s.l, f: s.f, k: s.k, o, ol, of, ok });
                        }
                    });
                }
            }
        }
        if (!near.length && !nearRobots.length)
            return out;
        const put = (rb, f) => {
            if (!moved.has(rb))
                moved.set(rb, { p: rb.translation(), q: rb.rotation() });
            const o = quatOf(f.R);
            rb.setTranslation({ x: f.p[0], y: f.p[1], z: f.p[2] }, false);
            rb.setRotation({ x: o[0], y: o[1], z: o[2], w: o[3] }, false);
        };
        for (const { l, f } of near)
            put(l.rb, f);
        for (const { l, f, ol, of } of nearRobots) {
            put(l.rb, f);
            put(ol.rb, of);
        }
        this.world.propagateModifiedBodyPositionsToColliders();
        for (const { l, k, F } of near) {
            if ((F.body.spec.nodes && F.body.spec.unit === r.id) || F.body.robot === r.id)
                continue;
            for (const c of F.colliders) {
                const hit = l.colliders[k].contactCollider(c, 0);
                if (hit && hit.distance < 0)
                    out.set(`${l.colliders[k].handle}:${c.handle}`, { depth: -hit.distance, link: l.link, body: F.body });
            }
        }
        for (const { l, k, o, ol, ok } of nearRobots) {
            const oc = ol.colliders[ok], hit = l.colliders[k].contactCollider(oc, 0);
            if (hit && hit.distance < 0) {
                const jname = o.model.joints[ol.link.joint]?.name ?? 'link';
                out.set(`${l.colliders[k].handle}:${oc.handle}`, { depth: -hit.distance, link: l.link, body: { spec: { id: `${o.id}:${jname}`, type: 'kinematic' }, robot: o.id } });
            }
        }
        return out;
    }
    /**
     * After a robot's joints stepped from `before`: a joint whose step presses a link further into a fixed body than it
     * was (by more than CONTACT_SLOP) stalls at first contact, its speed zero. A position servo against a hard stop
     * does this: it drives toward its goal until the load stops it, and its encoder reads where it stopped. The joints
     * are tried one by one, so a joint whose motion does not press in (a gripper that opens, an arm that lifts) moves
     * on while another stalls. A pose already inside a body may move out of it, never further in.
     */
    stopOnFixed(r, before) {
        const st = r.state, after = Float64Array.from(st.q), moved = new Map();
        try {
            this.stall(r, before, after, moved);
        }
        finally {
            for (const [rb, { p, q }] of moved) {
                rb.setTranslation(p, false);
                rb.setRotation(q, false);
            }
            if (moved.size)
                this.world.propagateModifiedBodyPositionsToColliders();
        }
    }
    stall(r, before, after, moved) {
        const st = r.state, allowed = this.robots.length > 1 || !r.depths ? this.fixedDepths(r, before, moved) : r.depths;
        const pressing = depths => { for (const [k, d] of depths)
            if (d.depth > Math.max(allowed.get(k)?.depth ?? 0, CONTACT_SLOP))
                return d; return null; };
        let depths = this.fixedDepths(r, after, moved), hit = pressing(depths);
        if (!hit) {
            r.depths = depths;
            r.contact = null;
            return;
        }
        const q = Float64Array.from(before), stalled = [];
        let first = hit;
        for (let i = 0; i < q.length; i++) {
            if (after[i] === before[i])
                continue;
            q[i] = after[i];
            if (!(hit = pressing(depths = this.fixedDepths(r, q, moved))))
                continue;
            // The furthest part of this joint's step that does not press in (a 1/256 of a step: well under a micron).
            let lo = 0, hi = 1;
            for (let k = 0; k < 8; k++) {
                const mid = (lo + hi) / 2;
                q[i] = before[i] + (after[i] - before[i]) * mid;
                pressing(this.fixedDepths(r, q, moved)) ? hi = mid : lo = mid;
            }
            q[i] = before[i] + (after[i] - before[i]) * lo;
            st.qd[i] = 0;
            stalled.push(i);
            first = hit;
        }
        st.q.set(q);
        r.fk = forward(r.model, st.q, r.place);
        r.depths = this.fixedDepths(r, st.q, moved);
        r.contact = stalled.length ? { body: first.body.spec.id, link: r.model.joints[first.link.joint]?.name ?? null, joints: stalled.map(i => r.model.joints[i].name), step: this.step_ } : null;
    }
    /**
     * What each sensing channel of the scene's robots reads now (a channel's `sense`, docs/devices.md § sensing in a
     * simulation): [{ robot, device, channel, values: { <field>: number } }]. A field of `beams` counts the beams
     * (straight lines in the model's frame) that something other than the robot itself crosses; one of `zones` is the
     * largest `value` of the boxes a dynamic body or another robot's link is inside; one of `joint` is 1 while the
     * robot's joint is below (or above) its threshold, else 0.
     */
    sensors(only = null) {
        const out = [], R = this.R, k = this.k;
        for (const r of this.robots) {
            if (!r.senses.length || (only && only.robot !== r.id))
                continue;
            const own = new Set([...r.links.flatMap(l => l.colliders.map(c => c.handle)), ...(r.base?.colliders.map(c => c.handle) ?? [])]);
            const B = r.fk.base, at = p => [0, 1, 2].map(i => B.p[i] + (B.R[3 * i] * p[0] + B.R[3 * i + 1] * p[1] + B.R[3 * i + 2] * p[2]) / 1000);
            const notOwn = c => !own.has(c.handle);
            for (const ch of r.senses) {
                if (only && only.channel !== ch.channel)
                    continue;
                const values = {};
                for (const f of ch.fields) {
                    if (f.beams) {
                        let broken = 0;
                        for (let b = 0; b < f.beams.count; b++) {
                            const o = at(f.beams.from_mm.map((v, i) => v + f.beams.step_mm[i] * b)), e = at(f.beams.to_mm.map((v, i) => v + f.beams.step_mm[i] * b)), d = e.map((v, i) => v - o[i]), len = Math.hypot(...d);
                            const hit = this.world.castRay(new R.Ray({ x: o[0] * k, y: o[1] * k, z: o[2] * k }, { x: d[0] / len, y: d[1] / len, z: d[2] / len }), len * k, true, undefined, undefined, undefined, undefined, notOwn);
                            if (hit)
                                broken++;
                        }
                        values[f.field] = broken;
                    }
                    else if (f.zones) {
                        let v = 0;
                        const q = quatOf(B.R);
                        for (const z of f.zones) {
                            const c = at(z.center_mm), shape = new R.Cuboid(...z.size_mm.map(x => x / 2000 * k));
                            this.world.intersectionsWithShape({ x: c[0] * k, y: c[1] * k, z: c[2] * k }, { x: q[0], y: q[1], z: q[2], w: q[3] }, shape, col => {
                                const body = col.parent(), e = body ? this.bodyByHandle.get(body.handle) : null;
                                if (!own.has(col.handle) && ((e && e.rb.isDynamic()) || this.linkOf.has(col.handle)))
                                    v = Math.max(v, z.value);
                                return true;
                            });
                        }
                        values[f.field] = v;
                    }
                    else {
                        const x = r.state.q[f.joint.index];
                        values[f.field] = (f.joint.below !== undefined ? x < f.joint.below : x > f.joint.above) ? 1 : 0;
                    }
                }
                out.push({ robot: r.id, device: r.entry.device, channel: ch.channel, values });
            }
        }
        // A unit of bodies reads what its definition senses by its joints (a reach truck's mast reached out, a tugger's
        // presence pedal up), on the channel that says it.
        for (const g of this.unitGuards().values())
            for (const [channel, fields] of g.senses)
                if (!only || (only.robot === g.unit && only.channel === channel))
                    out.push({ robot: g.unit, device: g.device, channel, values: Object.fromEntries(fields.map(f => [f.field, this.unitSensed(g, f)])) });
        // A unit of bodies reads its goal channel: what it was last asked to do (`goal`), and the step it was asked at.
        for (const [unit, goal] of this.goals ?? [])
            if (!only || (only.robot === unit && only.channel === 'goal'))
                out.push({ robot: unit, channel: 'goal', values: structuredClone(goal) });
        // A robot of torque actuators (a G1): its joints' actuators, its feet's and hands' contact forces, its battery,
        // its lidar when its definition declares one (`lidar` channel), and what its loco service and arm SDK were asked.
        // These are the simulation's truth: a controller reads them through its sensing model (g1.js createSensing).
        for (const person of this.people ?? []) {
            const unit = person.id, want = ch => !only || (only.robot === unit && only.channel === ch), prefix = `${unit}-`;
            if (!this.pdMotors.some(m => m.id.startsWith(prefix)))
                continue;
            if (want('actuators'))
                out.push({ robot: unit, channel: 'actuators', values: Object.fromEntries(this.pdMotors.filter(m => m.id.startsWith(prefix)).map(m => [m.id, { q: m.q, dq: m.dq, tau: m.tau }])) });
            const model = (() => { try { return this.g1Of(unit); } catch { return null; } })();
            if (model && want('contacts'))
                out.push({ robot: unit, channel: 'contacts', values: this.contactForces([...model.body.feet, ...model.body.hands, ...(model.body.fingers ?? [])].filter(Boolean)) });
            const bat = this.batteries.find(b => b.spec.unit === unit);
            if (bat && want('battery'))
                out.push({ robot: unit, channel: 'battery', values: { soc: 100 * bat.wh / bat.spec.capacity_wh, wh: bat.wh, voltage: bat.voltage, current: bat.current, power: bat.power, charging: bat.charging, temp_c: bat.temp_c, thermal_loss_w: bat.thermal_loss_w, thermal_shutdown: bat.thermal_shutdown } });
            const lidar = (person.definition.channels ?? []).find(c => c.id === 'lidar' && c.scan);
            if (model && lidar && (only ? only.robot === unit && only.channel === 'lidar' : this.lidarDue(unit, lidar.scan.rate_hz)))
                out.push({ robot: unit, channel: 'lidar', values: this.lidarScan(unit, mountOf(this.scene, person, lidar.mount), lidar.scan) });
            if (this.locos.has(unit) && want('loco'))
                out.push({ robot: unit, channel: 'loco', values: structuredClone(this.locos.get(unit)) });
            if (this.armSdks.has(unit) && want('arm_sdk'))
                out.push({ robot: unit, channel: 'arm_sdk', values: structuredClone(this.armSdks.get(unit)) });
        }
        // A ghost's `ghost` channel (docs/fpv-walker.md § decisions 5): what the other people's controllers leave out.
        for (const unit of this.ghosts)
            if (!only || (only.robot === unit && only.channel === 'ghost'))
                out.push({ robot: unit, channel: 'ghost', values: { on: true } });
        // Its status channel (what its controller last said of itself) and its holds channel (what it holds now).
        for (const [unit, st] of this.statuses ?? [])
            if (!only || (only.robot === unit && only.channel === 'status'))
                out.push({ robot: unit, channel: 'status', values: structuredClone(st) });
        const holding = new Map();
        for (const h of this.holds?.values() ?? [])
            (holding.get(h.unit) ?? holding.set(h.unit, []).get(h.unit)).push({ by: h.by, body: h.body, kind: h.kind, ...(h.ride ? { ride: true } : {}), ...(h.standing ? { standing: true } : {}) });
        for (const [unit, list] of holding)
            if (!only || (only.robot === unit && only.channel === 'holds'))
                out.push({ robot: unit, channel: 'holds', values: { holds: list } });
        // A unit of bodies' internal physiology (`<unit>-phys` ODE), mind (`minds`), and Hill-type muscles (`muscles`).
        for (const [unit, sys] of this.physSystems ?? [])
            if (!only || (only.robot === unit && only.channel === 'physiology'))
                out.push({ robot: unit, channel: 'physiology', values: this.physiologyOf(unit, sys) });
        for (const [unit, mind] of this.minds ?? [])
            if (!only || (only.robot === unit && only.channel === 'mind'))
                out.push({ robot: unit, channel: 'mind', values: structuredClone(mind) });
        for (const [unit, mUnit] of this.muscles ?? [])
            if (!only || (only.robot === unit && only.channel === 'muscles')) {
                let totalPower = 0, actSum = 0, maxCapRatio = 0, count = 0;
                const joints = {};
                for (const [id, jm] of mUnit.joints) {
                    totalPower += jm.power;
                    actSum += Math.abs(jm.act);
                    if (jm.cap > 0)
                        maxCapRatio = Math.max(maxCapRatio, Math.abs(jm.torque) / jm.cap);
                    count++;
                    joints[id] = { act: Math.round(jm.act * 1000) / 1000, torque: Math.round(jm.torque * 100) / 100, cap: Math.round(jm.cap * 100) / 100, power: Math.round(jm.power * 100) / 100 };
                }
                out.push({ robot: unit, channel: 'muscles', values: { totalPower: Math.round(totalPower * 100) / 100, meanActivation: count ? Math.round((actSum / count) * 1000) / 1000 : 0, maxCapRatio: Math.round(maxCapRatio * 1000) / 1000, joints } });
            }
        // A physical member's open task of an operations system (a move of a lot it was assigned), on its unit's `ops`
        // channel, with the bodies its entities are now: what a floor's dispatcher has it carry.
        for (const y of this.systems ?? [])
            if (y.bridge)
                for (const task of y.kernel.view().tasks)
                    if (task.physical && (!only || (only.robot === task.member && only.channel === 'ops')))
                        out.push({ robot: task.member, channel: 'ops', values: { system: y.spec.id, task: task.id, kind: 'move', from: task.from, to: task.to, entities: [...task.entities], bodies: task.entities.map(e => y.bridge.bodyOf(e)) } });
        return out;
    }
    /**
     * The scene's interlocks (`interlocks`, declared-bounds.js) as the admission gate holds a world's: a command that
     * moves a robot's joints is a command on the channel those joints are on, refused while a requirement does not hold
     * on the last state of the channel it reads (a sensing channel's values, or a channel's joints in the model's units),
     * as interlockRefusal judges it for a driver. Safing (`stop`) is never refused, and nothing is repaired.
     */
    admit(cmd) {
        if (!this.interlocks.length || cmd.verb === 'stop' || cmd.verb === 'add_robot')
            return;
        const r = this.robotOf(cmd), m = r.model, by = new Map();
        const put = (i, v) => { const ch = r.jointChannel[i]; if (!ch) return; (by.get(ch) ?? by.set(ch, {}).get(ch))[r.channelJoint[i]] = v; };
        const named = targets => { for (const [n, v] of Object.entries(targets ?? {})) { const j = m.joints.find(x => x.name === n); if (j) put(j.index, v); } };
        if (cmd.verb === 'grip' && m.gripper)
            put(m.gripper.index, cmd.close ? m.gripper.closed : m.gripper.open);
        else if (cmd.verb === 'ik')
            m.joints.slice(0, m.chain).forEach(j => put(j.index, NaN));
        else if (cmd.verb === 'trajectory' || cmd.verb === 'track')
            for (const w of cmd.waypoints ?? cmd.path ?? [])
                named(w.targets);
        else
            named(cmd.targets ?? cmd.joints ?? (cmd.name !== undefined ? { [cmd.name]: cmd.value } : {}));
        const ils = this.interlocksOf(r.id), stateOf = (unit, channel) => this.channelState(unit, channel);
        for (const [channel, joints] of by) {
            const no = interlockRefusal(ils, { id: channel }, { verb: cmd.verb, joints }, { stateOf, now: this.t * 1000 });
            if (no)
                throw Object.assign(Error(no.text), { status: no.status, rule: no.rule });
        }
    }
    /**
     * The units of bodies whose definitions sense by their joints or declare interlocks (a vehicle's), each { unit,
     * device, channelOf: Map(constraint id → its joint's channel), senses: Map(channel → [{ field, joint: { id, above |
     * below } }]), interlocks: those whose every requirement reads such a field }. A field read by beams or zones is not
     * read for a unit of bodies (docs/next/factories.md), and an interlock that reads one is not held here.
     */
    unitGuards() {
        if (this.guards)
            return this.guards;
        this.guards = new Map();
        for (const p of this.people ?? []) {
            const d = p.definition, senses = new Map(), joints = new Map();
            for (const l of d?.links ?? [])
                if (l.joint)
                    joints.set(l.joint.name, l.joint.channel);
            for (const c of d?.channels ?? [])
                for (const f of Array.isArray(c?.sense) ? c.sense : [])
                    if (f.joint && joints.has(f.joint.name) && this.jointValues.has(bodyIdOf(p.id, f.joint.name)))
                        (senses.get(c.id) ?? senses.set(c.id, []).get(c.id)).push({ field: f.field, joint: { ...f.joint, id: bodyIdOf(p.id, f.joint.name) } });
            const read = (channel, field) => senses.get(channel)?.some(f => f.field === field);
            const interlocks = (d?.interlocks ?? []).filter(il => il.requires?.length && il.requires.every(r => (r.unit === undefined || r.unit === p.id) && read(r.channel, r.field)));
            if (!senses.size && !interlocks.length)
                continue;
            const channelOf = new Map([...joints].map(([name, ch]) => [bodyIdOf(p.id, name), ch]));
            this.guards.set(p.id, { unit: p.id, device: p.device, channelOf, senses, interlocks: interlocks.map(il => ({ ...il, requires: il.requires.map(r => ({ ...r, unit: p.id })) })) });
        }
        return this.guards;
    }
    /** A joint-sensed field of a unit of bodies now: 1 while its joint is above (or below) its threshold, else 0. */
    unitSensed(g, f) {
        const v = this.jointValues.get(f.joint.id), st = this.jointState(v), x = v.c.type === 'prismatic' ? st.slide - v.s0 : st.th;
        return (f.joint.below !== undefined ? x < f.joint.below : x > f.joint.above) ? 1 : 0;
    }
    /**
     * A motor command to the joints of a unit of bodies is a command on its joints' channels, held to its definition's
     * interlocks as a robot's is (admit): refused while a requirement does not hold. A brake (a speed of 0) is safing and
     * never refused: a vehicle whose operator stepped off may always stop.
     */
    admitUnits(set) {
        const guards = this.unitGuards();
        if (!guards.size)
            return;
        const by = new Map();
        for (const [id, m] of Object.entries(set)) {
            if (m?.velocity === 0)
                continue;
            for (const g of guards.values()) {
                const ch = g.interlocks.length ? g.channelOf.get(id) : undefined;
                if (ch !== undefined)
                    (by.get(g) ?? by.set(g, new Map()).get(g)).set(ch, { ...(by.get(g)?.get(ch) ?? {}), [id]: m.target ?? m.velocity });
            }
        }
        for (const [g, channels] of by) {
            const stateOf = (unit, channel) => g.senses.has(channel) ? { record: { values: Object.fromEntries(g.senses.get(channel).map(f => [f.field, this.unitSensed(g, f)])) }, at: this.t * 1000 } : null;
            for (const [channel, joints] of channels) {
                const no = interlockRefusal(g.interlocks, { id: channel }, { verb: 'motors', joints }, { stateOf, now: this.t * 1000 });
                if (no)
                    throw Object.assign(Error(`${g.unit}: ${no.text}`), { status: no.status, rule: no.rule });
            }
        }
    }
    /** The scene's interlocks that guard robot `id`, each requirement naming the robot it reads. */
    interlocksOf(id) {
        return this.interlocks.filter(il => il.unit === id).map(il => ({ ...il, requires: il.requires.map(q => ({ ...q, unit: q.unit ?? id })) }));
    }
    /** The last state of a robot's channel, as a gate reads it: its sensed values and its joints there (model units), now. */
    channelState(unit, channel) {
        const r = this.robots.find(x => x.id === unit);
        if (!r)
            return null;
        const values = {};
        r.jointChannel.forEach((ch, i) => { if (ch === channel) values[r.channelJoint[i]] = r.state.q[i]; });
        if (r.senses.some(s => s.channel === channel)) {
            // Read once a step, the first time a gate asks for it.
            if (this.sensedAt !== this.step_) {
                this.sensed = new Map();
                this.sensedAt = this.step_;
            }
            const key = `${unit}/${channel}`;
            if (!this.sensed.has(key))
                this.sensed.set(key, this.sensors({ robot: unit, channel })[0]?.values ?? {});
            Object.assign(values, this.sensed.get(key));
        }
        return Object.keys(values).length ? { record: { values }, at: this.t * 1000 } : null;
    }
    /**
     * After a step: each interlock that stops its channel's motion (`stops`) and whose requirement no longer holds
     * holds the robot it guards where it is, a robot controller's protective stop: its servos' targets become its
     * joints' angles, and its tracks and queued goals wait. Every command to it is refused meanwhile (admit). Once each
     * requirement holds again, its tracks and goals go on from where they waited. `trips` records each stop:
     * { t, robot, interlock, text }.
     */
    stepInterlocks() {
        const stateOf = (unit, channel) => this.channelState(unit, channel);
        for (const r of this.robots) {
            const ils = this.interlocksOf(r.id).filter(il => il.stops);
            if (!ils.length)
                continue;
            const now = new Set();
            for (const ch of new Set(ils.map(il => il.channel)))
                for (const trip of interlockTrips(ils, { id: ch }, { stateOf, now: this.t * 1000 })) {
                    now.add(trip.name);
                    if (r.tripped.has(trip.name))
                        continue;
                    if (!r.tripped.size)
                        r.state.target.set(holdTargets(r.model, r.state.q));
                    this.trips.push({ t: this.t, robot: r.id, interlock: trip.name, text: trip.text });
                }
            r.tripped = now;
        }
    }
    /**
     * After a step: each robot's cutter that turns (its joint faster than 1 rad/s) takes from each stock body what its
     * circle covers below the stock's top: each grid cell whose centre is within the cutter's radius of its tip comes
     * down to the tip's height. The removed volume (m³) and the body's mass follow; its collision shape stays its box,
     * so what rests on the stock still rests on the box (a cut is not yet a shape the solver sees).
     */
    cut() {
        for (const r of this.robots) {
            const c = r.model.cutter;
            if (!c || Math.abs(r.state.qd[c.joint]) < 1)
                continue;
            const f = r.fk.frames[c.joint], tip = [0, 1, 2].map(i => f.p[i] + f.R[3 * i] * c.tip[0] + f.R[3 * i + 1] * c.tip[1] + f.R[3 * i + 2] * c.tip[2]);
            for (const b of this.bodyList) {
                const s = b.stock;
                if (!s)
                    continue;
                const p = b.rb.translation(), q = b.rb.rotation(), inv = { x: -q.x, y: -q.y, z: -q.z, w: q.w }, t = rotate(inv, [tip[0] - p.x, tip[1] - p.y, tip[2] - p.z]);
                let removed = 0;
                const i0 = Math.max(0, Math.floor((t[0] - c.radius + s.hx) / s.cell)), i1 = Math.min(s.nx - 1, Math.floor((t[0] + c.radius + s.hx) / s.cell));
                const j0 = Math.max(0, Math.floor((t[1] - c.radius + s.hy) / s.cell)), j1 = Math.min(s.ny - 1, Math.floor((t[1] + c.radius + s.hy) / s.cell));
                for (let i = i0; i <= i1; i++)
                    for (let j = j0; j <= j1; j++) {
                        const x = -s.hx + (i + .5) * s.cell, y = -s.hy + (j + .5) * s.cell, k = i * s.ny + j;
                        if (Math.hypot(x - t[0], y - t[1]) > c.radius || t[2] >= s.top[k])
                            continue;
                        const to = Math.max(-s.hz, t[2]);
                        removed += (s.top[k] - to) * s.cell * s.cell;
                        s.top[k] = to;
                    }
                if (removed > 0) {
                    s.removed += removed;
                    b.rb.collider(0).raw.setMass(Math.max(1e-6, s.mass * (1 - s.removed / s.volume)));
                    b.rb.raw.recomputeMassPropertiesFromColliders();
                }
            }
        }
    }
    /** What a cutter took from stock body `id`: { removed_m3, volume_m3, mass_kg, top_m: the grid's heights from the box's centre, cell_m, nx, ny }. */
    stock(id) {
        const b = this.bodies.get(id), s = b?.stock;
        if (!s)
            throw Error(`body ${id} is no stock`);
        return { removed_m3: s.removed, volume_m3: s.volume, mass_kg: b.rb.mass(), top_m: s.top, cell_m: s.cell, nx: s.nx, ny: s.ny };
    }
    /** The tactile channels of the scene's robots: [{ robot, device (the ref the scene writes), channel }]. */
    tactileChannels() {
        return this.robots.flatMap(r => r.skins.map(s => ({ robot: r.id, device: r.entry.device, channel: s.channel })));
    }
    /**
     * What each skin reads now, after the last step: [{ robot, channel, kpa: Float64Array (row by row), force (N) }].
     * Two kinds of contact press on a taxel. A body that touches the skin's link presses with the normal impulses the
     * solver gave its contact points in the step, over the step's time; each point's force goes to the taxel it lies
     * on. A body the gripper holds presses with the grip as well: the torque the jaw's stop takes, over the arm from the jaw's axis to the middle of the taxels it covers, shared
     * by those taxels. A taxel is covered when the held body fills the point out from its centre along the normal by
     * the skin's thickness and the solver's contact margin.
     * Both jaws read the grip: the held body is between them.
     */
    tactile() {
        const out = [];
        for (const r of this.robots) {
            if (!r.skins.length)
                continue;
            const held = new Set(r.held ? Array.from({ length: r.held.body.rb.numColliders() }, (_, i) => r.held.body.rb.collider(i).handle) : []);
            for (const s of r.skins) {
                const g = s.grid, f = r.fk.frames[s.joint], R = f.R, w = v => [0, 1, 2].map(i => R[3 * i] * v[0] + R[3 * i + 1] * v[1] + R[3 * i + 2] * v[2]);
                const at = w(g.at).map((v, i) => v + f.p[i]), n = w(g.normal), u = w(g.along), v = w(g.across), force = new Float64Array(g.centres.length);
                // Rapier 0.19.3 sums a contact's impulses over its N substeps and once more: a body at rest on a face
                // reports (N + 1)/N of its weight × dt (measured at N = 1, 2, 4, 8; tests/workbench/tactile-skin.test.mjs).
                const N = this.world.numSolverIterations, perSecond = N / (N + 1) / this.dt;
                // Rapier's impulses are N·s and its points metres times k.
                const kN = this.k;
                for (const c of s.link.colliders)
                    this.world.contactPairsWith(c.raw, other => {
                        if (held.has(other.handle))
                            return;
                        this.world.contactPair(c.raw, other, (m, flipped) => {
                            const ct = c.translation(), cq = c.rotation();
                            for (let i = 0; i < m.numContacts(); i++) {
                                const impulse = m.contactImpulse(i) / kN, lp = flipped ? m.localContactPoint2(i) : m.localContactPoint1(i);
                                if (!(impulse > 0) || !lp)
                                    continue;
                                const p = rotate(cq, [lp.x / kN, lp.y / kN, lp.z / kN]), k = taxelAt(g, [p[0] + ct.x - at[0], p[1] + ct.y - at[1], p[2] + ct.z - at[2]], n, u, v);
                                if (k >= 0)
                                    force[k] += impulse * perSecond;
                            }
                        });
                    });
                const grip = r.model.gripper;
                // A skin on a finger reads that finger's stop; one on the carrier reads the first finger's.
                const finger = grip?.fingers.find(f => f.index === s.joint) ?? grip?.fingers[0];
                if (r.held && grip && (grip.fingers.some(f => f.index === s.joint) || s.joint === grip.carrier)) {
                    // The gripper closes on a body once the solver sees their contact, which it does within its
                    // prediction distance (Rapier's, 2 mm by default): a taxel that close to the held body is covered.
                    const ip = this.world.integrationParameters, margin = ip.normalizedPredictionDistance * ip.lengthUnit / this.k;
                    const pieces = Array.from({ length: r.held.body.rb.numColliders() }, (_, i) => r.held.body.rb.collider(i)), covered = [];
                    g.centres.forEach((c, k) => {
                        const x = [0, 1, 2].map(i => f.p[i] + w(c)[i] + n[i] * (g.thickness + margin));
                        if (pieces.some(p => p.containsPoint({ x: x[0], y: x[1], z: x[2] })))
                            covered.push(k);
                    });
                    const tau = r.state.stopLoad[finger.index];
                    if (covered.length && Math.sign(tau) === Math.sign(finger.closed - finger.open)) {
                        const mid = [0, 1, 2].map(i => f.p[i] + covered.reduce((a, k) => a + w(g.centres[k])[i], 0) / covered.length);
                        const j = r.model.joints[finger.index], axis = r.fk.axes[finger.index], o = r.fk.origins[finger.index];
                        const arm = j.prismatic ? 1 : Math.hypot(...[0, 1, 2].map(i => { const d = mid.map((x, k) => x - o[k]); return axis[(i + 1) % 3] * d[(i + 2) % 3] - axis[(i + 2) % 3] * d[(i + 1) % 3]; }));
                        for (const k of covered)
                            force[k] += Math.abs(tau) / arm / covered.length;
                    }
                }
                const kpa = pressures(g, force);
                out.push({ robot: r.id, channel: s.channel, kpa, force: kpa.reduce((a, p) => a + p * 1000 * g.area, 0) });
            }
        }
        return out;
    }
    robotOf(cmd) {
        const id = cmd.robotId ?? cmd.robot;
        if (id === undefined && this.robots.length === 1)
            return this.robots[0];
        const r = this.robots.find(x => x.id === id);
        if (!r)
            throw Error(id === undefined ? `name the robot (robotId): this simulation has ${this.robots.length}` : `no robot ${id}`);
        return r;
    }
    /** Joint targets by name ({ <joint>: radians }), each in its joint's range; a target out of range is refused. */
    targetsOf(robot, targets) {
        if (!targets || typeof targets !== 'object')
            throw Error('targets { <joint>: radians } required');
        const out = [];
        for (const [name, v] of Object.entries(targets)) {
            const j = robot.model.joints.find(x => x.name === name);
            if (!j)
                throw Error(`robot ${robot.id} has no joint ${name}`);
            // A value a bus's units bring back from a joint at its end (steps to radians and back) may pass the end by
            // a rounding: that is the end. Anything further is refused, never moved into range.
            if (!Number.isFinite(v) || v < j.lo - ROUNDING || v > j.hi + ROUNDING)
                throw Error(`robot ${robot.id}: ${name} ${v} is outside ${j.lo}..${j.hi}`);
            out.push([j.index, Math.min(j.hi, Math.max(j.lo, v))]);
        }
        return out;
    }
    /** A load the scene declares at the robot's tool point (`load`), for its joints' gravity and inertia. A held body is not one: it weighs on the fingers through their contacts. */
    heldLoad(robot) {
        const load = robot.entry.load;
        return load?.mass > 0 ? fk => ({ mass: load.mass, at: fk.tool.p }) : null;
    }
    /** Step every robot's joints one step, then put its links where they are (kinematic: they push what is dynamic). */
    stepRobots() {
        for (const tr of this.tracks.values()) {
            if (!tr.robot)
                continue;
            // A robot an interlock holds: its track waits where it was, and goes on from there once it is let go.
            if (tr.robot.tripped.size) {
                tr.t0 += this.dt;
                continue;
            }
            const v = smoothAt(tr.points, pathTime(tr.points, this.t - tr.t0, tr.loop)).v;
            tr.index.forEach((j, k) => { tr.robot.state.target[j] = v[k]; });
        }
        for (const r of this.robots) {
            if (r.tripped.size)
                for (const g of r.queue)
                    g.step++;
            while (r.queue.length && r.queue[0].step <= this.step_) {
                for (const [i, v] of r.queue.shift().targets)
                    r.state.target[i] = v;
            }
            const pScale = this.powerScaleFor(r.id);
            const joints = r.model.joints;
            let reqSq = 0, admSq = 0;
            for (let i = 0; i < joints.length; i++) {
                const j = joints[i];
                const raw = r.state.limp || r.state.limpAt?.[i]
                    ? 0
                    : j.velocity
                        ? j.kv * (r.state.target[i] - r.state.qd[i])
                        : j.kp * (r.state.target[i] - r.state.q[i]) - j.kv * r.state.qd[i];
                const clamped = Math.max(-j.maxTorque, Math.min(j.maxTorque, Number.isFinite(raw) ? raw : 0));
                reqSq += clamped * clamped;
                const adm = clamped * pScale;
                admSq += adm * adm;
            }
            if (!r.state.servoEffort || r.state.servoEffort.length !== joints.length)
                r.state.servoEffort = new Float64Array(joints.length);
            if (pScale <= 0) {
                // Unpowered or shutdown: zero admissible servo torque and freeze joint motion before stepRobot().
                r.state.servoEffort.fill(0);
                r.state.qd.fill(0);
                r.fk = forward(r.model, r.state.q, r.place);
                const acc = this.ensureActuatorAccounting(r.id);
                acc.requestedEffortNorm = Math.sqrt(reqSq);
                acc.admissibleEffortNorm = 0;
                acc.appliedEffortNorm = 0;
                acc.mechanicalPowerW = 0;
                continue;
            }
            const pull = this.grab?.robot === r ? this.grab : null, before = (this.fixedBodies.length || this.robots.length > 1) ? Float64Array.from(r.state.q) : null;
            let savedLimits = null;
            if (pScale < 1) {
                savedLimits = joints.map(j => [j.maxTorque, j.kp]);
                for (let i = 0; i < joints.length; i++) {
                    joints[i].maxTorque = savedLimits[i][0] * pScale;
                    if (!joints[i].velocity)
                        joints[i].kp = savedLimits[i][1] * pScale;
                }
            }
            try {
                stepRobot(r.model, r.state, r.place, this.dt, this.gravity, this.heldLoad(r), r.substeps, pull);
            }
            finally {
                if (savedLimits) {
                    for (let i = 0; i < joints.length; i++) {
                        joints[i].maxTorque = savedLimits[i][0];
                        joints[i].kp = savedLimits[i][1];
                    }
                }
            }
            r.fk = forward(r.model, r.state.q, r.place);
            if (before)
                this.stopOnFixed(r, before);
            let appSq = 0, mechW = 0, peakTau = 0, ratedTau = 0;
            for (let i = 0; i < joints.length; i++) {
                const tau = r.state.servoEffort[i] ?? 0;
                const dq = r.state.qd[i] ?? 0;
                appSq += tau * tau;
                mechW += Math.abs(tau * dq);
                peakTau = Math.max(peakTau, Math.abs(tau));
                ratedTau = Math.max(ratedTau, joints[i].maxTorque ?? 100);
            }
            const acc = this.ensureActuatorAccounting(r.id);
            acc.requestedEffortNorm = Math.sqrt(reqSq);
            acc.admissibleEffortNorm = Math.sqrt(admSq);
            acc.appliedEffortNorm = Math.sqrt(appSq);
            acc.mechanicalPowerW = mechW;
            if (!this.batteries.some(b => b.spec.unit === r.id)) {
                acc.energyConsumedJ += mechW * this.dt;
                this.lifecycleTracker.step({
                    unit: r.id,
                    kind: 'mechanical',
                    mechanicalWorkJ: mechW * this.dt,
                    peakTorqueNm: peakTau,
                    ratedTorqueNm: ratedTau || 100,
                    dt: this.dt,
                });
            }
        }
        // Apply kinematic targets in a second pass: `stopOnFixed` temporarily moves other robots' link bodies and
        // restores them in `finally`, and `setTranslation` in Rapier resets a pending `setNextKinematicTranslation`.
        for (const r of this.robots) {
            for (const l of r.links) {
                if (!l.rb)
                    continue;
                const f = r.fk.frames[l.link.joint], q = quatOf(f.R), back = r.state.wrapped[l.link.joint];
                // A belt put back by its pitch: its body goes back too, so the step's motion (what a contact feels) is the belt's speed.
                if (back) {
                    const p = l.rb.translation(), a = r.fk.axes[l.link.joint];
                    l.rb.setTranslation({ x: p.x - a[0] * back, y: p.y - a[1] * back, z: p.z - a[2] * back }, true);
                    r.state.wrapped[l.link.joint] = 0;
                }
                l.rb.setNextKinematicTranslation({ x: f.p[0], y: f.p[1], z: f.p[2] });
                l.rb.setNextKinematicRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
            }
        }
    }
    /**
     * After the bodies moved: what each dynamic body that touches a robot's link gave that link, as torque on the joints
     * that carry it (contactTorques, into the state's `ext`, which the next step's servos meet), and what each gripper
     * holds. The solver reports a contact's normal impulse and not its friction, so friction is had from the body's own
     * motion: at a point that slides, Coulomb's μN against the slip; the rest of what the body's change of momentum
     * says its pushes summed to is shared by their normal impulses. A part that rides a belt pulls the belt by its
     * inertia; one held against a stop drags on it by μN; a held part hangs its weight on the fingers.
     */
    robotLoads() {
        const k = this.k, N = this.world.numSolverIterations, per = N / (N + 1), dt = this.dt, g = this.gravity, touched = new Map();
        for (const r of this.robots)
            r.state.ext.fill(0);
        const entryOf = h => { const rb = this.world.getCollider(h)?.parent(); return rb ? this.bodyByHandle.get(rb.handle) : undefined; };
        // Each contact point of a collider `col` with another, the normal into the other: { p, n, N (N·s), other }.
        const points = (col, other, out) => this.world.contactPair(col.raw, other, (m, flipped) => {
            const nv = m.normal(), s = flipped ? -1 : 1, n = [nv.x * s, nv.y * s, nv.z * s], ct = col.translation(), cq = col.rotation();
            for (let i = 0; i < m.numContacts(); i++) {
                const imp = Math.max(0, m.contactImpulse(i) / k * per), lp = flipped ? m.localContactPoint2(i) : m.localContactPoint1(i);
                if (!lp)
                    continue;
                const q = rotate(cq, [lp.x / k, lp.y / k, lp.z / k]);
                out.push({ p: [q[0] + ct.x, q[1] + ct.y, q[2] + ct.z], n, N: imp });
            }
        });
        for (const r of this.robots)
            for (const l of r.links)
                for (const col of l.colliders)
                    this.world.contactPairsWith(col.raw, other => {
                        const B = entryOf(other.handle);
                        if (!B || !B.rb.isDynamic())
                            return;
                        const at = [];
                        points(col, other, at);
                        const list = touched.get(B) ?? touched.set(B, []).get(B);
                        // A jaw within the solver's contact distance of B touches it, pressing or not this step.
                        list.push({ robot: r, link: l, touch: true });
                        // What the robot grips pushes on its jaws through the grip (gripForces), not through the solver.
                        if (r.held?.body === B)
                            return;
                        for (const c of at)
                            list.push({ ...c, robot: r, link: l, mu: Math.sqrt((l.link.friction ?? 0.5) * (B.spec.friction ?? 0.5)) });
                    });
        // Each joint's inertia about its axis now (what its servo accelerates), for a contact's share below.
        const inertia = new Map(this.robots.map(r => [r, loads(r.model, r.fk, g).inertia]));
        for (const [B, mine] of touched) {
            const all = [], rb = B.rb, m = rb.mass();
            for (let i = 0; i < rb.numColliders(); i++) {
                const col = rb.collider(i);
                this.world.contactPairsWith(col.raw, other => {
                    if (this.linkOf.has(other.handle))
                        return;
                    const at = [], E = entryOf(other.handle), mu = Math.sqrt((B.spec.friction ?? 0.5) * (E?.spec.friction ?? 0.5));
                    points(col, other, at);
                    // points() gives the normal into `other`; into B is the other way.
                    for (const c of at)
                        all.push({ p: c.p, n: c.n.map(v => -v), N: c.N, mu, other: E?.rb ?? null, share: 1 });
                });
            }
            for (const c of mine) {
                if (c.touch)
                    continue;
                // The solver met B with the link held at its speed, as if the joints behind it had no end of inertia.
                // They have their own: a joint of inertia I, its axis moving the point by `a` per unit, puts an
                // effective mass 1 / Σ (a·n)² / I behind the point, and gives B the share M / (M + m) of that push.
                const I = inertia.get(c.robot);
                let inv = 0;
                for (let x = c.link.link.joint; x >= 0; x = c.robot.model.joints[x].parent) {
                    const z = c.robot.fk.axes[x], o = c.robot.fk.origins[x], a = c.robot.model.joints[x].prismatic ? z : [z[1] * (c.p[2] - o[2]) - z[2] * (c.p[1] - o[1]), z[2] * (c.p[0] - o[0]) - z[0] * (c.p[2] - o[2]), z[0] * (c.p[1] - o[1]) - z[1] * (c.p[0] - o[0])];
                    const an = a[0] * c.n[0] + a[1] * c.n[1] + a[2] * c.n[2];
                    inv += an * an / I[x];
                }
                const M = inv > 0 ? 1 / inv : Infinity;
                all.push({ ...c, other: null, share: Number.isFinite(M) ? M / (M + m) : 1 });
            }
            if (!all.length)
                continue;
            // Each push as the solver gave it (scaled by its share), and Coulomb's μN against the slide where it slides.
            const v1 = rb.linvel(), v0 = this.v0.get(B) ?? v1, uf = rb.raw.userForce();
            const rest = [m * (v1.x - v0.x) - (m * g[0] + uf.x / k) * dt, m * (v1.y - v0.y) - (m * g[1] + uf.y / k) * dt, m * (v1.z - v0.z) - (m * g[2] + uf.z / k) * dt];
            for (const r of this.robots)
                if (r.held?.body === B && r.held.impulse)
                    for (let i = 0; i < 3; i++)
                        rest[i] -= r.held.impulse[i];
            let w = 0;
            for (const c of all) {
                c.J = c.n.map(x => x * c.N * c.share);
                const vb = rb.velocityAtPoint({ x: c.p[0], y: c.p[1], z: c.p[2] }), other = c.robot ? c.link.rb : c.other;
                const vo = other ? other.velocityAtPoint({ x: c.p[0], y: c.p[1], z: c.p[2] }) : { x: 0, y: 0, z: 0 };
                const d = [vb.x - vo.x, vb.y - vo.y, vb.z - vo.z], dn = d[0] * c.n[0] + d[1] * c.n[1] + d[2] * c.n[2], t = d.map((x, i) => x - dn * c.n[i]), st = Math.hypot(...t);
                if (c.robot && this.onContactPoint && c.N > 0)
                    this.onContactPoint(c.robot.id, B.id, c.N*c.share/dt, st, c.p);
                if (st > SLIP)
                    for (let i = 0; i < 3; i++)
                        c.J[i] -= c.mu * c.N * c.share * t[i] / st;
                for (let i = 0; i < 3; i++)
                    rest[i] -= c.J[i];
                w += c.N;
            }
            // What B's change of momentum says the pushes summed to, less what they are above, is shared by their
            // normal impulses: so a held part hangs its weight on the fingers, and a part riding a belt pulls it by
            // its inertia, while the pushes still sum to what moved B.
            const on = new Map();
            for (const c of all) {
                const s = w > 0 ? c.N / w : 1 / all.length;
                for (let i = 0; i < 3; i++)
                    c.J[i] += rest[i] * s;
                // The link takes the opposite of what it gave B, as a force over the step.
                if (c.robot)
                    (on.get(c.robot) ?? on.set(c.robot, []).get(c.robot)).push({ joint: c.link.link.joint, p: c.p, F: c.J.map(x => -x / dt) });
            }
            for (const [r, list] of on)
                contactTorques(r.model, r.fk, list, r.state.ext);
        }
        for (const r of this.robots)
            if (r.held?.reaction?.length)
                contactTorques(r.model, r.fk, r.held.reaction, r.state.ext);
        // A closing gripper takes the body all its jaws touch (one finger: the finger and the carrier); one whose jaws
        // no longer all touch what it held has lost it.
        for (const r of this.robots) {
            const g = r.model.gripper;
            if (!g)
                continue;
            const jaws = [...g.fingers.map(f => f.index), ...(g.fingers.length === 1 ? [g.carrier] : [])];
            const on = B => { const list = touched.get(B); return !!list && jaws.every(j => list.some(c => c.robot === r && c.link.link.joint === j)); };
            if (r.held) {
                if (!on(r.held.body))
                    this.letGo(r);
                continue;
            }
            const target = r.state.target[g.index], q = r.state.q[g.index];
            if (target !== g.closed && !(target !== q && Math.sign(target - q) === Math.sign(g.closed - g.open)))
                continue;
            for (const B of touched.keys())
                if (on(B)) {
                    this.grasp(r, B, jaws, touched.get(B).filter(c => c.robot === r && !c.touch));
                    break;
                }
        }
    }
    /**
     * A gripper closes on `body`: each finger stops where it met it, and each jaw holds it at the middle of where they
     * touch by friction (gripForces), not by a joint.
     */
    grasp(r, body, jaws, contacts) {
        const grips = [], bp = body.rb.translation(), bq = body.rb.rotation(), inv = { x: -bq.x, y: -bq.y, z: -bq.z, w: bq.w };
        for (const j of jaws) {
            const at = contacts.filter(c => c.link.link.joint === j), f = r.fk.frames[j], link = r.links.find(l => l.link.joint === j);
            const toJaw = v => [0, 1, 2].map(k => f.R[k] * v[0] + f.R[3 + k] * v[1] + f.R[6 + k] * v[2]);
            // Each point the jaw meets the body at holds its share: spread over the pad, they hold its turn too.
            for (const c of at)
                grips.push({ joint: j, link, share: 1 / at.length, jaw: toJaw(c.p.map((v, i) => v - f.p[i])), normal: toJaw(c.n), body: rotate(inv, [c.p[0] - bp.x, c.p[1] - bp.y, c.p[2] - bp.z]), last: null });
        }
        if (!jaws.every(j => grips.some(x => x.joint === j)))
            return;
        for (const f of r.model.gripper.fingers)
            r.state.stopAt[f.index] = r.state.q[f.index];
        r.held = { body, grips };
    }
    /**
     * Before the bodies move: each jaw of a closed gripper pulls the body it grips toward the point of the jaw it met,
     * across the jaw's face, by a stiff spring with damping (sticking friction), at most μ times what the finger presses
     * with (the torque its stop takes: stopLoad). Past that the body slides on the jaw and the grip point slides with
     * it: a part heavier than the grip holds, or pulled harder, slips out. The jaw takes the opposite as a load
     * (robotLoads).
     */
    gripForces() {
        const dt = this.dt;
        for (const r of this.robots) {
            const h = r.held;
            if (!h)
                continue;
            const rb = h.body.rb, m = rb.mass(), bp = rb.translation(), bq = rb.rotation(), g = r.model.gripper;
            // Stiff enough that a held part sags a few millimetres at most, soft enough for the step.
            const w = this.hz / 2, K = m * w * w, C = 2 * Math.sqrt(K * m);
            const press = g.fingers.reduce((a, f) => a + Math.abs(r.state.stopLoad[f.index]), 0) / g.fingers.length;
            h.reaction = [];
            h.impulse = [0, 0, 0];
            for (const grip of h.grips) {
                const f = r.fk.frames[grip.joint], R = f.R, wv = v => [0, 1, 2].map(i => R[3 * i] * v[0] + R[3 * i + 1] * v[1] + R[3 * i + 2] * v[2]);
                const pj = wv(grip.jaw).map((v, i) => v + f.p[i]), n = wv(grip.normal), b = rotate(bq, grip.body), pb = [b[0] + bp.x, b[1] + bp.y, b[2] + bp.z];
                const vj = grip.last ? pj.map((v, i) => (v - grip.last[i]) / dt) : [0, 0, 0], vb = rb.velocityAtPoint({ x: pb[0], y: pb[1], z: pb[2] });
                grip.last = pj;
                const tang = v => { const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]; return v.map((x, i) => x - d * n[i]); };
                const d = tang(pj.map((v, i) => v - pb[i])), vr = tang([vj[0] - vb.x, vj[1] - vb.y, vj[2] - vb.z]);
                // A revolute finger presses by its torque over the arm to the grip point; a slide by its force.
                const fi = g.fingers.find(x => x.index === grip.joint), jt = r.model.joints[fi ? fi.index : g.index];
                const arm = jt.prismatic ? 1 : Math.max(1e-3, Math.hypot(...cross(r.fk.axes[jt.index], pj.map((v, i) => v - r.fk.origins[jt.index][i]))));
                const mu = Math.sqrt((grip.link?.link.friction ?? 0.5) * (h.body.spec.friction ?? 0.5)), cap = mu * press / arm * grip.share;
                // The jaw's points share the body: its spring is split among them as its friction is.
                const k = K * grip.share / 2, c = C * grip.share / 2;
                let F = d.map((x, i) => k * x + c * vr[i]);
                const mag = Math.hypot(...F);
                if (mag > cap) {
                    F = F.map(x => x * cap / mag);
                    // It slides: the grip point on the body goes to where the spring holds just the friction.
                    const back = F.map(x => x / k), at = pj.map((v, i) => v - (n[0] * (pj[0] - pb[0]) + n[1] * (pj[1] - pb[1]) + n[2] * (pj[2] - pb[2])) * n[i] - back[i]);
                    grip.body = rotate({ x: -bq.x, y: -bq.y, z: -bq.z, w: bq.w }, [at[0] - bp.x, at[1] - bp.y, at[2] - bp.z]);
                }
                const J = F.map(x => x * dt * this.k);
                rb.raw.applyImpulseAtPoint({ x: J[0], y: J[1], z: J[2] }, { x: pb[0] * this.k, y: pb[1] * this.k, z: pb[2] * this.k }, true);
                for (let i = 0; i < 3; i++)
                    h.impulse[i] += F[i] * dt;
                if (this.onContactPoint && mag > 0)
                    this.onContactPoint(r.id, h.body.id, press / arm * grip.share, Math.hypot(...vr), pb);
                h.reaction.push({ joint: grip.joint, p: pb, F: F.map(x => -x) });
            }
        }
    }
    /** The robot lets go of what it holds: its fingers are free to move again. */
    letGo(robot) {
        if (!robot.held)
            return;
        robot.held = null;
        for (const f of robot.model.gripper?.fingers ?? [])
            robot.state.stopAt[f.index] = NaN;
    }
    /**
     * One step of the robots' verbs (the `ctrl` bus of host-core/sim-controls.ts): `ctrl { targets }` (joint targets,
     * radians), `actuator { name, value }` (one joint's target), `pose { joints }` (the joints there at once, at rest),
     * `ik { target, axis?, along?, tolerance?, over? }` (the chain's targets that bring the tool point to `target`,
     * metres; refused when it cannot come within `tolerance`, default 5 mm; with `over` seconds the targets move there
     * on a minimum-jerk path, else at once), `trajectory { waypoints: [{ at, targets }] }` (each
     * waypoint's targets `at` seconds from now), `grip { close }`, `stop` (hold where it is: safing, always allowed),
     * `add_robot { id, device, at, yaw?, tilt?, joints? }` (its definition given first: provide), `remove_robot`. Each names its
     * robot (`robotId`) unless the scene has one.
     */
    robotCommand(cmd) {
        const v = cmd.verb;
        if (v === 'add_robot')
            return this.addRobot({ id: cmd.id, device: cmd.device, at: cmd.at, ...(cmd.yaw !== undefined ? { yaw: cmd.yaw } : {}), ...(cmd.tilt !== undefined ? { tilt: cmd.tilt } : {}), ...(cmd.joints ? { joints: cmd.joints } : {}) });
        const r = this.robotOf(cmd), st = r.state, g = r.model.gripper;
        if (v !== 'grip')
            this.endTracks(r);
        if (v === 'stop') {
            r.queue = [];
            st.target.set(holdTargets(r.model, st.q));
        }
        else if (v === 'ctrl')
            for (const [i, x] of this.targetsOf(r, cmd.targets))
                st.target[i] = x;
        else if (v === 'actuator')
            for (const [i, x] of this.targetsOf(r, { [cmd.name]: cmd.value }))
                st.target[i] = x;
        else if (v === 'pose') {
            const set = this.targetsOf(r, cmd.joints);
            this.letGo(r);
            // A coupled finger goes where its leader goes.
            const leader = r.model.gripper?.index, at = leader === undefined ? -1 : set.findIndex(([i]) => i === leader);
            if (at >= 0)
                for (const f of r.model.gripper.fingers.slice(1))
                    set.push([f.index, set[at][1] * f.ratio]);
            // Put there at once, not moved there: where it now presses into a fixed body is where it starts from.
            r.depths = null;
            r.contact = null;
            for (const [i, x] of set) {
                st.q[i] = x;
                st.target[i] = r.model.joints[i].velocity ? 0 : x;
                st.qd[i] = 0;
            }
        }
        else if (v === 'ik') {
            if (!(Array.isArray(cmd.target) && cmd.target.length === 3 && cmd.target.every(Number.isFinite)))
                throw Error('ik needs target [x, y, z] (metres, world)');
            // A speed servo (a base driven by speeds) stays where it is: the solve starts from it and moves the others.
            const seed = Float64Array.from(st.target, (x, i) => r.model.joints[i].velocity ? st.q[i] : x);
            const tolerance = cmd.tolerance ?? 0.005, res = inverse(r.model, seed, r.place, { to: cmd.target, axis: cmd.axis ?? null, along: cmd.along ?? null });
            if (res.error > tolerance)
                throw Error(`robot ${r.id}: the tool point comes within ${(res.error * 1000).toFixed(1)} mm of ${cmd.target.join(', ')}, not ${(tolerance * 1000).toFixed(1)}: out of its reach`);
            const over = cmd.over ?? 0;
            if (!(Number.isFinite(over) && over >= 0))
                throw Error('ik over is seconds, 0 or more');
            const n = Math.round(over * this.hz), moved = r.model.joints.slice(0, r.model.chain).filter(j => !j.velocity).map(j => j.index), from = moved.map(i => st.target[i]);
            // A minimum-jerk path (10s³ − 15s⁴ + 6s⁵) from the targets now to the solution, one waypoint a step: the
            // servos follow a goal that starts and ends at rest, not a jump.
            r.queue = Array.from({ length: n }, (_, k) => { const s = (k + 1) / n, m = s ** 3 * (10 - 15 * s + 6 * s * s); return { step: this.step_ + k + 1, targets: moved.map((i, c) => [i, from[c] + (res.q[i] - from[c]) * m]) }; });
            if (!n)
                for (const i of moved)
                    st.target[i] = res.q[i];
            return { step: this.step_, t: this.t, effective: { targets: Object.fromEntries(moved.map(i => [r.model.joints[i].name, res.q[i]])), error: res.error } };
        }
        else if (v === 'trajectory') {
            if (!Array.isArray(cmd.waypoints) || !cmd.waypoints.length)
                throw Error('trajectory needs waypoints [{ at: seconds from now, targets }]');
            const queue = cmd.waypoints.map(w => { if (!(Number.isFinite(w?.at) && w.at >= 0))
                throw Error('each waypoint needs at (seconds from now, 0 or more)'); return { step: this.step_ + Math.round(w.at * this.hz), targets: this.targetsOf(r, w.targets) }; }).sort((a, b) => a.step - b.step);
            r.queue = queue;
        }
        else if (v === 'grip') {
            if (!g)
                throw Error(`robot ${r.id}: ${r.model.name} declares no gripper`);
            if (cmd.close)
                st.target[g.index] = g.closed;
            else {
                this.letGo(r);
                st.target[g.index] = g.open;
            }
        }
        else if (v === 'remove_robot') {
            this.letGo(r);
            for (const l of r.links) {
                for (const c of l.colliders)
                    this.linkOf.delete(c.handle);
                if (l.rb)
                    this.world.removeRigidBody(l.rb.raw);
            }
            if (r.base) {
                this.world.removeRigidBody(r.base.rb.raw);
                this.fixedBodies = this.fixedBodies.filter(f => f !== r.base);
            }
            this.robots = this.robots.filter(x => x !== r);
            if (this.grab?.robot === r)
                this.grab = null;
            this.scene = { ...this.scene, robots: this.scene.robots.filter(x => x.id !== r.id) };
            this.relayout();
        }
        else
            throw Error(`unknown command ${v}`);
        return { step: this.step_, t: this.t };
    }
    /** Give the engine the definition a robot names (before add_robot, or a scene that names it). */
    provide(ref, definition) { this.history.push({ step: this.step_, provide: ref }); this.devices[ref] = definition; }
    /** The definition's home pose ({ <joint>: radians }) for a device given to the engine. */
    homeOf(ref) { const def = this.devices[ref]; if (!def)
        throw Error(`the engine was not given ${ref}`); return homeJoints(def, robotModel(def, ref)); }
    /** A robot added while it runs: placed at its definition's home unless its joints are given. The layout grows. */
    addRobot(entry) {
        if (!entry.id || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(entry.id) || this.robots.some(r => r.id === entry.id) || this.bodies.has(entry.id))
            throw Error(`add_robot: id ${entry.id} is missing, malformed or taken`);
        const full = { ...entry, joints: entry.joints ?? this.homeOf(entry.device) };
        validateSim({ name: this.scene.name, hz: this.scene.hz, robots: [full] });
        const r = this.makeRobot(full);
        this.robots.push(r);
        this.scene = { ...this.scene, robots: [...(this.scene.robots ?? []), full] };
        this.relayout();
        return { step: this.step_, t: this.t, effective: { joints: full.joints } };
    }
    relayout() {
        this.layout = simLayout(this.scene);
        this.heldIndex = heldIndexOf(this.layout);
        this.frameSize = this.layout.fields.length;
        this.tmpFrame = new Float64Array(this.frameSize);
    }
    /**
     * One vars array holds t, referenced body states, grid and particle statistics, every system's state and the
     * optics' readings, so equations read any of them by name.
     */
    buildEquations() {
        const { scene } = this, slots = new Map();
        let n = 1;
        const slot = name => { slots.set(name, n); return n++; };
        this.bodySlots = new Map();
        for (const b of scene.bodies ?? []) {
            this.bodySlots.set(b.id, n);
            for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'speed'])
                slot(`${b.id}.${k}`);
        }
        // A robot's joints (`<robot>.<joint>`, radians), its tool point (`<robot>.tool_x` …) and whether it holds a body.
        this.robotSlots = new Map();
        for (const r of scene.robots ?? []) {
            this.robotSlots.set(r.id, n);
            for (const k of [...Object.keys(r.joints), 'tool_x', 'tool_y', 'tool_z', 'held'])
                slot(`${r.id}.${k}`);
        }
        this.gridSlots = new Map();
        for (const g of scene.grids ?? []) {
            this.gridSlots.set(g.id, n);
            for (const k of ['mean', 'min', 'max'])
                slot(`${g.id}.${k}`);
        }
        this.particleSlots = new Map();
        for (const p of scene.particles ?? []) {
            this.particleSlots.set(p.id, n);
            for (const k of PARTICLE_STATS)
                slot(`${p.id}.${k}`);
        }
        // Entities' own state: `<entity>.<name>`, read by the economic systems and by any equation that names it.
        this.entityList = [];
        for (const e of scene.entities ?? []) {
            const vars = Object.keys(e.state ?? {});
            this.entityList.push({ spec: e, vars, slots: vars.map(k => slot(`${e.id}.${k}`)), init: vars.map(k => e.state[k]), updates: [], preds: [] });
        }
        this.systems = [];
        for (const y of scene.systems ?? []) {
            const names = systemState(y, scene), sl = names.map(k => slot(`${y.id}.${k}`));
            this.systems.push({ spec: y, names, slots: sl, init: y.kind === 'ode' ? names.map(k => y.state[k]) : null, derivs: null, scratch: y.kind === 'ode' ? [0, 1, 2, 3, 4].map(() => new Float64Array(names.length)) : null, kernel: null });
        }
        // A contact pair's values (`<contact>.normal` …): what the last step measured (SimEngine.measureContacts).
        this.contactSlots = new Map();
        for (let ci = 0; ci < (scene.contacts ?? []).length; ci++) {
            const c = scene.contacts[ci];
            this.contactSlots.set(c.id, n);
            if (this.contacts[ci])
                this.contacts[ci].slot = n;
            for (const k of CONTACT_VALUES)
                slot(`${c.id}.${k}`);
        }
        this.opticsSlots = new Map();
        for (const o of scene.optics ?? []) {
            this.opticsSlots.set(o.id, n);
            for (const d of o.detectors ?? [])
                for (const k of ['', '_mean', '_width'])
                    slot(`${o.id}.${d.id}${k}`);
        }
        this.vars = new Float64Array(n);
        this.slotNames = slots;
        const refs = new Set(), env = (own, params) => name => {
            if (own && own.spec.kind === 'ode' && name in own.spec.state) return slots.get(`${own.spec.id}.${name}`);
            if (params && name in params) return { value: params[name] };
            if (name in this.values) return { value: this.values[name] };
            if (name === 't') return 0;
            return slots.get(name);
        };
        const compile = (src, own) => { if (typeof src === 'number') return () => src; const c = compileExpr(src, env(own, own?.spec.params)); for (const r of c.refs) refs.add(r); return c.fn; };
        for (const y of this.systems) {
            if (y.spec.kind === 'ode')
                y.derivs = y.names.map(k => compile(y.spec.equations[k], y));
            else if (ECONOMIC_SYSTEMS.includes(y.spec.kind))
                y.kernel = createEconomy(y.spec, scene, name => slots.get(name));
            else if (y.spec.kind === 'society')
                y.kernel = createSociety(y.spec);
            else if (y.spec.kind === 'operations') {
                y.kernel = createOps(y.spec, scene.seed);
                y.events = y.kernel.events();
                // Every event of the run so far, for a surface's timeline and playback (`ops_events`).
                y.log = [...y.events];
            }
            else
                y.kernel = createSystem(y.spec, src => compile(src, null));
        }
        // An entity's equations read only its first-person view: its own state (bare or `<id>.<name>`), what it sees, t
        // and the parameters. What it sees must exist in this scene.
        for (const E of this.entityList) {
            const e = E.spec, { own, names } = entityView(e);
            for (const n of e.sees ?? [])
                if (n !== 't' && slots.get(n) === undefined)
                    throw Error(`entity ${e.id}: sees ${n}, which is not a value of this scene`);
            const look = name => {
                if (own.includes(name))
                    return slots.get(`${e.id}.${name}`);
                if (name in this.values)
                    return { value: this.values[name] };
                if (!names.has(name))
                    return undefined;
                return name === 't' ? 0 : slots.get(name);
            };
            const compileOwn = (src, where) => {
                if (typeof src === 'number')
                    return () => src;
                try {
                    const c = compileExpr(src, look);
                    for (const r of c.refs)
                        refs.add(own.includes(r) ? `${e.id}.${r}` : r);
                    return c.fn;
                }
                catch (err) {
                    const m = /unknown name (\S+)/.exec(err.message);
                    throw Error(m ? `entity ${e.id}: ${where} reads ${m[1]}, which it does not see (add it to sees)` : `entity ${e.id}: ${where}: ${err.message}`);
                }
            };
            E.updates = Object.entries(e.update ?? {}).map(([k, src]) => ({ slot: slots.get(`${e.id}.${k}`), fn: compileOwn(src, `update.${k}`) }));
            E.preds = Object.entries(e.predicts ?? {}).map(([target, p]) => {
                const slot = target === 't' ? 0 : own.includes(target) ? slots.get(`${e.id}.${target}`) : slots.get(target);
                if (typeof p !== 'string' && typeof p !== 'number')
                    refs.add(target);
                const fn = typeof p === 'string' || typeof p === 'number' ? compileOwn(p, `predicts.${target}`) : null;
                return { target, slot, model: createPredictor(p, { fn, slot }), pending: NaN, pred: NaN, err: NaN };
            });
            for (const n of e.sees ?? [])
                refs.add(n);
        }
        this.entityScratch = new Float64Array(this.entityList.reduce((k, E) => Math.max(k, E.updates.length), 0));
        this.exprForces = (scene.forces ?? []).filter(f => f.kind === 'expr').map(f => ({ body: this.bodies.get(f.body), fx: [0, 1, 2].map(i => compile(f.expr[i], null)) }));
        for (const m of this.torqueMotors)
            m.fn = compile(m.spec.torque, null);
        this.sourceFns = (scene.grids ?? []).map(g => (g.sources ?? []).map(s => compile(s.rate ?? 1, null)));
        this.electrodeFns = (scene.grids ?? []).map(g => (g.electrodes ?? []).map(e => compile(e.potential, null)));
        this.particleFns = (scene.particles ?? []).map(p => ({ rates: (p.sources ?? []).map(s => compile(s.rate, null)), thermostat: p.thermostat ? compile(p.thermostat.temperature, null) : null }));
        this.motions = this.bodyList.filter(b => b.spec.motion).map(b => ({ body: b, fx: b.spec.motion.map(e => compile(e, null)) }));
        this.benches = (scene.optics ?? []).map(o => createOptics(o, src => compile(src, null)));
        this.env = env;
        this.refs = refs;
        const used = name => [...refs].some(r => r.startsWith(name + '.'));
        this.usedBodies = (scene.bodies ?? []).filter(b => used(b.id)).map(b => b.id);
        this.usedGrids = (scene.grids ?? []).filter(g => used(g.id)).map(g => g.id);
        this.usedParticles = (scene.particles ?? []).filter(p => used(p.id)).map(p => p.id);
        this.usesTime = refs.has('t');
        // The bodies each particle set collides with, posed every step from the engine; a rod's also the bodies its ends
        // are held on (anchors); a cloth's and a rod's also the cloth and rod sets it names.
        const shapeBoundR = sh => {
            if (sh.type === 'box') return Math.hypot(sh.hx, sh.hy, sh.hz);
            if (sh.type === 'sphere') return sh.r;
            if (sh.type === 'capsule') return sh.half + sh.r;
            if (sh.type === 'cylinder') return Math.hypot(sh.r, sh.half);
            if (sh.type === 'hull') {
                let r2 = 0;
                for (const pt of sh.points) { const d2 = pt[0] * pt[0] + pt[1] * pt[1] + pt[2] * pt[2]; if (d2 > r2) r2 = d2; }
                return Math.sqrt(r2);
            }
            if (sh.type === 'hulls') {
                let r2 = 0;
                for (const piece of sh.pieces)
                    for (const pt of piece) { const d2 = pt[0] * pt[0] + pt[1] * pt[1] + pt[2] * pt[2]; if (d2 > r2) r2 = d2; }
                return Math.sqrt(r2);
            }
            return Infinity;
        };
        const posedBody = id => {
            const entry = this.bodies.get(id), shape = entry.spec.shape;
            return { id, entry, shape, fixed: entry.spec.type === 'fixed', posed: false, boundR: shapeBoundR(shape), p: [0, 0, 0], q: [0, 0, 0, 1], sp: [0, 0, 0], sq: [0, 0, 0, 1] };
        };
        this.colliders = (scene.particles ?? []).map(p => (p.collide ?? []).filter(id => this.bodies.has(id)).map(posedBody));
        this.anchors = (scene.particles ?? []).map((p, i) => {
            const held = [...new Set([...(p.rod?.attach ?? []).map(a => a.body), ...(p.cloth?.hold ?? []).map(h => h.body)].filter(b => b !== undefined))];
            return held.map(id => this.colliders[i].find(c => c.id === id) ?? posedBody(id));
        });
        this.deformables = (scene.particles ?? []).map(p => (p.collide ?? []).filter(id => !this.bodies.has(id)));
        this.hasRodAttach = this.particles.some(p => p.set.rod?.attach.length);
        this.linkWires();
        // Each rod set's sockets (`rod.sockets`), in a grid per body: what `connectors` and `seat { socket }` read.
        this.socketGrids = (scene.particles ?? []).map(p => p.rod?.sockets?.length ? socketGrid(p.rod.sockets) : null);
        // Map unit -> physiology ODE system (`<unit>-phys`) for live exertion/emotion coupling and sensor readout.
        this.physSystems = new Map();
        for (const y of this.systems)
            if (y.spec.kind === 'ode' && y.spec.id.endsWith('-phys')) {
                const unit = y.spec.id.slice(0, -5);
                if (this.units.has(unit) || this.minds.has(unit))
                    this.physSystems.set(unit, y);
            }
        // Build Hill-type joint muscle state per muscle-actuated unit (`scene.muscles`).
        this.muscles = new Map();
        this.muscleJoint = new Map();
        for (const spec of scene.muscles ?? []) {
            const u = this.units.get(spec.unit);
            if (!u)
                continue;
            const { unit, joints: maxMap = {}, ...cfg } = spec;
            const joints = new Map();
            for (const cid of u.constraints) {
                const mo = this.motorOf(cid);
                if (!mo?.driveRaw || !mo.spec?.motor || 'torque' in mo.spec.motor || 'pd' in mo.spec.motor)
                    continue;
                const initTarget = mo.spec.motor.target ?? 0;
                const jm = {
                    id: cid, unit,
                    target: initTarget, smoothTarget: initTarget,
                    kp: mo.spec.motor.stiffness ?? 100, kd: mo.spec.motor.damping ?? 10,
                    maxTorque: maxMap[cid] ?? 120, limits: mo.spec.limits ?? null,
                    act: 0, torque: 0, cap: maxMap[cid] ?? 120, power: 0,
                };
                joints.set(cid, jm);
                this.muscleJoint.set(cid, jm);
            }
            this.muscles.set(unit, { cfg, joints });
        }
        this.resetState();
    }
    /**
     * Each rod end of the scene that can go into a socket, and its connector state now (world/sim-touch.js
     * rodConnectors): [{ particles, node, inner, state, socket }], for the sets that name sockets. What every surface
     * shows, and what an agent reads.
     */
    connectors() {
        const out = [], poseOf = id => { const b = this.bodies.get(id); if (!b)
            return null; const t = b.rb.translation(), q = b.rb.rotation(); return { p: [t.x, t.y, t.z], q: [q.x, q.y, q.z, q.w] }; };
        this.particles.forEach((p, i) => {
            const grid = this.socketGrids?.[i];
            if (grid && p.set.rod)
                for (const c of rodConnectors(p.set.rod, p.set.x, grid, poseOf))
                    out.push({ particles: p.spec.id, ...c });
        });
        return out;
    }
    /**
     * A wire soldered or crimped between two bodies, a dynamic one among them, pulls them: a rope joint of the strand's
     * length between its two joints (taut, its stretch, far stiffer than a step, is the joint's, solved by Rapier with the
     * bodies' real masses), and a spring of its bend, 3 EI / L³, toward the joints' distance as laid (a slack wire still
     * holds what it joins a little). Rapier solves both in its own constraint solve, so it is stable at any mass; the rod
     * itself only follows its two bodies, as before. A strand held at a point of the world, not on a body, joins nothing.
     */
    linkWires() {
        const { R, k } = this;
        this.wireJoints = [];
        if (!this.world)
            return;
        for (const p of this.particles) {
            const Rd = p.set.rod;
            if (!Rd)
                continue;
            for (let s = 0; s < Rd.nS; s++) {
                const first = Rd.start[s], last = Rd.start[s + 1] - 1, held = node => Rd.attach.find(a => a.node === node && (a.hold === 'solder' || a.hold === 'crimp') && a.body !== undefined);
                const a = held(first), b = held(last), A = a && this.bodies.get(a.body), B = b && this.bodies.get(b.body);
                if (!A || !B || A === B || ![A, B].some(e => (e.spec.type ?? 'dynamic') === 'dynamic'))
                    continue;
                let L = 0;
                for (let e = 0; e < Rd.nE; e++)
                    if (Rd.strandOf[e] === s)
                        L += Rd.l0[e];
                const at = (end, entry) => { const t = entry.rb.translation(), q = entry.rb.rotation(), w = rotate(q, end.at); return [t.x + w[0], t.y + w[1], t.z + w[2]]; };
                const pa = at(a, A), pb = at(b, B), laid = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
                const anchor = v => ({ x: v[0] * k, y: v[1] * k, z: v[2] * k }), bend = Rd.law.bend, EI = Array.isArray(bend) ? Math.max(...bend) : bend ?? 0;
                const rope = this.world.createImpulseJoint(R.JointData.rope(L * k, anchor(a.at), anchor(b.at)), A.rb.raw, B.rb.raw, true);
                // Spring stiffness in Rapier's units: N/m is (kg·mm/s²)/mm = kg/s², unchanged; damping likewise.
                const kb = L > 0 ? 3 * EI / L ** 3 : 0, m = Math.min(...[A, B].filter(e => (e.spec.type ?? 'dynamic') === 'dynamic').map(e => e.rb.mass()));
                const spring = kb > 0 ? this.world.createImpulseJoint(R.JointData.spring(laid * k, kb, 2 * Math.sqrt(kb * m), anchor(a.at), anchor(b.at)), A.rb.raw, B.rb.raw, true) : null;
                this.wireJoints.push({ set: p.spec.id, strand: s, a: a.body, b: b.body, length: L, rope, spring });
            }
        }
    }
    /**
     * A part standing on its leads: each free tip of a lead soldered or crimped to a dynamic body (not in a socket) is a
     * ball of the lead's radius on that body, where the lead's tip is at rest in the body's frame (sim-rod.js
     * restTipInBody: its rest shape from its joint), so the tips that touch carry the part's weight in Rapier's contacts
     * (the rod's own contact holds its nodes, not the part). A bend set past yield moves the ball with the rest shape
     * (`restVersion`); the floor's push on the tip, an elastic bend, does not: a ball moved with the rod's tip as it is
     * followed the tip the floor held, and the part sank onto its leads (3.8 mm of 10). Taken away while the tip is in a
     * socket (the seat holds the part then: seatParts).
     */
    leadTips() {
        const { R, k } = this, live = new Set();
        this.tips ??= new Map();
        for (const p of this.particles) {
            const Rd = p.set.rod;
            if (!Rd)
                continue;
            for (const a of Rd.attach) {
                if ((a.hold !== 'solder' && a.hold !== 'crimp') || a.body === undefined)
                    continue;
                const part = this.bodies.get(a.body);
                if (!part || (part.spec.type ?? 'dynamic') !== 'dynamic')
                    continue;
                const st = Rd.strandOf[a.endEdge], tip = a.node === Rd.start[st] ? Rd.start[st + 1] - 1 : Rd.start[st];
                if (Rd.held[tip] || Rd.attach.some(o => o.node === tip && o.state !== 'released'))
                    continue;
                const key = `${p.spec.id}:${tip}`, known = this.tips.get(key), version = Rd.restVersion ?? 0;
                live.add(key);
                if (known && known.version === version)
                    continue;
                // The tip at rest in the part's frame: the lead's rest shape from its joint, which a bend past yield moves
                // and the floor's push on the tip does not.
                const local = restTipInBody(p.set, a);
                if (!local)
                    continue;
                if (known) {
                    known.collider.setTranslationWrtParent({ x: local[0] * k, y: local[1] * k, z: local[2] * k });
                    known.version = version;
                    known.local = local;
                    continue;
                }
                const desc = R.ColliderDesc.ball(Rd.radius * k).setDensity(0).setFriction(p.spec.friction ?? 0.4).setTranslation(local[0] * k, local[1] * k, local[2] * k);
                this.tips.set(key, { collider: this.world.createCollider(desc, part.rb.raw), version, local });
            }
        }
        for (const [key, c] of this.tips)
            if (!live.has(key)) {
                this.world.removeCollider(c.collider, true);
                this.tips.delete(key);
            }
    }
    /**
     * An equation over this scene (what a trial's criterion or score reads: `ball.x`, `heat.max`, `t` …), compiled now.
     * From here on the engine keeps the parts of the scene it names up to date. Returns () => its value at the current step.
     */
    expr(src) {
        const c = compileExpr(src, this.env(null, null));
        for (const r of c.refs) {
            const head = r.split('.')[0];
            if (this.bodySlots.has(head) && !this.usedBodies.includes(head))
                this.usedBodies.push(head);
            if (this.gridSlots.has(head) && !this.usedGrids.includes(head))
                this.usedGrids.push(head);
            if (this.particleSlots.has(head) && !this.usedParticles.includes(head))
                this.usedParticles.push(head);
        }
        return () => {
            this.vars[0] = this.t;
            this.readBodies();
            for (const gr of this.grids)
                if (this.usedGrids.includes(gr.spec.id)) {
                    const s = this.gridSlots.get(gr.spec.id);
                    gridStats(gr.grid, gr.stats);
                    this.vars[s] = gr.stats[0];
                    this.vars[s + 1] = gr.stats[1];
                    this.vars[s + 2] = gr.stats[2];
                }
            for (const p of this.particles)
                if (this.usedParticles.includes(p.spec.id))
                    this.writeParticleStats(p);
            return c.fn(this.vars);
        };
    }
    resetState() {
        this.vars.fill(0);
        for (const E of this.entityList) {
            E.slots.forEach((s, i) => { this.vars[s] = E.init[i]; });
            for (const p of E.preds) {
                p.model.reset();
                p.pending = p.pred = p.err = NaN;
            }
        }
        for (const y of this.systems) {
            if (y.init)
                y.slots.forEach((s, i) => { this.vars[s] = y.init[i]; });
            else {
                y.kernel.reset();
                y.kernel.prime?.(this.vars);
                y.kernel.write(this.vars, y.slots);
                // A plant back at step 0 makes its events again from the start: those of before are not of this run.
                if (y.spec.kind === 'operations') {
                    y.events = y.kernel.events();
                    y.log = [...y.events];
                }
            }
        }
        for (const p of this.particles)
            this.writeParticleStats(p);
        this.traceOptics();
    }
    get t() { return this.step_ * this.dt; }
    get steps() { return this.step_; }
    /** Body poses and velocities, and the robots' joints and tool points, into vars for the equations that read them. */
    readBodies() {
        for (const r of this.robots) {
            const s = this.robotSlots.get(r.id);
            if (s === undefined)
                continue;
            const vars = this.vars;
            r.order.forEach((i, k) => { vars[s + k] = r.state.q[i]; });
            const o = s + r.order.length, tp = r.fk.tool.p;
            vars[o] = tp[0];
            vars[o + 1] = tp[1];
            vars[o + 2] = tp[2];
            vars[o + 3] = r.held ? 1 : 0;
        }
        for (const id of this.usedBodies) {
            const e = this.bodies.get(id), s = this.bodySlots.get(id), p = e.rb.translation(), v = e.rb.linvel(), vars = this.vars;
            vars[s] = p.x;
            vars[s + 1] = p.y;
            vars[s + 2] = p.z;
            vars[s + 3] = v.x;
            vars[s + 4] = v.y;
            vars[s + 5] = v.z;
            vars[s + 6] = Math.hypot(v.x, v.y, v.z);
        }
    }
    writeParticleStats(p) {
        const s = this.particleSlots.get(p.spec.id), st = particleStats(p.set);
        for (let i = 0; i < st.length; i++)
            this.vars[s + i] = st[i];
    }
    traceOptics() {
        this.benches.forEach((b, i) => {
            b.trace(this.vars);
            const s = this.opticsSlots.get(b.spec.id);
            for (let k = 0; k < b.stats.length; k++)
                this.vars[s + k] = b.stats[k];
        });
    }
    /** The current value of a scene name (`us.stock`, `oil.us.inflow`, `t` …), or undefined when there is none. */
    read(name) {
        if (name === 't')
            return this.t;
        const s = this.slotNames?.get(name);
        return s === undefined ? undefined : this.vars[s];
    }
    /**
     * Entities, first in a step: each one predicts the next step from what it sees now (its models keep their own
     * memory). Then the engine computes every entity's updates from the same view and writes them together.
     */
    stepEntities() {
        const vars = this.vars;
        for (const E of this.entityList)
            for (const p of E.preds)
                p.pending = p.model.next(vars);
        for (const E of this.entityList) {
            const tmp = this.entityScratch;
            E.updates.forEach((u, i) => { tmp[i] = u.fn(vars); });
            E.updates.forEach((u, i) => { vars[u.slot] = tmp[i]; });
        }
    }
    /** After a step: what each prediction made for this step was, and its error against what happened. */
    scorePredictions() {
        if (!this.entityList.length)
            return;
        this.vars[0] = this.t;
        this.readBodies();
        for (const E of this.entityList)
            for (const p of E.preds) {
                p.pred = p.pending;
                p.err = this.vars[p.slot] - p.pending;
            }
    }
    /** Live telemetry from the unified bidirectional multiphysics coupler (or null if unused). */
    multiphysicsState() {
        return this.coupler ? this.coupler.state() : null;
    }
    /** Advance one fixed step. */
    step() {
        const { vars, dt } = this;
        vars[0] = this.t;
        this.readBodies();
        for (const gr of this.grids)
            if (this.usedGrids.includes(gr.spec.id)) {
                const s = this.gridSlots.get(gr.spec.id);
                gridStats(gr.grid, gr.stats);
                vars[s] = gr.stats[0];
                vars[s + 1] = gr.stats[1];
                vars[s + 2] = gr.stats[2];
            }
        for (const p of this.particles)
            if (this.usedParticles.includes(p.spec.id))
                this.writeParticleStats(p);
        this.stepEntities();
        if (this.minds?.size || this.physSystems?.size)
            this.stepMindsAndPhysiology(dt);
        for (const y of this.systems) {
            if (y.derivs) {
                const sub = y.spec.substeps ?? 1;
                for (let k = 0; k < sub; k++)
                    stepOde(y.slots, y.derivs, vars, dt / sub, y.spec.method ?? 'rk4', y.scratch);
            }
            else if (y.bridge) {
                // The physics first (what a unit carried where), then the plant, then the plant into the physics.
                y.bridge.read();
                y.kernel.step(vars, dt);
                y.kernel.write(vars, y.slots);
                y.bridge.write();
                const made = y.kernel.events();
                y.events.push(...made);
                y.log.push(...made);
            }
            else {
                y.kernel.step(vars, dt);
                y.kernel.write(vars, y.slots);
                if (y.events) {
                    const made = y.kernel.events();
                    y.events.push(...made);
                    y.log.push(...made);
                }
            }
        }
        this.applyForces();
        this.stepMotorPaths();
        this.applyWalkBalance();
        if (this.muscles?.size)
            this.stepMuscles(dt);
        if (this.faces.size)
            this.stepFaces();
        if (this.grids.length)
            this.grids.forEach((gr, gi) => stepGrid(gr.grid, dt, this.sourceFns[gi].map(f => f(vars)), this.electrodeFns[gi].map(f => f(vars))));
        for (let i = 0; i < this.particles.length; i++) {
            const p = this.particles[i], fns = this.particleFns[i];
            if (fns.thermostat)
                p.set.thermostatT = fns.thermostat(vars);
            const bodies = this.colliders[i], anchors = this.anchors[i];
            const cloth = p.set.kind === 'cloth';
            const nedoSoft = !cloth && !!p.set.nedo;
            const canSleep = p.set.kind === 'granular' && !p.spec.sources?.length && !fns.thermostat && !this.deformables[i].length;
            if (canSleep && p.asleep) {
                const set = p.set, n = set.count, g = this.gravity;
                let awake = n !== p.sleepCount || set.t !== p.sleepT || g[0] !== p.sleepG[0] || g[1] !== p.sleepG[1] || g[2] !== p.sleepG[2];
                if (!awake && n > 0) {
                    const v = set.v;
                    for (let k = 0; k < 3 * n; k++) {
                        if (v[k] * v[k] > 1e-12) { awake = true; break; }
                    }
                }
                if (!awake && n > 0) {
                    const box = p.sleepBox, x = set.x, rad = (p.spec.radius ?? 0.002) + 0.002, k = this.k;
                    for (let bi = 0; bi < bodies.length; bi++) {
                        const b = bodies[bi];
                        if (b.fixed)
                            continue;
                        const t = b.entry.rb.raw.translation(), q = b.entry.rb.raw.rotation();
                        const px = t.x / k, py = t.y / k, pz = t.z / k;
                        const moved = Math.abs(px - b.sp[0]) > 1e-4 || Math.abs(py - b.sp[1]) > 1e-4 || Math.abs(pz - b.sp[2]) > 1e-4
                            || Math.abs(q.x - b.sq[0]) > 2e-3 || Math.abs(q.y - b.sq[1]) > 2e-3 || Math.abs(q.z - b.sq[2]) > 2e-3 || Math.abs(q.w - b.sq[3]) > 2e-3;
                        if (moved) {
                            const r = b.boundR + rad;
                            const nearOld = b.sp[0] + r >= box[0] && b.sp[0] - r <= box[3] && b.sp[1] + r >= box[1] && b.sp[1] - r <= box[4] && b.sp[2] + r >= box[2] && b.sp[2] - r <= box[5];
                            const nearNew = px + r >= box[0] && px - r <= box[3] && py + r >= box[1] && py - r <= box[4] && pz + r >= box[2] && pz - r <= box[5];
                            if (nearOld || nearNew) {
                                const r2 = r * r;
                                let hitsParticle = !Number.isFinite(r2);
                                if (!hitsParticle) {
                                    for (let k = 0; k < n; k++) {
                                        const o = 3 * k, vx = x[o], vy = x[o + 1], vz = x[o + 2];
                                        const dx1 = px - vx, dy1 = py - vy, dz1 = pz - vz;
                                        if (dx1 * dx1 + dy1 * dy1 + dz1 * dz1 <= r2) { hitsParticle = true; break; }
                                        const dx0 = b.sp[0] - vx, dy0 = b.sp[1] - vy, dz0 = b.sp[2] - vz;
                                        if (dx0 * dx0 + dy0 * dy0 + dz0 * dz0 <= r2) { hitsParticle = true; break; }
                                    }
                                }
                                if (hitsParticle) {
                                    awake = true;
                                    break;
                                }
                            }
                            b.p[0] = px; b.p[1] = py; b.p[2] = pz;
                            b.q[0] = q.x; b.q[1] = q.y; b.q[2] = q.z; b.q[3] = q.w;
                            b.sp[0] = px; b.sp[1] = py; b.sp[2] = pz;
                            b.sq[0] = q.x; b.sq[1] = q.y; b.sq[2] = q.z; b.sq[3] = q.w;
                        }
                    }
                }
                if (!awake) {
                    const h = dt * (p.spec.time_scale ?? 1);
                    set.t += h;
                    p.sleepT = set.t;
                    for (let k = 0; k < n; k++)
                        set.age[k] += h;
                    continue;
                }
                p.asleep = false;
                p.stillSteps = 0;
            }
            const k = this.k;
            for (let bi = 0; bi < bodies.length; bi++) {
                const b = bodies[bi];
                if (!b.fixed || !b.posed) {
                    const t = b.entry.rb.raw.translation(), q = b.entry.rb.raw.rotation();
                    b.p[0] = t.x / k;
                    b.p[1] = t.y / k;
                    b.p[2] = t.z / k;
                    b.q[0] = q.x;
                    b.q[1] = q.y;
                    b.q[2] = q.z;
                    b.q[3] = q.w;
                    b.posed = true;
                }
                if ((cloth || nedoSoft) && !b.fixed)
                    this.bodyMotion(b, dt);
            }
            for (let ai = 0; ai < anchors.length; ai++) {
                const b = anchors[ai];
                if (!b.fixed || !b.posed) {
                    const t = b.entry.rb.raw.translation(), q = b.entry.rb.raw.rotation();
                    b.p[0] = t.x / k;
                    b.p[1] = t.y / k;
                    b.p[2] = t.z / k;
                    b.q[0] = q.x;
                    b.q[1] = q.y;
                    b.q[2] = q.z;
                    b.q[3] = q.w;
                    b.posed = true;
                }
                if ((cloth || nedoSoft) && !b.fixed)
                    this.bodyMotion(b, dt);
            }
            if (cloth && p.spec.cloth.hold)
                this.holdCloth(p, anchors);
            let prevX = null;
            if (canSleep && p.set.count > 0) {
                const n3 = 3 * p.set.count;
                if (!p.prevX || p.prevX.length < n3) p.prevX = new Float64Array(3 * p.set.max);
                prevX = p.prevX;
                prevX.set(p.set.x.subarray(0, n3));
            }
            const defs = this.deformables[i];
            const sets = defs.length ? defs.map(id => ({ id, set: this.particles.find(x => x.spec.id === id).set })) : [];
            const rates = fns.rates.length ? fns.rates.map(f => f(vars)) : [];
            stepParticles(p.set, dt, { gravity: this.gravity, bodies, anchors, sets, rates, ...(this.nedoWeights ? { nedoWeights: this.nedoWeights } : {}) });
            if (canSleep) {
                const set = p.set, n = set.count;
                let still = n > 0;
                if (still && prevX) {
                    const x = set.x, s = set.s;
                    for (let k = 0; k < n; k++) {
                        if (s[k] > 1e-6) { still = false; break; }
                        const o = 3 * k;
                        if (Math.abs(x[o] - prevX[o]) > 1e-8 || Math.abs(x[o + 1] - prevX[o + 1]) > 1e-8 || Math.abs(x[o + 2] - prevX[o + 2]) > 1e-8) {
                            still = false;
                            break;
                        }
                    }
                }
                if (still) {
                    p.stillSteps = (p.stillSteps ?? 0) + 1;
                    if (p.stillSteps >= 2) {
                        p.asleep = true;
                        p.sleepCount = n;
                        p.sleepT = set.t;
                        p.sleepG = [this.gravity[0], this.gravity[1], this.gravity[2]];
                        const x = set.x, pad = (p.spec.radius ?? 0.002) + 0.004;
                        let loX = Infinity, loY = Infinity, loZ = Infinity, hiX = -Infinity, hiY = -Infinity, hiZ = -Infinity;
                        for (let k = 0; k < n; k++) {
                            const o = 3 * k, vx = x[o], vy = x[o + 1], vz = x[o + 2];
                            if (vx < loX) loX = vx; if (vx > hiX) hiX = vx;
                            if (vy < loY) loY = vy; if (vy > hiY) hiY = vy;
                            if (vz < loZ) loZ = vz; if (vz > hiZ) hiZ = vz;
                        }
                        p.sleepBox = [loX - pad, loY - pad, loZ - pad, hiX + pad, hiY + pad, hiZ + pad];
                        for (let bi = 0; bi < bodies.length; bi++) {
                            const b = bodies[bi];
                            if (b.fixed) continue;
                            b.sp[0] = b.p[0]; b.sp[1] = b.p[1]; b.sp[2] = b.p[2];
                            b.sq[0] = b.q[0]; b.sq[1] = b.q[1]; b.sq[2] = b.q[2]; b.sq[3] = b.q[3];
                        }
                    }
                } else {
                    p.stillSteps = 0;
                }
            }
            if (cloth || nedoSoft)
                this.pushBodies(p.set, bodies);
            else if (p.set.rod)
                this.pushRodBodies(p.set, bodies, anchors, dt);
        }
        if (this.motions.length) {
            // A kinematic body with a motion is where its equations put it at the end of this step.
            vars[0] = this.t + dt;
            for (const m of this.motions)
                m.body.rb.setNextKinematicTranslation({ x: m.fx[0](vars), y: m.fx[1](vars), z: m.fx[2](vars) });
            vars[0] = this.t;
        }
        this.stepRobots();
        this.stepAircraft();
        if (this.seats?.size || this.hasRodAttach) {
            this.seatParts();
            if (this.world)
                this.leadTips();
        }
        if (this.linkOf?.size) {
            // Each dynamic body's velocity before the step: robotLoads reads what the step changed.
            this.v0.clear();
            for (const b of this.bodyList)
                if (b.rb.isDynamic())
                    this.v0.set(b, b.rb.linvel());
        }
        this.gripForces();
        if (this.holds?.size)
            this.stepHolds();
        this.stepReach();
        if (this.rolling?.size)
            for (const pair of this.rolling.values())
                for (const rb of pair)
                    if (rb.raw.isSleeping())
                        rb.raw.wakeUp();
        if (this.coupler)
            this.coupler.preStep(this, dt);
        this.world?.step(this.events ?? undefined, this.hooks ?? undefined);
        if (this.seats?.size)
            this.seatHold();
        if (this.pushed?.length)
            this.unpushBodies();
        if (this.contacts.length)
            this.measureContacts();
        if (this.batteries.length)
            this.stepBatteries();
        if (this.coupler)
            this.coupler.postStep(this, dt);
        this.stepScrews();
        if (this.linkOf?.size)
            this.robotLoads();
        if (this.cutting)
            this.cut();
        if (this.mates.length)
            this.stepMates();
        if (this.interlocks.length)
            this.stepInterlocks();
        // A held body never moves faster than the grab's max_speed (a pull through other bodies would otherwise launch it).
        if (this.grab || this.tracks.size) {
            const clampGrab = gr => {
                if (!gr?.body)
                    return;
                const v = gr.body.rb.linvel(), w = gr.body.rb.angvel(), sv = Math.hypot(v.x, v.y, v.z), sw = Math.hypot(w.x, w.y, w.z), wmax = gr.max_speed * 4;
                if (sv > gr.max_speed)
                    gr.body.rb.setLinvel({ x: v.x * gr.max_speed / sv, y: v.y * gr.max_speed / sv, z: v.z * gr.max_speed / sv }, true);
                if (sw > wmax)
                    gr.body.rb.setAngvel({ x: w.x * wmax / sw, y: w.y * wmax / sw, z: w.z * wmax / sw }, true);
            };
            if (this.grab) clampGrab(this.grab);
            for (const gr of this.tracks.values()) clampGrab(gr);
        }
        this.step_++;
        // a joint's turn is unwrapped on the record clock, never by reading a frame: a run that records and one that
        // does not end with the same frame to the byte (frame() reads state and changes none)
        if (this.step_ % this.recordEvery === 0)
            this.unwrapJoints();
        this.scorePredictions();
        if (this.benches.length) {
            vars[0] = this.t;
            this.readBodies();
            this.traceOptics();
        }
    }
    /**
     * A cloth meets a moving body where it is at each of its sub-steps (sim-cloth.js stepCloth): `b.v`, the velocity of
     * its origin (b.p), and `b.w`, its angular velocity, are the motion its pose made over the last step. Rapier's own
     * velocities are not always that: a shell on five frictional pin tips read a spin of 0.17 rad/s about the vertical
     * that never turned it, and a cloth swept by that spin was dragged round by its friction and drove the shell.
     * Rapier's are read only on a body's first step, or after a reset.
     */
    bodyMotion(b, dt) {
        const p = b.p, q = b.q, last = b.last;
        if (last && last.step === this.step_ - 1) {
            for (let d = 0; d < 3; d++)
                b.v[d] = (p[d] - last.p[d]) / dt;
            // dq = q ⊗ conj(q_last) = (axis sin(θ/2), cos(θ/2)): ω = axis θ / dt.
            const l = last.q, x = q[3] * -l[0] + q[0] * l[3] + q[1] * -l[2] - q[2] * -l[1], y = q[3] * -l[1] - q[0] * -l[2] + q[1] * l[3] + q[2] * -l[0], z = q[3] * -l[2] + q[0] * -l[1] - q[1] * -l[0] + q[2] * l[3], w = q[3] * l[3] + q[0] * l[0] + q[1] * l[1] + q[2] * l[2];
            const s = Math.hypot(x, y, z), th = 2 * Math.atan2(s, Math.abs(w)), k = s > 0 ? Math.sign(w || 1) * th / (s * dt) : 0;
            b.w[0] = x * k;
            b.w[1] = y * k;
            b.w[2] = z * k;
        }
        else {
            const v = b.entry.rb.velocityAtPoint({ x: p[0], y: p[1], z: p[2] }), w = b.entry.rb.angvel();
            b.v = [v.x, v.y, v.z];
            b.w = [w.x, w.y, w.z];
        }
        b.last ??= { p: [0, 0, 0], q: [0, 0, 0, 1], step: 0 };
        b.last.p.splice(0, 3, p[0], p[1], p[2]);
        b.last.q.splice(0, 4, q[0], q[1], q[2], q[3]);
        b.last.step = this.step_;
    }
    /**
     * Two-way coupling: what a cloth's contacts gave each dynamic body this step (sim-cloth.js accumulateContact: the
     * opposite of each push's m Δ / h, summed over its sub-steps, with its moment) is applied to the body in the rigid
     * step, as a force at its centre of mass and a torque about it: the impulse over the cloth's time. A force is spread
     * over the solver's substeps as the body's weight is; the same impulse applied before the step met its supports in
     * the first substep only. The force the cloth records on the body (`cloth.<id>.on.<body>`) is this force.
     * `unpushBodies` takes them off after the step: a Rapier force stays until it is reset.
     */
    pushBodies(set, bodies) {
        const acc = set.cloth?.contact ?? set.nedo?.contact, J = acc?.J;
        if (!J || !(acc.time > 0))
            return;
        for (let bi = 0; bi < bodies.length; bi++) {
            const entry = bodies[bi].entry, rb = entry.rb, q = 7 * bi;
            if ((entry.spec.type ?? 'dynamic') !== 'dynamic')
                continue;
            if (!J[q] && !J[q + 1] && !J[q + 2] && !J[q + 3] && !J[q + 4] && !J[q + 5])
                continue;
            // The moment about the body's origin, moved to its centre of mass: τ_c = τ_p + (p − c) × F.
            const s = 1 / acc.time, p = bodies[bi].p, c = rb.worldCom(), fx = J[q] * s, fy = J[q + 1] * s, fz = J[q + 2] * s, dx = p[0] - c.x, dy = p[1] - c.y, dz = p[2] - c.z;
            const f = { x: fx, y: fy, z: fz }, t = { x: J[q + 3] * s + dy * fz - dz * fy, y: J[q + 4] * s + dz * fx - dx * fz, z: J[q + 5] * s + dx * fy - dy * fx };
            rb.addForce(f, true);
            rb.addTorque(t, true);
            (this.pushed ??= []).push({ rb, f, t });
        }
    }
    /**
     * After a rod set's step, its reactions on the dynamic bodies, as forces over the coming rigid step (taken off after it,
     * as a cloth's): each body its nodes touched takes the opposite of their contacts' impulses, so a wire resting on a part
     * pushes it; a part a free lead is soldered or crimped to carries that lead's weight. A part whose leads are in sockets
     * is held by them as a seat (seatParts), not by their forces: a lead is far stiffer than a light part over a step (a
     * 0.6 mm copper lead 10 mm long is about 3 MN/m along its length against a resistor of 0.25 g), and its force applied
     * over one rigid step flings the part.
     */
    pushRodBodies(set, bodies, anchors, dt) {
        const R = set.rod, J = R.contact?.J, s = 1 / (R.contact?.time || dt);
        const dynamic = entry => (entry.spec.type ?? 'dynamic') === 'dynamic';
        const push = (entry, f, t) => {
            entry.rb.addForce(f, true);
            entry.rb.addTorque(t, true);
            (this.pushed ??= []).push({ rb: entry.rb, f, t });
        };
        if (J)
            for (let bi = 0; bi < bodies.length; bi++) {
                const entry = bodies[bi].entry, k = 6 * bi;
                if (!dynamic(entry) || !(J[k] || J[k + 1] || J[k + 2]))
                    continue;
                // The moment about the body's origin, moved to its centre of mass: τ_c = τ_p + (p − c) × F.
                const p = bodies[bi].p, c = entry.rb.worldCom(), fx = J[k] * s, fy = J[k + 1] * s, fz = J[k + 2] * s, dx = p[0] - c.x, dy = p[1] - c.y, dz = p[2] - c.z;
                push(entry, { x: fx, y: fy, z: fz }, { x: J[k + 3] * s + dy * fz - dz * fy, y: J[k + 4] * s + dz * fx - dx * fz, z: J[k + 5] * s + dx * fy - dy * fx });
            }
        for (const a of R.attach) {
            // A socket on a dynamic body (a breadboard not held down) takes the opposite of its hold on the lead, at its
            // mouth: a pulled wire tugs its board. No more than the socket's retention: past it the lead slips, and the
            // grip is what the board feels. A part's lead in its seat acts on the board through the seat (seatParts).
            if (a.hold === 'insert') {
                if (a.body === undefined || a.state !== 'inserted' || a.governed || !a.mouth)
                    continue;
                const b = anchors.find(x => x.id === a.body);
                if (!b || !dynamic(b.entry))
                    continue;
                const m = Math.hypot(a.force[0], a.force[1], a.force[2]), cap = m > a.retention ? a.retention / m : 1;
                const f = { x: -a.force[0] * cap, y: -a.force[1] * cap, z: -a.force[2] * cap }, c = b.entry.rb.worldCom(), r = [a.mouth[0] - c.x, a.mouth[1] - c.y, a.mouth[2] - c.z];
                push(b.entry, f, { x: r[1] * f.z - r[2] * f.y, y: r[2] * f.x - r[0] * f.z, z: r[0] * f.y - r[1] * f.x });
                continue;
            }
            if (a.body === undefined || a.state === 'released')
                continue;
            const b = anchors.find(x => x.id === a.body);
            if (!b || !dynamic(b.entry) || this.seats?.has(b.entry))
                continue;
            const st = R.strandOf[a.endEdge], first = R.start[st], last = R.start[st + 1] - 1, other = a.node === first ? last : first;
            if (R.held[other] || R.attach.some(o => o.node === other && o.state !== 'released'))
                continue;
            let m = 0;
            for (let i = first; i <= last; i++)
                m += R.mass[i];
            const at = rotate({ x: b.q[0], y: b.q[1], z: b.q[2], w: b.q[3] }, a.at), c = b.entry.rb.worldCom(), r = [b.p[0] + at[0] - c.x, b.p[1] + at[1] - c.y, b.p[2] + at[2] - c.z];
            const f = { x: m * this.gravity[0], y: m * this.gravity[1], z: m * this.gravity[2] };
            push(b.entry, f, { x: r[1] * f.z - r[2] * f.y, y: r[2] * f.x - r[0] * f.z, z: r[0] * f.y - r[1] * f.x });
        }
    }
    /**
     * A part held by its leads in sockets: each dynamic body with a lead soldered or crimped to it whose other end is in a
     * socket. The part is held to the socket's body as its leads hold it there: still while the pull on it along the
     * sockets' axis (the hand's, a track's and its weight) is within the sum of their retentions, and sliding along that
     * axis by the excess when it is over it, at most at a lead's slip speed, as a lead alone slips (sim-rod.js
     * pulledOut). Its leads slide in their sockets with it, and a lead slid out of its mouth is released. A seat is formed again whenever its leads change (one seated, one pulled out), where the part is
     * then. Before the rigid step: the forces; after it: the part put back on its seat (seatHold).
     */
    seatParts() {
        const groups = new Map();
        for (const p of this.particles) {
            const R = p.set.rod;
            if (!R)
                continue;
            for (const a of R.attach) {
                a.governed = false;
                if (a.hold !== 'insert' || a.state !== 'inserted')
                    continue;
                const st = R.strandOf[a.endEdge], other = a.node === R.start[st] ? R.start[st + 1] - 1 : R.start[st];
                const b = R.attach.find(o => o.node === other && (o.hold === 'solder' || o.hold === 'crimp') && o.body !== undefined);
                const part = b && this.bodies.get(b.body);
                if (!part || (part.spec.type ?? 'dynamic') !== 'dynamic')
                    continue;
                const g = groups.get(part) ?? groups.set(part, { ends: [], socket: a.body !== undefined ? this.bodies.get(a.body) ?? null : null }).get(part);
                g.ends.push({ R, a });
            }
        }
        this.seats ??= new Map();
        for (const part of [...this.seats.keys()])
            if (!groups.has(part))
                this.seats.delete(part);
        for (const [part, g] of groups) {
            const key = g.ends.map(e => `${e.a.node}@${e.a.at.join(',')}`).join('|');
            let seat = this.seats.get(part);
            if (!seat || seat.key !== key) {
                const [Ts, Qs] = poseOf(g.socket), first = g.ends[0].a, inv = { x: -Qs.x, y: -Qs.y, z: -Qs.z, w: Qs.w };
                const t = part.rb.translation(), q = part.rb.rotation();
                seat = {
                    key, ends: g.ends, socket: g.socket, axis: unitVec(first.axis ?? [0, 0, 1]), slide: 0, slipping: false,
                    // The part's pose in the socket's body's frame (a socket axis is in that frame already).
                    at: rotate(inv, [t.x - Ts.x, t.y - Ts.y, t.z - Ts.z]), q: quatMul([inv.x, inv.y, inv.z, inv.w], [q.x, q.y, q.z, q.w]),
                    s0: g.ends.map(e => e.a.s ?? 0), retention: g.ends.reduce((r, e) => r + (e.a.retention ?? 0), 0),
                    depth: Math.min(...g.ends.map(e => (e.a.depth ?? 0) - (e.a.s ?? 0))),
                };
                this.seats.set(part, seat);
            }
            for (const e of g.ends)
                e.a.governed = true;
            // The pull on it out of its sockets: the hand's, a track's and its weight, along the axis out.
            const [, Qs] = poseOf(seat.socket), out = rotate(Qs, seat.axis).map(x => -x), mass = part.rb.mass();
            let pull = mass * (this.gravity[0] * out[0] + this.gravity[1] * out[1] + this.gravity[2] * out[2]);
            if (this.grab?.body === part)
                pull += this.grab.force[0] * out[0] + this.grab.force[1] * out[1] + this.grab.force[2] * out[2];
            for (const tr of this.tracks.values())
                if (tr.body === part)
                    pull += tr.force[0] * out[0] + tr.force[1] * out[1] + tr.force[2] * out[2];
            // Pulled (or pushed) harder than the sockets hold: it slides by the excess, at most at the speed a lead slips
            // (sim-rod.js pulledOut: quasi-static friction), out or in.
            seat.slipping = Math.abs(pull) > seat.retention;
            seat.rate = seat.slipping ? Math.sign(pull) * Math.min(1, (Math.abs(pull) / Math.max(seat.retention, 1e-9) - 1) * 0.1) * SLIP_SPEED : 0;
            // The board the sockets are in, when it is free to move, takes what the seat holds the part against: all of it
            // while the part stays (its weight, the hand's and a track's pull), the sockets' retention along the axis while
            // it slides. Equal and opposite, at the first socket's mouth.
            if (seat.socket && (seat.socket.spec.type ?? 'dynamic') === 'dynamic') {
                let F;
                if (seat.slipping) {
                    const f = Math.sign(pull) * seat.retention;
                    F = { x: out[0] * f, y: out[1] * f, z: out[2] * f };
                }
                else {
                    const v = this.gravity.map(g => g * mass);
                    for (const src of [this.grab?.body === part ? this.grab : null, ...[...this.tracks.values()].filter(tr => tr.body === part)])
                        if (src)
                            for (let d = 0; d < 3; d++)
                                v[d] += src.force[d];
                    F = { x: v[0], y: v[1], z: v[2] };
                }
                const mouth = seat.ends[0].a.mouth, c = seat.socket.rb.worldCom(), r = mouth ? [mouth[0] - c.x, mouth[1] - c.y, mouth[2] - c.z] : [0, 0, 0];
                const T = { x: r[1] * F.z - r[2] * F.y, y: r[2] * F.x - r[0] * F.z, z: r[0] * F.y - r[1] * F.x };
                seat.socket.rb.addForce(F, true);
                seat.socket.rb.addTorque(T, true);
                (this.pushed ??= []).push({ rb: seat.socket.rb, f: F, t: T });
            }
        }
    }
    /** After the rigid step: each seated part back on its seat, slid along its axis when it slips; its leads slide with it. */
    seatHold() {
        for (const [part, seat] of this.seats ?? []) {
            const [Ts, Qs, Vs] = poseOf(seat.socket), out = rotate(Qs, seat.axis).map(x => -x), base = rotate(Qs, seat.at);
            const origin = [Ts.x + base[0], Ts.y + base[1], Ts.z + base[2]];
            if (seat.slipping)
                // In no deeper than the shallowest socket allows; out until its leads are.
                seat.slide = Math.max(-seat.depth, seat.slide + seat.rate * this.dt);
            else {
                // A lead just seated (the `seat` command) is pressed in to its seat, the part with it, at the speed a lead slips.
                const press = Math.min(...seat.ends.map(({ a }, k) => a.seat !== undefined ? seat.s0[k] - seat.slide - a.seat : 0));
                if (press < 0)
                    seat.slide += Math.max(press, -SLIP_SPEED * this.dt);
            }
            const q = quatMul([Qs.x, Qs.y, Qs.z, Qs.w], seat.q), along = seat.rate;
            part.rb.setTranslation({ x: origin[0] + out[0] * seat.slide, y: origin[1] + out[1] * seat.slide, z: origin[2] + out[2] * seat.slide }, true);
            part.rb.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, true);
            part.rb.setLinvel({ x: Vs.x + out[0] * along, y: Vs.y + out[1] * along, z: Vs.z + out[2] * along }, true);
            part.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
            seat.ends.forEach(({ R, a }, k) => {
                a.s = Math.min(a.depth, seat.s0[k] - seat.slide);
                if (a.seat !== undefined && (a.s >= a.seat - 1e-9 || seat.slipping))
                    delete a.seat;
                if (a.s < 0) {
                    a.state = 'released';
                    R.held[a.node] = R.held[a.inner] = 0;
                }
            });
            // Out of every socket: free from the next step on, its hand's spring held back again (pullToward).
            if (seat.ends.every(({ a }) => a.state === 'released'))
                this.seats.delete(part);
        }
    }
    unpushBodies() {
        for (const { rb, f, t } of this.pushed) {
            rb.addForce({ x: -f.x, y: -f.y, z: -f.z }, false);
            rb.addTorque({ x: -t.x, y: -t.y, z: -t.z }, false);
        }
        this.pushed.length = 0;
    }
    applyForces() {
        const { scene } = this, forces = scene.forces ?? [], vars = this.vars;
        const anyForce = forces.length || this.grab || this.torqueMotors.length || this.pdMotors.length || this.tracks.size || this.assists.length;
        if (!anyForce && !this.hadForces)
            return;
        for (const b of this.dynamicList) {
            b.rb.resetForces(false);
            b.rb.resetTorques(false);
        }
        this.hadForces = !!anyForce;
        for (const f of forces) {
            if (f.kind === 'expr')
                continue;
            const targets = f.bodies ? f.bodies.map(id => this.bodies.get(id)) : this.dynamicList;
            for (const b of targets) {
                if (b.spec.type === 'fixed' || b.spec.type === 'kinematic')
                    continue;
                if (f.kind === 'drag') {
                    const v = b.rb.linvel();
                    b.rb.addForce({ x: -f.k * v.x, y: -f.k * v.y, z: -f.k * v.z }, true);
                }
                else if (f.kind === 'uniform')
                    b.rb.addForce({ x: f.force[0], y: f.force[1], z: f.force[2] }, true);
                else {
                    const p = b.rb.translation(), dx = f.at[0] - p.x, dy = f.at[1] - p.y, dz = f.at[2] - p.z, r = Math.max(Math.hypot(dx, dy, dz), 0.05), k = f.strength / (r * r * r);
                    b.rb.addForce({ x: dx * k, y: dy * k, z: dz * k }, true);
                }
            }
        }
        for (const f of this.exprForces)
            f.body.rb.addForce({ x: f.fx[0](vars), y: f.fx[1](vars), z: f.fx[2](vars) }, true);
        this.applyAssists();
        // A torque actuator: its effort about (along) the joint's axis, as body a holds it now, on b; the reaction on a.
        for (const m of this.torqueMotors) {
            const raw = m.fn(vars), cap = m.spec.max ?? Infinity, e = Number.isFinite(raw) ? Math.max(-cap, Math.min(cap, raw)) : 0;
            const w = rotate(m.a.rb.rotation(), m.axis), v = { x: w[0] * e, y: w[1] * e, z: w[2] * e }, back = { x: -v.x, y: -v.y, z: -v.z };
            m.effort = e;
            const add = (body, f) => { if (body.spec.type !== 'fixed' && body.spec.type !== 'kinematic')
                m.prismatic ? body.rb.addForce(f, true) : body.rb.addTorque(f, true); };
            add(m.b, v);
            add(m.a, back);
        }
        this.applyActuators();
        // The hand (a force drag) and every track pull the same way: one spring toward a target, each a force among
        // the others (gravity, contacts, motors), so a stronger pull or a wall wins and the weaker yields.
        const gr = this.grab;
        if (gr?.body)
            pullToward(gr, gr.target, null, this.dt, this.seats?.has(gr.body));
        for (const tr of this.tracks.values()) {
            if (tr.robot)
                continue;
            const at = trackAt(tr, this.t);
            pullToward(tr, at.to, at.q, this.dt, this.seats?.has(tr.body));
        }
    }
    /**
     * `track { id, body, path, local?, stiffness?, damping?, max_force?, max_speed?, turn_stiffness?, turn_damping?,
     * max_torque?, loop? }`: a target trajectory. The point `local` of `body` (body frame, metres) is pulled toward a
     * target that moves along `path`, waypoints `{ at, to, q? }` (`at` seconds after the command, increasing; `to` world
     * metres; `q` a world orientation, x y z w), from where the body is when the command takes effect, on a smooth path
     * through the waypoints (`trackAt`: it does not stop at one on its way); after the last it holds there (`loop`: it goes round from the first waypoint
     * again). The pull is the force drag's: stiffness × offset − damping × the point's velocity, at most `max_force`
     * (and with any `q`, the same about the axis that turns the body to it, at most `max_torque`), so it is one force
     * among the others: a collision stops it, a stronger drag overpowers it, and when it is let go it comes back. The
     * defaults are the force drag's, from the body's mass. A track of the same `id` replaces it; `untrack { id? }` ends
     * one, or every track. `hold_weight: true` also carries the body's weight (a motor holding its load), so the
     * spring does not sag.
     */
    trackCommand(cmd) {
        this.personMove(cmd.body, 'track', 'a target that moves along a path (a keyframed track)');
        if (typeof cmd.id !== 'string' || !cmd.id)
            throw Error('track needs an id');
        if (cmd.robot !== undefined || cmd.robotId !== undefined) {
            if (cmd.body !== undefined)
                throw Error(`track ${cmd.id} names a body and a robot: a track moves one`);
            this.admit(cmd);
            return this.robotTrack(cmd);
        }
        const body = this.bodies.get(cmd.body);
        if (!body)
            throw Error(`no body ${cmd.body}`);
        if (body.spec.type === 'fixed' || body.spec.type === 'kinematic')
            throw Error(`body ${cmd.body} is ${body.spec.type}: a track pulls a dynamic body`);
        const local = cmd.local ?? [0, 0, 0], path = cmd.path;
        if (checkPath(path, `track ${cmd.id}`) !== 'pose')
            throw Error(`track ${cmd.id}: a body's track is of pose targets { at, to, q? }; joint targets are a robot's (name it: robot)`);
        if (!local.every?.(Number.isFinite))
            throw Error('track needs a finite local');
        const rb = body.rb, mass = rb.mass(), w = Math.min(30, this.hz / 8);
        const stiffness = cmd.stiffness ?? mass * w * w, damping = cmd.damping ?? 2 * Math.sqrt(stiffness * mass) * 0.7;
        const max_force = cmd.max_force ?? mass * 9.81 * 20, max_speed = cmd.max_speed ?? 8;
        const inertia = meanInertia(rb), turn_stiffness = cmd.turn_stiffness ?? inertia * w * w, turn_damping = cmd.turn_damping ?? 2 * Math.sqrt(turn_stiffness * inertia) * 0.7;
        const max_torque = cmd.max_torque ?? max_force * 0.5;
        if (![stiffness, damping, max_force, max_speed, turn_stiffness, turn_damping, max_torque].every(x => Number.isFinite(x) && x >= 0))
            throw Error('track needs finite, non-negative stiffness, damping, max_force, max_speed and their turning twins');
        const p = rb.translation(), q = rb.rotation(), r = rotate(q, local);
        const from = { at: 0, to: [p.x + r[0], p.y + r[1], p.z + r[2]], q: [q.x, q.y, q.z, q.w] };
        this.tracks.set(cmd.id, { id: cmd.id, body, local, t0: this.t, points: [from, ...path.map(w => ({ at: w.at, to: [...w.to], ...(w.q ? { q: unit(w.q) } : {}) }))], turns: path.some(w => w.q),
            loop: !!cmd.loop, stiffness, damping, max_force, max_speed, turn_stiffness, turn_damping, max_torque, force: [0, 0, 0], point: null,
            // `hold_weight`: the track carries the body's weight too (a motor holding its load), within max_force.
            carry: cmd.hold_weight ? this.gravity.map(g => -g * mass) : null });
        return { stiffness, damping, max_force, max_speed, turn_stiffness, turn_damping, max_torque };
    }
    /**
     * `track { id, robot, path: [{ at, targets }], loop? }`: a robot's target trajectory. Its servos' targets move along
     * the planned motion's curve (trajectories.js smoothAt) from where they are when the command takes effect, through
     * each waypoint's joint targets (radians, `at` seconds after the command), and hold at the last. The servos follow
     * as they follow any target, at their torque and speed limits, against gravity and the load they carry, and what a
     * link meets stops it, so the arm reaches a target only as well as it can. Each target is held to its joint's range.
     * A later motion command to the robot (`ctrl`, `actuator`, `pose`, `ik`, `trajectory`, `stop`) ends its tracks;
     * `grip` does not. A pose target for the tool is refused: the arm's inverse kinematics comes first (`ik`).
     */
    robotTrack(cmd) {
        const r = this.robotOf(cmd);
        if (checkPath(cmd.path, `track ${cmd.id}`) !== 'joints')
            throw Error(`track ${cmd.id}: a robot's track is of joint targets { at, targets: { <joint>: radians } }; a pose for its tool goes through ik first`);
        for (const w of cmd.path)
            this.targetsOf(r, w.targets);
        const from = Object.fromEntries(r.model.joints.map(j => [j.name, r.state.target[j.index]]));
        const { joints, points } = jointCurve(cmd.path, from), index = joints.map(n => r.model.joints.find(j => j.name === n).index);
        r.queue = [];
        this.tracks.set(cmd.id, { id: cmd.id, robot: r, t0: this.t, points, index, loop: !!cmd.loop });
        return { joints: joints.filter(n => cmd.path.some(w => w.targets[n] !== undefined)) };
    }
    /** End every track of robot `r` (a later motion command to it replaces them). */
    endTracks(r) {
        for (const [id, tr] of this.tracks)
            if (tr.robot === r)
                this.tracks.delete(id);
    }
    /** Gravity in NED, as the aircraft's integrator reads it (the scene's is ENU). */
    get gravityNed() { const g = this.gravity; return [g[1], g[0], -g[2]]; }
    stepAircraft() {
        if (!this.aircraft.length)
            return;
        const g = this.gravityNed, air = this.air.at(this.t);
        for (const a of this.aircraft) {
            a.pilot?.step(this.dt, this.t);
            stepFlight(a.model, a.state, air, g, this.dt);
        }
    }
    /** The aircraft `id`, or a throw naming those the scene has. */
    aircraftOf(id) {
        const a = this.aircraft.find(x => x.id === id);
        if (!a)
            throw Error(`no aircraft ${id} in this scene (${this.aircraft.map(x => x.id).join(', ') || 'it has none'})`);
        return a;
    }
    /** An aircraft's values now, by AIRCRAFT_FIELDS name. */
    aircraftValues(id) {
        const a = this.aircraftOf(id), v = flightValues(a.model, a.state, this.air.at(this.t), this.gravityNed), L = this.layout.aircraft.find(x => x.id === id);
        return Object.fromEntries(this.layout.fields.slice(L.at, L.at + v.length).map((f, i) => [f.split('.').pop(), v[i]]));
    }
    /**
     * Between steps: an aircraft's inputs (`throttle`, `aileron`, `elevator`, `rudder`, `rotors`; sim-flight.js
     * flightInputs). → { step, took }: the step it takes effect at and what it took, held to the airframe's travel.
     */
    flightCommand({ aircraftId, ...inputs }) {
        this.history.push({ step: this.step_, flight: { aircraftId, ...inputs } });
        const a = this.aircraftOf(aircraftId);
        return { step: this.step_, took: flightInputs(a.model, a.state, inputs) };
    }
    /** Run `n` steps. Returns the frames recorded on the way (`record_hz`), concatenated, when `record` is set. */
    run(n, { record = false } = {}) {
        const out = [];
        for (let i = 0; i < n; i++) {
            this.step();
            if (record && this.step_ % this.recordEvery === 0)
                out.push(this.frame());
        }
        return out;
    }
    /**
     * A command between steps. `grab` holds `body` at its point `local` (body frame, metres) with a spring toward
     * `target` (world, metres): force = stiffness (N/m) x offset - damping (N s/m) x point velocity, at most
     * `max_force` N. The defaults scale with what is pulled (its mass m): stiffness m·ω² with ω = min(30, hz / 8) rad/s
     * (so a pull of a few millimetres overcomes a bench's friction), damping 0.7 of critical, max_force 20 weights.
     * `drag` moves the target; `release` lets go. A held body never exceeds `max_speed` (default 8 m/s).
     * A robot's link is grabbed by `robot` and `link` (the joint its link turns with) instead of `body`, `local` in that
     * joint's frame: the spring acts through the chain as joint torque (sim-robots.js pullTorques), so its servos, their
     * torque limits and its joint stops resist it; m is the mass of the robot's links. Its own commands are unchanged,
     * and on release its servos take it back to their targets.
     * Returns the { step, t } it took effect at. For a grab it also returns the `effective` values that filled in what
     * the command left out.
     */
    apply(cmd) {
        // On the history before it acts: a command refused part way may have acted (sim-save.js replays it as it was).
        this.history.push({ step: this.step_, cmd: structuredClone(cmd) });
        if (cmd.verb === 'grab' && cmd.particles !== undefined)
            return this.grabParticle(cmd);
        if (cmd.verb === 'drag' && this.grabbed) {
            if (!cmd.target?.every?.(Number.isFinite))
                throw Error('drag needs a finite target');
            this.grabbed.target = [...cmd.target];
            return { step: this.step_, t: this.t };
        }
        if (cmd.verb === 'release' && this.grabbed) {
            this.releaseParticle(cmd);
            return { step: this.step_, t: this.t };
        }
        if (cmd.verb === 'grab') {
            let body = null, robot = null, joint = -1, mass;
            if (cmd.robot !== undefined || cmd.link !== undefined) {
                if (cmd.body !== undefined)
                    throw Error('grab names a body, or a robot and its link, not both');
                robot = this.robotOf(cmd);
                joint = robot.model.joints.findIndex(j => j.name === cmd.link);
                if (joint < 0 || !robot.model.links.some(l => l.joint === joint))
                    throw Error(`robot ${robot.id} has no link that turns with ${cmd.link}`);
                mass = robot.model.links.reduce((m, l) => m + l.mass, 0);
            }
            else {
                body = this.bodies.get(cmd.body);
                if (!body)
                    throw Error(`no body ${cmd.body}`);
                if (body.spec.type === 'fixed' || body.spec.type === 'kinematic')
                    throw Error(`body ${cmd.body} is ${body.spec.type}: it cannot be dragged`);
                mass = body.rb.mass();
            }
            const w = Math.min(30, this.hz / 8), stiffness = cmd.stiffness ?? mass * w * w, damping = cmd.damping ?? 2 * Math.sqrt(stiffness * mass) * 0.7, max_force = cmd.max_force ?? mass * 9.81 * 20, max_speed = cmd.max_speed ?? 8;
            if (![stiffness, damping, max_force, max_speed].every(x => Number.isFinite(x) && x >= 0) || !cmd.target?.every?.(Number.isFinite) || !cmd.local?.every?.(Number.isFinite))
                throw Error('grab needs finite local, target, stiffness, damping, max_force and max_speed');
            this.grab = { body, robot, joint, local: cmd.local, target: [...cmd.target], stiffness, damping, max_force, max_speed, force: [0, 0, 0], point: null };
        }
        else if (cmd.verb === 'drag') {
            if (!this.grab)
                throw Error('nothing is grabbed');
            if (!cmd.target?.every?.(Number.isFinite))
                throw Error('drag needs a finite target');
            this.grab.target = [...cmd.target];
        }
        else if (cmd.verb === 'release')
            this.grab = null;
        else if (cmd.verb === 'track')
            return { step: this.step_, t: this.t, effective: this.trackCommand(cmd) };
        else if (cmd.verb === 'untrack') {
            if (cmd.id === undefined)
                this.tracks.clear();
            else if (!this.tracks.delete(cmd.id))
                throw Error(`no track ${cmd.id}`);
        }
        else if (cmd.verb === 'motor') {
            this.admitUnits({ [cmd.constraint]: cmd });
            this.motorCommand(cmd);
        }
        else if (cmd.verb === 'motors') {
            this.admitUnits({ ...Object.fromEntries((cmd.path ?? []).flatMap(p => Object.keys(p?.set ?? {}).map(k => [k, { target: p.set[k] }]))), ...(cmd.set ?? {}) });
            this.motorsCommand(cmd);
        }
        else if (cmd.verb === 'assist')
            this.assistCommand(cmd);
        else if (cmd.verb === 'pd')
            this.pdCommand(cmd);
        else if (cmd.verb === 'lowcmd' || cmd.verb === 'handcmd') {
            // Unitree SDK2's LowCmd (or a Dex3-1 HandCmd) for a G1 of bodies, checked by its definition's declared bounds.
            const m = this.g1Of(cmd.unit), r = cmd.verb === 'lowcmd' ? lowCmdSet(m, cmd.msg) : handCmdSet(m, cmd.side, cmd.msg);
            if (r.refusal)
                throw Error(`${cmd.verb} ${cmd.unit}: ${r.refusal}`);
            this.pdCommand({ set: r.set });
        }
        else if (cmd.verb === 'arm_sdk') {
            // The arm SDK's LowCmd: the waist's and arms' targets and their weight (slot 29's q, 0 to 1) over its walking
            // controller's. Checked now; its controller blends it in (the engine moves nothing by it).
            const m = this.g1Of(cmd.unit), r = lowCmdSet(m, cmd.msg, { only: UPPER_MOTORS }), w = cmd.msg?.motor_cmd?.[29]?.q;
            if (r.refusal)
                throw Error(`arm_sdk ${cmd.unit}: ${r.refusal}`);
            if (!(Number.isFinite(w) && w >= 0 && w <= 1))
                throw Error('arm_sdk: motor_cmd[29].q is its weight, from 0 to 1');
            this.armSdks.set(cmd.unit, { msg: structuredClone(cmd.msg), weight: w, step: this.step_ });
        }
        else if (cmd.verb === 'loco') {
            // What a G1's loco service is asked (a mode, a velocity, a route): its controller reads it (sensors()).
            const no = !this.people.some(p => p.id === cmd.unit) ? `loco names ${cmd.unit}, which is no robot of bodies of this scene` : locoProblem(cmd);
            if (no)
                throw Error(no);
            const { verb, ...loco } = cmd;
            this.locos.set(cmd.unit, { ...structuredClone(loco), t: this.t, step: this.step_ });
        }
        else if (cmd.verb === 'face')
            this.faceCommand(cmd);
        else if (cmd.verb === 'mind')
            this.mindCommand(cmd);
        else if (cmd.verb === 'physiology')
            this.physiologyCommand(cmd);
        else if (cmd.verb === 'goal') {
            // What a unit of bodies is to do next: its controller reads it (sensors()); the engine moves nothing by it.
            const no = this.units.has(cmd.unit) ? goalProblem(cmd) ?? this.steerPitchProblem(cmd) : `goal names ${cmd.unit}, which is no unit of bodies of this scene`;
            if (no)
                throw Error(no);
            const { verb, ...goal } = cmd;
            this.goals.set(cmd.unit, { ...structuredClone(goal), step: this.step_ });
        }
        else if (cmd.verb === 'ghost')
            this.ghostCommand(cmd);
        else if (cmd.verb === 'ground')
            return { step: this.step_, t: this.t, effective: this.groundCommand(cmd) };
        else if (cmd.verb === 'hold')
            return { step: this.step_, t: this.t, effective: this.holdCommand(cmd) };
        else if (cmd.verb === 'let_go')
            this.letGoCommand(cmd);
        else if (cmd.verb === 'status') {
            // What a unit's controller says of itself (its goal done, refused, waiting, its charge): read by others.
            if (!this.units.has(cmd.unit))
                throw Error(`status names ${cmd.unit}, which is no unit of bodies of this scene`);
            const { verb, ...st } = cmd;
            if (typeof st.state !== 'string')
                throw Error('status needs a state (a word)');
            this.statuses.set(cmd.unit, { ...structuredClone(st), step: this.step_ });
        }
        else if (cmd.verb === 'event') {
            // A principal's record of what it saw (a near miss, a deadlock resolved, a task done): it moves nothing, and
            // the run keeps it as the command it is.
            if (typeof cmd.kind !== 'string' || !cmd.kind)
                throw Error('event needs a kind');
        }
        else if (cmd.verb === 'act') {
            // A principal's decision for an actor of a society system, applied at the start of the next step.
            const sys = this.systems.find(y => y.spec.id === cmd.system);
            if (!sys || sys.spec.kind !== 'society')
                throw Error(`act names a society system; ${cmd.system} is not one`);
            sys.kernel.act(cmd);
        }
        else if (cmd.verb === 'ops_events') {
            // A surface's timeline: the plant's events from `from` (their place in its order), at most `most` of them.
            const sys = this.opsSystem(cmd.system), from = cmd.from ?? 0, most = cmd.most ?? 5000;
            return { step: this.step_, t: this.t, read: { events: sys.log.slice(from, from + most), total: sys.log.length } };
        }
        else if (OPS_VERBS.includes(cmd.verb)) {
            // A command to a running plant (docs/formats.md § factories): an e-stop, a move, a task done, an order, a signal,
            // an edit (ops_set: a person's edit in the view, an agent's what-if).
            const sys = this.opsSystem(cmd.system), read = sys.kernel.command(cmd), made = sys.kernel.events();
            sys.kernel.write(this.vars, sys.slots);
            sys.events.push(...made);
            sys.log.push(...made);
            sys.bridge?.write();
            if (cmd.verb === 'ops_state')
                return { step: this.step_, t: this.t, state: read };
        }
        else if (cmd.verb === 'seat')
            return { step: this.step_, t: this.t, effective: this.seatCommand(cmd) };
        else if (cmd.verb === 'move') {
            // A kinematic body put where a principal moves it (a part a person drags while editing): its origin at `to`
            // (world, m) now (or over the next step, `glide`), turned to `q` when given; what it carries (a part's leads) follows it in the next step. A
            // body that moves by its own motion is moved by that, not by a principal.
            const body = this.bodies.get(cmd.body);
            if (!body)
                throw Error(`no body ${cmd.body}`);
            if (body.spec.type !== 'kinematic')
                throw Error(`body ${cmd.body} is ${body.spec.type ?? 'dynamic'}: only a kinematic body is moved; a dynamic one is grabbed`);
            if (!cmd.to?.every?.(Number.isFinite) || cmd.to.length !== 3)
                throw Error('move needs a finite to [x, y, z]');
            if (body.spec.motion)
                throw Error(`body ${cmd.body} moves by its motion`);
            // `glide`: it travels there over the next step (a person or a vehicle walking its path): what stands on it
            // rides with it by its contacts, as it would not on a body put somewhere
            // (a kinematic body without a motion is velocity based, which a next position does not move: it is given the
            // speed that takes it there in the step; the movers of the factory tasks stood at their paths' starts)
            if (cmd.glide) {
                const p = body.rb.translation(), r = body.rb.rotation(), dt = this.dt;
                body.rb.setLinvel({ x: (cmd.to[0] - p.x) / dt, y: (cmd.to[1] - p.y) / dt, z: (cmd.to[2] - p.z) / dt }, true);
                if (cmd.q) {
                    // the turn from where it is to q, as a rate over the step (the shorter way)
                    const d = qmul({ x: cmd.q[0], y: cmd.q[1], z: cmd.q[2], w: cmd.q[3] }, { x: -r.x, y: -r.y, z: -r.z, w: r.w }), s_ = d.w < 0 ? -1 : 1;
                    const sn = Math.hypot(d.x, d.y, d.z), k = sn > 1e-12 ? 2 * Math.atan2(sn, s_ * d.w) / sn / dt * s_ : 0;
                    body.rb.setAngvel({ x: d.x * k, y: d.y * k, z: d.z * k }, true);
                }
            }
            else {
                body.rb.setTranslation({ x: cmd.to[0], y: cmd.to[1], z: cmd.to[2] }, true);
                if (cmd.q)
                    body.rb.setRotation({ x: cmd.q[0], y: cmd.q[1], z: cmd.q[2], w: cmd.q[3] }, true);
            }
        }
        else if (ROBOT_VERBS.includes(cmd.verb)) {
            this.admit(cmd);
            return this.robotCommand(cmd);
        }
        else
            throw Error(`unknown command ${cmd.verb}`);
        return { step: this.step_, t: this.t, ...(this.grab && cmd.verb === 'grab' ? { effective: { stiffness: this.grab.stiffness, damping: this.grab.damping, max_force: this.grab.max_force, max_speed: this.grab.max_speed } } : {}) };
    }
    /**
     * `ghost { unit, on }`: a person becomes a ghost (on) or is shown again (docs/fpv-walker.md § decisions 5). A ghost's
     * bodies touch only the fixed bodies (unitGroups), and what it holds by a joining hold goes with it; the other
     * people's and the vehicles' controllers read its `ghost` channel and do not see it. Shown again inside something,
     * it is pushed out of it by the solver, as any two bodies that overlap are.
     */
    ghostCommand(cmd) {
        if (!this.people.some(p => p.id === cmd.unit) || !this.unitGroupOf.has(cmd.unit))
            throw Error(`ghost names ${cmd.unit}, which is no person (no robot of bodies) of this scene`);
        if (typeof cmd.on !== 'boolean')
            throw Error('ghost needs on: true (it touches only fixed bodies, and no one sees it) or false (shown)');
        cmd.on ? this.ghosts.add(cmd.unit) : this.ghosts.delete(cmd.unit);
        const groups = unitGroups(this.unitGroupOf.get(cmd.unit), cmd.on), mine = this.bodyList.filter(e => e.spec.unit === cmd.unit && e.spec.nodes);
        for (const e of mine) {
            for (let i = 0; i < e.rb.numColliders(); i++)
                e.rb.raw.collider(i).setCollisionGroups(groups);
            e.rb.wakeUp();
        }
        // A body it holds joined to its hand has its hand's groups (holdCommand): it goes through what its holder does.
        // A vehicle it rides keeps its own: it is not hidden with its rider.
        const hands = new Set(mine.map(e => e.id));
        for (const h of this.holds?.values() ?? [])
            if (hands.has(h.by) && !h.ride)
                for (const handle of h.joined ?? [])
                    this.world.getCollider(handle)?.setCollisionGroups(groups);
    }
    /** A steer's pitch out of its unit's neck's range (its `neck_nod` turn), or null. */
    steerPitchProblem(cmd) {
        if (cmd.do !== 'steer' || cmd.pitch === undefined)
            return null;
        const id = bodyIdOf(cmd.unit, 'neck_nod'), turn = (this.scene.constraints ?? []).flatMap(c => [c, ...(c.dofs ?? [])]).find(c => c.id === id);
        if (!turn)
            return `steer pitch nods a head: ${cmd.unit} has no neck_nod turn`;
        const [lo, hi] = turn.limits ?? [-Math.PI, Math.PI];
        return cmd.pitch >= lo && cmd.pitch <= hi ? null : `steer pitch is the head's nod (radians, positive down), within its neck's range ${lo} to ${hi}`;
    }
    /**
     * A force drag of a deformable: `grab { particles, index, target, stiffness?, max_force? }` pulls particle `index`
     * of a cloth or rod set toward `target` (world, metres) by a spring (N/m), at most `max_force` N, solved with the
     * set's own constraints each sub-step, so the rest of the set accommodates. Defaults: the stiffness that moves the
     * set's own mass m at ω = min(30, hz / 8) rad/s, at least 50 N/m; the force at most 20 of the set's weights, at
     * least 2 N. `drag` moves the target; `release` lets go, and `release { pin: true }` holds the particle where it
     * is (a pin until the world is built again; the editor writes it to the document).
     */
    grabParticle(cmd) {
        const p = this.particles.find(x => x.spec.id === cmd.particles);
        if (!p || !(p.set.cloth || p.set.rod))
            throw Error(`grab names a cloth or rod set; ${cmd.particles} is not one`);
        const set = p.set, mass = set.cloth ? set.cloth.mass.reduce((a, b) => a + b, 0) : set.rod.mass.reduce((a, b) => a + b, 0);
        if (!(Number.isInteger(cmd.index) && cmd.index >= 0 && cmd.index < set.count))
            throw Error(`grab: ${cmd.particles} has no particle ${cmd.index}`);
        if (!cmd.target?.every?.(Number.isFinite))
            throw Error('grab needs a finite target');
        // A node a hold keeps still (a soldered, pinned or socketed end, a pin) does not follow a spring: say so, not nothing.
        if (!set.w[cmd.index] || set.rod?.held[cmd.index])
            throw Error(`grab: node ${cmd.index} of ${cmd.particles} is held and does not move`);
        const w = Math.min(30, this.hz / 8), stiffness = cmd.stiffness ?? Math.max(50, mass * w * w), max_force = cmd.max_force ?? Math.max(2, 20 * mass * 9.81);
        if (!(stiffness > 0 && max_force > 0))
            throw Error('grab needs a stiffness and a max_force above 0');
        set.grab = { index: cmd.index, target: [...cmd.target], stiffness, max_force, lam: [0, 0, 0], applied: [0, 0, 0], force: [0, 0, 0] };
        this.grabbed = set.grab;
        this.grabbedSet = set;
        return { step: this.step_, t: this.t, effective: { stiffness, max_force } };
    }
    /**
     * `seat { particles, node, socket }` or `seat { particles, node, body?, at, axis, depth, retention }`: a rod's free end
     * pushed into a socket (world/sim-rod.js seatRod): one of the set's `sockets` by its id (what the surfaces send), or a
     * socket stated whole, its mouth `at` and its `axis` (into it) in the world now (m), on `body` (a scene body: the socket
     * moves with it), `depth` (m) and `retention` (N). Refused, by how much, unless the tip is at the mouth and points in;
     * a socket that holds another end is refused. A grab of that end lets go.
     */
    seatCommand(cmd) {
        const i = this.particles.findIndex(x => x.spec.id === cmd.particles), set = this.particles[i]?.set;
        if (!set?.rod)
            throw Error(`seat names a rod set; ${cmd.particles} is not one`);
        let at = cmd.at, axis = cmd.axis, posed = [];
        // A socket of the set by its id: its own place (in its body's frame), depth and retention.
        if (cmd.socket !== undefined) {
            const k = this.socketGrids?.[i]?.byId.get(cmd.socket);
            if (!k)
                throw Error(`seat: ${cmd.particles} has no socket ${cmd.socket}`);
            if (set.rod.attach.some(a => a.socket === cmd.socket && a.state === 'inserted'))
                throw Error(`seat: socket ${cmd.socket} holds another end`);
            const entry = k.body !== undefined ? this.bodies.get(k.body) : null, t = entry?.rb.translation(), q = entry?.rb.rotation();
            if (entry && !this.anchors[i].some(b => b.id === k.body))
                this.anchors[i].push(this.colliders[i].find(b => b.id === k.body) ?? { id: k.body, entry, shape: entry.spec.shape, p: [0, 0, 0], q: [0, 0, 0, 1] });
            seatRod(set, { node: cmd.node, socket: k.id, at: k.at, axis: k.axis, depth: k.depth, retention: k.retention, ...(entry ? { body: k.body } : {}) }, entry ? [{ id: k.body, p: [t.x, t.y, t.z], q: [q.x, q.y, q.z, q.w] }] : []);
            if (this.grabbedSet === set && !set.grab)
                this.grabbed = this.grabbedSet = null;
            return { socket: k.id, depth: k.depth, retention: k.retention, seat: SEAT_DEPTH * k.depth };
        }
        if (cmd.body !== undefined) {
            const entry = this.bodies.get(cmd.body);
            if (!entry)
                throw Error(`seat: no body ${cmd.body}`);
            const t = entry.rb.translation(), q = entry.rb.rotation(), inv = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
            if (!at?.every?.(Number.isFinite) || !axis?.every?.(Number.isFinite))
                throw Error('seat needs a finite at and axis');
            at = rotate(inv, [at[0] - t.x, at[1] - t.y, at[2] - t.z]);
            axis = rotate(inv, axis);
            posed = [{ id: cmd.body, p: [t.x, t.y, t.z], q: [q.x, q.y, q.z, q.w] }];
            if (!this.anchors[i].some(b => b.id === cmd.body))
                this.anchors[i].push(this.colliders[i].find(b => b.id === cmd.body) ?? { id: cmd.body, entry, shape: entry.spec.shape, p: [0, 0, 0], q: [0, 0, 0, 1] });
        }
        seatRod(set, { node: cmd.node, at, axis, depth: cmd.depth, retention: cmd.retention, ...(cmd.body !== undefined ? { body: cmd.body } : {}) }, posed);
        if (this.grabbedSet === set && !set.grab)
            this.grabbed = this.grabbedSet = null;
        return { depth: cmd.depth, retention: cmd.retention, seat: SEAT_DEPTH * cmd.depth };
    }
    releaseParticle(cmd) {
        const set = this.grabbedSet, i = set.grab.index;
        if (cmd.pin) {
            set.w[i] = 0;
            set.v[3 * i] = set.v[3 * i + 1] = set.v[3 * i + 2] = 0;
            if (set.rod)
                set.rod.held[i] = 1;
        }
        set.grab = null;
        this.grabbed = null;
        this.grabbedSet = null;
    }
    /**
     * `motor { constraint, target? | velocity?, stiffness?, damping? }`: a new goal for the force-based motor a revolute
     * or prismatic constraint declares (a position servo to `target`, or a velocity), with its declared stiffness and
     * damping unless the command gives them. A constraint with no such motor, or a mate that has not engaged, refuses it.
     */
    /**
     * The legs a balance aid's body stands on: each joint from it to a body of its own unit whose chain ends in a foot
     * (a body with no joint below it), the thigh with every collider of its leg below the hip. A body with no legs has
     * nothing to push against: balanced by its joints, it is refused.
     */
    balanceLegs(root) {
        const cons = this.scene.constraints ?? [], unit = root.spec.unit;
        const below = id => cons.filter(c => c.a === id && this.bodies.get(c.b)?.spec.unit === unit).map(c => c.b);
        const edge = (a, b) => cons.find(c => c.a === a && c.b === b);
        const dofOn = (c, axisIdx) => (c?.dofs ?? []).find(d => Math.abs(d.axis[axisIdx]) > 0.5)?.id ?? null;
        const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const legs = [];
        for (const top of below(root.id)) {
            const chain = [top];
            for (let next = below(top); next.length === 1; next = below(next[0]))
                chain.push(next[0]);
            // A leg is a single chain to a foot (an arm or the spine branches at the chest; a hip's thigh does not).
            if (chain.length >= 3 && !below(chain.at(-1)).length) {
                const thigh = this.bodies.get(top), shin = this.bodies.get(chain.at(-2)), foot = this.bodies.get(chain.at(-1));
                const hipC = edge(root.id, thigh.id), kneeC = edge(thigh.id, shin.id), ankC = edge(shin.id, foot.id);
                const side = thigh.spec.id.endsWith('-l') ? 'l' : thigh.spec.id.endsWith('-r') ? 'r' : ((hipC?.anchor_a?.[1] ?? 0) >= 0 ? 'l' : 'r');
                const l1 = hipC && kneeC ? dist3(kneeC.anchor_a, hipC.anchor_b) : 0.45;
                const l2 = kneeC && ankC ? dist3(ankC.anchor_a, kneeC.anchor_b) : 0.45;
                const footCols = Array.from({ length: foot.rb.numColliders() }, (_, i) => foot.rb.raw.collider(i));
                const legBodyCols = [thigh, shin].flatMap(b => Array.from({ length: b.rb.numColliders() }, (_, i) => b.rb.raw.collider(i)));
                legs.push({
                    side, k: side === 'l' ? 1 : -1, thigh, shin, foot, l1, l2,
                    hipA: hipC?.anchor_a ? [...hipC.anchor_a] : [0, side === 'l' ? 0.11 : -0.11, -0.05],
                    hipY: hipC?.anchor_a?.[1] ?? (side === 'l' ? 0.11 : -0.11),
                    ankB: ankC?.anchor_b ? [...ankC.anchor_b] : [-0.05, 0, 0.04],
                    hipId: hipC?.id ?? `${unit}-hip-${side}`, abdId: dofOn(hipC, 0) ?? `${unit}-hip-${side}-abduct`, twistId: dofOn(hipC, 2) ?? `${unit}-hip-${side}-twist`,
                    kneeId: kneeC?.id ?? `${unit}-knee-${side}`, ankId: ankC?.id ?? `${unit}-ankle-${side}`, ankRollId: dofOn(ankC, 0) ?? `${unit}-ankle-${side}-roll`,
                    shoulderId: `${unit}-shoulder-${side}`, elbowId: `${unit}-elbow-${side}`,
                    footColliders: footCols, legBodyColliders: legBodyCols,
                    colliders: chain.flatMap(id => { const rb = this.bodies.get(id).rb; return Array.from({ length: rb.numColliders() }, (_, i) => rb.raw.collider(i)); })
                });
            }
        }
        if (!legs.length)
            throw Error(`body ${root.id}: its balance aid is a torque at its hips, and it has no legs (a chain of 3 bodies or more to a foot)`);
        legs.unit = this.bodyList.filter(e => e.spec.unit === unit);
        legs.unitMass = legs.unit.reduce((s, e) => s + e.rb.mass(), 0);
        legs.l1 = legs[0].l1;
        legs.l2 = legs[0].l2;
        legs.legLen = legs.l1 + legs.l2;
        legs.hipHalfY = Math.max(0.05, Math.abs(legs[0].hipY));
        legs.hipOrigin = [legs[0].hipA[0], 0, legs[0].hipA[2]];
        legs.spineLowerId = `${unit}-spine-lower`;
        return legs;
    }
    /**
     * How hard a person's seat bears it now (N s of contact impulse this step): what is not its own and bears its
     * balance aid's body (a pelvis) or the top of a leg (a thigh) from below (a contact within 45° of upright).
     */
    seatLoad(a) {
        const unit = a.body.spec.unit, k = this.k;
        let load = 0;
        for (const rb of [a.body.rb, ...a.legs.map(leg => leg.thigh.rb)])
            for (let i = 0; i < rb.numColliders(); i++)
                this.world.contactPairsWith(rb.raw.collider(i), other => {
                    if (this.bodyByHandle.get(other.parent()?.handle)?.spec.unit === unit)
                        return;
                    this.world.contactPair(rb.raw.collider(i), other, m => {
                        if (Math.abs(m.normal().z) < Math.SQRT1_2)
                            return;
                        for (let j = 0; j < m.numContacts(); j++)
                            load += Math.max(0, m.contactImpulse(j)) / k;
                    });
                });
        return load;
    }
    /** How hard each leg presses on what it stands on now (N s of contact impulse this step, from bodies of other units). */
    legLoads(a, feetOnly = false) {
        const unit = a.body.spec.unit, k = this.k;
        return a.legs.map(leg => {
            let load = 0;
            for (const c of (feetOnly ? leg.footColliders : leg.colliders))
                this.world.contactPairsWith(c, other => {
                    if (this.bodyByHandle.get(other.parent()?.handle)?.spec.unit === unit)
                        return;
                    this.world.contactPair(c, other, m => { for (let i = 0; i < m.numContacts(); i++) load += Math.max(0, m.contactImpulse(i)) / k; });
                });
            return load;
        });
    }
    /** Whether either shin or thigh is touching an obstacle from another unit (e.g., a crate or wall at leg height). */
    legObstacle(a) {
        const unit = a.body.spec.unit;
        for (const leg of a.legs)
            for (const c of leg.legBodyColliders) {
                let hit = false;
                this.world.contactPairsWith(c, other => {
                    if (hit || this.bodyByHandle.get(other.parent()?.handle)?.spec.unit === unit)
                        return;
                    this.world.contactPair(c, other, m => { if (m.numContacts() > 0) hit = true; });
                });
                if (hit)
                    return true;
            }
        return false;
    }
    /** Whether `unit` currently rides a vehicle (held by a seat/platform with `ride: true`). */
    isRiding(unit) {
        if (!unit || !this.holds.size)
            return false;
        for (const h of this.holds.values())
            if (h.ride && this.bodies.get(h.body)?.spec.unit === unit)
                return true;
        return false;
    }
    /** Whether a person's pelvis or torso is leaning against a backrest (horizontal contact from another unit). */
    hasBackrest(a) {
        const unit = a.body.spec.unit;
        for (const rb of [a.body.rb]) {
            for (let i = 0; i < rb.numColliders(); i++) {
                const c = rb.raw.collider(i);
                let hit = false;
                this.world.contactPairsWith(c, other => {
                    if (hit || this.bodyByHandle.get(other.parent()?.handle)?.spec.unit === unit)
                        return;
                    this.world.contactPair(c, other, m => {
                        if (m.numContacts() > 0 && Math.abs(m.normal().z) < Math.SQRT1_2)
                            hit = true;
                    });
                });
                if (hit)
                    return true;
            }
        }
        return false;
    }
    /** Whether a person's pelvis is resting on a seat or other external body (distinguishes seated from squatting/kneeling). */
    pelvisSupported(a) {
        const unit = a.body.spec.unit, rb = a.body.rb;
        for (let i = 0; i < rb.numColliders(); i++) {
            const c = rb.raw.collider(i);
            let hit = false;
            this.world.contactPairsWith(c, other => {
                if (hit || this.bodyByHandle.get(other.parent()?.handle)?.spec.unit === unit)
                    return;
                this.world.contactPair(c, other, m => { if (m.numContacts() > 0) hit = true; });
            });
            if (hit)
                return true;
        }
        return false;
    }
    /** Whether `unit` is actively climbing a fixed/heavy structure/vehicle via a passive hand ball-hold. */
    isClimbing(unit, unitMass) {
        if (!unit || !this.holds.size)
            return false;
        for (const h of this.holds.values()) {
            if (h.kind !== 'ball')
                continue;
            const by = this.bodies.get(h.by), tgt = this.bodies.get(h.body);
            if (by?.spec.unit === unit && tgt && tgt.spec.unit !== unit && (tgt.spec.type === 'fixed' || tgt.rb.mass() > unitMass))
                return true;
        }
        return false;
    }
    /**
     * Pure internal joint-torque balance for every person (`assist`, docs/formats.md § a person in the scene):
     * zero external torque is ever applied to a person's pelvis.
     * - Upright & heading torques act strictly internally between pelvis and thigh(s) (`+t` on pelvis, `-t * share` on
     *   stance thigh(s)), so free-space angular momentum is always conserved (`spin === 0`).
     * - Standing on two feet: ankles hold extrapolated CoM over grounded soles (`shin ↔ foot`).
     * - Walking / turning / stepping: stance hips stabilize torso pitch & roll internally against stance thigh(s),
     *   grounded ankles track desired velocity within sole bearing limits, and `applyWalkBalance()` drives 240 Hz 3D
     *   Capture-Point Leg-IK in world vertical space.
     */
    applyAssists() {
        const gMag = Math.hypot(...this.gravity) || 9.81;
        const N = this.world.numSolverIterations, toNewtons = N / (N + 1) / this.dt;
        for (const a of this.assists) {
            const unit = a.body.spec.unit;
            const jointsMode = this.scene.balance === 'joints';
            if (!jointsMode) {
                if (this.isRiding(unit) || this.isClimbing(unit, a.legs?.unitMass ?? 80)) {
                    a.torque = [0, 0, 0];
                    a.walkFb = null;
                    continue;
                }
                const rb = a.body.rb, q = rb.rotation(), w = rb.angvel(), up = rotate(q, [0, 0, 1]), t = [0, 0, 0];
                const fw = rotate(q, [1, 0, 0]);
                if (a.spec.upright) {
                    const ax = [up[1], -up[0], 0], s = Math.hypot(ax[0], ax[1]), ang = Math.atan2(s, Math.max(-1, Math.min(1, up[2]))), k = a.spec.upright;
                    for (const i of [0, 1])
                        t[i] = (s > 1e-9 ? k.stiffness * ang * ax[i] / s : 0) - k.damping * [w.x, w.y][i];
                    const m = Math.hypot(t[0], t[1]);
                    if (m > k.max_nm)
                        for (const i of [0, 1])
                            t[i] *= k.max_nm / m;
                }
                if (a.spec.heading && a.heading !== null) {
                    const yaw = Math.atan2(fw[1], fw[0]), k = a.spec.heading;
                    const e = Math.atan2(Math.sin(a.heading - yaw), Math.cos(a.heading - yaw));
                    t[2] = Math.max(-k.max_nm, Math.min(k.max_nm, k.stiffness * e - k.damping * w.z));
                }
                a.torque = t;
                rb.addTorque({ x: t[0], y: t[1], z: t[2] }, true);
                a.walkFb = null;
                continue;
            }
            if (this.isRiding(unit)) {
                a.torque = [0, 0, 0];
                a.walkFb = null;
                continue;
            }
            a.legs ??= this.balanceLegs(a.body);
            const rb = a.body.rb, q = rb.rotation(), w = rb.angvel(), up = rotate(q, [0, 0, 1]), t = [0, 0, 0];
            const fw = rotate(q, [1, 0, 0]), fl = Math.hypot(fw[0], fw[1]) || 1, F = [fw[0] / fl, fw[1] / fl], L = [-F[1], F[0]];
            const walking = (a.gait ?? 0) >= 0.05 || Math.hypot(a.vx ?? 0, a.vy ?? 0) >= 0.02;
            const unitMass = a.legs.unitMass, legLen = a.legs.legLen;
            const kScale = (unitMass / 75) * (legLen / 0.90);
            const footLoads = this.legLoads(a, true), footTotal = footLoads.reduce((s, x) => s + x, 0);
            if (!walking && this.isClimbing(unit, unitMass)) {
                a.torque = [0, 0, 0];
                a.walkFb = null;
                continue;
            }
            const legLoads = footTotal > 0 ? footLoads : this.legLoads(a, false);
            const total = legLoads.reduce((s, x) => s + x, 0);
            const shares = legLoads.map(x => (total > 0 ? x / total : 1 / a.legs.length));
            const stance = legLoads.filter(x => x > 0).length === 1 ? legLoads.findIndex(x => x > 0) : -1;
            const footWeightShare = (footTotal * toNewtons) / (unitMass * gMag);
            const lowFootZ = Math.min(...a.legs.map(leg => leg.foot.rb.worldCom().z));
            const pelvH = rb.translation().z - lowFootZ;
            const seatedLike = !walking && pelvH < 0.68 * legLen && this.pelvisSupported(a);
            a.seated = !walking && this.seatLoad(a) > 0;
            const groundedStanding = !walking && !seatedLike && !a.seated && pelvH >= 0.68 * legLen && stance < 0 && footTotal > 0;
            if (a.spec.upright) {
                const cr = a.walk.crouchNow ?? 0;
                const vPelv = rb.linvel();
                const vFwdNow = vPelv.x * F[0] + vPelv.y * F[1];
                const vErr = Math.max(-0.25, Math.min(0.25, (a.vx ?? 0) - vFwdNow));
                const lean = walking ? (a.walk.obsT > 0 ? -0.06 : Math.max(-0.05, Math.min(0.14, 0.05 * (a.vx ?? 0) + 0.04 * vErr + 0.08 * cr))) : 0;
                const wantUp = lean ? [Math.sin(lean) * F[0], Math.sin(lean) * F[1], Math.cos(lean)] : [0, 0, 1];
                const ax = [up[1] * wantUp[2] - up[2] * wantUp[1], up[2] * wantUp[0] - up[0] * wantUp[2], up[0] * wantUp[1] - up[1] * wantUp[0]];
                const s = Math.hypot(ax[0], ax[1], ax[2]), d = Math.max(-1, Math.min(1, up[0] * wantUp[0] + up[1] * wantUp[1] + up[2] * wantUp[2]));
                const ang = Math.atan2(s, d), k = a.spec.upright;
                // Seated: gentle internal hip upright torque keeps torso balanced on small stools during seated turns.
                const kp = seatedLike ? Math.min(k.stiffness, 500 * kScale) : Math.min(k.stiffness, 2600 * kScale);
                const kd = seatedLike ? Math.min(k.damping, 80 * kScale) : Math.min(k.damping, 260 * kScale);
                const cap = seatedLike ? Math.min(k.max_nm, 100 * kScale) : Math.min(k.max_nm, 420 * kScale);
                for (const i of [0, 1])
                    t[i] = (s > 1e-9 ? kp * ang * ax[i] / s : 0) - kd * [w.x, w.y][i];
                const m = Math.hypot(t[0], t[1]);
                if (m > cap)
                    for (const i of [0, 1])
                        t[i] *= cap / m;
            }
            if (a.spec.heading && a.heading !== null) {
                const yaw = Math.atan2(fw[1], fw[0]), k = a.spec.heading;
                const e = Math.atan2(Math.sin(a.heading - yaw), Math.cos(a.heading - yaw));
                t[2] = Math.max(-k.max_nm, Math.min(k.max_nm, k.stiffness * e - k.damping * w.z));
            }
            const chairSeated = a.seated && this.hasBackrest(a);
            // Seated against a backrest (a chair whose back holds its pelvis from behind): its hips hold its trunk level
            // from side to side on its thighs (roll only), and how far it leans back is its hips' and the backrest's.
            // On a backless stool (`!hasBackrest`), keep seatedLike's gentle internal hip pitch+roll upright torque so it
            // balances upright on the stool instead of tipping backward off it.
            if (stance < 0 && chairSeated) {
                const roll = t[0] * F[0] + t[1] * F[1];
                t[0] = roll * F[0];
                t[1] = roll * F[1];
            }
            // Standing still on both feet: ankles hold CoM over soles (hips only turn heading).
            else if (groundedStanding)
                t[0] = t[1] = 0;
            // Seated with feet lifted off the floor: zero yaw push so legs swing freely to realign with the pelvis
            // without kicking the lifted legs backward (beat 2 of a seated turn).
            if (seatedLike && footTotal === 0)
                t[2] = 0;
            // Cap yaw turn torque to sole friction grip when grounded so feet never spin out on the floor.
            const grip = (walking ? 0.16 : seatedLike ? 0.11 : stance >= 0 ? 0.10 : BALANCE.twist) * unitMass * gMag;
            if (total > 0)
                t[2] = Math.max(-grip, Math.min(grip, t[2]));
            a.torque = t;
            // Strictly internal hip torque: +t on pelvis, -t * share on thigh(s) (net external torque === 0 always).
            rb.addTorque({ x: t[0], y: t[1], z: t[2] }, true);
            a.legs.forEach((leg, i) => {
                const share = (t[0] || t[1]) && stance >= 0 ? (i === stance ? 1 : 0) : shares[i];
                if (share > 0)
                    leg.thigh.rb.addTorque({ x: -t[0] * share, y: -t[1] * share, z: -t[2] * share }, true);
            });
            if (a.spec.upright && !a.seated && (walking || (footTotal > 0 && footWeightShare >= 0.35)))
                this.balanceAnkles(a, shares, footLoads, F, L, up, walking, gMag, toNewtons);
            else
                a.walkFb = null;
        }
    }
    /**
     * Pure internal ankle ZMP balance (`shin ↔ foot`) + live state capture for 240 Hz Capture-Point Leg-IK stepping.
     */
    balanceAnkles(a, shares, footLoads, F, L, up, walking, g, toNewtons) {
        let m = 0;
        const c = [0, 0, 0], v = [0, 0, 0], s = [0, 0];
        const unit = a.body.spec.unit;
        for (const e of a.legs.unit) {
            const mi = e.rb.mass(), p = e.rb.worldCom(), u = e.rb.linvel();
            m += mi;
            c[0] += mi * p.x; c[1] += mi * p.y; c[2] += mi * p.z;
            v[0] += mi * u.x; v[1] += mi * u.y;
        }
        // Include any carried free load (tote, parcel, tool) in the combined CoM so ankle ZMP and capture-point
        // stepping naturally counterbalance loads held in front of the torso.
        if (this.holds.size) {
            const seen = new Set();
            for (const h of this.holds.values()) {
                if (seen.has(h.body))
                    continue;
                const by = this.bodies.get(h.by), tgt = this.bodies.get(h.body);
                if (by?.spec.unit === unit && tgt && tgt.spec.unit !== unit && tgt.spec.type !== 'fixed' && tgt.spec.type !== 'kinematic' && tgt.rb.mass() < a.legs.unitMass) {
                    seen.add(h.body);
                    const mi = tgt.rb.mass(), p = tgt.rb.worldCom(), u = tgt.rb.linvel();
                    m += mi;
                    c[0] += mi * p.x; c[1] += mi * p.y; c[2] += mi * p.z;
                    v[0] += mi * u.x; v[1] += mi * u.y;
                }
            }
        }
        for (const j of [0, 1, 2])
            c[j] /= m;
        v[0] /= m;
        v[1] /= m;
        let low = Infinity;
        const footTotal = footLoads.reduce((acc, x) => acc + x, 0);
        const footShares = footLoads.map(x => (footTotal > 0 ? x / footTotal : 0));
        const down = a.legs.filter((leg, i) => footShares[i] > 0);
        for (const leg of (down.length ? down : a.legs)) {
            const p = leg.foot.rb.worldCom();
            s[0] += p.x / (down.length || a.legs.length);
            s[1] += p.y / (down.length || a.legs.length);
            low = Math.min(low, p.z);
        }
        const T = Math.sqrt(Math.max(0.3, c[2] - low) / g);
        const vAhead = v[0] * F[0] + v[1] * F[1], vAcross = v[0] * L[0] + v[1] * L[1];
        if (!walking) {
            // Standing: exact capture-point hold over grounded feet's natural standing CoP (2.5 cm behind foot CoM,
            // midway between ankle and ball of foot, so quiet standing stays upright and level without leaning forward).
            const copX = s[0] - 0.025 * F[0], copY = s[1] - 0.025 * F[1];
            const d = [c[0] - copX + T * v[0], c[1] - copY + T * v[1]];
            const ahead = d[0] * F[0] + d[1] * F[1], across = d[0] * L[0] + d[1] * L[1];
            const ka = BALANCE.ankle * m * g, kc = BALANCE.across * m * g, cap = BALANCE.reach * m * g;
            const e = [ka * ahead * F[0] + kc * across * L[0], ka * ahead * F[1] + kc * across * L[1]];
            let tau = [e[1], -e[0]];
            const n = Math.hypot(tau[0], tau[1]);
            if (n > cap)
                tau = [tau[0] * cap / n, tau[1] * cap / n];
            a.ankle = tau;
            a.legs.forEach((leg, i) => {
                if (footShares[i] > 0) {
                    leg.shin.rb.addTorque({ x: tau[0] * footShares[i], y: tau[1] * footShares[i], z: 0 }, true);
                    leg.foot.rb.addTorque({ x: -tau[0] * footShares[i], y: -tau[1] * footShares[i], z: 0 }, true);
                }
            });
            a.walkFb = null;
            return;
        }
        // Walking: sole-polygon-bounded velocity-tracking ankle ZMP (strictly internal shin ↔ foot).
        const vx = a.walk.obsT > 0 ? -0.15 : (a.vx ?? 0), vy = a.vy ?? 0;
        const evAhead = vAhead - vx, evAcross = vAcross - vy;
        const fAhead = Math.max(-0.04 * m * g, Math.min(0.06 * m * g, 0.65 * m * g * T * evAhead));
        const fAcross = Math.max(-0.022 * m * g, Math.min(0.022 * m * g, 0.50 * m * g * T * evAcross));
        const ex = fAhead * F[0] + fAcross * L[0], ey = fAhead * F[1] + fAcross * L[1];
        const tau = [ey, -ex];
        a.ankle = tau;
        if (footTotal > 0)
            a.legs.forEach((leg, i) => {
                if (footShares[i] > 0) {
                    leg.shin.rb.addTorque({ x: tau[0] * footShares[i], y: tau[1] * footShares[i], z: 0 }, true);
                    leg.foot.rb.addTorque({ x: -tau[0] * footShares[i], y: -tau[1] * footShares[i], z: 0 }, true);
                }
            });
        const yaw = Math.atan2(F[1], F[0]);
        const yawErr = a.heading !== null ? Math.atan2(Math.sin(a.heading - yaw), Math.cos(a.heading - yaw)) : 0;
        a.walkFb = { m, g, T, c, v, F, L, up, footLoads, shares, toNewtons, vAhead, vAcross, vx, vy, yawErr, crouch: a.crouch ?? 0, freeArms: a.freeArms !== false, walking: true };
    }
    /**
     * 240 Hz 3D Capture-Point Leg-IK locomotion controller running strictly on internal joint servos.
     * Runs immediately after `stepMotorPaths()`. Active only while walking/stepping/turning; when walking ends,
     * cleanly restores full servo gains so standing, sitting, squatting, kneeling and reaching keep full control.
     */
    applyWalkBalance() {
        if (this.scene.balance !== 'joints')
            return;
        const clamp = (x, lim) => lim ? Math.max(lim[0], Math.min(lim[1], x)) : x;
        const setMot = (id, target, stiffScale = 1) => {
            const mo = this.motorOf(id);
            if (!mo?.drive)
                return;
            const g = this.motorGains?.get(id) ?? mo.spec.motor;
            mo.drive({ target: clamp(target, mo.spec.limits), stiffness: g.stiffness * stiffScale, damping: g.damping * Math.sqrt(stiffScale) });
        };
        const restoreLegGains = a => {
            if (!a.legs)
                return;
            const restoreOne = id => {
                const mo = this.motorOf(id);
                if (!mo?.drive)
                    return;
                const g = this.motorGains?.get(id) ?? mo.spec.motor;
                const tgt = this.motorPaths?.get(id)?.last ?? g.target ?? 0;
                mo.drive({ target: clamp(tgt, mo.spec.limits), stiffness: g.stiffness, damping: g.damping });
            };
            for (const leg of a.legs)
                for (const id of [leg.hipId, leg.abdId, leg.twistId, leg.kneeId, leg.ankId, leg.ankRollId])
                    restoreOne(id);
            restoreOne(a.legs.spineLowerId);
        };
        const legIK = (x, z, l1, l2, toe = 0) => {
            const L = l1 + l2;
            const D = Math.min(L - 0.005, Math.max(0.25 * L, Math.hypot(x, z)));
            const knee = Math.PI - Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - D * D) / (2 * l1 * l2))));
            const hip = Math.atan2(x, -z) + Math.asin(Math.min(1, l2 * Math.sin(knee) / D));
            return { hip, knee, ankle: knee - hip + toe };
        };
        for (const a of this.assists) {
            const fb = a.walkFb;
            a.walkFb = null;
            const wk = a.walk;
            if (!fb?.walking || !a.legs || a.legs.length !== 2) {
                if (wk.active) {
                    restoreLegGains(a);
                    wk.active = false;
                    wk.u = 0;
                    wk.swStart = null;
                    wk.obsT = 0;
                }
                continue;
            }
            const { m, g, T, c, F, L, up, footLoads, toNewtons, vAhead, vAcross, vx, vy, yawErr, crouch, freeArms } = fb;
            const { l1, l2, legLen, hipHalfY, hipOrigin } = a.legs;
            const p = a.body.rb.translation(), pq = a.body.rb.rotation();
            const hOff = rotate(pq, hipOrigin);
            const hx = p.x + hOff[0], hy = p.y + hOff[1], hz = p.z + hOff[2];
            // Exact ankle joint position relative to pelvis hip-center in heading frame (F, L, Z): matches legIK() 1:1 with zero foot-CoM bias.
            const footLocal = leg => {
                const fp = leg.foot.rb.translation(), fq = leg.foot.rb.rotation(), ao = rotate(fq, leg.ankB);
                const ax = fp.x + ao[0] - hx, ay = fp.y + ao[1] - hy, az = fp.z + ao[2] - hz;
                return [ax * F[0] + ay * F[1], ax * L[0] + ay * L[1], az];
            };
            wk.crouchNow += Math.max(-1.5 * this.dt, Math.min(1.5 * this.dt, crouch - wk.crouchNow));
            const cr = wk.crouchNow;
            if (!wk.active) {
                wk.active = true;
                wk.u = 0;
                if (Math.abs(vy) > 0.05)
                    wk.swing = vy > 0 ? 0 : 1;
                wk.swStart = footLocal(a.legs[wk.swing]);
            }
            const speed = Math.hypot(vx, vy);
            // Optional calibrated parameters used only by the biped controller.
            const gait = this.gaitByUnit?.get(a.body.spec.unit) ?? this.gaitParameters;
            const stepT = Math.max(0.28, ((gait?.period ?? 0.38) - 0.06 * speed) * Math.sqrt(legLen / 0.90));
            wk.u += this.dt / stepT;
            const swTouch = wk.u > (gait?.touchdown ?? 0.55) && (footLoads[wk.swing] * toNewtons) > 0.05 * m * g;
            if (wk.u >= 1.0 || swTouch) {
                wk.swing = 1 - wk.swing;
                wk.u = 0;
                wk.swStart = footLocal(a.legs[wk.swing]);
            }
            const swIdx = wk.swing, stIdx = 1 - swIdx;
            const swLeg = a.legs[swIdx], stLeg = a.legs[stIdx];
            const pitch = Math.atan2(up[0] * F[0] + up[1] * F[1], Math.max(0.1, up[2]));
            const roll = Math.atan2(up[0] * L[0] + up[1] * L[1], Math.max(0.1, up[2]));
            const u = Math.min(1, wk.u);
            const mj = u * u * u * (10 - 15 * u + 6 * u * u);
            const bend0 = gait?.bend ?? (legLen < 0.85 ? 0.004 : 0.011);
            const Hnom = legLen - bend0 - 0.082 * cr;
            const speedLift = 0.022 * Math.min(1, speed / 1.5);
            const liftH = ((gait?.clearance ?? 0.052) + speedLift) * (legLen / 0.90);
            const dComX = (c[0] - hx) * F[0] + (c[1] - hy) * F[1];
            const dComY = (c[0] - hx) * L[0] + (c[1] - hy) * L[1];
            // If walking briskly forward into a blocked shin-height obstacle (e.g. a crate pinned against a wall),
            // zero forward push briefly so the walker catches any rebound upright instead of tripping over the obstacle.
            if (vx > 0.66 && vAhead < 0.22 && this.legObstacle(a))
                wk.obsT = 0.85;
            else if (wk.obsT > 0)
                wk.obsT = Math.max(0, wk.obsT - this.dt);
            const effVx = wk.obsT > 0 ? -0.20 : vx;
            // Swing landing target via 3D Linear Inverted Pendulum Capture Point.
            // Offset ankle target slightly forward (+0.032 * legLen/0.90) so the sole center (ahead of the rear
            // ankle joint) lands at the capture point — zero steady-state forward drift during spot turns and steps.
            const leanBias = 0.04 * cr;
            const comXTerm = Math.abs(effVx) < 0.03 ? 0.25 * dComX : 0.25 * (dComX - leanBias);
            const xGoal = Math.max(-0.45 * legLen, Math.min(0.50 * legLen, (gait?.stride ?? 0.58) * effVx * stepT + (gait?.capture ?? 1) * T * (vAhead - effVx) + comXTerm));
            const yNom = swLeg.k * (gait?.width ?? 0.78) * hipHalfY;
            const yLo = swLeg.k > 0 ? 0.01 : -0.40 * legLen;
            const yHi = swLeg.k > 0 ? 0.40 * legLen : -0.01;
            const sideWalk = Math.abs(vy) > 0.12 && Math.abs(vx) < 0.15 && Math.abs(vAhead) < 0.25;
            const yStep = sideWalk ? (swLeg.k * Math.sign(vy) > 0 ? 1.4 * vy * stepT : 0.4 * vy * stepT) : 0.85 * vy * stepT;
            const yGoal = Math.max(yLo, Math.min(yHi, yNom + yStep + (gait?.lateral ?? 0.95) * T * (vAcross - vy) + 0.25 * dComY));
            const sw0 = wk.swStart ?? [0, yNom, -Hnom];
            const swX = sw0[0] + (xGoal - sw0[0]) * mj;
            const swY = sw0[1] + (yGoal - sw0[1]) * mj;
            // Late in swing, gently reach foot down past -Hnom so downhill slopes make clean foot contact.
            const reachDown = u > 0.72 ? (gait?.reachDown ?? 0.035) * (u - 0.72) / 0.28 : 0;
            const swZ = Math.max(-(legLen - 0.007), -Hnom + liftH * Math.sin(Math.PI * u) - reachDown);
            // Dorsiflex into heel contact. Yield through the knee as the
            // forefoot settles, then restore extension through midstance.
            // Only internal motors change. Contact impulses stay unmodified.
            const heel = (gait?.heel ?? 0) * Math.max(0, (u-.45)/.55);
            const swIk = legIK(swX, swZ, l1, l2, -0.04 * Math.sin(Math.PI * u) + heel);
            const swAbdW = Math.atan2(swLeg.k * (swY - swLeg.hipY), Math.max(0.25, -swZ));
            // Swing leg in world vertical space (compensating live pelvis pitch & roll).
            setMot(swLeg.hipId, swIk.hip + pitch, 1);
            setMot(swLeg.kneeId, swIk.knee, 1);
            setMot(swLeg.ankId, swIk.ankle - pitch * 0.6, 1);
            setMot(swLeg.abdId, Math.max(-0.12, swAbdW + swLeg.k * roll), 1);
            setMot(swLeg.ankRollId, -(swAbdW + swLeg.k * roll), 1);
            setMot(swLeg.twistId, Math.max(-0.45, Math.min(0.45, -swLeg.k * yawErr * 0.90)), 1);
            // Stance leg: supports height and drives stride push-off while yielding hip stiffness to internal upright torque (SIMBICON Eq. 2).
            const stNow = footLocal(stLeg);
            const pushErrX = Math.max(-0.25, Math.min(0.25, effVx - vAhead));
            const xPush = Math.max(-0.35 * legLen, Math.min(0.35 * legLen, stNow[0] - effVx * (gait?.push ?? 0.11) - 0.09 * pushErrX + (Math.abs(effVx) < 0.03 ? 0.08 * vAhead : 0)));
            const yPush = Math.max(-0.35 * legLen, Math.min(0.35 * legLen, stNow[1] - vy * (sideWalk ? 0.35 : 0.16) - 0.15 * (vy - vAcross)));
            const stToe = u > 0.65 && vx > 0.1 ? -(gait?.toe ?? 0.18) * (u - 0.65) / 0.35 : 0;
            const Hst = legLen - bend0 - 0.082 * cr;
            const loading = Math.max(0, 1-u/.46);
            const kneeYield = (gait?.yieldRad ?? 0) * 4 * loading * (1-loading);
            const stIk = legIK(xPush, -Hst, l1, l2, stToe);
            stIk.hip += kneeYield*.5;
            stIk.knee += kneeYield;
            stIk.ankle += kneeYield*.5+(gait?.heel ?? 0)*loading*loading;
            const stAbdW = Math.atan2(stLeg.k * (yPush - stLeg.hipY), Math.max(0.25, Hst));
            setMot(stLeg.hipId, stIk.hip + pitch * 0.3, 0.35);
            setMot(stLeg.kneeId, stIk.knee, 1-(gait?.compliance ?? 0)*loading);
            setMot(stLeg.ankId, stIk.ankle, 0.85);
            setMot(stLeg.abdId, stAbdW + stLeg.k * roll * 0.3, sideWalk ? 0.45 : 0.35);
            setMot(stLeg.ankRollId, -(stAbdW + stLeg.k * roll * 0.3), 0.85);
            setMot(stLeg.twistId, Math.max(-0.30, Math.min(0.30, stLeg.k * yawErr * 0.55)), 1);
            // Trunk forward lean for walking / crouching.
            setMot(a.legs.spineLowerId, 0.02 + Math.max(-0.03, Math.min(0.06, 0.03 * vx)) + 0.22 * cr, 1);
            // Natural counter-phase arm swing when arms are free (never overwrites carry / push / reach / type).
            if (freeArms) {
                const swingAmp = 0.35 * Math.sin(Math.PI * u) * Math.max(-1, Math.min(1, vx / 0.8));
                const el = 0.22 + 0.18 * Math.min(1, speed / 1.2);
                setMot(swLeg.shoulderId, 0.03 - swingAmp, 1);
                setMot(stLeg.shoulderId, 0.03 + swingAmp, 1);
                setMot(swLeg.elbowId, el, 1);
                setMot(stLeg.elbowId, el, 1);
            }
        }
    }
    /**
     * Several motors in one command (a controller's tick): `set { <constraint>: { target | velocity, stiffness?, damping? } }`
     * now, and `path [{ at, set: { <constraint>: target } }]`: targets in time (seconds from the step it takes effect, in
     * order), which the engine follows each step between its points, holding the last; so a controller whose next
     * decision comes late (a page that falls behind) still moves its joints smoothly. A constraint's new goal (a set or
     * a path) replaces the path it followed. `since` (scene seconds) is when the path's time 0 is: the moment its
     * controller decided it, so a command that lands late follows the rest of its plan, not a plan shifted late.
     */
    motorsCommand(cmd) {
        const set = cmd.set ?? {}, path = cmd.path ?? [];
        if (typeof set !== 'object' || Array.isArray(set) || !Array.isArray(path) || (!Object.keys(set).length && !path.length))
            throw Error('motors needs set { <constraint>: { target | velocity, stiffness?, damping? } } or path [{ at, set: { <constraint>: target } }]');
        let before = -Infinity;
        const tracks = new Map();
        for (const p of path) {
            if (!(Number.isFinite(p?.at) && p.at >= 0 && p.at > before && p.at <= 10) || !p.set || typeof p.set !== 'object')
                throw Error('motors path: each point is { at (seconds from now, increasing, at most 10), set: { <constraint>: target } }');
            before = p.at;
            for (const [id, v] of Object.entries(p.set)) {
                const m = this.motorOf(id), c = m?.spec;
                if (!m?.drive || !c.motor || 'pd' in c.motor)
                    throw Error(`motors path: ${id} is no constraint with a position motor`);
                if (!Number.isFinite(v) || (c.limits && (v < c.limits[0] || v > c.limits[1])))
                    throw Error(`motors path: ${id} target ${v} is not a number within its limits`);
                (tracks.get(id) ?? tracks.set(id, []).get(id)).push([p.at, v]);
            }
        }
        this.motorPaths ??= new Map();
        for (const [constraint, m] of Object.entries(set)) {
            this.motorCommand({ ...m, constraint });
            this.motorPaths.delete(constraint);
        }
        if (cmd.since !== undefined && !(Number.isFinite(cmd.since) && cmd.since <= this.t + 1e-9))
            throw Error('motors since is the scene time its path starts at, not later than now');
        for (const [id, pts] of tracks)
            this.motorPaths.set(id, { t0: cmd.since ?? this.t, pts, last: null });
    }
    /** Each step: every motor that follows a path (motorsCommand) to its target now. */
    stepMotorPaths() {
        if (!this.motorPaths?.size)
            return;
        for (const [id, m] of this.motorPaths) {
            const tau = this.t - m.t0, pts = m.pts;
            let v = pts[pts.length - 1][1];
            if (tau <= pts[0][0])
                v = pts[0][1];
            else
                for (let i = 1; i < pts.length; i++)
                    if (tau <= pts[i][0]) {
                        const [a, va] = pts[i - 1], [b, vb] = pts[i];
                        v = va + (vb - va) * (tau - a) / (b - a);
                        break;
                    }
            if (m.last !== null && Math.abs(v - m.last) < 1e-5)
                continue;
            m.last = v;
            const mo = this.motorOf(id), g = this.motorGains?.get(id) ?? mo.spec.motor;
            mo.drive({ target: v, stiffness: g.stiffness, damping: g.damping });
            this.bodies.get(mo.b).rb.wakeUp();
        }
    }
    /** Resolve which embodiment unit a PD joint actuator belongs to. */
    unitOfPdMotor(m) {
        if (m.b?.spec?.unit)
            return m.b.spec.unit;
        if (m.a?.spec?.unit)
            return m.a.spec.unit;
        const bat = this.batteries.find(b => m.id.startsWith(`${b.spec.unit}-`));
        return bat ? bat.spec.unit : m.id.split('-')[0];
    }
    /** Ensure plain-data actuator accounting entry exists for `unit`. */
    ensureActuatorAccounting(unit) {
        return (this.actuatorAccounting[unit] ??= {
            requestedEffortNorm: 0,
            admissibleEffortNorm: 0,
            appliedEffortNorm: 0,
            mechanicalPowerW: 0,
            thermalLossW: 0,
            energyConsumedJ: 0,
        });
    }
    /**
     * Authoritative power scaling factor for `unit` at actuation time:
     * returns 0 if ANY battery for `unit` has `wh <= 0` or protective thermal shutdown (`temp_c >= 78°C`),
     * or if lifecycle state is `'shutdown'`; otherwise returns `voltageDerate * thermalDerate * lifecycleDerate` in (0, 1].
     */
    powerScaleFor(unit) {
        const lc = this.lifecycleTracker.get(unit);
        if (lc.state === 'shutdown')
            return 0;
        const lifecycleDerate = lc.torqueDerateFactor;
        if (lifecycleDerate <= 0)
            return 0;
        let batScale = 1;
        for (const b of this.batteries) {
            if (b.spec.unit !== unit)
                continue;
            if (b.wh <= 0 || b.thermal_shutdown || (b.temp_c ?? 22) >= 78)
                return 0;
            const B = b.spec;
            const span = Math.max(1e-6, B.v_full - B.v_empty);
            const vFrac = (b.voltage - B.v_empty) / span;
            const voltageDerate = vFrac >= 0.2 ? 1.0 : Math.max(0.15, vFrac / 0.2);
            const temp = b.temp_c ?? 22;
            const thermalDerate = temp <= 60 ? 1.0 : Math.max(0.15, 1.0 - 0.85 * (temp - 60) / 18);
            batScale = Math.min(batScale, voltageDerate * thermalDerate);
        }
        return Math.max(0, Math.min(1, batScale * lifecycleDerate));
    }
    /** Real Rapier normal contact force (N) between two named bodies (or a bolted robot and a body). */
    pairContactForceN(idA, idB) {
        if (!this.world || !idA || !idB)
            return 0;
        const colsOf = id => {
            const b = this.bodies.get(id);
            if (b)
                return Array.from({ length: b.rb.numColliders() }, (_, i) => b.rb.raw.collider(i));
            const r = this.robots.find(x => x.id === id);
            if (r)
                return [...r.links.flatMap(l => l.colliders.map(c => c.raw)), ...(r.base?.colliders.map(c => c.raw) ?? [])];
            return [];
        };
        const colsA = colsOf(idA), colsB = colsOf(idB);
        if (!colsA.length || !colsB.length)
            return 0;
        const setB = new Set(colsB.map(c => c.handle));
        const N = this.world.numSolverIterations, scale = N / (N + 1) / (this.k * this.dt);
        let imp = 0;
        for (const ca of colsA) {
            this.world.contactPairsWith(ca, other => {
                if (!setB.has(other.handle))
                    return;
                this.world.contactPair(ca, other, m => {
                    for (let i = 0; i < m.numContacts(); i++)
                        imp += Math.max(0, m.contactImpulse(i));
                });
            });
        }
        return imp * scale;
    }
    /** Normal contact force (N) for a declared contact pair ID (or body ID fallback). */
    chargerContactForceN(contactId) {
        if (!contactId)
            return 0;
        const c = this.contacts.find(x => x.spec.id === contactId);
        if (c)
            return c.state[1] ?? 0;
        if (this.bodies.has(contactId))
            return this.contactForces([contactId])[contactId] ?? 0;
        return 0;
    }
    /**
     * Each joint actuator (`motor { pd }`) this step, from where its joint is now: tau = kp (q - angle) + kd (dq - speed)
     * + tau_ff, less its Coulomb friction (smoothed over 0.05 rad/s, so a joint at rest is not shaken), scaled and clamped
     * by `powerScaleFor(unit)` BEFORE torque is applied. When unpowered (`powerScaleFor(unit) === 0`), `m.tau = 0` and
     * zero torque is applied even if a fresh `pd` / `arm_sdk` / `lowcmd` command was just issued.
     */
    applyActuators() {
        const unitAcc = new Map();
        for (const m of this.pdMotors) {
            const v = this.jointValues.get(m.id);
            if (!v)
                continue;
            const unit = this.unitOfPdMotor(m);
            const pScale = this.powerScaleFor(unit);
            const th = this.jointState(v).th, wa = m.a.rb.angvel(), wb = m.b.rb.angvel(), u = rotate(m.a.rb.rotation(), m.axis);
            const dq = (wb.x - wa.x) * u[0] + (wb.y - wa.y) * u[1] + (wb.z - wa.z) * u[2], c = m.cmd;
            const rawCmd = c.kp * (c.q - th) + c.kd * (c.dq - dq) + c.tau;
            const requestedTau = Number.isFinite(rawCmd) ? rawCmd : 0;
            const effMax = m.max * pScale;
            let admissibleTau = 0, tau = 0;
            if (pScale > 0) {
                const scaledCmd = pScale === 1 ? requestedTau : requestedTau * pScale;
                if (this.coupler && this.coupler.electromechanicalJoints.has(m.id)) {
                    const bat = this.batteries.find(b => b.spec.unit === unit);
                    const em = this.coupler.limitElectromechanicalTorque(m.id, scaledCmd, dq, bat ? bat.voltage : null, pScale);
                    admissibleTau = Math.max(-effMax, Math.min(effMax, em.torqueNm));
                    tau = admissibleTau - m.friction * Math.tanh(dq / 0.05);
                    tau = Math.max(-effMax, Math.min(effMax, Number.isFinite(tau) ? tau : 0));
                }
                else {
                    admissibleTau = Math.max(-effMax, Math.min(effMax, scaledCmd));
                    tau = scaledCmd - m.friction * Math.tanh(dq / 0.05);
                    tau = Math.max(-effMax, Math.min(effMax, Number.isFinite(tau) ? tau : 0));
                    if (Math.abs(dq) >= m.max_speed && tau * dq > 0)
                        tau = 0;
                }
            }
            const powerW = tau * dq;
            m.q = th;
            m.dq = dq;
            m.tau = tau;
            m.requestedTau = requestedTau;
            m.admissibleTau = admissibleTau;
            m.powerW = powerW;
            const agg = unitAcc.get(unit) ?? unitAcc.set(unit, { reqSq: 0, admSq: 0, appSq: 0, mechW: 0, peakTau: 0, ratedTau: 0 }).get(unit);
            agg.reqSq += requestedTau * requestedTau;
            agg.admSq += admissibleTau * admissibleTau;
            agg.appSq += tau * tau;
            agg.mechW += Math.max(0, powerW);
            agg.peakTau = Math.max(agg.peakTau, Math.abs(tau));
            agg.ratedTau = Math.max(agg.ratedTau, m.max ?? 100);
            if (tau !== 0) {
                const t = { x: u[0] * tau, y: u[1] * tau, z: u[2] * tau };
                if (m.b.spec.type !== 'fixed' && m.b.spec.type !== 'kinematic')
                    m.b.rb.addTorque(t, true);
                if (m.a.spec.type !== 'fixed' && m.a.spec.type !== 'kinematic')
                    m.a.rb.addTorque({ x: -t.x, y: -t.y, z: -t.z }, true);
            }
        }
        for (const [unit, agg] of unitAcc) {
            const acc = this.ensureActuatorAccounting(unit);
            acc.requestedEffortNorm = Math.sqrt(agg.reqSq);
            acc.admissibleEffortNorm = Math.sqrt(agg.admSq);
            acc.appliedEffortNorm = Math.sqrt(agg.appSq);
            acc.mechanicalPowerW = agg.mechW;
            if (!this.batteries.some(b => b.spec.unit === unit)) {
                acc.energyConsumedJ += agg.mechW * this.dt;
                this.lifecycleTracker.step({
                    unit,
                    kind: this.personUnits.has(unit) || this.physSystems?.has(unit) ? 'biological' : 'mechanical',
                    mechanicalWorkJ: agg.mechW * this.dt,
                    peakTorqueNm: agg.peakTau,
                    ratedTorqueNm: agg.ratedTau || 100,
                    dt: this.dt,
                });
            }
        }
    }
    /**
     * `pd { set: { <constraint>: { q?, dq?, tau?, kp?, kd? } } }`: new goals for joint actuators, each field kept from the
     * last command when not given (radians, rad/s, N m, N m/rad, N m s/rad). A field that is no finite number, or a
     * negative gain, refuses the whole command; nothing is applied in part.
     */
    pdCommand(cmd) {
        const set = cmd.set;
        if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length)
            throw Error('pd needs set { <constraint>: { q?, dq?, tau?, kp?, kd? } }');
        const byId = new Map(this.pdMotors.map(m => [m.id, m])), next = [];
        for (const [id, g] of Object.entries(set)) {
            const m = byId.get(id);
            if (!m)
                throw Error(`pd: ${id} is no joint actuator (motor { pd }) of this scene`);
            if (!g || typeof g !== 'object')
                throw Error(`pd: ${id} is { q?, dq?, tau?, kp?, kd? }`);
            for (const k of Object.keys(g))
                if (!['q', 'dq', 'tau', 'kp', 'kd'].includes(k) || !Number.isFinite(g[k]))
                    throw Error(`pd: ${id}.${k} is none of q, dq, tau, kp, kd, or not a finite number`);
            if ((g.kp ?? 0) < 0 || (g.kd ?? 0) < 0)
                throw Error(`pd: ${id} gains are 0 or more`);
            next.push([m, g]);
        }
        for (const [m, g] of next) {
            Object.assign(m.cmd, g);
            m.a.rb.wakeUp();
            m.b.rb.wakeUp();
        }
    }
    /** The G1 placed as unit `unit` (g1.js g1Model), read once. */
    g1Of(unit) {
        this.g1Models ??= new Map();
        if (!this.g1Models.has(unit)) {
            const p = this.people.find(x => x.id === unit);
            if (!p)
                throw Error(`${unit} is no robot of bodies of this scene`);
            this.g1Models.set(unit, g1Model(p.definition, unit));
        }
        return this.g1Models.get(unit);
    }
    /**
     * Each battery over the last step: accounts for EVERY powered actuator path on its unit — BOTH `pdMotors` AND
     * bolted `this.robots` chains (`|tau * dq|` mechanical power + `tau^2` copper loss) — plus idle power and internal
     * $I^2 R$ + inverter thermal losses with Newton convection cooling (derating above 60°C, protective shutdown at >= 78°C).
     * Supports physical/electrical contact charging (`b.spec.charger_contact_id`, `dock.contact_id`, or `contact_body`/`dock_body`
     * verified via real Rapier contact force > 0) in addition to backwards-compatible pelvis-dock charging.
     * Exact energy ledger (`energy_in_j`, `energy_out_j`) satisfies $dE = E_{\text{in}} - E_{\text{out}}$.
     */
    stepBatteries() {
        const dt = this.dt;
        for (const b of this.batteries) {
            const B = b.spec, unit = B.unit, prefix = `${unit}-`;
            let mech = 0, copper = 0, peakTorque = 0, ratedTorque = 0;
            for (const m of this.pdMotors)
                if (m.id.startsWith(prefix) || this.unitOfPdMotor(m) === unit) {
                    mech += Math.max(0, m.tau * m.dq);
                    copper += m.tau * m.tau;
                    peakTorque = Math.max(peakTorque, Math.abs(m.tau));
                    ratedTorque = Math.max(ratedTorque, m.max ?? 100);
                }
            const robot = this.robots.find(r => r.id === unit);
            if (robot) {
                const eff = robot.state.servoEffort, qd = robot.state.qd;
                for (let i = 0; i < robot.model.joints.length; i++) {
                    const tau = eff ? eff[i] : 0;
                    const dq = qd[i] ?? 0;
                    mech += Math.abs(tau * dq);
                    copper += tau * tau;
                    peakTorque = Math.max(peakTorque, Math.abs(tau));
                    ratedTorque = Math.max(ratedTorque, robot.model.joints[i].maxTorque ?? 100);
                }
            }
            // Charging: physical/electrical Rapier contact charging when declared, else pelvis-dock charging.
            let charge = 0;
            const socBefore = b.wh / B.capacity_wh;
            const taper = socBefore < 0.8 ? 1 : Math.max(0, (1 - socBefore) / 0.2);
            const hasDeclaredContact = Boolean(
                B.charger_contact_id || (B.contact_body && B.dock_body) ||
                this.docks.some(d => d.contact_id || (d.contact_body && d.dock_body))
            );
            if (hasDeclaredContact) {
                let contactForceN = 0, powerCap = Infinity;
                if (B.charger_contact_id) {
                    contactForceN = Math.max(contactForceN, this.chargerContactForceN(B.charger_contact_id));
                    const matchingDock = this.docks.find(d => d.contact_id === B.charger_contact_id) ?? this.docks[0];
                    if (matchingDock?.power_w !== undefined)
                        powerCap = Math.min(powerCap, matchingDock.power_w);
                }
                if (B.contact_body && B.dock_body) {
                    contactForceN = Math.max(contactForceN, this.pairContactForceN(B.contact_body, B.dock_body));
                    const matchingDock = this.docks.find(d => d.dock_body === B.dock_body) ?? this.docks[0];
                    if (matchingDock?.power_w !== undefined)
                        powerCap = Math.min(powerCap, matchingDock.power_w);
                }
                for (const d of this.docks) {
                    let f = 0;
                    if (d.contact_id)
                        f = Math.max(f, this.chargerContactForceN(d.contact_id));
                    if (d.contact_body && d.dock_body)
                        f = Math.max(f, this.pairContactForceN(d.contact_body, d.dock_body));
                    else if (d.dock_body && B.contact_body)
                        f = Math.max(f, this.pairContactForceN(B.contact_body, d.dock_body));
                    if (f > 0) {
                        contactForceN = Math.max(contactForceN, f);
                        if (d.power_w !== undefined)
                            powerCap = Math.min(powerCap, d.power_w);
                    }
                }
                if (contactForceN > 0)
                    charge = Math.min(B.charge_w, powerCap) * taper;
            }
            else {
                const pelvis = this.bodies.get(bodyIdOf(unit, 'pelvis'));
                if (pelvis) {
                    const p = pelvis.rb.translation(), v = pelvis.rb.linvel();
                    const dock = this.docks.find(d => Math.hypot(p.x - d.at[0], p.y - d.at[1]) <= d.radius_m);
                    if (dock && Math.hypot(v.x, v.y) < 0.25)
                        charge = Math.min(B.charge_w, dock.power_w ?? Infinity) * taper;
                }
            }
            const storedBeforeJ = b.wh * 3600;
            const capacityJ = B.capacity_wh * 3600;
            const openBefore = B.v_empty + (B.v_full - B.v_empty) * socBefore;
            const inverterLossW = mech > 0 ? mech * Math.max(0, 1 / B.efficiency - 1) : 0;
            const copperLossW = (B.copper_w_per_nm2 ?? 0) * copper;
            const demandDraw = B.idle_w + mech / B.efficiency + copperLossW;
            const estCurrent = openBefore > 1e-6 ? (demandDraw - charge) / openBefore : 0;
            const i2rLossW = (B.r_ohm ?? 0) * estCurrent * estCurrent;
            const totalDrawW = demandDraw + i2rLossW;

            // Exact energy-conserving storage integration: storedAfterJ - storedBeforeJ === actualInJ - actualOutJ
            const desiredInJ = charge * dt;
            const desiredOutJ = totalDrawW * dt;
            let actualInJ = desiredInJ;
            let actualOutJ = desiredOutJ;
            const uncappedJ = storedBeforeJ + desiredInJ - desiredOutJ;
            if (uncappedJ < 0)
                actualOutJ = Math.max(0, storedBeforeJ + desiredInJ);
            else if (uncappedJ > capacityJ)
                actualInJ = Math.max(0, capacityJ - storedBeforeJ + desiredOutJ);
            const storedAfterJ = Math.max(0, Math.min(capacityJ, storedBeforeJ + actualInJ - actualOutJ));
            b.wh = storedAfterJ / 3600;
            b.energy_in_j = (b.energy_in_j ?? 0) + actualInJ;
            b.energy_out_j = (b.energy_out_j ?? 0) + actualOutJ;

            const actualDrawW = dt > 0 ? actualOutJ / dt : 0;
            const actualChargeW = dt > 0 ? actualInJ / dt : 0;
            const soc = b.wh / B.capacity_wh;
            const open = B.v_empty + (B.v_full - B.v_empty) * soc;
            b.power = actualDrawW;
            b.charging = actualChargeW > 0 ? 1 : 0;
            b.current = open > 1e-6 ? (actualDrawW - actualChargeW) / open : 0;
            b.voltage = open - (B.r_ohm ?? 0) * b.current;

            // Thermal accumulation: ambient 22°C, rising from I^2 R + inverter + copper losses, cooling via Newton convection.
            const realI2R = (B.r_ohm ?? 0) * b.current * b.current;
            const thermalLossW = realI2R + inverterLossW + copperLossW;
            b.thermal_loss_w = thermalLossW;
            const cTh = B.thermal_mass_j_per_c ?? Math.max(40, Math.min(2500, B.capacity_wh * 4));
            const hA = B.cooling_w_per_c ?? Math.max(1.5, cTh / 360);
            const coolingW = hA * ((b.temp_c ?? 22) - 22);
            b.temp_c = Math.max(12, (b.temp_c ?? 22) + ((thermalLossW - coolingW) / cTh) * dt);
            if (b.temp_c >= 78)
                b.thermal_shutdown = true;
            else if (b.thermal_shutdown && b.temp_c <= 70)
                b.thermal_shutdown = false;

            const acc = this.ensureActuatorAccounting(unit);
            acc.thermalLossW = thermalLossW;
            acc.energyConsumedJ = b.energy_out_j;
            this.lifecycleTracker.step({
                unit,
                kind: 'mechanical',
                mechanicalWorkJ: mech * dt,
                peakTorqueNm: peakTorque,
                ratedTorqueNm: ratedTorque || 100,
                temperatureC: b.temp_c,
                maxTempC: 75,
                batteryCycleDelta: capacityJ > 0 ? actualOutJ / capacityJ : 0,
                dt,
            });
        }
    }
    /** The normal force (N) each body of `ids` is pressed with by everything it touches, from the last step's contacts. */
    contactForces(ids) {
        const out = {}, k = this.k;
        for (const id of ids) {
            const e = this.bodies.get(id);
            let n = 0;
            if (e)
                for (let c = 0; c < e.rb.raw.numColliders(); c++) {
                    const col = e.rb.raw.collider(c);
                    this.world.contactPairsWith(col, other => {
                        this.world.contactPair(col, other, m => {
                            for (let i = 0; i < m.numContacts(); i++)
                                n += m.contactImpulse(i);
                        });
                    });
                }
            out[id] = n / (k * this.dt);
        }
        return out;
    }
    /**
     * A lidar's ranges from a body's mount (the G1's MID-360: a ring of rays at each elevation), its own robot's colliders
     * left out. `scan`: { azimuths, elevations_deg, max_m }; `mount`: { body, offset (m, body frame), yaw_deg? }.
     * → { angles (azimuth, rad, body frame), elevations (rad), ranges (m, null for no return), max_m }.
     */
    lidarScan(unit, mount, scan) {
        const e = this.bodies.get(mount.body);
        if (!e)
            throw Error(`lidar: no body ${mount.body}`);
        const R = this.R, k = this.k, q = e.rb.rotation(), p = e.rb.translation(), o = rotate(q, mount.offset), origin = { x: (p.x + o[0]) * k, y: (p.y + o[1]) * k, z: (p.z + o[2]) * k };
        // The fixed bodies out of the world (stepReach) within its range: each ray is cast at them too, one by one.
        const O = [origin.x / k, origin.y / k, origin.z / k], far = this.outOfReach(O, scan.max_m);
        const own = new Set();
        for (const id of this.units.get(unit)?.bodies ?? [])
            for (let c = 0, b = this.bodies.get(id).rb.raw; c < b.numColliders(); c++)
                own.add(b.collider(c).handle);
        const notOwn = c => !own.has(c.handle) && !c.isSensor();
        const angles = Array.from({ length: scan.azimuths }, (_, i) => -Math.PI + 2 * Math.PI * i / scan.azimuths), elevations = scan.elevations_deg.map(d => d * Math.PI / 180);
        // Each ray levelled as a driver levels its cloud by the body's attitude: its azimuth from the body's heading and
        // its elevation above the horizon (`level`), besides its angles in the sensor's own frame.
        const ranges = [], level_az = [], level_el = [], fwd = rotate(q, [1, 0, 0]), heading = Math.atan2(fwd[1], fwd[0]);
        for (const el of elevations)
            for (const az of angles) {
                const d = rotate(q, [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)]);
                const ray = new R.Ray(origin, { x: d[0], y: d[1], z: d[2] }), hit = this.world.castRay(ray, scan.max_m * k, true, undefined, undefined, undefined, undefined, notOwn);
                let best = hit ? hit.timeOfImpact / k : Infinity;
                for (const b of far)
                    if (rayBox(O, d, b.lo, b.hi) < best)
                        for (const c of b.colliders) {
                            const toi = c.castRay(ray, Math.min(best, scan.max_m) * k, true);
                            if (toi >= 0)
                                best = Math.min(best, toi / k);
                        }
                ranges.push(best <= scan.max_m ? best : null);
                level_az.push(Math.atan2(d[1], d[0]) - heading);
                level_el.push(Math.asin(Math.max(-1, Math.min(1, d[2]))));
            }
        return { angles, elevations, ranges, level_az, level_el, max_m: scan.max_m, origin: [origin.x / k, origin.y / k, origin.z / k] };
    }
    /** Whether a lidar's next scan is due (its rate, on the scene's clock): sensors() scans it then, else not at all. */
    lidarDue(unit, hz) {
        this.lidarNext ??= new Map();
        const next = this.lidarNext.get(unit) ?? 0;
        if (this.t + 1e-9 < next)
            return false;
        this.lidarNext.set(unit, Math.max(next + 1 / hz, this.t));
        return true;
    }
    /** Each battery now: { <id>: { unit, soc (%), wh, voltage, current, power, charging, temp_c, thermal_loss_w, thermal_shutdown, energy_in_j, energy_out_j } }. */
    batteriesNow() {
        return Object.fromEntries(this.batteries.map(b => [b.spec.id, {
            unit: b.spec.unit,
            soc: 100 * b.wh / b.spec.capacity_wh,
            wh: b.wh,
            voltage: b.voltage,
            current: b.current,
            power: b.power,
            charging: b.charging,
            temp_c: b.temp_c ?? 22,
            thermal_loss_w: b.thermal_loss_w ?? 0,
            thermal_shutdown: !!b.thermal_shutdown,
            energy_in_j: b.energy_in_j ?? 0,
            energy_out_j: b.energy_out_j ?? 0,
        }]));
    }
    /** Each joint actuator now: { <constraint>: { q, dq, tau, requestedTau, admissibleTau, appliedTau, powerW } }. */
    actuators() {
        return Object.fromEntries(this.pdMotors.map(m => [m.id, {
            q: m.q,
            dq: m.dq,
            tau: m.tau,
            requestedTau: m.requestedTau ?? m.tau,
            admissibleTau: m.admissibleTau ?? m.tau,
            appliedTau: m.tau,
            powerW: m.powerW ?? (m.tau * m.dq),
        }]));
    }
    /**
     * `face { unit, set?, path?, since? }`: a person's expression. `set { <unit's name>: weight }` now (0 to 1), and
     * `path [{ at, set }]`: weights in time from `since` (its controller's decision), followed each step between its
     * points and held at the last, as a motors path is; a name the path leaves out holds. It moves no body: the view
     * draws it, and the frame records it.
     */
    faceCommand(cmd) {
        const f = this.faces.get(cmd.unit);
        if (!f)
            throw Error(`face names ${cmd.unit}, which has no face in this scene`);
        const check = set => { if (!set || typeof set !== 'object' || Array.isArray(set))
            throw Error('face set is { <name>: weight }'); for (const [n, w] of Object.entries(set))
            if (!f.names.includes(n) || !(Number.isFinite(w) && w >= 0 && w <= 1))
                throw Error(`face ${cmd.unit}: ${n} is not one of its units, or ${w} is not a weight from 0 to 1`); };
        if (cmd.set === undefined && cmd.path === undefined)
            throw Error('face needs set or path');
        if (cmd.set !== undefined) {
            check(cmd.set);
            for (const [n, w] of Object.entries(cmd.set))
                f.w[f.names.indexOf(n)] = w;
        }
        if (cmd.path !== undefined) {
            let before = -Infinity;
            if (!Array.isArray(cmd.path) || !cmd.path.length)
                throw Error('face path is [{ at, set }]');
            for (const p of cmd.path) {
                if (!(Number.isFinite(p?.at) && p.at > before && p.at >= 0 && p.at <= 10))
                    throw Error('face path: each point is { at (seconds, increasing, at most 10), set }');
                before = p.at;
                check(p.set);
            }
            if (cmd.since !== undefined && !(Number.isFinite(cmd.since) && cmd.since <= this.t + 1e-9))
                throw Error('face since is the scene time its path starts at, not later than now');
            f.path = { t0: cmd.since ?? this.t, pts: structuredClone(cmd.path) };
        }
        else
            f.path = null;
    }
    /** Each step: every face that follows a path to its weights now. */
    stepFaces() {
        for (const f of this.faces.values()) {
            const m = f.path;
            if (!m)
                continue;
            const tau = this.t - m.t0, pts = m.pts;
            f.names.forEach((n, k) => {
                const known = pts.filter(p => n in p.set);
                if (!known.length)
                    return;
                let v = known[known.length - 1].set[n];
                if (tau <= known[0].at)
                    v = known[0].set[n];
                else
                    for (let i = 1; i < known.length; i++)
                        if (tau <= known[i].at) {
                            const a = known[i - 1], b = known[i];
                            v = a.set[n] + (b.set[n] - a.set[n]) * (tau - a.at) / (b.at - a.at);
                            break;
                        }
                f.w[k] = v;
            });
        }
    }
    /** Read a unit's current physiology variables from `this.vars` (`<unit>-phys.*`), or null. */
    physiologyOf(unit, sys = this.physSystems?.get(unit)) {
        if (!sys)
            return null;
        const out = {};
        sys.names.forEach((k, i) => { out[k] = this.vars[sys.slots[i]]; });
        return out;
    }
    /** Write one variable of a unit's physiology ODE directly in `this.vars`. */
    setPhysiologyVar(sys, name, value) {
        const idx = sys.names.indexOf(name);
        if (idx >= 0)
            this.vars[sys.slots[idx]] = value;
    }
    /** `mind { unit, emotions?, personality?, think?, believe?, forget_belief?, gaze? }`: update a person's internal mind. */
    mindCommand(cmd) {
        const mind = this.minds.get(cmd.unit);
        if (!mind)
            throw Error(`mind names ${cmd.unit}, which has no mind in this scene`);
        const no = mindCommandProblem(cmd);
        if (no)
            throw Error(no);
        applyMindCommand(mind, cmd, this.t);
    }
    /** `physiology { unit, set?, eat?, drink?, exert? }`: apply a physiological stimulus or state override. */
    physiologyCommand(cmd) {
        const sys = this.physSystems?.get(cmd.unit);
        if (!sys)
            throw Error(`physiology names ${cmd.unit}, which has no physiology system (${physiologySystemId(cmd.unit)}) in this scene`);
        const no = physiologyCommandProblem(cmd);
        if (no)
            throw Error(no);
        const cur = this.physiologyOf(cmd.unit, sys);
        if (cmd.set)
            for (const [k, v] of Object.entries(cmd.set))
                this.setPhysiologyVar(sys, k, v);
        if (cmd.eat !== undefined) {
            this.setPhysiologyVar(sys, 'stomach', Math.min(1, cur.stomach + cmd.eat));
            this.setPhysiologyVar(sys, 'hunger', Math.max(0, cur.hunger - 0.5 * cmd.eat));
        }
        if (cmd.drink !== undefined)
            this.setPhysiologyVar(sys, 'hydration', Math.min(1, cur.hydration + cmd.drink));
        if (cmd.exert !== undefined)
            this.setPhysiologyVar(sys, 'exertion', Math.min(1, Math.max(cur.exertion, cmd.exert)));
    }
    /** Couple live mind evolution ↔ physiology ODE inputs (emotional arousal & realized actuator mechanical + isometric exertion) before systems step. */
    stepMindsAndPhysiology(dt) {
        const K_ISO = 0.6;
        for (const [unit, mind] of this.minds ?? []) {
            const sys = this.physSystems?.get(unit) ?? null;
            const phys = sys ? this.physiologyOf(unit, sys) : null;
            const emoArousal = stepMind(mind, phys, dt);
            if (sys) {
                const idx = sys.names.indexOf('emotional_arousal');
                if (idx >= 0) {
                    const cur = this.vars[sys.slots[idx]];
                    this.vars[sys.slots[idx]] = cur + (emoArousal - cur) * Math.min(1, dt * 4);
                }
            }
        }
        // Couple realized mechanical power + isometric holding load from pdMotors / muscles directly into <unit>-phys.exertion;
        // fall back to pelvis motion proxy only when a physiology unit has neither pdMotors nor Hill muscles.
        for (const [unit, sys] of this.physSystems ?? []) {
            const idx = sys.names.indexOf('exertion');
            if (idx < 0)
                continue;
            const mUnit = this.muscles?.get(unit) ?? null;
            const pdList = this.pdMotors.filter(m => this.unitOfPdMotor(m) === unit);
            if (mUnit || pdList.length > 0) {
                let mechPowerW = 0, isoTorqueNm = 0;
                for (const m of pdList) {
                    mechPowerW += Math.max(0, m.tau * m.dq);
                    isoTorqueNm += Math.abs(m.tau);
                }
                if (mUnit) {
                    for (const jm of mUnit.joints.values()) {
                        mechPowerW += Math.max(0, jm.power ?? 0);
                        isoTorqueNm += Math.abs(jm.torque ?? 0);
                    }
                }
                const realizedPowerW = mechPowerW + K_ISO * isoTorqueNm;
                const targetExert = Math.min(1, realizedPowerW / 650);
                this.vars[sys.slots[idx]] += (targetExert - this.vars[sys.slots[idx]]) * Math.min(1, dt * 2.5);
                continue;
            }
            const root = this.bodies.get(`${unit}-pelvis`);
            if (!root)
                continue;
            const v = root.rb.linvel(), speed = Math.hypot(v.x, v.y, v.z);
            const exertEst = Math.min(1, speed / 2.2);
            if (exertEst > this.vars[sys.slots[idx]])
                this.vars[sys.slots[idx]] += (exertEst - this.vars[sys.slots[idx]]) * Math.min(1, dt * 3);
        }
    }
    /**
     * Step Hill-type joint muscle actuators (`scene.muscles`) at 240 Hz:
     * activation lag (tau_act/tau_deact), force-velocity & force-length envelopes, arousal co-contraction,
     * physiological torque ceiling (`cap`) modulated by biological tissue integrity (`lifecycleTracker`),
     * and fatigue weakening. Realized mechanical + isometric power feeds into `<unit>-phys.exertion` via `stepMindsAndPhysiology`.
     */
    stepMuscles(dt) {
        for (const [unit, mUnit] of this.muscles) {
            const sys = this.physSystems?.get(unit) ?? null;
            const phys = sys ? this.physiologyOf(unit, sys) : null;
            const mind = this.minds?.get(unit) ?? null;
            const physIn = { fatigue: phys?.fatigue ?? 0.1, arousal: phys?.arousal ?? 0.2, stress: mind?.emotions?.stress ?? 0.1 };
            const bioScale = this.powerScaleFor(unit);
            let totalPower = 0, peakTau = 0, ratedTau = 0;
            for (const [cid, jm] of mUnit.joints) {
                const v = this.jointValues.get(cid), mo = this.motorOf(cid);
                if (!v || !mo?.driveRaw)
                    continue;
                const q = this.jointState(v).th;
                const wa = v.A.rb.angvel(), wb = v.B.rb.angvel(), u = rotate(v.A.rb.rotation(), v.ax);
                const dq = (wb.x - wa.x) * u[0] + (wb.y - wa.y) * u[1] + (wb.z - wa.z) * u[2];
                const baseG = this.motorGains?.get(cid);
                const kp = baseG?.stiffness ?? jm.kp, kd = baseG?.damping ?? jm.kd;
                const res = stepHillMuscle(jm, { q, dq, target: jm.target, kp, kd, maxTorque: jm.maxTorque, limits: jm.limits }, physIn, mUnit.cfg, dt);
                const effCap = res.cap * bioScale;
                const effTorque = res.torque * bioScale;
                jm.torque = effTorque;
                jm.cap = effCap;
                jm.power = res.power * bioScale;
                totalPower += jm.power;
                peakTau = Math.max(peakTau, Math.abs(effTorque));
                ratedTau = Math.max(ratedTau, jm.maxTorque ?? 120);
                // Smooth desired target through neural activation time constant and cap spring error to physiological torque limit.
                const rising = Math.abs(jm.target - q) > Math.abs(jm.smoothTarget - q);
                const tau = rising ? mUnit.cfg.tau_act : mUnit.cfg.tau_deact;
                jm.smoothTarget += (jm.target - jm.smoothTarget) * Math.min(1, dt / Math.max(tau, dt));
                const effStiff = res.stiffness * bioScale;
                const maxErr = effCap / Math.max(effStiff, 1e-3);
                const err = jm.smoothTarget - q;
                const effTarget = Math.abs(err) > maxErr ? q + Math.sign(err) * maxErr : jm.smoothTarget;
                mo.driveRaw({ target: effTarget, stiffness: effStiff, damping: res.damping });
            }
            this.lifecycleTracker.step({
                unit,
                kind: 'biological',
                mechanicalWorkJ: totalPower * dt,
                peakTorqueNm: peakTau,
                ratedTorqueNm: ratedTau || 120,
                dt,
            });
        }
    }
    /** `assist { body, heading }`: the heading (radians about z, from +x) the body's balance aid turns it to; null lets it be. */
    assistCommand(cmd) {
        const a = this.assists.find(x => x.body.id === cmd.body);
        if (!a)
            throw Error(`body ${cmd.body} declares no assist`);
        if (cmd.heading !== undefined) {
            if (cmd.heading !== null && !Number.isFinite(cmd.heading))
                throw Error('assist needs a heading (radians) or null');
            if (cmd.heading !== null && !a.spec.heading)
                throw Error(`body ${cmd.body}'s assist declares no heading`);
            a.heading = cmd.heading;
        }
        if (cmd.vx !== undefined) {
            if (!Number.isFinite(cmd.vx))
                throw Error('assist vx must be a finite number (m/s)');
            a.vx = cmd.vx;
        }
        if (cmd.vy !== undefined) {
            if (!Number.isFinite(cmd.vy))
                throw Error('assist vy must be a finite number (m/s)');
            a.vy = cmd.vy;
        }
        if (cmd.gait !== undefined) {
            if (!(Number.isFinite(cmd.gait) && cmd.gait >= 0 && cmd.gait <= 1))
                throw Error('assist gait must be a number from 0 to 1');
            a.gait = cmd.gait;
        }
        if (cmd.crouch !== undefined) {
            if (!(Number.isFinite(cmd.crouch) && cmd.crouch >= 0 && cmd.crouch <= 1))
                throw Error('assist crouch must be a number from 0 to 1');
            a.crouch = cmd.crouch;
        }
        if (cmd.free_arms !== undefined) {
            if (typeof cmd.free_arms !== 'boolean')
                throw Error('assist free_arms must be a boolean');
            a.freeArms = cmd.free_arms;
        }
        a.body.rb.wakeUp();
    }
    /** Each balance aid's torque in the last step (N m, world axes) and its heading: { <body>: { torque, heading } }. */
    assistsNow() {
        return Object.fromEntries(this.assists.map(a => [a.body.id, { torque: [...a.torque], heading: a.heading }]));
    }
    /**
     * Refuses, by name, a command that would move a person's body (`id`) other than by its joints' torques and its
     * contacts: a person in a simulation is never posed by a path or a keyframe, pinned, or pulled
     * (docs/formats.md § a person in the scene).
     */
    personMove(id, verb, what) {
        const B = this.bodies.get(id);
        if (B && this.personUnits.has(B.spec.unit))
            throw Error(`${verb}: ${id} is a person's body, and a person moves only by its joints' torques and its contacts: ${what} is refused`);
    }
    /**
     * `hold { by, body, kind?: fixed | ball | spring, within?, at?, ride?, standing?, join?, stiffness?, damping? }`: `by` (a body: a hand, a
     * seat, a hitch) holds `body` where the two are now, by a joint between them (`fixed` keeps their relative pose,
     * `ball` only the point between them, `spring` pulls that point together with a spring: a hand's grip), as a hand
     * closes on a handle; with `at` (world, m) it holds `body` at that point (a handle with no collider of its own),
     * when `by` reaches it. Refused when the two are farther apart than `within` (m, default 0.05: they touch)
     * or `body` is fixed. The two no longer collide with each other. `ride: true` (a driver on a vehicle's seat, or with
     * `standing: true` on its platform, which its holds channel says so the rider's harness knows how it rides) also
     * puts every body of `body`'s unit in the collision group of `by`'s, so a person seated in a cab is not pushed out
     * of it by the cab's own pieces; `join: true` (what a person carries) puts `body` in it, so a tote held to the chest
     * does not fight the arms around it. Let go, each is its own again. `from` (world, m: a point on `body`, within
     * `within` of it) holds `body` by that point at `at` exactly (no nearest point of `by`): `ball` with both at one
     * point is a pin through the two (a hitch's pin through a drawbar's eye, a kingpin in a fifth wheel's jaws); a
     * `spring` from a point to another pulls the one to the other, along a straight line over `seconds` (default 1),
     * as arms pull a person up into a cab and legs step down from it (rest 0, `stiffness` and `damping` of a person's
     * pull: default 40 kN/m, critically damped). → { distance }.
     */
    holdCommand(cmd) {
        const A = this.bodies.get(cmd.by), B = this.bodies.get(cmd.body), R = this.R, k = this.k;
        if (!A || !B)
            throw Error(`hold: no body ${A ? cmd.body : cmd.by}`);
        if (cmd.by === cmd.body)
            throw Error('hold: a body does not hold itself');
        if (B.spec.type === 'fixed')
            throw Error(`hold: ${cmd.body} is fixed`);
        const kind = cmd.kind ?? 'fixed', within = cmd.within ?? 0.05;
        // A person is held only as a rider in its vehicle's seat or on its platform, where it is now (a seat belt); never
        // pulled along a path (a keyframed climb), pinned to the world, or held by anything else.
        if (this.personUnits.has(B.spec.unit) && A.spec.unit !== B.spec.unit) {
            if (!cmd.ride)
                this.personMove(cmd.body, 'hold', `a hold by ${cmd.by} that is not a ride`);
            if (kind !== 'fixed' || cmd.from !== undefined || cmd.at !== undefined)
                this.personMove(cmd.body, 'hold', cmd.from !== undefined && kind === 'spring' ? 'a spring that pulls it along a path (a keyframed climb)' : 'a ride hold that is not fixed where it is now');
            if (A.spec.type === 'fixed' || A.spec.type === 'kinematic' || !A.spec.unit)
                this.personMove(cmd.body, 'hold', `a ride on ${cmd.by}, which is no vehicle's (it is ${A.spec.type ?? 'a loose body'}): a pin to the world`);
        }
        if (!['fixed', 'ball', 'spring'].includes(kind))
            throw Error('hold: kind is fixed, ball or spring');
        if (!(Number.isFinite(within) && within >= 0 && within <= 1))
            throw Error('hold: within is metres, from 0 to 1');
        const key = `${cmd.by}|${cmd.body}`;
        if (this.holds.has(key))
            throw Error(`hold: ${cmd.by} holds ${cmd.body} already`);
        let best = null;
        const xyzOk = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
        if (cmd.from !== undefined) {
            // A point of `body` held at a point of `by`'s: each within `within` of its body, at most 1.5 m apart (a step
            // and a climb).
            if (!xyzOk(cmd.from) || !xyzOk(cmd.at))
                throw Error('hold: from and at are [x, y, z] (metres): the point of body, and where by holds it');
            if (kind === 'fixed')
                throw Error('hold: from belongs to a ball or a spring');
            // Each collider of the body asked itself (the world's query pipeline is not built before the first step).
            const near = (E, w) => Math.min(...Array.from({ length: E.rb.numColliders() }, (_, i) => { const pr = E.rb.raw.collider(i).projectPoint({ x: w[0] * k, y: w[1] * k, z: w[2] * k }, true); return pr ? Math.hypot(pr.point.x / k - w[0], pr.point.y / k - w[1], pr.point.z / k - w[2]) : Infinity; }));
            if (!(near(A, cmd.at) <= within))
                throw Error(`hold: ${cmd.by} is more than ${within} m from the point it holds ${cmd.body} at`);
            if (!(near(B, cmd.from) <= within))
                throw Error(`hold: the point from is more than ${within} m from ${cmd.body}`);
            const gap = Math.hypot(...cmd.at.map((v, i) => v - cmd.from[i]));
            if (gap > 1.5)
                throw Error(`hold: from is ${gap.toFixed(2)} m from at; a hold pulls at most 1.5 m`);
            if (cmd.seconds !== undefined && !(Number.isFinite(cmd.seconds) && cmd.seconds > 0 && cmd.seconds <= 10))
                throw Error('hold: seconds is how long its pull takes, above 0 and at most 10');
            best = { distance: gap * k, point1: { x: cmd.at[0] * k, y: cmd.at[1] * k, z: cmd.at[2] * k }, point2: { x: cmd.from[0] * k, y: cmd.from[1] * k, z: cmd.from[2] * k }, pulled: true };
        }
        else if (cmd.at !== undefined) {
            // A handle given as a point (a machine's affordance: a tiller's grip that has no collider of its own): `by`
            // closes on it there when it is within reach of the point.
            if (!(Array.isArray(cmd.at) && cmd.at.length === 3 && cmd.at.every(Number.isFinite)))
                throw Error('hold: at is [x, y, z] (metres)');
            const own = new Set(Array.from({ length: A.rb.numColliders() }, (_, i) => A.rb.raw.collider(i).handle));
            const pr = this.world.projectPoint({ x: cmd.at[0] * k, y: cmd.at[1] * k, z: cmd.at[2] * k }, true, undefined, undefined, undefined, undefined, c => own.has(c.handle));
            const d = pr ? Math.hypot(pr.point.x / k - cmd.at[0], pr.point.y / k - cmd.at[1], pr.point.z / k - cmd.at[2]) : Infinity;
            if (!(d <= within))
                throw Error(`hold: ${cmd.by} is more than ${within} m from the point it holds ${cmd.body} at`);
            best = { distance: d * k, point1: pr.point, point2: { x: cmd.at[0] * k, y: cmd.at[1] * k, z: cmd.at[2] * k } };
        }
        else
            for (let i = 0; i < A.rb.numColliders(); i++)
                for (let j = 0; j < B.rb.numColliders(); j++) {
                    const c = A.rb.raw.collider(i).contactCollider(B.rb.raw.collider(j), within * k + 1e-6);
                    if (c && (!best || c.distance < best.distance))
                        best = c;
                }
        if (!best)
            throw Error(`hold: ${cmd.body} is more than ${within} m from ${cmd.by}`);
        const pa = A.rb.raw.translation(), qa = A.rb.raw.rotation(), pb = B.rb.raw.translation(), qb = B.rb.raw.rotation();
        const inv = q => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w }), local = (q, p0, w) => { const v = rotate(inv(q), [w.x - p0.x, w.y - p0.y, w.z - p0.z]); return { x: v[0], y: v[1], z: v[2] }; };
        let data;
        const h0 = {};
        if (kind === 'fixed') {
            // by's origin, as `body` carries it now, and their relative turn.
            const f = qmul(inv(qb), qa);
            data = R.JointData.fixed({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, local(qb, pb, pa), f);
        }
        else if (best.pulled) {
            // A point pulled to a point: a ball holds them together at once; a spring starts where `from` is (no pull) and
            // its end on `by` moves to `at` over `seconds` (stepHolds).
            if (kind === 'ball')
                data = R.JointData.spherical(local(qa, pa, best.point1), local(qb, pb, best.point2));
            else {
                const m = this.unitMass(B), stiffness = cmd.stiffness ?? 40000, damping = cmd.damping ?? 2 * Math.sqrt(stiffness * m);
                if (![stiffness, damping].every(x => Number.isFinite(x) && x > 0))
                    throw Error('hold: a spring needs a positive stiffness and damping');
                data = R.JointData.spring(0, stiffness, damping, local(qa, pa, best.point2), local(qb, pb, best.point2));
                h0.spring = { stiffness, damping };
                h0.glide = { from: local(qa, pa, best.point2), to: local(qa, pa, best.point1), t0: this.t, seconds: cmd.seconds ?? 1 };
            }
        }
        else {
            // The point it closed on, on each body; a handle given as a point is held at the distance it was reached at.
            const w = best.point1, at = { x: w.x, y: w.y, z: w.z }, on = best.point2 ?? at, rest = best.point2 ? best.distance : 0;
            if (kind === 'ball')
                data = R.JointData.spherical(local(qa, pa, at), local(qb, pb, on));
            else {
                // A hand's grip: a spring from the hand to the point it closed on, stiff enough to carry the body with a few
                // centimetres of sag and soft enough that what it holds gives against what it meets (a cart that sticks
                // pulls the hand, not the person over). N/m and N s/m, at most 3000 N/m.
                const m = B.rb.mass(), stiffness = cmd.stiffness ?? Math.min(3000, Math.max(600, m * 9.81 / 0.04)), damping = cmd.damping ?? 2 * Math.sqrt(stiffness * m) * 0.7;
                if (![stiffness, damping].every(x => Number.isFinite(x) && x > 0))
                    throw Error('hold: a spring needs a positive stiffness and damping');
                data = R.JointData.spring(rest, stiffness, damping, local(qa, pa, at), local(qb, pb, on));
                h0.spring = { stiffness, damping };
            }
        }
        const joint = this.world.createImpulseJoint(data, A.rb.raw, B.rb.raw, true);
        joint.setContactsEnabled(false);
        const h = { by: cmd.by, body: cmd.body, kind, handle: joint.handle, unit: A.spec.unit ?? cmd.by, ride: !!cmd.ride, ...(cmd.ride && cmd.standing ? { standing: true } : {}), joined: null, ...h0 };
        // `ride` (a person on a seat) and `join` (what a hand carries) put what is held in the collision group of the
        // holder: a rider's every body, or the carried body alone, then touch the holder's unit no more, and touch
        // everything else as before. Each collider's own group is kept until the last such hold of it lets go.
        // A body of another unit (a vehicle's tiller) keeps its unit's group: joined to the holder's, it would meet its
        // own unit's pieces.
        if (cmd.ride || (cmd.join && !B.spec.unit)) {
            const group = A.rb.numColliders() ? A.rb.raw.collider(0).collisionGroups() : null;
            if (group === null || (cmd.ride && !B.spec.unit))
                throw Error('hold: ride needs a body of a unit held by a body with a collider');
            this.ownGroups ??= new Map();
            h.joined = [];
            for (const e of cmd.ride ? this.bodyList.filter(e => e.spec.unit === B.spec.unit) : [B])
                for (let i = 0; i < e.rb.numColliders(); i++) {
                    const c = e.rb.raw.collider(i), own = this.ownGroups.get(c.handle) ?? { groups: c.collisionGroups(), n: 0 };
                    own.n++;
                    this.ownGroups.set(c.handle, own);
                    h.joined.push(c.handle);
                    c.setCollisionGroups(group);
                }
        }
        this.holds.set(key, h);
        A.rb.wakeUp();
        B.rb.wakeUp();
        return { distance: Math.max(0, best.distance / k) };
    }
    /** The mass of a body's unit (a person: every body of it), or of the body alone. */
    unitMass(B) {
        return B.spec.unit ? this.bodyList.filter(e => e.spec.unit === B.spec.unit).reduce((t, e) => t + e.rb.mass(), 0) : B.rb.mass();
    }
    /** Each step: a spring hold that pulls (`from` → `at`) moves its end on the holder along its line, smoothly (minimum jerk). */
    stepHolds() {
        for (const h of this.holds.values()) {
            const g = h.glide;
            if (!g || g.done)
                continue;
            const u = Math.min(1, (this.t - g.t0) / g.seconds), s = u * u * u * (10 - 15 * u + 6 * u * u);
            this.world.getImpulseJoint(h.handle)?.setAnchor1({ x: g.from.x + (g.to.x - g.from.x) * s, y: g.from.y + (g.to.y - g.from.y) * s, z: g.from.z + (g.to.z - g.from.z) * s });
            g.done = u >= 1;
        }
    }
    /** `let_go { by, body? }`: `by` lets go of `body` (or of all it holds); a rider's bodies are its own unit's again. */
    letGoCommand(cmd) {
        const mine = [...this.holds.entries()].filter(([, h]) => h.by === cmd.by && (cmd.body === undefined || h.body === cmd.body));
        if (!mine.length)
            throw Error(`let_go: ${cmd.by} holds ${cmd.body ?? 'nothing'}`);
        for (const [key, h] of mine) {
            const j = this.world.getImpulseJoint(h.handle);
            if (j)
                this.world.removeImpulseJoint(j, true);
            for (const handle of h.joined ?? []) {
                const own = this.ownGroups.get(handle);
                if (--own.n === 0) {
                    this.world.getCollider(handle)?.setCollisionGroups(own.groups);
                    this.ownGroups.delete(handle);
                }
            }
            this.holds.delete(key);
            this.bodies.get(h.body)?.rb.wakeUp();
        }
    }
    motorCommand(cmd) {
        const m = this.motorOf(cmd.constraint), c = m?.spec;
        if (!m)
            throw Error(`no constraint ${cmd.constraint}`);
        if (!c.motor || 'torque' in c.motor || 'pd' in c.motor)
            throw Error(`constraint ${c.id} declares no motor { target | velocity, stiffness, damping }${c.motor && 'pd' in c.motor ? ' (a joint actuator takes pd)' : ''}`);
        if (!m.drive)
            throw Error(`constraint ${c.id} has not engaged`);
        const has = k => cmd[k] !== undefined;
        if (has('target') === has('velocity'))
            throw Error('motor needs target (radians or metres) or velocity, not both');
        const stiffness = cmd.stiffness ?? c.motor.stiffness, damping = cmd.damping ?? c.motor.damping, goal = cmd.target ?? cmd.velocity;
        if (![stiffness, damping, goal].every(Number.isFinite) || stiffness < 0 || damping < 0)
            throw Error('motor needs finite numbers, stiffness and damping 0 or more');
        if (has('target') && c.limits && (goal < c.limits[0] || goal > c.limits[1]))
            throw Error(`constraint ${c.id}: target ${goal} is outside ${c.limits[0]}..${c.limits[1]}`);
        m.drive(has('velocity') ? { velocity: goal, damping } : { target: goal, stiffness, damping });
        // A joint driven at a speed keeps its two bodies awake while it turns: Rapier puts a body to sleep after 2 s
        // under its thresholds whatever its motor asks, and a speed sent once is not sent again (sim-vehicles.js
        // `motor`). An AMR turning its cart on the spot at 0.15 rad/s fell asleep mid-turn and stood there, its wheels'
        // speed still set: the milk run's stall (Factory C, 2026-11-22: "it drives and does not move").
        if (has('velocity') && goal !== 0)
            (this.rolling ??= new Map()).set(c.id, [this.bodies.get(m.a).rb, this.bodies.get(m.b).rb]);
        else
            this.rolling?.delete(c.id);
        // The gains it follows a path with (motorsCommand) are the ones it was last given.
        (this.motorGains ??= new Map()).set(c.id, { stiffness, damping });
        this.motorPaths?.delete(c.id);
        this.bodies.get(m.a).rb.wakeUp();
        this.bodies.get(m.b).rb.wakeUp();
        this.wakeTouching(this.bodies.get(m.b).rb);
    }
    /**
     * What rests on a body a motor moves wakes with it: a pallet asleep on forks that lower stayed in the air where they
     * left it (the engine wakes what a moving body starts to touch, not what it stops touching).
     */
    wakeTouching(rb) {
        for (let i = 0; i < rb.raw.numColliders(); i++)
            this.world.contactPairsWith(rb.raw.collider(i), other => other.parent()?.wakeUp());
    }
    /** Each recorded joint's turn carried to now (at every record step): the state frame() reads its turns from. */
    /** Fast joint turn-only readout (radians) without computing unused translations/slides. */
    _jointTurn(v) {
        const qa = v.A.rb.raw.rotation(), qb = v.B.rb.raw.rotation(), ax = v.ax;
        const kx = qa.w * qb.x - qa.x * qb.w - qa.y * qb.z + qa.z * qb.y;
        const ky = qa.w * qb.y + qa.x * qb.z - qa.y * qb.w - qa.z * qb.x;
        const kz = qa.w * qb.z - qa.x * qb.y + qa.y * qb.x - qa.z * qb.w;
        const kw = qa.w * qb.w + qa.x * qb.x + qa.y * qb.y + qa.z * qb.z;
        const k0 = v.k0;
        const dx = k0.w * kx - k0.x * kw - k0.y * kz + k0.z * ky;
        const dy = k0.w * ky + k0.x * kz - k0.y * kw - k0.z * kx;
        const dz = k0.w * kz - k0.x * ky + k0.y * kx - k0.z * kw;
        const dw = k0.w * kw + k0.x * kx + k0.y * ky + k0.z * kz;
        let th = v.c.dofs ? 2 * Math.asin(Math.max(-1, Math.min(1, Math.sign(dw || 1) * (dx * ax[0] + dy * ax[1] + dz * ax[2])))) : 2 * Math.atan2(dx * ax[0] + dy * ax[1] + dz * ax[2], dw);
        if (th > Math.PI) th -= 2 * Math.PI;
        else if (th < -Math.PI) th += 2 * Math.PI;
        return th;
    }
    /** Fast prismatic slide-only readout (metres) without computing unused rotations/offsets. */
    _jointSlide(v) {
        const k = this.k;
        const qa = v.A.rb.raw.rotation(), qb = v.B.rb.raw.rotation();
        const pa = v.A.rb.raw.translation(), pb = v.B.rb.raw.translation();
        const wa = rotate(qa, v.c.anchor_a), wb = rotate(qb, v.c.anchor_b), u = rotate(qa, v.ax);
        return (pb.x / k + wb[0] - pa.x / k - wa[0]) * u[0] + (pb.y / k + wb[1] - pa.y / k - wa[1]) * u[1] + (pb.z / k + wb[2] - pa.z / k - wa[2]) * u[2];
    }
    unwrapJoints() {
        for (const lj of this.layout.joints) {
            const v = this.jointValues.get(lj.id);
            if (!v || !v.k0)
                continue;
            const th = this._jointTurn(v);
            v.turn += wrapTurn(th - v.prev);
            v.prev = th;
        }
    }
    _buildFrameCache() {
        const L = this.layout;
        this._frameLayout = L;
        this._frameBodies = L.bodies.map(b => ({ raw: this.bodies.get(b.id).rb.raw, o: b.at }));
        this._frameRobots = (L.robots ?? []).map(lr => ({ lr, r: this.robots.find(x => x.id === lr.id) }));
        this._frameAircraft = (L.aircraft ?? []).map(la => ({ la, a: this.aircraft.find(x => x.id === la.id) }));
        this._frameGrids = L.grids.map(g => ({ g, e: this.grids.find(x => x.spec.id === g.id) }));
        this._frameParticles = L.particles.map(p => ({ p, set: this.particles.find(x => x.spec.id === p.id).set }));
        this._frameCloths = L.cloths.map(c => ({ c, set: this.particles.find(x => x.spec.id === c.id).set }));
        this._frameRods = (L.rods ?? []).map(r => ({ r, set: this.particles.find(x => x.spec.id === r.id).set }));
        this._frameSystems = L.systems.map(y => ({ y, sys: this.systems.find(s => s.spec.id === y.id) }));
        this._frameOptics = L.optics.map(o => ({ o, bench: this.benches.find(b => b.spec.id === o.id) }));
        this._frameJoints = L.joints.map(lj => ({ lj, v: this.jointValues.get(lj.id) ?? null }));
        this._frameFaces = (L.faces ?? []).map(lf => ({ lf, f: this.faces.get(lf.unit) ?? null }));
        this._frameContacts = (L.contacts ?? []).map(lc => ({ lc, c: this.contacts.find(x => x.spec.id === lc.id), idx: lc.values.map(name => CONTACT_VALUES.indexOf(name)) }));
        this._frameBatteries = (L.batteries ?? []).map(lb => ({ lb, b: this.batteries.find(x => x.spec.id === lb.id) }));
    }
    /**
     * The complete recorded state now, into `out` (a Float64Array of the layout's size) or a new one.
     * Frame 0 (t = 0) is step 0.
     */
    frame(out = new Float64Array(this.frameSize)) {
        const L = this.layout;
        if (this._frameLayout !== L)
            this._buildFrameCache();
        const k = this.k;
        out[0] = this.t;
        const fb = this._frameBodies;
        for (let i = 0; i < fb.length; i++) {
            const { raw, o } = fb[i], p = raw.translation(), q = raw.rotation(), v = raw.linvel(), w = raw.angvel();
            out[o] = p.x / k;
            out[o + 1] = p.y / k;
            out[o + 2] = p.z / k;
            out[o + 3] = q.x;
            out[o + 4] = q.y;
            out[o + 5] = q.z;
            out[o + 6] = q.w;
            out[o + 7] = v.x / k;
            out[o + 8] = v.y / k;
            out[o + 9] = v.z / k;
            out[o + 10] = w.x;
            out[o + 11] = w.y;
            out[o + 12] = w.z;
        }
        for (let ri = 0; ri < this._frameRobots.length; ri++) {
            const { lr, r } = this._frameRobots[ri], st = r.state;
            let o = lr.at;
            for (const i of r.order) {
                out[o++] = st.q[i];
                out[o++] = st.qd[i];
                out[o++] = st.target[i];
            }
            const tp = r.fk.tool.p, tq = quatOf(r.fk.tool.R);
            out[o++] = tp[0];
            out[o++] = tp[1];
            out[o++] = tp[2];
            out[o++] = tq[0];
            out[o++] = tq[1];
            out[o++] = tq[2];
            out[o++] = tq[3];
            out[o] = r.held ? this.heldIndex.get(r.held.body.id) ?? -1 : -1;
        }
        for (let ai = 0; ai < this._frameAircraft.length; ai++) {
            const { la, a } = this._frameAircraft[ai];
            out.set(flightValues(a.model, a.state, this.air.at(this.t), this.gravityNed), la.at);
        }
        for (let gi = 0; gi < this._frameGrids.length; gi++) {
            const { g, e } = this._frameGrids[gi], fields = gridRecorded(e.grid);
            if (g.every === 1)
                fields.forEach((f, i) => out.set(f, g.at + i * g.cells));
            else {
                // Every n-th cell along each axis, row by row: the frame holds a grid of the recorded size.
                const nx = e.spec.size[0], [rx, ry] = g.size, n = g.every;
                fields.forEach((f, i) => {
                    let o = g.at + i * g.cells;
                    for (let j = 0; j < ry; j++)
                        for (let k = 0; k < rx; k++)
                            out[o++] = f[j * n * nx + k * n];
                });
            }
        }
        for (let pi = 0; pi < this._frameParticles.length; pi++) {
            const { p, set } = this._frameParticles[pi];
            writeParticles(set, out, p.at, p.every, p.slots ?? null);
        }
        for (let ci = 0; ci < this._frameCloths.length; ci++) {
            const { c, set } = this._frameCloths[ci];
            writeClothForces(set, out, c);
        }
        for (let ri = 0; ri < this._frameRods.length; ri++) {
            const { r, set } = this._frameRods[ri];
            writeRodForces(set, out, r);
        }
        for (let si = 0; si < this._frameSystems.length; si++) {
            const { y, sys } = this._frameSystems[si];
            sys.slots.forEach((s, i) => { out[y.at + i] = this.vars[s]; });
            if (y.neurons)
                sys.kernel.record(out, y.neurons.at);
        }
        for (let oi = 0; oi < this._frameOptics.length; oi++) {
            const { o, bench } = this._frameOptics[oi];
            bench.record(out, o);
        }
        // Each joint's value, the turn unwrapped from the last record step (unwrapJoints: a few steps, far less than half a turn).
        const fj = this._frameJoints;
        for (let ji = 0; ji < fj.length; ji++) {
            const item = fj[ji], lj = item.lj;
            const v = item.v ?? (item.v = this.jointValues.get(lj.id) ?? null);
            if (!v) {
                for (let i = 0; i < lj.values.length; i++) out[lj.at + i] = NaN;
                continue;
            }
            if (lj.type === 'prismatic') {
                out[lj.at] = this._jointSlide(v) - v.s0;
                continue;
            }
            if (lj.type === 'revolute') {
                out[lj.at] = v.k0 ? v.turn + wrapTurn(this._jointTurn(v) - v.prev) : v.turn;
                continue;
            }
            const { k, th, slide, off } = this.jointState(v), turn = v.turn + wrapTurn(th - v.prev);
            if (lj.type === 'spherical' || lj.type === 'universal') {
                // b's turn since the start in b's axes: k0^-1 k, the sign that keeps qw >= 0.
                const k0 = v.k0, r = qmul({ x: -k0.x, y: -k0.y, z: -k0.z, w: k0.w }, k), s = r.w < 0 ? -1 : 1;
                out[lj.at] = s * r.x;
                out[lj.at + 1] = s * r.y;
                out[lj.at + 2] = s * r.z;
                out[lj.at + 3] = s * r.w;
                continue;
            }
            if (lj.type === 'planar') {
                out[lj.at] = off[0] - v.o0[0];
                out[lj.at + 1] = off[1] - v.o0[1];
                out[lj.at + 2] = off[2] - v.o0[2];
                out[lj.at + 3] = turn;
                continue;
            }
            out[lj.at] = turn;
            if (lj.type === 'cylindrical')
                out[lj.at + 1] = slide - v.s0;
        }
        for (let fi = 0; fi < this._frameFaces.length; fi++) {
            const { lf, f } = this._frameFaces[fi];
            for (let i = 0; i < lf.names.length; i++) out[lf.at + i] = f ? f.w[i] : 0;
        }
        const fc = this._frameContacts;
        for (let ci = 0; ci < fc.length; ci++) {
            const { lc, c, idx } = fc[ci], st = c.state, at = lc.at;
            for (let i = 0; i < idx.length; i++) out[at + i] = st[idx[i]];
        }
        if (L.entities.length) {
            L.entities.forEach((le, i) => {
                const E = this.entityList[i];
                E.slots.forEach((s, k) => { out[le.at + k] = this.vars[s]; });
                le.predictions.forEach((lp, k) => { out[lp.at] = E.preds[k].pred; out[lp.at + 1] = E.preds[k].err; });
            });
        }
        for (let bi = 0; bi < this._frameBatteries.length; bi++) {
            const { lb, b } = this._frameBatteries[bi];
            out[lb.at] = 100 * b.wh / b.spec.capacity_wh;
            out[lb.at + 1] = b.voltage;
            out[lb.at + 2] = b.current;
            out[lb.at + 3] = b.power;
            out[lb.at + 4] = b.charging;
        }
        return out;
    }
    /**
     * What the recording leaves out, for a viewer: grids and particle sets not recorded whole (`record: false` or
     * `{ every: n }`) at their full size [{ id, size, u }], and every optics bench's rays and geometry.
     */
    unrecordedGrids() { return this.grids.filter(g => !g.record).map(g => ({ id: g.spec.id, size: g.spec.size, u: g.grid.u })); }
    unrecordedParticles() { return this.particles.filter(p => !p.record).map(p => { const n = p.set.count, a = new Float32Array(5 * n); for (let i = 0; i < n; i++) {
        a[5 * i] = p.set.x[3 * i];
        a[5 * i + 1] = p.set.x[3 * i + 1];
        a[5 * i + 2] = p.set.x[3 * i + 2];
        a[5 * i + 3] = p.set.s[i];
        a[5 * i + 4] = p.set.tag[i];
    } return { id: p.spec.id, count: n, data: a }; }); }
    /** A society system's kernel (its actors' first-person views, `view(actor)`; `actors()`), or null. */
    society(id) { const y = this.systems.find(s => s.spec.id === id && s.spec.kind === 'society'); return y ? y.kernel : null; }
    opsSystem(id) {
        const sys = this.systems.find(y => y.spec.id === id);
        if (sys?.spec.kind !== 'operations')
            throw Error(`${id ?? 'this command'} names no operations system`);
        return sys;
    }
    /**
     * The operations events each system made since the last call, by system id, in order: what the run records as its
     * `operations-<system>` streams (docs/formats.md § factories, the events).
     */
    drainOpsEvents() {
        const out = {};
        for (const y of this.systems)
            if (y.spec.kind === 'operations' && y.events.length) {
                out[y.spec.id] = y.events;
                y.events = [];
            }
        return out;
    }
    /** Continues an operations system from a saved state (`ops_state`), at the step it was saved: a forecast starts here. */
    resumeOps(id, state) {
        this.history.push({ step: this.step_, ops: { id, state: structuredClone(state) } });
        const sys = this.opsSystem(id);
        sys.kernel.load(state);
        sys.events = [];
        this.step_ = state.S.steps;
        sys.kernel.write(this.vars, sys.slots);
        this.vars[0] = this.t;
    }
    opticsView() { return this.benches.map(b => ({ id: b.spec.id, ...b.paths, geometry: b.geometry })); }
    /** Back to step 0: rebuild bodies from the scene; put grids, particles and systems at their initial state. */
    reset() {
        this.world?.free();
        this.events?.free();
        this.events = null;
        this.step_ = 0;
        this.grab = null;
        this.tracks = new Map();
        this.grabbed = null;
        this.grabbedSet = null;
        this.hadForces = false;
        this.history = [];
        this.build();
    }
    dispose() { this.world?.free(); this.events?.free(); this.events = null; }
}
