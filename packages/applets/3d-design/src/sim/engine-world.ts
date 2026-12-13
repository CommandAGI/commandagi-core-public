// THE 3D APP'S LIVE SIMULATION on the one engine: a compiled `.sim.json` (./compile) stepped by the repository's
// SimEngine (packages/runtime/adapters/sim-engine.js) on the page, and read back in the shape the viewport draws —
// a rigid body as its rotation and its displacement from its rest centre (mm), a deformable body as its vertices in
// their original order, a particle set as a point cloud. The viewport's gizmo drag is the engine's force drag.
import type RapierModule from "@dimforge/rapier3d-compat";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import type { CompiledScene, SceneBodyMeta } from "./compile";
import { rodRestShape } from "@commandagi/world/sim-rod.js";
import type { SimConnector } from "@commandagi/world/sim-touch.js";
import { clothSpeed, motion, restState, startAtRest, type RestState } from "@commandagi/adapters/sim-rest.js";

let rapierReady: Promise<void> | null = null;
let RAPIER: typeof RapierModule | null = null;
/**
 * Load Rapier and its WebAssembly once. It is imported here, not at the top: its module is 2 MB (0.7 MB on the line), the
 * largest part of the 3D app, and a design opened to look at never steps a simulation (docs/next/first-minutes.md).
 */
export function ensureRapier(): Promise<void> {
  rapierReady ??= import("@dimforge/rapier3d-compat").then(async (m) => {
    const r = (m as { default?: typeof RapierModule }).default ?? (m as unknown as typeof RapierModule);
    await (r as unknown as { init(): Promise<void> }).init();
    RAPIER = r;
  }).catch((e) => {
    rapierReady = null;
    throw e;
  });
  return rapierReady;
}
/** Rapier, once {@link ensureRapier} has landed. */
function rapier(): typeof RapierModule {
  if (!RAPIER) throw Error("Rapier is not loaded: await ensureRapier() before a world steps on this thread");
  return RAPIER;
}

/** One frame in the viewport's terms. */
export interface EngineFrame {
  rigid: Record<string, { q: [number, number, number, number]; dp: [number, number, number] }>;
  /** Positions (mm, xyz interleaved) by feature id for deformables, and "fluid" for a fluid's particles. */
  points: Record<string, Float32Array>;
  /** A cloth's contact pressure on what it touches (Pa, per vertex), by feature id. */
  pressure: Record<string, Float32Array>;
  /** Each cloth's pull on each body it touches: the net force (N), the normal force it presses with (N), the area (mm²). */
  cloth: { featureId: string; bodyId: string; force: [number, number, number]; press: number; areaMm2: number }[];
  /** Each rod's strands where they are (mm, xyz interleaved per strand), by its feature id; and per node how near its bend is to yield. */
  rods: Record<string, { strands: Float32Array[]; yieldRatio: Float32Array[] }>;
  /** Each rod end that can go into a socket and its connector state (the engine's `connectors`; world/sim-touch.js). */
  connectors: SimConnector[];
  /** Scene time (s). */
  t: number;
  /** Each cloth's and rod's particles where they are (mm, xyz interleaved), by the set's scene id: what a force drag grabs. */
  sets: Record<string, Float32Array>;
  /** The fastest a cloth's particle moves (m/s). */
  clothSpeed: number;
  /** A cloth moving faster than its sub-steps follow (EngineWorld.clothLimited). */
  limited: boolean;
  /** Each plant's numbers (an `operations` system), by its id, in the order `opsState` names them: what its inspection reads. */
  plant: Record<string, Float64Array>;
  /** Each plant's newest events (at most 64) and how many it has made: its timeline, kept by the page as frames come. */
  plantEvents: Record<string, { total: number; last: { t: number; ev: string; seq: number; [k: string]: unknown }[] }>;
}

/** What a grab and the code it writes back read of a world: where its particles are and each rod's rest shape. */
export interface ParticleView {
  readonly compiled: CompiledScene;
  particleAt(sceneId: string, index: number): [number, number, number] | null;
  rodRest(featureId: string): number[][][] | null;
}

/** A particle a force drag grabs: of a cloth or a rod, by its set's scene id and its index there. */
export interface NearParticle { featureId: string; sceneId: string; index: number; kind: "cloth" | "rod"; distanceMm: number }

/**
 * The particle of a cloth or a rod nearest a point (mm), within `reachMm`: what a force drag grabs. `positions(sceneId)`
 * gives a set's particles (xyz interleaved) in units of `perMm` per millimetre (the engine's metres: 0.001).
 */
export function nearestParticleOf(compiled: CompiledScene, positions: (sceneId: string) => ArrayLike<number> | undefined, perMm: number, atMm: [number, number, number], reachMm: number): NearParticle | null {
  let best: NearParticle | null = null;
  const at = atMm.map((x) => x * perMm);
  const consider = (featureId: string, sceneId: string, kind: "cloth" | "rod", from: number, n: number) => {
    const x = positions(sceneId);
    if (!x) return;
    for (let i = from; i < Math.min(from + n, x.length / 3); i++) {
      const d = Math.hypot(x[3 * i]! - at[0]!, x[3 * i + 1]! - at[1]!, x[3 * i + 2]! - at[2]!) / perMm;
      if (d <= reachMm && (!best || d < best.distanceMm)) best = { featureId, sceneId, index: i, kind, distanceMm: d };
    }
  };
  for (const m of compiled.bodies) if (m.kind === "cloth") consider(m.featureId, m.sceneId, "cloth", 0, Infinity);
  for (const r of compiled.rods) for (const [first, n] of r.strands) consider(r.featureId, r.sceneId, "rod", first, n);
  return best;
}

/** What the last frame's cloths did, for a panel to show (the viewport writes it; the dynamics panel reads it). */
export interface ClothReadout {
  /** The highest contact pressure on any cloth (Pa). */
  maxPa: number;
  cloth: EngineFrame["cloth"];
  /** The fabric is stiffer than the preview's sub-steps resolve: its forces are a preview's, not the fabric's. */
  limited: boolean;
}
let readout: ClothReadout | null = null;
const listeners = new Set<() => void>();
export const clothReadout = {
  get: (): ClothReadout | null => readout,
  set(next: ClothReadout | null): void {
    readout = next;
    for (const l of listeners) l();
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/**
 * The editor's hand in a force drag of a cloth or a rod: a spring of 1 kN/m (a millimetre's pull is a newton), at most
 * 10 N, about what fingers put on a wire bent into a breadboard.
 */
export const HAND = Object.freeze({ stiffness: 1000, maxForce: 10 });

/** A cloth carried from one world to the next: its mesh as compiled and its particles' places and speeds (m, m/s). */
export interface CarriedCloth { mesh: string; touches: string; x: Float64Array; v: Float64Array }

/** A world at rest, kept between opens (runtime/adapters/sim-rest.js). */
export type SettledState = RestState;

/**
 * A cloth's mesh as compiled, at rest (its rest vertices, which a pin's point does not move, and its triangles): two
 * worlds with the same key have the same cloth.
 */
export function clothMeshKey(spec: unknown): string {
  const c = (spec as { cloth?: { n?: number[]; size?: number[]; at?: number[]; mesh?: { vertices?: ArrayLike<number>; rest?: ArrayLike<number>; indices?: ArrayLike<number> } } }).cloth;
  const m = c?.mesh;
  return m ? `${Array.from(m.rest ?? m.vertices ?? []).join(",")}|${Array.from(m.indices ?? []).join(",")}` : JSON.stringify([c?.n, c?.size, c?.at]);
}

/** What a cloth collides with (its set's `collide`, by scene id) as a key: carried into a world that meets other bodies, it starts anew. */
const clothTouches = (spec: unknown): string => [...((spec as { collide?: string[] }).collide ?? [])].sort().join("|");

/** `v` turned by the quaternion `q` (x y z w). */
/**
 * A rigid feature's motion from its scene body's pose (`p` metres, `r` a quaternion [x, y, z, w]): its turn since it
 * started and its centre's shift (mm). A group's member is where the group's body puts it: its rest offset from the
 * group's centre, turned with it; a feature whose body the scene declares turns by that body's rotation since its start
 * (`rest`). The engine's view and a page posing from the engine's frame alone (a world at a server place) both use it.
 */
export function rigidOf(m: Pick<SceneBodyMeta, "center" | "pivot" | "rest">, p: [number, number, number], r: [number, number, number, number]): { q: [number, number, number, number]; dp: [number, number, number] } {
  const c = m.pivot ?? m.center;
  const q = m.rest ? quatMul(r, [-m.rest[0], -m.rest[1], -m.rest[2], m.rest[3]]) : r;
  const off = rotateVec(q, [m.center[0] - c[0], m.center[1] - c[1], m.center[2] - c[2]]);
  return { q, dp: [p[0] * 1000 + off[0] - m.center[0], p[1] * 1000 + off[1] - m.center[1], p[2] * 1000 + off[2] - m.center[2]] };
}
function rotateVec(q: [number, number, number, number], v: [number, number, number]): [number, number, number] {
  const [x, y, z] = v, tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
  return [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx];
}

/** The quaternion a·b (x y z w): b, then a. */
function quatMul(a: [number, number, number, number], b: [number, number, number, number]): [number, number, number, number] {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}

export class EngineWorld implements ParticleView {
  readonly engine: SimEngine;
  private acc = 0;
  private readonly bySceneBody = new Map<string, SceneBodyMeta>();
  private readonly byBody = new Map<string, SceneBodyMeta>();
  private held: string | null = null;

  /** `engine`: the one the session's host made for this scene; without it, one on this thread. */
  constructor(readonly compiled: CompiledScene, engine?: SimEngine) {
    this.engine = engine ?? new SimEngine(compiled.scene, { rapier: rapier() });
    for (const m of compiled.bodies) {
      this.bySceneBody.set(m.sceneId, m);
      this.byBody.set(m.bodyId, m);
    }
  }

  /** The state of motion now: a name of the compiled document's states, or null (no track pulls). */
  state: string | null = null;
  /**
   * Make `name` the state of motion (null: none): every track ends, and the state's tracks start from where their
   * bodies are now (the engine's `track`, one force among the others). A name the document does not have is refused.
   */
  setState(name: string | null): void {
    const states = this.compiled.states ?? {};
    if (name !== null && !(name in states)) throw new Error(`the document has no state ${name} (its states: ${Object.keys(states).join(", ") || "none"})`);
    if (this.engine.tracks.size) this.engine.apply({ verb: "untrack" });
    for (const cmd of name === null ? [] : states[name]!) this.engine.apply(cmd);
    this.state = name;
  }

  /**
   * Advance by `dt` seconds of wall time, in the scene's fixed steps (at most a tenth of a second at once). Past
   * `budgetMs` of this call the rest is dropped: a scene heavier than the page runs slower than real time instead of
   * stalling the page.
   */
  step(dt: number, budgetMs = Infinity): void {
    this.acc = Math.min(this.acc + dt, 0.1);
    const start = performance.now();
    while (this.acc >= this.engine.dt) {
      this.engine.step();
      this.acc -= this.engine.dt;
      if (performance.now() - start > budgetMs) {
        this.acc = 0;
        break;
      }
    }
  }

  /** A cloth moving faster than its sub-steps follow: a point may pass what it meets (world/sim-cloth.js `limited`). */
  clothLimited(): boolean {
    return this.engine.particles.some((p) => (p.set as { cloth?: { limited?: boolean } }).cloth?.limited === true);
  }

  /** How fast the world moves now (m/s), Infinity while something in it does not come to rest on its own (sim-rest.js). */
  motion(): number {
    return motion(this.engine);
  }

  /** Each cloth now, by its feature: its mesh as compiled (clothMeshKey) and its particles' places and speeds. */
  cloths(): Map<string, CarriedCloth> {
    const out = new Map<string, CarriedCloth>();
    for (const p of this.engine.particles) {
      const feature = this.bySceneBody.get(p.spec.id)?.featureId;
      if (p.spec.kind !== "cloth" || !feature) continue;
      const set = p.set as unknown as { x: Float64Array; v: Float64Array };
      out.set(feature, { mesh: clothMeshKey(p.spec), touches: clothTouches(p.spec), x:Float64Array.from(set.x), v: Float64Array.from(set.v) });
    }
    return out;
  }

  /**
   * Go on from where the cloths of another world were (`cloths()` of it): a cloth whose mesh is the one it had takes its
   * places and speeds. False when a cloth starts anew (it was not there, its mesh changed, or what it collides with did).
   */
  resume(carried: ReadonlyMap<string, CarriedCloth>): boolean {
    let all = true;
    for (const p of this.engine.particles) {
      if (p.spec.kind !== "cloth") continue;
      const was = carried.get(this.bySceneBody.get(p.spec.id)?.featureId ?? ""), set = p.set as unknown as { x: Float64Array; v: Float64Array };
      // A body the last world lacked (a placed file read since) may stand where the cloth fell through it: from rest.
      if (was && was.mesh === clothMeshKey(p.spec) && was.touches === clothTouches(p.spec) && was.x.length === set.x.length) {
        set.x.set(was.x);
        set.v.set(was.v);
      } else all = false;
    }
    return all;
  }

  /** This world as it is now, to keep while it sleeps (SettledState). */
  settledState(): SettledState {
    return restState(this.engine);
  }

  /** Set this world to a state kept from a world of the same scene. False, and nothing changed, when it does not match. */
  startSettled(state: SettledState): boolean {
    return startAtRest(this.engine, state);
  }

  /** The fastest a cloth's particle moves (m/s): how far the cloths are from rest. */
  clothSpeed(): number {
    return clothSpeed(this.engine);
  }

  frame(): EngineFrame {
    const rigid: EngineFrame["rigid"] = {}, points: EngineFrame["points"] = {};
    for (const m of this.compiled.bodies) {
      if (m.kind !== "rigid") continue;
      const b = this.engine.bodies.get(m.sceneId);
      if (!b) continue;
      const p = b.rb.translation(), r = b.rb.rotation();
      rigid[m.bodyId] = rigidOf(m, [p.x, p.y, p.z], [r.x, r.y, r.z, r.w]);
    }
    const pressure: EngineFrame["pressure"] = {}, cloth: EngineFrame["cloth"] = [];
    for (const p of this.engine.particles) {
      const m = this.bySceneBody.get(p.spec.id), map = m?.vertexMap;
      // A welded cloth is drawn at its mesh's own vertices: each takes its particle's place.
      const n = map ? map.length : p.set.count, a = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        const q = map ? map[i]! : i;
        a[3 * i] = p.set.x[3 * q]! * 1000;
        a[3 * i + 1] = p.set.x[3 * q + 1]! * 1000;
        a[3 * i + 2] = p.set.x[3 * q + 2]! * 1000;
      }
      const key = m ? m.featureId : p.spec.kind === "fluid" ? "fluid" : p.spec.id;
      points[key] = a;
      const c = (p.set as { cloth?: { on: ({ fx: number; fy: number; fz: number; press: number; area: number } | undefined)[] } }).cloth;
      if (p.spec.kind !== "cloth" || !c) continue;
      // A cloth's particle scalar is its contact pressure (Pa): world/sim-cloth.js.
      pressure[key] = Float32Array.from({ length: n }, (_, i) => p.set.s[map ? map[i]! : i]!);
      ((p.spec.collide as string[] | undefined) ?? []).forEach((id, b) => {
        const e = c.on[b], body = this.bySceneBody.get(id);
        if (e && body) cloth.push({ featureId: key, bodyId: body.bodyId, force: [e.fx, e.fy, e.fz], press: e.press, areaMm2: e.area * 1e6 });
      });
    }
    const rods: EngineFrame["rods"] = {};
    for (const r of this.compiled.rods) {
      const set = this.engine.particles.find((p) => p.spec.id === r.sceneId)?.set;
      if (!set) continue;
      rods[r.featureId] = {
        strands: r.strands.map(([first, n]) => Float32Array.from({ length: 3 * n }, (_, k) => set.x[3 * first + k]! * 1000)),
        yieldRatio: r.strands.map(([first, n]) => Float32Array.from({ length: n }, (_, k) => set.s[first + k]!)),
      };
    }
    const sets: EngineFrame["sets"] = {};
    for (const p of this.engine.particles) if (p.spec.kind === "cloth" || p.spec.kind === "rod") sets[p.spec.id] = Float32Array.from(p.set.x.subarray(0, 3 * p.set.count), (x) => x * 1000);
    const connectors = this.compiled.rods.length ? this.engine.connectors() : [];
    const plant: EngineFrame["plant"] = {}, plantEvents: EngineFrame["plantEvents"] = {}, vars = this.engine.vars;
    for (const y of this.engine.systems)
      if (y.spec.kind === "operations") {
        plant[y.spec.id] = Float64Array.from(y.slots, (k) => vars[k]!);
        const log = (y as { log?: { t: number; ev: string; seq: number }[] }).log ?? [];
        plantEvents[y.spec.id] = { total: log.length, last: log.slice(-64) };
      }
    return { rigid, points, pressure, cloth, rods, connectors, t: this.engine.t, sets, clothSpeed: this.clothSpeed(), limited: this.clothLimited(), plant, plantEvents };
  }

  /** The particle of a cloth or a rod nearest a point (mm), within `reachMm`: what a force drag grabs (nearestParticleOf). */
  nearestParticle(atMm: [number, number, number], reachMm: number): NearParticle | null {
    return nearestParticleOf(this.compiled, (id) => this.engine.particles.find((p) => p.spec.id === id)?.set.x, 1e-3, atMm, reachMm);
  }
  /**
   * Grab a cloth's or a rod's particle and pull it toward `targetMm` (a force drag) with a spring of `stiffness` N/m,
   * at most `maxForce` N: the editor's hand (HAND below).
   */
  grabParticle(sceneId: string, index: number, targetMm: [number, number, number], maxForce: number = HAND.maxForce, stiffness: number = HAND.stiffness): void {
    this.engine.apply({ verb: "grab", particles: sceneId, index, target: targetMm.map((x) => x / 1000), max_force: maxForce, stiffness });
  }
  dragParticle(targetMm: [number, number, number]): void {
    this.engine.apply({ verb: "drag", target: targetMm.map((x) => x / 1000) });
  }
  /** Let go; `pin` holds the particle where it is. */
  releaseParticle(pin: boolean): void {
    this.engine.apply({ verb: "release", ...(pin ? { pin: true } : {}) });
  }
  /** Where a particle is now (mm). */
  particleAt(sceneId: string, index: number): [number, number, number] | null {
    const set = this.engine.particles.find((p) => p.spec.id === sceneId)?.set;
    return set ? [set.x[3 * index]! * 1000, set.x[3 * index + 1]! * 1000, set.x[3 * index + 2]! * 1000] : null;
  }
  /** The fastest a rod's node moves (m/s). */
  rodSpeed(): number {
    let v = 0;
    for (const p of this.engine.particles) {
      if (p.spec.kind !== "rod") continue;
      const x = (p.set as unknown as { v: Float64Array }).v;
      for (let i = 0; i < 3 * p.set.count; i += 3) v = Math.max(v, Math.hypot(x[i]!, x[i + 1]!, x[i + 2]!));
    }
    return v;
  }
  /**
   * A rod's strands at rest now (mm): the shape each springs back to with nothing on it, laid where it lies (a
   * permanent bend is what this has that the document's points do not). Null when the rod is not simulated.
   */
  rodRest(featureId: string): number[][][] | null {
    const r = this.compiled.rods.find((x) => x.featureId === featureId);
    const set = r && this.engine.particles.find((p) => p.spec.id === r.sceneId)?.set;
    if (!r || !set) return null;
    const all = rodRestShape(set as never) as number[][][];
    // The set's strands in order; this rod's are those its meta names.
    let k = 0;
    const firstNodes: number[] = [];
    for (const s of (this.engine.particles.find((p) => p.spec.id === r.sceneId)!.spec as unknown as { rod: { strands: unknown[][] } }).rod.strands) {
      firstNodes.push(k);
      k += s.length;
    }
    return r.strands.map(([first]) => all[firstNodes.indexOf(first)]!.map((p) => p.map((x) => x * 1000)));
  }

  /** Grab `bodyId` at its centre and pull it toward `targetMm` (the gizmo's force drag). */
  grab(bodyId: string, targetMm: [number, number, number]): void {
    const m = this.byBody.get(bodyId);
    if (!m || m.kind !== "rigid") return;
    try {
      this.engine.apply({ verb: "grab", body: m.sceneId, local: [0, 0, 0], target: targetMm.map((x) => x / 1000) });
      this.held = bodyId;
    } catch {
      this.held = null; // a fixed body cannot be dragged
    }
  }
  setKinematicTarget(bodyId: string, targetMm: [number, number, number]): void {
    if (this.held !== bodyId) return this.grab(bodyId, targetMm);
    this.engine.apply({ verb: "drag", target: targetMm.map((x) => x / 1000) });
  }
  release(_bodyId?: string): void {
    if (this.held) this.engine.apply({ verb: "release" });
    this.held = null;
  }
  dispose(): void {
    this.engine.dispose();
  }
}

/**
 * A RAGDOLL on the one engine: each bone a sphere at its midpoint (radius half its length, mm), each child joined
 * to its parent by a ball joint at the child's head, standing on the ground plane. Read back as each bone's rotation
 * and the displacement of its midpoint (mm), which is what the viewport skins the mesh from.
 */
export class RagdollWorld {
  private readonly world: EngineWorld;
  constructor(
    bones: { id: string; center: [number, number, number]; radius: number; mass: number }[],
    opts: { gravity: [number, number, number]; groundZ: number; joints: { id: string; a: string; b: string; anchor: [number, number, number] }[] },
  ) {
    const used = new Set<string>(), ids = new Map<string, string>();
    const idOf = (raw: string) => {
      let base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bone";
      if (!/^[a-z0-9]/.test(base)) base = `b${base}`;
      let id = base, n = 1;
      while (used.has(id)) id = `${base}-${++n}`;
      used.add(id);
      return id;
    };
    for (const b of bones) ids.set(b.id, idOf(b.id));
    const center = new Map(bones.map((b) => [b.id, b.center]));
    const scene = {
      name: "ragdoll",
      hz: 240,
      gravity: opts.gravity,
      bodies: [
        { id: idOf("ground"), shape: { type: "box", hx: 100, hy: 100, hz: 0.5 }, at: [0, 0, opts.groundZ / 1000 - 0.5], type: "fixed", friction: 0.6, restitution: 0.2 },
        ...bones.map((b) => ({ id: ids.get(b.id)!, shape: { type: "sphere", r: b.radius / 1000 }, at: b.center.map((x) => x / 1000), mass: b.mass, friction: 0.6, restitution: 0.2 })),
      ],
      constraints: opts.joints.filter((j) => ids.has(j.a) && ids.has(j.b)).map((j) => ({
        id: idOf(`joint-${j.id}`), type: "spherical", a: ids.get(j.a)!, b: ids.get(j.b)!,
        anchor_a: j.anchor.map((x, d) => (x - center.get(j.a)![d]!) / 1000),
        anchor_b: j.anchor.map((x, d) => (x - center.get(j.b)![d]!) / 1000),
      })),
    };
    this.world = new EngineWorld({ scene, bodies: bones.map((b) => ({ bodyId: b.id, featureId: b.id, kind: "rigid" as const, sceneId: ids.get(b.id)!, center: b.center })), joints: [], contacts: [], colliders: [], rods: [], unmapped: [] });
  }
  step(dt: number): void {
    this.world.step(dt);
  }
  transforms(): Map<string, { q: [number, number, number, number]; dp: [number, number, number] }> {
    return new Map(Object.entries(this.world.frame().rigid));
  }
  dispose(): void {
    this.world.dispose();
  }
}
