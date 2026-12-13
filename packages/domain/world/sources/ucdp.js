import { bodyOf, clip, csvRows, fnv32 } from './text.js';
import { isoOfCountryName } from './news-codes.js';
import { UCDP_GEO_U } from '../schemas/conflict.js';

const PAGE = 'https://ucdp.uu.se/downloads/';
/** A monthly UCDP Candidate file: `GEDEvent_v<yy>_0_<month>.csv` (the half-year file `v26_01_26_06` is not monthly). */
const MONTHLY = /https:\/\/ucdp\.uu\.se\/downloads\/candidateged\/GEDEvent_v(\d+)_0_(\d+)\.csv/gi;
const VIOLENCE = { 1: 'state-based', 2: 'non-state', 3: 'one-sided' };
const DAY_MS = 86400000;

/**
 * UCDP's country names that the English region names do not hold. A name in parentheses is the state's earlier name
 * (`Russia (Soviet Union)`); the part before it is tried first.
 */
const COUNTRY_ALIASES = {
    'dr congo': 'CD', 'congo': 'CG', 'united states of america': 'US', 'bosnia-herzegovina': 'BA', 'kingdom of eswatini': 'SZ',
    'north macedonia': 'MK', 'macedonia, frm': 'MK', 'ivory coast': 'CI', 'east timor': 'TL', 'vietnam': 'VN', 'laos': 'LA',
    'czech republic': 'CZ', 'turkey': 'TR', 'cape verde': 'CV', 'brunei': 'BN', 'micronesia': 'FM',
};

/** The ISO 3166-1 alpha-2 code of a UCDP country name, or null. */
export function isoOfUcdpCountry(name) {
    const full = String(name ?? '').trim();
    const bare = full.replace(/\s*\([^)]*\)\s*$/, '');
    return isoOfCountryName(full) ?? isoOfCountryName(bare) ?? COUNTRY_ALIASES[bare.toLowerCase()] ?? null;
}

/** The monthly files the downloads page lists, newest first: `[{ url, version }]`. */
export function monthlyFiles(html) {
    const seen = new Map();
    for (const m of String(html).matchAll(MONTHLY)) seen.set(m[0], { url: m[0], major: Number(m[1]), month: Number(m[2]) });
    return [...seen.values()].sort((a, b) => b.major - a.major || b.month - a.month)
        .map(f => ({ url: f.url, version: `${f.major}.0.${f.month}` }));
}

const int = text => (text === '' || text == null ? null : Number(text));
const day = text => String(text ?? '').slice(0, 10);
const versionOf = url => {
    const m = /GEDEvent_v(\d+)_0_(\d+)\.csv/i.exec(String(url));
    return m ? `${Number(m[1])}.0.${Number(m[2])}` : null;
};

/**
 * The UCDP Candidate Events Dataset (keyless; docs/sources.md § ucdp): each month's candidate events of organized
 * violence (at least one death), geocoded and dated, from the monthly CSV files of UCDP's downloads page. The UCDP API
 * (ucdpapi.pcr.uu.se) answers the same data only with an access token (HTTP 401 without one, 2026-10-13); the files
 * are keyless and licensed CC BY 4.0.
 *
 * `requests` reads the downloads page; `more` names the newest monthly file (the newest two on a first read). Key
 * `ucdp:<id>:<FNV-1a of the row without active_year>`: UCDP keeps an event's id across versions, so an event a later
 * release revises (deaths, location, code status) is a new record and the earlier one stays. Candidate data is
 * preliminary (`quality.status`); an event UCDP flags "Check vague or biased source" is `alleged`, the others
 * `reported`. `u.best` is UCDP's own low–high interval; `u.location` follows `where_prec` (UCDP_GEO_U); the clock is
 * half the event's date span.
 */
export default {
    id: 'ucdp',
    describe: 'UCDP Candidate Events Dataset: monthly georeferenced events of organized violence (CSV files), keyless',
    classes: ['ucdp.event'],
    terms: 'ucdp',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { countries: 'string[]?' },
    requests() {
        return [{ url: PAGE, headers: { accept: 'text/html' } }];
    },
    more(params, responses, { since } = {}) {
        const page = responses.find(r => r.status >= 200 && r.status < 300 && /^\s*</.test(r.text ?? ''));
        if (!page) return [];
        return monthlyFiles(page.text).slice(0, since ? 1 : 2).map(f => ({ url: f.url, headers: { accept: 'text/csv' } }));
    },
    parse({ countries }, responses) {
        const wanted = countries?.length ? new Set(countries.map(c => c.toUpperCase())) : null;
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            if (/^\s*</.test(text)) {
                if (!monthlyFiles(text).length) throw new Error('ucdp: the downloads page lists no monthly UCDP Candidate file');
                continue;
            }
            const rows = csvRows(text);
            const header = rows.shift() ?? [];
            const col = Object.fromEntries(header.map((name, i) => [name.trim(), i]));
            for (const name of ['id', 'country', 'date_start', 'date_end', 'best', 'low', 'high', 'where_prec'])
                if (col[name] === undefined) throw new Error(`ucdp: the file has no ${name} column`);
            const version = versionOf(response.url);
            const skip = col.active_year;
            for (const row of rows) {
                const f = name => (row[col[name]] ?? '').trim();
                if (!/^\d+$/.test(f('id'))) continue;
                const iso = isoOfUcdpCountry(f('country'));
                if (wanted && !wanted.has(iso)) continue;
                const start = day(f('date_start')), end = day(f('date_end')) || start;
                const best = int(f('best')), low = int(f('low')), high = int(f('high'));
                const precision = int(f('where_prec'));
                const lat = int(f('latitude')), lon = int(f('longitude'));
                const status = f('code_status');
                const span = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
                records.push({
                    key: `ucdp:${f('id')}:${fnv32(row.filter((_, i) => i !== skip).join('\u001f'))}`,
                    class: 'ucdp.event',
                    at: start,
                    title: clip(`${f('country')}: ${f('dyad_name')}, ${best} killed (${low}–${high}), ${start === end ? start : `${start}/${end}`}${status === 'Clear' ? '' : ` [${status}]`}`, 300),
                    about: iso ? `country:${iso}` : `ucdp:gw:${f('country_id')}`,
                    data: {
                        id: Number(f('id')),
                        version,
                        violence: VIOLENCE[f('type_of_violence')] ?? null,
                        conflict: { id: int(f('conflict_new_id')), name: f('conflict_name') || null },
                        dyad: { id: int(f('dyad_new_id')), name: f('dyad_name') || null },
                        sideA: f('side_a') || null,
                        sideB: f('side_b') || null,
                        codeStatus: status || null,
                        clarity: int(f('event_clarity')),
                        sources: int(f('number_of_sources')),
                        sourceOffice: clip(f('source_office'), 300),
                        headlines: clip(f('source_headline'), 500),
                        location: {
                            name: f('where_coordinates') || null, description: clip(f('where_description'), 300), adm1: f('adm_1') || null, adm2: f('adm_2') || null,
                            lat, lon, precision,
                        },
                        country: f('country'),
                        iso,
                        gw: int(f('country_id')),
                        region: f('region') || null,
                        dateStart: start,
                        dateEnd: end,
                        datePrecision: int(f('date_prec')),
                        deaths: { a: int(f('deaths_a')), b: int(f('deaths_b')), civilians: int(f('deaths_civilians')), unknown: int(f('deaths_unknown')) },
                        best,
                        low,
                        high,
                    },
                    quality: {
                        status: 'preliminary',
                        ...(status === 'Check vague or biased source' ? { assertion: 'alleged' } : {}),
                        u: {
                            ...(low !== null && high !== null && low <= high ? { best: { lo: low, hi: high } } : {}),
                            ...(UCDP_GEO_U[precision] ? { location: UCDP_GEO_U[precision] } : {}),
                        },
                        clock: { sd: (Number.isFinite(span) && span > 0 ? span : 1) * DAY_MS / 2 },
                    },
                });
            }
        }
        return records;
    },
};
