/**
 * Commands: one registry behind the palette (Mod+Shift+P), the keymap hints and the MCP screen tools. Pure: no DOM.
 *
 * A command: { id, title, category?, keywords?, keys?: ['Mod+D', 'Mod+K Mod+S', { key, when }], editing?: false, when?(ctx) → bool, palette?: false, params?, defaults?() → args, run(args, ctx) }
 * - `id` is a dotted slug ('pane.split-right'); `title` is words in sentence case ('Split right'); `category` prefixes it in the palette, shown with a capital.
 * - `when` hides the command (and refuses to run it) when it does not apply to the current state `ctx`.
 * - `params`: what a command that takes arguments takes, an object schema (docs/operations-and-tools.md § the schema).
 *   The palette (and a key bound to it) opens it in an op panel made from that schema, starting from `defaults()`; `run` refuses arguments that do not fit, with every
 *   issue in English (an agent's screen tool, local-host mcp.mjs, takes the same schema). The registry checks them with
 *   the layer's `check(schema, args) → { params, issues, message }` it is made with (the SDK's validator; the shell
 *   passes the bundled layer). One command model: a command with arguments is not kept out of the palette.
 * - `palette: false` keeps a command out of the list (an internal step: listing the panes, a numbered tab's key).
 * - `keys` are the command's default bindings: a combination, a chord, or { key, when } scoped by a `when` clause
 *   over the shell's context keys (core/keybindings.js). The person remaps them with the
 *   `workbench.keybindings` setting, and the shell dispatches keys through that keymap. `editing: false` stops the keys
 *   while the person types in a field.
 * Providers contribute commands computed from current state (one per world, one per editor for the focused file).
 */
import { normalizeBinding } from './keybindings.js';
import { codeFile } from './catalogs.js';
const WORLD_FILE = codeFile('^world');
const ID = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9_-]*)+$/;
/**
 * What the shell's commands that take arguments take (`params`, above): the shell registers them with these schemas
 * (workbench/commands.js), and the local host's screen tools take the same (local-host/mcp.mjs `open_file`,
 * `show_world`, `save_dashboard`). A field's `title` is its English label; the shell reads it as `workbench.params.<command id>.<field>`.
 */
export const COMMAND_PARAMS = {
    'file.open': {
        type: 'object',
        properties: {
            path: { type: 'string', pattern: '\\S', title: 'File', 'x-pick': 'file', description: 'path in the folder, e.g. overview.md or registers/requirements.csv' },
            split: { type: 'string', enum: ['right', 'down'], title: 'Split', description: 'open beside the focused pane instead of replacing it' },
        },
        required: ['path'],
        additionalProperties: false,
    },
    'dashboard.new': {
        type: 'object',
        properties: { template: { type: 'string', pattern: '\\S', title: 'Template', 'x-pick': 'dashboard', description: 'the template: its .dashboard.tsx by address, or its file name' } },
        required: ['template'],
        additionalProperties: false,
    },
    'dashboard.save': {
        type: 'object',
        properties: { name: { type: 'string', pattern: '^(?=.*\\S).{1,120}$', title: 'Name', description: 'the dashboard\'s name (at most 120 characters); its file is dashboards/<name>.dashboard.tsx in the folder' }, template: { type: 'boolean', title: 'As a template', description: 'each file and world the tab shows becomes a question asked when the dashboard opens, so it opens over other files' } },
        required: ['name'],
        additionalProperties: false,
    },
    'world.show': {
        type: 'object',
        properties: {
            id: { type: 'string', pattern: '\\S', title: 'World', 'x-pick': 'world', description: 'the world: its address, or a path relative to the folder' },
            unit: { type: 'string', title: 'Unit', 'x-pick': 'unit', description: 'unit uid to select' },
        },
        required: ['id'],
        additionalProperties: false,
    },
    'world.fly_to': {
        type: 'object',
        properties: {
            latDeg: { type: 'number', minimum: -90, maximum: 90, title: 'Latitude', description: 'latitude of the place, degrees (with lonDeg)' },
            lonDeg: { type: 'number', minimum: -180, maximum: 180, title: 'Longitude', description: 'longitude of the place, degrees (with latDeg)' },
            heightM: { type: 'number', title: 'Height', description: 'height above mean sea level, metres; omitted: the ground there' },
            headingDeg: { type: 'number', title: 'Heading', description: 'stand at the place and look this way, degrees clockwise from north (a viewpoint); omitted: look at the place from a standoff' },
            pitchDeg: { type: 'number', minimum: -90, maximum: 90, title: 'Pitch', description: 'with headingDeg: degrees above the horizon to look (default 0)' },
            eyeM: { type: 'number', exclusiveMinimum: 0, title: 'Eye height', description: 'with headingDeg: the eye\'s height above the ground, metres (default 1.7, a person\'s eye)' },
            subject: { type: 'string', title: 'Unit or track', description: 'or the id of a unit, robot or live track to fly to' },
        },
        additionalProperties: false,
    },
    'world.replay_tracks': {
        type: 'object',
        properties: {
            recording: { type: 'string', title: 'Recording', description: 'a recorded track stream beside the open 3D document (a .jsonl file of source frames: vessels, aircraft, satellites or ground vehicles), as a path from the document\'s folder' },
            at: { title: 'At', description: 'the instant to draw: an ISO 8601 time such as 2025-06-11T19:10:00Z, or unix milliseconds; omitted: the recording\'s start (a replay already shown keeps its recording)', anyOf: [{ type: 'string' }, { type: 'number' }] },
            end: { type: 'boolean', title: 'Stop replaying', description: 'true: the tracks return to real time' },
        },
        additionalProperties: false,
    },
    'world.ride': {
        type: 'object',
        properties: {
            target: { type: 'string', title: 'Unit or track', description: 'the id of the track (an aircraft, a vessel, a satellite or a ground vehicle, live or replayed), a run\'s aircraft (<aircraft id>@<run id>), a robot or a unit to ride' },
            view: { type: 'string', enum: ['chase', 'cockpit', 'orbit'], title: 'View', description: 'chase: behind and above it; cockpit: at it, looking where it points; orbit: circling it at the chase distance' },
            free: { type: 'boolean', title: 'Stop riding', description: 'true: hand the camera back to the viewer' },
        },
        additionalProperties: false,
    },
};
/**
 * The palette's id for each world (`world.open.<name>`): a command id is a dotted slug, and a world is named by its
 * address, so the id is the world's folder name — the nearest first, a farther world of the same name `<name>-2`, `-3`.
 * `addresses` in the order the place lists them → Map(address → id).
 */
export function worldCommandIds(addresses) {
    const seen = new Map(), out = new Map();
    for (const a of addresses) {
        const parts = String(a).split('/'), folder = WORLD_FILE.test(parts.at(-1)) ? parts.at(-2) : parts.at(-1);
        const slug = (folder ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'world', n = (seen.get(slug) ?? 0) + 1;
        seen.set(slug, n);
        out.set(a, `world.open.${n > 1 ? `${slug}-${n}` : slug}`);
    }
    return out;
}
export function validateCommand(c) {
    if (!c || typeof c !== 'object')
        throw Error('command must be an object');
    if (typeof c.id !== 'string' || !ID.test(c.id))
        throw Error(`command id must be a dotted slug: ${c.id}`);
    if (typeof c.title !== 'string' || !c.title)
        throw Error(`command ${c.id} needs a title`);
    if (typeof c.run !== 'function')
        throw Error(`command ${c.id} has no run(args, ctx)`);
    if (c.when !== undefined && typeof c.when !== 'function')
        throw Error(`command ${c.id}: when must be a function`);
    if (c.params !== undefined && (c.params?.type !== 'object' || !c.params.properties))
        throw Error(`command ${c.id}: params is an object schema with properties`);
    if (c.keys !== undefined && !Array.isArray(c.keys))
        throw Error(`command ${c.id}: keys must be an array of bindings ("Mod+K", "Mod+K Mod+S" or { key, when })`);
    for (const k of c.keys ?? [])
        try {
            normalizeBinding(k);
        }
        catch (e) {
            throw Error(`command ${c.id}: ${e.message}`);
        }
    return c;
}
export const commandLabel = c => c.category ? `${c.category}: ${c.title}` : c.title;
const BOUNDARY = new Set([' ', '/', '-', '_', '.', ':', '(', '[', '·']);
const wordStart = (text, i) => i === 0 || BOUNDARY.has(text[i - 1]) || (/[a-z]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));
/** One term as a subsequence of `text`; the best of the greedy matches from each place its first letter occurs. */
function term(q, text, lower) {
    let best = null;
    for (let start = lower.indexOf(q[0]), tries = 0; start >= 0 && tries < 40; start = lower.indexOf(q[0], start + 1), tries++) {
        const positions = [start];
        for (let k = 1, at = start + 1; k < q.length; k++, at++) {
            at = lower.indexOf(q[k], at);
            if (at < 0)
                return best; // later starts cannot match either
            positions.push(at);
        }
        let score = 0;
        positions.forEach((p, k) => {
            score += 1;
            // The term starts a word: that is what a person typed. A later letter that happens to begin another word
            // (the `s` of a query "docs" landing on "…document (.sheet…)") is a scattering, not a second word start.
            if (!k && wordStart(text, p))
                score += 8;
            if (k && p === positions[k - 1] + 1)
                score += 5;
            else if (k)
                score -= Math.min(3, (p - positions[k - 1] - 1) * 0.2);
        });
        if (start === 0)
            score += 6;
        score -= Math.min(start, 20) * 0.1;
        if (!best || score > best.score)
            best = { score, positions };
    }
    return best;
}
/**
 * Fuzzy match: every whitespace-separated term of `query` must occur in order (a subsequence) in `text`, case-insensitive.
 * Returns { score, positions } (higher is better; positions index `text`) or null. An empty query matches with score 0.
 */
export function fuzzy(query, text) {
    const terms = String(query ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean), s = String(text ?? ''), lower = s.toLowerCase();
    if (!terms.length)
        return { score: 0, positions: [] };
    let score = -s.length * 0.01;
    const positions = new Set();
    for (const t of terms) {
        const m = term(t, s, lower);
        if (!m)
            return null;
        score += m.score;
        m.positions.forEach(p => positions.add(p));
    }
    // The phrase typed whole and found whole beats the same letters scattered over a longer name (a query
    // "new docs document" was won by "new sheets document (.sheet.tsx)", whose extension supplied the last letter).
    const phrase = terms.join(' ');
    if (lower.includes(phrase))
        score += 20 + phrase.length;
    return { score, positions: [...positions].sort((a, b) => a - b) };
}
/** `label(command)`: the text that the palette shows and matches for a command (a UI passes its label resolver; default commandLabel). */
export function createCommandRegistry({ label = commandLabel, check = null } = {}) {
    const commands = new Map(), providers = new Map();
    let recent = [];
    const all = () => {
        const out = [...commands.values()];
        for (const [name, fn] of providers) {
            try {
                for (const c of fn() ?? [])
                    out.push(validateCommand(c));
            }
            catch (e) {
                void e; // a broken provider costs its own commands, never the palette
            }
        }
        return out;
    };
    const applies = (c, ctx) => { try {
        return !c.when || !!c.when(ctx);
    }
    catch {
        return false;
    } };
    const find = id => commands.get(id) ?? all().find(c => c.id === id) ?? null;
    return {
        register(c) {
            validateCommand(c);
            if (commands.has(c.id))
                throw Error(`command ${c.id} is already registered`);
            commands.set(c.id, c);
            return c;
        },
        /** `fn()` → commands, re-evaluated on every list/search/run: the current worlds, the focused file's editors. */
        provide(name, fn) { providers.set(name, fn); },
        unregister(idOrProvider) { commands.delete(idOrProvider); providers.delete(idOrProvider); },
        get: find,
        /** Every command, palette or not, whether or not it applies now (the keymap and its editor list them all). */
        all,
        /** Commands for the palette that apply now: the most recently run first, then registration order. */
        list(ctx = {}) {
            const shown = all().filter(c => c.palette !== false && applies(c, ctx)), rank = id => { const i = recent.indexOf(id); return i < 0 ? Infinity : i; };
            return shown.map((c, i) => ({ c, i })).sort((a, b) => (rank(a.c.id) - rank(b.c.id)) || (a.i - b.i)).map(x => x.c);
        },
        /** How a command reads (the `label` this registry was made with). */
        label,
        /** [{ command, score, positions }] best first; positions index label(command). A query that is exactly a command's id finds it first. */
        search(query, ctx = {}) {
            const list = this.list(ctx);
            if (!String(query ?? '').trim())
                return list.map(command => ({ command, score: 0, positions: [] }));
            const out = [], exact = String(query).trim();
            list.forEach((command, order) => {
                const shown = label(command);
                // A command's id names it in any interface language ("view.show-devices"): typed whole, it leads.
                if (exact === command.id) {
                    out.push({ command, score: Infinity, positions: [], order });
                    return;
                }
                let m = fuzzy(query, shown);
                if (!m && command.keywords) {
                    m = fuzzy(query, `${shown} ${command.keywords}`);
                    if (m)
                        m = { score: m.score - 5, positions: m.positions.filter(p => p < shown.length) };
                }
                if (m)
                    out.push({ command, score: m.score, positions: m.positions, order });
            });
            return out.sort((a, b) => (b.score - a.score) || (a.order - b.order)).map(({ order, ...x }) => x);
        },
        /** Whether a command applies in `ctx` (its `when`). */
        applies: (id, ctx = {}) => { const c = find(id); return !!c && applies(c, ctx); },
        /**
         * Run by id. Refuses an unknown id and a command whose `when` is false (never skips it silently). A palette pick
         * counts as recent (it leads the list next time); `{ remember: false }` (a keybinding) does not.
         */
        async run(id, args = {}, ctx = {}, { remember = true } = {}) {
            const c = find(id);
            if (!c)
                throw Error(`unknown command ${id}`);
            if (!applies(c, ctx))
                throw Error(`command ${id} is not available here`);
            let given = args ?? {};
            if (c.params) {
                // The arguments as an op panel applies them: hidden optional fields dropped, then checked.
                if (!check)
                    throw Error(`command ${id} takes arguments, and this registry has no check for them`);
                const r = await check(c.params, given);
                if (r.issues.length)
                    throw Object.assign(Error(`command ${id}: ${r.message}`), { issues: r.issues });
                given = r.params;
            }
            if (remember)
                recent = [id, ...recent.filter(x => x !== id)].slice(0, 20);
            return c.run(given, ctx);
        }
    };
}
const base = p => p.slice(p.lastIndexOf('/') + 1);
/**
 * Quick-open ranking over project paths: a match inside the file name beats one spread over the path.
 * `recent` paths lead on an empty query. Returns [{ path, score, positions }] (positions index `path`).
 */
export function rankPaths(paths, query, { limit = 200, recent = [] } = {}) {
    if (!String(query ?? '').trim()) {
        const set = new Set(paths), first = recent.filter(p => set.has(p)), seen = new Set(first);
        return [...first, ...paths.filter(p => !seen.has(p))].slice(0, limit).map(path => ({ path, score: 0, positions: [] }));
    }
    const out = [];
    for (const path of paths) {
        const name = base(path), offset = path.length - name.length, inName = fuzzy(query, name);
        const m = inName ? { score: inName.score + 100, positions: inName.positions.map(p => p + offset) } : fuzzy(query, path);
        if (m)
            out.push({ path, score: m.score - path.split('/').length * 0.5, positions: m.positions });
    }
    return out.sort((a, b) => (b.score - a.score) || a.path.localeCompare(b.path)).slice(0, limit);
}
/**
 * Quick open over several drives at once: `lists` is `[{ where, paths }]`, the open project first (then, signed in,
 * the account's cloud files). Each hit is `{ path, where, score, positions }`. With no query it offers only the first
 * list (recent first, as rankPaths). With a query it ranks every list that has arrived and interleaves the hits by
 * score (a tie goes to the earlier list), `limit` in all. A list still `null` (not fetched yet) adds nothing.
 */
export function rankFileLists(lists, query, { limit = 200, recent = [] } = {}) {
    const usable = (lists ?? []).filter(l => Array.isArray(l?.paths));
    if (!String(query ?? '').trim())
        return usable.length && usable[0] === lists[0] ? rankPaths(usable[0].paths, query, { limit, recent }).map(h => ({ ...h, where: usable[0].where })) : [];
    const hits = [];
    usable.forEach((l, order) => { for (const h of rankPaths(l.paths, query, { limit, recent: order === 0 ? recent : [] }))
        hits.push({ ...h, where: l.where, order }); });
    return hits.sort((a, b) => (b.score - a.score) || (a.order - b.order) || a.path.localeCompare(b.path)).slice(0, limit).map(({ order, ...h }) => h);
}
