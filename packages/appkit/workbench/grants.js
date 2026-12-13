/**
 * Standing grants where the person is (docs/devices.md § standing grants): list, make and revoke them in settings →
 * grants. A grant is the explicit act of a person or an agent (owner decision 2026-10-31: a person is not privileged over
 * an agent), recorded with who made it. It names a principal (a person or an agent) and the units the principal
 * may act on, with bounds. A principal that holds a grant acts in realtime with no per-action confirmation. Two stores,
 * one vocabulary (verbs open · arm · run · send; stop · disarm · close are always allowed to any holder):
 *
 *   this computer   ~/.commandagi/grants.json through the local host: GET /devices/grants?all=1, POST /devices/grants,
 *                   DELETE /devices/grants/<id> (page token + same-origin fetch; the host writes the file)
 *   your account    the api worker's standing grants: GET /accounts, GET|POST /accounts/:id/standing-grants,
 *                   DELETE /standing-grants/:id, and the account's machines (GET /accounts/:id/hosts) placed as units
 *                   (PUT /embodiments/:id/unit). No grant covers a machine or computer that is not a unit.
 *                   The page reaches them through the one platform door, /platform/v1/…: the local host's (it holds
 *                   the key, in host.json) or the hosted site's (the visitor's own session, workbench/worker.js). The
 *                   page never holds a key.
 *
 * tests/workbench/grants.test.mjs tests the pure half (bodies, summaries, the transport's URL and headers).
 */
import { h, button, markLoading, checkbox } from './dom.js';
import { confinementLine, confinementWarning } from './agent-confinement.js';
import { l10n } from './i18n.js';
import { attachTopUp } from './top-up.js';
import { VENUES } from '../../domain/world/venues.js';
import { isAddress, parseAddress, address, resolveRef, within } from '../../domain/world/addresses.js';
import { VERBS, ACTOR_PRINCIPAL, GRANT_ID, HHMM, MAX_HOURS, isWorldAddress, isFilePrefix } from '../../domain/world/grants.js';
/** The verbs and the path prefixes the host checks too: the domain's one grant shape (domain/world/grants.js). */
export { VERBS, isFilePrefix };
/** A verb's name in the interface locale. The verb itself, as the API and a grant hold it, stays open / arm / run / send. */
const verbName = v => ({ open: l10n('workbench.ui.verb-open', 'Open'), arm: l10n('workbench.ui.verb-arm', 'Arm'), run: l10n('workbench.ui.verb-run', 'Run'), send: l10n('workbench.ui.verb-send', 'Send') })[v] ?? v;
/** "a, b ,c" → ['a','b','c'] (empty → undefined: absent means all). Throws on an invalid id. */
export function idList(text, what) {
    const list = [...new Set(String(text ?? '').split(/[\s,]+/).filter(Boolean))];
    const bad = list.find(x => !GRANT_ID.test(x));
    if (bad)
        throw Error(l10n('workbench.ui.what-bad-is-not-an-id', '{what}: {bad} is not an id (lower-case letters, digits and dashes)', { what, bad }));
    return list.length ? list : undefined;
}
/**
 * The form's fields → the body of POST /accounts/:id/standing-grants (pure). `now` is ms. Throws and names what is
 * wrong; never repairs a value.
 */
export function cloudGrantBody(form, now = Date.now()) {
    const principal = String(form.principal ?? '').trim();
    if (!ACTOR_PRINCIPAL.test(principal))
        throw Error(l10n('workbench.ui.principal-must-be-agent-id-or', 'Principal must be agent:<id> or person:<id>'));
    const world = String(form.world ?? '').trim();
    if (!isWorldAddress(world))
        throw Error(l10n('workbench.ui.world-is-the-address-of-a-world-file', 'World is the address of a world file (…/worlds/<name>/world.tsx)'));
    const verbs = form.verbs?.length ? [...form.verbs] : undefined;
    if (verbs && !verbs.every(v => VERBS.includes(v)))
        throw Error(l10n('workbench.ui.verbs-are-some-of-join', 'Verbs are some of {join}', { join: VERBS.join(', ') }));
    const body = { principal, world };
    const units = idList(form.units, 'units'), channels = idList(form.channels, 'channels');
    if (units)
        body.units = units;
    if (channels)
        body.channels = channels;
    if (verbs && verbs.length < VERBS.length)
        body.verbs = verbs;
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS))
            throw Error(l10n('workbench.ui.for-how-long-a-positive-number', 'For how long: a positive number of hours, at most a year (empty: until revoked)'));
        body.expiresAt = now + Math.round(hours * 3600000);
    }
    if (form.from || form.to) {
        if (!HHMM.test(form.from ?? '') || !HHMM.test(form.to ?? ''))
            throw Error(l10n('workbench.ui.active-hours-are-from-and-to', 'Active hours are from and to as HH:MM'));
        const timezone = form.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        body.activeWindow = { from: form.from, to: form.to, timezone, ...(form.days?.length ? { days: [...form.days].map(Number).sort() } : {}) };
    }
    if (form.note)
        body.note = String(form.note).slice(0, 300);
    return body;
}
/** The form's fields → the body of the local host's POST /devices/grants (pure). */
export function localGrantBody(form) {
    const { principal, world, units, channels, verbs } = cloudGrantBody({ ...form, hours: undefined, from: undefined, to: undefined });
    const body = { principal, world, ...(units ? { units } : {}), ...(channels ? { channels } : {}), ...(verbs ? { verbs } : {}) };
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS))
            throw Error(l10n('workbench.ui.for-how-long-a-positive-number', 'For how long: a positive number of hours, at most a year (empty: until revoked)'));
        body.hours = hours;
    }
    if (form.note)
        body.note = String(form.note).slice(0, 300);
    return body;
}
/**
 * The venues that a cloud market grant can name (packages/domain/world/venues.js): sim, and the paper and live venues
 * that the platform reaches. Only a computer's own gateway reaches IBKR, so only a host's grant names it.
 */
export const MARKET_VENUES = Object.keys(VENUES).filter(id => !VENUES[id].gateway);
/**
 * The market form → the body of POST /accounts/:id/standing-grants for a cloud market grant (pure; docs/formats.md
 * § orders): the principal may place orders from the market files under a folder of the account's home (`home`, its
 * address: `cloud://home/<uuid>`), on these venues, within the bounds (the trade_* MCP tools; a cancel is safing). The
 * folder is sent as its address. `now` is ms. Throws and names what is wrong.
 */
export function marketGrantBody(form, home, now = Date.now()) {
    const principal = String(form.principal ?? '').trim();
    if (!ACTOR_PRINCIPAL.test(principal))
        throw Error(l10n('workbench.ui.principal-must-be-agent-id-or', 'Principal must be agent:<id> or person:<id>'));
    // A folder of the account's home, as an address or a path from the home's root.
    const given = String(form.folder ?? '').trim();
    let folder = null;
    try {
        folder = isAddress(given) ? given : resolveRef(`${home}/.`, given.replace(/^\/+|\/+$/g, '') || '.');
        const p = parseAddress(folder);
        if (address(p.drive, p.path) !== folder || !within(folder, home))
            folder = null;
    }
    catch {
        folder = null;
    }
    if (!given || !folder)
        throw Error(l10n('workbench.ui.folder-is-a-folder-of-the-home', 'Folder is a folder of the account\'s home, a path from its root or its address (its market files are under it)'));
    const venues = (form.venues ?? []).filter(v => MARKET_VENUES.includes(v));
    if (!venues.length)
        throw Error(l10n('workbench.ui.choose-at-least-one-venue', 'Choose at least one venue'));
    const market = { folder, venues };
    const symbols = [...new Set(String(form.symbols ?? '').split(/[\s,]+/).filter(Boolean))];
    if (symbols.length) {
        const bad = symbols.find(x => !/^[A-Za-z0-9._:-]{1,24}$/.test(x));
        if (bad)
            throw Error(l10n('workbench.ui.bad-is-not-a-symbol', '{bad} is not a symbol', { bad }));
        market.symbols = symbols;
    }
    for (const k of ['maxQty', 'maxNotional', 'perDay']) {
        if (form[k] === undefined || form[k] === null || form[k] === '')
            continue;
        const n = Number(form[k]);
        if (!(n > 0) || (k === 'perDay' && !Number.isInteger(n)))
            throw Error(l10n('workbench.ui.bound-is-a-number-above-0', '{bound} is a number above 0', { bound: k }));
        market[k] = n;
    }
    const body = { principal, market };
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS))
            throw Error(l10n('workbench.ui.for-how-long-a-positive-number', 'For how long: a positive number of hours, at most a year (empty: until revoked)'));
        body.expiresAt = now + Math.round(hours * 3600000);
    }
    if (form.note)
        body.note = String(form.note).slice(0, 300);
    return body;
}
/**
 * The postal form → the body of POST /accounts/:id/standing-grants for a postal grant (pure; docs/postal.md § grants):
 * the principal may send letters for the account and act on its received mail, within the bounds. The daily spend is
 * entered in dollars and sent in micro-dollars. A grant names perDay or a daily spend: an agent's mail is bounded.
 * `now` is ms. Throws and names what is wrong.
 */
export function postalGrantBody(form, now = Date.now()) {
    const principal = String(form.principal ?? '').trim();
    if (!ACTOR_PRINCIPAL.test(principal))
        throw Error(l10n('workbench.ui.principal-must-be-agent-id-or', 'Principal must be agent:<id> or person:<id>'));
    const postal = {};
    if (form.perDay !== undefined && form.perDay !== null && form.perDay !== '') {
        const n = Number(form.perDay);
        if (!(Number.isInteger(n) && n >= 1 && n <= 10000))
            throw Error(l10n('workbench.ui.pieces-a-day-is-a-whole-number', 'Pieces a day is a whole number from 1 to 10000'));
        postal.perDay = n;
    }
    if (form.dailySpend !== undefined && form.dailySpend !== null && form.dailySpend !== '') {
        const dollars = Number(form.dailySpend);
        if (!(dollars > 0))
            throw Error(l10n('workbench.ui.dollars-a-day-is-a-number-above-0', 'Dollars a day is a number above 0'));
        postal.dailySpendMicros = Math.round(dollars * 1_000_000);
    }
    if (postal.perDay === undefined && postal.dailySpendMicros === undefined)
        throw Error(l10n('workbench.ui.a-postal-grant-names-pieces-a-day', 'A postal grant names pieces a day or dollars a day: an agent\'s mail is bounded'));
    const countries = [...new Set(String(form.countries ?? '').toUpperCase().split(/[\s,]+/).filter(Boolean))];
    if (countries.length) {
        const bad = countries.find(c => !/^[A-Z]{2}$/.test(c));
        if (bad)
            throw Error(l10n('workbench.ui.bad-is-not-a-two-letter-country-code', '{bad} is not a two-letter country code', { bad }));
        postal.countries = countries;
    }
    const body = { principal, postal };
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS))
            throw Error(l10n('workbench.ui.for-how-long-a-positive-number', 'For how long: a positive number of hours, at most a year (empty: until revoked)'));
        body.expiresAt = now + Math.round(hours * 3600000);
    }
    if (form.note)
        body.note = String(form.note).slice(0, 300);
    return body;
}
/**
 * The files form → the body of the local host's POST /devices/grants for a files grant (pure): who may write which
 * paths of a folder (`write_file`: the sources of a graph, the notes an agent keeps). The grant names the folder by its
 * address: the focused pane's (`folder`); authority never follows a file that moves.
 */
export function filesGrantBody(form, folder) {
    if (!isAddress(folder ?? ''))
        throw Error(l10n('workbench.ui.a-files-grant-names-a-folder', 'A files grant names a folder: focus a pane in the folder it covers'));
    const principal = String(form.principal ?? '').trim();
    if (!ACTOR_PRINCIPAL.test(principal))
        throw Error(l10n('workbench.ui.principal-must-be-agent-id-or', 'Principal must be agent:<id> or person:<id>'));
    const files = [...new Set(String(form.files ?? '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean))];
    if (!files.length)
        throw Error(l10n('workbench.ui.name-the-paths-it-may-write-folder', 'Name the paths it may write, relative to the folder (graphs, data/parts.csv; . is the whole folder)'));
    const bad = files.find(f => !isFilePrefix(f));
    if (bad)
        throw Error(l10n('workbench.ui.bad-is-not-a-path-inside-the-folder', '{bad} is not a path inside the folder (no .., no leading /)', { bad }));
    const body = { principal, folder, files };
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS))
            throw Error(l10n('workbench.ui.for-how-long-a-positive-number', 'For how long: a positive number of hours, at most a year (empty: until revoked)'));
        body.hours = hours;
    }
    if (form.note)
        body.note = String(form.note).slice(0, 300);
    return body;
}
const time = t => new Date(t).toLocaleString();
/** One grant, cloud or local, as a line a person reads (pure): who · where · what · until. */
export function grantSummary(g, now = Date.now()) {
    if (g.market)
        g = { ...g, ...g.market }; // a cloud market grant (migration 0533): its folder, venues and bounds
    const expires = g.expiresAt ?? (g.expires ? Date.parse(g.expires) : null);
    const where = g.postal ? l10n('workbench.ui.postal-mail-bounds', 'Postal mail{bounds}', { bounds: [g.postal.perDay ? l10n('workbench.ui.perday-a-day', ' ({perDay} a day)', { perDay: g.postal.perDay }).trim() : null, g.postal.dailySpendMicros ? l10n('workbench.ui.at-most-dollars-a-day', 'At most ${dollars} a day', { dollars: (g.postal.dailySpendMicros / 1_000_000).toFixed(2) }) : null, g.postal.countries?.length ? l10n('workbench.ui.to-countries', 'To {countries}', { countries: g.postal.countries.join(', ') }) : null].filter(Boolean).map(x => ` · ${x}`).join('') }) : g.venues ? l10n('workbench.ui.project-orders-on-venues-bounds', '{project}: orders on {venues}{bounds}', { project: g.folder, venues: g.venues.join(', '), bounds: [g.symbols?.length ? g.symbols.join(', ') : null, g.maxQty ? l10n('workbench.ui.at-most-qty', 'At most {qty}', { qty: g.maxQty }) : null, g.maxNotional ? l10n('workbench.ui.notional-at-most-value', 'Notional at most {value}', { value: g.maxNotional }) : null, g.perDay ? l10n('workbench.ui.perday-a-day', ' ({perDay} a day)', { perDay: g.perDay }).trim() : null].filter(Boolean).map(x => ` · ${x}`).join('') }) : g.apps ? l10n('workbench.ui.project-outreach-through-join', '{project}: outreach through {join}{value}', { project: g.folder, join: g.apps.join(', '), value: g.perDay ? l10n('workbench.ui.perday-a-day', ' ({perDay} a day)', { perDay: g.perDay }) : '' }) : g.files ? l10n('workbench.ui.project-join-write-files', '{project}: {join} (write files)', { project: g.folder, join: g.files.join(', ') }) : `${g.world}/${g.units?.length ? g.units.join(',') : '*'}${g.channels?.length ? '.' + g.channels.join(',') : ''}`;
    const w = g.activeWindow ? ` · ${g.activeWindow.days ? g.activeWindow.days.map(d => 'SMTWTFS'[d]).join('') + ' ' : ''}${g.activeWindow.from}–${g.activeWindow.to} ${g.activeWindow.timezone}` : '';
    const state = g.revokedAt ? `revoked ${time(g.revokedAt)}` : expires && expires <= now ? `expired ${time(expires)}` : g.inForce === false ? l10n('workbench.ui.outside-its-hours', 'Outside its hours') : expires ? `until ${time(expires)}` : l10n('workbench.ui.until-revoked', 'Until revoked');
    return `${g.principal} · ${where}${g.postal || g.venues || g.apps || g.files ? '' : ` · ${g.verbs?.length ? g.verbs.join(' ') : l10n('workbench.ui.every-verb', 'Every verb')}`}${w} · ${state}`;
}
/**
 * How this page reaches the account's API (pure): the platform door, /platform/v1. It is the local host's (which holds
 * the key) or the hosted site's (the session). → { url(path), headers(), ready }
 */
export function cloudTransport({ host, token = '' }) {
    return { ready: true, url: p => `/platform/v1${p}`, headers: () => (host ? { 'x-commandagi-window': token } : {}) };
}
// ---------------------------------------------------------------------------------------------------------------
// the view (settings → grants)
export async function call(t, path, init = {}) {
    const r = await fetch(t.url(path), { ...init, cache: 'no-store', headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...t.headers(), ...(init.headers ?? {}) } });
    const text = await r.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    }
    catch {
        body = text;
    }
    if (!r.ok)
        throw attachTopUp(Object.assign(Error(body?.detail ?? body?.error ?? (typeof body === 'string' && body) ?? `${r.status}`), { status: r.status }), body);
    return body;
}
const field = (label, input) => h('label', { class: 'st-inline gr-field' }, h('span', { class: 'st-hint' }, label), input);
const text = (placeholder, value = '') => h('input', { class: 'st-select st-mono', placeholder, value });
/**
 * The fields a page asks the next grant forms to start with (an agent's capabilities list: "grant it" names the agent
 * and its host's unit; docs/capabilities.md § a device's grant). It fills the forms only: making the grant stays the
 * person's or the agent's explicit act at the form, recorded with its principal. Kept until a grant is made.
 */
let asked = null;
/** `{ principal, world?, units?, channels? }`, or null. */
export function askGrant(fields) {
    asked = fields && ACTOR_PRINCIPAL.test(String(fields.principal ?? '')) ? { principal: String(fields.principal), world: String(fields.world ?? ''), units: String(fields.units ?? ''), channels: String(fields.channels ?? '') } : null;
}
/** The grant form that both stores share. `cloud` adds active hours. submit(fields) → Promise. */
function grantForm({ cloud, world = '', units = '', onSubmit, toast, confinement = null }) {
    const ask = asked;
    // i18n-ignore: an example of the syntax
    const principal = text('agent:<id> or person:<id>', ask?.principal ?? ''), w = text(l10n('workbench.ui.world-address-or-path', 'World: an address, or a path from this folder'), world || ask?.world || ''), u = text(l10n('workbench.ui.all-units', 'All units'), units || ask?.units || ''), ch = text(l10n('workbench.ui.all-channels', 'All channels'), ask?.channels ?? '');
    if (ask)
        principal.setAttribute('data-grant-asked', ask.principal);
    // A grant to an agent on a computer that runs it unconfined or on the person's network: said at the grant, as the person types the principal.
    const warning = h('div', {}), warn = () => warning.replaceChildren(...[/^agent:/.test(principal.value.trim()) && confinement ? confinementWarning(confinement) : null].filter(Boolean));
    principal.addEventListener('input', warn);
    warn();
    const verbBoxes = VERBS.map(v => { const box = checkbox({ checked: true }); return [v, box, h('label', { class: 'st-inline' }, box, verbName(v))]; });
    const hours = text(l10n('workbench.ui.until-revoked', 'Until revoked')), note = text(l10n('workbench.ui.note-2', 'Note'));
    const from = text('HH:MM'), to = text('HH:MM'), tz = text(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const dayBoxes = [...'SMTWTFS'].map((d, i) => { const box = checkbox(); return [i, box, h('label', { class: 'st-inline' }, box, d)]; });
    const go = button(l10n('workbench.ui.make-grant', 'Make grant'), async () => {
        const fields = { principal: principal.value, world: w.value, units: u.value, channels: ch.value, verbs: verbBoxes.filter(([, b]) => b.checked).map(([v]) => v), hours: hours.value, note: note.value, ...(cloud ? { from: from.value, to: to.value, timezone: tz.value, days: dayBoxes.filter(([, b]) => b.checked).map(([i]) => i) } : {}) };
        go.disabled = true;
        try {
            await onSubmit(fields);
            if (ask && asked === ask)
                asked = null;
        }
        catch (e) {
            toast(e.message ?? String(e), true);
        }
        finally {
            go.disabled = false;
        }
    }, { class: 'primary', title: l10n('workbench.ui.your-explicit-act-as-the-account', 'Your explicit act as the account: the principal may then act on these units in realtime, without asking') });
    return h('div', { class: 'st-stack gr-form' }, field(l10n('workbench.ui.principal', 'Principal'), principal), warning, field(l10n('workbench.ui.world', 'World'), w), field(l10n('workbench.ui.units', 'Units'), u), field(l10n('workbench.ui.channels', 'Channels'), ch), h('div', { class: 'gr-field', title: l10n('workbench.ui.stop-disarm-and-close-are-always', '· stop, disarm and close are always allowed to a holder') }, h('span', { class: 'st-hint' }, l10n('workbench.ui.verbs', 'Verbs')), h('div', { class: 'st-inline' }, verbBoxes.map(([, , l]) => l))), field(l10n('workbench.ui.for-hours', 'For hours'), hours), cloud ? h('div', { class: 'gr-field' }, h('span', { class: 'st-hint' }, l10n('workbench.ui.active-hours', 'Active hours')), h('div', { class: 'st-inline' }, from, to, tz, dayBoxes.map(([, , l]) => l))) : null, field(l10n('workbench.ui.note-2', 'Note'), note), h('div', { class: 'st-inline' }, go));
}
/** The files-grant form (this computer): a principal may write these paths of the focused pane's folder. submit(fields) → Promise. */
function filesGrantForm({ onSubmit, toast }) {
    const principal = text('agent:<id> or person:<id>'), files = text(l10n('workbench.ui.paths-it-may-write-graphs-data', 'Paths it may write: graphs, data/parts.csv')), hours = text(l10n('workbench.ui.until-revoked', 'Until revoked')), note = text('note');
    const go = button(l10n('workbench.ui.make-files-grant', 'Make files grant'), async () => {
        go.disabled = true;
        try {
            await onSubmit({ principal: principal.value, files: files.value, hours: hours.value, note: note.value });
        }
        catch (e) {
            toast(e.message ?? String(e), true);
        }
        finally {
            go.disabled = false;
        }
    }, { class: 'primary', title: l10n('workbench.ui.your-explicit-act-as-the-owner-folder', 'Your explicit act as the owner of this computer: the principal may then write files under these paths of the focused pane\'s folder (write_file), without asking') });
    return h('div', { class: 'st-stack gr-form', title: l10n('workbench.ui.files-let-a-person-or-an-folder', 'Files: let a person or an agent write files under paths of the focused pane\'s folder (the sources a graph is defined over) with the MCP tool write_file. Nothing is written outside them.') }, h('div', { class: 'st-name' }, l10n('workbench.ui.files-label', 'Files:')), field(l10n('workbench.ui.principal', 'Principal'), principal), field(l10n('workbench.ui.paths', 'Paths'), files), field(l10n('workbench.ui.for-hours', 'For hours'), hours), field(l10n('workbench.ui.note-2', 'Note'), note), h('div', { class: 'st-inline' }, go));
}
/** The cloud market-grant form: orders from the market files under a folder of the account's files. submit(fields) → Promise. */
function marketGrantForm({ onSubmit, toast }) {
    const principal = text('agent:<id> or person:<id>'), folder = text(l10n('workbench.ui.folder-desk', 'Folder: desk')), symbols = text(l10n('workbench.ui.all-symbols', 'All symbols'));
    const maxQty = text(l10n('workbench.ui.no-bound', 'No bound')), maxNotional = text(l10n('workbench.ui.no-bound', 'No bound')), perDay = text(l10n('workbench.ui.no-bound', 'No bound'));
    const hours = text(l10n('workbench.ui.until-revoked', 'Until revoked')), note = text(l10n('workbench.ui.note-2', 'Note'));
    const venueBoxes = MARKET_VENUES.map(v => { const box = checkbox({ checked: v === 'sim' }); return [v, box, h('label', { class: `st-inline${VENUES[v].mode === 'live' ? ' gr-live' : ''}`, title: VENUES[v].mode }, box, v)]; });
    // Each field is named for assistive technology (its visible label is a sibling span, not a <label> for it).
    for (const [input, name] of [[principal, l10n('workbench.ui.principal', 'Principal')], [folder, l10n('workbench.ui.folder', 'Folder')], [symbols, l10n('workbench.ui.symbols', 'Symbols')], [maxQty, l10n('workbench.ui.max-quantity', 'Max quantity')], [maxNotional, l10n('workbench.ui.max-notional', 'Max notional')], [perDay, l10n('workbench.ui.orders-a-day', 'Orders a day')], [hours, l10n('workbench.ui.for-hours', 'For hours')], [note, l10n('workbench.ui.note-2', 'Note')]])
        input.setAttribute('aria-label', name);
    const go = button(l10n('workbench.ui.make-market-grant', 'Make market grant'), async () => {
        go.disabled = true;
        try {
            await onSubmit({ principal: principal.value, folder: folder.value, venues: venueBoxes.filter(([, b]) => b.checked).map(([v]) => v), symbols: symbols.value, maxQty: maxQty.value, maxNotional: maxNotional.value, perDay: perDay.value, hours: hours.value, note: note.value });
        }
        catch (e) {
            toast(e.message ?? String(e), true);
        }
        finally {
            go.disabled = false;
        }
    }, { class: 'primary', title: l10n('workbench.ui.your-explicit-act-as-the-account-market-venues', 'Your explicit act as the account: the principal may then place orders on these venues from the market files under this folder, within the bounds, without asking (a live venue is real money)') });
    return h('div', { class: 'st-stack gr-form', 'aria-label': l10n('workbench.ui.market-grant', 'Market grant'), title: l10n('workbench.ui.market-let-a-person-or-an-venues', 'Market: let a person or an agent place orders from the market files (<name>.market.tsx) under a folder of the account\'s files — sim, a venue\'s paper account (alpaca-paper, binance-testnet, tradier-sandbox) or a live one (real money: alpaca, coinbase, kraken, binance, binance-us, tradier) — with the MCP tools trade_order, trade_amend and trade_cancel. Every order and amendment is recorded in its file before it is sent.') }, field(l10n('workbench.ui.principal', 'Principal'), principal), field(l10n('workbench.ui.folder', 'Folder'), folder), h('div', { class: 'gr-field' }, h('span', { class: 'st-hint' }, l10n('workbench.ui.venues', 'Venues')), h('div', { class: 'st-inline' }, venueBoxes.map(([, , l]) => l))), field(l10n('workbench.ui.symbols', 'Symbols'), symbols), field(l10n('workbench.ui.max-quantity', 'Max quantity'), maxQty), field(l10n('workbench.ui.max-notional', 'Max notional'), maxNotional), field(l10n('workbench.ui.orders-a-day', 'Orders a day'), perDay), field(l10n('workbench.ui.for-hours', 'For hours'), hours), field(l10n('workbench.ui.note-2', 'Note'), note), h('div', { class: 'st-inline' }, go));
}
/** The postal grant form (cloud only): who may send mail for the account, and the bounds. */
function postalGrantForm({ onSubmit, toast }) {
    // i18n-ignore: an example of the syntax
    const principal = text('agent:<id> or person:<id>'), perDay = text(l10n('workbench.ui.no-bound', 'No bound')), dailySpend = text(l10n('workbench.ui.no-bound', 'No bound'));
    const countries = text(l10n('workbench.ui.every-country-e-g-us-gb', 'Every country (e.g. US, GB)')), hours = text(l10n('workbench.ui.until-revoked', 'Until revoked')), note = text(l10n('workbench.ui.note-2', 'Note'));
    for (const [input, name] of [[principal, l10n('workbench.ui.principal', 'Principal')], [perDay, l10n('workbench.ui.pieces-a-day', 'Pieces a day')], [dailySpend, l10n('workbench.ui.dollars-a-day', 'Dollars a day')], [countries, l10n('workbench.ui.countries', 'Countries')], [hours, l10n('workbench.ui.for-hours', 'For hours')], [note, l10n('workbench.ui.note-2', 'Note')]])
        input.setAttribute('aria-label', name);
    const go = button(l10n('workbench.ui.make-postal-grant', 'Make postal grant'), async () => {
        go.disabled = true;
        try {
            await onSubmit({ principal: principal.value, perDay: perDay.value, dailySpend: dailySpend.value, countries: countries.value, hours: hours.value, note: note.value });
        }
        catch (e) {
            toast(e.message ?? String(e), true);
        }
        finally {
            go.disabled = false;
        }
    }, { class: 'primary', title: l10n('workbench.ui.your-explicit-act-as-the-account-postal', 'Your explicit act as the account: the principal may then send letters and act on received mail for the account, within the bounds, without asking (each piece costs credits)') });
    return h('div', { class: 'st-stack gr-form', 'aria-label': l10n('workbench.ui.postal-grant', 'Postal grant'), title: l10n('workbench.ui.postal-let-a-person-or-an-agent-send', 'Postal: let a person or an agent send letters for the account (the .letter.tsx files of its cloud files) and forward, scan or shred its received mail. Each piece is recorded before it is sent and paid from the account\'s credits.') }, field(l10n('workbench.ui.principal', 'Principal'), principal), field(l10n('workbench.ui.pieces-a-day', 'Pieces a day'), perDay), field(l10n('workbench.ui.dollars-a-day', 'Dollars a day'), dailySpend), field(l10n('workbench.ui.countries', 'Countries'), countries), field(l10n('workbench.ui.for-hours', 'For hours'), hours), field(l10n('workbench.ui.note-2', 'Note'), note), h('div', { class: 'st-inline' }, go));
}
function grantRows(list, { onRevoke, now = Date.now() }) {
    if (!list.length)
        return h('div', { class: 'st-wait' }, l10n('workbench.ui.no-grants', 'No grants'));
    return h('table', { class: 'st-table selectable' }, h('tbody', {}, list.map(g => h('tr', {}, h('td', {}, h('code', { class: 'st-mono' }, g.id)), h('td', {}, grantSummary(g, now), g.on ? h('span', { class: 'st-hint' }, ` · ${g.on === 'platform' ? l10n('workbench.ui.grant-lives-on-the-platform', 'Lives on the platform') : l10n('workbench.ui.grant-lives-on-this-computer', 'Lives on this computer')}`) : null, g.note ? h('div', { class: 'st-hint' }, g.note) : null), h('td', {}, g.revokedAt ? null : button(l10n('workbench.ui.revoke', 'Revoke'), () => onRevoke(g), { class: 'quiet', title: l10n('workbench.ui.takes-effect-at-the-next-action', 'Takes effect at the next action') }))))));
}
/** This computer's grants (local host). */
function localPart(ctx, redraw, tier) {
    const body = h('div', { class: 'st-stack' }, markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.reading-commandagi-grants-json', 'Reading ~/.commandagi/grants.json…') }));
    const token = ctx.token?.() ?? '';
    // A grant names its world or folder by address; the request names the focused pane's folder (local-host/here.mjs).
    const req = (path, init = {}) => fetch(path, { ...init, headers: { 'x-commandagi-window': token, ...(init.body ? { 'content-type': 'application/json', ...(ctx.folderHeader?.() ?? {}) } : {}) } }).then(async r => { if (!r.ok)
        throw Error(await r.text()); return r.json(); });
    Promise.all([req('/devices/grants?all=1'), req('/agents').then(a => a.confinement ?? null, () => null)]).then(([{ principal, grants }, confinement]) => {
        const deviceForm = grantForm({ cloud: false, confinement, toast: ctx.toast, onSubmit: async f => { const g = await req('/devices/grants', { method: 'POST', body: JSON.stringify(localGrantBody({ ...f, world: ctx.worldAddress?.(f.world) ?? f.world })) }); ctx.toast(l10n('workbench.ui.granted-principal-on-world', 'Granted {principal} on {world}', { principal: g.principal, world: g.world })); redraw(); } });
        const fileForm = filesGrantForm({ toast: ctx.toast, onSubmit: async f => { const g = await req('/devices/grants', { method: 'POST', body: JSON.stringify(filesGrantBody(f, ctx.folder?.()?.address)) }); ctx.toast(l10n('workbench.ui.granted-principal-write-access-to-join', 'Granted {principal} write access to {join}', { principal: g.principal, join: g.files.join(', ') })); redraw(); } });
        const forms = tier
            ? [
                tier('grants-local-device', l10n('workbench.ui.world-grant', 'World grant'), null, deviceForm, { open: true, hint: l10n('workbench.ui.grants-on-this-computer-s-units', 'Grants on this computer\'s units (~/.commandagi/grants.json). This page acts as {principal}; agents connect over MCP as agent:<name> (settings → agent / mcp).', { principal }) }),
                tier('grants-local-files', l10n('workbench.ui.files-grant', 'Files grant'), null, fileForm, { open: true, hint: l10n('workbench.ui.files-let-a-person-or-an-folder', 'Files: let a person or an agent write files under paths of the focused pane\'s folder (the sources a graph is defined over) with the MCP tool write_file. Nothing is written outside them.') }),
            ]
            : [deviceForm, fileForm];
        body.replaceChildren(
            h('div', { title: l10n('workbench.ui.grants-on-this-computer-s-units', 'Grants on this computer\'s units (~/.commandagi/grants.json). This page acts as {principal}; agents connect over MCP as agent:<name> (settings → agent / mcp).', { principal }) }, confinementLine(confinement)),
            grantRows(grants, { onRevoke: g => req(g.on === 'platform' ? `/platform/v1/standing-grants/${g.id}` : `/devices/grants/${g.id}`, { method: 'DELETE' }).then(() => { ctx.toast(l10n('workbench.ui.revoked-id', 'Revoked {id}', { id: g.id })); redraw(); }, e => ctx.toast(e.message, true)) }),
            ...forms);
    }, e => body.replaceChildren(h('p', { class: 'st-hint st-bad' }, e.message)));
    return body;
}
/** The account's grants and machines (api worker). */
function cloudPart(ctx, redraw, tier) {
    const body = h('div', { class: 'st-stack' });
    const t = cloudTransport({ host: ctx.host, token: ctx.token?.() ?? '' });
    body.append(h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-your-account', 'Asking your account…')));
    const parts = [];
    let cursor = null, total = null, walking = false;
    // A PAGE AT A TIME: each account shown costs two calls (its grants and its machines), and an operator account owns
    // thousands of them.
    const more = () => cursor ? button(l10n('workbench.ui.show-more-count', 'Show more ({count})', { count: Math.max(1, (total ?? parts.length + 1) - parts.length) }), step, { class: 'quiet' }) : null;
    const paint = () => body.replaceChildren(...[...(parts.length ? parts : [h('div', { class: 'st-wait' }, l10n('workbench.ui.no-accounts', 'No accounts'))]), more()].filter(Boolean));
    const step = async () => {
        if (walking) return;
        walking = true;
        const page = await call(t, `/accounts?limit=50${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`).catch(e => { walking = false; throw e; });
        if (page.total !== undefined) total = page.total;
        for (const a of page.accounts) {
            const [grants, hosts] = await Promise.all([call(t, `/accounts/${encodeURIComponent(a.id)}/standing-grants`).then(x => x.grants), call(t, `/accounts/${encodeURIComponent(a.id)}/hosts`).then(x => x.hosts, () => [])]);
            const machines = hosts.length ? h('table', { class: 'st-table selectable' }, h('tbody', {}, hosts.map(m => {
                const world = text('world', m.unit?.world ?? ''), uid = text('unit', m.unit?.uid ?? '');
                const place = button(m.unit ? l10n('workbench.ui.move', 'Move') : l10n('workbench.ui.place', 'Place'), () => call(t, `/embodiments/${encodeURIComponent(m.id)}/unit`, { method: 'PUT', body: JSON.stringify({ world: world.value.trim(), unit: uid.value.trim() }) }).then(() => { ctx.toast(l10n('workbench.ui.name-is-value-value2', '{name} is {value}/{value2}', { name: m.name, value: world.value, value2: uid.value })); redraw(); }, e => ctx.toast(e.message, true)), { title: l10n('workbench.ui.your-explicit-act-this-machine-becomes', 'Your explicit act: this machine becomes that unit of that world, which grants can then cover') });
                return h('tr', {}, h('td', {}, m.name, h('div', { class: 'st-hint' }, `${m.kind} · ${m.link}`)), h('td', {}, m.unit ? h('code', { class: 'st-mono' }, `${m.unit.world}/${m.unit.uid}`) : h('span', { class: 'st-hint' }, l10n('workbench.ui.not-a-unit-no-grant-covers', 'Not a unit: no grant covers it'))), h('td', {}, h('div', { class: 'st-inline' }, world, uid, place)));
            }))) : h('div', { class: 'st-wait' }, l10n('workbench.ui.no-machines-or-computers-on-this', 'No machines or computers on this account'));
            const gForm = grantForm({ cloud: true, toast: ctx.toast, onSubmit: async f => { const { grant } = await call(t, `/accounts/${encodeURIComponent(a.id)}/standing-grants`, { method: 'POST', body: JSON.stringify(cloudGrantBody({ ...f, world: ctx.worldAddress?.(f.world) ?? f.world })) }); ctx.toast(l10n('workbench.ui.granted-principal-on-world', 'Granted {principal} on {world}', { principal: grant.principal, world: grant.world })); redraw(); } });
            const mForm = marketGrantForm({ toast: ctx.toast, onSubmit: async f => { const { grant } = await call(t, `/accounts/${encodeURIComponent(a.id)}/standing-grants`, { method: 'POST', body: JSON.stringify(marketGrantBody(f, `cloud://home/${String(a.id).replace(/^acct:(user|org):/, '').replace(/^(org|user):/, '')}`)) }); ctx.toast(l10n('workbench.ui.granted-principal-orders-on-venues', 'Granted {principal} orders on {venues}', { principal: grant.principal, venues: grant.market.venues.join(', ') })); redraw(); } });
            const pForm = postalGrantForm({ toast: ctx.toast, onSubmit: async f => { const { grant } = await call(t, `/accounts/${encodeURIComponent(a.id)}/standing-grants`, { method: 'POST', body: JSON.stringify(postalGrantBody(f)) }); ctx.toast(l10n('workbench.ui.granted-principal-postal-mail', 'Granted {principal} postal mail', { principal: grant.principal })); redraw(); } });
            const accountChildren = [
                machines,
                grantRows(grants, { onRevoke: g => call(t, `/standing-grants/${encodeURIComponent(g.id)}`, { method: 'DELETE' }).then(() => { ctx.toast(l10n('workbench.ui.revoked-id', 'Revoked {id}', { id: g.id })); redraw(); }, e => ctx.toast(e.message, true)) }),
                ...(tier ? [
                    tier(`grants-${a.id}-device`, l10n('workbench.ui.world-grant', 'World grant'), null, gForm, { open: true }),
                    tier(`grants-${a.id}-market`, l10n('workbench.ui.market-grant', 'Market grant'), null, mForm, { open: true }),
                    tier(`grants-${a.id}-postal`, l10n('workbench.ui.postal-grant', 'Postal grant'), null, pForm, { open: true }),
                ] : [gForm, mForm, pForm]),
            ];
            parts.push(tier
                ? tier(`grants-acct-${a.id}`, a.name ?? a.id, grants.length ? String(grants.length) : null, accountChildren, { open: true, hint: l10n('workbench.ui.grants-your-accounts-made-an-organisation', 'Grants your accounts made (an organisation\'s too, when you own it). Rentals appear here as grants over the rentals world, made when you rent and revoked when the rental ends.') })
                : h('div', { class: 'st-stack' }, h('h3', { class: 'pane-title' }, `${a.name ?? a.id} · ${a.id}`), ...accountChildren));
        }
        cursor = page.nextCursor ?? null;
        walking = false;
        paint();
    };
    step().catch(e => body.replaceChildren(h('p', { class: 'st-hint st-bad' }, e.status === 401 || /not signed in|unauthori[sz]ed/i.test(e.message) ? ctx.host ? l10n('workbench.ui.this-host-is-not-signed-in', 'This host is not signed in to a CommandAGI account: sign in from the account app (or set COMMANDAGI_API_KEY), then your account\'s grants show here.') : l10n('workbench.ui.log-in-to-your-commandagi-account', 'Log in to your CommandAGI account, then your account\'s grants show here.') : e.message)));
    return body;
}
/** settings → grants: `ctx` is the settings context ({ host, token(), toast }). */
export function grantsView(ctx, redraw, { section, row, tier }) {
    const scopeHint = l10n('workbench.ui.authority-a-person-or-an-agent-gives', 'Authority a person or an agent gives a person or an agent over units, with bounds. A holder acts in realtime without asking; every action is recorded with its principal first. Grants are made here, with `commandagi grant`, through your account, or by an agent with the MCP tool grant; each names who made it, and you revoke any of them here.');
    return section(l10n('workbench.ui.grants', 'Grants'),
        ctx.host ? row(l10n('workbench.ui.this-computer', 'This computer'), scopeHint, localPart(ctx, redraw, tier), { stacked: true }) : row(l10n('workbench.ui.this-computer', 'This computer'), l10n('workbench.ui.this-page-has-no-local-host', 'This page has no local host, so there are no local grants here (they live in ~/.commandagi/grants.json on the computer that drives the units).'), null),
        row(l10n('workbench.ui.your-account', 'Your account'), scopeHint, cloudPart(ctx, redraw, tier), { stacked: true }));
}
