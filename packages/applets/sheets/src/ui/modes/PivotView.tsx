"use client";

// PivotView — the Pivot view: the active sheet's pivot tables by name, and the one that is shown. A pivot table is a
// `<pivot>` element of the sheet's code (the Pivot table operation makes it); this view computes it from the cells
// every time they change (`pivotResult`, ../../elements.ts) and writes nothing.

import { useMemo } from "react";
import { fmtNumber } from "@commandagi/appkit-ui";
import { pivotResult } from "@commandagi/app-sheets/elements";
import { isGrid } from "@commandagi/app-sheets/document";
import type { WorkbookStore } from "../store";
import { useTranslations } from "../messages";
import { ElementNotice, ElementTabs } from "./elementChrome";

export function PivotMode({ store, pivotId, onSelect, onInsert, canInsert }: { store: WorkbookStore; pivotId: string | null; onSelect: (id: string) => void; onInsert: () => void; canInsert: boolean }) {
  const t = useTranslations("editors.sheets.pivotView");
  const sheet = store.activeSheet;
  const pivots = isGrid(sheet) ? (sheet.pivots ?? []) : [];
  const pivot = pivots.find((p) => p.id === pivotId) ?? pivots[0];
  const shown = useMemo(() => {
    if (!pivot || !isGrid(sheet)) return null;
    try {
      return { result: pivotResult(store.wb, sheet, pivot, { computed: store.computed }) };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) };
    }
  }, [pivot, sheet, store.wb, store.computed]);
  if (!isGrid(sheet)) return <ElementNotice>{t("dataSheet")}</ElementNotice>;
  if (!pivot || !shown) return <ElementNotice action={{ label: t("insert"), onClick: onInsert, disabled: !canInsert }}>{t("none", { sheet: sheet.name })}</ElementNotice>;
  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-pivot-view={pivot.name}>
      <ElementTabs label={t("pivots")} items={pivots} active={pivot.id} onSelect={onSelect} />
      {"problem" in shown ? (
        <ElementNotice>{t("problem", { message: shown.problem ?? "" })}</ElementNotice>
      ) : (
        <div className="bg-bg min-h-0 w-full flex-1 overflow-auto">
          <table className="border-collapse text-[12px] tabular-nums">
            <thead className="sticky top-0 z-10">
              <tr className="bg-panel-2">
                {shown.result.header.map((h, i) => (
                  <th key={i} className="border-line text-text-strong whitespace-nowrap border-b border-r px-3 py-1.5 text-left font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.result.body.map((row, ri) => (
                <tr key={ri} className="hover:bg-panel">
                  {row.map((cell, ci) => (
                    <td key={ci} className={`border-line border-b border-r px-3 py-1 ${ci === 0 ? "text-text-strong font-medium" : "text-text"} ${typeof cell === "number" ? "text-right" : ""}`}>
                      {typeof cell === "number" ? fmtNumber(cell) : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
