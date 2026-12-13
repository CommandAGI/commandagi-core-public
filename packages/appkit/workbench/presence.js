/**
 * The people in a pane's file (docs/sync.md § multiplayer): a layer over the editor that shows each other person who
 * has the file open, their pointer and what they selected, and tells them this person's. It speaks through the file's
 * live session (runtime/adapters/live-session.js); nothing here is written to a file.
 *
 *   presenceLayer({ session, node, pick }) → dispose
 *
 * `node` is the pane's live surface (registry.js); `pick()` the editor's deixis picker, or null: a click asks it what
 * is under the pointer, and the answer ({ label, node?, path?, kind? }, at most 20) is this person's selection.
 * Each person has one colour at every page (`peerHue`). The strip lists the people; each pointer carries its name and
 * selection. A person's chip is a button: its tooltip says who, and a press opens what is known of them here. An editor that can find the selection in its model also outlines it there (bundled.js `peers`).
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';
import { openMenu } from './menu.js';
import { peerHue } from '../../domain/world/multiplayer.js';

/** How often this page says where its pointer is, at most (ms). */
const SAY_EVERY = 50;

export function presenceLayer({ session, node, pick = () => null }) {
    const strip = h('div', { class: 'presence-strip', role: 'list', 'aria-label': l10n('workbench.ui.people-in-this-file', 'People in this file') });
    const layer = h('div', { class: 'presence-layer', 'aria-hidden': 'false' }, strip);
    node.append(layer);
    const cursors = new Map();
    let state = {}, sent = 0, queued = null;
    const say = () => {
        queued = null;
        sent = Date.now();
        session.send(state);
    };
    const update = patch => {
        state = { ...state, ...patch };
        for (const k of Object.keys(state))
            if (state[k] === null)
                delete state[k];
        if (queued)
            return;
        const wait = SAY_EVERY - (Date.now() - sent);
        if (wait <= 0)
            say();
        else
            queued = setTimeout(say, wait);
    };
    const at = ev => {
        const r = node.getBoundingClientRect();
        return r.width && r.height ? { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, r } : null;
    };
    const onMove = ev => { const p = at(ev); if (p) update({ cursor: { x: p.x, y: p.y } }); };
    const onLeave = () => update({ cursor: null });
    const onDown = ev => {
        const p = at(ev), picker = pick();
        if (!p || typeof picker !== 'function')
            return;
        // The editor's selection settles after the press; ask it on the next frame.
        requestAnimationFrame(() => {
            const d = 0.004, targets = picker({ bbox: [p.x - d, p.y - d, 2 * d, 2 * d], point: { x: p.x, y: p.y }, clientBBox: [ev.clientX - 2, ev.clientY - 2, 4, 4], clientPoint: { x: ev.clientX, y: ev.clientY } }) ?? [];
            update({ selection: targets.slice(0, 20).map(t => ({ ...(t.label ? { label: String(t.label) } : {}), ...(t.node ? { node: String(t.node) } : {}), ...(t.path ? { path: String(t.path) } : {}), ...(t.kind ? { kind: String(t.kind) } : {}) })) });
        });
    };
    node.addEventListener('pointermove', onMove, { passive: true, capture: true });
    node.addEventListener('pointerleave', onLeave, { passive: true });
    node.addEventListener('pointerdown', onDown, { passive: true, capture: true });

    const selectionText = s => (s?.selection ?? []).map(t => t.label ?? t.node ?? t.path).filter(Boolean).join(', ');
    /** What a press on a person's chip says: who, whether it is this person's own other window, their selection and pointer. */
    function about(chip, p) {
        const mine = !!p.who?.user && p.who.user === session.me()?.who?.user, sel = selectionText(p.state), cursor = cursors.get(p.session);
        openMenu(chip, [
            { head: p.who?.name ?? '' },
            { note: mine ? l10n('workbench.ui.presence-you-elsewhere', 'You, in another window or on another device. This file is open there too.') : l10n('workbench.ui.presence-also-here', 'Has this file open now. Their edits show here as they make them.') },
            sel ? { note: l10n('workbench.ui.presence-selected', 'Selected: {what}', { what: sel }) } : null,
            cursor
                ? { icon: 'crosshair', label: l10n('workbench.ui.presence-show-pointer', 'Show their pointer'), run: () => { cursor.classList.remove('presence-flash'); void cursor.offsetWidth; cursor.classList.add('presence-flash'); } }
                : { note: l10n('workbench.ui.presence-no-pointer', 'Their pointer is not over this file.') },
        ], { class: 'presence-menu' });
    }
    function draw(peers) {
        const me = session.me()?.session;
        const others = peers.filter(p => p.session !== me);
        strip.replaceChildren(...others.map(p => {
            const sel = selectionText(p.state);
            // A chip is a button: its tooltip says who and what they selected, and a press says more (who it is, that it
            // is this person's own other window, where their pointer is).
            const chip = h('button', { type: 'button', class: 'presence-chip', role: 'listitem', style: `--peer-hue:${peerHue(p.who?.user)}`, title: sel ? l10n('workbench.ui.name-selected-what', '{name} selected {what}', { name: p.who?.name ?? '', what: sel }) : l10n('workbench.ui.presence-in-file', '{name} has this file open', { name: p.who?.name ?? '' }), 'data-user': p.who?.user ?? '', 'data-session': p.session ?? '' },
                h('span', { class: 'presence-dot' }), p.who?.name ?? '', sel ? h('span', { class: 'presence-sel' }, sel) : null);
            chip.addEventListener('click', () => about(chip, p));
            return chip;
        }));
        layer.classList.toggle('presence-shared', others.length > 0);
        const seen = new Set();
        for (const p of others) {
            const c = p.state?.cursor;
            if (!c)
                continue;
            seen.add(p.session);
            let el = cursors.get(p.session);
            if (!el) {
                el = h('div', { class: 'presence-cursor', style: `--peer-hue:${peerHue(p.who?.user)}`, 'data-user': p.who?.user ?? '' }, h('span', { class: 'presence-arrow' }), h('span', { class: 'presence-name' }));
                cursors.set(p.session, el);
                layer.append(el);
            }
            el.style.left = `${c.x * 100}%`;
            el.style.top = `${c.y * 100}%`;
            const sel = selectionText(p.state);
            el.querySelector('.presence-name').textContent = sel ? `${p.who?.name ?? ''} · ${sel}` : p.who?.name ?? '';
        }
        for (const [k, el] of cursors)
            if (!seen.has(k)) {
                el.remove();
                cursors.delete(k);
            }
    }
    const off = session.on('peers', draw);
    draw(session.peers());
    return () => {
        off();
        if (queued)
            clearTimeout(queued);
        node.removeEventListener('pointermove', onMove, { capture: true });
        node.removeEventListener('pointerleave', onLeave);
        node.removeEventListener('pointerdown', onDown, { capture: true });
        layer.remove();
        session.close();
    };
}
