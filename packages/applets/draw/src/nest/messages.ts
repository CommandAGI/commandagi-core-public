/**
 * THE NESTING WORKSPACE'S OWN CHROME CATALOG — `editors.nest`.
 *
 * Mirrors `packages/applets/data/src/ui/messages.ts` (.old/docs/product/I18N.md §2d: each `packages/applets/*` owns
 * its own `editors.<x>` catalog beside its UI, because the editors are separate repos and a submodule
 * boundary is a privacy boundary, never a reason to centralize what belongs local). One sub-area per
 * `.tsx` file with hook context:
 *
 *   - `nestEditor`  — ui/NestEditor.tsx, the shell: load/save, the sheet strip, exports, the unplaced
 *                     banner, and every failure state.
 *   - `sheetCanvas` — ui/SheetCanvas.tsx, the drawing itself (its accessible name and its empty state).
 *   - `partsPanel`  — ui/PartsPanel.tsx, the left rail: what is placed, what is not, and the two
 *                     per-part facts a person edits (quantity, permitted rotations).
 *   - `setupPanel`  — ui/SetupPanel.tsx, the right rail: stock, nesting parameters, beam.
 *   - `importSheet` — ui/ImportSheet.tsx, the SVG import dialog.
 *
 * ## §1c, in a workspace that is mostly numbers
 *
 * Translated: panel titles, field labels, buttons, empty states, the warnings. **Not** translated, and
 * interpolated instead: the file's own part labels and source file names, and every measurement — a
 * millimetre is `mm` in all three locales because it is an SI symbol and not a word, and rewriting it
 * would make the field disagree with the G-code the same screen exports. Degrees are `°`.
 *
 * `G-code` is not translated either. It is the name of a format, and an operator searching their
 * machine's manual for it needs the same eight characters we wrote.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/lasers/src --catalog-root packages/applets/lasers/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../messages/en/editors.nest.json";

export const NEST_NAMESPACE = "editors.nest";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(NEST_NAMESPACE, {
  en,
  es: () => import("../../messages/es/editors.nest.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../messages/zh-Hans/editors.nest.json", { with: { type: "json" } }),
  ja: () => import("../../messages/ja/editors.nest.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../messages/pt-BR/editors.nest.json", { with: { type: "json" } }),
  fr: () => import("../../messages/fr/editors.nest.json", { with: { type: "json" } }),
  de: () => import("../../messages/de/editors.nest.json", { with: { type: "json" } }),
  ar: () => import("../../messages/ar/editors.nest.json", { with: { type: "json" } }),
  id: () => import("../../messages/id/editors.nest.json", { with: { type: "json" } }),
});
