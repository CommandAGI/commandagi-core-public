/**
 * The models a harness of the computer-use bake-off may call (README.md here). Every call is timed and priced into
 * `usage` (one entry a call), so the eval reports model seconds and dollars beside wall seconds.
 *
 *   text(messages, opts)     DeepSeek-V4.1-Flash on DeepSeek's own API (`deepseek.API_KEY`)
 *   vision(messages, opts)   a vision model on OpenRouter that is not OpenAI's or Anthropic's (`openrouter.API_KEY`;
 *                            owner rule: OpenRouter only for other models). Default `qwen/qwen3.7-flash`. DeepSeek's
 *                            own vision model (`deepseek-v4-flash-vision-exp`, an id with no route) is DeepSeek's API
 *                            and key at deepseek-flash's price instead, and it answers with no reasoning by default
 *                            (`effort: 'none'`): it thinks until its token bound, so a bounded visual question would
 *                            come back as an empty answer.
 *   claude(prompt, opts)     Claude through the owner's Claude Code login (`claude -p`), never an API key. Slow: the
 *                            frontier reference only. `images`: PNGs (base64) it reads from files.
 *   decide(state, questions, { model })
 *                            one typed decision through the System One executor: `model` is any decision model of the
 *                            table (packages/domain/world/system-one.js SYSTEM_ONE_MODELS; docs/system-one.md § every
 *                            decision model), and its own route's key pays. Default TypeSafe Jev.
 *   decision                 the default chooser `{ model, limits }`: the model `decide` goes to when a call names none,
 *                            and its door's limits (`options`: the most options one question may name; `stateText`: its
 *                            state must be text). `takes`: the shapes of question it answers (`noul`, `choice`, `score`).
 *                            A chooser reads both to ask a shape and size the model will take.
 *   note(call)               a call a harness made through another adapter, with its own ms and usd.
 *
 * `messages` are OpenAI-style chat messages; an image part is { type: 'image', png } (base64) or OpenAI's own
 * `image_url`. → { text, ms, usd, input, output, model }. Keys come from the service-account helpers
 * (scripts/release/service-accounts.mjs: the `.env` cascade, then the environment) and are never printed or logged.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../paths.mjs';
import { accountsFrom, chooseAccount } from '../../../domain/world/services.js';
import { systemOne } from '../../adapters/system-one.js';
import { modelById, questionTypesOf } from '../../../domain/world/system-one.js';

const serviceAccountsMod = await import(
    pathToFileURL(path.join(repoRoot, 'scripts', 'release', 'service-accounts.mjs')).href
).catch(() => null);
const LOCAL_TIERS = serviceAccountsMod?.LOCAL_TIERS ?? [];
const localAccounts = (opts = {}) => serviceAccountsMod
    ? serviceAccountsMod.localAccounts(opts)
    : accountsFrom(opts.env ?? process.env);
const accountFor = (service, { account, purpose, needs, ...from } = {}) => {
    if (serviceAccountsMod)
        return serviceAccountsMod.accountFor(service, { account, purpose, needs, ...from });
    const list = localAccounts(from).services[service] ?? [];
    if (account)
        return list.find((a) => a.name === account && (!purpose || !a.purposes.length || a.purposes.includes(purpose))) ?? null;
    return chooseAccount({ service, accounts: list, purpose, needs, now: Date.now() }).account;
};

export const DEFAULT_VISION = 'qwen/qwen3.7-flash';
export const DEFAULT_TEXT = 'deepseek-flash';
/** The decision model a harness gets when it names none: TypeSafe Jev, the first decision model of the table. */
export const DEFAULT_DECISION = 'typesafe/jev-1.13';
/** DeepSeek's own list prices for deepseek-flash, USD per million tokens (packages/domain/world/agent-clis.js DEEPSEEK_PRICES, peak row). */
const DEEPSEEK = { input: 0.30, cachedInput: 0.006, output: 1.20 };
/** Extra env tiers may be provided via COMMANDAGI_EXTRA_ENV_TIERS (comma-separated). */
const EXTRA_TIERS = (process.env.COMMANDAGI_EXTRA_ENV_TIERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const TIERS = [...LOCAL_TIERS, ...EXTRA_TIERS];

const key = (service) => accountFor(service, { needs: [`${service}.API_KEY`], tiers: TIERS })?.fields.API_KEY ?? null;
/**
 * The self-hosted decider's door: a server on this machine or a peer of it. It has no service account and no key, so
 * its origin is the environment's (`COMMANDAGI_LOCAL_DECIDER_URL`, default llama.cpp's port), or an account line
 * `SVC__LOCAL__MAIN__BASE_URL` when a person keeps it in the cascade.
 */
const LOCAL_DECIDER_URL = 'COMMANDAGI_LOCAL_DECIDER_URL';
const localServer = () => {
    const account = accountFor('local', { needs: ['local.BASE_URL'], tiers: TIERS });
    if (account) return account;
    return { id: 'local', fields: { BASE_URL: process.env[LOCAL_DECIDER_URL] || 'http://127.0.0.1:8080' } };
};
/** A DeepSeek usage report at DeepSeek's own prices: a cache hit pays the cached-input price, the rest none of it. */
const deepseekUsd = (u) => {
    const hit = u.prompt_cache_hit_tokens ?? 0, input = u.prompt_tokens ?? 0, output = u.completion_tokens ?? 0;
    return ((input - hit) * DEEPSEEK.input + hit * DEEPSEEK.cachedInput + output * DEEPSEEK.output) / 1e6;
};
/** A model id with no route (`deepseek-v4-flash-vision-exp`) is DeepSeek's own; `deepseek/…` is OpenRouter's deepseek. */
const deepseeksOwn = (model) => /^deepseek-/.test(model);
const scrub = (text, k) => (k ? String(text).split(k).join('[key]') : String(text)).slice(0, 400);

/** OpenAI-style content with our `{ type: 'image', png }` parts made into data URLs. */
const openaiMessages = (messages) => messages.map((m) => typeof m.content !== 'object' || m.content === null ? m : { ...m, content: m.content.map((p) => p.type === 'image' ? { type: 'image_url', image_url: { url: `data:image/png;base64,${p.png}` } } : p) });

/**
 * A run's model budget. A request reserves its price ceiling (its prompt's bytes at the peak input price plus every
 * output token it may ask for) before it is sent, so a request that never answers keeps its whole ceiling; only a
 * usage report settles it to the estimated charge. Prices are DeepSeek's peak list prices, so a discount can only
 * lower a row.
 */
export function createModelBudget({ limitUsd = 0.5, record = () => { } } = {}) {
    if (!(limitUsd > 0)) throw Error('model budget must be greater than zero');
    let reservedUsd = 0, estimatedUsd = 0, calls = 0;
    const reservations = [];
    return {
        reserve(body, maxTokens) {
            if (!Number.isInteger(maxTokens) || maxTokens < 1) throw Error('bounded model output needs a positive token count');
            // UTF-8 bytes bound text tokens; the allowance covers message framing and tokenizer special tokens.
            const inputBound = Buffer.byteLength(JSON.stringify(body)) + 4096;
            const upperUsd = (inputBound * DEEPSEEK.input + maxTokens * DEEPSEEK.output) / 1e6;
            if (reservedUsd + upperUsd > limitUsd) throw Error('model budget exhausted; no request sent');
            reservedUsd += upperUsd; calls++;
            const row = { call: calls, upperUsd, at: new Date().toISOString(), outcome: 'unknown' };
            reservations.push(row); record({ kind: 'reserve', ...row });
            return (usage) => {
                if (!usage || !Number.isFinite(usage.prompt_tokens) || !Number.isFinite(usage.completion_tokens)) return;
                const cached = Math.min(usage.prompt_tokens, usage.prompt_cache_hit_tokens ?? 0);
                row.estimatedUsd = ((usage.prompt_tokens - cached) * DEEPSEEK.input + cached * DEEPSEEK.cachedInput + usage.completion_tokens * DEEPSEEK.output) / 1e6;
                row.usage = usage; row.outcome = 'reported'; estimatedUsd += row.estimatedUsd; record({ kind: 'usage', ...row });
                if (row.estimatedUsd > upperUsd) throw Error('provider usage exceeded the reserved bound; stop the eval');
            };
        },
        snapshot() { return { limitUsd, reservedUsd, estimatedUsd, calls, reservations: structuredClone(reservations) }; }
    };
}

async function chat({ url, apiKey, body, timeoutMs }) {
    const res = await fetch(url, { method: 'POST', headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* an error page */ }
    if (!res.ok || !json?.choices)
        throw Error(`${new URL(url).host} answered ${res.status}: ${scrub([json?.error?.message ?? text, json?.error?.metadata?.raw].filter(Boolean).join(": "), apiKey)}`);
    return json;
}

/**
 * The models for one run. `usage` is the run's list (each call is pushed to it); `vision`/`text`/`decision` name the
 * default models (`--model` picks the vision one, `--decision` the chooser); `budget` is the run's model budget
 * (default: one of `limits.usd`), which reserves each DeepSeek request's ceiling before it goes out. No model runs on a
 * machine of ours (AGENTS.md § no machine of ours): every call goes to a provider's API.
 */
export function createModels({ usage = [], vision: visionModel = DEFAULT_VISION, text: textModel = DEFAULT_TEXT, decision: decisionModel = DEFAULT_DECISION, limits = {}, budget = null } = {}) {
    const record = (entry) => { usage.push(entry); return entry; };
    const chosen = modelById(decisionModel);
    const spent = () => usage.reduce((s, u) => s + (u.usd ?? 0), 0);
    const spend = budget ?? (limits.usd ? createModelBudget({ limitUsd: limits.usd }) : null);
    const guard = () => {
        if (Number.isFinite(limits.usd) && spent() >= limits.usd)
            throw Error(`the run's budget of $${limits.usd} is spent`);
    };
    /**
     * One decision: `state` (text or object) and `questions` ({ name: { type, instructions, criteria } }) → its
     * answers. `model` is any decision model of the table; a model that does not do `decide` is refused by name
     * before anything is sent, and a model that is not in the table is refused too, so a typo never spends money.
     */
    const decide = async (state, questions, { model = decisionModel } = {}) => {
        guard();
        const m = modelById(model);
        if (!m)
            throw Error(`${model} is not a model of the System One table (docs/system-one.md § every decision model)`);
        if (!m.tasks.includes('decide'))
            throw Error(`${model} does ${m.tasks.join(' and ')}, not decide`);
        const t0 = Date.now();
        const accounts = localAccounts({ tiers: TIERS }).services;
        const out = await systemOne({ task: 'decide', model, input: { state, questions } }, { accounts: (service) => accounts[service] ?? (service === 'local' ? [localServer()] : []) });
        const ms = Date.now() - t0;
        const entry = record({ kind: 'decide', provider: out.route, model, ms, usd: out.usage?.costUsd ?? 0, input: out.usage?.input ?? 0, output: out.usage?.output ?? 0, ...(out.usage?.gpuMs ? { gpuMs: out.usage.gpuMs } : {}) });
        return { answers: out.result, ...entry };
    };
    return {
        usage,
        spent,
        decide,
        // The default chooser and its door's limits, so a harness builds questions the chosen model takes instead of
        // sending ones its door refuses (`scaledown/classify-1` holds 20 options and text). `takes` says the shapes it
        // answers, the other half of the same door (Respan's spans take `noul` only).
        decision: { model: decisionModel, limits: chosen?.limits ?? {} },
        takes: questionTypesOf(chosen ?? {}),
        async text(messages, { model = textModel, maxTokens = 2000, json = false, effort, thinking, tools = null, temperature, timeoutMs = 120000 } = {}) {
            guard();
            const apiKey = key('deepseek');
            if (!apiKey)
                throw Error('no account of deepseek with an API_KEY in the cascade or the environment');
            const t0 = Date.now();
            const body = { model, messages: openaiMessages(messages), max_tokens: maxTokens, ...(temperature === undefined ? {} : { temperature }), ...(json ? { response_format: { type: 'json_object' } } : {}), ...(tools?.length ? { tools, tool_choice: 'auto' } : {}), ...(effort ? { reasoning_effort: effort } : {}), ...(thinking === undefined ? {} : { thinking: { type: thinking ? 'enabled' : 'disabled' } }) };
            const settle = spend?.reserve(body, maxTokens);
            const out = await chat({ url: 'https://api.deepseek.com/chat/completions', apiKey, body, timeoutMs });
            settle?.(out.usage);
            const u = out.usage ?? {}, input = u.prompt_tokens ?? 0, output = u.completion_tokens ?? 0;
            const usd = deepseekUsd(u);
            const ms = Date.now() - t0;
            const message = out.choices[0].message ?? {};
            const toolCalls = (message.tool_calls ?? []).map((tc) => ({ id: tc.id, name: tc.function?.name ?? tc.name, arguments: tc.function?.arguments ?? tc.arguments ?? '{}' }));
            record({ kind: 'text', provider: 'deepseek', model, ms, usd, input, output });
            return { text: message.content ?? '', toolCalls, ms, usd, input, output, model };
        },
        async vision(messages, { model = visionModel, maxTokens = 1000, json = false, effort = 'none', timeoutMs = 120000 } = {}) {
            guard();
            const own = deepseeksOwn(model);
            if (!own && (/^(openai|anthropic)\//.test(model) || /^~(openai|anthropic)\//.test(model)))
                throw Error(`${model}: OpenRouter is only for models that are not OpenAI's or Anthropic's (owner rule); use claude() for Claude`);
            const service = own ? 'deepseek' : 'openrouter';
            const apiKey = key(service);
            if (!apiKey)
                throw Error(`no account of ${service} with an API_KEY in the cascade or the environment`);
            const t0 = Date.now();
            // `usage.include` is OpenRouter's field; DeepSeek reports usage anyway and may refuse what it does not know.
            // `reasoning_effort` is DeepSeek's own: its vision model thinks past a harness's token bound, so it is told
            // not to unless the caller asks. OpenRouter's models get neither field.
            const body = { model, messages: openaiMessages(messages), max_tokens: maxTokens, ...(own ? { reasoning_effort: effort } : { usage: { include: true } }), ...(json ? { response_format: { type: 'json_object' } } : {}) };
            const out = await chat({ url: own ? 'https://api.deepseek.com/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions', apiKey, body, timeoutMs });
            const u = out.usage ?? {};
            const ms = Date.now() - t0;
            const entry = record({ kind: 'vision', provider: service, model: out.model ?? model, ms, usd: own ? deepseekUsd(u) : Number(u.cost) || 0, input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 });
            return { text: out.choices[0].message.content ?? '', ...entry };
        },
        /**
         * Claude through `claude -p` (the owner's login). Images are written to a private folder the prompt names,
         * and Claude reads them with its Read tool; nothing else is allowed.
         */
        async claude(prompt, { images = [], model, timeoutMs = 300000 } = {}) {
            guard();
            const t0 = Date.now();
            const dir = images.length ? await mkdtemp(path.join(os.tmpdir(), 'cua-claude-')) : null;
            try {
                const files = [];
                for (const [i, png] of images.entries()) {
                    const f = path.join(dir, `frame-${i + 1}.png`);
                    await writeFile(f, Buffer.from(png, 'base64'));
                    files.push(f);
                }
                const full = files.length ? `${prompt}\n\nThe screen images, in order (read each with the Read tool):\n${files.join('\n')}` : prompt;
                const args = ['-p', full, '--output-format', 'json', '--allowedTools', 'Read', ...(model ? ['--model', model] : [])];
                const env = { ...process.env };
                // The login, never a key: a route's base URL, token or model name would send this call to that route
                // instead of the account's own login (an agent host keeps them set for its own harness).
                for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
                    'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'])
                    delete env[name];
                const stdout = await new Promise((resolve, reject) => execFile('claude', args, { env, timeout: timeoutMs, maxBuffer: 1 << 24, encoding: 'utf8', cwd: dir ?? os.tmpdir() }, (err, out) => err && !out ? reject(Error(`claude -p failed: ${err.message.slice(0, 300)}`)) : resolve(out)));
                const j = JSON.parse(stdout);
                const ms = Date.now() - t0;
                const entry = record({ kind: 'claude', provider: 'claude-code', model: model ?? 'default', ms, usd: Number(j.total_cost_usd) || 0, input: (j.usage?.input_tokens ?? 0) + (j.usage?.cache_read_input_tokens ?? 0) + (j.usage?.cache_creation_input_tokens ?? 0), output: j.usage?.output_tokens ?? 0 });
                return { text: j.result ?? '', ...entry };
            }
            finally {
                if (dir)
                    await rm(dir, { recursive: true, force: true }).catch(() => { });
            }
        },
        note(call) {
            return record({ kind: 'other', ms: 0, usd: 0, ...call });
        }
    };
}

/** A run's usage summed: { calls, ms, usd, input, output }. */
export const usageTotal = (usage) => usage.reduce((t, u) => ({ calls: t.calls + 1, ms: t.ms + (u.ms ?? 0), usd: t.usd + (u.usd ?? 0), input: t.input + (u.input ?? 0), output: t.output + (u.output ?? 0) }), { calls: 0, ms: 0, usd: 0, input: 0, output: 0 });
