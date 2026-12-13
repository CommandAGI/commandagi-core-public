/**
 * A TASK'S WORKTREE COMES READY TO TEST (docs/agent-clis.md § a thread's agent members). A fresh `git worktree add`
 * has no node_modules, empty submodule folders and no Node 22 on the member's path; the member then spends its first
 * turns on setup or cannot verify (2026-10-24: three tasks blocked this way). Made before the member's first turn,
 * from what the main checkout already holds, offline:
 *
 *   submodules  each submodule the main checkout has cloned: a local clone of its git folder under .git/modules at the
 *               commit the worktree pins. Nothing is written to the shared .git/config.
 *   modules     every node_modules folder of the main checkout as a hardlinked copy (same filesystem; else a plain
 *               copy), when the worktree's pnpm-lock.yaml is the main checkout's; else `pnpm install --frozen-lockfile
 *               --offline` from the store. pnpm's own links are relative, so a copy is self-contained.
 *   threed      `pnpm commandagi threed install`: the 3D service's node_modules, which the bundle's page 3D kernel needs.
 *   bundle      `pnpm workbench:bundle`: the shared bundle cache copies a kept bundle in (docs/agent-clis.md § a task
 *               worktree's bundle and 3D service); on a miss it builds one (at most two minutes).
 *   node        the folders of CI's Node 22 and of the newest Node 24, when this machine has them.
 *
 * Every step is best effort: a step that fails is reported in `notes`, never thrown, and the member still starts.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
const exists = p => access(p).then(() => true, () => false);
const sh = (cmd, args, opts = {}) => run(cmd, args, { maxBuffer: 1 << 26, ...opts });
const byVersion = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/** node_modules folders under `top` (not inside another), as repo-relative paths. */
async function moduleFolders(top, rel = '', depth = 0) {
    if (depth > 6) return [];
    const found = [];
    for (const e of await readdir(path.join(top, rel), { withFileTypes: true }).catch(() => [])) {
        if (e.name === '.git' || e.name === 'dist' || !e.isDirectory()) continue;
        const r = path.join(rel, e.name);
        if (e.name === 'node_modules') found.push(r);
        else found.push(...await moduleFolders(top, r, depth + 1));
    }
    return found;
}

/** This process's Node when it is of a major, else the newest installed under `home`'s nvm: { 22: { bin, version }, 24: … }; a major not installed is absent. */
export async function nodeVersions(home = os.homedir()) {
    const dir = path.join(home, '.nvm/versions/node');
    const names = await readdir(dir).catch(() => []);
    const out = {};
    for (const major of [22, 24]) {
        if (process.versions.node.startsWith(`${major}.`)) { out[major] = { bin: path.dirname(process.execPath), version: process.version }; continue; }
        const v = names.filter(n => n.startsWith(`v${major}.`)).sort(byVersion).at(-1);
        if (v) out[major] = { bin: path.join(dir, v, 'bin'), version: v };
    }
    return out;
}

export async function readyWorktree(top, dir, { home = os.homedir(), pnpm = 'pnpm' } = {}) {
    const notes = [];
    const t0 = Date.now();
    // Submodules first: a node_modules copied into a submodule's folder would make it a folder a clone refuses.
    const submodules = [];
    const listed = await sh('git', ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { cwd: dir }).then(r => r.stdout, () => '');
    const common = await sh('git', ['rev-parse', '--git-common-dir'], { cwd: dir }).then(r => path.resolve(dir, r.stdout.trim()), () => null);
    for (const line of listed.split('\n')) {
        const sub = line.split(' ')[1];
        if (!sub || sub.startsWith('/') || sub.includes('..')) continue;
        try {
            const link = /^160000 commit ([0-9a-f]+)/.exec((await sh('git', ['ls-tree', 'HEAD', '--', sub], { cwd: dir })).stdout)?.[1];
            const modDir = common && path.join(common, 'modules', sub);
            if (!link || !modDir || !await exists(path.join(modDir, 'HEAD'))) continue;
            if ((await readdir(path.join(dir, sub)).catch(() => ['x'])).length) continue;
            await sh('git', ['cat-file', '-e', `${link}^{commit}`], { cwd: modDir });
            const url = (await sh('git', ['config', '-f', '.gitmodules', `submodule.${sub}.url`], { cwd: dir })).stdout.trim();
            await sh('git', ['clone', '-q', '--no-checkout', modDir, path.join(dir, sub)]);
            await sh('git', ['remote', 'set-url', 'origin', url], { cwd: path.join(dir, sub) });
            await sh('git', ['checkout', '-q', '--detach', link], { cwd: path.join(dir, sub) });
            submodules.push(sub);
        } catch (e) { notes.push(`${sub}: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`); }
    }

    const same = (await readFile(path.join(top, 'pnpm-lock.yaml'), 'utf8').catch(() => null)) === (await readFile(path.join(dir, 'pnpm-lock.yaml'), 'utf8').catch(() => 'x'));
    let modules = 'none';
    try {
        const folders = await moduleFolders(top);
        const root = path.join(top, 'node_modules');
        if (!folders.length || !await exists(root)) notes.push('the main checkout has no node_modules');
        else if (same) {
            for (const f of folders) {
                if (!await exists(path.join(dir, path.dirname(f)))) continue;
                await sh('cp', ['-al', '--no-target-directory', path.join(top, f), path.join(dir, f)]).catch(() => sh('cp', ['-a', '--no-target-directory', path.join(top, f), path.join(dir, f)]));
            }
            modules = 'copied';
        } else {
            await sh(pnpm, ['install', '--frozen-lockfile', '--offline'], { cwd: dir, timeout: 600_000 });
            modules = 'installed';
        }
    } catch (e) { notes.push(`node_modules: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`); }

    // Before the bundle: its page 3D kernel is built from the service's node_modules.
    await sh(pnpm, ['commandagi', 'threed', 'install'], { cwd: dir, timeout: 180_000 }).catch(e => notes.push(`threed: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`));
    // The shared bundle cache (scripts/workbench/bundle.mjs) copies a kept bundle in; on a miss it builds one, so the wait is bounded.
    const bundle = await sh(pnpm, ['workbench:bundle'], { cwd: dir, timeout: 120_000 }).then(() => true, e => { notes.push(`bundle: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`); return false; });
    return { modules, submodules, bundle, node: await nodeVersions(home), notes, ms: Date.now() - t0 };
}

/** The lines the member's context carries about what is ready. */
export function readyLines(r) {
    if (!r) return null;
    const bins = Object.entries(r.node).map(([m, n]) => `Node ${m}: ${n.bin}/node (${n.version})`);
    return [
        `Your worktree is ready to test: ${r.modules === 'none' ? 'no node_modules (install failed)' : 'node_modules in place'}${r.submodules.length ? `, submodules checked out at their pinned commits (${r.submodules.join(', ')})` : ''}.`,
        bins.length ? `Run the tests you touch on CI's Node 22 and on Node 24 where installed, with that folder first on PATH — ${bins.join('; ')}.` : null,
    ].filter(Boolean).join('\n');
}
