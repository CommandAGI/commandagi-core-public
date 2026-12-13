/**
 * THE DIGITAL TWIN'S OWN CHROME CATALOG — `editors.twin` (the workplate view shared by the 3D app's CAM and
 * slicing modes). `view` is the workspace and its controls; `note` the annotations shown beside the machine.
 * Measurements (mm, mm/min, rpm, °C) are interpolated, never translated.
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../../../messages/en/editors.twin.json";

export const TWIN_NAMESPACE = "editors.twin";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(TWIN_NAMESPACE, {
  en,
  es: () => import("../../../messages/es/editors.twin.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../../../messages/zh-Hans/editors.twin.json", { with: { type: "json" } }),
  ja: () => import("../../../messages/ja/editors.twin.json", { with: { type: "json" } }),
  "pt-BR": () => import("../../../messages/pt-BR/editors.twin.json", { with: { type: "json" } }),
  fr: () => import("../../../messages/fr/editors.twin.json", { with: { type: "json" } }),
  de: () => import("../../../messages/de/editors.twin.json", { with: { type: "json" } }),
  ar: () => import("../../../messages/ar/editors.twin.json", { with: { type: "json" } }),
  id: () => import("../../../messages/id/editors.twin.json", { with: { type: "json" } }),
});
