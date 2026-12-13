/**
 * The 3D app: the one place that opens a 3D document (`.3d.tsx`, or a mesh, a STEP file, a molecule to import), a
 * machining setup (`.cam.tsx`), a slicing setup (`.slice.tsx`) or a study (`.study.tsx`). Its editor and modes are
 * 3d-editor.jsx.
 *
 * This entry is what a page fetches to open such a file, so it holds only the first view (3d-view.js): a 3D document in
 * code is drawn from its meshes, read-only with an orbit camera, before the editor's code arrives. The editor (its
 * toolbars, sketcher, feature tree, kernel client, physics) is fetched once the first view has drawn, or could not draw,
 * or has not drawn after 20 s; it mounts under the view and takes its place at its first frame that holds the document's
 * build (`onShown`), so the picture never gives way to an empty viewport. On a
 * cold page at 1.6 Mbit/s the editor was 3.4 MB of the line before anything was drawn (docs/next/first-minutes.md).
 * Every other file (a setup, an import, a new file) opens in the editor at once.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { firstViewOf } from './3d-modes.js';
import { FirstView } from './3d-view.js';

let editorModule = null;
/** The editor's module, fetched once per page. */
const loadEditor = () => editorModule ??= import('./3d-editor.jsx').then(m => m.default, e => { editorModule = null; throw e; });

/** The longest the editor waits behind a first view that has not drawn (a slow rebuild): then it is fetched anyway. */
const EDITOR_AFTER_MS = 20000;
/** The longest the first view stays over an editor that is ready and has not drawn its build. */
const EDITOR_SHOWN_MS = 60000;

export default function ThreeD(props) {
    // A file the pane opens in place from a walk (its first view says `walk`, or `camera` as the walk ends) has the
    // editor on the page already, and its build is handed over (applets/3d-design/src/ui/model/walk-build.ts): a first
    // view would build the whole walked file again on the page's thread (17 s in Factory C, 2026-11-25).
    const fromWalk = !!(props.view?.walk || props.view?.camera);
    const viewable = firstViewOf(props.fileName, props.mode) && !!props.source && !fromWalk;
    const [Editor, setEditor] = useState(null);
    // The first view: 'drawing', 'drawn', or 'none' (it had nothing to draw: the editor shows the file at once).
    const [view, setView] = useState(viewable ? 'drawing' : 'none');
    const [ready, setReady] = useState(false);
    const [wanted, setWanted] = useState(!viewable);
    // The file as the first view reads it, once per document.
    const [file, setFile] = useState(null);
    useEffect(() => {
        let alive = true;
        if (viewable)
            props.source.read().then(bytes => { if (alive) setFile({ name: props.fileName, address: props.siblingAddress?.(props.fileName) ?? null, bytes }); }, () => { if (alive) setView('none'); });
        return () => { alive = false; };
    }, [props.url, viewable]);
    useEffect(() => {
        if (view !== 'drawing')
            setWanted(true);
        if (!viewable)
            return;
        const t = setTimeout(() => setWanted(true), EDITOR_AFTER_MS);
        return () => clearTimeout(t);
    }, [view, viewable]);
    useEffect(() => {
        let alive = true;
        if (wanted)
            loadEditor().then(E => { if (alive) setEditor(() => E); }, e => console.error(`3d: the editor did not load: ${e?.message ?? e}`)); // i18n-ignore: a console line
        return () => { alive = false; };
    }, [wanted]);
    // The editor takes the view's place at its first frame that holds the document's build (`onShown`); one that has
    // said it is ready and has not drawn a minute later takes it anyway.
    const onShown = useMemo(() => () => setReady(true), []);
    const onReady = useMemo(() => () => { setTimeout(() => setReady(true), EDITOR_SHOWN_MS); props.onReady?.(); }, [props.onReady]);
    const shown = viewable && view !== 'none' && !ready;
    return h('div', { className: 'cagi-3d-app', style: { position: 'relative', height: '100%', minHeight: 0 } },
        Editor && h(Editor, { ...props, onReady, onShown }),
        shown && file && h('div', { 'data-3d-first-view': view, style: { position: 'absolute', inset: 0, zIndex: 2 } },
            h(FirstView, { file, readSibling: props.readSibling, onDone: drawn => setView(drawn ? 'drawn' : 'none') })));
}
