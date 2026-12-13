/** Running one program of this computer once, with no shell, and finding one on PATH (the host drivers' one way). */
import { execFile, spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';

/**
 * Run one program once, no shell (`input` goes to its stdin). Resolves { stdout, stderr } (stdout as a Buffer with
 * `binary: true`); rejects with stderr in the message. Nothing retries it. At its timeout the program is killed
 * (SIGKILL: a capture tool blocked on its display or device ignores a polite signal and would stay behind as the
 * host's child).
 */
export function runFile(file, args, { signal, timeout = 15000, binary = false, env, input, quiet = false } = {}) {
    // `quiet`: a program that forks a child which keeps serving (xclip holds the selection) would hold the output pipes
    // open past its own exit; its output is not read, and the promise settles when it exits.
    if (quiet)
        return new Promise((resolve, reject) => {
            const child = spawn(file, args, { signal, timeout, killSignal: 'SIGKILL', windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], ...(env ? { env } : {}) });
            child.on('error', err => reject(Object.assign(Error(`${file}: ${err.message}`), { code: err.code })));
            child.on('exit', (code, sig) => code === 0 ? resolve({ stdout: '', stderr: '' }) : reject(Object.assign(Error(`${file}: ${sig === 'SIGKILL' && !signal?.aborted ? `did not finish in ${timeout} ms and was killed` : `exited ${code ?? sig}`}`), { code })));
            child.stdin.on('error', () => { });
            child.stdin.end(input ?? '');
        });
    return new Promise((resolve, reject) => {
        const child = execFile(file, args, { signal, timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: binary ? 256 << 20 : 1 << 20, encoding: binary ? 'buffer' : 'utf8', ...(env ? { env } : {}) }, (err, stdout, stderr) => err
            ? reject(Object.assign(Error(`${file}: ${err.killed && !signal?.aborted ? `did not finish in ${timeout} ms and was killed` : String(stderr || err.message).trim().slice(0, 300)}`), { code: err.code }))
            : resolve({ stdout: binary ? stdout : String(stdout), stderr: String(stderr) }));
        if (input !== undefined) {
            child.stdin.on('error', () => { });
            child.stdin.end(input);
        }
    });
}

/** The path of an executable on PATH, or null. */
export async function which(name, env = process.env, platform = process.platform) {
    const exts = platform === 'win32' ? ['', ...String(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
    for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean))
        for (const ext of exts) {
            const f = path.join(dir, name + ext);
            if (await access(f, constants.X_OK).then(() => true, () => false))
                return f;
        }
    return null;
}
