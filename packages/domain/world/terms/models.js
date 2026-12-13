/**
 * The terms of the model catalogs (docs/records.md § 5; the adapter `model-catalog`, docs/scouts.md). A catalog whose
 * terms were not read for passing its listing on is `no`: what was not granted is not passed on. The scouts' monitors
 * are CommandAGI's own and private in any case.
 */
export default {
    commandagi: {
        holder: 'CommandAGI',
        attribution: 'Source: CommandAGI model catalog (GET /models)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: "each model's name is its maker's",
        url: 'https://commandagi.com',
        source: 'our own catalog, which the api worker answers to anyone without a key',
    },
    openrouter: {
        holder: 'OpenRouter, Inc.',
        attribution: 'Source: OpenRouter model list',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: "each model's description is its maker's",
        url: 'https://openrouter.ai/terms',
        source: 'not read for passing the model list on (2026-10-15): held as no; the list is read keyless (GET /api/v1/models)',
    },
    'provider-model-lists': {
        holder: 'each model provider (Anthropic, OpenAI, Alibaba Cloud, DeepInfra, Fireworks)',
        attribution: "Source: the provider's model list",
        redistribute: 'no',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://docs.anthropic.com/en/api/models-list',
        source: "read with our service account under each provider's API terms (docs/providers/); the lists were not read for passing them on: held as no",
    },
    paperinstruments: {
        holder: 'Paper Instruments',
        attribution: 'Source: Paper Instruments price card',
        redistribute: 'no',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://api.paperinstruments.com/v1/pricing',
        source: 'docs/providers/paper-instruments.md: the terms allow selling access through applications built with the API; the price card was not read for passing it on: held as no',
    },
};
