/**
 * A JT file (ISO 14306; Siemens NX, Teamcenter, Process Simulate; docs/formats.md § JT) imported as an assembly: a
 * `.3d.tsx` beside it that places one mesh part per shape occurrence at its composed transform, each shape at its finest
 * LOD. The .jt stays as it is, and each part reads its triangles from it (`<externalPart importer="jt" node>`).
 * `commandagi jt import`, the host's `POST /fs/jt-import` (the shell's "open as assembly (JT)"), the MCP tool
 * `import_jt` and the tests run it. The reading is packages/domain/world/jt.js.
 *
 * Nothing is written over: a document name that is taken gets the next free one (`cell-2.3d.tsx`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { readJt, jtDocument } from '../../domain/world/jt.js';
import { writePlan } from './automationml-import.mjs';

const stemOf = file => path.basename(file).replace(/\.jt$/i, '');
const slug = s => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'assembly';
/** Node's zlib, so a large LSG inflates without a stream. */
const inflate = async bytes => new Uint8Array(inflateSync(bytes));

/**
 * What the import of `file` (a path) into `into` (a folder; the file's own when absent) writes, without writing it.
 * `options.strict`: refuse the whole import when anything is left out; `options.name`: the assembly's name.
 * → { files: [{ rel, bytes }], report }: `rel` from `into`; `report` the file's header, its scene graph's counts, the
 * document, every part placed and every construct refused, and how much of the file was read.
 */
export async function planJt({ file, into, options = {} }) {
    const src = path.resolve(file);
    if (!existsSync(src))
        throw Object.assign(Error(`${file}: no such file`), { status: 404 });
    const target = path.resolve(into ?? path.dirname(src));
    let read;
    try {
        read = await readJt(readFileSync(src), { source: path.basename(src), inflate });
    }
    catch (e) {
        throw Object.assign(Error(e.message), { status: 422 });
    }
    if (options.strict && read.refused.length)
        throw Object.assign(Error(`${read.source}: ${read.refused.length} kind(s) of construct not read: ${read.refused.map(r => `${r.where} (${r.what}${r.count > 1 ? `, ${r.count} times` : ''}): ${r.why}`).join('; ')}`), { status: 422, refused: read.refused });
    if (!read.parts.length)
        throw Object.assign(Error(`${read.source}: no part to place: ${read.summary.shapes ? `none of its ${read.summary.shapes} shape(s) is read (${read.refused.filter(r => r.kind !== 'metadata' && r.kind !== 'PMI' && r.kind !== 'B-Rep').map(r => `${r.where}: ${r.why}`).slice(0, 3).join('; ')})` : 'its scene graph holds no tessellated shape'}`), { status: 422, refused: read.refused });
    let rel = `${slug(stemOf(src))}.3d.tsx`;
    for (let n = 2; existsSync(path.join(target, rel)); n++)
        rel = `${slug(stemOf(src))}-${n}.3d.tsx`;
    const ref = path.relative(target, src).split(path.sep).join('/');
    const text = jtDocument(read, { ref, ...(options.name ? { name: options.name } : {}) });
    const s = read.summary;
    const report = {
        file: read.source,
        header: read.header,
        document: rel,
        ref,
        summary: s,
        read: {
            shapes: `${s.shapesRead} of ${s.shapes}`,
            occurrences: `${s.placed} of ${s.occurrences}`,
            fraction: s.occurrences ? Math.round((s.placed / s.occurrences) * 1000) / 1000 : 0,
            segments: `${s.segmentsRead} of ${s.segments} (${s.bytesRead} of ${s.bytes} bytes)`,
        },
        shapes: read.shapes,
        parts: read.parts.map(p => ({ id: p.id, name: p.name, node: p.node, path: p.path, triangles: p.triangles })),
        refused: read.refused,
        segments: read.segments,
    };
    return { files: [{ rel, bytes: Buffer.from(text) }], report };
}

/** Plan and write: the CLI's and the host route's import. → the report. */
export async function importJt({ file, into, options = {} }) {
    const target = path.resolve(into ?? path.dirname(path.resolve(file)));
    const { files, report } = await planJt({ file, into: target, options });
    await writePlan(target, files);
    return report;
}

export const USAGE = 'commandagi jt import <file.jt> [--into DIR] [--name NAME] [--strict]';

/** `commandagi jt import …`: prints the report, as JSON. */
export async function jtCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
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
    const report = await importJt({ file: path.resolve(cwd, file), ...(into ? { into: path.resolve(cwd, into) } : {}), options });
    write(report);
    return report;
}
