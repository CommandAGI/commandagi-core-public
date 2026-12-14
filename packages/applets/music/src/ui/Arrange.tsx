"use client";

// The arrangement: a header per track at the left (colour, name, mute, solo, record arm, volume), its clips on a bar
// grid at the right, the ruler on top with the cycle range in its upper band. A MIDI clip is a midiClip node at its
// `start`; an audio clip is a sample node (a sound file by path) drawn as its waveform. A drag moves a clip (along its
// track, or to another track of its kind), a drag of its right edge sets its length, a drag of an audio clip's left
// edge trims its start; a double-click on an empty lane adds a one-bar clip. A drag of a header moves the track. The
// playhead follows the transport.

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@commandagi/ui";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { KitIcon, showShortcut } from "@commandagi/appkit-ui/studio/creative";
import {
  addClip,
  clipParams,
  moveClipToTrack,
  reorderTracks,
  sampleParams,
  secondsPerBeat,
  setClipParams,
  setMasterParams,
  setSampleParams,
  setTrackParams,
  type MasterParams,
  type MidiClipParams,
  type OpGraph,
  type SampleParams,
  type TrackView,
} from "@commandagi/app-music";
import type { KernelEngine, TransportState } from "./engine/KernelEngine";
import {
  ARRANGE_ROW_H,
  HEADER_W,
  RULER_H,
  TRACK_HUES,
  beatsPerBar,
  clipOfSelection,
  MINI_RANGE,
  OFF_GRID,
  formatDb,
  snap,
  trackColor,
  trackOf,
  type Mutate,
  type Selection,
  type SoundShape,
} from "./shared";
import { useTranslations } from "../messages";

/** The ruler's upper band, where the cycle range is drawn and set. */
const CYCLE_H = 9;

type Drag =
  | { kind: "move"; clipId: string; audio: boolean; x0: number; start0: number }
  | { kind: "length"; clipId: string; audio: boolean; x0: number; length0: number }
  | { kind: "trim"; clipId: string; x0: number; start0: number; length0: number; offset0: number };

type CycleDrag = { mode: "new" | "move" | "start" | "end"; x0: number; at0: number; start0: number; end0: number; moved: boolean };

export function Arrange({
  graph,
  tracks,
  master,
  sel,
  setSel,
  mutate,
  canEdit,
  transport,
  engine,
  pxPerBeat,
  grid: gridBeats,
  armed,
  sounds,
  onArm,
  onAddTrack,
  onOpenEditor,
  onZoom,
}: {
  graph: OpGraph;
  tracks: TrackView[];
  master: MasterParams;
  sel: Selection;
  setSel: (s: Selection) => void;
  mutate: Mutate;
  canEdit: boolean;
  transport: TransportState;
  engine: KernelEngine | null;
  pxPerBeat: number;
  /** The arrange tool's grid, in beats: what a clip drag and the playhead snap to. */
  grid: number;
  armed: string | null;
  /** The sound files the song's audio clips name, as drawn (by `src`), once they are read. */
  sounds: Record<string, SoundShape>;
  onArm: (trackId: string) => void;
  onAddTrack: () => void;
  onOpenEditor: () => void;
  onZoom?: (factor: number) => void;
}) {
  const t = useTranslations("editors.music.arrange");
  const bar = beatsPerBar(master.timeSig);
  const totalBeats = master.bars * bar;
  const width = totalBeats * pxPerBeat;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [cycleDrag, setCycleDrag] = useState<CycleDrag | null>(null);
  const reorder = useRef<{ trackId: string; y0: number; moving: boolean } | null>(null);
  const scrubbing = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  useTrackpadGestures(body, {
    onZoom(factor, cursor) {
      if (!onZoom) return;
      const el = body.current;
      const rect = el?.getBoundingClientRect();
      const offsetX = el && rect ? Math.max(0, cursor.clientX - rect.left - HEADER_W) : 0;
      const beatAtCursor = el ? (el.scrollLeft + offsetX) / pxPerBeat : 0;
      onZoom(factor);
      if (el) {
        const nextPpb = pxPerBeat * factor;
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, beatAtCursor * nextPpb - offsetX);
        });
      }
    },
  });
  const selectedTrack = trackOf(tracks, sel)?.trackId;
  const selectedClip = clipOfSelection(sel);
  const spb = secondsPerBeat(master.tempo, 0);

  const seekAt = (e: ReactPointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    engine?.seek(Math.max(0, Math.min(totalBeats, snap((e.clientX - rect.left) / pxPerBeat, gridBeats))));
  };

  /** The track whose row is under a page y, or null. */
  const rowAt = (clientY: number): TrackView | null => {
    const top = body.current?.getBoundingClientRect().top;
    if (top === undefined) return null;
    const i = Math.floor((clientY - top - RULER_H) / ARRANGE_ROW_H);
    return tracks[i] ?? null;
  };

  const beginClip = (clipId: string, audio: boolean, kind: Drag["kind"], e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation();
    setSel({ kind: "clip", id: clipId });
    if (!canEdit || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (audio) {
      const p = sampleParams(graph, clipId);
      if (!p) return;
      if (kind === "trim") setDrag({ kind, clipId, x0: e.clientX, start0: p.start, length0: p.length, offset0: p.offsetSeconds ?? 0 });
      else if (kind === "length") setDrag({ kind, clipId, audio, x0: e.clientX, length0: p.length });
      else setDrag({ kind: "move", clipId, audio, x0: e.clientX, start0: p.start });
      return;
    }
    const p = clipParams(graph, clipId);
    if (kind === "length") setDrag({ kind, clipId, audio, x0: e.clientX, length0: p?.length ?? bar });
    else setDrag({ kind: "move", clipId, audio, x0: e.clientX, start0: p?.start ?? 0 });
  };
  const moveClip = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return;
    const delta = (e.clientX - drag.x0) / pxPerBeat;
    // Alt moves off the grid, as in every DAW.
    const grid = e.altKey ? OFF_GRID : gridBeats;
    const set = (patch: Partial<MidiClipParams & SampleParams>) =>
      mutate((g) => (g.nodes[drag.clipId]?.type === "sample" ? setSampleParams(g, drag.clipId, patch) : setClipParams(g, drag.clipId, patch)));
    if (drag.kind === "move") {
      const start = Math.max(0, snap(drag.start0 + delta, grid));
      const to = rowAt(e.clientY);
      const from = tracks.find((tv) => tv.clipIds.includes(drag.clipId) || tv.audioClipIds.includes(drag.clipId));
      // A clip goes to another track of its kind: a MIDI clip to an instrument, an audio clip to an audio track.
      const fits = to && to.trackId !== from?.trackId && (drag.audio ? !!to.playerId : !!to.instrumentId);
      mutate((g) => {
        const moved = fits ? moveClipToTrack(g, drag.clipId, to.trackId) : g;
        return moved.nodes[drag.clipId]?.type === "sample" ? setSampleParams(moved, drag.clipId, { start }) : setClipParams(moved, drag.clipId, { start });
      });
    } else if (drag.kind === "length") {
      set({ length: Math.max(grid, snap(drag.length0 + delta, grid)) });
    } else {
      // The left edge of an audio clip: it starts later (or earlier) in the song and in its file by the same time.
      const d = Math.min(drag.length0 - grid, Math.max(-drag.start0, -drag.offset0 / spb, snap(delta, grid)));
      set({ start: drag.start0 + d, length: drag.length0 - d, offsetSeconds: Math.max(0, drag.offset0 + d * spb) });
    }
  };

  const addClipAt = (track: TrackView, e: React.MouseEvent<HTMLElement>) => {
    if (!canEdit || !track.instrumentId || (e.target as HTMLElement).closest("[data-clip]")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const start = Math.max(0, Math.floor((e.clientX - rect.left) / pxPerBeat / bar) * bar);
    mutate((g) => {
      const { graph: g2, clipId } = addClip(g, track.trackId, {
        start,
        length: bar,
        name: `${track.track.name} ${track.clipIds.length + 1}`,
      });
      if (clipId) queueMicrotask(() => setSel({ kind: "clip", id: clipId }));
      return g2;
    });
  };

  // ── the cycle range, in the ruler's upper band: drag across to set it, drag it or its edges to change it, click
  // to turn cycle on or off ──
  const cycle = master.cycle;
  const beatAt = (e: ReactPointerEvent<HTMLElement>) => (e.clientX - e.currentTarget.getBoundingClientRect().left) / pxPerBeat;
  const cycleGrid = (e: { altKey: boolean }) => (e.altKey ? 1 : bar);
  const onCycleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = beatAt(e);
    const edge = 6 / pxPerBeat;
    const mode: CycleDrag["mode"] = !cycle || at < cycle.start - edge || at > cycle.end + edge ? "new" : Math.abs(at - cycle.start) <= edge ? "start" : Math.abs(at - cycle.end) <= edge ? "end" : "move";
    setCycleDrag({ mode, x0: e.clientX, at0: at, start0: cycle?.start ?? 0, end0: cycle?.end ?? 0, moved: false });
  };
  const onCycleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = cycleDrag;
    if (!d || !canEdit) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 4) return;
    const g = cycleGrid(e);
    const at = Math.max(0, beatAt(e));
    let range: { start: number; end: number };
    if (d.mode === "new") {
      const a = snap(d.at0, g), b = snap(at, g);
      range = { start: Math.min(a, b), end: Math.max(a, b) };
    } else if (d.mode === "move") {
      const shift = Math.max(-d.start0, snap(at - d.at0, g));
      range = { start: d.start0 + shift, end: d.end0 + shift };
    } else if (d.mode === "start") range = { start: Math.min(snap(at, g), d.end0 - g), end: d.end0 };
    else range = { start: d.start0, end: Math.max(snap(at, g), d.start0 + g) };
    if (!d.moved) setCycleDrag({ ...d, moved: true });
    if (range.end > range.start) {
      mutate((gr) => setMasterParams(gr, { cycle: range }));
      // Setting a range turns cycle on, as in Logic.
      if (!transport.loop) engine?.setLoop(true);
    }
  };
  const onCycleUp = () => {
    // A click (no drag) turns cycle on or off.
    if (cycleDrag && !cycleDrag.moved) engine?.setLoop(!transport.loop);
    setCycleDrag(null);
  };

  // ── a drag of a track header moves the track ──
  const onHeaderDown = (trackId: string, e: ReactPointerEvent<HTMLDivElement>) => {
    setSel({ kind: "track", id: trackId });
    if (!canEdit || e.button !== 0 || (e.target as HTMLElement).closest("button,input,[role=menu]")) return;
    reorder.current = { trackId, y0: e.clientY, moving: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHeaderMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = reorder.current;
    if (!r) return;
    if (!r.moving && Math.abs(e.clientY - r.y0) < 5) return;
    r.moving = true;
    const top = body.current?.getBoundingClientRect().top ?? 0;
    const to = Math.max(0, Math.min(tracks.length - 1, Math.floor((e.clientY - top - RULER_H) / ARRANGE_ROW_H)));
    const order = tracks.map((tv) => tv.trackId);
    const from = order.indexOf(r.trackId);
    if (from < 0 || from === to) return;
    order.splice(from, 1);
    order.splice(to, 0, r.trackId);
    mutate((g) => reorderTracks(g, order));
  };
  const onHeaderUp = () => (reorder.current = null);

  const bars = Array.from({ length: master.bars }, (_, i) => i);
  const grid = `repeating-linear-gradient(to right, var(--line-strong) 0 1px, transparent 1px ${bar * pxPerBeat}px), repeating-linear-gradient(to right, color-mix(in srgb, var(--line) 55%, transparent) 0 1px, transparent 1px ${pxPerBeat}px)`;

  return (
    // Time runs left to right in every language: bars, clips and the playhead are placed in x.
    <div
      data-arrange=""
      dir="ltr"
      className="bg-canvas relative h-full min-h-0 overflow-auto"
      // The header column's panel reaches the foot of the pane, under the last track too.
      style={{ backgroundImage: `linear-gradient(to right, var(--panel) 0 ${HEADER_W - 1}px, var(--line) ${HEADER_W - 1}px ${HEADER_W}px, transparent ${HEADER_W}px)` }}
    >
      <div ref={body} className="relative" style={{ width: HEADER_W + width, minHeight: "100%" }}>
        {/* ruler */}
        <div data-ruler="" className="bg-panel border-line sticky top-0 z-20 flex border-b" style={{ height: RULER_H }}>
          <div className="bg-panel border-line sticky left-0 z-10 flex shrink-0 items-center justify-end border-r px-1.5" style={{ width: HEADER_W }}>
            {canEdit && (
              <button
                type="button"
                aria-label={t("addTrack")}
                title={`${t("addTrack")} (${showShortcut("Mod+Shift+T")})`}
                onClick={onAddTrack}
                className="text-text-soft hover:text-text hover:bg-panel-2 grid h-5 w-5 place-items-center rounded-sm"
              >
                <KitIcon.Plus size={12} />
              </button>
            )}
          </div>
          <div className="relative shrink-0" style={{ width }}>
            <div
              data-cycle-band=""
              role="group"
              aria-label={t("cycle")}
              className="absolute inset-x-0 top-0 cursor-pointer"
              style={{ height: CYCLE_H }}
              onPointerDown={onCycleDown}
              onPointerMove={onCycleMove}
              onPointerUp={onCycleUp}
            >
              {cycle && (
                <span
                  data-cycle={`${cycle.start}-${cycle.end}`}
                  aria-label={t("cycleRange", { start: cycle.start / bar + 1, end: cycle.end / bar + 1 })}
                  className={cn("absolute bottom-[2px] top-[1px] rounded-[2px]", transport.loop ? "bg-accent" : "bg-line-strong")}
                  style={{ left: cycle.start * pxPerBeat, width: (cycle.end - cycle.start) * pxPerBeat }}
                />
              )}
            </div>
            <div
              role="slider"
              aria-label={t("playhead")}
              aria-valuemin={0}
              aria-valuemax={totalBeats}
              aria-valuenow={transport.positionBeats}
              tabIndex={-1}
              className="absolute inset-x-0 bottom-0 cursor-text"
              style={{ top: CYCLE_H }}
              onPointerDown={(e) => {
                scrubbing.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                seekAt(e);
              }}
              onPointerMove={(e) => scrubbing.current && seekAt(e)}
              onPointerUp={() => (scrubbing.current = false)}
            >
              {bars.map((i) => (
                <span
                  key={i}
                  className="text-muted border-line absolute bottom-0 top-0 select-none border-l pl-1 font-mono text-[10px] leading-[14px] tabular-nums"
                  style={{ left: i * bar * pxPerBeat }}
                >
                  {i + 1}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* tracks */}
        {tracks.map((track) => (
          <div key={track.trackId} className="border-line flex border-b" style={{ height: ARRANGE_ROW_H }}>
            <TrackHeader
              track={track}
              selected={track.trackId === selectedTrack}
              armed={armed === track.trackId}
              canEdit={canEdit}
              mutate={mutate}
              onPointerDown={(e) => onHeaderDown(track.trackId, e)}
              onPointerMove={onHeaderMove}
              onPointerUp={onHeaderUp}
              onArm={() => onArm(track.trackId)}
            />
            <div
              data-track={track.trackId}
              className={cn("relative shrink-0", track.trackId === selectedTrack && "bg-panel")}
              style={{ width, backgroundImage: grid }}
              onPointerDown={() => setSel({ kind: "track", id: track.trackId })}
              onDoubleClick={(e) => addClipAt(track, e)}
            >
              {track.clipIds.map((clipId) => {
                const p = clipParams(graph, clipId);
                if (!p) return null;
                return (
                  <Clip
                    key={clipId}
                    id={clipId}
                    name={p.name}
                    start={p.start}
                    length={p.length}
                    pxPerBeat={pxPerBeat}
                    colorIndex={track.track.colorIndex}
                    selected={selectedClip === clipId}
                    canEdit={canEdit}
                    onDown={(kind, e) => beginClip(clipId, false, kind, e)}
                    onMove={moveClip}
                    onUp={() => setDrag(null)}
                    onOpen={() => {
                      setSel({ kind: "clip", id: clipId });
                      onOpenEditor();
                    }}
                  >
                    <ClipNotes p={p} color={trackColor(track.track.colorIndex, 0.95)} />
                  </Clip>
                );
              })}
              {track.audioClipIds.map((clipId) => {
                const p = sampleParams(graph, clipId);
                if (!p) return null;
                const shape = p.src ? sounds[p.src] : undefined;
                return (
                  <Clip
                    key={clipId}
                    id={clipId}
                    name={p.name}
                    start={p.start}
                    length={p.length}
                    pxPerBeat={pxPerBeat}
                    colorIndex={track.track.colorIndex}
                    selected={selectedClip === clipId}
                    canEdit={canEdit}
                    audio
                    onDown={(kind, e) => beginClip(clipId, true, kind, e)}
                    onMove={moveClip}
                    onUp={() => setDrag(null)}
                    onOpen={() => setSel({ kind: "clip", id: clipId })}
                  >
                    {shape && <Waveform shape={shape} clip={p} spb={spb} width={Math.max(8, p.length * pxPerBeat)} color={trackColor(track.track.colorIndex, 0.95)} />}
                  </Clip>
                );
              })}
            </div>
          </div>
        ))}

        {!tracks.length && (
          <div className="flex" style={{ height: ARRANGE_ROW_H }}>
            <div className="bg-panel border-line sticky left-0 flex shrink-0 items-center border-r px-3" style={{ width: HEADER_W }}>
              {canEdit && (
                <button type="button" onClick={onAddTrack} className="text-text-soft hover:text-text inline-flex items-center gap-1.5 text-[11.5px]">
                  <KitIcon.Plus size={12} />
                  {t("addTrack")}
                </button>
              )}
            </div>
          </div>
        )}

        {/* the cycle range's edges over the lanes, faint, while cycle is on */}
        {cycle && transport.loop && (
          <span
            aria-hidden
            className="border-accent pointer-events-none absolute bottom-0 z-[1] border-x opacity-40"
            style={{ top: RULER_H, left: HEADER_W + cycle.start * pxPerBeat, width: (cycle.end - cycle.start) * pxPerBeat }}
          />
        )}

        {/* playhead */}
        <span
          aria-hidden
          className="bg-accent pointer-events-none absolute bottom-0 top-0 z-10 w-px"
          style={{ left: HEADER_W + transport.positionBeats * pxPerBeat }}
        />
      </div>
    </div>
  );
}

/** A clip on a lane: its name, its content (notes or a waveform), a right edge for its length, and on an audio clip a
 *  left edge that trims its start. */
function Clip({
  id,
  name,
  start,
  length,
  pxPerBeat,
  colorIndex,
  selected,
  canEdit,
  audio,
  onDown,
  onMove,
  onUp,
  onOpen,
  children,
}: {
  id: string;
  name: string;
  start: number;
  length: number;
  pxPerBeat: number;
  colorIndex: number;
  selected: boolean;
  canEdit: boolean;
  audio?: boolean;
  onDown: (kind: Drag["kind"], e: ReactPointerEvent<HTMLElement>) => void;
  onMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onUp: () => void;
  onOpen: () => void;
  children?: React.ReactNode;
}) {
  const t = useTranslations("editors.music.arrange");
  return (
    <div
      data-clip={id}
      data-audio-clip={audio ? id : undefined}
      aria-label={name}
      aria-selected={selected}
      onPointerDown={(e) => onDown("move", e)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      className={cn("absolute overflow-hidden rounded-[3px]", canEdit && "cursor-grab active:cursor-grabbing", selected && "ring-text-strong ring-1")}
      style={{
        left: start * pxPerBeat,
        width: Math.max(8, length * pxPerBeat),
        top: 3,
        bottom: 3,
        background: trackColor(colorIndex, selected ? 0.34 : 0.22),
        boxShadow: `inset 0 0 0 1px ${trackColor(colorIndex, 0.55)}`,
      }}
    >
      <div className="text-text-strong pointer-events-none truncate px-1.5 pt-0.5 text-[10.5px] font-medium">{name}</div>
      {children}
      {canEdit && audio && (
        <span
          role="separator"
          aria-label={t("trimStart")}
          onPointerDown={(e) => onDown("trim", e)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize"
        />
      )}
      {canEdit && (
        <span
          role="separator"
          aria-label={t("clipEnd")}
          onPointerDown={(e) => onDown("length", e)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize"
        />
      )}
    </div>
  );
}

/** The part of the sound file an audio clip plays, as its waveform: from `in` for the clip's length (looped when the
 *  clip loops), at the gain it plays at. */
function Waveform({ shape, clip, spb, width, color }: { shape: SoundShape; clip: SampleParams; spb: number; width: number; color: string }) {
  const cols = Math.max(1, Math.round(width));
  const n = shape.peaks.length / 2;
  const gain = Math.min(2, clip.gain ?? 1);
  const offset = clip.offsetSeconds ?? 0;
  const seconds = clip.length * spb;
  let d = "";
  for (let x = 0; x < cols; x++) {
    let t = offset + (x / cols) * seconds;
    if (clip.loop && shape.duration > offset) t = offset + ((t - offset) % (shape.duration - offset));
    if (t >= shape.duration) break;
    const i = Math.min(n - 1, Math.floor((t / shape.duration) * n));
    const lo = shape.peaks[i * 2]! * gain, hi = shape.peaks[i * 2 + 1]! * gain;
    d += `M${x + 0.5} ${50 - Math.min(1, hi) * 50}V${50 - Math.max(-1, lo) * 50 + 0.5}`;
  }
  return (
    <svg data-waveform="" aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0.5 top-4" width={cols} height="100%" viewBox={`0 0 ${cols} 100`} preserveAspectRatio="none">
      <path d={d} stroke={color} strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />
    </svg>
  );
}

function TrackHeader({
  track,
  selected,
  armed,
  canEdit,
  mutate,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onArm,
}: {
  track: TrackView;
  selected: boolean;
  armed: boolean;
  canEdit: boolean;
  mutate: Mutate;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  onArm: () => void;
}) {
  const t = useTranslations("editors.music.arrange");
  const [renaming, setRenaming] = useState(false);
  const [colours, setColours] = useState(false);
  const tr = track.track;
  const set = (patch: Parameters<typeof setTrackParams>[2]) => mutate((g) => setTrackParams(g, track.trackId, patch));
  return (
    <div
      data-track-header={tr.name}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      className={cn(
        "border-line sticky left-0 z-[5] flex shrink-0 select-none flex-col justify-center gap-1 border-r pl-3 pr-2",
        selected ? "bg-panel-2" : "bg-panel",
      )}
      style={{ width: HEADER_W }}
    >
      <button
        type="button"
        aria-label={t("colour")}
        title={t("colour")}
        disabled={!canEdit}
        onClick={() => setColours((v) => !v)}
        className="absolute inset-y-0 left-0 w-1.5"
        style={{ background: trackColor(tr.colorIndex) }}
      />
      {colours && (
        <div role="menu" className="border-line bg-panel absolute left-2 top-2 z-30 flex gap-1 rounded-sm border p-1 shadow-lg" onMouseLeave={() => setColours(false)}>
          {TRACK_HUES.map((hue, i) => (
            <button
              key={hue}
              type="button"
              role="menuitemradio"
              aria-checked={tr.colorIndex % TRACK_HUES.length === i}
              aria-label={t(`hues.${hue}`)}
              title={t(`hues.${hue}`)}
              onClick={() => {
                set({ colorIndex: i });
                setColours(false);
              }}
              className={cn("h-4 w-4 rounded-sm", tr.colorIndex % TRACK_HUES.length === i && "ring-text-strong ring-1")}
              style={{ background: trackColor(i) }}
            />
          ))}
        </div>
      )}
      <div className="flex min-w-0 items-center gap-1">
        {renaming ? (
          <input
            autoFocus
            defaultValue={tr.name}
            aria-label={t("trackName")}
            onBlur={(e) => {
              setRenaming(false);
              if (e.currentTarget.value.trim() && e.currentTarget.value !== tr.name) set({ name: e.currentTarget.value.trim() });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenaming(false);
            }}
            className="border-accent text-text-strong h-5 min-w-0 flex-1 rounded-sm border bg-transparent px-1 text-[12px] outline-none"
          />
        ) : (
          <span
            className={cn("text-text-strong min-w-0 flex-1 truncate text-[12px] font-medium", canEdit && "cursor-grab")}
            title={t("renameHint")}
            onDoubleClick={() => canEdit && setRenaming(true)}
          >
            {tr.name}
          </span>
        )}
        <Toggle label="M" name={t("mute")} on={tr.mute} disabled={!canEdit} onClick={() => set({ mute: !tr.mute })} />
        <Toggle label="S" name={t("solo")} on={tr.solo} disabled={!canEdit} onClick={() => set({ solo: !tr.solo })} />
        {canEdit && track.instrumentId && (
          <button
            type="button"
            aria-label={t("arm")}
            aria-pressed={armed}
            title={t("arm")}
            onClick={onArm}
            onPointerDown={(e) => e.stopPropagation()}
            className={cn("grid h-[18px] w-[18px] place-items-center rounded-sm", armed ? "text-bad bg-panel" : "text-muted hover:text-text")}
          >
            <svg viewBox="0 0 16 16" className="h-2.5 w-2.5" aria-hidden>
              <circle cx="8" cy="8" r="6" fill={armed ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
        )}
      </div>
      <label className="flex items-center gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
        <span className="sr-only">{t("volume")}</span>
        <input
          type="range"
          min={-60}
          max={6}
          step={0.5}
          value={tr.volumeDb}
          disabled={!canEdit}
          onChange={(e) => set({ volumeDb: Number(e.target.value) })}
          onDoubleClick={() => set({ volumeDb: 0 })}
          title={t("volume")}
          className={`${MINI_RANGE} min-w-0 flex-1`}
        />
        <span className="text-muted w-9 text-right font-mono text-[10px] tabular-nums">{formatDb(tr.volumeDb)}</span>
      </label>
    </div>
  );
}

function Toggle({ label, name, on, onClick, disabled }: { label: string; name: string; on: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={on}
      title={name}
      disabled={disabled}
      onClick={onClick}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        "grid h-[18px] w-[18px] place-items-center rounded-sm text-[10px] font-semibold",
        on ? (label === "M" ? "bg-warn text-canvas" : "bg-accent text-accent-on") : "text-muted hover:text-text border-line border",
      )}
    >
      {label}
    </button>
  );
}

/** The clip's notes in small, so a clip reads as its content. */
function ClipNotes({ p, color }: { p: MidiClipParams; color: string }) {
  const notes = p.notes ?? [];
  if (!notes.length) return null;
  const pitches = notes.map((n) => n.pitch);
  const lo = Math.min(...pitches);
  const span = Math.max(1, Math.max(...pitches) - lo);
  const len = Math.max(0.25, p.length);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-1 top-4">
      {notes.map((n) => (
        <span
          key={n.id}
          className="absolute rounded-[1px]"
          style={{
            left: `${(n.start / len) * 100}%`,
            width: `${Math.max(1, (n.dur / len) * 100)}%`,
            bottom: `${((n.pitch - lo) / span) * 80}%`,
            height: 2,
            background: color,
          }}
        />
      ))}
    </div>
  );
}
