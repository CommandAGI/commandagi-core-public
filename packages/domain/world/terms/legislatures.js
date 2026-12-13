/**
 * The terms of the legislatures' and official journals' data (docs/records.md § 5; adapters `uk-parliament`,
 * `europarl`, `eur-lex`, `canada-parliament`, `kokkai`, `openstates`; docs/providers/legislatures.md says what was
 * read, and when).
 */
export default {
    'uk-parliament': {
        holder: 'UK Parliament (House of Commons and House of Lords)',
        attribution: 'Contains Parliamentary information licensed under the Open Parliament Licence v3.0.',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'the licence does not cover third-party material in Parliament\'s information',
        url: 'https://www.parliament.uk/site-information/copyright-parliament/open-parliament-licence/',
    },
    europarl: {
        holder: 'European Parliament',
        attribution: 'Source: European Parliament Open Data Portal (CC BY 4.0)',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.europarl.europa.eu/legal-notice/en/',
    },
    'eur-lex': {
        holder: 'Publications Office of the European Union (EUR-Lex, CELLAR)',
        attribution: 'Source: EUR-Lex, https://eur-lex.europa.eu',
        // "EUR-Lex metadata is dedicated to the public domain in accordance with the Creative Commons CC0 1.0".
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://eur-lex.europa.eu/content/legal-notice/legal-notice.html',
    },
    legistar: {
        holder: 'Each city that publishes through Legistar (Granicus\'s Legistar Web API)',
        attribution: 'Source: the city\'s legislative records, through Legistar (webapi.legistar.com)',
        // The API states no licence (its home and examples pages, read 2026-11-21): it serves "items marked as public
        // and available for view on InSite", each city's public legislative record.
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'a matter\'s title may name private persons (a claim, an appointment): never an event\'s title',
        url: 'https://webapi.legistar.com/Home/Examples',
        source: 'read 2026-11-21: no terms or licence on webapi.legistar.com; the records are each city\'s public legislative record. New York (nyc) and Philadelphia (phila) answer 403 without a token',
    },
    'canada-parliament': {
        holder: 'Parliament of Canada (House of Commons, Senate, Library of Parliament)',
        attribution: 'Source: Parliament of Canada (LEGISinfo, ourcommons.ca); not an official version',
        // The Speaker's permission covers accurate, non-official reproduction, and "does not extend to reproduction,
        // distribution or use for commercial purpose of financial gain": commercial use is asked (docs/next.md).
        redistribute: 'attribution',
        commercial: 'ask',
        thirdParty: null,
        url: 'https://www.ourcommons.ca/en/important-notices',
    },
    kokkai: {
        holder: 'National Diet Library (Kokkai Kaigiroku database); each speaker holds the copyright of their speeches',
        attribution: 'Source: 国立国会図書館 国会会議録検索システム (National Diet Library, Minutes of the Diet)',
        // The records hold meetings, speakers and links, not speech text (api.html § 4).
        redistribute: 'attribution',
        commercial: 'ask',
        thirdParty: "speeches are their speakers' works; their use needs the speaker's permission except as the Copyright Act allows",
        url: 'https://kokkai.ndl.go.jp/api.html',
    },
    openstates: {
        holder: 'Open States (Plural Policy)',
        attribution: 'Source: Open States',
        // "No attribution is required for using data obtained via Open States. We make no copyright claim over any of the data".
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://open.pluralpolicy.com/tos/',
    },
};
