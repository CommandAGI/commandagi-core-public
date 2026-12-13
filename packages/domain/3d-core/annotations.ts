// ============================================================================
// Annotations — the GD&T / DIMENSIONS & ANNOTATIONS layer
// ============================================================================
//
// A formal engineering-annotation layer over a 3D document: linear/radial/angular DIMENSIONS, NOTES with
// leaders, DATUM feature labels, GD&T FEATURE-CONTROL FRAMES (geometric tolerances), and SURFACE-FINISH
// symbols. Like {@link import("./materials").Decal}s and {@link import("./animation").ThreeDAnimation}, this is
// an ADDITIVE, document-level layer — it is drawn OVER the model (in the viewport, in a 2D drawing export)
// and NEVER alters the B-rep. Every annotation anchors via the same {@link import("./types").TopoRef}
// face/edge/vertex handles the measurement + feature systems use (or a bare point), so an annotation SURVIVES
// A REBUILD: the topo signature re-resolves to the moved sub-shape and the dimension re-measures itself.
//
// The model is kernel-free (pure data + pure math over stored anchor points), so it lives in app-3d-design with
// the rest of the document model; the viewport re-resolves TopoRefs against the LIVE rebuild for exact
// placement, but the pure helpers here always have a usable value from the captured signature point.

import type { Vec3 } from "./kernel/geom";
import type { Id } from "./ids";
import type { TopoRef } from "./types";
import { toleranceSuffix, type DimensionTolerance } from "./tolerances";

// ── Anchors ────────────────────────────────────────────────────────────────

/**
 * Where an annotation attaches in space. Either a bare world POINT (mm) or a robust TOPOLOGY REFERENCE
 * (face center / edge midpoint / vertex) that re-resolves across rebuilds. A topo anchor always carries a
 * usable position in `ref.signature.point`, so {@link anchorPoint} is kernel-free.
 */
export type Anchor = { type: "point"; at: Vec3 } | { type: "topo"; ref: TopoRef } | AnchorGroup | AnchorOf | AnchorGeometry | AnchorPart;

/** The whole part: a tolerance or a note on the part's shape itself, not on a feature of it (`all over`). */
export interface AnchorPart {
  type: "part";
}

/**
 * A feature of several faces, edges or features (an AP242 shape aspect that is not one face): `items` are what it names
 * itself, `of` the features it is made of. `kind` says how (docs/engineering.md § PMI in STEP):
 *   absent       one feature of the faces and edges in `items` (a bore of two half-cylinders)
 *   composite    one feature made of the features in `of` (COMPOSITE_SHAPE_ASPECT)
 *   pattern      a pattern of the features in `of`: "4X" (COMPOSITE_GROUP_SHAPE_ASPECT)
 *   allAround    all around the profile of `of` (ALL_AROUND_SHAPE_ASPECT)
 *   between      between the features in `of` (BETWEEN_SHAPE_ASPECT)
 *   centre       the centre (an axis, a median plane) of the features in `of` (CENTRE_OF_SYMMETRY); `items` its
 *                geometry when the file gives it
 */
export interface AnchorGroup {
  type: "group";
  kind?: "composite" | "pattern" | "allAround" | "between" | "centre";
  items?: Anchor[];
  of?: Anchor[];
}

/** The feature another annotation is on: a datum feature, a datum target, a size that is a datum feature. */
export interface AnchorOf {
  type: "of";
  /** The annotation's id. */
  id: Id;
}

/**
 * Geometry that is no face or edge of the model (AP242 supplemental geometry): an axis, a line of a datum target, a
 * point. In millimetres, in the model's frame.
 */
export interface AnchorGeometry {
  type: "geometry";
  shape: SupplementalShape;
}

export type SupplementalShape =
  | { kind: "point"; at: Vec3 }
  | { kind: "line"; from: Vec3; to: Vec3 }
  | { kind: "circle"; center: Vec3; normal: Vec3; radius: number; from?: Vec3; to?: Vec3 }
  | { kind: "curves"; of: SupplementalShape[] }
  /** A placement (a datum reference frame's axes): its origin, its z and its x directions. */
  | { kind: "axes"; origin: Vec3; axis: Vec3; refDirection: Vec3 };

/** The world position (mm) of an anchor: the point, the topo ref's captured point, a group's first member's. */
export function anchorPoint(a: Anchor): Vec3 {
  switch (a.type) {
    case "point":
      return a.at;
    case "topo":
      return a.ref.signature.point;
    case "group": {
      const first = a.items?.[0] ?? a.of?.[0];
      return first ? anchorPoint(first) : [0, 0, 0];
    }
    case "geometry":
      return shapePoint(a.shape);
    case "of":
    case "part":
      return [0, 0, 0];
  }
}

function shapePoint(s: SupplementalShape): Vec3 {
  if (s.kind === "point") return s.at;
  if (s.kind === "line") return midpoint(s.from, s.to);
  if (s.kind === "circle") return s.center;
  if (s.kind === "axes") return s.origin;
  return s.of[0] ? shapePoint(s.of[0]) : [0, 0, 0];
}

/** An anchor with each `of` reference replaced by the anchor of the annotation it names, as far as the chain goes. */
export function resolveAnchor(a: Anchor, all: readonly Annotation[], seen: ReadonlySet<string> = new Set()): Anchor {
  if (a.type !== "of" || seen.has(a.id)) return a;
  const target = all.find((x) => x.id === a.id);
  const own = target ? mainAnchor(target) : undefined;
  return own ? resolveAnchor(own, all, new Set(seen).add(a.id)) : a;
}

/** The feature an annotation is on: its anchor, a dimension's feature, a location's first end. */
export function mainAnchor(ann: Annotation): Anchor | undefined {
  switch (ann.type) {
    case "linearDimension":
      return ann.a;
    case "radialDimension":
      return ann.of ?? ann.center;
    case "sizeDimension":
      return ann.of;
    case "angularDimension":
      return ann.vertex ?? ann.a;
    case "datumTarget":
      return ann.anchor;
    default:
      return ann.anchor;
  }
}

// ── GD&T vocabulary ──────────────────────────────────────────────────────────

/** The 14 geometric characteristics (ASME Y14.5 / ISO 1101) a feature-control frame can specify. */
export type GdtCharacteristic =
  // Form (no datum)
  | "straightness"
  | "flatness"
  | "circularity"
  | "cylindricity"
  // Profile
  | "profileLine"
  | "profileSurface"
  // Orientation
  | "angularity"
  | "perpendicularity"
  | "parallelism"
  // Location
  | "position"
  | "concentricity"
  | "symmetry"
  // Runout
  | "circularRunout"
  | "totalRunout";

/** Material-condition modifier applied to a tolerance value or a datum reference. */
export type MaterialModifier = "M" | "L" | "S"; // MMC / LMC / RFS

/**
 * A datum reference in a feature-control frame: a letter and its material modifier. A common datum is its letters
 * joined by a hyphen (`A-B`), or `common` when one of its datums carries a modifier of its own.
 */
export interface DatumReference {
  letter: string;
  modifier?: MaterialModifier;
  /**
   * AP242's other datum reference modifiers, by their names in the standard (`basic`, `free_state`, `translation`,
   * `orientation`, `distance_variable`, `degree_of_freedom_constraint_x` …).
   */
  modifiers?: string[];
  /** The datums of a common datum, each with its own modifiers. */
  common?: DatumReference[];
}

/**
 * How a value is written, as AP242 qualifies a measure: `format` its VALUE_FORMAT_TYPE_QUALIFIER (`NR2 1.3`: decimal
 * places as ISO 6093 counts them), `qualifier` its TYPE_QUALIFIER (`maximum`, `minimum`), keyed by the field the value
 * is (`value`, `tolerance`, `unequal`, `projected`, `perUnit` …).
 */
export type ValueFormats = Record<string, { format?: string; qualifier?: string }>;

/** Human name + the standard geometric symbol (unicode) for each characteristic. NOT emoji — these are the
 *  formal ASME/ISO glyphs used on drawings. Falls back to the name where a font lacks the glyph. */
export const GDT_CHARACTERISTICS: Record<GdtCharacteristic, { label: string; symbol: string }> = {
  straightness: { label: "Straightness", symbol: "⏤" },
  flatness: { label: "Flatness", symbol: "⏥" },
  circularity: { label: "Circularity", symbol: "○" },
  cylindricity: { label: "Cylindricity", symbol: "⌭" },
  profileLine: { label: "Profile of a line", symbol: "⌒" },
  profileSurface: { label: "Profile of a surface", symbol: "⌓" },
  angularity: { label: "Angularity", symbol: "∠" },
  perpendicularity: { label: "Perpendicularity", symbol: "⊥" },
  parallelism: { label: "Parallelism", symbol: "∥" },
  position: { label: "Position", symbol: "⌖" },
  concentricity: { label: "Concentricity", symbol: "◎" },
  symmetry: { label: "Symmetry", symbol: "⌯" },
  circularRunout: { label: "Circular runout", symbol: "↗" },
  totalRunout: { label: "Total runout", symbol: "⌰" },
};

/** Characteristics that reference datums (orientation/location/runout) vs. the datum-free form controls. */
export function characteristicNeedsDatum(c: GdtCharacteristic): boolean {
  return !["straightness", "flatness", "circularity", "cylindricity"].includes(c);
}

const FORM: ReadonlySet<GdtCharacteristic> = new Set(["straightness", "flatness", "circularity", "cylindricity"]);
/** A frame of these says nothing without a datum: its zone is set from one. */
const DATUM_REQUIRED: ReadonlySet<GdtCharacteristic> = new Set(["perpendicularity", "parallelism", "angularity", "concentricity", "symmetry", "circularRunout", "totalRunout"]);
/** A cylindrical zone (Ø) bounds an axis or a centre point: these characteristics may control one. */
const DIAMETER_ZONE: ReadonlySet<GdtCharacteristic> = new Set(["position", "straightness", "perpendicularity", "parallelism", "angularity", "concentricity"]);
/** The characteristics that take a material condition (MMC, LMC): those of a feature of size. */
const MODIFIABLE: ReadonlySet<GdtCharacteristic> = new Set(["position", "straightness", "flatness", "perpendicularity", "parallelism", "angularity"]);

/** What is wrong with a frame as a drawing must read it. */
export interface FrameProblem {
  rule: string;
  severity: "error" | "warning";
  message: string;
}

/**
 * The problems of a feature control frame against the datum features the document declares: a pragmatic subset of
 * ISO 1101 and ASME Y14.5 that both editions agree on (form takes no datum; orientation and runout need one; a Ø zone
 * only where an axis is controlled; MMC and LMC only on a feature of size; each datum it names is declared once).
 */
export function controlFrameProblems(f: FeatureControlFrame, datumLetters: ReadonlySet<string>): FrameProblem[] {
  const out: FrameProblem[] = [];
  const name = GDT_CHARACTERISTICS[f.characteristic]?.label ?? f.characteristic;
  if (!GDT_CHARACTERISTICS[f.characteristic]) return [{ rule: "unknown-characteristic", severity: "error", message: `${f.id}: ${JSON.stringify(f.characteristic)} is not a geometric characteristic` }];
  if (!(f.tolerance > 0)) out.push({ rule: "no-tolerance", severity: "error", message: `${f.id}: the ${name} tolerance is ${f.tolerance}; a zone has a size above 0` });
  const datums = f.datums ?? [];
  if (FORM.has(f.characteristic) && datums.length)
    out.push({ rule: "datum-not-allowed", severity: "error", message: `${f.id}: ${name} is a form tolerance and refers to no datum (it names ${datums.map((d) => d.letter).join(", ")})` });
  if (DATUM_REQUIRED.has(f.characteristic) && !datums.length)
    out.push({ rule: "datum-required", severity: "error", message: `${f.id}: ${name} needs a datum to say what it is measured from` });
  if (f.characteristic === "position" && !datums.length)
    out.push({ rule: "datum-required", severity: "warning", message: `${f.id}: a position tolerance with no datum locates the features only to each other` });
  const seen = new Set<string>();
  for (const d of datums) {
    if (seen.has(d.letter)) out.push({ rule: "repeated-datum", severity: "error", message: `${f.id}: datum ${d.letter} is named twice` });
    seen.add(d.letter);
    if (!datumLetters.has(d.letter)) out.push({ rule: "unknown-datum", severity: "error", message: `${f.id}: datum ${d.letter} is named, and no datum feature ${d.letter} is declared` });
  }
  if (f.diameterZone && !DIAMETER_ZONE.has(f.characteristic))
    out.push({ rule: "diameter-zone-not-allowed", severity: "error", message: `${f.id}: a Ø zone bounds an axis; ${name} controls a surface` });
  if ((f.modifier === "M" || f.modifier === "L") && !MODIFIABLE.has(f.characteristic))
    out.push({ rule: "modifier-not-allowed", severity: "error", message: `${f.id}: ${name} takes no material condition (${f.modifier === "M" ? "MMC" : "LMC"})` });
  return out;
}

// ── Annotation union ─────────────────────────────────────────────────────────

interface AnnotationBase {
  id: Id;
  /** Optional free-text label override; most types otherwise derive their display text from the geometry. */
  label?: string;
  /** Optional explicit placement (mm) for the text/frame; defaults derive from the anchors. */
  textAt?: Vec3;
  /** Toggle visibility without deleting (parity with decals/bindings). Default true. */
  visible?: boolean;
}

/** What a dimension states besides its value and tolerance, as AP242 semantic PMI holds it. */
interface DimensionStated {
  /** Its tolerance (`./tolerances.ts`): deviations, a class or basic. A stack-up or a fit check names it by its id. */
  tolerance?: DimensionTolerance;
  /** The tolerance is stated as its limits (`35.2 / 34.8`), not as deviations from the nominal. */
  limits?: boolean;
  /**
   * An ISO 286 class as the file wrote it (LIMITS_AND_FITS), where that is not what the class gives: its zone and
   * source (not `hole`/`shaft` and `ISO 286-1`), and its form and grade when they are not the class's letters and number.
   */
  fit?: { zone: string; source: string; form?: string; grade?: string };
  /** Its notes (AP242 `dimensional note`s besides `basic`): `auxiliary` (a reference dimension), `theoretical` … */
  notes?: string[];
  /** Its modifiers (AP242's set of `dimensional note`s): `statistical`, `continuous feature`, `controlled radius` … */
  modifiers?: string[];
  /** The file states no value for it: a dimension that only says which features are dimensioned. */
  noValue?: boolean;
  formats?: ValueFormats;
}

/** Distance between two anchors — true 3D, or projected onto a single axis (ordinate/aligned). */
export interface LinearDimension extends AnnotationBase, DimensionStated {
  type: "linearDimension";
  a: Anchor;
  b: Anchor;
  /** Project the distance onto one axis (`x`/`y`/`z`) for an ordinate measure; omit for true 3D distance. */
  axis?: "x" | "y" | "z";
  /** The distance it states (mm), when it is stated and not measured from the anchors. @unit mm */
  value?: number;
  /** From `a` to `b` (AP242 DIRECTED_DIMENSIONAL_LOCATION). */
  directed?: boolean;
  /** AP242's name of the distance when it is not `linear distance` (`curved distance`, `linear distance inner outer` …). */
  measure?: string;
}

/** Diameter (Ø) or radius (R) of a circular feature — center + a rim point, or an explicit value. */
export interface RadialDimension extends AnnotationBase, DimensionStated {
  type: "radialDimension";
  measure: "diameter" | "radius";
  /** A sphere's (SØ, SR). */
  spherical?: boolean;
  /** The feature it sizes (its faces): what a STEP file names. Absent: the cylinder at `center`. */
  of?: Anchor;
  /** This size is also datum feature `datum` (AP242 DIMENSIONAL_SIZE_WITH_DATUM_FEATURE). */
  datum?: string;
  center: Anchor;
  /** A point on the rim; the radius is |rim − center| (doubled for a diameter). */
  rim?: Anchor;
  /** Explicit radius (mm) used when no rim anchor is given. */
  value?: number;
}

/**
 * A size of a feature that is no diameter or radius: a thickness, a curve's length, a cone's angle, a torus's
 * diameters (AP242 DIMENSIONAL_SIZE and ANGULAR_SIZE).
 */
export interface SizeDimension extends AnnotationBase, DimensionStated {
  type: "sizeDimension";
  /** AP242's name of the size: `thickness`, `curve length`, `angular size`, `toroidal minor diameter` … */
  measure: string;
  of: Anchor;
  /** The size it states: mm, or rad for an angular size. */
  value: number;
  /** An angular size's angle: `equal`, `large` or `small`. */
  angleSelection?: "equal" | "large" | "small";
  /** This size is also datum feature `datum`. */
  datum?: string;
}

/**
 * Angle at a vertex subtended by two other anchors (rays vertex→a and vertex→b), or the angle between two features
 * that a STEP file states (AP242 ANGULAR_LOCATION: `a` and `b` the features, `value` the angle).
 */
export interface AngularDimension extends AnnotationBase, DimensionStated {
  type: "angularDimension";
  vertex?: Anchor;
  a: Anchor;
  b: Anchor;
  /** The angle it states. @unit rad */
  value?: number;
  angleSelection?: "equal" | "large" | "small";
}

/** A free note with an optional leader line from an anchor to the text box. */
export interface Note extends AnnotationBase {
  type: "note";
  text: string;
  anchor: Anchor;
  /** Where the text box sits; the leader runs anchor → here. Omit for no leader (label at the anchor). */
  leaderTo?: Vec3;
  /**
   * The name of the property a STEP file holds the note as (`semantic text`; empty for a plain note). A note with a
   * `property` is semantic PMI and goes into a STEP file; one without is a drawing's.
   */
  property?: string;
  /** The names of its lines, when the file names them (a line's item in a STEP file); the text's lines in order. */
  lineNames?: string[];
  /** Its text is one item with its line breaks in it, not one item per line. */
  oneItem?: boolean;
}

/** A datum-feature label (the boxed letter A/B/C… with a leader/triangle to the referenced feature). */
export interface DatumFeature extends AnnotationBase {
  type: "datumFeature";
  /** The datum letter (A, B, C, …). */
  letter: string;
  anchor: Anchor;
  /** What the datum itself names, when a file puts the faces on the DATUM too (some writers do). */
  datumOn?: Anchor;
}

/**
 * A datum target (A1, B2 …): a point, line or area of a feature that establishes datum `letter`. On a face of the
 * model (`anchor`), or placed (`placed`): a shape at a placement, with its size (AP242 PLACED_DATUM_TARGET_FEATURE).
 */
export interface DatumTarget extends AnnotationBase {
  type: "datumTarget";
  letter: string;
  /** Its number: `1` of A1. */
  target: string;
  /** The faces it is on. */
  anchor?: Anchor;
  placed?: {
    /** AP242's target shape: `point`, `line`, `rectangle`, `circle`, `circular curve`. */
    shape: string;
    origin: Vec3;
    /** Its placement's z and x directions. */
    axis: Vec3;
    refDirection: Vec3;
    /** Its sizes by their AP242 names: `target length`, `target width`, `target diameter`. @unit mm */
    sizes?: Record<string, number>;
  };
  /** The feature it is on (AP242 FEATURE_FOR_DATUM_TARGET_RELATIONSHIP). */
  on?: Anchor;
  /** What the datum itself names, when a file puts geometry on the DATUM too. */
  datumOn?: Anchor;
}

/** A GD&T feature-control frame: characteristic ▸ tolerance (+ Ø zone / modifier) ▸ datum references. */
export interface FeatureControlFrame extends AnnotationBase {
  type: "featureControlFrame";
  characteristic: GdtCharacteristic;
  /** Tolerance-zone value (mm). */
  tolerance: number;
  /** Diameter (Ø) tolerance zone — typical for `position`. */
  diameterZone?: boolean;
  /** Material-condition modifier on the tolerance. */
  modifier?: MaterialModifier;
  /** Ordered datum references (primary, secondary, tertiary). */
  datums?: DatumReference[];
  anchor: Anchor;
  /**
   * AP242's other tolerance modifiers, by their names in the standard: `free_state`, `tangent_plane`,
   * `statistical_tolerance`, `common_zone`, `each_radial_element`, `line_element`, `any_cross_section`,
   * `not_convex`, `reciprocity_requirement`, `separate_requirement`, `major_diameter`, `minor_diameter`,
   * `pitch_diameter`.
   */
  modifiers?: string[];
  /** The zone's form when it is not a Ø zone (AP242 TOLERANCE_ZONE_FORM: `spherical`, `within a circle` …). */
  zone?: string;
  /** An unequally disposed zone (UZ): its displacement. @unit mm */
  unequal?: number;
  /** A runout zone definition (RUNOUT_ZONE_DEFINITION): its orientation's angle, when the file gives one. @unit rad */
  runoutZone?: { angle?: number };
  /** A projected zone (Ⓟ): its length, and the face it projects from. */
  projected?: { length: number; from?: Anchor };
  /** A tolerance per unit length or area: its size, the area's shape and its second size. */
  perUnit?: { size: number; area?: "square" | "rectangular" | "circular"; second?: number };
  /** Its maximum when a modifier lets it grow (AP242 GEOMETRIC_TOLERANCE_WITH_MAXIMUM_TOLERANCE). @unit mm */
  maximum?: number;
  /** This frame is the lower segment of frame `to`: `composite` (a composite frame) or another relation by name. */
  segmentOf?: { to: Id; relation: string };
  /** The placement (or the geometry) its datum system names: the datum reference frame's axes. */
  datumFrame?: Anchor;
  formats?: ValueFormats;
}

/** A surface-finish (roughness) symbol on a face. */
export interface SurfaceFinish extends AnnotationBase {
  type: "surfaceFinish";
  /** Arithmetic mean roughness Ra (µm). */
  roughness?: number;
  /** Machining requirement: `any` (basic ✓), material-removal `required`, or `prohibited`. */
  requirement?: "any" | "required" | "prohibited";
  /** Optional process / lay note (e.g. "milled", "⊥"). */
  process?: string;
  anchor: Anchor;
}

export type Annotation =
  | LinearDimension
  | RadialDimension
  | SizeDimension
  | AngularDimension
  | Note
  | DatumFeature
  | DatumTarget
  | FeatureControlFrame
  | SurfaceFinish;

export type AnnotationType = Annotation["type"];

export const ANNOTATION_TYPES: AnnotationType[] = [
  "linearDimension",
  "radialDimension",
  "sizeDimension",
  "angularDimension",
  "note",
  "datumFeature",
  "datumTarget",
  "featureControlFrame",
  "surfaceFinish",
];

/** Short human name for an annotation kind (panel headings / feature tree). */
export function annotationKindLabel(t: AnnotationType): string {
  switch (t) {
    case "linearDimension":
      return "Linear dimension";
    case "radialDimension":
      return "Radial dimension";
    case "sizeDimension":
      return "Size dimension";
    case "angularDimension":
      return "Angular dimension";
    case "note":
      return "Note";
    case "datumFeature":
      return "Datum feature";
    case "datumTarget":
      return "Datum target";
    case "featureControlFrame":
      return "Control frame";
    case "surfaceFinish":
      return "Surface finish";
  }
}

// ── Pure vector math (kernel-free) ───────────────────────────────────────────

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function len(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
export function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}

// ── Measurement (derive the value from the anchored geometry) ────────────────

/**
 * The numeric value an annotation reports, measured from its (stored) anchor points — a LENGTH (mm) for
 * linear/radial dimensions and an ANGLE (radians) for angular dimensions. `null` for the non-dimensional
 * kinds (notes, datums, control frames, surface finishes). Kernel-free — the viewport may re-measure against
 * the live rebuild, but this always yields a value from the captured signatures.
 */
export function measureAnnotation(ann: Annotation): number | null {
  switch (ann.type) {
    case "linearDimension": {
      if (ann.value != null) return ann.value;
      const pa = anchorPoint(ann.a);
      const pb = anchorPoint(ann.b);
      if (ann.axis) {
        const i = ann.axis === "x" ? 0 : ann.axis === "y" ? 1 : 2;
        return Math.abs(pb[i] - pa[i]);
      }
      return len(sub(pb, pa));
    }
    case "sizeDimension":
      return ann.value;
    case "radialDimension": {
      let r = ann.value;
      if (r == null && ann.rim) r = len(sub(anchorPoint(ann.rim), anchorPoint(ann.center)));
      if (r == null) return null;
      return ann.measure === "diameter" ? r * 2 : r;
    }
    case "angularDimension": {
      if (ann.value != null) return ann.value;
      if (!ann.vertex) return null;
      const v = anchorPoint(ann.vertex);
      const da = sub(anchorPoint(ann.a), v);
      const db = sub(anchorPoint(ann.b), v);
      const la = len(da);
      const lb = len(db);
      if (la < 1e-9 || lb < 1e-9) return null;
      const c = Math.max(-1, Math.min(1, dot(da, db) / (la * lb)));
      return Math.acos(c);
    }
    default:
      return null;
  }
}

/** The primary anchor point of any annotation — used to position its text/frame when `textAt` is unset. */
export function annotationAnchorPoint(ann: Annotation): Vec3 {
  switch (ann.type) {
    case "linearDimension":
      return midpoint(anchorPoint(ann.a), anchorPoint(ann.b));
    case "radialDimension":
      return anchorPoint(ann.center);
    case "sizeDimension":
      return anchorPoint(ann.of);
    case "angularDimension":
      return ann.vertex ? anchorPoint(ann.vertex) : midpoint(anchorPoint(ann.a), anchorPoint(ann.b));
    case "datumTarget":
      return ann.placed ? ann.placed.origin : ann.anchor ? anchorPoint(ann.anchor) : [0, 0, 0];
    case "note":
      return anchorPoint(ann.anchor);
    case "datumFeature":
      return anchorPoint(ann.anchor);
    case "featureControlFrame":
      return anchorPoint(ann.anchor);
    case "surfaceFinish":
      return anchorPoint(ann.anchor);
  }
}

// ── Display text ─────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return Number(n.toFixed(3)).toString();
}

/** The single-line datum-reference-frame string, e.g. `A B(M) C`. */
export function datumRefString(datums?: DatumReference[]): string {
  if (!datums || datums.length === 0) return "";
  return datums.map((d) => (d.modifier ? `${d.letter}(${d.modifier})` : d.letter)).join(" ");
}

/** The label a control frame reads on the drawing: `⌖ Ø0.1 Ⓜ | A | B | C`. */
export function controlFrameText(ann: FeatureControlFrame): string {
  const sym = GDT_CHARACTERISTICS[ann.characteristic].symbol;
  const tol = `${ann.diameterZone ? "Ø" : ""}${fmt(ann.tolerance)}${ann.modifier ? `(${ann.modifier})` : ""}`;
  const cells = [
    sym,
    tol,
    ...(ann.datums ?? []).map((d) => (d.modifier ? `${d.letter}(${d.modifier})` : d.letter)),
  ];
  return cells.join(" | ");
}

/** The primary display string for any annotation (dimension value, note text, datum letter, Ra, …). */
export function annotationText(ann: Annotation): string {
  if (ann.label) return ann.label;
  switch (ann.type) {
    case "linearDimension": {
      const v = measureAnnotation(ann);
      return v == null ? "—" : `${fmt(v)}${toleranceSuffix(v, ann.tolerance)}`;
    }
    case "radialDimension": {
      const v = measureAnnotation(ann);
      const prefix = `${ann.spherical ? "S" : ""}${ann.measure === "diameter" ? "Ø" : "R"}`;
      return v == null ? `${prefix}—` : `${prefix}${fmt(v)}${toleranceSuffix(v, ann.tolerance)}`;
    }
    case "sizeDimension":
      return ann.measure === "angular size" ? `${fmt((ann.value * 180) / Math.PI)}°` : `${fmt(ann.value)}${toleranceSuffix(ann.value, ann.tolerance)}`;
    case "angularDimension": {
      const v = measureAnnotation(ann);
      return v == null ? "—" : `${fmt((v * 180) / Math.PI)}°`;
    }
    case "note":
      return ann.text;
    case "datumFeature":
      return ann.letter;
    case "datumTarget":
      return `${ann.letter}${ann.target}`;
    case "featureControlFrame":
      return controlFrameText(ann);
    case "surfaceFinish": {
      const ra = ann.roughness != null ? `Ra ${fmt(ann.roughness)}` : "";
      return [ra, ann.process].filter(Boolean).join(" ") || "√";
    }
  }
}

// ── Document helpers (pure, immutable) ───────────────────────────────────────
//
// Typed narrowly on the annotations field so they stay decoupled from the full ThreeDDocument (which imports
// this module — avoids a value-level cycle). The store passes the real ThreeDDocument.

type WithAnnotations = { annotations?: Annotation[] };

/** Append an annotation. */
export function addAnnotation<T extends WithAnnotations>(doc: T, ann: Annotation): T {
  return { ...doc, annotations: [...(doc.annotations ?? []), ann] };
}

/** Patch an annotation in place by id (type is preserved). */
export function updateAnnotation<T extends WithAnnotations>(
  doc: T,
  id: Id,
  patch: Partial<Annotation>,
): T {
  const annotations = (doc.annotations ?? []).map((a) =>
    a.id === id ? ({ ...a, ...patch, id } as Annotation) : a,
  );
  return { ...doc, annotations };
}

/** Remove an annotation by id. */
export function removeAnnotation<T extends WithAnnotations>(doc: T, id: Id): T {
  return { ...doc, annotations: (doc.annotations ?? []).filter((a) => a.id !== id) };
}
