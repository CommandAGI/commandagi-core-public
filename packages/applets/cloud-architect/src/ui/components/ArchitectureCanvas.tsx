"use client";
// CENTER · the architecture diagram — the primary canvas. It PROJECTS the CloudSystem: provider
// swimlanes, resource cards laid out holistic→detailed left→right by dependency depth, and relation
// edges drawn beneath the cards. Cards are real HTML (house icons + squircle + tokens) positioned over
// an SVG lane/edge layer; a single transform on the stage keeps both aligned under pan + zoom. Strict
// monochrome — selection uses the app accent; only diagnostics carry status color.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "../intl";
import { Button, Icons, cn, type IconProps } from "@commandagi/ui";
import { ShellBackground } from "@commandagi/ui";
import { track } from "@commandagi/appkit-ui/host";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { useCloud } from "../lib/store";
import {
  PROVIDER_LABEL,
  categoryOf,
  formatResourceRef,
  terraformBadge,
  type CloudProvider,
} from "@commandagi/app-cloud-architect/model";
import { NODE_W, NODE_H, layoutGraph } from "@commandagi/app-cloud-architect/arrange";

type IconC = (p: IconProps) => React.ReactNode;
const CATEGORY_ICON: Record<string, IconC> = {
  Network: Icons.Globe,
  Compute: Icons.Box,
  Database: Icons.Layers,
  Storage: Icons.Archive,
  Identity: Icons.Key,
  Edge: Icons.Globe,
  Messaging: Icons.Message,
  Observability: Icons.Chart,
  Interface: Icons.Box,
  Module: Icons.Folder,
  Resource: Icons.Box,
};
const iconFor = (category: string): IconC => CATEGORY_ICON[category] ?? Icons.Box;

interface View {
  scale: number;
  tx: number;
  ty: number;
}

export function ArchitectureCanvas() {
  const t = useTranslations("app.cloud.architectureCanvas");
  const system = useCloud((s) => s.system);
  const selection = useCloud((s) => s.selection);
  const select = useCloud((s) => s.select);
  const files = useCloud((s) => s.files);
  const root = useCloud((s) => s.root);
  const addFile = useCloud((s) => s.addFile);
  const seedSample = useCloud((s) => s.seedSample);

  const layout = useMemo(() => layoutGraph(system), [system]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 });
  const pan = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);

  // Fit the whole diagram into view whenever its size changes.
  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw === 0 || ch === 0) return;
    const scale = Math.min(1, Math.min((cw - 48) / layout.width, (ch - 48) / layout.height));
    const s = Math.max(0.2, scale);
    setView({ scale: s, tx: (cw - layout.width * s) / 2, ty: 24 });
  }, [layout.width, layout.height]);

  useEffect(() => {
    fit();
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  const zoom = (factor: number, cursor?: { clientX: number; clientY: number }) => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = cursor ? cursor.clientX - rect.left : el.clientWidth / 2;
    const cy = cursor ? cursor.clientY - rect.top : el.clientHeight / 2;
    setView((v) => {
      const s = Math.min(2.5, Math.max(0.2, v.scale * factor));
      const k = s / v.scale;
      return { scale: s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
    });
  };

  useTrackpadGestures(wrapRef, {
    onZoom(factor, cursor) {
      zoom(factor, cursor);
    },
    onPan(dx, dy) {
      setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
    },
  });

  // Neighborhood of the selection (for edge/card dimming).
  const connected = useMemo(() => {
    if (!selection) return null;
    const set = new Set<string>([selection]);
    for (const rel of system.relations) {
      const from = formatResourceRef(rel.from);
      const to = formatResourceRef(rel.to);
      if (from === selection) set.add(to);
      if (to === selection) set.add(from);
    }
    return set;
  }, [selection, system.relations]);

  // The dotted-grid backdrop lives in the shell's full-bleed BACKGROUND LAYER (behind the frosted-glass
  // panes), not on the interactive wrap — so the grid bleeds edge to edge and shows through the RHS /
  // bottom panes blurred, while the diagram itself stays in the gutter-respecting foreground. See
  // ShellBackground.tsx. The wrap below is therefore transparent; only the diagram + edges paint on it.
  const gridBackdrop = (
    <ShellBackground>
      <div
        className="bg-bg-elev absolute inset-0"
        style={{
          backgroundImage: "radial-gradient(var(--line) 0.5px, transparent 0.5px)",
          backgroundSize: "22px 22px",
        }}
      />
    </ShellBackground>
  );

  // An empty FOLDER and an empty ARCHITECTURE are different situations with different next actions, so
  // they are two surfaces. The first one is also where the sample stack now lives: it used to be
  // written into the Drive automatically whenever a project looked empty, which minted five files
  // nobody asked for. It is an explicit choice here, offered beside the ordinary "add a file".
  if (files.length === 0) {
    return (
      <>
        {gridBackdrop}
        <div className="text-muted grid h-full place-items-center px-6 text-sm">
          <div className="max-w-sm text-center">
            <Icons.Building className="text-muted mx-auto mb-3 h-8 w-8" />
            <p className="text-text-soft">
              {root
                ? t.rich("empty.filesWithRoot", {
                    name: root.name,
                    strong: (chunks) => (
                      <span className="text-text-strong font-medium">{chunks}</span>
                    ),
                  })
                : t("empty.filesNoRoot")}
            </p>
            <p className="mt-1">
              {t.rich("empty.filesHint", {
                code: (chunks) => (
                  <code className="bg-panel-2 rounded px-1 py-0.5 text-xs">{chunks}</code>
                ),
              })}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                onClick={() => {
                  track("cloud_file_added", { nodeId: root?.id ?? null, from: "empty_canvas" });
                  void addFile("main.tf");
                }}
              >
                {t("empty.newFileAction")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  track("cloud_sample_seeded", { nodeId: root?.id ?? null });
                  void seedSample();
                }}
              >
                {t("empty.sampleAction")}
              </Button>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (system.resources.length === 0) {
    return (
      <>
        {gridBackdrop}
        <div className="text-muted grid h-full place-items-center text-sm">
          <div className="max-w-xs text-center">
            <Icons.Building className="text-muted mx-auto mb-3 h-8 w-8" />
            <p className="text-text-soft">{t("emptyGraph.title")}</p>
            <p className="mt-1">
              {t.rich("emptyGraph.hint", {
                code: (chunks) => (
                  <code className="bg-panel-2 rounded px-1 py-0.5 text-xs">{chunks}</code>
                ),
              })}
            </p>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {gridBackdrop}
      <div
        ref={wrapRef}
        className="relative h-full w-full overflow-hidden"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const target = e.target as HTMLElement;
          if (target.closest("[data-node]")) return; // let cards handle their own clicks
          pan.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!pan.current) return;
          // Read the event in the handler; a state updater is a callback React runs later, and an event
          // read from inside one is reading a value the handler no longer owns.
          const dx = e.clientX - pan.current.x;
          const dy = e.clientY - pan.current.y;
          const from = pan.current;
          setView((v) => ({ ...v, tx: from.tx + dx, ty: from.ty + dy }));
        }}
        onPointerUp={() => (pan.current = null)}
        onPointerCancel={() => (pan.current = null)}
        onLostPointerCapture={() => (pan.current = null)}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
          }}
        >
          <svg
            width={layout.width}
            height={layout.height}
            className="absolute left-0 top-0 overflow-visible"
          >
            <defs>
              <marker
                id="ca-arrow"
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3.5"
                orient="auto"
              >
                <path d="M0,0 L7,3.5 L0,7 Z" style={{ fill: "var(--line-strong)" }} />
              </marker>
              <marker
                id="ca-arrow-hot"
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3.5"
                orient="auto"
              >
                <path d="M0,0 L7,3.5 L0,7 Z" style={{ fill: "var(--accent)" }} />
              </marker>
            </defs>

            {/* Provider swimlanes */}
            {layout.lanes.map((lane) => (
              <g key={lane.provider}>
                <rect
                  x={8}
                  y={lane.y}
                  width={layout.width - 16}
                  height={lane.height}
                  rx={14}
                  style={{ fill: "var(--panel)", fillOpacity: 0.5, stroke: "var(--line)" }}
                />
                <text
                  x={22}
                  y={lane.y + 18}
                  style={{ fill: "var(--muted)" }}
                  className="text-xs font-semibold uppercase tracking-wide"
                >
                  {PROVIDER_LABEL[lane.provider as CloudProvider]}
                </text>
              </g>
            ))}

            {/* Relation edges */}
            {layout.edges.map((e, i) => {
              const hot = connected ? connected.has(e.fromKey) && connected.has(e.toKey) : false;
              const dim = connected ? !hot : false;
              const mx = (e.x1 + e.x2) / 2;
              const d = `M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2} ${e.y2}`;
              return (
                <path
                  key={i}
                  d={d}
                  fill="none"
                  style={{
                    stroke: hot ? "var(--accent)" : "var(--line-strong)",
                    strokeWidth: hot ? 2 : 1.25,
                    opacity: dim ? 0.18 : 1,
                  }}
                  markerEnd={`url(#${hot ? "ca-arrow-hot" : "ca-arrow"})`}
                />
              );
            })}
          </svg>

          {/* Resource cards */}
          {layout.nodes.map((n) => {
            const category = categoryOf(n.ref.kind, n.origin.source === "uml" ? n.origin.stereotype : undefined);
            const Icon = iconFor(category);
            const selected = selection === n.key;
            const dim = connected ? !connected.has(n.key) : false;
            const badge = terraformBadge(n);
            return (
              <button
                key={n.key}
                data-node
                type="button"
                onClick={() => select(selected ? null : n.key)}
                className={cn(
                  "bg-panel absolute flex flex-col justify-center gap-0.5 rounded-2xl border px-3 text-left shadow-sm transition-colors",
                  selected
                    ? "border-accent ring-accent ring-1"
                    : "border-line hover:border-line-strong",
                  dim && "opacity-40",
                )}
                style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
                title={n.ref.id}
              >
                <div className="flex items-center gap-1.5">
                  <Icon className="text-muted h-3.5 w-3.5 shrink-0" />
                  <span className="text-text-strong truncate text-sm font-semibold">{n.label}</span>
                  {badge === "data" && (
                    <span className="bg-panel-2 text-muted rounded px-1 text-xs uppercase">
                      {t("node.kindData")}
                    </span>
                  )}
                  {badge === "module" && (
                    <span className="bg-panel-2 text-muted rounded px-1 text-xs uppercase">
                      {t("node.kindModule")}
                    </span>
                  )}
                </div>
                <span className="text-muted truncate text-xs">{n.ref.kind}</span>
              </button>
            );
          })}
        </div>

        {/* Zoom controls */}
        <div className="border-line bg-panel absolute bottom-3 right-3 flex flex-col overflow-hidden rounded-2xl border">
          <button
            type="button"
            onClick={() => zoom(1.1)}
            className="text-muted hover:bg-panel-2 hover:text-text-strong grid h-11 w-11 place-items-center"
            title={t("controls.zoomIn")}
            aria-label={t("controls.zoomIn")}
          >
            <Icons.Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => zoom(0.9)}
            className="border-line text-muted hover:bg-panel-2 hover:text-text-strong grid h-11 w-11 place-items-center border-t"
            title={t("controls.zoomOut")}
            aria-label={t("controls.zoomOut")}
          >
            <Icons.Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={fit}
            className="border-line text-muted hover:bg-panel-2 hover:text-text-strong grid h-11 w-11 place-items-center border-t"
            title={t("controls.fitTitle")}
            aria-label={t("controls.fitAriaLabel")}
          >
            <Icons.Maximize className="h-4 w-4" />
          </button>
        </div>

        <div className="bg-panel/80 text-muted pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-4.75rem)] truncate rounded-md px-2 py-1 text-xs">
          {t("status.summary", { resources: system.resources.length, links: system.relations.length })}
        </div>
      </div>
    </>
  );
}
