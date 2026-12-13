// EM vector-field viz — renders direction-aware field lines / arrow glyphs for any field channel that
// carries a raw vector field (`frame.fields[kind].vec`, 3 per cell). Owns the vector channels; the scalar
// volume viz (volumeField) deliberately SKIPS any kind that has `vec`, so the two compose without
// double-drawing.
//
// WHAT IT DRAWS. Two composed layers, both colored by field magnitude (violet=weak → red=strong via
// `temperatureColor`), so the result READS as directional field structure — not magnitude-only dots:
//   • ARROW GLYPHS (always): one InstancedMesh of a shaft+cone arrow per grid cell whose |field| clears a
//     relative threshold (near-zero cells skipped so empty space stays empty). Each instance is translated
//     to the cell center, oriented +Y → normalize(vec) by quaternion, stretched along its axis by a
//     magnitude-shaped length, and tinted by magnitude. Arrow DENSITY and LENGTH both fall off with the
//     field (the 1/r² thinning around a charge is exactly the classic dipole picture), and flipping a
//     charge's sign flips `vec`, so every arrow reverses. This layer is the robust fallback and stands on
//     its own for sparse fields.
//   • STREAMLINES (when the field has enough structure): true field lines — seed points in the strong-field
//     region, integrate along `vec` with RK2 (midpoint) through a trilinear grid sampler for N steps in
//     BOTH directions, and emit the polylines as a vertex-colored LineSegments. These trace source→sink
//     flow. Skipped for very sparse fields (arrows carry those).
//
// The InstancedMesh capacity grows/disposes as the live cell count changes; geometry is rebuilt each frame
// (the EM grid is small, ≤ ~64k cells, and typically far fewer clear the threshold). `dispose()` releases
// every glyph/line geometry + material.

import * as THREE from "three";
import { temperatureColor } from "../shading";
import { registerSimViz, type SimViz, type SimVizContext } from "./types";

type VecField = {
  dims: [number, number, number];
  origin: [number, number, number];
  spacing: [number, number, number];
  data: number[];
  vec?: number[];
};

const ARROW_CAP = 5000; // max arrow instances (subsample beyond this to keep spatial spread)
const MIN_REL = 0.02; // skip cells below this fraction of the peak magnitude (empty space stays empty)
const SEED_REL = 0.06; // streamline seeds come from cells above this fraction of peak
const MAX_SEEDS = 64; // cap streamline seeds (each is up to 2·STREAM_STEPS segments)
const STREAM_STEPS = 48; // RK2 integration steps per direction
const MIN_SEEDS_FOR_STREAMLINES = 10; // below this the field is "sparse" → arrows only

/** Unit arrow along local +Y, spanning y ∈ [-0.5, 0.5] (shaft then cone head), for InstancedMesh. */
function makeArrowGeometry(): THREE.BufferGeometry {
  const shaft = new THREE.CylinderGeometry(0.05, 0.05, 0.65, 8);
  shaft.translate(0, -0.175, 0); // -0.5 .. 0.15
  const head = new THREE.ConeGeometry(0.16, 0.35, 10);
  head.translate(0, 0.325, 0); // 0.15 .. 0.5
  const parts = [shaft, head];
  const positions: number[] = [];
  const normals: number[] = [];
  for (const g of parts) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.getAttribute("position");
    const n = ng.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      normals.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    ng.dispose();
    if (ng !== g) g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return out;
}

class FieldLinesViz implements SimViz {
  private arrowGeo = makeArrowGeometry();
  private arrows = new Map<string, { mesh: THREE.InstancedMesh; cap: number }>();
  private lines = new Map<string, THREE.LineSegments>();

  // Scratch to avoid per-instance allocation.
  private readonly _up = new THREE.Vector3(0, 1, 0);
  private readonly _dir = new THREE.Vector3();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _mat = new THREE.Matrix4();
  private readonly _col = new THREE.Color();

  update(ctx: SimVizContext): void {
    const fields = ctx.frame.fields;
    if (!fields) {
      this.disposeAll();
      return;
    }
    const live = new Set<string>();
    for (const kind of Object.keys(fields)) {
      const vol = fields[kind] as VecField | undefined;
      if (!vol || !vol.vec || vol.vec.length < 3) continue; // only vector fields; scalars belong to volumeField
      live.add(kind);
      this.updateKind(ctx.group, kind, vol);
    }
    // Drop any kind that vanished or lost its vector field this frame.
    for (const kind of [...this.arrows.keys()])
      if (!live.has(kind)) this.removeArrows(ctx.group, kind);
    for (const kind of [...this.lines.keys()])
      if (!live.has(kind)) this.removeLines(ctx.group, kind);
  }

  private updateKind(group: THREE.Group, kind: string, vol: VecField): void {
    const [nx, ny, nz] = vol.dims;
    const [ox, oy, oz] = vol.origin;
    const [hx, hy, hz] = vol.spacing;
    const s = (hx + hy + hz) / 3;
    const vec = vol.vec!;
    const n = nx * ny * nz;

    // Peak magnitude for normalization.
    let mx = 0;
    for (let c = 0; c < n; c++) {
      const vx = vec[3 * c] ?? 0;
      const vy = vec[3 * c + 1] ?? 0;
      const vz = vec[3 * c + 2] ?? 0;
      const m = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (m > mx) mx = m;
    }
    if (mx <= 1e-30) {
      // No field — clear any glyphs we had.
      this.removeArrows(group, kind);
      this.removeLines(group, kind);
      return;
    }

    // ── Collect above-threshold cells (candidates for arrows) ────────────────────────────────────────
    const candidates: number[] = [];
    for (let c = 0; c < n; c++) {
      const vx = vec[3 * c] ?? 0;
      const vy = vec[3 * c + 1] ?? 0;
      const vz = vec[3 * c + 2] ?? 0;
      const m = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (m / mx >= MIN_REL) candidates.push(c);
    }
    // Cap arrow count, preserving spatial spread by uniform stride subsampling.
    const stride = candidates.length > ARROW_CAP ? Math.ceil(candidates.length / ARROW_CAP) : 1;
    const cells: number[] =
      stride === 1 ? candidates : candidates.filter((_, i) => i % stride === 0);

    this.updateArrows(group, kind, cells, vol, mx, s);

    // ── Streamlines (nicer field-line structure) when the field isn't sparse ─────────────────────────
    const seeds: number[] = [];
    for (const c of candidates) {
      const vx = vec[3 * c] ?? 0;
      const vy = vec[3 * c + 1] ?? 0;
      const vz = vec[3 * c + 2] ?? 0;
      if (Math.sqrt(vx * vx + vy * vy + vz * vz) / mx >= SEED_REL) seeds.push(c);
    }
    if (seeds.length >= MIN_SEEDS_FOR_STREAMLINES) {
      const seedStride = seeds.length > MAX_SEEDS ? Math.ceil(seeds.length / MAX_SEEDS) : 1;
      const chosen = seedStride === 1 ? seeds : seeds.filter((_, i) => i % seedStride === 0);
      this.updateStreamlines(group, kind, chosen, vol, mx, s);
    } else {
      this.removeLines(group, kind);
    }
  }

  private updateArrows(
    group: THREE.Group,
    kind: string,
    cells: number[],
    vol: VecField,
    mx: number,
    s: number,
  ): void {
    const count = cells.length;
    if (count === 0) {
      this.removeArrows(group, kind);
      return;
    }
    const [nx, ny] = vol.dims;
    const [ox, oy, oz] = vol.origin;
    const [hx, hy, hz] = vol.spacing;
    const vec = vol.vec!;

    let entry = this.arrows.get(kind);
    if (!entry || entry.cap < count) {
      if (entry) this.removeArrows(group, kind);
      const cap = Math.max(count, entry ? entry.cap * 2 : 256);
      const mat = new THREE.MeshBasicMaterial({
        vertexColors: false,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const mesh = new THREE.InstancedMesh(this.arrowGeo, mat, cap);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      entry = { mesh, cap };
      this.arrows.set(kind, entry);
      group.add(mesh);
    }
    const mesh = entry.mesh;

    const lenMin = 0.4 * s;
    const lenMax = 1.7 * s;
    const thick = 0.9 * s;
    for (let idx = 0; idx < count; idx++) {
      const c = cells[idx]!;
      const i = c % nx;
      const j = Math.floor(c / nx) % ny;
      const k = Math.floor(c / (nx * ny));
      const vx = vec[3 * c] ?? 0;
      const vy = vec[3 * c + 1] ?? 0;
      const vz = vec[3 * c + 2] ?? 0;
      const m = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1e-30;
      const t = m / mx;
      const shaped = Math.pow(t, 0.4); // compress the 1/r² dynamic range so mid-field arrows stay visible
      const len = lenMin + (lenMax - lenMin) * shaped;

      this._dir.set(vx / m, vy / m, vz / m);
      this._quat.setFromUnitVectors(this._up, this._dir);
      this._pos.set(ox + i * hx, oy + j * hy, oz + k * hz);
      this._scale.set(thick, len, thick);
      this._mat.compose(this._pos, this._quat, this._scale);
      mesh.setMatrixAt(idx, this._mat);
      const [r, g, b] = temperatureColor(shaped);
      this._col.setRGB(r, g, b);
      mesh.setColorAt(idx, this._col);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /** Trilinear sample of the vector field at world point (px,py,pz) → out (Vector3). Returns |field|. */
  private sampleVec(vol: VecField, px: number, py: number, pz: number, out: THREE.Vector3): number {
    const [nx, ny, nz] = vol.dims;
    const [ox, oy, oz] = vol.origin;
    const [hx, hy, hz] = vol.spacing;
    const vec = vol.vec!;
    const clamp = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
    const gx = clamp((px - ox) / hx, nx - 1);
    const gy = clamp((py - oy) / hy, ny - 1);
    const gz = clamp((pz - oz) / hz, nz - 1);
    const i0 = Math.floor(gx);
    const j0 = Math.floor(gy);
    const k0 = Math.floor(gz);
    const i1 = Math.min(i0 + 1, nx - 1);
    const j1 = Math.min(j0 + 1, ny - 1);
    const k1 = Math.min(k0 + 1, nz - 1);
    const fx = gx - i0;
    const fy = gy - j0;
    const fz = gz - k0;
    let rx = 0;
    let ry = 0;
    let rz = 0;
    for (let dk = 0; dk < 2; dk++)
      for (let dj = 0; dj < 2; dj++)
        for (let di = 0; di < 2; di++) {
          const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz);
          if (w === 0) continue;
          const ci = di ? i1 : i0;
          const cj = dj ? j1 : j0;
          const ck = dk ? k1 : k0;
          const c = ci + nx * (cj + ny * ck);
          rx += w * (vec[3 * c] ?? 0);
          ry += w * (vec[3 * c + 1] ?? 0);
          rz += w * (vec[3 * c + 2] ?? 0);
        }
    out.set(rx, ry, rz);
    return Math.sqrt(rx * rx + ry * ry + rz * rz);
  }

  private updateStreamlines(
    group: THREE.Group,
    kind: string,
    seeds: number[],
    vol: VecField,
    mx: number,
    s: number,
  ): void {
    const [nx, ny] = vol.dims;
    const [ox, oy, oz] = vol.origin;
    const [hx, hy, hz] = vol.spacing;
    const ds = 0.6 * s;
    const positions: number[] = [];
    const colors: number[] = [];

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const k1 = new THREE.Vector3();
    const k2 = new THREE.Vector3();
    const mid = new THREE.Vector3();

    const pushSeg = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      t: number,
    ) => {
      const [r, g, bl] = temperatureColor(Math.pow(t, 0.4));
      positions.push(x0, y0, z0, x1, y1, z1);
      colors.push(r, g, bl, r, g, bl);
    };

    for (const c of seeds) {
      const i = c % nx;
      const j = Math.floor(c / nx) % ny;
      const k = Math.floor(c / (nx * ny));
      const sx = ox + i * hx;
      const sy = oy + j * hy;
      const sz = oz + k * hz;
      // Integrate both directions (+field and -field) so a line threads through the seed.
      for (const sign of [1, -1]) {
        a.set(sx, sy, sz);
        for (let step = 0; step < STREAM_STEPS; step++) {
          const m1 = this.sampleVec(vol, a.x, a.y, a.z, k1);
          if (m1 <= 1e-30) break;
          k1.multiplyScalar(sign / m1); // unit, along ±field
          mid.copy(a).addScaledVector(k1, ds * 0.5);
          const m2 = this.sampleVec(vol, mid.x, mid.y, mid.z, k2);
          if (m2 <= 1e-30) break;
          k2.multiplyScalar(sign / m2);
          b.copy(a).addScaledVector(k2, ds);
          pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, m1 / mx);
          a.copy(b);
          // Stop if we've wandered out of the grid box (sampler clamps, so it would stall on the wall).
          if (a.x < ox - hx || a.y < oy - hy || a.z < oz - hz) break;
        }
      }
    }

    if (positions.length === 0) {
      this.removeLines(group, kind);
      return;
    }
    let seg = this.lines.get(kind);
    if (!seg) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      seg = new THREE.LineSegments(g, mat);
      seg.frustumCulled = false;
      this.lines.set(kind, seg);
      group.add(seg);
    } else {
      seg.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      seg.geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    }
  }

  private removeArrows(group: THREE.Group, kind: string): void {
    const entry = this.arrows.get(kind);
    if (!entry) return;
    group.remove(entry.mesh);
    (entry.mesh.material as THREE.Material).dispose();
    entry.mesh.dispose();
    this.arrows.delete(kind);
  }

  private removeLines(group: THREE.Group, kind: string): void {
    const seg = this.lines.get(kind);
    if (!seg) return;
    group.remove(seg);
    seg.geometry.dispose();
    (seg.material as THREE.Material).dispose();
    this.lines.delete(kind);
  }

  private disposeAll(): void {
    for (const [, entry] of this.arrows) {
      entry.mesh.parent?.remove(entry.mesh);
      (entry.mesh.material as THREE.Material).dispose();
      entry.mesh.dispose();
    }
    this.arrows.clear();
    for (const [, seg] of this.lines) {
      seg.parent?.remove(seg);
      seg.geometry.dispose();
      (seg.material as THREE.Material).dispose();
    }
    this.lines.clear();
  }

  dispose(): void {
    this.disposeAll();
    this.arrowGeo.dispose();
  }
}

registerSimViz(() => new FieldLinesViz());
