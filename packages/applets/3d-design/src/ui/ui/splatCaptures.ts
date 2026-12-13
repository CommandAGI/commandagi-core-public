/**
 * CAPTURED PLACES over the photoreal ground (docs/worlds-and-runs.md § the Matrix's captured places): Gaussian splats
 * of real places, each declared by the document (`<capture>`, 3d-core `PlacedCapture`), placed by its geo pose in the
 * world's ENU frame, streamed tile by tile at the level of detail the camera's distance needs within a budget of
 * splats, and drawn by the viewport's splat renderer (./splatRenderer: EWA projection, depth-sorted, depth-tested
 * against the ground and the buildings).
 *
 * A `<capture src>` is read three ways (geo-core `captureSourceOf`): a folder of CommandAGI's captures through the
 * ground door (`splats`, here and hosted), any other capture folder by refs from the document, or one splat file (a
 * standard 3DGS `.ply` or a `.spz`) that the layer cuts into tiles and levels in memory (geo-core `fileCapture`).
 *
 * A capture is drawn only when its licence lets us serve it (geo-core `mayDrawCapture`); a refused capture is listed
 * with its reason and never drawn. A capture is captured data: the host shows its date and source beside the view,
 * and nothing calls it live. Inside a capture's tiles the modelled buildings and trees step aside (`covers`).
 *
 * A capture's loaded tiles are drawn as one cloud, sorted as one: splats of two tiles that overlap at a seam blend in
 * depth order. Its colours are lit as the ground is (geo-core `captureLight`), and tone-mapped with it; a capture with
 * no `exposure` is drawn in its own colours.
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { geodeticToEnu } from "@commandagi/geo-core/geodesy";
import { SPLATS_SOURCE, groundDoorPath } from "@commandagi/geo-core/ground-sources";
import {
  captureCovers,
  captureLabel,
  captureLight,
  capturePlacement,
  capturePose,
  captureSourceOf,
  distanceToBox,
  emptyCloud,
  fileCapture,
  levelsWithinBudget,
  mayDrawCapture,
  shRest,
  splatLevelFor,
  splatTileFile,
  type CaptureGeoPose,
  type PlacedCaptureRef,
  type SplatCapture,
  type SplatCloud,
  type SplatTile,
} from "@commandagi/geo-core/splats";
import { parseSpzRaw } from "@commandagi/app-3d-design/io/splatCompressed";
import { parsePlySplat } from "@commandagi/app-3d-design/io/scientific";
import { buildSplatObject, type BuiltPrimitive } from "./splatRenderer";
import { FacadePhotos, type FacadeSetRecord } from "./facadePhotos";

/** Splats past this (m from a tile) are not drawn: the ground's own layers stand for the place there. */
const DRAW_RANGE_M = 2_500;
/**
 * The splats drawn at once, over every capture: the GPU's share (each splat is one instanced quad, 76 bytes of
 * attributes) and the CPU's (each one is sorted when the camera moves). Far tiles coarsen first (`levelsWithinBudget`).
 */
export const SPLAT_BUDGET = 1_500_000;
const MAX_INFLIGHT = 2;
const LOD_EVERY_MS = 300;

/** A file by a ref from the open document (`../model/search-path` readRef): null when it cannot be read. */
export type ReadRef = (ref: string) => Promise<Uint8Array | null>;

type TileSplats = { count: number; positions: Float32Array; scales: Float32Array; rotations: Float32Array; colors: Float32Array; shDegree: number; sh: Float32Array | null };
type TileState = { tile: SplatTile; level: number | null; want: number | null; splats?: TileSplats; loading?: number; failed?: string };
type Capture = {
  el: PlacedCaptureRef;
  id: string;
  manifest?: SplatCapture;
  pose?: CaptureGeoPose;
  refused?: string;
  failed?: string;
  group?: THREE.Group;
  tiles: TileState[];
  /** A tile's splats at a level: through the door, by a ref, or from the file's tiles in memory. */
  readTile?: (level: number, key: string) => Promise<TileSplats>;
  /** The loaded tiles as one cloud, rebuilt when a tile comes or goes. */
  built?: BuiltPrimitive;
  dirty?: boolean;
  light: { value: THREE.Vector3 };
};

const gunzip = async (bytes: Uint8Array | ArrayBuffer): Promise<ArrayBuffer> =>
  new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
const bufferOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
/** A `.spz` file is gzip over its payload; a payload already inflated starts with its magic, "NGSP". */
const spzPayload = async (b: Uint8Array): Promise<ArrayBuffer> => (b[0] === 0x1f && b[1] === 0x8b ? gunzip(b) : bufferOf(b));

type Feature = { count: number; positions: ArrayLike<number>; scales: ArrayLike<number>; rotations: ArrayLike<number>; colors: ArrayLike<number>; shDegree?: number; sh?: ArrayLike<number> | null };
const tileOf = (f: Feature): TileSplats => ({
  count: f.count,
  positions: Float32Array.from(f.positions),
  scales: Float32Array.from(f.scales),
  rotations: Float32Array.from(f.rotations),
  colors: Float32Array.from(f.colors),
  shDegree: f.shDegree ?? 0,
  sh: f.sh ? Float32Array.from(f.sh) : null,
});

/** The app's readers give rotations as x, y, z, w; geo-core's clouds hold w, x, y, z. */
function cloudOf(f: Feature): SplatCloud {
  const deg = f.sh ? (f.shDegree ?? 0) : 0;
  const c = emptyCloud(f.count, deg);
  c.positions.set(f.positions), c.scales.set(f.scales), c.colors.set(f.colors);
  for (let i = 0; i < f.count; i++) c.rotations.set([f.rotations[i * 4 + 3]!, f.rotations[i * 4]!, f.rotations[i * 4 + 1]!, f.rotations[i * 4 + 2]!], i * 4);
  if (deg && f.sh) c.sh.set(Array.from(f.sh).slice(0, f.count * shRest(deg) * 3));
  return c;
}
function featureOf(c: SplatCloud): TileSplats {
  const rotations = new Float32Array(c.count * 4);
  for (let i = 0; i < c.count; i++) rotations.set([c.rotations[i * 4 + 1]!, c.rotations[i * 4 + 2]!, c.rotations[i * 4 + 3]!, c.rotations[i * 4]!], i * 4);
  return { count: c.count, positions: c.positions, scales: c.scales, rotations, colors: c.colors, shDegree: c.shDegree, sh: c.shDegree ? c.sh : null };
}

export class SplatCaptures {
  readonly group = new THREE.Group();
  private readonly captures: Capture[] = [];
  /** Settles when every declared capture is read (or failed): the buildings wait on it to know what steps aside. */
  readonly ready: Promise<void>;
  /** The captures' photo façades (./facadePhotos): read with each capture, laid on the buildings' walls. */
  readonly facades = new FacadePhotos();
  private readonly label: HTMLDivElement;
  private inflight = 0;
  private lastLod = -Infinity;
  private disposed = false;
  private masked = { buildings: 0, trees: 0 };
  private budgeted = 0;

  constructor(
    private readonly geo: GeoReference,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly host: HTMLElement,
    placed: readonly PlacedCaptureRef[],
    private readonly readRef: ReadRef,
    private readonly budget = SPLAT_BUDGET,
  ) {
    this.group.name = "splat-captures";
    this.label = document.createElement("div");
    this.label.className = "viewport-capture-label";
    Object.assign(this.label.style, {
      // Bottom right, over the status bar (./MatrixStatusBar.tsx), which holds the ground's and the tracks' credits.
      position: "absolute", right: "8px", bottom: "30px", fontSize: "10px", opacity: "0.75", pointerEvents: "none",
      color: "var(--text-muted, #888)", maxWidth: "45%", textAlign: "right",
    });
    host.appendChild(this.label);
    this.ready = Promise.all(placed.map((el) => this.read(el))).then(() => this.showLabel());
  }

  private async read(el: PlacedCaptureRef): Promise<void> {
    const cap: Capture = { el, id: el.id, tiles: [], light: { value: new THREE.Vector3(1, 1, 1) } };
    this.captures.push(cap);
    try {
      const how = captureSourceOf(el.src);
      if (!how) throw new Error(`${el.src} is not a capture: a capture folder's capture.json, a .ply or a .spz`);
      let m: SplatCapture;
      if (how.kind === "door") {
        const res = await fetch(groundDoorPath(SPLATS_SOURCE, `${how.id}/capture.json`));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        m = (await res.json()) as SplatCapture;
        cap.readTile = async (level, key) => {
          const res = await fetch(groundDoorPath(SPLATS_SOURCE, `${how.id}/${splatTileFile(level, key)}`));
          if (!res.ok) throw new Error(`${key} level ${level}: HTTP ${res.status}`);
          return tileOf(parseSpzRaw(await spzPayload(new Uint8Array(await res.arrayBuffer())), `${el.id}/${key}`));
        };
      } else if (how.kind === "folder") {
        const raw = await this.readRef(el.src);
        if (!raw) throw new Error(`${el.src} cannot be read from this document`);
        m = JSON.parse(new TextDecoder().decode(raw)) as SplatCapture;
        cap.readTile = async (level, key) => {
          const b = await this.readRef(`${how.dir}${splatTileFile(level, key)}`);
          if (!b) throw new Error(`${key} level ${level}: not found`);
          return tileOf(parseSpzRaw(await spzPayload(b), `${el.id}/${key}`));
        };
      } else {
        const raw = await this.readRef(el.src);
        if (!raw) throw new Error(`${el.src} cannot be read from this document`);
        const f = how.format === "ply" ? parsePlySplat(bufferOf(raw), el.src) : parseSpzRaw(await spzPayload(raw), el.src);
        const made = fileCapture(el, cloudOf(f));
        m = made.capture;
        cap.readTile = async (level, key) => featureOf(made.clouds[level]!.get(key)!);
      }
      const gate = mayDrawCapture(m);
      if (!gate.ok) {
        cap.refused = gate.reason;
        return;
      }
      if (how.kind !== "file") await this.readFacades(how.kind === "door" ? { door: how.id } : { dir: how.dir });
      cap.manifest = m;
      cap.pose = capturePose(m, el.at);
      cap.group = this.placeCapture(m.id, cap.pose);
      cap.tiles = m.tiles.map((tile) => ({ tile, level: null, want: null }));
      this.applyLight(cap);
      if (!this.disposed) this.group.add(cap.group);
    } catch (e) {
      cap.failed = `${el.id}: ${(e as Error).message}`;
    }
  }

  /**
   * The capture's façade set (`facades/facades.json`), when it has one: its buildings' photo walls (./facadePhotos), read
   * before `ready` so a building's walls know their photo when they are meshed. A capture without one has none.
   */
  private async readFacades(where: { door: string } | { dir: string }): Promise<void> {
    const file = (name: string): Promise<Blob | null> =>
      "door" in where
        ? fetch(groundDoorPath(SPLATS_SOURCE, `${where.door}/facades/${name}`)).then((r) => (r.ok ? r.blob() : null), () => null)
        : this.readRef(`${where.dir}facades/${name}`).then((b) => (b ? new Blob([b as BlobPart]) : null), () => null);
    const json = await file("facades.json");
    if (!json) return;
    try {
      this.facades.add(JSON.parse(await json.text()) as FacadeSetRecord, file);
    } catch {
      // A set that does not parse is no set: the walls keep their families.
    }
  }

  /** The capture's frame (metres at its pose) inside the world's (millimetres at the world's origin). */
  private placeCapture(id: string, pose: CaptureGeoPose): THREE.Group {
    const g = new THREE.Group();
    g.name = `capture ${id}`;
    const m = new THREE.Matrix4().makeScale(1000, 1000, 1000).multiply(new THREE.Matrix4().fromArray(capturePlacement(pose, this.geo.origin)));
    m.decompose(g.position, g.quaternion, g.scale);
    g.updateMatrixWorld(true);
    return g;
  }

  /** Whether a capture shows the place at (lat, lon): a building or tree there steps aside for it. */
  covers(latDeg: number, lonDeg: number, what: "buildings" | "trees"): boolean {
    for (const c of this.captures) {
      if (!c.manifest || !c.pose) continue;
      const e = geodeticToEnu({ latDeg, lonDeg, heightM: c.pose.heightM }, c.pose);
      // Into the capture's own axes: its +y at the heading, clockwise from north.
      const h = ((c.pose.headingDeg ?? 0) * Math.PI) / 180;
      const x = e[0] * Math.cos(h) - e[1] * Math.sin(h), y = e[0] * Math.sin(h) + e[1] * Math.cos(h);
      if (captureCovers(c.manifest, x, y)) {
        this.masked[what]++;
        return true;
      }
    }
    return false;
  }

  /**
   * The cells the captures cover (`captureCovers`: a tile with a splat), as world-mm boxes [min x, min y, max x, max y]
   * in the scene's frame: where the terrain sinks under them. A cell is a box of its turned corners.
   */
  cells(): Array<[number, number, number, number]> {
    const out: Array<[number, number, number, number]> = [];
    const p = new THREE.Vector3();
    for (const c of this.captures) {
      if (!c.manifest || !c.group) continue;
      c.group.updateMatrix();
      const m = c.group.matrix;
      const s = c.manifest.tileM;
      for (const t of c.manifest.tiles) {
        if (!((t.counts[0] ?? 0) >= 1)) continue;
        const [tx, ty] = t.key.split("_").map(Number) as [number, number];
        const box = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number];
        for (const [x, y] of [[tx, ty], [tx + 1, ty], [tx, ty + 1], [tx + 1, ty + 1]] as const) {
          p.set(x * s, y * s, 0).applyMatrix4(m);
          box[0] = Math.min(box[0], p.x), box[1] = Math.min(box[1], p.y), box[2] = Math.max(box[2], p.x), box[3] = Math.max(box[3], p.y);
        }
        out.push(box);
      }
    }
    this.sunkCells = out.length;
    return out;
  }
  private sunkCells = 0;

  /**
   * The light on level ground (linear sRGB, the scene's light unit) at the world's instant: each capture's colours are
   * lit by it through its albedo gain (geo-core `captureLight`), as the ground's albedo is.
   */
  setLight(groundIlluminanceRgb: readonly number[]): void {
    this.groundLight = [...groundIlluminanceRgb];
    for (const c of this.captures) this.applyLight(c);
  }
  private groundLight: number[] | null = null;

  private applyLight(c: Capture): void {
    if (!c.manifest?.exposure || !this.groundLight) return;
    const k = captureLight(c.manifest.exposure, this.groundLight);
    c.light.value.set(k[0], k[1], k[2]);
  }

  /** The words beside the view: each drawn capture's date and source, never "live"; a refused one, why. */
  private showLabel(): void {
    this.label.textContent = this.captures
      .map((c) => (c.manifest ? captureLabel(c.manifest) : c.refused ? `${c.id} is not drawn: ${c.refused}` : c.failed ? `${c.id} could not be read` : ""))
      .filter(Boolean)
      .join(" · ");
  }

  /**
   * Every frame: each capture's cloud re-sorts for the camera. Every LOD_EVERY_MS: each tile's level is chosen by its
   * distance, the levels of every capture are held within the budget (far tiles coarsen first), and they are loaded.
   */
  update(camera: THREE.PerspectiveCamera, now: number): void {
    for (const c of this.captures) c.built?.update?.(camera);
    if (now - this.lastLod < LOD_EVERY_MS) return;
    this.lastLod = now;
    for (const c of this.captures) if (c.dirty) this.rebuild(c);
    const focalPx = this.renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const cam = new THREE.Vector3();
    camera.getWorldPosition(cam);
    const all: { c: Capture; t: TileState; d: number; want: number | null }[] = [];
    for (const c of this.captures) {
      if (!c.manifest || !c.group) continue;
      // The camera in the capture's frame (metres), to measure each tile's distance in its own units.
      const local = c.group.worldToLocal(cam.clone());
      for (const t of c.tiles) {
        const d = distanceToBox([local.x, local.y, local.z], t.tile.min, t.tile.max);
        all.push({ c, t, d, want: splatLevelFor(c.manifest.levels, d, focalPx, { rangeM: DRAW_RANGE_M }) });
      }
    }
    all.sort((a, b) => a.d - b.d);
    const held = levelsWithinBudget(all.map((a) => ({ want: a.want, counts: a.t.tile.counts })), this.budget);
    this.budgeted = held.filter((l, i) => l !== all[i]!.want).length;
    all.forEach(({ c, t }, i) => {
      t.want = held[i]!;
      if (t.want === null && t.splats) this.drop(c, t);
      else if (t.want !== null && t.want !== t.level && t.loading === undefined && this.inflight < MAX_INFLIGHT) this.load(c, t, t.want);
    });
  }

  private load(c: Capture, t: TileState, level: number): void {
    t.loading = level;
    this.inflight++;
    c.readTile!(level, t.tile.key)
      .then((splats) => {
        if (this.disposed) return;
        t.splats = splats;
        t.level = level;
        t.failed = undefined;
        c.dirty = true;
      })
      .catch((e: Error) => (t.failed = e.message))
      .finally(() => {
        t.loading = undefined;
        this.inflight--;
      });
  }

  private drop(c: Capture, t: TileState): void {
    t.splats = undefined;
    t.level = null;
    c.dirty = true;
  }

  /** The capture's loaded tiles as one cloud: one sort for all of them, so a seam blends in depth order. */
  private rebuild(c: Capture): void {
    c.dirty = false;
    c.built?.object.parent?.remove(c.built.object);
    c.built?.dispose();
    c.built = undefined;
    const tiles = c.tiles.flatMap((t) => (t.splats ? [t.splats] : []));
    const count = tiles.reduce((n, s) => n + s.count, 0);
    if (!count || !c.group) return;
    // One SH degree for the capture (every tile of it was trained together); a tile without SH is drawn with zeros.
    const deg = Math.max(...tiles.map((s) => (s.sh ? s.shDegree : 0)));
    const rest = shRest(deg);
    const all = { positions: new Float32Array(count * 3), scales: new Float32Array(count * 3), rotations: new Float32Array(count * 4), colors: new Float32Array(count * 4), sh: rest ? new Float32Array(count * rest * 3) : null };
    let n = 0;
    for (const s of tiles) {
      all.positions.set(s.positions, n * 3), all.scales.set(s.scales, n * 3), all.rotations.set(s.rotations, n * 4), all.colors.set(s.colors, n * 4);
      if (all.sh && s.sh && s.shDegree === deg) all.sh.set(s.sh, n * rest * 3);
      n += s.count;
    }
    c.built = buildSplatObject(
      { kind: "splat", id: c.id, featureId: c.id as never, count, positions: all.positions, scales: all.scales, rotations: all.rotations, colors: all.colors, shDegree: deg, sh: all.sh },
      c.manifest?.exposure ? { light: c.light } : {},
    );
    c.group.add(c.built.object);
  }

  /** The layer as `data-ground` lists it: each capture's provenance, what is drawn at which level, and what stepped aside. */
  stats(): Record<string, unknown> {
    const tiles = { ready: 0, loading: 0, failed: 0 };
    let splats = 0;
    const byLevel: Record<string, number> = {};
    for (const c of this.captures)
      for (const t of c.tiles) {
        if (t.splats) tiles.ready++, (splats += t.splats.count), (byLevel[`level${t.level}`] = (byLevel[`level${t.level}`] ?? 0) + 1);
        else if (t.failed) tiles.failed++;
        else if (t.loading !== undefined) tiles.loading++;
      }
    return {
      layer: "captures",
      kind: "derived",
      live: false,
      source: SPLATS_SOURCE.name,
      licence: [...new Set(this.captures.flatMap((c) => (c.manifest ? [c.manifest.provenance.licence] : [])))].join(", ") || "none drawn",
      attribution: this.captures.flatMap((c) => (c.manifest ? [c.manifest.provenance.attribution] : [])).join("; "),
      label: this.label.textContent,
      tiles,
      budget: { splats: this.budget, tilesCoarsened: this.budgeted },
      counts: { captures: this.captures.filter((c) => c.manifest).length, splats, ...byLevel, buildingsSteppedAside: this.masked.buildings, treesSteppedAside: this.masked.trees, terrainSunkCells: this.sunkCells },
      note: "Gaussian splats of captured places (derived, never live), each declared by the document's <capture>; view-dependent colour to SH band 1 (the files keep the trained degree); one sorted cloud per capture; colours lit by the light on level ground through the capture's albedo gain; inside a capture's tiles the modelled buildings and trees are not drawn and the terrain is sunk 1.5 m in the depth test",
      captures: this.captures.map((c) =>
        c.manifest
          ? {
              id: c.id,
              src: c.el.src,
              at: c.pose,
              devices: c.manifest.provenance.devices,
              date: c.manifest.provenance.captured,
              licence: c.manifest.provenance.licence,
              attribution: c.manifest.provenance.attribution,
              terms: c.manifest.provenance.terms,
              photos: c.manifest.provenance.photos,
              method: c.manifest.provenance.method,
              georeferenceRmsM: c.manifest.georeference.rmsM,
              wallsRmsM: c.manifest.georeference.walls?.rmsM ?? null,
              shDegree: c.manifest.shDegree,
              albedoGain: c.manifest.exposure?.albedoGain ?? null,
              light: c.manifest.exposure ? c.light.value.toArray().map((v) => Math.round(v * 1e4) / 1e4) : null,
            }
          : { id: c.id, src: c.el.src, ...(c.refused ? { refused: c.refused } : {}), ...(c.failed ? { failed: c.failed } : {}) },
      ),
      facades: this.facades.stats(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.facades.dispose();
    for (const c of this.captures) {
      for (const t of c.tiles) this.drop(c, t);
      this.rebuild(c);
    }
    this.group.clear();
    this.label.remove();
  }
}
