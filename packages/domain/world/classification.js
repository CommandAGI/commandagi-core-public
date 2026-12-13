/**
 * CLASSIFICATION — what kind of business, product or service a thing is, said on purpose by its account (docs/formats.md
 * § classification). Any company file, product file, storefront offer or marketplace listing may carry:
 *
 *   codes   standard codes as `scheme:code` strings ("naics:541511", "unspsc:43232100", "hs:847989").
 *   tags    free words the account chooses ("robotics", "3d printing"): lower case, trimmed, short.
 *
 * Codes give the ontology a shared structure that the embedding sphere alone does not (owner, 2026-11-17): a search
 * filters by a code's prefix (`naics:54` holds `naics:541511`), the sphere colours its points by one, and the
 * compliance register matches an industry obligation against a company's business codes.
 *
 * One validator for every surface: the company app, the SDKs' readers, the api worker's search index and an org's
 * listings call it. Pure: no DOM, no network.
 */

/**
 * The schemes, each with its grammar. `business` schemes classify an economic activity (what a company does; the
 * compliance register reads these), `product` schemes a good or a service (what is sold). A code is hierarchical: a
 * shorter code of one scheme is the group of every longer code it starts.
 */
export const SCHEMES = Object.freeze({
    // North American Industry Classification System: sector (2 digits) to national industry (6).
    naics: { kind: 'business', name: 'NAICS', pattern: /^\d{2,6}$/, example: 'naics:541511', grammar: '2 to 6 digits' },
    // EU NACE Rev. 2: a section letter, or a division (2 digits), group (28.4) or class (28.41).
    nace: { kind: 'business', name: 'NACE', pattern: /^(?:[A-U]|\d{2}(?:\.\d{1,2})?)$/, example: 'nace:28.41', grammar: 'a section letter A-U, or a division, group or class (28, 28.4, 28.41)' },
    // UN ISIC Rev. 4: a section letter, or a division to class (2 to 4 digits).
    isic: { kind: 'business', name: 'ISIC', pattern: /^(?:[A-U]|\d{2,4})$/, example: 'isic:2822', grammar: 'a section letter A-U, or 2 to 4 digits' },
    // US SIC (1987): major group to industry, 2 to 4 digits.
    sic: { kind: 'business', name: 'SIC', pattern: /^\d{2,4}$/, example: 'sic:3569', grammar: '2 to 4 digits' },
    // Australian and New Zealand SIC (2006): a division letter, or a subdivision to class (2 to 4 digits).
    anzsic: { kind: 'business', name: 'ANZSIC', pattern: /^(?:[A-S]|\d{2,4})$/, example: 'anzsic:2469', grammar: 'a division letter A-S, or 2 to 4 digits' },
    // Japan Standard Industrial Classification: a division letter, or a major group to industry (2 to 4 digits).
    jsic: { kind: 'business', name: 'JSIC', pattern: /^(?:[A-T]|\d{2,4})$/, example: 'jsic:2694', grammar: 'a division letter A-T, or 2 to 4 digits' },
    // UN Standard Products and Services Code: segment, family, class, commodity (2, 4, 6 or 8 digits).
    unspsc: { kind: 'product', name: 'UNSPSC', pattern: /^(?:\d{2}){1,4}$/, example: 'unspsc:43232100', grammar: '2, 4, 6 or 8 digits' },
    // GS1 Global Product Classification: every level (segment, family, class, brick) is an 8-digit code.
    gs1: { kind: 'product', name: 'GS1 GPC', pattern: /^\d{8}$/, example: 'gs1:10001234', grammar: '8 digits (a GPC brick or a level above it)' },
    // Harmonized System (customs): chapter, heading, subheading (2, 4, 6 digits); a national tariff line to 10.
    hs: { kind: 'product', name: 'HS', pattern: /^(?:\d{2}){1,5}$/, example: 'hs:847989', grammar: '2, 4, 6, 8 or 10 digits' },
});

export const SCHEME_NAMES = Object.freeze(Object.keys(SCHEMES));
export const BUSINESS_SCHEMES = Object.freeze(SCHEME_NAMES.filter(s => SCHEMES[s].kind === 'business'));
export const PRODUCT_SCHEMES = Object.freeze(SCHEME_NAMES.filter(s => SCHEMES[s].kind === 'product'));

/** The most codes and tags one thing carries, and the longest tag: a classification, not a keyword list. */
export const MAX_CODES = 20, MAX_TAGS = 20, MAX_TAG_LENGTH = 40;

const said = v => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/** Why `raw` is not a code, or null when it is one. */
export function codeProblem(raw) {
    if (typeof raw !== 'string') return `a code is a "scheme:code" text, not ${said(raw)}`;
    const i = raw.indexOf(':');
    if (i <= 0) return `${said(raw)} is not a code: write it as scheme:code (${SCHEMES.naics.example})`;
    const scheme = raw.slice(0, i), code = raw.slice(i + 1);
    const s = Object.hasOwn(SCHEMES, scheme) ? SCHEMES[scheme] : null;
    if (!s) return `${said(raw)}: "${scheme}" is not a known scheme (${SCHEME_NAMES.join(', ')})`;
    if (!s.pattern.test(code)) return `${said(raw)}: a ${s.name} code is ${s.grammar} (${s.example})`;
    return null;
}

/**
 * Why `prefix` is not a code prefix a filter takes, or null: a scheme (`naics`, `naics:`) or a scheme and the start
 * of a code (`naics:54`, `nace:28.`). A prefix holds no wildcard, so a store may match it as `prefix%`.
 */
export function prefixProblem(prefix) {
    const p = String(prefix ?? '');
    const i = p.indexOf(':');
    const scheme = i < 0 ? p : p.slice(0, i);
    if (!Object.hasOwn(SCHEMES, scheme)) return `code ${JSON.stringify(p)}: "${scheme}" is not a known scheme (${SCHEME_NAMES.join(', ')})`;
    const code = i < 0 ? '' : p.slice(i + 1);
    if (code && !/^[0-9A-Z.]+$/.test(code)) return `code ${JSON.stringify(p)}: a code prefix is digits, a section letter or a dot`;
    return null;
}

/** `{ scheme, code }` of a code, or null when it is not one. */
export function parseCode(raw) {
    if (codeProblem(raw)) return null;
    const i = raw.indexOf(':');
    return { scheme: raw.slice(0, i), code: raw.slice(i + 1) };
}

/** Why `raw` is not a tag, or null. A tag is lower case and trimmed, with single spaces, 1 to 40 characters. */
export function tagProblem(raw) {
    if (typeof raw !== 'string') return `a tag is a text, not ${said(raw)}`;
    const norm = normalizeTag(raw);
    if (!norm) return 'a tag is not empty';
    if (norm.length > MAX_TAG_LENGTH) return `${said(raw)}: a tag is at most ${MAX_TAG_LENGTH} characters`;
    if (norm !== raw) return `${said(raw)}: write the tag as ${said(norm)} (lower case, trimmed, single spaces)`;
    return null;
}

/** A tag as a file writes it: trimmed, lower case, single spaces. */
export const normalizeTag = raw => String(raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The problems of a list of codes, each with `at` before it; `schemes` narrows the schemes allowed, `max` the count (a
 * rule of the jurisdiction catalog names every industry it covers, so it takes more than one thing's classification).
 */
export function codesProblems(codes, { at = 'codes', schemes = null, max = MAX_CODES } = {}) {
    if (codes === undefined) return [];
    if (!Array.isArray(codes)) return [`${at} must be a list of "scheme:code" texts (${SCHEMES.naics.example}).`];
    const out = [];
    if (codes.length > max) out.push(`${at} holds at most ${max} codes, not ${codes.length}.`);
    const seen = new Set();
    for (const c of codes) {
        const p = codeProblem(c);
        if (p) { out.push(`${at}: ${p}.`); continue; }
        const scheme = c.slice(0, c.indexOf(':'));
        if (schemes && !schemes.includes(scheme)) out.push(`${at}: ${said(c)} is a ${SCHEMES[scheme].kind} code; here a code is of ${schemes.join(', ')}.`);
        if (seen.has(c)) out.push(`${at}: ${said(c)} is written twice.`);
        seen.add(c);
    }
    return out;
}

/** The problems of a list of tags, each with `at` before it. */
export function tagsProblems(tags, { at = 'tags' } = {}) {
    if (tags === undefined) return [];
    if (!Array.isArray(tags)) return [`${at} must be a list of words ("robotics").`];
    const out = [];
    if (tags.length > MAX_TAGS) out.push(`${at} holds at most ${MAX_TAGS} tags, not ${tags.length}.`);
    const seen = new Set();
    for (const t of tags) {
        const p = tagProblem(t);
        if (p) { out.push(`${at}: ${p}.`); continue; }
        if (seen.has(t)) out.push(`${at}: ${said(t)} is written twice.`);
        seen.add(t);
    }
    return out;
}

/** The problems of a thing's `codes` and `tags` (absent is none), `at` naming the thing. */
export function classificationProblems(thing, { at = '', schemes = null } = {}) {
    const pre = at ? `${at} ` : '';
    return [...codesProblems(thing?.codes, { at: `${pre}codes`, schemes }), ...tagsProblems(thing?.tags, { at: `${pre}tags` })];
}

/** True when every code is a code (absent is valid). */
export const validCodes = (codes, opts) => codesProblems(codes, opts).length === 0;
/** True when every tag is a tag (absent is valid). */
export const validTags = tags => tagsProblems(tags).length === 0;

/**
 * Whether `code` is under `prefix`: the same scheme, and its code starts with the prefix's (`naics:54` holds
 * `naics:541511`; `nace:28` holds `nace:28.41`). A prefix of only a scheme (`naics` or `naics:`) holds every code of it.
 */
export function matchesPrefix(code, prefix) {
    const c = parseCode(code);
    if (!c) return false;
    const p = String(prefix ?? '');
    const i = p.indexOf(':');
    if (i < 0 || i === p.length - 1) return c.scheme === (i < 0 ? p : p.slice(0, i));
    return c.scheme === p.slice(0, i) && c.code.startsWith(p.slice(i + 1));
}

/** Whether any of `codes` is under any of `prefixes`. */
export const anyUnder = (codes, prefixes) => (codes ?? []).some(c => (prefixes ?? []).some(p => matchesPrefix(c, p)));

/** The codes of business schemes: what an industry obligation of the compliance register reads. */
export const businessCodes = codes => (codes ?? []).filter(c => BUSINESS_SCHEMES.includes(parseCode(c)?.scheme));
/** The codes of product schemes. */
export const productCodes = codes => (codes ?? []).filter(c => PRODUCT_SCHEMES.includes(parseCode(c)?.scheme));

/**
 * Every group a code is in, from its scheme down to itself (`naics:541511` → naics, naics:5, naics:54 … naics:541511;
 * `nace:28.41` → nace, nace:2, nace:28, nace:28.4, nace:28.41). A search index writes these so that an exact match on
 * one of them is a prefix match on the code.
 */
export function codePrefixes(code) {
    const c = parseCode(code);
    if (!c) return [];
    const out = [c.scheme];
    for (let n = 1; n <= c.code.length; n++) if (c.code[n - 1] !== '.') out.push(`${c.scheme}:${c.code.slice(0, n)}`);
    return out;
}

/**
 * A code cut to `depth` characters of its code (dots do not count), the group a colour or a legend stands for:
 * `codeAtDepth('naics:541511', 2)` is `naics:54`. A code shorter than `depth` is itself.
 */
export function codeAtDepth(code, depth) {
    const c = parseCode(code);
    if (!c) return null;
    let n = 0, i = 0;
    for (; i < c.code.length && n < depth; i++) if (c.code[i] !== '.') n++;
    return `${c.scheme}:${c.code.slice(0, i)}`;
}

/** A thing's classification as stored beside it: `{ codes, tags }` with only what it carries (both may be empty). */
export const classificationOf = thing => ({
    codes: Array.isArray(thing?.codes) ? thing.codes.filter(c => !codeProblem(c)) : [],
    tags: Array.isArray(thing?.tags) ? thing.tags.filter(t => !tagProblem(t)) : [],
});
