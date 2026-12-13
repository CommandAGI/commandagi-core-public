/**
 * Share links (docs/shares.md), the pure half: what a shared address carries, what a shared thing is, and which
 * dashboard it opens in with which values. A share is an access grant the platform holds (`/platform/v1/shares/*`),
 * never a file: the shell opens it as a read-only file source and lays the one thing out in the dashboard for its kind
 * (`global/dashboards/share-*.dashboard.tsx`), or in the dashboard its owner chose.
 *
 * No DOM, no network: the shell (app.js) and the source (runtime/adapters/files.js ShareSource) do those.
 */
import { CODE, CODE_EXTENSIONS, codeFile } from './catalogs.js';
import { isAddress, isShipped, pathOf, resolveRef } from './addresses.js';

/** A share token:128 bits as 22 base62 characters (the API's `newToken`). */
export const SHARE_TOKEN = /^[0-9A-Za-z]{22}$/;

/** The share token an address's query names (`?share=<token>`), or null when it names none (pure). */
export function shareTokenOf(search) {
    const t = new URLSearchParams(search ?? '').get('share');
    return t && SHARE_TOKEN.test(t) ? t : null;
}

/**
 * The world link's token a run's address carries beside the run's own (`?world=<token>`), or null when it names none
 * (pure). The parameter grants nothing: it only offers the world's own link, which opens by its own grant.
 */
export function shareWorldOf(search) {
    const t = new URLSearchParams(search ?? '').get('world');
    return t && SHARE_TOKEN.test(t) ? t : null;
}

/** The run folder a path is in (`runs/<run>`, anywhere in the drive), or null (pure). */
export const runFolderOf = path => /^(?:.*\/)?runs\/[^/]+/.exec(path)?.[0] ?? null;

/**
 * The world folder a run is of, from its run.json (`run.of`, a ref read beside the run folder and written by the run's
 * home) — e.g. `../../world.tsx` in `worlds/shop/runs/r1` → `worlds/shop`. null for an address, an absolute path, a ref
 * above the drive's root, or a run of something that is not a `worlds/<name>/world.<code>` file (pure).
 */
export function worldOfRun(run, runFolder) {
    const of = run?.of;
    if (typeof of !== 'string' || !of || isAddress(of) || of.startsWith('/'))
        return null;
    let file;
    try {
        file = pathOf(resolveRef(`cloud://home/user-commandagi/global/${runFolder ?? ''}/run.json`, of));
    }
    catch {
        return null;
    }
    const m = new RegExp(`^((?:.*/)?worlds/[^/]+)/world\\.${CODE}$`).exec(file);
    return m ? m[1] : null;
}

/**
 * The moment a link opens a run at (`?at=<time>`), in seconds from the start of what it shows: `90`, `12.5`, or `1h2m3s`
 * (any of h, m, s). null when absent or not a time (pure).
 */
export function shareAtOf(search) {
    const raw = new URLSearchParams(search ?? '').get('at');
    if (raw === null)
        return null;
    const m = /^(?:(\d+(?:\.\d+)?)|(?=\d)(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?)$/.exec(raw.trim());
    if (!m)
        return null;
    const seconds = m[1] !== undefined ? Number(m[1]) : Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
    return Number.isFinite(seconds) && seconds <= 31_536_000 ? seconds : null;
}

/** The epoch millisecond `?at=` names, given the start of the span the link shows (pure). */
export const shareAtMs = (spanStart, seconds) => spanStart + Math.round(seconds * 1000);

/** The platform door's path for a share, its listing or one of its files (pure). */
export function sharePath(token, path = null) {
    const base = `/platform/v1/shares/${encodeURIComponent(token)}`;
    if (path === null)
        return base;
    return path === '' ? `${base}/files` : `${base}/files/${String(path).split('/').map(encodeURIComponent).join('/')}`;
}

/** A 3D or machine-job document: it opens in the 3D app (view, orbit, sections, measure; a job's toolpath). */
export const THREE_D = new RegExp(`\\.(?:(?:3d|cam|slice|nest)\\.${CODE}|glb|gltf|stl|obj|step|stp)$`, 'i');
/** A recording's media file in a stream folder. */
export const MEDIA = /(^|\/)(video|audio)\.(webm|mp4|mjpeg|ogg|wav)$/;
/** A file a page can play by address (range reads), not by bytes in hand: the browser fetches what it shows. */
export const PLAYABLE = /\.(webm|mp4|m4v|mov|mp3|wav|ogg|m4a)$/i;

/** The default dashboard of each kind of shared thing (`global/dashboards/<id>.dashboard.tsx`). */
export const SHARE_DASHBOARDS = Object.freeze({ run: 'share-run', recording: 'share-recording', world: 'share-world', document: 'share-document', '3d': 'share-3d', circuit: 'share-circuit' });

/** A circuit in a list of paths: a schematic in code beside the board of its name → { sch, pcb } | null (pure). */
export function circuitPair(paths) {
    for (const p of paths) {
        const m = codeFile('^(.*)\\.sch').exec(p);
        const pcb = m && CODE_EXTENSIONS.map(x => `${m[1]}.pcb.${x}`).find(b => paths.includes(b));
        if (pcb)
            return { sch: p, pcb };
    }
    return null;
}

/**
 * What a share shows, from its manifest (`{ kind, grant, path }`: the API's `GET /shares/<token>`) and the paths it
 * reaches (its listing): { kind, facts } — kind ∈ run | recording | world | document | 3d | circuit | dashboard, and
 * the facts a dashboard is filled from: `run` (the run's folder), `world` (its world.tsx), `stream` (a stream's stream.json or
 * records.jsonl), `file` (the one file to show), `sch`/`pcb` (a circuit pair), `dashboard` (a shared dashboard file).
 * `explorer`: the share is a folder of several things, so the shell lists the shared files beside it (pure).
 */
export function shareKind(manifest, paths = []) {
    const root = manifest?.path ?? '', grant = manifest?.grant ?? 'file';
    const files = [...paths].sort();
    // A data room's link (docs/shares.md § a data room) reaches the documents its room includes, never its company file:
    // the first of them opens, and the room's documents are listed beside it.
    if (manifest?.kind === 'data-room')
        return { kind: 'document', facts: { file: files[0] ?? null }, explorer: true };
    if (grant === 'file') {
        if (codeFile('\\.dashboard').test(root))
            return { kind: 'dashboard', facts: { dashboard: root, file: root }, explorer: false };
        return { kind: THREE_D.test(root) ? '3d' : 'document', facts: { file: root }, explorer: false };
    }
    const streamOf = dir => files.includes(`${dir}/stream.json`) ? `${dir}/stream.json` : files.includes(`${dir}/records.jsonl`) ? `${dir}/records.jsonl` : null;
    // Runs and worlds anywhere in the drive (a run is beside its world by default, docs/addresses.md).
    // A stream folder is one replica's strand, `<stream>@<replica>` (docs/sync.md § rule 2).
    const recording = /^((?:.*\/)?runs\/[^/]+)\/streams\/[^/@]+@[a-z0-9][a-z0-9-]*$/.exec(root);
    if (recording) {
        const stream = streamOf(root), media = files.find(p => p.startsWith(`${root}/`) && MEDIA.test(p)) ?? null;
        return { kind: 'recording', facts: { run: recording[1], stream: stream ?? media, file: media ?? stream }, explorer: false };
    }
    const run = /^(?:.*\/)?runs\/[^/]+$/.test(root);
    if (run) {
        // The stream to read beside the replay: one with a recording first, else the first with records.
        const dirs = [...new Set(files.filter(p => p.startsWith(`${root}/streams/`)).map(p => p.slice(0, root.length + 9 + p.slice(root.length + 9).indexOf('/'))))];
        const withMedia = dirs.find(d => files.some(p => p.startsWith(`${d}/`) && MEDIA.test(p)));
        const stream = streamOf(withMedia ?? '') ?? dirs.map(streamOf).find(Boolean) ?? null;
        return { kind: 'run', facts: { run: root, stream, file: `${root}/run.json` }, explorer: false };
    }
    if (/^(?:.*\/)?worlds\/[^/]+$/.test(root)) {
        const file = CODE_EXTENSIONS.map(x => `${root}/world.${x}`).find(f => files.includes(f)) ?? null;
        return { kind: 'world', facts: { ...(file ? { world: file } : {}), file }, explorer: false };
    }
    const pair = circuitPair(files);
    if (pair)
        return { kind: 'circuit', facts: { ...pair, file: pair.sch }, explorer: files.length > 2 };
    // Any other folder: its first readable document (a README first), with the folder's files listed beside it.
    const first = files.find(p => /(^|\/)readme\.md$/i.test(p)) ?? files.find(p => !/(^|\/)\./.test(p)) ?? null;
    return { kind: first && THREE_D.test(first) ? '3d' : 'document', facts: { file: first }, explorer: true };
}

/**
 * The values a dashboard's parameters take from a share's facts: by the parameter's id when a fact has that name,
 * else by its type (`run`, `world`, `stream` → those facts; `file` → the file, or one of the circuit pair it
 * accepts) (pure). A parameter that no fact fills is left out (its panes open empty).
 */
export function shareValues(dashboard, facts) {
    const out = {};
    const accepts = (p, v) => typeof v === 'string' && v && (!p.accept?.length || p.accept.some(a => v.endsWith(a)));
    for (const p of dashboard?.params ?? []) {
        const candidates = [facts[p.id], p.type === 'run' ? facts.run : p.type === 'world' ? facts.world : p.type === 'stream' ? facts.stream : null, ...(p.type === 'file' ? [facts.file, facts.stream, facts.sch, facts.pcb] : [])];
        const v = candidates.find(c => c != null && (p.type === 'file' || p.type === 'stream' ? accepts(p, c) : typeof c === 'string' && c));
        if (v !== undefined)
            out[p.id] = v;
    }
    return out;
}

/**
 * The dashboard a share opens in: the one its owner chose (`manifest.dashboard`, an id among `templates`), else the
 * default for its kind (pure). → { id, values } | { dashboardFile } (a shared dashboard opens as itself) | null.
 */
export function shareLayout(manifest, paths, templates) {
    const { kind, facts } = shareKind(manifest, paths);
    if (kind === 'dashboard')
        return { dashboardFile: facts.dashboard };
    const chosen = manifest?.dashboard && templates[manifest.dashboard] ? manifest.dashboard : SHARE_DASHBOARDS[kind];
    const t = templates[chosen];
    return t ? { id: chosen, values: shareValues(t.dashboard ?? t, facts) } : null;
}

/**
 * Whether a viewer resolves a template at a link's root (pure). The link is a drive of its own, so the viewer's place
 * is its root: what ships (`cloud://home/user-commandagi/global`) is always on that chain, and a shared drive root's `dashboards/` file only
 * when the link reaches it. Anything else sits above the shared path, where the viewer never reads — a link made with
 * it would open its default dashboard instead.
 */
function atLinkRoot(t, account, path) {
    if (!account)
        return true;
    const addr = typeof t.address === 'string' ? t.address : '';
    if (isShipped(addr))
        return true;
    const root = `${String(account).replace(/\/+$/, '')}/`;
    if (!addr.startsWith(root))
        return false;
    const rel = addr.slice(root.length);
    return /^dashboards\/[^/]+$/.test(rel) && (!path || rel === path || rel.startsWith(`${path}/`));
}

/**
 * The dashboards a new link may name (pure): the templates on the link's root chain — the place a viewer resolves the
 * manifest's `dashboard`, and nowhere else — in the order the shell offers templates. → [{ id, name, group }]; the
 * dialog adds the default (no choice) itself. `account`/`path` name the link's drive and what it covers
 * (`shareTargets`); with no account the caller's own chain is offered as it stands.
 */
export function shareDashboardChoices(templates = {}, { account = null, path = '' } = {}) {
    const out = [], seen = new Set();
    for (const t of Object.values(templates ?? {})) {
        if (!t || typeof t.id !== 'string' || seen.has(t.id) || !atLinkRoot(t, account, path))
            continue;
        seen.add(t.id);
        out.push({ id: t.id, name: typeof t.name === 'string' && t.name ? t.name : t.id, group: t.dashboard?.group ?? '', rank: t.dashboard?.rank ?? 10000 });
    }
    return out.sort((a, b) => a.rank - b.rank || a.group.localeCompare(b.group) || a.name.localeCompare(b.name)).map(({ id, name, group }) => ({ id, name, group }));
}

/** What a file or folder of a cloud drive can be shared as (pure): the file itself, then the stream, run or world
 *  folder it is in — newest scope first. → [{ path, what: 'file' | 'recording' | 'run' | 'world' | 'folder' }]. */
export function shareTargets(path) {
    const out = [{ path, what: 'file' }];
    const stream = /^((?:.*\/)?runs\/[^/]+\/streams\/[^/@]+@[a-z0-9][a-z0-9-]*)\//.exec(path);
    if (stream)
        out.push({ path: stream[1], what: 'recording' });
    const run = /^((?:.*\/)?runs\/[^/]+)\//.exec(path);
    if (run)
        out.push({ path: run[1], what: 'run' });
    const world = /^((?:.*\/)?worlds\/[^/]+)\//.exec(path);
    if (world)
        out.push({ path: world[1], what: 'world' });
    const dir = path.split('/').slice(0, -1).join('/');
    if (dir && !out.some(t => t.path === dir))
        out.push({ path: dir, what: 'folder' });
    return out;
}

/**
 * The address a share opens at, from the shell's origin and path (pure): `<origin><path>?share=<token>`. A run handed
 * over with its world's link names both tokens (`&world=<token>`); the world's own link still opens on its own.
 */
export const shareUrl = (origin, token, shellPath = '/', worldToken = null) => `${origin}${shellPath}?share=${token}${worldToken ? `&world=${worldToken}` : ''}`;

// ── an embed share (docs/site-hosting.md § embedding your own design) ─────────────────────────────────────────────

/** The most bytes an embed's frame loads through its share, read from the listing before the first byte. */
export const EMBED_LOAD_MAX = 64 * 1024 * 1024;

/** The embed page's address for a file a share reaches (pure): `<origin>/embed.html?file=share://<token>/<path>`. */
export const embedFrameUrl = (origin, token, path, { theme = null } = {}) =>
    `${origin}/embed.html?file=share://${token}/${String(path).split('/').map(encodeURIComponent).join('/')}${theme === 'light' || theme === 'dark' ? `&theme=${theme}` : ''}`;

/** The `<iframe>` a site pastes to show it (pure): the frame's address, a title for screen readers, and full screen. */
export const embedSnippet = (src, title) =>
    `<iframe src="${src}" title="${String(title).replace(/[&"<>]/g, c => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c])}" width="960" height="600" style="border:0" allow="fullscreen" loading="lazy"></iframe>`;

/**
 * The origin the embed page may tell what it does (pure): its framing page's, when that is one the share names (Chrome
 * gives `ancestorOrigins`; else the Referer's origin), else its own origin only. A frame never posts to an origin the
 * share does not name.
 */
export function embedParentOrigin({ ancestorOrigins = [], referrer = '', origins = [], self }) {
    let from = ancestorOrigins[0] ?? null;
    if (!from)
        try {
            from = referrer ? new URL(referrer).origin : null;
        }
        catch {
            from = null;
        }
    return from && origins.includes(from) ? from : self;
}

/**
 * The scenario buttons of an embedded world (pure; the contract is docs/site-hosting.md § the scenario buttons).
 * `runs`: the runs beside the world, each `{ id, title?, description?, started?, reality, of, sim }` where `of` says
 * whether the run's `of` resolves to the embedded file and `sim` is its `sim` stream's `encoding.fields`, or null.
 * `declared`: the share's `embed.scenarios` (run ids in order), or null for every run that qualifies. `fields`: the
 * world's `simLayout(scene).fields` now. → `{ buttons: [{ id, label, description, disabled }], missing: [id] }`: a
 * qualifying run whose frames have another layout keeps its button, disabled (the page says why); a declared id that
 * does not qualify is in `missing`.
 */
export function embedScenarios(runs, { declared = null, fields = null } = {}) {
    const qualifies = r => r && r.of === true && r.reality === 'simulation' && Array.isArray(r.sim);
    const byId = new Map(runs.filter(qualifies).map(r => [r.id, r]));
    const chosen = declared
        ? declared.map(id => byId.get(id)).filter(Boolean)
        : [...byId.values()].sort((a, b) => String(a.started ?? '').localeCompare(String(b.started ?? '')) || a.id.localeCompare(b.id));
    const same = r => !fields || r.sim.join('\n') === fields.join('\n');
    return {
        buttons: chosen.map(r => ({
            id: r.id,
            label: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : r.id,
            description: typeof r.description === 'string' ? r.description : '',
            // Its frames have another layout than the world has now (the world changed since it ran).
            disabled: !same(r),
        })),
        missing: declared ? declared.filter(id => !byId.has(id)) : [],
    };
}
