/**
 * A building's photo façade in the viewer (docs/worlds-and-runs.md § the Matrix's façades): a capture's façade set
 * (`facades/facades.json` and one JPEG a building, baked by scripts/workbench/matrix-facades.mjs) is read with the
 * capture, and each building's JPEG is drawn into one atlas texture that every wall material shares. A photo wall's
 * vertices carry their place in the atlas (`facadePhoto`, ./facadeMaterial); every other wall keeps its façade family.
 *
 * GPU memory: the atlas is the smallest square power of two that holds every building's JPEG at full size, from
 * `ATLAS_MIN_PX` to `ATLAS_MAX_PX` (4096: 64 MiB of RGBA and 21 MiB of mip levels). When the full sizes do not fit
 * there, every JPEG is drawn at a half, a quarter, then an eighth; what does not fit even then keeps its family, and the
 * stats say how many (`dropped`). Each JPEG starts on a multiple of `ATLAS_ALIGN_PX` with as many clear pixels after it,
 * so the first three mip levels never mix two buildings; past those a wall is under an eighth of its texels on screen.
 *
 * Until its JPEG arrives a building's place in the atlas is clear (alpha 0), and its walls wear their family: the shader
 * mixes by the photo's alpha (`facadeMaterial`). Two sets that hold one building (two passes of one place): the set whose
 * photos' instant is nearest the instant drawn when the walls are first meshed, as the offline render chooses.
 */
import * as THREE from "three";
import { CAPTURE_LICENCES } from "@commandagi/geo-core/splats";

/** One wall of a building as facades.json lists it: its footprint edge, its ends (degrees), and its place in the JPEG. */
export interface FacadeWallRecord {
  edge: number;
  a: [number, number];
  b: [number, number];
  state: "photo" | "synthetic";
  /** In the building's JPEG (px): its left column, and its texels along and up; it stands on the image's bottom row. */
  atlas?: { x: number; width: number; height: number };
}
export interface FacadeBuildingRecord {
  id: string;
  walls: FacadeWallRecord[];
  file?: string;
  width?: number;
  height?: number;
  credit?: string;
}
/** What the viewer reads of a façade set. */
export interface FacadeSetRecord {
  capture: string;
  texelM: number;
  licence: string;
  attribution: string;
  terms?: string;
  light?: { instantUtc?: string };
  buildings: FacadeBuildingRecord[];
}

export const ATLAS_MAX_PX = 4096;
export const ATLAS_MIN_PX = 256;
export const ATLAS_ALIGN_PX = 8;
const SCALES = [1, 0.5, 0.25, 0.125];

/** A building's place in the atlas (px from its top left) and the scale its JPEG is drawn at. */
export interface AtlasRect {
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
}

const roundUp = (n: number, k: number) => Math.ceil(n / k) * k;

/** Shelves, tallest first: the rects of what fits in a square of `size` at `scale`, and the keys that do not. */
function shelves(items: ReadonlyArray<{ key: string; width: number; height: number }>, size: number, scale: number): { rects: Map<string, AtlasRect>; left: string[] } {
  const rects = new Map<string, AtlasRect>();
  const left: string[] = [];
  let x = 0, y = 0, shelfH = 0;
  for (const it of [...items].sort((p, q) => q.height - p.height || q.width - p.width)) {
    const w = Math.ceil(it.width * scale), h = Math.ceil(it.height * scale);
    const cw = roundUp(w + ATLAS_ALIGN_PX, ATLAS_ALIGN_PX), ch = roundUp(h + ATLAS_ALIGN_PX, ATLAS_ALIGN_PX);
    if (x + cw > size) (y += shelfH), (x = 0), (shelfH = 0);
    if (cw > size || y + ch > size) {
      left.push(it.key);
      continue;
    }
    rects.set(it.key, { x, y, w, h, scale });
    x += cw;
    shelfH = Math.max(shelfH, ch);
  }
  return { rects, left };
}

/**
 * The atlas for these JPEGs (px): the smallest power-of-two square from `ATLAS_MIN_PX` that holds them all at full
 * size, else `maxPx` at the largest of a half, a quarter or an eighth that holds them all, else `maxPx` at an eighth with
 * what does not fit `dropped`.
 */
export function packFacadeAtlas(items: ReadonlyArray<{ key: string; width: number; height: number }>, maxPx = ATLAS_MAX_PX): { size: number; scale: number; rects: Map<string, AtlasRect>; dropped: string[] } {
  for (const scale of SCALES)
    for (let size = ATLAS_MIN_PX; size <= maxPx; size *= 2) {
      if (scale < 1 && size < maxPx) continue;
      const { rects, left } = shelves(items, size, scale);
      if (!left.length) return { size, scale, rects, dropped: [] };
    }
  const scale = SCALES[SCALES.length - 1]!;
  const { rects, left } = shelves(items, maxPx, scale);
  return { size: maxPx, scale, rects, dropped: left };
}

/**
 * A point of a photo wall (`s` along its edge from its start and `t` up from its foot, m: geo-core `buildingMesh`
 * `wallSt`) as a texture coordinate of the atlas (u right, v up: the canvas is uploaded flipped, three's default). The
 * wall's texels are `texelM` apart in the building's JPEG, from its column `atlas.x`, standing on the JPEG's bottom row;
 * a point is held half a texel inside its wall, so the filter never reads its neighbour's.
 */
export function photoWallUv(rect: AtlasRect, imageHeight: number, wall: { x: number; width: number; height: number }, texelM: number, s: number, t: number, atlasPx: number): [number, number] {
  const px = Math.min(Math.max(s / texelM, 0.5), wall.width - 0.5);
  const py = Math.min(Math.max(t / texelM, 0.5), wall.height - 0.5);
  const xA = rect.x + rect.scale * (wall.x + px);
  const yA = rect.y + rect.scale * (imageHeight - py);
  return [xA / atlasPx, 1 - yA / atlasPx];
}

/**
 * A building's photo walls by the index of its wall in `buildingMesh`'s `walls` (the bake numbers them the same way:
 * the footprint's edges, then each courtyard's), each checked by its start: `toLocal` puts the record's start (degrees)
 * in the mesh's frame, and a wall whose start is more than `toleranceM` from the mesh's is not this wall (another
 * footprint, another fill of the heights) and keeps its family.
 */
export function photoWallsOf(b: FacadeBuildingRecord, faces: ReadonlyArray<{ a: readonly [number, number] }>, toLocal: (latDeg: number, lonDeg: number) => readonly [number, number], toleranceM = 0.5): Map<number, FacadeWallRecord> {
  const out = new Map<number, FacadeWallRecord>();
  for (const w of b.walls) {
    const face = faces[w.edge];
    if (w.state !== "photo" || !w.atlas || !face) continue;
    const [x, y] = toLocal(w.a[0], w.a[1]);
    if (Math.hypot(x - face.a[0], y - face.a[1]) <= toleranceM) out.set(w.edge, w);
  }
  return out;
}

/**
 * The atlas coordinates of a building's photo-wall vertices, as [vertex, u, v] triples (the vertex numbered in the
 * mesh's `wall`), and how many of its photo walls matched the mesh. The other walls' vertices are not listed.
 */
export function photoVertexUvs(photo: PartPhoto, mesh: { wall: ArrayLike<number>; wallSt: ArrayLike<number>; wallEdge: ArrayLike<number>; walls: ReadonlyArray<{ a: readonly [number, number] }> }, toLocal: (latDeg: number, lonDeg: number) => readonly [number, number]): { uvs: number[]; matched: number; listed: number } {
  const byEdge = photoWallsOf(photo.building, mesh.walls, toLocal);
  const uvs: number[] = [];
  for (let v = 0; v < mesh.wall.length / 3; v++) {
    const w = byEdge.get(mesh.wallEdge[Math.floor(v / 3)]!);
    if (w) uvs.push(v, ...photoWallUv(photo.rect, photo.building.height!, w.atlas!, photo.texelM, mesh.wallSt[v * 2]!, mesh.wallSt[v * 2 + 1]!, photo.atlasPx));
  }
  return { uvs, matched: byEdge.size, listed: photo.building.walls.filter((w) => w.state === "photo" && w.atlas).length };
}

/** Whether a façade set may be drawn: its licence lets us serve it (the captures' list) and it says whose photos it shows. */
export function mayDrawFacades(set: Pick<FacadeSetRecord, "licence" | "attribution">): { ok: true } | { ok: false; reason: string } {
  if (!(set.licence in CAPTURE_LICENCES)) return { ok: false, reason: `licence ${set.licence || "(none)"} is not one we may serve` };
  if (!set.attribution) return { ok: false, reason: "the set does not say whose photos it shows" };
  return { ok: true };
}

/** A building's photo façade, ready to lay on its walls: its record, its set's texel, its place in the atlas. */
export interface PartPhoto {
  building: FacadeBuildingRecord;
  texelM: number;
  rect: AtlasRect;
  atlasPx: number;
  capture: string;
}

/** Reads one file of a set's `facades/` folder (its JPEG): null when it cannot be read. */
export type ReadFacadeFile = (file: string) => Promise<Blob | null>;

/** At most this many JPEGs are read at once; the atlas is uploaded again at most this often (ms) while they arrive. */
const READS_AT_ONCE = 2;
const UPLOAD_EVERY_MS = 250;

export class FacadePhotos {
  /** The atlas every wall material samples (`facadePhotoMap`); null until a set has a photo building. */
  readonly uniform: { value: THREE.Texture | null } = { value: null };
  private readonly sets: Array<{ set: FacadeSetRecord; read: ReadFacadeFile }> = [];
  private readonly refused: Array<{ capture: string; reason: string }> = [];
  private chosen: Map<string, PartPhoto> | null = null;
  private packed: { size: number; scale: number; dropped: string[] } | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private texture: THREE.CanvasTexture | null = null;
  private loaded = 0;
  private failed: string[] = [];
  private uploadTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  /** A capture's façade set, as read from its folder; refused (and listed) when its licence does not let us serve it. */
  add(set: FacadeSetRecord, read: ReadFacadeFile): void {
    const gate = mayDrawFacades(set);
    if (!gate.ok) {
      this.refused.push({ capture: set.capture, reason: gate.reason });
      return;
    }
    if (this.chosen) return; // packed already: a set read after the first walls were meshed waits for the next viewer
    this.sets.push({ set, read });
  }

  /**
   * The photo façade of a part (`BuildingPart.id`), or null. The first call chooses each building's set (nearest
   * `instantMs`, else the first read), packs the atlas and starts reading the JPEGs.
   */
  forPart(id: string, instantMs: number | null): PartPhoto | null {
    if (!this.chosen) this.pack(instantMs);
    return this.chosen!.get(id) ?? null;
  }

  private pack(instantMs: number | null): void {
    const pick = new Map<string, { set: FacadeSetRecord; read: ReadFacadeFile; b: FacadeBuildingRecord; off: number }>();
    for (const { set, read } of this.sets) {
      const at = set.light?.instantUtc ? Date.parse(set.light.instantUtc) : NaN;
      const off = instantMs === null || !Number.isFinite(at) ? Infinity : Math.abs(at - instantMs);
      for (const b of set.buildings) {
        if (!b.file || !b.width || !b.height || !b.walls.some((w) => w.state === "photo" && w.atlas)) continue;
        const had = pick.get(b.id);
        if (!had || off < had.off) pick.set(b.id, { set, read, b, off });
      }
    }
    this.chosen = new Map();
    if (!pick.size) return;
    const { size, scale, rects, dropped } = packFacadeAtlas([...pick.values()].map((p) => ({ key: p.b.id, width: p.b.width!, height: p.b.height! })));
    this.packed = { size, scale, dropped };
    const queue: Array<() => Promise<void>> = [];
    for (const p of pick.values()) {
      const rect = rects.get(p.b.id);
      if (!rect) continue;
      this.chosen.set(p.b.id, { building: p.b, texelM: p.set.texelM, rect, atlasPx: size, capture: p.set.capture });
      queue.push(() => this.draw(p.read, p.b, rect));
    }
    // No page (a test of the walls' coordinates): the walls are laid out, and no JPEG is read.
    if (typeof document === "undefined") return;
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = size;
    const tex = new THREE.CanvasTexture(this.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    this.texture = tex;
    this.uniform.value = tex;
    const next = async (): Promise<void> => {
      for (let job = queue.shift(); job && !this.disposed; job = queue.shift()) await job();
    };
    for (let i = 0; i < READS_AT_ONCE; i++) void next();
  }

  private async draw(read: ReadFacadeFile, b: FacadeBuildingRecord, rect: AtlasRect): Promise<void> {
    try {
      const blob = await read(b.file!);
      if (!blob) throw new Error("not found");
      const bitmap = await createImageBitmap(blob);
      if (this.disposed || !this.canvas) return bitmap.close();
      this.canvas.getContext("2d")!.drawImage(bitmap, rect.x, rect.y, b.width! * rect.scale, b.height! * rect.scale);
      bitmap.close();
      this.loaded++;
      this.uploadTimer ??= setTimeout(() => {
        this.uploadTimer = null;
        if (this.texture) this.texture.needsUpdate = true;
      }, UPLOAD_EVERY_MS);
    } catch (e) {
      this.failed.push(`${b.file}: ${(e as Error).message}`);
    }
  }

  /** The façades as `data-ground` lists them, under the captures: what was packed, at what size, and whose photos. */
  stats(): Record<string, unknown> {
    return {
      sets: this.sets.map(({ set }) => ({ capture: set.capture, licence: set.licence, attribution: set.attribution, terms: set.terms ?? null, instantUtc: set.light?.instantUtc ?? null })),
      refused: this.refused,
      atlas: this.packed ? { px: this.packed.size, scale: this.packed.scale, mipmapped: true, buildings: this.chosen?.size ?? 0, dropped: this.packed.dropped.length, loaded: this.loaded, failed: this.failed.length } : null,
      failed: this.failed.slice(0, 5),
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.uploadTimer) clearTimeout(this.uploadTimer);
    this.texture?.dispose();
    this.uniform.value = null;
    this.canvas = null;
  }
}
