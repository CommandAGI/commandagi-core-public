/**
 * The filter of kinds of the views of files, the map and the graph (docs/embeddings.md § the viewer, docs/graph.md §
 * the viewer): one chip a kind the folder holds, with its count, checked or not. Several kinds can be checked at once,
 * or none, which is every kind. The rules are pure (domain/world/embedding-map.js `kindChips`, `toggleKind`); the view
 * keeps what is checked in its pane's state and its page (`/map?kinds=a,b`).
 *
 * `kindFilter({ counts: [{ kind, count }], checked: [kind], colorOf(kind) → hex | null (the kind's swatch, when the
 * view colours by kind), label(kind) → words, onChange(kinds) })` → the element.
 */
import { kindChips, toggleKind } from '../../domain/world/embedding-map.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

export function kindFilter({ counts = [], checked = [], colorOf = () => null, label = k => k, onChange }) {
    const chips = kindChips(counts, checked);
    const every = h('button', { type: 'button', role: 'listitem', class: 'map-chip map-kind map-kind-all', 'data-map-kinds-all': '', 'aria-pressed': String(!checked.length), title: l10n('workbench.ui.map-every-kind-title', 'Every kind of file: no filter'), onClick: () => checked.length && onChange?.([]) },
        icon('layers', 12), h('span', { class: 'map-chip-name' }, l10n('workbench.ui.map-every-kind', 'Every kind')));
    return h('div', { class: 'map-legend map-kinds', role: 'list', 'aria-label': l10n('workbench.ui.map-kinds', 'Kinds of file'), 'data-map-kinds': checked.join(',') }, every,
        chips.map(c => {
            const color = colorOf(c.kind);
            return h('button', { type: 'button', role: 'listitem', class: c.checked ? 'map-chip map-kind checked' : 'map-chip map-kind', 'data-map-kind': c.kind, 'aria-pressed': String(c.checked), translate: false,
                title: c.checked ? l10n('workbench.ui.map-kind-uncheck', '{count, plural, one {# file} other {# files}}: leave out of the view', { count: c.count }) : l10n('workbench.ui.map-kind-check', '{count, plural, one {# file} other {# files}}: add to the view', { count: c.count }),
                onClick: () => onChange?.(toggleKind(checked, c.kind)) },
                color ? h('span', { class: 'map-swatch', style: { background: color } }) : icon(c.checked ? 'check-mark' : 'plus', 12),
                h('span', { class: 'map-chip-name' }, label(c.kind)), h('small', { class: 'mono' }, String(c.count)));
        }));
}
