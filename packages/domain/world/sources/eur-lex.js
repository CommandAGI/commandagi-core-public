import { json, daysBefore, DAY_CLOCK } from './text.js';

/**
 * The Official Journal of the European Union, L series (legislation), through the Publications Office's CELLAR SPARQL
 * endpoint (keyless; EUR-Lex metadata is CC0): one record per act published from 7 days before `since` (the adapter's
 * `start` makes a first read's `since` a day ago; without `since`, the newest 500), with its CELEX number, ELI, resource
 * type and English title.
 * EUR-Lex's own pages sit behind a JavaScript challenge; CELLAR is the published machine interface.
 */
export default {
    id: 'eur-lex',
    describe: "EU Official Journal L series: each act's CELEX, ELI, type, dates and English title (CELLAR SPARQL), keyless",
    classes: ['official-journal.act'],
    terms: 'eur-lex',
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '1d',
    params: {},
    requests(_params, { since } = {}) {
        const from = daysBefore(since, 7);
        const query = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?celex ?pub ?date ?type ?eli ?title WHERE {
  ?work cdm:official-journal-act_date_publication ?pub ;
        cdm:resource_legal_id_celex ?celex ;
        cdm:official-journal-act_part_of_collection_document <http://publications.europa.eu/resource/authority/document-collection/OJ-L> .
${from ? `  FILTER (?pub >= "${from}"^^xsd:date)\n` : ''}  OPTIONAL { ?work cdm:work_date_document ?date }
  OPTIONAL { ?work cdm:work_has_resource-type ?type }
  OPTIONAL { ?work cdm:resource_legal_eli ?eli }
  OPTIONAL { ?expr cdm:expression_belongs_to_work ?work ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title }
} ORDER BY DESC(?pub) DESC(?celex) LIMIT 500`;
        const params = new URLSearchParams({ query, format: 'application/sparql-results+json' });
        return [{ url: `https://publications.europa.eu/webapi/rdf/sparql?${params}`, headers: { accept: 'application/sparql-results+json' } }];
    },
    parse(_params, responses) {
        const acts = new Map();
        for (const response of responses) {
            for (const b of json(response).results?.bindings ?? []) {
                const value = name => b[name]?.value ?? null;
                const celex = value('celex'), published = value('pub');
                // A work with two English titles (a corrigendum) comes back twice: the first is kept.
                if (!celex || !/^\d{4}-\d{2}-\d{2}$/.test(published ?? '') || acts.has(celex)) continue;
                const type = value('type')?.split('/').pop() ?? null;
                const title = value('title')?.replace(/\s+/g, ' ').trim() ?? null;
                acts.set(celex, {
                    key: celex,
                    class: 'official-journal.act',
                    at: published,
                    title: `OJ L ${published}: ${title ?? celex}`.slice(0, 400),
                    about: 'official-journal:EU',
                    data: {
                        celex, published, date: /^\d{4}-\d{2}-\d{2}$/.test(value('date') ?? '') ? value('date') : null, type,
                        eli: value('eli'), title: title ? title.slice(0, 2000) : null,
                        url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${encodeURIComponent(celex)}`,
                    },
                    quality: { clock: DAY_CLOCK },
                });
            }
        }
        return [...acts.values()];
    },
};
