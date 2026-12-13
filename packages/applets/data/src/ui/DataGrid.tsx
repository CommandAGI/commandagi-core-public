"use client";

// DataGrid — a windowed, REMOTE-backed results grid. Unlike a materialized grid, it never holds the
// whole relation in memory: it virtualizes over `total` rows (so the scrollbar reflects the real size)
// and fetches the rows the viewport needs, in CHUNK-sized requests, via `fetchRows(offset, limit)`.
// Rows STREAM IN as you scroll toward them and are EVICTED once you scroll away, so a billion-row table
// scrolls smoothly with a bounded footprint (≤ MAX_KEPT cached rows). Header clicks re-sort (handled by
// the parent, which flips `sort` + `resetKey`); a source change (new table or new sort) clears the cache.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ColumnInfo } from "./engine";
import { fmtCell } from "./engine";
import { useTranslations } from "./messages";

const ROW_H = 30; // px per row — fixed height lets us window without measuring
const OVERSCAN = 8; // extra rows rendered above/below the viewport
const CHUNK = 200; // rows fetched per request
const MAX_KEPT = 6000; // hard cap on cached rows — beyond this, rows far from view are evicted

type Row = Record<string, unknown>;
export type GridSort = { col: string; dir: "asc" | "desc" };

export function DataGrid({
  columns,
  total,
  fetchRows,
  resetKey,
  sort,
  onSort,
}: {
  columns: ColumnInfo[];
  /** Total row count of the relation (drives the virtual scroll height). */
  total: number;
  /** Fetch a contiguous window of rows. Rejections are retried on the next scroll pass. */
  fetchRows: (offset: number, limit: number) => Promise<Row[]>;
  /** Changing this (new table / new sort) clears the cache and scrolls to top. */
  resetKey: string;
  sort?: GridSort | null;
  onSort?: (col: string) => void;
}) {
  // See the note in ResultGrid: `NULL` is SQL's keyword and stays `NULL` in every locale.
  const t = useTranslations("editors.data.grid");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);

  const cache = useRef<Map<number, Row>>(new Map()); // absolute row index → row
  const loaded = useRef<Set<number>>(new Set()); // chunk offsets fully loaded
  const pending = useRef<Set<number>>(new Set()); // chunk offsets in flight
  const gen = useRef(0); // bumped on reset, so a stale in-flight fetch can't pollute the new source

  // Evict cached rows far from the viewport center, keeping the footprint under MAX_KEPT ("rows out").
  const evict = useCallback((center: number) => {
    if (cache.current.size <= MAX_KEPT) return;
    const half = MAX_KEPT / 2;
    const keepLo = center - half;
    const keepHi = center + half;
    for (const idx of cache.current.keys()) {
      if (idx < keepLo || idx > keepHi) cache.current.delete(idx);
    }
    for (const off of Array.from(loaded.current)) {
      if (off + CHUNK <= keepLo || off > keepHi) loaded.current.delete(off);
    }
  }, []);

  // Scroll + resize tracking.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => setViewport(el.clientHeight));
    ro.observe(el);
    setViewport(el.clientHeight);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, []);

  // Reset all cached rows when the source changes (new table or new sort order).
  useEffect(() => {
    gen.current += 1;
    cache.current.clear();
    loaded.current.clear();
    pending.current.clear();
    scrollRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
    rerender();
  }, [resetKey, rerender]);

  // Fetch the chunks the current viewport needs ("rows in"), then evict the far ones ("rows out").
  useEffect(() => {
    if (total <= 0) return;
    const rowsVisible = Math.ceil((viewport || 600) / ROW_H);
    const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
    const last = Math.min(total - 1, first + rowsVisible + OVERSCAN * 2);
    const center = Math.floor((first + last) / 2);
    const lo = Math.max(0, first - CHUNK);
    const hi = Math.min(total - 1, last + CHUNK);
    const startChunk = Math.floor(lo / CHUNK) * CHUNK;
    const myGen = gen.current;

    for (let off = startChunk; off <= hi; off += CHUNK) {
      if (loaded.current.has(off) || pending.current.has(off)) continue;
      pending.current.add(off);
      const limit = Math.min(CHUNK, total - off);
      fetchRows(off, limit)
        .then((rows) => {
          pending.current.delete(off);
          if (myGen !== gen.current) return; // the source reset while we were fetching — drop stale rows
          rows.forEach((r, i) => cache.current.set(off + i, r));
          loaded.current.add(off);
          evict(center);
          rerender();
        })
        .catch(() => {
          pending.current.delete(off); // leave it unloaded so the next scroll pass retries
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTop, viewport, total, resetKey, fetchRows]);

  if (columns.length === 0) {
    return <div className="text-muted grid h-full place-items-center text-sm">No columns.</div>;
  }

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const visibleCount = Math.ceil((viewport || 600) / ROW_H) + OVERSCAN * 2;
  const end = Math.min(total, first + visibleCount);

  return (
    <div ref={scrollRef} className="relative h-full w-full overflow-auto">
      <table className="w-full border-collapse text-[13px] tabular-nums">
        <thead className="sticky top-0 z-10">
          <tr className="bg-panel-2">
            <th className="border-line text-muted w-16 border-b border-r px-2 py-1.5 text-right font-medium">
              #
            </th>
            {columns.map((c) => {
              const active = sort?.col === c.name;
              return (
                <th
                  key={c.name}
                  onClick={onSort ? () => onSort(c.name) : undefined}
                  className={`border-line text-text-strong whitespace-nowrap border-b px-3 py-1.5 text-left font-semibold ${
                    onSort ? "hover:bg-panel cursor-pointer select-none" : ""
                  }`}
                  title={`${c.name} · ${c.type}${onSort ? " — click to sort" : ""}`}
                >
                  <span>{c.name}</span>
                  {active && (
                    <span className="text-muted ml-1">{sort!.dir === "asc" ? "▲" : "▼"}</span>
                  )}
                  <span className="text-muted ml-2 font-normal">{shortType(c.type)}</span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr style={{ height: first * ROW_H }} aria-hidden />}
          {range(first, end).map((idx) => {
            const row = cache.current.get(idx);
            return (
              <tr key={idx} className="hover:bg-panel" style={{ height: ROW_H }}>
                <td className="border-line text-muted border-b border-r px-2 text-right">
                  {idx + 1}
                </td>
                {columns.map((c) => {
                  if (!row) {
                    // Not fetched yet — a placeholder cell while this window streams in.
                    return (
                      <td key={c.name} className="border-line text-muted/30 border-b px-3">
                        ·
                      </td>
                    );
                  }
                  const v = row[c.name];
                  const nul = v === null || v === undefined;
                  return (
                    <td
                      key={c.name}
                      className={`border-line max-w-[28rem] truncate border-b px-3 ${nul ? "text-muted/60 italic" : "text-text"}`}
                      title={nul ? t("null") : fmtCell(v)}
                    >
                      {nul ? t("null") : fmtCell(v)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {end < total && <tr style={{ height: (total - end) * ROW_H }} aria-hidden />}
        </tbody>
      </table>
    </div>
  );
}

function range(a: number, b: number): number[] {
  return Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
}

function shortType(t: string): string {
  return t.replace(/\(.*\)/, "").toLowerCase();
}
