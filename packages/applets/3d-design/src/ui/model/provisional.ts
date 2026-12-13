/**
 * AN EDIT DRAWN BEFORE ITS BUILD. Deleting a body of a large design waited for the kernel's round trip (the write into
 * the code, the code's run, the request, the kernel's rebuild and observe, the copy back): 0.3 s at best on the 1970s
 * office, 4 s the first time (owner, 2026-11-21). A delete or a move of a body nothing else reads changes no other body,
 * so the page draws it at once from the last build: the body gone, or its triangles moved (a placed model drawn as an
 * instance of its file only takes its new matrix). The build of the edit follows as before and replaces it.
 *
 * `provisionalResult` answers null for any other edit: a feature added, a feature that reads another or that the others
 * read, a change of anything but a body's place, a document whose bodies something reads as a whole (a fastener seated
 * on them, a rod held on them, a mate). Those wait for their build.
 *
 * Two more draws stand behind their gates, off by default (`ProvisionalOptions`; apps.json `3d.predictedPreview`,
 * `3d.meshBooleanPreview`):
 *
 *   • a prediction: a primitive's size, radius or height, or an extrude's distances (one side, two sides or symmetric),
 *     changed alone: the new solid is the old one under an affine map (a scale about the box's centre, the cylinder's
 *     base, the extrude's far side), so the last build's triangles are moved by that map. A fillet's radius, a
 *     chamfer's distance and a draft's angle move only the feature's own faces and their seams (`./provisional-faces.ts`);
 *   • a mesh boolean: a body every step of which the page can mesh (a primitive, an extrude or a revolve of a sketch's
 *     regions, a through-all cut, a hole, a linear or circular pattern of one of these, a fillet, a chamfer or a shell
 *     made again on the mesh) is evaluated again on meshes when one of its steps, or a sketch one of them reads,
 *     changes (`./mesh-boolean.ts`, `./mesh-boolean-operands.ts`, `./mesh-boolean-rounds.ts`). An edited sketch is
 *     solved on the page (PlaneGCS). A revolve's angle and an extrude's draft are drawn this way.
 *
 * Every body such a draw makes is provisional (`@commandagi/3d-core/result-contract`): it is drawn, and it never serves
 * an exact consumer (an export, the checks, a measure). The exact build of the edit replaces it.
 */
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { ProvisionalHow } from "@commandagi/3d-core/result-contract";
import { featureDependencies } from "@commandagi/3d-core/feature-graph";
import { boundDocument } from "@commandagi/3d-core/parameters";
import type { MeshData } from "../kernel/occ/api";
import { sketchFrameOrNull, type RebuildResult } from "./rebuild";
import { composeMatrices, movedInstance, placementMatrix, transformNormals, transformPoints } from "./mesh-instance";
import { CHAIN_PRIMITIVES, type ChainStep, type ChainWindow, type MeshBooleans } from "./mesh-boolean";
import { objectKey, STALE, type BooleansRunner } from "./mesh-boolean-thread";
import { bodyChain, bodySuffixChain, operandBox, operandOf, roundReach, unionBox, type Box, type OperandContext } from "./mesh-boolean-operands";
import { editedFaces, type FaceEdit } from "./provisional-faces";
import { bearingBodies, reseated } from "./provisional-fasteners";
import { fastenerSpecs } from "@commandagi/3d-core/fasteners";
import type { FastenerStack } from "@commandagi/3d-core/check-elements";
import type { GcsApi } from "@commandagi/gcs-core";

/** What a provisional draw drew: the result to draw, and each body it drew anew or took away. */
export interface ProvisionalDraw {
  result: RebuildResult;
  /** The bodies drawn anew, each with how: moved, predicted, or made by a mesh boolean. */
  drawn: { id: string; featureIds: string[]; how: ProvisionalHow }[];
  /** The bodies taken away. */
  removed: string[];
}

/** The gates of the draws beyond a delete and a move. Both are off unless given. */
export interface ProvisionalOptions {
  /** The prediction preview (`3d.predictedPreview`): a primitive's size or an extrude's distance, by an affine map. */
  predict?: boolean;
  /**
   * The mesh-boolean preview (`3d.meshBooleanPreview`): the loaded mesh booleans, run here (`provisionalResult`), or
   * `true` where they run off the page's thread (`provisionalOffThread`); absent when off.
   */
  meshBooleans?: MeshBooleans | true | null;
  /** The page's PlaneGCS: a sketch the edit changed is solved again with it for the mesh booleans. */
  gcs?: GcsApi | null;
  /** Told why a body the mesh booleans would draw waits for its build (a measurement reads it). */
  why?: (reason: string) => void;
}

/** The features whose bodies a provisional draw may remove or move: each makes bodies of its own and reads nothing. */
const OWN_BODIES = new Set(["box", "cylinder", "sphere", "cone", "externalPart"]);

/** A feature's boolean operation, when it has one. */
const operationOf = (f: Feature): string | undefined => (f as { operation?: string }).operation;

/** Whether `f` only adds bodies of its own, made from nothing another feature made. */
function selfContained(f: Feature): boolean {
  return OWN_BODIES.has(f.type) && operationOf(f) === "new" && !f.consumes?.length && featureDependencies(f).length === 0 && !f.suppressed;
}

/** Whether `f` reads no body but those of the features it names (and so not `gone`'s): it may stay beside the edit. */
function readsOnlyNamed(f: Feature, edited: ReadonlySet<Id>): boolean {
  if (selfContained(f)) return true;
  const named = [...featureDependencies(f), ...(f.consumes ?? [])];
  if (named.some((id) => edited.has(id))) return false;
  if (f.type === "sketch") return !f.sketch.projectionOrder?.length;
  // A feature that names its operands (a boolean, a hole, a fillet, a pattern) reads only those bodies, and finds its
  // faces and edges among them; one that names none reads every body before it.
  if (f.consumes?.length) return true;
  return operationOf(f) === "new" && !OWN_BODIES.has(f.type) && named.length > 0;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A primitive's centre, the one field a move of it changes. */
const centreOf = (f: Feature): readonly number[] | null => {
  const c = (f as { center?: unknown }).center;
  return Array.isArray(c) && c.length === 3 ? (c as number[]) : null;
};

/** A column-major 4 × 4 of `p' = to + L (p − from)`, `L` a row-major 3 × 3. */
function affineAbout(from: readonly number[], l: readonly number[], to: readonly number[]): number[] {
  const t = [0, 1, 2].map((r) => to[r]! - (l[r * 3]! * from[0]! + l[r * 3 + 1]! * from[1]! + l[r * 3 + 2]! * from[2]!));
  return [l[0]!, l[3]!, l[6]!, 0, l[1]!, l[4]!, l[7]!, 0, l[2]!, l[5]!, l[8]!, 0, t[0]!, t[1]!, t[2]!, 1];
}

/** `k·I + (ka − k)·a aᵀ`: a scale by `ka` along the unit direction `a` and by `k` across it. */
function scaleAlong(a: readonly number[], ka: number, k: number): number[] {
  const len = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  const u = [a[0]! / len, a[1]! / len, a[2]! / len];
  return [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => (r === c ? k : 0) + (ka - k) * u[r]! * u[c]!));
}

const vec3 = (v: unknown): number[] | null => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number") ? (v as number[]) : null);

/**
 * The affine map that takes primitive `f` to `now` (the same type, operation and operands): a box's size and centre, a
 * cylinder's or a cone's radius, height and base along a fixed axis, a sphere's radius and centre. Null when the new
 * solid is not the old one under one map (a turned axis, a cone whose two radii change by different factors).
 */
function primitiveMap(f: Feature, now: Feature): number[] | null {
  const a = f as unknown as Record<string, unknown>, b = now as unknown as Record<string, unknown>;
  const keep = (x: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(x).filter(([k]) => !keys.includes(k)));
  const c0 = vec3(a.center), c1 = vec3(b.center);
  if (!c0 || !c1) return null;
  if (f.type === "box") {
    const s0 = vec3(a.size), s1 = vec3(b.size);
    if (!s0 || !s1 || s0.some((x) => !(x > 0)) || !same(keep(a, "center", "size"), keep(b, "center", "size"))) return null;
    return affineAbout(c0, [s1[0]! / s0[0]!, 0, 0, 0, s1[1]! / s0[1]!, 0, 0, 0, s1[2]! / s0[2]!], c1);
  }
  if (f.type === "sphere") {
    const r0 = a.radius as number, r1 = b.radius as number;
    if (!(r0 > 0) || !(r1 > 0) || !same(keep(a, "center", "radius"), keep(b, "center", "radius"))) return null;
    return affineAbout(c0, scaleAlong([0, 0, 1], r1 / r0, r1 / r0), c1);
  }
  if (f.type === "cylinder" || f.type === "cone") {
    const axis = vec3(a.axis) ?? [0, 0, 1];
    const h0 = a.height as number, h1 = b.height as number;
    const radii = f.type === "cylinder" ? (["radius"] as const) : (["radius1", "radius2"] as const);
    const ks = radii.map((k) => ((a[k] as number) > 0 ? (b[k] as number) / (a[k] as number) : (b[k] as number) === 0 ? null : NaN));
    const k = ks.find((x) => x !== null);
    if (!(h0 > 0) || !(h1 > 0) || k === undefined || !(k! > 0) || ks.some((x) => x !== null && Math.abs(x - k!) > 1e-12)) return null;
    if (!same(keep(a, "center", "height", ...radii), keep(b, "center", "height", ...radii))) return null;
    return affineAbout(c0, scaleAlong(axis, h1 / h0, k!), c1);
  }
  return null;
}

/** Whether `f` is an extrude a distance change maps affinely: a new solid, straight, one side, two sides or symmetric. */
function plainExtrude(f: Feature): f is Extract<Feature, { type: "extrude" }> {
  if (f.type !== "extrude" || f.suppressed || f.surface || operationOf(f) !== "new" || f.consumes?.length) return false;
  return !f.through && !f.upToFace && !f.draftAngle && f.distance > 0;
}

/** Where extrude `f` spans along its direction: from `-back` to `ahead`. */
const extrudeSpan = (f: Extract<Feature, { type: "extrude" }>) =>
  f.symmetric ? { back: f.distance / 2, ahead: f.distance / 2 } : { back: f.distance2 && f.distance2 > 0 ? f.distance2 : 0, ahead: f.distance };

/**
 * The map that takes extrude `f`'s solid to `now`'s (only its distances changed): along the extrude's direction, the
 * span from `-back` to `ahead` stretched onto the new one; nothing moves across it.
 */
function extrudeMap(f: Feature, now: Feature, result: RebuildResult): number[] | null {
  if (!plainExtrude(f) || !plainExtrude(now) || !!f.reverse !== !!now.reverse || !!f.symmetric !== !!now.symmetric) return null;
  if (!same({ ...f, distance: 0, distance2: 0 }, { ...now, distance: 0, distance2: 0 })) return null;
  const info = result.sketches.get(f.profile.sketch);
  const frame = info ? sketchFrameOrNull(info) : null;
  if (!frame) return null;
  const dir = f.reverse ? frame.n.map((x) => -x) : frame.n;
  const a = extrudeSpan(f), b = extrudeSpan(now);
  const k = (b.ahead + b.back) / (a.ahead + a.back);
  const from = frame.origin.map((x, i) => x - a.back * dir[i]!), to = frame.origin.map((x, i) => x - b.back * dir[i]!);
  return affineAbout(from, scaleAlong(dir, k, 1), to);
}

/**
 * What a change of `f` to `now` does to its faces alone: a fillet's radius, a chamfer's distance (equal on both sides),
 * a draft's angle, or an extrude's draft angle (its sides turn about the sketch's plane). Null for anything else.
 */
function faceEditOf(f: Feature, now: Feature, result: RebuildResult): FaceEdit | null {
  if (f.type !== now.type || f.suppressed || now.suppressed) return null;
  const rest = (x: Feature, ...keys: string[]) => Object.fromEntries(Object.entries(x).filter(([k]) => !keys.includes(k)));
  if (f.type === "fillet" && now.type === "fillet") {
    if ((f.radius2 !== undefined && f.radius2 !== f.radius) || (now.radius2 !== undefined && now.radius2 !== now.radius)) return null;
    return same(rest(f, "radius", "radius2"), rest(now, "radius", "radius2")) && f.radius > 0 && now.radius > 0 ? { kind: "fillet", from: f.radius, to: now.radius } : null;
  }
  if (f.type === "chamfer" && now.type === "chamfer") {
    if ((f.distance2 !== undefined && f.distance2 !== f.distance) || (now.distance2 !== undefined && now.distance2 !== now.distance)) return null;
    return same(rest(f, "distance", "distance2"), rest(now, "distance", "distance2")) && f.distance > 0 && now.distance > 0 ? { kind: "chamfer", from: f.distance, to: now.distance } : null;
  }
  if (f.type === "draft" && now.type === "draft") {
    if (!same(rest(f, "angle"), rest(now, "angle")) || !f.angle || !now.angle || Math.sign(f.angle) !== Math.sign(now.angle)) return null;
    return { kind: "draft", from: f.angle, to: now.angle, pull: f.pullDirection, neutral: "bounds" };
  }
  if (f.type === "extrude" && now.type === "extrude") {
    const a = f.draftAngle ?? 0, b = now.draftAngle ?? 0;
    if (!a || !b || Math.sign(a) !== Math.sign(b) || f.through || f.upToFace || f.surface || !same(rest(f, "draftAngle"), rest(now, "draftAngle"))) return null;
    const info = result.sketches.get(f.profile.sketch);
    const frame = info ? sketchFrameOrNull(info) : null;
    if (!frame) return null;
    return { kind: "draft", from: a, to: b, pull: f.reverse ? frame.n.map((x) => -x) : frame.n, neutral: frame.origin };
  }
  return null;
}

/**
 * The features a mesh boolean may take as an edited step: one the page can mesh, its boolean and operands kept. A
 * fillet, a chamfer or a shell is made again on the body's mesh (`./mesh-boolean-rounds.ts`).
 */
const MESHABLE = new Set([...CHAIN_PRIMITIVES, "extrude", "revolve", "hole", "linearPattern", "circularPattern", "fillet", "chamfer", "shell"]);

/** A step the mesh booleans may evaluate again: changed in its own fields only, its operation and operands kept. */
function chainEdit(f: Feature, now: Feature): boolean {
  if (!MESHABLE.has(f.type) || now.type !== f.type || f.suppressed || now.suppressed) return false;
  return operationOf(f) === operationOf(now) && same(f.consumes ?? [], now.consumes ?? []);
}

interface Edit {
  gone: Id[];
  /** What moved or was predicted, by feature id: the map of its triangles. */
  moved: Map<Id, { m: number[]; how: "moved" | "predicted" }>;
  /** The steps that changed as operands of a body the mesh booleans evaluate again (and the steps that read an edited sketch). */
  chained: Set<Id>;
  /** The sketches the edit changed (solved again on the page for the mesh booleans). */
  sketches: Set<Id>;
  /** A fillet, chamfer or draft whose own faces the edit moves, with what changed. */
  faces: Map<Id, FaceEdit>;
}

/**
 * The edit from `before` to `after`, feature by feature: what went, what moved or was predicted, what a mesh boolean
 * draws again, or null when it is anything else.
 */
function editOf(before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult, options: ProvisionalOptions): Edit | null {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === "features" || key === "presentation" || key === "bodyMeta") continue;
    // A parameter's change is the change of the fields it binds, written in before this (`boundDocument`); one that
    // drives a code part's inputs changes what the part's code makes, which no draw here can tell.
    if (key === "parameters") {
      if (Object.values({ ...before.parameters, ...after.parameters }).some((p) => p.bindings?.some((b) => b.field.startsWith("inputs.")))) return null;
      continue;
    }
    if (!same((before as unknown as Record<string, unknown>)[key], (after as unknown as Record<string, unknown>)[key])) return null;
  }
  const gone: Id[] = [];
  const moved = new Map<Id, { m: number[]; how: "moved" | "predicted" }>();
  const chained = new Set<Id>();
  const sketches = new Set<Id>();
  const faces = new Map<Id, FaceEdit>();
  for (const [id, f] of Object.entries(before.features) as [Id, Feature][]) {
    const now = after.features[id];
    if (!now) {
      if (!selfContained(f)) return null;
      gone.push(id);
      continue;
    }
    if (now === f || same(now, f)) continue;
    if (!selfContained(f) || !selfContained(now) || now.type !== f.type) {
      const predicted = options.predict ? extrudeMap(f, now, result) : null;
      const faceEdit = !predicted && options.predict ? faceEditOf(f, now, result) : null;
      if (predicted) moved.set(id, { m: predicted, how: "predicted" });
      else if (faceEdit) faces.set(id, faceEdit);
      else if (options.meshBooleans && chainEdit(f, now)) chained.add(id);
      else if (options.meshBooleans && options.gcs && f.type === "sketch" && now.type === "sketch") sketches.add(id);
      else return null;
      continue;
    }
    // A move: the placement of a placed file, or the centre of a primitive; nothing else of it changed.
    if (f.type === "externalPart" && now.type === "externalPart") {
      const { placement: p0, ...rest0 } = f;
      const { placement: p1, ...rest1 } = now;
      if (!same(rest0, rest1)) return null;
      const xyz0 = p0.scaleXYZ ?? [1, 1, 1], xyz1 = p1.scaleXYZ ?? [1, 1, 1];
      if (Math.max(...xyz0) - Math.min(...xyz0) > 1e-9 || Math.max(...xyz1) - Math.min(...xyz1) > 1e-9) return null;
      const from = placementMatrix(p0.position, p0.quaternion, (p0.scale || 1) * xyz0[0]!);
      const to = placementMatrix(p1.position, p1.quaternion, (p1.scale || 1) * xyz1[0]!);
      moved.set(id, { m: composeMatrices(to, inverseAffine(from)), how: "moved" });
      continue;
    }
    const c0 = centreOf(f), c1 = centreOf(now);
    if (!c0 || !c1) return null;
    if (same({ ...f, center: null }, { ...now, center: null })) {
      moved.set(id, { m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, c1[0]! - c0[0]!, c1[1]! - c0[1]!, c1[2]! - c0[2]!, 1], how: "moved" });
      continue;
    }
    // Its size changed too: predicted by the map that takes the old solid to the new one, behind its gate; else
    // meshed again.
    const predicted = options.predict ? primitiveMap(f, now) : null;
    if (predicted) moved.set(id, { m: predicted, how: "predicted" });
    else if (options.meshBooleans && chainEdit(f, now)) chained.add(id);
    else return null;
  }
  for (const id of Object.keys(after.features)) if (!before.features[id]) return null;
  if (!gone.length && !moved.size && !chained.size && !sketches.size && !faces.size) return { gone, moved, chained, sketches, faces };
  // A fillet's, a chamfer's or a draft's own faces: drawn only when it is the whole edit and nothing names it.
  if (faces.size) {
    if (faces.size > 1 || gone.length || moved.size || chained.size || sketches.size) return null;
    const [id] = faces.keys();
    // A later step of the same body names it among its operands (`consumes`, the body's state): that is no reading of
    // its faces. A seed, a profile or a picked face of it is.
    if ((Object.values(after.features) as Feature[]).some((f) => f.id !== id && featureDependencies({ ...f, consumes: undefined } as Feature).includes(id!))) return null;
    if (!result.bodies.some((b) => b.featureIds.includes(id!))) return null;
    if (after.assembly?.mates?.length || after.assembly?.planar?.length) return null;
    return { gone, moved, chained, sketches, faces };
  }
  // A sketch changed: every step that reads it is meshed again; a feature that reads it and cannot be waits.
  for (const f of Object.values(after.features) as Feature[]) {
    if (!featureDependencies(f).some((d) => sketches.has(d))) continue;
    if (f.type === "sketch" || !MESHABLE.has(f.type)) return null;
    chained.add(f.id);
  }
  // A primitive moved or resized whose body a later step reads (a hole drilled in it, a cut that names it) is not its
  // triangles moved: the body is evaluated again on meshes, where the mesh booleans may.
  if (options.meshBooleans)
    for (const id of [...moved.keys()]) {
      const reads = (Object.values(after.features) as Feature[]).some((f) => f.id !== id && [...featureDependencies(f), ...(f.consumes ?? [])].includes(id));
      if (reads && before.features[id] && chainEdit(before.features[id]!, after.features[id]!)) {
        moved.delete(id);
        chained.add(id);
      }
    }
  // The features of a chain the mesh booleans evaluate again: every feature in the lineage of a body an edited operand
  // made or changed. Each must be a primitive, and none of them is read by anything outside the chains.
  const inChains = new Set<Id>();
  if (chained.size)
    for (const b of result.bodies) if (b.featureIds.some((id) => chained.has(id))) for (const id of b.featureIds) inChains.add(id);
  const edited = new Set<Id>([...gone, ...moved.keys(), ...inChains, ...sketches]);
  for (const f of Object.values(after.features) as Feature[]) {
    if (edited.has(f.id)) continue;
    if (f.type === "rod" || !readsOnlyNamed(f, edited)) return null;
  }
  // A body placed by its `<body>` row is drawn where the row puts it: a map about its own centre would be wrong there.
  for (const id of [...moved.keys(), ...inChains])
    if (moved.get(id)?.how !== "moved" && result.bodies.some((b) => b.featureIds.includes(id) && after.bodyMeta?.[b.id]?.transform)) return null;
  // What reads the bodies as a whole, or one of them by its id: a mate holds them. (A fastener's stack is seated again
  // on the drawn bodies: `./provisional-fasteners.ts`.)
  if (after.assembly?.mates?.length || after.assembly?.planar?.length) return null;
  // A body's `<body>` row may change only with its feature gone (the row goes with it) or not at all.
  for (const key of new Set([...Object.keys(before.bodyMeta ?? {}), ...Object.keys(after.bodyMeta ?? {})])) {
    if (same(before.bodyMeta?.[key], after.bodyMeta?.[key])) continue;
    if (!gone.some((id) => key === id || key === `mesh_${id}` || key.startsWith(`${id}/`))) return null;
  }
  return { gone, moved, chained, sketches, faces };
}

/** A mesh's box: its least and greatest x, y, z. */
function boundsOf(m: MeshData): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let c = 0; c < 3; c++) {
      out[c] = Math.min(out[c]!, m.positions[i + c]!);
      out[c + 3] = Math.max(out[c + 3]!, m.positions[i + c]!);
    }
  return out;
}

/** The inverse of an affine column-major 4 × 4 (a turn, a uniform scale and a move). */
function inverseAffine(m: readonly number[]): number[] {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m as number[];
  const det = a! * (e! * i! - f! * h!) - d! * (b! * i! - c! * h!) + g! * (b! * f! - c! * e!);
  const r = [
    (e! * i! - f! * h!) / det, (c! * h! - b! * i!) / det, (b! * f! - c! * e!) / det,
    (f! * g! - d! * i!) / det, (a! * i! - c! * g!) / det, (c! * d! - a! * f!) / det,
    (d! * h! - e! * g!) / det, (b! * g! - a! * h!) / det, (a! * e! - b! * d!) / det,
  ];
  return [
    r[0]!, r[1]!, r[2]!, 0,
    r[3]!, r[4]!, r[5]!, 0,
    r[6]!, r[7]!, r[8]!, 0,
    -(r[0]! * x! + r[3]! * y! + r[6]! * z!), -(r[1]! * x! + r[4]! * y! + r[7]! * z!), -(r[2]! * x! + r[5]! * y! + r[8]! * z!), 1,
  ];
}

/** Whether a body (by the features that made it) is one of `id`'s: its own, or one of its placed file's (`<id>/…`). */
const madeBy = (featureIds: readonly string[], id: string) => featureIds.some((f) => f === id || f.startsWith(`${id}/`));

/** The normal matrix of `m` (the inverse transpose of its linear part), as a column-major 4 × 4 with no move. */
function normalMatrix(m: readonly number[]): number[] {
  const inv = inverseAffine(m);
  return [inv[0]!, inv[4]!, inv[8]!, 0, inv[1]!, inv[5]!, inv[9]!, 0, inv[2]!, inv[6]!, inv[10]!, 0, 0, 0, 0, 1];
}

/** A triangle mesh moved by `m`: the same indices, face groups and coordinates. A scale that is not uniform turns normals by its normal matrix. */
function movedTriangles(mesh: MeshData, m: readonly number[]): MeshData {
  return { ...mesh, positions: transformPoints(mesh.positions, m), normals: transformNormals(mesh.normals, normalMatrix(m)) };
}

/**
 * A body the mesh booleans make again: its whole chain, made first only in the window the edit can change where it
 * has one (`windowOf`), and the chain from the last build's body to fall back to.
 */
export interface BooleansAsk {
  body: string;
  /** The body's last build: a round's size edited is made round its edges and put into it (`MeshBooleans.chain`). */
  outside: MeshData | null;
  whole: ChainStep[] | null;
  suffix: ChainStep[] | null;
  /** The window, and the steps it makes: the whole chain less the joins and cuts that do not reach its outer box. */
  window: (Omit<ChainWindow, "outsideKey"> & { steps: ChainStep[] }) | null;
}

/**
 * Where a whole chain's edit can change the body: what its edited steps reach (`reach`, before and after), grown by
 * twice its largest round and a millimetre (a round's cutter reaches its size from its edge, and the edge its size
 * from the reach); the chain is made in that box grown as much again, so the clip's own edges stay out of it. None
 * where the box is most of the body (it would save nothing) or the chain holds a shell (an offset reads every face).
 */
function windowOf(steps: readonly ChainStep[], mesh: MeshData, reach: readonly number[], regionOf: (f: Feature) => Box | null = () => null): BooleansAsk["window"] {
  let size = 0;
  for (const s of steps) {
    if (s.operand.kind !== "round") continue;
    const f = s.operand.feature as unknown as { type: string; radius?: number; radius2?: number; distance?: number; distance2?: number };
    if (f.type === "shell") return null;
    const own = Math.max(f.radius ?? 0, f.radius2 ?? 0, f.distance ?? 0, f.distance2 ?? 0);
    // A round whose edges are all far from the reach (its query's box) does not round anything the edit changed.
    const region = regionOf(s.operand.feature);
    const far = region && [0, 1, 2].some((c) => region[c]! > reach[c + 3]! + 2 * own + 1 || region[c + 3]! < reach[c]! - 2 * own - 1);
    if (!far) size = Math.max(size, own);
  }
  const grown = (b: readonly number[], by: number) => b.map((x, i) => (i < 3 ? x - by : x + by));
  const body = boundsOf(mesh);
  // On a 5 mm grid, outward: a drag's frames, whose reach moves a little, make the same window and keep its steps.
  const grid = (b: readonly number[]) => b.map((x, i) => (i < 3 ? Math.floor(x / 5) * 5 : Math.ceil(x / 5) * 5));
  const inner = grid(grown(reach, 2 * size + 1));
  let outer = grid(grown(inner, 2 * size + 2));
  // A round that tells its edges by their length reads them whole: where its box meets the window, the window holds
  // its box (and the edges in it), so the clip cuts none of them.
  const meets = (a: readonly number[], b: readonly number[]) => [0, 1, 2].every((c) => a[c]! <= b[c + 3]! && b[c]! <= a[c + 3]!);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of steps) {
      if (s.operand.kind !== "round") continue;
      for (const t of ((s.operand.feature as { edges?: { select?: { length?: unknown; inBox?: { min: number[]; max: number[] } } }[] }).edges ?? [])) {
        const q = t.select;
        if (!q?.length || !q.inBox) continue;
        const b = grown([...q.inBox.min, ...q.inBox.max], 1);
        if (!meets(b, outer) || [0, 1, 2].every((c) => b[c]! >= outer[c]! && b[c + 3]! <= outer[c + 3]!)) continue;
        outer = grid(outer.map((x, i) => (i < 3 ? Math.min(x, b[i]!) : Math.max(x, b[i]!))));
        grew = true;
      }
    }
  }
  const volume = (b: readonly number[]) => [0, 1, 2].reduce((v, c) => v * Math.max(0, Math.min(b[c + 3]!, body[c + 3]!) - Math.max(b[c]!, body[c]!)), 1);
  if (volume(outer) > 0.5 * volume(body)) return null;
  const local = steps.filter((s, i) => i === 0 || s.op === "round" || ((s.op === "add" || s.op === "cut") ? meets(operandBox(s.operand), outer) : true));
  return { inner, outer, outside: mesh, steps: local };
}

/** An edit's draw, before the bodies the mesh booleans make again: `finish` draws it with their meshes. */
export interface ProvisionalPlan {
  asks: BooleansAsk[];
  finish(meshes: ReadonlyMap<string, MeshData | null>): ProvisionalDraw | null;
}

/**
 * `result` (the build of `before`) as `after` draws until its own build lands, with each body it drew anew or took
 * away, or null when the edit is not one it can draw (see the header). Every other body keeps its arrays: the viewport
 * keeps its view. The mesh booleans' chains are made here, on `options.meshBooleans` (Node: the bench, the tests).
 */
export function provisionalResult(before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult, options: ProvisionalOptions = {}): ProvisionalDraw | null {
  if (before === after) return { result, drawn: [], removed: [] };
  // A draw that cannot be made never stops the edit: it waits for its build.
  try {
    const plan = predictedOrBooleans(before, after, result, options);
    if (!plan) return null;
    const booleans = options.meshBooleans;
    const meshes = new Map<string, MeshData | null>();
    for (const ask of plan.asks) {
      if (!booleans || booleans === true) return null;
      let made: MeshData | null | undefined;
      let refused: string | undefined;
      if (ask.whole && ask.window)
        try {
          made = booleans.local(ask.window.steps, { ...ask.window, outsideKey: objectKey(ask.window.outside) });
        } catch {
          made = undefined;
        }
      if (made === undefined && ask.whole)
        try {
          made = booleans.chain(ask.whole, ask.body, ask.outside ? { outside: ask.outside, outsideKey: objectKey(ask.outside) } : undefined);
        } catch (err) {
          refused = (err as Error).message;
        }
      if (made === undefined) {
        if (!ask.suffix) {
          options.why?.(refused ?? "a step the page cannot mesh");
          return null;
        }
        made = booleans.chain(ask.suffix, ask.body);
      }
      meshes.set(ask.body, made);
    }
    return plan.finish(meshes);
  } catch (err) {
    options.why?.((err as Error).message);
    return null;
  }
}

/**
 * The edit's plan (null when it is not one a preview draws: see the header), whose mesh booleans' chains `runner`
 * makes off the page's thread. `drawn` resolves with the draw, or null when a chain cannot be made or an edit newer
 * than `generation` was asked: the store draws it only if it lands before the edit's build.
 */
export function provisionalOffThread(before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult, options: ProvisionalOptions, runner: BooleansRunner, generation: number): ProvisionalPlan & { drawn(): Promise<ProvisionalDraw | null> } | null {
  let plan: ProvisionalPlan | null;
  try {
    plan = before === after ? null : predictedOrBooleans(before, after, result, { ...options, meshBooleans: true });
  } catch (err) {
    options.why?.((err as Error).message);
    return null;
  }
  if (!plan) return null;
  const drawn = async (): Promise<ProvisionalDraw | null> => {
    const meshes = new Map<string, MeshData | null>();
    try {
      for (const ask of plan.asks) {
        let made: MeshData | null | undefined;
        let refused: string | undefined;
        if (ask.whole && ask.window)
          try {
            made = await runner.chain(ask.window.steps, ask.body, generation, ask.window);
          } catch (err) {
            if ((err as Error).message === STALE) throw err;
            made = undefined;
          }
        if (made === undefined && ask.whole)
          try {
            made = await runner.chain(ask.whole, ask.body, generation, undefined, ask.outside ?? undefined);
          } catch (err) {
            if ((err as Error).message === STALE) throw err;
            refused = (err as Error).message;
          }
        if (made === undefined) {
          if (!ask.suffix) {
            options.why?.(refused ?? "a step the page cannot mesh");
            return null;
          }
          made = await runner.chain(ask.suffix, ask.body, generation);
        }
        meshes.set(ask.body, made);
      }
      return plan.finish(meshes);
    } catch (err) {
      options.why?.((err as Error).message);
      return null;
    }
  };
  return { ...plan, drawn };
}

/**
 * The whole chains of `doc`'s bodies that a later round follows, as its build `result` leaves them: what the booleans
 * make while nothing else is asked after a build lands (`BooleansRunner.warm`), so the first frame of the next edit of
 * such a body starts from its kept steps. The steps and their keys are the ones an edit's plan makes (`planOf`).
 */
export function warmChains(doc: ThreeDDocument, result: RebuildResult, options: Pick<ProvisionalOptions, "gcs"> = {}): { body: string; steps: ChainStep[]; outside: MeshData | null; rounds: number[] }[] {
  const now = boundDocument(doc);
  const ctx: OperandContext = { doc: now, before: now, sketches: result.sketches, holes: result.holes ?? [], gcs: options.gcs ?? null, resolved: new Map() };
  const out: { body: string; steps: ChainStep[]; outside: MeshData | null; rounds: number[] }[] = [];
  for (const b of result.bodies) {
    if (!b.featureIds.slice(1).some((id) => ["fillet", "chamfer", "shell"].includes(now.features[id]?.type ?? ""))) continue;
    const mesh = result.meshes.find((m) => m.id === b.id)?.mesh;
    try {
      const steps = bodyChain(b.featureIds, new Set(), ctx, mesh ? boundsOf(mesh) : null, null);
      if (!steps) continue;
      // The rounds whose own size an edit makes round their edges in the booleans (no window here: their query's box is
      // most of the body): what they start from is made ahead too.
      const rounds = mesh
        ? steps.flatMap((s, i) => {
            if (s.op !== "round" || s.operand.kind !== "round") return [];
            const reach = roundReach(s.operand.feature, mesh, ctx);
            return reach && windowOf(steps, mesh, reach, (f) => roundReach(f, mesh, ctx)) ? [] : [i];
          })
        : [];
      out.push({ body: b.id, steps, outside: mesh ?? null, rounds });
    } catch {
      // A body the page cannot mesh is not made ahead.
    }
  }
  return out;
}

/**
 * The edit's plan with its prediction where one draws it, else with the mesh booleans alone: a round's own size whose
 * faces the prediction cannot move (bracket40's `bottom`) is made again on meshes instead of waiting for its build.
 */
function predictedOrBooleans(before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult, options: ProvisionalOptions): ProvisionalPlan | null {
  const plan = planOf(before, after, result, options);
  return plan ?? (options.predict && options.meshBooleans ? planOf(before, after, result, { ...options, predict: false }) : null);
}

function planOf(before: ThreeDDocument, after: ThreeDDocument, result: RebuildResult, options: ProvisionalOptions): ProvisionalPlan | null {
  // The documents as the rebuild reads them: each parameter's value written into the fields it binds. A parameter's
  // change is the change of those fields.
  const was = boundDocument(before), now = boundDocument(after);
  const edit = editOf(was, now, result, options);
  if (!edit) return null;
  const { gone, moved, chained, sketches, faces } = edit;
  const goneOf = (featureIds: readonly string[]) => gone.some((id) => madeBy(featureIds, id));
  const moveOf = (featureIds: readonly string[]) => {
    for (const [id, m] of moved) if (madeBy(featureIds, id)) return m;
    return null;
  };
  // The bodies drawn anew: each body an edited step reached, its steps evaluated again on meshes (asked of the
  // booleans); or a fillet's, a chamfer's or a draft's body with its own faces moved.
  const remade = new Map<string, { mesh: MeshData | null; how: ProvisionalHow }>();
  const asks: BooleansAsk[] = [];
  if (chained.size) {
    const ctx: OperandContext = { doc: now, before: was, sketches: result.sketches, holes: result.holes ?? [], gcs: options.gcs ?? null, resolved: new Map() };
    const then: OperandContext = { ...ctx, doc: was, resolved: new Map() };
    const edited = new Set<Id>([...chained, ...sketches]);
    // Where the edit can change a body: every edited step's solid, before and after. A hole after it that looks for
    // its face and cuts only elsewhere is drilled as the last build drilled it.
    let reach: Box | null = null;
    // A through hole's or cut's length: past every body.
    const everything = result.meshes.reduce<Box | null>((b, m) => unionBox(b, boundsOf(m.mesh)), null);
    // A pattern of an edited seed changes with it: its copies are in the reach too.
    const copying = (Object.values(now.features) as Feature[]).filter((f) => (f.type === "linearPattern" || f.type === "circularPattern") && chained.has(f.seedFeature as Id)).map((f) => f.id);
    for (const id of new Set([...chained, ...copying])) {
      // A round's own size: what changes is where its edges are, in the last build's body of it.
      const roundOf = (f: Feature | undefined, c: OperandContext) => {
        const mesh = result.meshes.find((m) => m.featureIds.includes(id))?.mesh;
        return f && mesh ? roundReach(f, mesh, c) : null;
      };
      if (now.features[id]?.type === "fillet" || now.features[id]?.type === "chamfer") {
        const a = roundOf(was.features[id], then), b = roundOf(now.features[id], ctx);
        if (!a || !b) {
          reach = null;
          break;
        }
        reach = unionBox(reach, unionBox(a, b));
        continue;
      }
      const from = was.features[id] && operandOf(was.features[id]!, then, everything);
      const to = operandOf(now.features[id]!, ctx, everything);
      if (!from || !to) {
        reach = null;
        break;
      }
      reach = unionBox(reach, unionBox(operandBox(from.operand), operandBox(to.operand)));
    }
    for (const b of result.bodies) {
      if (!b.featureIds.some((id) => chained.has(id))) continue;
      const mesh = result.meshes.find((m) => m.id === b.id)?.mesh;
      // The whole lineage on meshes, its rounds made again; else (a step cannot be meshed, or a round made again on the
      // mesh) from the last build's body, where the rounds after the edit are kept as built.
      const whole = bodyChain(b.featureIds, edited, ctx, mesh ? boundsOf(mesh) : null, reach);
      const suffix = mesh ? bodySuffixChain(b.featureIds, edited, ctx, then, mesh, boundsOf(mesh), reach) : null;
      if (!whole && !suffix) {
        options.why?.("a step the page cannot mesh");
        return null;
      }
      asks.push({ body: b.id, outside: mesh ?? null, whole, suffix, window: whole && mesh && reach ? windowOf(whole, mesh, reach, (f) => roundReach(f, mesh, ctx)) : null });
    }
  }
  for (const [id, faceEdit] of faces)
    for (const b of result.meshes) {
      if (!b.featureIds.includes(id)) continue;
      const mesh = editedFaces(b.mesh, faceEdit);
      if (!mesh) return null;
      remade.set(b.id, { mesh, how: "predicted" });
    }
  return { asks, finish: (made) => drawWith(made) };

  function drawWith(made: ReadonlyMap<string, MeshData | null>): ProvisionalDraw {
    for (const ask of asks) remade.set(ask.body, { mesh: made.get(ask.body) ?? null, how: "mesh-boolean" });
    const drawn: ProvisionalDraw["drawn"] = [];
    const removed: string[] = [];
    const meshes = result.meshes.flatMap((b) => {
      const made = remade.get(b.id);
      if (goneOf(b.featureIds) || (made && !made.mesh)) {
        removed.push(b.id);
        return [];
      }
      const { instance: _instance, drawn: _drawn, ...rest } = b;
      if (made) {
        drawn.push({ id: b.id, featureIds: [...b.featureIds], how: made.how });
        return [{ ...rest, mesh: made.mesh! }];
      }
      const m = moveOf(b.featureIds);
      if (!m) return [b];
      drawn.push({ id: b.id, featureIds: [...b.featureIds], how: m.how });
      return [{ ...rest, mesh: movedTriangles(b.mesh, m.m) }];
    });
    const meshBodies = result.meshBodies.flatMap((b) => {
      if (goneOf([b.featureId])) {
        removed.push(b.id);
        return [];
      }
      const m = moveOf([b.featureId]);
      if (!m) return [b];
      drawn.push({ id: b.id, featureIds: [b.featureId], how: m.how });
      if (b.instance) return [movedInstance(b, composeMatrices(m.m, b.instance.matrix))];
      const { positions, normals } = movedTriangles({ positions: b.positions, normals: b.normals, indices: b.indices } as MeshData, m.m);
      return [{ ...b, positions, normals }];
    });
    // Each fastener stack that bears on a body drawn anew, moved or gone is seated again on the bodies as drawn, and its
    // pieces move with the seat (`./provisional-fasteners.ts`).
    if (now.fasteners?.length) {
      const changed = new Set<string>([...drawn.map((d) => d.id), ...removed]);
      if (changed.size) {
        const piecesOf = (stack: FastenerStack) => fastenerSpecs([stack]).specs[0]?.pieces.map((p) => p.id) ?? [];
        const bearsOn = bearingBodies(now, result.bodies);
        const was = (id: string) => result.meshes.find((m) => m.id === id)?.mesh ?? null;
        for (const { stack, move } of reseated(now.fasteners, bearsOn, changed, was, (id) => meshes.find((m) => m.id === id)?.mesh ?? null)) {
          const t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, move[0]!, move[1]!, move[2]!, 1];
          for (const id of piecesOf(now.fasteners.find((x) => x.id === stack)!)) {
            const at = meshes.findIndex((m) => m.id === id);
            if (at < 0) continue;
            const { instance: _i, drawn: _d, ...rest } = meshes[at]!;
            meshes[at] = { ...rest, mesh: movedTriangles(meshes[at]!.mesh, t) };
            drawn.push({ id, featureIds: [], how: "moved" });
          }
        }
      }
    }
    const errors = Object.fromEntries(Object.entries(result.errors).filter(([id]) => !gone.includes(id as Id))) as RebuildResult["errors"];
    return {
      result: {
        ...result,
        doc: { ...result.doc, features: after.features, bodyMeta: after.bodyMeta, ...(after.presentation ? { presentation: after.presentation } : {}) },
        bodies: result.bodies.filter((b) => !goneOf(b.featureIds) && remade.get(b.id)?.mesh !== null),
        meshes,
        meshBodies,
        extras: result.extras.filter((e) => !gone.includes((e as { featureId?: Id }).featureId as Id)),
        placed: result.placed.filter((p) => !gone.some((id) => p.id === id || p.id.startsWith(`${id}/`))),
        errors,
        ...(result.pending ? { pending: result.pending.filter((id) => !gone.includes(id)) } : {}),
      },
      drawn,
      removed,
    };
  }
}
