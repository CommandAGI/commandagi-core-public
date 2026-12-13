/* The folder graph: the `folder` source a `.graph.json` names (`{ "from": "folder" }`, docs/formats.md § graphs).
   Pure: no DOM, no network, no fs — the caller reads the files.

   A folder's ontology as plain files (docs/worlds-and-runs.md, docs/addresses.md): device definitions
   (`…/devices/<name>/definition.tsx`) with their channels, worlds placing units of them
   (`…/worlds/<name>/world.tsx`), designs placing units of them (`…/<name>/<name>.3d.tsx`; its runs are simulated),
   the `.3d.tsx` a world names as its model, and runs (`…/runs/<run>/run.json`, `members.jsonl`: who joined, units, people,
   agents) — anywhere in the folder and below. The folder is the graph file's own (or the one its `path` names). Every
   place that resolves a graph gives this one source from these same files: the workbench's graph explorer
   (`packages/appkit/workbench/editors/graph.js`), the local host's MCP (`graph_query`) and the API (`/graphs/query`).

   A node is named by its file: `device:<path>`, `world:<path>`, `design:<path>` (the definition's, world's or design's file), `run:<run folder>`,
   paths relative to the folder. A ref resolves against the file that holds it; one that leaves the folder or is an
   address names a node by that address, marked `unresolved`. This module invents nothing. A file that does not parse
   goes in `problems`; it is not dropped. This module runs no code: the caller gives a file in code as `value`, the
   document its run declared (the api worker runs it in its sandbox); a file in code given as `text` is a problem, but a
   design given as text is its node alone (its units are its run's). */
import { isAddress, isShipped } from './addresses.js';
import { codeFile } from './catalogs.js';
import { worldFileRef } from './streams.js';

const DEVICE = codeFile('(^|/)devices/[^/]+/definition'), WORLD = codeFile('(^|/)worlds/[^/]+/world'), RUN = /(^|\/)runs\/[^/]+\/(run\.json|members\.jsonl)$/;
/** A design in its own folder (`<name>/<name>.3d.tsx`, docs/next/dissolve-simulation-worlds.md decision 7); other 3D documents are not read. */
const DESIGN = /(^|\/)([^/]+)\/\2\.3d\.(?:[jt]sx|py|rs)$/i;
/** The files {@link buildFolderGraph} reads, by path relative to the folder (the caller reads only these). */
export function isFolderGraphFile(path) {
    return DEVICE.test(path) || WORLD.test(path) || DESIGN.test(path) || RUN.test(path);
}
/** A design's name and units from what its run declared: the SDK's graph (`3d.placements`) or the 3D document. */
function designOf(v) {
    if (!v || typeof v !== 'object') return { units: [] };
    const graph = v.nodes && typeof v.nodes === 'object';
    const units = graph ? v.nodes.placements?.inputs?.value : v.placements;
    return { name: graph ? v.meta?.name : v.name, units: Array.isArray(units) ? units : [] };
}

const parentDir = (path) => path.split('/').slice(0, -1).join('/');
/** A ref read in the file at `file` → a path in the folder, or the ref itself when it is an address or leaves the folder. */
function refIn(file, ref) {
    if (isAddress(ref)) return { key: ref, outside: true };
    const segs = parentDir(file).split('/').filter(Boolean);
    for (const s of ref.split('/')) {
        if (s === '..') { if (!segs.length) return { key: ref, outside: true }; segs.pop(); }
        else if (s && s !== '.') segs.push(s);
    }
    return { key: segs.join('/'), outside: false };
}
const ms = (iso) => { const t = typeof iso === 'string' ? Date.parse(iso) : typeof iso === 'number' ? iso : NaN; return Number.isFinite(t) ? t : undefined; };
const nameOf = (path) => path.split('/').slice(-2, -1)[0] ?? path;

/**
 * Builds the folder's graph from its files ({ path relative to the folder, text }): { nodes, edges, problems }. A node
 * is { id, kind, label, modality, sourceUrl?, ts?, unresolved? }; an edge { id, kind, family, from, to, label? };
 * a problem { path, error }.
 */
export function buildFolderGraph(files) {
    const nodes = new Map(), edges = new Map(), problems = [];
    const node = (n) => {
        const prev = nodes.get(n.id);
        // A resolved file replaces the placeholder a ref made for it; never the other way round.
        if (!prev || (prev.unresolved && !n.unresolved)) nodes.set(n.id, n);
        return n.id;
    };
    const edge = (from, to, kind, family, label) => {
        const id = `${kind}:${from}->${to}`;
        if (!edges.has(id)) edges.set(id, { id, kind, family, from, to, ...(label ? { label } : {}) });
    };
    const placeholder = (kind, modality, file, ref) => {
        const { key } = refIn(file, ref);
        return node({ id: `${kind}:${key}`, kind, label: isShipped(key) ? nameOf(key) : key, modality, unresolved: true });
    };
    const json = (f) => {
        if ('value' in f) {
            if (f.value && typeof f.value === 'object' && !Array.isArray(f.value)) return f.value;
            problems.push({ path: f.path, error: 'not a document' });
            return null;
        }
        if (!/\.json$/.test(f.path)) {
            problems.push({ path: f.path, error: 'a file in code: its run declares the document, and this reader was given its text' });
            return null;
        }
        try {
            const v = JSON.parse(f.text);
            if (v && typeof v === 'object' && !Array.isArray(v)) return v;
            problems.push({ path: f.path, error: 'not a JSON object' });
        } catch (e) { problems.push({ path: f.path, error: e instanceof Error ? e.message : String(e) }); }
        return null;
    };
    const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));

    for (const f of sorted) {
        if (!DEVICE.test(f.path)) continue;
        const d = json(f);
        if (!d) continue;
        const id = `device:${f.path}`, name = typeof d.name === 'string' && d.name ? d.name : nameOf(f.path);
        node({ id, kind: 'device', label: name, modality: 'abstract', sourceUrl: f.path });
        for (const c of Array.isArray(d.channels) ? d.channels : []) {
            if (!c || typeof c !== 'object' || typeof c.id !== 'string') continue;
            const cid = node({
                id: `channel:${f.path}#${c.id}`, kind: 'channel',
                label: `${c.id}${c.dir ? ` (${c.dir}${c.medium ? ` ${c.medium}` : ''})` : ''}`,
                modality: c.medium === 'video' ? 'visual' : c.medium === 'audio' ? 'auditory' : 'abstract',
            });
            edge(cid, id, 'channel-of', 'compositional');
        }
    }

    for (const f of sorted) {
        if (!WORLD.test(f.path)) continue;
        const w = json(f);
        if (!w) continue;
        const name = typeof w.name === 'string' && w.name ? w.name : nameOf(f.path);
        const wid = node({ id: `world:${f.path}`, kind: 'world', label: name, modality: 'spatial', sourceUrl: f.path });
        if (typeof w.from === 'string' && w.from) edge(wid, placeholder('world', 'spatial', f.path, w.from), 'derived-from', 'temporal');
        if (typeof w.model === 'string' && w.model) {
            const { key, outside } = refIn(f.path, w.model);
            edge(wid, node({ id: `file:${key}`, kind: 'document', label: key.split('/').pop(), modality: 'spatial', ...(outside ? { unresolved: true } : { sourceUrl: key }) }), 'modelled-by', 'grounding');
        }
        for (const u of Array.isArray(w.units) ? w.units : []) {
            if (!u || typeof u !== 'object' || typeof u.uid !== 'string') continue;
            const uid = node({ id: `unit:${f.path}#${u.uid}`, kind: 'unit', label: u.name ? `${u.name} (${u.uid})` : u.uid, modality: 'spatial' });
            edge(uid, wid, 'part-of', 'compositional');
            if (typeof u.device === 'string' && u.device) edge(uid, placeholder('device', 'abstract', f.path, u.device), 'instance-of', 'semantic');
        }
    }

    for (const f of sorted) {
        if (!DESIGN.test(f.path)) continue;
        const d = 'value' in f ? designOf(f.value) : { units: [] };
        const name = typeof d.name === 'string' && d.name ? d.name : nameOf(f.path);
        const did = node({ id: `design:${f.path}`, kind: 'design', label: `${name} · design`, modality: 'spatial', sourceUrl: f.path });
        for (const u of d.units) {
            if (!u || typeof u !== 'object' || typeof u.id !== 'string') continue;
            const uid = node({ id: `unit:${f.path}#${u.id}`, kind: 'unit', label: u.name ? `${u.name} (${u.id})` : u.id, modality: 'spatial' });
            edge(uid, did, 'part-of', 'compositional');
            if (typeof u.device === 'string' && u.device) edge(uid, placeholder('device', 'abstract', f.path, u.device), 'instance-of', 'semantic');
        }
    }

    const worldOfRun = new Map();
    for (const f of sorted) {
        if (!/(^|\/)runs\/[^/]+\/run\.json$/.test(f.path)) continue;
        const r = json(f);
        if (!r) continue;
        const folder = parentDir(f.path), started = ms(r.started);
        const rid = node({
            id: `run:${folder}`, kind: r.kind === 'thread' ? 'thread' : 'run',
            label: typeof r.title === 'string' && r.title ? r.title : nameOf(f.path),
            modality: 'temporal', sourceUrl: f.path, ...(started !== undefined ? { ts: started } : {}),
        });
        // A run names the file it is of by ref (`of`): a world (its units' streams are keyed by it), or any other file.
        if (worldFileRef(r.of)) {
            const wid = placeholder('world', 'spatial', f.path, r.of);
            worldOfRun.set(folder, wid.slice('world:'.length));
            edge(rid, wid, 'run-of', 'grounding');
        }
        else if (typeof r.of === 'string' && r.of && !refIn(f.path, r.of).outside && DESIGN.test(refIn(f.path, r.of).key)) {
            const { key } = refIn(f.path, r.of);
            worldOfRun.set(folder, key);
            edge(rid, nodes.has(`design:${key}`) ? `design:${key}` : placeholder('design', 'spatial', f.path, r.of), 'run-of', 'grounding');
        }
        else if (typeof r.of === 'string' && r.of) {
            const { key, outside } = refIn(f.path, r.of);
            edge(rid, node({ id: `file:${key}`, kind: 'document', label: key.split('/').pop(), modality: 'abstract', ...(outside ? { unresolved: true } : { sourceUrl: key }) }), 'run-of', 'grounding');
        }
        const from = r.from;
        if (from && typeof from.run === 'string' && from.run) {
            // `from.run` names the parent's run.json (or its folder): the node is the folder.
            const { key } = refIn(f.path, from.run), parent = key.replace(/\/run\.json$/, '');
            node({ id: `run:${parent}`, kind: 'run', label: nameOf(`${parent}/run.json`), modality: 'temporal', unresolved: true });
            edge(rid, `run:${parent}`, 'forked-from', 'temporal', typeof from.t === 'string' ? `t=${from.t}` : undefined);
        }
    }

    for (const f of sorted) {
        if (!/(^|\/)runs\/[^/]+\/members\.jsonl$/.test(f.path)) continue;
        const folder = parentDir(f.path), rid = `run:${folder}`;
        if (!nodes.has(rid)) node({ id: rid, kind: 'run', label: nameOf(f.path), modality: 'temporal', unresolved: true });
        const world = worldOfRun.get(folder);
        f.text.split('\n').forEach((line, i) => {
            if (!line.trim()) return;
            let rec;
            try { rec = JSON.parse(line); } catch { problems.push({ path: f.path, error: `line ${i + 1} is not JSON` }); return; }
            if (!rec || rec.event !== 'join') return;
            let mid = null;
            if (typeof rec.uid === 'string') {
                const id = `unit:${world ?? '?'}#${rec.uid}`;
                mid = nodes.has(id) ? id : node({ id, kind: 'unit', label: rec.uid, modality: 'spatial', unresolved: true });
            }
            else if (typeof rec.person === 'string') mid = node({ id: `person:${rec.person}`, kind: 'person', label: rec.person, modality: 'linguistic' });
            else if (typeof rec.agent === 'string') mid = node({ id: `agent:${rec.agent}`, kind: 'agent', label: rec.agent, modality: 'linguistic' });
            if (mid) edge(mid, rid, 'member-of', 'interactive');
        });
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()], problems };
}

/**
 * The folder graph as a resolver source (graphs.js `extra.folder`): nodes and edges in the resolver's shape, an
 * unresolved node labelled "(not in this folder)", and the unreadable files as `problems` for the caller to report.
 */
export function folderSource(files) {
    const { nodes, edges, problems } = buildFolderGraph(files);
    return {
        nodes: nodes.map((n) => ({ id: n.id, label: n.unresolved ? `${n.label} (not in this folder)` : n.label, kind: n.kind, ...(n.sourceUrl ? { path: n.sourceUrl } : {}) })),
        edges: edges.map((e) => ({ from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: e.label } : {}) })),
        problems,
    };
}
