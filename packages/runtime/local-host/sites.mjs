/**
 * `commandagi sites …`: hosting a folder as a site from this computer (docs/site-hosting.md).
 *
 *   sites new <name> --from <template> [--slug S] copy a site template (cloud://home/user-commandagi/global/site-templates/<template>/)
 *                                                 into a folder of the account's Drive, Sites/<name>, and deploy it
 *   sites templates                               the templates: name, description, licence
 *   sites deploy [folder] [--prod] [--branch B] [--commit SHA]
 *                                                 build the folder here (when it builds) and upload it: a preview by
 *                                                 default, production with --prod. A folder with no `site.json`
 *                                                 becomes a site (its slug from the folder's name). The deploy records
 *                                                 the folder's git commit and whether it had uncommitted changes
 *                                                 (`dirty`); --commit names the commit instead
 *   sites list                                    the account's sites, their addresses and their last deploys
 *   sites deploys <site>                          the site's deploys: status, target, branch, commit (dirty), when
 *   sites logs <site> [deploy]                    a deploy's log (the newest deploy's by default)
 *   sites rollback <site> <deploy>                that deploy's build becomes production again
 *   sites archive <site>                          take the site down, keep its build in its folder, free its slug
 *                                                 and its custom hostnames (docs/site-hosting.md § archiving a site)
 *   sites domains <site> [add|rm|refresh <host>]  custom domains (TLS by Cloudflare for SaaS), each pending
 *                                                 one with the DNS records it still waits for
 *   sites domains <site> connect <host…> [--provider cloudflare] [--file F] [--wait]
 *                                                 write each hostname's records through the connected DNS provider
 *                                                 (F: one hostname a line); --wait polls until each is active, failed or --timeout minutes (10)
 *   sites domains <site> undo <host>              put back the records a connect replaced
 *   sites domains <site> setup <host>             the way to set it up: one-click, cloudflare or manual
 *   sites dns connect cloudflare [--token-file F] connect a DNS provider: the steps, then the token (from F, from
 *                                                 CLOUDFLARE_DNS_TOKEN, or pasted at the prompt; never an argument)
 *   sites dns zones                               the zones the connected providers see
 *   sites env <site> [set K=V | set K --from-file F | set K - ] [--secret] [--target production|preview] | rm K [--target T]]
 *                                                 a value from a file or stdin (`-`) is never an argument, so it is not
 *                                                 in the process list; one line end at its end is dropped
 *   sites schedules <site> [run [cron]] [--day YYYY-MM-DD]
 *                                                 the site's schedules (site.json `schedules`), their next and last
 *                                                 runs and a day's run log; `run` runs one now
 *   sites import <site> [--d1 dump.sql] [--kv kv.json] [--r2 <folder>] [--r2-urls urls.json]
 *                                                 import data into the site's D1, KV and R2, in parts; run it again
 *                                                 after a stop and it goes on where it stopped
 *   sites build [--watch]                         the builder: claim the account's queued builds (a `git push` of a
 *                                                 folder that builds), build each here, upload it
 *
 * <site> is a slug, or a folder whose `site.json` names one.
 *
 * WHERE A BUILD RUNS (docs/site-hosting.md § where a build runs). A framework's build needs Node and its package
 * manager, which a Worker does not have. This computer has both, and the person's own caches: the build runs here, and
 * only its output is uploaded, as `vercel build` and `vercel deploy --prebuilt` do. A push of a static folder needs no
 * build and is deployed by the platform itself.
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { detectBuild, notServed } from '../../domain/world/sites.js';
import { cloudflareSteps, stepsText } from '../../domain/world/site-dns.js';
import { d1Statements, sqlParts } from '../../domain/world/sql-statements.js';

const USAGE = 'commandagi sites new <name> --from <template> [--slug S] | templates | deploy [folder] [--prod] [--branch B] [--commit SHA] | list | deploys <site> | logs <site> [deploy] | rollback <site> <deploy> | archive <site> | domains <site> [add|rm|refresh|undo|setup <host> | connect <host…> [--provider P] [--file F] [--wait [--timeout M]]] | dns connect cloudflare [--token-file F] | dns zones | env <site> [set K=V | set K --from-file F | set K - ] [--secret] [--target T] | rm K [--target T]] | schedules <site> [run [cron]] [--day D] | import <site> [--d1 F] [--kv F] [--r2 DIR] [--r2-urls F] | build [--watch]';
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const words = (argv, valued = ['branch', 'commit', 'target', 'from', 'slug', 'provider', 'file', 'token-file', 'day', 'd1', 'kv', 'r2', 'r2-urls', 'location', 'from-file']) => argv.filter((a, i) => !a.startsWith('--') && !valued.some(v => argv[i - 1] === `--${v}`));
/**
 * The DNS records a custom domain waits for, in the words a person types into their provider. The
 * platform answers them for every domain that is not serving yet (`GET /sites/:id/domains`), so they are
 * readable long after the add that printed them once.
 */
const recordsText = (records) => {
    const lines = [`add a ${records.cname.type} record: ${records.cname.name} → ${records.cname.value}`];
    if (records.ownership) lines.push(`and a ${records.ownership.type} record: ${records.ownership.name} → ${records.ownership.value}`);
    return lines.join('\n');
};
/**
 * A token typed at the prompt, not echoed; or the whole of stdin when it is not a terminal. A token is never an
 * argument: it would stay in the shell's history and in the process list.
 */
export async function readSecret(prompt) {
    const { createInterface } = await import('node:readline');
    if (!process.stdin.isTTY) {
        let all = '';
        for await (const chunk of process.stdin)
            all += chunk;
        return all.trim();
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(prompt);
    rl._writeToOutput = () => {};
    const line = await new Promise(resolve => rl.question('', resolve));
    rl.close();
    process.stdout.write('\n');
    return String(line).trim();
}
/** A value from stdin: all of it when stdin is not a terminal, else one line typed at a prompt, not echoed. */
async function readStdinValue(prompt) {
    if (!process.stdin.isTTY) {
        let all = '';
        for await (const chunk of process.stdin)
            all += chunk;
        return all;
    }
    return readSecret(prompt);
}
/** One hostname's result of a connect, as a line. */
const connectLine = (r) => r.ok
    ? `${r.hostname}: ${r.status} (${r.changed.length ? r.changed.map(c => `${c.op} ${c.type} ${c.name}`).join(', ') : 'records already right'})`
    : `${r.hostname}: not connected: ${r.message ?? r.error}`;
/** What a deploy serves (the platform's own limits, api-worker sites/deploy.ts): one file is a Workers Static Assets file. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;

/** The files of a folder, relative (`/`), less `.git/` and `node_modules/`. */
function walk(dir, base = dir, out = []) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules')
            continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory())
            walk(abs, base, out);
        else if (e.isFile())
            out.push(path.relative(base, abs).split(path.sep).join('/'));
    }
    return out;
}

const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** Run a shell command in `cwd`; each output line goes to `log`. Rejects with the last lines when it fails. */
function sh(command, { cwd, env, log }) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
        const tail = [];
        const take = chunk => {
            for (const line of String(chunk).split(/\r?\n/)) {
                if (!line.trim())
                    continue;
                tail.push(line);
                if (tail.length > 20)
                    tail.shift();
                log(line);
            }
        };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve() : reject(Error(`\`${command}\` exited ${code}: ${tail.slice(-5).join(' | ')}`)));
    });
}

/** The environment a build runs in: this process's, less the account's credentials, with the site's plain vars. */
function buildEnv(siteEnv = {}) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^COMMANDAGI_|^SVC__/.test(k)));
    return { ...env, ...siteEnv, NODE_ENV: 'production', CI: '1' };
}

/**
 * Build a folder and collect what it serves → { plan, files: [{ path, bytes }], entry? }. A static folder
 * is its own output (less its machinery: packages/domain/world/sites.js `notServed`; `app.mjs` is the server module).
 * A folder that builds is installed (when it has no `node_modules`) and built, and its output folder is collected.
 */
export async function buildFolder(dir, { env = {}, log = () => {} } = {}) {
    const manifest = readJson(path.join(dir, 'site.json'));
    const plan = detectBuild({ paths: walk(dir), packageJson: readJson(path.join(dir, 'package.json')), declared: manifest?.build ?? null });
    log(plan.needsBuild ? `${plan.framework}: install \`${plan.install ?? 'none'}\`, build \`${plan.command}\`, output ${plan.output}/` : 'static folder: no build');
    if (plan.needsBuild) {
        const childEnv = buildEnv(env);
        if (plan.install && !existsSync(path.join(dir, 'node_modules')))
            await sh(plan.install, { cwd: dir, env: childEnv, log });
        await sh(plan.command, { cwd: dir, env: childEnv, log });
    }
    const out = plan.output ? path.join(dir, plan.output) : dir;
    if (!existsSync(out) || !statSync(out).isDirectory())
        throw Error(plan.framework === 'next'
            ? `the build wrote no ${plan.output}/: a Next.js site is hosted as a static export (set output: 'export' in next.config)`
            : `the build wrote no ${plan.output}/ (site.json's build.output names the folder it writes)`);
    const files = [];
    let entry, bytes = 0;
    // A static folder whose site.json names `build.output` serves that subfolder; its server module stays at the top.
    if (!plan.needsBuild && plan.output && existsSync(path.join(dir, 'app.mjs')))
        entry = readFileSync(path.join(dir, 'app.mjs'), 'utf8');
    for (const rel of walk(out)) {
        // A static folder serves its files less its own machinery; a build's output is served whole.
        if (!plan.needsBuild && notServed(rel))
            continue;
        const content = readFileSync(path.join(out, rel));
        if (!plan.needsBuild && !plan.output && rel === 'app.mjs') {
            entry = content.toString('utf8');
            continue;
        }
        if (content.length > MAX_FILE_BYTES)
            throw Error(`${rel} is ${(content.length / 1024 / 1024).toFixed(1)} MiB; one served file is at most ${MAX_FILE_BYTES / 1024 / 1024} MiB (compress it, or split a video into segments)`);
        bytes += content.length;
        files.push({ path: rel, bytes: content });
    }
    if (bytes > MAX_BYTES)
        throw Error(`the site is ${(bytes / 1024 / 1024).toFixed(1)} MB; a deploy carries at most ${MAX_BYTES / 1024 / 1024} MB`);
    if (!files.length && !entry)
        throw Error(`nothing to serve in ${path.relative(process.cwd(), out) || '.'}: add an index.html`);
    log(`collected ${files.length} files, ${(bytes / 1024).toFixed(1)} KB${entry ? ', a server module' : ''}`);
    return { plan, files, ...(entry ? { entry } : {}), spaFallback: manifest?.spaFallback ?? plan.spaFallback, ...(manifest?.hostRedirects ? { hostRedirects: manifest.hostRedirects } : {}) };
}

/**
 * A site's files uploaded on their own (`PUT /sites/:id/blobs/<sha256>`, only those the site does not hold yet) → the
 * deploy's files, each named by its hash and size. A deploy then carries no bytes: one request never holds a site
 * (production, 2026-11-10: a deploy of 19 MB as one JSON body ran the platform's isolate out of memory).
 */
export async function uploadSiteFiles(call, siteId, files, { log = () => {} } = {}) {
    const named = files.map(f => ({ path: f.path, blob: createHash('sha256').update(f.bytes).digest('hex'), size: f.bytes.length, bytes: f.bytes }));
    const { missing } = await call('POST', `/sites/${encodeURIComponent(siteId)}/blobs/missing`, { hashes: named.map(f => f.blob) });
    const want = new Set(missing);
    let sent = 0;
    for (const f of named) {
        if (!want.has(f.blob))
            continue;
        want.delete(f.blob);
        await call.bytes('PUT', `/sites/${encodeURIComponent(siteId)}/blobs/${f.blob}`, f.bytes);
        sent += f.size;
    }
    log(`uploaded ${missing.length} of ${named.length} files (${(sent / 1024).toFixed(1)} KB); the rest the site holds`);
    return named.map(({ bytes: _bytes, ...f }) => f);
}

/** The body of a failed answer on one line: an edge's error page (Cloudflare's 1102 is HTML) as its text, the
 *  markup and the page's script dropped, at most 300 characters. */
function bodyLine(text) {
    return String(text ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * A JSON client of the platform as the account's key; `call.bytes(method, route, bytes)` sends raw bytes.
 * `account` (`acct:org:<id>`) is the account the call acts for, sent as `x-cagi-account`: an org key must name its org
 * (403 `org_key_acts_for_its_org` otherwise). With none named, an org key's first such refusal names its org, and the
 * client sends that from then on: the refused call did nothing, so asking it again is the same act, not a retry of one.
 */
export function platformClient({ api, key, account = null, fetchImpl = fetch, retryDelays = [1000, 2000, 4000, 8000] }) {
    let acting = account;
    const base = () => api.replace(/\/+$/, '');
    const headers = extra => ({ authorization: `Bearer ${key}`, ...(acting ? { 'x-cagi-account': acting } : {}), ...extra });
    const answer = async (r, method, route) => {
        const text = await r.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* text */ }
        if (!r.ok)
            throw Object.assign(Error(json?.message ?? (json?.reason === 'api_key_scope'
                // A key's missing scope, by name, and the command that mints a key holding it (a bare "forbidden" told nothing).
                ? `${method} ${route}: this key lacks the scope ${json.need}: mint a key that holds it with \`commandagi keys create --for <me|org:<id>> [--service-account <name>] --scope ${json.need} --into <file>\``
                : json?.error ?? `HTTP ${r.status} on ${method} ${route}: ${bodyLine(text) || 'no body'}`)), { status: r.status, body: json ?? text });
        return json ?? text;
    };
    /** The key's own org, learned from its refusal; null when the refusal is another. */
    const orgOfRefusal = async r => {
        if (acting || r.status !== 403)
            return null;
        const body = await r.clone().json().catch(() => null);
        return body?.error === 'org_key_acts_for_its_org' && /^acct:org:/.test(String(body.account ?? '')) ? body.account : null;
    };
    // A call that got no answer at all (the connection reset, timed out or never opened: fetch's bare "fetch failed")
    // is asked again when asking again is the same act: a read, a PUT or DELETE of one thing, and the start of an
    // import, which the platform keys by its digest and resumes at the first part not done. Any other is refused with
    // the call, the host and the network's own reason. A dev deploy of Exocortex's migrations stopped three times on a
    // bare "commandagi: fetch failed" (2026-11-21).
    const again = (method, route) => ['GET', 'HEAD', 'PUT', 'DELETE'].includes(method) || (method === 'POST' && /\/imports$/.test(route));
    const fetchOnce = async (method, route, init) => {
        const url = `${base()}/v1${route}`;
        for (let i = 0; ; i++) {
            try {
                return await fetchImpl(url, init);
            } catch (e) {
                const why = e?.cause?.code ?? e?.cause?.message ?? e?.message ?? String(e);
                if (!again(method, route) || i >= retryDelays.length)
                    throw Object.assign(Error(`${method} ${new URL(url).host}/v1${route}: no answer (${why})${i ? ` after ${i + 1} tries` : ''}`), { cause: e });
                await new Promise(res => setTimeout(res, retryDelays[i]));
            }
        }
    };
    const send = async (method, route, init) => {
        const r = await fetchOnce(method, route, { method, ...init, headers: headers(init.headers) });
        const org = await orgOfRefusal(r);
        if (!org)
            return answer(r, method, route);
        acting = org;
        return answer(await fetchOnce(method, route, { method, ...init, headers: headers(init.headers) }), method, route);
    };
    call.bytes = (method, route, bytes) => send(method, route, { headers: { 'content-type': 'application/octet-stream' }, body: bytes });
    return call;
    function call(method, route, body) {
        return send(method, route, body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: {} });
    }
}

/**
 * The git state of a folder: the branch its repository is on, the commit it is at, and whether the folder holds
 * changes that commit does not (`git status` of the folder only: a change elsewhere in a monorepo is not this
 * site's; ignored files, the build's output among them, do not count). Nulls outside a repository.
 */
export function gitState(dir) {
    const git = (...args) => {
        try {
            return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch {
            return null;
        }
    };
    const commit = git('rev-parse', '--verify', 'HEAD');
    if (!commit)
        return { branch: null, commit: null, dirty: null };
    const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
    const status = git('status', '--porcelain', '--', '.');
    return { branch: branch || null, commit, dirty: status === null ? null : status.length > 0 };
}

/** A deploy's commit as a person reads it: the short sha, and `(dirty)` when the folder had uncommitted changes. */
export const commitText = d => (d.commit ? `${d.commit.slice(0, 7)}${d.dirty ? ' (dirty)' : ''}` : '-');

/**
 * The site of a slug among the account's sites → the site, or null when none names it. More than one folder can name
 * a slug in its `site.json` (a Drive copy of a site's repository, `sites/<slug>` of an org's working copy, beside the
 * site's own folder), and only one holds the slug's claim: that one is the site (a claimed site has its `scriptName`).
 * Two that name it and none that holds it are refused by name, never guessed between (2026-11-20: the first of two
 * was a copy with no claim, and its deploys served vibestartup with no D1).
 */
export function siteOfSlug(sites, slug) {
    const named = sites.filter(s => s.slug === slug);
    const claimed = named.filter(s => s.scriptName);
    if (claimed.length === 1)
        return claimed[0];
    if (named.length > 1)
        throw Error(`the slug "${slug}" is named by ${named.length} folders and none holds it: ${named.map(s => `${s.folder || '(root)'} (${s.ownerScope ?? 'your drive'}, ${s.id})`).join(', ')}; change the slug in one site.json`);
    return named[0] ?? null;
}

/** A site by slug, or by the folder whose `site.json` names its slug. */
async function findSite(call, given, cwd) {
    const folder = path.resolve(cwd, given ?? '.');
    const slug = existsSync(path.join(folder, 'site.json')) ? readJson(path.join(folder, 'site.json'))?.slug : given;
    if (!slug)
        throw Error(`name a site: its slug, or a folder with a site.json (${USAGE})`);
    const { sites } = await call('GET', '/sites');
    const site = siteOfSlug(sites, slug);
    if (!site)
        throw Error(`no site of this account is at "${slug}"`);
    return site;
}

/**
 * Deploy a folder from this computer → the platform's answer ({ deploymentId, target, url, previewUrl, branchUrl }).
 * A folder with no `site.json` becomes a site first, and gets one naming its slug. A folder whose `site.json` names a
 * slug that no site of the account holds (a repository cloned to a new machine, a site written by hand) becomes the
 * site at that slug, and its `site.json` stays as written.
 */
export async function deployFolder(call, dir, { prod = false, branch = null, commit = null, log = () => {} } = {}) {
    let manifest = readJson(path.join(dir, 'site.json'));
    let site;
    const name = path.basename(path.resolve(dir));
    if (!manifest?.slug) {
        site = (await call('POST', '/sites', { name, slug: name })).site;
        manifest = { v: 1, slug: site.slug, description: null, status: 'active', resources: [], domains: [] };
        writeFileSync(path.join(dir, 'site.json'), JSON.stringify(manifest, null, 2) + '\n');
        log(`made the site ${site.slug}: ${site.url} (site.json written)`);
    }
    else {
        const { sites } = await call('GET', '/sites');
        site = siteOfSlug(sites, manifest.slug);
        if (!site) {
            site = (await call('POST', '/sites', { name, slug: manifest.slug })).site;
            if (site.slug !== manifest.slug) {
                await call('DELETE', `/sites/${encodeURIComponent(site.id)}`);
                throw Error(`the slug "${manifest.slug}" of site.json is taken: another account or folder holds it; name a free slug in site.json, or archive the other site`);
            }
            log(`made the site ${site.slug}: ${site.url} (from site.json)`);
        }
    }
    const lines = [];
    const built = await buildFolder(dir, { log: line => { lines.push(line); log(line); } });
    const git = gitState(dir);
    const onBranch = branch ?? git.branch;
    // A commit named by hand is the person's word: whether the files match it is not known.
    const at = commit ? { commit, dirty: null } : { commit: git.commit, dirty: git.dirty };
    if (at.commit)
        log(`commit ${commitText(at)}`);
    const files = await uploadSiteFiles(call, site.id, built.files, { log: line => { lines.push(line); log(line); } });
    return call('POST', `/sites/${encodeURIComponent(site.id)}/deploy`, {
        files,
        ...(built.entry ? { entry: built.entry } : {}),
        spaFallback: built.spaFallback,
        ...(built.hostRedirects ? { hostRedirects: built.hostRedirects } : {}),
        ...(Array.isArray(manifest.schedules) ? { schedules: manifest.schedules } : {}),
        target: prod ? 'production' : 'preview',
        source: 'cli',
        framework: built.plan.framework,
        ...(onBranch ? { branch: onBranch } : {}),
        ...(at.commit ? { commit: at.commit } : {}),
        ...(typeof at.dirty === 'boolean' ? { dirty: at.dirty } : {}),
        log: lines.slice(-200),
    });
}

/**
 * The builder: claim each queued build of the account, clone its commit, build it here and upload the output into
 * the record it claimed. A failure is written to the deploy's log and ends that build. → [{ deploymentId, ok, … }].
 * The account key reaches git only through the clone's own environment (an http header), never its arguments.
 */
export async function runQueuedBuilds({ call, key, builder = `host ${os.hostname()}`, log = () => {} }) {
    const { builds } = await call('GET', '/sites/builds');
    const done = [];
    for (const b of builds) {
        let claim;
        try {
            claim = await call('POST', `/sites/${encodeURIComponent(b.siteId)}/deployments/${encodeURIComponent(b.deploymentId)}/claim`, { builder });
        }
        catch (e) {
            if (e.status === 409)
                continue; // another builder has it
            throw e;
        }
        const work = mkdtempSync(path.join(os.tmpdir(), 'commandagi-site-build-'));
        const lines = [];
        const say = line => { lines.push(line); log(`${b.slug}: ${line}`); };
        const flush = async (failed) => {
            const batch = lines.splice(0);
            if (batch.length || failed)
                await call('POST', `/sites/${encodeURIComponent(b.siteId)}/deployments/${encodeURIComponent(b.deploymentId)}/log`, { lines: batch, ...(failed ? { failed } : {}) });
        };
        try {
            const plan = claim.build ?? {};
            if (!plan.cloneUrl || !b.commit)
                throw Error('the build names no repository and commit to clone');
            const auth = Buffer.from(`commandagi:${key}`).toString('base64');
            const gitEnv = { ...buildEnv(), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${auth}` };
            say(`clone ${plan.cloneUrl} at ${b.commit.slice(0, 7)}`);
            await sh(`git clone --quiet --no-checkout ${JSON.stringify(plan.cloneUrl)} src`, { cwd: work, env: gitEnv, log: say });
            await sh(`git -c advice.detachedHead=false checkout --quiet ${JSON.stringify(b.commit)}`, { cwd: path.join(work, 'src'), env: gitEnv, log: say });
            const dir = path.join(work, 'src', plan.under || '');
            await flush();
            const built = await buildFolder(dir, { env: claim.env ?? {}, log: say });
            const files = await uploadSiteFiles(call, b.siteId, built.files, { log: say });
            const answer = await call('POST', `/sites/${encodeURIComponent(b.siteId)}/deploy`, {
                deploymentId: b.deploymentId,
                files,
                ...(built.entry ? { entry: built.entry } : {}),
                spaFallback: built.spaFallback,
                ...(built.hostRedirects ? { hostRedirects: built.hostRedirects } : {}),
                framework: built.plan.framework,
                log: lines.splice(0).slice(-500),
            });
            done.push({ deploymentId: b.deploymentId, ok: true, ...answer });
        }
        catch (e) {
            await flush(String(e?.message ?? e).slice(0, 2000)).catch(() => {});
            done.push({ deploymentId: b.deploymentId, ok: false, error: String(e?.message ?? e) });
        }
        finally {
            rmSync(work, { recursive: true, force: true });
        }
    }
    return done;
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
/** One KV part: at most 1000 pairs and 4 MiB of JSON (the platform's bounds: api-worker sites/imports.ts). */
const KV_PART = { pairs: 1000, bytes: 4 * 1024 * 1024 };

/** The pairs of a KV file: wrangler's bulk form `[{ key, value, … }]`, or an object `{ key: value }`. */
function kvPairs(text) {
    const json = JSON.parse(text);
    if (Array.isArray(json)) return json;
    if (json && typeof json === 'object') return Object.entries(json).map(([key, value]) => ({ key, value: typeof value === 'string' ? value : JSON.stringify(value) }));
    throw Error('a KV file is [{ "key": …, "value": … }] or { "key": "value" }');
}

/** The objects of a URL list: `[{ key, url }]`, or lines `url` or `key url`. */
function urlObjects(text) {
    const t = text.trim();
    if (t.startsWith('[')) return JSON.parse(t).map(o => ({ key: String(o.key ?? new URL(o.url).pathname.slice(1)), url: String(o.url) }));
    return t.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => {
        const [a, b] = l.split(/\s+/);
        return b ? { key: a, url: b } : { key: decodeURIComponent(new URL(a).pathname.slice(1)), url: a };
    });
}

/**
 * Import data into a site's resources (docs/site-hosting.md § importing data) → one result per kind. Each source is
 * split into parts here and sent in order; the platform keeps how many are done, so a second run of the same source
 * goes on at the first part not done.
 */
export async function importSiteData(call, site, { d1, kv, r2, r2Urls } = {}, { cwd = process.cwd(), log = () => {} } = {}) {
    const results = [];
    const route = `/sites/${encodeURIComponent(site.id)}/imports`;
    const run = async (kind, name, digest, parts, send, extra = {}) => {
        const { import: imp, next, piece = 0, pieceBytes, singleBytes } = await call('POST', route, { kind, name, digest, parts: parts.length, ...extra });
        if (next > 0 && next < parts.length) log(`${kind} ${name}: ${next} of ${parts.length} parts were done before; going on`);
        const begun = { route: `${route}/${imp.id}/parts/${next}`, piece, pieceBytes, singleBytes };
        let doc = imp;
        for (let n = next; n < parts.length; n++) {
            doc = (await send(`${route}/${imp.id}/parts/${n}`, parts[n], begun)).import;
            log(`${kind} ${name}: part ${n + 1} of ${parts.length}`);
        }
        results.push({ kind, name, id: imp.id, status: doc.status, parts: parts.length, items: doc.items });
    };
    if (d1) {
        const text = readFileSync(path.resolve(cwd, d1), 'utf8');
        const { statements, dropped } = d1Statements(text);
        if (dropped.length) log(`d1 ${d1}: left out ${dropped.length} statement(s) D1 refuses: ${[...new Set(dropped.map(x => x.split(/\s+/)[0].toUpperCase()))].join(', ')}`);
        if (!statements.length) throw Error(`${d1} holds no SQL statement`);
        await run('d1', path.basename(d1), sha256(text), sqlParts(statements), (r, statements) => call('PUT', r, { statements }), { bytes: Buffer.byteLength(text) });
    }
    if (kv) {
        const text = readFileSync(path.resolve(cwd, kv), 'utf8');
        const pairs = kvPairs(text);
        const parts = [];
        let part = [], bytes = 0;
        for (const p of pairs) {
            const b = Buffer.byteLength(JSON.stringify(p));
            if (part.length && (part.length >= KV_PART.pairs || bytes + b > KV_PART.bytes)) { parts.push(part); part = []; bytes = 0; }
            part.push(p);
            bytes += b;
        }
        if (part.length) parts.push(part);
        if (!parts.length) throw Error(`${kv} holds no pair`);
        await run('kv', path.basename(kv), sha256(text), parts, (r, pairs) => call('PUT', r, { pairs }));
    }
    if (r2) {
        const dir = path.resolve(cwd, r2);
        const keys = walk(dir).sort();
        if (!keys.length) throw Error(`${r2} holds no file`);
        const objects = keys.map(key => {
            const bytes = readFileSync(path.join(dir, key));
            return { key, size: bytes.length, sha: sha256(bytes) };
        });
        const digest = sha256(objects.map(o => `${o.key}\t${o.size}\t${o.sha}`).join('\n'));
        // An object over what one request carries goes in pieces (R2's multipart upload), each read from the file
        // as it is sent; the platform keeps the pieces done, so a second run goes on at the first piece not done.
        const send = async (r, o, begun) => {
            const file = path.join(dir, o.key);
            if (o.size <= begun.singleBytes)
                return call.bytes('PUT', r, readFileSync(file));
            const pieces = Math.ceil(o.size / begun.pieceBytes);
            let out;
            for (let i = r === begun.route ? begun.piece : 0; i < pieces; i++) {
                const start = i * begun.pieceBytes;
                const bytes = Buffer.alloc(Math.min(begun.pieceBytes, o.size - start));
                const fd = openSync(file, 'r');
                try { readSync(fd, bytes, 0, bytes.length, start); } finally { closeSync(fd); }
                out = await call.bytes('PUT', `${r}?piece=${i}`, bytes);
                log(`r2 ${o.key}: piece ${i + 1} of ${pieces}`);
            }
            return out;
        };
        await run('r2', path.basename(dir), digest, objects, send, { objects: objects.map(({ key, size }) => ({ key, size })) });
    }
    if (r2Urls) {
        const text = readFileSync(path.resolve(cwd, r2Urls), 'utf8');
        const objects = urlObjects(text);
        if (!objects.length) throw Error(`${r2Urls} names no address`);
        await run('r2', path.basename(r2Urls), sha256(JSON.stringify(objects)), objects, r => call('PUT', r, {}), { objects });
    }
    return results;
}

/** `commandagi sites …`. `account` → { api, key } of the account this computer acts as. */
export async function sitesCli(argv, { account, write = v => process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`), cwd = process.cwd(), log = line => process.stderr.write(`${line}\n`), readValue = readStdinValue } = {}) {
    const [cmd, ...rest] = argv;
    // A help flag is answered before anything is signed in or touched: `deploy --help` once deployed the folder it
    // was run in, because the flag filter left no folder word (2026-11-12).
    if (!cmd || cmd === 'help' || argv.some(a => a === '--help' || a === '-h')) {
        write(USAGE);
        return { usage: USAGE };
    }
    if (cmd === 'deploy') {
        const unknown = rest.filter((a, i) => a.startsWith('-') && !['--prod', '--branch', '--commit'].includes(a) && !['--branch', '--commit'].includes(rest[i - 1]));
        if (unknown.length) throw Error(`commandagi sites deploy: unknown ${unknown.join(', ')} (${USAGE})`);
    }
    const { api, key } = await account();
    if (!key)
        throw Error('this computer is not signed in to an account: run `commandagi daemon start` and sign in (or set COMMANDAGI_API_KEY)');
    const call = platformClient({ api, key });
    const args = words(rest);
    if (cmd === 'new') {
        const template = flag(rest, 'from');
        if (!args[0] || !template)
            throw Error('commandagi sites new <name> --from <template> [--slug S] (the templates: commandagi sites templates)');
        const r = await call('POST', '/sites', { name: args[0], template, ...(flag(rest, 'slug') ? { slug: flag(rest, 'slug') } : {}) });
        const copied = `folder: ${r.site.folder} (${r.template.files} files from ${template})`;
        // A template is deployed as a preview: production is the person's next act (the site's page, or `deploy --prod`).
        write(r.deploy ? `preview: ${r.deploy.previewUrl}\n${copied}\nnot public yet: publish it from the site's page, or run \`commandagi sites deploy --prod\``  : `${copied}\nnot deployed: ${r.message}`);
        return r;
    }
    if (cmd === 'templates') {
        const { templates } = await call('GET', '/sites/templates');
        write(templates.map(t => ({ name: t.name, description: t.description, licence: t.licence, address: t.address })));
        return templates;
    }
    if (cmd === 'deploy') {
        const dir = path.resolve(cwd, args[0] ?? '.');
        const commit = flag(rest, 'commit') ?? null;
        if (commit !== null && !/^[0-9a-f]{4,64}$/i.test(commit))
            throw Error(`commandagi sites deploy: --commit takes a git sha, not "${commit}"`);
        const r = await deployFolder(call, dir, { prod: rest.includes('--prod'), branch: flag(rest, 'branch') ?? null, commit, log });
        write(r.target === 'production' ? `live: ${r.url}` : `preview: ${r.branchUrl ?? r.previewUrl}`);
        return r;
    }
    if (cmd === 'list') {
        const { sites } = await call('GET', '/sites');
        write(sites.map(s => ({ slug: s.slug, url: s.url, folder: s.folder, status: s.status, live: s.activeDeploymentId })));
        return sites;
    }
    if (cmd === 'deploys') {
        const site = await findSite(call, args[0], cwd);
        const { deployments } = await call('GET', `/sites/${site.id}`);
        write(deployments.length
            ? deployments.map(d => [d.id.slice(0, 8), d.status.padEnd(10), d.target.padEnd(10), (d.branch ?? '-').padEnd(16), commitText(d).padEnd(15), new Date(d.createdAt).toISOString().slice(0, 16).replace('T', ' ')].join('  ')).join('\n')
            : `${site.slug} has no deploy`);
        return deployments;
    }
    if (cmd === 'logs') {
        const site = await findSite(call, args[0], cwd);
        const deploy = args[1] ?? (await call('GET', `/sites/${site.id}`)).deployments[0]?.id;
        if (!deploy)
            throw Error(`${site.slug} has no deploy`);
        const id = deploy.length < 36 ? (await call('GET', `/sites/${site.id}`)).deployments.find(d => d.id.startsWith(deploy))?.id ?? deploy : deploy;
        const { log } = await call('GET', `/sites/${site.id}/deployments/${encodeURIComponent(id)}/log`);
        write(String(log).trimEnd());
        return log;
    }
    if (cmd === 'rollback') {
        const site = await findSite(call, args[0], cwd);
        if (!args[1])
            throw Error('commandagi sites rollback <site> <deploy>');
        const detail = await call('GET', `/sites/${site.id}`);
        const id = detail.deployments.find(d => d.id.startsWith(args[1]))?.id ?? args[1];
        const r = await call('POST', `/sites/${site.id}/deployments/${encodeURIComponent(id)}/rollback`);
        write(`live: ${r.url} (the build of ${id.slice(0, 8)})`);
        return r;
    }
    if (cmd === 'archive') {
        const site = await findSite(call, args[0], cwd);
        const { archive } = await call('POST', `/sites/${site.id}/archive`);
        write(`archived: ${archive.folder} (slug ${archive.slug} is free)\nbuild kept: ${archive.bundle ?? 'none (never deployed)'}${archive.domains.length ? `\nhostnames freed, to connect to another site: ${archive.domains.join(' ')}` : ''}`);
        return archive;
    }
    if (cmd === 'domains') {
        const site = await findSite(call, args[0], cwd);
        const [, sub, host] = args;
        const { domains } = await call('GET', `/sites/${site.id}/domains`);
        const row = host && domains.find(d => d.hostname === host.toLowerCase());
        if (!sub) {
            write(domains.map(d => ({ hostname: d.hostname, status: d.status, tls: d.sslStatus, ...(d.statusReason ? { reason: d.statusReason } : {}), ...(d.records ? { add: recordsText(d.records) } : {}) })));
            return domains;
        }
        if (sub === 'add') {
            const r = await call('POST', `/sites/${site.id}/domains`, { hostname: host });
            write(`${recordsText(r.instructions)}\nthen: commandagi sites domains ${site.slug} refresh ${host}`);
            return r;
        }
        if (sub === 'connect') {
            const file = flag(rest, 'file');
            const hostnames = [...args.slice(2), ...(file ? readFileSync(path.resolve(cwd, file), 'utf8').split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(Boolean) : [])];
            if (!hostnames.length)
                throw Error('commandagi sites domains <site> connect <host…> [--provider cloudflare] [--file F] [--wait]');
            const r = await call('POST', `/sites/${site.id}/domains/connect`, { hostnames, ...(flag(rest, 'provider') ? { provider: flag(rest, 'provider') } : {}) });
            write(r.results.map(connectLine).join('\n'));
            if (rest.includes('--wait')) {
                // The worker also reads each pending hostname on its own (1, 5, 15 minutes, then hourly); this loop
                // asks now and every 15 s, until each is active or failed, or --timeout minutes (default 10) pass.
                const minutes = Number(flag(rest, 'timeout') ?? 10);
                const pending = new Set(r.results.filter(x => x.ok && x.status !== 'active').map(x => x.hostname));
                for (let i = 0, end = Date.now() + minutes * 60000; pending.size && Date.now() < end; i++) {
                    if (i) await new Promise(res => setTimeout(res, 15000));
                    const now = (await call('GET', `/sites/${site.id}/domains`)).domains;
                    for (const d of now.filter(d => pending.has(d.hostname))) {
                        const s = d.status === 'failed' ? d : await call('POST', `/sites/${site.id}/domains/${d.id}/refresh`).catch(() => null);
                        if (s?.status === 'active') {
                            pending.delete(d.hostname);
                            log(`${d.hostname}: active`);
                        } else if (s?.status === 'failed') {
                            pending.delete(d.hostname);
                            write(`${d.hostname}: failed: ${d.statusReason}`);
                        }
                    }
                }
                if (pending.size)
                    write(`still pending after ${minutes} minutes: ${[...pending].join(', ')} (the platform keeps checking them; commandagi sites domains ${site.slug} shows their state)`);
            }
            return r;
        }
        if (sub === 'undo') {
            const r = await call('POST', `/sites/${site.id}/domains/${encodeURIComponent(host.toLowerCase())}/undo`);
            write(`${host}: ${r.restored} records put back${r.skipped?.length ? `; left as they are (changed since): ${r.skipped.join(', ')}` : ''}`);
            return r;
        }
        if (sub === 'setup') {
            const r = await call('GET', `/sites/${site.id}/domains/${encodeURIComponent(host.toLowerCase())}/setup`);
            if (r.path === 'one-click')
                write(`one-click setup at ${r.oneClick.providerName}: open this page and approve the change\n\n${r.oneClick.url}\n`);
            else if (r.path === 'cloudflare')
                write(`the connected Cloudflare token edits ${r.cloudflare.zone}: commandagi sites domains ${site.slug} connect ${host}`);
            else
                write(`${recordsText(r.records)}\nor connect Cloudflare (commandagi sites dns connect cloudflare)\nthen: commandagi sites domains ${site.slug} refresh ${host}`);
            return r;
        }
        if (!row)
            throw Error(`${host} is not a domain of ${site.slug}`);
        if (sub === 'refresh')
            return write(await call('POST', `/sites/${site.id}/domains/${row.id}/refresh`));
        if (sub === 'rm')
            return write(await call('DELETE', `/sites/${site.id}/domains/${row.id}`));
        throw Error('commandagi sites domains <site> [add|rm|refresh|undo|setup <host> | connect <host…>]');
    }
    if (cmd === 'dns') {
        const [sub, provider = 'cloudflare'] = args;
        if (sub === 'zones') {
            const r = await call('GET', '/sites/dns/zones');
            if (!r.connected)
                write(`no DNS provider is connected: commandagi sites dns connect cloudflare`);
            else
                write(r.zones.map(z => ({ zone: z.name, provider: z.provider, editsDns: z.canEdit, status: z.status })));
            return r;
        }
        if (sub !== 'connect')
            throw Error('commandagi sites dns connect cloudflare [--token-file F] | dns zones');
        if (provider !== 'cloudflare')
            throw Error(`there is no DNS provider "${provider}" (known: cloudflare)`);
        const file = flag(rest, 'token-file');
        let token = file ? readFileSync(path.resolve(cwd, file), 'utf8').trim() : (process.env.CLOUDFLARE_DNS_TOKEN ?? '').trim();
        if (!token) {
            write(`Connect Cloudflare:\n\n${stepsText(cloudflareSteps())}`);
            token = await readSecret('paste the token: ');
        }
        if (!token)
            throw Error('no token: paste the token, or pass --token-file F');
        const r = await call('POST', '/sites/dns/connect', { provider, token });
        write(`connected ${r.connection.label}\n${r.zones.map(z => `  ${z.name}${z.canEdit ? '' : ' (cannot edit DNS: not connectable)'}`).join('\n')}\nthen: commandagi sites domains <site> connect <host…>`);
        return r;
    }
    if (cmd === 'resources') {
        const site = await findSite(call, args[0], cwd);
        const [, sub, which] = args;
        const { resources } = await call('GET', `/sites/${site.id}/resources`);
        if (!sub) {
            write(resources.map(r => ({ id: r.id, kind: r.kind, binding: r.binding, name: r.name })));
            return resources;
        }
        if (sub === 'add') {
            if (!['d1', 'r2', 'kv'].includes(which))
                throw Error('commandagi sites resources <site> add d1|r2|kv [--location wnam|enam|weur|eeur|apac|oc]');
            const location = flag(rest, 'location');
            const r = await call('POST', `/sites/${site.id}/resources`, { kind: which, ...(location ? { location } : {}) });
            // The binding is a Worker object (`env.KV`), so a deploy is what attaches it: say so.
            write(`${r.resource.kind} ${r.resource.name}${r.resource.location ? ` in ${r.resource.location}` : ''} bound as env.${r.resource.binding}\nthen: commandagi sites deploy --prod (the next deploy carries the binding)`);
            return r;
        }
        if (sub === 'rm') {
            const row = resources.find(r => r.id === which || r.kind === which || r.binding === which);
            if (!row)
                throw Error(`${which} is not a resource of ${site.slug}`);
            return write(await call('DELETE', `/sites/${site.id}/resources/${row.id}`));
        }
        throw Error('commandagi sites resources <site> [add d1|r2|kv [--location L] | rm <kind|binding|id>]');
    }
    if (cmd === 'env') {
        const site = await findSite(call, args[0], cwd);
        const [, sub, pair] = args;
        const target = flag(rest, 'target') ?? null;
        if (!sub) {
            const { env } = await call('GET', `/sites/${site.id}/env`);
            write(env.map(v => ({ key: v.key, value: v.value, secret: v.isSecret, target: v.target ?? 'all' })));
            return env;
        }
        if (sub === 'set' && pair?.includes('=')) {
            const at = pair.indexOf('=');
            return write(await call('PUT', `/sites/${site.id}/env`, { key: pair.slice(0, at), value: pair.slice(at + 1), secret: rest.includes('--secret'), target }));
        }
        // A value that must not be an argument (it shows in the process list and the shell's history): read from a file
        // or from stdin (`-`). One line end at the end is dropped, as `echo` and editors add it.
        const file = flag(rest, 'from-file');
        if (sub === 'set' && pair && (file || args[3] === '-')) {
            const raw = file ? readFileSync(path.resolve(cwd, file), 'utf8') : await readValue(`${pair}: `);
            const value = raw.replace(/\r?\n$/, '');
            return write(await call('PUT', `/sites/${site.id}/env`, { key: pair, value, secret: rest.includes('--secret'), target }));
        }
        if (sub === 'rm' && pair)
            return write(await call('DELETE', `/sites/${site.id}/env/${encodeURIComponent(pair)}${target ? `?target=${target}` : ''}`));
        throw Error('commandagi sites env <site> [set K=V | set K --from-file F | set K - (stdin)] [--secret] [--target production|preview] | rm K [--target T]]');
    }
    if (cmd === 'schedules') {
        const site = await findSite(call, args[0], cwd);
        if (args[1] === 'run') {
            const r = await call('POST', `/sites/${site.id}/schedules/run`, args.length > 2 ? { cron: args.slice(2).join(' ') } : {});
            write(`"${r.cron}": ${r.status} in ${r.ms} ms${r.error ? `\n${r.error}` : ''}`);
            return r;
        }
        const day = flag(rest, 'day');
        const r = await call('GET', `/sites/${site.id}/schedules${day ? `?day=${day}` : ''}`);
        write(r.schedules.length
            ? r.schedules.map(x => `"${x.cron}" next ${new Date(x.nextAt).toISOString()}${x.lastAt ? `, last ${new Date(x.lastAt).toISOString()} ${x.lastStatus}` : ''}`).join('\n')
            : `${site.slug} has no schedules: name them in site.json ("schedules": ["0 16 * * *"]) and deploy --prod`);
        write(r.log ? `\n${r.day}:\n${String(r.log).trimEnd()}` : `\nno runs on ${r.day}${r.days.length ? ` (days with runs: ${r.days.slice(0, 7).join(' ')})` : ''}`);
        return r;
    }
    if (cmd === 'import') {
        const site = await findSite(call, args[0], cwd);
        const sources = { d1: flag(rest, 'd1'), kv: flag(rest, 'kv'), r2: flag(rest, 'r2'), r2Urls: flag(rest, 'r2-urls') };
        if (!Object.values(sources).some(Boolean))
            throw Error('commandagi sites import <site> [--d1 dump.sql] [--kv kv.json] [--r2 <folder>] [--r2-urls urls.json]');
        const results = await importSiteData(call, site, sources, { cwd, log });
        write(results.map(r => `${r.kind} ${r.name}: ${r.status}, ${r.items} ${r.kind === 'd1' ? 'statements' : r.kind === 'kv' ? 'pairs' : 'objects'} in ${r.parts} part${r.parts === 1 ? '' : 's'} (import ${r.id})`).join('\n'));
        return results;
    }
    if (cmd === 'build') {
        const once = async () => {
            const done = await runQueuedBuilds({ call, key, log });
            for (const d of done)
                write(d.ok ? `${d.deploymentId.slice(0, 8)}: ${d.target === 'production' ? `live at ${d.url}` : `ready at ${d.branchUrl ?? d.previewUrl}`}` : `${d.deploymentId.slice(0, 8)}: failed: ${d.error}`);
            return done;
        };
        if (!rest.includes('--watch'))
            return once();
        for (;;) {
            await once().catch(e => log(`builder: ${e.message}`));
            await new Promise(r => setTimeout(r, 15_000));
        }
    }
    throw Error(USAGE);
}
