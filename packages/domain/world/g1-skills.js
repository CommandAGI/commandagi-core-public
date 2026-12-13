/**
 * THE G1'S SKILLS (docs/engineering.md § factory tasks): the Unitree G1 with its two Dex3-1 hands, and the skills a
 * policy plans a task with, each compiled into the steps of a robot's program (`DynamicsProgram`, packages/domain/
 * 3d-core/dynamics.ts) that a MuJoCo run steps under the whole-body controller (scripts/hardware/physics_run.py and
 * wbc.py). Nothing here moves anything: a skill says where a hand goes, how it is turned, how its fingers close, which
 * press it makes and what it waits for; the controller turns that into torques, and the contacts hold what is held.
 *
 * A plan is a list of skill calls (`{ skill, … }`):
 *
 *   walk      { to: [x, y] (m), heading_deg? }          the feet's midpoint to a place on the floor, turned to a heading
 *   turn      { heading_deg }                            turn on the spot, by steps of the feet
 *   pick      { part, hand? }                            one hand's pinch from above: thumb and two fingers about the part
 *   pick_both { part }                                   both palms pressing the part's two sides (a tote, a box)
 *   place     { part, at: [x, y, z] | affordance, hand? } the held part's centre to a place, set down, let go
 *   place_both{ part, at }                               the same for a part both palms hold
 *   push      { affordance, hand? }                      a door lifted or lowered, a drawer, a button, a latch: the hand
 *                                                        set against the body where the affordance says, then pressed
 *                                                        along its direction until its force (the body moves on its joint)
 *   wait      { machine, state | signal, eq?, wait_s? }  until a machine's state or signal; or { clear: zone }: until no
 *                                                        person or vehicle is in the zone; or { robot, step }: until
 *                                                        another robot has begun a step of its program
 *   take      { part, hand?, until? }                    a pinch on a part someone else holds out (a person's hands, a
 *                                                        robot's): the same as pick, taken where the part is; with
 *                                                        `until` ({ robot, step }) the closed hand holds it where it is
 *                                                        until the giver has let go (`take-hold`), then lifts
 *   give      { part, until: { robot, step } }           hold the part where it is until the other robot has it
 *   home      { }                                        both hands back to the stance
 *
 * The compiler checks what a robot can do before a run: a part heavier than a hand's or both hands' payload, a place
 * beyond the arm's reach from where the plan has the robot stand, a skill the task does not allow, a part not held
 * when it is placed. Each refusal names the skill, the number and the limit, so a model agent that wrote the plan can
 * mend it.
 *
 * Pure: no DOM, no network, no engine.
 */
const finite = Number.isFinite;
const round = (v, k = 1) => Math.round(v * k) / k;
const sub = (a, b) => a.map((v, i) => v - b[i]), add = (a, b) => a.map((v, i) => v + b[i]), norm = a => Math.hypot(...a);
const rotZ = (yaw, [x, y, z = 0]) => [Math.cos(yaw) * x - Math.sin(yaw) * y, Math.sin(yaw) * x + Math.cos(yaw) * y, z];
const RAD = Math.PI / 180;

const J = (side, o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${side}_hand_${k}_joint`, v]));
/** A Dex3-1 hand's finger shapes (radians), the right hand's signs; the left hand's joints turn the other way. */
const SHAPES = {
    // open: the fingers hooked (their first links level, their tips down 55 mm below the wrist's axis and 157 mm along the
    // hand), so as the hand comes down they pass beyond a part's far face instead of onto its top edge; the thumb swung
    // back and curled, its tip at most 91 mm along the hand: behind the part's near face
    open: { thumb_0: 0, thumb_1: 0.3, thumb_2: -1.2, index_0: 0.2, index_1: 1.2, middle_0: 0.2, middle_1: 1.2 },
    // closed on a part: the fingers' tips pulled in onto its far face, the thumb swung forward onto its near face, past
    // where a 40 mm part's face is (the executor's grip presses each digit in from where it touches: sim-skills.js; at
    // thumb_1 -0.3 the thumb of a hand pitched 30 degrees stopped short of the near face and never touched)
    close: { thumb_0: 0, thumb_1: -0.5, thumb_2: -0.6, index_0: 1.0, index_1: 1.4, middle_0: 1.0, middle_1: 1.4 },
    // let go: the thumb swung back, the fingers straightened off the far face (half-hooked, their tips stayed on it and
    // dragged the part 10 to 15 mm along the bench as they opened)
    release: { thumb_0: 0, thumb_1: 0.72, thumb_2: -1.2, index_0: 0, index_1: 0, middle_0: 0, middle_1: 0 },
    // open over a ledge: the fingers near straight (their tips about 13 mm under the pad of a hand pitched 30 degrees and
    // 25 mm beyond it), for a part whose support reaches out under where the hooked fingers' tips would come down (a
    // shaft on rests 15 mm wider than it each side, a gear on the deck of a person's held-out hands: the hooked tips
    // came down on the support, the hand stopped 15 to 30 mm high and closed over the part's top edge)
    ledge: { thumb_0: 0, thumb_1: 0.3, thumb_2: -1.2, index_0: 0.1, index_1: 0.3, middle_0: 0.1, middle_1: 0.3 },
    // the fingers straight and the thumb tucked along them: the hand as a flat palm (a two-palm press, a push)
    flat: { thumb_0: 0, thumb_1: -1.05, thumb_2: -1.31, index_0: 0, index_1: 0, middle_0: 0, middle_1: 0 },
    // the fingers straight, the thumb back: a hand that pushes with its fingertips or its back
    straight: { thumb_0: 0, thumb_1: 0.72, thumb_2: -1.2, index_0: 0, index_1: 0, middle_0: 0, middle_1: 0 },
};
const shape = (side, name, free = null) => {
    const sh = free ? { ...SHAPES[name], [`${free}_0`]: SHAPES.open[`${free}_0`], [`${free}_1`]: SHAPES.open[`${free}_1`] } : SHAPES[name];
    return J(side, side === 'right' ? sh : Object.fromEntries(Object.entries(sh).map(([k, v]) => [k, k === 'thumb_0' ? v : -v])));
};
/**
 * The points of a hand a skill puts at its goal (mm, in the wrist yaw link's frame; the right hand's, the left's
 * mirrored across its palm): the pad between the thumb and the two fingers (a pinch's centre; pinchGrasp moves it along
 * the hand by the part's span, so the part's far face is 150 mm along the hand, under the hooked fingers' tips), the
 * palm's face, the tip of the index finger (a button), the pad of the tucked thumb (a two-palm press: the Dex3-1's most
 * proud surface on its palm side, docs/engineering.md § the controller) and the back of the hand.
 */
const POINTS = { pad: [130, 58, 0], palm: [105, 24, 0], tip: [190, 15, 28], thumb: [103, 46, 0], back: [100, -30, 0] };
/** Where a pinched part's far face lies along the hand (mm): 7 mm short of the hooked fingers' tips. */
const PINCH_FAR_MM = 150;
/**
 * Where the Dex3-1's two fingers are across the hand (mm, the wrist yaw link's z: the index at +28, the middle at -28;
 * the thumb at 0), and how wide a finger's pad is (mm). A far face narrower than both fingers' pads (most parts are 40 mm
 * across) is pinched between the thumb and the index: the pad moves half the index's offset toward it, so the line
 * from the thumb to the index runs through the part's middle (centred on the thumb, the face's 40 mm fell between the
 * two fingers, one finger's edge carried it, and a connector hung 10 to 13 degrees about the line from the thumb to that
 * edge). The middle finger stays hooked beside a part no heavier than one finger holds against the thumb (half a
 * pinch's payload), also as the hand lets go: straightened there with nothing to slide along, its tip met a presetter's
 * column 80 mm beyond the part at 95 N and the hand knocked the part over. Beside a heavier part it closes too (a 1.1 kg
 * fixture held by the thumb and the index alone slid out and was taken again).
 */
const FINGER_Z_MM = 28, FINGER_PAD_MM = 18;
/**
 * How far a pinching hand's fingers point down from level (degrees). The part turns in the hand until the line from the
 * thumb's contact to the fingers' is square to its faces, so the two must touch at one height. Measured on the G1 in
 * Rapier with the touch-and-squeeze grip (sim-skills.js), picking 40 to 50 mm parts at seeds 1 to 3: at 20 degrees the
 * index touched the far face 7 mm higher than the thumb the near face and the part turned 4 to 11 degrees; at 30 it turns
 * 0 to 5 (bin-picking's connectors 4 to 10 before the free finger, below); at 40 the thumb is the higher.
 */
const PINCH_PITCH_DEG = 30;
/** How far under its resting place a put asks a pinched part's centre to go at its set-down (mm; see place-down). */
const PLACE_PRESS_MM = 16;
const mirror = (side, p) => side === 'right' ? p : [p[0], -p[1], p[2]];
const point = (side, name) => mirror(side, POINTS[name]);

/**
 * The G1's profile: what its program says once (the stance, the feet, the balance, each hand), its reach and its
 * payloads. The reach is from the shoulder's pitch joint to the pad (the definition's links: upper arm 200 mm, forearm
 * 180 mm, the pad 130 mm past the wrist), less a margin the whole-body controller needs to keep balance. The payloads:
 * a pinch holds by the friction of its thumb and fingers at their force limit (`grip_max_n` on each side, friction 1.0
 * on the contact pair, a safety of 1.5); two palms by their press's limit (40 N each, friction 0.6, safety 1.5). Both are
 * below what the arm's motors carry at full reach (a 25 N m shoulder at 0.5 m, less the arm's own 2.7 kg at 0.22 m:
 * about 3.9 kg), so the grasp, not the arm, is the limit.
 */
export const G1 = Object.freeze({
    device: 'unitree-g1-dex3',
    feet: ['left_ankle_roll_link', 'right_ankle_roll_link'],
    balance: { com_mm: [20, 0] },
    stance: {
        left_hip_pitch_joint: -0.1, left_knee_joint: 0.3, left_ankle_pitch_joint: -0.2, right_hip_pitch_joint: -0.1, right_knee_joint: 0.3, right_ankle_pitch_joint: -0.2,
        left_shoulder_pitch_joint: 0.2, left_shoulder_roll_joint: 0.2, left_elbow_joint: 1.0, right_shoulder_pitch_joint: 0.2, right_shoulder_roll_joint: -0.2, right_elbow_joint: 1.0,
    },
    /** The shoulder's pitch joint in the robot's frame (m) standing at the stance: its feet's midpoint on the floor. */
    shoulder: { right: [-0.01, -0.10, 1.065], left: [-0.01, 0.10, 1.065] },
    reach_m: 0.47,
    /** Two palms pressing a part's sides reach less far: each arm turned inward, its hand 120 mm or more to the side. */
    palms_reach_m: 0.44,
    grip: { n: 12, max_n: 16, mu: 1.0 },
    press: { n: 25, max_n: 40, mu: 0.6 },
    safety: 1.5,
    /** A pinch spans at most this across its thumb and fingers (m), and a two-palm press at most this between its palms. */
    pinch_span_m: [0.02, 0.055],
    palms_span_m: [0.12, 0.42],
});
const G = 9.81;
/** The heaviest part a pinch or two palms hold with the profile's margin (kg). */
export const payloadKg = kind => kind === 'pinch' ? 2 * G1.grip.max_n * G1.grip.mu / (G * G1.safety) : 2 * G1.press.max_n * G1.press.mu / (G * G1.safety);

/** A hand's link axes for a palm direction and a finger direction (world unit vectors): `axes` of a hand goal. */
export function handAxes(side, { palm, fingers }) {
    return { x: fingers, y: side === 'right' ? palm : palm.map(v => -v) };
}
/** The hands of a program: each its link, its pad point, its open and closed shapes and its grip. */
export function programHands() {
    // guard_n: the force from something a hand was not asked to press past which its arm stops pushing into it. A hand
    // at the chest's height that pushes 30 N tips the G1 back (30 N m about its soles, 9 cm of its centre of mass); 15 N
    // is what a door's leaf or a drawer takes, and a margin the balance keeps
    const h = side => ({ link: `${side}_wrist_yaw_link`, point_mm: point(side, 'pad'), grip_n: G1.grip.n, grip_max_n: G1.grip.max_n, guard_n: 15, open: shape(side, 'open'), close: shape(side, 'close') });
    return { right: h('right'), left: h('left') };
}

// ── the station as the compiler sees it ─────────────────────────────────────────────────────────────────────────────
/**
 * A body's box: its centre (m), half sizes (m) and its turn about z, from a scene body (sim.js: `shape` a box, or hulls
 * whose bounds are taken) and its `rot`.
 */
export function boxOf(b) {
    const yaw = b.rot ? 2 * Math.atan2(b.rot[2], b.rot[3]) : 0;
    if (b.shape?.type === 'box')
        return { at: b.at, half: [b.shape.hx, b.shape.hy, b.shape.hz], yaw };
    const pts = b.shape?.type === 'hulls' ? b.shape.pieces.flat() : b.shape?.type === 'hull' ? b.shape.points : null;
    if (!pts)
        throw Error(`body ${b.id}: its shape (${b.shape?.type}) has no box the skills can grasp`);
    const lo = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])));
    return { at: add(b.at, lo.map((v, k) => (v + hi[k]) / 2)), half: lo.map((v, k) => (hi[k] - v) / 2), yaw };
}

/**
 * A pinch on a box from above (pure): the box axis the fingers point along (the one whose span fits between thumb and
 * fingers and turns the hand least from the way its arm reaches, from `shoulder` to the part, or else from the robot's forward), the hand's axes, and where the pad goes (in the
 * part's frame, mm: down to 15 mm under its top, so the fingers wrap its sides and the palm stays above it).
 */
export function pinchGrasp(box, side, robotYaw = 0, { massKg = 0, shoulder = null } = {}) {
    const [lo, hi] = G1.pinch_span_m, out = [];
    for (const k of [0, 1]) {
        const span = 2 * box.half[k];
        if (span < lo || span > hi)
            continue;
        for (const s of [1, -1]) {
            const ax = rotZ(box.yaw + (k ? Math.PI / 2 : 0), [s, 0, 0]);
            // how far the fingers turn from the way the arm reaches (from its shoulder to the part: a shaft 0.3 m to the
            // right hand's side pinched with the fingers turned in put the wrist's yaw at its end, 40 mm short), or
            // from the robot's forward; and, for each hand, toward its own side is worse
            const d = shoulder ? [box.at[0] - shoulder[0], box.at[1] - shoulder[1]] : null, dn = d ? Math.hypot(d[0], d[1]) : 0;
            const fwd = dn > 0.05 ? [d[0] / dn, d[1] / dn] : rotZ(robotYaw, [1, 0, 0]), cos = ax[0] * fwd[0] + ax[1] * fwd[1];
            const lateral = rotZ(robotYaw, [0, side === 'right' ? -1 : 1, 0]), out_ = ax[0] * lateral[0] + ax[1] * lateral[1];
            out.push({ axis: k, fingers: ax.map(v => round(v, 1e6)), cost: (1 - cos) + Math.max(0, out_) });
        }
    }
    if (!out.length)
        return { error: `no side of it is ${lo * 1000} to ${hi * 1000} mm across for a pinch (it is ${round(2000 * box.half[0])} x ${round(2000 * box.half[1])} mm)` };
    const best = out.sort((a, b) => a.cost - b.cost)[0];
    const fingers = best.fingers;
    // the pad 22 mm under the part's top, along the hand by the part's span (its far face under the hooked fingers'
    // tips), the fingers pitched down PINCH_PITCH_DEG
    const span = 2 * box.half[best.axis], c = Math.cos(PINCH_PITCH_DEG * RAD), sn = Math.sin(PINCH_PITCH_DEG * RAD);
    const pitched = fingers.map((v, k) => round(c * v + sn * [0, 0, -1][k], 1e6)), palm = [0, 0, -1].map((v, k) => round(c * v - sn * fingers[k], 1e6));
    // the far face's width across the hand: both fingers on it, or the thumb and the index on its middle (FINGER_Z_MM),
    // the middle finger hooked out of the way when the part weighs no more than one finger holds against the thumb (half
    // a pinch's payload), else closed beside it
    const face = 2 * box.half[1 - best.axis] * 1000, across = face >= 2 * FINGER_Z_MM + FINGER_PAD_MM ? 0 : FINGER_Z_MM / 2;
    const free = across && massKg <= payloadKg('pinch') / 2 ? 'middle' : null;
    return { fingers, axes: handAxes(side, { palm, fingers: pitched }), at_mm: [0, 0, round(box.half[2] * 1000 - 22)], span_m: span, point_mm: [round(PINCH_FAR_MM - span * 500), POINTS.pad[1], across], ...(free ? { free } : {}) };
}

/** How far out from its face each palm starts before a two-palm press closes (m). */
const PALMS_OUT = 0.06;
/**
 * How far above the part's mass centre two palms press (mm). One pad a palm is one contact a palm, and a part turns about
 * the line between two point contacts as freely as their torsional friction lets it: pressed through its mass centre a
 * tote ratcheted 17 to 49 degrees about that line in a quarter turn and a 1.2 m walk (MuJoCo, 2026-11-21); pressed a
 * little above, its weight pulls it back toward level. On Rapier (2026-11-21, the four two-palm carries at seeds 1 to 3,
 * 12 trials a height) the part was lost in the first turn or walk at 40 mm every time; it rocked about the line 5 to 16
 * degrees and rolled 8 to 12 about the robot's forward axis as the hands rose and fell with the gait, more the higher
 * the press. 10 mm carried 5 of 12 to their place (20 mm 4, 0 mm 3, -20 mm 1).
 */
const PRESS_ABOVE_MM = 10;
/** How far short of a button's face the fingertip stops before a press by force (mm; the push skill). */
const PRESS_STANDOFF_MM = 50;
/**
 * Two palms on a box (pure): the box axis they press across (the one nearest the robot's side to side, whose span fits
 * between the palms), and each palm's place on the part (mm, the part's frame), PALMS_OUT from its face before the press
 * closes. pick_both moves the palms' places to just above the part's mass centre (PRESS_ABOVE_MM).
 */
export function palmsGrasp(box, robotYaw = 0) {
    const [lo, hi] = G1.palms_span_m;
    const lat = rotZ(robotYaw, [0, 1, 0]);
    const cands = [0, 1].map(k => ({ k, along: rotZ(box.yaw + (k ? Math.PI / 2 : 0), [1, 0, 0]), span: 2 * box.half[k] })).filter(c => c.span >= lo && c.span <= hi);
    if (!cands.length)
        return { error: `no side of it is ${lo * 1000} to ${hi * 1000} mm across for two palms (it is ${round(2000 * box.half[0])} x ${round(2000 * box.half[1])} mm)` };
    const c = cands.sort((a, b) => Math.abs(b.along[0] * lat[0] + b.along[1] * lat[1]) - Math.abs(a.along[0] * lat[0] + a.along[1] * lat[1]))[0];
    // the part's own axis along which the palms press, signed so the left palm is on its +side
    const sgn = Math.sign(c.along[0] * lat[0] + c.along[1] * lat[1]) || 1, half = c.span / 2;
    const local = k => (c.k === 0 ? [k, 0, 0] : [0, k, 0]);
    const off = d => local(sgn * d).map(v => round(v * 1000));
    const axis = local(sgn).map(v => round(v, 1e6));
    return { axis, span_m: c.span, left_mm: off(half + PALMS_OUT), right_mm: off(-(half + PALMS_OUT)), left_touch_mm: off(half), right_touch_mm: off(-half), sideways: rotZ(box.yaw, axis).map(v => round(v, 1e6)) };
}

/**
 * A body's mass centre from its origin, its scene `at` (mm, its own frame): its pieces' centres weighed by their volumes, as the
 * physics shares its mass (a box: its centre).
 */
export function massCentreMm(b) {
    if (b.shape?.type !== 'hulls')
        return [0, 0, 0];
    let v = 0;
    const c = [0, 0, 0];
    for (const p of b.shape.pieces) {
        const lo = [0, 1, 2].map(k => Math.min(...p.map(q => q[k]))), hi = [0, 1, 2].map(k => Math.max(...p.map(q => q[k])));
        const vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]);
        v += vol;
        for (let k = 0; k < 3; k++)
            c[k] += vol * (lo[k] + hi[k]) / 2;
    }
    return c.map(s => round(s / v * 1000));
}
/** Where the shoulder of a hand is for a robot standing at `pose` ({ at: [x, y], yaw }), in the world (m). */
export function shoulderAt(pose, side) {
    const s = G1.shoulder[side];
    return add([pose.at[0], pose.at[1], 0], rotZ(pose.yaw, s));
}
/** How far a point is from a hand's shoulder (m), and whether the arm reaches it. */
export function reachOf(pose, side, p) {
    const d = norm(sub(p, shoulderAt(pose, side)));
    return { d: round(d, 1000), ok: d <= G1.reach_m };
}
/** How far a point is past the robot's middle toward the other hand's side, seen from a pose (m). */
export function acrossOf(pose, side, p) {
    const dx = p[0] - pose.at[0], dy = p[1] - pose.at[1], y = -Math.sin(pose.yaw) * dx + Math.cos(pose.yaw) * dy;
    return Math.max(0, side === 'left' ? -y : y);
}
/** How far past the robot's middle a hand works (m): further across, its shoulder's roll is at its end. */
export const ACROSS_M = 0.12;
/**
 * The hand that reaches a point better from a pose (the nearer shoulder), or the one a skill names.
 */
export function handFor(pose, p, named) {
    if (named && named !== 'auto')
        return named;
    return reachOf(pose, 'right', p).d <= reachOf(pose, 'left', p).d ? 'right' : 'left';
}
/**
 * A place to stand to work a point with a hand (pure): `standoff` m from it along the direction the robot faces, the
 * hand's shoulder in line with it. → { at: [x, y], yaw }.
 */
export function standFor(p, yaw, side, standoff = 0.42) {
    const s = G1.shoulder[side];
    const back = rotZ(yaw, [standoff, s[1], 0]);
    return { at: [round(p[0] - back[0], 1000), round(p[1] - back[1], 1000)], yaw };
}

// ── where to stand ──────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What of the G1 a stand keeps clear of the station (the robot's frame, m, the feet's midpoint at the origin): its
 * toes 0.125 m ahead, its heels 0.10 m behind, its hips, knees and the hands hanging at the stance 0.20 m to each side,
 * up to its head. Measured on delivery (docs/next/factories.md § the walk's arrival): a stand 0.15 m from a shelf has its
 * toes 25 mm from it. `front`: how far ahead it is from a height up (the top of each band, m, and its front): the toes
 * below 0.15 m, the knees and the hips' motors 0.105 up to 0.6 m, the pelvis and the torso 0.09 above (the definition's
 * hulls at the stance: 0.103 at the hips' yaw motors, 0.085 at their roll motors, 0.07 at the torso). Something that
 * stands clear of the floor (a table's top, a flow bed's high end) is kept clear of the body from its own bottom up, and
 * the toes go under it: a flow bed's high end 0.55 m up kept every stand that reached the place 0.02 m too far off.
 */
export const BODY = Object.freeze({ x: [-0.10, 0.125], y: [-0.20, 0.20], z: 1.35, front: Object.freeze([[0.15, 0.125], [0.6, 0.105], [Infinity, 0.09]]) });
/** How far ahead of the feet's middle the body is from a height up (m): BODY.front's band at that height. */
const frontFrom = z => BODY.front.find(([top]) => z < top)[1];
/**
 * How far a stand keeps its body from what stands on the floor (m), and how far past the stand a walk may come in along
 * its way. Since the walking policy walks at its command (2026-11-21), a walk ends 64 mm from its place (median),
 * 114 mm at the 90th percentile, over the 20 tasks at seeds 1 to 6 (before, 95 and 304; docs/next/factories.md § the
 * walk's arrival). STAND_CLEAR all round is a must; OVERSHOOT along the walk's way is preferred (a stand the walk
 * reaches across the shelf's face rather than into it).
 */
export const STAND_CLEAR = 0.06, OVERSHOOT = 0.115;
/** How far from the shoulder a hand works best (m): well inside the reach, the arm not stretched. */
const COMFORT_M = 0.36;
/**
 * How far to the side of its heading a stand has what it works, seen from the hand's shoulder (rad): the robot faces it.
 * part-transfer's stand, which passed 3 of 3, had its place 34 degrees off.
 */
const MAX_OFF = 50 * RAD;
/** The rectangle a body covers on the floor at a pose, grown by `grow` m (its corners, world m). */
const footprint = (pose, grow = 0, ahead = 0, x1 = BODY.x[1]) => {
    const [x0] = BODY.x, [y0, y1] = BODY.y;
    return [[x0 - grow, y0 - grow], [x1 + grow + ahead, y0 - grow], [x1 + grow + ahead, y1 + grow], [x0 - grow, y1 + grow]]
        .map(([x, y]) => rotZ(pose.yaw, [x, y, 0])).map(([x, y]) => [pose.at[0] + x, pose.at[1] + y]);
};
const corners = box => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => rotZ(box.yaw, [sx * box.half[0], sy * box.half[1], 0])).map(([x, y]) => [box.at[0] + x, box.at[1] + y]);
/** Do two convex polygons on the floor overlap (separating axes)? */
const overlap = (a, b) => {
    for (const poly of [a, b])
        for (let i = 0; i < poly.length; i++) {
            const p = poly[i], q = poly[(i + 1) % poly.length], n = [q[1] - p[1], p[0] - q[0]];
            const span = ps => ps.map(r => r[0] * n[0] + r[1] * n[1]);
            const sa = span(a), sb = span(b);
            if (Math.max(...sa) <= Math.min(...sb) || Math.max(...sb) <= Math.min(...sa))
                return false;
        }
    return true;
};
/** The boxes a standing body meets: those between the floor (above a mat) and its head. */
const standing = obstacles => obstacles.filter(o => o.at[2] + o.half[2] > 0.02 && o.at[2] - o.half[2] < BODY.z).map(o => ({ ...o, poly: corners(o) }));
/** The first box a body at a pose meets (its id, or true), grown by `grow` and reaching `ahead` m further forward. */
export function standHits(pose, obstacles, grow = STAND_CLEAR, ahead = 0) {
    for (const o of obstacles[0]?.poly ? obstacles : standing(obstacles))
        if (overlap(footprint(pose, grow, ahead, frontFrom(o.at[2] - o.half[2])), o.poly))
            return o.id ?? true;
    return null;
}
/**
 * A stand to work a point from (pure): one from which `reaches(pose)` holds, clear of the obstacles by STAND_CLEAR.
 * The candidates: facing the point with the hand's shoulder in line with it (`side`), or the point between both
 * shoulders (`both`), at every 15 degrees around it (and straight at it from where the robot stands), every 5 mm out;
 * and the same places around it at the robot's own heading, the point no more than MAX_OFF to the side of the heading
 * from the shoulder. Of those, the one of least cost:
 * the hand's distance from COMFORT_M, the walk's length, the turn, how far the point is off the shoulder's heading, and
 * what the walking policy does to a stand near something (measured on part-transfer and recovery, 2026-11-21: the
 * executor turns as it walks, and a turn beside a station swung a hip into it; a walk with a sideways part drifts
 * forward, and a hip met the bench it walked along): a walk that comes in OVERSHOOT long along its way, or drifts
 * OVERSHOOT ahead, into something, and a way to it that meets something. `also(pose)`: what this stand would also reach
 * (the move's place, so one stand serves both).
 * → { at: [x, y], yaw } or { error } that says why none is.
 */
export function standToWork(p, { side = 'right', both = false, reaches, also = null, from, obstacles }) {
    const obs = standing(obstacles), sh = G1.shoulder[side], dz = p[2] - sh[2];
    const limit = (both ? G1.palms_reach_m : G1.reach_m) - 0.015;
    if (Math.abs(dz) >= limit)
        return { error: `it is ${round(Math.abs(dz), 1000)} m ${dz < 0 ? 'below' : 'above'} the shoulder, which stands ${sh[2]} m up, and the arm reaches ${round(limit + 0.015, 1000)} m: no stand reaches it` };
    const hmax = Math.sqrt(limit * limit - dz * dz), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const angles = [...Array.from({ length: 24 }, (_, i) => i * 15 * RAD), Math.atan2(p[1] - from.at[1], p[0] - from.at[0])].map(a => round(wrap(a), 1e6));
    const poses = [];
    for (const yaw of angles)
        for (let h = 0.16; h <= hmax + 1e-9; h += 0.005) {
            // facing it from this side
            if (both) {
                const back = rotZ(yaw, [h + sh[0], 0, 0]);
                poses.push({ at: [round(p[0] - back[0], 1000), round(p[1] - back[1], 1000)], yaw });
            }
            else
                poses.push(standFor(p, yaw, side, h));
            // at the robot's heading, the shoulder h from it this side
            const s0 = rotZ(from.yaw, both ? [sh[0], 0, 0] : sh), off = rotZ(yaw, [h, 0, 0]);
            poses.push({ at: [round(p[0] - off[0] - s0[0], 1000), round(p[1] - off[1] - s0[1], 1000)], yaw: from.yaw });
        }
    let best = null, reached = 0;
    const hits = new Map();
    for (const pose of poses) {
        if (!reaches(pose))
            continue;
        reached++;
        const hit = standHits(pose, obs);
        if (hit) {
            hits.set(hit, (hits.get(hit) ?? 0) + 1);
            continue;
        }
        const way = [pose.at[0] - from.at[0], pose.at[1] - from.at[1]], len = Math.hypot(...way);
        const turn = Math.abs(wrap(pose.yaw - from.yaw));
        const shp = both ? shoulderAt(pose, 'right').map((v, k) => (v + shoulderAt(pose, 'left')[k]) / 2) : shoulderAt(pose, side), d = norm(sub(p, shp)), off = Math.abs(wrap(Math.atan2(p[1] - shp[1], p[0] - shp[0]) - pose.yaw));
        if (off > MAX_OFF)
            continue;
        let cost = 2 * Math.abs(d - COMFORT_M) + 0.3 * len + 0.4 * turn + 0.3 * off - (also?.(pose) ? 0.5 : 0);
        if (best && cost >= best.cost)
            continue;
        const dir = len > 1e-6 ? way.map(v => v / len) : [Math.cos(pose.yaw), Math.sin(pose.yaw)], fwd = [Math.cos(pose.yaw), Math.sin(pose.yaw)];
        const past = d_ => standHits({ at: [pose.at[0] + d_[0] * OVERSHOOT, pose.at[1] + d_[1] * OVERSHOOT], yaw: pose.yaw }, obs, 0.02);
        cost += (len > 0.05 && past(dir) ? 1 : 0) + (len > 0.05 && past(fwd) ? 1 : 0);
        // the way to it, the body turning from the robot's heading to the stand's in its first half
        let blocked = null;
        for (let s = 0.1; s < len - 0.05 && !blocked; s += 0.05)
            blocked = standHits({ at: [from.at[0] + dir[0] * s, from.at[1] + dir[1] * s], yaw: from.yaw + wrap(pose.yaw - from.yaw) * Math.min(1, 2 * s / len) }, obs, 0);
        // the walking policy walks its way straight: a way through something is taken only when no stand has a clear
        // one (Factory D: a stand across the replenishment table, its way through the table, won over one turned about
        // on the table's near side)
        cost += blocked ? 10 : 0;
        if (!best || cost < best.cost - 1e-9)
            best = { cost, pose };
    }
    if (best)
        return best.pose;
    if (!reached)
        return { error: `no stand facing it reaches it` };
    return { error: `every stand that reaches it is within ${STAND_CLEAR} m of ${[...hits.keys()].join(', ')}` };
}

// ── the compiler ────────────────────────────────────────────────────────────────────────────────────────────────────
export const SKILLS = Object.freeze(['walk', 'turn', 'pick', 'pick_both', 'place', 'place_both', 'push', 'wait', 'take', 'give', 'home', 'branch']);
const SKILL_FIELDS = {
    walk: ['to', 'heading_deg'], turn: ['heading_deg'], pick: ['part', 'hand', 'at_mm'], take: ['part', 'hand', 'at_mm', 'from', 'until'], pick_both: ['part'],
    place: ['part', 'at', 'hand', 'release'], place_both: ['part', 'at'], push: ['affordance', 'hand'],
    wait: ['machine', 'state', 'signal', 'eq', 'wait_s', 'clear', 'ahead_s', 'robot', 'step', 'mover'], give: ['part', 'until'], home: ['hand'],
};
/** Where each hand's pad is at the stance, in the robot's frame (m): what a plan's first move starts from. */
const STANCE_PAD = { right: [0.06, -0.27, 0.62], left: [0.06, 0.27, 0.62] };
/** Where a hand carries a part through a walk (the robot's frame, m; y toward the hand's side). */
const CARRY = [0.26, 0.20, 0.95];
/**
 * Where two palms carry a part through a walk (the robot's frame, m): its near face this far ahead of the feet's middle,
 * at the height it was lifted to. Held out where it was picked (its centre 0.35 m ahead), the part and the arms leaned
 * the walking G1 15 degrees forward.
 */
const CARRY_BOTH_FACE = 0.10;
/** The hand's speed along a straight move (m/s) and the shortest a move takes (s). */
const SPEED = 0.2, MIN_S = 0.5;
/** A two-palm press that goes on through a step (its hands' goals change, the squeeze does not end). */
const pressOf = part => (part ? { press: { body: part, n: G1.press.n, max_n: G1.press.max_n } } : {});
/** How far above an obstacle a hand passes, and how far beyond its own reach a part it carries hangs below its pad. */
const CLEAR = 0.08;

/** How far (m) a hand keeps from what it passes: across (its fingers and wrist about its point) and up or down. */
const HAND_R = 0.05, HAND_Z = 0.03;
/**
 * Does a hand's point, carrying a part that hangs `hangs` m below it, touch a box on its way from a to b (pure)? Each
 * box grown by the hand's reach about its point; the samples within 70 mm of either end are not checked (a hand comes
 * to rest on or beside what it works).
 */
export function segmentHits(a, b, boxes, hangs = 0, knuckles = []) {
    const L = norm(sub(b, a)), n = Math.max(1, Math.ceil(L / 0.02));
    const inside = (p, box, below) => {
        const d = rotZ(-box.yaw, [p[0] - box.at[0], p[1] - box.at[1], 0]), dz = p[2] - box.at[2];
        return Math.abs(d[0]) <= box.half[0] + HAND_R && Math.abs(d[1]) <= box.half[1] + HAND_R && dz <= box.half[2] + HAND_Z + below && dz >= -box.half[2] - HAND_Z;
    };
    for (let i = 0; i <= n; i++) {
        const u = i / n, p = add(a, sub(b, a).map(v => v * u));
        if (L * u < 0.07 || L * (1 - u) < 0.07)
            continue;
        for (const box of boxes) {
            if (inside(p, box, hangs) || knuckles.some(k => inside(add(p, k), box, 0)))
                return box.id ?? true;
        }
    }
    return null;
}
/**
 * Where a pinching hand's knuckles are from its pad (the robot's frame, m; the right hand's, the left's mirrored): ahead
 * of the pad, outboard and above it, where the hooked-out middle finger's root stands. Carrying a blank from the infeed
 * in front of the mill's pillar to its window, a route checked at the pad alone passed 50 mm from the pillar, the middle
 * finger's root met the door's guide at 101 N, and the arm shoved the robot 0.3 m back (cnc-tending, seed 6).
 */
export const PINCH_KNUCKLE = [0.065, -0.045, 0.06];
/**
 * Where the open pinch's hooked fingertips hang from its pad (m): ahead along the fingers and under it (the Dex3-1's
 * open shape: 55 to 60 mm under the pad, 50 mm ahead of it), and the part's top they must stay over.
 */
const OPEN_TIPS = { ahead: 0.05, under: 0.06, clear: 0.005 };
/** How high over its `above` a pick comes in, when its way there would sweep the open fingers across the part (m). */
const PICK_HIGH = 0.06;
/**
 * Does a support reach out under where a pinch's hooked open fingertips come down beyond the part's far face (pure)?
 * The tips land 20 to 35 mm beyond the pad along the fingers and OPEN_TIPS.under under it; a body whose top stands over
 * that, within the part's width across the fingers, is in their way (a nest post 15 mm wider than an 80 mm part is not:
 * its top is under the tips). A part taken from someone's hands is always over what holds it out (a person's held-out
 * hands, a robot's deck): a take opens over a ledge.
 */
export function supportUnderTips(pad, fingers, box, boxes) {
    const tipZ = pad[2] - OPEN_TIPS.under, across = [-fingers[1], fingers[0]];
    const w = Math.min(box.half[0], box.half[1]);
    for (const b of boxes) {
        // what the part stands on (its top at the part's bottom), standing over where the tips come down
        const top = b.at[2] + b.half[2];
        if (top <= tipZ + 0.003 || Math.abs(top - (box.at[2] - box.half[2])) > 0.01)
            continue;
        for (const a of [0.02, 0.035])
            for (const c of [-w, 0, w]) {
                const q = [pad[0] + fingers[0] * a + across[0] * c, pad[1] + fingers[1] * a + across[1] * c];
                const d = rotZ(-(b.yaw ?? 0), [q[0] - b.at[0], q[1] - b.at[1], 0]);
                if (Math.abs(d[0]) <= b.half[0] && Math.abs(d[1]) <= b.half[1])
                    return true;
            }
    }
    return false;
}
/**
 * Does a pinch's open hand, its pad going straight from `from` to `to`, sweep its hooked fingertips (and their middle)
 * through the part's box grown by OPEN_TIPS.clear (pure)? The last 15 mm are not checked: the hand comes to rest over it.
 */
export function fingersSweep(from, to, box, fingers) {
    const L = norm(sub(to, from)), n = Math.max(1, Math.ceil(L / 0.01));
    const pts = [[OPEN_TIPS.ahead, -OPEN_TIPS.under], [OPEN_TIPS.ahead / 2, -OPEN_TIPS.under / 2]].map(([a, z]) => [fingers[0] * a, fingers[1] * a, z]);
    for (let i = 0; i <= n; i++) {
        const u = i / n;
        if (L * (1 - u) < 0.015)
            break;
        const p = add(from, sub(to, from).map(v => v * u));
        for (const o of pts) {
            const q = add(p, o), d = rotZ(-box.yaw, [q[0] - box.at[0], q[1] - box.at[1], 0]);
            if (Math.abs(d[0]) <= box.half[0] + OPEN_TIPS.clear && Math.abs(d[1]) <= box.half[1] + OPEN_TIPS.clear && q[2] <= box.at[2] + box.half[2] && q[2] >= box.at[2] - box.half[2])
                return true;
        }
    }
    return false;
}
/**
 * The points a hand passes on its way from `from` to `to` (world, m), the end not included (pure): the first route of
 * these that touches no box: straight; up to a travel height, across and down; down or up to the end's height, then
 * across; in from a point 150 mm short of the end toward the robot (`back`, a unit vector), as into a machine's
 * opening; out toward the robot at its own height first, then up, across and down. → { via:
 * [[x, y, z]], hit } (hit: the box every route touched, when none is clear; the straight route is then taken).
 */
export function routeHand(from, to, boxes, { hangs = 0, back = [-1, 0, 0], rise = false, knuckles = [] } = {}) {
    const clear = pts => { for (let i = 0; i + 1 < pts.length; i++) { const h = segmentHits(pts[i], pts[i + 1], boxes, hangs, knuckles); if (h) return h; } return null; };
    // the travel height: over what is low enough to pass over and lies near the straight line between the ends
    const near = b => [0, 0.25, 0.5, 0.75, 1].some(u => {
        const p = [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u];
        const d = rotZ(-b.yaw, [p[0] - b.at[0], p[1] - b.at[1], 0]);
        return Math.abs(d[0]) <= b.half[0] + 0.15 && Math.abs(d[1]) <= b.half[1] + 0.15;
    });
    const lowTops = z => Math.max(z, ...boxes.filter(b => b.at[2] + b.half[2] <= z + 0.25 && near(b)).map(b => b.at[2] + b.half[2] + HAND_Z + hangs + 0.03));
    const zt = lowTops(Math.max(from[2], to[2]));
    const out = add(from, back.map(v => v * 0.15)), pre = add(to, back.map(v => v * 0.15)), short = add(to, back.map(v => v * 0.10));
    const routes = [
        [],
        [[from[0], from[1], zt], [to[0], to[1], zt]],
        [[from[0], from[1], to[2]]],
        [[to[0], to[1], from[2]]],
        // into a place from in front of it (through a machine's opening): to a point short of it at its height first,
        // 100 mm short when that is clear (150 mm short of a vise 0.36 m in front of the shoulder, the arm carrying a
        // part ran to its stops and swung), else 150 mm
        [short],
        [pre],
        [[from[0], from[1], zt], [pre[0], pre[1], zt], pre],
        [[pre[0], pre[1], from[2]], pre],
        // out of a place (a machine's opening) toward the robot first
        [out, [out[0], out[1], zt], [to[0], to[1], zt]],
        [out, [out[0], out[1], to[2]]],
        [out, pre],
    ];
    // `rise`: the hand goes to the end's height where it is first (it comes to a handle level, its arm under it)
    if (rise)
        routes.unshift(routes.splice(2, 1)[0]);
    let hit = null;
    for (const r of routes) {
        const via = r.filter((p, i) => norm(sub(p, i ? r[i - 1] : from)) > 0.02 && norm(sub(p, to)) > 0.02);
        const h = clear([from, ...via, to]);
        if (!h)
            return { via, hit: null };
        hit ??= h;
    }
    return { via: [], hit };
}

/**
 * A plan's program (pure). `station`: { bodies: [scene body], affordances: { <id>: affordance }, places: { <id>: [x,
 * y, z] }, machines: [id] }; `robot`: { unit, at: [x, y] (m), yaw (rad) } where it starts; `allowed`: the task's
 * skills. → { program, steps, problems: [sentence] }. A plan with problems has no program.
 */
export function compilePlan(plan, { station, robot, allowed = SKILLS, hz = 500 }) {
    const problems = [], steps = [];
    const bodyList = station.bodies ?? [], bodies = new Map(bodyList.map(b => [b.id, b]));
    const pose = { at: [...robot.at], yaw: robot.yaw ?? 0 };
    const held = { right: null, left: null }, both = { part: null };
    const free = { right: null, left: null }; // the finger a pinch leaves hooked beside its part (pinchGrasp)
    let carried = false; // a part two palms hold is at the chest (CARRY_BOTH_FACE)
    // where each hand's point is (world, m) after the steps so far, and where each part is
    const toWorld = p => add([pose.at[0], pose.at[1], 0], rotZ(pose.yaw, p));
    const hand = { right: toWorld(STANCE_PAD.right), left: toWorld(STANCE_PAD.left) };
    const partAt = new Map(bodyList.map(b => [b.id, boxOf(b)]));
    const shift = new Map(); // how far each mechanism moved on its joint (m): a door lifted, a drawer pulled
    const notes = [];
    let k = 0, sub_ = 0;
    const step = (what, s) => steps.push({ id: `${String(k + 1).padStart(2, '0')}.${String(++sub_).padStart(2, '0')}-${what}`, ...s });
    const where = x => `skill ${k + 1} (${x.skill})`;
    const dur = (a, b) => Math.max(MIN_S, round(norm(sub(b, a)) / SPEED, 10));
    const hangOf = side => {
        const p = held[side] ?? both.part;
        if (!p)
            return 0;
        const bx = partAt.get(p);
        return both.part ? bx.half[2] : 2 * bx.half[2] - 0.015;
    };
    const heldIds = () => [held.right, held.left, both.part].filter(Boolean);
    /**
     * The steps that move a hand from where it is to `to` (world, m): up to the travel height, across, and down. `goal`
     * is the last step's goal (a body-relative goal, read where the body is when the step starts), `extra` what the last
     * step adds (axes, a point, its holds).
     */
    // what a hand must pass by: every body where the steps so far have left it (a lifted door, a moved part)
    // (a placed machine's frame, a fixed body of several pieces, is each of its pieces: its window is no obstacle)
    const obstacles = skip => bodyList.filter(b => !skip.includes(b.id)).flatMap(b => {
        if (b.type === 'fixed' && b.unit && b.shape?.type === 'hulls')
            return b.shape.pieces.map(pc => ({ id: b.id, ...boxOf({ ...b, shape: { type: 'hull', points: pc } }) }));
        const bx = partAt.get(b.id), s = shift.get(b.id);
        return [{ id: b.id, ...bx, at: s ? add(bx.at, s) : bx.at }];
    });
    const travel = (side, to, goal, extra = {}, name = 'move', opts = {}) => {
        const from = hand[side], hangs = hangOf(side), skip = [...heldIds(), ...(opts.skip ?? [])];
        // a hand that pinches a part carries its knuckles ahead of the pad (PINCH_KNUCKLE)
        const knuckles = held[side] ? [rotZ(pose.yaw, side === 'right' ? PINCH_KNUCKLE : [PINCH_KNUCKLE[0], -PINCH_KNUCKLE[1], PINCH_KNUCKLE[2]])] : [];
        const boxes = [...obstacles(skip), ...(opts.also ?? [])], how = { hangs, back: rotZ(pose.yaw, [-1, 0, 0]), rise: !!opts.rise, knuckles };
        let { via, hit } = routeHand(from, to, boxes, how);
        // an open pinch's hooked fingertips hang under and ahead of its pad: a last leg that sweeps them across the part
        // it goes to comes down onto it from over it instead (inspection: from the gauge's button the tips swept part-b
        // over against the gauge's arm, and it lay there tipped 49 degrees)
        if (opts.sweep && fingersSweep(via.at(-1) ?? from, to, opts.sweep.box, opts.sweep.fingers)) {
            const high = add(to, [0, 0, PICK_HIGH]), r = routeHand(from, high, boxes, how);
            via = [...r.via, high];
            hit = r.hit;
        }
        if (hit)
            notes.push(`skill ${k + 1}: the ${side} hand's way to [${to.map(v => round(v, 1000))}] passes ${hit}`);
        const holds = holdsNow(held, both);
        const first = { ...extra };
        delete first.holds;
        let at = from;
        via.forEach((p, i) => {
            step(`${name}-via`, { dur: dur(at, p), [side]: { to: { at_mm: p.map(v => round(v * 1000)) }, ...(i === 0 ? first : {}) }, ...holds });
            at = p;
        });
        step(name, { dur: Math.max(dur(at, to), opts.min_s ?? 0), [side]: { to: goal, ...(via.length ? Object.fromEntries(Object.entries(extra).filter(([f]) => f === 'axes')) : first) }, ...(extra.holds ? { holds: extra.holds } : holds) });
        // a part the hand holds goes with it (a place's reach is from where the hand holds the part)
        if (held[side])
            partAt.set(held[side], { ...partAt.get(held[side]), at: add(partAt.get(held[side]).at, sub(to, from)) });
        hand[side] = to;
    };
    const bodyBox = (x, name) => {
        const b = bodies.get(name);
        if (!b) {
            problems.push(`${where(x)}: ${name} is no body of the station`);
            return null;
        }
        return { b, box: partAt.get(name) };
    };
    const placeOf = (x, at) => {
        if (Array.isArray(at) && at.length === 3 && at.every(finite))
            return at;
        const p = station.places?.[at];
        if (p)
            return p;
        problems.push(`${where(x)}: at is [x, y, z] (m) or a place of the station (${Object.keys(station.places ?? {}).join(', ') || 'none'}), not ${JSON.stringify(at)}`);
        return null;
    };
    const reach = (x, side, p, what, limit = G1.reach_m) => {
        const r = reachOf(pose, side, p);
        if (r.d > limit)
            problems.push(`${where(x)}: ${what} is ${r.d} m from the ${side} shoulder standing at [${pose.at.map(v => round(v, 100))}] heading ${round(pose.yaw / RAD)} deg; the arm reaches ${limit} m${limit === G1.palms_reach_m ? ' with two palms' : ''}: walk nearer first`);
    };
    const regrasp = {};
    const stays = { right: null, left: null }; // a hand that holds a mechanism after its push, and the steps that let it go
    const letGo = side => { if (stays[side]) { const f = stays[side]; stays[side] = null; f(); } };
    const one = x => {
        if (x?.skill === 'branch') {
            // a branch on a machine's signal, decided when the run reaches it: the then-skills, or the else-skills
            const c = x.if ?? {};
            if (!(typeof c.machine === 'string' && typeof c.signal === 'string')) {
                problems.push(`${where(x)}: if is { machine, signal, eq? }`);
                return;
            }
            const decide = { id: null }, join = { id: null };
            step('branch', { dur: 0.2, goto: { if: { machine: c.machine, signal: c.signal, eq: !(c.eq ?? true) }, to: decide } });
            const before = snapshot();
            (x.then ?? []).forEach(one);
            const after = snapshot();
            step('branch-join', { dur: 0.2, goto: { to: join } });
            restore(before);
            const elseAt = steps.length;
            (x.else ?? []).forEach(one);
            step('branch-joined', { dur: 0.2 });
            decide.id = steps[elseAt].id;
            join.id = steps.at(-1).id;
            restore(after);
            return;
        }
        if (!x || typeof x !== 'object' || !SKILLS.includes(x.skill) || x.skill === 'branch') {
            problems.push(`skill ${k + 1}: skill is one of ${SKILLS.join(', ')}`);
            return;
        }
        if (!allowed.includes(x.skill)) {
            problems.push(`${where(x)}: the task allows ${allowed.join(', ')}`);
            return;
        }
        for (const f of Object.keys(x))
            if (f !== 'skill' && !SKILL_FIELDS[x.skill].includes(f))
                problems.push(`${where(x)}: no field ${f} (it has ${SKILL_FIELDS[x.skill].join(', ') || 'none'})`);
        // a hand that holds a mechanism lets it go before it does anything else (and both do before a walk or a turn)
        const uses = x.skill === 'walk' || x.skill === 'turn' || x.skill === 'pick_both' || (x.skill === 'home' && !x.hand) ? ['right', 'left']
            : x.hand && x.hand !== 'auto' ? [x.hand] : x.skill === 'push' ? [station.affordances?.[x.affordance]?.hand ?? 'right'] : [];
        uses.forEach(letGo);
        if (x.skill === 'walk' || x.skill === 'turn') {
            if (x.skill === 'walk' && !(Array.isArray(x.to) && x.to.length === 2 && x.to.every(finite))) {
                problems.push(`${where(x)}: to is [x, y] (m)`);
                return;
            }
            if (x.skill === 'turn' && !finite(x.heading_deg)) {
                problems.push(`${where(x)}: heading_deg is a number`);
                return;
            }
            // a turn is a walk to where the robot stands, by steps of its feet (turned on planted feet, a quarter turn
            // twists the legs a quarter each); a walk's place is in the heading the last walk or turn ended at
            const yaw = x.heading_deg !== undefined ? x.heading_deg * RAD : pose.yaw;
            const goal = x.skill === 'walk' ? x.to : pose.at;
            const d = rotZ(-pose.yaw, sub([...goal, 0], [...pose.at, 0]));
            const turn = Math.atan2(Math.sin(yaw - pose.yaw), Math.cos(yaw - pose.yaw));
            const hands = {};
            for (const h of ['right', 'left'])
                if (held[h] || both.part)
                    hands[h] = { to: { by_mm: [0, 0, 0] }, with_root: true, ...pressOf(both.part) };
            // a part two palms carry is brought in to the chest before the first walk, the press going on
            if (both.part && !carried) {
                const bx = partAt.get(both.part), fwd = rotZ(pose.yaw, [1, 0, 0]), ax = rotZ(bx.yaw, [1, 0, 0]), ay = rotZ(bx.yaw, [0, 1, 0]);
                const depth = Math.abs(ax[0] * fwd[0] + ax[1] * fwd[1]) * bx.half[0] + Math.abs(ay[0] * fwd[0] + ay[1] * fwd[1]) * bx.half[1];
                const c = toWorld([CARRY_BOTH_FACE + depth, 0, bx.at[2]]), d = sub(c, bx.at), cmm = c.map(v => round(v * 1000));
                step('carry', { dur: Math.max(1.2, dur(bx.at, c)), right: { to: { put: both.part, at_mm: cmm }, ...pressOf(both.part) }, left: { to: { put: both.part, at_mm: cmm }, ...pressOf(both.part) }, ...holdsNow(held, both) });
                partAt.set(both.part, { ...bx, at: c });
                hand.right = add(hand.right, d);
                hand.left = add(hand.left, d);
                carried = true;
            }
            // a part one hand carries is brought in before the walk: in front of the hand's shoulder, at chest height
            for (const h of ['right', 'left'])
                if (held[h]) {
                    const carry = toWorld([CARRY[0], h === 'right' ? -CARRY[1] : CARRY[1], CARRY[2]]);
                    travel(h, carry, { at_mm: carry.map(v => round(v * 1000)) }, {}, 'carry');
                    hands[h] = { to: { by_mm: [0, 0, 0] }, with_root: true };
                }
            step(x.skill, { dur: 1, walk: { to_mm: [round(d[0] * 1000), round(d[1] * 1000)], turn_deg: round(turn / RAD, 10), at_mm: goal.map(v => round(v * 1000)), heading_deg: round(yaw / RAD, 10) }, ...hands, ...holdsNow(held, both) });
            // what rides with the robot moves with it
            const before = { at: [...pose.at], yaw: pose.yaw };
            pose.at = [...goal];
            pose.yaw = yaw;
            for (const h of ['right', 'left']) {
                const rel = rotZ(-before.yaw, sub(hand[h], [...before.at, 0]));
                hand[h] = toWorld(rel);
            }
            for (const p of heldIds()) {
                const bx = partAt.get(p), rel = rotZ(-before.yaw, sub(bx.at, [...before.at, 0]));
                partAt.set(p, { ...bx, at: toWorld(rel), yaw: bx.yaw + (yaw - before.yaw) });
            }
            return;
        }
        if (x.skill === 'pick' || x.skill === 'take') {
            // a part someone holds out is taken where they hold it (`from`: its centre then, m)
            if (x.skill === 'take' && Array.isArray(x.from) && bodies.has(x.part))
                partAt.set(x.part, { ...partAt.get(x.part), at: [...x.from] });
            const got = bodyBox(x, x.part);
            if (!got)
                return;
            const { b, box } = got;
            const side = handFor(pose, box.at, x.hand);
            letGo(side);
            if (held[side] || both.part) {
                problems.push(`${where(x)}: the ${side} hand holds ${held[side] ?? both.part}`);
                return;
            }
            if ((b.mass ?? 0) > payloadKg('pinch'))
                problems.push(`${where(x)}: ${x.part} is ${b.mass} kg; a pinch holds at most ${round(payloadKg('pinch'), 100)} kg: pick_both`);
            const g = pinchGrasp(box, side, pose.yaw, { massKg: b.mass ?? 0, shoulder: shoulderAt(pose, side) });
            if (g.error) {
                problems.push(`${where(x)}: ${x.part}: ${g.error}`);
                return;
            }
            // where on the part the pad closes (the part's frame, mm): its middle, or `at_mm` along it (a bar's end)
            const along = x.at_mm ?? [0, 0, 0], at_mm = add(g.at_mm, along);
            const target = add(box.at, add(rotZ(box.yaw, along.map(v => v / 1000)), g.at_mm.map(v => v / 1000))), above = add(target, [0, 0, 0.09]);
            reach(x, side, target, x.part);
            // what holds out a part to be taken (a person's hands, a robot's deck) is no body of the station: the hand
            // passes over it as over a plate under the part (from below, a hand met a person's held-out hands)
            const also = x.skill === 'take' ? [{ id: 'what holds it out', at: add(box.at, [0, 0, -box.half[2] - 0.005]), half: [box.half[0] + 0.04, box.half[1] + 0.04, 0.005], yaw: box.yaw }] : [];
            const ledge = x.skill === 'take' || supportUnderTips(target, g.fingers, box, [...obstacles([x.part, ...heldIds()]), ...also]);
            step(`${x.skill}-open`, { dur: 0.3, grip: { [side]: 0 }, [side]: { to: { by_mm: [0, 0, 0] }, point_mm: mirror(side, g.point_mm), open: shape(side, ledge ? 'ledge' : 'open'), close: shape(side, 'close', g.free) } });
            free[side] = g.free ?? null;
            travel(side, above, { body: x.part, at_mm: add(at_mm, [0, 0, 90]) }, { axes: g.axes }, `${x.skill}-above`, { skip: [x.part], min_s: 1.0, also, sweep: { box, fingers: g.fingers } });
            // a part that leaves the hand during a hold is reached for again from here
            regrasp[x.part] = steps.at(-1).id;
            step(`${x.skill}-down`, { dur: 0.8, [side]: { to: { body: x.part, at_mm } } });
            // held off its middle (`at_mm`), its weight turns it in the grip about the pad: the grip presses for that too
            const lever = Math.hypot(along[0], along[1]) / 1000, leverNm = round((b.mass ?? 0) * 9.81 * lever, 1000);
            step(`${x.skill}-close`, { dur: 0.6, grip: { [side]: 1 }, [side]: { to: { by_mm: [0, 0, 0] } }, ...(leverNm > 0 ? { lever_nm: { [side]: leverNm } } : {}) });
            held[side] = x.part;
            hand[side] = target;
            // Taken from another robot's hand, as two people pass a part: the closed hand holds it where it is while the
            // giver feels it held and lets go, and lifts only once the giver's hand is clear. Lifted while the giver still
            // held it (the giver let go when the lift began), the shaft was pulled out of the taker's pinch.
            if (x.until)
                step('take-hold', { dur: 0.5, [side]: { to: { by_mm: [0, 0, 0] } }, until: { ...x.until, wait_s: 30 }, ...holdsNow(held, both) });
            step(`${x.skill}-lift`, { dur: 0.8, [side]: { to: { by_mm: [0, 0, 100] } }, ...holdsNow(held, both) });
            hand[side] = add(target, [0, 0, 0.1]);
            partAt.set(x.part, { ...box, at: add(box.at, [0, 0, 0.1]) });
            return;
        }
        if (x.skill === 'pick_both') {
            const got = bodyBox(x, x.part);
            if (!got)
                return;
            const { b, box } = got;
            if (held.right || held.left || both.part) {
                problems.push(`${where(x)}: both hands must be free (they hold ${heldIds().join(', ')})`);
                return;
            }
            if ((b.mass ?? 0) > payloadKg('palms'))
                problems.push(`${where(x)}: ${x.part} is ${b.mass} kg; two palms hold at most ${round(payloadKg('palms'), 100)} kg`);
            const g0 = palmsGrasp(box, pose.yaw);
            // the palms press a little above the part's mass centre (a tote's floor puts that 20 mm under its middle), so
            // its weight holds it level between them (PRESS_ABOVE_MM)
            const cm = g0.error ? [0, 0, 0] : add(massCentreMm(b), [0, 0, PRESS_ABOVE_MM]), g = g0.error ? g0 : { ...g0, ...Object.fromEntries(['left_mm', 'right_mm', 'left_touch_mm', 'right_touch_mm'].map(k => [k, add(g0[k], cm)])) };
            if (g.error) {
                problems.push(`${where(x)}: ${x.part}: ${g.error}`);
                return;
            }
            // each palm reaches its own side of the part
            const touch = side => add(box.at, rotZ(box.yaw, (side === 'right' ? g.right_touch_mm : g.left_touch_mm).map(v => v / 1000)));
            reach(x, 'right', touch('right'), `${x.part}'s right side`, G1.palms_reach_m);
            reach(x, 'left', touch('left'), `${x.part}'s left side`, G1.palms_reach_m);
            const press = { body: x.part, n: G1.press.n, max_n: G1.press.max_n };
            const flat = side => ({ point_mm: point(side, 'thumb'), open: shape(side, 'flat'), close: shape(side, 'flat') });
            // the palms face each other across the part: each palm's normal along the part's press axis, inward
            const inward = side => (side === 'left' ? g.sideways.map(v => -v) : g.sideways);
            const ax = side => handAxes(side, { palm: inward(side), fingers: rotZ(pose.yaw, [1, 0, 0]).map(v => round(v, 1e6)) });
            const wmm = mm => rotZ(box.yaw, mm.map(v => v / 1000));
            const up = [0, 0, 150];
            const robotMm = v => rotZ(pose.yaw, v).map(c => round(c));
            // the hands back from under what stands in front before they rise (hanging at the stance, the fingers reach
            // 100 mm ahead of the pad, under the edge of a bench 160 mm ahead: rising straight, a hand caught on it)
            step('pick_both-back', { dur: 0.5, right: { to: { by_mm: robotMm([-60, 0, 0]) }, ...flat('right') }, left: { to: { by_mm: robotMm([-60, 0, 0]) }, ...flat('left') } });
            step('pick_both-raise', { dur: 1.0, right: { to: { by_mm: robotMm([20, 70, 300]) } }, left: { to: { by_mm: robotMm([20, -70, 300]) } } });
            regrasp[x.part] = null;
            step('pick_both-reach', { dur: 1.2, right: { to: { body: x.part, at_mm: add(g.right_mm, up) }, axes: ax('right') }, left: { to: { body: x.part, at_mm: add(g.left_mm, up) }, axes: ax('left') } });
            regrasp[x.part] = steps.at(-1).id;
            step('pick_both-approach', { dur: 1.2, right: { to: { body: x.part, at_mm: g.right_mm } }, left: { to: { body: x.part, at_mm: g.left_mm } } });
            const inMm = (side, d) => inward(side).map(v => round(v * d));
            // the palms close at what their approach makes good of its 80 mm/s with the arms reaching (35 to 40 mm/s
            // measured), and the closure is checked once both touch and the force has ramped up
            step('pick_both-squeeze', { dur: 1.5, right: { to: { by_mm: inMm('right', 100) }, press }, left: { to: { by_mm: inMm('left', 100) }, press },
                check: { body: x.part, hands: ['right', 'left'], at_mm: cm, axis: g.axis, mu: G1.press.mu, wait_s: 1.5 } });
            both.part = x.part;
            carried = false;
            step('pick_both-lift', { dur: 1.0, right: { to: { by_mm: [0, 0, 100] }, press }, left: { to: { by_mm: [0, 0, 100] }, press }, ...holdsNow(held, both) });
            hand.right = add(box.at, add(wmm(g.right_touch_mm), [0, 0, 0.1]));
            hand.left = add(box.at, add(wmm(g.left_touch_mm), [0, 0, 0.1]));
            partAt.set(x.part, { ...box, at: add(box.at, [0, 0, 0.1]) });
            return;
        }
        if (x.skill === 'place' || x.skill === 'place_both') {
            const p = placeOf(x, x.at);
            if (!p)
                return;
            const pmm = p.map(v => round(v * 1000));
            if (x.skill === 'place_both') {
                if (both.part !== x.part) {
                    problems.push(`${where(x)}: ${x.part} is not held by both palms`);
                    return;
                }
                const lat = rotZ(pose.yaw, [0, 1, 0]), halfSpan = norm(sub(hand.left, hand.right)) / 2;
                reach(x, 'right', add(p, lat.map(v => -v * halfSpan)), 'the place', G1.palms_reach_m);
                reach(x, 'left', add(p, lat.map(v => v * halfSpan)), 'the place', G1.palms_reach_m);
                const press = { body: x.part, n: G1.press.n, max_n: G1.press.max_n };
                const hold = holdsNow(held, both);
                const bx = partAt.get(x.part), lift = 0.04;
                // the part rises where it is to its height over the place, then goes over it: carried low and pitched in
                // the palms (a tote 21 degrees about the line between them), a part moved up and over at once met the
                // place's side with its low corner, the arms pushed on against it and threw the body back off its plant
                // (tote-handling: 9 of its 10 failing seeds at seeds 1 to 12 lost the plant there; with the rise first, 2)
                const up = [bx.at[0], bx.at[1], p[2] + (60 + round(lift * 1000)) / 1000];
                if (up[2] - bx.at[2] > 0.01)
                    step('place_both-rise', { dur: Math.max(0.8, dur(bx.at, up)), right: { to: { put: x.part, at_mm: up.map(v => round(v * 1000)) }, press }, left: { to: { put: x.part, at_mm: up.map(v => round(v * 1000)) }, press }, ...hold });
                step('place_both-over', { dur: Math.max(1.4, dur(bx.at, p)), right: { to: { put: x.part, at_mm: add(pmm, [0, 0, 60 + round(lift * 1000)]) }, press }, left: { to: { put: x.part, at_mm: add(pmm, [0, 0, 60 + round(lift * 1000)]) }, press }, ...hold });
                // set down level: a panel carried 24 to 30 degrees over in the palms came down on its edge and fell off
                // the fixture as they let go (bimanual-handling)
                step('place_both-down', { dur: 1.0, right: { to: { put: x.part, at_mm: add(pmm, [0, 0, 5]) }, press, level: true }, left: { to: { put: x.part, at_mm: add(pmm, [0, 0, 5]) }, press, level: true }, ...hold });
                step('place_both-release', { dur: 0.8, right: { to: { by_mm: lat.map(v => round(-v * 120)) } }, left: { to: { by_mm: lat.map(v => round(v * 120)) } } });
                const back = rotZ(pose.yaw, [-0.06, 0, 0.08]);
                step('place_both-clear', { dur: 0.8, right: { to: { by_mm: back.map(v => round(v * 1000)) } }, left: { to: { by_mm: back.map(v => round(v * 1000)) } } });
                both.part = null;
                const d = sub(p, bx.at);
                hand.right = add(add(hand.right, d), back);
                hand.left = add(add(hand.left, d), back);
                partAt.set(x.part, { ...bx, at: p });
                return;
            }
            const side = x.hand && x.hand !== 'auto' ? x.hand : held.right === x.part ? 'right' : held.left === x.part ? 'left' : null;
            if (!side || held[side] !== x.part) {
                problems.push(`${where(x)}: ${x.part} is not held by ${x.hand ?? 'a hand'}`);
                return;
            }
            const bx = partAt.get(x.part), off = sub(hand[side], bx.at);
            // the hand's reach is to where the hand goes: the place, less where the hand holds the part from its centre
            reach(x, side, add(p, off), 'the place');
            // the hand goes where the part's centre lands at the place (a put: the part's place, wherever it sits in the hand)
            const over = add(add(p, off), [0, 0, 0.08]), down = add(p, off);
            travel(side, over, { put: x.part, at_mm: add(pmm, [0, 0, 80]) }, {}, 'place-over', { skip: [x.part] });
            // set down pressed: the part's centre is asked PLACE_PRESS_MM under where it rests, so its face is pressed
            // flat on its place (a part that leans forward or back in the pinch stood on its edge, 12 to 17 degrees
            // over, and fell flat 5 to 16 mm off when it was let go)
            step('place-down', { dur: 1.0, [side]: { to: { put: x.part, at_mm: add(pmm, [0, 0, -PLACE_PRESS_MM]) } }, ...holdsNow(held, both) });
            hand[side] = down;
            partAt.set(x.part, { ...bx, at: p });
            if (x.release !== false) {
                step('place-release', { dur: 0.6, grip: { [side]: 0 }, [side]: { to: { by_mm: [0, 0, 0] }, open: shape(side, 'release', free[side]) } });
                held[side] = null;
                step('place-clear', { dur: 0.8, [side]: { to: { by_mm: [0, 0, 90] } } });
                hand[side] = add(down, [0, 0, 0.09]);
            }
            return;
        }
        if (x.skill === 'push') {
            const a = station.affordances?.[x.affordance];
            if (!a) {
                problems.push(`${where(x)}: ${x.affordance} is no affordance of the station (${Object.keys(station.affordances ?? {}).join(', ')})`);
                return;
            }
            const side = x.hand && x.hand !== 'auto' ? x.hand : a.hand ?? 'right';
            if (held[side] || both.part) {
                problems.push(`${where(x)}: the ${side} hand holds ${held[side] ?? both.part}`);
                return;
            }
            const got = bodyBox(x, a.body);
            if (!got)
                return;
            // the body's origin is its scene `at`, moved by the pushes before; the affordance's place is in its frame (mm)
            const origin = add(got.b.at, shift.get(a.body) ?? [0, 0, 0]), contact = add(origin, a.at_mm.map(v => v / 1000));
            reach(x, side, contact, `${x.affordance}'s place`);
            const dir = a.dir, back = dir.map(v => -v);
            const touch = a.point ?? 'palm', axes = handAxes(side, { palm: a.palm ?? dir, fingers: a.fingers });
            // a button pressed by force is come to from further off: 25 mm short, the arm's tracking brought the tip onto
            // the mill's door button at the step before the press (cnc-tending, every seed of 1 to 12): the door opened at
            // the touch and shut again at the press. A slide moved by the hand keeps 25 mm (its push runs the whole way)
            const standoff = a.n ? PRESS_STANDOFF_MM : 25;
            const preMm = a.at_mm.map((v, i) => round(v + back[i] * standoff)), pre = add(origin, preMm.map(v => v / 1000));
            // the hand comes to its place from the robot's side, 100 mm short of it, at its height; or from the side the
            // affordance names (`from`: a handle's gap is entered from above)
            const toward = a.from ? a.from.map(v => v * 0.1) : rotZ(pose.yaw, [-0.1, 0, 0]), approach = add(pre, toward);
            // the hand's shape for the push: open, flat, or a fist (its fingers closed on nothing)
            const fist = a.shape === 'close';
            step('push-shape', { dur: 0.4, grip: { [side]: fist ? 1 : 0 }, [side]: { to: { by_mm: [0, 0, 0] }, point_mm: point(side, touch), open: shape(side, fist ? 'straight' : a.shape ?? 'straight'), close: shape(side, 'close') } });
            travel(side, approach, { at_mm: approach.map(v => round(v * 1000)) }, { axes }, 'push-approach', { skip: [a.body], rise: !a.from });
            step('push-to', { dur: 0.8, [side]: { to: { body: a.body, at_mm: preMm } } });
            // a button is pressed to its stop by force (the press holds `n` there); a door, a drawer or a latch moves with
            // the hand along its joint, the hand's palm on it all the way (a press would run on past the body when it moves)
            const by = dir.map(v => round(v * (a.travel_mm + standoff)));
            step('push', a.n ? { dur: a.seconds ?? 0.8, [side]: { to: { by_mm: by }, press: { body: a.body, n: a.n, max_n: a.max_n ?? 2 * a.n } } }
                : { dur: a.seconds ?? Math.max(1.2, round((a.travel_mm + 25) / 1000 / 0.15, 10)), [side]: { to: { by_mm: by } } });
            const end = add(pre, dir.map(v => v * (a.travel_mm + standoff) / 1000)), off = add(back.map(v => v * 0.05), toward);
            const leave = () => {
                step('push-off', { dur: 0.6, grip: { [side]: 0 }, [side]: { to: { by_mm: off.map(v => round(v * 1000)) }, point_mm: point(side, 'pad'), open: shape(side, 'open') } });
                hand[side] = add(end, off);
            };
            // `stay`: the hand holds the body where the push left it (a latch held up while the other hand opens the
            // door); the hand's next skill, or home, lets it go
            if (a.stay) {
                hand[side] = end;
                stays[side] = leave;
            }
            else
                leave();
            // the body moved along its joint (to its stop, or as far as the push went); a button springs back
            if (!a.returns)
                shift.set(a.body, add(shift.get(a.body) ?? [0, 0, 0], dir.map(v => v * a.travel_mm / 1000)));
            return;
        }
        if (x.skill === 'wait') {
            const until = x.clear !== undefined ? { clear: x.clear, ...(x.ahead_s ? { ahead_s: x.ahead_s } : {}) } : x.mover !== undefined ? { mover: x.mover } : x.robot !== undefined ? { robot: x.robot, step: x.step } : x.state !== undefined ? { machine: x.machine, state: x.state } : { machine: x.machine, signal: x.signal, eq: x.eq ?? true };
            if (until.machine !== undefined && !(station.machines ?? []).includes(until.machine))
                problems.push(`${where(x)}: ${until.machine} is no machine of the station (${(station.machines ?? []).join(', ')})`);
            step('wait', { dur: 0.5, until: { ...until, wait_s: x.wait_s ?? 60 }, ...holdsNow(held, both) });
            // an automatic door waited for open or shut is there after the wait: its leaves along their slides
            const door = (station.machineSpecs ?? []).find(m => m.id === until.machine)?.door;
            if (door?.drive && (until.signal === 'door_open' || until.signal === 'door_closed') && until.eq !== false)
                for (const b of door.bodies ?? [door.body]) {
                    const c = (station.constraints ?? []).find(cc => cc.b === b);
                    if (c)
                        shift.set(b, until.signal === 'door_open' ? c.axis.map(v => v * door.drive.open_m / norm(c.axis)) : [0, 0, 0]);
                }
            return;
        }
        if (x.skill === 'give') {
            const side = held.right === x.part ? 'right' : held.left === x.part ? 'left' : null;
            if (!side) {
                problems.push(`${where(x)}: ${x.part} is not held`);
                return;
            }
            step('give-hold', { dur: 0.5, [side]: { to: { by_mm: [0, 0, 0] } }, until: { ...x.until, wait_s: 30 }, ...holdsNow(held, both) });
            step('give-release', { dur: 0.6, grip: { [side]: 0 }, [side]: { to: { by_mm: [0, 0, 0] }, open: shape(side, 'release', free[side]) } });
            held[side] = null;
            const back = rotZ(pose.yaw, [-0.08, 0, 0.04]);
            step('give-clear', { dur: 0.8, [side]: { to: { by_mm: back.map(v => round(v * 1000)) } } });
            hand[side] = add(hand[side], back);
            return;
        }
        if (x.skill === 'home') {
            // each free hand back to the stance on a route around what stands in front (a straight line from a bin to
            // the hip met the bin's wall and threw the robot)
            for (const side of x.hand ? [x.hand] : ['right', 'left'])
                if (!held[side] && !both.part) {
                    const st = toWorld(STANCE_PAD[side]), { via } = routeHand(hand[side], st, obstacles([]), { back: rotZ(pose.yaw, [-1, 0, 0]) });
                    let at = hand[side];
                    for (const p of via) {
                        // the drop to the hip's height with the wrist let free: held turned as it pinched, the
                        // fingers pointed 0.1 m ahead and out as the arm came down beside the hip, and met the infeed
                        // bench's edge at 152 N, or knocked the finished part off the outfeed (cnc-tending, seeds 1 and 8)
                        const drop = Math.hypot(p[0] - at[0], p[1] - at[1]) < 0.02 && Math.abs(p[2] - st[2]) < 0.02 && p[2] < at[2] - 0.1;
                        step('home-via', { dur: dur(at, p), [side]: { to: { at_mm: p.map(v => round(v * 1000)) }, ...(drop ? { axes: 'free' } : {}) } });
                        at = p;
                    }
                    step('home', { dur: Math.max(1.0, dur(at, st)), [side]: { to: { home: true }, axes: 'free' } });
                    hand[side] = st;
                }
            return;
        }
    };
    const snapshot = () => structuredClone({ pose, held, both, hand, carried, partAt: [...partAt], shift: [...shift] });
    const restore = s => {
        Object.assign(pose, s.pose);
        Object.assign(held, s.held);
        Object.assign(both, s.both);
        Object.assign(hand, s.hand);
        carried = s.carried;
        partAt.clear();
        s.partAt.forEach(([kk, v]) => partAt.set(kk, v));
        shift.clear();
        s.shift.forEach(([kk, v]) => shift.set(kk, v));
    };
    plan.forEach((x, k_) => {
        k = k_;
        sub_ = 0;
        one(x);
    });
    // the steps' labels resolved: a branch's goto names the step it goes on at
    for (const s of steps)
        if (s.goto && typeof s.goto.to === 'object')
            s.goto = { ...s.goto, to: s.goto.to.id };
    // a last still step, so the run records the end of the plan settled (a hand that still holds a mechanism first lets go)
    k = plan.length;
    sub_ = 0;
    letGo('right');
    letGo('left');
    if (steps.length)
        step('settle', { dur: 0.8, ...holdsNow(held, both) });
    if (problems.length)
        return { problems, notes };
    const program = { robot: robot.unit, hz, feet: [...G1.feet], balance: { ...G1.balance }, stance: { ...G1.stance }, hands: programHands(), ...(Object.keys(regrasp).length ? { regrasp, regrasp_max: 2 } : {}), steps };
    return { program, steps, problems, notes };
}
const holdsNow = (held, both) => {
    const h = [...['right', 'left'].filter(s => held[s]).map(s => ({ hand: s, body: held[s] })), ...(both.part ? [{ hand: 'right', body: both.part }, { hand: 'left', body: both.part }] : [])];
    return h.length ? { holds: h } : {};
};

// ── the baseline scripted policy ────────────────────────────────────────────────────────────────────────────────────
/**
 * The scripted policy's plan for a task's work (pure): each work item turned into skills, with the walks and turns
 * that bring each place within reach, and the waits a machine's cycle or a busy zone asks for. The work is what the
 * operations model assigns (`task.work`, or `planFromAssignments` of a run's `assign` events):
 *
 *   { move: part, to: place, hands?: 2 }               pick it (both palms with hands: 2) and set it at the place
 *   { tend: machine, part, to: place }                 the machine's door opened, the part into its fixture, the door
 *                                                      closed, its cycle started and waited for, the part out to `to`;
 *                                                      an automatic door (`operate.opened`, `closed`: its signals) is
 *                                                      waited for after its button
 *   { inspect: part, gauge, pass: place, fail: place } the part into the gauge, its cycle run, then to the place its
 *                                                      verdict names (a branch: the plan does not know the verdict)
 *   { push: affordance }                               a door, a drawer, a button, a latch
 *   { go: [x, y], heading_deg?, clear?: zone }         walk there, once the zone is clear of people and vehicles
 *   { give: part, robot }, { take: part, after: { robot, step } }   a handoff between two robots
 *   { wait: zone }                                     until no person or vehicle is in the zone
 *
 * `station` as compilePlan takes it, with `machines` the task's machine declarations; `robot` { at, yaw }.
 */
export function planWork(work, { station, robot, parts = {} }) {
    const plan = [], pose = { at: [...robot.at], yaw: robot.yaw ?? 0 };
    const boxes = new Map((station.bodies ?? []).map(b => [b.id, boxOf(b)]));
    const machines = new Map((station.machineSpecs ?? []).map(m => [m.id, m]));
    const placeOf = p => (Array.isArray(p) ? p : station.places?.[p]);
    const heldBy = {};
    const pressed = {}; // half the span two palms press a part across (m), from its pick
    /** What a body standing on the floor keeps clear of: every body where the plan has left it, but the parts held. */
    const obstacles = () => (station.bodies ?? []).filter(b => !Object.keys(heldBy).includes(b.id) && boxes.has(b.id)).map(b => ({ id: b.id, ...boxes.get(b.id) }));
    /**
     * Walk to a stand (standToWork) from which `reaches` holds, when it does not where the robot stands; facing `p`,
     * clear of the station. A move with no such stand is refused by name.
     */
    const walkTo = (p, { side = 'right', both = false, reaches, also = null, clear, what }) => {
        const to = standToWork(p, { side, both, reaches, also, from: pose, obstacles: obstacles() });
        if (to.error)
            throw Error(`${what} at [${p.map(v => round(v, 1000))}]: ${to.error}`);
        if (clear)
            plan.push({ skill: 'wait', clear, wait_s: 60 });
        const heading = round(to.yaw / RAD, 10);
        plan.push({ skill: 'walk', to: to.at, heading_deg: heading });
        pose.at = to.at;
        pose.yaw = heading * RAD;
    };
    /**
     * Walk so a hand reaches p, when it does not from where the robot stands. `point` is where the hand goes (a
     * pinch's pad, under the part's top), which the compiler checks against the arm's reach.
     */
    const within = (p, side, clear, what, point = p, next = null) => {
        if (!p)
            return;
        // with a margin: the compiler checks the hand's own point, a few centimetres from the part's centre. Where the
        // robot stands is kept when that point is within it (workstation-setup at seed 3: its carrier's centre 0.455 m
        // from the shoulder, just past the margin, its pad 0.445; a stand 47 mm aside lost the carrier at the pick)
        const limit = G1.reach_m - 0.015, s = side ?? handFor(pose, p), near = q => reachOf(q, s, p).d <= limit;
        if (near(pose) || reachOf(pose, s, point).d <= limit)
            return;
        walkTo(point, { side: s, reaches: q => near(q) && reachOf(q, s, point).d <= limit, also: next && (q => reachOf(q, s, next).d <= limit), clear, what });
    };
    /** Where a pinch's pad goes on a part whose centre is at p (pinchGrasp: 22 mm under its top). */
    const padOf = (part, p) => p && add(p, [0, 0, (boxes.get(part)?.half[2] ?? 0.022) - 0.022]);
    /** The walks and turns a work item names between its pick and its place (`via`: { go, heading_deg } or { turn }). */
    const viaSteps = via => {
        for (const v of via ?? []) {
            if (v.turn !== undefined) {
                plan.push({ skill: 'turn', heading_deg: v.turn });
                pose.yaw = v.turn * RAD;
            }
            else {
                plan.push({ skill: 'walk', to: v.go, ...(v.heading_deg !== undefined ? { heading_deg: v.heading_deg } : {}) });
                pose.at = [...v.go];
                if (v.heading_deg !== undefined)
                    pose.yaw = v.heading_deg * RAD;
            }
        }
    };
    /**
     * Walk so both palms reach a part's sides: at its pick (`pick`, where palmsGrasp presses it, as pick_both does) or
     * at a place p (its middle; each palm half the part's width either side of it, across the robot), when they do not
     * from where the robot stands.
     */
    const withinPalms = (p, part, clear, pick = false) => {
        if (!p)
            return;
        const limit = G1.palms_reach_m - 0.015, bx = boxes.get(part), body = (station.bodies ?? []).find(b => b.id === part);
        const touches = pose => {
            if (pick) {
                const g = palmsGrasp(bx, pose.yaw), cm = add(body ? massCentreMm(body) : [0, 0, 0], [0, 0, PRESS_ABOVE_MM]);
                if (g.error)
                    return null;
                return { right: add(bx.at, rotZ(bx.yaw, add(g.right_touch_mm, cm).map(v => v / 1000))), left: add(bx.at, rotZ(bx.yaw, add(g.left_touch_mm, cm).map(v => v / 1000))) };
            }
            // each palm where it holds the part (half the span it pressed across at the pick), else its widest half
            const half = pressed[part] ?? Math.max(...(bx?.half.slice(0, 2) ?? [0.1])) + 0.02;
            return { right: add(p, rotZ(pose.yaw, [0, -half, 0])), left: add(p, rotZ(pose.yaw, [0, half, 0])) };
        };
        const ok = pose => { const t = touches(pose); return !!t && ['right', 'left'].every(side => reachOf(pose, side, t[side]).d <= limit); };
        if (!ok(pose))
            walkTo(p, { both: true, reaches: ok, clear, what: `${part}${pick ? '' : "'s place"}` });
        if (pick && bx) {
            const g = palmsGrasp(bx, pose.yaw);
            if (!g.error)
                pressed[part] = g.span_m / 2;
        }
    };
    const move = (part, to, hands, clear, via) => {
        const from = boxes.get(part)?.at, dest = placeOf(to);
        if (hands === 2) {
            withinPalms(from, part, clear, true);
            plan.push({ skill: 'pick_both', part });
            heldBy[part] = 'both';
            viaSteps(via);
            withinPalms(dest, part, clear);
            plan.push({ skill: 'place_both', part, at: to });
            delete heldBy[part];
        }
        else {
            // the hand that reaches both ends best (the farther of the two the shorter)
            // a hand that would pick across the body is the worse: past ACROSS_M beyond the robot's middle the arm works at
            // the end of its shoulder's roll (kitting: a left hand that picked a relay 0.2 m right of the middle closed 37 mm
            // and 5 degrees off it and lost it; with the right hand, a walk brings the place within its reach)
            const worst = s => Math.max(reachOf(pose, s, from).d, dest ? reachOf(pose, s, dest).d : 0) + (from && acrossOf(pose, s, from) > ACROSS_M ? 1 : 0);
            const side = worst('right') <= worst('left') ? 'right' : 'left';
            within(from, side, clear, part, padOf(part, from), padOf(part, dest));
            plan.push({ skill: 'pick', part, hand: side });
            heldBy[part] = side;
            viaSteps(via);
            within(dest, side, clear, `${part}'s place`, padOf(part, dest));
            plan.push({ skill: 'place', part, at: to, hand: side });
            delete heldBy[part];
        }
        if (dest)
            boxes.set(part, { ...boxes.get(part), at: dest });
    };
    /** A push, with a walk first when its place is out of the hand's reach (a mechanism where the scene has it). */
    const push = id => {
        const a = station.affordances?.[id], b = (station.bodies ?? []).find(x => x.id === a?.body);
        if (a && b)
            within(add(b.at, a.at_mm.map(v => v / 1000)), a.hand ?? 'right', null, `push ${id}`);
        plan.push({ skill: 'push', affordance: id });
    };
    for (const w of work) {
        if (w.move !== undefined)
            move(w.move, w.to, w.hands, w.clear, w.via);
        else if (w.tend !== undefined) {
            const m = machines.get(w.tend), op = m?.operate;
            if (!op)
                throw Error(`work tend ${w.tend}: the machine declares no operate { open, close, start, load }`);
            // an automatic door is waited for after its button: open before a hand goes in, shut before the start. The
            // hand that pressed the door open, or the cycle start, goes home at its side (parked where the press left it,
            // the left hand stood at the G1's head through the whole load and the whole cycle); after a press that shuts
            // the door it stays for the start (homed there too, a finished part on the outfeed slid off as the place
            // pressed it, cnc-tending seed 12)
            const pressed = a => { push(a); plan.push({ skill: 'home', hand: station.affordances?.[a]?.hand ?? 'right' }); };
            const open = () => { for (const a of op.open)
                pressed(a); if (op.opened)
                plan.push({ skill: 'wait', machine: m.id, signal: op.opened, eq: true, wait_s: 20 }); };
            const close = () => { for (const a of op.close)
                push(a); if (op.closed)
                plan.push({ skill: 'wait', machine: m.id, signal: op.closed, eq: true, wait_s: 20 }); };
            open();
            move(w.part, op.load);
            // the hands out of the machine before its door shuts (an automatic door shut on the arm that loaded it)
            if (op.closed)
                plan.push({ skill: 'home' });
            close();
            pressed(op.start);
            plan.push({ skill: 'wait', machine: m.id, state: op.done ?? 'blocked', wait_s: (m.cycle_s ?? 60) + 30 });
            open();
            move(w.part, w.to);
            close();
        }
        else if (w.inspect !== undefined) {
            const m = machines.get(w.gauge), op = m?.operate;
            if (!op)
                throw Error(`work inspect: gauge ${w.gauge} declares no operate { start, load }`);
            move(w.inspect, op.load);
            push(op.start);
            plan.push({ skill: 'wait', machine: m.id, state: op.done ?? 'blocked', wait_s: (m.cycle_s ?? 10) + 20 });
            const side = handFor(pose, placeOf(op.load));
            plan.push({ skill: 'pick', part: w.inspect, hand: side });
            plan.push({ skill: 'branch', if: { machine: m.id, signal: 'pass', eq: true }, then: [{ skill: 'place', part: w.inspect, at: w.pass, hand: side }], else: [{ skill: 'place', part: w.inspect, at: w.fail, hand: side }] });
        }
        else if (w.push !== undefined)
            push(w.push);
        else if (w.go !== undefined) {
            // clear now and for as long as the crossing takes (its length at the gait's 0.3 m/s, and a margin)
            if (w.clear)
                plan.push({ skill: 'wait', clear: w.clear, ahead_s: round(norm(sub(w.go, pose.at)) / 0.3 + 2, 10), wait_s: 60 });
            plan.push({ skill: 'walk', to: w.go, ...(w.heading_deg !== undefined ? { heading_deg: w.heading_deg } : {}) });
            pose.at = [...w.go];
            if (w.heading_deg !== undefined)
                pose.yaw = w.heading_deg * RAD;
        }
        else if (w.wait !== undefined)
            plan.push(typeof w.wait === 'object' ? { skill: 'wait', mover: w.wait.mover, wait_s: 60 } : { skill: 'wait', clear: w.wait, wait_s: 60 });
        else if (w.take !== undefined) {
            if (w.after)
                plan.push({ skill: 'wait', robot: w.after.robot, step: w.after.step, wait_s: 60 });
            const side = w.hand ?? handFor(pose, w.from ?? boxes.get(w.take)?.at);
            if (w.from)
                boxes.set(w.take, { ...boxes.get(w.take), at: w.from });
            // from a robot (`after` one of its steps): held until that robot's hand has let go and cleared
            plan.push({ skill: 'take', part: w.take, hand: side, ...(w.at_mm ? { at_mm: w.at_mm } : {}), ...(w.from ? { from: w.from } : {}), ...(w.after ? { until: { robot: w.after.robot, step: 'give-clear' } } : {}) });
            heldBy[w.take] = side;
            if (w.to) {
                within(placeOf(w.to), side, null, `${w.take}'s place`, padOf(w.take, placeOf(w.to)));
                plan.push({ skill: 'place', part: w.take, at: w.to, hand: side });
                delete heldBy[w.take];
            }
        }
        else if (w.give !== undefined) {
            const side = w.hand ?? handFor(pose, boxes.get(w.give)?.at);
            plan.push({ skill: 'pick', part: w.give, hand: side, ...(w.at_mm ? { at_mm: w.at_mm } : {}) });
            plan.push({ skill: 'place', part: w.give, at: w.at, hand: side, release: false });
            // let go once the taker's hand has closed on it and holds it (its `take-hold`), not as it lifts
            plan.push({ skill: 'give', part: w.give, until: { robot: w.robot, step: w.step ?? 'take-hold' } });
        }
        else
            throw Error(`a work item the scripted policy does not know: ${JSON.stringify(w)}`);
    }
    plan.push({ skill: 'home' });
    void parts;
    return plan;
}

/**
 * The work an operations model's `assign` events give a robot (pure): each `move` of entities becomes a move of the
 * body each entity is in the scene (`bodies`: entity → body id) from its location to the place of its destination
 * (`places`: location → place id), and each `op` at a station a tend of that station's machine (`machines`: station →
 * machine id). An event for another member is not this robot's. → [work item].
 */
export function planFromAssignments(events, { member, bodies = {}, places = {}, machines = {}, outputs = {} }) {
    const work = [];
    for (const e of events) {
        if (e.ev !== 'assign' || e.member !== member)
            continue;
        if (e.kind === 'move')
            for (const ent of e.entities ?? [])
                work.push({ move: bodies[ent] ?? ent, to: places[e.to] ?? e.to });
        else if (e.kind === 'op' && machines[e.station])
            for (const ent of e.entities ?? [])
                work.push({ tend: machines[e.station], part: bodies[ent] ?? ent, to: outputs[e.station] });
    }
    return work;
}
