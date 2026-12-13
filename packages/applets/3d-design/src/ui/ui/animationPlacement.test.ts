import assert from "node:assert/strict";
import test from "node:test";
import { Group, Mesh, BoxGeometry, MeshBasicMaterial, Vector3, Raycaster } from "three";
import { AnimationPlacement } from "./animationPlacement";
import { releaseMaterial } from "./released-materials";
const placement = (x: number) => ({
  position: [x, 0, 0] as [number, number, number],
  pivot: [0, 0, 0] as [number, number, number],
  quaternion: [0, 0, 0, 1] as [number, number, number, number],
  scale: 1,
});
test("animation placement composes against baked geometry and preserves parent and raycast identity", () => {
  const parent = new Group();
  parent.position.y = 7;
  const mesh = new Mesh(new BoxGeometry(2, 2, 2).translate(10, 0, 0), new MeshBasicMaterial());
  mesh.userData.bodyId = "body_0";
  parent.add(mesh);
  const preview = new AnimationPlacement();
  preview.apply([{ object: mesh, source: placement(10), target: placement(30) }]);
  parent.updateMatrixWorld(true);
  assert.deepEqual(new Vector3(10, 0, 0).applyMatrix4(mesh.matrixWorld).toArray(), [30, 7, 0]);
  assert.equal(
    new Raycaster(new Vector3(30, 7, 10), new Vector3(0, 0, -1)).intersectObject(parent, true)[0]
      ?.object,
    mesh,
  );
  preview.apply([{ object: mesh, source: placement(10), target: placement(15) }]);
  parent.updateMatrixWorld(true);
  assert.deepEqual(
    new Vector3(10, 0, 0).applyMatrix4(mesh.matrixWorld).toArray(),
    [15, 7, 0],
    "updates never accumulate the prior preview",
  );
  preview.clear();
  parent.updateMatrixWorld(true);
  assert.deepEqual(new Vector3(10, 0, 0).applyMatrix4(mesh.matrixWorld).toArray(), [10, 7, 0]);
  assert.equal(mesh.userData.bodyId, "body_0");
  assert.equal(mesh.matrixAutoUpdate, true);
});
test("native and skinned mesh placement keeps deforming vertex buffers intact", () => {
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const positions = mesh.geometry.getAttribute("position"),
    original = Array.from(positions.array);
  const preview = new AnimationPlacement();
  preview.apply([{ object: mesh, target: placement(6) }]);
  positions.setX(0, 2); // The rig consumer deforms its own source vertices each frame.
  preview.apply([{ object: mesh, target: placement(9) }]);
  assert.equal(positions.getX(0), 2);
  assert.equal(mesh.position.x, 0);
  assert.deepEqual(Array.from(positions.array).slice(1), original.slice(1));
  assert.equal(new Vector3(2, 0, 0).applyMatrix4(mesh.matrix).x, 11);
  preview.clear();
  assert.equal(positions.getX(0), 2);
});

test("bone sampling and skinning continue over a placed mesh without geometry rebuilds", async () => {
  const { newDocument } = await import("@commandagi/3d-core/document");
  const { newAnimation, ensureTrack, addKey, sampleArmaturePose } =
    await import("@commandagi/3d-core/animation");
  const { newArmature, addBone, skinMatrices, posedSkinPositions } =
    await import("@commandagi/3d-core/rig");
  const { useStore } = await import("../store/document");
  const previous = useStore.getState();
  const arm = addBone(newArmature("Rig"), { id: "root", head: [0, 0, 0], tail: [0, 10, 0] }).arm;
  const tracked = ensureTrack(
    newAnimation(),
    { kind: "bone", armatureId: arm.id, boneId: "root" },
    "Root",
  );
  const animation = addKey(
    addKey(tracked.anim, tracked.trackId, "py", 0, 0, "linear"),
    tracked.trackId,
    "py",
    5,
    10,
    "linear",
  );
  const doc = { ...newDocument("Rig"), armatures: [arm], animation };
  useStore.setState({
    doc,
    kernel: null,
    animPreview: null,
    rebuildSampledDoc: null,
    rebuilding: false,
  });
  try {
    useStore.getState().previewAnimAt(2.5);
    const state = useStore.getState();
    const pose = sampleArmaturePose(state.doc.animation, arm.id, state.animPreview!);
    const positions = posedSkinPositions(
      [0, 1, 0],
      { influences: 1, boneIndex: [0], weight: [1] },
      skinMatrices(arm, pose),
    );
    assert.deepEqual(Array.from(positions), [0, 6, 0]);
    assert.equal(state.rebuilding, false);
    assert.equal(state.doc, doc);
    useStore.getState().clearAnimPreview();
    assert.deepEqual(
      Array.from(
        posedSkinPositions(
          [0, 1, 0],
          { influences: 1, boneIndex: [0], weight: [1] },
          skinMatrices(arm),
        ),
      ),
      [0, 1, 0],
    );
  } finally {
    useStore.setState(previous, true);
  }
});

test("actual viewport keeps native outlines aligned when selecting again while paused", async () => {
  const { readFileSync } = await import("node:fs");
  const ts = await import("typescript");
  const THREE = await import("three");
  // Execute the real viewport class without constructing a WebGL renderer. This exercises its
  // selection/placement integration, which the standalone placement helper cannot establish.
  const file = new URL("./Viewport.tsx", import.meta.url);
  const tree = ts.createSourceFile(
    file.pathname,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const node = tree.statements.find(
    (statement) => ts.isClassDeclaration(statement) && statement.name?.text === "ViewportCtx",
  )!;
  const dispose = tree.statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "disposeObject",
  )!;
  const source = ts.transpileModule(
    `${dispose.getText(tree)}\n${node.getText(tree)}\nreturn ViewportCtx;`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  let refused: unknown;
  const state = { selectedBody: "mesh_0", mode: "model", refuseAnimPreview:(error:unknown)=>{refused=error;} };
  const Ctx = new Function("THREE", "AnimationPlacement", "releaseMaterial", source)(
    THREE,
    AnimationPlacement,
    // disposeObject hands its materials to released-materials (disposed after the next frame).
    releaseMaterial,
  );
  const ctx = Object.create(Ctx.prototype);
  Object.assign(ctx, {
    store: { getState: () => state },
    host: { dataset: {} as Record<string, string> },
    bodies: [],
    meshBodyGroup: new THREE.Group(),
    highlightGroup: new THREE.Group(),
    paintGroup: new THREE.Group(),
    hoverGroup: new THREE.Group(),
    paintTexCache: new Map([["cached", new THREE.Texture()]]),
    bodyMeta: { mesh_0: { paint: { tex: "cached" } } },
    animationPlacement: new AnimationPlacement(),
    result: { doc: {} },
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  mesh.userData.bodyId = "mesh_0";
  ctx.meshBodyGroup.add(mesh);
  const sample = {
    animation: {
      tracks: [{ target: { kind: "body", bodyId: "mesh_0" }, channels: [{ keys: [{}] }] }],
    },
    bodyMeta: { mesh_0: { transform: placement(20) } },
  };
  const center = (group: any) => {
    group.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3()).toArray();
  };
  ctx.rebuildPaintOverlays();
  ctx.setSelection([], []);
  ctx.setAnimationPreview(sample);
  assert.deepEqual(center(ctx.paintGroup), [20, 0, 0], "paint follows its native body");
  ctx.rebuildPaintOverlays();
  assert.deepEqual(center(ctx.paintGroup), [20, 0, 0], "paint rebuilt while paused keeps its pose");
  assert.deepEqual(center(ctx.highlightGroup), [20, 0, 0]);
  assert.deepEqual(center(ctx.meshBodyGroup), [20, 0, 0]);
  ctx.setSelection([], []);
  assert.deepEqual(
    center(ctx.highlightGroup),
    [20, 0, 0],
    "a paused reselect needs no next animation tick",
  );
  ctx.setAnimationPreview(null);
  assert.deepEqual(center(ctx.highlightGroup), [0, 0, 0]);
  assert.deepEqual(center(ctx.meshBodyGroup), [0, 0, 0]);
  assert.deepEqual(center(ctx.paintGroup), [0, 0, 0]);
  ctx.setAnimationPreview({...sample,bodyMeta:{mesh_0:{transform:{...placement(0),scale:0}}}});
  assert.match(String(refused),/invalid body placement/);
  assert.equal(ctx.animationPreviewDoc,null);
  assert.deepEqual(center(ctx.meshBodyGroup),[0,0,0]);
});

test("invalid imported placement refuses the entire sample before touching last valid geometry", () => {
  const a = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const b = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const preview = new AnimationPlacement();
  preview.apply([
    { object: a, target: placement(5) },
    { object: b, target: placement(8) },
  ]);
  const before = [a.matrix.clone(), b.matrix.clone()];
  assert.throws(
    () =>
      preview.apply([
        { object: a, target: placement(20) },
        { object: b, source: { ...placement(0), scale: 0 }, target: placement(9) },
      ]),
    /invalid body placement/,
  );
  assert.ok(a.matrix.equals(before[0]!));
  assert.ok(b.matrix.equals(before[1]!));
  preview.apply([{ object: a, source: { ...placement(0), scale: 0.01 }, target: placement(2) }]);
  assert.equal(a.matrix.elements[12], 2);
});
