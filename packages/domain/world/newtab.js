/**
 * What a new tab suggests (pure; docs/suggestions.md § the new tab). The file viewer's no-file state shows it unless the
 * setting `workbench.newTab` names another app (settings.js).
 *
 * A suggestion is a verb and a ref, and its picture is that file (previews.js draws it):
 *
 *   { id, verb, ref?, values?, prompt?, name, hint?, shows?, aware? }
 *     open    ref: a file (a world, a dashboard template with `values`)
 *     new     ref: `editor:<id>`, a new document in that editor (there is no file yet)
 *     app     ref: `app:<id>`, a view of the folder (devices, simulator)
 *     ask     prompt: what to ask an agent; ref: the file it is about, when it has one
 *     review  ref: a proposal's `.task.tsx` (a task with status `proposed`)
 *     start   ref: `start:<app>:<action>`, an app's recommended action (apps.json `actions`): a new file in the
 *             pane's folder and the agent's composer holding `prompt`, unsent
 *
 * `shows` is the address of a file that pictures an action with no file of its own (kind-samples.js): a new document, an
 * app's action, an ask for something new. `aware`: the user agent's awareness of the folder put it here (awareness.js).
 *
 * `name` and `hint` are data (a world's name, a file's title, a template's filled `suggest` phrase, words the shell
 * gave in the shown locale). This module writes no words for the shell to translate: the shell puts only the verb
 * through the resolver. Nothing here reads a file or a network; the shell passes what it has and draws what comes back.
 */
import { streamFiles } from './dashboards.js';
import { isShipped } from './addresses.js';
import { showsOf } from './kind-samples.js';
const MAX_TILES = 12, MAX_ASK = 4, MAX_SUGGEST = 8, MAX_REVIEW = 6;
const words = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
/** A suggestion's id: what the shell keys a tile by (`data-start`). A new document or an app is its ref. */
const idOf = (verb, ref, prompt) => verb === 'ask' ? `ask:${String(prompt).toLowerCase().trim()}` : verb === 'new' || verb === 'app' || verb === 'start' ? ref : `${verb}:${ref}`;
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,47}$/, ACTION_EXT = /^(\.[a-z0-9_+-]{1,24}){1,3}$/;

/**
 * Throws when an apps.json `actions` is not one (the bundler and the shell's index reader both ask). An app declares
 * its recommended actions as data: [{ id, name, ext, prompt, source?, hint?, picture? }]. `ext` is one of the app's `untitled`
 * endings (`untitled`, when the caller has it); `source` is the new file's text (empty when absent); `prompt` is what
 * the agent's composer holds, unsent; `picture` is the address of a shipped file (under `cloud://home/user-commandagi/global`) that shows
 * what the action makes: the tile draws it (without one, the tile draws the sample of `ext`, kind-samples.js).
 */
export function validActions(actions, where = 'actions', untitled = null) {
    if (actions === undefined)
        return actions;
    if (!Array.isArray(actions) || actions.length > 6)
        throw Error(`${where}: actions is a list of at most 6 { id, name, ext, prompt, source?, hint?, picture? }`);
    const seen = new Set();
    for (const a of actions) {
        if (!a || typeof a !== 'object' || Array.isArray(a) || !ACTION_ID.test(a.id ?? '') || seen.has(a.id))
            throw Error(`${where}: an action has a lower-case id of its own ("bracket")`);
        seen.add(a.id);
        if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 48)
            throw Error(`${where}: action ${a.id}: name is the words after "start" ("a bracket")`);
        if (typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > 800)
            throw Error(`${where}: action ${a.id}: prompt is the agent's first message`);
        if (typeof a.ext !== 'string' || !ACTION_EXT.test(a.ext) || (untitled && !untitled.includes(a.ext)))
            throw Error(`${where}: action ${a.id}: ext is one of the endings the app starts`);
        if (a.source !== undefined && (typeof a.source !== 'string' || a.source.length > 4000))
            throw Error(`${where}: action ${a.id}: source is the new file's text`);
        if (a.hint !== undefined && (typeof a.hint !== 'string' || a.hint.length > 120))
            throw Error(`${where}: action ${a.id}: hint is a short line`);
        if (a.picture !== undefined && !(typeof a.picture === 'string' && a.picture.length <= 400 && isShipped(a.picture)))
            throw Error(`${where}: action ${a.id}: picture is the address of a shipped file ("cloud://home/user-commandagi/examples/…")`);
    }
    return actions;
}
/** The recommended actions of the apps (registry entries with `name`/`id`, and `actions`), flat: the `starts` of `recommendedActions`. */
export const startsOf = (apps = []) => apps.flatMap(a => (a.actions ?? []).map(x => ({ app: a.id ?? a.name, id: x.id, name: x.name, prompt: x.prompt, ...(x.hint ? { hint: x.hint } : {}), ...(showsOf({ shows: x.picture, ext: x.ext }) ? { shows: showsOf({ shows: x.picture, ext: x.ext }) } : {}) })));
/** The action `id` of app `app`, or null. */
export const findAction = (apps, app, id) => (apps.find(a => (a.id ?? a.name) === app)?.actions ?? []).find(x => x.id === id) ?? null;
const suggestion = (verb, { ref, values, prompt, name, hint, shows, aware } = {}) => ({ id: idOf(verb, ref, prompt), verb, ...(ref ? { ref } : {}), ...(values ? { values } : {}), ...(prompt ? { prompt } : {}), name: String(name ?? ''), ...(hint ? { hint } : {}), ...(shows ? { shows } : {}), ...(aware ? { aware: true } : {}) });
/** The name a file gives when it says none: its file name without its endings. */
const fileName = ref => String(ref).split('/').pop().replace(/(\.[^.]+)+$/, '');

/**
 * The proposals to review: each `.task.tsx` of a `proposals/` folder along the pane's search path whose status is
 * `proposed` and whose `expires` (ms) has not passed, newest first (`createdAt`, then the address). A proposal past its
 * `expires` is not offered; its file stays. `tasks`: [{ ref (its address), doc (the task it declares), hint? }].
 */
export function proposalActions(tasks = [], { now = Date.now(), max = MAX_REVIEW } = {}) {
    const open = tasks.filter(t => t?.ref && t.doc?.status === 'proposed' && !(Number.isFinite(t.doc.expires) && t.doc.expires <= now));
    open.sort((a, b) => (Number.isFinite(b.doc.createdAt) ? b.doc.createdAt : -Infinity) - (Number.isFinite(a.doc.createdAt) ? a.doc.createdAt : -Infinity) || String(a.ref).localeCompare(String(b.ref)));
    return open.slice(0, max).map(t => suggestion('review', { ref: t.ref, name: words(t.doc.title || fileName(t.ref), 110), hint: t.hint }));
}

/**
 * The suggestions in order (docs/suggestions.md § the new tab): what the user agent's awareness of the folder puts
 * first (awareness.js: they sharpen the line above the prompt bar), the proposals to review, the lead worlds and the
 * nearest one, the templates the person's own things fill, the openers an agent can be asked (signed in), a new document
 * per editor, the shell's views, the rest of the templates. Every editor's new document is offered; the row scrolls.
 *
 * `proposals`: `proposalActions`; `lead`: [{ address, name, hint? }] the worlds the `suggestions.lead` setting names, in
 * its order; `worlds`: [{ address, name, hint? }] along the search path, nearest first;
 * `templates`: `templateActions`; `asks`: [{ prompt, ref? }] grounded in a file here (a world's openers, suggestions.js);
 * `editors`: [{ id, name, untitled: '.ext', hint?, ref? }] — one entry per new
 * document a person can start, so an editor that starts several kinds (the 3D app's `.cam.tsx`, `.slice.tsx` …) gives
 * one per kind, each with the route that opens that kind (`ref`; the plain `editor:<id>` is its own kind); `apps`:
 * [{ id, name, hint? }]; `starts`: `startsOf`; `aware`: the awareness's suggestions as the shell holds them, [{ ref }
 * (one of `starts` by `start:<app>:<id>`, or an editor's route) | { prompt, ref? (the file it is about), shows? (a
 * sample of the kind it makes) }], empty until the agent has answered; `signedIn`: whether an agent can be asked at all.
 */
export function recommendedActions({ proposals = [], lead = [], worlds = [], templates = [], asks = [], editors = [], apps = [], starts = [], aware = [], signedIn = false } = {}) {
    const tiles = [];
    // A blank file's `untitled` is "": it starts a document too.
    const starters = editors.filter(e => typeof e.untitled === 'string');
    const startTile = (s, more = {}) => suggestion('start', { ref: `start:${s.app}:${s.id}`, prompt: s.prompt, name: s.name, hint: s.hint, shows: s.shows, ...more });
    const newTile = (e, more = {}) => suggestion('new', { ref: e.ref ?? `editor:${e.id}`, name: e.name, hint: e.hint, shows: showsOf({ ext: e.untitled }), ...more });
    // The awareness leads, most likely first: each is an action this place has (an action it lacks is dropped here
    // too) or a prompt. Until the agent answers, the fixed ones below show. A tile it names is not repeated below.
    const seen = new Set(), named = new Set();
    if (signedIn)
        for (const s of aware) {
            // A prompt may carry a ref too (the file it is about): the prompt makes it an ask.
            if (typeof s?.prompt === 'string' && s.prompt.trim()) {
                if (seen.has(s.prompt.toLowerCase().trim()))
                    continue;
                seen.add(s.prompt.toLowerCase().trim());
                tiles.push(suggestion('ask', { prompt: s.prompt.trim(), ref: s.ref, shows: s.ref ? undefined : s.shows, name: words(s.prompt, 90), aware: true }));
            }
            else if (typeof s?.ref === 'string') {
                const st = starts.find(x => `start:${x.app}:${x.id}` === s.ref), e = st ? null : starters.find(x => (x.ref ?? `editor:${x.id}`) === s.ref);
                if ((st || e) && !named.has(s.ref)) {
                    named.add(s.ref);
                    tiles.push(st ? startTile(st, { aware: true }) : newTile(e, { aware: true }));
                }
            }
        }
    tiles.push(...proposals);
    // The worlds the settings lead with (`suggestions.lead`: what the account or folder is about), then the nearest world.
    for (const world of [...new Map([...lead, ...worlds.slice(0, 1)].map(w => [w.address, w])).values()])
        tiles.push(suggestion('open', { ref: world.address, name: world.name ?? fileName(world.address), hint: world.hint }));
    const strip = ({ fromContext, ...t }) => t;
    tiles.push(...templates.filter(t => t.fromContext).map(strip));
    if (signedIn) {
        for (const { prompt, ref } of asks) {
            const key = String(prompt ?? '').toLowerCase().trim();
            if (!key || seen.has(key) || seen.size >= MAX_ASK)
                continue;
            seen.add(key);
            tiles.push(suggestion('ask', { prompt: String(prompt).trim(), ref, name: words(prompt, 90) }));
        }
        // An app's recommended actions (a start plus a prompt) need an agent to ask, so they come with the openers.
        for (const s of starts.filter(s => !named.has(`start:${s.app}:${s.id}`)))
            tiles.push(startTile(s));
    }
    // Every editor that can start a document is offered, so an editor late in the registry (the phone, the flow editor,
    // web search) stays reachable from a new tab. Each entry is one kind an editor starts (`ref`, the palette's
    // route), so an app with several kinds gives one tile per kind.
    for (const e of starters.filter(e => !named.has(e.ref ?? `editor:${e.id}`)))
        tiles.push(newTile(e));
    for (const a of apps)
        tiles.push(suggestion('app', { ref: `app:${a.id}`, name: a.name, hint: a.hint, shows: showsOf({ ref: `app:${a.id}` }) }));
    tiles.push(...templates.filter(t => !t.fromContext).map(strip));
    return tiles.slice(0, MAX_REVIEW + MAX_TILES + MAX_ASK + MAX_SUGGEST + starters.length + starts.length + aware.length);
}

// Runs anywhere in the folder: beside their world by default (docs/addresses.md § worlds and runs).
const RUN = /^((?:.*\/)?runs\/[^/]+)\/run\.json$/;
/** The value a world gives a parameter: its ref from the folder the dashboard opens in, else its address. */
const refOf = w => w.ref ?? w.id;
/**
 * How a filled value reads in a sentence: a file by its name without its endings (a stream's `stream.json` or
 * `records.jsonl` by its stream (the folder `<stream>@<replica>` without its replica), a world or unit by its name, a run by its folder's name, anything else as
 * it is.
 */
export function valueWords(param, value, { worlds = [] } = {}) {
    if (param.type === 'file' || param.type === 'stream') {
        const parts = String(value).split('/'), base = parts.at(-1);
        const name = /^(stream\.json|records\.jsonl)$/.test(base) && parts.length > 1 ? parts.at(-2).replace(/@[^@]*$/, '') : base.replace(/\..*$/, '');
        return name.replace(/[-_]+/g, ' ').trim() || base;
    }
    if (param.type === 'world')
        return worlds.find(w => refOf(w) === value || w.id === value)?.name ?? value;
    if (param.type === 'run')
        return String(value).split('/').filter(Boolean).pop() ?? String(value);
    if (param.type === 'unit') {
        const v = String(value), i = v.lastIndexOf('#'), world = v.slice(0, i), uid = v.slice(i + 1);
        return worlds.find(w => refOf(w) === world || w.id === world)?.units?.find(x => x.uid === uid)?.name ?? uid;
    }
    return String(value);
}
/**
 * The templates as suggestions (docs/wave-i.md §3): every template with a `suggest` phrase whose required parameters
 * the person's own things can fill, the phrase filled in; chosen → the template opens with those values.
 *
 * `templates`: [{ id, address, name, dashboard, own? }] in the picker's order (`own`: the person's, not one that
 * ships; it leads the shipped ones its folder fills as well); `files`: the paths of the pane's folder
 * (relative to it); `recent`: paths opened recently, newest first (a template that uses one leads); `worlds`: [{ id (its
 * address), ref (its ref from the pane's folder), name, shipped?, units: [{ uid, name }] }] along the search path (a
 * `shipped` world, one of `cloud://home/user-commandagi/global`, fills no parameter: it is nobody's work, and its words still read); `devices`:
 * refs of device definitions; `defaults(id)`: the level defaults (`dashboards.parameters`) of a template.
 * A parameter is filled from, in order: its level default, the person's things of its type (a file of its endings,
 * recent first, never the same file twice in one template, and a file of a compound kind the library names only for
 * that kind; a world; a unit; a run; a stream; a device) when it is required or the phrase names it, its own default.
 * A file parameter with no endings is not filled from the folder (any file would do; which is a guess). A template
 * whose required parameter nothing fills is not offered. → `open` suggestions of the template's file with `values`
 * (`name`: the filled phrase, `hint`: the template's name) and `fromContext`; those filled from the person's things
 * first (recent ones first), at most `max`.
 *
 * A file of an ordinary ending (`.csv`, `.md`) is a guess: it weighs less than a file of a kind the library names
 * (`.pcb.tsx`, `.market.tsx`), and it fills the first template that takes it and no other. Without both, any table in
 * a folder is offered to every dashboard that reads some table, and those guesses crowd the named things out.
 */
export function templateActions({ templates = [], files = [], recent = [], worlds = [], devices = [], defaults = () => ({}), max = MAX_SUGGEST } = {}) {
    const order = new Map(recent.map((p, i) => [p, i]));
    const byRecent = paths => [...paths].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
    const runs = byRecent(files.filter(p => RUN.test(p))).map(p => RUN.exec(p)[1]);
    const streams = byRecent(streamFiles(files));
    const mine = worlds.filter(w => !w.shipped);
    const units = mine.flatMap(w => (w.units ?? []).map(u => `${refOf(w)}#${u.uid}`));
    // A file of a compound kind the library names (`.market.tsx`, `.trials.json`, `stream.json` …) is that kind only: a
    // market tape is not "a .tsx" for a template that wants code.
    const compounds = [...new Set(templates.flatMap(t => (t.dashboard?.params ?? []).flatMap(p => p.accept ?? [])).filter(a => !a.startsWith('.') || a.split('.').length > 2))].sort((a, b) => b.length - a.length);
    const kindOf = f => compounds.find(c => f.endsWith(c.startsWith('.') ? c : `/${c}`) || f === c) ?? null;
    const accepts = (f, list) => list.some(a => f.endsWith(a) && (!kindOf(f) || a.endsWith(kindOf(f))));
    const out = [];
    templates.forEach((t, rank) => {
        // The files of ordinary endings this template would fill: one of them is a guess, and it is resolved after the
        // sort (one ordinary file fills one template).
        const guessed = [];
        const d = t.dashboard ?? {}, suggest = typeof d.suggest === 'string' ? d.suggest.trim() : '';
        if (!suggest || !t.address)
            return;
        const values = {}, used = new Set(), level = defaults(t.id) ?? {};
        let score = 0, fromContext = false, ok = true;
        const pick = list => list.find(v => !used.has(v)), named = new Set([...suggest.matchAll(/\$\{([a-zA-Z][a-zA-Z0-9_]*)/g)].map(m => m[1]));
        for (const p of d.params ?? []) {
            const required = p.required !== false && p.default === undefined;
            let v = level[p.id];
            // An optional parameter the phrase does not name keeps its own default: nothing of the person's is guessed into it.
            if (v === undefined && (required || named.has(p.id))) {
                if (p.type === 'file')
                    // Without endings any file would do, and which one is the person's is a guess: not filled.
                    v = p.accept?.length ? pick(byRecent(files.filter(f => accepts(f, p.accept)))) : undefined;
                else if (p.type === 'stream')
                    v = pick(streams);
                else if (p.type === 'run')
                    v = pick(runs);
                else if (p.type === 'world')
                    v = pick(mine.map(refOf));
                else if (p.type === 'unit')
                    v = pick(units);
                else if (p.type === 'device')
                    v = pick(devices);
                if (v !== undefined) {
                    fromContext = true;
                    // A file of a kind the library names (`.pcb.tsx`, `.market.tsx`) is evidence of that work, and
                    // weighs more than a world, a unit or a device of the search path (those may be the shipped ones);
                    // a file of an ordinary ending (`.csv`, `.md`) is any data at all, and weighs as much as they do.
                    if (p.type === 'file' && !kindOf(v))
                        guessed.push(v);
                    score += (p.type === 'file' ? (kindOf(v) ? 2 : 1) : p.type === 'stream' || p.type === 'run' ? 2 : 1) + (order.has(v) ? 4 * (1 - order.get(v) / Math.max(1, recent.length)) : 0);
                }
            }
            v ??= p.default ?? (p.type === 'choice' && required ? p.choices?.[0] : undefined);
            if (v === undefined) {
                if (required)
                    ok = false;
                continue;
            }
            values[p.id] = v;
            used.add(v);
        }
        if (!ok)
            return;
        const params = Object.fromEntries((d.params ?? []).map(p => [p.id, p]));
        let missing = false;
        const phrase = suggest.replace(/\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\.[a-z]+)?\}/g, (all, id) => {
            if (values[id] === undefined || !params[id]) {
                missing = true;
                return '';
            }
            return valueWords(params[id], values[id], { worlds });
        });
        if (missing)
            return;
        out.push({ ...suggestion('open', { ref: t.address, values, name: words(phrase, 110), hint: t.name ?? d.name ?? t.id }), fromContext, own: !!t.own, score, rank, guessed });
    });
    out.sort((a, b) => Number(b.fromContext) - Number(a.fromContext) || Number(b.own) - Number(a.own) || b.score - a.score || a.rank - b.rank);
    // An ordinary file fills the first template that takes it and no other: a readings.jsonl is not evidence for every
    // dashboard that reads some table.
    const claimed = new Set(), kept = [];
    for (const t of out) {
        if (t.guessed.some(v => claimed.has(v)))
            continue;
        for (const v of t.guessed)
            claimed.add(v);
        kept.push(t);
    }
    return kept.slice(0, max).map(({ score, rank, own, guessed, ...tile }) => tile);
}
