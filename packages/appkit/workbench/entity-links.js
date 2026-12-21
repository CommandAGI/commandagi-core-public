/**
 * Universal entity ID auto-linking for CommandAGI chat and report text.
 *
 * Pure, zero-dependency workbench module. Recognizes first-class entity IDs:
 * - `thread:<id>`
 * - `run:<id>`
 * - `obj:<id>` / `objective:<id>`
 * - `grant:<id>`
 * - `CRI-<id>`
 * - `host:<id>` / `computer:<id>`
 * - `device:<id>`
 * - `bulletin:<id>` / `post:<id>`
 *
 * Splits text into ordered `{ type: 'text', text }` and
 * `{ type: 'entity', raw, kind, id, displayName, href }` tokens using a
 * single-pass linear scanner that leaves fenced code blocks, inline code spans,
 * and URLs untouched.
 */

export const ENTITY_KINDS = Object.freeze([
    'thread',
    'run',
    'objective',
    'grant',
    'cri',
    'computer',
    'device',
    'bulletin',
]);

const KIND_ALIASES = Object.freeze({
    thread: 'thread',
    run: 'run',
    obj: 'objective',
    objective: 'objective',
    grant: 'grant',
    cri: 'cri',
    host: 'computer',
    computer: 'computer',
    device: 'device',
    bulletin: 'bulletin',
    post: 'bulletin',
});

const ENTITY_ROUTE_PREFIX = Object.freeze({
    thread: '/app/threads/live/',
    run: '/run/',
    objective: '/app/objectives/',
    grant: '/app/grants/',
    cri: '/app/cri/',
    computer: '/app/computers/',
    device: '/app/devices/',
    bulletin: '/app/bulletins/',
});

/** Bounded, non-backtracking entity pattern with disjoint prefixes. */
const ENTITY_TOKEN_RE = /(?:(thread|run|objective|obj|grant|computer|host|device|bulletin|post):([A-Za-z0-9][A-Za-z0-9._-]{0,127})|(CRI-[A-Za-z0-9][A-Za-z0-9._-]{0,127}))(?![A-Za-z0-9._-])/g;

/** Encoded path separators and dot segments that must be rejected in entity IDs. */
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;

/** ASCII control characters disallowed in entity IDs. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/** Characters immediately preceding a candidate that indicate it is part of a larger token, path, or email/SSH ref. */
const PREV_BLOCKED_RE = /[A-Za-z0-9_:/.\-@]/;

/** Characters that stop a scanned URL span. */
const URL_STOP_RE = /[\s<>"'`]/;

/** Scheme prefixes that introduce a URL/address span to protect from entity rewriting. */
const URL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]{1,23}:\/\/|mailto:)/i;

/**
 * Normalize an entity kind or alias (`obj` → `objective`, `host` → `computer`, `post` → `bulletin`).
 * Returns `null` for unknown kinds.
 */
export function normalizeEntityKind(kind) {
    if (typeof kind !== 'string')
        return null;
    const key = kind.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(KIND_ALIASES, key) ? KIND_ALIASES[key] : null;
}

/**
 * Map a CommandAGI entity kind and ID to its canonical workbench deep-link route.
 * Uses `encodeURIComponent(id)` so untrusted IDs can never break out of the route path
 * or introduce non-relative schemes. Returns `null` for unknown kinds or empty IDs.
 */
export function entityHref(kind, id) {
    const canonical = normalizeEntityKind(kind);
    if (!canonical || typeof id !== 'string')
        return null;
    if (CONTROL_CHAR_RE.test(id))
        return null;
    const trimmed = id.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..' || ENCODED_TRAVERSAL_RE.test(trimmed))
        return null;
    const prefix = ENTITY_ROUTE_PREFIX[canonical];
    if (!prefix)
        return null;
    return `${prefix}${encodeURIComponent(trimmed)}`;
}

function appendText(tokens, value) {
    if (!value)
        return;
    const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
    if (prev && prev.type === 'text')
        prev.text += value;
    else
        tokens.push({ type: 'text', text: value });
}

function resolveDisplayName(lookupDisplayName, kind, id, raw) {
    let found;
    if (typeof lookupDisplayName === 'function') {
        found = lookupDisplayName(kind, id, raw);
    }
    else if (lookupDisplayName instanceof Map) {
        found = lookupDisplayName.get(raw)
            ?? lookupDisplayName.get(`${kind}:${id}`)
            ?? lookupDisplayName.get(id);
    }
    else if (lookupDisplayName && typeof lookupDisplayName === 'object') {
        if (Object.prototype.hasOwnProperty.call(lookupDisplayName, raw))
            found = lookupDisplayName[raw];
        else if (Object.prototype.hasOwnProperty.call(lookupDisplayName, `${kind}:${id}`))
            found = lookupDisplayName[`${kind}:${id}`];
        else if (Object.prototype.hasOwnProperty.call(lookupDisplayName, id))
            found = lookupDisplayName[id];
    }
    if (typeof found === 'string') {
        const trimmed = found.trim();
        if (trimmed)
            return trimmed;
    }
    return raw;
}

/**
 * If `text` at `lineStart` opens a Markdown code fence (3+ backticks or tildes
 * with up to 3 leading spaces), return the index immediately after the closing
 * fence line (or `text.length` if unclosed). Otherwise return `-1`.
 */
function scanCodeFenceEnd(text, lineStart) {
    let i = lineStart;
    let spaces = 0;
    while (i < text.length && text[i] === ' ' && spaces < 3) {
        i++;
        spaces++;
    }
    const ch = text[i];
    if (ch !== '`' && ch !== '~')
        return -1;
    let fenceLen = 0;
    while (i + fenceLen < text.length && text[i + fenceLen] === ch)
        fenceLen++;
    if (fenceLen < 3)
        return -1;

    // Backtick info strings cannot contain backticks in CommonMark.
    let lineEnd = text.indexOf('\n', i + fenceLen);
    if (ch === '`') {
        const infoEnd = lineEnd === -1 ? text.length : lineEnd;
        if (text.indexOf('`', i + fenceLen) !== -1 && text.indexOf('`', i + fenceLen) < infoEnd)
            return -1;
    }
    if (lineEnd === -1)
        return text.length;

    let pos = lineEnd + 1;
    while (pos < text.length) {
        let j = pos;
        let closeSpaces = 0;
        while (j < text.length && text[j] === ' ' && closeSpaces < 3) {
            j++;
            closeSpaces++;
        }
        let closeLen = 0;
        while (j + closeLen < text.length && text[j + closeLen] === ch)
            closeLen++;
        const nextNl = text.indexOf('\n', pos);
        const curLineEnd = nextNl === -1 ? text.length : nextNl;
        if (closeLen >= fenceLen) {
            let k = j + closeLen;
            while (k < curLineEnd && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r'))
                k++;
            if (k === curLineEnd)
                return nextNl === -1 ? text.length : nextNl + 1;
        }
        if (nextNl === -1)
            return text.length;
        pos = nextNl + 1;
    }
    return text.length;
}

/**
 * Find the end index (exclusive) of a URL starting at `start`, or `-1` if `text`
 * does not begin a URL scheme here.
 */
function scanUrlEnd(text, start) {
    if (start > 0 && /[A-Za-z0-9_@/-]/.test(text[start - 1]))
        return -1;
    const head = text.slice(start, start + 32);
    const scheme = URL_SCHEME_RE.exec(head);
    if (!scheme)
        return -1;
    let end = start + scheme[0].length;
    if (end >= text.length || URL_STOP_RE.test(text[end]))
        return -1;

    let parenDepth = 0;
    let bracketDepth = 0;
    while (end < text.length) {
        const c = text[end];
        if (URL_STOP_RE.test(c))
            break;
        if (c === '(') {
            parenDepth++;
        }
        else if (c === ')') {
            if (parenDepth === 0)
                break;
            parenDepth--;
        }
        else if (c === '[') {
            bracketDepth++;
        }
        else if (c === ']') {
            if (bracketDepth === 0)
                break;
            bracketDepth--;
        }
        end++;
    }
    // Strip trailing sentence punctuation that is not part of the URL.
    while (end > start + scheme[0].length && /[.,;!?]/.test(text[end - 1]))
        end--;
    return end;
}

/**
 * Emit tokens for a plain-text segment guaranteed not to contain code fences,
 * inline code spans, or URLs.
 */
function tokenizePlainSegment(segment, lookupDisplayName, tokens) {
    if (!segment)
        return;
    ENTITY_TOKEN_RE.lastIndex = 0;
    let cursor = 0;
    let match;
    while ((match = ENTITY_TOKEN_RE.exec(segment)) !== null) {
        const start = match.index;
        const prevChar = start > 0 ? segment[start - 1] : '';
        if (prevChar && PREV_BLOCKED_RE.test(prevChar))
            continue;

        let raw = match[0];
        let kind;
        let id;
        if (match[3] !== undefined) {
            kind = 'cri';
            id = match[3];
        }
        else {
            kind = normalizeEntityKind(match[1]);
            id = match[2];
        }
        if (!kind || !id)
            continue;

        // Avoid absorbing trailing sentence periods into the entity ID.
        let trimmedDots = 0;
        while (id.length > 0 && id[id.length - 1] === '.') {
            id = id.slice(0, -1);
            trimmedDots++;
        }
        if (trimmedDots > 0)
            raw = raw.slice(0, raw.length - trimmedDots);
        if (!id || (kind === 'cri' && id.length <= 4))
            continue;

        const href = entityHref(kind, id);
        if (!href)
            continue;

        if (start > cursor)
            appendText(tokens, segment.slice(cursor, start));

        tokens.push({
            type: 'entity',
            raw,
            kind,
            id,
            displayName: resolveDisplayName(lookupDisplayName, kind, id, raw),
            href,
        });
        cursor = start + raw.length;
    }
    if (cursor < segment.length)
        appendText(tokens, segment.slice(cursor));
}

/**
 * Split chat/report `text` into ordered text and entity-link tokens.
 * Leaves fenced code blocks, inline code spans, and URLs untouched.
 *
 * @param {string} text
 * @param {((kind: string, id: string, raw: string) => string | null | undefined) | Map<string, string> | Record<string, string>} [lookupDisplayName]
 * @returns {Array<{ type: 'text', text: string } | { type: 'entity', raw: string, kind: string, id: string, displayName: string, href: string }>}
 */
export function parseEntityLinks(text, lookupDisplayName) {
    if (typeof text !== 'string' || text.length === 0)
        return [];

    const tokens = [];
    const len = text.length;
    let plainStart = 0;
    let i = 0;
    /** Tracks tick lengths known to have no closing match ahead (keeps scan O(n)). */
    const unmatchedTickLengths = new Set();

    const flushPlain = end => {
        if (end > plainStart)
            tokenizePlainSegment(text.slice(plainStart, end), lookupDisplayName, tokens);
    };

    while (i < len) {
        const atLineStart = i === 0 || text[i - 1] === '\n';
        if (atLineStart) {
            const fenceEnd = scanCodeFenceEnd(text, i);
            if (fenceEnd !== -1) {
                flushPlain(i);
                appendText(tokens, text.slice(i, fenceEnd));
                i = fenceEnd;
                plainStart = i;
                continue;
            }
        }

        const ch = text[i];
        if (ch === '`') {
            let tickLen = 1;
            while (i + tickLen < len && text[i + tickLen] === '`')
                tickLen++;

            let closePos = -1;
            if (!unmatchedTickLengths.has(tickLen)) {
                let search = i + tickLen;
                while (search < len) {
                    const idx = text.indexOf('`', search);
                    if (idx === -1)
                        break;
                    let runLen = 1;
                    while (idx + runLen < len && text[idx + runLen] === '`')
                        runLen++;
                    if (runLen === tickLen) {
                        closePos = idx + runLen;
                        break;
                    }
                    search = idx + runLen;
                }
                if (closePos === -1)
                    unmatchedTickLengths.add(tickLen);
            }

            if (closePos !== -1) {
                flushPlain(i);
                appendText(tokens, text.slice(i, closePos));
                i = closePos;
                plainStart = i;
                continue;
            }
            i += tickLen;
            continue;
        }

        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
            const urlEnd = scanUrlEnd(text, i);
            if (urlEnd !== -1) {
                flushPlain(i);
                appendText(tokens, text.slice(i, urlEnd));
                i = urlEnd;
                plainStart = i;
                continue;
            }
        }

        i++;
    }

    flushPlain(len);
    return tokens;
}
