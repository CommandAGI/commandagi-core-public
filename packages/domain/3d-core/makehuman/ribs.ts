/**
 * THE THORAX DETAIL CHANNEL — the rib cage as measured anatomy, and the displacement it puts on skin.
 *
 * `subdivision.ts` ends with a null: refinement takes the anterior thorax from 14.67 mm to 3.71 mm
 * sampling, and the measured relief at a fixed 10 mm ball goes DOWN, 0.51 → 0.19 mm, because most of
 * what the coarse chest reported was the faceting of its own quad grid. The surface can represent a
 * 19 mm groove; the data has no groove to represent, and it cannot acquire one from a macro target,
 * because every target is defined on the same 13,380 vertices and inherits their band limit exactly.
 * **This module is the missing information, and it comes from outside: a real rib cage and a real
 * measurement of how far a rib shows through skin.**
 *
 * ## What is baked, and why it is a rib cage rather than a per-vertex map
 *
 * `data/thorax-ribs.json.gz` holds **twelve rib centrelines with a per-vertex outward radius**, in the
 * body's own frame, plus the attenuation law. That is 30 KB and it is resolution-independent: phase,
 * thickness and displacement are evaluated per surface point at whatever refinement the caller is
 * rendering, so nothing is ever sampled onto a grid coarse enough to alias the 31 mm rib pitch away —
 * which is the exact failure that produced the null in the first place. A baked per-vertex map would
 * have to be stored at level 2 (214,050 vertices) to avoid that, and would then be wrong for level 1.
 *
 * TWELVE, not twenty-four, and that is the mirror anchor rather than a saving. hm08 is EXACTLY
 * mirror-symmetric — 19,158 vertices pairing with residual 0 in double precision — and a real subject's
 * rib cage is not. The bake averages each left/right pair onto one side; every query here folds through
 * `|x|`, and `|−a| === a` exactly, so a vertex and its mirror partner take bit-identical decisions and
 * receive displacement vectors that are exact negations in x. The direction is the radial one from the
 * nearest rib centreline, NOT the surface normal, for the same reason: area-weighted vertex normals are
 * accumulated in traversal order, so two mirror-partner vertices get normals that differ in the last
 * ulp, and displacing along them would silently spend the sharpest correctness anchor this port has.
 *
 * ## The law, and what would refute it
 *
 * A skin point at soft-tissue thickness `t` over the rib cage carries a corrugation of amplitude
 *
 *     A(t) = amplitudeMm · exp(−t / decayMm) · W(azimuth) · R(rib)   [as a 10 mm ball probe reports it]
 *
 * with the geometric shape `cos(2π · phase)`, phase 0 over a rib centreline and 0.5 mid intercostal
 * space. Three of those four factors are measurements against something that is not this code:
 *
 *   • `decayMm` is fitted from CT skin and compared with **pitch / 2π**, which is what Laplace's
 *     equation says about a surface corrugation of that wavenumber decaying away from its boundary.
 *     The prediction never touches the skin data. Measured 5.06 mm against a predicted 4.94 mm.
 *   • `W(azimuth)` is measured and is **zero on the anterior chest** — where costal cartilage and
 *     pectoralis fill the intercostal spaces — rising to 1 on the anterolateral wall. A uniform
 *     waveform would put ribs on a sternum, so this is a correctness factor, not a polish factor.
 *   • The amplitude is a projection onto a regressor built only from rib centrelines. The obvious
 *     alternative — the high-pass of the skin's own distance-to-bone field — is a SELF-CORRELATION
 *     and reports a large effect with the wrong sign; the bake's controls (a double-frequency wave, a
 *     shuffled phase) are what keep that honest, and they sit in the artifact.
 *
 * ## The modulation is geometry, not a curve someone drew
 *
 * The rib cage is anchored to the body's own thoracic joints (`spine-3` and `l-clavicle`), which the
 * `muscle` and `weight` targets leave in place. So a heavier body moves its SKIN outward while the ribs
 * stay put, `t` grows, and `exp(−t / 5 mm)` collapses on its own. Nothing here reads the `weight`
 * parameter; there is no amplitude slider to get wrong. That is the whole physical claim, and it is
 * what `ribs.test.ts`'s must-fail control tests.
 *
 * ## What must never be claimed
 *
 * Visible rib relief here is **not a body-composition measurement**. It is a displacement whose
 * amplitude is a function of a geometric thickness on a body fitted to nobody, calibrated on seven CT
 * subjects who were hospital patients rather than athletes. The leanest chest wall in that cohort is
 * about 8 mm, so a runner's 3–5 mm is an EXTRAPOLATION of a measured exponential, and
 * `registration.residualRmsMm` says how far the anatomy it rests on may be from this body's.
 */

/** The rib labels, in the order the bake reads them. Left 1–12 then right 1–12. */
export const RIB_LABELS: readonly string[] = (() => {
  const out: string[] = [];
  for (const side of ["left", "right"]) for (let i = 1; i <= 12; i++) out.push(`rib_${side}_${i}`);
  return out;
})();

/** Bumped when the artifact's shape changes; `decodeThoraxRibs` refuses anything else. */
export const THORAX_RIB_FORMAT = "thorax-ribs-1";

export interface ThoraxRib {
  /** `rib_1` … `rib_12`, one side, with the left/right pair already averaged. */
  readonly label: string;
  /** Interleaved xyz in the reference body's frame, millimetres, x ≥ 0. */
  readonly points: readonly number[];
  /** Outward half-thickness at each centreline vertex, millimetres. */
  readonly radius: readonly number[];
  /** Degrees from straight anterior at each centreline vertex, 0 … 180. */
  readonly azimuth: readonly number[];
}

export interface ThoraxRibModel {
  readonly format: string;
  /** The TotalSegmentator subject whose rib cage this is. Named, because it is a chimera. */
  readonly subject: string;
  /** The subjects the law was fitted over. */
  readonly cohort: readonly string[];
  readonly source: { dataset: string; license: string; attribution: string };
  readonly ribs: readonly ThoraxRib[];
  /**
   * The thoracic axis's anteroposterior position in the reference body's frame, millimetres.
   *
   * Its x is 0 by construction — the model is folded about the midsagittal plane — so one number
   * fixes the whole axis. Azimuth is measured about it, and it has to be measured about the AXIS
   * rather than read off the nearest rib: a rib's bone ends on the anterolateral wall and costal
   * cartilage carries on to the sternum, so no centreline ever reaches straight anterior.
   */
  readonly thoracicAxisZMm: number;
  /** Signed correction from the tube approximation to the voxel measurement the law was fitted on. */
  readonly tubeThicknessOffsetMm: number;
  readonly law: {
    readonly pitchMm: number;
    readonly decayMm: number;
    readonly laplaceDecayMm: number;
    readonly amplitudeMm: number;
    /**
     * The thinnest chest wall the exponential was fitted at, millimetres.
     *
     * A hard floor on the thickness the law is evaluated at, and the reason is the structural-machine
     * bar rather than caution: below this there is no measurement. The cohort is hospital patients,
     * whose leanest anterolateral chest wall is about 7 mm, and `exp(−t / 5.1)` doubles every 3.5 mm —
     * so letting `t` run to zero would turn a 2× extrapolation into a 7× amplitude and hand the
     * renderer a number no CT ever produced. It also absorbs the registration's own failures: where
     * the fit puts a rib outside the skin, `t` is negative, and without the floor that vertex gets the
     * full unattenuated amplitude as a spike.
     */
    readonly thicknessFloorMm: number;
    readonly ballGainAt10Mm: number;
    readonly azimuthEdges: readonly number[];
    readonly azimuthWeight: readonly number[];
    readonly ribWeight: readonly number[];
    readonly bins: readonly { t: number; amplitude: number; se: number; n: number }[];
    readonly controls: { doubleFrequency: number; shuffledPhase: number };
  };
  readonly registration: {
    /** Lateral, craniocaudal and anteroposterior scales — three, because a CT subject is supine. */
    readonly lateralScale: number;
    readonly verticalScale: number;
    readonly depthScale: number;
    readonly apOffsetMm: number;
    readonly hm08SuprasternaleY: number;
    readonly hm08SuprasternaleZ: number;
    readonly residualRmsMm: number;
    readonly residualP90Mm: number;
    readonly residualSamples: number;
    readonly tubeVsVoxelRmsMm: number;
    /** The reference body's own thoracic joints — what {@link fitThoraxRibs} re-anchors onto. */
    readonly referenceJoints: { spine3: readonly number[]; clavicle: readonly number[] };
    /** Median |left − mirrored right| discarded when the two sides were averaged, millimetres. */
    readonly mirrorFoldMedianMm: number;
  };
}

/**
 * Decode the artifact from its raw (already un-gzipped) bytes.
 *
 * Bytes rather than a path because the engine never reads a file — `corpus.ts` and `test-support.ts`
 * are the two places that know where data comes from, and this follows them.
 */
export function decodeThoraxRibs(bytes: Uint8Array): ThoraxRibModel {
  const model = JSON.parse(new TextDecoder().decode(bytes)) as ThoraxRibModel;
  if (model.format !== THORAX_RIB_FORMAT)
    throw new Error(`thorax rib model has format ${model.format}, expected ${THORAX_RIB_FORMAT}`);
  if (model.ribs.length !== 12)
    throw new Error(`thorax rib model has ${model.ribs.length} ribs, expected 12 (one side, folded)`);
  for (const rib of model.ribs) {
    if (rib.points.length !== rib.radius.length * 3 || rib.radius.length !== rib.azimuth.length)
      throw new Error(`${rib.label}: points/radius/azimuth disagree on vertex count`);
    if (rib.radius.length < 4) throw new Error(`${rib.label}: ${rib.radius.length} centreline vertices`);
    for (let i = 0; i < rib.radius.length; i++)
      if (rib.points[i * 3]! < 0)
        throw new Error(`${rib.label}: vertex ${i} has x < 0 — the model is folded to one side`);
  }
  return model;
}

// =================================================================================================
// Fitting the cage onto a body
// =================================================================================================

/**
 * Re-anchor the baked rib cage onto ANOTHER body, through that body's own thoracic joints.
 *
 * A similarity about `spine-3`, scaled by the ratio of the `spine-3` → `l-clavicle` span. Those two
 * joints are vertex-group centroids on the morphed mesh, so they follow `height` and `proportions`
 * (a taller body gets a taller rib cage, correctly) and are **unmoved by `muscle` and `weight`**
 * (measured: identical to the millimetre across the whole weight axis). That invariance is not a
 * convenience — it is the mechanism. The skin moves and the skeleton does not, so soft-tissue
 * thickness is a consequence of the macro state rather than a second thing to keep in sync with it.
 */
export function fitThoraxRibs(
  model: ThoraxRibModel,
  joints: ReadonlyMap<string, readonly number[]>,
): ThoraxRibModel {
  const spine = joints.get("spine-3");
  const clavicle = joints.get("l-clavicle");
  if (!spine || !clavicle)
    throw new Error("fitting the thorax rib cage needs the spine-3 and l-clavicle joint centroids");
  const ref = model.registration.referenceJoints;
  const refSpan = Math.hypot(
    ref.clavicle[0]! - ref.spine3[0]!,
    ref.clavicle[1]! - ref.spine3[1]!,
    ref.clavicle[2]! - ref.spine3[2]!,
  );
  const span = Math.hypot(
    clavicle[0]! - spine[0]!,
    clavicle[1]! - spine[1]!,
    clavicle[2]! - spine[2]!,
  );
  if (!(refSpan > 1) || !(span > 1))
    throw new Error(`thoracic span is ${span} mm against a reference ${refSpan} mm`);
  const s = span / refSpan;
  const ribs = model.ribs.map((rib) => {
    const points = new Array<number>(rib.points.length);
    for (let i = 0; i < rib.radius.length; i++) {
      // x stays folded and unsigned: scaling a non-negative number by a positive one keeps it so.
      points[i * 3] = rib.points[i * 3]! * s;
      points[i * 3 + 1] = spine[1]! + (rib.points[i * 3 + 1]! - ref.spine3[1]!) * s;
      points[i * 3 + 2] = spine[2]! + (rib.points[i * 3 + 2]! - ref.spine3[2]!) * s;
    }
    return { ...rib, points, radius: rib.radius.map((r) => r * s) };
  });
  return {
    ...model,
    ribs,
    thoracicAxisZMm: spine[2]! + (model.thoracicAxisZMm - ref.spine3[2]!) * s,
    tubeThicknessOffsetMm: model.tubeThicknessOffsetMm * s,
  };
}

// =================================================================================================
// Following a pose
// =================================================================================================

/**
 * One spine bone as the rib cage rides it: where it is at rest, and what the pose does to it.
 *
 * `matrix` is a SKINNING matrix — `skinMatrices(armature, pose)[i]`, rest → posed — so the cage rides
 * exactly the transform the skin over it rides, and the two cannot drift apart by construction.
 */
export interface ThoraxSpineBone {
  /** Rest head, in the frame the FITTED rib model is expressed in, millimetres. */
  readonly head: readonly number[];
  /** Rest tail. */
  readonly tail: readonly number[];
  /** Column-major 4×4, rest → posed. */
  readonly matrix: readonly number[];
}

/**
 * The rib cage bound to the spine chain, precomputed once per pose.
 *
 * **The pose is undone on the QUERY rather than applied to the cage, and that is not an optimisation.**
 * The baked model holds twelve ribs, one side, folded through `|x|`, and every decision in
 * {@link thoraxDetailAt} is taken on the folded coordinate — that fold is the reason hm08's exact
 * mirror symmetry survives the channel at all. A posed rib cage is not foldable: after a side-bend or a
 * twist the left and right ribs are genuinely in different places and one side no longer describes
 * both. So the cage stays in the body's rest frame, where the fold is TRUE, and the query walks back
 * into it. The two are the same binding written the other way round, and only this way round can be
 * evaluated.
 *
 * WITHOUT THIS the relief stays where the rest skeleton was while the skin moves — which does not read
 * as "the ribs did not follow", it reads as ribs SLIDING UNDER THE SKIN, and that is worse on screen
 * than having no ribs at all.
 */
export interface ThoraxSpinePose {
  /** Posed → rest, per bone. */
  readonly inverse: readonly (readonly number[])[];
  /** Rest → posed, per bone; only the rotation part is used, to carry a displacement forward. */
  readonly forward: readonly (readonly number[])[];
  /** The POSED chain, `bones.length + 1` vertices interleaved xyz — what a query is projected onto. */
  readonly chain: readonly number[];
}

/** Blend of at most two adjacent bones. Two, because the chain is 1-D and a point sits between two links. */
interface ChainBlend {
  readonly i0: number;
  readonly w0: number;
  readonly i1: number;
  readonly w1: number;
}

function transformPoint(m: readonly number[], x: number, y: number, z: number): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/**
 * Bind the rib cage to a spine chain. The chain must run proximal-first and be contiguous
 * (`bones[i].tail === bones[i+1].head`), which is what makes a single arc-length parameter meaningful.
 */
export function bindThoraxSpine(bones: readonly ThoraxSpineBone[]): ThoraxSpinePose {
  if (bones.length < 2)
    throw new Error(`binding the rib cage to a spine needs a chain, got ${bones.length} bone(s)`);
  const chain: number[] = [];
  const inverse: number[][] = [];
  const forward: number[][] = [];
  for (let i = 0; i < bones.length; i++) {
    const bone = bones[i]!;
    if (bone.matrix.length !== 16) throw new Error(`spine bone ${i} has a ${bone.matrix.length}-element matrix`);
    // A gap between one bone's tail and the next one's head means these are not one chain, and the
    // arc-length blend below would interpolate across whatever is between them.
    if (i > 0) {
      const prev = bones[i - 1]!.tail;
      const gap = Math.hypot(prev[0]! - bone.head[0]!, prev[1]! - bone.head[1]!, prev[2]! - bone.head[2]!);
      if (gap > 1e-6) throw new Error(`spine bones ${i - 1} and ${i} are ${gap} mm apart, not a chain`);
    }
    const head = transformPoint(bone.matrix, bone.head[0]!, bone.head[1]!, bone.head[2]!);
    chain.push(head[0], head[1], head[2]);
    if (i === bones.length - 1) {
      const tail = transformPoint(bone.matrix, bone.tail[0]!, bone.tail[1]!, bone.tail[2]!);
      chain.push(tail[0], tail[1], tail[2]);
    }
    forward.push([...bone.matrix]);
    inverse.push(invert(bone.matrix));
  }
  return { inverse, forward, chain };
}

/** 4×4 inverse, cofactor. Local rather than imported from `../rig` so the channel stays free of the rig. */
function invert(m: readonly number[]): number[] {
  const a = (i: number) => m[i]!;
  const b00 = a(0) * a(5) - a(1) * a(4);
  const b01 = a(0) * a(6) - a(2) * a(4);
  const b02 = a(0) * a(7) - a(3) * a(4);
  const b03 = a(1) * a(6) - a(2) * a(5);
  const b04 = a(1) * a(7) - a(3) * a(5);
  const b05 = a(2) * a(7) - a(3) * a(6);
  const b06 = a(8) * a(13) - a(9) * a(12);
  const b07 = a(8) * a(14) - a(10) * a(12);
  const b08 = a(8) * a(15) - a(11) * a(12);
  const b09 = a(9) * a(14) - a(10) * a(13);
  const b10 = a(9) * a(15) - a(11) * a(13);
  const b11 = a(10) * a(15) - a(11) * a(14);
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  // A singular skinning matrix is a broken armature, and returning the identity would silently render
  // the rib cage at rest — the exact defect this module exists to remove.
  if (!(Math.abs(det) > 1e-12)) throw new Error("a spine bone's skinning matrix is singular");
  const d = 1 / det;
  return [
    (a(5) * b11 - a(6) * b10 + a(7) * b09) * d,
    (a(2) * b10 - a(1) * b11 - a(3) * b09) * d,
    (a(13) * b05 - a(14) * b04 + a(15) * b03) * d,
    (a(10) * b04 - a(9) * b05 - a(11) * b03) * d,
    (a(6) * b08 - a(4) * b11 - a(7) * b07) * d,
    (a(0) * b11 - a(2) * b08 + a(3) * b07) * d,
    (a(14) * b02 - a(12) * b05 - a(15) * b01) * d,
    (a(8) * b05 - a(10) * b02 + a(11) * b01) * d,
    (a(4) * b10 - a(5) * b08 + a(7) * b06) * d,
    (a(1) * b08 - a(0) * b10 - a(3) * b06) * d,
    (a(12) * b04 - a(13) * b02 + a(15) * b00) * d,
    (a(9) * b02 - a(8) * b04 - a(11) * b00) * d,
    (a(5) * b07 - a(4) * b09 - a(6) * b06) * d,
    (a(0) * b09 - a(1) * b07 + a(2) * b06) * d,
    (a(13) * b01 - a(12) * b03 - a(14) * b00) * d,
    (a(8) * b03 - a(9) * b01 + a(10) * b00) * d,
  ];
}

/**
 * Which links of the posed chain a point rides, and how much of each.
 *
 * Nearest segment, then a linear blend between the two links whose midpoints bracket it, so the map is
 * continuous across a joint. A hard nearest-bone choice would put a step in the phase field at every
 * vertebra and print a horizontal seam across the chest that no rib put there.
 */
function chainBlend(pose: ThoraxSpinePose, x: number, y: number, z: number): ChainBlend {
  const n = pose.inverse.length;
  let bestSeg = 0;
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i < n; i++) {
    const ax = pose.chain[i * 3]!;
    const ay = pose.chain[i * 3 + 1]!;
    const az = pose.chain[i * 3 + 2]!;
    const ex = pose.chain[i * 3 + 3]! - ax;
    const ey = pose.chain[i * 3 + 4]! - ay;
    const ez = pose.chain[i * 3 + 5]! - az;
    const len2 = ex * ex + ey * ey + ez * ez;
    if (!(len2 > 0)) throw new Error(`spine link ${i} has zero length`);
    const t = Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey + (z - az) * ez) / len2));
    const dx = x - (ax + ex * t);
    const dy = y - (ay + ey * t);
    const dz = z - (az + ez * t);
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      bestSeg = i;
      bestT = t;
    }
  }
  // Link i "owns" its own centre, at chain parameter i + 0.5. Between two centres the two links share
  // the point; past the first and last centre a single link owns it outright, because there is nothing
  // beyond the chain to blend towards.
  const s = bestSeg + bestT;
  if (s <= 0.5) return { i0: 0, w0: 1, i1: 0, w1: 0 };
  if (s >= n - 0.5) return { i0: n - 1, w0: 1, i1: n - 1, w1: 0 };
  const lower = Math.floor(s - 0.5);
  const f = s - 0.5 - lower;
  return { i0: lower, w0: 1 - f, i1: lower + 1, w1: f };
}

/** A posed point carried back into the rest frame the rib model lives in, with the blend that did it. */
function thoraxRestPoint(
  pose: ThoraxSpinePose,
  x: number,
  y: number,
  z: number,
): { x: number; y: number; z: number; weights: ChainBlend } {
  const w = chainBlend(pose, x, y, z);
  const a = transformPoint(pose.inverse[w.i0]!, x, y, z);
  if (w.w1 === 0) return { x: a[0], y: a[1], z: a[2], weights: w };
  const b = transformPoint(pose.inverse[w.i1]!, x, y, z);
  return {
    x: a[0] * w.w0 + b[0] * w.w1,
    y: a[1] * w.w0 + b[1] * w.w1,
    z: a[2] * w.w0 + b[2] * w.w1,
    weights: w,
  };
}

/** Carry a rest-frame direction forward through the same blend, renormalised. */
function rotateByPose(
  pose: ThoraxSpinePose,
  w: ChainBlend,
  d: readonly [number, number, number],
): [number, number, number] {
  const rot = (m: readonly number[]): [number, number, number] => [
    m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
    m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
    m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
  ];
  const a = rot(pose.forward[w.i0]!);
  let out: [number, number, number] = a;
  if (w.w1 !== 0) {
    const b = rot(pose.forward[w.i1]!);
    out = [a[0] * w.w0 + b[0] * w.w1, a[1] * w.w0 + b[1] * w.w1, a[2] * w.w0 + b[2] * w.w1];
  }
  const len = Math.hypot(out[0], out[1], out[2]);
  // A blend that cancels means two bones facing opposite ways, which is a broken chain rather than a
  // direction worth inventing.
  if (!(len > 1e-9)) throw new Error("the spine blend collapsed the rib's radial direction");
  return [out[0] / len, out[1] / len, out[2] / len];
}

// =================================================================================================
// The field
// =================================================================================================

interface CentrelineHit {
  rib: number;
  index: number;
  distance: number;
}

/**
 * How far outside the rib cage a point can be and still receive anything.
 *
 * `exp(−80 / 5.06)` is 1.3e-7 mm on a 1 mm amplitude, so beyond this the answer is zero to well below
 * single precision. The box exists so that a whole-body sweep does not run the centreline search over
 * a foot: 214,050 refined vertices against 12 polylines is otherwise the dominant cost of a rebuild.
 */
const REACH_MM = 80;

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const boundsCache = new WeakMap<ThoraxRibModel, Bounds>();

function ribBounds(model: ThoraxRibModel): Bounds {
  const cached = boundsCache.get(model);
  if (cached) return cached;
  const b: Bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
  for (const rib of model.ribs)
    for (let i = 0; i < rib.radius.length; i++) {
      const x = rib.points[i * 3]!;
      const y = rib.points[i * 3 + 1]!;
      const z = rib.points[i * 3 + 2]!;
      if (x < b.minX) b.minX = x;
      if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y;
      if (y > b.maxY) b.maxY = y;
      if (z < b.minZ) b.minZ = z;
      if (z > b.maxZ) b.maxZ = z;
    }
  boundsCache.set(model, b);
  return b;
}

function nearestVertex(model: ThoraxRibModel, x: number, y: number, z: number, only = -1): CentrelineHit {
  let best: CentrelineHit = { rib: -1, index: -1, distance: Infinity };
  for (let r = 0; r < model.ribs.length; r++) {
    if (only >= 0 && r !== only) continue;
    const rib = model.ribs[r]!;
    for (let i = 0; i < rib.radius.length; i++) {
      const dx = rib.points[i * 3]! - x;
      const dy = rib.points[i * 3 + 1]! - y;
      const dz = rib.points[i * 3 + 2]! - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < best.distance) best = { rib: r, index: i, distance: d };
    }
  }
  return best;
}

/** Piecewise-linear lookup of the azimuth weight profile. */
function azimuthWeight(model: ThoraxRibModel, azimuth: number): number {
  const { azimuthEdges: edges, azimuthWeight: weight } = model.law;
  for (let i = 0; i < weight.length; i++)
    if (azimuth >= edges[i]! && azimuth < edges[i + 1]!) {
      // Linear across the band centres, so the weight does not step at a band edge and print a seam
      // across the chest that no rib put there.
      const c0 = (edges[i]! + edges[i + 1]!) / 2;
      if (azimuth < c0) {
        if (i === 0) return weight[0]!;
        const cPrev = (edges[i - 1]! + edges[i]!) / 2;
        const u = (azimuth - cPrev) / (c0 - cPrev);
        return weight[i - 1]! + (weight[i]! - weight[i - 1]!) * u;
      }
      if (i === weight.length - 1) return weight[i]!;
      const cNext = (edges[i + 1]! + edges[i + 2]!) / 2;
      const u = (azimuth - c0) / (cNext - c0);
      return weight[i]! + (weight[i + 1]! - weight[i]!) * u;
    }
  return 0;
}

export interface ThoraxDetailSample {
  /** Soft-tissue thickness from this point to the nearest rib tube surface, millimetres. */
  readonly thicknessMm: number;
  /** 0 directly over a rib centreline, 0.5 mid intercostal space. */
  readonly phase: number;
  /** Degrees from straight anterior. */
  readonly azimuthDeg: number;
  /** Signed displacement along the outward radial direction, millimetres. */
  readonly displacementMm: number;
  /** Unit outward radial direction from the nearest rib centreline. */
  readonly direction: readonly [number, number, number];
}

/**
 * Everything the channel knows about one point, in the frame the rib model is expressed in.
 *
 * Returns `null` where the rib cage says nothing — outside its craniocaudal extent, on the far side of
 * the ribs, or in an azimuth band whose measured weight is zero. A null is the honest answer there and
 * it is why the abdomen and the back do not quietly acquire a corrugation.
 */
export function thoraxDetailAt(
  model: ThoraxRibModel,
  x: number,
  y: number,
  z: number,
  pose?: ThoraxSpinePose,
): ThoraxDetailSample | null {
  // THE POSE IS UNDONE ON THE QUERY, NOT APPLIED TO THE CAGE — see {@link bindThoraxSpine}. The rib
  // model only exists on one side, so it can only be read in a frame where the fold below is true, and
  // a twisted or side-bent thorax is not such a frame.
  if (pose) {
    const rest = thoraxRestPoint(pose, x, y, z);
    const sample = thoraxDetailAt(model, rest.x, rest.y, rest.z);
    if (!sample) return null;
    // The DISPLACEMENT is rotated forward, not the displaced point: `Σ wᵢ Mᵢ` applied to a position is
    // not the identity when the deltas are, so mapping the point through it would move every chest
    // vertex by the blend's own residual and report that as anatomy. Rotating the offset moves nothing
    // where the offset is zero.
    const d = rotateByPose(pose, rest.weights, sample.direction);
    return { ...sample, direction: d };
  }
  // FOLD. Every decision below is taken on |x|, so a vertex and its mirror partner run the identical
  // arithmetic on identical bits and can only differ by the sign restored at the very end.
  const fx = Math.abs(x);
  const box = ribBounds(model);
  if (
    fx > box.maxX + REACH_MM ||
    y < box.minY - REACH_MM ||
    y > box.maxY + REACH_MM ||
    z < box.minZ - REACH_MM ||
    z > box.maxZ + REACH_MM
  )
    return null;
  const a = nearestVertex(model, fx, y, z);
  if (a.rib < 0) return null;
  const ribA = model.ribs[a.rib]!;
  const cx = ribA.points[a.index * 3]!;
  const cy = ribA.points[a.index * 3 + 1]!;
  const cz = ribA.points[a.index * 3 + 2]!;
  const dx = fx - cx;
  const dy = y - cy;
  const dz = z - cz;
  const radial = Math.sqrt(dx * dx + dy * dy + dz * dz);
  // A point sitting on a centreline has no outward direction; there is nothing to displace along and
  // no correct one to invent.
  if (!(radial > 1e-9)) return null;
  const thickness = radial - ribA.radius[a.index]! - model.tubeThicknessOffsetMm;

  // The adjacent rib gives the intercostal axis. An end rib has only one neighbour, which is correct:
  // rib 1 and rib 12 each bound the cage.
  let b: CentrelineHit | null = null;
  for (const step of [-1, 1]) {
    const j = a.rib + step;
    if (j < 0 || j >= model.ribs.length) continue;
    const hit = nearestVertex(model, fx, y, z, j);
    if (!b || hit.distance < b.distance) b = hit;
  }
  if (!b) return null;
  const ribB = model.ribs[b.rib]!;
  const ex = ribB.points[b.index * 3]! - cx;
  const ey = ribB.points[b.index * 3 + 1]! - cy;
  const ez = ribB.points[b.index * 3 + 2]! - cz;
  const len2 = ex * ex + ey * ey + ez * ez;
  if (!(len2 > 25)) return null;
  const along = (dx * ex + dy * ey + dz * ez) / len2;
  // Beyond half a period on either side, the nearest rib is a different one and this pair says nothing.
  if (along < -0.5 || along > 1.5) return null;
  const phase = Math.min(Math.min(Math.abs(along), Math.abs(1 - along)), 0.5);

  const azimuth =
    (Math.abs(Math.atan2(fx, z - model.thoracicAxisZMm)) * 180) / Math.PI;
  const weight = azimuthWeight(model, azimuth) * (model.law.ribWeight[a.rib] ?? 0);
  if (weight === 0) return null;

  // The law is fitted to what a 10 mm ball probe REPORTS, and that probe passes only `ballGainAt10Mm`
  // of a feature at this pitch. The geometry to build is the true amplitude, so the gain is divided
  // out here — and the eval, which re-measures with the same probe, recovers the fitted number.
  const amplitude =
    (model.law.amplitudeMm / model.law.ballGainAt10Mm) *
    Math.exp(-Math.max(model.law.thicknessFloorMm, thickness) / model.law.decayMm) *
    weight;
  const displacement = amplitude * Math.cos(2 * Math.PI * phase);
  return {
    thicknessMm: thickness,
    phase,
    azimuthDeg: azimuth,
    displacementMm: displacement,
    // Unfold: the x component takes the sign the query had. `-a` is exact, so a mirror pair's two
    // directions are exact negations and the displaced surface stays exactly symmetric.
    direction: [(x < 0 ? -dx : dx) / radial, dy / radial, dz / radial],
  };
}

/**
 * Displace a surface in place-safe form: returns a NEW position array with the channel applied.
 *
 * `positions` is whatever the caller is about to draw — the refined surface, at the refinement level
 * they chose. Nothing here samples onto a fixed grid, so level 1 and level 2 both get the same
 * continuous field rather than two different approximations of it.
 */
export function displaceThorax(
  model: ThoraxRibModel,
  positions: ArrayLike<number>,
  pose?: ThoraxSpinePose,
): { positions: Float64Array; applied: number; maxMm: number } {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i++) out[i] = positions[i]!;
  let applied = 0;
  let maxMm = 0;
  for (let v = 0; v < positions.length / 3; v++) {
    const sample = thoraxDetailAt(
      model,
      positions[v * 3]!,
      positions[v * 3 + 1]!,
      positions[v * 3 + 2]!,
      pose,
    );
    if (!sample) continue;
    const d = sample.displacementMm;
    if (d === 0) continue;
    out[v * 3] = out[v * 3]! + sample.direction[0] * d;
    out[v * 3 + 1] = out[v * 3 + 1]! + sample.direction[1] * d;
    out[v * 3 + 2] = out[v * 3 + 2]! + sample.direction[2] * d;
    applied++;
    if (Math.abs(d) > maxMm) maxMm = Math.abs(d);
  }
  return { positions: out, applied, maxMm };
}
