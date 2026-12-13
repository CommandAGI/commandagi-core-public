import { NAMES, purl, semverPre } from './packages.js';
import { clip, clocked, json } from './text.js';

/**
 * The npm registry (docs/sources.md § npm-registry), keyless: one `package`'s latest version with its publication time,
 * its weekly and monthly downloads and its dependents, from the registry's search (`/-/v1/search`). Why the search and
 * not the package document: the document lists every version ever published and is tens of MB for a large package
 * (next 31 MB, wrangler 30 MB on 2026-10-13); the search answer is a few KB and dates the latest version. A version
 * the registry tags `latest` between two reads and replaces before the next is not seen.
 */
export default {
    id: 'npm-registry',
    describe: "npm registry search: a package's latest version and when it was published, its downloads and dependents; keyless",
    classes: ['package.release', 'package.downloads'],
    terms: 'npm',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { package: 'string' },
    requests({ package: name }) {
        if (!NAMES.npm.test(name)) throw new Error(`npm-registry: ${JSON.stringify(name)} is not an npm package name`);
        return [{ url: `https://registry.npmjs.org/-/v1/search?${new URLSearchParams({ text: name, size: '10' })}`, headers: { accept: 'application/json' } }];
    },
    parse({ package: name }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.objects)) throw new Error('npm-registry: not a search answer');
            const hit = body.objects.find((o) => o.package?.name === name);
            // The search ranks the exact name first; a package it does not find is a failed read, never "no release".
            if (!hit) throw new Error(`npm-registry: the search did not answer ${name}`);
            const p = hit.package;
            if (p.version && p.date) {
                records.push({
                    key: `npm:${name}@${p.version}`,
                    class: 'package.release',
                    at: p.date,
                    title: clip(`${name} ${p.version} published on npm`, 300),
                    about: purl('npm', name),
                    data: {
                        ecosystem: 'npm', name, version: p.version, published: p.date, prerelease: semverPre(p.version), license: p.license ?? null,
                        description: clip(p.description, 300), publisher: p.publisher?.username ?? null, url: `https://www.npmjs.com/package/${name}/v/${p.version}`,
                    },
                });
            }
            const weekly = hit.downloads?.weekly, monthly = hit.downloads?.monthly, dependents = Number.parseInt(hit.dependents, 10);
            if (Number.isInteger(weekly) && Number.isInteger(monthly) && hit.updated && p.version) {
                records.push({
                    key: `npm:${name}:downloads:${hit.updated.slice(0, 10)}`,
                    class: 'package.downloads',
                    at: hit.updated,
                    title: `${name}: ${weekly} downloads a week on npm`,
                    about: purl('npm', name),
                    data: { ecosystem: 'npm', name, weekly, monthly, dependents: Number.isInteger(dependents) ? dependents : null, latest: p.version },
                });
            }
        }
        return clocked(records);
    },
};
