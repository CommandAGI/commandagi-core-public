/**
 * A part's identity across panes (docs/regions.md § linked selection): the keys by which a 3D body, a schematic or
 * board part and a line of a design's roll-up name one part. Two things are the same part when they share a key. Pure.
 *
 *   id:<id>          a body's id, an item's id, a roll-up line's id (the first body of its part number)
 *   pn:<number>      the owner's part number (`engineering.partNumber`)
 *   mpn:<number>     the manufacturer's part number (`engineering.mpn`)
 *
 * The roll-up merges the bodies of one part number into one line (logistics.js mergeLines), so a line and each of its
 * bodies share `pn:`; a line with no part number is its one body or item, and shares `id:`.
 */

/** The keys of a part: { id?, partNumber?, mpn? } → ['id:…', 'pn:…', 'mpn:…'] (only those it states). */
export function partKeys({ id, partNumber, mpn } = {}) {
    const out = [];
    const put = (prefix, v) => { const s = String(v ?? '').trim(); if (s) out.push(`${prefix}:${s}`); };
    put('id', id);
    put('pn', partNumber);
    put('mpn', mpn);
    return out;
}

/** Whether two lists of keys name one part. */
export function samePart(a = [], b = []) {
    if (!a.length || !b.length)
        return false;
    const set = new Set(a);
    return b.some(k => set.has(k));
}

/** Whether `keys` names any part of a selection (a list of keys). */
export const inSelection = (keys, selection) => samePart(keys, selection);
