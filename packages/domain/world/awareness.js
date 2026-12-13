/**
 * The user agent's awareness of a folder (pure; docs/home.md § the line). Every account has one user agent: the
 * account's default agent, which also answers the account's texts and mail. For the folder a person stands in it keeps
 * three things, made in one model call so that they agree:
 *
 *   focus        one sentence for the agent itself: what matters to this person here now. It reads its last one when
 *                it looks again, so the awareness carries from one look to the next.
 *   line         the heading above the prompt bar ("New schematic or something else?"): short and serious.
 *   suggestions  at most four one-click actions that sharpen the line, the most likely first. Each is one entry of the
 *                menu the shell sent (a new document, an app's recommended action) or a prompt for an agent. A prompt
 *                may name the listed file it is about (`about`) and the menu entry of the kind it would make (`makes`):
 *                the tile takes its picture from them.
 *
 * The model reads a bounded listing (names, kinds, edit days, never contents), the menu and a few facts of the account.
 * Its answer is data to check: it picks menu entries by number and files by a listed name, so it cannot invent an
 * action or a file. Free text is read by the model; no template here reads a person's words (AGENTS.md § code).
 *
 * The platform asks the model and keeps the answer (api-worker data/home-awareness.ts); the shell draws it (home.js).
 */
import { isShipped } from './addresses.js';
export const LISTING_MAX = 60, RECENT_MAX = 10, NAME_MAX = 80, LISTING_BYTES = 6000;
export const MENU_MAX = 60, SUGGESTIONS_MAX = 4, PROMPT_MAX = 160, LINE_MAX = 60, FOCUS_MAX = 240, FACTS_MAX = 12;
/** What the model is asked to hold the line to. `LINE_MAX` is what the check accepts. */
const LINE_ASKED = 48;

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/**
 * The listing the model reads: `entries` [{ name, kind: 'file' | 'folder', t? (ms of the last edit) }] and `recent`
 * (names, newest first). At most `max` entries, the recently edited first and then by name; names cut to NAME_MAX; the
 * whole listing under LISTING_BYTES. `omitted` says how many entries were left out, so the model knows it saw a part.
 */
export function listingOf({ folder = '', entries = [], recent = [], max = LISTING_MAX } = {}) {
    const cap = Math.max(0, Math.min(max, LISTING_MAX));
    const rows = (Array.isArray(entries) ? entries : []).filter(e => e && typeof e.name === 'string' && e.name.trim())
        .map(e => ({ name: clip(e.name, NAME_MAX), kind: e.kind === 'folder' ? 'folder' : 'file', ...(Number.isFinite(e.t) ? { edited: new Date(e.t).toISOString().slice(0, 10), t: e.t } : {}) }));
    rows.sort((a, b) => (b.t ?? -Infinity) - (a.t ?? -Infinity) || a.name.localeCompare(b.name));
    const listing = { folder: clip(folder, 200), entries: [], recent: [...new Set((Array.isArray(recent) ? recent : []).map(r => clip(r, NAME_MAX)).filter(Boolean))].slice(0, RECENT_MAX), omitted: 0 };
    let bytes = JSON.stringify({ ...listing }).length;
    for (const { t, ...row } of rows.slice(0, cap)) {
        bytes += JSON.stringify(row).length + 1;
        if (bytes > LISTING_BYTES)
            break;
        listing.entries.push(row);
    }
    listing.omitted = rows.length - listing.entries.length;
    return listing;
}

/** A menu ref is the shell's own name of an action (`editor:eda`, `start:3d:bracket`): echoed, never read here. */
const REF = /^[a-z][a-z0-9-]{0,23}:[\x21-\x7e]{1,120}$/;
/**
 * The menu the model may pick from: what the shell can do in one click here. [{ ref, name, hint? }] → the same,
 * bounded: a ref the shell would not recognise as its own, a repeat or an entry with no name is left out.
 */
export function menuOf(list) {
    const seen = new Set(), out = [];
    for (const m of Array.isArray(list) ? list : []) {
        if (out.length >= MENU_MAX)
            break;
        if (!m || typeof m.ref !== 'string' || !REF.test(m.ref) || seen.has(m.ref) || typeof m.name !== 'string' || !m.name.trim())
            continue;
        seen.add(m.ref);
        out.push({ ref: m.ref, name: clip(m.name, 48), ...(typeof m.hint === 'string' && m.hint.trim() ? { hint: clip(m.hint, 120) } : {}) });
    }
    return out;
}

/**
 * What a look is about, bounded, from what the shell posts: { folder, app?: { id, name }, readOnly, listing, menu }.
 * What ships (`cloud://home/user-commandagi/global`, `…/examples`) is read-only for everyone, whatever the page says.
 */
export function lookOf(input = {}) {
    const folder = clip(input?.folder, 400);
    const app = typeof input?.app?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(input.app.id) ? { id: input.app.id, name: clip(input.app.name || input.app.id, 48) } : null;
    return {
        folder, app, readOnly: !!input?.readOnly || isShipped(folder),
        listing: listingOf({ folder, entries: Array.isArray(input?.entries) ? input.entries.slice(0, 2000) : [], recent: Array.isArray(input?.recent) ? input.recent.slice(0, 50) : [] }),
        menu: menuOf(input?.menu),
    };
}

/** FNV-1a over a string, as 16 hex digits (two passes with different offsets): a fingerprint, not a secret. */
export function fingerprint(text) {
    const pass = seed => { let h = seed >>> 0; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, '0'); };
    return pass(2166136261) + pass(3339675911);
}
/** Where a look is kept: one awareness per folder and app (the account is the keeper's part of the key). */
export const placeKey = look => fingerprint(`${look.folder}\n${look.app?.id ?? ''}`);
/**
 * What a look was made from, as `a1:<entries>:<fingerprint>`: the listing, the menu and `facts` (the account's part,
 * any string). The count is readable so that a folder that gained or lost several entries weighs more than one whose
 * recents only moved (`weighLook`).
 */
export const lookBasis = (look, facts = '') => `a1:${look.listing.entries.length + look.listing.omitted}:${fingerprint(JSON.stringify([look.folder, look.app?.id ?? '', look.readOnly, look.listing, look.menu.map(m => m.ref), facts]))}`;
/** How much the folder moved since the basis `previous`: `major` when it gained or lost three entries, or was never read. */
export function weighLook(previous, look) {
    const m = /^a1:(\d+):/.exec(previous ?? '');
    if (!m)
        return 'major';
    return Math.abs(look.listing.entries.length + look.listing.omitted - Number(m[1])) >= 3 ? 'major' : 'minor';
}

/** The agent's standing instructions. A change here is a new configuration of the model call. */
export const AWARENESS_INSTRUCTIONS = [
    'You are a person\'s own agent in CommandAGI, a workbench where people and their agents make real things: documents, 3D designs, circuit boards, sites, and worlds of devices with their simulations.',
    'The person has an empty prompt bar in front of them, in one folder. You are shown the folder (names, kinds and edit days, never contents), what they opened recently, a few facts of their account, what you thought here last time, and a numbered menu of what one click can start.',
    'Decide what matters to this person in this folder now. Answer with JSON:',
    'focus: one sentence for your own later use. What matters to this person here now, and what shows it.',
    `line: the heading above the prompt bar. A short, serious question that names the most likely next step and leaves room for another one, in the way of "New schematic or something else?". At most ${LINE_ASKED} characters. Plain words. No greeting, no name, no joke, no emoji, no quotation marks.`,
    `suggestions: 2 to ${SUGGESTIONS_MAX} one-click actions that sharpen the line, the most likely first. Each is one of two forms.`,
    'A menu entry: pick is its number, prompt is "", about is "", makes is 0.',
    `An instruction for an agent: pick is 0. prompt is one short imperative sentence, at most ${PROMPT_MAX} characters, that stands alone. about is the exact name of the one listed file or folder it is about, else "". makes is the menu number of the kind of document it would produce, else 0.`,
    'Rules. Name no file that is not listed. Pick no number that is not in the menu. In a read-only folder nothing can be written or changed: suggest what opens, explains or copies what is there, or starts something new of the person\'s own. With little to go on (a new account, an empty folder), suggest first things worth making and keep the line general. Prefer what the recent edits point at.',
].join('\n');

/** The answer's form (a strict JSON schema: every field is required, so an absent one is "" or 0). */
export const AWARENESS_SCHEMA = Object.freeze({
    name: 'home_awareness',
    schema: {
        type: 'object', additionalProperties: false, required: ['focus', 'line', 'suggestions'],
        properties: {
            focus: { type: 'string' },
            line: { type: 'string' },
            suggestions: {
                type: 'array',
                items: {
                    type: 'object', additionalProperties: false, required: ['pick', 'prompt', 'about', 'makes'],
                    properties: { pick: { type: 'integer' }, prompt: { type: 'string' }, about: { type: 'string' }, makes: { type: 'integer' } },
                },
            },
        },
    },
});

/**
 * What the model reads for one look. `agent`: the user agent's name; `account`: { threads: [title], files: [name],
 * agents: [name] } (names and titles, never bodies); `before`: the focus it kept here last time.
 */
export function awarenessBrief(look, { agent = '', account = {}, before = '' } = {}) {
    const few = list => (Array.isArray(list) ? list : []).map(x => clip(x, NAME_MAX)).filter(Boolean).slice(0, FACTS_MAX);
    const threads = few(account.threads), files = few(account.files), agents = few(account.agents);
    return JSON.stringify({
        you: clip(agent, 48) || 'the person\'s agent',
        folder: look.folder || '(no folder)',
        readOnly: look.readOnly,
        ...(look.app ? { app: look.app.name, note: `The person is in the ${look.app.name} app: the line and the suggestions are about that app's work.` } : {}),
        listing: { entries: look.listing.entries, recentlyOpened: look.listing.recent, entriesNotShown: look.listing.omitted },
        account: threads.length || files.length || agents.length ? { recentThreads: threads, recentFiles: files, agents } : 'a new account: nothing made yet',
        lastFocus: clip(before, FOCUS_MAX),
        menu: look.menu.map((m, i) => ({ n: i + 1, name: m.name, ...(m.hint ? { hint: m.hint } : {}) })),
    });
}

const lineOf = v => { const t = clip(String(v ?? '').replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, ''), LINE_MAX + 1); return t && t.length <= LINE_MAX ? t : ''; };
const promptOf = v => { const t = clip(v, PROMPT_MAX + 1); return t && t.length <= PROMPT_MAX ? t : ''; };

/**
 * The model's answer → { focus, line, suggestions: [{ ref } | { prompt, about?, makes? }] }, or null when it has no
 * usable line or no usable suggestion. A pick outside the menu, an empty or over-long prompt and a repeat are dropped;
 * `about` is kept only when it is a listed name, `makes` (a ref) only when its number is in the menu.
 */
export function checkAwareness(answer, look) {
    const line = lineOf(answer?.line);
    if (!line)
        return null;
    const names = new Set(look.listing.entries.map(e => e.name)), out = [], seen = new Set();
    const entry = n => Number.isInteger(n) && n >= 1 && n <= look.menu.length ? look.menu[n - 1] : null;
    for (const s of Array.isArray(answer?.suggestions) ? answer.suggestions : []) {
        if (out.length >= SUGGESTIONS_MAX)
            break;
        const picked = entry(s?.pick);
        if (picked) {
            if (!seen.has(picked.ref)) { seen.add(picked.ref); out.push({ ref: picked.ref }); }
            continue;
        }
        // A number that is not in the menu is not an instruction: the model meant an entry that does not exist.
        if (Number.isFinite(s?.pick) && s.pick !== 0)
            continue;
        const prompt = promptOf(s?.prompt), key = `ask:${prompt.toLowerCase()}`;
        if (!prompt || seen.has(key))
            continue;
        seen.add(key);
        const about = typeof s?.about === 'string' && names.has(s.about.trim()) ? s.about.trim() : '', makes = entry(s?.makes);
        out.push({ prompt, ...(about ? { about } : {}), ...(makes ? { makes: makes.ref } : {}) });
    }
    return out.length ? { focus: clip(answer?.focus, FOCUS_MAX), line, suggestions: out } : null;
}

/**
 * A kept awareness, held to the look that reads it: the menu or the folder may have changed since it was made. A
 * suggestion whose menu entry is gone is dropped; an `about` whose file is no longer listed and a `makes` that left the
 * menu are taken off their prompt. Null when it is not an awareness or nothing of it is left.
 */
export function keepAwareness(kept, look) {
    const line = lineOf(kept?.line);
    if (!line || !Array.isArray(kept?.suggestions))
        return null;
    const refs = new Set(look.menu.map(m => m.ref)), names = new Set(look.listing.entries.map(e => e.name)), out = [];
    for (const s of kept.suggestions.slice(0, SUGGESTIONS_MAX)) {
        if (typeof s?.ref === 'string') {
            if (refs.has(s.ref))
                out.push({ ref: s.ref });
            continue;
        }
        const prompt = promptOf(s?.prompt);
        if (prompt)
            out.push({ prompt, ...(typeof s.about === 'string' && names.has(s.about) ? { about: s.about } : {}), ...(typeof s.makes === 'string' && refs.has(s.makes) ? { makes: s.makes } : {}) });
    }
    return out.length ? { focus: clip(kept.focus, FOCUS_MAX), line, suggestions: out } : null;
}
