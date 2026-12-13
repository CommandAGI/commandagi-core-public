/**
 * Old commandagi's per-app settings (web-app-worker/src/components/settings/apps/*: Settings → Apps → <app>) in the
 * one settings model. Each old preference is now a settings.json key. Most are commandagi-wide settings declared in
 * packages/domain/world/settings.js SETTINGS (files.openInNewTab, terminal.defaultShell, terminal.pinnedComputers,
 * computers.idleTimeoutSec …). This file never declares them a second time: APP_CORE_SETTINGS lists them under the app
 * whose page edited them. The rest are keys that only one app has, declared for the app that owns them (keyed
 * "<app id>.<name>", registered with defineSettings at boot whether or not that app is bundled, and listed under the
 * app in the settings page's *apps* section):
 *
 *   files     "show hidden items" (lib/hidden.ts, which was a per-browser localStorage flag)
 *
 * What was never a preference stays account data on the platform, and the person edits it there: mailboxes and
 * managed domains (email), paired hardware (computers), SMS registration (phone), library folders and drives
 * (files). ACCOUNT_SETTINGS names the old settings route for each; the settings page shows it in its account
 * section (the bundled `account` part: /app/settings, shown in place). Pure data.
 */
import { SETTINGS } from '../../domain/world/settings.js';
// i18n-ignore: definitions read through settings.js, which resolves workbench.setting.<key>.title/hint
export const APP_OWN_SETTINGS = {
    files: {
        'files.showHidden': { type: 'bool', default: false, title: 'Show hidden items', hint: 'Dot-files in every listing an old commandagi app draws' }
    }
};
/** Commandagi-wide settings (SETTINGS) listed under the app or built-in editor they shape, in settings → apps. */
export const APP_CORE_SETTINGS = {
    __proto__: null,
    files: ['files.openInNewTab'],
    postal: ['postal.returnAddress', 'postal.doubleSided', 'postal.providers'],
    code: ['terminal.defaultShell', 'terminal.pinnedComputers'],
    computers: ['computers.idleTimeoutSec']
};
/**
 * app id → the plain actions listed under the app in settings → apps, each { id, title, hint }; settings.js runs them
 * by id. The 3D app's: forget the builds its page kernel kept in this browser.
 */
// i18n-ignore: read through settings.js, which resolves workbench.settings.action.<id>.title/hint
export const APP_ACTIONS = {
    __proto__: null,
    '3d': [{ id: 'clear-kept-builds', title: 'Clear the kept 3D builds', hint: 'The placed files this browser built for 3D documents and their live worlds at rest, kept so a re-open builds and settles none again (IndexedDB, this site only). Cleared, the next open builds and settles them again.' }]
};
/** app id → { route, what }: settings that are account data on the platform, shown in settings → account. */
// i18n-ignore: read through settings.js, which resolves workbench.settings.account.<app>
export const ACCOUNT_SETTINGS = {
    __proto__: null,
    email: { route: '/app/settings?tab=apps&app=email', what: 'Mailboxes, your own domains and connected mail accounts' },
    files: { route: '/app/settings?tab=apps&app=files', what: 'Library folders and drives' },
    computers: { route: '/app/settings?tab=apps&app=computers', what: 'Paired hardware' },
    phone: { route: '/app/settings?tab=apps&app=phones', what: 'Business SMS registration' }
};
/**
 * The settings keys of app `id`, in the order they were declared: the keys the app registered (`defineSettings`: its
 * own, its tools' options `<id>.tools.<tool>.<option>`), the commandagi-wide keys named `<id>.<name>`, and the ones
 * APP_CORE_SETTINGS lists under it. The gear in a pane's header shows when this is not empty. Pure over SETTINGS.
 */
export function appSettingKeys(id) {
    if (!id)
        return [];
    const own = Object.keys(SETTINGS).filter(k => SETTINGS[k].app === id || k.startsWith(`${id}.`));
    return [...new Set([...own, ...(APP_CORE_SETTINGS[id] ?? [])])].filter(k => SETTINGS[k]);
}
/** `<app>.tools.<tool>.<option>` → the tool's id, else null (a key of the app itself). */
export const toolOfSetting = (id, key) => key.startsWith(`${id}.tools.`) ? key.slice(id.length + 7).split('.')[0] : null;
