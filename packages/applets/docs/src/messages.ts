/**
 * THE DOCUMENT EDITOR'S OWN CHROME CATALOG — `editors.doc`.
 *
 * Mirrors `packages/appkit/appkit-ui/messages.ts` exactly (.old/docs/product/I18N.md §2d: each `packages/applets/*`
 * owns its own `editors.<x>` catalog beside its UI). Two sub-areas, one per source file:
 * `editor` (`ui/DocEditor.tsx` — toolbar, menu, outline, gutter controls, document-info panel) and
 * `blocks` (`ui/blocks.tsx` — per-block-type placeholders and the to-do checkbox's aria-label).
 *
 * `render-model.ts` (the print/HTML projection) has no catalog entry — it emits CSS font stacks and
 * structural markup, no user-facing prose (.old/docs/product/I18N.md §1c).
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/docs --catalog-root packages/applets/docs/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.docs.json";

export const DOC_NAMESPACE = "editors.docs";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(DOC_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.docs.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.docs.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.docs.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.docs.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.docs.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.docs.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.docs.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.docs.json", { with: { type: "json" } }),
});
