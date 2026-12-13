import { clip, clocked, fnv32, json } from './text.js';

/**
 * CISA's Known Exploited Vulnerabilities catalog (docs/sources.md § cisa-kev), keyless: the whole catalog in one JSON
 * file (about 1.8 MB, 1 700 entries), each read. One record per entry, keyed by its CVE and a hash of the entry: an
 * entry CISA amends (a ransomware use learned, a due date moved) is a new record beside the first. `vendors` keeps the
 * entries of those vendors or projects (CISA's spelling, any case). The thread drops the keys it has, so a read after
 * the first appends what was added or amended.
 */
export default {
    id: 'cisa-kev',
    describe: "CISA's Known Exploited Vulnerabilities catalog (JSON feed): each entry, and each amendment; keyless",
    classes: ['security.kev'],
    terms: 'cisa',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { vendors: 'string[]?' },
    requests() {
        return [{ url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const vendors = params.vendors?.map((v) => v.toLowerCase());
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.vulnerabilities)) throw new Error('cisa-kev: not the KEV catalog');
            for (const v of body.vulnerabilities) {
                if (!/^CVE-\d{4}-\d+$/.test(v.cveID ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(v.dateAdded ?? '')) continue;
                if (vendors && !vendors.includes(String(v.vendorProject).toLowerCase())) continue;
                const data = {
                    cve: v.cveID, vendor: String(v.vendorProject ?? '').trim(), product: String(v.product ?? '').trim(), name: String(v.vulnerabilityName ?? '').trim(),
                    added: v.dateAdded, due: /^\d{4}-\d{2}-\d{2}$/.test(v.dueDate ?? '') ? v.dueDate : null,
                    description: clip(v.shortDescription, 1000), action: clip(v.requiredAction, 500),
                    ransomware: v.knownRansomwareCampaignUse === 'Known' ? 'Known' : 'Unknown',
                    forensicTriage: ['Yes', 'No'].includes(v.forensicTriage) ? v.forensicTriage : null,
                    notes: clip(v.notes, 1000), cwes: (v.cwes ?? []).filter((c) => typeof c === 'string'),
                };
                records.push({
                    key: `${v.cveID}:${fnv32(JSON.stringify(v))}`,
                    class: 'security.kev',
                    at: v.dateAdded,
                    title: clip(`${v.cveID} known exploited: ${data.name}${data.ransomware === 'Known' ? ' (ransomware)' : ''}${data.due ? `, due ${data.due}` : ''}`, 300),
                    about: `cve:${v.cveID}`,
                    data,
                });
            }
        }
        return clocked(records);
    },
};
