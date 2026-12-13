const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Constraints only intersect authority. A transition is earned by a successful admitted action, never by a prompt. */
export function validateConstraint(machine) {
    if (!object(machine) || typeof machine.name !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(machine.name) ||
        !object(machine.states) || !Object.hasOwn(machine.states, machine.initial))
        throw Error('constraint needs name, initial, and states');
    const states = Object.entries(machine.states);
    if (!states.length || states.length > 64 || JSON.stringify(machine).length > 32768) throw Error('constraint too large');
    for (const [, rules] of states) {
        if (!Array.isArray(rules) || rules.length > 64) throw Error('a state is an array of allowed actions');
        for (const r of rules) {
            if (!object(r) || typeof r.action !== 'string' || !r.action || r.action === '*' ||
                (r.next !== undefined && !Object.hasOwn(machine.states, r.next)) ||
                (r.equals !== undefined && !object(r.equals))) throw Error('invalid constraint action');
        }
    }
    return JSON.parse(JSON.stringify(machine));
}

export function imposeConstraint(current, machine) {
    const m = validateConstraint(machine);
    const state = current ?? { machines: [], pending: null };
    if (state.pending) throw Error('an action is pending; constraints cannot change during execution');
    const existing = state.machines.find(x => x.machine.name === m.name);
    if (existing) {
        if (JSON.stringify(existing.machine) !== JSON.stringify(m)) throw Error('an imposed constraint cannot be replaced');
        return state;
    }
    if (state.machines.length >= 16) throw Error('too many constraints');
    return { ...state, machines: [...state.machines, { machine: m, state: m.initial }] };
}

function equalFields(wanted, actual) {
    return Object.entries(wanted).every(([k, v]) => Object.hasOwn(actual, k) &&
        (object(v) ? object(actual[k]) && equalFields(v, actual[k]) : JSON.stringify(v) === JSON.stringify(actual[k])));
}

/**
 * Reserve before dispatch. A process lost during dispatch leaves pending, so another call cannot skip or retry it.
 * The reservation names the action it is about, never its payload: the person deciding an unknown outcome reads which
 * command is in doubt (docs/agent-bootstrap.md § reconciling a pending outcome), and a payload can hold a secret.
 */
export function reserveConstraint(current, action, payload, token) {
    if (!current?.machines?.length) return { state: current, constrained: false };
    if (current.pending) throw Error('constraint outcome unknown or action in progress');
    const next = current.machines.map(({ machine, state }) => {
        const matches = machine.states[state].filter(r => r.action === action && equalFields(r.equals ?? {}, payload));
        if (matches.length !== 1) throw Error(`constraint ${machine.name} refuses ${action} in ${state}`);
        return matches[0].next ?? state;
    });
    return { constrained: true, state: { ...current, pending: { token, next, action } } };
}

export function settleConstraint(current, token, outcome) {
    if (current?.pending?.token !== token) throw Error('constraint reservation changed');
    if (outcome === 'unknown') return current;
    return {
        machines: current.machines.map((m, i) => ({ ...m, state: outcome === 'success' ? current.pending.next[i] : m.state })),
        pending: null,
    };
}

/** How many reconciliation decisions the state keeps. Enough to explain the machine's present, not a log. */
const RECONCILED_KEPT = 10;

/**
 * A person's decision about a dispatch whose outcome is unknown (docs/agent-bootstrap.md § device-action state machines).
 * The reservation is settled as the person states — `success` advances the machine as the rule says, `failure` keeps the
 * state — and the decision is kept with the state, naming the person and the evidence, so the next transition is one
 * somebody can account for. Only a reservation that is still pending can be reconciled: a stale token is refused, never
 * applied to the wrong action.
 */
export function reconcileConstraint(current, token, outcome, decision) {
    if (outcome !== 'success' && outcome !== 'failure') throw Error('a reconciliation states success or failure');
    if (!current?.pending) throw Error('no action is pending');
    if (current.pending.token !== token) throw Error('constraint reservation changed');
    if (!object(decision) || typeof decision.by !== 'string' || !decision.by || typeof decision.evidence !== 'string')
        throw Error('a reconciliation names the person deciding and the evidence');
    const settled = settleConstraint(current, token, outcome);
    const kept = [...(current.reconciled ?? []), { token, outcome, by: decision.by, evidence: decision.evidence, at: decision.at ?? null }];
    return { ...settled, reconciled: kept.slice(-RECONCILED_KEPT) };
}
