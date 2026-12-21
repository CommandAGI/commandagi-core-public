/**
 * The shape of a standing grant (docs/devices.md § standing grants): what one grant may cover. The local host's grants
 * file (local-host/grants.mjs), the page's grant forms (appkit/workbench/grants.js) and a proposal's asks
 * (./proposals.js) are checked by this one validator. Pure.
 *
 *   a unit grant      { world, units?, channels?, verbs? }                       a world file by absolute address
 *   a files grant     { folder, files }                                          path prefixes in a folder
 *   an outreach grant { folder, apps, perDay? }                                  connected apps for a folder's campaigns
 *   a market grant    { folder, venues, symbols?, maxQty?, maxNotional?, perDay? }  orders from a folder's market files
 *   a shipping grant  { folder, carriers, maxCost?, currency?, perDay? }          labels and pickups for a folder's shipments
 *   a money grant     { accounts, rails, counterparties, maxTransferCents, perDayCents, perMonthCents, perDayCount,
 *                       currency, settings? }                                   transfers and settings of money files
 *                                                                                 (./money.js, docs/financial-accounts.md § a transfer)
 *   a code grant      { folder, code, secrets? }                                 programs in the folder, run by the host in
 *                                                                                 the folder's own environment (docs/code-sandbox.md
 *                                                                                 § a host code part)
 *   a spend grant     { allowance, thread?, perMonthMilli, perDayMilli?, mayBuy? }  monthly (and optional daily) credit
 *                                                                                 spend ceiling in millicredits (1 USD = 100,000 milli)
 */
import { VENUES } from './venues.js';
import { PROVIDER_IDS } from './shipping.js';
import { parseAddress, address } from './addresses.js';
import { codeFile } from './catalogs.js';
import { MONEY_BOUND_KEYS, validateMoneyBounds } from './money.js';
import { symbolRefusal } from './option-contracts.js';
export const VERBS = ['open', 'arm', 'run', 'send'];
export const SAFING = ['stop', 'disarm', 'close'];
/** An agent or person principal (`agent:<id>` / `person:<id>`): shared across workbench, local host, and cloud. */
export const ACTOR_PRINCIPAL = /^(agent|person):[A-Za-z0-9._@:+-]{1,128}$/;
/** The coordination contract principal (`contract:<registry program id>`). */
export const CONTRACT_PRINCIPAL = /^contract:[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A cloud account identifier (`acct:user:<id>` or `acct:org:<id>`). */
export const CLOUD_ACCOUNT = /^acct:(user|org):[A-Za-z0-9._@-]{1,64}$/;
/**
 * An account identifier accepted by local-host grants and credentials: a cloud account (`CLOUD_ACCOUNT`), or
 * on a host never signed in, `account:<os user>` (plus `person:<id>` accepted as before).
 */
export const ACCOUNT = /^(?:(?:account|person):[A-Za-z0-9._@-]{1,64}|acct:(user|org):[A-Za-z0-9._@-]{1,64})$/;
/**
 * Who a grant names: an agent, a person, the coordination contract (`contract:<registry program id>`,
 * docs/integrity.md), or a script (`script:<its file's Drive path>`: a phone or browser read of its run, docs/scripts.md §
 * authority and grants).
 */
export const PRINCIPAL = /^((agent|person):[A-Za-z0-9._@:+-]{1,128}|contract:[1-9A-HJ-NP-Za-km-z]{32,44}|script:([A-Za-z0-9][A-Za-z0-9._-]*\/){0,15}[A-Za-z0-9][A-Za-z0-9._-]*\.script\.(tsx|jsx|py|rs))$/;
/** A unit, channel, venue or app id. */
export const GRANT_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** Time-of-day bound as `HH:MM` (00:00–23:59). */
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The longest a grant may last when made at a page: a year. */
export const MAX_HOURS = 24 * 366;
/** An absolute address in its clean form (what a grant names: authority never follows a file that moves). */
export const isCleanAddress = a => {
    try {
        const p = parseAddress(a);
        return address(p.drive, p.path) === a;
    }
    catch {
        return false;
    }
};
export const isWorldAddress = a => typeof a === 'string' && a.length <= 1024 && isCleanAddress(a) && codeFile('/world', 'i').test(a);
/** A path prefix a files grant may name: relative, no `..`, no empty segment; `.` is the whole folder. */
export const isFilePrefix = p => typeof p === 'string' && p.length > 0 && p.length <= 512 && !p.includes('\0') && (p === '.' || (!p.startsWith('/') && !p.includes('\\') && p.replace(/\/$/, '').split('/').every(s => s && s !== '.' && s !== '..')));
/** Why `hours` is not a duration a page may grant (a positive number, at most a year), or null. Absent: no expiry. */
export const hoursRefusal = hours => hours === undefined || hours === null || (typeof hours === 'number' && hours > 0 && hours <= MAX_HOURS) ? null : 'hours must be a positive number (at most a year), or absent for no expiry';
/** The languages a code grant may name: what the local host runs in a folder's own environment or code-mode sandbox. */
export const CODE_RUNTIMES = ['python', 'node', 'bash'];
/** Millicredits per USD (1 credit = 1,000 millicredits; 100 credits = 1 USD = 100,000 millicredits). */
export const SPEND_MILLI_PER_USD = 100_000;
/** The fields of a spend grant's bounds. */
export const SPEND_BOUND_KEYS = Object.freeze(['allowance', 'thread', 'perMonthMilli', 'perDayMilli', 'mayBuy']);
const ALLOWANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/**
 * Validate a spend grant's bounds:
 *   { allowance, thread?, perMonthMilli, perDayMilli?, mayBuy? }
 * Amounts are non-negative finite safe integer millicredits (1 USD = 100,000 milli).
 */
export function validateSpendBounds(raw, what = 'spend') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw Error(`${what}: spend is { allowance, thread?, perMonthMilli, perDayMilli?, mayBuy? }`);
    for (const k of Object.keys(raw))
        if (!SPEND_BOUND_KEYS.includes(k)) throw Error(`${what}: spend has no bound ${k}`);
    if (typeof raw.allowance !== 'string' || !ALLOWANCE_ID.test(raw.allowance))
        throw Error(`${what}: spend.allowance must be a non-empty allowance id`);
    if (raw.thread !== undefined && raw.thread !== null && (typeof raw.thread !== 'string' || !raw.thread.trim() || raw.thread.length > 512))
        throw Error(`${what}: spend.thread must be a non-empty string`);
    if (!(typeof raw.perMonthMilli === 'number' && Number.isSafeInteger(raw.perMonthMilli) && raw.perMonthMilli >= 0))
        throw Error(`${what}: spend.perMonthMilli must be a non-negative integer`);
    if (raw.perDayMilli !== undefined && raw.perDayMilli !== null) {
        if (!(typeof raw.perDayMilli === 'number' && Number.isSafeInteger(raw.perDayMilli) && raw.perDayMilli >= 0))
            throw Error(`${what}: spend.perDayMilli must be a non-negative integer`);
        if (raw.perDayMilli > raw.perMonthMilli)
            throw Error(`${what}: spend.perDayMilli must be at most spend.perMonthMilli`);
    }
    if (raw.mayBuy !== undefined && raw.mayBuy !== null) {
        if (!Array.isArray(raw.mayBuy) || raw.mayBuy.length > 100 || !raw.mayBuy.every(x => typeof x === 'string' && x.trim().length > 0 && x.length <= 128))
            throw Error(`${what}: spend.mayBuy must be a list of non-empty strings`);
    }
    return {
        allowance: raw.allowance,
        ...(raw.thread !== undefined && raw.thread !== null ? { thread: raw.thread.trim() } : {}),
        perMonthMilli: raw.perMonthMilli,
        ...(raw.perDayMilli !== undefined && raw.perDayMilli !== null ? { perDayMilli: raw.perDayMilli } : {}),
        ...(raw.mayBuy !== undefined && raw.mayBuy !== null ? { mayBuy: [...new Set(raw.mayBuy.map(x => x.trim()))] } : {}),
    };
}
/** The kind of grant a scope is: 'money' | 'spend' | 'market' | 'shipping' | 'outreach' | 'code' | 'files' | 'unit'. */
export const grantKind = g => g.accounts !== undefined ? 'money' : g.allowance !== undefined || g.perMonthMilli !== undefined ? 'spend' : g.venues !== undefined ? 'market' : g.carriers !== undefined ? 'shipping' : g.apps !== undefined ? 'outreach' : g.code !== undefined ? 'code' : g.files !== undefined || g.folder !== undefined ? 'files' : 'unit';
function checkFolder(g, what) {
    if (typeof g.folder !== 'string' || g.folder.length > 1024 || !isCleanAddress(g.folder))
        throw Error(`${what}: folder must be a folder's absolute address (local://<host>/<drive>/<path>, cloud://home/<account>/<path>)`);
}
/**
 * Check what a grant covers, by its kind; throws, naming `what` (`grant g-…`, `ask 1`). Returns the scope. The
 * fields beside the scope (id, principal, who made it, when it ends) are the grants file's (local-host/grants.mjs).
 */
export function validateGrantScope(g, what = 'grant') {
    if (!g || typeof g !== 'object' || Array.isArray(g))
        throw Error(`${what} must be an object`);
    const kind = grantKind(g);
    if (kind === 'money') {
        // A money grant names money files by address; it reaches no folder, world or app.
        for (const k of ['world', 'units', 'channels', 'verbs', 'files', 'apps', 'folder', 'venues', 'carriers', 'code', 'allowance', 'thread', 'perMonthMilli', 'perDayMilli', 'mayBuy'])
            if (g[k] !== undefined) throw Error(`${what}: a money grant names accounts and its bounds, not ${k}`);
        try {
            validateMoneyBounds(Object.fromEntries(MONEY_BOUND_KEYS.filter(k => g[k] !== undefined).map(k => [k, g[k]])));
        }
        catch (e) {
            throw Error(`${what}: ${e.message}`);
        }
        return g;
    }
    if (kind === 'spend') {
        for (const k of ['world', 'units', 'channels', 'verbs', 'files', 'apps', 'folder', 'venues', 'carriers', 'code', 'accounts'])
            if (g[k] !== undefined) throw Error(`${what}: a spend grant names an allowance and its bounds, not ${k}`);
        validateSpendBounds(Object.fromEntries(SPEND_BOUND_KEYS.filter(k => g[k] !== undefined).map(k => [k, g[k]])), what);
        return g;
    }
    if (kind === 'market') {
        if (g.world !== undefined || g.units !== undefined || g.channels !== undefined || g.verbs !== undefined || g.files !== undefined || g.apps !== undefined)
            throw Error(`${what}: a market grant names a folder and venues, not a world, units, channels, verbs, files or apps`);
        checkFolder(g, what);
        if (!Array.isArray(g.venues) || !g.venues.length || !g.venues.every(v => GRANT_ID.test(v) && VENUES[v]))
            throw Error(`${what}: venues must be a non-empty list of venue ids (${Object.keys(VENUES).join(', ')})`);
        if (g.symbols !== undefined && (!Array.isArray(g.symbols) || !g.symbols.length || !g.symbols.every(x => symbolRefusal(x) === null)))
            throw Error(`${what}: symbols must be a non-empty list of symbols`);
        for (const k of ['maxQty', 'maxNotional'])
            if (g[k] !== undefined && !(typeof g[k] === 'number' && Number.isFinite(g[k]) && g[k] > 0))
                throw Error(`${what}: ${k} must be a number above 0`);
        if (g.perDay !== undefined && !(Number.isInteger(g.perDay) && g.perDay >= 1 && g.perDay <= 10000))
            throw Error(`${what}: perDay must be a whole number from 1 to 10000`);
    }
    else if (kind === 'shipping') {
        if (g.world !== undefined || g.units !== undefined || g.channels !== undefined || g.verbs !== undefined || g.files !== undefined || g.apps !== undefined)
            throw Error(`${what}: a shipping grant names a folder and carriers, not a world, units, channels, verbs, files or apps`);
        checkFolder(g, what);
        // usps-retail is a published table: it quotes and never buys, so no grant names it.
        if (!Array.isArray(g.carriers) || !g.carriers.length || !g.carriers.every(c => PROVIDER_IDS.includes(c) && c !== 'usps-retail'))
            throw Error(`${what}: carriers must be a non-empty list of shipping providers (${PROVIDER_IDS.filter(c => c !== 'usps-retail').join(', ')})`);
        if (g.maxCost !== undefined && !(typeof g.maxCost === 'number' && Number.isFinite(g.maxCost) && g.maxCost > 0))
            throw Error(`${what}: maxCost must be a number above 0`);
        if ((g.maxCost === undefined) !== (g.currency === undefined) || (g.currency !== undefined && !/^[A-Z]{3}$/.test(g.currency)))
            throw Error(`${what}: maxCost and currency (ISO 4217) come together`);
        if (g.perDay !== undefined && !(Number.isInteger(g.perDay) && g.perDay >= 1 && g.perDay <= 10000))
            throw Error(`${what}: perDay must be a whole number from 1 to 10000`);
    }
    else if (kind === 'outreach') {
        if (g.world !== undefined || g.units !== undefined || g.channels !== undefined || g.verbs !== undefined || g.files !== undefined)
            throw Error(`${what}: an outreach grant names a folder and apps, not a world, units, channels, verbs or files`);
        checkFolder(g, what);
        if (!Array.isArray(g.apps) || !g.apps.length || !g.apps.every(a => GRANT_ID.test(a)))
            throw Error(`${what}: apps must be a non-empty list of connected app ids`);
        if (g.perDay !== undefined && !(Number.isInteger(g.perDay) && g.perDay >= 1 && g.perDay <= 1000))
            throw Error(`${what}: perDay must be a whole number from 1 to 1000`);
    }
    else if (kind === 'code') {
        if (g.world !== undefined || g.units !== undefined || g.channels !== undefined || g.verbs !== undefined || g.files !== undefined)
            throw Error(`${what}: a code grant names a folder and code, not a world, units, channels, verbs or files`);
        checkFolder(g, what);
        if (!Array.isArray(g.code) || !g.code.length || !g.code.every(c => CODE_RUNTIMES.includes(c)))
            throw Error(`${what}: code must be a non-empty list of runtimes (${CODE_RUNTIMES.join(', ')})`);
    }
    else if (kind === 'files') {
        if (g.world !== undefined || g.units !== undefined || g.channels !== undefined || g.verbs !== undefined)
            throw Error(`${what}: a files grant names a folder and files, not a world, units, channels or verbs`);
        checkFolder(g, what);
        if (!Array.isArray(g.files) || !g.files.length || !g.files.every(isFilePrefix))
            throw Error(`${what}: files must be a non-empty list of paths inside the folder (no .., no leading /)`);
    }
    else if (!isWorldAddress(g.world))
        throw Error(`${what}: world must be the absolute address of a world file (…/world.tsx)`);
    if (g.project !== undefined)
        throw Error(`${what}: a grant names a folder by address, not a project`);
    for (const key of ['units', 'channels'])
        if (g[key] !== undefined && (!Array.isArray(g[key]) || !g[key].length || !g[key].every(x => GRANT_ID.test(x))))
            throw Error(`${what}: ${key} must be a non-empty list of ids`);
    if (g.verbs !== undefined && (!Array.isArray(g.verbs) || !g.verbs.length || !g.verbs.every(v => VERBS.includes(v))))
        throw Error(`${what}: verbs must be some of ${VERBS.join(', ')}`);
    return g;
}
