"use client";
import { createContext, useContext } from "react";
import type { ProjectBundle, RefFileMeta, RefScope } from "@commandagi/document/references";
import type { GenModelSpec } from "@commandagi/document/genmodels";
import type { SimRecord, SimRecorder } from "./simCommands";

/**
 * The bridge between the ported cad-x UI and the CommandAGI Drive host. The original app
 * saved/opened/exported via browser file download/upload; here those actions are replaced by
 * the {@link EditorSurfaceProps} callbacks supplied by `EditorHost`. `App` consumes this
 * context to wire Save → onSave, Export → onExport (the FocusFrame "More" menu), and Exit →
 * onClose (the app header back control).
 */
export interface ThreeDHost {
  /**
   * The fea kernel's quad mesh of a STEP (its `quadmesh` op: Gmsh's quasi-structured quad mesher), placed as the host
   * places the fea kernel → the kernel's status and answer. Absent where the host has no fea kernel.
   */
  quadMesh?: (step: string, params: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  solveThreeDScene?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["solveThreeDScene"];
  importThreeD?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["importThreeD"];
  /** The shell's library, drawn into the Library tab (EditorSurfaceProps.mountLibrary). */
  mountLibrary?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["mountLibrary"];
  /** The ref this document holds for a file at an address (EditorSurfaceProps.refTo). */
  refTo?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["refTo"];
  /** This Drive file's id (highlight in the Files list). */
  fileId: string;
  /** The Drive file name shown in the header (the part has no separate name). */
  fileName: string;
  fileType: import("@commandagi/node-kinds").NodeType;
  /** Rename this Drive file (extension preserved by the host). */
  onRename?: (newName: string) => Promise<void>;
  /** Rename / delete ANY Drive file by id (sibling parts in the Files list). */
  onRenameFile?: (fileId: string, newName: string) => Promise<void>;
  onDeleteFile?: (fileId: string) => Promise<void>;
  /** Write the document: wait for the edits written into its code; an import writes a new `.3d.tsx` beside it. */
  onSave: () => Promise<void>;
  /** Create or replace a file beside the document (its data files, `<stem>.assets/…`). Optional. */
  writeSibling?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["writeSibling"];
  /** Write a derived artifact (STL/STEP/OBJ/glTF/GLB) as a NEW Drive file. */
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
  /** Like {@link onExport} but resolves to the created file (id+name), so a fabrication output (a sliced
   *  `.gcode`) can be linked back onto the part. Optional (absent outside a Drive-backed host). */
  onExportFile?: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<{ id: string; name: string } | null>;
  /** Exit fullscreen. */
  onClose: () => void;
  /** Whether the user may edit + save. */
  canEdit: boolean;
  /** Native/import/view contract for the opened file. An imported CAD/mesh is edited in memory and
   *  Save writes a new `.3d.tsx` beside it rather than corrupting the source format. */
  capability?: "own" | "import" | "view";
  /** Friendly source-format label for the import notice. */
  importedFrom?: string;
  /** Resolve this document's project bundle (linked parts for the assembly mode). Optional. */
  resolveProject?: () => Promise<ProjectBundle>;
  /** List Drive files in a scope (for the "add part" picker). Optional. */
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  /** Read a Drive file's bytes by id (load a linked part's geometry). Optional. */
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  /** Open a linked/imported part (by Drive id) as its OWN workspace tab beside this editor. Optional
   *  (absent outside a tabbed focus surface — the assembly "Open" action then hides). */
  onOpenPart?: (fileId: string, editorId?: string) => void;
  /** Run any registered creative generative model (@commandagi/core/genmodels) by id + declared input
   *  values (prompt / image data-URI / enum / seed …). The output asset is stored as a Drive file whose
   *  extension matches the output kind (.ply splat, .glb mesh, .png image); read its bytes with
   *  {@link readFileById} and decode via importCadBuffer. Resolves null when the provider isn't
   *  configured (503). Optional (absent outside a Drive-backed host). */
  runGenModel?: (req: {
    modelId: string;
    inputs: Record<string, string | number | boolean | undefined>;
    name?: string;
  }) => Promise<{
    generationId: string;
    modelId: string;
    task: string;
    output: string;
    file: { id: string; name: string };
  } | null>;
  /** The creative-model registry (`@commandagi/core` `GEN_MODELS`) supplied by the web host — drives the
   *  data-driven "Generate" menu + dialog. Absent outside a Drive-backed host (the menu then shows only
   *  the built-in mesh generator). */
  genModels?: readonly GenModelSpec[];
  /** Launch an exact authored snapshot through the host's compiler and return its thread.
   *  Optional outside a host that provides backend compute. `simulation` is the design's own scene stepped on this
   *  page with the frames it recorded (step 0 first): what the run keeps of the simulator's work. */
  onLaunchSimulation?: (artifact: {
    /** Exact authored source, captured before any asynchronous save. */
    source: Uint8Array;
    title: string;
    simulate?: (recorder: SimRecorder) => Promise<SimRecord | null>;
  }) => Promise<{ threadId: string } | null>;
  /** A workbench setting by key (the one settings model: global → account → user → folder), or `fallback` when unset. */
  setting?: <T>(key: string, fallback: T) => T;
  /** Write a setting at the person's own level. */
  updateSetting?: (key: string, value: unknown) => Promise<void>;
  /** The runs of this design (`runs/` beside the file), and one run's recorded frames, for replaying it over the design. */
  designRuns?: DesignRuns;
  /**
   * Show the agents of the scene the viewport's live world runs, and its run's conversation, beside the viewport (the
   * shell's Agents tab, the simulation editor's: workbench/editors/sim-agents.js); null: none now.
   */
  sceneAgents?: (session: import("@commandagi/adapters/sim-session.js").SimSession | null) => void;
  /** The pane's clock: a track replay follows the shell's time bar through it (ui/model/trackReplay.ts). */
  paneClock?: import("@commandagi/appkit-ui/contract").PaneClock;
  /** What walk mode reaches beyond the document (docs/fpv-walker.md): absent in a scene another editor embeds. */
  walkDoors?: WalkDoors;
  /**
   * The Matrix's presence doors (docs/matrix/together.md): a room's socket address, and a POST to the doors under
   * `together/`. Absent where the host carries presence itself (the Matrix app) or has none.
   */
  together?: { url(room: string, query: string): string; post(path: string, body: unknown): Promise<unknown> };
}

/**
 * Walk mode's doors (ui/ui/walk/): this file's address and a ref's, whether this person may write beside it, a file by
 * address (the walk file, beside the walked file or in the person's home), the pane shown in place, and the first view
 * the pane opened this file with (`{ walk }` from a spawn, `{ camera }` coming back), read once.
 */
export interface WalkDoors {
  self(): string | null;
  addressOf(ref: string): string | null;
  writable: boolean;
  read(address: string): Promise<Uint8Array | null>;
  write?(address: string, text: string): Promise<void>;
  home(): string | null;
  openHere?(address: string, view?: Record<string, unknown>): void;
  firstView(): Record<string, unknown> | null;
  forgetView(): void;
}

/** A run of the open design, as the replay lists it. */
export interface DesignRunRow {
  id: string;
  label: string;
  reality?: "physical" | "simulation";
}

/** A run of a document the open design places, as the replay lists it. */
export interface SceneRunRow extends DesignRunRow {
  /** The placed document, as the design's feature names it (a ref read from the design's folder). */
  scene: string;
}

/** The world whose model the open design is: its ref from the design, its units as it places them, and its runs. */
export interface ModelWorld {
  ref: string;
  units: { id: string; name: string; device: string; position: number[]; rotation: number; tilt_deg?: number }[];
  runs: SceneRunRow[];
}

/**
 * A run's simulation stream, decoded: `fields[0]` is `t`; one row per frame, step 0 first. A run that recorded only
 * its units' states has `fields` ["t"] and a row at each state's time.
 */
export interface DesignRunFrames {
  fields: string[];
  frames: number[][];
  reality?: string;
  /** When t = 0 is (ISO). */
  started?: string;
  /** Each unit's records by channel, as the run's reality admits them (world/run-units.js `unitTracks`). */
  units?: Record<string, import("@commandagi/world/run-units.js").UnitTrack>;
  /** The streams whose records the run's reality does not admit: not read. */
  refused?: string[];
  /** Each plant's recorded events, by its system's id (the run's `operations-<system>` streams, sim-ops.js opsEventsOf). */
  plant?: Record<string, import("@commandagi/world/sim-ops.js").OpsEvent[]>;
}

export interface DesignRuns {
  /** A run of the design's live simulation (the viewport's session): the design it is of, who acts, this page's replica. */
  live?(): { of: string | null; principal: string; replica: string };
  /** Where a recorded run of the live simulation is written (a walk): the run root and the ref run.json names the design by. */
  sink?(): { source: unknown; ofRef: string } | null;
  /** Record `media` (a canvas's stream) as `unit`'s `channel` in `run` (the session's RunWriter): its one media file. */
  recordMedia?(run: unknown, unit: { uid: string; device: string }, channel: unknown, media: MediaStream): Promise<{ stop(): Promise<void> }>;
  list(): Promise<DesignRunRow[]>;
  /** Null when the run recorded neither simulation frames nor a unit's state. `scene`: the placed document the run is of, when it is not the design's own. */
  load(id: string, scene?: string): Promise<DesignRunFrames | null>;
  /** The runs of the 3D documents the design places (`refs`, read from its folder): they pose the units each document brings. */
  scenes?(refs: string[]): Promise<SceneRunRow[]>;
  /**
   * The world beside the design whose model it is (a world.tsx in its folder that names it): its ref, its units where it
   * places them (definitions named from the design's folder), and its runs, which pose those units (`scene`: the
   * world's ref). Null when no world there names the design.
   */
  world?(): Promise<ModelWorld | null>;
  /** The runs beside the design of worlds whose scene places aircraft at a home on the Earth (the flight layer's). */
  flights?(): Promise<FlightRunRow[]>;
  /**
   * A definition's model as meshes (mm, its own frame: x forward, y left, z up), one per node as drawn, with its link
   * tree, channels and dynamics (what poses the nodes from a run: world/run-units.js `unitPoseInRun`), or why it does
   * not draw here. `device` is an address, or a ref relative to the design's folder.
   */
  /** A definition as it reads (its channels, dynamics, model), or null where it does not read: what a Library drop is. */
  definition?(device: string): Promise<unknown>;
  /** `scenes: "all"`: every scene of its GLB (a person's bodies), and the definition itself (what places it in a scene). */
  model?(device: string, options?: { scenes?: "all" }): Promise<{ meshes: ModelMesh[]; links?: import("./unitLayer").UnitLink[]; channels?: unknown[]; dynamics?: unknown; definition?: unknown } | { problem: string }>;
  /** The `.jsonl` files beside the design (its folder, `streams/`, each run's folder): candidates for a recorded track stream. */
  tracks?(): Promise<{ id: string; label: string }[]>;
  /** One of them as text (`id` as `tracks` gave it), or null when it is gone. */
  readTrack?(id: string): Promise<string | null>;
  /** A file by its ref from the design (a plant station's `.st` program, a G1's walking policy), its bytes, or null when it does not read. */
  read?(ref: string): Promise<Uint8Array | null>;
}

/** A run of a world that flies aircraft: each aircraft's scene id, its home on the Earth and its definition's address. */
export interface FlightRunRow {
  id: string;
  label: string;
  reality?: "physical" | "simulation";
  /** No end yet: the run may still be written. */
  open: boolean;
  /** The address of the world it is of. */
  of: string;
  aircraft: { id: string; home: { lat: number; lon: number; alt_m: number }; device: string | null }[];
}

/** A triangle soup as the shell's model readers give it (world/geometry.js `mesh`): mm, colour in sRGB 0..1. */
export interface ModelMesh {
  name?: string;
  positions: ArrayLike<number>;
  normals?: ArrayLike<number>;
  color?: readonly number[];
  /**
   * The body's material as its document states it, when it has photographed maps (a powder coat's relief, a decal, a
   * wire mesh's openings): its maps' refs are addresses (the model's own folder resolved), so a view that places the
   * model draws them.
   */
  material?: import("@commandagi/3d-core/materials").BodyMaterial;
}

const HostContext = createContext<ThreeDHost | null>(null);

export const ThreeDHostProvider = HostContext.Provider;

/**
 * The host, or null in a scene another editor embeds (`ThreeDScene` in the circuit editor's Surfaces view): a control
 * that both the editor and an embedded scene draw reads the host this way.
 */
export function useThreeDHostIfAny(): ThreeDHost | null {
  return useContext(HostContext);
}

export function useThreeDHost(): ThreeDHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("useThreeDHost must be used inside a ThreeDHostProvider");
  return host;
}
