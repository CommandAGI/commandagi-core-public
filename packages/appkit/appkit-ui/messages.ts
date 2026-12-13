/**
 * THE UI KIT'S OWN CHROME CATALOG — `editors.kit`.
 *
 * The kit renders chrome every editor wears: the mode switcher, the import banner, the project-files
 * rail, the parameters panel, the shared timeline + transport, and the asset library. Those strings are
 * not any one editor's, so they live here and every editor inherits them translated at once. Each
 * `packages/applets/<x>` owns its own `editors.<x>` catalog beside its UI, per
 * [.old/docs/product/I18N.md](../../../.old/docs/product/I18N.md) §2d.
 *
 * The JSON layout is `messages/<locale>/<namespace>.json`, deliberately identical to
 * `deployments/platform/cloudflare/web-app-worker/messages/`: it is the nested layout `scripts/lib/i18n-catalogs.mjs` already understands, so
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/appkit/appkit-ui --catalog-root packages/appkit/appkit-ui/messages
 *
 * audits this package with **no** change to the i18n tooling. (It is not yet part of `pnpm workbench:check` — see
 * the report in .old/docs/product/I18N.md §9's Phase 8 notes for the one Makefile line that would add it.)
 *
 * WHAT IS IN HERE AND WHAT IS NOT — §1c is the whole rule and it is unforgiving in an editor, where most
 * of what is on screen belongs to the user. Only CHROME is here: menu items, buttons, panel titles,
 * tooltips, empty states, error messages. Never a node name, a layer name, a file name, a sheet name, a
 * parameter name, an asset's license or format, a pinned folder's label, or a cell's contents. Those are
 * interpolated INTO a message (`"Rename {name}"`) and pass through untouched.
 */
import { defineMessages, preloadLocale } from "./i18n";
import en from "./messages/en/editors.kit.json" with { type: "json" };
import enCode from "./messages/en/editors.kit.code.json";
import esCode from "./messages/es/editors.kit.code.json";
import zhHansCode from "./messages/zh-Hans/editors.kit.code.json";
import jaCode from "./messages/ja/editors.kit.code.json";
import ptBRCode from "./messages/pt-BR/editors.kit.code.json";
import frCode from "./messages/fr/editors.kit.code.json";
import deCode from "./messages/de/editors.kit.code.json";
import arCode from "./messages/ar/editors.kit.code.json";
import idCode from "./messages/id/editors.kit.code.json";

/** `editors.kit` — depth two, the shard grain `deployments/platform/cloudflare/web-app-worker/src/i18n/catalog.ts` namespaces at. */
export const KIT_NAMESPACE = "editors.kit";

// English is the fallback every viewer reads, so it is static. The other eight are each their own chunk,
// fetched when a viewer's interface locale is that language: eager, they were 252 kB of every editor
// page (`docs/next.md` § 1, the page-apps' JavaScript), a language most viewers do not read.
//
// The `code` group is the exception: `editors.kit.code.json` is static in every locale (below), because a
// refusal is a sentence the session hands out once and the pane keeps, so it cannot wait for a chunk to
// land the way chrome that renders again each frame can.
//
// Each loader names the attribute Node demands of a JSON module (`ERR_IMPORT_ATTRIBUTE_MISSING` on Node 24,
// which refuses the import and leaves the viewer in English); esbuild strips it and splits the same chunk.
export const { useTranslations, createTranslator } = defineMessages(KIT_NAMESPACE, {
  en,
  es: () => import("./messages/es/editors.kit.json", { with: { type: "json" } }),
  "zh-Hans": () => import("./messages/zh-Hans/editors.kit.json", { with: { type: "json" } }),
  ja: () => import("./messages/ja/editors.kit.json", { with: { type: "json" } }),
  "pt-BR": () => import("./messages/pt-BR/editors.kit.json", { with: { type: "json" } }),
  fr: () => import("./messages/fr/editors.kit.json", { with: { type: "json" } }),
  de: () => import("./messages/de/editors.kit.json", { with: { type: "json" } }),
  ar: () => import("./messages/ar/editors.kit.json", { with: { type: "json" } }),
  id: () => import("./messages/id/editors.kit.json", { with: { type: "json" } }),
});

/**
 * The shared write-back's words — `editors.kit.code`: the source line, the problem, the refusal. Every locale is
 * static here, unlike the chrome above. A refusal is not chrome: the session words it once, synchronously, and the
 * pane keeps that sentence, so a deferred catalog would leave a Spanish viewer reading English for the life of the
 * banner. `packages/appkit/appkit-ui/_shared/refusalWords.ts` reads `editors.kit.code.refusal` through this pack.
 */
defineMessages(`${KIT_NAMESPACE}.code`, {
  en: enCode,
  es: esCode,
  "zh-Hans": zhHansCode,
  ja: jaCode,
  "pt-BR": ptBRCode,
  fr: frCode,
  de: deCode,
  ar: arCode,
  id: idCode,
});

/**
 * Fetch the kit's chrome catalog for `locale` now, and resolve when it has landed.
 *
 * The pack starts this for the viewer's published locale as soon as it is imported; a caller with no render to
 * re-run (a refusal's words, a test) awaits it to read the words in that language.
 */
export const preloadKitLocale = preloadLocale;
