/**
 * The Census Bureau's API terms (docs/records.md § 5; adapter `census-eits`; docs/providers/us-census.md). Commercial
 * use is allowed. An app must show the notice below, must not use the Census name to imply endorsement, and must not
 * try to identify a person, household or business. Checked 2026-10-06; the notice read again 2026-11-07.
 */
const notice = 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.';

export default {
    census: {
        holder: 'U.S. Census Bureau',
        notice,
        attribution: `Source: U.S. Census Bureau. ${notice}`,
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.census.gov/data/developers/about/terms-of-service.html',
    },
};
