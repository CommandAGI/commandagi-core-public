/**
 * OFFLINE BAKE — measure rib-to-skin anatomy out of TotalSegmentator CTs and emit
 * `../data/thorax-ribs.json.gz`, the rib tube model plus the attenuation law the detail channel runs on.
 *
 *   node --import tsx src/model/makehuman/tools/bake-thorax-ribs.ts \
 *       --data <dir of {id}__ct.nii.gz and {id}__segmentations__{label}.nii.gz> \
 *       --anatomy s1067 --calibration s0310,s0264,s0256,s1157,s1070,s1067,s0365 \
 *       --out src/model/makehuman/data/thorax-ribs.json.gz
 *
 * WHY THIS EXISTS. `../subdivision.ts` gave the chest somewhere to put a rib and found nothing there:
 * refinement is a low-pass filter, so it removed the coarse mesh's own faceting and left the anterior
 * thorax at 0.19 mm of relief against the face's 0.94 mm. The macro targets carry ~1 mm of
 * high-frequency content at 14.67 mm sampling and cannot carry more — they are defined on the same
 * 13,380 vertices as the mesh. **The missing thing is anatomy, and it has to come from outside.**
 *
 * WHAT MAKES THE SOURCE LEGITIMATE RATHER THAN CONVENIENT. TotalSegmentator's dataset release
 * (Zenodo 10047292, CC-BY-4.0) carries, per subject, `ct.nii.gz` AND `rib_left_1..12` /
 * `rib_right_1..12` — the same voxel grid of the same person. So rib-to-skin distance and the skin's
 * own shape are two readings of one scan, which is what turns "how far does a rib show through" from a
 * sculpting decision into a MEASUREMENT. `../provenance.ts` classifies it `mirror` and
 * `../data/NOTICE.md` carries the attribution CC-BY requires.
 *
 * WHAT IS MEASURED, and each one has something outside this file to be wrong against:
 *
 *   1. **Rib pitch** — centreline to centreline, ~31 mm, against published intercostal space widths of
 *      17.4–19.7 mm plus a rib's own width. It is not a free parameter.
 *   2. **The decay length** of rib-scale skin corrugation with soft-tissue thickness. A surface
 *      corrugation of wavenumber k decays as e^(−k·d) away from its boundary — that is Laplace's
 *      equation, not a curve fit — so the prediction is pitch / 2π ≈ 4.9 mm, computed from (1) and
 *      never from the skin. The measured value is fitted independently and printed beside it.
 *   3. **The amplitude** at each thickness, as the projection of the measured skin relief onto
 *      cos(2π·phase), where phase comes ONLY from rib centrelines. A regressor built from the skin's
 *      own distance-to-bone field self-correlates and reports a large spurious effect; this one cannot.
 *   4. **The azimuth profile.** The corrugation is absent (and slightly INVERTED) on the anterior chest,
 *      where costal cartilage and pectoralis fill the intercostal spaces, and strongest on the
 *      anterolateral wall. That is measured, not assumed, and it is why a uniform waveform would be
 *      wrong rather than merely crude.
 *
 * THE REGISTRATION IS THE HONEST WEAK POINT and it is reported rather than buried. The CT subject is not
 * hm08. Three of the four degrees of freedom are ANCHORED on landmarks both surfaces genuinely carry —
 * the midsagittal plane, and the **suprasternale** (the jugular notch), which is a standard
 * anthropometric landmark measured in ANSUR II and locatable on a CT's skin *and* cross-checkable
 * against the top of that subject's own sternum mask. The remaining two — a uniform scale and an
 * anteroposterior offset — are fitted by minimising the distance from the transformed CT skin to hm08's
 * refined surface, and the residual is written into the artifact. Anything downstream that wants to
 * know how much to trust a rib's position reads that number.
 */

import { gzipSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { readNifti, skinCloud, torsoMask, type Volume } from "./ct-volume";
import { buildGrid, nearest, type PointGrid } from "./point-grid";
import { setMakeHumanCorpus } from "../corpus";
import { buildMakeHumanFeature, createMakeHumanFeature } from "../feature";
import {
  MAX_SUBDIVISION_LEVEL,
  bodyCagePositions,
  makeHumanSubdivisionPlan,
  refineCage,
} from "../subdivision";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "../test-support";
import { skinWeightRows } from "../format";
import { normalizeSkinWeights } from "../weights";
import { RIB_LABELS, THORAX_RIB_FORMAT, type ThoraxRibModel } from "../ribs";

/** The ball radius every relief measurement here uses, in millimetres. Fixed in SPACE, not in neighbours. */
const BALL_MM = 10;

// =================================================================================================
// One subject
// =================================================================================================

interface BoneCloud {
  readonly xyz: Float64Array;
  /** 0..23 = ribs in {@link RIB_LABELS} order, 24 = costal cartilage. */
  readonly label: Uint8Array;
  readonly present: boolean[];
}

function loadBone(dir: string, id: string, ct: Volume): BoneCloud {
  const xyz: number[] = [];
  const label: number[] = [];
  const present: boolean[] = [];
  const names = [...RIB_LABELS, "costal_cartilages"];
  for (let L = 0; L < names.length; L++) {
    const m = readNifti(join(dir, `${id}__segmentations__${names[L]}.nii.gz`));
    if (m.nx !== ct.nx || m.ny !== ct.ny || m.nz !== ct.nz)
      throw new Error(`${id}/${names[L]}: ${m.nx}x${m.ny}x${m.nz} does not match the CT grid`);
    let count = 0;
    for (let k = 0; k < m.nz; k++)
      for (let j = 0; j < m.ny; j++)
        for (let i = 0; i < m.nx; i++)
          if (m.data[(k * m.ny + j) * m.nx + i]) {
            xyz.push(ct.ox + i * ct.sx, ct.oy + j * ct.sy, ct.oz + k * ct.sz);
            label.push(L);
            count++;
          }
    // An empty mask is a FIELD OF VIEW fact, not a missing file: a thorax study that stops at T10 has
    // no rib 12 to segment. It is recorded so the caller can assert a floor, never silently skipped.
    present.push(count > 0);
  }
  if (!present[names.length - 1]) throw new Error(`${id}: costal cartilage mask is empty`);
  return { xyz: Float64Array.from(xyz), label: Uint8Array.from(label), present };
}

interface Centrelines {
  /** One polyline per rib, ordered by azimuth. Empty when that rib is outside the field of view. */
  readonly lines: { xyz: number[][]; radius: number[]; azimuth: number[] }[];
  /** Transverse position of the thoracic axis in the source frame. */
  readonly axis: [number, number];
}

/**
 * Rib centrelines and outward radii, from the masks alone.
 *
 * A rib sweeps monotonically in azimuth about the thoracic axis, so binning its voxels by azimuth and
 * taking each bin's centroid gives the centreline with no curve fitting. The centreline — not the rib's
 * SURFACE — is what makes the intercostal phase below defined over a rib as well as between two: a
 * phase measured from surfaces silently drops every point that sits directly above a rib, because the
 * nearest surface point is then directly beneath it and the tangential offset is zero or negative.
 * That single mistake removes exactly the half of the signal that carries the peaks.
 */
function ribCentrelines(bone: BoneCloud, binDegrees = 4): Centrelines {
  let cx = 0;
  let cy = 0;
  let n = 0;
  for (let i = 0; i < bone.label.length; i++) {
    if (bone.label[i]! >= RIB_LABELS.length) continue;
    cx += bone.xyz[i * 3]!;
    cy += bone.xyz[i * 3 + 1]!;
    n++;
  }
  cx /= n;
  cy /= n;
  const lines: Centrelines["lines"] = [];
  for (let L = 0; L < RIB_LABELS.length; L++) {
    const bins = new Map<number, { sx: number; sy: number; sz: number; n: number; out: number }>();
    for (let i = 0; i < bone.label.length; i++) {
      if (bone.label[i] !== L) continue;
      const x = bone.xyz[i * 3]!;
      const y = bone.xyz[i * 3 + 1]!;
      const z = bone.xyz[i * 3 + 2]!;
      const key = Math.round((Math.atan2(y - cy, x - cx) * 180) / Math.PI / binDegrees);
      let b = bins.get(key);
      if (!b) bins.set(key, (b = { sx: 0, sy: 0, sz: 0, n: 0, out: 0 }));
      b.sx += x;
      b.sy += y;
      b.sz += z;
      b.n++;
    }
    const keys = [...bins.keys()].sort((a, b) => a - b);
    const xyz: number[][] = [];
    const radius: number[] = [];
    const azimuth: number[] = [];
    for (const key of keys) {
      const b = bins.get(key)!;
      // A bin holding one or two voxels locates no centre — it is a segmentation speck, not a rib.
      if (b.n < 4) continue;
      const c: [number, number, number] = [b.sx / b.n, b.sy / b.n, b.sz / b.n];
      // Outward radius: how far the rib's own voxels reach beyond the centreline, away from the axis.
      // That is the surface a skin point above the rib actually sees.
      const rx = c[0] - cx;
      const ry = c[1] - cy;
      const rl = Math.hypot(rx, ry) || 1;
      let out = 0;
      for (let i = 0; i < bone.label.length; i++) {
        if (bone.label[i] !== L) continue;
        const dx = bone.xyz[i * 3]! - c[0];
        const dy = bone.xyz[i * 3 + 1]! - c[1];
        const dz = bone.xyz[i * 3 + 2]! - c[2];
        if (dx * dx + dy * dy + dz * dz > 400) continue;
        const p = (dx * rx + dy * ry) / rl;
        if (p > out) out = p;
      }
      xyz.push(c);
      radius.push(out);
      // Azimuth from straight ANTERIOR (+y in RAS), unsigned: the left and right walls of one thorax
      // are the same anatomy, and the profile measured below has no side dependence.
      azimuth.push((Math.abs(Math.atan2(c[0] - cx, c[1] - cy)) * 180) / Math.PI);
    }
    lines.push({ xyz, radius, azimuth });
  }
  return { lines, axis: [cx, cy] };
}

interface Nearest {
  rib: number;
  index: number;
  distance: number;
}

function nearestCentreline(
  lines: Centrelines["lines"],
  x: number,
  y: number,
  z: number,
  only?: number,
): Nearest {
  let best: Nearest = { rib: -1, index: -1, distance: Infinity };
  for (let L = 0; L < lines.length; L++) {
    if (only !== undefined && L !== only) continue;
    const pts = lines[L]!.xyz;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const d = Math.hypot(p[0]! - x, p[1]! - y, p[2]! - z);
      if (d < best.distance) best = { rib: L, index: i, distance: d };
    }
  }
  return best;
}

/**
 * Intercostal phase in [0, 0.5]: 0 directly over a rib centreline, 0.5 mid intercostal space.
 * Derived from centrelines only.
 */
function intercostalPhase(
  lines: Centrelines["lines"],
  x: number,
  y: number,
  z: number,
): { phase: number; pitch: number; rib: number } | null {
  const a = nearestCentreline(lines, x, y, z);
  if (a.rib < 0) return null;
  const side = a.rib < 12 ? 0 : 12;
  const num = a.rib - side;
  let b: Nearest | null = null;
  for (const step of [-1, 1]) {
    const j = num + step;
    if (j < 0 || j > 11) continue;
    if (lines[side + j]!.xyz.length === 0) continue;
    const hit = nearestCentreline(lines, x, y, z, side + j);
    if (!b || hit.distance < b.distance) b = hit;
  }
  if (!b) return null;
  const ca = lines[a.rib]!.xyz[a.index]!;
  const cb = lines[b.rib]!.xyz[b.index]!;
  const ex = cb[0]! - ca[0]!;
  const ey = cb[1]! - ca[1]!;
  const ez = cb[2]! - ca[2]!;
  const len2 = ex * ex + ey * ey + ez * ez;
  if (!(len2 > 25)) return null;
  const s = ((x - ca[0]!) * ex + (y - ca[1]!) * ey + (z - ca[2]!) * ez) / len2;
  if (s < -0.5 || s > 1.5) return null;
  return {
    phase: Math.min(Math.min(Math.abs(s), Math.abs(1 - s)), 0.5),
    pitch: Math.sqrt(len2),
    rib: (a.rib % 12) + 1,
  };
}

interface SubjectMeasurement {
  readonly id: string;
  readonly ct: Volume;
  readonly bone: BoneCloud;
  readonly boneGrid: PointGrid;
  readonly centrelines: Centrelines;
  readonly count: number;
  readonly xyz: Float64Array;
  readonly normal: Float64Array;
  readonly relief: Float64Array;
  readonly thickness: Float64Array;
  readonly phase: Float64Array;
  readonly pitch: Float64Array;
  readonly rib: Int32Array;
  readonly azimuth: Float64Array;
}

function measureSubject(dir: string, id: string): SubjectMeasurement {
  const ct = readNifti(join(dir, `${id}__ct.nii.gz`));
  const bone = loadBone(dir, id, ct);
  const cloud = skinCloud(ct, torsoMask(ct));
  let zmin = Infinity;
  let zmax = -Infinity;
  for (let i = 0; i < bone.xyz.length; i += 3) {
    const z = bone.xyz[i + 2]!;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  // Anterior and anterolateral wall, inside the rib cage's own craniocaudal extent with a 30 mm margin
  // so a rib truncated by the field of view cannot define a phase at the ends.
  const keep: number[] = [];
  for (let i = 0; i < cloud.count; i++) {
    const ny = cloud.normal[i * 3 + 1]!;
    const nx = cloud.normal[i * 3]!;
    const z = cloud.xyz[i * 3 + 2]!;
    if (!(ny > 0.3 || Math.abs(nx) > 0.5)) continue;
    if (z <= zmin + 30 || z >= zmax - 30) continue;
    keep.push(i);
  }
  const count = keep.length;
  const xyz = new Float64Array(count * 3);
  const normal = new Float64Array(count * 3);
  for (let k = 0; k < count; k++)
    for (let c = 0; c < 3; c++) {
      xyz[k * 3 + c] = cloud.xyz[keep[k]! * 3 + c]!;
      normal[k * 3 + c] = cloud.normal[keep[k]! * 3 + c]!;
    }
  const skinGrid = buildGrid(xyz, BALL_MM);
  const boneGrid = buildGrid(bone.xyz, 12);

  const relief = new Float64Array(count).fill(Number.NaN);
  for (let i = 0; i < count; i++) {
    let ax = 0;
    let ay = 0;
    let az = 0;
    let n = 0;
    skinGrid.forEach(xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!, BALL_MM, (q) => {
      ax += xyz[q * 3]!;
      ay += xyz[q * 3 + 1]!;
      az += xyz[q * 3 + 2]!;
      n++;
    });
    if (n < 6) continue;
    relief[i] =
      (xyz[i * 3]! - ax / n) * normal[i * 3]! +
      (xyz[i * 3 + 1]! - ay / n) * normal[i * 3 + 1]! +
      (xyz[i * 3 + 2]! - az / n) * normal[i * 3 + 2]!;
  }

  const raw = new Float64Array(count);
  for (let i = 0; i < count; i++)
    raw[i] = nearest(boneGrid, xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!).distance;
  const thickness = new Float64Array(count).fill(Number.NaN);
  for (let i = 0; i < count; i++) {
    let s = 0;
    let n = 0;
    skinGrid.forEach(xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!, BALL_MM, (q) => {
      s += raw[q]!;
      n++;
    });
    if (n >= 6) thickness[i] = s / n;
  }

  const centrelines = ribCentrelines(bone);
  const phase = new Float64Array(count).fill(Number.NaN);
  const pitch = new Float64Array(count).fill(Number.NaN);
  const rib = new Int32Array(count).fill(-1);
  const azimuth = new Float64Array(count).fill(Number.NaN);
  for (let i = 0; i < count; i++) {
    const hit = intercostalPhase(centrelines.lines, xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!);
    if (!hit) continue;
    phase[i] = hit.phase;
    pitch[i] = hit.pitch;
    rib[i] = hit.rib;
    // AZIMUTH IS A PROPERTY OF THE SKIN POINT, not of the rib it happens to be nearest. A rib's bone
    // stops on the anterolateral wall and costal cartilage carries on to the sternum, so a centreline
    // never reaches straight anterior — reading the azimuth off the nearest centreline vertex would
    // hand the sternum the anterolateral wall's weight and print ribs down the middle of the chest.
    azimuth[i] =
      (Math.abs(
        Math.atan2(xyz[i * 3]! - centrelines.axis[0], xyz[i * 3 + 1]! - centrelines.axis[1]),
      ) *
        180) /
      Math.PI;
  }
  return { id, ct, bone, boneGrid, centrelines, count, xyz, normal, relief, thickness, phase, pitch, rib, azimuth };
}

// =================================================================================================
// The law
// =================================================================================================

interface Sample {
  t: number;
  r: number;
  phase: number;
  azimuth: number;
  rib: number;
  pitch: number;
}

/**
 * Least-squares amplitude of the cos(2π·phase) component of relief.
 *
 * The regressor is CENTRED. Without that, a phase folded into [0, 0.5] leaves any control regressor
 * correlated with a constant, and the control then reports the mean relief instead of reporting
 * nothing — which is how a broken control passes for a signal.
 */
function projectAmplitude(
  samples: readonly Sample[],
  regressor: (s: Sample, i: number) => number,
): { amplitude: number; se: number; n: number; meanT: number } {
  const n = samples.length;
  let mx = 0;
  let my = 0;
  let mt = 0;
  for (let i = 0; i < n; i++) {
    mx += regressor(samples[i]!, i);
    my += samples[i]!.r;
    mt += samples[i]!.t;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const x = regressor(samples[i]!, i) - mx;
    const y = samples[i]!.r - my;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
  }
  const amplitude = sxy / sxx;
  return {
    amplitude,
    se: Math.sqrt(Math.max(0, syy - (sxy * sxy) / sxx) / (n - 2) / sxx),
    n,
    meanT: mt / n,
  };
}

const RIB_WAVE = (s: Sample): number => Math.cos(2 * Math.PI * s.phase);

/** Bessel J1, series form. Used once, for the ball probe's gain — see {@link ballGain}. */
function besselJ1(x: number): number {
  let sum = 0;
  let term = x / 2;
  for (let m = 0; m < 40; m++) {
    if (m > 0) term *= (-1 * (x / 2) * (x / 2)) / (m * (m + 1));
    sum += term;
  }
  return sum;
}

/**
 * How much of a sinusoid of wavelength `pitch` the `p − ball mean` probe actually passes.
 *
 * A disc mean of radius R passes 2·J₁(kR)/(kR) of a plane wave of wavenumber k, so the RESIDUAL
 * `p − mean` keeps 1 − that. At a 31 mm pitch and a 10 mm ball this is 0.43: the probe reports well
 * under half of what is there. That is not a detail — it is the reason a rib-scale feature and a
 * face-scale feature cannot be compared by the same number without dividing it out first.
 */
export function ballGain(pitchMm: number, radiusMm = BALL_MM): number {
  const kR = ((2 * Math.PI) / pitchMm) * radiusMm;
  return 1 - (2 * besselJ1(kR)) / kR;
}

interface Law {
  pitchMm: number;
  laplaceDecayMm: number;
  decayMm: number;
  amplitudeMm: number;
  ballGain: number;
  bins: { t: number; amplitude: number; se: number; n: number }[];
  controls: { doubleFrequency: number; shuffledPhase: number };
  azimuthEdges: number[];
  azimuthWeight: number[];
  ribWeight: number[];
}

/** The azimuth bands the profile is measured over, degrees from straight anterior. */
const AZIMUTH_EDGES = [0, 20, 35, 50, 65, 80, 95, 115, 140, 180];
/** The thickness bands the decay is fitted over. Above ~16 mm the amplitude is at the noise floor. */
const DECAY_BINS: [number, number][] = [
  [6, 10],
  [10, 12],
  [12, 14],
  [14, 16],
];
/** The azimuth band that carries the signal — fixed from the profile, and the decay is fitted on it. */
const SIGNAL_BAND: [number, number] = [45, 115];
/** Above this thickness the amplitude is at the noise floor and dividing by exp(−t/λ) amplifies it. */
const PROFILE_T_MAX = 18;

function fitLaw(samples: readonly Sample[]): Law {
  const pitches = samples.map((s) => s.pitch).sort((a, b) => a - b);
  const pitchMm = pitches[pitches.length >> 1]!;
  const band = samples.filter((s) => s.azimuth >= SIGNAL_BAND[0] && s.azimuth < SIGNAL_BAND[1]);

  const bins: Law["bins"] = [];
  for (const [lo, hi] of DECAY_BINS) {
    const sub = band.filter((s) => s.t >= lo && s.t < hi);
    if (sub.length < 400) throw new Error(`decay bin ${lo}-${hi} mm has only ${sub.length} samples`);
    const p = projectAmplitude(sub, RIB_WAVE);
    if (!(p.amplitude > 2 * p.se))
      throw new Error(
        `decay bin ${lo}-${hi} mm measured ${p.amplitude.toFixed(4)} ± ${p.se.toFixed(4)} mm — the ` +
          `fit needs every bin to carry a signal, and this one does not`,
      );
    bins.push({ t: p.meanT, amplitude: p.amplitude, se: p.se, n: p.n });
  }
  // Weighted least squares of log(amplitude) on thickness: amplitude = A · exp(−t / λ).
  let sw = 0;
  let swx = 0;
  let swy = 0;
  let swxx = 0;
  let swxy = 0;
  for (const b of bins) {
    const w = (b.amplitude / b.se) ** 2;
    const y = Math.log(b.amplitude);
    sw += w;
    swx += w * b.t;
    swy += w * y;
    swxx += w * b.t * b.t;
    swxy += w * b.t * y;
  }
  const slope = (sw * swxy - swx * swy) / (sw * swxx - swx * swx);
  const decayMm = -1 / slope;
  const amplitudeMm = Math.exp((swy - slope * swx) / sw);

  // Controls, on the SAME estimator. The double-frequency wave has no rib at that pitch; the shuffled
  // phase keeps every relief value and destroys only the pairing.
  const controlSet = band.filter((s) => s.t >= 6 && s.t < 16);
  const doubleFrequency = projectAmplitude(controlSet, (s) => Math.cos(4 * Math.PI * s.phase)).amplitude;
  const shuffledPhase = projectAmplitude(controlSet, (_s, i) =>
    Math.cos(2 * Math.PI * controlSet[(i * 7919 + 13) % controlSet.length]!.phase),
  ).amplitude;

  // Azimuth and rib profiles, with the fitted exponential divided out so a band's mean thickness
  // cannot masquerade as its anatomy. Restricted to t < PROFILE_T_MAX, because dividing by
  // exp(−t/λ) at 30 mm multiplies the noise by e^6: the first run of this fit handed rib 5 a weight
  // of 4.06 — four times the peak of the whole cage — out of samples that carried no signal at all.
  const decayed = (s: Sample): number => RIB_WAVE(s) * Math.exp(-s.t / decayMm);
  const azimuthWeight: number[] = [];
  for (let i = 0; i < AZIMUTH_EDGES.length - 1; i++) {
    const sub = samples.filter(
      (s) => s.azimuth >= AZIMUTH_EDGES[i]! && s.azimuth < AZIMUTH_EDGES[i + 1]! && s.t < PROFILE_T_MAX,
    );
    if (sub.length < 250) throw new Error(`azimuth band ${AZIMUTH_EDGES[i]}° has ${sub.length} samples`);
    const p = projectAmplitude(sub, decayed);
    // A band whose weight is not distinguishable from zero is recorded as zero rather than as its own
    // noise: the anterior chest genuinely has no rib corrugation, and copying the noise there would
    // put ribs on a sternum.
    azimuthWeight.push(p.amplitude > 2 * p.se ? p.amplitude / amplitudeMm : 0);
  }
  const ribWeight: number[] = [];
  for (let k = 1; k <= 12; k++) {
    const sub = samples.filter(
      (s) => s.rib === k && s.azimuth >= SIGNAL_BAND[0] && s.azimuth < SIGNAL_BAND[1] && s.t < PROFILE_T_MAX,
    );
    if (sub.length < 400) {
      ribWeight.push(0);
      continue;
    }
    const p = projectAmplitude(sub, decayed);
    ribWeight.push(p.amplitude > 2 * p.se ? p.amplitude / amplitudeMm : 0);
  }
  return {
    pitchMm,
    laplaceDecayMm: pitchMm / (2 * Math.PI),
    decayMm,
    amplitudeMm,
    ballGain: ballGain(pitchMm),
    bins,
    controls: { doubleFrequency, shuffledPhase },
    azimuthEdges: AZIMUTH_EDGES,
    azimuthWeight,
    ribWeight,
  };
}

// =================================================================================================
// Registration
// =================================================================================================

/**
 * The suprasternale (jugular notch) on a CT's own skin: the most POSTERIOR midsagittal surface point in
 * the band just above the top of that subject's sternum.
 *
 * The sternum mask is what makes this checkable rather than asserted — the fossa must sit within a few
 * centimetres above the manubrium, and the bake prints the offset so a detection that wandered onto the
 * neck or into a fold is visible instead of quietly moving the whole rib cage.
 */
function ctSuprasternale(
  dir: string,
  id: string,
  ct: Volume,
  cloud: { xyz: Float64Array; normal: Float64Array; count: number },
  midX: number,
): { x: number; y: number; z: number; sternumTopZ: number } {
  const sternum = readNifti(join(dir, `${id}__segmentations__sternum.nii.gz`));
  let topZ = -Infinity;
  let any = false;
  for (let k = 0; k < sternum.nz; k++)
    for (let j = 0; j < sternum.ny; j++)
      for (let i = 0; i < sternum.nx; i++)
        if (sternum.data[(k * sternum.ny + j) * sternum.nx + i]) {
          any = true;
          const z = ct.oz + k * ct.sz;
          if (z > topZ) topZ = z;
        }
  if (!any) throw new Error(`${id}: sternum mask is empty — the suprasternale cannot be cross-checked`);
  let best = -1;
  let bestY = Infinity;
  for (let i = 0; i < cloud.count; i++) {
    const x = cloud.xyz[i * 3]!;
    const y = cloud.xyz[i * 3 + 1]!;
    const z = cloud.xyz[i * 3 + 2]!;
    if (Math.abs(x - midX) > 6) continue;
    if (cloud.normal[i * 3 + 1]! < 0.2) continue;
    if (z < topZ - 10 || z > topZ + 60) continue;
    if (y < bestY) {
      bestY = y;
      best = i;
    }
  }
  if (best < 0) throw new Error(`${id}: no midsagittal skin point above the sternum to be a fossa`);
  return {
    x: cloud.xyz[best * 3]!,
    y: cloud.xyz[best * 3 + 1]!,
    z: cloud.xyz[best * 3 + 2]!,
    sternumTopZ: topZ,
  };
}

// =================================================================================================
// Entry point
// =================================================================================================

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || i + 1 >= process.argv.length) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing --${name}`);
  }
  return process.argv[i + 1]!;
}

function main(): void {
  const dir = arg("data");
  const anatomyId = arg("anatomy");
  const calibrationIds = arg("calibration").split(",").filter(Boolean);
  const out = arg("out");

  // `thoraxRibs` is the artifact THIS TOOL WRITES, and reading the committed one back to satisfy the
  // corpus contract is nominal rather than circular: nothing below queries the detail channel — the bake
  // measures a CT and hm08's own skin, and the previous model never enters any number it produces. A
  // re-bake therefore starts from whatever is committed and replaces it wholesale.
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });

  // ---- 1. the law, pooled over the calibration cohort -------------------------------------------
  const samples: Sample[] = [];
  const measured = new Map<string, SubjectMeasurement>();
  for (const id of calibrationIds) {
    const m = measureSubject(dir, id);
    measured.set(id, m);
    const ribs = m.bone.present.slice(0, RIB_LABELS.length).filter(Boolean).length;
    let kept = 0;
    for (let i = 0; i < m.count; i++) {
      if (!Number.isFinite(m.phase[i]!) || !Number.isFinite(m.relief[i]!) || !Number.isFinite(m.thickness[i]!))
        continue;
      samples.push({
        t: m.thickness[i]!,
        r: m.relief[i]!,
        phase: m.phase[i]!,
        azimuth: m.azimuth[i]!,
        rib: m.rib[i]!,
        pitch: m.pitch[i]!,
      });
      kept++;
    }
    console.log(`${id}: ${ribs}/24 ribs in the field of view, ${kept} usable anterolateral skin points`);
  }
  const law = fitLaw(samples);
  console.log(`\nrib pitch ${law.pitchMm.toFixed(2)} mm (centreline to centreline)`);
  console.log(
    `decay length: MEASURED ${law.decayMm.toFixed(2)} mm  vs  LAPLACE PREDICTION pitch/2π = ` +
      `${law.laplaceDecayMm.toFixed(2)} mm  (${((100 * (law.decayMm - law.laplaceDecayMm)) / law.laplaceDecayMm).toFixed(0)}%)`,
  );
  for (const b of law.bins)
    console.log(`  t̄ = ${b.t.toFixed(1)} mm   amplitude ${b.amplitude.toFixed(4)} ± ${b.se.toFixed(4)} mm   n = ${b.n}`);
  console.log(
    `controls at 6–16 mm: double-frequency ${law.controls.doubleFrequency.toFixed(4)} mm, ` +
      `shuffled phase ${law.controls.shuffledPhase.toFixed(4)} mm`,
  );
  console.log(`10 mm-ball gain on a ${law.pitchMm.toFixed(0)} mm feature: ${law.ballGain.toFixed(3)}`);
  console.log(
    `azimuth profile: ` +
      law.azimuthWeight.map((w, i) => `${law.azimuthEdges[i]}–${law.azimuthEdges[i + 1]}°=${w.toFixed(2)}`).join("  "),
  );
  console.log(`rib profile: ` + law.ribWeight.map((w, i) => `${i + 1}:${w.toFixed(2)}`).join(" "));

  // ---- 2. hm08's own anchors --------------------------------------------------------------------
  const base = baseMesh();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params: { gender: 0 } }));
  const cage = bodyCagePositions(base, body.morphed);
  const plan = makeHumanSubdivisionPlan(base, MAX_SUBDIVISION_LEVEL);
  const refined = refineCage(plan, cage);
  const joints = new Map(body.joints.map((j) => [j.name, j.position]));
  const clavicleY = joints.get("l-clavicle")![1];
  const spineY = joints.get("spine-3")![1];
  let fossaY = 0;
  let fossaZ = Infinity;
  for (let v = 0; v < base.bodyVertexCount; v++) {
    const x = cage[v * 3]!;
    const y = cage[v * 3 + 1]!;
    const z = cage[v * 3 + 2]!;
    if (Math.abs(x) > 5 || z <= 0 || y < clavicleY - 20 || y > clavicleY + 90) continue;
    if (z < fossaZ) {
      fossaZ = z;
      fossaY = y;
    }
  }
  console.log(`\nhm08 female neutral: suprasternale y=${fossaY.toFixed(1)} z=${fossaZ.toFixed(1)} mm, ` +
    `clavicle joint y=${clavicleY.toFixed(1)}, spine-3 y=${spineY.toFixed(1)}`);

  // hm08's refined thorax surface, as the registration target.
  //
  // Banded relative to the SUPRASTERNALE rather than to a joint, because that is the landmark the CT
  // side is banded by too, and a registration whose two point sets cover different anatomy fits the
  // difference between the regions instead of the difference between the bodies.
  const BAND_TOP = 20;
  const BAND_BOTTOM = 260;
  //
  // AND THE ARMS ARE CUT OUT, using MakeHuman's own shipped skin weights rather than a distance.
  // hm08 stands with its arms down, so the band that holds its thorax also holds both upper arms; a
  // CT thorax study has the arms raised out of the field of view entirely. Fitted against a target
  // that included them, the lateral scale ran to its bound trying to make one torso cover three
  // objects. A cage vertex belongs to an arm when the majority of its weight does, and the torso
  // envelope is the maximum |x| of what is left, per 10 mm slice.
  const ARM_BONES = /^(upperarm|lowerarm|shoulder|wrist|hand|finger|metacarpal|thumb|index|middle|ring|pinky)/i;
  const armWeight = new Float64Array(base.bodyVertexCount);
  const totalWeight = new Float64Array(base.bodyVertexCount);
  for (const group of packedSkinWeights().groups) {
    const arm = ARM_BONES.test(group.name);
    for (const row of skinWeightRows(group)) {
      if (row.index >= base.bodyVertexCount) continue;
      totalWeight[row.index] = totalWeight[row.index]! + row.weight;
      if (arm) armWeight[row.index] = armWeight[row.index]! + row.weight;
    }
  }
  const SLICE_MM = 10;
  const envelope = new Map<number, number>();
  for (let v = 0; v < base.bodyVertexCount; v++) {
    if (!(totalWeight[v]! > 0) || armWeight[v]! > 0.5 * totalWeight[v]!) continue;
    const y = cage[v * 3 + 1]!;
    if (y > fossaY - BAND_TOP || y < fossaY - BAND_BOTTOM) continue;
    const key = Math.round(y / SLICE_MM);
    const ax = Math.abs(cage[v * 3]!);
    if (ax > (envelope.get(key) ?? 0)) envelope.set(key, ax);
  }
  const torsoHalfWidth = (y: number): number => envelope.get(Math.round(y / SLICE_MM)) ?? 0;
  const targetPoints: number[] = [];
  for (let v = 0; v < refined.length / 3; v++) {
    const y = refined[v * 3 + 1]!;
    if (y > fossaY - BAND_TOP || y < fossaY - BAND_BOTTOM) continue;
    if (Math.abs(refined[v * 3]!) > torsoHalfWidth(y)) continue;
    targetPoints.push(refined[v * 3]!, y, refined[v * 3 + 2]!);
  }
  if (targetPoints.length < 3000)
    throw new Error(`hm08's thoracic band holds only ${targetPoints.length / 3} torso points`);
  const targetGrid = buildGrid(Float64Array.from(targetPoints), 12);

  // ---- 3. register the anatomy subject ----------------------------------------------------------
  const anatomy = measured.get(anatomyId) ?? measureSubject(dir, anatomyId);
  if (anatomy.bone.present.slice(0, RIB_LABELS.length).some((p) => !p))
    throw new Error(`${anatomyId} is missing a rib label — the baked cage would have a hole in it`);
  const midX = anatomy.centrelines.axis[0];
  const ctFull = skinCloud(anatomy.ct, torsoMask(anatomy.ct));
  const fossa = ctSuprasternale(dir, anatomyId, anatomy.ct, ctFull, midX);
  console.log(
    `${anatomyId} suprasternale at RAS (${fossa.x.toFixed(1)}, ${fossa.y.toFixed(1)}, ${fossa.z.toFixed(1)}); ` +
      `sternum top z=${fossa.sternumTopZ.toFixed(1)} — fossa sits ${(fossa.z - fossa.sternumTopZ).toFixed(1)} mm above it`,
  );

  // RAS (+x right, +y anterior, +z superior) into hm08's frame (+x left, +y superior, +z anterior).
  //
  // THREE SCALES, NOT ONE, and the reason is posture rather than convenience. A CT subject is SUPINE:
  // the thorax spreads laterally and flattens front to back, while hm08 is a standing body. A uniform
  // scale cannot absorb that, and it does not fail loudly — it splits the difference and buries the
  // rib cage. Measured, with one scale: the anterolateral chest wall came out **32 mm thick**, against
  // a real one of 8–20 mm, and `exp(−32 / 5.11)` is 0.002, so the channel produced nothing anywhere
  // and would have read as "the mechanism does not work". Two of the four remaining degrees of freedom
  // are still ANCHORED and never fitted: the midsagittal plane, and the suprasternale's height.
  interface Fit {
    lateral: number;
    vertical: number;
    depth: number;
    apOffset: number;
  }
  const map = (x: number, y: number, z: number, f: Fit): [number, number, number] => [
    -(x - midX) * f.lateral,
    (z - fossa.z) * f.vertical + fossaY,
    (y - fossa.y) * f.depth + f.apOffset,
  ];

  const probe: number[] = [];
  const probeAzimuth: number[] = [];
  for (let i = 0; i < anatomy.count; i++) {
    if (!Number.isFinite(anatomy.azimuth[i]!) || anatomy.azimuth[i]! > 130) continue;
    const z = anatomy.xyz[i * 3 + 2]!;
    if (z > fossa.z - BAND_TOP || z < fossa.z - BAND_BOTTOM) continue;
    probe.push(anatomy.xyz[i * 3]!, anatomy.xyz[i * 3 + 1]!, anatomy.xyz[i * 3 + 2]!);
    probeAzimuth.push(anatomy.azimuth[i]!);
  }
  if (probe.length < 3000) throw new Error(`${anatomyId}: only ${probe.length / 3} points in the band`);

  /**
   * SYMMETRIC nearest-point residual, and it has to be symmetric.
   *
   * A one-way source→target distance is degenerate: shrinking the source into a blob well inside the
   * target scores near zero, and stretching it along a direction the target is long in costs nothing.
   * Fitted one-way, the vertical scale ran to 1.397 — a claim that hm08's thorax is 40% taller than
   * this subject's, which it is not. Measuring both directions penalises a source that fails to cover
   * the target as well as one that leaves it.
   */
  const residualOf = (f: Fit, stride: number): { rms: number; p90: number; n: number } => {
    const moved = new Float64Array((probe.length / 3) * 3);
    for (let i = 0; i < probe.length; i += 3) {
      const [x, y, z] = map(probe[i]!, probe[i + 1]!, probe[i + 2]!, f);
      moved[i] = x;
      moved[i + 1] = y;
      moved[i + 2] = z;
    }
    const movedGrid = buildGrid(moved, 12);
    const d: number[] = [];
    for (let i = 0; i < moved.length; i += 3 * stride)
      d.push(nearest(targetGrid, moved[i]!, moved[i + 1]!, moved[i + 2]!, 16).distance);
    const tp = targetPoints;
    for (let i = 0; i < tp.length; i += 3 * stride)
      d.push(nearest(movedGrid, tp[i]!, tp[i + 1]!, tp[i + 2]!, 16).distance);
    d.sort((a, b) => a - b);
    return {
      rms: Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length),
      p90: d[Math.floor(d.length * 0.9)]!,
      n: d.length,
    };
  };
  // Coordinate descent with a shrinking step. The search runs on a deterministic 1-in-`STRIDE`
  // subsample — the objective is smooth and a few thousand points locate the same minimum — and the
  // residual reported below uses every point.
  const STRIDE = 11;
  const fit: Fit = { lateral: 1, vertical: 1, depth: 1, apOffset: fossaZ };
  let bestRms = residualOf(fit, STRIDE).rms;
  for (let round = 0; round < 8; round++) {
    const scaleStep = 0.08 / 2 ** round;
    const offsetStep = 24 / 2 ** round;
    for (const key of ["lateral", "vertical", "depth", "apOffset"] as const) {
      const step = key === "apOffset" ? offsetStep : scaleStep;
      for (const direction of [-1, 1]) {
        for (;;) {
          const trial = { ...fit, [key]: fit[key] + direction * step };
          // A body-to-body scale outside this range is not a registration, it is a failure to find
          // one, and the artifact must not carry it silently.
          if (key !== "apOffset" && (trial[key] < 0.75 || trial[key] > 1.3)) break;
          const rms = residualOf(trial, STRIDE).rms;
          if (!(rms < bestRms - 1e-6)) break;
          bestRms = rms;
          fit[key] = trial[key];
        }
      }
    }
  }
  for (const key of ["lateral", "vertical", "depth"] as const)
    if (fit[key] <= 0.755 || fit[key] >= 1.295)
      throw new Error(
        `${anatomyId}: the ${key} scale reached its bound at ${fit[key].toFixed(3)} — this subject's ` +
          `thorax cannot be brought onto hm08's by a scaled anatomical frame`,
      );
  const residual = residualOf(fit, 5);
  // A rib's outward radius is a thickness in no single axis, so it takes the geometric mean of the
  // three — and the tube-vs-voxel calibration below measures what that approximation costs.
  const radiusScale = Math.cbrt(fit.lateral * fit.vertical * fit.depth);
  console.log(
    `registration: scales lateral ${fit.lateral.toFixed(3)} vertical ${fit.vertical.toFixed(3)} ` +
      `depth ${fit.depth.toFixed(3)}, AP offset ${fit.apOffset.toFixed(1)} mm; skin-to-skin residual ` +
      `RMS ${residual.rms.toFixed(2)} mm, p90 ${residual.p90.toFixed(2)} mm over ${residual.n} points`,
  );

  // ---- 4. emit the rib tube model in hm08's frame, FOLDED onto one side ------------------------
  //
  // hm08 is exactly mirror-symmetric and a real subject's rib cage is not. Folding the pair onto a
  // common azimuth grid and averaging is what lets every query in `../ribs.ts` run on |x| and stay
  // symmetric to the last bit. What the fold DISCARDS is the subject's own left/right asymmetry, and
  // that is measured and written into the artifact rather than left implicit.
  const sides = anatomy.centrelines.lines.map((line) => {
    const rows = line.xyz.map((p, i) => {
      const [x, y, z] = map(p[0]!, p[1]!, p[2]!, fit);
      return { azimuth: line.azimuth[i]!, x: Math.abs(x), y, z, radius: line.radius[i]! * radiusScale };
    });
    rows.sort((a, b) => a.azimuth - b.azimuth);
    return rows;
  });
  const sampleAt = (rows: (typeof sides)[number], azimuth: number) => {
    if (rows.length === 0 || azimuth < rows[0]!.azimuth || azimuth > rows[rows.length - 1]!.azimuth)
      return null;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i]!.azimuth < azimuth) continue;
      const a = rows[i - 1]!;
      const b = rows[i]!;
      const u = b.azimuth === a.azimuth ? 0 : (azimuth - a.azimuth) / (b.azimuth - a.azimuth);
      return {
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
        z: a.z + (b.z - a.z) * u,
        radius: a.radius + (b.radius - a.radius) * u,
      };
    }
    return null;
  };
  const AZIMUTH_STEP = 4;
  const foldResiduals: number[] = [];
  const ribs = [];
  for (let i = 0; i < 12; i++) {
    const left = sides[i]!;
    const right = sides[i + 12]!;
    const points: number[] = [];
    const radius: number[] = [];
    const azimuth: number[] = [];
    for (let a = 0; a <= 180; a += AZIMUTH_STEP) {
      const l = sampleAt(left, a);
      const r = sampleAt(right, a);
      if (!l && !r) continue;
      if (l && r) foldResiduals.push(Math.hypot(l.x - r.x, l.y - r.y, l.z - r.z));
      const n = (l ? 1 : 0) + (r ? 1 : 0);
      points.push(
        ((l?.x ?? 0) + (r?.x ?? 0)) / n,
        ((l?.y ?? 0) + (r?.y ?? 0)) / n,
        ((l?.z ?? 0) + (r?.z ?? 0)) / n,
      );
      radius.push(((l?.radius ?? 0) + (r?.radius ?? 0)) / n);
      azimuth.push(a);
    }
    if (radius.length < 4)
      throw new Error(`rib ${i + 1} folded to ${radius.length} vertices — the pair barely overlaps`);
    ribs.push({ label: `rib_${i + 1}`, points, radius, azimuth });
  }
  foldResiduals.sort((a, b) => a - b);
  const mirrorFoldMedianMm = foldResiduals[foldResiduals.length >> 1] ?? 0;
  console.log(
    `mirror fold: ${foldResiduals.length} paired vertices, median |left − mirrored right| ` +
      `${mirrorFoldMedianMm.toFixed(2)} mm, p90 ${foldResiduals[Math.floor(foldResiduals.length * 0.9)]!.toFixed(2)} mm`,
  );

  // The tube is an approximation of the rib's own voxels; how good is measured rather than assumed.
  // Every probe point is asked both questions and the difference is written into the artifact.
  // Calibrated over the band the channel actually acts on. Elsewhere the nearest BONE is often costal
  // cartilage, which the tube model does not carry at all — including those points would fit an offset
  // to a discrepancy the displacement never sees.
  let bias = 0;
  let biasSq = 0;
  let n = 0;
  for (let i = 0; i < probe.length; i += 3) {
    if (!(probeAzimuth[i / 3]! >= SIGNAL_BAND[0] && probeAzimuth[i / 3]! < SIGNAL_BAND[1])) continue;
    const voxel = nearest(anatomy.boneGrid, probe[i]!, probe[i + 1]!, probe[i + 2]!).distance * radiusScale;
    const [x, y, z] = map(probe[i]!, probe[i + 1]!, probe[i + 2]!, fit);
    const tube = tubeThickness(ribs, x, y, z);
    bias += tube - voxel;
    biasSq += (tube - voxel) ** 2;
    n++;
  }
  const tubeBias = bias / n;
  const tubeRms = Math.sqrt(biasSq / n);
  console.log(`tube vs voxel thickness: bias ${tubeBias.toFixed(2)} mm, RMS ${tubeRms.toFixed(2)} mm over ${n} points`);

  const model: ThoraxRibModel = {
    format: THORAX_RIB_FORMAT,
    subject: anatomyId,
    cohort: calibrationIds,
    source: {
      dataset: "TotalSegmentator v2 (Zenodo 10047292)",
      license: "CC-BY-4.0",
      attribution:
        "Wasserthal et al., TotalSegmentator: dataset with segmentations of 117 important anatomical " +
        "structures in 1228 CT images. CC-BY-4.0.",
    },
    ribs,
    thoracicAxisZMm: (anatomy.centrelines.axis[1] - fossa.y) * fit.depth + fit.apOffset,
    // The thickness offset the tube model carries so that its answer matches the voxel measurement the
    // law was calibrated against. Subtracted, not added: a positive bias means the tube reads thick.
    tubeThicknessOffsetMm: tubeBias,
    law: {
      pitchMm: law.pitchMm,
      decayMm: law.decayMm,
      laplaceDecayMm: law.laplaceDecayMm,
      amplitudeMm: law.amplitudeMm,
      thicknessFloorMm: DECAY_BINS[0]![0],
      ballGainAt10Mm: law.ballGain,
      azimuthEdges: law.azimuthEdges,
      azimuthWeight: law.azimuthWeight,
      ribWeight: law.ribWeight,
      bins: law.bins,
      controls: law.controls,
    },
    registration: {
      lateralScale: fit.lateral,
      verticalScale: fit.vertical,
      depthScale: fit.depth,
      apOffsetMm: fit.apOffset,
      hm08SuprasternaleY: fossaY,
      hm08SuprasternaleZ: fossaZ,
      residualRmsMm: residual.rms,
      residualP90Mm: residual.p90,
      residualSamples: residual.n,
      tubeVsVoxelRmsMm: tubeRms,
      referenceJoints: {
        spine3: [...joints.get("spine-3")!],
        clavicle: [...joints.get("l-clavicle")!],
      },
      mirrorFoldMedianMm,
    },
  };
  writeFileSync(out, gzipSync(Buffer.from(JSON.stringify(model)), { level: 9 }));
  console.log(`\nwrote ${out}`);
}

/**
 * Distance from a point to the nearest rib tube surface. Mirrors `../ribs.ts` — including the fold
 * through |x|, without which this calibration would measure the unfolded cage and hand the engine an
 * offset for geometry it does not have.
 */
function tubeThickness(ribs: ThoraxRibModel["ribs"], x: number, y: number, z: number): number {
  const fx = Math.abs(x);
  let best = Infinity;
  for (const rib of ribs)
    for (let i = 0; i < rib.radius.length; i++) {
      const d =
        Math.hypot(rib.points[i * 3]! - fx, rib.points[i * 3 + 1]! - y, rib.points[i * 3 + 2]! - z) -
        rib.radius[i]!;
      if (d < best) best = d;
    }
  return best;
}

main();
