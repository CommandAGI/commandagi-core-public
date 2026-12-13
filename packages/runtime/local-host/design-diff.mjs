/**
 * `commandagi diff <a> [<b>]`: the semantic diff of a design between two versions (docs/engineering.md § what changed
 * between two versions). Each version is
 *
 *   <file>          a file on this computer (a path, relative to --folder or the current folder)
 *   <file>@<rev>    that file at a git revision of the repository it is in (`Plate.3d.tsx@HEAD`, `@HEAD~2`, `@<sha>`,
 *                   `@main`); the files beside it (code parts, data, placed parts) are read at the same revision
 *
 * With one version, the other is the file as it is now: `commandagi diff Plate.3d.tsx` is what the file's edit since
 * the last commit does, `commandagi diff Plate.3d.tsx@v1` what changed since the revision v1. Two files are two designs of one kind (a sync conflict copy beside its file, an edited copy in a
 * proposal). Standard output is the lines a person reads, as `commandagi check` prints its report; `--json` prints
 * the diff as JSON instead (`{ a, b, kind, diff, lines, ran }`), and `--out FILE` writes that JSON to FILE. Exit 0
 * when the two compare, 1 when a version cannot be read or summarized.
 *
 * A version is summarized by the operation tools' `design_summary` (a 3D document through the local 3D design service:
 * its bodies, mass and faces; a circuit through its readers: parts, nets, copper) and the two summaries are compared by
 * the pure `designDiff` (packages/domain/world/design-diff.js). A mass reads the materials tables along the file's
 * folder as they are now. A process flow, a system, requirements or an interface is run in the code sandbox and what
 * the two versions declare is compared by the pure `documentDiff` (packages/domain/world/document-diff.js): steps,
 * parameters, measurements, budgets, requirements, sides, and a flow's roll-up. Nothing is written but what --out
 * and --image name.
 *
 * `--image FILE.svg` (a 3D document) draws the diff: both versions side by side from one view at one scale, the faces
 * that went red on the version before, the added, moved and reshaped faces coloured on the version after
 * (packages/domain/world/design-diff-image.js), on the tessellation each version's own observation gave.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { globalPathOf } from '../../domain/world/addresses.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { designDiff, designDiffLines, changeMarks, beforeMarks } from '../../domain/world/design-diff.js';
import { diffImage } from '../../domain/world/design-diff-image.js';
import { documentDiff, documentDiffLines } from '../../domain/world/document-diff.js';
import { REQUIREMENTS, SYSTEM, INTERFACE } from '../../domain/world/systems.js';
import { FLOW } from '../../domain/world/flows.js';
import { evaluateCodePart, folderReader } from './code.mjs';
import { materialsAlong } from '../../domain/world/materials.js';
import { createThreeDService, threeDOp, kernelRunsSummary, kernelRunsWords } from './threed.mjs';
import { loadDocumentTools, materialTablesFrom } from './threed-cli.mjs';
import { gitShow, gitTop } from './tools.mjs';
import { hiddenSegments, resolveWithin, readsFolder } from './paths.mjs';

export const DESIGN = /\.(?:3d|sch|pcb)\.(?:[jt]sx|py|rs)$/i;
/** A process flow, a system, requirements or an interface: compared by what it declares, with no kernel. */
export const DOCUMENT = new RegExp(`${FLOW.source}|${SYSTEM.source}|${REQUIREMENTS.source}|${INTERFACE.source}`, 'i');
const USAGE = 'commandagi diff <file>[@<rev>] [<file>[@<rev>]] [--folder F] [--json | --out FILE] [--image FILE.svg]';
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const rootDir = () => fileURLToPath(new URL('../../../', import.meta.url));
const posix = p => p.split(path.sep).join('/');
/** One body's tessellation as the kernel sends it (base64 typed arrays, `@commandagi/3d-core/mesh-transfer`) → typed arrays. */
const typed = (b64, Type) => {
    const buf = Buffer.from(b64, 'base64');
    return new Type(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
};
const decoded = m => ({ id: m.id, positions: typed(m.positions, Float32Array), normals: typed(m.normals, Float32Array), indices: typed(m.indices, Uint32Array), faceGroups: m.faceGroups ?? [] });

/**
 * One version of a design on this computer → { label, name, abs, bytes, read(rel) → bytes | null }. `spec` is a path,
 * or `<path>@<rev>` (from `base`). `read` reads a file beside it at the same version, inside `folder` (null: the file's
 * repository, paths.mjs `readsFolder`).
 */
export async function openVersion(spec, { base = process.cwd(), folder = base } = {}) {
    const whole = path.resolve(base, spec);
    const at = !existsSync(whole) && spec.lastIndexOf('@') > 0 ? spec.lastIndexOf('@') : -1;
    const file = at < 0 ? whole : path.resolve(base, spec.slice(0, at)), rev = at < 0 ? null : spec.slice(at + 1);
    if (!DESIGN.test(file) && !DOCUMENT.test(file))
        throw Error(`${spec} is not a design in code: a 3D document (.3d.tsx, .3d.py, .3d.rs), a circuit (.sch.* or .pcb.*), a process flow (.flow.*), a system (.system.*), requirements (.req.*) or an interface (.interface.*)`);
    const dir = path.dirname(file);
    if (rev === null) {
        if (!existsSync(file))
            throw Error(`${spec} does not exist`);
        // A file it names, read inside the folder the run was given (`folder`, or the file's own when it is not in it): a
        // parts library above the file too.
        const scope = folder === null ? readsFolder(file) : posix(path.relative(folder, file)).startsWith('../') ? dir : folder;
        const read = async rel => {
            const inside = posix(path.relative(scope, path.resolve(dir, rel)));
            if (inside.startsWith('../') || path.isAbsolute(inside))
                throw Error(`it is outside the folder ${scope}, which this run reads (--folder names a folder that holds both)`);
            return folderReader(scope, scope, { bytes: true })(inside);
        };
        return { label: posix(path.relative(base, file)) || path.basename(file), name: path.basename(file), abs: file, bytes: new Uint8Array(readFileSync(file)), read };
    }
    const top = await gitTop(existsSync(dir) ? dir : path.dirname(dir));
    if (!top)
        throw Error(`${spec}: ${path.relative(base, dir) || '.'} is in no git repository, so it has no revision ${rev}`);
    const inRepo = posix(path.relative(top, file));
    const bytes = await gitShow(top, inRepo, rev);
    if (!bytes)
        throw Error(`${spec}: the revision ${rev} has no ${inRepo}`);
    const inside = path.posix.dirname(inRepo);
    const read = async rel => {
        const p = path.posix.normalize(path.posix.join(inside === '.' ? '' : inside, rel));
        if (p.startsWith('../') || p === '..')
            return null;
        if (hiddenSegments(p))
            throw Error(`${rel}: dotfiles are not read`);
        return gitShow(top, p, rev).then(b => b && new Uint8Array(b), () => null);
    };
    return { label: `${posix(path.relative(base, file)) || path.basename(file)}@${rev}`, name: path.basename(file), abs: file, bytes: new Uint8Array(bytes), read, rev };
}

/**
 * The summary of one version (`openVersion`'s) → the design_summary tool's answer. `kernel(route, body)`: one op of
 * the 3D kernel → its result (the host's placed kernel, or a service of this process); `tools`: the operation tools
 * (default: the built bundle's); `materials`: the rows the mass reads.
 */
export async function summarize(version, { kernel, tools, materials = [], meshes = null }) {
    const tool = (tools ?? await loadDocumentTools()).find(t => t.name === 'design_summary');
    if (!tool)
        throw Error('the operation tools bundle has no design_summary (pnpm workbench:bundle)');
    const io = {
        read: version.read,
        siblings: async () => [],
        list: async () => [],
        files: async () => [],
        // `meshes`: an array the observation's tessellation is kept in, for a picture of the diff.
        kernel: meshes ? async (route, body) => {
            const answer = await kernel(route, body);
            if (route === '/observe')
                meshes.push(...(answer?.meshes ?? []));
            return answer;
        } : kernel,
        pdfEngine: async () => { throw Error('no PDF engine here'); },
    };
    const out = await tool.run({ name: version.name, bytes: version.bytes }, { materials }, io);
    if (out.error)
        throw Object.assign(Error(`${version.label}: ${typeof out.result?.error === 'string' ? out.result.error : JSON.stringify(out.result)}`), { detail: out.result?.detail });
    return out.result;
}

/** What one version of a flow, a system, requirements or an interface declares → { format, document }. */
export async function declaredOf(version) {
    const text = new TextDecoder().decode(version.bytes);
    const read = async rel => {
        if (rel === version.name)
            return text;
        const b = await version.read(rel);
        if (b === null)
            throw Object.assign(Error(`${rel} does not exist`), { code: 'ENOENT' });
        return new TextDecoder().decode(b);
    };
    const r = await evaluateCodePart({ rel: version.name, read, ir: true });
    const first = r.runs[0];
    if (first?.error)
        throw Error(`${version.label}: ${first.error}`);
    if (!first?.document)
        throw Error(`${version.label} declares nothing yet`);
    return { format: first.document.format, document: first.document.document };
}

/**
 * The checks one version declares, run on that version (`openVersion`'s, or an overlay of a proposal's edited files):
 * the report `commandagi check` gives (./check-cli.mjs), so `verdictsOf` (packages/domain/world/releases.js) reads it.
 * A 3D document's `<check>`s through the kernel; a circuit's electrical rules, and a board's design rules.
 */
export async function checkVersion(version, { kernel, tools }) {
    const loaded = tools ?? await loadDocumentTools();
    const root = rootDir();
    const io = {
        // A device definition a check names by its address is this installation's global.
        read: async rel => globalPathOf(rel) !== null ? readFile(await resolveWithin(path.join(root, 'working/home+user-commandagi+global'), globalPathOf(rel))).then(b => new Uint8Array(b), () => null) : version.read(rel),
        siblings: async () => [], list: async () => [], files: async () => [], kernel,
        pdfEngine: async () => { throw Error('no PDF engine here'); },
    };
    const file = { name: version.name, bytes: version.bytes };
    const run = async name => {
        // A tool reads its file's arguments as the MCP gives them: `path` names the file.
        const out = await loaded.find(t => t.name === name).run(file, { path: version.name }, io);
        return out.error ? { error: out.result?.error ?? out.result } : out.result;
    };
    if (/\.3d\./i.test(version.name)) {
        const r = await run('threed_check');
        return r.error ? { file: version.label, kind: '3d', error: r.error } : { file: version.label, kind: '3d', ...r };
    }
    return { file: version.label, kind: 'circuit', erc: await run('sch_erc'), ...(/\.pcb\./i.test(version.name) ? { drc: await run('pcb_drc') } : {}) };
}

/**
 * The semantic diff of two versions of a design on this computer. `a`, `b`: specs (`openVersion`) or opened
 * versions. `kernel`: the 3D kernel to ask (`summarize`); without it, `service` (default: a local 3D design service
 * started for this call, and stopped after it). → { a, b, kind, diff, lines, marks, summaries: { a, b } }.
 */
export async function diffVersions(a, b, { base = process.cwd(), folder = base, userDir = null, kernel, service, tools, image = false } = {}) {
    const va = typeof a === 'string' ? await openVersion(a, { base, folder }) : a;
    const vb = typeof b === 'string' ? await openVersion(b, { base, folder }) : b;
    if (DOCUMENT.test(va.name) || DOCUMENT.test(vb.name)) {
        const da = await declaredOf(va), db = await declaredOf(vb);
        const diff = documentDiff(da, db);
        return { a: va.label, b: vb.label, kind: diff.kind, diff, lines: documentDiffLines(diff), summaries: { a: da, b: db } };
    }
    const own = kernel ? null : (service ?? createThreeDService({ root: rootDir() }));
    const ask = kernel ?? ((route, body) => {
        const { docText, ...params } = body ?? {};
        return threeDOp(own, route.replace(/^\//, ''), docText, params);
    });
    try {
        const materials = materialsAlong(materialTablesFrom(path.dirname(vb.abs), userDir));
        const loaded = tools ?? await loadDocumentTools();
        const ma = image ? [] : null, mb = image ? [] : null;
        const sa = await summarize(va, { kernel: ask, tools: loaded, materials, meshes: ma });
        const sb = await summarize(vb, { kernel: ask, tools: loaded, materials, meshes: mb });
        const diff = designDiff(sa, sb);
        const ran = kernelRunsSummary(own?.kernelRuns);
        const marks = diff.kind === '3d' ? changeMarks(diff, sa) : null;
        const svg = image && marks ? diffImage({ a: ma.map(decoded), b: mb.map(decoded), marksA: beforeMarks(diff), marksB: marks.faces, labels: [va.label, vb.label] }) : null;
        return { a: va.label, b: vb.label, kind: diff.kind, diff, lines: designDiffLines(diff), ...(marks ? { marks } : {}), ...(ran ? { ran } : {}), summaries: { a: sa, b: sb }, ...(svg ? { image: svg } : {}) };
    }
    finally {
        if (own && !service)
            own.close?.();
    }
}

/**
 * The command: `commandagi diff <a> [<b>]`. From the terminal (no `write`): the lines on standard output, or with
 * --json the diff; --out FILE writes the diff to FILE too. A caller in code gets the diff and the lines. → the diff.
 */
export async function diffCli(argv, { write = null, say = line => process.stderr.write(line + '\n'), userDir = null, service, tools } = {}) {
    const specs = argv.filter((x, i) => !x.startsWith('--') && !['--folder', '--out', '--image'].includes(argv[i - 1]));
    if (!specs.length || specs.length > 2)
        throw Error(USAGE);
    const base = path.resolve(flag(argv, 'folder') ?? process.cwd());
    // One version is compared with the file as it is now: `<file>` is its HEAD, `<file>@<rev>` that revision.
    const one = specs[0], at = existsSync(path.resolve(base, one)) ? -1 : one.lastIndexOf('@');
    const [a, b] = specs.length === 2 ? specs : at > 0 ? [one, one.slice(0, at)] : [`${one}@HEAD`, one];
    // A version that cannot be read or summarized throws: the command exits 1 with its reason (cli.mjs main).
    const imageFile = flag(argv, 'image');
    if (imageFile && !/\.3d\./i.test(path.basename(a.replace(/@[^@/]*$/, ''))))
        throw Error('--image draws a 3D document (.3d.tsx, .3d.py, .3d.rs)');
    const out = await diffVersions(a, b, { base, folder: flag(argv, 'folder') ? base : null, userDir, service, tools, image: !!imageFile });
    const { summaries: _s, image: svg, ...shown } = out;
    if (imageFile) {
        writeFileSync(path.resolve(imageFile), svg);
        shown.imageFile = path.resolve(imageFile);
    }
    const lines = [`diff ${out.a} → ${out.b}:${out.ran ? ` (${kernelRunsWords(out.ran)})` : ''}`, ...out.lines.map(line => `  ${line}`)];
    const outFile = flag(argv, 'out');
    if (outFile)
        writeFileSync(path.resolve(outFile), JSON.stringify(shown, null, 2) + '\n');
    if (write) {
        write(shown);
        lines.forEach(line => say(line));
    }
    else if (argv.includes('--json'))
        print(shown);
    else
        process.stdout.write([...lines, ...(imageFile ? [`(the picture is in ${imageFile})`] : []), `(${outFile ? `the whole diff is in ${outFile}` : 'the whole diff: --json, or --out FILE'})`].join('\n') + '\n');
    return shown;
}
