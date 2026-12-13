/**
 * The USITC's terms for the Harmonized Tariff Schedule service (hts.usitc.gov/reststop). Not read in full: the terms
 * pages on usitc.gov answered HTTP 403 to every request on 2026-11-05, so the entry is held to `redistribute: "no"`
 * until someone reads them (docs/sources.md § usitc-hts). The files that carry the schedule are written private.
 */
export default {
    usitc: {
        holder: 'United States International Trade Commission',
        attribution: 'Source: USITC, Harmonized Tariff Schedule of the United States (hts.usitc.gov)',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: null,
        url: 'https://hts.usitc.gov/',
        source: 'not read in full (2026-11-05): www.usitc.gov/terms_of_use, /privacy_policy and /copyright answered 403 to curl and to a fetch tool; the service publishes no rate limit, so the adapter asks one request a second',
    },
};
