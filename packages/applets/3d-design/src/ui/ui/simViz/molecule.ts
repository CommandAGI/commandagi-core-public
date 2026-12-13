// @ts-nocheck — three.js-heavy tight loops over flat typed arrays; predates our stricter tsconfig
// (noUncheckedIndexedAccess). Same treatment as the sibling static renderer ui/molecule.ts / graph.ts.
//
// Molecular viz — renders the live atoms the molecular solver emits under `frame.points["molecular"]`.
//
// The molecular MD solver (packages/domain/sim-core/molecular.ts) integrates a velocity-Verlet
// force field over the doc's `type:"molecule"` features and exposes its live flat 3N atom positions
// (Ångström) as `frame.points["molecular"]`. This viz turns those live positions into a ball-and-stick
// CPK render: one InstancedMesh of spheres (per-element color + covalent radius) for the atoms, and one
// InstancedMesh of cylinders for the bonds — both re-driven every frame from the live positions.
//
// ATOM-ORDERING CONTRACT (must match the solver's `setMolecules`/`build`, molecular.ts lines ~147-176):
//   • The solver is seeded from `Object.values(doc.features).filter(f => f.type === "molecule")`, then
//     internally keeps only molecules with `positions.length >= 3`. We read the SAME source + filter.
//   • Atoms are concatenated in that molecule-list order in `frame.points["molecular"]`. For molecule m
//     (nAtoms = floor(positions.len/3)), local atom i lives at GLOBAL index `base+i`, where `base` is the
//     cumulative atom count of all prior molecules. Its atomic number is `m.elements[i] ?? 6` (solver
//     defaults off-table/short arrays to C).
//
// PER-MOLECULE MESHES (the pick contract): unlike the solver's flat position stream, we render ONE atom
// InstancedMesh + ONE bond InstancedMesh PER MOLECULE — each tagged with `userData.featureId = m.id`, its
// instanceId the atom's LOCAL index (0..nAtoms-1), and its bond pairs stored in LOCAL indices. This is the
// SAME contract the static builder (ui/molecule.ts) exposes, so the viewport's hover/click raycaster
// resolves a live-MD hit to the right molecule + local atom exactly as it does at rest — no special-casing.
// A merged single mesh would erase that attribution (global indices, no featureId), which it used to.
// Each mesh reads its atoms from the global stream at `base+i`; `base` is baked into the per-molecule topo.
//   Topology is cached and only rebuilt when the molecule-feature signature changes (id:posLen:elemLen:
//   bondLen:bondsMode per molecule) — each frame is a matrix-only fast path.
//
// UNITS: the solver keeps molecule coordinates in raw Ångström (no rescale), so `frame.points["molecular"]`
// is raw Å. We therefore keep our radii in raw Å too (covalent radius × ball factor, stick radius in Å) so
// atoms/bonds are self-consistent with the live positions in whatever transform the sim group carries.

import * as THREE from "three";
import { registerSimViz, type SimViz, type SimVizContext } from "./types";

/** The point-channel key the molecular solver publishes its live 3N atom positions under. */
const MOLECULAR_KEY = "molecular";

// ── CPK element table: color + covalent radius (Å), keyed by atomic number ──────────────────────────────
// Mirrors the static ball-and-stick builder (ui/molecule.ts) so the sim render matches the authored look.
interface ElementInfo {
  color: number; // CPK color, 0xRRGGBB
  radius: number; // covalent radius (Å)
}
const ELEMENTS: Record<number, ElementInfo> = {
  1: { color: 0xffffff, radius: 0.31 }, // H  — white
  2: { color: 0xd9ffff, radius: 0.28 }, // He
  3: { color: 0xcc80ff, radius: 1.28 }, // Li
  4: { color: 0xc2ff00, radius: 0.96 }, // Be
  5: { color: 0xffb5b5, radius: 0.84 }, // B
  6: { color: 0x303030, radius: 0.76 }, // C  — dark gray
  7: { color: 0x3050f8, radius: 0.71 }, // N  — blue
  8: { color: 0xff0d0d, radius: 0.66 }, // O  — red
  9: { color: 0x90e050, radius: 0.57 }, // F  — green
  10: { color: 0xb3e3f5, radius: 0.58 }, // Ne
  11: { color: 0xab5cf2, radius: 1.66 }, // Na
  12: { color: 0x8aff00, radius: 1.41 }, // Mg
  13: { color: 0xbfa6a6, radius: 1.21 }, // Al
  14: { color: 0xf0c8a0, radius: 1.11 }, // Si
  15: { color: 0xff8000, radius: 1.07 }, // P  — orange
  16: { color: 0xffff30, radius: 1.05 }, // S  — yellow
  17: { color: 0x1ff01f, radius: 1.02 }, // Cl — green
  18: { color: 0x80d1e3, radius: 1.06 }, // Ar
  19: { color: 0x8f40d4, radius: 2.03 }, // K
  20: { color: 0x3dff00, radius: 1.76 }, // Ca
  24: { color: 0x8a99c7, radius: 1.39 }, // Cr
  25: { color: 0x9c7ac7, radius: 1.39 }, // Mn
  26: { color: 0xe06633, radius: 1.32 }, // Fe
  27: { color: 0xf090a0, radius: 1.26 }, // Co
  28: { color: 0x50d050, radius: 1.24 }, // Ni
  29: { color: 0xc88033, radius: 1.32 }, // Cu
  30: { color: 0x7d80b0, radius: 1.22 }, // Zn
  35: { color: 0xa62929, radius: 1.2 }, // Br
  53: { color: 0x940094, radius: 1.39 }, // I
};
/** Unknown element: pink sphere with a generous radius (matches the solver's off-table C-mass fallback size). */
const FALLBACK: ElementInfo = { color: 0xff1493, radius: 0.7 };
const elementInfo = (z: number): ElementInfo => ELEMENTS[z] ?? FALLBACK;

// ── Tunables (raw Å, the space the live positions live in) ──────────────────────────────────────────────
/** Ball radius = covalent radius × this (ball-and-stick; 1.0 would be space-filling). Matches ui/molecule.ts. */
const BALL_FACTOR = 0.35;
/** Space-filling: covalent radius × this ≈ the van der Waals envelope. Matches ui/molecule.ts. */
const SPACEFILL_FACTOR = 2.1;
/** Wireframe: small ball nodes. Matches ui/molecule.ts. */
const WIRE_BALL_FACTOR = 0.13;
/** Bond cylinder radius (Å) — slim enough to read as sticks against the balls. */
const BOND_RADIUS = 0.09;
/** Thin bond radius (Å) for the wireframe representation. */
const WIRE_BOND_RADIUS = 0.035;
/** Neutral gray for bond cylinders. */
const BOND_COLOR = 0x808080;

/** The bond-layer factor for a representation mode (0 hides the atoms — a nucleus/electron-only view). */
function ballFactorFor(mode: string): number {
  switch (mode) {
    case "spacefill":
      return SPACEFILL_FACTOR;
    case "wire":
      return WIRE_BALL_FACTOR;
    case "none":
      return 0;
    default:
      return BALL_FACTOR; // "ball-stick"
  }
}

/** Structural view of a molecule feature — all we read for topology (avoids a cross-package type import).
 *  `representation.bonds` selects the live bond-layer look; the electron/nucleus layers are rest-only
 *  (rendered by the static builder), so they don't appear here. */
interface MoleculeLike {
  id: string;
  type: string;
  positions: number[];
  elements: number[];
  bonds: number[];
  representation?: { bonds?: string };
}

/** One molecule's cached topology — everything a single per-molecule atom+bond mesh pair needs. */
interface MolTopology {
  /** The molecule feature id — tagged onto both meshes so a pick resolves to this molecule. */
  featureId: string;
  /** Cumulative atom offset into the global `frame.points["molecular"]` stream (where this mol's atoms start). */
  base: number;
  atomCount: number;
  /** Per-atom render radius (Å) = covalent × ball factor, in LOCAL atom order. */
  radii: Float32Array;
  /** Per-atom CPK color (packed 0xRRGGBB), in LOCAL atom order. */
  colors: Uint32Array;
  /** Bond endpoints as LOCAL atom-index pairs [i0,j0, i1,j1, …] (0..atomCount-1). */
  bonds: Uint32Array;
  bondCount: number;
  /** Per-bond cylinder radius (Å) — thinner for the wireframe representation. */
  bondRadii: Float32Array;
}

/** Cached topology for the whole bench — one entry per molecule. Rebuilt only on signature change. */
interface Topology {
  sig: string;
  /** Highest global atom index used + 1 — the live stream must be at least this long to render. */
  totalAtoms: number;
  mols: MolTopology[];
}

// Scratch objects reused every frame (zero per-frame allocation on the hot path).
const _pos = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _col = new THREE.Color();
const _identity = new THREE.Quaternion();
const _UP = new THREE.Vector3(0, 1, 0);

/** A built per-molecule mesh pair, tracked so writes/disposal can address each molecule independently. */
interface MolMeshes {
  topo: MolTopology;
  atoms: THREE.InstancedMesh;
  sticks: THREE.InstancedMesh;
}

class MoleculeViz implements SimViz {
  private meshes: MolMeshes[] = [];
  private topo: Topology | null = null;

  update(ctx: SimVizContext): void {
    const pts = ctx.frame.points?.[MOLECULAR_KEY];
    if (!pts || pts.length < 3) {
      // No live molecular data this frame — drop our meshes (nothing to render).
      this.clearMeshes();
      return;
    }

    // Read topology from the SAME source the solver seeds from, and rebuild only when it changes.
    const topo = this.ensureTopology(ctx.document);
    if (!topo || topo.totalAtoms === 0) {
      this.clearMeshes();
      return;
    }

    // Guard against a store/solver frame-of-flight mismatch: only render when the live stream is long
    // enough for every molecule's global atom range, otherwise a stale topology would index out of bounds.
    if (topo.totalAtoms * 3 > pts.length) {
      this.clearMeshes();
      return;
    }

    this.ensureMeshes(ctx.group, topo);
    for (const mm of this.meshes) {
      this.writeAtoms(pts, mm);
      this.writeBonds(pts, mm);
    }
  }

  /** Re-derive topology from the doc's molecule features if the feature signature changed. */
  private ensureTopology(document: SimVizContext["document"]): Topology | null {
    // Same source + filter as Viewport's setMolecules call and the solver's own `setMolecules`.
    const feats = Object.values(document.features) as unknown as MoleculeLike[];
    const mols = feats.filter(
      (f) => f && f.type === "molecule" && Array.isArray(f.positions) && f.positions.length >= 3,
    );

    const sig = mols
      .map(
        (m) =>
          `${m.id}:${m.positions.length}:${m.elements.length}:${m.bonds.length}:${m.representation?.bonds ?? "ball-stick"}`,
      )
      .join("|");
    if (this.topo && this.topo.sig === sig) return this.topo;

    // ── Rebuild: one topology per molecule, in molecule-list order. Bonds stay in LOCAL indices; `base`
    //    records where this molecule's atoms start in the global live stream. Each molecule's
    //    representation.bonds sets its atom radius factor and whether its bonds are drawn (spacefill/none
    //    hide the sticks). ──
    const molTopos: MolTopology[] = [];
    let base = 0;
    for (const m of mols) {
      const bondsMode = m.representation?.bonds ?? "ball-stick";
      const factor = ballFactorFor(bondsMode);
      const drawSticks = bondsMode === "ball-stick" || bondsMode === "wire";
      const stickR = bondsMode === "wire" ? WIRE_BOND_RADIUS : BOND_RADIUS;
      const nAtoms = Math.floor(m.positions.length / 3);
      const radiiArr: number[] = [];
      const colorsArr: number[] = [];
      for (let i = 0; i < nAtoms; i++) {
        const z = m.elements[i] ?? 6; // solver defaults short/off-table elements to carbon
        const info = elementInfo(z);
        radiiArr.push(info.radius * factor);
        colorsArr.push(info.color);
      }
      const bondArr: number[] = [];
      const bondRadiiArr: number[] = [];
      if (drawSticks) {
        const nb = Math.floor(m.bonds.length / 2);
        for (let b = 0; b < nb; b++) {
          const ai = m.bonds[b * 2];
          const bi = m.bonds[b * 2 + 1];
          if (
            ai == null ||
            bi == null ||
            ai === bi ||
            ai < 0 ||
            bi < 0 ||
            ai >= nAtoms ||
            bi >= nAtoms
          )
            continue;
          bondArr.push(ai, bi); // LOCAL pairs — the pick contract the static builder also uses
          bondRadiiArr.push(stickR);
        }
      }
      molTopos.push({
        featureId: m.id,
        base,
        atomCount: nAtoms,
        radii: Float32Array.from(radiiArr),
        colors: Uint32Array.from(colorsArr),
        bonds: Uint32Array.from(bondArr),
        bondCount: bondArr.length / 2,
        bondRadii: Float32Array.from(bondRadiiArr),
      });
      base += nAtoms;
    }

    this.topo = { sig, totalAtoms: base, mols: molTopos };
    // Topology changed ⇒ existing instanced meshes are the wrong shape/count; force a rebuild.
    this.disposeMeshes();
    return this.topo;
  }

  /** (Re)create one atom + one bond InstancedMesh PER MOLECULE, each tagged with its feature id. */
  private ensureMeshes(group: THREE.Group, topo: Topology): void {
    if (this.meshes.length > 0) return;

    for (const mt of topo.mols) {
      // Atoms — unit sphere, per-instance scaled to the ball radius and CPK-colored.
      const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
      // vertexColors MUST stay false: per-instance color comes from InstancedMesh.instanceColor (set via
      // setColorAt below), which the shader applies automatically. Enabling vertexColors makes the shader
      // also multiply by a per-VERTEX `color` attribute the sphere geometry doesn't have → it reads 0 and
      // every atom renders black (three r184). Matches the working pattern in simViz/fieldLines.ts.
      const atomMat = new THREE.MeshStandardMaterial({
        vertexColors: false,
        roughness: 0.35,
        metalness: 0.1,
      });
      const atoms = new THREE.InstancedMesh(sphereGeo, atomMat, Math.max(1, mt.atomCount));
      atoms.count = mt.atomCount;
      // Tag so the viewport's atom-hover/click raycaster resolves a hit to THIS molecule; instanceId ===
      // the atom's LOCAL index in the molecule feature's arrays (same as the static builder).
      atoms.userData.moleculeAtoms = true;
      atoms.userData.featureId = mt.featureId;
      atoms.frustumCulled = false;
      atoms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < mt.atomCount; i++) {
        _col.setHex(mt.colors[i]);
        atoms.setColorAt(i, _col);
      }
      if (atoms.instanceColor) atoms.instanceColor.needsUpdate = true;
      group.add(atoms);

      // Bonds — unit cylinder aligned +Y (three's default axis), per-instance oriented + scaled each frame.
      const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1);
      const stickMat = new THREE.MeshStandardMaterial({
        color: BOND_COLOR,
        roughness: 0.45,
        metalness: 0.05,
      });
      const sticks = new THREE.InstancedMesh(cylGeo, stickMat, Math.max(1, mt.bondCount));
      sticks.count = mt.bondCount;
      // Bond pick target; instanceId === LOCAL bond index, userData carries the LOCAL atom-index pairs +
      // the feature id so a picked bond resolves to this molecule's two atoms.
      sticks.userData.moleculeBonds = mt.bonds;
      sticks.userData.featureId = mt.featureId;
      sticks.frustumCulled = false;
      sticks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(sticks);

      this.meshes.push({ topo: mt, atoms, sticks });
    }
  }

  /** Fast path: rewrite each atom instance matrix from the live positions (scale fixed per atom). */
  private writeAtoms(pts: Float32Array, mm: MolMeshes): void {
    const { atoms, topo } = mm;
    const base = topo.base;
    for (let i = 0; i < topo.atomCount; i++) {
      const g = base + i; // global index into the live stream
      const r = topo.radii[i];
      _pos.set(pts[g * 3], pts[g * 3 + 1], pts[g * 3 + 2]);
      _scale.set(r, r, r);
      _mat.compose(_pos, _identity, _scale);
      atoms.setMatrixAt(i, _mat);
    }
    atoms.instanceMatrix.needsUpdate = true;
    atoms.computeBoundingSphere();
  }

  /** Fast path: orient + scale each bond cylinder to span its two live atom positions. */
  private writeBonds(pts: Float32Array, mm: MolMeshes): void {
    const { sticks, topo } = mm;
    const bonds = topo.bonds;
    const base = topo.base;
    for (let b = 0; b < topo.bondCount; b++) {
      const i = base + bonds[b * 2]; // LOCAL pair → GLOBAL stream index
      const j = base + bonds[b * 2 + 1];
      const ax = pts[i * 3],
        ay = pts[i * 3 + 1],
        az = pts[i * 3 + 2];
      const bx = pts[j * 3],
        by = pts[j * 3 + 1],
        bz = pts[j * 3 + 2];
      _dir.set(bx - ax, by - ay, bz - az);
      const len = _dir.length();
      _mid.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
      if (len > 1e-6) {
        _dir.multiplyScalar(1 / len);
        _quat.setFromUnitVectors(_UP, _dir);
      } else {
        _quat.identity();
      }
      const r = topo.bondRadii[b] ?? BOND_RADIUS;
      _scale.set(r, Math.max(len, 1e-4), r);
      _mat.compose(_mid, _quat, _scale);
      sticks.setMatrixAt(b, _mat);
    }
    sticks.instanceMatrix.needsUpdate = true;
    sticks.computeBoundingSphere();
  }

  /** Detach + free every molecule's meshes and drop the topology cache (used when live data disappears). */
  private clearMeshes(): void {
    if (this.meshes.length === 0) return;
    this.disposeMeshes();
    this.topo = null;
  }

  /** Detach + free every per-molecule InstancedMesh (keeps the topology cache — used on a rebuild). */
  private disposeMeshes(): void {
    for (const mm of this.meshes) {
      for (const mesh of [mm.atoms, mm.sticks]) {
        mesh.parent?.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        mesh.dispose();
      }
    }
    this.meshes = [];
  }

  dispose(): void {
    this.disposeMeshes();
    this.topo = null;
  }
}

registerSimViz(() => new MoleculeViz());
