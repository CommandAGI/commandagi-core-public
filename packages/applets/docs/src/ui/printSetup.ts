// The numbers of the page's print layout, held once: the editor's export and the headless export (layoutDocument.tsx,
// the agents' `doc_export`) lay the page out with these and so break it at the same places.

import { PAPER_SIZES } from "@commandagi/app-docs/document";
import type { DocDocument } from "@commandagi/app-docs/types";
import type { PageMetrics } from "./pagination";
import type { SheetGeometry } from "./exportPdf";

/** The ground between two sheets and the space between two blocks, in CSS px. */
export const BETWEEN = 24;
export const BLOCK_GAP = 8;

export function printSetup(doc: DocDocument): { metrics: PageMetrics; width: number; geometry: (pages: number) => SheetGeometry } {
  const paper = PAPER_SIZES[doc.page?.paper ?? "letter"];
  return {
    metrics: { content: paper.height - 2 * paper.margin, margin: paper.margin, between: BETWEEN, gap: BLOCK_GAP },
    width: paper.width - 2 * paper.margin,
    geometry: (pages) => ({ width: paper.width, height: paper.height, margin: paper.margin, between: BETWEEN, pages }),
  };
}
