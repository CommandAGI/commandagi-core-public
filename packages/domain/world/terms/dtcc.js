/** DTCC's terms (docs/records.md § 5; adapter `dtcc-sdr`). Checked 2026-10-12. */
export default {
    dtcc: {
        holder: 'The Depository Trust & Clearing Corporation (DTCC Data Repository)',
        attribution: 'Source: DTCC Public Price Dissemination',
        // The site terms forbid redistribution, compiling the content into a database and automated extraction without
        // DTCC's written authorization. 17 CFR 43.3(c) makes the data free to the public; it says nothing on reuse.
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'No monitor reads it until DTCC authorizes automated access in writing (docs/providers/dtcc.md).',
        url: 'https://www.dtcc.com/terms',
    
        reads: 'held',
        hold: 'the letter to DTCC (consent-requests/dtcc.md, drafted 2026-10-12) says "Until then we do not read pddata.dtcc.com by automated means."',
    },
};
