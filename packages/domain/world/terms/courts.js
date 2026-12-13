/**
 * The terms of the courts outside the United States (docs/records.md § 5; adapters `find-case-law`, `hudoc`; the CJEU's
 * case law through CELLAR is `eur-lex`'s, terms/legislatures.js). Read 2026-11-21.
 */
export default {
    'find-case-law': {
        holder: 'The National Archives (Find Case Law), for the courts and tribunals of England and Wales and the United Kingdom',
        attribution: 'Contains information licensed under the Open Justice Licence v2.0.',
        // "You are free to: copy, publish, distribute and transmit the Information; exploit the Information commercially".
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'a judgment may hold personal data a court restricts: comply with any judicial decision that restricts its use',
        url: 'https://caselaw.nationalarchives.gov.uk/open-justice-licence',
        source: 'read 2026-11-21: Open Justice Licence v2.0, and the public API\'s documentation (1 000 requests in any five minutes per address). The licence excludes "computational analysis of the Information (including indexing by search engines)": we read the feed\'s metadata (court, day, neutral citation, links), never a judgment\'s text, and an event names no party. A document Find Case Law no longer publishes is removed from publication (docs/next/world-events.md § sources)',
    },
    hudoc: {
        holder: 'European Court of Human Rights (HUDOC), Council of Europe',
        attribution: 'Source: HUDOC, European Court of Human Rights (© ECHR-CEDH)',
        // "The information and texts available on the Court's website may be reproduced provided the source is
        // acknowledged (© ECHR-CEDH) and the reproduction is made for private use or for the purposes of information
        // and education in connection with the Court's activities … any such reproduction is free of charge."
        redistribute: 'attribution',
        commercial: 'no',
        thirdParty: null,
        url: 'https://www.echr.coe.int/copyright-and-disclaimer',
        source: 'read 2026-11-21: reproduction for information, with the source, free of charge; HUDOC\'s query service is the one its search page calls and states no other terms',
    },
};
