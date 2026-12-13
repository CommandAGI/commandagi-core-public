/**
 * Which of an agent thread's agents a person must unblock (pure): the ones whose constraint state holds a reservation
 * left pending by a dispatch whose outcome the transport lost (docs/agent-bootstrap.md § reconciling a pending
 * outcome). An agent with machines but nothing pending is not blocked — its own next action settles them.
 *
 *   agents    [{ id, name }] as the thread view lists its members
 *   stateOf   id → the agent's constraint state, or null when it could not be read
 *   → [{ id, name, action, token, machines: [{ name, state }] }]
 *
 * The row names the action in doubt (the verb the reservation kept, never its payload) and each machine's state, so the
 * person can say whether it executed with the evidence at hand.
 */
export function blockedAgents(agents, stateOf) {
    return (agents ?? []).flatMap(agent => {
        const state = stateOf?.(agent.id);
        if (!state?.pending)
            return [];
        return [{
            id: agent.id,
            name: agent.name || agent.id,
            action: state.pending.action ?? null,
            token: state.pending.token,
            machines: (state.machines ?? []).map(m => ({ name: m.machine?.name ?? '', state: m.state })),
        }];
    });
}
