/** The SEC's terms (docs/records.md § 5; adapters `sec-ftd`, `sec-13f`, and the EDGAR adapters). Checked 2026-10-12. */
export default {
    sec: {
        holder: 'U.S. Securities and Exchange Commission',
        // A work of the US government (17 USC 105). EDGAR filings are published as filed; their content is the filers'.
        attribution: 'Source: SEC EDGAR',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'CUSIP identifiers in the fails-to-deliver files and 13F tables are licensed by CUSIP Global Services; the SEC says nothing on their reuse. Fair access: at most 10 requests a second from all our machines together, with a declared user agent.',
        url: 'https://www.sec.gov/about/privacy-information',
    },
};
