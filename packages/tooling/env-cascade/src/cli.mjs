/**
 * commandagi-secrets: push, drift and rename over the calling repository's env cascade (README.md).
 *
 *   commandagi-secrets push [<store>] <env> [--apply] [--prune] [--withdraw NAME,…]   dry run unless --apply
 *   commandagi-secrets drift [<env>] [--allow-unpushed] [--withdrawing NAME,…] [--json]
 *   commandagi-secrets rename <map file> [--root <dir>] [--apply | --names]           dry run unless --apply
 *
 * `--routing <file>` names the routing file; without it the nearest `secrets.routing.mjs` from this folder up is read.
 * A store is a worker the routing names, or `gh`; with one name only, it is the env of the routing's `store`.
 * Values are never printed: only names.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCascade } from './cascade.mjs';
import { push } from './push.mjs';
import { drift } from './drift.mjs';
import { renameMain } from './rename.mjs';

export const ROUTING_FILE = 'secrets.routing.mjs';

/** The routing file at `file`, or the nearest `secrets.routing.mjs` from `from` up. → its path, or null. */
export function findRouting(from, file = null) {
    if (file) return resolve(from, file);
    for (let dir = resolve(from); ; dir = dirname(dir)) {
        if (existsSync(join(dir, ROUTING_FILE))) return join(dir, ROUTING_FILE);
        if (dirname(dir) === dir) return null;
    }
}

/** A routing file → the engine over it. Its `repo` defaults to the routing file's folder. */
export async function loadCascade(file) {
    const routing = (await import(pathToFileURL(file).href)).default;
    return createCascade(routing, { repo: resolve(dirname(file), routing.repo ?? '.') });
}

const list = (argv, flag) => {
    const at = argv.indexOf(flag);
    return at < 0 ? [] : (argv[at + 1] ?? '').split(',').map((n) => n.trim()).filter(Boolean);
};

export async function main(argv, { cwd = process.cwd() } = {}) {
    const [command, ...rest] = argv;
    const at = rest.indexOf('--routing');
    const file = findRouting(cwd, at < 0 ? null : rest[at + 1]);
    const args = at < 0 ? rest : rest.filter((_, i) => i !== at && i !== at + 1);
    const usage = 'usage: commandagi-secrets push [<store>] <env> [--apply] [--prune] [--withdraw NAME,…]\n' +
        '       commandagi-secrets drift [<env>] [--allow-unpushed] [--withdrawing NAME,…] [--json]\n' +
        '       commandagi-secrets rename <map file> [--root <dir>] [--apply | --names]\n' +
        `       [--routing <file>] (default: the nearest ${ROUTING_FILE})`;
    if (!['push', 'drift', 'rename'].includes(command)) {
        console.error(usage);
        return 2;
    }
    if (!file || !existsSync(file)) {
        console.error(`no routing file: ${file ?? `no ${ROUTING_FILE} in ${cwd} or above`}`);
        return 2;
    }
    const cascade = await loadCascade(file);
    const positional = args.filter((a, i) => !a.startsWith('--') && !['--withdraw', '--withdrawing', '--root'].includes(args[i - 1]));
    if (command === 'rename') return renameMain(args, { root: cascade.root(), examples: cascade.routing.rename?.examples ?? true, usage });
    if (command === 'drift') {
        const { code } = drift(cascade, { only: positional[0] ?? null, allowUnpushed: args.includes('--allow-unpushed'), withdrawing: list(args, '--withdrawing'), json: args.includes('--json') });
        return code;
    }
    const [store, env] = positional.length === 1 ? [cascade.routing.store, positional[0]] : positional;
    const known = store === 'gh' ? !!cascade.github && Object.hasOwn(cascade.ghEnvs, env) : Object.hasOwn(cascade.workers, store ?? '') && (env === 'local' || Object.hasOwn(cascade.workers[store].envs, env ?? ''));
    if (!known) {
        console.error(`${usage}\nstores: ${[...Object.keys(cascade.workers), ...(cascade.github ? ['gh'] : [])].join(', ')}`);
        return 2;
    }
    return push(cascade, { worker: store, env, apply: args.includes('--apply'), prune: args.includes('--prune'), withdraw: list(args, '--withdraw') });
}
