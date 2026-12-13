/**
 * THE ENGINEERING JOB'S SUBAGENTS (docs/next/serverless.md § B, item 3): each step of a job's plan, as one function of
 * its edge and its arguments. `edge.agent(name, args)` runs one: on a computer in this process (./engineering-edge.mjs),
 * in the Workflow as a child Workflow that runs this same function with its own edge. The arguments are JSON there:
 * the job's door and token come with them, and a subagent makes its model (`jobChat`) and its quotes from them; on a
 * computer the job's own functions come too, and are used.
 */
import { design as electronicsDesign } from './electronics-agent.mjs';
import { designBody } from './body-agent.mjs';
import { design as firmwareDesign } from './firmware-agent.mjs';
import { mechanicalJobStep } from './mech-agent.mjs';
import { jobChat } from './model-agent.mjs';
import { wiringStep } from './wiring.mjs';

const chatOf = (edge, a) => a.chat ?? jobChat({ door: a.door, token: a.token });
const sayOf = (edge, a) => a.say ?? edge.say ?? (() => { });
const quoteOf = a => a.quote ?? (async needs => {
    const r = await fetch(`${a.door}/quotes`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ needs }) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok)
        throw Error(`the job's door answered the quotes ${r.status}: ${b.detail ?? b.error ?? ''}`);
    return b;
});
/** What a subagent is given but the job's functions and its credentials, for the steps that cross to a host. */
const plain = ({ chat, say, quote, door, token, ...rest }) => rest;

/**
 * The mechanical engineer's body (./mech-agent.mjs): on a computer in this process, with a 3D design service of its
 * own; in the Workflow its loop runs here, each model call a step and each tool call a file of the folder or a short
 * host call (docs/next/serverless.md § B, item 8: no container waits on a model).
 */
async function mechanical(edge, a) {
    if (edge.where === 'computer')
        return (await import('./engineering.mjs')).mechanicalStep({ ...a, chat: chatOf(edge, a), quote: quoteOf(a), say: sayOf(edge, a) });
    return mechanicalJobStep({ ...plain(a), chat: chatOf(edge, a), say: sayOf(edge, a), edge, door: a.door, token: a.token });
}

export const AGENTS = {
    electronics: (edge, a) => electronicsDesign({ ...plain(a), chat: chatOf(edge, a), say: sayOf(edge, a), edge }),
    firmware: (edge, a) => firmwareDesign({ ...plain(a), chat: chatOf(edge, a), say: sayOf(edge, a), edge }),
    wiring: (edge, a) => edge.step('wiring', () => wiringStep({ ...plain(a), say: sayOf(edge, a), fs: edge.folder })),
    // The modular body: its look chosen by the step's model, each try one host call (./body-agent.mjs).
    body: (edge, a) => designBody({ edge, chat: a.chat || a.door ? chatOf(edge, a) : null, a: plain(a), say: sayOf(edge, a) }),
    mechanical,
    enclosure: mechanical,
};
