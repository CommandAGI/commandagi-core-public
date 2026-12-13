/**
 * Which files have a picture, and which preview draws it (docs/suggestions.md § previews). Pure, and the one table:
 * the workbench draws a file with the preview registered under the first row that matches its name
 * (packages/appkit/workbench/previews.js), the Drive's renderer stores a picture for exactly the rows that draw one
 * (api-worker drive-thumbnail.ts), and a tile asks it before it waits for a picture. tests/workbench/previews.test.mjs
 * holds it to the editors: every row is drawn, and every file an editor with a preview opens has a row.
 *
 *   id     the preview that draws the file: a shell view's id or an editor's id (registerPreview)
 *   paths  patterns of the whole path (`runs/<run>/streams/<stream>@<replica>/records.jsonl`), for files named by where they are
 *   names  whole file names, lowercase (`world.tsx`)
 *   ends   endings of the file name, lowercase (`.png`, `.dashboard.tsx`); a name is longer than its ending
 *   draws  'picture': an image (the Drive draws it when it is asked for, and stores a browser's picture as the
 *                     file's `.thumb`)
 *          'text': the first lines, which a tile draws as live text (the Drive stores nothing)
 *   plain  true: the Drive draws its picture as SVG from the file's text, with no browser and nothing stored
 *          (packages/appkit/workbench/plain-pictures.js); a file of the row it cannot draw so (an `.xlsx`, a frames
 *          `data.bin`) is drawn by the browser
 *
 * A file that no row matches has no picture: a tile shows its glyph. More specific rows come first.
 */
/** A document in code: its kind's ending in each language (`code('3d')`: `.3d.tsx`, `.3d.py` …). */
const code = (...kinds) => kinds.flatMap(k => ['.tsx', '.jsx', '.py', '.rs'].map(l => `.${k}${l}`));
const names = base => ['.tsx', '.jsx', '.py', '.rs'].map(l => `${base}${l}`);
export const PREVIEWS = Object.freeze([
    // The shell's views (shell-previews.js): the ontology's files and the documents the shell opens itself.
    { id: 'world', names: names('world'), draws: 'picture' },
    { id: 'definition', names: names('definition'), draws: 'picture' },
    { id: 'run', names: ['run.json'], draws: 'picture', plain: true },
    { id: 'dashboard', ends: code('dashboard'), draws: 'picture' },
    { id: 'task', ends: code('task'), draws: 'picture' },
    // A site's folder (docs/site-hosting.md): its site.json stands for the site, and its picture is the front page.
    { id: 'site', names: ['site.json'], draws: 'picture' },
    // Files named by where they are, before any ending.
    { id: 'stream', paths: ['(?:^|/)runs/[^/]+/streams/[^/@]+@[a-z0-9][a-z0-9-]*/(?:records\\.jsonl|stream\\.json|data\\.bin)$'], draws: 'picture', plain: true },
    { id: 'phone', paths: ['(?:^|/)phone/\\+\\d+/\\+\\d+\\.jsonl$'], draws: 'text' },
    // Documents in code, by their kind.
    { id: '3d', ends: [...code('3d', 'cam', 'slice', 'study'), '.step', '.stp', '.iges', '.igs', '.fcstd', '.wrl', '.vrml', '.blend', '.ply', '.3mf', '.fbx', '.dae', '.usd', '.usda', '.usdc', '.usdz', '.mol', '.sdf', '.mol2', '.xyz', '.pdb', '.ent', '.cif', '.mmcif'], draws: 'picture' },
    { id: 'eda', ends: [...code('sch', 'pcb'), '.kicad_sch', '.kicad_pcb', '.kicad_pro', '.kicad_sym', '.kicad_mod'], draws: 'picture' },
    { id: 'draw', ends: code('draw', 'nest'), draws: 'picture' },
    { id: 'paint', ends: code('paint', 'img'), draws: 'picture' },
    { id: 'postal', ends: code('letter', 'postcard'), draws: 'picture' },
    { id: 'pdf', ends: [...code('pdf'), '.pdf'], draws: 'picture' },
    { id: 'docs', ends: [...code('page'), '.mdx'], draws: 'picture' },
    { id: 'decks', ends: [...code('deck'), '.pptx'], draws: 'picture' },
    { id: 'sheets', ends: [...code('sheet'), '.xls', '.ods'], draws: 'picture' },
    { id: 'video-editor', ends: code('vid'), draws: 'picture' },
    { id: 'music', ends: code('mus'), draws: 'picture' },
    { id: 'geoeconomics', ends: code('geo'), draws: 'picture' },
    { id: 'market', ends: ['.market.tsx', '.market.py', '.market.rs'], draws: 'picture' },
    { id: 'graph-explorer', ends: ['.graph.json'], draws: 'picture' },
    { id: 'trials', ends: ['.trials.json'], draws: 'picture' },
    // Files by their ending: each drawn by the editor that opens it by default.
    { id: 'image', ends: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'], draws: 'picture' },
    { id: 'video', ends: ['.mp4', '.m4v', '.webm', '.mov', '.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.mjpeg'], draws: 'picture' },
    { id: 'font', ends: ['.ttf', '.otf', '.woff', '.woff2'], draws: 'picture' },
    { id: 'model', ends: ['.glb', '.gltf', '.stl', '.obj'], draws: 'picture' },
    { id: 'gcode', ends: ['.gcode', '.nc', '.tap', '.ngc', '.gco'], draws: 'picture' },
    { id: 'gerber', ends: ['.gbr', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gtp', '.gbp', '.gm1', '.gko', '.drl', '.xln', '.exc'], draws: 'picture' },
    { id: 'table', ends: ['.csv', '.tsv', '.xlsx'], draws: 'picture', plain: true },
    { id: 'databases', ends: ['.sqlite', '.sqlite3', '.db', '.duckdb'], draws: 'picture' },
    { id: 'datasets', ends: ['.parquet', '.arrow', '.feather', '.ndjson'], draws: 'picture' },
    { id: 'chart', ends: ['.bin'], draws: 'picture' },
    { id: 'richdoc', ends: ['.docx'], draws: 'picture' },
    { id: 'doc', ends: ['.md', '.markdown'], draws: 'picture', plain: true },
    { id: 'rtf', ends: ['.rtf'], draws: 'picture', plain: true },
    { id: 'calendar-view', ends: ['.ics'], draws: 'picture' },
    { id: 'mail', ends: ['.mbox', '.eml'], draws: 'picture' },
    { id: 'text', ends: ['.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.log', '.xml', '.html', '.css', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.rs', '.sh', '.scad', '.c', '.h', '.cpp', '.hpp', '.go', '.java', '.rb', '.lua', '.sql', '.tex'], draws: 'text' },
].map(row => Object.freeze({ ...row, ...(row.paths ? { paths: Object.freeze(row.paths.map(p => new RegExp(p, 'i'))) } : {}) })));

import { extractModuleManifest, valueKindById } from './value-kinds.js';

const nameOf = path => String(path ?? '').split('/').pop().toLowerCase();
/**
 * The row that draws `path` (a path or an address), or null: it has no picture.
 *
 * Accepts optional `{ kind, source, evalGraph, mime }`:
 *   - When `kind` is supplied, resolves through canonical `VALUE_KINDS` first.
 *   - When `source` or `evalGraph` is supplied, extracts the module manifest (`defaultKind`) via `value-kinds.js`
 *     so plain code files (`turbofan.tsx` exporting `<design>`, `hero-film.tsx` exporting `<video>`) dispatch to
 *     their real preview row without needing compound extensions, while pure helper modules (`kit/sheet.tsx` with no
 *     default export) fall through cleanly to `text`.
 *   - 1-arg `previewOf(path)` keeps its exact path-matching behavior.
 */
export function previewOf(path, opts = null) {
    if (opts && typeof opts === 'object') {
        if (typeof opts.kind === 'string' && opts.kind) {
            const vk = valueKindById(opts.kind);
            if (vk?.previewId) {
                const row = previewRow(vk.previewId);
                if (row) return row;
            }
        }
        if (typeof opts.source === 'string' || (opts.evalGraph && typeof opts.evalGraph === 'object')) {
            const manifest = extractModuleManifest(opts.source, path, opts.evalGraph ?? null, { mime: opts.mime ?? '' });
            if (manifest.defaultKind) {
                const vk = valueKindById(manifest.defaultKind);
                if (vk?.previewId) {
                    const row = previewRow(vk.previewId);
                    if (row) return row;
                }
            }
        }
    }
    const whole = String(path ?? '').replace(/^[a-z]+:\/\/[^/]*/, ''), name = nameOf(path);
    return PREVIEWS.find(r => r.paths?.some(p => p.test(whole)) || r.names?.includes(name) || r.ends?.some(e => name.length > e.length && name.endsWith(e))) ?? null;
}
/** The row named `id`, or null. */
export const previewRow = id => PREVIEWS.find(r => r.id === id) ?? null;

/**
 * The workbench's preview page (served beside `/`): `PREVIEW_PAGE?file=<address>&width=<px>&height=<px>&theme=<t>`.
 * It draws the file with `preview` into `[data-preview-subject]` and sets `window.__thumbReady`, or
 * `window.__thumbFailed` with `window.__thumbError`. The Drive's renderer opens it at PREVIEW_SIZE once, and draws the
 * other theme in the same page (`window.__thumbTheme(theme)`).
 */
export const PREVIEW_PAGE = '/preview.html';
export const PREVIEW_SIZE = Object.freeze({ width: 640, height: 480 });
/**
 * The card a share link's unfurl shows (docs/shares.md § link previews): the shape social cards ask for. A Worker has
 * no image compositor, so the card is drawn by the renderer that draws pictures — the preview page at this size, with
 * a brand band and the link's title around the file's own picture (`cardPageUrl`).
 */
export const SHARE_CARD_SIZE = Object.freeze({ width: 1200, height: 630 });
/**
 * A stale stored picture is drawn again at most once per file in this time (api worker preview-renderer-do.ts): a
 * person who saves and then looks gets the new picture at once, and a file written and looked at all the time costs
 * at most twelve browser draws an hour.
 */
export const PREVIEW_REDRAW_MS = 5 * 60_000;
/** The themes a picture is drawn in: the shell's two. The Drive stores one picture of each. */
export const PREVIEW_THEMES = Object.freeze(['dark', 'light']);
/** `theme` when it is one of PREVIEW_THEMES, else the shell's default, dark. */
export const previewTheme = theme => PREVIEW_THEMES.includes(theme) ? theme : 'dark';
export const previewPageUrl = (address, { width, height } = PREVIEW_SIZE, theme = 'dark') => `${PREVIEW_PAGE}?${new URLSearchParams({ file: address, width: String(width), height: String(height), theme: previewTheme(theme) })}`;
/**
 * The card page (docs/shares.md § link previews): the preview page at SHARE_CARD_SIZE in its card layout, showing
 * `address`'s picture with `title` beneath it and "shared by <by>" beside the brand. One picture serves every visitor
 * of the link, so its few words are the same for all of them.
 */
export const cardPageUrl = (address, { title = '', by = '' } = {}, theme = 'light') => `${PREVIEW_PAGE}?${new URLSearchParams({
    file: address, width: String(SHARE_CARD_SIZE.width), height: String(SHARE_CARD_SIZE.height), theme: previewTheme(theme),
    card: '1', title: String(title ?? ''), by: String(by ?? ''),
})}`;
/**
 * True when the page at `href` is the preview page `url` asked for: the same file, size and theme. The path is not
 * compared: a site may serve the page under another path (Workers static assets answer `/preview.html` with a 307 to
 * `/preview`, and the query goes with it).
 */
export function samePreviewPage(href, url) {
    const query = u => { try { const q = new URL(u, 'https://x.invalid').searchParams; return ['file', 'width', 'height', 'theme'].map(k => q.get(k)); } catch { return null; } };
    const a = query(href), b = query(url);
    return !!a && !!b && a[0] !== null && a.every((v, i) => v === b[i]);
}
/** The ending of a file's stored picture in `theme`, after the file's own key: `.thumb` (dark) or `.thumb.light`. */
export const thumbSuffix = theme => previewTheme(theme) === 'dark' ? '.thumb' : `.thumb.${theme}`;
/**
 * The cookie that carries the Drive renderer's read-only credential to the preview page. The API sets it on the
 * renderer's browser; the site's worker forwards it to the API as the bearer of the page's reads.
 */
export const PREVIEW_COOKIE = 'cagi_preview';
