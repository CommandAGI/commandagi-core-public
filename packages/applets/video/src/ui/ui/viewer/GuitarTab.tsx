// @ts-nocheck — sibling of the verbatim vid-x viewer panels; canvas geometry/interaction parity with PianoRoll/NotationView.
// @raw-canvas-ok: guitar TAB — a notation VIEW of a MIDI/note model, rendered for reading and
//   editing in place. It is a projection of the music document, has no export path of its own, and
//   nothing composites it into a frame.
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../../state/store";
import { isEditableTarget } from "@commandagi/appkit-ui";
import { Clip, MidiNote } from "../../../types";
import { clamp, uid } from "../../../utils";
import { pitchName, spawnVoice } from "../../engine/midiSynth";

// Standard tuning, string 1 (high E) at the TOP line down to string 6 (low E) — conventional tab layout.
const OPEN = [64, 59, 55, 50, 45, 40]; // E4 B3 G3 D3 A2 E2
const STRINGS = OPEN.length;
const LINE_GAP = 22;
const TOP = 34;
const LEFT = 56;
const PPS = 120;
const SNAP = 0.25;
const MAX_FRET = 22;
const PX_PER_SEMITONE = 6;
const HEIGHT = TOP + (STRINGS - 1) * LINE_GAP + 40;
const LO = 36;
const HI = 84;

const lineY = (str: number) => TOP + str * LINE_GAP;

/** Choose the best string+fret for a pitch: the lowest non-negative fret that's playable on some
 *  string. Notes below the low-E string (the MIDI range dips to C2) can't be fretted — clamp them to
 *  the open low-E (fret 0) instead of rendering a nonsensical negative fret. */
function voice(pitch: number): { str: number; fret: number } {
  let best: { str: number; fret: number } | null = null;
  for (let i = 0; i < STRINGS; i++) {
    const fret = pitch - OPEN[i];
    if (fret >= 0 && fret <= MAX_FRET && (best === null || fret < best.fret))
      best = { str: i, fret };
  }
  return best ?? { str: STRINGS - 1, fret: 0 };
}

type Draft = { id: string; start: number; pitch: number } | null;

export function GuitarTab({ clip }: { clip: Clip }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const midi = clip.midi!;
  const s = useEditor.getState();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(null);
  const draftRef = useRef<Draft>(null);
  draftRef.current = draft;
  const ctxRef = useRef<AudioContext | null>(null);

  const width = Math.max(640, clip.duration * PPS + 120);
  const snap = (t: number) => Math.max(0, Math.round(t / SNAP) * SNAP);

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

  const localXY = (e: React.PointerEvent | PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e as PointerEvent).clientX - r.left, y: (e as PointerEvent).clientY - r.top };
  };
  const noteX = (n: MidiNote) => LEFT + n.start * PPS + 8;
  const hitNote = (x: number, y: number): MidiNote | undefined =>
    midi.notes.find((n) => {
      const v = voice(n.pitch);
      return Math.abs(x - noteX(n)) < 11 && Math.abs(y - lineY(v.str)) < 10;
    });
  const nearestString = (y: number) => clamp(Math.round((y - TOP) / LINE_GAP), 0, STRINGS - 1);

  const onDown = (e: React.PointerEvent) => {
    const { x, y } = localXY(e);
    const hit = hitNote(x, y);
    if (hit) {
      setSelected(hit.id);
      preview(hit.pitch);
      setDraft({ id: hit.id, start: hit.start, pitch: hit.pitch });
    } else {
      const str = nearestString(y);
      const pitch = clamp(OPEN[str], LO, HI); // open string; drag up/down to fret it
      const note: MidiNote = {
        id: uid("note"),
        pitch,
        start: snap((x - LEFT) / PPS),
        duration: 0.5,
        velocity: 0.8,
      };
      s.editClip(clip.id, (c) => c.midi?.notes.push(note));
      setSelected(note.id);
      preview(pitch);
    }
  };

  // Drag: vertical → pitch (semitone per ~6px), horizontal → time. Mirrors the piano roll / sheet.
  useEffect(() => {
    if (!draft) return;
    const startEvt = { y: 0, set: false };
    let lastPitch = draft.pitch;
    const onMove = (e: PointerEvent) => {
      const d = draftRef.current;
      if (!d) return;
      const { x, y } = localXY(e);
      if (!startEvt.set) {
        startEvt.y = y;
        startEvt.set = true;
      }
      // Recompute pitch from the note's ORIGINAL pitch + total vertical drag (so it's not cumulative).
      const np = clamp(draft.pitch + Math.round((startEvt.y - y) / PX_PER_SEMITONE), LO, HI);
      const start = snap((x - LEFT) / PPS);
      if (np !== lastPitch) {
        lastPitch = np;
        preview(np);
      }
      setDraft({ ...d, pitch: np, start });
    };
    const onUp = () => {
      const d = draftRef.current;
      if (d)
        s.editClip(clip.id, (c) => {
          const n = c.midi?.notes.find((x) => x.id === d.id);
          if (n) {
            n.pitch = d.pitch;
            n.start = d.start;
          }
        });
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        e.preventDefault();
        s.editClip(clip.id, (c) => {
          if (c.midi) c.midi.notes = c.midi.notes.filter((n) => n.id !== selected);
        });
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, clip.id]);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = width * dpr;
    cv.height = HEIGHT * dpr;
    cv.style.width = `${width}px`;
    cv.style.height = `${HEIGHT}px`;
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#f7f7fb";
    ctx.fillRect(0, 0, width, HEIGHT);

    let accent = "#2563eb";
    try {
      accent = getComputedStyle(cv).getPropertyValue("--accent").trim() || accent;
    } catch {
      /* noop */
    }

    // String lines + tuning labels.
    ctx.strokeStyle = "#9aa0aa";
    ctx.lineWidth = 1;
    ctx.font = "11px ui-monospace, monospace";
    ctx.textBaseline = "middle";
    const NAMES = ["e", "B", "G", "D", "A", "E"];
    for (let i = 0; i < STRINGS; i++) {
      const y = lineY(i);
      ctx.beginPath();
      ctx.moveTo(LEFT, y);
      ctx.lineTo(width - 10, y);
      ctx.stroke();
      ctx.fillStyle = "#888";
      ctx.fillText(NAMES[i], 18, y);
    }
    // "TAB" + barlines.
    ctx.fillStyle = "#555";
    ctx.font = "bold 13px serif";
    ctx.fillText("TAB", 30, lineY(0) - 18);
    ctx.strokeStyle = "#ddd";
    for (let t = 0; t <= clip.duration; t += 0.5) {
      const x = LEFT + t * PPS;
      ctx.beginPath();
      ctx.moveTo(x, lineY(0));
      ctx.lineTo(x, lineY(STRINGS - 1));
      ctx.stroke();
    }

    // Fret numbers.
    const notes = midi.notes.map((n) =>
      draft && draft.id === n.id ? { ...n, pitch: draft.pitch, start: draft.start } : n,
    );
    ctx.textAlign = "center";
    for (const n of notes) {
      const v = voice(n.pitch);
      const x = noteX(n);
      const y = lineY(v.str);
      const sel = n.id === selected;
      const label = String(v.fret);
      ctx.font = "bold 12px ui-monospace, monospace";
      const w = ctx.measureText(label).width + 6;
      ctx.fillStyle = "#f7f7fb";
      ctx.fillRect(x - w / 2, y - 8, w, 16); // knock out the line behind the number
      ctx.fillStyle = sel ? accent : "#16161d";
      ctx.fillText(label, x, y);
    }
    ctx.textAlign = "left";
    ctx.fillStyle = "#888";
    ctx.font = "12px system-ui";
    ctx.fillText(`${midi.notes.length} notes · ${midi.instrument}`, LEFT, HEIGHT - 12);
  }, [midi.notes, midi.instrument, clip.duration, width, selected, draft]);

  return (
    <div className="notation-view">
      <div className="notation-scroll">
        <canvas
          ref={ref}
          onPointerDown={onDown}
          style={{ cursor: "pointer", touchAction: "none" }}
        />
      </div>
      <div className="hint" style={{ padding: "6px 12px" }}>
        Click a string to place an open note · drag up/down to fret it (left/right to move) · Del to
        remove · standard tuning
      </div>
    </div>
  );
}
