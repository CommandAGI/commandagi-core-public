// What the compute pool reads from the clouds (docs/compute.md § prices and health are read): the parsers of the
// public pricing APIs, the one history file of an account, and the price a read gives an offer. Pure: no network, no
// clock. The calls themselves are the edge's (scripts/release/compute-probe.mjs).
import { healthOf } from './compute.js';

/**
 * The machine each cloud prices for a request of `vm` and of `gpu` (one GPU): the provisioner's classes `vm.cpu-2`
 * and `vm.gpu-l4-4` (packages/domain/core/src/machine-shapes.ts, which is the source of truth; compute.test.mjs holds
 * these names to it). A price is for that machine, in USD an hour, on demand, Linux.
 */
export const REFERENCE = Object.freeze({
    aws: { vm: { type: 'c7i.large' }, gpu: { type: 'g6.xlarge' } },
    gcp: {
        vm: { machine: 'e2-standard-2', family: 'E2', vcpu: 2, gib: 8 },
        gpu: { machine: 'g2-standard-4', family: 'G2', vcpu: 4, gib: 16, gpu: 'Nvidia L4 GPU' },
    },
    azure: { vm: { type: 'Standard_D2s_v5' } },
});

/** The key a read price is kept under: `vm`, `gpu`, `model:<name>`, `device:<engine>`. */
export const offerKey = offer => (offer.kind === 'gpu' ? 'gpu' : offer.name ? `${offer.kind}:${offer.name}` : offer.kind);

const usd = money => (money ? Number(money.units ?? 0) + Number(money.nanos ?? 0) / 1e9 : null);

/** AWS Price List `GetProducts` → the on-demand USD an hour of the first product that has one, else null. */
export function awsHourly(priceList) {
    for (const item of priceList ?? []) {
        let product;
        try { product = typeof item === 'string' ? JSON.parse(item) : item; }
        catch { continue; }
        for (const term of Object.values(product?.terms?.OnDemand ?? {})) {
            for (const dim of Object.values(term.priceDimensions ?? {})) {
                const price = Number(dim.pricePerUnit?.USD);
                if (dim.unit === 'Hrs' && Number.isFinite(price) && price > 0) return price;
            }
        }
    }
    return null;
}

/** The filters of the Price List query for one instance type in one region (the product's `regionCode`). */
export const awsFilters = (type, region) => [
    ['regionCode', region], ['instanceType', type], ['operatingSystem', 'Linux'], ['tenancy', 'Shared'],
    ['preInstalledSw', 'NA'], ['capacitystatus', 'Used'],
].map(([Field, Value]) => ({ Type: 'TERM_MATCH', Field, Value }));

const gcpUnit = sku => {
    const rate = sku.pricingInfo?.[0]?.pricingExpression?.tieredRates?.find(r => Number(r.startUsageAmount ?? 0) === 0) ?? sku.pricingInfo?.[0]?.pricingExpression?.tieredRates?.[0];
    return usd(rate?.unitPrice);
};

/**
 * Cloud Billing Catalog's Compute Engine SKUs → the USD an hour of a predefined machine in `region`: its cores and
 * its memory at the family's on-demand prices, and the GPU when the machine has one. null when a part is not found.
 */
export function gcpHourly(skus, { family, vcpu, gib, gpu, region }) {
    const find = text => {
        const hit = (skus ?? []).find(s => s.category?.usageType === 'OnDemand'
            && (s.serviceRegions ?? []).includes(region)
            && s.description.startsWith(text)
            && !/custom|commitment|sole tenancy/i.test(s.description));
        return hit ? gcpUnit(hit) : null;
    };
    const core = find(`${family} Instance Core running in`);
    const ram = find(`${family} Instance Ram running in`);
    if (core === null || ram === null) return null;
    let total = core * vcpu + ram * gib;
    if (gpu) {
        const g = find(`${gpu} running in`);
        if (g === null) return null;
        total += g;
    }
    return total;
}

/** Azure Retail Prices items → the USD an hour of the Linux, pay-as-you-go price of the SKU, else null. */
export function azureHourly(items) {
    const hit = (items ?? []).find(i => i.type === 'Consumption' && /hour/i.test(i.unitOfMeasure ?? '')
        && !/windows/i.test(i.productName ?? '') && !/spot|low priority/i.test(`${i.skuName} ${i.meterName}`) && Number(i.retailPrice) > 0);
    return hit ? Number(hit.retailPrice) : null;
}

/** OpenRouter's model list → USD per million tokens (input and output averaged) of the model, else null. */
export function openrouterMtok(models, id) {
    const m = (models ?? []).find(x => x.id === id);
    const prompt = Number(m?.pricing?.prompt), completion = Number(m?.pricing?.completion);
    if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt < 0 || completion < 0) return null;
    return ((prompt + completion) / 2) * 1e6;
}

// ─── the account's history: one file, appended ───────────────────────────────────────────────────────────

export const HISTORY_COLUMNS = Object.freeze(['at', 'kind', 'ok', 'ms', 'offer', 'price', 'unit', 'source', 'detail']);
const cell = v => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The header line a new history file starts with. */
export const historyHeader = () => `${HISTORY_COLUMNS.join(',')}\n`;

/**
 * Lines to append to an account's history. A record is a `probe` `{ at, ok, ms, detail? }` or a `price`
 * `{ at, offer, price, unit, source }` (an offer key, the figure read, and the URL it came from: no key in it).
 */
export function historyLines(records) {
    return records.map(r => `${HISTORY_COLUMNS.map(c => cell(r[c])).join(',')}\n`).join('');
}

/** The rows of a history file's text. */
export function parseHistory(text) {
    const rows = [];
    for (const line of String(text ?? '').split('\n')) {
        if (!line || line.startsWith('at,kind,')) continue;
        const cells = (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
        const row = Object.fromEntries(HISTORY_COLUMNS.map((c, i) => [c, cells[i] ?? '']));
        const at = Number(row.at);
        if (!Number.isFinite(at)) continue;
        rows.push({ ...row, at, ok: row.ok === 'true', ms: row.ms === '' ? undefined : Number(row.ms), price: row.price === '' ? null : Number(row.price) });
    }
    return rows;
}

/** The probes of a history, oldest first, as `healthOf` reads them. */
export const probesOf = rows => rows.filter(r => r.kind === 'probe').map(({ at, ok, ms }) => ({ at, ok, ms }));

/** The latest price read for each offer key: `{ <key>: { price, unit, at, source } }`. */
export function pricesOf(rows) {
    const book = {};
    for (const r of rows) if (r.kind === 'price' && r.price !== null && r.price >= 0 && (!book[r.offer] || r.at >= book[r.offer].at)) book[r.offer] = { price: r.price, unit: r.unit, at: r.at, source: r.source };
    return book;
}

/**
 * The pool with the prices that were read. A read price replaces the typed one (the declaration's figure stays as
 * `declaredPrice` and is the price when nothing was read); an offer with a different unit than the read keeps its own.
 * `books`: `{ <account id>: pricesOf(...) }`.
 */
export function withReadPrices(pool, books) {
    return (pool ?? []).map(entry => ({
        ...entry,
        offers: entry.offers.map(o => {
            const read = books?.[entry.id]?.[offerKey(o)];
            if (!read || read.unit !== o.unit) return o;
            return { ...o, declaredPrice: o.price, price: read.price, priceSource: read.source, priceAt: read.at };
        }),
    }));
}

/**
 * What the poller reads (COMPUTE_RANKING_FILE): per account its health (`healthOf` over the history) and the price of
 * its `vm` offer. → { at, accounts: { <id>: { health, healthAt, price } } }. `healthAt` is the last probe's time: a
 * poller that finds it old does not trust the health.
 */
export function rankingOf({ pool, histories, now, ...rule }) {
    const accounts = {};
    for (const entry of pool ?? []) {
        const rows = histories?.[entry.id] ?? [];
        const probes = probesOf(rows);
        const vm = entry.offers.find(o => o.kind === 'vm');
        accounts[entry.id] = { health: healthOf(probes, { now, ...rule }), healthAt: probes.length ? probes[probes.length - 1].at : null, price: vm?.price ?? null };
    }
    return { at: now, accounts };
}
