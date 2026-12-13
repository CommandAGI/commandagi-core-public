/**
 * The USPTO's terms (docs/records.md § 5; adapter `uspto-odp`). Patent application data are records the US government
 * publishes (17 U.S.C. § 105). The Open Data Portal's own terms page renders by script and was not read: read it
 * before the first live read (docs/next.md § waiting on the owner).
 */
export default {
    uspto: {
        holder: 'United States Patent and Trademark Office (Open Data Portal)',
        attribution: 'Source: USPTO Open Data Portal (data.uspto.gov)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://data.uspto.gov/support/terms-of-use',
        source: "17 U.S.C. § 105 (works of the US government are not under copyright); the portal's terms page renders by script (not read, 2026-10-12)",
    },
};
