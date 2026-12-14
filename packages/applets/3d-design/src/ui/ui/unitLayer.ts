/**
 * A design's units drawn (docs/formats.md § a 3D document's units): each unit's device definition's model, read
 * through the host (`designRuns.model`: its meshes, one per node of its link tree, drawn in the pose the model holds,
 * with its `links` and `channels`), where the design places it (./designUnits). With a run open in the replay its frame
 * moves the units of the file the run is of (the design's own, or a placed scene's). Each unit is posed from its
 * channels' records in the run (world/run-units.js `unitPoseInRun`, the rule a world's view poses its units by): the
 * joint states its unit streams recorded (a driver's or a simulator's), else, in a simulated run, its joints'
 * angles in the simulation's frame (`robot.<unit>.<joint>.q`). `robot.<unit>.root.*` places the model frame (m, from
 * the placement) when the run records it (`scripts/hardware/physics-run.mjs` does; the workbench's engine steps an arm
 * on its base). A unit whose model does not read stands as nothing, and the host element says why (`data-units`).
 * Before this layer the 3D app drew no `<unit>`: TalOS's hall stood empty of its G1 and H1 (2026-11-07).
 */
import * as THREE from "three";
import { linkTransforms } from "@commandagi/world/pose.js";
import { unitPoseInRun, type UnitTrack } from "@commandagi/world/run-units.js";
import { resolveMaterial } from "@commandagi/3d-core/materials";
import type { ModelMesh } from "./host";
import { MAP_SLOTS, underMaps } from "@commandagi/world/surface-maps.js";
import type { BodyMaterial } from "@commandagi/3d-core/materials";
import { mapTexture, projectSurfaceUv, putMap } from "./surfaceMaps";
import { passesLight } from "./drawnMaterials";
import { compose, mul, type DrawnUnit, type Mat4 } from "./designUnits";
import { bodyId, floatingDynamics } from "@commandagi/world/sim-bodies.js";
import { depositFilament, depositFrame, depositionOf } from "@commandagi/world/deposition.js";
import { Deposit, filamentMaterial } from "./depositLayer";
import { FlexGroup, spoolSpinMatrix, type FlexCableDef, type SpoolSpinDef } from "./flexLayer";
import { applyComputerScreenTexture, inferOfficeEra, updateComputerScreenFrame, type AppliedScreenHandle, type ComputerScreenFrameSource } from "./screenDisplay";
import { programTimeline, simulateAt } from "@commandagi/world/twin.js";

/** A definition's link: its node in the model, its parent and the joint that moves it (world/pose.js). */
export interface UnitLink {
  node: string;
  parent?: string;
  joint?: { channel?: string; name: string; [k: string]: unknown };
  [k: string]: unknown;
}
export interface UnitModel {
  meshes: ModelMesh[];
  links?: UnitLink[];
  channels?: unknown[];
  /** The definition's dynamics over its links, when it is a link-tree robot (what maps its simulated angles). */
  dynamics?: unknown;
  /** What the machine makes and with what (`process.print`: the filament a printer's beads are drawn in). */
  process?: unknown;
}
/** What poses a unit: its definition's link tree, channels and dynamics. */
export type UnitDefinition = Omit<UnitModel, "meshes">;
export interface UnitModelSource {
  model(device: string, options?: { scenes?: "all" }): Promise<(UnitModel & { definition?: unknown }) | { problem: string }>;
  /** A file by its ref from the design (a plant station's `.st` program, a G1's walking policy), its bytes, or null when it does not read. */
  read?(ref: string): Promise<Uint8Array | null>;
}
/** A run's frame as recorded: its columns and one row (t in s first), and what the run recorded of each unit. */
export interface UnitFrame {
  fields: readonly string[];
  row: readonly number[];
  /** The placed document the run is of (as `DrawnUnit.scene` names it); none: the open design's own run. */
  scene?: string;
  /** The run's reality: a simulation's frame is read only in a simulated run. */
  reality?: string;
  /** When t = 0 is (ISO): the simulation stream's start, else the run's. */
  started?: string;
  /** Each unit's records by channel, as the run's reality admits them (world/run-units.js `unitTracks`). */
  units?: Record<string, UnitTrack>;
  /** Each plant's recorded events, by its system's id (the run's `operations-<system>` streams, sim-ops.js opsEventsOf). */
  plant?: Record<string, import("@commandagi/world/sim-ops.js").OpsEvent[]>;
  /** The run's first frame (where the run started each body): a unit the run moves by its links' bodies is posed from it. */
  rest?: readonly number[];
  /**
   * Where the design's scene declares a body (`<slot name="scene">`: `at`, m, and `rot`): a unit drawn as a body of its
   * id stands there as placed, so a run that drew its start elsewhere (a seed's move and turn) moves it from there.
   */
  placed?: Record<string, { p: number[]; q: number[] }>;
}

type BodyPose = { p: number[]; q: number[] };
const POSE_COLUMNS = ["x", "y", "z", "qx", "qy", "qz", "qw"] as const;
/**
 * A recorded frame's bodies (`body.<id>.x … qw`, metres, world/sim.js simLayout): each one's pose at the frame's row and
 * where it started (where the design's scene declares it, else at the run's first frame), what `UnitLayer.setLiveBodies`
 * poses a unit's links by in a replay as in Play. None when the frame carries no first frame.
 */
export function frameBodies(frame: UnitFrame): { poseOf: (id: string) => BodyPose | null; startOf: (id: string) => BodyPose | null } | null {
  const rest = frame.rest;
  if (!rest) return null;
  const col = new Map(frame.fields.map((f, i) => [f, i]));
  const read = (row: readonly number[]) => (id: string): BodyPose | null => {
    const at = POSE_COLUMNS.map((k) => col.get(`body.${id}.${k}`));
    if (at.some((i) => i === undefined || !Number.isFinite(row[i!]))) return null;
    const v = at.map((i) => row[i!]!);
    return { p: v.slice(0, 3), q: v.slice(3) };
  };
  const first = read(rest), placed = frame.placed ?? {}, cur = read(frame.row);
  return { poseOf: (id) => cur(id) ?? placed[id] ?? null, startOf: (id) => placed[id] ?? first(id) };
}

type Template = { state: "loading" } | { state: "problem"; why: string } | { state: "ready"; group: THREE.Group; definition: UnitDefinition };
interface Drawn {
  unit: DrawnUnit;
  root: THREE.Group | null;
  /** The meshes of each node of the model. */
  nodes: Map<string, THREE.Mesh[]>;
  /** The colour it is tinted in now (`tint`), or none. */
  tinted?: string | null;
  /** Its state's band on the floor around its footprint (`tint`), or none. */
  halo?: THREE.Mesh | null;
  /**
   * What it has laid down in the run replayed, by G-code channel (./depositLayer): the records it was read from, the
   * link it lies on, and its beads; none for a channel whose records extrude nothing.
   */
  deposits?: Map<string, { records: unknown; node: string; deposit: Deposit | null }>;
  /**
   * A program played on it with no run (`layProgram`): its channel, its moves timed at their commanded feeds, and where
   * its axes are at the time shown. A preview of the program, as the slicing mode's twin is (world/twin.js).
   */
  program?: { channel: string; timeline: ReturnType<typeof programTimeline>; at: number[] | null };
  /** Dynamically bending cables / filament strands / PTFE tubes declared on `dynamics.cables` (./flexLayer). */
  flex?: FlexGroup | null;
  /** Live or era-simulated Computaco computer screen texture on `generic-computer` units (./screenDisplay). */
  screen?: AppliedScreenHandle | null;
}

/** The key a unit's previewed program is held under among its deposits (`layProgram`): no channel has this id. */
const PROGRAM = "\0program";

/** How far a state's band reaches beyond a machine's footprint, and how wide it is (mm). */
const HALO_OUT = 220, HALO_WIDTH = 160;

/**
 * A band on the floor around a footprint (a frame: the footprint grown by HALO_OUT, less the footprint grown by
 * HALO_OUT − HALO_WIDTH), in the state's colour. A marker of a machine's state, like a selection's outline: not a body.
 */
function stateBand(box: THREE.Box3, colour: string): THREE.Mesh {
  const rect = (grow: number, path: THREE.Path) => {
    const x0 = box.min.x - grow, y0 = box.min.y - grow, x1 = box.max.x + grow, y1 = box.max.y + grow;
    path.moveTo(x0, y0);
    path.lineTo(x1, y0);
    path.lineTo(x1, y1);
    path.lineTo(x0, y1);
    path.lineTo(x0, y0);
    return path;
  };
  const shape = rect(HALO_OUT, new THREE.Shape()) as THREE.Shape;
  shape.holes.push(rect(HALO_OUT - HALO_WIDTH, new THREE.Path()));
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.85, depthWrite: false }));
  mesh.position.z = box.min.z + 3;
  mesh.renderOrder = 2;
  mesh.name = "state band";
  return mesh;
}

const m4 = new THREE.Matrix4();

/** A pose from linkTransforms ({ R: rows, p: mm }) as a column-major matrix. */
function fromRp(R: number[][], p: number[]): Mat4 {
  return [R[0]![0]!, R[1]![0]!, R[2]![0]!, 0, R[0]![1]!, R[1]![1]!, R[2]![1]!, 0, R[0]![2]!, R[1]![2]!, R[2]![2]!, 0, p[0]!, p[1]!, p[2]!, 1];
}

/**
 * Each node's matrix of a unit (mm, the design's frame): its placement · the run's recorded base · the links' motion.
 * Without a frame (or one that records nothing of this unit) the model stands as drawn where it is placed; a joint whose
 * channel's state is unknown at the frame's time stays as drawn too (a guess is not a pose).
 */
export function unitNodeMatrices(unit: DrawnUnit, definition: UnitDefinition, frame: UnitFrame | null): Map<string, Mat4> {
  const links = (definition.links ?? []) as UnitLink[];
  let base = unit.matrix;
  let nodes = linkTransforms(links, {}, definition.channels ?? []).nodes;
  if (frame && unit.scene === frame.scene) {
    const col = new Map(frame.fields.map((f, i) => [f, i]));
    const at = (f: string) => {
      const i = col.get(f);
      return i === undefined ? undefined : frame.row[i];
    };
    const t = Date.parse(frame.started ?? new Date(0).toISOString()) + (frame.row[0] ?? 0) * 1000;
    const posed = unitPoseInRun({ unit: { uid: unit.id }, definition, run: { reality: frame.reality }, tracks: frame.units?.[unit.id] ?? null, sim: { fields: frame.fields, row: frame.row }, t }).nodes;
    if (posed) nodes = posed.nodes;
    if (at(`robot.${unit.id}.root.x`) !== undefined) {
      const r = ["x", "y", "z", "qx", "qy", "qz", "qw"].map((c) => at(`robot.${unit.id}.root.${c}`) ?? 0);
      const n = Math.hypot(r[3]!, r[4]!, r[5]!, r[6]!) || 1;
      base = mul(unit.matrix, compose([r[0]! * 1000, r[1]! * 1000, r[2]! * 1000], [r[3]! / n, r[4]! / n, r[5]! / n, r[6]! / n]));
    }
  }
  const out = new Map<string, Mat4>();
  for (const l of links) {
    const m = nodes.get(l.node);
    out.set(l.node, m ? mul(base, fromRp(m.R, m.p)) : base);
  }
  out.set("", base);
  return out;
}

export class UnitLayer {
  readonly group = new THREE.Group();
  /** The machines' state bands (`tint`), one group under `group`, so a band coming or going is not a unit drawn. */
  private readonly bands = new THREE.Group();
  private readonly templates = new Map<string, Template>();
  private readonly drawn = new Map<string, Drawn>();
  private frame: UnitFrame | null = null;
  /** The design's own units a live world draws now (by id): their models here are hidden while it does. */
  private live: ReadonlySet<string> = new Set();
  private disposed = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly source: UnitModelSource,
    /** Told after the units are drawn or moved: the key light's shadow is fitted and drawn again. */
    private readonly changed: () => void = () => {},
  ) {
    this.group.name = "units";
    this.bands.name = "unit states";
    this.group.add(this.bands);
  }

  /**
   * The open design's own units whose definition is a person's (its floating dynamics, on a channel, declare a `look`): the viewport draws
   * each as a skinned, dressed person (./personLayer) and hides its model here. A person's model alone is its bare
   * body, so a worker placed only as a `<unit>` stood as a plain white figure (Factory D's pickers and packers,
   * 2026-11-23).
   */
  personUnits(): DrawnUnit[] {
    return [...this.drawn.values()].flatMap((d) => {
      const t = this.templates.get(d.unit.device);
      return d.unit.scene === undefined && t?.state === "ready" && (floatingDynamics(t.definition) as { look?: unknown } | null)?.look ? [d.unit] : [];
    });
  }

  /** The units to draw: each new one's model is read once per definition; one no longer listed goes. */
  setUnits(units: readonly DrawnUnit[]): void {
    const keep = new Set(units.map((u) => u.key));
    for (const [k, d] of this.drawn)
      if (!keep.has(k)) {
        if (d.root) this.group.remove(d.root);
        if (d.halo) this.bands.remove(d.halo);
        this.dropDeposits(d);
        this.drawn.delete(k);
      }
    for (const u of units) {
      const was = this.drawn.get(u.key);
      if (was && was.unit.device === u.device) was.unit = u;
      else {
        if (was?.root) this.group.remove(was.root);
        if (was?.halo) this.bands.remove(was.halo);
        if (was) this.dropDeposits(was);
        this.drawn.set(u.key, { unit: u, root: null, nodes: new Map() });
      }
      this.templateOf(u.device);
    }
    this.refresh();
  }

  /**
   * Each unit's tint by its key (a placed file's unit by its placement path, `epa/smt/printer`) or its id (a plant's
   * machine by its state, sim/live-ops.ts), null to clear it: its meshes glow in the
   * colour, on materials of its own (a clone shares its template's, which other units of one definition draw with).
   */
  tint(states: ReadonlyMap<string, string | null>): void {
    let changed = false;
    for (const d of this.drawn.values()) {
      const colour = states.get(d.unit.id) ?? null;
      if (!d.root || (colour ?? null) === (d.tinted ?? null)) continue;
      changed = true;
      if (d.halo) {
        this.bands.remove(d.halo);
        d.halo.geometry.dispose();
        (d.halo.material as THREE.Material).dispose();
        d.halo = null;
      }
      const state = colour === null ? null : new THREE.Color(colour);
      d.root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        // what the machine laid down keeps its filament's colour: a state is the machine's
        if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
        const own = (mesh.userData.untinted ??= mesh.material) as THREE.Material;
        if (state === null) {
          if (mesh.material !== own) (mesh.material as THREE.Material).dispose();
          mesh.material = own;
          return;
        }
        if (mesh.material === own) mesh.material = own.clone();
        // Readable on a white machine (most of the library is): the surface takes a share of the state's colour, and
        // glows in it, so it reads in daylight and in a dark studio alike.
        const m = mesh.material as THREE.MeshStandardMaterial, base = (own as THREE.MeshStandardMaterial).color;
        if (m.color && base) m.color.copy(base).lerp(state, 0.45);
        if (m.emissive) {
          m.emissive.copy(state);
          m.emissiveIntensity = 0.6;
        }
      });
      // Its state's band on the floor around it: the colour reads from any angle, over any finish.
      if (state !== null) {
        d.root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(d.root);
        if (!box.isEmpty()) {
          d.halo = stateBand(box, colour!);
          this.bands.add(d.halo);
        }
      }
      d.tinted = colour;
    }
    if (changed) this.changed();
  }

  /**
   * The design's own units a live world draws as its bodies move them (a person, a forklift its policy drives:
   * ./personLayer): each is hidden here while it does, so a unit is drawn once. An empty set shows them all again.
   */
  setLive(ids: ReadonlySet<string>): void {
    this.live = ids;
    for (const d of this.drawn.values()) if (d.root) d.root.visible = !(d.unit.scene === undefined && ids.has(d.unit.id));
    this.changed();
  }

  /** The units a live world drives that no skinned model draws (a vehicle, a machine of bodies, or a joint robot of
   * `scene.robots`: ./personLayer draws the people): a body-driven unit's meshes move by each link's body's turn and
   * shift since the world started; a joint-driven robot's meshes (whose links are stepped by `robot.<id>.<joint>.q` in
   * `liveFrame`) are posed by `unitNodeMatrices` / `unitPoseInRun`, the same rule a replay poses them by. `poseOf` and
   * `startOf` give a body's pose (metres, a quaternion [x, y, z, w]) now and where the world started it; null poses go
   * back to the placed pose.
   */
  setLiveBodies(
    poseOf: ((id: string) => { p: number[]; q: number[] } | null) | null,
    startOf: (id: string) => { p: number[]; q: number[] } | null,
    robots: ReadonlySet<string>,
    liveFrame?: { fields: readonly string[]; row: ArrayLike<number> } | null,
  ): string[] {
    const posed: string[] = [];
    if (!poseOf) {
      this.refresh();
      return posed;
    }
    const pose = (b: { p: number[]; q: number[] }) => compose(b.p.map((v) => v * 1000), b.q);
    const simFrame: UnitFrame | null = liveFrame ? { fields: liveFrame.fields, row: Array.from(liveFrame.row), reality: "simulation" } : null;
    for (const d of this.drawn.values()) {
      if (!robots.has(d.unit.id) || !d.root) continue;
      const t = this.templates.get(d.unit.device);
      if (!t || t.state !== "ready") continue;
      const links = (t.definition.links ?? []) as UnitLink[], root = links.find((l) => !l.parent)?.node;
      const at = unitNodeMatrices(d.unit, t.definition, null), base = at.get("")!;
      const deltaOf = (id: string): Mat4 | null => {
        const now = poseOf(id), start = startOf(id);
        return now && start ? mul(pose(now), rigidInverse(pose(start))) : null;
      };
      const nodeDelta = (node: string | undefined) => (node ? deltaOf(bodyId(d.unit.id, node)) : null);
      // A lowered machine's frame is its body `<unit>-base` (sim-bodies.js lowerMachine), whatever its root node is
      // called; a unit the scene gives one body of its own id (a cart a vehicle carries, a part) moves whole with it.
      const hasChildBody = [...d.nodes.keys()].some((node) => nodeDelta(node) !== null);
      const rootDelta =
        nodeDelta(root) ??
        deltaOf(bodyId(d.unit.id, "base")) ??
        deltaOf(d.unit.id) ??
        (hasChildBody ? ([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as Mat4) : null);
      if (rootDelta) {
        for (const [node, meshes] of d.nodes) {
          const m = m4.fromArray(mul(nodeDelta(node) ?? rootDelta, at.get(node) ?? base));
          for (const mesh of meshes) mesh.matrix.copy(m);
        }
        // what it laid down rides the link it lies on
        for (const held of d.deposits?.values() ?? []) held.deposit?.group.matrix.fromArray(mul(nodeDelta(held.node) ?? rootDelta, at.get(held.node) ?? base));
        d.root.updateMatrixWorld(true);
        posed.push(d.unit.id);
        continue;
      }
      // A robot of `scene.robots` stepped by its joints (`robot.<id>.<joint>.q` in the engine frame): posed by the
      // same `unitNodeMatrices` / `unitPoseInRun` rule a replay uses.
      const prefix = `robot.${d.unit.id}.`;
      if (simFrame && d.unit.scene === undefined && simFrame.fields.some((f) => f.startsWith(prefix))) {
        let jointAt: Map<string, Mat4>;
        try {
          jointAt = unitNodeMatrices(d.unit, t.definition, simFrame);
        } catch {
          continue;
        }
        const jBase = jointAt.get("")!;
        for (const [node, meshes] of d.nodes) {
          const m = m4.fromArray(jointAt.get(node) ?? jBase);
          for (const mesh of meshes) mesh.matrix.copy(m);
        }
        for (const held of d.deposits?.values() ?? []) held.deposit?.group.matrix.fromArray(jointAt.get(held.node) ?? jBase);
        d.root.updateMatrixWorld(true);
        posed.push(d.unit.id);
      }
    }
    // No `changed()`: a frame that moves units is drawn by the render loop as it is. Said every frame, it refit the
    // shadows and the lit view over the moving cart, and the picture washed out to white edges.
    return posed;
  }

  /** The ids of the units drawn here. */
  unitIds(): string[] {
    return [...this.drawn.values()].map((d) => d.unit.id);
  }

  /**
   * Where a live-driven unit's root is drawn now (mm, its root mesh's origin), or one node's (a G1's `pelvis`: its first
   * mesh is a leg's), for a capture's check.
   */
  drawnRoot(unitId: string, node?: string): number[] | null {
    for (const d of this.drawn.values()) {
      if (d.unit.id !== unitId || !d.root?.visible) continue;
      const mesh = (node === undefined ? [...d.nodes.values()][0] : d.nodes.get(node))?.[0];
      if (!mesh) return null;
      const e = mesh.matrix.elements;
      return [e[12]!, e[13]!, e[14]!];
    }
    return null;
  }

  /** The run's frame that poses the design's own units, or null: their placed pose. */
  setFrame(frame: UnitFrame | null): void {
    this.frame = frame;
    this.refresh();
  }

  /**
   * The units' materials, one for each look (its colour and its stated material), shared by every mesh of every model
   * that wears it: a factory's machines wear a few kit materials. A look with maps is drawn in its colour first and
   * waits in `waiting` for them (loadMaps).
   */
  private readonly looks = new Map<string, THREE.MeshStandardMaterial>();
  private waiting: MappedLook[] = [];
  /** Looks whose maps are being read now; the map images being read, and those that wait for a turn (MAP_READS). */
  private mapping = 0;
  private reading = 0;
  private readQueue: (() => void)[] = [];

  private lookOf(m: ModelMesh): THREE.MeshStandardMaterial {
    const key = JSON.stringify([m.color ?? null, m.material ?? null]);
    let mat = this.looks.get(key);
    if (mat) return mat;
    const [r, gr, b] = m.color ?? [0.55, 0.57, 0.6];
    const mAny = m.material as (BodyMaterial & { name?: string; metallic?: number; clearcoat?: number; clearcoatRoughness?: number }) | undefined;
    const matName = typeof mAny?.name === "string" ? mAny.name : "";
    const printerKind = printerMicroKind(matName);
    const isFilamentSpool = matName === "pla-orange-spool";
    const needsPhysical = (typeof mAny?.clearcoat === "number" && mAny.clearcoat > 0.01)
      || isFilamentSpool
      || printerKind === "pei" || printerKind === "nozzle" || printerKind === "silicone";
    mat = needsPhysical
      ? new THREE.MeshPhysicalMaterial({
          color: new THREE.Color().setRGB(r!, gr!, b!, THREE.SRGBColorSpace),
          metalness: isFilamentSpool ? 0 : 0.15,
          roughness: isFilamentSpool ? 0.24 : 0.55,
          clearcoat: isFilamentSpool ? 0.56 : (mAny?.clearcoat ?? 0),
          clearcoatRoughness: isFilamentSpool ? 0.16 : (mAny?.clearcoatRoughness ?? 0.25),
        })
      : new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(r!, gr!, b!, THREE.SRGBColorSpace), metalness: 0.15, roughness: 0.55 });
    if (m.material) {
      const look = resolveMaterial(m.material);
      mat.metalness = typeof mAny?.metalness === "number" ? mAny.metalness : typeof mAny?.metallic === "number" ? mAny.metallic : look.metalness;
      mat.roughness = look.roughness;
      // Clear/translucent unit surfaces (CNC viewing windows, pallet stretch-wrap, lenses, PTFE guide tubes): honor opacity and
      // transmission so glazed doors and PTFE sleeves reveal what sits inside instead of drawing opaque grey.
      const op = Math.min(look.opacity ?? 1, 1 - 0.82 * (look.transmission ?? 0));
      if (op < 0.99) {
        mat.transparent = true;
        mat.opacity = Math.max(0.14, op);
        if (op < 0.75) mat.depthWrite = false;
      }
      // A surface that gives off light (a screen, an LED): a unit's lit screen was drawn dark, its `emissive` unread.
      if (look.emissive) {
        mat.emissive.set(look.emissive);
        mat.emissiveIntensity = look.emissiveIntensity ?? 1;
      }
      if (m.material.maps && this.source.read) this.waiting.push({ material: mat, given: m.material });
    }
    if (printerKind) applyPrinterMicroDetail(mat, printerKind, matName);
    this.looks.set(key, mat);
    return mat;
  }

  /**
   * The looks' maps, read once a model that wears them is drawn (in its colours first), at most MAP_READS images at once
   * so the models still being read are not held up, each image decoded once however many looks and refs name it
   * (./surfaceMaps, by its bytes). A look takes all its maps at once, so it is compiled once. Factory C's 187 units wear
   * their machines' maps 0 s after the last is drawn (55 s cold on a Linux arm64 workstation); read per mesh, as they arrived and with
   * no limit, they made the last unit 30 s later (2026-11-21).
   */
  private loadMaps(): void {
    const read = this.source.read ? (ref: string) => this.source.read!(ref) : null;
    if (!read) return;
    const limited = <T>(f: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const go = () => {
          this.reading++;
          f().then(resolve, reject).finally(() => {
            this.reading--;
            this.readQueue.shift()?.();
          });
        };
        this.reading < MAP_READS ? go() : this.readQueue.push(go);
      });
    const looks = this.waiting;
    this.waiting = [];
    this.mapping += looks.length;
    for (const look of looks) {
      const maps = look.given.maps!;
      const slots = MAP_SLOTS.filter((s) => typeof maps[s.field] === "string");
      void Promise.all(slots.map((s) => limited(() => mapTexture(maps[s.field] as string, read, s.colour)))).then((textures) => {
        if (this.disposed) return;
        const under = underMaps(look.given);
        if (under.color) look.material.color.set(under.color);
        if (under.roughness !== undefined) look.material.roughness = under.roughness;
        if (under.metalness !== undefined) look.material.metalness = under.metalness;
        slots.forEach((s, i) => {
          const t = textures[i];
          if (t) putMap(look.material, s.slot, t);
        });
      }).finally(() => {
        this.mapping--;
        if (!this.disposed) this.refresh();
      });
    }
  }

  private templateOf(device: string): Template {
    const known = this.templates.get(device);
    if (known) return known;
    const loading: Template = { state: "loading" };
    this.templates.set(device, loading);
    void this.source.model(device).then(
      (m) => {
        if (this.disposed) return;
        this.templates.set(device, "meshes" in m ? { state: "ready", group: templateGroup(m.meshes, (mesh) => this.lookOf(mesh)), definition: { links: m.links ?? [], channels: m.channels ?? [], ...(m.dynamics !== undefined ? { dynamics: m.dynamics } : {}), ...(m.process !== undefined ? { process: m.process } : {}) } } : { state: "problem", why: m.problem });
        this.refresh();
      },
      (e: unknown) => {
        this.templates.set(device, { state: "problem", why: e instanceof Error ? e.message : String(e) });
        this.refresh();
      },
    );
    return loading;
  }

  /** Every unit whose model is read: drawn, and posed. */
  private refresh(): void {
    if (this.disposed) return;
    const problems: Record<string, string> = {};
    let drawn = 0, loading = 0;
    for (const d of this.drawn.values()) {
      const t = this.templates.get(d.unit.device);
      if (!t || t.state === "loading") {
        loading++;
        continue;
      }
      if (t.state === "problem") {
        problems[d.unit.key] = t.why;
        continue;
      }
      if (!d.root) {
        // The clone shares the template's geometries and materials: they are disposed once, with the template.
        d.root = t.group.clone();
        d.root.name = `unit ${d.unit.key}`;
        d.root.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.matrixAutoUpdate = false;
          const list = d.nodes.get(mesh.name) ?? [];
          list.push(mesh);
          d.nodes.set(mesh.name, list);
        });
        const cables = (t.definition.dynamics as { cables?: FlexCableDef[] } | undefined)?.cables;
        if (Array.isArray(cables) && cables.length) {
          d.flex = new FlexGroup(cables);
          d.root.add(d.flex.group);
        }
        if (/generic-computer/i.test(d.unit.device)) {
          d.screen = applyComputerScreenTexture(d.root, {
            era: inferOfficeEra(d.unit.scene ?? d.unit.key),
            role: d.unit.id,
          });
        }
        this.group.add(d.root);
      }
      d.root.visible = !(d.unit.scene === undefined && this.live.has(d.unit.id));
      let at: Map<string, Mat4>;
      try {
        at = unitNodeMatrices(d.unit, t.definition, this.frame ?? programFrame(d));
      } catch (e) {
        // A run whose angles its definition cannot map (no chain or link tree reads) leaves the unit as drawn, and says why.
        problems[d.unit.key] = e instanceof Error ? e.message : String(e);
        at = unitNodeMatrices(d.unit, t.definition, null);
      }
      const base = at.get("")!;
      const why = this.lay(d, t.definition);
      if (why) problems[d.unit.key] = why;
      let fedMm = 0;
      for (const held of d.deposits?.values() ?? []) {
        held.deposit?.group.matrix.fromArray(at.get(held.node) ?? base);
        if (held.deposit) fedMm = Math.max(fedMm, held.deposit.fedMm());
      }
      const spin = (t.definition.dynamics as { spoolSpin?: SpoolSpinDef } | undefined)?.spoolSpin;
      const spinMats = spin ? new Set(spin.materials) : null;
      for (const [node, meshes] of d.nodes) {
        const nodeMat = at.get(node) ?? base;
        for (const mesh of meshes) {
          if (spin && spinMats && node === spin.node && spinMats.has(String(mesh.userData.materialName ?? ""))) {
            spoolSpinMatrix(nodeMat, spin, fedMm, mesh.matrix);
          } else {
            mesh.matrix.copy(m4.fromArray(nodeMat));
          }
        }
      }
      if (d.flex) d.flex.update(at, base, fedMm);
      d.root.updateMatrixWorld(true);
      drawn++;
    }
    // A run that moves a unit by its links' bodies (a G1 of bodies, a lowered machine): posed by the one rule Play's
    // frames pose it by (setLiveBodies), from the replayed frame and the run's first.
    const bodies = this.frame ? frameBodies(this.frame) : null;
    let bodyPosed: string[] = [];
    if (bodies && drawn) {
      const scene = this.frame!.scene;
      bodyPosed = this.setLiveBodies(bodies.poseOf, bodies.startOf, new Set([...this.drawn.values()].filter((d) => d.unit.scene === scene).map((d) => d.unit.id)));
    }
    // The looks of the models drawn so far: their maps are read now, a few at a time (loadMaps).
    if (drawn && this.waiting.length) {
      this.loadMaps();
    }
    this.host.dataset.units = JSON.stringify({ drawn, loading, maps: this.waiting.length + this.mapping, posedByRun: !!this.frame, bodyPosed, problems });
    // What the units have laid down at this frame, for a capture and a check: beads there are, beads laid, draws, triangles.
    const laid = this.depositStats();
    if (laid.units) this.host.dataset.deposit = JSON.stringify(laid);
    else delete this.host.dataset.deposit;
    if (drawn) this.changed();
  }

  /**
   * What a unit has laid down at the replayed frame (docs/devices.md § what a printer lays down): for each of its
   * G-code channels with records in the run, the beads of those records (read once for a run: world/deposition.js),
   * as many as the frame's time has laid. No frame, or a run of another file: nothing. → why a channel's beads cannot
   * be placed on the model, when its link tree does not say where its G-code lands.
   */
  private lay(d: Drawn, definition: UnitDefinition): string | null {
    const frame = this.frame && d.unit.scene === this.frame.scene ? this.frame : null, tracks = frame?.units?.[d.unit.id];
    const wanted = new Map<string, unknown>();
    if (tracks)
      for (const c of (definition.channels ?? []) as { id?: string; format?: string }[])
        if (c?.id && (c.format === "gcode-chat" || c.format === "print-job") && tracks[c.id]?.length) wanted.set(c.id, tracks[c.id]);
    for (const [c, held] of d.deposits ?? [])
      if (c !== PROGRAM && wanted.get(c) !== held.records) {
        if (held.deposit) d.root?.remove(held.deposit.group);
        held.deposit?.dispose();
        d.deposits!.delete(c);
      }
    let why: string | null = null;
    for (const [c, records] of wanted) {
      if (d.deposits?.has(c)) continue;
      const filament = depositFilament(definition), dep = depositionOf({ records: records as never }, { filament_mm: filament.diameter_mm });
      const at = dep.count ? depositFrame(definition, c) : null;
      if (at && "problem" in at) why = `${c}: its beads are not drawn: ${at.problem}`;
      const deposit = at && !("problem" in at) ? new Deposit(dep, at, filamentMaterial(filament.colour)) : null;
      if (deposit) d.root!.add(deposit.group);
      (d.deposits ??= new Map()).set(c, { records, node: at && !("problem" in at) ? at.node : "", deposit });
    }
    if (frame && d.deposits?.size) {
      const t = Date.parse(frame.started ?? new Date(0).toISOString()) + (frame.row[0] ?? 0) * 1000;
      for (const [c, held] of d.deposits) if (c !== PROGRAM) held.deposit?.setTime(t);
    }
    return why;
  }

  /**
   * A program played on a unit with no run: what the program would lay down on its first G-code channel as far as
   * `seconds` into it at its commanded feeds (all of it when not said), its axes where the program has them then. A
   * preview of the program (world/twin.js: the simulation source), never a record of a print; null takes it away, and
   * `undefined` keeps the program it has and moves its time. → the beads there are, or why they cannot be placed.
   */
  layProgram(unitId: string, program: string | null | undefined, seconds?: number): { beads: number; laid: number } | { problem: string } {
    const d = [...this.drawn.values()].find((d) => d.unit.id === unitId), t = d ? this.templates.get(d.unit.device) : undefined;
    if (!d?.root || !t || t.state !== "ready") return { problem: `the unit ${unitId} is not drawn` };
    const was = d.deposits?.get(PROGRAM);
    if (program === undefined) {
      if (!was) return { problem: `the unit ${unitId} has no program` };
      program = was.records as string;
    }
    if (was && was.records !== program) {
      if (was.deposit) d.root.remove(was.deposit.group);
      was.deposit?.dispose();
      d.deposits!.delete(PROGRAM);
    }
    if (program === null) {
      d.program = undefined;
      this.refresh();
      return { beads: 0, laid: 0 };
    }
    let held = d.deposits?.get(PROGRAM);
    if (!held) {
      const channel = ((t.definition.channels ?? []) as { id?: string; format?: string; rapidMmPerMin?: number }[]).find((c) => c?.id && (c.format === "gcode-chat" || c.format === "print-job"));
      const at = channel ? depositFrame(t.definition, channel.id) : { problem: "the definition has no G-code channel" };
      if ("problem" in at) return at;
      const filament = depositFilament(t.definition);
      const rapid = channel!.rapidMmPerMin ? { rapidMmPerMin: channel!.rapidMmPerMin } : {};
      // One program on several units (a print farm's job) is read once: the units of one definition share its reading.
      const key = JSON.stringify([d.unit.device, rapid, filament.diameter_mm]);
      if (this.read?.program !== program || this.read.key !== key) this.read = { program, key, dep: depositionOf({ program, ...rapid }, { filament_mm: filament.diameter_mm }), timeline: programTimeline(program, rapid) };
      const dep = this.read.dep;
      d.program = { channel: channel!.id!, timeline: this.read.timeline, at: null };
      held = { records: program, node: at.node, deposit: new Deposit(dep, at, filamentMaterial(filament.colour)) };
      d.root.add(held.deposit!.group);
      (d.deposits ??= new Map()).set(PROGRAM, held);
    }
    held.deposit!.setTime(seconds === undefined ? Infinity : seconds * 1000);
    if (d.program) d.program.at = seconds === undefined ? null : (simulateAt(d.program.timeline, seconds)?.at ?? null);
    this.refresh();
    const s = held.deposit!.stats();
    return { beads: s.beads, laid: s.laid };
  }

  /** The last program played (`layProgram`), as read: its beads and its timeline. */
  private read: { program: string; key: string; dep: ReturnType<typeof depositionOf>; timeline: ReturnType<typeof programTimeline> } | null = null;

  private dropDeposits(d: Drawn): void {
    for (const held of d.deposits?.values() ?? []) {
      if (held.deposit) d.root?.remove(held.deposit.group);
      held.deposit?.dispose();
    }
    d.deposits = undefined;
    if (d.flex) {
      d.root?.remove(d.flex.group);
      d.flex.dispose();
      d.flex = null;
    }
    if (d.screen) {
      d.screen.dispose();
      d.screen = null;
    }
  }

  /** Push a live Computaco `computer-use` screenshot frame onto a `generic-computer` unit's 3D monitor mesh. */
  setComputerScreenFrame(unitKeyOrId: string, frame: ComputerScreenFrameSource): boolean {
    const d = this.drawn.get(unitKeyOrId) ?? [...this.drawn.values()].find((x) => x.unit.id === unitKeyOrId);
    if (!d?.root) return false;
    updateComputerScreenFrame(d.root, frame);
    this.changed();
    return true;
  }

  /** What every unit has laid down at the replayed frame, summed. */
  depositStats(): { units: number; beads: number; laid: number; batches: number; far: number; triangles: number } {
    const out = { units: 0, beads: 0, laid: 0, batches: 0, far: 0, triangles: 0 };
    for (const d of this.drawn.values())
      for (const held of d.deposits?.values() ?? []) {
        if (!held.deposit) continue;
        const s = held.deposit.stats();
        out.units++;
        out.beads += s.beads;
        out.laid += s.laid;
        out.batches += s.batches;
        out.far += s.far;
        out.triangles += s.triangles;
      }
    return out;
  }

  dispose(): void {
    this.disposed = true;
    for (const t of this.templates.values())
      if (t.state === "ready")
        t.group.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        });
    for (const d of this.drawn.values()) this.dropDeposits(d);
    this.templates.clear();
    this.drawn.clear();
    this.group.clear();
    delete this.host.dataset.units;
    delete this.host.dataset.deposit;
  }
}

/**
 * The frame that poses a unit by the program played on it (`layProgram`): one state of its channel, the axes where the
 * program has them, read as a simulated run's record is. None when no program is played on it or its time is not said.
 */
function programFrame(d: Drawn): UnitFrame | null {
  if (!d.program?.at) return null;
  const [x, y, z] = d.program.at, started = new Date(0).toISOString();
  return { fields: ["t"], row: [0], reality: "simulation", started, units: { [d.unit.id]: { [d.program.channel]: [{ t: started, src: "sim", kind: "state", status: "run", values: { x: x!, y: y!, z: z! } }] } } };
}

/** A definition's meshes (mm, its own frame, as drawn) as one group: the template each unit of it clones. */
/** A unit's look waiting for its maps (UnitLayer.loadMaps): its material, drawn in its colour until they arrive. */
interface MappedLook {
  material: THREE.MeshStandardMaterial;
  given: BodyMaterial;
}

/** The most map images read and decoded at once while a factory's maps arrive: the page draws on meanwhile. */
const MAP_READS = 8;

/**
 * A model's meshes as a group of three.js meshes, drawn with `lookOf`'s materials (shared by every mesh of one look,
 * across every unit's model). A mesh whose look has maps carries the coordinates they repeat over.
 */
function templateGroup(meshes: readonly ModelMesh[], lookOf: (m: ModelMesh) => THREE.MeshStandardMaterial): THREE.Group {
  const g = new THREE.Group();
  // The model's arrays as they are (typed): a copy through a JS array held a factory's machines twice while they arrived.
  const f32 = (a: ArrayLike<number>) => (a instanceof Float32Array ? a : Float32Array.from(a));
  for (const m of meshes) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(f32(m.positions), 3));
    if (m.normals && m.normals.length === m.positions.length) geometry.setAttribute("normal", new THREE.BufferAttribute(f32(m.normals), 3));
    else geometry.computeVertexNormals();
    if (m.material?.maps) projectSurfaceUv(geometry, m.material.maps.size as [number, number] | undefined);
    const mat = lookOf(m);
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = m.name ?? "";
    mesh.userData.materialName = (m.material as { name?: string } | undefined)?.name ?? "";
    mesh.castShadow = !passesLight(mat);
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  return g;
}

/** The inverse of a rigid transform (a turn and a shift, column-major): its turn transposed, its shift turned back. */
function rigidInverse(a: Mat4): Mat4 {
  const r = [a[0]!, a[1]!, a[2]!, a[4]!, a[5]!, a[6]!, a[8]!, a[9]!, a[10]!], t = [a[12]!, a[13]!, a[14]!];
  // Column-major: column c is (a[4c], a[4c+1], a[4c+2]); the transpose's column c is the original's row c.
  const o: Mat4 = [r[0]!, r[3]!, r[6]!, 0, r[1]!, r[4]!, r[7]!, 0, r[2]!, r[5]!, r[8]!, 0, 0, 0, 0, 1];
  o[12] = -(o[0]! * t[0]! + o[4]! * t[1]! + o[8]! * t[2]!);
  o[13] = -(o[1]! * t[0]! + o[5]! * t[1]! + o[9]! * t[2]!);
  o[14] = -(o[2]! * t[0]! + o[6]! * t[1]! + o[10]! * t[2]!);
  return o;
}

type PrinterMicroKind = "pei" | "peiSmudge" | "nozzle" | "silicone" | "anodized" | "shroudPrinted" | "shroudMolded" | "machined";

const PRINTER_ANODIZED = new Set([
  "base-mat", "frame_side_rails-mat", "frame_cross_rails-mat", "frame_uprights-mat", "frame_top_bar-mat",
  "x_beam-mat", "y_carriage_plate-mat", "toolhead_plate-mat", "z_gantry_plates-mat", "motor_mounts-mat",
]);
const PRINTER_SHROUD_PRINTED = new Set(["toolhead_extruder-mat", "toolhead_fan_duct-mat"]);
const PRINTER_SHROUD_MOLDED = new Set([
  "toolhead_fan_4010-mat", "toolhead_blower_5015-mat", "spool_holder-mat", "spool-pc", "lcd_housing-mat", "electronics_box-mat",
  "frame_end_caps-mat", "y_tensioner-mat", "x_tensioner-mat", "x_drag_chain-mat",
]);
const PRINTER_MACHINED = new Set([
  "bed_heater_plate-mat", "toolhead_heatsink-mat", "toolhead_extruder_motor_cap-mat", "stepper_endcaps-mat",
  "toolhead_mgn_block-mat", "bed_thumbwheels-mat", "y_tensioner_knob-mat", "x_tensioner_knob-mat", "lcd_knob-mat",
]);

function printerMicroKind(name: string): PrinterMicroKind | null {
  if (!name) return null;
  if (name === "pei-gold") return "pei";
  if (name === "pei-smudge") return "peiSmudge";
  if (name === "x_carriage-mat") return "nozzle";
  if (name === "toolhead_silicone_sock-mat") return "silicone";
  if (PRINTER_ANODIZED.has(name)) return "anodized";
  if (PRINTER_SHROUD_PRINTED.has(name)) return "shroudPrinted";
  if (PRINTER_SHROUD_MOLDED.has(name)) return "shroudMolded";
  if (PRINTER_MACHINED.has(name)) return "machined";
  return null;
}

const PRINTER_GLSL_COMMON = /* glsl */ `
float prHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 prHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float prNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(prHash12(i), prHash12(i + vec2(1.0, 0.0)), u.x),
    mix(prHash12(i + vec2(0.0, 1.0)), prHash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float prFbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * prNoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(11.3, 27.9);
    a *= 0.5;
  }
  return s;
}
// 2D Worley returning (offset_to_feature.xy, F1 distance) and cell id
vec3 prWorley(vec2 p, out vec2 cellId) {
  vec2 i = floor(p), f = fract(p);
  float dMin = 9.0;
  vec2 bestR = vec2(0.0);
  cellId = i;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 r = g + prHash22(i + g) - f;
      float d = dot(r, r);
      if (d < dMin) {
        dMin = d;
        bestR = r;
        cellId = i + g;
      }
    }
  }
  return vec3(bestR, sqrt(dMin));
}
// Kaplanyan specular AA: keeps sub-pixel micro-facet glints smooth without strobing
float prSpecAA(vec3 n, float r) {
  vec3 dn = fwidth(n);
  return sqrt(clamp(r * r + min(0.5 * dot(dn, dn), 0.16), 0.0, 1.0));
}
// Scattered Poisson dust specks returning (coverage, dome_dx, dome_dy)
vec3 prDustSpecks(vec2 p, float cellMm, float chance, float minR, float maxR, float seed) {
  vec2 q = p / cellMm;
  vec2 i = floor(q), f = fract(q);
  float cov = 0.0;
  vec2 grad = vec2(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cid = i + g + vec2(seed * 17.3, seed * 31.1);
      float prob = prHash12(cid * 1.13);
      if (prob > chance) continue;
      vec2 center = g + 0.15 + 0.7 * prHash22(cid * 2.31);
      vec2 d = (f - center) * cellMm;
      float rad = mix(minR, maxR, prHash12(cid * 3.97));
      float dist = length(d);
      float fw = max(length(fwidth(p)) * 0.65, 0.025);
      float m = 1.0 - smoothstep(rad - fw, rad + fw, dist);
      // Area-coverage preservation when speck is sub-pixel so distant dust fades naturally
      float areaFade = clamp((rad * rad) / max(fw * fw, rad * rad), 0.25, 1.0);
      float w = m * areaFade;
      if (w > cov) {
        cov = w;
        grad = (dist > 1e-4) ? (-d / max(rad, 0.04)) * w : vec2(0.0);
      }
    }
  }
  return vec3(cov, grad);
}
// Irregular clustered micro-dust flakes (ragged fBm-warped edges, power-law sizes — never uniform polka dots!)
vec3 prDustFlakes(vec2 p, float cellMm, float chance, float minR, float maxR, float seed) {
  vec2 q = p / cellMm, i = floor(q), f = fract(q);
  float fw = max(length(fwidth(p)) * 0.65, 0.012);
  float cov = 0.0;
  vec2 grad = vec2(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cid = i + g + vec2(seed * 17.3, seed * 31.1);
      if (prHash12(cid * 1.13) > chance) continue;
      vec2 d = (f - (g + 0.15 + 0.7 * prHash22(cid * 2.31))) * cellMm;
      float rad = mix(minR, maxR, pow(prHash12(cid * 3.97), 2.5));
      float a = prHash12(cid * 7.7) * 6.283185;
      vec2 cs = vec2(cos(a), sin(a));
      d = vec2(dot(d, cs), dot(d, vec2(-cs.y, cs.x))) / vec2(1.0, mix(0.45, 0.9, prHash12(cid * 5.1)));
      d += (vec2(prNoise(p / max(rad, 0.015) * 0.9 + cid), prNoise(p / max(rad, 0.015) * 0.9 + cid + 11.0)) - 0.5) * rad * 0.9;
      float dist = length(d);
      float w = (1.0 - smoothstep(rad * 0.25, rad + fw, dist))
              * mix(0.18, 0.55, prHash12(cid * 9.3))
              * clamp((rad * rad) / max(fw * fw, rad * rad), 0.2, 1.0);
      if (w > cov) {
        cov = w;
        grad = (dist > 1e-4) ? (-d / max(rad, 0.02)) * w * 0.5 : vec2(0.0);
      }
    }
  }
  return vec3(cov * smoothstep(0.30, 0.70, prFbm(p * 0.05 + vec2(seed))), grad);
}
// Fine curved lint hairs on upward surfaces
float prLintFibers(vec2 p, float cellMm, float chance) {
  vec2 q = p / cellMm;
  vec2 i = floor(q), f = fract(q);
  float hit = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cid = i + g;
      if (prHash12(cid * 4.71 + vec2(9.2, 1.7)) > chance) continue;
      vec2 o = g + 0.2 + 0.6 * prHash22(cid * 2.17);
      float ang = prHash12(cid * 6.31) * 6.283185;
      vec2 dir = vec2(cos(ang), sin(ang));
      vec2 nrm = vec2(-dir.y, dir.x);
      vec2 rel = (f - o) * cellMm;
      float halfL = mix(1.0, 2.8, prHash12(cid * 8.19));
      float u = clamp(dot(rel, dir), -halfL, halfL);
      float curve = (prHash12(cid * 5.43) - 0.5) * 0.9 * (u * u) / max(halfL * halfL, 1.0);
      float dist = length(rel - dir * u - nrm * curve);
      float fw = max(length(fwidth(p)) * 0.55, 0.014);
      hit = max(hit, 1.0 - smoothstep(0.012, 0.012 + fw, dist));
    }
  }
  return hit;
}
`;

const PRINTER_VERT_INJECT_PARS = /* glsl */ `
varying vec3 vPrLocalPos;
varying vec3 vPrLocalNorm;
varying vec3 vPrBasisX;
varying vec3 vPrBasisY;
varying vec3 vPrBasisZ;
`;

const PRINTER_VERT_INJECT_BODY = /* glsl */ `
vPrLocalPos = transformed;
vPrLocalNorm = normalize(objectNormal);
vPrBasisX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
vPrBasisY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
vPrBasisZ = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
`;

function applyPrinterMicroDetail(mat: THREE.MeshStandardMaterial, kind: PrinterMicroKind, matName: string): void {
  if (kind === "peiSmudge") {
    // Seamless IPA wipes, glue-stick haze & tab fingerprints now live directly in the high-res PEI shader
    mat.transparent = true;
    mat.opacity = 0;
    mat.depthWrite = false;
    return;
  }

  if (kind === "pei") {
    const pmat = mat as THREE.MeshPhysicalMaterial;
    // Metallic-gold mica powder-coated PEI spring steel: crisp pebble-grain micro-relief & oblique gold sparkle!
    pmat.color.set("#c99632");
    pmat.metalness = 0.42;
    pmat.roughness = 0.40;
    pmat.ior = 1.66;
    pmat.specularColor = new THREE.Color("#ffe09a");
    pmat.specularIntensity = 1.0;
    pmat.clearcoat = 0.08;
    pmat.clearcoatRoughness = 0.20;
    pmat.customProgramCacheKey = () => "printer-pei-v2";
    pmat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          // Bed-centered XY in mm: main 235x235 sheet is [-117.5..117.5], front grab tabs extend to y=-128.5
          vec2 peiP = vPrLocalPos.xy - vec2(-4.25, -4.5);
          float peiTop = smoothstep(0.60, 0.92, vPrLocalNorm.z);
          float peiPx = length(fwidth(peiP));
          // 1. Two-octave powder-coat PEI pebble grain (0.48 mm macro pebble + 0.16 mm sparkling mica crystals)
          vec2 peiIdA, peiIdB;
          vec3 peiWA = prWorley(peiP / 0.48, peiIdA);
          vec3 peiWB = prWorley(peiP / 0.16, peiIdB);
          float peiFadeA = 1.0 - smoothstep(0.32, 1.25, peiPx);
          float peiFadeB = 1.0 - smoothstep(0.09, 0.42, peiPx);
          float peiRndA = prHash12(peiIdA * 1.73 + vec2(3.1, 7.4));
          float peiRndB = prHash12(peiIdB * 2.19 + vec2(5.7, 1.3));
          float peiSparkle = step(0.86, peiRndB) * peiFadeB + step(0.90, peiRndA) * 0.72 * peiFadeA;
          // Per-grain warm amber/gold value & subtle hue modulation + metallic mica brightness
          float peiGrainVal = 1.0 + (peiRndA - 0.5) * 0.14 * peiFadeA + (peiRndB - 0.5) * 0.10 * peiFadeB + 0.08 * clamp(peiSparkle, 0.0, 1.0);
          vec3 peiTint = mix(vec3(0.95, 0.90, 0.84), vec3(1.07, 1.03, 0.96), peiRndA);
          // 2. Crisp subtle silkscreen build-plate grid (10 mm minor, 50 mm major, 220x220 mm border, 5 mm edge ticks)
          float peiInBuild = step(abs(peiP.x), 110.0) * step(abs(peiP.y), 110.0);
          float peiLineFw = max(peiPx * 0.60, 0.02);
          vec2 peiMod10 = abs(fract((peiP + 5.0) / 10.0) - 0.5) * 10.0;
          float peiGrid10 = (1.0 - smoothstep(0.08, 0.08 + peiLineFw, min(peiMod10.x, peiMod10.y))) * peiInBuild * 0.22;
          vec2 peiMod50 = abs(fract((peiP + 25.0) / 50.0) - 0.5) * 50.0;
          float peiGrid50 = (1.0 - smoothstep(0.16, 0.16 + peiLineFw, min(peiMod50.x, peiMod50.y))) * peiInBuild * 0.42;
          float peiEdgeD = abs(max(abs(peiP.x), abs(peiP.y)) - 110.0);
          float peiBorder = (1.0 - smoothstep(0.32, 0.32 + peiLineFw, peiEdgeD)) * 0.58;
          // 5 mm perimeter alignment tick marks along the 220 mm border
          vec2 peiMod5 = abs(fract((peiP + 2.5) / 5.0) - 0.5) * 5.0;
          float peiNearBorderX = step(abs(abs(peiP.y) - 110.0), 2.2) * step(abs(peiP.x), 110.0);
          float peiNearBorderY = step(abs(abs(peiP.x) - 110.0), 2.2) * step(abs(peiP.y), 110.0);
          float peiTicks = max(
            (1.0 - smoothstep(0.10, 0.10 + peiLineFw, peiMod5.x)) * peiNearBorderX,
            (1.0 - smoothstep(0.10, 0.10 + peiLineFw, peiMod5.y)) * peiNearBorderY
          ) * 0.38;
          float peiInk = clamp(max(max(peiGrid10, peiGrid50), max(peiBorder, peiTicks)), 0.0, 0.65) * peiTop;
          // 3. Organic IPA cloth wipe arcs across the PEI sheet
          float peiArc1 = sin(length(peiP - vec2(-165.0, -145.0)) * 1.45 + 2.4 * prFbm(peiP * 0.045));
          float peiArc2 = sin(length(peiP - vec2(175.0, -120.0)) * 1.15 + 2.1 * prFbm(peiP * 0.038 + 5.0));
          float peiWipe = (0.55 * peiArc1 + 0.45 * peiArc2) * (0.35 + 0.65 * prFbm(peiP * 0.025 + vec2(2.3, 8.1))) * peiTop;
          // 4. Central PVA glue-stick haze in print zone (organic feathered matte patch broken up by fBm)
          float peiGlueDist = length((peiP - vec2(-4.0, -2.0)) / vec2(60.0, 46.0));
          float peiGlueNoise = prFbm(peiP * 0.075 + vec2(4.2, 9.7));
          float peiGlue = (1.0 - smoothstep(0.55, 1.22, peiGlueDist + (peiGlueNoise - 0.5) * 0.55)) * smoothstep(0.28, 0.75, peiGlueNoise) * peiTop;
          // 5. Metal putty-scraper micro-scratches (front-to-back burnished micro-grooves near center)
          float peiScratch = 0.0;
          vec2 peiScratchGrad = vec2(0.0);
          float peiCenterWt = 1.0 - smoothstep(25.0, 108.0, length(peiP));
          if (peiTop > 0.1 && peiCenterWt > 0.01) {
            vec2 sq = peiP / 11.0;
            vec2 si = floor(sq), sf = fract(sq);
            for (int sy = -1; sy <= 1; sy++) {
              for (int sx = -1; sx <= 1; sx++) {
                vec2 sg = vec2(float(sx), float(sy));
                vec2 scid = si + sg;
                if (prHash12(scid * 3.17 + vec2(12.4, 5.1)) > 0.24 * peiCenterWt) continue;
                vec2 so = sg + 0.15 + 0.7 * prHash22(scid * 5.23);
                float sang = 1.5708 + (prHash12(scid * 7.89) - 0.5) * 0.55;
                vec2 sdir = vec2(cos(sang), sin(sang));
                vec2 snrm = vec2(-sdir.y, sdir.x);
                vec2 srel = (sf - so) * 11.0;
                float slen = mix(2.8, 7.5, prHash12(scid * 2.91));
                float su = clamp(dot(srel, sdir), -slen * 0.5, slen * 0.5);
                float sv = dot(srel - sdir * su, snrm);
                float sfw = max(peiPx * 0.55, 0.025);
                float sm = 1.0 - smoothstep(0.025, 0.025 + sfw, abs(sv));
                if (sm > peiScratch) {
                  peiScratch = sm;
                  peiScratchGrad = snrm * sign(sv) * sm;
                }
              }
            }
          }
          // 6. Front grab-tab & front-edge handling finger-oil smudges
          float peiOil1 = 1.0 - smoothstep(6.0, 21.0, length((peiP - vec2(-47.0, -121.0)) * vec2(1.0, 1.15)));
          float peiOil2 = 1.0 - smoothstep(6.0, 22.0, length((peiP - vec2(46.0, -121.0)) * vec2(1.0, 1.15)));
          float peiOil3 = 1.0 - smoothstep(7.0, 23.0, length((peiP - vec2(16.0, -104.0)) * vec2(1.1, 0.9)));
          float peiOilBase = clamp(peiOil1 + peiOil2 + 0.85 * peiOil3, 0.0, 1.0) * peiTop;
          float peiRidge = 0.5 + 0.5 * sin(length(peiP - vec2(46.0, -121.0)) * 11.5 + 3.2 * prFbm(peiP * 0.45));
          float peiOil = peiOilBase * (0.45 + 0.55 * peiRidge);
          // 7. Natural clustered ragged micro-dust flakes + delicate lint hairs (never polka dots!)
          vec3 peiDustA = prDustFlakes(peiP, 7.5, 0.18, 0.03, 0.16, 1.0);
          vec3 peiDustB = prDustFlakes(peiP + vec2(3.7, 1.9), 3.4, 0.12, 0.02, 0.07, 2.0);
          float peiLint = prLintFibers(peiP + vec2(14.0, -7.0), 26.0, 0.14);
          // Faint dusty patina in outer unused corners of PEI bed
          float peiEdgeDust = smoothstep(72.0, 122.0, length(peiP)) * smoothstep(0.42, 0.84, prFbm(peiP * 0.045 + vec2(6.1, 2.4))) * 0.14;
          float peiDust = clamp(max(max(peiDustA.x, peiDustB.x * 0.85), peiLint * 0.30) + peiEdgeDust, 0.0, 1.0) * peiTop;
          vec2 peiDustGrad = (peiDustA.x >= peiDustB.x ? peiDustA.yz : peiDustB.yz) * peiTop;
          // 8. Stray terracotta-orange filament purge blobs & thin wisps near front-left prime line
          float peiPurgeZone = (1.0 - smoothstep(-94.0, -72.0, peiP.x)) * step(-114.0, peiP.x)
                             * step(-112.0, peiP.y) * (1.0 - smoothstep(68.0, 96.0, peiP.y)) * peiTop;
          vec3 peiPurgeDots = prDustSpecks(peiP + vec2(1.3, 4.1), 9.0, 0.40, 0.15, 0.46, 7.0);
          float peiPurgeWisp = prLintFibers(peiP * vec2(1.3, 0.7) + vec2(5.0, 2.0), 16.0, 0.45);
          float peiPurge = clamp(max(peiPurgeDots.x, peiPurgeWisp * 0.85), 0.0, 1.0) * peiPurgeZone;
          // Combine base PEI albedo with all surface layers
          vec3 peiCol = diffuseColor.rgb * peiGrainVal * peiTint;
          peiCol *= (1.0 - 0.04 * peiWipe);
          peiCol = mix(peiCol, vec3(0.11, 0.055, 0.012), peiInk * 0.50);
          peiCol = mix(peiCol, vec3(0.80, 0.76, 0.62), peiGlue * 0.22);
          peiCol *= (1.0 - 0.035 * peiScratch);
          peiCol *= (1.0 - 0.05 * peiOil);
          peiCol = mix(peiCol, vec3(0.62, 0.60, 0.56), peiDust * 0.35);
          peiCol = mix(peiCol, vec3(0.82, 0.14, 0.025), peiPurge * 0.94);
          diffuseColor.rgb = peiCol;`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          float peiGrainR = mix(0.30, 0.62, peiRndA * 0.65 + peiRndB * 0.35);
          peiGrainR = mix(peiGrainR, 0.07, clamp(peiSparkle, 0.0, 1.0));
          peiGrainR = mix(0.44, peiGrainR, max(peiFadeA, peiFadeB));
          float peiR = peiGrainR;
          peiR = mix(peiR, 0.34, peiInk);
          // Strong oblique roughness contrast: glossy IPA wipe arcs vs matte dried PVA glue-stick patch vs burnished scratches
          peiR -= 0.16 * max(peiWipe, 0.0);
          peiR += 0.05 * max(-peiWipe, 0.0);
          peiR += 0.30 * peiGlue;
          peiR -= 0.26 * peiScratch;
          peiR -= 0.16 * peiOil;
          peiR = mix(peiR, 0.80, peiDust * 0.70);
          peiR = mix(peiR, 0.26, peiPurge);
          roughnessFactor = clamp(mix(roughnessFactor, peiR, peiTop), 0.06, 0.96);`,
        )
        .replace(
          "#include <metalnessmap_fragment>",
          `#include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.95, clamp(peiSparkle, 0.0, 1.0) * peiTop);
          metalnessFactor += 0.25 * peiScratch * peiTop;
          metalnessFactor = clamp(mix(metalnessFactor, 0.02, clamp(peiDust * 0.8 + peiGlue * 0.75 + peiPurge, 0.0, 1.0)), 0.0, 1.0);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          // Tactile Worley powder-coat dome relief + random per-grain micro-facet tilt for gold mica sparkle
          vec2 peiTiltA = (prHash22(peiIdA + vec2(5.3, 9.1)) - 0.5) * 0.62 * peiFadeA;
          vec2 peiTiltB = (prHash22(peiIdB + vec2(11.7, 2.3)) - 0.5) * 0.55 * peiFadeB;
          vec2 peiGradA = -peiWA.xy * 1.25 * peiFadeA;
          vec2 peiGradB = -peiWB.xy * 0.72 * peiFadeB;
          float peiDamp = (1.0 - 0.65 * peiInk) * (1.0 - 0.70 * peiGlue) * (1.0 - 0.50 * peiDust);
          vec2 peiNxy = ((peiGradA + peiGradB) * 0.62 + peiTiltA + peiTiltB) * peiDamp;
          peiNxy += peiScratchGrad * 0.44 + peiDustGrad * 0.30 + peiPurgeDots.yz * 0.45 * peiPurgeZone;
          vec3 peiDNView = (peiNxy.x * vPrBasisX + peiNxy.y * vPrBasisY) * peiTop;
          normal = normalize(normal + peiDNView);
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        )
        .replace(
          "#include <clearcoat_normal_fragment_maps>",
          `#include <clearcoat_normal_fragment_maps>
          #ifdef USE_CLEARCOAT
            clearcoatNormal = normalize(clearcoatNormal + peiDNView * 0.55);
          #endif`,
        )
        .replace(
          "#include <lights_physical_fragment>",
          `#include <lights_physical_fragment>
          #ifdef USE_CLEARCOAT
            material.clearcoat = clamp(0.08 + 0.32 * peiOil + 0.35 * peiPurge - 0.06 * peiDust, 0.0, 0.65);
            material.clearcoatRoughness = mix(0.20, 0.12, clamp(peiOil + peiPurge, 0.0, 1.0));
          #endif`,
        );
    };
    return;
  }

  if (kind === "nozzle") {
    const pmat = mat as THREE.MeshPhysicalMaterial;
    pmat.color.set("#cfa44c");
    pmat.metalness = 0.96;
    pmat.roughness = 0.26;
    pmat.iridescence = 0.42;
    pmat.iridescenceIOR = 1.8;
    pmat.iridescenceThicknessRange = [240, 460];
    pmat.customProgramCacheKey = () => "printer-nozzle-v1";
    pmat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          // Nozzle tip sits at [-3.25, -3.5, 134.29]; h is mm above tip orifice
          float nozH = max(0.0, vPrLocalPos.z - 134.29);
          vec2 nozRel = vPrLocalPos.xy - vec2(-3.25, -3.5);
          float nozAng = atan(nozRel.y, nozRel.x);
          float nozNoise = prFbm(vec2(nozAng * 2.5, nozH * 2.2));
          // Heat-tarnish oxidation gradient over lower 4.6 mm of brass cone
          float nozTarnish = 1.0 - smoothstep(0.6, 4.6, nozH + (nozNoise - 0.5) * 1.1);
          // Carbonized dark baked-plastic crust near tip cone (0..1.5 mm)
          float nozCarbon = (1.0 - smoothstep(0.35, 1.55, nozH + (nozNoise - 0.5) * 0.7)) * smoothstep(0.28, 0.68, nozNoise);
          // Baked orange-brown PLA residue ring right at the 0.4 mm tip annulus
          float nozPlaRing = (1.0 - smoothstep(0.08, 0.52, nozH)) * smoothstep(0.35, 0.65, prNoise(vec2(nozAng * 4.0, nozH * 6.0)));
          vec3 nozCol = mix(diffuseColor.rgb, vec3(0.32, 0.16, 0.055), nozTarnish * 0.58);
          nozCol = mix(nozCol, vec3(0.032, 0.018, 0.010), nozCarbon * 0.90);
          nozCol = mix(nozCol, vec3(0.26, 0.055, 0.014), nozPlaRing * 0.75);
          diffuseColor.rgb = nozCol;`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          // Machined lathe lines + wrench scuffs on hex section (h=3.6..6.4) + dull carbon crust
          float nozLathe = sin(nozH * 78.0 + nozNoise * 2.0) * 0.04;
          float nozHex = smoothstep(3.4, 3.8, nozH) * (1.0 - smoothstep(6.2, 6.6, nozH));
          float nozScuff = nozHex * (prNoise(vec2(nozAng * 9.0, nozH * 3.5)) - 0.5) * 0.14;
          roughnessFactor = clamp(roughnessFactor + nozLathe + nozScuff + 0.14 * nozTarnish, 0.16, 0.62);
          roughnessFactor = mix(roughnessFactor, 0.76, nozCarbon);
          roughnessFactor = mix(roughnessFactor, 0.46, nozPlaRing);`,
        )
        .replace(
          "#include <metalnessmap_fragment>",
          `#include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.08, clamp(nozCarbon + nozPlaRing * 0.85, 0.0, 1.0));`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          float nozLatheSlope = cos(nozH * 78.0) * 0.08 * (1.0 - nozCarbon);
          float nozCrustSlope = (prNoise(vec2(nozAng * 12.0, nozH * 14.0)) - 0.5) * 0.24 * nozCarbon;
          normal = normalize(normal + vPrBasisZ * (nozLatheSlope + nozCrustSlope));
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        );
    };
    return;
  }

  if (kind === "silicone") {
    const pmat = mat as THREE.MeshPhysicalMaterial;
    pmat.color.set("#1c62b5");
    pmat.metalness = 0;
    pmat.roughness = 0.78;
    pmat.sheen = 0.45;
    pmat.sheenColor = new THREE.Color("#8ebaf2");
    pmat.sheenRoughness = 0.82;
    pmat.customProgramCacheKey = () => "printer-silicone-v2";
    pmat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec2 silUV = abs(vPrLocalNorm.z) > 0.6 ? vPrLocalPos.xy : (abs(vPrLocalNorm.x) > 0.6 ? vPrLocalPos.yz : vPrLocalPos.xz);
          float silGrain = prFbm(silUV * 4.5);
          // Natural electrostatic dusty haze + tiny irregular micro-flakes (zero white polka dots!)
          float silHaze = smoothstep(0.45, 0.85, prFbm(silUV * 0.9 + vec2(3.0)));
          vec3 silDust = prDustFlakes(silUV + vec2(vPrLocalPos.z * 0.3), 2.2, 0.14, 0.02, 0.07, 3.0);
          // Subtle thermal scorch / discoloration around bottom nozzle cutout (z ~ 139.6)
          float silNearNoz = (1.0 - smoothstep(0.0, 3.2, max(0.0, vPrLocalPos.z - 139.59)))
                           * (1.0 - smoothstep(2.5, 8.5, length(vPrLocalPos.xy - vec2(-3.25, -3.5))));
          // Tiny stray orange filament flecks stuck right near bottom rim of silicone sock
          vec3 silFleck = prDustFlakes(silUV + vec2(2.1, 7.3), 5.0, 0.18, 0.08, 0.22, 8.0);
          float silFleckMask = silFleck.x * (1.0 - smoothstep(0.0, 3.2, max(0.0, vPrLocalPos.z - 139.59)));
          vec3 silCol = diffuseColor.rgb * (0.94 + 0.12 * silGrain);
          silCol = mix(silCol, silCol * vec3(0.45, 0.34, 0.28), silNearNoz * 0.48);
          silCol = mix(silCol, vec3(0.42, 0.44, 0.48), silHaze * 0.16 + silDust.x * 0.30);
          silCol = mix(silCol, vec3(0.76, 0.14, 0.03), silFleckMask * 0.88);
          diffuseColor.rgb = silCol;`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(0.76 + (silGrain - 0.5) * 0.14 + 0.06 * silHaze + 0.08 * silDust.x - 0.42 * silFleckMask, 0.28, 0.95);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          float silNx = (prNoise(silUV * 6.5 + vec2(0.15, 0.0)) - prNoise(silUV * 6.5 - vec2(0.15, 0.0))) * 0.24;
          float silNy = (prNoise(silUV * 6.5 + vec2(0.0, 0.15)) - prNoise(silUV * 6.5 - vec2(0.0, 0.15))) * 0.24;
          // Subtle mold parting line around mid-height of silicone sock
          float silSeam = (1.0 - smoothstep(0.05, 0.22, abs(vPrLocalPos.z - 145.6))) * 0.18;
          vec3 silDN = silNx * vPrBasisX + silNy * vPrBasisY + silSeam * vPrBasisZ;
          normal = normalize(normal + silDN);
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        );
    };
    return;
  }

  if (kind === "anodized") {
    const axis = matName === "frame_uprights-mat" ? 2 : (matName === "x_beam-mat" || matName === "frame_cross_rails-mat" || matName === "frame_top_bar-mat" ? 0 : 1);
    mat.customProgramCacheKey = () => `printer-anodized-${axis}-v2`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec2 anUV = ${axis === 0 ? "vec2(vPrLocalPos.x * 0.06, (vPrLocalPos.y + vPrLocalPos.z) * 2.4)" : axis === 2 ? "vec2(vPrLocalPos.z * 0.06, (vPrLocalPos.x + vPrLocalPos.y) * 2.4)" : "vec2(vPrLocalPos.y * 0.06, (vPrLocalPos.x + vPrLocalPos.z) * 2.4)"};
          float anBrush = prNoise(anUV * vec2(1.0, 4.0)) * 0.65 + prNoise(anUV * vec2(2.5, 11.0)) * 0.35;
          float anBlast = prFbm(vPrLocalPos.xy * 0.45 + vPrLocalPos.yz * 0.45);
          // Subtle workshop dust settling on upward-facing extrusion ledges & V-slots
          float anUp = smoothstep(0.45, 0.92, vPrLocalNorm.z);
          vec3 anDustSpeck = prDustFlakes(vPrLocalPos.xy, 6.5, 0.10, 0.03, 0.11, 4.0);
          float anDustFilm = anUp * smoothstep(0.45, 0.85, prFbm(vPrLocalPos.xy * 0.055 + vec2(3.1, 7.2))) * 0.18;
          float anDust = clamp(anDustFilm + anDustSpeck.x * anUp * 0.35, 0.0, 0.55);
          diffuseColor.rgb = diffuseColor.rgb * (0.88 + 0.24 * anBrush) + vec3(0.012) * (anBlast - 0.5);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.26, 0.24, 0.22), anDust);`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (anBrush - 0.5) * 0.14 + (anBlast - 0.5) * 0.08, 0.20, 0.65);
          roughnessFactor = mix(roughnessFactor, 0.90, anDust);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          float anSlope = (anBrush - 0.5) * 0.12 * (1.0 - 0.6 * anDust);
          normal = normalize(normal + (${axis === 0 ? "vPrBasisY + vPrBasisZ" : axis === 2 ? "vPrBasisX + vPrBasisY" : "vPrBasisX + vPrBasisZ"}) * anSlope * 0.5);
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        );
    };
    return;
  }

  if (kind === "shroudPrinted" || kind === "shroudMolded") {
    const isPrinted = kind === "shroudPrinted";
    mat.customProgramCacheKey = () => `printer-${kind}-v2`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec2 shUV = abs(vPrLocalNorm.z) > 0.6 ? vPrLocalPos.xy : (abs(vPrLocalNorm.x) > 0.6 ? vPrLocalPos.yz : vPrLocalPos.xz);
          vec2 shWid;
          vec3 shW = prWorley(shUV / 0.32, shWid);
          float shFbm = prFbm(shUV * 1.4);
          float shUp = smoothstep(0.45, 0.90, vPrLocalNorm.z);
          vec3 shDustS = prDustFlakes(vPrLocalPos.xy, 5.2, 0.12, 0.03, 0.09, 5.0);
          float shDust = clamp(shDustS.x * shUp * 0.35 + shUp * smoothstep(0.55, 0.88, prFbm(vPrLocalPos.xy * 0.22)) * 0.16, 0.0, 0.50);
          ${isPrinted ? "float shLayers = 0.5 + 0.5 * sin(6.283185 * vPrLocalPos.z / 0.24); float shSide = 1.0 - abs(vPrLocalNorm.z); diffuseColor.rgb *= mix(1.0, 0.90 + 0.16 * shLayers, shSide);" : "diffuseColor.rgb *= (0.94 + 0.12 * shFbm);"}
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.44, 0.42), shDust * 0.35);`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (shFbm - 0.5) * 0.16 + (prHash12(shWid) - 0.5) * 0.08, 0.34, 0.82);
          roughnessFactor = mix(roughnessFactor, 0.90, shDust);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          float shPx = length(fwidth(vPrLocalPos));
          float shAa = 1.0 - smoothstep(0.18, 0.75, shPx);
          vec3 shDN = (${isPrinted ? "vPrBasisZ * cos(6.283185 * vPrLocalPos.z / 0.24) * 0.14 * (1.0 - abs(vPrLocalNorm.z)) + " : ""}(vPrBasisX * shW.x + vPrBasisY * shW.y) * ${isPrinted ? "0.08" : "0.18"}) * shAa * (1.0 - 0.5 * shDust);
          normal = normalize(normal + shDN);
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        );
    };
    return;
  }

  if (kind === "machined") {
    mat.customProgramCacheKey = () => "printer-machined-v2";
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PRINTER_VERT_INJECT_BODY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PRINTER_VERT_INJECT_PARS}\n${PRINTER_GLSL_COMMON}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec2 mcUV = abs(vPrLocalNorm.z) > 0.6 ? vPrLocalPos.xy : (abs(vPrLocalNorm.x) > 0.6 ? vPrLocalPos.yz : vPrLocalPos.xz);
          float mcBrush = prNoise(vec2(mcUV.x * 0.22, mcUV.y * 5.5)) * 0.6 + prNoise(vec2(mcUV.x * 0.6, mcUV.y * 14.0)) * 0.4;
          float mcUp = smoothstep(0.55, 0.92, vPrLocalNorm.z);
          vec3 mcDust = prDustFlakes(vPrLocalPos.xy, 7.5, 0.08, 0.03, 0.09, 6.0);
          diffuseColor.rgb *= (0.93 + 0.14 * mcBrush);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.50, 0.48), mcDust.x * mcUp * 0.30);`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (mcBrush - 0.5) * 0.12 + mcDust.x * mcUp * 0.35, 0.14, 0.85);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          float mcSlope = (mcBrush - 0.5) * 0.09;
          normal = normalize(normal + (vPrBasisX + vPrBasisY) * mcSlope * 0.5);
          roughnessFactor = prSpecAA(normal, roughnessFactor);`,
        );
    };
  }
}
