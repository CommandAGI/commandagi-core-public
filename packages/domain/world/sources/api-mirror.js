/**
 * What the official-API mirrors share (ebay-messages, reverb-conversations, x-dm, gmail, outlook; docs/mirrors.md § 3):
 * the account's own OAuth token goes in a header (never a URL), and a refusal is a failed read whose message holds no
 * token. Pure.
 */

/** Throws `<id>: HTTP <status>` for any answer outside 2xx: never records. An expired token is a 401. */
export function okAll(id, responses) {
    for (const r of responses) if (r.status < 200 || r.status > 299) throw new Error(`${id}: HTTP ${r.status}`);
}

/** A JSON answer, or a failed read that says which adapter could not read it. */
export function json(id, r) {
    try {
        return JSON.parse(r.text);
    }
    catch {
        throw new Error(`${id}: the answer is not JSON`);
    }
}

/** The token a source needs, or a failed plan that names it (never its value). */
export function tokenOf(id, secrets, name) {
    const t = secrets?.[name];
    if (typeof t !== 'string' || !t) throw new Error(`${id}: ${name} is not held`);
    return t;
}

/** An ISO time as the answer wrote it, normalized; null when it is no time. */
export const isoOf = v => {
    const ms = Date.parse(String(v ?? ''));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** A body of HTML as plain text: tags out, the common entities decoded, white space folded. */
export function plainText(html) {
    if (typeof html !== 'string') return null;
    const t = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
    return t || null;
}
