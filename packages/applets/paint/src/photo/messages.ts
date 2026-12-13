/**
 * THE PHOTO EDITOR'S OWN CHROME CATALOG — `editors.photo`.
 *
 * Mirrors every other applet's (.old/docs/product/I18N.md §2d): one sub-area per source file with React/hook
 * context. `editor` is `ui/PhotoEditor.tsx` (the ribbon, the canvas shell, save/load), `layers` is
 * `ui/LayersPanel.tsx`, `inspector` is `ui/Inspector.tsx`.
 *
 * The ENGINE modules (`pixels`/`blend`/`adjust`/`filters`/`document`/`compose`/`package`) have no
 * entries and never will: they are pure functions with no hook context, and the one place they produce
 * a human-readable string is an Error message, which is diagnostic text and stays English per §1b.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/photo --catalog-root packages/applets/photo/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.photo.json";

export const PHOTO_NAMESPACE = "editors.photo";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(PHOTO_NAMESPACE, {
  en,
  es: () => import("../../messages/es/editors.photo.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../messages/zh-Hans/editors.photo.json", { with: { type: "json" } }),
  ja: () => import("../../messages/ja/editors.photo.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../messages/pt-BR/editors.photo.json", { with: { type: "json" } }),
  fr: () => import("../../messages/fr/editors.photo.json", { with: { type: "json" } }),
  de: () => import("../../messages/de/editors.photo.json", { with: { type: "json" } }),
  ar: () => import("../../messages/ar/editors.photo.json", { with: { type: "json" } }),
  id: () => import("../../messages/id/editors.photo.json", { with: { type: "json" } }),
});
