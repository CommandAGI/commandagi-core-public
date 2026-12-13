/**
 * WHERE A DESIGN CHECK'S FINDING IS, AS THE VIEWPORT DRAWS IT (docs/formats.md § design checks: in the editors).
 *
 * A finding says where it is in model coordinates (`world`); a check that knows the B-rep faces it is about says
 * those too. The faces are read from the finding's `data`, in the shapes the checks write them:
 *
 * - `data.faces: number[]` — face indices of the finding's body;
 * - `data.where: [{ body?, faces?, at? }]` — the manufacturability report's places (`@commandagi/world/dfm.js`), each
 *   with its own body id (else the finding's) and point.
 *
 * A face index is the body's `occ.getFaces` index: the observation's, the tessellation's face group, and what the
 * viewport's face highlight takes. Pure: no three.js.
 */
import type { CheckReport, Finding } from "@commandagi/3d-core/design-checks";
import type { Vec3 } from "@commandagi/3d-core/types";

export type MarkStrength = "focus" | "standing" | "covered";

export interface FindingMark {
  /** The finding's index in the report. */
  index: number;
  severity: Finding["severity"];
  strength: MarkStrength;
  /** Faces to fill, by body id. */
  faces: { body: string; index: number }[];
  /** Points to mark, in model coordinates. */
  points: Vec3[];
}

const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const indices = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x) && x >= 0) : []);

/** The faces and points one finding names. */
export function findingPlaces(f: Finding): { faces: { body: string; index: number }[]; points: Vec3[] } {
  const faces: { body: string; index: number }[] = [];
  const points: Vec3[] = [];
  // The editor holds bodies by the rebuild's id.
  const body = f.body?.rebuildId ?? f.body?.id;
  const data = (f.data ?? {}) as Record<string, unknown>;
  if (body) for (const index of indices(data.faces)) faces.push({ body, index });
  for (const w of Array.isArray(data.where) ? data.where : []) {
    if (!w || typeof w !== "object") continue;
    const place = w as { body?: unknown; faces?: unknown; at?: unknown };
    const id = typeof place.body === "string" ? place.body : body;
    if (id) for (const index of indices(place.faces)) faces.push({ body: id, index });
    if (isVec(place.at)) points.push(place.at);
  }
  if (isVec(f.world) && !points.length) points.push(f.world);
  return { faces, points };
}

/**
 * The marks of a report: the focused finding (hovered, else selected) strongly; with `all`, every other standing one
 * lightly and the accepted or permitted ones as covered. A finding that names no place draws nothing.
 */
export function findingMarks(report: CheckReport | null, focus: { hovered: number | null; selected: number | null }, all: boolean): FindingMark[] {
  if (!report) return [];
  const focused = new Set([focus.hovered, focus.selected].filter((i): i is number => i !== null && i >= 0 && i < report.findings.length));
  const out: FindingMark[] = [];
  report.findings.forEach((f, index) => {
    const covered = !!(f.suppressedBy || f.permittedBy);
    const strength: MarkStrength = focused.has(index) ? "focus" : covered ? "covered" : "standing";
    if (strength !== "focus" && !all) return;
    const places = findingPlaces(f);
    if (places.faces.length || places.points.length) out.push({ index, severity: f.severity, strength, ...places });
  });
  // The focused ones last, so they are drawn over the others.
  return out.sort((a, b) => Number(a.strength === "focus") - Number(b.strength === "focus"));
}

/** The span of a body's `indices` that one B-rep face fills (the tessellation's `faceGroups`). */
export interface FaceSpan {
  start: number;
  count: number;
}

/** A face of a mark, as the part of the index array it covers. */
export interface PaintedFace {
  body: string;
  /** The B-rep face index. */
  index: number;
  start: number;
  count: number;
}

/**
 * The index spans a mark paints, from each body's face groups (the `tessellation` of `threed_dfm` with `faces`, or the
 * viewport's own meshes). A face the groups do not hold (an older report, another body) paints nothing: it is dropped,
 * never moved to another face.
 */
export function paintedFaces(mark: FindingMark, groups: Readonly<Record<string, readonly FaceSpan[] | undefined>>): PaintedFace[] {
  const out: PaintedFace[] = [];
  const seen = new Set<string>();
  for (const f of mark.faces) {
    const g = groups[f.body]?.[f.index];
    const key = `${f.body}/${f.index}`;
    if (!g || g.count <= 0 || seen.has(key)) continue;
    seen.add(key);
    out.push({ body: f.body, index: f.index, start: g.start, count: g.count });
  }
  return out;
}
