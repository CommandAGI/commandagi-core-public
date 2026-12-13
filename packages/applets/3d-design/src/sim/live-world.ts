// THE VIEWPORT'S LIVE WORLD: the simulation session (runtime/adapters/sim-session.js) with the 3D document as its scene
// module (sim/design-scene.ts). The viewport builds a world here and draws the frames it receives, in millimetres and by
// its own body ids; what it asks synchronously (the particle under the cursor, where it is) is read from the newest frame.
// One session per viewport: the worlds it builds one after another share its host, so a cloth goes on where it was.
import { openSimSession, type SimFrame, type SimPort, type SimSession } from "@commandagi/adapters/sim-session.js";
import { serverPlace } from "@commandagi/adapters/sim-place.js";

type SimAway = { kind: string; port(): Promise<SimPort> };
import type { CompiledScene, SimSceneInput } from "./compile";
import { nearestParticleOf, type EngineFrame, type NearParticle, type ParticleView } from "./engine-world";
import type { DesignRead, DesignReadAnswer } from "./design-scene";
import { measured, now } from "../ui/model/timing";

type Mm = [number, number, number];
const toMetres = (p: Mm) => p.map((x) => x / 1000);

/** Where the session's parts are, from the app bundle's folder (dist-apps); null when the page has no app bundle. */
export function liveSessionUrls(): { workerUrl: string; rapierUrl: string; moduleUrl: string } | null {
  const g = globalThis as { __COMMANDAGI_WASM_BASE?: string; __COMMANDAGI_SIM_WORKER?: "bundled" };
  const base = g.__COMMANDAGI_WASM_BASE;
  if (!base) return null;
  // A page that serves the bundle alone (a product's own site) says so: the worker is the bundle's sim/worker.js.
  return { workerUrl: g.__COMMANDAGI_SIM_WORKER === "bundled" ? `${base}/sim/worker.js` : new URL("../../../runtime/adapters/sim-worker.js", `${base}/`).href, rapierUrl: `${base}/sim/rapier.js`, moduleUrl: `${base}/sim/design-scene.js` };
}

/**
 * Who acts in the viewport's session, and the run it records into: the design it is of, the page's principal and its
 * replica (the host's `designRuns.live`). Read at each act, so a document saved under a name after it opened is named.
 * Without one, the session acts as `person:local` and keeps its commands in memory (a test, an embed with no host).
 */
export interface LiveIdentity {
  live(): { of: string | null; principal: string; replica: string } | null;
  title?: string;
  /** The session whose world has agents of the scene (null: none now): the host shows them beside the viewport. */
  agents?(session: SimSession | null): void;
  /** Where a recorded run is written (the host's `designRuns.sink`): the run root and the ref run.json names the design by. */
  sink?(): { source: unknown; ofRef: string } | null;
  /** Record a picture drawn here (a walker's head camera) as a unit's channel of a run: the host's recordMedia. */
  recordMedia?(run: unknown, unit: { uid: string; device: string }, channel: unknown, media: MediaStream): Promise<{ stop(): Promise<void> }>;
}

/** The session of one viewport and the world it steps now. */
export class LiveSim {
  private readonly session: SimSession;
  private current: LiveWorld | null = null;
  private building = false;
  private clocked = 0;
  /** The state of motion the viewport chose (undefined: none chosen, so a world starts in its document's own). */
  private chosen: string | null | undefined = undefined;
  onStated: ((name: string | null, states: string[]) => void) | null = null;
  /** Where the world runs (`here`, or the server place it moved to), as the session says it. */
  onPlace: ((m: { place: string; moving?: string; why?: string; refused?: string }) => void) | null = null;
  /** The run the session records into now (a RunWriter's holder from sim-run.js), or null: what a walk records its camera into. */
  onRun: ((run: { run: { recorded: boolean } } | null) => void) | null = null;
  /** Whether the session's runs are written (a walk) or kept in memory (the editor's preview). */
  private recording: { source: unknown; ofRef: string } | null = null;

  private constructor(urls: { workerUrl?: string; rapierUrl?: string; moduleUrl?: string; port?: () => SimPort }, private readonly identity: LiveIdentity | null, away: SimAway | null) {
    const live = () => identity?.live() ?? null, self = this;
    this.session = openSimSession({
      ...urls,
      rest: true,
      // Where the world moves when this page falls behind its clock: a server place, and back (docs/formats.md § where a
      // session runs). Its scene is the one the host compiled last.
      away,
      onPlace: (m) => this.onPlace?.(m),
      principal: () => live()?.principal ?? "person:local",
      // The design's run, as the simulation editor's: in memory (the viewport's world runs whenever it is shown; a run
      // written beside the design is the simulation editor's "save runs"). Its commands carry the principal that gave them.
      // A walk records its run beside the design (`record`): its frames, its commands and the walker's camera.
      run: identity ? { sink: () => this.recording?.source ?? null, ofRef: () => this.recording?.ofRef, of: () => { const of = live()?.of; return of ? { address: of } : null; }, get title() { return self.runTitle ?? identity.title ?? "live simulation"; }, get replica() { return live()?.replica ?? "page"; } } : null,
      onRun: (run) => this.onRun?.(run as { run: { recorded: boolean } } | null),
      onFrame: (m) => {
        const world = this.current;
        if (!world) return;
        const wasSettling = world.settling;
        world.receiveFrame(m);
        if (wasSettling) this.enterState(world);
      },
      onStatus: (m) => {
        if (m.type === "settling") this.current?.receiveSettling(m.taken ?? 0, m.t ?? 0);
        else if (m.kept) this.current?.receiveKept();
      },
      onFail: (e) => this.current?.receiveError(e.message),
      onCommand: (c) => {
        if (this.current && c.error !== undefined && String(c.by ?? "").startsWith("agent:policy-")) this.current.refused++;
      },
    });
  }
  /** The viewport's session, or null when the page has no app bundle to start its worker from. `port`: a host of a test's. */
  static start(port?: () => SimPort, identity: LiveIdentity | null = null, away?: SimAway | null): LiveSim | null {
    if (port) return new LiveSim({ port, rapierUrl: "rapier", moduleUrl: "design-scene" }, identity, away ?? null);
    const urls = liveSessionUrls();
    if (!urls || typeof Worker === "undefined") return null;
    let sim: LiveSim | null = null;
    sim = new LiveSim(urls, identity, away === undefined ? serverPlace({ scene: () => sim?.sim.scene ?? {} }) : away);
    return sim;
  }
  /**
   * Record the session's run from now (`on`, written where the identity's `sink` says), or keep it in memory again: the
   * run so far ends and the next opens where the world is. → where it records, or null (no sink: it cannot be written).
   */
  record(on: boolean, title?: string): { source: unknown; ofRef: string } | null {
    const sink = on ? this.identity?.sink?.() ?? null : null;
    if (!!sink === !!this.recording) return this.recording;
    this.recording = sink;
    this.runTitle = sink ? title ?? null : null;
    this.session.renew(sink ? "recorded from here" : "recording ended");
    return sink;
  }
  /** Where the session's runs are written now (null: in memory). */
  get recordingAt(): { source: unknown; ofRef: string } | null {
    return this.recording;
  }
  /** The title a recorded run takes (a walk's), else the identity's. */
  runTitle: string | null = null;
  /** The session itself: what a scene's agents and the run's conversation use (runtime/adapters/sim-agents.js). */
  get sim(): SimSession {
    return this.session;
  }
  /**
   * Build a world from what it is compiled from (the one before it is let go, its cloths kept for this one): the host
   * compiles it, off the page's thread, and `onCompiled` gets the world with its compiled scene. A build asked for
   * before the last one compiled replaces it. `settle`: a cloth that starts anew settles before it is shown. The host's
   * engine and its policies are given what the compile was (`input.options.devices`: each robot's definition by the
   * ref its scene writes) and `files`, what the scene's policies read by their refs (a G1's walking policy): one key
   * for a definition from the read to the policy that drives it (docs/formats.md § a person in the scene).
   */
  build(input: SimSceneInput, settle: boolean, onCompiled: (world: LiveWorld) => void, onBuilt: (rodRest: Record<string, number[][][]>) => void = () => {}, files: Record<string, Uint8Array> = {}): void {
    this.current = null;
    this.building = true;
    let world: LiveWorld | null = null;
    // A world's build in two stages a journey reads (`3d:sim-compile`, `3d:sim-load`): its compile, then its engine.
    const began = now();
    this.session
      .load<CompiledScene>({
        source: input,
        devices: input.options?.devices ?? {},
        files,
        settle,
        onCompiled: (compiled) => {
          measured("sim-compile", began, { bodies: compiled.bodies.length });
          this.building = false;
          world = new LiveWorld(compiled, this.session, () => this.dispose(world!));
          this.current = world;
          onCompiled(world);
        },
        onLoaded: (m) => {
          if (!world) return;
          const rodRest = (m.info as { rodRest: Record<string, number[][][]> }).rodRest;
          if (!m.settling) measured("sim-load", began);
          world.receiveLoaded(rodRest, m.settling);
          onBuilt(rodRest);
          if (!m.settling) this.enterState(world);
        },
      })
      .catch((e: Error) => {
        this.building = false;
        if (world) world.receiveError(e.message);
        else console.warn("[viewport] the live world did not compile:", e.message);
      });
  }
  /** Drop a build that has not compiled yet (the meshes it was asked for are gone). */
  cancel(): void {
    if (!this.building) return;
    this.building = false;
    if (!this.current) this.session.unload();
  }
  /**
   * The document's state of motion (a name of its states; null: none). It is kept through rebuilds, so a world built
   * after an edit starts in it. `onStated` hears each state a world enters.
   */
  setState(name: string | null): void {
    this.chosen = name;
    if (this.current && !this.current.settling) this.enterState(this.current);
  }
  /** Put the world in its state of motion: the chosen one, else the document's starting state. */
  private enterState(world: LiveWorld): void {
    const name = this.chosen !== undefined ? this.chosen : (world.compiled.state ?? null);
    if (name === world.state) return;
    world.setState(name);
    this.onStated?.(world.state, Object.keys(world.compiled.states ?? {}));
  }
  /** Playback speed: 0 stops the clock. Sent when it changes. */
  clock(speed: number): void {
    if (speed === this.clocked) return;
    this.clocked = speed;
    if (speed > 0) {
      this.session.speed(speed);
      this.session.play();
    } else this.session.pause();
  }
  /** Let the world go; its cloths are kept for the next one. */
  dispose(world: LiveWorld): void {
    if (world !== this.current) return;
    this.current = null;
    this.session.unload();
  }
  /** Let the world go and forget its cloths: the next world drapes them from rest. */
  forget(): void {
    this.current = null;
    this.building = false;
    this.session.unload({ forget: true });
  }
  terminate(): void {
    this.current = null;
    this.building = false;
    void this.session.close();
  }
}

/** One world of the session, as the viewport sees it. */
export class LiveWorld implements ParticleView {
  private latest: EngineFrame | null = null;
  private fresh = false;
  private stepped: (() => void) | null = null;
  private rests: Record<string, number[][][]> = {};
  private held: string | null = null;
  private owed = 0;
  private readonly sceneOf = new Map<string, string>();
  /** A cloth that started anew is settling in the host, out of sight; its mesh is drawn at rest meanwhile. */
  settling = true;
  /** The world has come to rest and stopped stepping until something wakes it. */
  asleep = false;
  /** Steps the host took in this world. */
  steps = 0;
  /** Its scene time (s) while it settles out of sight; after, the newest frame's. */
  private settledT = 0;
  /** The host's last error in this world. */
  error: string | null = null;
  /** The state of motion the world is in (null: none). */
  state: string | null = null;

  constructor(
    readonly compiled: CompiledScene,
    private readonly session: SimSession,
    private readonly drop: () => void,
  ) {
    for (const m of compiled.bodies) if (m.kind === "rigid") this.sceneOf.set(m.bodyId, m.sceneId);
  }

  /** Let this world go; the host keeps its cloths for the next one. */
  dispose(): void {
    this.drop();
  }

  receiveLoaded(rodRest: Record<string, number[][][]>, settling: boolean): void {
    this.rests = rodRest;
    this.settling = settling;
  }
  /** The newest frame as the engine records it (world/sim.js simLayout), and what the people's bodies are at in it. */
  raw: Float64Array | null = null;
  /**
   * Each policy's phase now (a person's harness: `walk`, `seated: type` …). The scene's policies run in the session's
   * host beside the engine (runtime/adapters/sim-policy-step.js), each an agent of the run whose commands are recorded as
   * its own (`agent:policy-<id>`); each frame says their phases, and why one stopped.
   */
  readonly phases = new Map<string, string>();
  readonly stopped = new Map<string, string>();
  /** The policies' commands the engine or a grant refused (each is recorded with its reason). */
  refused = 0;
  /** The people hidden now (each frame's `ghosts`, docs/fpv-walker.md § decisions 5): the view draws none of them. */
  ghosts: ReadonlySet<string> = new Set();
  /** How many engine frames have come (each one the people and the driven robots are posed by, once). */
  rawSeq = 0;
  receiveFrame(m: SimFrame): void {
    // A frame of the view alone keeps the engine's frame the last one brought: the bodies are where it said.
    if (m.frame) {
      this.raw = m.frame;
      this.rawSeq++;
    }
    for (const [id, phase] of Object.entries(m.policies?.phases ?? {})) this.phases.set(id, phase);
    if (m.ghosts) this.ghosts = new Set(m.ghosts);
    for (const [id, why] of Object.entries(m.policies?.stopped ?? {}))
      if (!this.stopped.has(id)) {
        this.stopped.set(id, why);
        console.warn(`[viewport] policy ${id} stopped:`, why);
      }
    // A host with no design module (the world moved to a server place: `away`) sends the engine's frame and no view: it
    // is still a frame to draw (the people and the robots a world drives pose by the engine's frame), the features as
    // the last view left them. Taken as nothing, Factory C's people stood in their first pose once it moved away.
    this.latest = (m.view as EngineFrame | undefined) ?? (this.latest ? { ...this.latest, t: m.t ?? this.latest.t } : emptyFrame(m.t ?? 0));
    this.fresh = true;
    this.settling = false;
    this.asleep = m.asleep;
    this.steps = m.taken;
    this.stepped?.();
    this.stepped = null;
  }
  receiveSettling(steps: number, t: number): void {
    this.steps = steps;
    this.settledT = t;
  }
  /** It starts where it was kept at rest: no settle, and the frame that follows is not the end of one. */
  receiveKept(): void {
    this.settling = false;
  }
  receiveError(message: string): void {
    // A world that stopped is not settling: it shows its mesh at rest, and says why.
    this.settling = false;
    this.error = message;
    console.warn("[viewport] the live world stopped:", message);
  }

  /** Make `name` the state of motion: every track ends, and the state's tracks start from where their bodies are. A name the document lacks is none. */
  setState(name: string | null): void {
    const states = this.compiled.states ?? {}, next = name !== null && name in states ? name : null;
    // The document's own state of motion is how the world starts, not an act: it opens no run.
    if (this.state !== null) void this.session.command("untrack", {}, { opens: false });
    for (const { verb, ...body } of next === null ? [] : (states[next] as { verb: string }[])) void this.session.command(verb, body, { opens: false });
    this.state = next;
  }

  /** The newest frame, once per frame received (null when none came since the last call): what the viewport draws. */
  take(): EngineFrame | null {
    if (!this.fresh) return null;
    this.fresh = false;
    return this.latest;
  }
  /** The newest frame, whether drawn or not. */
  frame(): EngineFrame | null {
    return this.latest;
  }
  get t(): number {
    return this.latest?.t ?? this.settledT;
  }
  /** One step of `dt` s (the dynamics panel's Step), in the scene's fixed steps; resolves when its frame arrives. */
  step(dt: number): Promise<void> {
    const stepDt = 1 / (this.session.hz || (this.compiled.scene as { hz?: number }).hz || 240);
    this.owed = Math.min(this.owed + dt, 0.1);
    const n = Math.floor(this.owed / stepDt);
    this.owed -= n * stepDt;
    return new Promise((resolve) => {
      this.stepped = resolve;
      this.session.step(n);
    });
  }
  nearestParticle(atMm: [number, number, number], reachMm: number): NearParticle | null {
    const sets = this.latest?.sets;
    return sets ? nearestParticleOf(this.compiled, (id) => sets[id], 1, atMm, reachMm) : null;
  }
  particleAt(sceneId: string, index: number): [number, number, number] | null {
    const x = this.latest?.sets[sceneId];
    return x && 3 * index + 2 < x.length ? [x[3 * index]!, x[3 * index + 1]!, x[3 * index + 2]!] : null;
  }
  /** A rod's rest shape as the world was built (mm); after a release, the one `releaseParticle` resolves with. */
  rodRest(featureId: string): number[][][] | null {
    return this.rests[featureId] ?? null;
  }
  grabParticle(sceneId: string, index: number, targetMm: Mm, maxForce: number, stiffness: number): void {
    void this.session.command("grab", { particles: sceneId, index, target: toMetres(targetMm), max_force: maxForce, stiffness });
  }
  dragParticle(targetMm: Mm): void {
    void this.session.command("drag", { target: toMetres(targetMm) });
  }
  /**
   * Let go (`pin`: held where it is). Resolves with the world as it was let go: where the particle is and the rod's rest
   * shape then (a bend past yield changed it), what the code is written from.
   */
  async releaseParticle(pin: boolean, grabbed: { sceneId: string; index: number; featureId: string }): Promise<ParticleView> {
    const read: DesignRead = { particle: { sceneId: grabbed.sceneId, index: grabbed.index }, rod: grabbed.featureId };
    const r = await this.session.command("release", pin ? { pin: true } : {}, { read });
    const answer = r.read as DesignReadAnswer | undefined, rests = this.rests, at = answer?.at ?? null;
    return { compiled: this.compiled, particleAt: () => at, rodRest: (id) => answer?.rodRest ?? rests[id] ?? null };
  }
  /**
   * Grab `bodyId` at its centre and pull it toward `targetMm` (the gizmo's force drag; Touch passes the editor's hand,
   * `hand`). A fixed body is refused, and nothing is held.
   */
  grab(bodyId: string, targetMm: Mm, hand?: { stiffness: number; maxForce: number }): void {
    const sceneId = this.sceneOf.get(bodyId);
    if (!sceneId) return;
    this.held = bodyId;
    void this.session.command("grab", { body: sceneId, local: [0, 0, 0], target: toMetres(targetMm), ...(hand ? { stiffness: hand.stiffness, max_force: hand.maxForce } : {}) }).then((r) => {
      if (r.error && this.held === bodyId) this.held = null;
    });
  }
  /** How a body is in this world: `dynamic` (grabbed), `kinematic` (moved: a part with leads while editing), `fixed`, or null. */
  bodyType(bodyId: string): "dynamic" | "kinematic" | "fixed" | null {
    const sceneId = this.sceneOf.get(bodyId), b = sceneId ? (this.compiled.scene.bodies as { id: string; type?: string }[] | undefined)?.find((x) => x.id === sceneId) : undefined;
    return b ? ((b.type ?? "dynamic") as "dynamic" | "kinematic" | "fixed") : null;
  }
  /** Put a kinematic body's origin at `toMm` (the session's `move`): where a person drags a part while editing. */
  move(bodyId: string, toMm: Mm): Promise<{ error?: string }> {
    const sceneId = this.sceneOf.get(bodyId);
    if (!sceneId) return Promise.resolve({ error: `no body ${bodyId}` });
    return this.session.command("move", { body: sceneId, to: toMetres(toMm) });
  }
  /** A session command of this world, recorded with its principal (`seat`: world/sim-rod.js seatRod; sim/connectors.ts seatCommand). */
  command(verb: string, body: Record<string, unknown>): Promise<{ error?: string; step?: number }> {
    return this.session.command(verb, body);
  }
  setKinematicTarget(bodyId: string, targetMm: Mm): void {
    if (this.held !== bodyId) return this.grab(bodyId, targetMm);
    void this.session.command("drag", { target: toMetres(targetMm) });
  }
  release(_bodyId?: string): void {
    if (this.held) void this.session.command("release");
    this.held = null;
  }
}

/** A frame of no feature (no rigid view, cloth, rod or plant): what a frame that brings only the engine's frame draws first. */
function emptyFrame(t: number): EngineFrame {
  return { rigid: {}, points: {}, pressure: {}, cloth: [], rods: {}, connectors: [], t, sets: {}, clothSpeed: 0, limited: false, plant: {}, plantEvents: {} };
}
