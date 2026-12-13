/**
 * Classes of compute (docs/records.md § 2): the price of a cloud or marketplace offer with GPUs, and a cloud
 * provider's status incidents. A price record is what one read saw on one day (`at` is the day of the answer's `Date`
 * header), so two providers' prices of one GPU on one day pair by `at` for the `compare` operator.
 */
const exact = 'exact';

export default {
    'compute.price': {
        describe: 'The hourly price of one offer of compute (a cloud VM size or a marketplace offer), as listed on the day it was read',
        subject: '`cloud:<provider>:<region>:<sku>`',
        at: 'the day of the answer (its Date header): the day the price was seen in force',
        key: '<provider>:<region>:<sku or offer>:<priceType>:<day>:<price>',
        fields: {
            provider: { type: 'string', u: exact, semantic: 'id', describe: 'azure, vast-ai …' },
            region: { type: 'string?', u: exact, semantic: 'code', describe: "the provider's region (Azure's armRegionName), or a marketplace offer's country (ISO 3166-1 alpha-2)" },
            sku: { type: 'string', u: exact, semantic: 'id', describe: "the provider's name of the size (Standard_ND96isr_H100_v5), or `<count>x <GPU name>` for a marketplace offer" },
            offer: { type: 'string?', u: exact, semantic: 'id', describe: "the provider's id of the price line (Azure skuId) or of the marketplace offer" },
            gpu: { type: 'string?', u: exact, semantic: 'code', describe: 'the GPU model, a slug of sources/gpus.js (h100-sxm, h200, mi300x …); null when the size is not in the catalog' },
            gpuCount: { type: 'integer?', u: exact, semantic: 'count', describe: 'GPUs in the offer' },
            priceType: { type: ['on-demand', 'spot', 'low-priority', 'marketplace', 'interruptible'], u: exact },
            os: { type: ['linux', 'windows', null], u: exact, describe: 'the price is for this operating system; null when the source does not say' },
            price: { type: 'number', unit: 'money', semantic: 'price', u: exact, describe: 'per hour of the whole offer, in data.currency' },
            pricePerGpu: { type: 'number?', unit: 'money', semantic: 'price', u: exact, describe: 'price / gpuCount, per GPU-hour' },
            currency: { type: 'string', u: exact, semantic: 'currency' },
            effectiveFrom: { type: 'time?', u: exact, semantic: 'time', describe: 'when the listed price took effect (Azure effectiveStartDate)' },
            observed: { type: 'date', u: exact, semantic: 'time', describe: 'the day of the answer that listed it' },
        },
    },
    'compute.incident': {
        describe: "One update of an incident on a cloud provider's public status page or feed",
        subject: '`cloud:<provider>`',
        at: 'the time of the update',
        key: '<provider>:<incident id>:<FNV-1a of the status and the update time>',
        fields: {
            provider: { type: ['aws', 'gcp', 'azure', 'cloudflare'], u: exact },
            id: { type: 'string', u: exact, semantic: 'id', describe: "the provider's incident id (AWS: the feed item's guid, one per update)" },
            title: { type: 'string', u: exact, semantic: 'text' },
            status: { type: 'string?', u: exact, semantic: 'code', describe: "the update's status in the provider's word (investigating, identified, monitoring, resolved, disruption, informational …)" },
            severity: { type: 'string?', u: exact, semantic: 'code', describe: "the provider's impact or severity word (minor, major, critical, high …)" },
            services: { type: 'string[]', u: exact, semantic: 'code', describe: 'the services or components named' },
            regions: { type: 'string[]', u: exact, semantic: 'code', describe: 'the regions or locations named' },
            started: { type: 'time?', u: exact, semantic: 'time' },
            updated: { type: 'time', u: exact, semantic: 'time' },
            resolved: { type: 'time?', u: exact, semantic: 'time' },
            text: { type: 'string?', u: exact, semantic: 'text', describe: "the update's words, clipped to 1000 characters" },
            url: { type: 'string?', u: exact, semantic: 'url' },
        },
        quality: { assertion: 'reported' },
    },
};
