/**
 * WALK MODE IN A VIEWPORT (docs/fpv-walker.md): the view is the walker's head camera and the hands steer it.
 *
 * - The camera's place is the walker's eyes (world/g1-camera.js `eyePose`) in the newest engine frame, eased between
 *   two frames so it does not jump at the session's rate; its direction is the one last asked for (decisions 7).
 * - The hands (keys, the mouse, the thumbpad, a gamepad) give the session one `goal { do: "steer" }` 10 times a second
 *   while they are on the walker, and one with no speed when they let go (./walkSteer). Nothing else moves the walker.
 * - Its own head and hair are not drawn to its own camera; a ghost is not drawn at all (the frame's `ghosts`).
 * - On the Matrix the ground round the walker is given to the session (`ground`, ../matrixGround) and the world holds
 *   still until the first patch's terrain is built (from the ground drawn now; it sharpens under the walker).
 * - The run is recorded beside the file: its frames and commands (the session's own run, `LiveSim.record`) and the head
 *   camera's picture as the walker's `camera` channel (the host's recordMedia).
 *
 * The keys do not reach the editor while it walks, and are let go on blur. Esc pauses (the pointer is free), a second
 * Esc leaves.
 */
import * as THREE from "three";
import { eyePose } from "@commandagi/world/g1-camera.js";
import type { LiveSim, LiveWorld } from "../../../sim/live-world";
import type { CompiledPerson } from "../../../sim/compile";
import type { WalkState } from "../../store/document";
import type { PersonLayer } from "../personLayer";
import { LOOK_PITCH, NO_HANDS, STEER_EVERY_MS, SteerClock, addHands, keyHands, moving, neckRange, padHands, wrap, type WalkHands } from "./walkSteer";

type Layout = { bodies: { id: string; at: number }[] };
type Mm = [number, number, number];

/** What the viewport tells the walk's orchestration (window event): `{ do: "leave" }`. */
export const WALK_EVENT = "commandagi:walk";
/**
 * Asked before the walk's eye or H changes Show / Hide (`detail: { hide }`, cancelable). A host that keeps who sees the
 * walker itself (the Matrix app's People panel, docs/matrix/together.md) cancels it, changes its own state, and sets
 * the walker's ghost from that state: one state, so the eye and People never disagree.
 */
export const WALK_VISIBILITY_EVENT = "commandagi:walk-visibility";
/** The view's field of view across the narrower side of the picture (degrees). */
export const WALK_FOV = 75;
/** The near plane (mm): close enough to see a hand on a table, far enough for the depth buffer. */
const NEAR_MM = 40;
/** What of its own head is left out below the eyes (mm): the chin is about 110 mm under them. */
const HEAD_BELOW_EYES_MM = 110;
const MOUSE_RAD_PER_PX = 0.0025;
const DRAG_RAD_PER_PX = 0.006;
const PAD_LOOK_RAD_PER_S = 2.2;
const PAD_DEAD = 0.15;
const KEYS = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"]);

/** What the controller needs of its viewport. Lengths of the view are millimetres; the engine's metres. */
export interface WalkHost {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  live(): LiveSim | null;
  world(): LiveWorld | null;
  people(): PersonLayer | null;
  definition(device: string): unknown;
  /** The far plane for this document (mm). */
  farMm(): number;
  /** A patch of the Matrix's ground due round `xy` (m), or null (none due, or not on the Matrix). */
  ground(xy: readonly number[], nowMs: number): { id: string; bodies: unknown[]; ready: boolean; fine: boolean; buildings: boolean; key: string } | null;
  georeferenced(): boolean;
  /** Forget the patches sent: the next is due at once (a walk's world starts again without its ground). */
  groundAnew(): void;
  /** The drawn ground's height at `xy` (m, the document's frame) on the Matrix, else null. */
  groundZ(xy: readonly number[]): number | null;
  state(): WalkState | null;
  setState(next: WalkState | null): void;
  /** Ask to leave the mode (the orchestration goes back to the walked file, or stays). */
  leave(): void;
  /** The view's cut at an eye (an interior seen from inside is not cut). */
  cutAt(eyeMm: Mm): void;
  /** The host's recording of a picture as a unit's channel (null where the page records nothing). */
  recordMedia: ((run: unknown, unit: { uid: string; device: string }, channel: unknown, media: MediaStream) => Promise<{ stop(): Promise<void> }>) | null;
}

export interface WalkReading {
  phase: WalkState["phase"] | null;
  unit: string;
  paused: boolean;
  ghost: boolean;
  pelvis: number[] | null;
  eye: number[] | null;
  heading: number;
  pitch: number;
  /** The patch last sent: `ready` it can be stood on, `fine` its ground is the finest that will come, `buildings` all in. */
  ground: { key: string; ready: boolean; fine: boolean; buildings: boolean } | null;
  /** The drawn ground's height under the pelvis (m), on the Matrix. */
  groundZ: number | null;
  /** The lower of the walker's two feet's body origins (m). */
  feet: number | null;
  /** That foot's origin over the drawn ground under it (m), on the Matrix. */
  footOverGround: number | null;
  /** The people hidden now (the newest frame's `ghosts`). */
  ghosts: string[];
  run: string | null;
  steers: number;
  /** The ground patches given to the session in this walk. */
  grounds: number;
  /** The keys held now, whether the steering timer runs, and whether the ground under the walker has come. */
  held: string[];
  steering: boolean;
  groundReady: boolean;
  /** ms from a key or pad going down to its first steer sent. */
  steerLatencyMs: number | null;
  fps: number | null;
  locked: boolean;
}

export class WalkController {
  private unit: string | null = null;
  private person: CompiledPerson | null = null;
  private neck: readonly [number, number] = [0, 0];
  private heading = 0;
  private pitch = 0;
  private readonly held = new Set<string>();
  private crouch = false;
  private pad: { x: number; y: number } | null = null;
  private padButtons: boolean[] = [];
  private readonly steer = new SteerClock();
  private steers = 0;
  private grounds = 0;
  private downAt: number | null = null;
  private latency: number | null = null;
  private eyes: { at: Mm; wall: number }[] = [];
  private seq = -1;
  private lastEye: Mm | null = null;
  private fov0 = 45;
  private near0 = 1;
  private far0 = 1e6;
  private drag: { id: number; x: number; y: number } | null = null;
  private lockedAt = 0;
  private groundKey: { key: string; ready: boolean; fine: boolean; buildings: boolean } | null = null;
  private groundReady = true;
  /**
   * The step at which the first standable patch was taken (null before): the world steps from then, and the walk is
   * `walking` once a frame after that step is drawn: the frame before it shows the walker where the ground it stood on
   * was, not where the patch moved it (`SimEngine.followGround`).
   */
  private groundAtStep: number | null = null;
  private media: Promise<{ stop(): Promise<void> } | null> | null = null;
  private runAt: string | null = null;
  private frames: number[] = [];
  private lastFrameAt = 0;

  constructor(private readonly h: WalkHost) {}

  get walking(): string | null {
    return this.unit;
  }

  /** The world holds still while the Matrix's first ground patch comes (nothing to stand on before it). */
  holdsClock(): boolean {
    return !!this.unit && !this.groundReady && this.groundAtStep === null;
  }

  /**
   * Walk `unit` (its compiled placement `person`): the camera becomes its eyes, the hands its steer, and its run is
   * recorded from here, titled `title`. On the Matrix the world is set back to its start and held until its ground comes.
   */
  start(person: CompiledPerson, title: string): void {
    if (this.unit) this.stop();
    this.unit = person.id;
    this.person = person;
    this.neck = neckRange(this.h.definition(person.device));
    this.heading = this.bodyYaw() ?? person.yaw;
    this.pitch = 0;
    this.crouch = false;
    this.held.clear();
    this.steer.reset();
    this.eyes = [];
    this.seq = -1;
    this.frames = [];
    const cam = this.h.camera;
    this.fov0 = cam.fov;
    this.near0 = cam.near;
    this.far0 = cam.far;
    this.groundReady = !this.h.georeferenced();
    this.groundAtStep = null;
    this.groundKey = null;
    // The Matrix: the world holds still until the ground under the walker has come (the editor held it from the
    // walk's first moment: ./WalkMode `walkOnOpen`). A reset here left the walker's harness deaf to every steer after it.
    if (!this.groundReady) this.h.groundAnew();
    const live = this.h.live();
    this.runAt = null;
    if (live) {
      live.onRun = (run) => this.ran(run);
      const sink = live.record(true, title);
      if (!sink) console.info("[walk] not recorded: neither the file's folder nor the pane's can be written");
    }
    this.h.renderer.localClippingEnabled = true;
    addEventListener("keydown", this.onKey, true);
    addEventListener("keyup", this.onKey, true);
    addEventListener("blur", this.onBlur);
    document.addEventListener("pointerlockchange", this.onLock);
    document.addEventListener("mousemove", this.onMouse);
    this.h.canvas.addEventListener("pointerdown", this.onDown, true);
    this.h.canvas.addEventListener("pointermove", this.onMove, true);
    this.h.canvas.addEventListener("pointerup", this.onUp, true);
    this.h.canvas.addEventListener("pointercancel", this.onUp, true);
    this.h.canvas.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    this.h.canvas.addEventListener("click", this.swallow, true);
    this.h.canvas.addEventListener("dblclick", this.swallow, true);
    this.h.canvas.addEventListener("contextmenu", this.swallow, true);
    this.h.canvas.style.touchAction = "none";
    this.steering = setInterval(this.steerNow, STEER_EVERY_MS / 2);
  }

  /**
   * The hands, read and steered on a timer of their own, not by drawn frames: Factory C draws 6 to 7 frames a second on
   * this desktop, and a steer sent once a frame lapsed between two of them (the walker stood and went on).
   */
  private steering: ReturnType<typeof setInterval> | null = null;
  private steerNow = (): void => {
    const s = this.h.state(), now = performance.now();
    if (!this.unit || !this.groundReady || s?.paused) return;
    this.pollPad(now);
    const goal = this.steer.tick(now, this.hands(), { heading: this.heading, pitch: this.pitch }, this.neck);
    if (goal) this.sendGoal(goal, now);
  };

  /** Leave walk mode: the walker stands (one steer with no speed), the camera is the editor's again, the run ends. */
  stop(): void {
    if (!this.unit) return;
    if (this.steering) clearInterval(this.steering);
    this.steering = null;
    this.send({ ...NO_HANDS });
    removeEventListener("keydown", this.onKey, true);
    removeEventListener("keyup", this.onKey, true);
    removeEventListener("blur", this.onBlur);
    document.removeEventListener("pointerlockchange", this.onLock);
    document.removeEventListener("mousemove", this.onMouse);
    this.h.canvas.removeEventListener("pointerdown", this.onDown, true);
    this.h.canvas.removeEventListener("pointermove", this.onMove, true);
    this.h.canvas.removeEventListener("pointerup", this.onUp, true);
    this.h.canvas.removeEventListener("pointercancel", this.onUp, true);
    this.h.canvas.removeEventListener("wheel", this.onWheel, true);
    this.h.canvas.removeEventListener("click", this.swallow, true);
    this.h.canvas.removeEventListener("dblclick", this.swallow, true);
    this.h.canvas.removeEventListener("contextmenu", this.swallow, true);
    this.h.canvas.style.touchAction = "";
    if (document.pointerLockElement === this.h.canvas) document.exitPointerLock?.();
    this.h.people()?.clipAbove(null, null);
    const cam = this.h.camera;
    cam.fov = this.fov0;
    cam.near = this.near0;
    cam.far = this.far0;
    cam.updateProjectionMatrix();
    const media = this.media, live = this.h.live();
    this.media = null;
    // The picture's last chunk is written before the run ends.
    void (media ?? Promise.resolve(null)).then((m) => m?.stop()).finally(() => {
      if (live) {
        live.onRun = null;
        live.record(false);
      }
    });
    this.unit = null;
    this.person = null;
    this.groundReady = true;
    this.groundAtStep = null;
  }

  /** The thumbpad's finger (`x`, `y` from -1 to 1, y up), or null when it lets go. */
  setPad(at: { x: number; y: number } | null): void {
    if (at && !this.pad && !moving(this.hands())) this.downAt = performance.now();
    this.pad = at;
  }

  toggleCrouch(): void {
    this.crouch = !this.crouch;
  }

  get crouching(): boolean {
    return this.crouch;
  }

  /** Pause (the pointer free, the walker stands) or go on. */
  setPaused(paused: boolean): void {
    const s = this.h.state();
    if (!s || s.paused === paused) return;
    if (paused) {
      this.held.clear();
      this.pad = null;
      if (document.pointerLockElement === this.h.canvas) document.exitPointerLock?.();
    }
    this.h.setState({ ...s, paused });
  }

  /** Look by a drag (touch) or the mouse: yaw left with a move right. */
  look(dxRad: number, dyRad: number): void {
    this.heading = wrap(this.heading - dxRad);
    this.pitch = Math.max(LOOK_PITCH[0], Math.min(LOOK_PITCH[1], this.pitch + dyRad));
  }

  /** What a journey reads (`canvas.__threed.walk()`). */
  reading(): WalkReading | null {
    if (!this.unit) return null;
    const world = this.h.world(), s = this.h.state(), r3 = (v: number) => Math.round(v * 1000) / 1000;
    const pelvis = this.bodyAt(`${this.unit}-pelvis`);
    const span = this.frames.length > 1 ? (this.frames.at(-1)! - this.frames[0]!) / 1000 : 0;
    return {
      phase: s?.phase ?? null,
      unit: this.unit,
      paused: !!s?.paused,
      ghost: !!world?.ghosts.has(this.unit),
      pelvis: pelvis && pelvis.map(r3),
      eye: this.lastEye && this.lastEye.map((v) => r3(v / 1000)),
      heading: r3(this.heading),
      pitch: r3(this.pitch),
      ground: this.groundKey,
      groundZ: pelvis ? (z => (z === null ? null : r3(z)))(this.h.groundZ(pelvis)) : null,
      feet: (f => (f.length ? r3(Math.min(...f)) : null))([this.bodyAt(`${this.unit}-foot-l`), this.bodyAt(`${this.unit}-foot-r`)].flatMap((b) => (b ? [b[2]!] : []))),
      // The lower foot's origin over the drawn ground under it (m), on the Matrix: a foot on a floor stands 0.095 m up.
      footOverGround: ((f) => (f && this.h.groundZ(f) !== null ? r3(f[2]! - this.h.groundZ(f)!) : null))([this.bodyAt(`${this.unit}-foot-l`), this.bodyAt(`${this.unit}-foot-r`)].filter((b): b is number[] => !!b).sort((a, b) => a[2]! - b[2]!)[0] ?? null),
      ghosts: world ? [...world.ghosts] : [],
      run: this.runAt,
      steers: this.steers,
      grounds: this.grounds,
      held: [...this.held],
      steering: !!this.steering,
      groundReady: this.groundReady,
      steerLatencyMs: this.latency === null ? null : Math.round(this.latency),
      fps: span > 0 ? Math.round(((this.frames.length - 1) / span) * 10) / 10 : null,
      locked: document.pointerLockElement === this.h.canvas,
    };
  }

  /**
   * One drawn frame: the ground, the steer, the fall, the camera. → true while it walks (the viewport's own camera
   * steps aside).
   */
  frame(now: number): boolean {
    const unit = this.unit, world = this.h.world();
    if (!unit) return false;
    this.frames.push(now);
    while (this.frames.length > 2 && now - this.frames[0]! > 2000) this.frames.shift();
    const pelvis = this.bodyAt(`${unit}-pelvis`) ?? this.person!.at;
    // The Matrix's ground round the walker, as it is due (../matrixGround).
    const patch = this.h.ground([pelvis[0]!, pelvis[1]!], now);
    if (patch) {
      this.grounds++;
      void this.h.live()?.sim.command("ground", { id: patch.id, bodies: patch.bodies }).then((r) => {
        if (r?.error) console.warn("[walk] the ground was refused:", r.error);
        else if (patch.ready && !this.groundReady && this.groundAtStep === null) this.groundAtStep = r?.step ?? 0;
      });
      this.groundKey = { key: patch.key, ready: patch.ready, fine: patch.fine, buildings: patch.buildings };
    }
    if (!this.groundReady && this.groundAtStep !== null && (world?.steps ?? 0) > this.groundAtStep) this.groundReady = true;
    const s = this.h.state();
    if (s) {
      const ground = this.h.georeferenced() ? (this.groundReady || this.groundAtStep !== null ? "ready" : "loading") : null;
      const fallen = !!world && !!s.harness && world.phases.get(s.harness) === "fallen";
      const ghost = s.ghost === null ? null : !!world?.ghosts.has(unit);
      const phase = world && this.groundReady ? "walking" : "starting";
      if (ground !== s.ground || fallen !== s.fallen || ghost !== s.ghost || phase !== s.phase) this.h.setState({ ...s, ground, fallen, ghost, phase });
    }
    this.place(world, now);
    return true;
  }

  // ── the camera ──
  private place(world: LiveWorld | null, now: number): void {
    const cam = this.h.camera, unit = this.unit!;
    const layout = this.h.live()?.sim.layout as Layout | null | undefined;
    if (world?.raw && layout && world.rawSeq !== this.seq) {
      this.seq = world.rawSeq;
      try {
        const e = eyePose({ scene: world.compiled.scene, layout, frame: world.raw, person: { ...this.person!, definition: this.h.definition(this.person!.device), carried: new Map(this.person!.carried) } });
        this.eyes.push({ at: e.at.map((v) => v * 1000) as Mm, wall: now });
        if (this.eyes.length > 2) this.eyes.shift();
      } catch (e) {
        console.warn("[walk] no eyes:", (e as Error)?.message ?? e);
      }
    }
    if (!this.eyes.length) return;
    // Eased from the frame before to the newest over the time between them: a frame late, never a jump.
    const b = this.eyes.at(-1)!, a = this.eyes.length > 1 ? this.eyes[0]! : b;
    const f = a === b ? 1 : Math.min(1, (now - b.wall) / Math.max(1, b.wall - a.wall));
    const at: Mm = [a.at[0] + (b.at[0] - a.at[0]) * f, a.at[1] + (b.at[1] - a.at[1]) * f, a.at[2] + (b.at[2] - a.at[2]) * f];
    this.lastEye = at;
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    cam.position.set(at[0], at[1], at[2]);
    cam.up.set(0, 0, 1);
    cam.lookAt(at[0] + ch * cp * 1000, at[1] + sh * cp * 1000, at[2] - sp * 1000);
    const aspect = cam.aspect || 1, half = (WALK_FOV * Math.PI) / 360;
    // 75° across the narrower side: a phone held upright sees as wide as a screen held across.
    const fov = aspect >= 1 ? WALK_FOV : (2 * Math.atan(Math.tan(half) / aspect) * 180) / Math.PI;
    const far = this.h.farMm();
    if (cam.fov !== fov || cam.near !== NEAR_MM || cam.far !== far) {
      cam.fov = fov;
      cam.near = NEAR_MM;
      cam.far = far;
      cam.updateProjectionMatrix();
    }
    this.h.people()?.clipAbove(unit, at[2] - HEAD_BELOW_EYES_MM);
    this.h.cutAt(at);
  }

  // ── the hands ──
  private hands(): WalkHands {
    let h = keyHands(this.held, this.crouch);
    if (this.pad) h = addHands(h, padHands(this.pad.x, this.pad.y, this.crouch));
    const g = this.gamepad();
    if (g) h = addHands(h, g);
    // Following a leader (docs/matrix/together.md § following): the same steer, toward the leader, while the person's
    // own hands are still. A key or the pad wins at once.
    if (!moving(h) && this.lead) {
      const l = this.lead();
      if (l && l.forward > 0) {
        this.heading = l.heading;
        h = { ...h, forward: 1, run: l.forward > 1 };
      }
    }
    return h;
  }

  private lead: (() => { heading: number; forward: number } | null) | null = null;
  /** Walk after a leader: `lead()` says where it is (its heading and speed, `followSteer`); null stops following. */
  followWith(lead: (() => { heading: number; forward: number } | null) | null): void {
    this.lead = lead;
  }

  /** The walker steered now and where it looks (the frame the others draw), or null when not walking. */
  get steered(): { unit: string; heading: number; pitch: number } | null {
    return this.unit ? { unit: this.unit, heading: this.heading, pitch: this.pitch } : null;
  }

  /** The first gamepad that says anything: its left stick walks (to the edge forward runs), its right stick looks. */
  private gamepadHands: WalkHands | null = null;
  private gamepad(): WalkHands | null {
    return this.gamepadHands;
  }
  private pollPad(now: number): void {
    this.gamepadHands = null;
    const dt = this.lastFrameAt ? Math.min(0.1, (now - this.lastFrameAt) / 1000) : 0;
    this.lastFrameAt = now;
    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const pad of pads) {
      if (!pad?.connected) continue;
      const ax = pad.axes.map((v) => (Math.abs(v) > PAD_DEAD ? v : 0));
      const pressed = pad.buttons.map((b) => b.pressed);
      if (!ax.some(Boolean) && !pressed.some(Boolean)) continue;
      // B (or circle) toggles the crouch, Start pauses: on the press, not while held.
      if (pressed[1] && !this.padButtons[1]) this.toggleCrouch();
      if (pressed[9] && !this.padButtons[9]) this.setPaused(true);
      this.padButtons = pressed;
      this.look((ax[2] ?? 0) * PAD_LOOK_RAD_PER_S * dt, (ax[3] ?? 0) * PAD_LOOK_RAD_PER_S * dt);
      const x = ax[0] ?? 0, y = -(ax[1] ?? 0);
      if (x || y) {
        const r = Math.hypot(x, y), forward = y / Math.max(1, r), side = -x / Math.max(1, r);
        this.gamepadHands = { forward, side, run: (forward > 0 && r > 0.92) || !!pressed[10], crouch: this.crouch };
      }
      return;
    }
    this.padButtons = [];
  }

  private send(hands: WalkHands): void {
    if (!this.unit) return;
    const goal = this.steer.tick(Infinity, hands, { heading: this.heading, pitch: this.pitch }, this.neck);
    if (goal) this.sendGoal(goal, performance.now());
  }

  private sendGoal(goal: Record<string, unknown>, now: number): void {
    const live = this.h.live();
    if (!live || !this.unit) return;
    this.steers++;
    if (this.downAt !== null && (goal.forward !== 0 || goal.side !== 0)) {
      this.latency = now - this.downAt;
      this.downAt = null;
    }
    void live.sim.command("goal", { unit: this.unit, ...goal }).then((r) => {
      if (r?.error) console.warn("[walk] the steer was refused:", r.error);
    });
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    // Nothing of a key reaches the editor or the shell while it walks.
    e.stopImmediatePropagation();
    if (!e.metaKey && !e.ctrlKey) e.preventDefault();
    const k = e.key.toLowerCase(), down = e.type === "keydown", s = this.h.state();
    if (k === "escape") {
      if (!down) return;
      // Locked, Esc frees the pointer (the browser's) and pauses; paused, it leaves.
      if (document.pointerLockElement === this.h.canvas || (s && !s.paused)) this.setPaused(true);
      else if (performance.now() - this.lockedAt > 250) this.h.leave();
      return;
    }
    if (!s || s.paused) return;
    if (KEYS.has(k)) {
      if (down && !this.held.has(k) && k !== "shift" && !moving(this.hands())) this.downAt = performance.now();
      if (down) this.held.add(k);
      else this.held.delete(k);
      return;
    }
    if (!down || e.repeat) return;
    if (k === "c") this.toggleCrouch();
    else if (k === "h" && s.ghost !== null) this.toggleShown();
  };

  /** The eye's and H's Show / Hide: the host's own state when it keeps one (WALK_VISIBILITY_EVENT), else the ghost. */
  toggleShown(): void {
    const s = this.h.state();
    if (!s || s.ghost === null) return;
    const asked = new CustomEvent(WALK_VISIBILITY_EVENT, { cancelable: true, detail: { hide: !s.ghost } });
    if (dispatchEvent(asked)) void this.setGhost(!s.ghost);
  }

  /** Show (`false`) or hide (`true`) the walker in the Matrix: the session's `ghost` verb, recorded like any command. */
  async setGhost(on: boolean): Promise<string | null> {
    const live = this.h.live();
    if (!live || !this.unit) return null;
    const r = await live.sim.command("ghost", { unit: this.unit, on });
    return r?.error ?? null;
  }

  private readonly onBlur = (): void => {
    this.held.clear();
    this.pad = null;
    this.send({ ...NO_HANDS, crouch: this.crouch });
  };

  private readonly onLock = (): void => {
    const locked = document.pointerLockElement === this.h.canvas;
    if (!locked) {
      this.lockedAt = performance.now();
      this.setPaused(true);
    }
  };

  private readonly onMouse = (e: MouseEvent): void => {
    if (document.pointerLockElement !== this.h.canvas) return;
    this.look(e.movementX * MOUSE_RAD_PER_PX, e.movementY * MOUSE_RAD_PER_PX);
  };

  private readonly onDown = (e: PointerEvent): void => {
    e.stopImmediatePropagation();
    e.preventDefault();
    const s = this.h.state();
    if (s?.paused) this.setPaused(false);
    // A mouse takes the pointer to look; where the page may not have it (a frame, a browser that refuses), a drag looks.
    if (e.pointerType === "mouse" && document.pointerLockElement !== this.h.canvas) {
      try {
        void Promise.resolve(this.h.canvas.requestPointerLock?.()).catch(() => {});
      } catch {
        /* a drag looks instead */
      }
    }
    if (!this.drag) {
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try {
        this.h.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic pointer */
      }
    }
  };
  private readonly onMove = (e: PointerEvent): void => {
    e.stopImmediatePropagation();
    if (!this.drag || e.pointerId !== this.drag.id || document.pointerLockElement === this.h.canvas) return;
    this.look((e.clientX - this.drag.x) * DRAG_RAD_PER_PX, (e.clientY - this.drag.y) * DRAG_RAD_PER_PX);
    this.drag = { ...this.drag, x: e.clientX, y: e.clientY };
  };
  private readonly onUp = (e: PointerEvent): void => {
    e.stopImmediatePropagation();
    if (this.drag?.id === e.pointerId) this.drag = null;
  };
  private readonly onWheel = (e: WheelEvent): void => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  private readonly swallow = (e: Event): void => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };

  // ── the run ──
  private ran(run: { run: { recorded: boolean; id?: string } } | null): void {
    const live = this.h.live();
    if (!run?.run.recorded || !this.unit || !this.person) return;
    const sink = live?.recordingAt;
    this.runAt = sink ? `${(sink.source as { id?: string }).id ?? ""}/runs/${(run.run as { run?: { id?: string } }).run?.id ?? run.run.id ?? ""}` : null;
    const definition = this.h.definition(this.person.device) as { channels?: { id: string }[] } | null;
    const channel = definition?.channels?.find((c) => c.id === "camera");
    const capture = (this.h.canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }).captureStream;
    if (!channel || !this.h.recordMedia || typeof capture !== "function") return;
    const was = this.media;
    this.media = Promise.resolve(was)
      .then((m) => m?.stop())
      .then(() => this.h.recordMedia!(run.run, { uid: this.unit!, device: this.person!.device }, channel, capture.call(this.h.canvas, 30)))
      .catch((e: unknown) => {
        console.warn("[walk] the head camera is not recorded:", (e as Error)?.message ?? e);
        return null;
      });
  }

  // ── reading the frame ──
  private bodyAt(id: string): number[] | null {
    const world = this.h.world(), layout = this.h.live()?.sim.layout as Layout | null | undefined;
    const o = layout?.bodies.find((b) => b.id === id)?.at;
    if (!world?.raw || o === undefined) return null;
    return [world.raw[o]!, world.raw[o + 1]!, world.raw[o + 2]!];
  }

  /** The walker's body's heading in the newest frame (its pelvis's x axis on the ground), or null before a frame. */
  private bodyYaw(): number | null {
    const world = this.h.world(), layout = this.h.live()?.sim.layout as Layout | null | undefined;
    const o = layout?.bodies.find((b) => b.id === `${this.unit}-pelvis`)?.at;
    if (!world?.raw || o === undefined) return null;
    const q = new THREE.Quaternion(world.raw[o + 3], world.raw[o + 4], world.raw[o + 5], world.raw[o + 6]);
    const x = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    return Math.hypot(x.x, x.y) > 1e-6 ? Math.atan2(x.y, x.x) : null;
  }
}
