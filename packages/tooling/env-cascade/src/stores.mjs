/**
 * The two stores' CLIs, run without a shell: wrangler (a Worker's secrets) and gh (a GitHub environment's or
 * repository's secrets). Names only ever come back from them; a value goes in on stdin or in a 0600 file.
 *
 * Credentials come from the routing's cascade FILES when the routing names them (`cloudflare.token`, `github.token`:
 * [file, key]), so a copied checkout works with no `wrangler login` or `gh auth login`; an exported variable still
 * wins, for CI. A routing that names none leaves the CLIs to their own sign-in.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from './cascade.mjs';

/** One key of one env file under `root` ("" when the file or the key is absent). */
export function fromFile(root, file, key) {
    const p = join(root, file);
    if (!existsSync(p)) return '';
    return parseEnv(readFileSync(p, 'utf8')).find(([k]) => k === key)?.[1] ?? '';
}

/**
 * Put the routing's credentials into process.env for the child CLIs. → { cf, gh }: whether each leg has what it needs
 * (true when the routing names no credential: the CLI's own sign-in is used).
 */
export function credentials(cascade) {
    const r = cascade.routing, root = cascade.root();
    const read = (spec) => (Array.isArray(spec) ? fromFile(root, spec[0], spec[1]) : spec ?? '');
    const cf = r.cloudflare ?? {};
    if (cf.token) process.env.CLOUDFLARE_API_TOKEN ||= read(cf.token);
    if (cf.account) process.env.CLOUDFLARE_ACCOUNT_ID ||= read(cf.account);
    if (r.github?.token) process.env.GH_TOKEN ||= process.env.GITHUB_TOKEN || read(r.github.token);
    return {
        cf: (!cf.token || !!process.env.CLOUDFLARE_API_TOKEN) && (!cf.account || !!process.env.CLOUDFLARE_ACCOUNT_ID),
        gh: !r.github?.token || !!process.env.GH_TOKEN,
    };
}

function hasPnpm() {
    try {
        execFileSync('pnpm', ['--version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/**
 * Run wrangler in a worker's folder. `routing.wrangler`: 'pnpm' runs `pnpm --dir <dir> exec wrangler` (the folder's own
 * binary without pnpm); otherwise the folder's own binary, else `npx wrangler`. `capture` returns stdout (names only).
 */
export function wrangler(cascade, worker, args, { input, capture = false } = {}) {
    const dir = join(cascade.repo, cascade.workers[worker].dir);
    const bin = join(dir, 'node_modules/.bin/wrangler');
    const stdio = [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'];
    const opts = { stdio, input, encoding: 'utf8' };
    if (cascade.routing.wrangler === 'pnpm' && hasPnpm()) return execFileSync('pnpm', ['--dir', dir, 'exec', 'wrangler', ...args], opts);
    if (existsSync(bin)) return execFileSync(bin, args, { ...opts, cwd: dir });
    return execFileSync('npx', ['wrangler', ...args], { ...opts, cwd: dir });
}

/** The names of the secrets a worker's script holds now. */
export function workerSecrets(cascade, worker, env) {
    const out = wrangler(cascade, worker, [...cascade.wranglerArgs(worker, env, ['secret', 'list']), '--format', 'json'], { capture: true });
    const i = out.indexOf('[');
    if (i < 0) throw new Error(`could not read the secret list of ${cascade.workers[worker].envs[env].script}`);
    return JSON.parse(out.slice(i, out.lastIndexOf(']') + 1)).map((s) => s.name);
}

/** gh's `--env <name>` for a GitHub store (none: the repository's own secrets). */
export const ghScope = (ghEnv) => (ghEnv ? ['--env', ghEnv] : []);

/** Run gh in the calling repository (its origin is the repository whose secrets these are). */
export function gh(cascade, args, { input, capture = false } = {}) {
    return execFileSync('gh', args, { cwd: cascade.repo, input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'] });
}

/** The names of the secrets a GitHub environment (or, with null, the repository) holds now. */
export const ghSecrets = (cascade, ghEnv) => JSON.parse(gh(cascade, ['secret', 'list', ...ghScope(ghEnv), '--json', 'name'], { capture: true })).map((s) => s.name);
