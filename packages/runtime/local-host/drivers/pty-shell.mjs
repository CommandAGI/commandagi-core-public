/**
 * Host driver `pty-shell`: a terminal on the computer this local host runs on (docs/devices.md § shell, format
 * `shell`). The person's shell runs on a pseudo-terminal, so it behaves as in any terminal: prompts, colours, vim, htop,
 * a REPL, ctrl-c. This is old commandagi's interactive terminal (the VM runtime's `pty_term.py` PtyProcess behind the
 * IDE's xterm, `pty_open` / `pty_input` / `pty_resize` / `pty-v1` bytes), as a channel:
 *
 *   in   { kind: 'command', verb: 'input', data }       typed text (control characters too), recorded before it is written
 *        { kind: 'command', verb: 'resize', cols, rows } the terminal's size (SIGWINCH), recorded
 *   out  onBytes(chunk)                                  everything the terminal says: the page (or ./control.mjs) records it
 *                                                        as the channel's data.bin with a reply { at, n } per chunk
 *        state { status: open | exited, code? }
 *
 * No npm dependency: the pseudo-terminal comes from Python's standard `pty` module (as old commandagi's runtime did),
 * run as a small relay process — ordered input and resize records on stdin, the terminal → stdout. Without
 * python3 (Windows, a bare container) the shell runs on plain pipes and says so: line-at-a-time programs work,
 * full-screen ones do not, and resizing is refused.
 *
 * Authority: holding a standing grant on the unit is enough to type — there is no arming step and no idle lapse
 * (docs/devices.md § shell). The grant is checked by the host on every input, not here: ../control.mjs for an agent
 * or a relayed caller, ../devices.mjs for the person at the page (the catalog row's `grant: 'send'`); every input is
 * recorded, with the principal that typed it (`by`), before it is written. Inputs go one at a time and at most
 * PER_MINUTE a minute (a bound, never a queue). stop() is the safing action: it interrupts what runs (ctrl-c). Nothing
 * is retried; a write that fails is recorded as unknown. The spawner is injectable so tests control what runs.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { validateShellCommand } from '../../../domain/world/protocols/shell.js';
import { which } from './exec.mjs';
/** The pty relay (Python standard library only): argv shell, cwd, cols, rows. Exits with the shell's code. */
export const PTY_RELAY = String.raw`
import os, sys, pty, select, signal, struct, fcntl, termios, json
shell, cwd, cols, rows = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except OSError:
        pass
    env = dict(os.environ)
    env["TERM"] = env.get("TERM") if env.get("TERM") not in (None, "", "dumb") else "xterm-256color"
    env["COLUMNS"], env["LINES"] = str(cols), str(rows)
    env.pop("PWD", None)
    name = os.path.basename(shell)
    argv = [shell, "-il"] if name in ("bash", "zsh", "ksh") else [shell, "-i"]
    try:
        os.execvpe(argv[0], argv, env)
    except OSError:
        os._exit(127)
def winsize(r, c):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except OSError:
        pass
winsize(rows, cols)
def write_all(target, data):
    while data:
        try:
            n = os.write(target, data)
        except InterruptedError:
            continue
        data = data[n:]
watch, pending = [fd, 0], b""
while True:
    try:
        ready, _, _ = select.select(watch, [], [])
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        write_all(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            watch.remove(0)
            os.kill(pid, signal.SIGHUP)
        pending += data
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            m = json.loads(line)
            if m["verb"] == "resize":
                winsize(int(m["rows"]), int(m["cols"]))
            else:
                try:
                    write_all(fd, m["data"].encode("utf-8"))
                except OSError:
                    pass
try:
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
except ChildProcessError:
    code = 0
sys.exit(code if code >= 0 else 128 - code)
`;
/** The person's shell: config, else $SHELL, else what the platform has. */
export function defaultShell(env = process.env, platform = process.platform) {
    if (platform === 'win32')
        return env.COMSPEC && /powershell|pwsh/i.test(env.COMSPEC) ? env.COMSPEC : 'powershell.exe';
    return env.SHELL || '/bin/sh';
}
const COALESCE_MS = 16;
/** At most this many inputs a minute (a pasted file arrives in MAX_INPUT-sized parts). */
export const PER_MINUTE = 1200;
/**
 * An optional pseudo-terminal module, used when one is installed (nothing is built for it here): node-pty — on Windows
 * that is ConPTY, the console's own pseudo-terminal — or a prebuilt fork of it. → { module, name } or null.
 */
export const PTY_MODULES = ['node-pty', '@homebridge/node-pty-prebuilt-multiarch', '@lydell/node-pty'];
export async function loadPtyModule(importer = name => import(name)) {
    for (const name of PTY_MODULES)
        try {
            const m = await importer(name), mod = m?.spawn ? m : m?.default;
            if (typeof mod?.spawn === 'function')
                return { module: mod, name };
        }
        catch { /* not installed, or its native part does not load here */ }
    return null;
}
export function createPtyShell({ spawnImpl = spawn, find = which, platform = process.platform, env = process.env, now = Date.now, loadPty = loadPtyModule } = {}) {
    /**
     * The shell on the best terminal this computer has: Python's pty relay on Linux and macOS (standard library, nothing
     * installed); node-pty when it is installed (on Windows: ConPTY; elsewhere when there is no python3); else plain
     * pipes, which say so. → { kind, write(data), resize(cols, rows) | null, close() }
     */
    async function startTerminal({ shell, cwd, cols, rows, env: childEnv, out, exit, onLog }) {
        const python = platform === 'win32' ? null : await find('python3', env, platform);
        const pty = python ? null : await loadPty();
        if (pty) {
            // As the python relay does: a login shell for bash, zsh and ksh, an interactive one otherwise (Windows shells take none).
            const argv = platform === 'win32' ? [] : ['bash', 'zsh', 'ksh'].includes(path.basename(shell)) ? ['-il'] : ['-i'];
            let p;
            try {
                p = pty.module.spawn(shell, argv, { name: 'xterm-256color', cols, rows, cwd, env: { ...childEnv, TERM: 'xterm-256color' }, ...(platform === 'win32' ? { useConpty: true } : {}) });
            }
            catch (e) {
                throw Error(`${shell} did not start on ${pty.name}: ${e.message}`);
            }
            p.onData(data => out(Buffer.from(data, 'utf8')));
            p.onExit(({ exitCode, signal }) => exit(exitCode ?? null, signal ? `signal ${signal}` : null));
            let gone = null;
            const done = new Promise(r => { gone = r; });
            p.onExit(() => gone());
            return {
                kind: platform === 'win32' ? `pseudo-console (ConPTY, ${pty.name})` : `pseudo-terminal (${pty.name})`,
                write: async data => { p.write(data); },
                resize: async (c, r) => { p.resize(c, r); },
                async close() { try {
                    p.kill();
                }
                catch { /* already gone */ } const late = setTimeout(() => { try {
                    p.kill(platform === 'win32' ? undefined : 'SIGKILL');
                }
                catch { /* gone */ } }, 2000); await done; clearTimeout(late); }
            };
        }
        const child = python
            ? spawnImpl(python, ['-c', PTY_RELAY, shell, cwd, String(cols), String(rows)], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
            : spawnImpl(shell, platform === 'win32' ? ['-NoLogo', '-NoProfile'] : ['-i'], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        await new Promise((resolve, reject) => {
            child.once('spawn', resolve);
            child.once('error', e => reject(Error(`${python ?? shell} did not start: ${e.message}`)));
        });
        child.stdout.on('data', out);
        // The pty relay writes its own failures to stderr; on plain pipes stderr is the shell's too.
        child.stderr.on('data', python ? chunk => onLog(`pty: ${String(chunk).trim().slice(0, 300)}`) : out);
        child.once('exit', (code, signal) => exit(code, signal));
        for (const st of [child.stdin])
            st?.on('error', e => onLog(`! terminal pipe: ${e.message}`));
        const write = (stream, data) => new Promise((resolve, reject) => stream.write(data, e => e ? reject(e) : resolve()));
        return {
            kind: python ? 'pseudo-terminal (python3 pty)' : `plain pipes: no terminal device (${platform === 'win32' ? 'install node-pty for ConPTY' : 'install python3 for a real terminal'})`,
            write: data => write(child.stdin, python ? JSON.stringify({ verb: 'input', data }) + '\n' : data),
            resize: python ? (c, r) => write(child.stdin, JSON.stringify({ verb: 'resize', cols: c, rows: r }) + '\n') : null,
            async close() {
                child.stdin.end();
                child.kill('SIGTERM');
                const gone = new Promise(r => child.once('exit', r));
                const late = setTimeout(() => child.kill('SIGKILL'), 2000);
                await gone;
                clearTimeout(late);
            }
        };
    }
    return {
        async open({ unit, config = {}, host = {}, onRecord, onLog = () => { }, onStatus = () => { }, onBytes = () => { } }) {
            const shell = typeof config.shell === 'string' && config.shell.trim() ? config.shell.trim() : defaultShell(env, platform);
            let cwd = typeof config.cwd === 'string' && config.cwd.trim() ? config.cwd.trim() : host.cwd ?? os.homedir();
            if (!(await stat(cwd).then(s => s.isDirectory(), () => false))) {
                onLog(`start folder ${cwd} is not a folder here; starting in the home folder`);
                cwd = os.homedir();
            }
            const cols = Number.isInteger(config.cols) ? config.cols : 80, rows = Number.isInteger(config.rows) ? config.rows : 24;
            validateShellCommand({ verb: 'resize', cols, rows });
            const childEnv = { ...env, COMMANDAGI_TERMINAL: '1' };
            // Nothing the host holds in its own environment for the platform is handed to a shell the page or an agent drives.
            for (const k of Object.keys(childEnv))
                if (/^COMMANDAGI_(API_KEY|TOKEN|CONTROL_URL)$/.test(k))
                    delete childEnv[k];
            let exited = null, pending = [], timer = null, busy = false;
            const recent = [];
            const flush = () => {
                timer = null;
                if (!pending.length)
                    return;
                const chunk = Buffer.concat(pending);
                pending = [];
                onBytes(chunk);
            };
            const out = chunk => { pending.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); timer ??= setTimeout(flush, COALESCE_MS); };
            const exit = (code, signal) => {
                if (exited)
                    return;
                clearTimeout(timer);
                flush();
                exited = `exited${code !== null && code !== undefined ? ` · code ${code}` : ` · ${signal}`}`;
                onRecord({ src: 'device', kind: 'state', status: 'exited', ...(code !== null && code !== undefined ? { code } : { signal }) });
                onStatus(exited, false);
            };
            const term = await startTerminal({ shell, cwd, cols, rows, env: childEnv, out, exit, onLog });
            const terminal = term.kind;
            onRecord({ src: 'device', kind: 'state', status: 'open' });
            onLog(`${path.basename(shell)} in ${cwd} · ${terminal}`);
            onStatus('open', false);
            return {
                get status() { return exited ?? 'open'; },
                get busy() { return busy; },
                terminal,
                async send(record) {
                    if (record?.verb === 'observe') return { status: 'observed', state: exited ? 'exited' : 'open' };
                    const action = validateShellCommand(record);
                    if (exited)
                        throw Object.assign(Error(`the shell has ${exited}; nothing was sent`), { status: 409 });
                    if (action.verb === 'resize') {
                        // A size is not input: it runs nothing; it is still recorded before it applies.
                        if (!term.resize)
                            throw Object.assign(Error('this terminal runs on plain pipes (no pseudo-terminal here): it has no size to change'), { status: 422 });
                        onRecord({ src: 'operator', kind: 'command', ...action });
                        await term.resize(action.cols, action.rows);
                        return { status: 'resized' };
                    }
                    if (busy)
                        throw Object.assign(Error('one input at a time; the previous one is still being written'), { status: 429 });
                    const t = now();
                    while (recent.length && recent[0] <= t - 60000)
                        recent.shift();
                    if (recent.length >= PER_MINUTE)
                        throw Object.assign(Error(`at most ${PER_MINUTE} inputs a minute; not sent`), { status: 429 });
                    recent.push(t);
                    busy = true;
                    try {
                        onRecord({ src: 'operator', kind: 'command', ...action });
                        try {
                            await term.write(action.data);
                        }
                        catch (e) {
                            onRecord({ src: 'operator', kind: 'note', text: `input failed (${e.message}); what reached the shell is unknown, not retried` });
                            throw Object.assign(Error(`input failed: ${e.message}; not retried`), { status: 502 });
                        }
                        return { status: 'sent' };
                    }
                    finally {
                        busy = false;
                    }
                },
                /** Safing: interrupt what runs (ctrl-c). */
                async stop() {
                    if (!exited) {
                        onRecord({ src: 'operator', kind: 'note', text: 'stop: interrupt (ctrl-c) sent to the terminal' });
                        await term.write('\u0003').catch(e => onLog(`! interrupt not written: ${e.message}`));
                    }
                    return { stopped: true };
                },
                async close() {
                    clearTimeout(timer);
                    flush();
                    if (!exited)
                        await term.close();
                }
            };
        }
    };
}
export const { open } = createPtyShell();
