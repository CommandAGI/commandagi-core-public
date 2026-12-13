/**
 * DATA'S OWN CHROME CATALOG — `editors.data`.
 *
 * Per [I18N](../../../../../.old/docs/product/I18N.md) §2d the catalogs live beside the UI they belong to; the
 * mechanism is documented in `@commandagi/appkit-ui/i18n`.
 *
 * This package is also **Sheet's data mode**: `app-sheet` mounts `ResultGrid` and drives every engine
 * through `@commandagi/app-data/ui/engine`, so Sheet is not actually converted until this is. That is
 * the concrete version of CLAUDE.md's rule that a submodule boundary is a privacy boundary and never a
 * scope boundary.
 *
 * ## §1c, in a package that is almost entirely somebody else's data
 *
 * Translated: panel titles, buttons, empty states, error prefixes, the profiler's stat names. Never
 * translated, and interpolated instead:
 *
 *   - **table, view and column names**, and their SQL types, out of the file's own schema;
 *   - **cell values**, and the profiler's min/max/mean/top values — those come from the data;
 *   - **the SQL the user typed**, and the engine's error text;
 *   - **`NULL`** — SQL's keyword, not the English word "null". It is in the catalog with the same
 *     spelling in all three locales, on purpose: leaving it as a bare literal invites someone to
 *     "finish the job" and translate it, and a grid cell reading `NULO` claims a value the database
 *     does not have.
 *   - **`DuckDB`**, a product name.
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.data.json";

export const DATA_NAMESPACE = "editors.data";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(DATA_NAMESPACE, {
  en,
  es: () => import("../../messages/es/editors.data.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../messages/zh-Hans/editors.data.json", { with: { type: "json" } }),
  ja: () => import("../../messages/ja/editors.data.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../messages/pt-BR/editors.data.json", { with: { type: "json" } }),
  fr: () => import("../../messages/fr/editors.data.json", { with: { type: "json" } }),
  de: () => import("../../messages/de/editors.data.json", { with: { type: "json" } }),
  ar: () => import("../../messages/ar/editors.data.json", { with: { type: "json" } }),
  id: () => import("../../messages/id/editors.data.json", { with: { type: "json" } }),
});
