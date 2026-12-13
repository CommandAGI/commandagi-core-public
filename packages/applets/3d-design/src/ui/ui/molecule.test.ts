// @ts-nocheck — three.js typed-array probing, same treatment as the module under test.
//
// The electron-cloud layer's RENDERED result, not its inputs.
//
// Two failures this catches, both of which shipped:
//   1. The layer drew nothing. A splat is a screen-space quad whose winding the vertex shader decides, so
//      a front-face-culled material discarded every instance — the geometry was perfect and the picture
//      was empty. Asserting "a cloud was built" would have passed throughout.
//   2. The layer drew a solid wall. Splats COMPOSITE: a per-splat alpha that looks reasonable in isolation
//      accumulates over the forty splats a ray crosses into an opaque blob that hides the molecule it is
//      supposed to be around. The only meaningful quantity is the ACCUMULATED opacity along a ray, which
//      is what a viewer sees and what this measures.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildMolecule } from "./molecule";
import { promoleculeDensity } from "../../chem/electron-density";

/** Planar benzene: C–C 1.39 Å, C–H 1.09 Å radially outward. */
function benzene() {
  const positions: number[] = [];
  const elements: number[] = [];
  const bonds: number[] = [];
  const rC = 1.39;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    positions.push(rC * Math.cos(a), rC * Math.sin(a), 0);
    elements.push(6);
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const r = rC + 1.09;
    positions.push(r * Math.cos(a), r * Math.sin(a), 0);
    elements.push(1);
    bonds.push(i, 6 + i, i, (i + 1) % 6);
  }
  // Rounded to float32 up front: that is what the builder stores and what every frame-invariant assertion
  // below has to be stated against, or the test measures its own rounding rather than the renderer.
  return { positions: Array.from(new Float32Array(positions)), elements, bonds };
}

function build(representation) {
  const m = benzene();
  return buildMolecule({
    id: "t",
    featureId: "t",
    positions: new Float32Array(m.positions),
    elements: Int32Array.from(m.elements),
    bonds: Int32Array.from(m.bonds),
    chains: null,
    representation,
  });
}

function cloudOf(built) {
  let splat = null;
  built.object.traverse((n) => {
    if (n.userData?.primitiveKind === "splat") splat = n;
  });
  return splat;
}

/** `1 − Π(1−αᵢ)` over the splats a ray along +Z passes through at (x, y). What the viewer sees. */
function accumulatedOpacity(splat, x, y) {
  const geo = splat.geometry;
  const centers = geo.getAttribute("center").array;
  const rgba = geo.getAttribute("splatRgba").array;
  const sigma = Math.sqrt(geo.getAttribute("covA").array[0]);
  const count = centers.length / 3;
  let transmit = 1;
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(centers[i * 3] - x, centers[i * 3 + 1] - y);
    if (d > 2 * sigma) continue;
    transmit *= 1 - rgba[i * 4 + 3] * Math.exp(-(d * d) / (2 * sigma * sigma));
  }
  return 1 - transmit;
}

test("the electron cloud is a translucent volume, not a solid wall or an invisible one", () => {
  const built = build({ bonds: "ball-stick", electron: "cloud", nucleus: "none" });
  const splat = cloudOf(built);
  assert.ok(splat, "no electron cloud was built");

  const throughAtom = accumulatedOpacity(splat, 1.39, 0); // straight through a carbon
  const throughRing = accumulatedOpacity(splat, 0, 0); // the aromatic centre — no nucleus, real density
  const pastEdge = accumulatedOpacity(splat, 4.6, 0); // outside the molecular surface entirely

  // You must be able to SEE it…
  assert.ok(
    throughAtom > 0.12,
    `a ray through a carbon accumulated only ${(throughAtom * 100).toFixed(0)}% opacity`,
  );
  // …and see THROUGH it. Above ~0.75 the atoms behind the cloud stop reading, which is the saturation
  // failure: the layer renders as a featureless blob and the molecule inside it disappears.
  assert.ok(
    throughAtom < 0.75,
    `a ray through a carbon accumulated ${(throughAtom * 100).toFixed(0)}% opacity — saturated`,
  );
  // Denser where the atoms are than in the middle of the ring, which is what a density looks like.
  assert.ok(
    throughAtom > throughRing,
    "the cloud is not denser over an atom than over the ring centre",
  );
  assert.ok(
    pastEdge < 0.02,
    `${(pastEdge * 100).toFixed(0)}% opacity outside the molecular surface`,
  );
  built.dispose();
});

test("the cloud is a property of the density, not of the grid", () => {
  // Opacity is derived as an optical depth (σ·ρ^γ·voxel), so the accumulated result must not move when
  // the sampling changes. Two molecules of very different size get very different voxel counts; both must
  // land in the same visual band rather than one being a haze and the other a wall.
  const small = buildMolecule({
    id: "w",
    featureId: "w",
    positions: new Float32Array([0, 0, 0, 0.757, 0.586, 0, -0.757, 0.586, 0]),
    elements: Int32Array.from([8, 1, 1]),
    bonds: Int32Array.from([0, 1, 0, 2]),
    chains: null,
    representation: { bonds: "none", electron: "cloud", nucleus: "none" },
  });
  const big = build({ bonds: "none", electron: "cloud", nucleus: "none" });
  const throughO = accumulatedOpacity(cloudOf(small), 0, 0);
  const throughC = accumulatedOpacity(cloudOf(big), 1.39, 0);
  assert.ok(throughO > 0.12 && throughO < 0.75, `water's oxygen: ${(throughO * 100).toFixed(0)}%`);
  assert.ok(
    throughC > 0.12 && throughC < 0.75,
    `benzene's carbon: ${(throughC * 100).toFixed(0)}%`,
  );
  small.dispose();
  big.dispose();
});

test("a splat material is double-sided — its winding is decided by the shader, not the index order", () => {
  // The regression that made every gaussian splat in the app invisible: FrontSide (the default) means
  // three enables back-face culling, and the vertex shader places the quad's corners along projected
  // eigenvectors whose sign it does not control.
  const built = build({ bonds: "none", electron: "cloud", nucleus: "none" });
  const splat = cloudOf(built);
  assert.equal(splat.material.side, THREE.DoubleSide);
  assert.equal(splat.material.depthWrite, false, "a splat must not write depth — it is a volume");
  built.dispose();
});

test("the cloud states its own bounds, so a camera fit frames the molecule and not infinity", () => {
  // A splat geometry has no `position` attribute — the shader places every quad from `center` — so three
  // cannot derive bounds and `Box3.setFromObject` returns an empty or NaN box. Every consumer that
  // measures a scene to frame it (the studio tiles, the editor's fit) then frames nothing.
  const built = build({ bonds: "ball-stick", electron: "cloud", nucleus: "none" });
  const box = new THREE.Box3().setFromObject(built.object);
  assert.ok(!box.isEmpty(), "the built molecule has no measurable bounds");
  const size = box.getSize(new THREE.Vector3());
  for (const v of [size.x, size.y, size.z])
    assert.ok(Number.isFinite(v) && v > 0, `non-finite extent ${v}`);
  // Benzene is ~5 Å across; its 0.002 e/bohr³ envelope adds roughly an atomic radius on every side.
  assert.ok(
    size.x > 5 && size.x < 14,
    `benzene's cloud spans ${size.x.toFixed(1)} Å — not a molecule-sized box`,
  );
  built.dispose();
});

// ---------------------------------------------------------------------------------------------------
// THE CLOUD AND THE NUCLEI ARE ONE OBJECT.
//
// The bug: the atoms are re-driven every frame from the MD solver (`retarget`), the solver removes the
// cohort's net LINEAR momentum but not its ANGULAR momentum, so the molecule tumbles — and the density,
// sampled once on a grid and never moved, stayed where it was built. The sticks turned inside a stationary
// cloud whose lobes no longer pointed along any bond.
//
// The invariant below is the physics, not the plumbing: the promolecule density is a sum of SPHERICALLY
// SYMMETRIC atomic densities, so under a rigid motion (R, t) of every atom,
//
//     ρ(moved atoms ; R·p + t)  ==  ρ(original atoms ; p)        exactly, for every p.
//
// The cloud is a sampling of the right-hand side. It is therefore correct in the new frame if and only if
// its own transform is exactly the map p ↦ R·p + t. That is what these assert — at probe points, and
// against the nuclei the cloud is supposed to be wrapped around.
// ---------------------------------------------------------------------------------------------------

/** Rigidly move a flat Å position array by `q` then `t`. */
function moveRigid(positions, q, t) {
  const out = [];
  const p = new THREE.Vector3();
  for (let i = 0; i < positions.length / 3; i++) {
    p.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
      .applyQuaternion(q)
      .add(t);
    out.push(p.x, p.y, p.z);
  }
  return out;
}

/** The drawn centre of atom `i` — the translation of its instance matrix, in world space. */
function drawnAtom(built, i) {
  let mesh = null;
  built.object.traverse((n) => {
    if (n.userData?.moleculeAtoms) mesh = n;
  });
  const m = new THREE.Matrix4();
  mesh.getMatrixAt(i, m);
  mesh.updateWorldMatrix(true, false);
  return new THREE.Vector3().setFromMatrixPosition(m.premultiply(mesh.matrixWorld));
}

test("the electron cloud rides the molecule's rigid motion instead of being left behind", () => {
  const mol = benzene();
  const built = build({ bonds: "ball-stick", electron: "cloud", nucleus: "none" });
  const cloud = cloudOf(built);
  assert.ok(cloud, "no electron cloud was built");

  // A tumble like the one MD hands it: a 37° rotation about a general axis, plus a drift.
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 2, 3).normalize(), 0.6458);
  const t = new THREE.Vector3(0.4, -0.25, 0.8);
  const moved = moveRigid(mol.positions, q, t);
  built.retarget(moved);
  built.object.updateMatrixWorld(true);

  // 1. Rigid motion is carried by the TRANSFORM, not by a resample: the same GPU cloud, moved.
  assert.equal(
    cloudOf(built),
    cloud,
    "a rigid motion resampled the density instead of transforming it",
  );

  // 2. The density seen at the cloud's new location is the density the moved atoms actually have.
  const elements = Int32Array.from(mol.elements);
  const before = new Float64Array(mol.positions);
  const after = Float64Array.from(moved);
  const probes = [
    [0, 0, 0],
    [1.39, 0, 0],
    [0.7, 0.7, 0.35],
    [2.1, 1.2, -0.6],
  ];
  let anyMoved = false;
  for (const [px, py, pz] of probes) {
    const sampled = promoleculeDensity(elements, before, px, py, pz);
    const world = new THREE.Vector3(px, py, pz).applyMatrix4(cloud.matrixWorld);
    const here = promoleculeDensity(elements, after, world.x, world.y, world.z);
    assert.ok(
      Math.abs(here - sampled) <= 1e-7 * Math.max(sampled, 1e-4),
      `the cloud's frame is wrong at (${px}, ${py}, ${pz}): it shows ρ=${sampled} where ρ=${here}`,
    );
    // The must-fail control: this probe is only meaningful if the motion actually changed the field at
    // the UNtransformed point — otherwise an identity transform (the bug) would pass the assert above.
    const stale = promoleculeDensity(elements, after, px, py, pz);
    if (Math.abs(stale - sampled) > 0.02 * Math.max(sampled, 1e-3)) anyMoved = true;
  }
  assert.ok(
    anyMoved,
    "the probe set cannot tell a moved cloud from a stationary one — it proves nothing",
  );

  // 3. Stated the other way round: the cloud's frame carries the SAMPLED nuclei onto the DRAWN nuclei, so
  //    the volume and the ball-and-stick model are one object under one transform.
  for (let i = 0; i < mol.elements.length; i++) {
    const sampledCentre = new THREE.Vector3(
      mol.positions[i * 3],
      mol.positions[i * 3 + 1],
      mol.positions[i * 3 + 2],
    ).applyMatrix4(cloud.matrixWorld);
    assert.ok(
      sampledCentre.distanceTo(drawnAtom(built, i)) < 1e-4,
      `atom ${i}: the cloud's frame and the atom's drawn position disagree`,
    );
  }
  built.dispose();
});

test("a conformational change resamples the density — a rigid transform cannot express it", async () => {
  const mol = benzene();
  const built = build({ bonds: "ball-stick", electron: "cloud", nucleus: "none" });
  const first = cloudOf(built);
  assert.ok(first);

  // Not a motion of the molecule: a motion WITHIN it. A uniform 25% expansion has no rigid part at all
  // (best-fit rotation is the identity), so there is no transform that could put the old field in the
  // right place — the field itself is a different shape and has to be recomputed.
  const stretched = Array.from(mol.positions, (c) => c * 1.25);
  // The resample settles at ELECTRON_RESAMPLE_MS rather than running on the frame that asks for it.
  await new Promise((r) => setTimeout(r, 260));
  built.retarget(stretched);
  built.object.updateMatrixWorld(true);

  const second = cloudOf(built);
  assert.notEqual(second, first, "an internal geometry change was passed off as a rigid transform");
  // A resample lands in the atoms' current frame, so it needs no transform of its own.
  assert.ok(second.position.length() < 1e-6 && Math.abs(second.quaternion.w - 1) < 1e-6);
  // …and it is a picture of the STRETCHED molecule: dense over a carbon at its new radius, thin at the old.
  assert.ok(
    accumulatedOpacity(second, 1.39 * 1.25, 0) > 0.12,
    "the resampled cloud is not over the moved carbon",
  );
  built.dispose();
});

test("no cloud is built when the layer is off, and the atoms still are", () => {
  const off = build({ bonds: "ball-stick", electron: "none", nucleus: "none" });
  assert.equal(cloudOf(off), null, "an off layer still cost a density grid");
  let atoms = 0;
  off.object.traverse((n) => {
    if (n.userData?.moleculeAtoms) atoms++;
  });
  assert.equal(atoms, 1);
  off.dispose();
});
