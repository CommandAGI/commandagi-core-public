/** A graph pane's authoritative live read. One owner per mounted pane; nothing survives a failed access read.
 * Pages are deduplicated by address, refreshes begin at the first page, and stale/aborted requests cannot repaint. */
import { l10n } from './i18n.js';

export function createLiveGraph({ load, changed = () => {}, active = () => true, watch = null,
    window: events = globalThis.window, document: doc = globalThis.document,
    setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t),
    interval = 15000, debounce = 350, timeout = 30000, maxNodes = 5000, maxEdges = 20000, maxFiles = 5000 } = {}) {
    let running = false, disposed = false, query = null, generation = 0, flight = null, controller = null;
    let timer = null, invalidation = null, deadline = null, stopWatch = null, dirty = false;
    let nodeBudget = maxNodes, edgeBudget = maxEdges, fileBudget = maxFiles;
    let version = 0;
    // Incremental O(page) accumulators reset on first page / forget so streaming never goes O(P * (N + E)).
    let nodeMap = new Map(), edgeMap = new Map(), kindMap = new Map(), edgeKindMap = new Map(), periodMap = new Map();
    const resetMaps = () => {
        nodeMap = new Map(); edgeMap = new Map(); kindMap = new Map(); edgeKindMap = new Map(); periodMap = new Map();
    };
    const blank = () => ({ status: 'loading', version: ++version, nodes: [], edges: [], kinds: [], edgeKinds: [], periods: [], total: 0,
        cap: null, truncated: false, clipped: false, next: null, coverage: { files: 0, examined: 0, owners: 0, complete: false }, pending: 0, refreshing: false, error: null });
    let data = blank();
    const visible = () => running && !disposed && !doc?.hidden && active();
    const notify = () => { if (running && !disposed) changed(); };
    const clear = key => { if (key !== null) clearTimer(key); };
    const unwatch = () => { stopWatch?.(); stopWatch = null; };
    const cancel = () => {
        generation++;
        controller?.abort(); controller = null; flight = null;
        clear(deadline); deadline = null;
    };
    const forget = () => { resetMaps(); data = blank(); notify(); };
    const listen = () => {
        if (!stopWatch && visible() && watch) stopWatch = watch(invalidate) ?? (() => {});
    };
    const schedule = delay => {
        clear(timer); timer = null;
        if (running && !disposed && !doc?.hidden) timer = setTimer(() => { timer = null; if (visible()) void refresh(); else { unwatch(); schedule(interval); } }, delay);
    };
    const edgeKey = e => `${e.from}\0${e.to}\0${e.kind}\0${e.file ?? ''}\0${e.key ?? ''}\0${e.period ?? ''}\0${e.metric ?? ''}\0${e.measure ?? ''}\0${e.reporter ?? ''}\0${typeof e.dimensions === 'object' && e.dimensions ? JSON.stringify(e.dimensions) : (e.dimensions ?? '')}`;
    const addCounts = (map, rows, key) => {
        if (!rows) return;
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i], k = r[key];
            map.set(k, (map.get(k) ?? 0) + Number(r.count || 0));
        }
    };
    const mapToRows = (map, key) => {
        const out = [];
        for (const [k, count] of map) out.push({ [key]: k, count });
        return out;
    };
    const merge = (page, first) => {
        if (first) resetMaps();
        const prev = first ? blank() : data;
        // A file's address, including its owner/source, is its identity across pages.
        const canonical = n => !n.entity && /^[a-z]+:\/\//.test(n.address ?? '') ? n.address : n.id;
        const rawNodes = page.nodes ?? [];
        const rawEdges = page.edges ?? [];
        const aliases = new Map();
        for (let i = 0; i < rawNodes.length; i++) {
            const n = rawNodes[i], c = canonical(n);
            aliases.set(n.id, aliases.has(n.id) && aliases.get(n.id) !== c ? null : c);
        }
        for (let i = 0; i < rawNodes.length; i++) {
            const n = rawNodes[i], id = canonical(n);
            nodeMap.set(id, id === n.id ? n : { ...n, id });
        }
        const addedEdges = [];
        for (let i = 0; i < rawEdges.length; i++) {
            const e = rawEdges[i];
            const af = aliases.get(e.from), at = aliases.get(e.to);
            if (af === null || at === null) continue;
            const norm = (af !== undefined && af !== e.from) || (at !== undefined && at !== e.to)
                ? { ...e, from: af ?? e.from, to: at ?? e.to }
                : e;
            const k = edgeKey(norm);
            const had = edgeMap.has(k);
            edgeMap.set(k, norm);
            if (!had) addedEdges.push(norm);
        }
        addCounts(kindMap, page.kinds, 'kind');
        if (page.edgeKinds != null) {
            addCounts(edgeKindMap, page.edgeKinds, 'kind');
        } else {
            for (let i = 0; i < addedEdges.length; i++) {
                const k = addedEdges[i].kind;
                edgeKindMap.set(k, (edgeKindMap.get(k) ?? 0) + 1);
            }
        }
        if (page.periods != null) {
            addCounts(periodMap, page.periods, 'period');
        } else {
            for (let i = 0; i < addedEdges.length; i++) {
                const p = addedEdges[i].period;
                if (p) periodMap.set(p, (periodMap.get(p) ?? 0) + 1);
            }
        }
        const nodes = [...nodeMap.values()];
        const edges = [...edgeMap.values()];
        let pageFileCount = page.coverage?.files;
        if (pageFileCount == null) {
            pageFileCount = 0;
            for (let i = 0; i < rawNodes.length; i++) if (rawNodes[i].fileId) pageFileCount++;
        }
        data = { status: 'ready', version: ++version, nodes, edges, kinds: mapToRows(kindMap, 'kind'),
            edgeKinds: mapToRows(edgeKindMap, 'kind'),
            periods: mapToRows(periodMap, 'period'), total: prev.total + Number(page.total || 0), cap: page.cap ?? prev.cap,
            truncated: false, clipped: prev.clipped || Boolean(page.truncated && !page.next), next: typeof page.next === 'string' && page.next ? page.next : null,
            coverage: { files: prev.coverage.files + Number(pageFileCount),
                examined: prev.coverage.examined + Number(page.coverage?.examined ?? page.coverage?.files ?? 0),
                owners: prev.coverage.owners + Number(page.coverage?.owners ?? 0), complete: page.coverage?.complete !== false && !page.next },
            pending: prev.pending + Number(page.pending || 0), refreshing: true, error: null };
        data.truncated = data.clipped || Boolean(data.next) || !data.coverage.complete;
        notify();
    };
    async function run(first) {
        if (!visible() || !query) return;
        if (flight) { dirty = true; return flight; }
        clear(timer); timer = null; listen();
        const ticket = generation, requested = query;
        const abort = controller = new AbortController();
        const seen = new Set();
        data = { ...data, status: data.nodes.length ? 'ready' : 'loading', refreshing: true, error: null };
        flight = Promise.resolve().then(async () => {
            let after = first ? null : data.next, initial = first;
            do {
                clear(deadline);
                deadline = setTimer(() => abort.abort(Error(l10n('workbench.ui.graph-timeout', 'The graph refresh timed out.'))), timeout);
                // Local/browser filesystem reads may not accept AbortSignal. The pane still expires them promptly.
                let rejectAbort;
                const cancelled = new Promise((_resolve, reject) => {
                    rejectAbort = () => reject(abort.signal.reason);
                    if (abort.signal.aborted) rejectAbort(); else abort.signal.addEventListener('abort', rejectAbort, { once: true });
                });
                let page;
                try { page = await Promise.race([load(requested.value, { after, signal: abort.signal }), cancelled]); }
                finally { abort.signal.removeEventListener('abort', rejectAbort); }
                clear(deadline); deadline = null;
                if (disposed || !running || generation !== ticket || abort.signal.aborted || !visible()) return;
                merge(page ?? {}, initial); initial = false;
                after = data.next;
                if (after && seen.has(after)) throw Error(l10n('workbench.ui.graph-pagination-failed', 'The graph could not load the next page.'));
                if (after) seen.add(after);
            } while (after && data.nodes.length < nodeBudget && data.edges.length < edgeBudget && data.coverage.files < fileBudget && data.coverage.examined < fileBudget);
        }).catch(error => {
            if (generation !== ticket || !running || disposed) return;
            // A failed refresh may be a revoked share or account. Clear the canvas, details and every count.
            data = { ...blank(), status: 'error', error: error?.message ?? String(error) };
        }).finally(() => {
            if (generation !== ticket || disposed) return;
            clear(deadline); deadline = null; flight = null; controller = null;
            data = { ...data, refreshing: false }; notify();
            const delay = dirty ? debounce : interval; dirty = false; schedule(delay);
        });
        notify();
        return flight;
    }
    function refresh({ clear: reset = false } = {}) {
        if (reset) { cancel(); forget(); }
        return run(true);
    }
    function invalidate() {
        if (!running || disposed) return;
        clear(invalidation);
        invalidation = setTimer(() => { invalidation = null; if (visible()) void refresh(); }, debounce);
    }
    const attention = () => {
        if (doc?.hidden) { clear(timer); timer = null; clear(invalidation); invalidation = null; unwatch(); cancel(); forget(); }
        else if (visible()) { listen(); void refresh({ clear: true }); }
    };
    return {
        read(key, value = key) {
            if (!query || query.key !== key) {
                cancel(); unwatch(); query = { key, value }; dirty = false;
                nodeBudget = maxNodes; edgeBudget = maxEdges; fileBudget = maxFiles; forget();
                if (visible()) { listen(); void refresh(); }
            }
            return data;
        },
        resume() {
            if (disposed) return;
            if (!running) {
                running = true; events?.addEventListener?.('focus', attention); doc?.addEventListener?.('visibilitychange', attention);
                listen(); if (visible()) void refresh(); else schedule(0);
            } else if (visible() && !flight && data.status === 'loading') { listen(); void refresh(); }
        },
        refresh, invalidate,
        loadMore() {
            if (!data.next || !visible()) return;
            nodeBudget = Math.max(nodeBudget, data.nodes.length) + maxNodes;
            edgeBudget = Math.max(edgeBudget, data.edges.length) + maxEdges;
            fileBudget = Math.max(fileBudget, data.coverage.files, data.coverage.examined) + maxFiles;
            return run(false);
        },
        suspend() {
            running = false; dirty = false; clear(timer); timer = null; clear(invalidation); invalidation = null;
            unwatch(); cancel(); data = blank();
            events?.removeEventListener?.('focus', attention); doc?.removeEventListener?.('visibilitychange', attention);
        },
        dispose() { this.suspend(); disposed = true; query = null; },
    };
}

/** A neighbourhood is evaluated after authorized pages merge, so its paths can cross page/owner boundaries. */
export function graphNeighborhood(data, { node, depth = 1, source = '', cap = 5000 } = {}) {
    const rooted = source ? `${source.endsWith('://') ? source : source.replace(/\/+$/, '') + '/'}${node}` : node;
    const seed = data.nodes.find(n => n.id === node || n.address === node) ?? data.nodes.find(n => n.id === rooted);
    if (!seed) return { ...data, nodes: [], edges: [] };
    const adjacency = new Map();
    for (const edge of data.edges) {
        if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
        if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
        adjacency.get(edge.from).push(edge.to); adjacency.get(edge.to).push(edge.from);
    }
    const reached = new Set([seed.id]);
    let frontier = [seed.id], clipped = false;
    for (let hop = 0; hop < Math.min(3, Math.max(1, depth)) && frontier.length; hop++) {
        const next = [];
        for (const id of frontier) for (const other of adjacency.get(id) ?? []) {
            if (reached.has(other)) continue;
            if (reached.size >= cap) { clipped = true; continue; }
            reached.add(other); next.push(other);
        }
        frontier = next;
    }
    return { ...data, nodes: data.nodes.filter(n => reached.has(n.id)),
        edges: data.edges.filter(e => reached.has(e.from) && reached.has(e.to)), truncated: data.truncated || clipped };
}
