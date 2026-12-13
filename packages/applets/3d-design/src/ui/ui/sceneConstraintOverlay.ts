import * as THREE from "three";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { resolveSceneTarget, type SceneTargetRef } from "@commandagi/3d-core/scene-constraints";
import { captureSceneTargetOption, sceneTargetOptions } from "@commandagi/3d-core/scene-authoring";
import { bodyPlacementMatrix } from "@commandagi/3d-core/body-placement";
export type SceneOverlayPick = { constraintId: string } | { sourceId: string; key: string };
/** Disposable render-only layer. Source vertex positions never borrow the renderer's triangle atlas. */
export function buildSceneConstraintOverlay(
  doc: ThreeDDocument,
  sourceId: string | null,
  preview: SceneTargetRef | null,
  selected: string | null,
): THREE.Group {
  const group = new THREE.Group();
  const marker = (point: number[], color: number, pick?: SceneOverlayPick) => {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.7, 8, 6),
      new THREE.MeshBasicMaterial({ color, depthTest: false }),
    );
    mesh.position.fromArray(point);
    mesh.renderOrder = 1000;
    mesh.userData.scenePick = pick;
    group.add(mesh);
  };
  for (const c of doc.sceneConstraints?.constraints ?? []) {
    try {
      const a = resolveSceneTarget(doc, c.a).point,
        b = resolveSceneTarget(doc, c.b).point,
        color = c.id === selected ? 0xffff55 : 0x55ccee;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(...a),
          new THREE.Vector3(...b),
        ]),
        new THREE.LineBasicMaterial({ color, depthTest: false }),
      );
      line.renderOrder = 999;
      group.add(line);
      marker(
        a.map((v, i) => (v + b[i]!) / 2),
        color,
        { constraintId: c.id },
      );
    } catch {
      /* Refusal is shown by the panel; no guessed world-origin marker. */
    }
  }
  if (preview)
    try {
      marker(resolveSceneTarget(doc, preview).point, 0xffaa44);
    } catch {}
  if (sourceId) {
    const positions: number[] = [],
      keys: string[] = [];
    const f = doc.features[sourceId];
    if (f?.type === "meshBody" && !f.suppressed && f.positions.length <= 4096 * 3) {
      const matrix = bodyPlacementMatrix(doc.bodyMeta?.[`mesh_${f.id}`]?.transform);
      for (let i = 0; i < f.positions.length; i += 3) {
        const p = new THREE.Vector3(
          f.positions[i],
          f.positions[i + 1],
          f.positions[i + 2],
        ).applyMatrix4(matrix);
        if (!p.toArray().every(Number.isFinite)) continue;
        positions.push(...p.toArray());
        keys.push(`vertex:${i / 3}`);
      }
    } else
      for (const option of sceneTargetOptions(doc, sourceId)) {
        if (option.kind === "line") continue;
        try {
          const p = resolveSceneTarget(
            doc,
            captureSceneTargetOption(doc, sourceId, option.key),
          ).point;
          positions.push(...p);
          keys.push(option.key);
        } catch {}
      }
    if (keys.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const points = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({
          color: 0xffaa44,
          size: 7,
          sizeAttenuation: false,
          depthTest: false,
        }),
      );
      points.userData.sceneSource = { sourceId, keys };
      points.renderOrder = 1001;
      group.add(points);
    }
  }
  return group;
}
export function pickSceneConstraintOverlay(
  group: THREE.Group,
  ray: THREE.Raycaster,
): SceneOverlayPick | null {
  for (const hit of ray.intersectObjects(group.children, false)) {
    const source = hit.object.userData.sceneSource as
      | { sourceId: string; keys: string[] }
      | undefined;
    if (source && hit.index !== undefined && source.keys[hit.index])
      return { sourceId: source.sourceId, key: source.keys[hit.index]! };
    const pick = hit.object.userData.scenePick as SceneOverlayPick | undefined;
    if (pick) return pick;
  }
  return null;
}
