/**
 * The terms of the export screening and UN sources (docs/records.md § 5). PortWatch's are in terms/flows.js.
 */
export default {
    'trade-csl': {
        holder: 'International Trade Administration, US Department of Commerce',
        attribution: 'Source: Consolidated Screening List, International Trade Administration (trade.gov)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'the lists are those of Commerce (BIS), State and the Treasury (OFAC), all works of the US government',
        url: 'https://www.trade.gov/consolidated-screening-list',
        source: 'a work of the US government (17 U.S.C. § 105); the file is keyless, the search API needs a subscription key (read 2026-10-13)',
    },
    'un-press': {
        holder: 'United Nations (Meetings Coverage Section)',
        attribution: 'Source: United Nations, press.un.org',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: null,
        url: 'https://www.un.org/en/about-us/terms-of-use',
        source: 'read 2026-10-13: the UN permits downloading and copying "for the User\'s personal, non-commercial use, without any right to resell or redistribute them or to compile or create derivative works therefrom"',
    },
};
