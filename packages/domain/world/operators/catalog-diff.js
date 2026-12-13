/**
 * `catalog-diff`: the model catalogs against the models CommandAGI sells (docs/records.md § 6.1, docs/scouts.md
 * § discover). Its input is a catalogs script's `model.listed` and `model.catalog` records; the catalog `commandagi`
 * is ours (each row with its provider, the id the provider is called with, and its prices). It makes:
 *
 *   scout.candidate      a model a catalog started to list whose slug none of ours has. The first list of a catalog is
 *                        its baseline (nothing in it is new), so a candidate is a model that appeared since;
 *   scout.withdrawn      a row of ours whose provider's list no longer has its model (by slug, so a dated id answers
 *                        for its alias), or whose listing gives a withdrawal day;
 *   scout.price-changed  a row of ours whose provider lists its exact id at other prices.
 *
 * Each is made once for what it says: a candidate once per model, a withdrawal again only after the model came back,
 * a price once per listed pair. `owners` limits OpenRouter's candidates to those makers (it lists hundreds); `ignore` is
 * globs of ids that are never candidates (embeddings, speech, images). Exact: it compares what the catalogs say.
 */
import { entryOf, output } from './common.js';
import { classMatches } from '../predicate.js';

/**
 * The id as the diff compares it: lower case, without its maker's path (`z-ai/`, `accounts/fireworks/models/`), a
 * variant after `:` (`:free`), a date (`-20251001`, `-2026-09-02`, a four-digit `-0902`), and with Fireworks' `p` for a
 * point (`glm-5p3` → `glm-5.3`).
 */
export function modelSlug(id) {
    return String(id).toLowerCase().split('/').pop().replace(/:.*$/, '')
        .replace(/(\d)p(\d)/g, '$1.$2')
        .replace(/-(\d{8}|\d{4}-\d{2}-\d{2}|\d{4})$/, '');
}

/** Our rows' catalog: the providers whose own list a row's withdrawal is read from. */
const OURS = 'commandagi';
/** At most this many candidates are remembered (an id seen again after it fell out is not new: the baseline holds it). */
const KEPT = 2000;
const same = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));

export default {
    id: 'catalog-diff',
    describe: 'New models no catalog row of ours has, our rows a provider no longer lists, and our rows listed at other prices',
    inputs: { listed: 'model.*' },
    params: { owners: 'array?', ignore: 'array?' },
    output: ['scout.candidate', 'scout.withdrawn', 'scout.price-changed'],
    propagation: 'exact',
    init: () => ({ ours: {}, members: {}, prices: {}, expires: {}, candidates: [], withdrawn: {}, priced: {} }),
    step(state, input, params) {
        const r = input.record, d = r.data ?? {};
        const catalog = d.catalog;
        if (typeof catalog !== 'string') return { state, out: [] };
        const entries = [entryOf(input)];
        const out = [];
        const ourSlugs = () => new Set(Object.entries(state.ours).flatMap(([id, row]) => [modelSlug(id), modelSlug(row.providerModelId ?? id)]));

        const checkRow = (ourId) => {
            const row = state.ours[ourId];
            if (!row || row.status !== 'available' || !row.provider || !row.providerModelId) return;
            const members = state.members[row.provider];
            const wanted = modelSlug(row.providerModelId);
            const listed = members ? members.includes(row.providerModelId) || members.some(m => modelSlug(m) === wanted) : null;
            const expires = state.expires[row.provider]?.[row.providerModelId] ?? null;
            if (listed === true && !expires) { delete state.withdrawn[ourId]; }
            else if ((listed === false || expires) && state.withdrawn[ourId] === undefined) {
                state.withdrawn[ourId] = expires ?? 'unlisted';
                out.push(output({
                    key: `withdrawn:${ourId}:${expires ?? r.key}`, cls: 'scout.withdrawn', at: r.at, about: `model:${OURS}:${ourId}`,
                    title: expires ? `${row.provider} withdraws ${row.providerModelId} on ${expires} (our ${ourId})` : `${row.provider} no longer lists ${row.providerModelId} (our ${ourId})`,
                    data: { model: ourId, catalog: row.provider, providerModelId: row.providerModelId, expires }, entries,
                }));
            }
            const listedPrice = state.prices[row.provider]?.[row.providerModelId];
            if (listedPrice && listedPrice[0] !== null && listedPrice[1] !== null && row.in !== null && row.out !== null && !(same(listedPrice[0], row.in) && same(listedPrice[1], row.out))) {
                const mark = `${ourId}:${listedPrice[0]}:${listedPrice[1]}`;
                if (!state.priced[mark]) {
                    state.priced[mark] = true;
                    out.push(output({
                        key: `price:${mark}`, cls: 'scout.price-changed', at: r.at, about: `model:${OURS}:${ourId}`,
                        title: `${row.provider} lists ${row.providerModelId} at $${listedPrice[0]} in, $${listedPrice[1]} out; our ${ourId} holds $${row.in}, $${row.out}`,
                        data: { model: ourId, catalog: row.provider, ours: { inputUsdPerMtok: row.in, outputUsdPerMtok: row.out }, listed: { inputUsdPerMtok: listedPrice[0], outputUsdPerMtok: listedPrice[1] } },
                        entries,
                    }));
                }
            }
        };
        const rowsOf = (provider) => Object.keys(state.ours).filter(id => state.ours[id].provider === provider);

        if (r.class === 'model.listed') {
            if (catalog === OURS) {
                state.ours[d.id] = { provider: d.provider ?? null, providerModelId: d.providerModelId ?? null, in: d.inputUsdPerMtok ?? null, out: d.outputUsdPerMtok ?? null, status: d.status ?? null };
                checkRow(d.id);
            } else {
                (state.prices[catalog] ??= {})[d.id] = [d.inputUsdPerMtok ?? null, d.outputUsdPerMtok ?? null];
                if (d.expires) (state.expires[catalog] ??= {})[d.id] = d.expires;
                else if (state.expires[catalog]) delete state.expires[catalog][d.id];
                for (const id of rowsOf(catalog)) if (state.ours[id].providerModelId === d.id) checkRow(id);
            }
            return { state, out };
        }
        if (r.class !== 'model.catalog' || !Array.isArray(d.ids)) return { state, out: [] };
        const before = state.members[catalog] ?? null;
        state.members[catalog] = [...d.ids];
        if (catalog === OURS) {
            // A row the catalog no longer has is no longer ours.
            for (const id of Object.keys(state.ours)) if (!d.ids.includes(id)) delete state.ours[id];
            for (const id of Object.keys(state.ours)) checkRow(id);
            return { state, out };
        }
        // Prices of ids the catalog dropped are no longer listed.
        if (state.prices[catalog]) for (const id of Object.keys(state.prices[catalog])) if (!d.ids.includes(id)) delete state.prices[catalog][id];
        for (const id of rowsOf(catalog)) checkRow(id);
        if (before === null) return { state, out };
        const slugs = ourSlugs();
        const owners = Array.isArray(params.owners) && params.owners.length ? params.owners.map(o => String(o).toLowerCase()) : null;
        const ignored = (id) => (params.ignore ?? []).some(g => classMatches(String(g), id));
        for (const id of d.ids) {
            if (before.includes(id) || ignored(id)) continue;
            const slug = modelSlug(id);
            const key = `${catalog}:${id}`;
            if (slugs.has(slug) || state.candidates.includes(key)) continue;
            const owner = id.includes('/') ? id.split('/')[0].replace(/^~/, '').toLowerCase() : catalog;
            if (owners && catalog === 'openrouter' && !owners.includes(owner)) continue;
            state.candidates.push(key);
            const price = state.prices[catalog]?.[id] ?? [null, null];
            out.push(output({
                key: `candidate:${key}`, cls: 'scout.candidate', at: r.at, about: `model:${key}`,
                title: `${catalog} lists ${id}, which CommandAGI does not sell`,
                data: { catalog, id, slug, name: null, inputUsdPerMtok: price[0], outputUsdPerMtok: price[1], context: null }, entries,
            }));
        }
        if (state.candidates.length > KEPT) state.candidates = state.candidates.slice(-KEPT);
        return { state, out };
    },
};
