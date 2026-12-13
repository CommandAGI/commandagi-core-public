/**
 * Host driver `python-kernel`: a notebook's kernel on the computer this local host runs on (docs/devices.md § kernel,
 * format `kernel`, ../../../domain/world/protocols/kernel.js). One python3 process per session keeps the notebook's
 * namespace between cells; a cell's source goes in on stdin as one JSON line and its outputs come back as one — no
 * shell, no heredoc, so quoting can never bite (what old commandagi's notebook did with `spawn` and the source on
 * stdin). The last expression's value is returned as a result, as a notebook kernel does.
 *
 * Authority: the catalog row's `grant: 'send'` — holding a standing grant on the unit is enough to run a cell; the
 * host checks it on every command (../devices.mjs for the person at the page, ../control.mjs for an agent). Every cell
 * is recorded, with its principal, before it is written to the kernel; its reply is recorded when it comes. One cell at
 * a time (a bound, never a queue). stop() is the safing action: SIGINT, which the kernel turns into KeyboardInterrupt
 * in the running cell. Nothing is retried; a kernel that dies mid-cell leaves that cell's outcome unknown, and says so.
 * The spawner is injectable so tests control what runs.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import { stat } from 'node:fs/promises';
import { validateKernelCommand, kernelOutputs, MAX_OUTPUT } from '../../../domain/world/protocols/kernel.js';
import { which } from './exec.mjs';
/** The kernel (Python standard library only). Reads one JSON request per line, answers one JSON line per request. */
export const KERNEL = String.raw`
import sys, os, io, ast, json, signal, traceback, base64
out = os.fdopen(os.dup(1), "w", encoding="utf-8")
sys.stdout = sys.__stdout__ = io.StringIO()
ns = {"__name__": "__main__", "__builtins__": __builtins__}
count = 0
LIMIT = int(sys.argv[1]) if len(sys.argv) > 1 else 1048576
class Cap(io.StringIO):
    def __init__(self, kind, outputs):
        super().__init__()
        self.kind, self.outputs = kind, outputs
    def write(self, s):
        if s:
            if self.outputs and self.outputs[-1]["kind"] == self.kind:
                self.outputs[-1]["value"] += s
            else:
                self.outputs.append({"kind": self.kind, "value": s})
        return len(s)
# A value that renders itself (a picture, HTML, markdown …) is returned as that, not as its repr: the same
# _repr_*_ methods a notebook kernel asks for, best picture first.
REPRS = (
    ("_repr_png_", "image", "image/png"),
    ("_repr_jpeg_", "image", "image/jpeg"),
    ("_repr_svg_", "rich", "image/svg+xml"),
    ("_repr_html_", "rich", "text/html"),
    ("_repr_markdown_", "rich", "text/markdown"),
    ("_repr_latex_", "rich", "text/latex"),
    ("_repr_json_", "rich", "application/json"),
)
def rich_output(value):
    for attr, kind, mime in REPRS:
        fn = getattr(value, attr, None)
        if not callable(fn):
            continue
        try:
            data = fn()
        except Exception:
            continue
        if data is None:
            continue
        if isinstance(data, (bytes, bytearray)):
            data = base64.b64encode(bytes(data)).decode("ascii")
        elif not isinstance(data, str):
            data = json.dumps(data)
        if data:
            return [{"kind": kind, "mime": mime, "value": data}]
    return None
def run(code):
    outputs = []
    sys.stdout, sys.stderr = Cap("text", outputs), Cap("error", outputs)
    status = "ok"
    try:
        tree = ast.parse(code, "<cell>", "exec")
        last = tree.body[-1] if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        if last is not None:
            tree.body = tree.body[:-1]
        exec(compile(tree, "<cell>", "exec"), ns)
        if last is not None:
            value = eval(compile(ast.Expression(last.value), "<cell>", "eval"), ns)
            if value is not None:
                ns["_"] = value
                outputs.extend(rich_output(value) or [{"kind": "result", "value": repr(value)}])
    except BaseException as e:
        status = "error"
        tb = traceback.format_exception(type(e), e, e.__traceback__)
        tb = [line for line in tb if 'File "<string>"' not in line]
        outputs.append({"kind": "error", "value": "".join(tb)})
        if isinstance(e, SystemExit):
            raise
    finally:
        sys.stdout, sys.stderr = sys.__stdout__, sys.__stderr__
    return status, outputs
signal.signal(signal.SIGINT, signal.default_int_handler)
while True:
    try:
        line = sys.stdin.readline()
    except KeyboardInterrupt:
        continue
    if not line:
        break
    try:
        req = json.loads(line)
    except Exception:
        continue
    count += 1
    try:
        status, outputs = run(req.get("code", ""))
    except SystemExit:
        out.write(json.dumps({"id": req.get("id"), "n": count, "status": "error", "outputs": [{"kind": "error", "value": "SystemExit: the kernel stops"}]}) + "\n")
        out.flush()
        break
    except KeyboardInterrupt:
        status, outputs = "error", [{"kind": "error", "value": "KeyboardInterrupt"}]
    out.write(json.dumps({"id": req.get("id"), "n": count, "status": status, "outputs": outputs}) + "\n")
    out.flush()
`;
export function createPythonKernel({ spawnImpl = spawn, find = which, platform = process.platform, env = process.env } = {}) {
    return {
        async open({ config = {}, host = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
            const python = typeof config.python === 'string' && config.python.trim() ? config.python.trim() : await find(platform === 'win32' ? 'python' : 'python3', env, platform);
            if (!python)
                throw Error('no python3 on this computer: install Python 3 to run notebook cells here');
            let cwd = typeof config.cwd === 'string' && config.cwd.trim() ? config.cwd.trim() : host.cwd ?? os.homedir();
            if (!(await stat(cwd).then(s => s.isDirectory(), () => false))) {
                onLog(`start folder ${cwd} is not a folder here; starting in the home folder`);
                cwd = os.homedir();
            }
            // Nothing the host holds for the platform is handed to code a page or an agent runs.
            const childEnv = { ...env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
            for (const k of Object.keys(childEnv))
                if (/^COMMANDAGI_(API_KEY|TOKEN|CONTROL_URL)$/.test(k))
                    delete childEnv[k];
            const child = spawnImpl(python, ['-u', '-c', KERNEL, String(MAX_OUTPUT)], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            await new Promise((resolve, reject) => {
                child.once('spawn', resolve);
                child.once('error', e => reject(Error(`${python} did not start: ${e.message}`)));
            });
            let exited = null, pending = null, seq = 0, buffer = '';
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', chunk => {
                buffer += chunk;
                let nl;
                while ((nl = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, nl);
                    buffer = buffer.slice(nl + 1);
                    let reply;
                    try {
                        reply = JSON.parse(line);
                    }
                    catch {
                        onLog(`kernel: ${line.slice(0, 300)}`);
                        continue;
                    }
                    if (pending && reply.id === pending.id)
                        pending.resolve(reply);
                }
            });
            child.stderr.on('data', chunk => onLog(`kernel: ${String(chunk).trim().slice(0, 300)}`));
            child.stdin.on('error', e => onLog(`! kernel pipe: ${e.message}`));
            child.once('exit', (code, signal) => {
                exited = `exited${code !== null ? ` · code ${code}` : ` · ${signal}`}`;
                onRecord({ src: 'device', kind: 'state', status: 'exited', ...(code !== null ? { code } : { signal }) });
                onStatus(exited, false);
                pending?.reject(Object.assign(Error(`the kernel ${exited} while the cell ran: its outcome is unknown`), { status: 502 }));
            });
            onRecord({ src: 'device', kind: 'state', status: 'open' });
            onLog(`python kernel (${python}) in ${cwd}`);
            onStatus('open', false);
            return {
                get status() { return exited ?? 'open'; },
                get busy() { return !!pending; },
                async send(record) {
                    const action = validateKernelCommand(record);
                    if (exited)
                        throw Object.assign(Error(`the kernel has ${exited}; nothing was run (restart it)`), { status: 409 });
                    if (pending)
                        throw Object.assign(Error('one cell at a time; the previous cell is still running'), { status: 429 });
                    const id = `c${++seq}`;
                    // Recorded before it is written: the cell as it will run.
                    onRecord({ src: 'operator', kind: 'command', ...action });
                    onStatus('running', true);
                    const done = new Promise((resolve, reject) => { pending = { id, resolve, reject }; });
                    try {
                        await new Promise((resolve, reject) => child.stdin.write(JSON.stringify({ id, code: action.code }) + '\n', e => e ? reject(e) : resolve()));
                    }
                    catch (e) {
                        pending = null;
                        onStatus('open', false);
                        onRecord({ src: 'operator', kind: 'note', text: `cell not written (${e.message}); whether it ran is unknown, not retried` });
                        throw Object.assign(Error(`the cell was not written: ${e.message}; not retried`), { status: 502 });
                    }
                    try {
                        const reply = await done;
                        const outputs = kernelOutputs(reply.outputs), status = reply.status === 'ok' ? 'ok' : 'error';
                        onRecord({ src: 'device', kind: 'reply', ...(action.cell ? { cell: action.cell } : {}), n: reply.n, status, outputs });
                        return { n: reply.n, status, outputs };
                    }
                    catch (e) {
                        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
                        throw e;
                    }
                    finally {
                        pending = null;
                        if (!exited)
                            onStatus('open', false);
                    }
                },
                /** Safing: interrupt the running cell (KeyboardInterrupt). */
                async stop() {
                    if (!exited && pending) {
                        onRecord({ src: 'operator', kind: 'note', text: 'stop: interrupt (SIGINT) sent to the kernel' });
                        child.kill('SIGINT');
                    }
                    return { stopped: true };
                },
                async close() {
                    if (!exited) {
                        child.stdin.end();
                        child.kill('SIGTERM');
                        const gone = new Promise(r => child.once('exit', r));
                        const late = setTimeout(() => child.kill('SIGKILL'), 2000);
                        await gone;
                        clearTimeout(late);
                    }
                }
            };
        }
    };
}
export const { open } = createPythonKernel();
