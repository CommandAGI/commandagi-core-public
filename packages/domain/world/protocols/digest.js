/**
 * HTTP Digest authentication as PrusaLink speaks it (pure; MD5 in plain JS so core stays free of node:crypto).
 *
 * The two PrusaLink lines disagree on the challenge, so this module builds the header from what the server said:
 *   Buddy (MK4 / MK3.9 / XL / MINI): realm "Printer API", no qop, no algorithm → RFC 2069:
 *     response = MD5( MD5(user:realm:pass) : nonce : MD5(METHOD:uri) )
 *   PrusaLink Python (MK3 + Pi): realm "Administrator", qop="auth", algorithm=MD5-sess → RFC 2617:
 *     HA1 = MD5( MD5(user:realm:pass) : nonce : cnonce ); response = MD5( HA1 : nonce : nc : cnonce : auth : HA2 )
 * It signs only MD5 / MD5-sess and qop auth / none. It refuses anything else (auth-int, SHA-256) by name.
 */
const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
/** MD5 of a string (UTF-8) or bytes, lowercase hex (RFC 1321). */
export function md5Hex(input) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    const n = bytes.length, blocks = ((n + 8) >>> 6) + 1;
    const buf = new Uint8Array(blocks * 64);
    buf.set(bytes);
    buf[n] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(blocks * 64 - 8, (n * 8) >>> 0, true);
    dv.setUint32(blocks * 64 - 4, Math.floor(n / 2 ** 29), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < buf.length; off += 64) {
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
            let F, g;
            if (i < 16) {
                F = (B & C) | (~B & D);
                g = i;
            }
            else if (i < 32) {
                F = (D & B) | (~D & C);
                g = (5 * i + 1) % 16;
            }
            else if (i < 48) {
                F = B ^ C ^ D;
                g = (3 * i + 5) % 16;
            }
            else {
                F = C ^ (B | ~D);
                g = (7 * i) % 16;
            }
            F = ((F >>> 0) + A + K[i] + dv.getUint32(off + g * 4, true)) >>> 0;
            A = D;
            D = C;
            C = B;
            B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
        }
        a0 = (a0 + A) >>> 0;
        b0 = (b0 + B) >>> 0;
        c0 = (c0 + C) >>> 0;
        d0 = (d0 + D) >>> 0;
    }
    const out = new DataView(new ArrayBuffer(16));
    [a0, b0, c0, d0].forEach((w, i) => out.setUint32(i * 4, w, true));
    return [...new Uint8Array(out.buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
}
/**
 * Parse a `WWW-Authenticate` header's Digest challenge, or null. Quoted values may contain commas
 * (`qop="auth,auth-int"`), so the parser tokenizes the header and does not split it.
 */
export function parseDigestChallenge(header) {
    if (!header)
        return null;
    const m = /(?:^|,\s*)Digest\s+/i.exec(header);
    if (!m)
        return null;
    const params = {};
    const re = /([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g;
    re.lastIndex = m.index + m[0].length;
    for (let p = re.exec(header); p; p = re.exec(header))
        params[p[1].toLowerCase()] = p[2] !== undefined ? p[2].replace(/\\(.)/g, '$1') : p[3] ?? '';
    if (!params.nonce)
        return null;
    return {
        realm: params.realm ?? '',
        nonce: params.nonce,
        qop: (params.qop ?? '').split(',').map(q => q.trim().toLowerCase()).filter(Boolean),
        opaque: params.opaque,
        algorithm: (params.algorithm ?? 'MD5').trim(), // RFC 7616 §3.3: absent means MD5
        stale: String(params.stale ?? '').toLowerCase() === 'true'
    };
}
/** Whether this module can sign a challenge; a reason string when it cannot. */
export function digestUnsupported(c) {
    if (!/^md5(-sess)?$/i.test(c.algorithm))
        return `digest algorithm ${c.algorithm} is not supported (MD5 and MD5-sess are)`;
    if (c.qop.length && !c.qop.includes('auth'))
        return `digest qop ${c.qop.join(',')} is not supported (auth is)`;
    return null;
}
const quote = s => String(s).replace(/(["\\])/g, '\\$1');
/**
 * The `Authorization` header for one request. `uri` is the request target exactly as sent, query included;
 * `nc` counts requests on this nonce (from 1); `cnonce` is the client nonce (random in the driver, fixed in tests).
 */
export function digestAuthorization({ challenge: c, username, password, method, uri, nc = 1, cnonce = '' }) {
    const why = digestUnsupported(c);
    if (why)
        throw Error(why);
    let ha1 = md5Hex(`${username}:${c.realm}:${password}`);
    if (/-sess$/i.test(c.algorithm))
        ha1 = md5Hex(`${ha1}:${c.nonce}:${cnonce}`);
    const ha2 = md5Hex(`${method.toUpperCase()}:${uri}`);
    const parts = [`username="${quote(username)}"`, `realm="${quote(c.realm)}"`, `nonce="${quote(c.nonce)}"`, `uri="${quote(uri)}"`];
    let response;
    if (c.qop.includes('auth')) {
        const ncHex = nc.toString(16).padStart(8, '0');
        response = md5Hex(`${ha1}:${c.nonce}:${ncHex}:${cnonce}:auth:${ha2}`);
        parts.push('qop=auth', `nc=${ncHex}`, `cnonce="${quote(cnonce)}"`);
    }
    else
        response = md5Hex(`${ha1}:${c.nonce}:${ha2}`); // RFC 2069: no nc, no cnonce
    parts.push(`response="${response}"`);
    if (c.algorithm.toUpperCase() !== 'MD5')
        parts.push(`algorithm=${c.algorithm}`);
    if (c.opaque !== undefined)
        parts.push(`opaque="${quote(c.opaque)}"`);
    return `Digest ${parts.join(', ')}`;
}
