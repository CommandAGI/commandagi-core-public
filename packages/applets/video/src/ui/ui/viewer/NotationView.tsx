// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
// @raw-canvas-ok: staff NOTATION — same as GuitarTab: a reading view of the note model. If notation
//   ever gains a print/export path it becomes authored 2D media and belongs on the scene compiler.
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../../state/store";
import { isEditableTarget } from "@commandagi/appkit-ui";
import { Clip, MidiNote } from "../../../types";
import { clamp, uid } from "../../../utils";
import { pitchName, spawnVoice } from "../../engine/midiSynth";

const DIATONIC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const ACCIDENTAL = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
// Inverse of DIATONIC: a diatonic step index (0..6, C..B) → its semitone within the octave.
const STEP_SEMITONE = [0, 2, 4, 5, 7, 9, 11];
const STEP_PX = 9;
const PPS = 110;
const LEFT = 70;
const HEIGHT = 340;
const SNAP = 0.25;
const MID_C_STEP = 28; // staff step of middle C (C4)
const BASELINE_Y = HEIGHT / 2 + MID_C_STEP * STEP_PX; // y for staff step 0
const LO = 36; // C2
const HI = 84; // C6

function staffStep(pitch: number): number {
  const octave = Math.floor(pitch / 12) - 1;
  return DIATONIC[pitch % 12] + 7 * octave;
}
/** Map a staff step back to a (diatonic) pitch — the inverse used when placing/dragging notes. */
function stepToPitch(step: number): number {
  const octave = Math.floor(step / 7);
  const idx = ((step % 7) + 7) % 7;
  return clamp((octave + 1) * 12 + STEP_SEMITONE[idx], LO, HI);
}

type Draft = { id: string; start: number; pitch: number } | null;

export function NotationView({ clip }: { clip: Clip }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const midi = clip.midi!;
  const s = useEditor.getState();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(null);
  const draftRef = useRef<Draft>(null);
  draftRef.current = draft;
  const ctxRef = useRef<AudioContext | null>(null);

  const width = Math.max(700, clip.duration * PPS + 140);
  const yFor = (step: number) => BASELINE_Y - step * STEP_PX;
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
  const hitNote = (x: number, y: number): MidiNote | undefined =>
    midi.notes.find(
      (n) =>
        Math.abs(x - (LEFT + n.start * PPS + 6)) < 9 && Math.abs(y - yFor(staffStep(n.pitch))) < 7,
    );

  const onDown = (e: React.PointerEvent) => {
    const { x, y } = localXY(e);
    const hit = hitNote(x, y);
    if (hit) {
      setSelected(hit.id);
      preview(hit.pitch);
      setDraft({ id: hit.id, start: hit.start, pitch: hit.pitch });
    } else {
      // Place a new note at the clicked beat + diatonic pitch.
      const start = snap((x - LEFT) / PPS);
      const pitch = stepToPitch(Math.round((BASELINE_Y - y) / STEP_PX));
      const note: MidiNote = { id: uid("note"), pitch, start, duration: 0.5, velocity: 0.8 };
      s.editClip(clip.id, (c) => c.midi?.notes.push(note));
      setSelected(note.id);
      preview(pitch);
    }
  };

  // Drag a selected note: y → pitch (snapped to staff steps), x → start time.
  useEffect(() => {
    if (!draft) return;
    let lastPitch = draft.pitch;
    const onMove = (e: PointerEvent) => {
      const d = draftRef.current;
      if (!d) return;
      const { x, y } = localXY(e);
      const pitch = stepToPitch(Math.round((BASELINE_Y - y) / STEP_PX));
      const start = snap((x - LEFT) / PPS);
      if (pitch !== lastPitch) {
        lastPitch = pitch;
        preview(pitch);
      }
      setDraft({ ...d, pitch, start });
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

    // Staff lines (treble + bass).
    ctx.strokeStyle = "#444";
    ctx.lineWidth = 1;
    const trebleLines = [30, 32, 34, 36, 38];
    const bassLines = [18, 20, 22, 24, 26];
    for (const step of [...trebleLines, ...bassLines]) {
      ctx.beginPath();
      ctx.moveTo(LEFT, yFor(step));
      ctx.lineTo(width - 10, yFor(step));
      ctx.stroke();
    }
    ctx.fillStyle = "#222";
    ctx.font = "46px serif";
    ctx.fillText("𝄞", 18, yFor(34) + 18);
    ctx.font = "40px serif";
    ctx.fillText("𝄢", 22, yFor(22) + 6);

    // Barlines every 0.5s.
    ctx.strokeStyle = "#ccc";
    for (let t = 0; t <= clip.duration; t += 0.5) {
      const x = LEFT + t * PPS;
      ctx.beginPath();
      ctx.moveTo(x, yFor(38));
      ctx.lineTo(x, yFor(18));
      ctx.stroke();
    }

    // Notes — overriding the dragged note's live position.
    const notes = midi.notes.map((n) =>
      draft && draft.id === n.id ? { ...n, pitch: draft.pitch, start: draft.start } : n,
    );
    for (const n of notes) {
      const step = staffStep(n.pitch);
      const x = LEFT + n.start * PPS + 6;
      const y = yFor(step);
      const sel = n.id === selected;
      ctx.strokeStyle = "#444";
      const drawLedger = (st: number) => {
        ctx.beginPath();
        ctx.moveTo(x - 10, yFor(st));
        ctx.lineTo(x + 10, yFor(st));
        ctx.stroke();
      };
      if (step > 38) for (let ls = 40; ls <= step; ls += 2) drawLedger(ls);
      if (step < 18) for (let ls = 16; ls >= step; ls -= 2) drawLedger(ls);
      if (step > 26 && step < 30) drawLedger(28);

      ctx.fillStyle = sel ? "var(--accent)" : "#16161d";
      if (sel) {
        try {
          ctx.fillStyle = getComputedStyle(cv).getPropertyValue("--accent") || "#2563eb";
        } catch {
          ctx.fillStyle = "#2563eb";
        }
      }
      ctx.strokeStyle = ctx.fillStyle;
      ctx.beginPath();
      ctx.ellipse(x, y, 6.5, 4.8, -0.3, 0, Math.PI * 2);
      const hollow = n.duration >= 0.5;
      if (hollow) {
        ctx.lineWidth = 1.8;
        ctx.stroke();
      } else {
        ctx.fill();
      }
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (step < 34) {
        ctx.moveTo(x + 6.5, y);
        ctx.lineTo(x + 6.5, y - 32);
      } else {
        ctx.moveTo(x - 6.5, y);
        ctx.lineTo(x - 6.5, y + 32);
      }
      ctx.stroke();
      if (ACCIDENTAL[n.pitch % 12]) {
        ctx.font = "17px serif";
        ctx.fillText("♯", x - 19, y + 5);
      }
    }

    ctx.fillStyle = "#888";
    ctx.font = "12px system-ui";
    ctx.fillText(`${midi.notes.length} notes · ${midi.instrument}`, LEFT, 20);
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
        Click the staff to place a note · drag a note up/down to change pitch (left/right to move) ·
        Del to remove
        {midi.notes.length
          ? ` · range ${pitchName(Math.min(...midi.notes.map((n) => n.pitch)))}–${pitchName(Math.max(...midi.notes.map((n) => n.pitch)))}`
          : ""}
      </div>
    </div>
  );
}
