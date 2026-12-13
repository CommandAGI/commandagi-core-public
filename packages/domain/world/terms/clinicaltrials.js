/**
 * ClinicalTrials.gov's terms (docs/records.md § 5; adapter `clinicaltrials`). The live terms page renders by script
 * and its text was not read; the archived terms say the data are free to every requester and ask the user to name
 * ClinicalTrials.gov as the source and the day the data were read. Each record holds its study's URL and its time.
 */
export default {
    clinicaltrials: {
        holder: 'US National Library of Medicine (ClinicalTrials.gov)',
        attribution: 'Source: ClinicalTrials.gov, US National Library of Medicine',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'study records are written by their sponsors and investigators; the NLM does not check them',
        url: 'https://clinicaltrials.gov/about-site/terms-conditions',
        source: 'the live page renders by script (not read, 2026-10-12); the archived terms (webharvest.gov, 2004): "ClinicalTrials.gov data are available to all requesters, both within and outside the United States, at no charge"',
    },
};
