/**
 * The desktop app's own words (tray, native dialogs, pickers, the sign-in tab) in the workbench's locales. The
 * workbench in the window resolves its own; these are the strings the operating system draws.
 *
 * The language is the OS's per-app choice: macOS lists the app's languages from CFBundleLocalizations
 * (electron-builder.yml) and `app.getPreferredSystemLanguages()` returns the one picked there first.
 */
import ar from "./messages/ar.json";
import de from "./messages/de.json";
import en from "./messages/en.json";
import es from "./messages/es.json";
import fr from "./messages/fr.json";
import id from "./messages/id.json";
import ja from "./messages/ja.json";
import ptBR from "./messages/pt-BR.json";
import zhHans from "./messages/zh-Hans.json";

export type MessageKey = keyof typeof en;
type Catalog = Record<MessageKey, string>;

export const CATALOGS: Record<string, Catalog> = {
  en,
  es,
  "zh-Hans": zhHans,
  ja,
  "pt-BR": ptBR,
  fr,
  de,
  ar,
  id,
};

/** The catalog locale for an OS language tag (`pt-PT` → `pt-BR`, `zh-CN` → `zh-Hans`), or null. */
export function matchLocale(tag: string): string | null {
  const parts = tag.replace(/_/g, "-").toLowerCase().split("-");
  const base = parts[0] ?? "";
  if (base === "zh") {
    // Traditional Chinese has no catalog; Simplified is not its nearest match for a reader of Traditional.
    return parts.includes("hant") || parts.some((p) => ["tw", "hk", "mo"].includes(p)) ? null : "zh-Hans";
  }
  if (base === "pt") return "pt-BR";
  return Object.keys(CATALOGS).find((k) => k.toLowerCase() === base) ?? null;
}

/** The first of the person's languages that has a catalog; English when none does. */
export function pickLocale(preferred: readonly string[]): string {
  for (const tag of preferred) {
    const hit = matchLocale(tag);
    if (hit) return hit;
  }
  return "en";
}

let locale = "en";

export function setLocale(next: string): void {
  locale = CATALOGS[next] ? next : "en";
}

export function currentLocale(): string {
  return locale;
}

/** The message in the current locale, `{name}` filled from `values`. */
export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  const message = CATALOGS[locale]?.[key] ?? en[key];
  return message.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
}
