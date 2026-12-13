/**
 * A circuit's tools on this computer: the operation tools bundled with the apps (`operation-tools.js` in the code
 * sandbox, the same code as the platform's), run on a circuit in a folder. `commandagi check`, `layout`, `route` and
 * `fabricate` use them, and so does the 3D design service's layout job (`/eda/layout`, docs/eda-layout.md § where a
 * layout runs), which lays the files a job carries into a folder of its own and runs the same `pcb_layout`.
 *
 * It imports only the code sandbox's runner (./code.mjs), so the 3D service's image carries it beside that file.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandboxModule, hostRunner, folderReader } from './code.mjs';

/** The operation tools' module as it is bundled (its tools, and the pure functions it exports beside them). */
export async function operationTools() {
    try {
        return await sandboxModule('operation-tools.js');
    }
    catch (e) {
        throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`);
    }
}

/** The tools of the circuit `rel` in the folder `base`: `run(name, args, { keep })`, and `run.schemaOf(name)`. */
export async function circuitTools({ base, rel }) {
    const tools = await operationTools();
    const dir = path.join(base, ...rel.split('/').slice(0, -1));
    tools.useHost(hostRunner(folderReader(base, dir), dir));
    // The names beside the file, folders too (a footprint library is one), so an import's stem collides with none (`kicad_import`).
    const siblings = async () => readdir(dir).catch(() => []);
    const io = { read: folderReader(base, dir, { bytes: true }), siblings, list: async () => [], files: async () => [] };
    const bytes = await folderReader(base, base, { bytes: true })(rel);
    if (!bytes)
        throw Error(`${rel} does not exist`);
    const all = [...tools.TOOLS, ...tools.QUERY_TOOLS];
    // `keep`: the files the tool would write beside the board (`writes`, each `{ path, bytes }`) come back with its result.
    return Object.assign(async (name, args, { keep = false } = {}) => {
        const out = await all.find(t => t.name === name).run({ name: rel.split('/').pop(), bytes }, { path: rel, ...args }, io);
        if (keep && !out.error)
            return { ...out.result, writes: out.writes ?? [] };
        // A tool's failure says why in `detail` ("pcb_drc failed" alone hid a refused contact on Cam-001's board).
        return out.error ? { error: out.result?.detail ? `${out.result.error}: ${out.result.detail}` : (out.result?.error ?? out.result) } : out.result;
    }, { schemaOf: name => all.find(t => t.name === name)?.inputSchema });
}

/** A path of a job's files: relative, `/`-separated, inside the folder (no `..`, no absolute path, no empty part). */
const inside = p => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.includes('\\') && p.split('/').every(s => s && s !== '.' && s !== '..');

/**
 * Lay out a board from its files, as `commandagi layout` lays it out in a folder: `files` maps each path (relative to
 * one folder, the board's drive folder or above it) to its text, `board` is the board's path among them, `args` the
 * arguments of `tool` (`pcb_layout`, or `pcb_route_nets` for a route too large for the Worker). The files are written into a temporary folder, the layout runs there, and the folder is
 * removed. → `{ result, writes }`: the tool's answer and each file it changed (`{ path, text }`, paths as in `files`).
 */
export async function layoutFiles({ files, board, args = {}, tool = 'pcb_layout' }) {
    if (tool !== 'pcb_layout' && tool !== 'pcb_route_nets')
        throw Error(`tool: ${JSON.stringify(tool)} is not a job's tool (pcb_layout or pcb_route_nets)`);
    if (!files || typeof files !== 'object')
        throw Error('files: an object of path → text');
    for (const [p, text] of Object.entries(files))
        if (!inside(p) || typeof text !== 'string')
            throw Error(`files: ${JSON.stringify(p)} is not a relative path inside the folder with its text`);
    if (!inside(board) || typeof files[board] !== 'string')
        throw Error(`board: ${JSON.stringify(board)} is not one of the files`);
    const base = await mkdtemp(path.join(os.tmpdir(), 'commandagi-layout-'));
    try {
        for (const [p, text] of Object.entries(files)) {
            const at = path.join(base, ...p.split('/'));
            await mkdir(path.dirname(at), { recursive: true });
            await writeFile(at, text);
        }
        const run = await circuitTools({ base, rel: board });
        const out = await run(tool, args, { keep: true });
        if (out.error)
            return { error: out.error };
        const { writes = [], ...result } = out;
        const boardDir = board.split('/').slice(0, -1);
        const decoder = new TextDecoder();
        return {
            result,
            writes: writes.filter(w => !w.made).map(w => ({ path: path.posix.normalize([...boardDir, w.path].join('/')), text: decoder.decode(w.bytes) })),
        };
    }
    finally {
        await rm(base, { recursive: true, force: true });
    }
}

/**
 * `layoutFiles` in a process of its own (this file run by Node), so a service that asks it keeps answering while the
 * layout runs: the loop is one long synchronous computation. The process ends at `timeoutMs` or when `signal` aborts.
 * → the same answer as `layoutFiles`, or `{ error }`.
 */
export function layoutFilesApart(input, { timeoutMs, signal } = {}) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), CHILD], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '', err = '', done = false;
        const end = value => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            if (child.exitCode === null)
                child.kill('SIGKILL');
            resolve(value);
        };
        const abort = () => end({ error: 'the caller went away' });
        const timer = timeoutMs ? setTimeout(() => end({ error: `the layout did not end in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs) : null;
        signal?.addEventListener('abort', abort, { once: true });
        child.stdout.on('data', c => (out += c));
        child.stderr.on('data', c => (err = (err + c).slice(-4000)));
        child.on('error', e => end({ error: e.message }));
        child.on('close', code => {
            try {
                end(JSON.parse(out));
            }
            catch {
                end({ error: `the layout process ended (${code}) with no answer${err ? `: ${err.trim().split('\n').pop()}` : ''}` });
            }
        });
        child.stdin.on('error', () => { });
        child.stdin.end(JSON.stringify(input));
    });
}

const CHILD = '--layout-files';
if (process.argv[1] && process.argv[2] === CHILD && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    let text = '';
    process.stdin.on('data', c => (text += c));
    process.stdin.on('end', async () => {
        let answer;
        try {
            answer = await layoutFiles(JSON.parse(text));
        }
        catch (e) {
            answer = { error: e.message };
        }
        process.stdout.write(JSON.stringify(answer), () => process.exit(0));
    });
}
