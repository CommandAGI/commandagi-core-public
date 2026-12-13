/**
 * PLCopen XML (TC6, IEC 61131-10) in and out (docs/formats.md § PLCopen XML): `commandagi plcopen import|export`, the MCP
 * tools `import_plcopen` and `export_plcopen` and the tests run it. The grammar is
 * packages/domain/world/plcopen.js; this module reads the files it names and returns what to write.
 *
 * Import leaves the PLCopen file where it is (an external standard stays native) and writes each program
 * organisation unit with a structured-text body as `<file name>/<POU>.st`, in a folder that is not there yet.
 * Export reads `.st` files and writes a PLCopen file: on a base file it changes only the POUs the text names.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inPlcSubset, parseStructuredText, printStructuredText, readPlcopen, writePlcopen } from '../../domain/world/plcopen.js';

const fail = (message, status = 422) => Object.assign(Error(message), { status });
const safe = name => String(name).replace(/[^A-Za-z0-9_.-]/g, '_');

/**
 * What the import of `file` into `into` writes, without writing it. → { files: [{ rel, bytes }], report }; `rel` is from
 * `into`. report: the project (namespace, product), the POUs (kind, variables, file, whether the PLC view opens it), the
 * data types and configurations it read, and `refused`: each construct it did not convert, with what, where and why.
 */
export function planPlcopenImport({ file, into }) {
    const src = path.resolve(file), target = path.resolve(into);
    if (!existsSync(src)) throw fail(`${file}: no such file`, 404);
    let read;
    try { read = readPlcopen(readFileSync(src, 'utf8')); }
    catch (e) { throw fail(`${path.basename(src)}: ${e.message}`); }
    let folder = safe(path.basename(src, path.extname(src))), n = 1;
    while (existsSync(path.join(target, folder)))
        folder = `${safe(path.basename(src, path.extname(src)))}-${++n}`;
    const files = [], pous = [], used = new Set();
    for (const pou of read.pous) {
        const count = pou.blocks.reduce((k, b) => k + b.vars.length, 0);
        const entry = { name: pou.name, pouType: pou.pouType, body: pou.body.lang, variables: count, methods: pou.methods.map(m => m.name), actions: pou.actions.map(a => a.name), ...(pou.vendorData ? { vendorData: pou.vendorData } : {}) };
        if (!['ST', 'none'].includes(pou.body.lang)) { pous.push({ ...entry, structure: pou.body.structure }); continue; }
        let base = safe(pou.name), k = 1;
        while (used.has(base.toLowerCase())) base = `${safe(pou.name)}-${++k}`;
        used.add(base.toLowerCase());
        files.push({ rel: `${folder}/${base}.st`, bytes: Buffer.from(printStructuredText(pou)) });
        pous.push({ ...entry, file: `${folder}/${base}.st`, plcView: inPlcSubset(pou) });
    }
    return {
        files,
        report: {
            file: path.basename(src), namespace: read.namespace, ...read.header,
            pous, dataTypes: read.dataTypes, configurations: read.configurations, refused: read.refused,
        },
    };
}

/** The `.st` files a `from` list names: a file as it is, a folder as its `.st` files. */
function stFiles(from) {
    const out = [];
    for (const f of from) {
        const p = path.resolve(f);
        if (!existsSync(p)) throw fail(`${f}: no such file or folder`, 404);
        if (statSync(p).isDirectory()) out.push(...readdirSync(p).filter(n => /\.st$/i.test(n)).sort().map(n => path.join(p, n)));
        else out.push(p);
    }
    if (!out.length) throw fail('no .st file to export', 400);
    return out;
}

/**
 * What the export of the `.st` files (`from`: files and folders) writes: → { xml, report }. With `base` (a PLCopen file) it
 * is the document: see writePlcopen. A fault in a file throws with the file's name, line and column.
 */
export function planPlcopenExport({ from, base, name, company, product, version, now = new Date().toISOString().slice(0, 19) }) {
    const pous = [];
    for (const f of stFiles(from)) {
        try { pous.push(...parseStructuredText(readFileSync(f, 'utf8')).pous); }
        catch (e) { throw fail(`${path.basename(f)}: ${e.message}`); }
    }
    let baseText;
    if (base) {
        const b = path.resolve(base);
        if (!existsSync(b)) throw fail(`${base}: no such file`, 404);
        baseText = readFileSync(b, 'utf8');
    }
    try {
        const { xml, ...report } = writePlcopen({ pous, base: baseText, name: name ?? (from.length === 1 ? path.basename(path.resolve(from[0]), '.st') : 'project'), company, product, version, now });
        return { xml, report: { pous: pous.map(p => p.name), ...report } };
    }
    catch (e) { throw fail(e.message); }
}

const USAGE = `commandagi plcopen import <file.xml> [--into DIR]
commandagi plcopen export <file.st|folder>... --to <file.xml> [--base <file.xml>] [--name NAME]`;

/** `commandagi plcopen import|export …`: prints the report, as JSON. */
export async function plcopenCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, ...rest] = argv;
    const args = [], opts = {};
    for (let i = 0; i < rest.length; i++) {
        if (['--into', '--to', '--base', '--name'].includes(rest[i])) opts[rest[i].slice(2)] = rest[++i];
        else if (rest[i].startsWith('--')) throw Error(`unknown flag ${rest[i]}\n${USAGE}`);
        else args.push(rest[i]);
    }
    if (verb === 'import' && args.length === 1) {
        const into = path.resolve(cwd, opts.into ?? '.');
        const { files, report } = planPlcopenImport({ file: path.resolve(cwd, args[0]), into });
        for (const f of files) {
            const at = path.resolve(into, f.rel);
            await mkdir(path.dirname(at), { recursive: true });
            await writeFile(at, f.bytes, { flag: 'wx' });
        }
        write({ ...report, written: files.map(f => f.rel) });
        return report;
    }
    if (verb === 'export' && args.length && opts.to) {
        const { xml, report } = planPlcopenExport({ from: args.map(a => path.resolve(cwd, a)), base: opts.base ? path.resolve(cwd, opts.base) : undefined, name: opts.name });
        await writeFile(path.resolve(cwd, opts.to), xml, { flag: 'wx' });
        write({ ...report, written: opts.to });
        return report;
    }
    throw Error(USAGE);
}
