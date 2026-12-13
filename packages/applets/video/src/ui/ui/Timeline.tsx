// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
// @raw-canvas-ok: the TIMELINE — clip rectangles, playhead, ruler ticks, waveform strips. Editor
//   chrome over a temporal model, not authored 2D media: nothing exports it, nothing needs
//   headless parity with it, and it redraws on every scrub. docs/architecture/platform/GRAPHICS_2D.md's scope rule.
"use client";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { effectiveTarget, linkablePair, useEditor, useEditorStore, useProjectDuration } from "../state/store";
import { Clip, Track } from "../../types";
import { clipFitsTrack, clipHasSound, partnersOf, withLinked } from "../../project";
import { rollNeighbour } from "../state/editing";
import { keyframeTimes } from "../../keyframes";
import { createEffect, effectCategories } from "../engine/effects";
import { createAudioEffect } from "../engine/audioEffects";
import { clamp } from "../../utils";
import {
  chooseTickStep,
  clampTime,
  rangeOf,
  timecodeFormat,
  resolveSelectionPalette,
  track as trackAnalytics,
  useTrackpadGestures,
} from "@commandagi/appkit-ui";
import { useEditorAnnotationsState } from "@commandagi/appkit-ui/editorAnnotations";
import { createVideoSelectionPalette, type VideoClipSelection } from "../selectionPalette";
import { readMediaDragData } from "./libraryDrop";
import { Waveform } from "./Waveform";
import { RULER_H, kindTint } from "../core/timelineLayout";
import { blockOfClip, closePages, drawBody, fillBlock } from "../core/timelineBlocks";
import { precompClipMap } from "@commandagi/app-video/graph";
import { useTranslations } from "../../messages";
import {
  IconCopy,
  IconEye,
  IconEyeOff,
  IconLink,
  IconMore,
  IconRipple,
  IconUnlink,
  IconLock,
  IconMagnet,
  IconMarker,
  IconPlus,
  IconScissors,
  IconTrash,
  IconUnlock,
} from "./icons";

/** Which clips are nested compositions, once per graph (every clip of a timeline asks). */
const PRECOMPS = new WeakMap<object, ReturnType<typeof precompClipMap>>();
const precompsOf = (graph) => {
  if (!graph) return {};
  let map = PRECOMPS.get(graph);
  if (!map) PRECOMPS.set(graph, (map = precompClipMap(graph)));
  return map;
};
/** A picture body wider than this (CSS px, a long clip zoomed in) is drawn at this width and stretched. */
const PICTURE_MAX_W = 4096;

/** Stable empty fallback so the markers selector returns the same reference when unset. */
const EMPTY_MARKERS: import("../../types").Marker[] = [];

interface DragState {
  type: "move" | "trim-l" | "trim-r" | "slip";
  /** A trim that closes the gap it leaves (the ripple tool, or Alt held). */
  ripple?: boolean;
  /** A trim that moves the cut and the clip beside it with it (the roll tool). */
  roll?: boolean;
  /** The other clips of the dragged clip's link: they follow its ghost. */
  linked?: string[];
  /** The clips across the cuts a roll moves: their ghosts give what the dragged edge takes. */
  across?: string[];
  /** How far a slip has moved what the clip shows, in timeline seconds (drag right = earlier footage). */
  slip?: number;
  clipId: string;
  startClientX: number;
  startClientY: number;
  origStart: number;
  origDuration: number;
  origTrackId: string;
  ghostStart: number;
  ghostDuration: number;
  ghostTrackId: string;
}

export function Timeline(): React.ReactElement {
  const project = useEditor((s) => s.project);
  const pps = useEditor((s) => s.pixelsPerSecond);
  const snapping = useEditor((s) => s.snapping);
  const duration = useProjectDuration();
  const editorStore = useEditorStore();
  const store = editorStore.getState;

  const scrollRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const headersRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  const contentWidth = Math.max(duration + 8, 30) * pps;

  // The lane's width feeds zoom-to-fit; while playing, the view follows the playhead (a page at a time).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const set = () => editorStore.getState().setViewWidth(el.clientWidth);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(
    () =>
      editorStore.subscribe((st, prev) => {
        const el = scrollRef.current;
        if (!el) return;
        if (st.fitCount !== prev.fitCount) el.scrollLeft = 0;
        if (!st.playing || st.currentTime === prev.currentTime) return;
        const x = st.currentTime * st.pixelsPerSecond;
        if (x > el.scrollLeft + el.clientWidth - 24 || x < el.scrollLeft) {
          el.scrollLeft = Math.max(0, x - 48);
        }
      }),
    [editorStore],
  );

  // Pinch-zoom the timeline horizontally around the cursor while preserving native two-finger scroll.
  useTrackpadGestures(scrollRef, {
    onZoom(factor, cursor) {
      const el = scrollRef.current;
      if (!el) return;
      const st = editorStore.getState();
      const prevPps = st.pixelsPerSecond;
      const nextPps = clamp(prevPps * factor, 4, 600);
      if (nextPps === prevPps) return;
      const rect = el.getBoundingClientRect();
      const offsetX = cursor.clientX - rect.left;
      const timeAtCursor = (el.scrollLeft + offsetX) / prevPps;
      st.setZoom(nextPps);
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollLeft = Math.max(0, timeAtCursor * nextPps - offsetX);
        }
      });
    },
  });

  // Collect snap points (clip edges, markers, playhead, zero).
  const snapPoints = useCallback((): number[] => {
    const pts = new Set<number>([0]);
    for (const t of project.tracks) {
      for (const c of t.clips) {
        pts.add(c.start);
        pts.add(c.start + c.duration);
      }
    }
    for (const m of project.markers ?? []) pts.add(m.time);
    pts.add(store().currentTime);
    return [...pts];
  }, [project, store]);

  const applySnap = useCallback(
    (time: number): number => {
      if (!snapping) return time;
      const threshold = 8 / pps; // 8px
      let best = time;
      let bestDist = threshold;
      for (const p of snapPoints()) {
        const d = Math.abs(p - time);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
      return best;
    },
    [snapping, pps, snapPoints],
  );

  // Sync header vertical scroll with the lane.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setScrollLeft(el.scrollLeft);
    if (headersRef.current) headersRef.current.style.transform = `translateY(${-el.scrollTop}px)`;
  };

  // --- Pointer drag handling ---
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startClientX;
      const dt = dx / pps;
      if (d.type === "move") {
        let newStart = Math.max(0, d.origStart + dt);
        newStart = applySnap(newStart);
        // Also try snapping the clip's end.
        const snappedEnd = applySnap(newStart + d.origDuration) - d.origDuration;
        if (Math.abs(snappedEnd - (d.origStart + dt)) < Math.abs(newStart - (d.origStart + dt))) {
          newStart = Math.max(0, snappedEnd);
        }
        // Determine target track under cursor.
        let targetTrackId = d.ghostTrackId;
        const elAt = document.elementFromPoint(e.clientX, e.clientY);
        const row = elAt?.closest("[data-track-id]") as HTMLElement | null;
        if (row) {
          const tId = row.dataset.trackId!;
          const targetTrack = project.tracks.find((t) => t.id === tId);
          const clip = findClipById(project, d.clipId);
          if (targetTrack && clip && clipFitsTrack(targetTrack.kind, clip.kind)) {
            targetTrackId = tId;
          }
        }
        setDrag({ ...d, ghostStart: newStart, ghostTrackId: targetTrackId });
      } else if (d.type === "slip") {
        setDrag({ ...d, slip: dt });
      } else if (d.type === "trim-l") {
        let newStart = clamp(d.origStart + dt, 0, d.origStart + d.origDuration - 0.05);
        newStart = applySnap(newStart);
        const newDur = d.origStart + d.origDuration - newStart;
        setDrag({ ...d, ghostStart: newStart, ghostDuration: newDur });
      } else if (d.type === "trim-r") {
        let newEnd = applySnap(d.origStart + d.origDuration + dt);
        newEnd = Math.max(d.origStart + 0.05, newEnd);
        setDrag({ ...d, ghostDuration: newEnd - d.origStart });
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d) {
        const s = useEditor.getState();
        if (d.type === "move" && (e.ctrlKey || e.metaKey)) {
          // Ctrl+drag rearranges: the clip goes in at the nearest cut and the gap it left closes.
          if (d.ghostTrackId !== d.origTrackId || Math.abs(d.ghostStart - d.origStart) > 1e-4) s.rearrangeClip(d.clipId, d.ghostTrackId, d.ghostStart);
        } else if (d.type === "move") {
          if (d.ghostTrackId !== d.origTrackId || Math.abs(d.ghostStart - d.origStart) > 1e-4) {
            s.moveClip(d.clipId, d.ghostTrackId, d.ghostStart);
          }
        } else if (d.type === "slip") {
          const found = findClipById(s.project, d.clipId);
          if (found && d.slip) s.slipClip(d.clipId, -d.slip * found.speed);
        } else if (d.type === "trim-l") {
          if (d.roll) s.rollEdit(d.clipId, "start", d.ghostStart - d.origStart);
          else if (d.ripple) s.rippleTrimClip(d.clipId, "start", d.ghostStart - d.origStart);
          else s.trimClip(d.clipId, "start", d.ghostStart - d.origStart);
        } else if (d.type === "trim-r") {
          if (d.roll) s.rollEdit(d.clipId, "end", d.ghostDuration - d.origDuration);
          else if (d.ripple) s.rippleTrimClip(d.clipId, "end", d.ghostDuration - d.origDuration);
          else s.trimClip(d.clipId, "end", d.ghostDuration - d.origDuration);
        }
      }
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, pps, applySnap, project]);

  const startMove = (e: React.PointerEvent, clip: Clip) => {
    e.stopPropagation();
    const s = useEditor.getState();
    s.selectClip(clip.id, e.shiftKey);
    if (e.shiftKey) return; // don't drag during additive select
    const slipping =
      (s.editTool === "slip" || e.altKey) && (clip.kind === "video" || clip.kind === "audio");
    setDrag({
      type: slipping ? "slip" : "move",
      linked: slipping ? [] : partnersOf(s.project, clip.id).map((p) => p.clip.id),
      clipId: clip.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origStart: clip.start,
      origDuration: clip.duration,
      origTrackId: clip.trackId,
      ghostStart: clip.start,
      ghostDuration: clip.duration,
      ghostTrackId: clip.trackId,
    });
  };

  const startTrim = (e: React.PointerEvent, clip: Clip, edge: "l" | "r") => {
    e.stopPropagation();
    const st = useEditor.getState();
    st.selectClip(clip.id);
    const roll = st.editTool === "roll";
    const members = [{ clip, track: st.project.tracks.find((t) => t.id === clip.trackId)! }, ...partnersOf(st.project, clip.id)];
    setDrag({
      ripple: !roll && (st.editTool === "ripple" || e.altKey),
      roll,
      linked: members.slice(1).map((m) => m.clip.id),
      across: roll ? members.flatMap((m) => (m.track ? [rollNeighbour(m.track.clips, m.clip, edge === "l" ? "start" : "end")?.id ?? ""] : [])).filter(Boolean) : [],
      type: edge === "l" ? "trim-l" : "trim-r",
      clipId: clip.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origStart: clip.start,
      origDuration: clip.duration,
      origTrackId: clip.trackId,
      ghostStart: clip.start,
      ghostDuration: clip.duration,
      ghostTrackId: clip.trackId,
    });
  };

  // Drop something from a library/media bin onto a track.
  const onDropToTrack = (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    const dt = e.dataTransfer;
    const rect = laneRef.current!.getBoundingClientRect();
    const time = applySnap(Math.max(0, (e.clientX - rect.left) / pps));
    const s = useEditor.getState();
    // A project media item dragged from the Project panel.
    const lib = readMediaDragData(dt);
    if (lib) {
      s.addClipFromAsset(lib, track.id, time);
      return;
    }
    const title = dt.getData("application/x-vedit-title");
    if (title && track.kind === "video") {
      const id = s.addTextClip(track.id, time);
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
      return;
    }
    const sticker = dt.getData("application/x-vedit-sticker");
    if (sticker && track.kind === "video") {
      try {
        s.addShapeClip(track.id, time, JSON.parse(sticker));
      } catch {
        /* ignore */
      }
    }
  };

  const laneClientXToTime = (clientX: number): number => {
    const rect = laneRef.current!.getBoundingClientRect();
    // Through the SHARED clamp. This used to clamp only at zero, so dragging off the right edge of the
    // ruler parked the playhead past the end of the project — the exact asymmetry the shared axis
    // exists to make impossible (`timeAxis`: it clamps at both ends, it never wraps).
    return clampTime((clientX - rect.left) / pps, rangeOf(duration));
  };

  const editTool = useEditor((s) => s.editTool);
  const { active: annotating, requestCreate } = useEditorAnnotationsState();
  // Timeline annotation click / horizontal time-range drag while Annotate mode is active (or Alt+Shift click).
  const [annDrag, setAnnDrag] = useState<{
    startTime: number;
    curTime: number;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    trackId?: string;
    trackName?: string;
    clipId?: string;
    clipName?: string;
  } | null>(null);
  const annDragRef = useRef<typeof annDrag>(null);
  annDragRef.current = annDrag;

  // The hand and the razor act before a clip's own press: the hand pans the lane, the razor cuts the clip it lands on.
  // When Annotate mode is active, clicking or dragging anywhere on the timeline drops a time- or range-anchored note.
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onToolPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement;
    // Let clicks on existing annotation flags select & jump rather than creating a new annotation on top of them.
    if (targetEl.closest("[data-ann-marker]")) return;
    if (annotating || (e.altKey && e.shiftKey)) {
      e.stopPropagation();
      e.preventDefault();
      const s = useEditor.getState();
      s.setPlaying(false);
      const t0 = laneClientXToTime(e.clientX);
      s.setCurrentTime(t0);
      const clipEl = targetEl.closest<HTMLElement>("[data-clip-id]");
      const trackEl = targetEl.closest<HTMLElement>("[data-track-id]");
      const clipId = clipEl?.dataset.clipId;
      const trackId = trackEl?.dataset.trackId;
      const track = trackId ? s.project.tracks.find((tr) => tr.id === trackId) : undefined;
      const clip = clipId ? findClipById(s.project, clipId) : undefined;
      const draftDrag = {
        startTime: t0,
        curTime: t0,
        startX: e.clientX,
        startY: e.clientY,
        endX: e.clientX,
        endY: e.clientY,
        ...(track ? { trackId: track.id, trackName: track.name } : {}),
        ...(clip ? { clipId: clip.id, clipName: clip.name } : {}),
      };
      annDragRef.current = draftDrag;
      setAnnDrag(draftDrag);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const tool = useEditor.getState().editTool;
    const el = scrollRef.current;
    if (tool === "hand" && el) {
      e.stopPropagation();
      e.preventDefault();
      pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (tool === "razor") {
      const clipEl = targetEl.closest<HTMLElement>("[data-clip-id]");
      if (!clipEl || targetEl.closest(".ruler")) return;
      e.stopPropagation();
      const s = useEditor.getState();
      const id = clipEl.dataset.clipId!;
      const found = findClipById(s.project, id);
      const track = s.project.tracks.find((tr) => tr.clips.some((c) => c.id === id));
      if (!found || track?.locked) return;
      const time = applySnap(laneClientXToTime(e.clientX));
      s.selectClip(id);
      s.splitAt(time);
    }
  };

  const onScrollPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ad = annDragRef.current;
    if (ad) {
      const curTime = laneClientXToTime(e.clientX);
      const next = { ...ad, curTime, endX: e.clientX, endY: e.clientY };
      annDragRef.current = next;
      setAnnDrag(next);
      useEditor.getState().setCurrentTime(curTime);
      return;
    }
    const p = pan.current, el = scrollRef.current;
    if (!p || !el) return;
    el.scrollLeft = p.left - (e.clientX - p.x);
    el.scrollTop = p.top - (e.clientY - p.y);
  };

  const onScrollPointerUp = () => {
    pan.current = null;
    const ad = annDragRef.current;
    if (!ad) return;
    annDragRef.current = null;
    setAnnDrag(null);
    const s = useEditor.getState();
    const fps = s.project.settings.fps || 24;
    const isRange = Math.abs(ad.endX - ad.startX) >= 6 && Math.abs(ad.curTime - ad.startTime) >= 0.04;
    const t0 = Math.min(ad.startTime, ad.curTime);
    const t1 = Math.max(ad.startTime, ad.curTime);
    s.setCurrentTime(t0);
    const fmt = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${(sec % 60).toFixed(2).padStart(5, "0")}`;
    const targetParts = [ad.trackName, ad.clipName].filter(Boolean);
    const label = `${isRange ? `${fmt(t0)}–${fmt(t1)}` : fmt(t0)}${targetParts.length ? ` · ${targetParts.join(" · ")}` : ""}`;
    requestCreate({
      anchor: {
        kind: "frame",
        time: t0,
        ...(isRange ? { endTime: t1 } : {}),
        frameIndex: Math.round(t0 * fps),
        fps,
        ...(ad.trackId ? { trackId: ad.trackId } : {}),
        ...(ad.trackName ? { trackName: ad.trackName } : {}),
        ...(ad.clipId ? { clipId: ad.clipId } : {}),
        ...(ad.clipName ? { clipName: ad.clipName } : {}),
      },
      element: targetParts.join(" · ") || "Timeline",
      label,
      clientPoint: { x: ad.endX, y: ad.endY },
    });
  };

  return (
    <div className={`timeline tool-${editTool}${annotating ? " is-annotating" : ""}`}>
      <TimelineHeader actions={<ClipActions />} />
      <div className="timeline-body">
        <div className="track-headers">
          <div className="ruler-corner" />
          <div ref={headersRef}>
            {project.tracks.map((track) => (
              <TrackHeader key={track.id} track={track} />
            ))}
          </div>
          <AddTrack />
        </div>
        <div
          className="scroll-area"
          ref={scrollRef}
          onScroll={onScroll}
          onPointerDownCapture={onToolPointerDown}
          onPointerMove={onScrollPointerMove}
          onPointerUp={onScrollPointerUp}
          onPointerCancel={onScrollPointerUp}
        >
          <div className="timeline-content" style={{ width: contentWidth, position: "relative" }}>
            <Ruler
              pps={pps}
              duration={duration}
              width={contentWidth}
              scrollLeft={scrollLeft}
              laneClientXToTime={laneClientXToTime}
            />
            <MarkerLayer pps={pps} />
            {annDrag && (
              <div
                className="ann-drag-range"
                style={{
                  left: Math.min(annDrag.startTime, annDrag.curTime) * pps,
                  width: Math.max(2, Math.abs(annDrag.curTime - annDrag.startTime) * pps),
                }}
              />
            )}
            <WorkArea pps={pps} clientXToTime={laneClientXToTime} />
            <div className="tracks-lane" ref={laneRef}>
              {project.tracks.map((track) => {
                const isDropping = drag?.type === "move" && drag.ghostTrackId === track.id;
                return (
                  <div
                    key={track.id}
                    className={`track-row ${track.kind} ${isDropping ? "drop-target" : ""}`}
                    data-track-id={track.id}
                    style={{ height: track.height }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                    }}
                    onDrop={(e) => onDropToTrack(e, track)}
                  >
                    {track.clips.map((clip) => (
                      <TimelineClip
                        key={clip.id}
                        clip={clip}
                        track={track}
                        pps={pps}
                        drag={drag}
                        onStartMove={startMove}
                        onStartTrim={startTrim}
                      />
                    ))}
                    {track.clips.map((clip) =>
                      clip.transitionIn.kind !== "none" && clip.transitionIn.kind !== "cut" ? (
                        <TransitionWidget key={`${clip.id}-tr`} clip={clip} pps={pps} />
                      ) : null,
                    )}
                  </div>
                );
              })}
              <Playhead pps={pps} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const ACTION_ICON: Record<string, React.ReactNode> = {
  split: <IconScissors size={14} />,
  "trim-start": <span className="mono">[</span>,
  "trim-end": <span className="mono">]</span>,
  "add-effect": <span className="mono">fx</span>,
  duplicate: <IconCopy size={14} />,
  delete: <IconTrash size={14} />,
  "ripple-delete": <IconRipple size={14} />,
  more: <IconMore size={14} />,
};
/** The icons beside the ⋯ menu's rows. */
const MENU_ICON: Record<string, React.ReactNode> = {
  link: <IconLink size={14} />,
  unlink: <IconUnlink size={14} />,
};

// ---- The selected clip's actions ----
// One declared kind, "clip" (../selectionPalette.ts), drawn in the timeline's header — a fixed place, so the actions
// never cover the clips of the next track (the floating palette did, docs/next.md).
function ClipActions(): React.ReactElement | null {
  const t = useTranslations("editors.video.timeline");
  const tEffects = useTranslations("editors.video.library");
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const project = useEditor((s) => s.project);
  // Only actually subscribes to the live playhead while a clip is selected (split/trim gating reads it).
  const currentTime = useEditor((s) => (s.selectedClipIds.length > 0 ? s.currentTime : 0));

  // A linked pair is one thing picked: its clips act together, so the one-clip actions stay.
  const pair = useMemo(() => {
    if (!selectedClipIds.length) return false;
    const group = withLinked(project, [selectedClipIds[0]!]);
    return group.length > 1 && group.length === selectedClipIds.length && selectedClipIds.every((id) => group.includes(id));
  }, [project, selectedClipIds]);
  const single = useMemo(() => (selectedClipIds.length === 1 || pair ? findClipById(project, selectedClipIds[0]!) : null), [project, selectedClipIds, pair]);
  const linkable = useMemo(() => {
    const clips = selectedClipIds.map((id) => findClipById(project, id));
    return clips.every((c) => c && !c.link) && linkablePair(clips.map((c) => c!.kind));
  }, [project, selectedClipIds]);
  const linked = useMemo(() => selectedClipIds.some((id) => findClipById(project, id)?.link), [project, selectedClipIds]);
  const selection: VideoClipSelection | null = useMemo(() => {
    if (selectedClipIds.length === 0) return null;
    return {
      kind: "clip",
      count: pair ? 1 : selectedClipIds.length,
      linked,
      linkable,
      clipId: single?.id ?? null,
      clipKind: single?.kind ?? null,
      start: single?.start ?? 0,
      duration: single?.duration ?? 0,
    };
  }, [selectedClipIds, single, pair, linked, linkable]);
  const effectOptions = useMemo(
    () => effectCategories().flatMap((cat) => cat.effects.filter((def) => def.type !== "lut").map((def) => ({ type: def.type, label: tEffects(`effects.names.${def.type}`) }))),
    [tEffects],
  );
  const source = useMemo(
    () =>
      createVideoSelectionPalette({
        labels: {
          split: t("actions.split"),
          delete: t("actions.delete"),
          rippleDelete: t("actions.rippleDelete"),
          detachAudio: t("actions.detachAudio"),
          duplicate: t("actions.duplicate"),
          trimStartToPlayhead: t("actions.trimStartToPlayhead"),
          trimEndToPlayhead: t("actions.trimEndToPlayhead"),
          addEffect: t("actions.addEffect"),
          more: t("actions.more"),
          link: t("actions.link"),
          unlink: t("actions.unlink"),
        },
        currentTime,
        effectOptions,
        onSplit: () => useEditor.getState().splitAt(useEditor.getState().currentTime),
        onTrimStart: (clipId, deltaSeconds) => useEditor.getState().trimClip(clipId, "start", deltaSeconds),
        onTrimEnd: (clipId, deltaSeconds) => useEditor.getState().trimClip(clipId, "end", deltaSeconds),
        onAddEffect: (clipId, type) => {
          const s = useEditor.getState();
          s.editClip(clipId, (c) => {
            c.effects.push(createEffect(type));
          });
          s.showControls();
        },
        onDuplicate: () => useEditor.getState().duplicateSelected(),
        onDetachAudio: () => {
          const s = useEditor.getState();
          const id = s.selectedClipIds[0];
          if (id) s.detachAudio(id);
        },
        onDelete: () => useEditor.getState().deleteSelected(),
        onRippleDelete: () => useEditor.getState().rippleDeleteSelected(),
        onLink: () => useEditor.getState().linkSelected(),
        onUnlink: () => useEditor.getState().unlinkSelected(),
      }),
    [t, currentTime, effectOptions],
  );
  const actions = useMemo(() => resolveSelectionPalette(source, selection), [source, selection]);
  const [menu, setMenu] = useState<string | null>(null);
  const paletteKind = selection?.kind;
  useEffect(() => {
    if (paletteKind) trackAnalytics("selection_made", { editorId: "video", kind: paletteKind });
  }, [paletteKind]);
  if (!selection) return null;
  return (
    <span className="tl-clip-actions" role="toolbar" aria-label={t("actions.label")}>
      {actions.map((a) => {
        const icon = ACTION_ICON[a.id] ?? a.glyph ?? a.label;
        if (a.type === "dropdown")
          return (
            <span key={a.id} className="tl-menu-host">
              <button className="ghost icon" disabled={a.disabled} title={a.label} aria-label={a.label} aria-haspopup="menu" aria-expanded={menu === a.id} onClick={() => setMenu(menu === a.id ? null : a.id)}>
                {icon}
              </button>
              {menu === a.id && (
                <div className="tl-menu" role="menu" onPointerLeave={() => setMenu(null)}>
                  {a.items.map((o) => (
                    <button key={o.value} role="menuitem" data-menu-item={o.value} disabled={o.disabled} onClick={() => (o.onSelect(), setMenu(null))}>
                      {MENU_ICON[o.value]}
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
            </span>
          );
        return (
          <button key={a.id} className="ghost icon" disabled={a.disabled} title={a.label} aria-label={a.label} onClick={a.onSelect}>
            {icon}
          </button>
        );
      })}
    </span>
  );
}

function findClipById(
  project: ReturnType<typeof useEditor.getState>["project"],
  id: string,
): Clip | null {
  for (const t of project.tracks) {
    const c = t.clips.find((cc) => cc.id === id);
    if (c) return c;
  }
  return null;
}

// ---- Header ----
/**
 * The timeline's header (Premiere's): the playhead's timecode, snapping and add marker, the selected clip's actions
 * in one fixed place (they never cover a clip), and the zoom slider at the right. Everything else is a key or a
 * command (Ctrl+K).
 */
function TimelineHeader({ actions }: { actions: React.ReactNode }): React.ReactElement {
  const t = useTranslations("editors.video.timeline");
  const snapping = useEditor((s) => s.snapping);
  const currentTime = useEditor((s) => s.currentTime);
  const fps = useEditor((s) => s.project.settings.fps);
  const pps = useEditor((s) => s.pixelsPerSecond);
  const { active: annotating, requestCreate } = useEditorAnnotationsState();
  const s = useEditor.getState();
  const format = useMemo(() => timecodeFormat({ fps }), [fps]);
  // The slider moves on a log scale: each step zooms by the same factor.
  const toSlider = (v: number) => Math.round((Math.log(v / 4) / Math.log(600 / 4)) * 1000);
  const fromSlider = (v: number) => 4 * (600 / 4) ** (v / 1000);
  const annotateHere = (e: React.MouseEvent<HTMLButtonElement>) => {
    const st = useEditor.getState();
    st.setPlaying(false);
    const time = st.currentTime;
    const rate = st.project.settings.fps || 24;
    const selId = st.selectedClipIds[0];
    let trackId: string | undefined;
    let trackName: string | undefined;
    let clipId: string | undefined;
    let clipName: string | undefined;
    if (selId) {
      for (const tr of st.project.tracks) {
        const hit = tr.clips.find((c) => c.id === selId);
        if (hit) {
          trackId = tr.id;
          trackName = tr.name;
          clipId = hit.id;
          clipName = hit.name;
          break;
        }
      }
    }
    const r = e.currentTarget.getBoundingClientRect();
    const parts = [trackName, clipName].filter(Boolean);
    requestCreate({
      anchor: {
        kind: "frame",
        time,
        frameIndex: Math.round(time * rate),
        fps: rate,
        ...(trackId ? { trackId } : {}),
        ...(trackName ? { trackName } : {}),
        ...(clipId ? { clipId } : {}),
        ...(clipName ? { clipName } : {}),
      },
      element: parts.join(" · ") || "Timeline",
      label: `${format.format(time)}${parts.length ? ` · ${parts.join(" · ")}` : ""}`,
      clientPoint: { x: r.left + r.width / 2, y: r.top - 8 },
    });
  };
  return (
    <div className="timeline-toolbar" data-timeline-header="">
      <span className="tl-timecode" data-timecode="">{format.format(currentTime)}</span>
      <button
        className={`ghost icon ${snapping ? "active" : ""}`}
        title={t("toolbar.snapping")}
        aria-label={t("toolbar.snapping")}
        aria-pressed={snapping}
        onClick={() => s.toggleSnapping()}
      >
        <IconMagnet size={14} />
      </button>
      <button className="ghost icon" title={t("toolbar.addMarker")} aria-label={t("toolbar.addMarker")} onClick={() => s.addMarker()}>
        <IconMarker size={14} />
      </button>
      <button
        type="button"
        className={`ghost icon ${annotating ? "active" : ""}`}
        title={annotating ? "Annotate mode active — click or drag on the timeline to drop a note (or click here for playhead)" : "Annotate on timeline at playhead (or turn on Annotate to click/drag anywhere on timeline)"}
        aria-label="Annotate on timeline"
        data-timeline-annotate=""
        onClick={annotateHere}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2z" />
          <path d="M8 5.75v3M6.5 7.25h3" />
        </svg>
      </button>
      <span className="tl-actions">{actions}</span>
      <div className="spacer" />
      <input
        type="range"
        className="tl-zoom"
        min={0}
        max={1000}
        value={toSlider(pps)}
        aria-label={t("toolbar.zoom")}
        title={t("toolbar.zoom")}
        onChange={(e) => s.setZoom(fromSlider(Number(e.target.value)))}
        onDoubleClick={() => s.zoomToFit()}
      />
    </div>
  );
}

/** Add a track: the "+" at the foot of the track headers opens this short list. */
function AddTrack(): React.ReactElement {
  const t = useTranslations("editors.video.timeline");
  const [open, setOpen] = useState(false);
  const s = useEditor.getState();
  const add = (kind: "video" | "audio" | "midi") => {
    s.addTrack(kind);
    setOpen(false);
  };
  return (
    <div className="tl-add-track">
      <button className="ghost icon" aria-haspopup="menu" aria-expanded={open} title={t("toolbar.addTrack")} aria-label={t("toolbar.addTrack")} onClick={() => setOpen((o) => !o)}>
        <IconPlus size={12} />
      </button>
      {open && (
        <div className="tl-menu" role="menu" onPointerLeave={() => setOpen(false)}>
          <button role="menuitem" onClick={() => add("video")}>{t("toolbar.addVideoTrack")}</button>
          <button role="menuitem" onClick={() => add("audio")}>{t("toolbar.addAudioTrack")}</button>
          <button role="menuitem" onClick={() => add("midi")}>{t("toolbar.addMidiTrack")}</button>
        </div>
      )}
    </div>
  );
}

// ---- Track header ----
/** A track's header (Premiere's): lock, the track's name, then the eye of a video track and the M and S of its sound. */
function TrackHeader({ track }: { track: Track }): React.ReactElement {
  const t = useTranslations("editors.video.timeline");
  const selected = useEditor((s) => s.selectedTrackId === track.id);
  const soloed = useEditor((s) => s.soloTrackIds.includes(track.id));
  const soloing = useEditor((s) => s.soloTrackIds.length > 0);
  const s = useEditor.getState();
  const toggle = (on: boolean, label: string, run: () => void, body: React.ReactNode, cls = "") => (
    <button
      className={`tbtn ${on ? "on" : ""} ${cls}`}
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        run();
      }}
    >
      {body}
    </button>
  );
  // Source patching (Premiere's): while a source is open, the tracks it can go to show a cell; the lit one of each kind
  // is where an insert or overwrite goes. A video with sound shows both kinds, both lit by default (Premiere's and
  // Resolve's patching): the edit lands as a linked picture and sound. A lit cell turns its half off; with the audio
  // cell off the picture carries its sound in the clip.
  const patchKind = useEditor((st) => {
    const a = st.source ? st.assets[st.source.assetId] : undefined;
    if (!a) return null;
    if (a.kind === "video" && a.hasAudio && (track.kind === "video" || track.kind === "audio")) return track.kind;
    return a.kind === "audio" ? "audio" : "video";
  });
  const halves = useEditor((st) => {
    const a = st.source ? st.assets[st.source.assetId] : undefined;
    return a?.kind === "video" && a.hasAudio;
  });
  const targeted = useEditor((st) => (patchKind === track.kind ? (!halves || st.patched[patchKind]) && effectiveTarget(st, patchKind) === track.id : false));
  return (
    <div
      className={`track-head ${track.kind} ${selected ? "selected" : ""} ${track.locked ? "locked" : ""}`}
      style={{ height: track.height }}
      data-track-head={track.name}
      onClick={() => s.selectTrack(track.id)}
    >
      {patchKind === track.kind && (
        <button
          className={`tbtn patch ${targeted ? "on" : ""}`}
          title={t(targeted && halves ? "trackHeader.untarget" : "trackHeader.patch", { name: track.name })}
          aria-label={t(targeted && halves ? "trackHeader.untarget" : "trackHeader.patch", { name: track.name })}
          aria-pressed={targeted}
          data-patch={track.name}
          onClick={(e) => {
            e.stopPropagation();
            if (targeted && halves) s.togglePatch(patchKind);
            else s.setTarget(patchKind, track.id);
          }}
        >
          {targeted ? (patchKind === "audio" ? "A1" : "V1") : ""}
        </button>
      )}
      {toggle(track.locked, t("trackHeader.lock", { name: track.name }), () => s.setTrackProp(track.id, { locked: !track.locked }), track.locked ? <IconLock size={12} /> : <IconUnlock size={12} />, "lock")}
      <span className="label">{track.name}</span>
      {track.kind === "video" &&
        toggle(!track.hidden, t("trackHeader.output", { name: track.name }), () => s.setTrackProp(track.id, { hidden: !track.hidden }), track.hidden ? <IconEyeOff size={13} /> : <IconEye size={13} />, "eye")}
      {toggle(track.muted && !soloing, t("trackHeader.mute", { name: track.name }), () => s.setTrackMuted(track.id, !track.muted), "M", "letter")}
      {track.kind !== "video" && toggle(soloed, t("trackHeader.solo", { name: track.name }), () => s.toggleSolo(track.id), "S", "letter solo")}
    </div>
  );
}

// ---- Clip ----
function TimelineClip({
  clip,
  track,
  pps,
  drag,
  onStartMove,
  onStartTrim,
}: {
  clip: Clip;
  track: Track;
  pps: number;
  drag: DragState | null;
  onStartMove: (e: React.PointerEvent, clip: Clip) => void;
  onStartTrim: (e: React.PointerEvent, clip: Clip, edge: "l" | "r") => void;
}): React.ReactElement {
  const selected = useEditor((s) => s.selectedClipIds.includes(clip.id));
  const asset = useEditor((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const precomp = useEditor((s) => precompsOf(s.graph)[clip.id]);

  const isDragged = drag?.clipId === clip.id;
  let start = clip.start;
  let dur = clip.duration;
  if (isDragged && drag) {
    start = drag.ghostStart;
    dur = drag.ghostDuration;
  } else if (drag && drag.type !== "slip") {
    // The other clips of a link follow the dragged one; a roll's clip across the cut gives what it takes.
    const moved = drag.ghostStart - drag.origStart, grown = drag.ghostDuration - drag.origDuration;
    if (drag.linked?.includes(clip.id)) {
      if (drag.type === "move") start += moved;
      else if (drag.type === "trim-l") (start += moved), (dur -= moved);
      else dur += grown;
    } else if (drag.across?.includes(clip.id)) {
      if (drag.type === "trim-l") dur += moved;
      else (start += grown), (dur -= grown);
    }
  }
  const left = start * pps;
  const width = Math.max(2, dur * pps);
  const tint = kindTint(precomp ? "composition" : clip.kind).fill;

  // Waveform slice fractions (source-relative).
  const sourceDur = asset?.duration || 0;
  const startFrac = sourceDur ? clamp(clip.inPoint / sourceDur, 0, 1) : 0;
  const endFrac = sourceDur
    ? clamp((clip.inPoint + clip.duration * clip.speed) / sourceDur, 0, 1)
    : 1;
  const showWave = asset?.waveform && (clip.kind === "audio" || clip.kind === "video");
  const showThumb = asset?.thumbnail && (clip.kind === "video" || clip.kind === "image");
  const [dropHover, setDropHover] = React.useState(false);

  const onDoubleClick = () => {
    const s = useEditor.getState();
    if (clip.kind === "audio") s.focusClip(clip.id, "audio");
    else if (clip.kind === "midi") s.focusClip(clip.id, "midiPiano");
    else s.setCurrentTime(clip.start);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropHover(false);
    const s = useEditor.getState();
    const fx = e.dataTransfer.getData("application/x-vedit-effect");
    if (fx && clip.kind !== "audio" && clip.kind !== "midi") {
      s.editClip(clip.id, (c) =>
        c.effects.push(createEffect(fx as import("../../types").EffectType)),
      );
      s.selectClip(clip.id);
      s.showControls();
      return;
    }
    const afx = e.dataTransfer.getData("application/x-vedit-audio-effect");
    if (afx && clipHasSound(clip, s.assets)) {
      s.editClip(clip.id, (c) => void (c.audioEffects = [...(c.audioEffects ?? []), createAudioEffect(afx as import("../../types").AudioEffectType)]));
      s.selectClip(clip.id);
      s.showControls();
      return;
    }
    const tr = e.dataTransfer.getData("application/x-vedit-transition");
    if (tr) {
      s.editClip(clip.id, (c) => {
        c.transitionIn = {
          kind: tr as import("../../types").TransitionKind,
          duration: c.transitionIn.duration || 1,
          params: c.transitionIn.params,
        };
      });
      s.selectClip(clip.id);
      s.showControls();
    }
  };

  const acceptsDrop = (e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    return (
      types.includes("application/x-vedit-effect") || types.includes("application/x-vedit-transition") || types.includes("application/x-vedit-audio-effect")
    );
  };

  return (
    <div
      // Deixis (SERVERLESS_OS §2g): lets a circled region resolve to the clips it covers.
      data-clip-id={clip.id}
      className={`clip ${selected ? "selected" : ""} ${isDragged ? "dragging" : ""} ${dropHover ? "fx-hover" : ""}`}
      style={{
        left,
        width,
        background: `linear-gradient(180deg, rgba(${tint},0.80), rgba(${tint},0.53))`,
      }}
      onPointerDown={(e) => onStartMove(e, clip)}
      onDoubleClick={onDoubleClick}
      onDragOver={(e) => {
        if (acceptsDrop(e)) {
          e.preventDefault();
          e.stopPropagation();
          setDropHover(true);
        }
      }}
      onDragLeave={() => setDropHover(false)}
      onDrop={onDrop}
    >
      <div className="trim left" onPointerDown={(e) => onStartTrim(e, clip, "l")} />
      <div className="clip-label">
        {clip.name}
        {isDragged && drag?.type === "slip" && (
          <span className="fx-count">
            {drag.slip! > 0 ? "−" : "+"}
            {Math.abs(drag.slip! * clip.speed).toFixed(2)}s
          </span>
        )}
        {/* "fx" is a compact, fixed-width icon-like badge overlaid on small clip thumbnails (the same
            borrowed technical abbreviation professional NLE tooling uses in every locale), not a
            sentence — kept as-is rather than routed through the catalog. See notes. */}
        {clip.effects.length > 0 && <span className="fx-count">{clip.effects.length}fx</span>}
      </div>
      <div className="clip-body">
        {clip.kind === "video" && asset?.filmstrip?.length ? (
          <Filmstrip asset={asset} clip={clip} width={width} height={track.height - 18} />
        ) : (
          showThumb && (
            <div className="thumbstrip" style={{ backgroundImage: `url(${asset!.thumbnail})` }} />
          )
        )}
        {(precomp || (clip.kind === "renderable" && clip.renderable)) && (
          <PictureBody clip={clip} precomp={precomp} width={width} height={track.height} />
        )}
        {clip.kind === "shape" && clip.sticker && (
          <div className="shape-glyph">
            {clip.sticker.kind === "emoji" ? clip.sticker.content : "◆"}
          </div>
        )}
        {clip.kind === "midi" && clip.midi && (
          <MidiBlips clip={clip} width={width} height={track.height - 20} />
        )}
        {showWave && (
          <Waveform
            peaks={asset!.waveform!}
            width={width}
            height={track.height - 20}
            color="rgba(255,255,255,0.7)"
            startFrac={startFrac}
            endFrac={endFrac}
          />
        )}
        {(clip.kind === "audio" || clip.kind === "video") && (
          <FadeTriangles clip={clip} pps={pps} dur={dur} height={track.height - 16} />
        )}
        {clip.keyframes?.length ? <KeyframeDots clip={clip} pps={pps} dur={dur} /> : null}
      </div>
      <div className="trim right" onPointerDown={(e) => onStartTrim(e, clip, "r")} />
    </div>
  );
}

// ---- A composition's or an artboard's body: drawn as the picture of a video in code draws it (timelineBlocks) ----
/**
 * A composition clip's body holds the nested video's own timeline in miniature (its lanes and blocks over the part
 * the clip plays, at any depth), read through the store's nested-composition resolver; an artboard clip's body shows
 * its drawing's page, through the store's artboard resolver.
 */
function PictureBody({ clip, precomp, width, height }) {
  const resolver = useEditor((s) => s.instanceResolver);
  const artboards = useEditor((s) => s.renderableResolver);
  const version = useEditor((s) => s.resolverVersion);
  const frameW = useEditor((s) => s.project.settings.width);
  const frameH = useEditor((s) => s.project.settings.height);
  const ref = useRef<HTMLCanvasElement>(null);
  // The nested videos' frames, decoded once while the clip is on the timeline.
  const frames = useMemo(() => new Map(), []);
  useEffect(() => () => {
    for (const f of frames.values()) f?.close();
    frames.clear();
  }, [frames]);
  const what = JSON.stringify([clip.inPoint, clip.duration, clip.speed, clip.renderable ?? null, precomp?.ref ?? null, precomp?.overrides ?? null]);
  useEffect(() => {
    const canvas = ref.current;
    const box = canvas?.parentElement?.getBoundingClientRect();
    if (!canvas || !box || box.height < 2) return;
    let alive = true;
    const w = Math.max(1, Math.min(PICTURE_MAX_W, Math.round(box.width))), h = Math.max(1, Math.round(box.height));
    const b = blockOfClip(clip, precomp);
    void fillBlock(b, {}, { width: frameW, height: frameH }, { instances: resolver, artboards, frames, size: { width: w, height: h } }, 0).then(() => {
      if (alive) {
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        const g = canvas.getContext("2d");
        if (g) {
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.clearRect(0, 0, w, h);
          drawBody(g, b, { x: 0, y: 0, w, h }, 1);
        }
      }
      closePages([b]);
    });
    return () => {
      alive = false;
    };
  }, [what, width, height, resolver, artboards, version, frameW, frameH, frames]);
  return <canvas ref={ref} className="picture-body" data-picture={precomp ? "composition" : "artboard"} />;
}

// ---- Filmstrip: tile evenly-spaced frames across a video clip ----
function Filmstrip({
  asset,
  clip,
  width,
  height,
}: {
  asset: import("../../types").MediaAsset;
  clip: Clip;
  width: number;
  height: number;
}): React.ReactElement {
  const strip = asset.filmstrip!;
  const thumbW = Math.max(28, Math.round(height * (asset.width / asset.height || 16 / 9)));
  const slots = Math.max(1, Math.ceil(width / thumbW));
  const visSrc = clip.duration * clip.speed;
  const nearest = (t: number) => {
    let best = strip[0];
    let bd = Infinity;
    for (const f of strip) {
      const d = Math.abs(f.time - t);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  };
  const frames = [];
  for (let i = 0; i < slots; i++) {
    const srcT = clip.inPoint + (((i + 0.5) * thumbW) / width) * visSrc;
    const f = nearest(srcT);
    frames.push(
      <div
        key={i}
        className="film-frame"
        style={{ left: i * thumbW, width: thumbW, backgroundImage: `url(${f.url})` }}
      />,
    );
  }
  return <div className="filmstrip">{frames}</div>;
}

// ---- Audio fade triangles (derived from volume keyframes) ----
function FadeTriangles({
  clip,
  pps,
  dur,
  height,
}: {
  clip: Clip;
  pps: number;
  dur: number;
  height: number;
}): React.ReactElement | null {
  const vol = clip.keyframes?.find((t) => t.property === "volume");
  if (!vol || vol.keys.length < 2) return null;
  const keys = [...vol.keys].sort((a, b) => a.time - b.time);
  const w = Math.max(2, dur * pps);
  let fadeIn = 0,
    fadeOut = 0;
  if (keys[0].time < 0.02 && keys[0].value < keys[1].value) fadeIn = keys[1].time;
  const last = keys[keys.length - 1],
    prev = keys[keys.length - 2];
  if (Math.abs(last.time - clip.duration) < 0.05 && last.value < prev.value)
    fadeOut = clip.duration - prev.time;
  if (!fadeIn && !fadeOut) return null;
  return (
    <svg
      className="fade-tri"
      width={w}
      height={height}
      style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}
    >
      {fadeIn > 0 && <polygon points={`0,${height} ${Math.min(w, fadeIn * pps)},0 0,0`} />}
      {fadeOut > 0 && (
        <polygon points={`${w},${height} ${Math.max(0, w - fadeOut * pps)},0 ${w},0`} />
      )}
    </svg>
  );
}

// ---- Keyframe markers on a clip ----
function KeyframeDots({
  clip,
  pps,
  dur,
}: {
  clip: Clip;
  pps: number;
  dur: number;
}): React.ReactElement {
  const times = keyframeTimes(clip);
  return (
    <div className="kf-dots">
      {times.map((t, i) => (
        <span key={i} className="kf-dot" style={{ left: Math.min(dur, t) * pps }} />
      ))}
    </div>
  );
}

// ---- Transition widget: an overlapping element straddling the cut ----
function TransitionWidget({ clip, pps }: { clip: Clip; pps: number }): React.ReactElement {
  const t = useTranslations("editors.video.timeline");
  // Reuses the transition-name catalog batch 1 already registered under `editors.video.leftPanel` —
  // see the notes field for why this is a second useTranslations call bound to that OTHER namespace
  // rather than a duplicate set of keys under "timeline". Named `tTransitionName`, never `t`, so it
  // can never be mistaken for (or collide with) this component's own translator.
  const tTransitionName = useTranslations("editors.video.library.transitions.names");
  const selected = useEditor(
    (s) => s.selectedClipIds.includes(clip.id) && s.rightTab === "controls",
  );
  const dur = clip.transitionIn.duration;
  // Where the transition sits on the cut: it starts at the cut, is centred on it, or ends at it (its alignment).
  const align = clip.transitionIn.params?.align;
  const offset = align === "center" ? 0.5 : align === "end" ? 1 : 0;
  const left = Math.max(0, (clip.start - offset * dur) * pps);
  const width = Math.max(10, dur * pps);
  // Template literal (even though the hole spans the whole key) so check-catalog-freshness.mjs's
  // static resolver can see this as a pattern — a bare property-access argument is invisible to it.
  const name = tTransitionName(`${clip.transitionIn.kind}`);
  return (
    <div
      className={`transition-widget ${selected ? "sel" : ""}`}
      style={{ left, width }}
      title={t("transition.title", { name, duration: dur.toFixed(2) })}
      onPointerDown={(e) => {
        e.stopPropagation();
        const s = useEditor.getState();
        s.selectClip(clip.id);
        s.showControls();
      }}
      // Accept a dragged transition to REPLACE the existing one — the widget straddles the cut and would
      // otherwise swallow the drop (it sits over exactly where the user aims), so dropping a new
      // transition on a clip that already had one appeared to do nothing.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-vedit-transition")) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(e) => {
        const tr = e.dataTransfer.getData("application/x-vedit-transition");
        if (!tr) return;
        e.preventDefault();
        e.stopPropagation();
        const s = useEditor.getState();
        s.editClip(clip.id, (c) => {
          c.transitionIn = {
            kind: tr as import("../../types").TransitionKind,
            duration: c.transitionIn.duration || 1,
            params: c.transitionIn.params,
          };
        });
        s.selectClip(clip.id);
        s.showControls();
      }}
    >
      <svg className="tw-x" viewBox="0 0 40 40" preserveAspectRatio="none">
        <path d="M2 2 L38 38 M38 2 L2 38" stroke="rgba(26,19,5,0.5)" strokeWidth="2" />
      </svg>
      {width > 36 && <span className="tw-label">{name}</span>}
    </div>
  );
}

// ---- MIDI mini note blips on a clip ----
function MidiBlips({
  clip,
  width,
  height,
}: {
  clip: Clip;
  width: number;
  height: number;
}): React.ReactElement {
  const notes = clip.midi?.notes ?? [];
  if (!notes.length || clip.duration <= 0) return <></>;
  const pitches = notes.map((n) => n.pitch);
  const lo = Math.min(...pitches);
  const hi = Math.max(...pitches);
  const span = Math.max(1, hi - lo);
  return (
    <div className="midi-blips" style={{ width, height }}>
      {notes.map((n) => (
        <div
          key={n.id}
          className="midi-blip"
          style={{
            left: `${(n.start / clip.duration) * 100}%`,
            width: `${Math.max(1, (n.duration / clip.duration) * 100)}%`,
            bottom: `${((n.pitch - lo) / span) * (height - 4)}px`,
          }}
        />
      ))}
    </div>
  );
}

// ---- Work area (in/out export range) ----
function WorkArea({
  pps,
  clientXToTime,
}: {
  pps: number;
  clientXToTime: (x: number) => number;
}): React.ReactElement | null {
  const t = useTranslations("editors.video.timeline");
  const rangeIn = useEditor((s) => s.rangeIn);
  const rangeOut = useEditor((s) => s.rangeOut);
  const dragRef = useRef<"in" | "out" | null>(null);
  if (rangeIn == null && rangeOut == null) return null;
  const s = useEditor.getState();
  const down = (which: "in" | "out") => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = which;
  };
  const move = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    // Renamed from `t` (its original name in vid-x) to `time` — this component now also holds
    // `const t = useTranslations(...)` above, and a time-position value named `t` here is exactly the
    // shadowing bug this file was flagged for. The translator keeps the name `t`; this time value does not.
    const time = clientXToTime(e.clientX);
    if (dragRef.current === "in") s.setRangeIn(time);
    else s.setRangeOut(time);
  };
  const up = () => {
    dragRef.current = null;
  };
  const both = rangeIn != null && rangeOut != null && rangeOut > rangeIn;
  return (
    <div className="work-area">
      {both && (
        <div
          className="wa-region"
          style={{
            left: (rangeIn as number) * pps,
            width: ((rangeOut as number) - (rangeIn as number)) * pps,
          }}
        />
      )}
      {rangeIn != null && (
        <div
          className="wa-handle in"
          style={{ left: rangeIn * pps }}
          onPointerDown={down("in")}
          onPointerMove={move}
          onPointerUp={up}
          title={t("workArea.rangeIn")}
        />
      )}
      {rangeOut != null && (
        <div
          className="wa-handle out"
          style={{ left: rangeOut * pps }}
          onPointerDown={down("out")}
          onPointerMove={move}
          onPointerUp={up}
          title={t("workArea.rangeOut")}
        />
      )}
    </div>
  );
}

// ---- Markers ----
function MarkerLayer({ pps }: { pps: number }): React.ReactElement {
  const store = useEditorStore();
  const markers = useEditor((s) => s.project.markers) ?? EMPTY_MARKERS;
  const { items: annotations, selectedId, selectAnnotation } = useEditorAnnotationsState();
  const frameAnns = useMemo(
    () => annotations.filter((a) => a.anchor?.kind === "frame" && !a.resolved),
    [annotations],
  );
  return (
    <div className="marker-layer">
      {markers.map((m) => (
        <div key={m.id} className="marker" style={{ left: m.time * pps }}>
          <div className="marker-line" style={{ background: m.color }} />
          <div
            className="marker-flag"
            style={{ background: m.color }}
            title={m.name}
            onPointerDown={(e) => {
              e.stopPropagation();
              const s = store.getState();
              s.setPlaying(false);
              s.setCurrentTime(m.time);
            }}
          >
            <span>{m.name}</span>
          </div>
        </div>
      ))}
      {frameAnns.map((a) => {
        const anc = a.anchor?.kind === "frame" ? a.anchor : null;
        if (!anc) return null;
        const time = anc.time;
        const endTime = anc.endTime !== undefined && anc.endTime > time + 0.04 ? anc.endTime : null;
        const isSel = a.id === selectedId;
        const tip = `#${a.index}${anc.clipName ? ` (${anc.clipName})` : anc.trackName ? ` (${anc.trackName})` : ""}: ${a.text}`;
        const onPick = (e: React.PointerEvent) => {
          e.stopPropagation();
          const s = store.getState();
          s.setPlaying(false);
          s.setCurrentTime(time);
          if (anc.clipId && s.project.tracks.some((tr) => tr.clips.some((c) => c.id === anc.clipId))) {
            s.selectClip(anc.clipId);
          }
          selectAnnotation(a.id);
        };
        return (
          <React.Fragment key={`ann:${a.id}`}>
            {endTime !== null && (
              <div
                className={`marker-ann-range${isSel ? " selected" : ""}`}
                data-ann-marker={a.id}
                style={{ left: time * pps, width: Math.max(4, (endTime - time) * pps) }}
                title={tip}
                onPointerDown={onPick}
              />
            )}
            <div className={`marker marker-annotation${isSel ? " selected" : ""}`} data-ann-marker={a.id} style={{ left: time * pps }}>
              <div className="marker-line" style={{ background: "#ff3b30" }} />
              <div
                className="marker-flag"
                style={{ background: "#ff3b30" }}
                title={tip}
                onPointerDown={onPick}
              >
                <span>#{a.index}</span>
              </div>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ---- Playhead ----
function Playhead({ pps }: { pps: number }): React.ReactElement {
  const t = useEditor((s) => s.currentTime);
  return <div className="playhead" style={{ left: t * pps }} />;
}

// ---- Ruler ----
function Ruler({
  pps,
  duration,
  width,
  scrollLeft,
  laneClientXToTime,
}: {
  pps: number;
  duration: number;
  width: number;
  scrollLeft: number;
  laneClientXToTime: (x: number) => number;
}): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fps = useEditor((s) => s.project.settings.fps);
  const scrubbing = useRef(false);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth;
    canvas.width = cssW * dpr;
    canvas.height = RULER_H * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, RULER_H);
    // TOKENS, not hex. This canvas used to be painted with two hardcoded slate colours inherited from
    // vid-x, which meant the one part of the editor that cannot inherit CSS was also the one part that
    // ignored the theme — it stayed cold-blue in light mode and never followed `--accent`.
    const css = getComputedStyle(canvas);
    ctx.fillStyle = css.getPropertyValue("--muted").trim() || css.color;
    ctx.strokeStyle = css.getPropertyValue("--line").trim() || "currentColor";
    ctx.font = "10px ui-monospace, Menlo, monospace";
    ctx.textBaseline = "top";

    // The SHARED tick chooser + the SHARED timecode format, so the NLE ruler agrees with the transport
    // readout above it and with every other editor's ruler about what "a nice interval" is.
    const format = timecodeFormat({ fps });
    const interval = chooseTickStep(pps, format.tickCandidates);
    const startT = scrollLeft / pps;
    const endT = (scrollLeft + cssW) / pps;
    const first = Math.floor(startT / interval) * interval;
    ctx.beginPath();
    for (let t = first; t <= endT + interval; t += interval) {
      const x = t * pps - scrollLeft;
      ctx.moveTo(x + 0.5, RULER_H - 8);
      ctx.lineTo(x + 0.5, RULER_H);
      ctx.fillText(format.format(t), x + 4, 5);
    }
    ctx.stroke();
  }, [pps, duration, width, scrollLeft, fps]);

  const scrub = (clientX: number) => {
    const s = useEditor.getState();
    s.setPlaying(false);
    s.setCurrentTime(laneClientXToTime(clientX));
  };

  return (
    <div
      className="ruler"
      onPointerDown={(e) => {
        scrubbing.current = true;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        scrub(e.clientX);
      }}
      onPointerMove={(e) => {
        if (scrubbing.current) scrub(e.clientX);
      }}
      onPointerUp={() => {
        scrubbing.current = false;
      }}
    >
      <canvas ref={canvasRef} style={{ width: "100%", height: RULER_H }} />
    </div>
  );
}
