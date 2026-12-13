/**
 * Settings, after jterm's settings window (src/components/settings): underline section tabs, name and hint left,
 * control right, choices apply on click. Preferences live in client/prefs.js (~/.commandagi/settings.json, or this
 * browser's user folder when hosted). Nothing secret is stored or shown (never the MCP token).
 *
 * Settings is one page (docs/wave-i.md §2): the `settings` app in a tab of its own, opened from the account/workspace
 * menu and the palette. Never a toolbar icon, a floating window or a pane of panes. There is no second settings page
 * (docs/wave-j.md §15). Sections group by where the change lives: **account** (old commandagi's /app/settings tabs,
 * `mountAccount`), **workspace** (the focused pane's folder: its settings levels, grants, settings files) and **this computer** (appearance,
 * editors, apps, keys, the agent's MCP, updates).
 *
 * The shell imports:
 *   openSettings(section?)  show the settings page at a section, through the shell's `openPage(section)`
 *   renderSettings(container, section, onSection?, onRail?)
 *                           mount the view; `onSection(id)` lets the pane keep the section across reloads, `onRail()`
 *                           hears that the left-dock tab must draw again (the account part's rail came or went)
 *   renderSettingsSections(el, active, pick, rail?)
 *                           the sections, for the pane's left-dock tab, under the account part's rail
 *   updateButton()          the rail's round update button while an update is on offer, else null (updates.js)
 * and calls configureSettings(context) once at boot (see `ctx` below).
 */
import { flagsView } from './flags-view.js';
import { blockedView, invitationsView } from './moderation.js';
import { agentsClient, limitWords } from './agents.js';
import { confinementLine } from './agent-confinement.js';
import { h, button, download } from './dom.js';
import { markdownText } from './markdown-text.js';
import { icon, appIcon } from './icons.js';
import { railPins, moveId } from '../../domain/world/sidebar.js';
import { registry, editorPrefs, kindPrefs, editorsFor, setEditorPreference } from './editors/registry.js';
import { setting, settingOrigin, settingShadowed, settingProblems, updateSetting, onSettings, writableLevels, personalLevel, settingsFileOf, settingsLayer, settingsOrder } from './prefs.js';
import { SETTINGS } from '../../domain/world/settings.js';
import { PLANS, withPlan } from '../../domain/world/agent-cost.js';
import { policyName, withRouteAccount, withRouteBudget } from '../../domain/world/agent-clis.js';
import { ACCOUNT_SETTINGS, APP_ACTIONS, APP_CORE_SETTINGS, appSettingKeys, toolOfSetting } from './app-settings.js';
import { clearKeptBuilds } from './page-kernel.js';
import { controlKind, valueText, parseValue, keyList, levelFor, settingsKeyIndex } from './settings-keys.js';
import { grantsView } from './grants.js';
import { secretReadsView } from './secret-reads.js';
import { setGuidesEnabled, showGuidesAgain } from './guides.js';
import { vpnView } from './vpn.js';
import { mailDomainsView } from './mail-domains.js';
import { THEMES, SCALES } from '../../domain/world/view.js';
import { startUpdates, onUpdates, updateState, updateStatus, currentOffer, applyUpdate, checkNow } from './updates.js';
import { l10n, levelLabel, currentLocale, localeDir, LOCALE_NAMES, SHIPPING_UI_LOCALES } from './i18n.js';
// ---------------------------------------------------------------------------------------------------------------
// appearance: applied at import, before the first render.
// Settings are settings.json files per realization (client/prefs.js, core/settings.js). This page writes one level at
// a time ("save to") and shows where each value comes from.
const KEYS = { theme: 'workbench.theme', locale: 'workbench.locale', scale: 'workbench.scale', quality: 'world.quality', walls: 'world.walls', newTab: 'workbench.newTab', openFiles: 'explorer.openFiles' };
let saveTo = null;
const level = () => writableLevels().includes(saveTo) ? saveTo : writableLevels().includes(personalLevel()) ? personalLevel() : personalLevel();
function readSettings() { return Object.fromEntries(Object.entries(KEYS).map(([k, key]) => [k, setting(key)])); }
function writeSettings(patch) { for (const [k, v] of Object.entries(patch))
    updateSetting(level(), KEYS[k], v).catch(e => ctx.toast(e, true)); applyAppearance(); return readSettings(); }
/** Where a setting's value comes from: "from you (this computer) · replaces your account". */
function originOf(key, opts) {
    const o = settingOrigin(key, opts), under = settingShadowed(key, opts);
    if (o === 'default')
        return l10n('workbench.ui.default', 'Default');
    return l10n('workbench.ui.origin-from', 'From {level} ({realization})', { level: levelLabel(o), realization: o }) + (under.length ? l10n('workbench.ui.origin-replaces', ' · replaces {levels}', { levels: under.map(x => levelLabel(x)).join(', ') }) : '');
}
/** For the command palette ('view: dark theme', …). */
export const themes = THEMES;
export const currentTheme = () => readSettings().theme;
export function setTheme(theme) { if (!THEMES.includes(theme))
    throw Error(l10n('workbench.ui.unknown-theme-theme', 'Unknown theme {theme}', { theme })); writeSettings({ theme }); }
const lightQuery = globalThis.matchMedia?.('(prefers-color-scheme: light)');
const KEPT_THEME = 'commandagi.shownTheme';
const keptTheme = () => { try {
    return localStorage.getItem(KEPT_THEME);
}
catch {
    return null;
} };
let accountAnswered = false;
/**
 * The theme to show. Until the account's levels answer, a theme that only the default names says nothing about this
 * person, so the page keeps the one this device last showed: a slow chain (cloud-levels.js CHAIN_MS) must not turn a
 * light page dark.
 */
export function shownTheme({ theme, fromDefault, answered, kept, prefersLight }) {
    if (!answered && fromDefault && (kept === 'light' || kept === 'dark'))
        return kept;
    return theme === 'system' ? (prefersLight ? 'light' : 'dark') : theme;
}
/** The account's levels are in (or the page has none to wait for): the settings now say the theme. */
export function accountSettingsAnswered() { accountAnswered = true; applyAppearance(); }
function applyAppearance() {
    const { theme, scale } = readSettings(), root = document.documentElement;
    const resolved = shownTheme({ theme, fromDefault: settingOrigin(KEYS.theme) === 'default', answered: accountAnswered, kept: keptTheme(), prefersLight: !!lightQuery?.matches });
    root.dataset.theme = resolved;
    if (accountAnswered)
        try {
            localStorage.setItem(KEPT_THEME, resolved);
        }
        catch { }
    document.querySelector('meta[name=color-scheme]')?.setAttribute('content', resolved);
    // Interface size uses real page zoom where the host offers it (desktop: Electron's webFrame, through the preload).
    // A browser keeps page zoom for itself (Ctrl +/−). Do not use CSS zoom: the shell places menus and docks from
    // pointer and window coordinates, and CSS zoom puts them out of step.
    globalThis.window?.commandagi?.view?.setZoom?.(scale);
}
if (globalThis.document) {
    applyAppearance();
    onSettings(() => applyAppearance());
    lightQuery?.addEventListener('change', () => { if (readSettings().theme === 'system')
        applyAppearance(); });
}
// ---------------------------------------------------------------------------------------------------------------
// what app.js knows
const ctx = {
    /** /host.json when a local host serves the page (npm run dev, desktop), else null (hosted). */
    host: null,
    /** Whether the signed-in account is an admin: the flags section is listed for an admin only. */
    isAdmin: () => false,
    /** { name, address, writable } of the focused pane's folder, or null. */
    folder: () => null,
    /** The request header naming that folder to the local host (its grants routes), or {}. */
    folderHeader: () => ({}),
    /** A world named in a form (an address, or a path from the focused pane's folder) → its address, or null. */
    worldAddress: () => null,
    /** Settings levels in merge order: global, cloud/<account>…, user, folder:<address>…. */
    realizations: () => [],
    /** The shell's render(). Called only when the update button appears, disappears or changes kind. */
    rerender: null,
    showDownloads: null,
    /** (section) => void: show the settings page at a section. */
    openPage: null,
    /** [[value, label]] a new tab may show: every app, and a new document in each editor that can start one. */
    newTabChoices: () => [['files', l10n('workbench.ui.suggested-actions-and-recent-files', 'Suggested actions and recent files')], ['world', 'world'], ['devices', 'devices'], ['simulator', 'simulator']],
    /** [{ id, name, kind: view | app | editor, opens?, untitled?, settings: [keys] }] for the apps section. */
    apps: () => [],
    /** [{ id, name, icon }] the apps a person can pick (app.js pickerApps): what the rail can pin (the sidebar section). */
    railApps: () => [],
    /** Open a page's route in its app (an /app/settings route opens this page's account section). */
    openRoute: null,
    /** Mount old commandagi's account settings at `route` (/app/settings?tab=…) into `element`; returns dispose. */
    mountAccount: null,
    /** The page token from the local host. Its writes and /devices, /platform routes carry it. */
    token: () => '',
    openKeybindings: null,
    toast: (m) => console.log(m)
};
let lastOfferKey = null;
const offerKey = () => { const o = currentOffer(); return o ? `${o.action}:${updateState().available?.version}` : ''; };
/** Call once at boot, after the first render. Starts the update checks. */

export function configureSettings(context) {
    Object.assign(ctx, context);
    void ensureStyles();
    lastOfferKey = offerKey();
    onUpdates(() => { const k = offerKey(); if (k !== lastOfferKey) {
        lastOfferKey = k;
        ctx.rerender?.();
    } });
    return startUpdates();
}
// ---------------------------------------------------------------------------------------------------------------
// update button
/** "update to x" ("updating… 42%", "restart to update", "download x") while an update is on offer, else null. */
export function updateButton() {
    if (!currentOffer())
        return null;
    void ensureStyles();
    // A circle of the left rail (app.js railFoot): its glyph, and the offer's words as its name and tooltip.
    const b = button(icon('download', 18), async () => { try {
        if (await applyUpdate() === 'instructions')
            openSettings('updates');
    }
    catch (e) {
        ctx.toast(e, true);
    } }, { class: 'rail-button update-button' });
    const paint = () => { const o = currentOffer(); if (!o)
        return; b.setAttribute('aria-label', o.label); b.title = o.title === o.label ? o.label : `${o.label}: ${o.title}`; b.disabled = o.action === 'progress'; b.dataset.action = o.action; };
    paint();
    // Live while shown (download progress). Unsubscribes after the shell replaces it.
    let seen = false;
    const off = onUpdates(() => { if (b.isConnected)
        seen = true;
    else if (seen)
        return off(); paint(); });
    return b;
}
// ---------------------------------------------------------------------------------------------------------------
// view
/**
 * Account sections are the web account settings' rail categories (`?tab=`) — the SAME seven pages the web
 * app shows for an individual (`docs/settings.md`; its organization category is an org's alone), so a
 * section in this page and a category there cannot drift. Per-app
 * account data (`?tab=apps&app=`) opens from this computer's apps section (ACCOUNT_SETTINGS) as
 * `account-apps/<app>`. Appearance is this computer's section (written to any level); connections are the
 * Connections app.
 */
const ACCOUNT_TABS = { account: '', 'account-security': 'security', 'account-notifications': 'notifications', 'account-billing': 'billing', 'account-agents': 'agents', 'account-devices': 'devices', 'account-advanced': 'advanced' };
const GROUPS = () => [
    [l10n('workbench.ui.settings-group-account', 'Account'), [['account', l10n('workbench.ui.settings-account-profile', 'Profile')], ['account-security', l10n('workbench.ui.settings-account-security', 'Account and security')], ['account-notifications', l10n('workbench.ui.notifications', 'Notifications')], ['account-billing', l10n('workbench.ui.billing', 'Billing')], ['account-agents', l10n('workbench.ui.agents', 'Agents')], ['account-devices', l10n('workbench.ui.settings-account-devices', 'Devices and hosts')], ['mail', l10n('workbench.ui.mail-domains', 'Mail domains')], ['account-advanced', l10n('workbench.ui.settings-account-advanced', 'Advanced')], ['secret-reads', l10n('workbench.ui.secret-file-reads', 'Secret file reads')], ['blocked', l10n('workbench.ui.blocked', 'Blocked')], ['invitations', l10n('workbench.ui.invitations', 'Invitations')]]],
    [l10n('workbench.ui.settings-group-workspace', 'Workspace'), [['folder', l10n('workbench.ui.folder', 'Folder')], ['grants', l10n('workbench.ui.grants', 'Grants')], ['files', l10n('workbench.ui.settings-files', 'Settings files')]]],
    [l10n('workbench.ui.settings-group-this-computer', 'This computer'), [['appearance', l10n('workbench.ui.appearance', 'Appearance')], ['sidebar', l10n('workbench.ui.settings-section-sidebar', 'Sidebar')], ['editors', l10n('workbench.ui.editors', 'Editors')], ['apps', l10n('workbench.ui.apps', 'Apps')], ['keys', l10n('workbench.ui.every-setting', 'Every setting')], ['keyboard', l10n('workbench.ui.keyboard', 'Keyboard')], ['agent', l10n('workbench.ui.agent-mcp', 'Agent / mcp')], ['network', l10n('workbench.ui.vpn-network', 'Network')], ['updates', l10n('workbench.ui.updates', 'Updates')], ['about', l10n('workbench.ui.about', 'About')]]],
    ...(ctx.isAdmin?.() ? [[l10n('workbench.ui.settings-group-platform', 'Platform'), [['flags', l10n('workbench.ui.flags', 'Feature flags')]]]] : [])
];
/** Grouped sections for navigation (settings-modal.js and renderSettingsSections). */
export const settingsGroups = () => GROUPS();
/** Human label for a section id (including `apps/<id>`, `keys/<key>`, `mail/<org>`). */
export function settingsSectionLabel(id) {
    const raw = String(id ?? 'appearance');
    const base = raw.split('/')[0];
    if (base === 'connections')
        return l10n('workbench.ui.connections', 'Connections');
    if (raw.startsWith('apps/')) {
        const appId = raw.slice(5);
        const name = ctx.apps?.().find(a => a.id === appId)?.name ?? appId;
        return l10n('workbench.ui.name-settings', '{name} settings', { name });
    }
    if (raw.startsWith('keys/'))
        return l10n('workbench.ui.every-setting', 'Every setting');
    for (const [, list] of GROUPS())
        for (const [sid, label] of list)
            if (sid === raw || sid === base)
                return label;
    return l10n('workbench.ui.settings', 'Settings');
}
/**
 * The index of the workbench's own sections (folder, grants, appearance, editors, apps, keyboard, agent, network,
 * updates, about): `{ id, label, group, words }`, where `words` are the settings and terms a section holds. The
 * account's sections are searched by the account page's catalog (docs/settings.md), beside this one.
 */
export function settingsIndex() {
    const words = {
        files: l10n('workbench.ui.settings-words-files', 'settings.json levels global user folder file edit'),
        folder: l10n('workbench.ui.settings-words-folder', 'Folder workspace levels save to origin'),
        grants: l10n('workbench.ui.settings-words-grants', 'Grants authority permission principal bounds revoke'),
        'secret-reads': l10n('workbench.ui.settings-words-secret-reads', 'Secret files env read audit principal who'),
        appearance: l10n('workbench.ui.settings-words-appearance', 'Theme dark light scale zoom language locale quality walls new tab'),
        sidebar: l10n('workbench.ui.settings-words-sidebar', 'Sidebar rail pinned pins apps circles order drag left dock'),
        editors: l10n('workbench.ui.settings-words-editors', 'Editor default open with file kind'),
        apps: l10n('workbench.ui.settings-words-apps', 'App applications guides settings per app'),
        keys: l10n('workbench.ui.settings-words-keys', 'Every key setting json value control raw name'),
        keyboard: l10n('workbench.ui.settings-words-keyboard', 'Keyboard shortcuts keys hotkeys bindings'),
        agent: l10n('workbench.ui.settings-words-agent', 'Agent mcp token claude codex gemini model usage budget'),
        network: l10n('workbench.ui.settings-words-network', 'Network vpn proxy exit'),
        mail: l10n('workbench.ui.settings-words-mail', 'Mail email domain own domain mailbox catch-all forward dns cloudflare token mx dkim'),
        updates: l10n('workbench.ui.settings-words-updates', 'Updates version upgrade release check'),
        about: l10n('workbench.ui.settings-words-about', 'About version source safety downloads'),
        flags: l10n('workbench.ui.settings-words-flags', 'Feature flags cohort beta staff rollout')
    };
    return GROUPS().flatMap(([group, list]) => list.filter(([id]) => id in words).map(([id, label]) => ({ id, label, group, words: words[id] })));
}
/** Pure. The index entries a query matches, best first: a label starting with it, a label holding it, then its words. Every term must match. */
export function searchSettings(query, index = settingsIndex()) {
    const terms = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length)
        return [];
    const rank = e => {
        const label = e.label.toLowerCase(), all = `${label} ${e.group.toLowerCase()} ${e.words.toLowerCase()}`;
        if (!terms.every(t => all.includes(t)))
            return null;
        return terms.every(t => label.startsWith(t)) ? 0 : terms.every(t => label.includes(t)) ? 1 : 2;
    };
    return index.map((e, i) => ({ e, i, r: rank(e) })).filter(x => x.r !== null).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.e);
}
/** Pure. `account-billing` → /app/settings?tab=billing, `account-apps/email` → ?tab=apps&app=email. */
export function accountRoute(section) {
    const [id, app] = String(section).split('/');
    if (id === 'account-apps')
        return app ? `/app/settings?tab=apps&app=${encodeURIComponent(app)}` : '/app/settings?tab=apps';
    const seg = ACCOUNT_TABS[id];
    return seg === undefined ? null : seg ? `/app/settings?tab=${seg}` : '/app/settings';
}
/** Pure. The inverse of accountRoute; null for a route that is not /app/settings. */
export function sectionOfRoute(href) {
    const url = new URL(String(href), 'https://x.invalid');
    if (url.pathname !== '/app/settings')
        return null;
    const tab = url.searchParams.get('tab') ?? '', app = url.searchParams.get('app');
    // `?section=grants`: the workspace's grants (an agent's capabilities list asks a grant there, docs/capabilities.md).
    if (url.searchParams.get('section') === 'grants')
        return 'grants';
    // `?section=mail&account=<org id>`: an account's own mail domains (mail-domains.js); no account is the person's own.
    if (url.searchParams.get('section') === 'mail')
        return url.searchParams.get('account') ? `mail/${url.searchParams.get('account')}` : 'mail';
    if (tab === 'apps')
        return app ? `account-apps/${app}` : 'account-apps';
    return Object.keys(ACCOUNT_TABS).find(id => ACCOUNT_TABS[id] === tab) ?? 'account';
}
/** `mail` is the person's own mail domains, `mail/<org id>` an organisation's: { account } or null. */
const mailOfSection = id => { const m = /^mail(?:\/([A-Za-z0-9._:-]+))?$/.exec(String(id)); return m ? { account: m[1] ?? null } : null; };
/** `apps/<id>` is one app's settings (appView). */
const appOfSection = id => /^apps\/[a-z0-9][a-z0-9-]*$/.test(String(id)) ? String(id).slice(5) : null;
const sectionKnown = id => !!accountRoute(id) || !!mailOfSection(id) || !!views[id] || !!appOfSection(id) || (keysFilterOf(id) !== null && !!SETTINGS[keysFilterOf(id)] || id === 'keys');
let stylesReady = null;
function ensureStyles() {
    const href = new URL('./settings.css', import.meta.url).href;
    if (!stylesReady && ![...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href)) {
        const link = h('link', { rel: 'stylesheet', href });
        stylesReady = new Promise(res => { link.onload = res; link.onerror = res; });
        document.head.append(link);
    }
    return stylesReady ?? Promise.resolve();
}
/**
 * The account this page works in (cloud-levels.js workingAccount): the person's own, or an organisation they manage.
 * This page writes its level, realized over its owners' levels. A switch realizes the new chain without a reload
 * (app.js reloadAccount).
 */
function accountRow(redraw) {
    const a = ctx.accounts;
    if (!a)
        return null;
    const now = a.current();
    if (!now.signedIn)
        return row(l10n('workbench.ui.account', 'Account'), l10n('workbench.ui.not-signed-in-value-no-account', 'Not signed in{value}: no account levels here. Signing in brings your account\'s settings, device definitions and worlds, without a reload.', { value: now.reason ? l10n('workbench.ui.reason-2', ' ({reason})', { reason: now.reason }) : '' }), null);
    const select = h('select', { class: 'st-select', 'aria-label': l10n('workbench.ui.work-in', 'Work in') }, h('option', { value: '' }, l10n('workbench.ui.personname-your-account', '{personName} (your account)', { personName: now.personName })));
    if (now.organisation)
        select.append(h('option', { value: now.account, selected: true }, now.name));
    // One page of accounts, and "more" for the next, asked for by the person: the list is never walked whole.
    const shown = new Set([now.person, now.organisation ? now.account : null]);
    const MORE = '\u0000more';
    let cursor = null;
    const load = () => a.list(cursor).then(page => {
        select.querySelector(`option[value="${MORE}"]`)?.remove();
        for (const x of page.accounts)
            if (!shown.has(x.id)) {
                shown.add(x.id);
                select.append(h('option', { value: x.id }, x.name ?? x.id));
            }
        cursor = page.nextCursor;
        if (cursor)
            select.append(h('option', { value: MORE }, l10n('workbench.ui.more', 'More')));
    }, e => { select.title = e.message; });
    void load();
    select.addEventListener('change', () => {
        if (select.value !== MORE)
            return;
        select.value = now.organisation ? now.account : '';
        void load();
    });
    select.addEventListener('change', () => void a.workIn(select.value || null).then(() => redraw?.(), e => ctx.toast?.(e, true)));
    return row(l10n('workbench.ui.work-in', 'Work in'), l10n('workbench.ui.the-account-whose-level-this-page', 'The account whose level this page writes (its settings.json; worlds and device definitions saved to the account), realized over the levels of the accounts that own it. An organisation you manage is worked in like your own. Now: {value}.', { value: now.organisation ? l10n('workbench.ui.name-an-organisation', '{name}, an organisation', { name: now.name }) : l10n('workbench.ui.your-own-account', 'Your own account') }), select);
}
const openTiers = new Map();
/**
 * Progressive-disclosure group (`<details class="st-tier">`): keeps essential choices calm at top level while
 * letting power users drill into workspace, per-level and protocol controls on demand.
 */
function tier(id, title, meta, children, { open = false, level: lvl = 2, hint = '' } = {}) {
    const items = [children].flat(Infinity).filter(Boolean);
    if (!items.length)
        return null;
    const isOpen = openTiers.has(id) ? openTiers.get(id) : open;
    const details = h('details', { class: `st-tier${lvl > 2 ? ` st-tier-${lvl}` : ''}`, 'data-tier': id, open: isOpen },
        h('summary', { class: 'st-tier-head', ...(hint ? { title: hint } : {}) },
            h('span', { class: 'st-tier-chevron', 'aria-hidden': 'true' }),
            h('span', { class: 'st-tier-title' }, title),
            meta ? h('span', { class: 'st-tier-meta' }, meta) : null),
        h('div', { class: 'st-tier-body' }, items));
    details.addEventListener('toggle', () => openTiers.set(id, details.open));
    return details;
}
function newTabSelect(r, redraw) {
    const KEY = 'workbench.newTab', choices = ctx.newTabChoices(), can = writableLevels().includes(r);
    const own = settingsLayer(r)[KEY] ?? null;
    const select = h('select', { class: 'st-select', 'aria-label': l10n('workbench.ui.new-tab-opens-at-realizationlabel', 'New tab opens, at {realizationLabel}', { realizationLabel: levelLabel(r) }), 'data-newtab-level': r, disabled: !can, title: can ? settingsFileOf(r) ?? r : l10n('workbench.ui.read-only-here-2', 'Read-only here'), onChange: () => updateSetting(r, KEY, select.value || null).then(redraw, e => ctx.toast(e, true)) },
        h('option', { value: '' }, l10n('workbench.ui.inherit', 'Inherit')), own && !choices.some(([v]) => v === own) ? h('option', { value: own }, l10n('workbench.ui.own-not-available-here', '{own} (not available here)', { own })) : null, choices.map(([v, text]) => h('option', { value: v }, text)));
    select.value = own ?? '';
    return select;
}
/**
 * What a new tab opens: the active save level sits directly as one clean row; other levels nest cleanly underneath
 * so per-level overrides stay reachable without flooding Appearance.
 */
function newTabRow(redraw) {
    const KEY = 'workbench.newTab', choices = ctx.newTabChoices(), at = level();
    const name = v => choices.find(([x]) => x === v)?.[1] ?? v;
    const primary = settingsOrder().includes(at) ? at : settingsOrder()[0];
    const hint = l10n('workbench.ui.what-value-t-the-on-the', 'What {value}T, the + on the tab strip and a new split open: the file viewer with no file chosen (suggested actions, recent files), or any app, or a new document in an editor (a file once you save it). Now: {name} · {originOf}.', { value: mac ? l10n('workbench.ui.text-3', '⌘') : l10n('workbench.ui.ctrl', 'Ctrl+'), name: name(setting(KEY)), originOf: originOf(KEY) });
    return row(l10n('workbench.ui.new-tab-opens', 'New tab opens'), hint, primary ? newTabSelect(primary, redraw) : null);
}
function newTabLevelsTier(redraw) {
    const KEY = 'workbench.newTab', at = level(), primary = settingsOrder().includes(at) ? at : settingsOrder()[0];
    const others = settingsOrder().filter(r => r !== primary);
    if (!others.length)
        return null;
    const overridden = others.filter(r => Object.hasOwn(settingsLayer(r), KEY)).length;
    return tier('newtab-levels', l10n('workbench.ui.new-tab-per-level', 'New tab opens per level'), overridden ? String(overridden) : null, others.map(r => row(levelLabel(r), settingsFileOf(r) ?? r, newTabSelect(r, redraw))));
}
/**
 * A setting: its name and its control. What it means, and where its value comes from, is the name's tooltip, not a
 * line of small text under it (owner, 2026-11-20: "there is so much small text that needs to be removed").
 */
function row(label, hint, control, { stacked = false } = {}) {
    const said = hint == null ? '' : typeof hint === 'string' ? hint : hint.textContent ?? '';
    return h('div', { class: 'st-row' + (stacked ? ' stacked' : '') }, h('div', { class: 'st-label', ...(said ? { title: said } : {}) }, h('div', { class: 'st-name' }, label)), control ? h('div', { class: 'st-control' }, control) : null);
}
function segmented(label, options, value, onChange) {
    return h('div', { class: 'st-seg', role: 'radiogroup', 'aria-label': label }, options.map(([v, text]) => button(text, () => onChange(v), { role: 'radio', 'aria-checked': String(v === value), class: v === value ? 'on' : '' })));
}
/** A drop-down for too many choices for a segmented row. It keeps and shows a value that is not a choice. */
function choice(label, options, value, onChange) {
    const known = options.some(([v]) => v === value), select = h('select', { 'aria-label': label, class: 'st-select', onChange: () => onChange(select.value) }, known ? null : h('option', { value, selected: true }, l10n('workbench.ui.value-not-available-here', '{value} (not available here)', { value })), options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    return select;
}
/**
 * The interface languages, each in its own name and script (`lang`, `dir`), in every interface language; the first
 * choice (none) follows the browser. A language name is data, never translated.
 */
function languageChoice(value, onChange) {
    const select = h('select', { class: 'st-select', 'aria-label': l10n('workbench.setting.workbench.locale.title', 'Interface language (BCP-47); null follows the browser'), 'data-setting': 'workbench.locale', onChange: () => onChange(select.value || null) }, h('option', { value: '', selected: !value }, l10n('workbench.ui.default', 'Default')), SHIPPING_UI_LOCALES.map(l => h('option', { value: l, lang: l, dir: localeDir(l), translate: false, selected: l === value }, LOCALE_NAMES[l])));
    return select;
}
/** Text values use `workbench.setting.<key>.choice.<value>` (the check lists them); other values show as written. */
const choiceText = (key, c) => c === null ? l10n('workbench.ui.default', 'Default') : typeof c === 'string' ? l10n(`workbench.setting.${key}.choice.${c}`, c) : String(c);
/**
 * The row that declares the plan of one sign-in (agents.plans, user level: a sign-in is this computer's). `name` is
 * the sign-in's name, or `<cli>-default` for the CLI's own. The plan choices are the plans of that CLI.
 */
function planRow(cli, name, redraw) {
    const user = 'user', declared = (settingsLayer(user)['agents.plans'] ?? {})[name] ?? null;
    const save = (plan, shared) => updateSetting(user, 'agents.plans', (n => Object.keys(n).length ? n : null)(withPlan(settingsLayer(user)['agents.plans'], name, plan, shared))).then(redraw, e => ctx.toast(e, true));
    const can = writableLevels().includes(user), none = l10n('workbench.ui.plan-not-declared', 'Not declared');
    const select = choice(l10n('workbench.ui.plan-of-name', 'Plan of {name}', { name }), [['', none], ...Object.entries(PLANS).filter(([, p]) => p.cli === cli).map(([id, p]) => [id, `${p.name} · $${p.usdPerMonth}/${l10n('workbench.ui.plan-month', 'month')}`])], declared?.plan ?? '', v => save(v || null, declared?.shared));
    select.dataset.planFor = name;
    select.disabled = !can;
    const shared = h('input', { class: 'st-select', 'aria-label': l10n('workbench.ui.plan-shared-with', 'Also used by (for {name})', { name }), placeholder: l10n('workbench.ui.plan-shared-placeholder', 'Also used by…'), value: declared?.shared ?? '', maxlength: 120, disabled: !can || !declared });
    shared.dataset.planSharedFor = name;
    // Enter commits the note, as leaving the field does (a change event fires once either way).
    shared.addEventListener('keydown', e => { if (e.key === 'Enter') shared.blur(); });
    shared.addEventListener('change', () => save(declared.plan, shared.value));
    return row(l10n('workbench.ui.plan-of-name', 'Plan of {name}', { name }), l10n('workbench.ui.plan-row-hint', 'The plan this sign-in is on (agents.plans, your user level). Say who else uses it when you also work in it yourself: an agent on a shared sign-in is charged only for what its own turns used.'), h('div', { class: 'st-inline' }, select, shared));
}
/**
 * The row that chooses which of this computer's accounts pays for one agent on an API route (`agents.routeAccounts`,
 * user level: the key is this computer's, so the instance's `agent.tsx` stays shareable). `inst` is a routed instance
 * from `GET /agents`: `accounts` are the accounts of the route's service that hold its key. A binding this computer
 * does not hold stays chosen and is shown as such, so the row can fix it rather than hide it.
 */
function routeAccountRow(inst, redraw) {
    const user = 'user', bound = (settingsLayer(user)['agents.routeAccounts'] ?? {})[inst.id] ?? '';
    const save = account => updateSetting(user, 'agents.routeAccounts', (n => Object.keys(n).length ? n : null)(withRouteAccount(settingsLayer(user)['agents.routeAccounts'], inst.id, account))).then(redraw, e => ctx.toast(e, true));
    const title = l10n('workbench.ui.account-that-pays-for-id', 'The account that pays for {id}', { id: inst.id });
    const select = choice(title, [['', l10n('workbench.ui.the-first-account-that-holds-the-key', 'The first account that holds the key')], ...(inst.accounts ?? []).map(a => [a, a])], bound, v => save(v || null));
    select.dataset.routeAccountFor = inst.id;
    select.disabled = !writableLevels().includes(user);
    return row(title, l10n('workbench.ui.this-key-is-this-computers-so-the', 'The key is this computer\'s, so it stays out of {id}\'s agent.tsx. {now} pays now; a turn never moves to another account, because a turn cannot be repeated.', { id: inst.id, now: inst.account ?? l10n('workbench.ui.no-key-held', 'No key held') }), select);
}
/**
 * The row that bounds what one agent on an API route may spend in a day (`agents.routeBudgets`, user level). A routed
 * agent has no plan window, so nothing else bounds its key; `inst.spentToday` is what its turns have been priced at
 * since local midnight. Empty takes the entry out: the route's key alone bounds it then.
 */
function routeBudgetRow(inst, redraw) {
    const user = 'user', bound = (settingsLayer(user)['agents.routeBudgets'] ?? {})[inst.id] ?? null;
    const save = usd => updateSetting(user, 'agents.routeBudgets', (n => Object.keys(n).length ? n : null)(withRouteBudget(settingsLayer(user)['agents.routeBudgets'], inst.id, usd))).then(redraw, e => ctx.toast(e, true));
    const title = l10n('workbench.ui.most-id-may-spend-in-a-day', 'The most {id} may spend in a day', { id: inst.id });
    const input = h('input', { class: 'st-select', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', 'aria-label': title, placeholder: l10n('workbench.ui.no-daily-bound', 'No daily bound'), value: bound === null ? '' : String(bound) });
    input.dataset.routeBudgetFor = inst.id;
    input.disabled = !writableLevels().includes(user);
    // Enter commits the bound, as leaving the field does (a change event fires once either way).
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => {
        const usd = input.value.trim() === '' ? null : Number(input.value);
        if (usd !== null && !(Number.isFinite(usd) && usd > 0)) {
            input.value = bound === null ? '' : String(bound);
            return ctx.toast(l10n('workbench.ui.a-daily-bound-is-usd-above-zero', 'A daily bound is a number of USD above zero, or empty for none'), true);
        }
        save(usd);
    });
    const spent = typeof inst.spentToday === 'number' && inst.spentToday > 0
        ? l10n('workbench.ui.amount-spent-today', '{amount} spent today', { amount: `$${inst.spentToday.toFixed(4)}` })
        : l10n('workbench.ui.nothing-spent-today', 'Nothing spent today');
    const budgetControl = typeof inst.spentToday === 'number' && inst.spentToday > 0
        ? h('div', { class: 'st-inline' }, h('span', { class: 'st-status-text' }, spent), input)
        : input;
    return row(title, l10n('workbench.ui.this-daily-bound-holds-the-turns-of-id', 'A routed agent has no plan window, so this bounds its key: its turns\' priced calls from local midnight to now, and at or over the bound a turn is refused before anything is sent. {spent} (agents.routeBudgets, your user level); empty means no bound.', { spent }), budgetControl);
}

/** One app setting as a clean 2-column hairline row; its key, hint and origin live in the row tooltip. */
function appSetting(key, redraw, at = level) {
    // Message keys: workbench.setting.<key>.title / .hint (the check lists them).
    const d = { ...SETTINGS[key], title: l10n(`workbench.setting.${key}.title`, SETTINGS[key].title), hint: SETTINGS[key].hint && l10n(`workbench.setting.${key}.hint`, SETTINGS[key].hint) }, value = setting(key), write = v => updateSetting(at(), key, v).then(redraw, e => ctx.toast(e, true));
    let control;
    if (d.kind === 'bool' || (!d.choices && typeof d.default === 'boolean'))
        control = segmented(d.title, [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], value, write);
    else if (d.choices)
        control = d.choices.length <= 4 ? segmented(d.title, d.choices.map(c => [c, choiceText(key, c)]), value, write) : choice(d.title, d.choices.map(c => [JSON.stringify(c), choiceText(key, c)]), JSON.stringify(value), v => write(JSON.parse(v)));
    else {
        const input = h('input', { class: 'st-select st-mono', 'aria-label': d.title, value: typeof value === 'string' ? value : JSON.stringify(value) });
        // Enter commits the value, as leaving the field does (a change event fires once either way).
        input.addEventListener('keydown', e => { if (e.key === 'Enter')
            input.blur(); });
        input.addEventListener('change', () => { let v = input.value; if (d.kind !== 'text')
            try {
                v = JSON.parse(v);
            }
            catch {
                return ctx.toast(`${key}: ${d.describe}`, true);
            } if (!d.check(v))
            return ctx.toast(`${key}: ${d.describe}`, true); write(v); });
        control = input;
    }
    // The level written to holds its own value: it can give it up (the broader levels' value shows again).
    const own = Object.hasOwn(settingsLayer(at()), key) ? button(l10n('workbench.ui.reset', 'Reset'), () => write(null), { class: 'quiet', title: l10n('workbench.ui.remove-key-from-level', 'Remove {key} from {level}', { key, level: levelLabel(at()) }), 'data-reset': key }) : null;
    const tip = [d.hint, key, originOf(key)].filter(Boolean).join(' · ');
    return h('div', { class: 'st-row st-app-setting', 'data-setting': key },
        h('div', { class: 'st-label', title: tip }, h('div', { class: 'st-name' }, d.title)),
        h('div', { class: 'st-control' }, control, own));
}
/**
 * The level a change made from an app's own settings is written to: the one picked in its "save to", else the focused
 * pane's folder (the most specific writable level, the one that applies to that pane), else the person's level.
 */
let appSaveTo = null;
function appLevel() {
    const levels = writableLevels();
    if (levels.includes(appSaveTo))
        return appSaveTo;
    return levels.filter(r => r.startsWith('folder:')).at(-1) ?? level();
}
/**
 * One app's settings (`apps/<id>`, what the gear in its pane's header opens): its own keys, then its tools' options
 * (`<id>.tools.*`, the operations layer's), nested by complexity and aligned right.
 */
function appView(id, redraw) {
    const name = ctx.apps().find(a => a.id === id)?.name ?? id, keys = appSettingKeys(id), account = ACCOUNT_SETTINGS[id];
    const own = keys.filter(k => !toolOfSetting(id, k)), tools = keys.filter(k => toolOfSetting(id, k));
    const levels = writableLevels(), at = appLevel();
    const where = levels.length ? segmented(l10n('workbench.ui.save-to', 'Save to'), levels.map(r => [r, levelLabel(r)]), at, r => { appSaveTo = r; redraw(); }) : h('span', { class: 'st-status-text' }, l10n('workbench.ui.read-only-here-2', 'Read-only here'));
    return h('div', { 'data-app-settings': id },
        section(l10n('workbench.ui.name-settings', '{name} settings', { name }),
            row(l10n('workbench.ui.save-to', 'Save to'), l10n('workbench.ui.app-settings-levels', 'Settings merge broad → specific ({join}); the most specific wins. Changes here are written to: {value}.', { join: settingsOrder().map(r => levelLabel(r)).join(' → '), value: settingsFileOf(at) ?? l10n('workbench.ui.this-browser', 'This browser') }), where),
            own.map(key => appSetting(key, redraw, appLevel)),
            tools.length ? tier(`app-${id}-tools`, l10n('workbench.ui.tool-options', 'Tool options'), String(tools.length), tools.map(key => appSetting(key, redraw, appLevel)), { open: own.length === 0, hint: l10n('workbench.ui.tool-options-hint', 'Each tool\'s options, as its options bar shows them; a change here reaches the bar, and a change in the bar is written here.') }) : null,
            keys.length ? null : row(l10n('workbench.ui.no-settings', 'No settings'), l10n('workbench.ui.this-app-has-no-settings', 'This app has no settings.'), null),
            account ? row(l10n('workbench.ui.on-your-account', 'On your account'), l10n(`workbench.settings.account.${id}`, account.what), button(l10n('workbench.ui.account-settings', 'Account settings…'), () => ctx.openRoute ? ctx.openRoute(account.route) : ctx.toast(l10n('workbench.ui.account-settings-need-the-local-host', 'Account settings need the local host'), true), { disabled: !ctx.openRoute })) : null,
            row(l10n('workbench.ui.every-app', 'Every app'), null, button(l10n('workbench.ui.all-apps-settings', 'All apps\' settings…'), () => openSettings('apps')))));
}
const section = (title, ...rows) => h('section', { class: 'st-section' }, h('h2', { class: 'pane-title' }, title), rows);
/** `section` by another name, for a view drawn where renderSettings' own `section` (the id shown) hides it. */
const sectionBox = section;
const mono = (text, attrs = {}) => h('code', { class: 'st-mono selectable', ...attrs }, text);
const when = t => t ? new Date(t).toLocaleString() : 'never';
const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
async function copy(text) { try {
    await navigator.clipboard.writeText(text);
    ctx.toast(l10n('workbench.ui.copied', 'Copied'));
}
catch {
    ctx.toast(l10n('workbench.ui.copy-failed-select-the-text-and', 'Copy failed: select the text and copy it'), true);
} }
/** `keys` is the page of every key; `keys/<key>` opens it at one key (a search result). */
const keysFilterOf = id => id === 'keys' ? '' : String(id).startsWith('keys/') ? String(id).slice(5) : null;
/**
 * One row of the page of every key: a control from the key's own check and default (settings-keys.js), the level it
 * saves to (the key's own levels decide which are allowed), and where its value comes from now. A value the key
 * refuses is not written.
 */
function keyRow(key, redraw) {
    const d = SETTINGS[key], kind = controlKind(key), value = setting(key), at = levelFor(key, writableLevels(), level(), personalLevel());
    const title = l10n(`workbench.setting.${key}.title`, d.title ?? key);
    const write = v => at ? updateSetting(at, key, v).then(redraw, e => ctx.toast(e, true)) : ctx.toast(l10n('workbench.ui.key-no-writable-level', '{key}: no level here can hold it ({levels})', { key, levels: d.levels.join(', ') }), true);
    let control;
    if (kind === 'bool')
        control = segmented(title, [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], value, write);
    else if (kind === 'choice')
        control = d.choices.length <= 4 ? segmented(title, d.choices.map(c => [c, choiceText(key, c)]), value, write) : choice(title, d.choices.map(c => [JSON.stringify(c), choiceText(key, c)]), JSON.stringify(value), v => write(JSON.parse(v)));
    else {
        const multi = kind === 'json' && value !== null && typeof value === 'object';
        const input = h(multi ? 'textarea' : 'input', { class: 'st-select st-mono', 'aria-label': title, 'data-key-control': key, rows: multi ? Math.min(12, valueText(kind, value).split('\n').length) : undefined, value: valueText(kind, value) });
        if (multi)
            input.value = valueText(kind, value);
        if (!multi)
            input.addEventListener('keydown', e => { if (e.key === 'Enter')
                input.blur(); });
        input.addEventListener('change', () => { const r = parseValue(key, input.value); input.setAttribute('aria-invalid', String(!r.ok)); if (!r.ok)
            return ctx.toast(r.why, true); write(r.value); });
        control = input;
    }
    const own = at && Object.hasOwn(settingsLayer(at), key) ? button(l10n('workbench.ui.reset', 'Reset'), () => write(null), { class: 'quiet', title: l10n('workbench.ui.remove-key-from-level', 'Remove {key} from {level}', { key, level: levelLabel(at) }), 'data-reset': key }) : null;
    const saves = at ? l10n('workbench.ui.key-saves-to', 'Saves to {level}', { level: levelLabel(at) }) : l10n('workbench.ui.key-saves-nowhere', 'No writable level takes it here');
    const multi = kind === 'json' && value !== null && typeof value === 'object';
    const tip = [originOf(key), d.describe].filter(Boolean).join(' · ');
    return h('div', { class: 'st-row st-app-setting' + (multi ? ' stacked' : ''), 'data-setting': key, 'data-key-row': key },
        h('div', { class: 'st-label', title: tip }, h('div', { class: 'st-name' }, title), h('div', { class: 'st-hint' }, mono(key), ' · ', saves)),
        h('div', { class: 'st-control' }, control, own));
}
function keysView(filter, redraw) {
    const list = h('div', { class: 'st-rows', 'data-key-rows': '' });
    const fill = text => {
        const terms = text.toLowerCase().split(/\s+/).filter(Boolean);
        const shown = keyList().filter(k => terms.every(t => `${k} ${SETTINGS[k].title ?? ''}`.toLowerCase().includes(t)));
        list.replaceChildren(...(shown.length ? shown.map(k => keyRow(k, redraw)) : [h('div', { class: 'st-wait' }, l10n('workbench.ui.no-matching-key', 'No setting matches'))]));
    };
    const label = l10n('workbench.ui.find-a-key', 'Find a key by name…');
    const input = h('input', { class: 'search st-select', type: 'search', placeholder: label, 'aria-label': label, 'data-key-filter': '', value: filter });
    input.addEventListener('input', () => fill(input.value));
    fill(filter);
    const levels = writableLevels(), keep = level();
    const where = levels.length ? segmented(l10n('workbench.ui.save-to', 'Save to'), levels.map(r => [r, levelLabel(r)]), keep, r => { saveTo = r; redraw(); }) : h('span', { class: 'st-status-text' }, l10n('workbench.ui.read-only-here-2', 'Read-only here'));
    return section(l10n('workbench.ui.every-setting', 'Every setting'),
        row(l10n('workbench.ui.save-to', 'Save to'), l10n('workbench.ui.every-key-hint', 'One row for each key of settings.json that has no control elsewhere. A key that the chosen level cannot hold saves to the nearest level that can.'), where),
        row(l10n('workbench.ui.find-a-key', 'Find a key by name…'), null, input),
        list);
}
/**
 * Developer mode (docs/regions.md § file names): off, a file shows by its name and kind ("Blake · Brand") and opens its
 * surface; on, full names and the code of each document. The person's own choice, saved at the person's level.
 */
function developerModeRow(redraw, hint) {
    const key = 'workbench.developerMode', at = levelFor(key, writableLevels(), level(), personalLevel());
    const write = on => at ? updateSetting(at, key, on ? true : null).then(redraw, e => ctx.toast(e, true)) : ctx.toast(l10n('workbench.ui.key-no-writable-level', '{key}: no level here can hold it ({levels})', { key, levels: SETTINGS[key].levels.join(', ') }), true);
    return row(l10n('workbench.ui.developer-mode', 'Developer mode'), l10n('workbench.ui.developer-mode-hint', 'Off: each file shows by its name and kind (Blake · Brand) and opens in its own view. On: full file names (Blake.brand.tsx), and the code of each document beside its view. {hint}', { hint: hint(key) }),
        h('div', { class: 'st-inline', 'data-setting': key }, segmented(l10n('workbench.ui.developer-mode', 'Developer mode'), [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], setting(key) === true, write)));
}
/**
 * The apps pinned on the rail (docs/regions.md § rail pins): the pinned circles in order, then every other app. Drag
 * an app between the two lists, or within the pinned one to reorder it. A click pins or unpins. Keyboard: Enter picks
 * an app up, the arrows move it (down from the last pin unpins it, up from the others pins it last), Enter drops it,
 * Escape puts it back, Delete unpins. Each drop writes `workbench.rail.pins` at the person's own level. A pin of an
 * app this workbench does not list is kept as it is: another computer may list it.
 */
function railPinsEditor(redraw) {
    const KEY = 'workbench.rail.pins', apps = ctx.railApps(), byId = new Map(apps.map(a => [a.id, a]));
    const at = levelFor(KEY, writableLevels(), personalLevel(), personalLevel());
    const stored = railPins(setting(KEY)), kept = stored.filter(id => !byId.has(id));
    let pins = stored.filter(id => byId.has(id)), held = null, before = null, drag = null;
    const nameOf = id => byId.get(id)?.name ?? id;
    const say = h('span', { class: 'st-pins-say', 'aria-live': 'polite' });
    const write = next => {
        pins = next;
        draw();
        if (!at)
            return ctx.toast(l10n('workbench.ui.key-no-writable-level', '{key}: no level here can hold it ({levels})', { key: KEY, levels: SETTINGS[KEY].levels.join(', ') }), true);
        updateSetting(at, KEY, [...pins, ...kept]).catch(e => ctx.toast(e, true));
    };
    const pinnedList = h('ul', { class: 'st-pins pinned', role: 'listbox', 'aria-label': l10n('workbench.ui.rail-pins-pinned', 'Pinned on the rail'), 'data-pins': 'pinned' });
    const otherList = h('ul', { class: 'st-pins other', role: 'listbox', 'aria-label': l10n('workbench.ui.rail-pins-other', 'Other apps'), 'data-pins': 'other' });
    function item(id, pinned) {
        const a = byId.get(id);
        const li = h('li', { class: 'st-pin' + (held === id ? ' held' : ''), role: 'option', tabindex: '0', 'data-pin-id': id, 'aria-selected': String(pinned), 'aria-grabbed': held === id ? 'true' : 'false', title: pinned ? l10n('workbench.ui.rail-pin-drag-pinned', 'Drag to reorder or unpin; Enter picks up') : l10n('workbench.ui.rail-pin-drag-other', 'Drag to the pinned list, or click to pin') },
            h('span', { class: 'st-pin-circle' }, icon(appIcon(a?.icon), 28)), h('span', { class: 'st-pin-name' }, nameOf(id)));
        li.addEventListener('keydown', e => key(e, id));
        li.addEventListener('pointerdown', e => press(e, id, li));
        return li;
    }
    function draw() {
        const focused = document.activeElement?.closest?.('[data-pin-id]')?.dataset.pinId;
        const others = apps.map(a => a.id).filter(id => !pins.includes(id));
        pinnedList.replaceChildren(...(pins.length ? pins.map(id => item(id, true)) : [h('li', { class: 'st-pins-empty' }, l10n('workbench.ui.rail-pins-none', 'No app is pinned. Drag one here.'))]));
        otherList.replaceChildren(...others.map(id => item(id, false)));
        if (focused)
            [...editor.querySelectorAll('[data-pin-id]')].find(n => n.dataset.pinId === focused)?.focus();
    }
    const announce = id => { const i = pins.indexOf(id); say.textContent = i < 0 ? l10n('workbench.ui.rail-pin-said-other', '{name}: not pinned', { name: nameOf(id) }) : l10n('workbench.ui.rail-pin-said-at', '{name}: pin {n} of {count}', { name: nameOf(id), n: i + 1, count: pins.length }); };
    function key(e, id) {
        const k = e.key, i = pins.indexOf(id);
        if (held === null) {
            if (k === 'Enter' || k === ' ') { e.preventDefault(); held = id; before = pins; draw(); announce(id); }
            else if ((k === 'Delete' || k === 'Backspace') && i >= 0) { e.preventDefault(); write(pins.filter(x => x !== id)); say.textContent = l10n('workbench.ui.rail-pin-said-unpinned', '{name}: unpinned', { name: nameOf(id) }); }
            return;
        }
        if (held !== id)
            return;
        if (k === 'Enter' || k === ' ') { e.preventDefault(); held = null; write(pins); announce(id); return; }
        if (k === 'Escape') { e.preventDefault(); held = null; pins = before; draw(); announce(id); return; }
        const back = k === 'ArrowUp' || k === 'ArrowLeft', on = k === 'ArrowDown' || k === 'ArrowRight';
        if (!back && !on)
            return;
        e.preventDefault();
        if (i < 0) { if (back) pins = [...pins, id]; }
        else if (on && i === pins.length - 1) pins = pins.filter(x => x !== id);
        else pins = moveId(pins, id, back ? i - 1 : i + 1);
        draw();
        announce(id);
    }
    // A pointer drag: past 4 px it is a drag, and the row under the pointer shows where the app lands; less is a click.
    const clear = () => editor.querySelectorAll('.drop-before, .drop-after, .drop-in').forEach(n => n.classList.remove('drop-before', 'drop-after', 'drop-in'));
    function target(x, y) {
        const under = document.elementFromPoint(x, y), over = under?.closest?.('[data-pin-id]'), list = under?.closest?.('[data-pins]');
        if (!list || !editor.contains(list))
            return null;
        if (list.dataset.pins === 'other')
            return { list, pinned: false };
        if (!over || over.dataset.pinId === drag.id)
            return { list, pinned: true, index: over ? pins.indexOf(drag.id) : pins.filter(x => x !== drag.id).length };
        const r = over.getBoundingClientRect(), after = x > r.left + r.width / 2;
        const rest = pins.filter(x => x !== drag.id);
        return { list, pinned: true, over, after, index: rest.indexOf(over.dataset.pinId) + (after ? 1 : 0) };
    }
    function press(e, id, li) {
        if (e.button !== 0 || held !== null)
            return;
        drag = { id, x: e.clientX, y: e.clientY, moved: false, at: null };
        li.setPointerCapture?.(e.pointerId);
        const move = m => {
            if (!drag.moved && Math.hypot(m.clientX - drag.x, m.clientY - drag.y) < 4)
                return;
            drag.moved = true;
            editor.classList.add('dragging');
            li.classList.add('lifted');
            clear();
            drag.at = target(m.clientX, m.clientY);
            if (drag.at?.over) drag.at.over.classList.add(drag.at.after ? 'drop-after' : 'drop-before');
            else drag.at?.list.classList.add('drop-in');
        };
        const up = () => {
            li.removeEventListener('pointermove', move);
            li.removeEventListener('pointerup', up);
            li.removeEventListener('pointercancel', cancel);
            editor.classList.remove('dragging');
            clear();
            const d = drag;
            drag = null;
            if (!d.moved)
                return write(pins.includes(id) ? pins.filter(x => x !== id) : [...pins, id]);
            if (!d.at)
                return draw();
            write(d.at.pinned ? moveId(pins, id, d.at.index) : pins.filter(x => x !== id));
        };
        const cancel = () => { drag = null; editor.classList.remove('dragging'); clear(); draw(); li.removeEventListener('pointermove', move); li.removeEventListener('pointerup', up); li.removeEventListener('pointercancel', cancel); };
        li.addEventListener('pointermove', move);
        li.addEventListener('pointerup', up);
        li.addEventListener('pointercancel', cancel);
    }
    const editor = h('div', { class: 'st-pins-editor', 'data-setting': KEY },
        h('div', { class: 'st-pins-head' }, l10n('workbench.ui.rail-pins-pinned', 'Pinned on the rail')), pinnedList,
        h('div', { class: 'st-pins-head' }, l10n('workbench.ui.rail-pins-other', 'Other apps')), otherList, say);
    draw();
    const reset = at && Object.hasOwn(settingsLayer(at), KEY) ? button(l10n('workbench.ui.reset', 'Reset'), () => updateSetting(at, KEY, null).then(redraw, e => ctx.toast(e, true)), { class: 'quiet', 'data-reset': KEY }) : null;
    return row(l10n('workbench.ui.rail-pins-title', 'Pinned apps'), l10n('workbench.ui.rail-pins-hint', 'The apps on the rail as circles, under its tabs. A click on a circle opens its app. Drag an app here to pin it, drag it within the pinned list to reorder it, or drag it out to unpin it. Keyboard: Enter picks it up, the arrows move it, Enter drops it, Delete unpins it. {origin}', { origin: originOf(KEY) }), h('div', { class: 'st-stack' }, editor, reset), { stacked: true });
}
/** The plain actions of settings → apps (app-settings.js APP_ACTIONS), by id. */
async function appAction(id) {
    if (id === 'clear-kept-builds') {
        const ok = await clearKeptBuilds().catch(() => null);
        ctx.toast(ok === null ? l10n('workbench.ui.kept-builds-not-cleared', 'The kept 3D builds could not be cleared') : l10n('workbench.ui.kept-builds-cleared', 'The kept 3D builds are cleared: the next open builds its files again'), ok === null);
    }
}
const views = {
    flags: () => flagsView({ section, row, tier, toast: ctx.toast }),
    keys: redraw => keysView('', redraw),
    sidebar: redraw => section(l10n('workbench.ui.settings-section-sidebar', 'Sidebar'), railPinsEditor(redraw)),
    appearance(redraw) {
        const s = readSettings();
        const levels = writableLevels(), keep = level();
        const hint = key => originOf(key);
        const saveRow = levels.length > 1
            ? row(l10n('workbench.ui.save-to', 'Save to'), l10n('workbench.ui.settings-are-settings-json-files-broad', 'Settings are settings.json files, broad → specific ({join}); the most specific wins. Choices here are written to: {value}.', { join: settingsOrder().join(' → '), value: settingsFileOf(keep) ?? 'this browser' }), choice(l10n('workbench.ui.save-to', 'Save to'), levels.map(r => [r, levelLabel(r)]), keep, r => { saveTo = r; redraw(); }))
            : null;
        return section(l10n('workbench.ui.appearance', 'Appearance'),
            row(l10n('workbench.ui.theme', 'Theme'), l10n('workbench.ui.system-follows-your-computer-s-light', 'System follows your computer\'s light or dark setting. {hint}', { hint: hint('workbench.theme') }), segmented(l10n('workbench.ui.theme', 'Theme'), THEMES.map(t => [t, { dark: l10n('workbench.ui.theme-dark', 'Dark'), light: l10n('workbench.ui.theme-light', 'Light'), system: l10n('workbench.ui.theme-system', 'System') }[t] ?? t]), s.theme, theme => { writeSettings({ theme }); redraw(); })),
            row(l10n('workbench.ui.interface-language', 'Interface language'), hint('workbench.locale'), languageChoice(s.locale, locale => { writeSettings({ locale }); redraw(); })),
            window.commandagi?.view ? row(l10n('workbench.ui.interface-size', 'Interface size'), l10n('workbench.ui.scales-the-whole-interface-text-and', 'Scales the whole interface, text and controls together. {hint}', { hint: hint('workbench.scale') }), segmented(l10n('workbench.ui.interface-size', 'Interface size'), SCALES.map(x => [x, `${Math.round(x * 100)}%`]), s.scale, scale => { writeSettings({ scale }); redraw(); })) : null,
            newTabRow(redraw),
            saveRow,
            tier('appearance-workspace', l10n('workbench.ui.navigation-and-guides', 'Navigation and guides'), null, [
                row(l10n('workbench.ui.explorer-opens-files', 'Explorer opens files'), l10n('workbench.ui.opens-files-tab-split-or-here', 'In a new tab (a file open in a tab already goes to that tab), beside the focused pane (split), or in it. {hint}', { hint: hint('explorer.openFiles') }), segmented(l10n('workbench.ui.explorer-opens-files', 'Explorer opens files'), [['tab', l10n('workbench.ui.in-a-new-tab', 'In a new tab')], ['split', l10n('workbench.ui.beside', 'Beside')], ['here', l10n('workbench.ui.in-the-pane', 'In the pane')]], s.openFiles, openFiles => { writeSettings({ openFiles }); redraw(); })),
                row(l10n('workbench.ui.guides', 'Guides'), l10n('workbench.ui.guides-hint', 'A short guide points at the controls of a surface the first time you open it. {hint}', { hint: hint('guides.enabled') }), h('div', { class: 'st-inline', 'data-setting': 'guides.enabled' }, segmented(l10n('workbench.ui.guides', 'Guides'), [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], setting('guides.enabled'), on => { void setGuidesEnabled(on).then(redraw); }), button(l10n('workbench.ui.guides-again', 'Show the guides again'), () => { void showGuidesAgain().then(() => { ctx.toast(l10n('workbench.ui.guides-again-done', 'Each guide shows again the next time you open its surface')); redraw(); }); }, { class: 'quiet', 'data-guides-again': '' }))),
                developerModeRow(redraw, hint),
                row(l10n('workbench.keys.title', 'Keyboard shortcuts'), l10n('workbench.ui.every-command-and-its-keys-a-folder', 'Every command and its keys; a remapped key is written to workbench.keybindings at the level you pick there (yours by default, or this folder\'s). {hint}', { hint: hint('workbench.keybindings') }), button(l10n('workbench.ui.keyboard-shortcuts', 'Keyboard shortcuts…'), () => ctx.openKeybindings?.(), { disabled: !ctx.openKeybindings })),
            ]),
            tier('appearance-advanced', l10n('workbench.ui.quality-walls-and-levels', 'Quality, walls and levels'), null, [
                row(l10n('workbench.ui.3d-quality', '3d quality'), l10n('workbench.ui.realistic-shadows-ambient-occlusion-filmic-tone', 'Realistic: shadows, ambient occlusion, filmic tone. Fast: the cheap path for slow GPUs. {hint}', { hint: hint('world.quality') }), segmented(l10n('workbench.ui.3d-quality', '3d quality'), [['realistic', l10n('workbench.ui.quality-realistic', 'Realistic')], ['fast', l10n('workbench.ui.quality-fast', 'Fast')]], s.quality, quality => { writeSettings({ quality }); redraw(); })),
                row(l10n('workbench.ui.walls', 'Walls'), l10n('workbench.ui.draw-a-world-s-walls-by', 'Draw a world\'s walls by default (the floor is always drawn). {hint}', { hint: hint('world.walls') }), segmented(l10n('workbench.ui.walls', 'Walls'), [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], s.walls, walls => { writeSettings({ walls }); redraw(); })),
                !window.commandagi?.view ? row(l10n('workbench.ui.interface-size', 'Interface size'), l10n('workbench.ui.use-your-browser-s-zoom-value', 'Use your browser\'s zoom: {value} + and {value} − scale text and controls together, and the browser remembers it for this site.', { value: mac ? l10n('workbench.ui.text-3', '⌘') : l10n('workbench.ui.ctrl-2', 'Ctrl') }), h('span', { class: 'st-status-text' }, l10n('workbench.ui.browser-zoom', 'Browser zoom'))) : null,
                newTabLevelsTier(redraw),
            ], { level: 3 }));
    },
    editors(redraw) {
        const prefs = editorPrefs(), exts = [...new Set(registry.all().flatMap(e => e.extensions))].sort();
        const choosable = exts.map(ext => ({ ext, list: editorsFor('file' + ext), builtIn: registry.resolve('file' + ext, { prefs: {} })[0] })).filter(x => x.list.length > 1);
        const makeRow = ({ ext, list, builtIn }) => row(ext, prefs[ext] ? l10n('workbench.ui.your-default-built-in-is-value', 'Your default · built-in is {value}', { value: builtIn?.name ?? '—' }) : l10n('workbench.ui.built-in-default', 'Built-in default'), h('div', { class: 'st-inline' }, segmented(l10n('workbench.ui.ext-opens-with', '{ext} opens with', { ext }), list.map(e => [e.id, e.name]), list[0].id, id => { setEditorPreference(ext, id === builtIn?.id ? null : id); redraw(); }), prefs[ext] ? button(l10n('workbench.ui.reset', 'Reset'), () => { setEditorPreference(ext, null); redraw(); }, { class: 'quiet', title: l10n('workbench.ui.back-to-name', 'Back to {name}', { name: builtIn?.name }) }) : null));
        const customRows = choosable.filter(x => prefs[x.ext]).map(makeRow);
        const defaultRows = choosable.filter(x => !prefs[x.ext]).map(makeRow);
        const set = Object.keys(prefs), byKind = Object.entries(kindPrefs());
        // Per file kind (editor.byKind), as "always open with" and old commandagi's apps write it. An extension's own
        // default (above) is more specific and wins.
        const kindRows = byKind.map(([kind, id]) => row(l10n('workbench.ui.kind-files', '{kind} files', { kind }), l10n('workbench.ui.open-with-value-value2', 'Open with {value}{value2}', { value: registry.get(id)?.name ?? id, value2: registry.get(id) ? '' : l10n('workbench.ui.not-in-this-workbench-ignored', ' (not in this workbench: ignored)') }), h('div', { class: 'st-inline' }, h('span', { class: 'st-status-text' }, registry.get(id)?.name ?? id), button(l10n('workbench.ui.reset', 'Reset'), () => { setEditorPreference('', null, undefined, { kind }); redraw(); }, { class: 'quiet' }))));
        const hasOverrides = customRows.length > 0 || kindRows.length > 0;
        return section(l10n('workbench.ui.editors', 'Editors'),
            row(l10n('workbench.ui.default-editor-per-file-type', 'Default editor per file type'), l10n('workbench.ui.what-a-file-opens-with-when', 'What a file opens with when you click it. "open with…" in a pane\'s menu picks another for one file; "always open with" there sets it for that kind of file (editor.byKind), and the choices below for one extension (editor.default, which wins over its kind). Kept with your preferences.'), set.length ? button(l10n('workbench.ui.reset-all-length', 'Reset all ({length})', { length: set.length }), () => { for (const ext of set)
                setEditorPreference(ext, null); redraw(); }) : h('span', { class: 'st-status-text' }, l10n('workbench.ui.all-built-in', 'All built-in'))),
            ...customRows,
            ...kindRows,
            defaultRows.length ? (hasOverrides ? tier('editors-defaults', l10n('workbench.ui.all-file-types', 'All file types'), String(defaultRows.length), defaultRows) : defaultRows) : (!hasOverrides ? row(l10n('workbench.ui.no-choices', 'No choices'), l10n('workbench.ui.every-registered-file-type-has-one', 'Every registered file type has one editor.'), null) : null));
    },
    apps(redraw) {
        // Each app's settings: settings.json keys "<app>.<name>" (core/settings.js defineSettings), written at the
        // appearance section's "save to" level. Old commandagi's apps keep settings as account data on the platform;
        // for those, a link to that page (app-settings.js).
        const kinds = { view: l10n('workbench.ui.a-shell-view', 'A shell view'), app: l10n('workbench.ui.an-app-a-pane-of-its', 'An app (a pane of its own)'), editor: l10n('workbench.ui.an-editor-old-commandagi', 'An editor (old commandagi)'), 'built-in': l10n('workbench.ui.a-built-in-editor', 'A built-in editor') };
        const listed = ctx.apps(), known = new Set(listed.map(a => a.id));
        const orphans = [...new Set([...Object.values(SETTINGS).map(d => d.app).filter(Boolean), ...Object.keys(APP_CORE_SETTINGS)])].filter(id => !known.has(id)).map(id => ({ id, name: id, kind: null, settings: [] }));
        const configurable = [], passive = [];
        for (const a of [...listed, ...orphans]) {
            const keys = [...new Set([...a.settings, ...appSettingKeys(a.id)])].filter(k => SETTINGS[k]), account = ACCOUNT_SETTINGS[a.id];
            const actions = (APP_ACTIONS[a.id] ?? []).map(act => row(l10n(`workbench.settings.action.${act.id}.title`, act.title), l10n(`workbench.settings.action.${act.id}.hint`, act.hint), button(l10n(`workbench.settings.action.${act.id}.title`, act.title), () => { void appAction(act.id); }, { 'data-app-action': act.id })));
            const accountRowEl = account ? row(l10n('workbench.ui.on-your-account', 'On your account'), l10n(`workbench.settings.account.${a.id}`, account.what), button(l10n('workbench.ui.account-settings', 'Account settings…'), () => ctx.openRoute ? ctx.openRoute(account.route) : ctx.toast(l10n('workbench.ui.account-settings-need-the-local-host', 'Account settings need the local host'), true), { disabled: !ctx.openRoute })) : null;
            const controls = [...keys.map(key => appSetting(key, redraw)), ...actions, accountRowEl].filter(Boolean);
            const appTip = [a.kind ? kinds[a.kind] : l10n('workbench.ui.settings-of-an-app-not-bundled', 'Settings of an app not bundled here'), a.opens?.length ? `opens ${a.opens.join(' ')}` : null, a.untitled ? l10n('workbench.ui.new-documents-are-untitled-workbench-newtab', 'New documents are {untitled}; workbench.newTab "editor:{id}" opens one', { untitled: [a.untitled].flat().join(' '), id: a.id }) : a.kind && a.kind !== 'editor' ? l10n('workbench.ui.workbench-newtab-id-opens-it', 'workbench.newTab "{id}" opens it', { id: a.id }) : null].filter(Boolean).join(' · ');
            if (controls.length)
                configurable.push(tier(`app-list-${a.id}`, a.name, String(controls.length), controls, { open: false, hint: appTip }));
            else
                passive.push(row(a.name, appTip, mono(a.id)));
        }
        const levels = writableLevels(), keep = level();
        return section(l10n('workbench.ui.apps', 'Apps'),
            levels.length > 1 ? row(l10n('workbench.ui.save-to', 'Save to'), l10n('workbench.ui.a-pane-shows-an-app-or', 'A pane shows an app or a file. CommandAGI\'s editors and apps are bundled from its packages (pnpm workbench:bundle); without a bundle only the shell\'s views are here. App settings are written to: {value}.', { value: settingsFileOf(keep) ?? 'this browser' }), choice(l10n('workbench.ui.save-to', 'Save to'), levels.map(r => [r, levelLabel(r)]), keep, r => { saveTo = r; redraw(); })) : null,
            ...configurable,
            tier('apps-other', l10n('workbench.ui.other-apps', 'Other apps'), String(passive.length), passive, { level: 3 }));
    },
    files() {
        // Each level's settings.json as on disk, broad → specific, and what was skipped.
        const problems = settingProblems();
        const layers = settingsOrder().map(r => {
            const file = settingsLayer(r), mine = problems.filter(p => p.realization === r), writable = writableLevels().includes(r);
            const hasKeys = Object.keys(file).length > 0;
            const meta = [writable ? l10n('workbench.ui.writable', 'Writable') : l10n('workbench.ui.settings-read-only', 'Read-only'), hasKeys ? null : l10n('workbench.ui.settings-empty', 'Empty')].filter(Boolean).join(' · ');
            return tier(`files-${r}`, levelLabel(r), meta, [
                row(l10n('workbench.ui.file', 'File'), r, mono(settingsFileOf(r) ?? l10n('workbench.ui.not-available-here', 'Not available here'))),
                hasKeys ? h('div', { class: 'st-stack' }, h('pre', { class: 'st-mono selectable' }, JSON.stringify(file, null, 2)), ...mine.map(p => h('p', { class: 'st-hint st-bad' }, l10n('workbench.ui.skipped-key-message', 'Skipped {key}: {message}', { key: p.key, message: p.message })))) : null,
            ], { open: hasKeys || mine.length > 0, hint: l10n('workbench.ui.value-value2', '{value}{value2}', { value: settingsFileOf(r) ?? 'not available here', value2: writable ? l10n('workbench.ui.written-by-this-window', ' · written by this window') : l10n('workbench.ui.read-only-here', ' · read-only here') }) });
        });
        return section(l10n('workbench.ui.settings-files', 'Settings files'), ...layers);
    },
    folder(redraw) {
        const f = ctx.folder(), working = accountRow(redraw), folders = ctx.realizations().filter(r => r.startsWith('folder:'));
        return section(l10n('workbench.ui.folder', 'Folder'),
            ...(working ? [working] : []),
            row(l10n('workbench.ui.focused-folder', 'Focused folder'), l10n('workbench.ui.the-folder-of-the-focused-pane', 'The folder of the focused pane. Its worlds, device definitions and dashboards are the files in it and in the folders above it, then yours, then what ships; its settings are the .commandagi/settings.json of each folder from its drive\'s root down to it, the nearest winning.'), f ? h('span', { class: 'st-status-pair' }, h('span', { class: 'st-status-text' }, f.name), mono(f.address)) : h('span', { class: 'st-status-text' }, l10n('workbench.ui.none', 'None'))),
            tier('folder-levels', l10n('workbench.ui.settings-levels', 'Settings levels'), String(ctx.realizations().length), [
                h('table', { class: 'st-table selectable' }, h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.level', 'Level')), h('th', {}, l10n('workbench.ui.is', 'Is')), h('th', {}, l10n('workbench.ui.file', 'File')))), h('tbody', {}, ctx.realizations().map(r => h('tr', {}, h('td', {}, mono(r.startsWith('folder:') ? r.slice(7) : r)), h('td', {}, levelLabel(r)), h('td', {}, mono(settingsFileOf(r) ?? ctx.levelWhere?.(r) ?? '—')))))),
                folders.length ? null : row(l10n('workbench.ui.no-folder-levels', 'No folder levels'), l10n('workbench.ui.a-folder-joins-the-settings', 'A folder joins the settings when it holds .commandagi/settings.json.'), null),
            ], { open: folders.length > 0, hint: l10n('workbench.ui.broad-to-specific-the-most-specific-wins', 'Broad → specific; the most specific wins, key by key.') }));
    },
    grants(redraw) {
        return grantsView(ctx, redraw, { section, row, tier });
    },
    'secret-reads'() {
        return secretReadsView(ctx, { section, row, tier });
    },
    blocked(redraw) {
        return blockedView(redraw, { section, row, toast: ctx.toast });
    },
    invitations(redraw) {
        return invitationsView(redraw, { section, row, toast: ctx.toast });
    },
    network(redraw) {
        return vpnView(ctx, redraw, { section, row, tier, segmented, mono });
    },
    agent(redraw) {
        if (!ctx.host)
            return section(l10n('workbench.ui.agent-mcp', 'Agent / mcp'), row(l10n('workbench.ui.not-on-this-host', 'Not on this host'), l10n('workbench.ui.the-mcp-endpoint-for-your-cli', 'The MCP endpoint for your CLI agent runs only where commandagi runs locally: npm run dev from a checkout, or the desktop app.'), h('span', { class: 'st-status-text' }, l10n('workbench.ui.hosted-only', 'Hosted only'))));
        // Essentials at top: active agent CLIs, deduplicated sign-in plans, and routed API budgets.
        // Inactive CLIs collapse into Tier 2; confinement, routing and MCP setup snippets collapse into Tier 3.
        const host = h('div', { class: 'st-rows' }, h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-the-host', 'Asking the host…')));
        const mcpRows = h('div', { class: 'st-rows' }, h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-the-host', 'Asking the host…')));
        const mcpHint = l10n('workbench.ui.read-worlds-devices-and-projects-save', 'Read worlds, devices and projects, save a world to your user folder, open files and show worlds on screen; open, arm, run, send and stop device channels only where you gave the agent a standing grant (commandagi grant add --principal agent:claude --world <world>), each action recorded with the agent\'s name before it is sent.');
        const mcpPromise = fetch('/host.json', { cache: 'no-store' }).then(r => r.json()).then(info => {
            const m = info.mcp;
            if (!m)
                return void mcpRows.replaceChildren(row(l10n('workbench.ui.unavailable', 'Unavailable'), l10n('workbench.ui.this-host-does-not-report-an', 'This host does not report an MCP endpoint.'), null));
            const quote = p => /[\s"'$`\\]/.test(p) ? JSON.stringify(p) : p;
            const cmd = `claude mcp add commandagi -e COMMANDAGI_CREDENTIAL=<credential> -- node ${quote(m.relay ?? '<commandagi>/packages/runtime/local-host/mcp-relay.mjs')}`, codex = `mcp_servers.commandagi = { command = "node", args = [${JSON.stringify(m.relay ?? '')}], env = { COMMANDAGI_CREDENTIAL = "<credential>" } }`;
            const status = { 'this launch': l10n('workbench.ui.listening-agents-connect-through-the-relay', 'Listening; agents connect through the relay'), 'another launch': l10n('workbench.ui.listening-but-the-connection-file-points', 'Listening, but the connection file points at another commandagi that started later — agents reach that one'), missing: l10n('workbench.ui.listening-but-the-connection-file-is', 'Listening, but the connection file is missing — restart commandagi') }[m.connection] ?? m.connection;
            mcpRows.replaceChildren(
                row(l10n('workbench.ui.endpoint', 'Endpoint'), `${status} · ${mcpHint}`, mono(m.endpoint)),
                row(l10n('workbench.ui.connection-file', 'Connection file'), l10n('workbench.ui.address-and-a-per-launch-token', 'Address and a per-launch token, readable by you only; read by the relay, never served to pages. The token is not shown here.'), mono(m.connectionFile), { stacked: true }),
                row(l10n('workbench.ui.add-to-claude-code', 'Add to Claude Code'), l10n('workbench.ui.run-once-in-a-terminal-the', 'Run once in a terminal; the relay finds this launch through the connection file.'), h('div', { class: 'st-inline' }, mono(cmd), button(l10n('workbench.ui.copy', 'Copy'), () => copy(cmd))), { stacked: true }),
                row('Codex', '~/.codex/config.toml', h('div', { class: 'st-inline' }, mono(codex), button(l10n('workbench.ui.copy', 'Copy'), () => copy(codex))), { stacked: true }));
        }).catch(e => mcpRows.replaceChildren(row(l10n('workbench.ui.unavailable', 'Unavailable'), e.message, null)));
        void mcpPromise;
        const cliRow = c => {
            const tip = !c.installed ? l10n('workbench.ui.not-installed-on-this-computer-plans', 'Not installed on this computer ({plans})', { plans: c.plans })
                : c.signedIn === false ? l10n('workbench.ui.installed-not-signed-in-run-login', 'Installed, not signed in: run `{login}` in a terminal', { login: c.login })
                    : l10n('workbench.ui.signed-in-as-you-method-plan', 'Signed in as you ({method}{plan}); acts as {principal}, its own tools: {mode}{limits}', { method: c.method ?? '?', plan: c.plan ? ` · ${c.plan}` : '', principal: c.principal, mode: c.mode, limits: limitWords(c.limit) ? ` · ${limitWords(c.limit)}` : '' });
            const status = !c.installed ? l10n('workbench.ui.settings-cli-not-installed', 'Not installed') : c.signedIn === false ? l10n('workbench.ui.not-signed-in', 'Not signed in') : l10n('workbench.ui.signed-in', 'Signed in');
            return row(c.label, tip, h('span', { class: 'st-status-pair' }, h('span', { class: 'st-status-text' }, status), c.version ? h('span', { class: 'st-status-sep', 'aria-hidden': 'true' }, '·') : null, c.version ? mono(c.version) : null));
        };
        agentsClient().list({ fresh: true }).then(v => {
            const activeClis = v.clis.filter(c => c.installed && c.signedIn !== false);
            const primaryClis = activeClis.length ? activeClis : v.clis.filter(c => c.installed);
            const otherClis = v.clis.filter(c => !primaryClis.includes(c));
            // Deduplicate sign-in plans: a base policy name (`claude-default`) matches the named sign-in when present.
            const planMap = new Map();
            for (const si of v.signIns ?? [])
                planMap.set(si.name, { cli: si.cli, name: si.name, primary: true });
            for (const c of v.clis)
                if (c.installed && !planMap.has(policyName(c.id)))
                    planMap.set(policyName(c.id), { cli: c.id, name: policyName(c.id), primary: primaryClis.includes(c) });
            const allPlans = [...planMap.values()];
            const primaryPlans = allPlans.filter(p => p.primary);
            const secondaryPlans = allPlans.filter(p => !p.primary);
            const routed = (v.instances ?? []).filter(i => i.via);
            const signInInfoRows = (v.signIns ?? []).map(si => row(l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: si.name }), l10n('workbench.ui.a-sign-in-of-cli-on-this-computer', 'A sign-in of {cli} on this computer; an agent instance runs on it where agents.signIns names it', { cli: si.harness }), h('span', { class: 'st-status-text' }, si.harness)));
            const otherItems = [...otherClis.map(cliRow), ...secondaryPlans.map(p => planRow(p.cli, p.name, redraw)), ...signInInfoRows];
            const routingRow = row(l10n('workbench.ui.routing', 'Routing'), l10n('workbench.ui.a-thread-with-an-automatic-agent-instances', 'A thread with an automatic agent uses {route} ({strategy}), each CLI\'s instances on their own sign-ins; settings agents.route, agents.routing, agents.signIns, agents.sandbox (now {sandbox}). An instance\'s model is its agent.tsx\'s. A CLI edits the project only where a files grant names its principal.', { route: v.route.join(' → '), strategy: v.strategy, sandbox: v.sandbox }), h('span', { class: 'st-status-text' }, `${v.route.join(' → ')} · ${v.strategy}`));
            const protocolItems = [
                v.confinement ? row(l10n('workbench.ui.confinement', 'Confinement'), null, confinementLine(v.confinement)) : null,
                routingRow,
                mcpRows,
            ].filter(Boolean);
            host.replaceChildren(...[
                ...primaryClis.map(cliRow),
                ...primaryPlans.map(p => planRow(p.cli, p.name, redraw)),
                routed.length ? tier('agent-routes', l10n('workbench.ui.api-routes-and-budgets', 'API routes and budgets'), String(routed.length), routed.flatMap(i => [routeAccountRow(i, redraw), routeBudgetRow(i, redraw)]), { open: true }) : null,
                otherItems.length ? tier('agent-other-clis', l10n('workbench.ui.other-clis-and-sign-ins', 'Other CLIs and sign-ins'), String(otherItems.length), otherItems, { open: primaryClis.length === 0 && primaryPlans.length === 0 }) : null,
                tier('agent-protocol', l10n('workbench.ui.confinement-routing-and-mcp', 'Confinement, routing and MCP'), v.confinement?.kind ?? 'MCP', protocolItems, { open: false, level: 3 }),
            ].filter(Boolean));
        }, e => host.replaceChildren(row(l10n('workbench.ui.unavailable', 'Unavailable'), e.message, null)));
        return section(l10n('workbench.ui.agent-mcp', 'Agent / mcp'), host);
    },
    updates(redraw) {
        const s = updateState(), o = currentOffer();
        const hostText = { hosted: l10n('workbench.ui.hosted-the-site-serves-new-versions', 'Hosted: the site serves new versions; reload to use one'), checkout: l10n('workbench.ui.a-git-checkout-npm-run-dev', 'A git checkout (npm run dev)'), local: l10n('workbench.ui.a-local-host', 'A local host'), desktop: l10n('workbench.ui.the-desktop-app', 'The desktop app') }[s.host] ?? 'unknown';
        const status = updateStatus(s);
        const act = o ? button(o.label, async () => { try {
            if (await applyUpdate() === 'instructions')
                redraw();
        }
        catch (e) {
            ctx.toast(e, true);
        } }, { class: 'primary', disabled: o.action === 'progress', title: o.title }) : null;
        const how = o?.action === 'instructions' ? row(l10n('workbench.ui.how-to-update', 'How to update'), s.host === 'checkout' ? l10n('workbench.ui.commandagi-never-runs-git-for-you', 'CommandAGI never runs git for you. In the checkout:') : l10n('workbench.ui.install-the-new-version-from-the', 'Install the new version from the downloads, then restart.'), s.host === 'checkout' ? h('div', { class: 'st-inline' }, mono(l10n('workbench.ui.git-pull', 'git pull')), button(l10n('workbench.ui.copy', 'Copy'), () => copy(l10n('workbench.ui.git-pull', 'git pull')))) : ctx.showDownloads ? button(l10n('workbench.ui.downloads', 'Downloads…'), () => ctx.showDownloads()) : null) : null;
        const latest = s.available ?? s.latest;
        const behaviorHint = s.host === 'desktop' ? l10n('workbench.ui.nothing-downloads-installs-or-restarts-until', 'Nothing downloads, installs or restarts until you click. An AppImage or Windows installer copy downloads the update and waits for "restart to update"; a .deb, zip or macOS copy links to the new download.') : s.host === 'hosted' ? l10n('workbench.ui.a-newer-site-version-shows-as', 'A newer site version shows as "update to x" beside settings; it reloads the page, after asking if an editor has unsaved edits.') : l10n('workbench.ui.commandagi-compares-with-the-deployed-site', 'CommandAGI compares with the deployed site and tells you; it never pulls or restarts on its own.');
        return section(l10n('workbench.ui.updates', 'Updates'),
            row(l10n('workbench.ui.commandagi-value', 'CommandAGI {value}', { value: s.current ?? '…' }), [`channel ${s.channel ?? '—'}`, s.commit ? `commit ${s.commit}` : null, s.built ? `built ${when(s.built)}` : null, hostText].filter(Boolean).join(' · '), button(s.checking ? l10n('workbench.ui.checking', 'Checking…') : l10n('workbench.ui.check-now', 'Check now'), async () => { await checkNow(); redraw(); }, { disabled: s.checking || s.install === 'none' })),
            row(l10n('workbench.ui.status', 'Status'), `${l10n('workbench.ui.status-last-check-when', '{status} · last check {when}', { status, when: when(s.lastCheck) })} · ${behaviorHint}`, h('div', { class: 'st-inline' }, h('span', { class: 'st-status-text' }, status), act)),
            s.reason ? row(l10n('workbench.ui.this-copy', 'This copy'), s.reason, null) : null,
            how,
            o?.action === 'instructions' && s.host === 'checkout' ? row(l10n('workbench.ui.then', 'Then'), l10n('workbench.ui.stop-npm-run-dev-ctrl-c', 'Stop npm run dev (Ctrl+C) and start it again; reload this page.'), null) : null,
            latest?.notes ? tier('updates-notes', l10n('workbench.ui.release-notes-version', 'Release notes · {version}', { version: latest.version }), null, h('div', { class: 'st-notes selectable' }, markdownText(latest.notes)), { open: !!o }) : null);
    },
    keyboard() {
        const k = s => s.replace(/Mod\+/g, mac ? '⌘' : 'Ctrl+').replace(/Alt\+/g, mac ? '⌥' : 'Alt+').replace(/Shift\+/g, mac ? '⇧' : 'Shift+');
        const keys = [[l10n('workbench.ui.new-tab', 'New tab'), 'Mod+T'], [l10n('workbench.ui.close-tab', 'Close tab'), 'Mod+W'], [l10n('workbench.ui.close-pane', 'Close pane'), 'Mod+Shift+W'], [l10n('workbench.ui.split-right', 'Split right'), 'Mod+D'], [l10n('workbench.ui.split-down', 'Split down'), 'Mod+Shift+D'], [l10n('workbench.ui.maximize-restore-pane', 'Maximize / restore pane'), 'Mod+Enter'], [l10n('workbench.ui.go-to-tab-1-8', 'Go to tab 1–8'), 'Mod+1 … Mod+8'], [l10n('workbench.ui.go-to-last-tab', 'Go to last tab'), 'Mod+9'], [l10n('workbench.ui.next-previous-tab', 'Next / previous tab'), 'Ctrl+Tab / Ctrl+Shift+Tab'], [l10n('workbench.ui.focus-pane-left-right-up-down', 'Focus pane left / right / up / down'), 'Mod+Alt+Arrow'], [l10n('workbench.ui.save-file-editors', 'Save file (editors)'), 'Mod+S'], [l10n('workbench.ui.find-text-editor', 'Find (text editor)'), 'Mod+F'], [l10n('workbench.ui.close-menu-dialog-or-drawer', 'Close menu, dialog or drawer'), 'Esc']];
        return section(l10n('workbench.ui.keyboard', 'Keyboard'), row(l10n('workbench.ui.shortcuts', 'Shortcuts'), l10n('workbench.ui.read-only-a-browser-keeps-ctrl', 'Read-only. A browser keeps Ctrl+T, Ctrl+W and Ctrl+Tab for itself; the desktop app receives them.'), h('span', { class: 'st-status-text' }, l10n('workbench.ui.settings-read-only', 'Read-only'))), h('table', { class: 'st-table' }, h('tbody', {}, keys.map(([what, key]) => h('tr', {}, h('td', {}, what), h('td', {}, h('kbd', {}, k(key))))))));
    },
    about() {
        const s = updateState();
        return section(l10n('workbench.ui.about', 'About'),
            row(l10n('workbench.ui.commandagi', 'CommandAGI'), l10n('workbench.ui.an-engineering-workbench-labs-devices-projects', 'An engineering workbench: labs, devices, projects and their evidence, in files you own. Unsigned builds.'), mono(`${s.current ?? '…'}${s.commit ? ' · ' + s.commit : ''}`)),
            row(l10n('workbench.ui.running-on', 'Running on'), ctx.host ? l10n('workbench.ui.a-local-host-on-this-computer', 'A local host on this computer (loopback only)') : l10n('workbench.ui.the-hosted-site-files-stay-in', 'The hosted site; files stay in this browser or a folder you open'), h('span', { class: 'st-status-text' }, ctx.host ? l10n('workbench.ui.local-host', 'Local host') : l10n('workbench.ui.hosted', 'Hosted'))),
            row(l10n('workbench.ui.source', 'Source'), l10n('workbench.ui.settings-never-grant-file-camera-serial', 'Settings never grant file, camera, serial, order or physical-execution authority; those take an explicit action where they are used.'), h('a', { href: 'https://github.com/CommandAGI/commandagi-core-public', target: '_blank', rel: 'noopener' }, 'github.com/CommandAGI/commandagi-core-public')),
            ctx.showDownloads ? row(l10n('workbench.ui.desktop-app', 'Desktop app'), l10n('workbench.ui.linux-windows-macos-once-signed-builds', 'Linux, windows; macOS once signed builds exist.'), button(l10n('workbench.ui.downloads', 'Downloads…'), () => ctx.showDownloads())) : null,
            tier('about-runtime', l10n('workbench.ui.runtime-details', 'Runtime details'), null, row(l10n('workbench.ui.user-agent', 'User agent'), null, mono(navigator.userAgent.replace(/\s+/g, ' ').slice(0, 120)), { stacked: true }), { level: 3 }));
    }
};
/**
 * Old commandagi's settings tab for the signed-in account, mounted in place (ctx.mountAccount, the bundled `account`
 * part). Says so when nothing can mount it. The part's left-dock panel (its rail: scope list and search) is handed to
 * `onPanels(elements)`: the page draws it in its own Settings tab, not in the content.
 */
function accountView(id, onPanels) {
    const route = accountRoute(id), el = h('div', { class: 'st-account' });
    if (!ctx.mountAccount) {
        el.append(section(l10n('workbench.ui.settings-group-account', 'Account'), row(l10n('workbench.ui.not-here', 'Not here'), l10n('workbench.ui.account-settings-come-with-the-app-bundle', 'Your account\'s settings are old commandagi\'s pages, which come with the app bundle (pnpm workbench:bundle).'), null)));
        return el;
    }
    let dispose = null, gone = false;
    const surface = { header: null, setPanels: list => { if (!gone)
            onPanels(list.filter(p => p.region === 'left').map(p => p.element)); } };
    Promise.resolve(ctx.mountAccount(el, route, surface)).then(d => { if (gone)
        d?.(); else
        dispose = d; }, e => el.replaceChildren(section(l10n('workbench.ui.settings-group-account', 'Account'), row(l10n('workbench.ui.could-not-open', 'Could not open'), e.message, null))));
    el.dispose = () => { gone = true; dispose?.(); };
    return el;
}
/**
 * The page's sections, drawn into the settings pane's own left-dock tab (app.js renderSettingsPage, docs/regions.md §
 * settings): one list, grouped by where what a section changes lives. `active` is marked; `pick(id)` shows a section.
 * `rail` is the account part's own rail (its scope list and search; settings.css hides its categories, which are these
 * sections), drawn above them while an account section is shown.
 */
export function renderSettingsSections(el, active, pick, rail = []) {
    void ensureStyles();
    const group = String(active).split('/')[0];
    const results = h('div', { class: 'st-find-results', role: 'listbox', hidden: true });
    const label = l10n('workbench.ui.search-settings', 'Search settings…');
    const input = h('input', { class: 'search', type: 'search', placeholder: label, 'aria-label': label, 'data-workbench-settings-search': '' });
    input.addEventListener('input', () => {
        const found = [...searchSettings(input.value), ...searchSettings(input.value, settingsKeyIndex(l10n('workbench.ui.settings-keys-group', 'Settings keys'))).slice(0, 12)];
        results.hidden = !input.value.trim();
        results.replaceChildren(...(found.length ? found.map(e => button(`${e.label} · ${e.group}`, () => pick(e.id), { role: 'option', 'data-workbench-result': e.id })) : [h('div', { class: 'st-find-none' }, l10n('workbench.ui.no-matching-settings', 'No matching settings'))]));
    });
    el.replaceChildren(...(rail.length ? [h('div', { class: 'st-account-rail' }, ...rail)] : []), h('div', { class: 'st-find' }, input, results), h('nav', { class: 'st-sections', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': l10n('workbench.ui.settings', 'Settings') }, ...GROUPS().flatMap(([name, list]) => [h('span', { class: 'st-group' }, name), ...list.map(([id, label]) => button(label, () => pick(id), { role: 'tab', 'aria-selected': String(id === group), class: id === group ? 'on' : '', 'data-section': id }))])));
}
/**
 * Returns dispose. `onSection(id)` hears the section shown; the root's `show(id)` shows one. `onRail()` hears that the
 * account part's rail (the root's `rail`, for renderSettingsSections) changed.
 */
export function renderSettings(container, section = 'appearance', onSection = () => { }, onRail = () => { }) {
    void ensureStyles();
    let active = sectionKnown(section) ? section : 'appearance';
    // The sections are not drawn here: they are the pane's left-dock tab (renderSettingsSections), so the page's
    // content has the whole pane. The account pages' own rail goes into that tab too, without its categories
    // (settings.css `.st-account-rail`), so a person never has two navigations for one page.
    const body = h('div', { class: 'st-body' });
    const root = h('div', { class: 'st' }, body);
    root.rail = [];
    const railOf = list => { if (list.length || root.rail.length) {
        root.rail = list;
        onRail();
    } };
    const release = () => { for (const el of body.children)
        el.dispose?.(); };
    const draw = () => {
        const top = body.scrollTop;
        release();
        // One account category to another keeps the rail until the next part hands its own.
        if (!accountRoute(active))
            railOf([]);
        body.replaceChildren(accountRoute(active) ? accountView(active, railOf) : mailOfSection(active) ? mailDomainsView(ctx, draw, { section: sectionBox, row, account: mailOfSection(active).account, pick: id => root.show(id) }) : appOfSection(active) ? appView(appOfSection(active), draw) : keysFilterOf(active) !== null ? keysView(keysFilterOf(active), draw) : views[active](draw));
        body.scrollTop = top;
        root.dataset.section = active;
        onSection(active);
    };
    draw();
    const off = onUpdates(() => { if (active === 'updates' || active === 'about')
        draw(); });
    container.replaceChildren(root);
    root.show = id => { if (sectionKnown(id) && id !== active) {
        active = id;
        body.scrollTop = 0;
        draw();
    } };
    return () => { off(); release(); root.remove(); };
}
/**
 * Show the settings page at `section`: this computer's 'appearance' | 'editors' | 'apps' | 'apps/<app id>' (one app's
 * settings) | 'keyboard' | 'agent' | 'network' |
 * 'updates' | 'about', the workspace's 'folder' | 'grants' | 'files', or the account's 'account' |
 * 'account-notifications' | 'account-billing' | 'account-agents' | 'account-devices' | 'account-advanced' | 'blocked' | 'invitations' | 'account-apps/<app>'.
 */
export function openSettings(section = 'appearance') {
    if (!ctx.openPage)
        // i18n-ignore: a wiring fault of the shell, not a message to a person
        throw Error('settings: the shell has not configured the settings page');
    ctx.openPage(section);
}
