/**
 * Negotiation between the actors of a society system (sim-society.js; docs/formats.md § simulations, "Negotiation"):
 * the talk as a state machine over structured terms, and the act its agreement becomes. The deciders that take the
 * turns are elsewhere (runtime/local-host/society-agents.mjs); this module never sees a model.
 *
 * A talk has a topic, an opener and its counterparties. The opener's first offer is the standing offer. In each round
 * every party that has not accepted the standing offer takes one turn, the counterparties in the order named, then the
 * opener: `accept` it, `counter` it with its own terms (which become the standing offer, accepted only by the party
 * that made it), or `walk_away` (the talk ends with no agreement). A party whose decider gave no move (`silent`) or
 * terms the grammar refuses (`invalid`) has passed its turn. The talk is agreed when every party accepts one offer; it
 * ends unagreed after `rounds` rounds, or after the round of its `until` step. One round is taken a step.
 *
 * Terms are numbers and lists of numbers, checked by their grammar here (`termsOf`); the economic bounds are the
 * engine's, applied to the act an agreement becomes (`agreementAct`), as to any command. A turn may carry a note, free
 * text the other parties' models read: it is stored with the turn and never read by any code.
 *
 * Pure: no files, no engine, no model.
 */

/** What may be negotiated: who opens it, who it is with, its terms and the act an agreement becomes. */
export const TOPICS = Object.freeze({
    wage: Object.freeze({ opener: 'company', with: 'one person', act: 'contract', terms: Object.freeze(['wage', 'steps']) }),
    supply: Object.freeze({ opener: 'company', with: 'one company', act: 'supply', terms: Object.freeze(['price', 'quantity', 'steps']) }),
    merger: Object.freeze({ opener: 'company', with: 'one company', act: 'merge', terms: Object.freeze(['price']) }),
    coalition: Object.freeze({ opener: 'org', with: 'organisations and persons', act: 'coalition', terms: Object.freeze(['policy']) })
});
export const MOVES = Object.freeze(['accept', 'counter', 'walk_away']);
/** The most rounds a talk may take, and the most steps after its opening it may last. */
export const TALK_LIMITS = Object.freeze({ rounds: 6, deadline: 12 });
/** How a talk ends: agreed and its act admitted, agreed and its act refused by the engine, or not agreed. */
export const TALK_ENDS = Object.freeze(['agreed', 'refused', 'walked', 'max_rounds', 'deadline']);

const finite = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);

/** The topics an actor of `kind` may open. */
export const topicsFor = kind => Object.keys(TOPICS).filter(t => TOPICS[t].opener === kind);

/** The JSON schema of a topic's terms (what a decider's tool takes). */
export function termsSchema(topic, dims = 2) {
    const props = {
        wage: { type: 'number', description: 'the wage a period' },
        steps: { type: 'integer', minimum: 1, maximum: 48, description: 'how many periods the contract holds' },
        price: { type: 'number', description: topic === 'merger' ? 'what the buyer pays the owners of the company it buys' : 'the price a unit' },
        quantity: { type: 'number', description: 'units a period' },
        policy: { type: 'array', items: { type: 'number', minimum: -1, maximum: 1 }, minItems: dims, maxItems: dims, description: `the policy the coalition governs by: ${dims} numbers from -1 to 1, axis 0 economic (+ favours redistribution)` }
    };
    const keys = TOPICS[topic].terms;
    return { type: 'object', properties: Object.fromEntries(keys.map(k => [k, props[k]])), required: [...keys], additionalProperties: false };
}

/** A topic's terms, held to their grammar: exactly its fields, each of its type. → a copy, or throws the reason. */
export function termsOf(topic, terms, dims = 2) {
    const t = TOPICS[topic];
    if (!t)
        throw Error(`no topic ${topic}; one of ${Object.keys(TOPICS).join(', ')}`);
    if (!isObj(terms))
        throw Error(`the terms of ${topic} are { ${t.terms.join(', ')} }`);
    for (const k of Object.keys(terms))
        if (!t.terms.includes(k))
            throw Error(`${topic} has no term ${k} (${t.terms.join(', ')})`);
    const out = {};
    for (const k of t.terms) {
        const v = terms[k];
        if (k === 'policy') {
            if (!(Array.isArray(v) && v.length === dims && v.every(x => finite(x) && x >= -1 && x <= 1)))
                throw Error(`policy is ${dims} numbers from -1 to 1`);
            out[k] = [...v];
        }
        else if (k === 'steps') {
            if (!(Number.isInteger(v) && v >= 1 && v <= 48))
                throw Error('steps is a whole number from 1 to 48');
            out[k] = v;
        }
        else {
            if (!(finite(v) && (k === 'price' && topic === 'merger' ? v >= 0 : v > 0)))
                throw Error(`${k} is a ${topic === 'merger' ? 'non-negative' : 'positive'} number`);
            out[k] = v;
        }
    }
    return out;
}

/**
 * An opening, held to who may talk with whom: `{ topic, with, terms, rounds?, deadline? }` from `opener` (an id) given
 * `kindOf(id)` (an actor's kind, or undefined). `rounds` defaults to and is at most `limits.rounds`; `deadline` (steps
 * after the opening step; 0 is this step only) to `limits.deadline`. → the normalized opening, or throws the reason.
 */
export function openingOf(opening, { opener, kindOf, dims = 2, limits = TALK_LIMITS }) {
    if (!isObj(opening))
        throw Error('an opening is { topic, with, terms }');
    const { topic } = opening, t = TOPICS[topic];
    if (!t)
        throw Error(`no topic ${topic}; one of ${Object.keys(TOPICS).join(', ')}`);
    if (kindOf(opener) !== t.opener)
        throw Error(`a ${t.opener} opens a ${topic} negotiation; ${opener} is a ${kindOf(opener)}`);
    const others = opening.with;
    if (!Array.isArray(others) || !others.length || new Set(others).size !== others.length || others.includes(opener))
        throw Error('with names the other parties, each once, not the opener');
    for (const id of others)
        if (!kindOf(id))
            throw Error(`no actor ${id}`);
    const kinds = others.map(kindOf);
    if (topic === 'wage' && !(others.length === 1 && kinds[0] === 'person'))
        throw Error('a wage negotiation is with one person');
    if ((topic === 'supply' || topic === 'merger') && !(others.length === 1 && kinds[0] === 'company'))
        throw Error(`a ${topic} negotiation is with one company`);
    if (topic === 'coalition' && !kinds.every(k => k === 'org' || k === 'person'))
        throw Error('a coalition negotiation is with organisations and persons');
    const bound = (v, max, what, min) => {
        if (v === undefined)
            return max;
        if (!(Number.isInteger(v) && v >= min && v <= max))
            throw Error(`${what} is a whole number from ${min} to ${max}`);
        return v;
    };
    return { topic, with: [...others], terms: termsOf(topic, opening.terms, dims), rounds: bound(opening.rounds, limits.rounds, 'rounds', 1), deadline: bound(opening.deadline, limits.deadline, 'deadline', 0) };
}

/** A talk opened at `step` by `opener` with a normalized opening. */
export function openTalk({ id, step, opener, opening, note }) {
    return {
        id, topic: opening.topic, opener, parties: [opener, ...opening.with], opened: step, rounds: opening.rounds, until: step + opening.deadline,
        round: 0, offer: { by: opener, terms: opening.terms }, accepted: [opener], state: 'open',
        history: [{ by: opener, move: 'offer', terms: opening.terms, step, round: 0, ...(note ? { note } : {}) }]
    };
}

/** The parties whose turn it is in this round, in order: the counterparties, then the opener; who has accepted has none. */
export const turnOrder = talk => [...talk.parties.slice(1), talk.parties[0]];

/**
 * One party's move: `accept`, `counter` (with terms already held to their grammar), `walk_away`, or `silent` /
 * `invalid` (no move). The note rides along unread. → the talk's state.
 */
export function applyMove(talk, { by, move, terms, note, step, reason }) {
    if (talk.state !== 'open')
        throw Error(`the talk ${talk.id} is ${talk.state}`);
    if (!talk.parties.includes(by))
        throw Error(`${by} is not a party to ${talk.id}`);
    talk.history.push({ by, move, ...(terms ? { terms } : {}), step, round: talk.round + 1, ...(note ? { note } : {}), ...(reason ? { reason } : {}) });
    if (move === 'accept' && !talk.accepted.includes(by))
        talk.accepted.push(by);
    else if (move === 'counter') {
        talk.offer = { by, terms };
        talk.accepted = [by];
    }
    else if (move === 'walk_away')
        talk.state = 'walked';
    if (talk.state === 'open' && talk.parties.every(p => talk.accepted.includes(p)))
        talk.state = 'agreed';
    return talk.state;
}

/** The end of a round at `step`: a talk still open ends at its rounds, or at its deadline. → the talk's state. */
export function endRound(talk, step) {
    talk.round++;
    if (talk.state === 'open' && talk.round >= talk.rounds)
        talk.state = 'max_rounds';
    else if (talk.state === 'open' && step >= talk.until)
        talk.state = 'deadline';
    return talk.state;
}

/** The act an agreed talk becomes (a command of the opener's actor): `{ verb: 'act', system, actor, action, value, negotiation }`. */
export function agreementAct(talk, system, kindOf) {
    const t = talk.offer.terms, [other] = talk.parties.slice(1);
    const value = talk.topic === 'wage' ? { person: other, wage: t.wage, steps: t.steps }
        : talk.topic === 'supply' ? { seller: other, price: t.price, quantity: t.quantity, steps: t.steps }
            : talk.topic === 'merger' ? { target: other, price: t.price }
                : { members: talk.parties.filter(p => kindOf(p) === 'org'), voters: talk.parties.filter(p => kindOf(p) === 'person'), policy: [...t.policy] };
    return { verb: 'act', system, actor: talk.opener, action: TOPICS[talk.topic].act, value, negotiation: talk.id };
}

/**
 * The talks a run's decisions stream recorded (`negotiation-open`, `-turn`, `-end`), by id, in the order they opened:
 * `{ id, topic, opener, with, opened, open, turns, end }`.
 */
export function talksOf(records) {
    const talks = new Map();
    for (const r of records) {
        if (r.event === 'negotiation-open')
            talks.set(r.negotiation, { id: r.negotiation, topic: r.topic, opener: r.actor, with: r.with, opened: r.step, open: r, turns: [], end: null });
        else if (r.event === 'negotiation-turn')
            talks.get(r.negotiation)?.turns.push(r);
        else if (r.event === 'negotiation-end') {
            const k = talks.get(r.negotiation);
            if (k)
                k.end = r;
        }
    }
    return talks;
}

/**
 * The talks live in the step before playhead `step` (the kernel stepped `step` times took that step last): opened before
 * it and not ended before it. Each `{ id, topic, opener, with, state, round, terms, by }`: its state then (`open`, or how
 * it ended in that step), the rounds it had taken, and the standing offer and who made it.
 */
export function talksAt(records, step) {
    const last = step - 1, out = [];
    for (const k of talksOf(records).values()) {
        if (!(k.opened <= last) || (k.end && k.end.step < last))
            continue;
        const turns = k.turns.filter(t => t.step <= last);
        let offer = { by: k.opener, terms: k.open.terms };
        for (const t of turns)
            if (t.move === 'counter')
                offer = { by: t.actor, terms: t.terms };
        const ended = k.end && k.end.step <= last;
        out.push({ id: k.id, topic: k.topic, opener: k.opener, with: k.with, state: ended ? k.end.state : 'open', round: ended ? k.end.round : turns.reduce((m, t) => Math.max(m, t.round), 0), terms: offer.terms, by: offer.by });
    }
    return out;
}
