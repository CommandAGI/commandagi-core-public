/**
 * PrusaLink v1 (world/protocols/prusalink.js) with HTTP Digest (world/protocols/digest.js) or X-Api-Key, from the
 * local host. Digest cannot sign a first request. So the driver answers a 401 that carries a challenge (a first one,
 * or a stale nonce) once, with a signed request: that is the handshake, not a retry of an accepted command. A second
 * 401 is a wrong password. `home` and `set` go to the legacy controls, which only the Python line serves.
 */
import { randomBytes } from 'node:crypto';
import { parseDigestChallenge, digestAuthorization, digestUnsupported } from '../../../domain/world/protocols/digest.js';
import { prusaVersion, prusaState, prusaFilePath, prusaJobRequest, prusaAnswer, prusaLine, prusaLegacyControl, prusaLegacyAnswer, PRUSA_UPLOAD_HEADERS } from '../../../domain/world/protocols/prusalink.js';
import { baseUrl, httpClient, printJobSession, httpError } from './print-job.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(80);
// Constant: the PrusaLink Python line binds its digest nonce to the User-Agent.
const USER_AGENT = 'commandagi-host/1 (prusalink)';
export async function open({ unit, config = {}, onRecord, onLog, onStatus }) {
    const apiKey = String(config.apiKey ?? ''), password = String(config.password ?? '');
    const username = String(config.username || 'maker'); // Buddy's user is the constant "maker"; the Python line's is set up by its owner
    if (!apiKey && !password)
        throw Error('enter the PrusaLink password (or its API key): Settings → Network → PrusaLink on the printer');
    const raw = httpClient(baseUrl(config, 80), { headers: () => ({ 'user-agent': USER_AGENT, ...(apiKey ? { 'X-Api-Key': apiKey } : {}) }) });
    let challenge = null, nc = 0;
    const sign = (method, path) => challenge && !apiKey ? { Authorization: digestAuthorization({ challenge, username, password, method, uri: path, nc: ++nc, cnonce: randomBytes(8).toString('hex') }) } : {};
    async function request(method, path, init = {}) {
        const first = await raw(method, path, { ...init, headers: { ...init.headers, ...sign(method, path) } });
        if (first.status !== 401 || apiKey)
            return first;
        const c = parseDigestChallenge(first.headers.get('www-authenticate'));
        if (!c || digestUnsupported(c))
            return first;
        // A 401 is never an accepted request, so answering its challenge once is safe even for a command.
        if (c.nonce !== challenge?.nonce)
            nc = 0;
        challenge = c;
        return raw(method, path, { ...init, headers: { ...init.headers, ...sign(method, path) } });
    }
    const v = await request('GET', '/api/version');
    if (v.status === 401)
        throw Error(`PrusaLink refused the ${apiKey ? 'API key' : `password for user ${username}`} (401)`);
    if (!v.ok)
        throw Error(`GET /api/version answered ${v.status}: not a PrusaLink printer`);
    const probe = prusaVersion(v.json);
    if (!probe.ok)
        throw Error(probe.reason);
    const which = prusaLine(config.line, challenge?.realm);
    if (!which.line)
        throw Error(which.reason);
    const line = which.line, storage = String(config.storage || (line === 'buddy' ? 'usb' : 'local'));
    if (challenge)
        onLog(`digest realm "${challenge.realm}" (${challenge.qop.length ? 'qop auth, ' + challenge.algorithm : 'RFC 2069'})`);
    onLog(`connected: ${probe.text} · ${line} line · storage ${storage}`);
    async function currentJobId() {
        const r = await request('GET', '/api/v1/job');
        if (r.status === 204)
            return null; // no job: 204, not 404
        if (!r.ok)
            throw httpError(`GET /api/v1/job answered ${r.status}`, r.status);
        return typeof r.json?.id === 'number' ? r.json.id : null;
    }
    const driver = {
        name: probe.text,
        async poll() {
            const s = await request('GET', '/api/v1/status');
            if (!s.ok || !s.json?.printer)
                throw Error(`GET /api/v1/status answered ${s.status}`);
            let file;
            if (typeof s.json.job?.id === 'number') {
                const j = await request('GET', '/api/v1/job');
                if (j.ok && j.json)
                    file = j.json.file?.display_name ?? j.json.file?.name;
            }
            return prusaState(s.json, file);
        },
        async start(program, file) {
            const path = prusaFilePath(storage, file);
            const up = await request('PUT', path, { headers: PRUSA_UPLOAD_HEADERS, body: program, timeoutMs: 120000 });
            const u = prusaAnswer(up.status, 'upload');
            if (!u.ok)
                throw httpError(u.text, up.status);
            const st = await request('POST', path);
            const s = prusaAnswer(st.status, 'start');
            if (!s.ok)
                throw httpError(`uploaded ${file}; ${s.text}`, st.status);
            return { text: `uploaded ${file}; ${s.text}`, http: st.status };
        },
        supports: cmd => cmd.verb === 'home' || cmd.verb === 'set' ? prusaLegacyControl(cmd, line).reason ?? null : null,
        async verb(cmd) {
            if (cmd.verb === 'home' || cmd.verb === 'set') {
                const { path, body } = prusaLegacyControl(cmd, line);
                const r = await request('POST', path, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
                const a = prusaLegacyAnswer(r.status, cmd.verb === 'home' ? 'home' : `set ${cmd.target}`);
                if (!a.ok)
                    throw httpError(a.text, r.status);
                return { text: a.text, http: r.status };
            }
            // The printer's own current job id, read right before: a remembered id 404s after a job boundary.
            const id = await currentJobId();
            const req = prusaJobRequest(cmd.verb, id);
            if (!req)
                throw Object.assign(Error(`${cmd.verb}: the printer reports no job`), { status: 409 });
            const r = await request(req.method, req.path);
            const a = prusaAnswer(r.status, cmd.verb);
            if (!a.ok)
                throw httpError(a.text, r.status);
            return { text: a.text, http: r.status };
        }
    };
    return printJobSession({ driver, unit, pollMs: config.pollMs ?? 3000, onRecord, onLog, onStatus });
}
