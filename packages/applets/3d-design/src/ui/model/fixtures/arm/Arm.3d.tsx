// UpperBody-001 arm: one arm (shoulder to fingertips) of printed parts, and its servos, bearings and hand board as
// envelopes, in code. The default export is the right arm at home in the module frame with its twelve joints and the
// checks it must pass; a host draws both arms with `armElements` (DeskAssistant-002 cad/DeskAssistant.3d.tsx). The
// module's scripts read the same model through the named exports (arm-lib.mjs: torque, collisions over thousands of
// poses, finger closure, the print layout, the rig). `arm.md` is the design. The 3D editor writes each edit to this
// file; edit it here as well.
//
// Frame (the module's, README.md § frame): millimetres; origin on the waist plane between the posts, +x to the
// robot's right, +y forward, +z up (right-handed). The right arm is drawn; `side: "left"` mirrors it in x. The
// arm's first servo sits on the torso's shoulder flange at x = ±shoulderHalfWidth, y = 0, z = shoulderHeight.
//
// Every part is boxes, cylinders and one prism (`csg.tsx`). A box turns only in quarter turns in the document, so the
// document draws the arm at home (elbow 90°); the scripts pose any angle with the same `poseOf`.
import * as C from "./csg.tsx";

export const JOINTS = ["shoulder_pitch", "shoulder_roll", "upper_arm_yaw", "elbow_pitch", "wrist_pitch", "wrist_roll",
  "thumb_base", "thumb_tip", "index_base", "index_tip", "middle_base", "middle_tip"];

// Joint ranges in degrees (the sense of each joint is in `build`). The check samples poses inside them; a
// limit set by the arm's own parts is marked, the others leave room for the torso and the harness.
export const RANGES = {
  // shoulder_pitch: above 75° the upper arm meets the head in its zero pose (the body's check).
  shoulder_pitch: [-60, 75], shoulder_roll: [-15, 90], elbow_pitch: [0, 90], wrist_pitch: [-90, 90],
  // The two yaw joints turn with 5.5 mm of clearance at any angle; ±150° is set by the harness's service loop.
  upper_arm_yaw: [-150, 150], wrist_roll: [-150, 150],
  thumb_base: [-20, 30], thumb_tip: [-30, 30], index_base: [-20, 30], index_tip: [-30, 30], middle_base: [-20, 60], middle_tip: [-30, 90],
};
// shoulder_pitch's mechanical end. The body's check sweeps each arm (the other joints at home) clear of the torso up
// to 180°; 170° keeps 10° of that and stays inside the servo's 4096 steps. Above 75° the arm meets the head at its zero
// pose, so a product whose driver does not hold the arm's clearance from the head would keep RANGES (75°); every
// product of this module does (its clearance limits, arm.md § the head and the arms) and maps shoulder_pitch to RAISED.
export const RAISED = 170;
// A limit that depends on two joints: swung back (shoulder_pitch < 0), an arm turned in across the body
// (shoulder_roll < 0) meets the shoulder_pitch servo. The host's driver holds it; the check and the actions too.
export const coupled = (q) => ((q.shoulder_roll || 0) < 0 && (q.shoulder_pitch || 0) < 0 ? ["shoulder_roll < 0 needs shoulder_pitch ≥ 0"] : []);

// Home: the upper arm down and the forearm forward (elbow 90°). On the desk (shoulder 250 mm up), a hanging hand
// would be below the desk. The document draws this pose (a multiple of 90°).
export const HOME = { elbow_pitch: 90 };

export const DEFAULTS = {
  side: "right",
  part: "all",
  layout: "print",
  shoulderHalfWidth: 95,
  shoulderHeight: 223.35, // above the waist plane (250 above the desk on DeskAssistant-002)
  waistY: 0, // where the host puts the waist plane (assembled layouts only)
  waistZ: 0,
  // The links are long enough to reach the desk in front of the robot and 40 mm past its centre line: the
  // shoulder_roll axis is 59 mm outboard of the flange, so (−40, 230, 20) is 379 mm from it (arm.md § reach).
  upperArm: 147, // shoulder_roll axis to elbow_pitch axis; 102 is the shortest the servo stack allows
  forearm: 105, // elbow_pitch axis to wrist_pitch axis; 56.5 is the shortest
  fingerProximal: 32, // finger base axis to tip axis; 29.2 is the shortest that clears the base servo
  fingerDistal: 17, // tip axis to the pad centre (the fingertip ends 13 mm further)
  fingerSpread: 20, // palm centre to each finger column, in x
  microAxis: 6.05, // STS3032: output axis from the case's near end (not confirmed; measure)
  clearance: 0.4,
  shoulderServo: "STS3250", // shoulder_pitch and shoulder_roll (the torque check picks it)
  armServo: "STS3215", // upper_arm_yaw, elbow_pitch, wrist_pitch, wrist_roll
  linkColor: "#f1ece4", // the arm's links
  handColor: "#9ec9e8", // palm, cover and phalanges
  padColor: "#ff8fa3", // the TPU fingertip pads
  accessoryColor: "#ffb3c7",
  mittens: false, // TPU paw covers over the fingertips
  bracelet: false, // a TPU band with a charm on the wrist
  bow: false, // a bow on the shoulder
  ...Object.fromEntries(JOINTS.map((j) => [j, HOME[j] || 0])),
};

// Nominal servo bodies. STS3215 from the SO-ARM100 model (TheRobotStudio, sts3215_03a): the output axis is
// 10.1 mm from one end of the 45.2 mm case, centred in its 24.7 mm width. The horn and the rear hub are
// fit proxies, larger than measured, so a pass keeps clearance.
export const SERVO = {
  STS3215: { mass: 55, stall: 30 },
  STS3250: { mass: 74.5, stall: 50 }, // Feetech ST-3250-C001: same 45.22 x 24.72 x 35 case
};
const ST = { L: 45.2, W: 24.7, H: 35, near: 10.1, horn: { d: 22, t: 3, gap: 0.5 }, hub: { d: 6, h: 1 } };
export const MICRO = { L: 23.2, W: 12.1, H: 28.5, mass: 20, stall: 4.5, horn: { d: 14, t: 2, gap: 0.4 } };

let M = 1; // +1 right arm, -1 left arm: the mirror in x, applied at every primitive
// Build solids with the mirror they were declared with, whatever `build` ran last.
const withM = (m, f) => { const keep = M; M = m; try { return f(); } finally { M = keep; } };

// A primitive with its axis-aligned bounds, in right-arm coordinates until `solid` mirrors it.
const box = ([x0, x1], [y0, y1], [z0, z1]) => ({ k: "box", lo: [x0, y0, z0], hi: [x1, y1, z1] });
const cyl = (axis, c, [a0, a1], d) => {
  const lo = c.map((v) => v - d / 2), hi = c.map((v) => v + d / 2);
  lo[axis] = a0; hi[axis] = a1;
  return { k: "cyl", axis, c, a: [a0, a1], r: d / 2, lo, hi };
};
// A prism: a polygon in XY extruded from z0 to z1.
const ext = (points, [z0, z1]) => ({ k: "ext", points, z: [z0, z1],
  lo: [Math.min(...points.map((q) => q[0])), Math.min(...points.map((q) => q[1])), z0],
  hi: [Math.max(...points.map((q) => q[0])), Math.max(...points.map((q) => q[1])), z1] });
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// A prism in any orientation (csg.tsx slab): a polygon in the plane through o spanned by the unit axes u and v,
// between w0 and w1 along u × v. The outline is made counter-clockwise here.
function slab(o, u, v, points, w) {
  const area = points.reduce((s, [x, y], i) => { const [x1, y1] = points[(i + 1) % points.length]; return s + x * y1 - x1 * y; }, 0);
  const pts = area < 0 ? [...points].reverse() : points, n = cross(u, v);
  const at = ([a, b], c) => o.map((x, k) => x + a * u[k] + b * v[k] + c * n[k]);
  const cs = pts.flatMap((q) => [at(q, w[0]), at(q, w[1])]);
  return { k: "slab", o, u, v, points: pts, w, lo: [0, 1, 2].map((k) => Math.min(...cs.map((c) => c[k]))), hi: [0, 1, 2].map((k) => Math.max(...cs.map((c) => c[k]))) };
}
// A hole that prints with no support where its axis lies across the print's up (`up`, a unit axis): its roof rises at
// 45° to a point (csg.tsx teardrop). A hole along `up` stays round.
const tear = (s, up) => (up[s.axis] !== 0 ? s : { ...s, k: "tear", up });
// A cone along an axis: radius r0 at a0, r1 at a1 (a drill point at a blind hole's end, a tapered toe bean).
const cone = (axis, c, [a0, a1], r0, r1) => {
  const r = Math.max(r0, r1), lo = c.map((v) => v - r), hi = c.map((v) => v + r);
  lo[axis] = a0; hi[axis] = a1;
  return { k: "cone", axis, c, a: [a0, a1], r0, r1, lo, hi };
};
/** A primitive as the leaves of a solid's tree (csg.tsx), mirrored for the left arm. */
function leaves(s) {
  const mx = (lo, hi) => (M > 0 ? [lo, hi] : [-hi, -lo]);
  if (s.k === "ext") {
    const pts = s.points.map(([x, y]) => [x * M, y]);
    if (M < 0) pts.reverse(); // keep the outline counter-clockwise
    return [C.prism(pts, s.z)];
  }
  if (s.k === "box") return [C.box(mx(s.lo[0], s.hi[0]), [s.lo[1], s.hi[1]], [s.lo[2], s.hi[2]])];
  // A mirror turns u × v over, so the slab's span along it is negated (the outline keeps its winding in u, v).
  const m = (v) => [v[0] * M, v[1], v[2]];
  if (s.k === "slab") return [C.slab(m(s.o), m(s.u), m(s.v), s.points, M > 0 ? s.w : [-s.w[1], -s.w[0]])];
  const c = [...s.c];
  c[s.axis] = (s.a[0] + s.a[1]) / 2;
  c[0] *= M;
  if (s.k === "cone") return [C.cone(s.axis, c, s.a[1] - s.a[0], 2 * s.r0, 2 * s.r1, 40)];
  if (s.k === "tear") {
    // The roof's sides leave the circle along radii, a quarter of the way up the tangent lines: sides tangent to the
    // circle meet it in an edge that the kernel's mesh shares between faces.
    const e = [0, 0, 0], up = m(s.up), L = s.a[1] - s.a[0], k = s.r / Math.SQRT2, q = k / 4;
    e[s.axis] = 1;
    const u = cross(up, e), o = c.map((x, i) => x - (e[i] * L) / 2);
    return [C.rod(s.axis, c, L, 2 * s.r, 40), C.slab(o, u, up, [[0, 0], [k - q, k + q], [0, 2 * k], [-(k - q), k + q]], [0, L])];
  }
  return [C.rod(s.axis, c, s.a[1] - s.a[0], 2 * s.r, 40)];
}
const solid = (s) => { const l = leaves(s); return l.length > 1 ? C.union(...l) : l[0]; };

// A joint frame: `o` is the point on the servo's output axis at its horn-side case face; `w` points out of
// the horn, `u` from the axis toward the case's far end, `v` across the case. Local ranges map to world ranges.
const AX = { "+x": [0, 1], "-x": [0, -1], "+y": [1, 1], "-y": [1, -1], "+z": [2, 1], "-z": [2, -1] };
const frame = (o, w, u, v) => ({ o, w: AX[w], u: AX[u], v: AX[v] });
function fbox(F, ur, vr, wr) {
  const r = [];
  for (const [[i, s], [a, b]] of [[F.u, ur], [F.v, vr], [F.w, wr]]) {
    const x = F.o[i] + s * a, y = F.o[i] + s * b;
    r[i] = [Math.min(x, y), Math.max(x, y)];
  }
  return box(r[0], r[1], r[2]);
}
// A cylinder along local axis `along` ('u' | 'v' | 'w') through the local point (u, v, w), over `range` of that axis.
function fcyl(F, along, [u, v, w], range, d) {
  const c = [0, 0, 0];
  for (const [[i, s], x] of [[F.u, u], [F.v, v], [F.w, w]]) c[i] = F.o[i] + s * x;
  const [i, s] = F[along];
  const a = F.o[i] + s * range[0], b = F.o[i] + s * range[1];
  return cyl(i, c, [Math.min(a, b), Math.max(a, b)], d);
}
const fcylW = (F, [u, v], range, d) => fcyl(F, "w", [u, v, 0], range, d);
// A cone along local axis `along`: radius r0 at range[0], r1 at range[1].
function fcone(F, along, uvw, range, r0, r1) {
  const s = fcyl(F, along, uvw, range, 2 * Math.max(r0, r1)), [, sign] = F[along];
  return cone(s.axis, s.c, s.a, sign > 0 ? r0 : r1, sign > 0 ? r1 : r0);
}
// A slab in a frame: `points` in the local axes a, b ('u' | 'v' | 'w'), over `range` of the third local axis.
const vecOf = ([i, s]) => [0, 1, 2].map((k) => (k === i ? s : 0));
function fslab(F, a, b, points, range) {
  const third = ["u", "v", "w"].find((x) => x !== a && x !== b);
  const ua = vecOf(F[a]), ub = vecOf(F[b]), n = cross(ua, ub), sign = n[F[third][0]] * F[third][1];
  return slab(F.o, ua, ub, points, sign > 0 ? range : [-range[1], -range[0]]);
}

// The print's up for a part that prints with `down` on the bed (right-arm coordinates).
const UP = { "-z": [0, 0, 1], "+z": [0, 0, -1], "-x": [1, 0, 0], "+x": [-1, 0, 0], "-y": [0, 1, 0], "+y": [0, -1, 0] };
class Part {
  constructor(name, chain, down, group, material = "PLA") {
    Object.assign(this, { name, chain, down, group, material, m: M, up: UP[down], adds: [], cuts: [], plus: [], supports: [], printed: null });
  }
  add(...s) { this.adds.push(...s); return this; }
  cut(...s) { this.cuts.push(...s); return this; }
  // A hole cut as a teardrop where it lies across the print's up.
  hole(...s) { this.cuts.push(...s.map((x) => tear(x, this.up))); return this; }
  // Added after the cuts.
  then(...s) { this.plus.push(...s); return this; }
  // A place (a box at the zero pose) that prints over support, and why: Printed.3d.tsx accepts its overhangs there.
  support(region, why) { this.supports.push({ region, why }); return this; }
  bounds() {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const s of this.adds) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], s.lo[i]); hi[i] = Math.max(hi[i], s.hi[i]); }
    return this.m > 0 ? { lo, hi } : { lo: [-hi[0], lo[1], lo[2]], hi: [-lo[0], hi[1], hi[2]] };
  }
  /** The part at the arm's zero pose, as a tree. */
  solid() {
    return withM(this.m, () => {
      const adds = this.adds.flatMap(leaves);
      const body = adds.length > 1 ? C.union(...adds) : adds[0];
      const cut = this.cuts.length ? C.subtract(body, ...this.cuts.flatMap(leaves)) : body;
      return this.plus.length ? C.union(cut, ...this.plus.flatMap(leaves)) : cut;
    });
  }
}

// --- the STS3215 joint pieces, in a joint frame -------------------------------------------------------
function stsProxy(F) {
  return [
    fbox(F, [-ST.near, ST.L - ST.near], [-ST.W / 2, ST.W / 2], [-ST.H, 0]),
    fcylW(F, [0, 0], [ST.horn.gap, ST.horn.gap + ST.horn.t], ST.horn.d),
    fcylW(F, [0, 0], [-ST.H - ST.hub.h, -ST.H], ST.hub.d),
  ];
}
function geo(c) {
  const cv = ST.W / 2 + c, out = cv + 3; // the pocket's half width and the wall's outer face
  return { cv, out, uNear: -(ST.near + c), uFar: ST.L - ST.near + c, hornFace: ST.horn.gap + ST.horn.t };
}
// A pocket that holds the whole case: a rear plate and four walls, open at the horn face.
function holdCase(P, F, c) {
  const g = geo(c);
  P.add(fbox(F, [g.uNear - 3, g.uFar + 3], [-g.out, g.out], [-ST.H - 4, -ST.H]));
  for (const s of [-1, 1]) P.add(fbox(F, [g.uNear - 3, g.uFar + 3], s < 0 ? [-g.out, -g.cv] : [g.cv, g.out], [-ST.H, -2]));
  P.add(fbox(F, [g.uNear - 3, g.uNear], [-g.out, g.out], [-ST.H, -2]), fbox(F, [g.uFar, g.uFar + 3], [-g.out, g.out], [-ST.H, -2]));
  P.hole(fcylW(F, [0, 0], [-ST.H - 5, -ST.H + 0.1], 7)); // the rear hub
  P.cut(fbox(F, [g.uFar - 1, g.uFar + 4], [-6, 6], [-ST.H + 4, -6])); // the servo's cable
}
// The parent side of a yoke joint: it holds the case's far half and carries the boss of the passive bearing
// behind the case. The child's bridge swings below the case, so these walls start 18 mm from the axis.
function holdCaseYoke(P, F, c, cableEnd = geo(c).uFar + 4) {
  const g = geo(c), wB = -ST.H - 3.5;
  for (const s of [-1, 1]) P.add(fbox(F, [18, g.uFar + 3], s < 0 ? [-g.out, -g.cv] : [g.cv, g.out], [wB, 0]));
  P.add(fbox(F, [g.uFar, g.uFar + 3], [-g.out, g.out], [wB, 0]));
  // The back plate is narrow near the axis, so the child's bridge passes it as far as it passes the walls.
  P.add(fbox(F, [-8, 18], [-8, 8], [wB, -ST.H - 0.5]), fbox(F, [18, g.uFar + 3], [-g.out, g.out], [wB, -ST.H - 0.5]));
  P.add(fcylW(F, [0, 0], [-ST.H - 4.5, wB], 12), fcylW(F, [0, 0], [-ST.H - 9.5, -ST.H - 4.5], 10));
  P.hole(fcylW(F, [0, 0], [-ST.H - 2, -ST.H - 0.1], 7));
  P.hole(fcylW(F, [0, 0], [-ST.H - 10, -ST.H - 1.9], 2.5)); // M3 pilot for the bearing's screw and washer, into the hub's recess
  P.cut(fbox(F, [g.uFar - 1, cableEnd], [-6, 6], [-ST.H + 4, -6])); // the servo's cable, out through the end plate
}
// A plate bolted to the horn: a centre hole for the horn screw and four M3 clearance holes. The horn's own
// hole circle is not confirmed (arm.md § what to measure); the holes sit on a 14 mm circle.
const HORN_HOLES = [[0, 0, 4], [7, 0, 3.2], [-7, 0, 3.2], [0, 7, 3.2], [0, -7, 3.2]];
function hornHoles(P, F, w0, w1) {
  for (const [u, v, d] of HORN_HOLES) P.hole(fcylW(F, [u, v], [w0 - 0.1, w1 + 0.1], d));
}
// The child side of a yoke joint: a cheek on the horn, a cheek on a 6800-2RS bearing (10 x 19 x 5) that turns
// on the parent's boss, and a bridge below the case. The bridge's inner face is 17 mm from the axis, so it
// clears the case's corners (15.95 mm) at any angle. The bearing's seat goes through its cheek: the outer race is
// pressed in, the inner race is held on the parent's boss, and the horn sets where the child sits along the axis.
// `keel`: the cheeks print on their +v side (the forearm), so each disc gets a 45° keel down to that side.
function yokeChild(P, F, c, inner = null, keel = false) {
  const g = geo(c), w0 = g.hornFace, R = g.out;
  P.add(fcylW(F, [0, 0], [w0, w0 + 4], 2 * R), fbox(F, [-21, 0], [-R, R], [w0, w0 + 4]));
  P.add(fcylW(F, [0, 0], [-ST.H - 10, -ST.H - 4], 2 * R), fbox(F, [-21, 0], [-R, R], [-ST.H - 10, -ST.H - 4]));
  if (keel) {
    const t = R / Math.SQRT2, k = [[0, 0], [0, R], [2 * t - R, R], [t, t]]; // (u, v): tangent to the disc at 45°
    for (const w of [[w0, w0 + 4], [-ST.H - 10, -ST.H - 4]]) P.add(fslab(F, "u", "v", k, w));
  }
  // `inner`: the bridge ends this far from the axis on the -v side, so the joint can turn further that way.
  P.add(fbox(F, [-21, -17], [inner === null ? -R : -inner, R], [-ST.H - 10, w0 + 4]));
  hornHoles(P, F, w0, w0 + 4);
  P.hole(fcylW(F, [0, 0], [-ST.H - 10.1, -ST.H - 3.9], 19.1)); // bearing seat
  P.hole(fcyl(F, "u", [0, -R + 5, -ST.H / 2], [-22, -16], 6)); // the harness passes the bridge here
}

// --- the hand: STS3032 finger joints ----------------------------------------------------------------
function microProxy(F, near) {
  return [
    fbox(F, [-near, MICRO.L - near], [-MICRO.W / 2, MICRO.W / 2], [-MICRO.H, 0]),
    fcylW(F, [0, 0], [MICRO.horn.gap, MICRO.horn.gap + MICRO.horn.t], MICRO.horn.d),
  ];
}

/** Every part, proxy, joint and marker of one arm at the zero pose (all joint angles 0: the arm hangs down). */
export function build(p) {
  M = p.side === "left" ? -1 : 1;
  const c = p.clearance, g = geo(c);
  const X0 = p.shoulderHalfWidth, Z0 = p.shoulderHeight;
  const eU = Math.max(0, p.upperArm - 102), eF = Math.max(0, p.forearm - 56.5);
  const XA = X0 + 59.35; // the arm's centre line: shoulder_roll, upper_arm_yaw and wrist_roll axes

  const F1 = frame([X0 + 39, 0, Z0], "+x", "-y", "+z");
  const F2 = frame([XA, ST.H / 2, Z0], "+y", "+z", "+x");
  const H3z = Z0 - 56 - eU;
  const F3 = frame([XA, 0, H3z], "-z", "-y", "+x");
  const A4z = H3z - 46;
  const F4 = frame([XA + ST.H / 2, 0, A4z], "+x", "+z", "+y");
  const A5z = A4z - 56.5 - eF;
  const F5 = frame([XA + ST.H / 2, 0, A5z], "+x", "+z", "+y");
  const H6z = A5z - 56;
  const F6 = frame([XA, 0, H6z], "-z", "-y", "+x");
  const z0 = H6z - g.hornFace; // the palm's top face, on the wrist_roll horn

  const chain = (n) => JOINTS.slice(0, n);
  const printed = [], proxies = [];
  const part = (name, ch, down, group, material) => { const P = new Part(name, ch, down, group, material); printed.push(P); return P; };
  const proxy = (name, ch, prims, mass, holes = [], group = "servo") => { const m = M; proxies.push({ name, chain: ch, mass, group,
    solid: () => withM(m, () => (holes.length ? C.subtract(solid(prims[0]), ...holes.map(solid)) : C.union(...prims.map(solid)))) }); };

  // shoulder_mount: a 4 mm plate on the torso's flange (4 x M3 on the 32 mm square) holding shoulder_pitch's case.
  const mount = part("shoulder_mount", chain(0), "-x", "link");
  holdCase(mount, F1, c);
  mount.add(fbox(F1, [-20, g.uFar + 3], [-20, 20], [-ST.H - 4, -ST.H]));
  for (const u of [-16, 16]) for (const v of [-16, 16]) {
    mount.cut(fcylW(F1, [u, v], [-ST.H - 5, -ST.H + 1], 3.4));
    // Screwdriver and head clearance: a 6.5 mm notch through the side wall, square to its faces (a Ø6.5 channel on the
    // screw's axis was tangent to the pocket's face and left an edge that two faces shared).
    mount.cut(fbox(F1, [u - 3.25, u + 3.25], v < 0 ? [v - 0.1, -g.cv + 0.25] : [g.cv - 0.25, v + 0.1], [-ST.H, 1]));
  }
  const bowAt = [X0 + 20, -26, Z0 + g.out]; // on the mount's top wall, clear of the screw channels
  mount.hole(cyl(2, bowAt, [bowAt[2] - 2, bowAt[2] + 0.1], 3)); // 2 deep: the wall under it stays 1 mm

  // shoulder_yoke: on the shoulder_pitch horn; holds shoulder_roll's case.
  const yoke = part("shoulder_yoke", chain(1), "-x", "link");
  // Below the axis the plate is only the horn's disc (r 12.5), so the upper arm's bridge passes it when the arm
  // swings in across the body (shoulder_roll negative).
  // Above it the plate reaches as far as the shoulder_roll pocket's wall on it (to the servo's horn face), so the wall
  // stands on the plate, not 1.1 mm beyond it.
  yoke.add(fcylW(F1, [0, 0], [g.hornFace, g.hornFace + 4], 25), fbox(F1, [-ST.H / 2, 21], [0, 38.5], [g.hornFace, g.hornFace + 4]));
  hornHoles(yoke, F1, g.hornFace, g.hornFace + 4);
  holdCaseYoke(yoke, F2, c);
  yoke.support(fbox(F2, [-7, 19], [-8.5, -4], [-45, -36]), "under the bearing's boss and the narrow back plate beside it");
  yoke.support(fbox(F2, [17, 39], [12.25, 13.25], [-39, 0.5]), "under the shoulder_roll pocket's far wall, which spans the case");

  // upper_arm: a yoke around shoulder_roll; holds upper_arm_yaw's case, horn down.
  const upper = part("upper_arm", chain(2), "-z", "link");
  yokeChild(upper, F2, c, 8);
  holdCase(upper, F3, c);
  if (eU > 0) {
    for (const s of [-1, 1]) upper.add(fbox(F3, [-25, g.uFar + 3], s < 0 ? [-g.out, -g.cv] : [g.cv, g.out], [-ST.H - 4 - eU, -ST.H]));
    // The walls reach 11.5 mm further forward than the pocket under them: that end rises at 45° from the pocket's.
    const y0 = -(g.uNear - 3), z0w = H3z + ST.H, y1 = 25.1;
    upper.cut(slab([XA - g.out - 0.1, 0, 0], [0, 1, 0], [0, 0, 1], [[y0 - 0.1, z0w - 0.1], [y1, z0w - 0.1], [y1, z0w + y1 - y0]], [0, 2 * g.out + 0.2]));
  }
  upper.support(fbox(F3, [-14, 39], [-13, 13], [-35.5, -34.5]), "the upper_arm_yaw pocket's roof, held on all four sides: it bridges the pocket's 25.5 mm width");

  // elbow_bracket: on the upper_arm_yaw horn; holds elbow_pitch's case.
  const elbow = part("elbow_bracket", chain(3), "+z", "link");
  elbow.add(fbox(F3, [-g.out, g.out], [-ST.H / 2 - 3.5, ST.H / 2], [g.hornFace, g.hornFace + 4.5]));
  // The elbow_pitch pocket's end plate lies under the horn plate: the servo's cable slot stops at the horn plate, and a
  // 20 mm window through the end plate takes the horn's screws (ISO 7380 M3 button heads, Ø5.7 x 1.65), put in
  // before the elbow_pitch servo.
  holdCaseYoke(elbow, F4, c, H3z - g.hornFace - 4.5 - A4z);
  hornHoles(elbow, F3, g.hornFace, g.hornFace + 4.5);
  elbow.cut(fbox(F3, [-10, 10], [-10, 10], [g.hornFace + 4.5, g.hornFace + 7.1]));
  elbow.support(fbox(F4, [3.5, 6.5], [-6.5, 6.5], [-45, -38]), "under the bearing's boss");

  // forearm: a yoke around elbow_pitch; holds wrist_pitch's case.
  const fore = part("forearm", chain(4), "+y", "link");
  yokeChild(fore, F4, c, null, true);
  holdCaseYoke(fore, F5, c);
  for (const s of [-1, 1]) fore.add(fbox(F5, [18, A4z - 17 - A5z], s < 0 ? [-g.out, -g.cv] : [g.cv, g.out], [-ST.H - 3.5, 0]));
  fore.support(fbox(F5, [-7, 19], [4, 8.5], [-45, -36]), "under the bearing's boss and the narrow back plate beside it");
  fore.support(fbox(F5, [17, 39], [-13.25, -12.25], [-39, 0.5]), "under the wrist_pitch pocket's far wall, which spans the case");

  // wrist: a yoke around wrist_pitch; holds wrist_roll's case, horn down.
  const wrist = part("wrist", chain(5), "-z", "link");
  yokeChild(wrist, F5, c);
  holdCase(wrist, F6, c);
  wrist.support(fbox(F6, [-14, 39], [-13, 13], [-35.5, -34.5]), "the wrist_roll pocket's roof, held on all four sides: it bridges the pocket's 25.5 mm width");

  // palm: on the wrist_roll horn. Three STS3032 hang from it (thumb at -x, index and middle at +x), and a
  // pocket on its top holds the hand board (40 x 30 x 8 mm reserved) under the palm_cover.
  const a = p.fingerSpread, Lp = p.fingerProximal, Ld = p.fingerDistal, near = p.microAxis;
  const mc = MICRO.W / 2 + c, mo = mc + 2.5; // finger pocket half width and wall face
  const top = 12; // the palm block's depth below its top face
  const zb = z0 - top - c - (MICRO.L - near); // finger base axes
  const fingers = [
    { name: "thumb", x: XA - a, y: 31.25, w: "+y", v: "-x" },
    { name: "index", x: XA + a, y: 31.25, w: "+y", v: "+x" },
    { name: "middle", x: XA + a, y: -31.25, w: "-y", v: "+x" },
  ];
  const palm = part("palm", chain(6), "+z", "hand");
  palm.add(box([XA - 29, XA + 45.5], [-37, 37], [z0 - top, z0]));
  hornHoles(palm, frame([XA, 0, z0], "-z", "-y", "+x"), -0.1, top);
  for (const [u, v] of [[7, 0], [-7, 0], [0, 7], [0, -7]]) palm.cut(fcylW(frame([XA, 0, z0], "-z", "-y", "+x"), [u, v], [4, top + 0.1], 6.5));
  const pocket = { x: [XA + 13, XA + 43.6], y: [-20.4, 20.4] };
  palm.cut(box(pocket.x, pocket.y, [z0 - 9.5, z0 + 0.1]));
  palm.support(box(pocket.x, pocket.y, [z0 - 10, z0 - 9]), "the board pocket's floor, held on all four sides: it bridges the pocket's 30.6 mm width");
  palm.hole(cyl(0, [0, 17, z0 - 6], [XA - a, XA + 14], 5)); // the thumb servo's cable to the pocket
  for (const y of [17, -17]) palm.cut(cyl(2, [XA + a, y, 0], [z0 - top - 0.1, z0 - 9], 5)); // finger servo cables
  palm.cut(box([XA - 10, XA + 10], [-25, 25], [z0 - top - 0.1, z0 - top + 0.3])); // palm touch electrode
  // The cover's screws, M2 x 6: pilot holes with a 90° point, which prints as the hole's roof.
  for (const y of [-22.5, 22.5]) palm.cut(cyl(2, [XA + 28, y, 0], [z0 - 8, z0 + 0.1], 1.7), cone(2, [XA + 28, y, 0], [z0 - 8.75, z0 - 8], 0.1, 0.85));
  // The cover reaches 2.5 mm past its screw holes' centres (Ø2.4), so the wall beside each is 1.3 mm.
  const cover = part("palm_cover", chain(6), "-z", "hand");
  cover.add(box([XA + 12.5, XA + 44.5], [-25, 25], [z0, z0 + 2]));
  for (const y of [-22.5, 22.5]) cover.cut(cyl(2, [XA + 28, y, 0], [z0 - 0.1, z0 + 2.1], 2.4));
  cover.cut(cyl(2, [XA + 17, -15, 0], [z0 - 0.1, z0 + 2.1], 6)); // the arm harness enters the board pocket

  if (p.bracelet) {
    // A TPU band around the wrist_roll pocket, below the servo's cable slot, with a charm on the outer side.
    const band = part("bracelet", chain(5), "-z", "accessory", "TPU");
    const zb0 = H6z + 2, zb1 = H6z + 10;
    band.add(fbox(F6, [g.uNear - 5, g.uFar + 5], [-g.out - 2, g.out + 2], [-(zb1 - H6z), -(zb0 - H6z)]));
    band.add(fcyl(F6, "w", [12, g.out + 5, 0], [-(zb1 - H6z), -(zb0 - H6z)], 8));
    band.cut(fbox(F6, [g.uNear - 3, g.uFar + 3], [-g.out, g.out], [-(zb1 - H6z) - 1, -(zb0 - H6z) + 1]));
    band.cut(fcyl(F6, "w", [12, g.out + 5, 0], [-(zb1 - H6z) - 1, -(zb0 - H6z) + 1], 2.5)); // a hole through the charm
    band.cut(fbox(F6, [g.uFar, g.uFar + 6], [-7, 7], [-(zb1 - H6z) - 1, -(zb0 - H6z) + 1])); // the servo cable passes here
  }
  if (p.bow) {
    // A flat bow pressed onto the mount's top wall by a Ø2.9 peg (the hole prints a little under Ø3).
    const bow = part("bow", chain(0), "-z", "accessory");
    // The bow's outline, long along y; the swap of x and y turns the winding, so the list is reversed.
    const outline = ([x0, y0], z) => ext([[-15, -9], [-2, -2.5], [2, -2.5], [15, -9], [15, 9], [2, 2.5], [-2, 2.5], [-15, 9]].map(([x, y]) => [x0 + y, y0 + x]).reverse(), z);
    bow.add(outline(bowAt, [bowAt[2], bowAt[2] + 3]), cyl(2, bowAt, [bowAt[2], bowAt[2] + 3], 8), cyl(2, bowAt, [bowAt[2] - 1.9, bowAt[2]], 2.9));
    // To print, it lies face down with the peg up; the bow is symmetric, so that is the same shape moved.
    const pb = [bowAt[0], bowAt[1], 0];
    bow.printed = [outline(pb, [0, 3]),
      cyl(2, pb, [0, 3], 8), cyl(2, pb, [3, 4.9], 2.9)];
  }

  const markers = {};
  fingers.forEach((f, i) => {
    const Fb = frame([f.x, f.y, zb], f.w, "+z", f.v), Ft = frame([f.x, f.y, zb - Lp], f.w, "+z", f.v);
    const base = [...chain(6), `${f.name}_base`], tip = [...base, `${f.name}_tip`];
    // The palm's pocket for the base servo: two side walls and a rear wall, down to 2 mm above the axis.
    const uTop = z0 - top - zb + 1;
    for (const s of [-1, 1]) palm.add(fbox(Fb, [2, uTop], s < 0 ? [-mo, -mc] : [mc, mo], [-MICRO.H - c, 0]));
    palm.add(fbox(Fb, [2, uTop], [-mo, mo], [-MICRO.H - c - 2.1, -MICRO.H - c]));

    const hw0 = MICRO.horn.gap + MICRO.horn.t, hw1 = hw0 + 2.5; // the horn plate of the next phalanx
    const prox = part(`${f.name}_proximal`, base, f.w === "-y" ? "-y" : "+y", "hand");
    const uCap = MICRO.L - near + c; // the cap above the tip servo, in the tip frame
    prox.add(fcylW(Fb, [0, 0], [hw0, hw1], 2 * mo), fbox(Fb, [uCap + 2.5 - Lp, 0], [-mo, mo], [hw0, hw1]));
    prox.add(fbox(Ft, [uCap, uCap + 2.5], [-mo, mo], [-MICRO.H - c - 2.1, hw1]));
    // The side walls stand on the bed (the horn plate's face, w = hw1) away from the tip joint, and their end rises at
    // 45° toward it: the tip servo's horn (r 7) and the distal's horn plate (r 8.95) turn inside that end.
    const wallEnd = [[2, -MICRO.H - c], [uCap, -MICRO.H - c], [uCap, hw1], [10.5, hw1], [2, hw1 - 8.5]];
    for (const s of [-1, 1]) prox.add(fslab(Ft, "u", "w", wallEnd, s < 0 ? [-mo, -mc] : [mc, mo]));
    prox.add(fbox(Ft, [2, uCap + 2.5], [-mo, mo], [-MICRO.H - c - 2.1, -MICRO.H - c]));
    prox.support(fbox(Ft, [1.5, uCap + 0.5], [-mc + 0.1, mc - 0.1], [-MICRO.H - c - 0.5, -MICRO.H - c + 0.5]), "the tip servo pocket's roof, held by both side walls and the cap: it bridges the pocket's 12.9 mm width");
    prox.cut(fcylW(Fb, [0, 0], [hw0 - 0.1, hw1 + 0.1], 2.2)); // horn screw
    prox.cut(fbox(Ft, [4, 16], [-mo - 0.1, -mo + 0.3], [-24, -4])); // touch electrode, inner face
    // Sensor wires, a 1 mm groove in the back face; its side toward the print's top slopes at 45°.
    prox.cut(fslab(Ft, "v", "w", [[mo - 1, -16], [mo - 1, -12], [mo + 0.1, -12], [mo + 0.1, -17.1]], [2, uCap + 2.6]));

    const dist = part(`${f.name}_distal`, tip, f.w === "-y" ? "-y" : "+y", "hand");
    const wF = [-MICRO.H - c - 2.1, hw1], wC = -13; // the finger's width, and the pad's centre line
    dist.add(fcylW(Ft, [0, 0], [hw0, hw1], 2 * mo), fbox(Ft, [-9.5, 0], [-7, 7], [hw0, hw1]));
    const tipC = Ld + 6; // the centre of the rounded tip; the pad stays on the flat face above it
    dist.add(fbox(Ft, [-tipC, -9.5], [-7, 7], wF), fcyl(Ft, "w", [-tipC, 0, 0], wF, 14));
    dist.cut(fcylW(Ft, [0, 0], [hw0 - 0.1, hw1 + 0.1], 2.2));
    // The TPU pad over the FSR, in a 1.5 mm recess; the recess's end toward the print's top slopes at 45°.
    dist.cut(fslab(Ft, "v", "w", [[-5.5, wC - 9.5], [-5.5, wC + 9.5], [-7.1, wC + 9.5], [-7.1, wC - 11.1]], [-tipC, -(Ld - 6)]));
    dist.hole(fcyl(Ft, "v", [-Ld, 0, wC], [-5.6, -5], 8)); // FSR 400 Short, 7.2 mm disc
    dist.cut(fbox(Ft, [-Ld + 3, -9.4], [-5.6, -4.6], [wC - 1, wC + 1])); // its tail
    // SK6805-EC15 behind 1 mm (0.9 at the pocket's edges), under a 45° gable (the print's top); its wires run on the
    // finger's centre line.
    dist.cut(fslab(Ft, "v", "w", [[-1.1, wC + 1.1], [-1.1, wC - 1.1], [0, wC - 2.2], [1.1, wC - 1.1], [1.1, wC + 1.1]], [-(tipC + 6), -(tipC + 4.4)]));
    dist.hole(fcyl(Ft, "u", [0, 0, wC], [-(tipC + 5), -9.4], 2));
    dist.cut(fbox(Ft, [-(Ld + 5), -9.4], [6.7, 7.1], [wC - 9, wC + 9])); // touch electrode, back face

    // The TPU pad fills its recess flush with the inner face, over the FSR.
    const pad = part(`${f.name}_pad`, tip, "-x", "pad", "TPU");
    pad.add(fbox(Ft, [-(tipC - 0.1), -(Ld - 5.9)], [-7, -5.5], [wC - 9.4, wC + 9.4]));
    if (p.mittens) {
      // A paw: a 1.2 mm TPU sleeve pushed over the fingertip (no clearance: TPU stretches), with toe beans on
      // its back. It prints on its closed side, so every wall stands; the beans are cones with 45° sides. The FSR
      // feels through it and the LED shows through it. The fingers pass 0.5 mm apart at the hand's centre line
      // (y = 0), so each sleeve is open on that side. The beans stay on the back's flat, clear of the rounded tip.
      const mit = part(`${f.name}_mitten`, tip, f.w === "-y" ? "-y" : "+y", "accessory", "TPU");
      const wO = [wF[0], wF[1] + 1.2], wI = [wF[0] - 2, wF[1]];
      mit.add(fbox(Ft, [-tipC, -10], [-8.2, 8.2], wO), fcyl(Ft, "w", [-tipC, 0, 0], wO, 16.4));
      mit.cut(fbox(Ft, [-tipC, -9], [-7, 7], wI), fcyl(Ft, "w", [-tipC, 0, 0], wI, 14));
      const bean = (u, w, d) => fcone(Ft, "v", [u, 0, w], [8.2, 9], d / 2, d / 2 - 0.8);
      mit.then(bean(-(tipC - 3.5), wC, 7));
      for (const dw of [-6, 0, 6]) mit.then(bean(-(Ld - 3.4) + Math.abs(dw) / 3, wC + dw, 3.2));
    }
    proxy(`${f.name}_base servo`, chain(6), microProxy(Fb, near), MICRO.mass);
    proxy(`${f.name}_tip servo`, base, microProxy(Ft, near), MICRO.mass);
    // The pad's centre on the finger's inner face, where the force sensor sits.
    const mark = (u, v, w) => fbox(Ft, [u, u], [v, v], [w, w]).lo.map((x, k) => (k === 0 ? x * M : x));
    markers[`${f.name}_pad`] = { chain: tip, at: mark(-Ld, -7, wC) };
    // The fingertip's lowest corners when the hand points down: a cheap stand-in for the desk test in a planner.
    markers[`${f.name}_end`] = { chain: tip, at: mark(-(tipC + 7), 0, wC) };
    // The axis of the rounded fingertip (radius 7 mm; 8.2 mm with a mitten), end to end.
    markers[`${f.name}_tip0`] = { chain: tip, at: mark(-tipC, 0, wF[0]) };
    markers[`${f.name}_tip1`] = { chain: tip, at: mark(-tipC, 0, wF[1]) };
  });

  const shoulder = SERVO[p.shoulderServo], arm = SERVO[p.armServo];
  if (!shoulder || !arm) throw new Error(`Arm.3d.tsx: unknown servo ${p.shoulderServo} or ${p.armServo}`);
  [[F1, 0, shoulder], [F2, 1, shoulder], [F3, 2, arm], [F4, 3, arm], [F5, 4, arm], [F6, 5, arm]].forEach(([F, j, s]) =>
    proxy(`${JOINTS[j]} servo`, chain(j), stsProxy(F), s.mass));
  for (const [F, j] of [[F2, 1], [F4, 3], [F5, 4]]) // 6800-2RS on the parent's boss, 5.5 g
    proxy(`${JOINTS[j]} bearing`, chain(j + 1), [fcylW(F, [0, 0], [-ST.H - 9.5, -ST.H - 4.5], 18.8)], 5.5, [fcylW(F, [0, 0], [-ST.H - 10, -ST.H - 4], 10.4)], "bearing");
  proxy("hand board", chain(6), [box([XA + 13.3, XA + 43.3], [-20, 20], [z0 - 9.2, z0 - 1.2])], 10, [], "board");

  const pts = (x, z) => [x * M, 0, z];
  const joints = [
    { name: "shoulder_pitch", axis: 0, at: pts(X0, Z0), dir: 1, servo: p.shoulderServo },
    { name: "shoulder_roll", axis: 1, at: pts(XA, Z0), dir: -1, servo: p.shoulderServo },
    { name: "upper_arm_yaw", axis: 2, at: pts(XA, H3z), dir: 1, servo: p.armServo },
    { name: "elbow_pitch", axis: 0, at: pts(XA, A4z), dir: 1, servo: p.armServo },
    { name: "wrist_pitch", axis: 0, at: pts(XA, A5z), dir: 1, servo: p.armServo },
    { name: "wrist_roll", axis: 2, at: pts(XA, H6z), dir: 1, servo: p.armServo },
    ...fingers.flatMap((f) => [
      { name: `${f.name}_base`, axis: 1, at: pts(f.x, zb), dir: f.name === "thumb" ? -1 : 1, servo: "STS3032" },
      { name: `${f.name}_tip`, axis: 1, at: pts(f.x, zb - Lp), dir: f.name === "thumb" ? -1 : 1, servo: "STS3032" },
    ]),
  ];
  // Each joint's positive sense, with the arm hanging: shoulder_pitch, elbow_pitch and wrist_pitch swing the
  // hand forward; shoulder_roll swings it away from the body; the two yaws turn the front toward the body;
  // a finger joint closes toward the palm's centre. The left arm uses the same numbers as its mirror image.
  for (const J of joints) J.sign = J.dir * (J.axis === 0 ? 1 : M);
  return { printed, proxies, joints, markers, frames: { z0, zb, A4z, A5z, XA } };
}

/**
 * The turns that move a solid at the end of `chain` to the pose `q` (degrees by joint name), in the order they act:
 * [{ axis, angle (rad), at }]. The scripts apply them in @jscad/modeling (arm-lib.mjs place); a tree takes them as
 * `turn` nodes (`place`).
 */
export function poseOf(b, chain, q) {
  const out = [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const J = b.joints.find((j) => j.name === chain[i]);
    const angle = (J.sign * (q[J.name] || 0) * Math.PI) / 180;
    if (angle) out.push({ axis: J.axis, angle, at: J.at });
  }
  return out;
}
/** A tree that belongs at the end of `chain`, at the pose `q`. */
export const place = (b, chain, tree, q) => poseOf(b, chain, q).reduce((g, t) => C.turn(t.axis, t.angle, t.at, g), tree);

// The print layout: each part turned (quarter turns only) so its `down` face is on the bed, then packed in
// rows on 220 x 220 mm plates placed side by side along x.
const DOWN = { "-z": [0, 0], "+z": [0, Math.PI], "-x": [1, -Math.PI / 2], "+x": [1, Math.PI / 2], "-y": [0, Math.PI / 2], "+y": [0, -Math.PI / 2] };
export const BED = 220;
const GAP = 6;
function turnBounds({ lo, hi }, axis, ang) {
  const cs = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) cs.push([x, y, z]);
  const c = Math.round(Math.cos(ang)), s = Math.round(Math.sin(ang));
  const r = cs.map(([x, y, z]) => (axis === 0 ? [x, y * c - z * s, y * s + z * c] : [x * c + z * s, y, -x * s + z * c]));
  return { lo: [0, 1, 2].map((i) => Math.min(...r.map((v) => v[i]))), hi: [0, 1, 2].map((i) => Math.max(...r.map((v) => v[i]))) };
}
/** The parts on the print beds, each a tree. */
export const printLayout = (parts) => printPlaced(parts).map((it) => it.tree);
/**
 * The parts on the print beds, each `{ tree, supports }`: `supports` are the part's places that print over support
 * (`Part.support`), each `{ min, max, why }` in the beds' frame.
 */
export function printPlaced(parts) {
  let plate = 0, x = 0, y = 0, row = 0;
  return parts.map((P) => {
    let d = P.down;
    if (P.m < 0 && d[1] === "x") d = (d[0] === "-" ? "+" : "-") + "x";
    const [axis, ang] = P.printed ? [0, 0] : DOWN[d];
    const own = P.printed && withM(P.m, () => new Part(P.name, P.chain, "-z").add(...P.printed));
    const bb = turnBounds((own || P).bounds(), axis, ang);
    const w = bb.hi[0] - bb.lo[0], h = bb.hi[1] - bb.lo[1];
    if (x > 0 && x + w > BED) { x = 0; y += row + GAP; row = 0; }
    if (y > 0 && y + h > BED) { plate += 1; x = 0; y = 0; row = 0; }
    const at = [plate * (BED + 40) + x - bb.lo[0], y - bb.lo[1], -bb.lo[2]];
    x += w + GAP; row = Math.max(row, h);
    const g = own ? own.solid() : ang ? C.turn(axis, ang, [0, 0, 0], P.solid()) : P.solid();
    const supports = P.supports.map(({ region, why }) => {
      const mirrored = P.m > 0 ? region : { lo: [-region.hi[0], region.lo[1], region.lo[2]], hi: [-region.lo[0], region.hi[1], region.hi[2]] };
      const r = turnBounds(mirrored, axis, ang), r6 = (v) => Math.round(v * 1e6) / 1e6;
      return { min: r.lo.map((v, k) => r6(v + at[k])), max: r.hi.map((v, k) => r6(v + at[k])), why };
    });
    return { tree: C.move(at, g), supports };
  });
}

const FINGERS = ["thumb", "index", "middle"];
export const PARTS = ["shoulder_mount", "shoulder_yoke", "upper_arm", "elbow_bracket", "forearm", "wrist", "palm", "palm_cover",
  ...FINGERS.flatMap((f) => [`${f}_proximal`, `${f}_distal`, `${f}_pad`])];
export const ACCESSORIES = { mittens: FINGERS.map((f) => `${f}_mitten`), bracelet: ["bracelet"], bow: ["bow"] };

// Colours by group. The printed groups take the parameters; the bought parts are drawn in their own colours.
const FIXED = { servo: "#2e2e33", bearing: "#b8bcc2", board: "#2f7d4a" };
export const colorOf = (p, group) => FIXED[group] || { link: p.linkColor, hand: p.handColor, pad: p.padColor, accessory: p.accessoryColor }[group];

/**
 * The parts of one arm for the parameters `params`, each `{ name, group, tree, color }`: `part` "servos" (the proxies),
 * "assembled-proxy" (every part and proxy), "all" (the printed parts) or one part's name; `layout` "assembled" (at the
 * pose the parameters give, the waist at waistY, waistZ) or "print".
 */
export function main(params) {
  const p = { ...DEFAULTS, ...params };
  for (const [flag, names] of Object.entries(ACCESSORIES)) if (names.includes(p.part)) p[flag] = true;
  const b = build(p);
  const at = (g) => (p.waistY || p.waistZ ? C.move([0, p.waistY, p.waistZ], g) : g);
  const out = (it, tree) => ({ name: it.name, group: it.group, tree, color: colorOf(p, it.group) });
  const placeAll = (items) => items.map((it) => out(it, at(place(b, it.chain, it.solid(), p))));
  if (p.part === "servos") return placeAll(b.proxies);
  if (p.part === "assembled-proxy") return placeAll([...b.printed, ...b.proxies]);
  const sel = p.part === "all" ? b.printed : b.printed.filter((P) => P.name === p.part);
  if (!sel.length) throw new Error(`Arm.3d.tsx: no part "${p.part}"`);
  return p.layout === "assembled" ? placeAll(sel) : printPlaced(sel).map((it, i) => ({ ...out(sel[i], it.tree), supports: it.supports }));
}

// ---- the document ------------------------------------------------------------------------------------------------
// Engineering data. The servos, the hand board and its sensors are the module's electronics, priced in ee/bom.csv;
// the bearings are in no parts list yet. The printed parts are printed in house; the products price their printing as
// a whole (DeskAssistant-002 README § parts and price), so no printed part states a price.
const grams = (g, source) => ({ grams: g, source });
const SERVO_DATA = {
  STS3215: "Feetech STS3215-C018, 12 V 30 kg·cm bus servo",
  STS3250: "Feetech STS3250, 12 V 50 kg·cm bus servo",
  STS3032: "Feetech STS3032, 6 V 4.5 kg·cm bus servo",
};
const ELECTRONICS = "the module's electronics (ee/bom.csv), priced there";
const MATERIAL_NAME = { PLA: "PLA", TPU: "TPU 95A" };
// Sold in packs of 10 ($29.99 the pack, its only price on the page); a single 6800-2RS is $7.77 there. Two arms use 6.
const BEARING_OFFER = { name: "VXB", sku: "kit873", url: "https://vxb.com/products/6800-2rs-10x19-sealed-10x19x5-bearing-pack-of-10", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 2.999 }], orderMultiple: 10, source: "VXB's product page, read 2026-10-30: 10-Pack 6800-2RS Bearings Sealed 10x19x5mm, $29.99, in stock", date: "2026-10-30" };
/** What a part of the arm is: its engineering data, by the item `build` gives (a printed part or a proxy). */
function engineeringOf(it, side, p) {
  const hand = side === "left" ? "L" : "R";
  if (it instanceof Part) return {
    partNumber: `UB001-P-ARM-${it.name.toUpperCase().replace(/_/g, "-")}-${hand}`,
    description: `${side} arm ${it.name.replace(/_/g, " ")} (${it.group}), printed ${MATERIAL_NAME[it.material]}; it prints with its ${it.down} face down (Arm.3d.tsx printLayout)`,
    material: MATERIAL_NAME[it.material],
    process: "fdm-printing",
    finish: "as printed",
  };
  if (it.group === "servo") {
    const kind = it.name.endsWith("_base servo") || it.name.endsWith("_tip servo") ? "STS3032" : /^shoulder_/.test(it.name) ? p.shoulderServo : p.armServo;
    return { partNumber: `UB001-${kind}`, description: `${SERVO_DATA[kind]}, drawn as its case, horn and rear hub; ${ELECTRONICS}`, process: "reference", mass: grams(it.mass, "the maker's figure (Arm.3d.tsx SERVO, MICRO)") };
  }
  if (it.group === "bearing") return { partNumber: "UB001-6800-2RS", description: "6800-2RS ball bearing, 10 x 19 x 5 mm, on the parent's boss of a yoke joint", process: "purchased", mass: grams(it.mass, "a catalogue figure for a 6800-2RS (Arm.3d.tsx)"), suppliers: [BEARING_OFFER] };
  return { partNumber: "UB001-HAND-BOARD", description: `the hand board, assembled, drawn as the 40 x 30 x 8 mm it is given (ee/Hand board.pcb.tsx); ${ELECTRONICS}`, process: "reference", mass: grams(it.mass, "an estimate (Arm.3d.tsx)") };
}
const idOf = (prefix, name) => `${prefix}${name.replace(/ /g, "-")}`;

/**
 * One arm as a document's elements: every part and proxy a body (`<prefix><name>`, spaces as "-") with its engineering
 * data, drawn at home with the waist at `waist`, and its joints: each servo joint a revolute `<prefix><joint>` from the
 * part it turns to its parent's (limits RANGES, as values from home), each other part fixed to the link it rides on.
 * `params` sets the arm's parameters (accessories, lengths); `side` is "right" or "left"; `printedOnly` leaves the
 * servos, bearings and hand board out (a host that places the real board, as the robot-hand example does).
 */
export function armElements({ prefix = "", side = "right", waist = [0, 0, 0], params = {}, printedOnly = false } = {}) {
  const p = { ...DEFAULTS, ...params, side };
  const b = build(p);
  const items = printedOnly ? b.printed : [...b.printed, ...b.proxies];
  const J = Object.fromEntries(b.joints.map((j) => [j.name, j]));
  const key = (chain) => chain.join("/");
  const accessory = new Set(Object.values(ACCESSORIES).flat());
  const owner = {}; // the first printed part of each chain moves with its joint; the rest ride on it
  for (const P of b.printed) if (!(key(P.chain) in owner) && !accessory.has(P.name) && P.group !== "pad") owner[key(P.chain)] = P.name;
  // A point of a part at the end of `chain`, at home in the host: the waist's move outermost, then the chain's turns.
  const homeOf = (chain) => [C.move(waist, null), ...poseOf(b, chain, HOME).reverse().map((t) => C.turn(t.axis, t.angle, t.at, null))];
  const at = (chain, v) => C.placed(homeOf(chain), v);
  const dir = (chain, v) => at(chain, v).map((x, k) => x - at(chain, [0, 0, 0])[k]);
  const r6 = (v) => v.map((x) => Math.round(x * 1e6) / 1e6 || 0);
  const els = [];
  for (const it of items) {
    const id = idOf(prefix, it.name), name = `${side} ${it.name.replace(/_/g, " ")}`;
    els.push(...C.features(C.move(waist, place(b, it.chain, it.solid(), HOME)), id, name));
    els.push(<body key={`${id}-body`} id={id} name={name} material={{ color: colorOf(p, it.group) }} engineering={engineeringOf(it, side, p)} />);
  }
  for (const it of items) {
    const main = owner[key(it.chain)];
    if (!it.chain.length) continue; // on the torso's flange: no joint moves it
    const id = idOf(prefix, it.name), j = J[it.chain.at(-1)], parent = it.chain.slice(0, -1);
    const anchor = r6(at(parent, j.at));
    if (main === it.name) {
      const e = [0, 0, 0];
      e[j.axis] = j.sign;
      const home = HOME[j.name] || 0, rad = (v) => Math.round(((v - home) * Math.PI) / 180 * 1e6) / 1e6;
      els.push(<joint key={`${id}-joint`} id={`${prefix}${j.name}`} kind="revolute" a={id} b={idOf(prefix, owner[key(parent)])} anchor={anchor} axis={r6(dir(parent, e))} limits={RANGES[j.name].map(rad)} />);
    } else els.push(<joint key={`${id}-fixed`} id={`${id}-fixed`} kind="fixed" a={id} b={idOf(prefix, main)} anchor={anchor} />);
  }
  return els;
}

/** The right arm at home in the module frame, its accessories on (as the products ship it), and the checks it must pass. */
export default () => (
  <assembly name="UpperBody-001 arm">
    {armElements({ params: { mittens: true, bracelet: true, bow: true } })}
    {/* The arm against itself at home, and over each arm joint's range with the others at home (a contact between
        two samples is found by bisection). The fingers' closure is check-arm.mjs's. */}
    <check id="clash" kind="interference" />
    {JOINTS.slice(0, 6).map((j) => <check key={j} id={`sweep-${j}`} kind="interference" sweep={{ joints: [j], samples: 7 }} />)}
  </assembly>
);
