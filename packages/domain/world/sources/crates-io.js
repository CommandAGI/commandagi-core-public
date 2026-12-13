import { contactOf } from './contact.js';
import { NAMES, purl, semverPre } from './packages.js';
import { clip, clocked, json } from './text.js';

/**
 * crates.io's API (docs/sources.md § crates-io), keyless, under its crawler policy: at most one request a second, and a
 * User-Agent that names us and a contact. One `crate`'s newest 20 versions by date, each a `package.release`; a version
 * its owner yanked is also a `package.yank` (`at` its last update, which the yank makes). The contact is the platform's
 * held `sec.USER_AGENT` address (optional: without it the User-Agent names our site only); it is never in a record.
 */
export default {
    id: 'crates-io',
    describe: "crates.io: a crate's newest versions, their publication and their yanks; keyless, one request a second",
    classes: ['package.release', 'package.yank'],
    terms: 'crates-io',
    needs: [],
    optional: ['sec.USER_AGENT'],
    minEvery: '1h',
    rate: { by: 'crates-io', limits: [{ per: '1s', max: 1 }] },
    params: { crate: 'string' },
    requests({ crate }, { secrets } = {}) {
        if (!NAMES.cargo.test(crate)) throw new Error(`crates-io: ${JSON.stringify(crate)} is not a crate name`);
        const contact = contactOf(secrets?.['sec.USER_AGENT']);
        return [{
            url: `https://crates.io/api/v1/crates/${crate}/versions?per_page=20&sort=date`,
            headers: { accept: 'application/json', 'user-agent': `CommandAGI-scripts (+https://commandagi.com${contact ? `; ${contact}` : ''})` },
        }];
    },
    parse({ crate }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.versions)) throw new Error(`crates-io: ${body.errors?.[0]?.detail ?? 'not a version list'}`);
            for (const v of body.versions) {
                if (!v.num || !v.created_at) continue;
                const url = `https://crates.io/crates/${crate}/${v.num}`;
                records.push({
                    key: `cargo:${crate}@${v.num}`,
                    class: 'package.release',
                    at: v.created_at,
                    title: clip(`${crate} ${v.num} published on crates.io${v.yanked ? ' (since yanked)' : ''}`, 300),
                    about: purl('cargo', crate),
                    data: {
                        ecosystem: 'cargo', name: crate, version: v.num, published: v.created_at, prerelease: semverPre(v.num), license: v.license ?? null,
                        description: clip(v.description, 300), publisher: v.published_by?.login ?? null, url,
                    },
                });
                if (v.yanked && v.updated_at) records.push({
                    key: `cargo:${crate}@${v.num}:yanked`,
                    class: 'package.yank',
                    at: v.updated_at,
                    title: clip(`${crate} ${v.num} yanked from crates.io${v.yank_message ? `: ${v.yank_message}` : ''}`, 300),
                    about: purl('cargo', crate),
                    data: { ecosystem: 'cargo', name: crate, version: v.num, message: clip(v.yank_message, 300), url },
                });
            }
        }
        return clocked(records);
    },
};
