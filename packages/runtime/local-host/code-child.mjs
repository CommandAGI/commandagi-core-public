/**
 * ONE HEADLESS CODE RUN — the program ./code.mjs starts for each run of a code file (docs/code-sandbox.md). Nothing
 * imports it: the parent spawns it as its own Node process under the permission model (it may read only the
 * code sandbox's folder and this file; no file writes, no child processes, no worker threads, no native addons), with an
 * empty environment, code generation from strings turned off (`--disallow-code-generation-from-strings`) and a bounded
 * heap, and kills it when its time or memory runs out.
 *
 *   node code-child.mjs <dist-apps/code>      stdin: { path, source, inputs, files?, note? } stdout: one line { ok, graph, params, logs, document? } | { ok: false, error, logs }
 *
 * A .ts/.tsx/.js/.jsx file runs inside a fresh `vm` context that holds only JavaScript's own globals. This program
 * evaluates the runner (dist-apps/code/context.js, the browser worker's compiler, SDK and checks as one script) in it,
 * and everything that crosses between it and this program is a string. The file finds no `process`, no module loader
 * and no network there, and cannot build code from strings. A .py file runs under Pyodide (self-hosted in
 * dist-apps/code/pyodide/). After Pyodide and the Python SDK load, and before the file runs, this program locks down
 * its own realm: it removes the network globals, the process's powers and Pyodide's host file system. The reason:
 * Python's `js` module reaches this realm. A .rs file comes compiled by the parent (./rust.mjs): its WebAssembly and
 * the source map's are instantiated with no imports (dist-apps/code/rust.js), so they reach nothing outside their memory.
 */
import vm from 'node:vm';
import { readFileSync, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.argv[2];
const out = process.stdout.write.bind(process.stdout);
const answer = m => new Promise(resolve => out(JSON.stringify(m) + '\n', () => resolve()));
const message = e => String(e && typeof e === 'object' && 'message' in e ? e.message : e);
const CODE = /\.(tsx?|jsx?|py|rs)$/i;

async function readInput() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(c);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** The runner, in a context of its own. */
function runnerContext() {
    const context = vm.createContext({}, { name: 'commandagi code', codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    new vm.Script(readFileSync(path.join(dir, 'context.js'), 'utf8'), { filename: 'commandagi/code/context.js' }).runInContext(context);
    return context;
}

/**
 * A compiled text as a script, or the syntax error V8 found in it at the author's line and column: V8 says where in the
 * stack's first lines (`<file>:<line>`, the line, a caret under the bad token).
 */
function script(text, filename, placed) {
    try {
        return new vm.Script(text, { filename });
    }
    catch (e) {
        const head = e instanceof SyntaxError && typeof e.stack === 'string' ? /^[^\n]*:(\d+)\n[^\n]*\n([ \t]*)\^/.exec(e.stack) : null;
        throw head ? Error(placed(e.message, Number(head[1]), head[2].length)) : e;
    }
}

function runScript(context, { path: file, source, inputs, files, trace }) {
    const api = context.__commandagiCode;
    const factory = api.compile(file, source, !!trace);
    context.__factory = script(factory, file, (said, line, column) => api.syntaxError(file, source, factory, '{}', said, line, column)).runInContext(context);
    // The files it imports by relative path, gathered by the parent (code.mjs), compiled in this context too.
    const table = JSON.stringify(files ?? {});
    context.__imports = script(api.imports(table), `${file} (its imports)`, (said, line, column) => api.syntaxError(file, source, null, table, said, line, column)).runInContext(context);
    context.__input = JSON.stringify({ path: file, source, inputs: inputs ?? {}, ...(trace ? { trace } : {}) });
    return JSON.parse(new vm.Script('__commandagiCode.finish(__factory, __input, __imports)', { filename: 'commandagi/code/finish.js' }).runInContext(context));
}

const BLOCKED = ['fetch', 'WebSocket', 'WebSocketStream', 'EventSource', 'XMLHttpRequest', 'Request', 'Response', 'Headers', 'FormData', 'navigator', 'BroadcastChannel', 'MessageChannel', 'Worker', 'SharedWorker', 'require', 'module'];
const PROCESS_POWERS = ['binding', '_linkedBinding', 'dlopen', 'getBuiltinModule', 'kill', '_kill', 'chdir', 'abort', 'reallyExit', 'send', 'disconnect', 'channel', 'setuid', 'setgid', 'seteuid', 'setegid', 'setgroups', 'initgroups', 'stdout', 'stderr', 'stdin', 'openStdin', 'mainModule', 'report', 'permission', 'loadEnvFile', 'execve'];

/** Take the network, the process's powers and the host file system away from this realm (Python's `js` reaches it). */
function lockDownRealm(pyodide) {
    for (const name of BLOCKED) {
        for (let o = globalThis; o; o = Object.getPrototypeOf(o))
            if (Object.prototype.hasOwnProperty.call(o, name))
                try {
                    Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false });
                }
                catch { }
    }
    for (const name of PROCESS_POWERS)
        try {
            Object.defineProperty(process, name, { value: undefined, writable: false, configurable: false });
        }
        catch { }
    const fs = pyodide.FS;
    for (const name of ['NODEFS', 'NATIVEFS_ASYNC', 'IDBFS', 'WORKERFS', 'PROXYFS'])
        try {
            delete fs.filesystems[name];
        }
        catch { }
    for (const name of ['NODEFS', 'NATIVEFS_ASYNC'])
        try {
            delete pyodide._module?.[name];
        }
        catch { }
}

/** Where a Python file and the files of its folder (gathered by the parent, ./code.mjs) are in Pyodide's memory. */
const PYTHON_FOLDER = '/project';

async function runPython(context, { path: file, source, inputs, files, note }) {
    const api = context.__commandagiCode;
    const logs = [];
    const say = s => { if (logs.length < 200)
        logs.push(String(s)); };
    // Pyodide's host file system reads Node's fs constants through process.binding, which the permission model refuses.
    const binding = process.binding;
    process.binding = name => name === 'constants' ? { fs: fsConstants } : binding.call(process, name);
    const base = path.join(dir, 'pyodide') + path.sep;
    const { loadPyodide } = await import(pathToFileURL(path.join(base, 'pyodide.mjs')).href);
    const py = await loadPyodide({ indexURL: base, stdout: say, stderr: say });
    process.binding = binding;
    const sdk = JSON.parse(JSON.stringify(api.python.sdk)), root = String(api.python.root);
    for (const [rel, text] of Object.entries(sdk)) {
        const at = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        if (at)
            py.FS.mkdirTree(`${root}/${at}`);
        py.FS.writeFile(`${root}/${rel}`, text);
    }
    py.runPython(`import sys\nsys.path.insert(0, '${root}')`);
    // The file's folder, as it is on disk, in memory: its working directory and the first place `import` looks, so it
    // imports a sibling module and opens its data files by relative path. Its writes stay in memory.
    const at = rel => path.posix.normalize(`${PYTHON_FOLDER}/${rel}`);
    for (const [rel, text] of Object.entries(files ?? {})) {
        py.FS.mkdirTree(path.posix.dirname(at(rel)));
        py.FS.writeFile(at(rel), String(text));
    }
    const own = path.posix.dirname(at(file));
    py.FS.mkdirTree(own);
    py.FS.chdir(own);
    py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(own)})`);
    if (note)
        say(note);
    lockDownRealm(py);
    const globals = py.toPy({ __source: source, __path: at(file), __inputs: JSON.stringify(inputs ?? {}) });
    try {
        py.runPython(String(api.python.run), { globals });
    }
    catch (e) {
        throw Object.assign(Error(api.pythonError(message(e), { ...files, [file]: source })), { logs: [...logs, ...message(e).split('\n').slice(-12)] });
    }
    const result = JSON.parse(String(globals.get('__out')));
    globals.destroy();
    return { graph: JSON.parse(api.bound(file, JSON.stringify(result.graph))), params: result.params ?? {}, logs, ...(result.document ? { document: result.document } : {}) };
}

/**
 * A Rust file, compiled by the parent (./rust.mjs): its WebAssembly and the source map's, each instantiated with no
 * imports by the bundled sandbox module (dist-apps/code/rust.js, the browser worker's own).
 */
async function runRust({ path: file, source, wasm, inputs }) {
    if (typeof wasm !== 'string')
        throw Error(`${file}: the host gave no compiled module`);
    const { runRust: run } = await import(pathToFileURL(path.join(dir, 'rust.js')).href);
    return run({ path: file, source, wasm: Buffer.from(wasm, 'base64'), map: readFileSync(path.join(dir, 'rs-map.wasm')), inputs: inputs ?? {} });
}

let input = null;
try {
    input = await readInput();
    if (typeof input?.path !== 'string' || !CODE.test(input.path) || typeof input.source !== 'string')
        throw Error('a run is { path: a .ts, .tsx, .js, .jsx, .py or .rs file, source, inputs }');
    const context = runnerContext();
    const result = /\.py$/i.test(input.path) ? await runPython(context, input) : /\.rs$/i.test(input.path) ? await runRust(input) : runScript(context, input);
    await answer({ ok: true, graph: result.graph, params: result.params ?? {}, logs: result.logs ?? [], ...(result.document ? { document: result.document } : {}) });
}
catch (e) {
    await answer({ ok: false, error: message(e), logs: Array.isArray(e?.logs) ? e.logs : [] });
}
