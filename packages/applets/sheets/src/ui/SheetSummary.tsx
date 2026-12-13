"use client";

// Read-only spreadsheet summary — for a workbook in code (`.sheet.tsx`, `.py`, `.rs`), a clean monochrome card: the
// sheet list with each grid's extent (rows × cols), cell + formula counts, and data sheets' source. Runs the file in the
// sandbox for the workbook it declares (no formula engine / DuckDB). Lazily imported by the viewer surface.

import { useEffect, useState } from "react";
import { fmtNumber } from "@commandagi/appkit-ui/host";
import type { Workbook, GridSheet } from "@commandagi/app-sheets";
import { runInWorker } from "@commandagi/document/code";
import { CODE_WORKBOOK, workbookCode } from "@commandagi/app-sheets/code-source";
import { useTranslations } from "./messages";

interface Props {
  url: string;
  name: string;
  className?: string;
}

export default function SheetSummary({ url, name, className }: Props) {
  const t = useTranslations("editors.sheets.summary");
  const [wb, setWb] = useState<Workbook | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    setWb(null);
    setError(false);
    fetch(url)
      .then((r) => r.text())
      .then(async (txt) => {
        const code = workbookCode(name.replace(CODE_WORKBOOK, ""), name);
        const wb = code.view(code.declared(txt.trim() ? await runInWorker({ path: name, source: txt, inputs: {} }) : null));
        if (alive) setWb(wb);
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [url, name]);

  if (error)
    return (
      <div className="bg-bg text-muted grid h-full place-items-center p-4 text-center text-xs">
        {t("readFailed")}
      </div>
    );
  if (!wb)
    return (
      <div className="bg-bg text-muted grid h-full place-items-center text-xs">
        {t("loading")}
      </div>
    );

  return (
    <div className={`p-4 text-sm ${className ?? ""}`}>
      <div className="text-text-strong mb-3 font-semibold">{wb.meta?.title || name}</div>
      <div className="space-y-1.5">
        {wb.sheets.map((s) => {
          if (s.kind === "grid") {
            const g = s as GridSheet;
            const cells = Object.values(g.cells ?? {});
            const formulas = cells.filter(
              (c) => typeof (c as { f?: unknown }).f === "string",
            ).length;
            return (
              <div
                key={g.id}
                className="bg-panel-2 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
              >
                <span className="text-text-soft truncate font-medium">{g.name}</span>
                {/* `cell{n === 1 ? "" : "s"}` is the textbook §2c failure: Spanish needs
                    celda/celdas and Simplified Chinese has no plural form at all, so an `s` suffix is
                    wrong in one language and meaningless in the other. ICU selects the form; the digits
                    come from `fmtNumber` so there is still one number path. */}
                <span className="text-muted shrink-0 text-xs">
                  {t("extent", {
                    rows: fmtNumber(g.rows, "integer"),
                    cols: fmtNumber(g.cols, "integer"),
                  })}{" "}
                  ·{" "}
                  {t("cells", {
                    count: cells.length,
                    formatted: fmtNumber(cells.length, "integer"),
                  })}
                  {formulas
                    ? ` · ${t("formulas", { count: formulas, formatted: fmtNumber(formulas, "integer") })}`
                    : ""}
                </span>
              </div>
            );
          }
          return (
            <div
              key={s.id}
              className="bg-panel-2 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
            >
              <span className="text-text-soft truncate font-medium">{s.name}</span>
              <span className="text-muted shrink-0 text-xs">
                {t("dataSheet", {
                  kind: (s as { source?: { kind?: string } }).source?.kind ?? "—",
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
