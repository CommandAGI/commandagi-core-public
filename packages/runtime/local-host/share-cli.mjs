/**
 * `commandagi share embed|list|revoke` (docs/site-hosting.md § embedding your own design): the embed share's routes
 * (`POST /shares`, `GET /shares`, `DELETE /shares/:id`) from a terminal, as the account key this computer is signed in
 * with. `--account org:<id>` acts for an organisation: it is the body's `account` and the `x-cagi-account` header an
 * org key needs. The platform judges the act (a key that holds `share`, a named principal); this file only asks.
 */
import { embedFrameUrl, embedSnippet } from '../../domain/world/shares.js';

export const SHARE_USAGE = `commandagi share embed <path> [--file <file in it> | --whole] [--origin <https://host>]… [--scenarios <id,…>] [--title T] [--expires <epoch ms>] [--account org:<id>] [--frame-host <url>] [--resume <request>]
commandagi share list [--account org:<id>]
commandagi share revoke <id> [--account org:<id>]`;

const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flags = (argv, name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
const VALUED = new Set(['file', 'origin', 'scenarios', 'title', 'expires', 'account', 'frame-host', 'resume']);
/** The words that are not flags or flag values. */
const words = argv => argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && VALUED.has(argv[i - 1].slice(2))));

/** `org:<id>` or `acct:org:<id>` → `acct:org:<id>`; `me` or none → null (the key's own account). */
export function accountArg(value) {
    if (!value || value === 'me') return null;
    const m = /^(?:acct:)?(org|user):([A-Za-z0-9._-]+)$/.exec(value);
    if (!m) throw Error(`--account is org:<id> (or user:<id>), not ${value}`);
    return `acct:${m[1]}:${m[2]}`;
}

/** The file the frame opens: `--file`, else the path itself when it names a file, else the world file of the folder. */
const frameFile = (path, file) => {
    if (file) return file.startsWith(`${path}/`) || file === path ? file : `${path}/${file}`;
    return /\.[A-Za-z0-9]+$/.test(path.split('/').pop()) ? path : `${path}/world.tsx`;
};

export const SIGN_IN_AGAIN = "this machine's sign-in is no longer valid: run `commandagi signin`";

/**
 * `account` → { api, key }. `fetchImpl` is the transport (a test bridges it to the routes). `oneUse(spec, use)` runs
 * `use(key)` with a key made for this one act and held in memory (keys.mjs withOneUseKey): asked when the account key
 * lacks the `share` scope (403). A 401 on the account key says the sign-in is gone. → what it printed.
 */
export async function shareCli(argv, { account, oneUse = null, write = v => process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`), fetchImpl = fetch } = {}) {
    const [cmd, ...rest] = argv;
    if (!['embed', 'list', 'revoke'].includes(cmd)) throw Error(SHARE_USAGE);
    const { api, key } = await account();
    if (!key) throw Error(`this computer is not signed in to an account: run \`commandagi signin\` (or set COMMANDAGI_API_KEY)`);
    const acting = accountArg(flag(rest, 'account'));
    const call = async (method, route, body, using = key) => {
        const r = await fetchImpl(`${api.replace(/\/+$/, '')}/v1${route}`, {
            method,
            headers: { authorization: `Bearer ${using}`, ...(acting ? { 'x-cagi-account': acting } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const text = await r.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* text */ }
        if (r.status === 401 && using === key) throw Object.assign(Error(SIGN_IN_AGAIN), { status: 401, body: json ?? text });
        if (r.status === 403 && using === key && oneUse)
            return oneUse({ name: `${flag(rest, 'title') ?? 'share'} embed share (one use)`, scopes: ['share'] }, one => call(method, route, body, one));
        if (!r.ok) throw Object.assign(Error(`${method} ${route}: ${r.status} ${json?.detail ?? json?.error ?? text}`.trim()), { status: r.status, body: json ?? text });
        return json;
    };
    const [arg] = words(rest);
    if (cmd === 'list') {
        const { shares } = await call('GET', '/shares');
        const mine = shares.filter(s => s.embed && (!acting || s.account === acting));
        write(mine.map(s => ({ id: s.id, path: s.path, account: s.account, origins: s.embed.origins, scenarios: s.embed.scenarios, token: s.token ?? null, expiresAt: s.expiresAt ?? null })));
        return mine;
    }
    if (cmd === 'revoke') {
        if (!arg) throw Error('commandagi share revoke <id> (the id: commandagi share list)');
        const r = await call('DELETE', `/shares/${encodeURIComponent(arg)}`);
        write(`revoked ${arg}: the frame now shows "this link is not valid"`);
        return r;
    }
    if (!arg) throw Error(SHARE_USAGE);
    const path = arg.replace(/^\/+|\/+$/g, '');
    const origins = flags(rest, 'origin'), scenarios = (flag(rest, 'scenarios') ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const expires = flag(rest, 'expires'), whole = rest.includes('--whole'), named = flag(rest, 'file');
    if (whole && named) throw Error('--whole reaches every file under the folder: name no --file with it');
    // A folder's embed reaches the file its frame opens and what that file names; --whole, every file under it.
    const { share } = await call('POST', '/shares', {
        path,
        ...(acting ? { account: acting } : {}),
        ...(flag(rest, 'title') ? { title: flag(rest, 'title') } : {}),
        ...(expires ? { expiresAt: Number(expires) } : {}),
        embed: { ...(origins.length ? { origins } : {}), ...(scenarios.length ? { scenarios } : {}), ...(named ? { file: frameFile(path, named) } : {}), ...(whole ? { whole: true } : {}) },
    });
    const file = share.embed?.file ?? frameFile(path, named);
    const src = embedFrameUrl((flag(rest, 'frame-host') ?? 'https://commandagi.com').replace(/\/+$/, ''), share.token, file, { theme: 'light' });
    write(`share id: ${share.id}\ntoken: ${share.token}\norigins: ${(share.embed?.origins ?? []).join(' ')}\n${embedSnippet(src, file.split('/').pop())}`);
    return { share, src };
}
