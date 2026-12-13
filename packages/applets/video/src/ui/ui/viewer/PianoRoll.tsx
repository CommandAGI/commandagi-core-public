"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../../state/store";
import { isEditableTarget } from "@commandagi/appkit-ui";
import { Clip, MidiNote } from "../../../types";
import { clamp, uid } from "../../../utils";
import { INSTRUMENT_LIST, isBlackKey, pitchName, spawnVoice } from "../../engine/midiSynth";
import { IconPause, IconPlay } from "../icons";
import { useTranslations } from "../../../messages";

const LOW = 36; // C2
const HIGH = 84; // C6
const ROWS = HIGH - LOW + 1;
const ROW_H = 16;
const PPS = 120;
const SNAP = 0.125;

type Draft =
  | { mode: "create"; pitch: number; start: number; end: number }
  | { mode: "move"; id: string; pitch: number; start: number; dur: number }
  | { mode: "resize"; id: string; pitch: number; start: number; dur: number }
  | null;

export function PianoRoll({ clip }: { clip: Clip }): React.ReactElement {
  const tm = useTranslations("editors.video.monitor");
  const midi = clip.midi!;
  const gridRef = useRef<HTMLDivElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft>(null);
  const draftRef = useRef<Draft>(null);
  draftRef.current = draft;
  const grabOffset = useRef(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const startPerf = useRef(0);

  const width = Math.max(600, clip.duration * PPS);
  const snap = (t: number) => Math.round(t / SNAP) * SNAP;
  const s = useEditor.getState();

  useEffect(() => {
    useEditor.getState().setPlaying(false);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  const audio = (): AudioContext => {
    if (!ctxRef.current)
      ctxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctxRef.current.state === "suspended") void ctxRef.current.resume();
    return ctxRef.current;
  };
  const preview = (pitch: number) => {
    const a = audio();
    spawnVoice(a, a.destination, midi.instrument, pitch, 0.85, a.currentTime, 0.4, midi.gain);
  };

  const pitchFromY = (y: number) => clamp(HIGH - Math.floor(y / ROW_H), LOW, HIGH);
  const timeFromX = (x: number) => Math.max(0, x / PPS);
  const localXY = (e: PointerEvent | React.PointerEvent) => {
    const el = gridRef.current!;
    const r = el.getBoundingClientRect();
    return {
      x: (e as PointerEvent).clientX - r.left + el.scrollLeft,
      y: (e as PointerEvent).clientY - r.top,
    };
  };

  const onGridDown = (e: React.PointerEvent) => {
    const { x, y } = localXY(e);
    const pitch = pitchFromY(y);
    const time = timeFromX(x);
    const hit = midi.notes.find(
      (n) => n.pitch === pitch && time >= n.start && time <= n.start + n.duration,
    );
    if (hit) {
      setSelected(hit.id);
      preview(hit.pitch);
      const edgeX = (hit.start + hit.duration) * PPS;
      if (Math.abs(x - edgeX) < 7)
        setDraft({
          mode: "resize",
          id: hit.id,
          pitch: hit.pitch,
          start: hit.start,
          dur: hit.duration,
        });
      else {
        grabOffset.current = time - hit.start;
        setDraft({
          mode: "move",
          id: hit.id,
          pitch: hit.pitch,
          start: hit.start,
          dur: hit.duration,
        });
      }
    } else {
      setSelected(null);
      preview(pitch);
      setDraft({ mode: "create", pitch, start: snap(time), end: snap(time) + SNAP });
    }
  };

  useEffect(() => {
    if (!draft) return;
    const onMove = (e: PointerEvent) => {
      const d = draftRef.current;
      if (!d) return;
      const { x, y } = localXY(e);
      const time = timeFromX(x);
      if (d.mode === "create") setDraft({ ...d, end: Math.max(d.start + SNAP, snap(time)) });
      else if (d.mode === "resize") setDraft({ ...d, dur: Math.max(SNAP, snap(time) - d.start) });
      else if (d.mode === "move")
        setDraft({
          ...d,
          start: Math.max(0, snap(time - grabOffset.current)),
          pitch: pitchFromY(y),
        });
    };
    const onUp = () => {
      const d = draftRef.current;
      if (d) commit(d);
      setDraft(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const commit = (d: NonNullable<Draft>) => {
    if (d.mode === "create") {
      const note: MidiNote = {
        id: uid("note"),
        pitch: d.pitch,
        start: d.start,
        duration: Math.max(SNAP, d.end - d.start),
        velocity: 0.8,
      };
      s.editClip(clip.id, (c) => c.midi?.notes.push(note));
      setSelected(note.id);
    } else if (d.mode === "move") {
      s.editClip(clip.id, (c) => {
        const n = c.midi?.notes.find((x) => x.id === d.id);
        if (n) {
          n.start = d.start;
          n.pitch = d.pitch;
        }
      });
    } else if (d.mode === "resize") {
      s.editClip(clip.id, (c) => {
        const n = c.midi?.notes.find((x) => x.id === d.id);
        if (n) n.duration = d.dur;
      });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        e.preventDefault();
        useEditor.getState().editClip(clip.id, (c) => {
          if (c.midi) c.midi.notes = c.midi.notes.filter((n) => n.id !== selected);
        });
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, clip.id]);

  const stop = () => {
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
    setPlayhead(0);
  };
  const play = () => {
    const ctx = audio();
    const base = ctx.currentTime + 0.06;
    startPerf.current = performance.now();
    for (const n of midi.notes)
      spawnVoice(
        ctx,
        ctx.destination,
        midi.instrument,
        n.pitch,
        n.velocity,
        base + n.start,
        n.duration,
        midi.gain,
      );
    setPlaying(true);
    const loop = () => {
      const t = (performance.now() - startPerf.current) / 1000;
      setPlayhead(t);
      if (t >= clip.duration) {
        stop();
        return;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  };

  // Notes to render: store notes, but if a draft move/resize is active, override that note.
  const renderNotes = midi.notes.map((n) => {
    if (draft && "id" in draft && draft.id === n.id) {
      if (draft.mode === "move") return { ...n, start: draft.start, pitch: draft.pitch };
      if (draft.mode === "resize") return { ...n, duration: draft.dur };
    }
    return n;
  });

  return (
    <div className="piano-roll">
      <div className="pr-toolbar cagi-stage-inset">
        <button className="icon primary" aria-label={playing ? tm("pause") : tm("play")} title={playing ? tm("pause") : tm("play")} onClick={() => (playing ? stop() : play())}>
          {playing ? <IconPause size={15} /> : <IconPlay size={15} />}
        </button>
        <select
          value={midi.instrument}
          onChange={(e) =>
            s.editClip(clip.id, (c) => {
              if (c.midi) c.midi.instrument = e.target.value as typeof midi.instrument;
            })
          }
        >
          {INSTRUMENT_LIST.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <span className="hint">
          Drag to draw · drag right edge to resize · Del to remove · {midi.notes.length} notes
        </span>
      </div>
      <div className="pr-body">
        {/* The keys column lives outside the scroll container (so it stays pinned horizontally), so we
            mirror the grid's VERTICAL scroll onto it — otherwise the keys and note rows drift apart. */}
        <div className="pr-keys-clip">
          <div className="pr-keys" ref={keysRef} style={{ height: ROWS * ROW_H }}>
            {Array.from({ length: ROWS }, (_, i) => {
              const pitch = HIGH - i;
              return (
                <div
                  key={pitch}
                  className={`pr-key ${isBlackKey(pitch) ? "black" : "white"}`}
                  style={{ height: ROW_H }}
                  onPointerDown={() => preview(pitch)}
                >
                  {pitch % 12 === 0 && <span>{pitchName(pitch)}</span>}
                </div>
              );
            })}
          </div>
        </div>
        <div
          className="pr-grid-scroll"
          ref={gridRef}
          onScroll={() => {
            if (keysRef.current && gridRef.current)
              keysRef.current.style.transform = `translateY(${-gridRef.current.scrollTop}px)`;
          }}
        >
          <div
            className="pr-grid"
            style={{ width, height: ROWS * ROW_H }}
            onPointerDown={onGridDown}
          >
            {Array.from({ length: ROWS }, (_, i) => {
              const pitch = HIGH - i;
              return (
                <div
                  key={pitch}
                  className={`pr-row ${isBlackKey(pitch) ? "black" : ""}`}
                  style={{ top: i * ROW_H, height: ROW_H }}
                />
              );
            })}
            {Array.from({ length: Math.ceil(clip.duration / 0.5) + 1 }, (_, i) => (
              <div key={i} className="pr-beat" style={{ left: i * 0.5 * PPS }} />
            ))}
            {renderNotes.map((n) => (
              <div
                key={n.id}
                className={`pr-note ${selected === n.id ? "sel" : ""}`}
                style={{
                  left: n.start * PPS,
                  top: (HIGH - n.pitch) * ROW_H + 1,
                  width: Math.max(4, n.duration * PPS - 1),
                  height: ROW_H - 2,
                }}
              >
                <span className="pr-note-resize" />
              </div>
            ))}
            {draft?.mode === "create" && (
              <div
                className="pr-note ghost"
                style={{
                  left: draft.start * PPS,
                  top: (HIGH - draft.pitch) * ROW_H + 1,
                  width: Math.max(4, (draft.end - draft.start) * PPS - 1),
                  height: ROW_H - 2,
                }}
              />
            )}
            {playing && <div className="pr-playhead" style={{ left: playhead * PPS }} />}
          </div>
        </div>
      </div>
    </div>
  );
}
