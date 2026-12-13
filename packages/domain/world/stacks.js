/**
 * Stacks: Finder's stacks for a tile grid (docs/regions.md § stacks). A stack draws several tiles of one kind as one
 * tile, which a person opens in place and closes again. It is a way of drawing a listing only: no folder, no file and
 * no stored grouping (a person's choice to use stacks is a per-viewer view preference, like the grid's sort).
 *
 * Two keys come from here: a file's coarse kind (`fileStackKind`, for a folder's grid) and an offer's maker and part
 * family (`familyKeys`, for the marketplace, whose listings are mostly `<maker> <part number>`: twelve
 * "Texas Instruments SN74L…" tiles are one stack). `stackTiles` lays a listing out in stacks by any key. Pure: no DOM.
 */

import {
    extractModuleManifest,
    valueKindById,
    valueKindForLegacyPath,
    valueKindForPlainFile,
} from './value-kinds.js';
import { kindOf as documentKindOf } from './document-kinds.js';

/** A group smaller than this stays as tiles: a stack of one or two hides more than it saves. */
export const STACK_MIN = 3;

/**
 * The listing as tiles and stacks, in the listing's own order: a stack stands where its first member was, and its
 * members keep their order. `keyOf(item)` is the stack an item belongs to, or null for an item that never stacks
 * (a folder). `labelOf(key, items)` names the stack. A search or a filter is applied before this, so a stack holds
 * only the matching members, and a key with fewer than `min` matches draws its items as tiles.
 * @template T
 * @param {T[]} items
 * @param {{ keyOf: (item: T) => string | null | undefined, labelOf?: (key: string, items: T[]) => string, min?: number }} how
 * @returns {Array<{ item: T } | { stack: { key: string, label: string, items: T[] } }>}
 */
export function stackTiles(items, { keyOf, labelOf = key => key, min = STACK_MIN }) {
    const groups = new Map();
    const keys = items.map(item => {
        const key = keyOf(item) ?? null;
        if (key !== null)
            groups.set(key, [...(groups.get(key) ?? []), item]);
        return key;
    });
    const out = [], placed = new Set();
    items.forEach((item, i) => {
        const key = keys[i], members = key === null ? null : groups.get(key);
        if (!members || members.length < min)
            return void out.push({ item });
        if (placed.has(key))
            return;
        placed.add(key);
        out.push({ stack: { key, label: labelOf(key, members), items: members } });
    });
    return out;
}

/**
 * Would stacks help here? A grid starts stacked when at least one stack would hold `atLeast` tiles (a folder with many
 * files of one kind). A grid of a few files of many kinds reads better flat.
 */
export function stacksHelp(laidOut, atLeast = 6) {
    return laidOut.some(t => 'stack' in t && t.stack.items.length >= atLeast);
}

// ── files: the coarse kind, as Finder groups a folder ──────────────────────────────────────────────────────────────

/** The kinds a folder's stacks are named by, in no order (the listing's order places them). */
export const FILE_STACK_KINDS = ['documents', 'pdfs', 'images', 'spreadsheets', 'presentations', '3d', 'circuits', 'worlds', 'devices', 'code', 'data', 'movies', 'music', 'archives', 'other'];

/**
 * Default-opening surface → coarse stack kind. Driven by `VALUE_KINDS` (`value-kinds.js`) so every code-as-data
 * abstraction (`commandagi.video`, `commandagi.music`, `commandagi.cam`, `commandagi.pdf`, `commandagi.process`, …)
 * lands in the stack its default opening surface belongs to rather than `'code'`.
 */
const SURFACE_TO_STACK_KIND = Object.freeze({
    'video-editor': 'movies',
    video: 'movies',
    music: 'music',
    '3d': '3d',
    sim: '3d',
    model: '3d',
    eda: 'circuits',
    sheets: 'spreadsheets',
    table: 'spreadsheets',
    docs: 'documents',
    doc: 'documents',
    contract: 'documents',
    'contract-record': 'documents',
    projects: 'documents',
    company: 'documents',
    'process-intelligence': 'documents',
    postal: 'documents',
    brand: 'documents',
    testplan: 'documents',
    rollout: 'documents',
    release: 'documents',
    opportunity: 'documents',
    skill: 'documents',
    agents: 'documents',
    decks: 'presentations',
    pdf: 'pdfs',
    draw: 'images',
    paint: 'images',
    image: 'images',
    world: 'worlds',
    definition: 'devices',
    firmware: 'devices',
    calibration: 'devices',
    instance: 'devices',
    datasets: 'data',
    databases: 'data',
    market: 'data',
    geoeconomics: 'data',
    'business-intelligence': 'data',
    'node-graph': 'data',
    'graph-explorer': 'data',
    'relationship-graph': 'data',
    'institutional-ops': 'data',
    dashboard: 'data',
    money: 'data',
    run: 'data',
    stream: 'data',
    experiment: 'data',
    connector: 'data',
    triggers: 'data',
    mounts: 'data',
    routing: 'data',
});

/** Overrides where a value kind's default surface is broader than its Finder stack (e.g. `media.audio` opens in `video`). */
const VALUE_KIND_OVERRIDES = Object.freeze({
    'media.audio': 'music',
    'media.font': 'other',
    'data.binary': 'other',
});

/**
 * Canonical mapping for `DOCUMENT_KINDS` ids (`document-kinds.js`) and `@commandagi/node-kinds` ids (`DriveFile.type`).
 * Generic fallback kinds (`code`, `text`, `other`) are intentionally omitted here so extension classification runs first.
 */
const KIND_ID_TO_STACK_KIND = Object.freeze({
    // 3D & fabrication
    '3d': '3d',
    cam: '3d',
    slice: '3d',
    study: '3d',
    cad: '3d',
    model: '3d',
    gcode: '3d',
    'ext:splat': '3d',
    // Circuits / EDA
    schematic: 'circuits',
    board: 'circuits',
    eda: 'circuits',
    'eda-source': 'circuits',
    kicad: 'circuits',
    // Video & music
    'video-project': 'movies',
    video: 'movies',
    music: 'music',
    audio: 'music',
    // Images & 2D graphics
    paint: 'images',
    photo: 'images',
    drawing: 'images',
    nest: 'images',
    image: 'images',
    // Spreadsheets
    workbook: 'spreadsheets',
    spreadsheet: 'spreadsheets',
    csv: 'spreadsheets',
    table: 'spreadsheets',
    // Presentations
    deck: 'presentations',
    slides: 'presentations',
    // PDFs
    pdf: 'pdfs',
    'pdf-code': 'pdfs',
    // Worlds & devices
    world: 'worlds',
    device: 'devices',
    firmware: 'devices',
    calibration: 'devices',
    instance: 'devices',
    // Documents, plans, governance, company & process records
    richtext: 'documents',
    richdoc: 'documents',
    document: 'documents',
    doc: 'documents',
    markdown: 'documents',
    office: 'documents',
    html: 'documents',
    'web-page': 'documents',
    task: 'documents',
    project: 'documents',
    contract: 'documents',
    rfc: 'documents',
    case: 'documents',
    company: 'documents',
    process: 'documents',
    requirements: 'documents',
    letter: 'documents',
    postcard: 'documents',
    brand: 'documents',
    supplier: 'documents',
    logistics: 'documents',
    product: 'documents',
    cart: 'documents',
    storefront: 'documents',
    release: 'documents',
    testplan: 'documents',
    rollout: 'documents',
    opportunity: 'documents',
    agent: 'documents',
    harness: 'documents',
    skill: 'documents',
    attachments: 'documents',
    issue: 'documents',
    memory: 'documents',
    person: 'documents',
    community: 'documents',
    georeport: 'documents',
    'human-examination': 'documents',
    // Data, analytics, graphs, geo, markets, evals & metrics
    dashboard: 'data',
    geo: 'data',
    'geo-project': 'data',
    'geo-shock': 'data',
    shock: 'data',
    'geo-scenario': 'data',
    scenario: 'data',
    'geo-model': 'data',
    geomodel: 'data',
    'geo-params': 'data',
    geoparams: 'data',
    'geo-layer': 'data',
    geolayer: 'data',
    'geo-formula': 'data',
    geoformula: 'data',
    'geo-view': 'data',
    geoview: 'data',
    'geo-graph': 'data',
    geograph: 'data',
    opgraph: 'data',
    nodegraph: 'data',
    'graph-view': 'data',
    market: 'data',
    bi: 'data',
    money: 'data',
    eval: 'data',
    metric: 'data',
    optimize: 'data',
    experiment: 'data',
    'molecule-experiment': 'data',
    'physics-experiment': 'data',
    'biology-experiment': 'data',
    'brain-experiment': 'data',
    'chem-structure': 'data',
    viz: 'data',
    dataset: 'data',
    database: 'data',
    json: 'data',
    yaml: 'data',
    data: 'data',
    records: 'data',
    run: 'data',
    stream: 'data',
    calendar: 'data',
    contact: 'data',
    triggers: 'data',
    mounts: 'data',
    routing: 'data',
    connector: 'data',
    system: 'data',
    interface: 'data',
    flow: 'data',
    scout: 'data',
    replacement: 'data',
    'ext:jsonl': 'data',
    'ext:geo-dataset': 'data',
    'ext:geo-simulation': 'data',
    'ext:geo-workspace': 'data',
    // Code & archives
    script: 'code',
    notebook: 'code',
    archive: 'archives',
});

const EXTENSIONS = {
    documents: ['md', 'markdown', 'mdx', 'txt', 'rtf', 'doc', 'docx', 'odt', 'pages', 'tex', 'org', 'rst', 'html', 'htm'],
    pdfs: ['pdf'],
    images: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'ico', 'psd', 'raw', 'dng'],
    spreadsheets: ['csv', 'tsv', 'xlsx', 'xls', 'ods', 'numbers', 'journal', 'ledger'],
    presentations: ['pptx', 'ppt', 'key', 'odp'],
    '3d': ['stl', 'step', 'stp', 'obj', 'glb', 'gltf', '3mf', 'ply', 'fbx', 'blend', 'iges', 'igs', 'usd', 'usda', 'usdc', 'usdz', 'dxf', 'gcode', 'nc', 'fcstd', 'dae', 'wrl', 'vrml', 'splat', 'ksplat', 'spz'],
    circuits: ['kicad_sch', 'kicad_pcb', 'kicad_pro', 'kicad_sym', 'kicad_mod', 'sch', 'brd', 'gbr', 'drl', 'net', 'cir', 'spice'],
    code: ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'tsx', 'jsx', 'py', 'rs', 'go', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'kt', 'swift', 'rb', 'php', 'sh', 'bash', 'zsh', 'lua', 'sql', 'css', 'scss', 'ino', 'ipynb', 'scad'],
    data: ['json', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'xml', 'ini', 'env', 'bin', 'parquet', 'arrow', 'feather', 'sqlite', 'sqlite3', 'db', 'duckdb', 'ics', 'vcf', 'log'],
    movies: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mjpeg'],
    music: ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'mid', 'midi'],
    archives: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst'],
};
const BY_EXTENSION = new Map(Object.entries(EXTENSIONS).flatMap(([kind, exts]) => exts.map(e => [e, kind])));
const DOC_CODE_RE = /^.+\.doc\.(tsx|ts|jsx|py|rs)$/i;

/** Map a canonical `VALUE_KINDS` entry to one of `FILE_STACK_KINDS`, or null to defer to plain extension lookup. */
function stackKindForValueKind(vk) {
    if (!vk)
        return null;
    // `data.text` aggregates plain text, JSON, YAML, HTML and CSS; defer to `BY_EXTENSION` so they keep distinct stacks.
    if (vk.kind === 'data.text')
        return null;
    if (VALUE_KIND_OVERRIDES[vk.kind])
        return VALUE_KIND_OVERRIDES[vk.kind];
    if (vk.defaultSurface && SURFACE_TO_STACK_KIND[vk.defaultSurface])
        return SURFACE_TO_STACK_KIND[vk.defaultSurface];
    // Any non-plain code-as-data abstraction without a more specific surface is still a document, not plain code.
    return vk.plain ? null : 'documents';
}

/**
 * A file's stack kind (one of `FILE_STACK_KINDS`), derived from our canonical value-kind, default-opening surface,
 * and document-kind registries (`value-kinds.js`, `document-kinds.js`) plus optional resolved metadata (`options.kind`
 * from `@commandagi/node-kinds`, `options.valueKind`, `options.defaultSurface`, `options.source`, `options.mime`).
 * Plain code files (`.ts`, `.tsx`, `.js`, `.py`, `.rs`, …) only land in `'code'` when they do not match any
 * code-as-data document abstraction.
 *
 * @param {string} name
 * @param {{ kind?: string | null, valueKind?: string | null, defaultSurface?: string | null, source?: string | null, mime?: string | null }} [options]
 */
export function fileStackKind(name, options) {
    const raw = String(name ?? '');
    const base = raw.split('/').pop().toLowerCase();

    // 1. Explicit canonical valueKind or defaultSurface when caller already resolved it.
    if (options?.valueKind) {
        const fromVk = stackKindForValueKind(valueKindById(options.valueKind));
        if (fromVk)
            return fromVk;
    }
    if (options?.defaultSurface && SURFACE_TO_STACK_KIND[options.defaultSurface])
        return SURFACE_TO_STACK_KIND[options.defaultSurface];

    // 2. Source-based module manifest classification (handles suffix-less code-as-data `.tsx`/`.py`/`.rs` files).
    if (typeof options?.source === 'string' && options.source.trim()) {
        const manifest = extractModuleManifest(options.source, raw, null, { mime: options.mime ?? '' });
        if (manifest.defaultKind) {
            const fromManifest = stackKindForValueKind(valueKindById(manifest.defaultKind));
            if (fromManifest)
                return fromManifest;
        }
    }

    // 3. Canonical value-kind compound suffix / named-file lookup (`.vid.tsx`, `.3d.tsx`, `.mus.tsx`, `.process.tsx`,
    //    `world.tsx`, `definition.tsx`, `.bi.json`, …). Also normalize `.ts` compound suffixes (e.g. `foo.vid.ts`).
    const pathCandidates = base.endsWith('.ts') && base.split('.').length >= 3
        ? [raw, `${raw.slice(0, -3)}.tsx`]
        : [raw];
    for (const candidate of pathCandidates) {
        const vk = valueKindForLegacyPath(candidate);
        const fromVk = stackKindForValueKind(vk);
        if (fromVk)
            return fromVk;
    }

    // 4. Ontology / applet document kinds from `document-kinds.js` (`.rfc.tsx`, `.case.tsx`, `.contract.tsx`,
    //    `.money.tsx`, `.eval.tsx`, `.metric.tsx`, …).
    for (const candidate of pathCandidates) {
        const dk = documentKindOf(candidate);
        if (dk.document && dk.id)
            return KIND_ID_TO_STACK_KIND[dk.id] ?? 'documents';
    }

    // Keep `.doc.tsx` / `.doc.ts` / `.doc.py` / `.doc.rs` classification.
    if (DOC_CODE_RE.test(base))
        return 'documents';

    // 5. Caller-supplied resolved node kind (e.g. `@commandagi/node-kinds` `DriveFile.type` like `video-project`,
    //    `workbook`, `richtext`, `3d`), ignoring generic fallbacks (`code`, `text`, `other`) until extensions run.
    const nodeKind = typeof options?.kind === 'string' ? options.kind.toLowerCase() : '';
    if (nodeKind && KIND_ID_TO_STACK_KIND[nodeKind])
        return KIND_ID_TO_STACK_KIND[nodeKind];

    // 6. Plain file classification by extension, then canonical plain value-kind (named files like `run.json`,
    //    `records.jsonl`, `.graph.json`, or MIME type).
    const parts = base.split('.');
    if (parts.length >= 2) {
        const plainVk = valueKindForPlainFile(raw);
        const fromPlain = stackKindForValueKind(plainVk);
        if (fromPlain)
            return fromPlain;
        const ext = parts[parts.length - 1];
        const byExt = BY_EXTENSION.get(ext);
        if (byExt)
            return byExt;
    }
    if (options?.mime) {
        const fromMime = stackKindForValueKind(valueKindForPlainFile(raw, options.mime));
        if (fromMime)
            return fromMime;
    }
    if (nodeKind === 'code')
        return 'code';
    if (nodeKind === 'text')
        return 'documents';
    return 'other';
}

// ── the marketplace: maker and part family ─────────────────────────────────────────────────────────────────────────

const hasDigit = w => /\d/.test(w);
const alnum = s => s.replace(/[^\p{L}\p{N}]/gu, '').length;
/** How much of two part numbers must agree for them to be one family ("SN74L", "TPS62", "BL LP 5 SMD"). */
const FAMILY_PREFIX = 4;

/**
 * The words that name an offer's maker. A part's title is `<maker> <part number>` and its part number is the first
 * word with a digit in it, so the maker is the words before it ("Texas Instruments SN74LVC1T45DBVR"). A maker is
 * keyed by at most its first two words, so "Assmann WSW Components" and "Fischer Elektronik BL LP" key by their makers.
 * A title with no digit ("Walmart grocery delivery") keys by its first two words and keeps at least one word as its
 * rest: a service is not a part, and two services of one maker stack only when their names say so.
 */
function makerWords(title) {
    const words = String(title ?? '').trim().split(/\s+/).filter(Boolean);
    let at = words.findIndex(hasDigit);
    if (at < 0)
        at = Math.max(1, words.length - 1);
    if (at === 0)
        at = 1;
    return { words, key: words.slice(0, Math.min(at, 2)).join(' ').toLowerCase(), before: at };
}

const commonPrefix = (a, b) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase())
        i++;
    return i;
};

/**
 * The maker and part-family key of every title, for the marketplace's stacks: `{ maker, makerLabel, family,
 * familyLabel }` by index. Titles of one maker whose part numbers share at least four letters or digits from the start
 * are one family, labelled by what they share ("Texas Instruments SN74L…"). The family needs the whole listing (two
 * part numbers are a family only beside each other), so this takes every title at once.
 * @param {string[]} titles
 */
export function familyKeys(titles) {
    const parsed = titles.map(makerWords);
    const byMaker = new Map();
    parsed.forEach((p, i) => byMaker.set(p.key, [...(byMaker.get(p.key) ?? []), i]));
    const out = new Array(titles.length);
    for (const [maker, members] of byMaker) {
        // The maker's name is the words every title of it starts with, up to the first part number.
        let shared = parsed[members[0]].words.slice(0, parsed[members[0]].before);
        for (const i of members.slice(1)) {
            const w = parsed[i].words;
            let n = 0;
            while (n < shared.length && n < parsed[i].before && w[n].toLowerCase() === shared[n].toLowerCase())
                n++;
            shared = shared.slice(0, n);
        }
        if (!shared.length)
            shared = parsed[members[0]].words.slice(0, 1);
        const makerLabel = shared.join(' ');
        // Part numbers sorted: two of them share a prefix exactly as long as the shortest shared prefix of the
        // neighbours between them, so a family is a run of neighbours that each share FAMILY_PREFIX characters.
        const rests = members.map(i => ({ i, rest: parsed[i].words.slice(shared.length).join(' ') }))
            .sort((a, b) => a.rest.localeCompare(b.rest, 'en', { sensitivity: 'base' }));
        let run = [rests[0]], shares = Infinity;
        const close = () => {
            const prefix = run.length > 1 ? run[0].rest.slice(0, shares).replace(/[\s\-_/.,]+$/u, '') : run[0].rest;
            const same = run.every(r => r.rest.toLowerCase() === run[0].rest.toLowerCase());
            const familyLabel = [makerLabel, run.length > 1 && !same ? `${prefix}…` : prefix].filter(Boolean).join(' ');
            for (const r of run)
                out[r.i] = { maker, makerLabel, family: `${maker}\u0000${prefix.toLowerCase()}`, familyLabel };
        };
        for (let k = 1; k < rests.length; k++) {
            const n = commonPrefix(rests[k - 1].rest, rests[k].rest);
            if (alnum(rests[k].rest.slice(0, n)) >= FAMILY_PREFIX) {
                run.push(rests[k]);
                shares = Math.min(shares, n);
            }
            else {
                close();
                run = [rests[k]];
                shares = Infinity;
            }
        }
        close();
    }
    return out;
}

/** What the marketplace's stacks may be grouped by: the part family (default), the maker, or only the offer kind. */
export const MARKET_STACK_BY = ['family', 'maker', 'kind'];
