/**
 * THE SYSTEM ONE MODELS ON THIS HOST (docs/system-one.md): models that do one task in one pass (classify, decide,
 * extract, summarize, act). The grammar and one turn are pure (domain/world/system-one.js); the calls are the
 * executor's (runtime/adapters/system-one.js). This module owns the edges:
 *
 *   accounts     a route's key is a field of one of the person's own accounts of its service (`openrouter.API_KEY`,
 *                `typesafe.API_KEY`; docs/services.md), held in this host's secret store or its environment under the
 *                scheme's names (./secrets.mjs) and chosen at each call: the route bills that account. An account
 *                the route limits or refuses is held, and the call moves to the person's next one. A key is never
 *                in a setting, a file this host writes for others, a log line, a record or an answer.
 *   a model step one call of the harness's model. The call is recorded before it is sent (the model, the route, the
 *                SHA-256 of its input), then its answer (what served it, how long, tokens and cost, the typed result).
 *   a tool step  one of this host's MCP tools, called as the agent's principal: the same door, grants and records as
 *                any agent's call (./mcp.mjs). An act harness drives a computer only through these tools.
 *
 * Nothing is retried. A harness's principal on this host is `agent:<harness id>@<host>`: its one base instance
 * running here (docs/agents.md).
 */
import { deviceKey } from '../../domain/world/factory.js';
import { createHash, randomBytes } from 'node:crypto';
import { SYSTEM_ONE_HARNESSES, SYSTEM_ONE_IDS, SYSTEM_ONE_FAMILY, MODELS, ROUTES, modelById, routeOf, describeModels, validateInput, turn as decide, SystemOneError } from '../../domain/world/system-one.js';
import { systemOne } from '../adapters/system-one.js';
import { hostSlug } from '../../domain/world/agent-clis.js';
import { memoryMarks } from '../../domain/world/services.js';
import { secretsPath, accountsHeld } from './secrets.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
/** The environment name that sends a route's calls to another origin (an egress proxy; a stand-in in a demo). */
export const routeBaseEnv = route => `${route.id.toUpperCase()}_BASE_URL`;

/**
 * The calls. `userDir`: the user level, whose secret store holds the person's accounts; `env`: where the scheme's
 * names are read too; `baseUrl(route)` replaces a route's origin (a test's stand-in).
 */
export function createSystemOne({ userDir, env = process.env, fetchImpl = fetch, baseUrl = route => env[routeBaseEnv(route)] ?? null, timeoutMs = 60000, log = () => { } } = {}) {
    const marks = memoryMarks();
    const held = async () => (userDir ? accountsHeld(secretsPath(userDir), env) : {});
    // An account serves a door when it fills every field the door reads: a key for OpenRouter, a key and the person's
    // own resource and deployment for Microsoft Foundry.
    const has = services => (service, door) => (services[service] ?? []).some(a => a.enabled !== false && (door.needs ?? [door.need]).every(n => a.fields[n.slice(n.indexOf('.') + 1)]));
    return {
        /** One call → { task, model, route, account, served, ms, usage, result, moves }. */
        async run(call) {
            const services = await held();
            return systemOne(call, { accounts: service => services[service] ?? [], marks, baseUrl, fetch: fetchImpl, timeoutMs, onMove: m => log(`[system-one] ${m.from} is ${m.state}${m.to ? `: the call moves to ${m.to}` : ': no other account'}`) });
        },
        /** What `id` needs one of (`<service>.<FIELD>`), when this computer holds no account for any; null when it can be called here. */
        async needs(id) { const m = modelById(id); return routeOf(m, has(await held())) ? null : m.routes.flatMap(r => ROUTES[r.via].needs ?? [ROUTES[r.via].need]); },
        /** The route that would serve `id` here (its id), or null. */
        async routeFor(id) { const m = modelById(id); return (m && routeOf(m, has(await held()))?.id) ?? null; },
        models: async () => describeModels(has(await held())),
        MODELS,
    };
}

/**
 * The harnesses as agents of a thread. `models` is `createSystemOne`'s answer; `tools(name, args, who)` is this
 * host's MCP call door (./mcp.mjs `call`); `files` the catalog (./catalog.mjs).
 */
export function createSystemOneAgents({ files, hostName, tools, models }) {
    const principal = id => { if (!SYSTEM_ONE_HARNESSES[id]) throw Error(`unknown System One harness ${id}; one of ${SYSTEM_ONE_IDS.join(', ')}`); return `agent:${id}@${hostSlug(hostName)}`; };
    /** The harnesses this host runs. `listed()` is what `GET /agents` lists: each with `needs`, what it lacks here (`<service>.<FIELD>`, one of). */
    const list = () => SYSTEM_ONE_IDS.map(id => { const h = SYSTEM_ONE_HARNESSES[id]; return { id, label: h.label, family: SYSTEM_ONE_FAMILY, experimental: true, principal: principal(id), model: h.model, tasks: h.tasks }; });
    const listed = () => Promise.all(list().map(async p => { const needs = await models.needs(p.model); return needs ? { ...p, needs } : p; }));

    /**
     * One turn of `harness` in a thread. `record(event)` writes one event of the turn's stream (awaited: a call is
     * recorded before it is made); `stopped()` says a stop was asked. → { reply, result?, abstained?, failed?, usage }.
     */
    async function turn({ harness, text, folder, world, reality = null, record, stopped = () => false }) {
        const self = principal(harness), who = { principal: self, account: null, via: 'host', folder };
        const { defs } = await files.devicesOf(world);
        const seen = { world: world.address, ...(reality ? { reality } : {}), units: world.units.map(u => ({ uid: u.uid, channels: (defs[deviceKey(u.deviceAddress, u.inputs)]?.channels ?? []).map(c => ({ id: c.id, format: c.format })) })) };
        const gen = decide({ harness, text, seen });
        const next = () => `e-${randomBytes(4).toString('hex')}`;
        const usage = { input: 0, output: 0, costUsd: 0, calls: 0 };
        async function callModel({ model, task, input }) {
            const id = next();
            // The frame of an act step is in the computer's own stream; here it is named by its hash.
            const shown = task === 'act' ? { goal: input.goal, frame: input.frame, history: input.history, pngSha256: sha(input.png) } : input;
            await record({ type: 'model', id, model, task, route: await models.routeFor(model), inputSha256: sha(JSON.stringify(input)), input: shown });
            try {
                const out = await models.run({ model, task, input });
                usage.calls++; usage.input += out.usage.input ?? 0; usage.output += out.usage.output ?? 0; usage.costUsd += out.usage.costUsd ?? 0;
                await record({ type: 'model-result', id, ok: true, route: out.route, account: out.account, served: out.served, ms: out.ms, usage: out.usage, output: out.result });
                return { ok: true, result: out.result, usage: out.usage };
            }
            catch (e) {
                if (!(e instanceof SystemOneError)) throw e;
                await record({ type: 'model-result', id, ok: false, output: e.message });
                return { ok: false, error: e.message };
            }
        }
        async function callTool(name, args) {
            const id = next();
            await record({ type: 'tool', id, name, input: args });
            const res = await tools(name, args, who);
            const said = res?.content?.find(c => c.type === 'text')?.text ?? '';
            await record({ type: 'tool-result', id, ok: !res?.isError, output: said });
            if (res?.isError) return { ok: false, error: said || 'the tool failed' };
            const image = res?.content?.find(c => c.type === 'image')?.data;
            let value = said;
            try { value = JSON.parse(said); } catch { /* a tool that answers words */ }
            return { ok: true, value, ...(image ? { image } : {}) };
        }
        let answer;
        for (;;) {
            const step = gen.next(answer);
            answer = undefined;
            if (step.done) return { ...step.value, usage };
            const y = step.value;
            if (y.note) {
                const { step: name, ...detail } = y.note;
                await record({ type: 'step', step: name, detail });
                continue;
            }
            // A stop ends the turn before its next call. A session an act turn opened is closed (safing is always allowed).
            if (stopped() && !(y.do === 'tool' && y.name === 'close_channel')) { answer = { ok: false, error: 'stopped' }; continue; }
            answer = y.do === 'model' ? await callModel(y) : y.do === 'tool' ? await callTool(y.name, y.args) : { ok: false, error: `nothing does ${y.do}` };
        }
    }
    return { list, listed, principal, turn, ids: SYSTEM_ONE_IDS, family: SYSTEM_ONE_FAMILY };
}

/**
 * A digest of the older part of a conversation, for an agent that joins a long thread (docs/system-one.md § the
 * handover digest). `model` is a summarize model's id. → { digest, usage, served } ; a SystemOneError says why not.
 */
export async function digestConversation(models, model, lines, { maxTokens = 600 } = {}) {
    const input = validateInput('summarize', { text: lines.join('\n'), maxTokens, instructions: 'This is the earlier part of a conversation in a work thread; each line is "<who>: <what they said>". Keep who asked for what, what was decided, what was done and what is still open. Keep names, numbers, file paths and commands exactly as written.' }, modelById(model) ?? (() => { throw new SystemOneError('unknown_model', `unknown model ${model}`); })());
    const out = await models.run({ task: 'summarize', model, input });
    return { digest: out.result.summary, finish: out.result.finish, usage: out.usage, served: out.served, route: out.route, account: out.account, ms: out.ms, inputSha256: sha(input.text) };
}
