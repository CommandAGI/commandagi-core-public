/**
 * THE CAM WORKSPACE'S OWN CHROME CATALOG — `editors.cam`.
 *
 * Mirrors `packages/applets/printers/src/ui/messages.ts` (.old/docs/product/I18N.md §2d: each `packages/applets/*`
 * owns its own `editors.<x>` catalog beside its UI). One sub-area per `.tsx` file with hook context:
 *
 *   - `camEditor`       — ui/CamEditor.tsx, the shell: load/save, generating, exporting, every failure.
 *   - `setupPanel`      — ui/SetupPanel.tsx, the left rail: the solid, the stock, the machine, the part.
 *   - `opsList`         — ui/OpsList.tsx, the PROGRAM: the ordered operations and what is wrong with it.
 *   - `machiningPanel`  — ui/MachiningPanel.tsx, the right rail: the numbers, and what the engines say.
 *   - `toolpathView`    — ui/ToolpathView.tsx, the toolpath and its pass scrubber.
 *   - `runJobSheet`     — ui/RunJobSheet.tsx, choosing a machine and starting the cut.
 *   - `pickFileSheet`   — ui/PickFileSheet.tsx, choosing the STEP or the design out of the Drive.
 *
 * ## §1c, in a workspace that is almost entirely numbers
 *
 * Translated: panel titles, field labels, hints, buttons, empty states, and every sentence that explains
 * a consequence. **Not** translated, and interpolated instead: file names, machine names, and every
 * measurement — `mm`, `rpm`, `mm/min`, `kW`, `cm³/min` are SI symbols and instrument units rather than
 * words, and rewriting one would make the field disagree with the G-code the same screen produced.
 *
 * Four things are deliberately left in English inside interpolations:
 *
 *   - **`G-code`** and **`STEP`**, the names of formats. An operator searching their machine's manual
 *     needs the same characters we wrote.
 *   - **the post-processor labels**. `CAM_POSTS` names controllers — "GRBL (Shapeoko, X-Carve, …)",
 *     "LinuxCNC / EMC2" — which are product names, and a translated controller name is a controller
 *     nobody can find in their own firmware.
 *   - **the feeds engine's warnings**. `evaluateCut` returns machinist's sentences, and it is a portable
 *     engine with no locale — the same engine the Worker runs. Shown verbatim, for the same reason the
 *     server's refusals are.
 *   - **`/fab/cam`'s own refusal text**, per field. That Worker holds no locale and it is the authority;
 *     paraphrasing an authority is how two systems come to disagree in public. Everything this workspace
 *     can check for itself is checked locally and rendered from `problem.*` in the reader's own language,
 *     which is the case that matters — it fires at the keystroke, before any upload.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/cnc/src --catalog-root packages/applets/cnc/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../../messages/en/editors.cam.json";

export const CAM_NAMESPACE = "editors.cam";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(CAM_NAMESPACE, {
  en,
  es: () => import("../../../messages/es/editors.cam.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../../messages/zh-Hans/editors.cam.json", { with: { type: "json" } }),
  ja: () => import("../../../messages/ja/editors.cam.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../../messages/pt-BR/editors.cam.json", { with: { type: "json" } }),
  fr: () => import("../../../messages/fr/editors.cam.json", { with: { type: "json" } }),
  de: () => import("../../../messages/de/editors.cam.json", { with: { type: "json" } }),
  ar: () => import("../../../messages/ar/editors.cam.json", { with: { type: "json" } }),
  id: () => import("../../../messages/id/editors.cam.json", { with: { type: "json" } }),
});
