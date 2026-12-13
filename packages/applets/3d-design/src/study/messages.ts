/**
 * THE STUDY MODE'S OWN CHROME CATALOG — `editors.study` (one sub-area per `.tsx` file, as `../fab/slice/messages.ts`):
 *
 *   - `studyEditor`  — StudyEditor.tsx: loading, the part, the face chosen, Run and its failures.
 *   - `panel`        — StudyPanel.tsx: the study as a tree (material, fixtures, load cases, mesh, criteria).
 *   - `results`      — StudyResults.tsx: progress, the verdict, the checks, the convergence chart, the field's legend.
 *   - `newStudy`     — NewStudySection.tsx: "New study" and "New flow study" from a 3D document.
 *   - `flow`         — FlowPanel.tsx: a flow study as a tree (fluid, inlet, outlet, mesh).
 *
 * Not translated: file names, material grades, ids, numbers with their units (mm, N, MPa), and the checks' and
 * criteria's detail sentences, which the runner writes into the run's evidence in English (studies.js) and which are
 * shown as they are recorded.
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.study.json";

export const STUDY_NAMESPACE = "editors.study";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(STUDY_NAMESPACE, {
  en,
  es: () => import("../../messages/es/editors.study.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../messages/zh-Hans/editors.study.json", { with: { type: "json" } }),
  ja: () => import("../../messages/ja/editors.study.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../messages/pt-BR/editors.study.json", { with: { type: "json" } }),
  fr: () => import("../../messages/fr/editors.study.json", { with: { type: "json" } }),
  de: () => import("../../messages/de/editors.study.json", { with: { type: "json" } }),
  ar: () => import("../../messages/ar/editors.study.json", { with: { type: "json" } }),
  id: () => import("../../messages/id/editors.study.json", { with: { type: "json" } }),
});
