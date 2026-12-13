"use client";
// Small shared presentational primitives for the geoeconomics panels — kept tiny + composable so each
// tab stays a focused component (spec §21: no giant conditional panels).

import type { ReactElement } from "react";
import { useTranslations } from "../intl";
import { Icons, cn, type IconProps } from "@commandagi/ui";
import type { ValueQuality } from "@commandagi/app-geoeconomics/schemas";
import { isDirectory, type NodeType } from "@commandagi/node-kinds";
import { FILE_TYPES, geoTypeForNodeType } from "@commandagi/app-geoeconomics/schemas";

/** Resolve a semantic icon key to a house icon (falls back to a file glyph). */
export function GeoIcon({ name, className }: { name: string; className?: string }) {
  const Comp = ((Icons as unknown as Record<string, (p: IconProps) => ReactElement>)[name] ??
    Icons.FileText) as (p: IconProps) => ReactElement;
  return <Comp className={className} />;
}

/** Icon for a file by its geo type (or a folder). */
export function FileGlyph({
  type,
  className,
}: {
  type: NodeType;
  className?: string;
}) {
  if (isDirectory(type)) return <Icons.Folder className={className} />;
  const key = geoTypeForNodeType(type);
  return <GeoIcon name={key ? FILE_TYPES[key].icon : "FileText"} className={className} />;
}

export function PanelScroll({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn("cagi-scroll h-full overflow-y-auto", className)}>{children}</div>;
}

export function SectionLabel({
  children,
  right,
}: {
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-1 mt-3 flex items-center justify-between px-3 first:mt-2">
      <span className="text-muted text-xs font-semibold uppercase tracking-wider">{children}</span>
      {right}
    </div>
  );
}

export function EmptyState({
  icon = "Info",
  title,
  hint,
}: {
  icon?: string;
  title: string;
  hint?: string;
}) {
  return (
    <div className="grid h-full place-items-center px-6 text-center">
      <div className="max-w-[16rem]">
        <GeoIcon name={icon} className="text-muted mx-auto mb-2 h-7 w-7" />
        <p className="text-text-strong text-sm font-medium">{title}</p>
        {hint && <p className="text-muted mt-1 text-xs">{hint}</p>}
      </div>
    </div>
  );
}

/** A label/value row for the inspector + configure panels. */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-3 py-1.5">
      <span className="text-muted shrink-0 text-xs">{label}</span>
      <span className="text-text-strong min-w-0 truncate text-right text-sm">{children}</span>
    </div>
  );
}

export function Row({
  active,
  onClick,
  children,
  indent = 0,
}: {
  active?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
  indent?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ paddingLeft: 12 + indent * 14 }}
      className={cn(
        "flex w-full items-center gap-2 py-1.5 pr-3 text-left text-sm transition-colors",
        active
          ? "bg-panel-2/50 text-text-strong"
          : "text-text-soft hover:bg-panel-2/30 hover:text-text-strong",
      )}
    >
      {children}
    </button>
  );
}

export function QualityDot({ quality }: { quality: ValueQuality | "mixed" }) {
  const t = useTranslations("app.geo.shared");
  const color =
    quality === "observed"
      ? "bg-good"
      : quality === "missing"
        ? "bg-bad"
        : quality === "simulated" || quality === "forecast"
          ? "bg-warn"
          : "bg-text-soft";
  const label = quality === "mixed" ? t("qualityMixed") : t(`quality.${quality}`);
  return (
    <span className="text-muted inline-flex items-center gap-1 text-xs" title={label}>
      <span className={cn("h-2 w-2 rounded-full", color)} />
      {label}
    </span>
  );
}

export function Sparkline({ points, className }: { points: number[]; className?: string }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const w = 120;
  const h = 28;
  const d = points
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"}${((i / (points.length - 1)) * w).toFixed(1)} ${(h - ((p - min) / span) * h).toFixed(1)}`,
    )
    .join("");
  return (
    <svg width={w} height={h} className={cn("text-accent", className)} fill="none">
      <path d={d} stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}
