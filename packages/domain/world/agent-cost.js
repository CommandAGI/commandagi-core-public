/**
 * WHAT AN AGENT COSTS AND WHAT IT DID (docs/agents.md § an agent's cost and work; pure). An agent of a CLI harness runs
 * on a sign-in: a person's subscription (Claude Max, ChatGPT Pro …) or an API key. Its cost and its work are read
 * from the records the host already keeps: the thread's `tasks` stream (claims, done with status, size and commit) and
 * the agent's own stream (prompts, usage, the plan's window readings).
 *
 * - The plan of a sign-in is a row of {@link PLANS} (a sourced price). The CLI names its plan with one word (`max`,
 *   `pro`), which can mean more than one price, so the person declares the plan once with the sign-in, in the user
 *   setting `agents.plans` (sign-in name → { plan, shared? }). A word that names one plan of its CLI needs no
 *   declaration.
 * - A sign-in that is not shared serves CommandAGI's agents only: a day of the plan for each UTC day it ran their
 *   turns, split between the agents on it by their share of the plan's weekly window that their own turns used.
 * - A sign-in that is shared (`shared`: with whom or what, such as your own Claude Code use) also serves work
 *   CommandAGI never sees. Its agents are charged only for what their own turns used: the weekly window's rise across
 *   each turn (the reading at the turn's start to its last reading), at the plan's price of one week. Never the whole
 *   plan. The account's total (a day of the plan for each day its agents ran) is shown beside it.
 * - An agent on an API route (`via`: its prompt names the route, agent-clis.js API_ROUTES) is billed by the call: the
 *   host prices each turn's tokens at the route's list prices and records that cost with the usage. Each such agent
 *   is its own row: nothing of a plan is split with it.
 * - An API-key sign-in costs what its CLI reports a turn cost (Claude Code's `total_cost_usd`). A turn of a CLI that
 *   reports no cost (Codex) is priced from its model's catalog row (the platform's `GET /models`, with its tiers); a
 *   turn with no reported cost and no priced row leaves the cost unknown, never 0.
 * - The unit of work is a task done, weighted by its size (lines changed, sublinear: a long diff is not
 *   proportionally more work) and, when a gate judged its merge, by the gate ({@link gateAfter}): a merge whose gate
 *   failed counts half (a suspect, not a proof). A blocked task is no work.
 */
import { policyName, usageCaps, cliOf } from './agent-clis.js';
import { harnessOf } from './harnesses.js';

/** One month in milliseconds: a year over twelve. */
export const MONTH_MS = 365.25 / 12 * 86400000;
const WEEK_MS = 7 * 86400000;

/**
 * The plans a CLI sign-in can be on, with their price a month in USD (checked 2026-10-23). `words`: what the CLI says
 * of its plan (`claude auth status` subscriptionType, Codex's planType). `evidence`: checked (read on the seller's own
 * page) or reported (a third party's, or the owner's word, the seller's page refused a reader).
 */
export const PLANS = Object.freeze({
    'claude-pro': { cli: 'claude', seller: 'Anthropic', name: 'Claude Pro', usdPerMonth: 20, words: ['pro'], source: 'https://claude.com/pricing', evidence: 'checked' },
    'claude-max-5x': { cli: 'claude', seller: 'Anthropic', name: 'Claude Max 5x', usdPerMonth: 100, words: ['max'], source: 'https://support.claude.com/en/articles/11049741-what-is-the-max-plan', evidence: 'checked' },
    'claude-max-20x': { cli: 'claude', seller: 'Anthropic', name: 'Claude Max 20x', usdPerMonth: 200, words: ['max'], source: 'https://support.claude.com/en/articles/11049741-what-is-the-max-plan', evidence: 'checked' },
    'chatgpt-plus': { cli: 'codex', seller: 'OpenAI', name: 'ChatGPT Plus', usdPerMonth: 20, words: ['plus'], source: 'https://openai.com/chatgpt/pricing/', evidence: 'reported' },
    'chatgpt-pro': { cli: 'codex', seller: 'OpenAI', name: 'ChatGPT Pro', usdPerMonth: 200, words: ['pro'], source: 'https://openai.com/chatgpt/pricing/', evidence: 'reported' },
    'chatgpt-business': { cli: 'codex', seller: 'OpenAI', name: 'ChatGPT Business (a seat, billed monthly)', usdPerMonth: 25, words: ['business', 'team'], source: 'https://openai.com/chatgpt/pricing/', evidence: 'reported' },
});
export const PLAN_IDS = Object.freeze(Object.keys(PLANS));

/** One entry of `agents.plans` (settings.js checks it): { plan: a PLANS id, shared?: who or what else uses the sign-in }. */
export const planEntryOk = v => !!v && typeof v === 'object' && !Array.isArray(v) && PLAN_IDS.includes(v.plan)
    && (v.shared === undefined || (typeof v.shared === 'string' && v.shared.trim().length > 0 && v.shared.length <= 120))
    && Object.keys(v).every(k => k === 'plan' || k === 'shared');

/**
 * `agents.plans` with one sign-in's plan set (a PLANS id) or removed (null), and its `shared` note kept or dropped (a
 * blank note is none). The settings page's row writes this; the result always passes `planEntryOk`.
 */
export function withPlan(plans, name, plan, shared = null) {
    const { [name]: _gone, ...rest } = plans ?? {};
    const note = typeof shared === 'string' ? shared.trim() : '';
    return plan ? { ...rest, [name]: { plan, ...(note ? { shared: note.slice(0, 120) } : {}) } } : rest;
}

/**
 * The plan of one sign-in: the declared one (`agents.plans`), else the one plan of its CLI the CLI's word names.
 * `kind` is what the host says of the sign-in (`api-key`, `consumer`, `team`). → { id, …PLANS[id], declared, shared }
 * | { id: null, apiKey: true } | { id: null, why }.
 */
export function planOf({ cli, signIn = null, word = null, kind = null, plans = {} }) {
    if (kind === 'api-key') return { id: null, apiKey: true, shared: null };
    const declared = plans?.[policyName(cli, signIn)];
    if (declared && PLANS[declared.plan]) {
        const p = PLANS[declared.plan];
        const mismatch = p.cli !== cli ? `${p.name} is not a plan of ${cli}` : word && !p.words.includes(String(word).toLowerCase()) ? `the CLI says its plan is ${word}` : null;
        return { id: declared.plan, ...p, declared: true, shared: declared.shared ?? null, ...(mismatch ? { mismatch } : {}) };
    }
    const named = word ? PLAN_IDS.filter(id => PLANS[id].cli === cli && PLANS[id].words.includes(String(word).toLowerCase())) : [];
    if (named.length === 1) return { id: named[0], ...PLANS[named[0]], declared: false, shared: null };
    return { id: null, shared: null, why: named.length ? `the CLI says ${word}, which is ${named.map(id => PLANS[id].name).join(' or ')}: say which in agents.plans` : word ? `no plan of ${cli} is called ${word}` : 'the CLI did not say its plan: declare it in agents.plans' };
}

/**
 * What one full weekly window of a plan costs in USD: a week of the plan (a month is a year over twelve). It is the
 * unit a shared sign-in's reading is priced in, and so the unit of a task's cost on that sign-in.
 */
export const planWeekUsd = plan => (plan?.usdPerMonth ? plan.usdPerMonth * WEEK_MS / MONTH_MS : null);
/**
 * What a plan's turns cost, in USD: the rise of the sign-in's weekly window across them ({@link turnsOf}), at a full
 * window's price. A shared sign-in charges its agent exactly this (`memberCosts` `spendUsd`); a dedicated one is charged
 * by the day, so its task's cost stays the account reading's. A turn with no reading before and after makes the cost
 * unknown (null), never a partial sum.
 */
export function planTurnsUsd(plan, turns) {
    const week = planWeekUsd(plan);
    if (week === null || !turns?.length || !turns.every(t => typeof t.weekly === 'number')) return null;
    return turns.reduce((s, t) => s + t.weekly, 0) * week;
}

/** `agent:a1@workstation-1` → `a1`. */
export const memberOf = principal => /^agent:([^@]+)@/.exec(principal ?? '')?.[1] ?? null;
const ms = r => Date.parse(r.t);

/**
 * The task attempts in a thread's `tasks` stream: [{ member, task, claimed, ended, outcome: done | blocked |
 * released | interrupted | open, branch, commit, size, why }]. The loop's `start` (a host that started again) or a new
 * claim of the same task interrupts an attempt that had not ended; a claim with no end is open.
 */
export function attemptsOf(records) {
    const open = new Map(), out = [];
    const key = (member, task) => `${member}\n${task}`;
    const interrupt = (k, t) => { const a = open.get(k); open.delete(k); a.ended = t; a.outcome = 'interrupted'; };
    for (const r of records ?? []) {
        const member = memberOf(r.agent), k = key(member, r.task);
        if (r.kind === 'command' && r.verb === 'start') for (const o of [...open.keys()]) interrupt(o, ms(r));
        if (r.kind === 'event' && r.event === 'claimed' && member) {
            if (open.has(k)) interrupt(k, ms(r));
            const a = { member, task: r.task, claimed: ms(r), ended: null, outcome: 'open', branch: null, commit: null, size: null, why: null };
            open.set(k, a);
            out.push(a);
        }
        else if (r.kind === 'event' && r.event === 'turn' && open.has(k)) open.get(k).branch ??= r.branch ?? null;
        else if (r.kind === 'event' && (r.event === 'done' || r.event === 'released') && open.has(k)) {
            const a = open.get(k);
            open.delete(k);
            a.ended = ms(r);
            a.outcome = r.event === 'released' ? 'released' : r.status === 'blocked' ? 'blocked' : 'done';
            a.branch = r.branch ?? a.branch;
            a.commit = r.commit ?? null;
            a.size = r.size ?? null;
            a.why = r.reason ?? null;
        }
    }
    return out;
}

const weeklyOf = r => r.event === 'limit' ? r.windows?.find(w => w.window === 'seven_day') ?? null : null;
/**
 * The turns of one agent's stream: [{ turn, from, to, signIn, model, effort, input, output, cached, costUsd, weekly }].
 * `weekly` is the rise of the plan's weekly window across the turn: its last reading in the turn less the reading at
 * its start (the reading the usage policy decided on before the prompt, else the last reading before it of the same
 * window). A window that reset inside the turn rose by its reading after the reset. Null when the turn has no reading.
 */
export function turnsOf(records) {
    const turns = new Map(), out = [];
    let last = null;
    for (const r of records ?? []) {
        const id = r.turn ?? null, w = weeklyOf(r);
        let t = id ? turns.get(id) : null;
        if (id && !t && (r.verb === 'prompt' || r.event === 'policy')) {
            t = { turn: id, from: ms(r), to: ms(r), signIn: null, model: null, effort: null, input: 0, output: 0, cached: 0, costUsd: null, start: last, startUsed: null, end: null, weekly: null };
            turns.set(id, t);
            out.push(t);
        }
        if (t) {
            t.to = Math.max(t.to, ms(r));
            // The policy's decision names the window it capped (`used`); with no cap on the weekly window it still
            // records the reading it decided on (`read`), which is where the turn started.
            if (r.event === 'policy') {
                const before = typeof r.used === 'number' && r.window === 'weekly' ? r.used : r.read?.windows?.find(w => w.window === 'seven_day')?.used;
                if (typeof before === 'number') t.startUsed ??= before;
            }
            if (r.kind === 'command' && r.verb === 'prompt') Object.assign(t, { signIn: r.signIn ?? null, model: r.model ?? null, effort: r.effort ?? null });
            // The model the CLI itself reported for the turn (Claude Code's init, or Codex's own session file): it is
            // what ran, so a turn whose prompt named none is priced from it.
            if (r.event === 'session' && typeof r.model === 'string' && r.model) t.model = r.model;
            if (r.event === 'usage') {
                t.input += r.input ?? 0; t.output += r.output ?? 0; t.cached += r.cached ?? 0;
                if (typeof r.costUsd === 'number') t.costUsd = (t.costUsd ?? 0) + r.costUsd;
            }
            if (w) t.end = w;
        }
        if (w) last = w;
    }
    for (const t of out) {
        if (t.end) {
            const startUsed = t.startUsed ?? (t.start && t.start.resetsAt === t.end.resetsAt ? t.start.used : null);
            t.weekly = startUsed === null ? (t.start && t.start.resetsAt !== t.end.resetsAt ? t.end.used : null) : Math.max(0, t.end.used - startUsed);
        }
        t.reading = t.end;
        delete t.start; delete t.startUsed; delete t.end;
    }
    return out;
}

/**
 * The catalog row of a CLI's model: `rows` are the platform's `GET /models` rows, `model` the model the turn's prompt
 * named (the CLI's own id, `gpt-5.5`). → the row, or null.
 */
export function catalogRowOf(rows, cli, model) {
    const provider = harnessOf(cliOf(cli).principal)?.provider;
    if (!provider || !model) return null;
    return (rows ?? []).find(r => r.id === `${provider}/${model}` || (r.modelProviderId === provider && r.providerModelId === model)) ?? null;
}

/**
 * Whether an idle window covers the moment `at` (a Date, or milliseconds): from `fromHour` up to `toHour` on the clock
 * of `utcOffsetHours` (`fromHour` later than `toHour` wraps midnight; equal, the whole day). `weekdays` (0 = Sunday)
 * limits the window to those days of that clock; none: every day. `dates` (`YYYY-MM-DD` on that clock) instead of the
 * hours and weekdays: the whole named days are idle (a provider's public holidays, e.g. DeepSeek's Chinese holidays).
 * The rule is core's `inIdleHours`, with the days.
 */
export function inIdleHours(window, at) {
    if (!window) return false;
    const t = at instanceof Date ? at.getTime() : Number(at);
    if (!Number.isFinite(t)) return false;
    const off = Number(window.utcOffsetHours) || 0, local = new Date(t + off * 3600000);
    if (Array.isArray(window.dates) && window.dates.length) {
        const d = `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}-${String(local.getUTCDate()).padStart(2, '0')}`;
        return window.dates.includes(d);
    }
    if (Array.isArray(window.weekdays) && window.weekdays.length && !window.weekdays.includes(local.getUTCDay())) return false;
    const hour = local.getUTCHours();
    const from = Number.isFinite(Number(window.fromHour)) ? Number(window.fromHour) : 0;
    const to = Number.isFinite(Number(window.toHour)) ? Number(window.toHour) : 0;
    return from < to ? hour >= from && hour < to : from > to ? hour >= from || hour < to : true;
}
/** An idle window's input and output prices (USD per 1M tokens) as the row's prices, or null. */
const idleOf = (window, at) => (inIdleHours(window, at) ? { input: window.input, output: window.output, cachedInput: window.cachedInput } : null);
/**
 * The prices a prompt of `prompt` tokens pays beyond the row's two: the longest-prompt tier it is over, among one
 * tier object and/or a list of them (a provider prices a request by its input tokens: all of them at that tier's
 * prices, e.g. DashScope's 32K, 128K, 256K and 1M tiers), or null when it is over none.
 */
export function longTierOf(tiers, prompt) {
    return [tiers?.long].flat().filter(t => t && prompt > t.above).reduce((best, t) => (!best || t.above > best.above ? t : best), null);
}

/**
 * A turn's tokens at a catalog row's list prices, USD; null when the row has no price. The rule is core's
 * `modelUsageCost` (packages/domain/core/src/billing.ts; the host cannot import TypeScript): a prompt over a
 * context tier's `above` (`priceTiers.long`, one tier or a list) pays that tier's prices for the whole turn; a cache
 * read pays `cachedInput`; and a turn settled when the row's idle price applies (`priceTiers.idle`) pays the idle
 * prices instead — one window, or a list of them of which the first that covers `at` holds (a provider with several
 * off-peak windows and days, e.g. DeepSeek's own prices, agent-clis.js DEEPSEEK_PRICES). `at`: the moment the tokens
 * are priced (the default now); `cachedOutsideInput`: the provider counts cache reads outside the input tokens
 * (Anthropic); OpenAI and Google count them inside.
 */
export function catalogCostUsd({ input = 0, cached = 0, output = 0 }, row, { cachedOutsideInput = false, at = new Date() } = {}) {
    if (!row || row.inputUsdPerMtok == null || row.outputUsdPerMtok == null) return null;
    const tiers = row.priceTiers ?? null;
    const prompt = input + (cachedOutsideInput ? cached : 0);
    const long = longTierOf(tiers, prompt);
    const idle = long ? null : [tiers?.idle].flat().map(w => idleOf(w, at)).find(Boolean) ?? null;
    const inPrice = long ? long.input : idle ? idle.input : row.inputUsdPerMtok, outPrice = long ? long.output : idle ? idle.output : row.outputUsdPerMtok;
    const cachedPrice = long ? long.cachedInput : idle?.cachedInput ?? tiers?.cachedInput;
    // With no cache-read price, a cache read is priced as the provider counts it: inside the input, or not at all.
    const uncached = cachedPrice == null || cachedOutsideInput ? input : input - cached;
    return (uncached * inPrice + (cachedPrice == null ? 0 : cached * cachedPrice) + output * outPrice) / 1_000_000;
}

/**
 * Each turn's cost: what the CLI reported, else its tokens at the catalog row of its model. → [{ …turn, costUsd,
 * priced: reported | catalog | null, priceWhy }]. `catalog`: the platform's rows, or null when they could not be read.
 */
export function pricedTurns(cli, turns, catalog) {
    return (turns ?? []).map(t => {
        if (t.costUsd !== null) return { ...t, priced: 'reported', priceWhy: null };
        if (!t.input && !t.output && !t.cached) return { ...t, priced: null, priceWhy: 'the CLI reported no tokens' };
        if (!t.model) return { ...t, priced: null, priceWhy: 'the turn ran the CLI\'s default model, which it did not name' };
        if (!catalog) return { ...t, priced: null, priceWhy: 'the catalog\'s prices could not be read' };
        const row = catalogRowOf(catalog, cli, t.model);
        const usd = catalogCostUsd(t, row, { cachedOutsideInput: cli === 'claude', at: t.from });
        return usd === null ? { ...t, priced: null, priceWhy: row ? `${row.id} has no price in the catalog` : `${t.model} is not in the catalog` } : { ...t, costUsd: usd, priced: 'catalog', priceWhy: null };
    });
}

/** A task's weight by its size: 1 + log2(1 + lines changed / 100); 1 when its size is not known. */
export const sizeWeight = size => (size && Number.isFinite((size.added ?? 0) + (size.removed ?? 0)) ? 1 + Math.log2(1 + ((size.added ?? 0) + (size.removed ?? 0)) / 100) : 1);
/**
 * What each gate said first after a merge at `index` of `line` (first parents, newest first), and whether the merge
 * broke it: the first conclusive verdict on the merge or a newer first-parent commit failed, and the gate's last
 * conclusive verdict before the merge passed (packages/runtime/local-host/task-gates.mjs reads both from the repository).
 * `verdicts`: { <sha>: { <gate>: 'pass' | 'fail' } }.
 */
export function gateAfter(line, index, verdicts) {
    if (index < 0) return { merged: false, gates: {}, broke: [] };
    const gates = {}, before = {};
    for (let i = index; i >= 0; i--) for (const [g, v] of Object.entries(verdicts[line[i]] ?? {})) gates[g] ??= { sha: line[i], verdict: v };
    for (let i = index + 1; i < line.length; i++) for (const [g, v] of Object.entries(verdicts[line[i]] ?? {})) before[g] ??= v;
    const broke = Object.entries(gates).filter(([g, v]) => v.verdict === 'fail' && before[g] === 'pass').map(([g]) => g);
    return { merged: true, mergedAt: line[index], gates, broke };
}
/** What a gate's verdict on a task's merge makes of its work: pass or unjudged 1, a suspect break ½. */
export const gateWeight = gate => (gate?.broke?.length ? 0.5 : 1);

const linesOf = a => (a.size ? (a.size.added ?? 0) + (a.size.removed ?? 0) : 0);
/**
 * The work of a member's attempts: the done tasks weighted by size and gate; blocked, released and the rest counted;
 * `lines` the lines changed by its done tasks, `linesMerged` those of the done tasks a gate reader found merged.
 */
export function workOf(attempts) {
    const count = o => attempts.filter(a => a.outcome === o).length;
    const done = attempts.filter(a => a.outcome === 'done');
    const work = attempts.filter(a => a.outcome === 'done').reduce((s, a) => s + sizeWeight(a.size) * gateWeight(a.gate), 0);
    // A suspect: a task done whose merge a gate judged and failed.
    const suspect = attempts.filter(a => a.outcome === 'done' && a.gate?.broke?.length).length;
    return { done: count('done'), blocked: count('blocked'), released: count('released'), interrupted: count('interrupted'), open: count('open'), suspect, work, lines: done.reduce((s, a) => s + linesOf(a), 0), linesMerged: done.filter(a => a.gate?.merged).reduce((s, a) => s + linesOf(a), 0) };
}

/**
 * Each member's cost and work over [from, to) (pure). `members`: [{ id, cli, signIn, word?, kind?, attempts, turns }]
 * (`via`: the API route its prompts name; turns from {@link turnsOf}; the turns of every member on a sign-in decide its split). `plans`: the `agents.plans`
 * setting; `policy`: `agents.usagePolicy` (its caps hold for the sign-in as a whole); `catalog`: the platform's model
 * rows that price a turn whose CLI reported no cost (null: not read). → [{ member, cli, signIn, plan, shared, basis,
 * spendUsd, accountUsd, agentWeekly, accountWeekly, caps, apiEquivalentUsd, pricing, tokens, turns, …work, usdPerTask,
 * usdPerWork, tasksPer100Usd, workPer100Usd, tasksPerUsd, linesPerUsd (lines merged), period }]. `pricing`: { reported, catalog, unknown (turns), pricedUsd,
 * why } — a turn of unknown cost makes `apiEquivalentUsd` (and an API key's spend) unknown, never a partial sum.
 */
export function memberCosts({ members, plans = {}, policy = {}, catalog = null, from = null, to }) {
    const inside = t => (from === null || t.from >= from) && t.from < to;
    const rows = members.map(m => ({ m, turns: pricedTurns(m.cli, (m.turns ?? []).filter(inside), catalog), attempts: (m.attempts ?? []).filter(a => (from === null || a.claimed >= from) && a.claimed < to) }));
    const groups = new Map();
    for (const r of rows) { const k = r.m.via ? `${r.m.via}:${r.m.id}` : policyName(r.m.cli, r.m.signIn ?? null); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const out = [];
    for (const [name, group] of groups) {
        const first = group[0].m;
        const plan = planOf({ cli: first.cli, signIn: first.signIn ?? null, word: group.map(r => r.m.word).find(Boolean) ?? null, kind: group.map(r => r.m.kind).find(Boolean) ?? null, plans });
        const all = group.flatMap(r => r.turns);
        // The period starts at the first turn on the sign-in inside [from, to): before it CommandAGI had not used the plan.
        const start = all.length ? Math.min(...all.map(t => t.from)) : from ?? to;
        // A plan is paid by the month and charged by the day: each UTC day on which the sign-in ran a turn of these agents
        // costs a day of the plan (a month is a year over twelve). A month of daily use costs the whole plan; a thread of
        // five minutes costs one day, not five minutes' worth; a day with no turn costs nothing here.
        const days = new Set(all.map(t => new Date(t.from).toISOString().slice(0, 10))).size;
        const risen = r => r.turns.reduce((s, t) => s + (t.weekly ?? 0), 0);
        const minutes = r => r.turns.reduce((s, t) => s + (t.to - t.from), 0);
        const totalRisen = group.reduce((s, r) => s + risen(r), 0), totalMinutes = group.reduce((s, r) => s + minutes(r), 0);
        const latest = all.filter(t => t.reading).sort((a, b) => a.to - b.to).at(-1)?.reading ?? null;
        const accountUsd = plan.id ? plan.usdPerMonth * days * 86400000 / MONTH_MS : null;
        // A shared plan is charged by the capacity its agents' turns used (a full weekly window is a week of the plan).
        const ours = plan.id && plan.shared ? totalRisen * planWeekUsd(plan) : accountUsd;
        const caps = usageCaps(policy, name)?.caps ?? null;
        for (const r of group) {
            const share = totalRisen > 0 ? risen(r) / totalRisen : totalMinutes > 0 ? minutes(r) / totalMinutes : 1 / group.length;
            const known = r.turns.filter(t => t.priced), unknown = r.turns.filter(t => !t.priced);
            const pricedUsd = known.reduce((s, t) => s + t.costUsd, 0);
            const apiEquivalentUsd = known.length && !unknown.length ? pricedUsd : null;
            const pricing = { reported: known.filter(t => t.priced === 'reported').length, catalog: known.filter(t => t.priced === 'catalog').length, unknown: unknown.length, pricedUsd, why: unknown[0]?.priceWhy ?? null };
            const spendUsd = plan.apiKey ? apiEquivalentUsd : ours === null ? null : ours * share;
            const w = workOf(r.attempts);
            out.push({
                member: r.m.id, cli: r.m.cli, signIn: r.m.signIn ?? null, via: r.m.via ?? null,
                plan: plan.id ? { id: plan.id, name: plan.name, seller: plan.seller, usdPerMonth: plan.usdPerMonth, source: plan.source, evidence: plan.evidence, declared: plan.declared, ...(plan.mismatch ? { mismatch: plan.mismatch } : {}) } : null,
                planWhy: plan.why ?? null, apiKey: !!plan.apiKey, shared: plan.shared ?? null,
                basis: plan.apiKey ? 'api' : !plan.id ? null : plan.shared ? 'own turns' : group.length > 1 ? 'split' : 'whole plan',
                spendUsd, accountUsd, share,
                agentWeekly: risen(r), accountWeekly: latest ? latest.used : null, weeklyResetsAt: latest?.resetsAt ?? null, caps,
                apiEquivalentUsd, pricing, turns: r.turns.length,
                tokens: { input: r.turns.reduce((s, t) => s + t.input, 0), output: r.turns.reduce((s, t) => s + t.output, 0), cached: r.turns.reduce((s, t) => s + t.cached, 0) },
                ...w,
                usdPerTask: spendUsd !== null && w.done ? spendUsd / w.done : null,
                usdPerWork: spendUsd !== null && w.work ? spendUsd / w.work : null,
                tasksPer100Usd: spendUsd ? w.done * 100 / spendUsd : null,
                workPer100Usd: spendUsd ? w.work * 100 / spendUsd : null,
                tasksPerUsd: spendUsd ? w.done / spendUsd : null,
                linesPerUsd: spendUsd ? w.linesMerged / spendUsd : null,
                period: { from: new Date(start).toISOString(), to: new Date(to).toISOString(), days },
            });
        }
    }
    return out.sort((a, b) => (a.member < b.member ? -1 : 1));
}
