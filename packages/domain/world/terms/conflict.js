/**
 * The terms of the conflict event sources (docs/records.md § 5).
 */
export default {
    ucdp: {
        holder: 'Uppsala Conflict Data Program, Department of Peace and Conflict Research, Uppsala University',
        attribution: 'Source: UCDP Candidate Events Dataset (Hegre, Croicu, Eck and Högbladh 2020, Research & Politics), Uppsala Conflict Data Program, CC BY 4.0',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://ucdp.uu.se/downloads/',
        source: 'read 2026-10-13: "All datasets are free of charge and licensed under CC BY 4.0 — you are free to use and redistribute them provided you cite the relevant publications listed with each dataset"',
    },
    acled: {
        holder: 'Armed Conflict Location & Event Data (ACLED)',
        attribution: 'Source: Armed Conflict Location & Event Data (ACLED), acleddata.com',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: null,
        url: 'https://acleddata.com/eula',
        source: 'read 2026-10-13 (End User License Agreement § 3.1): materials made from ACLED data may be distributed only when "transformative, such that they cannot be reverse engineered to recreate the Licensed Content"; "It is not sufficient for Licensed Content to simply be supplemented, appended, excerpted, reorganized, or made available through Licensee\'s own dashboard"',
    
        reads: 'held',
        hold: 'the letter to ACLED (consent-requests/acled.md, sent 2026-10-15) says "Until we hold the right licence, we do not read ACLED data." ACLED answered with licence terms (2026-10-16); no licence is held yet.',
    },
};
