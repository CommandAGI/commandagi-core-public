// Pivot — pure group-by + aggregate over a rectangular table of rows (string-keyed objects): what a `<pivot>` element
// shows (elements.ts). Dependency-free.

import type { AggFn } from "./types";

export type { AggFn };

export interface PivotConfig {
  rows: string[]; // fields whose distinct values become row groups
  cols: string[]; // fields whose distinct values become column groups
  values: { field: string; agg: AggFn }[];
}

export interface PivotResult {
  /** column header tuples (one per output value column). */
  header: string[];
  /** the computed table including the leading row-group label columns. */
  body: (string | number)[][];
}

type Row = Record<string, unknown>;

export function computePivot(rows: Row[], cfg: PivotConfig): PivotResult {
  const valueDefs = cfg.values.length
    ? cfg.values
    : [{ field: cfg.rows[0] ?? "", agg: "count" as AggFn }];

  // distinct column-group tuples (ordered by first appearance)
  const colTuples: string[] = [];
  const colSeen = new Set<string>();
  if (cfg.cols.length) {
    for (const r of rows) {
      const key = cfg.cols.map((c) => fmt(r[c])).join(" / ");
      if (!colSeen.has(key)) {
        colSeen.add(key);
        colTuples.push(key);
      }
    }
    colTuples.sort();
  }

  // group rows by the row-tuple
  const groups = new Map<string, { labels: string[]; rows: Row[] }>();
  const order: string[] = [];
  for (const r of rows) {
    const labels = cfg.rows.map((f) => fmt(r[f]));
    const key = labels.join("\u0000");
    let g = groups.get(key);
    if (!g) {
      g = { labels, rows: [] };
      groups.set(key, g);
      order.push(key);
    }
    g.rows.push(r);
  }
  order.sort();

  const header: string[] = [...cfg.rows];
  if (cfg.cols.length) {
    for (const ct of colTuples)
      for (const v of valueDefs) header.push(`${ct} · ${v.agg}(${v.field})`);
  } else {
    for (const v of valueDefs) header.push(`${v.agg}(${v.field})`);
  }

  const body: (string | number)[][] = [];
  for (const key of order) {
    const g = groups.get(key)!;
    const line: (string | number)[] = [...g.labels];
    if (cfg.cols.length) {
      for (const ct of colTuples) {
        const subset = g.rows.filter((r) => cfg.cols.map((c) => fmt(r[c])).join(" / ") === ct);
        for (const v of valueDefs) line.push(aggregate(subset, v.field, v.agg));
      }
    } else {
      for (const v of valueDefs) line.push(aggregate(g.rows, v.field, v.agg));
    }
    body.push(line);
  }
  return { header, body };
}

function aggregate(rows: Row[], field: string, agg: AggFn): string | number {
  if (agg === "count") return rows.length;
  if (agg === "first") return fmt(rows[0]?.[field]);
  const nums = rows.map((r) => Number(r[field])).filter((n) => !Number.isNaN(n));
  if (!nums.length) return 0;
  switch (agg) {
    case "sum":
      return round(nums.reduce((a, b) => a + b, 0));
    case "avg":
      return round(nums.reduce((a, b) => a + b, 0) / nums.length);
    case "min":
      return Math.min(...nums);
    case "max":
      return Math.max(...nums);
  }
  return 0;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
function fmt(v: unknown): string {
  if (v === null || v === undefined) return "(blank)";
  return String(v);
}
