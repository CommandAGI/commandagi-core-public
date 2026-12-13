// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../state/store";
import { findClip } from "../../project";
import { clipCorners, fitForClip } from "../core/clipGeometry";
import { effectiveTransform } from "../../keyframes";
import { clamp } from "../../utils";
import {
  apply,
  bare,
  framePoint,
  measureMonitor,
  uvPoint,
  uvToWrap,
  wrapAt,
  wrapOf,
  wrapToUv,
  type Monitor,
} from "../core/viewport";
import type { Vec2 } from "@commandagi/2d-core/2d/geometry";
import type { Transform2D } from "@commandagi/2d-core/2d/view";
type Mode = "move" | "w" | "h" | "wh" | null;

/**
 * On-canvas editor for a clip's Shape Mask. Draws the mask boundary mapped
 * through the clip's on-screen quad, with handles to move the centre and resize
 * width/height. Mask params live in clip content-UV space (0..1).
 */
export function MaskOverlay(): React.ReactElement | null {
  const rootRef = useRef<HTMLDivElement>(null);
  const project = useEditor((s) => s.project);
  const assets = useEditor((s) => s.assets);
  const selId = useEditor((s) => s.selectedClipIds[0]);
  const playing = useEditor((s) => s.playing);
  const currentTime = useEditor((s) => s.currentTime);
  const viewerMode = useEditor((s) => s.viewerMode);
  const rightTab = useEditor((s) => s.rightTab);
  const [, force] = useState(0);
  const dragRef = useRef<Mode>(null);

  const found = selId ? findClip(project, selId) : null;
  const clip = found?.clip;
  const mask = clip?.effects.find((e) => e.type === "mask" && e.enabled);
  // The effects controls now live as a section inside the consolidated Sequence inspector, so the
  // on-canvas mask editor is available whenever that clip inspector (Sequence tab) is open.
  const active =
    !!clip && !!mask && !playing && viewerMode === "program" && rightTab === "controls";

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

  /**
   * The clip's content space, as a pair of transforms.
   *
   * A clip's on-screen quad is its frame rectangle rotated and scaled, so the map from content UV
   * (0..1, what a mask's `cx`/`cy`/`width`/`height` are stored in) to the wrapper's box is AFFINE —
   * the quad's two edge vectors are the matrix. Both directions therefore come from the substrate,
   * and a degenerate quad (a clip scaled to nothing on one axis) makes the inverse null instead of
   * dividing by a substituted 1 and reporting coordinates that mean nothing.
   */
  const uv: {
    toWrap: Transform2D<"uv", "client">;
    toUv: Transform2D<"client", "uv">;
  } | null = (() => {
    if (!clip || !monitor) return null;
    const asset = clip.assetId ? assets[clip.assetId] : undefined;
    const sw =
      (clip.kind === "image" || clip.kind === "video") && asset
        ? asset.width
        : project.settings.width;
    const sh =
      (clip.kind === "image" || clip.kind === "video") && asset
        ? asset.height
        : project.settings.height;
    const tr = effectiveTransform(clip, clamp(currentTime - clip.start, 0, clip.duration));
    const { corners } = clipCorners(
      tr,
      sw,
      sh,
      project.settings.width,
      project.settings.height,
      fitForClip(clip),
    );
    const onScreen = corners.map((c: Vec2) => bare(wrapAt(monitor, framePoint(c.x, c.y)))) as [
      Vec2,
      Vec2,
      Vec2,
      Vec2,
    ];
    const toUv = wrapToUv(onScreen);
    if (!toUv) return null;
    return { toWrap: uvToWrap(onScreen), toUv };
  })();

  /** content-uv (0..1) -> the wrapper's box. */
  const uvToScreen = (u: number, v: number): Vec2 => bare(apply(uv!.toWrap, uvPoint(u, v)));

  /** A pointer event -> content-uv. */
  const screenToUv = (clientX: number, clientY: number): Vec2 =>
    bare(apply(uv!.toUv, wrapOf(monitor!, { clientX, clientY })));

  useEffect(() => {
    if (!active || !clip || !mask || !uv) return;
    const onMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      const at = screenToUv(e.clientX, e.clientY);
      const p = mask.params;
      const cx = p.cx ?? 0.5,
        cy = p.cy ?? 0.5;
      const patch: Record<string, number> = {};
      if (dragRef.current === "move") {
        patch.cx = clamp(at.x, -0.2, 1.2);
        patch.cy = clamp(at.y, -0.2, 1.2);
      }
      if (dragRef.current === "w" || dragRef.current === "wh")
        patch.width = clamp(Math.abs(at.x - cx) * 2, 0.02, 2);
      if (dragRef.current === "h" || dragRef.current === "wh")
        patch.height = clamp(Math.abs(at.y - cy) * 2, 0.02, 2);
      useEditor.getState().liveSetEffectParams(clip.id, mask.id, patch);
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
  }, [active, clip, mask, uv]);

  if (!active || !clip || !mask || !uv)
    return <div ref={rootRef} className="mask-overlay" style={{ display: "none" }} />;

  const p = mask.params;
  const cx = p.cx ?? 0.5,
    cy = p.cy ?? 0.5,
    w = p.width ?? 0.6,
    h = p.height ?? 0.6;
  const isEllipse = (p.shape ?? 1) >= 0.5;
  const begin = (mode: Mode, e: React.PointerEvent) => {
    e.stopPropagation();
    useEditor.getState().snapshotHistory();
    dragRef.current = mode;
  };

  // Boundary path in screen space.
  let pathPts: Vec2[];
  if (isEllipse) {
    pathPts = Array.from({ length: 48 }, (_, i) => {
      const a = (i / 48) * Math.PI * 2;
      return uvToScreen(cx + (w / 2) * Math.cos(a), cy + (h / 2) * Math.sin(a));
    });
  } else {
    pathPts = [
      uvToScreen(cx - w / 2, cy - h / 2),
      uvToScreen(cx + w / 2, cy - h / 2),
      uvToScreen(cx + w / 2, cy + h / 2),
      uvToScreen(cx - w / 2, cy + h / 2),
    ];
  }
  const poly = pathPts.map((q) => `${q.x},${q.y}`).join(" ");
  const ctr = uvToScreen(cx, cy);
  const right = uvToScreen(cx + w / 2, cy);
  const bottom = uvToScreen(cx, cy + h / 2);
  const corner = uvToScreen(cx + w / 2, cy + h / 2);

  return (
    <div ref={rootRef} className="mask-overlay">
      <svg className="mask-svg" width="100%" height="100%">
        <polygon className="mask-shape" points={poly} />
        <circle
          className="mask-handle move"
          cx={ctr.x}
          cy={ctr.y}
          r={7}
          onPointerDown={(e) => begin("move", e)}
        />
        <rect
          className="mask-handle"
          x={right.x - 5}
          y={right.y - 5}
          width={10}
          height={10}
          onPointerDown={(e) => begin("w", e)}
        />
        <rect
          className="mask-handle"
          x={bottom.x - 5}
          y={bottom.y - 5}
          width={10}
          height={10}
          onPointerDown={(e) => begin("h", e)}
        />
        <rect
          className="mask-handle corner"
          x={corner.x - 5}
          y={corner.y - 5}
          width={10}
          height={10}
          onPointerDown={(e) => begin("wh", e)}
        />
      </svg>
      <div className="mask-hint">Mask · drag centre to move · edges/corner to resize</div>
    </div>
  );
}
