/**
 * A world event's pictures and the points of its places that no table knows (docs/world-events.md § media and points).
 * Pure: the api worker's enrich step (api-worker data/world-event-enrich.ts) fetches, this module reads what came back.
 *
 *   media    `data.media`: [{ url, kind: image | video, width?, height?, alt?, credit, license?, licenseUrl?, sourceUrl, outlet }]
 *            - an outlet's own picture of its article (og:image, twitter:image, og:video of a page whose robots.txt
 *              lets us read it): its URL at the outlet, never a copy, credited to the outlet, with no licence
 *            - a Wikimedia Commons picture of a place or an actor (Wikidata's P18), freely licensed: a resized copy
 *              served from our own domain (MEDIA_PATH), with its author, its licence and its Commons page
 *            (docs/compliance.md § world events, WE-4)
 *   points   a place's `at` [lat, lon] from Wikidata's coordinates (P625), found by a structured id only: the place's
 *            `wikidata:` item, its GeoNames id (P1566), its ISO 3166-2 code (P300), its Open Civic Data id (P8651), or a
 *            city's OCD id by the city's label in its state; `atFrom` names the item
 *
 * No code reads a page's words for meaning (AGENTS.md § code): the page's metadata tags are read by the HTML's grammar.
 */
import { decodeEntities, plain } from './sources/text.js';
import { isPoint } from './places.js';

export const MEDIA_KINDS = Object.freeze(['image', 'video']);
/** The most media an event keeps: its outlets' pictures first, then Commons'. */
export const MEDIA_MAX = 4;
/** The most source pages the enrich step reads for one event (each also costs its site's robots.txt, once a site). */
export const MEDIA_PAGES = 2;
/** The most Commons pictures one event takes. */
export const COMMONS_PER_EVENT = 1;
/** The width of a Commons copy we keep: one of Wikimedia's standard thumbnail steps. */
export const COMMONS_WIDTH = 960;
/** The path under the api's origin a kept copy is served at (GET /world/events/media/<name>). */
export const MEDIA_PATH = '/world/events/media/';
/** The bucket key prefix of the kept copies (the PUBLIC_ASSETS bucket). */
export const MEDIA_KEY_PREFIX = 'world-events/media/';
export const ALT_MAX = 300;
export const CREDIT_MAX = 200;
/** What the enrich step's provenance names. */
export const ENRICH_PROGRAM = 'program:api-worker world-event enrich';
/** Commons' outlet name, as a media item names it. */
export const COMMONS_OUTLET = 'wikimedia-commons';

const URL_RE = /^https?:\/\/\S+$/;
const HTTPS = /^https:\/\/\S+$/;
const text = v => typeof v === 'string' && v.trim().length > 0;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** HTML to one line, with no space a removed tag left before a stop or a comma; null when it holds undecodable bytes. */
const line = html => { const t = plain(String(html ?? '')).replace(/\s+([.,;:!?])/g, '$1'); return t.includes('\uFFFD') ? '' : t; };

const attrOf = (tag, name) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return m ? decodeEntities(m[1] ?? m[2] ?? m[3]) : null;
};
/** The page's <head> (or its first 300 kB): the metadata tags are there. */
const headOf = html => {
    const s = String(html ?? '');
    const end = s.search(/<\/head\s*>/i);
    return (end > 0 ? s.slice(0, end) : s.slice(0, 300_000)).replace(/<(script|style|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
};
const absolute = (raw, base) => {
    try {
        const u = new URL(String(raw ?? '').trim(), base);
        return u.protocol === 'https:' ? u.href : null;
    } catch {
        return null;
    }
};
const positive = v => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);

/** An outlet's name for a media item: the source's outlet id, else the page's host without www. */
export const outletOf = (pageUrl, outlet) => {
    if (text(outlet)) return String(outlet);
    try { return new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { return 'unknown'; }
};

/**
 * The outlet's own media of a page, by its metadata tags (Open Graph, then Twitter's card): at most one picture and
 * one video, each an https URL at the outlet (never a copy), credited to the outlet (og:site_name, else its id or
 * host), with no licence (the outlet's copyright). → [{ url, kind, width?, height?, alt?, credit, sourceUrl, outlet }].
 */
export function pageMedia(html, { pageUrl, outlet } = {}) {
    const metas = [...headOf(html).matchAll(/<meta\b[^>]*>/gi)].map(m => m[0]);
    const prop = name => {
        const tag = metas.find(t => [attrOf(t, 'property'), attrOf(t, 'name')].some(v => v?.toLowerCase() === name) && text(attrOf(t, 'content')));
        return tag ? attrOf(tag, 'content').trim() : null;
    };
    const name = outletOf(pageUrl, outlet);
    const credit = clip(line(prop('og:site_name')) || name, CREDIT_MAX);
    const out = [];
    const image = absolute(prop('og:image:secure_url') ?? prop('og:image') ?? prop('og:image:url') ?? prop('twitter:image') ?? prop('twitter:image:src'), pageUrl);
    // A page that names itself as its picture (seen 2026-11-26) has none.
    if (image && image !== absolute(pageUrl)) {
        const alt = line(prop('og:image:alt') ?? prop('twitter:image:alt'));
        out.push({
            url: image, kind: 'image',
            ...(positive(prop('og:image:width')) ? { width: positive(prop('og:image:width')) } : {}),
            ...(positive(prop('og:image:height')) ? { height: positive(prop('og:image:height')) } : {}),
            ...(alt ? { alt: clip(alt, ALT_MAX) } : {}),
            credit, sourceUrl: pageUrl, outlet: name,
        });
    }
    // A video only when the page says it is a video file (an embed page's player is no media URL).
    const video = absolute(prop('og:video:secure_url') ?? prop('og:video') ?? prop('og:video:url'), pageUrl);
    if (video && /^video\//i.test(prop('og:video:type') ?? '')) {
        out.push({
            url: video, kind: 'video',
            ...(positive(prop('og:video:width')) ? { width: positive(prop('og:video:width')) } : {}),
            ...(positive(prop('og:video:height')) ? { height: positive(prop('og:video:height')) } : {}),
            credit, sourceUrl: pageUrl, outlet: name,
        });
    }
    return out;
}

/**
 * Whether a Commons licence (its LicenseShortName) lets us keep and pass on a copy with attribution: public domain,
 * CC0, CC BY and CC BY-SA. Anything else (GFDL alone, a non-free tag, a missing field) is not kept.
 */
export function freeLicense(shortName) {
    const s = String(shortName ?? '').trim().toLowerCase();
    if (!s) return false;
    if (/\b(nc|nd)\b/.test(s)) return false;
    return s === 'public domain' || s === 'cc0' || /^cc0\b/.test(s) || /^pd\b|^pd-/.test(s) || /^cc[ -]by(-sa)?(\s|$|-\d|\s\d)/.test(s);
}

/**
 * A Commons picture as a media item, from the Commons API's imageinfo (iiprop url|size|mime|extmetadata, iiurlwidth
 * COMMONS_WIDTH): null when its licence is not free (freeLicense), or it is no picture. `hostedUrl` is where our copy
 * is served. Its credit is the author (Artist), its alt the file's description, both as plain text.
 */
export function commonsMedia(info, { hostedUrl }) {
    const m = info?.extmetadata ?? {};
    const license = line(m.LicenseShortName?.value);
    if (!freeLicense(license) || !/^image\//.test(String(info?.mime ?? '')) || !URL_RE.test(String(info?.descriptionurl ?? ''))) return null;
    const artist = line(m.Artist?.value);
    const alt = line(m.ImageDescription?.value);
    const licenseUrl = String(m.LicenseUrl?.value ?? '').trim();
    return {
        url: hostedUrl, kind: 'image',
        ...(positive(info.thumbwidth) ? { width: positive(info.thumbwidth) } : {}),
        ...(positive(info.thumbheight) ? { height: positive(info.thumbheight) } : {}),
        ...(alt ? { alt: clip(alt, ALT_MAX) } : {}),
        credit: clip(artist || 'Wikimedia Commons contributors', CREDIT_MAX),
        license, ...(URL_RE.test(licenseUrl) ? { licenseUrl } : {}),
        sourceUrl: info.descriptionurl, outlet: COMMONS_OUTLET,
    };
}

/** Whether a media item's URL is one of our kept copies (served under MEDIA_PATH). */
export const isHosted = url => { try { return new URL(String(url)).pathname.startsWith(MEDIA_PATH); } catch { return false; } };

/** What is wrong with an event's `data.media`: [] when it holds its shape. A kept copy carries its free licence. */
export function mediaProblems(media) {
    if (media === undefined) return [];
    if (!Array.isArray(media) || media.length > MEDIA_MAX) return [`data.media, when given, lists at most ${MEDIA_MAX} { url, kind, credit, sourceUrl, outlet }`];
    const out = [];
    for (const m of media) {
        const at = isObj(m) && text(m.url) ? m.url : '?';
        if (!isObj(m) || !HTTPS.test(String(m.url ?? ''))) { out.push(`a media item's url is https: ${at}`); continue; }
        if (!MEDIA_KINDS.includes(m.kind)) out.push(`${at}: kind is one of ${MEDIA_KINDS.join(', ')}`);
        if (!text(m.credit) || m.credit.length > CREDIT_MAX) out.push(`${at}: credit names who made it or whose it is (at most ${CREDIT_MAX} characters)`);
        if (!URL_RE.test(String(m.sourceUrl ?? ''))) out.push(`${at}: sourceUrl is the page it came from`);
        if (!text(m.outlet)) out.push(`${at}: outlet names whose page it is`);
        for (const k of ['width', 'height']) if (m[k] !== undefined && !positive(m[k])) out.push(`${at}: ${k}, when given, is a positive whole number`);
        if (m.alt !== undefined && (!text(m.alt) || m.alt.length > ALT_MAX)) out.push(`${at}: alt, when given, is at most ${ALT_MAX} characters`);
        if (m.license !== undefined && !text(m.license)) out.push(`${at}: license, when given, is the licence's name`);
        // WE-4: a copy is kept only of a freely licensed picture; an outlet's picture is its URL at the outlet.
        if (isHosted(m.url)) { if (!freeLicense(m.license)) out.push(`${at}: a kept copy carries its free licence (public domain, CC0, CC BY or CC BY-SA)`); }
        else if (m.license !== undefined && m.outlet === COMMONS_OUTLET) out.push(`${at}: a Commons picture is served as our kept copy`);
    }
    return out;
}

// ── points and items: Wikidata, by structured ids ───────────────────────────────────────────────────────────────

/**
 * What one event asks Wikidata (by structured ids only): for each place with no point, how to find its item; and for
 * the event's picture, the items of its places (most specific first) and its `wikidata:` actors.
 * → [{ ask, placeId?, role: 'point' | 'picture' }], `ask` one of
 *   { item: 'Q…' } | { geonames: '<id>' } | { iso3166_2: 'CC-SUB' } | { iso3: 'ABC' } | { ocd: 'ocd-division/…' } | { city: { label, sub: 'CC-SUB' } }
 */
export function wikidataAsks(event) {
    const d = event?.data ?? {};
    const out = [];
    const askOf = id => {
        const s = String(id ?? '');
        if (s.startsWith('wikidata:')) return { item: s.slice(9) };
        if (s.startsWith('geonames:')) return { geonames: s.slice(9) };
        if (s.startsWith('iso3166-2:')) return { iso3166_2: s.slice(10) };
        if (s.startsWith('iso3:')) return { iso3: s.slice(5) };
        return null;
    };
    for (const p of d.places ?? []) {
        const id = String(p?.id ?? '');
        let ask = askOf(id);
        if (id.startsWith('ocd-division:')) {
            const path = id.slice(13).toLowerCase();
            const m = /^country:([a-z]{2})\/(?:state|province|territory|region):([a-z0-9]{1,3})\/place:[a-z0-9_~.-]+$/.exec(path);
            ask = m && text(p.label) ? { city: { label: String(p.label).trim(), sub: `${m[1]}-${m[2]}`.toUpperCase(), ocd: `ocd-division/${path}` } } : { ocd: `ocd-division/${path}` };
        }
        if (!ask) continue;
        if (!isPoint(p.at)) out.push({ ask, placeId: id, role: 'point' });
        out.push({ ask, placeId: id, role: 'picture' });
    }
    for (const a of d.actors ?? []) {
        const id = String(a?.id ?? '');
        if (id.startsWith('wikidata:')) out.push({ ask: { item: id.slice(9) }, role: 'picture' });
        else if (/^iso3:[A-Z]{3}$/.test(id)) out.push({ ask: { iso3: id.slice(5) }, role: 'picture' });
        else for (const item of ACTOR_ITEMS[id] ?? []) out.push({ ask: { item }, role: 'picture' });
    }
    return out;
}

/**
 * The Wikidata items of our own actor ids (the blocs of world-events.js BLOCS, the courts of world-event-mappers.js
 * WORLD_COURTS, the legislatures the mappers name), each read 2026-11-26 by its English Wikipedia article: an event
 * with no place (a judgment of an EU court, a text of the European Parliament) takes its actor's picture. An id may
 * name a second item, asked when the first has no raster picture: the General Court has none, so the Court of Justice
 * of the European Union it is part of; the EU's own is a drawing (SVG), so the European Parliament's building.
 */
export const ACTOR_ITEMS = Object.freeze({
    'bloc:eu': ['Q458', 'Q8889'], 'bloc:euro-area': ['Q8268', 'Q458', 'Q8889'], 'bloc:asean': ['Q7768'], 'bloc:gcc': ['Q217172'],
    'bloc:au': ['Q7159'], 'bloc:ecowas': ['Q193272'], 'bloc:sadc': ['Q816706'], 'bloc:mercosur': ['Q4264'], 'bloc:usmca': ['Q56839716'],
    'bloc:eaeu': ['Q4173083'], 'bloc:g7': ['Q1764511'], 'bloc:g20': ['Q19771'], 'bloc:nato': ['Q7184'], 'bloc:opec': ['Q7795'],
    'bloc:brics': ['Q243630'], 'bloc:sco': ['Q485207'], 'bloc:apec': ['Q170481'], 'bloc:quad': ['Q7268405'],
    'court:uksc': ['Q1122261'], 'court:ukpc': ['Q1710982'], 'court:ewca-civ': ['Q1137751'], 'court:ewca-crim': ['Q1137751'],
    'court:cjeu': ['Q4951'], 'court:eu-general-court': ['Q740574', 'Q4951'], 'court:echr': ['Q122880'],
    'org:us-congress': ['Q11268'], 'org:us-house': ['Q11701'], 'org:us-senate': ['Q66096'], 'org:uk-parliament': ['Q11010'],
    'org:parliament-of-canada': ['Q475689'], 'org:european-parliament': ['Q8889'],
});

/** An ask's own key: one per distinct ask, so a step asks Wikidata once for a country many events name. */
export const askKey = ask => JSON.stringify(ask);

const Q = /^Q\d+$/;
/** The Commons files a copy is kept of: photographs and drawings in a raster format (a map or a flag in SVG is not a tile). */
const RASTER = /\.(jpe?g|png|webp)$/i;
const lit = s => `"${String(s).replace(/["\\\n\r]/g, '')}"`;
/**
 * The SPARQL query for a set of asks of codes and items (the fast form: each an indexed statement). A city is asked
 * apart (`citySparql`): its label lookup is slower. → { query, keys } (keys[i] is the i-th ask's key) or null.
 */
export function codeSparql(asks) {
    const rows = { item: [], geonames: [], iso3166_2: [], iso3: [], ocd: [] };
    asks.forEach((a, i) => {
        const k = lit(`k${i}`);
        if (a.item && Q.test(a.item)) rows.item.push(`(${k} wd:${a.item})`);
        else if (a.geonames && /^\d+$/.test(a.geonames)) rows.geonames.push(`(${k} ${lit(a.geonames)})`);
        else if (a.iso3166_2 && /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(a.iso3166_2)) rows.iso3166_2.push(`(${k} ${lit(a.iso3166_2)})`);
        else if (a.iso3 && /^[A-Z]{3}$/.test(a.iso3)) rows.iso3.push(`(${k} ${lit(a.iso3)})`);
        else if ((a.ocd ?? a.city?.ocd) && /^ocd-division\/\S+$/.test(a.ocd ?? a.city.ocd)) rows.ocd.push(`(${k} ${lit(a.ocd ?? a.city.ocd)})`);
    });
    const blocks = [];
    if (rows.item.length) blocks.push(`{ VALUES (?k ?item) { ${rows.item.join(' ')} } }`);
    const by = (list, p) => list.length && blocks.push(`{ VALUES (?k ?code) { ${list.join(' ')} } ?item wdt:${p} ?code }`);
    by(rows.geonames, 'P1566');
    by(rows.iso3166_2, 'P300');
    by(rows.iso3, 'P298');
    by(rows.ocd, 'P8651');
    if (!blocks.length) return null;
    return `SELECT ?k ?item ?c ?img ?sl WHERE { ${blocks.join(' UNION ')} OPTIONAL { ?item wdt:P625 ?c } OPTIONAL { ?item wdt:P18 ?img } OPTIONAL { ?item wikibase:sitelinks ?sl } }`;
}

/** The SPARQL query for cities by their English label inside their ISO 3166-2 subdivision (P131 chain). */
export function citySparql(asks) {
    const rows = [];
    asks.forEach((a, i) => {
        if (a.city && text(a.city.label) && /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(a.city.sub)) rows.push(`(${lit(`k${i}`)} ${lit(a.city.label)}@en ${lit(a.city.sub)})`);
    });
    if (!rows.length) return null;
    return `SELECT DISTINCT ?k ?item ?c ?img ?sl WHERE { VALUES (?k ?name ?sub) { ${rows.join(' ')} } ?item rdfs:label ?name. ?item wdt:P625 ?c. ?item wdt:P131+ ?s. ?s wdt:P300 ?sub. OPTIONAL { ?item wdt:P18 ?img } ?item wikibase:sitelinks ?sl }`;
}

/** Wikidata's `Point(lon lat)` as [lat, lon] (rounded to 5 places), or null. */
export function pointOfWkt(wkt) {
    const m = /^\s*Point\(\s*(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s+(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s*\)\s*$/i.exec(String(wkt ?? ''));
    if (!m) return null;
    const p = [Math.round(Number(m[2]) * 1e5) / 1e5, Math.round(Number(m[1]) * 1e5) / 1e5];
    return isPoint(p) ? p : null;
}

/**
 * The answers of a SPARQL result (application/sparql-results+json) by the ask's index: each ask's item, its point and
 * its picture's Commons file name. An ask that several items answer takes the most linked only when it has at least
 * twice the sitelinks of the next (a city's label in its state: the city, not a street of its name); else none.
 * → Map<index, { item, at, file }>.
 */
export function answersOfSparql(json) {
    const by = new Map();
    for (const b of json?.results?.bindings ?? []) {
        const i = Number(String(b?.k?.value ?? '').slice(1));
        const item = /\/(Q\d+)$/.exec(String(b?.item?.value ?? ''))?.[1];
        if (!Number.isSafeInteger(i) || !item) continue;
        const list = by.get(i) ?? by.set(i, new Map()).get(i);
        const was = list.get(item) ?? { item, at: null, file: null, sl: 0 };
        was.at ??= pointOfWkt(b.c?.value);
        // An item names several pictures; a raster one is a tile, a drawing (a locator map in SVG) is not.
        const file = commonsFileOf(b.img?.value);
        if (file && (!was.file || (!RASTER.test(was.file) && RASTER.test(file)))) was.file = file;
        was.sl = Math.max(was.sl, Number(b.sl?.value ?? 0) || 0);
        list.set(item, was);
    }
    const out = new Map();
    for (const [i, list] of by) {
        const ranked = [...list.values()].sort((a, b) => b.sl - a.sl || a.item.localeCompare(b.item));
        if (ranked.length > 1 && ranked[0].sl < 2 * ranked[1].sl) continue;
        const { item, at, file } = ranked[0];
        out.set(i, { item, at, file });
    }
    return out;
}

/** A Commons file name from Wikidata's P18 value (…/Special:FilePath/<name>), or null. */
export function commonsFileOf(url) {
    const m = /\/Special:FilePath\/(.+)$/.exec(String(url ?? ''));
    if (!m) return null;
    try { return decodeURIComponent(m[1]).replace(/_/g, ' '); } catch { return null; }
}

/**
 * The points a place may take from the answers: a place with no point whose ask found an item with coordinates.
 * → [{ placeId, at, atFrom: 'wikidata:Q…' }].
 */
export function pointsOf(asks, answerOf) {
    const out = [];
    for (const a of asks) {
        if (a.role !== 'point') continue;
        const got = answerOf(a.ask);
        if (got?.at) out.push({ placeId: a.placeId, at: got.at, atFrom: `wikidata:${got.item}` });
    }
    return out;
}

/** How specific an ask's place is: a city before a subdivision before an item before a country. */
const specificity = ask => (ask.city || ask.ocd ? 0 : ask.iso3166_2 || ask.geonames ? 1 : ask.item ? 2 : 3);
/**
 * The first Commons file the event's asks found, its most specific place first (a city, a subdivision, a place's item,
 * a country), then its actors; a raster file only. → { file, item } or null.
 */
export function pictureOf(asks, answerOf) {
    const places = asks.filter(a => a.role === 'picture' && a.placeId).sort((x, y) => specificity(x.ask) - specificity(y.ask));
    const actors = asks.filter(a => a.role === 'picture' && !a.placeId);
    for (const a of [...places, ...actors]) {
        const got = answerOf(a.ask);
        if (got?.file && RASTER.test(got.file)) return { file: got.file, item: got.item };
    }
    return null;
}

/**
 * The source pages the enrich step may read for an event: its sources' https URLs, articles first (in the order it
 * cites them), at most MEDIA_PAGES distinct pages. A source whose terms say a program may not read it is left out
 * (`mayRead`, world-event-verify.js's termsMayRead); robots.txt is the step's to read.
 */
export function mediaPages(event, mayRead = () => true, max = MEDIA_PAGES) {
    const seen = new Set(), out = [];
    const list = [...(event?.sources ?? [])].sort((a, b) => (a?.kind === 'article' ? 0 : 1) - (b?.kind === 'article' ? 0 : 1));
    for (const s of list) {
        const url = String(s?.url ?? '');
        if (!HTTPS.test(url) && !/^http:\/\/\S+$/.test(url)) continue;
        if (s.kind === 'article' && !mayRead(s.terms)) continue;
        if (seen.has(url)) continue;
        seen.add(url);
        out.push({ url, outlet: s.outlet ?? null });
        if (out.length >= max) break;
    }
    return out;
}

/** The media of an event as it will hold them: outlets' first, then Commons', each URL once, at most MEDIA_MAX. */
export function mergedMedia(...lists) {
    const seen = new Set(), out = [];
    for (const m of lists.flat()) if (m && !seen.has(m.url) && seen.add(m.url)) out.push(m);
    return out.slice(0, MEDIA_MAX);
}

/** How long an event the enrich step found no media for waits before it is tried again (Wikidata and Commons grow). */
export const RETRY_BARE_MS = 86_400_000;
/**
 * Whether the enrich step has an event still to do: never enriched, or enriched with no media and more sources since,
 * or a day or more ago (`now`, the run's clock).
 */
export function needsEnrich(r, now = null) {
    if (r?.visibility !== 'public') return false;
    const e = r?.provenance?.enriched;
    if (!isObj(e)) return true;
    if ((r.data?.media ?? []).length) return false;
    return (r.sources ?? []).length > Number(e.sources ?? 0) || (now !== null && now - Date.parse(String(e.at ?? '')) >= RETRY_BARE_MS);
}
