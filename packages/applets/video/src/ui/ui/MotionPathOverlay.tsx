"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../state/store";
import { findClip } from "../../project";
import { effectiveValue, getTrack } from "../../keyframes";
import { clamp } from "../../utils";
import {
  frameAt,
  measureMonitor,
  offsetOf,
  pointOfOffset,
  wrapAt,
  type Monitor,
} from "../core/viewport";

/**
 * Interactive motion-path editor drawn over the program monitor. Shows the
 * path traced by a clip's position keyframes, with draggable waypoint handles.
 * Click empty space to drop a waypoint at the playhead; drag handles to edit.
 */
export function MotionPathOverlay(): React.ReactElement | null {
  const rootRef = useRef<HTMLDivElement>(null);
  const project = useEditor((s) => s.project);
  const selId = useEditor((s) => s.selectedClipIds[0]);
  const currentTime = useEditor((s) => s.currentTime);
  const editing = useEditor((s) => s.motionPathEdit);
  const viewerMode = useEditor((s) => s.viewerMode);
  const [, force] = useState(0);
  const [drag, setDrag] = useState<{ time: number; x: number; y: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  // Keep geometry in sync with the (responsive) preview canvas.
  useEffect(() => {
    if (!editing) return;
    let raf = 0;
    const tick = () => {
      force((n) => (n + 1) & 0xffff);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [editing]);

  const found = selId ? findClip(project, selId) : null;
  const clip = found?.clip;
  const isVisual = clip && clip.kind !== "audio" && clip.kind !== "midi";

  const frame = project.settings;
  const monitor: Monitor | null = measureMonitor(rootRef.current?.parentElement, frame);

  // A waypoint is stored the way a clip transform is: an offset from the frame's CENTRE.
  const toOffset = (m: Monitor, ev: { clientX: number; clientY: number }) =>
    offsetOf(frameAt(m, ev), frame);

  // Drag handling.
  useEffect(() => {
    if (!drag || !monitor || !clip) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const p = toOffset(monitor, e);
      setDrag({ ...d, x: p.x, y: p.y });
    };
    const onUp = () => {
      const d = dragRef.current;
      if (d)
        useEditor.getState().setMotionKeyframe(clip.id, d.time, Math.round(d.x), Math.round(d.y));
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, monitor, clip]);

  if (!editing || viewerMode !== "program" || !clip || !isVisual) {
    return <div ref={rootRef} className="mp-overlay" style={{ display: "none" }} />;
  }

  const localNow = clamp(currentTime - clip.start, 0, clip.duration);
  const xt = getTrack(clip, "transform.x");
  const yt = getTrack(clip, "transform.y");
  const times = [
    ...new Set([...(xt?.keys ?? []).map((k) => k.time), ...(yt?.keys ?? []).map((k) => k.time)]),
  ].sort((a, b) => a - b);

  const pts = times.map((t) => {
    if (drag && Math.abs(drag.time - t) < 1e-3) return { time: t, x: drag.x, y: drag.y };
    return {
      time: t,
      x: effectiveValue(clip, "transform.x", t),
      y: effectiveValue(clip, "transform.y", t),
    };
  });

  const toScreen = (x: number, y: number) =>
    monitor ? wrapAt(monitor, pointOfOffset({ x, y }, frame)) : { x: 0, y: 0 };

  const headPos = toScreen(
    effectiveValue(clip, "transform.x", localNow),
    effectiveValue(clip, "transform.y", localNow),
  );
  const polyline = pts
    .map((p) => {
      const s = toScreen(p.x, p.y);
      return `${s.x},${s.y}`;
    })
    .join(" ");

  const addAt = (e: React.PointerEvent) => {
    if (!monitor) return;
    const { x, y } = toOffset(monitor, e);
    useEditor.getState().setMotionKeyframe(clip.id, localNow, Math.round(x), Math.round(y));
    setDrag({ time: localNow, x, y });
  };

  return (
    <div ref={rootRef} className="mp-overlay">
      <svg className="mp-svg" width="100%" height="100%">
        <rect
          className="mp-bg"
          x={monitor?.box.left ?? 0}
          y={monitor?.box.top ?? 0}
          width={monitor?.box.width ?? 0}
          height={monitor?.box.height ?? 0}
          onPointerDown={(e) => {
            e.stopPropagation();
            addAt(e);
          }}
        />
        {pts.length > 1 && <polyline className="mp-path" points={polyline} />}
        {pts.map((p) => {
          const s = toScreen(p.x, p.y);
          const isNow = Math.abs(p.time - localNow) < 1e-3;
          return (
            <circle
              key={p.time}
              className={`mp-handle ${isNow ? "now" : ""}`}
              cx={s.x}
              cy={s.y}
              r={6}
              onPointerDown={(e) => {
                e.stopPropagation();
                setDrag({ time: p.time, x: p.x, y: p.y });
              }}
            />
          );
        })}
        <circle className="mp-head" cx={headPos.x} cy={headPos.y} r={4} />
      </svg>
      <div className="mp-hint">Motion path · click to add a waypoint · drag handles to edit</div>
    </div>
  );
}
