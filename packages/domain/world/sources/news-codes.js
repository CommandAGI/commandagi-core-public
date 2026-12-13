/**
 * Country and language codes of the news adapters (docs/sources.md § gdelt-doc, § gdelt-events). GDELT names a
 * country three ways: DOC 2.0 by its English name ("Taiwan") or its FIPS 10-4 code in a query (`sourcecountry:CH` is
 * China), the events' locations by FIPS 10-4, and the events' actors by CAMEO (ISO 3166-1 alpha-3 for countries).
 * Records use ISO 3166-1 alpha-2 and BCP 47. Pure: English names come from `Intl.DisplayNames`, which every runtime of
 * the world package has.
 */

/**
 * ISO 3166-1 alpha-2 → FIPS 10-4, for the countries whose codes differ or that the blueprints name. A country absent
 * here has the same code in both (FR, IN, IR, BR, SA, TW, US …) or is not mapped; `fipsOf` then returns the ISO code.
 */
export const ISO_TO_FIPS = Object.freeze({
    CN: 'CH', RU: 'RS', UA: 'UP', IL: 'IS', JP: 'JA', KR: 'KS', KP: 'KN', DE: 'GM', GB: 'UK', TR: 'TU', NG: 'NI', ZA: 'SF',
    ES: 'SP', AT: 'AU', AU: 'AS', CH: 'SZ', SE: 'SW', PH: 'RP', VN: 'VM', SG: 'SN', PA: 'PM', YE: 'YM', IQ: 'IZ', LB: 'LE',
    PS: 'WE', DK: 'DA', IE: 'EI', CZ: 'EZ', PT: 'PO', PL: 'PL', CL: 'CI', CR: 'CS', DO: 'DR', GT: 'GT', HT: 'HA', MN: 'MG',
    MG: 'MA', MA: 'MO', BD: 'BG', BG: 'BU', BY: 'BO', BO: 'BL', BA: 'BK', KH: 'CB', LK: 'CE', TD: 'CD', CD: 'CG', CG: 'CF',
    DZ: 'AG', AO: 'AO', ME: 'MJ', RS: 'RI', SK: 'LO', SI: 'SI', OM: 'MU', KW: 'KU', BH: 'BA', QA: 'QA', AE: 'AE', EG: 'EG',
    SD: 'SU', SS: 'OD', NI: 'NU', NE: 'NG', NA: 'WA', GE: 'GG', AM: 'AM', AZ: 'AJ', KZ: 'KZ', KG: 'KG', TJ: 'TI', TM: 'TX',
    UZ: 'UZ', MM: 'BM', MY: 'MY', ID: 'ID', TH: 'TH', HK: 'HK', MO: 'MC', PK: 'PK', AF: 'AF', SY: 'SY', JO: 'JO', LY: 'LY',
    TN: 'TS', ET: 'ET', KE: 'KE', SO: 'SO', DJ: 'DJ', ER: 'ER', HN: 'HO', SV: 'ES', EE: 'EN', LV: 'LG', LT: 'LH', MD: 'MD',
    GR: 'GR', CY: 'CY', NZ: 'NZ', MX: 'MX', CA: 'CA', AR: 'AR', CO: 'CO', VE: 'VE', PE: 'PE', EC: 'EC', CU: 'CU', NL: 'NL',
    BE: 'BE', IT: 'IT', NO: 'NO', FI: 'FI', HU: 'HU', RO: 'RO', HR: 'HR', IS: 'IC', GH: 'GH', SN: 'SG', CI: 'IV', CM: 'CM',
    UG: 'UG', TZ: 'TZ', RW: 'RW', ZW: 'ZI', ZM: 'ZA', MZ: 'MZ', BW: 'BC', ML: 'ML', BF: 'UV', LR: 'LI', SL: 'SL', GN: 'GV',
    FR: 'FR', IN: 'IN', IR: 'IR', BR: 'BR', SA: 'SA', TW: 'TW', US: 'US',
});
const FIPS_TO_ISO = Object.freeze(Object.fromEntries(Object.entries(ISO_TO_FIPS).map(([iso, fips]) => [fips, iso])));

/** The FIPS 10-4 code of an ISO 3166-1 alpha-2 code (GDELT's `sourcecountry:` and the events' locations). */
export function fipsOf(iso) {
    const code = String(iso ?? '').toUpperCase();
    return ISO_TO_FIPS[code] ?? code;
}

/** The ISO 3166-1 alpha-2 code of a FIPS 10-4 code, or null when the table does not hold it. */
export function isoOfFips(fips) {
    return FIPS_TO_ISO[String(fips ?? '').toUpperCase()] ?? null;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/**
 * Withdrawn and reserved codes that `Intl.DisplayNames` names as their successor (HV is "Burkina Faso", FX "France",
 * YD "Yemen"): a name maps to the current code, never to one of these.
 */
const WITHDRAWN = new Set(['AN', 'BU', 'CS', 'DD', 'DY', 'FX', 'HV', 'NH', 'RH', 'SU', 'TP', 'UK', 'VD', 'YD', 'YU', 'ZR']);
/** GDELT DOC's country names that `Intl.DisplayNames` writes otherwise. */
const COUNTRY_ALIASES = {
    'Ivory Coast': 'CI', 'Czech Republic': 'CZ', 'Democratic Republic of the Congo': 'CD', 'Republic of the Congo': 'CG',
    Burma: 'MM', 'Occupied Palestinian Territory': 'PS', 'West Bank': 'PS', 'Gaza Strip': 'PS', 'Macau': 'MO', 'Turkey': 'TR',
    'South Korea': 'KR', 'North Korea': 'KP', 'Hong Kong': 'HK', 'Taiwan': 'TW', 'Russia': 'RU', 'Iran': 'IR',
    'Vietnam': 'VN', 'Syria': 'SY', 'Laos': 'LA', 'Bolivia': 'BO', 'Venezuela': 'VE', 'Tanzania': 'TZ', 'Moldova': 'MD',
    'Macedonia': 'MK', 'Swaziland': 'SZ', 'Cape Verde': 'CV', 'East Timor': 'TL', 'Brunei': 'BN', 'Micronesia': 'FM',
    'Vatican City': 'VA', 'Bahamas, The': 'BS', 'Gambia, The': 'GM', 'United Kingdom': 'GB', 'United States': 'US',
};
let countryNames = null;
/** The ISO 3166-1 alpha-2 code of a country's English name (GDELT DOC's `sourcecountry`), or null. */
export function isoOfCountryName(name) {
    if (!name) return null;
    if (!countryNames) {
        const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
        const map = new Map();
        for (const a of LETTERS) for (const b of LETTERS) {
            const code = a + b, label = WITHDRAWN.has(code) ? null : names.of(code);
            if (label && !/^\d/.test(label)) map.set(label.toLowerCase(), code);
        }
        for (const [label, code] of Object.entries(COUNTRY_ALIASES)) map.set(label.toLowerCase(), code);
        countryNames = map;
    }
    return countryNames.get(String(name).trim().toLowerCase()) ?? null;
}

/** ISO 639-1 codes GDELT translates or monitors: its 65 translingual languages and the ones it reads in English. */
const LANGUAGES = ['af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'ga', 'gl', 'gu', 'ha', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'kk', 'km', 'kn', 'ko', 'ku', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'my', 'ne', 'nl', 'no', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'si', 'sk', 'sl', 'so', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'uz', 'vi', 'yo', 'zh', 'zu'];
const LANGUAGE_ALIASES = { chinese: 'zh', norwegian: 'no', tagalog: 'tl', filipino: 'tl', farsi: 'fa', 'serbo-croatian': 'sh' };
let languageNames = null;
const languageLabel = code => new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(code);

/** The BCP 47 tag of a language's English name (GDELT DOC's `language`), or null. */
export function bcp47OfLanguageName(name) {
    if (!name) return null;
    if (!languageNames) {
        const map = new Map(LANGUAGES.map(code => [String(languageLabel(code) ?? code).toLowerCase(), code]));
        for (const [label, code] of Object.entries(LANGUAGE_ALIASES)) map.set(label, code);
        languageNames = map;
    }
    return languageNames.get(String(name).trim().toLowerCase()) ?? null;
}

/** GDELT DOC's `sourcelang:` word of a BCP 47 tag: the language's English name, lower case, without spaces. */
export function gdeltLanguageOf(tag) {
    const primary = String(tag ?? '').split('-')[0].toLowerCase();
    const label = primary ? languageLabel(primary) : null;
    if (!label) throw new Error(`news: no language for ${JSON.stringify(tag)}`);
    return label.toLowerCase().replace(/\s+/g, '');
}

/** A BCP 47 tag as written in a feed (`en-gb`, `pt_BR`, `ko-KR`) in its canonical case, or null. */
export function canonicalTag(tag) {
    const t = String(tag ?? '').trim().replace(/_/g, '-');
    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(t)) return null;
    try { return Intl.getCanonicalLocales(t)[0]; }
    catch { return null; }
}
