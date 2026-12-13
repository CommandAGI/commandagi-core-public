/**
 * A person's news library (docs/news-app.md § a person's library): what they follow, saved, read and hid, and how
 * they want to be kept up to date. One plain file of their own Drive (`News/library.json`); a guest's is
 * the same shape in the browser's storage, and signing in sends its acts here once. Pure: no clock, no I/O.
 */
import { SECTIONS, storyTrace } from './news-stories.js';

export const LIBRARY_PATH = 'News/library.json';
export const FOLLOW_KINDS = Object.freeze(['topic', 'place', 'source', 'person', 'organization', 'section', 'story']);
export const HIDE_KINDS = Object.freeze(['source', 'section', 'topic']);
export const DIGESTS = Object.freeze(['off', 'daily']);
export const FOLLOWS_MAX = 200;
export const SAVED_MAX = 500;
export const READS_MAX = 300;
export const HIDDEN_MAX = 200;
export const ACTS_MAX = 1200;

export const emptyLibrary = () => ({ follows: [], saved: [], reads: [], hidden: [], settings: { push: false, digest: 'off', digestHour: 12, country: null, history: true }, seenAt: null });

const text = (v, max) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);
const same = (a, b) => a.kind === b.kind && String(a.value).toLowerCase() === String(b.value).toLowerCase();
const isTime = s => typeof s === 'string' && Number.isFinite(Date.parse(s));

/** A library read from a file or a browser, held to its shape: anything else in it is dropped. */
export function cleanLibrary(raw) {
    const lib = emptyLibrary();
    const r = raw && typeof raw === 'object' ? raw : {};
    const pair = (x, kinds) => (x && kinds.includes(x.kind) && text(x.value, 200) ? { kind: x.kind, value: text(x.value, 200), ...(text(x.label, 200) ? { label: text(x.label, 200) } : {}), ...(isTime(x.at) ? { at: x.at } : {}) } : null);
    const trace = x => (x && /^story:\d{4}-\d{2}-\d{2}:[a-z0-9]+$/.test(String(x.key)) && isTime(x.at)
        ? { key: x.key, at: x.at, section: SECTIONS.includes(x.section) ? x.section : null, ...(text(x.title, 200) ? { title: text(x.title, 200) } : {}),
            places: (Array.isArray(x.places) ? x.places : []).filter(p => text(p?.id, 40)).slice(0, 6).map(p => ({ id: p.id, label: text(p.label, 80) })),
            entities: (Array.isArray(x.entities) ? x.entities : []).filter(e => text(e?.name, 80)).slice(0, 8).map(e => ({ name: e.name, type: e.type === 'person' ? 'person' : 'organization' })),
            topics: (Array.isArray(x.topics) ? x.topics : []).filter(t => text(t, 60)).slice(0, 4) }
        : null);
    lib.follows = (Array.isArray(r.follows) ? r.follows : []).map(x => pair(x, FOLLOW_KINDS)).filter(Boolean).slice(0, FOLLOWS_MAX);
    lib.hidden = (Array.isArray(r.hidden) ? r.hidden : []).map(x => pair(x, HIDE_KINDS)).filter(Boolean).slice(0, HIDDEN_MAX);
    lib.saved = (Array.isArray(r.saved) ? r.saved : []).map(trace).filter(Boolean).slice(0, SAVED_MAX);
    lib.reads = (Array.isArray(r.reads) ? r.reads : []).map(trace).filter(Boolean).slice(0, READS_MAX);
    const s = r.settings ?? {};
    lib.settings = { push: s.push === true, digest: DIGESTS.includes(s.digest) ? s.digest : 'off', digestHour: Number.isInteger(s.digestHour) && s.digestHour >= 0 && s.digestHour <= 23 ? s.digestHour : 12, country: /^[A-Z]{3}$/.test(String(s.country ?? '')) ? s.country : null, history: s.history !== false };
    lib.seenAt = isTime(r.seenAt) ? r.seenAt : null;
    return lib;
}

/**
 * Acts applied in order. An act is one of:
 *   { type: 'follow' | 'unfollow', kind, value, label? }      { type: 'hide' | 'unhide', kind, value }
 *   { type: 'save' | 'unsave' | 'read', key }                 { type: 'settings', push?, digest?, digestHour?, country?, history? }
 *   { type: 'seen' }                                           { type: 'forget-reads' }
 * `storyOf(key)` gives the story a save or a read names (its trace is kept, never its words); `at` is the time of the
 * acts (an act may carry its own, a guest's from before sign-in). An act that names nothing valid is passed.
 * → { library, applied }
 */
export function applyActs(library, acts, { at, storyOf }) {
    const lib = cleanLibrary(library);
    let applied = 0;
    for (const a of (Array.isArray(acts) ? acts : []).slice(0, ACTS_MAX)) {
        const when = isTime(a?.at) && a.at <= at ? a.at : at;
        if (a?.type === 'follow' || a?.type === 'unfollow') {
            const value = text(a.value, 200);
            if (!FOLLOW_KINDS.includes(a.kind) || !value) continue;
            const f = { kind: a.kind, value, ...(text(a.label, 200) ? { label: text(a.label, 200) } : {}), at: when };
            lib.follows = lib.follows.filter(x => !same(x, f));
            if (a.type === 'follow') lib.follows = [f, ...lib.follows].slice(0, FOLLOWS_MAX);
        } else if (a?.type === 'hide' || a?.type === 'unhide') {
            const value = text(a.value, 200);
            if (!HIDE_KINDS.includes(a.kind) || !value) continue;
            const h = { kind: a.kind, value, at: when };
            lib.hidden = lib.hidden.filter(x => !same(x, h));
            if (a.type === 'hide') lib.hidden = [h, ...lib.hidden].slice(0, HIDDEN_MAX);
        } else if (a?.type === 'save' || a?.type === 'unsave' || a?.type === 'read') {
            const list = a.type === 'read' ? 'reads' : 'saved';
            const key = String(a.key ?? '');
            if (a.type === 'unsave') { lib.saved = lib.saved.filter(x => x.key !== key); applied++; continue; }
            // A person who paused their reading history keeps no trace of what they read.
            if (a.type === 'read' && !lib.settings.history) continue;
            const story = storyOf(key);
            if (!story) continue;
            const t = { ...storyTrace(story, when), title: story.title ?? story.data.articles[0]?.headline ?? null };
            lib[list] = [t, ...lib[list].filter(x => x.key !== key)].slice(0, list === 'reads' ? READS_MAX : SAVED_MAX);
        } else if (a?.type === 'settings') {
            const s = { ...lib.settings };
            if (typeof a.push === 'boolean') s.push = a.push;
            if (typeof a.history === 'boolean') s.history = a.history;
            if (DIGESTS.includes(a.digest)) s.digest = a.digest;
            if (Number.isInteger(a.digestHour) && a.digestHour >= 0 && a.digestHour <= 23) s.digestHour = a.digestHour;
            if (a.country === null || /^[A-Z]{3}$/.test(String(a.country ?? ''))) s.country = a.country ?? null;
            lib.settings = s;
        } else if (a?.type === 'seen') lib.seenAt = when;
        else if (a?.type === 'forget-reads') lib.reads = [];
        else continue;
        applied++;
    }
    return { library: lib, applied };
}

/** The story keys a set of acts names (the stories to load before `applyActs`). */
export const keysOfActs = acts => [...new Set((Array.isArray(acts) ? acts : []).filter(a => a?.type === 'save' || a?.type === 'read').map(a => String(a.key ?? '')).filter(Boolean))];
