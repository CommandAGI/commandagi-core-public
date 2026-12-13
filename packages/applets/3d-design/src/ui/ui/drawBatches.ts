import * as THREE from "three";

/**
 * The bodies of a large scene drawn in a few calls: one batch (three.js `BatchedMesh`, one multi-draw) per material and
 * vertex layout, and one batch of line segments per edge material. Bunker's care unit drew 1,648 bodies and their
 * 1,648 edge sets as 7,221 calls a frame (docs/research/3d-performance.md).
 *
 * Each body keeps its own mesh, where it is, as the one the viewport picks, poses, outlines and reads; only its draw
 * moves to the batch. Its mesh goes to {@link BATCHED_LAYER}, which no camera draws and the viewport's raycaster does
 * see, so a pick still returns the body's own mesh. Each frame {@link DrawBatches.sync} copies each body's world
 * matrix and visibility into its instances (a posed, exploded or hidden body stays in its batch). A body whose
 * material, geometry or vertex data changes (a cloth, a semantic filter, a look of its own) leaves its batch and draws
 * itself: its mesh returns to its own layer.
 *
 * Bodies with the same vertices up to a rigid motion (a part placed many times, at any angle) share one geometry in the
 * batch, drawn once per instance. A batch's copy of the vertices is dropped once the GPU has it: a lost context builds
 * the batches again from the bodies. Picking stays on the bodies' own meshes and their vertices (no pick buffer): each
 * body's arrays are the rebuild's, which the page holds anyway, so a pick costs no copy.
 *
 * Glass keeps its transmission: three.js draws the opaque objects again into the glass's target, and batched that is a
 * few hundred calls, not every body. A see-through glass without that pass showed the edges behind a frosted panel.
 */

/** The layer a batched body's own mesh is on: no camera draws it; the viewport's raycaster sees it. */
export const BATCHED_LAYER = 30;
/** Fewer bodies than this draw as they are: batching is for large scenes. */
export const BATCH_MIN_BODIES = 32;

type Drawn = THREE.Mesh | THREE.LineSegments;

/** A batch of triangles. A pick finds the body's own mesh (see the header): the batch keeps no vertices to test. */
class BodyBatch extends THREE.BatchedMesh {
  override raycast(_raycaster: THREE.Raycaster, _intersects: THREE.Intersection[]): void {}
}

/** A batch of line segments: a `BatchedMesh` the renderer draws as `gl.LINES` (one multi-draw, as for triangles). */
class BatchedLines extends BodyBatch {
  constructor(maxInstances: number, maxVertices: number, material: THREE.Material) {
    super(maxInstances, maxVertices, 0, material);
    const self = this as unknown as { isMesh: boolean; isLine: boolean; isLineSegments: boolean };
    self.isMesh = false;
    self.isLine = true;
    self.isLineSegments = true;
    this.castShadow = false;
    this.receiveShadow = false;
  }
}

interface Part {
  batch: THREE.BatchedMesh;
  instance: number;
  /** The rigid motion from the shared geometry to this body's own vertices (none when the geometry is its own). */
  offset: THREE.Matrix4 | null;
  /** The material whose base colour this instance carries, and the colour the batch last copied (null: no per-instance colour). */
  material: THREE.Material;
  colour: THREE.Color | null;
}

interface Member {
  object: Drawn;
  parts: Part[];
  /** What the batch copied: a change to any of these takes the body out. */
  material: THREE.Material | THREE.Material[];
  geometry: THREE.BufferGeometry;
  index: THREE.BufferAttribute | null;
  indexVersion: number;
  versions: [string, THREE.BufferAttribute, number][];
  mask: number;
  /** Out of its batch: drawn by its own mesh. `stale` when its vertices changed (it stays out until the next build). */
  out: boolean;
  stale: boolean;
  shown: boolean;
  matrix: Float32Array;
}

/** One draw of a body's geometry: the whole geometry, or one material range of it. */
interface Piece {
  member: Member;
  material: THREE.Material;
  geometry: THREE.BufferGeometry;
  lines: boolean;
}

const tmp = new THREE.Matrix4();

/** The base colour a material draws with, when a batch can carry it per instance (a plain colour, not a shared look). */
function baseColour(m: THREE.Material): THREE.Color | null {
  const c = (m as THREE.MeshStandardMaterial).color;
  return c instanceof THREE.Color && !m.userData.shared && m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile && !m.clippingPlanes?.length ? c : null;
}

/** Whether a body may be drawn by a batch at all. */
function batchable(o: THREE.Object3D): o is Drawn {
  const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean; isLineSegments2?: boolean };
  const lines = (o as THREE.LineSegments).isLineSegments === true;
  if (!(m.isMesh || lines) || m.isSkinnedMesh || m.isInstancedMesh || m.isBatchedMesh || m.isLineSegments2) return false;
  if (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return false;
  const g = m.geometry as THREE.BufferGeometry | undefined;
  if (!g?.isBufferGeometry || !g.getAttribute("position") || Object.keys(g.morphAttributes).length) return false;
  if (g.drawRange.start !== 0 || Number.isFinite(g.drawRange.count)) return false;
  for (const a of Object.values(g.attributes)) if ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return false;
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.every((x) => x && !(x as THREE.ShaderMaterial).isShaderMaterial && !(x as THREE.MeshBasicMaterial).wireframe);
}

/** A texture's identity for merging materials: its image and how it is sampled. */
function textureKey(t: THREE.Texture): string {
  return [t.source.uuid, t.channel, t.offset.x, t.offset.y, t.repeat.x, t.repeat.y, t.rotation, t.center.x, t.center.y, t.wrapS, t.wrapT, t.flipY, t.colorSpace, t.magFilter, t.minFilter, t.anisotropy].join(":");
}

/**
 * Two materials that would draw the same (their type, every plain value, colour and texture image) have one key, so the
 * bodies of a placed file, which each clone their file's materials, still share a batch. A material with a shader hook,
 * clipping of its own or one shared by the viewport keeps its identity.
 */
export function materialKey(m: THREE.Material, perInstanceColour = false): string {
  if (m.userData.shared || m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile || m.clippingPlanes?.length) return `id:${m.uuid}`;
  const out: unknown[] = [m.type];
  for (const [k, v] of Object.entries(m)) {
    if (k === "uuid" || k === "id" || k === "name" || k === "userData" || k === "version" || k.startsWith("_")) continue;
    // The base colour is the one value a batch carries per instance (`BatchedMesh.setColorAt`); every other value, map and
    // colour (emissive, sheen, attenuation …) still splits batches.
    if (perInstanceColour && k === "color" && v instanceof THREE.Color) continue;
    if (v instanceof THREE.Texture) out.push(k, textureKey(v));
    else if (v instanceof THREE.Color) out.push(k, v.getHexString());
    else if ((v as THREE.Vector2)?.isVector2) out.push(k, (v as THREE.Vector2).x, (v as THREE.Vector2).y);
    else if ((v as THREE.Euler)?.isEuler) out.push(k, (v as THREE.Euler).x, (v as THREE.Euler).y, (v as THREE.Euler).z);
    else if (v === null || ["number", "string", "boolean"].includes(typeof v)) out.push(k, v);
  }
  return JSON.stringify(out);
}

function layoutKey(g: THREE.BufferGeometry): string {
  const names = Object.keys(g.attributes).sort();
  return names.map((n) => { const a = g.getAttribute(n) as THREE.BufferAttribute; return `${n}/${a.itemSize}/${a.normalized}/${a.array.constructor.name}`; }).join(",") + (g.getIndex() ? "|i" : "|n");
}

/** How many vertices' distances from the first one go into a shape's key (they do not change when the part turns). */
const KEY_SAMPLES = 8;

/**
 * A key of a geometry's vertices up to a rigid motion: the counts, the index, the attributes a motion leaves as they
 * are (every one but the positions and the normals), and a few vertices' distances from the first, hashed. Equal keys
 * are checked value by value ({@link sameUpToMotion}) before a geometry is shared.
 */
function shapeKey(g: THREE.BufferGeometry): string {
  const had = shapeKeys.get(g);
  if (had !== undefined) return had;
  const made = shapeKeyOf(g);
  shapeKeys.set(g, made);
  return made;
}
/** A geometry's key, while it lives: the placements of one file are one geometry, keyed once (`DrawBatches.build`). */
const shapeKeys = new WeakMap<THREE.BufferGeometry, string>();
function shapeKeyOf(g: THREE.BufferGeometry): string {
  let h = 2166136261 >>> 0;
  const mix = (x: number) => {
    h = Math.imul(h ^ (x | 0), 16777619) >>> 0;
  };
  const p = g.getAttribute("position") as THREE.BufferAttribute;
  const x0 = p.getX(0), y0 = p.getY(0), z0 = p.getZ(0);
  for (let s = 1; s <= KEY_SAMPLES && p.count > 1; s++) {
    const i = Math.floor((s * (p.count - 1)) / KEY_SAMPLES);
    mix(Math.round(Math.hypot(p.getX(i) - x0, p.getY(i) - y0, p.getZ(i) - z0) * 100));
  }
  for (const n of Object.keys(g.attributes).sort()) {
    if (n === "position" || n === "normal") continue;
    const a = g.getAttribute(n) as THREE.BufferAttribute;
    for (let i = 0; i < a.array.length; i++) mix(Math.round((a.array[i] as number) * 1e4));
  }
  const idx = g.getIndex();
  if (idx) for (let i = 0; i < idx.count; i++) mix(idx.getX(i));
  return `${p.count}/${idx?.count ?? 0}/${g.getAttribute("normal") ? "n" : ""}/${h}`;
}

const va = new THREE.Vector3(), vb = new THREE.Vector3();

/**
 * The frame of three of a geometry's vertices (`i0`, `i1`, `i2`): its origin at the first, its x axis to the second,
 * its xy plane through the third. Null when they are on one line.
 */
function frameOf(p: THREE.BufferAttribute, i0: number, i1: number, i2: number): THREE.Matrix4 | null {
  const o = new THREE.Vector3().fromBufferAttribute(p, i0);
  const x = new THREE.Vector3().fromBufferAttribute(p, i1).sub(o);
  const y = new THREE.Vector3().fromBufferAttribute(p, i2).sub(o);
  if (x.lengthSq() === 0) return null;
  x.normalize();
  y.addScaledVector(x, -y.dot(x));
  if (y.lengthSq() < 1e-12) return null;
  y.normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(o);
}

/**
 * The rigid motion (a rotation and a translation) that takes `a`'s vertices onto `b`'s, or null when they differ by
 * more than that. A part placed many times at several angles (bunker's cartridges) is one geometry drawn per instance:
 * its placements move it rigidly (`rebuild.ts` `placedMesh`), and before 2026-11-08 only copies moved along the axes
 * shared one. The motion is found from three vertices of `a` far apart and the same three of `b`, then every vertex,
 * normal and other attribute is checked against it.
 */
function sameUpToMotion(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.Matrix4 | null {
  const pa = a.getAttribute("position") as THREE.BufferAttribute, pb = b.getAttribute("position") as THREE.BufferAttribute;
  if (pa.count !== pb.count || pa.count === 0) return null;
  const ia = a.getIndex(), ib = b.getIndex();
  if (!!ia !== !!ib) return null;
  if (ia && ib) {
    if (ia.count !== ib.count) return null;
    for (let i = 0; i < ia.count; i++) if (ia.getX(i) !== ib.getX(i)) return null;
  }
  for (const n of Object.keys(a.attributes)) {
    if (n === "position" || n === "normal") continue;
    const x = a.getAttribute(n) as THREE.BufferAttribute, y = b.getAttribute(n) as THREE.BufferAttribute | undefined;
    if (!y || x.array.length !== y.array.length) return null;
    for (let i = 0; i < x.array.length; i++) if (Math.abs((x.array[i] as number) - (y.array[i] as number)) > 1e-5) return null;
  }
  if (!!a.getAttribute("normal") !== !!b.getAttribute("normal")) return null;
  // The three vertices: the first, the one farthest from it, and the one farthest from the line through both.
  let i1 = 0, far = 0;
  const o = new THREE.Vector3().fromBufferAttribute(pa, 0);
  for (let i = 1; i < pa.count; i++) {
    const d = va.fromBufferAttribute(pa, i).distanceToSquared(o);
    if (d > far) (far = d), (i1 = i);
  }
  let motion: THREE.Matrix4;
  const axis = new THREE.Vector3().fromBufferAttribute(pa, i1).sub(o).normalize();
  let i2 = 0, off = 0;
  for (let i = 1; i < pa.count; i++) {
    va.fromBufferAttribute(pa, i).sub(o);
    const d = va.addScaledVector(axis, -va.dot(axis)).lengthSq();
    if (d > off) (off = d), (i2 = i);
  }
  const fa = i1 && i2 ? frameOf(pa, 0, i1, i2) : null, fb = fa ? frameOf(pb, 0, i1, i2) : null;
  if (fa && fb) motion = fb.multiply(fa.invert());
  else motion = new THREE.Matrix4().makeTranslation(pb.getX(0) - pa.getX(0), pb.getY(0) - pa.getY(0), pb.getZ(0) - pa.getZ(0));
  // A float32 vertex of a part placed far from the origin carries an error of its distance's size; the frame, of the
  // part's own (`far`).
  const tol = 1e-3 + 1e-5 * Math.sqrt(far);
  for (let i = 0; i < pa.count; i++) {
    va.fromBufferAttribute(pa, i).applyMatrix4(motion);
    if (va.distanceTo(vb.fromBufferAttribute(pb, i)) > tol + 1e-7 * vb.length()) return null;
  }
  const na = a.getAttribute("normal") as THREE.BufferAttribute | undefined, nb = b.getAttribute("normal") as THREE.BufferAttribute | undefined;
  if (na && nb) {
    const turn = new THREE.Matrix3().setFromMatrix4(motion);
    for (let i = 0; i < na.count; i++) if (va.fromBufferAttribute(na, i).applyMatrix3(turn).distanceTo(vb.fromBufferAttribute(nb, i)) > 1e-3) return null;
  }
  return motion;
}

const IDENTITY = new THREE.Matrix4();

/**
 * One material range of a geometry as a geometry of its own, made once per geometry and range in a build (`cuts`): the
 * placements of one file share their geometry (`Viewport` instances), so they share its ranges, and a batch draws each
 * range once for all. Not kept after the build: the batch has copied it.
 */
function rangeGeometry(cuts: Map<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>, g: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const kept = cuts.get(g) ?? cuts.set(g, new Map()).get(g)!;
  const key = `${start}+${count}`;
  return kept.get(key) ?? kept.set(key, cutRange(g, start, count)).get(key)!;
}
function cutRange(g: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const idx = g.getIndex();
  const out = new THREE.BufferGeometry();
  if (!idx) {
    for (const [n, a] of Object.entries(g.attributes)) {
      const s = a as THREE.BufferAttribute;
      out.setAttribute(n, new THREE.BufferAttribute(s.array.slice(start * s.itemSize, (start + count) * s.itemSize), s.itemSize, s.normalized));
    }
    return out;
  }
  const end = Math.min(idx.count, start + count);
  const remap = new Map<number, number>();
  const index = new Uint32Array(end - start);
  for (let i = start; i < end; i++) {
    const v = idx.getX(i);
    let k = remap.get(v);
    if (k === undefined) {
      k = remap.size;
      remap.set(v, k);
    }
    index[i - start] = k;
  }
  for (const [n, a] of Object.entries(g.attributes)) {
    const s = a as THREE.BufferAttribute, size = s.itemSize;
    const arr = new (s.array.constructor as new (n: number) => THREE.TypedArray)(remap.size * size);
    for (const [v, k] of remap) for (let c = 0; c < size; c++) arr[k * size + c] = s.array[v * size + c] as number;
    out.setAttribute(n, new THREE.BufferAttribute(arr, size, s.normalized));
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/** Drop an attribute's array once the GPU has it, keeping its count (the draw range reads it). */
function releaseAfterUpload(a: THREE.BufferAttribute): void {
  a.onUpload(function (this: THREE.BufferAttribute) {
    const count = this.count;
    this.array = new (this.array.constructor as new (n: number) => THREE.TypedArray)(0);
    (this as { count: number }).count = count;
  });
}

export interface BatchStats {
  bodies: number;
  batched: number;
  batches: number;
  lineBatches: number;
  /** Geometries a batch holds, and the instances that draw them: fewer geometries than instances are shared ones. */
  geometries: number;
  instances: number;
}

export class DrawBatches {
  /** The batches, drawn in the scene's frame (each instance carries its body's world matrix). */
  readonly group = new THREE.Group();
  private members: Member[] = [];
  private byInstance = new Map<THREE.BatchedMesh, Member[]>();
  stats: BatchStats = { bodies: 0, batched: 0, batches: 0, lineBatches: 0, geometries: 0, instances: 0 };

  constructor() {
    this.group.name = "drawBatches";
    this.group.matrixAutoUpdate = false;
  }

  /** The body a batch's instance draws (a pick on a batch maps back to its body). */
  bodyAt(batch: THREE.BatchedMesh, instance: number): Drawn | null {
    return this.byInstance.get(batch)?.[instance]?.object ?? null;
  }

  /** Whether a body is drawn by a batch now. */
  isBatched(o: THREE.Object3D): boolean {
    return this.members.some((m) => m.object === o && !m.out);
  }

  /** Put every body back on its own draw and drop the batches. */
  clear(): void {
    for (const m of this.members) m.object.layers.mask = m.mask;
    this.members = [];
    this.byInstance.clear();
    for (const b of [...this.group.children] as THREE.BatchedMesh[]) {
      this.group.remove(b);
      if (b.material instanceof THREE.Material && b.material.userData.drawBatchCopy) b.material.dispose();
      b.dispose();
    }
    this.stats = { bodies: 0, batched: 0, batches: 0, lineBatches: 0, geometries: 0, instances: 0 };
  }

  /**
   * Keep the batches for the bodies that are still the children of `roots` (a rebuild that kept their meshes): each
   * body that is gone has its instances hidden and is dropped, so a delete draws at once with nothing built again
   * (owner, 2026-11-21: removing the ceiling of an office of 155 bodies held the page's thread about a second as every
   * body left its batch and the batches were built again). True when the batches still draw every body as it is: no
   * body is new and none left its batch. False: {@link build} them again.
   */
  retain(roots: THREE.Object3D[]): boolean {
    const current = new Set(roots.flatMap((r) => r.children).filter(batchable));
    if (!this.members.length) return false;
    const kept: Member[] = [];
    for (const m of this.members) {
      if (current.delete(m.object)) {
        kept.push(m);
        continue;
      }
      for (const part of m.parts) {
        part.batch.setVisibleAt(part.instance, false);
        const owners = this.byInstance.get(part.batch);
        if (owners) delete owners[part.instance];
      }
    }
    this.members = kept;
    this.stats.bodies = roots.reduce((n, r) => n + r.children.length, 0);
    this.stats.batched = kept.length;
    this.sync();
    return current.size === 0 && kept.every((m) => !m.out && !m.stale);
  }

  /** Batch the bodies that are the children of `roots`, as they are now. */
  build(roots: THREE.Object3D[]): BatchStats {
    this.clear();
    const bodies = roots.flatMap((r) => r.children);
    for (const r of roots) r.updateMatrixWorld(true);
    const candidates = bodies.filter(batchable);
    this.stats.bodies = bodies.length;
    if (candidates.length < BATCH_MIN_BODIES) return this.stats;
    const pieces = new Map<string, Piece[]>();
    const cuts = new Map<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>();
    for (const object of candidates) {
      const geometry = object.geometry as THREE.BufferGeometry;
      const lines = (object as THREE.LineSegments).isLineSegments === true;
      const member: Member = {
        object,
        parts: [],
        material: object.material as THREE.Material | THREE.Material[],
        geometry,
        index: geometry.getIndex(),
        indexVersion: geometry.getIndex()?.version ?? 0,
        versions: Object.entries(geometry.attributes).map(([n, a]) => [n, a as THREE.BufferAttribute, (a as THREE.BufferAttribute).version] as [string, THREE.BufferAttribute, number]),
        mask: object.layers.mask,
        out: false,
        stale: false,
        shown: true,
        matrix: new Float32Array(16),
      };
      const mats = Array.isArray(object.material) ? object.material : null;
      const add = (material: THREE.Material, g: THREE.BufferGeometry) => {
        const key = `${lines ? "L" : "T"}|${materialKey(material, baseColour(material) !== null)}|${layoutKey(g)}|${object.renderOrder}`;
        let list = pieces.get(key);
        if (!list) pieces.set(key, (list = []));
        list.push({ member, material, geometry: g, lines });
      };
      if (!mats) add(object.material as THREE.Material, geometry);
      else if (!geometry.groups.length) add(mats[0]!, geometry);
      else
        for (const grp of geometry.groups) {
          const mat = mats[grp.materialIndex ?? 0];
          if (!mat || mat.visible === false) continue;
          const whole = geometry.groups.length === 1 && grp.start === 0 && grp.count >= (geometry.getIndex()?.count ?? Infinity);
          add(mat, whole ? geometry : rangeGeometry(cuts, geometry, grp.start, grp.count));
        }
      this.members.push(member);
    }
    for (const list of pieces.values()) this.batch(list);
    for (const m of this.members) {
      if (!m.parts.length) continue;
      m.object.layers.set(BATCHED_LAYER);
      // Its GPU buffers (uploaded while it drew itself) go: the batch draws it. Its arrays stay for picks and overlays,
      // and upload again if it leaves the batch.
      (m.object.geometry as THREE.BufferGeometry).dispose();
    }
    this.stats.batched = this.members.filter((m) => m.parts.length).length;
    this.members = this.members.filter((m) => m.parts.length);
    this.sync();
    return this.stats;
  }

  private batch(list: Piece[]): void {
    // Geometries equal up to a rigid motion are drawn from one copy.
    const shapes = new Map<string, { geometry: THREE.BufferGeometry; id: number }[]>();
    const plan: { piece: Piece; ref: THREE.BufferGeometry | null; offset: THREE.Matrix4 | null }[] = [];
    let vertices = 0, indices = 0;
    for (const piece of list) {
      const key = shapeKey(piece.geometry);
      const same = shapes.get(key) ?? [];
      let ref: THREE.BufferGeometry | null = null, offset: THREE.Matrix4 | null = null;
      for (const s of same) {
        const motion = s.geometry === piece.geometry ? IDENTITY : sameUpToMotion(s.geometry, piece.geometry);
        if (motion) {
          ref = s.geometry;
          offset = motion.equals(IDENTITY) ? null : motion;
          break;
        }
      }
      if (!ref) {
        same.push({ geometry: piece.geometry, id: -1 });
        shapes.set(key, same);
        vertices += piece.geometry.getAttribute("position").count;
        indices += piece.geometry.getIndex()?.count ?? 0;
      }
      plan.push({ piece, ref, offset });
    }
    const first = list[0]!;
    // A batch whose bodies carry their colour per instance draws with a white copy of the material (the instance colour
    // multiplies the material's), so the bodies' own materials are never changed.
    const perInstance = baseColour(first.material) !== null;
    let material = first.material;
    if (perInstance) {
      material = first.material.clone();
      (material as THREE.MeshStandardMaterial).color.setRGB(1, 1, 1);
      material.userData.drawBatchCopy = true;
    }
    const batch: THREE.BatchedMesh = first.lines ? new BatchedLines(plan.length, vertices, material) : new BodyBatch(plan.length, vertices, Math.max(indices, 1), material);
    batch.name = first.lines ? "batched edges" : "batched bodies";
    batch.castShadow = !first.lines && first.member.object.castShadow;
    batch.receiveShadow = !first.lines && first.member.object.receiveShadow;
    batch.renderOrder = first.member.object.renderOrder;
    const ids = new Map<THREE.BufferGeometry, number>();
    const owners: Member[] = [];
    for (const { piece, ref } of plan) {
      const g = ref ?? piece.geometry;
      let id = ids.get(g);
      if (id === undefined) {
        if (!g.boundingBox) g.computeBoundingBox();
        if (!g.boundingSphere) g.computeBoundingSphere();
        id = batch.addGeometry(g);
        ids.set(g, id);
        this.stats.geometries++;
      }
    }
    for (const { piece, ref, offset } of plan) {
      const instance = batch.addInstance(ids.get(ref ?? piece.geometry)!);
      const colour = perInstance ? baseColour(piece.material)?.clone() ?? null : null;
      if (colour) batch.setColorAt(instance, colour);
      piece.member.parts.push({ batch, instance, offset, material: piece.material, colour });
      owners[instance] = piece.member;
      this.stats.instances++;
    }
    for (const a of Object.values(batch.geometry.attributes)) releaseAfterUpload(a as THREE.BufferAttribute);
    if (batch.geometry.index) releaseAfterUpload(batch.geometry.index);
    this.byInstance.set(batch, owners);
    this.group.add(batch);
    if (first.lines) this.stats.lineBatches++;
    else this.stats.batches++;
  }

  /** A body whose material or vertices are no longer what its batch copied. */
  private changed(m: Member): "material" | "vertices" | null {
    const o = m.object, g = o.geometry as THREE.BufferGeometry;
    if (g !== m.geometry || g.getIndex() !== m.index) return "vertices";
    if (Object.keys(g.attributes).length !== m.versions.length) return "vertices";
    for (const [n, a, v] of m.versions) if (g.attributes[n] !== a || a.version !== v) return "vertices";
    if (m.index && m.index.version !== m.indexVersion) return "vertices";
    if (o.material !== m.material) return "material";
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((x) => (x as THREE.MeshBasicMaterial).wireframe)) return "material";
    return null;
  }

  /** Each frame, before the draw: each batched body's visibility and world matrix into its instances. */
  sync(): void {
    if (!this.members.length) return;
    const moved = new Set<THREE.BatchedMesh>();
    const live = new Set<THREE.BatchedMesh>();
    for (const m of this.members) {
      const o = m.object;
      if (!m.stale) {
        const why = this.changed(m);
        if (why === "vertices") m.stale = true;
        const out = why !== null;
        if (out !== m.out) {
          m.out = out;
          o.layers.mask = out ? m.mask : 1 << BATCHED_LAYER;
        }
      }
      let shown = !m.out && !m.stale && o.visible;
      for (let p = o.parent; shown && p; p = p.parent) shown = p.visible;
      if (shown !== m.shown) {
        m.shown = shown;
        for (const part of m.parts) part.batch.setVisibleAt(part.instance, shown);
      }
      if (!shown) continue;
      const e = o.matrixWorld.elements;
      let same = true;
      for (let k = 0; k < 16; k++)
        if (m.matrix[k] !== e[k]) {
          same = false;
          break;
        }
      for (const part of m.parts) {
        live.add(part.batch);
        // A colour changed in place (a highlight on the body's material) reaches its instance only.
        const now = part.colour && baseColour(part.material);
        if (now && !now.equals(part.colour!)) {
          part.colour!.copy(now);
          part.batch.setColorAt(part.instance, now);
        }
      }
      if (same) continue;
      m.matrix.set(e);
      for (const part of m.parts) {
        tmp.copy(o.matrixWorld);
        if (part.offset) tmp.multiply(part.offset);
        part.batch.setMatrixAt(part.instance, tmp);
        moved.add(part.batch);
      }
    }
    for (const b of this.group.children as THREE.BatchedMesh[]) {
      b.visible = live.has(b);
      if (moved.has(b)) b.boundingSphere = null;
    }
  }
}

/**
 * The draw calls a view of `scene` from `camera` makes, counted as the renderer issues them (a batch is one multi-draw):
 * the visible objects the camera's layers see, one call per material range. Shadows and screen passes are not counted.
 */
export function drawCallsOf(scene: THREE.Object3D, camera: THREE.Camera): number {
  let calls = 0;
  const walk = (o: THREE.Object3D) => {
    if (!o.visible) return;
    if (o.layers.test(camera.layers)) {
      const m = o as THREE.Mesh;
      if ((m as unknown as THREE.BatchedMesh).isBatchedMesh) calls++;
      else if (m.isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints) {
        const g = m.geometry as THREE.BufferGeometry;
        calls += Array.isArray(m.material) && g.groups.length ? g.groups.filter((gr) => (m.material as THREE.Material[])[gr.materialIndex ?? 0]?.visible !== false).length : 1;
      }
    }
    for (const c of o.children) walk(c);
  };
  walk(scene);
  return calls;
}
