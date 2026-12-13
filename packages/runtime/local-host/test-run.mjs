/**
 * A MEMBER'S TESTS, RUN BY THE HOST (docs/agent-clis.md § a thread's agent members). A member's own shell is denied in
 * its CLI's edit mode: the CLI asks an approval nobody answers, so a turn cannot run the tests AGENTS.md asks for
 * (measured 2026-10-25). An allowlist of shell commands is no answer: Claude Code matches the rule against the whole
 * command line, so `node --test x && <anything>` passes a `Bash(node --test:*)` rule, and its OS sandbox, the thing
 * that would confine the rest, is not installed on this computer (`bwrap`, `socat`). The host runs the files instead:
 * `node --test` on the test files the turn names, in the worktree it wrote them in, and answers with what they printed.
 * Only a test file runs, and only under the worktree: nothing else of a shell comes with it.
 */
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/** A test file's name: the repository's `*.test.mjs` and its kin (`*.spec.ts`). A journey (`browser_*.mjs`) is not one. */
export const TEST_FILE = /(^|\/)[^/]*\.(test|spec)\.[cm]?[jt]sx?$/;
export const MAX_TEST_FILES = 20;
const MAX_OUTPUT = 200_000;
const refuse = (message, status = 400) => Object.assign(Error(message), { status });

/**
 * The test files a call names, as paths relative to `root`, checked before anything runs: a list of at most
 * {@link MAX_TEST_FILES} names, each a test file (see {@link TEST_FILE}) inside `root` and there now.
 */
export async function testFilesIn(root, files) {
    const list = typeof files === 'string' ? [files] : Array.isArray(files) ? files : null;
    if (!list || list.length === 0) throw refuse('name the test files to run (files: ["tests/workbench/x.test.mjs"])');
    if (list.length > MAX_TEST_FILES) throw refuse(`at most ${MAX_TEST_FILES} test files a call, not ${list.length}`);
    const out = [];
    for (const name of list) {
        if (typeof name !== 'string' || !name.trim() || name.includes('\0')) throw refuse('a test file is a path, relative to your worktree', 400);
        if (path.isAbsolute(name)) throw refuse(`${name}: name a test file relative to your worktree, not an absolute path`, 400);
        const rel = path.relative(root, path.resolve(root, name));
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw refuse(`${name} is outside your worktree ${root}`, 403);
        if (!TEST_FILE.test(rel)) throw refuse(`${name} is not a test file: run a *.test.mjs (or *.spec.ts) file; this tool runs no other command`, 400);
        const st = await stat(path.join(root, rel)).catch(() => null);
        if (!st?.isFile()) throw refuse(`no file ${rel} in your worktree`, 404);
        if (!out.includes(rel)) out.push(rel);
    }
    return out;
}

/**
 * Run `files` (test files of `root`) with the host's own `node --test`, in `root`, and answer what it printed:
 * `{ ok, exitCode, files, ms, output, timedOut }`. A run that outlives `timeoutMs` is killed (an agent's own test that
 * waits on something must not hold the turn). The output is what a person would read in a terminal.
 */
export async function runTestFiles(root, files, { node = process.execPath, timeoutMs = 120_000, env = process.env } = {}) {
    const list = await testFilesIn(root, files);
    const started = Date.now();
    return await new Promise(resolve => {
        const child = spawn(node, ['--test', ...list], { cwd: root, env: { ...env, NODE_TEST_CONTEXT: undefined }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let output = '', timedOut = false;
        const take = chunk => { if (output.length < MAX_OUTPUT) output += String(chunk); };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
        const done = (exitCode, error) => {
            clearTimeout(timer);
            const text = output.slice(0, MAX_OUTPUT) + (error ? `\n${error.message}` : '');
            resolve({ ok: !timedOut && exitCode === 0, exitCode, files: list, ms: Date.now() - started, timedOut, output: text.slice(0, MAX_OUTPUT + 2000) });
        };
        child.on('error', e => done(null, e));
        child.on('close', code => done(code));
    });
}
