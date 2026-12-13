// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../../state/store";
import { isEditableTarget } from "@commandagi/appkit-ui";
import { Clip, KeyframeTrack } from "../../../types";
import { EASING_LIST, evaluateTrack, labelForProperty } from "../../../keyframes";
import { clamp } from "../../../utils";
import { useTranslations } from "../../../messages";

const PPS = 120;
// Monochrome neutral track palette (design system: only good/warn/bad stay colorful).
// Editor-scoped ramp tokens (see .vedit-root in editor.css) — strictly neutral grays.
const TRACK_COLORS = [
  "var(--text-0)",
  "var(--text-1)",
  "var(--text-2)",
  "var(--accent-2)",
  "var(--line-strong)",
  "var(--text-1)",
  "var(--text-2)",
];

function range(track: KeyframeTrack): { min: number; max: number } {
  const vals = track.keys.map((k) => k.value);
  let min = Math.min(...vals),
    max = Math.max(...vals);
  if (max - min < 1e-6) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.15;
  return { min: min - pad, max: max + pad };
}

export function CurveEditor({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const currentTime = useEditor((s) => s.currentTime);
  const s = useEditor.getState();
  const tracks = (clip.keyframes ?? []).filter((t) => t.keys.length > 0);
  const [activeProp, setActiveProp] = useState<string>(tracks[0]?.property ?? "");
  const [selKey, setSelKey] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(280);
  const dragRef = useRef<{ property: string; keyId: string; handle?: 0 | 1 } | null>(null);

  useEffect(() => {
    useEditor.getState().setPlaying(false);
  }, []);

  // Measure graph height.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight || 280));
    ro.observe(el);
    setH(el.clientHeight || 280);
    return () => ro.disconnect();
  }, []);

  const active = tracks.find((t) => t.property === activeProp) ?? tracks[0];
  const width = Math.max(400, clip.duration * PPS);
  const xFor = (t: number) => t * PPS;
  const timeFor = (px: number) => clamp(px / PPS, 0, clip.duration);

  // Drag handling.
  useEffect(() => {
    if (!active) return;
    const r = range(active);
    const valFor = (py: number) => r.min + (1 - py / h) * (r.max - r.min);
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !scrollRef.current) return;
      const svg = scrollRef.current.querySelector("svg")!;
      const rect = svg.getBoundingClientRect();
      const t = timeFor(e.clientX - rect.left);
      const v = valFor(e.clientY - rect.top);
      if (d.handle !== undefined) {
        // A handle is a point of the segment from this key to the next, as fractions of its time and value span.
        const i = active.keys.findIndex((q) => q.id === d.keyId);
        const a = active.keys[i];
        const b = active.keys[i + 1];
        if (!a || !b || b.time <= a.time) return;
        const dv = b.value - a.value;
        useEditor.getState().liveSetBezierHandle(clip.id, d.property, d.keyId, d.handle, (t - a.time) / (b.time - a.time), Math.abs(dv) < 1e-9 ? (a.bezier?.[d.handle * 2 + 1] ?? 0) : (v - a.value) / dv);
        return;
      }
      useEditor.getState().liveEditKeyframe(clip.id, d.property, d.keyId, { time: t, value: v });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [active, h, clip.id, clip.duration]);

  // Delete selected key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selKey && active) {
        e.preventDefault();
        useEditor.getState().removeKeyframeById(clip.id, active.property, selKey);
        setSelKey(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selKey, active, clip.id]);

  if (!active) {
    return (
      <div className="editor-empty">
        No keyframes on this clip yet. Add some with the diamond buttons in the Inspector, then come
        back to shape the curves.
      </div>
    );
  }

  const r = range(active);
  const yFor = (v: number) => h - ((v - r.min) / (r.max - r.min)) * h;
  const valForClick = (py: number) => r.min + (1 - py / h) * (r.max - r.min);

  // Sample the active curve (reflects easing).
  const sampleLine = (track: KeyframeTrack, rr: { min: number; max: number }): string => {
    const pts: string[] = [];
    for (let px = 0; px <= width; px += 4) {
      const v = evaluateTrack(track, timeFor(px));
      if (v === undefined) continue;
      const y = h - ((v - rr.min) / (rr.max - rr.min)) * h;
      pts.push(`${px},${y}`);
    }
    return pts.join(" ");
  };

  const addAtClick = (e: React.PointerEvent) => {
    const svg =
      (e.currentTarget as SVGElement).ownerSVGElement || (e.currentTarget as SVGSVGElement);
    const rect = svg.getBoundingClientRect();
    const t = timeFor(e.clientX - rect.left);
    const v = valForClick(e.clientY - rect.top);
    s.addKeyframeAt(clip.id, active.property, t, v);
  };

  return (
    <div className="curve-editor">
      <div className="curve-toolbar cagi-stage-inset">
        <span className="hint">Curve · drag points · click to add · Del to remove</span>
        <div className="spacer" style={{ flex: 1 }} />
        <label style={{ marginRight: 4 }}>Easing</label>
        <select
          value={active.keys[0]?.easing ?? "linear"}
          onChange={(e) =>
            s.setKeyframeEasing(
              clip.id,
              active.property,
              e.target.value as (typeof active.keys)[0]["easing"],
            )
          }
          style={{ width: "auto" }}
        >
          {EASING_LIST.map((es) => (
            <option key={es.id} value={es.id}>
              {es.name}
            </option>
          ))}
        </select>
      </div>
      <div className="curve-body">
        <div className="curve-tracks">
          {tracks.map((t, i) => (
            <button
              key={t.property}
              className={`curve-track ${t.property === active.property ? "active" : ""}`}
              onClick={() => {
                setActiveProp(t.property);
                setSelKey(null);
              }}
            >
              <span
                className="dot-tag"
                style={{ background: TRACK_COLORS[i % TRACK_COLORS.length] }}
              />
              <span className="ct-name">{labelForProperty(clip, t.property)}</span>
              <span className="badge">{t.keys.length}</span>
            </button>
          ))}
        </div>
        <div className="curve-graph-scroll" ref={scrollRef}>
          <svg width={width} height={h} className="curve-svg">
            <rect
              x={0}
              y={0}
              width={width}
              height={h}
              className="curve-bg"
              onPointerDown={addAtClick}
            />
            {/* value gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <line key={f} x1={0} x2={width} y1={f * h} y2={f * h} className="curve-grid" />
            ))}
            {/* faint other tracks */}
            {tracks
              .filter((t) => t.property !== active.property)
              .map((t) => (
                <polyline
                  key={t.property}
                  className="curve-line faint"
                  points={sampleLine(t, range(t))}
                  stroke={TRACK_COLORS[tracks.indexOf(t) % TRACK_COLORS.length]}
                />
              ))}
            {/* active curve */}
            <polyline
              className="curve-line"
              points={sampleLine(active, r)}
              stroke={TRACK_COLORS[tracks.indexOf(active) % TRACK_COLORS.length]}
            />
            {/* playhead */}
            <line
              className="curve-playhead"
              x1={xFor(clamp(currentTime - clip.start, 0, clip.duration))}
              x2={xFor(clamp(currentTime - clip.start, 0, clip.duration))}
              y1={0}
              y2={h}
            />
            {/* points */}
            {active.keys.map((k) => (
              <circle
                key={k.id}
                className={`curve-point ${selKey === k.id ? "sel" : ""}`}
                cx={xFor(k.time)}
                cy={yFor(k.value)}
                r={5}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelKey(k.id);
                  useEditor.getState().snapshotHistory();
                  dragRef.current = { property: active.property, keyId: k.id };
                }}
              />
            ))}
            {/* the picked key's Bezier handles: drag one and the code follows */}
            {active.keys.map((k, i) => {
              const nx = active.keys[i + 1];
              if (selKey !== k.id || k.easing !== "bezier" || !nx || nx.time <= k.time) return null;
              const b = k.bezier ?? [0.25, 0.1, 0.25, 1];
              const pts = [0, 1].map((n) => ({
                n: n as 0 | 1,
                x: xFor(k.time + b[n * 2]! * (nx.time - k.time)),
                y: yFor(k.value + b[n * 2 + 1]! * (nx.value - k.value)),
                ax: xFor(n === 0 ? k.time : nx.time),
                ay: yFor(n === 0 ? k.value : nx.value),
              }));
              return (
                <g key={`h${k.id}`}>
                  {pts.map((p) => (
                    <g key={p.n}>
                      <line className="curve-grid" x1={p.ax} y1={p.ay} x2={p.x} y2={p.y} />
                      <rect
                        className="curve-point"
                        data-bezier-handle={p.n}
                        aria-label={p.n === 0 ? t("keyframes.handleOut") : t("keyframes.handleIn")}
                        x={p.x - 4}
                        y={p.y - 4}
                        width={8}
                        height={8}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          useEditor.getState().snapshotHistory();
                          dragRef.current = { property: active.property, keyId: k.id, handle: p.n };
                        }}
                      />
                    </g>
                  ))}
                </g>
              );
            })}
            {/* value labels */}
            <text className="curve-label" x={4} y={14}>
              {r.max.toFixed(2)}
            </text>
            <text className="curve-label" x={4} y={h - 6}>
              {r.min.toFixed(2)}
            </text>
          </svg>
        </div>
      </div>
    </div>
  );
}
