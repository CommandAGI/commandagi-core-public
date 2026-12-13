import { json } from './text.js';
import { servedAt } from './attention.js';
import { gpuSlug } from './gpus.js';

const NAME = /^[A-Za-z0-9 ._-]{2,40}$/;

/**
 * Vast.ai's public offer search (docs/sources.md § vast-ai): the cheapest on-demand offers of one GPU (`gpu`, Vast's
 * `gpu_name`: "H100 SXM") that can be rented now, `limit` of them (absent 10, at most 20). One `compute.price` per
 * offer, priceType `marketplace`, dated by the answer's `Date` header. Vast's terms forbid any automated access to its
 * Services without a written agreement (terms/compute.js `vast-ai`): every script keeps this source commented out.
 */
export default {
    id: 'vast-ai',
    describe: "Vast.ai marketplace: the cheapest rentable on-demand offers of one GPU model (public search); its terms forbid automated reads",
    classes: ['compute.price'],
    terms: 'vast-ai',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { gpu: 'string', limit: 'number?' },
    requests({ gpu, limit }) {
        if (!NAME.test(gpu)) throw new Error(`vast-ai: ${JSON.stringify(gpu)} is not a GPU name`);
        const n = limit ?? 10;
        if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error('vast-ai: limit is 1 to 20');
        const q = { gpu_name: { eq: gpu }, rentable: { eq: true }, rented: { eq: false }, type: 'on-demand', order: [['dph_total', 'asc']], limit: n };
        return [{ url: `https://console.vast.ai/api/v0/bundles/?q=${encodeURIComponent(JSON.stringify(q))}`, headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.offers)) throw new Error('vast-ai: the answer has no offers');
            const day = servedAt(response, 'vast-ai').slice(0, 10);
            for (const o of body.offers) {
                if (o.gpu_name !== params.gpu || typeof o.dph_total !== 'number' || !Number.isInteger(o.num_gpus) || o.num_gpus < 1) continue;
                // "India, IN": the country is the code after the last comma.
                const cc = /,\s*([A-Z]{2})\s*$/.exec(o.geolocation ?? '')?.[1] ?? null;
                const price = o.dph_total, gpu = gpuSlug(o.gpu_name), sku = `${o.num_gpus}x ${o.gpu_name}`;
                const pricePerGpu = Number((price / o.num_gpus).toPrecision(12));
                records.push({
                    key: `vast-ai:${cc ?? 'unknown'}:${o.id}:marketplace:${day}:${price}`,
                    class: 'compute.price',
                    at: day,
                    title: `Vast.ai ${sku} offer ${o.id}${cc ? ` (${cc})` : ''}: ${Number(price.toFixed(4))} USD/h (${Number(pricePerGpu.toFixed(4))} per GPU-hour)`,
                    about: `cloud:vast-ai:${cc ?? 'unknown'}:${sku.replace(/\s+/g, '-')}`,
                    data: {
                        provider: 'vast-ai', region: cc, sku, offer: String(o.id), gpu, gpuCount: o.num_gpus,
                        priceType: 'marketplace', os: null, price, pricePerGpu, currency: 'USD', effectiveFrom: null, observed: day,
                    },
                });
            }
        }
        return records;
    },
};
