"use client";

// The pagination of a column of block rows, as the editor and the PDF export both use it (one pagination): each row
// measured (its natural height; a row taller than a page, its line tops too), the column broken into sheets
// (pagination.ts), and the gaps of a split row put into it after each render.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocBlock } from "@commandagi/app-docs/types";
import { paginate, type PageLayout, type PageMetrics } from "./pagination";
import { applySplits, lineTops, naturalHeight } from "./sheets";

/** A code block's padding (its paint reaches over it), in CSS px: the `p-3` of its `pre`. */
export const CODE_INSET = 12;

export interface Pagination {
  layout: PageLayout;
  registerRow: (id: string, el: HTMLElement | null) => void;
  rows: ReadonlyMap<string, HTMLElement>;
  /** Measure again now (after a change that resizes no row, such as a re-seed). */
  measure: () => void;
  /** Whether every row has been measured. */
  measured: boolean;
}

/** `metrics.content` Infinity: one long column (the narrow view), no sheets. */
export function usePagination(blocks: readonly DocBlock[], metrics: PageMetrics): Pagination {
  const rows = useRef(new Map<string, HTMLElement>());
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [lines, setLines] = useState<Record<string, number[]>>({});
  const content = metrics.content;
  const contentRef = useRef(content);
  contentRef.current = content;
  const observer = useRef<ResizeObserver | null>(null);

  const measure = useCallback(() => {
    const h: Record<string, number> = {}, l: Record<string, number[]> = {};
    for (const [id, el] of rows.current) {
      h[id] = naturalHeight(el);
      if (h[id]! > contentRef.current) l[id] = lineTops(el);
    }
    const same = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a) === JSON.stringify(b);
    setHeights((cur) => (same(cur, h) ? cur : h));
    setLines((cur) => (same(cur, l) ? cur : l));
  }, []);

  useEffect(() => {
    observer.current = new ResizeObserver(measure);
    for (const el of rows.current.values()) observer.current.observe(el);
    return () => observer.current?.disconnect();
  }, [measure]);

  const registerRow = useCallback((id: string, el: HTMLElement | null) => {
    const was = rows.current.get(id);
    if (was && was !== el) observer.current?.unobserve(was);
    if (el) {
      rows.current.set(id, el);
      observer.current?.observe(el);
    } else rows.current.delete(id);
  }, []);

  useLayoutEffect(measure, [blocks.length, content, measure]);

  const layout = useMemo(
    () => paginate(blocks.map((b) => heights[b.id] ?? 24), metrics, blocks.map((b) => lines[b.id])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blocks, heights, lines, metrics.content, metrics.margin, metrics.between, metrics.gap],
  );

  // Every render: a row re-seeded by React lost its gaps; a row whose split moved gets them where they now are.
  useLayoutEffect(() => {
    blocks.forEach((b, i) => {
      const row = rows.current.get(b.id);
      if (row) applySplits(row, layout.splits[i], { margin: metrics.margin, between: metrics.between, inset: b.type === "code" ? CODE_INSET : 0 });
    });
  });

  return { layout, registerRow, rows: rows.current, measure, measured: blocks.every((b) => heights[b.id] !== undefined) };
}
