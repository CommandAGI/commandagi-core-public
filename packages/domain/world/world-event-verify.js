/**
 * The article pipeline's verify step (docs/world-events.md § the threads, step 4): each proposed event is checked once
 * against the article it was read from, and the day it HAPPENED is taken from the article's own words.
 *
 *   source   the event's first cited article that may be read: its terms are not held (terms.js HELD_READS) and its
 *            site's robots.txt lets us read the page (robotsVerdict). None: the event is dropped.
 *   read     the page once. Its published time and its lead come from the HTML's structure (articleOfHtml): the
 *            published-time metadata (meta, JSON-LD, a <time datetime>), the dateline element, the first paragraphs
 *            of the article element. No code reads the words for meaning (AGENTS.md § code).
 *   ask      one model call with a fixed prompt (VERIFY_SYSTEM): the published date as a known fact, the event, the
 *            lead. The model names the happening's doer and its own verb, says whether it is only words and whether
 *            the article reports it as fact, quotes how the article states the day of THAT verb (`dayPhrase`) and says
 *            what kind of phrase it is.
 *   apply    the program refuses by the answer's closed fields (deedRefusal): a verb of telling (`verbKind`), only
 *            words, not confirmed, a day phrase of another verb (`dayOf`). No code reads the `verb` word itself. The quoted phrase must stand in the article text the
 *            prompt carried (phraseInArticle: a substring, whitespace aside). Then it resolves the day from the
 *            phrase's kind (applyVerification): `today` is the published day,
 *            `yesterday` the day before, a weekday the latest such day on or before it; a date or a relative phrase
 *            is the model's day. An event whose day is the published day while its phrase is relative, and an event
 *            whose article states no day, are refused: a report's day never passes as the happening's. The answer's
 *            kind and place replace the proposed ones; the event is checked again (worldEventProblems).
 *
 * The record keeps only the corrected fields and the quoted phrase (provenance.verified): never the article's words.
 * Pure: no clock, no I/O.
 */
import { TAXONOMY, eventKeyOf, sourcePublic, withDerived, worldEventProblems } from './world-events.js';
import { HELD_READS, TERMS } from './terms.js';
import { robotsVerdict } from './sources/program-page.js';
import { answerOfText, knownPlace } from './world-event-extract.js';
import { decodeEntities, plain } from './sources/text.js';

/** The most characters of the article's lead the prompt carries: about 350 tokens. */
export const LEAD_MAX = 1200;
/** The most days before its article's published day a verified happening may be. */
export const RECENT_DAYS = 7;
/** The fewest characters a paragraph of the lead has: shorter blocks are bylines, captions and labels. */
const PARAGRAPH_MIN = 60;

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const attrOf = (tag, name) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return m ? decodeEntities(m[1] ?? m[2] ?? m[3]) : null;
};
const stripped = html => String(html ?? '').replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');

/** The meta names and properties that hold an article's published time, in the order they are trusted. */
const PUBLISHED_META = ['article:published_time', 'datepublished', 'og:published_time', 'parsely-pub-date', 'pubdate', 'publishdate', 'publish-date', 'sailthru.date', 'dc.date.issued', 'dcterms.created', 'dc.date', 'date'];

/** A published time as written: an ISO time with or without an offset, or a day. → { at (ISO UTC), day (the day as the article writes it) } or null. */
export function publishedOf(raw) {
    const s = String(raw ?? '').trim();
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})?)?/.exec(s);
    if (!m) return null;
    if (!m[2]) return Number.isFinite(Date.parse(m[1])) ? { at: `${m[1]}T00:00:00.000Z`, day: m[1] } : null;
    const zone = m[3] ? (m[3] === 'Z' ? 'Z' : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : 'Z';
    const t = Date.parse(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}${zone}`);
    // The day is the article's own: an Asahi item of 05:00 +09:00 is of that Japanese day, whatever UTC's day is.
    return Number.isFinite(t) ? { at: new Date(t).toISOString(), day: m[1] } : null;
}

function jsonLdPublished(html) {
    for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
        let doc;
        try { doc = JSON.parse(m[1].trim()); } catch { continue; }
        const stack = [doc];
        while (stack.length) {
            const n = stack.shift();
            if (Array.isArray(n)) { stack.push(...n); continue; }
            if (!n || typeof n !== 'object') continue;
            if (typeof n.datePublished === 'string' && publishedOf(n.datePublished)) return n.datePublished;
            if (n['@graph']) stack.push(n['@graph']);
            if (n.mainEntity) stack.push(n.mainEntity);
        }
    }
    return null;
}

/** The first element of `html` whose class or itemprop names the dateline: its text, or null. */
function datelineOf(html) {
    const m = /<([a-z][a-z0-9]*)\b([^>]*\b(?:class|itemprop)\s*=\s*["'][^"']*dateline[^"']*["'][^>]*)>([\s\S]*?)<\/\1\s*>/i.exec(html);
    const t = m ? plain(m[3]) : '';
    return t && t.length <= 200 ? t : null;
}

/** The region of the page that holds the article: its first <article>, else <main>, else <body>, else the page. */
function articleRegion(html) {
    for (const tag of ['article', 'main', 'body']) {
        const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(html);
        if (m && /<p\b/i.test(m[1])) return m[1];
    }
    return html;
}

/**
 * An article page's own words, by its HTML's structure: → { headline, publishedAt, publishedDay, publishedFrom,
 * dateline, lead }. `publishedFrom` names where the time was read (`meta:<name>`, `json-ld`, `time`); null when the page
 * holds none. The lead is the first paragraphs of the article region (header, navigation, asides, figures and forms
 * left out), each of at least PARAGRAPH_MIN characters, up to LEAD_MAX characters.
 */
export function articleOfHtml(html) {
    const page = stripped(html);
    let published = null, from = null;
    const metas = [...page.matchAll(/<meta\b[^>]*>/gi)].map(m => m[0]);
    for (const name of PUBLISHED_META) {
        const tag = metas.find(t => [attrOf(t, 'property'), attrOf(t, 'name'), attrOf(t, 'itemprop')].some(v => v?.toLowerCase() === name));
        const p = tag ? publishedOf(attrOf(tag, 'content')) : null;
        if (p) { published = p; from = `meta:${name}`; break; }
    }
    if (!published) {
        const ld = jsonLdPublished(String(html ?? ''));
        if (ld) { published = publishedOf(ld); from = 'json-ld'; }
    }
    const region = articleRegion(page);
    if (!published) {
        const tag = /<time\b[^>]*\bdatetime\s*=[^>]*>/i.exec(region)?.[0] ?? /<time\b[^>]*\bdatetime\s*=[^>]*>/i.exec(page)?.[0];
        const p = tag ? publishedOf(attrOf(tag, 'datetime')) : null;
        if (p) { published = p; from = 'time'; }
    }
    const og = metas.find(t => attrOf(t, 'property')?.toLowerCase() === 'og:title');
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(region)?.[1] ?? /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(page)?.[1];
    const headline = (og ? attrOf(og, 'content')?.trim() : null) || (h1 ? plain(h1) : null) || null;
    const body = region.replace(/<(header|nav|aside|figure|figcaption|form|footer|button)\b[\s\S]*?<\/\1\s*>/gi, ' ');
    const lead = [];
    let n = 0;
    for (const m of body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)) {
        const t = plain(m[1]);
        if (t.length < PARAGRAPH_MIN || lead.includes(t)) continue;
        // Each paragraph after the first costs its line break too.
        const room = LEAD_MAX - n - (lead.length ? 1 : 0);
        lead.push(t.length > room ? t.slice(0, Math.max(0, room)) : t);
        n += Math.min(t.length, room) + (lead.length > 1 ? 1 : 0);
        if (n >= LEAD_MAX) break;
    }
    return { headline, publishedAt: published?.at ?? null, publishedDay: published?.day ?? null, publishedFrom: from, dateline: datelineOf(page), lead: lead.join('\n') };
}

const URL_RE = /^https?:\/\//;
/** Whether a source's terms let a program read its page: none of them is held or read by a person only. */
export const termsMayRead = terms => !(terms ?? []).some(id => HELD_READS.includes(TERMS[id]?.reads));

/**
 * The event's article sources in the order it cites them, each with whether its terms let us read it. The verify step
 * reads the first whose terms and robots.txt allow it; robots.txt is the step's to fetch.
 */
export function verifySources(event) {
    return (event?.sources ?? []).filter(s => s?.kind === 'article' && URL_RE.test(String(s.url ?? ''))).map(s => ({ url: s.url, outlet: s.outlet, publishedAt: s.publishedAt ?? null, terms: s.terms ?? [], mayRead: termsMayRead(s.terms) }));
}
export { robotsVerdict };

/**
 * Whether an event none of whose articles may be read stays as proposed: it does when another of its sources (not an
 * article whose terms forbid reading) may be passed on. It keeps no `verified`.
 */
export const keptUnread = event => (event?.sources ?? []).filter(s => !(s?.kind === 'article' && !termsMayRead(s.terms))).some(sourcePublic);

/** The articles' URLs by origin, each origin's paths (path and query) in order: robots.txt is read once an origin. */
export function originsOf(urls) {
    const out = new Map();
    for (const raw of urls) {
        let u;
        try { u = new URL(String(raw)); } catch { continue; }
        if (!/^https?:$/.test(u.protocol)) continue;
        if (!out.has(u.origin)) out.set(u.origin, []);
        out.get(u.origin).push(`${u.pathname}${u.search}`);
    }
    return out;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_KINDS = ['today', 'yesterday', 'weekday', 'date', 'relative', 'none'];
const dayPlus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The verify step's one system prompt. Fixed, so every call sends the same bytes first. The model quotes the
 * article's words for the day and names the phrase's kind; the program, not the model, counts the days.
 */
export const VERIFY_SYSTEM = [
    'You check one proposed world event against the article it was read from: the article\'s published date (a known fact), its headline and its first paragraphs.',
    'Answer with one JSON object and nothing else:',
    '{"happening":true,"why":"…","doer":"…","verb":"…","verbKind":"deed|telling","words":false,"confirmed":true,"dayPhrase":"…","dayOf":"happening|report|other","dayIs":"today|yesterday|weekday|date|relative|none","weekday":"","occurredAt":"yyyy-mm-dd","type":"<domain.kind>","scope":"global|regional|national|local","region":"…","country":"…","places":[{"id":"…","label":"…"}]}',
    '',
    'Rules:',
    '- happening: false when the article reports no single thing that happened: commentary, analysis, an interview, a forecast, a warning, a statistic or a total over a period, a person\'s remarks or views, a denial, a call or demand, a claim nobody confirmed, a plan not yet decided, or a thing that will happen after the published date. Also false when the article does not report what the proposed title and summary say. why: a few words.',
    '- doer and verb: who did the happening, and its own verb, in English, one word, past tense ("arrested", "struck", "signed", "cut", "won", "collapsed"). The happening\'s verb, not the verb of telling about it. When the happening is a decision made by being declared (a law signed, a rate set, a ban imposed), the verb is that act ("signed", "set", "imposed").',
    '- verbKind: telling when that verb tells of something (said, announced, reported, warned); else deed.',
    '- words: true when the happening is only someone\'s words: a remark, a statement, a denial, a warning, a threat, a promise, a call or demand, an accusation. false when it is a deed or a decision that took effect.',
    '- confirmed: false when the article gives it as alleged, unconfirmed, a claim, a rumour, or "according to sources"; true when the article reports it as fact.',
    '- dayPhrase: copy, word for word in the article\'s language, the words attached to THAT verb that say when the happening took place ("on Tuesday", "yesterday", "on 18 November", "this morning"). Copy them exactly as they stand in the article text given: the program looks for them there. Words attached to a verb of telling ("said on Friday", "confirmed on Saturday", "informó este viernes") are not the happening\'s day; nor is a day it was planned for. A charge, a verdict or an arrest has its own day, not the day of the older happening it is about. The published date is not a day phrase. A month or a year alone is not a day. When the article gives none: "no day stated".',
    '- dayOf: which verb of the article\'s sentence the day phrase belongs to. happening: the happening\'s own verb ("troops struck the camp on Friday"). report: a verb of telling, in any language ("JPMorgan said on Thursday that hackers accessed data", "the ministry announced on Friday that he died", "informó este viernes", "anunciou nesta sexta-feira", "ανακοίνωσε χθες"). other: any other verb (a body "was found on Thursday" in an article about an attack; she "appeared in court on Thursday" in an article about an indictment). "other" when no day is stated. When the article gives no day for the happening itself, only the day it was said, confirmed, announced or disclosed ("JPMorgan said on Thursday it had learned that vendors were attacked", "a deputy director confirmed on the 19th that money was stolen"), dayOf is report.',
    '- dayIs: today (the phrase says today, this morning, tonight); yesterday; weekday (it names a day of the week, with or without a date); date (a calendar date and no weekday); relative (any other phrase: "two days ago"); none (no day stated, or only a month or a year).',
    '- weekday as dayIs only when the phrase itself names a day of the week (Friday, viernes, 週五). A phrase with a calendar date and no day of the week ("11月20日下午", "20 Nov", "今（20）日") is date, and weekday is "".',
    '- weekday: the day of the week the phrase names, in English ("friday"), whatever dayIs is; "" when it names none.',
    '- occurredAt: the day it happened, the phrase resolved against the published date; for none, the published date.',
    '- type: the proposed type, unless another type of the list given fits the happening better.',
    '- scope, region, country and places: where it happened, as the article says. region is m49:001 for global, an M49 region (m49:150) or bloc:<id> for regional, iso3:<ISO 3166-1 alpha-3> for national, iso3166-2:<CC>-<code> for local; country is iso3:<code> or "". places: { id: iso3:<code> or iso3166-2:<CC>-<code>, label }. The outlet\'s country is not the place.',
].join('\n');

/** One verify call's user message: the published date, the proposed event (its type list: its domain's kinds), the article. */
export function verifyPrompt(event, article) {
    const d = event?.data ?? {};
    const kinds = Object.keys(TAXONOMY[d.domain] ?? {}).map(k => `${d.domain}.${k}`).join(', ');
    return [
        `Published: ${article.publishedDay}${article.publishedAt ? ` (${article.publishedAt})` : ''}`,
        '',
        'The proposed event:',
        JSON.stringify({ title: event.title, summary: d.summary ?? '', type: `${d.domain}.${d.kind}`, occurredAt: d.occurredAt, scope: d.scope, region: d.region, country: d.country ?? '', places: (d.places ?? []).map(p => ({ id: p.id, label: p.label })) }),
        `Types of the list: ${kinds}`,
        '',
        'The article:',
        `Headline: ${article.headline ?? ''}`,
        ...(article.dateline ? [`Dateline: ${article.dateline}`] : []),
        article.lead,
    ].join('\n');
}

/**
 * The day the answer says it happened, resolved by the program from the phrase's kind and the published day.
 * → { day } or { refused: why }.
 */
export function resolvedDay(answer, publishedDay) {
    const kind = String(answer?.dayIs ?? '').toLowerCase();
    if (!DAY_KINDS.includes(kind)) return { refused: `dayIs ${answer?.dayIs} is not one of ${DAY_KINDS.join(', ')}` };
    if (kind === 'none') return { refused: 'the article states no day for it' };
    if (kind === 'today') return { day: publishedDay };
    if (kind === 'yesterday') return { day: dayPlus(publishedDay, -1) };
    // A named weekday is counted by the program, also when the phrase gives a date too ("last Saturday (14)"): the
    // model's count of a date was a day off as often as a weekday's (2026-11-21).
    const w = WEEKDAYS.indexOf(String(answer?.weekday ?? '').toLowerCase().trim());
    const said = String(answer?.occurredAt ?? '').slice(0, 10);
    // A date whose own weekday is the one named stands as written (an older happening: "Thursday, 19 November").
    const dateAgrees = DAY.test(said) && w >= 0 && new Date(`${said}T00:00:00Z`).getUTCDay() === w;
    if (kind === 'weekday' || (kind === 'date' && w >= 0 && !dateAgrees)) {
        if (w < 0) return { refused: `weekday ${answer?.weekday} is not a day of the week` };
        const back = (new Date(`${publishedDay}T00:00:00Z`).getUTCDay() - w + 7) % 7;
        return { day: dayPlus(publishedDay, -back) };
    }
    // A relative phrase ("this week", "in January") names no one day: the model's count of it was wrong as often as
    // right (2026-11-21), and resolved to the published day it is the report's day, not the happening's.
    if (kind === 'relative') return { refused: 'a relative day phrase names no one day' };
    const day = String(answer?.occurredAt ?? '').slice(0, 10);
    if (!DAY.test(day) || !Number.isFinite(Date.parse(day))) return { refused: `occurredAt ${answer?.occurredAt} is not a day` };
    return { day };
}

/**
 * The kinds of the happening's verb (the answer's closed field `verbKind`). A verb of telling is the report of
 * something, not the thing: no kind of the taxonomy is an act of telling, so the program refuses every `telling`. The
 * free-text `verb` is kept in provenance and never read by code (AGENTS.md § code: no keyword lists over free text).
 */
export const VERB_KINDS = ['deed', 'telling'];

/** Whitespace runs as one space: the only change the phrase check allows between the model's quote and the article. */
const spaced = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Whether the answer's happening is a deed the article reports as fact: its verb is a deed (`verbKind`), not only words, confirmed, and its day phrase belongs to that verb (`dayOf`, a closed field: happening, report,
 * other). → null, or why it is refused.
 */
export function deedRefusal(answer) {
    const verb = String(answer?.verb ?? '').trim().toLowerCase();
    if (!verb) return 'the answer names no verb of the happening';
    if (answer.verbKind === 'telling') return `its verb is a verb of telling (${verb}): a report, not a happening`;
    if (answer.verbKind !== 'deed') return `verbKind ${answer.verbKind} is not one of ${VERB_KINDS.join(', ')}`;
    if (answer.words !== false) return 'it is only words (a remark, a denial, a warning, a call)';
    if (answer.confirmed !== true) return 'the article does not report it as confirmed';
    // The day phrase is the happening's only when it belongs to the happening's own verb: "said on Thursday that
    // hackers accessed" dates the saying (2026-11-21: 8 of the 14 failures of 60 were such a day). A closed field.
    if (answer.dayOf !== 'happening') return answer.dayOf === 'report' ? 'its day phrase is the day of a report of it' : 'its day phrase belongs to another verb than the happening\'s';
    return null;
}

/** Whether the quoted day phrase stands in the article text the prompt carried (headline, dateline, lead): an exact substring, whitespace aside. */
export const phraseInArticle = (phrase, article) => {
    const p = spaced(phrase);
    return p.length > 0 && [article?.headline, article?.dateline, article?.lead].some(t => spaced(t).includes(p));
};

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The event as the verify answer has it: → { event, changed } or { refused: why }. `verified` is what provenance
 * keeps ({ url, at, model, publishedFrom }); the program adds `dayPhrase`, `dayIs` and `changed`. The answer's words
 * other than the day phrase never enter the record.
 */
export function applyVerification(event, answer, article, verified) {
    if (!answer || typeof answer !== 'object') return { refused: 'the answer is not JSON' };
    if (answer.happening !== true) return { refused: `not a happening${typeof answer.why === 'string' && answer.why.trim() ? `: ${answer.why.trim().slice(0, 160)}` : ''}` };
    if (!article.publishedDay) return { refused: 'the article has no published day' };
    // A day after the published day is a thing that has not happened yet, whatever the phrase's kind says.
    const said = String(answer.occurredAt ?? '').slice(0, 10);
    if (DAY.test(said) && said > article.publishedDay) return { refused: 'its day is after the published day: it has not happened yet' };
    const deed = deedRefusal(answer);
    if (deed) return { refused: deed };
    const r = resolvedDay(answer, article.publishedDay);
    if (r.refused) return r;
    // The phrase the day was counted from is the article's: a phrase the model made up never sets a day.
    if (!phraseInArticle(answer.dayPhrase, article)) return { refused: 'the day phrase is not in the article' };
    if (r.day > article.publishedDay) return { refused: 'its day is after the published day: it has not happened yet' };
    // A day more than a week before the article is the background of the report, not the window's news; and a month
    // or a year alone the model wrote as its first day ("in October" as the 1st, 2026-11-21) lands here.
    if (r.day < dayPlus(article.publishedDay, -RECENT_DAYS)) return { refused: `its day is more than ${RECENT_DAYS} days before the published day` };
    const d = event.data;
    const [domain, kind] = String(answer.type ?? '').split('.');
    const typeOk = domain === d.domain && TAXONOMY[domain]?.[kind];
    const next = { ...d, occurredAt: r.day };
    if (typeOk) next.kind = kind;
    // The kind's lifecycle may differ: a status the new kind's lifecycle lacks is checked below and refuses the event.
    if (['global', 'regional', 'national', 'local'].includes(answer.scope) && typeof answer.region === 'string') {
        next.scope = answer.scope;
        next.region = answer.scope === 'global' ? 'm49:001' : answer.region;
        if (answer.scope === 'local' && /^iso3:[A-Z]{3}$/.test(String(answer.country ?? ''))) next.country = answer.country;
        else delete next.country;
    }
    if (Array.isArray(answer.places)) next.places = answer.places.filter(knownPlace).map(p => ({ id: p.id, label: p.label.trim() }));
    const changed = ['occurredAt', 'kind', 'scope', 'region', 'country', 'places'].filter(k => !sameJson(next[k], d[k]) && !(k === 'places' && sameJson(next.places?.map(p => p.id), d.places?.map(p => p.id))));
    if (!changed.includes('places')) next.places = d.places;
    const slug = String(event.key).split(':').slice(3).join(':');
    const key = eventKeyOf({ day: r.day, domain: d.domain, kind: next.kind, slug });
    const dayPhrase = typeof answer.dayPhrase === 'string' ? answer.dayPhrase.trim().slice(0, 120) : '';
    const out = withDerived({
        ...event, key, about: key, at: r.day, data: next,
        provenance: { ...event.provenance, verified: { ...verified, verb: String(answer.verb).trim().toLowerCase().slice(0, 40), dayPhrase, dayIs: String(answer.dayIs).toLowerCase(), changed } },
    });
    let problems = worldEventProblems(out);
    // A place the answer names in a shape the record refuses (a national scope with a region's code) keeps the
    // proposed place: the day and the kind are what the step is for.
    const placed = ['scope', 'region', 'country', 'places'];
    if (problems.length && changed.some(k => placed.includes(k))) {
        const kept = withDerived({ ...out, data: { ...next, scope: d.scope, region: d.region, places: d.places, ...(d.country !== undefined ? { country: d.country } : {}) }, provenance: { ...out.provenance, verified: { ...out.provenance.verified, changed: changed.filter(k => !placed.includes(k)) } } });
        if (d.country === undefined) delete kept.data.country;
        if (!worldEventProblems(kept).length) return { event: kept, changed: kept.provenance.verified.changed };
        problems = worldEventProblems(kept);
    }
    if (problems.length) return { refused: `the verified event fails a check: ${problems[0]}` };
    return { event: out, changed };
}

export { answerOfText };
