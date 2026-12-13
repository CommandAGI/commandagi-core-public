/**
 * The New World creation modal (Track U2): replaces the cramped floating op panel (`#op-title-1-1`) with a calm,
 * centered `<dialog>` featuring visual starter templates, workspace worlds/designs, smart defaults, and collapsible
 * advanced options (`<details>`).
 *
 * Uses the shell's own tokens via `home-ux.css` and routes creation through the exact same world-creation APIs
 * (`createOperation` / `createWorld` / `worldOpContext`).
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { keepFocus } from './dialogs.js';

/** Shipped starter simulation designs that `createOperation` can turn directly into a world. */
export const STARTER_WORLD_DESIGNS = Object.freeze([
    { id: 'arm-cell', ref: 'cloud://home/user-commandagi/global/simulations/arm-cell/arm-cell.3d.tsx', icon: 'bot', slug: 'arm-cell' },
    { id: 'bench', ref: 'cloud://home/user-commandagi/global/simulations/bench/bench.3d.tsx', icon: 'cpu', slug: 'lab-bench' },
    { id: 'fab-cell', ref: 'cloud://home/user-commandagi/global/simulations/fab-cell/fab-cell.3d.tsx', icon: 'layers', slug: 'fab-cell' },
    { id: 'printer-001', ref: 'cloud://home/user-commandagi/global/simulations/printer-001/printer-001.3d.tsx', icon: 'printer', slug: 'print-workshop' },
    { id: 'warehouse', ref: 'cloud://home/user-commandagi/global/simulations/warehouse/warehouse.3d.tsx', icon: 'box', slug: 'warehouse' },
]);

function starterTemplates() {
    return [
        {
            key: 'blank',
            blank: true,
            ref: '',
            icon: 'grid',
            title: l10n('workbench.ui.nw-blank-title', 'Blank world'),
            defaultName: l10n('workbench.ui.nw-blank-default', 'New world'),
            desc: l10n('workbench.ui.nw-blank-desc', 'Start with an empty floor and place devices as you go.'),
            tag: l10n('workbench.ui.nw-tag-empty', 'Empty'),
        },
        {
            key: 'starter:arm-cell',
            blank: false,
            ref: STARTER_WORLD_DESIGNS[0].ref,
            icon: 'bot',
            title: l10n('workbench.ui.nw-arm-cell-title', 'Arm cell'),
            defaultName: l10n('workbench.ui.nw-arm-cell-title', 'Arm cell'),
            desc: l10n('workbench.ui.nw-arm-cell-desc', 'Benchtop SO-101 arm, cell camera, and graspable cubes.'),
            tag: l10n('workbench.ui.nw-tag-robotics', 'Robotics'),
        },
        {
            key: 'starter:bench',
            blank: false,
            ref: STARTER_WORLD_DESIGNS[1].ref,
            icon: 'cpu',
            title: l10n('workbench.ui.nw-bench-title', 'Lab bench'),
            defaultName: l10n('workbench.ui.nw-bench-title', 'Lab bench'),
            desc: l10n('workbench.ui.nw-bench-desc', 'CNC mill, robotic arm, and camera inside a factory bay.'),
            tag: l10n('workbench.ui.nw-tag-bench', 'Bench'),
        },
        {
            key: 'starter:fab-cell',
            blank: false,
            ref: STARTER_WORLD_DESIGNS[2].ref,
            icon: 'layers',
            title: l10n('workbench.ui.nw-fab-cell-title', 'Fab cell'),
            defaultName: l10n('workbench.ui.nw-fab-cell-title', 'Fab cell'),
            desc: l10n('workbench.ui.nw-fab-cell-desc', 'Multi-domain fabrication room with printers, mills, and wet bench.'),
            tag: l10n('workbench.ui.nw-tag-lab', 'Lab'),
        },
        {
            key: 'starter:printer-001',
            blank: false,
            ref: STARTER_WORLD_DESIGNS[3].ref,
            icon: 'printer',
            title: l10n('workbench.ui.nw-printer-title', 'Print workshop'),
            defaultName: l10n('workbench.ui.nw-printer-title', 'Print workshop'),
            desc: l10n('workbench.ui.nw-printer-desc', 'CommandAGI printer on a maker workbench with tools and spools.'),
            tag: l10n('workbench.ui.nw-tag-maker', 'Maker'),
        },
        {
            key: 'starter:warehouse',
            blank: false,
            ref: STARTER_WORLD_DESIGNS[4].ref,
            icon: 'box',
            title: l10n('workbench.ui.nw-warehouse-title', 'Warehouse'),
            defaultName: l10n('workbench.ui.nw-warehouse-title', 'Warehouse'),
            desc: l10n('workbench.ui.nw-warehouse-desc', 'Logistics floor with pallet racking, forklift, and mobile robot.'),
            tag: l10n('workbench.ui.nw-tag-logistics', 'Floor'),
        },
    ];
}

function slugOf(name) {
    return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'world';
}

/**
 * Open the centered New World modal.
 *
 * `opts`: {
 *   worlds?: Array<{ id, name, description?, units? }>,
 *   currentWorld?: { id, name } | null,
 *   designs?: Array<{ ref, name }>,
 *   previewPath?: (name: string) => string | null,
 *   chooseFile?: (initialValue: string) => Promise<string | undefined>,
 *   create: (params: { name: string, from: string, blank: boolean, description?: string, space?: { size_mm: number[], origin_mm: number[] } }) => Promise<{ world: string }>,
 * }
 * Resolves with `{ world }` on creation or `null` when cancelled.
 */
export function openNewWorldModal({ worlds = [], currentWorld = null, designs = [], previewPath = null, chooseFile = null, create }) {
    // Only one New World modal open at a time.
    const existing = document.querySelector('dialog.nw-modal[open]');
    if (existing)
        return Promise.resolve(null);

    return new Promise(resolve => {
        const restore = keepFocus();
        const starters = starterTemplates();
        const workspaceItems = [
            ...worlds.map(w => ({
                key: `world:${w.id}`,
                blank: false,
                ref: w.id,
                icon: 'globe',
                title: w.name,
                defaultName: l10n('workbench.ui.name-real', '{name} (real)', { name: w.name }),
                desc: w.description || l10n('workbench.ui.nw-copy-world-desc', 'Duplicate this world with fresh unit IDs.'),
                tag: l10n('workbench.ui.nw-tag-world', 'World'),
                data: true,
            })),
            ...designs.slice(0, 4).map(d => ({
                key: `design:${d.ref}`,
                blank: false,
                ref: d.ref,
                icon: 'file',
                title: d.name,
                defaultName: d.name,
                desc: l10n('workbench.ui.nw-from-design-desc', 'Create a real world from this 3D design.'),
                tag: l10n('workbench.ui.nw-tag-design', 'Design'),
                data: true,
            })),
        ];
        const allChoices = [...workspaceItems, ...starters];
        const initialChoice = (currentWorld && workspaceItems.find(x => x.ref === currentWorld.id)) ?? starters[0];

        let selectedKey = initialChoice.key;
        let nameEdited = false;
        let busy = false;
        let closed = false;

        const titleId = `nw-modal-title-${Date.now()}`;
        const dlg = h('dialog', { class: 'nw-modal', 'aria-labelledby': titleId, 'data-new-world-modal': '' });

        const finish = value => {
            if (closed)
                return;
            closed = true;
            if (dlg.open)
                dlg.close();
            dlg.remove();
            restore();
            resolve(value);
        };

        const nameInput = h('input', {
            type: 'text',
            class: 'nw-input',
            value: initialChoice.defaultName,
            placeholder: l10n('workbench.ui.nw-name-placeholder', 'e.g. Benchtop cell'),
            'aria-label': l10n('workbench.ui.nw-world-name', 'World name'),
            'data-nw-name': '',
            autocomplete: 'off',
        });
        const pathHint = h('div', { class: 'nw-path-hint', 'data-nw-path': '' });
        const customFromInput = h('input', {
            type: 'text',
            class: 'nw-input nw-input-mono',
            value: '',
            placeholder: l10n('workbench.ui.nw-custom-placeholder', 'Optional path or address to a .3d.tsx or world.tsx'),
            'aria-label': l10n('workbench.ui.nw-custom-source', 'Custom design or world path'),
            'data-nw-custom-from': '',
            autocomplete: 'off',
        });
        const descInput = h('input', {
            type: 'text',
            class: 'nw-input',
            value: '',
            placeholder: l10n('workbench.ui.nw-desc-placeholder', 'Optional one-line note about this place'),
            'aria-label': l10n('workbench.ui.nw-description', 'Description'),
            'data-nw-desc': '',
            autocomplete: 'off',
        });
        const widthIn = h('input', { type: 'number', min: '100', step: '100', class: 'nw-input nw-input-mono', placeholder: '4000', 'aria-label': l10n('workbench.ui.nw-width-mm', 'Width (mm)'), 'data-nw-width': '' });
        const depthIn = h('input', { type: 'number', min: '100', step: '100', class: 'nw-input nw-input-mono', placeholder: '4000', 'aria-label': l10n('workbench.ui.nw-depth-mm', 'Depth (mm)'), 'data-nw-depth': '' });
        const heightIn = h('input', { type: 'number', min: '100', step: '100', class: 'nw-input nw-input-mono', placeholder: '2600', 'aria-label': l10n('workbench.ui.nw-height-mm', 'Height (mm)'), 'data-nw-height': '' });

        const errorEl = h('p', { class: 'nw-error', role: 'alert', 'data-nw-error': '' });
        const cancelBtn = h('button', { type: 'button', class: 'nw-cancel', 'data-nw-cancel': '', onClick: () => finish(null) }, l10n('workbench.ui.cancel', 'Cancel'));
        const submitBtn = h('button', { type: 'submit', class: 'nw-submit', 'data-nw-submit': '' }, l10n('workbench.ui.nw-create-world', 'Create world'));

        const cardButtons = new Map();
        const choiceOf = () => allChoices.find(c => c.key === selectedKey) ?? starters[0];

        const syncPath = () => {
            const name = nameInput.value.trim();
            const custom = customFromInput.value.trim();
            const active = choiceOf();
            submitBtn.disabled = busy || !name;
            const predicted = name && previewPath ? previewPath(name) : null;
            const shortPath = predicted ? predicted.replace(/^.*?(worlds\/)/, '$1') : `worlds/${slugOf(name)}/world.tsx`;
            pathHint.textContent = custom
                ? l10n('workbench.ui.nw-saves-from', 'Saves as {path} from custom source', { path: shortPath })
                : active.blank
                    ? l10n('workbench.ui.nw-saves-blank', 'Saves as {path}', { path: shortPath })
                    : l10n('workbench.ui.nw-saves-template', 'Saves as {path} · from {source}', { path: shortPath, source: active.title });
        };

        const selectChoice = key => {
            selectedKey = key;
            customFromInput.value = '';
            for (const [k, btn] of cardButtons)
                btn.setAttribute('aria-checked', String(k === selectedKey));
            const chosen = choiceOf();
            if (!nameEdited)
                nameInput.value = chosen.defaultName;
            errorEl.textContent = '';
            syncPath();
        };

        const renderCard = item => {
            const btn = h('button', {
                type: 'button',
                class: 'nw-card',
                role: 'radio',
                'aria-checked': String(item.key === selectedKey),
                'data-nw-template': item.key,
                ...(item.data ? { translate: false } : {}),
                onClick: () => selectChoice(item.key),
            },
            h('span', { class: 'nw-card-icon', 'aria-hidden': 'true' }, icon(item.icon, 16)),
            h('span', { class: 'nw-card-copy' },
                h('span', { class: 'nw-card-title' }, item.title, item.tag ? h('span', { class: 'nw-card-tag' }, item.tag) : null),
                h('span', { class: 'nw-card-desc' }, item.desc)));
            cardButtons.set(item.key, btn);
            return btn;
        };

        nameInput.addEventListener('input', () => {
            nameEdited = nameInput.value.trim().length > 0;
            errorEl.textContent = '';
            syncPath();
        });
        customFromInput.addEventListener('input', () => {
            const hasCustom = customFromInput.value.trim().length > 0;
            for (const [k, btn] of cardButtons)
                btn.setAttribute('aria-checked', String(!hasCustom && k === selectedKey));
            errorEl.textContent = '';
            syncPath();
        });

        const browseBtn = chooseFile ? h('button', {
            type: 'button',
            class: 'nw-browse-btn',
            'data-nw-browse': '',
            onClick: async () => {
                const picked = await chooseFile(customFromInput.value.trim());
                if (picked) {
                    customFromInput.value = picked;
                    customFromInput.dispatchEvent(new Event('input'));
                }
            },
        }, l10n('workbench.ui.op-choose', 'Choose…')) : null;

        const advanced = h('details', { class: 'nw-advanced', 'data-nw-advanced': '' },
            h('summary', {}, icon('chevron-right', 12), l10n('workbench.ui.nw-advanced-options', 'Advanced options')),
            h('div', { class: 'nw-advanced-body' },
                h('div', { class: 'nw-field' },
                    h('label', { class: 'nw-label' }, l10n('workbench.ui.nw-custom-source', 'Custom design or world path')),
                    h('div', { class: 'nw-browse-row' }, customFromInput, browseBtn)),
                h('div', { class: 'nw-field' },
                    h('label', { class: 'nw-label' }, l10n('workbench.ui.nw-description', 'Description')),
                    descInput),
                h('div', { class: 'nw-field' },
                    h('label', { class: 'nw-label' }, l10n('workbench.ui.nw-room-bounds', 'Room bounds in mm (optional, blank worlds)')),
                    h('div', { class: 'nw-bounds' }, widthIn, depthIn, heightIn))));

        const submit = async e => {
            e?.preventDefault();
            if (busy)
                return;
            const name = nameInput.value.trim();
            if (!name) {
                errorEl.textContent = l10n('workbench.ui.nw-name-required', 'Enter a name for the new world.');
                nameInput.focus();
                return;
            }
            const custom = customFromInput.value.trim();
            const active = choiceOf();
            const blank = !custom && active.blank;
            const from = custom || active.ref;
            const description = descInput.value.trim() || undefined;
            let space;
            if (blank && (widthIn.value || depthIn.value || heightIn.value)) {
                const w = Number(widthIn.value || 4000), d = Number(depthIn.value || 4000), ht = Number(heightIn.value || 2600);
                if (!(w > 0 && d > 0 && ht > 0)) {
                    errorEl.textContent = l10n('workbench.ui.nw-bounds-positive', 'Room bounds must be positive numbers in millimetres.');
                    return;
                }
                space = { origin_mm: [-w / 2, -d / 2, 0], size_mm: [w, d, ht] };
            }
            busy = true;
            errorEl.textContent = '';
            submitBtn.disabled = true;
            submitBtn.textContent = l10n('workbench.ui.nw-creating', 'Creating…');
            try {
                const result = await create({ name, from, blank, description, space });
                finish(result);
            }
            catch (err) {
                busy = false;
                submitBtn.textContent = l10n('workbench.ui.nw-create-world', 'Create world');
                syncPath();
                errorEl.textContent = err?.message || String(err);
            }
        };

        const form = h('form', { class: 'nw-body', onSubmit: submit },
            workspaceItems.length ? h('div', { class: 'nw-section' },
                h('div', { class: 'nw-section-label' }, l10n('workbench.ui.nw-from-workspace', 'From this workspace')),
                h('div', { class: 'nw-grid', role: 'radiogroup', 'aria-label': l10n('workbench.ui.nw-from-workspace', 'From this workspace') }, workspaceItems.map(renderCard))) : null,
            h('div', { class: 'nw-section' },
                h('div', { class: 'nw-section-label' }, l10n('workbench.ui.nw-starters', 'Start from a template')),
                h('div', { class: 'nw-grid', role: 'radiogroup', 'aria-label': l10n('workbench.ui.nw-starters', 'Start from a template') }, starters.map(renderCard))),
            h('div', { class: 'nw-field' },
                h('label', { class: 'nw-label' }, l10n('workbench.ui.nw-world-name', 'World name')),
                nameInput,
                pathHint),
            advanced,
            errorEl);

        const head = h('div', { class: 'nw-head' },
            h('div', { class: 'nw-head-copy' },
                h('h2', { class: 'nw-title', id: titleId }, l10n('workbench.ui.new-world', 'New world')),
                h('p', { class: 'nw-sub' }, l10n('workbench.ui.nw-subtitle', 'Pick a starting template or workspace design, name it, and open it ready to run.'))),
            h('button', { type: 'button', class: 'nw-close', title: l10n('workbench.ui.op-close', 'Close'), 'aria-label': l10n('workbench.ui.op-close', 'Close'), onClick: () => finish(null) }, icon('x', 15)));

        const foot = h('div', { class: 'nw-foot' }, cancelBtn, submitBtn);
        submitBtn.addEventListener('click', submit);

        dlg.append(head, form, foot);
        dlg.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
        dlg.addEventListener('click', e => { if (e.target === dlg) finish(null); });

        syncPath();
        document.body.append(dlg);
        if (typeof dlg.showModal === 'function')
            dlg.showModal();
        else
            dlg.setAttribute('open', '');
        requestAnimationFrame(() => {
            if (!dlg.isConnected)
                return;
            nameInput.focus();
            nameInput.select();
        });
    });
}
