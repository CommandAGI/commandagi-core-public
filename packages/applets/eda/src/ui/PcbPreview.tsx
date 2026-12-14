"use client";

// Read-only PCB preview — fetches a .kicad_pcb's text, imports it (`model/kicad-import.ts`), fills its
// zones and renders the board fit-to-container on a <canvas> via the same pure drawPcb() the full
// editor uses. No toolbar,
// no interactivity (optional wheel-zoom / drag-pan). Keeps the KiCad layer colors (functional), so a
// tile shows the actual board even without room for the editor. Lazily imported by the viewer surface
// so the eda render code stays out of the base tile bundle.

import { useEffect, useRef, useState, useCallback } from "react";
import { projectBoard, type DocumentBoard } from "../lib/model/board-view";
import { importKicad } from "../model/kicad-import";
import { fillZones } from "../lib/engine/zone-fill";
import { drawPcb, type PcbRenderOpts } from "./render/pcb-render";
import { View2D, point } from "@commandagi/2d-core/2d/view";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { boardBBox } from "./render/pcb-bbox";
import { useTranslations } from "../messages";

interface Props {
  url: string;
  className?: string;
}

export default function PcbPreview({ url, className }: Props) {
  const t = useTranslations("editors.eda.pcbPreview");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<DocumentBoard | null>(null);
  const visibleRef = useRef<Set<string>>(new Set());
  const view = useRef<View2D>(new View2D({ ...View2D.of(1, 1).state, zoom: 10 }));
  const drag = useRef<{ x: number; y: number; view: View2D } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const doc = docRef.current;
    if (!canvas || !wrap || !doc) return;
    const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w === 0 || h === 0) return;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const opts: PcbRenderOpts = {
      visibleLayers: visibleRef.current,
      selectedNet: null,
      selected: new Set(),
      showFootprints: true,
      showZones: true,
      showText: true,
    };
    view.current = view.current.resize(w, h, dpr);
    drawPcb(ctx, doc, view.current, opts, w, h);
  }, []);

  const fit = useCallback(() => {
    const wrap = wrapRef.current;
    const doc = docRef.current;
    if (!wrap || !doc) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w === 0 || h === 0) return;
    // Fit to everything we draw, not just the Edge.Cuts outline doc.bbox() prefers (see boardBBox).
    const b = boardBBox(doc, visibleRef.current);
    const bw = Math.max(b.maxX - b.minX, 1);
    const bh = Math.max(b.maxY - b.minY, 1);
    view.current = view.current
      .resize(w, h, (typeof window !== "undefined" && window.devicePixelRatio) || 1)
      .fit({ x: b.minX, y: b.minY, width: bw, height: bh }, Math.min(w, h) * 0.05, Number.MAX_SAFE_INTEGER);
    draw();
  }, [draw]);

  // Fetch + parse the board, pick the default visible layers (copper + edge + silk), fit & draw.
  useEffect(() => {
    let alive = true;
    setError(null);
    setReady(false);
    fetch(url)
      .then((r) => r.text())
      .then((txt) => {
        if (!alive) return;
        const doc = projectBoard(importKicad({ pcbText: txt }, { id: "preview" }).graph);
        fillZones(doc);
        docRef.current = doc;
        const present = new Set<string>();
        doc.tracks().forEach((track) => present.add(track.layer));
        doc.arcs().forEach((a) => present.add(a.layer));
        doc.graphics().forEach((g) => present.add(g.layer));
        doc.footprintGraphics().forEach((g) => present.add(g.layer));
        doc.zones().forEach((z) => z.filledPolygons.forEach((f) => present.add(f.layer)));
        doc
          .footprints()
          .forEach((f) => f.pads.forEach((p) => p.layers.forEach((l) => present.add(l))));
        const def = new Set<string>();
        present.forEach((l) => {
          if (l.endsWith(".Cu") || l === "Edge.Cuts" || l === "F.SilkS" || l === "B.SilkS")
            def.add(l);
        });
        visibleRef.current = def;
        setReady(true);
        requestAnimationFrame(() => fit());
      })
      .catch((e: unknown) => {
        if (alive) setError(String((e as Error)?.message || e));
      });
    return () => {
      alive = false;
    };
  }, [url, fit]);

  // Re-fit on container resize (the board should always fill its tile).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [fit]);

  useTrackpadGestures(canvasRef, {
    onZoom(factor, cursor) {
      const doc = docRef.current;
      const wrap = wrapRef.current;
      if (!doc || !wrap) return;
      const r = wrap.getBoundingClientRect();
      view.current = view.current.zoomAt(
        point("client", cursor.clientX - r.left, cursor.clientY - r.top),
        factor,
        { min: 0.05, max: 5000 },
      );
      draw();
    },
    onPan(dx, dy) {
      if (!docRef.current) return;
      view.current = view.current.panBy(dx, dy);
      draw();
    },
  });

  if (error) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center p-4 text-center text-xs">
        {t("error")}
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      className={className ?? "relative h-full w-full"}
      style={{ touchAction: "none" }}
    >
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, view: view.current };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          view.current = d.view.panBy(e.clientX - d.x, e.clientY - d.y);
          draw();
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      />
      {!ready && (
        <div className="text-muted absolute inset-0 grid place-items-center text-xs">
          {t("loading")}
        </div>
      )}
    </div>
  );
}
