import { contactOf } from './contact.js';
import { NAMES, purl } from './packages.js';
import { clocked, json, pathOf } from './text.js';

/**
 * PyPI's daily download counts of one project (docs/sources.md § pypi-downloads), keyless: pypistats.org's
 * `/api/packages/<name>/overall?mirrors=false`, the downloads that are not from known mirrors. The site keeps 180
 * days, so every read asks for the same 180 days and the series grows by the keeper's reads. It lists a day only when
 * it counted a download: a day it omits has no record (it is not stated as 0). pypistats asks that an endpoint be
 * fetched once a day (the data updates once daily) and limits an address to 60 requests.
 */
export default {
    id: 'pypi-downloads',
    describe: "PyPI's daily download counts of one project, mirrors left out (pypistats.org, the newest 180 days); keyless",
    classes: ['package.downloads.daily'],
    terms: 'pypistats',
    needs: [],
    optional: ['sec.USER_AGENT'],
    minEvery: '1d',
    // The API states x-ratelimit-limit 60 (a minute); the reads stay under half of it.
    rate: { by: 'pypistats', limits: [{ per: '1m', max: 30 }], every: '2s' },
    params: { package: 'string' },
    requests({ package: name }, { secrets } = {}) {
        if (!NAMES.pypi.test(name)) throw new Error(`pypi-downloads: ${JSON.stringify(name)} is not a PyPI project name`);
        const contact = contactOf(secrets?.['sec.USER_AGENT']);
        return [{
            url: `https://pypistats.org/api/packages/${name.toLowerCase()}/overall?mirrors=false`,
            headers: { accept: 'application/json', 'user-agent': `CommandAGI-statistics (+https://commandagi.com${contact ? `; ${contact}` : ''})` },
        }];
    },
    parse({ package: name }, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status >= 400) throw new Error(`pypi-downloads: HTTP ${response.status} from ${pathOf(response.url)}`);
            const body = json(response);
            if (body.type !== 'overall_downloads' || !Array.isArray(body.data)) throw new Error(`pypi-downloads: ${pathOf(response.url)} is not the overall downloads of ${name}`);
            for (const row of body.data) {
                if (row.category !== 'without_mirrors' || !Number.isInteger(row.downloads) || row.downloads < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(row.date ?? '')) continue;
                records.push({
                    key: `pypi:${name.toLowerCase()}:${row.date}:${row.downloads}`,
                    class: 'package.downloads.daily',
                    at: row.date,
                    title: `${name}: ${row.downloads} downloads on ${row.date} (PyPI, mirrors left out)`,
                    about: purl('pypi', name),
                    data: { ecosystem: 'pypi', name, subject: purl('pypi', name), frequency: 'D', date: row.date, period: row.date, value: row.downloads, unit: 'downloads' },
                });
            }
        }
        return clocked(records);
    },
};
