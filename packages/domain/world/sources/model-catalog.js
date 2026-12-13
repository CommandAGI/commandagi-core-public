import { clip, fnv32, json } from './text.js';

/**
 * The model catalogs (docs/sources.md § model-catalog, docs/scouts.md § discover): what a catalog lists, so the scouts
 * see a new model, a new price and a withdrawal without calling a model. One `catalog` a read:
 *
 *   openrouter        OpenRouter's GET /api/v1/models, keyless: the widest list of served models, with prices,
 *                     context and withdrawal days;
 *   commandagi        CommandAGI's own GET /models at `api` (keyless): the rows we sell, with their provider and prices;
 *   paperinstruments  Paper Instruments' price card (GET /v1/pricing, keyless): one model and its prices;
 *   anthropic, openai, dashscope, deepinfra, fireworks
 *                     the provider's own model list with our service account (`<provider>.API_KEY`): ids only, which
 *                     is what a withdrawal is read from.
 *
 * Each read gives one `model.listed` per model (keyed by its prices, so a new price is a new record) and one
 * `model.catalog` with the sorted ids (keyed by their hash, so a new set is a new record and an unchanged one is
 * dropped as known). A record's `at` is the catalog's creation time of the model when it gives one, else the answer's
 * Date; a catalog record's is the answer's Date, else the newest creation time listed.
 */
const CATALOGS = Object.freeze({
    openrouter: { url: () => 'https://openrouter.ai/api/v1/models', terms: 'openrouter' },
    commandagi: { url: ({ api }) => `${api.replace(/\/+$/, '')}/models`, terms: 'commandagi' },
    paperinstruments: { url: () => 'https://api.paperinstruments.com/v1/pricing', terms: 'paperinstruments' },
    anthropic: { url: () => 'https://api.anthropic.com/v1/models?limit=1000', key: 'anthropic.API_KEY', auth: k => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }), terms: 'provider-model-lists' },
    openai: { url: () => 'https://api.openai.com/v1/models', key: 'openai.API_KEY', terms: 'provider-model-lists' },
    dashscope: { url: () => 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models', key: 'dashscope.API_KEY', terms: 'provider-model-lists' },
    deepinfra: { url: () => 'https://api.deepinfra.com/v1/openai/models', key: 'deepinfra.API_KEY', terms: 'provider-model-lists' },
    fireworks: { url: () => 'https://api.fireworks.ai/inference/v1/models', key: 'fireworks.API_KEY', terms: 'provider-model-lists' },
});
export const MODEL_CATALOGS = Object.freeze(Object.keys(CATALOGS));

/** USD a million tokens from a price a token as text ("0.0000025") or a number; null when absent or negative (a router's "-1": varies). */
const perMillion = (v) => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 1e12) / 1e6 : null;
};
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const iso = (v) => {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v * 1000).toISOString();
    if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return new Date(Date.parse(v)).toISOString();
    return null;
};
const dateHeader = (response) => {
    const h = response?.headers ?? {};
    const v = h.date ?? h.Date ?? (typeof h.get === 'function' ? h.get('date') : null);
    return v ? iso(v) : null;
};
const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const price = (v) => (v === null ? '-' : String(v));

/** The listing of one model, in the shape every catalog's rows are read into. */
function listing(catalog, m) {
    return {
        catalog, id: m.id, name: m.name ?? null, owner: m.owner ?? null, created: m.created ?? null, context: m.context ?? null,
        inputUsdPerMtok: m.input ?? null, outputUsdPerMtok: m.output ?? null, cachedInputUsdPerMtok: m.cached ?? null,
        inputs: m.inputs ?? null, tools: m.tools ?? null, structured: m.structured ?? null, expires: m.expires ?? null, weights: m.weights ?? null,
        provider: m.provider ?? null, providerModelId: m.providerModelId ?? null, status: m.status ?? null,
    };
}

function rows(catalog, body) {
    if (catalog === 'paperinstruments') {
        if (body?.object !== 'price_card' || typeof body.model !== 'string') throw new Error(`model-catalog: paperinstruments answered ${clip(JSON.stringify(body), 200)}, not a price card`);
        // The card states USD a million tokens as text ("0.15").
        const usd = (v) => finite(typeof v === 'string' ? Number(v) : v);
        return [{ id: body.model, owner: 'paperinstruments', created: iso(body.effective_at), input: usd(body.uncached_input_usd), output: usd(body.output_usd), cached: usd(body.cached_input_usd) }];
    }
    if (catalog === 'commandagi') {
        if (!Array.isArray(body?.models)) throw new Error(`model-catalog: commandagi answered ${clip(JSON.stringify(body), 200)}, not { models }`);
        return body.models.filter(m => typeof m?.id === 'string').map(m => ({
            id: m.id, name: m.label ?? null, owner: m.modelProviderId ?? null, context: Number.isInteger(m.contextTokens) ? m.contextTokens : null,
            input: finite(m.inputUsdPerMtok), output: finite(m.outputUsdPerMtok), inputs: Array.isArray(m.inModalities) ? m.inModalities : null,
            tools: typeof m.toolUse === 'boolean' ? m.toolUse : null, structured: typeof m.structuredOut === 'boolean' ? m.structuredOut : null,
            provider: m.modelProviderId ?? null, providerModelId: m.providerModelId ?? null, status: m.status ?? null,
        }));
    }
    if (!Array.isArray(body?.data)) throw new Error(`model-catalog: ${catalog} answered ${clip(JSON.stringify(body?.error ?? body), 200)}, not { data }`);
    if (catalog === 'openrouter')
        return body.data.filter(m => typeof m?.id === 'string').map(m => ({
            id: m.id, name: m.name ?? null, owner: m.id.includes('/') ? m.id.split('/')[0].replace(/^~/, '') : null, created: iso(m.created),
            context: Number.isInteger(m.context_length) ? m.context_length : null,
            input: perMillion(m.pricing?.prompt), output: perMillion(m.pricing?.completion), cached: perMillion(m.pricing?.input_cache_read),
            inputs: Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : null,
            tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('tools') : null,
            structured: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('response_format') || m.supported_parameters.includes('structured_outputs') : null,
            expires: day(m.expiration_date), weights: typeof m.hugging_face_id === 'string' && m.hugging_face_id ? m.hugging_face_id : null,
        }));
    // A provider's own list: OpenAI's shape (`created` in seconds, `owned_by`), DeepInfra's (its `metadata` holds the
    // context and USD a million tokens) or Anthropic's (`created_at`, `display_name`, `max_input_tokens`, `capabilities`).
    const supported = (m, k) => (typeof m.capabilities?.[k]?.supported === 'boolean' ? m.capabilities[k].supported : null);
    return body.data.filter(m => typeof m?.id === 'string').map(m => ({
        id: m.id, name: m.display_name ?? null, owner: m.owned_by ?? null, created: iso(m.created_at ?? m.created),
        context: [m.context_length, m.max_input_tokens, m.metadata?.context_length].find(Number.isInteger) ?? null,
        input: finite(m.metadata?.pricing?.input_tokens), output: finite(m.metadata?.pricing?.output_tokens),
        inputs: supported(m, 'image_input') === null ? null : ['text', ...(supported(m, 'image_input') ? ['image'] : []), ...(supported(m, 'pdf_input') ? ['file'] : [])],
        structured: supported(m, 'structured_outputs'),
    }));
}

export default {
    id: 'model-catalog',
    describe: "A model catalog's list: OpenRouter's, CommandAGI's own or Paper Instruments' price card keyless, or a provider's own list with our account",
    classes: ['model.listed', 'model.catalog'],
    terms: ({ catalog } = {}) => [CATALOGS[catalog]?.terms ?? 'provider-model-lists'],
    needs: [],
    // Each provider's list needs that provider's key; the read of another catalog uses none of them.
    optional: ['anthropic.API_KEY', 'openai.API_KEY', 'dashscope.API_KEY', 'deepinfra.API_KEY', 'fireworks.API_KEY'],
    minEvery: '1h',
    params: { catalog: [...MODEL_CATALOGS], api: 'string?' },
    requests({ catalog, api }, { secrets } = {}) {
        const c = CATALOGS[catalog];
        if (!c) throw new Error(`model-catalog: catalog is one of ${MODEL_CATALOGS.join(', ')}, not ${JSON.stringify(catalog)}`);
        if (catalog === 'commandagi' && !(typeof api === 'string' && /^https?:\/\/[^/\s]+/.test(api))) throw new Error('model-catalog: the commandagi catalog names its api (https://api.commandagi.com)');
        if (catalog !== 'commandagi' && api !== undefined && api !== null) throw new Error('model-catalog: api is for the commandagi catalog only');
        const headers = { accept: 'application/json', 'user-agent': 'CommandAGI-scouts' };
        if (c.key) {
            const key = secrets?.[c.key];
            if (!key) throw new Error(`model-catalog: the ${catalog} list needs ${c.key}`);
            Object.assign(headers, c.auth ? c.auth(key) : { authorization: `Bearer ${key}` });
        }
        return [{ url: c.url({ api }), headers }];
    },
    parse({ catalog }, responses) {
        const records = [];
        for (const response of responses) {
            const listed = rows(catalog, json(response));
            const read = dateHeader(response);
            const newest = listed.map(m => m.created).filter(Boolean).sort().at(-1) ?? null;
            const readAt = read ?? newest;
            if (!readAt) throw new Error(`model-catalog: ${catalog}'s answer has no Date and lists no creation time`);
            const ids = [...new Set(listed.map(m => m.id))].sort();
            for (const m of listed) {
                const data = listing(catalog, m);
                records.push({
                    key: `${catalog}:${m.id}:${price(data.inputUsdPerMtok)}:${price(data.outputUsdPerMtok)}`,
                    class: 'model.listed',
                    at: m.created ?? readAt,
                    title: clip(`${catalog} lists ${m.id}${data.inputUsdPerMtok !== null ? `: $${data.inputUsdPerMtok} in, $${data.outputUsdPerMtok} out a million tokens` : ''}${data.expires ? `; withdrawn ${data.expires}` : ''}`, 300),
                    about: `model:${catalog}:${m.id}`,
                    data,
                });
            }
            records.push({
                key: `${catalog}:${fnv32(ids.join('\n'))}:${ids.length}`,
                class: 'model.catalog',
                at: readAt,
                title: `${catalog} lists ${ids.length} models`,
                about: `catalog:${catalog}`,
                data: { catalog, ids, count: ids.length },
            });
        }
        return records;
    },
};
