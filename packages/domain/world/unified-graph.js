/**
 * UNIFIED FILE-DEPENDENCY ↔ WORLD-KNOWLEDGE GRAPH BRIDGE.
 *
 * Treats file / code / CAD / BOM / doc abstraction nodes (`file:<path>`, `device:`, `world:`, `design:`, `run:`,
 * `part:`) and world-knowledge entity nodes (`lei:`, `cik:`, `doi:`, `wikidata:`, `orcid:`, `ror:`, `openalex:`,
 * `iso3:`, `arxiv:`, `cve:`, `records/...`) identically in the one `{ nodes, edges }` intermediate representation
 * of `./graphs.js`.
 *
 * Strict categorical data scopes (`org_private`, `public_and_platform`, `benchmark_opt_in` — NEVER ordinal;
 * `./relationship-graph.js`) are attached to every node and edge so private workspace/BOM/code dependencies never
 * leak into public knowledge-graph queries unless explicitly permitted in `allowedScopes`.
 *
 * Pure: no DOM, no network, no fs, no wall-clock reads.
 */
import { buildFolderGraph, isFolderGraphFile } from './folder-graph.js';
import { edgesOf, isEntityId, refTarget } from './artifact-graph.js';
import { sameAsClusters, SAME_AS_COLUMNS, ROOT_SAME_AS } from './identity.js';
import { relationClass } from './relations.js';
import { RECORD_COLUMNS, RELATION_COLUMNS } from './world-model-import.js';
import { parseDelimited } from './table.js';
import { DATA_SCOPES, isValidDataScope, normalizeAllowedScopes } from './relationship-graph.js';

export { DATA_SCOPES };

export const DEFAULT_FILE_SCOPE = 'org_private';
export const DEFAULT_WORLD_SCOPE = 'public_and_platform';

const CODE_EXT = /\.(?:[cm]?[jt]sx?|3d\.[jt]sx?|py|rs)$/i;
const JS_TS_EXT = /\.(?:[cm]?[jt]sx?|3d\.[jt]sx?)$/i;
const PY_EXT = /\.py$/i;
const RS_EXT = /\.rs$/i;
const MD_EXT = /\.(?:md|mdx)$/i;
const CSV_EXT = /\.(?:csv|tsv)$/i;
const JSON_EXT = /\.json$/i;

const basename = (p) => String(p ?? '').split('/').pop() || String(p ?? '');
const dirname = (p) => String(p ?? '').split('/').slice(0, -1).join('/');
const extOf = (p) => { const m = /\.[^./]+$/.exec(String(p ?? '').toLowerCase()); return m ? m[0] : ''; };

/** Normalize a relative path from `fromFile` (returns null if it climbs above the workspace root). */
export function resolveRelativeFile(fromFile, spec) {
    const t = refTarget(fromFile, spec);
    if (!t || typeof t.path !== 'string') return null;
    return t.path.replace(/\/+$/, '');
}

/**
 * Resolve a code import specifier against a set of known workspace paths (handling omitted extensions and `/index.*`).
 * Returns `{ path, resolved }` for relative imports, or `{ pkg }` for bare package specifiers.
 */
function resolveCodeImport(fromFile, spec, knownPaths) {
    const s = String(spec ?? '').trim();
    if (!s) return null;
    if (s.startsWith('./') || s.startsWith('../') || s.startsWith('/')) {
        const base = resolveRelativeFile(fromFile, s);
        if (!base) return null;
        if (!knownPaths || knownPaths.has(base)) return { path: base, resolved: !knownPaths || knownPaths.has(base) };
        const candidates = [
            `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.cjs`,
            `${base}.3d.tsx`, `${base}.py`, `${base}.rs`,
            `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`, `${base}/index.jsx`, `${base}/index.mjs`,
            `${base}/__init__.py`, `${base}/mod.rs`,
        ];
        // Handle TypeScript ESM `.js` import pointing to `.ts` / `.tsx` source file
        if (base.endsWith('.js')) {
            const stem = base.slice(0, -3);
            candidates.unshift(`${stem}.ts`, `${stem}.tsx`);
        }
        for (const c of candidates) if (knownPaths.has(c)) return { path: c, resolved: true };
        return { path: base, resolved: false };
    }
    return { pkg: s };
}

/** Canonicalize an external knowledge-graph entity identifier into the Drive's one spelling, or null. */
export function normalizeEntityId(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    let m;
    if ((m = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)(10\.\d{4,9}\/[^\s"'<>)\]},;]+)/i.exec(s))) {
        return `doi:${m[1].replace(/[.)\],;]+$/, '').toLowerCase()}`;
    }
    if ((m = /^(?:https?:\/\/(?:www\.)?wikidata\.org\/(?:wiki|entity)\/|wikidata:)(Q[1-9]\d*)/i.exec(s))) {
        return `wikidata:${m[1].toUpperCase()}`;
    }
    if ((m = /^(?:https?:\/\/orcid\.org\/|orcid:)(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/i.exec(s))) {
        return `orcid:${m[1].toUpperCase()}`;
    }
    if ((m = /^(?:https?:\/\/ror\.org\/|ror:)([0-9a-z]{9})/i.exec(s))) {
        return `ror:${m[1].toLowerCase()}`;
    }
    if ((m = /^(?:https?:\/\/openalex\.org\/|openalex:)([WAISCTFP]\d+)/i.exec(s))) {
        return `openalex:${m[1].toUpperCase()}`;
    }
    if ((m = /^lei:([A-Za-z0-9]{18}\d{2})$/i.exec(s))) {
        return `lei:${m[1].toUpperCase()}`;
    }
    if ((m = /^(?:sec:)?cik:(\d{1,10})$/i.exec(s))) {
        return `cik:${m[1].padStart(10, '0')}`;
    }
    if ((m = /^iso3:([A-Za-z]{3})$/i.exec(s))) {
        return `iso3:${m[1].toUpperCase()}`;
    }
    if ((m = /^(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arxiv:)(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(s))) {
        return `arxiv:${m[1].toLowerCase()}`;
    }
    if ((m = /^(?:cve:)?(CVE-\d{4}-\d{4,})$/i.exec(s))) {
        return `cve:${m[1].toUpperCase()}`;
    }
    if (/^records\/[a-z0-9_-]+\/[a-z0-9._-]+$/i.test(s)) {
        return s;
    }
    return null;
}

/**
 * Scan structured entity references (URIs, prefixes, URLs) inside any file's text.
 * Returns deduplicated `{ id, kind, predicate }` descriptors.
 */
export function extractEntityRefs(text) {
    const s = String(text ?? '');
    if (!s) return [];
    const found = new Map();
    const put = (id, kind, predicate) => {
        if (id && !found.has(id)) found.set(id, { id, kind, predicate });
    };
    const patterns = [
        [/(?:https?:\/\/(?:dx\.)?doi\.org\/|\bdoi:)(10\.\d{4,9}\/[^\s"'<>)\]},;]+)/gi, 'work', 'cites'],
        [/(?:https?:\/\/(?:www\.)?wikidata\.org\/(?:wiki|entity)\/|\bwikidata:)(Q[1-9]\d*)\b/gi, 'entity', 'references'],
        [/(?:https?:\/\/orcid\.org\/|\borcid:)(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\b/gi, 'person', 'references'],
        [/(?:https?:\/\/ror\.org\/|\bror:)([0-9a-z]{9})\b/gi, 'organization', 'references'],
        [/(?:https?:\/\/openalex\.org\/|\bopenalex:)([WAISCTFP]\d+)\b/gi, 'work', 'cites'],
        [/\blei:([A-Za-z0-9]{18}\d{2})\b/gi, 'organization', 'references'],
        [/\b(?:sec:)?cik:(\d{1,10})\b/gi, 'organization', 'references'],
        [/\biso3:([A-Z]{3})\b/g, 'place', 'located-in'],
        [/(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|\barxiv:)(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi, 'work', 'cites'],
        [/\b(CVE-\d{4}-\d{4,})\b/gi, 'vulnerability', 'references'],
    ];
    for (const [re, kind, predicate] of patterns) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(s)) !== null) {
            const id = normalizeEntityId(m[0]);
            if (id) put(id, kind, predicate);
        }
    }
    return [...found.values()];
}

/** Extract static JS/TS/TSX/3d.tsx, Python, and Rust imports from source text. */
function extractCodeSpecifiers(path, text) {
    const out = [];
    const s = String(text ?? '');
    if (JS_TS_EXT.test(path)) {
        const patterns = [
            /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"\n]+)['"]/gm,
            /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
            /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
        ];
        for (const re of patterns) {
            let m;
            while ((m = re.exec(s)) !== null) out.push(m[1]);
        }
    } else if (PY_EXT.test(path)) {
        const fromRe = /^\s*from\s+(\.+[\w.]*)\s+import\s+([\w,\s*]+)/gm;
        let m;
        while ((m = fromRe.exec(s)) !== null) {
            const dots = m[1].match(/^\.+/)?.[0].length ?? 1;
            const mod = m[1].slice(dots).replace(/\./g, '/');
            const prefix = dots === 1 ? './' : '../'.repeat(dots - 1);
            if (mod) out.push(`${prefix}${mod}.py`);
            else {
                for (const name of m[2].split(',').map((x) => x.trim().split(/\s+/)[0]).filter((x) => x && x !== '*')) {
                    out.push(`${prefix}${name}.py`);
                }
            }
        }
    } else if (RS_EXT.test(path)) {
        const modRe = /^\s*(?:pub\s+)?mod\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;/gm;
        let m;
        while ((m = modRe.exec(s)) !== null) out.push(`./${m[1]}.rs`);
    }
    return [...new Set(out)];
}

/**
 * Extract typed file-dependency and entity-reference nodes/edges from a single file `{ path, text, scope? }`.
 * Pure: accepts optional `knownPaths` Set for extension resolution.
 */
export function extractFileDependencies(file, { knownPaths = null, defaultScope = DEFAULT_FILE_SCOPE, worldScope = DEFAULT_WORLD_SCOPE, includePackages = false } = {}) {
    const path = String(file?.path ?? '').replace(/^\/+/, '');
    if (!path) return { nodes: [], edges: [], sameAs: [] };
    const scope = file?.scope ?? defaultScope;
    if (!isValidDataScope(scope)) throw new Error(`Invalid categorical dataScope "${scope}" on ${path}`);
    if (!isValidDataScope(worldScope)) throw new Error(`Invalid categorical worldScope "${worldScope}"`);
    const text = typeof file?.text === 'string' ? file.text : '';
    const fileId = `file:${path}`;
    const nodes = new Map();
    const edges = new Map();
    const sameAs = [];

    const addNode = (n) => {
        const prev = nodes.get(n.id);
        if (!prev || (prev.data?.unresolved && !n.data?.unresolved)) nodes.set(n.id, n);
    };
    const addEdge = (from, to, kind, edgeScope = scope, extraData = undefined) => {
        if (!from || !to || from === to) return;
        const key = `${from}\u0000${to}\u0000${kind}`;
        if (edges.has(key)) return;
        const cls = relationClass(kind);
        edges.set(key, {
            from,
            to,
            kind,
            ...(cls ? { class: cls.class } : {}),
            data: { ...(extraData ?? {}), scope: edgeScope },
        });
    };

    const fileKind = /\.3d\.[jt]sx?$/i.test(path) ? 'design-file'
        : CODE_EXT.test(path) ? 'code-file'
        : MD_EXT.test(path) ? 'doc-file'
        : CSV_EXT.test(path) ? 'table-file'
        : JSON_EXT.test(path) ? 'manifest-file'
        : 'file';

    addNode({
        id: fileId,
        label: basename(path),
        kind: fileKind,
        path,
        data: { scope, ext: extOf(path), dir: dirname(path) },
    });

    // 1. Reuse artifact-graph.js structured edges (markdown links, .graph.json refs, run.json, relationships, flows)
    for (const e of edgesOf(path, text)) {
        if (e.kind.startsWith('flow:')) {
            addNode({ id: e.from, label: e.from, kind: 'entity', data: { scope: worldScope } });
            addNode({ id: e.to, label: e.to, kind: 'entity', data: { scope: worldScope } });
            addEdge(e.from, e.to, e.kind, worldScope, { quantity: e.quantity, unit: e.unit, period: e.period });
            continue;
        }
        const fromId = isEntityId(e.from) ? e.from : `file:${e.from}`;
        const toId = isEntityId(e.to) ? e.to : `file:${e.to}`;
        const fromScope = isEntityId(e.from) ? worldScope : scope;
        const toScope = isEntityId(e.to) ? worldScope : scope;
        if (!nodes.has(fromId)) addNode({ id: fromId, label: basename(e.from), kind: isEntityId(e.from) ? 'entity' : 'file', ...(isEntityId(e.from) ? {} : { path: e.from }), data: { scope: fromScope } });
        if (!nodes.has(toId)) addNode({ id: toId, label: basename(e.to), kind: isEntityId(e.to) ? 'entity' : 'file', ...(isEntityId(e.to) ? {} : { path: e.to }), data: { scope: toScope } });
        addEdge(fromId, toId, e.kind, scope);
    }

    // 2. Code imports (TS/TSX/JS/JSX/.3d.tsx/Python/Rust)
    if (CODE_EXT.test(path) && text) {
        for (const spec of extractCodeSpecifiers(path, text)) {
            const resolved = resolveCodeImport(path, spec, knownPaths);
            if (!resolved) continue;
            if (resolved.path) {
                const tid = `file:${resolved.path}`;
                addNode({ id: tid, label: basename(resolved.path), kind: 'file', path: resolved.path, data: { scope, ...(resolved.resolved ? {} : { unresolved: true }) } });
                addEdge(fileId, tid, 'depends-on', scope, { specifier: spec });
            } else if (includePackages && resolved.pkg) {
                const pid = `pkg:${resolved.pkg}`;
                addNode({ id: pid, label: resolved.pkg, kind: 'package', data: { scope: worldScope } });
                addEdge(fileId, pid, 'depends-on', scope, { specifier: spec });
            }
        }
    }

    // 3. package.json workspace/package dependencies
    if (basename(path) === 'package.json' && text) {
        try {
            const pkg = JSON.parse(text);
            if (pkg && typeof pkg === 'object') {
                const pkgId = typeof pkg.name === 'string' && pkg.name ? `pkg:${pkg.name}` : null;
                if (pkgId) {
                    addNode({ id: pkgId, label: pkg.name, kind: 'package', path, data: { scope, version: pkg.version ?? '' } });
                    addEdge(fileId, pkgId, 'defined-by', scope);
                }
                if (includePackages) {
                    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
                        const deps = pkg[field];
                        if (!deps || typeof deps !== 'object') continue;
                        for (const [dep, range] of Object.entries(deps)) {
                            const depId = `pkg:${dep}`;
                            addNode({ id: depId, label: dep, kind: 'package', data: { scope: worldScope } });
                            addEdge(pkgId ?? fileId, depId, 'depends-on', scope, { section: field, range: String(range) });
                        }
                    }
                }
            }
        } catch { /* malformed JSON ignored here */ }
    }

    // 4. BOM / parts / suppliers CSV tables (`bom.csv`, `parts.csv`, `suppliers.csv`)
    if (CSV_EXT.test(path) && text) {
        const lowerBase = basename(path).toLowerCase();
        if (/(?:^|[_-])(bom|parts|suppliers|components)\.(?:csv|tsv)$/i.test(lowerBase)) {
            const { rows } = parseDelimited(text, extOf(path) === '.tsv' ? '\t' : ',');
            const [head, ...body] = rows.filter((r) => r.some((c) => c !== ''));
            if (head) {
                const cols = head.map((h) => String(h ?? '').trim().toLowerCase());
                const get = (row, ...names) => {
                    for (const n of names) {
                        const idx = cols.indexOf(n);
                        if (idx >= 0 && row[idx] !== undefined && String(row[idx]).trim() !== '') return String(row[idx]).trim();
                    }
                    return '';
                };
                for (const row of body) {
                    const partSku = get(row, 'part_no', 'sku', 'part_id', 'part', 'mpn', 'id');
                    const partName = get(row, 'name', 'title', 'description') || partSku;
                    const parentPart = get(row, 'parent', 'parent_part', 'assembly');
                    const supplierRaw = get(row, 'supplier_lei', 'lei', 'supplier_cik', 'cik', 'supplier_id', 'supplier', 'manufacturer_lei', 'manufacturer');
                    const partFile = get(row, 'cad', 'file', 'path', 'design');

                    if (partSku) {
                        const pid = partSku.startsWith('part:') ? partSku : `part:${partSku}`;
                        addNode({ id: pid, label: partName, kind: 'part', data: { scope, sku: partSku } });
                        addEdge(fileId, pid, 'contains', scope);
                        if (parentPart) {
                            const parentId = parentPart.startsWith('part:') ? parentPart : `part:${parentPart}`;
                            addNode({ id: parentId, label: parentPart, kind: 'part', data: { scope } });
                            addEdge(parentId, pid, 'uses-part', scope);
                        }
                        if (partFile) {
                            const resolved = resolveRelativeFile(path, partFile);
                            if (resolved) {
                                const fid = `file:${resolved}`;
                                addNode({ id: fid, label: basename(resolved), kind: 'file', path: resolved, data: { scope } });
                                addEdge(fid, pid, 'uses-part', scope);
                            }
                        }
                        if (supplierRaw) {
                            const entityId = normalizeEntityId(supplierRaw)
                                ?? (/^[A-Z0-9]{18}\d{2}$/i.test(supplierRaw) ? `lei:${supplierRaw.toUpperCase()}` : null)
                                ?? `supplier:${supplierRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
                            const isWorld = /^(?:lei|cik|wikidata|ror|iso3):/.test(entityId) || entityId.startsWith('records/');
                            addNode({ id: entityId, label: get(row, 'supplier_name', 'manufacturer_name') || supplierRaw, kind: 'organization', data: { scope: isWorld ? worldScope : scope } });
                            addEdge(pid, entityId, 'supplied-by', scope);
                            const altLei = get(row, 'lei', 'supplier_lei');
                            const altCik = get(row, 'cik', 'supplier_cik');
                            const normLei = altLei ? normalizeEntityId(altLei.includes(':') ? altLei : `lei:${altLei}`) : null;
                            const normCik = altCik ? normalizeEntityId(altCik.includes(':') ? altCik : `cik:${altCik}`) : null;
                            if (normLei && normLei !== entityId) sameAs.push({ alias: entityId, canonical: normLei, evidence: `file:${path}` });
                            if (normCik && normLei && normCik !== normLei) sameAs.push({ alias: normCik, canonical: normLei, evidence: `file:${path}` });
                        }
                    }
                }
            }
        }
    }

    // 5. Embedded world-knowledge entity references (`lei:`, `cik:`, `doi:`, `wikidata:`, `orcid:`, `ror:`, `openalex:`, `iso3:`, `arxiv:`, `cve:`)
    for (const ref of extractEntityRefs(text)) {
        addNode({ id: ref.id, label: ref.id, kind: ref.kind, data: { scope: worldScope } });
        addEdge(fileId, ref.id, ref.predicate, scope);
    }

    return { nodes: [...nodes.values()], edges: [...edges.values()], sameAs };
}

/**
 * Filter any resolved `{ nodes, edges }` graph by explicit categorical `allowedScopes`.
 * Non-ordinal set membership ONLY: an edge is kept ONLY if BOTH endpoints AND the edge itself are allowed.
 */
export function filterGraphByScope(graph, allowedScopes) {
    const allow = new Set(normalizeAllowedScopes(allowedScopes));
    const nodeScope = (n) => n?.data?.scope ?? n?.scope ?? DEFAULT_WORLD_SCOPE;
    const edgeScope = (e) => e?.data?.scope ?? e?.scope;
    const nodes = (graph?.nodes ?? []).filter((n) => {
        const s = nodeScope(n);
        return isValidDataScope(s) && allow.has(s);
    });
    const keptIds = new Set(nodes.map((n) => n.id));
    const edges = (graph?.edges ?? []).filter((e) => {
        if (!keptIds.has(e.from) || !keptIds.has(e.to)) return false;
        const s = edgeScope(e);
        return s === undefined ? true : isValidDataScope(s) && allow.has(s);
    });
    return { ...graph, nodes, edges };
}

/**
 * Build ONE unified graph joining:
 *   1. Workspace file dependencies & entity references (`extractFileDependencies`)
 *   2. CommandAGI folder ontology (`buildFolderGraph`: devices, channels, worlds, designs, units, runs)
 *   3. World-knowledge graph (`worldGraph`: `{ nodes, edges }` from `graphs.js` / research / statistics / filings)
 *   4. Identity unification (`sameAs` rows: `alias -> canonical`, zero self-loops)
 *   5. Strict categorical scope filtering (`allowedScopes`)
 */
export function buildUnifiedGraph({
    files = [],
    worldGraph = { nodes: [], edges: [] },
    sameAs = [],
    allowedScopes = DATA_SCOPES,
    defaultFileScope = DEFAULT_FILE_SCOPE,
    defaultWorldScope = DEFAULT_WORLD_SCOPE,
    includePackages = false,
} = {}) {
    if (!isValidDataScope(defaultFileScope)) throw new Error(`Invalid defaultFileScope "${defaultFileScope}"`);
    if (!isValidDataScope(defaultWorldScope)) throw new Error(`Invalid defaultWorldScope "${defaultWorldScope}"`);
    const normalizedScopes = normalizeAllowedScopes(allowedScopes);

    const problems = [];
    const knownPaths = new Set(files.map((f) => String(f?.path ?? '').replace(/^\/+/, '')).filter(Boolean));
    const collectedSameAs = [...sameAs];
    const rawNodes = [];
    const rawEdges = [];

    // 1. Folder ontology (devices, worlds, designs, runs)
    const folderFiles = files.filter((f) => isFolderGraphFile(String(f?.path ?? '')));
    if (folderFiles.length) {
        const fg = buildFolderGraph(folderFiles);
        for (const p of fg.problems) problems.push({ source: `folder:${p.path}`, error: p.error });
        const scopeByPath = new Map(files.map((f) => [String(f?.path ?? '').replace(/^\/+/, ''), f.scope ?? defaultFileScope]));
        for (const n of fg.nodes) {
            const s = (n.sourceUrl && scopeByPath.get(n.sourceUrl)) || defaultFileScope;
            rawNodes.push({
                id: n.id,
                label: n.label,
                kind: n.kind,
                ...(n.sourceUrl ? { path: n.sourceUrl } : {}),
                data: { scope: s, modality: n.modality, ...(n.unresolved ? { unresolved: true } : {}) },
            });
            // Bridge folder ontology node (`design:foo/foo.3d.tsx`) to its plain file node (`file:foo/foo.3d.tsx`)
            if (n.sourceUrl && !n.id.startsWith('file:')) {
                collectedSameAs.push({ alias: `file:${n.sourceUrl}`, canonical: n.id, evidence: `folder:${n.sourceUrl}` });
            }
        }
        for (const e of fg.edges) {
            rawEdges.push({ from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: e.label } : {}), data: { scope: defaultFileScope, family: e.family } });
        }
    }

    // 2. File dependencies + BOM + embedded entity refs
    for (const f of files) {
        const got = extractFileDependencies(f, { knownPaths, defaultScope: defaultFileScope, worldScope: defaultWorldScope, includePackages });
        rawNodes.push(...got.nodes);
        rawEdges.push(...got.edges);
        collectedSameAs.push(...got.sameAs);
    }

    // 3. World-knowledge graph nodes & edges
    for (const n of worldGraph?.nodes ?? []) {
        const s = n?.data?.scope ?? n?.scope ?? defaultWorldScope;
        if (!isValidDataScope(s)) { problems.push({ source: `world:${n.id}`, error: `invalid scope ${s}` }); continue; }
        rawNodes.push({ ...n, data: { ...(n.data ?? {}), scope: s } });
    }
    for (const e of worldGraph?.edges ?? []) {
        const s = e?.data?.scope ?? e?.scope ?? defaultWorldScope;
        if (!isValidDataScope(s)) { problems.push({ source: `world:${e.from}->${e.to}`, error: `invalid scope ${s}` }); continue; }
        rawEdges.push({ ...e, data: { ...(e.data ?? {}), scope: s } });
    }

    // 4. Identity unification via sameAsClusters
    const identity = sameAsClusters(collectedSameAs);
    for (const err of identity.problems) problems.push({ source: 'sameAs', error: err });
    const canon = (id) => identity.canonical.get(id) ?? id;

    const nodes = new Map();
    for (const n of rawNodes) {
        const raw = String(n.id ?? '');
        if (!raw) continue;
        const id = canon(raw);
        const cur = nodes.get(id);
        const aliases = identity.aliases.get(id);
        const held = raw !== id && cur && !cur.implicit;
        // When merging a private file alias and a public world canonical node (or vice versa), preserve the canonical's scope
        // unless the current node is strictly implicit/placeholder.
        const mergedData = { ...(cur?.data ?? {}), ...(n.data ?? {}) };
        if (held && cur?.data?.scope) mergedData.scope = cur.data.scope;
        nodes.set(id, {
            id,
            label: held ? cur.label : (n.label || cur?.label || id),
            kind: held ? cur.kind : (n.kind || cur?.kind || 'node'),
            ...(n.path ?? cur?.path ? { path: n.path ?? cur.path } : {}),
            ...(n.status ?? cur?.status ? { status: n.status ?? cur.status } : {}),
            data: mergedData,
            ...(aliases ? { aliases } : {}),
        });
    }

    const edgeMap = new Map();
    for (const e of rawEdges) {
        const rawFrom = String(e.from ?? ''), rawTo = String(e.to ?? '');
        const from = canon(rawFrom), to = canon(rawTo);
        if (!from || !to) continue;
        if (from === to && rawFrom !== rawTo) continue; // collapsed same-as alias pair, not a self-loop
        if (from === to) continue;
        const kind = String(e.kind ?? 'relates-to');
        const key = `${from}\u0000${to}\u0000${kind}`;
        if (edgeMap.has(key)) continue;
        const cls = relationClass(kind);
        edgeMap.set(key, {
            from,
            to,
            kind,
            ...(cls ? { class: cls.class } : {}),
            ...(e.label ? { label: e.label } : {}),
            data: { ...(e.data ?? {}) },
        });
        for (const endId of [from, to]) {
            if (!nodes.has(endId)) {
                nodes.set(endId, {
                    id: endId,
                    label: endId,
                    kind: 'node',
                    implicit: true,
                    data: { scope: e?.data?.scope ?? defaultWorldScope },
                    ...(identity.aliases.get(endId) ? { aliases: identity.aliases.get(endId) } : {}),
                });
            }
        }
    }

    const filtered = filterGraphByScope({ nodes: [...nodes.values()], edges: [...edgeMap.values()] }, normalizedScopes);
    return {
        nodes: filtered.nodes,
        edges: filtered.edges,
        sameAs: collectedSameAs,
        scopes: normalizedScopes,
        problems,
    };
}

/**
 * Multi-hop cross-domain traversal over a unified graph (arbitrary `maxDepth`, default 6).
 * Enforces categorical `allowedScopes`, resolves alias start IDs, and returns reached nodes, edges, and shortest paths.
 */
export function traverseUnifiedGraph(graph, {
    startId,
    maxDepth = 6,
    allowedScopes = null,
    edgeKinds = null,
    kinds = null,
    direction = 'both',
} = {}) {
    const scoped = allowedScopes ? filterGraphByScope(graph, allowedScopes) : graph;
    const byId = new Map((scoped.nodes ?? []).map((n) => [n.id, n]));
    let root = startId;
    if (root && !byId.has(root)) {
        const byAlias = (scoped.nodes ?? []).find((n) => n.aliases?.includes(root));
        if (byAlias) root = byAlias.id;
    }
    if (!root || !byId.has(root)) return { startId: root ?? startId, nodes: [], edges: [], paths: {} };

    const kindSet = kinds?.length ? new Set(kinds) : null;
    const edgeKindSet = edgeKinds?.length ? new Set(edgeKinds) : null;
    const edges = (scoped.edges ?? []).filter((e) => !edgeKindSet || edgeKindSet.has(e.kind));

    const depthCap = Math.max(0, Math.min(25, Math.floor(maxDepth)));
    const dist = new Map([[root, 0]]);
    const parent = new Map([[root, null]]);
    const queue = [root];

    while (queue.length) {
        const cur = queue.shift();
        const d = dist.get(cur);
        if (d >= depthCap) continue;
        for (const e of edges) {
            let next = null;
            if ((direction === 'both' || direction === 'out') && e.from === cur) next = e.to;
            else if ((direction === 'both' || direction === 'in') && e.to === cur) next = e.from;
            if (!next || dist.has(next)) continue;
            const node = byId.get(next);
            if (!node) continue;
            if (kindSet && !kindSet.has(node.kind)) continue;
            dist.set(next, d + 1);
            parent.set(next, { prev: cur, edge: e });
            queue.push(next);
        }
    }

    const reachedIds = new Set(dist.keys());
    const paths = {};
    for (const id of reachedIds) {
        const hops = [];
        let cursor = id;
        while (parent.get(cursor)) {
            const step = parent.get(cursor);
            hops.push({ from: step.prev, to: cursor, kind: step.edge.kind });
            cursor = step.prev;
        }
        paths[id] = hops.reverse();
    }

    return {
        startId: root,
        nodes: [...reachedIds].map((id) => byId.get(id)).filter(Boolean),
        edges: edges.filter((e) => reachedIds.has(e.from) && reachedIds.has(e.to)),
        paths,
    };
}

const csvCell = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvLine = (cells) => `${cells.map(csvCell).join(',')}\n`;

/**
 * Emit Drive-native CSV files directly consumable by `./graphs.js` and `./table-index.js`:
 *   - `records/files/files.csv` (`RECORD_COLUMNS`)
 *   - `relations/<predicate>/files.csv` (`RELATION_COLUMNS`)
 *   - `relations/same-as/files.csv` (`SAME_AS_COLUMNS`)
 */
export function emitUnifiedRelationsCsv(unified, { observedAt = '', reader = 'unified-graph/1', sourceName = 'files' } = {}) {
    const files = new Map();

    // Entity table (`records/files/<sourceName>.csv`)
    let recText = csvLine(RECORD_COLUMNS);
    for (const n of [...(unified.nodes ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
        const attrs = JSON.stringify({ ...(n.data ?? {}), ...(n.path ? { path: n.path } : {}) });
        recText += csvLine([n.id, n.label ?? n.id, n.kind ?? 'node', attrs, n.path ?? '', n.path ? `file:${n.path}` : `node:${n.id}`, sourceName, observedAt, reader]);
    }
    files.set(`records/files/${sourceName}.csv`, recText);

    // Relation tables grouped by predicate (`relations/<predicate>/<sourceName>.csv`)
    const byPred = new Map();
    for (const e of unified.edges ?? []) {
        const pred = String(e.kind ?? 'relates-to').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
        (byPred.get(pred) ?? byPred.set(pred, []).get(pred)).push(e);
    }
    for (const [pred, list] of [...byPred.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        let relText = csvLine(RELATION_COLUMNS);
        const sorted = [...list].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
        for (const e of sorted) {
            const attrs = JSON.stringify(e.data ?? {});
            relText += csvLine([e.from, e.to, e.kind, e.label ?? '', '', '', attrs, '', `${e.from}->${e.to}`, sourceName, observedAt, reader]);
        }
        files.set(`relations/${pred}/${sourceName}.csv`, relText);
    }

    // Identity rows (`relations/same-as/<sourceName>.csv`)
    const sameRows = unified.sameAs ?? [];
    if (sameRows.length) {
        let saText = csvLine(SAME_AS_COLUMNS);
        for (const r of sameRows) {
            saText += csvLine([r.alias, r.canonical, r.evidence ?? '', observedAt, reader]);
        }
        files.set(`relations/same-as/${sourceName}.csv`, saText);
    }

    return files;
}

/**
 * Host-provided `extra.unified` source adapter for `graphs.js` `resolveGraph()`.
 */
export function unifiedSource(files, opts = {}) {
    const built = buildUnifiedGraph({ files, ...opts });
    return {
        nodes: built.nodes,
        edges: built.edges,
        problems: built.problems.map((p) => ({ path: p.source, error: p.error })),
        summary: {
            nodes: built.nodes.length,
            edges: built.edges.length,
            scopes: built.scopes,
        },
    };
}

/**
 * Build a `.graph.json` definition combining workspace file dependencies (`from: 'unified'`),
 * world-knowledge relation folders, and lazy sharded world-model indexes (`indexes/world-model/public.csv`).
 */
export function unifiedGraphDefinition({
    name = 'unified knowledge graph',
    relationPaths = [],
    recordPaths = [],
    sameAs = [ROOT_SAME_AS],
    worldModelIndex = null,
    sameAsIndex = [],
    includeFolderSource = false,
} = {}) {
    const sources = [{ from: 'unified' }];
    if (includeFolderSource) sources.push({ from: 'folder' });
    for (const p of recordPaths) {
        sources.push({ path: p, nodes: { id: 'id', label: 'label', kind: 'type' } });
    }
    for (const p of relationPaths) {
        sources.push({ path: p, edges: { from: 'subject', to: 'object', kind: 'kind' } });
    }
    if (worldModelIndex) {
        sources.push({
            from: 'index',
            path: worldModelIndex,
            tables: [
                { path: 'records/', nodes: { id: 'id', label: 'label', kind: 'type' } },
                { path: 'relations/', edges: { from: 'subject', to: 'object', kind: 'kind' } },
            ],
        });
    }
    return {
        name,
        nodes: [],
        edges: [],
        sameAs,
        ...(sameAsIndex.length ? { sameAsIndex } : {}),
        sources,
    };
}
