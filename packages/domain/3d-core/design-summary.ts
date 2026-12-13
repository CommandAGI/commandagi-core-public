/**
 * WHAT ONE VERSION OF A 3D DOCUMENT IS, FOR A SEMANTIC DIFF (docs/engineering.md § what changed between two versions).
 *
 * A summary is plain data: the document's parameters and features as it declares them, and each body of its rebuild
 * as the kernel observed it (bounds, exact volume and area, mass where a material says a density, and every face's
 * centre, normal, area and kind). Two summaries are compared by `@commandagi/world/design-diff.js`, which knows no
 * kernel and no document type. A face keeps its index in its body's face list: the observation's, the tessellation's
 * face group, and what the viewport's face highlight takes, so a changed face can be drawn on the version that has it.
 *
 * A body is known across versions by its `key`: the feature that started it (the first of its lineage). Pure: no
 * kernel.
 */
import { bodyName, bodyPartNumber } from "./body-names";
import { bodyMetaOf, type AssemblyStep, type BomLine, type PartEngineering } from "./engineering";
import type { DocumentObservation } from "./observation";
import type { ThreeDDocument } from "./types";

type Vec3 = [number, number, number];

export interface FaceSummary {
  index: number;
  center: Vec3;
  normal: Vec3;
  /** @unit mm² */
  area: number;
  type?: string;
  /** The feature that made the face (the observation's `madeBy`): its name across two rebuilds. */
  madeBy?: string;
}

export interface BodySummary {
  /** The rebuild's id (the feature that made it, or a placement's id): what the viewport keys the body's mesh on. */
  id: string;
  /** What the body is across versions: the feature that started it. */
  key: string;
  name: string;
  features: string[];
  partNumber?: string;
  material?: string;
  bounds: { min: Vec3; max: Vec3 };
  /** @unit mm³ */
  volumeMm3: number;
  /** @unit mm² */
  areaMm2: number;
  centerOfMass: Vec3;
  /** @unit g. Absent when no material says a density; `noMass` says why. */
  massG?: number;
  noMass?: string;
  faces: FaceSummary[];
}

export interface ThreeDSummary {
  kind: "3d";
  name: string;
  /** The named parameters: value, unit and tolerance. */
  parameters: Record<string, { value: number; unit?: string; tolerance?: import("./tolerances").DimensionTolerance }>;
  /** Each feature as the document declares it: its type, name and fields (what an edit changes). */
  features: Record<string, { type: string; name?: string; fields: Record<string, unknown> }>;
  /** Each declared check, by id: its kind. */
  checks: Record<string, string>;
  /** The ids of the drawing sheets it declares (`<sheet>`), in order. */
  sheets: string[];
  bodies: BodySummary[];
  /** Features that failed to rebuild, by id: the geometry of this version is partial. */
  errors: Record<string, string>;
  /** The bill of materials, when it was asked for: its lines, and its cost per currency (Σ quantity × unit cost). */
  bom?: { lines: BomLine[]; cost: Record<string, number>; uncosted: number };
  /** What the code states of its parts' logistics (docs/formats.md § logistics), as written: no rebuild needed. */
  logistics: LogisticsSummary;
}

/**
 * The logistics statements of one version: each `<body engineering>` (`body:<id>`) and `<item>` (`item:<id>`) with its
 * name, quantity, ref and engineering (suppliers, compliance, shipping, lifecycle, make, inspection …); each
 * `<assemble>` step by id; each `<fastener>` stack by id. A change control reads these: a different gas is a different
 * UN number before it is a different shape.
 */
export interface LogisticsSummary {
  parts: Record<string, { name: string; qty?: number; ref?: string; engineering: PartEngineering }>;
  steps: Record<string, AssemblyStep>;
  fasteners: Record<string, Record<string, unknown>>;
}

/** The logistics statements of a document (see {@link LogisticsSummary}). */
export function logisticsSummary(doc: ThreeDDocument): LogisticsSummary {
  const parts: LogisticsSummary["parts"] = {};
  for (const [id, meta] of Object.entries(doc.bodyMeta ?? {})) if (meta.engineering) parts[`body:${id}`] = { name: meta.name ?? id, engineering: meta.engineering };
  for (const it of doc.items ?? []) parts[`item:${it.id}`] = { name: it.name, ...(it.qty !== undefined ? { qty: it.qty } : {}), ...(it.ref ? { ref: it.ref } : {}), engineering: it.engineering ?? {} };
  const steps: LogisticsSummary["steps"] = {};
  for (const s of doc.assemblySteps ?? []) steps[s.id] = s;
  const fasteners: LogisticsSummary["fasteners"] = {};
  for (const f of doc.fasteners ?? []) fasteners[f.id] = f as unknown as Record<string, unknown>;
  return { parts, steps, fasteners };
}

/** A feature's fields as the diff compares them: what the document says, without what only arranges the list. */
function featureFields(f: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, name: _name, type: _type, ...fields } = f;
  return fields;
}

const round = (n: number, digits = 6) => Number(n.toFixed(digits));
const vec = (v: readonly number[]): Vec3 => [round(v[0]!), round(v[1]!), round(v[2]!)];

/** A line's unit price at its own quantity: its first supplier's largest price break at or under it (`"1: 9.4; 10: 9.15"`). */
function unitPrice(l: BomLine): number | null {
  let best: number | null = null, at = 0;
  for (const part of (l.priceBreaks ?? "").split(";")) {
    const m = /^\s*(\d+)\s*:\s*([\d.]+)\s*$/.exec(part);
    if (m && Number(m[1]) <= l.quantity && Number(m[1]) >= at) [at, best] = [Number(m[1]), Number(m[2])];
  }
  return best;
}

/**
 * The cost of a bill of materials for one product, per currency: each line at its first supplier's price for its
 * quantity (the offers the logistics roll-up reads, docs/formats.md § logistics). A line with no price is counted,
 * never priced.
 */
export function bomCost(lines: readonly BomLine[]): { cost: Record<string, number>; uncosted: number } {
  const cost: Record<string, number> = {};
  let uncosted = 0;
  for (const l of lines) {
    const each = unitPrice(l);
    if (each === null) {
      uncosted += l.quantity;
      continue;
    }
    const currency = l.currency ?? "?";
    cost[currency] = round((cost[currency] ?? 0) + each * l.quantity, 4);
  }
  return { cost, uncosted };
}

/**
 * The summary of `doc` and its rebuild's observation (with mass: the service's `observe` with the materials tables).
 * `bom`: the bill of materials of this version, when the caller read it.
 */
export function threeDSummary(doc: ThreeDDocument, observation: DocumentObservation, bom?: readonly BomLine[]): ThreeDSummary {
  const parameters: ThreeDSummary["parameters"] = {};
  for (const [name, p] of Object.entries(doc.parameters ?? {})) parameters[name] = { value: p.value, ...(p.unit ? { unit: p.unit } : {}), ...(p.tolerance ? { tolerance: p.tolerance } : {}) };
  const features: ThreeDSummary["features"] = {};
  for (const f of Object.values(doc.features ?? {})) {
    const raw = f as unknown as Record<string, unknown>;
    features[f.id] = { type: f.type, ...(f.name ? { name: f.name } : {}), fields: featureFields(raw) };
  }
  const checks: Record<string, string> = {};
  for (const c of (doc as { checks?: { id: string; kind: string }[] }).checks ?? []) checks[c.id] = c.kind;
  const bodies: BodySummary[] = observation.bodies.map((b) => {
    const eng = bodyMetaOf(doc, b)?.engineering;
    const partNumber = bodyPartNumber(doc, b);
    return {
      id: b.id,
      key: b.featureIds[0] ?? b.id,
      name: bodyName(doc, b),
      features: [...b.featureIds],
      ...(partNumber ? { partNumber } : {}),
      ...(eng?.material ? { material: eng.material } : {}),
      bounds: { min: vec(b.bounds.min), max: vec(b.bounds.max) },
      volumeMm3: round(b.mass.volume, 4),
      areaMm2: round(b.mass.surfaceArea, 4),
      centerOfMass: vec(b.mass.centerOfMass),
      ...(typeof b.mass.grams === "number" ? { massG: round(b.mass.grams, 4) } : { noMass: b.mass.noMass ?? "no engineering material is declared on this body" }),
      faces: b.faces.map((f) => ({ index: f.index, center: vec(f.center), normal: vec(f.normal), area: round(f.area, 6), ...(f.type ? { type: f.type } : {}), ...(f.madeBy ? { madeBy: f.madeBy } : {}) })),
    };
  });
  return {
    kind: "3d",
    name: doc.name,
    parameters,
    features,
    checks,
    sheets: (doc.drawings ?? []).map((s) => s.id),
    bodies,
    errors: { ...observation.errors },
    ...(bom ? { bom: { lines: [...bom], ...bomCost(bom) } } : {}),
    logistics: logisticsSummary(doc),
  };
}
