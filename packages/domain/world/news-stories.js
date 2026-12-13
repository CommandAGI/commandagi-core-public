/**
 * News stories (docs/news-app.md): one story is every article of the news readers that reports one thing, from every
 * outlet that reported it. A world event is a verified happening with a day (docs/world-events.md); a story is the
 * coverage itself: who wrote about it, where, and in what words. The news app reads stories.
 *
 *   items     the readers' `news.article` records, once an article by its canonical URL, only those whose terms let
 *             them be passed on (`sourcePublic`): a story is public, so an article of a private feed is never in one.
 *   assign    which article reports which story is a model's judgment in two steps. An embedding model reads each
 *             headline; this program compares the vectors (`assignChunk`: the nearest held article's story, else a
 *             new story). Then the story's model (`STORY_SYSTEM`) reads the headlines of a story of two outlets or
 *             more and says which of them report the same thing (`same`); the others leave the story.
 *   words     the same model call writes the story's own title and summary (never an outlet's headline), its
 *             section, its countries, and the people, organisations and subjects it names: closed or labelled fields.
 *   rank      top stories by coverage and time; a person's stories by what they follow, read and saved, each with the
 *             reason it is shown (`recommend`). Structured fields only.
 *
 * No code here reads the words of a headline (AGENTS.md § code): they are copied into a prompt, or shown with their
 * outlet's name and link. Pure: no clock, no I/O.
 */
import { COUNTRIES, countryName, countryPoint } from './countries.js';
import { canonicalUrl } from './world-event-extract.js';
import { seenOf, sourcePublic } from './world-events.js';
import { mediaProblems } from './world-event-media.js';

export const STORY_CLASS = 'news.story';
export const STORY_RULE = 'docs/news-app.md § the story';
export const STORIES_DIR = 'records/news-stories';
export const STORIES_PROGRAM = 'program:api-worker news-stories pipeline';
/** The sections a story is in, by its model. A person's local news is any section's stories of their country. */
export const SECTIONS = Object.freeze(['world', 'business', 'technology', 'science', 'health', 'sports', 'entertainment']);
export const SECTION_TITLES = Object.freeze({ world: 'World', business: 'Business', technology: 'Technology', science: 'Science', health: 'Health', sports: 'Sports', entertainment: 'Entertainment' });
export const ENTITY_TYPES = Object.freeze(['person', 'organization']);
/** Two headlines report one story at this cosine of their vectors or more (docs/news-app.md § the measure). */
export const SAME_STORY_MIN = 0.8;
/** An article joins a story only while the story's newest article is this young. */
export const STORY_OPEN_MS = 72 * 3_600_000;
/** A story is written (title, summary, section) once this many outlets report it. */
export const WORDS_MIN_OUTLETS = 2;
/** The most headlines of one story a prompt carries, and the most stories one model call reads. */
export const PROMPT_HEADLINES = 14;
export const PROMPT_STORIES = 6;
export const HEADLINE_MAX = 200;
export const TITLE_MAX = 110;
export const SUMMARY_MAX = 320;
/** The most stories one run gives pictures (the enrich step of the world events, `docs/news-app.md` § the run, step 8). */
export const MEDIA_A_RUN = 60;

const ALPHA2 = new Map(Object.entries(COUNTRIES).map(([a3, [a2]]) => [a2, a3]));
/** ISO 3166-1 alpha-2 → alpha-3 (GDELT names an outlet's country by two letters), or null. */
export const alpha3Of = a2 => ALPHA2.get(String(a2 ?? '').toUpperCase()) ?? null;
export const alpha2Of = a3 => COUNTRIES[String(a3 ?? '').toUpperCase()]?.[0] ?? null;

const isoTime = s => (Number.isFinite(Date.parse(String(s ?? ''))) ? new Date(Date.parse(String(s))).toISOString() : null);
/** A short stable hash of a string in base 36 (cyrb53): a story's key holds it. */
export function hashOf(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (const ch of String(str)) {
        const c = ch.codePointAt(0);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
export const storyKeyOf = (day, canonical) => `story:${day}:${hashOf(canonical)}`;
export const dayOfStory = key => String(key ?? '').split(':')[1] ?? '';
export const storyFileOf = day => `${STORIES_DIR}/${day.slice(0, 4)}/${day}.json`;
export function parseStoryFile(path) {
    const m = /^records\/news-stories\/(\d{4})\/(\d{4}-\d{2}-\d{2})\.json$/.exec(String(path ?? ''));
    return m && m[2].startsWith(m[1]) ? { day: m[2] } : null;
}

/**
 * A headline as its outlet set it. GDELT lists a headline with a space before each punctuation mark ("14 % to 76 % ,
 * Reidin says"): the spaces before closing marks and after opening marks are taken out. Typography only; no word is
 * read or changed.
 */
export const tidyHeadline = raw =>
    String(raw ?? '')
        .replace(/\s+/g, ' ')
        .replace(/ ([,.;:!?%)\]»”’])/g, '$1')
        .replace(/([(\[«“‘¿¡]) /g, '$1')
        .replace(/ (['’]) (s|t|re|ve|ll|d|m)\b/g, '$1$2')
        .trim();

/**
 * The window's articles as the stories read them: once by canonical URL, with the outlet, its country, the language,
 * the headline (shown with its outlet and link, and copied into prompts), when it was first seen, and the reader's
 * record it came from. Only an article whose terms let it be passed on is kept.
 */
export function storyItems(records) {
    const byUrl = new Map();
    for (const r of records ?? []) {
        if (r?.class !== 'news.article' || !sourcePublic({ terms: r.terms })) continue;
        const d = r.data ?? {};
        const canonical = canonicalUrl(d.canonicalUrl ?? d.url);
        const headline = tidyHeadline(d.headline).slice(0, HEADLINE_MAX);
        const at = isoTime(d.publishedAt) ?? isoTime(d.seenAt) ?? isoTime(seenOf(r));
        if (!canonical || !d.outlet || !headline || !at) continue;
        const seen = seenOf(r);
        const was = byUrl.get(canonical);
        if (was) {
            if (at < was.at) was.at = at;
            if (seen < was.seen) was.seen = seen;
            continue;
        }
        byUrl.set(canonical, {
            canonical,
            url: String(d.url ?? canonical),
            outlet: String(d.outlet).toLowerCase().replace(/^www\./, ''),
            country: /^[A-Za-z]{2}$/.test(String(d.outletCountry ?? '')) ? String(d.outletCountry).toUpperCase() : null,
            language: typeof d.language === 'string' && d.language ? d.language.toLowerCase() : null,
            headline,
            at,
            monitor: r.monitor ?? null,
            key: r.key ?? null,
            terms: [...(r.terms ?? [])].sort(),
            // When a reader first took it (the window's clock); not kept in the story.
            seen,
        });
    }
    return [...byUrl.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.canonical < b.canonical ? -1 : 1));
}

export function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * A chunk of new articles to stories. `vectors[i]` is the embedding model's vector of `items[i]`'s headline;
 * `neighbours[i]` the held articles nearest to it in the index, `[{ story, score }]`. Articles of the chunk whose
 * vectors are at least `min` alike are one group; a group joins the story of its best held neighbour at `min` or
 * more, else it is a new story keyed by its earliest article. → [{ canonical, story, isNew }] in the items' order.
 */
export function assignChunk({ items, vectors, neighbours, min = SAME_STORY_MIN }) {
    const n = items.length;
    const parent = items.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (find(i) !== find(j) && cosine(vectors[i], vectors[j]) >= min) parent[find(j)] = find(i);
    const groups = new Map();
    for (let i = 0; i < n; i++) (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))).push(i);
    const out = new Array(n);
    for (const members of groups.values()) {
        let best = null;
        for (const i of members) for (const nb of neighbours[i] ?? []) if (nb?.story && nb.score >= min && (!best || nb.score > best.score)) best = nb;
        const first = members.reduce((a, b) => (items[b].at < items[a].at || (items[b].at === items[a].at && items[b].canonical < items[a].canonical) ? b : a));
        const story = best ? best.story : storyKeyOf(items[first].at.slice(0, 10), items[first].canonical);
        for (const i of members) out[i] = { canonical: items[i].canonical, story, isNew: !best };
    }
    return out;
}

// The reader's record is named by its monitor and the article's address; its key (the address again) is not kept:
// a day holds about 15 000 articles.
const articleOf = it => ({ url: it.url, canonical: it.canonical, outlet: it.outlet, country: it.country, language: it.language, headline: it.headline, at: it.at, monitor: it.monitor, terms: it.terms });
const distinct = list => [...new Set(list.filter(Boolean))].sort();
/** The articles of a story that are in it: an article the model set apart stays on record and is not counted or shown. */
export const articlesOf = story => (story?.data?.articles ?? []).filter(a => !a.apart);
export const outletsOf = story => distinct(articlesOf(story).map(a => a.outlet));

/** A story with its derived fields: first and last article, distinct outlets and their countries, terms, visibility. */
export function withStoryDerived(story) {
    const arts = [...(story.data?.articles ?? [])].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.canonical < b.canonical ? -1 : 1));
    const live = arts.filter(a => !a.apart);
    return {
        ...story,
        at: live[0]?.at ?? arts[0]?.at ?? story.at,
        data: {
            ...story.data,
            articles: arts,
            firstAt: live[0]?.at ?? null,
            lastAt: live.at(-1)?.at ?? null,
            outlets: distinct(live.map(a => a.outlet)).length,
            // One agency's report printed by twenty papers under one headline is one report: the same string, compared whole.
            reports: distinct(live.map(a => a.headline.toLowerCase())).length,
            countries: distinct(live.map(a => a.country)),
            languages: distinct(live.map(a => a.language)),
        },
        terms: distinct(arts.flatMap(a => a.terms ?? [])),
        visibility: 'public',
    };
}

/**
 * Fold a run's assignments into the day files. `held` is `{ path: { day, rule, records } }` of the days near the
 * run; `items` the run's articles by canonical URL; `assigned` `[{ canonical, story }]`. An article already in its
 * story is left; a story the files do not hold is made in the file of its key's day. → { writes: [{ path, file }],
 * added (articles), made (stories), touched: [story keys] }
 */
export function foldStories(held, items, assigned, { updatedAt }) {
    const byCanonical = new Map(items.map(it => [it.canonical, it]));
    const files = new Map(Object.entries(held ?? {}).map(([path, f]) => [path, { ...f, records: [...(f.records ?? [])] }]));
    const where = new Map();
    for (const [path, f] of files) f.records.forEach((r, i) => where.set(r.key, { path, i }));
    const changed = new Set(), touched = new Set();
    let added = 0, made = 0;
    for (const a of assigned ?? []) {
        const it = byCanonical.get(a.canonical);
        if (!it) continue;
        let at = where.get(a.story);
        if (!at) {
            const day = dayOfStory(a.story);
            const path = storyFileOf(day);
            if (!files.has(path)) files.set(path, { day, rule: STORY_RULE, visibility: 'public', records: [] });
            const f = files.get(path);
            f.records.push({ key: a.story, class: STORY_CLASS, at: it.at, title: null, data: { day, section: null, summary: null, places: [], entities: [], topics: [], articles: [], event: null, written: null }, provenance: { source: 'news-stories', via: 'program', program: STORIES_PROGRAM, updatedAt } });
            at = { path, i: f.records.length - 1 };
            where.set(a.story, at);
            made++;
        }
        const f = files.get(at.path);
        const story = f.records[at.i];
        if (story.data.articles.some(x => x.canonical === it.canonical)) continue;
        f.records[at.i] = { ...story, data: { ...story.data, articles: [...story.data.articles, articleOf(it)] }, provenance: { ...story.provenance, updatedAt } };
        added++;
        changed.add(at.path);
        touched.add(a.story);
    }
    const writes = [...changed].sort().map(path => {
        const f = files.get(path);
        return { path, file: { ...f, records: f.records.map(r => (touched.has(r.key) ? withStoryDerived(r) : r)).sort((x, y) => (x.key < y.key ? -1 : 1)) } };
    });
    return { writes, added, made, touched: [...touched].sort() };
}

/** Whether a story's words are due: enough outlets, and never written, or its coverage doubled or grew by five outlets since. */
export function wordsDue(story) {
    const n = story?.data?.outlets ?? 0;
    if (n < WORDS_MIN_OUTLETS) return false;
    const w = story.data.written;
    return !w || n >= w.outlets * 2 || n >= w.outlets + 5;
}

/** The headlines of a story a prompt carries: the different headlines of different outlets first, earliest first, at most PROMPT_HEADLINES. */
export function promptArticles(story) {
    // A headline printed by many outlets is carried once first, so the prompt (and a card) holds the different reports.
    const heads = new Set(), outlets = new Set(), first = [], second = [], rest = [];
    for (const a of articlesOf(story)) {
        const h = a.headline.toLowerCase();
        if (!heads.has(h) && !outlets.has(a.outlet)) first.push(a);
        else if (!outlets.has(a.outlet)) second.push(a);
        else rest.push(a);
        heads.add(h);
        outlets.add(a.outlet);
    }
    return [...first, ...second, ...rest].slice(0, PROMPT_HEADLINES);
}

export const STORY_SYSTEM = [
    'You edit a news app. You are given STORIES. Each story is a numbered list of headlines from different news outlets that a program grouped because they look alike. The headlines may be in any language.',
    'For each story, answer one object:',
    '- "story": the story\'s number.',
    '- "same": the numbers of the headlines that report the same specific news story as the story\'s first headline (always include 1). Leave out a headline about a different incident, another day\'s match, another company, or only the same general subject.',
    `- "title": your own neutral headline for the story in English: a full sentence of 6 to 14 words that says who did what and where, at most ${TITLE_MAX} characters. Write names in full ("South Korea", not "S. Korea"). Plain facts, no opinion, no question, no clickbait. Never copy an outlet's headline word for word.`,
    `- "summary": one or two neutral English sentences, at most ${SUMMARY_MAX} characters, stating only what the "same" headlines state. Where outlets disagree, say what each side reports. Never state a number, a name, a date or a cause that no headline gives, even when you know it, and never say that something is unknown, unexplained or was not said.`,
    `- "section": exactly one of ${SECTIONS.map(s => `"${s}"`).join(', ')}. Politics, government, conflict, crime, disasters and general news are "world".`,
    '- "countries": the ISO 3166-1 alpha-3 codes of the countries the story is about (where it happens or whose government or people it concerns), at most 4, most central first. [] when none.',
    '- "people": the full names of public office-holders and public figures (politicians, heads of companies, athletes, artists) that the headlines name, at most 4. Never a private person: no victims, suspects, witnesses, children or ordinary citizens.',
    '- "organizations": the companies, institutions, teams and parties the headlines name, by their common English name, at most 4.',
    '- "topics": one to three general subjects a reader could follow, each one to three English words in lower case (for example "artificial intelligence", "earthquakes", "premier league", "interest rates").',
    'Answer with JSON only: {"stories":[{"story":1,"same":[1,2],"title":"…","summary":"…","section":"world","countries":["NPL"],"people":[],"organizations":[],"topics":["earthquakes"]}]} with one object for every story given.',
].join('\n');

/** A batch of stories as the user message: each story numbered, its headlines numbered with outlet and country. */
export function storyPrompt(stories) {
    return stories
        .map((s, i) => [`STORY ${i + 1}`, ...promptArticles(s).map((a, j) => `${j + 1}. [${a.outlet}${a.country ? `, ${a.country}` : ''}${a.language ? `, ${a.language}` : ''}] ${a.headline}`)].join('\n'))
        .join('\n\n');
}

const cleanText = (s, max) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > max ? null : t;
};
const nameList = (v, max) => distinct((Array.isArray(v) ? v : []).filter(x => typeof x === 'string').map(x => x.replace(/\s+/g, ' ').trim()).filter(x => x.length >= 2 && x.length <= 60)).slice(0, max);

/**
 * One story's part of the model's answer applied. The program checks every field against its closed list or its
 * length and never writes a word itself: a title that is an outlet's headline, a section outside the list, or no
 * "same" refuses the answer (`refused`), and the story keeps what it had. Articles the model did not name as the same
 * story are set apart. `people` are kept only when `publicFigures` (a Set of names a public register names as public
 * figures: docs/compliance.md NA-4) holds them. → { story, apart: [canonical], refused? }
 */
export function applyStoryAnswer(story, part, { model, at, publicFigures = new Set() }) {
    const shown = promptArticles(story);
    const refuse = why => ({ story, apart: [], refused: why });
    if (!part || typeof part !== 'object') return refuse('no answer for the story');
    const same = distinct((Array.isArray(part.same) ? part.same : []).filter(n => Number.isInteger(n) && n >= 1 && n <= shown.length).map(String)).map(Number);
    if (!same.includes(1)) return refuse('"same" does not hold the first headline');
    const title = cleanText(part.title, TITLE_MAX), summary = cleanText(part.summary, SUMMARY_MAX);
    if (!title) return refuse(`the title is empty or longer than ${TITLE_MAX} characters`);
    if (!summary) return refuse(`the summary is empty or longer than ${SUMMARY_MAX} characters`);
    if (shown.some(a => a.headline === title)) return refuse('the title is an outlet\'s headline');
    if (!SECTIONS.includes(part.section)) return refuse('the section is not one of the list');
    const keep = new Set(same.map(n => shown[n - 1].canonical));
    const apart = shown.filter(a => !keep.has(a.canonical)).map(a => a.canonical);
    const apartSet = new Set(apart);
    const articles = story.data.articles.map(a => (apartSet.has(a.canonical) ? { ...a, apart: true } : a));
    const places = distinct((Array.isArray(part.countries) ? part.countries : []).map(c => String(c ?? '').toUpperCase()).filter(c => COUNTRIES[c])).slice(0, 4).map(c => ({ id: `iso3:${c}`, label: countryName(c), at: countryPoint(c) }));
    const entities = [
        ...nameList(part.people, 4).filter(n => publicFigures.has(n)).map(name => ({ name, type: 'person' })),
        ...nameList(part.organizations, 4).map(name => ({ name, type: 'organization' })),
    ];
    const topics = nameList(part.topics, 3).map(t => t.toLowerCase()).filter(t => t.split(' ').length <= 3);
    const next = withStoryDerived({ ...story, title, data: { ...story.data, summary, section: part.section, places, entities, topics, articles } });
    next.data.written = { at, model: `model:${model}`, outlets: next.data.outlets, articles: articlesOf(next).length };
    next.provenance = { ...story.provenance, via: 'model', reader: `model:${model}`, updatedAt: at };
    return { story: next, apart };
}

/** The names the model gave as people in an answer's part (before the public-figure check). */
export const peopleOfAnswer = part => nameList(part?.people, 4);

/** What is wrong with a story record: [] when it holds its shape. */
export function storyProblems(r) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(`${r?.key ?? '(no key)'}: ${why}`); };
    const d = r?.data ?? {};
    need(/^story:\d{4}-\d{2}-\d{2}:[a-z0-9]+$/.test(String(r?.key ?? '')), 'key is story:<day>:<hash>');
    need(r?.class === STORY_CLASS, `class is ${STORY_CLASS}`);
    need(Array.isArray(d.articles) && d.articles.length > 0, 'a story has an article');
    for (const a of d.articles ?? []) {
        need(typeof a.url === 'string' && /^https?:\/\//.test(a.url), 'an article has its URL');
        need(typeof a.outlet === 'string' && a.outlet.length > 0, 'an article names its outlet');
        need(sourcePublic({ terms: a.terms }), `an article's terms let it be passed on (${a.outlet})`);
    }
    need(d.section === null || SECTIONS.includes(d.section), 'section is one of the list, or null before it is written');
    need(r?.title === null || (typeof r?.title === 'string' && r.title.length <= TITLE_MAX), 'title is the model\'s, or null');
    need(!(d.articles ?? []).some(a => a.headline === r?.title), 'the title is never an outlet\'s headline');
    need(d.summary === null || (typeof d.summary === 'string' && d.summary.length <= SUMMARY_MAX), 'summary is the model\'s, or null');
    need((d.entities ?? []).every(e => ENTITY_TYPES.includes(e?.type) && typeof e?.name === 'string'), 'an entity has a name and a type');
    need(r?.visibility === 'public', 'a story is public');
    // A story's pictures hold the world events' rule: an outlet's picture is its URL with its credit; a kept copy is
    // a freely licensed Commons file with its author and licence (docs/compliance.md WE-4).
    for (const why of mediaProblems(d.media)) out.push(`${r?.key ?? '(no key)'}: ${why}`);
    return out;
}

/**
 * Whether a story's pictures are due: a story a feed shows, never given its media, or given none and reported by more
 * outlets since (a later outlet's page may carry a picture).
 */
export function mediaDue(story) {
    if (!isShown(story)) return false;
    const from = story.data.mediaFrom;
    if (!from || typeof from !== 'object') return true;
    return !(story.data.media ?? []).length && (story.data.outlets ?? 0) > Number(from.outlets ?? 0);
}

/**
 * A story as the world events' enrich step reads an event (data/world-event-enrich.ts `enrichOne`): its countries, no
 * actors (a story's people are names, not Wikidata items), and its articles as article sources, the different
 * reports of different outlets first (`promptArticles`), so the step reads the pages of two different outlets.
 */
export function storyAsEvent(story) {
    return {
        key: story.key,
        visibility: 'public',
        data: { places: (story.data.places ?? []).map(p => ({ id: p.id, label: p.label, ...(p.at ? { at: p.at } : {}) })), actors: [] },
        sources: promptArticles(story).map(a => ({ kind: 'article', url: a.url, outlet: a.outlet, terms: a.terms ?? [] })),
    };
}

/** A story with the enrich step's media, and when and at how many outlets it was given them (what `mediaDue` reads). */
export const withStoryMedia = (story, media, at) => ({ ...story, data: { ...story.data, media, mediaFrom: { at, outlets: story.data.outlets ?? 0 } } });

/** A story as the doors give it in a list: no reader keys, at most `articles` headlines (one an outlet first). */
export function storyCard(story, { articles = 4 } = {}) {
    const d = story.data;
    const lead = promptArticles(story).slice(0, articles).map(a => ({ url: a.url, outlet: a.outlet, country: a.country, language: a.language, headline: a.headline, at: a.at }));
    // The lead picture: the first image of the story's media (an outlet's first, then a Commons copy), with its credit.
    const image = (d.media ?? []).find(m => m.kind === 'image') ?? null;
    return { key: story.key, title: story.title, summary: d.summary, section: d.section, places: d.places ?? [], entities: d.entities ?? [], topics: d.topics ?? [], firstAt: d.firstAt, lastAt: d.lastAt, outlets: d.outlets, reports: d.reports ?? d.outlets, countries: d.countries, event: d.event ?? null, image, articles: lead };
}

/** How much the world covers a story now: its different reports, its outlets and their countries, fading with a half-life of 18 hours. */
export function topScore(story, now) {
    const d = story.data ?? {};
    const age = Math.max(0, now - Date.parse(d.lastAt ?? story.at)) / 3_600_000;
    // Different reports count in full; an agency's one report in many papers counts a little for each paper.
    const breadth = Math.log2(1 + (d.reports ?? d.outlets ?? 0)) + 0.25 * Math.log2(1 + (d.outlets ?? 0));
    return breadth * (1 + 0.35 * Math.log2(1 + (d.countries?.length ?? 0))) * 0.5 ** (age / 18);
}

/** Stories a feed may show: written by the model (so they have our own title and a section). */
export const isShown = story => typeof story?.title === 'string' && !!story?.data?.section;

/** The top stories of a list, most covered and newest first; `section` and `place` (`iso3:XXX`) narrow it. */
export function rankTop(stories, { now, section = null, place = null, k = 40 }) {
    return stories
        .filter(isShown)
        .filter(s => !section || s.data.section === section)
        .filter(s => !place || (s.data.places ?? []).some(p => p.id === place))
        .map(s => ({ s, score: topScore(s, now) }))
        .sort((a, b) => b.score - a.score || (a.s.key < b.s.key ? -1 : 1))
        .slice(0, k)
        .map(x => x.s);
}

const fold = s => String(s ?? '').trim().toLowerCase();
/** What a person follows, as sets: { topics, places (iso3:XXX), sources (outlet domains), entities (names) }. */
export function followSets(follows) {
    const of = kind => new Set((follows ?? []).filter(f => f?.kind === kind).map(f => fold(f.value)));
    return { topics: of('topic'), places: of('place'), sources: of('source'), entities: new Set([...of('person'), ...of('organization')]), sections: of('section'), stories: of('story') };
}

/** The follows of a person a story matches: [{ kind, value }] (structured fields compared for equality). */
export function followsMatched(story, follows) {
    const f = followSets(follows);
    const d = story.data ?? {};
    const out = [];
    if (f.stories.has(fold(story.key))) out.push({ kind: 'story', value: story.key, label: story.title });
    for (const p of d.places ?? []) if (f.places.has(fold(p.id))) out.push({ kind: 'place', value: p.id, label: p.label });
    for (const e of d.entities ?? []) if (f.entities.has(fold(e.name))) out.push({ kind: e.type, value: e.name, label: e.name });
    for (const t of d.topics ?? []) if (f.topics.has(fold(t))) out.push({ kind: 'topic', value: t, label: t });
    if (f.sections.has(fold(d.section))) out.push({ kind: 'section', value: d.section, label: SECTION_TITLES[d.section] });
    for (const o of outletsOf(story)) if (f.sources.has(fold(o))) out.push({ kind: 'source', value: o, label: o });
    return out;
}

/**
 * A person's stories (docs/news-app.md § for you). `profile` is `{ follows: [{ kind, value }], reads: [{ key, section,
 * places, entities, topics, at }], saved: [same], hidden: [{ kind: 'source' | 'section' | 'topic', value }] }`. A
 * story's score is its coverage (`topScore`) raised by what the person follows (a followed place, person,
 * organisation, subject, section or outlet) and by what they read and saved (the share of their last reads in the
 * story's section, and a place, a name or a subject they read before). No time spent, no clicks counted, no other
 * person's behaviour. A story already read is left out, and so is a story whose every outlet, section or subject the
 * person hid. At most three of the first ten are of one section. → [{ story, score, why: { kind, value, label } }]
 */
export function recommend(stories, profile, { now, k = 30 }) {
    const reads = [...(profile?.reads ?? []), ...(profile?.saved ?? [])];
    const readKeys = new Set((profile?.reads ?? []).map(r => r.key));
    const hidden = { source: new Set(), section: new Set(), topic: new Set() };
    for (const h of profile?.hidden ?? []) hidden[h?.kind]?.add(fold(h.value));
    const count = new Map();
    const bump = (k2, w) => count.set(k2, (count.get(k2) ?? 0) + w);
    for (const r of reads) {
        // What a person read fades with a half-life of 14 days.
        const w = 0.5 ** (Math.max(0, now - Date.parse(r.at ?? 0)) / (14 * 86_400_000));
        if (r.section) bump(`section:${r.section}`, w);
        for (const p of r.places ?? []) bump(`place:${fold(p.id ?? p)}`, w);
        for (const e of r.entities ?? []) bump(`entity:${fold(e.name ?? e)}`, w);
        for (const t of r.topics ?? []) bump(`topic:${fold(t)}`, w);
    }
    const total = reads.length ? [...count.entries()].filter(([k2]) => k2.startsWith('section:')).reduce((n, [, w]) => n + w, 0) || 1 : 1;
    const scored = [];
    for (const s of stories) {
        if (!isShown(s) || readKeys.has(s.key)) continue;
        const d = s.data;
        const outs = outletsOf(s);
        if (hidden.section.has(fold(d.section)) || (outs.length && outs.every(o => hidden.source.has(o))) || (d.topics ?? []).some(t => hidden.topic.has(fold(t)))) continue;
        const reasons = [];
        const matched = followsMatched(s, profile?.follows);
        if (matched.length) reasons.push({ w: 1.5 + 0.25 * (matched.length - 1), why: { kind: `follow-${matched[0].kind}`, value: matched[0].value, label: matched[0].label } });
        const sec = (count.get(`section:${d.section}`) ?? 0) / total;
        if (sec > 0.2) reasons.push({ w: sec, why: { kind: 'read-section', value: d.section, label: SECTION_TITLES[d.section] } });
        for (const p of d.places ?? []) { const w = count.get(`place:${fold(p.id)}`); if (w) reasons.push({ w: Math.min(1, 0.3 * w), why: { kind: 'read-place', value: p.id, label: p.label } }); }
        for (const e of d.entities ?? []) { const w = count.get(`entity:${fold(e.name)}`); if (w) reasons.push({ w: Math.min(1.2, 0.4 * w), why: { kind: 'read-entity', value: e.name, label: e.name } }); }
        for (const t of d.topics ?? []) { const w = count.get(`topic:${fold(t)}`); if (w) reasons.push({ w: Math.min(1.2, 0.4 * w), why: { kind: 'read-topic', value: t, label: t } }); }
        reasons.sort((a, b) => b.w - a.w);
        const boost = reasons.reduce((n, r) => n + r.w, 0);
        scored.push({ story: s, score: topScore(s, now) * (1 + boost), why: reasons[0]?.why ?? { kind: 'top', value: null, label: 'Widely covered' } });
    }
    scored.sort((a, b) => b.score - a.score || (a.story.key < b.story.key ? -1 : 1));
    // Variety: at most three of the first ten are of one section; the rest follow in order.
    const head = [], tail = [], per = new Map();
    for (const x of scored) {
        const n = per.get(x.story.data.section) ?? 0;
        if (head.length < 10 && n < 3) { head.push(x); per.set(x.story.data.section, n + 1); } else tail.push(x);
    }
    return [...head, ...tail].slice(0, k);
}

/** What a person's record keeps of a story they read or saved: the fields `recommend` reads, never the words. */
export const storyTrace = (story, at) => ({ key: story.key, at, section: story.data.section, places: (story.data.places ?? []).map(p => ({ id: p.id, label: p.label })), entities: (story.data.entities ?? []).map(e => ({ name: e.name, type: e.type })), topics: story.data.topics ?? [] });
