/** Portable Blender interchange consumer. The decoder supplies source cages and independent evaluated
 * geometry; only verified native operators are emitted. Evaluated geometry is a control, never the
 * replacement feature. Unsupported settings are refused by the decoder and native geometry errors here.
 */
import { Color, Matrix4, Quaternion, Vector3 } from "three";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { newId } from "@commandagi/3d-core/ids";
import {
  modifyMesh,
  type MeshModifierSpec,
  type ModifierMesh,
} from "@commandagi/3d-core/mesh-modifiers";
import type { ThreeDDocument, MeshBodyFeature } from "@commandagi/3d-core/types";

export const BLENDER_IMPORT_MAX_BYTES = 3 * 1024 * 1024;
export const BLENDER_IMPORT_MAX_RESULT_BYTES = 4 * 1024 * 1024;
export interface BlenderImportResult {
  document: ThreeDDocument;
  warnings: string[];
}
function refuse(message: string): never {
  throw new Error(`Blender import: ${message}`);
}
function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) refuse("invalid decoded record");
  return value as Record<string, any>;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) refuse("non-finite decoded number");
  return value;
}
function name(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 256) refuse("invalid decoded name");
  return value;
}
function geometry(
  value: unknown,
  scale: number,
): ModifierMesh & { smooth: boolean; normals: number[]; referenceIndices: number[] } {
  const raw = object(value);
  if (
    !Array.isArray(raw.positions) ||
    raw.positions.length < 9 ||
    raw.positions.length > 300_000 ||
    raw.positions.length % 3 ||
    !Array.isArray(raw.polygons) ||
    !raw.polygons.length ||
    raw.polygons.length > 100_000 ||
    typeof raw.smooth !== "boolean"
  )
    refuse("invalid decoded geometry");
  if (!Array.isArray(raw.normals) || raw.normals.length !== raw.positions.length)
    refuse("missing source normals");
  const normals = raw.normals.map(number);
  if (normals.some((value: number) => Math.abs(value) > 1.00001)) refuse("invalid source normal");
  const positions = raw.positions.map((v: unknown) => number(v) * scale);
  if (positions.some((v: number) => !Number.isFinite(v) || Math.abs(v) > 1e7))
    refuse("geometry exceeds the supported coordinate range");
  let corners = 0;
  const polygons: number[][] = raw.polygons.map((p: unknown) => {
    if (!Array.isArray(p) || p.length < 3 || p.length > 256 || new Set(p).size !== p.length)
      refuse("invalid polygon");
    corners += p.length;
    if (corners > 300_000) refuse("polygon corner budget exceeded");
    return p.map((index: unknown) => {
      if (
        !Number.isInteger(index) ||
        (index as number) < 0 ||
        (index as number) >= positions.length / 3
      )
        refuse("invalid polygon index");
      return index as number;
    });
  });
  const indices = polygons.flatMap((p) => p.slice(1, -1).flatMap((v, i) => [p[0]!, v, p[i + 2]!]));
  // The actual native validator, including finite Float32 normals, is also the import geometry gate.
  modifyMesh({ positions, polygons, indices }, { kind: "subdivide", levels: 0 });
  if (!Array.isArray(raw.triangles) || raw.triangles.length !== indices.length / 3)
    refuse("missing evaluated triangles");
  const referenceIndices = raw.triangles.flatMap((triangle: unknown) => {
    if (
      !Array.isArray(triangle) ||
      triangle.length !== 3 ||
      triangle.some((i) => !Number.isInteger(i) || i < 0 || i >= positions.length / 3)
    )
      refuse("invalid evaluated triangle");
    return triangle as number[];
  });
  return { positions, polygons, indices, normals, smooth: raw.smooth, referenceIndices };
}
function equivalent(
  native: ModifierMesh,
  expected: ModifierMesh & { referenceIndices: number[] },
): void {
  const a = native.positions,
    b = expected.positions;
  if (a.length !== b.length || native.polygons?.length !== expected.polygons?.length)
    refuse("native modifier topology differs from Blender");
  let extent = 1;
  for (let i = 0; i < b.length; i++) extent = Math.max(extent, Math.abs(b[i]!));
  const tolerance = Math.max(1e-5, extent * 2e-6); // several Float32 ULPs across two implementations
  const buckets = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let i = 0; i < b.length; i += 3) {
    const k = key(
      Math.floor(b[i]! / tolerance),
      Math.floor(b[i + 1]! / tolerance),
      Math.floor(b[i + 2]! / tolerance),
    );
    const bucket = buckets.get(k) ?? [];
    if (bucket.length >= 128) refuse("coincident geometry exceeds the comparison budget");
    bucket.push(i / 3);
    buckets.set(k, bucket);
  }
  const mapping: number[] = [],
    used = new Set<number>();
  for (let i = 0; i < a.length; i += 3) {
    const cell = [a[i]!, a[i + 1]!, a[i + 2]!].map((v) => Math.floor(v / tolerance));
    // The vertex of the same number first, when it is in place: two vertices at one place (a seam) cannot be told
    // apart by position, and a mesh whose order did not change answers by its order. The faces are compared below
    // under whatever mapping this gives, so a mapping that is wrong still refuses.
    const own = i / 3;
    if (!used.has(own) && Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!) <= tolerance) {
      mapping.push(own);
      used.add(own);
      continue;
    }
    let match = -1,
      closest = tolerance;
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          for (const j of buckets.get(key(cell[0]! + x, cell[1]! + y, cell[2]! + z)) ?? []) {
            if (used.has(j)) continue;
            const distance = Math.hypot(
              a[i]! - b[j * 3]!,
              a[i + 1]! - b[j * 3 + 1]!,
              a[i + 2]! - b[j * 3 + 2]!,
            );
            if (distance <= closest) {
              match = j;
              closest = distance;
            }
          }
        }
    if (match < 0) refuse("native modifier geometry differs from Blender");
    mapping.push(match);
    used.add(match);
  }
  const canonical = (face: number[]) => {
    let start = 0;
    for (let i = 1; i < face.length; i++) if (face[i]! < face[start]!) start = i;
    return [...face.slice(start), ...face.slice(0, start)].join(",");
  };
  const expectedFaces = expected.polygons!.map(canonical).sort();
  const actualFaces = native.polygons!.map((p) => canonical(p.map((i) => mapping[i]!))).sort();
  if (actualFaces.some((f, i) => f !== expectedFaces[i]))
    refuse("native modifier connectivity differs from Blender");
  const triangles = (indices: ArrayLike<number>, map?: number[]) => {
    const result: string[] = [];
    for (let i = 0; i < indices.length; i += 3)
      result.push(
        canonical([indices[i]!, indices[i + 1]!, indices[i + 2]!].map((v) => (map ? map[v]! : v))),
      );
    return result.sort();
  };
  const actualTriangles = triangles(native.indices, mapping),
    referenceTriangles = triangles(expected.referenceIndices);
  if (
    actualTriangles.length !== referenceTriangles.length ||
    actualTriangles.some((f, i) => f !== referenceTriangles[i])
  )
    refuse("native surface triangulation differs from Blender");
}

export function importBlenderScene(value: unknown, fileName: string): BlenderImportResult {
  const raw = object(value);
  if (
    raw.schema !== "commandagi.blender-scene.v1" ||
    !Array.isArray(raw.blenderVersion) ||
    raw.blenderVersion[0] !== 4 ||
    raw.blenderVersion[1] !== 0
  )
    refuse("unsupported decoder schema or Blender version");
  const scale = number(raw.unitScaleMm);
  if (scale <= 0 || scale > 1e6) refuse("invalid physical unit scale");
  if (
    !Array.isArray(raw.objects) ||
    !raw.objects.length ||
    raw.objects.length > 64 ||
    !Array.isArray(raw.warnings) ||
    raw.warnings.length > 256
  )
    refuse("invalid decoded scene");
  const warnings = raw.warnings.map(name);
  let doc = newDocument(fileName.replace(/\.blend$/i, ""));
  for (const value of raw.objects) {
    const obj = object(value),
      source = geometry(obj.mesh, scale),
      expected = geometry(obj.evaluated, scale);
    const id = newId("mesh"),
      label = name(obj.name);
    if (!Array.isArray(obj.matrix) || obj.matrix.length !== 16) refuse("invalid object placement");
    const matrix = new Matrix4().fromArray(obj.matrix.map(number));
    const p = new Vector3(),
      q = new Quaternion(),
      s = new Vector3();
    matrix.decompose(p, q, s);
    const rebuilt = new Matrix4().compose(p, q, s);
    if (
      [p.x * scale, p.y * scale, p.z * scale, s.x, s.y, s.z].some(
        (v) => !Number.isFinite(v) || Math.abs(v) > 1e7,
      )
    )
      refuse("object placement exceeds the supported coordinate range");
    for (let i = 0; i < source.positions.length; i++)
      if (Math.abs(source.positions[i]! * s.x) > 1e7)
        refuse("placed geometry exceeds the supported coordinate range");
    if (
      s.x <= 0 ||
      Math.abs(s.x - s.y) > 1e-7 ||
      Math.abs(s.x - s.z) > 1e-7 ||
      matrix.elements.some((v, i) => Math.abs(v - rebuilt.elements[i]!) > 1e-6)
    )
      refuse(
        "nonuniform, reflected, or sheared object placement requires an explicit transform operator",
      );
    const mat = object(obj.material);
    if (!Array.isArray(mat.color) || mat.color.length !== 3) refuse("invalid material color");
    const color = mat.color.map(number),
      roughness = number(mat.roughness),
      metalness = number(mat.metalness);
    if ([...color, roughness, metalness].some((v) => v < 0 || v > 1))
      refuse("material values exceed the supported range");
    const feature: MeshBodyFeature = {
      id,
      name: label,
      type: "meshBody",
      positions: Array.from(source.positions),
      indices: Array.from(source.indices),
      polygons: source.polygons,
      normals: source.normals,
      source: { fileName },
      sourceMaterials: [
        {
          kind: "standard",
          color: "#" + new Color().setRGB(color[0]!, color[1]!, color[2]!).getHexString(),
          roughness,
          metalness,
          flatShading: !source.smooth,
        },
      ],
      materialGroups: [{ start: 0, count: source.indices.length, materialIndex: 0 }],
    };
    doc = addFeature(doc, feature);
    doc.bodyMeta[`mesh_${id}`] = {
      transform: {
        position: [p.x * scale, p.y * scale, p.z * scale],
        quaternion: [q.x, q.y, q.z, q.w],
        scale: s.x,
        pivot: [0, 0, 0],
      },
    };
    if (!Array.isArray(obj.modifiers) || obj.modifiers.length > 32)
      refuse("modifier count exceeds supported range");
    let current: ModifierMesh = source,
      previous = id;
    for (const entry of obj.modifiers) {
      const record = object(entry),
        params = { ...object(record.modifier) };
      for (const key of ["distance", "thickness", "offset"])
        if (key in params) params[key] = number(params[key]) * scale;
      const modifier = params as MeshModifierSpec;
      current = modifyMesh(current, modifier);
      const next = newId("modifier");
      doc = addFeature(doc, {
        id: next,
        name: name(record.name),
        type: "meshModifier",
        input: previous,
        modifier,
      });
      previous = next;
    }
    try {
      equivalent(current, expected);
    } catch (error) {
      refuse(
        `${label}: ${error instanceof Error ? error.message : "native geometry could not be verified"}`,
      );
    }
  }
  return { document: doc, warnings };
}

/** Insert the verified mesh graph into a current document as one caller-owned undo transaction.
 * Every insertion gets fresh identities; input references and per-body placement remain exact. */
export function appendBlenderDocument(
  destination: ThreeDDocument,
  imported: ThreeDDocument,
): ThreeDDocument {
  const ids = Object.fromEntries(
    Object.keys(imported.features).map((id) => [id, newId("imported")]),
  );
  let result = destination;
  for (const feature of Object.values(imported.features)) {
    if (feature.type !== "meshBody" && feature.type !== "meshModifier")
      refuse("unexpected imported feature type");
    const copy = structuredClone(feature);
    copy.id = ids[feature.id]!;
    if (copy.type === "meshModifier") {
      if (!ids[copy.input] || (copy.target && !ids[copy.target]))
        refuse("imported modifier references an external feature");
      copy.input = ids[copy.input]!;
      if (copy.target) copy.target = ids[copy.target]!;
    }
    result = addFeature(result, copy);
  }
  const bodyMeta = { ...result.bodyMeta };
  for (const [id, next] of Object.entries(ids)) {
    const meta = imported.bodyMeta[`mesh_${id}`];
    if (meta) bodyMeta[`mesh_${next}`] = structuredClone(meta);
  }
  return { ...result, bodyMeta };
}
