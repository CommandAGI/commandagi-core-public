// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../state/store";
import { findClip } from "../../project";
import { clipCorners, fitForClip } from "../core/clipGeometry";
import { Transform } from "../../types";
import { bare, frameAt, framePoint, measureMonitor, wrapAt, type Monitor } from "../core/viewport";
// `scale` = corner drag (both axes about centre); `scaleEdge` = edge-midpoint drag (one axis only,
// edge 0=top 1=right 2=bottom 3=left); `rotate` = the stem handle; `move` = drag the body.
type DragMode =
  | { type: "move" }
  | { type: "scale"; corner: number }
  | { type: "scaleEdge"; edge: number }
  | { type: "rotate" }
  | null;

/**
 * Direct-manipulation transform gizmo over the program monitor. Drag the body
 * to move, corner handles to scale (about centre), and the top handle to rotate.
 * Geometry mirrors the compositor so the box tracks the clip exactly.
 */
export function TransformGizmo(): React.ReactElement | null {
  const rootRef = useRef<HTMLDivElement>(null);
  const project = useEditor((s) => s.project);
  const assets = useEditor((s) => s.assets);
  const selId = useEditor((s) => s.selectedClipIds[0]);
  const playing = useEditor((s) => s.playing);
  const viewerMode = useEditor((s) => s.viewerMode);
  const show = useEditor((s) => s.showGizmo);
  const motionPathEdit = useEditor((s) => s.motionPathEdit);
  const rightTab = useEditor((s) => s.rightTab);
  const [, force] = useState(0);
  const dragRef = useRef<{
    mode: DragMode;
    orig: Transform;
    startProj: { x: number; y: number };
  } | null>(null);

  const found = selId ? findClip(project, selId) : null;
  const clip = found?.clip;
  const isVisual = clip && clip.kind !== "audio" && clip.kind !== "midi";
  // Yield the monitor to the mask editor when editing a mask (effects now live in the Sequence tab).
  const maskEditing =
    !!clip && rightTab === "controls" && clip.effects.some((e) => e.type === "mask" && e.enabled);
  const active =
    show && !motionPathEdit && !maskEditing && !playing && viewerMode === "program" && isVisual;

  // Keep tracking the responsive canvas while shown.
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const tick = () => {
      force((n) => (n + 1) & 0xffff);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  const monitor: Monitor | null = measureMonitor(
    rootRef.current?.parentElement,
    project.settings,
  );

  // Frame pixels, the space `clipCorners` reports in — not the frame-CENTRE offsets a clip transform
  // stores, which is why `d.orig.x + (p.x - d.startProj.x)` below is a delta and never an absolute.
  const toProj = (clientX: number, clientY: number) =>
    bare(frameAt(monitor!, { clientX, clientY }));

  const asset = clip && clip.assetId ? assets[clip.assetId] : undefined;
  const src =
    clip && (clip.kind === "image" || clip.kind === "video") && asset
      ? { w: asset.width, h: asset.height }
      : { w: project.settings.width, h: project.settings.height };

  useEffect(() => {
    if (!active || !clip || !monitor) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !d.mode) return;
      const p = toProj(e.clientX, e.clientY);
      const s = useEditor.getState();
      const fw = project.settings.width,
        fh = project.settings.height;
      const sw = src.w,
        sh = src.h;
      const fit = fitForClip(clip);
      const r = clipCorners(d.orig, sw, sh, fw, fh, fit).rect;
      if (d.mode.type === "move") {
        s.liveSetTransform(clip.id, {
          x: d.orig.x + (p.x - d.startProj.x),
          y: d.orig.y + (p.y - d.startProj.y),
        });
      } else if (d.mode.type === "scale") {
        // Local (un-rotated) pointer offset from centre.
        const dx = p.x - r.cx,
          dy = p.y - r.cy;
        const cos = Math.cos(-r.rot),
          sin = Math.sin(-r.rot);
        const lx = dx * cos - dy * sin,
          ly = dx * sin + dy * cos;
        const scaleX = Math.max(0.02, (2 * Math.abs(lx)) / r.unitW);
        const scaleY = Math.max(0.02, (2 * Math.abs(ly)) / r.unitH);
        s.liveSetTransform(clip.id, { scaleX, scaleY });
      } else if (d.mode.type === "scaleEdge") {
        // Single-axis scale: top/bottom edges (0/2) drive height, left/right (1/3) drive width.
        const dx = p.x - r.cx,
          dy = p.y - r.cy;
        const cos = Math.cos(-r.rot),
          sin = Math.sin(-r.rot);
        const lx = dx * cos - dy * sin,
          ly = dx * sin + dy * cos;
        if (d.mode.edge === 0 || d.mode.edge === 2) {
          s.liveSetTransform(clip.id, { scaleY: Math.max(0.02, (2 * Math.abs(ly)) / r.unitH) });
        } else {
          s.liveSetTransform(clip.id, { scaleX: Math.max(0.02, (2 * Math.abs(lx)) / r.unitW) });
        }
      } else if (d.mode.type === "rotate") {
        const ang = Math.atan2(p.y - r.cy, p.x - r.cx) + Math.PI / 2;
        s.liveSetTransform(clip.id, { rotation: (ang * 180) / Math.PI });
      }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, clip, monitor, project.settings.width, project.settings.height]);

  if (!active || !clip || !monitor)
    return <div ref={rootRef} className="tf-gizmo" style={{ display: "none" }} />;

  const fw = project.settings.width,
    fh = project.settings.height;
  const { corners, top } = clipCorners(clip.transform, src.w, src.h, fw, fh, fitForClip(clip));
  const toScreen = (p: { x: number; y: number }) => bare(wrapAt(monitor, framePoint(p.x, p.y)));
  const sc = corners.map(toScreen);
  const st = toScreen(top);
  const poly = sc.map((p) => `${p.x},${p.y}`).join(" ");

  // Edge-midpoint handles (top/right/bottom/left) for single-axis resize. Each is shown only when its
  // edge is long enough on screen to fit a handle between the two corner handles — so a tiny clip shows
  // just the corners + rotate (no cramped, overlapping mid-handles), and they reappear as it grows.
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y);
  const MIN_EDGE_PX = 34;
  const edges = [
    { edge: 0, a: sc[0], b: sc[1] }, // top
    { edge: 1, a: sc[1], b: sc[2] }, // right
    { edge: 2, a: sc[2], b: sc[3] }, // bottom
    { edge: 3, a: sc[3], b: sc[0] }, // left
  ]
    .map((e) => ({
      edge: e.edge,
      mid: { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 },
      len: dist(e.a, e.b),
    }))
    .filter((e) => e.len >= MIN_EDGE_PX);

  const begin = (mode: NonNullable<DragMode>, e: React.PointerEvent) => {
    e.stopPropagation();
    useEditor.getState().snapshotHistory();
    dragRef.current = {
      mode,
      orig: { ...clip.transform },
      startProj: toProj(e.clientX, e.clientY),
    };
  };

  return (
    <div ref={rootRef} className="tf-gizmo">
      <svg className="tf-svg" width="100%" height="100%">
        <polygon
          className="tf-body"
          points={poly}
          onPointerDown={(e) => begin({ type: "move" }, e)}
        />
        <polygon className="tf-outline" points={poly} />
        <line
          className="tf-rot-stem"
          x1={(sc[0].x + sc[1].x) / 2}
          y1={(sc[0].y + sc[1].y) / 2}
          x2={st.x}
          y2={st.y}
        />
        <circle
          className="tf-rot"
          cx={st.x}
          cy={st.y}
          r={6}
          onPointerDown={(e) => begin({ type: "rotate" }, e)}
        />
        {sc.map((p, i) => (
          <rect
            key={i}
            className="tf-handle"
            x={p.x - 5}
            y={p.y - 5}
            width={10}
            height={10}
            onPointerDown={(e) => begin({ type: "scale", corner: i }, e)}
          />
        ))}
        {edges.map((e) => (
          <rect
            key={`edge-${e.edge}`}
            className="tf-handle tf-handle-edge"
            x={e.mid.x - 5}
            y={e.mid.y - 5}
            width={10}
            height={10}
            onPointerDown={(ev) => begin({ type: "scaleEdge", edge: e.edge }, ev)}
          />
        ))}
      </svg>
    </div>
  );
}
