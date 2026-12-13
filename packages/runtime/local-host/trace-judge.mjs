/**
 * THE TRACE JUDGE ON THIS HOST (docs/scripts.md § a run's trace judge): a script of one thread's own events. It
 * reads the run's streams, sends each window of events it has not judged to a small model through one of the person's
 * accounts of OpenRouter (`openrouter.API_KEY`, docs/services.md), and appends what the model found to the run's
 * `judge@<host>` strand (format `trace-verdicts`):
 *
 *   judge         before the call: its id, the model, the focus event ids, the context's size, the SHA-256 of the input
 *   judge-result  after it: ok, the account and the model that served it, ms, tokens and cost, the verdicts kept and
 *                 the ones refused with why (or the route's error)
 *   verdict       one error: its kind, the event ids it cites (the error first), why, the judge call and the model
 *   noted         a verdict's note to the thread, recorded before it is posted (noteVerdicts below)
 *   capped        the thread's spend reached `agents.traceJudge.maxCostUsdPerThread`: no call starts after it
 *
 * The strand is the script's whole state: what was judged, what was found, what was spent. A judge started again
 * goes on from it. A window that got no message is asked once more with the fallback profile; if that fails too it is
 * recorded `unanswered` and tried again in the next round, and given up after two rounds (UNANSWERED_ROUNDS).
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateRun, openStream, streamPaths } from '../../domain/world/streams.js';
import { ROUTES } from '../../domain/world/system-one.js';
import { memoryMarks, runWithAccounts, unavailableText } from '../../domain/world/services.js';
import { JUDGE_STREAM, JUDGE_PRINCIPAL_PREFIX, TRACE_VERDICTS_SCHEMA, threadEvents, judgeState, pendingWindows, judgeMessages, readVerdicts, sameVerdict, mayCall, traceJudgeSettings, verdictNote, verdictKey, JUDGE_PROFILES } from '../../domain/world/trace-judge.js';
import { appendStrand, readStreams, readStream } from './strands.mjs';
import { hostSlug } from '../../domain/world/agent-clis.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const ROUTE = ROUTES.openrouter;

/**
 * Judge what a thread's run holds and has not been judged.
 *   runDir     the run's folder (`<root>/runs/<id>`)
 *   replica    this host's id: the judge writes only its own strand
 *   settings   `agents.traceJudge` as merged (model, maxCostUsdPerThread, focus, context)
 *   accounts   (service) → the person's accounts of that service (services.js Account[]); never logged or written
 *   final      false: leave a window that is not full for a later round (a thread still moving)
 *   baseUrl    an origin that replaces OpenRouter's (a stand-in in a test)
 * → { events, windows, verdicts: [verdict records written], spentUsd, capped }
 */
export async function judgeThread({ runDir, replica, settings, accounts, final = true, fetch: fetchImpl = fetch, baseUrl = null, marks = memoryMarks(), now = () => Date.now(), timeoutMs = 120000, log = () => { } }) {
    const conf = traceJudgeSettings(settings);
    const run = validateRun(JSON.parse(await readFile(path.join(runDir, 'run.json'), 'utf8')));
    const p = streamPaths(run.id, null, JUDGE_STREAM.id, replica, 'records', null, runDir);
    const meta = p.meta, records = p.records;
    const state = judgeState((await readStream(runDir, JUDGE_STREAM.id)).records);
    const events = threadEvents(await readStreams(runDir));
    const windows = pendingWindows(events, state.judged, conf, { final });
    const written = [];
    if (!windows.length) return { events: events.length, windows: 0, verdicts: written, spentUsd: round(state.spentUsd), capped: state.capped };
    await mkdir(path.dirname(meta), { recursive: true });
    const stream = await readFile(meta, 'utf8').catch(() => null);
    if (stream === null) await writeFile(meta, JSON.stringify(openStream(run, null, JUDGE_STREAM, new Date(now()).toISOString()), null, 2) + '\n');
    const append = r => appendStrand(records, { src: 'operator', kind: 'event', ...r }, { now });
    const held = await accounts(ROUTE.service) ?? [];
    let done = 0;
    for (const w of windows) {
        if (!mayCall(state, conf.maxCostUsdPerThread)) {
            if (!state.capped) await append({ event: 'capped', spentUsd: round(state.spentUsd), capUsd: conf.maxCostUsdPerThread, left: events.length - state.judged.size });
            state.capped = true;
            log(`[judge] ${run.id}: spent $${round(state.spentUsd)} of $${conf.maxCostUsdPerThread}; no more calls`);
            break;
        }
        const messages = judgeMessages(w), focus = w.focus.map(e => e.id);
        done++;
        let answered = null;
        // The window is asked with the profile, and once more with the fallback when that gave no message.
        const names = [conf.profile, conf.fallback].filter(Boolean);
        for (const [attempt, name] of names.entries()) {
            if (attempt && !mayCall(state, conf.maxCostUsdPerThread)) break;
            const profile = JUDGE_PROFILES[name], id = `j-${randomBytes(6).toString('hex')}`, model = conf.model;
            // Recorded before it is sent: what is asked of which model, over which events.
            await append({ event: 'judge', id, model, profile: name, attempt: attempt + 1, route: ROUTE.id, focus, context: w.context.length, inputSha256: sha(JSON.stringify(messages)) });
            const started = now(), last = attempt === names.length - 1;
            let answer;
            try { answer = await call({ model: conf.model, profile, messages, accounts: held, marks, base: baseUrl, fetchImpl, now, timeoutMs }); }
            catch (e) {
                await append({ event: 'judge-result', id, ok: false, ms: now() - started, error: String(e.message).slice(0, 300), ...(last ? { unanswered: true } : {}) });
                log(`[judge] ${run.id}: ${e.message}`);
                continue;
            }
            const usage = answer.usage;
            state.spentUsd += usage.costUsd ?? 0;
            state.dearestUsd = Math.max(state.dearestUsd, usage.costUsd ?? 0);
            // A call that ended with no message (its tokens spent on reasoning, a provider's empty answer) cost what it cost.
            if (answer.text === null) {
                await append({ event: 'judge-result', id, ok: false, account: answer.account, served: answer.served, ms: now() - started, usage, error: `the model answered no message (finish: ${answer.finish ?? 'none'})`, ...(last ? { unanswered: true } : {}) });
                continue;
            }
            answered = { answer, id, model };
            const { verdicts, refused } = readVerdicts(answer.text, w);
            const fresh = [];
            for (const v of verdicts) if (![...state.verdicts, ...fresh].some(o => sameVerdict(o, v))) fresh.push(v);
            await append({ event: 'judge-result', id, ok: true, account: answer.account, served: answer.served, ms: now() - started, usage, verdicts: fresh.length, ...(verdicts.length > fresh.length ? { repeats: verdicts.length - fresh.length } : {}), ...(refused.length ? { refused } : {}) });
            for (const v of fresh) {
                const r = await append({ event: 'verdict', error: v.error, cites: v.cites, why: v.why, judge: id, model, served: answer.served });
                state.verdicts.push(r);
                written.push(r);
            }
            break;
        }
        if (answered) for (const e of focus) state.judged.add(e);
    }
    return { events: events.length, windows: done, verdicts: written, spentUsd: round(state.spentUsd), capped: state.capped };
}
/**
 * One window to the model and back, writing nothing (a measurement, scripts/agents/trace-judge-real.mjs): the same
 * call and the same reading of the answer as a judged thread's.
 * -> { verdicts, refused, usage, served } or { verdicts: [], refused: [], error, usage? }
 */
export async function askJudge({ window, settings, accounts, fetch: fetchImpl = fetch, baseUrl = null, marks = memoryMarks(), now = () => Date.now(), timeoutMs = 120000 }) {
    const conf = traceJudgeSettings(settings), held = await accounts(ROUTE.service) ?? [], messages = judgeMessages(window);
    const tries = [];
    let usage = null;
    for (const name of [conf.profile, conf.fallback].filter(Boolean)) {
        let answer;
        try { answer = await call({ model: conf.model, profile: JUDGE_PROFILES[name], messages, accounts: held, marks, base: baseUrl, fetchImpl, now, timeoutMs }); }
        catch (e) { tries.push({ profile: name, error: String(e.message).slice(0, 300) }); continue; }
        const cost = (usage?.costUsd ?? 0) + (answer.usage.costUsd ?? 0);
        usage = { ...answer.usage, costUsd: cost };
        if (answer.text === null) { tries.push({ profile: name, error: `the model answered no message (finish: ${answer.finish ?? 'none'})`, costUsd: answer.usage.costUsd }); continue; }
        return { ...readVerdicts(answer.text, window), usage, served: answer.served, profile: name, tries };
    }
    return { verdicts: [], refused: [], usage, tries, error: tries.at(-1).error };
}
const round = x => Math.round(x * 1e8) / 1e8;

/** The request a profile makes. */
export function requestBody({ model, profile, messages }) {
    const format = profile.format === 'json_schema' ? { type: 'json_schema', json_schema: { name: 'trace_verdicts', strict: true, schema: TRACE_VERDICTS_SCHEMA } } : { type: 'json_object' };
    return { model, messages, temperature: 0, max_tokens: profile.maxTokens, ...(profile.reasoning ? { reasoning: profile.reasoning } : {}), response_format: format, usage: { include: true } };
}

/** One chat completion on OpenRouter with the first account that can serve; a limited or refused account moves to the next. */
async function call({ model, profile, messages, accounts, marks, base, fetchImpl, now, timeoutMs }) {
    const keys = accounts.map(a => a.fields?.API_KEY).filter(Boolean);
    const scrub = s => { let t = String(s ?? ''); for (const k of keys) if (k.length >= 6) t = t.split(k).join('[key]'); return t.slice(0, 300); };
    const out = await runWithAccounts({
        service: ROUTE.service, accounts, marks, needs: [ROUTE.need], now, repeatable: true,
        async call(account) {
            let res, body;
            try {
                res = await fetchImpl(`${base ?? ROUTE.base}${ROUTE.paths.chat}`, { method: 'POST', headers: { authorization: `Bearer ${account.fields.API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(requestBody({ model, profile, messages })), signal: AbortSignal.timeout(timeoutMs) });
                body = await res.text();
            }
            catch (e) { throw Error(`${ROUTE.label} did not answer (${e?.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : scrub(e?.cause?.code ?? e?.message)})`); }
            return { value: { status: res.status, ok: res.ok, body }, answer: { status: res.status, headers: Object.fromEntries(res.headers ?? []), body } };
        },
    });
    if (out.unavailable) throw Error(unavailableText(out.unavailable));
    const { status, ok, body } = out.value;
    let json = null;
    try { json = JSON.parse(body); } catch { /* an error page */ }
    if (!ok) throw Error(`${ROUTE.label} answered ${status}: ${scrub(json?.error?.message ?? body)}`);
    const choice = json?.choices?.[0], text = typeof choice?.message?.content === 'string' && choice.message.content.trim() ? choice.message.content : null;
    const u = json?.usage ?? {};
    return { text, finish: choice?.finish_reason ?? choice?.error?.message?.slice(0, 120) ?? null, account: out.account.id, served: typeof json.model === 'string' ? json.model.slice(0, 120) : model, usage: { input: u.prompt_tokens ?? null, output: u.completion_tokens ?? null, costUsd: typeof u.cost === 'number' ? u.cost : null, costFrom: typeof u.cost === 'number' ? 'route' : 'unknown' } };
}

/**
 * `commandagi judge <run folder> [--follow] [--every 30s]`: judge a thread's run on this computer, with the merged
 * `agents.traceJudge` of the global and user levels and the person's OpenRouter accounts (the host's secret store,
 * then the environment). `--follow` judges each full window as the thread grows, and the rest once a round finds
 * nothing new; it stops on a signal or at the thread's cap.
 */
export async function judgeCli(argv, { userDir, globalDir, hostId, write, env = process.env, fetch: fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    const named = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--every');
    if (named.length > 1) throw Error(`judge takes one run folder: ${named.length} are named (${named.join(', ')}); run it once for each`);
    if (!named.length) throw Error('commandagi judge <run folder> [--follow] [--every 30s]');
    const runDir = path.resolve(named[0]);
    const { mergeSettings, parseJsonc } = await import('../../domain/world/settings.js');
    const { accountsHeld, secretsPath } = await import('./secrets.mjs');
    const layer = async file => { try { return parseJsonc(await readFile(file, 'utf8')); } catch { return null; } };
    const settings = async () => mergeSettings({ global: await layer(path.join(globalDir, 'settings.json')), user: await layer(path.join(userDir, 'settings.json')) }, { folders: [] }).get('agents.traceJudge');
    const accounts = async service => (await accountsHeld(secretsPath(userDir), env))[service] ?? [];
    const every = Number(/^(\d+)s$/.exec(argv[argv.indexOf('--every') + 1] ?? '')?.[1] ?? 30) * 1000;
    const marks = memoryMarks(), log = line => process.stderr.write(`${line}\n`);
    if (!argv.includes('--follow'))
        return write(await judgeThread({ runDir, replica: hostId, settings: await settings(), accounts, fetch: fetchImpl, marks, log }));
    let stop = false, seen = -1;
    process.once('SIGINT', () => { stop = true; });
    while (!stop) {
        const now = threadEvents(await readStreams(runDir)).length;
        const out = await judgeThread({ runDir, replica: hostId, settings: await settings(), accounts, final: now === seen, fetch: fetchImpl, marks, log });
        seen = out.events;
        if (out.windows || out.verdicts.length) write(out);
        if (out.capped) break;
        await sleep(every);
    }
}

/** The principal that says the judge's notes in a thread on this host. */
export const judgePrincipal = host => `${JUDGE_PRINCIPAL_PREFIX}${hostSlug(host)}`;

/**
 * A verdict reaches the agent that made the error (docs/scripts.md § a run's trace judge): each verdict of the
 * thread's judge stream that has no `noted` record gets one short note in the thread, addressed to that agent. The
 * `noted` record is written before the post and the post is not retried: a post that failed is logged, not sent again.
 *   post   ({ run, member | members, text, by }) the thread's post door (agents.post)
 * -> [{ verdict, to, text }]
 */
export async function noteVerdicts({ runDir, address, replica, post, members = [], principal, now = () => Date.now(), log = () => { } }) {
    const run = validateRun(JSON.parse(await readFile(path.join(runDir, 'run.json'), 'utf8')));
    const state = judgeState((await readStream(runDir, JUDGE_STREAM.id)).records);
    const todo = state.verdicts.filter(v => !state.noted.has(verdictKey(v)));
    if (!todo.length) return [];
    const events = threadEvents(await readStreams(runDir));
    const records = streamPaths(run.id, null, JUDGE_STREAM.id, replica, 'records', null, runDir).records;
    const sent = [];
    for (const v of todo) {
        const { to, text } = verdictNote(v, events, members);
        await appendStrand(records, { src: 'operator', kind: 'event', event: 'noted', verdict: verdictKey(v), to: to ?? 'members', text }, { now });
        try {
            await post({ run: address, ...(to ? { member: to } : { members: true }), text, by: principal });
            sent.push({ verdict: verdictKey(v), to: to ?? 'members', text });
        }
        catch (e) { log(`[judge] ${address}: the note of ${verdictKey(v)} was not posted: ${e.message}`); }
    }
    return sent;
}

/**
 * The follower a host runs (`agents.traceJudge.follow`, docs/scripts.md § a run's trace judge): on each round it
 * judges every thread the host holds as the thread runs, a full window at a time and the rest once a round finds
 * nothing new, within `agents.traceJudge`'s cap for the thread, and notes each verdict to the thread. Rounds do not overlap.
 *   threads   () -> [{ address, runDir, members: [agent principal] }]: the threads this host holds that have not ended
 *   settings  () -> the merged settings (get('agents.traceJudge'), get('agents.traceJudge.follow'))
 */
export function createTraceJudgeFollower({ settings, threads, accounts, replica, post, host = replica, log = () => { }, now = () => Date.now(), fetch: fetchImpl = fetch, baseUrl = null, marks = memoryMarks() }) {
    const seen = new Map();
    let running = null, last = null;
    const principal = judgePrincipal(host);
    async function oneRound() {
        const s = await settings();
        const out = { at: new Date(now()).toISOString(), by: principal, on: s.get('agents.traceJudge.follow') === true, threads: [] };
        if (!out.on) return (last = out);
        for (const t of await threads().catch(e => { log(`[judge] ${e.message}`); return []; })) {
            try {
                const count = threadEvents(await readStreams(t.runDir)).length;
                const r = await judgeThread({ runDir: t.runDir, replica, settings: s.get('agents.traceJudge'), accounts, final: count === seen.get(t.runDir), fetch: fetchImpl, baseUrl, marks, now, log });
                seen.set(t.runDir, r.events);
                const noted = await noteVerdicts({ runDir: t.runDir, address: t.address, replica, post, members: t.members, principal, now, log });
                if (r.windows || noted.length) out.threads.push({ run: t.address, windows: r.windows, verdicts: r.verdicts.length, noted: noted.length, spentUsd: r.spentUsd, capped: r.capped });
            }
            catch (e) { log(`[judge] ${t.address}: ${e.message}`); out.threads.push({ run: t.address, error: e.message }); }
        }
        return (last = out);
    }
    /** One round now, or the one running. */
    const round = () => running ??= oneRound().finally(() => { running = null; });
    return { round, due: round, status: () => last, principal };
}
