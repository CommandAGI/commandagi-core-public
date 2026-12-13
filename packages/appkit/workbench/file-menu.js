/**
 * The file menu (docs/regions.md § the file menu): what a file offers wherever it appears (its row in the explorer, the
 * ⋯ of the pane that shows it), built once here so that it is the same menu in each place.
 *
 *   Open With ▸          the editors that open it (editors/registry.js openWithItems), then the shell's views of it
 *   View as Node Graph   its graph in a pane: what its editor declares as nodes (apps.json `graph`), a world's wiring
 *   View as Code         its code in the code editor
 *   Runs ▸               its runs: runs/ beside it, each opened as its run.json
 *
 * Pure apart from the registry: the caller says what each row does (where it opens, in which pane).
 */
import { l10n } from './i18n.js';
import { editorsFor, openWithItems } from './editors/registry.js';

/** The editor that shows `path` as a node graph: the first that may open it and declares a graph (apps.json `graph`). */
export const graphEditorFor = path => editorsFor(path).find(e => e.graph)?.id ?? null;
/** Whether the code editor may open `path`. */
export const opensAsCode = path => editorsFor(path).some(e => e.id === 'code');
/**
 * The rows. `shown`: the editor that shows the file now (null: not open). `openWith(editorId)`; `views`: the shell's own
 * views of it, menu rows (a world's wiring); `viewAsGraph()` (null: it has no graph); `viewAsCode()`; `runs()` → a promise of
 * [{ label, reality }] (null: a file inside a run); `openRun(run)`.
 */
export function fileMenuItems(path, { shown = null, openWith, views = [], viewAsGraph = null, viewAsCode = null, runs = null, openRun = () => { } }) {
    const withRows = () => [...openWithItems(path, shown, openWith), ...views];
    return [
        { label: l10n('workbench.ui.open-with-menu', 'Open With'), icon: 'file', items: withRows },
        viewAsGraph ? { label: l10n('workbench.ui.view-as-node-graph', 'View as Node Graph'), icon: 'nodes', run: viewAsGraph } : null,
        viewAsCode && shown !== 'code' && opensAsCode(path) ? { label: l10n('workbench.ui.view-as-code', 'View as Code'), icon: 'code', run: viewAsCode } : null,
        runs ? { label: l10n('workbench.ui.runs-menu', 'Runs'), icon: 'history', items: () => runs().then(list => list.length
                ? list.map(r => ({ label: r.label, detail: r.reality === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : r.reality ? l10n('workbench.ui.reality-simulated', 'Simulated') : '', run: () => openRun(r) }))
                : [{ note: l10n('workbench.ui.no-runs-of-this-file-yet', 'No runs of this file yet: a run of it is kept in runs/ beside it') }]) } : null
    ].filter(Boolean);
}
