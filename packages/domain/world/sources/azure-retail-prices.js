import { json } from './text.js';
import { servedAt } from './attention.js';
import { AZURE_SKUS } from './gpus.js';

const BASE = 'https://prices.azure.com/api/retail/prices';
const SKU = /^Standard_[A-Za-z0-9_]+$/;
const REGION = /^[a-z0-9]+$/;
const MAX_SKUS = 4, MAX_PAGES = 4;

/** The price type of an Azure meter: its skuName ends " Spot" or " Low Priority"; else on demand. */
const priceTypeOf = item => (/ Spot$/.test(item.skuName) ? 'spot' : / Low Priority$/.test(item.skuName) ? 'low-priority' : 'on-demand');
const quote = s => `'${s}'`;

/**
 * The Azure Retail Prices API (docs/sources.md § azure-retail-prices), keyless: the hourly retail prices of up to four
 * VM sizes (`skus`, armSkuName) in every region or in `regions`. Linux only (a product named "Windows" is the same
 * size with a Windows licence); type `Consumption` (pay as you go, Spot and Low Priority meters; DevTest and
 * reservations are other types). One `compute.price` per region, size and price type, dated by the answer's `Date`
 * header: the price seen in force that day.
 */
export default {
    id: 'azure-retail-prices',
    describe: 'Azure Retail Prices API: hourly Linux prices (pay as you go, Spot, Low Priority) of GPU VM sizes by region; keyless',
    classes: ['compute.price'],
    terms: 'azure-retail-prices',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { skus: 'string[]', regions: 'string[]?' },
    requests({ skus, regions }) {
        if (!skus.length || skus.length > MAX_SKUS) throw new Error(`azure-retail-prices: 1 to ${MAX_SKUS} skus a read`);
        for (const s of skus) if (!SKU.test(s)) throw new Error(`azure-retail-prices: ${JSON.stringify(s)} is not an armSkuName`);
        for (const r of regions ?? []) if (!REGION.test(r)) throw new Error(`azure-retail-prices: ${JSON.stringify(r)} is not an armRegionName`);
        const parts = ["serviceName eq 'Virtual Machines'", "priceType eq 'Consumption'", `(${skus.map(s => `armSkuName eq ${quote(s)}`).join(' or ')})`];
        if (regions?.length) parts.push(`(${regions.map(r => `armRegionName eq ${quote(r)}`).join(' or ')})`);
        return [{ url: `${BASE}?$filter=${encodeURIComponent(parts.join(' and '))}`, headers: { accept: 'application/json' } }];
    },
    /** The pages after the first (1 000 items a page), at most four pages a read. */
    more(_params, responses) {
        if (responses.length >= MAX_PAGES) return [];
        const asked = new Set(responses.map(r => r.url));
        const next = responses.map(r => (r.status >= 200 && r.status < 300 ? json(r).NextPageLink : null)).filter(u => typeof u === 'string' && u.startsWith('https://prices.azure.com') && !asked.has(u));
        return next.slice(0, 1).map(url => ({ url, headers: { accept: 'application/json' } }));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.Items)) throw new Error('azure-retail-prices: the answer has no Items');
            const day = servedAt(response, 'azure-retail-prices').slice(0, 10);
            for (const item of body.Items) {
                if (item.type !== 'Consumption' || /Windows/.test(item.productName ?? '') || typeof item.retailPrice !== 'number') continue;
                if (item.unitOfMeasure !== '1 Hour') continue;
                const sku = item.armSkuName, region = item.armRegionName, priceType = priceTypeOf(item);
                const g = AZURE_SKUS[sku] ?? null;
                const price = item.retailPrice;
                const key = `azure:${region}:${sku}:${priceType}:${day}:${price}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const pricePerGpu = g ? Number((price / g.count).toPrecision(12)) : null;
                records.push({
                    key,
                    class: 'compute.price',
                    at: day,
                    title: `Azure ${sku} ${priceType} in ${region}: ${price} ${item.currencyCode}/h${g ? ` (${pricePerGpu} per ${g.gpu} GPU-hour)` : ''}`,
                    about: `cloud:azure:${region}:${sku}`,
                    data: {
                        provider: 'azure', region, sku, offer: item.skuId ?? null, gpu: g?.gpu ?? null, gpuCount: g?.count ?? null,
                        priceType, os: 'linux', price, pricePerGpu, currency: item.currencyCode, effectiveFrom: item.effectiveStartDate ?? null, observed: day,
                    },
                });
            }
        }
        return records;
    },
};
