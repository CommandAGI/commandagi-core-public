/**
 * Labels through one resolver (old commandagi's i18n, docs/ideas-from-commandagi.md). Every label that the shell shows
 * for a registry entry (an app's name, a command's title) and every message that old commandagi's pages and editors
 * show come from one locale and one set of catalogs.
 *
 *   the locale     `workbench.locale` (settings.json) when it names a catalog locale, else the first of this browser's
 *                  languages old commandagi's negotiation accepts (packages/domain/core/src/ui-locale.ts, ported
 *                  below), else English. The locales: en, es, zh-Hans, ja, pt-BR, fr, de, ar, id (owner, 2026-10-22), and
 *                  en-XA (the pseudolocale, never negotiated, only chosen). A locale's missing message reads in English,
 *                  so a locale whose translation is not merged yet (TRANSLATING, scripts/lib/i18n-catalogs.mjs) works.
 *   direction      ar is right to left: loadLocale sets <html dir>, and the shell's chrome mirrors (style.css).
 *   the catalogs   old commandagi's, copied verbatim (deployments/platform/cloudflare/web-app-worker/messages/<locale>/
 *                  core.json, app.json, api.json, notification.json), served from dist-apps/messages/ by the bundle
 *                  (apps.json `copy`). English is the source: the shell's English labels are its own words, so
 *                  English needs no fetch. The shell fetches another locale's catalogs once at boot.
 *   the rule       label(key, english) is the locale's message for `key` when the catalog has one, else `english`
 *                  (never a key path, never blank — old commandagi's §2a). App names are `core.apps.<id>`; the shell's
 *                  own commands are `workbench.command.<id>` (or the command's `titleKey`, with `titleValues`, for the
 *                  commands made per world, file, app or editor) and their categories `workbench.category.<name>`.
 *   the shell's    the shell's own catalog, written for this workbench (old commandagi's catalogs never had its
 *   own words      words): packages/appkit/workbench/messages/<locale>/workbench.json, one per SHELL_LOCALES,
 *                  served with the shell's files and read beside old commandagi's. en-XA and English read the code's
 *                  English. tests/workbench/i18n.test.mjs requires a message in each for every shell command.
 *   bundled code   the shell publishes the loaded locale as `globalThis.commandagiLocale = { locale, messages }`; pages
 *                  (next-intl, scripts/workbench/shims/web-messages.js) and the editors' kit (appkit-ui/intl.ts) read
 *                  their messages from it, over their bundled English.
 *   a host's words a product that mounts the editors under its own name (VibeCAD's studio) publishes
 *                  `globalThis.commandagiHostWords` (key → message, appkit-ui i18n.ts `setHostWords`); label() reads
 *                  it before every catalog. The workbench never sets it, so its own words are these catalogs'.
 *   live           a later loadLocale (the person changed `workbench.locale`) publishes, then fires `commandagi:locale`
 *                  on the page: the kit registers its namespaces again, web-messages.js follows, and every open
 *                  page or editor renders again in the new language (react/host.jsx; a server page resolves again).
 *                  Nothing remounts, so unsaved edits stay.
 */
import { realizationLabel } from '../../domain/world/scopes.js';
export const UI_LOCALES = ['en', 'es', 'zh-Hans', 'ja', 'pt-BR', 'fr', 'de', 'ar', 'id', 'en-XA'];
export const SHIPPING_UI_LOCALES = ['en', 'es', 'zh-Hans', 'ja', 'pt-BR', 'fr', 'de', 'ar', 'id'];
export const CATALOGS = ['core', 'app', 'api', 'notification'];
/** The locales that have a shell catalog (messages/<locale>/workbench.json). */
export const SHELL_LOCALES = ['es', 'zh-Hans', 'ja', 'pt-BR', 'fr', 'de', 'ar', 'id'];
/** How each language names itself: the language list in settings shows these in every interface language. */
export const LOCALE_NAMES = { en: 'English', es: 'Español', 'zh-Hans': '简体中文', ja: '日本語', 'pt-BR': 'Português (Brasil)', fr: 'Français', de: 'Deutsch', ar: 'العربية', id: 'Bahasa Indonesia' };
/** The locales written right to left. The shell mirrors its chrome for them (style.css `[dir="rtl"]`). */
export const RTL_LOCALES = ['ar'];
/** The direction of `locale`'s script: 'rtl' or 'ltr'. */
export const localeDir = locale => RTL_LOCALES.includes(String(locale).split('-')[0]) ? 'rtl' : 'ltr';
const SIMPLIFIED_REGIONS = new Set(['CN', 'SG', 'MY']);
function parseTag(tag) {
    const parts = String(tag).replace(/_/g, '-').split('-').filter(Boolean), out = { language: (parts[0] ?? '').toLowerCase() };
    for (const part of parts.slice(1))
        if (/^[A-Za-z]{4}$/.test(part))
            out.script = part[0].toUpperCase() + part.slice(1).toLowerCase();
        else if (/^([A-Za-z]{2}|\d{3})$/.test(part))
            out.region = part.toUpperCase();
    return out;
}
function matchesUiLocale(osTag, supportedTag) {
    const os = parseTag(osTag), want = parseTag(supportedTag);
    if (os.language !== want.language)
        return false;
    if (!want.script)
        return true;
    if (os.script)
        return os.script === want.script;
    if (want.script === 'Hans')
        return !!os.region && SIMPLIFIED_REGIONS.has(os.region);
    return false;
}
/** Old commandagi's negotiation: the first OS/browser tag that matches one of `supported`, or null. */
export function negotiateUiLocale(osLocales, supported = SHIPPING_UI_LOCALES) {
    for (const osTag of osLocales ?? [])
        if (osTag)
            for (const tag of supported)
                if (matchesUiLocale(osTag, tag))
                    return tag;
    return null;
}
/** The locale a site address's home names (`/ja`, `/pt-br`, `/zh`: sites/build/site.mjs LOCALE_PREFIXES), or null (pure).
 *  The prefix is the tag in lower case, or its language when that is the whole prefix (`zh` is zh-Hans). */
export function addressLocale(pathname) {
    const seg = /^\/([a-z]{2,3}(?:-[a-z]{2,4})?)$/.exec(String(pathname ?? '').toLowerCase())?.[1];
    return seg && seg !== 'en' ? SHIPPING_UI_LOCALES.find(t => t.toLowerCase() === seg) ?? SHIPPING_UI_LOCALES.find(t => t.split('-')[0] === seg) ?? null : null;
}
/** The locale the workbench shows: the setting when it names a catalog locale, else the browser's, else English. */
export function pickLocale(setting, languages = []) {
    if (typeof setting === 'string') {
        const exact = UI_LOCALES.find(l => l.toLowerCase() === setting.toLowerCase());
        if (exact)
            return exact;
        const negotiated = negotiateUiLocale([setting], UI_LOCALES.filter(l => l !== 'en-XA'));
        if (negotiated)
            return negotiated;
    }
    return negotiateUiLocale(languages) ?? 'en';
}
const plain = x => !!x && typeof x === 'object' && !Array.isArray(x);
/** `over` merged into `base` key by key (pure): a locale's catalog over English, so a key that it does not have reads in English. */
export function overlay(base, over) {
    if (!plain(over))
        return base;
    const out = { ...base };
    for (const [k, v] of Object.entries(over))
        out[k] = plain(v) && plain(base[k]) ? overlay(base[k], v) : typeof v === 'string' && !plain(base[k]) ? v : base[k] ?? v;
    return out;
}
const lookup = (tree, key) => key.split('.').reduce((node, k) => node && typeof node === 'object' ? node[k] : undefined, tree);
/**
 * A message with values: `{name}` substitution and ICU plural/select, the part the shell's labels use
 * (`{count, plural, =0 {…} one {# file} other {# files}}`). A message that this cannot parse shows as it is.
 */
export function formatMessage(message, values = {}, locale = 'en') {
    let out = '', i = 0;
    const read = () => { // one {…} argument starting at message[i] === '{'
        let depth = 0, j = i;
        for (; j < message.length; j++) {
            if (message[j] === '{')
                depth++;
            else if (message[j] === '}' && --depth === 0)
                break;
        }
        const body = message.slice(i + 1, j);
        i = j + 1;
        return body;
    };
    while (i < message.length) {
        if (message[i] !== '{') {
            out += message[i++];
            continue;
        }
        const body = read(), comma = body.indexOf(',');
        const name = (comma < 0 ? body : body.slice(0, comma)).trim(), value = values[name];
        if (comma < 0) {
            out += value === undefined ? `{${name}}` : String(value);
            continue;
        }
        const rest = body.slice(comma + 1), kindEnd = rest.indexOf(','), kind = rest.slice(0, kindEnd).trim(), cases = {};
        const options = rest.slice(kindEnd + 1);
        for (let k = 0; k < options.length;) {
            const m = /^\s*(=?[\w-]+)\s*\{/.exec(options.slice(k));
            if (!m)
                break;
            let depth = 0, j = k + m[0].length - 1;
            for (; j < options.length; j++) {
                if (options[j] === '{')
                    depth++;
                else if (options[j] === '}' && --depth === 0)
                    break;
            }
            cases[m[1]] = options.slice(k + m[0].length, j);
            k = j + 1;
        }
        let chosen;
        if (kind === 'plural') {
            const n = Number(value);
            chosen = cases[`=${n}`] ?? cases[new Intl.PluralRules(locale).select(n)] ?? cases.other;
            out += chosen === undefined ? '' : formatMessage(chosen.replace(/#/g, new Intl.NumberFormat(locale).format(n)), values, locale);
        }
        else if (kind === 'select') {
            chosen = cases[String(value)] ?? cases.other;
            out += chosen === undefined ? '' : formatMessage(chosen, values, locale);
        }
        else
            out += value === undefined ? `{${body}}` : String(value);
    }
    return out;
}
const ACCENTS = { a: 'á', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ł', m: 'ɱ', n: 'ñ', o: 'ö', p: 'þ', q: 'ɋ', r: 'ř', s: 'š', t: 'ţ', u: 'ü', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž' };
const accent = text => text.replace(/[a-z]/gi, ch => { const a = ACCENTS[ch.toLowerCase()]; return ch === ch.toLowerCase() ? a : a.toUpperCase(); });
/**
 * The en-XA pseudolocale of one English message (pure): every letter accented, the whole in brackets (`[Ŝáṽé {name}]`).
 * So a string in plain English on screen never went through the resolver, and a truncated string has lost its
 * closing bracket. It keeps arguments and ICU plural/select structure, so it formats like its source message.
 * The shell has no en-XA catalog to keep current: the resolver makes this from the English it gets.
 */
export function pseudo(message) {
    const run = text => {
        let out = '', i = 0;
        while (i < text.length) {
            if (text[i] !== '{') {
                let j = i;
                while (j < text.length && text[j] !== '{')
                    j++;
                out += accent(text.slice(i, j));
                i = j;
                continue;
            }
            let depth = 0, j = i;
            for (; j < text.length; j++) {
                if (text[j] === '{')
                    depth++;
                else if (text[j] === '}' && --depth === 0)
                    break;
            }
            const body = text.slice(i + 1, j), c1 = body.indexOf(','), c2 = c1 < 0 ? -1 : body.indexOf(',', c1 + 1);
            if (c2 < 0)
                out += `{${body}}`;
            else {
                let rest = body.slice(c2 + 1), cases = '';
                for (let k = 0; k < rest.length;) {
                    const m = /^(\s*=?[\w-]+\s*)\{/.exec(rest.slice(k));
                    if (!m)
                        break;
                    let d = 0, e = k + m[0].length - 1;
                    for (; e < rest.length; e++) {
                        if (rest[e] === '{')
                            d++;
                        else if (rest[e] === '}' && --d === 0)
                            break;
                    }
                    cases += `${m[1]}{${run(rest.slice(k + m[0].length, e))}}`;
                    k = e + 1;
                }
                out += `{${body.slice(0, c2 + 1)}${cases}}`;
            }
            i = j + 1;
        }
        return out;
    };
    return `[${run(String(message))}]`;
}
/** A resolver over one locale's catalog tree (pure): label(key, english, values). */
export function createResolver({ locale = 'en', messages = null } = {}) {
    return {
        locale,
        messages,
        label(key, english, values) {
            // A host's own words (appkit-ui i18n.ts `setHostWords`: a product that mounts the editors under its own
            // name) come before every catalog and the code's English.
            const word = globalThis.commandagiHostWords?.[key];
            if (typeof word === 'string')
                return values ? formatMessage(word, values, locale) : word;
            const found = locale !== 'en' && messages ? lookup(messages, key) : undefined, own = typeof found === 'string' && !!found;
            // en-XA: a message that no catalog holds is the pseudolocale of the code's English (see pseudo()).
            const text = own ? found : locale === 'en-XA' && english !== undefined ? pseudo(english) : english ?? key;
            return values ? formatMessage(text, values, own ? locale : 'en') : text;
        }
    };
}
/**
 * The resolver in effect comes from the published locale (`globalThis.commandagiLocale`, below); this module does not
 * keep it. A bundled app (react/pages/*.jsx, the tasks app …) carries its own copy of this file, and every copy must
 * follow the one locale that the shell loaded, at boot and when the person changes `workbench.locale`.
 */
const english = createResolver();
let cache = null;
const active = () => {
    const published = globalThis.commandagiLocale;
    if (!published)
        return english;
    if (cache?.published !== published)
        cache = { published, resolver: createResolver({ locale: published.locale, messages: published.messages }) };
    return cache.resolver;
};
const current = { label: (key, en, values) => active().label(key, en, values), get locale() { return active().locale; } };
/** The one resolver: the locale's message for `key`, else `english` (with `values` formatted in). */
export const label = (key, english, values) => current.label(key, english, values);
/** The function that every shell string goes through (scripts/workbench/i18n-wrap.mjs wraps English text in it): l10n('workbench.ui.<words>', 'English', { values }). */
export const l10n = label;
/** An app's name in the interface locale (old commandagi's `core.apps.<id>`), else its registry name. */
export const appLabel = (id, english) => current.label(`core.apps.${id}`, english);
/** A settings level's / realization's name in the interface locale (`workbench.level.*`), else the English of domain/world/scopes.js. */
export const levelLabel = (r, names) => realizationLabel(r, names, (key, english, values) => current.label(key, english, values));
/** An editor's name in the interface locale: `workbench.editor.<id>`, else old commandagi's `core.apps.<id>`, else `english`. */
export const editorLabel = (id, english) => current.label(`workbench.editor.${id}`, current.label(`core.apps.${id}`, english));
/** A shell command's title (`workbench.command.<titleKey ?? id>`, formatted with `titleValues`), else its registry title. */
export const commandTitle = command => current.label(`workbench.command.${command.titleKey ?? command.id}`, command.titleKey ? command.titlePattern ?? command.title : command.title, command.titleKey ? command.titleValues : undefined);
/** A word with its first letter as a capital: what a registry's lower-case id reads as where a person reads it. */
export const capital = word => word ? word[0].toUpperCase() + word.slice(1) : word;
/**
 * A label's words inside a line ("There is a {noun} {key} already."): its first letter in lower case. A first word
 * with a capital of its own stays (a name, an acronym), and German keeps the capital its nouns have.
 */
export const inLine = words => {
    const text = String(words ?? '');
    if (String(current.locale ?? '').startsWith('de') || !/^\p{Lu}\p{Ll}*(?=$|[^\p{L}])/u.test(text)) return text;
    return text[0].toLocaleLowerCase(current.locale) + text.slice(1);
};
/** A command category's name (`workbench.category.<name>`), else the name itself with a capital. */
export const categoryLabel = category => current.label(`workbench.category.${category}`, capital(category));
export const currentLocale = () => current.locale;
