/**
 * A HOST CODE PART (docs/code-sandbox.md § a host code part): a program of the person's own folder that this host runs
 * with the folder's own Python (its `.venv`, or its uv project), not in a sandbox. A 3D document names it
 * (`<code source="exo/order_shell.py" inputs={…} host={{ outputs: ["out/shell.step", "out/fit.json"] }} />`); its STEP
 * outputs are the part's bodies and its JSON outputs drive fields.
 *
 * The rules, in the order a run takes them:
 *   1. Authority. A code grant names the folder and the principal (grants.mjs authorizeCode): the script, the document,
 *      every file it reads and every file it writes are in that folder, and every secret it declares is named by the
 *      grant. A credential that acts for another account finds no grant of its own there.
 *   2. The cache. A run is keyed by the script's bytes, its inputs and the bytes of each file it declares it reads
 *      (`reads`), with the outputs it declares and the interpreter. A key run before is answered from the user level
 *      (`cache/host-code/<key>/`) without running, while each file the run opened under the grant's folder (a sibling
 *      module it imported, a file it read: recorded by the runner's audit hook) is as it was then.
 *   3. The record. The act is appended to the user level's code-runs.jsonl with its principal before the program
 *      starts (and before a cached answer is written back).
 *   4. The run. The program runs in a process group of its own, with the inputs as JSON on stdin
 *      (`{ "inputs": {…}, "outputDir": "<folder>" }`), an environment of PATH, HOME, LANG and TMPDIR only, plus the
 *      secrets it declares (from the host's secret store), and `timeout` seconds (default 300). A timeout or a cancel
 *      kills the whole group.
 *   5. The outputs. The program writes each declared output under `outputDir` at its declared path. Each must be there
 *      after an exit of 0; they are kept in the cache and written into the folder at their paths (write.mjs), so the
 *      Drive holds the last result, which a page with no host shows as such. The answer names each output by reference
 *      (its address, size and SHA-256), never with a STEP file's text: the page reads it from the drive.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { folderOf, resolveRef } from '../../domain/world/addresses.js';
import { authorizeCode, grantsPath, readGrants, relIn } from './grants.mjs';
import { heldSecret, secretsPath } from './secrets.mjs';
import { versionAt } from './versions.mjs';
import { recordWrite, writeExpectedFile, writeTarget } from './write.mjs';

export const HOST_CODE_LIMITS = { timeoutS: 300, maxTimeoutS: 3600, maxOutputBytes: 64 * 1024 * 1024, maxLogBytes: 256 * 1024, maxScriptBytes: 8 * 1024 * 1024, maxInlineJsonBytes: 256 * 1024, stderrTailBytes: 4096 };
/** The outputs a host code part may declare, by what reads them: a STEP file is a body, a JSON file is values. */
export const OUTPUT_FORMATS = { '.step': 'step', '.stp': 'step', '.json': 'json' };
const refusal = (message, status = 422, extra = {}) => Object.assign(Error(message), { status }, extra);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
/** JSON with every object's keys in order: one text per value, whatever order a caller wrote it in. */
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v ?? null);
/**
 * A path relative to the document's folder. It may climb (`../modules/shell.py`): the grant decides where it may land,
 * since every address it resolves to must be in the code grant's folder (grants.mjs authorizeCode).
 */
const cleanRel = p => typeof p === 'string' && p.length > 0 && p.length <= 512 && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') && p.split('/').every(s => s && s !== '.');
/** Where an output is kept in the cache, under `outputs/`: its path, with each `..` a name that does not climb. */
const keptAt = rel => rel.split('/').map(s => s === '..' ? '%2E%2E' : s).join('/');

/**
 * The runner: the script as `python <script>` runs it (`__main__`, its folder first on sys.path), under an audit hook that
 * records each file it opens to read, and at its end each module it imported, by its source file (`__file__`: a module
 * loaded from a stale .pyc is still named by its .py). Only files under the grant's folder are kept. argv: the record
 * file, the script, the grant's folder (real paths).
 */
const RUNNER = `import os, runpy, sys
record, script, root = sys.argv[1:4]
opened = set()
def under(p):
    try:
        p = os.path.realpath(os.fsdecode(p))
    except Exception:
        return None
    return p if p.startswith(root + os.sep) else None
def hook(event, args):
    if event != "open" or args[0] is None or isinstance(args[0], int):
        return
    mode = args[1] if isinstance(args[1], str) else ""
    flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
    if flags & (os.O_WRONLY | os.O_RDWR) or any(c in mode for c in "wax+"):
        return
    p = under(args[0])
    if p:
        opened.add(p)
sys.addaudithook(hook)
sys.argv = [script]
sys.path[0] = os.path.dirname(script)
try:
    runpy.run_path(script, run_name="__main__")
finally:
    for m in list(sys.modules.values()):
        f = getattr(m, "__file__", None)
        p = under(f) if isinstance(f, str) else None
        if p:
            opened.add(p)
    with open(record, "w", encoding="utf-8") as out:
        out.write("\\n".join(sorted(opened)))
`;

/**
 * The files a run opened that the cache answers for (`run.opened`): under the grant's folder, and neither the script,
 * a declared read or output, compiled bytecode, nor the folder's Python environment (its packages are the interpreter's,
 * named in the key). → [[path in the grant's folder, sha256]].
 */
async function openedFiles(list, { rootAbs, exclude, envDir }) {
    const out = [];
    for (const abs of list) {
        const rel = path.relative(rootAbs, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || exclude.has(abs))
            continue;
        const segs = rel.split(path.sep);
        if (abs.endsWith('.pyc') || segs.some(s => s === '__pycache__' || s === '.venv' || s === 'venv' || s === 'site-packages') || (envDir && !path.relative(envDir, abs).startsWith('..')))
            continue;
        const bytes = await readFile(abs).catch(() => null);
        if (bytes)
            out.push([segs.join('/'), sha256(bytes)]);
    }
    return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Whether every file a kept run opened is as it was then: a changed or missing one makes the entry a miss. */
async function stillOpened(kept, rootAbs) {
    if (!Array.isArray(kept?.opened))
        return false;
    for (const [rel, hash] of kept.opened) {
        const bytes = await readFile(path.join(rootAbs, ...rel.split('/'))).catch(() => null);
        if (!bytes || sha256(bytes) !== hash)
            return false;
    }
    return true;
}

/** Check a host code part's declaration (`<code host={…}>`); → the parts a run needs. Throws 422 naming the field. */
export function hostSpec(code) {
    const where = typeof code?.source === 'string' ? code.source : 'a host code part';
    if (typeof code?.source !== 'string' || !/\.py$/.test(code.source))
        throw refusal(`${where}: a host code part is a Python file (.py); the host runs it with its folder's own Python`);
    const host = code.host;
    if (!host || typeof host !== 'object' || Array.isArray(host))
        throw refusal(`${where}: host is { outputs, reads?, secrets?, timeout?, bind? }`);
    const outputs = host.outputs, reads = host.reads ?? [], secrets = host.secrets ?? [];
    if (!Array.isArray(outputs) || !outputs.length || !outputs.every(cleanRel))
        throw refusal(`${where}: host.outputs is a non-empty list of paths relative to the document's folder (no leading /)`);
    const odd = outputs.find(o => !OUTPUT_FORMATS[path.extname(o).toLowerCase()]);
    if (odd)
        throw refusal(`${where}: ${odd} is not an output a document reads (${Object.keys(OUTPUT_FORMATS).join(', ')})`);
    if (new Set(outputs).size !== outputs.length)
        throw refusal(`${where}: host.outputs names a file twice`);
    if (!Array.isArray(reads) || !reads.every(cleanRel))
        throw refusal(`${where}: host.reads is a list of paths relative to the document's folder (no leading /)`);
    if (!Array.isArray(secrets) || !secrets.every(k => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)))
        throw refusal(`${where}: host.secrets is a list of environment names`);
    const timeout = host.timeout ?? HOST_CODE_LIMITS.timeoutS;
    if (!(typeof timeout === 'number' && timeout >= 1 && timeout <= HOST_CODE_LIMITS.maxTimeoutS))
        throw refusal(`${where}: host.timeout is seconds, from 1 to ${HOST_CODE_LIMITS.maxTimeoutS}`);
    const inputs = code.inputs ?? {};
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs))
        throw refusal(`${where}: inputs is an object`);
    return { source: code.source, inputs, outputs, reads, secrets, timeout };
}

/**
 * The folder's own Python for a script in `dir`, looked for from `dir` up to `root` (its drive): the nearest `.venv`
 * (or `venv`), else the nearest uv project (`pyproject.toml` beside `uv.lock`), run by `uv run --frozen`. → { command,
 * args, env } or a refusal: the host never falls back to a Python of its own choosing.
 */
export function pythonOf(dir, root) {
    const win = process.platform === 'win32';
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        for (const v of ['.venv', 'venv']) {
            const py = win ? path.join(d, v, 'Scripts', 'python.exe') : path.join(d, v, 'bin', 'python');
            if (existsSync(py))
                return { command: py, args: [], env: { VIRTUAL_ENV: path.join(d, v) }, at: path.join(d, v) };
        }
        if (existsSync(path.join(d, 'pyproject.toml')) && existsSync(path.join(d, 'uv.lock')))
            return { command: 'uv', args: ['run', '--frozen', '--project', d, 'python'], env: {}, at: d };
        if (d === path.resolve(root) || path.dirname(d) === d)
            break;
    }
    throw refusal(`no Python environment for ${dir}: a host code part runs with its folder's own .venv or uv project (pyproject.toml and uv.lock); make one there (python -m venv .venv, or uv sync)`);
}

/** Start `command` in a process group of its own, so a kill reaches every process it starts. */
function spawnTree(command, args, options) {
    return spawn(command, args, { ...options, detached: process.platform !== 'win32', windowsHide: true });
}
/** Kill the whole group, then wait for the leader to exit. */
async function killTree(child, signal = 'SIGKILL') {
    if (child.exitCode !== null || child.signalCode !== null)
        return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    try {
        if (process.platform === 'win32')
            spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        else
            process.kill(-child.pid, signal);
    }
    catch {
        try { child.kill(signal); } catch { /* gone */ }
    }
    await exited;
}

/** Run the program; → { code, stdout, stderr, ms } or a refusal for a timeout, a cancel or a start that failed. */
async function runProgram({ command, args, cwd, env, stdin, timeoutS, signal, label }) {
    if (signal?.aborted)
        throw refusal(`${label} was cancelled before it started`, 499);
    const started = Date.now();
    const child = spawnTree(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    let outBytes = 0, errBytes = 0;
    child.stdout.on('data', b => { if (outBytes < HOST_CODE_LIMITS.maxLogBytes) out.push(b); outBytes += b.length; });
    child.stderr.on('data', b => { if (errBytes < HOST_CODE_LIMITS.maxLogBytes) err.push(b); errBytes += b.length; });
    child.stdin.on('error', () => { });
    child.stdin.end(stdin);
    let stopped = null;
    const stop = why => { stopped ??= why; void killTree(child); };
    const timer = setTimeout(() => stop('timeout'), timeoutS * 1000);
    const onAbort = () => stop('cancel');
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
        const code = await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', (c, s) => resolve(c ?? s));
        });
        // The leader is gone; a grandchild it left behind is in its group, and goes with it.
        if (process.platform !== 'win32')
            try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is empty */ }
        const text = parts => Buffer.concat(parts).toString('utf8');
        if (stopped === 'timeout')
            throw refusal(`${label} ran past its ${timeoutS} s and was stopped, with every process it started`, 504);
        if (stopped === 'cancel')
            throw refusal(`${label} was cancelled, and every process it started was stopped`, 499);
        return { code, stdout: text(out), stderr: text(err), ms: Date.now() - started };
    }
    catch (e) {
        if (e.code === 'ENOENT')
            throw refusal(`${label}: ${command} could not be started (${e.message})`);
        throw e;
    }
    finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * What an output is to a document, named by reference: its path (relative to the document, as declared), its address in
 * the folder (where the host writes it), its size and the SHA-256 of its bytes. A page reads a STEP output from the
 * drive as it reads a placed STEP file, never as text inside this answer. A JSON output of at most `maxInlineJsonBytes`
 * also carries its `value`; a larger one is read from the drive too. Throws for a STEP output that does not start
 * `ISO-10303-21;` and for a JSON output that does not parse.
 */
function outputRef(rel, address, bytes) {
    const format = OUTPUT_FORMATS[path.extname(rel).toLowerCase()];
    const ref = { format, path: rel, address, size: bytes.length, sha256: sha256(bytes) };
    if (format === 'json') {
        let value;
        try {
            value = JSON.parse(bytes.toString('utf8'));
        }
        catch (e) {
            throw refusal(`${rel} is not JSON (${e.message})`);
        }
        return bytes.length <= HOST_CODE_LIMITS.maxInlineJsonBytes ? { ...ref, value } : ref;
    }
    // Only the head is decoded: a STEP output may be tens of megabytes.
    if (!/^\s*ISO-10303-21;/.test(bytes.subarray(0, 256).toString('latin1')))
        throw refusal(`${rel} is not a STEP file (it does not start ISO-10303-21;)`);
    return ref;
}

/** The last lines of a program's standard error, at most `stderrTailBytes`: what a page shows of a failed run. */
function stderrTail(text) {
    const lines = text.trimEnd().split('\n').slice(-40).join('\n');
    return lines.length > HOST_CODE_LIMITS.stderrTailBytes ? lines.slice(-HOST_CODE_LIMITS.stderrTailBytes) : lines;
}

/**
 * Run a host code part for `who`: the code feature `code` of the document at `document` (an address of this host).
 * `here` is ./here.mjs (addresses ↔ paths, what may be written), `userDir` the user level (grants, the secret store,
 * the cache and the record). → { key, cached, ranAt, ms, outputs: { <path>: { format, path, address, size, sha256,
 * value? } }, logs }, each output by reference (`outputRef`). A program that exits with a code other than 0 is a 422
 * whose `exitCode` and `stderr` (its tail) say why.
 */
export async function runHostCode({ here, userDir, who, document, code, signal = null, now = () => new Date() }) {
    const spec = hostSpec(code);
    const at = rel => {
        try {
            return resolveRef(document, rel);
        }
        catch (e) {
            throw refusal(`${spec.source}: ${e.message}`);
        }
    };
    const script = at(spec.source), outputs = spec.outputs.map(at), reads = spec.reads.map(at);
    if (new Set(outputs).size !== outputs.length)
        throw refusal(`${spec.source}: host.outputs names a file twice`);
    const grant = authorizeCode(await readGrants(grantsPath(userDir)), { principal: who.principal, account: who.account ?? null, script, runtime: 'python', within: [document, ...outputs, ...reads], secrets: spec.secrets, now: now().getTime() });
    const place = here.locate(script);
    const scriptBytes = await readFile(place.abs).catch(e => { throw refusal(e.code === 'ENOENT' ? `${spec.source} does not exist beside ${document}` : e.message, e.code === 'ENOENT' ? 404 : 422); });
    if (scriptBytes.length > HOST_CODE_LIMITS.maxScriptBytes)
        throw refusal(`${spec.source} is larger than ${HOST_CODE_LIMITS.maxScriptBytes} bytes`);
    const readHashes = [];
    for (const [i, a] of reads.entries()) {
        const bytes = await readFile(here.locate(a).abs).catch(() => null);
        if (!bytes)
            throw refusal(`${spec.reads[i]}, which ${spec.source} declares it reads, does not exist`, 404);
        readHashes.push([spec.reads[i], sha256(bytes)]);
    }
    const python = pythonOf(path.dirname(place.abs), place.root);
    const key = sha256(canonical({ script: sha256(scriptBytes), inputs: spec.inputs, reads: readHashes, outputs: spec.outputs, python: [python.command, ...python.args] }));
    const cacheDir = path.join(userDir, 'cache', 'host-code', key);
    // The grant's folder, as a real path: what a run opened is recorded and checked under it.
    const rootAbs = await realpath(here.locate(grant.folder).abs);
    const entry = await readFile(path.join(cacheDir, 'run.json'), 'utf8').then(JSON.parse, () => null);
    const kept = entry && await stillOpened(entry, rootAbs) ? entry : null;
    const record = { t: now().toISOString(), act: 'host-code', by: who.principal, ...(who.account ? { account: who.account } : {}), grant: grant.id, document, script, key, cached: !!kept, inputs: spec.inputs, outputs, ...(spec.secrets.length ? { secrets: spec.secrets } : {}) };
    await mkdir(userDir, { recursive: true });
    await appendFile(path.join(userDir, 'code-runs.jsonl'), JSON.stringify(record) + '\n');
    let run = kept, files;
    if (kept)
        files = await Promise.all(spec.outputs.map(rel => readFile(path.join(cacheDir, 'outputs', keptAt(rel)))));
    else {
        const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.homedir(), LANG: process.env.LANG ?? 'C.UTF-8', TMPDIR: os.tmpdir(), PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', ...python.env };
        if (process.platform === 'win32')
            Object.assign(env, { SYSTEMROOT: process.env.SYSTEMROOT ?? '', USERPROFILE: process.env.USERPROFILE ?? '' });
        for (const k of spec.secrets) {
            const v = await heldSecret(secretsPath(userDir), k);
            if (v === undefined || v === null)
                throw refusal(`${spec.source} declares the secret ${k}, which this host does not hold (commandagi secret set ${k})`, 424);
            env[k] = v;
        }
        const scratch = await mkdtemp(path.join(os.tmpdir(), 'commandagi-host-code-'));
        try {
            // The outputDir stands for the document's folder at its place under the grant's folder, so an output that
            // climbs (`../shared/fit.json`) is written in the scratch folder too, at a path no other output has.
            const outRoot = path.join(scratch, 'out');
            const outputDir = path.join(outRoot, ...relIn(folderOf(document), grant.folder).split('/').filter(Boolean));
            await mkdir(outputDir, { recursive: true });
            const openedRecord = path.join(scratch, 'opened.txt');
            const ran = await runProgram({ command: python.command, args: [...python.args, '-c', RUNNER, openedRecord, await realpath(place.abs), rootAbs], cwd: path.dirname(place.abs), env, stdin: JSON.stringify({ inputs: spec.inputs, outputDir }), timeoutS: spec.timeout, signal, label: spec.source });
            const logs = [ran.stdout, ran.stderr].filter(Boolean).join('\n').slice(-HOST_CODE_LIMITS.maxLogBytes);
            if (ran.code !== 0)
                throw refusal(`${spec.source} exited with ${ran.code}${ran.stderr.trim() ? `: ${ran.stderr.trim().split('\n').slice(-6).join('\n')}` : ''}`, 422, { exitCode: ran.code, stderr: stderrTail(ran.stderr) });
            files = [];
            for (const rel of spec.outputs) {
                const file = path.join(outputDir, rel);
                const inOut = path.relative(outRoot, file);
                if (inOut === '..' || inOut.startsWith(`..${path.sep}`) || path.isAbsolute(inOut))
                    throw refusal(`${rel} is outside the code grant's folder`, 403);
                const st = await stat(file).catch(() => null);
                if (!st?.isFile())
                    throw refusal(`${spec.source} did not write ${rel} (it writes each output at its path under the outputDir it is given on stdin)`);
                if (st.size > HOST_CODE_LIMITS.maxOutputBytes)
                    throw refusal(`${spec.source} wrote ${rel} of ${st.size} bytes (the limit is ${HOST_CODE_LIMITS.maxOutputBytes})`);
                files.push(await readFile(file));
            }
            spec.outputs.forEach((rel, i) => outputRef(rel, outputs[i], files[i]));
            // The modules it imported and the files it read, beside what it declares: a kept run is answered only while
            // each is as it was. A run that left no record (it ended the process past the runner) is not kept.
            const list = await readFile(openedRecord, 'utf8').then(t => t.split('\n').filter(Boolean), () => null);
            const exclude = new Set(await Promise.all([script, ...reads, ...outputs].map(a => realpath(here.locate(a).abs).catch(() => here.locate(a).abs))));
            const envDir = python.env.VIRTUAL_ENV ? await realpath(python.env.VIRTUAL_ENV).catch(() => python.env.VIRTUAL_ENV) : null;
            const opened = list && await openedFiles(list, { rootAbs, exclude, envDir });
            run = { key, ranAt: now().toISOString(), ms: ran.ms, by: who.principal, logs, ...(opened ? { opened } : {}) };
            const part = `${cacheDir}.${process.pid}.part`;
            await rm(part, { recursive: true, force: true });
            for (const [i, rel] of spec.outputs.entries()) {
                await mkdir(path.dirname(path.join(part, 'outputs', keptAt(rel))), { recursive: true });
                await writeFile(path.join(part, 'outputs', keptAt(rel)), files[i]);
            }
            await writeFile(path.join(part, 'run.json'), JSON.stringify(run, null, 2) + '\n');
            await mkdir(path.dirname(cacheDir), { recursive: true });
            await rm(cacheDir, { recursive: true, force: true });
            await rename(part, cacheDir);
        }
        finally {
            await rm(scratch, { recursive: true, force: true });
        }
    }
    // The Drive holds the last result at its paths: what a page with no host shows, labelled as the last result.
    for (const [i, a] of outputs.entries()) {
        const target = await writeTarget(here, a);
        const current = await versionAt(target);
        if (current === sha256(files[i]))
            continue;
        await writeExpectedFile(target, a, current, files[i], (from, to) => recordWrite(userDir, who, { grant: grant.id, address: a, from, to, size: files[i].length, run: key }));
    }
    return { key, cached: !!kept, ranAt: run.ranAt, ms: run.ms, logs: run.logs ?? '', outputs: Object.fromEntries(spec.outputs.map((rel, i) => [rel, outputRef(rel, outputs[i], files[i])])) };
}
