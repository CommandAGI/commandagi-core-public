/**
 * THE ENGINEERING JOB'S EDGE ON A COMPUTER (docs/next/serverless.md § B, one implementation, two edges). The agents
 * and the job (./engineering.mjs, ./electronics-agent.mjs, ./firmware-agent.mjs, ./wiring.mjs) are one
 * implementation; what differs between a computer and the Workflow is this object, which they are given:
 *
 *   folder        the job's files (./job-folder.mjs here; R2 in the Workflow)
 *   step(n, fn)   one durable piece of work: here its body, now; in the Workflow a step, never run twice, whose
 *                 changes to the folder are kept with its answer
 *   host(f, a)    a host function (./engineering-host.mjs): here in this process; in the Workflow in a container
 *   agent(n, a)   a subagent's step (./engineering-agents.mjs): here in this process; in the Workflow a child Workflow
 *   now()         the clock: here Date.now(); in the Workflow the time the last step ended, so a replay reads the same
 *   where         where it runs, as a step's record says it
 *
 * The Workflow's edge is deployments/platform/cloudflare/engineering-worker/src/edge.ts.
 */
import { nodeFolder } from './job-folder.mjs';
import { runHost } from './engineering-host.mjs';

export function computerEdge({ root, where = 'computer' }) {
    const edge = {
        where,
        folder: nodeFolder(root),
        step: (_name, fn) => fn(),
        host: (name, args, { say } = {}) => runHost(name, args, { say }),
        agent: async (name, args) => (await import('./engineering-agents.mjs')).AGENTS[name](edge, args),
        now: () => Date.now(),
    };
    return edge;
}
