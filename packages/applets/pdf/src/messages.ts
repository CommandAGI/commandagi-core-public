/**
 * THE PDF APP'S OWN CHROME CATALOG — `editors.pdf` (each `packages/applets/*` owns its `editors.<x>` catalog beside
 * its UI, .old/docs/product/I18N.md §2d).
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.pdf.json";

export const PDF_NAMESPACE = "editors.pdf";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(PDF_NAMESPACE, { en, es: () => import("../messages/es/editors.pdf.json", { with: { type: "json" } }), "zh-Hans": () => import("../messages/zh-Hans/editors.pdf.json", { with: { type: "json" } }), ja: () => import("../messages/ja/editors.pdf.json", { with: { type: "json" } }), "pt-BR": () => import("../messages/pt-BR/editors.pdf.json", { with: { type: "json" } }), fr: () => import("../messages/fr/editors.pdf.json", { with: { type: "json" } }), de: () => import("../messages/de/editors.pdf.json", { with: { type: "json" } }), ar: () => import("../messages/ar/editors.pdf.json", { with: { type: "json" } }), id: () => import("../messages/id/editors.pdf.json", { with: { type: "json" } }) });
