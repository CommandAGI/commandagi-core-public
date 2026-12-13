/**
 * Wikidata's terms (docs/records.md § 5; adapter `wikidata-office`). Its structured data is CC0. The query service asks
 * for a user agent that names a contact.
 */
export default {
    wikidata: {
        holder: 'Wikimedia Foundation (Wikidata contributors)',
        attribution: 'Source: Wikidata (wikidata.org), CC0',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.wikidata.org/wiki/Wikidata:Licensing',
        source: 'read 2026-10-12: "Wikidata requires a CC0 license, which is equivalent to public domain"',
    },
    // The English Wikipedia's list of perennial sources (the outlets' catalog, news-outlets.js).
    wikipedia: {
        holder: 'Wikipedia contributors (Wikimedia Foundation)',
        attribution: 'Source: Wikipedia (en.wikipedia.org), CC BY-SA 4.0',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'what is adapted from it is passed on under CC BY-SA 4.0, with a link to the page',
        url: 'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use#7._Licensing_of_Content',
        source: 'read 2026-11-26, § 7: text is under CC BY-SA 4.0; re-users attribute by a link to the page and license changes under the same licence',
    },
};
