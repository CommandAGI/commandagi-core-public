/**
 * A FACT A FILE DOES NOT KNOW, OR KNOWS ONLY ABOUT (the SDK's `facts.ts`; docs/formats.md § companies, "unknown, said
 * so"). Any attribute of a company, a brand and their children, and any field of an engagement file, may hold
 * `{ unknown: "<why>" }` (the fact exists and its value is not known: why, and what would settle it) or
 * `{ about: <value> }` (a value known only roughly). Absent is not unknown: absent says nothing.
 *
 * A reader computes on `known(doc)`: every unknown taken out (so nothing computes with it, and nothing takes a
 * default in its place) and every `about` replaced by its value. It shows `openFacts(doc)`: each unknown, by its path,
 * with its reason; and it says "about" beside a value `approximate(doc)` names. Pure.
 */
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Whether `v` is `{ unknown: "<why>" }`. */
export const isUnknown = v => plain(v) && Object.keys(v).length === 1 && typeof v.unknown === 'string' && v.unknown.trim() !== '';
/** Whether `v` is `{ about: <value> }`. */
export const isAbout = v => plain(v) && Object.keys(v).length === 1 && 'about' in v && v.about !== null && v.about !== undefined;
/** Why `v` is unknown, or null when it is not. */
export const unknownWhy = v => (isUnknown(v) ? v.unknown.trim() : null);

/** `doc` with every unknown fact taken out (a field) or left out (a list's item), and every approximate one its value. */
export function known(doc) {
    if (isAbout(doc)) return known(doc.about);
    if (Array.isArray(doc)) return doc.filter(x => !isUnknown(x)).map(known);
    if (!plain(doc)) return doc;
    const out = {};
    for (const [k, v] of Object.entries(doc)) if (!isUnknown(v)) out[k] = known(v);
    return out;
}

/** Each unknown fact of `doc`: `{ path, why }`, `path` the fields from the root (`entity/formed`, `papers/2/status`). */
export function openFacts(doc, at = '') {
    if (isUnknown(doc)) return [{ path: at, why: unknownWhy(doc) }];
    const join = k => (at ? `${at}/${k}` : String(k));
    if (Array.isArray(doc)) return doc.flatMap((x, i) => openFacts(x, join(i)));
    if (!plain(doc) || isAbout(doc)) return [];
    return Object.entries(doc).flatMap(([k, v]) => openFacts(v, join(k)));
}

/** Each approximate fact of `doc`: `{ path, value }`. */
export function approximate(doc, at = '') {
    const join = k => (at ? `${at}/${k}` : String(k));
    if (isAbout(doc)) return [{ path: at, value: doc.about }];
    if (Array.isArray(doc)) return doc.flatMap((x, i) => approximate(x, join(i)));
    if (!plain(doc)) return [];
    return Object.entries(doc).flatMap(([k, v]) => approximate(v, join(k)));
}
