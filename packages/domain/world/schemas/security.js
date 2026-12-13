/**
 * Classes of security records (docs/records.md § 2): an NVD CVE, an entry of CISA's Known Exploited Vulnerabilities
 * catalog, and an advisory of GitHub's Advisory Database or of OSV. Each is a body's statement about a weakness
 * (`assertion: "reported"`): a score is the scorer's judgment, and a KEV entry is CISA's report that someone exploits it.
 * A changed entry is a new record (its key holds a hash of what it says), so the log keeps each version.
 */
const reported = { assertion: 'reported' };
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const codeOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'code', describe });
const time = (describe) => ({ type: 'time', u: 'exact', semantic: 'time', describe });
const timeOrNull = (describe) => ({ type: 'time?', u: 'exact', semantic: 'time', describe });
const dateOrNull = (describe) => ({ type: 'date?', u: 'exact', semantic: 'time', describe });
// A CVSS base score is the scorer's judgment on a 0–10 scale printed to one decimal: exact as printed.
const score = (describe) => ({ type: 'number?', u: 'exact', semantic: 'index', unit: '1', describe });

export default {
    'security.cve': {
        describe: 'One version of a CVE as the NVD holds it (CVE API 2.0): its status, its scores, its weaknesses and its products',
        subject: 'the CVE (`cve:<id>`)',
        at: "the NVD's last change of the CVE (UTC; the NVD writes no zone)",
        key: '<CVE id>:<FNV-1a of what the record says>: a change of status, score, weakness, products or KEV dates is a new key',
        identity: [['id']],
        fields: {
            id: id('the CVE id (CVE-2026-12345)'),
            status: text("the NVD's analysis status (Received, Awaiting Analysis, Analyzed, Modified, Deferred, Rejected)"),
            published: time('when the CVE was published to the NVD'),
            modified: time("the NVD's last change"),
            source: id('the CNA that assigned it (its source identifier)'),
            description: textOrNull('the English description, clipped to 1000 characters'),
            cvss3: score('the CVSS v3 base score: the NVD\'s own (Primary) when it scored, else the CNA\'s'),
            cvss3Severity: codeOrNull('LOW, MEDIUM, HIGH or CRITICAL'),
            cvss3Vector: codeOrNull('the CVSS v3 vector'),
            cvss3By: { type: 'string?', u: 'exact', semantic: 'id', describe: 'who scored v3 (nvd@nist.gov or the CNA)' },
            cvss4: score('the CVSS v4 base score, when one is given'),
            cvss4Severity: codeOrNull('LOW, MEDIUM, HIGH or CRITICAL'),
            cwes: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'the weaknesses (CWE-79 …), NVD-CWE-Other and NVD-CWE-noinfo left out' },
            products: { type: 'string[]', u: 'exact', semantic: 'id', describe: '<vendor>:<product> of the vulnerable CPE matches (else of the CNA\'s affected list), at most 20' },
            kevAdded: dateOrNull('the day CISA added it to the KEV catalog, as the NVD copies it'),
            kevDue: dateOrNull("the KEV catalog's due date for federal agencies"),
            references: { type: 'integer', u: 'exact', semantic: 'count', describe: 'how many references the NVD lists' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'security.kev': {
        describe: "An entry of CISA's Known Exploited Vulnerabilities catalog: CISA's report that the CVE is exploited in the wild",
        subject: 'the CVE (`cve:<id>`)',
        at: 'the day CISA added it (an amended entry keeps that day)',
        key: '<CVE id>:<FNV-1a of the entry>: an amended entry is a new key',
        identity: [['cve']],
        fields: {
            cve: id('the CVE id'),
            vendor: text('the vendor or project as CISA writes it'),
            product: text('the product as CISA writes it'),
            name: text("CISA's name of the vulnerability"),
            added: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day it was added' },
            due: dateOrNull('the day federal civilian agencies must act by (BOD 22-01)'),
            description: textOrNull('the short description, clipped to 1000 characters'),
            action: textOrNull('the required action, clipped to 500 characters'),
            ransomware: { type: ['Known', 'Unknown'], u: 'exact', describe: 'whether CISA knows of its use in ransomware campaigns' },
            forensicTriage: { type: ['Yes', 'No', null], u: 'exact', describe: 'whether CISA asks for forensic triage (BOD 26-04)' },
            notes: textOrNull('the notes and their links, clipped to 1000 characters'),
            cwes: { type: 'string[]', u: 'exact', semantic: 'code' },
        },
        quality: reported,
    },
    'security.advisory': {
        describe: 'One version of a security advisory of a package: GitHub\'s Advisory Database, or OSV (which gathers GitHub\'s, PyPA\'s, RustSec\'s, Go\'s …)',
        subject: 'the advisory: `ghsa:<id>` for a GitHub advisory, `cve:<id>` for a CVE record, else `osv:<id>`',
        at: 'its last modification as its database says (GitHub `updated_at`, OSV `modified`)',
        key: '<id>:<FNV-1a of what it says>: a change of summary, aliases, severity, packages or withdrawal is a new key; a touch that changes nothing is not',
        identity: [['id']],
        fields: {
            id: id('GHSA-…, PYSEC-…, RUSTSEC-…, GO-…, CVE-…'),
            database: { type: ['github', 'osv'], u: 'exact', describe: 'where the record was read' },
            aliases: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'its other ids (CVE, GHSA …)' },
            summary: textOrNull('one line, clipped to 300 characters'),
            details: textOrNull('the description, clipped to 1000 characters'),
            severity: codeOrNull("the database's word: low, moderate (medium), high, critical"),
            cvss: score('the CVSS v3 base score when the database gives one'),
            cvssVector: codeOrNull('the CVSS vector the database gives (v3 first, else v4)'),
            cwes: { type: 'string[]', u: 'exact', semantic: 'code' },
            published: timeOrNull('when it was published'),
            modified: time('its last modification'),
            withdrawn: timeOrNull('when it was withdrawn: a withdrawn advisory is no longer the database\'s claim'),
            packages: { type: 'object[]', u: 'exact', describe: '{ ecosystem, name, vulnerable, fixed } per affected package, at most 20; `vulnerable` the range as the database writes it, `fixed` the first fixed version or null' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
};
