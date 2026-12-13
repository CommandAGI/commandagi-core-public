/**
 * What `github-advisories` and `osv` share (docs/sources.md § github-advisories, § osv): one class,
 * `security.advisory`, its subject by the id's own scheme, and a key that changes only when the advisory says
 * something new. Both databases touch an advisory's time without changing it (an import, a reference added); the key is
 * the id and a hash of what a reader acts on, so such a touch is no new record.
 */
import { clip, fnv32 } from './text.js';

/** `ghsa:<id>` for a GitHub advisory, `cve:<id>` for a CVE record, else `osv:<id>` (docs/records.md § 2.3). */
export function advisoryAbout(id) {
    if (/^GHSA-/.test(id)) return `ghsa:${id}`;
    if (/^CVE-\d{4}-\d+$/.test(id)) return `cve:${id}`;
    return `osv:${id}`;
}

/** The record of an advisory's data (`security.advisory`): its key, its title, its subject. */
export function advisoryRecord(data) {
    const said = { aliases: data.aliases, summary: data.summary, severity: data.severity, cvss: data.cvss, cwes: data.cwes, withdrawn: data.withdrawn, packages: data.packages };
    const names = data.packages.map((p) => p.name).filter((n, i, all) => all.indexOf(n) === i).slice(0, 3).join(', ');
    return {
        key: `${data.id}:${fnv32(JSON.stringify(said))}`,
        class: 'security.advisory',
        at: data.modified,
        title: clip(`${data.id}${data.severity ? ` ${data.severity}` : ''}${names ? ` in ${names}` : ''}${data.withdrawn ? ' (withdrawn)' : ''}: ${data.summary ?? ''}`, 300),
        about: advisoryAbout(data.id),
        data,
    };
}
