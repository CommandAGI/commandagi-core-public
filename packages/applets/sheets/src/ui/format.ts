// Cell number-format application — a small, dependency-free subset of spreadsheet number formats good
// enough for display: fixed decimals ("0.00"), thousands ("#,##0"), currency ("$#,##0.00"),
// percent ("0%"), and ISO-ish dates ("yyyy-mm-dd"). Falls back to the raw display string for anything
// else (honest — we never silently mangle).

import type { CellFormat, CellValue } from "@commandagi/app-sheets/types";

const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86_400_000;

export function applyFormat(display: string, raw: CellValue, fmt?: CellFormat): string {
  if (!fmt?.numFmt) return display;
  const code = fmt.numFmt.trim();
  const num = typeof raw === "number" ? raw : Number(raw);
  if (Number.isNaN(num)) return display;

  // dates
  if (/[ymd]/i.test(code) && !/[#0]/.test(code)) {
    return formatDate(num, code);
  }
  // percent
  if (code.includes("%")) {
    const decimals = decimalCount(code);
    return `${(num * 100).toFixed(decimals)}%`;
  }
  // currency
  const currency = code.match(/^[^#0]*([$€£¥])/)?.[1];
  const decimals = decimalCount(code);
  const grouped = code.includes(",");
  let s = grouped ? groupThousands(num, decimals) : num.toFixed(decimals);
  if (currency) s = currency + s;
  return s;
}

function decimalCount(code: string): number {
  const m = code.match(/\.(0+)/);
  return m ? m[1]!.length : 0;
}
function groupThousands(n: number, decimals: number): string {
  const neg = n < 0;
  const fixed = Math.abs(n).toFixed(decimals);
  const [intPart, frac] = fixed.split(".");
  const grouped = intPart!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + grouped + (frac ? "." + frac : "");
}
function formatDate(serial: number, code: string): string {
  const d = new Date(EPOCH + Math.floor(serial) * DAY);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return code
    .replace(/yyyy/gi, String(yyyy))
    .replace(/yy/gi, String(yyyy).slice(-2))
    .replace(/mm/gi, mm)
    .replace(/dd/gi, dd);
}

/**
 * Built-in format presets surfaced in the toolbar/inspector.
 *
 * `id` is the catalog key (`editors.sheets.numberFormat.<id>`) and there is no `label` field — a registry
 * row that carries English is a row no component can translate (.old/docs/product/I18N.md §6). The
 * inspector resolves the word; this table stays data.
 *
 * `numFmt` is NOT chrome and must never be translated: it is an Excel number-format CODE that
 * round-trips through `xlsx.ts` into a real `.xlsx`. Localizing `"#,##0.00"` would corrupt every
 * exported workbook, and it would look like a formatting bug rather than a translation one.
 */
export const NUMBER_FORMATS: { id: string; numFmt?: string }[] = [
  { id: "general", numFmt: undefined },
  { id: "number", numFmt: "0.00" },
  { id: "int", numFmt: "#,##0" },
  { id: "currency", numFmt: "$#,##0.00" },
  { id: "percent", numFmt: "0%" },
  { id: "date", numFmt: "yyyy-mm-dd" },
];
