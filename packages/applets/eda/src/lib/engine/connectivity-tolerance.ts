// THE ONE PLACE A DRAWING BECOMES A BINDING, AND THE POLICY THAT GOVERNS IT.
//
// `connectivity.ts` derives the schematic netlist by union-find over COINCIDENCE: two connection
// points that quantize to the same key are one node, and a point within a tolerance of a wire segment
// joins that wire. Until 2026-09-03 the two numbers that decide this lived as module-private literals
// with a half-line comment each:
//
//     const TOL = 0.01;    // mm tolerance for "on a segment" / coincidence
//     const QUANT = 1000;  // quantize to 0.001mm
//
// Neither authored, neither reported. Two pins 0.011 mm apart were two nets; at 0.009 mm they were
// one; **nobody chose 0.01**, and no import report said it had been applied. That is exactly the
// defect the unwrap decision already ruled on — *a policy whose threshold "must be authored and
// reported, never hidden"* — sitting in the code that motivated the rule.
//
// It matters more here than anywhere else in the applet, because this is the ONE derivation the
// design permits from geometry to electrical identity:
// [[2026-09-03-an-imported-body-has-no-electrical-identity-and-a-derived-net-is-a-proposal]]. A
// source that DECLARES connectivity is translated; a source that declares none produces bodies with
// no nets. A drawn schematic sheet is the in-between: the wires are drawn, and the sheet's own
// convention is that touching means connected. So the tolerance IS the proposal's confidence, and a
// tolerance nobody authored is a confidence nobody stated.
//
// ── WHAT THE BRIEF GOT WRONG ABOUT THIS FILE, SAID PLAINLY ────────────────────────────────────────
//
// `.old/scratch/eda-build/C4.md` describes the threshold in BOARD terms: *"a board whose pads land
// 0.011 mm apart is two nets"*, and asks that a tolerance *"coarser than the smallest pad pitch on the
// board"* be refused. `connectivity.ts` is the SCHEMATIC netlist engine — symbol pin tips, wire
// segments, junctions, labels and no-connects on a sheet. It never sees a pad, a footprint or a
// layer; the board's own connectivity comes from `eda.net` BINDINGS and is not derived from geometry
// at all. The rule transfers exactly, with the right noun: the bound is the smallest separation
// between two connection points THIS SHEET keeps apart, and a tolerance at or above it is not a
// tolerance, it is a merge.
//
// ── WHERE 0.01 mm AND 0.001 mm COME FROM, WHICH IS NOT THIS CODE ─────────────────────────────────
//
// Both defaults are anchored on KiCad's published schematic conventions, two decades clear on each
// side, and the arithmetic is stated so a reader can check it rather than trust it:
//
//   • ABOVE:  a KiCad `.kicad_sch` prints coordinates in millimetres at 1e-4 mm (0.1 µm). Two files
//             describing the same point can therefore differ by half that in the last printed digit.
//             `quantumMm = 0.001` (1 µm) is TEN TIMES the printed precision, so a re-print never
//             splits a point in two; `onSegmentMm = 0.01` is a hundred times it.
//   • BELOW:  the schematic grid is 50 mil = 1.27 mm, and a pin or junction is required to sit on it
//             (`sheetGridReport` is the report that says when one does not). So the smallest legal
//             separation between two DISTINCT connection points on a well-formed sheet is 1.27 mm.
//             `onSegmentMm = 0.01` is 1/127 of that.
//
// Neither number is a measurement of this repo's own output, which is the trap
// `docs/operations/ENGINEERING_LESSONS.md` names: *"a test written from current output locks the bug in."*
//
// ── AND THE REFUSAL IS THE HALF THAT MAKES IT A POLICY ───────────────────────────────────────────
//
// An authored constant that is never checked is still a hidden threshold, just with better prose. So
// `measureConnectivityTolerance` refuses three ways, and each refusal NAMES what failed:
//
//   1. a value that is not a positive finite number of millimetres;
//   2. a quantum COARSER than the on-segment tolerance — the coarser of the two would be doing the
//      merging and nobody declared it;
//   3. a tolerance at or above the closest separation this sheet keeps apart — which would merge two
//      points the author drew separately. The refusal names both points and the distance.
import type { Pt } from "../core/geometry";

/** The two numbers that decide whether a drawing is one net or two. Millimetres, both of them. */
export interface ConnectivityTolerance {
  /** How far from a wire segment a connection point may lie and still be ON it. */
  readonly onSegmentMm: number;
  /** The grid coincident points are snapped to before they are hashed together. */
  readonly quantumMm: number;
}

/** The authored default. Its anchors are in this file's header; it is not a measurement of us. */
export const DEFAULT_CONNECTIVITY_TOLERANCE: ConnectivityTolerance = Object.freeze({
  onSegmentMm: 0.01,
  quantumMm: 0.001,
});

/** The KiCad schematic grid, 50 mil. The floor the default is anchored under, quoted once. */
export const SCHEMATIC_GRID_MM = 1.27;

/** A tolerance that cannot be honest about this sheet. `code` says which of the three it is. */
export class ConnectivityToleranceError extends Error {
  readonly code:
    | "tolerance-not-a-length"
    | "quantum-coarser-than-tolerance"
    | "tolerance-merges-distinct-points";

  constructor(code: ConnectivityToleranceError["code"], message: string) {
    super(message);
    this.name = "ConnectivityToleranceError";
    this.code = code;
  }
}

/** What was applied, and what the sheet it was applied to actually looked like. */
export interface ConnectivityToleranceReport {
  readonly onSegmentMm: number;
  readonly quantumMm: number;
  /** Connection points considered: pin tips, label anchors, wire endpoints and junctions. */
  readonly points: number;
  /** How many of them quantization kept apart — the nodes the union-find starts from. */
  readonly distinctPoints: number;
  /**
   * The closest pair of DISTINCT points, in mm, or null when the sheet has fewer than two. This is
   * the number the tolerance had to stay under, and reporting it is what lets a reader see the
   * margin rather than take the tolerance on trust.
   */
  readonly closestDistinctMm: number | null;
  /** True when the caller stated the tolerance rather than accepting the authored default. */
  readonly authored: boolean;
}

const keyOf = (p: Pt, quantumMm: number): string =>
  `${Math.round(p.x / quantumMm)},${Math.round(p.y / quantumMm)}`;

/**
 * The closest pair among points that quantization kept apart, by an x-sorted sweep.
 *
 * EXACT, not a radius query: the report states the margin, so it must be the real minimum rather
 * than "nothing within the tolerance". The sweep is O(n log n) in practice — once `dx` exceeds the
 * best distance found so far, no later point in x order can beat it, so the inner loop breaks.
 *
 * Points sharing a quantized key are ONE point here, by construction: quantization has already
 * merged them, so a zero separation between two spellings of the same node is not a hazard and
 * counting it would make every sheet fail.
 */
function closestDistinctPair(
  points: readonly Pt[],
  quantumMm: number,
): { a: Pt; b: Pt; mm: number } | null {
  const byKey = new Map<string, Pt>();
  for (const p of points) {
    const k = keyOf(p, quantumMm);
    if (!byKey.has(k)) byKey.set(k, p);
  }
  const distinct = [...byKey.values()].sort((p, q) => p.x - q.x || p.y - q.y);
  if (distinct.length < 2) return null;

  let best: { a: Pt; b: Pt; mm: number } | null = null;
  for (let i = 0; i < distinct.length; i++) {
    const a = distinct[i]!;
    for (let j = i + 1; j < distinct.length; j++) {
      const b = distinct[j]!;
      const dx = b.x - a.x;
      if (best && dx >= best.mm) break;
      const mm = Math.hypot(dx, b.y - a.y);
      if (!best || mm < best.mm) best = { a, b, mm };
    }
  }
  return best;
}

const at = (p: Pt): string => `(${p.x}, ${p.y})`;

/**
 * Apply a tolerance to a sheet's connection points, or REFUSE it.
 *
 * @param points every point the union-find will consider — pin tips, label anchors, wire endpoints
 *               and junctions. The same set, or the refusal is about a different sheet than the
 *               derivation.
 * @throws ConnectivityToleranceError naming which of the three rules failed.
 */
export function measureConnectivityTolerance(
  points: readonly Pt[],
  tolerance: ConnectivityTolerance,
  { authored = false }: { authored?: boolean } = {},
): ConnectivityToleranceReport {
  const { onSegmentMm, quantumMm } = tolerance;
  for (const [name, v] of [
    ["onSegmentMm", onSegmentMm],
    ["quantumMm", quantumMm],
  ] as const) {
    if (!Number.isFinite(v) || v <= 0)
      throw new ConnectivityToleranceError(
        "tolerance-not-a-length",
        `connectivity tolerance ${name} is ${String(v)}; it must be a positive, finite number of millimetres.`,
      );
  }
  if (quantumMm > onSegmentMm)
    throw new ConnectivityToleranceError(
      "quantum-coarser-than-tolerance",
      `connectivity quantum ${quantumMm} mm is COARSER than the on-segment tolerance ${onSegmentMm} mm. ` +
        `The coarser of the two does the merging, so the number that decides this sheet's nets would ` +
        `be the one nobody stated. Author a quantum at or below the tolerance.`,
    );

  const closest = closestDistinctPair(points, quantumMm);
  if (closest && onSegmentMm >= closest.mm)
    throw new ConnectivityToleranceError(
      "tolerance-merges-distinct-points",
      `connectivity tolerance ${onSegmentMm} mm is not finer than the closest pair of connection ` +
        `points this sheet keeps apart — ${at(closest.a)} and ${at(closest.b)} are ${closest.mm} mm ` +
        `apart. A tolerance at or above that separation is not a tolerance, it is a merge: those two ` +
        `points would become one net because of the threshold rather than because of the drawing. ` +
        `The schematic grid is ${SCHEMATIC_GRID_MM} mm, so a well-formed sheet leaves room for a ` +
        `tolerance two decades finer.`,
    );

  const distinctPoints = new Set(points.map((p) => keyOf(p, quantumMm))).size;
  return {
    onSegmentMm,
    quantumMm,
    points: points.length,
    distinctPoints,
    closestDistinctMm: closest ? closest.mm : null,
    authored,
  };
}
