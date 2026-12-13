/**
 * THE CONNECTOR ENGINE, its pure half (docs/namespace.md § connectors). A connector is a declared document,
 * `<name>.connector.tsx` (the SDK's `<connector>`, `sdk/typescript/src/design/connectors.ts`): a remote API as a folder
 * tree. This module reads one: which level of it lists a path, the requests that level makes, the entries their answers
 * declare (each with its licence, author, source, title and credit), a folder's children from those entries, and the
 * ZIP central directory an archive's members are read through by Range. It makes no request: the runtime half
 * (`packages/runtime/adapters/connector-source.js`) fetches, paces, caches and reads bytes, in the api worker and in the
 * local host alike.
 *
 * A template is a text with `{expr}` parts. `expr` is a reference and filters: `{a}` a binding's key (an object's
 * property name, a list's index; a path segment's text), `{a/x/y}` a pointer into its value (`*` takes every item of a
 * list or an object), `{$/x}` into the level's answer, `{info/x}` into a named request's answer; then `|keys`,
 * `|join:<sep>`, `|base`, `|stem`, `|ext` (the extension, lower case), `|text` (markup left out), `|name` (one name: its "/" made "-"), `|lower`, `|first`, `|unique`. `{@}` is the `id`
 * of the entry of the folder a level lists (a folder an API names by an id). A template with a part that reads nothing reads
 * nothing (null): an entry whose name, path or url reads nothing is not listed, and a field that reads nothing is not
 * set. A template that is one part keeps the value's type (a size stays a number).
 *
 * Pure: no DOM, no network, no clock.
 */

/** The most entries one level lists (the mounts' cap, docs/namespace.md § mounts and clones): past it, it is refused, never shown in part. */
export const CONNECTOR_LIST_MAX = 20000;
/** An entry's fields. `picture` is the source's own picture of it (a url, absolute or under the base, read from a
 *  declared host); a folder's picture stands for its files, as its licence does. */
export const PROVENANCE_FIELDS = Object.freeze(['title', 'author', 'licence', 'source', 'credit', 'picture']);

const refuse = message => Object.assign(Error(message), { code: 'connector' });

// ─── templates ────────────────────────────────────────────────────────────────

const FILTERS = new Set(['keys', 'join', 'base', 'stem', 'ext', 'name', 'text', 'lower', 'first', 'unique', 'fit']);

/** A template's parts: text and expressions, parsed once. Throws with why a template does not read. */
export function parseTemplate(template) {
    const src = String(template ?? '');
    const parts = [];
    let at = 0;
    while (at < src.length) {
        const open = src.indexOf('{', at);
        if (open < 0) {
            parts.push(src.slice(at));
            break;
        }
        if (open > at)
            parts.push(src.slice(at, open));
        const close = src.indexOf('}', open);
        if (close < 0)
            throw refuse(`the template ${JSON.stringify(src)} opens a { at ${open} and does not close it`);
        parts.push(parseExpr(src.slice(open + 1, close), src));
        at = close + 1;
    }
    return parts;
}

function parseExpr(text, src) {
    // `|join:<sep>` takes the rest of its piece as the separator, which may hold any character but "|" and "}".
    const [ref, ...pipes] = text.split('|');
    const path = ref.trim().split('/');
    const name = path.shift();
    if (!/^(?:\$|@|[A-Za-z_][A-Za-z0-9_]*)$/.test(name ?? ''))
        throw refuse(`the template ${JSON.stringify(src)} reads ${JSON.stringify(ref)}: a binding's name, $ or @, then /pointer`);
    if (path.some(s => s === ''))
        throw refuse(`the template ${JSON.stringify(src)} has an empty pointer segment in ${JSON.stringify(ref)}`);
    const filters = pipes.map(p => {
        const colon = p.indexOf(':');
        const id = (colon < 0 ? p : p.slice(0, colon)).trim();
        if (!FILTERS.has(id))
            throw refuse(`the template ${JSON.stringify(src)} names the filter ${JSON.stringify(id)} (${[...FILTERS].join(', ')})`);
        return { id, arg: colon < 0 ? undefined : p.slice(colon + 1) };
    });
    return { name, path, filters };
}

/** The value at a pointer, `*` taking every item; null when it reads nothing. */
function at(value, path) {
    let cur = [value], spread = false;
    for (const seg of path) {
        const next = [];
        for (const v of cur) {
            if (v === null || typeof v !== 'object')
                continue;
            if (seg === '*') {
                spread = true;
                next.push(...(Array.isArray(v) ? v : Object.values(v)));
            }
            else if (Object.prototype.hasOwnProperty.call(v, seg))
                next.push(v[seg]);
        }
        cur = next;
    }
    if (spread)
        return cur.filter(v => v !== undefined && v !== null);
    return cur.length && cur[0] !== undefined ? cur[0] : null;
}

/** `|fit:<px>`: of a list of images ({ url, width }), the url of the narrowest at least `px` wide, else the widest. */
function fitImage(value, px) {
    const images = (Array.isArray(value) ? value : []).filter(i => i && typeof i.url === 'string' && Number.isFinite(Number(i.width)));
    if (!images.length)
        return null;
    const wide = images.filter(i => Number(i.width) >= px).sort((a, b) => a.width - b.width);
    return (wide[0] ?? images.sort((a, b) => b.width - a.width)[0]).url;
}

function evalExpr(expr, scope) {
    let value;
    if (expr.name === '$')
        value = at(scope.$, expr.path);
    else {
        const b = scope.bindings[expr.name];
        if (b === undefined)
            return null;
        // A binding alone is its key; with a pointer, its value.
        value = expr.path.length ? at(b.value, expr.path) : b.key;
    }
    for (const f of expr.filters) {
        if (value === null || value === undefined)
            return null;
        if (f.id === 'keys')
            value = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : null;
        else if (f.id === 'join')
            value = Array.isArray(value) ? value.map(String).join(f.arg ?? ', ') : String(value);
        else if (f.id === 'first')
            value = Array.isArray(value) ? (value[0] ?? null) : value;
        else if (f.id === 'fit')
            value = fitImage(value, Number(f.arg));
        else if (f.id === 'unique')
            value = Array.isArray(value) ? [...new Set(value.map(String))] : value;
        else if (f.id === 'lower')
            value = String(value).toLowerCase();
        else if (f.id === 'text')
            value = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() || null;
        else if (f.id === 'name')
            value = segment(Array.isArray(value) ? value.join(', ') : value) || null;
        else if (f.id === 'base')
            value = String(value).split('/').filter(Boolean).pop() ?? null;
        else if (f.id === 'ext') {
            const base = String(value).split('/').filter(Boolean).pop() ?? '';
            value = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : null;
        }
        else if (f.id === 'stem') {
            const base = String(value).split('/').filter(Boolean).pop() ?? '';
            value = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
        }
    }
    if (Array.isArray(value) && !value.length)
        return null;
    return value === '' ? null : value;
}

/**
 * A template filled from `scope` ({ $, bindings }): null when a part reads nothing. `encode` percent-encodes each
 * filled part that stands beside text (a url's segment), keeping "/" so a pointer to a path stays a path.
 */
export function fill(parts, scope, { encode = false } = {}) {
    if (parts.length === 1 && typeof parts[0] !== 'string') {
        const v = evalExpr(parts[0], scope);
        return v === null || typeof v === 'object' ? (Array.isArray(v) ? v.map(String).join(', ') : null) : v;
    }
    let out = '';
    for (const p of parts) {
        if (typeof p === 'string') {
            out += p;
            continue;
        }
        const v = evalExpr(p, scope);
        if (v === null || (typeof v === 'object' && !Array.isArray(v)))
            return null;
        const s = Array.isArray(v) ? v.map(String).join(', ') : String(v);
        out += encode ? encodeURI(s).replace(/[?#&=+]/g, c => encodeURIComponent(c)) : s;
    }
    return out;
}

// ─── reading a connector ─────────────────────────────────────────────────────

const compile = (t, what) => {
    try {
        return parseTemplate(t);
    }
    catch (e) {
        throw refuse(`${what}: ${e.message}`);
    }
};
const compileFields = (attrs, what) => Object.fromEntries(PROVENANCE_FIELDS.filter(k => attrs?.[k] !== undefined).map(k => [k, compile(attrs[k], `${what} ${k}`)]));

function compileProducer(p, what) {
    if (p.kind === 'each')
        return { kind: 'each', in: parseExpr(String(p.in), String(p.in)), as: p.as, where: p.where === undefined ? null : parseExpr(String(p.where), String(p.where)), is: p.is, not: p.not, produce: p.produce.map(c => compileProducer(c, `${what} <each in="${p.in}">`)) };
    if (p.kind === 'dir')
        return { kind: 'dir', name: compile(p.name, `${what} <dir> name`), id: p.id === undefined ? null : compile(p.id, `${what} <dir> id`), zip: p.zip === undefined ? null : compile(p.zip, `${what} <dir> zip`), fields: compileFields(p, `${what} <dir>`) };
    const w = `${what} <file path="${p.path}">`;
    return {
        kind: 'file',
        path: compile(p.path, `${w} path`),
        url: p.url === undefined ? null : compile(p.url, `${w} url`),
        zip: p.zip === undefined ? null : compile(p.zip, `${w} zip`),
        member: p.member === undefined ? null : compile(p.member, `${w} member`),
        size: p.size === undefined ? null : typeof p.size === 'number' ? [p.size] : compile(p.size, `${w} size`),
        fields: compileFields(p, w),
    };
}

/**
 * A connector document (the SDK's `ConnectorDoc`) made ready to run: its templates parsed, its folders ordered by how
 * closely they match (more literal segments first). Throws with why it does not read.
 */
export function readConnector(doc) {
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.folders))
        throw refuse('a connector is the document a .connector.tsx declares (name, base, rate, cache, folders)');
    let base;
    try {
        base = new URL(doc.base);
    }
    catch {
        throw refuse(`the connector's base is not a url: ${doc.base}`);
    }
    if (base.protocol !== 'https:')
        throw refuse('a connector reads https only');
    const folders = doc.folders.map((f, order) => {
        const what = `<folder path="${f.path}">`;
        const segments = f.path === '' ? [] : f.path.split('/').map(s => (/^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(s)?.[1] ? { bind: /^\{(.+)\}$/.exec(s)[1] } : { name: s }));
        return {
            path: f.path,
            order,
            // A level that reads `{@}` lists a folder an API names by an id: its entry is read first, from the level above.
            usesId: JSON.stringify(f).includes('{@'),
            segments,
            literal: segments.filter(s => s.name !== undefined).length,
            get: f.get === undefined ? null : compile(f.get, `${what} get`),
            decode: f.decode ?? 'json',
            page: f.page ?? null,
            pageSize: f.pageSize ?? null,
            total: f.total === undefined ? null : compile(f.total, `${what} total`),
            next: f.next === undefined ? null : compile(f.next, `${what} next`),
            requests: (f.requests ?? []).map(r => ({ as: r.as, get: compile(r.get, `${what} <request as="${r.as}"> get`), decode: r.decode ?? 'json' })),
            here: compileFields(f.here ?? {}, `${what} <here>`),
            produce: f.produce.map(p => compileProducer(p, what)),
        };
    });
    folders.sort((a, b) => b.segments.length - a.segments.length || b.literal - a.literal || a.order - b.order);
    const licences = new Map((doc.licences ?? []).map(l => [String(l.value).toLowerCase(), l.spdx]));
    const hosts = new Set([base.hostname, ...(doc.hosts ?? [])].map(h => h.toLowerCase()));
    const fields = Object.fromEntries(PROVENANCE_FIELDS.filter(k => typeof doc[k] === 'string').map(k => [k, doc[k]]));
    return Object.freeze({ doc, name: doc.name, base: base.href.replace(/\/+$/, ''), rate: doc.rate, cache: doc.cache, hosts, credential: doc.credential ?? null, licences, fields, folders });
}

/**
 * The level that lists `path`: the folder whose path matches it most closely, else the nearest folder above it that
 * matches its start (its entries hold the rest). → { folder, vars, under } (`under`: the path below the folder's), or
 * null when no folder lists it.
 */
export function levelFor(connector, path) {
    const segs = String(path ?? '').split('/').filter(Boolean);
    for (let n = segs.length; n >= 0; n--)
        for (const folder of connector.folders) {
            if (folder.segments.length !== n)
                continue;
            const vars = {};
            let ok = true;
            for (let i = 0; i < n && ok; i++) {
                const s = folder.segments[i];
                if (s.name !== undefined)
                    ok = s.name === segs[i];
                else
                    vars[s.bind] = segs[i];
            }
            if (ok)
                return { folder, vars, base: segs.slice(0, n).join('/'), under: segs.slice(n).join('/') };
        }
    return null;
}

const scopeOf = (vars, answers = {}, id = null) => ({
    $: answers.$ ?? null,
    bindings: {
        ...(id === null ? {} : { '@': { key: id, value: id } }),
        ...Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, { key: v, value: v }])),
        ...Object.fromEntries(Object.entries(answers).filter(([k]) => k !== '$').map(([k, v]) => [k, { key: k, value: v }])),
    },
});

/** A url a connector names: absolute, or a path under its base. Null when the template read nothing. */
export function urlOf(connector, parts, scope) {
    const filled = fill(parts, scope, { encode: parts.length > 1 });
    if (filled === null)
        return null;
    const s = String(filled);
    if (/^https?:\/\//i.test(s))
        return s;
    return `${connector.base}${s.startsWith('/') ? '' : '/'}${s}`;
}

/** Whether a connector may send a request to `url`: https, to its base's host or one of its `hosts`. */
export function hostAllowed(connector, url) {
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && connector.hosts.has(u.hostname.toLowerCase());
    }
    catch {
        return false;
    }
}

/**
 * The requests a level makes: its own (`$`, the first page when it pages) and its named ones, each { as, url, decode }.
 * A level with no `get` and no requests writes its entries out and makes none.
 */
export function requestsOf(connector, level) {
    const scope = scopeOf(level.vars, {}, level.id ?? null);
    const out = [];
    if (level.folder.get) {
        let url = urlOf(connector, level.folder.get, scope);
        // A level that pages by offset names its page size in its own query (`rows=1000`); the offset starts at 0.
        if (url && level.folder.page && level.folder.page !== 'link' && !level.folder.next) {
            const u = new URL(url);
            u.searchParams.set(level.folder.page, '0');
            url = u.href;
        }
        if (url)
            out.push({ as: '$', url, decode: level.folder.decode });
    }
    for (const r of level.folder.requests) {
        const url = urlOf(connector, r.get, scope);
        if (url)
            out.push({ as: r.as, url, decode: r.decode });
    }
    for (const r of out)
        if (!hostAllowed(connector, r.url))
            throw refuse(`${connector.name} asks ${new URL(r.url).hostname}, which is not its base's host or one of its hosts`);
    return out;
}

/**
 * The next pages after the first answer of a level that pages by offset: the urls of every page up to `total`. A
 * level that pages by `Link: rel="next"` is followed by the runtime (the header is not in the answer).
 */
export function pagesAfter(connector, level, firstUrl, first) {
    const f = level.folder;
    if (!f.page || f.page === 'link' || f.next)
        return [];
    const total = f.total ? Number(fill(f.total, scopeOf(level.vars, { $: first }, level.id ?? null))) : NaN;
    if (!Number.isFinite(total) || total <= f.pageSize)
        return [];
    if (total > CONNECTOR_LIST_MAX)
        throw refuse(`${connector.name}: ${level.base || '/'} holds ${total} entries, more than ${CONNECTOR_LIST_MAX}, the most a listing shows; it is not shown in part`);
    const out = [];
    for (let offset = f.pageSize; offset < total; offset += f.pageSize) {
        const u = new URL(firstUrl);
        u.searchParams.set(f.page, String(offset));
        out.push(u.href);
    }
    return out;
}

/**
 * The url of the page after `answer` of a level that pages by a token (`next`: the token read from the answer), or null
 * when the answer names no next page.
 */
export function nextPage(connector, level, url, answer) {
    const f = level.folder;
    if (!f.next)
        return null;
    const token = fill(f.next, scopeOf(level.vars, { $: answer }, level.id ?? null));
    if (token === null)
        return null;
    const u = new URL(url);
    u.searchParams.set(f.page, String(token));
    return u.href;
}

/** An entry's name or path segment as a folder holds it: no "/", no "." or ".." alone, no control character. */
const segment = s => String(s).replace(/[\u0000-\u001f]/g, '').replace(/\//g, '-').trim().slice(0, 255);
const cleanPath = s => {
    const segs = String(s).split('/').map(x => x.replace(/[\u0000-\u001f]/g, '').trim()).filter(Boolean);
    return segs.some(x => x === '.' || x === '..') ? null : segs.join('/');
};

/** A licence as the connector names it: its `<licence>` map, part by part of an "A AND B" expression; else as written. */
export function licenceOf(connector, value) {
    if (value === null || value === undefined || value === '')
        return null;
    const v = String(value).trim();
    const whole = connector.licences.get(v.toLowerCase());
    if (whole)
        return whole;
    const parts = v.split(/\s+(AND|OR)\s+/);
    return parts.map((p, i) => (i % 2 ? p : connector.licences.get(p.toLowerCase()) ?? p)).join(' ');
}

function fieldsOf(connector, compiled, scope) {
    const out = {};
    for (const [k, parts] of Object.entries(compiled)) {
        const v = fill(parts, scope);
        if (v === null)
            continue;
        out[k] = k === 'licence' ? licenceOf(connector, v) : k === 'picture' ? urlOf(connector, [String(v)], {}) : String(v);
    }
    return out;
}

/**
 * The entries a level's answers declare, flat: { path (below the level, may hold "/"), kind: 'file' | 'dir', size,
 * url | zip+member | zip (a dir whose files are an archive's members), fields }. `answers`: { $: the level's answer (or a
 * page of it), <name>: each named request's } (`placeEntries` places them).
 */
export function entriesOf(connector, level, answers = {}) {
    const out = [];
    const place = path => path;
    const run = (producers, scope) => {
        for (const p of producers) {
            if (p.kind === 'each') {
                const v = evalExprRaw(p.in, scope);
                const items = Array.isArray(v) ? v.map((value, key) => ({ key, value })) : v && typeof v === 'object' ? Object.entries(v).map(([key, value]) => ({ key, value })) : [];
                for (const item of items) {
                    const inner = { ...scope, bindings: { ...scope.bindings, [p.as]: item } };
                    if (p.where) {
                        const seen = String(p.where.filters.length ? evalExpr(p.where, inner) : evalExprRaw(p.where, inner));
                        if (p.not !== undefined ? seen === String(p.not) : seen !== String(p.is))
                            continue;
                    }
                    run(p.produce, inner);
                }
                continue;
            }
            if (out.length >= CONNECTOR_LIST_MAX)
                throw refuse(`${connector.name}: ${level.base || '/'} declares more than ${CONNECTOR_LIST_MAX} entries, the most a listing shows; it is not shown in part`);
            if (p.kind === 'dir') {
                const name = fill(p.name, scope);
                const clean = name === null ? null : cleanPath(name);
                if (!clean)
                    continue;
                const zip = p.zip ? urlOf(connector, p.zip, scope) : null;
                if (p.zip && !zip)
                    continue;
                const id = p.id ? fill(p.id, scope) : null;
                out.push({ path: place(clean), kind: 'dir', size: 0, ...(id !== null ? { id: String(id) } : {}), ...(zip ? { zip } : {}), fields: fieldsOf(connector, p.fields, scope) });
                continue;
            }
            const path = fill(p.path, scope);
            const clean = path === null ? null : cleanPath(path);
            if (!clean)
                continue;
            const url = p.url ? urlOf(connector, p.url, scope) : null;
            const zip = p.zip ? urlOf(connector, p.zip, scope) : null;
            const member = p.member ? fill(p.member, scope) : null;
            if (p.url ? !url : !(zip && member))
                continue;
            const size = p.size ? Number(fill(p.size, scope)) : 0;
            out.push({ path: place(clean), kind: 'file', size: Number.isFinite(size) && size > 0 ? size : 0, ...(url ? { url } : { zip, member: String(member) }), fields: fieldsOf(connector, p.fields, scope) });
        }
    };
    run(level.folder.produce, scopeOf(level.vars, answers, level.id ?? null));
    return placeEntries(out);
}

const sameBytes = e => `${e.kind}|${e.url ?? ''}|${e.zip ?? ''}|${e.member ?? ''}|${e.id ?? ''}`;
/**
 * Entries placed at their paths: two at one path that name the same bytes are one (a record that lists a file twice);
 * two that name different bytes are both kept, the later one at " 2", " 3" …. `placed`: the paths already held (a
 * level's earlier pages), path → what it names.
 */
export function placeEntries(entries, placed = new Map()) {
    const out = [];
    for (const e of entries) {
        let p = e.path, n = 2;
        while (placed.has(p) && placed.get(p) !== sameBytes(e))
            p = `${e.path} ${n++}`;
        if (placed.has(p))
            continue;
        placed.set(p, sameBytes(e));
        out.push(p === e.path ? e : { ...e, path: p });
    }
    return out;
}

/** The fields a level says of its own folder (`<here>`), read from its answers. */
export function hereOf(connector, level, answers = {}) {
    return fieldsOf(connector, level.folder.here, scopeOf(level.vars, answers, level.id ?? null));
}

function evalExprRaw(expr, scope) {
    if (expr.name === '$')
        return at(scope.$, expr.path);
    const b = scope.bindings[expr.name];
    if (b === undefined)
        return null;
    return expr.path.length ? at(b.value, expr.path) : b.key;
}

/**
 * The children of the folder `under` (a path below the level) among a level's entries: each entry at it, and a folder
 * for each first segment of the deeper ones. → [{ name, kind, size, entry? }] sorted by name (folders first), or null
 * when `under` is no folder of them.
 */
export function childrenAt(entries, under) {
    const prefix = under ? `${under}/` : '';
    const out = new Map();
    let found = !under;
    for (const e of entries) {
        if (under && e.path === under) {
            if (e.kind !== 'dir')
                return null;
            found = true;
            continue;
        }
        if (!e.path.startsWith(prefix))
            continue;
        found = true;
        const rest = e.path.slice(prefix.length);
        const slash = rest.indexOf('/');
        if (slash < 0) {
            out.set(rest, { name: rest, kind: e.kind, size: e.size, entry: e });
            continue;
        }
        const name = rest.slice(0, slash);
        if (!out.has(name))
            out.set(name, { name, kind: 'dir', size: 0 });
    }
    if (!found)
        return null;
    return [...out.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
}

/** The entry at `under` among a level's entries, or null. */
export const entryAt = (entries, under) => entries.find(e => e.path === under) ?? null;

/** Fields merged broad → specific: a nearer value wins, a missing one leaves the broader one. */
export function mergeFields(...layers) {
    const out = {};
    for (const l of layers)
        for (const k of PROVENANCE_FIELDS)
            if (l && typeof l[k] === 'string' && l[k])
                out[k] = l[k];
    return out;
}

// ─── ZIP by Range ─────────────────────────────────────────────────────────────

/** The bytes a reader asks of an archive's end to find its central directory: the end record and its longest comment. */
export const ZIP_TAIL = 22 + 65535 + 20;

/**
 * Where an archive's central directory is, from its last bytes (`tail`, the archive's final `tail.length` bytes of
 * `size`). → { offset, size, count } or { zip64: offset } when the archive is ZIP64 and its ZIP64 end record must be
 * read at that offset (then `zip64End`). Throws when the bytes are no archive's end.
 */
export function zipEnd(tail, size) {
    const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    const base = size - tail.length;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (v.getUint32(i, true) !== 0x06054b50)
            continue;
        const count = v.getUint16(i + 10, true), cdSize = v.getUint32(i + 12, true), cdOffset = v.getUint32(i + 16, true);
        if (v.getUint16(i + 4, true) !== 0)
            throw refuse('a multi-disk archive is not read');
        if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            const loc = i - 20;
            if (loc < 0 || v.getUint32(loc, true) !== 0x07064b50)
                throw refuse('a ZIP64 archive whose locator is not before its end record');
            return { zip64: Number(v.getBigUint64(loc + 8, true)) };
        }
        if (cdOffset + cdSize > base + i)
            throw refuse('the archive is truncated: its central directory ends past its end record');
        return { offset: cdOffset, size: cdSize, count };
    }
    throw refuse('not a zip archive (no end of central directory in its last bytes)');
}

/** The central directory's place from a ZIP64 end record (its first 56 bytes). */
export function zip64End(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 56 || v.getUint32(0, true) !== 0x06064b50)
        throw refuse('not a ZIP64 end of central directory record');
    return { count: Number(v.getBigUint64(32, true)), size: Number(v.getBigUint64(40, true)), offset: Number(v.getBigUint64(48, true)) };
}

const td = new TextDecoder();
/**
 * An archive's members from its central directory's bytes: [{ name, method, size, csize, local, crc, flags }], folders
 * left out. ZIP64 sizes and offsets are read from each entry's extra field.
 */
export function zipMembers(cd) {
    const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const out = [];
    let p = 0;
    while (p + 46 <= cd.length && v.getUint32(p, true) === 0x02014b50) {
        const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
        let csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
        const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
        let local = v.getUint32(p + 42, true);
        const name = td.decode(cd.subarray(p + 46, p + 46 + nlen));
        // ZIP64: the extra field (id 1) holds, in order, each value its 32-bit field marked 0xffffffff.
        for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen;) {
            const id = v.getUint16(x, true), len = v.getUint16(x + 2, true);
            if (id === 1) {
                let q = x + 4;
                if (size === 0xffffffff) {
                    size = Number(v.getBigUint64(q, true));
                    q += 8;
                }
                if (csize === 0xffffffff) {
                    csize = Number(v.getBigUint64(q, true));
                    q += 8;
                }
                if (local === 0xffffffff)
                    local = Number(v.getBigUint64(q, true));
            }
            x += 4 + len;
        }
        p += 46 + nlen + xlen + clen;
        if (!name.endsWith('/'))
            out.push({ name, method, size, csize, local, crc, flags });
    }
    return out;
}

/** Where a member's data starts, from the first 30 bytes of its local header (at `member.local`). */
export function zipDataStart(header, member) {
    const v = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (header.length < 30 || v.getUint32(0, true) !== 0x04034b50)
        throw refuse(`${member.name}: its local header is not where the central directory says`);
    if (member.flags & 1)
        throw refuse(`${member.name}: an encrypted member is not read`);
    if (member.method !== 0 && member.method !== 8)
        throw refuse(`${member.name}: compression method ${member.method} is not read (stored and deflate are)`);
    return member.local + 30 + v.getUint16(26, true) + v.getUint16(28, true);
}

/** A ZIP's members as a level's entries below a folder of it: each member a file, read by Range. */
export function zipEntries(members, zip, fields = {}) {
    return members.map(m => ({ path: cleanPath(m.name), kind: 'file', size: m.size, zip, member: m.name, fields })).filter(e => e.path);
}
