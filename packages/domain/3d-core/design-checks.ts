/**
 * THE DESIGN CHECKS OF A 3D DOCUMENT (docs/formats.md § design checks; docs/engineering.md § design checks).
 *
 * A document declares the checks it must pass (`<check kind … />`), the findings it accepts on purpose (`<accept>`)
 * and the findings a process permits (`<permitted>`); `./check-elements.ts` says what each holds. This module turns a
 * rebuild's geometry facts into findings and a report:
 *
 *   planChecks(doc)                    which checks run, and what geometry they need
 *   geometryRequests(plan, bodies)     the same needs, resolved to the rebuild's bodies (the kernel asks this)
 *   runDesignChecks(doc, geometry)     the findings, each with a world and a body-local location and a part number,
 *                                      the accepts and permits applied, and a status for each check
 *
 * The kernel's half (`app-3d-design` `model/check-geometry.ts`) measures what is asked: the interference report, the
 * round holes and shafts, the edges and faces of the bodies an edge check reads, the mirror difference of a symmetric
 * body, and probes of each fastener stack. Everything that decides is here, and it is pure: no kernel, no DOM.
 *
 * ── A CHECK THAT DID NOT RUN SAYS SO ─────────────────────────────────────────────────────────────────────────────
 * A check of a kind nobody registered, or one whose geometry could not be measured, is `skipped` with its reason,
 * never `passed`; `problems` counts it. Each check states what it does not catch (`limits`).
 *
 * ── A PLACED FILE'S OWN CHECKS ───────────────────────────────────────────────────────────────────────────────────
 * An assembly runs each placed file's own checks too, as `<placement>/<id>` (`./linked-parts.ts` brings them), in the
 * assembly's frame and on that file's bodies only ({@link checkPlacement}): a sub-assembly that fails alone fails where it
 * is placed. A kind that measures nothing (the tolerance and logistics kinds) reads only what its file states, so it
 * says there what it says alone: its file's own run gives it.
 *
 * ── ANOTHER KIND OF CHECK ────────────────────────────────────────────────────────────────────────────────────────
 * `registerDesignCheck(kind, { needs, run, limits })` adds a kind. `run` is a plain function of a {@link CheckContext}
 * that returns findings; `needs` says which facts it reads. The contract is in docs/formats.md § design checks. The
 * manufacturability kinds `printability` and `mill` are registered here over `@commandagi/world/dfm.js`: they read the
 * bodies' tessellation and a device definition's process limits, which the caller reads (`checkDeviceRefs`).
 */
import type { AcceptedFinding, CheckRegion, DesignCheck, PermittedFinding } from "./check-elements";
import type { InterferenceReport } from "./interference";
import type { Vec3 } from "./kernel/geom";
import { SOLID_FEATURE_TYPES, type RodEnd, type ThreeDDocument } from "./types";
import { linkedDocument, placedFile, rebasedEngineering, type PlacedDocuments } from "./linked-parts";
import { refSearchPath } from "@commandagi/world/catalogs.js";
import { fastenerSpecs, type FastenerSpec } from "./fasteners";
import { bodyName, bodyPartNumber, declaredBodyId, selectorPattern as globRe } from "./body-names";
import { placementApply, placementCompose } from "./placement";
import { resolveBodyMeta } from "./conductor";
import { bodyMetaOf, fastenerPieceData, findMaterial, unusedLibraryLines, type EngineeringMaterial, type PartEngineering } from "./engineering";
import { millChecks, printChecks, processLimits, type DfmReport, type DfmWhere } from "@commandagi/world/dfm.js";
import { DFM_KIND, LOGISTICS_KINDS, logisticsFindings, rollUp, stockLines, type LogisticsLine, type RollUp, type RodLine } from "@commandagi/world/logistics.js";
import { anchorPoint, annotationAnchorPoint, controlFrameProblems, controlFrameText, measureAnnotation, type Annotation, type DatumFeature, type FeatureControlFrame } from "./annotations";
import { jointValueText, movedBack, resolveSweep, type Rigid, type SweepMeasure, type SweepRequest, type SweptPair } from "./joint-sweep";
import { fitOf, parseChainTerm, resolveToleranced, stackup, toleranceLimits, type DimensionTolerance, type StackInput, type Toleranced, type ToleranceLimits } from "./tolerances";

// ── the facts the kernel measures ─────────────────────────────────────────────────────────────────────────────

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

/** A body's own frame: a point in it is `origin + x·lx + y·ly + z·lz` in model coordinates. */
export interface Frame {
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  z: Vec3;
}

/** One body of the rebuild, as the checks name it. */
export interface CheckBody {
  /** The rebuild's id (the feature that made it, a placed part's id, a stack piece's id): the key of every measured fact. */
  id: string;
  /**
   * The id the document gives it: the `<body id>` that names it, else its placement's or stack piece's id, else the id
   * of the feature that started it (`<box id="b1">`). A selector names a body by it, and a finding reports it.
   */
  declared: string;
  /** What a person calls it (`./body-names.ts`). */
  name: string;
  /**
   * A placed file's body: the ids its own file gives it, under the placement (`dock/base`, `frame/deck`: the features
   * of its lineage there). A selector names it by these too.
   */
  placedIds?: string[];
  /** Its part number: `engineering.partNumber`, else its designation, else its library part id. */
  partNumber?: string;
  /** How it is made (`engineering.process`). */
  process?: string;
  /** Its engineering data, as the logistics checks read it (`<body engineering>`; a fastener piece's under its id). */
  engineering?: PartEngineering;
  /** The fastener stack it is a piece of, and which piece. */
  stack?: string;
  role?: "screw" | "washer" | "nut";
  /** @unit mm³ */
  volume: number;
  /** @unit mm² */
  area: number;
  /** In model coordinates. */
  bounds: Bounds;
  frame: Frame;
}

/** A round face (or the faces of one round surface): a hole when concave, a shaft or pin when convex. */
export interface CylinderFace {
  body: string;
  faces: number[];
  /** A point on the axis where the face starts; the face runs `length` along `dir` from it. */
  point: Vec3;
  dir: Vec3;
  radius: number;
  length: number;
  /** How far round it goes. @unit rad */
  coverage: number;
  concave: boolean;
}

/** An edge between two faces of a body. */
export interface CheckEdge {
  body: string;
  index: number;
  midpoint: Vec3;
  /** A straight edge's direction. */
  direction?: Vec3;
  length: number;
  /** The angle between the two faces' outward normals at the midpoint: 0 for tangent faces. @unit deg */
  angle: number;
  /** Whether material lies inside the corner (true: an outside corner); null when the faces are tangent. */
  convex: boolean | null;
  faces: [number, number];
}

/** A face of a body. */
export interface CheckFace {
  body: string;
  index: number;
  type: string;
  center: Vec3;
  normal: Vec3;
  area: number;
  perimeter: number;
}

/** A body against its mirror image about a plane. */
export interface SymmetryMeasure {
  check: string;
  body: string;
  origin: Vec3;
  normal: Vec3;
  /** The volume in the body or its image but not both. @unit mm³ */
  difference: number;
  /** @unit mm² */
  area: number;
  /** The centre of the part of the body its image does not hold, when there is one. */
  at: Vec3 | null;
}

/** A solid one probe shares volume with. */
export interface ProbeHit {
  body: string;
  /** @unit mm³ */
  volume: number;
  at: Vec3;
}

/** What the kernel found along one fastener stack. */
export interface StackProbe {
  stack: string;
  /** A thin core of the shank (0.38 d, inside the thread's minor diameter) against every other body. */
  shank: ProbeHit[];
  /** The head shrunk by 0.05 mm against every other body. */
  head: ProbeHit[];
  /**
   * The distance from what bears (the washer, else the head) to the first clamped part, and why the rebuild found no
   * seat for the stack when it found none.
   */
  seat: { body: string; distance: number; piece?: "washer" | "head"; why?: string } | null;
  /** The volume the screw shares with its receiver outside the thread's envelope (Ø d + 0.1 about the axis). */
  receiverOutside: number | null;
}

/**
 * A body's tessellation as the kernel sends it (`./mesh-transfer.ts`), in model coordinates: `faceGroups` holds the
 * span of each B-rep face in `indices`, so a finding names the faces the editor paints.
 */
export interface CheckMesh {
  body: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  faceGroups?: ArrayLike<number>;
}

/** Everything the kernel measured for one run of the checks. Each list holds only what was asked. */
export interface CheckGeometry {
  bodies: CheckBody[];
  interference: InterferenceReport | null;
  /** Concave round faces. */
  holes: CylinderFace[];
  /** Convex round faces. */
  shafts: CylinderFace[];
  edges: CheckEdge[];
  faces: CheckFace[];
  symmetry: SymmetryMeasure[];
  stacks: StackProbe[];
  /** The tessellation of the bodies a manufacturability check reads; absent where the kernel sends none. */
  meshes?: CheckMesh[];
  /** Each swept check's pairs over its joints' ranges (`./joint-sweep.ts`). */
  sweeps?: SweepMeasure[];
  /** How long each fact took to measure, ms (`bodies`: every body's volume, area and box). */
  ms?: Partial<Record<keyof GeometryNeeds | "bodies", number>>;
  /**
   * Why there is no build ({@link checksWithoutBuild}): the kernel failed, so no body was measured, and the logistics
   * checks read the parts from what the code states of them ({@link placedLines}), as a placed file's are read.
   */
  unbuilt?: string;
}

/**
 * The device definitions a document's checks name (`options.device`), read by the caller: each ref as written, to the
 * definition's `process` block, or to why it could not be read. The kernel has no files, so the caller reads them, as
 * it reads the files an assembly places.
 */
export type CheckDevices = Record<string, { process: Record<string, unknown> | null } | { error: string }>;

// ── the findings ───────────────────────────────────────────────────────────────────────────────────────────────

/** A finding an `<accept>` or a `<permitted>` covers is `suppressed`, whatever it was (`coveredSeverity`). */
export type Severity = "error" | "warning" | "info" | "suppressed";

/** A body a finding is about, as a person finds it. */
export interface FindingBody {
  /** The id the document gives the body (`CheckBody.declared`, when no other body shares it). */
  id: string;
  /** The rebuild's id of the body (`split:2`), where it is not `id`: the editor finds the body's faces by it. */
  rebuildId?: string;
  name: string;
  partNumber?: string;
}

export interface Finding {
  /** The check's id. */
  check: string;
  kind: string;
  /** What exactly was found (`clash`, `empty-hole`, `undersized-hole`, `unbroken-edge` …). */
  rule: string;
  severity: Severity;
  message: string;
  body?: FindingBody;
  /** The other body of a pair. */
  other?: FindingBody;
  /** Where, in model coordinates. @unit mm */
  world?: Vec3;
  /** Where, in the body's own frame. @unit mm */
  local?: Vec3;
  data?: Record<string, unknown>;
  /** The `<accept>` that accepted it. */
  suppressedBy?: string;
  /** The `<permitted>` that permits it. */
  permittedBy?: string;
  /** A covered finding's severity before it was covered. */
  coveredSeverity?: Exclude<Severity, "suppressed">;
}

export interface CheckOutcome {
  id: string;
  kind: string;
  status: "passed" | "warned" | "failed" | "skipped";
  /** Why it was skipped. */
  reason?: string;
  /** Its findings that stand (not accepted, not permitted). */
  findings: number;
  /** What it does not catch. */
  limits: string[];
  /** What it left out on purpose, by the model's own records (a screw in its own tapped hole). */
  notes?: string[];
  /** What it computed, passed or not: a fit's clearances, a stack-up's ends and its contributors. */
  data?: Record<string, unknown>;
  /**
   * How long it took, ms: its own judging and the measuring of each fact it reads (a fact two checks read is counted
   * in both). The build they share is the report's `buildMs`.
   */
  ms?: number;
}

export interface CheckReport {
  /** Whether the document declares its checks (false: the default set ran). */
  declared: boolean;
  checks: CheckOutcome[];
  findings: Finding[];
  /** Standing findings by severity. */
  errors: number;
  warnings: number;
  /** Findings an accept or a permit covers. */
  suppressed: number;
  /** An unused accept with no region also says what it accepts (`check`, `rule`, `body`), for a completed roll-up. */
  accepts: { id: string; status: "used" | "unused" | "refused"; reason?: string; check?: string; rule?: string; body?: string }[];
  /**
   * The interference findings as they would stand with no accept applied, when the run asked for them (`raw`): what
   * the accepts hide, each still naming the `<accept>` (`suppressedBy`) and its own severity. A review reads these;
   * they do not count as errors and do not change the verdict.
   */
  raw?: Finding[];
  /** Standing errors plus skipped checks: what makes `commandagi check` exit 1. */
  problems: number;
  /** How long the build the checks share took, ms: the rebuild and every body's volume, area and box. */
  buildMs?: number;
  /**
   * The roll-up (cost at the cost check's quantities, the critical path), when the document declares a logistics
   * check; `cost` names that check and its options, so a caller that prices the designs the items name judges again.
   */
  logistics?: RollUp & { cost?: { check: string; options: Record<string, unknown> } };
}

// ── what a check needs ─────────────────────────────────────────────────────────────────────────────────────────

/** The facts a check reads. */
export interface GeometryNeeds {
  /** The interference report, and the clearance it looks for (null: shared volume only). */
  interference?: { clearance: number | null };
  /** Round faces (holes and shafts) of every body. */
  cylinders?: boolean;
  /** Edges and faces of the bodies the check selects. */
  detail?: boolean;
  /** Symmetry about a plane of each body the check selects. */
  symmetry?: boolean;
  /** Probes of the fastener stacks. */
  stacks?: boolean;
  /** The tessellation of the bodies the check selects. */
  meshes?: boolean;
  /** Swept joint interference or clearance. */
  sweeps?: boolean;
}

/** What a check gets when it runs. */
export interface CheckContext {
  doc: ThreeDDocument;
  check: DesignCheck;
  geometry: CheckGeometry;
  /** The bodies the check selects (`bodies`), without fastener pieces unless it names them. */
  bodies: CheckBody[];
  /** The fastener stacks the document places, read. */
  specs: FastenerSpec[];
  /** The device definitions the checks name, as the caller read them. */
  devices: CheckDevices;
  /** The 3D documents the document places, opened (their own logistics price a placed part). */
  placed: PlacedDocuments;
  /**
   * The rows of the materials tables along the document's folder, nearest first (the shipped table is read after
   * them). Absent: the caller read no folder, so no material is called unknown.
   */
  materials?: readonly EngineeringMaterial[];
  /** A finding about `body` at `world`: its local location, part number and the other body filled in. */
  finding(f: RawFinding): RawFinding;
  /** Keep what the check computed in its outcome (`CheckOutcome.data`), so a passing check shows its numbers. */
  result(data: Record<string, unknown>): void;
}

/** A finding as a check returns it: the report adds the check's id and kind. */
export type RawFinding = Omit<Finding, "check" | "kind" | "local" | "body" | "other"> & {
  body?: string | FindingBody;
  other?: string | FindingBody;
  local?: Vec3;
};

export interface CheckKind {
  /** The facts this kind reads, for one declared check. */
  needs(check: DesignCheck): GeometryNeeds;
  run(ctx: CheckContext): RawFinding[];
  limits: string[];
}

const KINDS = new Map<string, CheckKind>();

/** Add a kind of check (a manufacturability check). A kind registered twice is refused. */
export function registerDesignCheck(kind: string, def: CheckKind): void {
  if (!/^[A-Za-z][\w.-]*$/.test(kind)) throw new Error(`a check kind is a word, not ${JSON.stringify(kind)}`);
  if (KINDS.has(kind)) throw new Error(`the check kind ${kind} is registered already`);
  KINDS.set(kind, def);
}

/** The kinds a check may name here. */
export function designCheckKinds(): string[] {
  return [...KINDS.keys()];
}

// ── vectors ─────────────────────────────────────────────────────────────────────────────────────────────────────

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const scale = (a: readonly number[], s: number): Vec3 => [a[0]! * s, a[1]! * s, a[2]! * s];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const len = (a: readonly number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
const unit = (a: readonly number[]): Vec3 => scale(a, 1 / (len(a) || 1));
const mid = (b: Bounds): Vec3 => scale(add(b.min, b.max), 0.5);
const round = (v: Vec3, k = 1e4): Vec3 => [Math.round(v[0] * k) / k, Math.round(v[1] * k) / k, Math.round(v[2] * k) / k];
const mm = (n: number, digits = 2) => `${Number(n.toFixed(digits))}`;

export const IDENTITY_FRAME: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** A point of model space in a frame. */
export function toLocal(frame: Frame, p: Vec3): Vec3 {
  const d = sub(p, frame.origin);
  return [dot(d, frame.x), dot(d, frame.y), dot(d, frame.z)];
}
/** A point of a frame in model space. */
export function toWorld(frame: Frame, p: readonly number[]): Vec3 {
  return add(frame.origin, add(add(scale(frame.x, p[0]!), scale(frame.y, p[1]!)), scale(frame.z, p[2]!)));
}
const dirToLocal = (frame: Frame, d: Vec3): Vec3 => [dot(d, frame.x), dot(d, frame.y), dot(d, frame.z)];

/** A quaternion [x, y, z, w] as the frame's axes. */
function quaternionFrame(origin: Vec3, q: readonly number[]): Frame {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  const [x, y, z, w] = [q[0]! / n, q[1]! / n, q[2]! / n, q[3]! / n];
  return {
    origin,
    x: [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    y: [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    z: [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  };
}

/** A frame whose z is `axis` (a fastener's). */
function axisFrame(origin: Vec3, axis: Vec3): Frame {
  const z = unit(axis);
  const helper: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = unit(sub(helper, scale(z, dot(helper, z))));
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return { origin, x, y, z };
}

/** A box of model space as a box of a frame (the box around its corners). */
export function boundsIn(frame: Frame, b: Bounds): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const cx of [b.min[0], b.max[0]])
    for (const cy of [b.min[1], b.max[1]])
      for (const cz of [b.min[2], b.max[2]]) {
        const p = toLocal(frame, [cx, cy, cz]);
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, p[k]!);
          max[k] = Math.max(max[k]!, p[k]!);
        }
      }
  return { min, max };
}
const volumeOf = (b: { min: readonly number[]; max: readonly number[] }) => Math.max(0, b.max[0]! - b.min[0]!) * Math.max(0, b.max[1]! - b.min[1]!) * Math.max(0, b.max[2]! - b.min[2]!);
const inside = (r: CheckRegion, p: Vec3, tol = 1e-6) => [0, 1, 2].every((k) => p[k]! >= Math.min(r.min[k]!, r.max[k]!) - tol && p[k]! <= Math.max(r.min[k]!, r.max[k]!) + tol);

// ── the bodies ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What the kernel knows of a body before the checks name it. */
export interface RawBody {
  id: string;
  featureIds: readonly string[];
  volume: number;
  area: number;
  bounds: Bounds;
}


const rigid = (p: { scale?: number; scaleXYZ?: readonly number[] }) => (p.scale ?? 1) === 1 && (!p.scaleXYZ || p.scaleXYZ.every((v) => v === 1));
/** The rebuild's bodies as the checks name them: name, part number, process, frame, and fastener role. */
export function checkBodies(doc: ThreeDDocument, raw: readonly RawBody[]): CheckBody[] {
  const { specs } = fastenerSpecs(doc.fasteners);
  const pieces = new Map(specs.flatMap((s) => s.pieces.map((p) => [p.id, { spec: s, piece: p }] as const)));
  return raw.map((b) => {
    const piece = pieces.get(b.id);
    if (piece) {
      // One part number per size and grade: the piece's own, its stack's, its library's, else its designation with its
      // length ("ISO 4762 M5×20"), never the library part (an M5×16 and an M5×20 are two lines of a bill).
      const { partNumber, engineering } = fastenerPieceData(doc, piece.spec.stack, piece.piece);
      return {
        id: b.id, declared: b.id, name: bodyName(doc, b), partNumber, process: "purchased", stack: piece.spec.stack.id, role: piece.piece.role,
        engineering,
        volume: b.volume, area: b.area, bounds: b.bounds, frame: axisFrame(piece.spec.stack.at, piece.spec.axis),
      };
    }
    // A body's own data is under its id or under a feature of its lineage (`<body id="extrude1">`).
    const engineering = resolveBodyMeta(doc, b.id, b.featureIds as string[])?.engineering ?? bodyMetaOf(doc, { id: b.id, featureIds: [...b.featureIds] })?.engineering;
    // A placed file's body is its placement's (`p`), or one of several bodies the placed file makes (`p/deck`).
    const placement = [b.id, ...b.featureIds].map((id) => doc.features[id]).find((f) => f?.type === "externalPart");
    const placedIds = b.featureIds.filter((id) => id.includes("/") && !doc.features[id]);
    const partNumber = bodyPartNumber(doc, b);
    // A body the placement moves (`moves`) has its own frame moved too: a region its file gives stays on it.
    const local = placement ? placedIds.filter((id) => id.startsWith(`${placement.id}/`)).map((id) => id.slice(placement.id.length + 1)) : [];
    const shift = placement?.type === "externalPart" ? placement.moves?.find((m) => local.some((x) => globRe(m.body).test(x)) || (!!partNumber && globRe(m.body).test(partNumber)))?.placement : undefined;
    const pose = placement?.type === "externalPart" && placement.placement ? (shift && rigid(placement.placement) ? placementCompose(placement.placement, shift) : placement.placement) : undefined;
    const frame = pose ? quaternionFrame([...pose.position] as Vec3, pose.quaternion) : IDENTITY_FRAME;
    return {
      id: b.id, declared: declaredBodyId(doc, b), name: bodyName(doc, b), ...(placedIds.length ? { placedIds } : {}), ...(partNumber ? { partNumber } : {}), ...(engineering?.process ? { process: engineering.process } : {}),
      ...(engineering ? { engineering } : {}),
      volume: b.volume, area: b.area, bounds: b.bounds, frame,
    };
  });
}

/**
 * The rebuild's ids of the bodies the selectors name, as a check names them ({@link selects}): an export, a drawing
 * or a tessellation of one body of an assembly names it by its id in the code or its name.
 */
export function selectedBodyIds(doc: ThreeDDocument, bodies: readonly { id: string; featureIds: readonly string[] }[], selectors: readonly string[]): Set<string> {
  const none: Bounds = { min: [0, 0, 0], max: [0, 0, 0] } as Bounds;
  const named = checkBodies(doc, bodies.map((b) => ({ id: b.id, featureIds: b.featureIds, volume: 0, area: 0, bounds: none })));
  return new Set(named.filter((b) => selectors.some((s) => selects(s, b))).map((b) => b.id));
}

/**
 * Whether a selector names a body: by an id the document gives it, the rebuild's id, its name or its part number (`*`
 * matches any text). A placement's id or name names each body placed under it (`dock`: `dock/base`, `dock/latch/arm`),
 * and `<placement>/<selector>` the bodies under it that the selector names in the placed file (`dock/MF-SH-VEE-20`):
 * what a placed file says of its own bodies keeps its meaning in the assembly that places it.
 */
export function selects(selector: string, body: Pick<CheckBody, "id" | "name" | "partNumber"> & { declared?: string; placedIds?: readonly string[] }): boolean {
  const sel = selector.trim();
  const re = globRe(sel);
  const ids = [body.id, ...(body.declared ? [body.declared] : []), ...(body.placedIds ?? [])];
  if (ids.some((id) => re.test(id)) || re.test(body.name) || (!!body.partNumber && re.test(body.partNumber))) return true;
  const members = globRe(`${sel}/*`);
  if (ids.some((id) => members.test(id)) || members.test(body.name)) return true;
  for (let cut = sel.indexOf("/"); cut > 0; cut = sel.indexOf("/", cut + 1)) {
    const prefix = `${sel.slice(0, cut)}/`, rest = globRe(sel.slice(cut + 1));
    const local = ids.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
    if (!local.length) continue;
    const depth = prefix.split("/").length - 1;
    if (local.some((id) => rest.test(id)) || (!!body.partNumber && rest.test(body.partNumber)) || rest.test(body.name.split("/").slice(depth).join("/"))) return true;
  }
  return false;
}
/** A body a fastener piece is not: what a person made or placed. */
const isPiece = (b: CheckBody) => !!b.stack;
/** A part the design makes (not bought, not a fastener). */
export const isMadeBody = (b: CheckBody) => !isPiece(b) && b.process !== "purchased" && b.process !== "reference";

/**
 * Whether a check compares a pair of bodies: with `against`, one of the pair is a body it names (`bodies`, else any
 * body) and the other one `against` names; without it, either is a body it reads.
 */
function comparesPair(ctx: CheckContext, a: string, b: string, chosen: ReadonlySet<string>): boolean {
  const against = ctx.check.against;
  if (!against?.length) return chosen.has(a) || chosen.has(b);
  const named = (id: string) => {
    const body = ctx.geometry.bodies.find((x) => x.id === id);
    return !!body && against.some((s) => selects(s, body));
  };
  const one = (id: string) => (ctx.check.bodies?.length ? chosen.has(id) : true);
  return (one(a) && named(b)) || (one(b) && named(a));
}

/** The bodies whose pairs a clearance check measures: those it names, else every body (fastener pieces too). */
function reach(check: DesignCheck, bodies: readonly CheckBody[]): CheckBody[] {
  return check.bodies?.length ? selected(check, bodies) : [...bodies];
}

/** The bodies a check reads: those it names, else every body that is not a fastener piece. */
function selected(check: DesignCheck, bodies: readonly CheckBody[]): CheckBody[] {
  if (!check.bodies?.length) return bodies.filter((b) => !isPiece(b));
  return bodies.filter((b) => check.bodies!.some((s) => selects(s, b)));
}

// ── the plan ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface CheckPlan {
  checks: DesignCheck[];
  declared: boolean;
}

/**
 * The device definitions a document's checks read, each ref once, as written: a check's `options.device`, and, when it
 * declares a logistics check, the device each made part names (`engineering.make.device`) — the parts of the files it
 * places too, since the check judges them where they are placed (ROUTER-10).
 */
export function checkDeviceRefs(doc: Pick<ThreeDDocument, "checks"> & Partial<Pick<ThreeDDocument, "bodyMeta" | "items" | "features">>, placed?: PlacedDocuments): string[] {
  // A placed file's checks run here too, each device ref read from its file's folder (`./linked-parts.ts`).
  let linked = doc.checks ?? [];
  if (placed && doc.features)
    try {
      linked = linkedDocument(doc as ThreeDDocument, placed).doc.checks ?? [];
    } catch {
      // A placement that names what its file does not have fails the build, which says why.
    }
  const refs = linked.map((c) => c.options?.device);
  if ((doc.checks ?? []).some((c) => (LOGISTICS_KINDS as string[]).includes(c.kind)))
    for (const d of [doc, ...Object.values(placed ?? {})])
      refs.push(...Object.values(d.bodyMeta ?? {}).map((m) => m.engineering?.make?.device), ...(d.items ?? []).map((i) => i.engineering?.make?.device));
  return [...new Set(refs.filter((d): d is string => typeof d === "string" && !!d.trim()))];
}

/**
 * A device ref is looked for along the document's search path, as every ref to a definition is
 * (`@commandagi/world/catalogs.js` refSearchPath): the page, the 3D service's callers and `commandagi check` read through
 * {@link readAlongSearchPath}, so a ref finds one file everywhere.
 */
export { USER_LEVEL, readAlongSearchPath, refSearchPath } from "@commandagi/world/catalogs.js";

/** Why a device ref was found nowhere along its search path. */
export const notAlongSearchPath = (ref: string) =>
  refSearchPath(ref).far.length
    ? `${ref} is not in the document's folder, a folder above it, the user level or the shipped definitions`
    : `${ref} cannot be read`;

/**
 * The document with only the checks `ids` names of its plan, so a slow check stays out of a run (`commandagi check
 * --only`). An id the plan does not hold is refused with the ones it does.
 */
export function onlyChecks(doc: ThreeDDocument, ids: readonly string[]): ThreeDDocument {
  const { checks } = planChecks(doc);
  const unknown = ids.filter((id) => !checks.some((c) => c.id === id));
  if (unknown.length) throw new Error(`no check ${unknown.join(", ")} in this document: its checks are ${checks.map((c) => c.id).join(", ")}`);
  // The accepts and permits of the other checks stay out too: their refusals are not this run's (IC2-18). A placed
  // file's (`<placement>/<id>`) never refuses, and covers by its file's check's kind (CORE-62): it stays.
  const kept = (e: { id: string; check: string }) => e.id.includes("/") || ids.includes(e.check);
  return {
    ...doc,
    checks: checks.filter((c) => ids.includes(c.id)),
    ...(doc.accepted ? { accepted: doc.accepted.filter(kept) } : {}),
    ...(doc.permitted ? { permitted: doc.permitted.filter(kept) } : {}),
  };
}

/**
 * The document and the plan a run judges: every check of the plan, or only those `only` names (`commandagi check
 * --only`, {@link onlyChecks}), a placed file's (`<placement>/<id>`) too. A choice of placed checks alone runs no
 * default check.
 */
export function chosenPlan(doc: ThreeDDocument, only: readonly string[] = []): { doc: ThreeDDocument; plan: CheckPlan } {
  const plan = planChecks(doc);
  if (!only.length) return { doc, plan };
  return { doc: onlyChecks(doc, only), plan: { ...plan, checks: plan.checks.filter((c) => only.includes(c.id)) } };
}

/**
 * The document priced at the product quantities `quantities` in place of its own cost check's (an assembly's `<item
 * ref>` and a logistics plan price a design at theirs). They go to the kernel beside the document's text, never in it:
 * the text is the key of a kept rebuild, and the quantities change no shape, so the helmet at 10 and at 100 is one
 * build (2026-11-08: the second plan of the exocortex dashboard rebuilt it). A placed file's cost check keeps its own.
 */
export function atQuantities(doc: ThreeDDocument, quantities: readonly number[] | null | undefined): ThreeDDocument {
  if (!quantities?.length) return doc;
  return { ...doc, checks: (doc.checks ?? []).map((c) => (c.kind === "cost" && checkPlacement(c) === null ? { ...c, options: { ...c.options, quantities: [...quantities] } } : c)) };
}

/**
 * The placement a placed file's check runs under (`dock` for `dock/clash`, `bay/dock` for `bay/dock/clash`), or null
 * for a check the document declares itself (an id has no `/`).
 */
export function checkPlacement(check: Pick<DesignCheck, "id">): string | null {
  const cut = check.id.lastIndexOf("/");
  return cut > 0 ? check.id.slice(0, cut) : null;
}

/** Whether a body is placed under a placement: the placement itself (a placed part), or `<placement>/…`. */
const underPlacement = (placement: string, b: Pick<CheckBody, "id" | "declared" | "placedIds">) =>
  [b.id, b.declared, ...(b.placedIds ?? [])].some((id) => id === placement || id.startsWith(`${placement}/`));

/** The bodies a check may read: a placed file's check, only what that file places where it is placed. */
function scopedBodies(check: DesignCheck, bodies: readonly CheckBody[]): CheckBody[] {
  const placement = checkPlacement(check);
  return placement === null ? [...bodies] : bodies.filter((b) => underPlacement(placement, b));
}

type BodyPairIds = { a: { id: string }; b: { id: string } };
/** The facts of the bodies a placed file's check may read, and of no other: its pairs are its file's pairs. */
function scopedGeometry(check: DesignCheck, g: CheckGeometry): CheckGeometry {
  if (checkPlacement(check) === null) return g;
  const bodies = scopedBodies(check, g.bodies);
  const ids = new Set(bodies.map((b) => b.id));
  const pair = (p: BodyPairIds) => ids.has(p.a.id) && ids.has(p.b.id);
  const own = (x: { body: string }) => ids.has(x.body);
  return {
    ...g,
    bodies,
    interference: g.interference && {
      ...g.interference,
      bodies: g.interference.bodies.filter((b) => ids.has(b.id)),
      clashes: g.interference.clashes.filter(pair),
      engagements: g.interference.engagements.filter(pair),
      close: g.interference.close.filter(pair),
      unmeasured: (g.interference.unmeasured ?? []).filter(pair),
    },
    holes: g.holes.filter(own),
    shafts: g.shafts.filter(own),
    edges: g.edges.filter(own),
    faces: g.faces.filter(own),
    symmetry: g.symmetry.filter(own),
    stacks: g.stacks.filter((p) => ids.has(p.stack)),
    ...(g.meshes ? { meshes: g.meshes.filter(own) } : {}),
    ...(g.sweeps ? {
      sweeps: g.sweeps.map((m) => ({
        ...m, pairs: m.pairs.filter(pair), unmeasured: m.unmeasured.filter(pair), least: m.least && pair(m.least) ? m.least : null,
        proof: { ...m.proof, contact: m.proof.contact.filter(pair), unproved: m.proof.unproved.filter(pair) },
      })),
    } : {}),
  };
}

/** The document as a placed file's check reads it: only the fastener stacks that file places. */
function scopedDoc(check: DesignCheck, doc: ThreeDDocument): ThreeDDocument {
  const placement = checkPlacement(check);
  if (placement === null || !doc.fasteners) return doc;
  return { ...doc, fasteners: doc.fasteners.filter((s) => s.id.startsWith(`${placement}/`)) };
}

/** Whether a check measures geometry: a kind nobody registered is run, so that it says it was skipped. */
const measures = (c: DesignCheck) => {
  const kind = KINDS.get(c.kind);
  return !kind || Object.values(kind.needs(c)).some(Boolean);
};

/**
 * The checks to run: the declared ones, else interference (and the fastener check when the document places any); then
 * each placed file's own checks that measure, where it is placed (`<placement>/<id>`).
 */
export function planChecks(doc: ThreeDDocument): CheckPlan {
  const own = (doc.checks ?? []).filter((c) => checkPlacement(c) === null);
  const placed = (doc.checks ?? []).filter((c) => checkPlacement(c) !== null && measures(c));
  if (own.length) return { checks: [...own, ...placed], declared: true };
  const checks: DesignCheck[] = [{ id: "interference", kind: "interference" }];
  if (doc.fasteners?.length) checks.push({ id: "fasteners", kind: "fasteners" });
  if (doc.tactile?.length) checks.push({ id: "tactile", kind: "tactile" });
  if (declaresTolerances(doc)) checks.push({ id: "tolerances", kind: "tolerances" });
  return { checks: [...checks, ...placed], declared: false };
}

/** What the kernel measures for a plan, resolved to the rebuild's bodies. */
export interface GeometryRequest {
  /** `near`: the bodies whose pairs are measured for the clearance (null: every pair). */
  interference: { clearance: number | null; near: string[] | null } | null;
  cylinders: boolean;
  /** Bodies whose edges and faces are measured. */
  detail: string[];
  symmetry: { check: string; body: string; origin: Vec3; normal: Vec3 }[];
  stacks: boolean;
  /** Bodies whose tessellation is sent. */
  meshes: string[];
}

export function geometryRequests(plan: CheckPlan, bodies: readonly CheckBody[]): GeometryRequest {
  const req: GeometryRequest = { interference: null, cylinders: false, detail: [], symmetry: [], stacks: false, meshes: [] };
  const detail = new Set<string>(), meshes = new Set<string>();
  const all = bodies;
  for (const check of plan.checks) {
    const kind = KINDS.get(check.kind);
    if (!kind) continue;
    const needs = kind.needs(check);
    const bodies = scopedBodies(check, all);
    if (needs.interference) {
      const c = needs.interference.clearance;
      const was = req.interference?.clearance ?? null;
      // A clearance check measures the pairs of the bodies it reads, and no others.
      const near = c === null ? req.interference?.near ?? null : (req.interference?.near ?? []).concat(reach(check, bodies).map((b) => b.id));
      req.interference = { clearance: c === null ? was : Math.max(was ?? 0, c), near: near && [...new Set(near)] };
    }
    if (needs.cylinders) req.cylinders = true;
    if (needs.stacks) req.stacks = true;
    if (needs.detail) for (const b of selected(check, bodies)) detail.add(b.id);
    if (needs.meshes) for (const b of selected(check, bodies)) meshes.add(b.id);
    if (needs.symmetry)
      for (const b of selected(check, bodies)) {
        const box = boundsIn(b.frame, b.bounds);
        const axis = check.plane === "xz" ? b.frame.y : check.plane === "xy" ? b.frame.z : b.frame.x;
        req.symmetry.push({ check: check.id, body: b.id, origin: toWorld(b.frame, mid(box)), normal: axis });
      }
  }
  req.detail = [...detail];
  req.meshes = [...meshes];
  return req;
}

// ── the built-in checks ────────────────────────────────────────────────────────────────────────────────────────

const FLOOR = 1e-6;
/** Two axes are one when they are within this angle and this distance. */
const AXIS_ANGLE = Math.cos((1 * Math.PI) / 180);
const AXIS_DISTANCE = 0.1;
/** A round face that goes this far round is a whole hole. @unit rad */
const WHOLE = 2 * Math.PI - 0.05;

/** The distance from a point to a line. */
function offAxis(p: Vec3, point: Vec3, dir: Vec3): number {
  const d = sub(p, point);
  return len(sub(d, scale(dir, dot(d, dir))));
}
/** Whether a round face lies on an axis. */
const coaxial = (c: CylinderFace, point: Vec3, dir: Vec3) => Math.abs(dot(c.dir, dir)) >= AXIS_ANGLE && offAxis(point, c.point, c.dir) <= AXIS_DISTANCE;
/** A round face's span along an axis from `origin`, as [from, to]. */
function spanOn(c: CylinderFace, origin: Vec3, dir: Vec3): [number, number] {
  const a = dot(sub(c.point, origin), dir), b = a + c.length * dot(c.dir, dir);
  return [Math.min(a, b), Math.max(a, b)];
}
const overlap = (a: [number, number], b: [number, number]) => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
const midOf = (c: CylinderFace): Vec3 => add(c.point, scale(c.dir, c.length / 2));
/**
 * The B-rep faces of round faces, each once, in the body's `getFaces` order: what a finding names in `data.faces`, so
 * the viewport fills them (an envelope's declared mounting holes have none: their finding is drawn at its point).
 */
const facesOf = (cs: readonly CylinderFace[]): number[] => [...new Set(cs.flatMap((c) => c.faces))].sort((x, y) => x - y);

/** A bought part drawn as its envelope (`engineering.envelope`): its material is not solid to a screw; its declared holes are. */
const isEnvelope = (b: CheckBody | undefined) => !!b?.engineering?.envelope;

/**
 * The mounting holes an envelope declares (`engineering.mountingHoles`, in its own frame), as round faces in model
 * space, read as the kernel's holes are read. A hole with no depth runs through the envelope's whole box.
 */
function declaredHoles(body: CheckBody): CylinderFace[] {
  if (!isEnvelope(body)) return [];
  return (body.engineering!.mountingHoles ?? []).map((h) => {
    const at = toWorld(body.frame, h.at);
    const dir = unit(sub(toWorld(body.frame, h.axis ?? [0, 0, -1]), body.frame.origin));
    let span: [number, number] = [0, h.depth ?? 0];
    if (h.depth === undefined) {
      const { min, max } = body.bounds;
      const along = [min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z) => dot(sub([x, y, z], at), dir))));
      span = [Math.min(...along), Math.max(...along)];
    }
    return { body: body.id, faces: [], point: add(at, scale(dir, span[0])), dir, radius: h.diameter / 2, length: span[1] - span[0], coverage: 2 * Math.PI, concave: true };
  });
}

/**
 * A FULL-RADIUS SLOT: two half-round faces of one body, of one radius, on parallel axes apart (its travel). The rebuild
 * reads each end arc as a round face of its own, half way round; neither is a hole a screw passes on its axis.
 */
interface Slot { a: CylinderFace; b: CylinderFace }
const HALF = (c: CylinderFace) => Math.abs(c.coverage - Math.PI) <= 0.1;
function slotsOf(holes: readonly CylinderFace[]): Slot[] {
  const half = holes.filter(HALF), out: Slot[] = [], used = new Set<CylinderFace>();
  for (const a of half) {
    if (used.has(a)) continue;
    const b = half.find((b) => b !== a && !used.has(b) && b.body === a.body && Math.abs(b.radius - a.radius) <= 0.01 && Math.abs(dot(a.dir, b.dir)) >= AXIS_ANGLE &&
      offAxis(b.point, a.point, a.dir) > AXIS_DISTANCE && overlap(spanOn(b, a.point, a.dir), spanOn(a, a.point, a.dir)) > 0.01);
    if (b) (used.add(a), used.add(b), out.push({ a, b }));
  }
  return out;
}
/**
 * The hole a slot is for a screw whose axis runs along it between its end arcs' axes (within 0.1 mm of its centreline):
 * a round face of the slot's width on the screw's axis, as long as the end arcs; null for a screw that is not in it.
 */
function slotHole(slot: Slot, at: Vec3, axis: Vec3): CylinderFace | null {
  const { a, b } = slot;
  if (Math.abs(dot(a.dir, axis)) < AXIS_ANGLE) return null;
  const flat = (v: Vec3) => sub(v, scale(a.dir, dot(v, a.dir)));
  const span = flat(sub(b.point, a.point)), travel = len(span), along = scale(span, 1 / travel);
  const w = flat(sub(at, a.point)), t = dot(w, along);
  if (t < -AXIS_DISTANCE || t > travel + AXIS_DISTANCE || len(sub(w, scale(along, t))) > AXIS_DISTANCE) return null;
  return { ...a, faces: [...a.faces, ...b.faces], point: add(a.point, scale(along, t)), coverage: 2 * Math.PI };
}

/** Whether a pair is a stack's own business: a screw with its washer, nut, clamped parts or receiver. */
function stackPair(specs: readonly FastenerSpec[], bodies: readonly CheckBody[], a: string, b: string): FastenerSpec | null {
  const byId = new Map(bodies.map((x) => [x.id, x]));
  for (const s of specs) {
    const ids = new Set(s.pieces.map((p) => p.id));
    const own = (id: string) => ids.has(id);
    const named = (id: string) => {
      const body = byId.get(id);
      return !!body && !isPiece(body) && [...s.stack.clamped, ...(s.stack.receiver ? [s.stack.receiver] : [])].some((sel) => selects(sel, body));
    };
    if ((own(a) && (own(b) || named(b))) || (own(b) && named(a))) return s;
  }
  return null;
}

/** A pose as a person reads it, on the axes named: `X = 10 mm, Z = 0 mm`. */
function poseText(req: SweepRequest, axes: readonly number[], values: readonly number[]): string {
  return axes.map((k) => `${req.axes[k]!.name} = ${jointValueText(req.axes[k]!.unit, values[k]!)}`).join(", ");
}

/**
 * What a swept pair's poses say: `at ramJ = 200 mm (from 179.5 to 200 mm)`; over several joints, the worst pose, the
 * values it holds over along each joint through it, and the first pose in the sweep's order.
 */
function sweptText(req: SweepRequest, p: SweptPair): string {
  const span = (k: number, ranges: [number, number][]) => {
    const t = (v: number) => jointValueText(req.axes[k]!.unit, v);
    return ranges.map(([a, b]) => (b - a < req.axes[k]!.resolution ? `at ${t(a)}` : `from ${t(a).replace(/ mm$|°$/, "")} to ${t(b)}`)).join(", ");
  };
  // The joints the sweep holds: `, with lid at 100 mm`.
  const held = req.held.length ? `, with ${req.held.map((h) => `${h.joint} at ${jointValueText(req.links[h.link]!.units[h.dof]!, h.value)}`).join(", ")}` : "";
  if (p.axes.length === 1) return `at ${poseText(req, p.axes, p.worst.values)} (${span(p.axes[0]!, p.ranges[0]!)})${held}`;
  const along = p.axes.map((k, i) => `${req.axes[k]!.name} ${span(k, p.ranges[i]!)}`).join("; ");
  return `at ${poseText(req, p.axes, p.worst.values)} (${along}; first at ${poseText(req, p.axes, p.first.values)})${held}`;
}

/** The joints a sweep holds, by id: each one's value. */
const heldOf = (req: SweepRequest) => Object.fromEntries(req.held.map((h) => [h.joint, h.value]));

/** What a finding of a swept pair holds: its axes, its worst and first poses, and the ranges along each axis. */
function sweptData(req: SweepRequest, p: SweptPair): Record<string, unknown> {
  const named = (values: readonly number[]) => Object.fromEntries(p.axes.map((k) => [req.axes[k]!.name, values[k]!]));
  return { joints: p.axes.map((k) => req.axes[k]!.name), pose: named(p.worst.values), first: named(p.first.values), ranges: Object.fromEntries(p.axes.map((k, i) => [req.axes[k]!.name, p.ranges[i]!])), ...(req.held.length ? { with: heldOf(req) } : {}) };
}

/** A point of model space at a pose as a body's own frame holds it: the body moved back first. */
function sweptLocal(body: CheckBody | undefined, place: Rigid, world: Vec3): Vec3 | undefined {
  return body ? round(toLocal(body.frame, movedBack(place, world))) : undefined;
}

/**
 * A check's sweep, resolved (`./joint-sweep.ts`), or why it cannot be. A fastener stack's pieces move with the first
 * part it clamps.
 */
function sweepRequestOf(doc: ThreeDDocument, check: DesignCheck, bodies: readonly CheckBody[]): SweepRequest | string | null {
  if (!check.sweep) return null;
  const kind = check.kind === "interference" ? "interference" : check.kind === "clearance" ? "clearance" : null;
  if (!kind) return `a ${check.kind} check takes no sweep (interference and clearance do)`;
  if (kind === "clearance" && check.min === undefined) return "a clearance check says its smallest gap: min (mm)";
  const specs = fastenerSpecs(doc.fasteners).specs;
  const joints = doc.dynamics?.joints ?? [];
  // A placed file's bodies are one rigid part but for what its own joints move (a servo's horn on its `output`): its
  // case, its lead's keep-out and its other bodies move together wherever the case is carried. `moved` holds, per
  // placement, the bodies its file's joints move; the rest of it is its rigid root.
  const groups = new Map<string, string[]>();
  for (const b of bodies) {
    if (b.stack || !b.id.includes("/")) continue;
    const at = b.id.slice(0, b.id.lastIndexOf("/"));
    groups.set(at, [...(groups.get(at) ?? []), b.id]);
  }
  const plain = (sel: string) => bodies.filter((b) => selects(sel, b)).map((b) => b.id);
  const moved = new Map<string, Set<string>>();
  for (const [at, ids] of groups) {
    const own = joints.filter((j) => j.id.startsWith(`${at}/`));
    moved.set(at, new Set(own.flatMap((j) => plain(j.a)).filter((x) => ids.includes(x))));
  }
  // A selector that names a whole placement (`servoR`) names its rigid root: a fixed joint on it holds the case, not
  // the horn its own joint turns, which would close a loop no sweep could turn.
  const match = (sel: string) => {
    const found = plain(sel);
    const at = groups.has(sel) ? sel : [...groups.keys()].find((g) => found.length > 1 && found.every((x) => groups.get(g)!.includes(x)));
    if (!at) return found;
    const root = found.filter((x) => !moved.get(at)!.has(x));
    return root.length ? root : found;
  };
  const attached = [
    ...specs.flatMap((s) => {
      const part = bodies.find((b) => !b.stack && selects(s.stack.clamped[0]!, b));
      return part ? s.pieces.map((p) => [p.id, part.id] as const) : [];
    }),
    ...[...groups].flatMap(([at, ids]) => {
      const root = ids.filter((x) => !moved.get(at)!.has(x));
      const anchor = joints.filter((j) => j.id.startsWith(`${at}/`)).flatMap((j) => (j.b ? plain(j.b) : [])).find((x) => root.includes(x)) ?? root[0];
      return anchor ? root.filter((x) => x !== anchor).map((x) => [x, anchor] as const) : [];
    }),
  ];
  return resolveSweep({ id: check.id, sweep: check.sweep }, joints, match, attached,
    kind === "interference" ? { clash: check.minVolume ?? 0.01 } : { near: check.min! },
    kind === "clearance" ? reach(check, bodies).map((b) => b.id) : null);
}

/** What the kernel measures for the plan's swept checks: each one it can resolve (one it cannot is skipped, with why). */
export function sweepRequests(doc: ThreeDDocument, plan: CheckPlan, bodies: readonly CheckBody[]): SweepRequest[] {
  return plan.checks.map((c) => sweepRequestOf(scopedDoc(c, doc), c, scopedBodies(c, bodies))).filter((r): r is SweepRequest => !!r && typeof r !== "string");
}

/** A swept check's request and what the kernel measured for it; null without a sweep. It says why it cannot run. */
function sweepOf(ctx: CheckContext): { req: SweepRequest; measure: SweepMeasure } | null {
  const req = sweepRequestOf(ctx.doc, ctx.check, ctx.geometry.bodies);
  if (req === null) return null;
  if (typeof req === "string") throw new Error(req);
  const measure = ctx.geometry.sweeps?.find((m) => m.check === ctx.check.id);
  if (!measure) throw new Error("the kernel measured no sweep for it");
  const declared = (id: string) => ctx.geometry.bodies.find((b) => b.id === id)?.declared ?? id;
  const least = measure.least;
  const named = (values: readonly number[]) => Object.fromEntries(req.axes.map((a, i) => [a.name, values[i]!]));
  ctx.result({
    sweep: {
      joints: req.joints,
      axes: req.axes.map((a) => ({ name: a.name, unit: a.unit, values: a.values, resolution: a.resolution })),
      poses: req.poses,
      moving: req.moving.map(declared),
      ...(req.held.length ? { with: heldOf(req), posed: req.posed.map(declared) } : {}),
      ...(req.passive.length ? { solved: [...new Set(req.passive.map((p) => req.links[p.link]!.id))] } : {}),
      judged: measure.judged,
      least: least && { a: declared(least.a.id), b: declared(least.b.id), distance: least.distance, pose: Object.fromEntries(req.axes.map((a, i) => [a.name, least.values[i]!])) },
      // What a pass claims between poses: the cells proved clear, the pairs left in contact, and the pairs with cells
      // the budget left unproved (a contact there is not ruled out).
      proof: {
        proved: measure.proof.proved,
        contact: measure.proof.contact.map((p) => [declared(p.a.id), declared(p.b.id)]),
        unproved: measure.proof.unproved.map((c) => ({ a: declared(c.a.id), b: declared(c.b.id), cells: c.count, from: named(c.lo), to: named(c.hi) })),
        left: { measures: measure.proof.budget, poses: measure.proof.poses },
      },
    },
  });
  return { req, measure };
}

/** What any swept check says besides its pairs: the poses a closed linkage cannot take (the joints' limits ask for them). */
function sweepFindings(ctx: CheckContext, sweep: { req: SweepRequest; measure: SweepMeasure }): RawFinding[] {
  const { req, measure } = sweep;
  const all = req.axes.map((_, i) => i);
  const named = (values: readonly number[]) => Object.fromEntries(req.axes.map((a, i) => [a.name, values[i]!]));
  const out: RawFinding[] = [];
  const u = measure.unreached;
  if (u) {
    out.push(ctx.finding({
      rule: "no-closure", severity: "error", body: req.moving[0]!, world: [0, 0, 0],
      message: `the linkage cannot take ${u.count} of the ${req.poses} poses: at ${poseText(req, all, u.values)} ${u.reason}`,
      data: { pose: named(u.values), reason: u.reason, count: u.count, poses: req.poses },
    }));
  }
  return out;
}

/** The pose of a swept pair it is worst at: the most shared volume, else the least distance. */
const worstOf = (p: SweptPair) => p.worst;

registerDesignCheck("interference", {
  needs: (check) => (check.sweep ? { sweeps: true } : { interference: { clearance: null }, stacks: true }),
  limits: [
    "without sweep, the bodies are checked as built, at the pose the document holds; with it, at each pose of the grid its joints' values make (the joints it does not name held as drawn, at the value its with gives, or where a joint it moves requires them; the loops it moves solved closed), each pair's start and end along a joint found to 0.1 mm or 0.1°",
    "with sweep, a pair is proved apart between two poses when their distances add up to more than any point of the two can move between them (a speed bound from the bodies' boxes at the poses judged); a cell it cannot prove is split to 0.1 mm or 0.1° within a budget of kernel measures; the outcome's sweep.proof names the pairs with cells left unproved (a contact there is not ruled out) and the pairs in contact at every corner of a cell (not refined there)",
    "a screw is its library envelope (head and a shank at the nominal diameter); a thread is a record, not a helix",
    "with sweep, only the pairs its joints move apart are judged (a pair that keeps its pose is the static check's, once, with the document's accepts)",
    "a shared volume below the check's minVolume (0.01 mm³) is two faces that coincide, not an overlap",
    "a screw, washer or nut on the axis of a mounting hole of a part drawn as its envelope is the fasteners check's, not a clash",
  ],
  run(ctx) {
    const sweep = sweepOf(ctx);
    const report = ctx.geometry.interference;
    if (!sweep && !report) return [];
    const floor = ctx.check.minVolume ?? 0.01;
    const chosen = new Set(ctx.bodies.map((b) => b.id));
    const pieces = new Set(ctx.geometry.bodies.filter(isPiece).map((b) => b.id));
    const ours = (a: string, b: string) => (ctx.check.against?.length ? comparesPair(ctx, a, b, chosen) : chosen.has(a) || chosen.has(b) || pieces.has(a) || pieces.has(b));
    const out: RawFinding[] = [];
    for (const c of sweep ? [] : report!.clashes) {
      if (!ours(c.a.id, c.b.id)) continue;
      // With a sweep, the pairs it judges are the ones its joint moves apart (below); the rest are the static check's.
      if (sweep) continue;
      if (c.outsideThreads <= floor) continue;
      // A screw in its own tapped receiver shares the ring between the tap drill and the thread: that is engagement.
      const stack = stackPair(ctx.specs, ctx.geometry.bodies, c.a.id, c.b.id);
      if (stack) {
        const probe = ctx.geometry.stacks.find((p) => p.stack === stack.stack.id);
        const receiver = stack.stack.receiver;
        const screwAndReceiver = [c.a.id, c.b.id].includes(stack.stack.id) && !!receiver && [c.a.id, c.b.id].some((id) => {
          const body = ctx.geometry.bodies.find((x) => x.id === id);
          return !!body && selects(receiver, body);
        });
        if (screwAndReceiver && probe?.receiverOutside !== null && probe?.receiverOutside !== undefined && probe.receiverOutside <= floor) continue;
      }
      const [a, b] = [ctx.geometry.bodies.find((x) => x.id === c.a.id), ctx.geometry.bodies.find((x) => x.id === c.b.id)];
      // A screw, washer or nut in a mounting hole of a part drawn as its envelope: the fasteners check judges that hole.
      if (a && b && ([[a, b], [b, a]] as const).some(([piece, env]) => {
        const s = piece.stack && isEnvelope(env) ? ctx.specs.find((x) => x.stack.id === piece.stack) : undefined;
        return !!s && ctx.geometry.holes.some((h) => h.body === env.id && coaxial(h, s.stack.at, s.axis));
      })) continue;
      // The finding is on the larger body: the one a person moves a region of the smaller into.
      const big = (a && b && volumeOf(b.bounds) > volumeOf(a.bounds)) ? c.b : c.a, small = big === c.a ? c.b : c.a;
      out.push(ctx.finding({
        rule: "clash", severity: "error", body: big.id, other: small.id, world: mid(c.bounds),
        message: `${big.name} and ${small.name} share ${mm(c.outsideThreads, 3)} mm³ of space`,
        data: { volume: c.volume, outsideThreads: c.outsideThreads, bounds: c.bounds },
      }));
    }
    for (const p of sweep?.measure.pairs ?? []) {
      if (!ours(p.a.id, p.b.id)) continue;
      const w = worstOf(p);
      if (!(w.outsideThreads! > floor)) continue;
      const [a, b] = [ctx.geometry.bodies.find((x) => x.id === p.a.id), ctx.geometry.bodies.find((x) => x.id === p.b.id)];
      const big = (a && b && volumeOf(b.bounds) > volumeOf(a.bounds)) ? p.b : p.a, small = big === p.a ? p.b : p.a;
      const world = mid(w.bounds!);
      const local = sweptLocal(big === p.a ? a : b, big === p.a ? w.place.a : w.place.b, world);
      out.push(ctx.finding({
        rule: "clash", severity: "error", body: big.id, other: small.id, world, ...(local ? { local } : {}),
        message: `${big.name} and ${small.name} share ${mm(w.outsideThreads!, 3)} mm³ of space ${sweptText(sweep!.req, p)}`,
        data: { volume: w.volume, outsideThreads: w.outsideThreads, bounds: w.bounds, ...sweptData(sweep!.req, p) },
      }));
    }
    if (sweep) out.push(...sweepFindings(ctx, sweep));
    return out;
  },
});

registerDesignCheck("clearance", {
  needs: (check) => (check.sweep ? { sweeps: true } : { interference: { clearance: check.min ?? 0 } }),
  limits: [
    "bodies that touch (distance 0) are in contact, not too near; bodies that share volume are the interference check's",
    "with bodies, a pair is measured when one of it is a body named there (with `against`, the other one `against` names); with none, every pair (fastener pieces too)",
    "a fastener and the parts it clamps or screws into are not compared",
    "without sweep, the bodies are compared as built; with it, at each pose of the grid its joints' values make (the joints its with names and those a moved joint requires held, the loops it moves solved closed), each pair's start and end along a joint found to 0.1 mm or 0.1°, and the cells between poses proved at least min apart or split, as the interference check's are; the least distance it measured is the outcome's sweep.least",
  ],
  run(ctx) {
    const min = ctx.check.min;
    if (min === undefined) throw new Error("a clearance check says its smallest gap: min (mm)");
    const sweep = sweepOf(ctx);
    const report = ctx.geometry.interference;
    if (!sweep && !report) return [];
    const chosen = new Set(reach(ctx.check, ctx.geometry.bodies).map((b) => b.id));
    // With a sweep, the pairs its joint moves apart are the sweep's, at every value; the rest are the static check's.
    const ours = (c: { a: { id: string }; b: { id: string } }) => comparesPair(ctx, c.a.id, c.b.id, chosen) && !stackPair(ctx.specs, ctx.geometry.bodies, c.a.id, c.b.id);
    const box = (id: string) => ctx.geometry.bodies.find((b) => b.id === id)?.bounds;
    const swept = sweep?.measure.pairs.filter(ours).map((p) => ({ p, w: worstOf(p), at: scale(add(worstOf(p).points!.a, worstOf(p).points!.b), 0.5) })) ?? [];
    const all = sweep?.req.axes.map((_, i) => i) ?? [];
    return [
      ...swept.map(({ p, w, at }) => {
        const local = sweptLocal(ctx.geometry.bodies.find((b) => b.id === p.a.id), w.place.a, at);
        return ctx.finding({
          rule: "too-near", severity: "error", body: p.a.id, other: p.b.id, world: at, ...(local ? { local } : {}),
          message: `${p.a.name} is ${mm(w.distance!, 3)} mm from ${p.b.name} ${sweptText(sweep!.req, p)}; the design asks for ${mm(min, 3)} mm`,
          data: { distance: w.distance, min, points: w.points, ...sweptData(sweep!.req, p) },
        });
      }),
      ...(sweep?.measure.unmeasured ?? []).filter(ours).map((c) => ctx.finding({
        rule: "not-measured", severity: "error", body: c.a.id, other: c.b.id, world: [0, 0, 0],
        message: `the kernel could not measure the gap between ${c.a.name} and ${c.b.name} at ${poseText(sweep!.req, all, c.values)} (${c.reason}), so the ${mm(min, 3)} mm clearance is not checked there`,
        data: { min, reason: c.reason, pose: Object.fromEntries(sweep!.req.axes.map((a, i) => [a.name, c.values[i]!])) },
      })),
      ...(sweep ? sweepFindings(ctx, sweep) : []),
      ...(sweep || !report ? [] : report.close)
        .filter((c) => c.distance > FLOOR && c.distance < min && ours(c))
        .map((c) => ctx.finding({
          rule: "too-near", severity: "error", body: c.a.id, other: c.b.id, world: scale(add(c.points.a, c.points.b), 0.5),
          message: `${c.a.name} is ${mm(c.distance, 3)} mm from ${c.b.name}; the design asks for ${mm(min, 3)} mm`,
          data: { distance: c.distance, min, points: c.points },
        })),
      // Not measured is not passed: the pair is its own finding, and the other pairs are still judged.
      ...(sweep || !report ? [] : report.unmeasured ?? []).filter((c) => ours(c)).map((c) => {
        const [a, b] = [box(c.a.id), box(c.b.id)];
        return ctx.finding({
          rule: "not-measured", severity: "error", body: c.a.id, other: c.b.id, world: a && b ? scale(add(mid(a), mid(b)), 0.5) : [0, 0, 0],
          message: `the kernel could not measure the gap between ${c.a.name} and ${c.b.name} (${c.reason}), so the ${mm(min, 3)} mm clearance is not checked there`,
          data: { min, reason: c.reason },
        });
      }),
    ];
  },
});

registerDesignCheck("holes", {
  needs: () => ({ cylinders: true }),
  limits: [
    "a hole is a whole round concave face; a slot end or a part of a cylinder is not a hole",
    "a hole is filled by a fastener on its axis or by a round part of another body on its axis; a hole that is there for a cable or a pipe is named by a <permitted check=… reason>",
    "a round face larger than maxRadius (15 mm) is an opening, not a hole",
    "a <hole spare> is left empty on purpose: a hole of its diameter on the axis through one of its positions is not asked for; a spare hole placed by a sketch is not read, and warns",
  ],
  run(ctx) {
    const maxRadius = ctx.check.maxRadius ?? 15;
    // An envelope's holes are the mounting holes of a bought part: a free one asks for nothing.
    const made = new Set(ctx.bodies.filter((b) => isMadeBody(b) && !isEnvelope(b)).map((b) => b.id));
    const out: RawFinding[] = [];
    type Hole = Extract<ThreeDDocument["features"][string], { type: "hole" }>;
    const sparesOf = (doc: ThreeDDocument) => Object.values(doc.features).filter((f): f is Hole => f.type === "hole" && !!f.spare && !f.suppressed);
    // A placed file's spare holes are spare where it is placed: their positions in this document's frame, moved first
    // with the body they are in when the placement moves it (`moves`).
    const spare = [
      ...sparesOf(ctx.doc).map((f) => ({ id: f.id, diameter: f.diameter, positions: (f.positions ?? []) as Vec3[] })),
      ...Object.values(ctx.doc.features).flatMap((p) => {
        const file = p.type === "externalPart" && !p.suppressed ? placedFile(ctx.placed, p) : undefined;
        if (!file || p.type !== "externalPart") return [];
        const moveOf = (hole: string) => {
          if (!p.moves?.length) return undefined;
          const body = ctx.bodies.find((b) => b.placedIds?.includes(`${p.id}/${hole}`));
          if (!body) return undefined;
          const local = [...body.placedIds!.filter((x) => x.startsWith(`${p.id}/`)).map((x) => x.slice(p.id.length + 1)), body.name.slice(body.name.lastIndexOf("/") + 1), body.partNumber];
          return p.moves.find((m) => local.some((x) => !!x && globRe(m.body).test(x)))?.placement;
        };
        return sparesOf(file).map((f) => {
          const shift = moveOf(f.id);
          const inFile = (x: Vec3) => (shift ? placementApply(shift, x) : x);
          return { id: `${p.id}/${f.id}`, diameter: f.diameter, positions: (f.positions ?? []).map((x) => placementApply(p.placement, inFile(x as Vec3))) };
        });
      }),
    ];
    for (const f of spare)
      if (!f.positions.length)
        out.push(ctx.finding({ rule: "spare-unread", severity: "warning", message: `the spare hole ${f.id} is placed by a sketch or at its face's centre: the check reads a spare hole's positions only, so its holes are asked for`, data: { feature: f.id } }));
    let spared = 0;
    for (const h of ctx.geometry.holes) {
      if (!made.has(h.body) || h.coverage < WHOLE || h.radius > maxRadius) continue;
      if (spare.some((f) => Math.abs(f.diameter - 2 * h.radius) <= 0.01 && f.positions.some((p) => offAxis(p, h.point, h.dir) <= AXIS_DISTANCE))) {
        spared++;
        continue;
      }
      const span: [number, number] = [0, h.length];
      const byStack = ctx.specs.some((s) => coaxial(h, s.stack.at, s.axis) && overlap(spanOn(h, s.stack.at, s.axis), [s.shankStart, s.shankEnd]) > 0.01);
      const byShaft = ctx.geometry.shafts.some((s) => s.body !== h.body && s.radius <= h.radius + 0.01 && coaxial(s, h.point, h.dir) && overlap(spanOn(s, h.point, h.dir), span) > 0.01);
      if (byStack || byShaft) continue;
      out.push(ctx.finding({
        rule: "empty-hole", severity: "error", body: h.body, world: midOf(h),
        message: `a Ø${mm(2 * h.radius)} hole in ${ctx.geometry.bodies.find((b) => b.id === h.body)?.name ?? h.body} holds no fastener and no part, and no <permitted> says what it is for`,
        data: { diameter: 2 * h.radius, depth: h.length, axis: h.dir, faces: [...h.faces] },
      }));
    }
    if (spare.length) ctx.result({ spare: spared });
    return out;
  },
});

registerDesignCheck("fasteners", {
  needs: () => ({ cylinders: true, stacks: true }),
  limits: [
    "a hole is read where the screw's axis passes (within 0.1 mm and 1°); a full-radius slot (two half-round ends of one radius) is a hole of its width anywhere along its centreline between its ends; any other non-round opening is not read",
    "a shank or a head in less material than the check's minVolume (0.01 mm³) is not in material: two faces that coincide",
    "the engaged thread is the length the shank runs inside the receiver's tap-drill hole, or through the nut; the thread's strength is not computed",
    "the head and the shank are probed with solids slightly smaller than the screw (a 0.38 d core, a head 0.05 mm smaller)",
    "a part drawn as its envelope (engineering.envelope) is not solid to a screw: its declared mountingHoles are its holes, read as round holes are; a screw that runs into it off them is no-mounting-hole",
  ],
  run(ctx) {
    const out: RawFinding[] = [];
    for (const r of fastenerSpecs(ctx.doc.fasteners).refused)
      out.push(ctx.finding({ rule: "stack-refused", severity: "error", body: r.id, message: r.message }));
    const others = ctx.geometry.bodies.filter((b) => !isPiece(b));
    const slots = slotsOf(ctx.geometry.holes);
    const floor = ctx.check.minVolume ?? 0.01;
    for (const s of ctx.specs) {
      const id = s.stack.id, at = s.stack.at;
      const point = (t: number) => add(at, scale(s.axis, t));
      const shank: [number, number] = [Math.max(s.shankStart, 0), s.shankEnd];
      const resolve = (sel: string) => {
        const named = others.filter((b) => selects(sel, b));
        // A placement names its reference bodies too (a plug's keep-out, a fit proxy): no screw is in them, so a stack
        // that names the placement is judged on what of it is the part.
        const solid = named.filter((b) => b.process !== "reference");
        const found = solid.length ? solid : named;
        if (!found.length) {
          // A placed assembly's bodies are `<placement>/<id>` here (`./linked-parts.ts`): name the ones that end so.
          const nested = others.filter((b) => b.id.endsWith(`/${sel}`)).map((b) => b.id);
          out.push(ctx.finding({ rule: "unknown-part", severity: "error", body: id, world: at, message: `${id} names ${sel}, and no body is called that${nested.length ? ` (a placed assembly's part is named by its placement: ${nested.join(", ")})` : ""}` }));
        }
        return found;
      };
      const slotted = slots.flatMap((slot) => slotHole(slot, at, s.axis) ?? []);
      const holesOf = (body: CheckBody) => [...ctx.geometry.holes, ...slotted].filter((h) => h.body === body.id && coaxial(h, at, s.axis));
      // A round face as wide as what bears on the part (the washer, else the head) is where it goes (a counterbore), not
      // the hole the shank passes: a Ø9.5 hole under an M5 washer (Ø10) is a loose clearance hole.
      const washer = s.pieces.find((p) => p.role === "washer")?.solids[0];
      const bearing = Math.max(s.headDiameter, washer?.kind === "cylinder" ? 2 * washer.radius : 0);
      const forHead = (h: CylinderFace) => h.radius >= bearing / 2 - 0.01;
      // The bodies whose hole for this screw is already a finding: a probe into them says nothing more.
      const judged = new Set<string>();
      const envelopeHint = (body: CheckBody) => (isEnvelope(body) ? `; ${body.name} is drawn as its envelope: declare the real part's hole in its engineering.mountingHoles` : "");
      for (const sel of s.stack.clamped)
        for (const body of resolve(sel)) {
          const through = holesOf(body).filter((h) => !forHead(h) && overlap(spanOn(h, at, s.axis), shank) > 0.01);
          if (!through.length) {
            // A hole on the axis that the shank does not pass (as wide as what bears, or not where the shank runs) is
            // named as it is; a hole beside the axis is off it.
            const onAxis = holesOf(body)[0];
            const near = ctx.geometry.holes.find((h) => h.body === body.id && Math.abs(dot(h.dir, s.axis)) >= AXIS_ANGLE && offAxis(at, h.point, h.dir) > AXIS_DISTANCE && offAxis(at, h.point, h.dir) < s.d);
            judged.add(body.id);
            out.push(ctx.finding(onAxis
              ? { rule: "missing-hole", severity: "error", body: body.id, world: midOf(onAxis), message: forHead(onAxis) ? `the hole on ${id}'s axis in ${body.name} is Ø${mm(2 * onAxis.radius)}, as wide as what bears on it (Ø${mm(bearing)}): a counterbore, with no clearance hole for the ${s.thread} shank` : `the Ø${mm(2 * onAxis.radius)} hole on ${id}'s axis in ${body.name} is not where its shank runs: the stack's at or length does not reach it`, data: { stack: id, diameter: 2 * onAxis.radius, faces: facesOf([onAxis]) } }
              : near
                ? { rule: "hole-off-axis", severity: "error", body: body.id, world: midOf(near), message: `the hole for ${id} in ${body.name} is ${mm(offAxis(at, near.point, near.dir), 3)} mm off the screw's axis`, data: { stack: id, offset: offAxis(at, near.point, near.dir), faces: facesOf([near]) } }
                : { rule: "missing-hole", severity: "error", body: body.id, world: at, message: `${body.name} has no hole where ${id} (${s.thread}) passes through it${envelopeHint(body)}`, data: { stack: id } }));
            continue;
          }
          const D = 2 * Math.max(...through.map((h) => h.radius));
          const where = midOf(through[0]!);
          const faces = facesOf(through);
          const fitD = s.clearance;
          if (D < s.d - 0.01) out.push(ctx.finding({ rule: "undersized-hole", severity: "error", body: body.id, world: where, message: `the hole in ${body.name} is Ø${mm(D)}, smaller than ${id}'s thread ${s.thread}`, data: { stack: id, diameter: D, thread: s.thread, faces } }));
          else if (s.tap !== undefined && Math.abs(D - s.tap) <= 0.06) out.push(ctx.finding({ rule: "tapped-clamped-part", severity: "error", body: body.id, world: where, message: `${body.name} is clamped by ${id} but has a tap-drill hole (Ø${mm(D)}): a clamped part needs a clearance hole`, data: { stack: id, diameter: D, faces } }));
          else if (Math.abs(D - fitD) > 0.06) {
            const loose = D > s.holes.loose + 0.06;
            out.push(ctx.finding({ rule: loose ? "oversized-hole" : "not-the-declared-fit", severity: "warning", body: body.id, world: where, message: `the hole in ${body.name} is Ø${mm(D)}; ${id} declares a ${s.fit} fit (Ø${mm(fitD)})`, data: { stack: id, diameter: D, expected: fitD, faces } }));
          }
        }
      // The receiver: a tapped hole that the shank engages long enough, or the stack's nut.
      if (s.nut) {
        if (s.shankEnd < s.nut.end - 1e-6)
          out.push(ctx.finding({ rule: "short-engagement", severity: "error", body: `${id}.nut`, world: point(s.nut.start), message: `${id} ends ${mm(s.nut.end - s.shankEnd)} mm inside its nut: it does not pass through it`, data: { stack: id, engaged: Math.max(0, s.shankEnd - s.nut.start), needed: s.nut.end - s.nut.start } }));
      } else if (s.stack.receiver) {
        for (const body of resolve(s.stack.receiver)) {
          const tapped = holesOf(body).filter((h) => (s.tap !== undefined && Math.abs(2 * h.radius - s.tap) <= 0.06) || Math.abs(2 * h.radius - s.d) <= 0.06);
          if (!tapped.length) {
            judged.add(body.id);
            out.push(ctx.finding({ rule: "no-tapped-hole", severity: "error", body: body.id, world: point(s.shankEnd), message: `${body.name} has no tap-drill hole (Ø${s.tap !== undefined ? mm(s.tap) : "?"}) for ${id} (${s.thread})${envelopeHint(body)}`, data: { stack: id } }));
            continue;
          }
          const engaged = Math.max(...tapped.map((h) => overlap(spanOn(h, at, s.axis), shank)));
          const needed = (s.stack.minEngagement ?? 1) * s.d;
          if (engaged < needed - 1e-6)
            out.push(ctx.finding({ rule: "short-engagement", severity: "error", body: body.id, world: point(s.shankEnd), message: `${id} engages ${mm(engaged)} mm of thread in ${body.name}; ${mm(s.stack.minEngagement ?? 1)} d needs ${mm(needed)} mm`, data: { stack: id, engaged, needed, faces: facesOf(tapped) } }));
        }
      }
      const probe = ctx.geometry.stacks.find((p) => p.stack === id);
      if (!probe) continue;
      if (probe.seat && probe.seat.distance > 0.05) {
        // The rebuild seats every stack it can (`at` is a point on the axis): one that still stands off found no seat.
        out.push(ctx.finding({
          rule: "head-not-seated", severity: "error", body: id, world: point(0),
          message: `the ${probe.seat.piece ?? "head"} of ${id} does not bear on ${ctx.geometry.bodies.find((b) => b.id === probe.seat!.body)?.name ?? probe.seat.body}: a gap of ${mm(probe.seat.distance, 3)} mm` +
            (probe.seat.why ? `; it finds no seat: ${probe.seat.why}` : ""),
          data: { stack: id, gap: probe.seat.distance },
        }));
      }
      // A part drawn as its envelope is solid only where it has no hole on the screw's axis: one finding a part.
      const envelopes = new Map<string, ProbeHit>();
      const solid = (hit: ProbeHit) => {
        if (hit.volume < floor) return false;
        const body = ctx.geometry.bodies.find((b) => b.id === hit.body);
        if (!isEnvelope(body)) return true;
        if (!judged.has(hit.body) && !ctx.geometry.holes.some((h) => h.body === hit.body && coaxial(h, at, s.axis)) && !envelopes.has(hit.body)) envelopes.set(hit.body, hit);
        return false;
      };
      for (const hit of probe.shank.filter(solid))
        out.push(ctx.finding({ rule: "shank-in-material", severity: "error", body: hit.body, other: id, world: hit.at, message: `the shank of ${id} runs through solid material of ${ctx.geometry.bodies.find((b) => b.id === hit.body)?.name ?? hit.body} (${mm(hit.volume, 3)} mm³): a hole is missing or too small, or the screw bottoms out`, data: { stack: id, volume: hit.volume } }));
      for (const hit of probe.head.filter(solid))
        out.push(ctx.finding({ rule: "head-in-material", severity: "error", body: hit.body, other: id, world: hit.at, message: `the head of ${id} is inside ${ctx.geometry.bodies.find((b) => b.id === hit.body)?.name ?? hit.body} (${mm(hit.volume, 3)} mm³): it cannot seat`, data: { stack: id, volume: hit.volume } }));
      for (const [body, hit] of envelopes) {
        const name = ctx.geometry.bodies.find((b) => b.id === body)?.name ?? body;
        out.push(ctx.finding({ rule: "no-mounting-hole", severity: "error", body, other: id, world: hit.at, message: `${id} runs into ${name}, a bought part drawn as its envelope, where it declares no mounting hole: declare the real part's hole (engineering.mountingHoles), or move the screw`, data: { stack: id } }));
      }
    }
    return out;
  },
});

registerDesignCheck("edges", {
  needs: () => ({ detail: true, cylinders: true }),
  limits: [
    "an edge is broken when its faces meet at less than the check's angle (20°) or when a narrow face (a chamfer, a fillet: 2·area/perimeter under breakWidth, 2.5 mm) is beside it",
    "only outside (convex) edges of made parts are read; inside corners are a manufacturability question",
    "the angle is measured at each edge's midpoint",
  ],
  run(ctx) {
    const angle = ctx.check.angle ?? 20, width = ctx.check.breakWidth ?? 2.5;
    const made = new Set(ctx.bodies.filter(isMadeBody).map((b) => b.id));
    const round = new Set(ctx.geometry.holes.concat(ctx.geometry.shafts).filter((c) => c.coverage >= WHOLE).flatMap((c) => c.faces.map((f) => `${c.body}#${f}`)));
    const breaks = new Set(ctx.geometry.faces.filter((f) => f.perimeter > 0 && (2 * f.area) / f.perimeter < width && !round.has(`${f.body}#${f.index}`)).map((f) => `${f.body}#${f.index}`));
    const out: RawFinding[] = [];
    for (const e of ctx.geometry.edges) {
      if (!made.has(e.body) || e.convex !== true || e.angle < angle) continue;
      if (e.faces.some((f) => breaks.has(`${e.body}#${f}`))) continue;
      const body = ctx.geometry.bodies.find((b) => b.id === e.body)!;
      out.push(ctx.finding({
        rule: "unbroken-edge", severity: "error", body: e.body, world: e.midpoint,
        message: `a sharp outside edge of ${body.name} (${mm(e.angle, 1)}°, ${mm(e.length)} mm long) has no chamfer or fillet`,
        data: { angle: e.angle, length: e.length, ...(e.direction ? { direction: dirToLocal(body.frame, e.direction) } : {}), faces: [...e.faces] },
      }));
    }
    return out;
  },
});

registerDesignCheck("tactile", {
  needs: () => ({ detail: true }),
  limits: [
    "a skin is held to a planar face of its body: the face whose outward normal is the skin's normal (within 1°), whose plane holds `at` (within 0.05 mm), and whose area holds the grid (rows × cols × pitch²)",
    "`face`, the pick the editor made, is not read: any planar face of the body that fits stands for it, so a skin on a second parallel face of the same plane and size passes",
    "the grid's corners are not tested against the face's outline, only its area against the face's: a grid that overhangs a narrow face of enough area passes",
  ],
  run(ctx) {
    const out: RawFinding[] = [];
    for (const skin of ctx.doc.tactile ?? []) {
      const body = ctx.bodies.find((b) => selects(skin.body, b));
      if (!body) {
        out.push(ctx.finding({ rule: "no-body", severity: "error", message: `the tactile skin ${skin.id} is on ${skin.body}, which is no body of this design`, data: { skin: skin.id } }));
        continue;
      }
      const f = body.frame, at = toWorld(f, skin.at), n = unit(add(add(scale(f.x, skin.normal[0]), scale(f.y, skin.normal[1])), scale(f.z, skin.normal[2])));
      const planes = ctx.geometry.faces.filter((x) => x.body === body.id && x.type === "plane");
      const need = skin.rows * skin.cols * skin.pitch * skin.pitch;
      const fits = planes.filter((x) => dot(unit(x.normal), n) >= 0.99985 && Math.abs(dot(sub(at, x.center), unit(x.normal))) <= 0.05);
      const why = !planes.length ? "it has no planar face" : !fits.length ? "no planar face of it faces that way through that point" : fits.every((x) => x.area < need * 0.9999) ? `the face is ${mm(Math.max(...fits.map((x) => x.area)))} mm², the grid ${mm(need)} mm²` : null;
      if (why) out.push(ctx.finding({ rule: "taxel-off-face", severity: "error", body: body.id, world: at, message: `the tactile skin ${skin.id} lies off its face on ${body.name}: ${why}`, data: { skin: skin.id, at: [...skin.at], normal: [...skin.normal], gridArea: need } }));
    }
    return out;
  },
});

registerDesignCheck("symmetry", {
  needs: () => ({ symmetry: true }),
  limits: [
    "the plane passes through the centre of the body's box in its own frame",
    "the difference is a volume spread over the body's surface (its mean depth); a large local change can hide in a large body",
  ],
  run(ctx) {
    const tol = ctx.check.tolerance ?? 0.05;
    return ctx.geometry.symmetry
      .filter((m) => m.check === ctx.check.id && m.area > 0 && m.difference / m.area > tol)
      .map((m) => {
        const body = ctx.geometry.bodies.find((b) => b.id === m.body)!;
        return ctx.finding({
          rule: "asymmetric", severity: "error", body: m.body, world: m.at ?? mid(body.bounds),
          message: `${body.name} is not symmetric about its ${ctx.check.plane ?? "yz"} plane: its mirror image differs by ${mm(m.difference, 3)} mm³ (a mean depth of ${mm(m.difference / m.area, 4)} mm, more than ${mm(tol, 4)} mm)`,
          data: { difference: m.difference, depth: m.difference / m.area, plane: { origin: m.origin, normal: m.normal } },
        });
      });
  },
});

// ── manufacturability: can this machine make each part (docs/formats.md § manufacturability checks) ──────────────

/**
 * The limits a manufacturability check judges by: the device definition's `process.<name>` (`options.device`, a ref
 * the caller read), with the check's own `options.limits` over it key by key. A check never holds a number of its own,
 * so a check that names neither cannot run.
 */
function processLimitsOf(ctx: CheckContext, process: "print" | "mill"): Record<string, unknown> {
  const o = ctx.check.options ?? {};
  const inline = o.limits && typeof o.limits === "object" && !Array.isArray(o.limits) ? (o.limits as Record<string, unknown>) : null;
  let fromDevice: Record<string, unknown> | null = null;
  if (o.device !== undefined) {
    if (typeof o.device !== "string" || !o.device.trim()) throw new Error("options.device is a ref to a device definition (definition.tsx)");
    const read = ctx.devices[o.device];
    if (!read) throw new Error(`the device ${o.device} was not read here: the caller reads the definitions a check names before the check runs`);
    if ("error" in read) throw new Error(`the device ${o.device} could not be read: ${read.error}`);
    fromDevice = processLimits({ process: read.process }, process);
    if (!fromDevice && !inline) throw new Error(`${o.device} declares no ${process} limits (process.${process} in its definition)`);
  }
  if (!fromDevice && !inline) throw new Error(`a ${ctx.check.kind} check names its limits: options.device (a ref to a definition.tsx with process.${process}) or options.limits`);
  return { ...(fromDevice ?? {}), ...(inline ?? {}) };
}

/** A DFM report of one body as design-check findings: each failing place an error, each check it could not judge a warning. */
function dfmFindings(ctx: CheckContext, body: CheckBody, report: DfmReport): RawFinding[] {
  const out: RawFinding[] = [];
  for (const f of report.findings) {
    if (f.status === "pass") continue;
    const base = { value: f.value, limit: f.limit, unit: f.unit, status: f.status };
    if (f.status === "unknown") {
      // Not judged is not passed: the check warns, and says why.
      out.push(ctx.finding({ rule: f.check, severity: "warning", body: body.id, message: `${body.name}: ${f.check} was not judged: ${f.message}`, data: base }));
      continue;
    }
    // One finding per place, in its own words. A place with no point (the part's material) is the whole part's: it
    // has no world point, so an accept of its body and rule covers it.
    const places: DfmWhere[] = f.where.length ? f.where : [{}];
    for (const w of places) {
      const { part: _part, body: _body, faces, at, message, ...measures } = w;
      out.push(ctx.finding({
        rule: f.check, severity: "error", body: body.id,
        ...(Array.isArray(at) && at.length === 3 ? { world: at as Vec3 } : {}),
        message: `${body.name}: ${typeof message === "string" ? message : f.message}`,
        data: { ...base, ...(faces ? { faces } : {}), ...measures },
      }));
    }
  }
  return out;
}

/**
 * Whether a made body is the printability check's to judge: a body whose engineering names a process that is not
 * printing (a waterjet plate in a printed assembly) is not. A body that names no process is judged. The mill check
 * judges every made body.
 */
const madeBy = (body: CheckBody, process: "print" | "mill") =>
  process === "mill" || !body.process || body.process === "other" || body.process === "manual" || /-printing$/.test(body.process);

/** The tessellation of each made body a manufacturability check reads; a body the kernel sent none for stops the check. */
function meshesOf(ctx: CheckContext, process: "print" | "mill"): { body: CheckBody; mesh: CheckMesh }[] {
  const meshes = ctx.geometry.meshes;
  if (!meshes) throw new Error("the kernel sent no tessellation of the bodies");
  return ctx.bodies.filter((b) => isMadeBody(b) && madeBy(b, process)).map((body) => {
    const mesh = meshes.find((m) => m.body === body.id);
    if (!mesh) throw new Error(`the kernel sent no tessellation of ${body.name}`);
    return { body, mesh };
  });
}

const dfmBody = (m: CheckMesh) => ({ body: m.body, positions: m.positions, indices: m.indices, ...(m.faceGroups ? { faceGroups: m.faceGroups } : {}) });

/**
 * A made part as its own file has it: a part's print orientation and its setups are its file's, not the way an
 * assembly turns it. `judge` gets the mesh in the body's own frame; each place its report names goes back to model space.
 */
function inOwnFrame(body: CheckBody, mesh: CheckMesh, judge: (local: ReturnType<typeof dfmBody>) => DfmReport): DfmReport {
  const local = { ...dfmBody(mesh), positions: new Float64Array(mesh.positions.length) };
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = toLocal(body.frame, [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]);
    local.positions[i] = p[0]; local.positions[i + 1] = p[1]; local.positions[i + 2] = p[2];
  }
  const report = judge(local);
  for (const f of report.findings) for (const w of f.where) if (Array.isArray(w.at) && w.at.length === 3) w.at = toWorld(body.frame, w.at as Vec3);
  return report;
}

registerDesignCheck("printability", {
  needs: () => ({ meshes: true }),
  limits: [
    "each made part is checked on its own, in its own frame (a part placed in an assembly is printed as it lies in its part file, not as the assembly turns it): Z is the build axis and its lowest point is on the bed; no orientation is searched",
    "a part whose engineering names a process that is not printing (a waterjet plate, a machined part) is not judged: its own process's check judges it",
    "the checks are the build volume, a closed surface, overhangs flatter than the profile's support threshold, bridges (only where the device declares a measured max_bridge_mm), walls thinner than min_wall_mm and vertical holes under min_hole_mm; a limit the device does not declare is not judged, and warns",
    "a slicer's dry run (supports, time, its own warnings) is fab_slice's, not this check's",
  ],
  run(ctx) {
    const limits = processLimitsOf(ctx, "print");
    return meshesOf(ctx, "print").flatMap(({ body, mesh }) => dfmFindings(ctx, body, inOwnFrame(body, mesh, (local) => printChecks({ part: body.name, bodies: [local] }, limits))));
  },
});

registerDesignCheck("mill", {
  needs: () => ({ meshes: true }),
  limits: [
    "each made part is checked on its own, in its own frame (a part placed in an assembly is judged as it lies in its part file, not as the assembly turns it)",
    "the setups are approach directions in that frame: options.setups, else the part's engineering.make.setups, else the six sides of the part, of which the fewest that reach every face are chosen (those that fit the travel first, then the flattest); each face is judged from the first setup that reaches it, and a finding names it",
    "the checks are the travel (a setup may turn the part 90° on the table), a closed surface, faces no setup reaches, inside corners along a spindle axis tighter than the smallest tool's radius (options.tools: diameters in mm), each milled floor's depth in diameters of the largest tool no wider than it, each round hole up to the device's max_drill_mm as drilled (no corner or end-mill depth; its depth in its own diameters), walls thinner than min_wall_mm, and the part's material (engineering.material, by its id or its family in the materials tables along the document's folder, the shipped table read after them) against the device's materials",
    "a wall's depth is not judged, only a floor's; residual stock and toolpaths are fab_cam's",
  ],
  run(ctx) {
    const limits = processLimitsOf(ctx, "mill");
    const o = ctx.check.options ?? {};
    const tools = (Array.isArray(o.tools) ? o.tools : []).map((t) => (typeof t === "number" ? { diameter_mm: t } : (t as { diameter_mm: number })));
    const declared = (s: unknown) => (Array.isArray(s) && s.length && s.every((d) => Array.isArray(d) && d.length === 3 && d.every((x) => typeof x === "number" && Number.isFinite(x)) && Math.hypot(...(d as number[])) > 0) ? (s as Vec3[]) : null);
    if (o.setups !== undefined && !declared(o.setups)) throw new Error("options.setups is a list of directions [x, y, z] in the part's frame (the spindle axis of each setup)");
    const chosen: Record<string, unknown> = {};
    const out = meshesOf(ctx, "mill").flatMap(({ body, mesh }) => {
      const setups = declared(o.setups) ?? declared(body.engineering?.make?.setups);
      const setup = { tools, ...(setups ? { setups } : {}), ...(typeof o.stockTopZ === "number" ? { stock_top_z: o.stockTopZ } : {}) };
      // Its family comes from the tables along the document's folder first, as its mass does; the shipped table is read after.
      const id = body.engineering?.material;
      const row = id ? findMaterial(id, ctx.materials ?? []) : null;
      const material = id ? { id, ...(row?.family ? { family: row.family } : {}) } : undefined;
      const report = inOwnFrame(body, mesh, (local) => millChecks({ part: body.name, bodies: [local], ...(material ? { material } : {}) }, setup, limits));
      chosen[body.name] = report.findings.find((f) => f.check === "mill.setups")?.where ?? [];
      return dfmFindings(ctx, body, report);
    });
    // The setups each part is judged in, passed or not.
    ctx.result({ setups: chosen });
    return out;
  },
});

// ── the logistics kinds (docs/formats.md § logistics): data checks over the bodies, the items and the steps ─────

/**
 * The parts of a document as the logistics checks read them: every body (fastener pieces too) but a reference body
 * (`process: "reference"`: a fit proxy, stated elsewhere), and every `<item>`. A placed file whose placement the
 * document states nothing of is priced by what the placed file states of itself ({@link placedLines}).
 */
export function logisticsLines(doc: ThreeDDocument, bodies: readonly CheckBody[], placed: PlacedDocuments = {}): LogisticsLine[] {
  const lines: LogisticsLine[] = [];
  const shown = reportedIds(bodies);
  for (const b of bodies) {
    if (b.process === "reference") continue;
    const placement = doc.features[b.id];
    if (placement?.type === "externalPart" && placedFile(placed, placement)) {
      const inner = placedLines(placedFile(placed, placement)!, placed, dirOf(placement.path ?? placement.fileName ?? ""));
      if (inner.length === 1 && inner[0]!.qty === 1 && !inner[0]!.sub) {
        // A placed file of one part: the placement is that part, and what it states here says more of it.
        lines.push({ ...inner[0]!, id: b.id, name: b.name, ...(b.engineering ? { data: { ...inner[0]!.data, ...b.engineering } } : {}) });
        continue;
      }
      // A placed file of several parts is its parts only when the placement states nothing of itself: a statement
      // here (Cam-001's "Ears, a pair") is the line, as the doc comment above says.
      if (inner.length && !b.engineering) {
        lines.push(...inner.map((l) => ({ ...l, id: `${b.id}/${l.id}` })));
        continue;
      }
    }
    const eng = b.engineering ?? {};
    lines.push({ id: shown.get(b.id)!, name: b.name, ...(b.partNumber ? { partNumber: b.partNumber } : {}), qty: 1, kind: isPiece(b) ? "piece" : "body", made: isPiece(b) ? false : eng.process ? eng.process !== "purchased" : null, data: eng });
  }
  lines.push(...itemLines(doc, ""));
  return lines;
}

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** `rel` read from the folder `dir`, both relative to the first document's folder. */
const joined = (dir: string, rel: string) => {
  const out: string[] = [];
  for (const p of (dir ? `${dir}/${rel}` : rel).split("/")) {
    if (p === "" || p === ".") continue;
    if (p === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
};

/** A document's `<item>`s as lines; an item's `ref` is read from the folder `dir`. */
function itemLines(doc: ThreeDDocument, dir: string): LogisticsLine[] {
  return (doc.items ?? []).map((it) => {
    const eng = rebasedEngineering(it.engineering ?? {}, dir);
    return {
      id: it.id, name: it.name, ...(eng.partNumber ? { partNumber: eng.partNumber } : {}), qty: it.qty ?? 1, ...(it.unit ? { unit: it.unit } : {}), kind: "item" as const,
      made: it.ref ? true : eng.process ? eng.process !== "purchased" : null, ...(it.ref ? { sub: true, ref: dir ? joined(dir, it.ref) : it.ref } : {}), data: eng,
    };
  });
}

/**
 * WHAT A PLACED FILE STATES OF ITSELF, read from its code with no rebuild: each `<body engineering>` (but a reference
 * body), the pieces of its fastener stacks, the files it places in turn (by the same rule) and its `<item>`s. Each
 * statement is one part: a `<body>` that names a code part making several bodies is one line, and a body the file
 * states nothing of is no line (only its rebuild knows that it is there).
 */
function placedLines(doc: ThreeDDocument, placed: PlacedDocuments, dir: string, depth = 0): LogisticsLine[] {
  if (depth > 8) return [];
  const lines: LogisticsLine[] = [];
  for (const [id, meta] of Object.entries(doc.bodyMeta ?? {})) {
    if (!meta.engineering || meta.engineering.process === "reference") continue;
    const eng = rebasedEngineering(meta.engineering, dir);
    lines.push({ id, name: meta.name ?? id, ...(eng.partNumber ? { partNumber: eng.partNumber } : {}), qty: 1, kind: "body", made: eng.process ? eng.process !== "purchased" : null, data: eng });
  }
  for (const s of fastenerSpecs(doc.fasteners).specs)
    for (const piece of s.pieces)
      if (!doc.bodyMeta?.[piece.id]?.engineering) {
        const { partNumber, engineering } = fastenerPieceData(doc, s.stack, piece);
        lines.push({ id: piece.id, name: piece.designation, partNumber, qty: 1, kind: "piece", made: false, data: rebasedEngineering(engineering, dir) });
      }
  for (const f of Object.values(doc.features)) {
    if (f.type !== "externalPart" || f.suppressed || doc.bodyMeta?.[f.id]?.engineering) continue;
    const inner = placedFile(placed, f);
    if (inner) lines.push(...placedLines(inner, placed, joined(dir, dirOf(f.path ?? f.fileName ?? "")), depth + 1).map((l) => ({ ...l, id: `${f.id}/${l.id}` })));
  }
  lines.push(...itemLines(doc, dir));
  return lines;
}
/** A selector (an id, a name or a part number; `*` matches any text) against a line, as `selects` reads a body. */
const selectsLine = (selector: string, line: LogisticsLine) => selects(selector, line);
/**
 * The `<body id>` entries (`bodyMeta`) that name no feature, body, stack piece or placed body of the document. With no
 * rebuilt body there is nothing to compare with, so none is named.
 */
function orphanBodyMeta(doc: ThreeDDocument, bodies: readonly CheckBody[]): string[] {
  if (!bodies.length) return [];
  const known = new Set<string>([...Object.keys(doc.features ?? {}), ...bodies.flatMap((b) => [b.id, b.declared, ...(b.placedIds ?? [])])]);
  const groups = new Set([...known].flatMap((id) => id.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  return Object.keys(doc.bodyMeta ?? {}).filter((id) => !known.has(id) && !groups.has(id));
}

/** The lines a logistics check reads: those its `bodies` name, else all. */
const checkedLines = (ctx: CheckContext): LogisticsLine[] => {
  const all = partLines(ctx.doc, ctx.geometry, ctx.placed);
  return ctx.check.bodies?.length ? all.filter((l) => ctx.check.bodies!.some((s) => selectsLine(s, l))) : all;
};
/** A warning for each material the lines name that no materials table has a row of, with the parts that name it. */
function unknownMaterials(lines: readonly LogisticsLine[], tables: readonly EngineeringMaterial[]): RawFinding[] {
  const unknown = new Map<string, LogisticsLine[]>();
  for (const l of lines) {
    const material = (l.data as PartEngineering).material?.trim();
    if (material && !findMaterial(material, tables)) unknown.set(material, [...(unknown.get(material) ?? []), l]);
  }
  return [...unknown].map(([material, named]) => ({
    rule: "unknown-material",
    severity: "warning" as const,
    message: `the material ${material} (${named.slice(0, 5).map((l) => l.name).join(", ")}${named.length > 5 ? ", …" : ""}) is not a row of any materials table: add it to materials/<name>.csv in the document's folder or a folder above it`,
    body: { id: named[0]!.id, name: named[0]!.name, ...(named[0]!.partNumber ? { partNumber: named[0]!.partNumber } : {}) },
    data: { facet: "process", material, lines: named.map((l) => l.id) },
  }));
}

/**
 * The rods of a document (and of the files it places) as bill of materials lines: a rod makes no solid body, so no
 * body line lists it. A line counts the rod's strands and says its material, one strand's length and what each end is
 * held on, and how (a port's own hold, else the end's `hold`, else solder). Only the roll-up reads these lines, not the
 * sourcing checks: a rod with no price stays unpriced (never zero), and a rod's price is stated like a body's, in
 * `<body id engineering>`. A placement's `ends` hold a placed file's rod where the file does not.
 */
export function rodLines(doc: ThreeDDocument, placed: PlacedDocuments = {}, prefix = "", ends: Record<string, { from?: RodEnd; to?: RodEnd }> = {}, depth = 0): LogisticsLine[] {
  if (depth > 8) return [];
  const lines: LogisticsLine[] = [];
  const held = (end: RodEnd | undefined): { kind: string; on: string } | undefined => {
    if (!end || (!end.port && !end.body)) return undefined;
    const port = end.port ? (doc.ports ?? []).find((p) => p.id === end.port) : undefined;
    return { kind: port?.hold ?? end.hold ?? "solder", on: (end.port ?? end.body)! };
  };
  for (const f of Object.values(doc.features)) {
    if (f.type === "rod" && !f.suppressed) {
      const strands = f.strands?.length ? f.strands : f.points ? [f.points] : [];
      const first = strands[0];
      const length = f.length ?? (first ? first.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - first[i]![0], p[1] - first[i]![1], p[2] - first[i]![2]), 0) : undefined);
      const from = held(ends[f.id]?.from ?? f.from), to = held(ends[f.id]?.to ?? f.to);
      const eng = doc.bodyMeta?.[f.id]?.engineering ?? {};
      const rod: RodLine = { ...(f.material ? { material: f.material } : {}), ...(length ? { length: Math.round(length * 100) / 100 } : {}), strands: Math.max(strands.length, 1), ...(from ? { from } : {}), ...(to ? { to } : {}) };
      lines.push({ id: `${prefix}${f.id}`, name: f.name ?? f.id, ...(eng.partNumber ? { partNumber: eng.partNumber } : {}), qty: rod.strands, kind: "rod", made: eng.process ? eng.process !== "purchased" : null, rod, data: eng });
    } else if (f.type === "externalPart" && !f.suppressed) {
      const inner = placedFile(placed, f);
      if (inner) lines.push(...rodLines(inner, placed, `${prefix}${f.id}/`, f.ends ?? {}, depth + 1));
    }
  }
  return lines;
}

/** The roll-up of a document at its cost check's quantities (default [1]). */
function documentRollUp(doc: ThreeDDocument, geometry: CheckGeometry, placed: PlacedDocuments): RollUp {
  const cost = (doc.checks ?? []).find((c) => c.kind === "cost");
  const quantities = Array.isArray(cost?.options?.quantities) ? (cost!.options!.quantities as number[]) : [1];
  return rollUp([...partLines(doc, geometry, placed), ...rodLines(doc, placed)], { quantities, steps: doc.assemblySteps ?? [] });
}
/** The parts the logistics checks read: the built bodies' lines, or with no build what the code states of its parts. */
const partLines = (doc: ThreeDDocument, geometry: CheckGeometry, placed: PlacedDocuments): LogisticsLine[] =>
  geometry.unbuilt !== undefined ? placedLines(doc, placed, "") : logisticsLines(doc, geometry.bodies, placed);

const LOGISTICS_LIMITS: Record<string, string> = {
  sourcing: "two parts under one part number are compared by their engineering fields, not by their shape; it reads what the design states; whether a supplier still sells the part at that price is the live check's, which reads the suppliers' catalogs",
  process: "a device's DFM limits are judged by the printability and mill checks; this one asks only that one covers each part made on a device that declares them",
  assembly: "the order of the steps is not simulated: a part put in after the part that hides it is not caught",
  inspection: "a critical dimension is not compared with the model; it is the inspector's",
  compliance: "a statement is read as it is written; no certificate is fetched",
  shipping: "an HS code is not checked against the tariff",
  lifecycle: "a status is as old as its date; the live check reads the catalogs",
  chemicals: "a statement is read as it is written: the containment is compared with the liquid on hand, not with a code's share of it; no exhaust is measured and no interlock is tried",
  cost: "a made part's material is in its rate unless it states its stock (make.stock); nothing converts currencies; a design an <item> names is priced by a check that reads that design's file, not here; a placed file the assembly states nothing of is priced by what its code states of itself (each <body engineering>, fastener and <item>), not by its rebuild: a body it states nothing of is not counted",
};
for (const kind of LOGISTICS_KINDS)
  registerDesignCheck(kind, {
    needs: () => ({}),
    limits: [LOGISTICS_LIMITS[kind]!],
    run(ctx) {
      const lines = checkedLines(ctx);
      const named = new Map(lines.map((l) => [l.id, l]));
      const dfmChecks = (ctx.doc.checks ?? []).filter((c) => c.kind === DFM_KIND.print || c.kind === DFM_KIND.mill);
      const rollup = kind === "cost" ? documentRollUp(ctx.doc, ctx.geometry, ctx.placed) : null;
      const found = logisticsFindings(kind, {
        options: ctx.check.options ?? {},
        lines,
        steps: ctx.doc.assemblySteps ?? [],
        stacks: (ctx.doc.fasteners ?? []).map((f) => ({ id: f.id, ...(f.torque !== undefined ? { torque: f.torque } : {}) })),
        selects: selectsLine,
        devices: Object.fromEntries(Object.entries(ctx.devices).filter(([, d]) => !("error" in d))),
        dfm: (line, proc) => dfmChecks.some((c) => c.kind === DFM_KIND[proc] && (!c.bodies?.length || c.bodies.some((s) => selectsLine(s, line)))),
        products: ctx.doc.products ?? [],
        rollup,
      });
      // The product as sold is named by its id, as a part is.
      for (const p of ctx.doc.products ?? []) named.set(p.id, { id: p.id, name: p.name, ...(p.partNumber ? { partNumber: p.partNumber } : {}), qty: 1, kind: "item", made: false, data: {} });
      // A roll-up line of fastener pieces is named by its part number (`mergeLines`), a stock by `<part>/stock`.
      for (const l of [...(rollup?.lines ?? []), ...stockLines(lines)]) if (!named.has(l.id)) named.set(l.id, { ...l, kind: "piece", made: false, data: {} });
      // A line of a body is named by the body's id in the document; the rebuild's goes beside it, as in every finding.
      const rebuildOf = new Map([...reportedIds(ctx.geometry.bodies)].map(([rebuild, shown]) => [shown, rebuild]));
      const out: RawFinding[] = found.map((f) => {
        const line = f.line ? named.get(f.line) : undefined;
        const rebuildId = line && rebuildOf.get(line.id) !== line.id ? rebuildOf.get(line.id) : undefined;
        // A logistics finding names its part and has no place.
        const body: FindingBody | undefined = line ? { id: line.id, ...(rebuildId ? { rebuildId } : {}), name: line.name, ...(line.partNumber ? { partNumber: line.partNumber } : {}) } : f.line ? { id: f.line, name: f.line } : undefined;
        return { rule: f.rule, severity: f.severity, message: f.message, ...(body ? { body } : {}), data: f.data };
      });
      // What a part is made of is the process check's: a grade no table has is a part with no mass and no density.
      if (kind === "process" && ctx.materials) out.push(...unknownMaterials(lines, ctx.materials));
      // A `<library match>` no piece fits is read by nothing, and its pieces then show only `no-supplier`.
      if (kind === "sourcing")
        for (const id of orphanBodyMeta(ctx.doc, ctx.geometry.bodies))
          out.push({ rule: "body-orphan", severity: "warning", message: `<body id="${id}"> states data for an id no feature or body of this document has: it joins no body, and no check names it` });
      if (kind === "sourcing")
        for (const l of unusedLibraryLines(ctx.doc))
          out.push({ rule: "library-unused", severity: "warning", message: `<library id="${l.id}"> matches no fastener piece of this document (match "${l.match}"): its data is read by nothing; a piece's designation is its standard and size ("ISO 4762 M5×20"), with its stack's grade after it` });
      return out;
    },
  });

// ── tolerances: what each size allows, fits, stack-ups (docs/engineering.md § tolerances) ─────────────────────────

/** Whether a document states any tolerance or geometric tolerance: then the default plan reads them. */
function declaresTolerances(doc: ThreeDDocument): boolean {
  return (doc.annotations ?? []).some((a) => a.type === "featureControlFrame" || a.type === "datumFeature" || ((a.type === "linearDimension" || a.type === "radialDimension") && !!a.tolerance))
    || Object.values(doc.parameters ?? {}).some((p) => !!p.tolerance)
    || Object.values(doc.features ?? {}).some((f) => f.type === "hole" && !!f.tolerance);
}

/** A size a check names, read from the document: a dimension measured where its anchors were recorded. */
function toleranced(doc: ThreeDDocument, ref: string) {
  return resolveToleranced(doc as Parameters<typeof resolveToleranced>[0], ref, (a) => ({
    value: measureAnnotation(a as Annotation),
    at: annotationAnchorPoint(a as Annotation),
  }));
}

const where = (t: Toleranced): Pick<RawFinding, "world"> => (t.at ? { world: t.at } : {});

registerDesignCheck("tolerances", {
  needs: () => ({}),
  limits: [
    "a tolerance is read as written: an ISO 286 class computed from the fundamental deviation and grade tables, an ISO 2768-1 or ISO 492 class from its table (the shipped standards tables), at the size the dimension measures where its anchors were recorded",
    "a geometric tolerance frame is held to a subset both ISO 1101 and ASME Y14.5 agree on: form takes no datum, orientation and runout need one, a Ø zone only where an axis is controlled, MMC and LMC only on a feature of size, every datum it names declared once",
    "whether the frame's feature can be made, measured or inspected to it is not judged; basic dimensions that locate a position zone are not traced",
  ],
  run(ctx) {
    const out: RawFinding[] = [];
    const doc = ctx.doc;
    const tolerancedOf: { ref: string; tol: DimensionTolerance }[] = [
      ...(doc.annotations ?? []).flatMap((a) => ((a.type === "linearDimension" || a.type === "radialDimension") && a.tolerance ? [{ ref: a.id, tol: a.tolerance }] : [])),
      ...Object.values(doc.parameters ?? {}).flatMap((p) => (p.tolerance ? [{ ref: p.name, tol: p.tolerance }] : [])),
      ...Object.entries(doc.features ?? {}).flatMap(([id, f]) => (f.type === "hole" && f.tolerance ? [{ ref: id, tol: f.tolerance }] : [])),
    ];
    for (const { ref, tol } of tolerancedOf) {
      const t = toleranced(doc, ref);
      if ("error" in t) { out.push(ctx.finding({ rule: "unreadable-size", severity: "error", message: t.error, data: { ref } })); continue; }
      const l = toleranceLimits(t.nominal, tol);
      if ("error" in l) out.push(ctx.finding({ rule: tol.class ? "unknown-class" : "bad-tolerance", severity: "error", ...where(t), message: `${ref} (${t.nominal} mm): ${l.error}`, data: { ref, tolerance: tol } }));
    }
    const datums = (doc.annotations ?? []).filter((a): a is DatumFeature => a.type === "datumFeature");
    const letters = new Set<string>();
    for (const d of datums) {
      if (letters.has(d.letter)) out.push(ctx.finding({ rule: "duplicate-datum", severity: "error", world: anchorPoint(d.anchor), message: `datum ${d.letter} is declared twice (${d.id})`, data: { ref: d.id } }));
      letters.add(d.letter);
    }
    const frames = (doc.annotations ?? []).filter((a): a is FeatureControlFrame => a.type === "featureControlFrame");
    for (const f of frames)
      for (const p of controlFrameProblems(f, letters))
        out.push(ctx.finding({ rule: p.rule, severity: p.severity, world: anchorPoint(f.anchor), message: p.message, data: { ref: f.id, frame: controlFrameText(f) } }));
    if (frames.length)
      for (const s of doc.drawings ?? [])
        if (!s.title?.standard?.trim())
          out.push(ctx.finding({ rule: "no-standard", severity: "warning", message: `the sheet ${s.id} draws ${frames.length} geometric tolerance frame${frames.length > 1 ? "s" : ""} and names no standard (title.standard: "ISO 1101:2017" or "ASME Y14.5-2018")`, data: { sheet: s.id } }));
    ctx.result({ tolerances: tolerancedOf.length, frames: frames.length, datums: [...letters] });
    return out;
  },
});

/** A size's limits for a check, or a finding that says why it has none. */
function limitsFor(ctx: CheckContext, ref: string | undefined, role: string, out: RawFinding[]): { t: Toleranced; l: ToleranceLimits } | null {
  if (!ref?.trim()) { out.push(ctx.finding({ rule: "incomplete-check", severity: "error", message: `a ${ctx.check.kind} check names its ${role}` })); return null; }
  const t = toleranced(ctx.doc, ref);
  if ("error" in t) { out.push(ctx.finding({ rule: "unknown-size", severity: "error", message: `${role} ${ref}: ${t.error}`, data: { ref } })); return null; }
  if (!t.tolerance) { out.push(ctx.finding({ rule: "no-tolerance", severity: "error", ...where(t), message: `${role} ${ref} (${t.nominal} mm) has no tolerance: give it upper and lower, a class or basic`, data: { ref } })); return null; }
  const l = toleranceLimits(t.nominal, t.tolerance);
  if ("error" in l) { out.push(ctx.finding({ rule: "unknown-class", severity: "error", ...where(t), message: `${role} ${ref}: ${l.error}`, data: { ref } })); return null; }
  return { t, l };
}

interface FitData { hole: { nominal: number; min: number }; shaft: { nominal: number; max: number } }

/**
 * The most space a press fit's two bodies may share, for the box of what they share: a ring of the shaft's diameter D,
 * as thick as half the fit's largest interference δ (shaft max − hole min), as long as the box along the fit's axis.
 * The axis is the box's extent least like D (the other two span the ring). A quarter more holds a size drawn at the end
 * of its band and a ring the box overstates. Null where the fit has no interference to share.
 */
function fitVolume(fit: FitData): (bounds: { min: number[]; max: number[] }) => number | null {
  const d = fit.shaft.nominal, delta = fit.shaft.max - fit.hole.min;
  return (b) => {
    if (!(d > 0) || !(delta > 0)) return null;
    const along = [0, 1, 2].map((i) => Math.abs(b.max[i]! - b.min[i]!)).sort((x, y) => Math.abs(y - d) - Math.abs(x - d))[0]!;
    return 1.25 * Math.PI * d * (delta / 2) * along;
  };
}

/** A fit side of a document (`hole` or `shaft`) as its limits: null where the reference names no size it can read. */
function fitSideOf(doc: ThreeDDocument, ref: string | undefined): { nominal: number; min: number; max: number } | null {
  if (!ref?.trim()) return null;
  const t = toleranced(doc, ref);
  if ("error" in t || t.radius || !t.tolerance) return null;
  const l = toleranceLimits(t.nominal, t.tolerance);
  return "error" in l ? null : { nominal: l.nominal, min: l.min, max: l.max };
}

/**
 * The fits a placed file declares that hold as an interference or transition fit, with their pair named where the file
 * is placed (`<placement>/<selector>`), so what makes the file pass alone covers its clash where it is placed (CORE-61).
 * A placed fit is read in its own file, at its own tolerances. A side that does not read, or a clearance fit, covers
 * nothing: the clash stands.
 */
function placedFits(doc: ThreeDDocument, placed: PlacedDocuments): { id: string; pair: [string, string]; fit: FitData }[] {
  const out: { id: string; pair: [string, string]; fit: FitData }[] = [];
  for (const f of Object.values(doc.features ?? {})) {
    if (f.type !== "externalPart" || f.suppressed) continue;
    const file = placedFile(placed, f);
    for (const c of file?.checks ?? []) {
      if (c.kind !== "fit" || c.pair?.length !== 2) continue;
      const hole = fitSideOf(file!, c.hole), shaft = fitSideOf(file!, c.shaft);
      if (!hole || !shaft) continue;
      const kind = fitOf(hole, shaft).kind;
      if (kind !== "interference" && kind !== "transition") continue;
      out.push({ id: `${f.id}/${c.id}`, pair: [`${f.id}/${c.pair[0]}`, `${f.id}/${c.pair[1]}`], fit: { hole, shaft } });
    }
  }
  return out;
}

registerDesignCheck("fit", {
  needs: () => ({}),
  limits: [
    "the fit is read from the two tolerances on paper (each size anywhere in its band), not from the modelled geometry",
    "a fit is on diameters: a radius dimension is refused; a hole and a shaft of different nominal sizes (a Ø9.98 seat on a Ø10 ball, a groove on an O-ring) are compared at their own sizes",
    "with `pair`, an interference or transition fit that holds covers the clash of the two bodies it names in the interference check, when they share no more than a ring of the shaft's diameter as thick as half the fit's largest interference (and a quarter more) along the shared region: a body placed wrongly by more than the fit stays a clash. A placed file's fit covers its own two bodies where it is placed too, as `<placement>/<check id>` (CORE-61)",
    "temperature, surface finish and the press force of an interference are not computed",
  ],
  run(ctx) {
    const out: RawFinding[] = [];
    const c = ctx.check;
    const hole = limitsFor(ctx, c.hole, "the hole", out), shaft = limitsFor(ctx, c.shaft, "the shaft", out);
    if (!c.intent) out.push(ctx.finding({ rule: "incomplete-check", severity: "error", message: "a fit check names its intent: clearance, transition or interference" }));
    if (!hole || !shaft) return out;
    for (const s of [hole, shaft])
      if (s.t.radius) out.push(ctx.finding({ rule: "radius-not-diameter", severity: "error", ...where(s.t), message: `${s.t.ref} is a radius; a fit is between diameters` }));
    const fit = fitOf(hole.l, shaft.l);
    // A fit's name (H7/g6) is of one nominal size.
    const name = hole.l.class && shaft.l.class && Math.abs(hole.l.nominal - shaft.l.nominal) <= 1e-9 ? `${hole.l.class}/${shaft.l.class}` : undefined;
    const data = {
      ...(name ? { fit: name } : {}), kind: fit.kind, intent: c.intent ?? null,
      hole: { ref: hole.t.ref, nominal: hole.l.nominal, min: round6(hole.l.min), max: round6(hole.l.max), ...(hole.l.class ? { class: hole.l.class } : {}), ...(hole.l.source ? { source: hole.l.source } : {}) },
      shaft: { ref: shaft.t.ref, nominal: shaft.l.nominal, min: round6(shaft.l.min), max: round6(shaft.l.max), ...(shaft.l.class ? { class: shaft.l.class } : {}), ...(shaft.l.source ? { source: shaft.l.source } : {}) },
      minClearance: fit.minClearance, maxClearance: fit.maxClearance,
    };
    ctx.result(data);
    if (c.intent && fit.kind !== c.intent)
      out.push(ctx.finding({
        rule: "wrong-fit", severity: "error", ...where(hole.t), data,
        message: `${hole.t.ref} ${name ?? ""} on ${shaft.t.ref} is a${fit.kind === "interference" ? "n" : ""} ${fit.kind} fit (clearance ${mm(fit.minClearance * 1000, 1)} to ${mm(fit.maxClearance * 1000, 1)} µm); the design intends ${c.intent}`.replace("  ", " "),
      }));
    return out;
  },
});

registerDesignCheck("stackup", {
  needs: () => ({}),
  limits: [
    "a one-dimensional chain: each size moves the closing dimension by its sensitivity (+1, -1, or the coefficient written); angles and the variation of form are not in it",
    "a dimension is its value where its anchors were recorded; worst case puts every size at its worst end; RSS and Monte Carlo read each band as ±3σ of a normal distribution centred in the band (no shift of the mean)",
    "Monte Carlo is judged on its 0.135 % and 99.865 % quantiles, the ±3σ RSS assumes; a seeded generator gives the same samples on every surface",
  ],
  run(ctx) {
    const out: RawFinding[] = [];
    const c = ctx.check;
    if (!c.chain?.length) return [ctx.finding({ rule: "incomplete-check", severity: "error", message: "a stackup check names its chain: terms such as +pocket, -width" })];
    if (!c.limit || (c.limit.min === undefined && c.limit.max === undefined)) out.push(ctx.finding({ rule: "incomplete-check", severity: "error", message: "a stackup check names its limit: { min, max } of the closing dimension" }));
    const inputs: StackInput[] = [];
    let first: Vec3 | undefined;
    for (const term of c.chain) {
      const parsed = parseChainTerm(term);
      if (!parsed) { out.push(ctx.finding({ rule: "bad-term", severity: "error", message: `the chain term ${JSON.stringify(term)} is not +name, -name or -0.5*name` })); continue; }
      const t = toleranced(ctx.doc, parsed.ref);
      if ("error" in t) { out.push(ctx.finding({ rule: "unknown-size", severity: "error", message: `${term}: ${t.error}`, data: { ref: parsed.ref } })); continue; }
      first ??= t.at;
      let limits: ToleranceLimits;
      if (!t.tolerance) {
        out.push(ctx.finding({ rule: "no-tolerance", severity: "warning", ...where(t), message: `${parsed.ref} (${t.nominal} mm) has no tolerance: the stack reads it as exact`, data: { ref: parsed.ref } }));
        limits = { nominal: t.nominal, upper: 0, lower: 0, min: t.nominal, max: t.nominal };
      } else {
        const l = toleranceLimits(t.nominal, t.tolerance);
        if ("error" in l) { out.push(ctx.finding({ rule: "unknown-class", severity: "error", ...where(t), message: `${parsed.ref}: ${l.error}`, data: { ref: parsed.ref } })); continue; }
        limits = l;
      }
      inputs.push({ term, ref: parsed.ref, coefficient: parsed.coefficient, limits, of: t.of, ...(t.label ? { label: t.label } : {}) });
    }
    if (out.some((f) => f.severity === "error" && f.rule !== "incomplete-check")) return out;
    const r = stackup(inputs, { ...(c.limit ? { limit: c.limit } : {}), method: c.method ?? "worst-case", ...(c.samples !== undefined ? { samples: c.samples } : {}), ...(c.seed !== undefined ? { seed: c.seed } : {}) });
    ctx.result(r as unknown as Record<string, unknown>);
    if (c.limit && !r.within) {
      const lim = `${c.limit.min !== undefined ? mm(c.limit.min, 4) : "−∞"} to ${c.limit.max !== undefined ? mm(c.limit.max, 4) : "∞"} mm`;
      const top = [...r.contributors].sort((a, b) => b.worstCaseShare - a.worstCaseShare)[0];
      out.push(ctx.finding({
        rule: "over-limit", severity: "error", ...(first ? { world: first } : {}), data: r as unknown as Record<string, unknown>,
        message: `the closing dimension is ${mm(r.judged.min, 4)} to ${mm(r.judged.max, 4)} mm by ${r.method} (worst case ${mm(r.worstCase.min, 4)} to ${mm(r.worstCase.max, 4)}, RSS ${mm(r.rss.min, 4)} to ${mm(r.rss.max, 4)}); the limit is ${lim}${top ? `; the largest contributor is ${top.ref} (${mm(top.worstCaseShare * 100, 1)} % of the band)` : ""}`,
      }));
    }
    return out;
  },
});

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// ── the report ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The largest region an `<accept>` may cover: a share of its body's box, and a volume. */
export const ACCEPT_SHARE = 0.05;
export const ACCEPT_VOLUME = 1e5;

/**
 * WHAT NEEDS THE GEOMETRY KERNEL to check a document, each by name: a feature that makes or changes a body (a placed
 * file too: only its build says it is there), a fastener stack (its pieces are bodies), and a check of a kind that
 * measures (interference, holes, edges, printability …). Empty: the checks read only what the code states (the
 * logistics kinds, the tolerance kinds), and {@link checksWithoutGeometry} runs them with no kernel.
 */
export function geometryNeeds(doc: ThreeDDocument, plan: CheckPlan = planChecks(doc)): string[] {
  const out: string[] = [];
  for (const f of Object.values(doc.features))
    if (!f.suppressed && SOLID_FEATURE_TYPES.includes(f.type)) out.push(`the ${f.type} ${f.id}`);
  for (const s of doc.fasteners ?? []) out.push(`the fastener ${s.id}`);
  for (const c of plan.checks) {
    const needs = KINDS.get(c.kind)?.needs(c);
    if (needs && Object.values(needs).some((v) => v)) out.push(`the ${c.kind} check ${c.id}`);
  }
  return out;
}

const NO_GEOMETRY: CheckGeometry = { bodies: [], interference: null, holes: [], shafts: [], edges: [], faces: [], symmetry: [], stacks: [] };

/** A placed file a check's request left out of the build (`ui/model/placed-parts.ts` `LeftOutPlacement`). */
export interface NotMeasured {
  placement: string;
  name: string;
  file: string;
  format: string | null;
  /** A rod left out with the mesh it is held on. */
  heldOn?: { placement: string; name: string };
}

/**
 * `report` with a warning for each placed file its build left out (a mesh: no exact solid), so a check that measured
 * the rest is never read as having measured it. The roll-up does not need its geometry.
 */
export function withNotMeasured(report: CheckReport, notMeasured: readonly NotMeasured[] | undefined): CheckReport {
  if (!notMeasured?.length) return report;
  const findings: Finding[] = notMeasured.map((m) => ({
    check: "build",
    kind: "build",
    rule: "not-measured",
    severity: "warning",
    message: m.heldOn
      ? `${m.name} is held on ${m.heldOn.name}, which places ${m.file}: a ${m.format ?? "file of no known format"} is not an exact solid, so no check measured either`
      : `${m.name} places ${m.file}: a ${m.format ?? "file of no known format"} is not an exact solid, so no check measured it`,
    body: { id: m.placement, name: m.name },
    data: { file: m.file },
  }));
  return { ...report, findings: [...report.findings, ...findings], warnings: report.warnings + findings.length };
}

/**
 * The checks of a document that has no body and declares no check that measures, run with no kernel: the same
 * {@link runDesignChecks}, over no geometry. Null when {@link geometryNeeds} names anything: then a rebuild runs them.
 * The host, the command line and the 3D service each ask this first, so a roll-up of `<item>`s alone is one function
 * whether or not a kernel is there.
 */
export function checksWithoutGeometry(doc: ThreeDDocument, devices: CheckDevices = {}, placed: PlacedDocuments = {}, materials?: readonly EngineeringMaterial[], only: readonly string[] = []): CheckReport | null {
  // A body (a placed file's too) needs the kernel whatever checks run; with none, the chosen checks decide (`only`).
  if (geometryNeeds(doc, { checks: [], declared: false }).length) return null;
  const { doc: judged, plan } = chosenPlan(doc, only);
  if (geometryNeeds(judged, plan).length) return null;
  return runDesignChecks(judged, NO_GEOMETRY, plan, devices, placed, materials);
}

/**
 * The checks of a document whose build failed (`failure`, the kernel's words: out of memory, say), run with no kernel.
 * The bill of materials is the document's parts, not their geometry: the checks that measure nothing run (the logistics
 * kinds, the roll-up among them, over what the code states of its parts), each check that measures is skipped with the
 * failure, and the failure is an error of its own. So a design too large for the kernel still prices, and its report
 * still fails.
 */
export function checksWithoutBuild(doc: ThreeDDocument, failure: string, devices: CheckDevices = {}, placed: PlacedDocuments = {}, materials?: readonly EngineeringMaterial[], only: readonly string[] = []): CheckReport {
  const { doc: judged, plan } = chosenPlan(doc, only);
  const measures = (c: DesignCheck) => Object.values(KINDS.get(c.kind)?.needs(c) ?? {}).some(Boolean);
  const report = runDesignChecks(judged, { ...NO_GEOMETRY, unbuilt: failure }, { ...plan, checks: plan.checks.filter((c) => !measures(c)) }, devices, placed, materials);
  const ran = new Map(report.checks.map((c) => [c.id, c]));
  const skipped = (c: DesignCheck): CheckOutcome => ({ id: c.id, kind: c.kind, status: "skipped", reason: "not measured: the build failed", findings: 0, limits: KINDS.get(c.kind)?.limits ?? [] });
  const checks: CheckOutcome[] = [
    { id: "build", kind: "build", status: "failed", findings: 1, limits: [] },
    ...plan.checks.map((c) => ran.get(c.id) ?? skipped(c)),
  ];
  const build: Finding = { check: "build", kind: "build", rule: "build-failed", severity: "error", message: `the build failed, so no check measured the geometry: ${failure}`, data: { failure } };
  const errors = report.errors + 1;
  return { ...report, checks, findings: [build, ...report.findings], errors, problems: errors + checks.filter((c) => c.status === "skipped").length };
}

/**
 * Run the plan's checks over measured geometry. `plan` defaults to the document's; `devices` are the definitions its
 * checks name, as the caller read them ({@link checkDeviceRefs}); `placed`, the 3D documents it places
 * ({@link placedDocuments}); `options.raw`, the interference findings the accepts hide too ({@link CheckReport.raw}).
 */
export function runDesignChecks(doc: ThreeDDocument, geometry: CheckGeometry, plan: CheckPlan = planChecks(doc), devices: CheckDevices = {}, placed: PlacedDocuments = {}, materials?: readonly EngineeringMaterial[], options: { raw?: boolean } = {}): CheckReport {
  const specs = fastenerSpecs(doc.fasteners).specs;
  // An envelope's declared mounting holes are its holes: every check reads them where it reads the kernel's.
  const declared = geometry.bodies.flatMap(declaredHoles);
  if (declared.length) geometry = { ...geometry, holes: [...geometry.holes, ...declared] };
  const byId = new Map(geometry.bodies.map((b) => [b.id, b]));
  const shown = reportedIds(geometry.bodies);
  const ref = (b: string | FindingBody | undefined): FindingBody | undefined => {
    if (b === undefined || typeof b !== "string") return b;
    const body = byId.get(b);
    if (!body) return { id: b, name: b };
    const id = shown.get(body.id)!;
    return { id, ...(id !== body.id ? { rebuildId: body.id } : {}), name: body.name, ...(body.partNumber ? { partNumber: body.partNumber } : {}) };
  };
  const findings: Finding[] = [];
  const checks: CheckOutcome[] = [];
  const ids = new Set<string>();
  for (const check of plan.checks) {
    const kind = KINDS.get(check.kind);
    if (ids.has(check.id)) {
      checks.push({ id: check.id, kind: check.kind, status: "skipped", reason: `two checks are called ${check.id}`, findings: 0, limits: [] });
      continue;
    }
    ids.add(check.id);
    if (!kind) {
      checks.push({ id: check.id, kind: check.kind, status: "skipped", reason: `no check of the kind ${check.kind} runs here (the kinds here: ${designCheckKinds().join(", ")})`, findings: 0, limits: [] });
      continue;
    }
    const finding = (f: RawFinding): RawFinding => {
      const body = typeof f.body === "string" ? byId.get(f.body) : undefined;
      return { ...f, ...(f.world ? { world: round(f.world) } : {}), ...(body && f.world && !f.local ? { local: round(toLocal(body.frame, f.world)) } : {}) };
    };
    let data: Record<string, unknown> | undefined;
    const result = (d: Record<string, unknown>) => { data = d; };
    // A body the check names that is not there: a check of nothing would pass, so it is a finding.
    // A placed file's check reads its file's bodies and stacks where the file is placed, and nothing else.
    const seen = scopedGeometry(check, geometry), judged = scopedDoc(check, doc);
    for (const sel of unknownSelectors(check, judged, seen, placed))
      findings.push({ check: check.id, kind: check.kind, rule: "unknown-body", severity: "error", message: `${check.id} names ${JSON.stringify(sel)}, and no body is called that (by the id the document gives it, its name or its part number)`, data: { selector: sel } });
    const started = performance.now();
    // The facts this check reads were measured once for every check; each check is charged with the ones it reads.
    const measured = () => Object.entries(kind.needs(check)).reduce((sum, [need, wanted]) => sum + (wanted ? geometry.ms?.[need as keyof GeometryNeeds] ?? 0 : 0), 0);
    const took = () => ({ ms: Math.round(performance.now() - started + measured()) });
    try {
      const raw = kind.run({ doc: judged, check, geometry: seen, bodies: selected(check, seen.bodies), specs: judged === doc ? specs : fastenerSpecs(judged.fasteners).specs, devices, placed, ...(materials ? { materials } : {}), finding, result });
      for (const f of raw) {
        const severity = check.severity === "warning" && f.severity === "error" ? "warning" : f.severity;
        findings.push({ ...f, check: check.id, kind: check.kind, severity, body: ref(f.body), ...(f.other !== undefined ? { other: ref(f.other) } : {}) } as Finding);
      }
      checks.push({ id: check.id, kind: check.kind, status: "passed", findings: 0, limits: kind.limits, ...(data ? { data } : {}), ...(geometry.ms ? took() : {}) });
    } catch (e) {
      checks.push({ id: check.id, kind: check.kind, status: "skipped", reason: `could not run: ${e instanceof Error ? e.message : String(e)}`, findings: 0, limits: kind.limits, ...(geometry.ms ? took() : {}) });
    }
  }

  // Accepts: each bounded; a region too large is refused, suppresses nothing, and is an error itself.
  const accepts: CheckReport["accepts"] = [];
  // An accept or a permit of this document that names no check of its plan covers nothing, and a misnamed one (a kind
  // for an id) hides that: it is an error naming the check (CORE-63). A placed file's (`<placement>/<id>`) names its
  // own file's checks; it covers what the placing document's check of that id finds (CORE-62).
  const planned = plan.checks.map((c) => c.id);
  const strayCheck = (what: "accept" | "permitted", e: { id: string; check: string }) => {
    if (e.id.includes("/") || planned.includes(e.check)) return null;
    const reason = `check ${JSON.stringify(e.check)} is not a check of this document (its checks: ${planned.join(", ")})`;
    findings.push({ check: e.check, kind: what, rule: `${what}-unknown-check`, severity: "error", message: `<${what} id="${e.id}">: ${reason}; it ${what === "accept" ? "accepts" : "permits"} nothing`, data: { check: e.check } });
    return reason;
  };
  // A placed file's accept or permit (`<placement>/<id>`) names its own file's check by its id there: it covers the
  // findings of that check's kind in every check here (CORE-62), its file's own run here (`<placement>/<check>`) among
  // them, so what makes the file pass alone holds where it is placed. That run is found first: a placed assembly that
  // makes no body of its own has no feature here to read its file from. An entry of a file placed deeper names a check
  // of the file it is placed in, as it does when that file runs alone.
  const placedKind = (a: { id: string; check: string }): string | null => {
    for (let cut = a.id.lastIndexOf("/"); cut > 0; cut = a.id.lastIndexOf("/", cut - 1)) {
      const run = doc.checks?.find((c) => c.id === `${a.id.slice(0, cut)}/${a.check}`);
      if (run) return run.kind;
      const holder = doc.features?.[a.id.slice(0, cut)];
      if (holder?.type !== "externalPart" || holder.suppressed) continue;
      const check = placedFile(placed, holder)?.checks?.find((c) => c.id === a.check);
      if (check) return check.kind;
    }
    return null;
  };
  /** Whether an accept of the check `check` covers a finding; a placed file's `kind` covers every check of its kind. */
  const covers = (check: string, kind: string | null, f: Finding) => f.check === check || (kind !== null && f.kind === kind);
  // A check narrowed by `bodies`/`against` compares some pairs only: an accept of a pair it never compared is not
  // stale (PCBC-23).
  const judgesPair = (c: DesignCheck, a: AcceptedFinding): boolean => {
    if (a.other === undefined) return true;
    const one = geometry.bodies.filter((b) => selects(a.body, b)), two = geometry.bodies.filter((b) => selects(a.other!, b));
    const read = (b: CheckBody) => (c.bodies?.length ? c.bodies.some((s) => selects(s, b)) : !isPiece(b));
    if (!c.against?.length) return one.some(read) || two.some(read);
    const against = (b: CheckBody) => c.against!.some((s) => selects(s, b));
    return one.some((x) => read(x) && two.some(against)) || two.some((x) => read(x) && one.some(against));
  };
  for (const a of doc.accepted ?? []) {
    const stray = strayCheck("accept", a);
    if (stray) {
      accepts.push({ id: a.id, status: "refused", reason: stray });
      continue;
    }
    const kind = placedKind(a);
    // Refuse an accept this document declares; a placed file's accept only covers nothing here, and its file's own
    // check refuses it there (ROUTER-05, IC1-21).
    const refuse = (refusal: string) => {
      if (a.id.includes("/")) {
        accepts.push({ id: a.id, status: "unused", reason: refusal });
        return;
      }
      accepts.push({ id: a.id, status: "refused", reason: refusal });
      findings.push({ check: a.check, kind: "accept", rule: "accept-refused", severity: "error", message: `<accept id="${a.id}">: ${refusal}; it accepts nothing` });
    };
    if (a.other !== undefined) {
      // Two bodies that overlap by how they are modelled (a part drawn as its envelope inside another): every finding
      // of the check between them.
      const one = geometry.bodies.filter((b) => selects(a.body, b)), two = geometry.bodies.filter((b) => selects(a.other!, b));
      const refusal = !a.reason?.trim() ? "it gives no reason" : a.region ? "an accept of a pair covers the findings between them and takes no region" : !one.length ? `no body is called ${a.body}` : !two.length ? `no body is called ${a.other}` : null;
      if (refusal) {
        refuse(refusal);
        continue;
      }
      const isIn = (list: CheckBody[], fb: FindingBody | undefined) => !!fb && list.some((b) => b.id === bodyKey(fb));
      let used = false;
      for (const f of findings)
        if (!f.suppressedBy && covers(a.check, kind, f) && (!a.rule || f.rule === a.rule) && withinVolume(a, f) && ((isIn(one, f.body) && isIn(two, f.other)) || (isIn(two, f.body) && isIn(one, f.other)))) {
          f.suppressedBy = a.id;
          used = true;
        }
      // Unused here, it may still cover a finding the completed roll-up adds (a short line of a design an item names):
      // `withSubDesigns` reads what it accepts.
      accepts.push(used ? { id: a.id, status: "used" } : { id: a.id, status: "unused", check: a.check, rule: a.rule, body: a.body });
      continue;
    }
    if (!a.region) {
      // A finding with no place (a logistics finding) is accepted by its check, its part and its rule.
      const refusal = !a.reason?.trim() ? "it gives no reason" : !a.rule ? "an accept with no region names the rule it accepts" : null;
      if (refusal) {
        refuse(refusal);
        continue;
      }
      // A finding names its body by the id it has here; a placed body is also known by the ids its file gives it
      // (`placedIds`), which only the measured body carries.
      const named = new Set(geometry.bodies.filter((b) => selects(a.body, b)).map((b) => b.id));
      let used = false;
      for (const f of findings)
        if (!f.suppressedBy && covers(a.check, kind, f) && f.rule === a.rule && !f.local && f.body && (selects(a.body, f.body) || named.has(bodyKey(f.body)))) {
          f.suppressedBy = a.id;
          used = true;
        }
      // Unused here, it may still cover a finding the completed roll-up adds (a short line of a design an item names):
      // `withSubDesigns` reads what it accepts.
      accepts.push(used ? { id: a.id, status: "used" } : { id: a.id, status: "unused", check: a.check, rule: a.rule, body: a.body });
      continue;
    }
    const bodies = geometry.bodies.filter((b) => selects(a.body, b));
    // A region within its bodies' bound covers every finding in it; a larger one only a finding whose own extent,
    // grown by ACCEPT_MARGIN, holds the whole region (a clash of a small part is accepted in a box round the clash).
    const refusal = acceptRefusal(a, bodies);
    const hard = !a.reason?.trim() || !bodies.length;
    let used = false;
    if (!hard)
      for (const f of findings) {
        if (f.suppressedBy || !covers(a.check, kind, f) || (a.rule && f.rule !== a.rule) || !f.body || !f.local || !inside(a.region, f.local) || !withinVolume(a, f)) continue;
        const body = bodies.find((b) => b.id === bodyKey(f.body!));
        if (!body || (refusal && !withinFinding(a.region, f, body))) continue;
        f.suppressedBy = a.id;
        used = true;
      }
    if (refusal && !used) {
      // A placed accept is sized in its own file, against its own bodies: here it only covers nothing, and warns.
      if (a.id.includes("/")) {
        accepts.push({ id: a.id, status: "unused", reason: refusal });
        continue;
      }
      const why = hard ? refusal : `${refusal}, and it is larger than the extent of each finding in it grown by ${ACCEPT_MARGIN} mm`;
      accepts.push({ id: a.id, status: "refused", reason: why });
      findings.push({ check: a.check, kind: "accept", rule: "accept-refused", severity: "error", message: `<accept id="${a.id}">: ${why}; it accepts nothing` });
      continue;
    }
    accepts.push({ id: a.id, status: used ? "used" : "unused" });
  }
  // An accept of a check that ran and covers nothing is stale (the finding is gone, or it names the wrong place): it
  // warns, so it does not hide the next finding it happens to cover.
  // `accepts` holds one entry per declared accept, in order.
  for (const [i, a] of accepts.entries()) {
    const declared = doc.accepted![i]!;
    const kind = placedKind(declared);
    // A placed accept warns only when a check here of its file's kind ran and compared its pair: a narrowed check
    // leaves the pair out, and the accept is not stale for it (PCBC-23).
    const ran = checks.filter((c) => c.status !== "skipped" && (c.id === declared.check || (kind !== null && c.kind === kind)));
    if (a.status === "unused" && ran.some((c) => { const judged = plan.checks.find((p) => p.id === c.id); return !judged || judgesPair(judged, declared); }))
      findings.push({ check: kind !== null ? ran[0]!.id : declared.check, kind: "accept", rule: "accept-unused", severity: "warning", message: `<accept id="${a.id}">: it covers no finding of ${declared.check}${declared.rule ? ` (${declared.rule})` : ""}${a.id.includes("/") ? " here" : ""} on ${declared.body}: remove it, or give it the place of the finding it means` });
  }
  for (const p of doc.permitted ?? []) {
    if (strayCheck("permitted", p)) continue;
    // A permit of a body that is not there permits nothing, and would hide the next body that takes the name.
    if (!p.id.includes("/") && geometry.bodies.length && !geometry.bodies.some((b) => selects(p.body, b))) {
      findings.push({ check: p.check, kind: "permitted", rule: "permitted-unknown-body", severity: "error", message: `<permitted id="${p.id}">: no body is called ${JSON.stringify(p.body)} (by the id the document gives it, its name or its part number); it permits nothing`, data: { selector: p.body } });
      continue;
    }
    const kind = p.id.includes("/") ? placedKind(p) : null;
    for (const f of findings) if (!f.suppressedBy && !f.permittedBy && covers(p.check, kind, f) && permits(p, f, byId)) f.permittedBy = p.id;
  }
  // A declared fit of two bodies (`<check kind="fit" pair>`) that holds as an interference or transition fit: their
  // clash is the fit.
  const coverFit = (id: string, pair: readonly [string, string], fit: FitData) => {
    const [one, two] = pair.map((sel) => geometry.bodies.filter((b) => selects(sel, b)));
    const isIn = (list: CheckBody[], fb: FindingBody | undefined) => !!fb && list.some((b) => b.id === bodyKey(fb));
    const allowed = fitVolume(fit);
    for (const f of findings) {
      if (f.suppressedBy || f.permittedBy || f.kind !== "interference" || f.rule !== "clash" || !((isIn(one!, f.body) && isIn(two!, f.other)) || (isIn(two!, f.body) && isIn(one!, f.other)))) continue;
      const shared = f.data as { volume?: number; bounds?: { min: number[]; max: number[] } } | undefined;
      const most = shared?.bounds ? allowed(shared.bounds) : null;
      if (most !== null && typeof shared?.volume === "number" && shared.volume > most) {
        // More shared than the fit's largest interference can make: the bodies are placed wrongly, not pressed.
        f.message += `, more than the fit ${id} allows (${mm(most, 3)} mm³ at its largest interference)`;
        f.data = { ...f.data, fit: { check: id, mostVolume: most } };
        continue;
      }
      f.suppressedBy = id;
    }
  };
  for (const c of plan.checks) {
    if (c.kind !== "fit" || c.pair?.length !== 2) continue;
    const outcome = checks.find((o) => o.id === c.id);
    const fitKind = outcome?.data?.kind;
    const holds = outcome?.status !== "skipped" && (fitKind === "interference" || fitKind === "transition") && !findings.some((f) => f.check === c.id && f.severity === "error" && !f.suppressedBy && !f.permittedBy);
    if (!holds) continue;
    coverFit(c.id, c.pair as [string, string], outcome!.data as unknown as FitData);
  }
  // A placed file's fit travels with the placement (CORE-61): what makes a file pass alone holds where it is placed,
  // its pair named here as the placement names its bodies.
  for (const fit of placedFits(doc, placed)) coverFit(fit.id, fit.pair, fit.fit);

  // A covered finding counts as nothing: a script that counts errors by severity gets the report's count.
  for (const f of findings)
    if (f.suppressedBy || f.permittedBy) {
      f.coveredSeverity = f.severity as Exclude<Severity, "suppressed">;
      f.severity = "suppressed";
    }
  const standing = findings.filter((f) => !f.suppressedBy && !f.permittedBy);
  for (const c of checks) {
    if (c.status === "skipped") continue;
    const mine = standing.filter((f) => f.check === c.id);
    c.findings = mine.length;
    c.status = mine.some((f) => f.severity === "error") ? "failed" : mine.some((f) => f.severity === "warning") ? "warned" : "passed";
  }
  const errors = standing.filter((f) => f.severity === "error").length;
  // A raw run shows the clashes an accept or a permit hides (`--raw`): the same findings, at the severity they had
  // before they were covered. The verdict is unchanged: an accept that still covers a finding is still the design's.
  const raw = options.raw
    ? findings
        .filter((f) => (f.suppressedBy || f.permittedBy) && f.kind === "interference")
        .map((f) => ({ ...f, severity: f.coveredSeverity ?? ("error" as const) }))
    : undefined;
  const cost = plan.checks.find((c) => c.kind === "cost");
  const logistics = plan.checks.some((c) => (LOGISTICS_KINDS as string[]).includes(c.kind))
    ? { ...documentRollUp(doc, geometry, placed), ...(cost ? { cost: { check: cost.id, options: cost.options ?? {} } } : {}) }
    : undefined;
  return {
    declared: plan.declared,
    checks,
    findings,
    errors,
    warnings: standing.filter((f) => f.severity === "warning").length,
    suppressed: findings.length - standing.length,
    accepts,
    ...(raw ? { raw } : {}),
    problems: errors + checks.filter((c) => c.status === "skipped").length,
    ...(logistics ? { logistics } : {}),
  };
}

/** Whether a finding shares no more volume than an accept's `maxVolume` covers (a finding of no volume: only with none). */
function withinVolume(a: AcceptedFinding, f: Finding): boolean {
  if (a.maxVolume === undefined) return true;
  const v = f.data?.outsideThreads ?? f.data?.volume;
  return typeof v === "number" && v <= a.maxVolume;
}

/** The rebuild's id of a finding's body: the key of the measured facts. */
const bodyKey = (b: FindingBody) => b.rebuildId ?? b.id;

/** The id a report gives each body (by the rebuild's id): the id the document gives it, unless another body shares it. */
function reportedIds(bodies: readonly CheckBody[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const b of bodies) count.set(b.declared, (count.get(b.declared) ?? 0) + 1);
  return new Map(bodies.map((b) => [b.id, count.get(b.declared) === 1 ? b.declared : b.id]));
}

/** The entries of a check's `bodies` that name no body (a logistics check: no part, body or item). */
function unknownSelectors(check: DesignCheck, doc: ThreeDDocument, geometry: CheckGeometry, placed: PlacedDocuments): string[] {
  const named = [...(check.bodies ?? []), ...(check.against ?? []), ...(check.pair ?? [])];
  if (!named.length) return [];
  if (check.pair?.length && !geometry.bodies.length) return [];
  if ((LOGISTICS_KINDS as string[]).includes(check.kind)) {
    const lines = partLines(doc, geometry, placed);
    return named.filter((s) => !lines.some((l) => selectsLine(s, l)));
  }
  if (!geometry.bodies.length && !Object.values(KINDS.get(check.kind)?.needs(check) ?? {}).some(Boolean)) return [];
  return named.filter((s) => !geometry.bodies.some((b) => selects(s, b)));
}

/** How far round a finding's own extent an accept's region may reach when it is larger than its bodies' bound. @unit mm */
export const ACCEPT_MARGIN = 5;

/** Whether a region lies within a finding's own extent (a clash's box, else its point) in its body's frame, grown by ACCEPT_MARGIN. */
function withinFinding(region: CheckRegion, f: Finding, body: CheckBody): boolean {
  const own = findingExtent(f, body);
  return [0, 1, 2].every((k) => Math.min(region.min[k]!, region.max[k]!) >= own.min[k]! - ACCEPT_MARGIN - 1e-6 && Math.max(region.min[k]!, region.max[k]!) <= own.max[k]! + ACCEPT_MARGIN + 1e-6);
}

/** A finding's extent in its body's frame: a clash's box (model space), a manufacturability place's box, else its point. */
function findingExtent(f: Finding, body: CheckBody): Bounds {
  const box = f.data?.bounds as Bounds | undefined;
  if (box && Array.isArray(box.min) && Array.isArray(box.max)) return boundsIn(body.frame, box);
  // A DFM place's extent is `data.box`, its two corners in the part's own frame (ROUTER-06): a cup's accept is a box
  // round the cup, not round its point.
  const extent = f.data?.box as unknown;
  if (Array.isArray(extent) && extent.length === 2 && extent.every((c) => Array.isArray(c) && c.length === 3 && c.every((n) => typeof n === "number")))
    return { min: extent[0] as Vec3, max: extent[1] as Vec3 };
  return { min: f.local!, max: f.local! };
}

/** Why an accept is refused, or null: it names no body, or its region is larger than its bound. */
export function acceptRefusal(a: AcceptedFinding, bodies: readonly CheckBody[]): string | null {
  if (!a.reason?.trim()) return "it gives no reason";
  if (!bodies.length) return `no body is called ${a.body}`;
  if (!a.region) return "it gives no region (an accept with no region covers only findings with no place)";
  const volume = volumeOf(a.region);
  if (volume > ACCEPT_VOLUME) return `its region is ${mm(volume, 0)} mm³, more than ${ACCEPT_VOLUME} mm³`;
  for (const b of bodies) {
    const box = volumeOf(boundsIn(b.frame, b.bounds));
    if (volume > ACCEPT_SHARE * box) return `its region is ${mm(volume, 1)} mm³, more than ${ACCEPT_SHARE * 100} % of ${b.name}'s box (${mm(ACCEPT_SHARE * box, 1)} of ${mm(box, 1)} mm³)`;
  }
  return null;
}

/** Whether a permit covers a finding: its check, its body, and each test it gives. */
/** Whether a permit of the finding's check (the caller judges that: a placed file's permit covers by kind) permits it. */
function permits(p: PermittedFinding, f: Finding, byId: Map<string, CheckBody>): boolean {
  if (!f.body) return false;
  const body = byId.get(bodyKey(f.body));
  if (!body || !selects(p.body, body)) return false;
  if (p.process !== undefined && body.process !== p.process) return false;
  if (p.region && !(f.local && inside(p.region, f.local))) return false;
  if (p.diameter !== undefined && !(typeof f.data?.diameter === "number" && Math.abs((f.data.diameter as number) - p.diameter) <= 0.01)) return false;
  if (p.edgeDir) {
    const d = f.data?.direction as Vec3 | undefined;
    if (!d || Math.abs(dot(unit(d), unit(p.edgeDir))) < Math.cos((5 * Math.PI) / 180)) return false;
  }
  return true;
}
