/**
 * `commandagi git <op>`: the folder door's operations from a terminal (docs/research/git-seams.md § C5), over the door the
 * folder's drive has. A folder of this computer (a path, default the current folder) runs git here (./tools.mjs
 * gitOperation, the host's own `/fs/git/*`, with no daemon). A folder of a cloud home (`cloud://home/<uuid>/<path>`)
 * goes to the platform's door `/accounts/<account>/git/*` with the SDK's key (COMMANDAGI_API_KEY, COMMANDAGI_BASE_URL);
 * the account is `acct:user:<uuid>` unless `--home` names it (an organisation's home: `--home acct:org:<id>`).
 *
 *   commandagi git status | log [--branch B] | branches | remotes | diff [<path>] [--commit C] [--staged]
 *   commandagi git init | commit -m <message> [<path>…] | checkpoint [-m <message>] | restore <path>…
 *   commandagi git branch <name> | switch <name> | checkout <branch | commit> | merge <branch> | branch-delete <name>
 *   commandagi git remote add <name> <url> [--account <service>/<account>] | remote remove <name>
 *   commandagi git fetch [<remote>] | pull [<remote> [<branch>]] | push [<remote> [<branch>]] [--force]
 *   commandagi git fork <folder>                        (a cloud folder's)
 *   commandagi git reclone                              (a cloud VM clone's: its branch over the folder's tree)
 *   every op takes [--folder F]; the answer is JSON on standard output, a diff is text
 */
import path from 'node:path';
import { gitTopInfo, gitInit, gitOperation } from './tools.mjs';
import { gitCredentials } from './account.mjs';
export const GIT_USAGE = `commandagi git status | log [--branch B] | branches | remotes | diff [<path>] [--commit C] [--staged]
commandagi git init | commit -m <message> [<path>…] | checkpoint [-m <message>] | restore <path>…
commandagi git branch <name> | switch <name> | checkout <branch | commit> | merge <branch> | branch-delete <name>
commandagi git remote add <name> <url> [--account <service>/<account>] | remote remove <name>
commandagi git fetch [<remote>] | pull [<remote> [<branch>]] | push [<remote> [<branch>]] [--force] | fork <folder> | reclone
  [--folder F]: a path on this computer (default the current folder) or cloud://home/<uuid>/<path> [--home <account id>]`;
const VALUED = new Set(['folder', 'home', 'account', 'branch', 'commit', 'm', 'message']);
function parse(argv) {
    const words = [], flags = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const m = /^--?([a-z-]+)$/.exec(a);
        if (m && VALUED.has(m[1]))
            flags[m[1] === 'm' ? 'message' : m[1]] = argv[++i];
        else if (m)
            flags[m[1]] = true;
        else
            words.push(a);
    }
    return { words, flags };
}
const usage = () => { throw Error(GIT_USAGE); };
/** argv → the door's call: { method, op, query, body }. */
export function gitCall(argv) {
    const { words: [op, ...rest], flags } = parse(argv);
    const call = (method, name, { query = {}, body } = {}) => ({ method, op: name, query, body, flags });
    switch (op) {
        case 'status': case 'branches': case 'remotes': return call('GET', op);
        case 'log': return call('GET', 'log', { query: flags.branch ? { branch: flags.branch } : {} });
        case 'diff': return call('GET', 'diff', { query: { ...(rest[0] ? { path: rest[0] } : {}), ...(flags.commit ? { commit: flags.commit } : {}), ...(flags.staged ? { staged: '1' } : {}) } });
        case 'init': return call('POST', 'init', { body: {} });
        case 'commit': return flags.message ? call('POST', 'commit', { body: { message: flags.message, ...(rest.length ? { paths: rest } : {}) } }) : usage();
        case 'checkpoint': return call('POST', 'checkpoint', { body: flags.message ? { message: flags.message } : {} });
        case 'restore': return rest.length ? call('POST', 'restore', { body: { paths: rest } }) : usage();
        case 'branch': case 'switch': return rest[0] ? call('POST', op, { body: { name: rest[0] } }) : usage();
        case 'branch-delete': return rest[0] ? call('POST', 'branch/delete', { body: { name: rest[0] } }) : usage();
        case 'checkout': return rest[0] ? call('POST', 'checkout', { body: { rev: rest[0] } }) : usage();
        case 'merge': return rest[0] ? call('POST', 'merge', { body: { from: rest[0] } }) : usage();
        case 'remote': {
            const [verb, name, url] = rest;
            if (verb === 'add' && name && url)
                return call('POST', 'remote/add', { body: { name, url, ...(flags.account ? { account: flags.account } : {}) } });
            if ((verb === 'remove' || verb === 'rm') && name)
                return call('POST', 'remote/remove', { body: { name } });
            if (!verb || verb === 'list')
                return call('GET', 'remotes');
            return usage();
        }
        case 'fetch': return call('POST', 'fetch', { body: rest[0] ? { remote: rest[0] } : {} });
        case 'pull': return call('POST', 'pull', { body: { ...(rest[0] ? { remote: rest[0] } : {}), ...(rest[1] ? { branch: rest[1] } : {}) } });
        case 'push': return call('POST', 'push', { body: { ...(rest[0] ? { remote: rest[0] } : {}), ...(rest[1] ? { branch: rest[1] } : {}), ...(flags.force ? { force: true } : {}) } });
        case 'fork': return rest[0] ? call('POST', 'fork', { body: { to: rest[0] } }) : usage();
        case 'reclone': return call('POST', 'reclone', { body: {} });
        default: return usage();
    }
}
const CLOUD_HOME = /^cloud:\/\/home\/([^/]+)(?:\/(.*))?$/;
/** Run `commandagi git …`. → the answer (an object, or a diff's text). A refusal throws with the door's detail and `paths`. */
export async function gitCli(argv, { cwd = process.cwd(), env = process.env, userDir, fetchImpl = fetch } = {}) {
    const c = gitCall(argv);
    const folder = typeof c.flags.folder === 'string' ? c.flags.folder : cwd;
    const home = CLOUD_HOME.exec(folder);
    if (home) {
        const key = env.COMMANDAGI_API_KEY;
        if (!key)
            throw Error('a folder of a cloud home is reached with an API key: set COMMANDAGI_API_KEY (Settings → API keys)');
        const account = typeof c.flags.home === 'string' ? c.flags.home : `acct:user:${home[1]}`;
        const base = (env.COMMANDAGI_BASE_URL || 'https://api.commandagi.com').replace(/\/$/, '');
        const q = new URLSearchParams({ folder: (home[2] ?? '').replace(/\/$/, ''), ...c.query });
        const r = await fetchImpl(`${base}/accounts/${encodeURIComponent(account)}/git/${c.op}?${q}`, { method: c.method, headers: { authorization: `Bearer ${key}`, ...(c.body ? { 'content-type': 'application/json' } : {}) }, body: c.body ? JSON.stringify(c.body) : undefined });
        const text = await r.text();
        let json = null;
        try {
            json = JSON.parse(text);
        }
        catch { /* a diff is text */ }
        if (!r.ok)
            throw Object.assign(Error(json?.detail ?? (text || `HTTP ${r.status}`)), { status: r.status, paths: json?.paths ?? [] });
        return json ?? text;
    }
    if (/^[a-z]+:\/\//.test(folder))
        throw Error(`${folder}: give a folder of this computer as a path, or a folder of a cloud home as cloud://home/<uuid>/<path>`);
    const dir = path.resolve(cwd, folder), { top, ignored } = await gitTopInfo(dir);
    if (c.op === 'init') {
        if (top)
            throw Object.assign(Error(`this folder is already in a repository (${top})`), { status: 409 });
        return gitInit(dir);
    }
    if (c.op === 'reclone')
        throw Object.assign(Error('a re-clone is a cloud clone\'s that syncs on a VM: give its folder as cloud://home/<uuid>/<path>'), { status: 409 });
    if (!top) {
        if (c.op === 'status')
            return ignored ? { repo: false, ignored: true } : { repo: false };
        throw Object.assign(Error(c.op === 'fork' ? 'a fork makes a repository in the cloud: a folder of this computer has no fork (add a remote and push to it instead)' : `${dir} is not in a git repository`), { status: 404 });
    }
    const out = await gitOperation(top, c.method, c.op, { query: c.query, body: c.body ?? {}, credentialFor: gitCredentials({ userDir, env }) });
    return out.json ?? out.text ?? out.bytes;
}
