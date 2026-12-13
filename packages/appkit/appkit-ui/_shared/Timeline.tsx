"use client";

// Timeline — the SHARED, editor-agnostic KEYFRAME timeline (docs/architecture/platform/EDITORS.md → "Shared bottom pane
// & Timeline"). Any editor mounts it in FocusFrame's `bottomDock` slot for time-based work. It is purely
// PRESENTATIONAL + CONTROLLED: it owns no document state — the host passes tracks + the current time
// and receives callbacks for every interaction (seek/scrub, zoom, add/move/delete keys).
//
// It is a THIN layer over the shared transport: `TransportBar` is its toolbar (so play/pause, stepping,
// looping, the readout and the keyboard are literally the same control the video preview, the DAW and
// the experiment studios use), and every time↔pixel conversion goes through `transport/timeAxis` rather
// than being re-derived here. What this component adds on top is the part that is genuinely about
// KEYFRAMES: a track gutter, per-channel lanes, and diamond markers you can drag.
//
// Model (generic): a Timeline has TRACKS (id + label, optionally grouped under a header row via
// `kind:"header"`), each carrying KEYFRAMES `{ id, time, value }`. The host decides what a track/key
// means; the Timeline just lays them on a time axis and reports edits back. The AXIS's unit comes from
// the host's `format` (seconds by default) — the Timeline itself never assumes seconds.

import { useCallback, useMemo, useRef, useState } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../messages";

import { TransportBar } from "./transport/TransportBar";
import {
  chooseTickStep,
  clampTime,
  clampZoom,
  quantize,
  rangeOf,
  ticksIn,
  timeToPx,
  type TimeRange,
} from "./transport/timeAxis";
import { secondsFormat, type TimeFormat } from "./transport/timeFormat";

export interface TimelineKey {
  id: string;
  /** Position on the host's axis (seconds by default — see `format`). */
  time: number;
  /** Opaque per-key value (shown in a tooltip; the host owns its meaning). */
  value?: number;
}

export interface TimelineTrack {
  id: string;
  label: string;
  /** A non-interactive group header row (e.g. a body/parameter name spanning its channels). */
  kind?: "track" | "header";
  /** Indent depth for nested channels under a header. */
  depth?: number;
  /** This track's keyframes (ignored for `kind:"header"`). */
  keys?: TimelineKey[];
  /** Muted/disabled look. */
  muted?: boolean;
}

export interface TimelineProps {
  /** Total timeline length, in the host's own unit. */
  duration: number;
  /** The current playhead time (controlled). */
  time: number;
  tracks: TimelineTrack[];
  /**
   * The host's time UNIT. Defaults to seconds — the axis a 3D animation is authored on. Pass
   * `timecodeFormat({fps})` / `beatsFormat({beatsPerBar})` to put the same timeline on another axis;
   * the ruler labels, the readout and the arrow-key step all follow it.
   */
  format?: TimeFormat;
  /** Pixels-per-unit zoom (controlled). */
  pixelsPerSecond?: number;
  /** Whether playback is running (drives the play/pause button). */
  playing?: boolean;
  /** Whether playback loops at the end. */
  looping?: boolean;
  /** Bind the global transport keyboard (space/arrows/Home/End/L) while mounted. */
  shortcuts?: boolean;
  /** Analytics surface name for the shared transport's events. */
  surface?: string;

  /** Scrub / seek the playhead to a time (clamped to the duration). */
  onSeek: (time: number) => void;
  /** Zoom changed (new pixels-per-unit). */
  onZoom?: (pxPerUnit: number) => void;
  /** Add a keyframe on a track at a time. */
  onAddKey?: (trackId: string, time: number) => void;
  /** Move an existing keyframe to a new time. */
  onMoveKey?: (trackId: string, keyId: string, time: number) => void;
  /** Delete a keyframe. */
  onDeleteKey?: (trackId: string, keyId: string) => void;
  /** Toggle play/pause. */
  onTogglePlay?: () => void;
  /** Toggle looping. */
  onToggleLoop?: () => void;
  /** Stop and rewind to the start. */
  onStop?: () => void;

  /** Optional extra controls rendered in the toolbar (e.g. an "Add track" menu). */
  toolbarExtra?: React.ReactNode;
  className?: string;
}

const TRACK_LABEL_W = 132;
const ROW_H = 22;
const RULER_H = 22;

export function Timeline({
  duration,
  time,
  tracks,
  format = secondsFormat(),
  pixelsPerSecond = 60,
  playing = false,
  looping = false,
  shortcuts = true,
  surface = "timeline",
  onSeek,
  onZoom,
  onAddKey,
  onMoveKey,
  onDeleteKey,
  onTogglePlay,
  onToggleLoop,
  onStop,
  toolbarExtra,
  className,
}: TimelineProps) {
  const t = useTranslations("editors.kit.timeline");
  const pps = clampZoom(pixelsPerSecond);
  const range: TimeRange = useMemo(() => rangeOf(duration), [duration]);
  const laneRef = useRef<HTMLDivElement | null>(null);
  type Drag = { kind: "playhead" } | { kind: "key"; trackId: string; keyId: string };
  // The active drag lives in a REF (not just state) because the window pointermove handler registered at
  // drag-start closes over this value — reading it from state would capture the stale `null` from the
  // render where the drag began, so the playhead would never follow the cursor (only the initial click
  // would seek). The ref is always current; `drag` state is kept only for anything that needs to re-render.
  const dragRef = useRef<Drag | null>(null);
  const [, setDrag] = useState<Drag | null>(null);

  const width = Math.max(120, duration * pps);

  const timeAtClientX = useCallback(
    (clientX: number): number => {
      const lane = laneRef.current;
      if (!lane) return range.start;
      const rect = lane.getBoundingClientRect();
      const x = clientX - rect.left + lane.scrollLeft;
      // Clamped, and quantised onto the unit's own grid (a video frame, a MIDI 16th, a page) when the
      // unit HAS one — a seconds axis is continuous and passes through untouched.
      return clampTime(quantize(range.start + x / pps, format.quantum), range);
    },
    [pps, range, format.quantum],
  );

  // Pointer drag: scrub the playhead or move a keyframe. Bound on the lane; window listeners during drag.
  // Reads the drag descriptor from the ref so the (once-registered) handler always sees the live value.
  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const t = timeAtClientX(e.clientX);
      if (d.kind === "playhead") onSeek(t);
      else onMoveKey?.(d.trackId, d.keyId, t);
    },
    [timeAtClientX, onSeek, onMoveKey],
  );

  const endDrag = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
  }, [onPointerMove]);

  const beginDrag = useCallback(
    (d: Drag) => {
      dragRef.current = d;
      setDrag(d);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", endDrag);
    },
    [onPointerMove, endDrag],
  );

  const ticks = useMemo(
    () => ticksIn(range, chooseTickStep(pps, format.tickCandidates)),
    [pps, range, format.tickCandidates],
  );

  const playheadX = timeToPx(time, pps, range);

  return (
    // Glass-safe: the timeline is a pane in the shell's docks, so its root must not repaint an opaque
    // wall over the stained glass. Its own strata use `bg-glass-raise*` (docs/product/DESIGN.md).
    <div className={cn("text-text flex h-44 flex-col", className)}>
      {/* Body: track labels (left) + scrollable lane (right) */}
      <div className="flex min-h-0 flex-1">
        {/* Track label gutter */}
        <div
          className="border-line bg-glass-raise flex-shrink-0 overflow-hidden border-r"
          style={{ width: TRACK_LABEL_W }}
        >
          <div style={{ height: RULER_H }} className="border-line bg-glass-raise-2 border-b" />
          <div
            className="cagi-scroll overflow-y-auto"
            style={{ maxHeight: `calc(100% - ${RULER_H}px)` }}
          >
            {tracks.map((tr) => (
              <div
                key={tr.id}
                style={{ height: ROW_H, paddingLeft: 6 + (tr.depth ?? 0) * 12 }}
                className={cn(
                  "flex items-center truncate text-[11px]",
                  tr.kind === "header" ? "text-text-strong font-semibold" : "text-text-soft",
                  tr.muted && "opacity-50",
                )}
                title={tr.label}
              >
                <span className="truncate">{tr.label}</span>
              </div>
            ))}
            {tracks.length === 0 && (
              <div className="text-muted px-2 py-3 text-[11px]">{t("noTracks")}</div>
            )}
          </div>
        </div>

        {/* Scrollable lane */}
        <div ref={laneRef} dir="ltr" className="cagi-scroll relative min-w-0 flex-1 overflow-auto">
          <div className="relative" style={{ width }}>
            {/* Ruler */}
            <div
              className="border-line bg-glass-raise-2 sticky top-0 z-10 touch-none select-none border-b"
              style={{ height: RULER_H }}
              onPointerDown={(e) => {
                e.preventDefault();
                onSeek(timeAtClientX(e.clientX));
                beginDrag({ kind: "playhead" });
              }}
            >
              {ticks.map((t) => (
                <div
                  key={t}
                  className="border-line/70 absolute top-0 h-full border-l"
                  style={{ left: timeToPx(t, pps, range) }}
                >
                  <span className="text-muted ml-1 text-[9px] tabular-nums">{format.tick(t)}</span>
                </div>
              ))}
            </div>

            {/* Track lanes */}
            <div>
              {tracks.map((tr) => {
                const isHeader = tr.kind === "header";
                return (
                  <div
                    key={tr.id}
                    style={{ height: ROW_H }}
                    className={cn(
                      "border-line/40 relative border-b",
                      isHeader ? "bg-glass-raise/60" : "hover:bg-glass-raise/40",
                      tr.muted && "opacity-50",
                    )}
                    onDoubleClick={(e) => {
                      if (isHeader || !onAddKey) return;
                      onAddKey(tr.id, timeAtClientX(e.clientX));
                    }}
                    title={isHeader ? undefined : t("addKeyHint")}
                  >
                    {/* gridlines */}
                    {ticks.map((t) => (
                      <span
                        key={t}
                        aria-hidden
                        className="border-line/25 absolute top-0 h-full border-l"
                        style={{ left: timeToPx(t, pps, range) }}
                      />
                    ))}
                    {!isHeader &&
                      (tr.keys ?? []).map((k) => (
                        <button
                          key={k.id}
                          type="button"
                          className="absolute top-1/2 z-[5] -translate-x-1/2 -translate-y-1/2 outline-none"
                          style={{ left: timeToPx(k.time, pps, range) }}
                          title={
                            k.value == null
                              ? t("keyHint", { at: format.format(k.time) })
                              : t("keyHintValued", {
                                  at: format.format(k.time),
                                  value: k.value,
                                })
                          }
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            if ((e.shiftKey || e.button === 2) && onDeleteKey) {
                              onDeleteKey(tr.id, k.id);
                              return;
                            }
                            beginDrag({ kind: "key", trackId: tr.id, keyId: k.id });
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            onDeleteKey?.(tr.id, k.id);
                          }}
                        >
                          {/* a small diamond keyframe marker */}
                          <span className="bg-accent ring-bg block h-2.5 w-2.5 rotate-45 rounded-[2px] ring-1" />
                        </button>
                      ))}
                  </div>
                );
              })}
            </div>

            {/* Playhead. `--accent`, not `--bad`: a playhead is a position, not an error state. */}
            <div
              className="bg-accent pointer-events-none absolute top-0 z-20 w-px"
              style={{ left: playheadX, height: "100%" }}
            >
              <span className="bg-accent absolute -left-[5px] -top-px block h-2.5 w-2.5 rounded-sm" />
            </div>
          </div>
        </div>
      </div>

      {/* THE shared bar. Scrubbing/looping/stepping/keyboard/readout all live in here, identically to
          every other editor; the ruler above is this timeline's own (zoomable, keyframe-bearing) rail,
          so the bar's compact one would be a second control saying the same thing. */}
      <TransportBar
        format={format}
        range={range}
        time={time}
        playing={playing}
        looping={looping}
        shortcuts={shortcuts}
        surface={surface}
        scrubber={false}
        onSeek={onSeek}
        onTogglePlay={() => onTogglePlay?.()}
        {...(onToggleLoop ? { onToggleLoop } : {})}
        {...(onStop ? { onStop } : {})}
        {...(onZoom ? { pixelsPerUnit: pps, onZoom } : {})}
        trailing={toolbarExtra}
      />
    </div>
  );
}
