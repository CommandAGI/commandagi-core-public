/**
 * A THREAD'S SOURCES IN ITS MEMBERS' PROMPT (pure; docs/worlds-and-runs.md § a thread's configuration, docs/agent-clis.md
 * § a thread's sources in the prompt). A thread's `attachments.tsx` names the files its members work from (`<file ref>`)
 * and the connected services they may use (`<connection ref>`). Each turn's system prompt names them: a file by its
 * address, a connection by its ref and what it offers. A connection the member cannot use is refused by name, with the
 * reason, and recorded in the run (an agent turn's `sources` event). The host (runtime/local-host/agent-clis.mjs) and the
 * cloud's thread object (api-worker data/thread-sources.ts) resolve the refs; both say them with these functions, so a
 * member reads the same section on either.
 */

/** A connection's ref: an integration's id, or `<integration id>/<connection id>` (that one account). */
export const CONNECTION_REF = /^[a-z0-9][a-z0-9_.-]{0,63}(?:\/[A-Za-z0-9_.:@-]{1,128})?$/;

/** `github` → { integration: 'github', connection: null }; `slack/c_1` → { integration: 'slack', connection: 'c_1' }. */
export function connectionRefOf(ref) {
    if (typeof ref !== 'string' || !CONNECTION_REF.test(ref)) throw Error(`a connection's ref is an integration's id or <integration id>/<connection id>, not ${JSON.stringify(ref)}`);
    const [integration, connection = null] = ref.split('/');
    return { integration, connection };
}

const line = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * The section of the members' system prompt, or '' when the thread has no sources.
 *   files        [{ ref, address }]            each attached file, its ref resolved to an address
 *   connections  [{ ref, account?, offers }]    each connection the member may use: the account it acts as (its name)
 *                                              and what it offers (the tools or the capabilities, in words)
 *   refused      [{ ref, why }]                 each connection the member may not use, and why
 *   machines     [{ address?, id?, name? }]     each attached machine: a unit by its address, an account's by its id
 */
export function sourcesSection({ files = [], connections = [], refused = [], machines = [] } = {}) {
    if (!files.length && !connections.length && !refused.length && !machines.length) return '';
    const out = ['THE THREAD\'S SOURCES — what this thread was given to work from (its attachments.tsx).'];
    if (files.length) {
        out.push('Files to work from (read them with your tools; an address names each):');
        for (const f of files) out.push(`- ${line(f.address, 600)}${f.ref !== f.address ? ` (attached as ${line(f.ref, 300)})` : ''}`);
    }
    if (connections.length) {
        out.push('Connections you may use:');
        for (const c of connections) out.push(`- ${c.ref}${c.account ? ` (the account ${line(c.account, 200)})` : ''}: ${line(c.offers, 600)}`);
    }
    if (machines.length) {
        out.push('Machines to work with (a unit by its address: open its channels with your tools, under your grants; an account\'s machine by its id):');
        for (const m of machines) out.push(`- ${m.name ? `${line(m.name, 200)}: ` : ''}${m.address ? line(m.address, 600) : `the account's machine ${line(m.id, 200)}`}`);
    }
    if (refused.length) {
        out.push('Connections attached to the thread that you may not use (do not try them; say so when the work needs one):');
        for (const c of refused) out.push(`- ${c.ref}: ${line(c.why, 600)}`);
    }
    return out.join('\n');
}

/** What the run records of a turn's sources: the files' addresses, the usable connections' refs, the refusals. */
export function sourcesRecord({ files = [], connections = [], refused = [], machines = [] } = {}) {
    return {
        files: files.slice(0, 100).map(f => line(f.address, 600)),
        ...(machines.length ? { machines: machines.slice(0, 100).map(m => m.address ? line(m.address, 600) : `id:${line(m.id, 200)}`) } : {}),
        connections: connections.slice(0, 100).map(c => c.ref),
        refused: refused.slice(0, 100).map(c => ({ ref: c.ref, why: line(c.why, 600) })),
    };
}
