/**
 * THE PAINT EDITOR'S OWN CHROME CATALOG — `editors.paint`.
 *
 * Mirrors every other applet's (.old/docs/product/I18N.md §2d): one sub-area per source file with React/hook
 * context. `editor` is `ui/PaintEditor.tsx` (the toolbar, the canvas shell, save/load/export), `brushes`
 * is `ui/BrushPanel.tsx`, `layers` is `ui/LayersPanel.tsx`,
 * `color` is `ui/ColorPanel.tsx`.
 *
 * The ENGINE modules (`types`/`brush`/`document`/`compose`/`package`/`registry`) have no entries and
 * never will: they are pure functions with no hook context, and the one place they produce a
 * human-readable string is an Error message, which is diagnostic text and stays English per §1b.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/paint --catalog-root packages/applets/paint/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.paint.json";

export const PAINT_NAMESPACE = "editors.paint";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(PAINT_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.paint.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.paint.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.paint.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.paint.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.paint.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.paint.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.paint.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.paint.json", { with: { type: "json" } }),
});
