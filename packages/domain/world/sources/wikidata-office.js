import { clocked, json } from './text.js';

const QID = /^Q[1-9]\d*$/;
const ENTITY = 'http://www.wikidata.org/entity/';
const local = uri => String(uri ?? '').replace(ENTITY, '').replace(/^statement\//, '');
const dayOf = t => (/^\d{4}-\d{2}-\d{2}T/.test(t ?? '') ? t.slice(0, 10) : null);

/**
 * Who holds an office (`position`: the holders of that Wikidata position, P39), or which offices one person holds
 * (`person`: their positions held, P39, and the organisations that name them chief executive, P169). SPARQL on the
 * Wikidata Query Service; the bioguide id (P1157) and the SEC CIK (P5531) of each person come with it.
 */
function query({ position, person }) {
    const ids = `OPTIONAL { ?person wdt:P1157 ?bioguide } OPTIONAL { ?person wdt:P5531 ?cik }
  OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" } }`;
    // The position's jurisdiction (P1001) as ISO 3166-1 alpha-3 (P298): where a change of its holder acts.
    if (position) return `SELECT ?st ?prop ?person ?personLabel ?pos ?posLabel ?org ?orgLabel ?start ?end ?bioguide ?cik ?iso3 WHERE {
  BIND(wd:${position} AS ?pos) BIND("P39" AS ?prop) ?person p:P39 ?st . ?st ps:P39 ?pos .
  OPTIONAL { ?pos wdt:P1001 ?jurisdiction . ?jurisdiction wdt:P298 ?iso3 }
  ${ids}`;
    return `SELECT ?st ?prop ?person ?personLabel ?pos ?posLabel ?org ?orgLabel ?start ?end ?bioguide ?cik WHERE {
  BIND(wd:${person} AS ?person)
  { ?person p:P39 ?st . ?st ps:P39 ?pos . BIND("P39" AS ?prop) } UNION { ?org p:P169 ?st . ?st ps:P169 ?person . BIND("P169" AS ?prop) }
  ${ids}`;
}

/**
 * Wikidata's statements of who holds an office, from when to when (docs/sources.md § wikidata-office), as
 * `office.holds-office` records: the link between a person and an office. Keyless; the query service asks for a
 * user agent with a contact and one query at a time. Key: the statement id with its start and end, so an end added
 * later is a new record. A statement with neither a start nor an end is no record (it says when nothing happened).
 */
export default {
    id: 'wikidata-office',
    describe: 'Wikidata: the holders of a public position (P39), or the offices one person holds (P39, chief executive P169), with start and end; keyless',
    classes: ['office.holds-office'],
    terms: 'wikidata',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { position: 'string?', person: 'string?' },
    requests({ position, person }) {
        if (!position === !person) throw new Error('wikidata-office: name a position or a person, not both');
        if (!QID.test(position ?? person)) throw new Error(`wikidata-office: a Wikidata item is Q<number>, not ${JSON.stringify(position ?? person)}`);
        const q = new URLSearchParams({ format: 'json', query: query({ position, person }) });
        return [{
            url: `https://query.wikidata.org/sparql?${q}`,
            headers: { accept: 'application/sparql-results+json', 'user-agent': 'CommandAGI-scripts/1.0 (https://commandagi.com; hello@commandagi.com)' },
        }];
    },
    parse({ position, person }, responses) {
        const byStatement = new Map();
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results?.bindings)) throw new Error('wikidata-office: no bindings in the answer');
            for (const b of body.results.bindings) {
                const v = name => b[name]?.value ?? null;
                const st = local(v('st'));
                if (!st) continue;
                const entry = byStatement.get(st) ?? { b, bioguide: new Set(), cik: new Set(), iso3: new Set() };
                if (v('bioguide')) entry.bioguide.add(v('bioguide'));
                if (/^[A-Z]{3}$/.test(v('iso3') ?? '')) entry.iso3.add(v('iso3'));
                if (v('cik')) entry.cik.add(v('cik').padStart(10, '0'));
                byStatement.set(st, entry);
            }
        }
        const records = [];
        for (const [st, { b, bioguide, cik, iso3 }] of byStatement) {
            const v = name => b[name]?.value ?? null;
            const from = dayOf(v('start')), to = dayOf(v('end'));
            const at = from ?? to;
            if (!at) continue;
            const who = local(v('person'));
            const ceo = v('prop') === 'P169';
            const office = ceo ? `wikidata:${local(v('org'))}:P169` : `wikidata:${local(v('pos'))}`;
            const officeName = ceo ? `chief executive officer of ${v('orgLabel')}` : v('posLabel');
            const name = v('personLabel') ?? who;
            records.push({
                key: `${st}:${from ?? '-'}:${to ?? '-'}`,
                class: 'office.holds-office',
                at,
                title: `${name}: ${officeName}, ${from ?? '?'} to ${to ?? 'now'}`,
                about: position ? `wikidata:${position}` : `wikidata:${person}`,
                data: {
                    person: name,
                    personIds: [`wikidata:${who}`, ...[...bioguide].sort().map(id => `bioguide:${id}`), ...[...cik].sort().map(id => `cik:${id}`)],
                    office, officeName, title: null, from, to,
                    source: `https://www.wikidata.org/wiki/${ceo ? local(v('org')) : who}#${ceo ? 'P169' : 'P39'}`,
                    // One jurisdiction only: an office of two states places none.
                    country: iso3.size === 1 ? [...iso3][0] : null,
                    previous: null,
                },
            });
        }
        // A position's holders in one read name each one's predecessor: the holder whose tenure started last before
        // theirs (a change of holder is a leadership change; docs/world-events.md § the mappers). A second term of the
        // same person names the person before it, so a renewal is told apart by the person ids.
        if (position) {
            const started = records.filter(r => r.data.from).sort((a, c) => a.data.from.localeCompare(c.data.from) || a.key.localeCompare(c.key));
            for (const r of started) {
                const before = started.filter(o => o.data.from < r.data.from && o.data.personIds[0] !== r.data.personIds[0]).at(-1);
                if (before) r.data.previous = { person: before.data.person, personIds: before.data.personIds, from: before.data.from, to: before.data.to };
            }
        }
        return clocked(records);
    },
};
