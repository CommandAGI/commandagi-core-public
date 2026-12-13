"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { QueryResult } from "./engine";
import { fmtCell } from "./engine";
import { useTranslations } from "./messages";

const ROW_H = 30; // px per row — fixed height lets us window without measuring
const OVERSCAN = 8;

/**
 * A windowed (virtualized) results grid: only the visible slice of rows is rendered, so a 5,000-row
 * result (or a capped multi-million-row query) never mounts more than a few dozen <tr>s. Columns use
 * a sticky header; the body scrolls. Honest, dependency-free virtualization (no react-window) keeps
 * the editor chunk lean.
 */
export function ResultGrid({ result }: { result: QueryResult }) {
  // SQL's NULL is a KEYWORD, not the English word "null" — it reads `NULL` in every locale. It comes
  // from the catalog anyway so the decision is recorded where a reviewer looks, rather than sitting as a
  // bare literal that invites someone to translate it into a value the database does not have.
  const t = useTranslations("editors.data.grid");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);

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

  // Reset scroll when a new result comes in.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [result]);

  const rows = result.rows;
  const total = rows.length;
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const visibleCount = Math.ceil((viewport || 600) / ROW_H) + OVERSCAN * 2;
  const end = Math.min(total, start + visibleCount);
  const slice = useMemo(() => rows.slice(start, end), [rows, start, end]);

  const cols = result.columns;

  if (cols.length === 0) {
    return (
      <div className="text-muted grid h-full place-items-center text-sm">
        Statement ran ({result.ms.toFixed(0)} ms) — no rows returned.
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="relative h-full w-full overflow-auto">
      <table className="w-full border-collapse text-[13px] tabular-nums">
        <thead className="sticky top-0 z-10">
          <tr className="bg-panel-2">
            <th className="border-line text-muted w-12 border-b border-r px-2 py-1.5 text-right font-medium">
              #
            </th>
            {cols.map((c) => (
              <th
                key={c.name}
                className="border-line text-text-strong whitespace-nowrap border-b px-3 py-1.5 text-left font-semibold"
                title={`${c.name} · ${c.type}`}
              >
                <span>{c.name}</span>
                <span className="text-muted ml-2 font-normal">{shortType(c.type)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {start > 0 && <tr style={{ height: start * ROW_H }} aria-hidden />}
          {slice.map((row, i) => {
            const idx = start + i;
            return (
              <tr key={idx} className="hover:bg-panel">
                <td
                  className="border-line text-muted border-b border-r px-2 text-right"
                  style={{ height: ROW_H }}
                >
                  {idx + 1}
                </td>
                {cols.map((c) => {
                  const v = row[c.name];
                  return (
                    <td
                      key={c.name}
                      className={`border-line border-b px-3 ${
                        v === null || v === undefined ? "text-muted/60 italic" : "text-text"
                      } max-w-[28rem] truncate`}
                      title={v === null || v === undefined ? t("null") : fmtCell(v)}
                    >
                      {v === null || v === undefined ? t("null") : fmtCell(v)}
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

function shortType(t: string): string {
  return t.replace(/\(.*\)/, "").toLowerCase();
}
