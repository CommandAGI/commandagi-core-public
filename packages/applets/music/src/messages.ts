/**
 * THE MUSIC STUDIO'S OWN CHROME CATALOG — `editors.music`.
 *
 * Each `packages/applets/*` owns its `editors.<x>` catalog beside its UI (.old/docs/product/I18N.md §2d); each `ui/*.tsx`
 * file has its own sub-area (`musicEditor` for `ui/MusicEditor.tsx`, `transport`, `arrange`, `pianoRoll`, `mixer`,
 * `inspector`, `library`). `stage-graph.ts` has no entries: it is a data module with no locale to read.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/music --catalog-root packages/applets/music/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.music.json";

export const MUSIC_NAMESPACE = "editors.music";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(MUSIC_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.music.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.music.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.music.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.music.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.music.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.music.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.music.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.music.json", { with: { type: "json" } }),
});
