/**
 * THE RIDE CAMERA over a georeferenced 3D document (docs/worlds-and-runs.md § the Matrix's cameras): a chase, cockpit or
 * orbit camera on a track (live or replayed), a run's aircraft, a robot or a unit, a fly-to, and a free camera the viewer
 * flies by hand (press F over the view; W A S D move, Q and E go down and up, the arrows look, Shift is fast). A drag on
 * an orbit moves it round the ridden thing and keeps riding; any other hand on the view ends a ride.
 *
 * Where the camera stands is `@commandagi/geo-core/ride-camera` (pure, tested there). This layer reads what the pure code
 * needs from the view (a track's drawn point, a body's pose, the ground under the eye), applies the pose to the Viewport's
 * orbit camera, and keeps the line on screen that names what is ridden and the mark of the point it rests on. A ride on an
 * extrapolated track is drawn as a warning for as long as it lasts; nothing hides the mark.
 *
 * Commands arrive as a `commandagi:viewer-camera` event on `window` (detail: a `CameraCommand`): the shell sends one for
 * the host's `fly_to` and `ride` tools, and the viewer's socket sends one for each `camera` display op of the cloud tools.
 * The layer writes its state on the host element as `data-ride` (JSON), which a journey reads.
 */
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { enuToGeodetic, geodeticToEnu } from "@commandagi/geo-core/geodesy";
import {
  applyCommand, clearGround, eyeDistance, followed, initialCamera, orbitByHand, readCameraCommand, ridePose, stepCamera,
  type CameraCommand, type CameraPlace, type CameraState, type CameraWorld, type FreeInput, type RideBadge, type RideSubject, type RideView, type Vec3,
} from "@commandagi/geo-core/ride-camera";
import { requestGroundPrefetch } from "./groundConnections";

export const VIEWER_CAMERA_EVENT = "commandagi:viewer-camera";

/**
 * The ride the thread holds for this embodiment (the `camera` display op as last recorded: `outputs.<id>.camera`), which
 * the thread sends a viewer that connects after the ride began. The shell keeps the newest one on `window` under
 * `HELD_CAMERA_KEY`, so a view that opens later still finds it. A ride whose thing is not drawn yet and whose sender
 * asks for no answer (the thread's, not a host tool's) waits for the thing (a recorded track appears when its recording
 * loads), and gives way to the viewer's first gesture.
 */
export const HELD_CAMERA_KEY = "__commandagiHeldCamera";
export interface HeldCamera { readonly command: CameraCommand; readonly at: number }

/** What the layer needs of the Viewport. Lengths are millimetres, as the scene's are; the layer works in metres. */
export interface RideHost {
  /** The orbit camera as an eye and the point it looks at (mm). */
  readCamera(): { eye: Vec3; look: Vec3 };
  /** Put the orbit camera on an eye and a point to look at (mm). */
  writeCamera(eye: Vec3, look: Vec3): void;
  /** A live track's drawn point now, or undefined when it is not drawn. */
  track(id: string): RideSubject | undefined;
  /** Where a track will be over the next minutes (places for the prefetch), or none: a body, a satellite. */
  pathAhead?(id: string): { latDeg: number; lonDeg: number; heightM: number; headingDeg?: number }[];
  /** A robot or unit of the document, by its feature id or name, or undefined. */
  body(id: string): RideSubject | undefined;
  /** The ground's height (m above mean sea level) at a place, or undefined where it is not loaded. */
  groundAt(latDeg: number, lonDeg: number): number | undefined;
  /** The ids of the robots and units of the document a camera can ride. */
  bodies(): string[];
  /** Hide the ridden thing's own marker, so a cockpit camera does not sit inside a cone. */
  hideMarker(id: string | null): void;
  /** The picture now, as a data URL (an image an agent's call is answered with), or null when the view cannot give one. */
  frame?(): string | null;
  /** Whether the picture's exposure has settled (an adapting picture is washed out or dark), or undefined with no meter. */
  exposureSettled?(): boolean;
}

/**
 * What a camera command is answered with when its sender asks (`reply` on the event's detail: the shell's `fly_to` and
 * `ride`, an agent's tools): where the camera came to rest, what it rides and the line on screen, and the frame it shows.
 */
export interface CameraAnswer {
  command: CameraCommand;
  mode: CameraState["mode"];
  target: string | null;
  view: RideView | null;
  badge: string | null;
  live: boolean;
  caveat: string | null;
  notice: string | null;
  subject: { kind: string; timing: string | null; source: string | null; atMs: number | null; mark: string | null; enu: number[] } | null;
  eye: number[];
  /** How long the camera took to come to rest after the command (ms of the page's clock). */
  settledMs: number;
  /** The picture at rest (a data URL), or null. */
  frame: string | null;
}

/** A ride is at rest when its eye is within this share of its distance from the thing (an orbit's glide lags its turn). */
const SETTLED_SHARE = 0.03;
const RIDE_SETTLE_MAX_MS = 4000;
const FLY_SETTLE_MAX_MS = 10000;
/** After the camera is at rest, its answer waits this long at most for the exposure to settle. */
const EXPOSURE_SETTLE_MAX_MS = 10000;
/**
 * A ride asks the prefetch again this often for its path ahead. A platform's prefetch starts no fill after 22 s (a
 * Worker's `waitUntil` ends 30 s after its answer), so one request fills about the nearest 100 cold building tiles;
 * the next names the same path from further on, the tiles filled already answer from R2, and it reaches the rest.
 */
const RIDE_PREFETCH_EVERY_MS = 20_000;

const M = 1000;
const KEYS: Record<string, keyof FreeInput | `-${keyof FreeInput}`> = {
  w: "forward", s: "-forward", d: "right", a: "-right", e: "up", q: "-up",
};
const LOOK_DEG_PER_S = 60;

export class RideCameraLayer {
  private state: CameraState;
  private readonly badge: HTMLDivElement;
  private readonly held = new Set<string>();
  private flying = false;
  private over = false;
  private lastAt = 0;
  private lastStats = -Infinity;
  /** When this ride last asked the prefetch for its path ahead (`RIDE_PREFETCH_EVERY_MS`). */
  private prefetchedAt = -Infinity;
  private notice: string | null = null;
  /** A held ride this viewer joins as soon as its subject is drawn. */
  private joining: Extract<CameraCommand, { mode: "ride" }> | null = null;
  /** A sender waiting for the camera to come to rest after its command. */
  private pending: { reply: (a: CameraAnswer | { problem: string }) => void; command: CameraCommand; since: number | null; restAt?: number } | null = null;
  private readonly onCommand = (e: Event) => this.command((e as CustomEvent).detail);
  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (!this.over || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "f" && !e.repeat) {
      this.flying = !this.flying;
      this.held.clear();
      this.command({ mode: "free" });
      e.preventDefault();
      return;
    }
    if (this.flying && (k in KEYS || k.startsWith("arrow") || k === "shift")) {
      this.held.add(k);
      e.preventDefault();
    }
  };
  private readonly onKeyUp = (e: KeyboardEvent) => void this.held.delete(e.key.toLowerCase());
  private readonly onEnter = () => (this.over = true);
  private readonly onLeave = () => (this.over = false);

  constructor(
    private readonly geo: GeoReference,
    private readonly element: HTMLElement,
    private readonly view: RideHost,
  ) {
    const at = view.readCamera();
    this.state = initialCamera({ eye: scaleV(at.eye, 1 / M), look: scaleV(at.look, 1 / M) });
    this.badge = document.createElement("div");
    this.badge.className = "viewport-ride-badge";
    Object.assign(this.badge.style, {
      position: "absolute", left: "50%", top: "8px", transform: "translateX(-50%)", padding: "2px 10px", borderRadius: "999px",
      fontSize: "12px", pointerEvents: "none", display: "none", background: "var(--surface, #222)", color: "var(--text, #eee)",
      border: "1px solid var(--border, #555)",
    });
    element.appendChild(this.badge);
    window.addEventListener(VIEWER_CAMERA_EVENT, this.onCommand);
    this.joinHeld();
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    element.addEventListener("pointerenter", this.onEnter);
    element.addEventListener("pointerleave", this.onLeave);
  }

  /**
   * A command from a person's controls or an agent's tool. A command that does not read moves nothing and is said. With
   * a `reply` beside it, the sender is answered once the camera has come to rest (`CameraAnswer`, with the frame).
   */
  command(raw: unknown): void {
    this.joining = null;
    const { reply, ...detail } = raw && typeof raw === "object" ? (raw as { reply?: unknown }) : { reply: undefined };
    const read = readCameraCommand(raw && typeof raw === "object" ? detail : raw);
    if (!read.ok) {
      this.notice = read.reason;
      if (typeof reply === "function") reply({ problem: read.reason });
      return;
    }
    // The thread's ride of a thing not drawn yet (no answer asked): the viewer joins it when the thing appears.
    if (read.command.mode === "ride" && typeof reply !== "function" && !(this.view.track(read.command.target) ?? this.view.body(read.command.target))) {
      this.joining = read.command;
      return;
    }
    // A command that replaces one still settling answers the first with where the camera is now.
    if (this.pending) this.answer(this.lastAt);
    if (typeof reply === "function") this.pending = { reply: reply as (a: CameraAnswer | { problem: string }) => void, command: read.command, since: null };
    this.notice = null;
    const at = this.view.readCamera();
    // Start from where the camera is now, whatever moved it last (a person's orbit included).
    const here: CameraState = { ...this.state, pose: { eye: scaleV(at.eye, 1 / M), look: scaleV(at.look, 1 / M) } };
    this.state = applyCommand(here, read.command);
    this.view.hideMarker(read.command.mode === "ride" ? read.command.target : null);
    this.prefetchFor(read.command);
    this.prefetchedAt = this.lastAt;
  }

  /** Take the ride the thread holds, once its subject is drawn (a viewer that opens the Matrix after the ride began). */
  private joinHeld(): void {
    const held = (window as unknown as Record<string, HeldCamera | undefined>)[HELD_CAMERA_KEY];
    const read = held ? readCameraCommand(held.command) : null;
    if (!read?.ok || read.command.mode !== "ride" || this.state.mode === "ride") return;
    this.joining = read.command;
  }

  /** The ground where a command takes the camera is asked for before the camera gets there (the door's prefetch). */
  private prefetchFor(c: CameraCommand): void {
    if (c.mode === "fly_to" && c.to.kind === "place") {
      const { latDeg, lonDeg, heightM, eyeM, headingDeg } = c.to;
      requestGroundPrefetch([{ latDeg, lonDeg, heightM: (heightM ?? 0) + (eyeM ?? 1.7), ...(headingDeg !== undefined ? { headingDeg } : {}) }]);
      return;
    }
    const id = c.mode === "ride" ? c.target : c.mode === "fly_to" && c.to.kind === "subject" ? c.to.id : null;
    // A ride opens with its path ahead in one request: the platform fills the building tiles along it, nearest first,
    // before the page asks for them (a cold Hong Kong tile takes it 1.2 to 2.1 s), and again each `RIDE_PREFETCH_EVERY_MS`.
    const path = id && c.mode === "ride" ? (this.view.pathAhead?.(id) ?? []) : [];
    if (path.length > 1) {
      requestGroundPrefetch(path);
      return;
    }
    const s = id ? (this.view.track(id) ?? this.view.body(id)) : undefined;
    if (!s) return;
    const g = enuToGeodetic([s.enu[0], s.enu[1], 0], this.geo.origin);
    requestGroundPrefetch([{ latDeg: g.latDeg, lonDeg: g.lonDeg, heightM: Math.max(0, s.enu[2]), ...(s.headingDeg !== null ? { headingDeg: s.headingDeg } : {}) }]);
  }

  /** A person's own gesture on the view (orbit, pan, zoom) hands the camera back to them. */
  release(): void {
    if (this.joining || this.state.mode === "ride") {
      // The viewer's own hand ends the held ride for good: a view opened later does not take it again.
      this.joining = null;
      Reflect.deleteProperty(window, HELD_CAMERA_KEY);
    }
    if (this.state.mode !== "free" || this.flying) {
      this.flying = false;
      this.command({ mode: "free" });
    }
  }

  get mode(): CameraState["mode"] {
    return this.state.mode;
  }

  /** What the camera rides now and how, or null: a saved view keeps it. */
  riding(): { target: string; view: RideView } | null {
    return this.state.mode === "ride" && this.state.target && this.state.view ? { target: this.state.target, view: this.state.view } : null;
  }

  /** Where the ridden thing is now (ENU, m), or null: the ground, imagery and buildings stream fine round it. */
  riddenAt(): Vec3 | null {
    const r = this.riding();
    const s = r ? (this.view.track(r.target) ?? this.view.body(r.target)) : undefined;
    return s ? s.enu : null;
  }

  /**
   * A person's drag (degrees round and up) while the camera orbits a ridden thing: the orbit moves and the ride goes on.
   * False when the camera is not orbiting: the drag is the person's own, and the caller ends the ride.
   */
  orbitBy(dAzDeg: number, dElDeg: number): boolean {
    const next = orbitByHand(this.state, dAzDeg, dElDeg);
    if (!next) return false;
    this.state = next;
    return true;
  }

  /** Once a frame. Nothing moves unless a ride, a fly-to or a flight is going. */
  update(nowMs: number): void {
    const dt = this.lastAt ? Math.min(0.25, (nowMs - this.lastAt) / 1000) : 0;
    this.lastAt = nowMs;
    const input = this.flying ? this.input() : undefined;
    if (this.joining && !this.flying) {
      const c = this.joining;
      if (this.view.track(c.target) ?? this.view.body(c.target)) this.command(c);
    }
    if (this.state.mode === "free" && !input) {
      // A person's orbit, pan or wheel moves the camera without a command: `data-ride` says where it is now, not where
      // the last ride left it (browser_matrix_ride read a wheel's zoom as the move of a refused ride, 2026-11-03).
      const at = this.view.readCamera();
      this.state = { ...this.state, pose: { eye: scaleV(at.eye, 1 / M), look: scaleV(at.look, 1 / M) } };
      this.show(null, nowMs);
      this.settle(nowMs);
      return;
    }
    if (this.state.mode === "ride" && this.state.target && nowMs - this.prefetchedAt >= RIDE_PREFETCH_EVERY_MS) {
      this.prefetchedAt = nowMs;
      this.prefetchFor({ mode: "ride", target: this.state.target } as CameraCommand);
    }
    const frame = stepCamera(this.state, this.world(), dt, input);
    this.state = frame.state;
    this.notice = frame.notice;
    this.view.hideMarker(this.state.mode === "ride" ? (this.state.target ?? null) : null);
    const look = this.state.pose.look, eye = this.state.pose.eye;
    // A look point at least 100 m out keeps the orbit radius, and so the depth range, sane for a camera at rest.
    const d = Math.hypot(look[0] - eye[0], look[1] - eye[1], look[2] - eye[2]) || 1;
    const far = d >= 100 ? look : ([eye[0] + ((look[0] - eye[0]) / d) * 100, eye[1] + ((look[1] - eye[1]) / d) * 100, eye[2] + ((look[2] - eye[2]) / d) * 100] as const);
    this.view.writeCamera(scaleV(eye, M), scaleV(far, M));
    this.show(frame.badge, nowMs);
    this.settle(nowMs);
  }

  /**
   * Answer a waiting sender once the camera is at rest: a ride when its eye is within 3 % of its distance from the
   * thing (or after 4 s, or at once when the thing is not drawn), a fly-to when it has arrived (or after 10 s), a hand-back
   * at once. A ride's or a fly-to's frame then waits for the exposure to settle (up to 10 s more).
   */
  private settle(nowMs: number): void {
    const p = this.pending;
    if (!p) return;
    if (p.since === null) p.since = nowMs;
    const waited = nowMs - p.since, s = this.state;
    let done = s.mode === "free" || this.notice !== null;
    if (!done && s.mode === "ride" && s.target && s.view) {
      const w = this.world(), subject = w.subject(s.target);
      if (!subject) done = true;
      else {
        const raw = ridePose(followed(subject, s), s.view, s.orbit);
        const goal = clearGround(raw, w.groundUp(raw.eye[0], raw.eye[1]));
        const span = Math.hypot(goal.eye[0] - subject.enu[0], goal.eye[1] - subject.enu[1], goal.eye[2] - subject.enu[2]) || 1;
        done = eyeDistance(s.pose, goal) <= Math.max(1, SETTLED_SHARE * span) || waited >= RIDE_SETTLE_MAX_MS;
      }
    }
    if (!done && s.mode === "fly_to") done = waited >= FLY_SETTLE_MAX_MS;
    if (done && (s.mode === "ride" || s.mode === "fly_to") && this.notice === null && this.view.exposureSettled) {
      p.restAt ??= nowMs;
      done = this.view.exposureSettled() || nowMs - p.restAt >= EXPOSURE_SETTLE_MAX_MS;
    }
    if (done) this.answer(nowMs);
  }

  private answer(nowMs: number): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const s = this.state, b = s.mode === "ride" ? this.lastBadge : null;
    p.reply({
      command: p.command, mode: s.mode, target: s.target ?? null, view: s.view ?? null,
      badge: b?.text ?? null, live: b?.live ?? false, caveat: b?.caveat ?? null, notice: b ? null : this.notice,
      subject: this.subjectFacts(), eye: s.pose.eye.map((v) => Math.round(v * 10) / 10),
      settledMs: Math.round(nowMs - (p.since ?? nowMs)), frame: this.view.frame?.() ?? null,
    });
  }

  private input(): FreeInput {
    const h = this.held;
    let f = 0, r = 0, u = 0;
    for (const [key, axis] of Object.entries(KEYS)) {
      if (!h.has(key)) continue;
      const sign = axis.startsWith("-") ? -1 : 1;
      const name = axis.replace("-", "");
      if (name === "forward") f += sign;
      else if (name === "right") r += sign;
      else u += sign;
    }
    const dt = 1 / 60;
    return {
      forward: f, right: r, up: u, fast: h.has("shift"),
      dYawDeg: ((h.has("arrowright") ? 1 : 0) - (h.has("arrowleft") ? 1 : 0)) * LOOK_DEG_PER_S * dt,
      dPitchDeg: ((h.has("arrowup") ? 1 : 0) - (h.has("arrowdown") ? 1 : 0)) * LOOK_DEG_PER_S * dt,
    };
  }

  private world(): CameraWorld {
    const origin = this.geo.origin;
    const upAt = (e: number, n: number): number | undefined => {
      const g = enuToGeodetic([e, n, 0], origin);
      const h = this.view.groundAt(g.latDeg, g.lonDeg);
      return h === undefined ? undefined : geodeticToEnu({ latDeg: g.latDeg, lonDeg: g.lonDeg, heightM: h }, origin)[2];
    };
    return {
      subject: (id) => this.view.track(id) ?? this.view.body(id),
      place: (to: CameraPlace): Vec3 | undefined => {
        if (to.kind !== "place") return undefined;
        const enu = geodeticToEnu({ latDeg: to.latDeg, lonDeg: to.lonDeg, heightM: to.heightM ?? 0 }, origin);
        const ground = to.heightM === undefined ? upAt(enu[0], enu[1]) : undefined;
        // A place beyond the frame the document is valid over is refused, not stretched (the same bound as the ingest).
        if (Math.hypot(enu[0], enu[1]) > 60_000) return undefined;
        return [enu[0], enu[1], ground ?? enu[2]];
      },
      groundUp: upAt,
    };
  }

  /** What the ridden thing is, where, when and from whom, or null when nothing is ridden. */
  private subjectFacts(): CameraAnswer["subject"] {
    const s = this.state;
    const r = s.mode === "ride" && s.target ? (this.view.track(s.target) ?? this.view.body(s.target)) : undefined;
    return r
      ? { kind: r.kind ?? "body", timing: r.timing ?? null, source: r.source ?? null, atMs: r.atMs ?? null, mark: r.mark ?? null, enu: r.enu.map((v) => Math.round(v * 10) / 10) }
      : null;
  }

  private lastBadge: RideBadge | null = null;

  private show(badge: RideBadge | null, nowMs: number): void {
    this.lastBadge = badge;
    const text = badge ? badge.text : this.notice;
    this.badge.style.display = text ? "block" : "none";
    if (text) {
      this.badge.textContent = badge?.caveat ? `${text} (${badge.caveat})` : text;
      this.badge.dataset.live = badge?.live ? "true" : "false";
      this.badge.style.borderColor = badge?.extrapolated ? "#ffb020" : this.notice && !badge ? "#ff5a4d" : "var(--border, #555)";
      this.badge.style.opacity = badge?.extrapolated ? "0.95" : "1";
    }
    if (nowMs - this.lastStats < 250) return;
    this.lastStats = nowMs;
    const s = this.state, eye = s.pose.eye;
    const subject = this.subjectFacts();
    this.element.dataset.ride = JSON.stringify({
      subject,
      mode: s.mode, target: s.target ?? null, view: s.view ?? null, flying: this.flying,
      badge: badge?.text ?? null, extrapolated: badge?.extrapolated ?? false, live: badge?.live ?? false, notice: badge ? null : this.notice,
      ...(s.mode === "ride" && s.pitchDeg !== undefined ? { pitchDeg: Math.round(s.pitchDeg * 10) / 10 } : {}),
      ...(s.orbit ? { orbit: { azDeg: Math.round(s.orbit.azDeg * 10) / 10, elDeg: Math.round(s.orbit.elDeg * 10) / 10, turning: s.orbit.turning } } : {}),
      eye: eye.map((v) => Math.round(v * 10) / 10),
      bodies: this.view.bodies(),
    });
  }

  dispose(): void {
    this.pending?.reply({ problem: "the 3D view closed before the camera came to rest" });
    this.pending = null;
    window.removeEventListener(VIEWER_CAMERA_EVENT, this.onCommand);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.element.removeEventListener("pointerenter", this.onEnter);
    this.element.removeEventListener("pointerleave", this.onLeave);
    this.view.hideMarker(null);
    this.badge.remove();
    delete this.element.dataset.ride;
  }
}

const scaleV = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];

export type { CameraCommand };
