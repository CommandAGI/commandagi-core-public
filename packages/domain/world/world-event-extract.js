/**
 * The news extractor's pipeline (docs/world-events.md § the threads): the news readers' articles become world events
 * by a fixed program that asks a model once a batch, not by an agent loop.
 *
 *   group    the window's articles by structured fields only: the GDELT coded event that cites the article (its
 *            `sourceUrl` is the article's URL), else the article's day, country and theme. One article read by two
 *            readers (a country's and a theme's) is one item by its canonical URL.
 *   batch    the groups packed into batches of at most BATCH_ITEMS items, a group kept whole where it fits.
 *   ask      one model call a batch: the fixed system prompt (EXTRACT_SYSTEM: the taxonomy with its titles, the
 *            record's rules, the public-figure rule WE-1, the answer's JSON shape), in plain text, not JSON mode:
 *            JSON mode made the model answer `{"events":[]}` to 255 batches of 258 (2026-11-21, docs/next/world-events.md
 *            § the article pipeline's first measure). The answer is read by JSON's grammar (answerOfText).
 *   build    the answer's events as world events: the key, the sources (from the cited items' monitor, key, URL,
 *            outlet and terms), the first report, the provenance; the program never writes a word of them.
 *
 * Which article reports which happening is the model's judgment. No code here compares, scores or groups the words
 * of a headline (AGENTS.md § code): the headlines are only copied into the prompt. Pure: no clock, no I/O.
 */
import {
    ACTOR,
    BLOCS,
    CHOKEPOINTS,
    COUNTRY_M49,
    DOMAINS,
    EVENT_CLASS,
    EXTRACTOR_PROGRAM,
    PLACE,
    SUMMARY_MAX,
    TAXONOMY,
    eventKeyOf,
    seenOf,
    withDerived,
    worldEventProblems,
} from './world-events.js';

/** The most items one model call reads: about 2 000 input tokens of items, an answer well under the output cap. */
export const BATCH_ITEMS = 40;
/** The most characters of an item's headline and summary the prompt carries. */
const HEADLINE_MAX = 200;
const SUMMARY_IN_MAX = 240;

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ocid$|cmpid$|at_)/;
/** An article's canonical URL: its own canonical link, else its URL, without the fragment, the tracking parameters and a trailing slash. */
export function canonicalUrl(raw) {
    try {
        const u = new URL(String(raw));
        u.hash = '';
        for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
        u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
        return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch {
        return null;
    }
}

const folderPart = (monitor, root) => (String(monitor ?? '').startsWith(`${root}/`) ? String(monitor).slice(root.length + 1).split('/')[0] : null);
const isoTime = s => (Number.isFinite(Date.parse(String(s ?? ''))) ? new Date(Date.parse(String(s))).toISOString() : null);

/**
 * The window's items as the pipeline reads them: each article once by its canonical URL, with its readers, the GDELT
 * event that cites it, its day, country and theme (structured fields), its headline and summary (for the model only),
 * its first report and its terms. `news.event` records are read only for the article they cite; mapping them is the
 * GDELT mapper's (docs/next/world-events.md § the news extractor, cheaper, item 1).
 */
export function extractItems(items) {
    const cites = new Map();
    for (const r of items ?? []) {
        if (r?.class !== 'news.event') continue;
        const url = canonicalUrl(r.data?.sourceUrl);
        const id = String(r.data?.eventId ?? '');
        if (!url || !/^\d+$/.test(id)) continue;
        const was = cites.get(url);
        // One article may be cited by several coded events: the most mentioned names it.
        if (!was || (r.data?.mentions ?? 0) > was.mentions) cites.set(url, { eventId: id, key: r.key, monitor: r.monitor, url: r.data.sourceUrl, mentions: Number.isInteger(r.data?.mentions) ? r.data.mentions : 0, terms: r.terms ?? [] });
    }
    const byUrl = new Map();
    for (const r of items ?? []) {
        if (r?.class !== 'news.article') continue;
        const d = r.data ?? {};
        const url = canonicalUrl(d.canonicalUrl ?? d.url);
        // An article with no headline gives the model nothing to read: it is never a batch's item.
        const headline = String(d.headline ?? r.title ?? '').trim().slice(0, HEADLINE_MAX);
        if (!url || !d.outlet || !headline) continue;
        const reported = isoTime(d.publishedAt) ?? isoTime(d.seenAt) ?? isoTime(seenOf(r));
        if (!reported) continue;
        const country = (folderPart(r.monitor, 'news/countries') ?? d.outletCountry ?? '').toUpperCase() || null;
        const theme = folderPart(r.monitor, 'news/themes');
        const was = byUrl.get(url);
        if (was) {
            was.readers.push({ monitor: r.monitor, key: r.key, terms: r.terms ?? [] });
            was.country ??= country;
            was.theme ??= theme;
            if (reported < was.reportedAt) was.reportedAt = reported;
            continue;
        }
        byUrl.set(url, {
            url: d.url ?? url,
            canonical: url,
            outlet: String(d.outlet),
            day: reported.slice(0, 10),
            reportedAt: reported,
            country,
            theme,
            gdelt: cites.get(url) ?? null,
            headline,
            summary: d.summary ? String(d.summary).slice(0, SUMMARY_IN_MAX) : null,
            readers: [{ monitor: r.monitor, key: r.key, terms: r.terms ?? [] }],
        });
    }
    return [...byUrl.values()];
}

/** The group an item is in: its GDELT event, else its day, country and theme. Structured fields only. */
export const groupOf = it => (it.gdelt ? `gdelt:${it.gdelt.eventId}` : `${it.day}|${it.country ?? '-'}|${it.theme ?? '-'}`);

/** The items by group, in a stable order (the group's key, then the item's canonical URL). → [{ group, items }] */
export function extractGroups(items) {
    const groups = new Map();
    for (const it of extractItems(items)) {
        const g = groupOf(it);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(it);
    }
    return [...groups.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([group, list]) => ({ group, items: list.sort((a, b) => (a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0)) }));
}

/**
 * The groups packed into batches of at most `max` items: a group goes whole into the batch that has room for it,
 * and a group larger than a batch is cut into parts. → [{ groups: [{ group, items }] }]
 */
export function extractBatches(groups, max = BATCH_ITEMS) {
    const out = [];
    let cur = null, n = 0;
    const open = () => { cur = { groups: [] }; out.push(cur); n = 0; };
    for (const g of groups) {
        for (let i = 0; i < g.items.length; i += max) {
            const part = g.items.slice(i, i + max);
            if (!cur || n + part.length > max) open();
            cur.groups.push({ group: g.group, items: part });
            n += part.length;
        }
    }
    return out;
}

/** A batch's items in order: the model cites them by their number, from 1. */
export const batchItems = batch => batch.groups.flatMap(g => g.items);

const lifecycleWords = { measure: 'announced, in-effect or rescinded', happening: 'occurred or ongoing', process: 'announced, ongoing, occurred (ended) or rescinded (called off)' };
/** The answer's shape, as the prompt shows it: one line of JSON with each field's rule in its place. */
const ANSWER_SHAPE = '{"events":[{"title":"…","summary":"…","type":"<domain.kind of the taxonomy>","status":"<a status of its lifecycle>","scope":"global|regional|national|local","reach":"global|regional|national|local","region":"<m49:001 for global; m49:<code> or bloc:<id> for regional; iso3:<code> for national; iso3166-2:<CC>-<code> for local>","country":"<iso3:<code> or \\"\\">","actors":[{"id":"…","role":"…","label":"…","office":"<a person\'s public office>"}],"places":[{"id":"…","label":"…"}],"occurredAt":"yyyy-mm-dd","confidence":0.6,"confidenceWhy":"…","sources":[<item numbers>]}]}';

/**
 * The pipeline's one system prompt: the taxonomy, the record's rules, the public-figure rule and the answer's shape.
 * Fixed, so every batch sends the same bytes first. Sent without JSON mode: constrained to the schema, Llama 3.3 70B
 * on Workers AI answered no event for batches whose items report many (measured 2026-11-21).
 */
export const EXTRACT_SYSTEM = [
    'You read news items and write the world events they report, as JSON of the shape given at the end.',
    '',
    'An event is one thing that happened in the world, of one type of this taxonomy (type: what it is; lifecycle: its statuses):',
    ...DOMAINS.map(d => `${d}:\n${Object.entries(TAXONOMY[d]).map(([k, v]) => `  ${d}.${k} (${v.lifecycle}): ${v.title}`).join('\n')}`),
    `Statuses: a measure is ${lifecycleWords.measure}; a happening ${lifecycleWords.happening}; a process ${lifecycleWords.process}.`,
    '',
    'Rules:',
    '- Several items that report one happening are ONE event: list every item number that reports it in `sources`. An item that reports no happening of the taxonomy gives no event. Leave out opinion, analysis, features, forecasts, a statement that nothing was done, and coverage itself.',
    '- Items are grouped by structured fields (the GDELT event that cites them, else their day, country and theme); a group is a hint, not a happening: judge each item.',
    `- title: one line in English in your own words, never a copied headline. summary: one or two sentences in English, at most ${SUMMARY_MAX} characters.`,
    '- scope is where the event acts, with its region: global names m49:001; regional an M49 region (m49:150 Europe, m49:142 Asia, m49:002 Africa, m49:019 Americas, m49:009 Oceania, m49:145 Western Asia …) or a bloc (' + Object.keys(BLOCS).map(b => `bloc:${b}`).join(', ') + '); national a country as iso3:<ISO 3166-1 alpha-3> (iso3:USA); local a subdivision iso3166-2:<CC>-<code> (iso3166-2:US-CA) with country iso3:<code>. A central bank\'s decision is national; an EU tariff regional. A country code has three letters: iso3:UKR, never iso3:UA.',
    '- reach is how far it was read, the same four levels: a story only local outlets carry is local; one read worldwide is global.',
    '- country: the country it acts in (iso3:<code>), or "" when it acts in no one country.',
    '- actors: { id, role, label } with label the name a person writes. id is iso3:<code> for a state, bloc:<id>, org:<slug of a-z 0-9 . -> for an organisation or company (org:federal-reserve, org:nvidia), outlet:<slug>, platform:<slug>, or person:<slug> ONLY for a public office-holder, with office (the office held).',
    '- The public-figure rule (WE-1): name no private person. A person who holds no public office is not an actor at all; leave them out of actors and out of the title and summary.',
    '- places: { id, label }: iso3:<code>, iso3166-2:<CC>-<code>, or a chokepoint (' + Object.keys(CHOKEPOINTS).map(c => `place:${c}`).join(', ') + ').',
    '- occurredAt: the day it happened (yyyy-mm-dd), as the items say; never later than the first item\'s day unless the status is announced (a measure that takes effect later).',
    '- confidence: between 0.05 and 0.95, how sure you are it happened as stated. Two independent outlets or the party\'s own record: 0.8 or more; one outlet: about 0.6. confidenceWhy: what it rests on, in a few words.',
    '',
    // No line offers the empty answer: with one ("answer { events: [] } when …") the model took it for batches whose
    // items report many happenings, most of all batches in Japanese or Arabic (measured 2026-11-21).
    'Read the items one by one, in whatever language each is in. Then answer with one JSON object and nothing else, of this shape:',
    ANSWER_SHAPE,
].join('\n');

/**
 * The model's text answer as JSON: the object from its first `{` to its last `}` (a model may wrap it in a code
 * fence), parsed by JSON's grammar. → the parsed value, or null when the text holds no JSON object.
 */
export function answerOfText(text) {
    if (text && typeof text === 'object') return text;
    const s = String(text ?? '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
        return JSON.parse(s.slice(a, b + 1));
    } catch {
        return null;
    }
}

/** One batch as the user message: each group's structured fields, then its items, numbered from 1. */
export function batchPrompt(batch) {
    const lines = [];
    let n = 0;
    for (const g of batch.groups) {
        const it0 = g.items[0];
        lines.push(it0.gdelt ? `## GDELT event ${it0.gdelt.eventId} (${it0.gdelt.mentions} mentions)` : `## day ${it0.day}, country ${it0.country ?? 'unknown'}${it0.theme ? `, theme ${it0.theme}` : ''}`);
        for (const it of g.items) {
            n += 1;
            lines.push(`[${n}] ${it.day} | ${it.outlet}${it.country ? ` | ${it.country}` : ''} | ${it.headline}${it.summary ? ` — ${it.summary}` : ''}`);
        }
    }
    return `${n} items:\n${lines.join('\n')}`;
}

/** A short stable hash (FNV-1a, two seeds) in base 36: an event's slug from the keys of the items it rests on. */
function stableHash(s) {
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    }
    return a.toString(36).padStart(7, '0') + b.toString(36).padStart(7, '0');
}

/** Whether an actor or a place id names a thing the catalogs know; the model may write one they do not. */
function knownActor(a) {
    const id = String(a?.id ?? '');
    if (!ACTOR.test(id) || typeof a?.label !== 'string' || !a.label.trim() || typeof a?.role !== 'string' || !a.role.trim()) return false;
    if (id.startsWith('iso3:')) return !!COUNTRY_M49[id.slice(5)];
    if (id.startsWith('bloc:')) return !!BLOCS[id.slice(5)];
    if (id.startsWith('person:')) return typeof a.office === 'string' && a.office.trim() !== '';
    // A wikidata id the model wrote may name anyone or nothing, and a model cannot show a human is a public figure (WE-1).
    return !id.startsWith('wikidata:');
}
export function knownPlace(p) {
    const id = String(p?.id ?? '');
    if (!PLACE.test(id) || typeof p?.label !== 'string' || !p.label.trim()) return false;
    if (id.startsWith('iso3:')) return !!COUNTRY_M49[id.slice(5)];
    if (id.startsWith('place:')) return !!CHOKEPOINTS[id.slice(6)];
    return !id.startsWith('wikidata:') && !id.startsWith('geonames:');
}

/**
 * A batch's answer as world events, each checked (`worldEventProblems`): → { events, dropped: [{ title?, why }], trimmed }.
 * `window` ({ since, until }) is the window the pipeline read, kept in the provenance: a later write of the event (the
 * review's links, a merge) moves its `extractedAt`, never its window, so the next window starts at `window.until`.
 * `answer` is the model's parsed JSON (or anything: what is not an answer drops the batch with its reason). An event
 * that fails a check is dropped with its first problem; an actor or a place the catalogs do not know is left out of
 * its event (`trimmed`). Nothing here reads the items' words.
 */
export function eventsOfAnswer(answer, batch, { model, extractedAt, window = null }) {
    const items = batchItems(batch);
    const dropped = [];
    if (!answer || typeof answer !== 'object' || !Array.isArray(answer.events)) return { events: [], dropped: [{ why: 'the answer is not { events: [...] }' }], trimmed: 0 };
    const events = [], keys = new Set();
    let trimmed = 0;
    for (const e of answer.events) {
        const title = typeof e?.title === 'string' ? e.title.trim() : '';
        const cited = [...new Set((Array.isArray(e?.sources) ? e.sources : []).filter(i => Number.isInteger(i) && i >= 1 && i <= items.length))].sort((a, b) => a - b).map(i => items[i - 1]);
        if (!cited.length) { dropped.push({ title, why: 'it cites no item of the batch' }); continue; }
        const [domain, kind] = String(e?.type ?? '').split('.');
        if (!TAXONOMY[domain]?.[kind]) { dropped.push({ title, why: `type ${e?.type} is not of the taxonomy` }); continue; }
        const day = String(e?.occurredAt ?? '').slice(0, 10);
        const slug = `n-${stableHash(cited.flatMap(it => it.readers.map(r => r.key)).sort().join('\n'))}`;
        const key = eventKeyOf({ day, domain, kind, slug });
        if (keys.has(key)) { dropped.push({ title, why: `${key}: the batch has an event of this type on these items already` }); continue; }
        const actors = (Array.isArray(e?.actors) ? e.actors : []).filter(knownActor).map(a => ({ id: a.id, role: a.role, label: a.label, ...(a.id.startsWith('person:') ? { office: a.office } : {}) }));
        const places = (Array.isArray(e?.places) ? e.places : []).filter(knownPlace).map(p => ({ id: p.id, label: p.label }));
        const sources = [];
        const seenSource = new Set();
        for (const it of cited) {
            const first = it.readers[0];
            if (!seenSource.has(first.key)) { seenSource.add(first.key); sources.push({ kind: 'article', url: it.url, monitor: first.monitor, key: first.key, outlet: it.outlet, publishedAt: it.reportedAt, terms: first.terms }); }
            const g = it.gdelt;
            if (g && !seenSource.has(g.key)) { seenSource.add(g.key); sources.push({ kind: 'gdelt-event', url: g.url, monitor: g.monitor, key: g.key, eventId: g.eventId, mentions: g.mentions, terms: g.terms }); }
        }
        const summary = typeof e?.summary === 'string' && e.summary.trim() ? e.summary.trim() : undefined;
        const r = withDerived({
            key, about: key, class: EVENT_CLASS, at: day, title,
            data: {
                // A global event's region is the world by the record's rule, whatever word the model put there.
                scope: e?.scope, reach: e?.reach, region: e?.scope === 'global' ? 'm49:001' : e?.region,
                ...(e?.scope === 'local' && e?.country ? { country: e.country } : {}),
                domain, kind, status: e?.status, actors, places,
                occurredAt: day, reportedAt: cited.map(it => it.reportedAt).sort()[0],
                confidence: e?.confidence, confidenceWhy: typeof e?.confidenceWhy === 'string' ? e.confidenceWhy.trim() : '',
                ...(summary ? { summary } : {}),
                narratives: [], series: [],
            },
            sources,
            provenance: { source: 'event-extractor', via: 'model', reader: `model:${model}`, program: EXTRACTOR_PROGRAM, extractedAt, ...(window ? { window } : {}) },
        });
        const problems = worldEventProblems(r);
        if (problems.length) { dropped.push({ title, key, why: problems[0], problems: problems.length }); continue; }
        keys.add(key);
        trimmed += (e?.actors?.length ?? 0) - actors.length + (e?.places?.length ?? 0) - places.length;
        events.push(r);
    }
    return { events, dropped, trimmed };
}
