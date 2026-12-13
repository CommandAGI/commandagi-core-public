import { sha256Parts } from '../sha256.js';
import { robotsVerdict } from './program-page.js';
import { TERMS } from '../terms.js';

/**
 * A page read into records by ComputaCo's page perception (docs/sources.md § perceive, docs/next/page-perception.md):
 * CommandAGI fetches, ComputaCo perceives, read-only. The adapter is the generic reader of a page that has no feed or
 * API: the script names the page, a JSON Schema of one record and one sentence of purpose, and ComputaCo maps the schema
 * onto the page's outline (`POST /v1/perceive`, using ComputaCo's `perceive.schema.json` contract).
 *
 * One read is four steps, each a round of requests the runtime fetches (source-read.js `more`):
 *
 *   1. robots.txt of the pages' site (program-page's reading of it: our token, `*` and the named AI agents).
 *   2. each page robots.txt allows, as bytes. Its SHA-256 against the last read's (the source's watermark): a page
 *      whose bytes did not change is not perceived. Most pages, most hours, cost one fetch and a hash.
 *   3. with `stylesheets: true`, the changed pages' linked stylesheets on their own site (ComputaCo lays a page out from
 *      its own `<style>` sheets only and fetches nothing): each is put into the page as a `<style>` before it is sent.
 *   4. ComputaCo, with the account's key (`computaco.API_KEY`, at `computaco.URL` when held, else
 *      https://computaco.ai): `/v1/perceive` for one changed page, `/v1/perceive/batch` for 2 to 20. Each read says
 *      `budget.max_cost` (`maxCost`, USD a page): a read that could cost more is refused by ComputaCo, never exceeded.
 *
 * What it records:
 *
 *   - `page.perception`: one record a page perceived, what the call cost (`provenance.cost`, the whole call's), the
 *     harness, the outline's hash, how many records it gave and how many the schema refused (with the first reason).
 *   - `page.<schema id>`: each record ComputaCo read that fits the declared schema, its values in `data.values`, its
 *     lineage beside them (`page`, `outlineHash`, `harness`, `cost`: the perception's). Its `provenance.cost` is 0: what
 *     made it is the perception record's cost, so the sum of `provenance.cost` over a run is what its reads spent.
 *
 * A record that does not fit the schema is never stored: it is counted on the perception record with the first reason.
 * A refusal (ComputaCo's 402 over_budget, 408 over_time, 401/403 key or scope, 429, a 5xx, no answer) records a gap and
 * no record, never a guess; the page's hash is not kept, so the next read asks again. Its key is never in a record or
 * an error (the runtime writes a held value as `<computaco.API_KEY>`).
 */
const PAGES_MAX = 20;                 // ComputaCo's batch: 1 to 20 reads
const HTML_MAX = 8 * 1024 * 1024;     // ComputaCo reads at most 8 MiB of HTML
const SHEETS_MAX = 6;                 // linked stylesheets fetched for one read
const SHEET_MAX = 512 * 1024;         // the most of one stylesheet put into a page
const MAX_COST = 0.002;               // USD a page when the script names none (a model read measured $0.0001–0.0011)
const PURPOSE_MAX = 500;
const DEFAULT_URL = 'https://computaco.ai';
const SCALARS = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const KEYWORDS = new Set(['type', 'description', 'title', 'format', 'minLength', 'maxLength', 'minimum', 'maximum', 'enum', 'pattern', 'examples', 'default']);
const CLASS_WORD = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const hexOf = bytes => sha256Parts().update(bytes).hex();
const bytesOf = r => (r?.bytes instanceof Uint8Array ? r.bytes : new TextEncoder().encode(String(r?.text ?? '')));
const ok = r => r && r.status >= 200 && r.status < 300;
const robotsUrlOf = url => `${new URL(url).origin}/robots.txt`;
const pathAndQuery = url => { const u = new URL(url); return `${u.pathname}${u.search}`; };

/** The page addresses of a source: `url`, or `urls` (1 to 20, one site: one robots.txt). Throws why not. */
function pagesOf({ url, urls }) {
    if ((url === undefined) === (urls === undefined)) throw new Error('perceive: name the page as url, or the pages as urls (not both)');
    const list = urls ?? [url];
    if (!Array.isArray(list) || !list.length || list.length > PAGES_MAX) throw new Error(`perceive: urls lists 1 to ${PAGES_MAX} pages`);
    const origins = new Set(list.map(u => {
        let x;
        try { x = new URL(u); } catch { throw new Error(`perceive: ${JSON.stringify(u)} is not a URL`); }
        if (x.protocol !== 'https:' && x.protocol !== 'http:') throw new Error(`perceive: ${u} is not http(s)`);
        return x.origin;
    }));
    if (origins.size !== 1) throw new Error('perceive: the pages of one source are on one site (one robots.txt)');
    if (new Set(list).size !== list.length) throw new Error('perceive: a page is named twice');
    return list;
}

/** A field's own schema as ComputaCo reads it: scalar types only (a list or an object as a field is refused). */
function fieldProblem(name, s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return `${name}: a field is a schema object`;
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.length || !types.every(t => SCALARS.has(t))) return `${name}: its type is string, number, integer, boolean or null (or a list of them)`;
    const unknown = Object.keys(s).find(k => !KEYWORDS.has(k));
    if (unknown) return `${name}: ${unknown} is not a keyword this reader checks`;
    if (s.format !== undefined && !['uri', 'date'].includes(s.format)) return `${name}: format is uri or date`;
    if (s.enum !== undefined && !Array.isArray(s.enum)) return `${name}: enum is a list`;
    if (s.pattern !== undefined) try { new RegExp(s.pattern, 'u'); } catch { return `${name}: pattern is not a regular expression`; }
    return null;
}

/**
 * The declared schema, checked: one record, an object of scalar fields, with an `$id` that names the class
 * (`gov-notice` → `page.gov-notice`; `table-row/fdic-failed-banks` → `page.table-row.fdic-failed-banks`). → { schema,
 * cls }. Throws why the schema is not one.
 */
export function schemaOfParams(schema) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('perceive: schema is a JSON Schema object (import the schema file into the script)');
    if (schema.type !== 'object') throw new Error('perceive: the schema describes one record: type "object"');
    const id = typeof schema.$id === 'string' ? schema.$id.replace(/(\.schema)?\.json$/, '') : '';
    const words = id.split('/');
    if (!id || !words.every(w => CLASS_WORD.test(w))) throw new Error(`perceive: the schema's $id is words apart by / (gov-notice), not ${JSON.stringify(schema.$id)}`);
    if (words[0] === 'perception') throw new Error('perceive: $id perception names the reads themselves (page.perception)');
    const props = schema.properties ?? {};
    if (typeof props !== 'object' || Array.isArray(props)) throw new Error('perceive: properties is an object');
    for (const [name, s] of Object.entries(props)) {
        const why = fieldProblem(name, s);
        if (why) throw new Error(`perceive: the schema's ${why}`);
    }
    const extra = schema.additionalProperties;
    if (extra !== undefined && typeof extra !== 'boolean') {
        const why = fieldProblem('additionalProperties', extra);
        if (why) throw new Error(`perceive: the schema's ${why}`);
    }
    if (schema.required !== undefined && !(Array.isArray(schema.required) && schema.required.every(r => typeof r === 'string')))
        throw new Error('perceive: required is a list of field names');
    if (!Object.keys(props).length && !(extra && typeof extra === 'object')) throw new Error('perceive: the schema names no field');
    return { schema, cls: `page.${words.join('.')}` };
}

const isUri = v => { try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; } };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const typeFits = (t, v) => t === 'null' ? v === null
    : t === 'string' ? typeof v === 'string'
        : t === 'number' ? typeof v === 'number' && Number.isFinite(v)
            : t === 'integer' ? Number.isInteger(v)
                : typeof v === 'boolean';

/** Why one value does not fit its field's schema, or null. */
function valueProblem(name, s, v) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some(t => typeFits(t, v))) return `${name} is ${JSON.stringify(v)?.slice(0, 60)}, not ${types.join(' or ')}`;
    if (v === null) return null;
    if (s.enum && !s.enum.some(e => e === v)) return `${name} is not one of ${s.enum.map(e => JSON.stringify(e)).join(', ')}`;
    if (typeof v === 'string') {
        if (s.minLength !== undefined && [...v].length < s.minLength) return `${name} is shorter than ${s.minLength}`;
        if (s.maxLength !== undefined && [...v].length > s.maxLength) return `${name} is longer than ${s.maxLength}`;
        if (s.format === 'uri' && !isUri(v)) return `${name} is not an absolute http(s) address`;
        if (s.format === 'date' && !isDate(v)) return `${name} is not an ISO date`;
        if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) return `${name} does not match its pattern`;
    }
    if (typeof v === 'number') {
        if (s.minimum !== undefined && v < s.minimum) return `${name} is under ${s.minimum}`;
        if (s.maximum !== undefined && v > s.maximum) return `${name} is over ${s.maximum}`;
    }
    return null;
}

/** Why a record ComputaCo gave does not fit the declared schema, or null: the schema's own words, checked here. */
export function recordProblem(schema, record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return 'a record is an object';
    const props = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!Object.hasOwn(record, name)) return `${name} is required`;
    for (const [name, v] of Object.entries(record)) {
        const own = props[name];
        if (own) {
            const why = valueProblem(name, own, v);
            if (why) return why;
            continue;
        }
        const extra = schema.additionalProperties;
        if (extra === false) return `${name} is not a field of the schema`;
        if (extra && typeof extra === 'object') {
            const why = valueProblem(name, extra, v);
            if (why) return why;
        }
    }
    return null;
}

/** The watermark of a read: `{ "<page url>": "<sha-256 hex of its bytes>" }` as JSON; a watermark it cannot read is none. */
function hashesOf(watermark) {
    if (typeof watermark !== 'string' || !watermark) return {};
    try {
        const h = JSON.parse(watermark);
        return h && typeof h === 'object' && !Array.isArray(h) ? h : {};
    } catch { return {}; }
}

/** The page's linked stylesheets on its own site (`<link rel="stylesheet" href>`), absolute, in document order. */
function linkedSheets(html, pageUrl) {
    const out = [];
    const origin = new URL(pageUrl).origin;
    for (const m of String(html).matchAll(/<link\b[^>]*>/gi)) {
        const tag = m[0];
        if (!/\brel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag)) continue;
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        const raw = href?.[1] ?? href?.[2] ?? href?.[3];
        if (!raw) continue;
        let abs;
        try { abs = new URL(raw.replace(/&amp;/g, '&'), pageUrl); } catch { continue; }
        if (abs.origin === origin) out.push(abs.href);
    }
    return out;
}

/** The page with its stylesheets put in as `<style>` blocks, at the end of its head (else its start). */
function withSheets(html, sheets) {
    if (!sheets.length) return html;
    const css = sheets.map(s => `<style data-href="${s.url.replace(/"/g, '&quot;')}">\n${s.text.slice(0, SHEET_MAX).replace(/<\/style/gi, '<\\/style')}\n</style>`).join('\n');
    const at = html.search(/<\/head\s*>/i);
    return at < 0 ? `${css}\n${html}` : `${html.slice(0, at)}${css}\n${html.slice(at)}`;
}

/**
 * Where a read stands, from the answers so far (the same in `more` and `parse`): robots.txt, the pages it allows with
 * their hashes, the stylesheets asked, and ComputaCo's answer. `next` is the round still to fetch (null: none).
 */
function stage(params, responses, ctx = {}) {
    const urls = pagesOf(params);
    const robots = responses[0];
    if (!robots) return { next: 'robots' };
    const allowed = urls.filter(u => robotsVerdict(robots.text, robots.status ?? 0, pathAndQuery(u)).allowed);
    if (responses.length === 1) return { robots, allowed, next: allowed.length ? 'pages' : null };
    const last = hashesOf(ctx.watermark);
    const pages = allowed.map((url, i) => {
        const response = responses[1 + i];
        const bytes = bytesOf(response);
        const hash = hexOf(bytes);
        return { url, response, bytes: bytes.length, hash, changed: last[url] !== hash };
    });
    const changed = pages.filter(p => p.changed && p.bytes <= HTML_MAX);
    let at = 1 + allowed.length;
    const sheetUrls = params.stylesheets === true
        ? [...new Set(changed.flatMap(p => linkedSheets(p.response.text, p.url)))]
            .filter(u => robotsVerdict(robots.text, robots.status ?? 0, pathAndQuery(u)).allowed).slice(0, SHEETS_MAX)
        : [];
    if (sheetUrls.length && responses.length === at) return { robots, allowed, pages, changed, sheetUrls, next: 'sheets' };
    const sheets = sheetUrls.map((url, i) => ({ url, response: responses[at + i] }));
    at += sheetUrls.length;
    if (!changed.length) return { robots, allowed, pages, changed, sheets, next: null };
    if (responses.length === at) return { robots, allowed, pages, changed, sheets, next: 'perceive' };
    return { robots, allowed, pages, changed, sheets, answer: responses[at], next: null };
}

/** ComputaCo's request for one page: the contract's `PerceiveRequest`, nothing more (it refuses another field). */
function perceiveRequestOf(params, page, sheets) {
    const css = params.stylesheets === true
        ? linkedSheets(page.response.text, page.url).map(u => sheets.find(s => s.url === u)).filter(s => s && ok(s.response)).map(s => ({ url: s.url, text: s.response.text }))
        : [];
    return {
        page: { url: page.url, html: withSheets(page.response.text, css) },
        schema: params.schema,
        purpose: params.purpose,
        budget: { max_cost: params.maxCost ?? MAX_COST },
    };
}

/** The base address of ComputaCo's API: the account's `URL` when held, else https://computaco.ai. */
function apiOf(secrets) {
    const base = String(secrets['computaco.URL'] || DEFAULT_URL).replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new Error('perceive: the account\'s computaco.URL is not an http(s) address');
    return base.replace(/\/v1$/, '');
}

/** The gap of a ComputaCo refusal: its key or scope is access_denied; a budget, a time, a limit or a failure is not observed. */
function refusalOf(status, text) {
    let code = null, message = null;
    try {
        const e = JSON.parse(text ?? '').error;
        if (e && typeof e === 'object') ({ code = null, message = null } = e);
    } catch { /* not JSON: the text names it */ }
    const what = code ? `${code}${message ? `: ${message}` : ''}` : String(text ?? '').slice(0, 200) || 'no answer';
    return { state: [401, 403].includes(Number(status)) ? 'access_denied' : 'not_observed', reason: `ComputaCo refused the perception (HTTP ${status || 'none'}, ${what})` };
}

const keyOf = (cls, page, values) => {
    const canon = JSON.stringify(Object.keys(values).sort().map(k => [k, values[k]]));
    return `${cls}:${page}:${hexOf(new TextEncoder().encode(canon)).slice(0, 24)}`;
};

/** A record's one-line title: its first string value that reads as words, else its first value. */
const titleOf = (values, cls) => {
    const words = Object.values(values).find(v => typeof v === 'string' && v.trim() && !isUri(v)) ?? Object.values(values).find(v => v !== null);
    return `${cls}: ${String(words ?? '(no value)').replace(/\s+/g, ' ').trim()}`.slice(0, 500);
};

/** The records of one page's answer: its perception record and each record that fits the schema. */
function recordsOfAnswer(params, cls, page, answer, at) {
    const { schema } = schemaOfParams(params.schema);
    const given = Array.isArray(answer.records) ? answer.records : [];
    const harness = answer.harness === 'model' ? 'model' : 'rules';
    const cost = typeof answer.cost === 'number' && Number.isFinite(answer.cost) && answer.cost >= 0 ? answer.cost : null;
    if (cost === null) throw new Error('perceive: ComputaCo\'s answer has no cost');
    if (typeof answer.outline_hash !== 'string' || !/^[0-9a-f]{64}$/.test(answer.outline_hash)) throw new Error('perceive: ComputaCo\'s answer has no outline_hash');
    const kept = [];
    let refused = 0, first = null;
    const seen = new Set();
    for (const [i, values] of given.entries()) {
        const why = recordProblem(schema, values);
        if (why) {
            refused++;
            first ??= `record ${i}: ${why}`;
            continue;
        }
        const key = keyOf(cls, page.url, values);
        if (seen.has(key)) continue;
        seen.add(key);
        kept.push({
            key,
            class: cls,
            at,
            title: titleOf(values, cls),
            about: `page:${page.url}`,
            data: { values, page: page.url, outlineHash: answer.outline_hash, harness, cost },
            provenance: { cost: 0 },
        });
    }
    const perception = {
        key: `page.perception:${page.url}:${at}:${page.hash.slice(0, 16)}`,
        class: 'page.perception',
        at,
        title: `${page.url}: ${kept.length} ${cls} record(s) by ${harness}, $${cost}${refused ? `, ${refused} refused by the schema` : ''}`.slice(0, 500),
        about: `page:${page.url}`,
        data: {
            page: page.url,
            schema: cls,
            pageHash: `sha-256:${page.hash}`,
            outlineHash: answer.outline_hash,
            harness,
            cost,
            modelCalls: Number.isInteger(answer.model_calls) ? answer.model_calls : null,
            cpuMs: typeof answer.cpu_ms === 'number' ? answer.cpu_ms : null,
            records: kept.length,
            refused,
            firstRefused: first,
            note: typeof answer.note === 'string' ? answer.note.slice(0, 500) : null,
        },
        provenance: { cost },
    };
    return [perception, ...kept];
}

export default Object.freeze({
    id: 'perceive',
    describe: 'Any page with no feed or API, read into records of a declared JSON Schema by ComputaCo\'s page perception: robots.txt first, the page fetched here, perceived only when its bytes changed',
    classes: ['page.*'],
    terms: params => [params?.terms ?? 'page-unread'],
    needs: ['computaco.API_KEY'],
    optional: ['computaco.URL'],
    minEvery: '1h',
    params: { url: 'string?', urls: 'string[]?', schema: 'object', purpose: 'string', maxCost: 'number?', stylesheets: 'boolean?', terms: 'string?' },
    requests(params) {
        const urls = pagesOf(params);
        schemaOfParams(params.schema);
        if (typeof params.purpose !== 'string' || !params.purpose.trim() || params.purpose.length > PURPOSE_MAX) throw new Error(`perceive: purpose is one sentence of at most ${PURPOSE_MAX} characters`);
        if (params.maxCost !== undefined && !(typeof params.maxCost === 'number' && params.maxCost > 0 && params.maxCost <= 1)) throw new Error('perceive: maxCost is US dollars a page, more than 0 and at most 1');
        if (params.terms !== undefined && !Object.hasOwn(TERMS, params.terms)) throw new Error(`perceive: terms ${JSON.stringify(params.terms)} is not in the terms catalog (packages/domain/world/terms/)`);
        return [{ url: robotsUrlOf(urls[0]), headers: { accept: 'text/plain' }, optional: true }];
    },
    more(params, responses, ctx = {}) {
        const s = stage(params, responses, ctx);
        if (s.next === 'pages') return s.allowed.map(url => ({ url, headers: { accept: 'text/html,application/xhtml+xml' }, as: 'bytes' }));
        if (s.next === 'sheets') return s.sheetUrls.map(url => ({ url, headers: { accept: 'text/css' }, optional: true }));
        if (s.next !== 'perceive') return [];
        const secrets = ctx.secrets ?? {};
        const key = secrets['computaco.API_KEY'];
        if (!key) throw new Error('perceive: no computaco.API_KEY');
        const asks = s.changed.map(p => perceiveRequestOf(params, p, s.sheets));
        const one = asks.length === 1;
        return [{
            url: `${apiOf(secrets)}/v1/perceive${one ? '' : '/batch'}`,
            method: 'POST',
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(one ? asks[0] : { requests: asks }),
            // A refusal is this read's answer (a gap, parse says which), never a mark on the account: an over_budget page
            // is refused for its size, and another account would refuse it the same.
            optional: true,
        }];
    },
    parse(params, responses, ctx = {}) {
        const { cls } = schemaOfParams(params.schema);
        const robots = responses[0];
        // A robots.txt that did not answer, or answered a server error, allows nothing (RFC 9309): the read fails and
        // the next one asks again.
        if (!(robots?.status >= 200 && robots.status < 500)) throw new Error(`perceive: ${robots?.url ?? 'robots.txt'} answered HTTP ${robots?.status ?? 0}`);
        const s = stage(params, responses, ctx);
        if (!s.allowed.length) return { records: [], gap: { state: 'access_denied', reason: `robots.txt of ${new URL(pagesOf(params)[0]).origin} refuses the pages to commandagi or to an AI agent it names` } };
        if (s.next) throw new Error(`perceive: the read stopped before its ${s.next} round`);
        const last = hashesOf(ctx.watermark);
        const hashes = Object.fromEntries(s.pages.map(p => [p.url, p.changed ? last[p.url] : p.hash]).filter(([, h]) => h));
        const watermark = () => (Object.keys(hashes).length ? JSON.stringify(hashes) : undefined);
        const tooBig = s.pages.filter(p => p.changed && p.bytes > HTML_MAX);
        const bigGap = tooBig.length ? { state: 'not_observed', reason: `${tooBig.map(p => p.url).join(', ')}: more than the 8 MiB of HTML ComputaCo reads` } : null;
        // The read's time is the site's own: the Date header of a page, else of robots.txt.
        const stamp = [...s.pages.map(p => p.response), robots].map(r => Date.parse(r?.headers?.date ?? r?.headers?.Date ?? '')).find(Number.isFinite);
        if (!s.changed.length) {
            const mark = watermark();
            // Unchanged bytes: the page says there is nothing new, and no perception was asked.
            return { records: [], ...(bigGap ? { gap: bigGap } : { empty: true }), ...(mark ? { watermark: mark } : {}) };
        }
        if (stamp === undefined) throw new Error('perceive: no answer has a Date header, so the read has no time');
        const at = new Date(stamp).toISOString();
        const answer = s.answer;
        if (!ok(answer)) {
            const mark = watermark();
            return { records: [], gap: refusalOf(answer?.status, answer?.error ?? answer?.text), ...(mark ? { watermark: mark } : {}) };
        }
        let body;
        try { body = JSON.parse(answer.text); } catch { throw new Error('perceive: ComputaCo\'s answer is not JSON'); }
        const answers = s.changed.length === 1 ? [body] : body?.answers;
        if (!Array.isArray(answers) || answers.length !== s.changed.length) throw new Error(`perceive: ComputaCo answered ${Array.isArray(answers) ? answers.length : 'no'} reads for ${s.changed.length} pages`);
        const records = [];
        const refusals = [];
        for (const [i, page] of s.changed.entries()) {
            const a = answers[i];
            if (a?.error) {
                refusals.push(`${page.url}: ${a.error.code ?? 'refused'}${a.error.message ? ` (${a.error.message})` : ''}`);
                continue;
            }
            records.push(...recordsOfAnswer(params, cls, page, a, at));
            hashes[page.url] = page.hash;
        }
        const mark = watermark();
        const gap = refusals.length
            ? { state: 'not_observed', reason: `ComputaCo refused the perception of ${refusals.join('; ')}` }
            : bigGap;
        return { records, ...(gap ? { gap } : {}), ...(mark ? { watermark: mark } : {}) };
    },
});
