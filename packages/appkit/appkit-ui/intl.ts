/**
 * `next-intl`'s client API, over the kit's translator (`./i18n`), for old commandagi web-app components that
 * now live in packages and mount in workbench panes (docs/commandagi.md §6).
 *
 * Those components were written against `next-intl` (`useTranslations("app.studio.shell")`, `t.rich`,
 * `useFormatter().number`). A pane has no Next.js request, no `NextIntlClientProvider` and no server-resolved
 * catalog, so the copied components import this module instead and keep every call site as it was. Their
 * messages are the web app's own catalog, carried by the package that holds the component
 * (`scripts/workbench/app-messages.mjs` writes `messages/en/app.json` from the namespaces the package uses) and
 * registered with {@link registerMessages}. The locale is whatever the host's
 * `formatContext()` publishes (live: a change re-registers each namespace in the new locale, below); a key a locale
 * lacks falls back to English (`./i18n`, §2a).
 */
import { useMemo } from "react";
import {
  createTranslator as kitTranslator,
  defineMessages,
  hasMessage,
  useTranslations as kitTranslations,
  type MessageTree,
  type MessageValues,
  type RichValues,
  type Translator,
} from "./i18n";
import { formatContext } from "./host";

const registered = new Map<string, MessageTree>();

/**
 * Registers a catalog shaped like the web app's (`{ app: { studio: { shell: { … } } } }`). Each namespace
 * subtree (`app.studio.shell`, three levels deep; a second-level subtree whose children are messages is
 * registered whole) is registered once, whichever package brings it first — two packages carrying the same
 * namespace carry the same extracted text. It goes three levels deep because each package carries only the
 * namespaces it uses: two packages may each bring a different part of `app.graph`, and both parts must land.
 */
export function registerMessages(tree: MessageTree): void {
  // The workbench's interface locale and its catalog (packages/appkit/workbench/i18n.js publishes old commandagi's
  // catalogs for it); each namespace registers that locale's subtree beside the package's English.
  const published = (globalThis as { commandagiLocale?: { locale?: string; messages?: MessageTree | null } }).commandagiLocale;
  const localeOf = (root: string): Record<string, MessageTree> => {
    if (!published?.locale || published.locale === "en" || !published.messages) return {};
    const sub = root.split(".").reduce<MessageTree | string | undefined>((node, k) => (node && typeof node === "object" ? node[k] : undefined), published.messages);
    return sub && typeof sub === "object" ? { [published.locale]: sub } : {};
  };
  const register = (root: string, leaf: MessageTree) => {
    if (registered.has(root)) return;
    registered.set(root, leaf);
    defineMessages(root, { en: leaf, ...localeOf(root) });
  };
  for (const [top, sub] of Object.entries(tree)) {
    if (typeof sub === "string") continue;
    for (const [name, mid] of Object.entries(sub)) {
      if (typeof mid === "string") continue;
      const flat = Object.values(mid).some((v) => typeof v === "string");
      if (flat) register(`${top}.${name}`, mid);
      else for (const [ns, leaf] of Object.entries(mid)) if (typeof leaf !== "string") register(`${top}.${name}.${ns}`, leaf);
    }
  }
}

/** The workbench's catalog for `root` in the published locale ({} for English or when it has none). */
function publishedSubtree(root: string): Record<string, MessageTree> {
  const published = (globalThis as { commandagiLocale?: { locale?: string; messages?: MessageTree | null } }).commandagiLocale;
  if (!published?.locale || published.locale === "en" || !published.messages) return {};
  const sub = root.split(".").reduce<MessageTree | string | undefined>((node, k) => (node && typeof node === "object" ? node[k] : undefined), published.messages);
  return sub && typeof sub === "object" ? { [published.locale]: sub } : {};
}

// The interface locale is live: when the workbench publishes another one (i18n.js fires `commandagi:locale` before
// the open surfaces re-render, react/host.jsx), every namespace registered so far gets that locale's subtree too.
(globalThis as { addEventListener?: (type: string, fn: () => void) => void }).addEventListener?.("commandagi:locale", () => {
  for (const [root, leaf] of registered) defineMessages(root, { en: leaf, ...publishedSubtree(root) });
});

export interface IntlTranslator extends Translator {
  has(key: string): boolean;
  raw(key: string): string;
  markup(key: string, values?: MessageValues): string;
}

function extend(namespace: string | undefined, t: Translator): IntlTranslator {
  const ns = namespace ?? "";
  const full = (key: string) => (ns ? `${ns}.${key}` : key);
  const out = ((key: string, values?: MessageValues) => t(key, values)) as IntlTranslator;
  out.rich = (key: string, values?: RichValues) => t.rich(key, values);
  out.has = (key: string) => hasMessage(full(key));
  out.raw = (key: string) => t.raw(key);
  out.markup = (key: string, values?: MessageValues) => t(key, values);
  return out;
}

/** `useTranslations(namespace)` as next-intl has it: `t(key, values)`, `t.rich`, `t.has`, `t.raw`. */
export function useTranslations(namespace?: string): IntlTranslator {
  const t = kitTranslations(namespace ?? "");
  return useMemo(() => extend(namespace, t), [namespace, t]);
}

/** next-intl's `createTranslator({ namespace })` (messages/locale are the registered catalogs). */
export function createTranslator(options: { namespace?: string } | string = {}): IntlTranslator {
  const namespace = typeof options === "string" ? options : options.namespace;
  return extend(namespace, kitTranslator(namespace ?? ""));
}

const localeNow = () =>
  formatContext()?.locale ?? (globalThis as { commandagiLocale?: { locale?: string } }).commandagiLocale?.locale ?? "en";
const timeZoneNow = () => formatContext()?.timeZone;

/** The viewer's locale tag (the host's `formatContext`, English when none is published). */
export function useLocale(): string {
  return localeNow();
}

type DateInput = Date | number | string;
const asDate = (d: DateInput) => (d instanceof Date ? d : new Date(d));

/** `useFormatter()`: number, dateTime, relativeTime and list, through `Intl` in the viewer's locale and zone. */
export function useFormatter() {
  const locale = localeNow();
  const timeZone = timeZoneNow();
  return useMemo(
    () => ({
      number: (value: number | bigint, options?: Intl.NumberFormatOptions) =>
        new Intl.NumberFormat(locale, options).format(value),
      dateTime: (value: DateInput, options?: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(asDate(value)),
      relativeTime: (value: DateInput, now: DateInput | { now?: DateInput } = Date.now()) => {
        const base = typeof now === "object" && !(now instanceof Date) ? (now.now ?? Date.now()) : now;
        const seconds = (asDate(value).getTime() - asDate(base).getTime()) / 1000;
        const units: [Intl.RelativeTimeFormatUnit, number][] = [
          ["year", 31_536_000],
          ["month", 2_592_000],
          ["week", 604_800],
          ["day", 86_400],
          ["hour", 3_600],
          ["minute", 60],
          ["second", 1],
        ];
        const [unit, size] = units.find(([, s]) => Math.abs(seconds) >= s) ?? ["second", 1];
        return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(seconds / size), unit);
      },
      list: (value: Iterable<string>, options?: Intl.ListFormatOptions) =>
        new Intl.ListFormat(locale, options).format(value),
    }),
    [locale, timeZone],
  );
}

/**
 * The resolved viewer for `@commandagi/core/format` (`@/components/FormattingProvider`'s hook). The workbench
 * host always publishes one; with no host this is English in this browser's zone, never a throw.
 */
export function useFormatContext(): { locale: string; timeZone: string } {
  const ctx = formatContext();
  return ctx ?? { locale: "en", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" };
}

export type { Translator, MessageTree };
