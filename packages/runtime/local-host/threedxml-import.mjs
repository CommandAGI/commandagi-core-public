/**
 * A 3DXML file (CATIA, DELMIA, 3DEXPERIENCE; docs/formats.md § 3DXML) imported as an assembly: a `.3d.tsx` beside it
 * that places one mesh part per representation occurrence at its instance transforms. The .3dxml stays as it is, and
 * each part reads its triangles from it (`<externalPart importer="3dxml" node>`). `commandagi 3dxml import`, the host's
 * `POST /fs/3dxml-import` (the shell's "open as assembly (3DXML)"), the MCP tool `import_3dxml` and the tests run it.
 * The reading is packages/domain/world/threedxml.js.
 *
 * Nothing is written over: a document name that is taken gets the next free one (`cell-2.3d.tsx`).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readThreeDXml, threeDXmlDocument } from '../../domain/world/threedxml.js';
import { writePlan } from './automationml-import.mjs';

const stemOf = file => path.basename(file).replace(/\.3dxml$/i, '');
const slug = s => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'assembly';

/**
 * What the import of `file` (a path) into `into` (a folder; the file's own when absent) writes, without writing it.
 * `options.strict`: refuse the whole import when anything is left out; `options.name`: the assembly's name.
 * → { files: [{ rel, bytes }], report }: `rel` from `into`; `report` the file's header, its product tree's counts, the
 * document, every part placed and every construct refused, and how much of the file was read.
 */
export async function planThreeDXml({ file, into, options = {} }) {
    const src = path.resolve(file);
    if (!existsSync(src))
        throw Object.assign(Error(`${file}: no such file`), { status: 404 });
    const target = path.resolve(into ?? path.dirname(src));
    let read;
    try {
        read = await readThreeDXml(readFileSync(src), { source: path.basename(src) });
    }
    catch (e) {
        throw Object.assign(Error(e.message), { status: 422 });
    }
    const left = read.refused.length + read.unread.length;
    if (options.strict && left)
        throw Object.assign(Error(`${read.source}: ${left} construct(s) not read: ${[...read.refused.map(r => `${r.where} (${r.what}): ${r.why}`), ...read.unread.map(u => `${u}: an archive entry nothing names`)].join('; ')}`), { status: 422, refused: read.refused, unread: read.unread });
    if (!read.parts.length)
        throw Object.assign(Error(`${read.source}: no part to place: ${read.summary.reps ? `none of its ${read.summary.reps} representation(s) is read (${read.refused.filter(r => r.kind === 'representation').map(r => `${r.where}: ${r.why}`).slice(0, 3).join('; ')})` : 'its product structure holds no representation'}`), { status: 422, refused: read.refused });
    let rel = `${slug(stemOf(src))}.3d.tsx`;
    for (let n = 2; existsSync(path.join(target, rel)); n++)
        rel = `${slug(stemOf(src))}-${n}.3d.tsx`;
    const ref = path.relative(target, src).split(path.sep).join('/');
    const text = threeDXmlDocument(read, { ref, ...(options.name ? { name: options.name } : {}) });
    const s = read.summary;
    const report = {
        file: read.source,
        header: read.header,
        document: rel,
        ref,
        summary: s,
        read: {
            representations: `${s.repsRead} of ${s.reps}`,
            occurrences: `${s.placed} of ${s.occurrences}`,
            fraction: s.occurrences ? Math.round((s.placed / s.occurrences) * 1000) / 1000 : 0,
        },
        parts: read.parts.map(p => ({ id: p.id, name: p.name, node: p.node, path: p.path, triangles: p.triangles })),
        refused: read.refused,
        unread: read.unread,
    };
    return { files: [{ rel, bytes: Buffer.from(text) }], report };
}

/** Plan and write: the CLI's and the host route's import. → the report. */
export async function importThreeDXml({ file, into, options = {} }) {
    const target = path.resolve(into ?? path.dirname(path.resolve(file)));
    const { files, report } = await planThreeDXml({ file, into: target, options });
    await writePlan(target, files);
    return report;
}

export const USAGE = 'commandagi 3dxml import <file.3dxml> [--into DIR] [--name NAME] [--strict]';

/** `commandagi 3dxml import …`: prints the report, as JSON. */
export async function threeDXmlCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, file, ...rest] = argv;
    if (verb !== 'import' || !file)
        throw Error(USAGE);
    const options = {};
    let into;
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--into')
            into = rest[++i];
        else if (a === '--name')
            options.name = rest[++i];
        else if (a === '--strict')
            options.strict = true;
        else
            throw Error(`unknown flag ${a}\n${USAGE}`);
    }
    const report = await importThreeDXml({ file: path.resolve(cwd, file), ...(into ? { into: path.resolve(cwd, into) } : {}), options });
    write(report);
    return report;
}
