/**
 * The shell says an error as one sentence where the person is looking. The raw message and stack go to the events
 * pane (docs/regions.md). After commandagi's friendlyError, without its i18n plumbing.
 *
 * One exception, and it is absolute: the shell shows a physical-safety message word for word. An error is safety when
 * it carries `.safety = true` (the device adapters mark every error from a physical-execution path with `safetyError`),
 * or when its text speaks about physical state. Rewording "ack timeout; physical state unknown" into "something went
 * wrong" would hide exactly the fact that a person needs before touching the machine again.
 */
/** An Error whose message must reach the person verbatim. */
export function safetyError(message) { return Object.assign(Error(message), { safety: true }); }
/** Mark an error thrown on a physical path as safety (non-errors become one). Returns it for `throw asSafety(e)`. */
export function asSafety(e) {
    if (e && typeof e === 'object') {
        try {
            e.safety = true;
            return e;
        }
        catch { }
    }
    return safetyError(String(e?.message ?? e));
}
// Text that talks about the machine's physical state is safety even when an adapter forgot to mark it.
const PHYSICAL = /physical (state|execution)|^ALARM:|feed hold|emergency stop|e-stop/i;
export function isSafety(e) {
    if (e && typeof e === 'object' && e.safety === true)
        return true;
    return PHYSICAL.test(rawMessage(e));
}
function rawMessage(e) {
    if (typeof e === 'string')
        return e;
    if (e && typeof e === 'object' && typeof e.message === 'string')
        return e.message;
    return e === undefined || e === null ? '' : String(e);
}
/**
 * The sentences this module speaks, by the key the shell's catalogs give them (`workbench.error.<key>`): an HTTP
 * status is `status.<n>`. `friendly(e, say)` takes the shell's resolver (`say(key, english)`), so the sentence is in
 * the person's language; without one it is these English words. A safety message never goes through the resolver.
 */
// People's words (owner, 2026-11-19): no host, service, status code, path or folder mechanism in a sentence a person reads.
const STATUS = {
    400: 'That request could not be used; the details are in the events pane.',
    401: 'This page lost its connection; reload the page and try again.',
    403: 'You may not change this here.',
    404: 'That file or folder is no longer there.',
    408: 'That took too long to answer; try again.',
    409: 'It changed elsewhere; reload to see the latest before you try again.',
    412: 'The file changed since you opened it; reload it so nothing is overwritten.',
    413: 'That is too large to save here.',
    422: 'The contents were refused as invalid; the details are in the events pane.',
    429: 'Too many requests at once; wait a moment and try again.',
    500: 'That failed; the details are in the events pane.',
    502: 'Something it needs could not be reached; try again later.',
    503: 'That is unavailable right now; try again later.',
    504: 'That took too long to answer; try again.'
};
const SENTENCES = {
    network: 'This page could not reach CommandAGI; check that you are online and try again.',
    permission: 'Permission was denied; grant access where CommandAGI asks and try again.',
    // A write the file's place refuses (a 403 on a write: `write: true`), in the read-only note's words.
    readOnly: 'This file is read-only. Save a copy to your Drive to change it.',
    missing: 'That file or folder is no longer there.',
    quota: "This browser's storage is full; export or remove something and try again.",
    json: 'The file is not valid JSON; open it in the text editor to fix it.',
    aborted: 'Cancelled.',
    timeout: 'That took too long and was stopped; try again.',
    fallback: 'Something went wrong; the details are in the events pane.'
};
/** HTTP status from `.status`, or recovered from messages like "HTTP 404" or "saving x: 403 refused". */
function statusOf(e, msg) {
    const s = e && typeof e === 'object' ? Number(e.status) : NaN;
    if (Number.isInteger(s) && s >= 400 && s < 600)
        return s;
    const m = /(?:\bHTTP\s*|\bstatus\s*|:\s|→\s*)([45]\d\d)\b/i.exec(msg);
    return m ? Number(m[1]) : null;
}
/** Safe to show as it is: short, one line, words — not a stack, JSON, code or runtime complaint. */
function looksHuman(msg) {
    if (!msg || msg.length > 160 || /\n/.test(msg))
        return false;
    if (/[{}[\]<>]|\bat\s+\S+\s*\(|\.m?js:\d+/.test(msg))
        return false;
    if (/^[A-Z0-9_.-]+$/.test(msg) || (!msg.includes(' ') && /[_.]/.test(msg)))
        return false;
    if (/cannot read|undefined|is not a function|is not defined|null is not|unexpected token|exception|^[a-z]*error:/i.test(msg))
        return false;
    return true;
}
/** Every sentence above by catalog key (`workbench.error.<key>`): what the check holds the shell's catalogs to. */
export const ERROR_MESSAGES = { ...Object.fromEntries(Object.entries(STATUS).map(([n, m]) => [`status.${n}`, m])), ...SENTENCES };
/** One sentence for people. Safety errors come back verbatim. */
export function friendly(e, say = (key, english) => english) {
    const msg = rawMessage(e).trim(), sentence = key => say(`workbench.error.${key}`, ERROR_MESSAGES[key]);
    if (isSafety(e))
        return msg || 'the device reported a fault; its physical state is unknown.';
    // Written for people where it was raised (a refusal that quotes the code it would override): shown as it is.
    if (e && typeof e === 'object' && e.human === true && msg)
        return msg;
    const name = e && typeof e === 'object' ? String(e.name ?? '') : '', code = e && typeof e === 'object' ? String(e.code ?? '') : '';
    if (name === 'AbortError')
        return sentence('aborted');
    if (name === 'TimeoutError')
        return sentence('timeout');
    if (name === 'QuotaExceededError' || /quota/i.test(msg) && /exceed/i.test(msg))
        return sentence('quota');
    if (name === 'NotAllowedError' || name === 'SecurityError' || code === 'EACCES' || code === 'EPERM' || /permission denied/i.test(msg))
        return sentence('permission');
    if (name === 'NotFoundError' || code === 'ENOENT' || /\bENOENT\b/.test(msg))
        return sentence('missing');
    if (/failed to fetch|networkerror|load failed|network request failed|net::err_|ECONNREFUSED|ECONNRESET|offline/i.test(msg))
        return sentence('network');
    const status = statusOf(e, msg);
    if (status === 403 && e && typeof e === 'object' && e.write === true)
        return sentence('readOnly');
    if (status)
        return sentence(`status.${STATUS[status] ? status : status >= 500 ? 500 : 400}`);
    if (name === 'SyntaxError' && /json|unexpected token|position \d+/i.test(msg))
        return sentence('json');
    if (looksHuman(msg))
        return msg;
    return sentence('fallback');
}
/**
 * A request the other side refused, as an Error a person can be shown: its message the sentence (`friendly`), its
 * `detail` what was asked and what came back (for the events pane and logs), `status`, and `write` (a change: a 403 is
 * then a read-only file). `act` says what was asked ("saving notes.md"); `body` is the answer's text.
 */
export function refusedError(act, status, body = '', { write = false } = {}) {
    const e = Object.assign(Error(''), { status, write, detail: `${act}: ${status} ${String(body).trim()}`.trim() });
    e.message = friendly(e);
    return e;
}
/** { sentence, detail, safety }: the sentence for the toast, the raw message and stack for the events pane. */
export function describeError(e, say) {
    const msg = rawMessage(e), stack = e && typeof e === 'object' && typeof e.stack === 'string' ? e.stack : '';
    const raw = e && typeof e === 'object' && typeof e.detail === 'string' ? `${e.detail}\n${msg}` : msg;
    const detail = stack ? (stack.includes(msg) ? `${raw === msg ? '' : `${e.detail}\n`}${stack}` : `${raw}\n${stack}`) : raw;
    return { sentence: friendly(e, say), detail, safety: isSafety(e) };
}
