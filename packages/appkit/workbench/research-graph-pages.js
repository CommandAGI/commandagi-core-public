/** One bounded dataset page at a time. An empty authorized page is not the end of the index. */
import { l10n } from './i18n.js';

/** Browse/search results have no claimed hop distance. Draw isolated entities too, without invented edges. */
export function layoutResearchPage(graph, focus, { maxNodes = 400 } = {}) {
    const ordered = [...graph.nodes].sort((a, b) => a.id === focus ? -1 : b.id === focus ? 1 : a.id.localeCompare(b.id));
    const nodes = ordered.slice(0, maxNodes).map((node, i) => {
        const angle = i * Math.PI * (3 - Math.sqrt(5)), radius = i ? 90 * Math.sqrt(i) : 0;
        return { ...node, order: null, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, h: 0 };
    });
    const kept = new Set(nodes.map(n => n.id));
    return { focus, nodes, edges: graph.edges.filter(e => kept.has(e.from) && kept.has(e.to)), rings: [], depth: 0, total: ordered.length, truncated: nodes.length < ordered.length };
}
export function createResearchGraphPages(source, path, { limit = 100, sourceCount = 1 } = {}) {
    const first = () => ({ cursors: Array(sourceCount).fill(null), active: Array(sourceCount).fill(true), group: 0 });
    let query = { mode: 'browse' }, position = first(), next = null, previous = [], generation = 0, controller = null;
    return {
        get next() { return sourceCount === 1 ? next?.cursors[0] ?? null : next; },
        get hasPrevious() { return previous.length > 0; },
        get query() { return { ...query }; },
        async load({ search, node, records, direction, refresh = false } = {}) {
            controller?.abort(); controller = new AbortController();
            const ticket = ++generation;
            if (search !== undefined || node !== undefined || records !== undefined) {
                query = records ? { mode: 'records', node: records } : node ? { mode: 'focus', node } : search?.trim() ? { mode: 'search', q: search.trim() } : { mode: 'browse' };
                position = first(); previous = [];
            } else if (direction === 'next' && next) { previous.push(position); position = next; }
            else if (direction === 'previous' && previous.length) position = previous.pop();
            else if (refresh) { position = first(); previous = []; }
            // Never retain a capability or labels from a failed or superseded read.
            next = null;
            const current = position, upcoming = structuredClone(current), nodes = new Map(), edges = new Map();
            let scanned = 0, requested = 0;
            // A large definition cannot create unbounded request fan-out. Rotate through every source on Next page.
            while (scanned < sourceCount && requested < 8) {
                const index = (current.group + scanned++) % sourceCount;
                if (!current.active[index]) continue;
                requested++;
                const after = current.cursors[index];
                const page = await source.graphPage(path, { ...query, limit, ...(sourceCount > 1 ? { sourceIndex: index } : {}), ...(after ? { after } : {}) }, { signal: controller.signal });
                if (ticket !== generation || controller.signal.aborted) return null;
                if (!Array.isArray(page.nodes) || !Array.isArray(page.edges)) throw Error(l10n('workbench.ui.graph-page-unreadable', 'The graph could not be read.'));
                if (page.next && page.next === after) throw Error(l10n('workbench.ui.graph-next-unreadable', 'The next graph page could not be read.'));
                for (const node of page.nodes) nodes.set(node.id, node);
                for (const edge of page.edges) edges.set(edge.id ?? JSON.stringify([edge.from, edge.to, edge.kind, edge.source]), edge);
                upcoming.cursors[index] = page.next ?? null; upcoming.active[index] = !!page.next;
            }
            upcoming.group = (current.group + scanned) % sourceCount;
            next = upcoming.active.some(Boolean) ? upcoming : null;
            return { nodes: [...nodes.values()], edges: [...edges.values()], problems: [], summaries: {}, truncated: !!next };
        },
        dispose() { generation++; controller?.abort(); next = null; previous = []; },
    };
}
