/**
 * The news family (docs/records.md § 2): articles that outlets publish, and GDELT's coded events. Plain data in the
 * schema catalog's shape. A news record is a statement, not a measurement: its default `quality.assertion` is
 * `reported` (a source says it happened), never `verified`.
 */

/**
 * The geocoding uncertainty of a GDELT location, by the geocoder's resolution (`geoType`), as one standard
 * uncertainty in metres per horizontal axis. The point GDELT gives is a gazetteer point (a city's point, a
 * state's or a country's centroid); the event happened somewhere in that area. For a place of area A taken as a
 * disk of radius R = √(A/π), a uniform position in it has sd R/2 per axis:
 *
 * | geoType | GDELT's name | the point | R taken | sd (m) |
 * |---|---|---|---|---|
 * | 1 | COUNTRY | the country's centroid | 500 km (the median country is about 200 000 km²; large ones far more) | 250 000 |
 * | 2 | USSTATE | the US state's centroid | 300 km (the median state is about 145 000 km²) | 150 000 |
 * | 3 | USCITY | the city's point | 15 km (a metro area) | 7 500 |
 * | 4 | WORLDCITY | the city's point | 15 km | 7 500 |
 * | 5 | WORLDSTATE | the first-order division's centroid (ADM1) | 150 km | 75 000 |
 *
 * Not in `u`: the geocoder's wrong places (a city of the same name elsewhere, a capital standing for its
 * government). Those are blunders, not spread; a reader checks `location.name` against the article.
 */
export const GDELT_GEO_U = Object.freeze({
    1: { sd: 250000 },
    2: { sd: 150000 },
    3: { sd: 7500 },
    4: { sd: 7500 },
    5: { sd: 75000 },
});

const actor = {
    type: 'object?',
    u: 'exact',
    describe: 'A CAMEO actor: code (the whole CAMEO actor code), name, country (CAMEO, ISO 3166-1 alpha-3 for a state), knownGroup, ethnic, religion1, religion2, type1, type2, type3; absent parts left out',
    semantic: 'code',
    codes: 'cameo-actor',
};
const location = {
    type: 'object?',
    describe: 'A GDELT location: geoType (1–5), name, fips (FIPS 10-4), country (ISO 3166-1 alpha-2 when known), adm1, adm2, lat, lon, featureId',
    semantic: 'position',
    // The adapter gives each record's quality.u.location from GDELT_GEO_U by geoType; a location without one says nothing more.
    u: 'none-given',
};

export default {
    'news.article': {
        describe: 'An article an outlet published: its address, headline and dates, as the outlet\'s feed or GDELT DOC gives them',
        subject: 'outlet',
        at: 'publishedAt, or seenAt when the source gives no publication time (GDELT DOC)',
        key: 'rss: <outlet>[@<vantage>]:<guid or link>; gdelt-doc: gdelt:<url>',
        fields: {
            url: { type: 'string', u: 'exact', semantic: 'url', describe: 'the article\'s address as the source gives it (tracking parameters kept)' },
            canonicalUrl: { type: 'string?', u: 'exact', semantic: 'url', describe: 'a permalink guid when it differs from url' },
            outlet: { type: 'string', u: 'exact', semantic: 'id', describe: 'the outlet: the blueprint\'s id for a feed (bbc), the domain for GDELT (chinatimes.com)' },
            outletCountry: { type: 'string?', u: 'exact', semantic: 'code', codes: 'iso-3166-1', describe: 'ISO 3166-1 alpha-2 of the outlet; null when GDELT names a country the tables do not hold' },
            language: { type: 'string?', u: 'exact', semantic: 'code', codes: 'bcp-47', describe: 'BCP 47 of the article; null when the source names a language the tables do not hold' },
            headline: { type: 'string', u: 'exact', semantic: 'text' },
            summary: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the feed\'s description or summary as plain text, clipped to 500 characters' },
            publishedAt: { type: 'time?', u: 'exact', semantic: 'time', describe: 'the outlet\'s publication time; null when the source does not give it' },
            updatedAt: { type: 'time?', u: 'exact', semantic: 'time', describe: 'Atom\'s updated when it differs from published' },
            seenAt: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when GDELT first saw the article (its seendate, 15-minute steps)' },
            authors: { type: 'string[]?', u: 'exact', semantic: 'text' },
            section: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the first category or subject the feed gives' },
            entities: { type: 'string[]?', u: 'exact', semantic: 'text', describe: 'the feed\'s further categories (tags, places, people), as written' },
        },
        quality: { assertion: 'reported' },
    },
    'news.event': {
        describe: 'One GDELT 2.0 event: who did what to whom, where, coded in CAMEO from the news, with how much coverage and tone',
        subject: 'country',
        at: 'the event\'s day as GDELT dates it (SQLDATE); data.added is the 15-minute file that carried it',
        key: 'gdelt:<GLOBALEVENTID>',
        fields: {
            eventId: { type: 'string', u: 'exact', semantic: 'id', describe: 'GLOBALEVENTID' },
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'SQLDATE: the day of the event as reported; may be long before added' },
            added: { type: 'time', u: 'exact', semantic: 'time', describe: 'DATEADDED: the export file\'s 15-minute slot' },
            actor1: actor,
            actor2: actor,
            rootEvent: { type: 'boolean', u: 'exact', describe: 'IsRootEvent: the event is in the article\'s lead' },
            cameo: { type: 'string', u: 'exact', semantic: 'code', codes: 'cameo-event', describe: 'EventCode (e.g. 190 "use conventional military force")' },
            cameoBase: { type: 'string', u: 'exact', semantic: 'code', codes: 'cameo-event' },
            cameoRoot: { type: 'string', u: 'exact', semantic: 'code', codes: 'cameo-event', describe: 'the root code, 01–20' },
            quadClass: { type: [1, 2, 3, 4], u: 'exact', semantic: 'code', describe: '1 verbal cooperation, 2 material cooperation, 3 verbal conflict, 4 material conflict' },
            goldstein: { type: 'number', unit: '1', semantic: 'index', u: 'none-given', describe: 'GoldsteinScale, −10 … +10: the theoretical impact of this event type on a country\'s stability, from its CAMEO code alone' },
            mentions: { type: 'integer', unit: '1', semantic: 'count', u: 'exact', describe: 'NumMentions in the first 15 minutes' },
            sources: { type: 'integer', unit: '1', semantic: 'count', u: 'exact' },
            articles: { type: 'integer', unit: '1', semantic: 'count', u: 'exact' },
            tone: { type: 'number', unit: '1', semantic: 'index', u: 'none-given', describe: 'AvgTone, −100 … +100 (usually −10 … +10) over the mentioning documents' },
            location: { ...location, describe: `ActionGeo: where the action happened. ${location.describe}` },
            actor1Location: location,
            actor2Location: location,
            sourceUrl: { type: 'string', u: 'exact', semantic: 'url', describe: 'SOURCEURL: the first article that reported it' },
        },
        quality: { assertion: 'reported' },
    },
};
