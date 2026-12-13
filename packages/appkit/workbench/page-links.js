/**
 * Links between old commandagi's pages inside the shell (pure). The shell's address is always `/`; nothing opens
 * because of the address bar's path (docs/regions.md § the address). Those pages link by page path (`/run/<id>`,
 * `/app/marketplace/…`); a file, an agent (its `agent.tsx`) and a thread (its run) are opened by their address
 * (`/file?path=<address>`, addresses.js fileHref). An app declares the path prefixes it shows (apps.json `pages`); a link opens that app in a pane, and
 * the app picks the page by its own patterns (react/pages.jsx). A page that no app shows is reported, never dropped.
 */
import { l10n } from './i18n.js';
const ROUTE = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

/** A page prefix an app may declare: an absolute path, no query, no trailing slash (except "/" itself). */
export const validPagePrefix = r => typeof r === 'string' && r.length <= 128 && ROUTE.test(r) && (r === '/' || !r.endsWith('/')) && !r.includes('//') && !r.split('/').includes('..');

/** { pathname, search, hash } of an in-app href ('/a/b?x=1#h'); null for anything else (another origin, a file path). */
export function splitHref(href) {
    const s = String(href ?? '');
    if (!s.startsWith('/') || s.startsWith('//'))
        return null;
    const hashAt = s.indexOf('#'), beforeHash = hashAt < 0 ? s : s.slice(0, hashAt), hash = hashAt < 0 ? '' : s.slice(hashAt);
    const q = beforeHash.indexOf('?'), pathname = (q < 0 ? beforeHash : beforeHash.slice(0, q)) || '/', search = q < 0 ? '' : beforeHash.slice(q);
    const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    return ROUTE.test(clean) ? { pathname: clean, search, hash } : null;
}

/** Match on a segment boundary only. */
export const underPrefix = (pathname, prefix) => prefix === '/' || pathname === prefix || pathname.startsWith(prefix + '/');

/**
 * The params of `pathname` under `pattern` (`/run/:id`, `/app/marketplace/*`), or null. `:name` matches one
 * segment (decoded), a trailing `*` matches the rest (as params['*'], possibly '').
 */
export function matchRoute(pattern, pathname) {
    const p = pattern.split('/').filter(Boolean), s = String(pathname).split('/').filter(Boolean), params = {};
    for (let i = 0; i < p.length; i++) {
        if (p[i] === '*' && i === p.length - 1) {
            params['*'] = s.slice(i).join('/');
            return params;
        }
        if (i >= s.length)
            return null;
        if (p[i].startsWith(':')) {
            try {
                params[p[i].slice(1)] = decodeURIComponent(s[i]);
            }
            catch {
                return null;
            }
        }
        else if (p[i] !== s[i])
            return null;
    }
    return p.length === s.length ? params : null;
}

/** The first of `routes` ([{ pattern, … }]) that `pathname` matches, with its params, or null. */
export function pickRoute(routes, pathname) {
    for (const r of routes) {
        const params = matchRoute(r.pattern, pathname);
        if (params)
            return { route: r, params };
    }
    return null;
}

/**
 * The app that shows `href`; the longest declared prefix wins.
 * → { app, pathname, search, hash, route } (route: the page path with its query) or null.
 */
export function appForPage(apps, href) {
    const at = splitHref(href);
    if (!at)
        return null;
    let best = null, bestLen = -1;
    for (const app of apps)
        for (const prefix of app.pages ?? [])
            if (underPrefix(at.pathname, prefix) && prefix.length > bestLen) {
                best = app;
                bestLen = prefix.length;
            }
    return best ? { app: best, ...at, route: at.pathname + at.search } : null;
}

// ── Next.js app-router patterns (inside an app) ─────────────────────────────────────────────────────────────────────
/*
 * Inside an app, react/pages.jsx `pages()` picks the page by Next.js segments: `[id]` (exactly one), `[...node]`
 * (one or more), `[[...node]]` (zero or more). The prefix rule above picks the app.
 */
const SEGMENT = /^(\[\[\.\.\.([A-Za-z_][\w]*)\]\]|\[\.\.\.([A-Za-z_][\w]*)\]|\[([A-Za-z_][\w]*)\]|[A-Za-z0-9._~()@:+-]+)$/;

/** Compiles one pattern (pure): { pattern, parts: [{ kind: 'static'|'one'|'many'|'maybe', name|text }] }. */
export function compileRoute(pattern) {
    if (typeof pattern !== 'string' || !pattern.startsWith('/'))
        throw Error(`a route pattern starts with /: ${pattern}`);
    const segs = pattern.split('/').filter(Boolean);
    const parts = segs.map((s, i) => {
        const m = SEGMENT.exec(s);
        if (!m)
            throw Error(`bad route segment ${JSON.stringify(s)} in ${pattern}`);
        const part = m[2] ? { kind: 'maybe', name: m[2] } : m[3] ? { kind: 'many', name: m[3] } : m[4] ? { kind: 'one', name: m[4] } : { kind: 'static', text: s };
        if ((part.kind === 'many' || part.kind === 'maybe') && i !== segs.length - 1)
            throw Error(`a catch-all ends the pattern: ${pattern}`);
        return part;
    });
    return { pattern, parts };
}

/** Segments are decoded. */
export function parseHref(href) {
    const s = String(href ?? '');
    const hash = s.indexOf('#'), noHash = hash >= 0 ? s.slice(0, hash) : s;
    const q = noHash.indexOf('?'), pathname = (q >= 0 ? noHash.slice(0, q) : noHash) || '/';
    let segs;
    try {
        segs = pathname.split('/').filter(Boolean).map(decodeURIComponent);
    }
    catch {
        segs = pathname.split('/').filter(Boolean);
    }
    return { pathname: '/' + pathname.split('/').filter(Boolean).join('/'), segments: segs, search: new URLSearchParams(q >= 0 ? noHash.slice(q + 1) : '') };
}

/** Params of `href` under compiled route `r`, or null when it does not match (pure). */
export function matchCompiled(r, href) {
    const { segments } = parseHref(href), params = {};
    let i = 0;
    for (const p of r.parts) {
        if (p.kind === 'static') {
            if (segments[i] !== p.text)
                return null;
            i++;
        }
        else if (p.kind === 'one') {
            if (segments[i] === undefined)
                return null;
            params[p.name] = segments[i++];
        }
        else {
            const rest = segments.slice(i);
            if (p.kind === 'many' && !rest.length)
                return null;
            if (rest.length)
                params[p.name] = rest;
            i = segments.length;
        }
    }
    return i === segments.length ? params : null;
}

/** How specific a route is, for choosing among several matches: static segments beat params beat catch-alls. */
const rank = r => r.parts.map(p => ({ static: 3, one: 2, many: 1, maybe: 0 })[p.kind]);
const compare = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? -1) - (x[i] ?? -1);
    if (d)
        return d;
} return 0; };

/** The most specific of `routes` (compiled) matching `href`: { route, params, pathname, searchParams } or null (pure). */
export function matchNextRoute(routes, href) {
    const { pathname, search } = parseHref(href);
    for (const r of [...routes].sort(compare)) {
        const params = matchCompiled(r, href);
        if (params)
            return { route: r, params, pathname, searchParams: search };
    }
    return null;
}

/**
 * What a deep link (a notification, the OS, another app) asks the shell to open, or null (pure). app.js `openPage`
 * opens it. A web link's path is never read. The forms:
 *   /file?path=<address>&question=q          a page's path as it is (here a thread's run, on a question)
 *   /?open=/run/abc                          the shell's address with a page in it (links from outside the shell)
 *   commandagi://run/abc                     the app's own scheme: host + path are the page
 *   commandagi://open/run/abc                the same, with an explicit "open"
 *   <shell url>?open=/run/abc                the one-shot parameter (a cold start, a notification's window)
 * `commandagi://oauth…` is a sign-in callback, not a page; anything else (another scheme, a URL with no `open`, a
 * malformed path) is null.
 */
export function openTarget(link) {
    const s = String(link ?? '').trim();
    if (!s || s.length > 2048)
        return null;
    if (s.startsWith('/') && !s.startsWith('//')) {
        const at = splitHref(s);
        if (!at || at.pathname.split('/').some(x => x === '..' || x === '.'))
            return null;
        // `/?open=<page>`: a link from outside the shell.
        if (at.pathname === '/') {
            const open = new URLSearchParams(at.search).get('open');
            return open && open !== s ? openTarget(open) : null;
        }
        return at.pathname + at.search + at.hash;
    }
    const scheme = /^commandagi:\/\/([^?#]*)([?#].*)?$/i.exec(s);
    if (scheme) {
        const parts = scheme[1].split('/').filter(Boolean);
        if (!parts.length || /^oauth$/i.test(parts[0]))
            return null;
        const rest = parts[0].toLowerCase() === 'open' ? parts.slice(1) : parts;
        return rest.length ? openTarget('/' + rest.join('/') + (scheme[2] ?? '')) : null;
    }
    let url;
    try {
        url = new URL(s);
    }
    catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
        return null;
    const open = url.searchParams.get('open');
    return open !== null && (open.startsWith('commandagi:') || open.startsWith('/')) ? openTarget(open) : null;
}

/**
 * Pages that open a sheet, never a pane; sheets answer before any app (docs/regions.md § sheets).
 *   /app/search                  Search
 *   /app/apps                    Apps
 *   /app/connections[?i=<id>]    Connections, at that page (`route`: a connection's own sheet open)
 *   /app/connections/<id>        Connections, at that integration's own page (its accounts, their level, its skills)
 *   /app/customize[/connections] Connections too: the sign-in callback named `/app/customize` while the sheet was
 *                                Customize (Skills and Connections), so a link already sent keeps resolving
 *   /app/edit-requests[?id=<id>] Requests for edit, at that request (a notification's link: docs/shares.md § asking for edit)
 * `/app/skills` is not a sheet: the skills library opens in a pane, and an agent's skills are found in its config.
 * → { sheet, route?, id? } | null.
 */
export function sheetForPage(href) {
    const at = splitHref(openTarget(href) ?? href);
    if (!at)
        return null;
    const p = at.pathname;
    if (p === '/app/search') {
        const q = new URLSearchParams(at.search).get('q');
        return q ? { sheet: 'search', query: q } : { sheet: 'search' };
    }
    if (p === '/app/graph' || /^\/app\/graph\/[^/]+$/.test(p)) {
        const params = new URLSearchParams(at.search);
        const section = p.length > '/app/graph'.length ? p.slice('/app/graph/'.length) : null;
        return { sheet: 'graph', ...(section ? { section } : {}), ...(params.get('q') ? { query: params.get('q') } : {}), ...(params.get('folder') ? { folder: params.get('folder') } : {}) };
    }
    if (p === '/app/apps')
        return { sheet: 'apps' };
    // `/app/integrations` is not a page (wave J §16).
    if (p === '/app/connections' || /^\/app\/connections\/[^/]+$/.test(p))
        return { sheet: 'connections', route: p + at.search };
    if (p === '/app/customize' || p === '/app/customize/connections')
        return { sheet: 'connections', route: '/app/connections' };
    if (p === '/app/edit-requests')
        return { sheet: 'edit-requests', id: new URLSearchParams(at.search).get('id') };
    return null;
}
