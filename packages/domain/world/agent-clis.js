/**
 * Agent CLIs: the coding agents a person runs on their own computer, signed in with their own subscription — Claude
 * Code (Claude Pro / Max), Codex CLI (ChatGPT Plus / Pro / Business), Gemini CLI (a paid Gemini API key or Vertex AI: Google refuses personal accounts since 2026-06-18), Cursor's agent CLI (Cursor Pro / Business, on a sign-in of its own: it reads MCP servers only from a config file) —
 * driven from CommandAGI as agents (docs/agent-clis.md). Old commandagi's `interactive-cli` kernel (core
 * agent-types.ts CLI_KERNELS: a coding CLI supervised as a subprocess, its turns piped in and its output read back),
 * and jterm's sidebar agent (src-tauri/src/agent_cli.rs: each CLI told about the MCP server for its own run only,
 * nothing written into ~/.claude.json, ~/.codex/config.toml or ~/.gemini), as one catalog under the one ontology:
 *
 *   - each agent instance of a CLI harness acts as a principal of this host, `agent:<instance>@<host>`
 *     (instancePrincipal; a CLI's base instance is `agent:claude-code@<host>`), under the standing grants an account
 *     made for that principal; its CommandAGI tools come through the host's MCP server (the stdio relay,
 *     local-host/mcp-relay.mjs), with a credential the host mints for that one run and forgets when it ends;
 *   - an instance runs on a named sign-in of this host (`agents.signIns`: instance → name), the CLI's own config folder
 *     for that name (signInEnv), or on the CLI's default home when it names none;
 *   - a conversation with one is a thread: a run (`kind: thread`) whose conversation is `streams/chat@<replica>/` and whose turns
 *     are the run's own stream `streams/agent-<agent>@<replica>/` (format `agent-turns`; `<agent>` is the CLI's word for
 *     its base instance, `agent-claude`, and the instance's id for any other): each prompt a command that the host
 *     records with the principal that sent it BEFORE the CLI starts, then what the CLI reported (its session, each tool
 *     call and result, usage, the plan's limits) and the turn's outcome: done, failed, or unknown when nothing said;
 *   - the CLI's own tools (its shell, its file edits) are its own. What it may do with them follows the grants that its
 *     principal holds and the sandbox setting (permissionMode). The host records it as the CLI reports it, after the
 *     fact, never as its own act.
 *
 * Pure: no process, file or network. The local host (local-host/agent-clis.mjs) detects, spawns and records.
 */
import { harnessOf } from './harnesses.js';
import { ACCOUNT_ID } from './services.js';
import { ACTOR_PRINCIPAL } from './grants.js';

/**
 * What a host needs to run each CLI harness, by harness id (its file, `global/agents/harnesses/<id>/harness.tsx`,
 * says its label and the program it starts). `status`: the CLI's own sign-in status command (it says whether and how
 * it is signed in). `signInFiles`: where a CLI with no status command keeps its sign-in, under its home; the host
 * checks only whether the file exists. `probe`: for a CLI with no status command, one minimal headless call that
 * `commandagi agents signin` makes after the login to ask the CLI itself whether the sign-in works (a file that exists
 * is not a sign-in the provider accepts). `refuses`: the sign-ins the provider refuses, said before its login starts.
 * `loginArgs`: the CLI's own sign-in command, run by `commandagi agents signin`
 * in the person's terminal; the person completes it in their browser. `stateFiles`: the CLI's own credential files
 * under its home, what a sign-in kept in the account holds (docs/agent-clis.md § a sign-in kept in the account; the
 * platform's list: api-worker src/data/agent-sign-ins.ts STATE_FILES). `home`: the folder the CLI keeps under the
 * person's home when it runs on its default one, where `signInFiles` are relative to it (Qwen Code's `.qwen`); none: the
 * home itself, and its files carry the subfolder (Gemini's `.gemini/`). `keyNames`: the environment variables that are
 * an API key sign-in, checked by name only. `serviceKey`: the service account field (docs/services.md) a host gives the
 * CLI, under `var`, when its default home has no sign-in of its own (Gemini CLI: `gemini.API_KEY` as `GEMINI_API_KEY`).
 * A key that is not a CLI harness a host runs
 * fails `tests/workbench/agent-clis.test.mjs`. `efforts`: the reasoning efforts the CLI takes, in its own words (Claude
 * Code `--effort`, `claude --help`; Codex `model_reasoning_effort`, the levels its models list in `~/.codex/models_cache.json`);
 * none: the CLI takes no effort, and an agent that names one is refused rather than run at another.
 */
export const CLI_DETAILS = Object.freeze({
    // Claude Code's `/login`, as a command: the claude.ai account (a Pro or Max plan) in the browser. Never `--console`
    // (an API key): a Claude Code agent runs on its person's claude.ai sign-in.
    'claude-code': Object.freeze({ vendor: 'Anthropic', plans: 'Claude Pro or Max, signed in with the claude.ai account', login: 'claude auth login --claudeai', loginArgs: ['auth', 'login', '--claudeai'], status: ['auth', 'status', '--json'], probe: null, refuses: null, signInFiles: [], stateFiles: Object.freeze(['.credentials.json']), efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']) }),
    // Codex's ChatGPT sign-in in the browser (`codex login --device-auth` on a computer with no browser).
    codex: Object.freeze({ vendor: 'OpenAI', plans: 'ChatGPT Plus, Pro, Business or Enterprise', login: 'codex login', loginArgs: ['login'], status: ['login', 'status'], probe: null, refuses: null, signInFiles: [], stateFiles: Object.freeze(['auth.json']), efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']) }),
    // Gemini CLI has no login command: it asks for a sign-in on its first interactive start. Since 2026-06-18 Google
    // refuses its Login with Google for personal accounts (Gemini Code Assist for individuals, Google AI Pro and Ultra:
    // "This client is no longer supported for Gemini Code Assist for individuals") and sends them to Antigravity, whose
    // terms forbid driving it from other software (docs/research/agent-harness-runtimes.md § Antigravity). What is left
    // is a paid Gemini API key, Vertex AI, or a Code Assist Standard or Enterprise seat. It has no status command either.
    'gemini-cli': Object.freeze({ vendor: 'Google', plans: 'a paid Gemini API key, Vertex AI, or Gemini Code Assist Standard or Enterprise (personal Google accounts are refused since 2026-06-18)', login: 'gemini, then Use Gemini API key or Vertex AI (Login with Google is refused for personal accounts since 2026-06-18)', loginArgs: [], status: null, probe: Object.freeze(['-p', 'Reply with the word OK.', '--output-format', 'json']), refuses: 'Google refuses Gemini CLI\'s Login with Google for personal accounts (Gemini Code Assist for individuals, Google AI Pro and Ultra) since 2026-06-18. Sign in with a paid Gemini API key, Vertex AI, or a Gemini Code Assist Standard or Enterprise seat.', signInFiles: ['.gemini/oauth_creds.json', '.gemini/google_accounts.json'], stateFiles: Object.freeze(['.gemini/oauth_creds.json', '.gemini/google_accounts.json']), keyNames: Object.freeze(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']), serviceKey: Object.freeze({ need: 'gemini.API_KEY', var: 'GEMINI_API_KEY' }), efforts: Object.freeze([]) }),
    // Cursor's own sign-in (`cursor-agent login`: a Cursor Pro or Business plan in the browser), or an API key in
    // `CURSOR_API_KEY`. Its credential is `$XDG_CONFIG_HOME/cursor/auth.json` (else `~/.config/cursor/auth.json`) and
    // its config folder is `~/.cursor`, so a sign-in is a `HOME` of its own (signInEnv). It takes no reasoning effort:
    // an effort rides in the model's own bracket override (`--model 'claude-opus-5-5[effort=high]'`).
    'cursor-agent': Object.freeze({ vendor: 'Cursor', plans: 'Cursor Pro or Business, signed in with the cursor-agent login', login: 'cursor-agent login', loginArgs: ['login'], status: ['status', '--format', 'json'], probe: null, refuses: null, signInFiles: [], stateFiles: Object.freeze(['.config/cursor/auth.json']), efforts: Object.freeze([]) }),
    // Qwen Code has no login command and no status command: it asks for a sign-in on its first interactive start (Qwen
    // OAuth in a browser, or an OpenAI-compatible API key), and `qwen auth` was removed in 0.26. Its headless call's exit
    // has said 0 when it is not signed in, so its probe's own JSON says whether the sign-in works (verifySignIn).
    'qwen-code': Object.freeze({ vendor: 'Alibaba (Qwen)', plans: 'Qwen OAuth (its own account), or an OpenAI-compatible API key of any provider', login: 'qwen, then Qwen OAuth (a browser) or an API key at its first start', loginArgs: [], status: null, probe: Object.freeze(['Reply with the word OK.', '--output-format', 'json']), refuses: null, signInFiles: Object.freeze(['oauth_creds.json', 'google_accounts.json']), stateFiles: Object.freeze(['oauth_creds.json', 'google_accounts.json']), keyNames: Object.freeze(['QWEN_API_KEY', 'OPENAI_API_KEY', 'DASHSCOPE_API_KEY']), home: '.qwen', efforts: Object.freeze([]) }),
});
/**
 * The CLIs, by the program each starts (`claude`): its harness with its details. `principal`: the agent's name before
 * `@<host>`, the harness's id.
 */
export const AGENT_CLIS = Object.freeze(Object.fromEntries(Object.entries(CLI_DETAILS).map(([harness, d]) => {
    const h = harnessOf(harness);
    return [h.cli, Object.freeze({ id: h.cli, bin: h.cli, label: h.label, principal: h.id, ...d })];
})));
export const CLI_IDS = Object.freeze(Object.keys(AGENT_CLIS));
export const ROUTES = ['auto', ...CLI_IDS];
/** The MCP server's name in each CLI's list of servers: its tools show as mcp__commandagi__list_worlds and the like. */
export const MCP_NAME = 'commandagi';

export function cliOf(id) {
    const c = AGENT_CLIS[id];
    if (!c) throw Error(`unknown agent CLI ${id}; one of ${CLI_IDS.join(', ')}`);
    return c;
}
/** This host's name as a principal suffix: letters, digits, dot and dash (pure). */
export const hostSlug = name => String(name ?? '').toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'host';
/** An agent instance's id: its folder's name (a base's is its harness's id). */
export const INSTANCE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** The principal an agent instance acts as on this host: agent:<instance>@<host> (fits grants.mjs PRINCIPAL: ≤ 64 characters). */
export const instancePrincipal = (instance, host) => {
    if (!INSTANCE_ID.test(instance ?? '')) throw Error(`invalid agent instance id ${instance}`);
    return `agent:${instance}@${hostSlug(host)}`.slice(0, 70);
};
/** The principal of a CLI's base instance on this host: agent:claude-code@<host>. */
export const agentPrincipal = (cli, host) => instancePrincipal(cliOf(cli).principal, host);
/** The CLI whose base instance a principal of this host is, or null. */
export function cliOfPrincipal(principal) {
    const m = /^agent:([a-z0-9-]+)@/.exec(principal ?? '');
    return m ? CLI_IDS.find(id => AGENT_CLIS[id].principal === m[1]) ?? null : null;
}
/** The CLI a CLI harness starts (`claude-code` → `claude`), or null for any other harness. */
export const cliOfHarness = harness => CLI_IDS.find(id => AGENT_CLIS[id].principal === harness) ?? null;
/**
 * The model id the CLI takes (`--model`), from an instance's `model`: a catalog id of the harness's provider
 * (`anthropic/claude-opus-5-5`) loses its provider; any other id is the CLI's own and goes as it is (pure).
 */
export function cliModel(cli, model) {
    if (typeof model !== 'string' || !model) return null;
    const routed = apiRouteOf(cli, model);
    if (routed) return routed.model;
    const provider = harnessOf(cliOf(cli).principal)?.provider;
    return provider && model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model;
}
/**
 * China's public holidays, as `YYYY-MM-DD` dates in Beijing time (UTC+8) — the days off the State Council's annual
 * notice names (before 2026-10-24: 2026-11-04's notice for 2026, read from
 * https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm). DeepSeek prices these off-peak all day. The
 * notice's makeup workdays land on weekend dates, which the weekend window already prices off-peak, so only the days
 * off are listed. Each year's list is read from its notice; 2027's is not yet out.
 */
const CHINA_PUBLIC_HOLIDAYS_2026 = Object.freeze([
    '2026-01-01', '2026-01-02', '2026-01-03',                                     // New Year's Day
    '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23', // Spring Festival
    '2026-04-04', '2026-04-05', '2026-04-06',                                     // Qingming
    '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',         // Labour Day
    '2026-06-19', '2026-06-20', '2026-06-21',                                     // Dragon Boat
    '2026-09-25', '2026-09-26', '2026-09-27',                                     // Mid-Autumn
    '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', // National Day
]);
/**
 * DeepSeek's own list prices, USD per million tokens (read 2026-10-24 from
 * https://api-docs.deepseek.com/quick_start/pricing): `deepseek-flash` is DeepSeek-V4.1-Flash-1017, and its other
 * names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are billed at its price. The row is the peak price.
 * `priceTiers.idle` holds the off-peak prices and the windows they apply in: DeepSeek's peak hours are 01:00-04:00 and
 * 06:00-10:00 UTC, Monday to Friday, and a Chinese public holiday (CHINA_PUBLIC_HOLIDAYS_2026, Beijing time) is
 * off-peak all day. A model name may end in `[1m]` for the 1M context (DeepSeek's Claude Code
 * guide); it is the same model at the same prices (routePriceRow strips the suffix to find the row).
 */
export const DEEPSEEK_PRICES = Object.freeze([
    Object.freeze({
        id: 'deepseek-flash', inputUsdPerMtok: 0.30, outputUsdPerMtok: 1.20,
        priceTiers: Object.freeze({
            cachedInput: 0.006,
            idle: Object.freeze([
                // A Chinese public holiday is off-peak all day (the day, in Beijing time, overrides the weekday).
                Object.freeze({ fromHour: 0, toHour: 0, utcOffsetHours: 8, dates: CHINA_PUBLIC_HOLIDAYS_2026, input: 0.15, output: 0.60, cachedInput: 0.003 }),
                // Off-peak on a weekday: before 01:00, 04:00-06:00, and 10:00 to midnight (UTC).
                Object.freeze({ fromHour: 0, toHour: 1, utcOffsetHours: 0, weekdays: Object.freeze([1, 2, 3, 4, 5]), input: 0.15, output: 0.60, cachedInput: 0.003 }),
                Object.freeze({ fromHour: 4, toHour: 6, utcOffsetHours: 0, weekdays: Object.freeze([1, 2, 3, 4, 5]), input: 0.15, output: 0.60, cachedInput: 0.003 }),
                Object.freeze({ fromHour: 10, toHour: 0, utcOffsetHours: 0, weekdays: Object.freeze([1, 2, 3, 4, 5]), input: 0.15, output: 0.60, cachedInput: 0.003 }),
                // Saturday and Sunday are off-peak all day.
                Object.freeze({ fromHour: 0, toHour: 0, utcOffsetHours: 0, weekdays: Object.freeze([0, 6]), input: 0.15, output: 0.60, cachedInput: 0.003 }),
            ]),
        }),
    }),
]);
/**
 * DashScope's own list prices, USD per million tokens (read 2026-10-24 from
 * https://www.alibabacloud.com/help/en/model-studio/model-pricing, the rows of our catalog's DashScope models). The
 * route's base URL serves the key's own region, and Beijing's prices are lower than Singapore's for every row here, so
 * the table holds Singapore's (International) prices — the higher of the two, which keeps a turn's spend an upper
 * bound, never low. On most rows thinking mode is no price dimension (its price equals non-thinking); `qwen-plus`
 * prices thinking mode's answer higher, so its row holds the thinking price (a non-thinking turn then reads high,
 * never low). `qwen3.7-plus` and `qwen-plus` are tiered: a prompt of more than 256K input tokens pays the 256K-1M
 * tier's prices for the whole call.
 * A cache read pays 20% of the input price (Qwen 3.7, GLM, Kimi) or 10% (DeepSeek-V4.1 Flash, in either price window),
 * from https://www.alibabacloud.com/help/en/model-studio/context-cache. A row whose cache rate was not read names its
 * input price as the cache price: a cache read counts as a fresh input token, so spend reads high, never low.
 * `deepseek-v4.1-flash` prices by the hour of the call, as DeepSeek's own table does: 22:00-08:00 UTC+8 is idle.
 * `qwen-plus`, `qwen-max`, `glm-5.2` and `deepseek-v4-pro` are the rows the seeded agents on this route name.
 */
export const DASHSCOPE_PRICES = Object.freeze([
    Object.freeze({ id: 'qwen3.8-max', inputUsdPerMtok: 2, outputUsdPerMtok: 6, priceTiers: Object.freeze({ cachedInput: 2 }) }),
    Object.freeze({ id: 'qwen3.8-flash', inputUsdPerMtok: 0.15, outputUsdPerMtok: 0.47, priceTiers: Object.freeze({ cachedInput: 0.15 }) }),
    Object.freeze({ id: 'qwen3.7-max', inputUsdPerMtok: 2.5, outputUsdPerMtok: 7.5, priceTiers: Object.freeze({ cachedInput: 0.5 }) }),
    Object.freeze({
        id: 'qwen3.7-plus', inputUsdPerMtok: 0.4, outputUsdPerMtok: 1.6,
        priceTiers: Object.freeze({
            cachedInput: 0.08,
            long: Object.freeze({ above: 256000, input: 1.2, cachedInput: 0.24, output: 4.8 }),
        }),
    }),
    Object.freeze({
        id: 'qwen-plus', inputUsdPerMtok: 0.4, outputUsdPerMtok: 4,
        priceTiers: Object.freeze({
            cachedInput: 0.4,
            long: Object.freeze({ above: 256000, input: 1.2, cachedInput: 1.2, output: 12 }),
        }),
    }),
    Object.freeze({ id: 'qwen-max', inputUsdPerMtok: 1.6, outputUsdPerMtok: 6.4, priceTiers: Object.freeze({ cachedInput: 1.6 }) }),
    Object.freeze({ id: 'glm-5.2', inputUsdPerMtok: 1.4, outputUsdPerMtok: 4.4, priceTiers: Object.freeze({ cachedInput: 0.28 }) }),
    Object.freeze({ id: 'glm-5.3', inputUsdPerMtok: 1.4, outputUsdPerMtok: 4.4, priceTiers: Object.freeze({ cachedInput: 0.28 }) }),
    Object.freeze({ id: 'kimi-k3', inputUsdPerMtok: 3, outputUsdPerMtok: 15, priceTiers: Object.freeze({ cachedInput: 0.6 }) }),
    Object.freeze({ id: 'deepseek-v4-pro', inputUsdPerMtok: 2.4, outputUsdPerMtok: 4.8, priceTiers: Object.freeze({ cachedInput: 2.4 }) }),
    Object.freeze({
        id: 'deepseek-v4.1-flash', inputUsdPerMtok: 0.3, outputUsdPerMtok: 1.2,
        priceTiers: Object.freeze({
            cachedInput: 0.03,
            idle: Object.freeze({ fromHour: 22, toHour: 8, utcOffsetHours: 8, input: 0.15, output: 0.6, cachedInput: 0.015 }),
        }),
    }),
]);
/**
 * API ROUTES (docs/agent-clis.md § an agent on another provider's model). An instance whose `model` is
 * `<route>/<the route's own model id>` (`openrouter/deepseek/deepseek-v4.1-flash-1017`, `deepseek/deepseek-flash`)
 * runs its CLI against that provider's endpoint instead of the CLI's sign-in: Claude Code on the provider's
 * Anthropic-compatible Messages endpoint (`ANTHROPIC_BASE_URL`), Codex on its OpenAI Responses endpoint (a
 * `model_providers` entry). The key is a field of one of the person's service accounts (`need`, docs/services.md),
 * passed only in the child's environment. `prices`: the route's per-token prices, which price each turn — a URL of its
 * public model list, or a table of catalog rows read from the provider's own pricing page; null: the turn's cost is
 * unknown. `usage`: what the provider says the key itself has spent (`GET /agents/usage` reads it, with the key as its
 * bearer): its URL, and the pure reading of the provider's own answer (null: the provider answers no such call, so the
 * host's own priced calls are the only reading).
 */
export const API_ROUTES = Object.freeze({
    openrouter: Object.freeze({
        id: 'openrouter', label: 'OpenRouter', need: 'openrouter.API_KEY', anthropic: 'https://openrouter.ai/api', responses: 'https://openrouter.ai/api/v1', prices: 'https://openrouter.ai/api/v1/models',
        // `GET /api/v1/key` is the key's own invoice in USD (`usage`); `limit` is the credit limit set on it, if any.
        usage: Object.freeze({
            url: 'https://openrouter.ai/api/v1/key',
            read: j => {
                const d = j?.data;
                if (!d || typeof d.usage !== 'number') return null;
                return {
                    usedUsd: d.usage,
                    ...(typeof d.limit === 'number' ? { limitUsd: d.limit } : {}),
                    ...(typeof d.limit_remaining === 'number' ? { remainingUsd: d.limit_remaining } : {}),
                    ...(typeof d.usage_monthly === 'number' ? { monthUsd: d.usage_monthly } : {}),
                };
            },
        }),
    }),
    // DeepInfra serves an Anthropic-compatible Messages API at /anthropic (its OpenAI-compatible one is /v1/openai)
    // and lists every model's per-token prices in its public model list (`metadata.pricing`, USD per million tokens).
    deepinfra: Object.freeze({ id: 'deepinfra', label: 'DeepInfra', need: 'deepinfra.API_KEY', anthropic: 'https://api.deepinfra.com/anthropic', responses: null, prices: 'https://api.deepinfra.com/v1/openai/models' }),
    // DeepSeek's own API: an Anthropic-compatible endpoint and an OpenAI one, and no public price list to read, so its
    // prices are the sourced table above. Codex has no route here: it speaks OpenAI Responses only. Its API gives the
    // prepaid balance, not a spend figure (`GET /user/balance`, read 2026-10-24 from its API reference).
    deepseek: Object.freeze({
        id: 'deepseek', label: 'DeepSeek', need: 'deepseek.API_KEY', anthropic: 'https://api.deepseek.com/anthropic', responses: null, prices: DEEPSEEK_PRICES,
        usage: Object.freeze({
            url: 'https://api.deepseek.com/user/balance',
            read: j => {
                if (!j || !Array.isArray(j.balance_infos)) return null;
                const balances = j.balance_infos.filter(b => b?.currency).map(b => ({ currency: b.currency, total: Number(b.total_balance) }));
                if (!balances.length || balances.some(b => !Number.isFinite(b.total))) return null;
                return { available: j.is_available !== false, balances };
            },
        }),
    }),
    // DashScope (Alibaba Cloud Model Studio) serves Qwen on an Anthropic-compatible Messages endpoint at /apps/anthropic
    // (its OpenAI-compatible one is chat completions, not the Responses wire Codex speaks), so Claude Code alone runs
    // here. It publishes no price list on an endpoint, so its prices are the sourced table above: the higher of its
    // two regions' list prices, tiered by context length.
    dashscope: Object.freeze({ id: 'dashscope', label: 'DashScope', need: 'dashscope.API_KEY', anthropic: 'https://dashscope.aliyuncs.com/apps/anthropic', responses: null, prices: DASHSCOPE_PRICES }),
});
/** The environment name the routed key is in, for the CLI that reads it by name (Codex `env_key`). */
export const ROUTE_KEY_ENV = 'COMMANDAGI_ROUTE_KEY';
/**
 * The route of an instance's `model` on a CLI (pure): { route, model (the route's own id), need, base, wire }, or null
 * when the model is the CLI's own provider's or names no route. A route with no endpoint the CLI speaks is an error.
 */
export function apiRouteOf(cli, model) {
    if (typeof model !== 'string') return null;
    const i = model.indexOf('/');
    const r = i > 0 ? API_ROUTES[model.slice(0, i)] : null;
    if (!r || !model.slice(i + 1)) return null;
    const c = cliOf(cli);
    // Owner, 2026-10-24: OpenAI and Anthropic discount their CLIs' sign-ins heavily, so their models run only there.
    if (cli === 'codex') throw Error(`${c.label} runs only on a CLI sign-in, never on ${r.label}'s API: OpenAI discounts its CLI's usage, and a route serves other providers' models (${model})`);
    const rest = model.slice(i + 1);
    if (/^(openai|anthropic)\//.test(rest) || /(^|\/)(gpt-|claude-)/.test(rest)) throw Error(`${r.label} is for other providers' models: an OpenAI or Anthropic model (${model}, open-weight ones such as gpt-oss too) runs only on a CLI sign-in, because they discount their CLIs' usage`);
    const wire = cli === 'claude' ? 'anthropic' : cli === 'codex' ? 'responses' : null;
    const base = wire ? r[wire] : null;
    if (!base) throw Error(`${r.label} serves no endpoint ${c.label} speaks${wire ? ` (${wire === 'anthropic' ? 'Anthropic Messages' : 'OpenAI Responses'})` : ''}: ${model}`);
    return { route: r.id, model: model.slice(i + 1), need: r.need, base, wire };
}
/**
 * What moves a CLI to a route for one run (pure): `env` for the child, `args` to add (Codex's provider table, which
 * names the key's variable, never the key), and `key` — the name of the variable the key goes in (`var`) and the
 * field it is held as (`need`, a service's field: `openrouter.API_KEY`). The key is not in here: the caller puts it in
 * that one variable of the child's environment, so a launch a person's own shell runs (`commandagi agents launch`) can
 * fill it in without it ever reaching a command line or a file. The host adds the account it comes from
 * (`agents.routeAccounts`, docs/agent-clis.md § an agent on an API route). `home`: the instance's own CLI home, so no sign-in's credentials and none of
 * the person's CLI config go with a routed turn. Claude Code's background and sub-agent calls go to the same model:
 * the route serves no Anthropic model ids.
 */
export function routeLaunch(cli, route, { home }) {
    if (cli === 'claude') {
        const m = route.model;
        return { args: [], env: { CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: route.base, ANTHROPIC_API_KEY: '', ANTHROPIC_MODEL: m, ANTHROPIC_DEFAULT_OPUS_MODEL: m, ANTHROPIC_DEFAULT_SONNET_MODEL: m, ANTHROPIC_DEFAULT_HAIKU_MODEL: m, CLAUDE_CODE_SUBAGENT_MODEL: m, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, key: { var: 'ANTHROPIC_AUTH_TOKEN', need: route.need } };
    }
    if (cli === 'codex') {
        const id = `commandagi-${route.route}`;
        return { args: ['-c', `model_provider=${tomlString(id)}`, '-c', `model_providers.${id}=${tomlTable({ name: id, base_url: route.base, env_key: ROUTE_KEY_ENV, wire_api: 'responses' })}`], env: { CODEX_HOME: home }, key: { var: ROUTE_KEY_ENV, need: route.need } };
    }
    throw Error(`${cliOf(cli).label} takes no API route`);
}
/**
 * `agents.routeAccounts` with one instance's account set to `account` (a user-level setting, `{ "<instance>":
 * "openrouter/work" }`), or without its entry when the account is null (the instance bills the first account of the
 * route's service that holds its key). The key is this computer's, so it is a setting and not a field of `agent.tsx`.
 */
export function withRouteAccount(accounts, instance, account) {
    const { [instance]: _gone, ...rest } = accounts ?? {};
    return account ? { ...rest, [instance]: account } : rest;
}
/**
 * `agents.routeBudgets` with one instance's daily bound set to `usd` (a user-level setting, `{ "<instance>": <USD a
 * day> }`), or without its entry when the bound is null (no bound: its route's key alone bounds it).
 */
export function withRouteBudget(budgets, instance, usd) {
    const { [instance]: _gone, ...rest } = budgets ?? {};
    return typeof usd === 'number' && usd > 0 ? { ...rest, [instance]: usd } : rest;
}

/** OpenRouter's `utc_days` names as the catalog's weekday numbers (0 = Sunday). */
const DAY_OF_WEEK = Object.freeze({ sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 });
/** An OpenRouter window bound in hundredths of an hour (`utc_start` 100 is 01:00) as hours; missing, midnight. */
const hourOf = v => (v === undefined || v === null || !Number.isFinite(Number(v)) ? 0 : Number(v) / 100);

/**
 * A route's price row for one model, in the catalog's shape (USD per million tokens), or null when the route does not
 * price it. `list` is one of the three shapes a route's prices come in:
 *   - a public model list whose prices are USD per token (OpenRouter `GET /api/v1/models`: `pricing.prompt`,
 *     `pricing.completion`, `pricing.input_cache_read`);
 *   - a public model list whose prices are USD per million tokens (DeepInfra `GET /v1/openai/models`:
 *     `metadata.pricing.input_tokens`, `output_tokens`, `cache_read_tokens`);
 *   - a table of catalog rows (a provider that publishes no list, `DEEPSEEK_PRICES` and `DASHSCOPE_PRICES`).
 * A model name's trailing `[...]` (DeepSeek's `deepseek-flash[1m]`, the 1M context) is the same model: the row is
 * found without it. An OpenRouter row also carries `pricing.overrides`: a prompt at or over `min_prompt_tokens` pays
 * a long-context tier (`priceTiers.long`), and a named day and hour range (`utc_days`, `utc_start`/`utc_end`) pays the
 * window's own prices (`priceTiers.idle`) — its peak hours and its off-peak ones alike.
 */
export function routePriceRow(list, route, model) {
    const bare = String(model ?? '').replace(/\[[^\]]*\]$/, '');
    // A table of catalog rows (the provider's own prices, read from its pricing page).
    if (Array.isArray(list) && list.some(r => r && Number.isFinite(r.inputUsdPerMtok))) {
        const row = list.find(r => r?.id === bare || r?.id === model);
        return row ? { ...row, id: `${route}/${bare}` } : null;
    }
    const rows = Array.isArray(list) ? list : list?.data ?? [];
    const m = rows.find(x => x?.id === model) ?? rows.find(x => x?.id === bare);
    // A price without the float's tail: per million tokens to a billionth of a dollar.
    const price = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 1e15) / 1e9);
    const mtok = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 1e9) / 1e9);
    const row = (input, output, cached) => (input === null || output === null ? null : { id: `${route}/${model}`, inputUsdPerMtok: input, outputUsdPerMtok: output, priceTiers: cached === null ? null : { cachedInput: cached } });
    const p = m?.pricing;
    if (p) {
        const input = price(p.prompt), output = price(p.completion), cached = price(p.input_cache_read);
        if (input === null || output === null) return null;
        const over = (Array.isArray(p.overrides) ? p.overrides : []).filter(o => o && typeof o === 'object' && price(o.prompt) !== null && price(o.completion) !== null);
        // A prompt-length tier: OpenRouter's minimum is the first prompt tokens that pay it, and `above` is the last
        // one that does not.
        const long = over.filter(o => o.min_prompt_tokens !== undefined && o.min_prompt_tokens !== null && Number.isFinite(Number(o.min_prompt_tokens)))
            .map(o => ({ above: Number(o.min_prompt_tokens) - 1, input: price(o.prompt), output: price(o.completion), cachedInput: price(o.input_cache_read) }))
            .sort((a, b) => a.above - b.above);
        // A day and hour range on the UTC clock: `utc_start` and `utc_end` in hundredths of an hour (100 is 01:00),
        // missing, the whole day; `utc_days`, every day.
        const windows = over.filter(o => o.min_prompt_tokens === undefined || o.min_prompt_tokens === null).map(o => {
            const days = Array.isArray(o.utc_days) && o.utc_days.length ? o.utc_days.map(d => DAY_OF_WEEK[String(d).toLowerCase()]).filter(n => n !== undefined) : null;
            return {
                days, fromHour: Math.floor(hourOf(o.utc_start)), toHour: Math.ceil(hourOf(o.utc_end)), utcOffsetHours: 0,
                ...(days ? { weekdays: days } : {}),
                input: price(o.prompt), output: price(o.completion), cachedInput: price(o.input_cache_read),
            };
        }).filter(w => w.days === null || w.days.length); // a day name this host does not know leaves no window at all
        // The catalog's row holds the prices of its busiest moment and every cheaper window as an idle one, so a call
        // settled in that window pays less and no call pays less than the provider charges.
        const own = { input, output, cachedInput: cached };
        const covers = (a, b) => a.input >= b.input && a.output >= b.output && (a.cachedInput ?? 0) >= (b.cachedInput ?? 0);
        const sets = [own, ...windows];
        const busy = sets.every(s => covers(own, s)) ? own : windows.find(w => sets.every(s => covers(w, s))) ?? null;
        const top = busy ?? { input: Math.max(...sets.map(s => s.input)), output: Math.max(...sets.map(s => s.output)), cachedInput: sets.some(s => s.cachedInput !== null) ? Math.max(...sets.map(s => s.cachedInput ?? 0)) : null };
        const same = (a, b) => a.input === b.input && a.output === b.output && (a.cachedInput ?? null) === (b.cachedInput ?? null);
        // A window the row's own prices already give is no idle window; a set of prices no one of them covers leaves
        // the row at the highest of each (an upper bound) rather than a mix the catalog cannot hold.
        const idle = busy ? windows.filter(w => !same(w, top)).map(({ days: _days, ...w }) => w) : [];
        const tiers = { ...(top.cachedInput !== null ? { cachedInput: top.cachedInput } : {}), ...(long.length ? { long } : {}), ...(idle.length ? { idle } : {}) };
        return { id: `${route}/${model}`, inputUsdPerMtok: top.input, outputUsdPerMtok: top.output, priceTiers: Object.keys(tiers).length ? tiers : null };
    }
    const d = m?.metadata?.pricing;
    if (d) return row(mtok(d.input_tokens), mtok(d.output_tokens), d.cache_read_tokens === undefined ? null : mtok(d.cache_read_tokens));
    return null;
}

/**
 * The reasoning effort the CLI takes, from an instance's `effort` (`medium`), or null when it names none. An effort the
 * CLI does not take is an error: the agent would run at an effort its file does not say (pure).
 */
export function cliEffort(cli, effort) {
    if (effort === undefined || effort === null) return null;
    const c = cliOf(cli);
    if (!c.efforts.includes(effort)) throw Error(c.efforts.length ? `${c.label} takes the effort ${c.efforts.join(', ')}, not ${JSON.stringify(effort)}` : `${c.label} takes no reasoning effort; its agent names ${JSON.stringify(effort)}`);
    return effort;
}

// ── named sign-ins ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A sign-in's name on a host and in the account (owner, 2026-10-23): its CLI's word and the account's email in lower
 * case, `<cli>-<email>` (claude-jacob@example.com, codex-jacob@example.com: one name per account), or a word
 * (claude-max-personal). Never a secret, never a `/`: it is a folder's name and an object key as it is. The email part
 * is at most 254 characters (an email's limit). The CLI's word must be the sign-in's own CLI (signInNameProblem).
 */
const SIGN_IN_WORD = /^[a-z0-9][a-z0-9-]{0,47}$/;
const EMAIL = /^(?=.{3,254}$)[a-z0-9][a-z0-9._+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
// The CLI's word may hold a dash (cursor-agent): greedily, so `cursor-agent-jacob@example.com` is cursor-agent's.
const SIGN_IN_ACCOUNT = /^([a-z][a-z0-9-]*)-(.+@.+)$/;
/** The CLI word and the account's email of a name `<cli>-<email>`, or null. */
export function signInAccount(name) {
    const m = typeof name === 'string' ? SIGN_IN_ACCOUNT.exec(name) : null;
    return m && EMAIL.test(m[2]) ? { cli: m[1], email: m[2] } : null;
}
export const SIGN_IN_NAME = Object.freeze({ test: name => typeof name === 'string' && (SIGN_IN_WORD.test(name) || signInAccount(name) !== null) });
export const SIGN_IN_NAME_RULE = 'a sign-in\'s name is its CLI\'s word and the account\'s email in lower case (claude-jacob@example.com, codex-jacob@example.com) or a word of lower-case letters, digits and dashes (claude-max-personal)';
/** Why a name is not a sign-in of this CLI (null: it is): not a name, or an account name with another CLI's word. */
export function signInNameProblem(cli, name) {
    if (!SIGN_IN_NAME.test(name)) return `${SIGN_IN_NAME_RULE}, not ${JSON.stringify(name)}`;
    const a = signInAccount(name);
    if (a && a.cli !== cliOf(cli).id) return `a ${cliOf(cli).label} sign-in named by its account is ${cliOf(cli).id}-${a.email}, not ${name}`;
    return null;
}
/** What a person typed as a sign-in's name, as the name: one with an email is lower-cased; a word stays as it is. */
export const signInName = typed => (typeof typed === 'string' && typed.includes('@') ? typed.trim().toLowerCase() : typed);
/**
 * The environment that moves a CLI's home to a sign-in's folder (pure): Claude Code `CLAUDE_CONFIG_DIR` and Codex
 * `CODEX_HOME` (each documented for several accounts on one computer), Gemini CLI a `HOME` of its own (it keeps its
 * sign-in in `~/.gemini/`; its docs name no variable of its own), Qwen Code `QWEN_HOME`, Cursor a `HOME` and an `XDG_CONFIG_HOME` inside it
 * (its credential is `$XDG_CONFIG_HOME/cursor/auth.json`, its config `$HOME/.cursor`; neither variable is the CLI's own,
 * and both move, so an `XDG_CONFIG_HOME` in the person's environment cannot leave the credential behind).
 */
export function signInEnv(cli, dir) {
    cliOf(cli);
    if (typeof dir !== 'string' || !dir) throw Error('a sign-in is a folder');
    return cli === 'claude' ? { CLAUDE_CONFIG_DIR: dir } : cli === 'codex' ? { CODEX_HOME: dir } : cli === 'cursor-agent' ? { HOME: dir, XDG_CONFIG_HOME: `${dir}/.config` } : cli === 'qwen' ? { QWEN_HOME: dir } : { HOME: dir };
}
/**
 * Whether a value holds a credential: a non-empty string under a key that names one (a token, a key, a secret).
 * Any other value (a plan, a scope, a rate-limit tier) is not a credential. Two Claude sign-ins kept a file whose
 * tokens the CLI had emptied and whose plan, scopes and tier had not, so the file passed for a whole credential: it
 * was restored from the token history over itself at every check (2026-10-26), and the sign-in read as signed in
 * while no token was there.
 */
const CREDENTIAL_KEY = /token|key|secret|password/i;
function hasCredentialValue(value) {
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([k, x]) =>
        x && typeof x === 'object' ? hasCredentialValue(x) : typeof x === 'string' && x.length > 0 && CREDENTIAL_KEY.test(k));
}
/**
 * Check the credential files of a sign-in before they go to the account or over this computer's own copy: every one it
 * carries holds bytes, one of them holds a credential value, and (with `complete`, for the account) the CLI's every
 * credential file is there. A sign-in that fails is never written, so a turn that found its CLI's file empty leaves the
 * account's working copy alone. Pure but for the label in its message.
 */
export function validateSignInState(cli, files, { complete = true } = {}) {
    const c = cliOf(cli);
    let credential = false;
    for (const rel of c.stateFiles) {
        const b64 = files?.[rel];
        if (typeof b64 !== 'string') {
            if (complete) throw Error(`${c.label} sign-in is missing ${rel}`);
            continue;
        }
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw Error(`${c.label} sign-in ${rel} is not base64`);
        const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
        if (!bytes.length) throw Error(`${c.label} sign-in ${rel} is empty`);
        if (rel.endsWith('.json')) {
            let parsed;
            try { parsed = JSON.parse(new TextDecoder().decode(bytes)); }
            catch { throw Error(`${c.label} sign-in ${rel} is not valid JSON`); }
            if (!parsed || typeof parsed !== 'object') throw Error(`${c.label} sign-in ${rel} is not a JSON object`);
            credential ||= hasCredentialValue(parsed);
        }
        else credential = true;
    }
    // A set whose JSON files are there but hold no token is an emptied sign-in, not a credential: the CLI left its
    // plan, scopes and tier behind.
    if (!credential) throw Error(`${c.label} sign-in holds no credential value: its token is empty`);
}
/**
 * Why a set of a CLI's credential files is not a sign-in → the reason, or null when it is one. A set is a sign-in when
 * it holds at least one of the CLI's files and `validateSignInState` accepts it: a set read while the CLI was rewriting
 * its file looks like this, so it must never reach the account nor replace the copy this computer turns with.
 */
export function signInStateProblem(cli, files) {
    const c = cliOf(cli);
    if (!Object.keys(files ?? {}).length) return `${c.label} keeps its sign-in in ${c.stateFiles.join(', ')}, and none of them holds anything`;
    const unknown = Object.keys(files ?? {}).find(rel => !c.stateFiles.includes(rel));
    if (unknown) return `${c.label} keeps its sign-in in ${c.stateFiles.join(', ')}, not ${unknown}`;
    try { validateSignInState(cli, files, { complete: false }); return null; }
    catch (e) { return e.message; }
}
/**
 * A credential's clock and refresh tokens, read from its files (path → base64; any key that names an expiry as a time,
 * any key that names a refresh token). An expiry that is not there is 0.
 */
export function credentialClock(files) {
    let expires = 0;
    const refresh = new Set();
    const visit = v => {
        if (!v || typeof v !== 'object') return;
        for (const [k, x] of Object.entries(v)) {
            if (x && typeof x === 'object') visit(x);
            else if (/refresh.?token/i.test(k) && typeof x === 'string' && x) refresh.add(x);
            else if (/(expires?_?at|expiry_?date|expiry|expiration)/i.test(k)) {
                const ms = typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(x);
                if (Number.isFinite(ms)) expires = Math.max(expires, ms);
            }
        }
    };
    for (const b64 of Object.values(files ?? {})) {
        try { visit(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))))); } catch { }
    }
    return { expires, refresh };
}
/**
 * Whether credential `a` is newer than `b` (the one rule of a host's restore and the account's store): a later expiry,
 * or a refresh token `b` does not have at no earlier expiry. An expiry that is not there never makes a credential newer
 * (a Codex file has none), so such a copy never wins over another by its clock.
 */
export function isNewerCredential(a, b) {
    const l = credentialClock(a), r = credentialClock(b);
    if (!l.expires) return false;
    if (l.expires > r.expires) return true;
    return l.expires === r.expires && [...l.refresh].some(t => !r.refresh.has(t));
}
/**
 * What kind of sign-in a CLI's status says it has (pure): `api-key` (an API key, Vertex AI or a cloud provider: usage
 * billed to an organisation), `team` (a Team, Business or Enterprise seat), `consumer` (a person's own plan), or null
 * (it did not say). The routing treats null as consumer.
 */
export function signInKind({ signedIn, method, plan, provider } = {}) {
    if (signedIn !== true) return null;
    if (provider || method === 'api-key' || method === 'vertex-ai') return 'api-key';
    if (/^(team|business|enterprise|edu)/i.test(plan ?? '')) return 'team';
    if (method === 'subscription' || method === 'google-account' || method === 'qwen-oauth') return 'consumer';
    return null;
}

// ── sign-in ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a CLI's own words say its sign-in's session has expired and could not be refreshed (pure): what Claude Code
 * prints when its refresh token was already spent, and the providers' equivalents. A credential file it then empties is
 * the same fact, seen on disk.
 */
export const expiredSession = text => /oauth session expired|could not be refreshed|refresh token (?:is |was )?(?:invalid|expired|revoked|already used)|invalid_grant|please run \/login/i.test(String(text ?? ''));

/**
 * Whether a CLI is signed in, from what its status command printed (or, for Gemini, which sign-in files exist and
 * whether an API key is in the environment, by name only): { signedIn: true | false | null, method?, plan? }.
 * null: the output did not tell. Never more than the CLI said. The function does not keep an email address it prints.
 */
export function parseSignIn(cli, { code = null, stdout = '', stderr = '', files = [], env = {} } = {}) {
    const out = `${stdout}\n${stderr}`;
    if (cli === 'claude') {
        let j = null;
        try { j = JSON.parse(stdout); } catch { /* the text form */ }
        if (j && typeof j.loggedIn === 'boolean') {
            const method = j.authMethod === 'claude.ai' ? 'subscription' : /api[_-]?key|console/i.test(j.authMethod ?? '') ? 'api-key' : typeof j.authMethod === 'string' ? j.authMethod : null;
            return { signedIn: j.loggedIn, ...(j.loggedIn && method ? { method } : {}), ...(j.loggedIn && typeof j.subscriptionType === 'string' ? { plan: j.subscriptionType } : {}), ...(j.loggedIn && typeof j.apiProvider === 'string' && j.apiProvider !== 'firstParty' ? { provider: j.apiProvider } : {}) };
        }
        if (/not logged in|logged out/i.test(out)) return { signedIn: false };
        if (/logged in/i.test(out)) return { signedIn: true };
        return { signedIn: null };
    }
    if (cli === 'codex') {
        if (/not logged in/i.test(out)) return { signedIn: false };
        const m = /logged in using (?:an? )?(chatgpt|api key)/i.exec(out);
        if (m) return { signedIn: true, method: /chatgpt/i.test(m[1]) ? 'subscription' : 'api-key' };
        if (/logged in/i.test(out)) return { signedIn: true };
        return { signedIn: code === 0 ? null : false };
    }
    if (cli === 'gemini') {
        if (files.length) return { signedIn: true, method: 'google-account' };
        if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return { signedIn: true, method: 'api-key' };
        if (env.GOOGLE_GENAI_USE_VERTEXAI) return { signedIn: null, method: 'vertex-ai' };
        return { signedIn: false };
    }
    if (cli === 'cursor-agent') {
        let j = null;
        try { j = JSON.parse(stdout); } catch { /* not its JSON */ }
        if (j && typeof j.isAuthenticated === 'boolean') {
            // `partially-authenticated`: an access token without its refresh token, which a turn cannot renew.
            if (!j.isAuthenticated) return { signedIn: false };
            return j.userInfo?.teamId ? { signedIn: true, method: 'subscription', plan: 'team' } : { signedIn: true, method: 'subscription' };
        }
        if (/not logged in|unauthenticated/i.test(out)) return { signedIn: false };
        return { signedIn: null };
    }
    if (cli === 'qwen') {
        if (files.length) return { signedIn: true, method: 'qwen-oauth' };
        if (cliOf('qwen').keyNames.some(k => env[k])) return { signedIn: true, method: 'api-key' };
        return { signedIn: false };
    }
    throw Error(`unknown agent CLI ${cli}`);
}

/**
 * The provider's own words that say it refuses this sign-in's account, in what the CLI said (pure): → { why } with the
 * line it said, or null. Only what a provider is documented to say is matched, because a false match takes a working
 * sign-in out of the routing. Gemini CLI's sign-in files exist for a personal Google account that Google refuses, so
 * detection reads it as signed in and only a turn says the words. A provider listed here said such words; another
 * provider's refusal costs one turn per attempt until its words are added.
 */
const PROVIDER_REFUSALS = Object.freeze({
    gemini: Object.freeze([
        /no longer supported for Gemini Code Assist/i,
        /Gemini Code Assist for individuals/i,
        /Login with Google is (?:no longer|not) supported/i,
        /personal Google accounts? (?:are|is) (?:no longer|not) supported/i,
    ]),
});
export function providerRefusal(cli, text) {
    const said = String(text ?? '');
    if (!said.trim()) return null;
    for (const re of PROVIDER_REFUSALS[cliOf(cli).id] ?? []) {
        const line = said.split('\n').map(l => l.trim()).find(l => re.test(l));
        if (line) return { why: line.slice(0, 300) };
    }
    return null;
}

/**
 * Whether a refusal still stands against a sign-in (pure): until its own credential files are written again, which is
 * a person signing in anew. `credentialAt`: when those files were last written (ms), or null when none is there.
 */
export const refusalLive = (refusal, credentialAt = null) => !!refusal && (credentialAt === null || Date.parse(refusal.at) >= credentialAt);

/**
 * Whether a sign-in just made works, from the CLI's own answer after its login exits (pure): its status command's
 * output, or, for a CLI with none, its exit from the `probe` call. → { signedIn: true, method?, plan? } or
 * { signedIn: false, refusal } — `refusal` is what the CLI itself said (its error or its status), clipped. A login that
 * exits 0 is not a sign-in: only this answer is.
 */
export function verifySignIn(cli, { code = null, stdout = '', stderr = '' } = {}, name = null, { accountEmail = null } = {}) {
    const c = cliOf(cli);
    const said = [stderr, stdout].map(x => String(x ?? '').trim()).filter(Boolean).join('\n').slice(0, 2000);
    if (c.status) {
        const s = parseSignIn(cli, { code, stdout, stderr });
        if (s.signedIn !== true) return { signedIn: false, refusal: said || `${c.label} did not say that it is signed in` };
        // A sign-in named by its account (`<cli>-<email>`) is that account: a browser signed in to another account is
        // caught here: by the account its status names (Claude Code's), else by the one its credential names (Codex's
        // `auth.json` id token: its status names none).
        const email = statusEmail(cli, stdout) ?? accountEmail, want = signInAccount(name)?.email;
        if (want && email && email !== want) return { signedIn: false, refusal: `${c.label} is signed in as ${email}, not ${want}: sign in again with ${want} in the browser, or name the sign-in ${c.id}-${email}` };
        return s;
    }
    // A probe's own answer: Qwen Code says a failed headless call in its JSON (`is_error: true` and `error.message`), and
    // its exit says nothing: 0 in 0.26.1, 1 in 0.26.4.
    const probeError = probeFailure(stdout);
    if (probeError) return { signedIn: false, refusal: probeError };
    return code === 0 ? { signedIn: true } : { signedIn: false, refusal: said || `${c.label} exited ${code ?? 'without a code'}` };
}

/** The failure a CLI's probe reported in its own JSON output (an array of events, or one a line), or null (pure). */
function probeFailure(stdout) {
    const j = (() => { try { return JSON.parse(String(stdout ?? '').trim()); } catch { return null; } })();
    const events = Array.isArray(j) ? j : j ? [j] : String(stdout ?? '').split('\n').flatMap(l => { try { const x = JSON.parse(l); return Array.isArray(x) ? x : [x]; } catch { return []; } });
    const bad = events.find(e => e && typeof e === 'object' && (e.is_error === true || (e.subtype && /^(error|failure)/.test(e.subtype))));
    if (!bad) return null;
    const said = bad.error?.message ?? bad.result ?? bad.message ?? bad.subtype;
    return typeof said === 'string' && said.trim() ? said.trim().slice(0, 2000) : 'it reported an error';
}

/**
 * The account's email in a Codex sign-in's `auth.json`, lower-cased, or null (pure): its id token's `email` claim, else
 * its profile claim's (`https://api.openai.com/profile`), as Codex itself reads them. The token is not verified here:
 * the CLI's own status has already said it is signed in; this only names whose account it is.
 */
export function codexAuthEmail(text) {
    try {
        const jwt = JSON.parse(text)?.tokens?.id_token;
        const part = typeof jwt === 'string' ? jwt.split('.')[1] : null;
        if (!part) return null;
        const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
        const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
        const e = claims?.email ?? claims?.['https://api.openai.com/profile']?.email;
        return typeof e === 'string' && e.trim() ? e.trim().toLowerCase() : null;
    }
    catch { return null; }
}

/**
 * The account's email a CLI's status names, lower-cased, or null (Claude Code's JSON `email`, Cursor's
 * `userInfo.email`; the others name none).
 */
function statusEmail(cli, stdout) {
    if (cli !== 'claude' && cli !== 'cursor-agent') return null;
    try {
        const j = JSON.parse(stdout);
        const e = cli === 'claude' ? j?.email : j?.userInfo?.email;
        return typeof e === 'string' && e ? e.trim().toLowerCase() : null;
    } catch { return null; }
}

/**
 * The browser a CLI's login opens (`agents.signInBrowser`, or `--browser` for one sign-in): a name of a common browser,
 * or a program's name or path. → the programs to look for on this computer, in order (pure). macOS opens an
 * application by its name (`open -a`), so there the list is the application's name.
 */
const BROWSERS = Object.freeze({
    chrome: { linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'], darwin: ['Google Chrome'], win32: ['chrome'] },
    chromium: { linux: ['chromium', 'chromium-browser'], darwin: ['Chromium'], win32: ['chromium'] },
    firefox: { linux: ['firefox'], darwin: ['Firefox'], win32: ['firefox'] },
    edge: { linux: ['microsoft-edge', 'microsoft-edge-stable'], darwin: ['Microsoft Edge'], win32: ['msedge'] },
    brave: { linux: ['brave-browser', 'brave'], darwin: ['Brave Browser'], win32: ['brave'] },
    safari: { darwin: ['Safari'] },
});
export const SIGN_IN_BROWSER = /^[A-Za-z0-9][A-Za-z0-9 ._\/:+-]{0,199}$/;
export function browserCandidates(name, platform) {
    if (!SIGN_IN_BROWSER.test(name ?? '')) throw Error(`a browser is a name (chrome, firefox, edge, brave, chromium, safari) or a program's name or path, not ${JSON.stringify(name)}`);
    const known = BROWSERS[name.toLowerCase()];
    if (known) return known[platform] ?? known.linux ?? [];
    return [name];
}

// ── what a CLI may do with its own tools ─────────────────────────────────────────────────────────────────────────

/** The sandbox of an agent's scripts (`agents.sandbox`): the CLI's own (os), or none (off). */
export const SANDBOXES = Object.freeze(['os', 'off']);
/**
 * What a CLI's own tools (its shell, its file edits: the agent's scripts) may do in the project, from the grants its
 * principal holds and the sandbox (`agents.sandbox`, or `--no-sandbox` for one thread): `read` (no files grant on the
 * whole project: it reads and answers; CommandAGI tools still act under their own grants), `edit` (a files grant on
 * the project's `.`: it edits files there, its shell in the CLI's own sandbox), `full` (that grant and the sandbox
 * `off`: the CLI's own approvals and sandbox off, as jterm's sidebar runs them). The agent's loop has no sandbox: it
 * reads and writes the thread's files. Pure.
 */
export function permissionMode({ projectFiles = false, sandbox = 'os' } = {}) {
    if (!SANDBOXES.includes(sandbox)) throw Error(`the sandbox is ${SANDBOXES.join(' or ')}, not ${sandbox}`);
    if (!projectFiles) return 'read';
    return sandbox === 'off' ? 'full' : 'edit';
}
/**
 * What a member's own shell may run in edit mode, besides CommandAGI's tools: the tests AGENTS.md asks of it (the test
 * files it changed and the ones they reach) and the repository's own check. A CLI allows a command by the prefix of a
 * permission rule, so each entry is a prefix. A member that cannot run these cannot verify its work, and its other way
 * to run them is the sandbox off, which allows every command: this list is the narrower act.
 */
export const EDIT_COMMANDS = Object.freeze(['node --test', 'node scripts/release/test-select.mjs', 'pnpm workbench:check']);
/** The `Bash(<prefix>:*)` rules that allow `commands` (Claude Code's shape; a rule is a tool and a command prefix). */
export const bashRules = (commands = EDIT_COMMANDS) => commands.map(c => `Bash(${c}:*)`);
const PERMISSION_FLAGS = {
    claude: { read: ['--permission-mode', 'default'], edit: ['--permission-mode', 'acceptEdits'], full: ['--dangerously-skip-permissions'] },
    codex: { read: ['-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"'], edit: ['-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"'], full: ['--dangerously-bypass-approvals-and-sandbox'] },
    gemini: { read: ['--approval-mode', 'default'], edit: ['--approval-mode', 'auto_edit'], full: ['--yolo'] },
    qwen: { read: ['--approval-mode', 'default'], edit: ['--approval-mode', 'auto-edit'], full: ['--yolo'] },
    // Cursor's plan mode is read-only; `--force` runs the tools it was given, in the CLI's own sandbox unless the
    // sandbox is off for this thread.
    'cursor-agent': { read: ['--mode', 'plan'], edit: ['--force'], full: ['--force', '--sandbox', 'disabled'] },
};
export const permissionFlags = (cli, mode) => [...(PERMISSION_FLAGS[cli]?.[mode] ?? (() => { throw Error(`no permission mode ${mode} for ${cli}`); })())];

/** What the host tells the agent about where it is. It adds to the CLI's own system prompt and never replaces it. */
export function contextPrompt({ principal, run, of, project, mode, instructions = null, sources = '' }) {
    const said = [
        `You are ${principal}, an agent in CommandAGI (a world/device planning, simulation and control workbench), working in the project folder ${project}.`,
        run ? `This conversation is thread ${run}${of ? ` (a run of ${of})` : ''}; your final message is said in it as you.` : null,
        `CommandAGI's tools are on the MCP server "${MCP_NAME}" (worlds, devices, files, graphs, markets, outreach, device control). They act as you, under the standing grants your account made for ${principal}; every action is recorded with your principal before it is sent, and a reply or ack never means the commanded state was reached.`,
        mode === 'read' ? 'Your own file and shell tools are read-only here: you hold no files grant on this project.' : mode === 'edit' ? `You may edit files in this project (a files grant names you); your shell runs in your sandbox and may run the tests, and no other command: ${EDIT_COMMANDS.join(', ')}.` : 'Your own approvals and sandbox are off here (your account chose so); act carefully and say what you changed.',
        typeof instructions === 'string' && instructions.trim() ? `Your instructions (your agent file): ${instructions.trim().slice(0, 8000)}` : null,
        'Reply concisely.',
    ].filter(Boolean).join(' ');
    // The thread's sources (thread-sources.js sourcesSection): its attached files and connections, the same on a host and in the cloud.
    return typeof sources === 'string' && sources.trim() ? `${said}\n\n${sources.trim()}` : said;
}

// ── launching ────────────────────────────────────────────────────────────────────────────────────────────────────

const tomlString = s => JSON.stringify(String(s)); // a JSON string is a TOML basic string
const tomlArray = list => `[${list.map(tomlString).join(', ')}]`;
const tomlTable = obj => `{ ${Object.entries(obj).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ')} }`;

/**
 * How to start a CLI for one turn (`interactive: false`, the default: the prompt goes in on stdin and the CLI prints
 * one JSON event a line) or for a person in a terminal (`interactive: true`: no prompt, the CLI's own screen).
 *
 *   mcp      { command, args, env }  the stdio relay as this CLI should start it (no secret in it: the credential is
 *                                    in a file it names, created 0600 and removed when the run ends)
 *   mcpFile  where the host will write the MCP config for a CLI that takes a file (Claude interactive; Cursor always:
 *            `.cursor/mcp.json` in the config folder of the sign-in it runs on)
 *   settingsFile  where the host writes Gemini's system settings copy (Gemini has no flag for an MCP server)
 *   baseSettings  the file there as the CLI would have read it, which the host merges CommandAGI's server into
 *   session  the CLI's own id of the conversation to resume (the host recorded it as an event of the run)
 *   effort   the reasoning effort (cliEffort): Claude Code `--effort`, Codex `-c model_reasoning_effort`
 *   overrides  Codex `-c` overrides of an API route (routeLaunch's `args`)
 *
 * → { argv, env, files: [{ path, json }] } — `files` the host writes (0600) before starting it. Pure.
 */
export function launchPlan(cli, { mode = 'read', model = null, effort = null, session = null, mcp, interactive = false, system = null, mcpFile = null, settingsFile = null, baseSettings = null, overrides: routeOverrides = [] } = {}) {
    cliOf(cli);
    if (!mcp?.command) throw Error('launchPlan needs the MCP relay command');
    const argv = [AGENT_CLIS[cli].bin], env = {}, files = [];
    effort = cliEffort(cli, effort);
    const server = { command: mcp.command, args: mcp.args ?? [], env: mcp.env ?? {} };
    if (cli === 'claude') {
        const config = { mcpServers: { [MCP_NAME]: { type: 'stdio', ...server } } };
        // A tool call's own time: run_tests runs a test file for up to 120 s (test-run.mjs), and the CLI's per-call
        // limit on a stdio server is its own (60 s in one of its paths) — this makes the host's limit the one that decides.
        env.MCP_TOOL_TIMEOUT = '300000';
        if (!interactive) argv.push('-p', '--output-format', 'stream-json', '--verbose');
        argv.push(...permissionFlags(cli, mode));
        if (model) argv.push('--model', model);
        if (effort) argv.push('--effort', effort);
        if (session) argv.push('--resume', session);
        if (system) argv.push('--append-system-prompt', system);
        // Allow every tool of CommandAGI's server (its own grants gate what acts) and, in edit mode, the commands that
        // run the tests: a headless turn is never asked, so a command no rule allows is refused. Put it after the other
        // flags, so that a variadic list never swallows one.
        argv.push('--allowedTools', `mcp__${MCP_NAME}`, ...(mode === 'edit' ? bashRules() : []));
        if (interactive && mcpFile) { files.push({ path: mcpFile, json: config }); argv.push('--mcp-config', mcpFile); }
        else argv.push('--mcp-config', JSON.stringify(config));
    }
    else if (cli === 'codex') {
        const overrides = ['-c', `mcp_servers.${MCP_NAME}.command=${tomlString(server.command)}`, '-c', `mcp_servers.${MCP_NAME}.args=${tomlArray(server.args)}`,
            ...(Object.keys(server.env).length ? ['-c', `mcp_servers.${MCP_NAME}.env=${tomlTable(server.env)}`] : []),
            // Approve its tools for this run (Codex otherwise asks, and a turn with approvals "never" refuses them). The
            // principal's grants, on the host's side, gate what they may do.
            '-c', `mcp_servers.${MCP_NAME}.default_tools_approval_mode="approve"`,
            ...(effort ? ['-c', `model_reasoning_effort=${tomlString(effort)}`] : []),
            ...(system ? ['-c', `developer_instructions=${tomlString(system)}`] : []), ...routeOverrides];
        if (!interactive) argv.push('exec', '--json', '--skip-git-repo-check');
        argv.push(...overrides, ...permissionFlags(cli, mode));
        if (model) argv.push('-m', model);
        if (!interactive) { if (session) argv.push('resume', session); argv.push('-'); }
        else if (session) argv.splice(1, 0, 'resume', session);
    }
    else if (cli === 'cursor-agent') {
        // Cursor reads MCP servers only from `.cursor/mcp.json` in its config folder or in the working folder, and has
        // no flag or variable for one: the host writes the file in the sign-in folder it owns (`mcpFile`), merged with
        // the servers it already holds. It takes no system-prompt addition, so the context goes first in the prompt
        // (contextualPrompt), and it asks nothing about its plan's usage.
        if (!mcpFile) throw Error('Cursor needs the path of the .cursor/mcp.json in its own config folder');
        const base = baseSettings && typeof baseSettings === 'object' && !Array.isArray(baseSettings) ? baseSettings : {};
        files.push({ path: mcpFile, json: { ...base, mcpServers: { ...(base.mcpServers ?? {}), [MCP_NAME]: server } } });
        if (!interactive) argv.push('-p', '--output-format', 'stream-json');
        // `--trust`: the working folder without asking; `--approve-mcps`: CommandAGI's tools without asking either.
        argv.push('--trust', '--approve-mcps', ...permissionFlags(cli, mode));
        if (model) argv.push('--model', model);
        if (session) argv.push('--resume', session);
    }
    else if (cli === 'qwen') {
        // Qwen Code takes Claude Code's shape here: its MCP servers as JSON on the command line (a turn) or a file's path
        // (a terminal), and the context as an appending system prompt. Its headless turn prints stream-json and reads the
        // prompt on stdin.
        const config = { mcpServers: { [MCP_NAME]: server } };
        if (!interactive) argv.push('--output-format', 'stream-json');
        argv.push(...permissionFlags(cli, mode));
        if (model) argv.push('-m', model);
        if (session) argv.push('--resume', session);
        if (system) argv.push('--append-system-prompt', system);
        if (interactive && mcpFile) { files.push({ path: mcpFile, json: config }); argv.push('--mcp-config', mcpFile); }
        else argv.push('--mcp-config', JSON.stringify(config));
    }
    else {
        // Gemini reads its system settings from wherever GEMINI_CLI_SYSTEM_SETTINGS_PATH says: a copy of them with the
        // server added, for this run only (jterm's way). It takes no system-prompt addition, so the context goes first in
        // the prompt (contextualPrompt).
        if (!settingsFile) throw Error('Gemini needs a settings file for its MCP server');
        const base = baseSettings && typeof baseSettings === 'object' && !Array.isArray(baseSettings) ? baseSettings : {};
        files.push({ path: settingsFile, json: { ...base, mcpServers: { ...(base.mcpServers ?? {}), [MCP_NAME]: { ...server, trust: true, description: 'CommandAGI: worlds, devices, files and control under your standing grants' } } } });
        env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsFile;
        // `--skip-trust`: a headless turn in a folder the person never trusted on its screen exits 55 without it (Gemini
        // CLI 0.65.0); the host already chose the folder, as Cursor's `--trust` says. Its own screen asks the person.
        if (!interactive) argv.push('--output-format', 'stream-json', '--skip-trust');
        argv.push(...permissionFlags(cli, mode));
        if (model) argv.push('--model', model);
        if (session) argv.push('--resume', session);
    }
    return { argv, env, files };
}

/**
 * The prompt as it goes in on stdin: the first turn of a CLI with no system-prompt addition carries the context
 * (Gemini CLI, Cursor), and a resumed session already holds it.
 */
export const contextualPrompt = (cli, text, { system = null, session = null } = {}) => (cli === 'gemini' || cli === 'cursor-agent') && system && !session ? `${system}\n\n${text}` : text;

/**
 * A turn given to a CLI that was not in the conversation before (another plan took over): the conversation so far, so
 * that the new agent knows what was said (pure).
 */
export function handoverPrompt(messages, text, { max = 24000, digest = null } = {}) {
    const lines = messages.map(m => `${m.from}: ${m.text}`);
    if (digest) {
        const { kept } = handoverSplit(messages, { max });
        return `The conversation so far in this thread (you are joining it now).\n\nA digest of its first ${lines.length - kept.length} messages, written by the model ${digest.model} (it may leave things out; the thread holds every message):\n${digest.text}\n\nIts latest ${kept.length} messages:\n${kept.join('\n')}\n\nNow:\n${text}`;
    }
    let body = lines.join('\n');
    if (body.length > max) body = '…\n' + body.slice(-max);
    return body ? `The conversation so far in this thread (you are joining it now):\n${body}\n\nNow:\n${text}` : text;
}
/**
 * A conversation too long to hand over whole, in two parts: `kept`, the latest whole messages that fit in `max`
 * characters, and `older`, the ones before them (what a digest stands for; docs/system-one.md § the handover digest).
 * `older` is empty when the whole conversation fits. Pure.
 */
export function handoverSplit(messages, { max = 24000 } = {}) {
    const lines = messages.map(m => `${m.from}: ${m.text}`);
    let size = 0, first = lines.length;
    while (first > 0 && size + lines[first - 1].length + 1 <= max) size += lines[--first].length + 1;
    return { older: lines.slice(0, first), kept: lines.slice(first) };
}

/** A command line for a POSIX shell, every word quoted (pure). */
export const shellQuote = word => /^[A-Za-z0-9_./:=@%+,-]+$/.test(word) ? word : `'${String(word).replace(/'/g, `'\\''`)}'`;
export const shellLine = (argv, env = {}) => [...Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v)}`), ...argv.map(shellQuote)].join(' ');

// ── what a CLI says, one line at a time ──────────────────────────────────────────────────────────────────────────

const clip = (x, n) => { const s = typeof x === 'string' ? x : JSON.stringify(x ?? null); return s.length > n ? s.slice(0, n) + '…' : s; };
/** Plain data as it is while it is small; its clipped text when it is not. */
const clipped = (x, n) => (JSON.stringify(x ?? null).length > n ? clip(x, n) : x);
const iso = unix => Number.isFinite(unix) ? new Date(unix * 1000).toISOString() : null;
const num = x => (Number.isFinite(x) ? x : undefined);
const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/**
 * One line of a CLI's JSON output → the events it says, normalized (pure):
 *   { type: 'session', session, model? }       the CLI's own id for the conversation (resume it with launchPlan)
 *   { type: 'text', text, partial? }           what the agent said (partial: a piece of a message still coming)
 *   { type: 'tool', id?, name, input? }        a tool call it made (its own, or CommandAGI's as mcp__commandagi__…)
 *   { type: 'tool-result', id?, ok, output? }  what came back
 *   { type: 'agent', id, name?, state }        a subagent the CLI dispatched (id: the dispatching call's, or the
 *                                              CLI's own id for it), working, then done, failed or stopped when the
 *                                              CLI says so (streamReader keeps only the ends of subagents it saw start)
 *   A subagent's own text, tool and tool-result carry `parent`: the subagent's id (Claude Code's
 *                                              parent_tool_use_id, the dispatching call's): its work, not the parent's
 *   { type: 'usage', input?, output?, cached?, costUsd? }
 *   { type: 'limit', status?, windows: [{ window, used, resetsAt }], plan? }   the plan's limits, as the CLI said them
 *   { type: 'done', ok, text?, error? }        the turn ended (ok false: the CLI said it failed)
 * A line that is not JSON, or says nothing of these, gives [].
 */
export function parseLine(cli, line) {
    let j;
    try { j = JSON.parse(line); } catch { return []; }
    if (!j || typeof j !== 'object') return [];
    if (cli === 'claude') return claudeEvents(j);
    if (cli === 'codex') return codexEvents(j);
    if (cli === 'gemini') return geminiEvents(j);
    if (cli === 'cursor-agent') return cursorEvents(j);
    // Qwen Code prints Claude Code's stream-json shape (checked against the CLI, docs/agent-clis.md § verified).
    if (cli === 'qwen') return claudeEvents(j);
    return [];
}
/**
 * One turn's stream, read line by line (stateful): `push(line)` gives the events `parseLine` gives, with each subagent's
 * end kept only once and only for a subagent this turn saw start (Claude Code ends a background shell with the same
 * line as a background subagent); Gemini CLI's `invoke_agent` result ends its subagent; cursor-agent's background
 * subagent ends under its task's id, which its call's completion named (cursorSubagent). `take(events)` passes events
 * from elsewhere (Codex's session file) through the same rule. `close()` is the turn's end: each subagent still
 * working is `unknown` there, never done (AGENTS.md: preserve unknown states), and is then forgotten.
 */
export function streamReader(cli) {
    const open = new Map(), tasks = new Map(); // a background task's id → the call that dispatched it (cursor-agent)
    const keep = e => {
        if (e.type !== 'agent') return true;
        if (e.state === 'working') {
            if (e.task) { if (open.has(e.id)) tasks.set(e.task, e.id); return false; }
            if (open.has(e.id)) return false;
            open.set(e.id, e.name);
            return true;
        }
        if (!open.has(e.id)) return false;
        open.delete(e.id);
        return true;
    };
    const take = events => events.flatMap(e => {
        if (e.type === 'agent' && e.state !== 'working' && tasks.has(e.id)) { const id = tasks.get(e.id); tasks.delete(e.id); e = { ...e, id }; }
        if (!keep(e)) return [];
        if (cli === 'gemini' && e.type === 'tool-result' && open.has(e.id)) { open.delete(e.id); return [e, { type: 'agent', id: e.id, state: e.ok ? 'done' : 'failed' }]; }
        return [e];
    });
    return {
        push: line => take(parseLine(cli, line)),
        take,
        open: () => [...open.keys()],
        close() { const left = [...open.keys()].map(id => ({ type: 'agent', id, state: 'unknown' })); open.clear(); tasks.clear(); return left; },
    };
}
/** Claude Code's subagent tool (`Agent`; `Task` in its earlier versions): one call dispatches one subagent. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);
/**
 * A subagent as the fan-out sees it (docs/agent-clis.md § subagents): `{ type: 'agent', id, name?, state }`, where `id`
 * is the dispatching tool call's id. `working` when the CLI dispatched it; `done` or `failed` when the CLI's own result
 * says the subagent completed or failed. A result that says only that it was launched in the background
 * (`async_launched`) says nothing of its end: the end comes later, as a `task_notification` (claudeTaskEnd).
 */
const subagentStart = b => SUBAGENT_TOOLS.has(b?.name) && typeof b.id === 'string' && b.id ? [defined({ type: 'agent', id: b.id, name: [b.input?.description, b.input?.subagent_type].find(x => typeof x === 'string' && x.trim())?.trim().slice(0, 120), state: 'working' })] : [];
function subagentEnd(block, result) {
    if (!result || typeof result !== 'object' || typeof result.agentId !== 'string' || typeof block?.tool_use_id !== 'string') return [];
    const state = block.is_error || result.status === 'failed' || result.status === 'error' ? 'failed' : result.status === 'completed' ? 'done' : null;
    return state ? [{ type: 'agent', id: block.tool_use_id, state }] : [];
}
/** The tool results of a user line, and the end of a subagent when the line's own result (one block) says it. */
function claudeResults(j, result) {
    const blocks = (Array.isArray(j.message?.content) ? j.message.content : []).filter(b => b?.type === 'tool_result');
    return blocks.flatMap(b => [defined({ type: 'tool-result', id: b.tool_use_id, ok: !b.is_error, output: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(c => c?.text ?? '').join('') : undefined }), ...(blocks.length === 1 ? subagentEnd(b, result) : [])]);
}
/** Claude Code's word for a background task's end (`task_notification.status`) → a subagent's state. */
const CLAUDE_TASK_ENDS = { completed: 'done', failed: 'failed', stopped: 'stopped', killed: 'stopped' };
/**
 * The end of a background task, as Claude Code 2.1 tells it in its headless stream: `{ type: 'system', subtype:
 * 'task_notification', tool_use_id, status }`, where `tool_use_id` is the call that started the task. A background shell
 * (`run_in_background` on Bash) ends the same way, so the line names no subagent by itself: streamReader keeps it only
 * for a call that dispatched one.
 */
function claudeTaskEnd(j) {
    const state = CLAUDE_TASK_ENDS[j.status];
    return state && typeof j.tool_use_id === 'string' && j.tool_use_id ? [{ type: 'agent', id: j.tool_use_id, state }] : [];
}
function claudeEvents(j) {
    // A subagent's own conversation (its lines name the call that dispatched it): its steps and words are the
    // subagent's (`parent`, the dispatching call's id, which is the subagent's id), never the parent's. It dispatches
    // nothing and ends nothing of its own: its end is the parent's line about it.
    if ((j.type === 'assistant' || j.type === 'user') && typeof j.parent_tool_use_id === 'string' && j.parent_tool_use_id) {
        const parent = j.parent_tool_use_id;
        const events = j.type === 'assistant'
            ? (j.message?.content ?? []).flatMap(b => b?.type === 'text' && b.text ? [{ type: 'text', text: b.text }] : b?.type === 'tool_use' ? [defined({ type: 'tool', id: b.id, name: String(b.name ?? 'tool'), input: b.input })] : [])
            : (Array.isArray(j.message?.content) ? j.message.content : []).filter(b => b?.type === 'tool_result').map(b => defined({ type: 'tool-result', id: b.tool_use_id, ok: !b.is_error, output: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(c => c?.text ?? '').join('') : undefined }));
        return events.map(e => ({ ...e, parent }));
    }
    switch (j.type) {
        case 'system': return j.subtype === 'init' && j.session_id ? [defined({ type: 'session', session: j.session_id, model: j.model })] : j.subtype === 'task_notification' ? claudeTaskEnd(j) : [];
        case 'assistant': return (j.message?.content ?? []).flatMap(b => b?.type === 'text' && b.text ? [{ type: 'text', text: b.text }] : b?.type === 'tool_use' ? [defined({ type: 'tool', id: b.id, name: String(b.name ?? 'tool'), input: b.input }), ...subagentStart(b)] : []);
        case 'user': return claudeResults(j, j.tool_use_result);
        case 'rate_limit_event': {
            const info = j.rate_limit_info ?? {};
            const windows = Object.entries(info.unifiedWindows ?? {}).map(([window, w]) => defined({ window, used: num(w?.utilization), resetsAt: iso(w?.resetsAt) }));
            if (!windows.length && info.rateLimitType) windows.push(defined({ window: info.rateLimitType, resetsAt: iso(info.resetsAt) }));
            return [defined({ type: 'limit', status: info.status, windows })];
        }
        case 'result': {
            const u = j.usage ?? {};
            return [defined({ type: 'usage', input: num(u.input_tokens), output: num(u.output_tokens), cached: num(u.cache_read_input_tokens), costUsd: num(j.total_cost_usd) }),
                defined({ type: 'done', ok: !j.is_error && j.subtype === 'success', text: typeof j.result === 'string' ? j.result : undefined, error: j.is_error || j.subtype !== 'success' ? String(j.error?.message ?? j.result ?? j.subtype ?? 'failed') : undefined })];
        }
        default: return [];
    }
}
// `collab_tool_call`: Codex's calls on its subagents (spawn_agent, send_input, wait, close_agent). Codex 0.166's exec
// stream prints only its `wait` (with no receivers); the subagents themselves are in its session file (codexSubagent).
const CODEX_TOOLS = { command_execution: i => ({ name: 'shell', input: { command: i.command } }), mcp_tool_call: i => ({ name: `mcp__${i.server}__${i.tool}`, input: i.arguments }), file_change: i => ({ name: 'file_change', input: { changes: i.changes } }), web_search: i => ({ name: 'web_search', input: { query: i.query } }), collab_tool_call: i => ({ name: String(i.tool ?? 'collab'), input: defined({ receivers: i.receiver_thread_ids?.length ? i.receiver_thread_ids : undefined, prompt: i.prompt ?? undefined }) }) };
/** Codex's word for a subagent's activity (`SubAgentActivity.kind`) → its state. */
const CODEX_SUBAGENT = { started: 'working', completed: 'done', failed: 'failed', errored: 'failed', interrupted: 'stopped' };
/**
 * A subagent as Codex 0.166 records it in its session file: an `event_msg` `item_completed` whose item is a
 * `SubAgentActivity` (`kind` started, completed or interrupted; `agent_thread_id` its own thread, `agent_path`
 * `/root/<task name>`) → an `agent` event named by its thread. Its exec stream says none of this.
 */
function codexSubagent(j) {
    const i = j?.type === 'event_msg' && j.payload?.type === 'item_completed' ? j.payload.item : null;
    const state = i?.type === 'SubAgentActivity' ? CODEX_SUBAGENT[i.kind] : undefined;
    if (!state || typeof i.agent_thread_id !== 'string' || !i.agent_thread_id) return [];
    const name = typeof i.agent_path === 'string' ? i.agent_path.replace(/^\/root\//, '').slice(0, 120) || undefined : undefined;
    return [defined({ type: 'agent', id: i.agent_thread_id, name: state === 'working' ? name : undefined, state })];
}
function codexEvents(j) {
    switch (j.type) {
        case 'thread.started': return j.thread_id ? [{ type: 'session', session: j.thread_id }] : [];
        case 'item.started': { const t = CODEX_TOOLS[j.item?.type]; return t ? [defined({ type: 'tool', id: j.item.id, ...t(j.item) })] : []; }
        case 'item.completed': {
            const i = j.item ?? {};
            if (i.type === 'agent_message' && i.text) return [{ type: 'text', text: i.text }];
            if (CODEX_TOOLS[i.type]) return [defined({ type: 'tool-result', id: i.id, ok: !(i.status === 'failed' || i.error || (Number.isInteger(i.exit_code) && i.exit_code !== 0)), output: i.aggregated_output ?? (i.result !== undefined ? clip(i.result, 2000) : undefined) ?? i.error?.message })];
            if (i.type === 'error' && i.message) return [{ type: 'tool-result', ok: false, output: i.message }];
            return [];
        }
        case 'turn.completed': { const u = j.usage ?? {}; return [defined({ type: 'usage', input: num(u.input_tokens), output: num(u.output_tokens), cached: num(u.cached_input_tokens) }), { type: 'done', ok: true }]; }
        case 'turn.failed': return [{ type: 'done', ok: false, error: String(j.error?.message ?? 'the turn failed') }];
        case 'error': return [{ type: 'done', ok: false, error: String(j.message ?? 'error') }];
        default: return [];
    }
}
/**
 * Cursor's tool calls, as cursor-agent 2026.07.23 prints them: `tool_call` holds one key that names the tool
 * (`shellToolCall`) beside `toolCallId`, and its value holds `args` and, once completed, `result` (one key, the outcome:
 * `success`, `error` …). CommandAGI's own tools are `mcpToolCall` with the server's id and the tool's name
 * (`mcp__commandagi__list_grants`). Any other call (its `getMcpToolsToolCall` look-up, a tool this list lacks) is named
 * by its key without `ToolCall`. Checked against the CLI's real lines (tests/workbench/fixtures/agent-cli-subagents/).
 */
const CURSOR_TOOLS = {
    shellToolCall: v => ({ name: 'shell', input: v?.args }),
    readToolCall: v => ({ name: 'read', input: v?.args }),
    editToolCall: v => ({ name: 'edit', input: v?.args }),
    deleteToolCall: v => ({ name: 'delete', input: v?.args }),
    lsToolCall: v => ({ name: 'list', input: v?.args }),
    globToolCall: v => ({ name: 'glob', input: v?.args }),
    grepToolCall: v => ({ name: 'grep', input: v?.args }),
    webSearchToolCall: v => ({ name: 'web_search', input: v?.args }),
    webFetchToolCall: v => ({ name: 'web_fetch', input: v?.args }),
    mcpToolCall: v => ({ name: `mcp__${v?.args?.providerIdentifier ?? 'mcp'}__${v?.args?.toolName ?? 'tool'}`, input: v?.args?.args }),
    taskToolCall: v => ({ name: 'task', input: v?.args }),
};
/** The tool of a `tool_call` (its one key that ends in `ToolCall`) → { kind, value } or null. */
function cursorTool(call) {
    const kind = Object.keys(call ?? {}).find(k => k.endsWith('ToolCall'));
    return kind ? { kind, value: call[kind] ?? {} } : null;
}
/** A tool's outcome, `result` with one key → { kind, value } or null (not completed). */
function cursorOutcome(value) {
    const r = value?.result, kind = r && typeof r === 'object' ? Object.keys(r)[0] : undefined;
    return kind ? { kind, value: r[kind] ?? {} } : null;
}
/**
 * Cursor's subagent is its `taskToolCall` (args `description`, `prompt`, `subagentType`). Its start dispatches it. Its
 * completion ends it, unless the success says `isBackground`: then the subagent runs on under the success's `agentId`,
 * and the CLI (which waits for background work before it exits) ends it later with a `task_notification` naming that
 * id. The background completion is told as a second `working` that carries `task`, the id the end will name: streamReader
 * maps the end back to the call.
 */
function cursorSubagent(subtype, id, tool) {
    if (tool?.kind !== 'taskToolCall' || typeof id !== 'string' || !id) return [];
    if (subtype === 'started') { const d = tool.value?.args?.description; return [defined({ type: 'agent', id, name: typeof d === 'string' && d.trim() ? d.trim().slice(0, 120) : undefined, state: 'working' })]; }
    const r = cursorOutcome(tool.value);
    if (!r) return [];
    if (r.kind !== 'success') return [{ type: 'agent', id, state: 'failed' }];
    if (r.value?.isBackground !== true) return [{ type: 'agent', id, state: 'done' }];
    return typeof r.value.agentId === 'string' && r.value.agentId ? [{ type: 'agent', id, state: 'working', task: r.value.agentId }] : [];
}
/** cursor-agent's word for a background task's end (`task_notification.status`, its own code) → a subagent's state. */
const CURSOR_TASK_ENDS = { success: 'done', error: 'failed', failed: 'failed', timeout: 'failed', aborted: 'stopped', cancelled: 'stopped' };
/**
 * What a completed tool call says → { ok, output }: a shell's stdout, a read's content, an MCP tool's content blocks
 * (`[{ text: { text } }]`), an error's message. Pure.
 */
function cursorToolResult(tool) {
    const r = cursorOutcome(tool?.value);
    if (!r) return null;
    const v = r.value, said = typeof v === 'string' ? v : v.stdout ?? v.error ?? v.errorMessage ?? v.content ?? v.output;
    const text = typeof said === 'string' ? said : Array.isArray(said) ? said.map(c => typeof c?.text === 'string' ? c.text : c?.text?.text ?? '').join('') : said?.message;
    const ok = (r.kind === 'success' && v.isError !== true && !(Number.isInteger(v.exitCode) && v.exitCode !== 0)) || r.kind === 'timeout';
    return defined({ ok, output: typeof text !== 'string' ? (r.kind === 'rejected' || r.kind === 'permissionDenied' ? r.kind : undefined) : clip(text, 2000) });
}
function cursorEvents(j) {
    switch (j.type) {
        case 'system': {
            if (j.subtype === 'init') return j.session_id ? [defined({ type: 'session', session: j.session_id, model: j.model })] : [];
            // A background task's end: the task's id, not the call's (streamReader maps it back, and drops a shell's).
            if (j.subtype === 'task_notification' && typeof j.task_id === 'string' && j.task_id) return [{ type: 'agent', id: j.task_id, state: CURSOR_TASK_ENDS[j.status] ?? 'unknown' }];
            return [];
        }
        // The CLI echoes the prompt as a user message; only what the agent says is its text.
        case 'assistant': return (j.message?.content ?? []).flatMap(b => b?.type === 'text' && b.text ? [{ type: 'text', text: b.text }] : []);
        case 'tool_call': {
            const call = j.tool_call ?? {}, id = call.toolCallId ?? j.call_id, tool = cursorTool(call);
            if (!tool) return [];
            if (j.subtype === 'started') { const t = CURSOR_TOOLS[tool.kind] ?? (() => ({ name: tool.kind.replace(/ToolCall$/, ''), input: tool.value.args })); return [defined({ type: 'tool', id, ...t(tool.value) }), ...cursorSubagent('started', id, tool)]; }
            if (j.subtype === 'completed') { const r = cursorToolResult(tool); return r ? [defined({ type: 'tool-result', id, ...r }), ...cursorSubagent('completed', id, tool)] : []; }
            return [];
        }
        case 'result': {
            const u = j.usage ?? {}, failed = j.is_error === true || j.subtype !== 'success';
            return [defined({ type: 'usage', input: num(u.inputTokens ?? u.input_tokens), output: num(u.outputTokens ?? u.output_tokens), cached: num(u.cacheReadTokens ?? u.cache_read_tokens) }),
                defined({ type: 'done', ok: !failed, text: typeof j.result === 'string' ? j.result : undefined, error: failed ? String(j.result ?? j.subtype ?? 'failed') : undefined })];
        }
        default: return [];
    }
}
function geminiEvents(j) {
    switch (j.type) {
        case 'init': return j.session_id ? [defined({ type: 'session', session: j.session_id, model: j.model })] : [];
        case 'message': return j.role === 'assistant' && typeof j.content === 'string' && j.content ? [defined({ type: 'text', text: j.content, partial: j.delta === true ? true : undefined })] : [];
        // Gemini CLI's subagent is its `invoke_agent` tool ({ agent_name, prompt }): the call returns when the subagent
        // ends, so its tool_result is the end (streamReader writes it: the result line does not name the tool).
        case 'tool_use': return [defined({ type: 'tool', id: j.tool_id, name: String(j.tool_name ?? 'tool'), input: j.parameters }), ...(j.tool_name === 'invoke_agent' && typeof j.tool_id === 'string' && j.tool_id ? [defined({ type: 'agent', id: j.tool_id, name: typeof j.parameters?.agent_name === 'string' ? j.parameters.agent_name.slice(0, 120) : undefined, state: 'working' })] : [])];
        case 'tool_result': return [defined({ type: 'tool-result', id: j.tool_id, ok: j.status === 'success', output: typeof j.output === 'string' ? j.output : j.error?.message })];
        case 'error': {
            if (j.severity === 'warning') return [];
            // The plan's windows are not in its machine output; a refusal that says when access resets is the one reading it gives.
            const quota = geminiQuota(j.message);
            return [...(quota ? [quota] : []), { type: 'done', ok: false, error: String(j.message ?? 'error') }];
        }
        case 'result': {
            const s = j.stats ?? {}, failed = j.status !== 'success', said = failed ? String(j.error?.message ?? j.status ?? 'failed') : null;
            const quota = failed ? geminiQuota(said) : null;
            return [...(quota ? [quota] : []), defined({ type: 'usage', input: num(s.input_tokens), output: num(s.output_tokens), cached: num(s.cached) }), defined({ type: 'done', ok: !failed, error: failed ? said : undefined })];
        }
        default: return [];
    }
}
/**
 * Gemini CLI's refusal when the plan's quota is used up, in the CLI's own words, as a limit event of one window
 * (`status: rejected`, used up until the time it says) — or null when the line is not such a refusal, or names no reset
 * time (a refusal with no time is not a reading: treating it as one would shut the sign-in until something cleared it).
 * The words are the CLI's own (`googleQuotaErrors.js`, `useQuotaAndFallback.ts`): `exhausted your capacity`,
 * `daily quota`, Google's `RESOURCE_EXHAUSTED`; the delay is Google's `Please retry in <n>s`, or a `resets|retry`
 * followed by `<n> ms|s|m|h`.
 */
export function geminiQuota(message, now = Date.now()) {
    const text = String(message ?? '');
    if (!/exhausted your capacity|capacity exceeded|MODEL_CAPACITY_EXHAUSTED|daily quota|RESOURCE_EXHAUSTED|quota (?:exceeded|reached)|rate limit exceeded/i.test(text)) return null;
    const m = /(?:retry in|retry after|resets? (?:at|after)|reset after)\s*([0-9.]+)\s*(ms|s|m|h)?/i.exec(text);
    if (!m) return null;
    const delay = Number(m[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[String(m[2] ?? 's').toLowerCase()] ?? 1000);
    if (!Number.isFinite(delay) || delay <= 0) return null;
    return { type: 'limit', status: 'rejected', windows: [{ window: 'quota', used: 1, resetsAt: new Date(now + delay).toISOString() }] };
}

/**
 * What Codex's own session file says about a turn (~/.codex/sessions/…/rollout-…-<session>.jsonl — the file is the
 * CLI's transcript, never its credentials) → { model, limit }, each null when the file says nothing of it.
 *   model  the model the turn ran, from its `turn_context` record: Codex names no model in its stream, and a turn on
 *          its default model is only priced from this.
 *   limit  the plan's windows, from the last `token_count` event's `rate_limits`.
 * Its subagents are read while the turn runs (codexSessionTail).
 */
export function codexSession(rolloutText) {
    let model = null, last = null;
    for (const line of String(rolloutText ?? '').split('\n')) {
        if (!line.includes('turn_context') && !line.includes('rate_limits')) continue;
        try {
            const j = JSON.parse(line), p = j?.payload;
            if (typeof p?.model === 'string' && p.model) model = p.model;
            const r = p?.rate_limits ?? j?.rate_limits;
            if (r && typeof r === 'object') last = r;
        } catch { /* a line still being written */ }
    }
    if (!last) return { model, limit: null };
    return { model, limit: codexLimit(last) };
}
/**
 * Codex's session file, line by line (stateful) → the `agent` events of its subagents (codexSubagent). A turn begins at
 * `task_started`: a subagent line of another turn is not this one's.
 */
export function codexSubagentLines() {
    let turn = null;
    return {
        push(line) {
            if (!line.includes('SubAgentActivity') && !line.includes('"task_started"')) return [];
            try {
                const j = JSON.parse(line);
                if (j?.payload?.type === 'task_started') { turn = j.payload.turn_id ?? null; return []; }
                return !turn || j?.payload?.turn_id === turn ? codexSubagent(j) : [];
            } catch { return []; }
        },
    };
}
const two = n => String(n).padStart(2, '0');
/**
 * Where Codex keeps a session: `<root>/YYYY/MM/DD/rollout-<time>-<session>.jsonl` under its `sessions` folder, in the
 * folder of the day it began (local time). Today's and yesterday's folders are read first (a turn across midnight); a
 * resumed session may be older, so then every day's folder, newest first. `fs` is node:fs/promises (this module reads
 * no disk itself). Null when there is none.
 */
export async function codexSessionFile(root, session, fs, now = Date.now()) {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(session ?? '')) return null;
    const names = async dir => (await fs.readdir(dir).catch(() => [])).sort().reverse();
    const found = async dir => { const n = (await names(dir)).find(x => x.endsWith(`${session}.jsonl`)); return n ? `${dir}/${n}` : null; };
    const recent = [0, 1].map(back => { const d = new Date(now - back * 86400000); return `${root}/${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())}`; });
    for (const dir of recent) { const f = await found(dir); if (f) return f; }
    for (const y of await names(root)) for (const m of await names(`${root}/${y}`)) for (const d of await names(`${root}/${y}/${m}`)) {
        const dir = `${root}/${y}/${m}/${d}`;
        if (recent.includes(dir)) continue;
        const f = await found(dir);
        if (f) return f;
    }
    return null;
}
/**
 * Codex's subagents as they happen: its exec stream names none, and its session file records each start and end as it
 * happens (Codex 0.166 writes the file line by line during the turn). `follow(session, { resumed })` names the session
 * once the CLI said it (a resumed session is known before the CLI starts: what its file holds then is earlier turns',
 * and is skipped); the file is read every `everyMs` from where the last read stopped, and each subagent's `agent`
 * events go to `onEvents`. `stop()` reads what is left once more, then stops. `fs` is node:fs/promises.
 */
export function codexSessionTail({ root, fs, onEvents, everyMs = 300 }) {
    const lines = codexSubagentLines();
    let session = null, file = null, offset = null, skipExisting = false, rest = new Uint8Array(0), timer = null, busy = Promise.resolve(), stopped = false;
    const read = async () => {
        if (!session) return;
        if (!file) { file = await codexSessionFile(root, session, fs); if (!file) return; }
        const h = await fs.open(file, 'r').catch(() => null);
        if (!h) return;
        try {
            const size = (await h.stat()).size;
            if (offset === null) offset = skipExisting ? size : 0;
            if (size <= offset) return;
            // Bytes, not text: a read may end inside a character; only whole lines are decoded.
            const all = new Uint8Array(rest.length + size - offset);
            all.set(rest);
            const { bytesRead } = await h.read(all, rest.length, size - offset, offset);
            offset += bytesRead;
            const got = all.subarray(0, rest.length + bytesRead), cut = got.lastIndexOf(10);
            rest = cut < 0 ? got.slice() : got.slice(cut + 1);
            if (cut < 0) return;
            const events = new TextDecoder().decode(got.subarray(0, cut)).split('\n').flatMap(l => lines.push(l));
            if (events.length) onEvents(events);
        } finally { await h.close().catch(() => { }); }
    };
    const tick = () => { busy = busy.then(read).catch(() => { }).then(() => { if (!stopped) timer = setTimeout(tick, everyMs); }); };
    return {
        follow(id, { resumed = false } = {}) {
            if (session || !id) return;
            session = id; skipExisting = resumed;
            // A resumed session's file is found and measured now, before the CLI writes this turn into it.
            busy = busy.then(read).catch(() => { });
            if (!stopped) timer = setTimeout(tick, everyMs);
        },
        async stop() {
            stopped = true;
            clearTimeout(timer);
            await busy;
            await read().catch(() => { });
        },
    };
}
/** Codex's `rate_limits` object → a limit event of the plan's windows (pure; null when it names none). */
function codexLimit(last) {
    if (!last || typeof last !== 'object') return null;
    const windows = ['primary', 'secondary'].map(k => last[k]).filter(w => w && typeof w === 'object').map(w => defined({ window: Number.isFinite(w.window_minutes) ? windowName(w.window_minutes) : 'window', used: Number.isFinite(w.used_percent) ? w.used_percent / 100 : undefined, resetsAt: iso(w.resets_at) ?? undefined }));
    return defined({ type: 'limit', status: last.rate_limit_reached_type ? 'rejected' : 'allowed', windows, plan: typeof last.plan_type === 'string' ? last.plan_type : undefined });
}
const windowName = minutes => minutes === 300 ? 'five_hour' : minutes === 10080 ? 'seven_day' : minutes % 1440 === 0 ? `${minutes / 1440}_day` : minutes % 60 === 0 ? `${minutes / 60}_hour` : `${minutes}_minute`;

/**
 * The transcript a CLI writes for itself, read as the turns of a session on its own screen (pure, stateful): an
 * interactive CLI has no streaming machine format, but it keeps one transcript per session — Claude Code's
 * `projects/<slug>/<session>.jsonl`, Codex's `sessions/YYYY/MM/DD/rollout-…-<session>.jsonl` — and that file says the
 * same things its headless stream does. Feed it each appended line; `push` gives the events `parseLine` gives, plus
 * `prompt` where the person's words begin a turn and `done` where the CLI's own record says the turn ended. A CLI with
 * no reader (Gemini CLI's chat file, `cursor-agent`'s) gives [] for every line: its own screen is all it writes.
 *
 * One reader reads one file, in order: its state is the session and the turn it is in, so a caller that reads several
 * transcripts keeps one reader for each.
 */
export function transcriptReader(cli) {
    if (cli === 'claude') return claudeTranscript();
    if (cli === 'codex') return codexTranscript();
    return { push: () => [] };
}
/** A tag of Claude Code's own `<task-notification>` format (one value, no nesting): the CLI's grammar, not a person's words. */
const notificationTag = (text, tag) => { const m = new RegExp(`<${tag}>([^<]{1,200})</${tag}>`).exec(text); return m ? m[1].trim() : null; };
function claudeTranscript() {
    let session = null;
    // A background subagent by its own id (`agentId` in the launch's result) → the call that dispatched it.
    const launched = new Map();
    return {
        push(line) {
            let j;
            try { j = JSON.parse(line); } catch { return []; }
            if (!j || typeof j !== 'object') return [];
            const out = [];
            // One session id: the first record that names it is the CLI's own id for the conversation (resume it).
            if (typeof j.sessionId === 'string' && j.sessionId && j.sessionId !== session) { session = j.sessionId; out.push({ type: 'session', session }); }
            // A subagent's sidechain is its own conversation, not the turn the person sees: the subagent itself is in the
            // turn as the `agent` events of the call that dispatched it (subagentStart, subagentEnd), not as its steps.
            if (j.isSidechain === true || j.isMeta === true) return out;
            // A background subagent's end: the CLI queues a `<task-notification>` for the parent, naming the task by its id.
            if (j.type === 'attachment' && j.attachment?.type === 'queued_command' && j.attachment.commandMode === 'task-notification') {
                const text = String(j.attachment.prompt ?? ''), task = notificationTag(text, 'task-id'), state = CLAUDE_TASK_ENDS[notificationTag(text, 'status')];
                const call = task ? launched.get(task) : undefined;
                if (call && state) { launched.delete(task); out.push({ type: 'agent', id: call, state }); }
                return out;
            }
            if (j.type === 'user') {
                const content = j.message?.content;
                const blocks = Array.isArray(content) ? content : [];
                if (blocks.some(b => b?.type === 'tool_result')) {
                    const r = j.toolUseResult, call = blocks.find(b => b?.type === 'tool_result')?.tool_use_id;
                    if (r?.status === 'async_launched' && typeof r.agentId === 'string' && typeof call === 'string') launched.set(r.agentId, call);
                    return [...out, ...claudeResults(j, r)];
                }
                // The person's own words (a typed prompt, or one a suggestion accepted): a turn begins.
                const text = typeof content === 'string' ? content : blocks.filter(b => b?.type === 'text').map(b => b.text).join('');
                if (text && (typeof content === 'string' || j.promptSource)) out.push({ type: 'prompt', text });
                return out;
            }
            if (j.type === 'assistant') {
                out.push(...claudeEvents(j));
                const u = j.message?.usage;
                if (u) out.push(defined({ type: 'usage', input: num(u.input_tokens), output: num(u.output_tokens), cached: num(u.cache_read_input_tokens), costUsd: num(u.cost_usd) }));
                // The turn is over when the CLI stopped asking for a tool: any other stop reason is the end of its turn.
                const stop = j.message?.stop_reason;
                if (stop && stop !== 'tool_use') out.push({ type: 'done', ok: true });
                return out;
            }
            return out;
        }
    };
}
function codexTranscript() {
    let session = null, model = null, pending = null;
    // The prompt is the last words the person's request carried before the CLI answered: Codex's rollout puts its own
    // context (the instructions it was given, the environment) in the same turn's messages, so the prompt is only known
    // once the answer starts (or the turn says it is done).
    const flush = out => { if (pending !== null) { out.push({ type: 'prompt', text: pending }); pending = null; } };
    return {
        push(line) {
            let j;
            try { j = JSON.parse(line); } catch { return []; }
            if (!j || typeof j !== 'object') return [];
            const p = j.payload ?? {}, out = [];
            if (j.type === 'session_meta') {
                if (typeof p.id === 'string' && p.id) { session = p.id; out.push(defined({ type: 'session', session, model: typeof p.model === 'string' ? p.model : undefined })); if (typeof p.model === 'string') model = p.model; }
                return out;
            }
            if (j.type === 'turn_context') {
                if (typeof p.model === 'string' && p.model !== model) { model = p.model; out.push({ type: 'session', session, model }); }
                return out;
            }
            if (j.type === 'response_item') {
                if (p.type === 'message' && p.role === 'user') {
                    const text = messageText(p.content, 'input_text');
                    if (text) pending = text;
                    return out;
                }
                if (p.type === 'message' && p.role === 'assistant') {
                    flush(out);
                    const text = messageText(p.content, 'output_text');
                    if (text) out.push({ type: 'text', text });
                    return out;
                }
                const call = CODEX_ROLLOUT_TOOLS[p.type];
                if (call) return [defined({ type: 'tool', id: p.id ?? p.call_id, ...call(p) })];
                if (/^(?:function_call|custom_tool_call|local_shell_call|mcp_tool_call)_output$/.test(p.type ?? ''))
                    return [defined({ type: 'tool-result', id: p.call_id ?? p.id, ok: p.status !== 'failed' && !p.error, output: typeof p.output === 'string' ? p.output : messageText(p.output, 'input_text') ?? p.error?.message })];
                return out;
            }
            if (j.type === 'event_msg') {
                switch (p.type) {
                    case 'item_completed': return [...out, ...codexSubagent(j)];
                    case 'task_started': pending = null; return out;
                    case 'user_message': if (typeof p.message === 'string') pending = p.message; return out;
                    case 'token_count': {
                        const u = p.info?.last_token_usage ?? {};
                        out.push(defined({ type: 'usage', input: num(u.input_tokens), output: num(u.output_tokens), cached: num(u.cached_input_tokens) }));
                        const limit = codexLimit(p.rate_limits);
                        if (limit) out.push(limit);
                        return out;
                    }
                    case 'task_complete': flush(out); out.push(defined({ type: 'done', ok: true, text: typeof p.last_agent_message === 'string' ? p.last_agent_message : undefined })); return out;
                    case 'turn_aborted': flush(out); out.push({ type: 'done', ok: false, error: String(p.reason ?? 'the turn was aborted') }); return out;
                    default: return out;
                }
            }
            return out;
        }
    };
}
const CODEX_ROLLOUT_TOOLS = {
    function_call: p => ({ name: String(p.name ?? 'function'), input: typeof p.arguments === 'string' ? safeJson(p.arguments) : p.arguments }),
    custom_tool_call: p => ({ name: String(p.name ?? 'tool'), input: p.input }),
    local_shell_call: p => ({ name: 'shell', input: p.action ?? p.command }),
    mcp_tool_call: p => ({ name: `mcp__${p.server ?? 'mcp'}__${p.tool ?? 'tool'}`, input: p.arguments }),
};
const safeJson = text => { try { return JSON.parse(text); } catch { return text; } };
const messageText = (content, block) => (Array.isArray(content) ? content : []).filter(c => !c?.type || c.type === block).map(c => c?.text ?? '').join('') || null;

/** The text a turn ends with: the done event's own text, else what the agent said, joined (pure). */
export function finalText(events) {
    const done = events.findLast(e => e.type === 'done');
    if (done?.text) return done.text;
    const said = [];
    let partial = '';
    for (const e of events) {
        if (e.type !== 'text' || e.parent) continue;
        if (e.partial) partial += e.text;
        else { if (partial) { said.push(partial); partial = ''; } said.push(e.text); }
    }
    if (partial) said.push(partial);
    return said.at(-1) ?? '';
}

// ── routing ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** How much of a plan is left by its limits now (0 … 1), null when no limit is known; 0 when it said it is refusing. */
export function headroom(limit, now = Date.now()) {
    if (!limit) return null;
    const live = (limit.windows ?? []).filter(w => !w.resetsAt || Date.parse(w.resetsAt) > now);
    if (limit.status === 'rejected' && live.some(w => w.resetsAt)) return 0;
    const used = live.map(w => w.used).filter(Number.isFinite);
    return used.length ? Math.max(0, 1 - Math.max(...used)) : null;
}
/** The key a sign-in's limits are kept under: `<cli>/<name>`, or `<cli>/default` for the CLI's default home. */
export const signInKey = (cli, signIn = null) => `${cliOf(cli).id}/${signIn ?? 'default'}`;
const CONSUMER = c => c.kind !== 'api-key' && c.kind !== 'team';
/**
 * Which agent instance takes a turn of a thread routed `auto` (pure). `candidates`: the CLI instances the host can run
 * for the thread, [{ id, cli, signIn (its name, or null: the CLI's default home), kind (signInKind), installed,
 * signedIn, refused? (its provider's refusal of that sign-in: { why, at }) }]; `route` (agents.route): the CLIs in the
 * order the account prefers (the instances of one CLI keep their given order); `strategy` (agents.routing): `order` — the first usable one not at its limit; `headroom` — the usable
 * one with the most of its plan left (unknown after known); `limits`: { signInKey: last limit event }; `prefer`: the
 * instance the thread was using (kept while it has room); `policy` (agents.usagePolicy): a sign-in the usage policy
 * refuses now (usageAllows) is not a candidate. → { agent, reason, verdicts: { instance id: usageAllows's } }, agent
 * null when none may take the turn.
 *
 * The providers' terms (docs/agent-clis.md § the providers' terms): one person's several consumer sign-ins of one
 * provider are not used to get past a limit. While a consumer sign-in of a provider is at its limit, the routing does
 * not move a turn to another sign-in of that provider: not another consumer sign-in (every sign-in of a host is its
 * person's), and not an API key or a seat (a Claude Code agent runs on its claude.ai sign-in, never on an API key). It
 * moves to another provider, or waits for the window to reset, and says why.
 */
export function chooseCli({ candidates, route = CLI_IDS, strategy = 'order', limits = {}, prefer = null, policy = null, now = Date.now() }) {
    const ordered = route.flatMap(cli => candidates.filter(c => c.cli === cli));
    const signedIn = ordered.filter(c => c.installed && c.signedIn === true);
    if (!signedIn.length) return { agent: null, reason: `no agent CLI is installed and signed in (${route.join(', ')})`, verdicts: {} };
    const label = c => `${c.id}${c.signIn ? ` on ${c.signIn}` : ''}`;
    // Another turn on a sign-in its provider refused would be refused in the same words, until a person signs it in again.
    const refused = signedIn.filter(c => c.refused);
    const installed = signedIn.filter(c => !c.refused);
    const no = refused.length ? `; not ${refused.map(c => `${label(c)} (${c.refused.why})`).join(', ')}: the provider refuses that account, until it is signed in again` : '';
    if (!installed.length) return { agent: null, reason: `every agent CLI signed in here is refused by its provider${no}`, verdicts: {} };
    // The account's usage policy first: a sign-in at or over its own cap is not a candidate. Its plan is not at the
    // provider's limit, so the terms rule below does not hold the provider's other sign-ins back.
    const verdicts = Object.fromEntries(installed.map(c => [c.id, usageAllows({ cli: c.cli, signIn: c.signIn, policy, limits, now })]));
    const capped = installed.filter(c => !verdicts[c.id].allowed);
    const usable = installed.filter(c => verdicts[c.id].allowed);
    const over = capped.length ? `; not ${capped.map(c => `${label(c)} (${verdicts[c.id].why})`).join(', ')}: the usage policy` : '';
    if (!usable.length) return { agent: null, reason: `every signed-in agent CLI is held back by the usage policy${over}${no}`, verdicts };
    const pick = chooseUsable({ installed, usable, strategy, limits, prefer, now, label });
    return { ...pick, reason: `${pick.reason}${over}${no}`, verdicts };
}
/** The routing among the sign-ins the usage policy allows; a sign-in at the provider's limit holds its provider back whether the policy allows it or not. */
function chooseUsable({ installed, usable, strategy, limits, prefer, now, label }) {
    const room = c => headroom(limits[signInKey(c.cli, c.signIn)], now);
    const full = installed.filter(c => room(c) === 0);
    const held = full.filter(CONSUMER);
    const refused = usable.filter(c => c.id !== prefer && room(c) !== 0 && held.some(h => h.cli === c.cli && h.signIn !== c.signIn));
    const open = usable.filter(c => room(c) !== 0 && !refused.includes(c));
    const not = refused.length ? `; not ${refused.map(label).join(', ')}: another sign-in of the same provider, which is never used to get past a limit` : '';
    if (!open.length) return { agent: null, reason: `every signed-in agent CLI is at its plan's limit (${full.map(label).join(', ')})${not}` };
    if (prefer && open.some(c => c.id === prefer)) return { agent: prefer, reason: 'the thread\'s agent, with room left on its sign-in' };
    let pick, why;
    if (strategy === 'headroom') {
        const known = open.filter(c => room(c) !== null).sort((a, b) => room(b) - room(a));
        pick = known[0] ?? open[0];
        why = room(pick) !== null ? `the most of its plan left (${Math.round(room(pick) * 100)}%)` : 'first in your route; no plan limits known yet';
    }
    else {
        pick = open[0];
        why = full.length ? 'first in your route not at its limit' : 'first signed-in agent in your route';
    }
    if (!full.length) return { agent: pick.id, reason: why };
    const moved = held.length && !held.some(h => h.cli === pick.cli) ? 'another provider' : null;
    return { agent: pick.id, reason: `${why}${moved ? `, moved to ${moved}` : ''} (${full.map(label).join(', ')} at its limit${not})` };
}

// ── the usage policy ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How to ask a CLI for its plan's usage with no turn spent (docs/agent-clis.md § the usage policy): `argv`, the lines
 * to write on stdin (`input`: kept open until `done(line)`; null: stdin is closed at once), and the longest it may take.
 * Claude Code: its own `/usage` command, headless (the result line's `usage_report.rate_limits`: no model call, no
 * cost). Codex: its app server's `account/rateLimits/read` (JSON-RPC on stdio; the server answers only while its stdin
 * is open). Gemini CLI reports no plan usage: null.
 */
export function usageProbe(cli) {
    if (cliOf(cli).id === 'claude') return { argv: ['-p', '/usage', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'], input: null, done: line => line.includes('"type":"result"'), timeoutMs: 30_000 };
    if (cli === 'codex') return {
        argv: ['app-server'],
        input: [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'commandagi', version: '1' } } }, { jsonrpc: '2.0', method: 'initialized' }, { jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: null }].map(m => JSON.stringify(m)),
        done: line => { try { return JSON.parse(line)?.id === 2; } catch { return false; } },
        timeoutMs: 30_000,
    };
    return null;
}
/**
 * What a usage probe printed → a limit event (the shape a turn reports, `source: 'usage'`), or null when it said none
 * (pure). Claude's kinds: `session` (the five-hour window) → `five_hour`, `weekly_all` → `seven_day`, `weekly_scoped`
 * (one model's weekly window) → `seven_day_<model>`. Codex names its windows by length (300 min, 10080 min).
 */
export function usageReading(cli, text) {
    const parsed = String(text ?? '').split('\n').filter(l => l.trim().startsWith('{')).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    if (cliOf(cli).id === 'claude') {
        const limits = parsed.map(j => j.usage_report?.rate_limits?.limits).findLast(Array.isArray);
        if (!limits) return null;
        const slug = s => String(s ?? 'model').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        const windows = limits.flatMap(l => {
            const window = l?.kind === 'session' ? 'five_hour' : l?.kind === 'weekly_all' ? 'seven_day' : l?.kind === 'weekly_scoped' ? `seven_day_${slug(l.scope?.model?.display_name)}` : null;
            const t = typeof l?.resets_at === 'string' ? Date.parse(l.resets_at) : NaN;
            return window && Number.isFinite(l.percent) ? [defined({ window, used: l.percent / 100, resetsAt: Number.isFinite(t) ? new Date(t).toISOString() : undefined })] : [];
        });
        return windows.length ? { type: 'limit', status: windows.some(w => w.used >= 1) ? 'rejected' : 'allowed', windows, source: 'usage' } : null;
    }
    if (cli === 'codex') {
        const r = parsed.find(j => j.id === 2)?.result?.rateLimits;
        if (!r || typeof r !== 'object') return null;
        const windows = [r.primary, r.secondary].filter(w => w && typeof w === 'object').map(w => defined({ window: Number.isFinite(w.windowDurationMins) ? windowName(w.windowDurationMins) : 'window', used: Number.isFinite(w.usedPercent) ? w.usedPercent / 100 : undefined, resetsAt: iso(w.resetsAt) ?? undefined }));
        return windows.length ? defined({ type: 'limit', status: r.rateLimitReachedType ? 'rejected' : 'allowed', windows, plan: typeof r.planType === 'string' ? r.planType : undefined, source: 'usage' }) : null;
    }
    return null;
}

/** The windows a usage policy caps, and the reported windows each covers (one model's own weekly window is weekly too). */
export const POLICY_WINDOWS = Object.freeze({ fiveHour: w => w === 'five_hour', weekly: w => w === 'seven_day' || w.startsWith('seven_day_') });
/** A reading older than this is stale: the host asks the CLI again before it decides (asking spends no turn). */
export const READING_MAX_AGE_MS = 15 * 60_000;
const POLICY_PATTERN = /^[a-z0-9*][a-z0-9._@+*-]{0,299}$/;
/** Whether a value is an `agents.usagePolicy`: { "<sign-in name or glob>": { weekly?, fiveHour? } }, each cap a fraction 0 … 1. */
export function usagePolicyOk(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 200) return false;
    return Object.entries(v).every(([k, caps]) => POLICY_PATTERN.test(k) && !!caps && typeof caps === 'object' && !Array.isArray(caps) && Object.keys(caps).length > 0 &&
        Object.entries(caps).every(([w, c]) => Object.hasOwn(POLICY_WINDOWS, w) && typeof c === 'number' && c >= 0 && c <= 1));
}
/** The name a policy matches a sign-in by: its name, or `<cli>-default` for the CLI's default home. */
export const policyName = (cli, signIn = null) => signIn ?? `${cliOf(cli).id}-default`;
const globMatch = (pattern, name) => new RegExp(`^${pattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name);
/**
 * The caps of one sign-in (pure): the most specific entry of the policy that matches its name. The name itself wins;
 * else the glob with the most characters that are not `*`, then the fewest `*`, then the first in text order.
 * → { pattern, caps } or null.
 */
export function usageCaps(policy, name) {
    if (!policy || typeof policy !== 'object') return null;
    if (Object.hasOwn(policy, name)) return { pattern: name, caps: policy[name] };
    const literal = p => p.replace(/\*/g, '').length, stars = p => p.length - literal(p);
    const hits = Object.keys(policy).filter(p => p.includes('*') && globMatch(p, name)).sort((a, b) => literal(b) - literal(a) || stars(a) - stars(b) || (a < b ? -1 : 1));
    return hits.length ? { pattern: hits[0], caps: policy[hits[0]] } : null;
}
const pct = x => `${Math.round(x * 100)}%`;
/**
 * Whether the usage policy lets a sign-in take a turn now (pure). `limit`: its last reading (a turn's limit event or a
 * usage probe's, with `at`); `caps`: usageCaps's. Each cap below 1, by its window:
 *   - a fresh reading (at most READING_MAX_AGE_MS old) with windows of that kind still in force: the most used of them
 *     against the cap; at or over the cap is refused;
 *   - a fresh reading with no window of that kind at all (Codex on a plan with a weekly window only): the cap holds
 *     nothing, and the verdict says so;
 *   - no reading, or windows that reset since the reading: unknown, which is allowed (owner, 2026-10-26: unknown usage
 *     never stops a member). A reading that shows a window at or over its cap refuses whatever its age. Readings merge
 *     window by window (`mergeLimit`), so a turn's event naming one window leaves the others' last use in force.
 * A cap of 1 leaves the provider's own limit to hold (the routing's "at its limit"). → { allowed, pattern?, window?,
 * used?, cap?, reading: 'fresh' | 'stale' | 'none', why }.
 */
export function usageVerdict({ limit, caps, now = Date.now() }) {
    if (!caps) return { allowed: true, reading: limit ? 'fresh' : 'none', why: 'no usage policy names this sign-in' };
    const age = limit?.at ? now - Date.parse(limit.at) : Infinity;
    const reading = !limit ? 'none' : age <= READING_MAX_AGE_MS ? 'fresh' : 'stale';
    // Unknown usage never stops a member (owner, 2026-10-26: "ignore/don't allow the inability to read usage/limits
    // prevent you from using the claude-cli/codex-cli agents"): a cap refuses only on a reading that shows the window at
    // or over it, whatever the reading's age; no reading, or a window that reset since it was read, is allowed.
    if (!limit) return { allowed: true, pattern: caps.pattern, reading, why: `no reading of this sign-in's usage yet (${caps.pattern}): allowed, the caps hold once a reading arrives` };
    const notes = [];
    let close = null;
    for (const [window, cap] of Object.entries(caps.caps)) {
        if (!(cap < 1)) continue;
        const all = (limit.windows ?? []).filter(w => POLICY_WINDOWS[window](String(w.window)));
        if (!all.length) { notes.push(`the CLI reports no ${window} window`); continue; }
        const live = all.filter(w => (!w.resetsAt || Date.parse(w.resetsAt) > now) && Number.isFinite(w.used));
        if (!live.length) { notes.push(`the ${window} window reset since it was read`); continue; }
        const used = Math.max(...live.map(w => w.used));
        if (used >= cap) return { allowed: false, pattern: caps.pattern, window, cap, reading, used, why: `${window} usage ${pct(used)} is at or over its cap of ${pct(cap)} (${caps.pattern})` };
        if (!close || cap - used < close.cap - close.used) close = { window, used, cap };
    }
    return { allowed: true, pattern: caps.pattern, ...(close ?? {}), reading, why: [close ? `${close.window} usage ${pct(close.used)} is under its cap of ${pct(close.cap)} (${caps.pattern})` : `no cap below 100% (${caps.pattern})`, reading === 'stale' ? 'the reading is stale' : null, ...notes].filter(Boolean).join('; ') };
}
/** The verdict for one sign-in of a CLI (`signIn` null: its default home): its caps against its last reading. */
export const usageAllows = ({ cli, signIn = null, policy, limits = {}, now = Date.now() }) => usageVerdict({ limit: limits[signInKey(cli, signIn)] ?? null, caps: usageCaps(policy, policyName(cli, signIn)), now });
/**
 * The record of one decision of the usage policy: an event of the instance's `agent-turns` stream, before the prompt it
 * allows or in place of the turn it refuses, with the reading it was based on.
 */
export function policyEvent(turn, { cli, signIn = null, verdict, limit = null }) {
    return checkTurnRecord(defined({
        src: 'operator', kind: 'event', event: 'policy', turn, cli, signIn: signIn ?? undefined, decision: verdict.allowed ? 'allowed' : 'refused',
        pattern: verdict.pattern, window: verdict.window, used: verdict.used, cap: verdict.cap, reading: verdict.reading, why: String(verdict.why).slice(0, 500),
        read: limit ? defined({ at: limit.at, source: limit.source ?? 'turn', status: limit.status, plan: limit.plan, windows: (limit.windows ?? []).slice(0, 8) }) : undefined,
    }));
}

// ── what is recorded ─────────────────────────────────────────────────────────────────────────────────────────────

const HARNESS_ID = INSTANCE_ID;
/**
 * The run's own stream of one agent's turns (no unit: the agent is a program on this computer, acting as its
 * principal): `agent-<id>`, where `id` is a CLI's word for its base instance (`agent-claude`), an instance's id, or a
 * program harness's id.
 */
export const agentStream = id => { if (!HARNESS_ID.test(id ?? '')) throw Error(`invalid agent id ${id}`); return Object.freeze({ id: `agent-${id}`, dir: 'duplex', medium: 'records', format: 'agent-turns' }); };
const TURN = /^t-[a-z0-9]{6,32}$/;
/** A unit's address: its world's address, `#`, its uid (docs/addresses.md § units). */
const UNIT_ADDRESS = /^[a-z]+:\/\/[^\n#]{1,500}#[a-z0-9][a-z0-9-]{0,79}$/;
/**
 * The browser tab a tool call acted on (a Chrome host's `tab:<id>` channel, a cdp-tab session): its id on that browser,
 * its title and its url as the browser said them, clipped. Undefined when none of them is a string.
 */
export function toolTab(t) {
    if (!t || typeof t !== 'object') return undefined;
    const tab = defined({ id: typeof t.id === 'string' && t.id ? t.id.slice(0, 64) : undefined, title: typeof t.title === 'string' && t.title ? t.title.slice(0, 200) : undefined, url: typeof t.url === 'string' && t.url ? t.url.slice(0, 2000) : undefined });
    return Object.keys(tab).length ? tab : undefined;
}
const TAB_CHANNEL = /^tab:([^\s]{1,64})$/;
/**
 * What a platform tool call on a machine acted on (docs/agent-clis.md § tools on a unit), from the machine's placement
 * and the call's own fields, read by their schema: `{ unit, name?, tab? }`. `placed` is `{ unit, name?, channels? }`
 * (`channels`: `[{ channelId, label }]`, the machine's announced channels; a Chrome host labels a `tab:<id>` channel
 * with the tab's title). The tab is the `tab:<id>` channel the call names (`channelId`, or its payload's), else the one
 * its answer names (`stream_tab`, `open_tab`, a frame's channel), and `open_tab`'s url. Null when nothing is placed.
 */
export function machineTarget(placed, tool, input = {}, result = null) {
    if (!placed || typeof placed.unit !== 'string' || !UNIT_ADDRESS.test(placed.unit)) return null;
    const str = v => (typeof v === 'string' && v ? v : undefined);
    const payload = input?.payload && typeof input.payload === 'object' ? input.payload : {};
    const r = result && typeof result === 'object' ? result : {};
    const inner = r.result && typeof r.result === 'object' ? r.result : {};
    const asked = str(input?.channelId) ?? str(payload.channelId);
    // The answer that names a tab: open_tab's and stream_tab's say its title and url beside its channel (host-core client.ts).
    const tabbed = [r, r.answer, inner, inner.answer, r.frameAfter].filter(o => o && typeof o === 'object' && TAB_CHANNEL.test(str(o.channelId) ?? ''));
    const said = tabbed.find(o => str(o.title)) ?? tabbed[0] ?? null;
    const answered = str(said?.channelId);
    const channel = [asked, answered].find(c => c && TAB_CHANNEL.test(c));
    const opens = input?.action === 'open_tab' || tool === 'open_tab';
    const label = channel ? (Array.isArray(placed.channels) ? placed.channels : []).find(c => c?.channelId === channel)?.label : undefined;
    const fromAnswer = channel && channel === answered ? said : null;
    const tab = toolTab({ id: channel ? TAB_CHANNEL.exec(channel)[1] : undefined, title: str(fromAnswer?.title) ?? label, url: str(fromAnswer?.url) ?? (opens ? str(payload.url) ?? str(input?.url) : undefined) });
    return defined({ unit: placed.unit, name: str(placed.name)?.slice(0, 120), tab });
}
/** The machine fields of a tool or tool-result event: `unit`, and beside it only, its name then and the tab. */
const machineFields = e => ({ unit: e.unit, unitName: e.unit && typeof e.unitName === 'string' && e.unitName ? e.unitName.slice(0, 120) : undefined, tab: e.unit ? toolTab(e.tab) : undefined });
/**
 * A subagent is working until the CLI says it is done, failed or stopped; one the CLI said nothing of by the end of its
 * turn is unknown. Nothing else is claimed of it.
 */
export const SUBAGENT_STATES = Object.freeze(['working', 'done', 'failed', 'stopped', 'unknown']);
/**
 * The prompt, written BEFORE the CLI starts: who sent it (`by`), to which principal and CLI, on which model and effort
 * and sign-in (its name) or API route (`via`) and the account that pays for it (`account`, `<service>/<account>`:
 * `agents.routeAccounts`), in what permission mode, resuming which session, and the SHA-256 of exactly what went in on
 * stdin (the words are in the conversation).
 */
export function promptCommand({ turn, by, agent, cli, mode, session, model, effort, signIn, via, account, stdinSha256, handover = false, digest, route, exit }) {
    if (signIn !== undefined && signIn !== null && !SIGN_IN_NAME.test(signIn)) throw Error(`invalid sign-in name ${signIn}`);
    if (via !== undefined && via !== null && !API_ROUTES[via]) throw Error(`no API route ${via}`);
    if (account !== undefined && account !== null && !ACCOUNT_ID.test(account)) throw Error(`invalid account id ${account}`);
    return checkTurnRecord(defined({ src: 'operator', kind: 'command', verb: 'prompt', turn, by, agent, cli, mode, session: session ?? undefined, model: model ?? undefined, effort: effort ?? undefined, signIn: signIn ?? undefined, via: via ?? undefined, account: account ?? undefined, stdinSha256, handover: handover || undefined, digest: digest ?? undefined, route: route ?? undefined, exit: exit ?? undefined }));
}
/**
 * The prompt to a program harness (an agent with no model), written BEFORE the program decides anything: who sent it,
 * to which principal and harness, the SHA-256 of the text, and the skills of its repertoire with each file's SHA-256
 * (so the turn can be run again against the same skills).
 */
export function programPrompt({ turn, by, agent, harness, textSha256, model }) {
    return checkTurnRecord(defined({ src: 'operator', kind: 'command', verb: 'prompt', turn, by, agent, harness, textSha256, model }));
}
/**
 * The prompt to a model loop in a page (a scene's agent: runtime/adapters/sim-agents.js), written BEFORE its first model
 * call: who sent it, the agent principal, the API route it runs on (`via`) and its model there, and the SHA-256 of the
 * text. Each model call's tokens and cost follow as `usage` events, each tool call as `tool` and `tool-result`.
 */
export function loopPrompt({ turn, by, agent, via, model, textSha256 }) {
    if (!API_ROUTES[via]) throw Error(`no API route ${via}`);
    return checkTurnRecord(defined({ src: 'operator', kind: 'command', verb: 'prompt', turn, by, agent, loop: 'scene', via, model, textSha256 }));
}
/** A stop asked of a running turn (safing: always allowed to whoever may speak in the thread). The host records it before it sends it. */
export const stopCommand = ({ turn, by, reason }) => checkTurnRecord({ src: 'operator', kind: 'command', verb: 'stop', turn, by, ...(reason ? { reason: String(reason).slice(0, 300) } : {}) });
/** What the CLI reported, as a record of the stream (inputs and outputs clipped: the stream is a record, not a dump). */
export function turnEvent(turn, e) {
    switch (e.type) {
        case 'session': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'session', turn, session: String(e.session).slice(0, 200), model: e.model }));
        // What the agent said between its steps (a piece still coming is not a record: the whole message is). The
        // turn's last words are also its reply, the note in the chat; a thread shows them once (thread-socket.js).
        // `parent`: a subagent's own words, steps and answers name the subagent (§ subagents): its work, not the turn's agent's.
        case 'text': return e.partial || typeof e.text !== 'string' || !e.text.trim() ? null : checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'text', turn, text: e.text.slice(0, 20000), parent: e.parent }));
        // `unit`: the unit the tool commands, by its address (`<world address>#<uid>`), when the host knows it (§ tools on a unit).
        // `unitName`, `tab`: the machine's name then, and the browser tab the call acted on, when it was one (§ tools on a unit).
        case 'tool': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'tool', turn, name: String(e.name).slice(0, 200), id: e.id, input: e.input === undefined ? undefined : clip(e.input, 4000), parent: e.parent, ...machineFields(e) }));
        // A subagent of the CLI's own (§ subagents): the call that dispatched it, its name, and whether it is working or ended.
        case 'agent': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'agent', turn, id: String(e.id).slice(0, 200), name: e.name === undefined ? undefined : String(e.name).slice(0, 120), state: e.state }));
        // A result may settle the machine its call acted on when only the answer names it (§ tools on a unit): a paired
        // host's session, a tab open_tab opened.
        case 'tool-result': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'tool-result', turn, id: e.id, ok: !!e.ok, output: e.output === undefined ? undefined : clip(e.output, 2000), parent: e.parent, ...machineFields(e) }));
        case 'usage': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'usage', turn, input: e.input, output: e.output, cached: e.cached, costUsd: e.costUsd }));
        // What each name in `agents.network.allow` resolved to for this turn (names change; the record says what was opened).
        // The thread's sources the turn's prompt named (thread-sources.js sourcesRecord): files, usable connections, and
        // each connection refused to the member with why. Written before the prompt, as the policy's decision is.
        case 'sources': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'sources', turn, files: e.files, connections: e.connections, refused: e.refused, machines: e.machines }));
        case 'network': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'network', turn, names: e.names.slice(0, 200) }));
        // The startup files the turn made or repointed, which the host undid (runtime/local-host/startup-guard.mjs).
        case 'undone': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'undone', turn, paths: e.paths.slice(0, 50).map(p => defined({ path: String(p.path).slice(0, 400), was: p.was, link: p.link === undefined ? undefined : String(p.link).slice(0, 400), trash: p.trash === undefined ? undefined : String(p.trash).slice(0, 400) })) }));
        case 'limit': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'limit', turn, status: e.status, plan: e.plan, windows: (e.windows ?? []).slice(0, 8) }));
        // What a program harness did, step by step: what it perceived, how it parsed, what it derived, planned or induced.
        case 'step': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'step', turn, step: String(e.step).slice(0, 40), detail: e.detail === undefined ? undefined : clipped(e.detail, 4000) }));
        case 'script': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'script', turn, id: e.id, path: String(e.path).slice(0, 400), sha256: e.sha256, input: e.input === undefined ? undefined : clip(e.input, 4000) }));
        // One call of a single-task model (docs/system-one.md): what was asked, before it is sent; then what served it and what it answered.
        case 'model': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'model', turn, id: e.id, model: String(e.model).slice(0, 200), task: e.task, route: e.route ?? undefined, inputSha256: e.inputSha256, input: e.input === undefined ? undefined : clipped(e.input, 4000) }));
        case 'model-result': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'model-result', turn, id: e.id, ok: !!e.ok, route: e.route, account: e.account, served: e.served, ms: e.ms, usage: e.usage, output: e.output === undefined ? undefined : clipped(e.output, 4000) }));
        case 'script-result': return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'script-result', turn, id: e.id, ok: !!e.ok, output: e.output === undefined ? undefined : clip(e.output, 2000) }));
        default: return null;
    }
}
/**
 * A sign-in's credential was emptied or spent, and the host brought it back from the copies it keeps beside the
 * sign-in: which kept copy worked and when it was kept (never the credential itself). An event of the run's agent
 * stream, written as the turn ends.
 */
export function signInEvent(turn, { signIn, restored, at = null }) {
    if (!SIGN_IN_NAME.test(signIn ?? '')) throw Error(`invalid sign-in name ${signIn}`);
    return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'signin', turn, signIn, restored: String(restored).slice(0, 200), keptAt: at ?? undefined }));
}
/** The turn's outcome: done (the CLI said it finished), failed (it said it failed, or would not start), unknown (it ended without saying). */
export function turnOutcome({ turn, state, error, exit }) {
    if (!['done', 'failed', 'unknown', 'stopped'].includes(state)) throw Error('a turn ends done, failed, stopped or unknown');
    return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: state, turn, error: error ? String(error).slice(0, 1000) : undefined, exit: Number.isInteger(exit) ? exit : undefined }));
}
/** A sign-in its provider refused, as a record of the turn's stream, written after the outcome: the CLI's own words. */
export function refusalEvent({ turn, cli, signIn, why }) {
    if (!AGENT_CLIS[cli]) throw Error(`unknown agent CLI ${cli}`);
    if (signIn !== undefined && signIn !== null && !SIGN_IN_NAME.test(signIn)) throw Error(`invalid sign-in name ${signIn}`);
    return checkTurnRecord(defined({ src: 'operator', kind: 'event', event: 'refused', turn, cli, signIn: signIn ?? undefined, why: String(why).slice(0, 300) }));
}
export function checkTurnRecord(r) {
    if (!r || r.src !== 'operator') throw Error('an agent-turns record is written by the host (src operator)');
    if (!TURN.test(r.turn ?? '')) throw Error(`invalid turn id ${r.turn}`);
    if (r.kind === 'command') {
        if (!['prompt', 'stop'].includes(r.verb)) throw Error('the commands of an agent-turns stream are prompt and stop');
        if (!ACTOR_PRINCIPAL.test(r.by ?? '')) throw Error('a command names the principal that sent it (by)');
        if (r.verb === 'prompt' && r.loop !== undefined) {
            if (r.loop !== 'scene' || !ACTOR_PRINCIPAL.test(r.agent ?? '') || !API_ROUTES[r.via] || typeof r.model !== 'string' || r.cli !== undefined) throw Error('a prompt to a scene\'s agent names the agent principal, its route and its model');
            if (!/^[0-9a-f]{64}$/.test(r.textSha256 ?? '')) throw Error('a prompt carries the SHA-256 of what went in');
        }
        else if (r.verb === 'prompt' && r.harness !== undefined) {
            if (!ACTOR_PRINCIPAL.test(r.agent ?? '') || !HARNESS_ID.test(r.harness) || r.cli !== undefined) throw Error('a prompt to a program names the agent principal and its harness');
            if (!/^[0-9a-f]{64}$/.test(r.textSha256 ?? '')) throw Error('a prompt carries the SHA-256 of what went in');
        }
        else if (r.verb === 'prompt') {
            if (!ACTOR_PRINCIPAL.test(r.agent ?? '') || !AGENT_CLIS[r.cli]) throw Error('a prompt names the agent principal and its CLI');
            if (!['read', 'edit', 'full'].includes(r.mode)) throw Error('a prompt names the permission mode');
            if (!/^[0-9a-f]{64}$/.test(r.stdinSha256 ?? '')) throw Error('a prompt carries the SHA-256 of what went in');
        }
        return r;
    }
    if (r.kind !== 'event') throw Error('an agent-turns record is a command or an event');
    const toolish = r.event === 'tool' || r.event === 'tool-result';
    if (toolish && r.unit !== undefined && !UNIT_ADDRESS.test(r.unit)) throw Error(`a ${r.event} event's unit is a unit's address: <world address>#<uid>`);
    if (toolish && r.unit === undefined && (r.unitName !== undefined || r.tab !== undefined)) throw Error(`a ${r.event} event names a machine's name or a tab only with its unit`);
    if (r.event === 'agent' && (typeof r.id !== 'string' || !r.id || !SUBAGENT_STATES.includes(r.state))) throw Error(`a subagent event names the call that dispatched it (id) and its state: ${SUBAGENT_STATES.join(', ')}`);
    if (r.parent !== undefined && (!(toolish || r.event === 'text') || typeof r.parent !== 'string' || !r.parent)) throw Error('a subagent\'s own text, tool or tool-result names the subagent (parent)');
    return r;
}

/**
 * Fold one agent stream's records into turns, in order (pure): { turn, by, agent, cli | harness, signIn?, mode, at, state,
 * session?, tools, steps, usage?, error? }. A prompt with no outcome after it is `unknown`: never done, and never not done.
 */
export function foldTurns(records) {
    const turns = new Map();
    for (const r of records ?? []) {
        if (r.kind === 'command' && r.verb === 'prompt') turns.set(r.turn, defined({ turn: r.turn, by: r.by, agent: r.agent, cli: r.cli, signIn: r.signIn, harness: r.harness, via: r.via, model: r.model, mode: r.mode, at: r.t, state: 'unknown', tools: 0, steps: 0, session: r.session || undefined }));
        const t = turns.get(r.turn);
        if (!t || r.kind !== 'event') continue;
        if (r.event === 'session') t.session = r.session;
        else if (r.event === 'tool' || r.event === 'script') t.tools++;
        else if (r.event === 'model') t.calls = (t.calls ?? 0) + 1;
        else if (r.event === 'step') t.steps++;
        else if (r.event === 'usage') t.usage = defined({ input: r.input, output: r.output, cached: r.cached, costUsd: r.costUsd });
        else if (r.event === 'limit') t.limit = { status: r.status, windows: r.windows ?? [], ...(r.plan ? { plan: r.plan } : {}), at: r.t };
        else if (r.event === 'refused') t.refusal = { why: r.why, at: r.t };
        else if (['done', 'failed', 'unknown', 'stopped'].includes(r.event)) { t.state = r.event; if (r.error) t.error = r.error; t.ended = r.t; }
    }
    return [...turns.values()];
}
/**
 * The session to resume for an agent in a thread: the last turn of that principal on that sign-in that reported one
 * (pure). A session lives in the CLI's home, so another sign-in cannot resume it.
 */
export const lastSession = (turns, agent, signIn = null) => turns.filter(t => t.agent === agent && (t.signIn ?? null) === signIn && t.session).at(-1)?.session ?? null;
/**
 * Two readings of one sign-in's plan, merged window by window (pure). A reading may name only some windows (Claude
 * Code's turn event names the one window it is about, with no use), so replacing the whole reading would lose the
 * weekly use a usage probe showed. Each window keeps its own time (`at`); of two readings of one window the newer
 * wins, but a newer window with no `used` keeps the older one's use until that window resets. A window past its reset
 * is dropped. The rest of the reading (status, plan, source) is the newer reading's, over the older one's.
 */
export function mergeLimit(prev, next, now = Date.now()) {
    if (!next) return prev ?? null;
    if (!prev) prev = { windows: [] };
    const time = x => Date.parse(x.at ?? 0) || 0;
    const [older, newer] = time(next) >= time(prev) ? [prev, next] : [next, prev];
    const stamp = (l, w) => ({ ...w, at: w.at ?? l.at ?? new Date(now).toISOString() });
    const byName = new Map();
    for (const l of [older, newer]) for (const w of l.windows ?? []) {
        const mine = stamp(l, w), had = byName.get(String(w.window));
        if (!had) { byName.set(String(w.window), mine); continue; }
        if (time(mine) < time(had)) continue;
        byName.set(String(w.window), Number.isFinite(mine.used) || !Number.isFinite(had.used) ? mine : { ...mine, used: had.used });
    }
    const windows = [...byName.values()].filter(w => !w.resetsAt || Date.parse(w.resetsAt) > now);
    return { ...older, ...newer, windows };
}
/** The latest limit each sign-in reported across turns (pure): { signInKey: limit }, the readings merged window by window. */
/**
 * The sign-ins their providers refused, across turns (pure): { signInKey: { why, at } } for each sign-in whose refusal
 * no later turn answered. A turn that ends done is the provider's answer. A sign-in made again is not read here: its
 * newer credential says so (`refusalLive`).
 */
export function lastRefusals(turns) {
    const out = {};
    for (const t of turns.filter(x => x.cli).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
        const key = signInKey(t.cli, t.signIn ?? null);
        if (t.refusal) out[key] = { why: t.refusal.why, at: t.refusal.at ?? t.at };
        else if (t.state === 'done') delete out[key];
    }
    return out;
}
export function lastLimits(turns, now = Date.now()) {
    const out = {};
    for (const t of turns.filter(x => x.limit && x.cli).sort((a, b) => Date.parse(a.limit.at) - Date.parse(b.limit.at))) {
        const key = signInKey(t.cli, t.signIn ?? null);
        out[key] = mergeLimit(out[key], t.limit, now);
    }
    return out;
}
