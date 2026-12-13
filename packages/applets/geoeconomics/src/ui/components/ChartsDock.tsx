"use client";
// A CHART over resolved layers — bars + a time series that respond to the shared selection and timeline.
// With an entity selected it shows that entity's values across the given layers and a time series; with
// nothing selected it ranks the primary layer across all entities at the current date.
//
// The layers are a PROP, not a hook call: this renders inside a tile whose trial names its own data source,
// and reading the store's shared stack here would put the same chart under every trial in the cohort.

import { useTranslations } from "../intl";
import { useGeo } from "../lib/store";
import type { ResolvedLayer } from "./useResolvedLayers";
import { countryName, entityLocation } from "@commandagi/app-geoeconomics/world";
import { fmtValue } from "@commandagi/app-geoeconomics/format";
import { EmptyState } from "./shared";
import type { DatasetData } from "@commandagi/app-geoeconomics/schemas";

export function ChartsDock({ layers }: { layers: ResolvedLayer[] }) {
  const t = useTranslations("app.geo.chartsDock");
  const selection = useGeo((s) => s.selection);
  const select = useGeo((s) => s.select);
  const withValues = layers.filter((l) => l.values.size > 0);

  if (withValues.length === 0) {
    return <EmptyState icon="Chart" title={t("emptyTitle")} hint={t("emptyHint")} />;
  }

  const entityId =
    selection &&
    selection.kind !== "file" &&
    selection.kind !== "layer" &&
    selection.kind !== "simulation"
      ? selection.id
      : null;

  return (
    <div className="flex h-full min-h-0">
      {entityId ? (
        <EntityCharts layers={withValues} entity={entityId} />
      ) : (
        <RankingChart layer={withValues[0]!} onSelect={(id) => select({ kind: "country", id })} />
      )}
    </div>
  );
}

/** Selected-entity view: per-layer value bars + a time-series line for the first temporal layer. */
function EntityCharts({ layers, entity }: { layers: ResolvedLayer[]; entity: string }) {
  const t = useTranslations("app.geo.chartsDock");
  const name = entityLocation(entity)?.name ?? entity;
  const series = layers
    .map((l) => ({ l, s: l.dataset ? entitySeries(l.dataset, entity) : [] }))
    .find((x) => x.s.length > 1);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      <div className="text-text-strong text-sm font-semibold">{name}</div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
        {layers.map((l) => {
          const v = l.values.get(entity);
          return (
            <div key={l.path} className="flex items-center gap-2 py-0.5">
              <span className="text-muted w-28 shrink-0 truncate text-xs">
                {l.name}
              </span>
              <div className="bg-panel-2 h-2 flex-1 overflow-hidden rounded">
                <div
                  className="bg-accent h-full"
                  style={{ width: `${v ? Math.round(l.scale.norm(v.value) * 100) : 0}%` }}
                />
              </div>
              <span className="text-text-strong w-16 shrink-0 text-right text-xs tabular-nums">
                {v ? fmtValue(v.value) : "—"}
              </span>
            </div>
          );
        })}
      </div>
      {series && (
        <div className="mt-1">
          <div className="text-muted mb-1 text-xs">
            {t("overTime", { layer: series.l.name })}
          </div>
          <LineChart points={series.s.map((p) => p.v)} labels={series.s.map((p) => p.date)} />
        </div>
      )}
    </div>
  );
}

/** No selection: rank the primary layer's entities at the current date. */
function RankingChart({
  layer,
  onSelect,
}: {
  layer: ResolvedLayer;
  onSelect: (id: string) => void;
}) {
  const rows = Array.from(layer.values.entries())
    .map(([id, v]) => ({ id, value: v.value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 16);
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="text-text-strong mb-1 text-sm font-semibold">
        {layer.name}{" "}
        <span className="text-muted text-xs font-normal">· {layer.units}</span>
      </div>
      {rows.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => onSelect(r.id)}
          className="flex w-full items-center gap-2 py-0.5 text-left hover:opacity-80"
        >
          <span className="text-muted w-24 shrink-0 truncate text-xs">
            {entityLocation(r.id)?.name ?? countryName(r.id)}
          </span>
          <div className="bg-panel-2 h-2.5 flex-1 overflow-hidden rounded">
            <div
              className="bg-accent h-full"
              style={{ width: `${Math.round((Math.abs(r.value) / max) * 100)}%` }}
            />
          </div>
          <span className="text-text-strong w-16 shrink-0 text-right text-xs tabular-nums">
            {fmtValue(r.value)}
          </span>
        </button>
      ))}
    </div>
  );
}

function LineChart({ points, labels }: { points: number[]; labels: string[] }) {
  if (points.length < 2) return null;
  const w = 320;
  const h = 90;
  const pad = 4;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const x = (i: number) => pad + (i / (points.length - 1)) * (w - 2 * pad);
  const y = (v: number) => h - pad - ((v - min) / span) * (h - 2 * pad);
  const d = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p).toFixed(1)}`)
    .join("");
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="text-accent w-full max-w-md"
      preserveAspectRatio="none"
      style={{ height: 90 }}
    >
      <path d={`${d}`} fill="none" stroke="currentColor" strokeWidth={1.5} />
      <text x={pad} y={10} className="fill-muted text-xs">
        {fmtValue(max)}
      </text>
      <text x={pad} y={h - 1} className="fill-muted text-xs">
        {labels[0]}
      </text>
      <text x={w - pad} y={h - 1} textAnchor="end" className="fill-muted text-xs">
        {labels.at(-1)}
      </text>
    </svg>
  );
}

function entitySeries(ds: DatasetData, entity: string): { date: string; v: number }[] {
  return ds.observations
    .filter((o) => o.entity === entity && o.value !== null && o.date)
    .map((o) => ({ date: o.date!, v: o.value! }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
