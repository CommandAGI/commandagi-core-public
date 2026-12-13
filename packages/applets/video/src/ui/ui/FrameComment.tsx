"use client";
import React, { useRef, useState } from "react";
import { annotationId, annotationRecord, annotationsOf } from "@commandagi/world/annotations.js";
import { useEditor, useEditorStore } from "../state/store";
import { useDocumentHost } from "../core/documentHost";
import { frameEditMessage, frameEditRequest } from "../../frame-comment";
import { useTranslations } from "../../messages";
import { toast } from "./toast";

/** The event the workbench's agent dock listens for: `detail.text` goes to the pane's agent as a turn. */
export const ASK_AGENT_EVENT = "commandagi:ask-agent";

type Pt = { x: number; y: number };
type Drawn = { points: Pt[] };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Comment on a frame (docs/media.md § comments on a frame). The overlay sits on the program monitor's picture: a drag
 * marks a region, a drag with Shift draws a stroke, and the note says what to change. Send makes the ordinary
 * annotation record (a pin with `region` and `strokes`), reads it as an edit request with the frame and a still, and
 * gives the message to the pane's agent. The agent's edit arrives in the timeline through the video's code.
 */
export function FrameComment({ canvas, onClose }: { canvas: HTMLCanvasElement | null; onClose: () => void }): React.ReactElement | null {
  const t = useTranslations("editors.video.frameComment");
  const store = useEditorStore();
  const host = useDocumentHost();
  const settings = useEditor((s) => s.project.settings);
  const [region, setRegion] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [strokes, setStrokes] = useState<Drawn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const began = useRef(Date.now());
  const drag = useRef<{ from: Pt; stroke: boolean } | null>(null);
  if (!canvas) return null;

  const at = (e: React.PointerEvent): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / (r.width || 1)), y: clamp01((e.clientY - r.top) / (r.height || 1)) };
  };
  const down = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    store.getState().setPlaying(false);
    const p = at(e);
    drag.current = { from: p, stroke: e.shiftKey };
    if (e.shiftKey) setStrokes((s) => [...s, { points: [p] }]);
    else setRegion({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = at(e);
    if (d.stroke) setStrokes((s) => s.map((st, i) => (i === s.length - 1 ? { points: [...st.points, p] } : st)));
    else setRegion({ x: Math.min(d.from.x, p.x), y: Math.min(d.from.y, p.y), w: Math.abs(p.x - d.from.x), h: Math.abs(p.y - d.from.y) });
  };
  const up = () => {
    drag.current = null;
    setRegion((r) => (r && (r.w < 0.01 || r.h < 0.01) ? null : r));
  };

  const send = async () => {
    setBusy(true);
    try {
      const time = store.getState().currentTime;
      const moment = new Date(began.current + time * 1000).toISOString();
      const id = await annotationId(host.self, `${moment}\n${text}`);
      const note = annotationRecord({
        id,
        from: "person:me",
        text,
        moment,
        pin: true,
        ...(region ? { region, at: { x: region.x + region.w / 2, y: region.y + region.h / 2 } } : {}),
        ...(strokes.length ? { strokes: strokes.map((s) => ({ points: s.points })) } : {}),
      });
      let still: string | null = null;
      if (host.writeMedia) {
        try {
          const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
          if (blob) still = await host.writeMedia(new File([blob], `frame-${id}.png`, { type: "image/png" }));
        } catch {
          toast.error(t("stillFailed"));
        }
      }
      const [annotation] = annotationsOf([note]);
      const request = frameEditRequest({ annotation: annotation!, file: host.self, runStart: new Date(began.current).toISOString(), settings: { width: settings.width, height: settings.height, fps: settings.fps }, still });
      window.dispatchEvent(new CustomEvent(ASK_AGENT_EVENT, { detail: { text: frameEditMessage(request) } }));
      toast.ok(t("sent", { frame: request.frame.index }));
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const box: React.CSSProperties = { position: "absolute", left: canvas.offsetLeft, top: canvas.offsetTop, width: canvas.offsetWidth, height: canvas.offsetHeight, touchAction: "none", cursor: "crosshair" };
  return (
    <div className="frame-comment" data-testid="frame-comment">
      <div style={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} data-testid="frame-comment-surface">
        <svg width="100%" height="100%" viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          {region && <rect x={region.x} y={region.y} width={region.w} height={region.h} fill="rgba(255,59,48,0.15)" stroke="#ff3b30" strokeWidth={0.004} vectorEffect="non-scaling-stroke" />}
          {strokes.map((s, i) => (
            <polyline key={i} points={s.points.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#ff3b30" strokeWidth={3} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      </div>
      <div className="frame-comment-form" style={{ position: "absolute", left: canvas.offsetLeft, top: canvas.offsetTop + canvas.offsetHeight + 8, width: canvas.offsetWidth, display: "flex", gap: 8, alignItems: "center" }}>
        <input
          aria-label={t("placeholder")}
          placeholder={t("placeholder")}
          title={t("hint")}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && text.trim() && !busy) void send();
            if (e.key === "Escape") onClose();
          }}
          style={{ flex: 1 }}
        />
        <button type="button" className="ghost" onClick={onClose}>
          {t("cancel")}
        </button>
        <button type="button" disabled={busy || !text.trim() || (!region && !strokes.length)} onClick={() => void send()}>
          {t("send")}
        </button>
      </div>
    </div>
  );
}
