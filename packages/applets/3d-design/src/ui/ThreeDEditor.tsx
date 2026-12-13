"use client";
/**
 * 3D editor surface — the cad-x B-rep parametric 3D app (OCCT 8 and PlaneGCS WASM
 * kernels, Three.js viewport, Zustand document store) ported into CommandAGI as a fullscreen
 * editor. The engine/kernel/model/store code is preserved verbatim; only the UI shell is
 * restyled to our design system and the file I/O is rewired from browser download/upload to the
 * Drive host callbacks ({@link EditorSurfaceProps}).
 *
 * On mount it fetches the file bytes and loads them into the store:
 *   - `<name>.3d.tsx` (the 3D document is code) → run in the sandbox → store doc, then the kernel rebuilds it;
 *     each edit is written back into the file (`./model/code-document.ts`).
 *   - any supported foreign CAD/mesh/scientific format → the shared importer → a persistent document
 *     feature. Save writes a new `<name>.3d.tsx` beside it; it never overwrites the foreign source.
 *
 * ONE SURFACE: its modes and capabilities are a `profile` ({@link ThreeDSurfaceProfile}, `./ui/profile`).
 *
 * MULTI-MODE: the registry descriptor declares `modes`, so `App` drives the shared `useEditorModes`
 * hook off `profile.id`. `object` = solid/feature part modeling; `sketch` = the focused 2D constrained
 * sketch view; `sculpt` = a Catmull-Clark subdivision modeler and `paint` = decals/text/vectors
 * projected onto the model. Assembly mates are the constraint dynamics node. ANIMATION is not a mode:
 * it is a CAPABILITY of the profile — the shared Timeline in the FocusFrame bottom pane plus the
 * armature panel. This surface consumes {@link EditorSurfaceProps}'
 * native/import contract and surfaces the import notice. See docs/architecture/platform/EDITORS.md (Modes +
 * Timeline + References).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TrackReplayWiring } from "./ui/TrackReplayPanel";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { WalkDoors } from "./ui/host";
import { usePublishDeixisPicker } from "@commandagi/appkit-ui/editorDeixis";
import { usePublishEditorAnnotations } from "@commandagi/appkit-ui/editorAnnotations";
import { CodeSourceBanners, refusalWords, usePublishEditorGraph, useReadOnly } from "@commandagi/appkit-ui";
import { useTranslations } from "../messages";
import { App } from "./ui/App";
import { ThreeDHostProvider, useThreeDHost } from "./ui/host";
import { useDocumentStore, DocumentStoreProvider } from "./store/context";
import {
  applyOpGraphEdit,
  create3DFeatureRegistry,
  featureDocToOpGraph,
} from "./model/opgraph-projection";
import { isWire, type CodeParam, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import {
  genNodeModelId,
  genOutputRecord,
  resolveGenNodeInputs,
  bytesToDataUri,
} from "@commandagi/document/genmodels";
import { importCadBuffer } from "./ui/importFile";

import { meshesToGltf } from "./model/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { threeDCode } from "./model/data-files";
import { CODE_THREED, emptyThreeD, threeDMeaning } from "./model/code-source";
import { threeDStem } from "./model/run-threed";
import { codeBlockGraph, declaredChanges, withHostDoor } from "./model/code-parts";
import { codeWorkerBase, elementSessions, gatherImports, gatherPythonFiles, hostCodeRunner, numberTraces, runInWorker, traceKeep, workerCodeRun, type CodeRunInput, type NumberTrace, type TraceJob } from "@commandagi/document/code";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { codeDocument, declaredParts, type CodeDocument } from "./model/code-document";
import { findDriveCompanion } from "./model/companion";
import { DEFAULT_TEXTURE_CAP_MIB, linkedPartSource, TEXTURE_CAP_KEY, textureCapBytes } from "./model/linkedPartSource";
import { MESH_BOOLEAN_PREVIEW_KEY, PREDICTED_PREVIEW_KEY } from "./store/result-ledger";
import { pagePlacedFiles } from "./model/page-placed-files";
import { checkDevicesOf, materialTablesAlong, readRef } from "./model/search-path";
import type { LinkedParts } from "./model/placed-parts";
import type { ObserveAsk, PreviewAnswer } from "./store/hostBridge";
import type { StreamedBody } from "./store/streamed-bodies";
import { eitherSession, httpSession, webSocketSession } from "./store/session-client";
import { gestureTagged, measured, now } from "./model/timing";
import { textRevision } from "@commandagi/document/code/revision";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
// Import the 3D ProjectResolver so it self-registers when this editor mounts (the registration
// convention in docs/architecture/platform/EDITORS.md) — the resolution engine in EditorHost then resolves linked parts.
import "@commandagi/app-3d-design/references";
import { DESIGN_PROFILE, type ThreeDSurfaceProfile } from "./ui/profile";
import "./editor.css";
import { effectiveBodyMeta } from "./model/body-meta";

type LoadState = "loading" | "ready" | "error";

/**
 * Publishes the live feature doc as an op-graph to the host's Blender-style node dock (a projection — the
 * feature doc stays the source of truth). Mounted only once the editor is ready; the hook is called
 * UNCONDITIONALLY within, and the component subscribes to `doc` alone (recomputing the projection each edit)
 * and renders nothing. Edits from the dock flow back through {@link applyOpGraphEdit} as one undoable commit.
 * The registry merges the creative-model registry as runnable GenNodes; `runNode` runs a model and lands
 * the splat/mesh via the same importer the Generate dialog uses.
 */
/**
 * The selected body's name, said to a screen reader as a selection changes (the properties panel shows it where the
 * shell has a right dock; an embedded surface has none, and the embed page reads it here: workbench/embed-page.js).
 */
function SelectionName() {
  const useStore = useDocumentStore();
  const selected = useStore((s) => s.selectedBody);
  const name = useStore((s) => (s.selectedBody ? (effectiveBodyMeta(s.doc, s.rebuildResult)[s.selectedBody]?.name ?? s.selectedBody) : ""));
  return (
    <span className="sr-only" aria-live="polite" data-selected-body={selected ?? ""}>
      {name}
    </span>
  );
}

function FeatureGraphDock({ fileId }: { fileId: string }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.threeDEditor");
  const host = useThreeDHost();
  const doc = useStore((s) => s.doc);
  const codeRun = useStore((s) => s.codeRun);
  // Each code part is ONE block naming its file (its declared parameters its ports); what it declared is hidden.
  const graph = useMemo(() => codeBlockGraph(featureDocToOpGraph(doc), doc), [doc]);
  const codeParams = useCallback(
    (node: GraphNode): Record<string, CodeParam> | undefined => {
      const source = node.inputs.source;
      return node.type === "code" && typeof source === "string" ? codeRun?.paramsOf?.(source) : undefined;
    },
    [codeRun],
  );
  // The parameters a code file stopped declaring: their ports and the values left on the node are stale.
  const codeDroppedParams = useCallback(
    (node: GraphNode): readonly string[] | undefined => {
      const source = node.inputs.source;
      return node.type === "code" && typeof source === "string" ? codeRun?.droppedParamsOf?.(source) : undefined;
    },
    [codeRun],
  );
  // Registry includes gen nodes (`gen:<modelId>`) from the host-supplied model registry; stable per genModels.
  const registry = useMemo(() => create3DFeatureRegistry(host.genModels ?? []), [host.genModels]);
  const mutate = useCallback((fn: (g: OpGraph) => OpGraph) => {
    const store = useStore.getState();
    const full = featureDocToOpGraph(store.doc);
    const view = codeBlockGraph(full, store.doc);
    const edited = fn(view);
    if (edited === view) return;
    // A code block's inputs changed (a parameter on its port): the file runs again with them.
    for (const [id, n] of Object.entries(edited.nodes)) {
      const was = view.nodes[id];
      if (n.type !== "code" || was?.type !== "code" || JSON.stringify(n.inputs) === JSON.stringify(was.inputs)) continue;
      const { source: _source, ...inputs } = n.inputs;
      // A refusal (a wire to a parameter: this view reads values, not a graph) is said as it is.
      void store.setCodeInputs(id, inputs).catch((e) => useStore.setState({ codeBlocked: { names: [n.label ?? id], sources: [], reason: e instanceof Error ? e.message : String(e) } }));
      return;
    }
    // Anything else is an edit to the part: the features a block hides come back unchanged under it (and the
    // store refuses an edit that would change one of them).
    const nodes: Record<string, GraphNode> = {};
    for (const [id, n] of Object.entries(full.nodes)) if (!view.nodes[id]) nodes[id] = n;
    for (const [id, n] of Object.entries(edited.nodes)) {
      const orig = full.nodes[id];
      if (!orig) nodes[id] = n;
      else if (n.type === "code") nodes[id] = { ...orig, ...(n.meta ? { meta: n.meta } : {}) };
      else {
        // A wire to a hidden feature was left out of the view; it is still the part's.
        const inputs = { ...n.inputs };
        for (const [port, v] of Object.entries(orig.inputs))
          if (isWire(v) && !view.nodes[v.wire.node] && (inputs[port] === null || inputs[port] === undefined)) inputs[port] = v;
        nodes[id] = { ...n, inputs };
      }
    }
    const next = applyOpGraphEdit(store.doc, full, { ...edited, nodes });
    if (next !== store.doc) store.commitDoc(next);
  }, []);
  // Encode a WIRED upstream 3D mesh feature as a GLB data URI, so a native mesh can feed a GenNode input
  // (texture / remesh). Reads the rebuilt geometry (a meshBody, else a B-rep body meshed).
  const encodeNativeInput = useCallback(
    async (nodeId: string, _port: string): Promise<string | null> => {
      const rr = useStore.getState().rebuildResult;
      if (!rr) return null;
      let meshData: {
        positions: Float32Array;
        normals: Float32Array;
        indices: Uint32Array;
      } | null = null;
      const mb = rr.meshBodies.find((m) => m.featureId === nodeId || m.id === nodeId);
      if (mb) meshData = { positions: mb.positions, normals: mb.normals, indices: mb.indices };
      else {
        const body = rr.bodies.find((b) => b.id === nodeId);
        if (body) {
          const m = rr.occ.mesh(body.shape, 0.1);
          meshData = { positions: m.positions, normals: m.normals, indices: m.indices };
        }
      }
      if (!meshData || meshData.positions.length < 9) return null;
      const glb = (await meshesToGltf([{ mesh: meshData as never }], true)) as ArrayBuffer;
      return bytesToDataUri(glb, "model/gltf-binary");
    },
    [],
  );

  // Run a GenNode: gather its model + inputs (wired pins → upstream generated bytes, native meshes → GLB,
  // inline uploads), generate, then land the result (.ply splat / .glb mesh) as a feature via
  // importCadBuffer → addSciFeature, and bake the output record.
  const runNode = useCallback(
    async (node: GraphNode) => {
      const modelId = genNodeModelId(node.type);
      if (!modelId || !host.runGenModel) return;
      const inputs = await resolveGenNodeInputs(
        node,
        graph,
        registry,
        (id) => host.readFileById?.(id) ?? Promise.resolve(null),
        encodeNativeInput,
      );
      const res = await host.runGenModel({
        modelId,
        inputs: inputs as Record<string, string | number | boolean | undefined>,
      });
      if (!res) return;
      const bytes = host.readFileById ? await host.readFileById(res.file.id) : null;
      if (!bytes) return;
      const imported = await importCadBuffer(bytes, res.file.name);
      if (imported.kind !== "feature") return;
      useStore.getState().addSciFeature(imported.feature);
      useStore.getState().updateFeature(node.id, { provenance: genOutputRecord(res.file.id) } as never);
    },
    [host, graph, registry, encodeNativeInput],
  );
  usePublishEditorGraph({
    id: `cad:${doc.id ?? fileId}`,
    title: t("featureGraphTitle"),
    graph,
    mutate,
    registry,
    runNode,
    codeParams,
    codeDroppedParams,
  });
  return null;
}

/**
 * DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g) — answers the host's "what did the human just point at?"
 * with real MODEL handles, so an agent hears "they mean the `fillet-3` feature on body `Base plate`"
 * instead of "they gestured at a screen region". Headless, like {@link FeatureGraphDock}.
 *
 * The hit-test itself lives INSIDE the viewport (`ViewportCtx.pickRegion`, reached through the
 * `viewportApi` registry) because the viewport is the only thing that owns the live three.js camera: a tap
 * becomes the same raycast a click does, and a lasso projects body geometry through that same camera. Doing
 * it out here would mean re-deriving the projection from stale props — strictly worse than asking the
 * viewport. We only own the FALLBACK: when a gesture covers nothing (a toolbar, empty space, or a viewport
 * that isn't mounted at all — a nodes-mode tab), the current selection is still the honest answer.
 */
function DeixisPicker({ fileId }: { fileId: string }) {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const selectedBody = useStore((s) => s.selectedBody);
  const selectedFeature = useStore((s) => s.selectedFeature);
  usePublishDeixisPicker(`cad:${doc.id ?? fileId}`, (region) => {
    const hit = useStore.viewport.get()?.pickRegion(region) ?? [];
    if (hit.length) return hit;
    const out: { node?: string; label?: string; kind?: string }[] = [];
    if (selectedBody) {
      out.push({
        node: selectedBody,
        label: doc.bodyMeta?.[selectedBody]?.name ?? selectedBody,
        kind: "body",
      });
    }
    if (selectedFeature) {
      const f = doc.features?.[selectedFeature] as { type?: string; name?: string } | undefined;
      out.push({
        node: selectedFeature,
        label: f?.name ?? f?.type ?? selectedFeature,
        kind: f?.type ?? "feature",
      });
    }
    return out;
  });
  // Publish 3D CAD spatial annotation handle: surface raycast pins, live projected badges, camera bookmark jump!
  usePublishEditorAnnotations({
    id: `cad:${doc.id ?? fileId}`,
    style: "3d",
    captureAt({ clientX, clientY }) {
      const vp = useStore.viewport.get();
      const hit = vp?.pickAnnotationHit?.(clientX, clientY);
      if (!hit) return null;
      return {
        anchor: {
          kind: "3d",
          position: hit.position,
          ...(hit.normal ? { normal: hit.normal } : {}),
          ...(hit.bodyId ? { bodyId: hit.bodyId } : {}),
          ...(hit.partName ? { partName: hit.partName } : {}),
          camera: hit.camera,
        },
        ...(hit.bodyId ? { element: hit.bodyId } : {}),
        ...(hit.partName ? { label: hit.partName } : {}),
      };
    },
    projectAnchor(anchor) {
      if (anchor.kind !== "3d") return null;
      return useStore.viewport.get()?.projectWorldPoint?.(anchor.position) ?? null;
    },
    jumpTo(item) {
      if (item.anchor?.kind !== "3d") return;
      const vp = useStore.viewport.get();
      if (item.anchor.camera) vp?.lookAtEyeTarget?.(item.anchor.camera.eye, item.anchor.camera.at);
      if (item.anchor.bodyId) useStore.getState().selectBody?.(item.anchor.bodyId);
    },
    subscribeView(cb) {
      return useStore.viewport.get()?.subscribeCamera?.(cb) ?? (() => {});
    },
    getTargetElement() {
      return useStore.viewport.get()?.getCanvasElement?.() ?? null;
    },
  });
  return null;
}

/**
 * THE 3D SURFACE — one component, the scene of the one 3D app (docs/wave-g.md §4): object, sketch,
 * sculpt and paint modes over one profile ({@link ThreeDSurfaceProfile}), so a mode switch never remounts
 * the scene. The fetch + deserialize, the kernel boot, the import router, the Save-As contract, the deixis
 * picker and the host memo are one implementation. (`.cam.tsx` and `.slice.tsx` open in the same app's CAM and
 * slicing modes instead: `./ThreeDApp.tsx`.)
 */
type ThreeDSurfaceProps = EditorSurfaceProps & {
  profile?: ThreeDSurfaceProfile;
  decodeDocument?: import("./model/linkedAsset").LinkedDocumentDecoder;
  /**
   * Called once, at the first frame that holds the document's build: its bodies drawn, or a build that settled with
   * none, or the open's failure. The 3D app's first view (react/apps/3d.jsx) stays over the editor until then, so the
   * picture a person is looking at never gives way to an empty viewport.
   */
  onShown?: () => void;
};


/** The workbench's presence doors (docs/matrix/together.md): the platform at the page's own origin, as every door. */
const TOGETHER_DOORS = {
  url: (room: string, query: string) => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/platform/v1/together/${room}/live?${query}`,
  post: async (path: string, body: unknown) => {
    const r = await fetch(`/platform/v1/together/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw Object.assign(Error(String(j.says ?? j.error ?? r.status)), { status: r.status });
    return j;
  },
};

export function ThreeDSurface(props: ThreeDSurfaceProps) {
  return (
    <DocumentStoreProvider>
      <ThreeDSurfaceContent {...props} />
    </DocumentStoreProvider>
  );
}

function ThreeDSurfaceContent({
  profile = DESIGN_PROFILE,
  decodeDocument,
  ...props
}: ThreeDSurfaceProps & {
  /** The host's door to the fea kernel (react/host.jsx `studies`): the quad mesh export's Gmsh. */
  studies?: import("../study/StudyEditor").StudiesDoor;
}) {
  const useStore = useDocumentStore();
  const rendered = useRef(false);
  if (!rendered.current) {
    rendered.current = true;
    measured("editor-render", now());
  }
  const t = useTranslations("editors.3d-design.threeDEditor");
  const {
    fileId,
    url,
    fileName,
    fileType,
    canEdit,
    capability = "own",
    importedFrom,
    onSave,
    untitled,
    nameDocument,
    onRename,
    onRenameFile,
    onDeleteFile,
    onExport,
    onExportFile,
    onClose,
    onOpenPart,
    onLaunchSimulation,
    setting,
    updateSetting,
    designRuns,
    sceneAgents,
    paneClock,
    resolveProject,
    listFiles,
    readFileById,
    prepareThreeD,
    observeThreeD,
    threeDSession,
    previewThreeD,
    threeDOp,
    designDiff,
    designRollups,
    linked,
    linkedFrom,
    optimizeThreeD,
    solveThreeDScene,
    importThreeD,
    studies,
    readSibling,
    siblingAddress,
    siblingVersion,
    listFolder,
    writeSibling,
    runGenModel,
    genModels,
    mountLibrary,
    refTo,
    mode,
    onReady,
    onLoadProgress,
    watchFile,
    view,
    setViewState,
    openHere,
    readAt,
    writeAt,
    homeFolder,
  } = props;
  // A DOCUMENT IN CODE (`<name>.3d.tsx`, docs/formats.md § code as the source of truth): the file runs in the sandbox,
  // what it declares is the document, and each edit is written back into the file (`./model/code-document.ts`).
  const codeFile = CODE_THREED.test(fileName);
  const codeRef = useRef<CodeDocument | null>(null);
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  // What the problem is about: the edit was not saved into the file, or the file did not run.
  const [codeProblemKind, setCodeProblemKind] = useState<"write" | "run" | null>(null);
  // Why the file cannot be written here (the pane's words), read when an edit is asked for.
  const readOnly = useReadOnly();
  const readOnlyNow = useRef(readOnly);
  readOnlyNow.current = readOnly;
  const codeBlocked = useStore((s) => s.codeBlocked);
  const [state, setState] = useState<LoadState>("loading");
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const saveAsRef = useRef<Promise<void> | null>(null);
  /** Starts editing the code once an untitled document is a file (its first save names it). */
  const startCodeRef = useRef<((name: string) => Promise<void>) | null>(null);
  // The file's name and id now: a first save and a rename change them while the document stays open, so the code is
  // read and written where the file is, and nothing is loaded again. `named` also holds the name just given at a first
  // save, until the host's next render says it.
  const named = useRef(fileName);
  if (!untitled) named.current = fileName;
  const idNow = useRef(fileId);
  idNow.current = fileId;
  // The document is code: it is edited by writing the file itself (an import, by writing a new one beside it).
  const effectiveCanEdit = canEdit && (codeFile ? !!writeSibling : !!onExportFile);

  // SAVE. A document in code is written as each edit is made: saving waits for those writes. An import is
  // one-way: its edits land in a NEW `.3d.tsx` beside the source, written whole (the first edit of an empty
  // file), its data files first. The foreign source (a STEP, an STL) is never written over.
  const saveDocument = useCallback(async () => {
    if (codeFile) {
      if (codeRef.current || !untitled || !startCodeRef.current) return codeRef.current?.flush();
      // An untitled document becomes a file on its first save: named, its data files and then its code written
      // whole, and from then on edited as code.
      const name = (await nameDocument?.()) ?? null;
      if (!name) return;
      const code = threeDCode(useStore.getState().doc, threeDStem(name), { language: sourceLanguage(name) ?? "tsx" });
      if (code.kind === "refused") throw new Error(code.reason);
      const data = Object.entries(code.files);
      if (data.length && !writeSibling) throw new Error(t("code.notWritable", { file: name }));
      for (const [path, bytes] of data) await writeSibling!(path, bytes, "application/octet-stream");
      await onSave(code.text, "text/plain");
      await startCodeRef.current(name.split("/").pop() ?? name);
      return;
    }
    if (!onExportFile) throw new Error(t("importSaveNeedsHost"));
    if (saveAsRef.current) return saveAsRef.current;
    const task = (async () => {
      const stem = fileName.replace(/\.[^.]+$/, "") || t("importedModelDefaultName");
      const siblings = await listFiles?.("folder").catch(() => []);
      const taken = new Set((siblings ?? []).map((file) => file.name.toLowerCase()));
      let codeStem = stem;
      for (let n = 2; taken.has(`${codeStem}.3d.tsx`.toLowerCase()); n++) codeStem = `${stem} ${n}`;
      const codeName = `${codeStem}.3d.tsx`;
      const code = threeDCode(useStore.getState().doc, codeStem);
      if (code.kind === "refused") throw new Error(code.reason);
      const data = Object.entries(code.files);
      if (data.length && !writeSibling) throw new Error(t("importSaveNeedsHost"));
      for (const [path, bytes] of data) await writeSibling!(path, bytes, "application/octet-stream");
      const created = await onExportFile(code.text, codeName, "text/plain");
      if (!created) throw new Error(t("saveAsCreateFailed", { nativeName: codeName }));
      // Open the code file beside the source before closing this import view. The new tab then owns
      // all subsequent edits, so repeated Cmd-S can never create a stream of duplicate copies.
      onOpenPart?.(created.id, "3d");
      onClose();
    })();
    saveAsRef.current = task;
    try {
      await task;
    } finally {
      saveAsRef.current = null;
    }
  }, [codeFile, fileName, listFiles, nameDocument, onClose, onExportFile, onOpenPart, onSave, untitled, writeSibling, t, useStore]);

  // ── Drive the host's ONE continuous loading animation ──────────────────────────────────────────────
  // The host (EditorHost) holds a single loader over this surface from the editor-chunk download through
  // the kernel/doc boot, lifting it only when we report ready — so the user never sees a loader restart or
  // the editor chrome flash in. We feed it the kernel download progress and signal ready on the first frame.
  const kernelProgress = useStore((s) => s.kernelProgress);
  const kernelStatus = useStore((s) => s.kernelStatus);

  // The 65 MB OpenCASCADE download is the long pole; surface its percent in the host loader.
  useEffect(() => {
    onLoadProgress?.(kernelProgress?.percent ?? null);
  }, [kernelProgress, onLoadProgress]);

  // A kernel failure during the INITIAL open becomes this editor's error state (init() sets
  // kernelStatus:"error" without throwing, so the boot effect below wouldn't otherwise catch it). A
  // mid-session kernel reset — state already past "loading" — is left to App's kernel-overlay instead.
  //
  // A source change can reuse this pane; wait until its load effect clears the previous open.
  const openingRef = useRef(false);
  useEffect(() => {
    if (kernelStatus === "error" && state === "loading" && openingRef.current) {
      setError(useStore.getState().kernelError ?? t("kernelLoadFailed"));
      setState("error");
    }
  }, [kernelStatus, state, t]);

  // Tell the host we're done booting (success OR failure) so it lifts its loader and reveals either the
  // ready scene or this editor's error card. A rAF lets the viewport paint the first rebuilt frame before
  // the loader clears, so the reveal is instant geometry rather than a flash of empty viewport.
  useEffect(() => {
    if (state === "loading") return;
    const id = requestAnimationFrame(() => onReady?.());
    return () => cancelAnimationFrame(id);
  }, [state, onReady]);

  // The first frame that holds the document's build (`onShown`): a build answered (the result is not null) with bodies,
  // or settled with none, or the open failed.
  const built = useStore((s) => (s.rebuildResult ? (s.rebuildResult.bodies.length > 0 || !s.rebuilding ? "shown" : "building") : "none"));
  const shownOnce = useRef(false);
  useEffect(() => {
    if (shownOnce.current || !props.onShown || state === "loading" || (state !== "error" && built !== "shown")) return;
    const id = requestAnimationFrame(() => {
      shownOnce.current = true;
      props.onShown?.();
    });
    return () => cancelAnimationFrame(id);
  }, [state, built, props.onShown]);

  useEffect(() => {
    setImportWarnings([]);
    // A new open starts clean: no previous document's rebuild failure, and no stale kernel error for
    // init()'s gate to trip on. Then errors are this open's own.
    useStore.getState().resetForOpen();
    openingRef.current = true;
    // A linked part resolves by its path relative to this document, as a file (then by drive id).
    const linkedParts = linkedPartSource({ readSibling, readFileById });
    const resolveCompanion = async (
      source: Pick<ExternalPartRef, "fileId" | "fileName" | "path">,
      uri: string,
    ): Promise<ArrayBuffer | null> => {
      // Fast path for the primary opened model and ordinary same-folder URIs.
      if (source.fileId === idNow.current) {
        const sibling = await readSibling(uri).catch(() => null);
        if (sibling) return sibling;
      }
      // Beside the linked source, by its path (an assembly's parts are files next to it).
      const beside = await linkedParts.resolveCompanionByPath(source, uri);
      if (beside) return beside;
      if (!listFiles || !readFileById) return null;
      const files = await listFiles("accessible").catch(() => []);
      const companion = findDriveCompanion(source, uri, files);
      return companion ? readFileById(companion.id) : null;
    };

    // Register the Drive host so the (React-free) document store can fetch LINKED external-part bytes
    // and glTF companion buffers/textures relative to each source model.
    const releaseHost = useStore.hostBridge.set({
      decodeDocument,
      optimize: optimizeThreeD,
      readFileById,
      resolvePart: linkedParts.resolvePart,
      resolveCompanion: (ref, uri) => resolveCompanion(ref, uri),
      maxTextureBytes: textureCapBytes(setting?.(TEXTURE_CAP_KEY, DEFAULT_TEXTURE_CAP_MIB)),
      previewGates: () => ({ predict: setting?.<unknown>(PREDICTED_PREVIEW_KEY, true) !== false, meshBoolean: setting?.<unknown>(MESH_BOOLEAN_PREVIEW_KEY, true) !== false }),
      // The b-rep rebuild. Passed straight through from the surface's own props rather than reached
      // for, because this package is the portable engine and must not know how the host talks to a
      // server. Absent = no service on this surface, which the store turns into a visible error for a
      // document that actually contains solids (and ignores entirely for one that does not).
      // The cast is at the CONTRACT boundary and only there. `EditorSurfaceProps` types the payload as
      // `unknown` deliberately — `appkit-ui` sits BELOW the 3D engine in the package graph, so typing it
      // properly would mean appkit-ui importing app-3d-design, which is the cycle turbo refuses to
      // build. The shape is pinned on both sides (`ThreeDPartHost.observe` here, `observeThreeD` there)
      // and by the round-trip gate in the eval selfcheck.
      // The kernel started, and each placed file built, while the rest of an assembly is still read.
      ...((observeThreeD as { byLink?: boolean } | undefined)?.byLink ? { observeByLink: true } : {}),
      ...(observeThreeD && prepareThreeD ? { prepare: prepareThreeD as (parts?: LinkedParts) => void } : {}),
      ...(observeThreeD
        ? {
            observe: (docText: string, digest: string, signal?: AbortSignal, parts?: LinkedParts, placed?: ExternalPartRef, ask?: ObserveAsk, onBody?: (chunk: StreamedBody) => void) =>
              observeThreeD(idNow.current, docText, digest, signal, parts, placed, ask, onBody as never) as Promise<
                { observation: DocumentObservation; meshes: BodyMeshTransfer[] } | { build: Uint8Array } | null
              >,
          }
        : {}),
      // The document session, where the surface offers one (this computer's 3D service, or the platform's for this
      // document's address): an edit is one splice, and only the bodies it changed come back (`store/session-client.ts`).
      // A share link's observe stays its own.
      ...(observeThreeD && threeDSession && !(observeThreeD as { byLink?: boolean }).byLink
        ? {
            session: async () => {
              const s = await threeDSession(idNow.current);
              if (!s) return null;
              const http = httpSession(s.post as never);
              return { connect: s.socket ? eitherSession(webSocketSession(s.socket), http) : http, private: s.private, predict: s.predict };
            },
          }
        : {}),
      // An operation's live preview, on the page's own kernel (store `previewFeature`).
      ...(previewThreeD ? { preview: (docText: string, signal?: AbortSignal, of?: string) => previewThreeD(docText, signal, of) as Promise<PreviewAnswer | null> } : {}),
      // Export (STEP/IGES), the exact measurements and drawing views: the service's named operations.
      ...(threeDOp ? { op: threeDOp } : {}),
      // What the file's edits do since a version of it (the changes tab), where its drive has a host to ask.
      ...(designDiff ? { designDiff } : {}),
      // The roll-up of the designs its items name (the checks tab), priced by the drive's host: the page cannot read
      // another file as a design, and `commandagi check` does, so the two agree on what the product costs.
      ...(designRollups ? { designRollups } : {}),
      // The tab's linked selection (docs/regions.md § linked selection): the BOM tab and the viewport.
      ...(linked ? { linked, linkedFrom: linkedFrom ?? "3d" } : {}),
      // The files an assembly places, sent with each named operation (`store/hostBridge.ts` buildRequest).
      placedFiles: pagePlacedFiles(readSibling, siblingAddress, siblingVersion),
      // The search path's materials tables and the device definitions a check names, read as the command line reads
      // them (`./model/search-path.ts`): the grades the Engineering data offers, and what the `check` op is sent.
      materialTables: () => materialTablesAlong({ listFolder, readSibling }),
      // The files a <capture src> names: the captured places a georeferenced document draws as splats.
      readRef: (ref: string) => readRef(ref, readSibling),
      ...(writeSibling ? { writeSibling: (path: string, data: Uint8Array, contentType?: string) => writeSibling(path, data, contentType) } : {}),
      ...(listFolder ? { listFolder } : {}),
      checkDevices: (doc: ThreeDDocument, parts?: LinkedParts) => checkDevicesOf(doc, readSibling, runInWorker, fetch, parts),
    });
    // What the tab's panes pick and point at (docs/regions.md § linked selection) goes into the store, where the
    // viewport outlines its bodies and the BOM tab marks its lines.
    const hearLinked = (st: import("@commandagi/appkit-ui/contract").LinkedState) =>
      useStore.getState().setLinked({ selected: st.selected.keys, selectedFrom: st.selected.from, hovered: st.hovered?.keys ?? [], hoveredFrom: st.hovered?.from ?? null });
    const offLinked = linked?.subscribe(hearLinked);
    if (linked) hearLinked(linked.get());

    const importAbort = new AbortController();
    let cancelled = false;
    measured("editor-effect", now());
    (async () => {
      try {
        // The page's kernel loads while the file is fetched and its code runs: its first rebuild does not wait for it.
        if (codeFile && observeThreeD) prepareThreeD?.();
        // The open in stages a journey reads (`3d:file-read`, `3d:doc-open`; model/timing.ts).
        const opening = now();
        const res = await fetch(url);
        if (!res.ok) throw new Error(t("fetchFailed", { status: res.status }));

        const baseName = fileName.replace(/\.[^.]+$/, "");
        // Read the raw bytes once: the code's text, or a foreign file (STEP/IGES are text decoded from the same bytes).
        const raw = await res.arrayBuffer();
        measured("file-read", opening);
        if (cancelled) return;
        const bytes = new Uint8Array(raw);

        if (codeFile) {
          // `started`: the first save of a new document. The file then says what the store holds, so the store keeps
          // its document and its history.
          const openCode = async (name: string, firstBytes: Uint8Array | null, started = false) => {
            named.current = name;
            // The document on screen while the file opens: a person may already work in it (a new design's first
            // sketch, on a phone that runs the file slowly).
            const shownWhileOpening = useStore.getState().doc;
            // A host code part runs on the local host when the page has one; elsewhere it shows the folder's last result.
            // Its STEP outputs are placed files, read as `<externalPart importer="step">` reads one; `version` says one
            // is there without reading it.
            const codeRun = withHostDoor(workerCodeRun(readSibling), {
              run: hostCodeRunner(siblingAddress?.(name)) ?? undefined,
              read: readSibling,
              ...(siblingVersion ? { version: siblingVersion } : {}),
            });
            const decoder = new TextDecoder();
            const isTs = () => /\.(tsx?|jsx?)$/i.test(named.current);
            // What a trace is kept under: the signed-in account, and a file of its own; never a guest's, never a share's.
            const keep = (build: string) => {
              const account = (globalThis as { __COMMANDAGI_ACCOUNT_ID?: string }).__COMMANDAGI_ACCOUNT_ID;
              const address = siblingAddress?.(named.current);
              return account && address && !address.startsWith("share://") ? traceKeep(account, build) : null;
            };
            const traces = numberTraces(codeWorkerBase, keep);
            let ahead: TraceJob | null = null;
            importAbort.signal.addEventListener("abort", () => traces.cancelAll());
            // The file with what it reads: a `.3d.py` the modules and data files of its folder it names (CORE-05), a
            // `.3d.tsx` the files it imports by relative path, outside its folder too.
            const inputOf = async (text: string): Promise<CodeRunInput> => {
              const readText = async (p: string) => {
                const raw = await readSibling(p).catch(() => null);
                return raw ? decoder.decode(raw) : null;
              };
              const files = /\.py$/i.test(named.current) ? await gatherPythonFiles(named.current, text, readText) : await gatherImports(named.current, text, readText);
              return { path: named.current, source: text, inputs: {}, ...(Object.keys(files).length ? { files } : {}) };
            };
            let first: Uint8Array | null = firstBytes;
            // The door that failed last (the file's write or its run): what a problem is about.
            let failedAt: "write" | "run" = "run";
            // The document this file last wrote or showed: an edit is routed by what it changes from it.
            let written: ThreeDDocument | null = null;
            const code = codeDocument({
              get fileName() {
                return named.current;
              },
              read: async () => {
                const raw = await readSibling(named.current).catch(() => null);
                const text = raw ? decoder.decode(raw) : first ? decoder.decode(first) : null;
                first = null;
                return text;
              },
              write: async (text) => {
                failedAt = "write";
                if (!writeSibling) throw new Error(t("code.notWritable", { file: named.current }));
                const began = now();
                // The edit's spans name the text it wrote: the code lanes' spans of that text join this edit.
                gestureTagged({ text: textRevision(text) });
                await writeSibling(named.current, text, "text/plain");
                measured("file-write", began);
              },
              evaluate: async (text, traced, signal) => {
                failedAt = "run";
                const input = await inputOf(text);
                const began = now();
                let out;
                if (!isTs()) {
                  // A Python or Rust file: its run maps its elements, and traces them as it goes.
                  out = await runInWorker({ ...input, ...(traced ? { trace: lastTraces.get(named.current) ?? true } : {}) });
                } else if (!traced) out = await runInWorker(input, signal ? { signal } : {});
                else {
                  // The last trace of this file holds while only the values of its numbers change.
                  const given = lastTraces.get(named.current);
                  out = given ? await runInWorker({ ...input, trace: given, traceProbes: false }, signal ? { signal } : {}) : null;
                  if (!out?.trace) {
                    const job = traces.of(input);
                    job.onRuns((runs) => code.traceProgress(runs));
                    const trace = await job.done;
                    out = await runInWorker({ ...input, ...(trace ? { trace, traceProbes: false } : {}) });
                  }
                }
                measured("code-run", began);
                if (out.trace) keepLastTrace(named.current, out.trace);
                return out.graph;
              },
              // The check of an edit said without a run follows the edit's exact build, however long it takes: on a
              // phone's cores the router's build takes 15 s, and a bounded wait ran the check beside it. The editor's
              // close ends the wait (the check then has nothing to check).
              built: () =>
                new Promise<void>((resolve) => {
                  if (!useStore.getState().rebuilding || importAbort.signal.aborted) return resolve();
                  const done = () => {
                    stop();
                    importAbort.signal.removeEventListener("abort", done);
                    resolve();
                  };
                  const stop = useStore.subscribe((st) => {
                    if (!st.rebuilding) done();
                  });
                  importAbort.signal.addEventListener("abort", done, { once: true });
                }),
              elements: {
                open: async (text, opts) => (isTs() ? elementSessions.open(await inputOf(text), opts) : null),
                // The worker holds each open document's file by its path: this editor's, not another's opened after it.
                step: (base, moved, text) => elementSessions.step(base, moved, { ...(text ? { text } : {}), key: named.current }),
                values: (target, runs) => elementSessions.values(target, runs, { key: named.current }),
              },
              readFile: async (path) => {
                const raw = await readSibling(path).catch(() => null);
                return raw ? new Uint8Array(raw) : null;
              },
              writeFile: async (path, data) => {
                if (!writeSibling) throw new Error(t("code.notWritable", { file: path }));
                await writeSibling(path, data, "application/octet-stream");
              },
              codeRun,
              current: () => useStore.getState().doc,
              show: (doc, clear) => {
                written = doc;
                useStore.getState().showDeclared(doc, clear);
                useStore.getState().scheduleRebuild();
              },
              // A computed value's edit the file refused with an offer (the values its number also moves, or the value
              // as a number of its own): the person's choice makes the same edit again, written as chosen.
              refused: (reason, offer) => {
                const chosen = offer
                  ? () => {
                      codeRef.current?.confirm(offer.next, offer.how);
                      useStore.setState({ codeBlocked: null });
                      useStore.getState().commitDoc(offer.next);
                    }
                  : null;
                const choice = offer && chosen ? { parts: offer.choice.parts, ...(offer.how === "literal" ? { literal: chosen } : { confirm: chosen }) } : null;
                useStore.setState({ codeBlocked: { names: [], sources: [], reason, ...(choice ? { choice } : {}) } });
              },
              failed: (message) => {
                setCodeProblem(message);
                setCodeProblemKind(message ? failedAt : null);
              },
              say: refusalWords,
              tracing: (on, runs) => {
                setCodeProblem(on ? t("code.tracingNumbers", { runs }) : null);
                setCodeProblemKind(null);
              },
              traceAhead: async (text) => {
                const job = traces.of(await inputOf(text), { background: true });
                job.onRuns((runs) => code.traceProgress(runs));
                ahead = job;
                const trace = await job.done;
                if (ahead === job) ahead = null;
                if (trace) keepLastTrace(named.current, trace);
              },
              hurryTrace: () => ahead?.hurry(),
            });
            codeRef.current = code;
            // THE TRACE AHEAD OF AN EDIT: once the model is built, while the file stays open. It holds while the person
            // works in the page, and an edit joins it.
            if (effectiveCanEdit && isTs()) {
              const started = useStore.subscribe((st) => {
                if (!st.rebuildResult?.bodies.length || !code.text()) return;
                started();
                setTimeout(() => void (cancelled || code.traceAhead()), TRACE_AHEAD_AFTER_MS);
              });
              importAbort.signal.addEventListener("abort", started);
              let held = 0;
              let quiet: ReturnType<typeof setTimeout> | undefined;
              const busy = () => {
                traces.pause(true);
                clearTimeout(quiet);
                quiet = setTimeout(() => void (held || traces.pause(false)), TRACE_RESUMES_AFTER_MS);
              };
              const on = { capture: true, passive: true, signal: importAbort.signal };
              addEventListener("pointerdown", () => { held++; busy(); }, on);
              for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => { held = Math.max(0, held - 1); busy(); }, on);
              for (const other of ["wheel", "keydown"]) addEventListener(other, busy, on);
            }
            // CODE PARTS (docs/wave-h.md §3): each `code` feature's file runs in the sandbox (a worker per run, no
            // network, cached by content hash + inputs) and what it declares takes its place; a file that does
            // not run leaves the feature, which the rebuild reports with the reason.
            const doc = await code.open();
            measured("doc-open", opening);
            if (cancelled) return;
            // A code part declared by a 3D document in JSX takes edits: each one is written into its file
            // (`./model/code-document.ts` declaredParts), as is one in the SDK's call form; one through another library is refused, naming the file.
            // Every other edit is written into this file.
            const parts =
              effectiveCanEdit && writeSibling && Object.values(doc.features).some((f) => f.declaredBy)
                ? declaredParts({
                    read: async (source) => {
                      const raw = await readSibling(source).catch(() => null);
                      return raw ? decoder.decode(raw) : null;
                    },
                    write: (source, text) => writeSibling(source, text, "text/plain"),
                    codeRun,
                    current: () => useStore.getState().doc,
                    show: (shown) => {
                      written = shown;
                      useStore.setState({ doc: shown });
                      useStore.getState().scheduleRebuild();
                    },
                    refused: (reason, source) => useStore.setState({ codeBlocked: { names: [], sources: [source], reason } }),
                    failed: (message) => message && useStore.setState({ codeBlocked: { names: [], sources: [], reason: message } }),
                  })
                : null;
            if (parts) await parts.load(doc);
            if (cancelled) return;
            written = doc;
            const declared = (from: ThreeDDocument, next: ThreeDDocument) => !!parts && declaredChanges(from, next).names.length > 0;
            // A file this page cannot write takes no edit: it is refused before the store takes it, in the words that say
            // why (a share to view, someone else's Drive, what ships), never written and then failed.
            const unwritable = () => (writeSibling ? null : (readOnlyNow.current?.reason ?? t("code.notWritable", { file: named.current })));
            const source = {
              ...(parts ? { declared: true as const, writes: parts.writes } : {}),
              // Asked before the store takes the edit: the store still holds the document the edit starts from.
              undecided: (next: ThreeDDocument) => (unwritable() || declared(useStore.getState().doc, next) ? null : code.undecided()),
              staleEdit: () => code.staleEdit(),
              refuse: (next: ThreeDDocument) => unwritable() ?? (declared(useStore.getState().doc, next) ? parts!.refuse(next) : code.refuse(next)),
              choice: (next: ThreeDDocument) => (declared(useStore.getState().doc, next) ? null : code.choice(next)),
              confirm: (next: ThreeDDocument) => code.confirm(next),
              write: (next: ThreeDDocument) => {
                const from = written ?? next;
                written = next;
                if (declared(from, next)) parts!.write(next);
                else code.write(next);
              },
            };
            if (started) {
              // The file names the document after itself (its id and name): the store's document takes them.
              useStore.setState((s) => ({ codeRun, codeBlocked: null, codeSource: source, doc: { ...s.doc, id: doc.id, name: doc.name } }));
              return;
            }
            // Opening a DESIGN clears any run the surface was previously showing — otherwise the
            // previous file's recorded instant would be applied to this one's bodies.
            // If this pane already initialized its kernel, init() below no-ops and we must rebuild the
            // just-set doc ourselves so the scene reflects THIS file.
            const warmKernel = useStore.getState().kernelStatus === "ready";
            // Work done while the file opened, on a document that says what the file says (a new design's blank part),
            // is kept and written into the file. Replaced by the opened document, a sketch started then was gone while
            // the editor stayed in it, and its panel with it (VibeCAD on a phone, 2026-11-20).
            const onScreen = useStore.getState().doc;
            const sameStart = onScreen !== shownWhileOpening && threeDMeaning({ ...shownWhileOpening, id: doc.id, name: doc.name }) === threeDMeaning(doc);
            if (sameStart) {
              const kept = { ...onScreen, id: doc.id, name: doc.name };
              useStore.setState({ codeRun, codeBlocked: null, codeSource: source, runPose: null, doc: kept });
              source.write(kept);
            } else useStore.setState({ codeRun, codeBlocked: null, codeSource: source, runPose: null, doc, past: [], future: [], lastTag: null });
            // The placed files load while the document builds, each drawn as it lands (`loadParts`): a placed mesh
            // needs no kernel, and waited for the whole build before.
            void useStore.getState().loadParts();
            await useStore.getState().init();
            // Cold kernel: init() already rebuilt. Warm kernel: init() no-op'd — rebuild the new doc now,
            // before we mark ready, so we never reveal the previous file's geometry.
            if (!cancelled && warmKernel) useStore.getState().rebuildNow();
          };
          if (untitled) {
            // Not a file yet: the document is edited in memory, and its first save names it, writes it whole and
            // then edits it as code (`saveDocument`).
            startCodeRef.current = (name) => openCode(name, null, true);
            const warmKernel = useStore.getState().kernelStatus === "ready";
            useStore.setState({ codeRun: workerCodeRun(readSibling), codeBlocked: null, codeSource: null, runPose: null, doc: emptyThreeD(threeDStem(fileName)), past: [], future: [], lastTag: null });
            await useStore.getState().init();
            if (!cancelled && warmKernel) useStore.getState().rebuildNow();
          } else await openCode(fileName, bytes);
        } else {
          // Foreign formats all enter through the editor's existing import router. Crucially, the decoded
          // geometry becomes a REAL feature in the document graph; the previous STEP-only branch published
          // an ephemeral viewport result, so saving serialized a blank document.
          const imported = await importCadBuffer(raw, fileName, {
            readCompanion: (uri) => resolveCompanion({ fileId, fileName }, uri),
            maxTextureBytes: textureCapBytes(setting?.(TEXTURE_CAP_KEY, DEFAULT_TEXTURE_CAP_MIB)),
            importThreeD,
            signal: importAbort.signal,
          });
          if (cancelled) return;
          if (imported.kind === "unsupported") throw new Error(imported.message);
          useStore.setState({ runPose: null, codeSource: null });
          if (imported.kind === "document") {
            useStore.setState({ doc: imported.document, past: [], future: [], lastTag: null });
            setImportWarnings(imported.warnings);
          } else {
            useStore.getState().newDoc();
            useStore.setState((s) => ({ doc: { ...s.doc, name: baseName } }));
          }
          await useStore.getState().init();
          if (cancelled) return;
          if (useStore.getState().kernelStatus === "error") {
            throw new Error(useStore.getState().kernelError ?? t("kernelLoadFailed"));
          }
          if (imported.kind === "solid")
            useStore.getState().importGeometry(imported.data, imported.format, imported.name);
          else if (imported.kind === "document") await useStore.getState().rebuildNow();
          else useStore.getState().addSciFeature(imported.feature);
        }

        if (!cancelled) setState("ready");
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setState("error");
      }
    })();

    return () => {
      cancelled = true;
      importAbort.abort();
      offLinked?.();
      releaseHost();
    };
    // One mount, one document (`url`). A first save, a rename or a change of locale must preserve unsaved edits.
    // Each setup owns its cancellation flag, including React StrictMode replay.
  }, [url]);

  // AN OUTSIDE CHANGE TO THE CODE (an agent, a text editor) is read and shown; the editor's own writes are not.
  useEffect(() => {
    if (!codeFile || !watchFile) return;
    return watchFile(() => codeRef.current?.changed());
  }, [codeFile, watchFile]);

  /**
   * THE HOST CONTEXT VALUE — memoized, and it is the single most load-bearing memo in this package.
   *
   * It was an inline object literal on the Provider below, so it changed identity on EVERY render of this
   * component — and this component re-renders on every kernel-download progress tick, every host re-render
   * (EditorHost spreads `props`, so its element is new each time) and every load-state change. Downstream,
   * `App` derives almost everything from `useThreeDHost()`: `wrapHost`, `save`, `launchSimulation`, and
   * through those the `right` inspector node it hands FocusFrame. FocusFrame names that node in
   * `usePanels`' dep array — a controlled effect — so a churning host re-registered the right dock on
   * every render and tripped the registry's storm guard, crashing the editor on open.
   *
   * A context value is the widest-blast-radius unstable value there is: it invalidates every consumer's
   * memos at once, in components that look perfectly memoized on their own.
   */
  // The fea kernel's quad mesh (@commandagi/3d-core/quad-export): made from the part's STEP, where the host runs it.
  const solveFea = studies?.solve;
  const quadMesh = useMemo(() => (solveFea ? (step: string, params: Record<string, unknown>) => solveFea("quadmesh", { step }, params) : undefined), [solveFea]);
  // Walk mode's doors (docs/fpv-walker.md): this file's address, a file by address, the person's home, the pane in place.
  const firstView = useRef(view);
  const walkDoors = useMemo<WalkDoors>(
    () => ({
      self: () => siblingAddress?.(named.current) ?? null,
      addressOf: (ref: string) => siblingAddress?.(ref) ?? null,
      writable: effectiveCanEdit,
      read: (address: string) => readAt?.(address) ?? Promise.resolve(null),
      ...(writeAt ? { write: (address: string, text: string) => writeAt(address, text) } : {}),
      home: () => homeFolder?.() ?? null,
      ...(openHere ? { openHere: (address: string, v?: Record<string, unknown>) => openHere(address, v) } : {}),
      firstView: () => firstView.current ?? null,
      forgetView: () => {
        firstView.current = undefined;
        setViewState?.({});
      },
    }),
    [siblingAddress, effectiveCanEdit, readAt, writeAt, homeFolder, openHere, setViewState],
  );
  const hostValue = useMemo(
    () => ({
      fileId,
      fileName,
      fileType,
      quadMesh,
      solveThreeDScene,
      importThreeD,
      onRename,
      onRenameFile,
      onDeleteFile,
      onSave: saveDocument,
      writeSibling,
      onExport,
      onExportFile,
      onClose,
      onOpenPart,
      onLaunchSimulation,
      setting,
      updateSetting,
      designRuns,
      sceneAgents,
      paneClock,
      canEdit: effectiveCanEdit,
      capability,
      importedFrom,
      resolveProject,
      listFiles,
      readFileById,
      runGenModel,
      genModels,
      mountLibrary,
      refTo,
      walkDoors,
      together: profile.presence === false ? undefined : TOGETHER_DOORS,
    }),
    [
      fileId,
      quadMesh,
      solveThreeDScene,
      importThreeD,
      fileName,
      fileType,
      onRename,
      onRenameFile,
      onDeleteFile,
      saveDocument,
      writeSibling,
      onExport,
      onExportFile,
      onClose,
      onOpenPart,
      onLaunchSimulation,
      setting,
      updateSetting,
      designRuns,
      sceneAgents,
      paneClock,
      effectiveCanEdit,
      capability,
      importedFrom,
      resolveProject,
      listFiles,
      readFileById,
      runGenModel,
      genModels,
      mountLibrary,
      refTo,
      walkDoors,
      profile.presence,
    ],
  );

  if (state === "error") {
    return (
      <div className="threed-root">
        <div className="kernel-overlay">
          <div className="kernel-card">
            <div className="logo">3D</div>
            <div className="err">{t("errorCard.message", { fileName, error: error ?? "" })}</div>
            <button className="primary" onClick={onClose}>
              {t("errorCard.close")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ThreeDHostProvider value={hostValue}>
      {/* `threed-host` neutralizes the ported `threed-root`'s `position:absolute; inset:0`
          so the editor lays out in-place inside FocusFrame (which owns the shell). */}
      <div className="threed-root threed-host h-full w-full" data-op-root="">
        <FeatureGraphDock fileId={fileId} />
        <DeixisPicker fileId={fileId} />
        <App seedMode={mode} profile={profile} />
        <SelectionName />
        <TrackReplayWiring />
        {codeFile && (profile.codeSource !== false || codeProblem || codeBlocked) && (
          <div className="absolute bottom-8 left-14 z-20 flex max-w-xl flex-col overflow-hidden rounded border">
            <CodeSourceBanners
              file={profile.codeSource === false ? null : fileName}
              problem={codeProblem}
              problemKind={codeProblemKind}
              blocked={codeBlocked?.reason ?? null}
              {...(codeBlocked?.choice ? { changeAll: codeBlocked.choice } : {})}
              {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
              onDismissProblem={() => {
                setCodeProblem(null);
                setCodeProblemKind(null);
              }}
              onDismissBlocked={() => useStore.getState().dismissCodeBlocked()}
            />
          </div>
        )}
        {importWarnings.length > 0 && (
          <aside
            role="status"
            className="border-warning bg-surface absolute left-14 top-12 z-20 max-h-40 max-w-md overflow-auto rounded border p-3 text-xs"
          >
            {importWarnings.map((warning, index) => (
              <p key={index}>{warning}</p>
            ))}
          </aside>
        )}
      </div>
    </ThreeDHostProvider>
  );
}

/**
 * The `3d-design` editor surface — the parametric profile. This is what
 * `deployments/platform/cloudflare/web-app-worker/src/editors/loaders.ts` loads for the `3d-design` id; the studio id loads
 * `@commandagi/app-3d-studio/ui`, which is the same component with the other profile.
 */
/** The last trace of each file's numbers this page made, for the editor to give back (`CodeRunInput.trace`). */
const lastTraces = new Map<string, NumberTrace>();
const LAST_TRACES_KEPT = 16;
function keepLastTrace(file: string, trace: NumberTrace) {
  lastTraces.delete(file);
  lastTraces.set(file, trace);
  if (lastTraces.size > LAST_TRACES_KEPT) lastTraces.delete(lastTraces.keys().next().value!);
}
/** How long after the model is built the trace ahead of an edit starts, and how long a person's quiet resumes it. */
const TRACE_AHEAD_AFTER_MS = 300;
const TRACE_RESUMES_AFTER_MS = 600;

export default function ThreeDEditor(props: EditorSurfaceProps) {
  return <ThreeDSurface {...props} profile={DESIGN_PROFILE} />;
}
