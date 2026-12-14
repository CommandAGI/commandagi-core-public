"use client";

// The piano roll of one clip, under the arrangement (Ableton's detail view, Logic's editor): the keys at the left, the
// notes on a beat grid, the velocity lane under it. A click on the grid draws a note (drag to set its length), a drag
// moves a note, a drag of its right edge resizes it. In the velocity lane a drag up or down sets one note's velocity;
// a drag across draws a line, and the notes under it take its velocities. Each gesture edits the clip node's `notes`
// (addNote, updateNote, setClipNotes). The note tool's options (its grid and the velocity of a drawn note) are in the
// header's options strip, settings.json keys `music.tools.note.*` (operations.ts NOTE_TOOL).

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { KitIcon, OptionsSeparator } from "@commandagi/appkit-ui/studio/creative";
import { ToolOptionsBar, useToolOptions } from "@commandagi/appkit-ui/operations";
import { addNote, clipParams, setClipNotes, updateNote, GRID_BEATS, type MasterParams, type Note, type OpGraph, type TrackView } from "@commandagi/app-music";
import { NOTE_TOOL } from "../operations";
import type { KernelEngine, TransportState } from "./engine/KernelEngine";
import {
  OFF_GRID,
  PIANO_KEY_H,
  PIANO_PX_PER_BEAT,
  PITCH_MAX,
  PITCH_MIN,
  beatsPerBar,
  isBlackKey,
  noteName,
  trackColor,
  type Mutate,
  type Selection,
} from "./shared";
import { useTranslations } from "../messages";

type Drag =
  | { mode: "move"; id: string; x0: number; y0: number; start0: number; pitch0: number; lastPitch: number }
  | { mode: "resize"; id: string; x0: number; dur0: number }
  | { mode: "vel"; id: string; x0: number; vel0: number; line: boolean; notes0: Note[] };

const KEYS_W = 48;

export function PianoRoll({
  graph,
  clipId,
  track,
  sel,
  setSel,
  mutate,
  engine,
  transport,
  master,
  canEdit,
  onClose,
  actions,
}: {
  graph: OpGraph;
  clipId: string;
  track: TrackView;
  sel: Selection;
  setSel: (s: Selection) => void;
  mutate: Mutate;
  engine: KernelEngine | null;
  transport: TransportState;
  master: MasterParams;
  canEdit: boolean;
  onClose: () => void;
  /** The clip's operations (Quantize, Transpose), after the note tool's options. */
  actions?: ReactNode;
}) {
  const t = useTranslations("editors.music.pianoRoll");
  const [noteTool, setNoteTool] = useToolOptions(NOTE_TOOL);
  const step = (e: { altKey: boolean }) => (e.altKey ? OFF_GRID : GRID_BEATS[noteTool.grid]);
  const clip = clipParams(graph, clipId);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [pxPerBeat, setPxPerBeat] = useState(PIANO_PX_PER_BEAT);
  // A drawn note takes the length of the last one drawn or resized (Logic, Ableton).
  const lastLength = useRef(0.5);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);

  useTrackpadGestures(scrollRef, {
    onZoom(factor, cursor) {
      const el = scrollRef.current;
      const rect = el?.getBoundingClientRect();
      const offsetX = el && rect ? Math.max(0, cursor.clientX - rect.left - KEYS_W) : 0;
      const beatAtCursor = el ? (el.scrollLeft + offsetX) / pxPerBeat : 0;
      const next = Math.max(16, Math.min(320, pxPerBeat * factor));
      if (next === pxPerBeat) return;
      setPxPerBeat(next);
      if (el) {
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, beatAtCursor * next - offsetX);
        });
      }
    },
  });
  const selectedNote = sel?.kind === "note" && sel.clipId === clipId ? sel.id : null;
  const color = (a: number) => trackColor(track.track.colorIndex, a);

  const pitches = useMemo(() => {
    const arr: number[] = [];
    for (let p = PITCH_MAX; p >= PITCH_MIN; p--) arr.push(p);
    return arr;
  }, []);

  // Middle C in view when the clip opens.
  useEffect(() => {
    const notes = clipParams(graph, clipId)?.notes ?? [];
    const mid = notes.length ? notes.reduce((s, n) => s + n.pitch, 0) / notes.length : 66;
    if (scrollRef.current) scrollRef.current.scrollTop = Math.max(0, (PITCH_MAX - mid) * PIANO_KEY_H - scrollRef.current.clientHeight / 2);
    // Only when another clip opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId]);

  if (!clip) return null;
  const notes = clip.notes ?? [];
  const bar = beatsPerBar(master.timeSig);
  const contentBeats = Math.max(bar * 4, Math.ceil(clip.length / bar) * bar, Math.ceil(notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0) / bar) * bar, bar);
  const gridWidth = contentBeats * pxPerBeat;
  const gridHeight = pitches.length * PIANO_KEY_H;

  const audition = (pitch: number) => {
    if (track.instrument) engine?.audition({ part: track.trackId }, pitch);
  };
  const beatAt = (clientX: number, grid: number, floor = false) => {
    const x = (clientX - gridRef.current!.getBoundingClientRect().left) / pxPerBeat;
    return Math.max(0, (floor ? Math.floor(x / grid) : Math.round(x / grid)) * grid);
  };
  const pitchAt = (clientY: number) =>
    Math.max(PITCH_MIN, Math.min(PITCH_MAX, PITCH_MAX - Math.floor((clientY - gridRef.current!.getBoundingClientRect().top) / PIANO_KEY_H)));
  const select = (id: string) => setSel({ kind: "note", clipId, id });

  const onGridDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-note]");
    const note = el ? notes.find((n) => n.id === el.dataset.note) : undefined;
    if (note) {
      select(note.id);
      if (!canEdit) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const edge = el!.getBoundingClientRect().right - e.clientX < 6;
      setDrag(
        edge
          ? { mode: "resize", id: note.id, x0: e.clientX, dur0: note.dur }
          : { mode: "move", id: note.id, x0: e.clientX, y0: e.clientY, start0: note.start, pitch0: note.pitch, lastPitch: note.pitch },
      );
      return;
    }
    if (!canEdit) return setSel({ kind: "clip", id: clipId });
    const start = beatAt(e.clientX, step(e), true);
    const pitch = pitchAt(e.clientY);
    const dur = lastLength.current;
    audition(pitch);
    e.currentTarget.setPointerCapture(e.pointerId);
    mutate((g) => {
      const { graph: g2, noteId } = addNote(g, clipId, { pitch, start, dur, vel: noteTool.velocity });
      if (noteId)
        queueMicrotask(() => {
          select(noteId);
          setDrag({ mode: "resize", id: noteId, x0: e.clientX, dur0: dur });
        });
      return g2;
    });
  };

  const onGridMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    if (drag.mode === "move") {
      const dBeat = (e.clientX - drag.x0) / pxPerBeat;
      const g = step(e);
      const start = Math.max(0, Math.round((drag.start0 + dBeat) / g) * g);
      const pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, drag.pitch0 + Math.round((drag.y0 - e.clientY) / PIANO_KEY_H)));
      if (pitch !== drag.lastPitch) {
        audition(pitch);
        setDrag({ ...drag, lastPitch: pitch });
      }
      mutate((gr) => updateNote(gr, clipId, drag.id, { start, pitch }));
    } else if (drag.mode === "resize") {
      const g = step(e);
      const dur = Math.max(g, Math.round((drag.dur0 + (e.clientX - drag.x0) / pxPerBeat) / g) * g);
      lastLength.current = dur;
      mutate((gr) => updateNote(gr, clipId, drag.id, { dur }));
    }
  };

  const velAt = (clientY: number) => {
    const rect = laneRef.current!.getBoundingClientRect();
    return Math.round(Math.max(0.05, Math.min(1, 1 - (clientY - rect.top) / rect.height)) * 100) / 100;
  };
  const laneBeat = (clientX: number) => (clientX - laneRef.current!.getBoundingClientRect().left + scrollLeft) / pxPerBeat;
  const onLaneMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag?.mode !== "vel") return;
    const line = drag.line || Math.abs(e.clientX - drag.x0) > 6;
    if (!line) return void mutate((g) => updateNote(g, clipId, drag.id, { vel: velAt(e.clientY) }));
    if (!drag.line) setDrag({ ...drag, line: true });
    // The line from where the drag started to the pointer: each note whose onset is under it takes its height there.
    const a = laneBeat(drag.x0), b = laneBeat(e.clientX), va = drag.vel0, vb = velAt(e.clientY);
    // A note's bar is a few pixels wide: one the line starts or ends on counts.
    const reach = 6 / pxPerBeat;
    const lo = Math.min(a, b) - reach, hi = Math.max(a, b) + reach;
    const next = drag.notes0.map((n) =>
      n.start >= lo && n.start <= hi ? { ...n, vel: Math.round(Math.max(0.05, Math.min(1, a === b ? vb : va + ((vb - va) * (n.start - a)) / (b - a))) * 100) / 100 } : n,
    );
    mutate((g) => setClipNotes(g, clipId, next));
  };
  const onLaneDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !notes.length) return;
    const x = (e.clientX - laneRef.current!.getBoundingClientRect().left + scrollLeft) / pxPerBeat;
    // The selected note when the pointer is over it, else the nearest onset.
    const under = notes.filter((n) => x >= n.start - 0.1 && x <= n.start + n.dur);
    const pick: Note =
      under.find((n) => n.id === selectedNote) ?? under[0] ?? notes.reduce((a, b) => (Math.abs(b.start - x) < Math.abs(a.start - x) ? b : a));
    select(pick.id);
    if (!canEdit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const vel0 = velAt(e.clientY);
    setDrag({ mode: "vel", id: pick.id, x0: e.clientX, vel0, line: false, notes0: notes });
    mutate((g) => updateNote(g, clipId, pick.id, { vel: vel0 }));
  };

  const playhead = transport.positionBeats - clip.start;
  const beats = Array.from({ length: contentBeats }, (_, b) => b);

  return (
    <div data-piano-roll="" className="bg-canvas flex h-full min-h-0 flex-col">
      <div className="border-line bg-panel flex h-8 shrink-0 items-center gap-2 border-b pl-2 pr-1 text-[11.5px]">
        <span className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: color(1) }} />
        <span className="text-text-strong shrink-0 font-medium">{clip.name}</span>
        <span className="text-muted shrink-0">{track.track.name}</span>
        {canEdit ? (
          <ToolOptionsBar tool={NOTE_TOOL} value={noteTool} onChange={setNoteTool}>
            {actions && (
              <>
                <OptionsSeparator />
                {actions}
              </>
            )}
          </ToolOptionsBar>
        ) : (
          <span className="flex-1" />
        )}
        <button type="button" aria-label={t("close")} title={t("close")} onClick={onClose} className="text-muted hover:text-text grid h-5 w-5 place-items-center rounded-sm">
          <KitIcon.X size={12} />
        </button>
      </div>

      {/* bar and beat ruler, scrolled with the grid; time runs left to right in every language */}
      <div dir="ltr" className="border-line bg-panel relative h-5 shrink-0 overflow-hidden border-b">
        <div className="absolute inset-y-0" style={{ left: KEYS_W - scrollLeft, width: gridWidth }}>
          {beats
            .filter((b) => b % bar === 0)
            .map((b) => (
              <span key={b} className="text-muted border-line absolute inset-y-0 border-l pl-1 font-mono text-[10px] leading-5 tabular-nums" style={{ left: b * pxPerBeat }}>
                {Math.floor((clip.start + b) / bar) + 1}
              </span>
            ))}
        </div>
      </div>

      <div ref={scrollRef} dir="ltr" className="flex min-h-0 flex-1 overflow-auto" onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}>
        <div className="bg-panel border-line sticky left-0 z-20 shrink-0 border-r" style={{ width: KEYS_W, height: gridHeight }}>
          {pitches.map((p) => (
            <div
              key={p}
              onPointerDown={() => audition(p)}
              style={{ height: PIANO_KEY_H }}
              className={cn(
                "flex cursor-pointer items-center justify-end pr-1 font-mono text-[9px] tabular-nums",
                isBlackKey(p) ? "bg-canvas text-muted" : "bg-panel-3 text-text-soft",
                (p % 12 === 0 || p % 12 === 5) && "border-line border-b",
              )}
            >
              {p % 12 === 0 ? noteName(p) : ""}
            </div>
          ))}
        </div>

        <div
          ref={gridRef}
          data-note-grid=""
          onPointerDown={onGridDown}
          onPointerMove={onGridMove}
          onPointerUp={() => setDrag(null)}
          className={cn("relative shrink-0", canEdit && "cursor-crosshair")}
          style={{ width: gridWidth, height: gridHeight }}
        >
          {pitches.map((p, i) =>
            isBlackKey(p) || p % 12 === 0 ? (
              <span
                key={p}
                className={cn("pointer-events-none absolute inset-x-0", isBlackKey(p) ? "bg-panel" : "border-line border-b")}
                style={{ top: i * PIANO_KEY_H, height: PIANO_KEY_H }}
              />
            ) : null,
          )}
          {beats.map((b) => (
            <span
              key={b}
              className="pointer-events-none absolute top-0 h-full w-px"
              style={{ left: b * pxPerBeat, background: b % bar === 0 ? "var(--line-strong)" : "var(--line)" }}
            />
          ))}
          {clip.length < contentBeats && (
            <span className="bg-panel pointer-events-none absolute top-0 h-full opacity-60" style={{ left: clip.length * pxPerBeat, width: (contentBeats - clip.length) * pxPerBeat }} />
          )}
          {notes.map((n) => {
            const on = selectedNote === n.id;
            return (
              <div
                key={n.id}
                data-note={n.id}
                aria-label={`${noteName(n.pitch)} ${t("velocityValue", { value: Math.round(n.vel * 127) })}`}
                aria-selected={on}
                className={cn("absolute rounded-[2px]", canEdit && "cursor-grab", on && "ring-text-strong ring-1")}
                style={{
                  left: n.start * pxPerBeat,
                  width: Math.max(6, n.dur * pxPerBeat - 1),
                  top: (PITCH_MAX - n.pitch) * PIANO_KEY_H + 1,
                  height: PIANO_KEY_H - 2,
                  background: color(0.45 + 0.55 * n.vel),
                }}
              >
                {canEdit && <span aria-hidden className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" />}
              </div>
            );
          })}
          {playhead >= 0 && playhead <= contentBeats && (
            <span className="bg-accent pointer-events-none absolute top-0 z-10 h-full w-px" style={{ left: playhead * pxPerBeat }} />
          )}
        </div>
      </div>

      {/* velocity lane */}
      <div className="border-line bg-panel flex h-16 shrink-0 border-t">
        <div className="border-line text-muted flex shrink-0 items-start justify-end border-r p-1 text-[10px]" style={{ width: KEYS_W }}>
          {t("velocity")}
        </div>
        <div
          ref={laneRef}
          data-velocity-lane=""
          role="group"
          aria-label={t("velocity")}
          className={cn("relative min-w-0 flex-1 overflow-hidden", canEdit && "cursor-ns-resize")}
          onPointerDown={onLaneDown}
          onPointerMove={onLaneMove}
          onPointerUp={() => setDrag(null)}
        >
          {notes.map((n) => (
            <span
              key={n.id}
              data-velocity={n.id}
              title={t("velocityValue", { value: Math.round(n.vel * 127) })}
              className="absolute bottom-0 w-[3px]"
              style={{ left: n.start * pxPerBeat - scrollLeft, height: `${n.vel * 100}%`, background: selectedNote === n.id ? "var(--text-strong)" : color(0.9) }}
            >
              <span className="absolute -left-[2px] -top-[3px] h-[7px] w-[7px] rounded-full" style={{ background: "inherit" }} />
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
