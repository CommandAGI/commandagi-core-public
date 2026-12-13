"use client";

// The page laid out by the editor's own print layout (PrintSheets), without the editor: a headless browser loads this
// (the agents' `doc_export`, deployments .../docs-eval) and gets the pages as the editor's export would draw them. The
// pages go back as JSON (`pagesToJson`) and Node writes the file with the same `pdfOfLayout` the editor uses, so an
// agent's PDF and a person's break at the same places. The stylesheet is the workbench's (`dist-apps/appkit.css`), the
// page's rows are the editor's (BlockView).

import { createRoot } from "react-dom/client";
import { pagesToJson } from "@commandagi/app-pdf/compose";
import { sanitizeDoc } from "@commandagi/app-docs/document";
import type { DocBlock, DocDocument } from "@commandagi/app-docs/types";
import { PrintSheets, type PrintReady } from "./PrintSheets";
import { sheetsToPages } from "./exportPdf";
import { printSetup } from "./printSetup";

/**
 * The page's sheets as `pagesToJson` writes them. `pictures` maps an image block's `src` to a URL the browser can
 * read; a `data:` src is read as it is.
 */
export async function layoutDocument(page: DocDocument, pictures: Record<string, string> = {}): Promise<string> {
  const doc = sanitizeDoc(page);
  const setup = printSetup(doc);
  // Under `.cagi-app`: the scope the stylesheet's rules are written for.
  const host = document.createElement("div");
  host.className = "cagi-app";
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    const ready = await new Promise<PrintReady>((resolve) =>
      root.render(
        <PrintSheets
          blocks={doc.blocks}
          metrics={setup.metrics}
          width={setup.width}
          font={doc.page?.font}
          imageSrc={(b: DocBlock) => (b.type === "image" && b.src ? (pictures[b.src] ?? (b.src.startsWith("data:") ? b.src : undefined)) : undefined)}
          onReady={resolve}
        />,
      ),
    );
    return pagesToJson(await sheetsToPages(ready.column, setup.geometry(ready.layout.pages)));
  } finally {
    root.unmount();
    host.remove();
  }
}
