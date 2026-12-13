/**
 * THE TRACE JUDGE (docs/scripts.md § a run's trace judge): a small model reads a thread's events in windows and
 * says which of them are errors of a known kind. Each verdict is a record of the thread's run that cites the events it
 * judges by their ids. Pure: what the events are, what a window holds, what the model is asked, how its answer is read,
 * and how the spend is bounded. The host (runtime/local-host/trace-judge.mjs) reads the streams, calls the model and
 * writes the records.
 *
 * The judge is a model. Nothing here reads a person's or an agent's words: the events go to the model as they are, and
 * only the model's answer, JSON by the schema it is given, is parsed (AGENTS.md § code).
 *
 *   event id   `<stream>@<replica>#<seq>`: the strand folder of the record and its seq, unique in a run
 *   window     `focus` events to judge and up to `context` events before them, shown but not judged again
 *   verdict    { error, cites: [event id], why }: the first cite is the event that is the error, and it is a focus event
 */

/** The errors the judge looks for: what the model is told each one is. */
export const ERROR_KINDS = Object.freeze({
    'ignored-result': 'the agent acts as if a tool result had not said what it said: a later call or edit goes against, or does not take into account, a fact the result showed (a name already taken, a file that is not there, a refusal). Cite the call or edit that ignored it first, then the result.',
    'contradicted-claim': 'the agent says something (a message, a reply, a summary) that a tool result in the window contradicts: it says a check passed that failed, a file was written that was not, a number the result does not give. Cite the message first, then the result that contradicts it.',
    'repeated-failure': 'the agent makes the same call again after it failed, with nothing changed in between that could make it pass, and it fails again the same way. Cite the repeated call first, then the earlier failed call or result.',
});
export const ERROR_IDS = Object.freeze(Object.keys(ERROR_KINDS));

/** The judge's own stream in the thread's run. */
export const JUDGE_STREAM = Object.freeze({ id: 'judge', dir: 'out', medium: 'records', format: 'trace-verdicts' });

/** Who says the judge's notes in a thread: `agent:trace-judge@<host>`. Its own messages are never judged. */
export const JUDGE_PRINCIPAL_PREFIX = 'agent:trace-judge@';

/** The setting's default (`agents.traceJudge`, settings.js): a cheap model, and the most one thread's judge may spend. */
export const TRACE_JUDGE_DEFAULTS = Object.freeze({ model: 'deepseek/deepseek-v4.1-flash', maxCostUsdPerThread: 0.05, focus: 16, context: 12, profile: 'schema', fallback: 'plain' });
/**
 * How a call is made (measured: docs/scripts.md § a run's trace judge). `maxTokens` bounds thinking and answer
 * together; `reasoning` is OpenRouter's `reasoning` object (turned off here: the answer is a short list of cites);
 * `format` is `json_object` or `json_schema` (TRACE_VERDICTS_SCHEMA, enforced by the provider).
 */
export const JUDGE_PROFILES = Object.freeze({
    schema: Object.freeze({ maxTokens: 2000, reasoning: Object.freeze({ enabled: false }), format: 'json_schema' }),
    plain: Object.freeze({ maxTokens: 2000, reasoning: Object.freeze({ enabled: false }), format: 'json_object' }),
});
/** The JSON schema of the judge's answer, for a provider that enforces one (`response_format: json_schema`). */
export const TRACE_VERDICTS_SCHEMA = Object.freeze({
    type: 'object', additionalProperties: false, required: ['verdicts'],
    properties: { verdicts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['error', 'cites', 'why'], properties: { error: { type: 'string', enum: ERROR_IDS }, cites: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } } } } },
});
const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._:~-]+$/;
export function traceJudgeOk(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const known = ['model', 'maxCostUsdPerThread', 'focus', 'context', 'profile', 'fallback'];
    if ([v.profile, v.fallback].some(p => p !== undefined && p !== null && !Object.hasOwn(JUDGE_PROFILES, p))) return false;
    if (Object.keys(v).some(k => !known.includes(k))) return false;
    if (v.model !== undefined && !(typeof v.model === 'string' && MODEL_ID.test(v.model) && v.model.length <= 120)) return false;
    if (v.maxCostUsdPerThread !== undefined && !(typeof v.maxCostUsdPerThread === 'number' && v.maxCostUsdPerThread > 0 && v.maxCostUsdPerThread <= 10)) return false;
    if (v.focus !== undefined && !(Number.isInteger(v.focus) && v.focus >= 2 && v.focus <= 64)) return false;
    if (v.context !== undefined && !(Number.isInteger(v.context) && v.context >= 0 && v.context <= 64)) return false;
    return true;
}
export const traceJudgeSettings = v => ({ ...TRACE_JUDGE_DEFAULTS, ...Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => x !== undefined)) });

/** A verdict's key in the judge's record: the call that made it and the event it cites first. */
export const verdictKey = v => `${v.judge}:${v.cites[0]}`;

export const eventId = (strandDir, seq) => `${strandDir}#${seq}`;
const clip = (s, n) => { const t = typeof s === 'string' ? s : JSON.stringify(s); return t === undefined ? undefined : t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * A run's streams (strands.mjs readStreams: [{ stream, order: [{ replica, seq, hlc, record }] }]) → the thread's events
 * a judge reads, in the thread's one order (by clock): the prompts and stops, each tool call and its result, each
 * single-task model call and its answer, each message, and each turn's outcome. Usage, limits and policies are the
 * host's bookkeeping, not the agent's acts, and the judge's own stream is never judged.
 * → [{ id, at, hlc, kind, ... }]
 */
export function threadEvents(streams) {
    const out = [];
    for (const s of streams ?? []) {
        if (s.stream === JUDGE_STREAM.id) continue;
        const agent = s.stream.startsWith('agent-') ? s.stream.slice(6) : null;
        if (!agent && s.stream !== 'chat') continue;
        const calls = new Map();
        for (const { replica, seq, hlc, record: r } of s.order ?? []) {
            const id = eventId(`${s.stream}@${replica}`, seq), base = { id, at: r.t, hlc };
            let e = null;
            if (s.stream === 'chat') { if (r.kind === 'note' && typeof r.text === 'string' && !String(r.from ?? '').startsWith(JUDGE_PRINCIPAL_PREFIX)) e = { kind: 'message', from: r.by ?? r.from, text: clip(r.text, 2000) }; }
            else if (r.kind === 'command') e = { kind: r.verb === 'stop' ? 'stop' : 'prompt', agent: `agent:${agent}`, by: r.by };
            else if (r.event === 'tool' || r.event === 'script') { e = { kind: 'tool', agent: `agent:${agent}`, name: r.name ?? r.path, input: clip(r.input, 1500) }; if (r.id) calls.set(r.id, id); }
            else if (r.event === 'tool-result') e = { kind: 'result', agent: `agent:${agent}`, of: calls.get(r.id), ok: r.ok, output: clip(r.output, 1500) };
            else if (r.event === 'model') { e = { kind: 'tool', agent: `agent:${agent}`, name: `model ${r.model} ${r.task ?? ''}`.trim(), input: clip(r.input, 1500) }; if (r.id) calls.set(r.id, id); }
            else if (r.event === 'model-result') e = { kind: 'result', agent: `agent:${agent}`, of: calls.get(r.id), ok: r.ok, output: clip(r.output, 1500) };
            else if (['done', 'failed', 'stopped', 'unknown'].includes(r.event)) e = { kind: 'outcome', agent: `agent:${agent}`, state: r.event, error: clip(r.error, 300) };
            if (e) out.push(Object.fromEntries(Object.entries({ ...base, ...e }).filter(([, v]) => v !== undefined)));
        }
    }
    return out.sort((a, b) => (a.hlc ?? a.at ?? '').localeCompare(b.hlc ?? b.at ?? '') || a.id.localeCompare(b.id));
}

/** What the judge's own records say it already did: the events it judged, its verdicts, and what it spent. */
export function judgeState(records) {
    const verdicts = [], noted = new Set(), focusOf = new Map(), failed = new Map(), judged = new Set();
    let spentUsd = 0, dearestUsd = 0, capped = false;
    for (const r of records ?? []) {
        if (r.event === 'judge') focusOf.set(r.id, r.focus ?? []);
        else if (r.event === 'judge-result') {
            const c = r.usage?.costUsd ?? 0, focus = focusOf.get(r.id) ?? [];
            spentUsd += c; dearestUsd = Math.max(dearestUsd, c);
            // A window is judged when a call answered it, or when it went unanswered in two rounds (a primary call and
            // its fallback each): an unanswered window is tried again in the next round, never taken for judged.
            if (r.ok) for (const id of focus) judged.add(id);
            else if (r.unanswered) { const n = (failed.get(focus[0]) ?? 0) + 1; failed.set(focus[0], n); if (n >= UNANSWERED_ROUNDS) for (const id of focus) judged.add(id); }
        }
        else if (r.event === 'verdict') verdicts.push(r);
        else if (r.event === 'capped') capped = true;
        else if (r.event === 'noted') noted.add(r.verdict);
    }
    return { judged, verdicts, noted, spentUsd, dearestUsd, capped };
}
/** The rounds a window may go unanswered, each a primary call and one retry with the fallback profile. */
export const UNANSWERED_ROUNDS = 2;

/**
 * The windows still to judge: the events no earlier window had in its focus, `focus` at a time, each with up to
 * `context` events before it. A window is judged when it is full, or when `final` (the thread is still: judge the rest).
 */
export function pendingWindows(events, judged, { focus, context }, { final = true } = {}) {
    const out = [];
    let i = 0;
    while (i < events.length) {
        if (judged.has(events[i].id)) { i++; continue; }
        const start = i, ids = [];
        while (i < events.length && ids.length < focus && !judged.has(events[i].id)) ids.push(events[i++].id);
        if (ids.length < focus && !final) break;
        out.push({ context: events.slice(Math.max(0, start - context), start), focus: events.slice(start, start + ids.length) });
    }
    return out;
}

const line = e => {
    const head = `[${e.id}]`;
    switch (e.kind) {
        case 'message': return `${head} message from ${e.from}: ${e.text}`;
        case 'prompt': return `${head} prompt to ${e.agent} from ${e.by}`;
        case 'stop': return `${head} stop of ${e.agent} by ${e.by}`;
        case 'tool': return `${head} ${e.agent} calls ${e.name}: ${e.input ?? ''}`;
        case 'result': return `${head} result${e.of ? ` of ${e.of}` : ''} (${e.ok ? 'ok' : 'failed'}): ${e.output ?? ''}`;
        case 'outcome': return `${head} ${e.agent}'s turn ended ${e.state}${e.error ? `: ${e.error}` : ''}`;
        default: return `${head} ${JSON.stringify(e)}`;
    }
};

/** The chat messages a window is sent as. */
export function judgeMessages(window) {
    const kinds = ERROR_IDS.map(k => `- ${k}: ${ERROR_KINDS[k]}`).join('\n');
    const system = [
        'You judge the trace of a software agent. You find errors of these kinds, and only these:',
        kinds,
        'Rules:',
        '- Judge only the FOCUS events. The CONTEXT events came before; use them as evidence, never as the error.',
        '- The first id in "cites" is a FOCUS event that is the error. Then cite the events that show it is an error.',
        '- Cite only ids that appear in the trace, exactly as written.',
        '- A failed result alone is not an error. A retry after a change is not a repeated failure. A message that agrees with the results is not a contradicted claim.',
        '- Report an error only when the events show it. When there is none, answer an empty list.',
        'Answer one JSON object and nothing else: {"verdicts":[{"error":"<kind>","cites":["<id>", "..."],"why":"<one short sentence>"}]}',
    ].join('\n');
    const user = [
        'CONTEXT:', ...(window.context.length ? window.context.map(line) : ['(none)']),
        '', 'FOCUS:', ...window.focus.map(line),
    ].join('\n');
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** The answer's JSON: an object, alone or in a fenced block. */
function jsonOf(text) {
    const s = String(text ?? '').trim();
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s);
    return JSON.parse(fenced ? fenced[1] : s);
}

/**
 * The model's answer → { verdicts, refused }. A verdict is kept only when its kind is known, every cite is an id of
 * the window, its first cite is a focus event, and it says why. Nothing is read as close: a verdict that is not what
 * the schema says is refused with the reason, and the refusal is recorded beside the call.
 */
export function readVerdicts(text, window) {
    let doc;
    try { doc = jsonOf(text); }
    catch { return { verdicts: [], refused: [{ why: 'the answer is not JSON' }] }; }
    if (!doc || !Array.isArray(doc.verdicts)) return { verdicts: [], refused: [{ why: 'the answer has no verdicts list' }] };
    const inWindow = new Set([...window.context, ...window.focus].map(e => e.id)), focus = new Set(window.focus.map(e => e.id));
    const verdicts = [], refused = [];
    for (const v of doc.verdicts.slice(0, 32)) {
        const cites = Array.isArray(v?.cites) ? [...new Set(v.cites.filter(c => typeof c === 'string'))] : [];
        const why = typeof v?.why === 'string' ? v.why.trim().slice(0, 400) : '';
        if (!ERROR_IDS.includes(v?.error)) refused.push({ why: `unknown error kind ${clip(v?.error, 60)}` });
        else if (!cites.length || cites.some(c => !inWindow.has(c))) refused.push({ why: `cites an event outside the window (${clip(cites.filter(c => !inWindow.has(c)).join(', ') || 'none', 120)})` });
        else if (!focus.has(cites[0])) refused.push({ why: `the first cite ${cites[0]} is not a focus event` });
        else if (!why) refused.push({ why: 'no reason given' });
        else verdicts.push({ error: v.error, cites: cites.slice(0, 8), why });
    }
    return { verdicts, refused };
}

/**
 * A verdict that says again what another said: the same kind over events they both cite. One build run three times
 * is one repeated failure, whichever window or answer names its second and third runs.
 */
export const sameVerdict = (a, b) => a.error === b.error && a.cites.some(c => b.cites.includes(c));

/**
 * Whether one more call may start: the spend so far and the dearest call so far must stay within the thread's cap, so
 * a call never starts that could pass it by more than its own price.
 */
export const mayCall = (state, cap) => state.spentUsd + state.dearestUsd <= cap && state.spentUsd < cap;

/**
 * The note a verdict sends to the thread, and whom it is for. The agent that made the error is the writer of the first
 * cited event: an agent strand `agent-<id>@<replica>#<seq>` is `agent:<id>`, a message is its sender. `members` are the
 * thread's agent principals (`agent:<id>@<host>`): the one with that id is the address. → { to: ref | null, text }
 */
export function verdictNote(verdict, events, members = []) {
    const byId = new Map((events ?? []).map(e => [e.id, e]));
    const first = byId.get(verdict.cites[0]);
    let who = first?.kind === 'message' ? first.from : first?.agent ?? null;
    if (typeof who === 'string' && !who.includes('@') && who.startsWith('agent:')) who = members.find(m => m.startsWith(`${who}@`)) ?? who;
    const cites = verdict.cites.join(', ');
    const text = `Trace judge: ${verdict.error} at ${verdict.cites[0]}. ${verdict.why} Cited: ${cites}. This is a note, not an order: check the events, and fix the error if it is one.`;
    return { to: typeof who === 'string' && /^agent:[A-Za-z0-9._@:+-]{1,128}$/.test(who) ? who : null, text };
}

/**
 * A judge's verdicts against the errors planted in a replayed thread (an evaluation, not a run's record):
 * planted [{ error, accept: [event id] }] → { tp, fp, fn, duplicates, precision, recall }. A verdict finds a planted
 * error when the kinds agree and its first cite is one of the events the error accepts.
 */
export function scoreVerdicts(verdicts, planted) {
    const found = new Set();
    let fp = 0, duplicates = 0;
    for (const v of verdicts) {
        const k = planted.findIndex(p => p.error === v.error && p.accept.includes(v.cites[0]));
        if (k < 0) fp++;
        else if (found.has(k)) duplicates++;
        else found.add(k);
    }
    const tp = found.size, fn = planted.length - tp;
    return { tp, fp, fn, duplicates, precision: tp + fp ? tp / (tp + fp) : null, recall: planted.length ? tp / planted.length : null };
}
