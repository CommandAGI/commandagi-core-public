/**
 * THE SLIDES EDITOR'S OWN CHROME CATALOG — `editors.deck`.
 *
 * Mirrors `packages/applets/docs/src/messages.ts` exactly (.old/docs/product/I18N.md §2d). Four sub-areas,
 * one per source file: `editor` (`ui/DeckEditor.tsx` — toolbar, menu,
 * panels, tabs, save/load shells), `slideList` (`ui/SlideList.tsx` — the left-rail thumbnail list),
 * `inspector` (`ui/Inspector.tsx` — the right-dock properties panel, including the LAYOUT picker and
 * the placeholder-inheritance note), `present` (`ui/Present.tsx` — the fullscreen
 * slideshow's prev/next/exit controls).
 *
 * `document.ts`'s default seed content (the stock layouts' names and placeholder prompts, "Untitled")
 * is DELIBERATELY NOT in this catalog: that module is pure functions with no React/hook context, so it
 * cannot reach a translator without threading locale through every caller — the same category of gap
 * as `app-doc/render-model.ts`. `scene.ts`, `export.ts` and `ui/SlideSurface.tsx` carry no prose
 * either: they compile and render, and every string in them came from the document.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/decks --catalog-root packages/applets/decks/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.decks.json";

export const DECK_NAMESPACE = "editors.decks";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(DECK_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.decks.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.decks.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.decks.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.decks.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.decks.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.decks.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.decks.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.decks.json", { with: { type: "json" } }),
});
