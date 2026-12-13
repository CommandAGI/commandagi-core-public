import { contactOf } from './contact.js';
import { NAMES, pep440Pre, purl } from './packages.js';
import { blocks, bodyOf, clip, clocked, tagText } from './text.js';

/**
 * PyPI (docs/sources.md § pypi), keyless: one project's release feed (`/rss/project/<name>/releases.xml`), its newest
 * 40 releases with their upload times. Why the feed and not the JSON API: the JSON lists every file of every release
 * (torch: 870 KB on 2026-10-13); the feed is about 12 KB and dates each release. A release yanked later is not seen.
 */
export default {
    id: 'pypi',
    describe: "PyPI project release feed: each release of a project and when it was uploaded; keyless",
    classes: ['package.release'],
    terms: 'pypi',
    needs: [],
    // PyPI asks for a User-Agent with a contact (docs/sources.md § pypi): the held sec.USER_AGENT's address.
    optional: ['sec.USER_AGENT'],
    minEvery: '1h',
    params: { package: 'string' },
    requests({ package: name }, { secrets } = {}) {
        if (!NAMES.pypi.test(name)) throw new Error(`pypi: ${JSON.stringify(name)} is not a PyPI project name`);
        const contact = contactOf(secrets?.['sec.USER_AGENT']);
        return [{
            url: `https://pypi.org/rss/project/${name.toLowerCase()}/releases.xml`,
            headers: { accept: 'application/rss+xml', 'user-agent': `CommandAGI-scripts (+https://commandagi.com${contact ? `; ${contact}` : ''})` },
        }];
    },
    parse({ package: name }, responses) {
        const records = [];
        for (const response of responses) {
            const xml = bodyOf(response);
            if (!/<rss[\s>]/.test(xml)) throw new Error('pypi: not a release feed');
            for (const item of blocks(xml, 'item')) {
                const version = tagText(item, 'title'), date = tagText(item, 'pubDate');
                const t = Date.parse(date ?? '');
                if (!version || !Number.isFinite(t)) continue;
                const published = new Date(t).toISOString().replace('.000Z', 'Z');
                records.push({
                    key: `pypi:${name.toLowerCase()}@${version}`,
                    class: 'package.release',
                    at: published,
                    title: clip(`${name} ${version} published on PyPI`, 300),
                    about: purl('pypi', name),
                    data: {
                        ecosystem: 'pypi', name, version, published, prerelease: pep440Pre(version), license: null,
                        description: clip(tagText(item, 'description'), 300), publisher: null, url: tagText(item, 'link') ?? `https://pypi.org/project/${name}/${version}/`,
                    },
                });
            }
        }
        // RFC 822 dates are to the second.
        return clocked(records, { sd: 500 });
    },
};
