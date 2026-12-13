/**
 * The device network's calls to the CommandAGI platform, each one small function over (api origin, credential). The
 * credential is the host's one account (./account.mjs, through network.mjs `platformCredential`: COMMANDAGI_API_KEY, or
 * `apiKey` in ~/.commandagi/host.json). These calls send it to the platform as a bearer token and never write it anywhere else.
 *
 *   registerMachine   POST /v1/embodiment-threads, POST /v1/threads/:id/connect-embodiment  (old commandagi's
 *                     HostClient.register: a home thread, and a machine as an embodiment in it) → { threadId,
 *                     embodimentId, controlUrl, token }. This host carries its workbench host id; a device that paired
 *                     here (network.mjs admitDevice) carries none, so the relay never takes it for a host
 *   accountHosts      GET /v1/accounts/me/hosts → the account's machines with their relay routes
 *   runtimeSocketUrl  the runtime's control socket: `<controlUrl>?runtime=1&role=agent&token=…` (host-core
 *                     control-url.mjs: the one spelling of that contract), as ws(s)://
 *   clientSocketUrl   a caller's socket to another host's thread: `<api>/v1/rt/run/<thread>?token=<key>&role=owner`, with
 *                     `&binary=1` when the caller takes a push's bytes as binary frames (relay-frames.js)
 */
import { accountHosts as parseAccountHosts } from '../../domain/world/network.js';
import { runtimeControlUrl } from '../host-core/src/control-url.mjs';
const json = async (r, what) => {
    if (!r.ok)
        throw Object.assign(Error(`${what} answered ${r.status}${await r.text().then(t => t ? `: ${t.slice(0, 200)}` : '', () => '')}`), { status: r.status === 401 || r.status === 403 ? 409 : 502, upstream: r.status });
    return r.json();
};
const auth = apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' });
const wsOf = url => url.replace(/^http(s?):/, 'ws$1:');
/**
 * A home thread for a machine and the machine in it (old HostClient.register). `hostId` names the workbench host the
 * machine is (this host only); `hwid` is a device's own stable id, so a device that pairs again lands on its own row.
 */
export async function registerMachine({ api, apiKey, name, kind = 'desktop', hostId, hwid, platform, client, fetchImpl = fetch }) {
    const thread = await json(await fetchImpl(`${api}/v1/embodiment-threads`, { method: 'POST', headers: auth(apiKey), body: JSON.stringify({ title: name, ...(hostId ? { hostId } : {}) }), signal: AbortSignal.timeout(10000) }), 'the platform (embodiment-threads)');
    if (typeof thread?.threadId !== 'string')
        throw Error(`the platform made no thread for ${name}`);
    const dev = await json(await fetchImpl(`${api}/v1/threads/${encodeURIComponent(thread.threadId)}/connect-embodiment`, { method: 'POST', headers: auth(apiKey), body: JSON.stringify({ kind, name, ...(hostId ? { hostId } : {}), ...(hwid ? { hwid } : {}), ...(platform ? { platform } : {}), ...(client ? { client } : {}) }), signal: AbortSignal.timeout(10000) }), 'the platform (connect-embodiment)');
    if (typeof dev?.controlUrl !== 'string' || typeof dev?.token !== 'string' || typeof dev?.embodimentId !== 'string')
        throw Error('connect-embodiment gave no control URL, token or embodiment');
    // The platform answers the thread the machine lives in (a host registering again lands on its own machine).
    return { threadId: typeof dev.threadId === 'string' ? dev.threadId : thread.threadId, embodimentId: dev.embodimentId, controlUrl: dev.controlUrl, token: dev.token };
}
/** The account's machines (GET /v1/accounts/me/hosts), parsed (world/network.js accountHosts). */
export async function accountHosts({ api, apiKey, fetchImpl = fetch }) {
    return parseAccountHosts(await json(await fetchImpl(`${api}/v1/accounts/me/hosts`, { headers: auth(apiKey), signal: AbortSignal.timeout(6000) }), 'the account host listing'));
}
export const runtimeSocketUrl = (controlUrl, token) => runtimeControlUrl(wsOf(controlUrl), token);
export const clientSocketUrl = (api, thread, apiKey, { binary = false } = {}) => `${wsOf(api)}/v1/rt/run/${encodeURIComponent(thread)}?token=${encodeURIComponent(apiKey)}&role=owner${binary ? '&binary=1' : ''}`;
