/**
 * Interactive Workbench Annotation overlay, floating composer, and slim collapsible rail.
 *
 * Lazy-loaded by app.js when Annotation Mode is toggled or a pane loads annotations so it adds
 * zero bytes to cold first-draw startup. Coordinates with editor-native adapters registered via
 * `EditorAnnotationsScope` (React editors) or `ctx.surface.setAnnotator` (vanilla JS editors)
 * and falls back cleanly to a transparent universal pin/region/draw overlay on ANY pane.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { anchorSummary } from '../../domain/world/annotations.js';
import {
    ASK_AGENT_EVENT,
    annotationStyleFor,
    buildAgentAnnotationMessage,
    createAnnotationStore,
    isAnnotationResolved,
} from './annotations.js';

const clamp01 = n => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs))
        if (v !== undefined && v !== null)
            el.setAttribute(k, String(v));
    return el;
};

const safeStorage = () => {
    try { return globalThis.localStorage ?? null; }
    catch { return null; }
};

const shortAuthor = from => String(from ?? 'person:local').replace(/^(person|agent|program):/, '');

function relativeTime(iso) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms))
        return '';
    const diff = Math.max(0, Date.now() - ms);
    if (diff < 60_000)
        return l10n('workbench.ui.ann-just-now', 'Just now');
    if (diff < 3_600_000)
        return l10n('workbench.ui.ann-minutes-ago', '{n}m ago', { n: Math.floor(diff / 60_000) });
    if (diff < 86_400_000)
        return l10n('workbench.ui.ann-hours-ago', '{n}h ago', { n: Math.floor(diff / 3_600_000) });
    return new Date(ms).toLocaleDateString();
}

/** Build a short CSS selector + human label for a clicked DOM element on universal surfaces. */
function describeElement(el) {
    if (!(el instanceof Element))
        return { selector: undefined, label: undefined };
    const hit = el.closest('[data-testid], [data-node], [data-id], [aria-label], button, a, h1, h2, h3, section, article, tr, td') ?? el;
    const label = (hit.getAttribute('aria-label') || hit.getAttribute('title') || hit.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 64) || undefined;
    let selector;
    if (hit.id)
        selector = `#${hit.id}`;
    else if (hit.dataset?.testid)
        selector = `[data-testid="${hit.dataset.testid}"]`;
    else if (hit.dataset?.node)
        selector = `[data-node="${hit.dataset.node}"]`;
    else {
        const cls = [...hit.classList].filter(c => !c.startsWith('pane-ann')).slice(0, 2).join('.');
        selector = cls ? `${hit.tagName.toLowerCase()}.${cls}` : hit.tagName.toLowerCase();
    }
    return { selector: selector?.slice(0, 160), label };
}

/** Convert annotation list into EditorAnnotationsScope view items (with 1-based display index). */
function toViewItems(list) {
    return list.map((a, idx) => ({
        id: a.id,
        index: idx + 1,
        text: a.text,
        from: a.from,
        moment: a.moment,
        state: a.state,
        resolved: isAnnotationResolved(a),
        anchor: a.anchor ?? null,
        at: a.at ?? null,
        region: a.region ?? null,
        strokes: a.strokes ?? null,
        element: a.element ?? null,
    }));
}

/**
 * Create the workbench-wide per-pane annotation manager.
 *
 * `adapters`: createAnnotationAdapterRegistry()
 * `me`: () => 'person:...'
 * `toast`: (msg, err?) => void
 * `openAgent`: (paneId) => void
 */
export function createPaneAnnotationManager({ adapters, me = () => 'person:local', toast = () => { }, openAgent = () => { }, onOpenRail = null, onRailChange = null } = {}) {
    const panes = new Map();
    const dockMounts = new Set(); // { container, getPaneId } — RHS dock panels displaying the focused pane's annotations

    function ensureState(paneId) {
        let st = panes.get(paneId);
        if (!st) {
            st = {
                paneId,
                active: false,
                railOpen: true,
                tool: 'pin', // 'pin' | 'region' | 'draw'
                filter: 'open', // 'open' | 'resolved' | 'all'
                selectedId: null,
                draft: null,
                storeKey: null,
                store: null,
                unsubStore: null,
                unsubView: null,
                meta: {},
                paneEl: null,
                stageEl: null,
                railEl: null,
                composerEl: null,
                unbind3d: null,
                snapshot: { active: false, items: [], selectedId: null },
                stateSubs: new Set(),
                replyingId: null,
                editingId: null,
            };
            panes.set(paneId, st);
        }
        return st;
    }

    function styleOf(st) {
        const adapter = adapters?.get(st.paneId);
        if (adapter?.style)
            return adapter.style;
        return annotationStyleFor(st.meta);
    }

    function notifyState(st) {
        const items = toViewItems(st.store?.all() ?? []);
        st.snapshot = { active: st.active, items, selectedId: st.selectedId };
        const adapter = adapters?.get(st.paneId);
        try { adapter?.setAnnotations?.(items); } catch { /* isolate */ }
        for (const cb of [...st.stateSubs])
            try { cb(); } catch { /* isolate */ }
        updateHeaderButton(st);
        if (st.active)
            paintUI(st);
        paintDockedRails();
        try { onRailChange?.(st.paneId); } catch { /* isolate */ }
    }

    function updateHeaderButton(st) {
        const paneEl = st.paneEl;
        if (!paneEl?.isConnected)
            return;
        const btn = paneEl.querySelector('.detail-head .head-annotate');
        if (!btn)
            return;
        const open = st.store?.openCount() ?? 0;
        btn.setAttribute('aria-pressed', String(st.active));
        btn.classList.toggle('active', st.active);
        const badge = btn.querySelector('.head-annotate-badge');
        if (badge) {
            badge.textContent = String(open);
            badge.hidden = open === 0;
        }
        paneEl.toggleAttribute('data-annotating', st.active);
    }

    function bindAdapterView(st) {
        st.unsubView?.();
        st.unsubView = null;
        const adapter = adapters?.get(st.paneId);
        if (!st.active || !adapter?.subscribeView)
            return;
        let raf = 0;
        st.unsubView = adapter.subscribeView(() => {
            if (raf)
                return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                if (st.active)
                    paintMarks(st);
            });
        });
    }

    function bind3dCapture(st) {
        st.unbind3d?.();
        st.unbind3d = null;
        if (!st.active || styleOf(st) !== '3d' || !st.paneEl)
            return;
        const adapter = adapters?.get(st.paneId);
        const target = adapter?.getTargetElement?.() ?? st.paneEl.querySelector('canvas');
        if (!target)
            return;
        let down = null;
        const onDown = e => {
            if (e.button !== 0 || !st.active)
                return;
            down = { x: e.clientX, y: e.clientY, t: Date.now() };
        };
        const onUp = e => {
            if (!down || !st.active)
                return;
            const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
            const elapsed = Date.now() - down.t;
            down = null;
            // Clean click (< 5px drag) places a 3D raycast pin; dragging orbits the viewport normally!
            if (moved >= 5 || elapsed > 600)
                return;
            const rect = target.getBoundingClientRect();
            const normalized = { x: clamp01((e.clientX - rect.left) / (rect.width || 1)), y: clamp01((e.clientY - rect.top) / (rect.height || 1)) };
            const draft = adapter?.captureAt?.({ clientX: e.clientX, clientY: e.clientY, rect, normalized });
            if (draft) {
                e.stopPropagation();
                openComposer(st, { ...draft, clientPoint: { x: e.clientX, y: e.clientY } });
            }
            else {
                // Fallback to surface pin if raycast missed geometry (empty sky / world view)
                openComposer(st, {
                    anchor: { kind: 'surface', x: normalized.x, y: normalized.y, label: st.meta.title || undefined },
                    at: normalized,
                    clientPoint: { x: e.clientX, y: e.clientY },
                });
            }
        };
        target.addEventListener('pointerdown', onDown, true);
        target.addEventListener('pointerup', onUp, true);
        st.unbind3d = () => {
            target.removeEventListener('pointerdown', onDown, true);
            target.removeEventListener('pointerup', onUp, true);
        };
    }

    function openComposer(st, draft) {
        st.draft = draft;
        if (!st.active)
            setActive(st.paneId, true);
        else
            paintUI(st);
    }

    async function sendToAgent(st, annotation) {
        const adapter = adapters?.get(st.paneId);
        const media = adapter?.getMediaContext?.() ?? null;
        let still = null;
        if (media?.captureStill) {
            try { still = await media.captureStill(); }
            catch { still = null; }
        }
        const file = st.meta.path || st.meta.title || annotation.file || '';
        const { text, request } = buildAgentAnnotationMessage(annotation, {
            file,
            editorId: st.meta.editorId,
            style: styleOf(st),
            videoSettings: media ? { width: media.width, height: media.height, fps: media.fps } : null,
            still,
        });
        const detail = {
            text,
            request,
            annotation,
            still,
            file,
            paneId: st.paneId,
            handled: false,
        };
        const event = new CustomEvent(ASK_AGENT_EVENT, { detail, cancelable: true });
        window.dispatchEvent(event);
        if (detail.handled === true || event.defaultPrevented) {
            openAgent?.(st.paneId);
            toast(l10n('workbench.ui.ann-sent-to-agent', 'Sent annotation to agent'));
        }
        else {
            toast(l10n('workbench.ui.ann-no-agent-pane', 'No linked agent pane is open for this view — annotation saved'));
        }
    }

    function jumpTo(st, item) {
        st.selectedId = item.id;
        const adapter = adapters?.get(st.paneId);
        try { adapter?.jumpTo?.(item); } catch { /* isolate */ }
        notifyState(st);
        // Pulse matching pin in overlay
        const pin = st.stageEl?.querySelector(`.pane-ann-pin[data-ann-id="${CSS.escape(item.id)}"]`);
        if (pin) {
            pin.classList.remove('pulse');
            void pin.offsetWidth;
            pin.classList.add('pulse');
        }
    }

    /** Compute the positioning box inside the pane for marks and overlay (aligns to video/3D canvas when present). */
    function overlayBoxOf(st) {
        const body = st.paneEl?.querySelector(':scope > .detail-body') ?? st.paneEl;
        if (!body)
            return null;
        const bodyRect = body.getBoundingClientRect();
        const style = styleOf(st);
        const adapter = adapters?.get(st.paneId);
        const target = (style === 'vse' || style === '3d') ? adapter?.getTargetElement?.() : null;
        if (target && target.isConnected) {
            const tr = target.getBoundingClientRect();
            if (tr.width > 16 && tr.height > 16)
                return { left: tr.left - bodyRect.left, top: tr.top - bodyRect.top, width: tr.width, height: tr.height, rect: tr, target };
        }
        return { left: 0, top: 0, width: bodyRect.width, height: bodyRect.height, rect: bodyRect, target: body };
    }

    /** Repaint only the marks layer (SVG regions/strokes + projected pins) — called at 60fps on 3D orbit! */
    function paintMarks(st) {
        const marks = st.stageEl?.querySelector('.pane-ann-marks');
        if (!marks)
            return;
        const box = overlayBoxOf(st);
        if (!box)
            return;
        Object.assign(marks.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
        const svg = marks.querySelector('svg.pane-ann-svg');
        const pinsHost = marks.querySelector('.pane-ann-pins');
        if (!svg || !pinsHost)
            return;
        svg.replaceChildren();
        pinsHost.replaceChildren();

        const style = styleOf(st);
        const adapter = adapters?.get(st.paneId);
        const media = style === 'vse' ? adapter?.getMediaContext?.() : null;
        const items = st.snapshot.items.filter(it => st.filter === 'all' ? true : st.filter === 'resolved' ? it.resolved : !it.resolved);

        for (const item of items) {
            const a = item.anchor;
            const selected = item.id === st.selectedId;
            let px = null, py = null, dim = false;

            if (a?.kind === '3d' && adapter?.projectAnchor) {
                const proj = adapter.projectAnchor(a, box.rect);
                if (!proj || !proj.visible)
                    continue;
                px = proj.x;
                py = proj.y;
            }
            else if (a?.kind === 'frame') {
                if (media && Math.abs(media.currentTime - a.time) > 0.6)
                    dim = true;
                const reg = a.region ?? item.region;
                const pt = a.point ?? item.at ?? (reg ? { x: reg.x + reg.w / 2, y: reg.y + reg.h / 2 } : null);
                const strokes = a.strokes ?? item.strokes;
                if (reg)
                    svg.append(svgEl('rect', { x: reg.x, y: reg.y, width: reg.w, height: reg.h, class: `pane-ann-rect${selected ? ' selected' : ''}${dim ? ' dim' : ''}` }));
                if (strokes)
                    for (const s of strokes)
                        svg.append(svgEl('polyline', { points: s.points.map(p => `${p.x},${p.y}`).join(' '), class: `pane-ann-stroke${selected ? ' selected' : ''}${dim ? ' dim' : ''}`, ...(s.color ? { stroke: s.color } : {}) }));
                if (pt) {
                    px = pt.x * box.width;
                    py = pt.y * box.height;
                }
            }
            else if (a?.kind === 'canvas' || a?.kind === 'surface') {
                const reg = a.kind === 'surface' ? (a.region ?? item.region) : (a.w && a.h ? { x: a.x, y: a.y, w: a.w, h: a.h } : item.region);
                const strokes = a.strokes ?? item.strokes;
                if (reg)
                    svg.append(svgEl('rect', { x: reg.x, y: reg.y, width: reg.w, height: reg.h, class: `pane-ann-rect${selected ? ' selected' : ''}` }));
                if (strokes)
                    for (const s of strokes)
                        svg.append(svgEl('polyline', { points: s.points.map(p => `${p.x},${p.y}`).join(' '), class: `pane-ann-stroke${selected ? ' selected' : ''}`, ...(s.color ? { stroke: s.color } : {}) }));
                px = a.x * box.width;
                py = a.y * box.height;
            }
            else if (item.at || item.region) {
                if (item.region)
                    svg.append(svgEl('rect', { x: item.region.x, y: item.region.y, width: item.region.w, height: item.region.h, class: `pane-ann-rect${selected ? ' selected' : ''}` }));
                const pt = item.at ?? { x: item.region.x + item.region.w / 2, y: item.region.y + item.region.h / 2 };
                px = pt.x * box.width;
                py = pt.y * box.height;
            }

            if (px !== null && py !== null) {
                const pinAnchor = anchorSummary(item.anchor);
                const pin = h('button', {
                    type: 'button',
                    class: `pane-ann-pin${selected ? ' selected' : ''}${item.resolved ? ' resolved' : ''}${dim ? ' dim' : ''}`,
                    'data-ann-id': item.id,
                    // i18n-ignore: user-authored annotation text with anchor summary
                    title: pinAnchor ? `${pinAnchor} — ${item.text}` : item.text,
                    style: { left: `${px}px`, top: `${py}px` },
                    onClick: e => { e.stopPropagation(); jumpTo(st, item); },
                }, String(item.index));
                pinsHost.append(pin);
            }
        }

        // Also draw draft preview (box/stroke/pin currently being composed)
        if (st.draft) {
            const da = st.draft.anchor;
            const reg = st.draft.region ?? (da?.kind === 'frame' || da?.kind === 'surface' ? da.region : da?.kind === 'canvas' && da.w && da.h ? { x: da.x, y: da.y, w: da.w, h: da.h } : null);
            const strokes = st.draft.strokes ?? (da?.kind === 'frame' || da?.kind === 'canvas' || da?.kind === 'surface' ? da.strokes : null);
            if (reg)
                svg.append(svgEl('rect', { x: reg.x, y: reg.y, width: reg.w, height: reg.h, class: 'pane-ann-rect draft' }));
            if (strokes)
                for (const s of strokes)
                    svg.append(svgEl('polyline', { points: s.points.map(p => `${p.x},${p.y}`).join(' '), class: 'pane-ann-stroke draft' }));
        }
    }

    function paintComposer(st) {
        st.composerEl?.remove();
        st.composerEl = null;
        if (!st.active || !st.draft || !st.stageEl)
            return;
        const draft = st.draft;
        const summary = anchorSummary(draft.anchor) || draft.label || l10n('workbench.ui.ann-anchor-pin', 'Pinned location');
        const input = h('textarea', {
            class: 'pane-ann-input',
            rows: 2,
            placeholder: l10n('workbench.ui.ann-placeholder', 'Write a comment or instruction…'),
            'aria-label': l10n('workbench.ui.ann-placeholder', 'Write a comment or instruction…'),
        });
        const submit = async (askAgent = false) => {
            const text = input.value.trim();
            if (!text || !st.store)
                return;
            try {
                const created = await st.store.create({
                    text,
                    anchor: draft.anchor,
                    at: draft.at ?? undefined,
                    region: draft.region ?? undefined,
                    strokes: draft.strokes ?? undefined,
                    element: draft.element ?? undefined,
                    file: st.meta.path || undefined,
                });
                st.draft = null;
                if (created)
                    st.selectedId = created.id;
                st.railOpen = true;
                notifyState(st);
                try { onOpenRail?.(st.paneId); } catch { /* isolate */ }
                if (askAgent && created)
                    await sendToAgent(st, created);
            }
            catch (e) {
                toast(String(e?.message ?? e), true);
            }
        };
        input.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit(false);
            }
            else if (e.key === 'Escape') {
                e.preventDefault();
                st.draft = null;
                paintUI(st);
            }
        });
        input.addEventListener('keypress', e => e.stopPropagation());
        input.addEventListener('keyup', e => e.stopPropagation());

        const pop = h('div', { class: 'pane-ann-composer', role: 'dialog', 'aria-label': l10n('workbench.ui.ann-new', 'New annotation') },
            h('div', { class: 'pane-ann-composer-head' },
                h('span', { class: 'pane-ann-chip' }, summary),
                button(icon('x', 14), () => { st.draft = null; paintUI(st); }, { class: 'quiet', 'aria-label': l10n('workbench.ui.ann-cancel', 'Cancel') }),
            ),
            input,
            h('div', { class: 'pane-ann-composer-foot' },
                button(l10n('workbench.ui.ann-post', 'Post'), () => void submit(false), { class: 'primary' }),
                button(l10n('workbench.ui.ann-post-agent', 'Post and ask agent'), () => void submit(true), { class: 'quiet' }),
            ),
        );

        // Position near clientPoint within stage bounds
        const stageRect = st.stageEl.getBoundingClientRect();
        if (draft.clientPoint && stageRect.width > 0) {
            const left = Math.min(Math.max(12, draft.clientPoint.x - stageRect.left + 12), Math.max(12, stageRect.width - 312));
            const top = Math.min(Math.max(48, draft.clientPoint.y - stageRect.top + 12), Math.max(48, stageRect.height - 170));
            Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
        }
        st.composerEl = pop;
        st.stageEl.append(pop);
        requestAnimationFrame(() => input.focus());
    }

    function buildRailElement(st) {
        const all = st.store?.all() ?? [];
        const open = all.filter(a => !isAnnotationResolved(a));
        const resolved = all.filter(a => isAnnotationResolved(a));
        const shown = st.filter === 'open' ? open : st.filter === 'resolved' ? resolved : all;
        const indexById = new Map(all.map((a, i) => [a.id, i + 1]));

        const filterBtn = (id, label) => button(label, () => { st.filter = id; paintDockedRails(); }, {
            class: `quiet pane-ann-filter${st.filter === id ? ' active' : ''}`,
            'aria-pressed': String(st.filter === id),
        });

        const listEl = h('div', { class: 'pane-ann-list' });
        if (!shown.length) {
            listEl.append(h('div', { class: 'pane-ann-empty' },
                st.filter === 'resolved'
                    ? l10n('workbench.ui.ann-none-resolved', 'No resolved annotations yet.')
                    : l10n('workbench.ui.ann-none-open', 'No open annotations yet. Turn on Annotate and click or draw on the canvas to add one.'),
            ));
        }
        else {
            for (const a of shown) {
                const idx = indexById.get(a.id) ?? 1;
                const isRes = isAnnotationResolved(a);
                const viewItem = st.snapshot.items.find(x => x.id === a.id) ?? toViewItems([a])[0];
                const summary = anchorSummary(a.anchor) || (a.element ?? '');
                const repliesEl = a.replies?.length ? h('div', { class: 'pane-ann-replies' },
                    ...a.replies.map(r => h('div', { class: 'pane-ann-reply' },
                        h('span', { class: 'pane-ann-reply-author' }, shortAuthor(r.from)),
                        h('span', { class: 'pane-ann-reply-text' }, r.text),
                    )),
                ) : null;

                let editForm = null;
                if (st.editingId === a.id) {
                    const eInput = h('textarea', {
                        class: 'pane-ann-edit-input',
                        rows: 3,
                        placeholder: l10n('workbench.ui.ann-edit-placeholder', 'Edit annotation…'),
                    });
                    eInput.value = a.text;
                    const saveEdit = async () => {
                        const v = eInput.value.trim();
                        if (!v || !st.store)
                            return;
                        try {
                            if (v !== a.text)
                                await st.store.edit(a.id, { text: v });
                            st.editingId = null;
                            notifyState(st);
                        }
                        catch (err) {
                            toast(String(err?.message ?? err), true);
                        }
                    };
                    eInput.addEventListener('keydown', e => {
                        e.stopPropagation();
                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void saveEdit(); }
                        if (e.key === 'Escape') { e.preventDefault(); st.editingId = null; paintDockedRails(); }
                    });
                    eInput.addEventListener('keypress', e => e.stopPropagation());
                    eInput.addEventListener('keyup', e => e.stopPropagation());
                    editForm = h('div', { class: 'pane-ann-edit-form', onClick: e => e.stopPropagation() },
                        eInput,
                        h('div', { class: 'pane-ann-edit-actions' },
                            button(l10n('workbench.ui.ann-save', 'Save'), e => { e.stopPropagation(); void saveEdit(); }, { class: 'primary' }),
                            button(l10n('workbench.ui.ann-cancel', 'Cancel'), e => { e.stopPropagation(); st.editingId = null; paintDockedRails(); }, { class: 'quiet' }),
                        ),
                    );
                    requestAnimationFrame(() => {
                        eInput.focus();
                        eInput.setSelectionRange(eInput.value.length, eInput.value.length);
                    });
                }

                let replyForm = null;
                if (st.replyingId === a.id) {
                    const rInput = h('input', { class: 'pane-ann-reply-input', type: 'text', placeholder: l10n('workbench.ui.ann-reply-placeholder', 'Write a reply…') });
                    const sendReply = async () => {
                        const v = rInput.value.trim();
                        if (!v || !st.store)
                            return;
                        await st.store.reply(a.id, { text: v });
                        st.replyingId = null;
                        notifyState(st);
                    };
                    rInput.addEventListener('keydown', e => {
                        e.stopPropagation();
                        if (e.key === 'Enter') { e.preventDefault(); void sendReply(); }
                        if (e.key === 'Escape') { e.preventDefault(); st.replyingId = null; paintDockedRails(); }
                    });
                    rInput.addEventListener('keypress', e => e.stopPropagation());
                    rInput.addEventListener('keyup', e => e.stopPropagation());
                    replyForm = h('div', { class: 'pane-ann-reply-form', onClick: e => e.stopPropagation() },
                        rInput,
                        button(l10n('workbench.ui.ann-send', 'Send'), e => { e.stopPropagation(); void sendReply(); }, { class: 'primary' }),
                    );
                    requestAnimationFrame(() => rInput.focus());
                }

                const metaLabel = `${shortAuthor(a.from)} · ${relativeTime(a.t || a.moment)}${a.editedAt ? ` · ${l10n('workbench.ui.ann-edited', 'Edited')}` : ''}`;

                const card = h('article', {
                    class: `pane-ann-card${st.selectedId === a.id ? ' selected' : ''}${isRes ? ' resolved' : ''}`,
                    'data-ann-id': a.id,
                    onClick: () => jumpTo(st, viewItem),
                },
                h('div', { class: 'pane-ann-card-head' },
                    h('span', { class: 'pane-ann-num' }, String(idx)),
                    summary ? h('button', { type: 'button', class: 'pane-ann-chip', onClick: e => { e.stopPropagation(); jumpTo(st, viewItem); } }, summary) : null,
                    h('span', { class: 'pane-ann-meta' }, metaLabel),
                ),
                editForm ?? h('p', {
                    class: 'pane-ann-text',
                    onDblClick: e => {
                        e.stopPropagation();
                        st.replyingId = null;
                        st.editingId = a.id;
                        paintDockedRails();
                    },
                }, a.text),
                repliesEl,
                replyForm,
                h('div', { class: 'pane-ann-card-actions' },
                    button(l10n('workbench.ui.ann-reply', 'Reply'), e => {
                        e.stopPropagation();
                        st.editingId = null;
                        st.replyingId = st.replyingId === a.id ? null : a.id;
                        paintDockedRails();
                    }, { class: 'quiet' }),
                    button(l10n('workbench.ui.ann-edit', 'Edit'), e => {
                        e.stopPropagation();
                        st.replyingId = null;
                        st.editingId = st.editingId === a.id ? null : a.id;
                        paintDockedRails();
                    }, { class: 'quiet' }),
                    isRes
                        ? button(l10n('workbench.ui.ann-reopen', 'Reopen'), e => { e.stopPropagation(); void st.store?.reopen(a.id); }, { class: 'quiet' })
                        : button(l10n('workbench.ui.ann-resolve', 'Resolve'), e => { e.stopPropagation(); void st.store?.resolve(a.id); }, { class: 'quiet' }),
                    button(l10n('workbench.ui.ann-ask-agent', 'Ask agent'), e => { e.stopPropagation(); void sendToAgent(st, a); }, { class: 'quiet' }),
                ));
                listEl.append(card);
            }
        }

        return h('aside', { class: 'pane-ann-rail', 'aria-label': l10n('workbench.ui.ann-rail-label', 'Annotations') },
            h('div', { class: 'pane-ann-rail-head' },
                button(
                    st.active ? l10n('workbench.ui.ann-done', 'Done') : l10n('workbench.ui.ann-start', 'Annotate'),
                    () => setActive(st.paneId, !st.active),
                    { class: st.active ? 'primary pane-ann-toggle' : 'quiet pane-ann-toggle', 'aria-pressed': String(st.active) },
                ),
                h('div', { class: 'pane-ann-filters' },
                    filterBtn('open', l10n('workbench.ui.ann-filter-open', 'Open ({n})', { n: open.length })),
                    filterBtn('resolved', l10n('workbench.ui.ann-filter-resolved', 'Resolved ({n})', { n: resolved.length })),
                    filterBtn('all', l10n('workbench.ui.ann-filter-all', 'All')),
                ),
            ),
            listEl,
        );
    }

    function paintDockedRails() {
        for (const m of dockMounts) {
            if (!m.container?.isConnected)
                continue;
            const pid = m.getPaneId?.();
            m.container.replaceChildren();
            if (!pid)
                continue;
            const st = panes.get(pid);
            if (!st)
                continue;
            m.container.append(buildRailElement(st));
        }
    }

    function paintRail() {
        // The annotations list lives in the RHS dock (`mountDock`), never as an overlay over the main canvas.
        paintDockedRails();
    }

    /** Build the interactive pointer canvas for VSE, Canvas (Draw/Paint/EDA/PDF/Image), and Universal panes. */
    function buildPointerCanvas(st) {
        const style = styleOf(st);
        if (style === '3d' || style === 'doc' || style === 'sheet')
            return null;
        const box = overlayBoxOf(st);
        if (!box)
            return null;
        const layer = h('div', {
            class: `pane-ann-canvas tool-${st.tool}`,
            'data-ann-style': style,
            style: { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` },
        });
        const liveSvg = svgEl('svg', { class: 'pane-ann-live-svg', viewBox: '0 0 1 1', preserveAspectRatio: 'none' });
        layer.append(liveSvg);

        let gesture = null;
        const norm = e => {
            const r = layer.getBoundingClientRect();
            return { x: clamp01((e.clientX - r.left) / (r.width || 1)), y: clamp01((e.clientY - r.top) / (r.height || 1)), rect: r };
        };

        layer.addEventListener('pointerdown', e => {
            if (e.button !== 0)
                return;
            e.preventDefault();
            e.stopPropagation();
            layer.setPointerCapture(e.pointerId);
            const p = norm(e);
            const mode = e.shiftKey ? 'draw' : st.tool;
            gesture = { mode, from: p, points: [{ x: p.x, y: p.y }], region: null, clientX: e.clientX, clientY: e.clientY };
            liveSvg.replaceChildren();
        });
        layer.addEventListener('pointermove', e => {
            if (!gesture)
                return;
            const p = norm(e);
            liveSvg.replaceChildren();
            if (gesture.mode === 'draw') {
                gesture.points.push({ x: p.x, y: p.y });
                liveSvg.append(svgEl('polyline', { points: gesture.points.map(pt => `${pt.x},${pt.y}`).join(' '), class: 'pane-ann-stroke draft' }));
            }
            else if (gesture.mode === 'region' || Math.hypot(e.clientX - gesture.clientX, e.clientY - gesture.clientY) > 8) {
                gesture.mode = 'region';
                const x = Math.min(gesture.from.x, p.x), y = Math.min(gesture.from.y, p.y);
                const w = Math.abs(p.x - gesture.from.x), hVal = Math.abs(p.y - gesture.from.y);
                gesture.region = { x, y, w, h: hVal };
                liveSvg.append(svgEl('rect', { x, y, width: w, height: hVal, class: 'pane-ann-rect draft' }));
            }
        });
        layer.addEventListener('pointerup', e => {
            if (!gesture)
                return;
            const g = gesture;
            gesture = null;
            liveSvg.replaceChildren();
            const p = norm(e);
            const adapter = adapters?.get(st.paneId);
            const reg = g.region && g.region.w >= 0.01 && g.region.h >= 0.01 ? g.region : null;
            const strokes = g.mode === 'draw' && g.points.length >= 2 ? [{ points: g.points, color: '#ff3b30', width: 3 }] : null;
            const pt = reg ? { x: reg.x + reg.w / 2, y: reg.y + reg.h / 2 } : { x: p.x, y: p.y };

            if (style === 'vse') {
                const media = adapter?.getMediaContext?.() ?? { currentTime: 0, fps: 30 };
                const time = Math.max(0, Number(media.currentTime) || 0);
                const fps = Number(media.fps) > 0 ? Number(media.fps) : 30;
                const anchor = {
                    kind: 'frame',
                    time,
                    frameIndex: Math.round(time * fps),
                    fps,
                    ...(reg ? { region: reg } : { point: pt }),
                    ...(strokes ? { strokes } : {}),
                };
                openComposer(st, { anchor, at: pt, region: reg, strokes, clientPoint: { x: e.clientX, y: e.clientY } });
                return;
            }

            // Ask editor adapter first (e.g. PDF page, Draw element id)
            const native = adapter?.captureAt?.({ clientX: e.clientX, clientY: e.clientY, rect: p.rect, normalized: pt });
            if (native) {
                const a = native.anchor;
                if (a.kind === 'canvas') {
                    const merged = { ...a, ...(reg ? { x: reg.x, y: reg.y, w: reg.w, h: reg.h } : {}), ...(strokes ? { strokes } : {}) };
                    openComposer(st, { ...native, anchor: merged, at: pt, region: reg, strokes, clientPoint: { x: e.clientX, y: e.clientY } });
                    return;
                }
                openComposer(st, { ...native, clientPoint: { x: e.clientX, y: e.clientY } });
                return;
            }

            if (style === 'canvas') {
                const anchor = {
                    kind: 'canvas',
                    x: reg ? reg.x : pt.x,
                    y: reg ? reg.y : pt.y,
                    ...(reg ? { w: reg.w, h: reg.h } : {}),
                    ...(strokes ? { strokes } : {}),
                };
                openComposer(st, { anchor, at: pt, region: reg, strokes, clientPoint: { x: e.clientX, y: e.clientY } });
                return;
            }

            // Universal fallback: briefly hide overlay to inspect underlying element selector/label!
            layer.style.pointerEvents = 'none';
            const hitEl = document.elementFromPoint(e.clientX, e.clientY);
            layer.style.pointerEvents = '';
            const { selector, label } = describeElement(hitEl);
            const anchor = {
                kind: 'surface',
                x: pt.x,
                y: pt.y,
                ...(reg ? { region: reg } : {}),
                ...(strokes ? { strokes } : {}),
                ...(selector ? { selector } : {}),
                ...(label ? { label } : {}),
            };
            openComposer(st, { anchor, at: pt, region: reg, strokes, label, clientPoint: { x: e.clientX, y: e.clientY } });
        });
        // Forward trackpad two-finger pan (`wheel`) and pinch-zoom (`ctrl/meta+wheel`, Safari `gesture*`)
        // straight through the transparent annotation canvas to the underlying editor viewport, and always
        // prevent default on pinch gestures so the browser never zooms the entire page while annotating.
        const elementUnder = (x, y) => {
            layer.style.pointerEvents = 'none';
            const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
            layer.style.pointerEvents = '';
            return hit;
        };
        layer.addEventListener('wheel', e => {
            if (e.ctrlKey || e.metaKey)
                e.preventDefault();
            e.stopPropagation();
            const under = elementUnder(e.clientX, e.clientY);
            if (under && under !== layer) {
                const fwd = new WheelEvent('wheel', {
                    deltaX: e.deltaX,
                    deltaY: e.deltaY,
                    deltaZ: e.deltaZ,
                    deltaMode: e.deltaMode,
                    clientX: e.clientX,
                    clientY: e.clientY,
                    screenX: e.screenX,
                    screenY: e.screenY,
                    ctrlKey: e.ctrlKey,
                    metaKey: e.metaKey,
                    altKey: e.altKey,
                    shiftKey: e.shiftKey,
                    bubbles: true,
                    cancelable: true,
                });
                const cancelled = !under.dispatchEvent(fwd);
                if (cancelled)
                    e.preventDefault();
            }
            requestAnimationFrame(() => { if (st.active) paintMarks(st); });
        }, { passive: false });
        for (const gtype of ['gesturestart', 'gesturechange', 'gestureend']) {
            layer.addEventListener(gtype, e => {
                e.preventDefault();
                e.stopPropagation();
                const cx = typeof e.clientX === 'number' ? e.clientX : layer.getBoundingClientRect().left + layer.clientWidth / 2;
                const cy = typeof e.clientY === 'number' ? e.clientY : layer.getBoundingClientRect().top + layer.clientHeight / 2;
                const under = elementUnder(cx, cy);
                if (under && under !== layer) {
                    const fwd = new Event(gtype, { bubbles: true, cancelable: true });
                    try {
                        Object.defineProperties(fwd, {
                            scale: { value: e.scale },
                            rotation: { value: e.rotation },
                            clientX: { value: cx },
                            clientY: { value: cy },
                        });
                    } catch { /* ignore */ }
                    under.dispatchEvent(fwd);
                }
                requestAnimationFrame(() => { if (st.active) paintMarks(st); });
            }, { passive: false });
        }
        return layer;
    }

    /** Capture current selection in Doc/Code/Sheet panes when user clicks the bar's quick-annotate button. */
    function captureSelectionAction(st) {
        const adapter = adapters?.get(st.paneId);
        const draft = adapter?.captureSelection?.();
        if (draft) {
            openComposer(st, draft);
            return;
        }
        // Fallback for generic text/markdown panes using DOM Selection API
        const sel = window.getSelection?.();
        const quote = sel?.toString?.().trim() ?? '';
        if (quote) {
            const range = sel.rangeCount ? sel.getRangeAt(0) : null;
            const r = range?.getBoundingClientRect?.();
            openComposer(st, {
                anchor: { kind: 'text', quote: quote.slice(0, 400) },
                clientPoint: r ? { x: r.right, y: r.bottom } : null,
            });
            return;
        }
        toast(l10n('workbench.ui.ann-select-first', 'Select text, a line, or a cell first'));
    }

    function paintUI(st) {
        if (!st.paneEl?.isConnected)
            return;
        const body = st.paneEl.querySelector(':scope > .detail-body') ?? st.paneEl;
        if (!st.active) {
            st.stageEl?.remove();
            st.stageEl = null;
            st.railEl = null;
            st.composerEl = null;
            st.unbind3d?.();
            st.unbind3d = null;
            st.unsubView?.();
            st.unsubView = null;
            return;
        }

        if (!st.stageEl || st.stageEl.parentNode !== body) {
            st.stageEl?.remove();
            st.stageEl = h('div', { class: 'pane-ann-stage' });
            body.append(st.stageEl);
        }
        st.stageEl.replaceChildren();

        const style = styleOf(st);
        const toolBtn = (id, label, iconName) => button(h('span', { class: 'pane-ann-tool-in' }, icon(iconName, 14), h('span', {}, label)), () => {
            st.tool = id;
            paintUI(st);
        }, { class: `quiet pane-ann-tool${st.tool === id ? ' active' : ''}`, 'aria-pressed': String(st.tool === id) });

        let modeControls = [];
        if (style === '3d') {
            modeControls = [h('span', { class: 'pane-ann-hint' }, l10n('workbench.ui.ann-hint-3d', 'Click a 3D surface to pin · Drag to orbit'))];
        }
        else if (style === 'doc') {
            modeControls = [
                h('span', { class: 'pane-ann-hint' }, l10n('workbench.ui.ann-hint-doc', 'Select text or click a line to comment')),
                button(l10n('workbench.ui.ann-comment-selection', 'Comment on selection'), () => captureSelectionAction(st), { class: 'primary' }),
            ];
        }
        else if (style === 'sheet') {
            modeControls = [
                h('span', { class: 'pane-ann-hint' }, l10n('workbench.ui.ann-hint-sheet', 'Click any cell to annotate')),
                button(l10n('workbench.ui.ann-annotate-cell', 'Annotate selected cell'), () => captureSelectionAction(st), { class: 'primary' }),
            ];
        }
        else {
            const media = style === 'vse' ? adapters?.get(st.paneId)?.getMediaContext?.() : null;
            modeControls = [
                toolBtn('pin', l10n('workbench.ui.ann-tool-pin', 'Pin'), 'pin'),
                toolBtn('region', l10n('workbench.ui.ann-tool-region', 'Region'), 'crop'),
                toolBtn('draw', l10n('workbench.ui.ann-tool-draw', 'Draw'), 'pen'),
                ...(media ? [h('span', { class: 'pane-ann-chip' }, anchorSummary({ kind: 'frame', time: media.currentTime, frameIndex: Math.round(media.currentTime * (media.fps || 30)), fps: media.fps || 30 }))] : []),
            ];
        }

        const bar = h('div', { class: 'pane-ann-bar', role: 'toolbar', 'aria-label': l10n('workbench.ui.ann-toolbar', 'Annotation tools') },
            ...modeControls,
            h('span', { class: 'pane-ann-sep' }),
            button(icon('list', 14), () => { try { onOpenRail?.(st.paneId); } catch { /* isolate */ } }, {
                class: 'quiet',
                title: l10n('workbench.ui.ann-toggle-rail', 'Show annotations in sidebar'),
                'aria-label': l10n('workbench.ui.ann-toggle-rail', 'Show annotations in sidebar'),
            }),
            button(l10n('workbench.ui.ann-done', 'Done'), () => setActive(st.paneId, false), { class: 'quiet' }),
        );

        const marks = h('div', { class: 'pane-ann-marks' },
            svgEl('svg', { class: 'pane-ann-svg', viewBox: '0 0 1 1', preserveAspectRatio: 'none' }),
            h('div', { class: 'pane-ann-pins' }),
        );

        const pointerCanvas = buildPointerCanvas(st);
        if (pointerCanvas)
            st.stageEl.append(pointerCanvas);
        st.stageEl.append(marks, bar);
        paintMarks(st);
        paintRail(st);
        paintComposer(st);
        bindAdapterView(st);
        bind3dCapture(st);
    }

    function setActive(paneId, next) {
        const st = ensureState(paneId);
        const target = typeof next === 'boolean' ? next : !st.active;
        if (st.active === target)
            return st.active;
        st.active = target;
        if (target)
            st.railOpen = true;
        else
            st.draft = null;
        const adapter = adapters?.get(paneId);
        try { adapter?.setAnnotating?.(st.active); } catch { /* isolate */ }
        notifyState(st);
        if (st.active)
            try { onOpenRail?.(paneId); } catch { /* isolate */ }
        if (!st.active)
            paintUI(st);
        return st.active;
    }

    if (adapters?.subscribe) {
        adapters.subscribe((paneId, handle) => {
            const st = panes.get(paneId);
            if (!st)
                return;
            try {
                handle?.setAnnotating?.(st.active);
                handle?.setAnnotations?.(st.snapshot.items);
            }
            catch { /* isolate */ }
            if (st.active)
                paintUI(st);
        });
    }

    return {
        syncPane({ paneId, paneEl, meta = {} }) {
            const st = ensureState(paneId);
            st.paneEl = paneEl;
            st.meta = meta;
            const nextKey = `${meta.source?.id ?? 'none'}|${meta.path ?? ''}|${meta.storageKey ?? meta.paneKind ?? ''}`;
            if (st.storeKey !== nextKey) {
                st.unsubStore?.();
                st.storeKey = nextKey;
                st.store = createAnnotationStore({
                    source: meta.source ?? null,
                    path: meta.path ?? null,
                    storageKey: meta.storageKey ?? `cagi:ann:${nextKey}`,
                    storage: safeStorage(),
                    me,
                });
                st.unsubStore = st.store.subscribe(() => notifyState(st));
                void st.store.load().catch(() => notifyState(st));
            }
            updateHeaderButton(st);
            if (st.active)
                paintUI(st);
        },
        toggle(paneId) {
            return setActive(paneId);
        },
        setActive,
        isActive(paneId) {
            return !!panes.get(paneId)?.active;
        },
        openCount(paneId) {
            return panes.get(paneId)?.store?.openCount() ?? 0;
        },
        getSnapshot(paneId) {
            return ensureState(paneId).snapshot;
        },
        subscribeState(paneId, cb) {
            const st = ensureState(paneId);
            st.stateSubs.add(cb);
            return () => st.stateSubs.delete(cb);
        },
        requestCreate(paneId, draft) {
            const st = ensureState(paneId);
            openComposer(st, draft);
        },
        selectAnnotation(paneId, id) {
            const st = ensureState(paneId);
            st.selectedId = id;
            if (id && !st.active)
                setActive(paneId, true);
            else {
                notifyState(st);
                if (id)
                    try { onOpenRail?.(paneId); } catch { /* isolate */ }
            }
        },
        /** Mount the annotations list into the RHS dock's panel body and keep it synced with the focused pane. */
        mountDock(container, getPaneId) {
            const entry = { container, getPaneId };
            dockMounts.add(entry);
            paintDockedRails();
            return () => {
                dockMounts.delete(entry);
                container.replaceChildren();
            };
        },
        /** Re-render any mounted RHS dock annotation panels (called when pane focus changes). */
        refreshDock() {
            paintDockedRails();
        },
        sweep(aliveIds) {
            const keep = new Set(aliveIds);
            for (const [id, st] of panes) {
                if (!keep.has(id)) {
                    st.unsubStore?.();
                    st.unsubView?.();
                    st.unbind3d?.();
                    st.stageEl?.remove();
                    panes.delete(id);
                }
            }
        },
    };
}
