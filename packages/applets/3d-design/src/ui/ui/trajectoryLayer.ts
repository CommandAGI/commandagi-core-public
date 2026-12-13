/**
 * 3D Digital Twin Robot Trajectory Layer (Three.js).
 *
 * Renders toggleable 3D end-effector trajectory ribbons colored by instantaneous velocity or twin-vs-real
 * error severity on both live and replayed runs, plus optional twin-vs-real spatial deviation connectors.
 */
import * as THREE from "three";

export type TrajectoryColorMode = "velocity" | "error";

export interface TrajectoryPoint {
  t: number;
  pos: [number, number, number];
  speedMps?: number;
  errorMm?: number;
  hex?: string;
  rgb?: [number, number, number];
}

const MAX_LIVE_POINTS = 1200;
const RIBBON_HALF_WIDTH_M = 0.004;

const VEL_STOPS: readonly [number, [number, number, number]][] = [
  [0, [0.06, 0.72, 0.96]],
  [0.35, [0.1, 0.85, 0.56]],
  [0.7, [0.98, 0.73, 0.14]],
  [1, [0.98, 0.24, 0.38]],
];
const ERR_STOPS: readonly [number, [number, number, number]][] = [
  [0, [0.1, 0.84, 0.52]],
  [0.45, [0.98, 0.76, 0.16]],
  [1, [0.96, 0.18, 0.28]],
];

function sampleRgb(u: number, mode: TrajectoryColorMode): [number, number, number] {
  const x = Math.min(1, Math.max(0, u));
  const stops = mode === "error" ? ERR_STOPS : VEL_STOPS;
  for (let i = 1; i < stops.length; i++) {
    const [t0, c0] = stops[i - 1]!, [t1, c1] = stops[i]!;
    if (x <= t1 || i === stops.length - 1) {
      const w = t1 > t0 ? (x - t0) / (t1 - t0) : 0;
      return [c0[0] + (c1[0] - c0[0]) * w, c0[1] + (c1[1] - c0[1]) * w, c0[2] + (c1[2] - c0[2]) * w];
    }
  }
  return stops[0]![1];
}

function colorPoints(points: readonly TrajectoryPoint[], mode: TrajectoryColorMode, maxErrorMm = 12): TrajectoryPoint[] {
  const peakSpeed = Math.max(0.05, ...points.map((p) => (Number.isFinite(p.speedMps) ? p.speedMps! : 0)));
  return points.map((p) => {
    const u = mode === "error" ? (p.errorMm ?? 0) / Math.max(1e-3, maxErrorMm) : (p.speedMps ?? 0) / peakSpeed;
    return { ...p, rgb: sampleRgb(u, mode) };
  });
}

function robotsInFields(fields: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const f of fields) {
    const m = /^robot\.([^.]+)\./.exec(f);
    if (m?.[1]) ids.add(m[1]);
  }
  return [...ids];
}

/** Build an extruded ribbon BufferGeometry along a sequence of 3D points with per-vertex RGB colors. */
function buildRibbonGeometry(points: readonly TrajectoryPoint[], halfWidth = RIBBON_HALF_WIDTH_M): THREE.BufferGeometry | null {
  const valid = points.filter((p) => Array.isArray(p.pos) && p.pos.length === 3);
  if (valid.length < 2) return null;

  const positions = new Float32Array(valid.length * 2 * 3);
  const colors = new Float32Array(valid.length * 2 * 3);
  const indices: number[] = [];

  const tangent = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3(0, 0, 1);
  const altUp = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < valid.length; i++) {
    const p = valid[i]!.pos;
    const prev = valid[Math.max(0, i - 1)]!.pos;
    const next = valid[Math.min(valid.length - 1, i + 1)]!.pos;
    tangent.set(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
    if (tangent.lengthSq() < 1e-10) tangent.set(1, 0, 0);
    else tangent.normalize();
    side.crossVectors(tangent, Math.abs(tangent.z) > 0.92 ? altUp : up).normalize().multiplyScalar(halfWidth);

    const v0 = i * 6;
    positions[v0] = p[0] - side.x;
    positions[v0 + 1] = p[1] - side.y;
    positions[v0 + 2] = p[2] - side.z;
    positions[v0 + 3] = p[0] + side.x;
    positions[v0 + 4] = p[1] + side.y;
    positions[v0 + 5] = p[2] + side.z;

    const rgb = valid[i]!.rgb ?? [0.06, 0.72, 0.96];
    colors[v0] = rgb[0];
    colors[v0 + 1] = rgb[1];
    colors[v0 + 2] = rgb[2];
    colors[v0 + 3] = rgb[0];
    colors[v0 + 4] = rgb[1];
    colors[v0 + 5] = rgb[2];

    if (i > 0) {
      const a = (i - 1) * 2;
      const b = a + 1;
      const c = i * 2;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

export class TrajectoryLayer {
  readonly group = new THREE.Group();
  private colorMode: TrajectoryColorMode = "velocity";
  private enabled = false;
  private ribbons = new Map<string, THREE.Mesh>();
  private liveBuffers = new Map<string, TrajectoryPoint[]>();
  private comparisonLines: THREE.LineSegments | null = null;
  private readonly ribbonMaterial = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  private readonly deviationMaterial = new THREE.LineBasicMaterial({
    color: 0xff3b5c,
    transparent: true,
    opacity: 0.85,
  });

  constructor() {
    this.group.name = "robot-trajectories";
    this.group.visible = false;
  }

  setVisible(visible: boolean): void {
    this.enabled = visible;
    this.group.visible = visible;
  }

  isVisible(): boolean {
    return this.enabled;
  }

  setColorMode(mode: TrajectoryColorMode): void {
    if (this.colorMode === mode) return;
    this.colorMode = mode;
    for (const [id, pts] of this.liveBuffers) {
      this.renderRobotRibbon(id, pts);
    }
  }

  getColorMode(): TrajectoryColorMode {
    return this.colorMode;
  }

  /** Render trajectories for every robot present in a recorded simulation's `fields` & `frames`. */
  setRecordedFrames(
    fields: readonly string[],
    frames: readonly (readonly number[])[],
    errorByFrame?: Map<number, number> | null,
  ): void {
    this.clear();
    const robots = robotsInFields(fields);
    const tCol = fields.indexOf("t");
    for (const id of robots) {
      const tx = fields.indexOf(`robot.${id}.tool.x`);
      const ty = fields.indexOf(`robot.${id}.tool.y`);
      const tz = fields.indexOf(`robot.${id}.tool.z`);
      if (tx < 0 || ty < 0 || tz < 0) continue;
      const raw: TrajectoryPoint[] = [];
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i]!;
        const x = f[tx]!, y = f[ty]!, z = f[tz]!;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const t = tCol >= 0 && Number.isFinite(f[tCol]) ? f[tCol]! : i / 60;
        const prev = raw.at(-1);
        const dt = prev ? Math.max(1e-4, t - prev.t) : 1 / 60;
        const speedMps = prev ? Math.hypot(x - prev.pos[0], y - prev.pos[1], z - prev.pos[2]) / dt : 0;
        const err = errorByFrame?.get(i);
        raw.push({ t, pos: [x, y, z], speedMps, ...(err !== undefined ? { errorMm: err } : {}) });
      }
      if (raw.length < 2) continue;
      const colored = colorPoints(raw, this.colorMode);
      this.liveBuffers.set(id, colored);
      this.renderRobotRibbon(id, colored);
    }
  }

  /** Append one live sample from an active simulation or physical run frame. */
  appendLiveFrame(fields: readonly string[], row: readonly number[], errorMm?: number): void {
    if (!this.enabled) return;
    const robots = robotsInFields(fields);
    const tCol = fields.indexOf("t");
    const t = tCol >= 0 && Number.isFinite(row[tCol]) ? row[tCol]! : performance.now() / 1000;
    for (const id of robots) {
      const tx = fields.indexOf(`robot.${id}.tool.x`);
      const ty = fields.indexOf(`robot.${id}.tool.y`);
      const tz = fields.indexOf(`robot.${id}.tool.z`);
      if (tx < 0 || ty < 0 || tz < 0) continue;
      const x = row[tx]!, y = row[ty]!, z = row[tz]!;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const buf = this.liveBuffers.get(id) ?? [];
      const prev = buf.at(-1);
      if (prev && Math.hypot(x - prev.pos[0], y - prev.pos[1], z - prev.pos[2]) < 1e-4) continue;
      const dt = prev ? Math.max(1e-4, t - prev.t) : 1 / 60;
      const speedMps = prev ? Math.hypot(x - prev.pos[0], y - prev.pos[1], z - prev.pos[2]) / dt : 0;
      buf.push({ t, pos: [x, y, z], speedMps, ...(errorMm !== undefined ? { errorMm } : {}) });
      if (buf.length > MAX_LIVE_POINTS) buf.shift();
      this.liveBuffers.set(id, buf);
      this.renderRobotRibbon(id, buf);
    }
  }

  /** Draw twin-vs-real comparison ribbons plus red deviation connectors where error exceeds `thresholdMm`. */
  setTwinRealComparison(
    twinPoints: readonly TrajectoryPoint[],
    realPoints: readonly TrajectoryPoint[],
    thresholdMm = 5,
  ): void {
    this.clear();
    const twinColored = twinPoints.map((p) => ({ ...p, rgb: [0.06, 0.72, 0.96] as [number, number, number] }));
    const realColored = colorPoints(realPoints, "error", thresholdMm * 2);
    this.liveBuffers.set("twin", twinColored);
    this.liveBuffers.set("real", realColored);
    this.renderRobotRibbon("twin", twinColored);
    this.renderRobotRibbon("real", realColored);

    const verts: number[] = [];
    const n = Math.min(twinPoints.length, realPoints.length);
    for (let i = 0; i < n; i++) {
      const a = twinPoints[i]!.pos, b = realPoints[i]!.pos;
      if (!a || !b) continue;
      const errMm = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 1000;
      if (errMm > thresholdMm) {
        verts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      }
    }
    if (verts.length) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
      this.comparisonLines = new THREE.LineSegments(geom, this.deviationMaterial);
      this.comparisonLines.name = "twin-real-deviation";
      this.group.add(this.comparisonLines);
    }
  }

  private renderRobotRibbon(id: string, rawPoints: readonly TrajectoryPoint[]): void {
    const old = this.ribbons.get(id);
    if (old) {
      this.group.remove(old);
      old.geometry.dispose();
      this.ribbons.delete(id);
    }
    if (rawPoints.length < 2) return;
    const colored = rawPoints[0]!.rgb
      ? rawPoints
      : colorPoints(rawPoints, this.colorMode);
    const geom = buildRibbonGeometry(colored);
    if (!geom) return;
    const mesh = new THREE.Mesh(geom, this.ribbonMaterial);
    mesh.name = `trajectory-ribbon:${id}`;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.ribbons.set(id, mesh);
  }

  /** Number of rendered trajectory ribbons (for telemetry & tests). */
  ribbonCount(): number {
    return this.ribbons.size;
  }

  clear(): void {
    for (const mesh of this.ribbons.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.ribbons.clear();
    this.liveBuffers.clear();
    if (this.comparisonLines) {
      this.group.remove(this.comparisonLines);
      this.comparisonLines.geometry.dispose();
      this.comparisonLines = null;
    }
  }

  dispose(): void {
    this.clear();
    this.ribbonMaterial.dispose();
    this.deviationMaterial.dispose();
  }
}
