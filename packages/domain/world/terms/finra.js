/** FINRA's terms for its equity data (docs/records.md § 5; adapters `finra-short-volume`, `finra-otc`). Checked 2026-10-12. */
export default {
    finra: {
        holder: 'Financial Industry Regulatory Authority (FINRA)',
        attribution: 'Source: FINRA. FINRA is the owner and source of this data and of data derived from it.',
        // Equity data terms §2.3: redistribution to end users only free of charge, for their non-commercial use, and
        // end users may not redistribute it further. A public thread cannot keep that last condition, so: no.
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'FINRA API terms §3.4 require access with FINRA-issued credentials (a free "Public" credential); the platform holds none yet. The finra.org terms of use forbid bulk copying and scraping of the website; the CDN files are linked from it.',
        url: 'https://developer.finra.org/specific-terms-equity-data',
    },
};
