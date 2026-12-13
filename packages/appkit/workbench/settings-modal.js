/**
 * ComputaCo-style floating Settings & Connections modal:
 *   - Desktop (> 760 px): floating centered dialog over the user's current workspace — soft left
 *     section rail + crisp right sheet with a 56 px title bar and naked × close button. Zero
 *     outer workbench sidebar or main pane replacement.
 *   - Mobile (<= 760 px): fullscreen popup switching between the section list (`.setm.nav`) and
 *     the selected section page (with `<` back and `×` close).
 *
 * Renders both Settings (via `renderSettings` from settings.js) and Connections (mounted live via
 * `ctx.mountConnections`, or `ctx.renderConnectionsFallback` when unbundled).
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { renderSettings, searchSettings, settingsGroups, settingsSectionLabel } from './settings.js';
import { settingsKeyIndex } from './settings-keys.js';

const PHONE_MQ = '(max-width: 760px)';
const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

const SECTION_ICONS = {
    connections: 'link',
    account: 'user',
    'account-security': 'shield',
    'account-notifications': 'bell',
    'account-billing': 'wallet',
    'account-agents': 'bot',
    'account-devices': 'laptop',
    mail: 'mail',
    'account-advanced': 'sliders',
    'secret-reads': 'eye',
    blocked: 'shield',
    invitations: 'user-plus',
    folder: 'folder',
    grants: 'key',
    files: 'file',
    appearance: 'palette',
    sidebar: 'sidebar',
    editors: 'code',
    apps: 'apps',
    keys: 'list',
    keyboard: 'keyboard',
    agent: 'bot',
    network: 'globe',
    updates: 'download',
    about: 'info',
    flags: 'flag',
};

const iconForSection = id => SECTION_ICONS[String(id ?? '').split('/')[0]] ?? 'gear';
const isPhoneViewport = () => !!globalThis.matchMedia?.(PHONE_MQ)?.matches;

const ctx = {
    mountConnections: null,
    renderConnectionsFallback: null,
    onOpen: null,
    onClose: null,
    onSectionChange: null,
};

let stylesReady = null;
function ensureModalStyles() {
    if (!globalThis.document?.head)
        return Promise.resolve();
    const href = new URL('./settings-modal.css', import.meta.url).href;
    if (!stylesReady && ![...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href || l.getAttribute('href')?.endsWith('/settings-modal.css'))) {
        const link = h('link', { rel: 'stylesheet', href });
        stylesReady = new Promise(res => { link.onload = res; link.onerror = res; });
        document.head.append(link);
    }
    return stylesReady ?? Promise.resolve();
}

let activeModal = null;
let fromMenu = false;

/** Configure shell hooks for Connections mounting and URL/lifecycle synchronization. */
export function configureSettingsModal(context) {
    Object.assign(ctx, context);
}

/** Mark the next modal open as coming from a menu (on mobile, opens on the section list). */
export function settingsFromMenu() {
    fromMenu = true;
}

/** True while the floating Settings & Connections modal is open. */
export const settingsModalOpen = () => !!activeModal;
export const settingsOpen = settingsModalOpen;

/** Currently shown section id (`'appearance'`, `'connections'`, `'agent'`, …), or null when closed. */
export const settingsModalSection = () => activeModal?.section() ?? null;

/** Close the modal if open. */
export function hideSettingsModal() {
    activeModal?.close();
}
export const hideSettings = hideSettingsModal;

/**
 * Open the floating Settings & Connections modal at `section` (`'appearance'`, `'connections'`,
 * `'agent'`, `'account'`, `'apps/<id>'`, `'keys/<key>'`, …). If already open, switches in place.
 */
export function showSettingsModal(section = 'appearance', options = {}) {
    void ensureModalStyles();
    const target = section || 'appearance';
    if (!activeModal)
        activeModal = createModal();
    activeModal.show(target, options);
    return activeModal;
}
export const showSettings = showSettingsModal;

function hasHigherOverlay(box) {
    if (document.querySelector('.menu, .palette-scrim, .cagi-signin'))
        return true;
    return [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open]')].some(d => d !== box && !box.contains(d));
}

function createModal() {
    const prev = document.activeElement;
    let currentSection = null;
    let currentConnRoute = null;
    let settingsRoot = null;
    let disposeContent = null;
    let mode = null; // 'settings' | 'connections'
    let closed = false;

    const closeLabel = l10n('workbench.ui.close', 'Close');
    const backLabel = l10n('workbench.ui.back', 'Back');
    const settingsTitle = l10n('workbench.ui.settings-tab', 'Settings');
    const sectionsLabel = l10n('workbench.ui.the-settings-page-s-sections', 'The settings page\'s sections');
    const connectionsLabel = l10n('workbench.ui.connections', 'Connections');
    const searchPlaceholder = l10n('workbench.ui.search-settings', 'Search settings…');

    const titleEl = h('h2', { id: 'setm-title', class: 'setm__title-h', tabindex: '-1' }, settingsTitle);
    const bodyEl = h('div', { class: 'setm__body', 'data-testid': 'settings-page' });
    const accountRailEl = h('div', { class: 'setm__account-rail', hidden: true });
    const navListEl = h('div', { class: 'setm__navlist st-sections', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': sectionsLabel });

    const resultsEl = h('div', { class: 'setm__results', role: 'listbox', hidden: true });
    const clearBtn = button(icon('x', 13), () => { searchInput.value = ''; updateSearch(); searchInput.focus(); }, { class: 'setm__search-clear', title: closeLabel, 'aria-label': closeLabel, hidden: true });
    const searchInput = h('input', {
        class: 'setm__search-input',
        type: 'search',
        placeholder: searchPlaceholder,
        'aria-label': searchPlaceholder,
        'data-workbench-settings-search': '',
    });
    const searchBox = h('div', { class: 'setm__search' }, icon('search', 14), searchInput, clearBtn);

    const backBtn = button(icon('arrow-left', 16), () => {
        box.classList.add('nav');
        const activeBtn = navListEl.querySelector('.setm__item[aria-current="page"]');
        activeBtn?.focus?.({ preventScroll: true });
    }, { class: 'setm__iconbtn setm__back', title: backLabel, 'aria-label': backLabel, 'data-testid': 'settings-back' });

    const closeBtn = button(icon('x', 16), () => close(), {
        class: 'setm__iconbtn setm__x',
        title: closeLabel,
        'aria-label': closeLabel,
        'data-testid': 'settings-close',
    });

    const navCloseBtn = button(icon('x', 16), () => close(), {
        class: 'setm__iconbtn setm__navx',
        title: closeLabel,
        'aria-label': closeLabel,
    });

    const navEl = h('nav', { class: 'setm__nav', 'aria-label': settingsTitle },
        h('div', { class: 'setm__head' }, h('span', { class: 'setm__title' }, settingsTitle), navCloseBtn),
        accountRailEl,
        h('div', { class: 'setm__search-wrap' }, searchBox, resultsEl),
        navListEl);

    const barEl = h('div', { class: 'setm__bar' }, backBtn, titleEl, closeBtn);
    const pageEl = h('section', { class: 'setm__page' }, barEl, bodyEl);

    const box = h('div', {
        class: 'setm',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'setm-title',
        'data-testid': 'settings-modal',
    }, navEl, pageEl);

    const bg = h('div', { class: 'setm-bg' }, box);
    bg.addEventListener('pointerdown', e => {
        if (e.target === bg)
            close();
    });

    const navItems = new Map();

    function makeNavItem(id, label) {
        const b = button([icon(iconForSection(id), 15), h('span', { class: 'setm__item-label' }, label)], () => {
            box.classList.remove('nav');
            show(id);
        }, {
            class: 'setm__item',
            role: 'tab',
            'aria-selected': 'false',
            'data-section': id,
            'data-testid': `settings-${id}`,
        });
        navItems.set(id, b);
        return b;
    }

    function buildNav() {
        navItems.clear();
        const connItem = makeNavItem('connections', connectionsLabel);
        const topGroup = h('div', { class: 'setm__top-group' }, connItem);
        const groupNodes = settingsGroups().flatMap(([name, list]) => [
            h('span', { class: 'setm__group st-group' }, name),
            ...list.map(([id, label]) => makeNavItem(id, label)),
        ]);
        navListEl.replaceChildren(topGroup, ...groupNodes);
    }
    buildNav();

    function syncActiveNav(id) {
        const group = String(id ?? 'appearance').split('/')[0];
        for (const [key, b] of navItems) {
            const on = key === group;
            b.classList.toggle('on', on);
            b.setAttribute('aria-selected', String(on));
            if (on)
                b.setAttribute('aria-current', 'page');
            else
                b.removeAttribute('aria-current');
        }
        titleEl.textContent = settingsSectionLabel(id);
        box.dataset.activeSection = String(id ?? 'appearance');
        const activeBtn = navItems.get(group);
        if (activeBtn && typeof activeBtn.scrollIntoView === 'function')
            activeBtn.scrollIntoView({ block: 'nearest' });
    }

    function syncAccountRail(rail) {
        const nodes = Array.isArray(rail) ? rail.filter(Boolean) : [];
        accountRailEl.hidden = !nodes.length;
        accountRailEl.replaceChildren(...nodes);
    }

    function updateSearch() {
        const q = searchInput.value.trim();
        clearBtn.hidden = !q;
        if (!q) {
            resultsEl.hidden = true;
            resultsEl.replaceChildren();
            return;
        }
        // i18n-ignore: search keywords for Connections, not shown to a person
        const connEntry = { id: 'connections', label: connectionsLabel, group: connectionsLabel, words: 'connections integrations oauth accounts keys services' };
        const found = [
            ...searchSettings(q, [connEntry]),
            ...searchSettings(q),
            ...searchSettings(q, settingsKeyIndex(l10n('workbench.ui.settings-keys-group', 'Settings keys'))).slice(0, 12),
        ];
        resultsEl.hidden = false;
        resultsEl.replaceChildren(...(found.length
            ? found.map(e => button([
                h('span', { class: 'setm__result-label' }, e.label),
                h('span', { class: 'setm__result-group' }, e.group),
            ], () => {
                searchInput.value = '';
                updateSearch();
                box.classList.remove('nav');
                show(e.id);
            }, { class: 'setm__result', role: 'option', 'data-workbench-result': e.id }))
            : [h('div', { class: 'setm__none' }, l10n('workbench.ui.no-matching-settings', 'No matching settings'))]));
    }
    searchInput.addEventListener('input', updateSearch);

    function releaseContent() {
        if (typeof disposeContent === 'function') {
            try {
                disposeContent();
            }
            catch (e) {
                console.warn(e);
            }
        }
        disposeContent = null;
        settingsRoot = null;
        mode = null;
        syncAccountRail([]);
    }

    function mountConnectionsView(route) {
        releaseContent();
        mode = 'connections';
        currentSection = 'connections';
        currentConnRoute = route ?? currentConnRoute ?? '/app/connections';
        bodyEl.classList.add('setm__body--flush');
        const host = h('div', { class: 'setm__connections', 'data-modal-view': 'connections' });
        bodyEl.replaceChildren(host);
        if (typeof ctx.mountConnections === 'function') {
            const mounted = ctx.mountConnections(host, {
                route: currentConnRoute,
                onRouteChange: r => { currentConnRoute = r; ctx.onSectionChange?.('connections', { route: r }); },
                onClose: () => close(),
            });
            if (mounted) {
                disposeContent = typeof mounted === 'function' ? mounted : mounted.dispose ?? null;
                return;
            }
        }
        // Fallback when bundled apps are unavailable: render the live Connections list cleanly inside the sheet.
        bodyEl.classList.remove('setm__body--flush');
        const fallback = h('div', { class: 'setm__connections-fallback' });
        bodyEl.replaceChildren(fallback);
        if (typeof ctx.renderConnectionsFallback === 'function')
            disposeContent = ctx.renderConnectionsFallback(fallback, { onClose: () => close() }) ?? null;
    }

    function mountSettingsView(section) {
        if (mode === 'settings' && settingsRoot?.show) {
            currentSection = section;
            bodyEl.scrollTop = 0;
            settingsRoot.show(section);
            syncActiveNav(settingsRoot.dataset.section || section);
            syncAccountRail(settingsRoot.rail);
            return;
        }
        releaseContent();
        mode = 'settings';
        bodyEl.classList.remove('setm__body--flush');
        const host = h('div', { class: 'setm__settings-host' });
        bodyEl.replaceChildren(host);
        disposeContent = renderSettings(host, section, id => {
            currentSection = id;
            syncActiveNav(id);
            syncAccountRail(settingsRoot?.rail);
            ctx.onSectionChange?.(id);
        }, () => {
            syncAccountRail(settingsRoot?.rail);
        });
        settingsRoot = host.querySelector('.st');
        currentSection = settingsRoot?.dataset.section || section;
        syncActiveNav(currentSection);
        syncAccountRail(settingsRoot?.rail);
    }

    function show(section = 'appearance', options = {}) {
        const showNavOnPhone = isPhoneViewport() && (options.showNav ?? fromMenu);
        fromMenu = false;
        box.classList.toggle('nav', showNavOnPhone);

        if (section === 'connections') {
            syncActiveNav('connections');
            mountConnectionsView(options.route ?? null);
            ctx.onSectionChange?.('connections', { route: currentConnRoute });
        }
        else {
            mountSettingsView(section);
        }

        if (!box.contains(document.activeElement)) {
            const focusTarget = box.classList.contains('nav')
                ? navListEl.querySelector('.setm__item[aria-current="page"]') ?? titleEl
                : titleEl;
            focusTarget?.focus?.({ preventScroll: true });
        }
    }

    function onKeyDown(e) {
        if (closed)
            return;
        if (e.key === 'Escape' && !e.defaultPrevented) {
            if (hasHigherOverlay(box))
                return;
            e.preventDefault();
            e.stopPropagation();
            close();
            return;
        }
        if (e.key === 'Tab' && !hasHigherOverlay(box)) {
            const list = [...box.querySelectorAll(FOCUSABLE)].filter(n => n.offsetParent !== null);
            if (!list.length)
                return;
            const first = list[0], last = list.at(-1);
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            }
            else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
    }

    document.addEventListener('keydown', onKeyDown, false);
    document.body.append(bg);
    ctx.onOpen?.();

    function close() {
        if (closed)
            return;
        closed = true;
        if (activeModal === handle)
            activeModal = null;
        document.removeEventListener('keydown', onKeyDown, false);
        releaseContent();
        bg.remove();
        if (prev && prev.isConnected && typeof prev.focus === 'function')
            prev.focus({ preventScroll: true });
        ctx.onClose?.();
    }

    const handle = {
        show,
        close,
        section: () => currentSection,
        element: box,
    };
    return handle;
}
