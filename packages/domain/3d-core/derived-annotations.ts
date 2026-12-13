// ============================================================================
// DERIVED ANNOTATIONS — computed, owned by a producer, and UNSAVEABLE BY SHAPE
// ============================================================================
//
// The authored annotation layer (`./annotations.ts`) is a person's writing: 7 GD&T types anchored to a
// `TopoRef`, persisted in the document, surviving rebuild. A DERIVED annotation is the opposite thing on
// every axis that matters, and the cheap way to build it — a `derived: true` flag on the authored union
// — is the defect this module exists to make impossible:
//
//   > The moment a derived annotation is REPRESENTABLE in the persisted layer, one will be persisted,
//   > and then a document opens showing a warning computed against geometry that has since changed,
//   > indistinguishable from a fresh one. "Last week's warnings shown as today's."
//
// So the three properties are not decorations on `Annotation`; they are why this is a different type.
//
// ── 1. A PRODUCER IT DIES WITH ──────────────────────────────────────────────────────────────────────
// An {@link AnnotationProducer} names the features it READ. Since W1 the document is a graph, so
// "what did this depend on" has an exact answer — `featureAncestors` — rather than a heuristic. The
// producer's INPUT CLOSURE is every named input plus every ancestor of every named input, and a
// {@link ProducerDigest} is that closure's content.
//
// THE CLOSURE IS NOT FEATURES-ONLY, and the first version of this module getting that wrong is the
// most expensive thing recorded here. Four kinds of document state move the geometry an overlay was
// computed against:
//
//   • THE FEATURES in the closure — their own JSON.
//   • THE DATUM PLANES those features are built on. `featureDependencies` already treats a
//     `PlaneRef {type:"datum"}` as an edge (L2: a reference is a dependency edge); `featureEdges`
//     then drops it because a plane is not a feature. W4 puts the COPPER LAYER PLANES in `doc.planes`
//     and a `pcbTrace`'s `layer.plane` is a plane id — so a stackup edit (board thickness, a layer's
//     z) moves every trace on it. Digesting features only left exactly that edit invisible.
//   • THE PARAMETERS BOUND to a closure member — and the BINDINGS as well as the values.
//     `applyParameters` writes `p.value` into `features[b.target][b.field]` before every rebuild, so
//     RETARGETING a parameter moves the geometry with the value untouched. Hashing `param.value`
//     alone made the whole binding axis a hope.
//   • DECLARED NON-GRAPH STATE — `environment`, `dynamics`, `bodyMeta` ({@link DocumentStateInput}).
//     A thermal overlay is computed at one ambient temperature, one solver spec and one copper
//     conductivity; none of the three is a feature, and a producer that reads them must be able to
//     SAY so. `inputs` cannot name them (it refuses anything not in `doc.features`), so they are a
//     separate, CLOSED vocabulary rather than a free-form key.
//
// When any of that content moves, the annotations this producer made are DEAD:
// {@link DerivedAnnotationLayer.read} drops them and reports `status:"stale"` naming exactly what
// moved. It does NOT return an empty list — an overlay that silently vanishes reads as "nothing to
// warn about", which is the same lie in a quieter voice — and it does not report it ONCE either. The
// first version evicted the entry on the read that reported it, so the second consumer in the same
// frame (a legend beside a viewport) saw `undefined` and `readAll` returned `[]`: the invariant this
// module states was true for exactly one caller. A dead producer becomes a TOMBSTONE that keeps
// answering `stale` with the same delta until someone republishes or {@link DerivedAnnotationLayer.drop}s
// it. The annotations themselves are released at the moment of death and can never be served again.
//
// ── 2. NO PERSISTENCE, BY SHAPE ─────────────────────────────────────────────────────────────────────
// There is no field on `ThreeDDocument` that can hold one, and there cannot be:
//
//   • The `type` discriminants (`derivedMarker` / `derivedFieldOverlay`) are disjoint from
//     `AnnotationType`, so `Annotation[] ← DerivedAnnotation` is a compile error, not a lint rule.
//   • Every derived annotation carries a MODULE-PRIVATE `unique symbol` brand. `JSON.stringify` drops
//     symbol-keyed properties unconditionally, so a value that has been through the document's graph
//     provably cannot satisfy {@link isDerivedAnnotation}. Persistence is not filtered out; it is
//     arithmetically unavailable.
//   • The live set lives in a {@link DerivedAnnotationLayer} — a session object the document does not
//     reference. `threeDToDocument(doc)` cannot reach it because nothing points at it.
//
// `type-reject/derived-annotations-must-not-compile.ts` states the compile-time half as executable
// evidence: `derived-annotations.reject.test.ts` runs `tsc` over it and fails if any marked line
// starts compiling.
//
// ── 3. A SURFACE-FIELD ANCHOR, AND THE DELIBERATE DECISION NOT TO EXTEND `Anchor` ───────────────────
// A heatmap over a board is neither a point nor a topological handle: it is a FIELD sampled onto a
// surface. The obvious move is a third `Anchor` variant. **It was rejected.** `Anchor` is
// `point | topo` and `anchorPoint(a: Anchor): Vec3` is TOTAL over it — every authored consumer calls
// it and gets a position. A third variant makes that function either partial (breaking every caller)
// or a liar (returning a centroid for a field, which is exactly "silently rendered as a point").
//
// So the field is its own anchor on its own annotation kind. {@link DerivedMarker} reuses the authored
// `Anchor` because a crosshair really is point-anchored; {@link DerivedFieldOverlay} carries a
// {@link SurfaceField} and NOTHING hands it to `anchorPoint`. {@link derivedAnchorPoint} is explicitly
// PARTIAL — `Vec3 | null` — and {@link requirePointAnchor} REFUSES with the quantity named rather than
// inventing a centroid.
//
// L4 — A SPECIALISED METHOD MUST PROVE ITS PRECONDITION — applies to the field itself, and the first
// version left it as prose. `sampling.face` was a declared reference that constrained NOTHING after
// its bounds check: a `uvGrid` could name a face at the origin and put its lattice a kilometre away
// on four wildly non-planar corners, and a `scatter` could sample anywhere at all. The samples are
// now BOUND to the faces the field declares: every face must declare a normal, the lattice must be
// non-degenerate, and every sample position must lie in the plane of a face the field names. A field
// over a genuinely curved face is REFUSED rather than accepted-and-mispositioned; lifting that needs
// a sampling kind that declares a curved domain (`PlaneRef`'s `unwrap` atlas is the shape it would
// take), and a loud refusal is the honest place to leave it.
//
// ── 4. A DEGRADATION THAT IS NOT REPORTED IS A LIE ──────────────────────────────────────────────────
// An overlay drawn from a solve that did not converge, presented identically to one that did, is the
// plausible-wrong-answer class. `StepReport` is the precedent AND the input: {@link derivedFromStepReport}
// reads the real `@commandagi/simulation` report — including its CLOSED `StepDegradationCode`
// vocabulary — rather than inventing a second convergence flag. Convergence is DERIVED from the
// presence of a `solve-not-converged` degradation; there is no way to hand-assert it, and a report in
// which NO SOLVER RAN is refused rather than reported as converged.
//
// TRUST AND SEVERITY ARE ONE DERIVATION. They were two, and they disagreed: a converged solve
// carrying a `dropped` degradation came back `unreliable` from `derivedTrust` and `info` on the
// annotation's own `severity` — and `severity` is the field a badge is drawn from. {@link derivedTrust}
// is now the single derivation and `severity` has a FLOOR taken from it, so a caller cannot
// under-report an overlay whose stage was refused.
//
// A field's VALUES are checked for the same reason: a field with no samples, or one whose solve
// produced NaN, normalised to `t = 0` everywhere and rendered as a clean uniform heatmap
// indistinguishable from a genuine constant field. Both are refused at construction.
//
// ── 5. A DERIVED ANNOTATION IS NEVER AN INPUT ───────────────────────────────────────────────────────
// It is a projection for a human. Three things push that way, and only the third is a mechanism:
// annotations are deep-frozen; a `DerivedRead` must be narrowed on `status` before `annotations` is
// reachable; and `derived-annotations.test.ts` SCANS this package's sources and fails if the document
// model or the rebuild imports this module at all. The first two are shapes that stop you EDITING one
// — they do nothing about reading one into an evaluation, which is the failure the law names.
//
// CONSUMERS: the two producers — routing crosshairs and simulation overlays — and the viewer surfaces
// that draw them are W12. This package is the mechanism only.

import { canonical, hashString } from "@commandagi/document/graph";
import type { StepDegradation, StepReport } from "./step-report.js";
import type { Vec3 } from "./kernel/geom";
import type { Anchor } from "./annotations";
import { anchorPoint } from "./annotations";
import { featureAncestors, featureDependencies } from "./feature-graph";
import type { Id } from "./ids";
import type { ThreeDDocument, TopoRef } from "./types";

// ── The brand. Module-private ON PURPOSE. ───────────────────────────────────────────────────────────
//
// Not exported, so the only way to obtain a `DerivedAnnotation` is one of the constructors below — and
// `JSON.stringify` drops symbol-keyed properties, so no value that has been through a file can have it.
const DERIVED: unique symbol = Symbol("commandagi.3d.derived-annotation");

// ── Refusals. Each names what failed. ───────────────────────────────────────────────────────────────

/** A producer that named an input the document does not contain, or published a foreign annotation. */
export class DerivedProducerError extends Error {
  readonly producer: Id;
  constructor(producer: Id, message: string) {
    super(message);
    this.name = "DerivedProducerError";
    this.producer = producer;
  }
}

/** A surface field whose samples contradict the layout, the values or the faces it declared. */
export class SurfaceFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SurfaceFieldError";
  }
}

/** A point was demanded from an annotation that is anchored to a FIELD. Never a centroid. */
export class DerivedAnchorError extends Error {
  readonly annotation: Id;
  constructor(annotation: Id, quantity: string) {
    super(
      `${annotation} is anchored to a surface field (${quantity}), which has no single point. ` +
        `A field must be rendered as a field; asking it for a position would place it somewhere it is not.`,
    );
    this.name = "DerivedAnchorError";
    this.annotation = annotation;
  }
}

/** A solve's record cannot support the claim an overlay would make from it. */
export class DerivedProvenanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DerivedProvenanceError";
  }
}

// ── Surface fields ──────────────────────────────────────────────────────────────────────────────────

/** What a field MEASURES. Required, because a legend that invents a unit is a lie with a colour ramp. */
export interface FieldQuantity {
  /** e.g. "temperature", "current density". */
  name: string;
  /** SI unit symbol, e.g. "K", "A/m^2". */
  unit: string;
}

/**
 * WHERE the samples sit — DECLARED by the producer, never inferred by a renderer.
 *
 * `perFace` is one sample per face in {@link SurfaceField.faces}, in order. `scatter` is explicit world
 * positions. `uvGrid` is a row-major `nu × nv` lattice bilinearly spanning one face's four corners
 * (`face` indexes into `faces`), which is what a solver that meshed a rectangular patch actually
 * produced.
 *
 * Every one of them is CHECKED against the faces in {@link surfaceField}: a declared reference that
 * constrains nothing after a bounds check is not a reference.
 */
export type SurfaceFieldSampling =
  | { readonly kind: "perFace" }
  | { readonly kind: "scatter"; readonly at: readonly Vec3[] }
  | {
      readonly kind: "uvGrid";
      readonly face: number;
      readonly nu: number;
      readonly nv: number;
      /** Corners in (u,v) order: (0,0), (1,0), (0,1), (1,1). */
      readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
    };

/** A scalar field sampled onto one or more faces. The derived layer's third anchor kind. */
export interface SurfaceField {
  readonly faces: readonly TopoRef[];
  readonly sampling: SurfaceFieldSampling;
  /** One scalar per position implied by {@link sampling}; the length is CHECKED at construction. */
  readonly values: readonly number[];
  readonly quantity: FieldQuantity;
}

/** How many samples {@link SurfaceFieldSampling} implies for a given face set. */
export function sampleCount(sampling: SurfaceFieldSampling, faces: readonly TopoRef[]): number {
  switch (sampling.kind) {
    case "perFace":
      return faces.length;
    case "scatter":
      return sampling.at.length;
    case "uvGrid":
      return sampling.nu * sampling.nv;
  }
}

// ── The plane a face declares, and the tolerance a sample is held to ────────────────────────────────
//
// A `TopoSignature` gives a centroid, a normal and an area. That is enough to say WHICH PLANE a planar
// face lies in and nothing about its extent, so "on the face" is checked as "in the face's plane" —
// the strongest predicate the data supports. It is not a weak one: it refuses the whole class the
// first version accepted, where a field named a face at the origin and drew itself a kilometre away.

/** Relative tolerance for "this point is in that plane". Geometry is mm, so this is 100nm at a 100mm board. */
const PLANE_TOL = 1e-6;

interface FacePlane {
  readonly point: Vec3;
  /** Unit normal. */
  readonly normal: Vec3;
}

function vlen(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function vsub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vcross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function vdot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * The plane of a declared face, REFUSING a face that does not declare one.
 *
 * A `TopoRef` whose signature carries no usable normal is not a face this module can host a field on:
 * every sample position would be unconstrained, which is the state this check exists to end.
 */
function facePlane(ref: TopoRef, index: number): FacePlane {
  const n = ref.signature.normal;
  if (!n)
    throw new SurfaceFieldError(
      `A surface field's face ${index} declares no normal, so there is no plane to hold its samples ` +
        `to. A field over a face must name a face whose signature says where that face IS.`,
    );
  const len = vlen(n);
  if (!Number.isFinite(len) || len === 0)
    throw new SurfaceFieldError(`A surface field's face ${index} declares a degenerate normal [${n}].`);
  return { point: ref.signature.point, normal: [n[0] / len, n[1] / len, n[2] / len] };
}

/** Signed distance from `p` to `plane`, and the tolerance it is judged against. */
function offPlane(p: Vec3, plane: FacePlane): number {
  return vdot(vsub(p, plane.point), plane.normal);
}

function withinPlane(p: Vec3, plane: FacePlane): boolean {
  return Math.abs(offPlane(p, plane)) <= PLANE_TOL * Math.max(1, vlen(p));
}

/**
 * Build a surface field, REFUSING everything that would make its picture a lie.
 *
 * Five refusals, and each closes a door through which a heatmap could be drawn that a viewer cannot
 * tell from a correct one:
 *
 *   1. NO FACES, or a face that does not say where it is.
 *   2. NO SAMPLES. `{kind:"scatter", at: []}` with `values: []` used to pass the cardinality check
 *      (0 === 0) and hand back a field whose range was `{Infinity, -Infinity}` — a legend of nothing.
 *   3. A VALUES ARRAY THAT CONTRADICTS THE DECLARED LAYOUT. A field with the wrong number of samples
 *      is not a field with a gap — it is a field whose samples are at unknown positions.
 *   4. A NON-FINITE VALUE. NaN normalises to `t = 0`, so a diverged solve rendered as a clean uniform
 *      heatmap, identical to a genuine constant field, with no warning anywhere.
 *   5. A SAMPLE THAT IS NOT ON A FACE THE FIELD NAMES (L4). The lattice must additionally be
 *      non-degenerate: four coincident or collinear corners put every sample on one point.
 */
export function surfaceField(input: {
  faces: readonly TopoRef[];
  sampling: SurfaceFieldSampling;
  values: readonly number[];
  quantity: FieldQuantity;
}): SurfaceField {
  const { faces, sampling, values, quantity } = input;
  if (faces.length === 0) throw new SurfaceFieldError(`A surface field must name at least one face.`);
  const planes = faces.map((f, i) => facePlane(f, i));

  if (sampling.kind === "uvGrid") {
    if (sampling.nu < 1 || sampling.nv < 1)
      throw new SurfaceFieldError(`A uvGrid needs nu >= 1 and nv >= 1; got ${sampling.nu}x${sampling.nv}.`);
    if (sampling.face < 0 || sampling.face >= faces.length)
      throw new SurfaceFieldError(
        `uvGrid names face index ${sampling.face} and the field has ${faces.length} face(s).`,
      );
  }

  const expected = sampleCount(sampling, faces);
  if (expected === 0)
    throw new SurfaceFieldError(
      `A ${sampling.kind} field with no samples is not a field: its range is empty and a colour ramp ` +
        `over it is a picture of nothing.`,
    );
  if (values.length !== expected)
    throw new SurfaceFieldError(
      `${sampling.kind} sampling over ${faces.length} face(s) implies ${expected} sample(s); ` +
        `${values.length} were given.`,
    );
  for (let i = 0; i < values.length; i++)
    if (!Number.isFinite(values[i]!))
      throw new SurfaceFieldError(
        `Sample ${i} of this ${quantity.name} field is ${values[i]}. A non-finite sample normalises to ` +
          `the bottom of the ramp, so a diverged solve would render as a clean constant field.`,
      );

  // L4 — the samples are BOUND to the faces, or the field is refused.
  switch (sampling.kind) {
    case "perFace":
      break; // a per-face sample IS the face's own signature point.
    case "scatter": {
      for (let i = 0; i < sampling.at.length; i++) {
        const p = sampling.at[i]!;
        if (!p.every((c) => Number.isFinite(c)))
          throw new SurfaceFieldError(`Scatter position ${i} is not finite: [${p}].`);
        if (!planes.some((pl) => withinPlane(p, pl)))
          throw new SurfaceFieldError(
            `Scatter position ${i} [${p}] lies in the plane of none of this field's ${faces.length} ` +
              `face(s) — nearest is ${Math.min(...planes.map((pl) => Math.abs(offPlane(p, pl))))}mm off. ` +
              `A field over a face must sample ON that face.`,
          );
      }
      break;
    }
    case "uvGrid": {
      const plane = planes[sampling.face]!;
      const [c00, c10, c01, c11] = sampling.corners;
      const area = vlen(vcross(vsub(c10, c00), vsub(c01, c00)));
      if (!(area > 0))
        throw new SurfaceFieldError(
          `This uvGrid's corners are degenerate (they span zero area), so every one of its ` +
            `${expected} samples would land on the same point.`,
        );
      const named = [c00, c10, c01, c11];
      for (let i = 0; i < named.length; i++)
        if (!withinPlane(named[i]!, plane))
          throw new SurfaceFieldError(
            `uvGrid corner ${i} [${named[i]}] is ${Math.abs(offPlane(named[i]!, plane))}mm off the ` +
              `plane of face ${sampling.face}, which it claims to span.`,
          );
      break;
    }
  }

  return Object.freeze({
    faces: Object.freeze([...faces]),
    sampling,
    values: Object.freeze([...values]),
    quantity: Object.freeze({ ...quantity }),
  });
}

/** The value range actually present in the field. DERIVED, never declared — a stated range can lie. */
export function fieldRange(field: SurfaceField): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const v of field.values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

/** One sample: where it is, what it reads, and where it falls in the field's own range. */
export interface SurfaceFieldSample {
  readonly at: Vec3;
  readonly value: number;
  /** Position within {@link fieldRange}, in `[0,1]`. A constant field is 0 everywhere, never NaN. */
  readonly t: number;
}

function bilinear(corners: readonly [Vec3, Vec3, Vec3, Vec3], u: number, v: number): Vec3 {
  const [c00, c10, c01, c11] = corners;
  const axis = (i: 0 | 1 | 2): number => {
    const a = c00[i] * (1 - u) + c10[i] * u;
    const b = c01[i] * (1 - u) + c11[i] * u;
    return a * (1 - v) + b * v;
  };
  return [axis(0), axis(1), axis(2)];
}

/**
 * The field as positioned samples — everything a renderer needs and nothing it has to guess.
 *
 * This is what "a surface field RENDERS" means at the model layer: the sampling declaration resolves to
 * world positions with no viewer, no kernel and no three.js anywhere near it.
 */
export function surfaceFieldSamples(field: SurfaceField): SurfaceFieldSample[] {
  const { min, max } = fieldRange(field);
  const span = max - min;
  const norm = (v: number) => (span > 0 ? (v - min) / span : 0);
  const out: SurfaceFieldSample[] = [];
  const s = field.sampling;
  switch (s.kind) {
    case "perFace":
      for (let i = 0; i < field.faces.length; i++)
        out.push({ at: field.faces[i]!.signature.point, value: field.values[i]!, t: norm(field.values[i]!) });
      return out;
    case "scatter":
      for (let i = 0; i < s.at.length; i++)
        out.push({ at: s.at[i]!, value: field.values[i]!, t: norm(field.values[i]!) });
      return out;
    case "uvGrid": {
      // Row-major: v is the outer index, u the inner — the order a meshed patch is written in.
      for (let j = 0; j < s.nv; j++) {
        for (let i = 0; i < s.nu; i++) {
          const u = s.nu === 1 ? 0 : i / (s.nu - 1);
          const v = s.nv === 1 ? 0 : j / (s.nv - 1);
          const k = j * s.nu + i;
          out.push({ at: bilinear(s.corners, u, v), value: field.values[k]!, t: norm(field.values[k]!) });
        }
      }
      return out;
    }
  }
}

// ── Provenance: how the number was arrived at ───────────────────────────────────────────────────────

/**
 * `computed` is a deterministic derivation with nothing to converge (a routing crosshair is arithmetic
 * over the net relation). `solved` came out of a numerical solve and MUST carry whether it converged.
 */
export type DerivedProvenance =
  | { readonly kind: "computed" }
  | {
      readonly kind: "solved";
      /** DERIVED from the step report's degradations — never hand-asserted. */
      readonly converged: boolean;
      /** Simulated seconds asked for and actually advanced. Unequal ⇒ the overlay is of a shorter run. */
      readonly requested: number;
      readonly advanced: number;
      /** False as soon as any kernel that ran declares itself non-deterministic. */
      readonly deterministic: boolean;
    };

/**
 * Convergence, read off a real {@link StepReport}.
 *
 * `solve-not-converged` is a member of the report's CLOSED degradation vocabulary, so this is a lookup
 * rather than a second convergence flag that could drift from the first.
 */
export function stepReportConverged(report: StepReport): boolean {
  return !report.degradations.some((d) => d.code === "solve-not-converged");
}

/**
 * {@link DerivedProvenance} for an overlay produced by a solve, taken from that solve's own record.
 *
 * REFUSES a report in which no solver ran. `emptyStepReport(dt)` has `solvers: []` and no degradations,
 * so it satisfied every convergence question by having nothing to answer them with — an overlay built
 * from it claimed `converged: true` and `trusted` for a solve that never happened.
 */
export function provenanceFromStepReport(report: StepReport): DerivedProvenance {
  if (report.solvers.length === 0)
    throw new DerivedProvenanceError(
      `This step report names no solver, so nothing ran and there is no solve for an overlay to be OF. ` +
        `A report with an empty solver list cannot support a convergence claim.`,
    );
  return {
    kind: "solved",
    converged: stepReportConverged(report),
    requested: report.requested,
    advanced: report.advanced,
    deterministic: report.deterministic,
  };
}

// ── The derived annotation union ────────────────────────────────────────────────────────────────────

export type DerivedSeverity = "info" | "warning" | "error";

interface DerivedAnnotationBase {
  /** The brand. Module-private symbol ⇒ unforgeable outside this file and unrepresentable in JSON. */
  readonly [DERIVED]: true;
  readonly id: Id;
  /** The {@link AnnotationProducer} that made it. It dies when that producer's inputs move. */
  readonly producer: Id;
  /** Never below the floor {@link derivedTrust} implies — see {@link severityFor}. */
  readonly severity: DerivedSeverity;
  readonly provenance: DerivedProvenance;
  /** What the production could NOT do. The closed `StepDegradation` vocabulary, verbatim. */
  readonly degradations: readonly StepDegradation[];
}

/** A point-anchored computed mark — (c)'s "a route is needed here" crosshair. */
export interface DerivedMarker extends DerivedAnnotationBase {
  readonly type: "derivedMarker";
  readonly glyph: "crosshair" | "warning" | "target";
  /** The AUTHORED anchor, reused deliberately: a crosshair really is a point. */
  readonly anchor: Anchor;
  readonly text: string;
}

/** A scalar field projected onto board faces — (d)'s simulation heatmap. */
export interface DerivedFieldOverlay extends DerivedAnnotationBase {
  readonly type: "derivedFieldOverlay";
  readonly field: SurfaceField;
  readonly text?: string;
}

export type DerivedAnnotation = DerivedMarker | DerivedFieldOverlay;

/**
 * Is this a live derived annotation?
 *
 * The check is the SYMBOL, not the `type` string, and that is the whole point: a value read back from a
 * document's code — or from any JSON at all — cannot have a symbol-keyed property, so this is `false` for
 * everything that has ever been persisted, by arithmetic rather than by policy.
 */
export function isDerivedAnnotation(value: unknown): value is DerivedAnnotation {
  return (
    typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[DERIVED] === true
  );
}

// ── What it is honest about — ONE derivation, used by the badge and by the legend ───────────────────

/** `trusted` · `degraded` (something was clamped or dropped) · `unreliable` (it did not converge). */
export type DerivedTrust = "trusted" | "degraded" | "unreliable";

function warningsOf(
  provenance: DerivedProvenance,
  degradations: readonly StepDegradation[],
): string[] {
  const out: string[] = [];
  if (provenance.kind === "solved") {
    if (!provenance.converged) out.push(`the solve did not converge`);
    if (provenance.advanced < provenance.requested)
      out.push(`the run advanced ${provenance.advanced}s of the ${provenance.requested}s asked for`);
    if (!provenance.deterministic) out.push(`a kernel in this run declares itself non-deterministic`);
  }
  for (const d of degradations) if (d.severity !== "info") out.push(`${d.code}: ${d.detail}`);
  return out;
}

function trustOf(
  provenance: DerivedProvenance,
  degradations: readonly StepDegradation[],
): DerivedTrust {
  if (provenance.kind === "solved" && !provenance.converged) return "unreliable";
  if (degradations.some((d) => d.severity === "refused" || d.severity === "dropped")) return "unreliable";
  return warningsOf(provenance, degradations).length > 0 ? "degraded" : "trusted";
}

/**
 * Everything wrong with this annotation, in words, for the legend beside it.
 *
 * Empty means "nothing was degraded", which is a claim this layer is willing to make only because
 * convergence and the degradation list both come from the producing run's own report.
 */
export function derivedWarnings(ann: DerivedAnnotation): string[] {
  return warningsOf(ann.provenance, ann.degradations);
}

/** How far this annotation can be believed. The one derivation `severity` is floored by. */
export function derivedTrust(ann: DerivedAnnotation): DerivedTrust {
  return trustOf(ann.provenance, ann.degradations);
}

const SEVERITY_RANK: Readonly<Record<DerivedSeverity, number>> = { info: 0, warning: 1, error: 2 };

/** The severity a given trust may never be shown BELOW. `unreliable` is not an informational badge. */
const SEVERITY_FLOOR: Readonly<Record<DerivedTrust, DerivedSeverity>> = {
  trusted: "info",
  degraded: "warning",
  unreliable: "error",
};

/**
 * The severity an annotation carries: what the producer asked for, RAISED to the floor its trust
 * implies.
 *
 * `severity` is the field a viewer badges by and `derivedTrust` is behind a function call, so a
 * disagreement between them is reported to the user as the quieter of the two. There was one: a
 * converged solve carrying a `contact-dropped` degradation was `unreliable` and `info` at the same
 * time. A producer can raise its own severity and can never lower it below the record.
 */
function severityFor(
  requested: DerivedSeverity | undefined,
  provenance: DerivedProvenance,
  degradations: readonly StepDegradation[],
): DerivedSeverity {
  const floor = SEVERITY_FLOOR[trustOf(provenance, degradations)];
  const asked = requested ?? "info";
  return SEVERITY_RANK[asked] >= SEVERITY_RANK[floor] ? asked : floor;
}

// ── Constructors — the only way to make one ─────────────────────────────────────────────────────────

function degradationsOf(report: StepReport | undefined): readonly StepDegradation[] {
  return Object.freeze(report ? report.degradations.map((d) => Object.freeze({ ...d })) : []);
}

/** A computed point mark. `report` is optional: arithmetic over the graph has no solve to report on. */
export function derivedMarker(input: {
  id: Id;
  producer: Id;
  anchor: Anchor;
  text: string;
  glyph?: DerivedMarker["glyph"];
  severity?: DerivedSeverity;
  report?: StepReport;
}): DerivedMarker {
  const provenance: DerivedProvenance = input.report
    ? provenanceFromStepReport(input.report)
    : { kind: "computed" };
  const degradations = degradationsOf(input.report);
  return Object.freeze({
    [DERIVED]: true as const,
    type: "derivedMarker" as const,
    id: input.id,
    producer: input.producer,
    severity: severityFor(input.severity ?? "warning", provenance, degradations),
    glyph: input.glyph ?? "crosshair",
    anchor: input.anchor,
    text: input.text,
    provenance,
    degradations,
  });
}

/**
 * A field overlay built FROM a solve's own record.
 *
 * There is no parameter for "converged": it is read out of `report`, so a caller cannot present a
 * diverged solve as a converged one without editing this file — which is the mutation the test suite
 * kills. `severity` is floored by {@link derivedTrust} for the same reason one level down.
 */
export function derivedFromStepReport(input: {
  id: Id;
  producer: Id;
  field: SurfaceField;
  report: StepReport;
  text?: string;
  severity?: DerivedSeverity;
}): DerivedFieldOverlay {
  const provenance = provenanceFromStepReport(input.report);
  const degradations = degradationsOf(input.report);
  return Object.freeze({
    [DERIVED]: true as const,
    type: "derivedFieldOverlay" as const,
    id: input.id,
    producer: input.producer,
    severity: severityFor(input.severity, provenance, degradations),
    field: input.field,
    text: input.text,
    provenance,
    degradations,
  });
}

// ── Anchoring: partial ON PURPOSE ───────────────────────────────────────────────────────────────────

/** What a derived annotation is attached to. A field is a first-class case, not a degenerate point. */
export type DerivedAnchor =
  | { readonly kind: "anchor"; readonly anchor: Anchor }
  | { readonly kind: "surfaceField"; readonly field: SurfaceField };

export function derivedAnchor(ann: DerivedAnnotation): DerivedAnchor {
  return ann.type === "derivedMarker"
    ? { kind: "anchor", anchor: ann.anchor }
    : { kind: "surfaceField", field: ann.field };
}

/**
 * The world position — or `null` when there is not one.
 *
 * PARTIAL by design. A point-anchored consumer that calls this on a field gets `null` and must decide
 * what to do; it never gets a centroid that would draw the whole board's heat at one corner.
 */
export function derivedAnchorPoint(ann: DerivedAnnotation): Vec3 | null {
  return ann.type === "derivedMarker" ? anchorPoint(ann.anchor) : null;
}

/** The same question asked by a consumer that can ONLY draw points — and it REFUSES rather than guess. */
export function requirePointAnchor(ann: DerivedAnnotation): Vec3 {
  if (ann.type === "derivedMarker") return anchorPoint(ann.anchor);
  throw new DerivedAnchorError(ann.id, ann.field.quantity.name);
}

/**
 * Every FEATURE this annotation is pinned to — the TopoRefs it carries, as dependency edges (L2).
 *
 * `featureDependencies` treats a feature's own `TopoRef`s as edges and `pushTopo` is the code that does
 * it; a derived annotation holds `TopoRef`s too (a marker's `topo` anchor, a field's faces) and the
 * first version of this module collected none of them. An overlay could therefore be pinned to
 * geometry OUTSIDE its producer's declared closure and then survive every edit to the thing it was
 * drawn on. {@link DerivedAnnotationLayer.publish} refuses that.
 */
export function annotationFeatureRefs(ann: DerivedAnnotation): Id[] {
  const out = new Set<Id>();
  if (ann.type === "derivedMarker") {
    if (ann.anchor.type === "topo" && ann.anchor.ref.feature) out.add(ann.anchor.ref.feature);
  } else {
    for (const f of ann.field.faces) if (f.feature) out.add(f.feature);
  }
  return [...out].sort();
}

/**
 * The refs of these annotations that name a DOCUMENT PLANE rather than a feature.
 *
 * A `TopoRef` names "the thing this is on", and for a field overlay that thing is a PLANE — a copper
 * layer, or one of the three builtins every document has. W4's layer planes are `datumPlane`
 * FEATURES so they land in the closure like any other feature; `plane_xy` / `plane_xz` / `plane_yz`
 * and an imported plane are entries of `doc.planes` and are not features at ALL, so the closure check
 * refused every overlay on them. That is the whole of surface (d) on a document nobody has added a
 * datum plane to, which is every mechanical part — measured as
 * `Annotation o is anchored to feature plane_xy, which is not in sim.thermal's input closure [box1]`.
 *
 * Accepting them is not a hole in L2, because these ids are folded into the producer's digest by
 * {@link producerDigest}'s `extraPlanes`: an overlay on a plane dies when that plane moves, exactly as
 * one anchored to a feature dies when the feature does. A ref that names NEITHER a closure member nor
 * a plane of this document is still refused by name.
 */
export function annotationPlaneRefs(
  doc: ThreeDDocument,
  annotations: readonly DerivedAnnotation[],
): Id[] {
  const out = new Set<Id>();
  for (const ann of annotations)
    for (const ref of annotationFeatureRefs(ann))
      if (!doc.features[ref] && doc.planes?.[ref]) out.add(ref);
  return [...out].sort();
}

// ── The producer, and staleness as a GRAPH question ─────────────────────────────────────────────────

/**
 * NON-GRAPH document state a producer may declare a dependency on. A CLOSED vocabulary.
 *
 * `AnnotationProducer.inputs` names features and refuses anything else, which left three fields of the
 * document — every one of which a simulation overlay actually depends on — impossible to declare at
 * all: a thermal heatmap computed at one ambient temperature (`environment`), one solver spec
 * (`dynamics`) and one copper conductivity (`bodyMeta`) was served unchanged after all three were
 * edited. Closed rather than a free-form key path, because "the producer digests whatever string it
 * likes" is a second addressing scheme nobody can check.
 */
export type DocumentStateInput = "environment" | "dynamics" | "bodyMeta";

/** Whatever computed a set of derived annotations, and everything it read to do it. */
export interface AnnotationProducer {
  readonly id: Id;
  /** Human label for a legend or a refusal. */
  readonly label: string;
  /** The FEATURES this producer read. Its outputs die when the closure of these moves. */
  readonly inputs: readonly Id[];
  /** Non-graph document state it also read. Digested exactly like the closure. */
  readonly reads?: readonly DocumentStateInput[];
}

/**
 * The content of a producer's input closure at one instant.
 *
 * `closure` is every input plus every ANCESTOR of every input — the exact answer W1's graph gives to
 * "what does this depend on". `planes` is every DATUM PLANE those features are built on, which is a
 * reference the graph makes and `featureEdges` drops (a plane is not a feature). `parameters` covers
 * the parameters bound to a closure member — VALUE AND BINDINGS, because `applyParameters` writes the
 * value into the field the binding names, so retargeting one moves geometry with the value untouched.
 * `document` covers the declared {@link DocumentStateInput}s.
 */
export interface ProducerDigest {
  readonly closure: readonly Id[];
  readonly planes: readonly Id[];
  readonly features: Readonly<Record<Id, string>>;
  readonly planeContent: Readonly<Record<Id, string>>;
  readonly parameters: Readonly<Record<string, string>>;
  readonly document: Readonly<Record<string, string>>;
}

/** What moved between two digests. Every field NAMES the thing that changed. */
export interface DigestDelta {
  readonly added: readonly Id[];
  readonly removed: readonly Id[];
  readonly changed: readonly Id[];
  readonly planes: readonly Id[];
  readonly parameters: readonly string[];
  readonly document: readonly DocumentStateInput[];
}

export function digestIsEmpty(delta: DigestDelta): boolean {
  return (
    delta.added.length === 0 &&
    delta.removed.length === 0 &&
    delta.changed.length === 0 &&
    delta.planes.length === 0 &&
    delta.parameters.length === 0 &&
    delta.document.length === 0
  );
}

/**
 * The closure of a producer's inputs: every input, plus every ancestor of every input, sorted.
 *
 * REFUSES an input the document does not contain — a producer that read a feature which is gone did
 * not produce a stale annotation, it produced a meaningless one, and the difference should be loud.
 */
export function producerClosure(doc: ThreeDDocument, producer: AnnotationProducer): Id[] {
  const out = new Set<Id>();
  for (const id of producer.inputs) {
    if (!doc.features[id])
      throw new DerivedProducerError(
        producer.id,
        `Producer ${producer.label} (${producer.id}) names input feature ${id}, which this document does not contain.`,
      );
    out.add(id);
    for (const anc of featureAncestors(doc, id)) out.add(anc);
  }
  return [...out].sort();
}

/**
 * The DATUM PLANES the closure is built on — sketch planes, and W4's copper layer planes.
 *
 * `featureDependencies` already emits a `{type:"datum"}` `PlaneRef`'s plane id, a `pcbTrace`'s
 * `layer.plane` and a footprint's layer planes as edges (L2); `featureEdges` filters them out because
 * they are not features, which is correct for ordering and wrong for staleness. This is the one
 * derivation of that edge set, read back rather than rewritten.
 */
export function producerPlanes(doc: ThreeDDocument, producer: AnnotationProducer): Id[] {
  const out = new Set<Id>();
  for (const id of producerClosure(doc, producer)) {
    const feature = doc.features[id];
    if (!feature) continue;
    for (const dep of featureDependencies(feature)) if (doc.planes[dep]) out.add(dep);
  }
  return [...out].sort();
}

/**
 * A content digest of everything the producer read. Two equal digests mean nothing it read moved.
 *
 * `extraPlanes` are plane ids the producer's OUTPUT is anchored to that its closure does not already
 * reach — {@link annotationPlaneRefs}. They are digested identically to a closure plane, which is what
 * lets a field overlay be anchored to a builtin plane without the anchor stopping being an edge: the
 * plane's content is in the digest either way, so moving it kills the overlay. A plane named here that
 * the document no longer holds simply drops out of `planeContent`, and `movedKeys` reports its
 * disappearance as movement — the loudest kind of stale, which is what deleting a plane is.
 */
export function producerDigest(
  doc: ThreeDDocument,
  producer: AnnotationProducer,
  extraPlanes: readonly Id[] = [],
): ProducerDigest {
  const closure = producerClosure(doc, producer);
  const inClosure = new Set(closure);
  const features: Record<Id, string> = {};
  for (const id of closure) features[id] = hashString(canonical(doc.features[id]));

  const planes = [
    ...new Set([...producerPlanes(doc, producer), ...extraPlanes.filter((id) => doc.planes?.[id])]),
  ].sort();
  const planeContent: Record<Id, string> = {};
  for (const id of planes) planeContent[id] = hashString(canonical(doc.planes[id]));

  const parameters: Record<string, string> = {};
  for (const name of Object.keys(doc.parameters ?? {}).sort()) {
    const param = doc.parameters[name];
    if (!param?.bindings) continue;
    if (!param.bindings.some((b) => inClosure.has(b.target))) continue;
    // THE WHOLE PARAMETER, not just its value: `{value: 5, bindings: [extrude.distance]}` and
    // `{value: 5, bindings: [extrude.angle]}` drive different geometry from the same number.
    parameters[name] = hashString(canonical(param));
  }

  const document: Record<string, string> = {};
  for (const key of [...(producer.reads ?? [])].sort())
    document[key] = hashString(canonical(doc[key] ?? null));

  return Object.freeze({
    closure: Object.freeze(closure),
    planes: Object.freeze(planes),
    features,
    planeContent,
    parameters,
    document,
  });
}

function movedKeys(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((n) => before[n] !== after[n]).sort();
}

/** Which closure members were added, removed or edited, and which planes, parameters and state moved. */
export function digestDelta(before: ProducerDigest, after: ProducerDigest): DigestDelta {
  const added: Id[] = [];
  const removed: Id[] = [];
  const changed: Id[] = [];
  for (const id of after.closure) {
    if (!(id in before.features)) added.push(id);
    else if (before.features[id] !== after.features[id]) changed.push(id);
  }
  for (const id of before.closure) if (!(id in after.features)) removed.push(id);

  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    planes: movedKeys(before.planeContent, after.planeContent),
    parameters: movedKeys(before.parameters, after.parameters),
    document: movedKeys(before.document, after.document) as DocumentStateInput[],
  };
}

// ── The layer: a session object the document does not reference ─────────────────────────────────────

/**
 * What a read of a producer's annotations returns.
 *
 * `annotations` is reachable ONLY on the `fresh` branch, so a caller cannot obtain a derived annotation
 * without having faced the possibility that it is dead. That is the shape half of "a derived annotation
 * is never an input": you have to hold a live document to get one at all.
 */
export type DerivedRead =
  | {
      readonly status: "fresh";
      readonly producer: AnnotationProducer;
      readonly annotations: readonly DerivedAnnotation[];
    }
  | { readonly status: "stale"; readonly producer: AnnotationProducer; readonly changed: DigestDelta };

interface LiveEntry {
  readonly state: "live";
  readonly producer: AnnotationProducer;
  readonly digest: ProducerDigest;
  readonly annotations: readonly DerivedAnnotation[];
}

/**
 * A producer whose inputs moved. It holds NO annotations — they died the instant the delta was
 * computed — and it keeps reporting the delta that killed them until someone republishes or drops it.
 */
interface DeadEntry {
  readonly state: "dead";
  readonly producer: AnnotationProducer;
  readonly changed: DigestDelta;
}

type LayerEntry = LiveEntry | DeadEntry;

/**
 * THE LIVE SET. In memory, for this session, and NOT part of the document.
 *
 * A class rather than a field, and that is the persistence guarantee in its most direct form:
 * `threeDToDocument(doc)` walks `doc`, `doc` does not reference this, and `DerivedAnnotation` has no
 * home in `ThreeDDocument` even if someone tried.
 */
export class DerivedAnnotationLayer {
  private readonly entries = new Map<Id, LayerEntry>();

  /** How many producers currently hold LIVE annotations. A tombstone holds none and is not counted. */
  get size(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.state === "live") n++;
    return n;
  }

  /** Every producer this layer has something to say about — live or dead — in insertion order. */
  producers(): AnnotationProducer[] {
    return [...this.entries.values()].map((e) => e.producer);
  }

  /**
   * Record what a producer computed, together with the digest of the inputs it computed it FROM.
   *
   * Publishing replaces the producer's previous output wholesale — an overlay is a snapshot of one
   * derivation, never an accumulation of several — and it is how a dead producer comes back.
   *
   * REFUSES an annotation belonging to another producer, and REFUSES one pinned to a feature outside
   * the producer's own closure: an annotation's `TopoRef`s are dependency edges exactly like a
   * feature's (L2), and an overlay drawn on geometry its producer never declared would survive every
   * edit to the thing it is drawn on.
   */
  publish(
    doc: ThreeDDocument,
    producer: AnnotationProducer,
    annotations: readonly DerivedAnnotation[],
  ): void {
    const planeRefs = annotationPlaneRefs(doc, annotations);
    const digest = producerDigest(doc, producer, planeRefs);
    const inClosure = new Set(digest.closure);
    const onPlane = new Set(planeRefs);
    for (const ann of annotations) {
      if (ann.producer !== producer.id)
        throw new DerivedProducerError(
          producer.id,
          `Annotation ${ann.id} claims producer ${ann.producer} and was published by ${producer.id}. ` +
            `An annotation belongs to exactly one producer, because that is what it dies with.`,
        );
      for (const ref of annotationFeatureRefs(ann)) {
        if (inClosure.has(ref) || onPlane.has(ref)) continue;
        throw new DerivedProducerError(
          producer.id,
          `Annotation ${ann.id} is anchored to ${ref}, which is neither a plane of this document nor ` +
            `in ${producer.id}'s input closure [${digest.closure.join(", ")}]. An annotation pinned ` +
            `outside what it dies with would survive every edit to the geometry it is drawn on.`,
        );
      }
    }
    this.entries.set(producer.id, {
      state: "live",
      producer,
      digest,
      annotations: Object.freeze([...annotations]),
    });
  }

  /**
   * Forget a producer entirely — live output AND the tombstone of a dead one.
   *
   * This is what a consumer calls when the producer itself is torn down, and it is the ONLY way a
   * staleness notice stops being reported: a notice that goes away on its own is the vanishing overlay
   * this module exists to prevent.
   */
  drop(producerId: Id): void {
    this.entries.delete(producerId);
  }

  /**
   * Read one producer's annotations AGAINST A DOCUMENT.
   *
   * The document is not optional and never cached: freshness is re-derived on every read, so there is
   * no window in which a stale overlay is served. When the inputs have moved the annotations are
   * RELEASED — they can never be served again, even if the document is reverted — and the entry
   * becomes a tombstone that keeps reporting `stale` with the delta that killed it.
   *
   * That last part is not a detail. The first version DELETED the entry as it reported it, so the
   * notice was delivered exactly once: a viewport that read first got `stale` and the legend beside it
   * got `undefined`, `readAll` went empty, and a discarded React render consumed the only copy. "An
   * overlay that silently vanishes reads as nothing to warn about" was the invariant, and it held for
   * one caller.
   */
  read(doc: ThreeDDocument, producerId: Id): DerivedRead | undefined {
    const entry = this.entries.get(producerId);
    if (!entry) return undefined;
    if (entry.state === "dead")
      return { status: "stale", producer: entry.producer, changed: entry.changed };

    let now: ProducerDigest;
    try {
      // The SAME extra planes the publish digested — read off the annotations this entry holds, so a
      // plane that has since been deleted drops out of `planeContent` and reads as movement.
      now = producerDigest(doc, entry.producer, annotationPlaneRefs(doc, entry.annotations));
    } catch (err) {
      // An input feature was DELETED. That is the loudest kind of stale.
      if (err instanceof DerivedProducerError) {
        return this.kill(entry, {
          added: [],
          removed: entry.producer.inputs.filter((id) => !doc.features[id]).sort(),
          changed: [],
          planes: [],
          parameters: [],
          document: [],
        });
      }
      throw err;
    }
    const delta = digestDelta(entry.digest, now);
    if (!digestIsEmpty(delta)) return this.kill(entry, delta);
    return { status: "fresh", producer: entry.producer, annotations: entry.annotations };
  }

  /** Release a live entry's annotations and leave the tombstone that keeps reporting why. */
  private kill(entry: LiveEntry, changed: DigestDelta): DerivedRead {
    this.entries.set(entry.producer.id, { state: "dead", producer: entry.producer, changed });
    return { status: "stale", producer: entry.producer, changed };
  }

  /** Every producer read against `doc`, in insertion order. Dead ones keep reporting that they died. */
  readAll(doc: ThreeDDocument): DerivedRead[] {
    const out: DerivedRead[] = [];
    for (const id of [...this.entries.keys()]) {
      const read = this.read(doc, id);
      if (read) out.push(read);
    }
    return out;
  }
}
