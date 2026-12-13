/**
 * API keys and service accounts from this computer (`commandagi keys`, the MCP tools keys_create, keys_list and
 * keys_revoke; docs/api-worker.md § keys as one act). A key is minted by the platform and written straight into a
 * gitignored env file as `VAR=value`, so it never moves through a browser, a chat or a clipboard, and the value is
 * never printed, logged or answered: only its id and prefix are.
 *
 * Authority: the host's own key (host.json, scope `operator`) asks first. When that key does not reach the act (an
 * org's service account needs `share`), the person is asked for that one act and nothing waits: `POST /keys/requests`
 * records it and notifies the person, and the call answers at once with the request (`state: 'pending'`). The person
 * approves it later, from any device, on the consent page in their own session. The same key then collects it
 * (`resume`: `POST /keys/requests/:id/collect`): the platform does the act once, as the person, and the key goes from
 * the platform into the file. The person's session never reaches this computer, and the host's key is never widened.
 *
 * `--with-key <file>[:<VAR>]` (`readWithKey`): a key the caller already holds, of any principal (a person's, an
 * agent's, an org's), asks in place of the host's key. The platform judges it as it judges any key: its principal's
 * role and its scopes, and a key it mints is never wider nor longer-lived than it. Only when it does not reach the act
 * is the person asked, and a `*` key of that person is not: their approval would add nothing, so the refusal stands.
 */
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, existsSync, realpathSync } from 'node:fs';
import { chmod, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { retryingFetch } from './account.mjs';

const REQUEST = /^kar_[A-Za-z0-9]{1,64}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const DEFAULT_VAR = 'COMMANDAGI_API_KEY';

/** `me`, `user:<id>` (an account the key's holder manages), `agent:<id>` or `org:<id>`: the principal a key is for. */
export function readFor(value) {
    if (value === 'me' || /^(user|agent|org):[A-Za-z0-9._@:-]{1,128}$/.test(String(value ?? '')))
        return value;
    throw Error(`--for takes me, user:<id>, org:<id> or agent:<id>, not ${value ?? 'nothing'}`);
}

/** `<file>[:<VAR>]` → { file (as written), name }. The variable is COMMANDAGI_API_KEY unless named. */
export function splitVar(spec) {
    const i = spec.lastIndexOf(':');
    const named = i > 0 && VAR.test(spec.slice(i + 1));
    return { file: named ? spec.slice(0, i) : spec, name: named ? spec.slice(i + 1) : DEFAULT_VAR };
}

/** `<file>[:<VAR>]` → { file (absolute), name }. The variable is COMMANDAGI_API_KEY unless named. */
export function readInto(spec, cwd = process.cwd()) {
    if (typeof spec !== 'string' || !spec)
        throw Error('--into names the env file the key goes into: <file>[:<VAR>]');
    const { file, name } = splitVar(spec);
    return { file: path.resolve(cwd, file), name };
}

/**
 * `2027-01-01`, an ISO time, or `never` → ms, or null for never. Not given: undefined, and the key expires no later
 * than the key that mints it (a host key from a sign-in lasts 90 days; `never` from it is refused as wider).
 */
export function readExpires(value) {
    if (value === undefined)
        return undefined;
    if (value === 'never')
        return null;
    const t = Date.parse(String(value));
    if (!Number.isFinite(t))
        throw Error(`--expires takes a date (2027-01-01), an ISO time or never, not ${value}`);
    if (t <= Date.now())
        throw Error(`--expires is in the past: ${value}`);
    return t;
}

const git = (args, cwd) => new Promise(resolve => execFile('git', args, { cwd }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 2) : 0, stdout, stderr })));

/**
 * Refuse a key file git would let anyone commit: a file of a working tree must be ignored (and not tracked, which
 * check-ignore answers as not ignored). A file outside every working tree is no repository's, so nothing commits it.
 */
export async function refuseUnignored(file) {
    let dir = path.dirname(file);
    while (!existsSync(dir))
        dir = path.dirname(dir);
    const top = await git(['rev-parse', '--show-toplevel'], dir);
    if (top.code !== 0)
        return { repository: null };
    const ignored = await git(['check-ignore', '-q', '--', file], dir);
    if (ignored.code === 0)
        return { repository: top.stdout.trim() };
    if (ignored.code === 1)
        throw Object.assign(Error(`${file} is not ignored by git (in ${top.stdout.trim()}): a key there could be committed. Add it to .gitignore, or name an ignored file`), { status: 409 });
    throw Error(`git could not say whether ${file} is ignored: ${ignored.stderr.trim()}`);
}

/**
 * Put `name=value` into an env file: the line that sets `name` is replaced (later ones that set it again are dropped),
 * else the line is added at the end. A new file is made 0600; an existing one keeps its mode. The file is replaced
 * whole (written beside it, then renamed), so a reader never sees half of it.
 */
export async function writeEnvVar(file, name, value) {
    if (!VAR.test(name))
        throw Error(`${name} is not an env variable name`);
    if (/[\r\n]/.test(value))
        throw Error('a value with a line break is not written');
    const before = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    const sets = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
    let replaced = false;
    const lines = (before ?? '').split('\n');
    const out = [];
    for (const line of lines) {
        if (!sets.test(line)) {
            out.push(line);
            continue;
        }
        if (!replaced)
            out.push(`${name}=${value}`);
        replaced = true;
    }
    if (!replaced) {
        if (out.length && out[out.length - 1] === '')
            out.pop();
        out.push(`${name}=${value}`, '');
    }
    const mode = before === null ? 0o600 : (await stat(file)).mode & 0o777;
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
    const h = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
        await h.writeFile(out.join('\n'));
    }
    finally {
        await h.close();
    }
    try {
        await chmod(tmp, mode);
        await rename(tmp, file);
    }
    catch (e) {
        await unlink(tmp).catch(() => { });
        throw e;
    }
    return { replaced, created: before === null };
}

/** Open a page in the person's browser: $BROWSER when set, else the system's opener. */
export function openInBrowser(url, env = process.env) {
    const [cmd, ...args] = env.BROWSER ? [env.BROWSER, url] : process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
    try {
        spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => { }).unref();
    }
    catch { /* the URL is printed too: the person can open it */ }
}

/** A door of `/keys` with the host's key. → { status, body }. */
async function hostCall({ api, apiKey, fetch: doFetch = globalThis.fetch }, method, p, body) {
    if (!apiKey)
        return { status: 401, body: { error: 'not signed in' } };
    const r = await retryingFetch(doFetch)(`${api}/v1${p}`, { method, headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
}

/**
 * The key in `<file>[:<VAR>]` (VAR: COMMANDAGI_API_KEY unless named), for a call that asks with it in place of the
 * host's key. The value stays in this process: it is never printed. → { apiKey, by } (by: where it was read).
 */
export async function readWithKey(spec, cwd = process.cwd()) {
    if (typeof spec !== 'string' || !spec)
        throw Error('--with-key names the env file that holds the key: <file>[:<VAR>]');
    return readKeyIn(readInto(spec, cwd));
}

/** The key that `name` sets in `file` (absolute), as {@link readWithKey} answers it; `shown`: the file as errors name it. */
export async function readKeyIn({ file, name, shown = file }) {
    const text = await readFile(file, 'utf8').catch(e => { throw Error(`with-key: ${shown} cannot be read (${e.code ?? e.message})`); });
    const sets = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`, 'm');
    const value = sets.exec(text)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!value)
        throw Error(`with-key: ${shown} sets no ${name}`);
    return { apiKey: value, by: `key in ${path.basename(file)}:${name}` };
}

const failure = ({ status, body }) => Object.assign(Error(`the platform refused (${status}${body?.error ? `: ${body.error}` : ''}${body?.reason ? `, ${body.reason}` : ''}${body?.detail ? `: ${body.detail}` : ''})`), { status });

/** A key act the person was asked for and has not answered: the call answers this, and does nothing more. */
export class PendingAct {
    constructor({ request, approveAt, expiresAt }, by) {
        Object.assign(this, { state: 'pending', request, approveAt: approveAt ?? null, expiresAt: expiresAt ?? null, by });
    }
}

/** `--resume <request>`: a request id the platform answered. */
export function readResume(value) {
    if (value === undefined || value === null)
        return undefined;
    if (!REQUEST.test(String(value)))
        throw Error(`--resume takes the request a pending act answered (kar_…), not ${value}`);
    return value;
}

/**
 * The act with the host's key, else, when that key does not reach it (403) and `stepUp` allows, a request to the person
 * that the call does not wait for. `resume`: collect that request instead, with the same key. → { status, body, by },
 * or a {@link PendingAct} (by: `host key`, the `--with-key` key's place, or `person (one act)`).
 */
async function act(platform, method, p, body, { stepUp = true, required, resume, askBody = body } = {}) {
    const by = platform.by ?? 'host key';
    if (resume) {
        const r = await hostCall(platform, 'POST', `/keys/requests/${resume}/collect`);
        return r.status === 202 ? new PendingAct({ request: resume, expiresAt: r.body.expiresAt }, by) : { ...r, by: 'person (one act)' };
    }
    const first = await hostCall(platform, method, p, body);
    if (first.status !== 403 || !stepUp)
        return { ...first, by };
    // `required`: the scopes the person may not uncheck on the consent page (the others they may).
    const asked = await hostCall(platform, 'POST', '/keys/requests', { act: { method, path: p, ...(askBody !== undefined ? { body: askBody } : {}), ...(required?.length ? { required } : {}) } });
    if (asked.status !== 202)
        throw failure(asked.body?.error === 'asking_adds_nothing' ? first : asked);
    return new PendingAct(asked.body, by);
}

/**
 * A key for one act, held in memory for that act only: made (the host key, else the person approves it and `resume`
 * collects it), handed to `use`, then revoked. It is never written to a file, host.json included, and never replaces
 * the account key (account.mjs refuses to keep it). It expires on its own after `ttlMs` if the revoke cannot be made; a
 * key the person approves is made when it is collected, so it expires within a day of the ask at most.
 * → what `use` answers, or a {@link PendingAct}.
 */
export async function withOneUseKey(platform, { name, scopes, ttlMs = 10 * 60_000, stepUp = true, resume }, use) {
    // Asked of the person, the key is made when it is collected, up to a day later (the request's life).
    const body = life => ({ for: 'me', name, scopes, expiresAt: Date.now() + life });
    const r = await act(platform, 'POST', '/keys', body(ttlMs), { stepUp, resume, askBody: body(24 * 3600_000 + ttlMs) });
    if (r instanceof PendingAct)
        return r;
    if (r.status !== 200 || typeof r.body.key !== 'string')
        throw failure(r);
    try {
        return await use(r.body.key);
    }
    finally {
        await hostCall(platform, 'DELETE', `/keys/${r.body.id}`).catch(() => { });
    }
}

/** What a key is named by default: where it is kept, so a listing says where to look. */
const defaultName = (into) => `${path.basename(into.file)}:${into.name} on ${os.hostname()}`.slice(0, 120);

/**
 * Mint a key and write it into an ignored env file. The file is checked before anything is minted, so a refused file
 * costs nothing. `required`: the scopes the key is useless without; when the person approves the act, they may uncheck
 * the others, and `scopes` in the answer is what the key holds. `resume`: collect a request the person was asked (the
 * key's other fields were in it). → { id, prefix, for, serviceAccount?, scopes, file, var, by, replaced } — never the
 * value — or a {@link PendingAct} with the file and the variable it is for.
 */
export async function createKeyInto(platform, { for: forWhom, serviceAccount, role, scopes, required, expiresAt, drivePaths, name, into, stepUp = true, resume, beforeWrite = async () => { } }) {
    if (resume) {
        const resolved = { ...into, file: existsSync(into.file) ? realpathSync(into.file) : into.file };
        await refuseUnignored(resolved.file);
        return writeMinted(await act(platform, 'POST', '/keys', undefined, { resume }), resolved, into, { beforeWrite });
    }
    readFor(forWhom);
    if (!scopes?.length)
        throw Error('--scope names what the key may do: viewer, operator, manager, or actions (comma-separated)');
    const strange = (required ?? []).find(s => !scopes.includes(s));
    if (strange)
        throw Error(`--require ${strange}: a required scope is one of the key's --scope`);
    if (forWhom.startsWith('org:') && !serviceAccount)
        throw Error('an org\'s key is a key of one of its service accounts: --service-account <name>');
    const resolved = { ...into, file: existsSync(into.file) ? realpathSync(into.file) : into.file };
    await refuseUnignored(resolved.file);
    const body = { for: forWhom, ...(serviceAccount ? { serviceAccount, ...(role ? { role } : {}) } : {}), name: name ?? defaultName(into), scopes, ...(expiresAt !== undefined ? { expiresAt } : {}), ...(drivePaths?.length ? { drivePaths } : {}) };
    return writeMinted(await act(platform, 'POST', '/keys', body, { stepUp, required }), resolved, into, { beforeWrite, for: forWhom, scopes, expiresAt });
}

/** The answer of a mint, written into the file (recorded first by `beforeWrite`), or the pending act. */
async function writeMinted(r, resolved, into, { beforeWrite, ...asked }) {
    if (r instanceof PendingAct)
        return { ...r, file: resolved.file, var: into.name };
    if (r.status !== 200 || typeof r.body.key !== 'string')
        throw failure(r);
    await beforeWrite({ id: r.body.id, prefix: r.body.prefix });
    const { replaced } = await writeEnvVar(resolved.file, into.name, r.body.key);
    return { id: r.body.id, prefix: r.body.prefix, for: r.body.for ?? asked.for, ...(r.body.serviceAccount ? { serviceAccount: r.body.serviceAccount } : {}), scopes: r.body.scopes ?? asked.scopes, expiresAt: r.body.expiresAt ?? asked.expiresAt ?? null, ...(r.body.drivePaths ? { drivePaths: r.body.drivePaths } : {}), file: resolved.file, var: into.name, replaced, by: r.by };
}

/** The keys of a principal (ids, prefixes, scopes, expiry; never a secret). */
export async function listKeys(platform, { for: forWhom = 'me', serviceAccount } = {}) {
    readFor(forWhom);
    const q = new URLSearchParams({ for: forWhom, ...(serviceAccount ? { serviceAccount } : {}) });
    const r = await hostCall(platform, 'GET', `/keys?${q}`);
    if (r.status !== 200)
        throw failure(r);
    return r.body;
}

/**
 * Withdraw a key act this program asked and nobody has answered (`POST /keys/requests/:id/withdraw`): the platform closes
 * the request and the person's notification. The asking key, another key of its principal or a `*` key may.
 * → { request, state: 'withdrawn' }.
 */
export async function withdrawRequest(platform, request) {
    const id = readResume(request);
    if (!id)
        throw Error('commandagi keys requests withdraw <request> (the kar_… a pending act answered)');
    const r = await hostCall(platform, 'POST', `/keys/requests/${id}/withdraw`);
    if (r.status !== 200)
        throw failure(r);
    return { ...r.body, by: platform.by ?? 'host key' };
}

/** Revoke one key by its id, or collect the revoke a person was asked (`resume`). → { revoked, prefix, by } or a {@link PendingAct}. */
export async function revokeKey(platform, keyId, { stepUp = true, resume } = {}) {
    if (!resume && !/^[A-Za-z0-9_-]{1,64}$/.test(String(keyId ?? '')))
        throw Error('commandagi keys revoke <key id> (keys list gives it)');
    const r = await act(platform, 'DELETE', `/keys/${keyId}`, undefined, { stepUp, resume });
    if (r instanceof PendingAct)
        return { ...r };
    if (r.status !== 200)
        throw failure(r);
    return { ...r.body, by: r.by };
}
