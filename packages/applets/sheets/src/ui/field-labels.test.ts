// A FIELD'S NAME IS WHAT THE DOCUMENT HOLDS; HOW IT IS SHOWN IS THE CATALOG'S. A column with no header is named by
// its letter (`B`) in the code, so a workbook is the same file in every language; the panel shows that letter in
// words from the editor's catalog (`Column B`, `العمود B`). Neither the words nor the letter is translated into the
// other (`ui/messages.ts`: a document identifier never follows the UI language).
//
// Run:  cd packages/applets/sheets && node --import tsx --test src/ui/field-labels.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RangeField } from "../range-operations";
import { fieldLabel } from "./field-labels";
import { createTranslator } from "./messages";
import { preloadLocale } from "@commandagi/appkit-ui/i18n";

const PANELS = "editors.sheets.panels";
/** What the host publishes as the viewer's language (`viewerLocale` in @commandagi/appkit-ui/i18n). */
const viewerAt = (locale: string | null) => {
  (globalThis as { commandagiLocale?: { locale: string } | undefined }).commandagiLocale = locale ? { locale } : undefined;
};
const label = (field: RangeField, locale: string | null): string => {
  viewerAt(locale);
  return fieldLabel(field, createTranslator(PANELS));
};
const PLACED: RangeField = { name: "B", headed: false };

test("a placed column is shown in the viewer's words, with its letter as data, in each of the eight locales", async () => {
  // A locale other than English is a chunk of its own (messages.ts): a call with no render to re-run reads it once landed.
  await Promise.all(["es", "zh-Hans", "ja", "pt-BR", "fr", "de", "ar", "id"].map(preloadLocale));
  assert.equal(label(PLACED, null), "Column B", "English is the source and the fallback");
  assert.equal(label(PLACED, "en"), "Column B");
  assert.equal(label(PLACED, "ar"), "العمود B");
  assert.equal(label(PLACED, "de"), "Spalte B");
  // Every catalog says it its own way: an untranslated locale would read the English words here.
  for (const locale of ["es", "zh-Hans", "ja", "pt-BR", "fr", "de", "ar", "id"]) {
    const shown = label(PLACED, locale);
    assert.notEqual(shown, "Column B", `${locale} shows words of its own`);
    assert.match(shown, /B/, `${locale} keeps the column's letter`);
    assert.doesNotMatch(shown, /\{|\}/, `${locale} fills the message's argument`);
  }
});

test("a header's own text is data: it is shown as written in every language", () => {
  const headed: RangeField = { name: "Region", headed: true };
  for (const locale of [null, "en", "ar", "zh-Hans"]) assert.equal(label(headed, locale), "Region");
  // A header that happens to name a column is still the header's text, not the catalog's words.
  assert.equal(label({ name: "B", headed: true }, "ar"), "B");
});
