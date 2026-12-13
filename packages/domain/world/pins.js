/**
 * Pins in the navigation sidebar (old commandagi's sidebar-layout): an interleaved list of fixed anchors and pinned
 * refs under the locked top row. The anchors are old commandagi's (apps · connections · marketplace · search; an
 * agent's skills are in its config, not an anchor), and always come back in canonical order. A ref keeps the gap it was placed in (above apps, between two anchors, or
 * below search: the default). A ref is a path or an id (a world id, a unit as world/uid, a run id, a project-relative
 * file path), not an ontology.
 *
 * Pins and the open history are "my state" (core/view.js layer c): kept per project in this browser, never in a file.
 * Recents come from open timestamps and never include what is already pinned.
 */
export const ANCHORS = Object.freeze(['apps', 'connections', 'marketplace', 'search']);
export const PIN_KINDS = Object.freeze(['world', 'unit', 'run', 'file']);
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const relative = p => typeof p === 'string' && p.length > 0 && p.length < 512 && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') && p.split('/').every(s => s && s !== '.' && s !== '..');
const PATHS = {
    world: p => ID.test(p),
    unit: p => { const [w, u, extra] = p.split('/'); return extra === undefined && ID.test(w ?? '') && ID.test(u ?? ''); },
    run: p => ID.test(p),
    file: relative
};
export function validRef(r) {
    return !!r && typeof r === 'object' && Object.keys(r).length === 2 && PIN_KINDS.includes(r.kind) && typeof r.path === 'string' && PATHS[r.kind](r.path);
}
export const pinKey = r => `${r.kind}:${r.path}`;
const clean = r => ({ kind: r.kind, path: r.path });
export const emptyPins = () => ({ slots: ANCHORS.map(anchor => ({ anchor })) });
/** Salvage stored pins slot by slot: junk dropped, duplicates dropped, anchors re-threaded in order, gaps kept. */
export function normalizePins(raw) {
    const slots = Array.isArray(raw?.slots) ? raw.slots : [];
    const buckets = new Map([[-1, []], ...ANCHORS.map((_, i) => [i, []])]), seen = new Set();
    let bucket = -1;
    for (const s of slots) {
        if (s && typeof s === 'object' && typeof s.anchor === 'string') {
            const i = ANCHORS.indexOf(s.anchor);
            if (i >= 0)
                bucket = i;
        }
        else if (s && typeof s === 'object' && validRef(s.ref) && !seen.has(pinKey(s.ref))) {
            seen.add(pinKey(s.ref));
            buckets.get(bucket).push({ ref: clean(s.ref) });
        }
    }
    return { slots: [...buckets.get(-1), ...ANCHORS.flatMap((anchor, i) => [{ anchor }, ...buckets.get(i)])] };
}
export const isPinned = (layout, ref) => layout.slots.some(s => s.ref && pinKey(s.ref) === pinKey(ref));
/** The refs in the gap after `anchor` (null: above the first anchor). */
export function pinnedIn(layout, anchor) {
    const out = [];
    let at = null;
    for (const s of layout.slots) {
        if (s.anchor)
            at = s.anchor;
        else if (at === anchor)
            out.push(s.ref);
    }
    return out;
}
/** Pin at the end of the gap after `anchor` (default: below the last anchor, search). Already pinned: unchanged. */
export function addPin(layout, ref, anchor = ANCHORS.at(-1)) {
    if (!validRef(ref))
        throw Error(`cannot pin ${JSON.stringify(ref)}`);
    const l = normalizePins(layout);
    if (isPinned(l, ref))
        return l;
    const slots = [...l.slots], i = anchor === null ? -1 : slots.findIndex(s => s.anchor === anchor);
    let at = i + 1;
    while (at < slots.length && slots[at].ref)
        at++;
    slots.splice(at, 0, { ref: clean(ref) });
    return { slots };
}
export function removePin(layout, key) { return normalizePins({ slots: layout.slots.filter(s => !(s.ref && pinKey(s.ref) === key)) }); }
/** Move a pin one slot up (-1) or down (+1); stepping over an anchor moves it into the neighbouring gap. */
export function movePin(layout, key, delta) {
    const slots = [...normalizePins(layout).slots], i = slots.findIndex(s => s.ref && pinKey(s.ref) === key), j = i + Math.sign(delta);
    if (i < 0 || j < 0 || j >= slots.length)
        return i < 0 ? layout : { slots };
    [slots[i], slots[j]] = [slots[j], slots[i]];
    return normalizePins({ slots });
}
/** Drop pins that `exists(ref)` says are gone (false). Keep unknown (undefined): a folder not listed yet is not missing. */
export function prunePins(layout, exists) { return { slots: layout.slots.filter(s => !s.ref || exists(s.ref) !== false) }; }
const MAX_OPENED = 30;
/** Note that `ref` was opened at `t` (ms): newest first, one entry per ref, bounded. */
export function recordOpen(opened, ref, t) {
    if (!validRef(ref) || !Number.isFinite(t))
        return opened;
    return [{ ref: clean(ref), t }, ...opened.filter(o => pinKey(o.ref) !== pinKey(ref))].slice(0, MAX_OPENED);
}
export function recentList(opened, layout, n = 5) { return [...opened].sort((a, b) => b.t - a.t).map(o => o.ref).filter(r => !isPinned(layout, r)).slice(0, n); }
/** One project's navigate state as stored in this browser: { pins, opened, seeded } (seeded: its suggested view was applied once). */
export function normalizeNavState(raw) {
    const opened = Array.isArray(raw?.opened) ? raw.opened.filter(o => validRef(o?.ref) && Number.isFinite(o.t)).map(o => ({ ref: clean(o.ref), t: o.t })) : [];
    return { pins: normalizePins(raw?.pins), opened: opened.slice(0, MAX_OPENED), seeded: raw?.seeded === true };
}
