/**
 * Live surfaces: what a pane mounts once and keeps across the shell's renders. The shell re-renders every pane on
 * every change (focus, a dock toggle, a tab switch). Cheap views redraw. But an old commandagi React editor holds its
 * document, its undo history and a WebGL context, so a remount would discard unsaved work. Its pane is the key of a
 * live surface. While the pane shows the same thing (`id`), each render re-attaches the same DOM node. When the pane
 * shows something else or closes, or its tab closes, the surface is disposed. A surface in a background tab stays
 * alive, detached. No DOM here: `create()` returns the node, and the caller attaches it (tested under node).
 *
 *   claim(pane, id, create) → entry { id, node, ready: Promise, dispose() }   (create() → { node, ready?, dispose })
 *   rekey(pane, id)         the pane now calls the same surface by another id (an untitled document saved to a path)
 *   sweep(exists, rendered) dispose surfaces whose pane is gone, or was rendered this time without claiming them
 */
export function createLive() {
    const surfaces = new Map();
    let claimed = new Set();
    const drop = pane => { const e = surfaces.get(pane); surfaces.delete(pane); try {
        e?.dispose();
    }
    catch (err) {
        console.error(err);
    } };
    return {
        begin() { claimed = new Set(); },
        get: pane => surfaces.get(pane) ?? null,
        claim(pane, id, create) {
            let e = surfaces.get(pane);
            if (e && e.id !== id) {
                drop(pane);
                e = null;
            }
            if (!e) {
                const made = create();
                e = { id, node: made.node, ready: Promise.resolve(made.ready), dispose: made.dispose ?? (() => { }), data: made.data ?? {} };
                surfaces.set(pane, e);
            }
            claimed.add(pane);
            return e;
        },
        rekey(pane, id) { const e = surfaces.get(pane); if (e)
            e.id = id; },
        /** The pane shows the same thing again, read from its source afresh: a file whose version the person asked for. */
        reload(pane) { drop(pane); },
        release: drop,
        sweep(exists, rendered = []) {
            for (const pane of [...surfaces.keys()])
                if (!exists(pane) || (rendered.includes(pane) && !claimed.has(pane)))
                    drop(pane);
        },
        size: () => surfaces.size
    };
}
