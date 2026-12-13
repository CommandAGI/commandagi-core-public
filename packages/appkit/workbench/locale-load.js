// The shell's locale loader, apart from the resolver (i18n.js): it finds the catalogs beside this module with
// `import.meta.url`, which Hermes cannot compile, and the phone app imports the resolver (through page-links.js).
import { CATALOGS, SHELL_LOCALES, UI_LOCALES, localeDir, overlay } from './i18n.js';

/**
 * Load the catalogs for `locale` (none for English) from `base` (dist-apps/messages/) and make it the one locale:
 * the resolver and globalThis.commandagiLocale. If a catalog fetch fails, those labels stay in English, and the
 * shell says so once. → the locale in effect.
 */
export async function loadLocale(locale, { base = new URL('./dist-apps/messages/', import.meta.url), shellBase = new URL('./messages/', import.meta.url), fetchImpl = globalThis.fetch } = {}) {
    let messages = null;
    if (locale !== 'en') {
        const get = url => fetchImpl(url).then(r => r.ok ? r.json() : null).catch(() => null);
        const [shell, ...parts] = await Promise.all([
            SHELL_LOCALES.includes(locale) ? get(new URL(`${locale}/workbench.json`, shellBase)) : null,
            ...CATALOGS.map(name => get(new URL(`${locale}/${name}.json`, base)))
        ]);
        if (parts.some(Boolean) || shell)
            messages = overlay(Object.assign({}, ...parts.filter(Boolean)), shell ?? {});
        else {
            console.warn(`i18n: no ${locale} catalog under ${base} (pnpm workbench:bundle copies them); labels stay English`);
            // A shipping locale stays chosen (its lang and direction) and reads English per message until its
            // catalogs arrive; a tag that is no interface locale is English.
            if (!UI_LOCALES.includes(locale))
                locale = 'en';
        }
    }
    const changed = globalThis.commandagiLocale !== undefined && globalThis.commandagiLocale.locale !== locale;
    globalThis.commandagiLocale = { locale, messages };
    try {
        document.documentElement.lang = locale;
        // ar mirrors the shell's chrome (style.css [dir="rtl"]); code, terminals, the 3D view and numbers stay ltr.
        document.documentElement.dir = localeDir(locale);
    }
    catch { }
    if (changed && typeof globalThis.dispatchEvent === 'function')
        globalThis.dispatchEvent(new Event('commandagi:locale'));
    return locale;
}
