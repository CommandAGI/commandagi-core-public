/**
 * The words of a painting's type, layer styles, masks and channels — `editors.paintLayer` (en, es, zh-Hans).
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.paintLayer.json";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages("editors.paintLayer", { en, es: () => import("../messages/es/editors.paintLayer.json", { with: { type: "json" } }), "zh-Hans": () => import("../messages/zh-Hans/editors.paintLayer.json", { with: { type: "json" } }), ja: () => import("../messages/ja/editors.paintLayer.json", { with: { type: "json" } }), "pt-BR": () => import("../messages/pt-BR/editors.paintLayer.json", { with: { type: "json" } }), fr: () => import("../messages/fr/editors.paintLayer.json", { with: { type: "json" } }), de: () => import("../messages/de/editors.paintLayer.json", { with: { type: "json" } }), ar: () => import("../messages/ar/editors.paintLayer.json", { with: { type: "json" } }), id: () => import("../messages/id/editors.paintLayer.json", { with: { type: "json" } }) });
