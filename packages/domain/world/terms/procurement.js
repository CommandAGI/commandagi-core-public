/**
 * The terms of the US procurement sources (docs/records.md § 5). Each publishes works of the US government, which have
 * no copyright in the United States (17 U.S.C. § 105).
 */
export default {
    usaspending: {
        holder: 'US Department of the Treasury, Bureau of the Fiscal Service (USAspending.gov)',
        attribution: 'Source: USAspending.gov',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://api.usaspending.gov/',
        source: 'a work of the US government (17 U.S.C. § 105); the API is public and keyless (read 2026-10-13)',
    },
    'sam-gov': {
        holder: 'US General Services Administration (SAM.gov)',
        attribution: 'Source: SAM.gov contract opportunities (GSA)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://open.gsa.gov/api/get-opportunities-public-api/',
        source: 'a work of the US government (17 U.S.C. § 105); the API needs a SAM.gov account\'s public API key (read 2026-10-13)',
    },
    'defense-gov': {
        holder: 'US Department of War (Department of Defense)',
        attribution: 'Source: U.S. Department of War, war.gov contract announcements',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.war.gov/News/Contracts/',
        source: 'a work of the US government (17 U.S.C. § 105); the site\'s own policy page was not reached (its CDN refused this machine\'s reader, 2026-10-13)',
    },
};
