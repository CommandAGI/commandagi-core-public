/**
 * Which editors can open a file, and which one opens it by default. Pure: no DOM, no storage.
 *
 * An editor declaration (the client adds `mount`, see client/editors/registry.js):
 *   { id, name, extensions: ['.csv', …], defaults?: ['.csv'] | true | (path) → bool, match?(path, mime) → bool,
 *     fallback?: 'text' | 'binary', capabilities: { edit: bool }, load?() → Promise<module>,
 *     mount(container, file, ctx) → dispose, preview?(file, ctx) → picture }
 * - `preview` draws a file it opens as a picture (docs/suggestions.md § previews; the client registers it).
 * - `load` imports the editor's heavy module (a dynamic import); the client warms it on hover, before a file opens.
 * - `extensions` it opens; `defaults` the subset it is the declared default for (true = all it opens). A compound
 *   extension in `defaults` (`.3d.tsx`, claimed by `match`) makes it the declared default for that format, over the
 *   editor that is the declared default for the last extension (the code editor's `.tsx`). This is the one rule that
 *   opens a document's code file (`.3d.tsx`, `.sch.tsx` …) in its app. A function says it of each path it claims
 *   (the simulation editor is the default of a world file and an "open with" of a `.3d.tsx` it also claims).
 * - `match` claims files by path/mime beyond the extension (e.g. a project.json); a match is more specific
 *   than an extension, which is more specific than a fallback.
 * - `fallback: 'text'` opens any text file, `'binary'` any non-text file, whatever the extension.
 * - `floor: true` (with `match`) makes it the default for the files it matches when no other editor declares itself
 *   their default by a compound claim: it ranks under every such surface and over the editor that is the default for
 *   the last extension (the code editor's `.tsx`). The generic declared-document view (workbench editors/declared-form.js)
 *   is the floor of every document in code, so no document kind opens as code by default.
 *
 * Order for a path: the person's preference (when that editor can open the file), then declared defaults, then
 * everything else; within each group more specific claims first, then registration order. One resolver reads the
 * preference from the two settings that name it: `editor.default` for the file's extension ("[.md]": { … }), which is
 * the more specific, else `editor.byKind` for the file's kind (old commandagi's per-kind default editor, keyed by
 * @commandagi/node-kinds ids (`markdown`, `3d`, `eda` …; the caller classifies the path, see nodeKindOf in
 * packages/appkit/workbench/editors/registry.js)).
 */
export const extOf = path => {
    const name = String(path ?? '').split('/').pop().toLowerCase(), dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot) : '';
};
/** Extensions whose content is not text. The guess uses them before it reads any bytes. */
const NOT_TEXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.pdf', '.glb', '.mp4', '.webm', '.mov', '.m4v', '.xlsx', '.xls', '.docx', '.pptx', '.zip', '.gz', '.7z', '.fcstd', '.step', '.stp', '.3mf', '.wasm', '.bin']);
/** Best guess from the name alone; undefined when the name says nothing (unknown extension). */
export const guessText = path => { const ext = extOf(path); return NOT_TEXT.has(ext) ? false : undefined; };
/** Content sniff: no NUL byte and valid UTF-8 in the first 64 KiB. */
export function looksText(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? new ArrayBuffer(0)), head = b.subarray(0, 65536);
    if (head.includes(0))
        return false;
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: head.length < b.length });
        return true;
    }
    catch {
        return false;
    }
}
const EXT = /^\.[a-z0-9_+-]+$/;
const compound = x => typeof x === 'string' && /^\.[a-z0-9_+-]+(\.[a-z0-9_+-]+)+$/.test(x);
export function validateEditor(e) {
    if (!e || typeof e !== 'object')
        throw Error('editor must be an object');
    if (typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(e.id))
        throw Error(`editor id must be a lowercase slug: ${e.id}`);
    if (typeof e.name !== 'string' || !e.name)
        throw Error(`editor ${e.id} needs a name`);
    if (typeof e.mount !== 'function')
        throw Error(`editor ${e.id} has no mount(container, file, ctx)`);
    if (!Array.isArray(e.extensions) || e.extensions.some(x => typeof x !== 'string' || !EXT.test(x)))
        throw Error(`editor ${e.id}: extensions must be lowercase '.ext' strings`);
    // A compound extension (`.3d.tsx`) is claimed through `match`; an editor may be the declared default for it too.
    if (e.defaults !== undefined && e.defaults !== true && typeof e.defaults !== 'function' && (!Array.isArray(e.defaults) || e.defaults.some(x => !e.extensions.includes(x) && !(e.match && compound(x)))))
        throw Error(`editor ${e.id}: defaults must be true, a function of the path or a subset of its extensions (a compound one claimed by match)`);
    if (e.match !== undefined && typeof e.match !== 'function')
        throw Error(`editor ${e.id}: match must be a function`);
    if (e.load !== undefined && typeof e.load !== 'function')
        throw Error(`editor ${e.id}: load must be a function`);
    if (e.preview !== undefined && typeof e.preview !== 'function')
        throw Error(`editor ${e.id}: preview must be a function (file, ctx) → picture`);
    if (e.floor !== undefined && (e.floor !== true || !e.match))
        throw Error(`editor ${e.id}: floor is true, with a match`);
    if (e.fallback !== undefined && e.fallback !== 'text' && e.fallback !== 'binary')
        throw Error(`editor ${e.id}: fallback must be 'text' or 'binary'`);
    if (!e.extensions.length && !e.match && !e.fallback)
        throw Error(`editor ${e.id} opens nothing: give extensions, match or fallback`);
    if (typeof e.capabilities?.edit !== 'boolean')
        throw Error(`editor ${e.id}: capabilities.edit must be a boolean`);
    if (e.settings !== undefined && (typeof e.settings?.app !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(e.settings.app)))
        throw Error(`editor ${e.id}: settings is { app: '<app id>' }, the app whose settings its pane's gear opens`);
    return e;
}
/**
 * Editors that can open `path`, default first. `text`: true/false from a content sniff, undefined when not read yet
 * (then the extension decides). `prefs`: { '.ext': editorId } (editor.default per extension); `kindPrefs`:
 * { kind: editorId } (editor.byKind) with `kind` the file's node kind. Returns [{ editor, specificity, declared,
 * preferred }].
 */
export function resolveEditors(editors, path, { mime = '', text, prefs = {}, kindPrefs = {}, kind = null } = {}) {
    const ext = extOf(path), isText = text ?? guessText(path);
    // The extension's preference wins over the kind's only when that editor can open the file; otherwise the kind's
    // preference still applies (the resolver ignores a preference that names an editor unable to open the file; never an error).
    const byExt = ext && typeof prefs[ext] === 'string' ? prefs[ext] : null, byKind = kind && typeof kindPrefs[kind] === 'string' ? kindPrefs[kind] : null;
    const found = [];
    editors.forEach((e, order) => {
        let specificity = 0;
        if (e.match?.(path, mime))
            specificity = 3;
        else if (ext && e.extensions.includes(ext))
            specificity = 2;
        else if (e.fallback === 'text' && isText !== false)
            specificity = 1;
        else if (e.fallback === 'binary' && isText === false)
            specificity = 1;
        if (!specificity)
            return;
        const name = String(path ?? '').split('/').pop().toLowerCase();
        const declared = specificity >= 2 && (e.defaults === true || (typeof e.defaults === 'function' && !!e.defaults(path)) || (specificity === 2 && Array.isArray(e.defaults) && e.defaults.includes(ext)) ||
            (specificity === 3 && Array.isArray(e.defaults) && e.defaults.some(x => compound(x) && name.endsWith(x))));
        // A compound default (3) outranks the floor (2), which outranks a last-extension default (1).
        const rank = declared ? (specificity === 3 ? 3 : 1) : e.floor && specificity === 3 ? 2 : 0;
        found.push({ editor: e, specificity, declared, rank, preferred: e.id === byExt ? 2 : e.id === byKind ? 1 : 0, order });
    });
    return found.sort((a, b) => (b.preferred - a.preferred) || (b.rank - a.rank) || (b.specificity - a.specificity) || (a.order - b.order));
}
export function createEditorRegistry() {
    const editors = [];
    return {
        register(e) {
            validateEditor(e);
            if (editors.some(x => x.id === e.id))
                throw Error(`editor ${e.id} is already registered`);
            editors.push(e);
            return e;
        },
        get: id => editors.find(e => e.id === id) ?? null,
        all: () => [...editors],
        resolve: (path, opts) => resolveEditors(editors, path, opts).map(r => r.editor)
    };
}
