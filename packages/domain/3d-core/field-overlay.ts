/**
 * (d) — A SOLVED FIELD, PROJECTED ONTO A SURFACE OF THIS DOCUMENT.
 *
 * W11 built the derived-annotation mechanism: a producer an overlay dies with, no persistence, and a
 * surface-field anchor. This is its SIMULATION consumer — the half of viewer surface (d) that turns a
 * solve's output into a {@link DerivedFieldOverlay}. Its counterpart is (c), the ratsnest, which lives
 * in `@commandagi/app-eda` because it needs the schematic as well as this document.
 *
 * ── WHY THIS IS HERE AND NOT IN `app-eda` ───────────────────────────────────────────────────────────
 *
 * "A heatmap over the PCB" is the request, but nothing in the operation is electronic: a scalar field
 * sampled onto a plane of a 3D document is the same operation for a moulded case, a bracket or a board. Put
 * in `app-eda` it would be unavailable to every non-PCB document without an EDA dependency, which is
 * the shape `packages/domain/2d-core` and `packages/domain/simulation` both exist to avoid.
 *
 * ── THE REFUSAL THAT EARNS THIS MODULE (L4) ─────────────────────────────────────────────────────────
 *
 * `makeGridSampler` — sim-core's ONE trilinear sampler, imported rather than re-derived — CLAMPS an
 * out-of-domain query to the boundary cell:
 *
 *     fx = Math.min(nx - 1, Math.max(0, fx));      // field.ts:2094-2096, verbatim
 *
 * It is silent about it, and it must be: a solver stepping its own grid never asks outside it. But an
 * OVERLAY asks wherever the surface is, and a board is routinely larger than the sub-volume a solve was
 * run over. Every sample beyond the domain then reads the nearest boundary cell, so the margin renders
 * as a smooth extension of the edge value — a heatmap that is indistinguishable from one whose solve
 * actually covered the board. That is the plausible-wrong-answer class this whole layer exists to close,
 * so {@link projectFieldOntoPlane} REFUSES a patch that leaves the solved domain and says by how far.
 *
 * It refuses the two other silent lies as well: a patch whose plane is not spanned by a finite frame,
 * and a lattice too coarse to resolve the grid it is sampling (one sample per 10 cells is not a picture
 * of the field, it is a picture of 1/10th of it). The second is a WARNING carried on the overlay rather
 * than a refusal, because under-sampling is a real, useful, and honest thing to do — as long as the
 * legend says so.
 *
 * ── WHAT IT DOES NOT DO ─────────────────────────────────────────────────────────────────────────────
 *
 * It never asserts convergence. {@link derivedFromStepReport} reads that off the run's own
 * {@link StepReport}, and there is no parameter here that could override it.
 */

import { makeGridSampler, type FieldVolume } from "./field-volume.js";
import type { StepReport } from "./step-report.js";
import type { Vec3 } from "./kernel/geom";
import {
  derivedFromStepReport,
  derivedTrust,
  derivedWarnings,
  fieldRange,
  surfaceField,
  type DerivedFieldOverlay,
  type DerivedSeverity,
  type DerivedTrust,
  type FieldQuantity,
  type SurfaceField,
} from "./derived-annotations";
import type { Id } from "./ids";
import { planeBasis } from "./terminals";
import { planeIn } from "./datum-planes";
import type { DatumPlane, ThreeDDocument, TopoRef } from "./types";

/** A patch of a plane could not be turned into a field. Every message names the number that failed. */
export class FieldOverlayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldOverlayError";
  }
}

/**
 * THE RECTANGLE ON A PLANE the overlay covers, in that plane's own (u,v) millimetres.
 *
 * (u,v) rather than world coordinates because that is the frame the rest of the PCB stack already
 * speaks — `FootprintPad.at`, `ConductorPathRef`'s sketch points and `projectOntoPlane` are all in it —
 * so a board outline can be handed over unchanged.
 */
export interface PlanePatch {
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
  /** Samples across u and v. The lattice W11's `uvGrid` sampling declares. */
  readonly nu: number;
  readonly nv: number;
}

/** A point of a plane's (u,v) frame in world millimetres. */
export function planePoint(plane: DatumPlane, u: number, v: number): Vec3 {
  const { u: U, v: V } = planeBasis(plane);
  return [
    plane.origin[0] + U[0] * u + V[0] * v,
    plane.origin[1] + U[1] * u + V[1] * v,
    plane.origin[2] + U[2] * u + V[2] * v,
  ];
}

/**
 * The four corners of a patch, in the (0,0) (1,0) (0,1) (1,1) order W11's `uvGrid` declares.
 *
 * Its `corners` are checked against the face's plane at construction, so this is the one place the two
 * conventions meet and it is derived from the plane rather than stated twice.
 */
export function patchCorners(plane: DatumPlane, patch: PlanePatch): [Vec3, Vec3, Vec3, Vec3] {
  return [
    planePoint(plane, patch.uMin, patch.vMin),
    planePoint(plane, patch.uMax, patch.vMin),
    planePoint(plane, patch.uMin, patch.vMax),
    planePoint(plane, patch.uMax, patch.vMax),
  ];
}

/** The world-space box the volume actually solved, in millimetres — the domain a sample may not leave. */
export function volumeBounds(volume: FieldVolume): { min: Vec3; max: Vec3 } {
  const [nx, ny, nz] = volume.dims;
  const [ox, oy, oz] = volume.origin;
  const [hx, hy, hz] = volume.spacing;
  return {
    min: [ox, oy, oz],
    max: [ox + (nx - 1) * hx, oy + (ny - 1) * hy, oz + (nz - 1) * hz],
  };
}

/** How far outside the solved domain a point is, in mm. `0` means inside. */
export function outsideBy(volume: FieldVolume, p: Vec3): number {
  const { min, max } = volumeBounds(volume);
  let worst = 0;
  for (let i = 0; i < 3; i++) {
    const below = min[i]! - p[i]!;
    const above = p[i]! - max[i]!;
    worst = Math.max(worst, below, above);
  }
  return worst > 0 ? worst : 0;
}

/** The face a plane patch stands for, as the `TopoRef` W11's {@link SurfaceField} anchors to. */
export function patchFace(plane: DatumPlane, planeFeature: Id, patch: PlanePatch): TopoRef {
  const centre = planePoint(plane, (patch.uMin + patch.uMax) / 2, (patch.vMin + patch.vMax) / 2);
  const { n } = planeBasis(plane);
  return {
    feature: planeFeature,
    kind: "face",
    signature: {
      point: centre,
      normal: n,
      area: Math.abs((patch.uMax - patch.uMin) * (patch.vMax - patch.vMin)),
    },
    label: plane.name,
  };
}

/**
 * A PLANE MUST BE SPANNED BY A FINITE, NON-DEGENERATE FRAME, or its patch is a line.
 *
 * `planeBasis` returns the normal unchanged when it cannot be normalised, so a plane whose normal is
 * zero (or whose xAxis is parallel to it) yields `v = n x u = 0`: every (u,v) of the patch then maps to
 * the same line of world points and the overlay is a picture of a line presented as a picture of a
 * rectangle. The module header has claimed this refusal since it was written; it was not here.
 */
function checkFrame(plane: DatumPlane, quantity: FieldQuantity): void {
  const { u, v, n } = planeBasis(plane);
  for (const [name, vec] of [
    ["normal", n],
    ["xAxis", u],
    ["in-plane v", v],
  ] as const) {
    const len = Math.hypot(vec[0], vec[1], vec[2]);
    if (!Number.isFinite(len) || len < 1 - 1e-6 || len > 1 + 1e-6)
      throw new FieldOverlayError(
        `Plane "${plane.name}" has a ${name} of length ${len.toFixed(6)}, so it is not spanned by a ` +
          `unit frame and its (u,v) rectangle is not a rectangle in space. A ${quantity.name} field ` +
          `sampled on it would collapse onto a line or a point and still render as a filled patch.`,
      );
  }
}

function checkPatch(patch: PlanePatch): void {
  for (const [name, value] of [
    ["uMin", patch.uMin],
    ["uMax", patch.uMax],
    ["vMin", patch.vMin],
    ["vMax", patch.vMax],
  ] as const)
    if (!Number.isFinite(value))
      throw new FieldOverlayError(
        `A field patch's ${name} is ${value}; a patch must be a real rectangle.`,
      );
  if (!(patch.uMax > patch.uMin) || !(patch.vMax > patch.vMin))
    throw new FieldOverlayError(
      `A field patch spanning ${patch.uMax - patch.uMin}mm x ${patch.vMax - patch.vMin}mm has no area, ` +
        `so every one of its samples would land on the same line or point.`,
    );
  if (!Number.isInteger(patch.nu) || !Number.isInteger(patch.nv) || patch.nu < 2 || patch.nv < 2)
    throw new FieldOverlayError(
      `A field patch needs at least a 2x2 lattice to span its own rectangle; got ${patch.nu}x${patch.nv}.`,
    );
}

/**
 * THE FINEST GRID CELL THIS PLANE CAN SEE — the length a lattice on it has to match.
 *
 * NOT `min(spacing)` over all three axes, and the difference is a real board rather than a corner
 * case. A PCB solve is routinely ANISOTROPIC: 0.2 mm cells in x and y, 0.035 mm through the copper in
 * z, because that is where the geometry is thin. A slice on the F.Cu plane is a picture of the x-y
 * structure; the z refinement is not in the picture and cannot be, because the picture is a plane. So
 * `min` over all axes reports a 0.2 mm lattice as "5.7x coarser than the solve" when it resolves
 * everything the plane holds, and `max` — the mutation this replaces could not tell apart — reports a
 * plane refined in ONE of its own in-plane axes as fully resolved.
 *
 * The right answer is the finest spacing among the axes the plane's own frame actually runs along.
 * For an axis-aligned plane that is exactly the two in-plane axes; for a tilted one it is every axis
 * the frame has a component on, which is the honest bound because structure along such an axis does
 * appear in the slice.
 */
function inPlaneCell(plane: DatumPlane, volume: FieldVolume): number {
  const { u: U, v: V } = planeBasis(plane);
  let cell = Infinity;
  for (let i = 0; i < 3; i++)
    if (Math.abs(U[i]!) > 1e-9 || Math.abs(V[i]!) > 1e-9) cell = Math.min(cell, volume.spacing[i]!);
  return cell;
}

/**
 * IS THE LATTICE FINE ENOUGH TO BE A PICTURE OF THIS GRID — reported, never silently accepted.
 *
 * The sampler interpolates, so a coarse lattice does not produce a WRONG number anywhere; it produces a
 * picture that has dropped the field's structure between its samples. A hot spot narrower than the
 * sample pitch simply is not in the image, and nothing about the image says a hot spot is missing. So
 * the ratio is computed and, when the lattice is coarser than the grid it samples, carried into the
 * overlay's own text — the `RenderReport` discipline: a degradation that is not reported is a lie.
 *
 * THE THRESHOLD IS 1, and it is not a taste: at ratio 1 the lattice lands one sample per cell, which
 * is every number the solve holds along this plane. Anything above that has dropped some of them, and
 * how many is exactly `ratio`. There is no band of "slightly coarse and therefore fine" — a picture
 * missing a fifth of the field is missing it, and the notice says by how much rather than whether.
 *
 * Returns `null` when the lattice resolves the grid.
 */
export function underSampling(
  patch: PlanePatch,
  volume: FieldVolume,
  plane: DatumPlane,
): { pitchMm: number; cellMm: number; ratio: number } | null {
  const pitchU = (patch.uMax - patch.uMin) / (patch.nu - 1);
  const pitchV = (patch.vMax - patch.vMin) / (patch.nv - 1);
  const pitch = Math.max(pitchU, pitchV);
  const cell = inPlaneCell(plane, volume);
  if (!(cell > 0) || !Number.isFinite(cell)) return null;
  const ratio = pitch / cell;
  return ratio > 1 ? { pitchMm: pitch, cellMm: cell, ratio } : null;
}

/**
 * A distance in millimetres, WITHOUT rounding a refusal's own subject away.
 *
 * The threshold is zero, so this sentence has to be able to say a distance smaller than a micron —
 * and `toFixed(3)` prints every one of them as "0.000mm outside the solved domain", which reads as a
 * contradiction and invites exactly the fix that would break the guard: giving the comparison some
 * slack so that "0.000" stops appearing. The number is small; the refusal is not.
 */
function mm(value: number): string {
  return value >= 1e-3 ? value.toFixed(3) : value.toExponential(2);
}

/**
 * SAMPLE A SOLVED VOLUME ONTO A PLANE PATCH, refusing anything that would draw a picture of a domain
 * the solve did not cover.
 *
 * The plane is resolved from `doc.planes`, so the patch is anchored to geometry this document holds
 * rather than to numbers a caller supplied — a plane that is gone is a refusal, not an overlay in space.
 */
export function sampleFieldOnPlane(input: {
  doc: ThreeDDocument;
  /** The plane's id — a `datumPlane` FEATURE, or one of `doc.planes`. */
  plane: Id;
  /**
   * The rebuild's RESOLVED datum planes (`RebuildResult.datums`), consulted BEFORE `doc.planes`.
   *
   * W4's copper layer planes are `datumPlane` FEATURES, not entries in `doc.planes`, so a board's
   * layers are only addressable through a rebuild. The precedence is `rebuild.ts`'s own —
   * `datums[feature.base] ?? doc.planes[feature.base]` — rather than a second convention.
   */
  datums?: Readonly<Record<Id, DatumPlane>>;
  patch: PlanePatch;
  volume: FieldVolume;
  quantity: FieldQuantity;
}): { field: SurfaceField; underSampled: ReturnType<typeof underSampling> } {
  const { doc, patch, volume, quantity } = input;
  // `planeIn` — `model/datum-planes.ts`'s ONE precedence, rather than a third spelling of it here.
  const plane = planeIn(input.datums, doc, input.plane);
  if (!plane)
    throw new FieldOverlayError(
      `Neither this rebuild's datum planes nor this document's own name a plane "${input.plane}" to ` +
        `draw a ${quantity.name} field on. A plane that has been deleted is a dangling reference; an ` +
        `overlay placed at its remembered coordinates would sit in space and look exactly like one ` +
        `that is on the board.`,
    );
  checkPatch(patch);
  checkFrame(plane, quantity);

  const corners = patchCorners(plane, patch);
  const sample = makeGridSampler(volume);
  const values: number[] = [];
  let worstOutside = 0;
  let worstAt: Vec3 = corners[0];
  for (let j = 0; j < patch.nv; j++) {
    for (let i = 0; i < patch.nu; i++) {
      const u = patch.uMin + ((patch.uMax - patch.uMin) * i) / (patch.nu - 1);
      const v = patch.vMin + ((patch.vMax - patch.vMin) * j) / (patch.nv - 1);
      const p = planePoint(plane, u, v);
      const out = outsideBy(volume, p);
      if (out > worstOutside) {
        worstOutside = out;
        worstAt = p;
      }
      values.push(sample(p[0], p[1], p[2]));
    }
  }
  if (worstOutside > 0) {
    const { min, max } = volumeBounds(volume);
    throw new FieldOverlayError(
      `This ${quantity.name} overlay would sample [${worstAt.map((c) => c.toFixed(3)).join(", ")}], ` +
        `which is ${mm(worstOutside)}mm outside the solved domain ` +
        `[${min.map((c) => c.toFixed(3)).join(", ")}]..[${max.map((c) => c.toFixed(3)).join(", ")}]. ` +
        `The grid sampler CLAMPS such a query to the boundary cell without saying so, so the part of ` +
        `the patch the solve never covered would render as a smooth continuation of the edge value and ` +
        `read exactly like a solved region. Solve the domain the patch needs, or shrink the patch.`,
    );
  }

  const field = surfaceField({
    faces: [patchFace(plane, input.plane, patch)],
    sampling: { kind: "uvGrid", face: 0, nu: patch.nu, nv: patch.nv, corners },
    values,
    quantity,
  });
  return { field, underSampled: underSampling(patch, volume, plane) };
}

/**
 * THE (d) PRODUCER: a solved field volume becomes a derived overlay on a plane of this document.
 *
 * Convergence, degradations, trust and the severity floor all come from `report` through
 * {@link derivedFromStepReport} — this function adds no way to state them, which is why an overlay from
 * a solve that did not converge cannot be presented as one that did.
 */
export function projectFieldOntoPlane(input: {
  id: Id;
  producer: Id;
  doc: ThreeDDocument;
  plane: Id;
  datums?: Readonly<Record<Id, DatumPlane>>;
  patch: PlanePatch;
  volume: FieldVolume;
  quantity: FieldQuantity;
  report: StepReport;
  text?: string;
  severity?: DerivedSeverity;
}): DerivedFieldOverlay {
  const { field, underSampled } = sampleFieldOnPlane(input);
  const notes: string[] = [];
  if (input.text) notes.push(input.text);
  if (underSampled)
    notes.push(
      `sampled every ${underSampled.pitchMm.toFixed(3)}mm over a ${underSampled.cellMm.toFixed(3)}mm ` +
        `grid (${underSampled.ratio.toFixed(1)}x coarser than the solve): structure finer than the ` +
        `sample pitch is not in this picture`,
    );
  return derivedFromStepReport({
    id: input.id,
    producer: input.producer,
    field,
    report: input.report,
    ...(notes.length ? { text: notes.join(" — ") } : {}),
    ...(input.severity ? { severity: input.severity } : {}),
  });
}

// ── The legend, and the ONE ramp ───────────────────────────────────────────────────────────────────

/** What a legend beside an overlay says. Derived — a stated range can lie; this one is measured. */
export interface OverlayLegend {
  /** `temperature (K)`. */
  title: string;
  min: number;
  max: number;
  /** Everything the run could not do, in words. Empty only when nothing was degraded. */
  warnings: string[];
  /** `trusted` · `degraded` · `unreliable`, from W11's single derivation. */
  trust: DerivedTrust;
  /** The overlay's own note, when it carries one (an under-sampling notice, a caller's caption). */
  note?: string;
}

/**
 * The legend for a field overlay.
 *
 * Range comes from {@link fieldRange}, i.e. from the SAMPLES, never from a declared range — and trust
 * and warnings come from {@link derivedTrust} / {@link derivedWarnings}, the same single derivation the
 * annotation's own `severity` is floored by, so the picture, the badge and the legend cannot disagree.
 */
export function overlayLegend(ann: DerivedFieldOverlay): OverlayLegend {
  const { min, max } = fieldRange(ann.field);
  return {
    title: `${ann.field.quantity.name} (${ann.field.quantity.unit})`,
    min,
    max,
    warnings: derivedWarnings(ann),
    trust: derivedTrust(ann),
    ...(ann.text ? { note: ann.text } : {}),
  };
}

/**
 * THE ONE RAMP a field overlay is drawn with, `t` in [0,1] to sRGB [0,1] triples.
 *
 * One function for the same reason `app-eda/model/layer-color.ts` is one function: a legend swatch and
 * the samples in the viewport drawn from two ramps show the same value as two colours, and the reader
 * has no way to tell which one the number belongs to.
 *
 * ── THE RAMP THIS REPLACES CLAIMED THE PROPERTY AND DID NOT HAVE IT ─────────────────────────────────
 *
 * It was blue-cyan-yellow-red, documented as *"monotone in luminance so a greyscale print and a colour
 * screen order the values the same way"*. Recomputed from its own stops under Rec.709 (ITU-R BT.709-6
 * §3, the coefficients a display actually uses), that sentence was FALSE and false in the worst
 * direction: luminance peaked at t = 0.65 (L = 0.7737) and fell to L = 0.2782 at t = 1, so 35 of 101
 * samples went DOWN, and the hottest sample was greyscale-indistinguishable from t = 0.08
 * (L = 0.2796). On a greyscale print the maximum of the field read as very nearly its minimum. The
 * test that was supposed to guard it asserted only `L(0.5) > L(0)` — one point inside a wide window,
 * chosen to be true of that ramp rather than to test the claim.
 *
 * These stops are VIRIDIS (Smith & van der Walt, matplotlib 1.5), sampled at five points. Its whole
 * design brief is exactly the claim above — perceptually uniform AND monotonically increasing in
 * lightness — so the property is inherited from a published ramp rather than asserted about one
 * invented here. Measured on these stops: L rises from 0.0841 to 0.8695 with no non-increasing step
 * over 101 samples (linear interpolation of a linear functional keeps it monotone between stops, so
 * the stops alone settle it), which `field-overlay.test.ts` checks rather than restates.
 */
export function fieldRampColor(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  const stops: [number, [number, number, number]][] = [
    [0, [0.267, 0.005, 0.329]],
    [0.25, [0.229, 0.322, 0.545]],
    [0.5, [0.128, 0.567, 0.551]],
    [0.75, [0.37, 0.789, 0.383]],
    [1, [0.993, 0.906, 0.144]],
  ];
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i]!;
    if (x <= t1) {
      const [t0, c0] = stops[i - 1]!;
      const f = t1 === t0 ? 0 : (x - t0) / (t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
      ];
    }
  }
  return stops[stops.length - 1]![1];
}

// ── Choosing a patch, so a caller does not have to invent one ──────────────────────────────────────

/**
 * The largest patch of `plane` the volume covers, at a lattice that resolves the grid.
 *
 * The eight corners of the solved box are projected into the plane's (u,v) and the bounding rectangle
 * taken. For a plane whose normal is one of the box's own axes — every copper layer plane, and every
 * builtin — that rectangle IS the cross-section, so the patch is inside the domain by construction.
 * For a TILTED plane it is a bounding rectangle whose corners can sit outside the box, and
 * {@link projectFieldOntoPlane} will refuse it by name rather than clamp: which rectangle of a tilted
 * plane a solve actually covers is a genuine question, and picking one silently is how a picture comes
 * to claim a region nothing solved.
 *
 * `maxSamples` per axis is a rendering budget, not a physical bound: exceeding it costs an
 * under-sampling notice on the overlay, which is reported rather than hidden.
 */
export function volumePatchOnPlane(
  plane: DatumPlane,
  volume: FieldVolume,
  maxSamples = 96,
): PlanePatch {
  const { min, max } = volumeBounds(volume);
  const { u: U, v: V } = planeBasis(plane);
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]])
      for (const z of [min[2], max[2]]) {
        const d: Vec3 = [x - plane.origin[0], y - plane.origin[1], z - plane.origin[2]];
        const u = d[0] * U[0] + d[1] * U[1] + d[2] * U[2];
        const v = d[0] * V[0] + d[1] * V[1] + d[2] * V[2];
        uMin = Math.min(uMin, u);
        uMax = Math.max(uMax, u);
        vMin = Math.min(vMin, v);
        vMax = Math.max(vMax, v);
      }
  // The SAME in-plane cell `underSampling` measures against, so the lattice this chooses and the
  // notice that judges it cannot disagree about which axes the plane runs along.
  const cell = inPlaneCell(plane, volume);
  const count = (span: number) =>
    Math.max(
      2,
      Math.min(maxSamples, cell > 0 && Number.isFinite(cell) ? Math.round(span / cell) + 1 : 2),
    );
  return { uMin, uMax, vMin, vMax, nu: count(uMax - uMin), nv: count(vMax - vMin) };
}
