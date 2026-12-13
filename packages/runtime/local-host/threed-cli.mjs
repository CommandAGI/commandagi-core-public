/**
 * `commandagi threed measure | interference | export | observe | sheet | bom | dfm <file>`: what the 3D design service
 * says about a 3D document of this computer, from the command line. Each is the MCP tool of the same name
 * (`threed_measure`, `threed_interference`, `threed_export`, `threed_observe`, `threed_drawing` for `sheet`,
 * `threed_bom`, `threed_dfm`; the operation tools bundle, docs/operations-and-tools.md § the local host's MCP), run
 * here with the same function, so the command and an agent's tool cannot answer differently. The command adds only
 * what is the command line's: the materials tables found along the folder's search path, the files it writes, the
 * shape it prints and its exit code. `threeDQuery` runs any tool of the bundle on a file (`commandagi check` and the
 * studies run `threed_check` through it).
 *
 * The file is built whole by the local 3D design service (./threed.mjs, started for the command and stopped after it):
 * its code parts run in the code sandbox, and the files an assembly places are read beside it. A build in which a
 * feature failed answers its failures and exit code 1, never a measurement or a file.
 *
 *   observe   each body: its id in the document (the rebuild's beside it as `rebuildId`), name and part number as
 *             the checks' findings name it, bounds, exact volume and area, and its mass in grams (volume × the
 *             density of its engineering material), with where the density was read; and every feature that failed
 *             to rebuild
 *   sheet     an engineering drawing sheet the document declares (`<sheet>`), written as SVG, DXF or PDF
 *   bom       the bill of materials: the document's parts and, for an assembly, each linked part's file
 *   dfm       can a device make it: the manufacturability checks (docs/formats.md § manufacturability checks)
 *
 * A mass needs a density, and a density is a row of a materials table. The tables are found along the search path
 * of the document's folder: `materials/<name>.csv` in that folder and in every folder above it, then the user level's,
 * then the shipped table (which the service holds). The nearest row with an id is used, and the answer names its
 * source. A body whose material is in no table is named in `warnings`.
 *
 * A placed file that does not run stays a line of the bill with its name; `unread` says why and the command exits 1.
 * A rebuild with a failed feature is not a result to build on: `observe` prints the failures and exits 1; `sheet`
 * draws nothing.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { globalPathOf } from '../../domain/world/addresses.js';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeSandboxDir, hostRunner, folderReader } from './code.mjs';
import { resolveWithin, namedFile } from './paths.mjs';
import { createThreeDService, threeDOp, kernelRunsSummary } from './threed.mjs';
import { createFeaService, feaTransport } from './fea.mjs';
import { feaHere } from './studies.mjs';
import { CATALOGS, catalogFile } from '../../domain/world/catalogs.js';
import { materialsAlong } from '../../domain/world/materials.js';

export const THREED_QUERIES = ['measure', 'interference', 'export'];
export const THREED_DOCUMENT_COMMANDS = ['observe', 'sheet', 'bom', 'dfm'];
/** A device definition where definitions sit (`devices/<name>/definition.tsx`), by a path from the document's folder. */
const DEVICE_FILE = /^(?:\.\.\/)*(?:[^/]+\/)*devices\/[^/]+\/definition\.(?:[jt]sx|py|rs)$/i;
/** The tools a caller here may run, by the name after `threed_`: the commands', the design checks (`commandagi check`, ./check-cli.mjs) and `set_parameter`, an edit that checks itself (docs/engineering.md § checks after each edit). */
const QUERIES = [...THREED_QUERIES, 'drawing', 'bom', 'observe', 'dfm', 'check', 'set_parameter'];
/** The tool that runs each command whose name is not its tool's. */
const TOOL_OF = { sheet: 'drawing' };
const USAGE = 'commandagi threed observe|sheet|bom <file.3d.tsx> [--folder F] [--sheet ID] [--rev REV] [--format svg|dxf|pdf] [--out FILE]\n'
    + '       commandagi threed dfm <file.3d.tsx> --process print|mill --device <definition.tsx> [--tool MM]… [--setup X,Y,Z]… [--folder F] [--out FILE] [--faces]';

/**
 * The operation tools of the documents in code, given this process's code sandbox (as the MCP loads them). `runner`
 * (./code.mjs hostRunner) runs their code files; a document's imports are read through it.
 */
export async function loadDocumentTools(runner = hostRunner()) {
    const documents = await import(pathToFileURL(path.join(codeSandboxDir(), 'operation-tools.js')).href).catch(e => { throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`); });
    documents.useHost(runner);
    // The declared operations' tools, then the kernel's queries (measure, interference, check, export, bom, drawing, dfm, observe),
    // then the tasks and projects apps' declared tools over a folder (task_get, task_delete, project_*).
    return [...documents.TOOLS, ...documents.QUERY_TOOLS, ...documents.FOLDER_TOOLS];
}

/**
 * The face pick's own check (`facePickProblem`, app-3d-design face-picks.ts: the 3D kernel's `faces` op refuses by it),
 * from the operation tools bundle: `study check` refuses what `study run` would (CORE-41).
 */
export async function loadFacePickCheck() {
    const documents = await import(pathToFileURL(path.join(codeSandboxDir(), 'operation-tools.js')).href).catch(e => { throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`); });
    return documents.facePickProblem;
}

/**
 * The materials tables along a folder's search path on this computer, nearest first: [{ address, text }]: the folder,
 * each folder above it, then the user level (docs/engineering.md § a material is a grade).
 */
export function materialTablesFrom(dir, user) {
    const folders = [];
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        folders.push(d);
        if (d === path.dirname(d))
            break;
    }
    if (user && !folders.includes(path.resolve(user)))
        folders.push(path.resolve(user));
    const tables = [];
    for (const folder of folders) {
        const at = path.join(folder, CATALOGS.materials.dir);
        if (!existsSync(at))
            continue;
        for (const name of readdirSync(at).filter(n => catalogFile('materials', n)).sort())
            tables.push({ address: path.join(at, name), text: readFileSync(path.join(at, name), 'utf8') });
    }
    return tables;
}

/**
 * Run one tool on `file` → { result, error?, written?, ran? }. `args`: the tool's arguments without its `path`. `out`:
 * where the first file it makes is written (default: beside the file, under the name the tool gives it; a further file
 * keeps its name's tail after the first's stem). `service`: the 3D service to ask (default: this installation's,
 * started here); `tools`: the operation tools (default: the built bundle's). `folder`: the folder the run reads: the
 * files the document names (its imports, a placed part, a data file) are read inside it, above the document's own
 * folder too (default: the document's folder).
 */
export async function threeDQuery({ root, query, file, args = {}, out, folder: given, userDir = null, env = process.env, service = createThreeDService({ root, env }), tools }) {
    if (!QUERIES.includes(query))
        throw Error(`unknown threed query: ${query} (${QUERIES.join(' | ')})`);
    const abs = path.resolve(file), dir = path.dirname(abs), folder = path.resolve(given ?? dir);
    const text = folderReader(folder, dir), bytes = folderReader(folder, dir, { bytes: true });
    const tool = (tools ?? await loadDocumentTools(hostRunner(text, dir))).find(t => t.name === `threed_${query}`);
    if (!tool)
        throw Error(`the operation tools bundle has no threed_${query} (pnpm workbench:bundle)`);
    let feaService = null;
    const io = {
        // A file the document names, inside the folder; a cloud://home/user-commandagi/global address (a shipped device definition a check
        // names) is this installation's global; `~/.commandagi/…` is the user level (`userDir`).
        read: async rel => {
            const user = '~/.commandagi/', shipped = globalPathOf(rel);
            const level = shipped !== null ? [path.join(root, 'working/home+user-commandagi+global'), shipped] : rel.startsWith(user) ? [userDir, rel.slice(user.length)] : null;
            if (level) {
                const at = level[0] ? await resolveWithin(level[0], level[1]).catch(() => null) : null;
                return at === null ? null : readFile(at).then(b => new Uint8Array(b), () => null);
            }
            // A device definition is looked for along the document's search path (design-checks deviceSearchPath),
            // which climbs above the run's folder to this computer's root, as the materials tables do; a path above
            // the root leaves the drive.
            if (DEVICE_FILE.test(rel)) {
                const ups = rel.split('/').filter(p => p === '..').length;
                if (ups > dir.split(path.sep).filter(Boolean).length)
                    throw Error(`${rel} leaves this computer's root`);
                return readFile(path.resolve(dir, rel)).then(b => new Uint8Array(b), e => { if (e.code === 'ENOENT' || e.code === 'EISDIR' || e.code === 'ENOTDIR') return null; throw e; });
            }
            return bytes(rel);
        },
        siblings: async () => [],
        list: async () => [],
        files: async () => [],
        async kernel(route, body) {
            const { docText, ...params } = body ?? {};
            const ask = () => threeDOp(service, route.replace(/^\//, ''), docText, params);
            // A service that keeps its answers (a roll-up's: check-cli.mjs designRollUps) answers a check asked again
            // with the same files from them (kernel-answers.js).
            return route === '/check' && service.answers ? service.answers.ask(route, body, ask) : ask();
        },
        pdfEngine: async () => { throw Error('no PDF engine here'); },
        // The fea kernel on this computer, started on first use (the quad mesh export's Gmsh: ./fea.mjs).
        fea: (op, files, params) => feaHere(feaTransport(feaService ??= createFeaService({ root, env, log: line => process.stderr.write(`${line}\n`) })))(op, files, params),
    };
    const runsBefore = service.kernelRuns?.length ?? 0;
    try {
        const outcome = await tool.run({ name: path.basename(abs), bytes: new Uint8Array(await readFile(abs)) }, args, io);
        const written = [];
        if (!outcome.error) {
            const writes = outcome.writes ?? [];
            const stem = writes[0] ? writes[0].path.slice(0, writes[0].path.length - path.extname(writes[0].path).length) : '';
            const named = out ? path.resolve(out) : null;
            for (const w of writes) {
                const target = !named ? path.join(dir, w.path)
                    : w === writes[0] ? named
                        : w.path.startsWith(stem) ? named.slice(0, named.length - path.extname(named).length) + w.path.slice(stem.length)
                            : path.join(path.dirname(named), w.path);
                await writeFile(target, w.bytes);
                written.push(target);
            }
        }
        // Where the kernel ran (COMMANDAGI_THREED) and its build, and each place passed over.
        const ran = kernelRunsSummary(service.kernelRuns?.slice(runsBefore));
        return { result: outcome.result, ...(outcome.error ? { error: true } : {}), ...(written.length ? { written } : {}), ...(ran ? { ran } : {}) };
    }
    finally {
        service.stop?.();
        feaService?.close();
    }
}

/** A map of times, ms, slowest first, each rounded to 0.1 ms. */
const slowestFirst = ms => Object.fromEntries(Object.entries(ms).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v * 10) / 10]));
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flags = (argv, name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));

/**
 * Run one of the document commands (observe, sheet, bom, dfm) → what was printed. `service`: the 3D design service to
 * ask (default: this installation's).
 */
export async function threedDocument(cmd, argv, { root, env = process.env, userDir = null, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), service = createThreeDService({ root, env }) } = {}) {
    const named = argv.filter((a, i) => i > 0 && !a.startsWith('--') && !argv[i - 1].startsWith('--'));
    const target = named[0];
    if (!THREED_DOCUMENT_COMMANDS.includes(cmd) || !target)
        throw Error(USAGE);
    // One file's answer: a second path is refused by name, never dropped (as `check` checks every file it is given).
    if (named.length > 1)
        throw Error(`threed ${cmd} takes one file: ${named.length} are named (${named.join(', ')}); run it once for each`);
    const { base, rel, abs } = namedFile(target, flag(argv, 'folder'));
    const materials = materialsAlong(materialTablesFrom(path.dirname(abs), userDir));
    const ask = async (args, out) => {
        const answer = await threeDQuery({ root, query: TOOL_OF[cmd] ?? cmd, file: abs, folder: base, args: { materials, ...args }, out, userDir, env, service });
        // The tool's refusal is the command's: a document with no sheet, a build that is not whole.
        if (answer.error)
            throw Error(answer.result?.error ?? JSON.stringify(answer.result));
        return answer;
    };
    // Where the kernel ran (COMMANDAGI_THREED: local or cloud) and its build, in every answer.
    const ran = answer => answer.ran ? { ran: answer.ran } : {};
    if (cmd === 'dfm') {
        const process_ = flag(argv, 'process'), device = flag(argv, 'device');
        if (!['print', 'mill'].includes(process_) || !device)
            throw Error(USAGE);
        const tools = flags(argv, 'tool').map(Number);
        const setups = flags(argv, 'setup').map(s => {
            const d = s.split(',').map(Number);
            if (d.length !== 3 || !d.every(Number.isFinite) || !d.some(x => x !== 0))
                throw Error(`--setup is a direction X,Y,Z (the spindle axis in the part's frame, 0,0,-1 after a flip), not ${s}`);
            return d;
        });
        // A definition on this computer is named from the document's folder, as the tool reads it.
        const at = globalPathOf(device) !== null ? device : path.relative(path.dirname(abs), path.resolve(device)).split(path.sep).join('/');
        // The part's material is judged by its family in the tables along its folder, as its mass is.
        const answer = await ask({ process: process_, device: at, ...(argv.includes('--faces') ? { faces: true } : {}), ...(process_ === 'mill' ? { tools, ...(setups.length ? { setups } : {}) } : {}) });
        const report = answer.result;
        const out = { file: rel, device, ...report, ...ran(answer) };
        if (flag(argv, 'out'))
            writeFileSync(path.resolve(flag(argv, 'out')), JSON.stringify(out, null, 2) + '\n');
        write(out);
        if (report.verdict !== 'pass')
            process.exitCode = report.verdict === 'fail' ? 1 : 2;
        return out;
    }
    if (cmd === 'observe') {
        const answer = await ask({});
        const { observation } = answer.result, unread = answer.result.unread ?? {};
        const out = {
            file: rel,
            // A body by the id the document gives it, the rebuild's beside it, as the checks' findings name it.
            bodies: observation.bodies.map(b => ({
                id: b.declaredId ?? b.id, ...(b.declaredId ? { rebuildId: b.id } : {}), name: b.name, ...(b.partNumber ? { partNumber: b.partNumber } : {}), features: b.featureIds, bounds: b.bounds, volumeMm3: b.mass.volume, areaMm2: b.mass.surfaceArea, centerOfMass: b.mass.centerOfMass,
                ...(b.mass.grams !== undefined ? { massG: b.mass.grams, massFrom: b.mass.massFrom } : { noMass: b.mass.noMass })
            })),
            errors: observation.errors,
            ...(Object.keys(unread).length ? { unread } : {}),
            rebuildMs: observation.rebuildMs,
            // Which feature and which body took the time (PCBC-15): the slowest first.
            ...(observation.featureMs ? { featureMs: slowestFirst(observation.featureMs) } : {}),
            ...(observation.bodyMs ? { bodyMs: slowestFirst(observation.bodyMs) } : {}),
            ...(observation.meshMs ? { meshMs: slowestFirst(observation.meshMs) } : {}),
            ...ran(answer)
        };
        write(out);
        if (Object.keys(observation.errors).length || Object.keys(unread).length)
            process.exitCode = 1;
        return out;
    }
    if (cmd === 'sheet') {
        const format = flag(argv, 'format') ?? 'svg';
        if (!['svg', 'dxf', 'pdf'].includes(format))
            throw Error(`a sheet is written as svg, dxf or pdf, not ${format}`);
        const answer = await ask({ format, ...(flag(argv, 'sheet') ? { sheet: flag(argv, 'sheet') } : {}), ...(flag(argv, 'rev') ? { revision: flag(argv, 'rev') } : {}) }, flag(argv, 'out'));
        const sheet = answer.result;
        // A hole table too long for the sheet goes on further sheets: PDF pages, or an SVG or DXF file each.
        const [file, ...more] = answer.written;
        const out = { file, ...(more.length ? { continued: more } : {}), sheets: sheet.sheets, sheet: sheet.sheet, format: sheet.format, views: sheet.views.map(v => ({ id: v.id, view: v.view, scale: v.scale })), dimensions: sheet.dimensions, title: sheet.title, warnings: sheet.warnings, ...ran(answer) };
        write(out);
        return out;
    }
    // A placed part that does not run stays a line with its name: the list is never shorter than the assembly. Such
    // a line has no part number, cost or mass, so the answer says why (`unread`, `failures`) and exits 1.
    const answer = await ask({});
    const bom = answer.result, unread = bom.unread ?? {}, failures = bom.failures ?? {};
    if (flag(argv, 'out'))
        writeFileSync(path.resolve(flag(argv, 'out')), bom.csv);
    const out = {
        file: rel, lines: bom.lines,
        ...(bom.warnings?.length ? { warnings: bom.warnings } : {}),
        ...(Object.keys(failures).length ? { failures } : {}),
        ...(Object.keys(unread).length ? { unread } : {}),
        ...(flag(argv, 'out') ? { csv: path.resolve(flag(argv, 'out')) } : {}),
        ...ran(answer)
    };
    write(out);
    if (Object.keys(failures).length || Object.keys(unread).length)
        process.exitCode = 1;
    return out;
}
