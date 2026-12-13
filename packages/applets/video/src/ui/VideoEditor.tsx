"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import type { DropMenuItem } from "@commandagi/ui";
import { CodeSourceBanners, FocusFrame } from "@commandagi/appkit-ui";
import { usePublishEditorGraph } from "@commandagi/appkit-ui";
import {
  createVideoOpRegistry,
  EMPTY_INSTANCE_RESOLVER,
  type VideoEvalCtx,
} from "@commandagi/app-video/graph";
import {
  evaluateGraph,
  setLiterals,
  type GraphNode,
  type InstanceResolver,
  type InstanceLoadCache,
} from "@commandagi/document/graph";
import {
  genNodeModelId,
  resolveGenNodeInputs,
  registerGenNodes,
  bytesToDataUri,
  GEN_NODE_PROVENANCE_KEY,
  genOutputRecord,
} from "@commandagi/document/genmodels";
import { literals, wireOf } from "@commandagi/document/graph";
import type { OpGraph } from "@commandagi/document/graph/types";
import {
  EditorStoreProvider,
  activateEditorStore,
  createEditorStore,
  useEditor,
  useEditorStore,
} from "./state/store";
import { CODE_VIDEO, useVideoCode } from "./useVideoCode";
import { followArtboardRename, videoArtboardResolver, videoInstanceResolver, type ArtboardCache } from "./core/instances";
import { relativeFrom } from "@commandagi/document/references";
import { useTranslations } from "../messages";

// ── node-graph dock: a STABLE handle the host mounts a Blender-style op-graph editor over ─────────────────
// The video registry + a pure evaluate, created ONCE at module scope so the published handle stays stable.
// `evaluate` is cheap: the composite op WRAPS `buildRenderPlan` — it builds a structural RenderPlan, it does
// NOT decode/render frames — so it is safe to run live for the dock's per-node previews + error surfacing.
// No `rasterPreview`: rendering a video frame is far too heavy for a live preview (node/number/text previews
// degrade gracefully without it), and there's no cheap `audio`-port waveform summary to pass either.
const videoRegistry = createVideoOpRegistry();

// LIVE nested-composition resolution for the dock: `videoInstanceResolver` (core/instances.ts) loads every
// referenced video (`.vid.tsx`) (async, host-side) into this resolver BEFORE eval, so
// `video.instance` nodes render their nested frames. Object URLs made here live for the session (reused via the
// cache); they are not revoked until reload — a bounded, coarse leak acceptable for an editor session.

// Each editor keeps its own ref-keyed load cache (a ref is relative to its document, so two documents must not share
// one) so graph rebuilds don't re-fetch/re-run a sub whose source hasn't changed. Coarse invalidation only: a
// changed source is picked up on the next full editor open.

// Module-scoped so the published `evaluate` handle stays referentially stable while the resolver refreshes.
let activeInstanceResolver: InstanceResolver<VideoEvalCtx> = EMPTY_INSTANCE_RESOLVER;
const videoEvaluate = (g: OpGraph) =>
  evaluateGraph(g, videoRegistry, {
    registry: videoRegistry,
    resolver: activeInstanceResolver,
  } as VideoEvalCtx).outputs;
import { ProjectPanel } from "./ui/ProjectPanel";
import { CenterViewer } from "./ui/viewer/CenterViewer";
import { findClip, homeTrack, projectDuration } from "../project";
import { EffectControls } from "./ui/EffectControls";
import { ColorPanel } from "./ui/ColorPanel";
import { EffectsBrowser } from "./ui/EffectsBrowser";
import { AudioMixer } from "./ui/AudioMixer";
import { VoicePanel } from "./ui/VoicePanel";
import { Meters } from "./ui/Meters";
import { LoadingSquare, timecodeFormat } from "@commandagi/appkit-ui";
import { StatusBar, ToolSearch, useCommands, type ToolMode, type StudioCommand, type Hint } from "@commandagi/appkit-ui/studio/creative";
import { Timeline } from "./ui/Timeline";
import { IconHand, IconRazor, IconRipple, IconRoll, IconSelect, IconSlip, IconType, IconUpload } from "./ui/icons";
import type { EditTool } from "./state/editing";
import { ExportPanel } from "./ui/ExportPanel";
import { StripGraphPanel } from "./ui/StripGraphPanel";
import { useDeclaredCommands } from "@commandagi/appkit-ui/operations";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { VIDEO_OPERATIONS, VIDEO_TOOLS, type VideoOperationContext } from "../operations";
import { ToastStack, toast } from "./ui/toast";
import { useShortcuts } from "./ui/useShortcuts";
import { DocumentHostContext } from "./core/documentHost";
import { importFiles, enrichAsset } from "./core/media";
import { createProject, clipFromAsset } from "../project";
import { sizeFromFirstClip } from "./state/editing";
import { emptyVideo, writeBackVideo } from "../code-source";
import type { MediaAsset } from "../types";
import "./editor.css";

/**
 * Fullscreen video / music studio editor surface (ported from vid-x), re-slotted onto the
 * shared {@link FocusFrame} in-place focus shell (the same layout the eda editor uses):
 *
 *   - the app header carries the file name + Back (onClose) and the More menu (Save / Export / Exit),
 *   - `left`   → the tabbed media/transitions/effects/titles/clip-art library (LeftPanel),
 *   - children → the program monitor + transport + clip-editor/piano-roll/notation/curve (CenterViewer),
 *   - `right`  → the inspector tabs (RightPanel), hosted in the shared RightDock,
 *   - `bottom` → the timeline (TimelineRegion, resizable) — the pop-up bottom panel.
 *
 * The vid-x chrome (LeftPanel / RightPanel / CenterViewer / Timeline / editor.css) is unchanged —
 * each slot just wraps its verbatim content in a `vedit-root vedit-embed` host so the scoped vid-x
 * styles apply inside the FocusFrame slots. The engine, core domain logic and Zustand store stay
 * verbatim; Drive I/O is wired through the {@link EditorSurfaceProps} contract: a video is code (`.vid.tsx`), and
 * each edit is written back into it (`useVideoCode`); a raw media file opens as an import, its first clip, and the
 * first save writes a new `.vid.tsx` beside it that names it; the MP4 export writes a NEW Drive file.
 */
export default function VideoEditor(props: EditorSurfaceProps & { showStripGraph?: boolean }): React.ReactElement {
  // One store per pane: two panes may show two projects, or one project twice.
  const store = useMemo(() => createEditorStore(), []);
  return (
    <EditorStoreProvider store={store}>
      <VideoEditorPane {...props} />
    </EditorStoreProvider>
  );
}

function VideoEditorPane({
  fileId,
  url,
  fileName,
  canEdit,
  mode,
  onRename,
  onExport,
  onExportFile,
  onClose,
  readFileById,
  readSibling,
  writeSibling,
  listFiles,
  showStripGraph = false,
  dir,
  runGenModel,
  genModels,
  onReady,
  watchFile,
  onOpenPart,
  untitled,
  onSave,
  nameDocument,
}: EditorSurfaceProps & { showStripGraph?: boolean }): React.ReactElement {
  const store = useEditorStore();
  const tCode = useTranslations("editors.video.videoEditor");
  // A video is code (`<name>.vid.tsx`): the file is the document, and each edit is written back into it. Any other
  // file this editor opens is media, imported as the first clip of a video not yet written.
  const codeFile = CODE_VIDEO.test(fileName);
  const code = useVideoCode({
    store,
    active: codeFile,
    fileName,
    readSibling,
    writeSibling,
    watchFile,
    untitled,
    saveNew: (text) => onSave(text, "text/plain"),
    nameNew: nameDocument,
    missingMedia: (files) => tCode("code.missingMedia", { files }),
  });
  const instanceCache = useRef<InstanceLoadCache<VideoEvalCtx>>(new Map());
  const artboardCache = useRef<ArtboardCache>(new Map());
  const refusedShown = useRef(new Set<string>());
  // What the Media panel needs of this document: its folder (a clip written into the sequence is named relative to it)
  // and the project's files (the folder that was opened), which it offers to put on the timeline in place.
  const documentHost = useMemo(
    () => ({
      dir,
      self: fileName,
      readSibling: readSibling ?? null,
      writeSibling: codeFile && writeSibling ? writeSibling : null,
      files: {
        list: async () =>
          ((await listFiles?.("project")) ?? []).map((m) => ({ path: m.id, name: m.name })),
        read: async (path: string) => (await readFileById?.(path)) ?? null,
      },
      // Media brought in from the computer become files beside the video (`<stem>.assets/<name>`), so the code names them.
      writeMedia:
        codeFile && writeSibling
          ? async (file: File) => {
              const path = `${fileName.replace(CODE_VIDEO, "")}.assets/${file.name}`;
              await writeSibling(path, new Uint8Array(await file.arrayBuffer()), file.type || undefined);
              return path;
            }
          : null,
      // A list of the folder's videos names each by its path in the drive; a sibling is read and written from this file.
      followArtboardRename:
        codeFile && writeSibling && listFiles
          ? async (from: string, to: string) => {
              const files = ((await listFiles("project").catch(() => [])) ?? []).map((m) => ({ path: relativeFrom(dir, m.id), name: m.name }));
              const { written, refused } = await followArtboardRename({ self: fileName, from, to, files, read: readSibling, write: (path, text) => writeSibling(path, text) });
              if (written.length) toast.ok(tCode("code.artboardFollowed", { name: to, files: written.join(", ") }));
              if (refused.length) toast.error(tCode("code.artboardNotFollowed", { from, to, files: refused.join(", ") }));
            }
          : null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dir, listFiles, readFileById, codeFile, writeSibling, readSibling, fileName],
  );
  const t = useTranslations("editors.video.videoEditor");
  const [showExport, setShowExport] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  // A sequence with nothing in it opens on the Project panel, where its media come in.
  useEffect(() => {
    if (loaded && store.getState().project.tracks.every((tr) => tr.clips.length === 0)) store.getState().setRightTab("project");
  }, [loaded, store]);

  // Lift the host's single loading animation once the project has decoded (or failed) — the host keeps
  // it up over this booting editor until then, so the loader never restarts as our own LoadingVeil.
  useEffect(() => {
    if (loaded || loadError) onReady?.();
  }, [loaded, loadError, onReady]);

  // Undo/redo state for the header actions (read from the store). The header shows the Drive FILE name
  // (renamed via the host), not a separate in-project name.
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);

  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): report the clips the human has selected (or focused), so
  // an agent hears "they mean the `intro` clip" rather than "they gestured at a screen region".
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const focusedClipId = useEditor((s) => s.focusedClipId);
  const project = useEditor((s) => s.project);
  const describeClip = useCallback(
    (id: string) => {
      const clip = findClip(project, id)?.clip as { name?: string; kind?: string } | undefined;
      return { node: id, label: clip?.name ?? id, kind: clip?.kind ?? "clip" };
    },
    [project],
  );
  usePublishDeixisPicker(`video:${fileId}`, (region) => {
    // Timeline clips carry `data-clip-id`, so circling a stretch of the timeline reports those clips.
    const hits = pickDomTargets(region, {
      selector: "[data-clip-id]",
      toTarget: (el) => {
        const id = (el as HTMLElement).dataset.clipId;
        return id ? describeClip(id) : null;
      },
    });
    if (hits.length) return hits;
    const ids = selectedClipIds.length ? selectedClipIds : focusedClipId ? [focusedClipId] : [];
    return ids.map(describeClip);
  });

  // The keyboard belongs to the pane the focus is in (React events bubble through the docks the frame hoists into the
  // shell), so a key typed in the explorer or another editor never splits a clip here.
  const onKeyDown = useShortcuts();
  const rootRef = useRef<HTMLDivElement>(null);
  const opRoot = useCallback(() => rootRef.current, []);
  // Browser tests read and drive the store (tests/workbench/browser_video.py sets `commandagiTest` before the page loads).
  useEffect(() => {
    const g = globalThis as { commandagiTest?: boolean; commandagiVideo?: typeof useEditor };
    if (g.commandagiTest) g.commandagiVideo = useEditor;
  }, []);
  // This pane's store is the one non-component code acts on from the pane's first pointer, key or focus.
  const activate = useCallback(() => activateEditorStore(store), [store]);
  // A click into the pane redraws the shell and can leave nothing focused: keys then arrive on the page itself. They are
  // this editor's when this pane is the focused one (the shell marks it), and only then.
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && el !== document.body && el !== document.documentElement) return;
      // The shell marks the focused pane only when there are several (a lone pane is the focused one).
      const pane = rootRef.current?.closest(".pane");
      const several = (pane?.parentElement?.querySelectorAll(":scope > .pane").length ?? 1) > 1;
      if (pane && several && !pane.classList.contains("focused")) return;
      if (!rootRef.current?.isConnected) return;
      onKeyDown(e);
    };
    window.addEventListener("keydown", onWindowKey, true);
    return () => window.removeEventListener("keydown", onWindowKey, true);
  }, [onKeyDown]);

  // Publish the live op-graph UP to the host so it can mount a node-graph editor beside this surface.
  // Unconditional (hooks rule): subscribe to the store's canonical graph + its one write path (mutate).
  const graph = useEditor((s) => s.graph);
  const mutate = useEditor((s) => s.mutate);

  // Async-prep the LIVE nested-composition resolver whenever the graph changes: `videoInstanceResolver` loads
  // every referenced video (recursively, deduped, ref-cached) from its own code — hydrating media
  // into live object URLs — so `video.instance` nodes both render (RenderPlan) AND draw (preview) their
  // nested frames. The resolver is installed into the STORE (every display-eval surface — dock, preview,
  // thumbnails — reads that ONE resolver) and mirrored to `activeInstanceResolver` (the dock's stable
  // evaluate handle). `setInstanceResolver` bumps `resolverVersion`, the post-load repaint trigger.
  // The artboards (`renderable` clips) of the video and of the videos it nests are resolved after it, from the drawings
  // they name. A composition that includes itself is refused once, by its chain.
  const setInstanceResolver = useEditor((s) => s.setInstanceResolver);
  const setRenderableResolver = useEditor((s) => s.setRenderableResolver);
  useEffect(() => {
    let alive = true;
    void videoInstanceResolver(graph, readSibling ?? null, { cache: instanceCache.current, self: fileName }).then(async (resolver) => {
      if (!alive) return;
      activeInstanceResolver = resolver;
      setInstanceResolver(resolver);
      for (const why of resolver.refused)
        if (!refusedShown.current.has(why)) {
          refusedShown.current.add(why);
          toast.error(tCode("code.compositionCycle", { chain: why }));
        }
      const artboards = await videoArtboardResolver(resolver.graphs, readSibling ?? null, { cache: artboardCache.current });
      if (alive) setRenderableResolver(artboards);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  // Merge the creative-model registry as runnable GenNodes (video + image outputs — Video lands clips).
  const genRegistry = useMemo(
    () => registerGenNodes(videoRegistry, genModels ?? [], ["video", "image"]),
    [genModels],
  );
  // Encode a WIRED upstream Video node's media (a clip/source) as a data URI, so a native clip can feed a
  // GenNode input (video_edit / lipsync / video→audio). Resolves the node's asset (or its source's), fetches
  // the object-URL bytes. Large but correct — a short clip base64s fine.
  const encodeNativeInput = useCallback(
    async (nodeId: string, _port: string): Promise<string | null> => {
      const st = store.getState();
      let n = st.graph.nodes[nodeId];
      // A clip node → walk to its wired `source` node (which carries the asset descriptor).
      if (n && !literals(n).asset) {
        const src = wireOf(n, "source");
        if (src) n = st.graph.nodes[src.node];
      }
      const asset = n && ((literals(n).asset as { url?: string; kind?: string } | undefined) ?? undefined);
      const url = asset?.url ?? st.assets[(literals(n).assetId as string | undefined) ?? ""]?.url;
      if (typeof url !== "string") return null;
      const res = await fetch(url).catch(() => null);
      if (!res?.ok) return null;
      const buf = await res.arrayBuffer();
      return bytesToDataUri(buf, asset?.kind === "audio" ? "audio/mpeg" : "video/mp4");
    },
    [],
  );
  // Run a GenNode: generate → import the media as a MediaAsset → drop it as a clip on the matching track,
  // baking the fileId onto the gen node.
  const runNode = useCallback(
    async (node: GraphNode) => {
      if (!runGenModel) return;
      const modelId = genNodeModelId(node.type);
      if (!modelId) return;
      const st = store.getState();
      const inputs = await resolveGenNodeInputs(
        node,
        st.graph,
        genRegistry,
        (id) => readFileById?.(id) ?? Promise.resolve(null),
        encodeNativeInput,
      );
      const res = await runGenModel({
        modelId,
        inputs: inputs as Record<string, string | number | boolean | undefined>,
      });
      if (!res) return;
      const bytes = readFileById ? await readFileById(res.file.id) : null;
      if (!bytes) return;
      const file = new File([bytes], res.file.name, { type: res.file.contentType });
      const [asset] = await importFiles([file]);
      if (!asset) return;
      const st2 = store.getState();
      st2.addAssets([asset]);
      const track =
        st2.project.tracks.find((trk) => (asset.kind === "audio") === (trk.kind === "audio")) ??
        st2.project.tracks[0];
      if (track) st2.addClipFromAsset(asset.id, track.id, 0);
      st2.mutate((g) => setLiterals(g, node.id, { [GEN_NODE_PROVENANCE_KEY]: genOutputRecord(res.file.id) }));
    },
    [runGenModel, readFileById, genRegistry, encodeNativeInput],
  );

  // Published for the node-graph app and the agents; not docked in the bottom region: one strip's graph is the strip
  // panel (ui/StripGraphPanel.tsx), floating beside the strip.
  usePublishEditorGraph({
    id: `video:${graph.id}`,
    title: "Video",
    dock: false,
    graph,
    mutate,
    registry: genRegistry,
    evaluate: videoEvaluate,
    runNode,
  });

  // The timeline's previews (filmstrip, waveform, thumbnail) are made after the media show, one asset at a time: a video
  // in code opens on the light probe of its media (core/hydrate.ts), and so does a file an agent adds to it.
  useEffect(() => {
    let alive = true;
    const tried = new Set<string>();
    let running = false;
    const backfill = async () => {
      if (running) return;
      running = true;
      try {
        for (;;) {
          const asset = Object.values(store.getState().assets).find(
            (a) =>
              !tried.has(a.id) &&
              ((a.kind === "video" && (!a.filmstrip?.length || !a.waveform || !a.thumbnail)) ||
                (a.kind === "audio" && !a.waveform) ||
                (a.kind === "image" && !a.thumbnail)),
          );
          if (!asset || !alive) return;
          tried.add(asset.id);
          const patch = await enrichAsset(asset);
          if (alive && patch) store.getState().mergeAsset(asset.id, patch);
        }
      } finally {
        running = false;
      }
    };
    void backfill();
    const unsubscribe = store.subscribe((st, prev) => {
      if (st.assets !== prev.assets) void backfill();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [store]);

  // ── Load the file into the store on mount ────────────────────────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (codeFile) {
          // The code session reads the file through the sibling door, so the first write-back replaces that version.
          await code.open();
          if (alive) setLoaded(true);
          return;
        }
        const res = await fetch(url);
        if (!res.ok) throw new Error(t("errors.couldNotLoad", { fileName }));
        const blob = await res.blob();
        // Raw media: import it as the first asset + first clip of a video. It stays the file it is; the video that
        // the first save writes beside it names it by its name.
        const file = new File([blob], fileName, { type: blob.type });
        const imported = await importFiles([file]);
        if (!alive) return;
        const asset: MediaAsset | undefined = imported[0];
        if (!asset) throw new Error(t("errors.unsupportedMedia"));
        asset.path = fileName.split("/").pop() ?? fileName;
        const project = createProject(stripExt(fileName, t("untitledProject")));
        // A sequence made from a clip takes the clip's frame (Premiere's "new sequence from clip").
        const size = asset.kind === "audio" ? null : sizeFromFirstClip(project.settings, asset);
        if (size) Object.assign(project.settings, size);
        const targetKind = asset.kind === "audio" ? "audio" : "video";
        const track = homeTrack(project.tracks, targetKind) ?? project.tracks[0];
        if (track) {
          const clip = clipFromAsset(asset, track.id, 0);
          track.clips.push(clip);
        }
        store.getState().loadProject(project, { [asset.id]: asset });
        if (alive) setLoaded(true);
      } catch (err) {
        if (alive) {
          setLoadError((err as Error).message);
          toast.error(t("toast.openFailed", { message: (err as Error).message }));
        }
      }
    })();
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // ── Save → a video is written as each edit is made; an import's first save writes its `.vid.tsx` ─
  // Stable, like every other handler this component hands to FocusFrame: `onSave` is a dependency of
  // the effect that pushes the header slot, so a fresh closure per render re-pushes the whole header.
  const save = useCallback(async () => {
    if (!canEdit) return;
    // A video is written as each edit is made: saving writes what is pending and waits for it.
    if (codeFile) return code.save();
    setSaving(true);
    try {
      // An import: the first save writes a NEW `.vid.tsx` beside the media, never a document over someone's file. It
      // is written as the editor writes an empty video's first edit, then opened in its own tab.
      if (!onExportFile) throw new Error(t("errors.importNeedsHost"));
      const stem = stripExt(fileName, t("untitledProject"));
      const taken = new Set(((await listFiles?.("folder").catch(() => [])) ?? []).map((f) => f.name.toLowerCase()));
      let name = `${stem}.vid.tsx`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} ${n}.vid.tsx`;
      const videoName = name.replace(CODE_VIDEO, "");
      const written = writeBackVideo("", emptyVideo(videoName), store.getState().getGraph(), videoName);
      if (written.kind === "refused") throw new Error(written.reason);
      const created = await onExportFile(written.text, name, "text/plain");
      if (!created) throw new Error(t("errors.saveAsFailed", { name }));
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1600);
      toast.ok(t("toast.projectSaved"));
      onOpenPart?.(created.id, "video-editor");
    } catch (err) {
      toast.error(t("toast.saveFailed", { message: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }, [canEdit, onExportFile, onOpenPart, listFiles, fileName, t, codeFile, code.save]);

  const handleSave = useCallback(() => void save(), [save]);
  const handleUndo = useCallback(() => store.getState().undo(), []);
  const handleRedo = useCallback(() => store.getState().redo(), []);

  // There is deliberately NO second store here. This editor used to keep a private IndexedDB snapshot
  // under one global key and offer it back as "Unsaved changes from a previous … were recovered" — a
  // leftover from the standalone NLE this was ported from. It was wrong on three counts once the editor
  // became a Drive document: it held exactly ONE project (opening a second silently deleted the first's
  // snapshot), no other editor had it so nothing could be relied on, and it was a second copy of the
  // document that neither the ETag save path nor DocSync knew about. Drive is the one store.

  // Prevent the browser from navigating when media is dropped outside the bin.
  useEffect(() => {
    const prevent = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  // ── The More menu in the app header: Export (MP4) / Exit. (Save lives in the header now.) ──
  //
  // Everything this component hands to FocusFrame below is MEMOISED, and that is load-bearing rather
  // than tidiness. FocusFrame lists these props in the deps of the effects that push the header slot,
  // the header controls and the shell's left/right/bottom panels; a fresh array or element each render
  // re-pushes all of them, each push re-renders the shell, and the shell's re-render comes back around.
  // The measured result was ~70 whole-app commits per second while the editor sat idle.
  const menu = useMemo<DropMenuItem[]>(
    () => [
      { label: t("menu.export"), onSelect: () => setShowExport(true) },
      { label: t("menu.exitEditor"), onSelect: onClose },
    ],
    [t, onClose],
  );

  // Exporting is the end of every edit: it sits in the pane's header beside save, not only in the ⋯ menu.
  const headerExtra = useMemo(
    () => (
      <button
        type="button"
        className="cagi-head-button"
        title={t("header.exportTitle")}
        aria-label={t("header.export")}
        data-video-export=""
        onClick={() => setShowExport((open) => !open)}
      >
        <IconUpload size={14} />
      </button>
    ),
    [t],
  );

  // The right dock (Premiere's panels as an icon rail): effect controls, colour, effects, the project's media and the
  // audio mixer. The shell adds its own Agent tab.
  const rightTab = useEditor((s) => s.rightTab);
  const setRightTab = useEditor((s) => s.setRightTab);
  const rightTabs = useMemo(
    () => [
      { id: "controls", label: t("panels.controls"), icon: "sliders" },
      { id: "color", label: t("panels.color"), icon: "palette" },
      { id: "effects", label: t("panels.effects"), icon: "zap" },
      { id: "project", label: t("panels.project"), icon: "folder" },
      { id: "audio", label: t("panels.audio"), icon: "music" },
      { id: "voice", label: "Voice", icon: "mic" },
    ],
    [t],
  );
  const right = useMemo(
    () => (
      <div className="vedit-dock-panel" tabIndex={-1}>
        {rightTab === "color" ? <ColorPanel /> : rightTab === "effects" ? <EffectsBrowser /> : rightTab === "project" ? <ProjectPanel /> : rightTab === "audio" ? <AudioMixer /> : rightTab === "voice" ? <VoicePanel /> : <EffectControls />}
      </div>
    ),
    [rightTab],
  );

  // The tools (Premiere's tool column), as operations.ts declares them; they lead the pane's tool row as every
  // editor's modal tools do (docs/regions.md § the tool strip). None has
  // options of its own, so none has an options strip. Their keys are the editor's (useShortcuts).
  const editTool = useEditor((s) => s.editTool);
  const setEditTool = useEditor((s) => s.setEditTool);
  const tk = useFullKeys("");
  const tools = useMemo<ToolMode[]>(
    () =>
      VIDEO_TOOLS.map((tool) => ({
        id: tool.id,
        label: tk(tool.label),
        shortcut: tool.shortcut,
        glyph: TOOL_GLYPHS[tool.id as EditTool],
        section: tool.id === "hand" ? "view" : tool.id === "type" ? "type" : "edit",
      })),
    [tk],
  );

  // The declared operations' palette entries open their panel (Export); the tools' make them active.
  const openExport = useCallback(() => setShowExport(true), []);
  const activateTool = useCallback((tool: { id: string }) => setEditTool(tool.id as EditTool), [setEditTool]);
  const opCtx = useMemo<VideoOperationContext>(() => ({}), []);
  const declared = useDeclaredCommands({
    operations: VIDEO_OPERATIONS,
    tools: VIDEO_TOOLS,
    ctx: opCtx,
    open: openExport,
    activate: activateTool,
  });

  // Every command once: Ctrl+K inside the editor and the shell's palette find them. The keys stay useShortcuts' (its
  // rules for focused controls and open clip editors), so the kit only shows them.
  const hasSource = useEditor((s) => !!s.source);
  const tMonitor = useTranslations("editors.video.monitor");
  const commands = useCommands(
    useMemo<StudioCommand[]>(() => {
      const st = () => store.getState();
      const front = () => st().project.tracks.find((tr) => tr.id === st().selectedTrackId && tr.kind === "video") ?? st().project.tracks.find((tr) => tr.kind === "video");
      const g = { tools: t("groups.tools"), play: t("groups.playback"), edit: t("groups.edit"), marks: t("groups.marks"), seq: t("groups.sequence"), view: t("groups.view") };
      const list: (StudioCommand & { bind?: boolean })[] = [
        ...declared.map((c) => (c.id.startsWith("tool.") ? { ...c, group: g.tools } : c)),
        { id: "play", label: t("commands.play"), group: g.play, shortcut: "Space", run: () => st().togglePlay() },
        { id: "shuttle.back", label: t("commands.shuttleBack"), group: g.play, shortcut: "J", run: () => st().shuttle(-1) },
        { id: "shuttle.stop", label: t("commands.shuttleStop"), group: g.play, shortcut: "K", run: () => st().stopShuttle() },
        { id: "shuttle.forward", label: t("commands.shuttleForward"), group: g.play, shortcut: "L", run: () => st().shuttle(1) },
        { id: "mark.in", label: t("commands.markIn"), group: g.marks, shortcut: "I", run: () => st().setRangeIn() },
        { id: "mark.out", label: t("commands.markOut"), group: g.marks, shortcut: "O", run: () => st().setRangeOut() },
        { id: "mark.clear", label: t("commands.clearInOut"), group: g.marks, run: () => st().clearRange() },
        { id: "marker.add", label: t("commands.addMarker"), group: g.marks, shortcut: "M", run: () => st().addMarker() },
        { id: "marker.previous", label: t("commands.previousMarker"), group: g.marks, run: () => st().seekMarker(-1) },
        { id: "marker.next", label: t("commands.nextMarker"), group: g.marks, run: () => st().seekMarker(1) },
        { id: "source.insert", label: t("commands.insert"), group: g.edit, shortcut: ",", enabled: hasSource, run: () => void st().editSource("insert") },
        { id: "source.overwrite", label: t("commands.overwrite"), group: g.edit, shortcut: ".", enabled: hasSource, run: () => void st().editSource("overwrite") },
        {
          id: "source.fit",
          label: t("commands.fitToFill"),
          group: g.edit,
          enabled: hasSource,
          run: () => {
            if (!st().editSource("fit")) toast.error(tMonitor("fitRefused"));
          },
        },
        { id: "match.frame", label: t("commands.matchFrame"), group: g.edit, shortcut: "F", run: () => void st().matchFrame() },
        { id: "source.close", label: t("commands.closeSource"), group: g.view, enabled: hasSource, run: () => st().closeSource() },
        { id: "split", label: t("commands.split"), group: g.edit, shortcut: "S", run: () => st().splitAt(st().currentTime) },
        { id: "trim.start", label: t("commands.rippleTrimStart"), group: g.edit, shortcut: "Q", run: () => st().rippleTrimToPlayhead("start") },
        { id: "trim.end", label: t("commands.rippleTrimEnd"), group: g.edit, shortcut: "W", run: () => st().rippleTrimToPlayhead("end") },
        { id: "delete", label: t("commands.delete"), group: g.edit, shortcut: "Delete", run: () => st().deleteSelected() },
        { id: "delete.ripple", label: t("commands.rippleDelete"), group: g.edit, shortcut: "Shift+Delete", run: () => st().rippleDeleteSelected() },
        {
          id: "clip.detachAudio",
          label: t("commands.detachAudio"),
          group: g.edit,
          run: () => {
            const s = st();
            const id = s.selectedClipIds[0];
            if (id) s.detachAudio(id);
          },
        },
        { id: "duplicate", label: t("commands.duplicate"), group: g.edit, run: () => st().duplicateSelected() },
        { id: "copy", label: t("commands.copy"), group: g.edit, shortcut: "Mod+C", run: () => st().copySelected() },
        { id: "cut", label: t("commands.cut"), group: g.edit, shortcut: "Mod+X", run: () => st().cutSelected() },
        { id: "paste", label: t("commands.paste"), group: g.edit, shortcut: "Mod+V", run: () => st().paste() },
        { id: "title.add", label: t("commands.addTitle"), group: g.seq, keywords: "text type caption", run: () => void (front() && st().addTextClip(front()!.id, st().currentTime)) },
        { id: "adjustment.add", label: t("commands.addAdjustment"), group: g.seq, run: () => void (front() && st().addAdjustmentClip(front()!.id, st().currentTime)) },
        { id: "midi.add", label: t("commands.addMidiClip"), group: g.seq, run: () => void st().addMidiTrackAndClip(st().currentTime) },
        { id: "track.video", label: t("commands.addVideoTrack"), group: g.seq, run: () => st().addTrack("video") },
        { id: "track.audio", label: t("commands.addAudioTrack"), group: g.seq, run: () => st().addTrack("audio") },
        { id: "track.midi", label: t("commands.addMidiTrack"), group: g.seq, run: () => st().addTrack("midi") },
        { id: "snapping", label: t("commands.snapping"), group: g.view, run: () => st().toggleSnapping() },
        { id: "zoom.in", label: t("commands.zoomIn"), group: g.view, shortcut: "=", run: () => st().zoomBy(1.3) },
        { id: "zoom.out", label: t("commands.zoomOut"), group: g.view, shortcut: "-", run: () => st().zoomBy(1 / 1.3) },
        { id: "zoom.fit", label: t("commands.zoomFit"), group: g.view, shortcut: "\\", run: () => st().zoomToFit() },
      ];
      return list.map((c) => ({ ...c, bind: false }));
    }, [t, declared, store, hasSource]),
    { scope: rootRef },
  );

  // The pane's foot: what the pointer does with the active tool, and the sequence's facts.
  const settings = useEditor((s) => s.project.settings);
  const seqDuration = useEditor((s) => projectDuration(s.project));
  const sourceShown = useEditor((s) => s.monitor === "source" && !!s.source);
  const hints = useMemo<Hint[]>(() => {
    const h = (keys: string, text: string): Hint => ({ keys, text });
    if (sourceShown) return [h("I / O", t("hints.markSource")), h(",", t("hints.insert")), h(".", t("hints.overwrite")), h("Esc", t("hints.backToProgram"))];
    switch (editTool) {
      case "ripple":
        return [h(t("hints.drag"), t("hints.rippleTrim")), h("Q / W", t("hints.rippleToPlayhead"))];
      case "razor":
        return [h(t("hints.click"), t("hints.razor")), h("S", t("hints.splitAtPlayhead"))];
      case "slip":
        return [h(t("hints.drag"), t("hints.slip"))];
      case "hand":
        return [h(t("hints.drag"), t("hints.hand"))];
      case "type":
        return [h(t("hints.click"), t("hints.type")), h("Esc", t("hints.backToSelect"))];
      default:
        return [h(t("hints.click"), t("hints.select")), h(t("hints.drag"), t("hints.move")), h(t("hints.ctrlDrag"), t("hints.rearrange")), h(t("hints.altDrag"), t("hints.slip"))];
    }
  }, [editTool, t, sourceShown]);
  const status = useMemo(
    () => (
      <StatusBar
        hints={hints}
        facts={[`${settings.width} × ${settings.height}`, t("facts.fps", { fps: settings.fps }), timecodeFormat({ fps: settings.fps }).format(seqDuration)]}
      />
    ),
    [hints, settings.width, settings.height, settings.fps, seqDuration, t],
  );

  // The timeline is the primary work of this editor, so it is the pane's own dock (part of the picture, above
  // the shell's bottom pane, which stays for events and the terminal), never a tab in the hood (docs/regions.md).
  const dock = useMemo(
    () => <TimelineDock />,
    [],
  );

  // Canvas slot: the program monitor + transport + viewer-mode editors.
  const canvas = (
    <div ref={rootRef} className="vedit-root vedit-embed vedit-slot-fill" tabIndex={-1} data-op-root="">
      {codeFile && (
        <div className="vedit-code-notices">
          <CodeSourceBanners
            file={fileName}
            problem={code.problem}
            blocked={code.blocked}
            {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
            onDismissProblem={code.dismissProblem}
            onDismissBlocked={code.dismissBlocked}
          />
        </div>
      )}
      {loadError ? (
        <div className="vedit-canvas-error">
          <div style={{ textAlign: "center", padding: 40 }}>
            <p className="hint">{loadError}</p>
            <button className="ghost" style={{ marginTop: 12 }} onClick={onClose}>
              {t("loadError.close")}
            </button>
          </div>
        </div>
      ) : (
        <CenterViewer />
      )}
      {/* Disabled by default (gets in the way on select/hover); pass showStripGraph to re-enable. */}
      {showStripGraph && loaded && !loadError && <StripGraphPanel readSibling={readSibling ?? null} />}
      <ToolSearch commands={commands} />
      {/* When a host owns the loading animation (`onReady` provided by EditorHost), it keeps its single
          loader up over this booting editor — so we DON'T also paint our own veil (a second, restarting
          loader). Standalone mounts (no host) still show it. */}
      {!loaded && !loadError && !onReady && <LoadingVeil name={fileName} />}
    </div>
  );

  return (
    <div
      className="contents"
      onKeyDown={onKeyDown}
      onKeyDownCapture={activate}
      onPointerDownCapture={activate}
      onFocusCapture={activate}
    >
      <DocumentHostContext.Provider value={documentHost}>
      <FocusFrame
        revealRight={rightTab}
        fileName={fileName}
        kind="Video"
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        onSave={handleSave}
        saveState={codeFile ? (code.busy ? "saving" : "saved") : saving ? "saving" : savedFlash ? "saved" : "idle"}
        canSave={canEdit}
        headerExtra={headerExtra}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={canUndo}
        canRedo={canRedo}
        modes={loadError ? undefined : tools}
        activeMode={editTool}
        onModeChange={(id) => setEditTool(id as EditTool)}
        right={loadError ? undefined : right}
        rightTabs={loadError ? undefined : rightTabs}
        rightActiveTab={rightTab}
        onRightTabChange={setRightTab}
        bottomDock={loadError ? undefined : dock}
        status={loadError ? undefined : status}
        menu={menu}
      >
        {canvas}
      </FocusFrame>
      <ExportPanel open={showExport} onOpenChange={setShowExport} root={opRoot} fileName={fileName} onExport={onExport} />
      <ToastStack />
      </DocumentHostContext.Provider>
    </div>
  );
}

const TOOL_GLYPHS: Record<EditTool, React.ReactNode> = {
  select: <IconSelect size={15} />,
  ripple: <IconRipple size={15} />,
  roll: <IconRoll size={15} />,
  razor: <IconRazor size={15} />,
  slip: <IconSlip size={15} />,
  hand: <IconHand size={15} />,
  type: <IconType size={15} />,
};

const DOCK_KEY = "commandagi.video.timelineHeight";
const DOCK_MIN = 180;
const readDockHeight = (): number => {
  try {
    const n = Number(window.localStorage.getItem(DOCK_KEY));
    if (Number.isFinite(n) && n >= DOCK_MIN) return n;
  } catch {
    /* storage may be blocked; the default stands */
  }
  return 300;
};

/** The timeline docked under the program monitor: a hairline you drag to give it more or less of the pane. */
function TimelineDock(): React.ReactElement {
  const [height, setHeight] = useState(readDockHeight);
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const clamp = (h: number) => {
    const pane = host.current?.parentElement?.parentElement?.getBoundingClientRect().height ?? 900;
    return Math.max(DOCK_MIN, Math.min(h, Math.max(DOCK_MIN, pane - 200)));
  };
  const commit = (h: number) => {
    try {
      window.localStorage.setItem(DOCK_KEY, String(Math.round(h)));
    } catch {
      /* per-viewer convenience only */
    }
  };
  return (
    <div ref={host} className="vedit-dock" style={{ height }} tabIndex={-1} data-testid="video-timeline-dock">
      <div
        className="vedit-dock-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="resize timeline"
        tabIndex={0}
        onPointerDown={(e) => {
          drag.current = { y: e.clientY, h: height };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) setHeight(clamp(drag.current.h + (drag.current.y - e.clientY)));
        }}
        onPointerUp={() => {
          if (drag.current) commit(height);
          drag.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          const next = clamp(height + (e.key === "ArrowUp" ? 24 : -24));
          setHeight(next);
          commit(next);
        }}
      />
      <div className="vedit-dock-row">
        <div className="vedit-root vedit-embed">
          <Timeline />
        </div>
        <Meters className="vedit-dock-meters" />
      </div>
    </div>
  );
}

function LoadingVeil({ name }: { name: string }): React.ReactElement {
  const t = useTranslations("editors.video.videoEditor");
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        display: "grid",
        placeItems: "center",
        background: "var(--bg-0)",
        zIndex: 50,
      }}
    >
      <LoadingSquare label={t("loading", { name })} />
    </div>
  );
}

function stripExt(name: string, fallback: string): string {
  return name.replace(/\.[^.]+$/, "") || fallback;
}
