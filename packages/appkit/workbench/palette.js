/**
 * The palette: one keyboard-first box over the centre. The input's first character sets the mode (as in VS Code):
 *   ">…"  commands (Mod+Shift+P), ranked by core/commands.js over the shell registry (client/commands.js)
 *   "…"   quick-open over the project's files (Mod+P); Enter opens, Mod+Enter opens in a split to the right. Signed in,
 *         it also finds the account's cloud files (`opts.cloud`) after a typing pause, ranked with the project's and
 *         marked with their drive; a cloud file opens from the cloud.
 * Typing or deleting ">" switches mode. ↑/↓ move, Enter runs, Escape (or a press outside) closes.
 * Only the input is selectable. Hovering a file row warms the editor that would open it.
 *
 * The file list is walked once per project and kept (stale-while-revalidate): the palette shows it at once and
 * re-walks in the background when it is older than a few seconds.
 */
import { h } from './dom.js';
import { commandLabel, rankFileLists } from '../../domain/world/commands.js';
import { keyLabel } from '../../domain/world/keybindings.js';
import { l10n } from './i18n.js';
import { developerMode, kindLabel, shownName } from './file-names.js';
const index = new Map(); // key → { paths, at, pending }
const FRESH_MS = 5000, LIMIT = 200, CLOUD_PAUSE_MS = 250;
/** The project's file paths for `key` (the project); `list()` walks it. Returns { paths | null, fresh: Promise<paths> }. */
export function projectFiles(key, list) {
    const e = index.get(key) ?? { paths: null, at: 0, pending: null };
    index.set(key, e);
    if (!e.pending && Date.now() - e.at > FRESH_MS)
        e.pending = Promise.resolve().then(list).then(paths => { e.paths = paths; e.at = Date.now(); return paths; }).finally(() => { e.pending = null; });
    return { paths: e.paths, fresh: e.pending ?? Promise.resolve(e.paths) };
}
/**
 * Matches for `query` that lie outside the files this palette lists, counted in the lists other folders already
 * cached (no walk): a folder below the scope (the scope at a drive root holds only what its budget walked) or above it
 * (the scope is one folder of it). → { folder (an address), count } for the folder with the most, else null.
 * `scope` is the scope's folder address; `held` its listed paths.
 */
export function matchesElsewhere(scope, query, held) {
    if (!scope || !String(query ?? '').trim())
        return null;
    const have = new Set(held ?? []);
    let best = null;
    for (const [key, e] of index) {
        if (!e.paths || key === scope || !key.includes('://'))
            continue;
        let paths;
        if (key.startsWith(scope + '/')) {
            const base = key.slice(scope.length + 1) + '/';
            paths = e.paths.filter(p => !have.has(base + p));
        }
        else if (scope.startsWith(key + '/')) {
            const inside = scope.slice(key.length + 1) + '/';
            paths = e.paths.filter(p => !p.startsWith(inside));
        }
        else
            continue;
        const count = rankFileLists([{ where: 'project', paths }], query, { limit: Infinity }).length;
        if (count && (!best || count > best.count))
            best = { folder: key, count };
    }
    return best;
}
/** Drops the cached list (a file was written or the project changed). */
export function forgetFiles(key) { index.delete(key); }
let open = null;
const kbd = keys => (keys ?? []).slice(0, 1).map(k => h('kbd', {}, keyLabel(typeof k === 'string' ? k : k.key, { mac: /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') })));
/** Text with matched characters marked. */
function marked(text, positions, from = 0) {
    const set = new Set(positions), out = [];
    let run = '', on = false;
    const flush = () => { if (run)
        out.push(on ? h('b', {}, run) : run); run = ''; };
    for (let i = 0; i < text.length; i++) {
        const m = set.has(i + from);
        if (m !== on) {
            flush();
            on = m;
        }
        run += text[i];
    }
    flush();
    return out;
}
let styles = null;
function ensureStyles() {
    const href = new URL('./palette.css', import.meta.url).href;
    if (styles || [...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href))
        return;
    styles = h('link', { rel: 'stylesheet', href });
    document.head.append(styles);
}
/**
 * Opens (or re-aims) the palette. `mode`: 'commands' | 'files'.
 * opts: { commands: registry, context() → ctx, keysFor?(command id) → the keymap's keys, openParams?(command) (a command with `params`:
 *         its op panel), files: { key, address?, list() → Promise<paths> }, recent() → paths,
 *         openFolder?(address): with files.address, one hint row counts the matches outside the scope (in the lists other
 *         folders have cached) and opens their folder,
 *         openPath(path, { split }), warmPath(path), onError(message),
 *         initialMode?: 'commands' | 'files', initialQuery?: string, onChange?: ({ open, mode, query }) => void,
 *         cloud?: { key, name, list() → Promise<paths>, open(path, { split }) } — the signed-in account's files; absent signed out }
 */
export function openPalette(mode, opts) {
    ensureStyles();
    const startMode = opts?.initialMode ?? mode ?? 'files';
    const rawInitial = typeof opts?.initialQuery === 'string' ? opts.initialQuery : '';
    const initialValue = startMode === 'commands' ? (rawInitial.startsWith('>') ? rawInitial : `>${rawInitial}`) : rawInitial;
    if (open) {
        open.setQuery(initialValue);
        return open;
    }
    const restore = document.activeElement;
    const input = h('input', { class: 'palette-input', spellcheck: false, autocomplete: 'off', 'aria-label': l10n('workbench.ui.command-palette', 'Command palette'), role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list' });
    const list = h('div', { class: 'palette-list', id: 'palette-list', role: 'listbox' }), foot = h('div', { class: 'palette-foot' });
    const box = h('div', { class: 'palette', role: 'dialog', 'aria-label': l10n('workbench.ui.command-palette', 'Command palette') }, input, list, foot);
    const scrim = h('div', { class: 'palette-scrim', onPointerdown: e => { if (e.target === scrim)
            close(); } }, box);
    let rows = [], active = 0, queued = null, files = null, loading = false, cloudFiles = null, cloudLoading = false, cloudFailed = null, cloudTimer = 0;
    const commandsMode = () => input.value.startsWith('>');
    function items() {
        if (commandsMode())
            return opts.commands.search(input.value.slice(1), opts.context()).slice(0, LIMIT).map(({ command, positions }) => ({ kind: 'command', command, label: (opts.commands.label ?? commandLabel)(command), positions }));
        return rankFileLists([{ where: 'project', paths: files }, ...(opts.cloud ? [{ where: 'cloud', paths: cloudFiles }] : [])], input.value, { limit: LIMIT, recent: opts.recent?.() ?? [] })
            .map(({ path, positions, where }) => ({ kind: 'file', path, positions, where }));
    }
    function paint() {
        rows = items();
        active = Math.max(0, Math.min(active, rows.length - 1));
        list.replaceChildren(...rows.map((it, i) => {
            const row = h('div', { class: 'palette-row' + (i === active ? ' active' : ''), role: 'option', id: `palette-${i}`, 'data-command': it.kind === 'command' ? it.command.id : null, 'data-path': it.kind === 'file' ? it.path : null, 'aria-selected': String(i === active), onPointermove: () => { if (active !== i)
                    select(i); }, onPointerenter: () => { if (it.kind === 'file' && it.where !== 'cloud')
                    opts.warmPath?.(it.path); }, onClick: e => pick(i, e) });
            if (it.kind === 'command')
                row.append(h('span', { class: 'palette-label' }, marked(it.label, it.positions)), ...kbd(opts.keysFor ? opts.keysFor(it.command.id) : it.command.keys));
            else {
                // The file by its shown name (file-names.js); a match is marked where the name starts the file's name.
                const cut = it.path.lastIndexOf('/') + 1, shown = shownName(it.path), whole = it.path.slice(cut);
                row.append(h('span', { class: 'palette-label' }, marked(shown, whole.startsWith(shown) ? it.positions : [], cut), kindLabel(it.path) && !developerMode() ? h('small', { class: 'file-kind' }, ` ${kindLabel(it.path)}`) : null), h('span', { class: 'palette-path' }, marked(it.path.slice(0, Math.max(0, cut - 1)), it.positions)));
                if (it.where === 'cloud')
                    row.append(h('span', { class: 'palette-where', title: opts.cloud.name }, l10n('workbench.ui.palette-cloud', 'Cloud')));
                row.dataset.where = it.where;
            }
            return row;
        }));
        if (!rows.length)
            list.append(h('div', { class: 'palette-empty' }, queued ? l10n('workbench.ui.palette-enter-waiting', 'Enter opens the first match when the files are listed…') : commandsMode() ? l10n('workbench.ui.no-matching-commands', 'No matching commands') : loading && !files ? l10n('workbench.ui.listing-project-files', 'Listing project files…') : files ? l10n('workbench.ui.no-matching-files', 'No matching files') : l10n('workbench.ui.no-files', 'No files')));
        const more = !commandsMode() && opts.openFolder ? matchesElsewhere(opts.files?.address, input.value, files) : null;
        if (more)
            list.append(h('button', { class: 'palette-more', type: 'button', 'data-folder': more.folder, onClick: () => { close(false); Promise.resolve(opts.openFolder(more.folder)).catch(err => opts.onError?.(err.message ?? String(err))); } }, l10n('workbench.ui.palette-more-in-folder', '{count} more in {folder} — open folder', { count: more.count, folder: more.folder.split('/').pop() || more.folder })));
        input.setAttribute('aria-activedescendant', rows.length ? `palette-${active}` : '');
        foot.textContent = commandsMode() ? l10n('workbench.ui.palette-foot-commands', '↑↓ select · enter run · esc close · delete ">" for files') : l10n('workbench.ui.palette-foot-files', '↑↓ select · enter open · {mod}enter open to the right · ">" for commands{loading, select, yes { · refreshing…} other {}}', { mod: /Mac/.test(navigator.platform) ? '⌘' : 'ctrl+', loading: loading ? 'yes' : 'no' })
            + (!opts.cloud ? '' : cloudLoading ? l10n('workbench.ui.palette-foot-cloud-listing', ' · listing {name}…', { name: opts.cloud.name }) : cloudFailed ? l10n('workbench.ui.palette-foot-cloud-failed', ' · {name}: {message}', { name: opts.cloud.name, message: cloudFailed }) : cloudFiles ? l10n('workbench.ui.palette-foot-cloud', ' · and {name}', { name: opts.cloud.name }) : '');
        list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }
    function select(i) {
        active = i;
        list.querySelectorAll('.palette-row').forEach((r, k) => { r.classList.toggle('active', k === i); r.setAttribute('aria-selected', String(k === i)); });
        input.setAttribute('aria-activedescendant', `palette-${i}`);
        list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
        if (rows[i]?.kind === 'file' && rows[i].where !== 'cloud')
            opts.warmPath?.(rows[i].path);
    }
    async function pick(i, e) {
        const it = rows[i];
        if (!it)
            return;
        const split = !!(e && (e.metaKey || e.ctrlKey));
        close(false);
        try {
            // A command that takes arguments opens its op panel (op-panel.js), made from its `params`; Apply runs it.
            if (it.kind === 'command' && it.command.params && opts.openParams)
                opts.openParams(it.command);
            else if (it.kind === 'command')
                await opts.commands.run(it.command.id, {}, opts.context());
            else if (it.where === 'cloud')
                await opts.cloud.open(it.path, { split });
            else
                await opts.openPath(it.path, { split });
        }
        catch (err) {
            opts.onError?.(err.message ?? String(err));
        }
    }
    /** The listing arrived: a queued Enter opens the best match for what was typed, or says why nothing opened. */
    function settleQueued() {
        if (!queued || loading || !open)
            return;
        const q = queued;
        if (q.query !== input.value) {
            queued = null;
            return paint();
        }
        if (rows.length) {
            queued = null;
            return void pick(0, { metaKey: q.split });
        }
        if (cloudLoading)
            return;
        queued = null;
        paint();
        list.replaceChildren(h('div', { class: 'palette-empty' }, l10n('workbench.ui.palette-no-file-matches', 'No file matches "{query}"', { query: q.query })));
    }
    function loadFiles() {
        if (!opts.files)
            return;
        const { paths, fresh } = projectFiles(opts.files.key, opts.files.list);
        files = paths;
        loading = true;
        fresh.then(p => { files = p ?? files; }).catch(err => opts.onError?.(l10n('workbench.ui.listing-files-message', 'Listing files: {message}', { message: err.message }))).finally(() => { loading = false; if (open) {
            paint();
            settleQueued();
        } });
    }
    /** The account's files, after a typed query and a pause (never for commands, never signed out). */
    function wantCloud() {
        clearTimeout(cloudTimer);
        if (!opts.cloud || commandsMode() || !input.value.trim() || cloudFiles || cloudLoading)
            return;
        cloudTimer = setTimeout(() => {
            if (!open || commandsMode() || !input.value.trim())
                return;
            const { paths, fresh } = projectFiles(opts.cloud.key, opts.cloud.list);
            cloudFiles = paths;
            cloudLoading = true;
            cloudFailed = null;
            fresh.then(p => { cloudFiles = p ?? cloudFiles; }).catch(err => { cloudFailed = err.message ?? String(err); }).finally(() => { cloudLoading = false; if (open) {
                paint();
                settleQueued();
            } });
            paint();
        }, CLOUD_PAUSE_MS);
    }
    const currentState = () => {
        const isCmd = commandsMode();
        return { open: true, mode: isCmd ? 'commands' : 'files', query: isCmd ? input.value.slice(1) : input.value };
    };
    const emitChange = state => {
        try {
            opts?.onChange?.(state);
        }
        catch (e) {
            console.warn(e);
        }
    };
    function close(refocus = true) {
        if (!open)
            return;
        clearTimeout(cloudTimer);
        scrim.remove();
        removeEventListener('keydown', trap, true);
        open = null;
        if (refocus && restore?.isConnected)
            restore.focus?.();
        emitChange({ open: false, mode: null, query: '' });
    }
    function trap(e) {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
    }
    input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (rows.length)
                select((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
        }
        else if (e.key === 'PageDown' || e.key === 'PageUp') {
            e.preventDefault();
            if (rows.length)
                select(Math.max(0, Math.min(rows.length - 1, active + (e.key === 'PageDown' ? 10 : -10))));
        }
        else if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            // Enter while the files are still being listed waits for them, then opens the best match (or says there is none).
            if (!rows.length && !commandsMode() && input.value.trim() && (loading || cloudLoading)) {
                queued = { query: input.value, split: !!(e.metaKey || e.ctrlKey) };
                paint();
            }
            else
                pick(active, e);
        }
        else if (e.key === 'Tab')
            e.preventDefault();
        else if ((/Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'p') {
            e.preventDefault();
            open.setQuery(e.shiftKey ? '>' : '');
        }
        // The palette owns the keyboard while open: shell shortcuts (Mod+W, Mod+D…) do not act under it.
        if (e.key !== 'Escape')
            e.stopPropagation();
    });
    // A pane that mounts while the palette is open (a restored editor takes the keyboard on mount) does not take it.
    input.addEventListener('blur', e => { if (!box.contains(e.relatedTarget))
        setTimeout(() => { if (scrim.isConnected && document.hasFocus() && !box.contains(document.activeElement))
            input.focus(); }); });
    input.addEventListener('input', () => { active = 0; queued = null; if (!commandsMode() && !files && !loading)
        loadFiles(); wantCloud(); paint(); emitChange(currentState()); });
    addEventListener('keydown', trap, true);
    document.body.append(scrim);
    // The row the person had selected stays selected when it is still listed; else the best match is.
    const refresh = () => { const was = rows[active], key = it => it.kind === 'command' ? `c:${it.command.id}` : `f:${it.where}:${it.path}`; paint(); const at = was && active !== 0 ? rows.findIndex(it => key(it) === key(was)) : -1; if (at > 0) select(at); };
    open = { refresh, state: currentState, setQuery(q) { input.value = q; active = 0; if (!commandsMode())
            loadFiles(); wantCloud(); paint(); emitChange(currentState()); input.focus(); }, close };
    open.setQuery(initialValue);
    return open;
}
export const paletteOpen = () => !!open;
/** The open palette's current `{ open, mode, query }`, or `null` when closed. */
export const paletteState = () => (open ? open.state() : null);
/** Close the palette if open. */
export function closePalette() { open?.close(); }
/** Rank the open palette's rows again for what is typed (the commands it ranks changed); nothing when it is closed. */
export function refreshPalette() { open?.refresh(); }
