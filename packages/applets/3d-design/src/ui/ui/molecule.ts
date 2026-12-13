// @ts-nocheck — three.js-heavy tight loops over typed arrays; predates our stricter tsconfig
// (noUncheckedIndexedAccess). Same treatment as primitives.ts / rebuild.ts in this editor.
//
// Ball-and-stick / space-filling molecular renderer for the 3D viewport.
//
// A `MoleculeFeature` is decoded by rebuild.ts into a plain-typed-array ExtraPrimitive variant
// (kind:"molecule"): per-atom positions (Ångström), per-atom atomic numbers, and an optional flat
// bond list. This module turns that into a ready-to-add three.js `Object3D` (a Group of two
// InstancedMeshes: one for atom spheres, one for bond cylinders) plus a disposal hook.
//
// Design notes:
//   - Coordinate system is Z-up (camera.up = (0,0,1)). Atoms render at their TRUE Ångström coordinates
//     (1 scene unit = 1 Å) — no per-molecule scale-to-fit, so relative sizes are honest and this matches
//     the live-MD frame (simViz/molecule.ts) exactly, letting a workspace lay out many molecules in one
//     scene by pre-offsetting their coordinates. The camera's fit() handles framing + the orbit pivot.
//   - Atoms are one InstancedMesh of a unit sphere (radius 1), per-instance scaled to the CPK
//     covalent radius (× a ball factor) and per-instance CPK-colored. One draw call for all atoms.
//   - Bonds are one InstancedMesh of a unit Y-cylinder, per-instance matrix = translate(midpoint) ·
//     rotate((0,1,0)→dir) · scale(r, length, r). Neutral gray.
//   - If the incoming bond list is empty (XYZ / PDB-without-CONECT), bonds are inferred by distance
//     using a uniform spatial-hash grid so large molecules stay ~O(N) rather than O(N²).
//
// PURE builder: no store, no React; the only side effects are GPU allocations freed via `dispose`.

import * as THREE from "three";
import { buildSplatObject } from "./splatRenderer";
import {
  BOHR_IN_ANGSTROM,
  DENSITY_BOND_ISO,
  DENSITY_SURFACE_ISO,
  atomDensity,
  atomElectrons,
  atomRadiusAtDensity,
} from "../../chem/electron-density";

/** One built primitive, ready to add to a scene group. Mirrors primitives.ts `BuiltPrimitive`. */
export interface BuiltPrimitive {
  /** Add this to the scene group. */
  object: THREE.Object3D;
  /** Called each frame with the active camera when present; optional (molecules don't need it). */
  update?: (camera: THREE.Camera) => void;
  /**
   * Re-drive the built atom/bond instances from a NEW flat 3N Ångström position array, in the same atom
   * order the primitive was built from. This is how live molecular dynamics animates a molecule without
   * reallocating a single GPU buffer: the solver owns the positions, this owns the picture. Topology,
   * colors and radii are unchanged — a step that changes those is a rebuild, not a retarget.
   *
   * The electron-density cloud is re-driven too, but not the same way: it follows the RIGID part of the
   * motion on its own transform (exact and free) and resamples its grid only when the molecule's internal
   * geometry has genuinely changed. See the note above the cloud in `buildMolecule`.
   */
  retarget?: (positions: Float32Array | number[]) => void;
  /** Free GPU resources (geometries/materials). */
  dispose: () => void;
}

/**
 * Structural shape of the decoded molecule primitive. Kept as a local type (rather than importing
 * ExtraPrimitive from rebuild.ts) so this module stays decoupled from the rebuild decoder — rebuild
 * is edited separately and its `{ kind:"molecule", ... }` variant is structurally assignable here.
 */
export interface MoleculeData {
  id: string;
  featureId: string;
  /** 3N floats: (x,y,z) per atom, in Ångström. */
  positions: Float32Array;
  /** N ints: atomic number per atom (H=1, C=6, …). */
  elements: Int32Array;
  /** Flat atom-index pairs (2 per bond); may be empty → bonds are inferred by distance. */
  bonds: Int32Array;
  /** Optional per-atom chain id (unused by the renderer today; reserved for future chain coloring). */
  chains: Int32Array | null;
  /** Composable view layers (bonds / electron / nucleus). Undefined → classic ball-and-stick. */
  representation?: {
    bonds?: "none" | "wire" | "ball-stick" | "spacefill";
    electron?: "none" | "cloud";
    nucleus?: "none" | "nuclei";
  };
}

// ---------------------------------------------------------------------------------------------------
// CPK element table: color + covalent radius (Å), keyed by atomic number.
// ---------------------------------------------------------------------------------------------------

interface ElementInfo {
  /** CPK color as a 0xRRGGBB hex. */
  color: number;
  /** Covalent radius in Ångström (used for the space-filling reference + distance-based bond inference). */
  radius: number;
}

// Standard CPK coloring + single-bond covalent radii (Cordero et al., rounded). Only the common
// elements are enumerated; anything else falls back to `FALLBACK` below.
const ELEMENTS: Record<number, ElementInfo> = {
  1: { color: 0xffffff, radius: 0.31 }, // H  — white
  2: { color: 0xd9ffff, radius: 0.28 }, // He — pale cyan
  3: { color: 0xcc80ff, radius: 1.28 }, // Li — violet
  4: { color: 0xc2ff00, radius: 0.96 }, // Be
  5: { color: 0xffb5b5, radius: 0.84 }, // B  — salmon
  6: { color: 0x333333, radius: 0.76 }, // C  — dark gray
  7: { color: 0x3050f8, radius: 0.71 }, // N  — blue
  8: { color: 0xff0d0d, radius: 0.66 }, // O  — red
  9: { color: 0x90e050, radius: 0.57 }, // F  — green
  10: { color: 0xb3e3f5, radius: 0.58 }, // Ne
  11: { color: 0xab5cf2, radius: 1.66 }, // Na — violet
  12: { color: 0x8aff00, radius: 1.41 }, // Mg — green
  13: { color: 0xbfa6a6, radius: 1.21 }, // Al
  14: { color: 0xf0c8a0, radius: 1.11 }, // Si — tan
  15: { color: 0xff8000, radius: 1.07 }, // P  — orange
  16: { color: 0xffff30, radius: 1.05 }, // S  — yellow
  17: { color: 0x1ff01f, radius: 1.02 }, // Cl — green
  18: { color: 0x80d1e3, radius: 1.06 }, // Ar
  19: { color: 0x8f40d4, radius: 2.03 }, // K  — violet
  20: { color: 0x3dff00, radius: 1.76 }, // Ca — green
  24: { color: 0x8a99c7, radius: 1.39 }, // Cr
  25: { color: 0x9c7ac7, radius: 1.39 }, // Mn
  26: { color: 0xe06633, radius: 1.32 }, // Fe — orange-brown
  27: { color: 0xf090a0, radius: 1.26 }, // Co
  28: { color: 0x50d050, radius: 1.24 }, // Ni
  29: { color: 0xc88033, radius: 1.32 }, // Cu — copper
  30: { color: 0x7d80b0, radius: 1.22 }, // Zn — slate blue
  35: { color: 0xa62929, radius: 1.2 }, // Br — dark red/brown
  53: { color: 0x940094, radius: 1.39 }, // I  — violet
};

/** Unknown element: pink/gray sphere with a generous radius so it still bonds sensibly. */
const FALLBACK: ElementInfo = { color: 0xff69b4, radius: 0.7 };

/** Look up CPK color + covalent radius for an atomic number, falling back for unknowns. */
function elementInfo(atomicNumber: number): ElementInfo {
  return ELEMENTS[atomicNumber] ?? FALLBACK;
}

// ---------------------------------------------------------------------------------------------------
// Tunables (all in the units noted).
// ---------------------------------------------------------------------------------------------------

/** Ball radius = covalent radius × this (ball-and-stick look; 1.0 would be space-filling). */
const BALL_FACTOR = 0.35;
/** Space-filling: covalent radius × this ≈ the van der Waals envelope (covalent≈0.76Å, vdW≈1.7Å for C). */
const SPACEFILL_FACTOR = 2.1;
/** Wireframe: small ball nodes so the sticks read as a line drawing. */
const WIRE_BALL_FACTOR = 0.13;
/** Nucleus dot radius = covalent radius × this (a tiny bright point at each atomic center). */
const NUCLEUS_FACTOR = 0.08;
/** Nucleus dot color — warm near-white, so nuclei read as bright points against a dim electron cloud. */
const NUCLEUS_COLOR = 0xfff2cc;
/** Electron cloud: translucent soft blue, rendered as a VOLUMETRIC gaussian-splat density field. */
const ELECTRON_COLOR = 0x66aaff;
/**
 * Target voxel edge (Å) for the density field. Chosen against the physics rather than the frame budget:
 * the promolecule density's shortest meaningful feature is the valence shell of a first-row atom, whose
 * 0.001-contour sits ~1.5 Å from the nucleus, so ~0.16 Å resolves the envelope and the bond region without
 * aliasing the nuclear cusp into a single voxel.
 */
const ELECTRON_VOXEL_ANGSTROM = 0.16;
/** Hard ceiling on emitted splats. A larger molecule coarsens its grid rather than melting the GPU. */
const ELECTRON_SPLAT_BUDGET = 90_000;
/** Each splat's per-axis stddev as a fraction of the voxel spacing — >0.5 so neighbours overlap and the
 *  field reads as a continuous volume rather than a lattice of dots. */
const ELECTRON_SPLAT_SIGMA = 0.62;
/**
 * The TRANSFER FUNCTION — density to per-splat opacity.
 *
 * Splats composite, so a per-splat alpha is not an opacity: what the viewer sees along a ray is
 * `1 − Π(1−αᵢ)`, and a value that looks right on one splat saturates to a solid wall over the forty of
 * them a ray crosses. So opacity is derived as an OPTICAL DEPTH the way volume rendering does it —
 *
 *     α = 1 − exp(−σ · (ρ/ρ_bond)^γ · voxel)
 *
 * — which makes the accumulated result a property of the density and the path, not of the grid: halve
 * the voxel edge and you get twice as many splats each half as deep, and the picture is unchanged.
 *
 * `γ < 1` is a compression, and it is the one number here that is a CHOICE rather than a measurement.
 * It exists because the density spans two and a half decades between the two contours the layer shows,
 * and a τ linear in ρ renders the envelope invisible while the bonding region saturates — you would see
 * a hard ball and nothing of the shape. It is a transfer function, which is the honest name for it; it
 * is not the physics, and no reading should be taken off the opacity.
 */
const ELECTRON_OPACITY_SIGMA = 0.075;
const ELECTRON_OPACITY_GAMMA = 0.32;
/**
 * How often the density may be RESAMPLED while the molecule is moving, in milliseconds.
 *
 * A resample walks the whole grid and re-evaluates every atom's Slater shells at every voxel, so it is
 * orders of magnitude more expensive than the frame that asks for it. It is only ever reached when the
 * motion is genuinely non-rigid (see the superposition note in `buildMolecule`) — rigid motion is carried
 * exactly by the cloud's own transform and never resamples — and even then it settles at this rate rather
 * than fighting the frame loop, which is the same 220 ms settle the studio debounces live rebuilds with.
 */
const ELECTRON_RESAMPLE_MS = 220;
/** Bond cylinder radius (Å). Matched to the live-MD renderer (`simViz/molecule.ts`) so the static and
 *  animated pictures of the same molecule are the same picture — they had drifted to 0.15 and 0.09, and at
 *  0.15 a stick was more than half the width of a carbon ball, which reads as a chain of sausages rather
 *  than as ball-and-stick. */
const BOND_RADIUS_SCALED = 0.09;
/** Thin bond radius for the wireframe representation. */
const WIRE_BOND_RADIUS_SCALED = 0.05;
/** Two atoms are bonded (when inferring) if their distance < (rA + rB) × this, in Å. */
const BOND_TOLERANCE = 1.3;
/** Safety cap on inferred bonds so a pathological input can't blow up memory. */
const MAX_INFERRED_BONDS = 500_000;
/** Neutral gray for bond cylinders. */
const BOND_COLOR = 0x808080;

// ---------------------------------------------------------------------------------------------------
// Builder.
// ---------------------------------------------------------------------------------------------------

/**
 * Build a renderable three.js Group (atoms + bonds InstancedMeshes) for one molecule primitive.
 * Returns a `BuiltPrimitive` — add `.object` to the scene, call `.dispose()` to free GPU resources.
 */
export function buildMolecule(e: MoleculeData): BuiltPrimitive {
  const atomCount = e.elements.length;

  const group = new THREE.Group();
  group.userData.featureId = e.featureId;
  group.userData.primitiveKind = "molecule";

  // --- 1. TRUE dimensions: render atoms at their real Ångström coordinates. ---
  // No per-molecule normalization — a large molecule reads larger than a small one (true relative size,
  // which a fixed 120mm scale-to-fit destroyed), and this is the SAME raw-Å frame the live-MD path
  // (simViz/molecule.ts) renders in. So the static and live copies line up exactly — no size/position
  // jump when dynamics starts — and a WORKSPACE can lay out many molecules in one scene simply by
  // pre-offsetting their coordinates. The camera's fit() frames whatever bounds result and orbits their
  // center, so a molecule sitting off the origin still frames and auto-rotates cleanly.
  const scale = 1;
  const wx = (i: number) => e.positions[i * 3];
  const wy = (i: number) => e.positions[i * 3 + 1];
  const wz = (i: number) => e.positions[i * 3 + 2];

  const disposables: { dispose: () => void }[] = [];
  /** Per-layer position re-drivers; see BuiltPrimitive.retarget. */
  const retargets: ((positions: Float32Array | number[]) => void)[] = [];

  // The three composable view layers; each defaults to the classic ball-and-stick baseline so an
  // untagged molecule renders exactly as it always did.
  const rep = e.representation ?? {};
  const bondsMode = rep.bonds ?? "ball-stick";
  const electronMode = rep.electron ?? "none";
  const nucleusMode = rep.nucleus ?? "none";

  // Shared scratch (reused across every layer's instancing loop).
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const scaleVec = new THREE.Vector3();
  const posVec = new THREE.Vector3();
  const color = new THREE.Color();

  // --- Atom / nucleus spheres — one InstancedMesh per layer, per-instance scaled + colored. ---
  // Factor is the covalent-radius multiplier for the atom radius; `pickable` tags the mesh as the atom
  // hover/click target (instanceId === atom index in feature order — the pick contract every path shares).
  const buildSpheres = (
    factor: number,
    colorOf: (info: ElementInfo) => number,
    pickable: boolean,
  ): void => {
    if (atomCount === 0) return;
    const geo = new THREE.SphereGeometry(1, 16, 12);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: false,
      roughness: 0.35,
      metalness: 0.1,
    });
    disposables.push(geo, mat);
    const mesh = new THREE.InstancedMesh(geo, mat, atomCount);
    mesh.count = atomCount;
    mesh.userData.featureId = e.featureId;
    mesh.userData.primitiveKind = "molecule";
    if (pickable) mesh.userData.moleculeAtoms = true;
    for (let i = 0; i < atomCount; i++) {
      const info = elementInfo(e.elements[i]);
      const r = info.radius * factor * scale;
      posVec.set(wx(i), wy(i), wz(i));
      scaleVec.set(r, r, r);
      m.compose(posVec, q.identity(), scaleVec);
      mesh.setMatrixAt(i, m);
      color.setHex(colorOf(info));
      // setColorAt allocates instanceColor lazily; guard so headless construction never throws.
      try {
        mesh.setColorAt(i, color);
      } catch {
        /* no instanceColor support in this context — spheres just render untinted */
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
    retargets.push((pos) => {
      const lm = new THREE.Matrix4();
      const lq = new THREE.Quaternion();
      const lp = new THREE.Vector3();
      const ls = new THREE.Vector3();
      for (let i = 0; i < atomCount; i++) {
        const r = elementInfo(e.elements[i]).radius * factor * scale;
        lp.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        ls.set(r, r, r);
        lm.compose(lp, lq, ls);
        mesh.setMatrixAt(i, lm);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    });
  };

  // The bond layer's atoms: space-filling vdW spheres, ball-and-stick balls, small wire nodes, or none.
  const ballFactor =
    bondsMode === "spacefill"
      ? SPACEFILL_FACTOR
      : bondsMode === "wire"
        ? WIRE_BALL_FACTOR
        : bondsMode === "ball-stick"
          ? BALL_FACTOR
          : null;
  const atomsPickable = ballFactor !== null;
  if (ballFactor !== null) buildSpheres(ballFactor, (info) => info.color, true);
  // Nucleus layer: tiny bright points at each center. When the bond layer draws no atoms, the nuclei
  // become the pick target so a nuclei-only view is still clickable.
  if (nucleusMode === "nuclei") buildSpheres(NUCLEUS_FACTOR, () => NUCLEUS_COLOR, !atomsPickable);

  // --- Bonds — only for the stick representations ("ball-stick" / "wire"). ---
  if (bondsMode === "ball-stick" || bondsMode === "wire") {
    const bondPairs = e.bonds.length >= 2 ? e.bonds : inferBonds(e, atomCount);
    const bondCount = Math.floor(bondPairs.length / 2);
    if (bondCount > 0) {
      const stickR = bondsMode === "wire" ? WIRE_BOND_RADIUS_SCALED : BOND_RADIUS_SCALED;
      // Unit cylinder aligned to +Y, height 1, radius 1. Per-instance scaled (r, length, r) and rotated.
      const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
      const bondMat = new THREE.MeshStandardMaterial({
        color: BOND_COLOR,
        roughness: 0.35,
        metalness: 0.1,
      });
      disposables.push(cylGeo, bondMat);

      const bonds = new THREE.InstancedMesh(cylGeo, bondMat, bondCount);
      bonds.count = bondCount;
      bonds.userData.featureId = e.featureId;
      bonds.userData.primitiveKind = "molecule";

      const yAxis = new THREE.Vector3(0, 1, 0);
      const dir = new THREE.Vector3();
      const mid = new THREE.Vector3();
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();

      let w = 0;
      // The written atom-index pairs, in instanceId order — bonds can be skipped below, so instanceId is
      // NOT the input pair index. A picked bond resolves through this (see userData.moleculeBonds).
      const writtenPairs: number[] = [];
      for (let k = 0; k < bondCount; k++) {
        const ia = bondPairs[k * 2];
        const ib = bondPairs[k * 2 + 1];
        // Skip malformed / out-of-range indices defensively.
        if (ia < 0 || ib < 0 || ia >= atomCount || ib >= atomCount) continue;
        a.set(wx(ia), wy(ia), wz(ia));
        b.set(wx(ib), wy(ib), wz(ib));
        dir.subVectors(b, a);
        const len = dir.length();
        if (len < 1e-9) continue; // coincident atoms — nothing to draw
        mid.addVectors(a, b).multiplyScalar(0.5);
        dir.normalize();
        // Orient the cylinder's +Y to point along the bond direction.
        q.setFromUnitVectors(yAxis, dir);
        scaleVec.set(stickR, len, stickR);
        m.compose(mid, q, scaleVec);
        bonds.setMatrixAt(w, m);
        writtenPairs.push(ia, ib);
        w++;
      }
      // Some instances may have been skipped (malformed) — shrink the visible count to what we wrote.
      bonds.count = w;
      const pairs = Uint32Array.from(writtenPairs);
      bonds.userData.moleculeBonds = pairs;
      bonds.instanceMatrix.needsUpdate = true;
      group.add(bonds);
      retargets.push((pos) => {
        const lm = new THREE.Matrix4();
        const lq = new THREE.Quaternion();
        const ld = new THREE.Vector3();
        const lmid = new THREE.Vector3();
        const la = new THREE.Vector3();
        const lb = new THREE.Vector3();
        const ls = new THREE.Vector3();
        const up = new THREE.Vector3(0, 1, 0);
        for (let k = 0; k < w; k++) {
          const ia = pairs[k * 2];
          const ib = pairs[k * 2 + 1];
          la.set(pos[ia * 3], pos[ia * 3 + 1], pos[ia * 3 + 2]);
          lb.set(pos[ib * 3], pos[ib * 3 + 1], pos[ib * 3 + 2]);
          ld.subVectors(lb, la);
          const len = ld.length();
          if (len < 1e-9) continue;
          lmid.addVectors(la, lb).multiplyScalar(0.5);
          ld.normalize();
          lq.setFromUnitVectors(up, ld);
          ls.set(stickR, len, stickR);
          lm.compose(lmid, lq, ls);
          bonds.setMatrixAt(k, lm);
        }
        bonds.instanceMatrix.needsUpdate = true;
        bonds.computeBoundingSphere();
      });
    }
  }

  // --- Electron cloud — a VOLUMETRIC translucent electron-density field, drawn as gaussian splats.
  //     Generated lazily, only when the layer is on, in the SAME true-Å frame as the atoms so it aligns.
  //     A splat sub-layer needs a per-frame update(camera) (focal refresh + depth sort), so we fold its
  //     update/dispose into the molecule's. ---
  //
  // KEEPING IT IN THE ATOMS' FRAME. The cloud is a SAMPLED field: a grid of splats frozen in whatever
  // frame the atoms were in when it was sampled. The atoms are not frozen — `retarget` re-drives them from
  // the MD solver every frame, and that solver removes the cohort's net LINEAR momentum but not its
  // ANGULAR momentum, so a molecule tumbles as it vibrates. Left alone the sticks turned and the density
  // did not, and the two layers of the same molecule visibly came apart.
  //
  // The density is exactly rigid-body covariant — it is a sum of SPHERICALLY SYMMETRIC atomic densities,
  // so ρ(R·x + t) computed from the moved atoms IS ρ(x) computed from the original ones, to the last digit
  // — and it is NOT invariant under a conformational change, where the atoms move relative to each other
  // and the field genuinely has a different shape. So each retarget decomposes the motion into those two
  // parts: the best-fit rigid superposition of the sampled frame onto the current one, which the cloud
  // follows by moving its own transform (free, exact), and the residual left over, which is real internal
  // motion and can only be answered by RESAMPLING. Resampling is what the residual is measured against —
  // below one splat σ the rendered volume cannot show the difference, so nothing is recomputed.
  /** The live cloud, the geometry it was sampled from, and the residual it tolerates before resampling. */
  let cloud: BuiltPrimitive | null = null;
  let cloudRef: Float64Array | null = null;
  let cloudTolerance = 0;
  let cloudSampledMs = 0;

  /** (Re)sample the density from `pos` and hang it under `group` in that frame, at identity transform. */
  const sampleCloud = (pos: ArrayLike<number>): void => {
    if (cloud) {
      group.remove(cloud.object);
      cloud.dispose();
      cloud = null;
    }
    cloudSampledMs = nowMs();
    cloudRef = new Float64Array(atomCount * 3);
    for (let i = 0; i < atomCount * 3; i++) cloudRef[i] = pos[i];
    const next = buildElectronSplatCloud(e, atomCount, pos);
    if (!next) return;
    next.primitive.object.renderOrder = 2; // after the opaque atoms/bonds/nuclei so blending is correct
    // The splat mesh is a screen-space quad with no standard `position` attribute — keep the atom/bond
    // raycaster from ever intersecting it (picking must land on atoms/nuclei, never the cloud).
    next.primitive.object.raycast = () => {};
    group.add(next.primitive.object);
    cloud = next.primitive;
    // One splat standard deviation: the resolution the rendered volume actually has. A per-atom residual
    // below it moves no visible splat, so resampling for it would be work the viewer cannot see.
    cloudTolerance = next.voxel * ELECTRON_SPLAT_SIGMA;
  };

  if (electronMode === "cloud" && atomCount > 0) {
    // Weight the superposition by each atom's ELECTRON COUNT — the density is a sum of atomic densities,
    // so the frame the density lives in is the one its electrons define, not the one its atom indices do.
    const electronWeights = new Float64Array(atomCount);
    for (let i = 0; i < atomCount; i++) electronWeights[i] = atomElectrons(e.elements[i] ?? 6);
    sampleCloud(e.positions);
    retargets.push((pos) => {
      const fit = superposeWeighted(cloudRef, pos, electronWeights, atomCount);
      if (cloud) {
        cloud.object.position.copy(fit.position);
        cloud.object.quaternion.copy(fit.rotation);
      }
      // Rigid to within what the volume can resolve: the transform above IS the new density, exactly.
      if (fit.rmsd <= cloudTolerance) return;
      // Genuinely non-rigid — the field has a different shape and only a resample can say what it is.
      if (nowMs() - cloudSampledMs < ELECTRON_RESAMPLE_MS) return;
      sampleCloud(pos);
    });
  }

  return {
    object: group,
    update:
      electronMode === "cloud" && atomCount > 0
        ? (camera: THREE.Camera) => cloud?.update?.(camera)
        : undefined,
    retarget: retargets.length
      ? (positions) => {
          for (const r of retargets) r(positions);
        }
      : undefined,
    dispose: () => {
      cloud?.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}

/** Monotonic-ish wall clock; `performance` is absent in the headless contexts this module is tested in. */
function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * The best-fit RIGID motion carrying `ref` onto `cur` — weighted Kabsch/Horn superposition — plus the
 * weighted RMSD that is left over once it has been applied.
 *
 * Solved in Horn's closed form (*J. Opt. Soc. Am. A* **4**, 629 (1987)): build the 3×3 correlation matrix
 * `S_ab = Σ w · ref_a · cur_b` of the centred coordinates, assemble it into the symmetric 4×4 whose
 * largest-eigenvalue eigenvector is the unit quaternion of the optimal rotation, and diagonalise that by
 * cyclic Jacobi. No iteration over poses, no local minimum, and degenerate cases (a diatomic, whose
 * rotation about its own axis is genuinely unconstrained) come out as an arbitrary member of the correct
 * family rather than as a failure — which is right, because the density it carries is symmetric about that
 * axis too.
 *
 * `position`/`rotation` are stated as an Object3D pose: applying them to a point of the `ref` frame lands
 * it on the corresponding point of `cur`. The residual is then measured EXPLICITLY against that pose
 * rather than read off the eigenvalue, so a sign or convention error in the quaternion cannot hide.
 */
function superposeWeighted(
  ref: ArrayLike<number>,
  cur: ArrayLike<number>,
  weights: ArrayLike<number>,
  n: number,
): { position: THREE.Vector3; rotation: THREE.Quaternion; rmsd: number } {
  const rotation = new THREE.Quaternion();
  const position = new THREE.Vector3();
  if (n === 0) return { position, rotation, rmsd: 0 };

  let wSum = 0;
  let rx = 0,
    ry = 0,
    rz = 0,
    cx = 0,
    cy = 0,
    cz = 0;
  for (let i = 0; i < n; i++) {
    const w = weights[i];
    wSum += w;
    rx += w * ref[i * 3];
    ry += w * ref[i * 3 + 1];
    rz += w * ref[i * 3 + 2];
    cx += w * cur[i * 3];
    cy += w * cur[i * 3 + 1];
    cz += w * cur[i * 3 + 2];
  }
  if (wSum <= 0) return { position, rotation, rmsd: 0 };
  rx /= wSum;
  ry /= wSum;
  rz /= wSum;
  cx /= wSum;
  cy /= wSum;
  cz /= wSum;

  // S_ab = Σ w · (ref − centroid_ref)_a · (cur − centroid_cur)_b.
  let sxx = 0,
    sxy = 0,
    sxz = 0,
    syx = 0,
    syy = 0,
    syz = 0,
    szx = 0,
    szy = 0,
    szz = 0;
  for (let i = 0; i < n; i++) {
    const w = weights[i];
    const ax = ref[i * 3] - rx,
      ay = ref[i * 3 + 1] - ry,
      az = ref[i * 3 + 2] - rz;
    const bx = cur[i * 3] - cx,
      by = cur[i * 3 + 1] - cy,
      bz = cur[i * 3 + 2] - cz;
    sxx += w * ax * bx;
    sxy += w * ax * by;
    sxz += w * ax * bz;
    syx += w * ay * bx;
    syy += w * ay * by;
    syz += w * ay * bz;
    szx += w * az * bx;
    szy += w * az * by;
    szz += w * az * bz;
  }

  // Horn's key matrix, in (w, x, y, z) quaternion order.
  const k = Float64Array.of(
    sxx + syy + szz,
    syz - szy,
    szx - sxz,
    sxy - syx,
    syz - szy,
    sxx - syy - szz,
    sxy + syx,
    szx + sxz,
    szx - sxz,
    sxy + syx,
    -sxx + syy - szz,
    syz + szy,
    sxy - syx,
    szx + sxz,
    syz + szy,
    -sxx - syy + szz,
  );
  const q = dominantEigenvector4(k);
  rotation.set(q[1], q[2], q[3], q[0]).normalize();

  // Object3D applies world = translate(position) ∘ rotate, so position = centroid_cur − R·centroid_ref.
  position
    .set(rx, ry, rz)
    .applyQuaternion(rotation)
    .multiplyScalar(-1)
    .add(new THREE.Vector3(cx, cy, cz));

  // The residual, measured against the pose that was actually produced.
  const probe = new THREE.Vector3();
  let sq = 0;
  for (let i = 0; i < n; i++) {
    probe
      .set(ref[i * 3], ref[i * 3 + 1], ref[i * 3 + 2])
      .applyQuaternion(rotation)
      .add(position);
    const dx = probe.x - cur[i * 3];
    const dy = probe.y - cur[i * 3 + 1];
    const dz = probe.z - cur[i * 3 + 2];
    sq += weights[i] * (dx * dx + dy * dy + dz * dz);
  }
  return { position, rotation, rmsd: Math.sqrt(sq / wSum) };
}

/**
 * The eigenvector of a symmetric 4×4 (row-major) with the largest eigenvalue, by cyclic Jacobi rotations.
 * Jacobi rather than a power iteration because the matrices this is handed are routinely DEGENERATE — a
 * linear molecule's rotation about its own axis is unconstrained, and a power iteration on a repeated
 * dominant eigenvalue converges to whatever the start vector leaned toward, if it converges at all.
 */
function dominantEigenvector4(input: Float64Array): Float64Array {
  const a = Float64Array.from(input);
  const v = new Float64Array(16);
  v[0] = v[5] = v[10] = v[15] = 1;
  for (let sweep = 0; sweep < 32; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p * 4 + q] * a[p * 4 + q];
    if (off < 1e-24) break;
    for (let p = 0; p < 3; p++) {
      for (let qi = p + 1; qi < 4; qi++) {
        const apq = a[p * 4 + qi];
        if (Math.abs(apq) < 1e-18) continue;
        const theta = (a[qi * 4 + qi] - a[p * 4 + p]) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const akp = a[k * 4 + p],
            akq = a[k * 4 + qi];
          a[k * 4 + p] = c * akp - s * akq;
          a[k * 4 + qi] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) {
          const apk = a[p * 4 + k],
            aqk = a[qi * 4 + k];
          a[p * 4 + k] = c * apk - s * aqk;
          a[qi * 4 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k * 4 + p],
            vkq = v[k * 4 + qi];
          v[k * 4 + p] = c * vkp - s * vkq;
          v[k * 4 + qi] = s * vkp + c * vkq;
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (a[i * 4 + i] > a[best * 4 + best]) best = i;
  return Float64Array.of(v[best], v[4 + best], v[8 + best], v[12 + best]);
}

/**
 * The electron-cloud layer: a VOLUMETRIC gaussian-splat rendering of the molecule's PROMOLECULE ELECTRON
 * DENSITY — the sum of neutral-atom densities built from Slater-type orbitals (`sim/electron-density.ts`),
 * in electrons per bohr³.
 *
 * The layer previously sampled `Σ exp(−|r−r_i|²/2σ_i²)` with σ_i the covalent radius. That is a blob of
 * roughly the right size, not a density: wrong shape (no nuclear cusp, wrong tail), wrong relative weights
 * (a carbon and a hydrogen contributed equally), and no units, so nothing about it could be checked. The
 * density it now samples integrates to the molecule's electron count and obeys Kato's cusp condition, both
 * asserted against external values in `electron-density.test.ts`.
 *
 * Why splats, not an isosurface: total density is a FUZZY quantity with no surface. A marching-cubes shell
 * picks one threshold and draws a boundary the physics doesn't have. So we sample ρ on a grid, emit one
 * translucent gaussian per voxel above the CONVENTIONAL MOLECULAR-SURFACE contour (0.001 e/bohr³), and let
 * the overlapping splats accumulate through the EWA rasteriser into a continuous volume that is dense at
 * the cores and feathers out (VISUALIZATION.md §3 rule 4, §4). The visible envelope is therefore a
 * published landmark rather than a tuning constant.
 *
 * Sampled in the true-Å frame of the `positions` it is handed — which is the frame the atoms were in at
 * that moment, not necessarily the feature's own — so the cloud drops straight into `group` at identity.
 * Its caller keeps it in the atoms' frame afterwards (see the superposition note in `buildMolecule`).
 * Returns the `BuiltPrimitive` whose `update(camera)` drives the splat depth-sort each frame, together
 * with the VOXEL EDGE it settled on — the caller measures "has the shape changed enough to matter" against
 * the resolution the picture actually has — or null when the molecule has no density to show.
 */
function buildElectronSplatCloud(
  e: MoleculeData,
  atomCount: number,
  positions: ArrayLike<number>,
): { primitive: BuiltPrimitive; voxel: number } | null {
  const wx = (i: number) => positions[i * 3];
  const wy = (i: number) => positions[i * 3 + 1];
  const wz = (i: number) => positions[i * 3 + 2];
  // Atom centres (Å) and the box that contains their 0.001 e/bohr³ contours.
  const cxs = new Float32Array(atomCount);
  const cys = new Float32Array(atomCount);
  const czs = new Float32Array(atomCount);
  const zs = new Int32Array(atomCount);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < atomCount; i++) {
    const x = wx(i),
      y = wy(i),
      z = wz(i);
    const zi = e.elements[i] ?? 6;
    cxs[i] = x;
    cys[i] = y;
    czs[i] = z;
    zs[i] = zi;
    // Pad by this element's own surface radius rather than a shared guess — hydrogen and iodine differ by
    // a factor of two, and a shared pad either clips the big one or wastes the grid on the small one.
    const pad = atomRadiusAtDensity(zi, DENSITY_SURFACE_ISO) * BOHR_IN_ANGSTROM;
    if (x - pad < minX) minX = x - pad;
    if (y - pad < minY) minY = y - pad;
    if (z - pad < minZ) minZ = z - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y + pad > maxY) maxY = y + pad;
    if (z + pad > maxZ) maxZ = z + pad;
  }
  const spanX = Math.max(maxX - minX, 1e-3);
  const spanY = Math.max(maxY - minY, 1e-3);
  const spanZ = Math.max(maxZ - minZ, 1e-3);

  // Voxel edge: the physics-chosen resolution, coarsened only as far as the splat budget demands.
  let voxel = ELECTRON_VOXEL_ANGSTROM;
  const budgetVoxel = Math.cbrt((spanX * spanY * spanZ) / ELECTRON_SPLAT_BUDGET);
  if (budgetVoxel > voxel) voxel = budgetVoxel;
  const nx = Math.max(2, Math.ceil(spanX / voxel) + 1);
  const ny = Math.max(2, Math.ceil(spanY / voxel) + 1);
  const nz = Math.max(2, Math.ceil(spanZ / voxel) + 1);
  const sx = spanX / (nx - 1);
  const sy = spanY / (ny - 1);
  const sz = spanZ / (nz - 1);

  // Optical depth per voxel — see the transfer-function note. `voxel` enters directly, so a coarsened
  // grid keeps the same accumulated opacity instead of thinning out.
  const depthPerUnit = ELECTRON_OPACITY_SIGMA * voxel;

  const r = ((ELECTRON_COLOR >> 16) & 0xff) / 255;
  const g = ((ELECTRON_COLOR >> 8) & 0xff) / 255;
  const b = (ELECTRON_COLOR & 0xff) / 255;
  const stdX = sx * ELECTRON_SPLAT_SIGMA;
  const stdY = sy * ELECTRON_SPLAT_SIGMA;
  const stdZ = sz * ELECTRON_SPLAT_SIGMA;

  const splatCenters: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const colors: number[] = [];
  for (let k = 0; k < nz; k++) {
    const pz = minZ + k * sz;
    for (let j = 0; j < ny; j++) {
      const py = minY + j * sy;
      for (let ii = 0; ii < nx; ii++) {
        const px = minX + ii * sx;
        let rho = 0;
        for (let a = 0; a < atomCount; a++) {
          const dx = (px - cxs[a]) / BOHR_IN_ANGSTROM;
          const dy = (py - cys[a]) / BOHR_IN_ANGSTROM;
          const dz = (pz - czs[a]) / BOHR_IN_ANGSTROM;
          rho += atomDensity(zs[a], Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
        if (rho <= DENSITY_SURFACE_ISO) continue; // outside the conventional molecular surface
        const tau = depthPerUnit * Math.pow(rho / DENSITY_BOND_ISO, ELECTRON_OPACITY_GAMMA);
        splatCenters.push(px, py, pz);
        scales.push(stdX, stdY, stdZ);
        rotations.push(0, 0, 0, 1); // isotropic-per-axis ⇒ no rotation needed
        colors.push(r, g, b, 1 - Math.exp(-tau));
      }
    }
  }
  const count = scales.length / 3;
  if (count === 0) return null;

  return {
    primitive: buildSplatObject({
      kind: "splat",
      id: `${e.id}:electron`,
      featureId: e.featureId,
      count,
      positions: Float32Array.from(splatCenters),
      scales: Float32Array.from(scales),
      rotations: Float32Array.from(rotations),
      colors: Float32Array.from(colors),
      shDegree: 0,
      sh: null,
    }),
    voxel,
  };
}

// ---------------------------------------------------------------------------------------------------
// Distance-based bond inference via a uniform spatial-hash grid (≈ O(N) for well-distributed atoms).
// ---------------------------------------------------------------------------------------------------

/**
 * Infer bonds from raw Ångström coordinates: atoms i,j bond if
 *   dist(i,j) < (covRadius(i) + covRadius(j)) × BOND_TOLERANCE.
 * Atoms are bucketed into a uniform grid with cell size = the max possible bond length, so each atom
 * only tests atoms in its own + neighboring 26 cells (never all N). Returns a flat Int32Array of
 * atom-index pairs. Capped at MAX_INFERRED_BONDS.
 */
function inferBonds(e: MoleculeData, atomCount: number): Int32Array {
  if (atomCount < 2) return new Int32Array(0);

  // Max covalent radius present → max possible bond length = 2 × maxR × tolerance. This is the grid
  // cell size: any bonded pair is within one cell of each other, so neighbor search stays local.
  let maxRadius = 0;
  for (let i = 0; i < atomCount; i++) {
    const r = elementInfo(e.elements[i]).radius;
    if (r > maxRadius) maxRadius = r;
  }
  const cell = Math.max(1e-3, 2 * maxRadius * BOND_TOLERANCE);

  // Bucket atoms by integer grid coordinate. Key = "gx,gy,gz".
  const gridKey = (gx: number, gy: number, gz: number) => gx + "," + gy + "," + gz;
  const grid = new Map<string, number[]>();
  const gxOf = (i: number) => Math.floor(e.positions[i * 3] / cell);
  const gyOf = (i: number) => Math.floor(e.positions[i * 3 + 1] / cell);
  const gzOf = (i: number) => Math.floor(e.positions[i * 3 + 2] / cell);

  for (let i = 0; i < atomCount; i++) {
    const key = gridKey(gxOf(i), gyOf(i), gzOf(i));
    let bucket = grid.get(key);
    if (!bucket) grid.set(key, (bucket = []));
    bucket.push(i);
  }

  const out: number[] = [];
  for (let i = 0; i < atomCount; i++) {
    const ri = elementInfo(e.elements[i]).radius;
    const ix = e.positions[i * 3],
      iy = e.positions[i * 3 + 1],
      iz = e.positions[i * 3 + 2];
    const gx = gxOf(i),
      gy = gyOf(i),
      gz = gzOf(i);
    // Scan this atom's cell + the 26 neighbors.
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(gridKey(gx + dx, gy + dy, gz + dz));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue; // only count each unordered pair once (and never self)
            const jx = e.positions[j * 3],
              jy = e.positions[j * 3 + 1],
              jz = e.positions[j * 3 + 2];
            const ddx = ix - jx,
              ddy = iy - jy,
              ddz = iz - jz;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            const rj = elementInfo(e.elements[j]).radius;
            const cutoff = (ri + rj) * BOND_TOLERANCE;
            if (d2 < cutoff * cutoff) {
              out.push(i, j);
              if (out.length >= MAX_INFERRED_BONDS * 2) return new Int32Array(out);
            }
          }
        }
      }
    }
  }
  return new Int32Array(out);
}
