import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { validateVersionInfo } from '../../domain/world/version.js';
/**
 * What this host is running, read once at start (a `git pull` without a restart does not change what is running).
 * A packaged desktop app carries packages/runtime/local-host/build.json (written by
 * deployments/clients/electron-desktop-app/scripts/stage-workbench.mjs). A checkout has
 * packages/appkit/workbench/package.json and its git HEAD.
 * `source`: 'checkout' (a git working tree: update with git pull) | 'bundle' (a packaged copy).
 */
export async function runningVersion(root) {
    const stamped = await readFile(path.join(root, 'packages', 'runtime', 'local-host', 'build.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (stamped)
        return { ...validateVersionInfo(stamped), source: 'bundle' };
    const pkg = JSON.parse(await readFile(path.join(root, 'packages', 'appkit', 'workbench', 'package.json'), 'utf8'));
    const checkout = await stat(path.join(root, '.git')).then(() => true, () => false);
    const commit = checkout ? await new Promise(resolve => execFile('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, timeout: 3000 }, (e, out) => resolve(e ? null : out.trim() || null))) : null;
    return { ...validateVersionInfo({ version: pkg.version, commit }), source: checkout ? 'checkout' : 'bundle' };
}
/**
 * What `commandagi --version` prints: the version of the package this command came from (npm `@commandagi/host`: its
 * build.json's `package`; a checkout: deployments/clients/host/package.json), with the commit. It needs no account.
 */
export async function cliVersion(root) {
    const running = await runningVersion(root);
    const stamped = await readFile(path.join(root, 'packages', 'runtime', 'local-host', 'build.json'), 'utf8').then(JSON.parse).catch(() => null);
    const host = await readFile(path.join(root, 'deployments', 'clients', 'host', 'package.json'), 'utf8').then(JSON.parse).catch(() => null);
    const version = typeof stamped?.package === 'string' ? stamped.package : host?.version ?? running.version;
    return `commandagi ${version}${running.commit ? ` (${running.commit})` : ''}${running.source === 'checkout' ? ', a checkout' : ''}`;
}
