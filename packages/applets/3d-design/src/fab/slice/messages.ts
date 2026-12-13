/**
 * THE SLICING WORKSPACE'S OWN CHROME CATALOG — `editors.slice`.
 *
 * Mirrors `packages/applets/data/src/ui/messages.ts` (.old/docs/product/I18N.md §2d: each `packages/applets/*` owns
 * its own `editors.<x>` catalog beside its UI). One sub-area per `.tsx` file with hook context:
 *
 *   - `sliceEditor`   — ui/SliceEditor.tsx, the shell: load/save, slicing, exporting, every failure.
 *   - `designPanel`   — ui/DesignPanel.tsx, the left rail: the mesh, the design, the spool, the machine.
 *   - `paramsPanel`   — ui/ParamsPanel.tsx, the right rail: the parameters and what they cost.
 *   - `toolpathView`  — ui/ToolpathView.tsx, the layer view and its scrubber.
 *   - `runJobSheet`   — ui/RunJobSheet.tsx, choosing a machine and starting the print.
 *   - `pickFileSheet` — ui/PickFileSheet.tsx, choosing the mesh or the design out of the Drive.
 *
 * ## §1c, in a workspace that is almost entirely numbers
 *
 * Translated: panel titles, field labels, hints, buttons, empty states, and every sentence that explains
 * a consequence. **Not** translated, and interpolated instead: file names, machine names, and every
 * measurement — `mm`, `°C`, `mm/s` and `g` are SI symbols rather than words, and rewriting one would
 * make the field disagree with the G-code the same screen produced.
 *
 * Two things are deliberately left in English inside interpolations:
 *
 *   - **`G-code`**, the name of a format. An operator searching their machine's manual needs the same
 *     six characters we wrote.
 *   - **the slicer's own refusal text**. `POST /fab/slice` answers a bad parameter with a sentence, and
 *     that Worker holds no locale. It is shown verbatim under the field it belongs to, because
 *     paraphrasing the authority is how two systems come to disagree in public. Everything this
 *     workspace can check for itself is checked locally and rendered from `problem.*` in the reader's
 *     own language, which is the case that matters — it fires at the keystroke, before any request.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/printers/src --catalog-root packages/applets/printers/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../../messages/en/editors.slice.json";

export const SLICE_NAMESPACE = "editors.slice";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(SLICE_NAMESPACE, {
  en,
  es: () => import("../../../messages/es/editors.slice.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../../messages/zh-Hans/editors.slice.json", { with: { type: "json" } }),
  ja: () => import("../../../messages/ja/editors.slice.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../../messages/pt-BR/editors.slice.json", { with: { type: "json" } }),
  fr: () => import("../../../messages/fr/editors.slice.json", { with: { type: "json" } }),
  de: () => import("../../../messages/de/editors.slice.json", { with: { type: "json" } }),
  ar: () => import("../../../messages/ar/editors.slice.json", { with: { type: "json" } }),
  id: () => import("../../../messages/id/editors.slice.json", { with: { type: "json" } }),
});
