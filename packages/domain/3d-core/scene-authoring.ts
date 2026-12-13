import type { ThreeDDocument } from "./types";
import {
  captureSceneMeshTarget,
  captureSceneRouteTarget,
  resolveSceneTarget,
  type SceneTargetRef,
} from "./scene-constraints";
export { authorSceneConstraints } from "./scene-constraints";
/** Lightweight menu/picking descriptors: topology is captured only for a chosen target. */
export interface SceneTargetOption {
  key: string;
  kind:
    | "vertex"
    | "edge"
    | "face"
    | "point"
    | "line"
    | "plane"
    | "midpoint"
    | "edgeLeft"
    | "edgeRight";
  entity: string;
}
/** Both persisted base datums and authored datum features are actual scene sources. */
export function sceneTargetSources(doc: ThreeDDocument): { id: string; name: string }[] {
  const sources = new Map(
    Object.values(doc.planes).map((p) => [`plane:${p.id}`, { id: `plane:${p.id}`, name: p.name }]),
  );
  for (const f of Object.values(doc.features)) {
    if (f.suppressed) {
      if (f.type === "datumPlane") sources.delete(`plane:${f.id}`);
      continue;
    }
    if (f.type === "datumPlane")
      sources.set(`plane:${f.id}`, { id: `plane:${f.id}`, name: f.name });
    else if (["meshBody", "sketch", "pcbTrace"].includes(f.type))
      sources.set(f.id, { id: f.id, name: f.name });
  }
  return [...sources.values()];
}
export function sceneTargetOptions(doc: ThreeDDocument, sourceId: string): SceneTargetOption[] {
  if (sourceId.startsWith("plane:")) {
    const ref: SceneTargetRef = { kind: "datum", plane: sourceId.slice(6) };
    try {
      resolveSceneTarget(doc, ref);
      return [{ key: "plane", kind: "plane", entity: ref.plane }];
    } catch {
      return [];
    }
  }
  const f = doc.features[sourceId];
  if (!f || f.suppressed) return [];
  if (f.type === "meshBody") {
    if (f.positions.length > 4096 * 3 || f.indices.length > 8192 * 3) return [];
    const out: SceneTargetOption[] = Array.from({ length: f.positions.length / 3 }, (_, i) => ({
      key: `vertex:${i}`,
      kind: "vertex",
      entity: String(i),
    }));
    const edges = new Set<string>();
    for (let i = 0; i < f.indices.length; i += 3) {
      const ids = f.indices.slice(i, i + 3);
      if (ids.length !== 3) continue;
      out.push({ key: `face:${i / 3}`, kind: "face", entity: String(i / 3) });
      for (let j = 0; j < 3; j++)
        edges.add([ids[j]!, ids[(j + 1) % 3]!].sort((a, b) => a - b).join(","));
    }
    for (const edge of edges) out.push({ key: `edge:${edge}`, kind: "edge", entity: edge });
    return out;
  }
  if (f.type === "sketch" && f.plane.type === "datum")
    return [
      ...Object.keys(f.sketch.points).map((id) => ({
        key: `point:${id}`,
        kind: "point" as const,
        entity: id,
      })),
      ...Object.values(f.sketch.segments)
        .filter((s) => s.type === "line")
        .map((s) => ({ key: `line:${s.id}`, kind: "line" as const, entity: s.id })),
    ];
  if (f.type === "pcbTrace")
    return (["midpoint", "edgeLeft", "edgeRight"] as const).map((kind) => ({
      key: kind,
      kind,
      entity: f.id,
    }));
  return [];
}
export function captureSceneTargetOption(
  doc: ThreeDDocument,
  sourceId: string,
  key: string,
): SceneTargetRef {
  const option = sceneTargetOptions(doc, sourceId).find((o) => o.key === key);
  if (!option) throw new Error("Selected authored source target is missing; select it again");
  let ref: SceneTargetRef;
  if (option.kind === "plane") ref = { kind: "datum", plane: sourceId.slice(6) };
  else if (option.kind === "midpoint" || option.kind === "edgeLeft" || option.kind === "edgeRight")
    return captureSceneRouteTarget(doc, sourceId, option.kind);
  else if (option.kind === "vertex" || option.kind === "edge" || option.kind === "face") {
    const f = doc.features[sourceId]!;
    if (f.type !== "meshBody") throw new Error("Source is not a mesh");
    const vertices =
      option.kind === "face"
        ? f.indices.slice(Number(option.entity) * 3, Number(option.entity) * 3 + 3)
        : option.entity.split(",").map(Number);
    return captureSceneMeshTarget(doc, sourceId, vertices);
  } else if (option.kind === "point")
    ref = { kind: "sketchPoint", feature: sourceId, point: option.entity };
  else {
    const f = doc.features[sourceId]!;
    if (f.type !== "sketch") throw new Error("Source is not a sketch");
    const s = f.sketch.segments[option.entity];
    if (!s || s.type !== "line") throw new Error("Source line is missing");
    ref = { kind: "sketchLine", feature: sourceId, segment: s.id, endpoints: [s.a, s.b] };
  }
  resolveSceneTarget(doc, ref);
  return ref;
}
