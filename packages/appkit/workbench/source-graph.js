/** Graph pages of a browser/host source, through the same listing/read permissions as its file explorer.
 * A cursor owns only the remaining walk, never file bytes; restarting a read rechecks every source permission.
 * `codeReaders` → the code grammar's readers ({ elements, imports }) or null: the shell's caller passes apps.js
 * loadCodeReaders, because the grammar (sucrase) is bundled with the apps, not in the shell's trees. */
import { address, isAddress } from '../../domain/world/addresses.js';
import { edgesOf, saysEdges, isEntityId, edgeFamily, researchProfileOf, MAX_FILE_EDGES } from '../../domain/world/artifact-graph.js';

export function createSourceGraph({ kindOf = () => null, pageEntries = 200, maxReadBytes = 4 * 1024 * 1024,
    codeReaders = async () => null } = {}) {
    let walk = null, sequence = 0;
    const pathOf = entry => String(entry.path ?? entry.id ?? entry.name ?? '').replace(/^\/+|\/+$/g, '');
    const inFolder = (path, folder) => !folder || path === folder || path.startsWith(folder + '/');
    return async function load({ source, query }, { after = null, signal } = {}) {
        const check = () => signal?.throwIfAborted();
        check();
        const folder = query.get('folder') ?? '', binding = source.id + '\n' + query;
        if (!after) walk = { binding, dirs: [folder], dirIdx: 0, entries: [], entryIdx: 0, listings: new Map(), listingIndex: new Map(), cursor: null, seen: new Set(), metadata: new Map(), pending: 0 };
        if (!walk || walk.binding !== binding || after && after !== walk.cursor) throw Error('invalid_source_graph_cursor');
        const current = walk;
        const listing = async dir => {
            if (!current.listings.has(dir)) {
                const entries = await source.list(dir, { fresh: true });
                check();
                current.listings.set(dir, entries);
                const byPath = new Map();
                for (let i = 0; i < entries.length; i++) byPath.set(pathOf(entries[i]), entries[i]);
                current.listingIndex.set(dir, byPath);
            }
            return current.listings.get(dir);
        };
        const nodeOf = entry => {
            const path = pathOf(entry), id = address(source.id, path);
            return { id, address: id, path, fileId: entry.kind === 'directory' ? null : id, type: entry.type ?? kindOf(path) ?? 'other',
                name: entry.name ?? path.split('/').pop(), title: entry.title ?? '', folder: entry.kind === 'directory', missing: false };
        };
        const nodes = new Map(), edges = [], kinds = new Map(), edgeKinds = new Map(), periods = new Map();
        const wanted = new Set((query.get('kinds') ?? '').split(',').filter(Boolean));
        const wantedEdges = new Set((query.get('edges') ?? '').split(',').filter(Boolean));
        const period = query.get('period');
        const asked = n => !wanted.size || n.entity || wanted.has(n.type);
        const endpoint = async id => {
            if (isEntityId(id)) return { id, entity: true, name: id, type: 'entity' };
            let path = id;
            if (isAddress(id)) {
                const base = address(source.id) + (source.id.endsWith('://') ? '' : '/');
                if (!id.startsWith(base)) return null; // Another source has its own permission boundary.
                path = id.slice(base.length);
            }
            path = String(path).replace(/\/$/, '');
            const parent = path.split('/').slice(0, -1).join('/');
            try { await listing(parent); }
            catch (error) { if ([401, 403, 404].includes(error?.status) || error?.name === 'NotAllowedError') return null; throw error; }
            const entry = current.listingIndex.get(parent)?.get(path);
            return entry ? current.metadata.get(path) ?? nodeOf(entry) : { id: address(source.id, path), address: address(source.id, path), path,
                name: path.split('/').pop(), type: kindOf(path) ?? 'other', missing: true, folder: false, fileId: null };
        };
        let examined = 0, files = 0, pending = 0, clipped = false;
        while (examined < pageEntries && (current.entryIdx < current.entries.length || current.dirIdx < current.dirs.length)) {
            check();
            if (current.entryIdx >= current.entries.length) {
                const dir = current.dirs[current.dirIdx++];
                if (current.seen.has(dir)) continue;
                current.seen.add(dir);
                try { current.entries = await listing(dir); current.entryIdx = 0; }
                catch (error) {
                    if (dir === folder || !([401, 403].includes(error?.status) || error?.code === 'EACCES' || error?.name === 'NotAllowedError')) throw error;
                    current.entries = []; current.entryIdx = 0; // A listed directory may contain files this source does not grant.
                }
                if (!current.entries.length) examined++;
                continue;
            }
            const entry = current.entries[current.entryIdx++], path = pathOf(entry); examined++;
            if (!path || !inFolder(path, folder)) continue;
            if (entry.kind === 'directory') { current.dirs.push(path); continue; }
            files++;
            let node = nodeOf(entry), extracted = [];
            if (saysEdges(path)) {
                if (Number(entry.size) > maxReadBytes) pending++;
                else {
                    const file = await source.read(path); check();
                    if (file.bytes.byteLength > maxReadBytes) pending++;
                    else {
                        const text = new TextDecoder().decode(file.bytes);
                        const profile = researchProfileOf(path, text);
                        if (profile) node = { ...node, type: profile.kind, title: profile.name };
                        const code = /\.(?:[cm]?[jt]sx?)$/i.test(path) ? await codeReaders() : null;
                        check(); extracted = edgesOf({ path }, text, { home: source.id, code });
                        clipped ||= extracted.length >= MAX_FILE_EDGES;
                    }
                }
            }
            current.metadata.set(path, node);
            kinds.set(node.type, (kinds.get(node.type) ?? 0) + 1);
            if (asked(node)) nodes.set(node.id, node);
            for (const edge of extracted) {
                const from = edge.from === path ? node : await endpoint(edge.from);
                const to = edge.to === path ? node : await endpoint(edge.to);
                check();
                if (!from || !to || !asked(from) || !asked(to)) continue;
                edgeKinds.set(edge.kind, (edgeKinds.get(edge.kind) ?? 0) + 1);
                if (edge.period) periods.set(edge.period, (periods.get(edge.period) ?? 0) + 1);
                if (wantedEdges.size && !wantedEdges.has(edge.kind) && !wantedEdges.has(edgeFamily(edge.kind))) continue;
                if (period && edge.period && edge.period !== period) continue;
                nodes.set(from.id, from); nodes.set(to.id, to);
                edges.push({ ...edge, from: from.id, to: to.id, file: node.id });
            }
        }
        check();
        current.pending += pending;
        const next = current.entryIdx < current.entries.length || current.dirIdx < current.dirs.length ? `source:${++sequence}` : null;
        current.cursor = next;
        return { nodes: [...nodes.values()], edges, kinds: [...kinds].map(([kind, count]) => ({ kind, count })), total: edges.length,
            edgeKinds: [...edgeKinds].map(([kind, count]) => ({ kind, count })), periods: [...periods].map(([period, count]) => ({ period, count })),
            next, pending, truncated: clipped, coverage: { files, examined, owners: 1, complete: !next && !current.pending && !clipped } };
    };
}
