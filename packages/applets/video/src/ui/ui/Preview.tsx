"use client";
import React, { useEffect, useRef } from "react";
import { useEditor, useEditorStore, useProjectDuration } from "../state/store";
import { PlaybackEngine } from "../engine/playbackEngine";
import { MotionPathOverlay } from "./MotionPathOverlay";
import { TransformGizmo } from "./TransformGizmo";
import { MaskOverlay } from "./MaskOverlay";
import { ArtboardCropOverlay } from "./ArtboardCrop";
import { ArtboardPicker } from "./Artboards";
import { clipAt } from "../../project";
import { clipCorners, fitForClip } from "../core/clipGeometry";
import { clamp } from "../../utils";
import { bare, frameAt, measureMonitor, offsetOf } from "../core/viewport";
import { timecodeFormat, useTrackpadGestures } from "@commandagi/appkit-ui";
import { useEditorAnnotationsState, usePublishEditorAnnotations } from "@commandagi/appkit-ui/editorAnnotations";
import { useDocumentHost } from "../core/documentHost";
import { cn } from "@commandagi/ui";
import { SelectField } from "@commandagi/appkit-ui/studio/creative";
import { IconGoIn, IconGoOut, IconLoop, IconMarkIn, IconMarkOut, IconPause, IconPlay, IconStepB, IconStepF } from "./icons";
import { useTranslations } from "../../messages";

const EMPTY_MARKERS: import("../../types").Marker[] = [];
import { MEDIA_DRAG_TYPE, readMediaDragData } from "./libraryDrop";
import { toast } from "./toast";
import { setMeterSource } from "../core/meterSource";
import { FrameComment } from "./FrameComment";

export function Preview(): React.ReactElement {
  // This pane's store, not whichever pane was used last: the engine outlives any one click.
  const store = useEditorStore();
  const host = useDocumentHost();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tComment = useTranslations("editors.video.frameComment");
  const [commenting, setCommenting] = React.useState(false);
  const engineRef = useRef<PlaybackEngine | null>(null);
  // The monitor's magnification: 0 fits the frame in the monitor; otherwise one frame pixel is `zoom` CSS pixels.
  const [zoom, setZoom] = React.useState(0);
  const [pan, setPan] = React.useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const viewRef = useRef({ zoom: 0, pan: { x: 0, y: 0 } });
  viewRef.current = { zoom, pan };
  const viewListenersRef = useRef(new Set<() => void>());
  const notifyView = React.useCallback(() => {
    for (const cb of viewListenersRef.current) cb();
  }, []);
  useEffect(() => {
    notifyView();
  }, [zoom, pan, notifyView]);

  const setZoomWithReset = React.useCallback((next: number) => {
    setZoom(next);
    setPan({ x: 0, y: 0 });
  }, []);

  // Publish VSE annotation handle to the workbench's universal Annotate toggle + rail.
  usePublishEditorAnnotations({
    id: `vse:${host.self || "video"}`,
    style: "vse",
    setAnnotating(active) {
      if (active) store.getState().setPlaying(false);
    },
    jumpTo(item) {
      if (item.anchor?.kind === "frame") {
        const s = store.getState();
        s.setPlaying(false);
        s.setCurrentTime(Math.max(0, item.anchor.time));
        const cid = item.anchor.clipId;
        if (cid && s.project.tracks.some((tr) => tr.clips.some((c) => c.id === cid))) {
          s.selectClip(cid);
        }
      }
    },
    getTargetElement() {
      return canvasRef.current;
    },
    getMediaContext() {
      const s = store.getState();
      const { width, height, fps } = s.project.settings;
      return {
        width,
        height,
        fps,
        currentTime: s.currentTime,
        captureStill: async () => {
          const cv = canvasRef.current;
          if (!cv || !host.writeMedia) return null;
          const blob: Blob | null = await new Promise((resolve) => cv.toBlob(resolve, "image/png"));
          if (!blob) return null;
          return host.writeMedia(new File([blob], `frame-${Date.now()}.png`, { type: "image/png" }));
        },
      };
    },
    subscribeView(cb) {
      viewListenersRef.current.add(cb);
      const unsubStore = store.subscribe((st, prev) => {
        if (st.currentTime !== prev.currentTime) cb();
      });
      return () => {
        viewListenersRef.current.delete(cb);
        unsubStore();
      };
    },
  });

  useEffect(() => {
    if (!canvasRef.current) return;
    const provider = {
      getState: () => {
        const s = store.getState();
        // Thread the graph + shared nested-composition resolver (+ its version token) so instance-sourced
        // clips render their sub-composition live; the raf loop repaints when resolverVersion bumps.
        return {
          project: s.project,
          assets: s.assets,
          currentTime: s.currentTime,
          playing: s.playing,
          playRate: s.playRate,
          loop: s.loop,
          rangeIn: s.rangeIn,
          rangeOut: s.rangeOut,
          graph: s.graph,
          instanceResolver: s.instanceResolver,
          resolverVersion: s.resolverVersion,
          // How a `renderable` clip's live drawing reference becomes the source's scene. Injected by
          // the shell (it owns Drive); until it is, every such frame reports `renderable-unresolved`.
          renderableResolver: s.renderableResolver,
        };
      },
      setCurrentTime: store.getState().setCurrentTime,
      setPlaying: store.getState().setPlaying,
    };
    try {
      const engine = new PlaybackEngine(canvasRef.current, provider);
      engineRef.current = engine;
      engine.start();
      setMeterSource(store, () => engine.levels());
    } catch (err) {
      toast.error((err as Error).message);
    }
    return () => {
      setMeterSource(store, null);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const settings = useEditor((s) => s.project.settings);
  const editTool = useEditor((s) => s.editTool);

  const clampPan = React.useCallback((nextPan: { x: number; y: number }, targetZoom: number) => {
    const wrap = wrapRef.current;
    const cv = canvasRef.current;
    if (!wrap || !cv) return nextPan;
    const wr = wrap.getBoundingClientRect();
    const cw = targetZoom > 0 ? settings.width * targetZoom : cv.getBoundingClientRect().width;
    const ch = targetZoom > 0 ? settings.height * targetZoom : cv.getBoundingClientRect().height;
    const maxX = Math.max(48, (wr.width + cw) / 2 - 48);
    const maxY = Math.max(48, (wr.height + ch) / 2 - 48);
    return {
      x: clamp(nextPan.x, -maxX, maxX),
      y: clamp(nextPan.y, -maxY, maxY),
    };
  }, [settings.width, settings.height]);

  // Native non-passive trackpad pinch-zoom (cursor-anchored) and two-finger pan on the video monitor.
  useTrackpadGestures(wrapRef, {
    onZoom(factor, cursor) {
      const wrap = wrapRef.current;
      const cv = canvasRef.current;
      if (!wrap || !cv || !(settings.width > 0)) return;
      const wr = wrap.getBoundingClientRect();
      const cr = cv.getBoundingClientRect();
      const { zoom: curZoom, pan: curPan } = viewRef.current;
      const curScale = curZoom > 0 ? curZoom : cr.width / settings.width;
      if (!(curScale > 0)) return;
      const nextZoom = clamp(curScale * factor, 0.1, 8);
      const ratio = nextZoom / curScale;
      const cx = cursor.clientX - (wr.left + wr.width / 2);
      const cy = cursor.clientY - (wr.top + wr.height / 2);
      const nextPan = clampPan(
        {
          x: cx - (cx - curPan.x) * ratio,
          y: cy - (cy - curPan.y) * ratio,
        },
        nextZoom,
      );
      setZoom(nextZoom);
      setPan(nextPan);
    },
    onPan(dx, dy) {
      const { zoom: curZoom, pan: curPan } = viewRef.current;
      setPan(clampPan({ x: curPan.x + dx, y: curPan.y + dy }, curZoom));
    },
  });

  // Tap-to-select on the program monitor. The gizmo's body/handles consume pointerdowns inside the
  // SELECTED clip's box (its SVG is otherwise pointer-events:none), so a pointerdown that reaches this
  // wrap fell OUTSIDE that box: hit-test the visible clips at the playhead (track 0 = front, matching the
  // compositor) and select the topmost one under the tap — or deselect when the tap lands on empty space.
  const onWrapPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const s = store.getState();
    if (s.viewerMode !== "program" || s.playing) return;
    const fw = s.project.settings.width,
      fh = s.project.settings.height;
    const monitor = measureMonitor(e.currentTarget as HTMLElement, s.project.settings);
    if (!monitor) return;
    const hit = bare(frameAt(monitor, e));
    for (const track of s.project.tracks) {
      if (track.hidden) continue;
      const clip = clipAt(track, s.currentTime);
      if (!clip || clip.kind === "audio" || clip.kind === "midi") continue;
      const asset = clip.assetId ? s.assets[clip.assetId] : undefined;
      const src =
        (clip.kind === "image" || clip.kind === "video") && asset
          ? { w: asset.width, h: asset.height }
          : { w: fw, h: fh };
      const { corners } = clipCorners(clip.transform, src.w, src.h, fw, fh, fitForClip(clip));
      if (pointInPolygon(hit.x, hit.y, corners)) {
        s.selectClip(clip.id);
        return;
      }
    }
    s.selectClip(null);
  };

  // The type tool comes before the gizmo and the overlays: a click anywhere on the monitor places a title there.
  const onTypePointerDown = (e: React.PointerEvent) => {
    const s = store.getState();
    if (e.button !== 0 || s.editTool !== "type" || s.viewerMode !== "program" || s.playing) return;
    e.stopPropagation();
    e.preventDefault();
    // A title at the playhead, where the click landed, on the front video track.
    const monitor = measureMonitor(e.currentTarget as HTMLElement, s.project.settings);
    const track = s.project.tracks.find((tr) => tr.kind === "video" && !tr.hidden && !tr.locked) ?? s.project.tracks.find((tr) => tr.kind === "video");
    if (!monitor || !track) return;
    const pos = offsetOf(frameAt(monitor, e), s.project.settings);
    const id = s.addTextClip(track.id, s.currentTime);
    if (id)
      s.editClip(id, (c) => {
        c.transform.x = Math.round(pos.x);
        c.transform.y = Math.round(pos.y);
      });
    s.setEditTool("select");
    s.showControls();
  };

  // Drop a title / sticker / media asset straight onto the program monitor: it lands on the front video
  // track at the playhead, positioned where it was dropped. (The canvas had no drop handling before, so
  // dragging text/stickers onto it did nothing — only the timeline lanes accepted drops.)
  const DROP_TYPES = [
    "application/x-vedit-title",
    "application/x-vedit-sticker",
    MEDIA_DRAG_TYPE,
  ];
  const onWrapDragOver = (e: React.DragEvent) => {
    if (DROP_TYPES.some((t) => e.dataTransfer.types.includes(t))) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };
  const onWrapDrop = (e: React.DragEvent) => {
    const dt = e.dataTransfer;
    // A project media item dragged from the Project panel.
    const lib = readMediaDragData(dt);
    const title = dt.getData("application/x-vedit-title");
    const sticker = dt.getData("application/x-vedit-sticker");
    if (!lib && !title && !sticker) return;
    e.preventDefault();
    const s = store.getState();
    const track =
      s.project.tracks.find((t) => t.kind === "video" && !t.hidden) ??
      s.project.tracks.find((t) => t.kind === "video");
    if (!track) return;
    // Drop point → project-space offset from centre (transform x/y are 0 at centre), so it lands under
    // the cursor rather than always centred.
    const monitor = measureMonitor(e.currentTarget as HTMLElement, s.project.settings);
    const pos = monitor ? offsetOf(frameAt(monitor, e), s.project.settings) : null;
    if (lib) {
      const id = s.addClipFromAsset(lib, track.id, s.currentTime);
      if (id && pos)
        s.editClip(id, (c) => {
          c.transform.x = pos.x;
          c.transform.y = pos.y;
        });
      return;
    }
    let id: string | null = null;
    if (title) {
      id = s.addTextClip(track.id, s.currentTime);
      if (id) {
        try {
          const patch = JSON.parse(title);
          s.editClip(id, (c) => {
            if (c.text) Object.assign(c.text, patch);
          });
        } catch {
          /* ignore */
        }
      }
    } else if (sticker) {
      try {
        id = s.addShapeClip(track.id, s.currentTime, JSON.parse(sticker));
      } catch {
        /* ignore */
      }
    }
    if (id && pos) {
      const p = pos;
      s.editClip(id, (c) => {
        c.transform.x = p.x;
        c.transform.y = p.y;
      });
    }
  };

  return (
    <>
      <div
        ref={wrapRef}
        className={cn("preview-wrap", editTool === "type" && "typing", zoom > 0 && "zoomed")}
        onPointerDownCapture={onTypePointerDown}
        onPointerDown={onWrapPointerDown}
        onDragOver={onWrapDragOver}
        onDrop={onWrapDrop}
      >
        <canvas
          ref={canvasRef}
          className="preview-canvas"
          width={settings.width}
          height={settings.height}
          style={{
            ...(zoom > 0
              ? { width: settings.width * zoom, height: settings.height * zoom, maxWidth: "none", maxHeight: "none", flex: "none" }
              : {}),
            ...(pan.x !== 0 || pan.y !== 0 ? { transform: `translate(${pan.x}px, ${pan.y}px)` } : {}),
          }}
        />
        <TransformGizmo />
        <MaskOverlay />
        <ArtboardCropOverlay />
        <MotionPathOverlay />
        <button
          type="button"
          className="ghost icon frame-comment-open"
          style={{ position: "absolute", top: 8, right: 8 }}
          aria-label={tComment("open")}
          title={tComment("open")}
          aria-pressed={commenting}
          onClick={() => setCommenting((c) => !c)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path d="M2 3h12v8H7l-3 3v-3H2z" strokeLinejoin="round" />
          </svg>
        </button>
        {commenting && <FrameComment canvas={canvasRef.current} onClose={() => setCommenting(false)} />}
      </div>
      <MonitorBar zoom={zoom} onZoom={setZoomWithReset} onPlayToggle={() => engineRef.current?.unlockAudio()} />
    </>
  );
}

/** Ray-cast point-in-polygon over a convex/any quad of {x,y} project-space corners. */
function pointInPolygon(x: number, y: number, pts: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!,
      b = pts[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The program monitor's foot (Premiere's): the playhead's timecode at the left, the fit menu, the transport in the
 * middle (mark in, mark out, go to in, step back, play, step forward, go to out, loop), the sequence's duration at the
 * right, and above them a thin scrub bar with the in/out range and the markers. The keys are the editor's (Space,
 * J K L, I O, ← →); the buttons say them in their tooltips.
 */
function MonitorBar({ zoom, onZoom, onPlayToggle }: { zoom: number; onZoom: (z: number) => void; onPlayToggle?: () => void }): React.ReactElement {
  const t = useTranslations("editors.video.monitor");
  const store = useEditorStore();
  const playing = useEditor((s) => s.playing);
  const currentTime = useEditor((s) => s.currentTime);
  const loop = useEditor((s) => s.loop);
  const playRate = useEditor((s) => s.playRate);
  const rangeIn = useEditor((s) => s.rangeIn);
  const rangeOut = useEditor((s) => s.rangeOut);
  const markers = useEditor((s) => s.project.markers) ?? EMPTY_MARKERS;
  const { items: annotations, selectAnnotation } = useEditorAnnotationsState();
  const frameAnnotations = React.useMemo(
    () => annotations.filter((a) => a.anchor?.kind === "frame" && !a.resolved),
    [annotations],
  );
  const fps = useEditor((s) => s.project.settings.fps);
  const duration = useProjectDuration();
  const st = store.getState();
  const format = React.useMemo(() => timecodeFormat({ fps }), [fps]);
  const seek = (time: number) => {
    st.setPlaying(false);
    st.setCurrentTime(clamp(time, 0, duration));
  };
  const scrub = useRef(false);
  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / (r.width || 1)) * duration);
  };
  const pct = (time: number) => `${(clamp(time / (duration || 1), 0, 1) * 100).toFixed(3)}%`;
  const button = (label: string, key: string, icon: React.ReactNode, run: () => void, pressed?: boolean) => (
    <button
      type="button"
      className={cn("grid h-7 w-7 place-items-center rounded-sm", pressed ? "text-accent" : "text-text-soft hover:text-text")}
      aria-label={label}
      title={key ? `${label} (${key})` : label}
      aria-pressed={pressed}
      onClick={run}
    >
      {icon}
    </button>
  );
  return (
    <div className="monitor-bar" data-monitor-bar="">
      <div
        className="monitor-scrub"
        role="slider"
        aria-label={t("scrub")}
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={currentTime}
        tabIndex={-1}
        onPointerDown={(e) => {
          scrub.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          at(e);
        }}
        onPointerMove={(e) => scrub.current && at(e)}
        onPointerUp={() => (scrub.current = false)}
      >
        {rangeIn != null && rangeOut != null && rangeOut > rangeIn && <span className="monitor-range" style={{ left: pct(rangeIn), width: `calc(${pct(rangeOut)} - ${pct(rangeIn)})` }} />}
        {markers.map((m) => (
          <span key={m.id} className="monitor-marker" style={{ left: pct(m.time), background: m.color }} title={m.name} />
        ))}
        {frameAnnotations.map((a) => (
          <span
            key={`ann:${a.id}`}
            className="monitor-marker monitor-annotation-marker"
            style={{ left: pct(a.anchor!.kind === "frame" ? a.anchor!.time : 0), background: "#ff3b30", cursor: "pointer" }}
            title={`#${a.index}: ${a.text}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (a.anchor?.kind === "frame") seek(a.anchor.time);
              selectAnnotation(a.id);
            }}
          />
        ))}
        <span className="monitor-head" style={{ left: pct(currentTime) }} />
      </div>
      <div className="monitor-row">
        <span className="monitor-tc" aria-label={t("playhead")} data-timecode="">
          {format.format(clamp(currentTime, 0, duration))}
          {playing && playRate !== 1 && <span className="monitor-rate">{playRate < 0 ? "◀" : "▶"} {Math.abs(playRate)}×</span>}
        </span>
        <SelectField
          label={t("zoom")}
          value={String(zoom)}
          options={(() => {
            const presets = [0, 0.25, 0.5, 0.75, 1, 1.5, 2];
            const opts = presets.map((z) => ({ value: String(z), label: z ? `${Math.round(z * 100)}%` : t("fit") }));
            if (zoom > 0 && !presets.includes(zoom)) {
              opts.push({ value: String(zoom), label: `${Math.round(zoom * 100)}%` });
            }
            return opts;
          })()}
          onChange={(v) => onZoom(Number(v))}
          className="w-[68px]"
        />
        <ArtboardPicker />
        <span className="flex flex-1 items-center justify-center gap-0.5">
          {button(t("markIn"), "I", <IconMarkIn size={14} />, () => st.setRangeIn())}
          {button(t("markOut"), "O", <IconMarkOut size={14} />, () => st.setRangeOut())}
          {button(t("goIn"), "", <IconGoIn size={13} />, () => seek(rangeIn ?? 0))}
          {button(t("stepBack"), "←", <IconStepB size={13} />, () => seek(currentTime - 1 / fps))}
          {button(playing ? t("pause") : t("play"), "Space", playing ? <IconPause size={15} /> : <IconPlay size={15} />, () => { onPlayToggle?.(); st.togglePlay(); })}
          {button(t("stepForward"), "→", <IconStepF size={13} />, () => seek(currentTime + 1 / fps))}
          {button(t("goOut"), "", <IconGoOut size={13} />, () => seek(rangeOut ?? duration))}
          {button(t("loop"), "", <IconLoop size={14} />, () => st.setLoop(!loop), loop)}
        </span>
        <span className="monitor-tc monitor-duration" aria-label={t("duration")}>
          {format.format(duration)}
        </span>
      </div>
    </div>
  );
}
