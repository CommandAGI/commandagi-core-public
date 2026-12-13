/**
 * A RUN'S AIRCRAFT over a georeferenced 3D document (docs/worlds-and-runs.md § a run's aircraft in the Matrix): the
 * runs beside the document of worlds whose scene flies aircraft from a home inside the document's frame. Each aircraft
 * is drawn with its definition's model at its recorded pose (./runFlights, pure and tested there), with a line of where
 * it has been over the last 30 s of the run's clock.
 *
 * - A run with no end is drawn live: its frames are read again every second and the newest is drawn.
 * - A run picked in the replay (`setReplay`) is drawn at the picked frame, whether it ended or not.
 * - An aircraft whose model does not draw here (no model declared, a file not readable, a 3D document no service
 *   builds) is not drawn, and the layer's state says why. No stand-in shape is drawn in its place.
 *
 * The layer writes what it draws on the host element as `data-flights` (JSON: each run, each aircraft's place in metres,
 * its heading, whether it is drawn and why not, and how high its home is above the loaded ground), which a journey reads.
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import type { RideSubject } from "@commandagi/geo-core/ride-camera";
import type { GroundAt } from "@commandagi/geo-core/kinematics";
import type { DesignRunFrames, FlightRunRow, ModelMesh } from "./host";
import { flightPosesAt, homeInRegion, type FlightAircraft } from "./runFlights";

/** What the layer reads: the host's `designRuns` of the open document. */
export interface FlightSource {
  flights(): Promise<FlightRunRow[]>;
  load(id: string): Promise<DesignRunFrames | null>;
  model(device: string): Promise<{ meshes: ModelMesh[] } | { problem: string }>;
}

/** A run the replay shows at one frame. */
export interface FlightReplay {
  runId: string;
  index: number;
}

const LIST_EVERY_MS = 5_000;
const LIVE_EVERY_MS = 1_000;
const STATS_EVERY_MS = 250;
const TRAIL_COLOUR = 0x40d0ff;

type Model = { state: "loading" } | { state: "drawn"; template: THREE.Group } | { state: "problem"; why: string };
type Drawn = { root: THREE.Group; trail: THREE.Line };
type RunState = { row: FlightRunRow; frames: DesignRunFrames | null; loadedAt: number; loading: boolean };

export interface FlightStats {
  runs: {
    id: string;
    label: string;
    open: boolean;
    replay: boolean;
    frame: number | null;
    frames: number;
    t: number | null;
    aircraft: {
      id: string;
      drawn: boolean;
      why?: string;
      enu?: [number, number, number];
      headingDeg?: number;
      pitchDeg?: number;
      airspeed?: number;
      onGround?: boolean;
      trailPoints?: number;
      /** Its home's height over the ground the viewer has loaded there (m); absent until that ground is loaded. */
      homeAboveGroundM?: number;
    }[];
  }[];
  /** Runs of aircraft whose home is outside the document's frame, and why. */
  outside: { id: string; why: string }[];
  lists: number;
  lastError: string | null;
}

export class FlightLayer {
  readonly group = new THREE.Group();
  private runs = new Map<string, RunState>();
  private models = new Map<string, Model>();
  private drawn = new Map<string, Drawn>();
  private outside: FlightStats["outside"] = [];
  private replay: FlightReplay | null = null;
  private listing = false;
  private nextListAt = 0;
  private lists = 0;
  private lastError: string | null = null;
  private lastStats = -Infinity;
  private disposed = false;
  private readonly subjects = new Map<string, RideSubject>();

  constructor(
    readonly geo: GeoReference,
    private readonly host: HTMLElement,
    private readonly groundAt: GroundAt,
    private readonly source: FlightSource,
  ) {
    this.group.name = "run-flights";
  }

  /** Show one run at one frame (the replay's), or only the live runs. */
  setReplay(replay: FlightReplay | null): void {
    this.replay = replay;
    if (replay && !this.runs.has(replay.runId)) this.nextListAt = 0;
  }

  /** Once a frame: list and read when due, then place every aircraft of every run shown. */
  update(frameNow: number): void {
    const wall = Date.now();
    if (!this.listing && wall >= this.nextListAt) void this.list();
    const shown = new Set<string>();
    const stats: FlightStats["runs"] = [];
    this.subjects.clear();
    for (const r of this.runs.values()) {
      const replay = this.replay?.runId === r.row.id;
      if (!r.row.open && !replay) continue;
      if ((r.row.open || !r.frames) && !r.loading && wall - r.loadedAt >= LIVE_EVERY_MS) void this.read(r);
      const inside = r.row.aircraft.filter((a) => homeInRegion(a.home, this.geo).inside);
      const frames = r.frames?.frames ?? [];
      const index = replay ? Math.min(this.replay!.index, frames.length - 1) : frames.length - 1;
      const at = frames.length ? flightPosesAt(r.frames!.fields, frames, index, inside as FlightAircraft[], this.geo.origin) : null;
      const row: FlightStats["runs"][number] = { id: r.row.id, label: r.row.label, open: r.row.open, replay, frame: at ? index : null, frames: frames.length, t: at?.t ?? null, aircraft: [] };
      for (const a of inside) {
        const key = `${r.row.id}/${a.id}`;
        const pose = at?.poses.find((p) => p.id === a.id);
        const model = a.device ? this.modelOf(a.device) : ({ state: "problem", why: "the scene's entry names no definition" } as Model);
        const ground = this.groundAt(a.home.lat, a.home.lon);
        const homeAboveGroundM = ground === undefined ? undefined : round(homeInRegion(a.home, this.geo).enu[2] - ground, 2);
        if (!pose) {
          row.aircraft.push({ id: a.id, drawn: false, why: at ? "the run's frames carry no pose for it" : "the run has no simulation frames yet", ...(homeAboveGroundM !== undefined ? { homeAboveGroundM } : {}) });
          continue;
        }
        const enu: [number, number, number] = [round(pose.position[0] / 1000, 2), round(pose.position[1] / 1000, 2), round(pose.position[2] / 1000, 2)];
        const facts = { enu, headingDeg: round(pose.headingDeg, 1), pitchDeg: round(pose.pitchDeg, 1), airspeed: round(pose.airspeed, 2), onGround: pose.onGround, trailPoints: pose.trail.length / 3, ...(homeAboveGroundM !== undefined ? { homeAboveGroundM } : {}) };
        if (model.state !== "drawn") {
          row.aircraft.push({ id: a.id, drawn: false, why: model.state === "loading" ? "its model is being read" : model.why, ...facts });
          continue;
        }
        const d = this.drawnFor(key, model.template);
        d.root.position.set(pose.position[0], pose.position[1], pose.position[2]);
        d.root.quaternion.set(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
        d.root.visible = true;
        const g = d.trail.geometry as THREE.BufferGeometry;
        g.setAttribute("position", new THREE.Float32BufferAttribute(pose.trail, 3));
        g.computeBoundingSphere();
        d.trail.visible = pose.trail.length >= 6;
        shown.add(key);
        row.aircraft.push({ id: a.id, drawn: true, ...facts });
        // A run's aircraft is simulated: its line says so and names the run, never live.
        this.subjects.set(`${a.id}@${r.row.id}`, {
          id: `${a.id}@${r.row.id}`, enu, headingDeg: pose.headingDeg, pitchDeg: pose.pitchDeg, sizeM: 2,
          kind: "aircraft", timing: "simulated", source: `run ${r.row.label ?? r.row.id}`,
        });
      }
      stats.push(row);
    }
    for (const [key, d] of this.drawn)
      if (!shown.has(key)) d.root.visible = d.trail.visible = false;
    if (frameNow - this.lastStats >= STATS_EVERY_MS) {
      this.lastStats = frameNow;
      const out: FlightStats = { runs: stats, outside: this.outside, lists: this.lists, lastError: this.lastError };
      this.host.dataset.flights = JSON.stringify(out);
    }
  }

  /** Where each drawn aircraft is (ENU, m): the streamed ground is drawn fine around them, as around a simulated robot. */
  positions(): [number, number, number][] {
    return [...this.subjects.values()].map((s) => [s.enu[0], s.enu[1], s.enu[2]]);
  }

  /** Every aircraft drawn now, for the ride picker. */
  rideables(): RideSubject[] {
    return [...this.subjects.values()];
  }

  /** A drawn aircraft as a ride camera sees it (`<aircraft id>@<run id>`). */
  subject(id: string): RideSubject | undefined {
    return this.subjects.get(id);
  }

  private async list(): Promise<void> {
    this.listing = true;
    try {
      const rows = await this.source.flights();
      if (this.disposed) return;
      // A model that did not draw is asked for again: its file may have arrived since.
      for (const [k, m] of this.models) if (m.state === "problem") this.models.delete(k);
      this.lists++;
      this.lastError = null;
      const outside: FlightStats["outside"] = [];
      const kept = new Set<string>();
      for (const row of rows) {
        const away = row.aircraft.map((a) => homeInRegion(a.home, this.geo)).filter((h) => !h.inside);
        if (away.length === row.aircraft.length) {
          const km = Math.min(...away.map((h) => h.distanceM)) / 1000;
          outside.push({ id: row.id, why: `its aircraft's home is ${km.toFixed(1)} km from the origin, beyond the frame's ${(this.geo.extentM / 1000).toFixed(2)} km` });
          continue;
        }
        kept.add(row.id);
        const was = this.runs.get(row.id);
        if (was) was.row = row;
        else this.runs.set(row.id, { row, frames: null, loadedAt: 0, loading: false });
      }
      for (const id of [...this.runs.keys()]) if (!kept.has(id)) this.runs.delete(id);
      this.outside = outside;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.listing = false;
      this.nextListAt = Date.now() + LIST_EVERY_MS;
    }
  }

  private async read(r: RunState): Promise<void> {
    r.loading = true;
    try {
      const frames = await this.source.load(r.row.id);
      if (!this.disposed && frames) r.frames = frames;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      r.loading = false;
      r.loadedAt = Date.now();
    }
  }

  private modelOf(device: string): Model {
    const known = this.models.get(device);
    if (known) return known;
    const loading: Model = { state: "loading" };
    this.models.set(device, loading);
    void this.source.model(device).then(
      (m) => {
        if (this.disposed) return;
        this.models.set(device, "meshes" in m ? { state: "drawn", template: groupOf(m.meshes) } : { state: "problem", why: m.problem });
      },
      (e: unknown) => this.models.set(device, { state: "problem", why: e instanceof Error ? e.message : String(e) }),
    );
    return loading;
  }

  private drawnFor(key: string, template: THREE.Group): Drawn {
    const was = this.drawn.get(key);
    if (was) return was;
    const trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: TRAIL_COLOUR }));
    trail.name = `trail ${key}`;
    trail.frustumCulled = false;
    // The clone shares the template's geometry and materials: they are disposed once, with the template.
    const root = template.clone();
    root.name = `flight ${key}`;
    this.group.add(root, trail);
    const d = { root, trail };
    this.drawn.set(key, d);
    return d;
  }

  dispose(): void {
    this.disposed = true;
    for (const d of this.drawn.values()) {
      d.trail.geometry.dispose();
      (d.trail.material as THREE.Material).dispose();
    }
    for (const m of this.models.values())
      if (m.state === "drawn")
        m.template.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
          }
        });
    this.drawn.clear();
    this.models.clear();
    this.runs.clear();
    this.group.clear();
    delete this.host.dataset.flights;
  }
}

/** A definition's meshes (mm, its own frame) as one group: the template each drawn aircraft clones. */
function groupOf(meshes: readonly ModelMesh[]): THREE.Group {
  const g = new THREE.Group();
  for (const m of meshes) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(Array.from(m.positions), 3));
    if (m.normals && m.normals.length === m.positions.length) geometry.setAttribute("normal", new THREE.Float32BufferAttribute(Array.from(m.normals), 3));
    else geometry.computeVertexNormals();
    const [r, gr, b] = m.color ?? [0.55, 0.62, 0.67];
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(r!, gr!, b!, THREE.SRGBColorSpace), metalness: 0.1, roughness: 0.6 }));
    if (m.name) mesh.name = m.name;
    g.add(mesh);
  }
  return g;
}

const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;
