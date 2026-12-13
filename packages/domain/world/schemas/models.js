/**
 * Classes of the scouts (docs/scouts.md): what a model catalog lists (a provider's list, OpenRouter's, CommandAGI's
 * own), what the catalog diff finds in it, and what a scout's comparison measures and decides. A listing is the
 * catalog's statement, not a measurement of the model; a call is a measurement of one configuration on one case.
 */
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });
const usd = (describe) => ({ type: 'number?', u: 'published', semantic: 'price', unit: '[USD]/10*6{tokens}', describe });
const usdMeasured = (describe) => ({ type: 'number?', u: 'exact', semantic: 'money', unit: '[USD]', describe });
const ms = (describe) => ({ type: 'number?', u: 'exact', semantic: 'duration', unit: 'ms', describe });
const tokens = (describe) => ({ type: 'integer', u: 'exact', semantic: 'count', unit: '{tokens}', describe });

/** The error classes of a call (docs/scouts.md § the runner): what a gate counts. */
export const CALL_ERRORS = Object.freeze(['rate_limited', 'refused', 'timeout', 'bad_tool_call', 'server', 'client']);
/** A verdict of one candidate against the incumbent on one workload (docs/scouts.md § the dominance test). */
export const VERDICTS = Object.freeze(['dominates', 'dominated', 'frontier', 'equivalent', 'undecided', 'not-comparable']);
/** A configuration against its own baseline (docs/scouts.md § regressions). Only `regressed` is written as a record. */
export const REGRESSION_VERDICTS = Object.freeze(['regressed', 'held', 'undecided']);

export default {
    'model.listed': {
        describe: 'One model as a catalog lists it, with its prices when the catalog gives them; a new price is a new record',
        subject: 'the model (`model:<catalog>:<id>`)',
        at: 'when the catalog says the model was created, else when the listing was read (its answer\'s Date)',
        key: '<catalog>:<id>:<input price>:<output price>',
        fields: {
            catalog: id('the catalog (openrouter, anthropic, commandagi …)'),
            id: id("the catalog's id of the model"),
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: "the catalog's name for it" },
            owner: idOrNull('who made it, as the catalog says (the part of an OpenRouter id before its slash)'),
            created: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when the catalog says it was created' },
            context: { type: 'integer?', u: 'exact', semantic: 'count', unit: '{tokens}', describe: 'the context the catalog states' },
            inputUsdPerMtok: usd('USD a million input tokens'),
            outputUsdPerMtok: usd('USD a million output tokens'),
            cachedInputUsdPerMtok: usd('USD a million cached input tokens'),
            inputs: { type: 'string[]?', u: 'exact', semantic: 'code', describe: 'what it takes (text, image, audio, file)' },
            tools: { type: 'boolean?', u: 'exact', describe: 'whether the catalog says it calls tools' },
            structured: { type: 'boolean?', u: 'exact', describe: 'whether the catalog says it answers in a JSON schema' },
            expires: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the day the catalog says it is withdrawn' },
            weights: idOrNull('its open weights on the Hugging Face Hub (<owner>/<name>)'),
            provider: idOrNull("CommandAGI's catalog only: the provider row that serves it"),
            providerModelId: idOrNull("CommandAGI's catalog only: the id the provider is called with"),
            status: idOrNull("CommandAGI's catalog only: the row's status"),
        },
        quality: { coverage: 'what the catalog lists for the account that read it' },
    },
    'model.catalog': {
        describe: 'The ids a catalog listed in one read; a new set of ids is a new record',
        subject: 'the catalog (`catalog:<catalog>`)',
        at: 'when the listing was read (its answer\'s Date)',
        key: '<catalog>:<hash of the sorted ids>',
        fields: {
            catalog: id('the catalog'),
            ids: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'the ids, sorted' },
            count: { type: 'integer', u: 'exact', semantic: 'count', unit: '{models}' },
        },
        quality: { coverage: 'what the catalog lists for the account that read it' },
    },
    'scout.candidate': {
        describe: 'A model a catalog started to list that CommandAGI does not sell (the operator `catalog-diff`)',
        subject: 'the model (`model:<catalog>:<id>`)',
        at: 'the read of the catalog that first listed it',
        key: 'candidate:<catalog>:<id>',
        fields: {
            catalog: id('the catalog that lists it'),
            id: id("the catalog's id"),
            slug: id('the id as the diff compares it (lower case, its maker and date dropped)'),
            name: { type: 'string?', u: 'exact', semantic: 'text' },
            inputUsdPerMtok: usd('USD a million input tokens, when the catalog gives it'),
            outputUsdPerMtok: usd('USD a million output tokens, when the catalog gives it'),
            context: { type: 'integer?', u: 'exact', semantic: 'count', unit: '{tokens}' },
        },
    },
    'scout.withdrawn': {
        describe: "A model CommandAGI sells that its provider's catalog no longer lists, or says it withdraws (the operator `catalog-diff`)",
        subject: 'our row (`model:commandagi:<id>`)',
        at: 'the read that no longer listed it, or that gave its withdrawal day',
        key: 'withdrawn:<our id>:<the catalog read>',
        fields: {
            model: id("CommandAGI's id of the row"),
            catalog: id('the catalog that dropped it'),
            providerModelId: id('the id the provider is called with'),
            expires: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the day the catalog says it is withdrawn, when it says one' },
        },
    },
    'scout.price-changed': {
        describe: 'A model CommandAGI sells whose catalog price is not the price our row holds (the operator `catalog-diff`)',
        subject: 'our row (`model:commandagi:<id>`)',
        at: 'the read that listed the price',
        key: 'price:<our id>:<listed input>:<listed output>',
        fields: {
            model: id("CommandAGI's id of the row"),
            catalog: id('the catalog that lists the price'),
            ours: { type: 'object', u: 'exact', describe: '{ inputUsdPerMtok, outputUsdPerMtok } of our row' },
            listed: { type: 'object', u: 'published', describe: '{ inputUsdPerMtok, outputUsdPerMtok } of the catalog' },
        },
    },
    'scout.call': {
        describe: "One call of a scout's comparison: a configuration on a case, what it cost, how long it took, and its score",
        subject: 'the model called (`model:commandagi:<id>`, or `model:<provider>:<id>` for a candidate we do not sell)',
        at: 'when the call was sent',
        key: '<run>:<configuration>:<workload>:<case>:<repeat>',
        fields: {
            run: id('the run of the comparison'),
            configuration: id('the configuration of the scout file'),
            model: id('the model id the configuration names'),
            harness: { type: 'string?', u: 'exact', semantic: 'code', describe: 'how it was called: api (through the api worker or the provider\'s wire), or a CLI harness (claude-code, codex, gemini-cli, qwen-code)' },
            instructions: idOrNull("the hash of the configuration's own instructions (sha256:…), as the worker records it; null when it has none"),
            served: idOrNull('the model id the provider answered with'),
            effort: { type: 'string?', u: 'exact', semantic: 'code', describe: "the effort the call sent: the configuration's, else the catalog row's default; null when none was sent" },
            workload: id('the workload'),
            case: id('the case'),
            repeat: { type: 'integer', u: 'exact', semantic: 'count', describe: '1 to repeats' },
            inputTokens: tokens('input tokens the provider counted'),
            cachedInputTokens: tokens('of them, read from its cache'),
            outputTokens: tokens('output tokens the provider counted, reasoning included'),
            usd: usdMeasured('list cost of the call, from the catalog row; null when the row gives no price'),
            ttftMs: ms('time to the first token of the answer'),
            totalMs: ms('time to the end of the answer'),
            error: { type: [...CALL_ERRORS, null], u: 'exact', semantic: 'code' },
            score: { type: 'number?', u: 'exact', semantic: 'ratio', unit: '1', describe: '0 to 1; null when the call failed' },
            scoredBy: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the check kind (exact, number …) or judge' },
            judges: { type: 'object[]?', u: 'exact', describe: '{ model, score, usd } of each judge, when a panel scored it' },
            answer: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the answer, its last 2000 characters (where the ANSWER line a check reads is)' },
            toolCalls: { type: 'object[]?', u: 'exact', describe: '{ name, args } of each tool the model called in a case with tools, in order (at most 20)' },
        },
    },
    'scout.verdict': {
        describe: 'A candidate against the incumbent on one workload: the dominance test on the same cases (docs/scouts.md)',
        subject: 'the candidate (`model:commandagi:<id>` or `model:<provider>:<id>`)',
        at: 'when the comparison was decided',
        key: '<run>:<workload>:<candidate>',
        fields: {
            run: id('the run of the comparison'),
            workload: id('the workload'),
            candidate: id('the candidate configuration'),
            incumbent: id('the incumbent configuration'),
            verdict: { type: [...VERDICTS], u: 'exact', semantic: 'code' },
            cases: { type: 'integer', u: 'exact', semantic: 'count', unit: '{cases}' },
            axes: { type: 'object', u: 'exact', describe: 'per axis (quality, cost, latency, reliability): { candidate, incumbent, delta, lo, hi, p, call } with the interval at the corrected level' },
            reason: { type: 'string?', u: 'exact', semantic: 'text', describe: 'why: the gate that failed, the trade, or what an undecided run lacks' },
        },
    },
    'scout.regression': {
        describe: 'A configuration worse than its own baseline: its calls in the earlier runs of the same comparison within 30 days, on the same cases (docs/scouts.md § regressions)',
        subject: 'the model of the configuration (`model:commandagi:<id>` or `model:<provider>:<id>`)',
        at: 'when the run was decided',
        key: '<run>:<workload>:<configuration>',
        fields: {
            run: id('the run that regressed'),
            configuration: id('the configuration of the scout file in that run'),
            model: id('the model id the configuration names'),
            harness: { type: 'string?', u: 'exact', semantic: 'code', describe: 'how it was called (api, or a CLI harness)' },
            effort: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the effort the calls sent' },
            workload: id('the workload'),
            baselineRuns: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'the earlier runs the baseline is made of' },
            cases: { type: 'integer', u: 'exact', semantic: 'count', unit: '{cases}', describe: 'the cases the run shares with its baseline' },
            verdict: { type: [...REGRESSION_VERDICTS], u: 'exact', semantic: 'code' },
            axes: { type: 'object', u: 'exact', describe: 'per axis: { now, baseline, delta, lo, hi, p, level, n, call } with the interval at the corrected level' },
            reason: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the axes that are worse' },
        },
    },
};
