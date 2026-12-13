/**
 * A LENS DRAWN ON A GLOBE (docs/matrix/lenses.md § drawing): one built lens file (geo-core `LensFile`) as three.js
 * objects in a sphere's frame, for any globe that gives `toVector(latDeg, lonDeg, heightM)`: the Matrix app's globe
 * (`ctx.globe`, docs/matrix/app.md § the context) or another view of the Earth.
 *
 * - **Regions** (a choropleth, or a points lens's rollup when no points are drawn) are painted on an equirectangular
 *   canvas, one pixel column a fixed longitude, and the canvas is the texture of a shell 3 km over the ground. A
 *   region without a value for the period is painted the no-data grey; a region the source does not cover at all is
 *   left clear, so the Earth shows. The selection lights its regions and dims the others (geo-core `emphasisOf`).
 * - **Hex cells** of a points lens are painted on the same canvas (their outlines are the grid's, in latitude and
 *   longitude), coloured by a sequential legend over the cells' values.
 * - **Points** are one `THREE.Points` with a round mark each, its size in pixels by its value (screen-sized, so a
 *   power plant reads the same from space and from 500 km), its colour its category's or its class's.
 * - **Flows** are great-circle arcs raised by their length, wide lines coloured by class, lighter at the origin.
 *
 * Every colour is the lens's legend's (the data-viz reference palette, its dark steps when `dark`). Nothing is drawn
 * that the file does not hold.
 */
import type * as THREE_NS from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import {
  NO_DATA, colorOf, emphasisOf, hexOutline, legendOf, pointsAt, valuesAt, EMPTY_SELECTION,
  type HexCell, type LensDefinition, type LensFile, type LensPoint, type LensSelection, type Legend,
} from "@commandagi/geo-core/lens";
import type { Region } from "@commandagi/geo-core/lens-regions";

type Three = typeof THREE_NS;

/** The globe a lens is drawn on: its three.js module, the group in the Earth's frame, and its projection. */
export interface LensGlobe {
  readonly three: Three;
  readonly group: THREE_NS.Group;
  readonly toVector: (latDeg: number, lonDeg: number, heightM?: number) => THREE_NS.Vector3;
}

export interface LensLayerOptions {
  readonly def: LensDefinition;
  readonly file: LensFile;
  /** The region set's polygons (for a choropleth, a rollup, a flow's ends). */
  readonly regions: readonly Region[];
  readonly dark?: boolean;
  /** `points` or `hex` for a points lens; a choropleth ignores it. */
  readonly mode?: "points" | "hex";
  readonly period?: string | null;
  /** The canvas's width in pixels (its height is half): 4096 on a desktop, 2048 on a phone. */
  readonly textureWidth?: number;
}

export interface LensLayer {
  setPeriod(period: string | null): void;
  setMode(mode: "points" | "hex"): void;
  setSelection(sel: LensSelection): void;
  setDark(dark: boolean): void;
  /** The drawing buffer's size in pixels: the flows' wide lines are measured in it. */
  setResolution(width: number, height: number): void;
  /** The legend drawn now (a hex view has its own over the cells). */
  legend(): Legend;
  /** The points drawn now (a points lens at its period). */
  points(): readonly LensPoint[];
  dispose(): void;
}

/** Heights over the ground, m: the painted shell, the points, a flow's foot. */
const SHELL_M = 3_000, POINT_M = 12_000;

/** A point's mark in pixels: an earthquake by its energy's cube root (a step of one magnitude is ×2.2), else by √value. */
export function pointSizePx(def: Pick<LensDefinition, "unit" | "rollup">, v: number, vmax: number): number {
  if (def.unit === "magnitude") return Math.max(3, Math.min(26, 3 * 10 ** ((v - 2.5) / 3)));
  if (def.rollup?.op === "count" || !(vmax > 0)) return 5;
  return Math.max(3, Math.min(24, 3 + 21 * Math.sqrt(Math.max(0, v) / vmax)));
}

/** n+1 points of the great circle from a to b ([lat, lon]), raised by `lift(t)` metres. */
export function arcPoints(a: readonly [number, number], b: readonly [number, number], n: number, peakM: number): [number, number, number][] {
  const r = Math.PI / 180;
  const v = (lat: number, lon: number) => [Math.cos(lat * r) * Math.cos(lon * r), Math.cos(lat * r) * Math.sin(lon * r), Math.sin(lat * r)] as const;
  const p = v(a[0], a[1]), q = v(b[0], b[1]);
  const dot = Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
  const omega = Math.acos(dot);
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s0 = omega < 1e-9 ? 1 - t : Math.sin((1 - t) * omega) / Math.sin(omega), s1 = omega < 1e-9 ? t : Math.sin(t * omega) / Math.sin(omega);
    const x = s0 * p[0] + s1 * q[0], y = s0 * p[1] + s1 * q[1], z = s0 * p[2] + s1 * q[2];
    out.push([Math.atan2(z, Math.hypot(x, y)) / r, Math.atan2(y, x) / r, peakM * Math.sin(Math.PI * t)]);
  }
  return out;
}

/** The legend of a hex view: sequential, on logs, over the cells' values. */
export function hexLegendOf(def: LensDefinition, cells: readonly HexCell[]): Legend {
  return legendOf({ scale: { kind: "sequential", log: true }, unit: def.unit, ...(def.rollup ? { rollup: def.rollup } : {}) }, cells.map((c) => c.v));
}

const POINT_VERT = /* glsl */ `
attribute float size; attribute vec3 tint; attribute float lit;
varying vec3 vTint; varying float vLit;
uniform float scale;
void main() {
  vTint = tint; vLit = lit;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * scale;
  gl_Position = projectionMatrix * mv;
}`;
const POINT_FRAG = /* glsl */ `
varying vec3 vTint; varying float vLit;
uniform vec3 ring;
void main() {
  vec2 c = gl_PointCoord - 0.5; float d = length(c);
  if (d > 0.5) discard;
  // A 2 px surface ring keeps overlapping marks apart (the data-viz spacer); a lit mark's ring is wider.
  float edge = smoothstep(0.5, 0.42, d);
  float rim = vLit > 0.5 ? 0.30 : 0.40;
  vec3 col = d > rim ? ring : vTint;
  gl_FragColor = vec4(col, edge * (vLit < -0.5 ? 0.35 : 1.0));
}`;

export function createLensLayer(globe: LensGlobe, opts: LensLayerOptions): LensLayer {
  const T = globe.three;
  const { def, file } = opts;
  let dark = !!opts.dark, mode = opts.mode ?? "points", period = opts.period === undefined ? file.defaultPeriod : opts.period, sel: LensSelection = EMPTY_SELECTION;
  const byId = new Map(opts.regions.map((r) => [r.id, r]));
  const root = new T.Group();
  root.name = `lens:${def.id}`;
  globe.group.add(root);

  // ── the painted shell ──
  const W = opts.textureWidth ?? 4096, H = W / 2;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g2 = canvas.getContext("2d")!;
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const shellGeo = (() => {
    const cols = 256, rows = 128, pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        const lat = 90 - (180 * j) / rows, lon = -180 + (360 * i) / cols;
        const p = globe.toVector(lat, lon, SHELL_M);
        pos.push(p.x, p.y, p.z);
        uv.push(i / cols, 1 - j / rows);
      }
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i, b = a + cols + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  })();
  const shellMat = new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false });
  const shell = new T.Mesh(shellGeo, shellMat);
  shell.renderOrder = 2;
  root.add(shell);

  const xOf = (lon: number) => ((lon + 180) / 360) * W, yOf = (lat: number) => ((90 - lat) / 180) * H;
  /** Trace a ring, and its copies a turn east and west when it runs past ±180 (an unwrapped antimeridian ring). */
  function traceRing(ring: readonly (readonly [number, number])[], shift: number) {
    ring.forEach(([lon, lat], k) => (k ? g2.lineTo(xOf(lon + shift), yOf(lat)) : g2.moveTo(xOf(lon + shift), yOf(lat))));
    g2.closePath();
  }
  function pathOf(region: Region) {
    g2.beginPath();
    for (const poly of region.polygons) for (const ring of poly) for (const s of shifts(region)) traceRing(ring, s);
  }
  function shifts(region: Region): number[] {
    const out = [0];
    if (region.bbox[2] > 180) out.push(-360);
    if (region.bbox[0] < -180) out.push(360);
    return out;
  }
  function paintRegions(values: Map<string, number>, legend: Legend) {
    // Regions the lens's set holds but has no value for are grey; a lens of US states leaves the world clear.
    const covered = def.regions === "us-states" ? (id: string) => id.startsWith("iso3166-2:US-") : (id: string) => id.startsWith("iso3:");
    for (const region of opts.regions) {
      if (!covered(region.id)) continue;
      const v = values.get(region.id);
      const e = emphasisOf(sel, region.id);
      g2.globalAlpha = v === undefined ? (e === "dim" ? 0.3 : 0.7) : e === "dim" ? 0.3 : e === "lit" ? 1 : 0.85;
      g2.fillStyle = v === undefined ? (dark ? NO_DATA.dark : NO_DATA.light) : colorOf(legend, v, dark);
      pathOf(region);
      g2.fill("evenodd");
    }
    // Borders, one hairline each; the selected regions' outlines on top.
    g2.globalAlpha = 1;
    g2.lineJoin = "round";
    g2.strokeStyle = dark ? "rgba(255,255,255,0.28)" : "rgba(11,11,11,0.35)";
    g2.lineWidth = Math.max(1, W / 4096);
    for (const region of opts.regions) if (covered(region.id)) (pathOf(region), g2.stroke());
    g2.strokeStyle = dark ? "#efefef" : "#191919";
    g2.lineWidth = Math.max(2, (3 * W) / 4096);
    for (const id of new Set([...sel.selected, ...(sel.hovered ? [sel.hovered] : [])])) {
      const r = byId.get(id);
      if (r) (pathOf(r), g2.stroke());
    }
  }
  function paintHex(cells: readonly HexCell[], legend: Legend) {
    for (const c of cells) {
      const ring = hexOutline(c.id).map(([lat, lon]) => [lon, lat] as const);
      const west = Math.min(...ring.map((p) => p[0])), east = Math.max(...ring.map((p) => p[0]));
      g2.globalAlpha = 0.85;
      g2.fillStyle = colorOf(legend, c.v, dark);
      for (const s of [0, ...(east > 180 ? [-360] : []), ...(west < -180 ? [360] : [])]) {
        g2.beginPath();
        traceRing(ring, s);
        g2.fill();
      }
    }
    g2.globalAlpha = 1;
  }

  // ── points ──
  let pointsObj: THREE_NS.Points | null = null;
  const pointMat = new T.ShaderMaterial({
    vertexShader: POINT_VERT,
    fragmentShader: POINT_FRAG,
    uniforms: { scale: { value: typeof devicePixelRatio === "number" ? devicePixelRatio : 1 }, ring: { value: new T.Color(dark ? "#191919" : "#ffffff") } },
    transparent: true,
    depthWrite: false,
  });
  // ── flows ──
  let flowsObj: LineSegments2 | null = null;
  const flowMat = new LineMaterial({ linewidth: 2, vertexColors: true, transparent: true, opacity: 0.9, worldUnits: false });
  if (typeof innerWidth === "number") flowMat.resolution.set(innerWidth, innerHeight);

  let drawnPoints: LensPoint[] = [];
  let drawnLegend: Legend = file.legend;

  function clearObjects() {
    if (pointsObj) {
      root.remove(pointsObj);
      pointsObj.geometry.dispose();
      pointsObj = null;
    }
    if (flowsObj) {
      root.remove(flowsObj);
      flowsObj.geometry.dispose();
      flowsObj = null;
    }
  }

  function draw() {
    clearObjects();
    g2.clearRect(0, 0, W, H);
    drawnLegend = file.legend;
    if (def.geometry === "choropleth") {
      paintRegions(valuesAt(file, period), file.legend);
    } else if (def.geometry === "points") {
      // Largest first, so a small mark is drawn over a large one and stays visible.
      const vmaxAll = quantileOf(pointsAt(file, null).map((p) => p.v), 0.98);
      const pts = pointsAt(file, def.time === "day" ? null : period).sort((a, b) => pointSizePx(def, b.v, vmaxAll) - pointSizePx(def, a.v, vmaxAll));
      drawnPoints = pts;
      if (mode === "hex" && file.hex?.["2"]) {
        drawnLegend = hexLegendOf(def, file.hex["2"]);
        paintHex(file.hex["2"], drawnLegend);
      } else {
        const vmax = vmaxAll;
        const pos = new Float32Array(pts.length * 3), tint = new Float32Array(pts.length * 3), size = new Float32Array(pts.length), lit = new Float32Array(pts.length);
        const col = new T.Color();
        pts.forEach((p, i) => {
          const v = globe.toVector(p.lat, p.lon, POINT_M);
          pos.set([v.x, v.y, v.z], i * 3);
          col.set(file.legend.kind === "categorical" ? colorOf(file.legend, p.c ?? 0, dark) : colorOf(file.legend, p.v, dark));
          tint.set([col.r, col.g, col.b], i * 3);
          size[i] = pointSizePx(def, p.v, vmax);
          const e = p.region ? emphasisOf(sel, p.region) : sel.selected.length ? "dim" : "plain";
          lit[i] = e === "lit" ? 1 : e === "dim" ? -1 : 0;
        });
        const geo = new T.BufferGeometry();
        geo.setAttribute("position", new T.BufferAttribute(pos, 3));
        geo.setAttribute("tint", new T.BufferAttribute(tint, 3));
        geo.setAttribute("size", new T.BufferAttribute(size, 1));
        geo.setAttribute("lit", new T.BufferAttribute(lit, 1));
        pointsObj = new T.Points(geo, pointMat);
        pointsObj.renderOrder = 3;
        pointsObj.frustumCulled = false;
        root.add(pointsObj);
      }
    } else if (def.geometry === "flows") {
      const flows = (file.flows ?? []).filter((f) => !period || f.t === period).slice(0, 200);
      const pos: number[] = [], cols: number[] = [];
      const c0 = new T.Color(), c1 = new T.Color();
      for (const f of flows) {
        const a = byId.get(f.from)?.label, b = byId.get(f.to)?.label;
        if (!a || !b) continue;
        const e = sel.selected.length ? (sel.selected.includes(f.from) || sel.selected.includes(f.to) ? "lit" : "dim") : "plain";
        if (e === "dim") continue;
        const km = Math.acos(Math.min(1, Math.max(-1, Math.sin(a[0] * Math.PI / 180) * Math.sin(b[0] * Math.PI / 180) + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.cos((b[1] - a[1]) * Math.PI / 180)))) * 6371;
        const pts = arcPoints(a, b, 32, Math.min(1_200_000, 60_000 + km * 90));
        c1.set(colorOf(file.legend, f.v, dark));
        c0.copy(c1).lerp(new T.Color(dark ? "#efefef" : "#ffffff"), 0.6);
        for (let k = 0; k < pts.length - 1; k++) {
          const p = globe.toVector(pts[k]![0], pts[k]![1], pts[k]![2]), q = globe.toVector(pts[k + 1]![0], pts[k + 1]![1], pts[k + 1]![2]);
          pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
          const t0 = k / (pts.length - 1), t1 = (k + 1) / (pts.length - 1);
          const ca = c0.clone().lerp(c1, t0), cb = c0.clone().lerp(c1, t1);
          cols.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b);
        }
      }
      if (pos.length) {
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pos);
        geo.setColors(cols);
        flowsObj = new LineSegments2(geo, flowMat);
        flowsObj.renderOrder = 3;
        flowsObj.frustumCulled = false;
        root.add(flowsObj);
      }
      // The regions the flows join, by the people they host, are not painted: the arcs are the lens.
    }
    texture.needsUpdate = true;
  }
  draw();

  return {
    setPeriod(p) {
      if (p === period) return;
      period = p;
      draw();
    },
    setMode(m) {
      if (m === mode) return;
      mode = m;
      draw();
    },
    setSelection(s) {
      sel = s;
      draw();
    },
    setDark(d) {
      if (d === dark) return;
      dark = d;
      (pointMat.uniforms.ring!.value as THREE_NS.Color).set(dark ? "#191919" : "#ffffff");
      draw();
    },
    setResolution(w, h) {
      flowMat.resolution.set(w, h);
    },
    legend: () => drawnLegend,
    points: () => drawnPoints,
    dispose() {
      clearObjects();
      globe.group.remove(root);
      shellGeo.dispose();
      shellMat.dispose();
      texture.dispose();
      pointMat.dispose();
      flowMat.dispose();
    },
  };
}

function quantileOf(xs: readonly number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]!;
}
