import { NAMES, purl } from './packages.js';
import { clocked, json, pathOf } from './text.js';

/**
 * npm's download counts by day (docs/sources.md § npm-downloads), keyless: `api.npmjs.org/downloads/range/<period>/<name>`.
 * A first read asks for `last-year` (365 days, up to yesterday, the API's own period); a read after a known time
 * (`since`) asks for `last-month`, which rereads the newest 30 days. One request answers up to 18 months, so the
 * series grows by the keeper's reads and not by a longer first request. A day npm counts as 0 is a record (a day
 * before the package existed is a 0 too); the API's day is UTC.
 */
export default {
    id: 'npm-downloads',
    describe: "npm's daily download counts of one package (api.npmjs.org/downloads/range); keyless",
    classes: ['package.downloads.daily'],
    terms: 'npm',
    needs: [],
    optional: [],
    minEvery: '1d',
    // Cloudflare answers HTTP 429 after about 20 requests in a minute (measured 2026-11-04; no limit is published).
    rate: { by: 'npm-downloads', limits: [{ per: '1m', max: 15 }], every: '4s' },
    params: { package: 'string' },
    requests({ package: name }, { since } = {}) {
        if (!NAMES.npm.test(name)) throw new Error(`npm-downloads: ${JSON.stringify(name)} is not an npm package name`);
        // A scoped name's `/` is percent-encoded (the API's rule).
        return [{ url: `https://api.npmjs.org/downloads/range/${since ? 'last-month' : 'last-year'}/${name.replace('/', '%2F')}`, headers: { accept: 'application/json' } }];
    },
    parse({ package: name }, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status >= 400) throw new Error(`npm-downloads: HTTP ${response.status} from ${pathOf(response.url)}`);
            const body = json(response);
            if (body.error) throw new Error(`npm-downloads: ${body.error}`);
            if (body.package !== name || !Array.isArray(body.downloads)) throw new Error(`npm-downloads: ${pathOf(response.url)} is not the daily downloads of ${name}`);
            for (const row of body.downloads) {
                if (!Number.isInteger(row.downloads) || row.downloads < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(row.day ?? '')) continue;
                records.push({
                    key: `npm:${name}:${row.day}:${row.downloads}`,
                    class: 'package.downloads.daily',
                    at: row.day,
                    title: `${name}: ${row.downloads} downloads on ${row.day} (npm)`,
                    about: purl('npm', name),
                    data: { ecosystem: 'npm', name, subject: purl('npm', name), frequency: 'D', date: row.day, period: row.day, value: row.downloads, unit: 'downloads' },
                });
            }
        }
        return clocked(records);
    },
};
