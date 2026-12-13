import type { NodeType } from "@commandagi/node-kinds";
/**
 * Fullscreen editor surfaces — the heavy, client-only creative tools (3D, video/music studio,
 * PCB/schematic). They are **fullscreen-only**: a
 * file's tile / Drive sheet shows a light preview, and entering the editor mounts the full desktop UI
 * (its own toolbar + left/right panels), restyled to our design system, through {@link EditorHost}.
 *
 * Every editor is a single default-exported client component implementing {@link EditorSurfaceProps}.
 * The engine/kernel code inside each editor is copied verbatim (hard-won edge cases) — only the shell,
 * layout, and styling are rewritten to our tokens.
 */
import type { ProjectBundle, RefFileMeta, RefScope } from "@commandagi/document/references";
import type { GenModelSpec } from "@commandagi/document/genmodels";
import type { ChangeMarks, DesignDiff } from "../../domain/world/design-diff.js";

/** One tab's linked selection (the shell's linked-selection.js): what is picked, and what a pointer is over. */
export interface LinkedState {
  selected: { from: string | null; keys: readonly string[] };
  hovered: { from: string | null; keys: readonly string[] } | null;
}
export interface LinkedChannel {
  get(): LinkedState;
  select(from: string, keys: readonly string[]): void;
  hover(from: string, keys: readonly string[] | null): void;
  subscribe(fn: (state: LinkedState) => void): () => void;
}

/** The host's semantic diff of a design file (`EditorSurfaceProps.designDiff`): the two versions, the diff, its lines. */
export interface DesignDiffAnswer {
  /** The versions compared: `<path>@<rev>` and `<path>`. */
  a: string;
  b: string;
  kind: "3d" | "circuit";
  diff: DesignDiff;
  /** The diff in English lines (the command line's). */
  lines: string[];
  /** What a 3D viewport paints on the version after. */
  marks?: ChangeMarks;
}

/**
 * One design's roll-up, as the host prices it for a document's `<item ref>` or process flow (`EditorSurfaceProps.
 * designRollups`; docs/formats.md § logistics, the roll-up).
 */
export interface DesignRollupAnswer {
  /** The design priced, as a path of the drive the host answered for. */
  path: string;
  /** Its own roll-up, at the quantities asked: what `completeRollUp` merges, and has no `problems` of its own here. */
  rollup?: import("../../domain/world/logistics.js").RollUp;
  /** Its standing findings, as `commandagi check` counts them. */
  problems?: number;
  /** Why it could not be priced (a syntax error, no cost check, both ends of a loop). */
  error?: string;
}

/** The part of a pane's clock an editor uses to follow the time bar (clock.js `link`). Times are epoch milliseconds. */
export interface PaneClock {
  link(source: {
    id: string;
    label: string;
    kind?: string;
    /** The time this source covers; `end: null` while it is still being written. */
    span: () => { start: number; end: number | null } | null;
    /** Told now and whenever the playhead moves, with the moment held inside `span`. */
    onTime: (t: number, o: { outside: "before" | "after" | null; mode: string }) => void;
  }): { seek(t: number): void; toggle(): void; at(): { t: number } | null; dispose(): void };
}

export interface EditorSurfaceProps {
  /**
   * WHERE THIS DOCUMENT'S BYTES LIVE — read / write? / resolve?, with no address in the contract.
   *
   * Every other field below names a place in ONE store: a Drive `fileId`, an authenticated Drive
   * content `url`, a `dir` to find siblings in. So an editor could not be mounted on a document that
   * had not been saved to Drive — there was no path through this interface that did not go through a
   * Drive file id — and a script generating documents, an eval Lambda reading fixtures, or a preview of
   * an upload all had to fake one.
   *
   * A source removes that coupling: `@commandagi/document`'s `memoryDocumentSource` mounts an editor
   * on a `Map`, and the Drive-backed host supplies a Drive-backed one, and the editor cannot tell. It
   * is the same split `stage/representation-resolver.ts` already uses to make one stage plan resolve
   * identically in the browser and headlessly.
   *
   * REQUIRED. Every host supplies one — `EditorHost` composes it from the very primitives the fields
   * below expose (`read` is the content URL, `write` IS `onSave`, `resolve` IS `readSibling`), so there
   * is one implementation of each and the source cannot drift from what it wraps. Making it optional
   * would have left it a declaration nothing depended on, which is how a published contract stops being
   * load-bearing.
   *
   * `isWritable(source)` is the honest answer to "may I offer Save" — one `canEdit` can only
   * approximate, because `canEdit` describes the VIEWER's permission and this describes the STORE's
   * capability, and a read-only store with a permitted viewer is a real combination. */
  source: import("@commandagi/document/documentSource").DocumentSource;
  /**
   * ONE MOUNT, ONE DOCUMENT. An editor is mounted on one document and stays on it until it unmounts. `url`, `source`
   * and every function of this contract keep their identity for the mount. The only props that change are the name's:
   * `fileName`, `fileId` and `untitled` follow a first save and a rename. So an editor loads once (an effect keyed on
   * `url`, or on nothing), and it never loads, re-keys a child or starts a session again because a name changed: its
   * cursor, its undo history and its unsaved edits stay. It reads `fileName` where it USES a name (the file it writes
   * its code into, what it names an export or `<stem>.assets/` after), at the time it uses it.
   */
  /** The document's id among the files its editor names (`listFiles`, `onOpenPart`): it follows a rename. */
  fileId: string;
  /** A URL of the document's bytes as the mount opened it. Constant for the mount: the key of the editor's load. */
  url: string;
  /** The file's name now. It follows a first save and a rename. */
  fileName: string;
  /** Stored file type supplied by the filesystem host. */
  fileType: NodeType;
  /** Folder path of the file, used to resolve sibling files (kicad_sch next to kicad_pcb, libs). */
  dir: string;
  /** Whether the user may edit + save (vs. read-only). */
  canEdit: boolean;
  /**
   * How fully this editor handles the opened file (`OpenCapability` in @commandagi/core):
   * `native` = its own format; `import` = a foreign format opened with restrictions; `view` =
   * read-only. Editors opening `import` files MUST surface the restriction and Save As their native
   * format. Defaults to `native` when absent. */
  capability?: "own" | "import" | "view";
  /** When `capability === "import"`, a short label of the source format (e.g. "SVG", "PNG", "XLSX")
   *  for the import banner/badge. */
  importedFrom?: string;
  /** Optional initial mode hint (an editor-specific mode id, e.g. draw's "diagram"). The editor owns
   *  its mode state thereafter (via the shared ModeSwitcher); this just seeds it. */
  mode?: string;
  /** The pane's first view of this file for this editor (a dashboard pane's `view`, or what `openHere` gave): read once. */
  view?: Record<string, unknown>;
  /** Keep this editor's view of this file in the pane (`view` the next time it opens here); `{}` forgets it. */
  setViewState?: (view: Record<string, unknown>) => void;
  /**
   * Show another file in this pane in place (the pane's own navigation), by its address, with `view` the first view of
   * this editor there. Absent where the host has no pane.
   */
  openHere?: (address: string, view?: Record<string, unknown>) => void;
  /** A file by its address on any drive here, or null when it is not there (a walk file in the person's home). */
  readAt?: (address: string) => Promise<Uint8Array | null>;
  /** Create or replace a file by its address. Absent where this person may not write. */
  writeAt?: (address: string, data: Blob | Uint8Array | ArrayBuffer | string) => Promise<void>;
  /** The person's home folder, an address; null when the page has none. */
  homeFolder?: () => string | null;
  /** Not yet a file: its first save asks where it goes. False from that save on. */
  untitled?: boolean;
  /**
   * The file name this document will have. An untitled document asks for it now (the shell's naming prompt; null when
   * the person declines), so an editor that writes files beside its document (`<stem>.assets/`) names them after the
   * document rather than after `untitled-1`. A saved document answers with its own name.
   */
  nameDocument?: () => Promise<string | null>;
  /** Persist edited bytes back over the same Drive file. */
  onSave: (data: Blob | Uint8Array | ArrayBuffer | string, contentType?: string) => Promise<void>;
  /** Rename THIS Drive file (the header file name). The original extension is preserved. */
  onRename?: (newName: string) => Promise<void>;
  /** Rename ANY Drive file by id — for sibling/project files shown in-editor (KiCad sch+pcb, 3D parts).
   *  Renaming the primary also updates the header name. */
  onRenameFile?: (fileId: string, newName: string) => Promise<void>;
  /** Delete ANY Drive file by id (a sibling/project file). */
  onDeleteFile?: (fileId: string) => Promise<void>;
  /** Write a derived artifact as a NEW Drive file (STL/STEP export, MP4 render, Gerbers, …). */
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
  /** Like {@link onExport} but resolves to the created file (id+name) so the caller can link it back —
   *  e.g. a sliced `.gcode` linked onto the 3D part. Null if the write failed. Provided by EditorHost. */
  onExportFile?: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<{ id: string; name: string } | null>;
  /** Fetch a file's bytes by name or by path relative to this document's folder (`Board.assets/n1.png`).
   *  Returns null if absent. A plain document's owned files are read through this. */
  readSibling: (name: string) => Promise<ArrayBuffer | null>;
  /**
   * The names of the files directly in a folder, by a path relative to this document's folder (`materials`,
   * `../materials`): what an editor reads along its search path (the materials tables of every folder above it). An
   * empty list when the folder is not there; null when the path leaves the document's drive. Absent where the host
   * cannot list.
   */
  listFolder?: (relativePath: string) => Promise<string[] | null>;
  /**
   * The shell's file picker, opened at the document's folder: the file chosen as a path from that folder (what
   * `readSibling` takes), or the text typed in (a path, an address, a URL); null when cancelled. `accept` says which
   * file names are listed. Absent where the host has no picker.
   */
  pickFile?: (o: { title: string; body?: string; accept?: (name: string) => boolean; initialValue?: string }) => Promise<string | null>;
  /**
   * The shell's library (docs/regions.md § the library), drawn into `el`: the folders of the setting `library.folders`
   * and their files that this editor takes (`accepts`: endings such as `.step`, `.3d.tsx`). A tile drags its file's
   * address (`LIBRARY_DRAG_TYPE`, packages/domain/world/library.js); `onInsert(address)` is Enter or a double click.
   * Returns a function that stops it. Absent where the host has no library.
   */
  mountLibrary?: (el: HTMLElement, o: { accepts: readonly string[]; onInsert?: (address: string, o?: { device?: string }) => void; hide?: (address: string) => boolean }) => () => void;
  /** The ref this document holds for the file at `address`: a path from its folder on the same drive, else the address. */
  refTo?: (address: string) => string;
  /** The address of the file a path from this document's folder names (as {@link readSibling} takes one); null when it has none. */
  siblingAddress?: (path: string) => string | null;
  /** A marker that changes when the file a path names changes, got without reading it (a listing's size and time); null when the drive gives none. */
  siblingVersion?: (path: string) => Promise<string | null> | string | null;
  /**
   * Create or replace a file by a path RELATIVE to this document's folder. A document's code names the files it
   * owns beside it (a layer's pixels, a footprint library), and a document stored as several files (a circuit's
   * schematic and board) saves its partners through this. Absent = this host cannot write, and such a save is
   * refused rather than writing half a document.
   */
  writeSibling?: (
    relativePath: string,
    data: Blob | Uint8Array | ArrayBuffer | string,
    contentType?: string,
  ) => Promise<void>;
  /**
   * Grow a file by a path RELATIVE to this document's folder, by bytes at its end, instead of writing it whole: what a
   * document that records while it runs uses (the study mode's runs write each stream's `records.jsonl` one record at
   * a time, so a sweep of a hundred records is not a hundred rewrites of everything before them). `expectSize` is the
   * size the caller last left the file (0 for one it creates); an append to a file another writer grew or cut is
   * refused (changed elsewhere). Answers the size after the append, the next append's expectation. Absent = this host
   * cannot append, and the caller writes the whole file (the same bytes with more after them).
   */
  appendSibling?: (
    relativePath: string,
    data: Blob | Uint8Array | ArrayBuffer | string,
    options: { expectSize?: number },
  ) => Promise<{ size: number }>;
  /**
   * Subscribe to changes of the opened file made elsewhere (an agent, a text editor, another program): `onChange` runs
   * after each burst; the editor reads the file again (`readSibling(fileName)`) and compares. The editor's own writes
   * are reported too. → unsubscribe. Absent where the host cannot watch (the file then changes only on reopen).
   */
  watchFile?: (onChange: () => void) => () => void;
  /**
   * The file changed on disk while the editor holds unsaved edits (`text`): merge them with the file's text, from the
   * version they started on (docs/sync.md § sync is invisible). → the merged text, which the editor shows, and the
   * file's text, which is now its saved text; null when the two edits meet at one place: the edits stand, and their save
   * keeps the file's version in the Trash. Nobody is asked. Absent where the host cannot merge.
   */
  mergeOnDisk?: (text: string) => Promise<{ merged: string; disk: string } | null>;
  /**
   * THE ROLL-UP OF EACH DESIGN THIS DOCUMENT NAMES: its `<item ref>`s and the process flows its made parts state, each by
   * a ref from this document's folder (as {@link readSibling} takes one), priced at the quantities its roll-up needs
   * (`quantities`: the item's qty × each product quantity) by the drive's host (`commandagi check`'s own function). The
   * Checks tab completes its roll-up with the answers, so a cost at a quantity counts the designs the items name as the
   * command line counts them. Absent where the drive has no host to ask: the items stay pending, and the panel says so.
   */
  designRollups?: (
    items: { ref: string; flow?: boolean; quantities: number[] }[],
  ) => Promise<DesignRollupAnswer[]>;
  /**
   * Cross-file reference / project resolution (see {@link ProjectBundle} + docs/architecture/platform/EDITORS.md). An editor
   * opening a file calls {@link resolveProject} to pull in its project + referenced files (implicit by
   * convention, explicit by parsed refs) across folders / projects / shared files. {@link listFiles}
   * and {@link readFileById} are the lower-level primitives. Optional so existing editors are
   * unaffected; the host (EditorHost) provides them.
   */
  resolveProject?: () => Promise<ProjectBundle>;
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  readFileById?: (id: string, options?: { expectedDigest?: string }) => Promise<ArrayBuffer | null>;
  /**
   * REBUILD a 3D document where the b-rep kernel lives, and hand back what it observed.
   *
   * The 3D surface's replacement for a 63 MB in-browser OpenCASCADE
   * (`docs/records/decisions/2026-08-18-occt-leaves-the-browser-planegcs-stays.md`). The editor asks a rebuilt
   * document ~200 synchronous questions per interaction; this returns all of their answers at once,
   * plus the triangles, and `payloadOcc` serves the questions from it with no kernel.
   *
   * A host prop rather than something the engine fetches for itself, because `packages/applets/3d-design`
   * is the portable ENGINE — it may not import `next`, `@/` web internals, or assume an origin, and
   * `make check-app-layout` fails the build otherwise. Where the request goes is the host's business
   * and differs per surface; what comes back is one contract.
   *
   * Absent is a REAL STATE, not a misconfiguration: an embedded viewer showing a mesh-only document
   * needs no kernel at all, and the engine checks that before ever calling this. A document that DOES
   * contain solids and finds this absent surfaces a visible error rather than an empty viewport, which
   * would read as "your part is gone".
   */
  /** Solve authored scene relations on the current draft through the document-authorized host.
   * A refused/unsatisfied result carries original source; callers must not apply stale replies. */
  solveThreeDScene?: (
    docText: string,
    signal?: AbortSignal,
  ) => Promise<{
    docText: string;
    sceneStatus: "satisfied" | "unsatisfied" | "refused";
    residuals: {
      id: string;
      achieved: number;
      target: number;
      error: number;
      satisfied: boolean;
    }[];
    evaluations: number;
    note?: string;
  }>;
  /** Tune declared parameters on the current draft. The host owns native compute and cancellation. `materials` are
   * the rows of the search path's materials tables, nearest first: a mass objective reads a folder's grade. */
  optimizeThreeD?: (
    docText: string,
    signal?: AbortSignal,
    materials?: readonly { id: string; densityGCm3: number; source: string }[],
  ) => Promise<{
    docText: string;
    residuals: {
      id: string;
      label: string;
      achieved: number;
      target: number;
      comparator: "eq" | "lte" | "gte";
      satisfied: boolean;
    }[];
    converged: boolean;
    evaluations: number;
  }>;
  /** Decode a supported .blend into an editable native document through an authorized compute host.
   * Original bytes are input only; failure throws and must not replace the current document. */
  importThreeD?: (
    bytes: Uint8Array,
    name: string,
    signal?: AbortSignal,
  ) => Promise<{ docText: string; warnings: string[] }>;
  /**
   * Start the kernel that will observe a 3D document before the observe is asked (the editor opens a document in
   * code), and the builds of the placed STEP and IGES files in `parts` it does not keep, each with its sha256 (the
   * editor sends each placed file as soon as it has read it). It answers nothing; the observe that follows waits for
   * the builds.
   */
  prepareThreeD?: (parts?: Record<string, unknown>) => void;
  /**
   * The b-rep observation of a 3D document's draft. `parts`: the files an assembly places, as `threeDOp` takes them.
   * `placed`: the placement whose file this is, when a placed part is observed on its own. Through a share link the
   * answer is the door's compact build (`{ build }`, docs/embeds.md § the build answer), which the 3D app decodes.
   * `ask`: the editor's revision of the text (echoed as the observation's `revision`) and the bodies its edit can reach
   * (`focus`, by body or feature id: only those come back whole), passed on as the kernel's `observe` params.
   */
  observeThreeD?: (
    docId: string,
    docText: string,
    digest: string,
    signal?: AbortSignal,
    parts?: Record<string, unknown>,
    placed?: { id: string; path?: string; fileName?: string },
    ask?: { revision?: number; focus?: readonly string[]; open?: boolean },
    /** Each body as soon as the build made it final, before the answer, where the place streams (the page's kernel). */
    onBody?: (chunk: { kind: "body"; body: unknown; mesh?: unknown }) => void,
  ) => Promise<{ observation: unknown; meshes: unknown[] } | { build: Uint8Array } | null>;
  /**
   * A document session for the 3D document on screen (its address `docId`), on this computer's 3D service or the
   * platform's (docs/local-platform.md § kernels, the document session; § the document session in the cloud): the
   * socket's address (null where no socket reaches it), the same messages over HTTPS (`post`), whether the document is
   * private, and whether to guess the next version when idle. Null where its builds go to no service that holds one
   * (the page's own kernel is placed first, no kernel). Absent where no surface offers one.
   */
  threeDSession?: (docId?: string) => Promise<{ socket: string | null; post: (body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>; private: boolean; predict: boolean } | null>;
  /**
   * The live preview of a 3D document's draft, on the page's own kernel: the triangles of each body the draft changed
   * since the document's last observe (`bodies`), the ids of the rest (`unchanged`), the features that failed. Null
   * where the page cannot run its kernel. Absent where nothing previews.
   */
  previewThreeD?: (
    docText: string,
    signal?: AbortSignal,
    /** The sha256 of the document text it previews over (the last one observed). */
    of?: string,
  ) => Promise<{ bodies: unknown[]; unchanged: string[]; errors: Record<string, string>; ms?: { rebuild: number; mesh: number } } | null>;
  /**
   * Whether an account's own services are reachable from this surface: false when no account is signed in here (a
   * signed-out visitor viewing a share link), so an editor does not ask for the account's asset-library pins or catalog
   * connections (each would be a 401). Absent = reachable (asked as before).
   */
  accountServices?: boolean;
  /**
   * One of the 3D service's named operations on a 3D document's draft — what an observation cannot answer: `export`
   * ({ docText, format: "step" | "iges", bodies? } → { content }), `measure` ({ docText, op, a, b? } → { value?, points? }),
   * `drawing` ({ docText, direction, up, bodies? } → { projection }), `check` ({ docText } → the report of the checks the
   * document declares), `faces` ({ docText, picks, bodies? } → the B-rep faces each face pick finds), `surfaces`
   * ({ docText, inlet, outlet, body? } → a flow study's inlet, outlet and walls as STL), `tessellate`
   * ({ docText, deflection, bodies? } → { bodies: [{ id, name, triangles, mesh }] }: a mesh export's), `sheet`
   * ({ docText, sheet?, format: "svg" | "pdf" | "dxf" } → the drawing sheet as a file: { content | contentBase64, mime,
   * extension, dimensions, warnings }), `interference` ({ docText, clearance? } → { clashes, engagements, close, … }),
   * `choices` ({ docText, feature, targets } → { targets: [{ count } | { error }, with `query` for a pick] }: what each
   * face or edge target of a feature chooses now), `observe` ({ docText, digest, materials? } → { observation, meshes }: the
   * build `observeThreeD` answers, with the masses read from `materials`; the page's own kernel first, as
   * `kernels.3d.place` puts it). Each also takes `parts`, the files an assembly places. Throws the
   * reason when it cannot run. Absent where no service is reachable from this surface.
   */
  threeDOp?: (
    op: "observe" | "export" | "measure" | "drawing" | "check" | "faces" | "surfaces" | "tessellate" | "sheet" | "interference" | "choices",
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  /**
   * The semantic diff of this document's file between two versions (docs/engineering.md § what changed between two
   * versions), made where the file's drive has a host: the file at the git revision `from` (default HEAD) against the
   * file as it is now. Throws the reason it cannot. A drive of this computer asks its host; the account's Drive asks the
   * platform. Absent where neither can be asked (a share link, this browser's storage).
   */
  designDiff?: (opts?: { from?: string }) => Promise<DesignDiffAnswer>;
  /**
   * The tab's linked selection (the shell's linked-selection.js, docs/regions.md § linked selection): the parts a pane
   * of the tab points at or picks, by their keys (`id:` `pn:` `mpn:`). `linkedFrom` names this pane on it. Absent
   * outside the workbench.
   */
  linked?: LinkedChannel;
  linkedFrom?: string;
  /**
   * Open ANOTHER Drive file (an imported/referenced part, a linked PCB, a nested sequence) as its OWN
   * workspace tab in the enclosing focus surface — so the part opens BESIDE its parent instead of
   * replacing it. Provided by {@link EditorHost} (maps to `useOpenTab`); absent when the editor is
   * mounted outside a tabbed surface (the standalone /drive/file viewer), in which case openers should
   * degrade gracefully (do nothing / stay put). */
  onOpenPart?: (fileId: string, editorId?: string) => void;
  /** Compile and launch this exact authored snapshot, resolving to its simulation thread.
   *  Provided by {@link EditorHost}; absent outside a host that provides backend compute.
   *  `simulate` steps the design's own scene on this page: the host opens the run first, then calls it with a recorder
   *  that writes the scene, each frame batch, and each command (before the engine gets it, with its principal) into
   *  that run, in the order the engine lived. Absent where the host compiles and steps the snapshot itself (the
   *  platform's sim host) instead. */
  onLaunchSimulation?: (artifact: {
    /** Exact authored source, captured before any asynchronous save. */
    source: Uint8Array;
    title: string;
    simulate?: (recorder: {
      begin(scene: unknown): Promise<void>;
      frames(rows: number[][]): Promise<void>;
      command(command: { at: number } & Record<string, unknown>, send: () => { step: number; t: number }): Promise<{ step: number; t: number }>;
    }) => Promise<unknown>;
  }) => Promise<{ threadId: string } | null>;
  /** A workbench setting by key (the one settings model), or `fallback` when unset. Absent where the host has none. */
  setting?: <T>(key: string, fallback: T) => T;
  /** Write a setting at the person's own level. */
  updateSetting?: (key: string, value: unknown) => Promise<void>;
  /** The runs of the open file (`runs/` beside it) and one run's recorded simulation frames: the 3D app replays them over its design. */
  /**
   * Show the agents of a scene the editor's live simulation runs, and its run's conversation, beside it: the shell's
   * Agents tab (workbench/editors/sim-agents.js), the simulation editor's. `session` is that simulation's session
   * (runtime/adapters/sim-session.js); null: no such scene now.
   */
  sceneAgents?: (session: any) => void;
  designRuns?: {
    /** A run of the file's live simulation: the file it is of (null until its first save names it), who acts, this page's replica. */
    live?(): { of: string | null; principal: string; replica: string };
    list(): Promise<{ id: string; label: string; reality?: "physical" | "simulation" }[]>;
    /**
     * One run's frames; `scene`: the placed document (a ref read from the file's folder) the run is of, when it is not
     * the file's own. With them, the run's reality, when t = 0 is, and each unit's records by channel as that reality
     * admits them (`units`; world/run-units.js `unitTracks`, whose `refused` names a stream of the other reality). A
     * run with no simulation frames but units' states has one frame (`t` alone) at each state's time.
     */
    load(id: string, scene?: string): Promise<{ fields: string[]; frames: number[][]; reality?: string; started?: string; units?: Record<string, Record<string, readonly { t: string; [k: string]: unknown }[]>>; refused?: string[] } | null>;
    /** The runs of the 3D documents the file places (`refs`, read from its folder), each beside its document: they pose the units that document brings. */
    scenes?(refs: string[]): Promise<{ id: string; label: string; reality?: "physical" | "simulation"; scene: string }[]>;
    /**
     * The world beside the file whose model it is: its ref, its units where it places them (definitions named from the
     * file's folder), and its runs (`scene` the world's ref), which pose those units. Null when no world there names it.
     */
    world?(): Promise<{ ref: string; units: { id: string; name: string; device: string; position: number[]; rotation: number; tilt_deg?: number }[]; runs: { id: string; label: string; reality?: "physical" | "simulation"; scene: string }[] } | null>;
    /** The runs beside the file of worlds whose scene places aircraft at a home on the Earth: the Matrix draws them. */
    flights?(): Promise<{ id: string; label: string; reality?: "physical" | "simulation"; open: boolean; of: string; aircraft: { id: string; home: { lat: number; lon: number; alt_m: number }; device: string | null }[] }[]>;
    /** A definition as it reads (its channels, dynamics, model), or null where it does not read: what a Library drop is. */
    definition?(device: string): Promise<unknown>;
    /** A definition's model as meshes (mm, its own frame), or why it does not draw here. */
    model?(device: string): Promise<{ meshes: { name?: string; positions: ArrayLike<number>; normals?: ArrayLike<number>; color?: readonly number[] }[] } | { problem: string }>;
    /** The `.jsonl` files beside the file (its folder, `streams/`, each run's folder): candidates for a recorded track stream. */
    tracks?(): Promise<{ id: string; label: string }[]>;
    /** One of them as text (`id` as `tracks` gave it), or null when it is gone. */
    readTrack?(id: string): Promise<string | null>;
  };
  /**
   * The pane's own clock (packages/appkit/workbench/clock.js): the editor links what it replays to it, and the shell's
   * time bar scrubs, plays and pauses it. Absent outside a workbench pane (the hosted site has none).
   */
  paneClock?: PaneClock;
  /** Run ANY registered creative generative model (`@commandagi/core` `GEN_MODELS`) by id + declared
   *  inputs, through the generic dispatch (deployments/platform/cloudflare/api-worker `/generate`). The output asset lands as a Drive file
   *  whose extension matches the output kind (.ply splat, .glb mesh, .png image). Null when unconfigured. */
  runGenModel?: (req: {
    modelId: string;
    inputs: Record<string, string | number | boolean | undefined>;
    name?: string;
  }) => Promise<{
    generationId: string;
    modelId: string;
    task: string;
    output: string;
    /** Stored identity and transport header returned by the generation upload. */
    file: { id: string; name: string; type: NodeType; contentType: string };
  } | null>;
  /** The creative-model registry (`@commandagi/core` `GEN_MODELS`) — drives the data-driven editor
   *  "Generate" menu + dialog. Provided by {@link EditorHost}. */
  genModels?: readonly GenModelSpec[];
  /** Where a notebook's cells can run (the workbench, packages/appkit/workbench/app.js): a computer's `kernel` channel
   *  through the local host, under a standing grant (docs/devices.md § kernel), and the platform's serverless Python
   *  when an account is signed in. Absent: nowhere. */
  kernels?: NotebookKernels;
  /** Exit fullscreen / close the editor. */
  onClose: () => void;
  /**
   * Signal that the editor surface is fully loaded and ready to display — the heavy chunk, its WASM
   * kernel, and the opened document's first render are all done (or the load has failed and an
   * in-editor error is now showing). {@link EditorHost} holds ONE continuous loading animation over the
   * surface from the moment the editor chunk starts downloading until this fires, so the user never sees
   * the loader restart / the half-built editor chrome flash in between. Editors with a heavy internal
   * load phase (3D's OpenCASCADE kernel, Video's project decode) MUST call this; light editors need not
   * (the host lifts its loader as soon as they mount). Idempotent — call once when ready. Provided by
   * the host; absent when mounted outside {@link EditorHost}. */
  onReady?: () => void;
  /**
   * Report load progress for the host's single loading animation while the editor boots (e.g. the 65 MB
   * kernel download). `percent` is 0–100, or null for an indeterminate phase; `label` optionally
   * overrides the host's default "Loading <editor>". Only meaningful before {@link onReady} fires. */
  onLoadProgress?: (percent: number | null, label?: string) => void;
}

/**
 * What a workbench pane hands an APP that opened no file (old commandagi's tool pages: Cloud
 * Architect, Graph, Simulations, Code…). In the web app these fetched the Drive; in a pane they reach the
 * project's plain files by path (`packages/appkit/workbench/react/host.jsx` `appProps`).
 */
export interface AppSurfaceProps {
  /** False on a read-only project: `writeFile` is then absent and `onExportFile` downloads instead. */
  canEdit: boolean;
  /** Every file of the project (`scope: "folder"` — only those directly in `pathPrefix`). `id` is the path. */
  listFiles: (scope?: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  /** A file's bytes by project path, or null. */
  readFileById: (path: string) => Promise<ArrayBuffer | null>;
  /** Replace or create a file by project path; asks first when it changed since this app read it. */
  writeFile?: (path: string, data: Blob | Uint8Array | ArrayBuffer | string) => Promise<void>;
  /** A NEW file under a name nothing uses yet (`name` may carry a folder); resolves to where it landed. */
  onExportFile: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<{ id: string; name: string } | null>;
  /** Open a project file in a pane (optionally in a named editor). */
  onOpenPart: (path: string, editorId?: string) => void;
  /** The worlds realized for this folder (project, user and global merged; docs/worlds-and-runs.md). */
  listWorlds: () => WorldSummary[];
  /** Show a world in the world view; false when no world has that id. */
  openWorld: (id: string) => boolean;
  onClose: () => void;
}

/** One realized world, as an app sees it (the world view owns the full world). */
export interface WorldSummary {
  id: string;
  name: string;
  /** Whether it names real things: a world does, a design (a `.3d.tsx` shown as a world) is simulated only. */
  real: boolean;
  description: string | null;
  /** The `.3d.tsx` that models it, relative to the world's folder (`worlds/<id>/`), or null. */
  model: string | null;
  /** The world it was made from, or null. */
  from: string | null;
  /** How many units are placed in it. */
  units: number;
  /** Which realization it comes from (`project`, `user`, `global`…). */
  realizedIn: string | null;
}

// The set of fullscreen editor surfaces is declared once, in `@commandagi/document/editors`. This
// module is deliberately free of any `import()` of the editor code — it's reachable from the server
// (SSR of the Drive sheet), and pulling the editor chunks (eecircuit's 7.8 MB inlined wasm,
// OpenCASCADE glue, three, jspdf, …) into the server graph blows past Cloudflare's 10 MiB Worker
// limit. The lazy loaders live in {@link EditorHost}, mounted via `next/dynamic({ ssr: false })`.
//
// `editorSurfaceFor(fileName)` USED to be re-exported here. It is gone, and it had to be: resolving a
// file to the surface that opens it is now a query over `AppDef.opens` across the whole app registry,
// and that registry is composed ABOVE this package (`core → document → appkit-ui → app-* →
// apps-registry`). Reaching it from here is the cycle turbo refuses to build. `deployments/platform/cloudflare/web-app-worker` asks
// `resolveDocumentView` instead, which is where the question always belonged — the host decides the
// mount, the model decides the opener.
export type { CreativeEditorId as EditorSurfaceId } from "@commandagi/document/editors";

// ─── WASM kernel hosting ───────────────────────────────────────────────────────
//
// One kernel is hosted here: PlaneGCS (508 KB), served from public R2. It constrains how things move WHILE
// EDITING — a per-`pointermove` solve at ~14 ms, which is the one thing that cannot go behind a network. The b-rep
// kernel (OCCT 8, occt-wasm) is not hosted here: the workbench page runs it in its kernel worker from the
// workbench's own build, and every other caller asks the 3D service (docs/local-platform.md § kernels). The
// ngspice kernel is base64-inlined in `eecircuit-engine` itself — no hosting.
//
// Override the base with NEXT_PUBLIC_EDITOR_WASM_BASE (baked at build time).

export const EDITOR_WASM_BASE = (
  process.env.NEXT_PUBLIC_EDITOR_WASM_BASE || "https://pub-5a919857f6b647e291e0013ae60610ed.r2.dev"
).replace(/\/$/, "");
export const PLANEGCS_WASM_URL = `${EDITOR_WASM_BASE}/planegcs/planegcs.wasm`;

// PlaneGCS's emscripten glue (`planegcs_dist/planegcs.js`) calls `new URL("./", import.meta.url)` in a
// dead Node-only branch that webpack's asset parser can't resolve — and Next overrides every parser
// knob that would disable it. So the whole `@salusoft89/planegcs/dist/` tree is mirrored to R2 and
// loaded at *runtime* via `import(/* webpackIgnore: true */ PLANEGCS_INDEX_URL)` — webpack never parses
// it; native ESM resolves the relative deps against this URL. (The ngspice glue is clean → bundled.)
export const PLANEGCS_INDEX_URL = `${EDITOR_WASM_BASE}/planegcs/dist/index.js`;

/** One place a notebook can run cells. */
export interface NotebookKernelTarget {
  id: string;
  label: string;
  kind: "local" | "cloud";
  available: boolean;
  reason?: string;
}
/** A cell's outputs as the kernel reports them: printed text, errors (a traceback), the last expression's value. */
export interface NotebookKernelReply {
  status: "ok" | "error";
  n?: number;
  outputs: { kind: "text" | "error" | "result"; value: string }[];
  /** The cloud kernel's replayed session, carried back with the next cell. */
  session?: unknown;
}
export interface NotebookKernels {
  list(): Promise<NotebookKernelTarget[]>;
  execute(id: string, code: string, opts?: { cell?: string; session?: unknown }): Promise<NotebookKernelReply>;
  /** Safing: interrupt the running cell (always allowed). */
  interrupt(id: string): Promise<void>;
  /** A fresh kernel (an empty namespace). */
  restart(id: string): Promise<void>;
  /** The owner's explicit act at the page: a standing grant for the person here to run cells on a local kernel. */
  grant?(id: string, hours: number | null): Promise<unknown>;
}
