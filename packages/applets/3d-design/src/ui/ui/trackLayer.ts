/**
 * THE TRACKS over a georeferenced 3D document (docs/worlds-and-runs.md § the Matrix's live tracks): aircraft and
 * satellites live from the Matrix's track door (`/platform/v1/matrix/tracks`: the api worker, which reads each upstream
 * through the Worldview's one reader), and any recorded source channel replayed (`replay`: the NOAA AIS archive's
 * vessels), drawn over the streamed ground.
 *
 * Where each track is drawn at each frame is `drawTrack` and `drawSatellite` (@commandagi/geo-core/kinematics, pure and
 * tested there): one poll interval behind the picture's clock, interpolated between fixes, dead-reckoned past them up to
 * the stale bound, held above the terrain (`TerrainLayer.heightAt`); a satellite propagated by SGP4 from its element
 * set. The mark decides the look: an observed or interpolated point is solid, an extrapolated one is translucent and
 * fades out by the bound. A layer the platform refuses has no tracks.
 *
 * The picture's clock is real time, or a replay's: `replay(integral, kind, { at, rate })` draws the recorded frames at
 * `at` moving at `rate` (0 holds the instant), and every live track is drawn at that clock too, so a replay of last
 * June shows no aircraft of today. `endReplay()` returns to real time. The viewer's replay is `showReplay`: the store's
 * `trackReplay` (a recording and an instant the shell's time bar moves).
 *
 * The layer writes what it does on the host element as `data-tracks` (JSON: per layer its availability and count, the
 * drawn points by mark, a sample of tracks with their ENU positions, the clock and the replay), which a journey reads.
 * Each drawn layer's credit (its licence's attribution) is `credits()`, which the status bar shows while its tracks are
 * drawn (./MatrixStatusBar.tsx).
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { geodeticToEnu } from "@commandagi/geo-core/geodesy";
import type { RideSubject } from "@commandagi/geo-core/ride-camera";
import {
  drawSatellite,
  drawTrack,
  motionPolicy,
  sampledSatellitePolicy,
  tracksOfObservations,
  type DrawnMark,
  type ElementSet,
  type GroundAt,
  type KinematicFix,
  type MotionPolicy,
  type ObservedTrack,
  type TrackDraw,
  type TrackKind,
} from "@commandagi/geo-core/kinematics";
import { parseTle, sgp4, type Sgp4 } from "@commandagi/geo-core/sgp4";
import { decodeIntegral } from "@commandagi/geo-core/stream";

export const TRACKS_ROUTE = (geo: GeoReference, radiusKm: number, history: boolean) =>
  `/platform/v1/matrix/tracks?lat=${geo.origin.latDeg.toFixed(4)}&lon=${geo.origin.lonDeg.toFixed(4)}&radiusKm=${radiusKm}${history ? "&history=1" : ""}`;

/** What the door answers (deployments/platform/cloudflare/api-worker/src/data/matrix-tracks.ts `MatrixTracks`). */
export interface TracksAnswer {
  now: number;
  layers: {
    layerId: string;
    sourceId: string;
    kind: TrackKind;
    availability: string;
    mayServe: boolean;
    mustDisplay: string;
    attribution: string | null;
    /** The source's licence (its SPDX id or name). */
    licence?: string;
    policy: MotionPolicy;
    tracks: { id: string; label?: string; fixes: KinematicFix[]; elements?: ElementSet }[];
  }[];
}

const RADIUS_KM = 60;
const COLOURS: Record<TrackKind, number> = { aircraft: 0xffb020, vessel: 0x3aa0ff, satellite: 0xd070ff, vehicle: 0x40d080 };
/** A ride's distance follows the thing's size (m): an airliner, a ship, a space station, a car. */
const SIZES: Record<TrackKind, number> = { aircraft: 40, vessel: 100, satellite: 100, vehicle: 5 };
const STATS_EVERY_MS = 250;
/** A live fix older than this behind the drawn instant can no longer be bracketed or extrapolated from: dropped. */
const KEEP_FIXES_MS = 10 * 60_000;
/** A recorded archive is sampled about once a minute per vessel (docs/research/matrix-sources.md). */
const REPLAY_POLL_MS = 60_000;

type Track = {
  id: string;
  kind: TrackKind;
  label?: string;
  fixes: Map<string, KinematicFix>;
  mesh: THREE.Mesh;
  /** The policy of the layer it came from: a replayed vessel is not drawn by the refused live layer's interval. */
  policy: MotionPolicy;
  /** A satellite's propagator, from its newest element set. */
  prop?: Sgp4;
  /** From a replayed channel: kept whole while the replay lasts, never pruned by the clock. */
  recorded: boolean;
  /** The source channel it came from (`opensky`, `noaa-ais` …): a ride's line names it. */
  sourceId: string;
};

/** A drawn track a person or an agent can ride, as the ride picker lists it. */
export interface RideableTrack {
  id: string;
  label?: string;
  kind: TrackKind;
  timing: "live" | "recorded";
  source: string;
}

export interface TrackStats {
  layers: Record<string, { sourceId: string; availability: string; tracks: number; mustDisplay: string }>;
  polls: number;
  failedPolls: number;
  lastError: string | null;
  drawn: number;
  marks: Record<DrawnMark, number>;
  fading: number;
  hidden: Record<string, number>;
  /** Up to eight drawn tracks: id, mark and ENU position in metres (the journey watches these move). */
  sample: { id: string; mark: DrawnMark; enu: [number, number, number]; opacity: number }[];
  /** The instant the picture is drawn at (unix ms): real time, or the replay's. */
  clock: number;
  /** The channel being replayed, if one is. */
  replay: { sourceId: string; kind: TrackKind; tracks: number; observations: number } | null;
}

export class TrackLayer {
  readonly group = new THREE.Group();
  private tracks = new Map<string, Track>();
  private answer: TracksAnswer | null = null;
  private polls = 0;
  private failedPolls = 0;
  private lastError: string | null = null;
  private polling = false;
  private nextPollAt = 0;
  private lastStats = -Infinity;
  private disposed = false;
  /** Each drawn track as a ride camera sees it (ENU metres, heading, the mark of the drawn point), as of the last frame. */
  private readonly drawnSubjects = new Map<string, RideSubject>();
  private hiddenId: string | null = null;
  private readonly geometry = new THREE.ConeGeometry(0.35, 1, 4);
  private clock: () => number = () => Date.now();
  private replaying: { sourceId: string; kind: TrackKind; observations: number; attribution: string | null; licence: string | null; integral: string } | null = null;

  constructor(
    readonly geo: GeoReference,
    private readonly host: HTMLElement,
    private readonly groundAt: GroundAt,
    private readonly fetchTracks: (url: string) => Promise<TracksAnswer> = fetchTracksJson,
  ) {
    this.group.name = "live-tracks";
  }

  /**
   * Draw a recorded source channel (its `.jsonl` integral of `SourceFrame`s, as a poller or an archive's import wrote
   * it) as tracks of `kind`, at the replay clock: `at` (unix ms) now, moving at `rate` times real time (0 holds it).
   * A second replay replaces the first.
   */
  replay(integral: string, kind: TrackKind, { at, rate = 1 }: { at: number; rate?: number }): void {
    this.endReplay();
    const frames = decodeIntegral(integral);
    const observations = frames.flatMap((f) => f.observations);
    const policy = { ...motionPolicy(kind, REPLAY_POLL_MS), delayMs: 0 };
    const sourceId = frames[0]?.sourceId ?? "unknown";
    const sampled = kind === "satellite" ? sampledSatellitePolicy(REPLAY_POLL_MS) : policy;
    for (const tr of tracksOfObservations(observations)) this.merge(kind, tr, tr.elements ? policy : sampled, true, sourceId);
    const start = Date.now();
    this.clock = () => at + (Date.now() - start) * rate;
    this.replaying = {
      sourceId,
      kind,
      observations: observations.length,
      attribution: observations[0]?.provenance.licence.attribution ?? null,
      licence: observations[0]?.provenance.licence.id ?? null,
      integral,
    };
  }

  /**
   * The store's replay (`trackReplay`) drawn: the same recording at another instant only moves the clock (the channel
   * is decoded once); another recording replaces the first; null returns to real time. The shell's clock calls this
   * for every frame it plays, so it must be cheap.
   */
  showReplay(shown: { integral: string; kind: TrackKind; at: number } | null): void {
    if (!shown) {
      if (this.replaying) this.endReplay();
      return;
    }
    if (this.replaying?.integral === shown.integral && this.replaying.kind === shown.kind) {
      const at = shown.at;
      this.clock = () => at;
      return;
    }
    this.replay(shown.integral, shown.kind, { at: shown.at, rate: 0 });
  }

  /** The instant a replay draws (unix ms), or null when the tracks are live. */
  drawnInstant(): number | null {
    return this.replaying ? this.clock() : null;
  }

  /** Stop the replay: its tracks go, and the picture returns to real time. */
  endReplay(): void {
    for (const t of [...this.tracks.values()]) if (t.recorded) this.remove(t);
    this.replaying = null;
    this.clock = () => Date.now();
  }

  /** Once a frame: poll when due, then place every track at the picture's clock minus its layer's delay. */
  update(camera: THREE.PerspectiveCamera, frameNow: number): void {
    const wall = Date.now();
    if (!this.polling && wall >= this.nextPollAt) void this.poll(wall);
    const now = this.clock();
    const marks: Record<DrawnMark, number> = { observed: 0, interpolated: 0, extrapolated: 0 };
    const hidden: Record<string, number> = {};
    const sample: TrackStats["sample"] = [];
    let drawn = 0, fading = 0;
    this.drawnSubjects.clear();
    for (const t of this.tracks.values()) {
      // A kind a person hid (the viewer's world layers) is not drawn; its tracks are still read.
      if (this.hiddenKinds.has(t.kind)) {
        t.mesh.visible = false;
        hidden.layerOff = (hidden.layerOff ?? 0) + 1;
        continue;
      }
      // A live track of an aircraft or vessel the replay also holds is the same thing: the recording draws it.
      if (!t.recorded && this.tracks.has(keyOf(true, t.id))) {
        t.mesh.visible = false;
        hidden.replayed = (hidden.replayed ?? 0) + 1;
        continue;
      }
      // A satellite with an element set is propagated by SGP4; one known only by sampled positions is lined up between them.
      const drawAt = now - t.policy.delayMs;
      const d: TrackDraw =
        t.kind === "satellite" && t.prop
          ? drawSatellite(t.prop, now, t.policy)
          : t.kind === "satellite" && t.fixes.size === 0
            ? { drawn: false, reason: "no-fixes", detail: "no element set SGP4 can propagate, and no sampled positions" }
            : drawTrack(t.kind, [...t.fixes.values()], drawAt, t.policy, this.groundAt);
      if (!d.drawn) {
        t.mesh.visible = false;
        hidden[d.reason] = (hidden[d.reason] ?? 0) + 1;
        continue;
      }
      const p = d.point;
      const enu = geodeticToEnu({ latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: p.heightM }, this.geo.origin);
      t.mesh.visible = true;
      t.mesh.position.set(enu[0] * 1000, enu[1] * 1000, enu[2] * 1000);
      // Heading clockwise from north; the cone points north (+Y) at rest.
      t.mesh.rotation.set(0, 0, -((p.headingDeg ?? 0) * Math.PI) / 180);
      // A constant size on screen: about 1.2 % of the distance to the camera, never under 30 m.
      const size = Math.max(30_000, camera.position.distanceTo(t.mesh.position) * 0.012);
      t.mesh.scale.setScalar(size);
      // Live only for a live layer's track at real time: a replay's clock, and every track drawn at it, is recorded.
      this.drawnSubjects.set(t.id, {
        id: t.id, enu, headingDeg: p.headingDeg, sizeM: SIZES[t.kind], mark: p.mark, kind: t.kind,
        ...(p.pitchDeg !== undefined ? { pitchDeg: p.pitchDeg } : {}),
        ...(t.label ? { label: t.label } : {}),
        atMs: t.kind === "satellite" && t.prop ? now : drawAt,
        source: t.sourceId,
        timing: t.recorded || this.replaying ? "recorded" : "live",
        ...(t.kind === "satellite" ? { propagated: !!t.prop } : {}),
      });
      // The ridden track's own marker is not drawn around its rider.
      if (t.id === this.hiddenId) t.mesh.visible = false;
      const m = t.mesh.material as THREE.MeshBasicMaterial;
      const extrapolated = p.mark === "extrapolated";
      m.transparent = extrapolated;
      m.opacity = extrapolated ? 0.5 * p.opacity : 1;
      m.wireframe = extrapolated;
      marks[p.mark]++;
      drawn++;
      if (p.opacity < 1) fading++;
      if (sample.length < 8) sample.push({ id: t.id, mark: p.mark, enu: [round(enu[0]), round(enu[1]), round(enu[2])], opacity: round(p.opacity, 2) });
    }
    if (frameNow - this.lastStats >= STATS_EVERY_MS) {
      this.lastStats = frameNow;
      this.host.dataset.tracks = JSON.stringify(this.stats(drawn, marks, fading, hidden, sample, now));
    }
  }

  /**
   * Where track `id` will be over the next `aheadMs` (a replay's recorded fixes, else its dead reckoning, as the picture
   * will draw it), `points` places at most, from now on: the path a ride's ground is fetched along before the camera
   * gets there (the doors' prefetch). It ends where the track would no longer be drawn.
   */
  pathAhead(id: string, aheadMs = PATH_AHEAD_MS, points = PATH_POINTS): { latDeg: number; lonDeg: number; heightM: number; headingDeg?: number }[] {
    const t = this.tracks.get(keyOf(true, id)) ?? this.tracks.get(keyOf(false, id));
    if (!t || (t.kind === "satellite" && t.prop)) return [];
    const fixes = [...t.fixes.values()], from = this.clock() - t.policy.delayMs, out: ReturnType<TrackLayer["pathAhead"]> = [];
    for (let k = 0; k < points; k++) {
      const d = drawTrack(t.kind, fixes, from + (aheadMs * k) / Math.max(1, points - 1), t.policy, this.groundAt);
      if (!d.drawn) break;
      const p = d.point;
      out.push({ latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: Math.max(0, p.heightM), ...(p.headingDeg !== null ? { headingDeg: p.headingDeg } : {}) });
    }
    return out;
  }

  /** The drawn track `id` now, for a camera to ride; undefined when it is not drawn (never seen, hidden, or past the stale bound). */
  subject(id: string): RideSubject | undefined {
    return this.drawnSubjects.get(id);
  }

  /** Every track drawn now, for the ride picker: its id, name, kind, source and whether it is live or recorded. */
  rideables(): RideableTrack[] {
    return [...this.drawnSubjects.values()].map((s) => ({
      id: s.id, ...(s.label ? { label: s.label } : {}), kind: s.kind as TrackKind, timing: s.timing as "live" | "recorded", source: s.source ?? "unknown",
    }));
  }

  /** Stop drawing one track's marker (the one a cockpit camera sits in), or draw them all. */
  hideMarker(id: string | null): void {
    this.hiddenId = id;
  }

  private stats(
    drawn: number,
    marks: Record<DrawnMark, number>,
    fading: number,
    hidden: Record<string, number>,
    sample: TrackStats["sample"],
    clock: number,
  ): TrackStats {
    const layers: TrackStats["layers"] = {};
    for (const l of this.answer?.layers ?? [])
      layers[l.layerId] = { sourceId: l.sourceId, availability: l.availability, tracks: l.tracks.length, mustDisplay: l.mustDisplay };
    const r = this.replaying;
    const replay = r
      ? { sourceId: r.sourceId, kind: r.kind, observations: r.observations, tracks: [...this.tracks.values()].filter((t) => t.recorded).length }
      : null;
    return { layers, polls: this.polls, failedPolls: this.failedPolls, lastError: this.lastError, drawn, marks, fading, hidden, sample, clock, replay };
  }

  private async poll(wall: number): Promise<void> {
    this.polling = true;
    try {
      const answer = await this.fetchTracks(TRACKS_ROUTE(this.geo, RADIUS_KM, this.polls === 0));
      if (this.disposed) return;
      this.answer = answer;
      this.polls++;
      this.lastError = null;
      for (const l of answer.layers) {
        if (!l.mayServe) continue;
        for (const tr of l.tracks) this.merge(l.kind, tr, l.policy, false, l.sourceId);
      }
      this.prune(wall);
      // The next poll after the shortest interval a live moving layer is drawn behind: its source's own interval.
      const moving = answer.layers.filter((l) => l.mayServe && l.kind !== "satellite").map((l) => l.policy.delayMs);
      this.nextPollAt = Date.now() + Math.max(5_000, Math.min(...moving, 60_000));
    } catch (e) {
      this.failedPolls++;
      this.lastError = e instanceof Error ? e.message : String(e);
      this.nextPollAt = Date.now() + 15_000;
    } finally {
      this.polling = false;
    }
  }

  /**
   * The credit of each layer whose tracks are drawn (its source, licence and the attribution its licence asks for), and
   * the replayed channel's. The status bar shows them (./MatrixStatusBar.tsx).
   */
  private readonly hiddenKinds = new Set<string>();

  /** Show or hide every track of one kind (`aircraft`, `satellite`, `vessel`): the viewer's world layers. */
  setKindShown(kind: string, on: boolean): void {
    if (on) this.hiddenKinds.delete(kind);
    else this.hiddenKinds.add(kind);
  }

  kindShown(kind: string): boolean {
    return !this.hiddenKinds.has(kind);
  }

  /** The kinds the door answers with tracks now: what a layer's switch can show. */
  kindsHeld(): string[] {
    return [...new Set([...this.tracks.values()].map((t) => t.kind as string))];
  }

  credits(): { layer: string; source: string; licence: string; attribution: string }[] {
    const out = (this.answer?.layers ?? [])
      .filter((l) => l.mayServe && l.tracks.length > 0 && l.attribution && !this.hiddenKinds.has(l.kind))
      .map((l) => ({ layer: l.kind, source: l.sourceId, licence: l.licence ?? "", attribution: l.attribution! }));
    const r = this.replaying;
    if (r?.attribution) out.push({ layer: r.kind, source: r.sourceId, licence: r.licence ?? "", attribution: r.attribution });
    return out;
  }

  /** Whether the tracks drawn are live (real time) or a recording replayed. */
  replayingNow(): boolean {
    return this.replaying !== null;
  }

  private merge(kind: TrackKind, tr: ObservedTrack, policy: MotionPolicy, recorded: boolean, sourceId: string): void {
    // A recorded track and a live one of the same id (an icao24 flies in the recording and in the feed) are two tracks:
    // merged, the live pruning (fixes older than ten minutes) took the recorded fixes.
    let t = this.tracks.get(keyOf(recorded, tr.id));
    if (!t) {
      const mesh = new THREE.Mesh(this.geometry, new THREE.MeshBasicMaterial({ color: COLOURS[kind], depthWrite: true }));
      mesh.name = `track ${tr.id}`;
      mesh.userData.track = tr.id;
      mesh.visible = false;
      this.group.add(mesh);
      t = { id: tr.id, kind, fixes: new Map(), mesh, policy, recorded, sourceId };
      this.tracks.set(keyOf(recorded, tr.id), t);
    }
    t.sourceId = sourceId;
    t.policy = policy;
    if (tr.label) t.label = tr.label;
    for (const f of tr.fixes) t.fixes.set(f.observationId, f);
    if (kind === "satellite" && tr.elements) {
      try {
        t.prop = sgp4(parseTle(tr.elements.line1, tr.elements.line2, tr.elements.name));
      } catch {
        // A set SGP4 refuses (a bad checksum, an orbit that diverged or decayed) is not drawn: `update` reports it hidden.
        delete t.prop;
      }
    }
  }

  /** Drop live fixes no frame can use any more, and live tracks left with none. A satellite is kept by its elements. */
  private prune(wall: number): void {
    for (const t of [...this.tracks.values()]) {
      if (t.recorded || t.kind === "satellite") continue;
      for (const [k, f] of t.fixes) if (f.at < wall - KEEP_FIXES_MS) t.fixes.delete(k);
      if (t.fixes.size === 0) this.remove(t);
    }
  }

  private remove(t: Track): void {
    this.group.remove(t.mesh);
    (t.mesh.material as THREE.Material).dispose();
    this.tracks.delete(keyOf(t.recorded, t.id));
  }

  dispose(): void {
    this.disposed = true;
    for (const t of this.tracks.values()) (t.mesh.material as THREE.Material).dispose();
    this.tracks.clear();
    this.geometry.dispose();
    this.group.clear();
    delete this.host.dataset.tracks;
  }
}

/** A ride's path ahead, for the prefetch: ten minutes (a helicopter's 30 km), in as many places as one prefetch reads. */
const PATH_AHEAD_MS = 600_000;
const PATH_POINTS = 24;

const keyOf = (recorded: boolean, id: string) => `${recorded ? "recorded" : "live"}:${id}`;
const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

async function fetchTracksJson(url: string): Promise<TracksAnswer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`tracks: HTTP ${res.status}`);
  return (await res.json()) as TracksAnswer;
}
