/**
 * The terms of an asset's licence, read from its SPDX id (docs/libraries.md § licences on the tiles). A library tile
 * says the licence and what it lets a person do; a file whose licence is not one of these is not offered, because
 * nothing here can say what it allows. Pure: strings only.
 *
 * Fields: `id` (SPDX), `name` (as a person reads it), `url`, `adapt` (changes allowed), `commercial` (commercial use
 * allowed), `attribution` (the author must be named), `shareAlike` (an adaptation keeps this licence).
 */
const CC = (id, name, path, { adapt = true, commercial = true, shareAlike = false } = {}) =>
    Object.freeze({ id, name, url: `https://creativecommons.org/licenses/${path}/4.0/`, adapt, commercial, attribution: true, shareAlike });

const TERMS = [
    CC('CC-BY-4.0', 'CC BY 4.0', 'by'),
    CC('CC-BY-SA-4.0', 'CC BY-SA 4.0', 'by-sa', { shareAlike: true }),
    CC('CC-BY-NC-4.0', 'CC BY-NC 4.0', 'by-nc', { commercial: false }),
    CC('CC-BY-NC-SA-4.0', 'CC BY-NC-SA 4.0', 'by-nc-sa', { commercial: false, shareAlike: true }),
    CC('CC-BY-ND-4.0', 'CC BY-ND 4.0', 'by-nd', { adapt: false }),
    CC('CC-BY-NC-ND-4.0', 'CC BY-NC-ND 4.0', 'by-nc-nd', { adapt: false, commercial: false }),
    Object.freeze({ id: 'CC0-1.0', name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', adapt: true, commercial: true, attribution: false, shareAlike: false }),
    Object.freeze({ id: 'MIT', name: 'MIT', url: 'https://spdx.org/licenses/MIT.html', adapt: true, commercial: true, attribution: true, shareAlike: false }),
    Object.freeze({ id: 'Apache-2.0', name: 'Apache 2.0', url: 'https://spdx.org/licenses/Apache-2.0.html', adapt: true, commercial: true, attribution: true, shareAlike: false }),
    Object.freeze({ id: 'BSD-3-Clause', name: 'BSD 3-Clause', url: 'https://spdx.org/licenses/BSD-3-Clause.html', adapt: true, commercial: true, attribution: true, shareAlike: false }),
];

/** The same id however it is written: `CC-BY-4.0`, `cc by 4.0`, `CC_BY_4.0`. */
const squash = s => String(s ?? '').toLowerCase().replace(/[\s_-]+/g, '');
const BY_SQUASHED = new Map(TERMS.map(t => [squash(t.id), t]));

/** The terms of the licence `id` names, or null when it names none of the licences above. */
export function licenceTerms(id) {
    return typeof id === 'string' && id.trim() ? BY_SQUASHED.get(squash(id)) ?? null : null;
}

/**
 * LICENCES THAT FORBID REDISTRIBUTION (docs/libraries.md § licences, hands-off). The platform lists every asset with
 * its source's licence and leaves its use to the designer, with one limit: an asset whose licence forbids passing its
 * bytes on is never copied. It is listed as a reference that reads from its source (a connector's entry always is),
 * and an ingestion leaves it out (`ingestPlan`). Each id is what its source writes; each reason is from its licence,
 * read 2026-11-06.
 */
const REFUSES = new Map([
    ['licenseref-poser-eula', 'the Poser EULA lets its content be used in renders and products, not redistributed as models'],
    ['licenseref-adobe-stock', 'Adobe Stock\'s licence forbids redistributing the asset as a stand-alone file'],
    ['licenseref-cryengine-agreement', 'the CRYENGINE agreement limits its assets to CRYENGINE projects'],
    ['scea', 'the SCEA Shared Source License lets its content be used, not passed on outside its terms'],
    ['licenseref-3drt-testing', '3DRT gave it for testing glTF, not for redistribution'],
    ['licenseref-stanford-graphics', 'the Stanford 3D Scanning Repository asks that its models are fetched from it, not redistributed'],
    ['licenseref-sketchfab-standard', 'Sketchfab\'s Standard licence forbids redistributing the model'],
    ['licenseref-sketchfab-free-standard', 'Sketchfab\'s Free Standard licence forbids redistributing the model'],
    ['licenseref-sketchfab-editorial', 'Sketchfab\'s Editorial licence forbids redistributing the model'],
    ['licenseref-quaternius-qal-1.0', 'the Quaternius Asset License forbids redistributing the assets as assets, free or paid'],
]);
/** Licences that pass bytes on as their terms say: the open licences above, and a dataset's ODC-By. */
const PASSES = new Set([...TERMS.map(t => squash(t.id)), squash('ODC-By-1.0')]);

/** The parts of a licence expression (`CC-BY-4.0 AND LicenseRef-LegalMark-Khronos`): each id, in order. */
export const licenceParts = expr => String(expr ?? '').split(/\s+(?:AND|OR|WITH)\s+|[()]/).map(s => s.trim()).filter(Boolean);

/**
 * Whether an asset under `expr` may be copied (its bytes passed on): `{ copy: true }`, or `{ copy: false, why }`. A
 * licence part that forbids it, or one nothing here can read (an unknown LicenseRef, none stated), refuses the copy;
 * a trademark notice (`LicenseRef-LegalMark-*`) is a notice, not a licence, and refuses nothing.
 */
export function redistribution(expr) {
    const parts = licenceParts(expr);
    if (!parts.length)
        return { copy: false, why: 'it states no licence, so nothing says it may be passed on' };
    for (const p of parts) {
        const k = p.toLowerCase();
        if (/^licenseref-legalmark-/.test(k))
            continue;
        const why = REFUSES.get(k);
        if (why)
            return { copy: false, why };
        if (!PASSES.has(squash(p)))
            return { copy: false, why: `its licence ${p} is not one we can read, so nothing says it may be passed on` };
    }
    return { copy: true };
}

/** How a licence expression reads on a tile: each part's name (`CC BY 4.0`, `Poser EULA`), trademark notices left out. */
export function licenceLabel(expr) {
    const names = licenceParts(expr).filter(p => !/^licenseref-legalmark-/i.test(p)).map(p => licenceTerms(p)?.name ?? p.replace(/^LicenseRef-/i, '').replace(/-/g, ' '));
    return names.length ? [...new Set(names)].join(' + ') : null;
}

/**
 * An ingestion's plan: which items it copies and which it lists by reference only, by their licences. `items`:
 * [{ licence, … }]. → { copy: [item], reference: [{ ...item, why }] }. Nothing in `reference` is ever copied.
 */
export function ingestPlan(items) {
    const copy = [], reference = [];
    for (const item of items) {
        const r = redistribution(item.licence);
        if (r.copy)
            copy.push(item);
        else
            reference.push({ ...item, why: r.why });
    }
    return { copy, reference };
}
