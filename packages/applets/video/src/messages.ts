/**
 * THE VIDEO EDITOR'S OWN CHROME CATALOG — `editors.video`.
 *
 * Mirrors `packages/applets/docs/src/messages.ts` / `packages/applets/music/src/messages.ts` (.old/docs/product/I18N.md §2d:
 * each `packages/applets/*` owns its own `editors.<x>` catalog beside its UI). Each `.tsx` file under `ui/`
 * (at any depth) that has React/hook context gets its own sub-area. So far:
 *
 *   - `videoEditor` — `ui/VideoEditor.tsx`, the editor shell: toolbar/menu, load/save flows, the
 *     load-error fallback screen, the left-sidebar library tabs, and the Clip tool-mode's per-kind
 *     viewer switch (including its generic clip-kind fallback sentence).
 *
 * More sub-areas land here as the rest of `ui/ui/**` (RightPanel.tsx, Timeline.tsx, AudioMode.tsx,
 * ClipEditor.tsx, MidiEditor.tsx, …) is translated — one area per file with hook context, matching
 * how `packages/applets/music/src/messages.ts` documents its own per-file areas.
 *
 * `ui/engine/*.ts`, `ui/core/*.ts`, `stage-graph.ts`, `keyframes.ts`, `types.ts`, `project.ts`,
 * and `cube.ts` have NO catalog entries — confirmed no React/hook context (no "use client",
 * no react imports in any of them), so they are plain function/data modules with nothing to call
 * `useTranslations` from (.old/docs/product/I18N.md §1c). A UI file that needs a label for data sourced from
 * one of them (e.g. a `ClipKind` id) resolves it on ITS OWN side via a local id→key-suffix mapping,
 * never by giving the data module a translator.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/video --catalog-root packages/applets/video/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.video.json";

export const VIDEO_NAMESPACE = "editors.video";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(VIDEO_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.video.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.video.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.video.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.video.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.video.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.video.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.video.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.video.json", { with: { type: "json" } }),
});
