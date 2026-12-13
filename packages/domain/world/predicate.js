/**
 * The record predicate and the promotion rule (docs/scripts.md § own run or record). Pure: no clock, no network.
 *
 * A thing gets its own thread (a folder with a `<name>.script.tsx`) when any of these holds: (a) it persists and gathers its
 * own history, (b) others need to follow it, wake on it or name it, (c) it needs its own access or terms, (d) its volume
 * would drown its parent. Otherwise it stays a record in a thread that exists. A script says which of its records name
 * such a thing as data, in a `<discover when slug>`, and the runtime decides with `promotion` below.
 *
 * `when` is one condition or a list of them (any one holds). A condition is an object whose every term holds:
 *
 *   { class: "security.kev*" }                                   a glob on the class (`*` any run, `?` one character)
 *   { class: "security.cve", "data.cvss3": { gte: 9 } }          a data path, with an operator
 *   { "data.ransomware": "Known" }                                a string is a glob; a number or a boolean is equal
 *   { "data.kevAdded": { exists: true } }                         a value is there (not null)
 *   { "data.details": { contains: "exploited in the wild" } }    a word or phrase in a text, case ignored
 *
 * A term's name is `class`, `about`, `key`, `title` or `data.<path>`. A path through a list takes each element: the
 * term holds when one of them holds (`data.packages.fixed` of an advisory's packages).
 */
/** Does a glob (`*` any run of characters, `?` one character) match a text (a class, a value)? */
export function classMatches(glob, text) {
    const re = new RegExp(`^${String(glob).split('').map(c => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
    return re.test(String(text));
}

/** The operators of a term, and what each takes. */
const OPS = {
    eq: v => ['string', 'number', 'boolean'].includes(typeof v),
    ne: v => ['string', 'number', 'boolean'].includes(typeof v),
    gt: v => typeof v === 'number' || typeof v === 'string',
    gte: v => typeof v === 'number' || typeof v === 'string',
    lt: v => typeof v === 'number' || typeof v === 'string',
    lte: v => typeof v === 'number' || typeof v === 'string',
    in: v => Array.isArray(v) && v.length > 0 && v.length <= 100 && v.every(x => ['string', 'number', 'boolean'].includes(typeof x)),
    glob: v => typeof v === 'string',
    contains: v => typeof v === 'string' && v.length > 0,
    exists: v => typeof v === 'boolean',
};
/** A term's name: a record field, or a path of its data. */
const NAME = /^(class|about|key|title|event_type|data(\.[A-Za-z_][\w]*)+)$/;
/** A data path as a discover's slug, name and props say it (`conversation`, `data.cve`). */
export const DATA_PATH = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/;
/** A prop that takes the thing's slug, whatever path gave it. */
export const SLUG_PROP = '$slug';
/** The most conditions one `when` lists, and terms one condition says. */
const MAX_CONDITIONS = 16, MAX_TERMS = 12;

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Why a `when` cannot be read; empty when it can. Null (or absent) is every record. */
export function whenProblems(when) {
    if (when === null || when === undefined) return [];
    const list = Array.isArray(when) ? when : [when];
    if (!list.length) return ['when lists at least one condition'];
    if (list.length > MAX_CONDITIONS) return [`when lists at most ${MAX_CONDITIONS} conditions`];
    const out = [];
    for (const [i, cond] of list.entries()) {
        const at = Array.isArray(when) ? `when[${i}]` : 'when';
        if (!plain(cond)) { out.push(`${at} is an object of terms ({ class: "security.kev" }), not ${JSON.stringify(cond)}`); continue; }
        const terms = Object.entries(cond);
        if (terms.length > MAX_TERMS) out.push(`${at} says at most ${MAX_TERMS} terms`);
        for (const [name, test] of terms) {
            if (!NAME.test(name)) { out.push(`${at}: ${JSON.stringify(name)} is class, about, key, title or a data path (data.cvss3)`); continue; }
            if (test === null || ['string', 'number', 'boolean'].includes(typeof test)) continue;
            if (Array.isArray(test)) { if (!OPS.in(test)) out.push(`${at}.${name}: a list is the values allowed (at most 100 words or numbers)`); continue; }
            if (!plain(test) || !Object.keys(test).length) { out.push(`${at}.${name} is a value or an operator ({ gte: 9 }), not ${JSON.stringify(test)}`); continue; }
            for (const [op, v] of Object.entries(test)) {
                if (!Object.hasOwn(OPS, op)) out.push(`${at}.${name}: ${op} is not an operator (${Object.keys(OPS).join(', ')})`);
                else if (!OPS[op](v)) out.push(`${at}.${name}.${op} does not take ${JSON.stringify(v)}`);
            }
        }
    }
    return out;
}

/** Every value at a path of an object; a list on the way gives each of its elements. */
function valuesAt(root, segments) {
    let level = [root];
    for (const seg of segments) {
        const next = [];
        for (const v of level) {
            if (v === null || typeof v !== 'object') continue;
            const got = Array.isArray(v) ? v.flatMap(x => (x !== null && typeof x === 'object' ? [x[seg]] : [])) : [v[seg]];
            for (const g of got) if (g !== undefined) next.push(g);
        }
        level = next;
    }
    return level.flatMap(v => (Array.isArray(v) ? v : [v])).filter(v => v !== undefined);
}

/** The values a term's name reads from a record. */
function read(record, name) {
    if (name === 'class' || name === 'event_type' || name === 'about' || name === 'key' || name === 'title') return record?.[name] === undefined ? [] : [record[name]];
    return valuesAt(record?.data, name.split('.').slice(1));
}

const order = (a, b) => (typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string') ? (a < b ? -1 : a > b ? 1 : 0) : null;

function holdsOp(op, want, v) {
    switch (op) {
        case 'eq': return v === want;
        case 'ne': return v !== want;
        case 'gt': return order(v, want) === 1;
        case 'gte': { const o = order(v, want); return o === 1 || o === 0; }
        case 'lt': return order(v, want) === -1;
        case 'lte': { const o = order(v, want); return o === -1 || o === 0; }
        case 'in': return want.includes(v);
        case 'glob': return typeof v === 'string' && classMatches(want, v);
        case 'contains': return typeof v === 'string' && v.toLowerCase().includes(want.toLowerCase());
        default: return false;
    }
}

function holdsTerm(record, name, test) {
    const values = read(record, name).filter(v => v !== null);
    if (test === null) return values.length === 0;
    if (typeof test === 'string') return values.some(v => typeof v === 'string' && classMatches(test, v));
    if (typeof test === 'number' || typeof test === 'boolean') return values.includes(test);
    if (Array.isArray(test)) return values.some(v => test.includes(v));
    if (Object.hasOwn(test, 'exists') && (values.length > 0) !== test.exists) return false;
    const ops = Object.entries(test).filter(([op]) => op !== 'exists');
    return !ops.length || values.some(v => ops.every(([op, want]) => holdsOp(op, want, v)));
}

/** Does a record satisfy `when`? Null (or absent) holds for every record. */
export function whenHolds(when, record) {
    if (when === null || when === undefined) return true;
    const list = Array.isArray(when) ? when : [when];
    return list.some(cond => plain(cond) && Object.entries(cond).every(([name, test]) => holdsTerm(record, name, test)));
}

/**
 * Whether a `when` reads a record's body: its `data`, its `about`. False when every term reads what a message's
 * envelope already carries (`class`, `key`, `title`), so a follower can decide from the message alone.
 */
export function whenReadsBody(when) {
    if (when === null || when === undefined) return false;
    const list = Array.isArray(when) ? when : [when];
    return list.some(cond => plain(cond) && Object.keys(cond).some(name => name !== 'class' && name !== 'key' && name !== 'title'));
}

/**
 * The slug: what names the thing, one folder per value, ever. A data path (`data.cve`, `conversation`), or
 * `{ paths: [...], pattern }`: the first value of the paths, in order, that the pattern (a regular expression) takes;
 * a path to a list takes its elements (an advisory's `aliases`).
 */
export function slugProblems(slug) {
    if (typeof slug === 'string') return DATA_PATH.test(slug) ? [] : [`slug is a data path (data.cve), not ${JSON.stringify(slug)}`];
    if (!plain(slug)) return [`slug is a data path or { paths, pattern }, not ${JSON.stringify(slug)}`];
    const out = [];
    for (const k of Object.keys(slug)) if (k !== 'paths' && k !== 'pattern') out.push(`slug has paths and pattern, not ${k}`);
    const { paths, pattern } = slug;
    if (!Array.isArray(paths) || !paths.length || paths.length > 8 || !paths.every(p => typeof p === 'string' && DATA_PATH.test(p)))
        out.push('slug.paths is a list of one to eight data paths');
    if (pattern !== undefined && pattern !== null) {
        if (typeof pattern !== 'string' || !pattern || pattern.length > 200) out.push('slug.pattern is a regular expression of at most 200 characters');
        else try { new RegExp(pattern); } catch { out.push(`slug.pattern is not a regular expression: ${JSON.stringify(pattern)}`); }
    }
    return out;
}

/** The values at a discover's data path (`data.` is optional: a slug, a name and a prop read the record's data). */
const dataValues = (record, path) => valuesAt(record?.data, path.replace(/^data\./, '').split('.'));

/** A value as a folder's id: a word or a finite number, as text; null when it is neither. */
const asText = v => (typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' && v.trim() ? v.trim() : null);

/** The slug of a record, or null when none of its paths gives one. */
export function slugValue(slug, record) {
    const paths = typeof slug === 'string' ? [slug] : slug?.paths ?? [];
    const re = typeof slug === 'object' && slug?.pattern ? new RegExp(slug.pattern) : null;
    for (const path of paths) for (const v of dataValues(record, path)) {
        const text = asText(v);
        if (text !== null && (!re || re.test(text))) return text;
    }
    return null;
}

/** The first value at a data path, as text; null when absent. */
export const valueAt = (record, path) => {
    for (const v of dataValues(record, path)) { const t = asText(v); if (t !== null) return t; }
    return null;
};

/** A folder's word from a name a person reads: lower case, letters, digits and `-`, at most 48. */
export function folderWord(text) {
    const s = String(text)
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48)
        .replace(/-+$/g, '');
    return /^[a-z0-9]/.test(s) ? s : '';
}

/** A short, stable hash of an id (FNV-1a, base 36), to keep two things of one name apart. */
export function shortHash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36).padStart(7, '0').slice(0, 7);
}

/**
 * The folder of a thing: `<into>/<word>`, the word made from its name (else its id); a name whose word is not the id's
 * own gets the id's hash, so two things of one name are two folders.
 */
export function folderOf(into, id, name = id) {
    const word = folderWord(name) || 'c';
    return `${into}/${word === folderWord(id) ? word : `${word}-${shortHash(id)}`}`;
}

/**
 * The promotion decision for one record under a discover's rule `{ into, when, slug, name, props }`: `{ own: true, id,
 * folder, props }` when the record names a thing that gets its own thread, else `{ own: false, why }` (the record stays
 * a record of the thread it is in). Whether the folder is already there is the runtime's to know: a thing is promoted
 * once, and its later records reach its thread through its own follows.
 */
export function promotion(rule, record) {
    if (!whenHolds(rule.when ?? null, record)) return { own: false, why: 'when does not hold' };
    const id = slugValue(rule.slug, record);
    if (id === null) return { own: false, why: 'the record names no slug' };
    const name = (rule.name ? valueAt(record, rule.name) : null) ?? id;
    const props = {};
    for (const [k, path] of Object.entries(rule.props ?? {})) {
        // `$slug` is the thing's slug itself (an advisory names its CVE among its aliases, not at one path).
        const v = path === SLUG_PROP ? id : valueAt(record, path);
        if (v !== null) props[k] = v;
    }
    return { own: true, id, folder: folderOf(rule.into, id, name), props };
}
