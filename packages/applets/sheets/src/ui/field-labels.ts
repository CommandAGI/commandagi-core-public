// How a field of a range is shown. A field's NAME is what the document holds (a chart's `category`, a pivot's
// `rows`): its header's own text, or its column's letter when that cell is blank — the same string in every
// interface language, so a workbook reads the same in Arabic and in English. The words `Column B` are chrome, so
// they come from the catalog with the letter as data; `ui/messages.ts` says why a document identifier never follows
// the UI language (a sheet named after the button that made it was the same mistake). Pure: no React, no DOM.
import type { Translator } from "@commandagi/appkit-ui/i18n";
import type { RangeField } from "@commandagi/app-sheets/range-operations";

/** The field's name as a person reads it: a header's text, or its column's words through `t` (`panels.column`). */
export function fieldLabel(field: RangeField, t: Translator): string {
  return field.headed ? field.name : t("column", { column: field.name });
}
