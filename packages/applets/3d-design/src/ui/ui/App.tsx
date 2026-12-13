"use client";
import { importTasks } from "./importTask";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CODE_THREED } from "../model/code-source";
import {
  Boxes,
  Brush,
  Palette,
  PencilRuler,
  Layers3,
  Play,
  Pause,
  SkipForward,
  RotateCcw,
  FileInput,
  Save,
  FileOutput,
  Film,
  SquareDashed,
} from "lucide-react";
import { toast, toastError } from "@commandagi/appkit-ui";
import { useRouter } from "next/navigation";
import { type ThreeDViewName } from "./viewportApi";
import { LAUNCH_SIM_SECONDS, launchDesignSnapshot } from "./launchSim";
import { SIM_COMMANDS_KEY, SIM_SECONDS_KEY, parseSimCommands, simSeconds } from "./simCommands";
import type { SimRecorder } from "./simCommands";
import { type RightTab } from "../store/document";
import { useDocumentStore, DocumentStoreProvider } from "../store/context";
import type { Feature } from "@commandagi/3d-core/types";
import {
  FocusFrame,
  ImportNotice,
  Ribbon,
  RibbonGroup,
  type ToolMode,
} from "@commandagi/appkit-ui";
import {
  PaneGrid,
  usePaneGrid,
  type PaneViewDef,
} from "@commandagi/appkit-ui/viewport";
import { CadLayerOverlay } from "./CadLayerOverlay";
import { useEditorModes } from "@commandagi/appkit-ui";
import { Viewport } from "./Viewport";
import { Toolbar } from "./Toolbar";
import { SketchToolbar, SketchToolOptions } from "./SketchToolbar";
import { ArmedPickPrompt, PaletteOperationPanel, useOperationCommands } from "./declaredOperations";
import { RodToolPrompt } from "./RodTool";
import { ToolSearch, useCommands } from "@commandagi/appkit-ui/studio/creative";
import { ToolOptionsBar } from "@commandagi/appkit-ui/operations";
import type { Tool } from "@commandagi/appkit-ui/operations";
import { SKETCH_TOOLS, VOLUME_TOOL } from "../../operations";
import { FeatureTree } from "./FeatureTree";
import { LibraryPanel, useLibraryInsert } from "./LibraryPanel";
import { DomainBar } from "./DomainBar";
import { WalkOverlay } from "./walk/WalkMode";
import { RightPanel } from "./RightPanel";
import { SketchPlanePrompt } from "./SketchPlanePrompt";
import { SketchPinPrompt } from "./SketchPinPrompt";
import { PlacementEditor } from "./PlacementEditor";
import { SculptMode, SculptOptions } from "./SculptMode";
import { PaintMode, PaintOptions } from "./PaintMode";
import { ThreeDTimeline } from "./ThreeDTimeline";
import { useThreeDHost, ThreeDHostProvider } from "./host";
import { ModeBanner } from "./ModeBanner";
import { runSculptCommit } from "./sculptApi";
import { runPaintCommit } from "./paintApi";
import { ExportModal } from "./ExportModal";
import { SketchView2D, useViewableSketchId } from "./SketchView2D";
import { track } from "@commandagi/appkit-ui";
import { RebuildFailureBanner } from "./RebuildFailureBanner";
import { RebuildBadge } from "./RebuildBadge";
import { HostCodeFailure } from "./HostCodeFailure";
import { isEditableTarget } from "@commandagi/appkit-ui";
import {
  parseImportFile,
  IMPORT_ACCEPT,
  IMPORT_FORMATS_LABEL,
  type ImportParsed,
} from "./importMesh";
import { ImportModal } from "./ImportModal";
import { CAPTURE_EXTS, importCadFile } from "./importFile";
import {
  createLocalCompanionReader,
  LOCAL_COMPANION_EXTS,
  localImportPrimaries,
} from "./localImportFiles";
import { useTranslations } from "../../messages";
import { DESIGN_PROFILE, type ThreeDMode, type ThreeDSurfaceProfile } from "./profile";
import { useDesignChecks } from "./useDesignChecks";
import { useLinkedSelection } from "./useLinkedSelection";

// The editor-level 3D mode vocabulary lives in ./profile, beside the thing that GATES it: which of
// these modes a mount can reach is a property of the surface (3D Design / 3D Studio), not of this
// component. Assembly was DEMOTED into the constraint dynamics node — it is no longer a mode; author
// mates in Studio → Dynamics → Constraints.

// The right inspector's tabs — driven by the app shell's right-dock tab strip (rendered in the dock
// header). Simplified to two editor tabs; the shell appends the universal "Agent" tab, giving the final
// Object · Studio · Agent strip. RightPanel stacks the folded-in sections under each. See docs/product/DESIGN.md.
// Module-level, so it can't call the translation hook itself — it holds only the id + a suffix key; the
// component below resolves the real `{id, label}` list via `t(`rightTabs.${tab.labelKey}`)` at the call site.
// Each tab wears a shell glyph (icons.js): the right dock is an icon rail (docs/regions.md).
const RIGHT_TABS_DEF: { id: RightTab; labelKey: RightTab; icon: string }[] = [
  { id: "object", labelKey: "object", icon: "box" },
  { id: "studio", labelKey: "studio", icon: "studio" },
  // What the document's declared checks found (ChecksPanel) and its fastener stacks; its dot says a problem stands.
  { id: "checks", labelKey: "checks", icon: "checks" },
  // The document's bill of materials, the roll-up the checks priced, and its sourcing routes (BomPanel).
  { id: "bom", labelKey: "bom", icon: "receipt" },
  // The document's drawing sheets (DrawingsPanel).
  { id: "drawing", labelKey: "drawing", icon: "drawing" },
  // What the edits do since the file's last commit (ChangesPanel); the viewport paints the faces that changed.
  { id: "changes", labelKey: "changes", icon: "diff" },
];

/** The header workspace-switcher button look (Sculpt / Paint). Module-level so it can't be a dep. */
/**
 * The split's view vocabulary: the standard orthographic set, iso first.
 *
 * The labels are NOT translated, deliberately — `Top` / `Front` / `Right` are axis names in a CAD
 * viewport, the same three letters a nav cube shows, and translating them would make the pane header
 * disagree with the cube face right next to it. (.old/docs/product/I18N.md §1c: what belongs to the model is
 * interpolated, not translated.)
 */
const CAD_PANE_VIEWS: readonly PaneViewDef<ThreeDViewName>[] = [
  { id: "iso", label: "Iso" },
  { id: "top", label: "Top" },
  { id: "front", label: "Front" },
  { id: "right", label: "Right" },
  { id: "left", label: "Left" },
  { id: "back", label: "Back" },
  { id: "bottom", label: "Bottom" },
];

const NO_TOOLS: readonly Tool<any>[] = [];

export function App({
  seedMode,
  profile = DESIGN_PROFILE,
}: { seedMode?: string; profile?: ThreeDSurfaceProfile } = {}) {
  const useStore = useDocumentStore();
  // ── All hooks run unconditionally, at the top, before any early return. ──────────
  const t = useTranslations("editors.3d-design.app");
  // The document's declared checks run after each edit, whether or not the checks tab is open.
  useDesignChecks();
  // A body picked in the viewport is said on the tab's linked selection (docs/regions.md § linked selection).
  useLinkedSelection();
  const checksFail = useStore((s) => (s.checks.report?.problems ?? 0) > 0);
  const kernelStatus = useStore((s) => s.kernelStatus);
  const kernelError = useStore((s) => s.kernelError);
  const mode = useStore((s) => s.mode);
  const doc = useStore((s) => s.doc);
  // DERIVED overlays — crosshairs and heatmaps. Re-read against the CURRENT document on every render;
  // `derivedNonce` is the subscription (a publish is a mutation React cannot see), never a cache key.
  const derivedNonce = useStore((s) => s.derivedNonce);
  const readDerivedAnnotations = useStore((s) => s.derivedAnnotations);
  const derivedAnnotations = useMemo(
    () => readDerivedAnnotations(),
    [readDerivedAnnotations, doc, derivedNonce],
  );
  const exitSketch = useStore((s) => s.exitSketch);
  const activeSketch = useStore((s) => s.activeSketch);
  const viewableSketch = useViewableSketchId();
  const sketchView2D = useStore((s) => s.sketchView2D);
  const editingSketchEmpty = useStore((s) => {
    const f = s.activeSketch ? s.doc.features[s.activeSketch] : undefined;
    return !f || f.type !== "sketch" || f.sketch.segmentOrder.length === 0;
  });
  const pinDraft = useStore((s) => s.pinDraft);
  const picking = useStore((s) => !!s.armedPick);

  // The dock's actual `{id, label}` right-tab list, built here (with translator access) from the
  // module-level id/key pairs above.
  //
  // MEMOIZED, like every other node/array this component hands to FocusFrame below — see the block
  // comment above `leftPanels`. This one reaches `usePanels`' dep array directly (FocusFrame names
  // `rightTabs` in it), so a fresh array per render re-registered the right dock on every render.
  const RIGHT_TABS = useMemo(
    () => RIGHT_TABS_DEF.map((tab) => ({ id: tab.id, label: t(`rightTabs.${tab.labelKey}`), icon: tab.icon, ...(tab.id === "checks" && checksFail ? { dot: true } : {}) })),
    [t, checksFail],
  );

  // Editor-level mode (object/sketch/sculpt/paint), seeded from props.mode via the SHARED mode mechanism
  // — same hook Draw/Sheet use. Distinct from the store's internal model/sketch state, which this drives.
  // A seed that names no mode of this profile falls back to the first. Mates are authored in Studio →
  // Dynamics → Constraints and solved by the constraint dynamics node.
  const {
    mode: declaredMode,
    setMode: setDeclaredMode,
    modes: SURFACE_MODES,
  } = useEditorModes<ThreeDMode>(profile.id, {
    seed: seedMode ?? null,
    fallback: profile.modes[0] ?? "object",
  });

  // ── THE SECOND GATE, and it is not belt-and-braces ────────────────────────────────────────────────
  //
  // The registry gate above is what the SWITCHER reads: `useEditorModes` seeds from
  // `editorDescriptor(profile.id).modes`, so `?mode=sculpt` on a 3D Design URL already resolves to
  // `object` and no switcher ever offers sculpt there. That is one gate, and a gate in only the
  // switcher is a gate a URL walks around — everything else that can set a mode bypasses the seed:
  // a value that outlived a descriptor edit, a ribbon button calling `setSurfaceMode` directly, a future
  // caller passing a mode in. So the surface re-checks its OWN reachable set on every render and on
  // every set, and an unreachable mode collapses to the surface's first mode rather than rendering a
  // toolset this app does not expose.
  const modeAllowed = useCallback(
    (id: ThreeDMode) => (profile.modes as readonly string[]).includes(id),
    [profile],
  );
  // THE SURFACE'S CURRENT MODE. Named `cadMode` until 2026-08-18, which was a fossil twice over: it
  // gates SCULPT and PAINT — the two creative modes, the two that mechanical design does not have —
  // and once `/app/cad` shipped it named the one 3D surface that has neither. The vocabulary it joins
  // is `ThreeDSurfaceProfile` / `ThreeDSurface`, introduced with the Design/Studio split.
  const surfaceMode: ThreeDMode = modeAllowed(declaredMode)
    ? declaredMode
    : (profile.modes[0] ?? "object");
  const setSurfaceMode = useCallback(
    (id: ThreeDMode) => {
      if (modeAllowed(id)) setDeclaredMode(id);
    },
    [modeAllowed, setDeclaredMode],
  );

  // Sketch is no longer a top-level workspace tab — it's a sub-state of the Object workspace, entered by
  // the Sketch tool (pick a plane/face) and left via "Finish Sketch". So when the user switches to a
  // non-object workspace (assembly/sculpt/material) while a sketch is open, end the sketch.
  useEffect(() => {
    if (surfaceMode !== "object" && mode === "sketch") exitSketch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceMode]);

  // ── THE COMMAND PALETTE ─────────────────────────────────────────────────────────────────────────────
  // Every declared operation of the mode opens its panel from the palette; while sketching, every sketch tool is a
  // command too, with its shortcut key (declarations: operations.ts, editor-operations.ts).
  const commandScope = useRef<HTMLDivElement>(null);
  const sketching = mode === "sketch";
  const activateTool = useCallback(
    (tool: Tool<any>) => {
      const sketchTool = SKETCH_TOOLS.find((t) => t.id === tool.id)?.sketchTool;
      if (sketchTool) useStore.getState().setSketchTool(sketchTool);
    },
    [useStore],
  );
  const commands = useOperationCommands(sketching ? "sketch" : "model", sketching ? SKETCH_TOOLS : NO_TOOLS, activateTool);
  // Ctrl+K in the editor finds them (ToolSearch, as in the creative editors); the shell's palette lists them too.
  const commandSet = useCommands(commands, { scope: commandScope });

  // ── THE TOOL STRIP (FocusFrameProps.modes) ────────────────────────────────────────────────────────
  // The surface's modes as the shell draws them — Object, Sketch and, on Studio, Sculpt and Paint —
  // straight from the registry through `useEditorModes` (already localized) and through the same
  // reachable-set gate as everything else. This REPLACES the header workspace switcher and the mode
  // name it showed in the other workspaces: one place a mode is chosen. The ModeBanner's ✓ stays the
  // way a transient mode is CONFIRMED, which is a different verb — leaving through the strip confirms
  // too (a sketch is finished, a brush session is committed), so nothing is silently discarded.
  //
  // Sketch is a strip entry even though the store keeps it as a sub-state of Object: to the hand it is
  // a mode (the 2D tools take the row), and it is entered the way the ribbon's Sketch tile enters it —
  // arm the plane pick and let the viewport's prompt take over.
  const pickingSketchPlane = useStore((s) => s.pickingSketchPlane);
  const setPickingSketchPlane = useStore((s) => s.setPickingSketchPlane);
  const toolModes = useMemo<ToolMode[]>(
    () =>
      SURFACE_MODES.filter((m) => modeAllowed(m.id as ThreeDMode)).map((m) => ({
        id: m.id,
        label: m.label,
        icon: m.icon,
        hint: m.hint,
      })),
    [SURFACE_MODES, modeAllowed],
  );
  const activeToolMode: ThreeDMode =
    mode === "sketch" || pickingSketchPlane ? "sketch" : surfaceMode;
  const selectToolMode = useCallback(
    (id: string) => {
      const target = id as ThreeDMode;
      if (target === activeToolMode) return;
      if (mode === "sketch") exitSketch();
      if (pickingSketchPlane) setPickingSketchPlane(false);
      if (surfaceMode === "sculpt") runSculptCommit();
      if (surfaceMode === "paint") runPaintCommit();
      switch (target) {
        case "sketch":
          setSurfaceMode("object");
          setPickingSketchPlane(true);
          return;
        default:
          setSurfaceMode(target);
      }
    },
    [
      activeToolMode,
      mode,
      pickingSketchPlane,
      surfaceMode,
      exitSketch,
      setPickingSketchPlane,
      setSurfaceMode,
    ],
  );
  const rebuildResult = useStore((s) => s.rebuildResult);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const rightTab = useStore((s) => s.rightTab);
  const setRightTab = useStore((s) => s.setRightTab);
  // Domain (Solid/Mesh/Volume) drives which tools the in-canvas toolband surfaces.
  const domainMode = useStore((s) => s.domainMode);
  const selectedFeature = useStore((s) => s.selectedFeature);
  const selectedBody = useStore((s) => s.selectedBody);
  const updateFeature = useStore((s) => s.updateFeature);
  const simState = useStore((s) => s.simState);
  const host = useThreeDHost();
  const importInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  // The context bridge FocusFrame applies to every node it hoists into the app shell, so the ThreeDHost is
  // re-provided wherever the shell mounts a panel/header node (see the `wrap` prop on FocusFrame below).
  const wrapHost = useCallback(
    (node: ReactNode) => (
      <DocumentStoreProvider store={useStore}>
        <ThreeDHostProvider value={host}>{node}</ThreeDHostProvider>
      </DocumentStoreProvider>
    ),
    [host, useStore],
  );
  // Derived export names come from the FILE name, not a separate document name (a part has one name).
  const fileStem = host.fileName.replace(/\.[^.]+$/, "") || host.fileName;
  void fileStem;

  // Reactive parametric optimization: when the spec's Auto is on and a non-optimizer edit lands (an
  // input feature changed), re-tune the declared parameters. Lives here (always mounted) so it fires
  // regardless of the open tab; guarded against the optimizer's own commits + geometry-free spec edits
  // so it can't loop. Debounced so a burst of edits triggers a single run.
  useEffect(() => () => useStore.getState().cancelOptimize(), []);
  const optAuto = useStore((s) => !!s.doc.optimization?.auto);
  const optLastTag = useStore((s) => s.lastTag);
  const optDocRef = useStore((s) => s.doc);
  const kernelReady = useStore((s) => s.kernelStatus === "ready");
  useEffect(() => {
    if (!optAuto || !kernelReady) return;
    if (optLastTag === "optimize" || optLastTag === "optspec") return;
    // Named away from `t` — the component already binds `t` to the translator above, and this effect is a
    // nested closure in the same component scope, so a `const t = …` here would shadow it.
    const optimizeTimeout = window.setTimeout(() => useStore.getState().runOptimizeNow(), 450);
    return () => window.clearTimeout(optimizeTimeout);
  }, [optAuto, optLastTag, optDocRef, kernelReady]);

  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  // Pervasive ANIMATION (NOT a mode): the shared Timeline is a TAB in the bottom pane, available in ALL
  // modes and opened the same way as the terminal and the graph. It needs no state here — the region
  // owns whether its tab is showing, which is exactly the state a local `animating` flag was duplicating.
  // See docs/architecture/platform/EDITORS.md (Timeline).

  // Note: kernel init + document loading is driven by ThreeDEditor (the host entry), not here —
  // it needs the fetched file bytes, which only the entry has.

  // Save: the edits are written into the code as they are made, so this waits for them (an import writes its code).
  const save = useCallback(async () => {
    if (!host.canEdit) return;
    setSaveState("saving");
    try {
      await host.onSave();
      setSaveState("saved");
      setTimeout(() => setSaveState("idle"), 1600);
    } catch (e) {
      setSaveState("idle");
      toastError(t("save.error", { error: e instanceof Error ? e.message : String(e) }));
    }
  }, [host, t]);

  // Import a file — PARSE it, then open a preview modal (configure name / mesh-vs-points, catch a wrong
  // file) before committing. STEP/IGES → exact B-rep; OBJ/STL/PLY/3MF/glTF/GLB/FBX/DAE/3DS → mesh; a
  // faceless PLY offers point-cloud import; proprietary (.blend/.f3d) is flagged with guidance.
  // A tile of the Library tab dropped on the scene is placed by its ref (LibraryPanel.tsx).
  const libraryDrop = useLibraryInsert();
  const [importPreview, setImportPreview] = useState<ImportParsed | null>(null);
  const pendingImport = useRef(importTasks(() => useStore.getState().doc.id));
  useEffect(() => () => pendingImport.current.cancel(), [doc.id]);
  const onImportFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const task = pendingImport.current.begin();
      setImportPreview(null);
      try {
        // A capture (a volume, a splat, a skeleton, a molecule…) is one feature, added at once: no preview sheet.
        const capture = files.find((f) => CAPTURE_EXTS.includes(f.name.toLowerCase().replace(/\.gz$/, "").split(".").pop() ?? ""));
        if (capture) {
          const res = await importCadFile(capture, { importThreeD: host.importThreeD, signal: task.signal });
          if (!task.current()) return;
          if (res.kind === "feature") {
            useStore.getState().addSciFeature(res.feature);
            for (const warning of res.warnings ?? []) toast(warning, "info");
          } else if (res.kind === "unsupported") toastError(res.message);
          return;
        }
        const extensions = IMPORT_ACCEPT.split(",").map((value) => value.trim().replace(/^\./, ""));
        const primaries = localImportPrimaries(files, extensions);
        const file = primaries[0];
        if (!file) {
          toastError(t("importFile.multiSelectError"));
          return;
        }
        if (primaries.length > 1) {
          toast(t("importFile.multiPreviewNotice"), "info");
        }
        const parsed = await parseImportFile(file, {
          readCompanion: createLocalCompanionReader(file, files),
          importThreeD: host.importThreeD,
          signal: task.signal,
        });
        if (!task.current()) return;
        setImportPreview(parsed);
      } catch (e) {
        if (!task.current()) return;
        toastError(
          t("importFile.readError", { error: e instanceof Error ? e.message : String(e) }),
        );
      }
    },
    [t, host.importThreeD],
  );

  // Compile the design → a sim launch artifact, provision a backend sim, and open it. Every solver
  // family runs in the one physics runtime (sim) — the same engine this editor previews with. The page steps the
  // design's own scene first, so the run the launch opens records what the simulator did (docs/worlds-and-runs.md
  // § the 3D document): a document with no body to step records no simulator, rather than naming one that never ran.
  // A person the scene's routine sends where it cannot go, warned of once each time the live world is built with it.
  const simRoutes = useStore((s) => s.simRoutes);
  useEffect(() => {
    for (const r of simRoutes)
      toastError(t(r.why === "inside" ? "simulation.routeInside" : "simulation.routeNoWay", { person: r.person, goal: r.goal + 1, do: r.do, x: r.at[0].toFixed(2), y: r.at[1].toFixed(2) }));
  }, [simRoutes]);

  const launchSimulation = useCallback(async () => {
    if (!host.onLaunchSimulation) return;
    toast(t("simulation.launching"));
    try {
      // The length and the commands are settings (apps.json 3d.simulationSeconds, 3d.simulationCommands).
      const seconds = simSeconds(host.setting?.(SIM_SECONDS_KEY, LAUNCH_SIM_SECONDS), LAUNCH_SIM_SECONDS);
      const { commands, problems } = parseSimCommands(host.setting?.(SIM_COMMANDS_KEY, []));
      for (const problem of problems) toastError(t("simulation.commandIgnored", { problem }));
      // The host opens the run, then calls this with the recorder that writes into it: each command is recorded
      // before the engine gets it (docs/worlds-and-runs.md § the 3D document).
      const simulate = async (recorder: SimRecorder) => {
        const record = (await useStore.viewport.get()?.simRecord(seconds, commands, recorder)) ?? null;
        for (const outcome of record?.commands ?? [])
          if ("rejected" in outcome)
            toastError(t("simulation.commandRefused", { verb: String(outcome.command.verb), at: outcome.at, reason: outcome.rejected }));
        return record;
      };
      const res = await launchDesignSnapshot(
        useStore.getState().doc,
        host.fileName.replace(/\.[^.]+$/, "") || t("simulation.defaultTitle"),
        host,
        simulate,
      );
      if (res?.threadId) router.push(`/run/${encodeURIComponent(res.threadId)}`);
      else toastError(t("simulation.launchGenericFailed"));
    } catch (e) {
      toastError(
        t("simulation.launchFailed", { error: e instanceof Error ? e.message : String(e) }),
      );
    }
  }, [host, router, t]);

  const onSaveClick = useCallback(() => void save(), [save]);
  // Global undo/redo + save shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
        return;
      }
      // Don't hijack undo/redo (or anything) while typing in the agent composer or any editable field.
      if (isEditableTarget(e)) return;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        useStore.getState().undo();
      } else if (
        mod &&
        (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))
      ) {
        e.preventDefault();
        useStore.getState().redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // Outputs (Create drawing / Export model / Launch simulation) no longer live in a header three-dots
  // menu — they moved into the Studio RHS tab (scene-level outputs; simulation is Studio-only, never a
  // per-part action). See RightPanel → StudioOutputs.
  const canExport = !!rebuildResult && rebuildResult.bodies.length > 0;

  // ── The viewport split ────────────────────────────────────────────────────────────
  //
  // A pane is a CAMERA on the one scene, so unlike EDA there is nothing to keep unique: two panes on
  // `front` are two cameras that happen to agree, and the split's swap-on-duplicate simply never fires.
  // What DOES need a single answer is which viewport the nav cube, the export modal and Sculpt/Paint's
  // camera hand-off act on — that is `focusThreeDViewport`, driven off the grid's focus.
  const viewportPanes = usePaneGrid<ThreeDViewName>({
    storageKey: "cagi-panes-3d",
    views: CAD_PANE_VIEWS.map((v) => v.id) as unknown as readonly [
      ThreeDViewName,
      ...ThreeDViewName[],
    ],
  });
  useEffect(() => {
    useStore.viewport.focus(`cad:${viewportPanes.focused}`);
  }, [viewportPanes.focused, viewportPanes.layout]);

  // ── FocusFrame slots ──────────────────────────────────────────────────────────────
  // Tool row: the contextual modeling/sketch toolbar, plus Save / Undo / Redo. The ViewBar
  // (display toggles / gizmo / section) stays floating over the viewport (it remains usable
  // there and overlaps the dark canvas, not the panels).
  // In-canvas tool band: just the modeling/sketch tools + undo/redo. The workspace switcher and the
  // Animate toggle now live in the app header (headerExtra / headerActions below).

  // The in-canvas toolband is DOMAIN-aware, and the domain ADDS a group — it does not replace the row.
  //
  // It used to replace it, and that is the defect this shape exists to prevent. `domainMode` is set
  // SILENTLY by `addSciFeature`: import a GLB, a human body, a point cloud or a splat and the store
  // switches domain for you. The whole parametric ribbon then vanished and the tool row became two
  // buttons — Sculpt and Paint — with no way to discover that fifty modelling operations were one
  // Part-Library tab away. Reported as "there aren't any icons in it besides undo/redo, sculpt, paint,
  // import, export", which is exactly what the mesh branch rendered.
  //
  // A domain is a claim about what you just IMPORTED, never about what you are allowed to do next: a
  // scene holding a mesh still holds its solids, and Fillet does not stop existing because a splat
  // arrived. So the parametric ribbon is unconditional and each domain contributes its own group after
  // it. Sketch remains the one true replacement — see below.
  //   • mesh   → Sculpt / Paint
  //   • volume → no group: the selected volume's display is the `volume` tool's options bar, under the ribbon
  //   • simulate → transport (play / pause / step / reset)
  const volFeat = selectedFeature ? doc.features[selectedFeature] : null;
  // Volume domain: how the selected volume is shown (MPR slices, or a marching-cubes isosurface and its threshold) is
  // the declared `volume` tool's options (operations.ts VOLUME_TOOL), drawn by the kit's options bar. Both are fields
  // of the `<volume>` in the file, so a change is an edit of the document, not a setting.
  const volumeOptions =
    domainMode === "volume" && volFeat && volFeat.type === "volume" ? (
      <ToolOptionsBar
        tool={VOLUME_TOOL}
        value={{ render: volFeat.render ?? "slices", iso: volFeat.iso ?? 0.5 }}
        onChange={(option, value) => updateFeature(volFeat.id, { [option]: value } as Partial<Feature>)}
        icons={{ render: { slices: <Layers3 size={14} />, iso: <Boxes size={14} /> } }}
        className="threed-tool-options"
      />
    ) : null;
  // The domain's own group, appended to the modelling ribbon. `null` for `solid`, which needs nothing
  // beyond the ribbon it already is.
  const domainGroup = (() => {
    switch (domainMode) {
      case "mesh":
        // Sculpt and Paint are MODES, and the tool strip is the one place a mode is chosen — a second
        // pair of buttons here was the same control twice, with no answer to which one is pressed.
        return null;
      case "volume":
        return null;
      case "simulate":
        return (
          <RibbonGroup label={t("simToolband.group")}>
            {simState === "running" ? (
              <button
                title={t("simToolband.pauseTitle")}
                onClick={() => useStore.getState().simPause()}
              >
                <Pause size={14} /> {t("simToolband.pause")}
              </button>
            ) : (
              <button
                className={simState === "paused" ? "" : "active"}
                title={t("simToolband.playTitle")}
                onClick={() => useStore.getState().simPlay()}
              >
                <Play size={14} />{" "}
                {simState === "paused" ? t("simToolband.resume") : t("simToolband.play")}
              </button>
            )}
            <button
              title={t("simToolband.stepTitle")}
              onClick={() => useStore.getState().simStep()}
            >
              <SkipForward size={14} /> {t("simToolband.step")}
            </button>
            <button
              title={t("simToolband.resetTitle")}
              onClick={() => useStore.getState().simReset()}
              disabled={simState === "stopped"}
            >
              <RotateCcw size={14} /> {t("simToolband.reset")}
            </button>
          </RibbonGroup>
        );
      default:
        return null;
    }
  })();

  const objectToolband = (
    <div className="threed-toolband-tools">
      {/* Sketch is the ONE true replacement, and it is not a domain: while a 2D profile is open the
          solid operations have nothing to act on and the sketch's own tools take the row. Every other
          state adds to the ribbon rather than taking it away. */}
      {mode === "sketch" ? <SketchToolbar /> : <Toolbar trailing={domainGroup} />}
    </div>
  );

  // IMPORT / EXPORT are TOOLS, so they sit in the tool row — pinned to its right end, where the row's
  // own content ends. They were icons in the app header, which is the file's strip (its name, its Save,
  // the shell's dock toggles): a control that acts on the DOCUMENT reads there as chrome, and it put two
  // of this editor's four everyday actions somewhere the eye goes for navigation. Present in every mode,
  // because bringing geometry in and getting it out are not mode-specific.
  // The animation timeline is the pane's own foot, opened from the file tools; this browser remembers it open.
  const [animateOpen, setAnimateOpenState] = useState(() => globalThis.localStorage?.getItem("commandagi.3d.animate") === "open");
  const setAnimateOpen = useCallback((open: boolean) => {
    setAnimateOpenState(open);
    globalThis.localStorage?.setItem("commandagi.3d.animate", open ? "open" : "closed");
  }, []);
  const fileTools = (
    <div className="threed-toolband-tools threed-toolband-files">
      <Ribbon tone="dense" overflow="menu">
        <DomainBar />
        <RibbonGroup>
          {host.canEdit && (
            <button
              type="button"
              disabled={saveState === "saving"}
              title={t("header.save")}
              onClick={onSaveClick}
            >
              <Save size={14} /> {t("header.save")}
            </button>
          )}
          {host.canEdit && (
            <button
              type="button"
              title={t("header.importTitle", { formats: IMPORT_FORMATS_LABEL })}
              onClick={() => importInputRef.current?.click()}
            >
              <FileInput size={14} /> {t("header.import")}
            </button>
          )}
          {/* ANIMATE: the timeline at the foot of this pane (FocusFrame bottomDock), 3D Studio's alone. */}
          {profile.animation && (
            <button
              type="button"
              className={animateOpen ? "active" : undefined}
              aria-pressed={animateOpen}
              title={t("header.animate")}
              aria-label={t("header.animate")}
              data-animate-toggle=""
              onClick={() => setAnimateOpen(!animateOpen)}
            >
              <Film size={14} />
            </button>
          )}
          {/* The 2D SKETCH VIEW — offered whenever there is a sketch to show (the one being edited, or
              the sketch selected in the tree). A toggle, so it lives beside the other document tools. */}
          {viewableSketch && (
            <button
              type="button"
              className={sketchView2D ? "active" : undefined}
              aria-pressed={sketchView2D}
              title={t("header.sketch2dTitle")}
              onClick={() => {
                const next = !useStore.getState().sketchView2D;
                track("sketch_view_2d_toggled", { open: next, editing: mode === "sketch" });
                useStore.getState().setSketchView2D(next);
              }}
            >
              <SquareDashed size={14} /> {t("header.sketch2d")}
            </button>
          )}
          {/* In sketch mode Export writes THE SKETCH (DXF / SVG / PDF); elsewhere it writes bodies. */}
          {mode === "sketch" && activeSketch ? (
            <button
              type="button"
              title={t("header.exportSketchTitle")}
              disabled={editingSketchEmpty}
              onClick={() => useStore.getState().openSketchExportModal(activeSketch)}
            >
              <FileOutput size={14} /> {t("header.export")}
            </button>
          ) : (
            <button
              type="button"
              title={selectedBody ? t("header.exportSelectedTitle") : t("header.exportSceneTitle")}
              disabled={
                !rebuildResult ||
                (rebuildResult.bodies.length === 0 && rebuildResult.meshBodies.length === 0)
              }
              onClick={() =>
                useStore.getState().openExportModal("model", selectedBody ? "selected" : "scene")
              }
            >
              <FileOutput size={14} /> {t("header.export")}
            </button>
          )}
        </RibbonGroup>
      </Ribbon>
    </div>
  );

  // Undo/redo are pinned at the FAR LEFT of the tool row by FocusFrame (see onUndo/onRedo below) — the
  // consistent, always-in-the-same-place home across editors — so they're no longer in this toolbar node.
  // A modal tool's options are the kit's options bar in this row (the place every creative editor docks it):
  // Sculpt's brush and Paint's tool own the row; a sketch tool's options (and a volume's) take a line of their own
  // under the ribbon (editor.css `.threed-tool-options`), so the ribbon keeps the whole first line.
  const toolbar = (
    <>
      {surfaceMode === "object" ? (
        objectToolband
      ) : surfaceMode === "sculpt" ? (
        <SculptOptions />
      ) : surfaceMode === "paint" ? (
        <PaintOptions />
      ) : null}
      {fileTools}
      {surfaceMode === "object" && mode === "sketch" && <SketchToolOptions />}
      {surfaceMode === "object" && mode !== "sketch" && volumeOptions}
    </>
  );

  // ── Everything this component hands FocusFrame is MEMOIZED, and that is load-bearing, not tidiness.
  //
  // FocusFrame names these props in the dep arrays of `usePanels` / `useHeaderActions` — controlled
  // effects. A fresh array or JSX node per render therefore re-registers this editor's panels on every
  // render; the registry's flush publishes a new panel list; and a host that subscribes to that list
  // re-renders US. That is a closed loop, and it is what "panel registry: owner … re-registered N times in
  // one frame" reports: the 3D editor crashing on open as the boundary caught it.
  // See packages/appkit/appkit-ui/regions/panels.tsx (newRegisterStorm).
  const onExit = useCallback(() => host.onClose(), [host]);
  const onUndoClick = useCallback(() => undo(), [undo]);
  const onRedoClick = useCallback(() => redo(), [redo]);
  const onRightTabChangeCb = useCallback(
    (id: string) => setRightTab(id as RightTab),
    [setRightTab],
  );
  const leftPanels = useMemo(
    () => [
      // The feature Tree and Parts list are now SEPARATE top-level sidebar tabs (Menu | Tree |
      // Parts | …) instead of sub-tabs nested under one rail. Each rides the global sidebar — so
      // re-apply the `threed-root threed-host` scope + `tab-body` here so the ported panel styles resolve.
      {
        id: "tree",
        label: t("leftPanels.tree"),
        icon: "network",
        content: (
          <div className="threed-root threed-host threed-side-host threed-side-host-right">
            <div className="tab-body">
              <FeatureTree />
            </div>
          </div>
        ),
      },
      {
        // The library (docs/regions.md § the library): the files of the folders `library.folders` names, which
        // this editor takes. A tile dragged into the scene is placed by its ref. Scene contents are the Tree tab's.
        id: "library",
        label: t("leftPanels.library"),
        content: <LibraryPanel />,
      },
    ],
    [t],
  );
  const rightPanel = useMemo(
    () => (
      // The RightDock lives OUTSIDE the outer `.threed-root` wrapper, so re-apply the `threed-root` style
      // scope here (with `threed-host` to drop its absolute fill) so the ported RightPanel styles
      // resolve in the dock. The ThreeDHostProvider bridge is applied centrally via `wrap` above.
      <div className="threed-root threed-host threed-side-host threed-side-host-right">
        <RightPanel
          host={host}
          canExport={canExport}
          // The rig rides with the timeline, because they are ONE capability: an armature you cannot key
          // over time is a skeleton with nowhere to go, and a timeline with no armature cannot pose a
          // character. Both are 3D Studio's.
          animation={profile.animation}
          onLaunchSimulation={host.onLaunchSimulation ? () => void launchSimulation() : undefined}
        />
      </div>
    ),
    [host, canExport, launchSimulation, profile.animation],
  );
  // ANIMATION is a CAPABILITY OF THE SURFACE, not of every 3D mode: available in all of 3D STUDIO's modes and in
  // none of 3D Design's (the registry NOTE beside the `3d-design` descriptor says the same). Its timeline is the
  // pane's foot: the transport's playhead is the moment the viewport shows, so it stays in sight under the canvas.
  const animateDock = useMemo(
    () => (profile.animation && animateOpen ? <ThreeDTimeline /> : undefined),
    [profile.animation, animateOpen],
  );

  return (
    <div className="threed-frame app">
      <FocusFrame
        fileName={host.fileName}
        kind={profile.kind}
        onExit={onExit}
        onRename={host.canEdit ? host.onRename : undefined}
        // The shell's save (the dot beside the name, Mod+S) is this editor's save. Without it the shell
        // writes the untitled file's own bytes — an empty file — instead of the document's code.
        onSave={onSaveClick}
        onImport={host.canEdit ? () => importInputRef.current?.click() : undefined}
        // A code document's edits are written into its file as they are made: it has nothing unsaved but a save under
        // way. An imported model (a STEP or an STL opened) is not a document in code until its save writes one.
        saveState={saveState === "idle" && CODE_THREED.test(host.fileName) ? "saved" : saveState}
        modes={toolModes}
        activeMode={activeToolMode}
        onModeChange={selectToolMode}
        toolbar={toolbar}
        onUndo={onUndoClick}
        onRedo={onRedoClick}
        canUndo={canUndo}
        canRedo={canRedo}
        // FocusFrame hoists every panel / header node below into the GLOBAL app shell, which renders
        // them OUTSIDE this editor's ThreeDHostProvider. `wrap` re-applies the provider around each hoisted
        // node (declared once here), so useThreeDHost children (FeatureTree, RightPanel's Make tab,
        // LibraryPanel, ModelGenerateDialog, the timeline…) resolve the host wherever the shell mounts them —
        // instead of throwing "must be used inside a ThreeDHostProvider" and blanking the app. See
        // FocusFrame's `wrap` prop + docs/architecture/platform/EDITORS.md (Panels + context).
        wrap={wrapHost}
        leftPanels={leftPanels}
        right={rightPanel}
        rightTabs={RIGHT_TABS}
        rightActiveTab={rightTab}
        revealRight={rightTab}
        onRightTabChange={onRightTabChangeCb}
        bottomDock={animateDock}
      >
        <div ref={commandScope} className="relative flex h-full min-h-0 w-full flex-col">
          <PaletteOperationPanel />
          <ToolSearch commands={commandSet} />
          <ImportNotice
            capability={host.capability}
            importedFrom={host.importedFrom}
            native=".3d.tsx"
          />
          {/* Canvas slot — fills the FocusFrame main area. Object/Sketch use the verbatim OCC Viewport;
              Sculpt/Paint render their own dedicated three.js surfaces (subdivision cage / decal layer).
              The OCC Viewport stays MOUNTED (hidden) across modes so the kernel + picking state survive a
              round-trip — only its visibility toggles. */}
          <div className="threed-canvas-col min-h-0 flex-1">
            <div
              className="viewport-host"
              onDragOver={libraryDrop.dragOver}
              onDrop={libraryDrop.drop}
              style={{
                display: surfaceMode === "object" || surfaceMode === "sketch" ? undefined : "none",
              }}
            >
              {/* THE SPLIT (@commandagi/appkit-ui/viewport). In CAD a pane is a CAMERA on the one scene,
                  which is the quad view every mechanical tool has had for thirty years: you place a
                  feature in iso and check it against front and right without orbiting away from what you
                  were doing. At 1x1 the grid draws no chrome at all and this is byte-for-byte the
                  viewport it was.

                  Each pane is a real `<Viewport>` — the component was already written to be
                  multi-instanced (an experiment studio's grid does it) and only its API registry
                  assumed one, which is now keyed and focus-aware. The in-canvas editors below
                  (placement gizmo, sketch-plane prompt, dimension edit) mount ONLY in the focused pane:
                  they are modal interactions with the camera the user is working in, and four of them
                  at once would be four gizmos on one body. */}
              <PaneGrid
                grid={viewportPanes}
                views={CAD_PANE_VIEWS}
                // NO per-pane view picker. A pane here is a CAMERA, and every pane already carries a
                // nav cube that shows its orientation and snaps it — so a dropdown reading "Front"
                // above a cube whose front face does the same thing is a second control for one job,
                // repeated nine times at 3x3. `CAD_PANE_VIEWS` still names each cell's OPENING camera,
                // which is what makes a 2x2 iso · top · front · right; after that the camera belongs to
                // the user and the cube is how they move it.
                viewPicker={false}
                renderPane={({ view, index, focused }) => (
                  <>
                    <Viewport
                      paneId={`cad:${index}`}
                      initialView={view}
                      derivedAnnotations={derivedAnnotations}
                    />
                    <CadLayerOverlay />
                    {focused && (
                      <>
                        <PlacementEditor />
                        <SketchPlanePrompt />
                        <SketchPinPrompt />
                        <ArmedPickPrompt />
                        <WalkOverlay />
                        <RodToolPrompt />
                      </>
                    )}
                  </>
                )}
              />
              {/* The kernel run is coalesced to one per frame (store scheduleRebuild): a quiet pulse, not a frozen UI. */}
              <RebuildBadge />
              {/* A SERVER rebuild failure: said here, over the live viewport — never over the editor.
                  Under the mode banner when one holds the same top-centre slot. */}
              <RebuildFailureBanner
                belowMode={mode === "sketch" || surfaceMode === "sculpt" || surfaceMode === "paint"}
              />
              {/* A host code part whose program failed: its words, and the body on screen labelled the last good result. */}
              <HostCodeFailure placement="viewport" />
              {/* The 2D sketch view: beside the 3D panes on a wide stage, over them on a phone. */}
              <SketchView2D />
            </div>
            {surfaceMode === "sculpt" && <SculptMode />}
            {surfaceMode === "paint" && <PaintMode />}

            {/* Ephemeral-mode banner — the single top-center exit affordance for transient modes.
                Sketch confirms via exitSketch; the workspace modes return to Object. (Plane-picking
                shows its own SketchPlanePrompt banner instead.) */}
            {mode === "sketch" ? (
              // While a pin pick or an op panel's pick is armed, its prompt IS the banner (same slot) — showing both
              // would stack two pills on the same top-center anchor.
              pinDraft || picking ? null : (
                <ModeBanner
                  title={t("modeBanner.sketch")}
                  icon={<PencilRuler size={15} />}
                  onConfirm={() => exitSketch()}
                  confirmTitle={t("modeBanner.sketchConfirm")}
                />
              )
            ) : surfaceMode === "sculpt" ? (
              <ModeBanner
                title={t("modeBanner.sculpt")}
                icon={<Brush size={15} />}
                confirmTitle={t("modeBanner.sculptConfirm")}
                onConfirm={() => {
                  runSculptCommit();
                  setSurfaceMode("object");
                }}
              />
            ) : surfaceMode === "paint" ? (
              <ModeBanner
                title={t("modeBanner.paint")}
                icon={<Palette size={15} />}
                confirmTitle={t("modeBanner.paintConfirm")}
                onConfirm={() => {
                  runPaintCommit();
                  setSurfaceMode("object");
                }}
              />
            ) : null}
          </div>

          {/* Initial-load progress is owned by the host's single continuous loader (fed via onLoadProgress),
              so App only surfaces a MID-SESSION kernel fault here — a kernel that is itself unusable, never
              a server that could not rebuild (that is RebuildFailureBanner). It covers the editor because
              the editor cannot work without it, so it must always carry a way back. */}
          {kernelStatus === "error" && (
            <div className="kernel-overlay">
              <div className="kernel-card">
                <div className="logo">3D</div>
                <div className="err">{t("kernelError", { error: kernelError ?? "" })}</div>
                <div className="kernel-actions">
                  <button
                    type="button"
                    disabled={!canUndo}
                    onClick={() => {
                      track("3d_kernel_recovery", { action: "undo" });
                      void useStore.getState().recoverKernel({ undo: true });
                    }}
                  >
                    {t("kernelRecovery.undo")}
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      track("3d_kernel_recovery", { action: "reload" });
                      void useStore.getState().recoverKernel();
                    }}
                  >
                    {t("kernelRecovery.reload")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </FocusFrame>
      <ExportModal />
      <input
        ref={importInputRef}
        type="file"
        multiple
        accept={`${IMPORT_ACCEPT},${[...CAPTURE_EXTS, ...LOCAL_COMPANION_EXTS].map((extension) => `.${extension}`).join(",")},.gz`}
        style={{ display: "none" }}
        onChange={(e) => {
          void onImportFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {importPreview && (
        <ImportModal
          key={`${importPreview.kind}:${importPreview.name}`}
          parsed={importPreview}
          onClose={() => setImportPreview(null)}
        />
      )}
    </div>
  );
}
