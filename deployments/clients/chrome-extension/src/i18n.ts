/**
 * The extension's words, from Chrome's own `_locales/<locale>/messages.json` (`public/_locales`). Chrome picks the
 * locale from the browser's language; the manifest's name and description use the same files (`__MSG_extName__`).
 *
 * Outside Chrome (the `node --test` suites) there is no `chrome.i18n`, so a message comes from the English file,
 * filled the way Chrome fills `$1`…`$9`.
 */
import en from "../public/_locales/en/messages.json";

export type MessageKey = keyof typeof en;

interface I18nApi {
  getMessage(name: string, substitutions?: string[]): string;
}

function api(): I18nApi | undefined {
  return (globalThis as { chrome?: { i18n?: I18nApi } }).chrome?.i18n;
}

export function t(key: MessageKey, ...substitutions: string[]): string {
  const message = api()?.getMessage(key, substitutions);
  if (message) return message;
  return en[key].message.replace(/\$(\d)/g, (all, n: string) => substitutions[Number(n) - 1] ?? all);
}

/**
 * Put the messages into an extension page: `data-i18n` sets an element's text, `data-i18n-placeholder` its
 * placeholder. The page's `lang` and `dir` come from the catalog itself (`pageLang`, `pageDir`), not from Chrome's
 * `@@ui_locale` and `@@bidi_dir`: those follow the browser's UI language, which can differ from the catalog Chrome
 * picked for the extension, and an Arabic page laid out left to right is the mismatch that would show.
 */
export function localizePage(doc: Document): void {
  doc.documentElement.lang = t("pageLang");
  doc.documentElement.dir = t("pageDir");
  for (const el of doc.querySelectorAll<HTMLElement>("[data-i18n]"))
    el.textContent = t(el.dataset.i18n as MessageKey);
  for (const el of doc.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]"))
    el.placeholder = t(el.dataset.i18nPlaceholder as MessageKey);
}
