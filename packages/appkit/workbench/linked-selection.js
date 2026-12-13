/**
 * Linked selection (docs/regions.md § linked selection): what a person points at or picks in one pane is shown by the
 * other panes of the same tab, and by the tabs their panes add to the docks. A 3D body, a line of the BOM tab and a row
 * of a BOM sheet take part, each naming the part by its keys (packages/domain/world/part-identity.js). One channel per
 * tab; nothing is written to a file and nothing leaves the page. Plain data and a subscription, no DOM: node tests it.
 *
 *   createLinkedSelection() → { channel(scope) → Channel, drop(scope) }
 *   Channel: { get() → State, select(from, keys), hover(from, keys | null), subscribe(fn(State)) → unsubscribe }
 *   State:   { selected: { from, keys }, hovered: { from, keys } | null }
 *
 * `from` names who said it (a pane's id, `<pane>#bom` for its BOM tab): a participant draws every state, and may skip
 * what it said itself (a click in the 3D view need not scroll the 3D view). An empty `keys` clears the selection.
 */
const EMPTY = Object.freeze({ selected: Object.freeze({ from: null, keys: Object.freeze([]) }), hovered: null });

const same = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);
const keysOf = keys => Object.freeze([...new Set((keys ?? []).map(String).filter(Boolean))]);

export function createLinkedSelection() {
    const channels = new Map();
    function channel(scope) {
        const id = String(scope ?? '');
        let ch = channels.get(id);
        if (ch)
            return ch;
        let state = EMPTY;
        const subs = new Set();
        const emit = () => { for (const fn of [...subs]) fn(state); };
        ch = {
            get: () => state,
            select(from, keys) {
                const k = keysOf(keys);
                if (state.selected.from === from && same(state.selected.keys, k))
                    return;
                state = Object.freeze({ ...state, selected: Object.freeze({ from: from ?? null, keys: k }) });
                emit();
            },
            hover(from, keys) {
                const k = keys ? keysOf(keys) : null;
                const next = k?.length ? Object.freeze({ from: from ?? null, keys: k }) : null;
                // A pointer that leaves clears only its own hover: a later hover of another pane stands.
                if (!next && state.hovered && state.hovered.from !== from)
                    return;
                if ((!next && !state.hovered) || (next && state.hovered && state.hovered.from === next.from && same(state.hovered.keys, next.keys)))
                    return;
                state = Object.freeze({ ...state, hovered: next });
                emit();
            },
            subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
        };
        channels.set(id, ch);
        return ch;
    }
    return {
        channel,
        /** Forget a tab's channel (the tab closed). */
        drop(scope) { channels.delete(String(scope ?? '')); },
    };
}
