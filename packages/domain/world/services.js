/**
 * Service accounts (docs/services.md), pure. A service is a third party we hold a credential for (anthropic, alpaca,
 * hetzner). A service has zero or more accounts; an account has a name, its credential fields, and declared
 * attributes (priority, purposes, billing entity, limits). Nothing here opens a connection or reads a clock: the
 * caller gives the values, the states, the time and the call.
 *
 *   names    one secret per field:  SVC__<SERVICE>__<ACCOUNT>__<FIELD>   (SVC__ANTHROPIC__MAIN__API_KEY)
 *            one binding per account on a worker:  SVC__<SERVICE>__<ACCOUNT>  (a JSON object: its fields and attributes)
 *            what code asks for:  <service>.<FIELD>  (alpaca.KEY_ID); the account is chosen at call time
 *   accounts `accountsFrom(values, declared)`: every account that has a value, with its declared attributes
 *   choice   `chooseAccount`: lowest priority first; equal priorities are spread, and one `affinity` (a conversation)
 *            stays on one account while that account answers
 *   states   `signalOf` reads a provider's answer (429, 402, 401, 403, its retry time); `runWithAccounts` marks the
 *            account, moves a repeatable call to the next account and says each move
 *
 * A call that is not repeatable (a physical command, a send, an order) is made once: its account is marked, and the
 * call never moves (AGENTS.md § autonomy: the system never silently retries a physical command).
 */
import { ACTOR_PRINCIPAL } from './grants.js';

export const SECRET_PREFIX = 'SVC';
const WORD = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const FIELD = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const SEGMENT = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*';
const SECRET = new RegExp(`^${SECRET_PREFIX}__(${SEGMENT})__(${SEGMENT})__(${SEGMENT})$`);
const BINDING = new RegExp(`^${SECRET_PREFIX}__(${SEGMENT})__(${SEGMENT})$`);
const NEED = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)$/;
/** An account's id (`anthropic/main`, what `accountId` makes): a service's word, then the account's, each as a word. */
export const ACCOUNT_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const upper = word => word.toUpperCase().replaceAll('-', '_');
const lower = segment => segment.toLowerCase().replaceAll('_', '-');
const word = (what, value) => {
    if (typeof value !== 'string' || !WORD.test(value)) throw new Error(`${what} is lower-case letters, digits and -, starting with a letter (${JSON.stringify(value)} is not)`);
    return value;
};

/** An account's id as records, charges and logs name it: `anthropic/main`. */
export const accountId = (service, account) => `${service}/${account}`;

/** The name of one credential field's secret in an env file, a secret store or a GitHub environment. */
export function secretName(service, account, field) {
    if (typeof field !== 'string' || !FIELD.test(field)) throw new Error(`a field is capitals, digits and single _ (${JSON.stringify(field)} is not)`);
    return `${SECRET_PREFIX}__${upper(word('a service', service))}__${upper(word('an account', account))}__${field}`;
}

/** `SVC__ALPACA__MAIN__KEY_ID` → { service: "alpaca", account: "main", field: "KEY_ID" }; null for any other name. */
export function parseSecretName(name) {
    const m = SECRET.exec(String(name));
    return m ? { service: lower(m[1]), account: lower(m[2]), field: m[3] } : null;
}

/**
 * The one text binding a worker holds for an account: a JSON object of its fields and attributes (`bindingValue`).
 * One binding per account, so a store's names say which accounts it holds: an account that is added, or one that is
 * removed and not yet withdrawn from the store, is seen by name (scripts/checks/check-secret-drift.mjs).
 */
export const bindingName = (service, account) => `${SECRET_PREFIX}__${upper(word('a service', service))}__${upper(word('an account', account))}`;
/** The prefix of every binding of a service's accounts: what a worker's `Env` declares to receive them. */
export const bindingPrefix = service => `${SECRET_PREFIX}__${upper(word('a service', service))}__`;
export function parseBindingName(name) {
    const m = BINDING.exec(String(name));
    return m ? { service: lower(m[1]), account: lower(m[2]) } : null;
}

/** What code asks for: a field of a service, whichever account serves (`fred.API_KEY`). */
export function needName(service, field) {
    if (typeof field !== 'string' || !FIELD.test(field)) throw new Error(`a field is capitals, digits and single _ (${JSON.stringify(field)} is not)`);
    return `${word('a service', service)}.${field}`;
}
export function parseNeed(need) {
    const m = NEED.exec(String(need));
    return m ? { service: m[1], field: m[2] } : null;
}
/** The services a list of needs names, each once, in order. */
export const servicesOf = needs => [...new Set((needs ?? []).map(n => parseNeed(n)?.service).filter(Boolean))];

const PER = ['1s', '1m', '1h', '1d'];
const COLUMNS = ['service', 'account', 'priority', 'purposes', 'entity', 'limits', 'enabled', 'note'];

/**
 * The declaration of an account's attributes (`infra/services/accounts.csv`, docs/services.md § the declaration):
 * rows `[service, account, priority, purposes, entity, limits, enabled, note]` under that header, as a CSV reader
 * gives them. → { declared: [{ service, account, priority, purposes, entity, limits, enabled, note }], problems }.
 * `priority` is a whole number (lower is used first, default 0); `purposes` are words apart by `;` (none: every
 * purpose); `limits` are `<max>/<1s|1m|1h|1d>` apart by `;`; `enabled` is true or false (default true). No column
 * holds a secret: a credential is named only by its account.
 */
export function declaredAccounts(rows) {
    const problems = [];
    const declared = [];
    const [header, ...body] = (rows ?? []).filter(r => r.some(c => String(c).trim() !== ''));
    if (!header) return { declared, problems };
    const names = header.map(c => String(c).trim());
    if (names.join(',') !== COLUMNS.join(',')) return { declared, problems: [`the header is ${COLUMNS.join(',')}`] };
    const seen = new Set();
    for (const cells of body) {
        const row = Object.fromEntries(COLUMNS.map((k, i) => [k, String(cells[i] ?? '').trim()]));
        const at = `${row.service}/${row.account}`;
        if (!WORD.test(row.service) || !WORD.test(row.account)) { problems.push(`${at}: a service and an account are lower-case words (letters, digits, -)`); continue; }
        if (seen.has(at)) { problems.push(`${at} is declared twice`); continue; }
        seen.add(at);
        const priority = row.priority === '' ? 0 : Number(row.priority);
        if (!Number.isInteger(priority) || priority < 0) { problems.push(`${at}: priority is a whole number, 0 or more`); continue; }
        const purposes = row.purposes ? row.purposes.split(';').map(p => p.trim()).filter(Boolean) : [];
        if (!purposes.every(p => WORD.test(p))) { problems.push(`${at}: a purpose is a lower-case word`); continue; }
        const limits = [];
        let bad = false;
        for (const part of row.limits ? row.limits.split(';').map(p => p.trim()).filter(Boolean) : []) {
            const m = /^(\d+)\/(1s|1m|1h|1d)$/.exec(part);
            if (!m || Number(m[1]) < 1) { bad = true; break; }
            limits.push({ per: m[2], max: Number(m[1]) });
        }
        if (bad) { problems.push(`${at}: a limit is <max>/<${PER.join('|')}> (200/1m)`); continue; }
        if (!['', 'true', 'false'].includes(row.enabled)) { problems.push(`${at}: enabled is true or false`); continue; }
        declared.push({ service: row.service, account: row.account, priority, purposes, entity: row.entity || null, limits, enabled: row.enabled !== 'false', note: row.note || null });
    }
    return { declared, problems };
}

const attributesOf = d => ({
    priority: d?.priority ?? 0,
    purposes: d?.purposes ?? [],
    entity: d?.entity ?? null,
    limits: d?.limits ?? [],
    enabled: d?.enabled ?? true,
});

/**
 * Every account that `values` ({ secret name: value }) holds a field for, by service, with its declared attributes.
 * → { services: { <service>: Account[] }, problems }. An Account is { id, service, name, fields: { FIELD: value },
 * priority, purposes, entity, limits, enabled }.
 *
 * One account of a service needs no declaration: there is nothing to choose. When a service has two or more accounts,
 * each one is declared, because their order is a decision (a problem names each that is not).
 */
export function accountsFrom(values, declared = []) {
    const byId = new Map(declared.map(d => [accountId(d.service, d.account), d]));
    const services = {};
    for (const [name, value] of Object.entries(values ?? {})) {
        const parsed = parseSecretName(name);
        if (!parsed || typeof value !== 'string' || value === '') continue;
        const list = (services[parsed.service] ??= []);
        const id = accountId(parsed.service, parsed.account);
        let account = list.find(a => a.id === id);
        if (!account) list.push((account = { id, service: parsed.service, name: parsed.account, fields: {}, ...attributesOf(byId.get(id)) }));
        account.fields[parsed.field] = value;
    }
    const problems = [];
    for (const [service, list] of Object.entries(services)) {
        list.sort((a, b) => a.priority - b.priority || (a.name < b.name ? -1 : 1));
        if (list.length < 2) continue;
        for (const a of list) if (!byId.has(a.id)) problems.push(`${a.id} is not declared: ${service} has ${list.length} accounts, so each one is a row of the declaration`);
    }
    return { services, problems };
}

/**
 * An account as its worker binding holds it: `{ fields: { FIELD: value }, priority, purposes, entity, limits,
 * enabled }`, as JSON. `accountsOfBindings` reads a service's accounts back from a worker's bindings.
 */
export function bindingValue(account) {
    return JSON.stringify({ fields: account.fields, priority: account.priority, purposes: account.purposes, entity: account.entity, limits: account.limits, enabled: account.enabled });
}
export function accountsOfBindings(service, bindings) {
    const prefix = bindingPrefix(service);
    const out = [];
    for (const [name, text] of Object.entries(bindings ?? {})) {
        if (!name.startsWith(prefix) || typeof text !== 'string' || !text) continue;
        const parsed = parseBindingName(name);
        if (!parsed || parsed.service !== service) continue;
        let a;
        try {
            a = JSON.parse(text);
        }
        catch {
            throw new Error(`${name} is not JSON`);
        }
        if (!a || typeof a !== 'object' || !a.fields || typeof a.fields !== 'object') throw new Error(`${name} is an account: { fields, … }`);
        out.push({ id: accountId(service, parsed.account), service, name: parsed.account, fields: { ...a.fields }, ...attributesOf(a) });
    }
    return out.sort((a, b) => a.priority - b.priority || (a.name < b.name ? -1 : 1));
}

/** The values of `needs` (`service.FIELD`) that `account` holds, by need name: what an adapter's `secrets` is. */
export function fieldsFor(account, needs) {
    const out = {};
    for (const need of needs ?? []) {
        const p = parseNeed(need);
        if (p && p.service === account.service && typeof account.fields[p.field] === 'string' && account.fields[p.field]) out[need] = account.fields[p.field];
    }
    return out;
}

/** Whether `account` holds every field of its service that `needs` names. */
export const holds = (account, needs) => (needs ?? []).every(n => { const p = parseNeed(n); return !p || p.service !== account.service || !!account.fields[p.field]; });

// ── what a provider allows, and what we asked it ─────────────────────────────────────────────────────────────────────

/*
 * Two tables beside the accounts (`infra/services/quotas.csv`, `requests.csv`; docs/services.md § quotas and requests).
 * A company keeps the same two files at the same path of its own Drive, so the shape is one for every venture. Each
 * row says who read it, when, how and where, because a provider's limit or answer is a fact read at a time, not a
 * setting. `accounts` is the set of `<service>/<account>` ids the caller knows (the accounts' and the spend limits'
 * rows); a row naming another is refused.
 */
const QUOTA_COLUMNS = ['service', 'account', 'region', 'quota', 'name', 'value', 'unit', 'wanted', 'read_at', 'read_by', 'way', 'source', 'note'];
const REQUEST_COLUMNS = ['id', 'service', 'account', 'kind', 'asked_at', 'asked_by', 'what', 'state', 'read_at', 'read_by', 'answered_at', 'outcome', 'changes', 'link', 'note'];
/** How a value was read: the provider's console, its API (an answer or a refusal), its reply to us, its published page. */
export const READ_WAYS = ['console', 'api', 'reply', 'page'];
export const REQUEST_KINDS = ['quota', 'review', 'sender-approval', 'app-verification', 'identity', 'registration', 'restriction', 'support'];
/** `open`: asked, and whose move it is was not read. A request whose answer settles it is `granted`, `refused` or `closed`. */
export const REQUEST_STATES = ['open', 'waiting-on-us', 'waiting-on-them', 'granted', 'refused', 'closed'];
const SETTLED = new Set(['granted', 'refused', 'closed']);
const WHEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}Z)?$/;
/** A service or organization principal in service registry tables (`program:` / `org:` / `unknown`), alongside shared `ACTOR_PRINCIPAL`. */
const SERVICE_PRINCIPAL = /^(?:program|org):[A-Za-z0-9@._-]+$/;
const isRegistryPrincipal = v => ACTOR_PRINCIPAL.test(v) || SERVICE_PRINCIPAL.test(v) || v === 'unknown';
const QUOTA_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function tableRows(rows, columns) {
    const [header, ...body] = (rows ?? []).filter(r => r.some(c => String(c).trim() !== ''));
    if (!header) return { body: [], problem: null };
    if (header.map(c => String(c).trim()).join(',') !== columns.join(',')) return { body: [], problem: `the header is ${columns.join(',')}` };
    return { body: body.map(cells => Object.fromEntries(columns.map((k, i) => [k, String(cells[i] ?? '').trim()]))), problem: null };
}
const whenProblem = (at, column, value, required) =>
    value === '' ? (required ? `${at}: ${column} is required` : null) : WHEN.test(value) ? null : `${at}: ${column} is YYYY-MM-DD or YYYY-MM-DDTHH:MMZ (UTC), not ${JSON.stringify(value)}`;

/** `quotas.csv` → { quotas: [{ service, account, region, quota, value, … }], problems }. One row per (service, account, region, quota). */
export function declaredQuotas(rows, { accounts } = {}) {
    const { body, problem } = tableRows(rows, QUOTA_COLUMNS);
    const problems = problem ? [problem] : [];
    const quotas = [];
    const seen = new Set();
    for (const row of body) {
        const at = `quota ${row.service}/${row.account}${row.region ? `@${row.region}` : ''} ${row.quota}`;
        const before = problems.length;
        if (!WORD.test(row.service) || !WORD.test(row.account)) problems.push(`${at}: a service and an account are lower-case words`);
        else if (accounts && !accounts.has(accountId(row.service, row.account))) problems.push(`${at}: ${accountId(row.service, row.account)} is not an account of accounts.csv or infra/spend/limits.csv`);
        if (row.region && !WORD.test(row.region)) problems.push(`${at}: a region is a lower-case word (us-east-2)`);
        if (!QUOTA_CODE.test(row.quota)) problems.push(`${at}: quota is the provider's code (L-3032A538), or a word of ours when it has none`);
        if (!row.name) problems.push(`${at}: name is required`);
        if (row.value === '' || !Number.isFinite(Number(row.value)) || Number(row.value) < 0) problems.push(`${at}: value is a number, 0 or more`);
        if (!row.unit) problems.push(`${at}: unit is required`);
        if (!row.wanted) problems.push(`${at}: wanted says what we need of it and why`);
        const w = whenProblem(at, 'read_at', row.read_at, true);
        if (w) problems.push(w);
        if (!isRegistryPrincipal(row.read_by)) problems.push(`${at}: read_by is a principal (person:<id>, agent:<id>, program:<id>, org:<id>) or unknown`);
        if (!READ_WAYS.includes(row.way)) problems.push(`${at}: way is one of ${READ_WAYS.join(', ')}`);
        if (!row.source) problems.push(`${at}: source says where it was read (a URL, a case, a command, a commit)`);
        const key = `${row.service}/${row.account}/${row.region}/${row.quota}`;
        if (seen.has(key)) problems.push(`${at} is declared twice`);
        seen.add(key);
        if (problems.length === before) quotas.push({ ...row, value: Number(row.value) });
    }
    return { quotas, problems };
}

/** `requests.csv` → { requests, problems }. `quotas` (from `declaredQuotas`) is what a row's `changes` may name. */
export function declaredRequests(rows, { accounts, quotas } = {}) {
    const { body, problem } = tableRows(rows, REQUEST_COLUMNS);
    const problems = problem ? [problem] : [];
    const requests = [];
    const ids = new Set();
    for (const row of body) {
        const at = `request ${row.service}/${row.account} ${row.id || row.asked_at}`;
        const before = problems.length;
        if (!WORD.test(row.service) || !WORD.test(row.account)) problems.push(`${at}: a service and an account are lower-case words`);
        else if (accounts && !accounts.has(accountId(row.service, row.account))) problems.push(`${at}: ${accountId(row.service, row.account)} is not an account of accounts.csv or infra/spend/limits.csv`);
        if (row.id) {
            if (ids.has(`${row.service}/${row.id}`)) problems.push(`${at}: the id is declared twice`);
            ids.add(`${row.service}/${row.id}`);
        }
        if (!REQUEST_KINDS.includes(row.kind)) problems.push(`${at}: kind is one of ${REQUEST_KINDS.join(', ')}`);
        if (!REQUEST_STATES.includes(row.state)) problems.push(`${at}: state is one of ${REQUEST_STATES.join(', ')}`);
        for (const [column, required] of [['asked_at', true], ['read_at', true], ['answered_at', false]]) {
            const w = whenProblem(at, column, row[column], required);
            if (w) problems.push(w);
        }
        for (const column of ['asked_by', 'read_by'])
            if (!isRegistryPrincipal(row[column])) problems.push(`${at}: ${column} is a principal (person:<id>, agent:<id>, program:<id>, org:<id>) or unknown`);
        if (!row.what) problems.push(`${at}: what is required`);
        // Dates of one shape compare as text; a day sorts before every time of that day.
        if (row.read_at && row.asked_at && row.read_at < row.asked_at.slice(0, 10)) problems.push(`${at}: read_at is before asked_at`);
        if (row.answered_at && row.asked_at && row.answered_at < row.asked_at.slice(0, 10)) problems.push(`${at}: answered_at is before asked_at`);
        if (SETTLED.has(row.state) && !row.outcome) problems.push(`${at}: a ${row.state} request says its outcome`);
        if (!SETTLED.has(row.state) && row.answered_at) problems.push(`${at}: an answered request is granted, refused or closed`);
        for (const code of row.changes ? row.changes.split(';').map(c => c.trim()).filter(Boolean) : []) {
            if (quotas && !quotas.some(q => q.service === row.service && q.account === row.account && q.quota === code)) problems.push(`${at}: changes names ${code}, which is no row of quotas.csv for ${row.service}/${row.account}`);
        }
        if (problems.length === before) requests.push(row);
    }
    return { requests, problems };
}

// ── states ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a provider's answer says of the account that made the call:
 *   limited    429: too many requests now
 *   exhausted  402, or a 429/400 whose body says the quota or the credit is used up
 *   refused    401: the credential is not accepted
 *   forbidden  403: this account may not do this call. Another account may; the account is not held, because a 403
 *              is often about one resource (a plan without one endpoint), not about the account
 */
export const HOLD_STATES = Object.freeze(['limited', 'exhausted', 'refused']);
/** How long an account is held when the provider gives no time to try again. */
export const HOLD_MS = Object.freeze({ limited: 30_000, exhausted: 15 * 60_000, refused: 15 * 60_000 });
/** A provider's retry time further than this is not believed whole: the account is tried again after it at the latest. */
export const HOLD_MAX_MS = 24 * 3600_000;

/** A provider's refusal of a resource to an account that has not passed its verification (OpenAI answers 404). */
const UNVERIFIED = /organization must be verified/i;
const USED_UP = /insufficient_quota|quota[ _-]?exceeded|exceeded your (current )?quota|credit balance is too low|billing[ _-]?(hard[ _-]?)?limit|payment required|out of credits/i;

/** A Go-style duration (`6m0s`, `1.5s`, `120ms`) in ms, or null. */
function durationMs(text) {
    if (!/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(text)) return null;
    let ms = 0;
    for (const [, n, , unit] of text.matchAll(/(\d+(\.\d+)?)(ms|s|m|h)/g)) ms += Number(n) * { ms: 1, s: 1000, m: 60_000, h: 3600_000 }[unit];
    return ms;
}

/**
 * When the provider says to try again, in ms since the epoch, or null when it says nothing. Read, in this order:
 * `retry-after-ms`; `retry-after` (seconds, or an HTTP date); then the earliest reset among the rate-limit headers
 * (`x-ratelimit-reset*`: seconds from now, an epoch time or a duration; `anthropic-ratelimit-*-reset`,
 * `ratelimit-reset`: an RFC 3339 time or seconds from now).
 */
export function retryTimeOf(headers, now) {
    const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const ms = Number(h['retry-after-ms']);
    if (h['retry-after-ms'] && Number.isFinite(ms) && ms >= 0) return now + ms;
    const after = h['retry-after'];
    if (after) {
        if (/^\d+(\.\d+)?$/.test(after)) return now + Number(after) * 1000;
        const date = Date.parse(after);
        if (Number.isFinite(date)) return Math.max(date, now);
    }
    const times = [];
    for (const [name, value] of Object.entries(h)) {
        if (!/^(x-ratelimit-reset(-[a-z]+)?|ratelimit-reset|anthropic-ratelimit-[a-z-]+-reset)$/.test(name) || !value) continue;
        if (/^\d+(\.\d+)?$/.test(value)) {
            const n = Number(value);
            // A number of seconds from now, or a time: an epoch in seconds is past 2001, in ms past 1e11.
            times.push(n > 1e11 ? n : n > 1e9 ? n * 1000 : now + n * 1000);
        }
        else if (durationMs(value) !== null) times.push(now + durationMs(value));
        else if (Number.isFinite(Date.parse(value))) times.push(Date.parse(value));
    }
    const future = times.filter(t => t > now);
    return future.length ? Math.min(...future) : null;
}

/**
 * The signal in a provider's answer `{ status, headers, body }` at `now`, or null when it says nothing of the account.
 * → { state, status, until, given } — `until` (ms) is when the account is tried again (null for `forbidden`: not
 * held); `given` says the provider named the time.
 */
export function signalOf(answer, now) {
    const status = Number(answer?.status);
    const body = typeof answer?.body === 'string' ? answer.body.slice(0, 4000) : '';
    let state = null;
    if (status === 402) state = 'exhausted';
    else if (status === 429) state = USED_UP.test(body) ? 'exhausted' : 'limited';
    else if (status === 401) state = 'refused';
    else if (status === 403) state = USED_UP.test(body) ? 'exhausted' : 'forbidden';
    else if (status === 404 && UNVERIFIED.test(body)) state = 'forbidden';
    else if (status === 400 && USED_UP.test(body)) state = 'exhausted';
    if (!state) return null;
    if (state === 'forbidden') return { state, status, until: null, given: false };
    const given = retryTimeOf(answer?.headers, now);
    const until = given === null ? now + HOLD_MS[state] : Math.min(given, now + HOLD_MAX_MS);
    return { state, status, until, given: given !== null };
}

/** Whether a mark `{ state, until }` holds its account at `now`. */
export const heldAt = (mark, now) => !!mark && HOLD_STATES.includes(mark.state) && Number(mark.until) > now;

// ── choice ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** FNV-1a, 32 bits: a stable spread with no crypto. */
function hash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

const serves = (account, purpose) => !purpose || !account.purposes?.length || account.purposes.includes(purpose);

/**
 * The account a call uses. Among the service's enabled accounts that serve `purpose`, hold every field in `needs`
 * and are not in `exclude`, the ones not held at `now` are candidates; the lowest `priority` wins. Accounts of one
 * priority are spread: `affinity` (a conversation's id) always lands on the same one while it answers, because a
 * provider's prompt cache is per account; without it `spread` (any number or word, e.g. a counter) picks.
 *
 * → { account } | { account: null, unavailable: { service, purpose, none, retryAt, held: [{ id, state, status, until }] } }
 *   `none`: no account could ever serve (none declared for the purpose, none with the fields); else every one is
 *   held, and `retryAt` is when the first is tried again.
 */
export function chooseAccount({ service, accounts, marks = {}, purpose, needs, now, affinity, spread = 0, exclude = [] }) {
    const able = (accounts ?? []).filter(a => a.enabled !== false && serves(a, purpose) && holds(a, needs));
    const left = able.filter(a => !exclude.includes(a.id));
    const free = left.filter(a => !heldAt(marks[a.id], now));
    if (!free.length) {
        const held = left.filter(a => heldAt(marks[a.id], now)).map(a => ({ id: a.id, state: marks[a.id].state, status: marks[a.id].status ?? null, until: marks[a.id].until }));
        return {
            account: null,
            unavailable: { service: service ?? accounts?.[0]?.service ?? null, purpose: purpose ?? null, none: able.length === 0, retryAt: held.length ? Math.min(...held.map(x => x.until)) : null, held },
        };
    }
    const best = Math.min(...free.map(a => a.priority ?? 0));
    const pool = free.filter(a => (a.priority ?? 0) === best);
    if (pool.length === 1) return { account: pool[0] };
    const key = affinity !== undefined && affinity !== null && affinity !== '' ? `a:${affinity}` : `s:${spread}`;
    // Rendezvous hashing: an affinity keeps its account when another account of the pool comes or goes.
    return { account: pool.reduce((top, a) => (hash(`${key}|${a.id}`) > hash(`${key}|${top.id}`) ? a : top)) };
}

/** Why no account can serve, as one sentence for a record or an error (never a credential). */
export function unavailableText(u) {
    const what = `${u.service ?? 'the service'}${u.purpose ? ` (${u.purpose})` : ''}`;
    if (u.none) return `no account of ${what} is set`;
    const list = u.held.map(h => `${h.id} ${h.state} until ${new Date(h.until).toISOString()}`).join(', ');
    return `every account of ${what} is held: ${list}`;
}

/** An in-memory mark store (a host, a test): `{ get(ids) → { id: mark }, put(id, mark) }`. */
export function memoryMarks() {
    const marks = new Map();
    return {
        get: async ids => Object.fromEntries(ids.filter(id => marks.has(id)).map(id => [id, marks.get(id)])),
        put: async (id, mark) => void marks.set(id, mark),
    };
}

/**
 * Make one call with an account of a service, and move to the next account when the provider's answer says this one
 * cannot serve now.
 *
 *   call(account) → { value, answer?, signal? }
 *                                        `answer` is { status, headers, body? } of the provider's reply when there
 *                                        was one; the call opens the connection, this function does not. `signal`
 *                                        says outright what the call found of the account (its own pacer has no
 *                                        room: `{ state: "paced", status: null, until: null }`), in place of `answer`
 *   marks                                { get(ids), put(id, mark) }: where states are kept (`memoryMarks`, a KV)
 *   repeatable                           true only for a call that may be made twice: an idempotent read, or a model
 *                                        call before any output was given. When false the call is made once; its
 *                                        account is marked, and nothing moves
 *   onMove({ service, from, to, state, status, until })   each move, as it happens (`to` null: after a move, the
 *                                        last account refused too)
 *
 * → { value, account, signal, moves }             the call was made; `value` is the last call's (when no account was
 *                                                 left after a signal, the provider's own refusal goes back as given)
 *   { unavailable, moves }                        no call was made: no account can serve now (`unavailableText`)
 */
export async function runWithAccounts({ service, accounts, marks, purpose, needs, now, affinity, spread, repeatable, call, signal = signalOf, onMove }) {
    const moves = [];
    const tried = [];
    let last = null;
    for (;;) {
        const held = await marks.get((accounts ?? []).map(a => a.id));
        const pick = chooseAccount({ service, accounts, marks: held, purpose, needs, now: now(), affinity, spread, exclude: tried });
        if (!pick.account) {
            if (last) {
                // After a move, the end of the line is said too. A call that had one account to try moved nowhere.
                if (moves.length) {
                    const move = { ...last.move, to: null };
                    moves.push(move);
                    onMove?.(move);
                }
                return { value: last.value, account: last.account, signal: last.signal, moves };
            }
            return { unavailable: pick.unavailable, moves };
        }
        if (last) {
            const move = { ...last.move, to: pick.account.id };
            moves.push(move);
            onMove?.(move);
        }
        const out = await call(pick.account);
        const sig = out.signal ?? (out.answer ? signal(out.answer, now()) : null);
        if (!sig) return { value: out.value, account: pick.account, signal: null, moves };
        if (sig.until !== null) await marks.put(pick.account.id, { state: sig.state, status: sig.status, until: sig.until, given: sig.given, at: now() });
        if (!repeatable) return { value: out.value, account: pick.account, signal: sig, moves };
        tried.push(pick.account.id);
        last = { value: out.value, account: pick.account, signal: sig, move: { service: pick.account.service, from: pick.account.id, state: sig.state, status: sig.status, until: sig.until } };
    }
}

// ── tools that read a name by convention ─────────────────────────────────────────────────────────────────────────────

/**
 * The environment names a third-party program reads by its own convention, each as the field of an account that
 * fills it: { <tool>: { <ENV NAME>: <FIELD> } }. The tool's name is never a second place for a value: `toolEnv` makes
 * it from the chosen account at the edge, for the child process only (docs/services.md § tools).
 *
 *   openai-compatible   a client of the OpenAI wire format (the OpenAI SDK, the model service's evals); any account
 *                       whose service answers that format fills it (openai, dashscope, fireworks, openrouter …)
 *   anthropic           the Anthropic SDK and CLI
 *   hcloud              Hetzner's CLI
 *   aws                 the AWS CLI, boto3 and the scripts that call them; `AWS_ACCOUNT_ID` is ours (the AWS tools do
 *                       not read it): a script names the account's registry and ARNs from it, never a fixed id
 *   gcp                 the provisioner poller (its Compute Engine names: the project, the zone, the service account
 *                       key and the identity its computers carry) and gcloud's project and zone; gcloud takes a key only as a file, so it gets none here
 *   edgar-reader        the real-world seed's update scripts (scripts/drive/real-world), which also run in an
 *                       account's own code sandbox and so take the SEC contact under their own name
 */
export const TOOL_ENV = Object.freeze({
    'openai-compatible': Object.freeze({ OPENAI_API_KEY: 'API_KEY' }),
    anthropic: Object.freeze({ ANTHROPIC_API_KEY: 'API_KEY' }),
    hcloud: Object.freeze({ HCLOUD_TOKEN: 'TOKEN' }),
    aws: Object.freeze({ AWS_ACCESS_KEY_ID: 'ACCESS_KEY_ID', AWS_SECRET_ACCESS_KEY: 'SECRET_ACCESS_KEY', AWS_REGION: 'REGION', AWS_DEFAULT_REGION: 'REGION', AWS_ACCOUNT_ID: 'ACCOUNT_ID' }),
    gcp: Object.freeze({ PROJECT_ID: 'PROJECT_ID', ZONE: 'ZONE', GCP_SERVICE_ACCOUNT_JSON: 'SERVICE_ACCOUNT_JSON', VM_SERVICE_ACCOUNT: 'VM_SERVICE_ACCOUNT', CLOUDSDK_CORE_PROJECT: 'PROJECT_ID', CLOUDSDK_COMPUTE_ZONE: 'ZONE' }),
    'edgar-reader': Object.freeze({ SEC_USER_AGENT: 'USER_AGENT' }),
});

/** The environment to add for `tool`'s child process from `account`. A field the account lacks is an error. */
export function toolEnv(tool, account) {
    const names = TOOL_ENV[tool];
    if (!names) throw new Error(`no tool ${tool} (${Object.keys(TOOL_ENV).join(', ')})`);
    const out = {};
    for (const [name, field] of Object.entries(names)) {
        if (!account.fields[field]) throw new Error(`${account.id} has no ${field}, which ${tool} reads as ${name}`);
        out[name] = account.fields[field];
    }
    return out;
}
