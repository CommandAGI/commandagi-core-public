/**
 * What a record says about how good its values are, ready to show (docs/records.md § 3): each value with its
 * uncertainty (`4.80 ± 0.003`, one standard uncertainty), its status, assertion, flags and coverage, and the
 * attribution lines its terms ask for (§ 5). Pure: a run's view in Threads is to render it (docs/next/scripts.md), and its words go through the resolver
 * there. A field the record gives no `u` for takes its schema's default.
 */
import { schemaOf } from '../../domain/world/schemas.js';
import { TERMS } from '../../domain/world/terms.js';
import { defaultU, toSd } from '../../domain/world/quality.js';

/** The fields a record's facts show: those its quality names, else the schema's `value`, else none. */
function shownFields(record, schema) {
    const named = Object.keys(record.quality?.u ?? {});
    if (named.length) return named;
    return schema && Object.hasOwn(schema.fields, 'value') ? ['value'] : [];
}

/** Decimals of a positive number's first significant digit (0.003 → 3, 0.5 → 1, 250 → 0). */
const decimalsOf = x => Math.max(0, -Math.floor(Math.log10(x)));
/** The decimals a number was written with (4.8 → 1, 159044 → 0). */

/**
 * One standard uncertainty of `u` for `value` (§ 3.2), as `{ sd, digits }`: `digits` the decimals the value is shown
 * with. `{ half }` is the source's rounding, so the value shows the source's digits. Null for "exact"; `{ unknown }`
 * for an uncertainty nobody gave; `{ lo, hi }` for bounds.
 */
export function uncertaintyOf(u, value) {
    if (u === 'exact' || u === undefined) return null;
    if (u === 'unknown' || u === 'none-given') return { unknown: true };
    if (u === 'published') return typeof value === 'number' ? uncertaintyOf(defaultU('published', value), value) : { unknown: true };
    if (u === 'tick') return { unknown: true };
    if (typeof u !== 'object') return { unknown: true };
    // A midpoint's { sd, lo, hi } shows its sd; plain bounds show as bounds.
    if ('lo' in u && !('sd' in u)) return { lo: u.lo, hi: u.hi };
    const sd = toSd(u, value);
    if (!(sd > 0)) return null;
    const digits = 'half' in u ? decimalsOf(2 * u.half) : decimalsOf(sd);
    return { sd, digits };
}

/**
 * A number as text with `digits` decimals, its uncertainty with one significant digit: `4.80 ± 0.003`. A field that is
 * not a number (a GDELT location) shows its uncertainty alone: `± 250000`.
 */
export function valueText(value, u) {
    if (typeof value !== 'number') {
        const x = value && typeof value === 'object' ? uncertaintyOf(u, 0) : null;
        return !x ? (value === null || value === undefined ? '—' : typeof value === 'object' ? '' : String(value))
            : x.unknown ? '± ?' : 'lo' in x ? `[${x.lo}, ${x.hi}]` : `± ${x.sd}`;
    }
    const x = uncertaintyOf(u, value);
    if (!x) return String(value);
    if (x.unknown) return `${value} ± ?`;
    if ('lo' in x) return `${value} [${x.lo}, ${x.hi}]`;
    const sdDigits = decimalsOf(x.sd);
    const sd = Number(x.sd.toPrecision(1));
    return `${value.toFixed(Math.min(20, Math.max(x.digits, 0)))} ± ${sd.toFixed(Math.min(20, sdDigits))}`;
}

/**
 * The facts of a record: `values` (`[{ field, text }]`), `status`, `assertion`, `flags`, `coverage`
 * (`{ share, of }`), `clock` (ms), `attribution` (one line per term that asks for one). The schema's defaults fill
 * what the record leaves out (§ 3.1: an absent quality is the schema's defaults).
 */
export function recordFacts(record) {
    const schema = record?.class ? schemaOf(record.class) : null;
    const q = record?.quality ?? {};
    const data = record?.data && typeof record.data === 'object' ? record.data : {};
    const values = shownFields(record ?? {}, schema).flatMap(field => {
        const u = q.u?.[field] ?? schema?.fields?.[field]?.u;
        const text = valueText(data[field], u);
        return text ? [{ field, text }] : [];
    });
    const attribution = [...new Set((record?.terms ?? []).map(id => TERMS[id]?.attribution).filter(Boolean))];
    return {
        values,
        status: q.status ?? null,
        assertion: q.assertion ?? (typeof schema?.quality?.assertion === 'string' ? schema.quality.assertion : null),
        flags: q.flags ?? [],
        coverage: q.coverage ?? null,
        clock: q.clock?.sd ?? null,
        attribution,
    };
}
