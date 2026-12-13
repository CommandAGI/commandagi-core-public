/**
 * THE EDA EDITOR'S OWN CHROME CATALOG — `editors.eda`.
 *
 * Mirrors `packages/applets/docs/src/messages.ts` / `packages/applets/video/src/messages.ts` (.old/docs/product/I18N.md §2d:
 * each `packages/applets/*` owns its own `editors.<x>` catalog beside its UI). Each `.tsx` file under `ui/`
 * (at any depth) that has React/hook context gets its own sub-area. So far:
 *
 *   - `importSheet` — `ui/components/ImportSheet.tsx`, the registry-driven "Import…" dialog (Drive file
 *     picker + the list of importers `importersFor(kind, "eda")` finds for the selected file). The
 *     per-importer button label is registry DATA (`ImporterDef.label`, authored in `ui/importers/*.ts` —
 *     a plain module with no React/hook context of its own, e.g. `ui/importers/tscircuit.ts`'s
 *     `"tscircuit (.tsx) → Schematic"`), so it is translated here via a local importer-id → key-suffix
 *     map (`IMPORTER_LABEL_SUFFIX`) rather than by giving that module a translator — an importer whose id
 *     isn't in the map still renders (its raw English label), so a future `registerImporter({ to: "eda" })`
 *     never breaks the sheet, it just ships untranslated until its own entry is added.
 *
 * More sub-areas land here as the rest of `ui/**` (SimPanel.tsx, Board3D.tsx, BomPanel.tsx, SchEditor.tsx,
 * PcbEditor.tsx, …) is translated — one area per file with hook context, matching how
 * `packages/applets/video/src/messages.ts` documents its own per-file areas.
 *
 * `ui/lib/**\/*.ts`, `model/*.ts`, `lib/edit/*.ts`, `lib/model/*.ts`, `lib/export/*.ts` and
 * `ui/importers/*.ts` have NO catalog entries of their own — confirmed no React/hook context (no
 * "use client", no react imports in any of them), so they are plain function/data modules with nothing
 * to call `useTranslations` from (.old/docs/product/I18N.md §1c). A UI file that needs a label for data
 * sourced from one of them resolves it on ITS OWN side via a local id→key-suffix mapping, never by
 * giving the data module a translator.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/eda --catalog-root packages/applets/eda/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.eda.json";

export const EDA_NAMESPACE = "editors.eda";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(EDA_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.eda.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.eda.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.eda.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.eda.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.eda.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.eda.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.eda.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.eda.json", { with: { type: "json" } }),
});
