/**
 * The terms of the security sources (docs/records.md § 5; adapters `nvd-cve`, `cisa-kev`, `github-advisories`, `osv`),
 * read 2026-10-13. Each `source` quotes the clause the `redistribute` value rests on.
 */
export default {
    nvd: {
        holder: 'National Institute of Standards and Technology (NVD)',
        attribution: 'This product uses the NVD API but is not endorsed or certified by the NVD. Descriptions are clipped.',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: "a CVE's description and a CNA's score are the CNA's; the NVD's analysis is the NVD's",
        url: 'https://nvd.nist.gov/developers/terms-of-use',
        source: 'read 2026-10-13: the notice "This product uses the NVD API but is not endorsed or certified by the NVD."; "If you modify the content accessed through the API, you may not attribute the source as the NVD."; keyless "5 requests in a rolling 30 second window" (https://nvd.nist.gov/developers/start-here)',
    },
    cisa: {
        holder: 'Cybersecurity and Infrastructure Security Agency',
        attribution: 'Source: CISA Known Exploited Vulnerabilities Catalog',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.cisa.gov/sites/default/files/licenses/kev/license.txt',
        source: 'read 2026-10-13: "The KEV database is distributed under the Creative Commons 0 1.0 License. You may use this data in any legal manner"; no CISA logo or implied endorsement',
    },
    'github-advisories': {
        holder: 'GitHub, Inc. (GitHub Advisory Database)',
        attribution: 'Source: GitHub Advisory Database (https://github.com/advisories), CC BY 4.0',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://github.com/github/advisory-database/blob/main/LICENSE.md',
        source: 'read 2026-10-13: CC BY 4.0; "The attribution term may be fulfilled by linking to the GitHub Advisory Database at <https://github.com/advisories> or to individual GitHub Advisory Database records used"; each record links its advisory',
    },
    osv: {
        holder: 'OSV.dev (Google) and the databases it gathers',
        attribution: "Source: OSV.dev; each advisory under its database's licence (GitHub, PyPA, Go: CC BY 4.0; RustSec: CC0)",
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: "each advisory is its database's: Ubuntu's are CC BY-SA 4.0 (no monitor reads them)",
        url: 'https://google.github.io/osv.dev/data/',
        source: 'read 2026-10-13: the data page lists each source\'s licence (CC BY 4.0, CC0, MIT, Apache 2.0, "Ubuntu ( CC-BY-SA 4.0 )"); the FAQ: "Is the API rate limited? No. Currently there is not a limit on the API."',
    },
};
