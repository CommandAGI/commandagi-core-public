/**
 * Model agents that decide for chosen actors of a society system (packages/domain/world/sim-society.js), between the
 * engine's steps of a recorded run (./scene-runs.mjs `between`). No code here reads what a model says as free text: the
 * model sees the actor's first-person view as JSON and its goal, and acts only by calling the tools its kind may use
 * (`SOCIETY_ACTS`); each tool call becomes one `act` command. A model that calls no tool leaves the actor's last act
 * (or the classical rule) in force.
 *
 * Every decision is recorded, in order:
 *   1. `decisions@<replica>`: a `model-call` event (the actor, the step, the model, the SHA-256 of the input and the
 *      view it saw) BEFORE the request is sent;
 *   2. the same stream: its `model-result` event (the tool calls, the words, tokens, dollars, ms; or why it failed);
 *   3. `sim-input@<replica>`: each act as a command `by` the decider's principal, recorded before the engine gets it,
 *      then the step it took effect at or the engine's refusal (adapters/sim-run.js `command`). Nothing is retried.
 *
 * The cost is bounded by the run's model budget (cua/models.mjs `createModelBudget`): a request reserves its price
 * ceiling before it goes out, and one that would pass the limit is not sent; that actor's decisions stop and the
 * classical rule decides for it from then on, recorded as such.
 *
 * Negotiation (domain/world/society-negotiation.js): a company or an organisation that decides may also call
 * `negotiate` (a topic, the other parties, its first terms, a note). Each party then takes its turns, asked of its own
 * model with its view and the talk (every offer's structured terms and notes): `accept`, `counter` or `walk_away`. A
 * party need not be one of `actors`: a person is asked as a worker or a voter when a talk names it. One round a step,
 * before the engine steps, after the step's decisions. Each turn is a `model-call` and `model-result` naming the
 * negotiation, then a `negotiation-turn` record by the party's principal; the opening (`negotiation-open`) and the end
 * (`negotiation-end`: its state, rounds and terms) are records too. An agreement becomes its act, a `sim-input` command
 * by the opener's principal naming the negotiation, admitted or refused by the engine as any command. No code reads a
 * note; only the models do.
 */
import { createHash } from 'node:crypto';
import { SOCIETY_ACTS } from '../../domain/world/sim-society.js';
import { MOVES, TALK_LIMITS, TOPICS, agreementAct, applyMove, endRound, openTalk, openingOf, termsOf, termsSchema, topicsFor, turnOrder } from '../../domain/world/society-negotiation.js';

const sha = text => createHash('sha256').update(text).digest('hex');
/** The decision stream: a run's own records stream beside its sim and sim-input streams. */
export const DECISIONS = Object.freeze({ id: 'decisions', dir: 'in', medium: 'records', format: 'agent-decision' });

/** What each kind of actor is told it wants. The classical rule pursues the same ends by formula. */
export const GOALS = Object.freeze({
    company: 'Keep the company solvent and profitable over many periods: sell what you make, pay your workers, grow your capital. Your price and wage move at most half of their value at once. You may negotiate a wage contract with a person, a supply contract for capital with a company of the industry sector, or a merger with a company of your sector.',
    org: 'Win votes for your platform at the next elections while keeping a platform you can defend. A platform moves at most 0.3 at once. You may negotiate a coalition for the next election with other organisations and with persons who pledge their votes; its policy is at most 0.3 from each member organisation\'s platform.',
    government: 'Keep people employed and the poorest solvent, and do not run your cash to zero: the transfer share is the part of your cash you pay out each period.',
    person: 'Hold the stance that serves you and the people you live among. As a worker, take a wage that serves you; as a voter, pledge your vote only to a coalition whose policy serves you.'
});

const note = { type: 'string', description: 'optional words for the other parties to read' };
/** The tool that opens a negotiation, for a kind that may open one (null otherwise). */
export function negotiateTool(kind, dims = 2) {
    const topics = topicsFor(kind);
    if (!topics.length)
        return null;
    const terms = Object.fromEntries([...new Set(topics.flatMap(t => TOPICS[t].terms))].map(k => [k, termsSchema(topics.find(t => TOPICS[t].terms.includes(k)), dims).properties[k]]));
    return { type: 'function', function: { name: 'negotiate', description: `Open a negotiation (${topics.map(t => `${t}: with ${TOPICS[t].with}, terms ${TOPICS[t].terms.join(', ')}`).join('; ')}). Your terms are your first offer; the other parties accept, counter or walk away, one round a period.`, parameters: { type: 'object', properties: { topic: { type: 'string', enum: topics }, with: { type: 'array', items: { type: 'string' }, description: 'the ids of the other parties' }, terms: { type: 'object', properties: terms }, rounds: { type: 'integer', minimum: 1, maximum: TALK_LIMITS.rounds }, deadline: { type: 'integer', minimum: 0, maximum: TALK_LIMITS.deadline, description: 'periods after this one the talk may last' }, note }, required: ['topic', 'with', 'terms'] } } };
}
/** The tools of a party's turn in a talk of `topic`. */
export function turnTools(topic, dims = 2) {
    const one = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
    return [
        one('accept', 'Accept the standing offer.', { note }),
        one('counter', 'Make your own offer; it becomes the standing offer.', { terms: termsSchema(topic, dims), note }, ['terms']),
        one('walk_away', 'Leave the negotiation; it ends with no agreement.', { note })
    ];
}
const parse = tc => { try { return JSON.parse(tc.arguments || '{}'); } catch { return null; } };
const noteOf = args => (typeof args?.note === 'string' && args.note ? args.note.slice(0, 1000) : undefined);

const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
/** The tools of one kind of actor, OpenAI style (one function per act, and `hold` to change nothing). */
export function toolsFor(kind, dims = 2) {
    const axes = { type: 'array', items: { type: 'number', minimum: -1, maximum: 1 }, minItems: dims, maxItems: dims, description: `${dims} numbers from -1 to 1; axis 0 is economic (+ favours redistribution)` };
    const one = (name, description, properties) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties) } } });
    const all = {
        set_price: one('set_price', 'Set the price of what your company sells, from the next period.', { value: num('the new price') }),
        set_wage: one('set_wage', 'Set the wage you pay each employee each period.', { value: num('the new wage') }),
        hire: one('hire', 'Open vacancies this period; the labour market fills some of them.', { value: { type: 'integer', minimum: 0, maximum: 5 } }),
        fire: one('fire', 'Let employees go this period (the newest first).', { value: { type: 'integer', minimum: 0, maximum: 5 } }),
        invest: one('invest', 'The share of your last period\'s surplus (sales less wages) that buys capital each period, out of your cash above the buffer.', { value: num('a share from 0 to 1', { minimum: 0, maximum: 1 }) }),
        set_platform: one('set_platform', 'Move your platform, what voters compare their stance with.', { value: axes }),
        set_transfer_share: one('set_transfer_share', 'The share of the government\'s cash paid out as equal transfers each period.', { value: num('a share from 0 to 1', { minimum: 0, maximum: 1 }) }),
        set_stance: one('set_stance', 'Hold this stance (it no longer drifts or follows others).', { value: axes })
    };
    return [...SOCIETY_ACTS[kind].map(a => all[a]), one('hold', 'Change nothing this period.', {})];
}

/**
 * The deciders: `between` for runScene. `models` is cua/models.mjs `createModels(...)` (its `text` sends and prices one
 * request); `actors` the ids that decide by model; `every` how many steps between decisions; `principalOf(actor)` the
 * decider's principal (`agent:<id>`). `plan` (a Map of step → actor ids) asks the actors it names at the steps it names
 * instead of `actors` every `every` steps: a live replay asks where the run it replays asked. `talks` bounds a
 * negotiation (`TALK_LIMITS`: its most rounds and steps); null offers no decider `negotiate`.
 * → { between, usage(), flush() }.
 */
export function societyDeciders({ models, system = 'society', actors = [], every = 6, plan = null, model, maxTokens = 400, principalOf = a => `agent:society-${a}`, talks: limits = TALK_LIMITS }) {
    let stream = null;
    const usage = { calls: 0, failed: 0, input: 0, output: 0, usd: 0, acts: 0, refused: 0, negotiations: { opened: 0, refused_openings: 0, turns: 0, agreed: 0, refused: 0, walked: 0, max_rounds: 0, deadline: 0 } };
    const stopped = new Set();
    const open = new Map();
    let seq = 0, talkSeq = 0;
    const append = r => stream.append({ src: 'operator', kind: 'event', ...r });
    const kindsOf = k => new Map(k.actors().map(a => [a.id, a.kind]));
    // One model request, recorded before it is sent and answered after. → { id, out } (out null when it failed).
    async function ask(step, actor, messages, tools, extra = {}) {
        const id = `d-${++seq}`;
        append({ event: 'model-call', id, by: principalOf(actor), actor, step, model: model ?? 'default', inputSha256: sha(JSON.stringify({ messages, tools })), ...extra, view: JSON.parse(messages[1].content) });
        let out;
        try {
            out = await models.text(messages, { tools, maxTokens, temperature: 0, thinking: false, ...(model ? { model } : {}) });
        }
        catch (e) {
            usage.failed++;
            const spent = /budget/.test(e.message);
            if (spent)
                stopped.add(actor);
            append({ event: 'model-result', call: id, ok: false, error: e.message.slice(0, 300), ...(spent ? { then: 'the classical rule decides for this actor from now on' } : {}) });
            return { id, out: null };
        }
        usage.calls++;
        usage.input += out.input;
        usage.output += out.output;
        usage.usd += out.usd;
        append({ event: 'model-result', call: id, ok: true, model: out.model, text: out.text.slice(0, 2000), toolCalls: out.toolCalls, usage: { input: out.input, output: out.output, usd: out.usd }, ms: out.ms });
        return { id, out };
    }
    async function decide({ engine, run, step }, actor) {
        const k = engine.society(system), view = k.view(actor), by = principalOf(actor), dims = view.actor.x.length;
        const nego = limits ? negotiateTool(view.actor.kind, dims) : null;
        const messages = [
            { role: 'system', content: `You decide for one actor of a simulated society: ${actor}, a ${view.actor.kind}. ${GOALS[view.actor.kind]} Read your view (JSON: your own state and the public aggregates of the last period), then act only by calling tools. You may call several, or hold.` },
            { role: 'user', content: JSON.stringify(view) }
        ];
        const { id, out } = await ask(step, actor, messages, [...toolsFor(view.actor.kind, dims), ...(nego ? [nego] : [])]);
        if (!out)
            return;
        for (const tc of out.toolCalls) {
            if (tc.name === 'hold')
                continue;
            const args = parse(tc) ?? { unreadable: tc.arguments };
            if (tc.name === 'negotiate' && nego) {
                openOne(k, step, actor, args, id);
                continue;
            }
            const cmd = { verb: 'act', system, actor, action: tc.name, value: args.value, decision: id };
            try {
                await run.command(cmd, c => engine.apply(c), { by });
                usage.acts++;
            }
            catch {
                usage.refused++; // recorded by run.command as `rejected` with the engine's reason
            }
        }
    }
    function openOne(k, step, actor, args, decision) {
        const by = principalOf(actor), kinds = kindsOf(k);
        let opening;
        try {
            const mine = [...open.values()].find(t => t.opener === actor);
            if (mine)
                throw Error(`${actor} has a negotiation open (${mine.id})`);
            opening = openingOf({ topic: args.topic, with: args.with, terms: args.terms, rounds: args.rounds, deadline: args.deadline }, { opener: actor, kindOf: id => kinds.get(id), dims: k.view(actor).actor.x.length, limits });
        }
        catch (e) {
            usage.negotiations.refused_openings++;
            append({ event: 'negotiation-refused', by, actor, step, decision, reason: e.message });
            return;
        }
        const talk = openTalk({ id: `n-${++talkSeq}`, step, opener: actor, opening, note: noteOf(args) });
        open.set(talk.id, talk);
        usage.negotiations.opened++;
        append({ event: 'negotiation-open', negotiation: talk.id, by, actor, step, topic: talk.topic, with: opening.with, terms: opening.terms, rounds: talk.rounds, until: talk.until, decision, ...(noteOf(args) ? { note: noteOf(args) } : {}) });
    }
    // One party's turn: its model reads the talk (structured terms; the notes ride along for it alone) and calls one move.
    async function turn(k, step, talk, party) {
        const view = k.view(party), dims = view.actor.x.length;
        let move = { by: party, move: 'silent', step }, decision;
        if (stopped.has(party))
            move.reason = 'its model budget is spent';
        else {
            const negotiation = { id: talk.id, topic: talk.topic, opener: talk.opener, parties: talk.parties, round: talk.round + 1, rounds: talk.rounds, until: talk.until, standing: talk.offer, accepted: [...talk.accepted], moves: talk.history };
            const messages = [
                { role: 'system', content: `You take part in a negotiation for one actor of a simulated society: ${party}, a ${view.actor.kind}. ${GOALS[view.actor.kind]} Read your view (JSON: your own state, the public aggregates of the last period, and the negotiation: its topic, its parties, the standing offer and every move so far with its terms and the note its party wrote), then answer by calling one tool: accept the standing offer, counter it with your own terms, or walk away.` },
                { role: 'user', content: JSON.stringify({ ...view, negotiation }) }
            ];
            const asked = await ask(step, party, messages, turnTools(talk.topic, dims), { negotiation: talk.id });
            decision = asked.id;
            const tc = asked.out?.toolCalls.find(c => MOVES.includes(c.name));
            if (!asked.out)
                move.reason = 'the model call failed';
            else if (!tc)
                move.reason = 'no move was called';
            else {
                const args = parse(tc), note = noteOf(args);
                move = { by: party, move: tc.name, step, ...(note ? { note } : {}) };
                if (tc.name === 'counter') {
                    try {
                        move.terms = termsOf(talk.topic, args?.terms, dims);
                    }
                    catch (e) {
                        move = { by: party, move: 'invalid', step, reason: e.message, ...(note ? { note } : {}) };
                    }
                }
            }
        }
        const round = talk.round + 1;
        applyMove(talk, move);
        usage.negotiations.turns++;
        append({ event: 'negotiation-turn', negotiation: talk.id, by: principalOf(party), actor: party, step, round, move: move.move, ...(move.terms ? { terms: move.terms } : {}), ...(move.note ? { note: move.note } : {}), ...(move.reason ? { reason: move.reason } : {}), ...(decision ? { decision } : {}) });
    }
    async function round({ engine, run, step }, talk) {
        const k = engine.society(system);
        for (const party of turnOrder(talk)) {
            if (talk.state !== 'open')
                break;
            if (!talk.accepted.includes(party))
                await turn(k, step, talk, party);
        }
        endRound(talk, step);
        if (talk.state === 'open')
            return;
        let reason;
        if (talk.state === 'agreed') {
            const kinds = kindsOf(k), cmd = agreementAct(talk, system, id => kinds.get(id));
            try {
                await run.command(cmd, c => engine.apply(c), { by: principalOf(talk.opener) });
                usage.acts++;
            }
            catch (e) {
                talk.state = 'refused';
                reason = e.message;
                usage.refused++; // recorded by run.command as `rejected` with the engine's reason
            }
        }
        usage.negotiations[talk.state]++;
        append({ event: 'negotiation-end', negotiation: talk.id, step, state: talk.state, round: talk.round, terms: talk.offer.terms, offered_by: talk.offer.by, ...(reason ? { reason } : {}) });
        open.delete(talk.id);
    }
    return {
        usage: () => structuredClone(usage),
        /** The talks still open (a run that ends leaves them open: no end is recorded). */
        open: () => [...open.keys()],
        async between(ctx) {
            const now = plan ? (plan.get(ctx.step) ?? []) : ctx.step % every === 0 ? actors : [];
            if (!now.length && !open.size)
                return;
            stream ??= await ctx.run.run.open(null, DECISIONS);
            // One actor after another, in the declared order, then one round of each open talk in the order they opened:
            // the run is the same whatever answers first.
            for (const a of now)
                if (!stopped.has(a))
                    await decide(ctx, a);
            for (const talk of [...open.values()])
                await round(ctx, talk);
        },
        async flush() { await stream?.flush(); }
    };
}

