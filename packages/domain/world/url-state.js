/**
 * Expressive workbench URL hash state (pure, zero DOM dependencies).
 *
 * Encodes and decodes the workbench surface — overlays/modals, workspace views, page apps,
 * and non-default shell chrome — into concise, human-readable `#<route>[?<params>]` hashes.
 * Device pairing links (`#h=…&k=…`, network.js `parsePairingLink`) are recognized and never
 * treated as workbench navigation state.
 */
import { HOST_ID } from './network.js';
import { address, isAddress, parseAddress } from './addresses.js';
import { addressOfFilesPage, filesPageOfAddress } from './address-paths.js';

const APP_PAGE_PREFIXES = new Set([
    'threads', 'agents', 'marketplace', 'email', 'calendar', 'contacts',
    'projects', 'companies', 'sites', 'files', 'skills', 'evals',
    'developer', 'worker', 'notifications', 'organization', 'admin',
    'sell', 'positions', 'studio-kit', 'new',
]);
const ROOT_PAGE_PREFIXES = new Set(['run', 'cart']);
const CHROME_KEYS = new Set(['dock', 'right', 'cinema', 'zoom', 'org', 'bg']);
const PAIRING_CODE_RE = /^[A-Za-z0-9_-]{1,128}$/;
const REF_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
/** File-owned right-dock panel IDs contributed directly (not under `right:<tab>`). */
const FILE_DIRECT_PANEL_IDS = new Set([
    'right', 'info', 'agent', 'scene-agents', 'questions', 'annotations',
    'details', 'predictions', 'stream-facts', 'constraints', 'report',
    'world-tab', 'run-tab', 'agents-tab',
]);

function safeDecode(s) {
    try {
        return decodeURIComponent(String(s).replace(/\+/g, '%20'));
    }
    catch {
        return String(s);
    }
}

function encodeVal(s) {
    return encodeURIComponent(String(s)).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
}

function encodeSegment(s) {
    return encodeURIComponent(String(s));
}

function encodeSegments(s) {
    return String(s).split('/').filter(Boolean).map(encodeSegment).join('/');
}

function decodeSegments(s) {
    return String(s).split('/').filter(Boolean).map(seg => {
        try { return decodeURIComponent(seg); }
        catch { return seg; }
    }).join('/');
}

function encodeList(arr) {
    return arr.map(encodeVal).join(',');
}

function parseQueryEntries(qs) {
    const out = [];
    if (!qs)
        return out;
    for (const part of qs.split('&')) {
        if (!part)
            continue;
        const eq = part.indexOf('=');
        const rawK = eq < 0 ? part : part.slice(0, eq);
        const rawV = eq < 0 ? '' : part.slice(eq + 1);
        const k = safeDecode(rawK);
        if (k)
            out.push([k, rawV]);
    }
    return out;
}

function getParam(entries, key) {
    for (const [k, rawV] of entries)
        if (k === key)
            return safeDecode(rawV);
    return null;
}

function getRawParam(entries, key) {
    for (const [k, rawV] of entries)
        if (k === key)
            return rawV;
    return null;
}

function getListParam(entries, key) {
    const raw = getRawParam(entries, key);
    if (!raw)
        return undefined;
    const seen = new Set();
    const items = [];
    for (const part of raw.split(',')) {
        const v = safeDecode(part).trim();
        if (v && !seen.has(v)) {
            seen.add(v);
            items.push(v);
        }
    }
    return items.length ? items : undefined;
}

function formatQuery(pairs) {
    if (!pairs.length)
        return '';
    return '?' + pairs.map(([k, rawV]) => `${encodeURIComponent(k)}=${rawV}`).join('&');
}

function round2(n) {
    const r = Math.round(n * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
}

function normalizeStr(v) {
    if (typeof v !== 'string')
        return undefined;
    const t = v.trim();
    return t ? t : undefined;
}

function normalizeRefId(v) {
    const t = normalizeStr(v);
    return t && REF_ID_RE.test(t) ? t : undefined;
}

/** Canonical `file:<drive>:<path>` panel owner for a file address, matching `panels.js` `fileOwner`. */
export function filePanelOwner(filePath) {
    if (!isAddress(filePath))
        return null;
    try {
        const { drive, path } = parseAddress(filePath);
        return `file:${drive}:${path}`;
    }
    catch {
        return null;
    }
}

/**
 * Deduplicate a right-dock panel key scoped to the active file pane:
 * `file:<drive>:<path>#right:controls` → `controls`, `file:<drive>:<path>#agent` → `agent`.
 */
export function shortenRightForView(right, view) {
    if (typeof right !== 'string' || !right)
        return right;
    if (right === 'shell#annotations' || right === '#annotations')
        return 'annotations';
    if (view?.kind !== 'file' || !view.path)
        return right;
    let panelId = null;
    if (right.startsWith('#right:')) {
        panelId = right.slice(1);
    }
    else {
        const hashAt = right.indexOf('#');
        if (hashAt > 0) {
            const owner = right.slice(0, hashAt);
            const canonicalOwner = filePanelOwner(view.path);
            let canonicalAddr = null;
            if (isAddress(view.path)) {
                try {
                    const p = parseAddress(view.path);
                    canonicalAddr = `file:${address(p.drive, p.path)}`;
                }
                catch { /* ignore */ }
            }
            if ((canonicalOwner && owner === canonicalOwner)
                || (canonicalAddr && owner === canonicalAddr)
                || owner === `file:${view.path}`) {
                panelId = right.slice(hashAt + 1);
            }
        }
    }
    if (!panelId)
        return right;
    if (panelId.startsWith('right:')) {
        const tab = panelId.slice('right:'.length);
        if (tab && tab !== 'closed' && !tab.includes('#') && !tab.includes(':') && !FILE_DIRECT_PANEL_IDS.has(tab))
            return tab;
        if (tab && !tab.includes('#'))
            return panelId;
        return right;
    }
    if (FILE_DIRECT_PANEL_IDS.has(panelId))
        return panelId;
    if (!panelId.includes('#') && !panelId.includes(':'))
        return `id:${panelId}`;
    return right;
}

/**
 * Expand a shortened `&right=<tab>` back to the active file pane's full panel key (`file:<drive>:<path>#right:<tab>`),
 * while leaving already-qualified `file:...#...`, `shell#...`, or `view:...#...` keys untouched.
 */
export function expandRightForView(right, view) {
    if (typeof right !== 'string' || !right || right.includes('#') || view?.kind !== 'file' || !view.path)
        return right;
    const owner = filePanelOwner(view.path);
    if (!owner)
        return right;
    if (right.startsWith('id:')) {
        const panelId = right.slice('id:'.length);
        return panelId ? `${owner}#${panelId}` : right;
    }
    if (right.startsWith('right:'))
        return `${owner}#${right}`;
    if (FILE_DIRECT_PANEL_IDS.has(right))
        return `${owner}#${right}`;
    if (!right.includes(':'))
        return `${owner}#right:${right}`;
    return right;
}

function normalizeList(v) {
    const src = typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v : null;
    if (!src)
        return undefined;
    const seen = new Set();
    const out = [];
    for (const item of src) {
        if (typeof item !== 'string')
            continue;
        const t = item.trim();
        if (t && !seen.has(t)) {
            seen.add(t);
            out.push(t);
        }
    }
    return out.length ? out : undefined;
}

function normalizeInt(v, min = 0) {
    let n = NaN;
    if (typeof v === 'number')
        n = v;
    else if (typeof v === 'string' && /^-?\d+$/.test(v.trim()))
        n = Number(v.trim());
    return Number.isSafeInteger(n) && n >= min ? n : undefined;
}

function normalizeCam(cam) {
    if (!cam)
        return undefined;
    let yaw, pitch, r;
    if (typeof cam === 'string') {
        const parts = cam.split(',');
        if (parts.length !== 3 || parts.some(p => !p.trim()))
            return undefined;
        [yaw, pitch, r] = parts.map(Number);
    }
    else if (Array.isArray(cam) && cam.length === 3) {
        [yaw, pitch, r] = cam.map(Number);
    }
    else if (typeof cam === 'object') {
        yaw = Number(cam.yaw);
        pitch = Number(cam.pitch);
        r = Number(cam.r);
    }
    else {
        return undefined;
    }
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(r))
        return undefined;
    return { yaw: round2(yaw), pitch: round2(pitch), r: round2(r) };
}

function formatCam(cam) {
    return `${cam.yaw},${cam.pitch},${cam.r}`;
}

function cleanRouteQuery(qs) {
    const entries = parseQueryEntries(qs).filter(([k]) => !CHROME_KEYS.has(k));
    if (!entries.length)
        return '';
    return entries.map(([k, rawV]) => `${encodeURIComponent(k)}=${encodeVal(safeDecode(rawV))}`).join('&');
}

function normalizeConnectionsRoute(route) {
    const s = normalizeStr(route);
    if (!s)
        return undefined;
    let pathPart, qs = '';
    const qAt = s.indexOf('?');
    if (qAt >= 0) {
        pathPart = s.slice(0, qAt);
        qs = cleanRouteQuery(s.slice(qAt + 1));
    }
    else {
        pathPart = s;
    }
    let cleanPath = pathPart.replace(/\/+$/, '');
    if (!cleanPath.startsWith('/'))
        cleanPath = `/app/connections/${cleanPath}`;
    else if (cleanPath === '/connections')
        cleanPath = '/app/connections';
    else if (cleanPath.startsWith('/connections/'))
        cleanPath = `/app${cleanPath}`;
    if (!cleanPath.startsWith('/app/connections'))
        return undefined;
    if (cleanPath === '/app/connections' && !qs)
        return undefined;
    return qs ? `${cleanPath}?${qs}` : cleanPath;
}

function normalizePageRoute(route) {
    const s = normalizeStr(route);
    if (!s || !s.startsWith('/') || s.startsWith('//'))
        return undefined;
    const hashAt = s.indexOf('#');
    const clean = hashAt >= 0 ? s.slice(0, hashAt) : s;
    const qAt = clean.indexOf('?');
    let pathname = qAt >= 0 ? clean.slice(0, qAt) : clean;
    const qs = qAt >= 0 ? cleanRouteQuery(clean.slice(qAt + 1)) : '';
    if (pathname.length > 1)
        pathname = pathname.replace(/\/+$/, '');
    if (!pathname.startsWith('/'))
        return undefined;
    return qs ? `${pathname}?${qs}` : pathname;
}

function normalizeOverlay(overlay) {
    if (!overlay || typeof overlay !== 'object')
        return null;
    switch (overlay.kind) {
        case 'search': {
            const query = normalizeStr(overlay.query);
            return query ? { kind: 'search', query } : { kind: 'search' };
        }
        case 'graph': {
            const out = { kind: 'graph' };
            const section = normalizeStr(overlay.section);
            if (section) out.section = section;
            const query = normalizeStr(overlay.query);
            if (query) out.query = query;
            const kinds = normalizeList(overlay.kinds);
            if (kinds) out.kinds = kinds;
            const edges = normalizeList(overlay.edges);
            if (edges) out.edges = edges;
            const period = normalizeStr(overlay.period);
            if (period) out.period = period;
            const node = normalizeStr(overlay.node);
            if (node) out.node = node;
            const pin = normalizeList(overlay.pin);
            if (pin) out.pin = pin;
            const cam = normalizeCam(overlay.cam);
            if (cam) out.cam = cam;
            const folder = normalizeStr(overlay.folder);
            if (folder) out.folder = folder;
            const depth = normalizeInt(overlay.depth, 0);
            if (depth !== undefined) out.depth = depth;
            return out;
        }
        case 'connections': {
            const route = normalizeConnectionsRoute(overlay.route);
            return route ? { kind: 'connections', route } : { kind: 'connections' };
        }
        case 'edit-requests': {
            const id = normalizeStr(overlay.id);
            return id ? { kind: 'edit-requests', id } : { kind: 'edit-requests' };
        }
        case 'palette': {
            const out = { kind: 'palette' };
            if (overlay.mode === 'commands')
                out.mode = 'commands';
            const query = normalizeStr(overlay.query);
            if (query)
                out.query = query;
            return out;
        }
        case 'welcome':
            return { kind: 'welcome' };
        case 'downloads':
            return { kind: 'downloads' };
        default:
            return null;
    }
}

function normalizeView(view) {
    if (!view || typeof view !== 'object')
        return null;
    switch (view.kind) {
        case 'home': {
            const app = normalizeStr(view.app);
            return app ? { kind: 'home', app } : null;
        }
        case 'file': {
            const path = normalizeStr(view.path);
            const refId = !path ? normalizeRefId(view.refId) : undefined;
            if (!path && !refId)
                return null;
            const out = path ? { kind: 'file', path } : { kind: 'file', refId };
            const editor = normalizeStr(view.editor);
            if (editor) out.editor = editor;
            const line = normalizeInt(view.line, 1);
            if (line !== undefined) out.line = line;
            if (view.asGraph) out.asGraph = true;
            return out;
        }
        case 'folder': {
            const path = normalizeStr(view.path);
            const refId = !path ? normalizeRefId(view.refId) : undefined;
            if (!path && !refId)
                return null;
            return path ? { kind: 'folder', path } : { kind: 'folder', refId };
        }
        case 'view': {
            if (view.of !== 'graph' && view.of !== 'map')
                return null;
            const out = { kind: 'view', of: view.of };
            const query = normalizeStr(view.query);
            if (query) out.query = query;
            const kinds = normalizeList(view.kinds);
            if (kinds) out.kinds = kinds;
            const folder = normalizeStr(view.folder);
            if (folder) out.folder = folder;
            const edges = normalizeList(view.edges);
            if (edges) out.edges = edges;
            const period = normalizeStr(view.period);
            if (period) out.period = period;
            const node = normalizeStr(view.node);
            if (node) out.node = node;
            const depth = normalizeInt(view.depth, 0);
            if (depth !== undefined) out.depth = depth;
            const pin = normalizeList(view.pin);
            if (pin) out.pin = pin;
            const cam = normalizeCam(view.cam);
            if (cam) out.cam = cam;
            const color = normalizeStr(view.color);
            if (color) out.color = color;
            return out;
        }
        case 'world': {
            const world = normalizeStr(view.world);
            if (!world)
                return null;
            const out = { kind: 'world', world };
            const domain = normalizeStr(view.domain);
            if (domain) out.domain = domain;
            const selected = normalizeStr(view.selected);
            if (selected) out.selected = selected;
            const run = normalizeStr(view.run);
            if (run) out.run = run;
            return out;
        }
        case 'simulator': {
            const out = { kind: 'simulator' };
            const world = normalizeStr(view.world);
            if (world) out.world = world;
            const domain = normalizeStr(view.domain);
            if (domain) out.domain = domain;
            const run = normalizeStr(view.run);
            if (run) out.run = run;
            const selected = normalizeStr(view.selected);
            if (selected) out.selected = selected;
            return out;
        }
        case 'devices': {
            const out = { kind: 'devices' };
            const selected = normalizeStr(view.selected);
            if (selected) out.selected = selected;
            const rawChan = typeof view.channel === 'object' && view.channel ? view.channel.id : view.channel;
            const channel = normalizeStr(rawChan);
            if (channel) out.channel = channel;
            const domain = normalizeStr(view.domain);
            if (domain && domain !== 'all') out.domain = domain;
            const definition = normalizeStr(view.definition);
            if (definition && definition !== 'all') out.definition = definition;
            const worldKind = normalizeStr(view.worldKind);
            if (worldKind && worldKind !== 'all') out.worldKind = worldKind;
            const host = normalizeStr(view.host);
            if (host && host !== 'all') out.host = host;
            if (view.hosts === true || view.hosts === '1' || view.hosts === 'true') out.hosts = true;
            const route = normalizeStr(view.route);
            if (route) out.route = route;
            return out;
        }
        case 'settings': {
            const section = normalizeStr(view.section)?.replace(/^\/+|\/+$/g, '');
            return section ? { kind: 'settings', section } : { kind: 'settings' };
        }
        case 'wiring': {
            const world = normalizeStr(view.world);
            return world ? { kind: 'wiring', world } : { kind: 'wiring' };
        }
        case 'workflows':
        case 'computer':
        case 'postal':
        case 'questions':
        case 'share-links':
        case 'keybindings':
            return { kind: view.kind };
        case 'terminal': {
            const out = { kind: 'terminal' };
            const session = normalizeStr(view.session);
            if (session) out.session = session;
            const host = normalizeStr(view.host);
            if (host) out.host = host;
            return out;
        }
        case 'page': {
            const route = normalizePageRoute(view.route);
            return route ? { kind: 'page', route } : null;
        }
        default:
            return null;
    }
}

function normalizeChrome(chrome) {
    const out = {};
    if (!chrome || typeof chrome !== 'object')
        return out;
    const dock = normalizeStr(chrome.dock);
    if (dock && dock !== 'nav' && dock !== 'closed')
        out.dock = dock;
    const right = normalizeStr(chrome.right);
    if (right && right !== 'closed')
        out.right = right;
    if (chrome.cinema === true || chrome.cinema === '1')
        out.cinema = true;
    if (chrome.zoom === true || chrome.zoom === '1')
        out.zoom = true;
    const org = normalizeStr(chrome.org);
    if (org)
        out.org = org;
    return out;
}

/** Normalize an arbitrary URL state object into its canonical `{ overlay, view, chrome }` shape. */
export function normalizeUrlState(state) {
    if (!state || typeof state !== 'object')
        return { overlay: null, view: null, chrome: {} };
    return {
        overlay: normalizeOverlay(state.overlay),
        view: normalizeView(state.view),
        chrome: normalizeChrome(state.chrome),
    };
}

/**
 * True when `hash` is a device pairing handoff (`#h=…&k=…` / `#k=…&h=…`, matching network.js `parsePairingLink`),
 * which URL sync must leave untouched.
 */
export function isPairingHash(hash) {
    if (typeof hash !== 'string')
        return false;
    const raw = hash.trim().replace(/^#/, '');
    if (!raw || raw.includes('?') || raw.includes('/') || !raw.includes('='))
        return false;
    const q = new URLSearchParams(raw);
    const h = q.get('h'), k = q.get('k');
    return Boolean(h && k && HOST_ID.test(h) && PAIRING_CODE_RE.test(k));
}

function encodeViewCore(view, opts = {}) {
    const params = [];
    const shorten = typeof opts?.shorten === 'function' ? opts.shorten : null;
    switch (view.kind) {
        case 'home':
            return { path: `home/${encodeSegment(view.app)}`, params };
        case 'file': {
            const shortId = view.refId
                ? view.refId
                : (shorten && view.path ? normalizeRefId(shorten(view.path, { kind: 'file' })) : undefined);
            if (shortId) {
                if (view.editor) params.push(['editor', encodeVal(view.editor)]);
                if (view.line !== undefined) params.push(['line', String(view.line)]);
                if (view.asGraph) params.push(['graph', '1']);
                return { path: `f/${encodeSegment(shortId)}`, params };
            }
            if (!view.path)
                return null;
            params.push(['path', encodeVal(view.path)]);
            if (view.editor) params.push(['editor', encodeVal(view.editor)]);
            if (view.line !== undefined) params.push(['line', String(view.line)]);
            if (view.asGraph) params.push(['graph', '1']);
            return { path: 'file', params };
        }
        case 'folder': {
            const shortId = view.refId
                ? view.refId
                : (shorten && view.path ? normalizeRefId(shorten(view.path, { kind: 'folder' })) : undefined);
            if (shortId)
                return { path: `d/${encodeSegment(shortId)}`, params };
            if (!view.path)
                return null;
            const page = isAddress(view.path) ? filesPageOfAddress(view.path) : null;
            if (page)
                return { path: page.slice('/app/'.length), params };
            params.push(['path', encodeVal(view.path)]);
            return { path: 'd', params };
        }
        case 'view':
            if (view.query) params.push(['q', encodeVal(view.query)]);
            if (view.kinds) params.push(['kinds', encodeList(view.kinds)]);
            if (view.folder) params.push(['folder', encodeVal(view.folder)]);
            if (view.edges) params.push(['edges', encodeList(view.edges)]);
            if (view.period) params.push(['period', encodeVal(view.period)]);
            if (view.node) params.push(['node', encodeVal(view.node)]);
            if (view.depth !== undefined) params.push(['depth', String(view.depth)]);
            if (view.pin) params.push(['pin', encodeList(view.pin)]);
            if (view.cam) params.push(['cam', formatCam(view.cam)]);
            if (view.color) params.push(['color', encodeVal(view.color)]);
            return { path: `view/${view.of}`, params };
        case 'world':
            params.push(['id', encodeVal(view.world)]);
            if (view.domain) params.push(['domain', encodeVal(view.domain)]);
            if (view.selected) params.push(['unit', encodeVal(view.selected)]);
            if (view.run) params.push(['run', encodeVal(view.run)]);
            return { path: 'world', params };
        case 'simulator':
            if (view.world) params.push(['world', encodeVal(view.world)]);
            if (view.domain) params.push(['domain', encodeVal(view.domain)]);
            if (view.run) params.push(['run', encodeVal(view.run)]);
            if (view.selected) params.push(['unit', encodeVal(view.selected)]);
            return { path: 'simulator', params };
        case 'devices':
            if (view.selected) params.push(['unit', encodeVal(view.selected)]);
            if (view.channel) params.push(['channel', encodeVal(view.channel)]);
            if (view.domain) params.push(['domain', encodeVal(view.domain)]);
            if (view.definition) params.push(['definition', encodeVal(view.definition)]);
            if (view.worldKind) params.push(['worldKind', encodeVal(view.worldKind)]);
            if (view.host) params.push(['host', encodeVal(view.host)]);
            if (view.hosts) params.push(['hosts', '1']);
            if (view.route) params.push(['route', encodeVal(view.route)]);
            return { path: 'devices', params };
        case 'settings':
            return { path: view.section ? `settings/${encodeSegments(view.section)}` : 'settings', params };
        case 'wiring':
            if (view.world) params.push(['world', encodeVal(view.world)]);
            return { path: 'wiring', params };
        case 'workflows':
        case 'computer':
        case 'postal':
        case 'questions':
        case 'share-links':
            return { path: view.kind, params };
        case 'keybindings':
            return { path: 'shortcuts', params };
        case 'terminal':
            if (view.session) params.push(['session', encodeVal(view.session)]);
            if (view.host) params.push(['host', encodeVal(view.host)]);
            return { path: 'terminal', params };
        case 'page': {
            const qAt = view.route.indexOf('?');
            const pathname = qAt >= 0 ? view.route.slice(0, qAt) : view.route;
            const qs = qAt >= 0 ? view.route.slice(qAt + 1) : '';
            for (const [k, rawV] of parseQueryEntries(qs))
                if (!CHROME_KEYS.has(k))
                    params.push([k, encodeVal(safeDecode(rawV))]);
            if (pathname.startsWith('/app/files/') && shorten) {
                const addr = addressOfFilesPage(pathname);
                const target = addr ?? (pathname.startsWith('/app/files/at/') ? pathname : null);
                if (target) {
                    const shortId = normalizeRefId(shorten(target, { kind: 'folder' }));
                    if (shortId)
                        return { path: `d/${encodeSegment(shortId)}`, params };
                }
            }
            if (pathname.startsWith('/app/')) {
                const rest = pathname.slice('/app/'.length);
                const first = rest.split('/')[0];
                if (APP_PAGE_PREFIXES.has(first))
                    return { path: rest, params };
            }
            const first = pathname.slice(1).split('/')[0];
            if (ROOT_PAGE_PREFIXES.has(first))
                return { path: pathname.slice(1), params };
            return { path: `page${pathname}`, params };
        }
        default:
            return null;
    }
}

function encodeOverlayCore(overlay) {
    const params = [];
    switch (overlay.kind) {
        case 'search':
            if (overlay.query) params.push(['q', encodeVal(overlay.query)]);
            return { path: 'search', params };
        case 'graph':
            if (overlay.query) params.push(['q', encodeVal(overlay.query)]);
            if (overlay.kinds) params.push(['kinds', encodeList(overlay.kinds)]);
            if (overlay.edges) params.push(['edges', encodeList(overlay.edges)]);
            if (overlay.period) params.push(['period', encodeVal(overlay.period)]);
            if (overlay.node) params.push(['node', encodeVal(overlay.node)]);
            if (overlay.pin) params.push(['pin', encodeList(overlay.pin)]);
            if (overlay.cam) params.push(['cam', formatCam(overlay.cam)]);
            if (overlay.folder) params.push(['folder', encodeVal(overlay.folder)]);
            if (overlay.depth !== undefined) params.push(['depth', String(overlay.depth)]);
            return { path: overlay.section ? `graph/${encodeSegments(overlay.section)}` : 'graph', params };
        case 'connections': {
            if (!overlay.route)
                return { path: 'connections', params };
            const qAt = overlay.route.indexOf('?');
            const pathname = qAt >= 0 ? overlay.route.slice(0, qAt) : overlay.route;
            const qs = qAt >= 0 ? overlay.route.slice(qAt + 1) : '';
            for (const [k, rawV] of parseQueryEntries(qs))
                if (!CHROME_KEYS.has(k))
                    params.push([k, encodeVal(safeDecode(rawV))]);
            const rest = pathname.startsWith('/app/connections/') ? pathname.slice('/app/connections/'.length) : '';
            return { path: rest ? `connections/${rest}` : 'connections', params };
        }
        case 'edit-requests':
            if (overlay.id) params.push(['id', encodeVal(overlay.id)]);
            return { path: 'edit-requests', params };
        case 'palette':
            if (overlay.mode === 'commands') params.push(['mode', 'commands']);
            if (overlay.query) params.push(['q', encodeVal(overlay.query)]);
            return { path: 'palette', params };
        case 'welcome':
            return { path: 'welcome', params };
        case 'downloads':
            return { path: 'downloads', params };
        default:
            return null;
    }
}

function appendChromeParams(params, chrome, view = null) {
    if (chrome.dock) params.push(['dock', encodeVal(chrome.dock)]);
    if (chrome.right) params.push(['right', encodeVal(shortenRightForView(chrome.right, view))]);
    if (chrome.cinema) params.push(['cinema', '1']);
    if (chrome.zoom) params.push(['zoom', '1']);
    if (chrome.org) params.push(['org', encodeVal(chrome.org)]);
}

/**
 * Encode a workbench state into a concise URL hash string (`""` for default blank home with default chrome).
 * Pass `{ includeBg: true }` (or `state.includeBg = true`) to embed the background view in `&bg=…` when an overlay is open.
 * Pass `{ shorten: (address) => shortId | null }` to emit compact `#f/<id>` / `#d/<id>` hashes for file and folder addresses.
 */
export function encodeUrlState(state, opts = {}) {
    const norm = normalizeUrlState(state);
    const includeBg = Boolean(opts?.includeBg ?? state?.includeBg);
    let core = null;
    if (norm.overlay) {
        core = encodeOverlayCore(norm.overlay);
        if (includeBg && norm.view) {
            const bgCore = encodeViewCore(norm.view, opts);
            if (bgCore) {
                const bgHash = bgCore.path + formatQuery(bgCore.params);
                core.params.push(['bg', encodeVal(bgHash)]);
            }
        }
    }
    else if (norm.view) {
        core = encodeViewCore(norm.view, opts);
    }
    const params = core ? core.params : [];
    appendChromeParams(params, norm.chrome, norm.view);
    if (!core)
        return params.length ? `#${formatQuery(params)}` : '';
    return `#${core.path}${formatQuery(params)}`;
}

/** Canonical hash string for `state` (alias of `encodeUrlState`). */
export function urlHashForState(state, opts) {
    return encodeUrlState(state, opts);
}

/** Canonical normalized equality: true when two states encode to the same URL hash. */
export function urlStateEqual(a, b, opts) {
    return encodeUrlState(a, opts) === encodeUrlState(b, opts);
}

function decodeChrome(entries) {
    const chrome = {};
    const dock = normalizeStr(getParam(entries, 'dock'));
    if (dock && dock !== 'nav' && dock !== 'closed')
        chrome.dock = dock;
    const right = normalizeStr(getParam(entries, 'right'));
    if (right && right !== 'closed')
        chrome.right = right;
    const cinema = getParam(entries, 'cinema');
    if (cinema === '1' || cinema === 'true')
        chrome.cinema = true;
    const zoom = getParam(entries, 'zoom');
    if (zoom === '1' || zoom === 'true')
        chrome.zoom = true;
    const org = normalizeStr(getParam(entries, 'org'));
    if (org)
        chrome.org = org;
    return chrome;
}

function remainingQueryString(entries) {
    const kept = entries.filter(([k]) => !CHROME_KEYS.has(k));
    if (!kept.length)
        return '';
    return kept.map(([k, rawV]) => `${encodeURIComponent(k)}=${encodeVal(safeDecode(rawV))}`).join('&');
}

function decodeRoute(pathPart, entries, allowBg, opts = {}) {
    const slash = pathPart.indexOf('/');
    const head = slash < 0 ? pathPart : pathPart.slice(0, slash);
    const tail = slash < 0 ? '' : pathPart.slice(slash + 1).replace(/\/+$/, '');
    const resolve = typeof opts?.resolve === 'function' ? opts.resolve : null;

    // Overlays
    if (head === 'search' && !tail) {
        const query = normalizeStr(getParam(entries, 'q'));
        return { overlay: query ? { kind: 'search', query } : { kind: 'search' }, view: null };
    }
    if (head === 'graph') {
        const overlay = { kind: 'graph' };
        const section = tail ? decodeSegments(tail) : undefined;
        if (section) overlay.section = section;
        const query = normalizeStr(getParam(entries, 'q'));
        if (query) overlay.query = query;
        const kinds = getListParam(entries, 'kinds');
        if (kinds) overlay.kinds = kinds;
        const edges = getListParam(entries, 'edges');
        if (edges) overlay.edges = edges;
        const period = normalizeStr(getParam(entries, 'period'));
        if (period) overlay.period = period;
        const node = normalizeStr(getParam(entries, 'node'));
        if (node) overlay.node = node;
        const pin = getListParam(entries, 'pin');
        if (pin) overlay.pin = pin;
        const cam = normalizeCam(getParam(entries, 'cam'));
        if (cam) overlay.cam = cam;
        const folder = normalizeStr(getParam(entries, 'folder'));
        if (folder) overlay.folder = folder;
        const depth = normalizeInt(getParam(entries, 'depth'), 0);
        if (depth !== undefined) overlay.depth = depth;
        return { overlay, view: null };
    }
    if (head === 'connections') {
        const qs = remainingQueryString(entries);
        const pathname = tail ? `/app/connections/${tail}` : '/app/connections';
        const route = pathname === '/app/connections' && !qs ? undefined : (qs ? `${pathname}?${qs}` : pathname);
        return { overlay: route ? { kind: 'connections', route } : { kind: 'connections' }, view: null };
    }
    if (head === 'edit-requests' && !tail) {
        const id = normalizeStr(getParam(entries, 'id'));
        return { overlay: id ? { kind: 'edit-requests', id } : { kind: 'edit-requests' }, view: null };
    }
    if (head === 'palette' && !tail) {
        const overlay = { kind: 'palette' };
        if (getParam(entries, 'mode') === 'commands')
            overlay.mode = 'commands';
        const query = normalizeStr(getParam(entries, 'q'));
        if (query) overlay.query = query;
        return { overlay, view: null };
    }
    if ((head === 'welcome' || head === 'downloads') && !tail) {
        return { overlay: { kind: head }, view: null };
    }

    // Views
    if (head === 'home' && tail && !tail.includes('/')) {
        const app = normalizeStr(safeDecode(tail));
        return app ? { overlay: null, view: { kind: 'home', app } } : null;
    }
    if (head === 'file' && !tail) {
        const path = normalizeStr(getParam(entries, 'path'));
        if (!path)
            return null;
        const view = { kind: 'file', path };
        const editor = normalizeStr(getParam(entries, 'editor'));
        if (editor) view.editor = editor;
        const line = normalizeInt(getParam(entries, 'line'), 1);
        if (line !== undefined) view.line = line;
        const g = getParam(entries, 'graph');
        if (g === '1' || g === 'true') view.asGraph = true;
        return { overlay: null, view };
    }
    if (head === 'f' && tail && !tail.includes('/')) {
        const refId = normalizeRefId(safeDecode(tail));
        if (!refId)
            return null;
        const resolved = resolve ? normalizeStr(resolve(refId, { kind: 'file' })) : undefined;
        const view = resolved ? { kind: 'file', path: resolved } : { kind: 'file', refId };
        const editor = normalizeStr(getParam(entries, 'editor'));
        if (editor) view.editor = editor;
        const line = normalizeInt(getParam(entries, 'line'), 1);
        if (line !== undefined) view.line = line;
        const g = getParam(entries, 'graph');
        if (g === '1' || g === 'true') view.asGraph = true;
        return { overlay: null, view };
    }
    if (head === 'd' && tail && !tail.includes('/')) {
        const refId = normalizeRefId(safeDecode(tail));
        if (!refId)
            return null;
        const qs = remainingQueryString(entries);
        const resolved = resolve ? normalizeStr(resolve(refId, { kind: 'folder' })) : undefined;
        if (resolved) {
            if (resolved.startsWith('/')) {
                const route = normalizePageRoute(qs ? `${resolved}?${qs}` : resolved);
                return route ? { overlay: null, view: { kind: 'page', route } } : null;
            }
            if (isAddress(resolved)) {
                const page = filesPageOfAddress(resolved);
                if (page)
                    return { overlay: null, view: { kind: 'page', route: qs ? `${page}?${qs}` : page } };
            }
            return { overlay: null, view: { kind: 'folder', path: resolved } };
        }
        return { overlay: null, view: { kind: 'folder', refId } };
    }
    if (head === 'view' && (tail === 'graph' || tail === 'map')) {
        const view = { kind: 'view', of: tail };
        const query = normalizeStr(getParam(entries, 'q'));
        if (query) view.query = query;
        const kinds = getListParam(entries, 'kinds');
        if (kinds) view.kinds = kinds;
        const folder = normalizeStr(getParam(entries, 'folder'));
        if (folder) view.folder = folder;
        const edges = getListParam(entries, 'edges');
        if (edges) view.edges = edges;
        const period = normalizeStr(getParam(entries, 'period'));
        if (period) view.period = period;
        const node = normalizeStr(getParam(entries, 'node'));
        if (node) view.node = node;
        const depth = normalizeInt(getParam(entries, 'depth'), 0);
        if (depth !== undefined) view.depth = depth;
        const pin = getListParam(entries, 'pin');
        if (pin) view.pin = pin;
        const cam = normalizeCam(getParam(entries, 'cam'));
        if (cam) view.cam = cam;
        const color = normalizeStr(getParam(entries, 'color'));
        if (color) view.color = color;
        return { overlay: null, view };
    }
    if (head === 'world' && !tail) {
        const world = normalizeStr(getParam(entries, 'id'));
        if (!world)
            return null;
        const view = { kind: 'world', world };
        const domain = normalizeStr(getParam(entries, 'domain'));
        if (domain) view.domain = domain;
        const selected = normalizeStr(getParam(entries, 'unit'));
        if (selected) view.selected = selected;
        const run = normalizeStr(getParam(entries, 'run'));
        if (run) view.run = run;
        return { overlay: null, view };
    }
    if (head === 'simulator' && !tail) {
        const view = { kind: 'simulator' };
        const world = normalizeStr(getParam(entries, 'world'));
        if (world) view.world = world;
        const domain = normalizeStr(getParam(entries, 'domain'));
        if (domain) view.domain = domain;
        const run = normalizeStr(getParam(entries, 'run'));
        if (run) view.run = run;
        const selected = normalizeStr(getParam(entries, 'unit'));
        if (selected) view.selected = selected;
        return { overlay: null, view };
    }
    if (head === 'devices' && !tail) {
        const view = { kind: 'devices' };
        const selected = normalizeStr(getParam(entries, 'unit'));
        if (selected) view.selected = selected;
        const channel = normalizeStr(getParam(entries, 'channel'));
        if (channel) view.channel = channel;
        const domain = normalizeStr(getParam(entries, 'domain'));
        if (domain && domain !== 'all') view.domain = domain;
        const definition = normalizeStr(getParam(entries, 'definition'));
        if (definition && definition !== 'all') view.definition = definition;
        const worldKind = normalizeStr(getParam(entries, 'worldKind'));
        if (worldKind && worldKind !== 'all') view.worldKind = worldKind;
        const host = normalizeStr(getParam(entries, 'host'));
        if (host && host !== 'all') view.host = host;
        const hosts = getParam(entries, 'hosts');
        if (hosts === '1' || hosts === 'true') view.hosts = true;
        const route = normalizeStr(getParam(entries, 'route'));
        if (route) view.route = route;
        return { overlay: null, view };
    }
    if (head === 'settings') {
        const section = tail ? decodeSegments(tail) : undefined;
        return { overlay: null, view: section ? { kind: 'settings', section } : { kind: 'settings' } };
    }
    if (head === 'wiring' && !tail) {
        const world = normalizeStr(getParam(entries, 'world'));
        return { overlay: null, view: world ? { kind: 'wiring', world } : { kind: 'wiring' } };
    }
    if ((head === 'workflows' || head === 'computer' || head === 'postal' || head === 'questions' || head === 'share-links') && !tail) {
        return { overlay: null, view: { kind: head } };
    }
    if (head === 'shortcuts' && !tail) {
        return { overlay: null, view: { kind: 'keybindings' } };
    }
    if (head === 'terminal' && !tail) {
        const view = { kind: 'terminal' };
        const session = normalizeStr(getParam(entries, 'session'));
        if (session) view.session = session;
        const host = normalizeStr(getParam(entries, 'host'));
        if (host) view.host = host;
        return { overlay: null, view };
    }

    // Page apps
    if (APP_PAGE_PREFIXES.has(head)) {
        const pathname = `/app/${tail ? `${head}/${tail}` : head}`;
        const qs = remainingQueryString(entries);
        return { overlay: null, view: { kind: 'page', route: qs ? `${pathname}?${qs}` : pathname } };
    }
    if (ROOT_PAGE_PREFIXES.has(head)) {
        const pathname = `/${tail ? `${head}/${tail}` : head}`;
        const qs = remainingQueryString(entries);
        return { overlay: null, view: { kind: 'page', route: qs ? `${pathname}?${qs}` : pathname } };
    }
    if (head === 'page' && tail) {
        const pathname = `/${tail}`;
        const qs = remainingQueryString(entries);
        return { overlay: null, view: { kind: 'page', route: qs ? `${pathname}?${qs}` : pathname } };
    }

    return null;
}

/**
 * Decode a URL hash (`#…`) into a normalized `{ overlay, view, chrome }` object,
 * or `null` for an empty, pairing, or unrecognized hash.
 * Pass `{ resolve: (id, meta) => addressOrRoute | null }` to expand `#f/<id>` and `#d/<id>` short refs.
 */
export function decodeUrlState(hash, opts = {}) {
    if (typeof hash !== 'string')
        return null;
    const trimmed = hash.trim();
    if (!trimmed || trimmed === '#')
        return null;
    if (isPairingHash(trimmed))
        return null;
    const raw = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
    if (!raw)
        return null;
    const qAt = raw.indexOf('?');
    const pathPart = (qAt < 0 ? raw : raw.slice(0, qAt)).replace(/^\/+|\/+$/g, '');
    const qs = qAt < 0 ? '' : raw.slice(qAt + 1);
    const entries = parseQueryEntries(qs);
    const chrome = decodeChrome(entries);

    if (!pathPart) {
        return Object.keys(chrome).length ? { overlay: null, view: null, chrome } : null;
    }

    const decoded = decodeRoute(pathPart, entries, true, opts);
    if (!decoded)
        return null;

    if (decoded.overlay) {
        const bg = normalizeStr(getParam(entries, 'bg'));
        if (bg) {
            const bgParsed = decodeUrlState(`#${bg}`, opts);
            if (bgParsed?.view)
                decoded.view = bgParsed.view;
        }
    }

    if (chrome.right && decoded.view)
        chrome.right = expandRightForView(chrome.right, decoded.view);

    return { overlay: decoded.overlay, view: decoded.view, chrome };
}

/**
 * Resolve any short `refId` on a decoded URL state via `resolve(id, meta)` and expand shortened
 * file-scoped `chrome.right` panel keys once the file's full address is known.
 */
export function resolveUrlState(state, resolve) {
    if (!state || typeof state !== 'object')
        return state;
    let view = state.view ?? null;
    if (view && typeof resolve === 'function') {
        if (view.kind === 'file' && !view.path && view.refId) {
            const resolved = normalizeStr(resolve(view.refId, { kind: 'file' }));
            if (resolved) {
                const { refId: _dropped, ...rest } = view;
                view = { ...rest, kind: 'file', path: resolved };
            }
        }
        else if (view.kind === 'folder' && !view.path && view.refId) {
            const resolved = normalizeStr(resolve(view.refId, { kind: 'folder' }));
            if (resolved) {
                if (resolved.startsWith('/')) {
                    const route = normalizePageRoute(resolved);
                    if (route)
                        view = { kind: 'page', route };
                }
                else if (isAddress(resolved)) {
                    const page = filesPageOfAddress(resolved);
                    view = page ? { kind: 'page', route: page } : { kind: 'folder', path: resolved };
                }
                else {
                    view = { kind: 'folder', path: resolved };
                }
            }
        }
    }
    const chrome = state.chrome ? { ...state.chrome } : {};
    if (chrome.right && view)
        chrome.right = expandRightForView(chrome.right, view);
    return { overlay: state.overlay ?? null, view, chrome };
}

function titleCase(s) {
    const words = String(s ?? '').replace(/[-_]+/g, ' ').trim();
    if (!words)
        return '';
    if (words.toLowerCase() === '3d')
        return '3D';
    if (words.toLowerCase() === 'eda')
        return 'EDA';
    if (words.toLowerCase() === 'pdf')
        return 'PDF';
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function baseName(p) {
    const clean = String(p ?? '').replace(/\/+$/, '');
    const cut = clean.lastIndexOf('/');
    return cut >= 0 ? clean.slice(cut + 1) : clean;
}

/** Human-readable `document.title` for a workbench URL state (e.g. `Search — CommandAGI`). */
export function describeUrlState(state) {
    const norm = normalizeUrlState(state);
    const suffix = 'CommandAGI';
    const part = (label) => (label ? `${label} — ${suffix}` : suffix);
    if (norm.overlay) {
        const o = norm.overlay;
        switch (o.kind) {
            case 'search': return part(o.query ? `Search: ${o.query}` : 'Search');
            case 'graph': return part(o.section ? `Graph · ${titleCase(o.section)}` : 'Graph');
            case 'connections': return part('Connections');
            case 'edit-requests': return part('Edit requests');
            case 'palette': return part(o.mode === 'commands' ? 'Commands' : 'Quick open');
            case 'welcome': return part('Welcome');
            case 'downloads': return part('Downloads');
        }
    }
    if (norm.view) {
        const v = norm.view;
        switch (v.kind) {
            case 'home': return part(titleCase(v.app));
            case 'file': return part(baseName(v.path) || 'File');
            case 'folder': return part(baseName(v.path) || 'Files');
            case 'view': return part(v.of === 'map' ? 'Map' : 'Graph');
            case 'world': return part(baseName(v.world) || 'World');
            case 'simulator': return part('Simulator');
            case 'devices': return part('Devices');
            case 'settings': return part(v.section ? `Settings · ${titleCase(v.section.split('/')[0])}` : 'Settings');
            case 'wiring': return part('Wiring');
            case 'workflows': return part('Workflows');
            case 'computer': return part('Computer');
            case 'postal': return part('Postal');
            case 'questions': return part('Questions');
            case 'share-links': return part('Share links');
            case 'keybindings': return part('Shortcuts');
            case 'terminal': return part('Terminal');
            case 'page': {
                const segs = v.route.split('?')[0].split('/').filter(Boolean);
                const head = segs[0] === 'app' ? segs[1] : segs[0];
                return part(titleCase(head || 'Page'));
            }
        }
    }
    return suffix;
}
