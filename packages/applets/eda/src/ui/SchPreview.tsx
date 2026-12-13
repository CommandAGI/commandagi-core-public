"use client";

// Read-only schematic preview — fetches a .kicad_sch's text, parses it with SchDocument, and renders
// the sheet fit-to-container through the ONE compiler in `lib/render/sch-scene.ts`.
//
// It used to carry a copy of the editor's `SymbolGlyph` and a copy of its colour table: a FOURTH
// schematic renderer, and it had inherited the editor's bug of drawing a pin's tip without the mirror
// term. There is one compiler now; this file fetches, fits and displays.

import { useEffect, useState } from "react";
import { SchDocument } from "../lib/model/sch-doc";
import { renderSchSvg, SCH_COLORS } from "../lib/render/sch-scene";
import { sheetInTheme } from "../lib/render/sch-theme";
import { useSheetPalette } from "./lib/use-sheet-palette";
import { sheetBBox } from "./render/sch-bbox";
import { useTranslations } from "../messages";

interface Props {
  url: string;
  className?: string;
}

export default function SchPreview({ url, className }: Props) {
  const t = useTranslations("editors.eda.schPreview");
  // The editors' sheet in the page's theme (`<html data-theme>`: the workbench's and the web app's alike).
  const palette = useSheetPalette();
  const [doc, setDoc] = useState<SchDocument | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setDoc(null);
    fetch(url)
      .then((r) => r.text())
      .then((txt) => {
        if (!alive) return;
        setDoc(SchDocument.parse(txt));
      })
      .catch((e: unknown) => {
        if (alive) setError(String((e as Error)?.message || e));
      });
    return () => {
      alive = false;
    };
  }, [url]);

  if (error) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center p-4 text-center text-xs">
        {t("error")}
      </div>
    );
  }
  if (!doc) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center text-xs">
        {t("loading")}
      </div>
    );
  }

  // Fit to what we actually DRAW, not just the symbol anchors (see sheetBBox), with a small margin so
  // symbols and labels at the edge are not clipped.
  const b = sheetBBox(doc);
  const vw = Math.max(b.maxX - b.minX, 50);
  const vh = Math.max(b.maxY - b.minY, 50);
  const pad = Math.max(vw, vh) * 0.04;
  const { svg } = renderSchSvg(doc, {
    background: SCH_COLORS.background,
    bounds: { x: b.minX - pad, y: b.minY - pad, width: vw + pad * 2, height: vh + pad * 2 },
  });

  // The SVG backend writes the root's width/height as the region's own user units, which for an
  // in-page preview means a fixed size instead of one that fills the tile. The viewBox already carries
  // the aspect ratio, so the tile only has to say "fill me". Reported upstream alongside the physical-
  // unit gap in `plot-pcb.ts`; this rewrites two attributes on a string this component just produced.
  const filled = sheetInTheme(svg, palette).replace(/^(<svg[^>]*?)\swidth="[^"]*"\sheight="[^"]*"/, '$1 width="100%" height="100%"');

  return (
    <div
      className={className ?? "h-full w-full"}
      style={{ background: palette.background }}
      dangerouslySetInnerHTML={{ __html: filled }}
    />
  );
}
