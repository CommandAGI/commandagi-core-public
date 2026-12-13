/**
 * Fail when a store's secrets and the cascade disagree, by NAME. The stores and their files come from the routing,
 * the one table the push also reads (./cascade.mjs).
 *
 * A Worker's secrets are write-only: Cloudflare never hands a value back. So this compares names, and proves that the
 * cascade can rebuild every secret a store holds; a value that is present and wrong passes here. A service account is
 * one binding, so an account added to the cascade is UNPUSHED until pushed, and one removed is UNTRACKED until its
 * binding is withdrawn; a field added to an account a store already holds is not seen (same name): push after every
 * change.
 *
 *   UNDECLARED a service has two or more accounts and one is not a row of the registry, or the registry does not
 *              read → FAIL (the push refuses the same)
 *   UNTRACKED  on the store, named nowhere in the cascade → FAIL. This is the one that loses secrets
 *   UNREAD     on the store, named in the cascade, but the worker's code does not declare it → FAIL (`--prune`)
 *   UNPUSHED   what the push would send, absent on the store → FAIL (`allowUnpushed`: OK, for the check a deploy runs
 *              before the push that sends it)
 *   PENDING    named with an empty value → OK (a placeholder: `secret bulk` only upserts)
 *
 * `withdrawing`: names a deploy withdraws after its push, not failed as UNTRACKED. A store that cannot be reached, or
 * whose required files are not in this checkout, is reported loudly and fails: "not examined" never reads as "passed".
 * A Worker that was never deployed is reported and skipped. → { code, report }.
 */
import { credentials, ghSecrets, workerSecrets } from './stores.mjs';

export function drift(cascade, { only = null, allowUnpushed = false, withdrawing = [], json = false, log = console.log } = {}) {
    const root = cascade.root();
    const r = cascade.routing;
    const pushHint = r.pushCommand ?? ((w, e) => `commandagi-secrets push ${w} ${e} --apply`);
    const away = new Set(withdrawing);
    const ready = credentials(cascade);
    if (!ready.cf) log('⚠️  SKIPPED the Cloudflare leg: the routing names a Cloudflare credential that is not in the cascade or the environment. This did NOT pass; it did not run.');
    if (!ready.gh && cascade.github) log('⚠️  SKIPPED the GitHub leg: the routing names a GitHub token that is not in the cascade or the environment. This did NOT pass; it did not run.');
    if (!ready.cf && (!ready.gh || !cascade.github)) return { code: 0, report: [] };
    const report = [];
    let failed = false;
    for (const t of cascade.targets()) {
        if (only && t.env !== only && t.kind !== 'gh-repo') continue;
        const isGh = t.kind !== 'cf';
        if (isGh ? !ready.gh : !ready.cf) continue;
        let live;
        try {
            live = isGh ? ghSecrets(cascade, t.kind === 'gh-repo' ? null : t.ghEnv) : workerSecrets(cascade, t.worker, t.env);
        } catch (e) {
            // A worker that was never deployed holds no secret, so the cascade cannot disagree with it. Anything else
            // (a bad token, a network failure) fails.
            const text = `${e.message ?? ''}\n${e.stderr ?? ''}\n${e.stdout ?? ''}`;
            if (/Worker "?[^"]*"? not found/i.test(text) || (/not found|does not exist/i.test(text) && /worker|script/i.test(text))) {
                log(`⏳ ${t.script}: not deployed yet, no secrets to reconcile. This is NOT a pass for it; re-run after its first deploy.`);
                continue;
            }
            log(`✖ ${t.script}: could not list its secrets: ${String(e.message).split('\n')[0]}`);
            failed = true;
            continue;
        }
        let want = { values: {}, declared: new Set(), accounts: {}, problems: [] };
        let cascadeNames = new Set();
        if (t.kind !== 'gh-repo') {
            if (t.kind === 'cf' && cascade.workers[t.worker].required && !cascade.storeFor(root, t.worker, t.env).seen.length) {
                log(`⚠️  ${t.script}: SKIPPED, ${cascade.tiersFor(t.worker, t.env).join(', ')} not in ${root}. This did NOT pass; it did not run.`);
                failed = true;
                continue;
            }
            want = cascade.storeFor(root, t.worker, t.env);
            cascadeNames = cascade.resolve(root, t.worker, t.env).declared;
        }
        const nonEmpty = new Set(Object.keys(want.values));
        const untracked = live.filter((n) => !want.declared.has(n) && !cascadeNames.has(n) && !away.has(n)).sort();
        const unread = live.filter((n) => !want.declared.has(n) && cascadeNames.has(n)).sort();
        const unpushed = [...nonEmpty].filter((n) => !live.includes(n)).sort();
        const pending = live.filter((n) => want.declared.has(n) && !nonEmpty.has(n)).sort();
        const held = Object.fromEntries(Object.entries(want.accounts).sort(([a], [b]) => (a < b ? -1 : 1)).map(([service, list]) => [service, list.map((a) => a.name)]));
        const bad = untracked.length || unread.length || (unpushed.length && !allowUnpushed) || want.problems.length;
        if (bad) failed = true;
        report.push({ script: t.script, live: live.length, untracked, unread, unpushed, pending, undeclared: want.problems, accounts: held, withdrawing: live.filter((n) => away.has(n)) });
        if (json) continue;
        const store = isGh ? 'GitHub' : 'Worker';
        const fix = isGh ? pushHint('gh', t.env ?? '') : pushHint(t.worker, t.env);
        log(`${bad ? '✖' : '✓'} ${t.script.padEnd(26)} ${live.length} live secret(s)`);
        const several = Object.entries(held).filter(([, names]) => names.length > 1);
        if (several.length) log(`    accounts  (services with more than one): ${several.map(([service, names]) => `${service} (${names.join(', ')})`).join('; ')}`);
        for (const p of want.problems) log(`    UNDECLARED ${p}`);
        if (untracked.length) log(`    UNTRACKED (on ${store}, absent from the cascade — UNRECOVERABLE if lost): ${untracked.join(', ')}`);
        if (unread.length) log(`    UNREAD    (on ${store}, its code does not declare it; the value stays in the cascade — run ${fix} --prune): ${unread.join(', ')}`);
        if (unpushed.length) log(`    UNPUSHED  (in the cascade, missing on ${store}${allowUnpushed ? '; the push sends them' : ` — run ${fix}`}): ${unpushed.join(', ')}`);
        if (pending.length) log(`    pending   (declared empty on purpose): ${pending.join(', ')}`);
        const w = live.filter((n) => away.has(n));
        if (w.length) log(`    withdrawing (after the push): ${w.join(', ')}`);
    }
    if (json) log(JSON.stringify(report, null, 2));
    if (failed) {
        log('');
        log('Secret drift. The cascade must be able to rebuild every secret a store holds: push, withdraw a renamed or');
        log('removed name (push … --withdraw NAME), or declare the line empty with a comment saying why. Never `wrangler secret put`.');
        return { code: 1, report };
    }
    log('\n✓ no secret drift — every store secret is named in the cascade');
    return { code: 0, report };
}
