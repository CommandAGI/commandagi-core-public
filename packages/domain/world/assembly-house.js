/**
 * An assembly house's rules for the parts of a board (docs/eda-board-rules.md § assembly-house rules): the parts it
 * keeps in its basic library, the smallest chip package it places, and whether the board is soldered by hand. The
 * setting `eda.assemblyHouse` holds one; the part picker and the placer read it. Pure: no DOM, no network.
 */
import { JLCPCB_BASIC_PARTS, JLCPCB_BASIC_SOURCE } from './assembly-house-jlcpcb.js';

/** Imperial chip sizes, smallest first. A package named with one of them is a chip passive of that size. */
export const CHIP_SIZES = ['01005', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512'];
/** Packages whose joints lie under the body: they cannot be soldered by hand. */
const HIDDEN_JOINTS = /(^|[^A-Za-z])(BGA|[A-Z]?FBGA|LGA|WLCSP|CSP|QFN|DFN|SON|MLP|MLF)([^A-Za-z]|\d|$)/i;

/** The houses that ship a set: the rules it starts from, and its basic library with where the list came from. */
export const ASSEMBLY_HOUSES = Object.freeze({
    JLCPCB: Object.freeze({
        defaults: Object.freeze({ basicOnly: true, minPackage: '0603', handSolder: false }),
        source: JLCPCB_BASIC_SOURCE,
        basic: new Map(JLCPCB_BASIC_PARTS.map(([lcsc, mpn, pkg, category]) => [lcsc, { lcsc, mpn, package: pkg, category }])),
    }),
});

/** The chip size a package or footprint name states (`0603`, `R_0805_2012Metric`, `smd-0805`), or null. */
export function chipSizeOf(name) {
    const m = /(?:^|[^0-9])(01005|0201|0402|0603|0805|1206|1210|1812|2010|2512)(?![0-9])/.exec(String(name ?? ''));
    return m ? m[1] : null;
}

/** Whether `v` is a valid `eda.assemblyHouse` value: null, or { house?, basicOnly?, minPackage?, handSolder? }. */
export function assemblyHouseOk(v) {
    if (v === null) return true;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    if (!Object.keys(v).every(k => ['house', 'basicOnly', 'minPackage', 'handSolder'].includes(k))) return false;
    if (v.house !== undefined && !Object.hasOwn(ASSEMBLY_HOUSES, v.house)) return false;
    if (v.basicOnly !== undefined && typeof v.basicOnly !== 'boolean') return false;
    if (v.handSolder !== undefined && typeof v.handSolder !== 'boolean') return false;
    if (v.minPackage !== undefined && v.minPackage !== null && !CHIP_SIZES.includes(v.minPackage)) return false;
    // A basic library needs a house that has one.
    return !(v.basicOnly === true && v.house === undefined);
}

/**
 * The rules a setting value states, with the named house's defaults under it; null when no rules apply.
 * { house, library (a Map of LCSC number → part, or null), basicOnly, minPackage (or null), handSolder }.
 */
export function assemblyRules(value) {
    if (value === null || value === undefined) return null;
    if (!assemblyHouseOk(value)) throw Error('eda.assemblyHouse: not an assembly-house rule set');
    const house = value.house === undefined ? null : ASSEMBLY_HOUSES[value.house];
    const d = house?.defaults ?? {};
    return {
        house: value.house ?? null,
        library: house?.basic ?? null,
        basicOnly: value.basicOnly ?? d.basicOnly ?? false,
        minPackage: value.minPackage === undefined ? (d.minPackage ?? null) : value.minPackage,
        handSolder: value.handSolder ?? d.handSolder ?? false,
    };
}

/**
 * The refusals for one part: [] when the rules allow it, else a reason each. `part`: { lcsc (the "LCSC Part" field),
 * package (a package or footprint name) }. A part with no number is refused by a basic-only set: the house cannot
 * place a part it cannot find.
 */
export function partRefusals(rules, part) {
    if (!rules) return [];
    const out = [], who = part.ref ? `${part.ref}: ` : '';
    const lcsc = part.lcsc ? String(part.lcsc).trim().toUpperCase() : '';
    // The size is the footprint's, and the library's own package for a part it holds: either one under the minimum refuses.
    const sizes = [chipSizeOf(part.package), chipSizeOf(rules.library?.get(lcsc)?.package)].filter(Boolean);
    const size = sizes.sort((a, b) => CHIP_SIZES.indexOf(a) - CHIP_SIZES.indexOf(b))[0];
    if (rules.basicOnly) {
        if (!lcsc) out.push(`${who}no LCSC part number, so it is not known to be in ${rules.house}'s basic library`);
        else if (!rules.library.has(lcsc)) out.push(`${who}${lcsc} is not in ${rules.house}'s basic library`);
    }
    if (rules.minPackage && size && CHIP_SIZES.indexOf(size) < CHIP_SIZES.indexOf(rules.minPackage))
        out.push(`${who}${size} is smaller than the smallest package allowed, ${rules.minPackage}`);
    if (rules.handSolder && part.package && HIDDEN_JOINTS.test(part.package))
        out.push(`${who}${part.package} has its joints under the body, so it cannot be soldered by hand`);
    return out;
}

/** The refusals for every part of a board: [{ ref, reasons }] for the parts the rules refuse. */
export function boardRefusals(rules, parts) {
    return parts.map(p => ({ ref: p.ref ?? '', reasons: partRefusals(rules, p) })).filter(r => r.reasons.length);
}

/**
 * The basic parts a picker may offer under the rules, optionally of one `package`; the library, minus what the
 * package rules refuse. Null when the rules name no library.
 */
export function pickableParts(rules, { package: pkg } = {}) {
    if (!rules?.library) return null;
    return [...rules.library.values()].filter(p => (!pkg || p.package === pkg) && partRefusals({ ...rules, basicOnly: false }, p).length === 0);
}
