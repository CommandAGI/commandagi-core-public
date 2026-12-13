/**
 * `commandagi mail …`: real inboxes for an account, on the platform's mail domain or on its own domain
 * (docs/mail-domains.md). Every step the settings page does, from a terminal, as the account's key.
 *
 *   mail claim <localPart> [--org O | --agent A]   an inbox <localPart>@commandagi.email for you, an org or an agent
 *   mail domains [--account A]                     the account's own domains, their status and records
 *   mail domains add <domain>                      add a domain; prints the records it waits for
 *   mail domains check <domain>                    look the records up in public DNS now
 *   mail domains setup <domain> [--replace-mx]     write the records through the connected Cloudflare token
 *                                                  (commandagi mail dns connect cloudflare), in any Cloudflare account
 *   mail domains connect <domain> [<domain>…]      one-click: for each domain (added first when it is not yet), the
 *                                                  link to approve its records at its DNS provider (Domain Connect),
 *                                                  or why there is none
 *   mail domains mailbox <domain> add|rm <localPart> [--for <user id|email>]
 *                                                  --for: the mailbox is that person's own (only they read it)
 *   mail domains mailbox <domain> give <localPart> <user id|email>
 *                                                  an org's mailbox becomes the person's; its mail moves to their Drive
 *   mail domains catch-all <domain> <localPart>|off
 *   mail domains rm <domain>                       put back what setup wrote, release the mailboxes, forget it
 *   mail dns connect cloudflare [--token-file F]   the account's DNS token (the one sites use): Zone Read and DNS Edit.
 *                                                  F holds the token only; it is the kept local copy, like the .env
 *                                                  cascade (.keys/<env>/<org>/cloudflare-dns.env): never delete it
 *   mail import <mailbox> --mbox F | --zip F | --imap H --user U [--port 993] [--starttls] [--folders A,B]
 *                         [--password-stdin] | --gmail foreign:<id>   [--watch]
 *                                                  an existing mailbox's mail into <mailbox> (its address or id): a
 *                                                  file goes to your Drive at mail-imports/<name> first, in parts; the
 *                                                  platform imports it (api-worker routes/email-import.ts)
 *   mail import status <mailbox> [<import id>] [--watch]
 *                                                  one import (--watch: a line per change, then the report), or all
 *   mail import cancel <mailbox> <import id>
 *
 * --account A acts for an organisation (its id); the default is the key's own account (an org key's: its org).
 */
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { platformClient, readSecret } from './sites.mjs';
import { AccountSource, ACCOUNT_PART_BYTES } from '../adapters/files.js';
import { cloudflareSteps, stepsText } from '../../domain/world/site-dns.js';

const USAGE = 'commandagi mail claim <localPart> [--org O | --agent A] | domains [add|check|setup|rm <domain> | connect <domain>… | mailbox <domain> add|rm <localPart> [--for P] | mailbox <domain> give <localPart> <P> | catch-all <domain> <localPart>|off] [--account A] [--replace-mx] | dns connect cloudflare [--token-file F] | import <mailbox> --mbox F | --zip F | --imap H --user U [--port N] [--starttls] [--folders A,B] [--password-stdin] | --gmail foreign:<id> | import status <mailbox> [<import id>] [--watch] | import cancel <mailbox> <import id>';
export const IMPORT_USAGE = [
    'commandagi mail import <mailbox> --mbox <file> | --zip <file> | --imap <host> --user <name> [--port 993] [--starttls] [--folders A,B] [--password-stdin] | --gmail <foreign:id> [--watch]',
    'commandagi mail import status <mailbox> [<import id>] [--watch]',
    'commandagi mail import cancel <mailbox> <import id>',
].join('\n');
const VALUED = ['org', 'agent', 'account', 'token-file', 'label', 'for', 'mbox', 'zip', 'imap', 'user', 'port', 'folders', 'gmail'];
/** A person named by their user id or their login email. */
const personBody = p => (String(p).includes('@') ? { userEmail: String(p) } : { userId: String(p) });
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const words = argv => argv.filter((a, i) => !a.startsWith('--') && !VALUED.some(v => argv[i - 1] === `--${v}`));

/** A record as a person types it at their DNS host. */
const recordLine = e => `${e.kind.padEnd(3)} ${e.host}  ${e.priority !== undefined ? `${e.priority} ` : ''}${e.value}${e.required ? '' : '  (optional)'}`;
const seen = d => (d.observed ?? []).map(o => `  ${o.slot}: ${o.state}${o.note ? ` (${o.note})` : ''}`).join('\n');

/** The folder of the caller's Drive an import's file is uploaded to. */
export const IMPORT_FOLDER = 'mail-imports';
const FINISHED = new Set(['done', 'cancelled', 'failed']);
const mb = n => `${(n / 1024 / 1024).toFixed(1)} MB`;
/** An import as one line: what a watch prints at each change. */
export const importLine = i => `${i.id} ${i.status}${i.currentFolder ? ` ${i.currentFolder}` : ''}: ${i.counts.seen} seen, ${i.counts.imported} imported, ${i.counts.skipped} skipped, ${i.counts.failed} failed (${mb(i.counts.bytes)})`;
const importReport = i => [
    `${i.sourceLabel ?? i.source} into ${i.address}: ${i.status}${i.finishedAt ? ` at ${i.finishedAt}` : ''}`,
    `  ${i.counts.imported} imported, ${i.counts.skipped} skipped (already there), ${i.counts.failed} failed, of ${i.counts.seen} seen (${mb(i.counts.bytes)})`,
    ...(i.folders?.length ? [`  folders: ${i.folders.join(', ')}`] : []),
    ...(i.errors ?? []).slice(0, 20).map(e => `  ${e.at}: ${e.message}${e.ref ? ` (${e.ref})` : ''}`),
    ...((i.errors?.length ?? 0) > 20 ? [`  … ${i.errors.length - 20} more errors`] : []),
].join('\n');

/** The SHA-256 of a file on this disk, read as a stream (a mailbox export can be many GB). */
async function fileSha256(abs) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(abs))
        hash.update(chunk);
    return hash.digest('hex');
}
/** A file's bytes in parts of the account door's size (`partBytes`), one part in memory at a time. */
async function* fileParts(abs, partBytes) {
    let held = [], size = 0;
    for await (const chunk of createReadStream(abs, { highWaterMark: Math.min(4 * 1024 * 1024, partBytes) })) {
        held.push(chunk);
        size += chunk.length;
        while (size >= partBytes) {
            const all = Buffer.concat(held);
            yield all.subarray(0, partBytes);
            held = [all.subarray(partBytes)];
            size = held[0].length;
        }
    }
    if (size)
        yield Buffer.concat(held);
}
/**
 * Upload the file `abs` to the caller's Drive at `drivePath` through the account door, in parts (AccountSource
 * writeParts, the one large-file upload of the host): the file is never read whole. The same bytes already there are not
 * sent again; other bytes replace the version listed (412 when it changed meanwhile).
 */
async function uploadToDrive({ api, key }, abs, drivePath, write, partBytes) {
    const size = statSync(abs).size;
    if (!size)
        throw Error(`${abs} is empty: there is no mail to import`);
    const drive = new AccountSource('me', {
        writable: true, bases: null, ...(partBytes ? { partBytes } : {}),
        fetchImpl: (url, init = {}) => fetch(String(url).replace(/^\/platform\/v1\//, `${api.replace(/\/+$/, '')}/v1/`), { ...init, headers: { ...init.headers, authorization: `Bearer ${key}` } }),
    });
    const sha256 = await fileSha256(abs);
    const there = (await drive.files(path.posix.dirname(drivePath), { fresh: true })).find(f => f.path === drivePath);
    if (there?.version === sha256) {
        write(`${drivePath}: already in your Drive (the same ${mb(size)})`);
        return;
    }
    let shown = -1;
    await drive.writeParts(drivePath, { size, parts: fileParts(abs, partBytes) }, there ? there.version : null, { 'x-content-sha256': sha256 }, ({ sent, total }) => {
        const pct = Math.floor((sent / total) * 100);
        if (sent && (sent === total || pct - shown >= 10)) {
            shown = pct;
            write(`uploading ${drivePath}: ${mb(sent)} of ${mb(total)}`);
        }
    });
}

/**
 * `secret`: the hidden prompt of a password; `stdin`: what `--password-stdin` reads; `sleep`, `everyMs`: a watch's
 * pause between polls; `partBytes`: the size of an upload's part (a test makes it small).
 */
export async function mailCli(argv, { account, write = v => process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`), cwd = process.cwd(), secret = readSecret, stdin = process.stdin, sleep = ms => new Promise(r => setTimeout(r, ms)), everyMs = 2000, partBytes = ACCOUNT_PART_BYTES, fetchImpl = fetch } = {}) {
    const [cmd, ...rest] = argv;
    const { api, key } = await account();
    if (!key)
        throw Error('this computer is not signed in to an account: run `commandagi daemon start` and sign in (or set COMMANDAGI_API_KEY)');
    const named = flag(rest, 'account');
    // An org key acts for its org: --account names it, and the header says so (`x-cagi-account`).
    const call = platformClient({ api, key, account: named && named !== 'me' ? `acct:org:${named}` : null, fetchImpl });
    const args = words(rest);
    const base = `/accounts/${encodeURIComponent(named ?? 'me')}/email-domains`;
    const byName = async (name) => {
        if (!name)
            throw Error(USAGE);
        const { domains } = await call('GET', base);
        const d = domains.find(x => x.domain === String(name).toLowerCase() || x.id === name);
        if (!d)
            throw Error(`${name} is not a domain of this account (commandagi mail domains add ${name})`);
        return d;
    };
    if (cmd === 'claim') {
        if (!args[0])
            throw Error(USAGE);
        const org = flag(rest, 'org'), agent = flag(rest, 'agent');
        const route = org ? `/orgs/${encodeURIComponent(org)}/email-addresses` : agent ? `/agents/${encodeURIComponent(agent)}/email-addresses` : '/me/email-addresses';
        const r = await call('POST', route, { localPart: args[0], ...(flag(rest, 'label') ? { label: flag(rest, 'label') } : {}) });
        write(`claimed ${r.address?.address ?? r.address}: its mail arrives in mail/${r.address?.address ?? r.address}/inbox/ of the owner's Drive`);
        return r;
    }
    if (cmd === 'dns') {
        const [sub, provider = 'cloudflare'] = args;
        if (sub !== 'connect' || provider !== 'cloudflare')
            throw Error('commandagi mail dns connect cloudflare [--token-file F]');
        const file = flag(rest, 'token-file');
        let token = file ? readFileSync(path.resolve(cwd, file), 'utf8').trim() : (process.env.CLOUDFLARE_DNS_TOKEN ?? '').trim();
        if (!token) {
            write(`Connect Cloudflare:\n\n${stepsText(cloudflareSteps())}`);
            token = await readSecret('paste the token: ');
        }
        if (!token)
            throw Error('no token: paste the token, or pass --token-file F');
        const ownerScope = flag(rest, 'account');
        const r = await call('POST', '/sites/dns/connect', { provider, token, ...(ownerScope ? { ownerScope } : {}) });
        write(`connected ${r.connection.label}\nthen: commandagi mail domains setup <domain>`);
        return r;
    }
    if (cmd === 'import')
        return importCli(rest, { call, api, key, write, cwd, secret, stdin, sleep, everyMs, partBytes });
    if (cmd !== 'domains')
        throw Error(USAGE);
    const [sub, name, ...more] = args;
    if (!sub) {
        const r = await call('GET', base);
        write(r.domains.map(d => ({ domain: d.domain, status: d.status, id: d.id, connected: !!d.connectionId, catchAll: d.catchAllAddressId })));
        return r;
    }
    if (sub === 'add') {
        const r = await call('POST', base, { domain: name });
        write(`${r.domain.domain}: ${r.domain.status}\nthe records it waits for (or: commandagi mail domains setup ${r.domain.domain}):\n${r.domain.expectations.map(recordLine).join('\n')}`);
        return r;
    }
    if (sub === 'connect') {
        if (!name)
            throw Error(USAGE);
        const { domains } = await call('GET', base);
        const out = [];
        for (const want of [name, ...more].map(n => String(n).toLowerCase())) {
            const d = domains.find(x => x.domain === want || x.id === want) ?? (await call('POST', base, { domain: want })).domain;
            const r = await call('POST', `${base}/${d.id}/domain-connect`, {});
            write(r.supported
                ? `${d.domain}: open this link and approve the records at ${r.providerName}:\n\n${r.url}\n`
                : `${d.domain}: no one-click setup: ${r.reason}\n  use commandagi mail domains setup ${d.domain}, or add the records by hand\n`);
            out.push({ domain: d.domain, ...r });
        }
        write(`then: commandagi mail domains check <domain>`);
        return out.length === 1 ? out[0] : { domains: out };
    }
    const d = await byName(name);
    if (sub === 'check') {
        const r = await call('POST', `${base}/${d.id}/verify`);
        write(`${r.domain.domain}: ${r.domain.status}\n${seen(r.domain)}`);
        return r;
    }
    if (sub === 'setup') {
        const r = await call('POST', `${base}/${d.id}/publish`, { replaceMx: rest.includes('--replace-mx') });
        const lines = r.report.outcomes.map(o => `  ${o.action.padEnd(9)} ${o.type} ${o.name}${o.note ? ` (${o.note})` : ''}`);
        if (r.report.foreignMx.length)
            lines.push(`  the domain receives mail at ${r.report.foreignMx.join(', ')} now: run again with --replace-mx to move it here`);
        write(`${r.domain.domain}: ${r.domain.status}\n${lines.join('\n')}`);
        return r;
    }
    if (sub === 'mailbox') {
        const [op, localPart, to] = more;
        if (op === 'add') {
            const owner = flag(rest, 'for');
            const r = await call('POST', `${base}/${d.id}/mailboxes`, { localPart, ...(owner ? personBody(owner) : {}) });
            write(`${r.address.address}: its mail arrives in mail/${r.address.address}/inbox/${owner ? ` of ${owner}'s Drive, and only they read it` : ''}`);
            return r;
        }
        if (op === 'give') {
            const box = (d.mailboxes ?? []).find(b => b.localPart === String(localPart).toLowerCase());
            if (!box || !to)
                throw Error(`commandagi mail domains mailbox ${d.domain} give <localPart> <user id|email>${box ? '' : `: ${localPart}@${d.domain} is not a mailbox of ${d.domain}`}`);
            const r = await call('PUT', `${base}/${d.id}/mailboxes/${box.id}/owner`, personBody(to));
            write(`${box.address} is ${to}'s now; ${r.moved} files of its mail moved to their Drive`);
            return r;
        }
        if (op === 'rm') {
            const box = (d.mailboxes ?? []).find(b => b.localPart === String(localPart).toLowerCase());
            if (!box)
                throw Error(`${localPart}@${d.domain} is not a mailbox of ${d.domain}`);
            const r = await call('DELETE', `${base}/${d.id}/mailboxes/${box.id}`);
            write(`${box.address} released; its mail stays in the Drive`);
            return r;
        }
        throw Error(USAGE);
    }
    if (sub === 'catch-all') {
        const [which] = more;
        let addressId = null;
        if (which && which !== 'off') {
            addressId = (d.mailboxes ?? []).find(b => b.localPart === String(which).toLowerCase())?.id ?? null;
            if (!addressId)
                throw Error(`${which}@${d.domain} is not a mailbox: commandagi mail domains mailbox ${d.domain} add ${which}`);
        }
        const r = await call('PUT', `${base}/${d.id}/catch-all`, { addressId });
        write(addressId ? `any@${d.domain} now lands in ${which}@${d.domain}` : `only the mailboxes of ${d.domain} receive now`);
        return r;
    }
    if (sub === 'rm') {
        const r = await call('DELETE', `${base}/${d.id}`);
        write(`${d.domain} removed: ${r.restored} changes put back, ${r.mailboxes} mailboxes released${r.skipped.length ? `; left as changed since: ${r.skipped.join(', ')}` : ''}`);
        return r;
    }
    throw Error(USAGE);
}

/** The whole of stdin, as text, less one closing newline (`printf %s "$PW" | commandagi mail import … --password-stdin`). */
async function readAll(stdin) {
    let all = '';
    for await (const chunk of stdin)
        all += chunk;
    return all.replace(/\r?\n$/, '');
}

/** `commandagi mail import …`: the routes of api-worker routes/email-import.ts. */
async function importCli(rest, { call, api, key, write, cwd, secret, stdin, sleep, everyMs, partBytes }) {
    const args = words(rest);
    const sub = args[0] === 'status' || args[0] === 'cancel' ? args.shift() : 'start';
    const mailbox = args[0];
    if (!mailbox)
        throw Error(IMPORT_USAGE);
    // A mailbox is named by its id or its address; the routes take the id.
    let id = mailbox;
    if (mailbox.includes('@')) {
        const { addresses = [] } = await call('GET', '/email/addresses');
        const found = addresses.find(a => String(a.address).toLowerCase() === mailbox.toLowerCase());
        if (!found)
            throw Error(`${mailbox} is not one of your mailboxes (they are: ${addresses.map(a => a.address).join(', ') || 'none'})`);
        id = found.id;
    }
    const base = `/email/addresses/${encodeURIComponent(id)}/imports`;
    const one = importId => `${base}/${encodeURIComponent(importId)}`;
    const watch = async (importId) => {
        for (let last = '';;) {
            const r = await call('GET', one(importId));
            const line = importLine(r.import);
            if (line !== last)
                write(line);
            last = line;
            if (FINISHED.has(r.import.status)) {
                write(importReport(r.import));
                return r;
            }
            await sleep(everyMs);
        }
    };
    if (sub === 'cancel') {
        if (!args[1])
            throw Error(IMPORT_USAGE);
        const r = await call('POST', `${one(args[1])}/cancel`, {});
        write(`${r.import.id}: ${r.import.status}`);
        return r;
    }
    if (sub === 'status') {
        if (args[1]) {
            if (rest.includes('--watch'))
                return watch(args[1]);
            const r = await call('GET', one(args[1]));
            write(importReport(r.import));
            return r;
        }
        const r = await call('GET', base);
        write(r.imports.length ? r.imports.map(importLine).join('\n') : `no imports into ${mailbox} yet`);
        return r;
    }
    const mbox = flag(rest, 'mbox'), zip = flag(rest, 'zip'), host = flag(rest, 'imap'), gmail = flag(rest, 'gmail');
    if ([mbox, zip, host, gmail].filter(Boolean).length !== 1)
        throw Error(`name one source: --mbox, --zip, --imap or --gmail\n${IMPORT_USAGE}`);
    let body;
    if (mbox || zip) {
        const abs = path.resolve(cwd, mbox ?? zip);
        const drivePath = `${IMPORT_FOLDER}/${path.basename(abs)}`;
        await uploadToDrive({ api, key }, abs, drivePath, write, partBytes);
        body = { source: 'file', path: drivePath };
    } else if (gmail) {
        body = { source: 'gmail', connection: gmail };
    } else {
        const username = flag(rest, 'user');
        if (!username)
            throw Error(`--imap names the account: --user <name>\n${IMPORT_USAGE}`);
        const port = flag(rest, 'port') === undefined ? 993 : Number(flag(rest, 'port'));
        if (!Number.isInteger(port) || port < 1 || port > 65535)
            throw Error(`--port ${flag(rest, 'port')} is not a port`);
        // The password is never an argument (a process list and a shell history show those): stdin, or a hidden prompt.
        const password = rest.includes('--password-stdin') ? await readAll(stdin) : await secret(`the password of ${username} at ${host}: `);
        if (!password)
            throw Error('no password: type it at the prompt, or pipe it with --password-stdin');
        const folders = flag(rest, 'folders')?.split(',').map(f => f.trim()).filter(Boolean);
        body = { source: 'imap', imap: { host, port, tls: rest.includes('--starttls') ? 'starttls' : 'tls', username, password, ...(folders?.length ? { folders } : {}) } };
    }
    const r = await call('POST', base, body);
    write(`import ${r.import.id} started: ${r.import.sourceLabel ?? r.import.source} into ${r.import.address}`);
    if (rest.includes('--watch'))
        return watch(r.import.id);
    write(`follow it: commandagi mail import status ${mailbox} ${r.import.id} --watch`);
    return r;
}
