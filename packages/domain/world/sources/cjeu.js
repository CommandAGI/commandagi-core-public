import { clip, daysBefore, DAY_CLOCK, json } from './text.js';

const NAL = 'http://publications.europa.eu/resource/authority/';
const local = uri => String(uri ?? '').split('/').pop();
/** The two courts of the CJEU, by the CELEX type of a judgment (CJ: the Court of Justice, TJ: the General Court). */
export const CJEU_COURTS = Object.freeze({
    CJ: { id: 'cjeu', name: 'Court of Justice of the European Union' },
    TJ: { id: 'eu-general-court', name: 'General Court of the European Union' },
});

/**
 * The judgments of the Court of Justice of the European Union and the General Court (docs/sources.md § cjeu), through
 * the Publications Office's CELLAR SPARQL endpoint, where EUR-Lex keeps its case law (keyless; EUR-Lex metadata is
 * CC0). One `court.judgment` record per judgment (CELEX sector 6, resource type JUDG) delivered from 14 days before
 * `since` (CELLAR adds a judgment a day or more after its delivery; a first read: the newest 500), keyed by its CELEX
 * number, with its ECLI, the formation that delivered it (`CHAMB_GD_C`: the Grand Chamber), the countries the case
 * comes from and its English title. EUR-Lex's own pages sit behind a JavaScript challenge; CELLAR is the published
 * machine interface.
 */
export default {
    id: 'cjeu',
    describe: 'The CJEU and the General Court: each judgment\'s CELEX, ECLI, formation, countries and English title (CELLAR SPARQL), keyless',
    classes: ['court.judgment'],
    terms: 'eur-lex',
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '1d',
    params: {},
    requests(_params, { since } = {}) {
        const from = daysBefore(since, 14);
        const query = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?celex ?date ?ecli ?formation ?country ?title WHERE {
  ?work cdm:work_has_resource-type <${NAL}resource-type/JUDG> ;
        cdm:resource_legal_id_celex ?celex ;
        cdm:work_date_document ?date .
${from ? `  FILTER (?date >= "${from}"^^xsd:date)\n` : ''}  FILTER (STRSTARTS(STR(?celex), "6"))
  OPTIONAL { ?work cdm:case-law_ecli ?ecli }
  OPTIONAL { ?work cdm:case-law_delivered_by_court-formation ?formation }
  OPTIONAL { ?work cdm:case-law_originates_in_country ?country }
  OPTIONAL { ?expr cdm:expression_belongs_to_work ?work ; cdm:expression_uses_language <${NAL}language/ENG> ; cdm:expression_title ?title }
} ORDER BY DESC(?date) DESC(?celex) LIMIT 500`;
        const params = new URLSearchParams({ query, format: 'application/sparql-results+json' });
        return [{ url: `https://publications.europa.eu/webapi/rdf/sparql?${params}`, headers: { accept: 'application/sparql-results+json' } }];
    },
    parse(_params, responses) {
        const byCelex = new Map();
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results?.bindings)) throw new Error('cjeu: no bindings in the answer');
            for (const b of body.results.bindings) {
                const value = name => b[name]?.value ?? null;
                const celex = value('celex'), date = value('date');
                // A judgment's summary (`62025CJ0528_RES`) is its own work of another type; only the judgment is kept.
                const m = /^6\d{4}(CJ|TJ)\d{4}$/.exec(celex ?? '');
                if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) continue;
                const held = byCelex.get(celex) ?? { celex, type: m[1], date, ecli: null, formation: null, countries: new Set(), title: null };
                held.ecli ??= value('ecli');
                held.formation ??= value('formation') ? local(value('formation')) : null;
                if (value('country')) held.countries.add(local(value('country')));
                // The first English title is kept (a work may carry two expressions' titles).
                held.title ??= value('title')?.replace(/\s+/g, ' ').trim() || null;
                byCelex.set(celex, held);
            }
        }
        return [...byCelex.values()].map(j => {
            const court = CJEU_COURTS[j.type];
            // The title is "Judgment of the Court (Ninth Chamber) of 19 November 2026.#<parties>.#Case C-543/25.": the
            // parties are its second part; the rest is said by the fields.
            const parts = (j.title ?? '').split('#').map(s => s.replace(/\.$/, '').trim()).filter(Boolean);
            const caseName = parts[1] ?? j.celex;
            return {
                key: `${court.id}:${j.celex}`,
                class: 'court.judgment',
                at: j.date,
                title: clip(`${j.ecli ?? j.celex}: ${caseName}, delivered ${j.date}`, 300),
                about: `court:${court.id}`,
                data: {
                    court: court.id, courtName: court.name, citation: j.ecli, ecli: j.ecli, caseName: clip(caseName, 500), delivered: j.date,
                    formation: j.formation, importance: null, countries: [...j.countries].sort(), applications: [], conclusion: null,
                    url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${j.celex}`, document: null,
                },
                quality: { clock: DAY_CLOCK },
            };
        }).sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
    },
};
