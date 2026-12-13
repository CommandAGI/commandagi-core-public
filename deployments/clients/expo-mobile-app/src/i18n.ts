/**
 * The words of the phone app's own screens, through the shell's resolver (packages/appkit/workbench/i18n.js): one
 * call shape, `l10n('phone.ui.<words>', 'English', { values })`, with ICU plural and select. The English is in the
 * code; messages/<locale>.json holds the other locales (scripts/workbench/phone-i18n.mjs keeps them whole, in
 * `pnpm workbench:check`). The workbench in the web view negotiates its own locale the same way.
 *
 * The locale is the device's language when the app ships it (old commandagi's negotiation), read once at start from
 * Intl (Hermes reads the OS locale, the per-app language included): Android and iOS restart the app when the person
 * changes the language. This module stays free of react-native so the modules the tests load can use it; the layout
 * direction is src/direction.ts.
 */
import {
  createResolver,
  localeDir,
  negotiateUiLocale,
} from "../../../../packages/appkit/workbench/i18n.js";
import ar from "../messages/ar.json";
import de from "../messages/de.json";
import es from "../messages/es.json";
import fr from "../messages/fr.json";
import id from "../messages/id.json";
import ja from "../messages/ja.json";
import ptBR from "../messages/pt-BR.json";
import zhHans from "../messages/zh-Hans.json";

const CATALOGS: Record<string, object> = { ar, de, es, fr, id, ja, "pt-BR": ptBR, "zh-Hans": zhHans };

/** The device's language. */
function deviceLanguages(): string[] {
  try {
    return [new Intl.DateTimeFormat().resolvedOptions().locale];
  } catch {
    return [];
  }
}

export const locale: string = negotiateUiLocale(deviceLanguages()) ?? "en";
export const isRTL = localeDir(locale) === "rtl";
const resolver = createResolver({ locale, messages: (CATALOGS[locale] ?? null) as never });

/** The locale's message for `key`, else `english`, with `values` formatted in. */
export function l10n(key: string, english: string, values?: Record<string, unknown>): string {
  return resolver.label(key, english, values as never);
}
