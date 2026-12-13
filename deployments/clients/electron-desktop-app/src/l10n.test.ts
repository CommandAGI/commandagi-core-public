import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOGS, pickLocale, setLocale, t } from "./l10n.js";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("every locale says every message, with the same placeholders, and none is left in English", () => {
  const en = CATALOGS.en!;
  for (const [locale, catalog] of Object.entries(CATALOGS)) {
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(en).sort(), locale);
    for (const [key, english] of Object.entries(en)) {
      const message = catalog[key as keyof typeof en];
      assert.deepEqual(placeholders(message), placeholders(english), `${locale} ${key}`);
      // A one-word label may be the same word (fr "Images"); a phrase left equal to the English is untranslated.
      if (locale !== "en" && english.replace(/CommandAGI/g, "").trim().split(/\s+/).length > 1)
        assert.notEqual(message, english, `${locale} ${key} is still English`);
    }
  }
});

test("the OS language list picks the first language with a catalog", () => {
  assert.equal(pickLocale(["de-AT", "en-US"]), "de");
  assert.equal(pickLocale(["pt-PT"]), "pt-BR");
  assert.equal(pickLocale(["zh-Hans-CN"]), "zh-Hans");
  assert.equal(pickLocale(["zh-TW", "ja-JP"]), "ja");
  assert.equal(pickLocale(["ar-EG"]), "ar");
  assert.equal(pickLocale(["id-ID"]), "id");
  assert.equal(pickLocale(["ko-KR"]), "en");
  assert.equal(pickLocale([]), "en");
});

test("a message fills its values in the chosen locale", () => {
  setLocale("fr");
  assert.equal(t("tray.monetizeRenting", { count: 2 }), "Monétiser cet ordinateur (2 en location)");
  setLocale("xx");
  assert.equal(t("tray.quit"), "Quit");
});
