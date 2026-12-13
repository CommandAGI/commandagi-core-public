/**
 * The env cascade's engine: which env file feeds which secret store, read from a ROUTING object that the calling
 * repository writes (its routing file, README.md § the routing file). One engine serves the push (./push.mjs) and the
 * drift check (./drift.mjs), so the two never disagree about what a store should hold. It reads files and the calling
 * repository's code; it never runs a CLI and never prints a value.
 *
 * A store is a Cloudflare Worker per env (`workers`) or a GitHub environment, or a repository's own secrets
 * (`github`). What a store receives is `storeFor`: the env files resolved, each service account's lines
 * `SVC__<SERVICE>__<ACCOUNT>__<FIELD>` folded into one binding per account (../../../domain/world/services.js), the
 * groups folded, and, for a Worker that `declares`, only the names its `Env` interface names.
 *
 * Parsing: blank and `#` lines skipped; an inline ` # …` comment stripped; one pair of surrounding quotes belongs to the
 * shell; an EMPTY value is a declared placeholder (it unsets what a lower file set, is never pushed, and `secret bulk`
 * only upserts, so a live value stays).
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, isAbsolute, resolve as resolvePath } from 'node:path';
import { parseDelimited } from '../../../domain/world/table.js';
import { accountsFrom, bindingName, bindingValue, declaredAccounts, parseSecretName } from '../../../domain/world/services.js';

/** Cloudflare's limit on a worker's text bindings: plain vars plus secrets (API error 10055), and on one secret's size. */
export const TEXT_BINDING_LIMIT = 128;
export const SECRET_BYTES = 5120;

/** One env file's text → [[key, value]] in order (value "" = a declared placeholder). `export NAME=` reads as NAME. */
export function parseEnv(text) {
    const out = [];
    for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const eq = t.indexOf('=');
        if (eq < 0) continue;
        const key = t.slice(0, eq).trim().replace(/^export\s+/, '');
        if (!key) continue;
        const raw = t.slice(eq + 1);
        // The files are also sourced by shells: one pair of surrounding quotes belongs to the shell, never to the value.
        const quoted = raw.trim().match(/^(['"])(.*)\1(?:\s+#.*)?$/);
        out.push([key, quoted ? quoted[2] : raw.replace(/\s+#.*$/, '').trim()]);
    }
    return out;
}

/**
 * The cascade files at `root`: a `.env` or `.env.<…>` file, or the `.keys/` folder. A `*.example` file is a name list,
 * not a value. None means this checkout holds no secret values, so a push from it would upload nothing.
 */
export function cascadeFiles(root) {
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true })
        .map((e) => e.name)
        .filter((name) => (name.startsWith('.env') && !name.endsWith('.example')) || name === '.keys')
        .sort();
}

/** Merge env files under `root`, lowest first: { values (non-empty only), declared (named at all), seen (files that exist) }. */
export function resolveTiers(root, files) {
    const values = {};
    const declared = new Set();
    const seen = [];
    for (const rel of files) {
        const p = join(root, rel);
        if (!existsSync(p)) continue;
        seen.push(rel);
        for (const [key, val] of parseEnv(readFileSync(p, 'utf8'))) {
            declared.add(key);
            if (val === '') delete values[key];
            else values[key] = val;
        }
    }
    return { values, declared, seen };
}

/**
 * The text bindings a worker's `Env` interface declares: every `NAME: string` / `NAME?: string` member (`names`), and
 * every template-literal index signature (`` [seat: `PREFIX_${string}`] ``) as a pattern. Other members (D1, R2, Durable
 * Objects …) are not text bindings and are ignored.
 */
export function declaredBindings(source) {
    const names = new Set([...source.matchAll(/^\s+([A-Z][A-Z0-9_]*)\??:\s*string\b/gm)].map((m) => m[1]));
    const patterns = [...source.matchAll(/^\s+\[\w+:\s*`([A-Z0-9_]*)\$\{string\}([A-Z0-9_]*)`\]/gm)].map((m) => new RegExp(`^${m[1]}[A-Z0-9_]+${m[2]}$`));
    return { names, patterns };
}

/**
 * The service accounts that `values` (a resolved cascade) holds, with the registry's attributes.
 * → { services: { <service>: Account[] }, problems } (a problem names what the registry lacks or says wrongly, never a value).
 */
export function serviceAccounts(values, registryText = '') {
    const { declared, problems } = declaredAccounts(parseDelimited(registryText).rows);
    const found = accountsFrom(values, declared);
    return { services: found.services, problems: [...problems, ...found.problems] };
}

const abs = (base, p) => (isAbsolute(p) ? p : resolvePath(base, p));

/**
 * The engine over one routing object (README.md § the routing file). → { routing, repo, root(), tiersFor, resolve,
 * storeFor, wranglerArgs, wranglerVars, targets, readRegistry, serviceAccounts, workers, github }.
 *
 *   repo        the calling repository's folder: Worker dirs, `declares` and the registry are read relative to it
 *   root        where the env files are (relative to `repo`; default `repo`), unless `rootEnv` names a variable that is set
 *   registry    the service accounts' registry (CSV), relative to `repo`
 *   base        the shared files of every worker with `sharedBase` (default ['.env'])
 *   workers     { <name>: { dir, config?, localFile?, sharedBase?, keys?, declares?, groups?, take?, files?, required?,
 *                 target?, envs: { <env>: { script, env?, takeFrom? } } } }
 *   github      { envs: { <env>: <environment name, or null for the repository's own secrets> }, takes?, files?,
 *                 auditRepository? }
 *   keys        (root, env) → { entries: [[name, value, file]], label } for workers with `keys: true`
 */
export function createCascade(routing, { repo = routing.repo } = {}) {
    if (!repo) throw new Error('the routing names no repository folder (`repo`)');
    const workers = routing.workers ?? {};
    const github = routing.github ?? null;
    const ghEnvs = github?.envs ?? {};
    const base = routing.base ?? ['.env'];
    const root = () => (routing.rootEnv && process.env[routing.rootEnv]) || abs(repo, routing.root ?? '.');
    const readRegistry = () => {
        if (!routing.registry) return '';
        const p = abs(repo, routing.registry);
        return existsSync(p) ? readFileSync(p, 'utf8') : '';
    };

    /** The env files for (store, env), lowest first. `local` resolves as dev with .env.<worker>.local on top. */
    function tiersFor(worker, env) {
        if (worker === 'gh') {
            if (!github || !Object.hasOwn(ghEnvs, env)) throw new Error(`gh has no env ${env} (${Object.keys(ghEnvs).join(', ')})`);
            return github.files?.[env] ?? [`.env.gh.${env}`];
        }
        const w = workers[worker];
        if (!w) throw new Error(`unknown worker ${worker} (${Object.keys(workers).join(', ')})`);
        if (env !== 'local' && !Object.hasOwn(w.envs, env)) throw new Error(`${worker} has no env ${env}`);
        if (w.files) {
            if (!Object.hasOwn(w.files, env)) throw new Error(`${worker} has no files for env ${env}`);
            return w.files[env];
        }
        const shared = w.sharedBase ? base : [];
        return env === 'local'
            ? [...shared, `.env.${worker}`, `.env.${worker}.dev`, `.env.${worker}.local`]
            : [...shared, `.env.${worker}`, `.env.${worker}.${env}`];
    }

    /**
     * A GitHub store: what its files name, plus the keys `github.takes` takes from a worker for the same env. Its own
     * file naming a taken key is refused, as a key in an env file is: two copies drift.
     */
    function resolveGh(rootDir, env, own) {
        const take = github.takes?.[env];
        if (!take) return own;
        const src = resolve(rootDir, take.worker, env);
        const values = {}, declared = new Set();
        for (const k of take.keys) {
            if (own.declared.has(k)) throw new Error(`${k} is taken from ${take.worker}/${env}: no line for it in ${tiersFor('gh', env).join(', ')} (a copy would drift)`);
            declared.add(k);
            if (Object.hasOwn(src.values, k)) values[k] = src.values[k];
        }
        for (const k of own.declared) declared.add(k);
        Object.assign(values, own.values);
        return { values, declared, seen: [`${take.worker}/${env}{${take.keys.join(',')}}`, ...own.seen] };
    }

    /**
     * Resolve what (store, env) holds: taken keys first (from the other worker's resolution for `takeFrom`, or dev for
     * `local`), then the store's own files. A taken key is declared even when its source is empty, so the drift check
     * treats it as the source does.
     */
    function resolve(rootDir, worker, env) {
        const own = resolveTiers(rootDir, tiersFor(worker, env));
        if (worker === 'gh') return resolveGh(rootDir, env, own);
        const w = workers[worker];
        if (w.keys && routing.keys) {
            const { entries, label } = routing.keys(rootDir, env);
            for (const [name, value, file] of entries) {
                if (own.declared.has(name)) throw new Error(`${name} is a key: it comes from ${file}, so no env file names it (remove its line)`);
                own.values[name] = value;
                own.declared.add(name);
            }
            if (entries.length) own.seen.push(label);
        }
        const from = env === 'local' ? (w.take ? 'local' : null) : w.envs[env].takeFrom;
        if (!w.take || !from) return own;
        const values = {};
        const declared = new Set();
        const seen = [];
        for (const [src, keys] of Object.entries(w.take)) {
            const r = resolve(rootDir, src, from);
            for (const k of keys) {
                declared.add(k);
                if (Object.hasOwn(r.values, k)) values[k] = r.values[k];
            }
            seen.push(`${src}/${from}{${keys.join(',')}}`);
        }
        for (const k of own.declared) declared.add(k);
        for (const k of own.declared) if (!Object.hasOwn(own.values, k)) delete values[k];
        Object.assign(values, own.values);
        return { values, declared, seen: [...seen, ...own.seen] };
    }

    /**
     * What a store receives: the cascade resolved; then each service account's lines folded into its one binding
     * (`SVC__<SERVICE>__<ACCOUNT>`); then, for a worker with `groups`, each family's lines folded into one JSON object;
     * then, for a worker that `declares`, only the names its code declares. A line the code does not read is reported
     * in `unread`, never sent. A worker that declares nothing receives no service line. A GitHub store receives the
     * lines unfolded.
     * → { values (to push), declared (names the store may hold; the drift check's set), unread, seen,
     *     accounts ({ <service>: Account[] }), problems (why the accounts cannot be pushed) }.
     * `declaration` (the `Env` source) and `accounts` (the registry's text) are for tests.
     */
    function storeFor(rootDir, worker, env, { declaration, accounts } = {}) {
        const r = resolve(rootDir, worker, env);
        const svc = serviceAccounts(r.values, accounts ?? readRegistry());
        if (worker === 'gh') return { ...r, unread: [], accounts: svc.services, problems: svc.problems };
        const w = workers[worker];
        const values = { ...r.values };
        const declared = new Set(r.declared);
        // binding → the lines folded into it, so a binding the code does not read is reported by its lines.
        const lines = new Map();
        for (const k of [...declared]) {
            const parsed = parseSecretName(k);
            if (!parsed) continue;
            const binding = bindingName(parsed.service, parsed.account);
            lines.set(binding, [...(lines.get(binding) ?? []), k]);
            declared.delete(k);
            delete values[k];
            declared.add(binding);
            // An account whose lines are all empty placeholders has no value: its binding is declared, and pending.
            const account = svc.services[parsed.service]?.find((a) => a.name === parsed.account);
            if (account) values[binding] = bindingValue(account);
        }
        for (const [group, member] of Object.entries(w.groups ?? {})) {
            const members = [...declared].filter((k) => member.test(k)).sort();
            if (!members.length) continue;
            const obj = Object.fromEntries(members.filter((k) => Object.hasOwn(values, k)).map((k) => [k, values[k]]));
            for (const k of members) {
                declared.delete(k);
                delete values[k];
            }
            declared.add(group);
            if (Object.keys(obj).length) values[group] = JSON.stringify(obj);
        }
        // A worker with no declaration takes every plain line of its files, and no service binding.
        let reads = (k) => !lines.has(k);
        if (w.declares) {
            const { names, patterns } = declaredBindings(declaration ?? readFileSync(join(abs(repo, w.dir), w.declares), 'utf8'));
            reads = (k) => names.has(k) || patterns.some((p) => p.test(k));
        }
        const unread = [];
        for (const k of [...declared]) {
            if (reads(k)) continue;
            unread.push(...(lines.get(k) ?? [k]));
            declared.delete(k);
            delete values[k];
        }
        return { values, declared, unread: unread.sort(), seen: r.seen, accounts: svc.services, problems: svc.problems };
    }

    /** wrangler's argument list for a subcommand on (worker, env): `[-c <config>] <sub…> [--env <name> | --name <script>]`. */
    function wranglerArgs(worker, env, sub) {
        const w = workers[worker];
        const e = w.envs[env];
        if (w.target === 'name') return [...(w.config ? ['-c', w.config] : []), ...sub, '--name', e.script];
        return [...(w.config ? ['-c', w.config] : []), ...sub, ...(e.env ? ['--env', e.env] : [])];
    }

    /** The plain vars a worker's wrangler.toml sets for one env (they count toward `TEXT_BINDING_LIMIT`). */
    function wranglerVars(worker, env) {
        const w = workers[worker];
        const e = w.envs[env];
        const file = join(abs(repo, w.dir), w.config ?? 'wrangler.toml');
        if (!existsSync(file)) return [];
        const text = readFileSync(file, 'utf8');
        const header = e.env ? `[env.${e.env}.vars]` : '[vars]';
        const at = text.indexOf(header);
        if (at < 0) return [];
        const body = text.slice(at + header.length).split(/^\[/m)[0];
        return [...body.matchAll(/^([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
    }

    /** Every store the drift check audits: each (worker, env), each GitHub store, and the repository's own if audited. */
    function targets() {
        const cf = Object.entries(workers).flatMap(([worker, w]) =>
            Object.entries(w.envs).map(([env, e]) => ({ kind: 'cf', worker, env, script: e.script, dir: abs(repo, w.dir) })));
        const gh = Object.entries(ghEnvs).map(([env, ghEnv]) => ({ kind: 'gh', worker: 'gh', env, ghEnv, script: ghEnv === null ? 'github-repo' : `github-env:${ghEnv}` }));
        const repoAudit = github?.auditRepository && !Object.values(ghEnvs).includes(null) ? [{ kind: 'gh-repo', script: 'github-repo' }] : [];
        return [...cf, ...gh, ...repoAudit];
    }

    return { routing, repo, root, readRegistry, tiersFor, resolve, storeFor, wranglerArgs, wranglerVars, targets, workers, github, ghEnvs,
        serviceAccounts: (values, text = readRegistry()) => serviceAccounts(values, text) };
}
