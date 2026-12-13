import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { t } from "./i18n.js";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "../public");
const storeDir = join(dirname(fileURLToPath(import.meta.url)), "../store/text");
const locales = readdirSync(join(publicDir, "_locales"));
const read = (locale: string): Record<string, { message: string }> =>
  JSON.parse(readFileSync(join(publicDir, "_locales", locale, "messages.json"), "utf8"));
const subs = (s: string) => [...s.matchAll(/\$\d/g)].map((m) => m[0]).sort();

test("the extension ships the workbench's locales, each with every message and its substitutions", () => {
  // Chrome's codes for the shell's locales (scripts/workbench/i18n.mjs SHELL_LOCALES, and English).
  assert.deepEqual([...locales].sort(), ["ar", "de", "en", "es", "fr", "id", "ja", "pt_BR", "zh_CN"]);
  const en = read("en");
  for (const locale of locales) {
    const messages = read(locale);
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort(), locale);
    for (const [key, { message }] of Object.entries(en))
      assert.deepEqual(subs(messages[key]!.message), subs(message), `${locale} ${key}`);
    // The Chrome Web Store refuses a description over 132 characters.
    assert.ok(messages.extDescription!.message.length <= 132, `${locale} extDescription`);
  }
});

test("every message the manifest and the pages name exists, or Chrome refuses to load the extension", () => {
  const en = read("en");
  const manifest = readFileSync(join(publicDir, "manifest.json"), "utf8");
  for (const [, key] of manifest.matchAll(/__MSG_(\w+)__/g)) assert.ok(en[key!], `manifest names ${key}`);
  for (const page of ["popup.html", "robot.html", "options.html"]) {
    const html = readFileSync(join(publicDir, page), "utf8");
    for (const [, key] of html.matchAll(/data-i18n(?:-placeholder)?="(\w+)"/g))
      assert.ok(en[key!], `${page} names ${key}`);
  }
});

test("outside Chrome a message is the English, filled the way Chrome fills it", () => {
  assert.equal(t("statusScreenPinned", "Example"), "Example · pinned");
  assert.equal(t("pairRefused", "shop", "used code"), "shop refused the pairing: used code");
});

test("the store listing's detailed description is written for every locale the extension ships", () => {
  // The store console takes its own text per language; these files are what a person pastes there. They sit beside
  // the extension, not in `_locales`: Chrome never reads them, and the manifest's description is the 132-character
  // one (`extDescription`).
  const storeLocales = readdirSync(storeDir);
  assert.deepEqual(
    [...storeLocales].sort(),
    ["ar", "de", "en", "es", "fr", "id", "ja", "pt-BR", "zh-Hans"],
    "the workbench's nine locales, in the phone store's folder names",
  );
  const english = readFileSync(join(storeDir, "en", "description.txt"), "utf8").trim();
  // The Chrome Web Store refuses a detailed description over 16,000 characters, and a shorter one reads as a stub.
  assert.ok(english.length > 200 && english.length <= 16000, `en: ${english.length} characters`);
  for (const locale of storeLocales) {
    const text = readFileSync(join(storeDir, locale, "description.txt"), "utf8").trim();
    assert.ok(text.length > 200 && text.length <= 16000, `${locale}: ${text.length} characters`);
    assert.match(text, /CommandAGI/, `${locale} names the extension`);
    assert.match(text, /https:\/\/commandagi\.com\/legal\/privacy/, `${locale} carries the privacy policy`);
    // A file that is the English text is a missing translation, not a listing.
    if (locale !== "en") assert.notEqual(text, english, `${locale} is translated`);
  }
});
