/**
 * The catalog of a task's operations: `editors.tasks` (the op panels' titles, fields and choices, and what a
 * refused write says). The rest of the app's words are the web app's own catalog (`app.tasks.*`).
 *
 * The import that gives a component `useTranslations` is the import that loads the catalog (appkit-ui/i18n.ts).
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.tasks.json";

export const TASKS_NAMESPACE = "editors.tasks";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(TASKS_NAMESPACE, { en, es: () => import("../messages/es/editors.tasks.json", { with: { type: "json" } }), "zh-Hans": () => import("../messages/zh-Hans/editors.tasks.json", { with: { type: "json" } }), ja: () => import("../messages/ja/editors.tasks.json", { with: { type: "json" } }), "pt-BR": () => import("../messages/pt-BR/editors.tasks.json", { with: { type: "json" } }), fr: () => import("../messages/fr/editors.tasks.json", { with: { type: "json" } }), de: () => import("../messages/de/editors.tasks.json", { with: { type: "json" } }), ar: () => import("../messages/ar/editors.tasks.json", { with: { type: "json" } }), id: () => import("../messages/id/editors.tasks.json", { with: { type: "json" } }) });
