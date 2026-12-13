/**
 * THE AGENTS OF A RUNNING SCENE (docs/formats.md § simulations, agents in a scene): each agent the design attaches to
 * its units (world/sim-agents.js) hears the run's conversation and acts on the scene through the session's own
 * commands (sim-session.js), as `agent:<id>`, so each act is recorded in the run before the engine has it and the
 * session's grants bound it.
 *
 *   const agents = attachSceneAgents({ session, chatFor: agent => chat, robots: () => ({ arm: { joints } }) })
 *   await session.say({ from: 'person:…', text, to?: ['agent:pilot'] })   a turn of each agent it is for
 *   agents.halt('pilot', { by })            ends its turn and stops its robots (safing, recorded as `by`)
 *   agents.detach()
 *
 * Realtime: the loop is the agent's, not the engine's. A model call never waits on a step and a step never waits on a
 * model: a command sets targets (`ctrl`, `trajectory`, `ik` …) that the engine follows at its own rate, and returns
 * with the step it took effect at. A person's force drag, a policy and other agents act on the same session meanwhile.
 *
 * A line is for an agent when it names it in `to`; a person's line that names nobody is for every agent. An agent's
 * own line goes to nobody else unless it names them, so two agents never answer each other forever.
 */
import { runAgent } from '../../domain/world/agent-loop.js';
import { agentSystem, agentToolSpecs, robotInFrame, sceneAgents, sceneInFrame, agentModel, bodyUnitInFrame } from '../../domain/world/sim-agents.js';
import { bodyUnits, bodyId } from '../../domain/world/sim-bodies.js';
import { agentStream, loopPrompt, turnEvent, turnOutcome } from '../../domain/world/agent-clis.js';

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const turnId = () => `t-${hex(crypto.getRandomValues(new Uint8Array(8)))}`;

/** The most model calls one turn of a scene's agent makes, and what one turn may spend. */
export const TURN_LIMITS = Object.freeze({ maxTurns: 16, capUsd: 1, maxTokens: 2000 });
/** How long an agent's conversation grows (characters) before its oldest turns are let go: each call carries it whole. */
const CONVO_MAX = 200_000;
/** The system prompt, then the newest turns that fit, starting at a person's or an agent's line (never at a tool answer). */
function trimmed(convo) {
    let size = convo.reduce((n, m) => n + JSON.stringify(m).length, 0), from = 1;
    while (size > CONVO_MAX && from < convo.length - 1) {
        size -= JSON.stringify(convo[from]).length;
        from++;
        while (from < convo.length - 1 && convo[from].role !== 'user') {
            size -= JSON.stringify(convo[from]).length;
            from++;
        }
    }
    return from === 1 ? convo : [convo[0], ...convo.slice(from)];
}
/** The longest an agent's `wait` waits, in scene seconds, and in wall seconds whatever the scene does. */
const WAIT_MAX_S = 10, WAIT_WALL_MS = 30_000, FRAME_WAIT_MS = 2000;

/**
 * `session`: an open simulation session. `chatFor(agent)`: the model an agent talks to (OpenAI's chat shape, with
 * `usage` { input, output, cached, costUsd? }: the page's host door, hostModelChat). `robots()`: the robots as the engine models them
 * ({ <id>: { joints: [{ name, lo, hi }] } }; else the layout's joint names), for the words of the tools.
 * `onState(id, { state, error?, stopped?, costUsd? })`: idle | thinking | error, and what its model calls have cost. → { agents, state(id), halt(id, { by }), detach() }.
 */
export function attachSceneAgents({ session, chatFor, robots = () => ({}), onState = () => { }, limits = TURN_LIMITS, log = () => { } }) {
    const agents = sceneAgents(session.scene), live = new Map();
    for (const agent of agents)
        live.set(agent.id, { agent, queue: [], busy: null, abort: null, convo: null, run: null, state: { state: 'idle' } });
    const set = (a, state) => { a.state = state; onState(a.agent.id, state); };
    const forAgent = (line, agent) => line.from !== agent.by && (line.to?.length ? line.to.includes(agent.by) : String(line.from).startsWith('person:'));

    /** One tool call → the session: a command recorded with the agent's principal, or a read of the newest frame. */
    function toolsOf(a, record) {
        const specs = agentToolSpecs(a.agent, session.capabilities()?.verbs ?? [], robotsNow(), peopleNow());
        const tools = {};
        let n = 0;
        for (const [name, spec] of Object.entries(specs))
            tools[name] = { ...spec, run: async args => {
                const id = `c${++n}`;
                record({ type: 'tool', name, id, input: args ?? {} });
                try {
                    const out = await use(a, name, args ?? {});
                    record({ type: 'tool-result', id, ok: true, output: out });
                    return out;
                }
                catch (e) {
                    record({ type: 'tool-result', id, ok: false, output: e.message });
                    throw e;
                }
            } };
        return tools;
    }
    /** The robots' joints for the tools' words: as the surface models them, else their names in the layout. */
    const robotsNow = () => { const given = robots(); return Object.fromEntries((session.layout?.robots ?? []).map(r => [r.id, given[r.id] ?? { joints: r.joints.map(name => ({ name, lo: -Math.PI, hi: Math.PI })) }])); };
    /** The robots of bodies (people) of the scene, with their joints' names and ranges as the scene declares them. */
    const peopleNow = () => Object.fromEntries([...bodyUnits(session.scene)].map(([unit, u]) => [unit, { joints: (session.scene.constraints ?? []).filter(c => u.constraints.has(c.id)).map(c => ({ name: c.id.slice(unit.length + 1).replace(/-/g, '_'), lo: c.limits?.[0] ?? -Math.PI, hi: c.limits?.[1] ?? Math.PI })) }]));
    /**
     * The agent's own stream of the run (`streams/agent-<id>@<replica>/`, format agent-turns: docs/agent-clis.md §
     * threads: what is recorded): its prompt before its first model call, each call's tokens and cost, each tool
     * call, and the outcome. None when the session has no run to record into.
     */
    async function turnLog(a, lines) {
        const run = session.run?.run;
        if (!run)
            return { record: () => { }, usage: () => { }, end: () => { } };
        const stream = await run.open(null, agentStream(a.agent.id)), turn = turnId(), [via, ...rest] = agentModel(a.agent).split('/');
        const append = r => { try {
            stream.append(r);
        }
        catch (e) {
            log(`[scene agent ${a.agent.id}] not recorded: ${e.message}`);
        } };
        append(loopPrompt({ turn, by: lines[0].from, agent: a.agent.by, via, model: rest.join('/'), textSha256: await sha256(lines.map(l => l.text).join('\n')) }));
        return {
            record: e => { const r = turnEvent(turn, e); if (r)
                append(r); },
            usage: u => append(turnEvent(turn, { type: 'usage', input: u.input, output: u.output, cached: u.cached, costUsd: u.costUsd })),
            end: (state, error) => append(turnOutcome({ turn, state, error }))
        };
    }
    async function use(a, name, args) {
        if (a.abort?.signal.aborted)
            throw Error('stopped: the person ended this turn');
        // A read shows what the agent's own last command did: a frame from before it took effect would show the old targets.
        if (name.startsWith('read_') || name === 'wait')
            await frameAfter(a.lastStep ?? -1, a.abort?.signal);
        if (name === 'read_state' || name === 'wait') {
            if (name === 'wait')
                await waitScene(Math.min(WAIT_MAX_S, Math.max(0, Number(args.seconds) || 0)), a.abort?.signal);
            const f = session.latest, people = bodyUnits(session.scene);
            return { t: f?.t ?? null, step: f?.step ?? null, running: session.running, robots: Object.fromEntries(Object.keys(a.agent.robots).filter(r => !people.has(r)).map(r => [r, robotInFrame(session.layout, f?.frame, r)])), ...(Object.keys(a.agent.robots).some(r => people.has(r)) ? { people: Object.fromEntries(Object.keys(a.agent.robots).filter(r => people.has(r)).map(r => [r, bodyUnitInFrame(session.layout, f?.frame, session.scene, r, f?.sensors ?? [])])) } : {}) };
        }
        if (name === 'read_frame') {
            const f = session.latest;
            return { t: f?.t ?? null, step: f?.step ?? null, running: session.running, ...(sceneInFrame(session.layout, f?.frame) ?? {}) };
        }
        const { robot, ...body } = args;
        // A person's tools: its goal, mind, physiology as they are; its joints' targets as its constraints' motors.
        const r = name === 'goal' || name === 'mind' || name === 'physiology' ? await session.command(name, args, { by: a.agent.by })
            : name === 'motors' ? await session.command('motors', { set: Object.fromEntries(Object.entries(args.targets ?? {}).map(([j, v]) => [bodyId(args.unit, j), { target: v }])) }, { by: a.agent.by })
                : await session.command(name, { ...body, robotId: robot }, { by: a.agent.by });
        if (r.error)
            throw Error(r.error);
        a.lastStep = Math.max(a.lastStep ?? -1, r.step);
        return { step: r.step, t: r.t };
    }
    /** Until a frame of a step after `step` (at most FRAME_WAIT_MS, and not while the scene is paused or the turn halted). */
    function frameAfter(step, signal) {
        if ((session.latest?.step ?? -1) > step || !session.running || signal?.aborted)
            return Promise.resolve();
        return new Promise(resolve => {
            const done = () => { clearTimeout(timer); stop(); signal?.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, FRAME_WAIT_MS), stop = session.subscribe(m => { if (m.step > step || !session.running)
                done(); });
            signal?.addEventListener('abort', done);
        });
    }
    /** Until the scene has run `seconds` more (or it is paused, the turn is halted, or WAIT_WALL_MS passed). */
    function waitScene(seconds, signal) {
        const from = session.latest?.t ?? 0;
        if (!seconds || !session.running || signal?.aborted)
            return Promise.resolve();
        return new Promise(resolve => {
            const done = () => { clearTimeout(timer); stop(); signal?.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, WAIT_WALL_MS), stop = session.subscribe(m => { if (m.t - from >= seconds || !session.running)
                done(); });
            signal?.addEventListener('abort', done);
        });
    }
    /** The agent's turns, one at a time: what came while it worked is its next turn. */
    function pump(a) {
        if (a.busy || !a.queue.length)
            return;
        const lines = a.queue.splice(0);
        a.busy = (async () => {
            // A new run is a new conversation: the agent starts it afresh.
            const runId = session.run?.run.id ?? null;
            if (a.run !== runId || !a.convo) {
                a.run = runId;
                a.convo = [{ role: 'system', content: agentSystem(a.agent, { scene: session.scene, robots: robots() }) }];
            }
            a.convo = trimmed(a.convo);
            a.abort = new AbortController();
            set(a, { state: 'thinking', costUsd: a.costUsd });
            let log_ = null;
            try {
                log_ = await turnLog(a, lines);
                const ask = chatFor(a.agent), turnLogOf = log_;
                // Each call's tokens and cost go on record as it comes back; the loop's cap reads the same cost.
                const chat = async args => {
                    const answer = await ask(args), u = answer.usage ?? {};
                    turnLogOf.usage(u);
                    if (typeof u.costUsd === 'number')
                        a.costUsd = (a.costUsd ?? 0) + u.costUsd;
                    return { ...answer, usage: { ...u, cost: u.costUsd ?? 0 } };
                };
                const out = await runAgent({ chat, task: lines.map(l => `${l.from}: ${l.text}`).join('\n'), tools: toolsOf(a, log_.record), messages: a.convo, step: a.agent.id, ...limits, signal: a.abort.signal, cutOff: 'Your answer was cut off at its token limit, so none of its tool calls ran: give fewer at a time.', log });
                a.convo = out.messages;
                if (out.text.trim() && !a.abort.signal.aborted)
                    await session.say({ from: a.agent.by, text: out.text.trim() });
                log_.end(out.stopped === 'stopped' ? 'stopped' : 'done', out.stopped !== 'answered' && out.stopped !== 'stopped' ? out.stopped : undefined);
                set(a, { state: 'idle', costUsd: a.costUsd, ...(out.stopped !== 'answered' ? { stopped: out.stopped } : {}) });
            }
            catch (e) {
                // The model's door refused or failed: the agent says nothing, and its card says why.
                log_?.end('failed', e.message);
                set(a, { state: 'error', error: e.message, costUsd: a.costUsd });
            }
            finally {
                a.abort = null;
                a.busy = null;
                pump(a);
            }
        })();
    }
    const unsay = session.subscribeSay(line => {
        for (const a of live.values())
            if (forAgent(line, a.agent)) {
                a.queue.push(line);
                pump(a);
            }
    });
    return {
        agents,
        state: id => live.get(id)?.state ?? null,
        /** The turn the agent is in, done (for a test or a page that waits on it). */
        settled: id => live.get(id)?.busy ?? Promise.resolve(),
        /**
         * Safing: end the agent's turn (its loop makes no further call) and hold each robot of its grant where it is,
         * by `stop` recorded as `by` (the one who pressed it). Its queued lines are dropped.
         */
        async halt(id, { by } = {}) {
            const a = live.get(id);
            if (!a)
                return [];
            a.queue = [];
            a.abort?.abort();
            // A person holds still where it is (its goal: idle, still); a robot stops.
            const people = bodyUnits(session.scene);
            return Promise.all(Object.keys(a.agent.robots).map(robotId => people.has(robotId) ? session.command('goal', { unit: robotId, do: 'idle', activity: 'still' }, by ? { by } : {}) : session.command('stop', { robotId }, by ? { by } : {})));
        },
        detach() {
            unsay();
            for (const a of live.values()) {
                a.queue = [];
                a.abort?.abort();
            }
        }
    };
}

/**
 * The page's door to a model for a scene's agents: the local host's `POST /agents/model` (local-host/agent-clis.mjs),
 * which calls the agent's route with the person's own account. `post(body)` → the provider's answer (OpenAI's shape).
 */
export const hostModelChat = (post, agent) => args => post({ model: agentModel(agent), messages: args.messages, tools: args.tools, maxTokens: args.maxTokens });
