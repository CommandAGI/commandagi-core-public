/**
 * Multiplayer (docs/sync.md § multiplayer): the pure rules of two or more people, or agents, in one document at once.
 * Nothing here reads a file, a socket or a clock.
 *
 *   mergeEdits(base, mine, theirs)   a save that met a newer version: both edits, when they change different lines of
 *                                    the version both read; else a conflict, which the caller keeps as two plain files
 *   presenceState(raw)               what one person shows the others of a pane: a cursor and a selection, clamped.
 *                                    Presence is a frame of the live session, never a file
 *   peerHue(id)                      one colour for one person, the same at every page
 *   peerSelections(peers, me)        what the others selected, for an editor to outline in its own view
 *
 * Why lines. A code document (`.3d.tsx`, `.sch.tsx`) says one thing on a line: a feature, a component, an attribute
 * list. Two edits of different lines are two intentions, and the merge keeps both, as `git merge` does. Two edits of
 * the same line are one place with two intentions; a merge would make a design that nobody wrote (docs/sync.md § why
 * not merge text), so the version that met the other first keeps the path and the other becomes a conflict copy.
 * Two pure insertions at the same place keep both: the one that was saved first, then the other.
 */

/** Lines with their endings, so joining them gives the text back byte for byte. */
const linesOf = text => (text === '' ? [] : text.match(/[^\n]*\n|[^\n]+$/g));

/** Above this many cells, the middle of a diff is one change (the merge then refuses more often, never wrongly). */
const DIFF_CELLS = 4_000_000;

/**
 * The changes from `a` to `b` as hunks over `a`'s lines: { start, end, lines } replaces a[start..end) with `lines`.
 * An insertion has start === end. Sorted by start; no two hunks touch.
 */
export function lineHunks(a, b) {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre])
        pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf])
        suf++;
    const am = a.slice(pre, a.length - suf), bm = b.slice(pre, b.length - suf);
    if (!am.length && !bm.length)
        return [];
    if (!am.length || !bm.length || am.length * bm.length > DIFF_CELLS)
        return [{ start: pre, end: pre + am.length, lines: bm }];
    // The longest common subsequence of the middle, by table; then the runs between its matches are the hunks.
    const n = am.length, m = bm.length, w = m + 1, t = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
            t[i * w + j] = am[i] === bm[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    const hunks = [];
    let i = 0, j = 0, open = null;
    const close = () => { if (open) { hunks.push(open); open = null; } };
    while (i < n || j < m) {
        if (i < n && j < m && am[i] === bm[j]) {
            close();
            i++;
            j++;
        }
        else if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) {
            open ??= { start: pre + i, end: pre + i, lines: [] };
            open.lines.push(bm[j++]);
        }
        else {
            open ??= { start: pre + i, end: pre + i, lines: [] };
            open.end = pre + ++i;
        }
    }
    close();
    return hunks;
}

const same = (x, y) => x.start === y.start && x.end === y.end && x.lines.length === y.lines.length && x.lines.every((l, k) => l === y.lines[k]);
/** Two hunks over the same base that cannot both be kept: they change a line in common, or one inserts inside what the other replaces. */
function clash(x, y) {
    if (same(x, y))
        return false;
    const xi = x.start === x.end, yi = y.start === y.end;
    if (xi && yi)
        return false;
    if (xi)
        return y.start < x.start && x.start < y.end;
    if (yi)
        return x.start < y.start && y.start < x.end;
    return x.start < y.end && y.start < x.end;
}

/**
 * A three-way merge of one text by lines. `base` is the version both writers read; `theirs` is the version saved first,
 * `mine` the one that met it. → { clean: true, text } with both edits, or { clean: false, at } (the base line where
 * they meet). The same three texts give the same answer at every page.
 */
export function mergeEdits(base, mine, theirs) {
    if (mine === theirs || theirs === base)
        return { clean: true, text: mine };
    if (mine === base)
        return { clean: true, text: theirs };
    const b = linesOf(base), ours = lineHunks(b, linesOf(mine)), other = lineHunks(b, linesOf(theirs));
    for (const x of ours)
        for (const y of other)
            if (clash(x, y))
                return { clean: false, at: Math.min(x.start, y.start) };
    // Theirs first: at one place, what was saved first comes first. A hunk both made is applied once.
    const all = [...other.map(h => ({ ...h, side: 0 })), ...ours.filter(x => !other.some(y => same(x, y))).map(h => ({ ...h, side: 1 }))];
    all.sort((x, y) => x.start - y.start || (x.start === x.end ? 0 : 1) - (y.start === y.end ? 0 : 1) || x.side - y.side);
    const out = [];
    let at = 0;
    for (const h of all) {
        out.push(...b.slice(at, h.start), ...h.lines);
        at = Math.max(at, h.end);
    }
    out.push(...b.slice(at));
    return { clean: true, text: out.join('') };
}

const unit = v => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
const short = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);

/**
 * What one person shows the others in a pane, from whatever the page sent: `cursor` { x, y } as fractions of the pane
 * (0..1), `selection` up to 20 things the editor names at a click (its deixis: { label, node?, path?, kind? }), and
 * `pane` (a page's own name for the pane). Anything else is dropped. → the state, or null when it says nothing.
 */
export function presenceState(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const out = {};
    const pane = short(raw.pane, 64);
    if (pane)
        out.pane = pane;
    if (raw.cursor && typeof raw.cursor === 'object') {
        const x = unit(raw.cursor.x), y = unit(raw.cursor.y);
        if (x !== null && y !== null)
            out.cursor = { x, y };
    }
    if (Array.isArray(raw.selection)) {
        const selection = raw.selection.slice(0, 20).map(s => {
            if (!s || typeof s !== 'object')
                return null;
            const t = {};
            for (const [k, n] of [['label', 120], ['node', 120], ['path', 300], ['kind', 60]]) {
                const v = short(s[k], n);
                if (v)
                    t[k] = v;
            }
            return t.label || t.node || t.path ? t : null;
        }).filter(Boolean);
        out.selection = selection;
    }
    return Object.keys(out).length ? out : null;
}

/** A hue (0..359) for a person's id: the same colour for them at every page. */
export function peerHue(id) {
    let h = 2166136261;
    for (const c of String(id ?? ''))
        h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return (h >>> 0) % 360;
}

/**
 * What the others in a file selected, as an editor takes it (its peers input): one entry per other session that
 * selected something, with the person's id, name and colour. `peers` are the live session's members
 * ({ session, who: { user, name }, state }); `me` is this page's own session and is left out. The selection passes
 * through `presenceState`, so an editor reads only the fields that a page may send.
 */
export function peerSelections(peers, me = null) {
    const out = [];
    for (const p of Array.isArray(peers) ? peers : []) {
        if (!p || p.session === me)
            continue;
        const selection = presenceState({ selection: p.state?.selection })?.selection ?? [];
        if (!selection.length)
            continue;
        const user = String(p.who?.user ?? p.session ?? '');
        out.push({ session: String(p.session ?? ''), user, name: String(p.who?.name ?? ''), hue: peerHue(user), selection });
    }
    return out;
}
