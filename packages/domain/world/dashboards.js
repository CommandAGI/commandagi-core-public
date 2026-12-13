/**
 * Dashboards (docs/formats.md "dashboards"): a multi-pane tab — its split layout and what each pane shows — together
 * with the left and right region tabs it brings (docs/regions.md), as one `<name>.dashboard.tsx` file (code: docs/formats.md § the ontology's files). Opening
 * the file restores the tab; saving a tab writes one. A dashboard TEMPLATE is the same file with declared, typed
 * `params`; opening it substitutes their `${name}` placeholders. Pure: no DOM, no storage. The shell
 * (appkit/workbench/dashboards.js) asks for the parameters, opens the tab and applies the regions.
 *
 *   { format: 'commandagi-dashboard', name, description?,
 *     params?:  [{ id, type, label?, default?, required?, choices?, accept? }],
 *     layout:   the pane tree (panes.js) — leaves name a pane, splits carry axis + ratio (no ids: they are made fresh),
 *     panes:    { <pane name>: { kind, path?, selected?, editor?, world?, camera?, … } },   // what each pane shows
 *     focus?:   <pane name>,
 *     regions?: { left?: { tab, width?, collapsed? }, right?: { tab, width?, collapsed? } } }
 *
 * A pane is the shell's own pane state: `{ kind: 'files', path: <folder>, selected: <file> }` shows a file (a stream's
 * `records.jsonl`, a run's `run.json`, a `.3d.tsx` …), `{ kind: 'world', world, selected: <unit> }` a world's scene,
 * any other `kind` is an app id, `{ kind: 'empty' }` a blank pane. `editor` (an editor id) opens the file in that editor
 * instead of its default, and `view` is the editor's own starting state (a chart's mode and columns, a market's symbol,
 * the part of a company a pane shows). `title` names a pane in its header instead of its file's name.
 * `group` and `rank` (optional) place a template in the picker: templates of a group sit together, lower ranks first.
 * `suggest` (optional) is the template as a suggested action — what the person wants, in their words, with `${name}`
 * placeholders for its parameters ("Set up a Bloomberg script on ${market}"). The new tab offers it and fills the
 * parameters from the person's own files, worlds and devices (newtab.js `templateActions`).
 */
import { leaf, split, paneIds } from './panes.js';
import { validRef, UNIT_ID } from './refs.js';
import { catalogFile, codeFile, DESIGN_FILE } from './catalogs.js';
import { strandOf } from './sync.js';

/** A dashboard is code (docs/formats.md § the ontology's files): its text is written back into, never replaced. */
export const DASHBOARD_EXT = '.dashboard.tsx';
export const DASHBOARD_FORMAT = 'commandagi-dashboard';
const DASHBOARD_FILE = codeFile('(?:^|/)([^/]+)\\.dashboard');
export const isDashboardPath = path => typeof path === 'string' && DASHBOARD_FILE.test(path);
/** Where dashboards (and templates) live in every realization: `dashboards/<id>.dashboard.tsx`. */
export const dashboardsDir = 'dashboards';
export const dashboardPath = (id, ext = DASHBOARD_EXT) => `${dashboardsDir}/${id}${ext}`;
export const dashboardId = path => DASHBOARD_FILE.exec(String(path))?.[1] ?? null;

/**
 * What a parameter is: the shell offers a picker per type (docs/addresses.md § the lists). Every value that names a file
 * is a ref, relative to the folder the dashboard opens in, or an address: `file` and `stream` a file, `world` a world's
 * `world.tsx`, `device` a definition's `definition.tsx`, `run` a run's folder. `unit` is `<world ref>#<uid>` (also
 * `${p.world}`, `${p.uid}`); `channel` is `<world ref>#<uid>/<channel id>` (also `${p.world}`, `${p.unit}`,
 * `${p.channel}`).
 */
export const PARAM_TYPES = Object.freeze(['file', 'device', 'world', 'unit', 'channel', 'run', 'stream', 'number', 'string', 'choice']);
/**
 * What a repeating pane grows from (docs/formats.md § dashboards): `live-stream` is one pane per stream being recorded
 * now (the shell's `liveStreams`), so a dashboard says what it watches without knowing how many there are.
 */
export const REPEATS = Object.freeze(['live-stream']);
const PARAM_ID = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/, KIND = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_PANES = 32, MAX_DEPTH = 8;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const bad = message => { throw Error(`dashboard: ${message}`); };

/** Check a dashboard (what its file declares) → the dashboard as written (nothing is added). Throws one sentence. */
export function validateDashboard(x) {
    if (!plain(x))
        bad('must be an object');
    if (x.format !== DASHBOARD_FORMAT)
        bad(`format must be "${DASHBOARD_FORMAT}"`);
    if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 120)
        bad('name must be text of at most 120 characters');
    if (x.description !== undefined && (typeof x.description !== 'string' || x.description.length > 1000))
        bad('description must be text of at most 1000 characters');
    if (x.group !== undefined && (typeof x.group !== 'string' || !x.group.trim() || x.group.length > 60))
        bad('group must be text of at most 60 characters');
    if (x.rank !== undefined && !(Number.isInteger(x.rank) && x.rank >= 0 && x.rank <= 9999))
        bad('rank must be a whole number from 0 to 9999');
    if (x.suggest !== undefined && (typeof x.suggest !== 'string' || !x.suggest.trim() || x.suggest.length > 160))
        bad('suggest must be text of at most 160 characters');
    const params = x.params ?? [], seen = new Set();
    if (!Array.isArray(params) || params.length > 24)
        bad('params must be a list of at most 24');
    for (const p of params) {
        if (!plain(p) || !PARAM_ID.test(p.id ?? ''))
            bad(`a parameter needs an id of letters, digits and _ (${p?.id})`);
        if (seen.has(p.id))
            bad(`parameter ${p.id} is declared twice`);
        seen.add(p.id);
        if (!PARAM_TYPES.includes(p.type))
            bad(`parameter ${p.id}: type must be one of ${PARAM_TYPES.join(', ')}`);
        if (p.type === 'choice' && (!Array.isArray(p.choices) || !p.choices.length || p.choices.some(c => typeof c !== 'string')))
            bad(`parameter ${p.id}: a choice needs a list of texts in choices`);
        if (p.accept !== undefined && (!Array.isArray(p.accept) || p.accept.some(a => typeof a !== 'string')))
            bad(`parameter ${p.id}: accept must be a list of file endings such as ".3d.tsx"`);
        if (p.default !== undefined && paramProblem(p, p.default))
            bad(`parameter ${p.id}: its default ${paramProblem(p, p.default)}`);
    }
    const panes = x.panes;
    if (!plain(panes) || !Object.keys(panes).length || Object.keys(panes).length > MAX_PANES)
        bad(`panes must be an object of 1 to ${MAX_PANES} panes`);
    for (const [name, p] of Object.entries(panes))
        if (!plain(p) || !KIND.test(p.kind ?? ''))
            bad(`pane ${name} needs a kind (an app id, files, world, empty …)`);
        else if (p.title !== undefined && (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 60))
            bad(`pane ${name}: title is a short name (1 to 60 characters)`);
        else if (p.repeat !== undefined) {
            // A repeating pane is what it grows from, never a file of its own: the shell fills each copy.
            if (!REPEATS.includes(p.repeat))
                bad(`pane ${name}: repeat is ${REPEATS.join(' or ')}`);
            if (p.kind !== 'files' || [p.selected, p.path].some(v => v !== undefined))
                bad(`pane ${name}: a repeating pane shows files and names none (it is filled from what is live)`);
        }
    const used = [];
    const walk = (n, depth) => {
        if (!plain(n) || depth > MAX_DEPTH)
            bad('layout is not a tree of splits and leaves (or is nested too deep)');
        if (n.kind === 'leaf') {
            if (!panes[n.paneId])
                bad(`layout names pane ${n.paneId}, which panes does not define`);
            if (used.includes(n.paneId))
                bad(`pane ${n.paneId} is in the layout twice`);
            return void used.push(n.paneId);
        }
        if (n.kind !== 'split' || !['x', 'y'].includes(n.axis) || !(n.ratio > 0 && n.ratio < 1) || !Array.isArray(n.children) || n.children.length !== 2)
            bad('a split needs axis x|y, a ratio between 0 and 1, and two children');
        n.children.forEach(c => walk(c, depth + 1));
    };
    walk(x.layout, 0);
    if (used.length !== Object.keys(panes).length)
        bad(`panes not in the layout: ${Object.keys(panes).filter(k => !used.includes(k)).join(', ')}`);
    if (x.focus !== undefined && !panes[x.focus])
        bad(`focus names pane ${x.focus}, which panes does not define`);
    for (const [side, r] of Object.entries(x.regions ?? {})) {
        if (!['left', 'right'].includes(side))
            bad(`regions: unknown region ${side} (a dashboard's regions are left and right)`);
        if (!plain(r) || (r.tab !== undefined && typeof r.tab !== 'string') || [r.width].some(v => v !== undefined && !Number.isFinite(v)) || [r.collapsed].some(v => v !== undefined && typeof v !== 'boolean'))
            bad(`regions.${side}: tab is text, width a number, collapsed a boolean`);
    }
    // Every placeholder names a declared parameter (so loading the template finds a typo, not using it).
    for (const name of placeholdersIn(panes))
        if (!seen.has(name))
            bad(`a pane uses \${${name}}, which is not a declared parameter`);
    for (const name of placeholdersIn(x.suggest))
        if (!seen.has(name))
            bad(`suggest uses \${${name}}, which is not a declared parameter`);
    return x;
}

/** `${name}` and `${name.part}` in a text → the parameter names it uses. */
const PLACEHOLDER = /\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\.([a-z]+))?\}/g;
function placeholdersIn(value, out = new Set()) {
    if (typeof value === 'string')
        for (const m of value.matchAll(PLACEHOLDER))
            out.add(m[1]);
    else if (Array.isArray(value))
        value.forEach(v => placeholdersIn(v, out));
    else if (plain(value))
        Object.entries(value).forEach(([k, v]) => { placeholdersIn(k, out); placeholdersIn(v, out); });
    return out;
}
export const paramsUsed = dashboard => [...placeholdersIn(dashboard.panes)];

/** Why `value` is not a good value for `param` (a short clause), or null. That the file exists is the picker's job. */
export function paramProblem(param, value) {
    if (param.type === 'number')
        return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    if (typeof value !== 'string' || !value)
        return 'must be text';
    if (param.type === 'choice')
        return param.choices.includes(value) ? null : `must be one of ${param.choices.join(', ')}`;
    if (param.type === 'unit') {
        const i = value.lastIndexOf('#');
        return i > 0 && worldRef(value.slice(0, i)) && UNIT_ID.test(value.slice(i + 1)) ? null : 'must be <world ref>#<unit>';
    }
    if (param.type === 'channel') {
        // The last / names the channel: a world ref is a path of its own, with / in it.
        const slash = value.lastIndexOf('/'), unit = slash > 0 ? value.slice(0, slash) : '', channel = value.slice(slash + 1), hash = unit.lastIndexOf('#');
        return hash > 0 && worldRef(unit.slice(0, hash)) && UNIT_ID.test(unit.slice(hash + 1)) && /^[a-z0-9][a-z0-9-]*$/.test(channel)
            ? null : 'must be <world ref>#<unit>/<channel>';
    }
    if (!validRef(value))
        return 'must be a path or an address';
    if (param.type === 'file' || param.type === 'stream')
        return param.accept?.length && !param.accept.some(a => value.endsWith(a)) ? `must end with ${param.accept.join(' or ')}` : null;
    if (param.type === 'world')
        return worldRef(value) ? null : 'must name a world.tsx or a design (<name>.3d.tsx)';
    if (param.type === 'device')
        return catalogFile('devices', value.split('/').pop()) ? null : 'must name a definition.tsx';
    if (param.type === 'run')
        return /(^|\/)run\.json$/.test(value) ? 'must name the run folder, not its run.json' : null;
    return null;
}
/**
 * A template's parameters as the params of an operation (docs/operations-and-tools.md § the shell): the object schema
 * its op panel is made from, and each field's label (the template's own words). A file, device, world, unit, run or
 * stream is picked (`x-pick: "param:<id>"`: the caller offers the folder's own candidates); a choice is an enum; a
 * number and a text are typed. A parameter is required as `resolveParams` requires it.
 */
export function paramsSchema(dashboard) {
    const properties = {}, required = [], labels = {};
    for (const p of dashboard.params ?? []) {
        labels[p.id] = p.label ?? p.id;
        properties[p.id] = {
            ...(p.type === 'number' ? { type: 'number' } : p.type === 'choice' ? { type: 'string', enum: [...p.choices] } : p.type === 'string' ? { type: 'string' } : { type: 'string', 'x-pick': `param:${p.id}` }),
            ...(p.default !== undefined ? { default: p.default } : {}),
            description: `${p.label ?? p.id} (${p.type}${p.accept?.length ? `: ${p.accept.join(', ')}` : ''})`,
        };
        if (p.required !== false && p.default === undefined)
            required.push(p.id);
    }
    return { schema: { type: 'object', properties, required, additionalProperties: false }, labels };
}
/**
 * The values to instantiate with: each declared parameter's `given` value, else the level defaults (the setting
 * `dashboards.parameters`), else its own default. → { values } or { missing: [param] } when a required one has none.
 */
export function resolveParams(dashboard, given = {}, levelDefaults = {}) {
    const values = {}, missing = [];
    for (const p of dashboard.params ?? []) {
        const v = given[p.id] ?? levelDefaults[p.id] ?? p.default;
        if (v === undefined || v === null || v === '') {
            if (p.required !== false && p.default === undefined)
                missing.push(p);
            continue;
        }
        const problem = paramProblem(p, v);
        if (problem)
            throw Error(`${dashboard.name}: ${p.label ?? p.id} ${problem}`);
        values[p.id] = v;
    }
    return missing.length ? { values, missing } : { values, missing: [] };
}

// A file that places units: a world in code (world.tsx), or a design (<name>.3d.tsx; catalogs.js).
const worldRef = r => validRef(r) && (catalogFile('worlds', r.split('/').pop()) || DESIGN_FILE.test(r));
const derived = (param, value, part) => {
    if (!part)
        return value;
    if (param?.type === 'unit') {
        const v = String(value), i = v.lastIndexOf('#');
        return part === 'world' ? v.slice(0, i) : part === 'uid' ? v.slice(i + 1) : undefined;
    }
    if (param?.type === 'channel') {
        const v = String(value), slash = v.lastIndexOf('/'), unit = v.slice(0, slash), i = unit.lastIndexOf('#');
        return part === 'channel' ? v.slice(slash + 1) : part === 'unit' ? unit : part === 'world' ? unit.slice(0, i) : part === 'uid' ? unit.slice(i + 1) : undefined;
    }
    return undefined;
};
/** Substitute into one value: a whole-string placeholder keeps its type (a number stays a number). Sets `unresolved` when a placeholder has no value. */
function substitute(value, params, values, state) {
    if (typeof value === 'string') {
        const whole = /^\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\.([a-z]+))?\}$/.exec(value);
        if (whole) {
            const v = derived(params[whole[1]], values[whole[1]], whole[2]);
            if (v === undefined)
                state.unresolved = true;
            return v;
        }
        return value.replace(PLACEHOLDER, (all, id, part) => {
            const v = derived(params[id], values[id], part);
            if (v === undefined)
                state.unresolved = true;
            return v === undefined ? '' : String(v);
        });
    }
    if (Array.isArray(value))
        return value.map(v => substitute(v, params, values, state));
    // A key may name a parameter too (`params: { "${knob}": 3 }`: which knob a trial turns is a parameter).
    if (plain(value))
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [substitute(k, params, values, state), substitute(v, params, values, state)]));
    return value;
}
/**
 * The dashboard with its parameters substituted (a dashboard without any comes back the same). A pane that uses a
 * parameter with no value (an optional one left out) becomes an empty pane, never a pane showing half a path.
 * → a dashboard with no `params`.
 */
export function instantiate(dashboard, values = {}) {
    const params = Object.fromEntries((dashboard.params ?? []).map(p => [p.id, p]));
    const panes = {};
    for (const [name, pane] of Object.entries(dashboard.panes)) {
        const state = { unresolved: false }, out = substitute(pane, params, values, state);
        // A files pane lists the folder of the file it shows: a template names the file (a parameter), and the folder follows from it.
        if (!state.unresolved && out.kind === 'files' && typeof out.selected === 'string' && out.selected)
            out.path = out.selected.split('/').slice(0, -1).join('/');
        panes[name] = state.unresolved ? { kind: 'empty' } : out;
    }
    const { params: _params, ...rest } = dashboard;
    return { ...rest, panes };
}
/**
 * A dashboard whose panes grow from what is live: each pane with `repeat: 'live-stream'` becomes one pane per live
 * stream (`items`: `[{ ref, title? }]`, in the order the shell lists them), stacked in the slot the pane had. With no
 * live stream it is one empty pane, so the slot is never missing. A split has two sides, so three or more panes are a
 * balanced nest of them, and at most MAX_PANES panes are made. → the dashboard, with no `repeat`.
 */
export function expandRepeats(dashboard, items = []) {
    const repeated = Object.entries(dashboard.panes ?? {}).filter(([, p]) => p.repeat);
    if (!repeated.length)
        return dashboard;
    const panes = { ...dashboard.panes }, grown = new Map();
    for (const [name, pane] of repeated) {
        const { repeat: _repeat, ...state } = pane;
        const room = Math.max(1, MAX_PANES - (Object.keys(panes).length - 1)), live = items.slice(0, room);
        const copies = live.length
            ? live.map((item, i) => [`${name}#${i + 1}`, { ...state, ...(item.title ? { title: item.title } : {}), selected: item.ref }])
            : [[`${name}#1`, { kind: 'empty' }]];
        for (const [copy, copyState] of copies)
            panes[copy] = copyState;
        grown.set(name, copies.map(([copy]) => copy));
        delete panes[name];
    }
    // Leaves in equal shares: a split's ratio is the first side's share of the whole stack.
    const stack = ids => {
        if (ids.length === 1)
            return leaf(ids[0]);
        const half = Math.floor(ids.length / 2);
        return split(null, 'y', half / ids.length, stack(ids.slice(0, half)), stack(ids.slice(half)));
    };
    const walk = n => n.kind === 'leaf' ? (grown.has(n.paneId) ? stack(grown.get(n.paneId)) : n) : { ...n, children: n.children.map(walk) };
    return { ...dashboard, panes, layout: walk(dashboard.layout), ...(grown.has(dashboard.focus) ? { focus: grown.get(dashboard.focus)[0] } : {}) };
}
const ANY_STRAND = /^((?:.*\/)?streams)\/([^/@]+)@\*(\/.*)?$/;
/**
 * A template names a run's stream, not the replica that recorded it: the folder `<run>/streams/chat@*` (then `records.jsonl` in it). A stream
 * folder is `<stream>@<replica>` (docs/sync.md § rule 2), and which replicas wrote a run is not known until the run is
 * read. This puts the strand found there in place of `@*`: the first by replica id (the stream viewer shows every
 * strand of the stream as one). `names(folder)` lists a folder's entries (async). A pane whose stream has no strand
 * there becomes an empty pane, never a pane on a path that is not there. → the dashboard, with whole paths.
 */
export async function resolveStrands(dashboard, names) {
    const panes = {};
    for (const [name, pane] of Object.entries(dashboard.panes)) {
        const m = pane.kind === 'files' && typeof pane.selected === 'string' ? ANY_STRAND.exec(pane.selected) : null;
        if (!m) {
            panes[name] = pane;
            continue;
        }
        const found = (await names(m[1]).catch(() => [])).filter(n => strandOf(n)?.stream === m[2]).sort()[0];
        const at = text => text.replace(`${m[1]}/${m[2]}@*`, `${m[1]}/${found}`);
        panes[name] = found ? { ...pane, selected: at(pane.selected), ...(typeof pane.path === 'string' ? { path: at(pane.path) } : {}) } : { kind: 'empty' };
    }
    return { ...dashboard, panes };
}
/**
 * Fresh ids for a tab: `nextPane()` → 'p<n>' per pane, `nextSplit()` → 's<n>' per split.
 * → { root, panes: { <id>: state }, focus, regions } — what the shell puts in a new tab.
 */
export function toTab(dashboard, nextPane, nextSplit) {
    const ids = {}, walk = n => n.kind === 'leaf' ? leaf(ids[n.paneId] ??= nextPane()) : split(nextSplit(), n.axis, n.ratio, walk(n.children[0]), walk(n.children[1]));
    const root = walk(dashboard.layout), panes = {};
    for (const [name, state] of Object.entries(dashboard.panes)) {
        const pane = panes[ids[name]] = structuredClone(state);
        // A pane names its editor by id; the shell records it against the file the pane shows.
        if (typeof pane.editor === 'string')
            pane.editor = { path: pane.selected, id: pane.editor };
        // A file pane lists the folder of the file it shows. Write the file's folder, so that a template names only the file.
        if (pane.kind === 'files' && typeof pane.selected === 'string' && !pane.path)
            pane.path = pane.selected.split('/').slice(0, -1).join('/');
    }
    return { root, panes, focus: ids[dashboard.focus] ?? paneIds(root)[0], regions: structuredClone(dashboard.regions ?? {}) };
}

/** The pane state that means something in another session; the rest (viewer state, drafts, selections) is this one's. */
const KEEP = ['kind', 'title', 'path', 'selected', 'editor', 'view', 'world', 'domain', 'camera', 'quality', 'walls', 'route', 'terminal', 'params', 'autorun'];
/**
 * Save a tab: `tab` = { root, panes, focus }, `regions` = { left, right } as the shell keeps them. Pane names
 * are a, b, c … in layout order. A pane that shows a file source other than `sourceId`, or an unsaved document, saves
 * as an empty pane (the file is not in the project). With `template`, what each pane shows becomes a question of its
 * own (templatize). → the dashboard, ready to be written into its code.
 */
export function capture(tab, regions, { name, description, sourceId = null, template = false } = {}) {
    const ids = paneIds(tab.root), names = Object.fromEntries(ids.map((id, i) => [id, String.fromCharCode(97 + i % 26) + (i >= 26 ? Math.floor(i / 26) : '')]));
    const strip = n => n.kind === 'leaf' ? leaf(names[n.paneId]) : { kind: 'split', axis: n.axis, ratio: Math.round(n.ratio * 1000) / 1000, children: n.children.map(strip) };
    const panes = {};
    for (const id of ids) {
        const p = tab.panes[id], foreign = p.kind === 'untitled' || (p.source && sourceId && p.source !== sourceId);
        panes[names[id]] = foreign ? { kind: 'empty' } : Object.fromEntries(KEEP.filter(k => p[k] !== undefined && p[k] !== null && p[k] !== '').map(k => [k, structuredClone(p[k])]));
        panes[names[id]].kind ??= 'empty';
        if (typeof panes[names[id]].editor === 'object' && panes[names[id]].editor.path === panes[names[id]].selected)
            panes[names[id]].editor = panes[names[id]].editor.id;
    }
    const region = (r, keys) => r ? Object.fromEntries(keys.filter(k => r[k] !== undefined && r[k] !== null).map(k => [k, r[k]])) : undefined;
    const out = { format: DASHBOARD_FORMAT, name, ...(description ? { description } : {}), layout: strip(tab.root), panes, focus: names[tab.focus] ?? names[ids[0]],
        regions: Object.fromEntries(Object.entries({ left: region(regions.left, ['tab', 'width', 'collapsed']), right: region(regions.right, ['tab', 'width', 'collapsed']) }).filter(([, v]) => v && Object.keys(v).length)) };
    return validateDashboard(template ? templatize(out) : out);
}
const STREAM_PATH = /^((?:.*\/)?runs\/[^/]+\/streams\/[^/@]+@[^/]+)\/(records\.jsonl|stream\.json)$/, RUN_PATH = /^((?:.*\/)?runs\/[^/]+)\/run\.json$/;
/**
 * A saved tab as a template: each file a pane shows (a stream, a run, any other file by its ending) and each world a
 * world pane shows becomes a required parameter named for its pane (`file_a`, `world_b` …), so the same layout opens
 * over other files, asked for when it opens (or filled from the folder by the new tab). The values it was saved with
 * are not kept: they name files of the folder it was saved in.
 */
export function templatize(dashboard) {
    const params = [], panes = {};
    const label = (p, what) => p.title ? `${p.title} (${what})` : what, slot = id => '${' + id + '}';
    for (const [id, pane] of Object.entries(dashboard.panes)) {
        const p = structuredClone(pane);
        if (p.kind === 'files' && typeof p.selected === 'string' && !p.selected.includes('${')) {
            const base = p.selected.split('/').pop(), stream = STREAM_PATH.exec(p.selected), run = RUN_PATH.exec(p.selected);
            if (stream) {
                params.push({ id: `stream_${id}`, type: 'stream', label: label(p, stream[1].split('/').pop().replace(/@[^@]*$/, '')) });
                p.selected = slot(`stream_${id}`);
            }
            else if (run) {
                params.push({ id: `run_${id}`, type: 'run', label: label(p, 'run') });
                p.selected = `${slot(`run_${id}`)}/run.json`;
            }
            else {
                const ending = base.indexOf('.') > 0 ? base.slice(base.indexOf('.')) : null;
                params.push({ id: `file_${id}`, type: 'file', label: label(p, ending ? `a ${ending} file` : 'a file'), ...(ending ? { accept: [ending] } : {}) });
                p.selected = slot(`file_${id}`);
            }
            delete p.path;
        }
        else if (p.kind === 'world' && typeof p.world === 'string' && !p.world.includes('${')) {
            params.push({ id: `world_${id}`, type: 'world', label: label(p, 'world') });
            p.world = slot(`world_${id}`);
            delete p.selected;
        }
        panes[id] = p;
    }
    return { ...dashboard, params: [...(dashboard.params ?? []), ...params], panes };
}
/**
 * Every stream of the folder's runs, once each, as the file a pane opens it by: its `records.jsonl`, or the
 * `stream.json` of a stream that records none (a camera's `video.mjpeg`, an audio clip). The stream viewer opens both.
 */
export function streamFiles(paths) {
    const by = new Map();
    for (const x of paths) {
        const m = /^((?:.*\/)?runs\/[^/]+\/streams\/[^/]+)\/(records\.jsonl|stream\.json)$/.exec(x);
        if (m && (m[2] === 'records.jsonl' || !by.has(m[1])))
            by.set(m[1], x);
    }
    return [...by.values()];
}
