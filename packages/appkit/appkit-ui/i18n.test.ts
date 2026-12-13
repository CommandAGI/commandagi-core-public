// The editor translator's contract, asserted against things that are NOT this code.
//
// docs/operations/ENGINEERING_LESSONS.md: "a test written from current output locks the bug in. Assert against
// something that is not this code." So the plural cases below are asserted against CLDR, not against
// whatever `translate()` happens to return:
//
//   - Spanish has `one`/`other`, so `1 fila` / `3 filas` — a homegrown `t()` with an `n === 1` check
//     would pass this one by luck.
//   - **Simplified Chinese has NO plural categories at all.** CLDR gives `zh` only `other`, which is
//     why a Chinese catalog writes one branch and why `{count, plural, one {…} other {…}}` must select
//     `other` even for `count: 1`. That is the case §2c names as "where a homegrown `t()` dies", and it
//     is the reason this module depends on a real ICU implementation rather than a regex.
//
// The no-host case is asserted too, in both directions: with no injected host the translator must render
// readable ENGLISH (§2a — a missing key renders English, never the key name and never blank), and once a
// host publishes `zh-Hans` the same call must switch without the module being reloaded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __resetMessagesForTest, createTranslator, defineMessages, setHostWords } from "./i18n";
import { setEditorHost } from "./host";
import type { FormatContext } from "@commandagi/primitives/format";

/** The locale the fake host publishes. `null` = no host has resolved a viewer. */
let published: FormatContext | null = null;
setEditorHost({ formatContext: () => published });

const EN = {
  toolbar: { save: "Save", rowCount: "{count, plural, one {# row} other {# rows}}" },
  banner: { imported: "Imported from <em>{from}</em> — saving writes a {native} file." },
  englishOnly: "Only English has this",
};
const ES = {
  toolbar: { save: "Guardar", rowCount: "{count, plural, one {# fila} other {# filas}}" },
  banner: { imported: "Importado de <em>{from}</em> — al guardar se escribe un archivo {native}." },
};
const ZH = {
  // ONE branch, deliberately: `zh` has no `one` category, so a second branch would be unreachable.
  toolbar: { save: "保存", rowCount: "{count, plural, other {# 行}}" },
  banner: { imported: "从 <em>{from}</em> 导入 — 保存时将写入 {native} 文件。" },
};

function register(): void {
  __resetMessagesForTest();
  defineMessages("test.pack", { en: EN, es: ES, "zh-Hans": ZH });
}

test("with no injected host, chrome renders English — not a key path and not blank", () => {
  register();
  published = null;
  const t = createTranslator("test.pack.toolbar");
  assert.equal(t("save"), "Save");
  assert.equal(t("rowCount", { count: 3 }), "3 rows");
});

test("a hosted locale is used, and a locale change is picked up without re-registering", () => {
  register();
  const t = createTranslator("test.pack.toolbar");
  published = { locale: "es", timeZone: "UTC" };
  assert.equal(t("save"), "Guardar");
  published = { locale: "zh-Hans", timeZone: "UTC" };
  assert.equal(t("save"), "保存");
  published = null;
  assert.equal(t("save"), "Save");
});

test("Spanish selects the CLDR plural category, not an n===1 branch", () => {
  register();
  published = { locale: "es", timeZone: "UTC" };
  const t = createTranslator("test.pack.toolbar");
  assert.equal(t("rowCount", { count: 1 }), "1 fila");
  assert.equal(t("rowCount", { count: 3 }), "3 filas");
});

test("Simplified Chinese has no plural categories, so count 1 takes the `other` branch", () => {
  register();
  published = { locale: "zh-Hans", timeZone: "UTC" };
  const t = createTranslator("test.pack.toolbar");
  // If this rendered a `one` branch, the catalog would have to carry a form the language does not have.
  assert.equal(t("rowCount", { count: 1 }), "1 行");
  assert.equal(t("rowCount", { count: 3 }), "3 行");
});

test("a key missing from a locale falls back to English (§2a), never to the key path", () => {
  register();
  published = { locale: "es", timeZone: "UTC" };
  const t = createTranslator("test.pack");
  assert.equal(t("englishOnly"), "Only English has this");
});

test("a locale whose catalog is still empty (not merged yet) renders English per message, plurals by English rules", () => {
  __resetMessagesForTest();
  // The six locales of 2026-10-22 ship with an empty catalog until their translation is merged.
  defineMessages("test.pack", { en: EN, es: ES, "zh-Hans": ZH, ja: {}, "pt-BR": {}, fr: {}, de: {}, ar: {}, id: {} });
  const t = createTranslator("test.pack.toolbar");
  for (const locale of ["ja", "pt-BR", "fr", "de", "ar", "id"]) {
    published = { locale, timeZone: "UTC" };
    assert.equal(t("save"), "Save", locale);
    assert.equal(t("rowCount", { count: 3 }), "3 rows", locale);
  }
  published = null;
});

test("a key missing from English too renders the key path — the loudest failure available", () => {
  register();
  published = null;
  const t = createTranslator("test.pack.toolbar");
  assert.equal(t("noSuchKey"), "test.pack.toolbar.noSuchKey");
});

test("an unknown locale tag falls through its primary subtag before English", () => {
  register();
  // `es-MX` is not a registered catalog; `es` is. A viewer must not drop to English for a regional tag.
  published = { locale: "es-MX", timeZone: "UTC" };
  assert.equal(createTranslator("test.pack.toolbar")("save"), "Guardar");
});

test("interpolated values are inserted verbatim — user content is never translated (§1c)", () => {
  register();
  published = { locale: "es", timeZone: "UTC" };
  const t = createTranslator("test.pack.banner");
  // `from` is a FILE FORMAT the user opened and `native` an extension: data, passed through untouched
  // even though the sentence around them is Spanish.
  const parts = t.rich("imported", {
    from: "Untitled sketch.svg",
    native: ".draw.tsx",
    em: (chunks) => chunks,
  });
  const flat = JSON.stringify(parts);
  assert.match(flat, /Untitled sketch\.svg/);
  assert.match(flat, /Importado de/);
  assert.match(flat, /\.draw\.tsx/);
});

test("a tag message keeps its emphasis as a node rather than leaking markup into text", () => {
  register();
  published = null;
  const t = createTranslator("test.pack.banner");
  // The plain call must not emit `<em>` into a string; the raw ICU tag would be visible to the user.
  const plain = t("imported", { from: "x.svg", native: ".draw.tsx" });
  assert.ok(!plain.includes("<em>"), `plain call leaked markup: ${plain}`);
  assert.match(plain, /Imported from/);
});

test("a malformed message renders its raw text instead of throwing (an editor must not die over a tooltip)", () => {
  __resetMessagesForTest();
  published = null;
  defineMessages("test.broken", { en: { bad: "{count, plural, one {#}" } });
  assert.equal(createTranslator("test.broken")("bad"), "{count, plural, one {#}");
});

test("raw gives an operation's description as it is written, in the viewer's language, and warns of nothing", () => {
  // The descriptions the op panels showed with a warning each: they name code that ICU reads as an argument or a tag.
  const described = (app: string, file: string, operation: string): string =>
    JSON.parse(readFileSync(new URL(`../../applets/${app}/messages/en/${file}.json`, import.meta.url), "utf8")).operations[operation].description;
  const en = {
    exportMidi: described("music", "editors.music", "exportMidi"),
    renderPicture: described("music", "editors.music", "renderPicture"),
    pivotTable: described("sheets", "editors.sheets", "pivotTable"),
    headerFooter: described("pdf", "editors.pdf", "headerFooter"),
  };
  assert.match(en.exportMidi, /\{ midiBase64, bytes, contentType, tracks \}/);
  assert.match(en.pivotTable, /<pivot>/);
  assert.match(en.headerFooter, /\{page\}/);
  __resetMessagesForTest();
  defineMessages("test.described", { en, es: { exportMidi: "Escribe { midiBase64, bytes } como archivo." } });
  const t = createTranslator("test.described");
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...words: unknown[]) => void warned.push(words.join(" "));
  try {
    published = null;
    for (const [key, text] of Object.entries(en)) assert.equal(t.raw(key), text);
    published = { locale: "es", timeZone: "UTC" };
    assert.equal(t.raw("exportMidi"), "Escribe { midiBase64, bytes } como archivo.");
    assert.deepEqual(warned, []);
    // The formatter refuses the same text: a reader that formats a description warns once for each.
    published = null;
    t("exportMidi");
    assert.equal(warned.length, 1);
  } finally {
    console.warn = warn;
    published = null;
  }
});

test("a locale loaded on demand: English until its chunk lands, then its own words — one chunk, never for English", async () => {
  __resetMessagesForTest();
  let loads = 0;
  defineMessages("test.lazy", {
    en: { open: "Open" },
    es: () => {
      loads++;
      return Promise.resolve({ default: { open: "Abrir" } });
    },
  });
  published = { locale: "es", timeZone: "UTC" };
  const t = createTranslator("test.lazy");
  // The catalog is a chunk the page has not fetched: the first render reads the fallback rather than blocking,
  // and it is not a stale catalog — a warning saying so would tell every non-English viewer to re-run a check.
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => warnings.push(String(line));
  try {
    assert.equal(t("open"), "Open");
  } finally {
    console.warn = original;
  }
  assert.deepEqual(warnings, [], "a deferred catalog in flight is not reported as stale");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(loads, 1, "the Spanish catalog was fetched once");
  assert.equal(t("open"), "Abrir", "and answers in Spanish once it landed");
  published = null;
  assert.equal(createTranslator("test.lazy")("open"), "Open", "an English viewer's words are static");
  assert.equal(loads, 1, "no locale chunk is fetched for English");
});

test("a host's words come before every catalog", () => {
  register();
  published = { locale: "es", timeZone: "UTC" };
  const t = createTranslator("test.pack.toolbar");
  setHostWords({ "test.pack.toolbar.rowCount": "{count, plural, one {# design} other {# designs}}" });
  try {
    assert.equal(t("rowCount", { count: 3 }), "3 designs", "the host's word wins over the viewer's catalog");
    assert.equal(t("save"), "Guardar", "a key the host has no word for reads the catalog");
  } finally {
    __resetMessagesForTest();
    published = null;
  }
  assert.equal((globalThis as { commandagiHostWords?: unknown }).commandagiHostWords, undefined, "the reset forgets the host's words");
});
