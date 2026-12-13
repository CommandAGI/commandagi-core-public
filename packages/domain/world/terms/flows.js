/**
 * The terms of the physical-flow sources (docs/records.md § 5; adapters `opensky`, `imf-portwatch`, `caiso-oasis`).
 * Each was read on 2026-10-13.
 */
export default {
    opensky: {
        holder: 'OpenSky Network (association, Burgdorf, Switzerland)',
        attribution: 'Source: The OpenSky Network, https://opensky-network.org',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'licensed for non-profit research and education only; a for-profit entity, and any operational use of the REST API in an automated system, needs a written licence: every monitor keeps the source commented out',
        url: 'https://opensky-network.org/about/terms-of-use',
        source: 'read 2026-10-13, "General Terms of Use & Data License Agreement": "Any use by a for-profit or commercial entity requires written permission and a license granted by the OpenSky Network. … Operational use of the REST API in any live product, service, or automated system also requires a written license, regardless of the entity’s non-profit status." Anonymous REST limits: 400 credits a day per address; a /states/all box of at most 25 square degrees costs 1 credit; 10 s resolution.',
    
        reads: 'held',
        hold: 'the letter to the OpenSky Network (consent-requests/opensky.md, sent 2026-10-15) says "Until we hold a licence, we do not read the API."',
    },
    'imf-portwatch': {
        holder: 'International Monetary Fund (IMF PortWatch, with the University of Oxford)',
        attribution: 'Source: IMF PortWatch (portwatch.imf.org)',
        redistribute: 'attribution',
        commercial: 'ask',
        thirdParty: 'AIS positions from UN Global Platform; vessel registers',
        url: 'https://www.imf.org/en/About/copyright-and-terms',
        source: 'read 2026-10-13, IMF Copyright and Usage, Data: "Users may download, extract, copy, create derivative works, publish, distribute, and use Data" with attribution to the IMF and without altering it; "For any potential commercial reuse of IMF Data, email copyright@imf.org to request permission."; and "The IMF prohibits bulk download of information by automated technology without explicit permission". A monitor reads 30 rows of one chokepoint or port a day through the published ArcGIS query service, not a bulk download; commercial reuse waits on the owner asking the IMF (docs/next.md § waiting on the owner).',
    },
    caiso: {
        holder: 'California Independent System Operator (CAISO)',
        attribution: 'Source: California ISO (OASIS)',
        redistribute: 'attribution',
        commercial: 'yes',
        url: 'https://www.caiso.com/privacy-terms-of-use',
        source: 'read 2026-10-13, Terms of Use (updated 2018-10-02): website materials are "freely available for public use consistent with the general policies of the Public Records Act" and "may be used by you provided that you keep intact all copyright, trademark and other proprietary notices and that you credit the California ISO". API Terms of Use (2019-08-22): no use that "adversely impacts the performance of CAISO\'s systems", and none "for purposes of monitoring the availability, performance or functionality of any of CAISO\'s systems" (a load series is not that).',
    },
};
