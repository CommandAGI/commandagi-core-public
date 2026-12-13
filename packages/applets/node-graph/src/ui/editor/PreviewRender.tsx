"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Icons } from "@commandagi/ui";
import { useFormatContext } from "@commandagi/appkit-ui/intl";
import { formatMaxDecimal, formatNumber, type FormatContext } from "@commandagi/primitives/format";
import type { NGPreview } from "../types";

/**
 * Renders an `NGPreview` payload — the one shared value-viewer used by socket tooltips, pinned
 * preview popovers, inline Viewer-node bodies, and the bottom data tier. Dispatches on payload type:
 *   raster→<img>, waveform→mini canvas, frames→thumbnail row, midi→tiny piano-roll, number/text→
 *   formatted, json→pretty. All neutral fills (no hue); loading/error are handled first.
 */
export function PreviewRender({
  preview,
  className,
  compact,
}: {
  preview: NGPreview | null | undefined;
  className?: string;
  compact?: boolean;
}) {
  const fmt = useFormatContext();
  const t = useTranslations("app.nodegraph.previewRender");
  if (!preview) {
    return <Empty className={className} label={t("noValue")} />;
  }
  if (preview.loading) {
    return (
      <div className={cn("text-text-soft flex items-center gap-1.5 text-xs", className)}>
        <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
        <span>{t("evaluating")}</span>
      </div>
    );
  }
  if (preview.error) {
    return (
      <div className={cn("text-bad flex items-center gap-1.5 text-xs", className)}>
        <Icons.Info className="h-3.5 w-3.5" />
        <span className="truncate">{preview.error}</span>
      </div>
    );
  }

  if (preview.raster) {
    return (
      <img
        src={preview.raster}
        alt={t("previewAlt")}
        className={cn(
          "border-line max-h-full max-w-full rounded-md border object-contain",
          className,
        )}
        style={{ imageRendering: "auto" }}
        draggable={false}
      />
    );
  }
  if (preview.frames?.length) {
    return (
      <div className={cn("flex gap-1 overflow-x-auto", className)}>
        {preview.frames.map((f, i) => (
          <img
            key={i}
            src={f}
            alt={t("frameAlt", { index: i })}
            className="border-line h-full max-h-16 shrink-0 rounded border object-cover"
            draggable={false}
          />
        ))}
      </div>
    );
  }
  if (preview.waveform?.length) {
    return <WaveformMini samples={preview.waveform} className={className} />;
  }
  if (preview.midi) {
    return <PianoRoll midi={preview.midi} className={className} />;
  }
  if (preview.number != null) {
    return (
      <div
        className={cn(
          "text-text font-medium tabular-nums",
          compact ? "text-sm" : "text-lg",
          className,
        )}
      >
        {numberLabel(preview.number, fmt)}
      </div>
    );
  }
  if (preview.text != null) {
    return (
      <div className={cn("text-text whitespace-pre-wrap break-words text-xs", className)}>
        {compact && preview.text.length > 160 ? preview.text.slice(0, 159) + "…" : preview.text}
      </div>
    );
  }
  if (preview.json !== undefined) {
    return (
      <pre
        className={cn(
          "bg-panel text-text-soft max-h-full overflow-auto rounded-md p-2 text-xs leading-snug",
          className,
        )}
      >
        {safeJson(preview.json)}
      </pre>
    );
  }
  return <Empty className={className} label={preview.type || "empty"} />;
}

function Empty({ className, label }: { className?: string; label: string }) {
  return (
    <div
      className={cn("text-text-soft/70 flex items-center justify-center text-xs italic", className)}
    >
      {label}
    </div>
  );
}

/**
 * A previewed scalar, in the viewer's locale.
 *
 * The integer/fractional split is kept: a count reads as a grouped whole number, a measurement keeps its
 * precision — four fraction digits, which is the precision this dock originally spelled and which `auto`
 * (Intl's default ceiling of three) quietly rounded away. `formatMaxDecimal` is the ceiling form, so a
 * value that needs fewer digits is not padded with zeros.
 */
function numberLabel(n: number, fmt: FormatContext): string {
  return Number.isInteger(n) ? formatNumber(n, fmt, "integer") : formatMaxDecimal(n, fmt, 4);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

// ── waveform: neutral bars on a small canvas ──────────────────────────────────────────────────────

function WaveformMini({ samples, className }: { samples: number[]; className?: string }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth || 160;
    const h = c.clientHeight || 40;
    c.width = Math.floor(w * dpr);
    c.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const color = getComputedStyle(c).getPropertyValue("--text-soft").trim() || "#71717a";
    ctx.fillStyle = color;
    const n = samples.length;
    if (!n) return;
    // normalize amplitude
    let max = 0;
    for (const s of samples) max = Math.max(max, Math.abs(s));
    const norm = max > 0 ? 1 / max : 1;
    const bars = Math.min(n, Math.max(24, Math.floor(w / 3)));
    const bw = w / bars;
    const mid = h / 2;
    for (let i = 0; i < bars; i++) {
      const idx = Math.floor((i / bars) * n);
      const a = Math.abs(samples[idx] ?? 0) * norm;
      const bh = Math.max(1, a * (h - 2));
      ctx.fillRect(i * bw + bw * 0.15, mid - bh / 2, bw * 0.7, bh);
    }
  }, [samples]);
  return <canvas ref={ref} className={cn("h-full w-full", className)} style={{ minHeight: 36 }} />;
}

// ── midi: tiny piano-roll (neutral rects) ─────────────────────────────────────────────────────────

function PianoRoll({
  midi,
  className,
}: {
  midi: NonNullable<NGPreview["midi"]>;
  className?: string;
}) {
  const t = useTranslations("app.nodegraph.previewRender");
  const notes = midi.notes ?? [];
  if (!notes.length) return <Empty className={className} label={t("emptyMidi")} />;
  let minP = Infinity,
    maxP = -Infinity,
    end = midi.length ?? 0;
  for (const nt of notes) {
    minP = Math.min(minP, nt.pitch);
    maxP = Math.max(maxP, nt.pitch);
    end = Math.max(end, nt.start + nt.dur);
  }
  const pitchRange = Math.max(1, maxP - minP + 1);
  const len = Math.max(1, end);
  return (
    <svg
      viewBox={`0 0 100 ${Math.max(24, pitchRange * 3)}`}
      preserveAspectRatio="none"
      className={cn("bg-panel h-full w-full rounded-md", className)}
    >
      {notes.map((nt, i) => {
        const x = (nt.start / len) * 100;
        const w = Math.max(0.6, (nt.dur / len) * 100);
        const row = maxP - nt.pitch;
        const y = row * 3;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={w}
            height={2.4}
            rx={0.6}
            fill="var(--text-soft)"
            fillOpacity={0.85}
          />
        );
      })}
    </svg>
  );
}
