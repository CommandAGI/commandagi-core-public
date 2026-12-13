// Moved from old commandagi's sim-core (deleted in wave G finish, sim): the pure half of drone-show choreography —
// minimum-snap trajectories through authored waypoints and the separation/envelope certificate — which the
// api-worker's show tool answers from. The flight controller (a solver) went with sim-core; the one engine flies
// a choreography as kinematic `motion` bodies (docs/formats.md § simulations).
/**
 * FLEET CHOREOGRAPHY — time-parameterized trajectories over a fleet of free bodies, a CERTIFIED
 * separation envelope, and a tracking controller that produces the thrust to fly them.
 *
 * Self-registers under kind "choreography" via the solver seam. The graph wires say what this is:
 * `waypoints · separation envelope` in, `tracking thrust` out. Nothing here writes a pose. A drone
 * show whose bodies are moved by assignment is an animation with physics-shaped decoration; a drone
 * show whose bodies are moved by a force they were commanded to produce is a simulation, and only the
 * second one can tell you that a manoeuvre was unflyable or that two aircraft came within 3 metres.
 *
 * ── WHY MINIMUM SNAP, AND WHY IT NEEDS NO OPTIMIZER ─────────────────────────────────────────────────
 *
 * A quadrotor is DIFFERENTIALLY FLAT in position and yaw (Mellinger & Kumar, "Minimum snap trajectory
 * generation and control for quadrotors", ICRA 2011). Every state and every input is an algebraic
 * function of the flat outputs (x, y, z, ψ) and finitely many of their derivatives: the thrust
 * magnitude comes from the second derivative, the body attitude from the direction of that same
 * vector, and the body ANGULAR RATES from the third and fourth. So the fourth derivative of position —
 * the SNAP — is the first quantity that is proportional to a real actuator command rather than to a
 * kinematic wish. Minimizing ∫‖p⁗‖² dt is therefore not an aesthetic smoothing choice: it is
 * minimizing the differential thrust the rotors have to produce, which is what makes the trajectory
 * one the vehicle can actually fly.
 *
 * The variational problem — minimize ∫(p⁽⁴⁾)² subject to interpolating the waypoints — has a classical
 * closed solution. Euler–Lagrange gives p⁽⁸⁾ = 0 on each segment (so each piece is a polynomial of
 * degree ≤ 7), and the natural transversality conditions at the interior knots give continuity of
 * derivatives 1 through 6. Counting: 8N unknowns against 2N interpolation + 6(N−1) continuity + 6
 * clamped endpoint conditions = 8N. The "optimizer" is a SQUARE LINEAR SYSTEM, solved exactly by
 * Gaussian elimination with partial pivoting.
 *
 * That matters beyond elegance. This engine's determinism is load-bearing (see sim/render.ts) — an
 * eval that grades a policy on what it saw must produce identical numbers on every machine. An
 * iterative QP would be reproducible only up to its own stopping rule and its BLAS; a fixed-pivot
 * elimination over a fixed matrix is bit-identical. There is no `Math.random` in this file and there
 * is nothing for one to do.
 *
 * ── WHY SEPARATION IS CERTIFIED AND NOT SAMPLED ─────────────────────────────────────────────────────
 *
 * The obvious separation check — evaluate every pair at every waypoint — passes a show whose drones
 * cross cleanly BETWEEN waypoints, which is the failure mode that actually kills people. Even dense
 * sampling only says "I did not happen to look where it went wrong".
 *
 * The squared distance between two drones is a polynomial: each axis difference is degree 7, so
 * d²(t) − d²min is degree 14. Converting it to the BERNSTEIN basis on an interval gives coefficients
 * whose minimum is a rigorous LOWER BOUND on the polynomial over that whole interval (the convex-hull
 * property of Bézier curves). If every coefficient is ≥ 0 the pair is PROVEN separated for all time in
 * that interval, not merely at the points examined. Where the bound is inconclusive the interval is
 * bisected (de Casteljau, applied here as a reparameterization) and the bound tightens quadratically.
 * A show only passes when the certificate closes over every pair and every interval; the asymmetry is
 * the correct one for a safety property — an uncertified show is refused, never quietly approved.
 *
 * The same machinery certifies the floor, the ceiling, the geofence, and the speed and acceleration
 * limits, because each is a polynomial inequality in exactly the same sense.
 *
 * ── WHY THE FORCE GOES THROUGH `propose()` AND NOT `transforms()` ───────────────────────────────────
 *
 * `transforms()` writes a pose. Using it here would teleport each drone onto its reference, which
 * passes every waypoint test, every continuity test and every separation test while being a complete
 * fabrication: the fleet would fly through wind, through a dead motor and through a 10 g corner
 * without complaint, and the tracking error — the one number that says whether the plan was
 * achievable — would be identically zero by construction. So the controller CLAIMS instead, and the
 * rigid authority integrates the claim.
 *
 * It claims {@link BODY_IMPULSE} (J = F·Δt) rather than {@link BODY_FORCE}, which is the property that
 * NAMES what a thruster produces. That is a concession to the world as it stands, stated rather than
 * hidden: `SimWorld.projectClaims` today projects `body-impulse` (paired with `body-impulse-point`) and
 * nothing else, so a `body-force` claim would fuse, appear in `fusedState()`, and never reach a body —
 * a solver that reports as running while doing nothing, which is precisely the silent failure the seam
 * exists to prevent. The impulse is claimed at the body's own centre, so it translates and produces no
 * torque; a quadrotor's attitude is not articulated in `sim/robots.ts` either.
 *
 * ── WHAT THIS MODEL CANNOT TELL YOU ─────────────────────────────────────────────────────────────────
 *
 * • NO AERODYNAMICS. No drag, no ground effect, and — the one that matters for a fleet — no downwash:
 *   flying one drone through another's prop wash is a real loss-of-control hazard and this model is
 *   blind to it. `minSeparationMm` must be authored with that margin already in it.
 * • THE ATTITUDE LOOP IS ASSUMED INFINITELY FAST. A real quadrotor can only push along its body z
 *   axis and must rotate before it can push sideways; this kernel commands a 3-D force vector
 *   directly. The commanded thrust magnitude and tilt angle are reported every step so the assumption
 *   is visible, but a show that is safe here can still be unflyable because it demands attitude rates
 *   no vehicle has.
 * • SEPARATION IS BETWEEN CENTRES. Rotor extent, airframe size and position uncertainty are not
 *   modelled; they belong in the authored minimum.
 * • VELOCITY IS ESTIMATED. The solver seam exposes collider positions and no velocities, so the
 *   feedback velocity is a backward difference of the observed centre — one step of lag.
 * • NO WIND, NO BATTERY, NO MOTOR DYNAMICS, NO GPS ERROR, NO FAILURE MODES. This is a design and
 *   rehearsal tool. It is not an airworthiness assessment and it is not a flight permit.
 *
 * Pure: no three.js, no React, no DOM, no store. Engine units are MILLIMETRES for length and seconds
 * for time; gravity is SI and is read from `ctx.environment.gravityMps2` and nowhere else, so the
 * mm↔m conversion happens at the controller boundary and only there.
 */


type V3 = [number, number, number];

/** The one place millimetres become metres. */
const MM_TO_M = 1e-3;

// ── Authoring surface ────────────────────────────────────────────────────────────────────────────────

/**
 * ONE WAYPOINT: be HERE at THIS time.
 *
 * `atMm` is world millimetres, matching every other length in the engine. `tSeconds` is show time,
 * measured from the start of the simulation — not from the start of this drone's route, because the
 * whole point of a fleet plan is that the drones share one clock.
 */
export interface Waypoint {
  tSeconds: number;
  atMm: V3;
}

/** One drone's route: the body it commands, and the waypoints it must pass through. */
export interface DroneRoute {
  /** The `featureId` of the body this route flies. Must carry an enabled `choreography` binding. */
  feature: string;
  /** At least two, strictly increasing in `tSeconds`. */
  waypoints: Waypoint[];
}

/**
 * The hard envelope the whole show is checked against. Every field is a REFUSAL criterion: a show that
 * violates one does not get flown with a warning, it fails to plan.
 */
export interface SafetyEnvelope {
  /** Minimum centre-to-centre distance between any two drones, at every instant (mm). Required. */
  minSeparationMm: number;
  /** Lowest permitted z (mm). Absent = no floor constraint. */
  floorMm?: number;
  /** Highest permitted z (mm). Absent = no ceiling constraint. */
  ceilingMm?: number;
  /** Horizontal geofence radius (mm) about {@link geofenceCentreMm}. Absent = no geofence. */
  geofenceRadiusMm?: number;
  /** Geofence centre (mm). Only x and y are used — the vertical bounds are the floor and ceiling. */
  geofenceCentreMm?: V3;
  /** Speed limit (mm/s). Absent = unlimited. */
  maxSpeedMmPerS?: number;
  /** Acceleration limit (mm/s²). Absent = unlimited. */
  maxAccelMmPerS2?: number;
}

/** A whole show: every drone's route, plus the envelope they are all checked against. */
export interface ShowSpec {
  routes: DroneRoute[];
  envelope: SafetyEnvelope;
}

/**
 * WHERE THE SHOW LIVES ON THE DOCUMENT, and why it is not in `params`.
 *
 * `DynamicsBinding.params` and `DynamicsSource.params` are `Record<string, number | string | boolean>`.
 * A waypoint list is an array of objects and cannot be spelled there at all. Optics hit the same wall
 * with spectra and solved it by keeping the payload SCALAR (`spectrumKind` + `nm`), because a spectrum
 * genuinely is four numbers. A route is not: it is an unbounded, ordered, per-drone array, and
 * flattening it into `wp0t`, `wp0x`, `wp0y`, … would be an array wearing a record's clothes — with no
 * way to validate its length and no way for a UI to edit it as the list it is.
 *
 * So the show is carried as a FIRST-CLASS ARRAY beside `spec.sites` and `spec.joints`, exactly as
 * `muscle.ts` carries its MTUs (`(spec as DynamicsSpec & MuscleStageParams).muscles`). The split that
 * results is the honest one:
 *
 *   • `spec.choreography`     — the SHOW: routes and the safety envelope. Structured, per-fleet.
 *   • `binding.params`        — the per-drone SCALARS a number field can edit: controller bandwidth,
 *                               damping ratio, thrust limit, feedforward structure, mass override.
 *
 * A fact about one drone that is a number lives on that drone's binding. A fact about the fleet that
 * is a list lives on the spec. Neither is spelled twice.
 */
export interface ChoreographyStageParams {
  choreography?: ShowSpec;
}

// ── Polynomial algebra ───────────────────────────────────────────────────────────────────────────────
// Everything below is exact rational arithmetic performed in doubles: no iteration, no tolerance, no
// randomness. A polynomial is its power-basis coefficient array, `c[k]` multiplying `x^k`.

type Poly = number[];

const BINOM: number[][] = (() => {
  const n = 33;
  const t: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(i + 1).fill(1);
    for (let j = 1; j < i; j++) row[j] = t[i - 1]![j - 1]! + t[i - 1]![j]!;
    t.push(row);
  }
  return t;
})();

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  return BINOM[n]![k]!;
}

function evalPoly(c: Poly, x: number): number {
  let acc = 0;
  for (let k = c.length - 1; k >= 0; k--) acc = acc * x + c[k]!;
  return acc;
}

/** d/dx, keeping the array length (trailing zero) so every axis polynomial stays the same width. */
function derivPoly(c: Poly): Poly {
  const out = new Array<number>(c.length).fill(0);
  for (let k = 1; k < c.length; k++) out[k - 1] = k * c[k]!;
  return out;
}

function scalePoly(c: Poly, s: number): Poly {
  return c.map((v) => v * s);
}

function subPoly(a: Poly, b: Poly): Poly {
  const n = Math.max(a.length, b.length);
  const out = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) out[k] = (a[k] ?? 0) - (b[k] ?? 0);
  return out;
}

function mulPoly(a: Poly, b: Poly): Poly {
  const out = new Array<number>(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    const ai = a[i]!;
    if (ai === 0) continue;
    for (let j = 0; j < b.length; j++) out[i + j] = out[i + j]! + ai * b[j]!;
  }
  return out;
}

function addPoly(a: Poly, b: Poly): Poly {
  const n = Math.max(a.length, b.length);
  const out = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  return out;
}

/**
 * Reparameterize: given p(x), return q(s) = p(alpha + beta·s) in the power basis.
 *
 * This is the one primitive behind both "restrict a segment to a sub-interval" and "bisect for the
 * separation certificate" — de Casteljau subdivision expressed in the basis the rest of the file uses,
 * rather than as a second representation to keep in sync.
 */
function reparamPoly(c: Poly, alpha: number, beta: number): Poly {
  const n = c.length - 1;
  const out = new Array<number>(c.length).fill(0);
  for (let j = 0; j <= n; j++) {
    let s = 0;
    for (let k = j; k <= n; k++) {
      const ck = c[k]!;
      if (ck === 0) continue;
      s += ck * binom(k, j) * Math.pow(alpha, k - j);
    }
    out[j] = s * Math.pow(beta, j);
  }
  return out;
}

/**
 * Power basis → Bernstein basis on [0, 1].
 *
 * The Bernstein coefficients BOUND the polynomial: min(b) ≤ p(s) ≤ max(b) for every s in [0,1]. That
 * is the convex-hull property of Bézier curves, and it is what turns "I sampled it and saw nothing
 * wrong" into "no such point exists".
 */
export function bernsteinFromPower(c: Poly): number[] {
  const n = c.length - 1;
  const out = new Array<number>(n + 1).fill(0);
  for (let j = 0; j <= n; j++) {
    let s = 0;
    for (let k = 0; k <= j; k++) s += (binom(j, k) / binom(n, k)) * c[k]!;
    out[j] = s;
  }
  return out;
}

/**
 * Dense linear solve, Gaussian elimination with PARTIAL PIVOTING, in place on copies.
 *
 * Partial pivoting is not optional here: the trajectory system's rows mix values of order 1 (a
 * position constraint) with values of order 7!/T⁶ (a sixth-derivative continuity constraint), so the
 * unpivoted elimination loses most of its digits on any segment shorter than a second. Throws on a
 * singular system rather than returning a plausible vector of infinities.
 */
export function solveLinear(matrix: readonly number[][], rhs: readonly number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row, i) => {
    if (row.length !== n) {
      throw new Error(`solveLinear: row ${i} has ${row.length} columns for a ${n}×${n} system`);
    }
    return [...row];
  });
  if (a.length !== n) throw new Error(`solveLinear: ${a.length} rows for ${n} unknowns`);
  const b = [...rhs];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(a[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(a[r]![col]!);
      if (v > best) {
        best = v;
        pivot = r;
      }
    }
    if (!(best > 0)) {
      throw new Error(
        `solveLinear: the system is singular at column ${col} — the constraints are not independent`,
      );
    }
    if (pivot !== col) {
      const tmp = a[col]!;
      a[col] = a[pivot]!;
      a[pivot] = tmp;
      const tb = b[col]!;
      b[col] = b[pivot]!;
      b[pivot] = tb;
    }
    const prow = a[col]!;
    const pv = prow[col]!;
    for (let r = col + 1; r < n; r++) {
      const row = a[r]!;
      const f = row[col]! / pv;
      if (f === 0) continue;
      for (let k = col; k < n; k++) row[k] = row[k]! - f * prow[k]!;
      b[r] = b[r]! - f * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    const row = a[r]!;
    let s = b[r]!;
    for (let k = r + 1; k < n; k++) s -= row[k]! * x[k]!;
    x[r] = s / row[r]!;
  }
  return x;
}

// ── Trajectories ─────────────────────────────────────────────────────────────────────────────────────

/** Coefficients are in the segment-local parameter τ = (t − t0)/durationS, which is what keeps the
 *  8N×8N system conditioned — in raw seconds the τ⁷ column of a 30-second segment is 2·10¹⁰. */
export interface TrajectorySegment {
  t0Seconds: number;
  t1Seconds: number;
  durationS: number;
  /** x, y, z, each a degree-7 polynomial in τ ∈ [0, 1], in millimetres. */
  axes: [Poly, Poly, Poly];
}

/** How many coefficients a degree-7 (minimum-snap) segment carries, per axis. */
const COEFFS = 8;
/** Derivative orders held continuous at an interior knot — 1..6, the natural conditions for snap. */
const CONTINUITY_ORDERS = [1, 2, 3, 4, 5, 6] as const;

/**
 * A piecewise-polynomial position trajectory in mm, parameterized by show time in seconds.
 *
 * OUTSIDE its support the drone HOLDS: position clamps to the first/last waypoint and every derivative
 * is zero. That is not a fallback, it is the plan — a drone that has finished its route is hovering at
 * its last waypoint, and it still occupies airspace, which is why the separation certificate covers the
 * held intervals too rather than quietly stopping when the shorter route ends.
 */
export class Trajectory {
  readonly segments: readonly TrajectorySegment[];
  readonly startSeconds: number;
  readonly endSeconds: number;
  private readonly firstAt: V3;
  private readonly lastAt: V3;

  constructor(segments: TrajectorySegment[]) {
    if (segments.length === 0) throw new Error("Trajectory: needs at least one segment");
    this.segments = segments;
    this.startSeconds = segments[0]!.t0Seconds;
    this.endSeconds = segments[segments.length - 1]!.t1Seconds;
    this.firstAt = this.evalSegment(segments[0]!, 0, 0);
    const last = segments[segments.length - 1]!;
    this.lastAt = this.evalSegment(last, 1, 0);
  }

  private evalSegment(seg: TrajectorySegment, tau: number, order: number): V3 {
    const out: V3 = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      let c = seg.axes[axis]!;
      for (let k = 0; k < order; k++) c = scalePoly(derivPoly(c), 1 / seg.durationS);
      out[axis] = evalPoly(c, tau);
    }
    return out;
  }

  /** The `order`-th time derivative at show time `t` (mm, mm/s, mm/s², …). Held outside the support. */
  sample(t: number, order = 0): V3 {
    if (order < 0 || !Number.isInteger(order)) {
      throw new Error(`Trajectory.sample: order must be a non-negative integer, got ${order}`);
    }
    if (t <= this.startSeconds) return order === 0 ? [...this.firstAt] : [0, 0, 0];
    if (t >= this.endSeconds) return order === 0 ? [...this.lastAt] : [0, 0, 0];
    for (const seg of this.segments) {
      if (t >= seg.t0Seconds && t < seg.t1Seconds) {
        return this.evalSegment(seg, (t - seg.t0Seconds) / seg.durationS, order);
      }
    }
    // Unreachable: the segments tile [start, end) exactly. Named rather than silently returning zero.
    throw new Error(
      `Trajectory.sample: ${t}s fell between segments — the segment list is not a tiling`,
    );
  }

  /** Every knot time, in order — the boundaries a piecewise certificate must not straddle. */
  knots(): number[] {
    return [this.segments[0]!.t0Seconds, ...this.segments.map((s) => s.t1Seconds)];
  }
}

function assertWaypoints(route: DroneRoute): void {
  const w = route.waypoints;
  if (w.length < 2) {
    throw new Error(
      `choreography route "${route.feature}": a trajectory needs at least 2 waypoints, got ${w.length}`,
    );
  }
  for (let i = 0; i < w.length; i++) {
    const p = w[i]!;
    if (!Number.isFinite(p.tSeconds)) {
      throw new Error(`choreography route "${route.feature}": waypoint ${i} has a non-finite time`);
    }
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(p.atMm[a]!)) {
        throw new Error(
          `choreography route "${route.feature}": waypoint ${i} has a non-finite coordinate`,
        );
      }
    }
    if (i > 0 && !(p.tSeconds > w[i - 1]!.tSeconds)) {
      throw new Error(
        `choreography route "${route.feature}": waypoint times must strictly increase — ` +
          `waypoint ${i} is at ${p.tSeconds}s, after ${w[i - 1]!.tSeconds}s`,
      );
    }
  }
}

/**
 * THE MINIMUM-SNAP TRAJECTORY through `waypoints`, at rest (v = a = j = 0) at both ends.
 *
 * Solves the Euler–Lagrange system described in the file header: degree-7 pieces, C⁶ at every interior
 * knot, interpolating every waypoint exactly. The result is the unique minimizer of ∫‖p⁗‖² dt over
 * interpolants satisfying the same boundary conditions — a claim `choreography.test.ts` checks against
 * the variational principle itself rather than against this code, by perturbing the interior
 * derivatives and confirming the cost goes up.
 *
 * The three axes are INDEPENDENT: the cost functional is a sum over axes with no cross terms and the
 * constraints are per axis, so the 24N×24N problem is three 8N×8N problems. That is exact, not a
 * decoupling approximation.
 */
export function minimumSnapTrajectory(route: DroneRoute): Trajectory {
  assertWaypoints(route);
  const w = route.waypoints;
  const n = w.length - 1; // segments
  const durations = new Array<number>(n);
  for (let i = 0; i < n; i++) durations[i] = w[i + 1]!.tSeconds - w[i]!.tSeconds;

  const size = COEFFS * n;
  const axesCoeffs: number[][] = [];
  for (let axis = 0; axis < 3; axis++) {
    const matrix: number[][] = [];
    const rhs: number[] = [];
    const row = (): number[] => new Array<number>(size).fill(0);

    // 1. Interpolation: each segment starts and ends on its waypoints. This is the only place the
    //    authored positions enter, which is why "the trajectory passes through its waypoints" is an
    //    identity rather than an approximation.
    for (let i = 0; i < n; i++) {
      const r0 = row();
      r0[COEFFS * i] = 1;
      matrix.push(r0);
      rhs.push(w[i]!.atMm[axis]!);
      const r1 = row();
      for (let k = 0; k < COEFFS; k++) r1[COEFFS * i + k] = 1; // p(τ=1) = Σ c_k
      matrix.push(r1);
      rhs.push(w[i + 1]!.atMm[axis]!);
    }

    // 2. Continuity of derivatives 1..6 at each interior knot, in TIME (hence the 1/T^k scaling).
    for (let i = 1; i < n; i++) {
      const Tl = durations[i - 1]!;
      const Tr = durations[i]!;
      for (const k of CONTINUITY_ORDERS) {
        const r = row();
        const sl = 1 / Math.pow(Tl, k);
        for (let m = k; m < COEFFS; m++) r[COEFFS * (i - 1) + m] = falling(m, k) * sl;
        r[COEFFS * i + k] = -falling(k, k) / Math.pow(Tr, k);
        matrix.push(r);
        rhs.push(0);
      }
    }

    // 3. Clamped endpoints: at rest, with zero acceleration and zero jerk, at the first and last
    //    waypoint. A show starts from a hover and returns to one; a nonzero endpoint derivative would
    //    be a trajectory that begins mid-manoeuvre with no way to have got there.
    for (const k of [1, 2, 3] as const) {
      const rStart = row();
      rStart[k] = falling(k, k) / Math.pow(durations[0]!, k);
      matrix.push(rStart);
      rhs.push(0);

      const rEnd = row();
      const Te = durations[n - 1]!;
      const se = 1 / Math.pow(Te, k);
      for (let m = k; m < COEFFS; m++) rEnd[COEFFS * (n - 1) + m] = falling(m, k) * se;
      matrix.push(rEnd);
      rhs.push(0);
    }

    if (matrix.length !== size) {
      throw new Error(
        `choreography route "${route.feature}": built ${matrix.length} constraints for ${size} ` +
          `unknowns — the minimum-snap system must be square`,
      );
    }
    axesCoeffs.push(solveLinear(matrix, rhs));
  }

  return new Trajectory(assemble(w, durations, axesCoeffs));
}

/** m·(m−1)···(m−k+1) — the coefficient of τ^(m−k) in the k-th derivative of τ^m. */
function falling(m: number, k: number): number {
  let f = 1;
  for (let i = 0; i < k; i++) f *= m - i;
  return f;
}

function assemble(
  w: readonly Waypoint[],
  durations: readonly number[],
  axesCoeffs: readonly number[][],
): TrajectorySegment[] {
  const segments: TrajectorySegment[] = [];
  for (let i = 0; i < durations.length; i++) {
    const axes: [Poly, Poly, Poly] = [[], [], []];
    for (let axis = 0; axis < 3; axis++) {
      axes[axis] = axesCoeffs[axis]!.slice(COEFFS * i, COEFFS * (i + 1));
    }
    segments.push({
      t0Seconds: w[i]!.tSeconds,
      t1Seconds: w[i + 1]!.tSeconds,
      durationS: durations[i]!,
      axes,
    });
  }
  return segments;
}



// ── The cost functional ──────────────────────────────────────────────────────────────────────────────

// 4-point Gauss–Legendre on [0, 1]. Exact for polynomials up to degree 7; the integrand here is the
// square of a degree-3 polynomial, so this quadrature is EXACT and the "integral" carries no error at
// all — which is what lets the optimality test use a tight tolerance honestly.
const GL_NODES = [
  0.5 - 0.5 * 0.8611363115940526,
  0.5 - 0.5 * 0.3399810435848563,
  0.5 + 0.5 * 0.3399810435848563,
  0.5 + 0.5 * 0.8611363115940526,
] as const;
const GL_WEIGHTS = [
  0.5 * 0.3478548451374538,
  0.5 * 0.6521451548625461,
  0.5 * 0.6521451548625461,
  0.5 * 0.3478548451374538,
] as const;




// ── The safety certificate ───────────────────────────────────────────────────────────────────────────

/** How deep the bisection may go before the certificate gives up and says so. 2^24 is a sub-microsecond
 *  interval on a minute-long show; the Bernstein bound converges quadratically, so reaching this depth
 *  means the constraint is tangent, not that the depth is too small. */
const MAX_BISECTION_DEPTH = 24;
/** Total sub-intervals one certificate may examine. Exhausting it THROWS — a certificate that ran out
 *  of budget has proven nothing, and returning "no violations" from it would be the exact silent-pass
 *  this whole mechanism exists to prevent. */
const BISECTION_BUDGET = 200_000;

interface Budget {
  left: number;
}

/**
 * Is `p(s) ≥ 0` for EVERY s in [0,1]? A proof, not a sample.
 *
 * Bernstein coefficients bound the polynomial below; where the bound is inconclusive the interval is
 * bisected and the bound tightens. `false` means "not proven", which for a safety property is treated
 * as a violation and investigated — never as a pass.
 */
function provablyNonNegative(c: Poly, depth: number, budget: Budget, what: string): boolean {
  if (budget.left-- <= 0) {
    throw new Error(
      `choreography: the ${what} certificate exhausted its subdivision budget of ${BISECTION_BUDGET} ` +
        `intervals — the constraint is grazing its limit and cannot be proven either way`,
    );
  }
  const b = bernsteinFromPower(c);
  let min = Infinity;
  for (const v of b) if (v < min) min = v;
  if (min >= 0) return true;
  if (depth === 0) return false;
  return (
    provablyNonNegative(reparamPoly(c, 0, 0.5), depth - 1, budget, what) &&
    provablyNonNegative(reparamPoly(c, 0.5, 0.5), depth - 1, budget, what)
  );
}

/** The minimizing point of `p` on [0,1] — dense scan then a deterministic golden-section refinement.
 *  Used only to REPORT where a failed certificate went wrong; never to decide whether it failed. */
function argMinOnUnit(c: Poly): { s: number; value: number } {
  const N = 512;
  let bestS = 0;
  let bestV = evalPoly(c, 0);
  for (let i = 1; i <= N; i++) {
    const s = i / N;
    const v = evalPoly(c, s);
    if (v < bestV) {
      bestV = v;
      bestS = s;
    }
  }
  let lo = Math.max(0, bestS - 1 / N);
  let hi = Math.min(1, bestS + 1 / N);
  for (let i = 0; i < 80; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (evalPoly(c, m1) <= evalPoly(c, m2)) hi = m2;
    else lo = m1;
  }
  const s = 0.5 * (lo + hi);
  const v = evalPoly(c, s);
  return v <= bestV ? { s, value: v } : { s: bestS, value: bestV };
}

/**
 * One axis of one trajectory, restricted to [a, b] and expressed in s ∈ [0,1], as the `order`-th time
 * derivative. Outside the trajectory's support this is the HOLD: the endpoint position, or zero.
 *
 * `[a, b]` must lie inside a single segment (or entirely outside the support). Callers build the
 * interval list from the union of both trajectories' knots, which guarantees it.
 */
function axisPolyOn(traj: Trajectory, axis: number, a: number, b: number, order: number): Poly {
  const mid = 0.5 * (a + b);
  if (mid <= traj.startSeconds || mid >= traj.endSeconds) {
    const held = traj.sample(mid, 0);
    const c = new Array<number>(COEFFS).fill(0);
    if (order === 0) c[0] = held[axis]!;
    return c;
  }
  for (const seg of traj.segments) {
    if (mid >= seg.t0Seconds && mid < seg.t1Seconds) {
      let c = seg.axes[axis]!;
      for (let k = 0; k < order; k++) c = scalePoly(derivPoly(c), 1 / seg.durationS);
      return reparamPoly(c, (a - seg.t0Seconds) / seg.durationS, (b - a) / seg.durationS);
    }
  }
  throw new Error(`choreography: [${a}, ${b}] straddles no segment of a trajectory it should tile`);
}

function sumOfSquares(px: Poly, py: Poly, pz: Poly): Poly {
  return addPoly(addPoly(mulPoly(px, px), mulPoly(py, py)), mulPoly(pz, pz));
}

/** A pair of drones that could not be proven separated, with when and how close they actually get. */
export interface SeparationViolation {
  /** The two features, in sorted order so a report is stable. */
  a: string;
  b: string;
  atSeconds: number;
  /** The actual centre-to-centre distance at `atSeconds` (mm) — evaluated, not bounded. */
  distanceMm: number;
  requiredMm: number;
}

/**
 * Check EVERY pair of drones at EVERY instant of the show against the minimum separation.
 *
 * The intervals come from the UNION of both trajectories' knots plus the pair's overall span, so a
 * mid-segment crossing — the case waypoint-only checking sails straight past — is inside a single
 * polynomial piece and is caught by the certificate rather than by luck.
 */
export function checkSeparation(
  trajectories: ReadonlyMap<string, Trajectory>,
  minSeparationMm: number,
): SeparationViolation[] {
  if (!(minSeparationMm > 0)) {
    throw new Error(
      `choreography: minSeparationMm must be positive, got ${minSeparationMm} — a fleet with no ` +
        `separation envelope has not been checked, it has been waved through`,
    );
  }
  const ids = [...trajectories.keys()].sort();
  const out: SeparationViolation[] = [];
  const dmin2 = minSeparationMm * minSeparationMm;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const idA = ids[i]!;
      const idB = ids[j]!;
      const ta = trajectories.get(idA)!;
      const tb = trajectories.get(idB)!;
      const cuts = intervalsFor([ta, tb]);
      let worst: { at: number; d2: number } | null = null;
      let proven = true;
      for (const [a, b] of cuts) {
        const diff: Poly[] = [];
        for (let axis = 0; axis < 3; axis++) {
          diff.push(subPoly(axisPolyOn(ta, axis, a, b, 0), axisPolyOn(tb, axis, a, b, 0)));
        }
        const g = subPoly(sumOfSquares(diff[0]!, diff[1]!, diff[2]!), [dmin2]);
        const budget: Budget = { left: BISECTION_BUDGET };
        if (provablyNonNegative(g, MAX_BISECTION_DEPTH, budget, "separation")) continue;
        proven = false;
        const m = argMinOnUnit(g);
        const at = a + m.s * (b - a);
        const d2 = m.value + dmin2;
        if (!worst || d2 < worst.d2) worst = { at, d2 };
      }
      if (!proven && worst) {
        out.push({
          a: idA,
          b: idB,
          atSeconds: worst.at,
          distanceMm: Math.sqrt(Math.max(0, worst.d2)),
          requiredMm: minSeparationMm,
        });
      }
    }
  }
  return out;
}

/** The union of every trajectory's knots, as consecutive [a, b] intervals covering their whole span. */
function intervalsFor(trajs: readonly Trajectory[]): [number, number][] {
  const set = new Set<number>();
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of trajs) {
    for (const k of t.knots()) set.add(k);
    lo = Math.min(lo, t.startSeconds);
    hi = Math.max(hi, t.endSeconds);
  }
  set.add(lo);
  set.add(hi);
  const cuts = [...set].sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (cuts[i + 1]! > cuts[i]!) out.push([cuts[i]!, cuts[i + 1]!]);
  }
  return out;
}

/** A single drone leaving the authored envelope — floor, ceiling, geofence, speed or acceleration. */
export interface EnvelopeViolation {
  feature: string;
  kind: "floor" | "ceiling" | "geofence" | "speed" | "acceleration";
  atSeconds: number;
  /** The offending value, in the constraint's own unit (mm, mm from the geofence axis, mm/s, mm/s²). */
  value: number;
  limit: number;
}

/**
 * Check every drone against the floor, ceiling, geofence, speed limit and acceleration limit.
 *
 * The speed and acceleration limits are the answer to "a trajectory a drone physically cannot fly is
 * not a trajectory": they are certified over continuous time by exactly the same Bernstein bound, on
 * ‖v‖² and ‖a‖² rather than on separation. A show that exceeds them is REFUSED rather than
 * time-scaled — silently stretching a show's duration is a different show than the one authored, and
 * the author is the only one who can decide whether that is acceptable.
 */
export function checkEnvelope(
  trajectories: ReadonlyMap<string, Trajectory>,
  envelope: SafetyEnvelope,
): EnvelopeViolation[] {
  const out: EnvelopeViolation[] = [];
  for (const id of [...trajectories.keys()].sort()) {
    const traj = trajectories.get(id)!;
    const cuts = intervalsFor([traj]);
    for (const [a, b] of cuts) {
      const record = (
        g: Poly,
        kind: EnvelopeViolation["kind"],
        limit: number,
        toValue: (slack: number, limit: number) => number,
      ): void => {
        const budget: Budget = { left: BISECTION_BUDGET };
        if (provablyNonNegative(g, MAX_BISECTION_DEPTH, budget, kind)) return;
        const m = argMinOnUnit(g);
        out.push({
          feature: id,
          kind,
          atSeconds: a + m.s * (b - a),
          value: toValue(m.value, limit),
          limit,
        });
      };

      const z = axisPolyOn(traj, 2, a, b, 0);
      if (envelope.floorMm !== undefined) {
        record(subPoly(z, [envelope.floorMm]), "floor", envelope.floorMm, (v, l) => l + v);
      }
      if (envelope.ceilingMm !== undefined) {
        record(subPoly([envelope.ceilingMm], z), "ceiling", envelope.ceilingMm, (v, l) => l - v);
      }
      if (envelope.geofenceRadiusMm !== undefined) {
        const centre = envelope.geofenceCentreMm ?? ([0, 0, 0] as V3);
        const dx = subPoly(axisPolyOn(traj, 0, a, b, 0), [centre[0]]);
        const dy = subPoly(axisPolyOn(traj, 1, a, b, 0), [centre[1]]);
        const r2 = envelope.geofenceRadiusMm * envelope.geofenceRadiusMm;
        const g = subPoly([r2], addPoly(mulPoly(dx, dx), mulPoly(dy, dy)));
        record(g, "geofence", envelope.geofenceRadiusMm, (v, _l) => Math.sqrt(Math.max(0, r2 - v)));
      }
      if (envelope.maxSpeedMmPerS !== undefined) {
        const s2 = envelope.maxSpeedMmPerS * envelope.maxSpeedMmPerS;
        const v2 = sumOfSquares(
          axisPolyOn(traj, 0, a, b, 1),
          axisPolyOn(traj, 1, a, b, 1),
          axisPolyOn(traj, 2, a, b, 1),
        );
        record(subPoly([s2], v2), "speed", envelope.maxSpeedMmPerS, (v, _l) =>
          Math.sqrt(Math.max(0, s2 - v)),
        );
      }
      if (envelope.maxAccelMmPerS2 !== undefined) {
        const m2 = envelope.maxAccelMmPerS2 * envelope.maxAccelMmPerS2;
        const a2 = sumOfSquares(
          axisPolyOn(traj, 0, a, b, 2),
          axisPolyOn(traj, 1, a, b, 2),
          axisPolyOn(traj, 2, a, b, 2),
        );
        record(subPoly([m2], a2), "acceleration", envelope.maxAccelMmPerS2, (v, _l) =>
          Math.sqrt(Math.max(0, m2 - v)),
        );
      }
    }
  }
  return out;
}

/** The closest the fleet ever gets, and when — reported so a passing show still says by how much it
 *  passed. Evaluated by scan-and-refine on the exact difference polynomials, not bounded. */
export function closestApproach(
  trajectories: ReadonlyMap<string, Trajectory>,
): { a: string; b: string; atSeconds: number; distanceMm: number } | null {
  const ids = [...trajectories.keys()].sort();
  let best: { a: string; b: string; atSeconds: number; distanceMm: number } | null = null;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const ta = trajectories.get(ids[i]!)!;
      const tb = trajectories.get(ids[j]!)!;
      for (const [a, b] of intervalsFor([ta, tb])) {
        const diff: Poly[] = [];
        for (let axis = 0; axis < 3; axis++) {
          diff.push(subPoly(axisPolyOn(ta, axis, a, b, 0), axisPolyOn(tb, axis, a, b, 0)));
        }
        const m = argMinOnUnit(sumOfSquares(diff[0]!, diff[1]!, diff[2]!));
        const d = Math.sqrt(Math.max(0, m.value));
        if (!best || d < best.distanceMm) {
          best = { a: ids[i]!, b: ids[j]!, atSeconds: a + m.s * (b - a), distanceMm: d };
        }
      }
    }
  }
  return best;
}

// ── Planning ─────────────────────────────────────────────────────────────────────────────────────────

/** A show that has been generated AND proven safe. No planner constructs one today. */
export interface ShowPlan {
  trajectories: ReadonlyMap<string, Trajectory>;
  envelope: SafetyEnvelope;
  startSeconds: number;
  endSeconds: number;
  /** The fleet's closest approach over the whole show (mm), and when. Null for a one-drone show. */
  closest: { a: string; b: string; atSeconds: number; distanceMm: number } | null;
}


