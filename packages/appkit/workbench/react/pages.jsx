/**
 * Old commandagi's web-app pages as workbench apps. Bundled only. An app entry (react/pages/*.jsx) is a route table
 * over the pages (`deployments/platform/cloudflare/web-app-worker/src/routes/…/page.tsx`, imported as they are).
 * This module mounts the page that the pane's route names:
 *
 *   routing        the pane shows one page by its page path (page-links.js), never the address. `next/navigation`
 *                  reads it (RouteProvider). A link or router.push navigates the pane (the shell opens the app that
 *                  shows the page, apps.json `pages`); back() walks the pane's history.
 *   server pages   a page is a React server component (an async function that awaits the API). It runs in the
 *                  browser: react/server-tree.js resolves each server component before React renders. API calls go
 *                  through this host to its linked platform account (react/platform.js; lib/api in desktop mode).
 *                  `generateMetadata` titles the pane; `redirect`/`notFound` navigate or say so.
 *   providers      what old commandagi's app layout gave each page: next-intl with the bundled catalog, formatting, the account
 *                  (the host's linked account, or none), settings, likes/cart/listings/publish, the app header and
 *                  the panel registry.
 *   the shell      the app header's title, slot and controls go to the pane's header row. Panels a page contributes
 *                  (usePanels, usePanel) become the pane's dock tabs while the pane has focus (regions rule).
 *                  No AppShell, no second header, no sidebar nav.
 *
 * A page that needs a signed-in account on a host with none says so, and how to link one. Nothing pretends.
 */
import { Component as ReactComponent, Fragment, cloneElement, createElement as h, isValidElement, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { ConfirmHost } from '@/components/confirm';
import { RouteProvider } from 'next/navigation';
import { FormattingProvider } from '@/components/FormattingProvider';
import { retryAfter } from '../import-retry.js';
import { AccountProvider } from '@/components/AccountContext';
import { AppHeaderProvider, useAppHeaderState } from '@/components/appHeader';
import { LikesProvider } from '@/components/engagement/LikesContext';
import { CartProvider } from '@/components/commerce/CartContext';
import { ListingsProvider } from '@/components/commerce/ListingsContext';
import { PublishSheetProvider } from '@/components/PublishAction';
import { straysFromOrgHome } from '@/lib/orgDrive';
import { PanelRegistryProvider, PanelScopeProvider, PanelIdentityProvider, isScopeActive, useRegionPanels, useSetActiveCtx, useActiveCtx, useRegionActiveId } from '../../appkit-ui/regions/panels.tsx';
import { useRightDockReveal } from '@/components/regions/rightDockReveal';
import { PanelActionsBar } from '../../appkit-ui/regions/PanelActionsBar.tsx';
import { controlWidth, fitPanelActions } from '../../appkit-ui/regions/panelActions.ts';
import { messages, LOCALE, timeZone, onLocale, ensure, allNamespaces } from '../../../../scripts/workbench/shims/web-messages.js';
import { Bridge } from './host.jsx';
import { loadPlatform, onPlatform, platformNow } from './platform.js';
import { installEdgeFetch } from './cloud.js';
import { splitHref, pickRoute, compileRoute, matchNextRoute } from '../page-links.js';
import { resolveServerTree } from './server-tree.js';
import { l10n } from '../i18n.js';
import { signInDialog } from '../sign-in.js';
import { markLoaderSvg } from '../dom.js';

/**
 * Pages size full-height surfaces to the viewport minus Next's header
 * (`h-[calc(100dvh-var(--cagi-header-h…))]`). In a pane, the pane is the viewport: such a surface fills the page box.
 */
const FIT = `.cagi-page{height:100%;min-height:0;padding-bottom:var(--cagi-composer-h,0px)}
.cagi-page [class*="h-[calc(100dvh"],.cagi-page [class*="h-[100dvh"],.cagi-page [class*="h-screen"]{height:100%!important}
.cagi-page [class*="min-h-[calc(100dvh"],.cagi-page [class*="min-h-screen"],.cagi-page [class*="min-h-[100dvh"]{min-height:100%!important}
.cagi-page [class*="max-h-[calc(100dvh"]{max-height:100%!important}
.cagi-head-title{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:32ch}
.cagi-page-head{display:flex;flex:1 1 0;min-width:0;gap:6px}
.cagi-head-lead{display:flex;align-items:center;gap:6px;min-width:0;max-width:65%;overflow:hidden;flex:0 1 auto}
.cagi-app .cagi-page-head nav button{min-height:0;height:24px;padding-top:2px}
.cagi-app .cagi-page-head nav button[data-copy-path]{width:26px;height:26px;padding:0}
.cagi-app .cagi-page-head [role=toolbar] input{padding-top:2px}
.cagi-app .cagi-page-head [role=toolbar]>button{width:28px;height:28px;padding:0}
.cagi-app .cagi-page-head input,.cagi-app .cagi-page-head [aria-haspopup=listbox]{border-color:transparent;background:transparent;box-shadow:none}
.cagi-app .cagi-page-head input:hover,.cagi-app .cagi-page-head [aria-haspopup=listbox]:hover,.cagi-app .cagi-page-head input:focus{border-color:transparent;background:var(--panel-2)}
.cagi-app .cagi-page-head [aria-pressed=true],.cagi-app .cagi-page-head [aria-checked=true][role=radio]{background:transparent;color:var(--text);border-radius:0;box-shadow:none;font-weight:600;text-decoration:none}
.cagi-app .cagi-page-head [aria-pressed=true] svg,.cagi-app .cagi-page-head [aria-checked=true][role=radio] svg,.cagi-app .cagi-page-head [role=toolbar] button:focus-visible svg{stroke-width:2.5}
.cagi-app .cagi-page-head [role=toolbar] button:focus-visible{color:var(--text);font-weight:600;text-decoration:none;box-shadow:none;outline:none}
.cagi-page-head [role=toolbar]{margin-left:auto}
.cagi-page{position:relative}
.cagi-page-error{display:flex;align-items:center;justify-content:center;min-height:100%;padding:16px;text-align:center;color:var(--text-soft);font-size:14px}
.cagi-page-error button{all:unset;cursor:pointer;color:var(--accent);text-decoration:underline;text-underline-offset:2px}`;
/**
 * The web app's own route handlers (`/api/artifacts/…` for smart folders, `/api/market/:rc` for a resource class's
 * terminal). Next served them; here they run in the page over the same API client. Only these same-origin paths are
 * answered; other fetches go where they went.
 */
const HANDLERS = [
    { pattern: '/api/artifacts/:kind/:id', load: () => import('@/app/api/artifacts/[kind]/[id]/route') },
    { pattern: '/api/artifacts/:kind', load: () => import('@/app/api/artifacts/[kind]/route') },
    { pattern: '/api/market/:rc', load: () => import('@/app/api/market/[rc]/route') }
];
let handling = false;
function installRouteHandlers() {
    if (handling || typeof window === 'undefined')
        return;
    handling = true;
    const upstream = window.fetch.bind(window);
    window.fetch = async (input, init) => {
        const req = typeof Request !== 'undefined' && input instanceof Request ? input : null;
        const url = new URL(req ? req.url : String(input), location.href);
        const hit = url.origin === location.origin && url.pathname.startsWith('/api/') ? pickRoute(HANDLERS, url.pathname) : null;
        const method = String(init?.method ?? req?.method ?? 'GET').toUpperCase();
        // A Drive request that still names an organisation's home (`~org/<org id>/…`) did not go through the Drive's
        // transport, which sends it with that organisation as its owner (web-app-worker lib/orgDrive.ts). The platform
        // would read its path as a path of the person's OWN tree, so it is refused here and never sent.
        if (!hit && url.origin === location.origin && straysFromOrgHome(url.pathname + url.search, method, init?.body))
            return new Response(JSON.stringify({ error: 'org_home_request' }), { status: 400, headers: { 'content-type': 'application/json' } });
        if (!hit)
            return upstream(input, init);
        const mod = await hit.route.load();
        if (typeof mod[method] !== 'function')
            return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { 'content-type': 'application/json' } });
        return mod[method](req ? new Request(req, init) : new Request(url, init), { params: Promise.resolve(hit.params) });
    };
}
let fitted = false;
function fitPages() {
    if (fitted || typeof document === 'undefined')
        return;
    fitted = true;
    const style = document.createElement('style');
    style.dataset.workbenchPages = '';
    style.textContent = FIT;
    document.head.append(style);
}
/** Resolves a page's server half (react/server-tree.js) with this bundle's React. */
const resolveTree = node => resolveServerTree(node, { isValidElement, cloneElement, isClient: t => !!globalThis.__cagiClient?.has(t) });

// ── the shell bridges ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A title that only names the app is not shown (wave J §3, §12). The row names what the PAGE shows — a thread's own
 * name, a folder, a market — never the app, which the App picker, the pane's tab and the window already say. The
 * `· CommandAGI` a page's document title ends in names the product, not the page, so it is not part of the compare.
 */
const repeatsApp = (title, appName) => {
    if (typeof title !== 'string' || !appName)
        return false;
    const bare = s => String(s).split(' · ')[0].trim().toLocaleLowerCase();
    return bare(title) === bare(appName);
};
/**
 * The app header (title, slot, controls) → the pane's header row, said once (wave J §12). A title shows only when it
 * names more than the app (the page's own report or the route's metadata; {@link repeatsApp}) and the slot names no
 * place (a breadcrumb, as in the marketplace and Connections). The tools get the room left after title and slot
 * (measured like a region strip); the ones that do not fit are the page's own menu rows, which lead the pane's ⋯ — the
 * row keeps ONE trigger, the pane's (§12: the marketplace's second ⋯ was this bar's own overflow). Nothing is hidden
 * whole: on a phone the marketplace keeps its search.
 */
function HeaderBridge({ fallbackTitle, appName, hide }) {
    const bridge = useContext(Bridge);
    const { title, slot, actions: all, menu } = useAppHeaderState();
    const menuNow = useRef(menu);
    menuNow.current = menu;
    const actions = hide?.length ? all?.filter(a => !hide.includes(a.id)) : all;
    const row = useRef(null), lead = useRef(null);
    const [available, setAvailable] = useState(Number.POSITIVE_INFINITY);
    useLayoutEffect(() => {
        const a = row.current, b = lead.current;
        if (!a || !b)
            return;
        // The pane head sizes the row (flex), and the lead's own words size the lead (capped). Measurement does not
        // depend on how many tools are inline, so shedding one cannot grow the room back (no loop).
        const measure = () => { const next = Math.max(0, Math.floor(a.clientWidth - b.getBoundingClientRect().width - 8)); setAvailable(p => p === next ? p : next); };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(a);
        ro.observe(b);
        return () => ro.disconnect();
    }, [bridge?.header]);
    // A field is typed into and a slider dragged: neither can live in a menu of words, so both stay in the row and
    // count against its room. Everything else sheds by the same priority a region strip uses.
    const pinned = (actions ?? []).filter(c => c.kind === 'field' || c.kind === 'range');
    const room = Number.isFinite(available) ? Math.max(0, available - pinned.reduce((n, c) => n + controlWidth(c), 0)) : Number.POSITIVE_INFINITY;
    const fitted = fitPanelActions((actions ?? []).filter(c => c.kind !== 'field' && c.kind !== 'range'), room);
    const keep = new Set(fitted.inline), shownActions = (actions ?? []).filter(c => pinned.includes(c) || keep.has(c));
    const shedNow = useRef(fitted.overflow);
    shedNow.current = fitted.overflow;
    if (!bridge?.header)
        return null;
    // The page reported a title, or the route's metadata names it; either way, one that only repeats the app is not drawn.
    const named = title ?? (slot ? null : fallbackTitle) ?? null;
    const shown = repeatsApp(named, appName) ? null : named;
    return createPortal(h('span', { className: 'cagi-head cagi-page-head', ref: row },
        h('span', { className: 'cagi-head-lead', ref: lead },
            shown ? h('span', { className: 'cagi-head-title', title: typeof shown === 'string' ? shown : undefined }, shown) : null,
            slot ?? null),
        // `Infinity`: the shed decision is this bridge's (above), so the bar draws no overflow ⋯ of its own.
        shownActions.length ? h(PanelActionsBar, { actions: shownActions, available: Number.POSITIVE_INFINITY, region: 'header', panelId: 'page', scope: 'app' }) : null,
        // The page's shed tools and its menu rows (useHeaderMenu) lead the pane's ⋯ menu: the shell reads them from this
        // hidden button, as it does an editor's (host.jsx), so a pane never shows two ⋯.
        fitted.overflow.length || menu?.length ? h('button', { type: 'button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1, ref: node => { if (node)
                node.paneMenu = () => [...shedRows(shedNow.current), ...paneMenuRows(menuNow.current)]; } }) : null), bridge.header);
}
/** Header menu descriptors → the shell's menu rows: an action's `pressed` is the row's check. */
function paneMenuRows(controls) {
    return (controls ?? []).filter(c => (c.kind ?? 'action') === 'action' && c.onSelect && !c.disabled).map(c => ({ label: c.label, glyph: '', ...(c.pressed !== undefined ? { current: c.pressed } : {}), run: () => c.onSelect() }));
}
/**
 * A tool that did not fit as a shell menu row. A closed set is a submenu of its options (a checked one is the current
 * one), an action is a row, and a readout is a note — the same three facts the descriptor carries. A field or a
 * range is not one of them (see HeaderBridge), and a disabled control has no row.
 */
function shedRows(controls) {
    return (controls ?? []).map(c => {
        if (c.kind === 'choice')
            return { label: `${c.label}: ${c.options.find(o => o.value === c.value)?.label ?? c.value}`, glyph: '', items: c.options.filter(o => !o.disabled).map(o => ({ label: o.label, glyph: '', ...(o.value === c.value ? { current: true } : {}), run: () => c.onChange(o.value) })) };
        if (c.kind === 'readout')
            return { note: [c.label, c.text].filter(Boolean).join(': ') };
        if (c.kind === 'field' || c.kind === 'range' || c.disabled)
            return null;
        const children = c.menu?.length ? shedRows(c.menu) : [];
        if (!children.length && !c.onSelect)
            return null;
        return { label: c.text != null ? `${c.label} (${c.text})` : c.label, glyph: '', ...(c.pressed !== undefined ? { current: c.pressed } : {}), ...(children.length ? { items: children } : { run: () => c.onSelect() }) };
    }).filter(Boolean);
}
/** A panel's `icon` that is a string names a shell icon (icons.js), as a FocusFrame's does (host.jsx); a node is not one. */
const shellIcon = p => typeof p.icon === 'string' ? p.icon : undefined;
/** Panels the page contributes (usePanels) → dock tabs, rendered here so they keep the page's context. */
function RegionsBridge({ scopeKey, hide }) {
    const bridge = useContext(Bridge), owner = useId();
    const setActive = useSetActiveCtx(), ctx = useActiveCtx();
    useEffect(() => { setActive({ tabId: scopeKey, workspaceKey: scopeKey }); }, [setActive, scopeKey]);
    const left = useRegionPanels('left'), right = useRegionPanels('right');
    const shown = useMemo(() => [...left, ...right].filter(p => isScopeActive(p.scope, ctx) && !hide?.includes(p.id)), [left, right, ctx, hide]);
    const els = useRef(new Map());
    const elFor = (id, scroll) => { let n = els.current.get(id); if (!n)
        els.current.set(id, n = Object.assign(document.createElement('div'), { className: 'cagi-app cagi-panel' })); n.classList.toggle('cagi-scroll', !!scroll); return n; };
    const shape = shown.map(p => `${p.id}|${p.region}|${p.label}|${p.order ?? 0}|${shellIcon(p)}|${p.dot ? 1 : 0}`).join('\n');
    const latest = useRef(shown);
    latest.current = shown;
    useEffect(() => {
        if (!bridge)
            return;
        bridge.setPanels(latest.current.map((p, i) => ({ id: `page:${p.id}`, region: p.region, label: p.label, icon: shellIcon(p), dot: !!p.dot, order: 300 + (p.order ?? i), element: elFor(p.id, p.scroll), onShow: () => latest.current.find(x => x.id === p.id)?.onActivate?.() })), owner);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bridge, shape]);
    useEffect(() => () => bridge?.setPanels([], owner), [bridge, owner]);
    // A page that focuses one of its dock tabs (useSetRegionActive, revealRightDock) asks the shell to show it.
    const activeLeft = useRegionActiveId('left'), activeRight = useRegionActiveId('right'), revealNonce = useRightDockReveal();
    const revealed = useRef({ left: activeLeft, right: activeRight, nonce: revealNonce });
    useEffect(() => {
        const was = revealed.current, reveal = bridge?.live().reveal;
        revealed.current = { left: activeLeft, right: activeRight, nonce: revealNonce };
        if (!reveal)
            return;
        for (const [region, id] of [['left', activeLeft], ['right', activeRight]])
            if (id && id !== was[region] && latest.current.some(p => p.id === id))
                reveal(region, `page:${id}`);
        if (revealNonce !== was.nonce && activeRight && latest.current.some(p => p.id === activeRight))
            reveal('right', `page:${activeRight}`);
    }, [bridge, activeLeft, activeRight, revealNonce]);
    return h(Fragment, null, shown.map(p => createPortal(h(PanelIdentityProvider, { identity: { region: p.region, panelId: p.id } }, p.content), elFor(p.id, p.scroll), p.id)));
}

// Module constants, not closures: next-intl memoizes `t` on these. A new function per render would give a new `t`
// to each page below that has `t` in a hook's deps.
const onIntlError = e => console.error(e);
const intlFallback = ({ key, namespace }) => namespace ? `${namespace}.${key}` : key;
/** Messages, formatting, the account and settings: what each old component needs above it. */
export function BaseProviders({ platform, catalog, children }) {
    const signedIn = platform?.state === 'linked' && !!platform.account?.id;
    const accounts = useMemo(() => ({ account: signedIn ? { store: 'cloud', id: platform.account.id } : null, flags: signedIn ? platform.account.flags : undefined }), [signedIn, platform?.account?.id, platform?.account?.flags]);
    // The interface locale is live (web-messages.js): a change re-renders the tree with the new catalog.
    const locale = useSyncExternalStore(onLocale, () => LOCALE);
    const format = useMemo(() => ({ locale, timeZone }), [locale]);
    // The page's English catalog arrives as namespace chunks (index.json `catalog`): render once it is here, so the
    // first paint has words, not key paths. An app the index says nothing about reads the whole catalog, as before.
    const [words, setWords] = useState(false);
    useEffect(() => {
        let alive = true;
        void ensure(catalog?.length ? catalog : allNamespaces()).then(() => alive && setWords(true), () => alive && setWords(true));
        return () => { alive = false; };
    }, []);
    if (!words)
        return null;
    return h(NextIntlClientProvider, { locale, timeZone, messages, onError: onIntlError, getMessageFallback: intlFallback },
        h(FormattingProvider, { value: format },
            h(AccountProvider, { value: accounts },
                h(Fragment, null, h(ConfirmChrome), children))));
}
/**
 * The pages' confirm and prompt sheet (old commandagi's root layout mounts one `ConfirmHost`; RootIntlChrome.tsx).
 * Without it `confirmSheet()` never settles, and a page's confirmed action (publish an eval, remove a case) does
 * nothing. One host for every page in the window: the newest mounted draws it (an
 * earlier one may sit in a root the shell has parked or let go, whose portals it hides).
 */
let confirmHostCount = 0;
const confirmHosts = [], confirmWatchers = new Set();
const onConfirmHosts = fn => { confirmWatchers.add(fn); return () => confirmWatchers.delete(fn); };
const confirmHostsChanged = () => confirmWatchers.forEach(fn => fn());
function ConfirmChrome() {
    const t = useTranslations('app.components.confirm');
    // Not useId: two React roots can give the same id.
    const [id] = useState(() => ++confirmHostCount);
    useEffect(() => {
        confirmHosts.push(id);
        confirmHostsChanged();
        return () => { confirmHosts.splice(confirmHosts.indexOf(id), 1); confirmHostsChanged(); };
    }, [id]);
    const owns = useSyncExternalStore(onConfirmHosts, () => confirmHosts.at(-1) === id);
    const labels = useMemo(() => ({ close: t('close'), cancel: t('cancel'), confirm: t('confirm'), delete: t('delete'), save: t('save') }), [t]);
    return owns ? h(ConfirmHost, { labels }) : null;
}
/** What old commandagi's app layout gave each page. `platform`: react/platform.js state. `appName`: the app's own name (apps.json, in this locale). */
export function PageProviders({ platform, scopeKey, title, appName, hide, catalog, children }) {
    const bridge = useContext(Bridge);
    const signedIn = platform?.state === 'linked' && !!platform.account?.id;
    const inner = bridge?.noPanels
        ? h(Fragment, null, h(HeaderBridge, { fallbackTitle: title, appName, hide: hide?.actions }), children)
        : h(PanelRegistryProvider, null,
            h(PanelScopeProvider, { scope: { kind: 'tab', key: scopeKey } },
                h(HeaderBridge, { fallbackTitle: title, appName, hide: hide?.actions }),
                h(RegionsBridge, { scopeKey, hide: hide?.panels }),
                children));
    return h(BaseProviders, { platform, catalog },
                    h(LikesProvider, { signedIn },
                        h(CartProvider, { userId: signedIn ? platform.account.id : null },
                            h(ListingsProvider, null,
                                h(PublishSheetProvider, null,
                                    h(AppHeaderProvider, null, inner))))));
}

/** The platform state, read once per page and kept current. */
export function usePlatform() {
    const [p, setP] = useState(platformNow());
    useEffect(() => { let alive = true; void loadPlatform().then(v => alive && setP(v)); const off = onPlatform(v => alive && setP(v)); return () => { alive = false; off(); }; }, []);
    return p;
}

/**
 * A page's error boundary, keyed by the route only. A refresh (router.refresh, revalidatePath, an account or locale
 * change) re-runs the page and gives the NEW tree to the mounted one, as Next's router.refresh does. So client state
 * survives: the API keys page's one-time secret stays on screen while the list reloads. A refresh clears a caught
 * error (`resetKey`), so a page that threw runs again.
 */
class Boundary extends ReactComponent {
    constructor(props) { super(props); this.state = { error: null, resetKey: props.resetKey }; }
    static getDerivedStateFromError(error) { return { error }; }
    static getDerivedStateFromProps(props, state) { return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null; }
    componentDidCatch(error) { console.error(error); }
    // A part of the page that did not load stays failed for the document's life: its "Try again" loads the document again.
    render() { return this.state.error ? h(PageError, { retry: retryAfter(this.state.error, { rerun: this.props.retry, reload: () => location.reload() }) }) : this.props.children; }
}
/**
 * A page that could not load or failed: one plain line in the middle of the page, and a way to try again. Never the
 * route, the status or the error's own text: those are for the console (owner, 2026-11-22).
 */
export function PageError({ retry }) {
    return h('div', { className: 'cagi-page-error', role: 'alert' },
        h('span', null, l10n('workbench.ui.this-page-could-not-load-plain', 'This page could not load.'), retry ? ' ' : null,
            retry ? h('button', { type: 'button', onClick: retry }, l10n('workbench.ui.try-again', 'Try again')) : null));
}
/** A plain notice in the pane, in the shell's words. */
export function Notice({ tone = 'info', title, body, children }) {
    return h('div', { className: 'mx-auto max-w-xl px-4 py-10' },
        h('div', { className: `border-line border p-4 text-sm ${tone === 'error' ? 'text-bad' : 'text-text-soft'}` },
            title ? h('div', { className: 'text-text-strong mb-1 font-medium' }, title) : null,
            body ? h('p', { className: 'whitespace-pre-wrap' }, body) : null,
            children ?? null));
}
/** A page that needs an account and has none: the sign-in dialog (sign-in.js) over the pane, in place of the page. */
export function NotLinked({ platform, what = l10n('workbench.ui.this-page', 'This page') }) {
    fitPages();
    const box = useRef(null);
    useEffect(() => {
        let dialog = null, gone = false;
        void signInDialog({ door: platform, message: l10n('workbench.ui.what-needs-a-commandagi-account', '{what} needs a CommandAGI account', { what }) }).then(d => {
            dialog = d;
            if (!gone)
                box.current?.append(d);
        });
        return () => { gone = true; dialog?.remove(); };
    }, [platform, what]);
    return h('div', { ref: box, style: { display: 'contents' } });
}

const digest = e => e?.digest ?? '';
/**
 * An app over pages. `routes`: [{ pattern, page: () => import(page.tsx), render?: ({ params, search, workbench,
 * platform }) → element | Promise<element>, needsAccount?, after?, hide? }].
 *   render   adapter for a page whose data is not the platform's (a thread that is a run of this folder)
 *   after    a component (given the params) mounted beside the page, for what the page got from around it (a dock tab)
 *   hide     { panels, actions }: dock panel and header control ids that do not apply (a local run has no cloud wiring,
 *            sharing or snapshot)
 * `home`: the route the app opens on. The component gets `workbench` from react/host.jsx (route, navigate, back, runs, openPath).
 */
export function pageApp({ home, routes }) {
    return function PageApp({ workbench = {}, catalog, appLabel }) {
        fitPages();
        installRouteHandlers();
        // Platform routes the workbench answers itself (the tasks app's /platform/v1/me/tasks, from the project's files).
        installEdgeFetch();
        const platform = usePlatform();
        const at = splitHref(workbench.route ?? home) ?? splitHref(home);
        const picked = pickRoute(routes, at.pathname);
        const scopeKey = `${at.pathname}${at.search}`;
        const [view, setView] = useState({ status: 'loading' });
        const [nonce, setNonce] = useState(0);
        // An account change mounts the page afresh: its client state (the drive a file browser opened on, a draft)
        // belonged to the previous account. Without it a file browser opened signed out stayed on Browser Storage.
        const [accountEpoch, setAccountEpoch] = useState(0);
        // A server action's revalidatePath (shims/next-server-only.js) and an account change re-run the page.
        useEffect(() => {
            const refresh = () => setNonce(n => n + 1);
            const changed = () => { setAccountEpoch(n => n + 1); refresh(); };
            // … and so does a locale change: a server page resolved its translations in the old locale.
            addEventListener('commandagi:revalidate', refresh);
            addEventListener('commandagi:account', changed);
            const offLocale = onLocale(refresh);
            return () => { removeEventListener('commandagi:revalidate', refresh); removeEventListener('commandagi:account', changed); offLocale(); };
        }, []);
        const route = useMemo(() => ({
            pathname: at.pathname, search: at.search, params: picked?.params ?? {},
            navigate: (href, how) => {
                const target = String(href);
                if (/^\/(login|signup|register)(\/|\?|$)/.test(target))
                    return setView({ status: 'signin' });
                workbench.navigate?.(target, how);
            },
            back: () => workbench.back?.() ?? false,
            refresh: () => setNonce(n => n + 1)
        }), [scopeKey]);
        useEffect(() => {
            if (!platform || !picked)
                return;
            let alive = true;
            setView(v => v.status === 'ready' ? { ...v, refreshing: true } : { status: 'loading' });
            (async () => {
                const r = picked.route, search = Object.fromEntries(new URLSearchParams(at.search));
                if (r.needsAccount && platform.state !== 'linked')
                    return { status: 'signin' };
                let tree, title = null;
                if (r.render)
                    tree = await r.render({ params: picked.params, search, workbench, platform, route });
                else {
                    const mod = await r.page(), args = { params: Promise.resolve(picked.params), searchParams: Promise.resolve(search) };
                    title = await Promise.resolve(mod.generateMetadata?.(args)).then(m => typeof m?.title === 'string' ? m.title : m?.title?.default ?? null, () => null);
                    tree = await resolveTree(h(mod.default, args));
                }
                return { status: 'ready', tree, title };
            })().then(v => alive && setView(v), e => {
                if (!alive)
                    return;
                if (digest(e) === 'NEXT_REDIRECT') {
                    setView({ status: 'redirected' });
                    return route.navigate(e.href ?? home, { replace: true });
                }
                if (digest(e) === 'NEXT_NOT_FOUND')
                    return setView({ status: 'notfound' });
                console.error(e);
                setView({ status: 'error', error: e });
            });
            return () => { alive = false; };
        }, [platform?.state, scopeKey, nonce]);
        let body;
        if (!picked)
            body = h(Notice, { title: l10n('workbench.ui.no-page-here', 'No page here'), body: l10n('workbench.ui.pathname-is-not-a-page-of', '{pathname} is not a page of this app.', { pathname: at.pathname }) });
        else if (view.status === 'signin')
            body = h(NotLinked, { platform });
        else if (view.status === 'notfound')
            body = h(Notice, { title: l10n('workbench.ui.not-found', 'Not found'), body: l10n('workbench.ui.nothing-at-pathname-for-this-account', 'Nothing at {pathname} for this account.', { pathname: at.pathname }) });
        else if (view.status === 'error')
            body = h(PageError, { retry: () => setNonce(n => n + 1) });
        else if (view.status === 'ready')
            body = h(Fragment, null, view.tree, picked.route.after ? h(picked.route.after, picked.params) : null);
        else if (view.status === 'redirected')
            body = h('div', { className: 'text-muted px-4 py-6 text-sm' }, l10n('workbench.ui.opened-elsewhere', 'Opened elsewhere'));
        // While the page's server half resolves the box stays empty: the page's own layout is the first one shown.
        // A wait past a second says so, or a slow API looks like a dead pane.
        else
            body = h(Waiting);
        return h(RouteProvider, { value: route },
            h(PageProviders, { platform, scopeKey, title: view.title ?? null, appName: appLabel, hide: picked?.route.hide, catalog },
                h('div', { className: 'cagi-page overflow-auto' }, h(Boundary, { key: `${scopeKey}#${accountEpoch}`, resetKey: nonce, retry: () => setNonce(n => n + 1) }, body))));
    };
}

function Waiting() {
    const [late, setLate] = useState(false);
    useEffect(() => { const t = setTimeout(() => setLate(true), 1000); return () => clearTimeout(t); }, []);
    return late ? h('div', { className: 'cagi-loading-center mark-loading', role: 'status', 'aria-live': 'polite', 'aria-label': l10n('workbench.ui.loading', 'Loading…'), 'data-loading': '' }, h('div', { className: 'mark-loading-stack' }, h('span', { className: 'mark-loader', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: markLoaderSvg } }))) : null;
}

// ── pages(): an app over pages by their Next.js app-router patterns ────────────────────────────────────────────────
/**
 * pages({ '/app/x': Page, '/app/x/[...node]': { page, layouts: [Layout] } }, { home }) → an apps.json entry's
 * component, over pageApp. The most specific Next.js pattern picks the page (page-links.js matchNextRoute); params are
 * Next's (a catch-all is an array); layouts wrap the page. `home`: the route the app opens at (default: the first pattern).
 */

export function pages(table, { home } = {}) {
    const compiled = Object.entries(table).map(([pattern, v]) => ({ ...compileRoute(pattern), Page: typeof v === 'function' ? v : v.page, layouts: typeof v === 'function' ? [] : v.layouts ?? [] }));
    return pageApp({ home: home ?? compiled[0].pattern, routes: [{
                pattern: '/*',
                async render({ route, search }) {
                    const m = matchNextRoute(compiled, route.pathname);
                    if (!m)
                        throw Object.assign(Error(l10n('workbench.ui.pathname-no-page', '{pathname}: no page', { pathname: route.pathname })), { digest: 'NEXT_NOT_FOUND' });
                    const args = { params: Promise.resolve(m.params), searchParams: Promise.resolve(search) };
                    let element = h(m.route.Page, args);
                    for (const Layout of [...m.route.layouts].reverse())
                        element = h(Layout, { params: args.params, children: element });
                    return resolveTree(element);
                }
            }] });
}
