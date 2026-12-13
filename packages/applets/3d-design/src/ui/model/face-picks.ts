/**
 * WHICH FACES A STUDY'S FACE PICK FINDS, on the bodies a rebuild made (docs/formats.md § studies: a face pick). The
 * one reading of the rule: the 3D kernel's `faces` op answers it (`eval/src/kernel-ops.ts`), the study mode draws that
 * answer, and the study runner sends the answer to the `fea` kernel, which meshes the same faces.
 *
 * A pick is `{ kind: "face", select?, signature? }`. `select` is the 3D document's face query (`TopoQuery`, answered
 * by `./select.ts`): one vocabulary for parts, checks and studies. `signature` finds the one face nearest to a face's
 * signature (a `TopoRef`'s `{ point, normal, area }`), as a fillet's picked face is found again after an edit; two
 * faces that match about equally refuse the pick. When both are given, both must hold.
 */
import type { Id } from "@commandagi/3d-core/ids";
import type { TopoQuery, TopoSignature } from "@commandagi/3d-core/types";
import type { BodyTransform } from "@commandagi/3d-core/materials";
import type { FaceHandle, OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import { faceSignature, resolveFacesAcross, type AmbiguousRef } from "./topology";
import { checkQuery, selectFaces, type FeatureSnapshot, type SelectContext } from "./select";

export interface FacePick {
  kind: "face";
  select?: TopoQuery;
  signature?: TopoSignature;
}

/** One face a pick found, with what another kernel matches it by (its centre of mass and area are OCCT's). */
export interface PickedFace {
  body: string;
  /** The face's index among `occ.getFaces(body)`: the observation's and the tessellation's face index. */
  index: number;
  type: string;
  center: Vec3;
  area: number;
  /** The outward normal at the face's middle (a plane's normal). */
  normal: Vec3;
  bbox: { min: Vec3; max: Vec3 };
}

export type PickAnswer = { faces: PickedFace[] } | { refused: string };

/** The bodies a rebuild made, as this reads them. */
export interface PickBodies {
  occ: OccApi;
  bodies: readonly { id: string; shape: ShapeHandle }[];
  snapshots?: ReadonlyMap<Id, FeatureSnapshot>;
  /** A body's placement (`bodyMeta[id].transform`), applied after its snapshots were taken. */
  transform?(body: string): BodyTransform | undefined;
}

const TYPES = new Set(["plane", "cylinder", "cone", "sphere", "torus"]);

const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** The point `p` of a placed body taken back to where the body was built (the inverse of `applyBodyTransform`). */
export function unplaced(p: Vec3, t: BodyTransform | undefined): Vec3 {
  if (!t) return p;
  let q: Vec3 = [p[0] - t.position[0], p[1] - t.position[1], p[2] - t.position[2]];
  const [qx, qy, qz, qw] = t.quaternion;
  const len = Math.hypot(qx, qy, qz);
  if (len > 1e-9) {
    const angle = -2 * Math.acos(Math.max(-1, Math.min(1, qw)));
    const k: Vec3 = [qx / len, qy / len, qz / len];
    // Rodrigues: q cos θ + (k × q) sin θ + k (k · q)(1 − cos θ).
    const c = Math.cos(angle), s = Math.sin(angle), kq = V.dot(k, q), x = V.cross(k, q);
    q = [q[0] * c + x[0] * s + k[0] * kq * (1 - c), q[1] * c + x[1] * s + k[1] * kq * (1 - c), q[2] * c + x[2] * s + k[2] * kq * (1 - c)];
  }
  const scale = t.scale && Math.abs(t.scale - 1) > 1e-9 ? t.scale : 1;
  return [q[0] / scale + t.pivot[0], q[1] / scale + t.pivot[1], q[2] / scale + t.pivot[2]];
}

function faceType(occ: OccApi, face: FaceHandle): string {
  const t = String(occ.getFaceType(face));
  return TYPES.has(t) ? t : t === "bezier" || t === "bspline" ? "spline" : "other";
}

interface Candidate {
  body: { id: string; shape: ShapeHandle };
  face: FaceHandle;
  index: number;
}

/**
 * Why a pick is not a face pick, before any body is read, or null: the refusals of `facesPicked` that need no
 * geometry. `study check` (MCP `study_check`) and the study mode ask it, so they refuse what a run refuses (CORE-41).
 */
export function facePickProblem(raw: unknown): string | null {
  const pick = raw as FacePick;
  if (!pick || typeof pick !== "object" || pick.kind !== "face") return 'a face pick is { kind: "face", select?: { … }, signature? }';
  const sel = pick.select;
  try {
    if (sel !== undefined) checkQuery("face", sel, "select");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  if (!(sel !== undefined && Object.keys(sel).length > 0) && !pick.signature) return "a face pick needs select (the 3D document's face query: normal, at, geometry, radius, area, inBox, farthest …) or a signature";
  if (pick.signature && !isVec(pick.signature.point)) return "signature is { point, normal?, area? }";
  return null;
}

/** Answer each pick on the bodies (all of them, or the ones `only` names). One pick's refusal leaves the others. */
export function facesPicked(at: PickBodies, picks: readonly unknown[], only?: readonly string[]): PickAnswer[] {
  const { occ } = at;
  const bodies = only ? at.bodies.filter((b) => only.includes(b.id)) : at.bodies;
  // A face handle is new on each `getFaces`: one list per body, so the query's answer and this one hold the same handles.
  const faceLists = new Map(bodies.map((b) => [b.shape, occ.getFaces(b.shape)] as const));
  const all: Candidate[] = bodies.flatMap((body) => faceLists.get(body.shape)!.map((face, index) => ({ body, face, index })));
  const idOf = new Map(bodies.map((b) => [b.shape, b.id] as const));
  const ctx: SelectContext = {
    occ,
    bodies: bodies.map((b) => b.shape),
    snapshot: (feature) => at.snapshots?.get(feature) ?? null,
    facesOf: (body) => faceLists.get(body) ?? occ.getFaces(body),
    unplace: (body, p) => unplaced(p, at.transform?.(idOf.get(body)!)),
  };
  const memo = new Map<FaceHandle, { type: string; center: Vec3; normal: Vec3; area: number; bbox: { min: Vec3; max: Vec3 } }>();
  const facts = (f: FaceHandle) => {
    let m = memo.get(f);
    if (!m) memo.set(f, (m = { type: faceType(occ, f), center: occ.faceCenter(f) as Vec3, normal: V.normalize(occ.faceNormal(f) as Vec3), area: occ.faceArea(f), bbox: occ.getBoundingBox(f) as { min: Vec3; max: Vec3 } }));
    return m;
  };

  const one = (raw: unknown): PickedFace[] => {
    const problem = facePickProblem(raw);
    if (problem) throw new Error(problem);
    const pick = raw as FacePick;
    const sel = pick.select;
    const tests = sel !== undefined && Object.keys(sel).length > 0;
    let faces = all;
    if (pick.signature) {
      const sig = pick.signature;
      const ambiguous: AmbiguousRef[] = [];
      const found = resolveFacesAcross(occ, ctx.bodies, [{ kind: "face", signature: sig }], ambiguous);
      if (ambiguous.length) throw new Error("two faces match the signature about equally: add a select test (normal, at) that tells them apart");
      // The face it found is another handle of one of these: the same body, the same centre and area.
      const hit = [...found.entries()].flatMap(([shape, list]) => list.map((h) => ({ shape, sig: faceSignature(occ, h) })));
      faces = faces.filter((c) => hit.some(({ shape, sig }) => shape === c.body.shape && V.dist(sig.point, facts(c.face).center) < 1e-9 && Math.abs((sig.area ?? 0) - facts(c.face).area) < 1e-9));
    }
    if (tests) {
      const chosen = new Set([...selectFaces(ctx, { kind: "face", select: sel! }, "select").values()].flat());
      faces = faces.filter((c) => chosen.has(c.face));
    }
    return faces.map((c) => ({ body: c.body.id, index: c.index, ...facts(c.face) }));
  };

  return picks.map((p) => {
    try {
      return { faces: one(p) };
    } catch (e) {
      return { refused: e instanceof Error ? e.message : String(e) };
    }
  });
}
