"use client";

// EdaEditor — fullscreen circuit editor surface.
//
// Ported from the standalone `eda-x` Next.js app. The hard-won engine/lib code
// (sexpr parser, DRC, ERC, zone-fill, autoroute, shove, diff-pair, length-tune,
// fabrication exports, SPICE) is preserved verbatim under ./lib + ./render. Only
// the UI shell is restyled to our monochrome design system, and all file I/O is
// rewired to the Drive contract (url / onSave / onExport).
//
// A CIRCUIT IS CODE: a schematic (`<name>.sch.tsx`, `.sch.py` or `.sch.rs`) and its board (`<name>.pcb.tsx`, naming
// its schematic), docs/formats.md § circuits. The files run in the sandbox, their graph is the document (one OP-GRAPH,
// `../model/circuit`), and every edit is written back into the file it changes (`model/code-document.ts`) as the
// gesture ends. Then the files run again; the view changes only when they declare something other than what it shows.
// A change to a file from elsewhere (an agent, a text editor) is read and drawn the same way. The board views edit the
// document itself (`lib/model/board-view.ts`). The KiCad schematic drawing a circuit carries (an attached file) is
// edited as its text and re-imported (`withSchematicText`), and written to that file.
//
// KiCad is an IMPORT and an EXPORT. A KiCad file opens as an import; its first save writes the circuit in code beside it
// (`model/circuit-code.ts`) and never writes over the KiCad files.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./editor.css";
import { useTranslations } from "../messages";
import { ChangesPanel, marksOf, useCircuitChanges } from "./components/ChangesPanel";
import { CircuitBomTab } from "./components/CircuitBomTab";
import { useCircuitLinked } from "./lib/circuit-linked";
import { sheetView } from "./lib/sheet-view";
import type { PcbAssemblyDraft } from "./components/PcbAssemblyEditor";
import type { ThreeDSceneProps } from "@commandagi/app-3d-design/ui/ThreeDScene";
import { attachedSpiceRefusal } from "../model/spice-bindings";
import { createSaveAsHandoff, createSheetEditor, serialDocumentWriter } from "./lib/sheet-editor";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { ShellLibrary } from "@commandagi/appkit-ui";
import { BOARD_ACCEPTS, KICAD_SCH_ACCEPTS, SHEET_ACCEPTS } from "./lib/library-files";
import { usePublishDeixisPicker } from "@commandagi/appkit-ui/editorDeixis";
import { pickFromActiveEdaView } from "./deixis";
import {
  CodeSourceBanners,
  FocusFrame,
  ImportNotice,
  ModeSwitcher,
} from "@commandagi/appkit-ui";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import { codeSession } from "@commandagi/document/code/session";
import { namedText } from "@commandagi/appkit-ui/codeSession";
import {
  PaneGrid,
  usePaneLayoutChoice,
  usePaneGrid,
  type PaneViewDef,
} from "@commandagi/appkit-ui/viewport";
import { track, usePublishEditorGraph } from "@commandagi/appkit-ui";
import {
  circuitSubstanceChanged,
  edaRegistry,
  readNets,
  NET_NODE_TYPE,
  readParts,
  readSources,
  boardParams,
} from "@commandagi/app-eda/model/circuit";
import { codeBlockView, mergeCodeBlockView, type OpGraph, type OpRegistry } from "@commandagi/document/graph";
import { runInWorker, workerCodeRun } from "@commandagi/document/code";
import { sourceBeside } from "../model/code-parts";
import { circuitSession, codeKindOf, codeStem, type CircuitCode, type CodeDeps, type CodeFile } from "../model/code-document";
import { circuitToCode } from "../model/circuit-code";
import type { CodeParam, GraphNode } from "@commandagi/document/graph";
import { useEditorModes } from "@commandagi/appkit-ui";
import { LoadingSquare } from "@commandagi/appkit-ui";
import { Icons, type DropMenuItem } from "@commandagi/ui";
import type { ReadSibling } from "./lib/drive-libs";
// Importing this module self-registers the tscircuit → EDA schematic importer (run in-browser) so it
// appears in the generic "Import…" menu via `importersFor(kind, "eda")`. Other EDA importers register
// the same way and show up automatically — the Import UI is registry-driven, not hardcoded.
import "./importers/tscircuit";
import {
  boardText,
  importReport,
  looseEdaExtension,
  projectText,
  schematicText,
  withSchematicText,
  type EdaDocument,
} from "@commandagi/app-eda/model/package";
import { availableCircuitStem, circuitStem, importCircuitFile } from "@commandagi/app-eda/model/files";
import { projectBoard } from "../lib/model/board-view";
import { boardStep, exportObj } from "../lib/export/model3d";

// Heavy views are dynamically imported so their WASM/three deps only load when
// the matching tab is opened.
import { lazy, Suspense } from "react";
import { literals } from "@commandagi/document/graph";
const PcbEditor = lazy(() => import("./components/PcbEditor"));
const SchEditor = lazy(() => import("./components/SchEditor"));
const Board3D = lazy(() => import("./components/Board3D"));
const FabPanel = lazy(() => import("./components/FabPanel"));
const PlotPanel = lazy(() => import("./components/PlotPanel"));
const BoardSetupPanel = lazy(() => import("./components/BoardSetupPanel"));
const ProjectMetaView = lazy(() => import("./components/ProjectMeta"));
const ImportSheet = lazy(() => import("./components/ImportSheet"));
const SheetView = lazy(() => import("./components/SheetView"));
const SurfaceBoardEditor = lazy(() => import("./components/SurfaceBoardEditor"));
const PcbAssemblyEditor = lazy(() => import("./components/PcbAssemblyEditor"));

type Tab = "overview" | "pcb" | "sch" | "3d" | "surfaces" | "assembly" | "setup" | "fab";

/** The split's view vocabulary — the same six views, in the order a fresh 2x2 seeds them. Board and
 *  schematic lead because "these two, side by side" is the whole reason a board designer splits. */
const PANE_VIEWS = [
  "pcb",
  "sch",
  "3d",
  "surfaces",
  "assembly",
  "overview",
  "setup",
  "fab",
] as const satisfies readonly Tab[];

/** Spatial workspaces bleed to the pane's edges; document-like views inset into the pane-free column. */
function viewIsFullBleed(view: Tab): boolean {
  return (
    view === "pcb" || view === "sch" || view === "3d" || view === "surfaces" || view === "assembly"
  );
}

/**
 * What the document holds, for the content-gating, and the attached KiCad texts the schematic and
 * project views read. The document itself is the op-graph in `docRef`.
 */
interface Loaded {
  /** Whether the circuit has a planar board for the board views. */
  board: boolean;
  /** The attached schematic drawing, or null when the circuit was never given one. */
  schText: string | null;
  /** The attached `.kicad_pro`, or null. */
  proText: string | null;
  /** Attached symbol/footprint library file names. */
  libraries: string[];
}

function viewsOf(doc: EdaDocument): Loaded {
  const board = boardParams(doc);
  return {
    board: !!board && !board.surfaceMount,
    schText: schematicText(doc),
    proText: projectText(doc),
    libraries: readSources(doc)
      .filter((s) => s.params.role === "library")
      .map((s) => s.params.name),
  };
}

export default function EdaEditor({
  // Defaulted so a host that mounts the editor without a file gets an honest "no file" state, not a crash.
  url = "",
  fileId = "",
  fileName = "",
  canEdit,
  capability = "own",
  importedFrom,
  mode: modeHint,
  onSave,
  onRename,
  onExport,
  onExportFile,
  readSibling,
  writeSibling,
  resolveProject,
  listFiles,
  readFileById,
  observeThreeD,
  accountServices = true,
  untitled = false,
  nameDocument,
  onOpenPart,
  onClose,
  onReady,
  watchFile,
  designDiff,
  mountLibrary,
  refTo,
  linked: linkedChannel,
  linkedFrom,
}: EditorSurfaceProps) {
  const t = useTranslations("editors.eda.edaEditor");
  // A circuit in code (`.sch.tsx`, `.sch.py`, or a `.pcb.tsx` beside its schematic): the files are the source of truth.
  const codeKind = codeKindOf(fileName);
  const codeFile = codeKind !== null;
  const stem = codeFile ? codeStem(fileName) : circuitStem(fileName);
  const looseExtension = looseEdaExtension(fileName);
  // A loose KiCad member is an IMPORT: its first save writes the circuit in code beside it, never over the source.
  const importingLooseFile = looseExtension != null || capability === "import";
  // A circuit is edited by writing its files, beside the document.
  const effectiveCanEdit = canEdit && !!writeSibling;
  const sourceLabel =
    importedFrom ??
    (looseExtension === "kicad_sch"
      ? t("source.kicadSchematic")
      : looseExtension === "kicad_pcb"
        ? t("source.kicadPcb")
        : looseExtension === "kicad_pro"
          ? t("source.kicadProject")
          : t("source.kicad"));

  // The full EDA document (all sub-docs + libs) is the source of truth for a save-back repack. Kept in a
  // ref so a save merges the freshly-edited sub-doc text without re-rendering the live sub-editor (which
  // owns its own undo stack); `loaded` is the render-facing snapshot.
  const docRef = useRef<EdaDocument | null>(null);
  /** The same document, as state — the node editor renders it, so it cannot live in a ref alone. */
  const [doc, setDoc] = useState<EdaDocument | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const writeDocument = useRef(serialDocumentWriter()).current;
  // One mount, one document (`url`).
  const docScope = url;
  const saveAsHandoff = useMemo(() => createSaveAsHandoff(), [docScope]);
  const accessRef = useRef({ scope: docScope, canEdit: effectiveCanEdit });
  accessRef.current = { scope: docScope, canEdit: effectiveCanEdit };
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const pendingSymbol = useRef<{ part: string; unit?: number } | null>(null);
  /** The focused sheet's or board's insert, for the library tab's Enter and double click. */
  const libraryInsert = useRef<((address: string) => void) | null>(null);
  const [, sheetChanged] = useState(0);
  // Lift the host's single loading animation once the container has decoded + its view chunks are warm
  // (or the open failed) — the host holds its loader over this booting editor until then, so the user
  // sees one continuous loader rather than it handing off to (and restarting as) our own.
  useEffect(() => {
    if (loaded || error) onReady?.();
  }, [loaded, error, onReady]);
  // Generic registry-driven "Import…" sheet (foreign formats → schematic, e.g. tscircuit .tsx).
  const [importOpen, setImportOpen] = useState(false);

  const [assemblyDraft, setAssemblyDraft] = useState<PcbAssemblyDraft>();
  const read: ReadSibling = readSibling;
  const observeDoc: ThreeDSceneProps["observe"] = useMemo(
    () =>
      observeThreeD && fileId
        ? (text, digest, signal, parts) =>
            observeThreeD(fileId, text, digest, signal, parts) as ReturnType<
              NonNullable<ThreeDSceneProps["observe"]>
            >
        : undefined,
    [observeThreeD, fileId],
  );
  // CODE PARTS (docs/wave-h.md §3): a `code` node's file runs in the sandbox (a fresh worker per run, no network,
  // cached by content hash + inputs), and what it declares is merged into the circuit under the node's id.
  const codeRun = useMemo(() => workerCodeRun(read), [read]);
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  // CODE IS THE SOURCE OF TRUTH: an edit to what a file declares is written into the file. One the file cannot say
  // (a computed attribute, a loop, the board) is refused where it is made, with the reason: not applied, the views
  // go back to the document as it is (`engineRev` remounts the engines that held the edit), and the file is offered.
  const [blocked, setBlocked] = useState<{ reason: string; source: string | null } | null>(null);
  const [engineRev, setEngineRev] = useState(0);
  /** Why `next` cannot be written into the code it changes, or null. An import is written as code when it is saved. */
  const codeRefusal = useCallback(
    (next: EdaDocument): { reason: string; source: string | null } | null => {
      const r = sessionRef.current?.refusalOf(next);
      return r ? { reason: r.reason, source: r.at ?? fileName } : null;
    },
    [fileName],
  );
  const blockDeclared = useCallback(
    (next: EdaDocument): boolean => {
      const refused = codeRefusal(next);
      if (!refused) return false;
      setBlocked(refused);
      setEngineRev((n) => n + 1);
      if (docRef.current) setLoaded(viewsOf(docRef.current));
      return true;
    },
    [codeRefusal],
  );
  /** The board's admission: an edit the code cannot say is put back by the board's own store, and the banner names
   *  the file to edit. The view is not remounted, so the board's undo history survives the refusal. */
  const admitBoardEdit = useCallback(
    (next: EdaDocument): string | null => {
      const refused = codeRefusal(next);
      if (refused) setBlocked(refused);
      return refused?.reason ?? null;
    },
    [codeRefusal],
  );
  /** How a circuit in code reads its files and runs them (a fresh sandbox per run). */
  const codeDeps = useMemo<CodeDeps>(
    () => ({
      read: async (path) => {
        const raw = await read(path).catch(() => null);
        return raw == null ? null : new TextDecoder().decode(raw);
      },
      run: async (path, source, inputs) => (await runInWorker({ path, source, inputs: inputs ?? {} })).graph,
      code: codeRun,
    }),
    [read, codeRun],
  );
  const sheetRef = useRef<{ adopt(next: EdaDocument, opts?: { saved?: boolean; clear?: boolean }): void } | null>(null);
  /** Show what the code declares now, keeping the sheet's history (its last edit is what the code now says). */
  const adoptCode = useCallback((graph: EdaDocument, saved: boolean) => {
    sheetRef.current?.adopt(graph, { saved });
    docRef.current = graph;
    setDoc(graph);
    setLoaded(viewsOf(graph));
  }, []);
  // A CIRCUIT IN CODE runs on the one session loop (`codeSession`) over its files (a board and the schematic it names):
  // each edit is written into the files that say it, and they run again; the view changes only when they then say
  // something else. A change to any of them from elsewhere (an agent, a text editor) is drawn, and the history starts
  // again.
  // A new schematic is not a file yet: its edits are held in the session until its first save names it.
  const unnamed = useRef(untitled);
  if (!untitled) unnamed.current = false;
  const session = useMemo(() => {
    if (!codeFile) return null;
    const files = circuitSession(fileName, {
      ...codeDeps,
      // The circuit is its files: a change to the schematic alone is read with the board, not only on reopen.
      ...(watchFile ? { watchFile } : {}),
      write: async (path, text) => {
        if (unnamed.current) return;
        if (!writeSibling) throw new Error(t("code.notWritable", { file: path }));
        await writeSibling(path, text, "text/plain");
      },
    });
    return codeSession<EdaDocument, CircuitCode, CodeFile[]>({
      ...files,
      read: async () => (unnamed.current ? [{ path: fileName, text: "" }] : files.read()),
      shown: () => docRef.current,
      onDiffer: (declared, edited) => {
        if (docRef.current === edited) adoptCode(declared.graph, true);
      },
      onOutside: (declared) => {
        sheetRef.current?.adopt(declared.graph, { saved: true, clear: true });
        docRef.current = declared.graph;
        setDoc(declared.graph);
        setLoaded(viewsOf(declared.graph));
        setError(null);
        setBlocked(null);
      },
      onRefused: (reason, edited, declared, at) => {
        setBlocked({ reason, source: at ?? fileName });
        if (declared && docRef.current === edited) adoptCode(declared.graph, true);
      },
      onProblem: setCodeProblem,
    });
  },
    // The session lives as long as the circuit is open here. It names its files (a board and the schematic it names
    // hold each other's names), so a circuit is never renamed under it: the shell renames the pair and opens the editor
    // again from the files (workbench/bundled.js rename).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [codeFile, fileName, codeDeps],
  );
  const sessionRef = useRef(session);
  sessionRef.current = session;
  /** Write `next` into the code it changed, then run the code and show what it declares (the session's queue). */
  const writeCode = useCallback(
    (next: EdaDocument) => {
      if (!session) return;
      session.write(next);
      // The files say what the views show: they stay as they are, marked saved.
      void session.settled().then(() => {
        if (docRef.current === next) sheetRef.current?.adopt(next, { saved: true });
      });
    },
    [session],
  );
  // AN OUTSIDE CHANGE TO THE CODE (an agent, a text editor) is read and drawn once the files are open.
  const opened = !!loaded;
  useEffect(() => (session && opened ? session.watch() : undefined), [session, opened]);
  // The code opens beside this pane in the code editor (a `.sch.tsx` would otherwise open here again).
  const openCode = useCallback(
    (source: string) => onOpenPart?.(sourceBeside(fileId, source), "code"),
    [onOpenPart, fileId],
  );
  const writeCodeRef = useRef(writeCode);
  writeCodeRef.current = writeCode;
  const codeRefusalRef = useRef(codeRefusal);
  codeRefusalRef.current = codeRefusal;
  // A code block's ports in the graph dock: the parameters its file declared the last time it ran.
  const codeParamsOf = useCallback(
    (node: GraphNode): Record<string, CodeParam> | undefined => {
      const source = node.inputs.source;
      return typeof source === "string" ? codeRun.paramsOf(source) : undefined;
    },
    [codeRun],
  );
  // The parameters a code file stopped declaring: their ports and the values left on the node are stale.
  const codeDroppedParamsOf = useCallback(
    (node: GraphNode): readonly string[] | undefined => {
      const source = node.inputs.source;
      return typeof source === "string" && node.type === "code" ? codeRun.droppedParamsOf(source) : undefined;
    },
    [codeRun],
  );

  /**
   * (a) — THE NATIVE SHEET, when this document authors one.
   *
   * `schematicText` is `exportKicadSch`, which returns the ATTACHED `.kicad_sch` verbatim and `null`
   * when there is none — so before this, a document whose schematic was AUTHORED on the op-graph
   * (W13's `model/schematic/`) had no schematic surface at all and the `sch` tab was simply absent.
   * The mode is "the schematic"; WHICH surface serves it is a question about what the document
   * carries, and the two are mutually exclusive by construction (`readNets` refuses a document that
   * holds both an authored sheet and stored net nodes).
   */
  const sheet = useMemo(
    () =>
      doc
        ? sheetView(doc, {
            // Keep the authoring surface after deleting its last placement. Imported drawings and
            // stored-net documents retain their existing consumer; never place a second connectivity model.
            allowEmpty:
              !importingLooseFile &&
              schematicText(doc) == null &&
              !Object.values(doc.nodes).some((node) => node.type === NET_NODE_TYPE),
          })
        : null,
    [doc, importingLooseFile],
  );

  // The natural default view (before the container resolves): board, else schematic, else overview.
  const kindDefault: Tab = loaded?.board ? "pcb" : loaded?.schText || sheet ? "sch" : "overview";

  // Whether a given view is currently meaningful (the content-gating: a view shows only when the document
  // holds what it draws). Drives both the mode pill and the mode hook.
  //
  // OVERVIEW is the one that is always true, and that is what makes it the floor: it summarizes the
  // CIRCUIT — the op-graph the file is — so it has something to say about every circuit, including one
  // that is only a netlist. Every other view needs a board or a drawing.
  const isAvailable = useCallback(
    (id: Tab): boolean => {
      const l = loaded;
      // Nothing is known before the document is read: every view is still possible. Answering "no" here made
      // the mode hook snap a seeded `mode` (a board opened as its board) to the overview before the load.
      if (!l && !error) return true;
      switch (id) {
        case "overview":
        case "assembly":
          return true;
        case "surfaces":
          return !!doc;
        case "pcb":
          return !!l?.board;
        case "sch":
          // EITHER surface serves this mode: an authored sheet, or an imported drawing.
          return !!l?.schText || !!sheet;
        case "3d":
          return !!l?.board;
        case "setup":
          // The net classes and the thickness are the board's.
          return !!l?.board;
        case "fab":
          return !!l?.board;
      }
    },
    [loaded, sheet, error, doc],
  );

  // EDA uses the SAME registry + seed + hook abstraction as Draw/Sheet/Studio/3D — and now renders it the
  // same way too: the shared ModeSwitcher pill in the tool row (see `toolbar` below), not a header tab strip.
  const {
    mode: tab,
    setMode: setTab,
    available,
  } = useEditorModes<Tab>("eda", {
    seed: modeHint,
    fallback: kindDefault,
    isAvailable,
  });

  // ── The SPLIT (1x1 / 2x2 / 3x3), shared with every other editor that has more than one view of its
  // artifact (@commandagi/appkit-ui/viewport). EDA is the case the split is most obviously FOR: a board
  // designer works the schematic and the layout together, and a tab strip makes that an alternation.
  //
  // The header tabs stay authoritative for the FOCUSED pane, so nothing about the unsplit editor
  // changes: at 1x1 there is exactly one pane, it shows `tab`, and the grid renders no chrome of its
  // own. Split, the header tab retargets whichever pane you last touched.
  const paneGrid = usePaneGrid<Tab>({ storageKey: "cagi-panes-eda", views: PANE_VIEWS });
  const grid = useMemo(
    () => ({
      ...paneGrid,
      setView: (index: number, view: Tab) => {
        paneGrid.setView(index, view);
        if (index === paneGrid.focused) setTab(view);
      },
      focus: (index: number) => {
        if (index === paneGrid.focused) return;
        paneGrid.focus(index);
        const next = paneGrid.cells[index]?.view;
        if (next) setTab(next);
      },
    }),
    [paneGrid, setTab],
  );
  // The split picker as a DESCRIPTOR — the kit owns the control AND its strings.
  const paneLayout = usePaneLayoutChoice(grid.layout, grid.setLayout);
  // The other direction: the frame's tab strip, a deep link, or the availability gate moved `tab`, so
  // the focused pane follows. Guarded by equality, so this and the wrapper above cannot ping-pong.
  useEffect(() => {
    if (paneGrid.cells[paneGrid.focused]?.view !== tab) paneGrid.setView(paneGrid.focused, tab);
  }, [tab, paneGrid]);

  // Which views a pane may be pointed at. `available: false` keeps a view LISTED but unpickable while
  // its sub-document is missing — dropping it from the list instead would make every pane's menu
  // reflow as the container resolves.
  const paneViews = useMemo<PaneViewDef<Tab>[]>(
    () =>
      PANE_VIEWS.map((id) => ({
        id,
        label: available.find((m) => m.id === id)?.label ?? id,
        available: isAvailable(id),
      })),
    [available, isAvailable],
  );

  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): delegate to the ACTIVE VIEW, which owns the selection +
  // canvas hit-testing the shell can't see (see ./deixis) — so a gesture over the board resolves to the
  // footprint/net it covers. Falls back to naming the view when no view has registered (fab / files / 3d).
  usePublishDeixisPicker(`eda:${fileId}`, (region) => {
    const fromView = pickFromActiveEdaView(region);
    if (fromView.length) return fromView;
    return [{ path: tab, label: `the ${tab} view`, kind: "eda-view" }];
  });

  // A circuit in code opens through its session (a board with the schematic it names). A loose KiCad project member is
  // imported with any same-stem siblings; its first save writes the circuit in code, never over the source.
  useEffect(() => {
    let alive = true;
    setLoaded(null);
    setDoc(null);
    docRef.current = null;
    pendingSymbol.current = null;
    setError(null);
    (async () => {
      try {
        if (!url) throw new Error("No circuit file was given to this editor.");
        if (codeFile) {
          const graph = await session!.open();
          if (!alive) return;
          docRef.current = graph;
          setDoc(graph);
          await import("./components/SheetView").catch(() => {});
          if (!alive) return;
          setLoaded(viewsOf(graph));
          return;
        }
        if (!looseExtension) throw new Error(t("error.notCircuit", { file: fileName }));
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!alive) return;
        const eda = await importCircuitFile(bytes, fileName, read, {
          sourceId: fileId ? `kicad:${fileId}` : undefined,
          locator: fileId ? `drive:${fileId}` : undefined,
          mode: "linked",
          refreshPolicy: "manual",
        });
        if (!alive) return;
        docRef.current = eda;
        setDoc(eda);
        // Preload the view chunks BEFORE revealing — otherwise the inner <Suspense> below would pop its
        // OWN loader the moment `loaded` flips (after the host lifts its single loader), reading as a
        // second loading animation. Warming them means Suspense resolves synchronously → one clean reveal.
        await Promise.all([
          import("./components/PcbEditor"),
          import("./components/SchEditor"),
          import("./components/ProjectMeta"),
        ]).catch(() => {});
        if (!alive) return;
        setLoaded(viewsOf(eda));
        // IMPORT is a user-facing action with an outcome worth measuring: whether a real KiCad project
        // came across, and how much of it had to ride as an opaque payload. A gap we never counted is a
        // question about the importer we could never answer later.
        const imported = looseExtension ? importReport(eda) : null;
        if (imported) {
          track("eda_kicad_import", {
            fileId,
            from: looseExtension,
            connectivity: imported.connectivity.from,
            disagreements: imported.connectivity.disagreements.length,
            carriedForms: imported.carried.reduce((n, r) => n + r.count, 0),
            carriedKinds: imported.carried.length,
            attached: imported.attached.length,
            gaps: imported.gaps.length,
            parts: readParts(eda).length,
            nets: readNets(eda).length,
          });
        }
        // The initial view is chosen by the shared mode hook (seed = props.mode, fallback = kindDefault),
        // and kept valid by the hook's availability effect once the container resolves.
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // One mount, one document (`url`), read through its session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, read, codeFile, session]);

  // A circuit in code is written as each edit is made; an import is written as code on its first save.
  const persistDoc = useCallback(
    async (next: EdaDocument) => {
      // A circuit in code is written as each edit is made: saving waits for those writes. A new schematic is named now
      // (the shell opens the editor again on the file it names).
      if (session) {
        await session.settled();
        if (!unnamed.current) return;
        const given = nameDocument ? await nameDocument() : fileName;
        if (!given) return;
        await onSave(namedText(session.current()?.text[0]?.text ?? "", fileName, given), "text/plain");
        unnamed.current = false;
        return;
      }
      next = docRef.current ?? next;
      const write = () =>
        writeDocument(async () => {
          if (!mountedRef.current || accessRef.current.scope !== docScope || !accessRef.current.canEdit)
            throw new Error(t("error.closedOrReadOnly"));
          if (!writeSibling) throw new Error(t("error.importNeedsFiles"));
          // THE IMPORT, SAVED AS CODE: the schematic, the board and the libraries their parts name, beside the KiCad
          // files under a stem that collides with nothing. The KiCad files the circuit carries are named, not copied.
          const siblings = (await listFiles?.("folder").catch(() => [])) ?? [];
          const newStem = availableCircuitStem(fileName, siblings.map((file) => file.name));
          const attachments = new Map<string, string>();
          for (const m of ((next.meta?.imports as { members?: { fileName: string; role: string }[] }[] | undefined)?.[0]?.members ?? [])) {
            if (m.role === "schText") attachments.set("schematic.kicad_sch", m.fileName);
            if (m.role === "proText") attachments.set("project.kicad_pro", m.fileName);
          }
          const r = await circuitToCode(next, newStem, codeDeps, { attachments });
          if (r.kind === "refused") throw new Error(t("error.notCode", { reason: r.reason }));
          // Libraries first, the schematic and the board last: a file is written after the files it names.
          const order = (path: string) => (/\.pcb\.tsx$/.test(path) ? 2 : /\.sch\.tsx$/.test(path) ? 1 : 0);
          for (const f of [...r.files].sort((a, b) => order(a.path) - order(b.path))) await writeSibling(f.path, f.text, "text/plain");
          // The circuit in code owns every later save. Closing this import leaves the KiCad files as they were.
          const opens = r.files.find((f) => /\.pcb\.tsx$/.test(f.path)) ?? r.files[0]!;
          onOpenPart?.(opens.path, "eda");
          onClose?.();
        });
      return saveAsHandoff.run(write);
    },
    [fileName, listFiles, onClose, onOpenPart, writeSibling, docScope, writeDocument, saveAsHandoff, session, codeDeps, nameDocument, onSave, t],
  );
  // Publish immediately, but serialize only the IO. A queued old snapshot must never rewind the UI.
  const saveDoc = useCallback(
    async (next: EdaDocument) => {
      if (blockDeclared(next)) return;
      docRef.current = next;
      setDoc(next);
      writeCode(next);
      await persistDoc(next);
    },
    [persistDoc, blockDeclared, writeCode],
  );
  const persistRef = useRef(persistDoc);
  persistRef.current = persistDoc;
  const sheetEditor = useMemo(() => {
    if (!docRef.current) return null;
    return createSheetEditor({
      graph: () => docRef.current!,
      canEdit: () =>
        mountedRef.current && accessRef.current.scope === docScope && accessRef.current.canEdit,
      // What the code cannot say is refused before the edit is taken (`admit`); the rest is written into the code.
      admit: (next) => codeRefusalRef.current(next)?.reason ?? null,
      publish: (next) => {
        docRef.current = next;
        setDoc(next);
        setLoaded(viewsOf(next));
        writeCodeRef.current(next);
      },
      persist: (next) => persistRef.current(next),
      pendingSymbol: () => pendingSymbol.current,
      changed: () => {
        if (mountedRef.current && accessRef.current.scope === docScope)
          sheetChanged((n) => n + 1);
      },
    });
    // Keep history when another pane repaints the graph, reset when the document is replaced.
  }, [docScope, doc != null]);
  sheetRef.current = sheetEditor;
  // The board views edit the document and hand up the edited document.
  const saveBoard = useCallback(
    async (next: OpGraph) => {
      setLoaded(viewsOf(next));
      await saveDoc(next);
    },
    [saveDoc],
  );
  // A BOARD EDIT, as the gesture ends. An edit the code cannot say (an attribute it computes, the board itself) is
  // taken back by the board with its own history intact, and the banner names the file to edit. This covers the edits
  // the board's admission could not judge yet (a write still in flight), and it never remounts the views.
  const boardEdited = useCallback(
    async (next: OpGraph) => {
      const refused = codeRefusal(next);
      if (refused) {
        setBlocked(refused);
        boardApi.current?.discardLastEdit();
        return;
      }
      setLoaded(viewsOf(next));
      await saveDoc(next);
    },
    [codeRefusal, saveDoc],
  );
  // Saving the schematic is KiCad's own "update from schematic": the drawing is replaced AND its
  // connectivity is re-imported into the graph. That direction has an inverse; the other one does not.
  const saveSch = useCallback(
    async (newSch: string) => {
      const cur = docRef.current;
      if (!cur) return;
      const next = withSchematicText(cur, newSch);
      setLoaded(viewsOf(next));
      await saveDoc(next);
    },
    [saveDoc],
  );

  // Spatial workspaces can use the full stage and remain pannable underneath the shell's stained-glass
  // docks. Document-like views cannot: their fixed text, forms, and tables must be inset into the
  // pane-free column or substantive content becomes unreachable beneath those docks.
  const engineView = tab === "pcb" || tab === "sch";

  // EDA's panels are welded into the verbatim ported engine (PcbEditor/SchEditor), so rather than
  // refactor them we hand the engine shell-owned DOM targets and it portals its left (Layers/Objects)
  // into a global-sidebar tab, its right (Actions/Selection/Board/Nets) into the right inspector dock,
  // and its TOOL ROW into the FocusFrame tool row — so EDA shares the universal rail instead of owning
  // the screen. Callback-ref state so the engine re-renders its portals once the shell mounts the targets
  // (which stay mounted across tab switches, hidden when inactive — see SidebarBody — so the portals
  // never lose their target).
  const [leftEl, setLeftEl] = useState<HTMLElement | null>(null);
  const [rightEl, setRightEl] = useState<HTMLElement | null>(null);
  const [toolbarEl, setToolbarEl] = useState<HTMLElement | null>(null);
  // The right dock's two tabs on an engine view of a circuit in code: the engine's inspector, and the Changes tab (what
  // the edits do since the file's last commit). While Changes shows, the engine's inspector portal target is unmounted
  // (the engine waits for it) and the sheet and the board paint what changed.
  const [rightTab, setRightTab] = useState<"inspector" | "changes" | "bom">("inspector");
  const changesTab = codeFile && engineView;
  const changesOpen = changesTab && rightTab === "changes";
  // The BOM tab (CircuitBomTab.tsx) and the tab's linked selection: a part picked on the sheet or the board marks its
  // line, a line chosen lights its parts (docs/regions.md § linked selection).
  const bomOpen = engineView && rightTab === "bom";
  const linked = useCircuitLinked(linkedChannel, linkedFrom ?? "eda", doc ?? null);
  const changes = useCircuitChanges(designDiff, changesOpen, doc);
  const changeMarks = changesOpen ? marksOf(changes) : null;

  // The active engine view (PCB/Schematic) hands its save fn up via onReady so the app-header Save can
  // drive it (the lighter tabs have nothing to save). Cleared whenever we leave an engine view.
  const saveApi = useRef<{ save: () => Promise<void> } | null>(null);
  /** The board's take-back of an edit the code refused (it keeps the board's view and history). */
  const boardApi = useRef<{ discardLastEdit: () => void } | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (tab === "surfaces") saveApi.current = sheetEditor;
    else if (tab !== "pcb" && tab !== "sch") saveApi.current = null;
    setSaveState("idle");
  }, [tab, sheetEditor]);
  const headerSave = useCallback(async () => {
    if (!saveApi.current) return;
    setSaveError(null);
    setSaveState("saving");
    try {
      await saveApi.current.save();
      setSaveState("saved");
      window.setTimeout(() => setSaveState("idle"), 1600);
    } catch (error) {
      setSaveState("idle");
      setSaveError(error instanceof Error ? error.message : t("error.saveFailed"));
    }
  }, [t]);

  // ── 3D model export: build a real 3D file (STEP solid / OBJ mesh) from the board and write it to the
  // Drive, so the PCB can be viewed in 3D as its own file and linked into a 3D assembly as a placement.
  const [export3dState, setExport3dState] = useState<null | string>(null);
  const export3d = useCallback(
    async (format: "step" | "obj") => {
      if (!loaded?.board || !docRef.current) return;
      setExport3dState(t("export3d.building", { format: format.toUpperCase() }));
      try {
        const doc = projectBoard(docRef.current);
        const data = format === "obj" ? exportObj(doc) : boardStep(doc, { name: stem }).text;
        const name = `${stem}.${format}`;
        const contentType = format === "obj" ? "text/plain" : "application/step";
        // Prefer onExportFile so we get the new file's id and can open it in a tab.
        const created = onExportFile
          ? await onExportFile(data, name, contentType)
          : (await onExport(data, name, contentType), null);
        if (created && onOpenPart) {
          onOpenPart(created.id);
          setExport3dState(t("export3d.opened", { name }));
        } else {
          setExport3dState(t("export3d.saved", { name }));
        }
        window.setTimeout(() => setExport3dState(null), 3200);
      } catch (e) {
        setExport3dState(
          t("export3d.failed", { message: e instanceof Error ? e.message : String(e) }),
        );
        window.setTimeout(() => setExport3dState(null), 4000);
      }
    },
    [loaded, stem, onExport, onExportFile, onOpenPart, t],
  );

  // Import a foreign format (tscircuit .tsx, …) → schematic: merge it into THIS circuit as its
  // schematic sub-document and immediately show it in the Schematic tab. Generic — the Import sheet lists
  // every registered EDA importer for the picked file's kind, so new importers light up here automatically.
  const onImported = useCallback(
    async (schText: string) => {
      const cur = docRef.current;
      if (!cur) return;
      const next = withSchematicText(cur, schText);
      await saveDoc(next);
      setLoaded(viewsOf(next));
      setTab("sch");
    },
    [saveDoc, setTab],
  );

  // The three-dots More menu: import foreign formats + download the circuit's two files. Editor-specific
  // Save / Export still live inside each tab's own tools (verbatim handlers).
  const menu: DropMenuItem[] = useMemo(() => {
    const items: DropMenuItem[] = [];
    // Import mutates this container, so it is available only with edit permission + Drive read primitives.
    if (effectiveCanEdit && listFiles && readFileById) {
      items.push({ label: t("menu.import"), onSelect: () => setImportOpen(true) });
    }
    if (loaded) {
      const download = (data: BlobPart, name: string, type: string, format: string) => {
        const blob = new Blob([data], { type });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        URL.revokeObjectURL(a.href);
        track("eda_export", { fileId, format });
      };
      // A circuit is its files: the opened one, then the schematic a board names. An import is its KiCad files.
      if (codeFile)
        items.push({
          label: t("menu.downloadCircuitFiles"),
          onSelect: () => {
            for (const f of session?.current()?.text ?? []) if (!f.part && !f.attachment) download(f.text, f.path.split("/").pop()!, "text/plain", "code");
          },
        });
      // Interop is the whole reason to support KiCad, so the export is a first-class action rather than
      // a thing that only happens implicitly. The board is written FROM the circuit; the schematic is the
      // one this project carries, because a drawing cannot be synthesized from a netlist.
      if (loaded.board) {
        items.push({
          label: t("menu.exportBoard"),
          onSelect: () => {
            if (!docRef.current) return;
            try {
              const text = boardText(docRef.current);
              if (text != null) download(text, `${stem}.kicad_pcb`, "text/plain", "kicad_pcb");
            } catch (error) {
              setSaveError(error instanceof Error ? error.message : String(error));
            }
          },
        });
      }
      if (loaded.schText != null) {
        items.push({
          label: t("menu.exportSchematic"),
          onSelect: () => download(loaded.schText!, `${stem}.kicad_sch`, "text/plain", "kicad_sch"),
        });
      }
      // The board's 3D model: a STEP solid or an OBJ mesh, written beside the circuit.
      if (loaded.board) {
        items.push({ label: t("export3d.step"), disabled: !!export3dState, onSelect: () => export3d("step") });
        items.push({ label: t("export3d.obj"), disabled: !!export3dState, onSelect: () => export3d("obj") });
      }
    }
    return items;
  }, [
    export3d,
    export3dState,
    loaded,
    fileId,
    fileName,
    importingLooseFile,
    stem,
    effectiveCanEdit,
    listFiles,
    readFileById,
    t,
    codeFile,
  ]);

  // The RHS details/info panel — pushed into the app shell's RightDock (the "same RHS, new tabs"
  // mapping). The PCB/Schematic tools/properties live inside their own self-contained editor bodies
  // (the verbatim engine UI), so this dock carries the project-level facts.
  const infoRow = (k: string, v: string) => (
    <div className="flex items-center justify-between gap-3 py-1.5 text-[13px]">
      <span className="text-muted shrink-0">{k}</span>
      <span className="text-text truncate text-right">{v}</span>
    </div>
  );

  /** What the KiCad import could not carry natively — shown, never swallowed. */
  const report = useMemo(() => (doc ? importReport(doc) : null), [doc]);

  const info = (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {infoRow(t("info.file"), fileName)}
        {doc && infoRow(t("info.parts"), String(readParts(doc).length))}
        {doc && infoRow(t("info.nets"), String(readNets(doc).length))}
        {infoRow(t("info.board"), loaded?.board ? t("info.yes") : "—")}
        {infoRow(t("info.schematic"), loaded?.schText != null ? t("info.yes") : "—")}
        {infoRow(t("info.project"), loaded?.proText != null ? t("info.yes") : "—")}
        {loaded &&
          loaded.libraries.length > 0 &&
          infoRow(t("info.libraries"), String(loaded.libraries.length))}
        {infoRow(t("info.editable"), effectiveCanEdit ? t("info.yes") : t("info.readOnly"))}
        {report && (
          <div className="border-line mt-4 border-t pt-3">
            {/* WHAT THE IMPORT COULD NOT CARRY NATIVELY. Silence here would be the one unacceptable answer:
                a reader has to be able to see what rode across as an opaque payload and what is absent. */}
            <div className="text-text-strong pb-1 text-[13px] font-semibold">
              {t("info.importedFromKicad")}
            </div>
            {infoRow(t("info.connectivityFrom"), report.connectivity.from)}
            {report.connectivity.disagreements.length > 0 &&
              infoRow(
                t("info.disagreementsLabel"),
                t("info.disagreements", { count: report.connectivity.disagreements.length }),
              )}
            {report.carried.length > 0 &&
              infoRow(
                t("info.carriedVerbatim"),
                t("info.carriedSummary", {
                  count: report.carried.reduce((n, r) => n + r.count, 0),
                  kinds: report.carried.length,
                }),
              )}
            {/* AND WHAT IT REFUSED TO CARRY. A drop that is not shown is a lossy round-trip
                pretending to be a lossless one — and this one is deliberate: a zone's
                `filled_polygon`s are the fill ENGINE's output, derived from the outline and every
                other copper on the board, so KiCad itself discards them on edit. The reader is told
                the count and told they come back on open. */}
            {report.dropped.length > 0 &&
              infoRow(
                t("info.droppedDerived"),
                t("info.droppedSummary", {
                  count: report.dropped.reduce((n, r) => n + r.count, 0),
                }),
              )}
            {report.attached.map((a) => infoRow(t("info.attached"), a.name))}
            {report.gaps.map((gap, i) => (
              <p key={i} className="text-muted py-1 text-[12px] leading-snug">
                {gap}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // ── The hood's Graph tab ─────────────────────────────────────────────────────────────────────────
  // A circuit IS a graph, and now it is literally THE DOCUMENT — so the shell's Graph tab publishes the
  // document itself over the same ACTIVE-EDITOR-GRAPH channel Draw/Video/Music/3D use. No projection, no
  // read-only lock, no confirm sheet: an edit here is an edit to the file, exactly as it is everywhere else.

  /** COMMIT A GRAPH EDIT — the document, written into its code (a code part's file runs again with it). */
  const commitGraph = useCallback(
    async (next: EdaDocument) => {
      setLoaded(viewsOf(next));
      await saveDoc(next);
    },
    [saveDoc],
  );

  /**
   * ONE PANE'S CONTENT.
   *
   * `hosted` is the focused pane, and it is the only one that may touch the shell's singletons: the
   * left/right dock portal targets and the header Save's `saveApi`. Two PCB editors both portalling
   * their Layers rail into the one sidebar tab would render on top of each other, and two both claiming
   * `saveApi` would make ⌘S write whichever mounted last. (Two editors over the SAME buffer is
   * prevented a level up: the split swaps rather than duplicates a visible view — see `assignView`.)
   */
  const renderView = (view: Tab, hosted: boolean) => {
    if (!loaded) return null;
    return (
      <Suspense
        fallback={
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
            <LoadingSquare label={t("loading.editor")} />
          </div>
        }
      >
        {view === "surfaces" && doc && sheetEditor && (
          <SurfaceBoardEditor
            graph={doc}
            canEdit={effectiveCanEdit}
            readSibling={read}
            observeThreeD={observeDoc}
            toolbarTarget={hosted ? toolbarEl : null}
            rightTarget={hosted ? rightEl : null}
            onChange={(next) => sheetEditor.edit(() => next)}
            onUndo={() => sheetEditor.undo()}
            onRedo={() => sheetEditor.redo()}
            canUndo={sheetEditor.state().canUndo}
            canRedo={sheetEditor.state().canRedo}
          />
        )}
        {view === "assembly" && (
          <PcbAssemblyEditor
            initialDraft={assemblyDraft}
            onDraftChange={setAssemblyDraft}
            canEdit={effectiveCanEdit}
            readSibling={read}
            writeSibling={writeSibling}
            observeThreeD={observeDoc}
            leftTarget={hosted ? leftEl : null}
          />
        )}
        {view === "overview" && doc && (
          <ProjectMetaView doc={doc} proText={loaded.proText} name={stem} />
        )}

        {view === "pcb" && loaded.board && doc && (
          <PcbEditor
            key={`pcb:${engineRev}`}
            graph={doc}
            name={codeFile ? fileName : `${stem}.pcb.tsx`}
            canEdit={effectiveCanEdit}
            onSave={saveBoard}
            // An edit the code cannot say is refused in the board's own store, so the board (and its undo history)
            // stays as it is, and the banner names the file to edit. The save's refusal below is the last line.
            admit={admitBoardEdit}
            // A board in code is written as each edit ends, not on Save.
            onEdit={codeFile ? (next) => void boardEdited(next) : undefined}
            onExport={onExport}
            readSibling={read}
            leftTarget={hosted ? leftEl : null}
            rightTarget={hosted ? rightEl : null}
            toolbarTarget={hosted ? toolbarEl : null}
            onReady={(api) => {
              boardApi.current = api;
              if (hosted) saveApi.current = api;
            }}
            fileId={fileId}
            listFiles={listFiles}
            accountServices={accountServices}
            changes={changeMarks}
            refTo={refTo}
            libraryInsert={hosted ? libraryInsert : undefined}
            linked={linked}
          />
        )}

        {view === "sch" && loaded.schText == null && sheet != null && sheetEditor && doc && (
          <SheetView
            key={`${docScope}:${engineRev}`}
            view={sheet}
            graph={doc}
            editor={sheetEditor}
            canEdit={effectiveCanEdit}
            toolbarTarget={hosted ? toolbarEl : null}
            chooseSymbol={(symbol) => {
              pendingSymbol.current = symbol;
            }}
            readSibling={read}
            writeSibling={writeSibling}
            code={codeFile}
            stem={stem}
            onReady={(api) => {
              if (hosted) saveApi.current = api;
            }}
            changes={changeMarks}
            rightTarget={hosted ? rightEl : undefined}
            refTo={refTo}
            libraryInsert={hosted ? libraryInsert : undefined}
            linked={linked}
          />
        )}

        {view === "sch" && loaded.schText != null && (
          <SchEditor
            spiceRefusal={attachedSpiceRefusal(doc)}
            key={`sch:${engineRev}`}
            text={loaded.schText}
            name={`${stem}.kicad_sch`}
            canEdit={effectiveCanEdit}
            onSave={saveSch}
            onExport={onExport}
            readSibling={read}
            rightTarget={hosted ? rightEl : null}
            toolbarTarget={hosted ? toolbarEl : null}
            onReady={(api) => {
              if (hosted) saveApi.current = api;
            }}
            refTo={refTo}
            libraryInsert={hosted ? libraryInsert : undefined}
          />
        )}

        {view === "3d" && loaded.board && doc && (
          <div style={{ position: "absolute", inset: 0 }}>
            <Board3D
              fileId={fileId}
              observeThreeD={observeThreeD}
              circuit={doc}
              name={`${stem} PCB assembly`}
              readSibling={read}
              readFileById={readFileById}
              resolveProject={resolveProject}
              listFiles={listFiles}
              canEdit={effectiveCanEdit}
              leftTarget={hosted ? leftEl : null}
              rightTarget={hosted ? rightEl : null}
              // THE SAME DOOR THE 2D BOARD EDITOR SAVES THROUGH. A placement gesture in PCB mode
              // writes a MATE PARAMETER, and the mate parameter is written back into the part's
              // placement here, so it survives the next render.
              onSave={saveBoard}
              // A placement the code cannot say is refused before the save, so the board views are not remounted and
              // the 2D board's own history survives (the sheet editor's `admit`, `PcbEditor`'s `admit`).
              admit={admitBoardEdit}
            />
            {/* Saving the 3D model is a rare act: the ⋯ menu's (docs/regions.md § toolbars are icons). Its progress shows here. */}
            {export3dState && (
              <div className="eda-3d-export cagi-stage-safe-center" role="status">
                <span className="eda-3d-export-status">{export3dState}</span>
              </div>
            )}
          </div>
        )}

        {view === "setup" && loaded.board && doc && (
          <BoardSetupPanel graph={doc} saveBoard={saveBoard} canEdit={effectiveCanEdit} />
        )}

        {view === "fab" && loaded.board && doc && (
          <div className="container">
            <h2 style={{ marginTop: 0 }}>{t("fab.title")}</h2>
            <p className="muted">{t("fab.description")}</p>
            <FabPanel graph={doc} stem={stem} onExport={onExport} />
            <div style={{ marginTop: 24 }}>
              <PlotPanel graph={doc} stem={stem} kind="pcb" onExport={onExport} />
            </div>
            {loaded.schText != null && (
              <div style={{ marginTop: 16 }}>
                <PlotPanel text={loaded.schText} stem={stem} kind="sch" onExport={onExport} />
              </div>
            )}
          </div>
        )}
      </Suspense>
    );
  };

  const body = error ? (
    <div className="eda-body cagi-stage-inset">
      <div className="loading" style={{ color: "var(--red)" }}>
        {t("error.openFailed", { message: error })}
      </div>
    </div>
  ) : !loaded ? (
    // Host-owned loader (onReady from EditorHost) keeps ONE loader up over this booting editor, so we
    // skip our own here to avoid a second, restarting animation. Standalone mounts still show it.
    <div className="eda-body cagi-stage-inset">
      {!onReady && (
        <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
          <LoadingSquare label={t("loading.file", { name: fileName })} />
        </div>
      )}
    </div>
  ) : (
    <PaneGrid
      grid={grid}
      views={paneViews}
      renderPane={({ view, focused }) => (
        // Spatial workspaces can use the full stage and remain pannable underneath the shell's
        // stained-glass docks. Document-like views cannot: their fixed text, forms and tables must be
        // inset into the pane-free column or substantive content becomes unreachable beneath them.
        <div className={viewIsFullBleed(view) ? "eda-canvas-host" : "eda-body cagi-stage-inset"}>
          {renderView(view, focused)}
        </div>
      )}
    />
  );

  // Shell-owned slots the engine portals into: the PCB Layers/Objects rail becomes a global-sidebar tab
  // (only the PCB view has a left rail), and on an engine view the right inspector dock hosts the engine's
  // own right panel (Actions/Selection/Board/Nets) via a portal; on the lighter views it shows the project
  // Details. We always pass the (possibly null) `leftEl`/`rightEl` targets so the engine knows it's HOSTED:
  // when a dock slot isn't mounted (e.g. the inspector drawer is closed on a narrow viewport), the engine
  // renders that panel as nothing and waits for the portal target — it never reverts inline into the canvas.
  // Each host re-applies the `.eda-root` scope so the ported `.side-panel` styles resolve.
  // The library (docs/regions.md § the library): the files of the folders `library.folders` names that the focused
  // view takes. A tile dropped on the sheet or the board is named in the circuit by its ref (lib/library-files.ts).
  const libraryAccepts =
    tab === "pcb" ? BOARD_ACCEPTS : tab === "sch" ? (loaded?.schText != null ? KICAD_SCH_ACCEPTS : SHEET_ACCEPTS) : null;
  const libraryPanel = useMemo(() => libraryAccepts
    ? [
        {
          id: "library",
          label: t("leftPanels.library"),
          content: (
            <ShellLibrary
              mount={mountLibrary}
              accepts={libraryAccepts}
              onInsert={(address) => libraryInsert.current?.(address)}
              // The open circuit is not offered to itself.
              hide={(address) => !!refTo && refTo(address) === fileName}
              unavailable={t("leftPanels.libraryUnavailable")}
              className="eda-library"
            />
          ),
        },
      ]
    : [], [libraryAccepts, mountLibrary, refTo, fileName, t]);
  const leftPanels = useMemo(() =>
    tab === "pcb" || tab === "3d"
      ? [
          {
            id: "layers",
            label: "Layers",
            content: (
              <div
                className="eda-root eda-portal-host"
                ref={setLeftEl}
                style={{ height: "100%" }}
              />
            ),
          },
          ...libraryPanel,
        ]
      : tab === "assembly"
        ? [
            {
              id: "assembly",
              label: "Assembly",
              icon: "box",
              content: (
                <div
                  className="eda-assembly eda-assembly-portal-host"
                  ref={setLeftEl}
                  style={{ height: "100%" }}
                />
              ),
            },
          ]
        : libraryPanel, [tab, libraryPanel]);
  const hasRightPortal = engineView || tab === "surfaces" || tab === "3d";
  // One array while the tabs stay the same: a fresh one each render registers the right dock again (FocusFrame).
  const detailsLabel = t("rightTabs.details"), changesLabel = t("rightTabs.changes"), bomLabel = t("rightTabs.bom");
  const rightTabs = useMemo(
    () =>
      engineView
        ? [
            { id: "inspector", label: detailsLabel, icon: "sliders" },
            { id: "bom", label: bomLabel, icon: "receipt" },
            ...(changesTab ? [{ id: "changes", label: changesLabel, icon: "history" }] : []),
          ]
        : undefined,
    [engineView, changesTab, detailsLabel, changesLabel, bomLabel],
  );
  const right = bomOpen && doc ? (
    <div className="eda-root eda-portal-host" style={{ height: "100%" }}>
      <CircuitBomTab graph={doc} linked={linked} />
    </div>
  ) : changesOpen ? (
    <div className="eda-root eda-portal-host" style={{ height: "100%" }}>
      <ChangesPanel changes={changes} hosted={!!designDiff} />
    </div>
  ) : hasRightPortal ? (
    <div className="eda-root eda-portal-host" ref={setRightEl} style={{ height: "100%" }} />
  ) : loaded ? (
    info
  ) : undefined;

  // ── THE TOOL ROW, learned from 3D ───────────────────────────────────────────────────────────────
  //
  // FocusFrame's `toolbar` slot is the one strip that carries `cagi-stage-inset`: on the promoted stage
  // it squeezes to the pane-free column while the canvas keeps bleeding under the docks. EDA had nothing
  // in it. Its tools were drawn INSIDE the engine's own body — i.e. inside the full-bleed canvas — so the
  // left nav ate the tool palette and the right dock ate the layer/net/grid pickers, and the wider the
  // board, the more of the row was under glass. The board and schematic engines now portal that verbatim
  // band up here (the same seam their side panels already cross), so nothing in it can sit under a pane.
  //
  // The mode pill leads the row, the way every other multi-mode editor does it (Music/3D). It replaces
  // the header tab strip: a view switcher is chrome that belongs with the tools it changes, and the
  // header goes back to being the file's — name, Save, ⓘ, More. It also gets the switcher onto a PHONE
  // at all: FocusFrame's header tab strip is `hidden sm:flex`, so on a narrow screen EDA's views had no
  // control anywhere and the editor opened on one view for good.
  // Where the circuit's source is: one header control per code file (the board's, the schematic's, or a code part's),
  // its name beside the code glyph, the sentence as its tooltip; it opens the code. The header
  // is the file's chrome, so the tool row keeps its width for tools. The alerts stay as banners above the body.
  const sources: PanelControl[] = (
    codeFile
      ? ((session?.current()?.declared.files ?? [{ path: fileName }]) as CodeFile[])
          .filter((s) => !s.attachment)
          .map((s) => ({
            code: s.path,
            source: s.path,
            // A code part's file declares parts of the circuit; the others are its schematic and board.
            of: s.part ? null : codeKindOf(s.path),
          }))
      : []
  ).map(({ code, source, of }) => {
    const said = t(of === "pcb" ? "code.boardSource" : of === "sch" ? "code.source" : "code.declared", {
      file: source,
    });
    const hint = onOpenPart ? `${said} ${t("code.openTheCode")}.` : said;
    const icon = <Icons.Code className="h-4 w-4" />;
    return onOpenPart
      ? {
          id: `code:${code}`,
          label: source,
          hint,
          icon,
          emphasis: "labeled" as const,
          group: "code",
          onSelect: () => openCode(source),
        }
      : { kind: "readout" as const, id: `code:${code}`, label: source, hint, icon, text: source };
  });
  const toolbar = loaded ? (
    <>
      <ModeSwitcher<Tab> modes={available} active={tab} onChange={setTab} compact />
      {engineView && (
        <span aria-hidden className="bg-line mx-1 h-6 w-px flex-shrink-0 self-center" />
      )}
      {/* The engine's portal target. `.eda-root` re-applies the scoped styles the ported `.eda-toolrow`
          needs; `.eda-toolbar-slot` strips the band chrome (surface + bottom rule) that FocusFrame's own
          row already draws, so the two don't stack into a double-height header. */}
      <div className="eda-root eda-toolbar-slot" ref={setToolbarEl} />
    </>
  ) : undefined;

  return (
    <div className="eda-root relative h-full w-full" data-op-root="">
      {/* Headless — it renders nothing and only publishes the circuit graph to the host, exactly like
          3D's FeatureGraphDock. Mounted only when there IS a graph, because publishing is what turns the
          Graph tab from "not yet" into the live board. */}
      {doc && (
        <CircuitGraphPublisher
          fileId={fileId}
          doc={doc}
          onCommit={commitGraph}
          onError={setSaveError}
          codeParams={codeParamsOf}
          codeDroppedParams={codeDroppedParamsOf}
        />
      )}
      <FocusFrame
        fileName={fileName}
        kind="Circuit"
        onExit={onClose}
        onRename={effectiveCanEdit && !importingLooseFile ? onRename : undefined}
        onSave={tab === "pcb" || tab === "sch" || tab === "surfaces" ? headerSave : undefined}
        // A circuit in code takes each edit into its file as it is made: nothing is unsaved but a save under way.
        saveState={saveState === "idle" && codeFile ? "saved" : saveState}
        canSave={effectiveCanEdit && (tab === "pcb" || tab === "sch" || tab === "surfaces")}
        toolbar={toolbar}
        // The split picker rides in the header's icon cluster, beside the ⓘ and More — it changes what
        // the main area IS, which is chrome, not a tool that acts on the document. It is a CHOICE
        // descriptor (docs/architecture/platform/APPLET_SPEC.md §8): a closed set with one selected, so the shell
        // renders it, sheds it into the menu on a narrow row, and can read out which split is on.
        headerActions={loaded ? [...sources, paneLayout] : undefined}
        menu={menu}
        leftPanels={leftPanels}
        revealLeft={tab === "assembly" ? "assembly" : undefined}
        right={right}
        rightTabs={rightTabs}
        rightActiveTab={engineView ? rightTab : undefined}
        onRightTabChange={(id) => setRightTab(id === "changes" || id === "bom" ? id : "inspector")}
      >
        <div className="flex h-full min-h-0 flex-col">
          <ImportNotice
            capability={importingLooseFile ? "import" : capability}
            importedFrom={sourceLabel}
            native=".sch.tsx"
          />
          <CodeSourceBanners
            file={null}
            problem={codeProblem}
            blocked={blocked?.reason ?? null}
            onOpen={onOpenPart && blocked?.source ? () => openCode(blocked.source!) : undefined}
            onDismissProblem={() => setCodeProblem(null)}
            onDismissBlocked={() => setBlocked(null)}
          />
          {saveError && (
            <div
              role="alert"
              className="border-bad bg-panel text-bad flex shrink-0 items-center justify-between gap-3 border-b px-3 py-2 text-xs"
            >
              <span>{saveError}</span>
              <button
                type="button"
                className="text-muted hover:text-text"
                onClick={() => setSaveError(null)}
              >
                {t("dismiss")}
              </button>
            </div>
          )}
          {/* A flex COLUMN, not a block. Before the split, `body` was `.eda-canvas-host` itself and its
              `height: 100%` resolved against this definite-height flex item. PaneGrid sits in between
              now and fills its area with `flex-1`, which a block parent ignores — so the grid took
              `height: auto`, every row sized to its content (a pane header and one line of text), and
              `height: 100%` inside it resolved against auto. Measured: the 2x2 grid was 93px with 18px
              panes, and at 1x1 the canvas host was 0. */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{body}</div>
        </div>
      </FocusFrame>
      {effectiveCanEdit && listFiles && readFileById && (
        <Suspense fallback={null}>
          <ImportSheet
            open={importOpen}
            onClose={() => setImportOpen(false)}
            listFiles={listFiles}
            readFileById={readFileById}
            onImported={onImported}
          />
        </Suspense>
      )}
    </div>
  );
}

/**
 * Publish the circuit to the host's ACTIVE-EDITOR-GRAPH channel for as long as it is the open document —
 * the same headless pattern 3D uses (`FeatureGraphDock`), and the reason the bottom pane's Graph tab
 * needs no EDA-specific code: it renders whatever the active editor published.
 *
 * NATIVELY EDITABLE. The graph is not derived from anything and is not written back into anything: it IS
 * the circuit. So there is no `projection` declaration and no `readOnly` — `readOnly` on the handle means
 * PERMISSION now, and this document is the user's to write. A part with no placement is a state the file
 * can hold, so the node editor's add menu is a real one; only the KiCad EXPORT refuses it, and says so.
 *
 * The graph lives in state here because the node editor also writes node POSITIONS into it. Those are
 * part of the document too, but a Drive round trip per animation frame of a drag is not a save anybody
 * wants — so a drag updates the working copy and rides along with the next real edit.
 * `circuitSubstanceChanged` is the line between the two.
 */
function CircuitGraphPublisher({
  fileId,
  doc,
  onCommit,
  onError,
  codeParams,
  codeDroppedParams,
}: {
  fileId: string;
  doc: EdaDocument;
  onCommit: (next: EdaDocument) => Promise<void>;
  onError: (message: string) => void;
  codeParams: (node: GraphNode) => Record<string, CodeParam> | undefined;
  codeDroppedParams: (node: GraphNode) => readonly string[] | undefined;
}) {
  const registry = useMemo<OpRegistry>(() => edaRegistry(doc), [doc]);
  const parts = useMemo(() => readParts(doc).length, [doc]);
  const nets = useMemo(() => readNets(doc).length, [doc]);

  // Reaching the Graph tab is a real funnel step — an editor whose hood has nothing in it is the state
  // this whole feature exists to remove, so "an EDA document published a graph, and how big it was" is
  // the measurement that says whether it did. Once per document, not per rebuild.
  useEffect(() => {
    track("editor_graph_published", {
      editorId: "eda",
      fileId,
      source: "code",
      parts,
      nets,
      editable: true,
    });
  }, [fileId, parts, nets]);

  const [graph, setGraph] = useState<OpGraph>(doc);
  const graphRef = useRef(doc);
  // A freshly re-read document replaces the working copy: the file changed under us (a save from the PCB
  // view, an agent, a co-editor), and that is the document, not a rival to it.
  useEffect(() => {
    graphRef.current = doc;
    setGraph(doc);
  }, [doc]);

  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const errorRef = useRef(onError);
  errorRef.current = onError;

  // A code node is ONE block here: the parts its file declares are not the document's to rearrange or edit,
  // so they are hidden from the graph and put back unchanged under whatever the edit did.
  const mutate = useCallback((fn: (g: OpGraph) => OpGraph) => {
    const prev = graphRef.current;
    const view = codeBlockView(prev);
    const edited = fn(view);
    if (edited === view) return;
    const next = mergeCodeBlockView(prev, edited);
    graphRef.current = next;
    setGraph(next);
    if (!circuitSubstanceChanged(prev, next)) return;
    void commitRef.current(next).catch((err) => {
      // Put the graph back: the file did not take the edit, so the picture must not claim it did — and
      // say what happened, in the editor's own banner, rather than letting it fail in silence.
      graphRef.current = prev;
      setGraph(prev);
      errorRef.current(err instanceof Error ? err.message : String(err));
    });
  }, []);

  const shown = useMemo(() => codeBlockView(graph), [graph]);
  usePublishEditorGraph({
    id: doc.id,
    title: "Circuit",
    graph: shown,
    mutate,
    registry,
    codeParams,
    codeDroppedParams,
  });
  return null;
}
