/**
 * What a file is, in a person's words: the kind of each document in code (`<name>.<kind>.tsx`, `.jsx`, `.py`, `.rs`,
 * or a file named by its folder: `world.tsx`, `definition.tsx`, `agent.tsx` …) and of the common plain files, with its
 * label ("Brand", "3D design") and its icon. The shell shows a file by its name without its extensions unless
 * developer mode is on (`workbench.developerMode`; docs/regions.md § file names), so a person reads "Blake · Brand",
 * never `Blake.brand.tsx`. Pure: no DOM.
 *
 * `declared` marks a kind whose file declares an ontology document (packages/domain/document/code/declared.ts
 * `codeFormatOf`; the value is its format there). `scripts/checks/check-document-surfaces.mjs` holds this table to that
 * function and to the SDK's kinds, and refuses a kind that has no surface in the shell's editor registry.
 */
import { CODE, codeFile } from './catalogs.js';
import { isDashboardPath } from './dashboards.js';

const ALL = ['tsx', 'jsx', 'py', 'rs'];
/**
 * Each kind: `id`, `heads` (the second extensions: `brand` for `<name>.brand.tsx`), `names` (a file named by its
 * folder: `world` for `world.tsx`), `langs` (the languages, when not all four), `label`, `icon` (a glyph of icons.js).
 */
export const DOCUMENT_KINDS = Object.freeze([
    // The ontology's documents in code (declared.ts codeFormatOf).
    { id: 'world', names: ['world'], label: 'World', icon: 'globe', declared: 'world' },
    { id: 'device', names: ['definition'], label: 'Device', icon: 'cpu', declared: 'device' },
    { id: 'firmware', names: ['firmware'], heads: ['firmware'], label: 'Firmware', icon: 'cpu', declared: 'firmware' },
    { id: 'dashboard', heads: ['dashboard'], label: 'Dashboard', icon: 'grid', declared: 'dashboard' },
    { id: 'geo', heads: ['geo'], label: 'Geo project', icon: 'globe', declared: 'geo' },
    { id: 'shock', heads: ['shock'], label: 'Shock', icon: 'zap', declared: 'shock' },
    { id: 'scenario', heads: ['scenario'], label: 'Scenario', icon: 'globe', declared: 'scenario' },
    { id: 'geomodel', heads: ['geomodel'], label: 'Geo model', icon: 'globe', declared: 'geomodel' },
    { id: 'geoparams', heads: ['geoparams'], label: 'Geo parameters', icon: 'sliders', declared: 'geoparams' },
    { id: 'geolayer', heads: ['geolayer'], label: 'Geo layer', icon: 'layers', declared: 'geolayer' },
    { id: 'geoformula', heads: ['geoformula'], label: 'Geo formula', icon: 'braces', declared: 'geoformula' },
    { id: 'geoview', heads: ['geoview'], label: 'Geo view', icon: 'eye', declared: 'geoview' },
    { id: 'georeport', heads: ['georeport'], label: 'Geo report', icon: 'doc', declared: 'georeport' },
    { id: 'geograph', heads: ['geograph'], label: 'Geo graph', icon: 'graph', declared: 'geograph' },
    { id: 'opgraph', heads: ['opgraph'], label: 'Node graph', icon: 'nodes', declared: 'opgraph' },
    { id: 'task', heads: ['task'], label: 'Task', icon: 'check', declared: 'task' },
    { id: 'project', heads: ['project'], label: 'Project', icon: 'compass', declared: 'project' },
    { id: 'script', heads: ['script'], label: 'Automation', icon: 'zap', declared: 'script' },
    { id: 'triggers', names: ['triggers'], label: 'Triggers', icon: 'zap', declared: 'triggers' },
    { id: 'mounts', names: ['mounts'], label: 'Connected folders', icon: 'folder', declared: 'mounts' },
    { id: 'attachments', names: ['attachments'], langs: ['tsx', 'jsx'], label: 'Attachments', icon: 'paperclip', declared: 'attachments' },
    { id: 'routing', names: ['routing'], label: 'Routing', icon: 'network', declared: 'routing' },
    { id: 'agent', names: ['agent'], label: 'Agent', icon: 'bot', declared: 'agent' },
    { id: 'harness', names: ['harness'], label: 'Agent harness', icon: 'bot', declared: 'harness' },
    { id: 'skill', names: ['skill'], label: 'Skill', icon: 'sparkles', declared: 'skill' },
    { id: 'cam', heads: ['cam'], label: 'Machining setup', icon: 'crosshair', declared: 'cam' },
    { id: 'slice', heads: ['slice'], label: 'Print setup', icon: 'printer', declared: 'slice' },
    { id: 'study', heads: ['study'], label: 'Study', icon: 'atom', declared: 'study' },
    { id: 'testplan', heads: ['testplan'], label: 'Test plan', icon: 'checks', declared: 'testplan' },
    { id: 'rollout', heads: ['rollout'], label: 'Rollout', icon: 'upload', declared: 'rollout' },
    { id: 'contract', heads: ['contract'], label: 'Contract', icon: 'contract', declared: 'contract' },
    { id: 'instance', heads: ['instance'], label: 'Product instance', icon: 'tag', declared: 'instance' },
    { id: 'requirements', heads: ['req'], label: 'Requirements', icon: 'list', declared: 'requirements' },
    { id: 'system', heads: ['system'], label: 'System', icon: 'nodes', declared: 'system' },
    { id: 'interface', heads: ['interface'], label: 'Interface', icon: 'link', declared: 'interface' },
    { id: 'flow', heads: ['flow'], label: 'Flow', icon: 'path', declared: 'flow' },
    { id: 'release', heads: ['release'], label: 'Release', icon: 'box', declared: 'release' },
    { id: 'calibration', heads: ['calibration'], label: 'Calibration', icon: 'crosshair', declared: 'calibration' },
    { id: 'letter', heads: ['letter'], label: 'Letter', icon: 'mail', declared: 'letter' },
    { id: 'postcard', heads: ['postcard'], label: 'Postcard', icon: 'mail', declared: 'postcard' },
    { id: 'brand', heads: ['brand'], label: 'Brand', icon: 'flag', declared: 'brand' },
    { id: 'supplier', heads: ['supplier'], label: 'Supplier', icon: 'store', declared: 'supplier' },
    { id: 'logistics', heads: ['logistics'], label: 'Logistics plan', icon: 'path', declared: 'logistics' },
    { id: 'pdf-code', heads: ['pdf'], label: 'PDF', icon: 'pdf', declared: 'pdf' },
    { id: 'scout', heads: ['scout'], label: 'Scout', icon: 'telescope', declared: 'scout' },
    { id: 'replacement', heads: ['replacement'], label: 'Replacement', icon: 'replace', declared: 'replacement' },
    { id: 'product', heads: ['product'], label: 'Product', icon: 'store', declared: 'product' },
    { id: 'cart', heads: ['cart'], label: 'Cart', icon: 'store', declared: 'cart' },
    { id: 'storefront', heads: ['storefront'], label: 'Storefront', icon: 'store', declared: 'storefront' },
    { id: 'money', heads: ['money'], label: 'Money account', icon: 'bank', declared: 'money' },
    { id: 'opportunity', heads: ['opportunity'], label: 'Opportunity', icon: 'crosshair', declared: 'opportunity' },
    { id: 'experiment', heads: ['experiment'], label: 'Experiment', icon: 'flask', declared: 'experiment' },
    { id: 'optimize', heads: ['optimize'], langs: ['tsx', 'jsx'], label: 'Optimization', icon: 'chart', declared: 'optimize' },
    { id: 'eval', heads: ['eval'], label: 'Eval', icon: 'checks', declared: 'eval' },
    { id: 'metric', heads: ['metric'], label: 'Metric', icon: 'chart', declared: 'metric' },
    { id: 'market', heads: ['market'], langs: ['tsx', 'py', 'rs'], label: 'Market', icon: 'wallet', declared: 'market' },
    // A remote API as a folder tree, which a mount names (docs/namespace.md § connectors); it opens in Code.
    { id: 'connector', heads: ['connector'], label: 'Connector', icon: 'folder', declared: 'connector' },
    // The applets' documents in code (their apps in packages/appkit/workbench/apps.json).
    { id: '3d', heads: ['3d'], label: '3D design', icon: 'box' },
    { id: 'schematic', heads: ['sch'], label: 'Schematic', icon: 'circuit' },
    { id: 'board', heads: ['pcb'], label: 'Circuit board', icon: 'circuit' },
    { id: 'video-project', heads: ['vid'], label: 'Video', icon: 'film' },
    { id: 'music', heads: ['mus'], label: 'Song', icon: 'music' },
    { id: 'paint', heads: ['paint'], label: 'Painting', icon: 'brush' },
    { id: 'photo', heads: ['img'], label: 'Photo', icon: 'camera' },
    { id: 'drawing', heads: ['draw'], label: 'Drawing', icon: 'drawing' },
    { id: 'nest', heads: ['nest'], label: 'Cutting layout', icon: 'grid' },
    { id: 'workbook', heads: ['sheet'], label: 'Spreadsheet', icon: 'grid' },
    { id: 'richtext', heads: ['page'], label: 'Document', icon: 'doc' },
    { id: 'deck', heads: ['deck'], label: 'Slides', icon: 'slides' },
    { id: 'rfc', heads: ['rfc'], label: 'Proposal', icon: 'scroll' },
    { id: 'case', heads: ['case'], label: 'Case', icon: 'scroll' },
    { id: 'company', heads: ['company'], label: 'Company', icon: 'briefcase' },
]);

/** The plain files a person meets most, by their one extension. Any other extension reads "<EXT> file". */
const PLAIN = [
    ['image', 'Image', 'image', 'png jpg jpeg webp gif bmp svg ico avif heic'],
    ['video', 'Video', 'film', 'mp4 webm mov m4v mkv avi mjpeg'],
    ['audio', 'Audio', 'music', 'mp3 wav m4a aac ogg flac opus mid midi'],
    ['pdf', 'PDF', 'pdf', 'pdf'],
    ['markdown', 'Markdown', 'doc', 'md markdown mdx'],
    ['text', 'Text', 'doc', 'txt text log'],
    ['table', 'Table', 'grid', 'csv tsv'],
    ['spreadsheet', 'Spreadsheet', 'grid', 'xlsx xls ods'],
    ['document', 'Document', 'doc', 'docx odt rtf'],
    ['model', '3D model', 'box', 'step stp iges igs stl glb gltf obj ply 3mf fbx usd usda usdc usdz'],
    ['gcode', 'G-code', 'printer', 'gcode gco nc ngc'],
    ['calendar', 'Calendar', 'calendar', 'ics'],
    ['contact', 'Contact', 'user', 'vcf'],
    ['notebook', 'Notebook', 'notebook', 'ipynb'],
    ['web-page', 'Web page', 'browser', 'html htm'],
    ['data', 'Data', 'braces', 'json jsonl ndjson yaml yml toml'],
    ['records', 'Recording', 'database', 'bin parquet sqlite db'],
    ['archive', 'Archive', 'folder', 'zip gz tgz 7z tar'],
    ['font', 'Font', 'type', 'ttf otf woff woff2'],
    ['kicad', 'KiCad file', 'circuit', 'kicad_sch kicad_pcb kicad_pro'],
    ['code', 'Code', 'code', 'js mjs cjs ts mts cts jsx tsx py rs go c cc cpp h hpp java kt swift rb php lua cs sh css scss sql xml scad'],
];
const PLAIN_BY_EXT = new Map(PLAIN.flatMap(([id, label, icon, exts]) => exts.split(' ').map(x => [x, Object.freeze({ id, label, icon })])));
const LANG = new RegExp(`\\.(${CODE})$`, 'i');

/**
 * What `name` (a file name or a path) is: { id, label, icon, ext, stem, document, declared? }. `ext` is every extension
 * the shell hides (`.brand.tsx`), `stem` the name without it (`Blake`); a file named by its folder takes the folder's
 * name as its stem (`worlds/press/world.tsx` is "press"), as an empty file's document does (declared.ts codeStem).
 * `document` is true for a document in code. A dot file (`.env`) or a name with no extension is its own stem, kind null.
 */
export function kindOf(path) {
    const parts = String(path ?? '').split('/'), name = parts.pop() ?? '', folder = parts.pop() ?? '';
    const lang = LANG.exec(name)?.[1]?.toLowerCase();
    if (lang) {
        const base = name.slice(0, -lang.length - 1), lower = base.toLowerCase();
        for (const k of DOCUMENT_KINDS) {
            if (k.langs && !k.langs.includes(lang))
                continue;
            if (k.names?.includes(lower))
                return { ...pick(k), ext: name.slice(base.length), stem: folder || base, named: true, document: true };
            const head = k.heads?.find(x => lower.endsWith(`.${x}`) && lower.length > x.length + 1);
            if (head)
                return { ...pick(k), ext: name.slice(base.length - head.length - 1), stem: base.slice(0, -head.length - 1), document: true };
        }
    }
    const dot = name.lastIndexOf('.');
    if (dot <= 0)
        return { id: null, label: null, icon: 'file', ext: '', stem: name, document: false };
    const ext = name.slice(dot + 1).toLowerCase(), plain = PLAIN_BY_EXT.get(ext);
    // A site's front page is named by its site: `bakery/index.html` reads "bakery", as `worlds/press/world.tsx` reads
    // "press". Every site has an index.html, so the name alone told two sites' pages apart by nothing.
    if (folder && /^index\.html?$/i.test(name))
        return { id: plain?.id ?? `ext:${ext}`, label: plain?.label ?? null, icon: plain?.icon ?? 'file', ext: name.slice(dot), stem: folder, named: true, extName: ext.toUpperCase(), document: false };
    return { id: plain?.id ?? `ext:${ext}`, label: plain?.label ?? null, icon: plain?.icon ?? 'file', ext: name.slice(dot), stem: name.slice(0, dot), extName: ext.toUpperCase(), document: false };
}
const pick = k => ({ id: k.id, label: k.label, icon: k.icon, ...(k.declared ? { declared: k.declared } : {}) });

/** The declared format of a file (a format of declared.ts `codeFormatOf`), or null. */
export const declaredFormatOf = path => kindOf(path).declared ?? null;

/** The name the shell shows for `path`: the whole name in developer mode, else its stem. */
export function displayName(path, { developer = false } = {}) {
    const name = String(path ?? '').split('/').pop() ?? '';
    return developer ? name : kindOf(path).stem || name;
}

/**
 * Of a list of paths shown together (one folder's listing, the open tabs), the ones that would read alike without
 * their extensions: a Set of those paths. Each shows its kind label beside its name, so they stay apart.
 */
export function collisions(paths, { developer = false } = {}) {
    if (developer)
        return new Set();
    const by = new Map();
    for (const p of paths) {
        const key = displayName(p).toLowerCase();
        by.set(key, [...(by.get(key) ?? []), p]);
    }
    return new Set([...by.values()].filter(l => l.length > 1).flat());
}

/**
 * The name a rename writes, from what the person typed (`typed`) and the file's name now (`was`). A rename never
 * loses the extension: outside developer mode the person names the stem, and the kind's extension is put back; in
 * developer mode a typed name with an extension of its own is taken as it is, and one with none keeps the old one.
 */
export function renamedTo(typed, was, { developer = false } = {}) {
    const name = String(typed ?? '').trim(), k = kindOf(was);
    // A file named by its folder (world.tsx) keeps its name: its folder is what a person renames.
    if (k.named)
        return String(was ?? '').split('/').pop();
    if (!name || !k.ext)
        return name;
    if (name.toLowerCase().endsWith(k.ext.toLowerCase()) && name.length > k.ext.length)
        return name;
    if (developer && name.lastIndexOf('.') > 0)
        return name;
    return name + k.ext;
}

/** A world in its folder (`worlds/<name>/world.tsx`): the shell opens it in the world view. */
export const opensAsWorld = path => codeFile('(^|/)worlds/[^/]+/world').test(String(path ?? ''));
/** A device's definition in its folder (`devices/<name>/definition.tsx`): the shell opens it in the devices view. */
export const opensAsDefinition = path => codeFile('(^|/)devices/[^/]+/definition').test(String(path ?? ''));
/**
 * The view of the shell's own that a file opens in before any editor is asked (app.js openFileAt): `dashboard` (a
 * `.dashboard.tsx` opens as the tab it lays out), `world`, `definition`, or null.
 */
export const shellViewOf = path => isDashboardPath(path) ? 'dashboard' : opensAsWorld(path) ? 'world' : opensAsDefinition(path) ? 'definition' : null;
