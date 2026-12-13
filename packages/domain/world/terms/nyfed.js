/** The New York Fed's terms (docs/records.md § 5; adapter `nyfed-markets`). Checked 2026-10-12. */
export default {
    nyfed: {
        holder: 'Federal Reserve Bank of New York',
        // The notice its terms require of anyone who uses or distributes reference-rate data.
        attribution: 'The reference rates are subject to the Terms of Use posted at newyorkfed.org. The New York Fed is not responsible for publication of the reference rates by CommandAGI, does not sanction or endorse any particular republication, and has no liability for your use. CommandAGI is not affiliated with the New York Fed.',
        // Content may be shared with its notices kept, changes labelled and the same permissions passed on.
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'SOFR and BGCR are calculated from data licensed to the New York Fed by DTCC Solutions LLC; neither has liability for the content. The New York Fed name may not be used for a commercial purpose.',
        url: 'https://www.newyorkfed.org/privacy/termsofuse',
    },
};
