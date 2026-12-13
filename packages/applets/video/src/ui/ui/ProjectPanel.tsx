"use client";
import { relativeFrom } from "@commandagi/document/references";
import { useDocumentHost } from "../core/documentHost";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEditor, useEditorStore } from "../state/store";
import { importFiles } from "../core/media";
import { homeTrack } from "../../project";
import { toast } from "./toast";
import { IconFilm, IconImage, IconMusic, IconReplace, IconUpload } from "./icons";
import { cn } from "@commandagi/ui";
import { InspectorEmpty, InspectorSubhead, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { ParamImportDialog } from "@commandagi/appkit-ui";
import { runInWorker } from "@commandagi/document/code";
import { numericGraphInputs, type OpGraph, type PackageRef } from "@commandagi/document/graph";
import type { PanelParameter } from "@commandagi/appkit-ui";
import type { MediaAsset } from "../../types";
import { listRenderableViews } from "@commandagi/app-draw/renderable";
import { compositionCycles } from "../core/instances";
import {
  CODE_DRAWING,
  CODE_VIDEO,
  MEDIA_EXTENSIONS,
  extensionOf,
  offerable,
  type ProjectFile,
} from "../core/projectFiles";
import { setMediaDragData } from "./libraryDrop";
import { formatTimecode } from "../../utils";
import { useTranslations } from "../../messages";

/**
 * The Project panel (Premiere's): the sequence's media as a list with columns (double-click puts one on the timeline at
 * the playhead, drag puts it where you drop it), and under it the files of this folder that a clip could be made of —
 * a click puts one at the playhead, referenced where it is, so a saved sequence names `media/take-3.mp4` instead of a
 * second copy. Media from the computer (the import icon at the foot, or files dropped on the panel) are written once
 * beside the document (`<name>.assets/`).
 */
export function ProjectPanel(): React.ReactElement {
  const t = useTranslations("editors.video.project");
  const { dir, self, files: source, writeMedia } = useDocumentHost();
  const store = useEditorStore();
  const assets = useEditor((s) => s.assets);
  const addAssets = useEditor((s) => s.addAssets);
  const removeAsset = useEditor((s) => s.removeAsset);
  const importInstanceComposition = useEditor((s) => s.importInstanceComposition);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const fps = useEditor((s) => s.project.settings.fps);
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  // A parametric video (`.vid.tsx`) awaiting parameter overrides in the import dialog (kept with its live ref).
  const [nestedImport, setNestedImport] = useState<{
    ref: PackageRef;
    sub: OpGraph;
    params: PanelParameter[];
    name: string;
  } | null>(null);

  const listFiles = useCallback(async () => {
    if (!source) return setFiles([]);
    try {
      setFiles(await source.list());
    } catch {
      setFiles([]);
    }
  }, [source]);
  useEffect(() => {
    void listFiles();
  }, [listFiles]);

  const all = useMemo(() => Object.values(assets), [assets]);
  const usedPaths = useMemo(() => new Set(all.flatMap((a) => (a.path ? [a.path] : [])).map((p) => unrel(dir, p))), [all, dir]);
  const q = query.trim().toLowerCase();
  const cards = q ? all.filter((a) => a.name.toLowerCase().includes(q)) : all;
  const offered = useMemo(
    () => offerable(files ?? [], new Set([...usedPaths, unrel(dir, self)])).filter((f) => !q || f.path.toLowerCase().includes(q)),
    [files, usedPaths, q, dir, self],
  );

  const handleFiles = async (list: FileList | File[]) => {
    setImporting(t("toolbar.importingStart"));
    try {
      const imported = await importFiles(list, (name, done, total) => {
        setImporting(
          total
            ? name
              ? t("toolbar.importingNamed", { done, total, name })
              : t("toolbar.importingCount", { done, total })
            : null,
        );
      });
      if (imported.length) {
        // Each becomes a file beside the video, so its code names it by path.
        if (writeMedia)
          for (const asset of imported) if (asset.file && !asset.path) asset.path = await writeMedia(asset.file);
        addAssets(imported);
      } else {
        toast.error(t("toast.noMediaFound"));
      }
    } catch (err) {
      toast.error(t("toast.importFailed", { message: (err as Error).message }));
    } finally {
      setImporting(null);
    }
  };

  /** A file of the project, read and probed like an imported one but kept by its path: nothing is copied on save. */
  const addProjectFile = async (f: ProjectFile): Promise<MediaAsset | null> => {
    if (!source) return null;
    setImporting(t("toolbar.importingNamed", { done: 0, total: 1, name: f.name }));
    try {
      const bytes = await source.read(f.path);
      if (!bytes) {
        toast.error(t("toast.couldntLoad", { name: f.name }));
        return null;
      }
      const file = new File([bytes], f.name, { type: MEDIA_EXTENSIONS[extensionOf(f.name)] ?? "" });
      const [asset] = await importFiles([file]);
      if (!asset) {
        toast.error(t("toast.unsupportedMedia"));
        return null;
      }
      asset.path = relativeFrom(dir, f.path);
      addAssets([asset]);
      return asset;
    } catch {
      toast.error(t("toast.couldntLoad", { name: f.name }));
      return null;
    } finally {
      setImporting(null);
    }
  };

  // Click a PROJECT clip → drop it on the appropriate front track at the playhead (dragging still works too).
  const addProjectAssetAtPlayhead = (assetId: string) => {
    const s = store.getState();
    const asset = s.assets[assetId];
    if (!asset) return;
    const kind = asset.kind === "audio" ? "audio" : "video";
    const track = homeTrack(s.project.tracks, kind);
    if (track) s.addClipFromAsset(assetId, track.id, s.currentTime);
    else toast.error(t("toast.noTrack", { kind }));
  };

  /** Another video of the project (`.vid.tsx`) as a nested composition (live link or copy, with parameter overrides). */
  const insertProjectVideo = async (f: ProjectFile): Promise<void> => {
    try {
      const bytes = source ? await source.read(f.path) : null;
      if (!bytes) throw new Error("unreadable");
      let sub: OpGraph;
      try {
        sub = (await runInWorker({ path: f.name, source: new TextDecoder().decode(bytes), inputs: {} })).graph;
      } catch {
        toast.error(t("toast.notVideoProject", { name: f.name }));
        return;
      }
      const ref: PackageRef = { path: relativeFrom(dir, f.path), name: f.name };
      // A video that nests this one (at any depth) would include itself: refused before it is placed.
      const cycles = await compositionCycles(sub, ref.path!, self, async (rel) => (source ? await source.read(unrel(dir, rel)) : null));
      if (cycles.length) {
        toast.error(t("toast.compositionCycle", { chain: cycles[0]! }));
        return;
      }
      const params = numericGraphInputs(sub);
      setNestedImport({ ref, sub, params, name: f.name });
    } catch {
      toast.error(t("toast.couldntLoad", { name: f.name }));
    }
  };

  /** A drawing of the project (`.draw.tsx`) as an artboard at the playhead: its first page, drawn live from its code. */
  const insertArtboard = async (f: ProjectFile): Promise<void> => {
    const bytes = source ? await source.read(f.path).catch(() => null) : null;
    if (!bytes) {
      toast.error(t("toast.couldntLoad", { name: f.name }));
      return;
    }
    let pages = 0;
    try {
      pages = listRenderableViews((await runInWorker({ path: f.name, source: new TextDecoder().decode(bytes), inputs: {} })).graph).length;
    } catch {
      pages = 0;
    }
    if (!pages) {
      toast.error(t("toast.notDrawing", { name: f.name }));
      return;
    }
    const s = store.getState();
    const track = homeTrack(s.project.tracks, "video");
    if (!track) {
      toast.error(t("toast.noTrack", { kind: "video" }));
      return;
    }
    s.addArtboardClip(track.id, s.currentTime, { ref: { locator: relativeFrom(dir, f.path), fileKind: "drawing", representation: "auto" }, fit: "contain" }, f.name);
    toast.ok(t("toast.addedArtboard", { name: f.name }));
  };

  const onPickFile = async (f: ProjectFile) => {
    if (CODE_VIDEO.test(f.name)) return insertProjectVideo(f);
    if (CODE_DRAWING.test(f.name)) return insertArtboard(f);
    const asset = await addProjectFile(f);
    if (asset) addProjectAssetAtPlayhead(asset.id);
  };

  const openPicker = () => inputRef.current?.click();
  const onDrop = (e: React.DragEvent) => {
    // Only OS file drops import here; an asset dragged from within the panel is handled by the timeline.
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    setDragOver(false);
    void handleFiles(e.dataTransfer.files);
  };
  /** The selected library asset replaces the media of the clip selected on the timeline. */
  const replaceSelected = () => {
    const s = store.getState();
    const clipId = s.selectedClipIds[0];
    if (!selected) return;
    if (!clipId) return toast.error(t("toast.pickClip"));
    const asset = s.assets[selected];
    if (asset && s.replaceClipMedia(clipId, selected)) toast.ok(t("toast.replaced", { name: asset.name }));
    else if (asset) toast.error(t("toast.wrongKind", { name: asset.name }));
  };
  const remove = () => {
    if (!selected) return;
    removeAsset(selected);
    setSelected(null);
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-col text-[12px]"
      data-project-panel=""
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <label className="border-line focus-within:border-accent mx-[var(--rdock-inset,14px)] my-2 flex h-7 items-center gap-1.5 rounded-sm border px-2">
        <KitIcon.Search size={12} className="text-muted" />
        <input
          type="search"
          value={query}
          placeholder={t("library.search")}
          aria-label={t("library.search")}
          onChange={(e) => setQuery(e.target.value)}
          className="text-text min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] outline-none"
        />
      </label>
      <input
        ref={inputRef}
        type="file"
        accept="video/*,audio/*,image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) void handleFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <div className="text-muted border-line grid grid-cols-[1fr_76px_64px] gap-2 border-y px-[var(--rdock-inset,14px)] py-1 text-[10.5px]" role="row">
        <span role="columnheader">{t("columns.name")}</span>
        <span role="columnheader" className="text-right">{t("columns.size")}</span>
        <span role="columnheader" className="text-right">{t("columns.duration")}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="grid" aria-label={t("title")}>
        {cards.map((a) => (
          <div
            key={a.id}
            role="row"
            aria-selected={selected === a.id}
            data-asset={a.name}
            className={cn(
              "asset-row text-text-soft hover:bg-panel-3 grid h-7 cursor-default grid-cols-[1fr_76px_64px] items-center gap-2 px-[var(--rdock-inset,14px)]",
              selected === a.id && "bg-accent-soft text-text-strong",
            )}
            draggable
            onDragStart={(e) => setMediaDragData(e, a.id)}
            onPointerDown={() => setSelected(a.id)}
            // Premiere's double-click: the item opens in the source monitor, to mark its in and out.
            onDoubleClick={() => store.getState().openSource(a.id)}
            title={a.path ?? a.name}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="text-muted shrink-0">{a.kind === "audio" ? <IconMusic size={12} /> : a.kind === "image" ? <IconImage size={12} /> : <IconFilm size={12} />}</span>
              <span className="truncate">{a.name}</span>
            </span>
            <span className="text-right font-mono text-[10.5px] tabular-nums">{a.kind === "audio" ? "" : `${a.width}×${a.height}`}</span>
            <span className="text-right font-mono text-[10.5px] tabular-nums">{a.kind === "image" ? "" : formatTimecode(a.duration, fps)}</span>
          </div>
        ))}
        {!all.length && (
          <button type="button" onClick={openPicker} className="text-muted hover:text-text w-full px-[var(--rdock-inset,14px)] py-3 text-left text-[11.5px]">
            {t("library.empty")}
          </button>
        )}
        {all.length > 0 && !cards.length && <InspectorEmpty>{t("library.noMatch")}</InspectorEmpty>}

        {offered.length > 0 && (
          <>
            <div className="px-[var(--rdock-inset,14px)] pt-1.5">
              <InspectorSubhead>{t("library.inFolder")}</InspectorSubhead>
            </div>
            {offered.map((f) => (
              <button
                key={f.path}
                type="button"
                className="file-row text-text-soft hover:bg-panel-3 hover:text-text flex h-7 w-full items-center gap-1.5 px-[var(--rdock-inset,14px)] text-left"
                title={t("library.addFile", { path: f.path })}
                onClick={() => void onPickFile(f)}
              >
                <span className="text-muted shrink-0">
                  <FileGlyph name={f.name} />
                </span>
                <span className="truncate">{f.name}</span>
                <span className="text-muted ml-auto truncate font-mono text-[10px]">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
              </button>
            ))}
          </>
        )}
      </div>
      <div className="border-line text-muted flex h-8 shrink-0 items-center gap-1 border-t pl-[var(--rdock-inset,14px)] pr-1 text-[11px]">
        <span className="flex-1 truncate font-mono tabular-nums" aria-live="polite">
          {importing ?? t("library.items", { count: all.length })}
        </span>
        <button type="button" className="media-import hover:text-text grid h-6 w-6 place-items-center rounded-sm" title={t("toolbar.importTitle")} aria-label={t("toolbar.importLabel")} onClick={openPicker}>
          <IconUpload size={13} />
        </button>
        <button type="button" className="media-replace hover:text-text grid h-6 w-6 place-items-center rounded-sm disabled:opacity-30" title={t("library.replace")} aria-label={t("library.replace")} disabled={!selected} onClick={replaceSelected}>
          <IconReplace size={13} />
        </button>
        <button type="button" className="hover:text-text grid h-6 w-6 place-items-center rounded-sm disabled:opacity-30" title={t("library.remove")} aria-label={t("library.remove")} disabled={!selected} onClick={remove}>
          <KitIcon.Trash size={12} />
        </button>
      </div>

      {dragOver && (
        <div className="bg-panel/90 text-text border-accent pointer-events-none absolute inset-1 grid place-items-center rounded-sm border border-dashed text-[12px]">
          {t("library.dropToImport")}
        </div>
      )}

      {/* Parametric nested import: pick parameter overrides; the video is inserted as a live link (a <composition>).
          There is no Copy: a video in code cannot hold another video's nodes merged in (docs/formats.md). */}
      {nestedImport && (
        <ParamImportDialog
          title={t("library.nestedImportTitle", { name: nestedImport.name })}
          params={nestedImport.params}
          onInsert={(overrides: Record<string, number>) => {
            // A parameter left at its own value is not an override: the nested video keeps its own.
            const given = Object.fromEntries(Object.entries(overrides).filter(([k, v]) => nestedImport.params.find((p) => p.name === k)?.value !== v));
            importInstanceComposition(nestedImport.ref, { overrides: given, sub: nestedImport.sub });
            setNestedImport(null);
            toast.ok(t("toast.addedComposition", { name: nestedImport.name }));
          }}
          onCancel={() => setNestedImport(null)}
        />
      )}
    </div>
  );
}

/** The project-relative path an asset's stored path (relative to the document's folder) names, for matching listings. */
function unrel(dir: string, path: string): string {
  const out = dir.split("/").filter(Boolean);
  for (const seg of path.split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
}

function FileGlyph({ name }: { name: string }): React.ReactElement {
  const ext = extensionOf(name);
  const mime = MEDIA_EXTENSIONS[ext] ?? "";
  if (mime.startsWith("audio/")) return <IconMusic size={13} />;
  if (mime.startsWith("image/")) return <IconImage size={13} />;
  return <IconFilm size={13} />;
}
