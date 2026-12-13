/**
 * WHICH TRACKS ARE COUPLED — the geometry half of crosstalk.
 *
 * `parasitics.ts` has had both coupling formulas since it was written and nothing called either:
 * {@link mutualInductance} for two parallel filaments and {@link couplingCapacitancePerM} from the
 * conformal map. What was missing was the question they answer a piece of — WHICH pairs of copper on a
 * board are near enough and parallel enough for those formulas to mean anything.
 *
 * The decision behind the pairing is in
 * `docs/records/decisions/2026-08-21-crosstalk-couples-pairs-not-buses.md`; this file is the geometry.
 *
 * ── PARALLEL AND NEAR ARE BOTH REFUSALS, NOT THRESHOLDS WITH A DEFAULT ──────────────────────────────
 *
 * A crossing is not weakly coupled — it is a DIFFERENT problem. Two orthogonal runs have a mutual term
 * that is essentially zero by symmetry, and anything between orthogonal and parallel is a
 * discontinuity rather than a coupled line. So the angle test excludes rather than derates.
 *
 * The spacing bound is where the FORMULA stops, not where the coupling stops being interesting.
 * `couplingCapacitancePerM`'s own header says its conformal map is for an unbounded medium and still
 * returns ~9 pF/m at a metre of separation — a plane shields that away entirely, and the formula does
 * not know the plane is there. Using it past a few line widths produces a specific number with nothing
 * behind it, which is worse than no number.
 *
 * ── THE OVERLAP IS WHAT COUPLES, NOT THE LENGTH ─────────────────────────────────────────────────────
 *
 * Two segments that run alongside each other for 3 mm of their 40 mm couple over 3 mm. Using either
 * segment's own length would overstate the mutual term by a factor of thirteen, and it would do it on
 * exactly the layouts where a designer routed AWAY from an aggressor after a short shared run.
 *
 * So the overlap is computed by projecting the victim's endpoints onto the aggressor's axis and taking
 * the intersection of the two intervals. The spacing is the perpendicular distance between the axes,
 * measured at the middle of that overlap, which is where a single lumped element belongs.
 *
 * ── THE SIGN OF THE COUPLING IS THE DIRECTION OF THE RUNS ───────────────────────────────────────────
 *
 * Two runs whose current flows the same way couple positively; antiparallel runs couple negatively.
 * That is decided here, from the segments' own direction vectors, because the netlist's pin order for
 * the two spliced inductors is what "the same way" means downstream. Getting it wrong flips the sign
 * of every crosstalk number while leaving every magnitude right — which no magnitude test can see.
 *
 * PURE: geometry. No DOM, no IO.
 */

import type { Pt2 } from "../../model/circuit";
import { segmentLength, type ChainSegment } from "@commandagi/2d-core/geometry/values";
import { mutualInductanceOverPlane } from "./parasitics";

/**
 * One piece of a conductor's centreline, as a coupling candidate.
 *
 * ── `piece` IS THE CENTRELINE'S OWN SEGMENT, NOT A COPY OF ITS ENDS ──────────────────────────────
 *
 * It was `startMm: Pt2; endMm: Pt2` beside `widthMm` and `layer` — the copper quartet, one spelling
 * over, in the file the extraction stack's own pairing lives in. `scripts/check-copper-
 * representation.mjs` caught it on the day W5 landed, and it was RIGHT to: two 2D endpoints with a
 * width and a layer is the planar assumption written into a type, and re-adding it here would have
 * re-added it to everything the crosstalk pass touches.
 *
 * So this carries the `ChainSegment` that `route` produced — the same value `extractTrack` measured
 * and the same one the conductor's body is built from — and there is no second account of where the
 * copper runs. An ARC piece is representable rather than silently absent, and {@link overlapOf}
 * refuses one by name instead of treating its chord as its path.
 */
export interface CoupledSegment {
  /** Which net it belongs to. Segments on ONE net are not candidates — see {@link findCouplings}. */
  net: string;
  /** A stable identifier for the segment within the splice, so a caller can join back to it. */
  id: string;
  /** The centreline piece, straight from the routed chain. */
  piece: ChainSegment;
  widthMm: number;
  layer: string;
  /**
   * The segment's own LOOP self-inductance, H — trace plus its return in the plane, which is what a
   * microstrip extraction reports. The mutual term must be defined against the SAME return path or
   * their ratio is not a coupling coefficient; see {@link mutualInductanceOverPlane}.
   */
  inductanceH: number;
  /** The segment's own shunt capacitance to the plane, F. The Cm/C ratio is checked against it. */
  capacitanceF: number;
  /** Height above the reference plane, metres. The plane is what makes the coupling finite. */
  heightM: number;
}

export interface CouplingOptions {
  /**
   * How far from parallel two runs may be and still be treated as a coupled pair, degrees.
   *
   * Not a derating knob. Past this the pair is EXCLUDED, because the model being applied is a
   * coupled-line one and a crossing is a different problem with a different (and much smaller) answer.
   */
  maxAngleDeg?: number;
  /**
   * The largest centre-to-centre spacing the formulas are used at, expressed in TRACK WIDTHS.
   *
   * In widths rather than millimetres because that is the variable the conformal map is actually a
   * function of: k = s/(s + 2w). A fixed millimetre bound would be far too tight on a power trace and
   * far too loose on a fine-pitch one.
   */
  maxSpacingWidths?: number;
  /**
   * Effective permittivity. Kept on the options because the coupling is a property of the medium and a
   * caller must state it rather than have one assumed — even though the TEM derivation of Cm now takes
   * it implicitly, through the extracted self-capacitance that came out of the same microstrip solve.
   */
  epsEff: number;
}

const DEFAULTS = { maxAngleDeg: 15, maxSpacingWidths: 8 };

/** One coupled pair and the two lumped terms it contributes. */
export interface Coupling {
  a: CoupledSegment;
  b: CoupledSegment;
  /** How much of the two runs is actually alongside, metres. */
  overlapM: number;
  /** Perpendicular CENTRE-to-centre spacing at the middle of the overlap, metres. */
  spacingM: number;
  /** Edge-to-edge gap: `spacingM` less the mean track width. What the conformal map takes. */
  gapM: number;
  /** Mutual inductance over the overlap, H. Always positive; the SIGN is in `coupling`. */
  mutualH: number;
  /**
   * The coefficient the coupled-inductor device takes: M/√(La·Lb), signed by the run directions.
   *
   * |k| < 1 is a physical requirement (the inductance matrix must be positive definite) and is checked
   * by {@link findCouplings} rather than by the device, so an unphysical pair is reported as one rather
   * than surfacing as a constructor throw halfway through a splice.
   */
  coupling: number;
  /** Coupling capacitance over the overlap, F. */
  capacitanceF: number;
  /** True when the two runs carry current in the same direction as the netlist orders their pins. */
  parallel: boolean;
}

/** A pair that was found and NOT modelled, and why. Never silently dropped. */
export interface UnmodelledCoupling {
  a: string;
  b: string;
  reason: string;
}

export interface CouplingResult {
  /** The pairs that were modelled: a matching, so each segment appears at most once. */
  couplings: Coupling[];
  /** Everything found and left out — a weaker partner, or an unphysical coefficient. */
  unmodelled: UnmodelledCoupling[];
}

/** The two ends of a piece, in board millimetres. A straight piece's path IS this pair. */
const startOf = (s: CoupledSegment): Pt2 => ({ x: s.piece.from.x, y: s.piece.from.y });
const endOf = (s: CoupledSegment): Pt2 => ({ x: s.piece.to.x, y: s.piece.to.y });

function lengthM(s: CoupledSegment): number {
  return segmentLength(s.piece) * 1e-3;
}

/**
 * Overlap and spacing of two straight runs, or null when they are not a coupled pair.
 *
 * Both are computed in the AGGRESSOR's frame: project the victim's endpoints onto `a`'s axis for the
 * along-track interval, and take the perpendicular offset at the middle of the shared part.
 */
export function overlapOf(
  a: CoupledSegment,
  b: CoupledSegment,
  maxAngleDeg: number,
): { overlapM: number; spacingM: number; parallel: boolean } | null {
  // A COUPLED PAIR IS TWO STRAIGHT RUNS. The conformal map this file evaluates is a function of a
  // constant spacing between parallel conductors; an arc has neither a direction nor a constant
  // offset from anything, so it is REFUSED here rather than approximated by its chord — which is what
  // reading two endpoints out of it would silently do.
  if (a.piece.kind !== "line" || b.piece.kind !== "line") return null;
  const aStart = startOf(a);
  const aEnd = endOf(a);
  const bStart = startOf(b);
  const bEnd = endOf(b);
  const ax = aEnd.x - aStart.x;
  const ay = aEnd.y - aStart.y;
  const bx = bEnd.x - bStart.x;
  const by = bEnd.y - bStart.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (!(la > 0) || !(lb > 0)) return null;

  const ux = ax / la;
  const uy = ay / la;
  const dot = (bx * ux + by * uy) / lb;
  // |cos| because a run is a coupled line whichever way it is drawn; the SIGN is kept separately, and
  // it is what decides the polarity of the mutual term.
  const cos = Math.abs(dot);
  if (cos < Math.cos((maxAngleDeg * Math.PI) / 180)) return null;

  // Along-track intervals, in `a`'s frame with `a.start` at the origin.
  const proj = (p: Pt2) => (p.x - aStart.x) * ux + (p.y - aStart.y) * uy;
  const perp = (p: Pt2) => -(p.x - aStart.x) * uy + (p.y - aStart.y) * ux;
  const b0 = proj(bStart);
  const b1 = proj(bEnd);
  const lo = Math.max(0, Math.min(b0, b1));
  const hi = Math.min(la, Math.max(b0, b1));
  if (!(hi > lo)) return null; // they are parallel but do not run alongside each other at all

  // The perpendicular offset at the middle of the shared run, interpolated along `b`.
  const mid = (lo + hi) / 2;
  const t = b1 === b0 ? 0 : (mid - b0) / (b1 - b0);
  const px = bStart.x + (bEnd.x - bStart.x) * Math.min(1, Math.max(0, t));
  const py = bStart.y + (bEnd.y - bStart.y) * Math.min(1, Math.max(0, t));
  const spacingMm = Math.abs(perp({ x: px, y: py }));
  if (!(spacingMm > 0)) return null; // co-linear runs on one axis are not two conductors

  return { overlapM: (hi - lo) * 1e-3, spacingM: spacingMm * 1e-3, parallel: dot >= 0 };
}

/**
 * Every coupled pair worth modelling, as a MATCHING — each segment appears at most once.
 *
 * Segments on the SAME net are not candidates. Coupling between two pieces of one net is real and is
 * part of that net's own inductance rather than crosstalk; modelling it here would double-count
 * against the self-inductance already extracted for each piece.
 *
 * The matching is greedy on |k|, which is the standard approximation for maximum-weight matching and
 * is within a factor of two of optimal. That bound is not the reason it is acceptable — the reason is
 * that the dominant aggressor is dominant by a wide margin, and every pair the matching dropped is
 * listed in `unmodelled` with its coefficient so the ordering can be checked rather than trusted.
 */
export function findCouplings(
  segments: readonly CoupledSegment[],
  options: CouplingOptions,
): CouplingResult {
  const o = { ...DEFAULTS, ...options };
  if (!(o.epsEff >= 1))
    throw new Error(`effective permittivity must be at least 1, got ${o.epsEff}`);

  const candidates: Coupling[] = [];
  const unmodelled: UnmodelledCoupling[] = [];

  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i]!;
      const b = segments[j]!;
      if (a.net === b.net) continue; // one net's own coupling is its inductance, not crosstalk
      if (a.layer !== b.layer) continue; // a broadside pair is a different cross-section entirely
      const geo = overlapOf(a, b, o.maxAngleDeg);
      if (!geo) continue;

      const widthM = ((a.widthMm + b.widthMm) / 2) * 1e-3;
      // The two formulas take DIFFERENT distances and it is not a detail. The mutual inductance is a
      // function of CENTRE-to-centre spacing (it is about where the currents are); the conformal map
      // for the coupling capacitance is a function of the edge-to-edge GAP (it is about the field in
      // the space between the copper). They differ by a track width, which on fine pitch is tens of
      // percent, and swapping them is invisible in every dimension check.
      const gapM = geo.spacingM - widthM;
      if (!(gapM > 0)) {
        unmodelled.push({
          a: a.id,
          b: b.id,
          reason:
            `centre spacing ${(geo.spacingM * 1e3).toFixed(3)} mm is not more than the mean track ` +
            `width ${(widthM * 1e3).toFixed(3)} mm, so these two runs overlap. That is a design-rule ` +
            `violation or a coordinate error, not a coupled pair.`,
        });
        continue;
      }
      if (geo.spacingM > o.maxSpacingWidths * widthM) {
        unmodelled.push({
          a: a.id,
          b: b.id,
          reason:
            `run alongside for ${(geo.overlapM * 1e3).toFixed(2)} mm at ${(geo.spacingM * 1e3).toFixed(2)} mm, ` +
            `which is more than ${o.maxSpacingWidths} track widths apart. The conformal map is for an ` +
            `unbounded medium and still returns ~9 pF/m at a metre; past a few widths it is a number ` +
            `with nothing behind it, and the plane it does not know about shields the pair anyway.`,
        });
        continue;
      }

      const heightM = (a.heightM + b.heightM) / 2;
      const mutualH = mutualInductanceOverPlane(geo.overlapM, geo.spacingM, heightM);
      // Both inductances are scaled to the OVERLAP: the pair only couples where it runs alongside, and
      // the coefficient is a ratio of quantities over the same length. Using each segment's whole
      // self-inductance would understate k by the ratio of lengths, so two traces sharing 3 mm of a
      // 40 mm run would report a thirteenth of their real coupling.
      const selfA = a.inductanceH * (geo.overlapM / lengthM(a));
      const selfB = b.inductanceH * (geo.overlapM / lengthM(b));
      const k = mutualH / Math.sqrt(selfA * selfB);
      if (!(Math.abs(k) < 1)) {
        // The inductance matrix must be positive definite — the stored energy is a physical quantity
        // and cannot be negative. |k| ≥ 1 here means the filament formula has been pushed past the
        // geometry it describes (two runs closer together than they are wide, most likely), and the
        // honest answer is that the pair is outside the model rather than that k should be clamped.
        unmodelled.push({
          a: a.id,
          b: b.id,
          reason:
            `the filament formula gives k = ${k.toFixed(3)}, and |k| < 1 is a physical requirement — ` +
            `the inductance matrix would not be positive definite and the pair would store negative ` +
            `energy. Two runs this close relative to their self-inductance are outside what a pair of ` +
            `partial inductances can describe; clamping k would return a smooth answer with no physics.`,
        });
        continue;
      }

      // ── THE COUPLING CAPACITANCE COMES FROM THE INDUCTANCES, NOT FROM THE CONFORMAL MAP ────────
      //
      // `couplingCapacitancePerM` is the right formula for its own case — two coplanar tracks with NO
      // plane — and it is the wrong one here, which its own header says: the map is for an unbounded
      // medium, so it falls only logarithmically and still returns ~9 pF/m at a metre of separation.
      // Measured on a two-trace fixture it gave Cm/C between 0.30 and 0.53 at spacings where Lm/L runs
      // from 0.16 down to 0.014 — barely falling with distance at all, because the plane that does the
      // shielding is not in the formula.
      //
      // For a TEM structure the two matrices are not independent: L·C = µ₀ε₀ε_eff·I. Inverting the
      // 2×2 inductance matrix gives the capacitance matrix outright, and the coupling term reduces to
      //
      //     Cm = C_self · κ/(1 − κ²)      with κ = Lm/L
      //
      // where C_self is the isolated line's capacitance to the plane, which the extraction already
      // computed from the SAME microstrip solve that produced L. So the pair's two coupling terms are
      // consistent by construction rather than by two formulas agreeing.
      //
      // WHAT THIS COSTS, STATED: in a homogeneous medium Cm/C₁₁ equals Lm/L exactly, so this model has
      // FAR-END CROSSTALK OF EXACTLY ZERO. Microstrip's real FEXT comes from the field being partly in
      // air, which makes the capacitive coupling slightly the weaker of the two — a second-order effect
      // this does not carry. Near-end crosstalk, which is the larger term and the one that does not
      // shrink with rise time, is modelled.
      const kappa = Math.abs(k);
      const selfCapA = a.capacitanceF * (geo.overlapM / lengthM(a));
      const selfCapB = b.capacitanceF * (geo.overlapM / lengthM(b));
      const capacitanceF =
        (Math.sqrt(selfCapA * selfCapB) * kappa) / (1 - kappa * kappa);
      // The pair is stored in a CANONICAL order (by segment id), not in the order the double loop
      // happened to reach it. Overlap, spacing and the parallel test are all symmetric, so this changes
      // no number — but without it the same physical pair is reported with its two halves swapped
      // depending on what else is on the board, and a report that reshuffles when an unrelated track is
      // routed loses trust faster than one that is wrong.
      const [first, second] = a.id <= b.id ? [a, b] : [b, a];
      candidates.push({
        a: first,
        b: second,
        overlapM: geo.overlapM,
        spacingM: geo.spacingM,
        gapM,
        mutualH,
        coupling: geo.parallel ? k : -k,
        capacitanceF,
        parallel: geo.parallel,
      });
    }
  }

  // Greedy maximum-weight matching on |k|. Ties break on the segment ids so the result is
  // deterministic — a matching that depended on iteration order would make a board's report change
  // when an unrelated track was added.
  candidates.sort(
    (x, y) =>
      Math.abs(y.coupling) - Math.abs(x.coupling) ||
      `${x.a.id}|${x.b.id}`.localeCompare(`${y.a.id}|${y.b.id}`),
  );
  const taken = new Set<string>();
  const couplings: Coupling[] = [];
  for (const c of candidates) {
    if (taken.has(c.a.id) || taken.has(c.b.id)) {
      unmodelled.push({
        a: c.a.id,
        b: c.b.id,
        reason:
          `k = ${c.coupling.toFixed(4)}, but one of these segments is already coupled to a stronger ` +
          `aggressor. Each segment carries at most one mutual term, because an N-way inductance ` +
          `matrix assembled from pairwise formulas is not guaranteed positive definite and an ` +
          `unphysical one factorizes without complaint. See the decision note.`,
      });
      continue;
    }
    taken.add(c.a.id);
    taken.add(c.b.id);
    couplings.push(c);
  }
  return { couplings, unmodelled };
}
