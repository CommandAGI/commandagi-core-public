/**
 * THE DRAW EDITOR'S OWN CHROME CATALOG — `editors.draw`.
 *
 * Mirrors `packages/appkit/appkit-ui/messages.ts` exactly (.old/docs/product/I18N.md §2d: each `packages/applets/*`
 * owns its own `editors.<x>` catalog beside its UI). `drawEditor` is `ui/DrawEditor.tsx` — the shared
 * shell (toolbar, menu, panels, save/export, discard-confirm) across all five Draw modes (paint /
 * vector / diagram / photo / slides). `modes.ts`'s per-mode toolset is DATA ONLY (no hook context) —
 * its `ToolDef.toolKey` is a template-key SUFFIX resolved at DrawEditor's own render site via
 * `t(\`tools.${td.toolKey}\`)`, so `check-catalog-freshness.mjs`'s static resolver can see the
 * "tools.*" wildcard.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/draw --catalog-root packages/applets/draw/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.draw.json";

export const DRAW_NAMESPACE = "editors.draw";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(DRAW_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.draw.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.draw.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.draw.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.draw.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.draw.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.draw.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.draw.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.draw.json", { with: { type: "json" } }),
});
