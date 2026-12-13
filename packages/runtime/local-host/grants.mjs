/**
 * Standing grants (docs/devices.md § autonomy): the authority a principal — a person or an agent — holds to open,
 * arm, run and send on the units of a physical world without per-action confirmation, and the credentials that prove
 * who a principal is.
 *
 *   ~/.commandagi/grants.json   (mode 0600; no secrets)
 *   { "grants": [ { "id": "g-…", "principal": "agent:claude", "grantedBy": "account:jacob", "created": ISO,
 *                   "world": "local://<host>/home/lab/worlds/shop/world.tsx", "units": ["cnc-1"]?, "channels": ["gcode"]?, "verbs": ["open","arm","run","send"]?,
 *                   "expires": ISO?, "note": "…"? },
 *                 { "id": "g-…", "principal": "agent:claude", "grantedBy": "account:jacob", "created": ISO,
 *                   "folder": "local://<host>/home/parts-lab", "files": ["graphs", "data/parts.csv"], "expires": ISO? },
 *                 { "id": "g-…", "principal": "agent:claude", "grantedBy": "account:jacob", "created": ISO,
 *                   "folder": "local://<host>/home/parts-lab", "apps": ["mail"], "perDay": 20?, "expires": ISO? },
 *                 { "id": "g-…", "principal": "agent:trader", "grantedBy": "account:jacob", "created": ISO,
 *                   "folder": "local://<host>/home/desk", "venues": ["sim", "alpaca-paper"], "symbols": ["AAPL"]?, "maxQty": 10?,
 *                   "maxNotional": 5000?, "perDay": 20?, "expires": ISO? },
 *                 { "id": "g-…", "principal": "agent:claude", "grantedBy": "account:jacob", "created": ISO,
 *                   "folder": "local://<host>/home/exocortex", "code": ["python"], "secrets": ["NAME"]?, "expires": ISO? } ] }
 *
 * A grant names what it covers by absolute address (docs/addresses.md § grants): a world file (its units and channels
 * — what a principal may open, arm, run and send), or a folder. A files grant names a folder and `files` in it: path
 * prefixes, relative to that folder, under which the principal may write files (`write_file`, e.g. the sources a graph
 * is defined over). The principal writes nothing outside them. An outreach grant names a folder and `apps`: connected
 * apps (connector ids) through which the principal may send messages to people for the outreach campaigns in that
 * folder (docs/outreach.md), at most `perDay` a day when given. A market grant (an external-order grant) names a folder
 * and `venues` (`sim`, `alpaca-paper`, `coinbase`, `ibkr` …: packages/domain/world/venues.js). On those venues the
 * principal may place orders from the market files in that folder
 * (docs/formats.md § orders), bounded by `symbols`, `maxQty`, `maxNotional` and `perDay` when given. A shipping grant
 * names a folder and `carriers` (shipping providers: `usps`, `ups`, `fedex`, `dhl-express`, `easypost`): the principal
 * may buy labels and pickups for the shipments recorded in that folder (docs/shipping.md), at most `maxCost` in
 * `currency` a label and `perDay` labels a day when given; a void only gives money back, so any of its grants naming
 * the provider covers it. A code grant names a folder and `code` (`python`): the principal may have this host run
 * the programs in that folder with the folder's own environment (docs/code-sandbox.md § a host code part), given only
 * the secrets the grant names. This host
 * simulates sim orders, and they still need a grant. To cancel a resting order is safing: any unexpired market grant
 * that names the venue covers it (authorizeCancel).
 *
 * Any verified principal writes the file: a person (`commandagi grant add|revoke`, the grant form at the page) or an
 * agent (the MCP tool `grant`, for itself or for another principal). A person is not privileged over an agent (owner
 * decision 2026-10-31): authority is the verified principal, its account and its grants. Each grant records who made
 * it (`grantedBy`: an account, or the principal that made it) and, for a grant an agent made under an account
 * credential, `account`: the account it acted for. The write of the grant is its record, and it takes effect only once
 * written. The account revokes any grant. Absent `units` / `channels` / `verbs`
 * mean every unit of the world, every channel of those units, every verb. Safing verbs (stop, disarm, close) are
 * always allowed to any principal that holds any unexpired grant on the unit.
 *
 * A principal is PROVEN, not named. Two kinds of credential:
 *
 *   host credential     `cagp_<43 chars>`: this host issues it when an account grants a principal that has none
 *                       (or on `commandagi grant token`). The account sees it once; this host keeps only its hash.
 *                       A rotation replaces the hash; forgetting it removes the hash.
 *   account credential  `cagc.<payload>.<signature>`: an account's own statement that an agent acts for it —
 *                       payload { sub: principal, iss: account, exp: unix seconds, aud?: host id, via?: host id,
 *                       registeredBy?: person } (via and registeredBy: exchanged for a host credential that host
 *                       registered, its agents named agent:<name>@<that host>), signed Ed25519 with
 *                       the account's key. This host honours it only for an account whose public key an owner trusted
 *                       here, only until `exp`, only when `aud` (if any) is this host, and only for grants that
 *                       account made (`grantedBy` = `iss`). This is how agents running in the cloud authenticate.
 *
 *   ~/.commandagi/principals.json   (mode 0600; hashes and public keys, never a credential)
 *   { "principals": [ { "principal": "agent:claude", "hash": "sha256:<hex>", "issuedBy": "account:jacob", "issued": ISO } ],
 *     "accounts":   [ { "account": "acct:user:<id>", "publicKey": "<base64url SPKI DER>", "added": ISO } ],
 *     "revoked":    [ { "hash": "sha256:<hex of the cagc. credential>", "account": "acct:user:<id>", "revoked": ISO } ]? }
 *
 * Every change to both files is a read-modify-write against the version read (./versions.mjs updateJsonFile).
 *
 * The verified identity is { principal, account, via: 'host' | 'account', host?, registeredBy? }; control, MCP and the
 * HTTP control routes record `by` (and `via`, `registeredBy`) from it, never from what a caller says it is.
 */
import { readFile, appendFile } from 'node:fs/promises';
import { marketBoundsRefusal } from '../../domain/world/orders.js';
import { shippingBoundsRefusal } from '../../domain/world/shipping.js';
import { VENUES } from '../../domain/world/venues.js';
import { updateJsonFile } from './versions.mjs';
import { randomBytes, createHash, timingSafeEqual, generateKeyPairSync, createPublicKey, createPrivateKey, sign, verify } from 'node:crypto';
import path from 'node:path';
import { parseAddress, address, within } from '../../domain/world/addresses.js';
import { VERBS, SAFING, PRINCIPAL, ACCOUNT, GRANT_ID, isFilePrefix, validateGrantScope } from '../../domain/world/grants.js';
/** What one grant may cover and the account pattern are the domain's validators (../../domain/world/grants.js), shared with proposals. */
export { VERBS, SAFING, PRINCIPAL, ACCOUNT, isFilePrefix };
/** Safing commands are allowed as `stop`, whatever their route (../../domain/world/safing.js). */
export { isSafingCommand, safingRefusal } from '../../domain/world/safing.js';
const HOST_CREDENTIAL = /^cagp_[A-Za-z0-9_-]{43}$/;
const ACCOUNT_CREDENTIAL = /^cagc\.([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{1,200})$/;
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const refuse = message => Object.assign(Error(message), { status: 403, safety: true });
const unauthenticated = message => Object.assign(Error(message), { status: 401 });
export const grantsPath = userDir => path.join(userDir, 'grants.json');
/** The host's record of who did what to it (server.mjs writes each call there): a grant's making and its revoking too. */
export const actsPath = userDir => path.join(userDir, 'host-calls.jsonl');
/**
 * Record one act on a grant, by the principal that did it (AGENTS.md: each act is recorded with its principal). Every
 * door goes through here (the CLI, the page's /devices/grants, the relay, a thread's close and the host's start), so a
 * revocation is never silent; a grant's making also names its maker in its own `grantedBy`.
 */
async function recordGrantAct(file, act, by, grant) {
    if (!by)
        throw Error(`a grant's ${act} names the principal that does it`);
    await appendFile(actsPath(path.dirname(file)), JSON.stringify({ t: new Date().toISOString(), by, act, grant: grant.id, principal: grant.principal, ...(grant.thread ? { thread: grant.thread } : {}) }) + '\n', { mode: 0o600 });
}
export const credentialsPath = userDir => path.join(userDir, 'principals.json');
export function validateGrant(g) {
    if (!g || typeof g !== 'object')
        throw Error('a grant must be an object');
    if (!/^g-[a-z0-9]{6,32}$/.test(g.id ?? ''))
        throw Error(`invalid grant id ${g.id}`);
    if (!PRINCIPAL.test(g.principal ?? ''))
        throw Error(`grant ${g.id}: principal must be agent:<name>, person:<name>, contract:<registry program id> or script:<path>.script.tsx`);
    if (!ACCOUNT.test(g.grantedBy ?? '') && !PRINCIPAL.test(g.grantedBy ?? ''))
        throw Error(`grant ${g.id}: grantedBy must name the account or the principal that made it`);
    if (g.account !== undefined && !ACCOUNT.test(g.account))
        throw Error(`grant ${g.id}: account must name the account its maker acted for`);
    if (!time(g.created))
        throw Error(`grant ${g.id}: created must be an ISO time`);
    validateGrantScope(g, `grant ${g.id}`);
    if (g.secrets !== undefined && (!Array.isArray(g.secrets) || !g.secrets.every(k => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)))) throw Error('grant secrets must be environment names');
    if (g.expires !== undefined && !time(g.expires))
        throw Error(`grant ${g.id}: expires must be an ISO time`);
    if (g.thread !== undefined && (typeof g.thread !== 'string' || !g.thread))
        throw Error(`grant ${g.id}: thread must be the address of a run`);
    return g;
}
export function validateGrants(doc) {
    if (!doc || !Array.isArray(doc.grants))
        throw Error('grants.json must be { "grants": [...] }');
    const ids = new Set();
    for (const g of doc.grants) {
        validateGrant(g);
        if (ids.has(g.id))
            throw Error(`duplicate grant ${g.id}`);
        ids.add(g.id);
    }
    return doc;
}
/**
 * A grants file's entries, parted: the grants, and each entry that is not one with why. A grant only ever allows, so an
 * entry that is not one grants nothing and the others stand. One such entry (a grant to `monitor:<folder>`, made
 * before monitors became scripts) once made the whole file unread: no grant on that host was honoured, and its ended
 * thread grants were never revoked (2026-11-21). The entry is kept as it is in the file: only its maker changes it.
 */
export function partGrants(doc) {
    if (!doc || !Array.isArray(doc.grants))
        throw Error('grants.json must be { "grants": [...] }');
    const grants = [], invalid = [], ids = new Set();
    for (const g of doc.grants) {
        try {
            validateGrant(g);
            if (ids.has(g.id))
                throw Error(`duplicate grant ${g.id}`);
            ids.add(g.id);
            grants.push(g);
        }
        catch (e) {
            invalid.push({ entry: g, why: e.message });
        }
    }
    return { grants, invalid };
}
const told = new Set();
/** Each entry that grants nothing, said once a process: which and why, and that its maker makes it again */
function tell(file, invalid) {
    for (const { entry, why } of invalid) {
        const key = `${file}\0${entry?.id ?? JSON.stringify(entry)}`;
        if (told.has(key))
            continue;
        told.add(key);
        console.warn(`[grants] ${file}: an entry grants nothing (${why}); the other grants stand, and it is kept as it is until its maker makes it again`);
    }
}
async function readJsonFile(file, validate, empty, what) {
    let text;
    try {
        text = await readFile(file, 'utf8');
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return empty;
        throw e;
    }
    try {
        return validate(JSON.parse(text));
    }
    catch (e) {
        throw Object.assign(Error(`${file} is not valid (${e.message}); no ${what} is honoured until it is fixed`), { status: 403 });
    }
}
/** The grants on this computer. A missing file is no grants. A file that is not a grants document is refused whole; in
 * one that is, an entry that is not a grant grants nothing and is said (partGrants). */
export async function readGrants(file) {
    const { grants, invalid } = await readJsonFile(file, partGrants, { grants: [], invalid: [] }, 'grant');
    tell(file, invalid);
    return grants;
}
const live = (g, now) => !g.expires || Date.parse(g.expires) > now;
const underPrefix = (rel, prefix) => prefix === '.' || rel === prefix.replace(/\/$/, '') || rel.startsWith(prefix.replace(/\/$/, '') + '/');
/** The path of `a` inside folder `f` ('' for the folder itself), or null when `a` is not in it. */
export const relIn = (a, f) => { try {
    if (!within(a, f))
        return null;
    const p = parseAddress(a).path, r = parseAddress(f).path;
    return r ? p.slice(r.length).replace(/^\//, '') : p;
}
catch {
    return null;
} };
/**
 * Whether grant `g` counts for a caller whose credential acts for `account` (null: a host credential, every grant
 * counts): one that account made, or one a principal made while acting for it.
 */
export const madeFor = (g, account) => !account || g.grantedBy === account || g.account === account;
/**
 * The files grant that lets `principal` write the file at address `target` now, or a refusal (status 403): one naming
 * a folder that holds it, with a prefix covering its path there. `account` limits the grants that count to the ones
 * that account made, as for units.
 */
export function authorizeWrite(grants, { principal, account = null, target, now = Date.now() }) {
    const g = grants.find(g => g.files && g.principal === principal && madeFor(g, account) && live(g, now) && (rel => rel !== null && g.files.some(f => underPrefix(rel, f)))(relIn(target, g.folder)));
    if (g)
        return g;
    const { drive, path: p } = parseAddress(target), dir = address(drive, p.split('/').slice(0, -1).join('/'));
    throw refuse(`${principal} holds no grant${account ? ` from ${account}` : ''} to write ${target}; a principal grants it with \`commandagi grant add --principal ${principal} --folder ${dir} --file ${p.split('/').pop()}\``);
}
/**
 * The outreach grant that lets `principal` send through connected app `app` for a campaign at `at` (its folder's address) now, or a
 * refusal (403). `sentToday(grant)` is how many messages this grant already covers in the last 24 hours (the caller
 * counts them from its records); `perDay` on the grant bounds it.
 */
export function authorizeOutreach(grants, { principal, account = null, at, app, now = Date.now(), sentToday = () => 0 }) {
    const mine = grants.filter(g => g.apps && g.principal === principal && madeFor(g, account) && live(g, now) && relIn(at, g.folder) !== null && g.apps.includes(app));
    if (!mine.length)
        throw refuse(`${principal} holds no outreach grant${account ? ` from ${account}` : ''} for ${app} in ${at}; a principal grants it with \`commandagi grant add --principal ${principal} --folder ${at} --outreach ${app}\``);
    const open = mine.find(g => g.perDay === undefined || sentToday(g) < g.perDay);
    if (!open)
        throw refuse(`${principal} has reached its outreach bound (${mine[0].perDay} a day through ${app}); the bound resets as messages age past 24 hours`);
    return open;
}
/**
 * The code grant that lets `principal` run a program in `runtime` at address `script` with the folder's own environment
 * (./host-code.mjs), or a refusal (403). Every address in `within` (the document, the files it reads and writes) must be
 * in the grant's folder too, and every secret in `secrets` must be one the grant names.
 */
export function authorizeCode(grants, { principal, account = null, script, runtime, within: inside = [], secrets = [], now = Date.now() }) {
    const covers = g => g.code?.includes(runtime) && g.principal === principal && madeFor(g, account) && live(g, now) && [script, ...inside].every(a => relIn(a, g.folder) !== null);
    const g = grants.find(g => covers(g) && secrets.every(k => g.secrets?.includes(k))) ?? null;
    if (g)
        return g;
    const { drive, path: p } = parseAddress(script), dir = address(drive, p.split('/').slice(0, -1).join('/'));
    const near = grants.find(covers);
    if (near)
        throw refuse(`${principal}'s code grant ${near.id} does not name the secrets ${secrets.filter(k => !near.secrets?.includes(k)).join(', ')} that ${script} declares; a principal grants them with \`--secret <NAME>\``);
    throw refuse(`${principal} holds no code grant${account ? ` from ${account}` : ''} to run ${script} with its folder's ${runtime}; a principal grants it with \`commandagi grant add --principal ${principal} --folder ${dir} --code ${runtime}\``);
}
/**
 * Whether grant `g` may authorize an act on `venue`: a grant for a platform venue is the platform's (`on: 'platform'`,
 * read from its API by ./market.mjs), and one in this host's file never authorizes it (owner decision 2026-11-02).
 */
const heldHere = (g, venue) => !VENUES[venue]?.integration || g.on === 'platform';
/**
 * The market grant that lets `principal` place this order on `venue` from the market file at `at` (an address, or the
 * file's addresses: its own and, in a folder this host syncs with the cloud, its cloud address) now, or a refusal
 * (403) naming the bound it would pass: a symbol outside `symbols`, a quantity over `maxQty`, a notional over
 * `maxNotional` (under such a bound, it refuses an order whose notional cannot be known — a market order on a file
 * with no price), or more than `perDay` orders in 24 hours (`placedToday(grant)`, counted by the caller from its records).
 */
export function authorizeOrder(grants, { principal, account = null, at: ats, venue, sym, qty, notional = null, now = Date.now(), placedToday = () => 0 }) {
    const all = [ats].flat(), at = all[0];
    const mine = grants.filter(g => g.venues && g.principal === principal && madeFor(g, account) && live(g, now) && all.some(a => relIn(a, g.folder) !== null) && g.venues.includes(venue) && heldHere(g, venue));
    if (!mine.length)
        throw refuse(`${principal} holds no market grant${account ? ` from ${account}` : ''} for ${venue} for ${at}; a principal grants it with \`commandagi grant add --principal ${principal} --folder <a folder holding it> --market ${venue}\``);
    const why = [];
    for (const g of mine) {
        const no = marketBoundsRefusal(g, { sym, qty, notional, placedToday: g.perDay !== undefined ? placedToday(g) : 0 });
        if (no) { why.push(no); continue; }
        return g;
    }
    throw refuse(`${principal}'s market grant does not cover this order: ${[...new Set(why)].join('; ')}`);
}
/**
 * The market grant that lets `principal` cancel a resting order on `venue`, or a refusal (403). A cancel only makes an
 * account safer, so it is a safing action: ANY unexpired market grant of the principal that names the venue covers it —
 * whatever its folder, symbols, quantity, notional or orders a day (AGENTS.md: safing is always allowed to any principal
 * with any grant on the unit; here the unit is the venue account).
 */
export function authorizeCancel(grants, { principal, account = null, venue, now = Date.now() }) {
    const g = grants.find(g => g.venues && g.principal === principal && madeFor(g, account) && live(g, now) && g.venues.includes(venue) && heldHere(g, venue));
    if (g)
        return g;
    throw refuse(`${principal} holds no market grant${account ? ` from ${account}` : ''} on ${venue}; a cancel needs any unexpired one naming the venue (any folder, any bounds)`);
}
/**
 * The shipping grant that lets `principal` do `op` (buy | pickup | void) through `provider` for a shipment recorded in
 * the folder at `at` now, or a refusal (403) naming the bound it would pass: a provider the grant does not name, a cost
 * over `maxCost` (or not known before it is sent, under such a bound), or more than `perDay` labels in 24 hours
 * (`boughtToday(grant)`, counted by the caller from the shipments' records). A void is safing: any live shipping grant
 * of the principal naming the provider covers it, whatever its folder.
 */
export function authorizeShipping(grants, { principal, account = null, at, op, provider, cost = null, now = Date.now(), boughtToday = () => 0 }) {
    const mine = grants.filter(g => g.carriers && g.principal === principal && madeFor(g, account) && live(g, now) && (op === 'void' || relIn(at, g.folder) !== null));
    if (!mine.length)
        throw refuse(`${principal} holds no shipping grant${account ? ` from ${account}` : ''} for ${at}; a principal grants it with \`commandagi grant add --principal ${principal} --folder ${at} --ship ${provider}\``);
    const why = [];
    for (const g of mine) {
        const no = shippingBoundsRefusal(g, { op, provider, cost, boughtToday: g.perDay !== undefined ? boughtToday(g) : 0 });
        if (no) { why.push(no); continue; }
        return g;
    }
    throw refuse(`${principal}'s shipping grant does not cover this ${op}: ${[...new Set(why)].join('; ')}`);
}
/**
 * Whether `principal` holds any grant in force here that `account` made (any grant when `account` is null): a unit, a
 * files, an outreach or a market grant. What a principal reaching this host through the relay needs to read it at all
 * (relay.mjs), besides being this host's own account's person.
 */
export const holdsGrant = (grants, { principal, account = null, now = Date.now() }) => grants.some(g => g.principal === principal && madeFor(g, account) && live(g, now));
const coversUnit = (g, world, unit) => g.world === world && (!g.units || g.units.includes(unit));
/**
 * The grant that lets `principal` do `verb` on world/unit/channel now, or a refusal (status 403) that says what is
 * missing. Safing verbs need any live grant on the unit. `account` (an account credential's issuer) limits the grants
 * that count to the ones that account made.
 */
export function authorize(grants, { principal, account = null, world, unit, channel, verb, now = Date.now() }) {
    const own = g => g.principal === principal && madeFor(g, account);
    const mine = grants.filter(g => own(g) && live(g, now) && coversUnit(g, world, unit));
    const whose = account ? ` from ${account}` : '';
    if (SAFING.includes(verb)) {
        if (mine.length)
            return mine[0];
        throw refuse(`${principal} holds no grant${whose} on ${world}#${unit}`);
    }
    if (!VERBS.includes(verb))
        throw refuse(`unknown verb ${verb}`);
    const g = mine.find(g => (!g.channels || g.channels.includes(channel)) && (!g.verbs || g.verbs.includes(verb)));
    if (g)
        return g;
    const expired = grants.some(g => own(g) && coversUnit(g, world, unit) && !live(g, now));
    throw refuse(`${principal} holds no ${expired ? 'unexpired ' : ''}grant${whose} to ${verb} ${world}#${unit}.${channel}; a principal grants it with \`commandagi grant add --principal ${principal} --world ${world} --unit ${unit}\``);
}
/**
 * Change grants.json by `fn(grants) → grants`, applied to the file as it is at write time (versions.mjs
 * updateJsonFile). So two owners' acts at once (two CLIs, the desktop app) never drop each other's grant.
 */
async function changeGrants(file, fn) {
    await readGrants(file); // a file that is not a grants document is refused whole, never rewritten
    await updateJsonFile(file, value => {
        const { grants: held, invalid } = Object.keys(value ?? {}).length ? partGrants(value) : { grants: [], invalid: [] };
        const grants = fn(held);
        if (grants === undefined)
            return undefined;
        validateGrants({ grants });
        // an entry that is not a grant goes back as it was: this act is not its maker's
        return { grants: [...grants, ...invalid.map(x => x.entry)] };
    }, { mode: 0o600 });
}
/**
 * Add one grant, made by `grantedBy` (an account, or the verified principal that made it; `account`: the account that
 * principal acted for, when it has one). Returns it. When the principal had no host credential and `issue` is set,
 * this issues one now and returns it once as `credential` (it is never written anywhere except as a hash).
 */
export async function addGrant(file, { principal, grantedBy, account, world, units, channels, verbs, secrets, folder, files, code, apps, venues, symbols, maxQty, maxNotional, carriers, maxCost, currency, perDay, expires, note, thread, issue = true, now = new Date() }, { platform = null } = {}) {
    // A grant lives where the venue it governs lives (./platform-grants.mjs): the venues this host runs are granted in its
    // file, a platform venue on the platform, through its API. A market grant naming both kinds makes one of each.
    const { runsOnPlatform, hostPlatform, platformPrincipalOf, makePlatformMarketGrant } = await import('./platform-grants.mjs');
    const remote = (venues ?? []).filter(runsOnPlatform), here = (venues ?? []).filter(v => !runsOnPlatform(v));
    let onPlatform = null;
    if (remote.length) {
        if (!PRINCIPAL.test(principal ?? ''))
            throw Error(`principal must be agent:<name> or person:<name>: ${principal}`);
        const link = platform ? await platform() : await hostPlatform({ userDir: path.dirname(file) });
        const named = platformPrincipalOf(principal, link);
        if (!named)
            throw Object.assign(Error(`the platform knows no principal ${principal} of this account: a platform venue's grant names the signed-in person or an agent of this host`), { status: 422 });
        onPlatform = await makePlatformMarketGrant(link.send, { principal: named, hostPrincipal: principal, folder, venues: remote, symbols, maxQty, maxNotional, perDay, expires, note });
    }
    let g = null;
    if (!venues?.length || here.length) {
        const scope = here.length ? { folder, venues: here, ...(symbols?.length ? { symbols } : {}), ...(maxQty ? { maxQty } : {}), ...(maxNotional ? { maxNotional } : {}), ...(perDay ? { perDay } : {}) } : carriers?.length ? { folder, carriers, ...(maxCost ? { maxCost, currency } : {}), ...(perDay ? { perDay } : {}) } : apps?.length ? { folder, apps, ...(perDay ? { perDay } : {}) } : code?.length ? { folder, code } : files?.length ? { folder, files } : { world, ...(units?.length ? { units } : {}), ...(channels?.length ? { channels } : {}), ...(verbs?.length ? { verbs } : {}) };
        g = validateGrant({ id: `g-${randomBytes(6).toString('hex')}`, principal, grantedBy, ...(account ? { account } : {}), created: now.toISOString(), ...scope, ...(secrets?.length ? { secrets } : {}), ...(expires ? { expires } : {}), ...(thread ? { thread: String(thread) } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) });
        await changeGrants(file, grants => [...grants, g]);
        await recordGrantAct(file, 'grant.add', grantedBy, g);
    }
    const made = g ? { ...g, ...(onPlatform ? { platform: onPlatform } : {}) } : onPlatform;
    // A script never signs in: the platform's call names it (docs/scripts.md § authority and grants); it gets no credential.
    if (!issue || principal.startsWith('script:'))
        return made;
    const creds = credentialsPath(path.dirname(file));
    const has = (await readCredentials(creds)).principals.some(p => p.principal === principal);
    return has ? made : { ...made, credential: await issueCredential(creds, { principal, issuedBy: grantedBy, now }) };
}
/**
 * A thread's grants name the thread (`thread`: its run's folder address) so that any close path, and a host that started
 * again, finds them by the thread, not by a list in memory. Revoke every grant of the thread. → how many.
 */
export async function revokeThreadGrants(file, address, by) {
    let gone = [];
    await changeGrants(file, grants => { gone = grants.filter(g => g.thread === address); return gone.length ? grants.filter(g => g.thread !== address) : undefined; });
    for (const g of gone)
        await recordGrantAct(file, 'grant.revoke', by, g);
    return gone.length;
}
/** The thread addresses that hold grants now. */
export const threadsWithGrants = async file => [...new Set((await readGrants(file)).map(g => g.thread).filter(Boolean))];
/** A principal's explicit act (the CLI, the page, the relay): revoke one grant by id, recorded with `by`. Returns
 * whether it existed. */
export async function revokeGrant(file, id, { by } = {}) {
    if (!by)
        throw Error(`revoking grant ${id} names the principal that revokes it`);
    let found = null;
    await changeGrants(file, grants => { found = grants.find(g => g.id === id) ?? null; return found ? grants.filter(g => g.id !== id) : undefined; });
    if (found)
        await recordGrantAct(file, 'grant.revoke', by, found);
    return !!found;
}
// ── credentials ──────────────────────────────────────────────────────────────────────────────────────────────────
const b64 = buf => Buffer.from(buf).toString('base64url');
const hashOf = token => 'sha256:' + createHash('sha256').update(token).digest('hex');
export function validateCredentials(doc) {
    if (!doc || !Array.isArray(doc.principals) || !Array.isArray(doc.accounts))
        throw Error('principals.json must be { "principals": [...], "accounts": [...] }');
    const seen = new Set();
    for (const p of doc.principals) {
        if (!PRINCIPAL.test(p?.principal ?? '') || !/^sha256:[0-9a-f]{64}$/.test(p.hash ?? '') || !(ACCOUNT.test(p.issuedBy ?? '') || PRINCIPAL.test(p.issuedBy ?? '')) || !time(p.issued))
            throw Error(`a principal entry needs principal, hash (sha256:…), issuedBy and issued`);
        if (seen.has(p.principal))
            throw Error(`duplicate principal ${p.principal}`);
        seen.add(p.principal);
    }
    for (const a of doc.accounts) {
        if (!ACCOUNT.test(a?.account ?? '') || typeof a.publicKey !== 'string' || !time(a.added))
            throw Error('an account entry needs account, publicKey and added');
        publicKeyOf(a.publicKey);
    }
    if (doc.revoked !== undefined && (!Array.isArray(doc.revoked) || !doc.revoked.every(r => /^sha256:[0-9a-f]{64}$/.test(r?.hash ?? '') && time(r.revoked))))
        throw Error('revoked is a list of { hash: sha256:…, revoked: ISO }');
    return doc;
}
/** The credentials file: host credential hashes and trusted account keys. A malformed file honours none. */
export async function readCredentials(file) {
    return readJsonFile(file, validateCredentials, { principals: [], accounts: [] }, 'credential');
}
/** An account's public key (base64url SPKI DER, or PEM) as a KeyObject; throws when it is not an Ed25519 key. */
export function publicKeyOf(text) {
    const key = /BEGIN PUBLIC KEY/.test(text) ? createPublicKey(text) : createPublicKey({ key: Buffer.from(text, 'base64url'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519')
        throw Error('an account key is an Ed25519 public key');
    return key;
}
/**
 * Change principals.json by `fn(doc) → doc` (or undefined: nothing to write), applied to the file as it is at write
 * time (versions.mjs updateJsonFile names the version read). So two owners' acts at once never drop each other's change.
 */
async function changeCredentials(file, fn) {
    await readCredentials(file); // a malformed file is refused whole, never rewritten from a half-read
    await updateJsonFile(file, value => {
        const doc = fn(Object.keys(value ?? {}).length ? validateCredentials(value) : { principals: [], accounts: [] });
        return doc === undefined ? undefined : validateCredentials(doc);
    }, { mode: 0o600 });
}
/** An owner's explicit act: issue (or rotate) the host credential of one principal. Returns the token, once. */
export async function issueCredential(file, { principal, issuedBy, now = new Date() }) {
    if (!PRINCIPAL.test(principal ?? ''))
        throw Error('principal must be agent:<name> or person:<name>');
    if (!ACCOUNT.test(issuedBy ?? '') && !PRINCIPAL.test(issuedBy ?? ''))
        throw Error('issuedBy must name the account or the principal that issued it');
    const token = `cagp_${b64(randomBytes(32))}`;
    await changeCredentials(file, doc => ({ ...doc, principals: [...doc.principals.filter(p => p.principal !== principal), { principal, hash: hashOf(token), issuedBy, issued: now.toISOString() }] }));
    return token;
}
/** An owner's explicit act: forget a principal's host credential (its grants stay; it can no longer act). */
export async function revokeCredential(file, principal) {
    let found = false;
    await changeCredentials(file, doc => { const rest = doc.principals.filter(p => p.principal !== principal); found = rest.length !== doc.principals.length; return found ? { ...doc, principals: rest } : undefined; });
    return found;
}
/** An owner's explicit act: trust an account's public key for account credentials (replaces a key it had). */
export async function trustAccount(file, { account, publicKey, now = new Date() }) {
    if (!ACCOUNT.test(account ?? ''))
        throw Error('account must be account:<name> or acct:user:<id> / acct:org:<id>');
    const key = publicKeyOf(publicKey), spki = b64(key.export({ format: 'der', type: 'spki' }));
    await changeCredentials(file, doc => ({ ...doc, accounts: [...doc.accounts.filter(a => a.account !== account), { account, publicKey: spki, added: now.toISOString() }] }));
    return { account, publicKey: spki };
}
/**
 * An owner's explicit act: stop trusting an account's key. Every account credential that account signed stops working
 * here at once — the wholesale revocation (revokeAccountCredential revokes one credential).
 */
export async function forgetAccount(file, account) {
    let found = false;
    await changeCredentials(file, doc => { const rest = doc.accounts.filter(a => a.account !== account); found = rest.length !== doc.accounts.length; return found ? { ...doc, accounts: rest } : undefined; });
    return found;
}
/**
 * An owner's explicit act: revoke one account credential (`cagc.…`) here, before its `exp`. Keeps only its hash.
 * Returns false when it was already revoked.
 */
export async function revokeAccountCredential(file, token, { now = new Date() } = {}) {
    const m = ACCOUNT_CREDENTIAL.exec(token ?? '');
    if (!m)
        throw Error('an account credential is cagc.<payload>.<signature>');
    let iss = null;
    try {
        iss = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))?.iss ?? null;
    }
    catch { /* revoked by its hash all the same */ }
    const hash = hashOf(token);
    let added = false;
    await changeCredentials(file, doc => {
        if ((doc.revoked ?? []).some(r => r.hash === hash))
            return undefined;
        added = true;
        return { ...doc, revoked: [...(doc.revoked ?? []), { hash, ...(ACCOUNT.test(iss ?? '') ? { account: iss } : {}), revoked: now.toISOString() }] };
    });
    return added;
}
/**
 * A new Ed25519 key pair for an account. This host trusts the public key (base64url SPKI DER); the account keeps the
 * private key (PEM).
 */
export function generateAccountKey() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    return { publicKey: b64(publicKey.export({ format: 'der', type: 'spki' })), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
}
/** What an account does to let one of its agents act: sign { sub, iss, exp, aud? } with its private key (PEM). */
export function signCredential({ principal, account, expires, audience, via, registeredBy }, privateKeyPem) {
    if (!PRINCIPAL.test(principal ?? '') || !ACCOUNT.test(account ?? ''))
        throw Error('an account credential names a principal (agent:<name> or person:<name>) and its account (acct:user:<id>, acct:org:<id> or account:<name>)');
    const exp = Math.floor(new Date(expires).getTime() / 1000);
    if (!Number.isFinite(exp))
        throw Error('an account credential expires');
    const payload = b64(JSON.stringify({ sub: principal, iss: account, exp, ...(audience ? { aud: audience } : {}), ...(via ? { via } : {}), ...(registeredBy ? { registeredBy } : {}) }));
    return `cagc.${payload}.${b64(sign(null, Buffer.from(payload), createPrivateKey(privateKeyPem)))}`;
}
/** Whether a string has the shape of a credential (either kind; pure). */
export const isCredential = token => typeof token === 'string' && (HOST_CREDENTIAL.test(token) || ACCOUNT_CREDENTIAL.test(token));
/**
 * Who a credential proves: { principal, account, via: 'host' | 'account', expires? }, or a 401 that says why not.
 * `hostId` is this host's id (an account credential with an audience must name it).
 */
export async function verifyCredential(file, token, { hostId = null, now = Date.now(), refresh = null, relayed = false } = {}) {
    if (typeof token !== 'string' || !isCredential(token))
        throw unauthenticated('not a principal credential (cagp_… from this host, or cagc.… from an account)');
    // A call from another host (the relay) carries an account credential for THIS host. A host credential never leaves
    // the host that issued it (the host it crossed to could replay it there). A credential for any host could be
    // replayed here by whichever host saw it.
    if (relayed && token.startsWith('cagp_'))
        throw unauthenticated('a host credential (cagp_…) never leaves the host that issued it: a call through the relay carries an account credential for this host (cagc.…, aud = this host)');
    const doc = await readCredentials(file);
    if (token.startsWith('cagp_')) {
        const want = Buffer.from(hashOf(token));
        const hit = doc.principals.find(p => { const have = Buffer.from(p.hash); return have.length === want.length && timingSafeEqual(have, want); });
        if (!hit)
            throw unauthenticated('this host did not issue that credential (or it was rotated or forgotten)');
        return { principal: hit.principal, account: null, via: 'host' };
    }
    const [, payload, signature] = ACCOUNT_CREDENTIAL.exec(token);
    const revokedHash = hashOf(token);
    if ((doc.revoked ?? []).some(r => r.hash === revokedHash))
        throw unauthenticated('this account credential was revoked on this host');
    let claims;
    try {
        claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    }
    catch {
        throw unauthenticated('an account credential that does not parse');
    }
    let trusted = doc.accounts.find(a => a.account === claims?.iss);
    if (!trusted)
        throw unauthenticated(`no key is trusted here for ${claims?.iss}; an owner trusts one with \`commandagi grant trust\``);
    const signed = key => verify(null, Buffer.from(payload), publicKeyOf(key), Buffer.from(signature, 'base64url'));
    if (!signed(trusted.publicKey)) {
        // The account may have rotated its key. The host asks its platform once for its own account's current key
        // (`refresh` decides whether it is that account and whether it asked lately) and looks again. The host never
        // takes a key it did not already trust from a credential — only from the platform it is signed in to.
        const renewed = refresh && (await refresh(claims.iss).catch(() => false)) ? (await readCredentials(file)).accounts.find(a => a.account === claims.iss) : null;
        if (!renewed || !signed(renewed.publicKey))
            throw unauthenticated(`the credential is not signed by ${claims.iss}`);
    }
    if (!PRINCIPAL.test(claims.sub ?? ''))
        throw unauthenticated('an account credential names its principal (sub: agent:<name> or person:<name>)');
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= now)
        throw unauthenticated('the account credential has expired');
    if (relayed && claims.aud === undefined)
        throw unauthenticated('a call through the relay carries an account credential for this host only (aud), not one for any host');
    if (claims.aud !== undefined && claims.aud !== hostId)
        throw unauthenticated(`the account credential is for host ${claims.aud}, not this one`);
    // An exchanged credential says, under the account's signature, which host's registered credential it was exchanged
    // for and which person registered that one (api-worker data/principal-tokens.ts): the record of what it does says so.
    const host = typeof claims.via === 'string' && GRANT_ID.test(claims.via) ? claims.via : null;
    const registeredBy = typeof claims.registeredBy === 'string' && /^person:[A-Za-z0-9._@-]{1,64}$/.test(claims.registeredBy) ? claims.registeredBy : null;
    return { principal: claims.sub, account: claims.iss, via: 'account', expires: new Date(claims.exp * 1000).toISOString(), ...(host ? { host } : {}), ...(registeredBy ? { registeredBy } : {}) };
}
