/**
 * The studio's own catalog, `editors.geoeconomics`: the declared operations' names, fields and values
 * (docs/operations-and-tools.md § messages) and the operations bar. The studio's other text is the web app's
 * catalog (`messages/en/app.json`, `./intl.ts`).
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.geoeconomics.json";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations: useGeoMessages } = defineMessages("editors.geoeconomics", { en, es: () => import("../../messages/es/editors.geoeconomics.json", { with: { type: "json" } }), "zh-Hans": () => import("../../messages/zh-Hans/editors.geoeconomics.json", { with: { type: "json" } }), ja: () => import("../../messages/ja/editors.geoeconomics.json", { with: { type: "json" } }), "pt-BR": () => import("../../messages/pt-BR/editors.geoeconomics.json", { with: { type: "json" } }), fr: () => import("../../messages/fr/editors.geoeconomics.json", { with: { type: "json" } }), de: () => import("../../messages/de/editors.geoeconomics.json", { with: { type: "json" } }), ar: () => import("../../messages/ar/editors.geoeconomics.json", { with: { type: "json" } }), id: () => import("../../messages/id/editors.geoeconomics.json", { with: { type: "json" } }) });
