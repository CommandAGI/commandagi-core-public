/**
 * Requirements, budgets and interfaces on this computer (docs/formats.md § requirements, budgets and interfaces): the
 * doors of `packages/domain/world/systems.js` to a folder. The command line (`commandagi check <file>`,
 * `commandagi trace <folder>`) and the host's `POST /systems/check` (the editors) use the same `folderIo`, so one
 * function decides on every surface.
 *
 *   read        a file under the root, as text (never above the root, never a dotfile's folder)
 *   run         a code file headless in the sandbox (./code.mjs): what it declares
 *   pins        one part of a schematic or board in code, opened as every command opens it: each pin's net and pad
 *               (`sch_pin_map`)
 *   list        a folder's entries
 *   designCheck a 3D document's or a circuit's declared checks (./check-cli.mjs: the local 3D service, the ERC/DRC,
 *               the logistics roll-up a cost budget reads)
 *   bom         a 3D document's bill of materials from the local 3D service
 *
 * A ref may be an address instead of a path from the root (docs/addresses.md): this host reads the two drives it has a
 * copy of (./address-files.mjs), cloud://home/user-commandagi/global and a seeded account's home. Another address is not a file here, and
 * the check says so.
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateCodePart } from './code.mjs';
import { hiddenSegments, onePath, readableWithin, resolveWithin } from './paths.mjs';
import { addressPath, inShippedCopies } from './address-files.mjs';
import { isAddress, pathOf } from '../../domain/world/addresses.js';
import { createThreeDService, threeDInstalled, threeDServiceDir } from './threed.mjs';
import { checkSystemsDocument, traceFolder, traceTable, REQUIREMENTS, SYSTEM, INTERFACE } from '../../domain/world/systems.js';
import { FLOW, flowSentence } from '../../domain/world/flows.js';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const SYSTEMS_FILE = new RegExp(`${REQUIREMENTS.source}|${SYSTEM.source}|${INTERFACE.source}|${FLOW.source}`, 'i');

/**
 * The doors of systems.js to the folder `root` (absolute). `threeD`: a 3D service ({ ensure, close }) to use for
 * declared 3D checks and bills of materials; by default one is started on first use when it is installed here, and
 * `close()` stops it. `overlay`: a Map of paths to the paths read in their place (a change proposal's edited copies:
 * the folder as approval would leave it).
 */
export function folderIo(root, { threeD, overlay } = {}) {
    let service = threeD ?? null, own = false;
    /** The file an address names in this checkout (a drive this host has no copy of is refused, never guessed). */
    const shipped = p => {
        const abs = addressPath(p);
        if (abs === null)
            throw Error(`${p}: this computer has no copy of that drive (it reads cloud://home/user-commandagi/global and a seeded account's home)`);
        if (hiddenSegments(pathOf(p)))
            throw Error(`${p} is not read: a dotfile`);
        return abs;
    };
    // A code file's own imports, from a shipped file: inside this checkout's copies of the shipped files and the Drives.
    const besideShipped = abs => rel => {
        const to = path.resolve(path.dirname(abs), rel);
        if (!inShippedCopies(to))
            throw Error(`${rel}: outside the files that ship (${path.posix.basename(abs)})`);
        return readFileSync(to, 'utf8');
    };
    // A dotfile or a dot folder (the user level, its keys) is never read through a ref, as a drive never serves one.
    const text = async p => {
        if (isAddress(p))
            return readFileSync(shipped(p), 'utf8');
        if (hiddenSegments(p))
            throw Error(`${p} is not read: a dotfile`);
        return readFileSync(await readableWithin(root, overlay?.get(path.posix.normalize(p)) ?? p), 'utf8');
    };
    // Whether a service can be had here; reading `parts` (a door that spreads the service) never starts one that is not.
    const available = () => !!service || !!process.env.COMMANDAGI_THREED_URL || threeDInstalled(threeDServiceDir(REPO));
    const ensureService = () => {
        if (service)
            return service;
        if (!available())
            throw Error('the local 3D design service is not installed here (commandagi threed install)');
        service = createThreeDService({ root: REPO });
        own = true;
        return service;
    };
    // Services that the check-cli functions close after a run stay up for the whole evaluation. It is asked for only
    // when a call needs the kernel: a roll-up of a document with no body runs without it.
    const kept = () => ({ describe: () => ensureService().describe(), ensure: () => ensureService().ensure(), get parts() { return available() ? ensureService().parts : undefined; }, close() { }, stop() { } });
    // A ref names a file from the root, or an address: its file's folder and name, as the tools that take a folder take them.
    const place = p => {
        if (!isAddress(p))
            return { base: root, rel: p };
        const abs = shipped(p);
        return { base: path.dirname(abs), rel: path.basename(abs) };
    };
    return {
        root,
        read: p => text(p).catch(() => null),
        async run(p) {
            if (isAddress(p)) {
                const abs = shipped(p);
                const r = await evaluateCodePart({ rel: path.basename(abs), read: besideShipped(abs), ir: true });
                const first = r.runs[0];
                if (first?.error)
                    throw Error(`${p}: ${first.error}`);
                return { graph: first?.graph ?? null, document: first?.document ?? null };
            }
            const dir = path.posix.dirname(p);
            const r = await evaluateCodePart({ rel: path.posix.basename(p), read: rel => text(dir === '.' ? rel : `${dir}/${rel}`), ir: true });
            const first = r.runs[0];
            if (first?.error)
                throw Error(`${p}: ${first.error}`);
            return { graph: first?.graph ?? null, document: first?.document ?? null };
        },
        async pins(p, ref) {
            const { circuitTools } = await import('./circuit-tools.mjs');
            const out = await (await circuitTools(place(p)))('sch_pin_map', { part: ref });
            if (out.error)
                throw Error(typeof out.error === 'string' ? out.error : JSON.stringify(out.error));
            return out;
        },
        list: async dir => (isAddress(dir) ? [] : (await readdir(await resolveWithin(root, dir || '.'), { withFileTypes: true })).map(e => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }))),
        async designCheck(p) {
            const { checkThreeD, checkCircuit } = await import('./check-cli.mjs');
            const { base, rel } = place(p);
            if (/\.3d\.(?:[jt]sx|py|rs)$/i.test(p))
                return (await checkThreeD({ base, rel, abs: path.join(base, rel) }, kept())).report;
            // A requirement may be verified by a board's layout checks (`#layout`), so they run with the ERC and DRC.
            return (await checkCircuit({ base, rel }, ['--layout'])).report;
        },
        async bom(p) {
            const { threedDocument } = await import('./threed-cli.mjs');
            const { base, rel } = place(p);
            const dir = mkdtempSync(path.join(os.tmpdir(), 'commandagi-bom-'));
            try {
                const out = path.join(dir, 'bom.csv');
                await threedDocument('bom', ['bom', rel, '--folder', base, '--out', out], { root: REPO, service: kept(), write: () => { } });
                return { csv: readFileSync(out, 'utf8') };
            }
            finally {
                rmSync(dir, { recursive: true, force: true });
            }
        },
        close() {
            if (own)
                service?.close?.();
        },
    };
}

/** Check one requirements file, system, interface or process flow under `root` → the report (systems.js). */
export async function checkSystemsFile(root, rel, opts = {}) {
    const io = folderIo(root, opts);
    try {
        return await checkSystemsDocument(rel, io);
    }
    finally {
        io.close();
    }
}

/** The line a person reads for one report. */
export function systemsSentence(r) {
    if (r.kind === 'requirements')
        return `trace ${r.file}: ${r.status}; ${Object.entries(r.counts).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ') || 'no requirement'}`;
    if (r.kind === 'flow')
        return flowSentence(r);
    if (r.kind === 'system')
        return `check ${r.file}: ${r.status}; ${[...r.budgets.map(b => b.message ?? `${b.id} ${b.status}${b.reason ? ` (${b.reason})` : ''}`), ...r.checks.map(c => `${c.id} ${c.status}`)].join('; ') || r.reason}`;
    return `check ${r.file}: ${r.status}; ${r.sides.map(s => `${s.id} ${s.status}${s.findings.filter(f => f.severity === 'error').length ? ` (${s.findings.filter(f => f.severity === 'error').length} error(s))` : ''}`).join(', ') || r.reason}`;
}

const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

/**
 * `commandagi trace <folder> [--root R] [--json]`: the trace matrix of every requirements file under the folder
 * (requirement → design → verification → latest evidence). Refs may reach anywhere under the root (default: the current
 * folder). Exit 1 unless every requirement is verified.
 */
export async function traceCli(argv, { write = text => process.stdout.write(text + '\n'), say = line => process.stderr.write(line + '\n') } = {}) {
    const target = onePath(argv, 'trace', { noun: 'folder' });
    if (!target)
        throw Error('commandagi trace <folder> [--root R] [--json]');
    const root = path.resolve(flag(argv, 'root') ?? process.cwd());
    const dir = path.relative(root, path.resolve(target)).split(path.sep).join('/');
    if (dir.startsWith('..') || path.isAbsolute(dir))
        throw Error(`${target} is not inside the root ${root} (--root names another)`);
    const io = folderIo(root);
    try {
        const trace = await traceFolder(io, dir === '' ? '' : dir);
        write(argv.includes('--json') ? JSON.stringify(trace, null, 2) : traceTable(trace));
        say(`trace ${dir || '.'}: ${trace.status}; ${trace.files.length} requirements file(s), ${trace.files.flatMap(f => f.requirements).filter(r => r.status === 'verified').length} of ${trace.files.flatMap(f => f.requirements).length} requirement(s) verified`);
        process.exitCode = trace.status === 'pass' ? 0 : 1;
        return trace;
    }
    finally {
        io.close();
    }
}
