"use client";

// The page laid out for the PDF export: the editor's rows (BlockView), its column width, its pagination and its gaps,
// at zoom 1 and out of sight. What it lays out is what the editor shows, whatever the editor's zoom or width; the
// export draws it (exportPdf.ts).

import { useEffect, useRef } from "react";
import { pageFontStack } from "@commandagi/app-docs/document";
import { ALIGNED_TYPES, type DocBlock, type PageFont } from "@commandagi/app-docs/types";
import { BlockView } from "./blocks";
import type { PageLayout, PageMetrics } from "./pagination";
import { usePagination } from "./usePagination";

export interface PrintReady {
  column: HTMLElement;
  layout: PageLayout;
}

const nothing = () => {};

export function PrintSheets({
  blocks,
  metrics,
  width,
  font,
  imageSrc,
  onReady,
}: {
  blocks: readonly DocBlock[];
  metrics: PageMetrics;
  /** The column's width: the paper's less its margins. */
  width: number;
  font: PageFont | undefined;
  imageSrc: (block: DocBlock) => string | undefined;
  onReady: (ready: PrintReady) => void;
}) {
  const { layout, registerRow, measured } = usePagination(blocks, metrics);
  const column = useRef<HTMLDivElement | null>(null);
  const signature = JSON.stringify([layout.marginTop, layout.splits]);
  const ready = useRef(onReady);
  ready.current = onReady;

  // Ready when every row is measured, every picture has loaded, and the layout held still for a few frames.
  useEffect(() => {
    if (!measured || !column.current) return;
    let alive = true;
    const el = column.current;
    (async () => {
      const loaded = (img: HTMLImageElement) =>
        img.complete ? null : new Promise((r) => (img.addEventListener("load", r, { once: true }), img.addEventListener("error", r, { once: true })));
      await Promise.all([...el.querySelectorAll("img")].map(loaded));
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      if (alive) ready.current({ column: el, layout });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measured, signature]);

  // Inside the editor, so it inherits what the editor's rows inherit.
  return (
    <div aria-hidden className="doc-paper" style={{ position: "fixed", left: -100000, top: 0, width: width + 2 * metrics.margin, padding: metrics.margin, background: "#fff", fontFamily: pageFontStack(font), pointerEvents: "none" }}>
      <div ref={column} style={{ width }}>
        {blocks.map((block, i) => (
          // The same direction the editor's row takes (DocEditor.tsx), so the PDF is laid out as the page is read.
          <div key={block.id} dir="auto" ref={(el) => registerRow(block.id, el)} style={{ marginTop: layout.marginTop[i] ?? 0, textAlign: block.align && ALIGNED_TYPES.includes(block.type) ? block.align : undefined }}>
            <BlockView
              block={block}
              ordinal={ordinalOf(blocks, i)}
              canEdit={false}
              onHtml={nothing}
              onToggleCheck={nothing}
              onKeyDown={nothing}
              registerRef={nothing}
              onFocusBlock={nothing}
              imageSrc={imageSrc(block)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function ordinalOf(blocks: readonly DocBlock[], i: number): number {
  if (blocks[i]?.type !== "ol") return 0;
  let n = 1;
  for (let j = i - 1; j >= 0 && blocks[j]?.type === "ol"; j--) n++;
  return n;
}
