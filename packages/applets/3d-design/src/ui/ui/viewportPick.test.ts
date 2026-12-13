/**
 * The owner's three picking and drawing reports (2026-11-06), on the viewport's own meshes and three's Raycaster:
 * a face in front of a base plane is the face, a sketch region on a face is the region, and the sketch overlay
 * carries a depth bias. The ranking is the one `Viewport.pick` dispatches; its result goes to the real store.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { basePlaneMesh, rankPick, sketchPlaneMaterial, sketchRegionMaterial } from "./viewportPick";
import { useStore } from "../store/document";
import { newDocument } from "@commandagi/3d-core/document";

const BUILTIN = [
  { id: "XY", builtin: "XY", origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  { id: "XZ", builtin: "XZ", origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  { id: "YZ", builtin: "YZ", origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
];

/** A tilted, off-integer planar face as a tessellation gives it: float32 world positions, two triangles. */
function tiltedFace() {
  const origin = new THREE.Vector3(3.7, -2.9, 13.3);
  const n = new THREE.Vector3(0.31, -0.27, 0.91).normalize();
  const u = new THREE.Vector3(1, 0, 0).sub(n.clone().multiplyScalar(n.x)).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const at = (a: number, b: number) => origin.clone().addScaledVector(u, a).addScaledVector(v, b);
  const [c0, c1, c2, c3] = [at(-23.3, -17.1), at(19.7, -21.3), at(21.1, 18.9), at(-17.9, 22.3)];
  const geo = new THREE.BufferGeometry().setFromPoints([c0, c1, c2, c0, c2, c3]);
  const face = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  return { face, origin, n, u, v };
}

/** A region of a sketch on that face, built as `buildSketchLines` builds it: a shape in the frame, placed by matrix. */
function regionOn(frame: { origin: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3 }) {
  const shape = new THREE.Shape([new THREE.Vector2(-8.3, -6.1), new THREE.Vector2(9.7, -6.1), new THREE.Vector2(9.7, 7.9), new THREE.Vector2(-8.3, 7.9)]);
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), sketchRegionMaterial());
  mesh.applyMatrix4(new THREE.Matrix4().makeBasis(frame.u, frame.v, frame.n));
  mesh.position.copy(frame.origin);
  mesh.userData.sketchRegion = { sketchId: "sketch1", region: 0 };
  mesh.updateMatrixWorld(true);
  return mesh;
}

function camera(from: THREE.Vector3, to: THREE.Vector3) {
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
  cam.up.set(0, 0, 1);
  cam.position.copy(from);
  cam.lookAt(to);
  cam.updateMatrixWorld(true);
  return cam;
}

test("a ray through a face in front of a base plane selects the face; the plane only where nothing else is hit", () => {
  // A 40 mm plate whose top face is at z = 10, over the XY base plane; the quads span 1.3 x the model, as the viewport sizes them.
  const plate = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 10), new THREE.MeshStandardMaterial());
  plate.position.set(0, 0, 5);
  plate.updateMatrixWorld(true);
  const planes = BUILTIN.map((p) => basePlaneMesh(p, 75));
  for (const p of planes) p.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  const cam = camera(new THREE.Vector3(120, -90, 140), new THREE.Vector3(0, 0, 0));
  let faces = 0;
  let planesTaken = 0;
  for (let i = -8; i <= 8; i++) {
    for (let j = -8; j <= 8; j++) {
      ray.setFromCamera(new THREE.Vector2(i / 10, j / 10), cam);
      const faceHits = ray.intersectObject(plate, false);
      const planeHits = ray.intersectObjects(planes, false);
      const choice = rankPick({ faces: faceHits, planes: planeHits });
      if (faceHits.length) {
        faces++;
        assert.equal(choice?.kind, "face", `ray ${i},${j} met the plate and took ${choice?.kind}`);
      } else if (planeHits.length) {
        planesTaken++;
        assert.equal(choice?.kind, "plane");
      }
    }
  }
  assert.ok(faces > 20 && planesTaken > 20, `both cases sampled (faces ${faces}, planes ${planesTaken})`);
  // A part wholly on the +x side, seen from -x: the YZ quad is between the camera and the face, and the face wins.
  const side = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  side.position.set(15, 0, 0);
  side.updateMatrixWorld(true);
  ray.setFromCamera(new THREE.Vector2(0, 0), camera(new THREE.Vector3(-150, 0, 10), new THREE.Vector3(15, 0, 0)));
  const across = { faces: ray.intersectObject(side, false), planes: ray.intersectObjects(planes, false) };
  assert.ok(across.planes[0]!.distance < across.faces[0]!.distance, "the plane is in front of the face");
  assert.equal(across.planes[0]!.object.userData.planeId, "YZ");
  assert.equal(rankPick(across)?.kind, "face");

  // The store takes the face, and with a sketch armed that face is where the sketch starts.
  const previous = useStore.getState();
  try {
    useStore.setState({ selFaces: [], selEdges: [], pickingSketchPlane: true });
    useStore.getState().selectFace({ bodyId: "body_0", faceIndex: 4 }, false);
    assert.deepEqual(useStore.getState().selFaces, [{ bodyId: "body_0", faceIndex: 4 }]);
  } finally {
    useStore.setState(previous, true);
  }
});

test("a ray through a sketch region on a face selects the region, at every angle; a region under a nearer solid does not", () => {
  const { face, ...frame } = tiltedFace();
  face.updateMatrixWorld(true);
  const region = regionOn(frame);
  const ray = new THREE.Raycaster();
  const cam = camera(frame.origin.clone().addScaledVector(frame.n, 160).add(new THREE.Vector3(70, -40, 20)), frame.origin);
  let sampled = 0;
  for (let i = -6; i <= 6; i++) {
    for (let j = -6; j <= 6; j++) {
      ray.setFromCamera(new THREE.Vector2(i / 60, j / 60), cam);
      const regions = ray.intersectObject(region, false);
      const faces = ray.intersectObject(face, false);
      if (!regions.length || !faces.length) continue;
      sampled++;
      assert.equal(rankPick({ sketchRegions: regions, faces })?.kind, "sketchRegion", `ray ${i},${j}`);
    }
  }
  assert.ok(sampled > 50, `rays through the region: ${sampled}`);

  // A block 0.5 mm over the region hides it: the block's face is taken.
  ray.setFromCamera(new THREE.Vector2(0, 0), cam);
  const regionHits = ray.intersectObject(region, false);
  const lid = { ...ray.intersectObject(face, false)[0]!, distance: regionHits[0]!.distance - 0.5 };
  assert.equal(rankPick({ sketchRegions: regionHits, faces: [lid] })?.kind, "face");
});

test("the sketch plane and its regions carry a depth bias toward the camera", () => {
  for (const material of [sketchPlaneMaterial(), sketchRegionMaterial()]) {
    assert.equal(material.polygonOffset, true);
    assert.ok(material.polygonOffsetFactor < 0 && material.polygonOffsetUnits < 0, "offset toward the camera");
    assert.equal(material.depthWrite, false, "a translucent overlay does not hide what is drawn after it");
  }
  // The viewport draws the active plane and the regions with these materials, not with its own.
  const viewport = readFileSync(new URL("./Viewport.tsx", import.meta.url), "utf8");
  assert.match(viewport, /new THREE\.Mesh\(planeGeo, sketchPlaneMaterial\(\)\)/);
  assert.match(viewport, /new THREE\.Mesh\(new THREE\.ShapeGeometry\(shape\), sketchRegionMaterial\(\)\)/);
});

test("a sketch started on a picked face leaves its body unselected, so the body's gizmo does not cover the sketch", () => {
  const previous = useStore.getState();
  try {
    const doc = newDocument("Face sketch");
    useStore.setState({ doc, past: [], future: [], selFaces: [], selEdges: [], selectedBody: null });
    // A click on a face selects its body, then the face (Viewport.pick).
    useStore.getState().selectBody("body_0");
    useStore.getState().selectFace({ bodyId: "body_0", faceIndex: 5 }, false);
    assert.equal(useStore.getState().selectedBody, "body_0");
    useStore.getState().startSketch({ type: "datum", plane: Object.keys(doc.planes)[0]! });
    assert.equal(useStore.getState().mode, "sketch");
    assert.equal(useStore.getState().selectedBody, null);
    useStore.getState().exitSketch();
    assert.equal(useStore.getState().selectedBody, null, "after the sketch no gizmo is over it");
  } finally {
    useStore.setState(previous, true);
  }
});
