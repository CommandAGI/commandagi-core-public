/**
 * SYSTEM ONE MODELS (docs/system-one.md): models that do one task in one pass and answer with a typed value. They do
 * not hold a conversation and they call no tools. Each is an agent harness with one base instance (docs/agents.md),
 * and each task is also a tool every other agent can call.
 *
 *   classify    text (or a document) and labels             → one label, a probability for each label, a confidence
 *   decide      a state and typed questions (yes or no,     → a typed answer for each question, with its probabilities
 *               one of several, a level of a scale)
 *   extract     text and fields described in plain words    → each field's spans, with a confidence and the place in the text
 *   summarize   long text                                   → a summary with a bounded length
 *   act         a goal and the frames of one computer       → one input action a step, sent through the control tools
 *
 * This file is the grammar: the models, the routes that serve them, the request each wire takes, how its answer is
 * read, and one turn of a harness. The calls are the executor's (packages/runtime/adapters/system-one.js). Pure.
 *
 * A confidence here is the model's own number. It is carried as it came (`quality.confidence`, docs/records.md § 3.1);
 * nothing here says it is calibrated.
 */
import { harnessOf } from './harnesses.js';

export const SYSTEM_ONE_FAMILY = 'system-one';
export const TASKS = Object.freeze(['classify', 'decide', 'extract', 'summarize', 'act']);

export class SystemOneError extends Error {
    constructor(code, message) { super(message); this.name = 'SystemOneError'; this.code = code; }
}
const refuse = (code, message) => { throw new SystemOneError(code, message); };
/** SystemOneError codes → HTTP statuses. */
export const ERROR_STATUS = Object.freeze({ bad_request: 400, unknown_model: 400, model_cannot: 409, not_configured: 503, route_error: 502 });

/**
 * The doors a model is reached through. `service` is the route's service and `need` the field of one of its accounts
 * that a call takes (docs/services.md: the account is chosen at each call; on a host it is the person's own).
 * `paths`: the path of each wire at that door. `decisions`: how that door writes the decisions wire (`systemone`:
 * TypeSafe's shape, which OpenRouter copies; `openai`: OpenAI's Decisions API, `decisionsBody`).
 *
 * A door whose address belongs to the person (`fields`) has no `base` and no model of its own: the origin and the model
 * name are fields of the account that serves the call. Microsoft Foundry is that door: the endpoint is the person's
 * own resource, and `model` is the deployment they made there (docs/system-one.md § Microsoft-Decision-1). `needs` is
 * every field such an account holds, so an account that names only a key never serves that door.
 */
export const ROUTES = Object.freeze({
    typesafe: Object.freeze({ id: 'typesafe', label: 'TypeSafe', base: 'https://api.typesafe.ai', service: 'typesafe', need: 'typesafe.API_KEY', decisions: 'systemone', paths: Object.freeze({ decisions: '/v1/systemone' }) }),
    openrouter: Object.freeze({ id: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api', service: 'openrouter', need: 'openrouter.API_KEY', decisions: 'systemone', paths: Object.freeze({ decisions: '/alpha/decisions', chat: '/v1/chat/completions' }) }),
    openai: Object.freeze({ id: 'openai', label: 'OpenAI', base: 'https://api.openai.com', service: 'openai', need: 'openai.API_KEY', decisions: 'openai', paths: Object.freeze({ decisions: '/v1/decisions' }) }),
    foundry: Object.freeze({
        id: 'foundry', label: 'Microsoft Foundry', base: null, service: 'microsoft', need: 'microsoft.API_KEY', decisions: 'systemone',
        paths: Object.freeze({ decisions: '/providers/microsoft/v1/systemone' }),
        fields: Object.freeze({ base: 'RESOURCE_ENDPOINT', model: 'DEPLOYMENT' }),
        needs: Object.freeze(['microsoft.API_KEY', 'microsoft.RESOURCE_ENDPOINT', 'microsoft.DEPLOYMENT']),
    }),
    // A server on this machine or a peer of it: llama.cpp's `/completion` (the `logits` wire reads the next token's
    // distribution over the options' letters). It needs no service account, only its origin
    // (`COMMANDAGI_LOCAL_DECIDER_URL`, docs/system-one.md § a local decider).
    local: Object.freeze({
        id: 'local', label: 'A local server', base: null, service: 'local', need: 'local.BASE_URL', decisions: 'logits',
        paths: Object.freeze({ decisions: '/completion' }),
        fields: Object.freeze({ base: 'BASE_URL' }),
        needs: Object.freeze(['local.BASE_URL']),
    }),
});

const CHECKED = '2026-10-13';
const CHECKED_2026_10_25 = '2026-10-25';
const CHECKED_2026_10_26 = '2026-10-26';
/** `checked` is the day the page was read: a row added later says its own day, so no price claims a day it was not read on. */
const price = (inputUsdPerMtok, outputUsdPerMtok, source, note, checked = CHECKED) => Object.freeze({ inputUsdPerMtok, outputUsdPerMtok, source, checked, ...(note ? { note } : {}) });

/**
 * The model of each harness of the family, by harness id: what its file does not say (its file says its label, its
 * publisher as `provider`, its tasks and its homepage). A key that is not a harness of the family, or a harness of the
 * family with no model here, fails `tests/workbench/system-one.test.mjs`. `wire`: how a request is written
 * (`decisions`: the System One wire that TypeSafe's Jev defined and the others copy; `extract` and `summarize`:
 * ScaleDown's chat-completions shapes; `gui-action`: a chat completion that answers one GUI action). `routes` are
 * tried in order: the first whose key the caller holds serves the call. `price` is the publisher's list price in USD
 * for a million tokens, with the page it was read on and the day. The order is the table's: `defaultModel` reads it.
 */
export const SYSTEM_ONE_MODELS = Object.freeze({
    'scaledown-classify-1': {
        id: 'scaledown/classify-1', publisher: 'ScaleDown, Inc.', wire: 'decisions', routes: [{ via: 'openrouter', model: 'scaledown/classify-1' }],
        contextTokens: 1_000_000, documents: true,
        // The state is text and one document. Each question is one model call, billed apart (docs.scaledown.ai, decisions).
        limits: { options: 20, levels: 10, stateText: true },
        price: price(0.05, 0, 'https://scaledown.ai/', 'OpenRouter lists 0.04 (a launch discount of 20 %)'),
    },
    'scaledown-extract-1': {
        id: 'scaledown/extract', publisher: 'ScaleDown, Inc.', wire: 'extract', routes: [{ via: 'openrouter', model: 'scaledown/extract' }],
        contextTokens: 1_000_000,
        price: price(0.05, 0, 'https://scaledown.ai/', 'OpenRouter lists 0.04 (a launch discount of 20 %)'),
    },
    'scaledown-summarize-1': {
        id: 'scaledown/summarize', publisher: 'ScaleDown, Inc.', wire: 'summarize', routes: [{ via: 'openrouter', model: 'scaledown/summarize' }],
        contextTokens: 1_000_000,
        // ScaleDown caps a summary at 1 000 tokens (docs.scaledown.ai, summarize); OpenRouter's listing says 4 000.
        limits: { summaryTokens: 1000 },
        price: price(0.05, 0, 'https://scaledown.ai/', 'OpenRouter lists 0.04 (a launch discount of 20 %)'),
    },
    'typesafe-jev-1-13': {
        id: 'typesafe/jev-1.13', publisher: 'TypeSafe AI, Inc.', wire: 'decisions', routes: [{ via: 'typesafe', model: 'jev-1.13.0' }, { via: 'openrouter', model: 'typesafe/jev-1.13' }],
        // 64 000 tokens a request; 32 000 for the state and the longest question (docs.typesafe.ai, models).
        contextTokens: 64_000,
        limits: { options: 255, levels: 10 },
        price: price(0.042, 0, 'https://docs.typesafe.ai/models.md'),
    },
    'cloudflare-clef': {
        id: 'cloudflare/clef', publisher: 'Cloudflare, Inc.', wire: 'decisions', routes: [{ via: 'openrouter', model: 'cloudflare/clef' }],
        contextTokens: 65_536, images: true, weights: 'https://huggingface.co/Cloudflare/clef', licence: 'Apache-2.0',
        limits: { options: 255, levels: 10 },
        price: price(0.24, 0, 'https://developers.cloudflare.com/workers-ai/models/clef/', 'Workers AI lists 0.24; OpenRouter lists 0.042 for another host of the open weights'),
    },
    'jaredpalmer-kev-4b': {
        id: 'jaredpalmer/kev-4b', publisher: 'Jared Palmer', wire: 'decisions', routes: [{ via: 'openrouter', model: 'jaredpalmer/kev-4b' }],
        contextTokens: 8_192, weights: 'https://github.com/jaredpalmer/kev', licence: 'Apache-2.0',
        limits: { options: 255, levels: 10 },
        price: price(0.042, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions'),
    },
    'openai-gpt-6-luna-decisions': {
        // OpenAI's own door is written here for choice questions only (`decisionsBody`), so OpenRouter's comes first.
        id: 'openai/gpt-6-luna-decisions', publisher: 'OpenAI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'openai/gpt-6-luna-decisions' }, { via: 'openai', model: 'gpt-6-luna' }],
        contextTokens: 1_050_000, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.10, 0, 'https://developers.openai.com/api/docs/guides/decisions'),
    },
    'bytedance-ui-tars-1-5-7b': {
        id: 'bytedance/ui-tars-1.5-7b', publisher: 'ByteDance', wire: 'gui-action', routes: [{ via: 'openrouter', model: 'bytedance/ui-tars-1.5-7b' }],
        contextTokens: 128_000, images: true, weights: 'https://huggingface.co/ByteDance-Seed/UI-TARS-1.5-7B',
        price: price(0.10, 0.20, 'https://openrouter.ai/bytedance/ui-tars-1.5-7b'),
    },

    // The decision models added 2026-10-25 (docs/system-one.md § every decision model). Each is served on OpenRouter's
    // decisions door; the prices are the ones OpenRouter listed that day unless a row names its publisher's page.
    'typesafe-jev-1-14': {
        id: 'typesafe/jev-1.14', publisher: 'TypeSafe AI, Inc.', wire: 'decisions', routes: [{ via: 'typesafe', model: 'jev-1.14.0' }, { via: 'openrouter', model: 'typesafe/jev-1.14' }],
        // 64 000 tokens a request; 32 000 for the state and the longest question. The 262 144 on OpenRouter is the long-context header's limit.
        contextTokens: 64_000,
        limits: { options: 255, levels: 10 },
        price: price(0.042, 0, 'https://docs.typesafe.ai/models.md', undefined, CHECKED_2026_10_25),
    },
    'cloudflare-clef-flash': {
        id: 'cloudflare/clef-flash', publisher: 'Cloudflare, Inc.', wire: 'decisions', routes: [{ via: 'openrouter', model: 'cloudflare/clef-flash' }],
        contextTokens: 24_576, images: true, weights: 'https://huggingface.co/Cloudflare/clef', licence: 'Apache-2.0',
        limits: { options: 255, levels: 10 },
        price: price(0.038, 0, 'https://developers.cloudflare.com/workers-ai/models/clef-flash/', 'OpenRouter lists 0.019 on DeepInfra for the same open weights', CHECKED_2026_10_25),
    },
    'cloudflare-clef-omni': {
        id: 'cloudflare/clef-omni', publisher: 'Cloudflare, Inc.', wire: 'decisions', routes: [{ via: 'openrouter', model: 'cloudflare/clef-omni' }],
        contextTokens: 64_000, images: true, weights: 'https://huggingface.co/Cloudflare/clef',
        limits: { options: 255, levels: 10 },
        price: price(0.15, 0, 'https://developers.cloudflare.com/workers-ai/models/clef-omni/', 'Workers AI lists 64 000 tokens; OpenRouter lists 65 536', CHECKED_2026_10_25),
    },
    'microsoft-decision-1': {
        // Its own door is Microsoft Foundry's (`<resource>/providers/microsoft/v1/systemone`), whose `model` is a
        // per-person deployment name: the route names no model, and the account that serves it fills the deployment
        // (docs/system-one.md § Microsoft-Decision-1). OpenRouter's door reaches the same model with a key alone.
        id: 'microsoft/microsoft-decision-1', publisher: 'Microsoft', wire: 'decisions', routes: [{ via: 'foundry', model: '' }, { via: 'openrouter', model: 'microsoft/microsoft-decision-1' }],
        contextTokens: 32_768,
        limits: { options: 255, levels: 10 },
        price: price(0.042, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'Microsoft prices a Foundry deployment; its own rate card was not read', CHECKED_2026_10_25),
    },
    'baseten-mammoth-1': {
        id: 'baseten/mammoth-1:free', publisher: 'Baseten (Base Labs)', wire: 'decisions', routes: [{ via: 'openrouter', model: 'baseten/mammoth-1:free' }],
        contextTokens: 16_384,
        limits: { options: 255, levels: 10 },
        price: price(0, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'the route is free at the time it was read', CHECKED_2026_10_25),
    },
    'baseten-elephant-1': {
        id: 'baseten/elephant-1:free', publisher: 'Baseten (Base Labs)', wire: 'decisions', routes: [{ via: 'openrouter', model: 'baseten/elephant-1:free' }],
        contextTokens: 16_384,
        limits: { options: 255, levels: 10 },
        price: price(0, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'the route is free at the time it was read', CHECKED_2026_10_25),
    },
    'nace-ai-drex-max': {
        id: 'nace-ai/drex-max', publisher: 'Nace.AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'nace-ai/drex-max' }],
        contextTokens: 262_144,
        limits: { options: 255, levels: 10 },
        price: price(0.06, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'nace-ai-drex-2-0': {
        id: 'nace-ai/drex-v2.0', publisher: 'Nace.AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'nace-ai/drex-v2.0' }],
        contextTokens: 131_072,
        limits: { options: 255, levels: 10 },
        price: price(0.06, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'nace-ai-drex-1-5': {
        id: 'nace-ai/drex-v1.5', publisher: 'Nace.AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'nace-ai/drex-v1.5' }],
        contextTokens: 131_072,
        limits: { options: 255, levels: 10 },
        price: price(0.04, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'respan-span-01': {
        id: 'respan/span-01', publisher: 'Respan', wire: 'decisions', routes: [{ via: 'openrouter', model: 'respan/span-01' }],
        // Our calls of 2026-10-25: it answered a yes or no question and refused every other shape ("Respan only
        // accepts noul questions whose instructions and criteria are plain strings"), and on 2026-10-25 it refused a
        // state of fields ("state must be a string or an object with only input … and output").
        questionTypes: Object.freeze(['noul']),
        limits: { options: 255, levels: 10, stateText: true },
        price: price(0.02, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'OpenRouter lists no context length', CHECKED_2026_10_25),
    },
    'respan-span-01-lite': {
        id: 'respan/span-01-lite', publisher: 'Respan', wire: 'decisions', routes: [{ via: 'openrouter', model: 'respan/span-01-lite' }],
        // The same publisher and the same refusals on our calls of 2026-10-25 as span-01.
        questionTypes: Object.freeze(['noul']),
        limits: { options: 255, levels: 10, stateText: true },
        price: price(0, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'the route is free; OpenRouter lists no context length', CHECKED_2026_10_25),
    },
    'respan-span-02': {
        id: 'respan/span-02', publisher: 'Respan', wire: 'decisions', routes: [{ via: 'openrouter', model: 'respan/span-02' }],
        contextTokens: 131_072, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.01, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'liquid-d1': {
        id: 'liquid/d1', publisher: 'Liquid AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'liquid/d1' }],
        contextTokens: 65_536, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.02, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'liquid-d1-ultra': {
        id: 'liquid/d1-ultra', publisher: 'Liquid AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'liquid/d1-ultra' }],
        contextTokens: 32_768, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.042, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'together-tev1-4b-experimental': {
        id: 'togethercomputer/tev1-4b-experimental', publisher: 'Together AI', wire: 'decisions', routes: [{ via: 'openrouter', model: 'togethercomputer/tev1-4b-experimental' }],
        contextTokens: 32_768,
        // Its publisher trained it for a list of 2 to 24 options (its listing).
        limits: { options: 24, levels: 10 },
        price: price(0.042, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'inception-mercury-decide': {
        id: 'inception/mercury-decide', publisher: 'Inception', wire: 'decisions', routes: [{ via: 'openrouter', model: 'inception/mercury-decide' }],
        contextTokens: 65_536, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.02, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', 'a free tier of the same model is listed', CHECKED_2026_10_25),
    },
    'perplexity-pplx-decider-v1-2': {
        id: 'perplexity/pplx-decider-v1.2', publisher: 'Perplexity', wire: 'decisions', routes: [{ via: 'openrouter', model: 'perplexity/pplx-decider-v1.2' }],
        contextTokens: 262_144, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.02, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'perplexity-pplx-decider-flash-v1-2': {
        id: 'perplexity/pplx-decider-flash-v1.2', publisher: 'Perplexity', wire: 'decisions', routes: [{ via: 'openrouter', model: 'perplexity/pplx-decider-flash-v1.2' }],
        contextTokens: 262_144, images: true,
        limits: { options: 255, levels: 10 },
        price: price(0.01, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'upstage-solar-decide': {
        id: 'upstage/solar-decide', publisher: 'Upstage', wire: 'decisions', routes: [{ via: 'openrouter', model: 'upstage/solar-decide' }],
        contextTokens: 524_288,
        limits: { options: 255, levels: 10 },
        price: price(0.05, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    'upstage-solar-decide-flash': {
        id: 'upstage/solar-decide-flash', publisher: 'Upstage', wire: 'decisions', routes: [{ via: 'openrouter', model: 'upstage/solar-decide-flash' }],
        contextTokens: 524_288,
        limits: { options: 255, levels: 10 },
        price: price(0.05, 0, 'https://openrouter.ai/api/v1/models?output_modalities=decisions', undefined, CHECKED_2026_10_25),
    },
    // A self-hosted decider: the weights are the person's, and the cost is the electricity and the machine, which no
    // list price states. The wire is the one llama.cpp serves; its `options` is 26 because an option is a single
    // letter of one distribution, and `stateText` because the door has no field schema (docs/system-one.md § a local
    // decider).
    'local-qwen3-4b-instruct-2507': {
        id: 'local/qwen3-4b-instruct-2507', publisher: 'Alibaba (Qwen, Apache-2.0)', wire: 'logits', routes: [{ via: 'local', model: 'qwen3-4b-instruct-2507' }],
        contextTokens: 262_144,
        limits: { options: 26, levels: 10, stateText: true },
        price: price(0, 0, 'https://github.com/ggml-org/llama.cpp', 'Self-hosted: no list price; the server and the power are the cost (docs/research/computer-use-harnesses.md § JevBench deciders)', CHECKED_2026_10_26),
    },
    'local-winnow-12b-q8': {
        id: 'local/winnow-12b-q8', publisher: 'EldanRing (Apache-2.0)', wire: 'logits', routes: [{ via: 'local', model: 'winnow-12b-q8' }],
        contextTokens: 65_536,
        limits: { options: 26, levels: 10, stateText: true },
        price: price(0, 0, 'https://huggingface.co/EldanRing/Winnow-12B', 'Self-hosted: no list price; the server and the power are the cost (docs/research/computer-use-harnesses.md § JevBench deciders)', CHECKED_2026_10_26),
    },
});

/** The models: each harness's model with what its file says (`harness`, `label`, `provider`, `tasks`, `homepage`). */
export const MODELS = Object.freeze(Object.entries(SYSTEM_ONE_MODELS).map(([harness, m]) => {
    const h = harnessOf(harness);
    return Object.freeze({ ...m, harness, label: h.label, provider: h.provider, tasks: h.tasks, homepage: h.homepage, routes: Object.freeze(m.routes.map(r => Object.freeze({ ...r }))), limits: Object.freeze({ ...m.limits }) });
}));

export const modelById = id => MODELS.find(m => m.id === id) ?? null;
/** The shapes of question a decision model takes, all three unless its row names fewer (Respan's two spans: `noul`). */
export const questionTypesOf = m => m.questionTypes ?? QUESTION_TYPES;
/** The model a task takes when the caller names none: the first in the table that does it. */
export const defaultModel = task => MODELS.find(m => m.tasks[0] === task) ?? MODELS.find(m => m.tasks.includes(task)) ?? null;

/** The harnesses of the family, by id: one for each model (docs/system-one.md § the harnesses). */
export const SYSTEM_ONE_HARNESSES = Object.freeze(Object.fromEntries(MODELS.map(m => [m.harness, Object.freeze({ id: m.harness, label: m.label, model: m.id, tasks: m.tasks, provider: m.provider })])));
export const SYSTEM_ONE_IDS = Object.freeze(Object.keys(SYSTEM_ONE_HARNESSES));

/**
 * The route that serves `m` for a caller: the first of the model's routes whose door the caller can use.
 * `has(service, door)` answers whether the caller holds an account of that door's service that fills every field the
 * door reads (`needs`: one field is enough for OpenRouter, three for Foundry).
 */
export function routeOf(m, has) {
    for (const r of m.routes) if (has(ROUTES[r.via].service, ROUTES[r.via])) return { ...ROUTES[r.via], model: r.model };
    return null;
}
/** What each model needs to run here, for a listing: { id, label, tasks, route | null, needs: [`<service>.<FIELD>`] }. */
export const describeModels = has => MODELS.map(m => ({ id: m.id, harness: m.harness, label: m.label, publisher: m.publisher, tasks: m.tasks, price: m.price, contextTokens: m.contextTokens, takes: questionTypesOf(m), route: routeOf(m, has)?.id ?? null, needs: m.routes.flatMap(r => ROUTES[r.via].needs ?? [ROUTES[r.via].need]) }));

// ── a task's input ───────────────────────────────────────────────────────────────────────────────────────────────

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, what, max = 4_000_000) => (typeof v === 'string' && v.trim() && v.length <= max ? v : refuse('bad_request', `${what} is text, not empty, of at most ${max} characters`));
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
/** `{ name: words | null }` from a map, or from a list of names or of `{ name, rubric }`. */
function named(v, what, max) {
    const entries = Array.isArray(v) ? v.map(x => (typeof x === 'string' ? [x, null] : [x?.name, x?.rubric ?? x?.description ?? null])) : isObject(v) ? Object.entries(v) : refuse('bad_request', `${what} is a list of names, or a map of each name to what it means`);
    if (!entries.length) refuse('bad_request', `${what} names at least one`);
    if (entries.length > max) refuse('bad_request', `${what} names at most ${max}, not ${entries.length}`);
    const out = {};
    for (const [k, words] of entries) {
        if (typeof k !== 'string' || !NAME.test(k)) refuse('bad_request', `${what}: ${JSON.stringify(k)} is not a name (letters, digits, space, _ . -)`);
        if (Object.hasOwn(out, k)) refuse('bad_request', `${what}: ${k} is named twice`);
        if (words !== null && (typeof words !== 'string' || !words.trim())) refuse('bad_request', `${what}: what ${k} means is text`);
        out[k] = words;
    }
    return out;
}
/**
 * The shapes a question may take. A model that answers fewer says so in its row's `questionTypes`; a caller that asks
 * another shape is refused (`takes`), before a call spends anything.
 */
export const QUESTION_TYPES = Object.freeze(['noul', 'choice', 'score']);
function question(name, q, limits) {
    if (!isObject(q) || !QUESTION_TYPES.includes(q.type)) refuse('bad_request', `question ${name}: type is one of ${QUESTION_TYPES.join(', ')} (noul: yes or no)`);
    const instructions = text(q.instructions, `question ${name}: instructions`, 20000);
    if (q.type === 'noul') {
        const c = q.criteria;
        if (c !== undefined && !(isObject(c) && typeof c.true === 'string' && typeof c.false === 'string' && Object.keys(c).length === 2)) refuse('bad_request', `question ${name}: criteria of a yes or no question say what true and false mean`);
        // OpenRouter's door takes no yes or no question without both meanings; the plain ones say nothing new.
        return { type: 'noul', instructions, criteria: c ? { true: c.true, false: c.false } : { true: 'Yes.', false: 'No.' } };
    }
    if (q.type === 'choice') {
        const criteria = named(q.criteria, `question ${name}: criteria`, limits.options ?? 255);
        return { type: 'choice', instructions, criteria: limits.stateText ? Object.fromEntries(Object.entries(criteria).map(([k, v]) => [k, v ?? k])) : criteria };
    }
    const levels = q.criteria;
    if (!Array.isArray(levels) || levels.length < 2 || levels.length > (limits.levels ?? 10) || !levels.every(l => typeof l === 'string' && l.trim())) refuse('bad_request', `question ${name}: criteria of a score are 2 to ${limits.levels ?? 10} levels in order, lowest first`);
    return { type: 'score', instructions, criteria: [...levels] };
}
const document = d => {
    if (d === undefined) return undefined;
    if (!isObject(d) || typeof d.base64 !== 'string' || !d.base64 || !/^(image\/(jpeg|png|tiff)|application\/pdf)$/.test(d.mime ?? '')) refuse('bad_request', 'document is { base64, mime } with mime image/jpeg, image/png, image/tiff or application/pdf');
    return { base64: d.base64, mime: d.mime };
};

/**
 * A state as the text a text-only model reads: the string, its `text` when that is all it is, else the fields as
 * JSON. A document is not text, so a state that names one stays as it is for a model that reads documents.
 */
function textState(state, m) {
    if (typeof state === 'string') return state;
    const only = isObject(state) && Object.keys(state).every(k => ['text', 'document', 'document_mime_type'].includes(k));
    if (only && state.document !== undefined && m.documents) return state;
    if (only && typeof state.text === 'string') return state.text;
    return JSON.stringify(state);
}

/** Refuse a shape `m` does not answer. A `type` that is not a shape at all is `question`'s to refuse, with its own words. */
function takes(m, type) {
    if (!QUESTION_TYPES.includes(type) || questionTypesOf(m).includes(type)) return;
    refuse('model_cannot', `${m.id} takes ${questionTypesOf(m).map(t => `a ${t} question`).join(' and ')}, not a ${type} question`);
}

/** The input of `task` for `m`, checked and made plain; a SystemOneError names what is wrong. */
export function validateInput(task, input, m) {
    if (!TASKS.includes(task)) refuse('bad_request', `task is one of ${TASKS.join(', ')}, not ${JSON.stringify(task)}`);
    if (!m.tasks.includes(task)) refuse('model_cannot', `${m.id} does ${m.tasks.join(' and ')}, not ${task}`);
    if (!isObject(input)) refuse('bad_request', 'the input is an object');
    if (task === 'classify') {
        takes(m, 'choice');
        const doc = document(input.document);
        if (doc && !m.documents) refuse('model_cannot', `${m.id} reads text only`);
        if (input.text === undefined && !doc) refuse('bad_request', 'classify takes text, a document, or both');
        return { ...(input.text !== undefined ? { text: text(input.text, 'text') } : {}), ...(doc ? { document: doc } : {}), labels: named(input.labels, 'labels', m.limits.options ?? 255), ...(typeof input.instructions === 'string' && input.instructions.trim() ? { instructions: input.instructions } : {}) };
    }
    if (task === 'decide') {
        if (!isObject(input.questions) || !Object.keys(input.questions).length) refuse('bad_request', 'decide takes questions: { <name>: { type, instructions, criteria } }');
        if (!(typeof input.state === 'string' ? input.state.trim() : (isObject(input.state) || Array.isArray(input.state)))) refuse('bad_request', 'decide takes a state: text, an object or a list');
        // A model that reads text only (ScaleDown, Respan) reads the state as text: its `text` when that is all the
        // state is, else the fields as JSON. The information is the same, written the one way its door takes, so a
        // caller — a chooser, a skill — need not know which models those are.
        const state = m.limits.stateText ? textState(input.state, m) : input.state;
        const questions = {};
        for (const [name, q] of Object.entries(input.questions)) {
            if (!NAME.test(name)) refuse('bad_request', `${JSON.stringify(name)} is not a question name`);
            takes(m, q?.type);
            questions[name] = question(name, q, m.limits);
        }
        return { state, questions };
    }
    if (task === 'extract') return { text: text(input.text, 'text'), fields: Object.fromEntries(Object.entries(named(input.fields, 'fields', 64)).map(([k, v]) => [k, v ?? k])), ...(typeof input.instructions === 'string' && input.instructions.trim() ? { instructions: input.instructions } : {}) };
    if (task === 'summarize') {
        const cap = m.limits.summaryTokens ?? 1000, max = input.maxTokens ?? cap;
        if (!Number.isInteger(max) || max < 16 || max > cap) refuse('bad_request', `maxTokens is a whole number from 16 to ${cap}`);
        return { text: text(input.text, 'text'), maxTokens: max, ...(typeof input.instructions === 'string' && input.instructions.trim() ? { instructions: input.instructions } : {}) };
    }
    // act: one step. The frame is what the computer shows now; the history is what this turn did before.
    if (typeof input.png !== 'string' || !input.png) refuse('bad_request', 'act takes png: the frame, base64');
    if (!isObject(input.frame) || !Number.isInteger(input.frame.width) || !Number.isInteger(input.frame.height)) refuse('bad_request', 'act takes frame: { width, height }');
    return { goal: text(input.goal, 'goal', 4000), png: input.png, frame: { width: input.frame.width, height: input.frame.height }, history: Array.isArray(input.history) ? input.history.filter(h => typeof h === 'string').slice(-ACT_LIMITS.history) : [] };
}

// ── the wires ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * UI-TARS's own computer prompt (github.com/bytedance/UI-TARS, the COMPUTER_USE template). The model answers one
 * action of this action space; `parseGuiAction` reads it.
 */
const GUI_PROMPT = `You are a GUI agent. You are given a task and your action history, with screenshots. You need to perform the next action to complete the task.

## Output Format
\`\`\`
Thought: ...
Action: ...
\`\`\`

## Action Space

click(start_box='<|box_start|>(x1,y1)<|box_end|>')
left_double(start_box='<|box_start|>(x1,y1)<|box_end|>')
right_single(start_box='<|box_start|>(x1,y1)<|box_end|>')
drag(start_box='<|box_start|>(x1,y1)<|box_end|>', end_box='<|box_start|>(x3,y3)<|box_end|>')
hotkey(key='')
type(content='') #If you want to submit your input, use "\\n" at the end of \`content\`.
scroll(start_box='<|box_start|>(x1,y1)<|box_end|>', direction='down or up or right or left')
wait() #Sleep for 5s and take a screenshot to check for any changes.
finished(content='xxx') # Use escape characters \\', \\", and \\n in content part to ensure we can parse the content in normal python string format.

## Note
- Use English in \`Thought\` part.
- Write a small plan and finally summarize your next action (with its target element) in one sentence in \`Thought\` part.

## User Instruction
`;

/**
 * The body of one call of the decisions wire at `route`'s door, for `model` (the route's own id of it): a state and
 * checked questions (`validateInput`) → what the door takes. TypeSafe's door, and OpenRouter's that copies it, take
 * them as they are. OpenAI's takes the state as one text (`input`; a state of fields is written as JSON) and the
 * questions as a list: a yes or no question is a `predicate`, a choice's meanings are its options' `description`, a
 * score's levels are `levels: [{ label }]` (OpenAI's Decisions guide; an exchange of all three recorded 2026-10-23 in
 * tests/workbench/system-one.test.mjs). The api worker's decision seats send this body too
 * (`decision-providers/decisions.ts`). `upstream` is the one host a router must serve the seat from (`Seat.upstream`):
 * the decisions door takes the same provider preferences as its chat door, so a router seat names its host there too,
 * with no fallback; a door that is not a router gets none (`docs/coordination-contract.md` § Routers).
 */
export function decisionsBody(route, model, state, questions, upstream = null) {
    if (route.decisions !== 'openai') return { model, ...(upstream ? { provider: { only: [upstream], allow_fallbacks: false } } : {}), state, questions };
    return {
        model,
        input: typeof state === 'string' ? state : JSON.stringify(state),
        questions: Object.entries(questions).map(([name, q]) => {
            if (q.type === 'noul') {
                // A predicate is one condition: the meanings of true and false, when they say more than yes and no,
                // are part of it.
                const plain = q.criteria.true === 'Yes.' && q.criteria.false === 'No.';
                return { type: 'predicate', name, instructions: plain ? q.instructions : `${q.instructions}\nTrue: ${q.criteria.true}\nFalse: ${q.criteria.false}` };
            }
            if (q.type === 'choice')
                return { type: 'choice', name, instructions: q.instructions, choices: Object.entries(q.criteria).map(([value, means]) => ({ value, ...(means !== null ? { description: means } : {}) })) };
            return { type: 'score', name, instructions: q.instructions, levels: q.criteria.map(label => ({ label })) };
        }),
    };
}

/** The letter an option is offered as: one token, so a distribution over letters is a distribution over options. */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** One question's options as `[value, meaning]` pairs, in the order its letters are assigned. */
function optionsOf(q) {
    if (q.type === 'noul') return [[true, q.criteria.true], [false, q.criteria.false]];
    if (q.type === 'choice') return Object.entries(q.criteria);
    return q.criteria.map((level, i) => [i, level]);
}

/**
 * The prompt of the `logits` wire: one lettered option per question, then one letter an answer. Each question keeps
 * the instructions and the option meanings the caller wrote, so a door with no schema of its own gets the same
 * question the typed doors get. Answers are asked for in order, one letter each; a grammar holds the generation to
 * exactly that, so no generated word can stand in for a choice.
 */
export function logitsPrompt(state, questions) {
    const names = Object.keys(questions);
    if (names.length > LETTERS.length) refuse('model_cannot', `the logits wire answers at most ${LETTERS.length} questions in one call`);
    const sets = names.map(name => {
        const q = questions[name], options = optionsOf(q);
        if (options.length > LETTERS.length) refuse('model_cannot', `question ${name} has ${options.length} options; the logits wire offers at most ${LETTERS.length}`);
        return LETTERS.slice(0, options.length).split('');
    });
    const lines = ['You answer typed questions about one state. For each question choose exactly one option; answer with its letter only.', '', 'State:', typeof state === 'string' ? state : JSON.stringify(state, null, 1), ''];
    names.forEach((name, i) => {
        const q = questions[name];
        lines.push(`Question ${i + 1}: ${q.instructions}`);
        optionsOf(q).forEach(([value, means], j) => lines.push(`${sets[i][j]}. ${means == null ? value : `${value}: ${means}`}`));
        lines.push('');
    });
    lines.push(`Answer with ${names.length === 1 ? 'one letter' : `${names.length} letters, one for each question in order`}:`);
    const grammar = `root ::= ${sets.map(set => `[${set.join('')}]`).join(' ')}`;
    return { prompt: lines.join('\n'), sets, grammar };
}

/**
 * The answers of a `logits` call: each generated letter's own distribution over its question's options, renormalized
 * over the options that appear among the next token's probabilities. `json` is llama.cpp's `/completion` answer with
 * `n_probs` set; a position whose options are all absent is refused rather than guessed.
 */
export function logitsAnswers(input, json) {
    const names = Object.keys(input.questions);
    const { sets } = logitsPrompt(typeof input.state === 'string' ? input.state : JSON.stringify(input.state), input.questions);
    const positions = json?.completion_probabilities;
    if (!Array.isArray(positions) || positions.length < names.length) refuse('route_error', 'the local server returned no distribution for every question');
    return Object.fromEntries(names.map((name, i) => {
        const q = input.questions[name];
        const options = optionsOf(q).map(([value], j) => [value, sets[i][j]]);
        const top = positions[i]?.top_logprobs ?? [];
        const found = [];
        for (const [value, letter] of options) {
            const hit = top.find(t => String(t.token ?? '').trim().toUpperCase() === letter);
            if (hit) found.push([value, Math.exp(Number(hit.logprob))]);
        }
        if (!found.length) refuse('route_error', `question ${name}: the local server put no option among its ${top.length} most likely tokens`);
        const total = found.reduce((s, [, p]) => s + p, 0);
        const probabilities = Object.fromEntries(found.map(([value, p]) => [String(value), round(p / total)]));
        const [choice, p] = found.reduce((best, x) => (x[1] > best[1] ? x : best));
        const answer = q.type === 'noul'
            ? { type: 'noul', yes: choice === true, probability: round(p / total), confidence: round(p / total >= 0.5 ? p / total : 1 - p / total) }
            : q.type === 'choice'
                ? { type: 'choice', choice: String(choice), probability: round(p / total), probabilities, confidence: round(p / total) }
                : { type: 'score', score: Number(choice), level: Number(choice), of: q.criteria.length - 1, means: q.criteria[Number(choice)], probabilities, confidence: round(p / total) };
        return [name, answer];
    }));
}

/**
 * The answers of one call of the decisions wire (`json`, as `route`'s door said it), each checked against its
 * question: `{ <name>: { type, … , confidence } }`. An answer that is missing, refused or outside its question is a
 * `route_error`: nothing is guessed from it.
 */
export function decisionsAnswers(route, questions, json) {
    const said = route?.decisions === 'openai'
        ? Array.isArray(json?.answers) ? Object.fromEntries(json.answers.filter(a => isObject(a) && typeof a.name === 'string').map(a => [a.name, a])) : null
        : isObject(json?.answers) ? json.answers : null;
    if (!said) refuse('route_error', 'the answer has no answers');
    return Object.fromEntries(Object.entries(questions).map(([name, q]) => {
        let a = said[name];
        if (a?.type === 'refusal') refuse('route_error', 'the model refused');
        // OpenAI's door answers a yes or no question as a predicate's probability that it holds.
        if (q.type === 'noul' && a?.type === 'predicate') a = { type: 'noul', noul: a.probability };
        // OpenAI's door gives the probabilities as a list of { value, probability } (a score's also names its label).
        if (isObject(a) && Array.isArray(a.probabilities)) a = { ...a, probabilities: Object.fromEntries(a.probabilities.filter(isObject).map(p => [p.label ?? p.value, p.probability])) };
        return [name, answerOf(name, q, a)];
    }));
}

/** The HTTP request of one call: { url, body }. `route` is `routeOf`'s answer; `base` replaces its origin (a test). */
export function requestOf(m, task, input, route, base = null) {
    const wire = m.wire === 'decisions' ? 'decisions' : 'chat';
    const path = m.wire === 'logits' ? route.paths.decisions : route.paths[wire] ?? refuse('model_cannot', `${route.label} has no ${wire} door`);
    // A door the person owns names no model of its own: the chosen account fills it, so a caller that sent this
    // route without one is refused rather than sending an empty or missing deployment.
    if (!route.model) refuse('model_cannot', `${route.label} takes the account's ${route.fields?.model ?? 'model'}`);
    if (!(base ?? route.base)) refuse('not_configured', `${route.label} takes the account's ${route.fields?.base ?? 'origin'}`);
    const url = `${(base ?? route.base).replace(/\/+$/, '')}${path}`;
    if (m.wire === 'logits') {
        // One forward pass per answer: the letter after the prompt is the answer's own distribution, never a word
        // the model was allowed to write instead.
        const { prompt, grammar } = logitsPrompt(input.state, input.questions);
        return { url, body: { model: route.model, prompt, n_predict: Object.keys(input.questions).length, n_probs: 4096, temperature: 0, top_k: 1, grammar, cache_prompt: true } };
    }
    if (m.wire === 'decisions') {
        if (task === 'classify') {
            // ScaleDown takes a state of text and one document, and a meaning in words for every label: a label
            // that says none is its own meaning.
            const plain = m.limits.stateText;
            const state = plain ? { ...(input.text !== undefined ? { text: input.text } : {}), ...(input.document ? { document: input.document.base64, document_mime_type: input.document.mime } : {}) } : input.text;
            const criteria = plain ? Object.fromEntries(Object.entries(input.labels).map(([k, v]) => [k, v ?? k])) : input.labels;
            return { url, body: decisionsBody(route, route.model, state, { label: { type: 'choice', instructions: input.instructions ?? 'Which label fits?', criteria } }) };
        }
        return { url, body: decisionsBody(route, route.model, input.state, input.questions) };
    }
    if (m.wire === 'extract') return { url, body: { model: route.model, messages: [...(input.instructions ? [{ role: 'system', content: input.instructions }] : []), { role: 'user', content: input.text }], provider: { options: { scaledown: { entities: input.fields } } } } };
    if (m.wire === 'summarize') return { url, body: { model: route.model, max_tokens: input.maxTokens, messages: [...(input.instructions ? [{ role: 'system', content: input.instructions }] : []), { role: 'user', content: input.text }] } };
    // gui-action: the task, what was done before as text, then the frame.
    const before = input.history.length ? `\n\n## Action History\n${input.history.map((h, i) => `${i + 1}. ${h}`).join('\n')}` : '';
    return { url, body: { model: route.model, max_tokens: 300, temperature: 0, messages: [{ role: 'user', content: [{ type: 'text', text: `${GUI_PROMPT}${input.goal}${before}` }, { type: 'image_url', image_url: { url: `data:image/png;base64,${input.png}` } }] }] } };
}

const unit = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
const round = v => Math.round(v * 10000) / 10000;
/** One answer of the decisions wire, checked against its question: a model that answers outside it is refused. */
function answerOf(name, q, a) {
    if (!isObject(a) || a.type !== q.type) refuse('route_error', `question ${name}: the answer is not a ${q.type}`);
    if (q.type === 'noul') {
        const p = unit(a.noul) ?? refuse('route_error', `question ${name}: no probability`);
        return { type: 'noul', yes: p >= 0.5, probability: round(p), confidence: round(Math.max(p, 1 - p)) };
    }
    const probabilities = isObject(a.probabilities) ? Object.fromEntries(Object.entries(a.probabilities).filter(([, v]) => unit(v) !== null).map(([k, v]) => [k, round(v)])) : {};
    if (q.type === 'choice') {
        if (typeof a.choice !== 'string' || !Object.hasOwn(q.criteria, a.choice)) refuse('route_error', `question ${name}: ${JSON.stringify(a.choice)} is not one of its options`);
        const p = unit(probabilities[a.choice]);
        return { type: 'choice', choice: a.choice, ...(p !== null ? { probability: p } : {}), probabilities, confidence: round(unit(a.confidence) ?? p ?? refuse('route_error', `question ${name}: no confidence`)) };
    }
    if (typeof a.score !== 'number' || !Number.isFinite(a.score) || a.score < 0 || a.score > q.criteria.length - 1) refuse('route_error', `question ${name}: the score is outside its ${q.criteria.length} levels`);
    const level = Math.round(a.score);
    return { type: 'score', score: round(a.score), level, of: q.criteria.length - 1, means: q.criteria[level], probabilities, confidence: round(unit(a.confidence) ?? refuse('route_error', `question ${name}: no confidence`)) };
}

/** Where `span` is in `text`: the model's own offsets when they hold, else the first place the span is found. */
function cite(source, span, start, end) {
    if (Number.isInteger(start) && Number.isInteger(end) && source.slice(start, end) === span) return { start, end };
    const at = source.indexOf(span);
    return at < 0 ? null : { start: at, end: at + span.length };
}

/**
 * The typed result of one call, read from the answer (`json`) of `route` (`routeOf`'s). Every result has `task` and `model`; one with
 * a confidence has `quality: { confidence }` (docs/records.md § 3.1). An answer that is not what the wire promises is
 * a `route_error`: nothing is guessed from it.
 */
export function resultOf(m, task, input, json, route) {
    const base = { task, model: m.id };
    if (m.wire === 'logits') {
        const answers = logitsAnswers(input, json);
        return { ...base, answers, quality: { confidence: Math.min(...Object.values(answers).map(a => a.confidence)) } };
    }
    if (m.wire === 'decisions') {
        if (task === 'classify') {
            const a = decisionsAnswers(route, { label: { type: 'choice', criteria: input.labels } }, json).label;
            return { ...base, label: a.choice, probabilities: a.probabilities, quality: { confidence: a.confidence } };
        }
        const answers = decisionsAnswers(route, input.questions, json);
        // The least sure answer bounds the whole decision.
        return { ...base, answers, quality: { confidence: Math.min(...Object.values(answers).map(a => a.confidence)) } };
    }
    const said = json?.choices?.[0]?.message?.content;
    if (typeof said !== 'string' || !said.trim()) refuse('route_error', 'the answer has no content');
    if (m.wire === 'summarize') return { ...base, summary: said.trim(), finish: json.choices[0].finish_reason === 'length' ? 'length' : 'stop' };
    if (m.wire === 'extract') {
        let body;
        try { body = JSON.parse(said); } catch { refuse('route_error', 'the extraction is not JSON'); }
        if (!Array.isArray(body?.entities)) refuse('route_error', 'the extraction has no entities');
        const entities = [];
        for (const e of body.entities) {
            if (typeof e?.text !== 'string' || !Object.hasOwn(input.fields, e.type ?? '') || unit(e.confidence) === null) continue;
            const where = cite(input.text, e.text, e.start, e.end);
            // A span that is not in the text is kept and said: its citation is absent, so nothing reads it as quoted.
            entities.push({ field: e.type, text: e.text, confidence: round(e.confidence), ...(where ? { start: where.start, end: where.end } : { uncited: true }) });
        }
        const values = {};
        for (const e of entities) if (!e.uncited && (!values[e.field] || e.confidence > values[e.field].confidence)) values[e.field] = e;
        const found = Object.values(values);
        return { ...base, values: Object.fromEntries(found.map(e => [e.field, e.text])), entities, missing: Object.keys(input.fields).filter(f => !values[f]), ...(found.length ? { quality: { confidence: Math.min(...found.map(e => e.confidence)) } } : {}) };
    }
    return { ...base, ...parseGuiAction(said, input.frame) };
}

/** Tokens and cost of one call, as the route said them; a route that says no cost gets the list price. */
export function usageOf(m, json) {
    // llama.cpp counts the tokens it evaluated and predicted instead of a usage object.
    if (m.wire === 'logits') {
        // A self-hosted call is charged in the machine's own time, not in dollars: the server says how long it
        // evaluated the prompt and predicted the answer, which is the GPU time the decision took.
        const t = json?.timings ?? {};
        const gpuMs = [t.prompt_ms, t.predicted_ms].filter(Number.isFinite).reduce((s, v) => s + v, 0);
        return { input: Number.isFinite(t.prompt_n) ? t.prompt_n : null, output: Number.isFinite(t.predicted_n) ? t.predicted_n : null, ...(gpuMs > 0 ? { gpuMs } : {}), costUsd: 0, costFrom: 'self-hosted' };
    }
    const u = json?.usage ?? {};
    const input = Number.isFinite(u.input_tokens) ? u.input_tokens : Number.isFinite(u.prompt_tokens) ? u.prompt_tokens : null;
    const output = Number.isFinite(u.output_tokens) ? u.output_tokens : Number.isFinite(u.completion_tokens) ? u.completion_tokens : null;
    const usd = v => Math.round(v * 1e9) / 1e9;
    if (Number.isFinite(u.cost)) return { input, output, costUsd: usd(u.cost), costFrom: 'route' };
    if (input === null) return { input, output, costUsd: null, costFrom: null };
    return { input, output, costUsd: usd((input * m.price.inputUsdPerMtok + (output ?? 0) * m.price.outputUsdPerMtok) / 1e6), costFrom: 'list-price' };
}

// ── a GUI action ─────────────────────────────────────────────────────────────────────────────────────────────────

export const ACT_LIMITS = Object.freeze({ maxSteps: 12, history: 8, sameAction: 3, unchanged: 3, scrollNotches: 3 });
const point = (s, frame) => {
    const n = (String(s).match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (n.length !== 2 && n.length !== 4) return null;
    const [x, y] = n.length === 4 ? [(n[0] + n[2]) / 2, (n[1] + n[3]) / 2] : n;
    const px = Math.round(x), py = Math.round(y);
    // A point outside the frame is refused, never moved onto it.
    return px >= 0 && py >= 0 && px < frame.width && py < frame.height ? { x: px, y: py } : null;
};
const arg = (args, name) => { const m = new RegExp(`${name}\\s*=\\s*(['"])((?:\\\\.|(?!\\1).)*)\\1`, 's').exec(args); return m ? m[2] : null; };
const unescape = s => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(['"\\])/g, '$1');

/**
 * What a GUI action model said → { thought?, actions: [computer-use actions] } | { done, said } | { refused }.
 * The actions are the computer protocol's own (docs/computer-use.md § the wire protocol), in pixels of the frame the
 * model saw. An action outside the model's action space, or a point outside the frame, is refused by name: nothing
 * is mapped to something that looks close.
 */
export function parseGuiAction(said, frame) {
    const thought = /Thought:\s*([\s\S]*?)\s*(?:Action:|$)/.exec(said)?.[1]?.trim().slice(0, 600) || undefined;
    const call = /Action:\s*([a-z_]+)\s*\(([\s\S]*)\)\s*(?:```)?\s*$/.exec(said.trim());
    if (!call) return { thought, refused: 'it named no action' };
    const [, name, args] = call, at = n => point(arg(args, n) ?? '', frame);
    const pointer = verb => { const p = at('start_box'); return p ? { thought, said: `${name}(${p.x},${p.y})`, actions: [{ verb, ...p }] } : { thought, refused: `${name} names no point inside the ${frame.width}×${frame.height} frame` }; };
    if (name === 'click') return pointer('click');
    if (name === 'left_double') return pointer('double_click');
    if (name === 'right_single') return pointer('right_click');
    if (name === 'drag') {
        const a = at('start_box'), b = at('end_box');
        return a && b ? { thought, said: `drag(${a.x},${a.y} → ${b.x},${b.y})`, actions: [{ verb: 'drag', x: a.x, y: a.y, toX: b.x, toY: b.y }] } : { thought, refused: 'drag names no two points inside the frame' };
    }
    if (name === 'scroll') {
        const p = at('start_box'), dir = arg(args, 'direction');
        const d = { down: { dy: ACT_LIMITS.scrollNotches }, up: { dy: -ACT_LIMITS.scrollNotches }, right: { dx: ACT_LIMITS.scrollNotches }, left: { dx: -ACT_LIMITS.scrollNotches } }[dir];
        return p && d ? { thought, said: `scroll(${p.x},${p.y} ${dir})`, actions: [{ verb: 'scroll', ...p, ...d }] } : { thought, refused: 'scroll names no point inside the frame and a direction' };
    }
    if (name === 'hotkey') {
        const key = (arg(args, 'key') ?? '').trim().toLowerCase().split(/[\s+]+/).filter(Boolean).join('+');
        return key ? { thought, said: `hotkey(${key})`, actions: [{ verb: 'key', key }] } : { thought, refused: 'hotkey names no key' };
    }
    if (name === 'type') {
        const raw = arg(args, 'content');
        if (raw === null) return { thought, refused: 'type has no content' };
        const content = unescape(raw), submit = content.endsWith('\n'), body = submit ? content.slice(0, -1) : content;
        if (body.includes('\n')) return { thought, refused: 'type has a line break inside its text' };
        return { thought, said: `type(${JSON.stringify(content)})`, actions: [...(body ? [{ verb: 'type', text: body }] : []), ...(submit ? [{ verb: 'key', key: 'enter' }] : [])] };
    }
    if (name === 'wait') return { thought, said: 'wait()', actions: [{ verb: 'wait', ms: 1000 }] };
    if (name === 'finished') return { thought, done: true, said: unescape(arg(args, 'content') ?? '').slice(0, 2000) };
    return { thought, refused: `${name} is not an action of its action space` };
}

// ── one turn of a harness ────────────────────────────────────────────────────────────────────────────────────────

const KEYS = 'labels|fields|question|options|levels|instructions';
/** A parameter at the start of what is left, and where a parameter's value ends: at a line break, or before the next parameter on its line. */
const KEY = new RegExp(`^(${KEYS}|text)\\s*:[ \\t]*`, 'i'), VALUE_END = new RegExp(`\\r?\\n|[ \\t](?=(?:${KEYS}|text)\\s*:)`, 'i');
/** Names apart by commas; by semicolons when the line has one, so that a meaning may hold a comma. */
const list = s => s.split(s.includes(';') ? ';' : ',').map(x => x.trim()).filter(Boolean);
/** `name` or `name = what it means` → { name, rubric }. A list, so that a name said twice is seen and refused. */
const pair = s => { const i = s.indexOf('='); return i < 0 ? { name: s.trim(), rubric: null } : { name: s.slice(0, i).trim(), rubric: s.slice(i + 1).trim() || null }; };

/** How each task is asked for in a thread, for a reply that explains. */
export const TASK_HELP = Object.freeze({
    classify: 'Say the labels on the first line, then the text:\n\n```\nlabels: billing, technical, account\nI was charged twice this month.\n```\n\nOn one line, say `text:` before the text: `labels: billing, technical, account text: I was charged twice this month.` A label may say what it means: `billing = refunds and invoices`. When a meaning has a comma, put semicolons between the labels.',
    decide: 'Say the question, then its options (one of several), its levels (a scale), or neither (yes or no), then the state:\n\n```\nquestion: Which team takes this ticket?\noptions: billing, technical, account\nI was charged twice this month.\n```',
    extract: 'Say the fields on the first line, then the text:\n\n```\nfields: order = the order number, amount = the amount charged\nOrder 88213 was charged $29.00.\n```\n\nOn one line, say `text:` before the text.',
    summarize: 'Say the text. A first line `instructions: one sentence` says how to write the summary.',
    act: 'Say what to do on the computer: `Click the Save button.` With several computers in the world, say which first: `pc: Click the Save button.`',
});

/**
 * What a person said in a thread → the input of one of the harness's tasks. A message that is one JSON object is the
 * input itself (`{ "task"?, … }`). Otherwise the message starts with the task's parameters, each `name: value` (one
 * a line, or several on a line), and the rest is the text; `text:` starts the text on the same line. → { task, input }
 * | { abstain: why }. Nothing is guessed: a classify with no labels is not run.
 */
export function readTask(said, tasks) {
    const trimmed = said.trim();
    if (trimmed.startsWith('{')) {
        let o;
        try { o = JSON.parse(trimmed); } catch { o = null; }
        if (isObject(o)) {
            const { task = tasks[0], ...input } = o;
            return tasks.includes(task) ? { task, input } : { abstain: `I do ${tasks.join(' and ')}, not ${JSON.stringify(task)}.` };
        }
    }
    if (tasks[0] === 'act') return { task: 'act', input: { goal: trimmed } };
    const head = {};
    let rest = trimmed;
    for (let k = KEY.exec(rest); k; k = KEY.exec(rest)) {
        rest = rest.slice(k[0].length);
        if (k[1].toLowerCase() === 'text') break;
        const end = VALUE_END.exec(rest);
        head[k[1].toLowerCase()] = (end ? rest.slice(0, end.index) : rest).trim();
        rest = end ? rest.slice(end.index + end[0].length) : '';
    }
    rest = rest.trim();
    const first = tasks[0] === 'classify' ? 'the labels' : tasks[0] === 'extract' ? 'the fields' : 'the question';
    if (!rest && Object.keys(head).length) return { abstain: `I need the text after ${first}.` };
    if (head.labels !== undefined && tasks.includes('classify')) return { task: 'classify', input: { text: rest, labels: list(head.labels).map(pair), ...(head.instructions ? { instructions: head.instructions } : {}) } };
    if (head.question !== undefined && tasks.includes('decide')) {
        const q = head.options !== undefined ? { type: 'choice', instructions: head.question, criteria: list(head.options).map(pair) } : head.levels !== undefined ? { type: 'score', instructions: head.question, criteria: list(head.levels) } : { type: 'noul', instructions: head.question };
        return { task: 'decide', input: { state: rest, questions: { answer: q } } };
    }
    if (head.fields !== undefined && tasks.includes('extract')) return { task: 'extract', input: { text: rest, fields: list(head.fields).map(pair), ...(head.instructions ? { instructions: head.instructions } : {}) } };
    if (tasks[0] === 'summarize') return { task: 'summarize', input: { text: rest, ...(head.instructions ? { instructions: head.instructions } : {}) } };
    return { abstain: `I need ${first} before the text.` };
}

const code = s => { const t = String(s); return t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``; };
const pct = p => `${(p * 100).toFixed(p >= 0.9995 || p < 0.0005 ? 0 : 1)} %`;

/** A result as a reply: Markdown that also reads as plain text. Every number is the model's own. */
export function replyOf(result) {
    if (result.task === 'classify') return [`${code(result.label)}, confidence ${pct(result.quality.confidence)}.`, Object.entries(result.probabilities).sort((a, b) => b[1] - a[1]).map(([k, p]) => `- ${code(k)}: ${pct(p)}`).join('\n')].filter(Boolean).join('\n\n');
    if (result.task === 'decide') return Object.entries(result.answers).map(([name, a]) => `- ${code(name)}: ${a.type === 'noul' ? `${a.yes ? 'yes' : 'no'} (${pct(a.probability)} yes)` : a.type === 'choice' ? `${code(a.choice)}, confidence ${pct(a.confidence)}` : `${a.score} of ${a.of} (${a.means}), confidence ${pct(a.confidence)}`}`).join('\n');
    if (result.task === 'extract') return [result.entities.filter(e => !e.uncited).map(e => `- ${code(e.field)}: ${code(e.text)}, confidence ${pct(e.confidence)}, characters ${e.start} to ${e.end}`).join('\n'), result.entities.some(e => e.uncited) ? `Not found in the text as written (left out): ${result.entities.filter(e => e.uncited).map(e => code(e.text)).join(', ')}.` : '', result.missing.length ? `Not found: ${result.missing.map(code).join(', ')}.` : ''].filter(Boolean).join('\n\n') || 'Nothing was found.';
    if (result.task === 'summarize') return result.finish === 'length' ? `${result.summary}\n\n(The summary stopped at its length limit.)` : result.summary;
    return result.said ?? '';
}

/**
 * One turn of a System One harness (a generator). It
 * yields what it needs done and takes each answer back, so what decides is pure and the host owns every effect:
 *
 *   { note: { step, … } }                          what it did, for the trace
 *   { do: 'model', model, task, input }            one call of its model   ← { ok, result, usage } | { ok: false, error }
 *   { do: 'tool', name, args }                     one of the host's tools ← { ok, value, image? } | { ok: false, error }
 *
 * → { reply, result?, abstained?, failed? }. Nothing is retried: a call that fails ends the turn. `seen`: the
 * thread's world as the host read it ({ world: address, units: [{ uid, channels: [{ id, format }] }] }).
 */
export function* turn({ harness, text: said, seen = {} }) {
    const h = SYSTEM_ONE_HARNESSES[harness] ?? refuse('unknown_model', `unknown System One harness ${harness}`);
    const m = modelById(h.model);
    const read = readTask(said, m.tasks);
    if (read.abstain) {
        yield { note: { step: 'abstain', why: read.abstain } };
        return { reply: `${read.abstain}\n\n${TASK_HELP[m.tasks[0]]}`, abstained: true };
    }
    if (read.task === 'act') return yield* actTurn(m, read.input.goal, seen);
    let input;
    try { input = validateInput(read.task, read.input, m); }
    catch (e) {
        if (!(e instanceof SystemOneError)) throw e;
        yield { note: { step: 'abstain', why: e.message } };
        return { reply: `I did nothing: ${e.message}.\n\n${TASK_HELP[read.task]}`, abstained: true };
    }
    yield { note: { step: 'task', task: read.task, model: m.id } };
    const out = yield { do: 'model', model: m.id, task: read.task, input };
    if (!out.ok) return { reply: `I stopped: ${out.error}`, failed: out.error };
    return { reply: replyOf(out.result), result: out.result };
}

/**
 * The act task: see the computer, ask the model for one action, send it through the control tools, and see again.
 * Each action goes through `computer_act`, so the agent's standing grant, the arming gate, the driver's bounds and
 * the stale-frame check hold as for any agent (docs/computer-use.md § safety). An action names the frame it was
 * planned on (`basis`). The session is closed when the turn ends, however it ends.
 */
function* actTurn(m, said, seen) {
    const computers = (seen.units ?? []).filter(u => (u.channels ?? []).some(c => c.format === 'computer-use'));
    const named = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*:\s*([\s\S]+)$/.exec(said);
    const unit = named && computers.some(u => u.uid === named[1]) ? computers.find(u => u.uid === named[1]) : computers.length === 1 ? computers[0] : null;
    if (!unit) {
        const why = computers.length ? `This world has ${computers.length} computers (${computers.map(u => code(u.uid)).join(', ')}): say which first.` : 'This world has no unit with a computer channel.';
        yield { note: { step: 'abstain', why } };
        return { reply: `${why}\n\n${TASK_HELP.act}`, abstained: true };
    }
    const goal = (named && unit.uid === named[1] ? named[2] : said).trim();
    const channel = unit.channels.find(c => c.format === 'computer-use').id;
    const opened = yield { do: 'tool', name: 'open_channel', args: { world: seen.world, ...(seen.reality ? { reality: seen.reality } : {}), unit: unit.uid, channel } };
    if (!opened.ok) return { reply: `I could not open ${code(unit.uid)}: ${opened.error}`, failed: opened.error };
    const session = opened.value?.session;
    const close = function* (out) { yield { do: 'tool', name: 'close_channel', args: { session } }; return out; };
    const armed = yield { do: 'tool', name: 'arm', args: { session } };
    if (!armed.ok) return yield* close({ reply: `I could not arm ${code(unit.uid)}: ${armed.error}`, failed: armed.error });
    const history = [];
    let same = 0, unchanged = 0;
    for (let step = 1; step <= ACT_LIMITS.maxSteps; step++) {
        const shot = yield { do: 'tool', name: 'computer_screenshot', args: { session } };
        if (!shot.ok || !shot.image || !shot.value?.frame) return yield* close({ reply: `I could not see ${code(unit.uid)}: ${shot.error ?? 'no frame came back'}`, failed: shot.error ?? 'no frame' });
        const frame = shot.value.frame;
        const out = yield { do: 'model', model: m.id, task: 'act', input: { goal, png: shot.image, frame: { width: frame.width, height: frame.height }, history } };
        if (!out.ok) return yield* close({ reply: `I stopped at step ${step}: ${out.error}`, failed: out.error });
        const r = out.result;
        if (r.refused) return yield* close({ reply: `I stopped at step ${step}: ${r.refused}. I sent ${history.length} action${history.length === 1 ? '' : 's'}.`, failed: r.refused });
        if (r.done) return yield* close({ reply: [r.said || 'The model says the task is finished.', `I sent ${history.length} action${history.length === 1 ? '' : 's'} to ${code(unit.uid)}: ${history.map(code).join(', ') || 'none'}. What the model says is not proof of what the computer did.`].join('\n\n'), result: { task: 'act', model: m.id, steps: step, actions: history } });
        same = history.at(-1) === r.said ? same + 1 : 1;
        if (same >= ACT_LIMITS.sameAction) return yield* close({ reply: `I stopped at step ${step}: the model asked for ${code(r.said)} ${same} times in a row.`, failed: 'the same action again and again' });
        let changed = false;
        for (const action of r.actions) {
            // `wait` sees and sends no input: the driver takes no basis for it.
            const sent = yield { do: 'tool', name: 'computer_act', args: { session, action: action.verb === 'wait' ? action : { ...action, basis: frame.id }, screenshot: false } };
            if (!sent.ok) return yield* close({ reply: `I stopped at step ${step}: ${code(r.said)} was not sent (${sent.error}). I sent ${history.length} action${history.length === 1 ? '' : 's'} before it.`, failed: sent.error });
            // Only the driver's own `changed: false` counts as no change; an answer that does not say is not one.
            changed ||= action.verb === 'wait' || sent.value?.changed !== false;
        }
        history.push(r.said);
        // arc-cua's lesson: a model whose steps change nothing on the screen is lost; asking it again only spends input.
        unchanged = changed ? 0 : unchanged + 1;
        if (unchanged >= ACT_LIMITS.unchanged) return yield* close({ reply: `I stopped at step ${step}: the screen did not change after ${unchanged} steps in a row (${history.slice(-unchanged).map(code).join(', ')}).`, failed: 'nothing changed' });
    }
    return yield* close({ reply: `I stopped: one turn sends at most ${ACT_LIMITS.maxSteps} steps. I sent ${history.map(code).join(', ')}.`, failed: `more than ${ACT_LIMITS.maxSteps} steps` });
}

// ── the tools every agent can call ───────────────────────────────────────────────────────────────────────────────

const str = description => ({ type: 'string', description });
const COST = 'Your own account of the route pays (the route\'s price for each million input tokens; system_one_models lists it). The text you send goes to the model\'s publisher.';
const modelArg = task => ({ type: 'string', enum: MODELS.filter(m => m.tasks.includes(task)).map(m => m.id), description: `the model (default ${defaultModel(task).id})` });
const namesOrMap = what => ({ description: what, anyOf: [{ type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object' }] } }, { type: 'object' }] });

/** The MCP tools of the single-task models (the host's door: packages/runtime/local-host/mcp.mjs). */
export const SYSTEM_ONE_TOOLS = Object.freeze([
    { name: 'classify', description: `Which of your labels fits a text: the label, a probability for each label, and the model's own confidence. One model call, no generated text. ${COST}`, inputSchema: { type: 'object', properties: { text: str('the text'), labels: namesOrMap('the labels: a list of names, or a map of each name to what it means (a yes or no question)'), instructions: str('what to decide (default: which label fits)'), model: modelArg('classify') }, required: ['text', 'labels'], additionalProperties: false } },
    { name: 'decide', description: `Typed answers about a state: noul (yes or no, as a probability), choice (one of your options), score (a level of your ordered scale). Each answer has its probabilities and the model's own confidence. ${COST}`, inputSchema: { type: 'object', properties: { state: { description: 'what to decide about: text, an object of fields, or a list' }, questions: { type: 'object', description: '{ <name>: { type: "noul" | "choice" | "score", instructions, criteria } }: criteria of a choice map each option to what it means; of a score they are its levels, lowest first' }, model: modelArg('decide') }, required: ['state', 'questions'], additionalProperties: false } },
    { name: 'extract', description: `Find fields you describe in plain words in a text: each span as written, where it is (character offsets), and the model's own confidence. A span that is not in the text is not returned as a value. ${COST}`, inputSchema: { type: 'object', properties: { text: str('the text'), fields: namesOrMap('the fields: a map of each name to what to find, or a list of names'), instructions: str('rules for the whole extraction'), model: modelArg('extract') }, required: ['text', 'fields'], additionalProperties: false } },
    { name: 'summarize', description: `A summary of a long text, at most 1 000 tokens. It adds nothing that is not in the text, and it has no confidence. ${COST}`, inputSchema: { type: 'object', properties: { text: str('the text'), instructions: str('how to write it: bullet points, a language, what to keep'), maxTokens: { type: 'integer', minimum: 16, maximum: 1000 }, model: modelArg('summarize') }, required: ['text'], additionalProperties: false } },
    { name: 'system_one_models', description: 'The single-task models: what each does, its publisher, its list price for a million tokens with the page it was read on, and whether it can be called here (the route of whose service this computer holds an account; null: none, with what it needs, as `<service>.<FIELD>`).', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
]);

/** A tool's arguments as a call: { task, model, input }. */
export function toolCall(name, args = {}) {
    if (!['classify', 'decide', 'extract', 'summarize'].includes(name)) refuse('bad_request', `unknown tool ${name}`);
    const { model: id, ...input } = args;
    const m = id === undefined ? defaultModel(name) : modelById(id) ?? refuse('unknown_model', `unknown model ${id}`);
    return { task: name, model: m.id, input };
}
