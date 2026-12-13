/**
 * LIVE PRICES BESIDE THE DECLARED ONES: `commandagi check --live` (docs/formats.md § logistics, live prices).
 *
 * For each line of a roll-up that names an MPN or a supplier's sku (and, when the MPN finds nothing, its maker and MPN
 * together), ask the platform's component catalogs
 * (`POST /v1/catalogs/search`: DigiKey, Mouser, LCSC) as the account this host is signed in as, and put what they answer
 * beside the line as `live`. The declared offer stays the one the roll-up and the checks use, and the design's code is
 * never written: a price in code is a fact with its source and date; a live answer is another, read now.
 *
 * Each answer is kept a day in one cache file (`cacheFile`), keyed by the query, so a watch does not ask again on each
 * save. A host that is not signed in, or a catalog that fails, says so in `live.error` and the check goes on.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unitPriceAt } from '../../domain/world/logistics.js';

const DAY = 24 * 3600 * 1000;
/** How far a catalog's price may stand from the declared one (a fraction of it) before it is a warning. */
export const LIVE_MARGIN = 0.1;

/**
 * The lines whose live price stands outside the declared one (an estimate range from its low to its high end) by more
 * than `margin`, at each product quantity the roll-up priced, in one currency → warnings `{ line, rule: 'live-price',
 * severity, message, data }`. The declared price stays the roll-up's: this says only that the code may be out of date.
 * A line the catalogs have no offer for is a `live-miss` warning of its own: its price was not compared. A reason that
 * holds for every line (signed out, the catalogs did not answer) is one `live-miss` of no line.
 */
export function liveFindings(rollup, margin = LIVE_MARGIN) {
    const out = [], general = new Set();
    for (const line of rollup?.lines ?? []) {
        const live = line.live;
        if (live?.error) {
            if (/^no catalog offer/.test(live.error))
                out.push({ line: line.id, rule: 'live-miss', severity: 'warning', message: `${line.name}: ${live.error}; its declared price is not compared`, data: { facet: 'cost' } });
            else if (!general.has(live.error)) {
                general.add(live.error);
                out.push({ line: null, rule: 'live-miss', severity: 'warning', message: `no live price: ${live.error}`, data: { facet: 'cost' } });
            }
            continue;
        }
        if (!live?.priceBreaks?.length || !line.unitPrice || !line.currency || live.currency !== line.currency)
            continue;
        for (const [n, low] of Object.entries(line.unitPrice)) {
            const high = line.unitPriceHigh?.[n] ?? low;
            const now = unitPriceAt(live, line.qty * Number(n));
            if (now === null || (now <= high * (1 + margin) && now >= low * (1 - margin)))
                continue;
            const by = now > high ? now / high - 1 : 1 - now / low;
            const declared = high === low ? `${low}` : `${low} to ${high}`;
            out.push({
                line: line.id, rule: 'live-price', severity: 'warning',
                message: `${line.name}: ${live.supplier}${live.sku ? ` ${live.sku}` : ''} quotes ${now} ${line.currency} a unit at ${line.qty * Number(n)} now, ${Math.round(by * 100)} % ${now > high ? 'above' : 'below'} the declared ${declared} ${line.currency} (more than ${Math.round(margin * 100)} %)`,
                data: { facet: 'cost', quantity: Number(n), declared: { low, high }, live: now, currency: line.currency, margin },
            });
        }
    }
    return out;
}

/** The first offer of a catalog answer that matches the line's supplier and sku, else its cheapest at quantity 1. */
function pick(catalog, line) {
    const offers = catalog?.offers ?? [];
    const same = offers.filter(o => line.supplier && String(o.supplier).toLowerCase() === String(line.supplier).toLowerCase() && (!line.sku || o.sku === line.sku));
    const unit = o => [...(o.priceBreaks ?? [])].sort((a, b) => a.quantity - b.quantity)[0]?.unitPrice ?? Infinity;
    const chosen = same[0] ?? [...offers].sort((a, b) => unit(a) - unit(b))[0];
    if (!chosen)
        return null;
    return {
        supplier: chosen.supplier, sku: chosen.sku, currency: chosen.currency ?? null, priceBreaks: chosen.priceBreaks ?? [],
        ...(chosen.stock !== undefined ? { stock: chosen.stock } : {}), ...(chosen.leadTimeDays !== undefined ? { leadTimeDays: chosen.leadTimeDays } : {}),
    };
}

/**
 * `rollup.lines` with `live` added where a catalog answered. `platform()` → { api, apiKey } (nulls when signed out);
 * `now` → ms; `fetchImpl` the fetch to use.
 */
export async function withLivePrices(rollup, { platform, cacheFile, fetchImpl = fetch, now = Date.now } = {}) {
    if (!rollup?.lines?.length)
        return rollup;
    const { api, apiKey } = await platform().catch(() => ({}));
    const cache = await readFile(cacheFile, 'utf8').then(JSON.parse, () => ({}));
    let changed = false;
    /** The catalogs' answer to one query, from the day-old cache or asked now → { entry } or { error }. */
    const ask = async query => {
        const entry = cache[query];
        if (entry && now() - entry.at <= DAY)
            return { entry };
        if (!api || !apiKey)
            return { error: 'this host is not signed in: no live price (commandagi login)' };
        try {
            const r = await fetchImpl(new URL('/v1/catalogs/search', api), { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, limit: 10 }), signal: AbortSignal.timeout(20000) });
            const body = await r.json().catch(() => ({}));
            if (!r.ok)
                throw Error(body.error ?? `HTTP ${r.status}`);
            cache[query] = { at: now(), catalog: { offers: body.catalog?.offers ?? [] } };
            changed = true;
            return { entry: cache[query] };
        }
        catch (e) {
            return { error: `the catalogs did not answer: ${e.message}` };
        }
    };
    const lines = [];
    for (const line of rollup.lines) {
        // The MPN alone first; when it finds nothing, the maker and the MPN together (an industrial part's number is
        // often a short catalogue number that many makers use).
        const queries = [line.mpn ?? line.sku, ...(line.mpn && line.manufacturer ? [`${line.manufacturer} ${line.mpn}`] : [])].filter(Boolean);
        if (!queries.length) {
            lines.push(line);
            continue;
        }
        let live = null;
        for (const query of queries) {
            const { entry, error } = await ask(query);
            if (error) {
                live = { error };
                break;
            }
            const found = pick(entry.catalog, line);
            live = found ? { ...found, read: new Date(entry.at).toISOString() } : { error: `no catalog offer for ${queries.join(' nor ')}`, read: new Date(entry.at).toISOString() };
            if (found)
                break;
        }
        lines.push({ ...line, live });
    }
    if (changed) {
        await mkdir(path.dirname(cacheFile), { recursive: true });
        await writeFile(cacheFile, JSON.stringify(cache, null, 1) + '\n');
    }
    return { ...rollup, lines };
}
