/**
 * SHEET'S OWN CHROME CATALOG — `editors.sheet`.
 *
 * Per [I18N](../../../../../.old/docs/product/I18N.md) §2d an editor carries its catalogs beside its UI; this
 * package is a separate repo, and a submodule boundary is a privacy boundary, never a reason to push a
 * package's own strings up into `deployments/platform/cloudflare/web-app-worker/messages`. The mechanism (and why it is not `next-intl`) is
 * documented in `@commandagi/appkit-ui/i18n`.
 *
 * ## WHAT IS TRANSLATED HERE, AND WHAT IS NOT — §1c, in the editor where it bites hardest
 *
 * A spreadsheet is almost entirely user content. Everything below is CHROME; everything in this list is
 * DATA and is interpolated into a message rather than translated:
 *
 *   - **cell values and formulas** (`cell.v`, `cell.f`) — the cell inspector shows them verbatim;
 *   - **sheet names** (`sheet.name`), including in the deixis label, the tab strip and `Sheet1!B4:D9`;
 *   - **column / table / field names** from a query result or a DuckDB schema, and their SQL types;
 *   - **the SQL the user typed**, and any engine error text it produces;
 *   - **A1 references** (`B4`, `Sheet1!B4:D9`) — an address, not a word;
 *   - **licenses, formats, provenance** on an asset row;
 *   - **`NUMBER_FORMATS[].numFmt`** — `"#,##0.00"` is an Excel format CODE that round-trips through
 *     XLSX. Only its `label` is chrome. Translating the code would corrupt every exported workbook.
 *
 * And the one that is a judgement call rather than a rule: **a seeded document name is not chrome.**
 * `DataSourcePicker` used to name a new data sheet after the button the user clicked, so a Spanish
 * viewer's workbook would have gained a sheet called `Hilos` and formulas reading `Hilos!A1`. A
 * workbook is portable — it is shared, opened by other accounts, and read by the headless sheets-eval
 * service — so a document identifier that depends on the UI language means the same click produces
 * different documents in different languages, and a formula written in one breaks in the other. The
 * picker now carries a stable `sheetName` alongside its translatable `label`, and
 * `document.ts`'s `"Sheet 1"` / `store.ts`'s `"Data"` fallbacks stay English for the same reason.
 */
// The `/i18n` SUBPATH, not the package barrel. `index.ts` re-exports `LoadingSquare`, which imports a
// `.module.css` — and pulling that into the graph breaks every unit test in this package under
// `node --import tsx --test` with `ERR_UNKNOWN_FILE_EXTENSION ".css"`. The barrel is for components;
// a module that only needs the translator takes the subpath.
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.sheets.json";

// NOTE (found while wiring the Selection Palette, 2026-09-09): every call site in this package uses
// `useTranslations("editors.sheets.<component>")` (plural — SheetTabs, SheetSummary, SheetEditor,
// panels.tsx, GridView.tsx, DataSourcePicker, ChartView, PivotView all agree). The registration root
// below was the singular `"editors.sheet"` until this line, which meant NOTHING in this package ever
// resolved: `defineMessages` flattens every catalog entry under the registered root, so a lookup for
// `editors.sheets.panels.cell` never matched an entry filed under `editors.sheet.panels.cell` — not
// even the English fallback, since that miss is a ROOT mismatch, not a missing key. Every translated
// string in this editor rendered as its raw dotted key path, in every locale, including English.
// Compare `packages/applets/docs/src/messages.ts`'s `DOC_NAMESPACE = "editors.docs"`, which matches its own
// call sites (`"editors.docs.editor"`) exactly — this file just never had that.
export const SHEET_NAMESPACE = "editors.sheets";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(SHEET_NAMESPACE, {
  en,
  es: () => import("../../messages/es/editors.sheets.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../messages/zh-Hans/editors.sheets.json", { with: { type: "json" } }),
  ja: () => import("../../messages/ja/editors.sheets.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../messages/pt-BR/editors.sheets.json", { with: { type: "json" } }),
  fr: () => import("../../messages/fr/editors.sheets.json", { with: { type: "json" } }),
  de: () => import("../../messages/de/editors.sheets.json", { with: { type: "json" } }),
  ar: () => import("../../messages/ar/editors.sheets.json", { with: { type: "json" } }),
  id: () => import("../../messages/id/editors.sheets.json", { with: { type: "json" } }),
});
