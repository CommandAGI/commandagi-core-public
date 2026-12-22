/**
 * THE LOOP OF A MODEL AGENT WITH TOOLS (docs/agent-clis.md § an agent in a scene; docs/maker.md § the engineering job):
 * the model calls tools until it answers without a call. Pure: the model is a `chat` function and the tools are
 * functions, so the engineering jobs run it on a host (runtime/local-host/model-agent.mjs gives their `chat`) and a
 * page runs it for the agents of a simulated scene (runtime/adapters/sim-agents.js).
 */
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };
/** What a turn cut off at its token limit is told, by default: the engineering steps write large files. */
const CUT_OFF = 'Your answer was cut off at the token limit, so none of its tool calls ran. Write a large file in parts: write_file a first part, then edit_file to add the rest.';

/** What stands in for a long answer the model has read and answered after. */
export const DROPPED = '{"dropped":"read in an earlier turn and dropped to keep the conversation short: call the tool again to see it"}';

/**
 * How long the answered `drop` answers grow (characters) before they are dropped, all at once. A drop changes the
 * conversation where the dropped answer is, so the provider's cache is written again from there: Anthropic reads a
 * cached prefix at a twentieth of the input's price and writes one at 1.25 times (twice, kept an hour). Dropped each
 * turn, the custom board's agent on dev (ej_85f1da9b3b714f9e9768, 2026-11-13) wrote about 1.3 million tokens to the
 * cache in 94 turns, and 22 turns read no cached prefix at all ($7.45 of its $12.10); the same turns with a stable
 * prefix cost about $3.23 (est., from its `model_calls` rows at the catalog's prices). Each answer it dropped, it also asked for again. Kept until they
 * are this long, the answers are read from the cache, and the cache is written again once a batch.
 */
export const DROP_AT = 100_000;

/** Return the index of the latest append-only compaction checkpoint in `convo`, or -1. */
function latestCompactionIndex(convo) {
    for (let i = convo.length - 1; i >= 0; i--) {
        const m = convo[i];
        if (m && m.role === 'system' && m.kind === 'compaction')
            return i;
    }
    return -1;
}

/**
 * Slice the active window sent to the model from the latest append-only compaction checkpoint onward while keeping
 * any leading standing system message and preserving every entry of `convo` untouched.
 */
export function activeWindow(convo) {
    const cpIdx = latestCompactionIndex(convo);
    if (cpIdx === -1)
        return convo;
    const cp = convo[cpIdx];
    const hasLeadingSystem = cpIdx > 0 && convo[0]?.role === 'system' && convo[0]?.kind !== 'compaction';
    const after = Number.isInteger(cp.compactsThroughIdx)
        ? Math.max(0, Math.min(cp.compactsThroughIdx + 1, cpIdx))
        : cpIdx + 1;
    return [
        ...(hasLeadingSystem ? [convo[0]] : []),
        cp,
        ...convo.slice(after, cpIdx),
        ...convo.slice(cpIdx + 1),
    ];
}

/**
 * Append a compaction checkpoint once the answered `drop` tool results after the latest checkpoint (every tool answer
 * before the last assistant turn, longer than 1,000 characters) together reach `at` characters or more. Earlier
 * entries in `convo` are never mutated in place, so the full history stays intact and the provider's prefix cache
 * stays stable between checkpoints. → how many tool results were compacted.
 */
export function dropRead(convo, drop, at = DROP_AT) {
    if (!drop.size)
        return 0;
    const cpIdx = latestCompactionIndex(convo);
    const start = cpIdx === -1
        ? 0
        : Number.isInteger(convo[cpIdx].compactsThroughIdx)
            ? convo[cpIdx].compactsThroughIdx + 1
            : cpIdx + 1;
    const names = new Map(convo.flatMap(m => (m.tool_calls ?? []).map(c => [c.id, c.function?.name])));
    const last = convo.map(m => m.role).lastIndexOf('assistant');
    const old = [];
    for (let i = start; i < last; i++) {
        const m = convo[i];
        if (m.role === 'tool' && drop.has(names.get(m.tool_call_id)) && String(m.content).length > 1000)
            old.push(i);
    }
    if (old.reduce((n, i) => n + String(convo[i].content).length, 0) < at)
        return 0;
    const compactsThroughIdx = last - 1;
    const toolNames = [...new Set(old.map(i => names.get(convo[i].tool_call_id)).filter(Boolean))];
    convo.push({
        role: 'system',
        kind: 'compaction',
        compactsThroughIdx,
        droppedCount: old.length,
        content: `Compacted ${old.length} earlier tool result(s) (${toolNames.join(', ') || 'tool'}) through message index ${compactsThroughIdx} to keep the conversation short. ${DROPPED}`,
    });
    return old.length;
}

/** Default per-turn tool-round ceiling for interactive/autonomous agent loops. */
export const DEFAULT_TOOL_ROUNDS = 24;

/** Default number of remaining turns at which a wrap-up warning is injected. */
export const DEFAULT_WARN_BEFORE_TURNS = 2;

/**
 * THE LOOP: `task` (the first user message) under `system`, the model calling `tools` ({ name: { description,
 * parameters, run(args) } }) until it answers without a call, `maxTurns` turns, `capUsd` spent, or the clock passes
 * `deadline` (ms since the epoch). Each turn's calls
 * run in order, but a run of tools marked `parallel` (lookups that change nothing) runs at once; a tool's error goes
 * back to the model as its answer. `messages` carries a conversation on (a round's findings are the next user
 * message). `drop`: the tools whose answers are dropped from the conversation once the model has answered after them
 * (a gate's findings, a library page), a batch at a time (DROP_AT). `edge` is where the loop runs (./engineering-edge.mjs):
 * each model call is one of its steps and each turn's tool calls another, and the clock is its clock, so in the
 * Workflow a turn is never asked twice and a replay rebuilds the conversation from the steps' answers. With
 * `stepTools` false each tool makes its own steps (the lead's tools run subagents). `signal`: aborted, the loop stops
 * before its next model call (`stopped: 'stopped'`). `cutOff`: what a turn cut off at its token limit is told.
 * `warnBeforeTurns`: when `maxTurns - turns === warnBeforeTurns` (and `maxTurns > warnBeforeTurns`), injects a concise
 * system wrap-up notice so the agent checkpoints cleanly instead of getting blindsided. `onTruncate`: optional async
 * hook called when the turn cap is hit so callers can schedule a paced continuation wake instead of stranding the
 * thread in `holding`.
 * → { messages, turns, usd, text, stopped, truncated, continuation }.
 */
export async function runAgent({ chat, system, task, tools, messages = null, step = 'agent', maxTurns = 120, capUsd = 30, deadline = Infinity, maxTokens = 32_000, drop = [], log = () => { }, edge = DIRECT, stepTools = true, signal = null, cutOff = CUT_OFF, warnBeforeTurns = DEFAULT_WARN_BEFORE_TURNS, onTruncate = null }) {
    const specs = Object.entries(tools).map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.parameters } }));
    const convo = messages ?? [{ role: 'system', content: system }];
    convo.push({ role: 'user', content: task });
    let usd = 0, turns = 0, text = '', stopped = 'answered', truncated = false, warned = false, continuation = null;
    for (; ;) {
        if (turns >= maxTurns) {
            stopped = `the turn limit (${maxTurns})`;
            truncated = true;
            if (typeof onTruncate === 'function')
                continuation = await onTruncate({ turns, maxTurns, usd, text, messages: convo, step });
            break;
        }
        if (usd > capUsd) {
            stopped = `the spend cap ($${capUsd})`;
            break;
        }
        if (edge.now() > deadline) {
            stopped = 'the time limit';
            break;
        }
        if (signal?.aborted) {
            stopped = 'stopped';
            break;
        }
        if (!warned && warnBeforeTurns > 0 && Number.isFinite(maxTurns) && maxTurns > warnBeforeTurns && (maxTurns - turns) === warnBeforeTurns) {
            warned = true;
            convo.push({
                role: 'system',
                kind: 'turn_limit_warning',
                content: `Notice: ${warnBeforeTurns} tool round(s) remain before the per-turn cap (${maxTurns}). Finish active edits, checkpoint state, or prepare for automatic continuation.`,
            });
        }
        turns++;
        dropRead(convo, new Set(drop));
        const answer = await edge.step(`${step} model`, () => chat({ messages: activeWindow(convo), tools: specs, maxTokens, step }));
        usd += typeof answer.usage?.cost === 'number' ? answer.usage.cost : 0;
        const choice = answer.choices?.[0] ?? {};
        const msg = choice.message ?? {};
        const calls = msg.tool_calls ?? [];
        text = String(msg.content ?? '');
        if (choice.finish_reason === 'length') {
            // A turn cut off at its token limit leaves its tool calls unfinished: none of them runs.
            convo.push({ role: 'assistant', content: text || '(cut off)' });
            convo.push({ role: 'user', content: cutOff });
            log(`${step} turn ${turns}: cut off at the token limit`);
            continue;
        }
        convo.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls } : {}) });
        if (!calls.length)
            break;
        log(`${step} turn ${turns} ($${usd.toFixed(2)}): ${calls.map(c => `${c.function?.name}${['read_file', 'write_file', 'edit_file'].includes(c.function?.name) ? ` ${parsed(c.function?.arguments || '{}')?.path ?? ''}` : ''}`).join(', ')}`);
        // A turn's tools are one step, unless each tool makes its own steps (the lead's: each runs a subagent).
        const runTools = async () => {
            const one = async call => {
                const name = call.function?.name;
                const args = parsed(call.function?.arguments || '{}');
                let result;
                try {
                    if (!tools[name])
                        throw Error(`no tool ${name}`);
                    if (args === null)
                        throw Error('the arguments were not JSON (an answer cut off?): call the tool again, with a shorter text');
                    result = await tools[name].run(args);
                }
                catch (e) {
                    result = { error: e.message };
                }
                return { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result ?? null).slice(0, 80_000) };
            };
            // Lookups side by side: on dev a turn of four parts searches took 69 s, one host container after another.
            const out = [];
            for (let i = 0; i < calls.length;) {
                let j = i;
                while (j < calls.length && tools[calls[j].function?.name]?.parallel)
                    j++;
                if (j > i) {
                    out.push(...await Promise.all(calls.slice(i, j).map(one)));
                    i = j;
                }
                else
                    out.push(await one(calls[i++]));
            }
            return out;
        };
        const answers = stepTools ? await edge.step(`${step} tools`, runTools) : await runTools();
        convo.push(...answers);
    }
    return { messages: convo, turns, usd, text, stopped, truncated, ...(continuation !== null ? { continuation } : {}) };
}

/** The edge of a loop run in this process with no job: each step is its body, now. */
export const DIRECT = Object.freeze({ step: (_name, fn) => fn(), now: () => Date.now() });
