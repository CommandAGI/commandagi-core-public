/**
 * The graph dock: the graph a pane's editor publishes (appkit-ui/editorGraph.ts usePublishEditorGraph: a circuit, a 3D
 * part's features, a drawing …), filling a pane that shows its file as a node graph (file-menu.js View as Node Graph;
 * ./host.jsx WorkbenchFrame). It is the node-graph app's editor over the web app's EditorHost binding
 * (packages/applets/node-graph/src/ui/useActiveEditorGraphBinding.ts editorGraphBinding). An edit here goes through
 * the handle's `mutate`, which the editor owns (with its undo).
 * A code node is one block: its file, with ports from the parameters the file declares (docs/formats.md § code nodes).
 * Its declared parts do not show here; edit them in the file.
 * It has no header row: the tool icons float over the canvas's top-right corner, and the wheel zooms.
 * A lazy chunk: a pane that never shows a graph never loads the editor.
 */
import { createElement as h, useMemo } from 'react';
import { NodeGraphEditor, editorGraphBinding } from '../../../applets/node-graph/src/ui/index.ts';

export function GraphDock({ handle }) {
    const binding = useMemo(() => editorGraphBinding(handle), [handle]);
    return h('div', { className: 'cagi-graph-dock h-full w-full min-h-0', 'data-graph': handle.id }, h(NodeGraphEditor, { binding, className: 'h-full w-full', floatTools: true }));
}
