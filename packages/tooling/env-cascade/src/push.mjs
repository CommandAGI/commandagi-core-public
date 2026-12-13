/**
 * Push one store's secrets from the cascade: THE way a secret reaches a store, never a hand-run `wrangler secret
 * put|bulk` or `gh secret set`. What is sent is `storeFor` (./cascade.mjs).
 *
 *   a Worker, dev/prod/…  `wrangler secret bulk` from the worker's folder, in batches of 90 (Cloudflare refuses a bulk
 *                         request of more than 100); refused first when vars + deployVars + secrets pass the 128 text bindings or a
 *                         secret passes 5 KiB
 *   a Worker, local       the worker's `localFile` (gitignored), for wrangler dev
 *   gh <env>              `gh secret set NAME [--env <environment>]`, one per name (null environment: the repository's own)
 *
 * UPSERT, not replace: a store keeps a name it is not given. `withdraw` deletes named live secrets this store does not
 * receive (a renamed line, a removed account, a line no code reads); a name it receives is refused. `prune` deletes the
 * live secrets the worker's code does not declare but the cascade names (their values stay in the cascade).
 *
 * A dry run (`apply: false`) prints what would be sent and deletes nothing. Values are never printed: only names.
 * → the exit code.
 */
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TEXT_BINDING_LIMIT, SECRET_BYTES, cascadeFiles } from './cascade.mjs';
import { credentials, gh, ghScope, ghSecrets, workerSecrets, wrangler } from './stores.mjs';

export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function push(cascade, { worker, env, apply = false, prune = false, withdraw = [], log = console.log, error = console.error }) {
    const r = cascade.routing;
    const root = cascade.root();
    const isGh = worker === 'gh';
    const ghEnv = isGh ? cascade.ghEnvs[env] : undefined;
    const store = isGh ? `gh/${env}` : `${worker}/${env}`;
    const pushHint = r.pushCommand ?? ((w, e) => `commandagi-secrets push ${w} ${e} --apply`);
    if (withdraw.some((n) => !NAME.test(n)) || (withdraw.length && env === 'local')) {
        error('refused: --withdraw takes NAME,NAME… of a deployed store');
        return 2;
    }
    if (!cascadeFiles(root).length) {
        error(`refused: no .env cascade at ${root}: no .env file, no .env.<…> file and no .keys/ folder.`);
        error(`This checkout holds no secret values, so the push would upload nothing. Run it where the cascade is${r.rootEnv ? `, or name that folder in ${r.rootEnv}` : ''}.`);
        return 1;
    }
    const s = cascade.storeFor(root, worker, env);
    if (!isGh && cascade.workers[worker].required && !s.seen.length) {
        error(`refused: ${cascade.tiersFor(worker, env).join(', ')} not in ${root}. This checkout holds no values for ${store}, so a push would send nothing.`);
        return 1;
    }
    const { values: merged, seen, unread, declared: storeDeclared, accounts, problems } = s;
    const ready = credentials(cascade);
    const names = Object.keys(merged).sort();
    log(`${store}  ⟵  ${seen.join(' + ') || '(no files)'}`);
    log(`  ${names.length} value(s): ${names.join(', ') || '(none)'}`);
    if (unread.length) log(`  not sent (no ${worker} code declares them): ${unread.join(', ')}`);
    const held = Object.entries(accounts).sort(([a], [b]) => (a < b ? -1 : 1));
    if (held.length) log(`  service accounts: ${held.map(([service, list]) => `${service} (${list.map((a) => a.name).join(', ')})`).join('; ')}`);
    const refusals = [...problems, ...(r.check?.(s, { worker, env }) ?? [])];
    if (refusals.length) {
        for (const p of refusals) error(`refused: ${p}`);
        if (problems.length && r.registry) error(`Declare the accounts in ${r.registry}.`);
        return 1;
    }
    if (!apply && !ready.cf && !isGh) log('  (no Cloudflare credential in the cascade: a real push would be refused by wrangler)');

    if (withdraw.length) {
        const { declared: cascadeNames } = cascade.resolve(root, worker, env);
        const kept = withdraw.filter((n) => storeDeclared.has(n) || (cascadeNames.has(n) && !unread.includes(n)));
        if (kept.length) {
            error(`refused: the cascade still names ${kept.join(', ')} for ${worker}. Remove the line, or the code's read, first.`);
            return 1;
        }
        const live = isGh ? ghSecrets(cascade, ghEnv) : workerSecrets(cascade, worker, env);
        const gone = withdraw.filter((n) => live.includes(n));
        log(`  withdraw: ${gone.length ? gone.join(', ') : '(none of them is live)'}`);
        if (apply)
            for (const n of gone) {
                if (isGh) gh(cascade, ['secret', 'delete', n, ...ghScope(ghEnv)]);
                else wrangler(cascade, worker, cascade.wranglerArgs(worker, env, ['secret', 'delete', n]), { input: 'y\n' });
            }
    }

    if (isGh) {
        for (const k of names) {
            if (!apply) {
                log(`  gh secret set ${k}${ghEnv ? ` --env ${ghEnv}` : ''}`);
                continue;
            }
            gh(cascade, ['secret', 'set', k, ...ghScope(ghEnv)], { input: merged[k] });
        }
        log(apply ? `pushed ${names.length} secret(s) to ${ghEnv ? `GitHub environment ${ghEnv}` : "the repository's GitHub secrets"}` : '(dry run — nothing pushed)');
        return 0;
    }

    const w = cascade.workers[worker];
    if (env === 'local') {
        if (!w.localFile) {
            error(`refused: ${worker} has no localFile in the routing`);
            return 1;
        }
        const body = `# written by the secrets push of ${worker} local from the env cascade; do not edit by hand. gitignored.\n` + names.map((k) => `${k}=${merged[k]}`).join('\n') + '\n';
        if (!apply) {
            log(`(dry run — would write ${w.localFile})`);
            return 0;
        }
        writeFileSync(join(cascade.repo, w.localFile), body, { mode: 0o600 });
        log(`wrote ${w.localFile}`);
        return 0;
    }

    log(`  → ${w.envs[env].script}  (wrangler ${cascade.wranglerArgs(worker, env, ['secret', 'bulk', '<file>']).join(' ')})`);
    // Refuse before Cloudflare does (error 10055, after the first batches have landed): vars + deployVars + secrets must fit.
    if (w.declares) {
        const vars = cascade.wranglerVars(worker, env);
        const deployVars = (w.deployVars ?? []).filter((v) => !vars.includes(v));
        const total = new Set([...vars, ...deployVars, ...names]).size;
        const deployPart = deployVars.length ? ` + ${deployVars.length} deploy var(s)` : '';
        log(`  text bindings: ${vars.length} var(s)${deployPart} + ${names.length} secret(s) = ${total} of ${TEXT_BINDING_LIMIT}`);
        if (total > TEXT_BINDING_LIMIT) {
            error(`refused: over Cloudflare's ${TEXT_BINDING_LIMIT} text bindings. Group a family or drop what no code reads.`);
            return 1;
        }
        // A secret's value is at most 5 KiB; a group that outgrows it is split into two groups, never truncated.
        const big = names.filter((k) => Buffer.byteLength(merged[k]) > SECRET_BYTES);
        if (big.length) {
            error(`refused: over Cloudflare's 5 KiB per secret: ${big.join(', ')}`);
            return 1;
        }
    }
    // A live name the cascade does not name at all is UNTRACKED (the drift check): never deleted here.
    if (prune && w.declares) {
        const { declared: cascadeNames } = cascade.resolve(root, worker, env);
        const stale = workerSecrets(cascade, worker, env).filter((n) => !storeDeclared.has(n) && cascadeNames.has(n));
        log(`  prune: ${stale.length ? stale.join(', ') : '(nothing)'}`);
        if (apply) for (const n of stale) wrangler(cascade, worker, cascade.wranglerArgs(worker, env, ['secret', 'delete', n]), { input: 'y\n' });
    }
    if (!apply) {
        log(`(dry run — nothing uploaded; ${pushHint(worker, env)} sends it)`);
        return 0;
    }
    if (names.length === 0) {
        log('nothing to push');
        return 0;
    }
    const BATCH = 90;
    const dir = mkdtempSync(join(tmpdir(), 'secrets-push-'));
    try {
        for (let i = 0, n = 0; i < names.length; i += BATCH, n++) {
            const batch = Object.fromEntries(names.slice(i, i + BATCH).map((k) => [k, merged[k]]));
            const file = join(dir, `secrets-${n}.json`);
            writeFileSync(file, JSON.stringify(batch), { mode: 0o600 });
            if (names.length > BATCH) log(`— batch ${n + 1}/${Math.ceil(names.length / BATCH)} (${Object.keys(batch).length} secrets)`);
            wrangler(cascade, worker, cascade.wranglerArgs(worker, env, ['secret', 'bulk', file]));
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
    return 0;
}
