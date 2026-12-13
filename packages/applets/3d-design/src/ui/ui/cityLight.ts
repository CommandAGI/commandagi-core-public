/**
 * THE CITY'S LIGHT at a ride's distance (docs/worlds-and-runs.md § the city's light): what the Matrix's photoreal
 * ground (./photorealGround) adds to its sun and sky so packed towers read as a city, through light alone.
 *
 *   - The sun's shadow map is fitted to what the camera sees out to `SHADOW_REACH_M`, in the light's own frame, with a
 *     margin, and drawn again only when that box no longer holds the view, the sun moves or tiles come and go
 *     (`fitSunShadow`). The viewer's shadow map had followed the point looked at, ±900 m, and was drawn once, before
 *     the towers loaded: no tower cast a shadow (2026-11-08).
 *   - Each wall's sky, from its neighbours at load (`OccluderIndex`, `wallSky`): four level rays from the middle of the
 *     wall, each giving the first building it meets within `SKY_REACH_M` and that building's top. The façade shader
 *     (./facadeMaterial) turns them, at each point's height, into the share of sky the point sees and whether its
 *     reflection meets a building: what darkens the gaps between packed towers and the glass low in them.
 *   - The haze's in-scatter by the angle to the sun (`hazeLobe`, `sunHaze`): the air is brighter toward the sun
 *     (the aerosol's forward lobe) than across or away from it. Fitted to the atmosphere model in three directions at
 *     the camera's pitch, a quadratic in the cosine of the angle, as a factor on the haze fitted along the view.
 *
 * A tile that loads or is let go queues the walls of the tiles within `SKY_REACH_M` of it (`SkyKeeper`), recomputed a fixed
 * budget of walls a frame: a wall's sky is the same whatever order its tiles arrived in.
 */
import { WEATHER_PERIOD_M } from "@commandagi/3d-core/cloud-volume";
import * as THREE from "three";

/** The rays' directions from a wall's outward normal, toward the wall's run (a → b), in degrees. */
export const SKY_RAY_DEG = [-60, -20, 20, 60] as const;
/** How far a ray looks for a building (m). A 200 m tower 400 m off still hides the sky up to 27° over a street. */
export const SKY_REACH_M = 400;
/**
 * The radiance of what a blocked ray meets (a neighbour's wall, the street under it) over what the sky probe gives in
 * that direction: a wall of albedo 0.35 in shade under the B-LVE instant's sky and ground (12.5 klx, 3d-core
 * atmosphere.ts) is about 1.4 kcd/m², the probe's ground and low sky 4.4 to 8 kcd/m², so 0.2 to 0.3; a sunlit neighbour
 * would be 2. The lower walls of a canyon, which the sun reaches little, are what the gaps show. 0.2: the low end of
 * that range, which the tone sweep of 2026-11-08 favoured at every exposure tried (a side-lit B-LVE view against an
 * aerial photo at the same range; 0.1, out of the range, read closer still; docs/research/matrix-photoreal.md § the
 * towers' tone). The tone moves little with it (0.1 to 0.6: luma +8 %, spread −11 %), so it stays SYNTHETIC.
 */
export const CITY_K = 0.2;
/** How far the sun's shadow reaches from the eye (m): a ride's city is 1.5 to 9 km off. */
export const SHADOW_REACH_M = 10_000;
/** The highest receiver over the ground the box must hold (m): Hong Kong's towers and the hills behind them. */
const SHADOW_TOP_M = 600;
/** Casters toward the sun beyond the receivers (m along the light): a tower's top, or the Peak, outside the view. */
const SHADOW_CASTERS_M = 2_000;

type Edge = { ax: number; ay: number; bx: number; by: number; nx: number; ny: number; top: number };

/**
 * The walls of the loaded buildings, by tile, in one grid (cells of `CELL_M`, ENU metres), for level rays. A wall is
 * met only from its outside (a ray that starts inside a building's outline, a part's wall inside the whole, passes out
 * through it).
 */
export class OccluderIndex {
  private static readonly CELL_M = 25;
  private readonly cells = new Map<string, Edge[]>();
  private readonly byTile = new Map<string, Array<[string, Edge]>>();

  /** A tile's walls: each edge a → b with the outside on its right (geo-core `WallFace`), and its building's top (m). */
  add(tile: string, walls: Iterable<{ a: readonly [number, number]; b: readonly [number, number]; top: number }>): void {
    this.remove(tile);
    const held: Array<[string, Edge]> = [];
    const c = OccluderIndex.CELL_M;
    for (const w of walls) {
      const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], l = Math.hypot(dx, dy);
      if (l < 1e-3) continue;
      const e: Edge = { ax: w.a[0], ay: w.a[1], bx: w.b[0], by: w.b[1], nx: dy / l, ny: -dx / l, top: w.top };
      // Every cell the edge's box touches (edges are short against a cell or two; a long one takes a few more).
      for (let i = Math.floor(Math.min(e.ax, e.bx) / c); i <= Math.floor(Math.max(e.ax, e.bx) / c); i++)
        for (let j = Math.floor(Math.min(e.ay, e.by) / c); j <= Math.floor(Math.max(e.ay, e.by) / c); j++) {
          const k = `${i},${j}`;
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push(e);
          held.push([k, e]);
        }
    }
    this.byTile.set(tile, held);
  }

  remove(tile: string): void {
    for (const [k, e] of this.byTile.get(tile) ?? []) {
      const list = this.cells.get(k);
      if (!list) continue;
      const i = list.indexOf(e);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) this.cells.delete(k);
    }
    this.byTile.delete(tile);
  }

  /** The first wall a level ray from (x, y) along (dx, dy) (unit) meets from outside within `reach`: its distance and its building's top, or null. */
  cast(x: number, y: number, dx: number, dy: number, reach: number): { d: number; top: number } | null {
    const c = OccluderIndex.CELL_M;
    let i = Math.floor(x / c), j = Math.floor(y / c);
    const si = dx > 0 ? 1 : -1, sj = dy > 0 ? 1 : -1;
    // Amanatides–Woo: the distance to the next cell boundary on each axis, and per cell.
    const tdx = Math.abs(dx) > 1e-9 ? c / Math.abs(dx) : Infinity, tdy = Math.abs(dy) > 1e-9 ? c / Math.abs(dy) : Infinity;
    let tx = Math.abs(dx) > 1e-9 ? ((dx > 0 ? (i + 1) * c - x : x - i * c) / Math.abs(dx)) : Infinity;
    let ty = Math.abs(dy) > 1e-9 ? ((dy > 0 ? (j + 1) * c - y : y - j * c) / Math.abs(dy)) : Infinity;
    let best: { d: number; top: number } | null = null;
    for (let t = 0; t <= reach; ) {
      for (const e of this.cells.get(`${i},${j}`) ?? []) {
        // Met from outside only: the ray runs against the wall's outward normal.
        if (dx * e.nx + dy * e.ny >= 0) continue;
        const ex = e.bx - e.ax, ey = e.by - e.ay, den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const qx = e.ax - x, qy = e.ay - y;
        const s = (qx * ey - qy * ex) / den, u = (qx * dy - qy * dx) / den;
        if (s > 0.05 && s <= reach && u >= 0 && u <= 1 && (!best || s < best.d)) best = { d: s, top: e.top };
      }
      const next = Math.min(tx, ty);
      // A hit nearer than this cell's far side is the first: no wall further on can be nearer.
      if (best && best.d <= next) return best;
      t = next;
      if (tx < ty) (tx += tdx), (i += si);
      else (ty += tdy), (j += sj);
    }
    // Every hit kept is within the reach (`s <= reach` above).
    return best;
  }
}

/**
 * One wall's sky (`facadeSkyD`, `facadeSkyH` in ./facadeMaterial): for each of `SKY_RAY_DEG`, the distance (m) to the
 * first building a level ray from the wall's middle meets, and that building's top over the wall's foot (m); a
 * distance of 0 is open to `SKY_REACH_M`. `a → b` has the outside on its right, in the index's frame.
 */
export function wallSky(index: OccluderIndex, a: readonly [number, number], b: readonly [number, number], footZ: number): { d: [number, number, number, number]; h: [number, number, number, number] } {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  const tx = dx / l, ty = dy / l, nx = ty, ny = -tx;
  // From just outside the wall's middle, so the wall itself is behind the ray.
  const ox = (a[0] + b[0]) / 2 + nx * 0.25, oy = (a[1] + b[1]) / 2 + ny * 0.25;
  const d: [number, number, number, number] = [0, 0, 0, 0], h: [number, number, number, number] = [0, 0, 0, 0];
  SKY_RAY_DEG.forEach((deg, k) => {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    const hit = index.cast(ox, oy, nx * c + tx * s, ny * c + ty * s, SKY_REACH_M);
    if (hit) (d[k] = Math.max(0.5, hit.d + 0.25)), (h[k] = hit.top - footZ);
  });
  return { d, h };
}

/** A wall a tile keeps the sky of: its run (index frame, outside on the right), its foot, and where its sky is written. */
export interface KeptWall {
  a: readonly [number, number];
  b: readonly [number, number];
  footZ: number;
}
export type Sky = ReturnType<typeof wallSky>;

/** Walls recomputed per frame at most, and the milliseconds a frame spends on them: bounded work keeps the frame's budget (17 ms p95). */
export const SKY_WALLS_PER_FRAME = 250;
export const SKY_MS_PER_FRAME = 1.5;

/**
 * Keeps every loaded wall's sky true as tiles come and go. A tile that loads (or is let go) may change the sky of the
 * walls of the tiles round it within `SKY_REACH_M`: those walls are queued (once each) and recomputed a fixed budget per
 * frame (`step`). A wall's sky is then a function of the tiles loaded, not of the order they arrived in.
 */
export class SkyKeeper {
  private readonly tiles = new Map<string, { walls: readonly KeptWall[]; apply: (wall: number, sky: Sky) => void; box: [number, number, number, number] }>();
  /**
   * The walls waiting, by tile. One map of every wall made a tile's add or removal read the whole queue (`drop`), and
   * over a city the queue holds thousands: on a phone's CPU it was 21 % of the main thread while the camera moved
   * (2026-11-13, docs/research/matrix-performance.md).
   */
  private readonly queue = new Map<string, Set<number>>();
  private queued = 0;

  constructor(private readonly index: OccluderIndex) {}

  /** Number of walls waiting for a recompute. */
  get pending(): number {
    return this.queued;
  }

  /** A tile's walls were added to the index: keep them, and queue the walls of the other tiles within reach of them. */
  add(tile: string, walls: readonly KeptWall[], apply: (wall: number, sky: Sky) => void): void {
    this.tiles.delete(tile);
    this.drop(tile);
    const box = SkyKeeper.boxOf(walls);
    this.tiles.set(tile, { walls, apply, box });
    this.touch(tile, box);
  }

  /** A tile was let go (and taken from the index): queue what was within reach of it, and forget its walls. */
  remove(tile: string): void {
    const t = this.tiles.get(tile);
    if (!t) return;
    this.tiles.delete(tile);
    this.drop(tile);
    this.touch(tile, t.box);
  }

  private drop(tile: string): void {
    const walls = this.queue.get(tile);
    if (!walls) return;
    this.queued -= walls.size;
    this.queue.delete(tile);
  }

  private static boxOf(walls: readonly KeptWall[]): [number, number, number, number] {
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const w of walls) {
      (box[0] = Math.min(box[0], w.a[0], w.b[0])), (box[1] = Math.min(box[1], w.a[1], w.b[1]));
      (box[2] = Math.max(box[2], w.a[0], w.b[0])), (box[3] = Math.max(box[3], w.a[1], w.b[1]));
    }
    return box;
  }

  private touch(except: string, box: [number, number, number, number]): void {
    const r = SKY_REACH_M;
    for (const [tile, t] of this.tiles) {
      if (tile === except || t.box[2] < box[0] - r || t.box[0] > box[2] + r || t.box[3] < box[1] - r || t.box[1] > box[3] + r) continue;
      t.walls.forEach((w, i) => {
        // A wall's rays start at its middle and reach `SKY_REACH_M`: the wall is touched when the middle is that near the box.
        const mx = (w.a[0] + w.b[0]) / 2, my = (w.a[1] + w.b[1]) / 2;
        const dx = Math.max(box[0] - mx, 0, mx - box[2]), dy = Math.max(box[1] - my, 0, my - box[3]);
        if (Math.hypot(dx, dy) > r) return;
        let queued = this.queue.get(tile);
        if (!queued) this.queue.set(tile, (queued = new Set()));
        if (!queued.has(i)) (queued.add(i), this.queued++);
      });
    }
  }

  /** Recomputes queued walls, at most `maxWalls` and `maxMs` (the clock `now`) in this call. Returns how many were done. */
  step(maxWalls = SKY_WALLS_PER_FRAME, maxMs = SKY_MS_PER_FRAME, now: () => number = () => performance.now()): number {
    const from = now();
    let n = 0;
    while (n < maxWalls && this.queued) {
      const [tile, walls] = this.queue.entries().next().value!;
      const i: number = walls.values().next().value!;
      walls.delete(i);
      this.queued--;
      if (!walls.size) this.queue.delete(tile);
      const t = this.tiles.get(tile);
      const w = t?.walls[i];
      if (!t || !w) continue;
      t.apply(i, wallSky(this.index, w.a, w.b, w.footZ));
      n++;
      if ((n & 7) === 0 && now() - from > maxMs) break;
    }
    return n;
  }
}

/**
 * The share of the open field's sky-and-ground light a point of a wall gets (what ./facadeMaterial computes per pixel,
 * here for its tests and the docs): per ray, a 2-D street's view factors (a vertical surface sees an elevation band
 * [α, β] by (sin β − sin α) / 2), the sky over the neighbour's top at 1 and the rest at `CITY_K`; an open ray is the
 * open field's, 1; the rays weighted by the cosine of their angle off the wall's normal.
 */
export function skyShare(d: readonly number[], h: readonly number[], y: number): number {
  let sum = 0, w = 0;
  SKY_RAY_DEG.forEach((deg, k) => {
    const wk = Math.cos((deg * Math.PI) / 180);
    let v = 1;
    if (d[k]! > 0) {
      const t = Math.max(h[k]! - y, 0) / d[k]!;
      const sky = (1 - t / Math.sqrt(1 + t * t)) / 2;
      v = sky + CITY_K * (1 - sky);
    }
    sum += wk * v;
    w += wk;
  });
  return sum / w;
}

/** The sun's shadow box in the light's frame (scene units): its centre across the light, its size, and its depth range. */
export interface ShadowBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
  zMin: number;
  zMax: number;
}

/**
 * Where the cascades split the reach (m from the eye): the practical split, a blend of the logarithmic split (equal
 * texels per pixel along the view) and the linear one (equal depth each), `lambda` toward the logarithmic. 0.5: with
 * four maps of 2,048 px over 20 m to 10 km (1.3, 2.7 and 4.8 km) each cascade's texel is about 2 pixels of a 1,920 px,
 * 60° view at its near end; 0.8 (the usual figure) gives 0.6, 1.4 and 3.2 km, and the last map spans 3.2 to 10 km at
 * 3 pixels a texel where the city is (computed, docs/worlds-and-runs.md § the city's light).
 */
export const SHADOW_SPLIT_LAMBDA = 0.5;
/** Where the first cascade's split is counted from (m): the log split's origin. The first cascade itself holds the eye. */
export const SHADOW_NEAR_M = 20;

/** The `count + 1` distances (m) that bound `count` cascades from `near` to `far`. */
export function cascadeSplits(near: number, far: number, count: number, lambda = SHADOW_SPLIT_LAMBDA): number[] {
  const out = [near];
  for (let i = 1; i < count; i++) {
    const f = i / count;
    out.push(lambda * near * (far / near) ** f + (1 - lambda) * (near + (far - near) * f));
  }
  out.push(far);
  return out;
}

/**
 * What the sun's shadow map must hold for this view: the ground and the towers on it (to `SHADOW_TOP_M`) that the camera
 * sees from `fromM` to `toM` along its rays, in the light's frame (`lightRotation`: three's lookAt from the sun toward the
 * scene, so x and y across the beam and z toward the sun), and the casters toward the sun beyond them. Scene units are
 * mm. A slice that starts at the eye holds the eye; a slice no ray reaches before it meets the ground is null.
 */
export function shadowNeed(camera: THREE.PerspectiveCamera, lightRotation: THREE.Matrix4, groundZ: number, fromM = 0, toM = SHADOW_REACH_M): ShadowBox | null {
  const inv = lightRotation.clone().transpose();
  const eye = camera.position;
  const from = fromM * 1000, reach = toM * 1000, top = SHADOW_TOP_M * 1000;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const p = new THREE.Vector3(), dir = new THREE.Vector3();
  const take = (q: THREE.Vector3) => {
    p.copy(q).applyMatrix4(inv);
    (x0 = Math.min(x0, p.x)), (x1 = Math.max(x1, p.x)), (y0 = Math.min(y0, p.y)), (y1 = Math.max(y1, p.y)), (z0 = Math.min(z0, p.z)), (z1 = Math.max(z1, p.z));
  };
  const q = new THREE.Vector3();
  let any = false;
  for (let i = 0; i <= 4; i++)
    for (let j = 0; j <= 4; j++) {
      dir.set(-1 + i / 2, -1 + j / 2, 1).unproject(camera).sub(eye).normalize();
      // Where the ray meets the ground, or its reach; the point there and the same point raised to the towers' tops.
      const tGround = dir.z < -1e-6 ? (groundZ - eye.z) / dir.z : Infinity;
      const t1 = Math.min(tGround, reach);
      if (t1 < from) continue;
      any = true;
      for (const t of from > 0 ? [from, t1] : [t1]) {
        q.copy(eye).addScaledVector(dir, t);
        take(q);
        q.z = Math.max(q.z, groundZ) + top;
        take(q);
        // The ground under a ray that is in the air there (above the horizon, beyond the reach, or before the slice).
        q.z = groundZ;
        take(q);
      }
    }
  if (from <= 0) take(eye);
  else if (!any) return null;
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, zMin: z0, zMax: z1 + SHADOW_CASTERS_M * 1000 };
}

/** A box's side takes one of this many sizes an octave: a refit at the same size keeps the same texel grid. */
export const SHADOW_SIDES_PER_OCTAVE = 4;

/** The side a box of `need` across takes (scene units): `need` grown 20 %, up to the next size of the ladder. */
export function shadowSide(need: number): number {
  return 2 ** (Math.ceil(Math.log2(need * 1.2) * SHADOW_SIDES_PER_OCTAVE) / SHADOW_SIDES_PER_OCTAVE);
}

/**
 * The box a cascade's map keeps: the need grown by a margin, its side one of a fixed ladder (`shadowSide`) and its centre
 * on a whole texel of that side, so a camera that moves within it draws nothing again, and a box taken again at the
 * same side lays its texels on the same grid: a still tower's shadow edge falls in the same texels, and does not shimmer
 * as a ride moves. A new box is taken when the need leaves the held one, or fills under a third of it (to win back its
 * texels when the view closes in). Null: keep the held box.
 */
export function fitSunShadow(held: ShadowBox | null, need: ShadowBox | null, mapSize: number): ShadowBox | null {
  if (!need) return null;
  const inside = held && need.cx - need.w / 2 >= held.cx - held.w / 2 && need.cx + need.w / 2 <= held.cx + held.w / 2 && need.cy - need.h / 2 >= held.cy - held.h / 2 && need.cy + need.h / 2 <= held.cy + held.h / 2 && need.zMin >= held.zMin && need.zMax <= held.zMax;
  if (inside && need.w * need.h >= (held.w * held.h) / 3) return null;
  const side = shadowSide(Math.max(need.w, need.h));
  const texel = side / mapSize;
  const snap = (v: number) => Math.round(v / texel) * texel;
  const depth = (need.zMax - need.zMin) * 0.1;
  return { cx: snap(need.cx), cy: snap(need.cy), w: side, h: side, zMin: need.zMin - depth, zMax: need.zMax + depth };
}

/**
 * The directional lights' loop, cascaded: where more than one directional light casts a shadow they are the sun's
 * cascades, finest first (three orders the shadow-casting lights first, in the scene's order), and a fragment is lit by
 * the first whose map holds it (two texels in from its edge), or by the last. No uniform and no define: every material
 * the sun lights takes it, a design's bodies on the ground too, and one shadow-casting light (the studio's key light)
 * compiles as three's own loop. Null when three's chunk is not the one this was written against (0.184).
 */
const DIR_LOOP_SHADOW = "directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;";
const DIR_LOOP_DECLARE = "#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0\n\tDirectionalLightShadow directionalLightShadow;\n\t#endif";
const DIR_LOOP_BODY = `#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
		directionalLightShadow = directionalLightShadows[ i ];
		${DIR_LOOP_SHADOW}
		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );`;
/** A chunk's text as a pattern that takes any run of white space (three's build drops the blank lines of its source). */
const loose = (text: string) => new RegExp(text.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"));
export function cascadedLightsChunk(chunk: string): string | null {
  const at = chunk.indexOf("#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )");
  const declareAt = loose(DIR_LOOP_DECLARE), bodyAt = loose(DIR_LOOP_BODY);
  if (at < 0 || !declareAt.test(chunk.slice(at)) || !bodyAt.test(chunk.slice(at))) return null;
  const declare = `${DIR_LOOP_DECLARE}
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
	bool sunCascaded = false;
	vec3 sunCoord;
	float sunEdge;
	#endif`;
  // The clouds' share of the beam (`cloudSunShare`, set by a material that reads their columns: `sunHaze`).
  const clouds = "#ifdef CLOUD_SHADOW\n\t\tdirectLight.color *= cloudSunShare;\n\t\t#endif";
  const body = `${clouds}
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS ) && NUM_DIR_LIGHT_SHADOWS > 1
		directionalLightShadow = directionalLightShadows[ i ];
		sunCoord = vDirectionalShadowCoord[ i ].xyz / vDirectionalShadowCoord[ i ].w;
		sunEdge = 2.0 / directionalLightShadow.shadowMapSize.x;
		if ( ! sunCascaded && ( UNROLLED_LOOP_INDEX == NUM_DIR_LIGHT_SHADOWS - 1 || ( all( greaterThan( sunCoord, vec3( sunEdge, sunEdge, 0.0 ) ) ) && all( lessThan( sunCoord, vec3( 1.0 - sunEdge, 1.0 - sunEdge, 1.0 ) ) ) ) ) ) {
			sunCascaded = true;
			${DIR_LOOP_SHADOW}
			RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
		}
		#else
		${DIR_LOOP_BODY}
		#endif`;
  return chunk.slice(0, at) + chunk.slice(at).replace(declareAt, () => declare).replace(bodyAt, () => body);
}

/**
 * THE GROUND AT A WALL'S FOOT: the share of the ground's sky a building's walls hide, analytic, per wall. A level ground
 * point sees a vertical wall a → b of height h (over the point) by Lambert's polygon view factor, F = (1/2π) Σ γ·(n·ĝ)
 * over the wall's edges (γ the angle an edge subtends at the point, ĝ the normal of the plane through the point and
 * the edge): the vertical edges' planes are vertical and add nothing, so F = (γ_foot − γ_top·cos φ_top) / 2π. A long
 * wall gives (1 − cos α)/2, α its top's elevation: half the sky at its foot. Only from the wall's outside.
 */
export function wallViewFactor(px: number, py: number, a: readonly [number, number], b: readonly [number, number], h: number): number {
  const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
  if (l < 1e-6 || h <= 0) return 0;
  // Outward (the right of a → b), and at least a quarter metre out: a point on the wall's line sees it edge on.
  const nx = ey / l, ny = -ex / l;
  const out = (px - a[0]) * nx + (py - a[1]) * ny;
  if (out <= 0) return 0;
  const lift = Math.max(0, 0.25 - out);
  const ax = a[0] - px + nx * -lift, ay = a[1] - py + ny * -lift, bx = b[0] - px + nx * -lift, by = b[1] - py + ny * -lift;
  const angle = (u: readonly number[], v: readonly number[]) => {
    const c = (u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!) / (Math.hypot(u[0]!, u[1]!, u[2]!) * Math.hypot(v[0]!, v[1]!, v[2]!));
    return Math.acos(Math.min(1, Math.max(-1, c)));
  };
  const gFoot = angle([ax, ay, 0], [bx, by, 0]);
  const gTop = angle([ax, ay, h], [bx, by, h]);
  // The top edge's plane through the point: its normal's vertical part, (a × b)_z over |a × b|, with a and b raised by h.
  const cx = ay * h - h * by, cy = h * bx - ax * h, cz = ax * by - ay * bx;
  const cosTop = Math.abs(cz) / (Math.hypot(cx, cy, cz) || 1);
  return Math.max(0, (gFoot - gTop * cosTop) / (2 * Math.PI));
}

/** How far a wall's term is drawn (m): 2.5 times its height (F under 0.04 there), at most `FOOT_REACH_M`. */
export const FOOT_REACH_M = 120;
export function footReach(h: number): number {
  return Math.min(2.5 * h, FOOT_REACH_M);
}

/** The wall's term at a ground point, faded to 0 over the last 40 % of its reach (from the wall's run), so no edge shows. */
export function footTerm(px: number, py: number, a: readonly [number, number], b: readonly [number, number], h: number): number {
  const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1;
  const s = Math.min(1, Math.max(0, ((px - a[0]) * ex + (py - a[1]) * ey) / l2));
  const d = Math.hypot(px - a[0] - s * ex, py - a[1] - s * ey), r = footReach(h);
  if (d >= r) return 0;
  const x =Math.min(1, Math.max(0, (r - d) / (0.4 * r)));
  return wallViewFactor(px, py, a, b, h) * x * x * (3 - 2 * x);
}

/** The ground field's texel (m): a street 12 m wide is six texels across. */
export const FOOT_TEXEL_M = 2;

/** The most of the sky the walls round a point take (their terms add, and a canyon's two walls are both seen). */
export const FOOT_MAX = 0.8;

/** The ground's sky light at a point over the open field's: what the walls hide is lit at `k` (`CITY_K`) of the sky. */
export function footShare(terms: number, k = CITY_K): number {
  return 1 - Math.min(terms, FOOT_MAX) * (1 - k);
}

/**
 * The walls' terms drawn into the ground's field (./photorealGround): one quad a wall, its run lengthened by its reach
 * each way and out by its reach, each fragment the wall's `footTerm` (the same as above), added. In ENU metres.
 */
export const FOOT_VERTEX = `
attribute vec4 footWall;
attribute float footH;
varying vec2 vFootP;
varying vec4 vFootWall;
varying float vFootH;
void main() {
  vFootP = position.xy;
  vFootWall = footWall;
  vFootH = footH;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
export const FOOT_FRAGMENT = `
varying vec2 vFootP;
varying vec4 vFootWall;
varying float vFootH;
float footAngle(vec3 u, vec3 v) { return acos(clamp(dot(normalize(u), normalize(v)), -1.0, 1.0)); }
void main() {
  vec2 a = vFootWall.xy, b = vFootWall.zw, e = b - a;
  float l = length(e);
  vec2 n = vec2(e.y, -e.x) / max(l, 1e-6);
  float outward = dot(vFootP - a, n);
  if (outward <= 0.0 || l < 1e-6) discard;
  vec2 pa = a - vFootP - n * max(0.0, 0.25 - outward), pb = b - vFootP - n * max(0.0, 0.25 - outward);
  float h = vFootH;
  float gFoot = footAngle(vec3(pa, 0.0), vec3(pb, 0.0));
  float gTop = footAngle(vec3(pa, h), vec3(pb, h));
  vec3 c = cross(vec3(pa, h), vec3(pb, h));
  float f = max(0.0, (gFoot - gTop * abs(c.z) / max(length(c), 1e-9)) / (2.0 * PI));
  float s = clamp(dot(vFootP - a, e) / max(l * l, 1e-6), 0.0, 1.0);
  float r = min(2.5 * h, ${FOOT_REACH_M.toFixed(1)});
  float x = clamp((r - length(vFootP - a - s * e)) / (0.4 * r), 0.0, 1.0);
  gl_FragColor = vec4(f * x * x * (3.0 - 2.0 * x), 0.0, 0.0, 1.0);
}`;

/** One wall's quad of the field: 4 vertices (x, y, 0), its run on each (a, b) and its height; 2 triangles. */
export function footQuad(a: readonly [number, number], b: readonly [number, number], h: number): { position: number[]; wall: number[]; height: number[] } | null {
  const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
  if (l < 1e-3 || h <= 0) return null;
  const tx = ex / l, ty = ey / l, nx = ty, ny = -tx, r = footReach(h);
  const c = [
    [a[0] - tx * r, a[1] - ty * r],
    [b[0] + tx * r, b[1] + ty * r],
    [b[0] + tx * r + nx * r, b[1] + ty * r + ny * r],
    [a[0] - tx * r + nx * r, a[1] - ty * r + ny * r],
  ];
  const position: number[] = [], wall: number[] = [], height: number[] = [];
  for (const k of [0, 1, 2, 0, 2, 3]) position.push(c[k]![0]!, c[k]![1]!, 0), wall.push(a[0], a[1], b[0], b[1]), height.push(h);
  return { position, wall, height };
}

/**
 * Where the field's terms reach the ground's shader (a MeshStandardMaterial): its sky light, the indirect diffuse,
 * times `footShare`; the sun's direct light stays (a wall between the sun and the point is the shadow's). The field is
 * faded out over the last tenth of its box, so a box that moves leaves no edge.
 */
export interface FootUniforms {
  footMap: { value: THREE.Texture | null };
  footBox: { value: THREE.Vector4 };
  footOn: { value: number };
  facadeCityK: { value: number };
}

export function footOccluded<M extends THREE.Material>(m: M, u: FootUniforms): M {
  if (m.userData.footOccluded) return m;
  m.userData.footOccluded = true;
  const before = m.onBeforeCompile.bind(m);
  const cacheKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${cacheKey()}|foot`;
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vFootXY;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvFootXY = (modelMatrix * vec4(transformed, 1.0)).xy * 0.001;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D footMap;\nuniform vec4 footBox;\nuniform float footOn;\nuniform float facadeCityK;\nvarying vec2 vFootXY;")
      .replace(
        "#include <aomap_fragment>",
        `#include <aomap_fragment>
if (footOn > 0.5) {
  vec2 footUv = (vFootXY - footBox.xy) / (footBox.zw - footBox.xy);
  vec2 footEdge = min(footUv, 1.0 - footUv);
  float footFade = clamp(min(footEdge.x, footEdge.y) * 10.0, 0.0, 1.0);
  float footF = min(texture2D(footMap, clamp(footUv, 0.0, 1.0)).r, ${FOOT_MAX.toFixed(2)}) * footFade;
  reflectedLight.indirectDiffuse *= 1.0 - footF * (1.0 - facadeCityK);
}`,
      );
  };
  return m;
}

/**
 * The haze's in-scatter as a quadratic in the cosine of the angle to the sun, a + b·c + c₂·c², through three fits of
 * the atmosphere model (each `[cos, rgb]`), divided by the fit along the view so that it is a factor on the scene's
 * fog colour (1 along the view). Per channel; three cosines that coincide give the flat factor 1.
 */
export function hazeLobe(fits: ReadonlyArray<readonly [number, readonly number[]]>, alongView: readonly number[]): { a: number[]; b: number[]; c: number[] } {
  const [[c0, l0], [c1, l1], [c2, l2]] = fits as [readonly [number, readonly number[]], readonly [number, readonly number[]], readonly [number, readonly number[]]];
  const out = { a: [1, 1, 1], b: [0, 0, 0], c: [0, 0, 0] };
  if (Math.abs(c0 - c1) < 1e-3 || Math.abs(c1 - c2) < 1e-3 || Math.abs(c0 - c2) < 1e-3) return out;
  for (let k = 0; k < 3; k++) {
    const v = alongView[k]!;
    if (!(v > 0)) continue;
    // Lagrange through (c0, l0), (c1, l1), (c2, l2), expanded to a + b·c + c₂·c².
    const y0 = l0[k]! / v, y1 = l1[k]! / v, y2 = l2[k]! / v;
    const d0 = y0 / ((c0 - c1) * (c0 - c2)), d1 = y1 / ((c1 - c0) * (c1 - c2)), d2 = y2 / ((c2 - c0) * (c2 - c1));
    out.c[k] = d0 + d1 + d2;
    out.b[k] = -(d0 * (c1 + c2) + d1 * (c0 + c2) + d2 * (c0 + c1));
    out.a[k] = d0 * c1 * c2 + d1 * c0 * c2 + d2 * c0 * c1;
  }
  return out;
}

/** The uniforms every hazed material shares: the lobe's terms and the sun's direction in the camera's frame. */
export interface HazeUniforms {
  hazeA: { value: THREE.Vector3 };
  hazeB: { value: THREE.Vector3 };
  hazeC: { value: THREE.Vector3 };
  hazeSunView: { value: THREE.Vector3 };
}

export function hazeUniforms(): HazeUniforms {
  return { hazeA: { value: new THREE.Vector3(1, 1, 1) }, hazeB: { value: new THREE.Vector3() }, hazeC: { value: new THREE.Vector3() }, hazeSunView: { value: new THREE.Vector3(0, 0, -1) } };
}

/**
 * The fog's colour where `HAZE_SUN` is defined: the fitted colour times the lobe at this pixel's angle to the sun. The
 * fog's chunk (./photorealGround `BEER_LAMBERT`) mixes `hazeColour`; a material without the define keeps the flat colour.
 */
export const HAZE_COLOUR = `vec3 hazeColour = fogColor;
#ifdef HAZE_SUN
float hazeCos = dot(normalize(-vViewPosition), hazeSunView);
hazeColour *= clamp(hazeA + hazeB * hazeCos + hazeC * hazeCos * hazeCos, vec3(0.25), vec3(4.0));
#endif`;

/** The clouds' columns as a lit material reads them (./cloudPass `CloudShadowUniforms`). */
export interface CloudShadow {
  cloudColumns: { value: THREE.Texture };
  cloudShadowA: { value: THREE.Vector4 };
  cloudShadowSun: { value: THREE.Vector3 };
  cloudShadowB: { value: THREE.Vector3 };
}

/**
 * A lit material (it has `vViewPosition`) whose haze takes the sun's lobe, and whose beam is cut under a cloud: the
 * fragment's place (m, the scene's ENU) is carried along the light's line to each cloud layer's middle height, and the
 * layer's column of optical depth there (./cloudPass) cuts the directional light in the lights' loop
 * (`cascadedLightsChunk`). Chained after what it already does.
 */
export function sunHaze<M extends THREE.Material>(m: M, u: HazeUniforms, clouds?: CloudShadow, periodM = WEATHER_PERIOD_M): M {
  if (m.userData.sunHaze) return m;
  m.userData.sunHaze = true;
  const before = m.onBeforeCompile.bind(m);
  const cacheKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${cacheKey()}|haze-sun${clouds ? "|clouds" : ""}`;
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    Object.assign(shader.uniforms, u, clouds ?? {});
    let head = "#define HAZE_SUN\nuniform vec3 hazeA;\nuniform vec3 hazeB;\nuniform vec3 hazeC;\nuniform vec3 hazeSunView;\n";
    if (clouds && shader.vertexShader.includes("#include <project_vertex>") && shader.fragmentShader.includes("#include <lights_fragment_begin>")) {
      shader.vertexShader = `varying vec3 vCloudWorld;\n${shader.vertexShader}`.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\n{ vec4 cloudAt = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\ncloudAt = instanceMatrix * cloudAt;\n#endif\nvCloudWorld = (modelMatrix * cloudAt).xyz * 0.001; }",
      );
      head += `#define CLOUD_SHADOW
uniform sampler2D cloudColumns;
uniform vec4 cloudShadowA;
uniform vec3 cloudShadowSun;
uniform vec3 cloudShadowB;
varying vec3 vCloudWorld;
float cloudSunShare = 1.0;
float cloudShadowAt() {
  if (cloudShadowA.w < 0.5) return 1.0;
  float z = vCloudWorld.z + cloudShadowB.z;
  vec2 k = cloudShadowSun.xy / max(cloudShadowSun.z, 0.06);
  vec2 at = vCloudWorld.xy + cloudShadowB.xy;
  float tau = 0.0;
  if (cloudShadowA.x > z) tau += texture2D(cloudColumns, (at + k * (cloudShadowA.x - z)) / ${periodM.toFixed(1)}).r;
  if (cloudShadowA.y > z) tau += texture2D(cloudColumns, (at + k * (cloudShadowA.y - z)) / ${periodM.toFixed(1)}).g;
  return exp(-tau * cloudShadowA.z);
}
`;
      shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_begin>", "cloudSunShare = cloudShadowAt();\n#include <lights_fragment_begin>");
    }
    shader.fragmentShader = `${head}${shader.fragmentShader}`;
  };
  return m;
}
