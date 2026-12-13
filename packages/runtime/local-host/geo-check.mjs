/**
 * `commandagi check <a geo document>` (docs/formats.md § the ontology's files): a geo project's manifest, shock,
 * scenario, model or parameter set, read as the geo studio reads it, headless, writing nothing. The check is the
 * applet's own (packages/applets/geoeconomics/src/check.ts, bundled as dist-apps/code/geo-check.js); this module gives it
 * the files of this computer and the headless sandbox.
 *
 * A geo project's files name one another by paths from the project's folder, the folder of its `<name>.geo.tsx`. So
 * the check reads in that folder: the nearest folder at or above the file that holds a manifest (the file's own
 * folder when none does).
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const MANIFEST = /\.geo\.(?:[jt]sx|py|rs)$/i;

/** The folder of the geo project `rel` (under `base`) is in, as a path under `base` (`''` at `base`). */
async function projectFolder(base, rel) {
    for (let d = path.posix.dirname(rel); ; d = path.posix.dirname(d)) {
        const at = d === '.' ? '' : d;
        const names = await readdir(path.join(base, at)).catch(() => []);
        if (names.some(n => MANIFEST.test(n)))
            return at;
        if (at === '')
            return path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    }
}

/** One geo document's check → { report, problems }: `rel` from `base`. */
export async function checkGeoFile({ base, rel }) {
    const { runCodeHeadless, sandboxModule } = await import('./code.mjs');
    const { checkGeoFile: check } = await sandboxModule('geo-check.js');
    const root = await projectFolder(base, rel);
    const inProject = root ? rel.slice(root.length + 1) : rel;
    const folder = path.join(base, root);
    const files = {
        read: p => (p.startsWith('..') ? Promise.resolve(null) : readFile(path.join(folder, p), 'utf8').catch(() => null)),
        write: () => Promise.reject(Error('a check writes nothing')),
    };
    const run = input => runCodeHeadless(input, { folder: path.join(folder, path.posix.dirname(input.path)) });
    const out = await check(inProject, files, run);
    return { report: { ...out.report, file: rel, project: root || '.' }, problems: out.problems };
}

/** The verdict line of a geo check. */
export function geoSentence(report, problems) {
    const what = report.type === 'event' ? 'shock' : report.type ?? 'geo document';
    const named = report.read?.length ? `; ${report.read.length} file(s) it names read` : '';
    return `check ${report.file}: ${what}${report.name ? ` "${report.name}"` : ''}${named}: ${problems ? `${problems} problem(s): ${report.problems.map(p => `${p.what}: ${p.message}`).join('; ')}` : 'passed'}`;
}
