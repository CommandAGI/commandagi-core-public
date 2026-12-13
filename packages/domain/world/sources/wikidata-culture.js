import { clip, daysBefore, DAY_CLOCK, json } from './text.js';

const ENTITY = 'http://www.wikidata.org/entity/';
const local = uri => String(uri ?? '').replace(ENTITY, '').replace(/^statement\//, '');
const QID = /^Q[1-9]\d*$/;
const ENWIKI = /^https:\/\/en\.wikipedia\.org\/wiki\/\S+$/;
/** A time of day precision (11) or finer as its day; a coarser one (a year, a month) says no day and is no record. */
const dayOf = (t, precision) => (Number(precision) >= 11 && /^\d{4}-\d{2}-\d{2}T/.test(t ?? '') ? t.slice(0, 10) : null);
const iso = day => `${day}T00:00:00Z`;
/** A day `days` after `since`'s, YYYY-MM-DD (no clock is read). */
const daysAfter = (since, days) => new Date(Date.parse(since) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The kinds of work a release names (P31): a film, an album and a studio album, a video game, a television series.
 * The release of one is its first publication date (P577) of day precision, wherever it was.
 */
export const WORK_TYPES = Object.freeze({ Q11424: 'film', Q482994: 'album', Q208569: 'album', Q7889: 'video game', Q5398426: 'television series' });
const KINDS = ['deaths', 'awards', 'releases'];
const CLASS = { deaths: 'culture.death', awards: 'culture.award', releases: 'culture.release' };
const LABELS = 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" }';
const ARTICLE = v => `OPTIONAL { ?article${v} schema:about ?${v} ; schema:isPartOf <https://en.wikipedia.org/> }`;

/** The SPARQL of one kind, its window from `from` (a day) to `to` (a day, excluded). */
function query(kind, { from, to, minLinks }) {
    const window = `FILTER (?when >= "${iso(from)}"^^xsd:dateTime && ?when < "${iso(to)}"^^xsd:dateTime && ?prec >= 11)`;
    if (kind === 'deaths') return `SELECT ?person ?personLabel ?when ?prec ?links ?articleperson ?iso3 WHERE {
  ?person p:P570/psv:P570 ?v . ?v wikibase:timeValue ?when ; wikibase:timePrecision ?prec .
  ${window}
  ?person wdt:P31 wd:Q5 ; wikibase:sitelinks ?links . FILTER (?links >= ${minLinks})
  ${ARTICLE('person')}
  OPTIONAL { ?person wdt:P27 ?c . ?c wdt:P298 ?iso3 }
  ${LABELS}
} LIMIT 2000`;
    if (kind === 'awards') return `SELECT ?st ?winner ?winnerLabel ?award ?awardLabel ?when ?prec ?links ?awardLinks ?articlewinner ?human WHERE {
  ?winner p:P166 ?st . ?st ps:P166 ?award ; pqv:P585 ?v . ?v wikibase:timeValue ?when ; wikibase:timePrecision ?prec .
  ${window}
  ?award wikibase:sitelinks ?awardLinks . FILTER (?awardLinks >= ${minLinks})
  ?winner wikibase:sitelinks ?links .
  ${ARTICLE('winner')}
  BIND(EXISTS { ?winner wdt:P31 wd:Q5 } AS ?human)
  ${LABELS}
} LIMIT 2000`;
    // A release: an item of a work type with a publication date in the window; its first publication date of day
    // precision over every statement is the release (a film shown at a festival before its run is released then).
    return `SELECT ?item ?itemLabel ?type ?first ?links ?articleitem ?iso3 WHERE {
  { SELECT ?item ?type ?links (MIN(?any) AS ?first) WHERE {
      hint:Query hint:optimizer "None" .
      VALUES ?type { ${Object.keys(WORK_TYPES).map(q => `wd:${q}`).join(' ')} }
      ?item wdt:P31 ?type ; p:P577/psv:P577 ?v .
      ?v wikibase:timeValue ?when ; wikibase:timePrecision ?prec .
      ${window}
      ?item wikibase:sitelinks ?links . FILTER (?links >= ${minLinks})
      ?item p:P577/psv:P577 ?w . ?w wikibase:timeValue ?any ; wikibase:timePrecision ?p2 . FILTER (?p2 >= 11)
  } GROUP BY ?item ?type ?links }
  ${ARTICLE('item')}
  OPTIONAL { ?item wdt:P495 ?c . ?c wdt:P298 ?iso3 }
  ${LABELS}
} LIMIT 2000`;
}

/** A label, or null where the label service fell back to the item's id. */
const labelOf = (b, name, qid) => {
    const l = b[`${name}Label`]?.value ?? null;
    return l && l !== qid ? l : null;
};

/**
 * Wikidata's structured facts of culture (docs/sources.md § wikidata-culture), by SPARQL on the Wikidata Query
 * Service, keyless (CC0), one kind a source:
 *   - `deaths`: humans (P31 Q5) whose date of death (P570, day precision) is in the window, with at least `minLinks`
 *     sitelinks (absent: 20): `culture.death`, one record per person;
 *   - `awards`: an award received (P166) with its point in time (P585, day precision) in the window, of an award with
 *     at least `minLinks` sitelinks (absent: 15): `culture.award`, one record per statement;
 *   - `releases`: a film, an album, a video game or a television series (`WORK_TYPES`) whose first publication date
 *     (P577, day precision) is in the window, with at least `minLinks` sitelinks (absent: 10): `culture.release`.
 * The window is the 30 days before `since` (a first read: the 30 days before the adapter's start; a reader with no
 * since names `day`) to the end of its day: a release announced ahead is read on its day, when it happened. Each person is kept with their English Wikipedia article, the fact a public figure
 * rests on (docs/compliance.md WE-1); a person with none is no record. The query service asks for a user agent with a
 * contact and one query at a time; an awards query takes about 40 s, so a source reads at most once a day.
 */
export default {
    id: 'wikidata-culture',
    describe: 'Wikidata: deaths of notable people, awards given and film, album, game and series releases in a window (SPARQL), keyless, CC0',
    classes: ['culture.death', 'culture.award', 'culture.release'],
    terms: 'wikidata',
    needs: [],
    optional: [],
    minEvery: '1d',
    start: '1d',
    // The query service allows one query at a time per client and 60 s of query time a minute.
    rate: { by: 'wikidata-query', every: '60s' },
    params: { kind: KINDS, minLinks: 'number?', day: 'string?' },
    requests({ kind, minLinks, day }, { since } = {}) {
        if (!KINDS.includes(kind)) throw new Error(`wikidata-culture: kind is one of ${KINDS.join(', ')}`);
        const min = minLinks ?? { deaths: 20, awards: 15, releases: 10 }[kind];
        if (!Number.isInteger(min) || min < 1 || min > 500) throw new Error('wikidata-culture: minLinks is a whole number from 1 to 500');
        // The window's anchor: the read's since (the adapter's start gives a first read one), else the day a reader names.
        const anchor = since ?? (/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') ? `${day}T00:00:00Z` : null);
        if (!anchor) throw new Error('wikidata-culture: a read needs since, or day (YYYY-MM-DD)');
        const q = new URLSearchParams({ format: 'json', query: query(kind, { from: daysBefore(anchor, 30), to: daysAfter(anchor, 1), minLinks: min }) });
        return [{
            url: `https://query.wikidata.org/sparql?${q}`,
            headers: { accept: 'application/sparql-results+json', 'user-agent': 'CommandAGI-scripts/1.0 (https://commandagi.com; hello@commandagi.com)' },
        }];
    },
    parse({ kind }, responses) {
        const byKey = new Map();
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results?.bindings)) throw new Error('wikidata-culture: no bindings in the answer');
            for (const b of body.results.bindings) {
                const v = name => b[name]?.value ?? null;
                if (kind === 'deaths') {
                    const qid = local(v('person')), day = dayOf(v('when'), v('prec'));
                    const article = v('articleperson');
                    if (!QID.test(qid) || !day || !ENWIKI.test(article ?? '')) continue;
                    const held = byKey.get(qid) ?? { qid, day, links: Number(v('links')), article, name: labelOf(b, 'person', qid) ?? decodeURIComponent(article.split('/wiki/')[1]).replace(/_/g, ' '), countries: new Set() };
                    if (/^[A-Z]{3}$/.test(v('iso3') ?? '')) held.countries.add(v('iso3'));
                    byKey.set(qid, held);
                }
                else if (kind === 'awards') {
                    const st = local(v('st')), winner = local(v('winner')), award = local(v('award')), day = dayOf(v('when'), v('prec'));
                    const human = v('human') === 'true', article = v('articlewinner');
                    // A person is kept only with their article (WE-1); a work or an organisation may have none.
                    if (!st || !QID.test(winner) || !QID.test(award) || !day || (human && !ENWIKI.test(article ?? ''))) continue;
                    byKey.set(st, { st, day, winner, human, article: ENWIKI.test(article ?? '') ? article : null, name: labelOf(b, 'winner', winner) ?? winner, award, awardName: labelOf(b, 'award', award) ?? award, links: Number(v('links')), awardLinks: Number(v('awardLinks')) });
                }
                else {
                    const qid = local(v('item')), day = dayOf(v('first'), 11), type = local(v('type'));
                    if (!QID.test(qid) || !day || !WORK_TYPES[type]) continue;
                    const held = byKey.get(qid) ?? { qid, day, type, links: Number(v('links')), article: ENWIKI.test(v('articleitem') ?? '') ? v('articleitem') : null, name: labelOf(b, 'item', qid) ?? qid, countries: new Set() };
                    if (/^[A-Z]{3}$/.test(v('iso3') ?? '')) held.countries.add(v('iso3'));
                    byKey.set(qid, held);
                }
            }
        }
        const records = [];
        for (const x of byKey.values()) {
            if (kind === 'deaths') records.push({
                key: `${x.qid}:died:${x.day}`, class: CLASS.deaths, at: x.day, title: clip(`${x.name} died ${x.day}`, 300), about: `wikidata:${x.qid}`,
                data: { item: `wikidata:${x.qid}`, name: clip(x.name, 300), day: x.day, sitelinks: x.links, article: x.article, countries: [...x.countries].sort(), source: `https://www.wikidata.org/wiki/${x.qid}#P570` },
                quality: { clock: DAY_CLOCK },
            });
            else if (kind === 'awards') records.push({
                key: `${x.st}:${x.day}`, class: CLASS.awards, at: x.day, title: clip(`${x.name}: ${x.awardName}, ${x.day}`, 300), about: `wikidata:${x.award}`,
                data: { award: `wikidata:${x.award}`, awardName: clip(x.awardName, 300), awardSitelinks: x.awardLinks, winner: `wikidata:${x.winner}`, winnerName: clip(x.name, 300), human: x.human, sitelinks: x.links, article: x.article, day: x.day, source: `https://www.wikidata.org/wiki/${x.winner}#P166` },
                quality: { clock: DAY_CLOCK },
            });
            else records.push({
                key: `${x.qid}:released:${x.day}`, class: CLASS.releases, at: x.day, title: clip(`${x.name} (${WORK_TYPES[x.type]}) released ${x.day}`, 300), about: `wikidata:${x.qid}`,
                data: { item: `wikidata:${x.qid}`, name: clip(x.name, 300), work: WORK_TYPES[x.type], day: x.day, sitelinks: x.links, article: x.article, countries: [...x.countries].sort(), source: `https://www.wikidata.org/wiki/${x.qid}#P577` },
                quality: { clock: DAY_CLOCK },
            });
        }
        return records.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
    },
};
