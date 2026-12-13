/**
 * A MODEL AGENT WITH TOOLS, IN THIS PROCESS (docs/maker.md § the engineering job; docs/eda-engineer.md,
 * docs/firmware-engineer.md, docs/mech-engineer.md). The electronics, firmware and mechanical engineers each give a model
 * a task, a folder and tools; the model calls the tools until it stops; deterministic gates then judge the folder.
 * Nothing here reads the model's words.
 *
 * Where the model runs is a `chat` function, one of two:
 *
 *   jobChat       an engineering job's door at the maker API (`POST <door>/model`, the job's token): the platform's model
 *                 accounts pay, each call is a `model_calls` row of the job, and the job's limit holds there
 *   openRouterChat  a person's own OpenRouter account on their computer (`commandagi electronics|firmware design`,
 *                 `commandagi engineer`), from their secret store or the environment
 *
 * Both take and answer OpenAI's chat shape (what OpenRouter speaks), so a step's loop is the same either way:
 * `chat({ messages, tools, maxTokens, step })` → `{ choices: [{ message: { content, tool_calls }, finish_reason }],
 * usage: { cost, completion_tokens } }`; `messages[0]` is the system prompt.
 */
import path from 'node:path';
import { nodeFolder } from './job-folder.mjs';
import { ROUTES } from '../../domain/world/system-one.js';
import { memoryMarks, runWithAccounts, unavailableText } from '../../domain/world/services.js';

const ROUTE = ROUTES.openrouter;
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };

/**
 * The conversation with Anthropic's cache marks (OpenRouter passes them on): the system prompt and the newest two
 * messages, so each turn reads what came before from the cache instead of paying for it again.
 */
function cached(messages) {
    const mark = m => ({ ...m, content: typeof m.content === 'string' ? [{ type: 'text', text: m.content || ' ', cache_control: { type: 'ephemeral' } }] : Array.isArray(m.content) ? m.content.map((c, i, a) => (i === a.length - 1 && c.type === 'text' ? { ...c, cache_control: { type: 'ephemeral' } } : c)) : m.content });
    const last = messages.map((m, i) => i).filter(i => messages[i].role !== 'assistant').slice(-2);
    return messages.map((m, i) => (i === 0 || last.includes(i) ? mark(m) : m));
}

/** A provider's moment of overload (429, 5xx) is waited out a few times; the call is the same, nothing moves twice. */
async function patient(call, { tries = 5, waitMs = 15_000, again = /answered (429|5\d\d)/ } = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await call();
        }
        catch (e) {
            if (attempt >= tries || !again.test(e.message))
                throw e;
            await new Promise(r => setTimeout(r, waitMs * attempt));
        }
    }
}

/**
 * The person's OpenRouter accounts (`accounts`: [{ id, fields: { API_KEY } }]); a limited account moves to the next.
 * `model`: OpenRouter's id. Every raw answer goes to `record`.
 */
export function openRouterChat({ accounts, model, marks = memoryMarks(), fetchImpl = fetch, now = () => Date.now(), record = [], timeoutMs = 1_200_000 }) {
    const keys = accounts.map(a => a.fields?.API_KEY).filter(Boolean);
    const scrub = s => { let t = String(s ?? ''); for (const k of keys) if (k.length >= 6) t = t.split(k).join('[key]'); return t.slice(0, 300); };
    // A model that will not answer without reasoning gets it at low effort, once.
    let reasoning = { enabled: false };
    const once = async ({ messages, tools, maxTokens = 32_000 }) => {
        const out = await runWithAccounts({
            service: ROUTE.service, accounts, marks, needs: [ROUTE.need], now, repeatable: true,
            async call(account) {
                const res = await fetchImpl(`${ROUTE.base}${ROUTE.paths.chat}`, { method: 'POST', headers: { authorization: `Bearer ${account.fields.API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: cached(messages), ...(tools?.length ? { tools } : {}), temperature: 0, max_tokens: maxTokens, reasoning, usage: { include: true } }), signal: AbortSignal.timeout(timeoutMs) });
                const body = await res.text();
                return { value: { status: res.status, ok: res.ok, body }, answer: { status: res.status, body } };
            },
        });
        if (out.unavailable)
            throw Error(unavailableText(out.unavailable));
        const { status, ok, body } = out.value;
        const json = parsed(body);
        if (!ok || !json || json.error)
            throw Error(`${ROUTE.label} answered ${status}: ${scrub(json?.error?.message ?? body)}`);
        record.push({ provider: 'openrouter', model, usage: json.usage, answer: json.choices?.[0]?.message });
        return json;
    };
    const chat = async args => {
        try {
            return await patient(() => once(args));
        }
        catch (e) {
            if (!/Reasoning is mandatory/.test(e.message) || reasoning.effort)
                throw e;
            reasoning = { effort: 'low' };
            return patient(() => once(args));
        }
    };
    chat.where = `OpenRouter (${model})`;
    return chat;
}

/**
 * One call on an API route's Anthropic Messages endpoint (agent-clis.js API_ROUTES `anthropic`: every route serves one),
 * in OpenAI's chat shape both ways, so the loop is the same on every route: `messages[0]` is the system prompt, an
 * assistant's `tool_calls` are `tool_use` blocks, a `tool` answer is a `tool_result` on the user turn after it. The key
 * is the bearer and goes nowhere else. → { choices, usage: { input, output, cached } } (tokens as the route counts them).
 */
export function messagesChat({ base, key, model, fetchImpl = fetch, timeoutMs = 300_000 }) {
    const scrub = t => String(t ?? '').split(key).join('[key]').slice(0, 300);
    const chat = async ({ messages, tools, maxTokens = 2000 }) => {
        const [first, ...rest] = messages;
        const system = first?.role === 'system' ? (typeof first.content === 'string' ? first.content : first.content.map(c => c.text ?? '').join('')) : undefined;
        const out = [];
        const push = (role, block) => { const last = out.at(-1); if (last?.role === role) last.content.push(block); else out.push({ role, content: [block] }); };
        for (const m of first?.role === 'system' ? rest : messages) {
            const text = typeof m.content === 'string' ? m.content : (m.content ?? []).map(c => c.text ?? '').join('');
            if (m.role === 'tool')
                push('user', { type: 'tool_result', tool_use_id: m.tool_call_id, content: text });
            else if (m.role === 'user')
                push('user', { type: 'text', text: text || ' ' });
            else {
                if (text)
                    push('assistant', { type: 'text', text });
                for (const c of m.tool_calls ?? [])
                    push('assistant', { type: 'tool_use', id: c.id, name: c.function?.name, input: parsed(c.function?.arguments || '{}') ?? {} });
            }
        }
        const body = { model, max_tokens: maxTokens, messages: out, ...(system ? { system } : {}), ...(tools?.length ? { tools: tools.map(t => { const f = t.function ?? t; return { name: f.name, description: f.description, input_schema: f.parameters ?? { type: 'object', properties: {} } }; }) } : {}) };
        const res = await patient(async () => {
            const r = await fetchImpl(`${base.replace(/\/$/, '')}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
            const text = await r.text();
            if (!r.ok)
                throw Error(`${base} answered ${r.status}: ${scrub(parsed(text)?.error?.message ?? text)}`);
            return parsed(text) ?? {};
        });
        const blocks = res.content ?? [], calls = blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
        const u = res.usage ?? {};
        return {
            choices: [{ message: { content: blocks.filter(b => b.type === 'text').map(b => b.text).join(''), ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: res.stop_reason === 'max_tokens' ? 'length' : calls.length ? 'tool_calls' : 'stop' }],
            usage: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cached: u.cache_read_input_tokens ?? 0 },
        };
    };
    chat.where = base;
    return chat;
}

/** The model a person's own account runs a step on (OpenRouter's id). */
export const PERSON_MODEL = 'anthropic/claude-opus-5.5';

/** A person's own chat on this computer: their OpenRouter accounts from this host's secret store, then the environment. */
export async function personChat({ userDir, env = process.env, model = PERSON_MODEL, record } = {}) {
    const { accountsHeld, secretsPath } = await import('./secrets.mjs');
    const accounts = (await accountsHeld(secretsPath(userDir), env)).openrouter ?? [];
    if (!accounts.length)
        throw Error('no OpenRouter account here: `commandagi secret set openrouter.API_KEY`, or OPENROUTER_API_KEY in the environment');
    return openRouterChat({ accounts, model, ...(record ? { record } : {}) });
}

/** OpenAI's messages → the door's: the system prompt as instructions, tool answers on the user turn that follows them. */
export function doorMessages(messages) {
    const [first, ...rest] = messages;
    const instructions = first?.role === 'system' ? (typeof first.content === 'string' ? first.content : first.content.map(c => c.text ?? '').join('')) : '';
    const out = [];
    let results = [];
    const flush = (content = '') => {
        if (results.length) {
            out.push({ role: 'user', content, toolResults: results });
            results = [];
            return true;
        }
        return false;
    };
    for (const m of first?.role === 'system' ? rest : messages) {
        if (m.role === 'tool') {
            results.push({ id: m.tool_call_id, content: String(m.content ?? '') });
            continue;
        }
        if (m.role === 'user') {
            if (!flush(m.content))
                out.push({ role: 'user', content: m.content });
            continue;
        }
        flush();
        out.push({ role: 'assistant', content: m.content ?? '', ...(m.tool_calls?.length ? { toolCalls: m.tool_calls.map(c => ({ id: c.id, name: c.function?.name, args: parsed(c.function?.arguments || '{}') ?? {} })) } : {}) });
    }
    flush();
    return { instructions, messages: out };
}

/**
 * The engineering job's model door (`<door>/model`, its token). The door answers `{ text, toolCalls, stop, costUsd }`;
 * here it is OpenAI's shape again. A refusal (the job's limit, a provider's failure) is thrown with its words.
 */
export function jobChat({ door, token, fetchImpl = fetch, record = [] }) {
    const once = async ({ messages, tools, maxTokens = 32_000, step = 'agent' }) => {
        const { instructions, messages: sent } = doorMessages(messages);
        const res = await fetchImpl(`${door}/model`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ step, instructions, messages: sent, tools: (tools ?? []).map(t => t.function ?? t), maxTokens }), signal: AbortSignal.timeout(40 * 60_000) });
        // The door keeps the connection alive with blank lines while the model writes; its answer is the last line,
        // and a refusal is in it (`{ error, status }`).
        const text = await res.text().catch(e => { throw Error(`the job's model door answered ${res.status} and then broke off (${e.message})`); });
        const body = parsed(text.trim().split('\n').filter(Boolean).at(-1) ?? '') ?? {};
        const status = !res.ok ? res.status : body.error ? body.status ?? 502 : 200;
        if (status !== 200)
            throw Error(`the job's model door answered ${status}: ${body.detail ?? body.error ?? text.slice(0, 200)}`.trim());
        record.push({ provider: 'platform', model: body.model, usage: body.usage, costUsd: body.costUsd });
        const calls = (body.toolCalls ?? []).map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.args === null ? '' : JSON.stringify(t.args ?? {}) } }));
        return {
            choices: [{ message: { content: body.text ?? '', ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: /max_tokens|length/.test(body.stop ?? '') ? 'length' : calls.length ? 'tool_calls' : 'stop' }],
            usage: { cost: body.costUsd ?? 0, completion_tokens: body.usage?.outputTokens, prompt_tokens: body.usage?.inputTokens, spent: body.spentUsd },
        };
    };
    // A connection that broke (`fetch failed`) is asked again too: the call may have been made and paid for, and the
    // job's limit holds the cost of asking again.
    const chat = args => patient(() => once(args), { waitMs: 20_000, again: /answered (429|5\d\d)|fetch failed|broke off|terminated/ });
    chat.where = `the maker API's model door (${door})`;
    return chat;
}

// ── the files a step's agent reads and writes ─────────────────────────────────────────────────────────────────────────

/** A path inside `folder`, or a refusal. */
export function inside(folder, rel) {
    const abs = path.resolve(folder, String(rel ?? ''));
    const r = path.relative(folder, abs);
    if (!rel || r.startsWith('..') || path.isAbsolute(r))
        throw Error(`${rel} is not a path inside the folder`);
    return abs;
}

/** The files of a folder (relative paths), past the folders a step keeps out. */
async function listed(fs, folder) {
    const out = [];
    for (const f of await fs.list(folder)) {
        const parts = f.split('/');
        if (parts.length > 7 || parts.some(n => n === 'node_modules' || n === 'runs' || n.startsWith('.')))
            continue;
        out.push(f);
        if (out.length > 400)
            break;
    }
    return out;
}

/**
 * The file tools of a folder: list, read, write and edit. `writable(rel)` says whether the agent may write a file
 * (the step's own files only: a step's outputs are written by its gates, never by hand). `fs` is the job's folder
 * (./job-folder.mjs on a computer, R2 in the Workflow) and `folder` a path in it; with none, `folder` on this computer.
 */
export function fileTools(folder, { writable = () => true, fs = null } = {}) {
    const files = fs ?? nodeFolder(folder);
    const may = rel => {
        const r = path.relative(folder, inside(folder, rel)).split(path.sep).join('/');
        if (!writable(r))
            throw Error(`${r} is not yours to write: the step's gates write it, or it is an input`);
        return r;
    };
    return {
        list_files: { description: 'The files of the folder (relative paths).', parameters: { type: 'object', properties: { path: { type: 'string', description: 'a subfolder (default the folder)' } } }, run: async a => ({ files: (await listed(files, a.path ? inside(folder, a.path) : folder)).map(f => (a.path ? `${a.path.replace(/\/$/, '')}/${f}` : f)) }) },
        read_file: { description: 'A file of the folder, as text (at most 200 000 characters).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, run: async a => ({ text: (await files.read(inside(folder, a.path))).slice(0, 200_000) }) },
        write_file: { description: 'Write a whole file of the folder (it replaces the file).', parameters: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] }, run: async a => { const r = may(a.path); const text = String(a.text ?? ''); await files.write(inside(folder, r), text); return { written: r, bytes: new TextEncoder().encode(text).length }; } },
        edit_file: { description: 'Replace one exact piece of a file of the folder: old must occur in it exactly once.', parameters: { type: 'object', properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } }, required: ['path', 'old', 'new'] }, run: async a => { const r = may(a.path); const abs = inside(folder, r); const text = await files.read(abs); const n = text.split(String(a.old)).length - 1; if (n !== 1) throw Error(`old occurs ${n} times in ${r}: it must occur once`); await files.write(abs, text.replace(String(a.old), () => String(a.new ?? ''))); return { edited: r }; } },
    };
}
