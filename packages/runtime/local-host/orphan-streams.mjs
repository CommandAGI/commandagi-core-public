/**
 * An HTTP/2 response that comes after its request was aborted must not crash the host (2026-11-03).
 *
 * Node 26's fetch (undici 8) speaks HTTP/2 to a server that offers it, as Cloudflare does for the platform. When a
 * fetch is aborted on an established session (a round's stop, a request's timeout) while the server's answer is on its
 * way, undici closes its stream at once. The answer's HEADERS then arrive for a stream Node no longer knows, so Node
 * makes a new ClientHttp2Stream for it and emits it as the session's `stream` event, which undici does not listen to.
 * That stream has no `error` listener. When the session is next idle (4 s), undici destroys it with "socket idle
 * timeout", Node hands that error to the stream, and the unhandled `error` ends the process. Upstream: nodejs/undici
 * issue 6143, fix 6147 (an error sink and NGHTTP2_CANCEL on such streams).
 *
 * The same is done here, on undici's sessions only (a client session that refuses server push: `enablePush: false`,
 * so its `stream` event can be nothing but such a stream). The request it answers was aborted and its caller was told
 * so: nothing reads the stream, and closing it loses nothing.
 */
import http2 from 'node:http2';

let installed = false;

/** Install once per process; `log` hears of each such answer (its origin and status), so its call can be found. */
export function closeOrphanStreams({ log = () => { } } = {}) {
    if (installed)
        return;
    installed = true;
    const connect = http2.connect;
    http2.connect = function (authority, options, listener) {
        const session = connect.call(this, authority, options, listener);
        if (options && typeof options === 'object' && options.settings?.enablePush === false)
            session.on('stream', (stream, headers) => {
                stream.on('error', () => { });
                log(`[fetch] an HTTP/2 answer from ${String(authority)} (${headers?.[':status'] ?? 'no status'}) came after its request was aborted: closed`);
                stream.close(http2.constants.NGHTTP2_CANCEL);
            });
        return session;
    };
}
