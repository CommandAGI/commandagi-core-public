/**
 * The local `fea` kernel (docs/local-platform.md § kernels, docs/formats.md § studies): Gmsh and CalculiX behind the
 * kernel contract, from `deployments/workloads/kernels/fea`. This host runs it on loopback (./kernel-service.mjs),
 * started on first use and stopped with the host. Which one, first found wins:
 *
 *   COMMANDAGI_FEA_URL + COMMANDAGI_FEA_TOKEN   one run elsewhere, used as it is
 *   native                                      `ccx` on the PATH and Python's `gmsh` module: the kernel's main.py
 *                                               runs here with python3. The deck asks for PaStiX, so a `ccx` built
 *                                               without it (Ubuntu's) fails each level and says so
 *   the image                                   `commandagi-fea:<hash of the kernel's files>`, built by
 *                                               `commandagi fea install` (docker build); Docker assigns its loopback
 *                                               port
 *
 * CalculiX and Gmsh are GPL programs that run as their own processes on files; nothing of them is linked here.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { buildImage, createKernelService, kernelTransport, ownEnv } from './kernel-service.mjs';

/** Where the kernel is, relative to an installation's root. */
const SERVICE = path.join('deployments', 'workloads', 'kernels', 'fea');
/** The kernel's folder in an installation (the repo root, core submodule, or staged host tree). */
export const feaKernelDir = root => {
    const nested = path.join(root, 'core', SERVICE);
    return existsSync(nested) ? nested : path.join(root, SERVICE);
};

/** The image's tag: a hash of the kernel's files, so a changed kernel is a new image and never a stale one. */
export function feaImageTag(dir) {
    const h = createHash('sha256');
    for (const f of readdirSync(dir).filter(f => f.endsWith('.py') || f === 'Dockerfile').sort())
        h.update(f).update(readFileSync(path.join(dir, f)));
    return `commandagi-fea:${h.digest('hex').slice(0, 12)}`;
}

/** How this computer can run the kernel: 'native', 'image', or null (with why not). */
export function feaRuntime({ dir, spawnSyncImpl = spawnSync, env = process.env }) {
    if (!existsSync(path.join(dir, 'main.py')))
        return { via: null, reason: `the fea kernel is not in this installation (${dir})` };
    const ok = (cmd, args) => { const r = spawnSyncImpl(cmd, args, { env, stdio: 'ignore', timeout: 20000 }); return r.status === 0; };
    // `ccx -v` prints its version; its exit code is not documented, so only its absence (ENOENT) counts.
    const hasCcx = !spawnSyncImpl('ccx', ['-v'], { env, stdio: 'ignore', timeout: 20000 }).error;
    if (hasCcx && ok('python3', ['-c', 'import gmsh, numpy']))
        return { via: 'native' };
    const tag = feaImageTag(dir);
    if (ok('docker', ['image', 'inspect', tag]))
        return { via: 'image', tag };
    return { via: null, reason: `the local fea kernel is not installed: run \`commandagi fea install\` (it builds ${tag} with docker), install ccx and Python's gmsh, or set COMMANDAGI_FEA_URL + COMMANDAGI_FEA_TOKEN` };
}

/** Build the kernel's image (`commandagi fea install`): its own selfcheck runs in the build. → { tag } or throws. */
export function installFea({ root, spawnImpl = spawn, output = process.stdout } = {}) {
    const dir = feaKernelDir(root);
    return buildImage({ tag: feaImageTag(dir), context: dir, spawnImpl, output });
}

/** A service of createFeaService as a transport of the kernel contract. */
export const feaTransport = (service, fetchImpl) => kernelTransport(service, 'fea', fetchImpl);

/** { describe(), ensure() → { url, token }, stop(), close() }, as the 3D service (./threed.mjs). */
export function createFeaService({ root, env = process.env, dir = feaKernelDir(root), spawnImpl = spawn, spawnSyncImpl = spawnSync, fetchImpl = fetch, startTimeoutMs = 60000, log = () => { }, output } = {}) {
    return createKernelService({
        name: 'fea',
        configured: env.COMMANDAGI_FEA_URL && env.COMMANDAGI_FEA_TOKEN ? { url: env.COMMANDAGI_FEA_URL.replace(/\/$/, ''), token: env.COMMANDAGI_FEA_TOKEN } : null,
        runtime: () => feaRuntime({ dir, spawnSyncImpl, env }),
        native: (port, token) => ({ command: 'python3', args: ['-I', path.join(dir, 'main.py')], cwd: dir, env: { ...ownEnv(env), FEA_TOKEN: token, PORT: String(port), HOST: '127.0.0.1' } }),
        // The solver choice reads the container's memory limit (deployments/workloads/kernels/fea/fea.py, choose_solver):
        // COMMANDAGI_FEA_MEMORY sets it (docker's --memory, e.g. 32g); FEA_THREADS and FEA_MEMORY_GB pass to the kernel.
        image: {
            port: 8094,
            env: token => ({ FEA_TOKEN: token, ...Object.fromEntries(['FEA_THREADS', 'FEA_MEMORY_GB'].filter(k => env[k]).map(k => [k, env[k]])) }),
            options: () => env.COMMANDAGI_FEA_MEMORY ? ['--memory', env.COMMANDAGI_FEA_MEMORY, '--memory-swap', env.COMMANDAGI_FEA_MEMORY] : [],
        },
        spawnImpl, spawnSyncImpl, fetchImpl, startTimeoutMs, log, output,
    });
}
