#!/usr/bin/env node
/**
 * `commandagi mcp` — the stdio relay from a CLI agent to this computer's commandagi host's MCP endpoint.
 *
 *   claude mcp add commandagi -e COMMANDAGI_CREDENTIAL=cagp_… -- commandagi mcp
 *   claude mcp add commandagi -- commandagi mcp --credential-file ~/.config/claude/commandagi.credential
 *
 * The running host (the background service, the desktop app or `pnpm workbench:dev`) writes its endpoint and a fresh
 * bearer token to ~/.commandagi/mcp.json (mode 0600; override the folder with COMMANDAGI_USER_DIR). This relay reads
 * that file, so the agent's config never holds a token or a port that changes every launch. The agent's principal
 * credential (COMMANDAGI_CREDENTIAL, or the file `--credential-file` names) says who the agent is. An account got it
 * when it granted the principal (packages/runtime/local-host/grants.mjs). The host verifies it and records every action
 * as the principal it proves. Without one, the agent can read and show things but not act. The credential is never a
 * command-line argument. Newline-delimited JSON-RPC on stdin/stdout; diagnostics on stderr only.
 *
 * `--door`: an agent the host confines. The relay reads agent-door.json instead (the door's port, or its named
 * pipe on Windows and unix socket on Linux; no token) and sends the credential alone (./agent-door.mjs, docs/agent-clis.md § the agent door).
 *
 * Self-contained on purpose: a packaged host copies this one file to ~/.commandagi/mcp.mjs.
 */
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
export async function relay({ argv = process.argv.slice(2), env = process.env, input = process.stdin, output = process.stdout, errors = process.stderr } = {}) {
    if (argv.includes('--as') || env.COMMANDAGI_PRINCIPAL)
        throw Error('a principal is proven, not named: give the agent its credential as COMMANDAGI_CREDENTIAL or --credential-file <path> (commandagi grant add issues it; commandagi grant token rotates it)');
    const at = argv.indexOf('--credential-file');
    const credential = (at >= 0 ? (await readFile(argv[at + 1] ?? '', 'utf8').catch(e => { throw Error(`--credential-file: ${e.message}`); })) : env.COMMANDAGI_CREDENTIAL ?? '').trim() || null;
    if (credential && !/^(cagp_[A-Za-z0-9_-]{43}|cagc\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.test(credential))
        throw Error('the credential is not a commandagi principal credential (cagp_… or cagc.…)');
    const door = argv.includes('--door');
    if (door && !credential)
        throw Error('the agent door takes an agent\'s credential: give it as COMMANDAGI_CREDENTIAL or --credential-file <path>');
    const file = path.join(env.COMMANDAGI_USER_DIR ?? path.join(os.homedir(), '.commandagi'), door ? 'agent-door.json' : 'mcp.json');
    let endpoint = null;
    async function connect() {
        try {
            endpoint = JSON.parse(await readFile(file, 'utf8'));
        }
        catch {
            endpoint = null;
        }
        return endpoint;
    }
    const reply = obj => output.write(JSON.stringify(obj) + '\n');
    // Node's request, not fetch: fetch cannot reach a named pipe.
    const post = (headers, body) => new Promise((resolve, reject) => {
        const u = new URL(endpoint.url);
        const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', agent: false, headers: { ...headers, 'content-length': Buffer.byteLength(body) }, ...(endpoint.pipe ? { socketPath: endpoint.pipe } : {}) }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
        });
        r.on('error', reject);
        r.end(body);
    });
    async function forward(line, retry = true) {
        if (!endpoint && !await connect())
            throw Error(`commandagi is not running (no ${file}); start it with \`commandagi daemon start\``);
        try {
            const r = await post({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(door ? { authorization: `Bearer ${credential}` } : { authorization: `Bearer ${endpoint.token}`, ...(credential ? { 'x-commandagi-credential': credential } : {}) }) }, line);
            if (r.status === 401 && retry) {
                await connect(); // commandagi restarted with a new token
                return forward(line, false);
            }
            return r.status === 202 ? '' : r.text;
        }
        catch (e) {
            if (retry && await connect())
                return forward(line, false);
            throw Error(`commandagi is not reachable at ${endpoint?.pipe ?? endpoint?.url}: ${e.message}`);
        }
    }
    for await (const line of createInterface({ input })) {
        if (!line.trim())
            continue;
        let id = null;
        try {
            id = JSON.parse(line).id ?? null;
        }
        catch { }
        try {
            const body = await forward(line);
            if (body)
                output.write(body.trim() + '\n');
        }
        catch (e) {
            errors.write(e.message + '\n');
            if (id !== null)
                reply({ jsonrpc: '2.0', id, error: { code: -32000, message: e.message } });
        }
    }
}
if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url))
    await relay();
