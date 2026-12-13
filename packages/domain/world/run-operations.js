/**
 * A RUN'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell): fork a run into a simulation at a
 * moment, and start a thread (a run with a conversation). Each opens in the shell's op panel (workbench/op-panel.js)
 * from the place it is asked for: the timeline's fork, the run panel's "start thread".
 *
 *   ctx.fork(at)           forks the run shown at `at` (ms): a simulated run of the same file → { run }
 *   ctx.startThread(title, reality) starts a thread run of the file shown → { run }
 *   ctx.say(key, english, values)
 *
 * In the page, a fork and a thread are written by the page, which holds the run's streams (workbench/runs.js,
 * devices.js). An agent reaches both on the local host (`run_fork`, `run_start_thread`: local-host/mcp.mjs `runHost`),
 * where the host's own recorder writes the run (local-host/control.mjs) and holds it open there:
 *
 *   run_fork          `run` names the run to fork. The fork is a simulated run of the file that run is of (a physical
 *                     world's twin is such a run, never a second world). The host writes the new run with each unit's
 *                     state at the moment as its first records; a channel opened with `reality: simulation` on that
 *                     world joins it, and its simulator starts from that state.
 *   run_start_thread  `of` names the file the thread is about (or nothing), and `reality` what its run is, written into
 *                     run.json at its birth. The principal that starts it joins the run. It grants nothing: a physical
 *                     thread started at the page gives its agent control of a physical world
 *                     (`threads.agentControl`), and a principal grants one with the MCP tool `grant`.
 *
 * Both need a principal credential, and each is recorded with the principal before the run is written.
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
export const RUN_ROOT = 'workbench.run';

export const RUN_MESSAGES = {
    operations: {
        fork: {
            label: 'Fork into a simulation',
            description: 'Start a simulation from this moment of the run: a simulated run of the same file that begins with what the run had recorded by then.',
            params: { at: 'Moment' },
        },
        startThread: {
            label: 'Start a thread',
            description: 'Start a thread about this file: a run with a conversation, which people, agents and units join.',
            params: { title: 'Title', reality: 'Reality' },
            values: { reality: { simulation: 'Simulation', physical: 'Physical · real hardware' } },
        },
    },
    errors: {
        badMoment: '{at} is not a time',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, RUN_MESSAGES.errors[key], values) : RUN_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${RUN_ROOT}.operations.${id}.label`;

export const forkOperation = Object.freeze({
    id: 'fork',
    label: label('fork'),
    icon: 'git-branch',
    params: {
        type: 'object',
        properties: {
            at: { type: 'string', pattern: '\\S', description: 'The moment the simulation starts from: an ISO time inside the run.' },
        },
        required: ['at'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const t = Date.parse(p.at);
        if (Number.isNaN(t))
            throw refused(ctx, 'badMoment', { at: p.at });
        return ctx.fork(t);
    },
});

export const startThreadOperation = Object.freeze({
    id: 'startThread',
    label: label('startThread'),
    icon: 'message',
    params: {
        type: 'object',
        // A default of '' keeps the field a plain text field: a thread needs no title.
        properties: {
            title: { type: 'string', default: '', description: 'What the thread is about (it may be empty).' },
            // No default: a thread that says no reality has none until a channel joins it.
            reality: { type: 'string', enum: ['simulation', 'physical'], description: 'The run reality, written before its first record. A design accepts simulation only. Absent: stated when a channel joins.' },
        },
        required: [],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return ctx.startThread((p.title ?? '').trim(), p.reality);
    },
});

const SURFACE = { prefix: 'run', root: RUN_ROOT, messages: RUN_MESSAGES };
/** How an agent forks: `run_fork` takes the run to fork beside the params. */
export const FORK_AGENT = {
    ...SURFACE,
    target: { properties: { run: { type: 'string', pattern: '\\S', description: 'The run to fork: its folder (<folder>/runs/<id>), as an address, an absolute path, or a path relative to the folder.' } }, required: ['run'] },
    note: 'The fork is a simulated run (reality: simulation) of the file the run is of, beside it: a fork never reaches hardware, and it never writes the run it forks. It is open on this host: open_channel with reality simulation on that world joins it, and each simulator starts from the state the fork recorded (a state unknown at that moment stays unknown). close_run ends it. Needs your principal credential; recorded with your principal before the run is written. A simulated result is never physical evidence.',
};
/** How an agent starts a thread: `run_start_thread` takes the file it is about beside the params. */
export const THREAD_AGENT = {
    ...SURFACE,
    target: { properties: { of: { type: 'string', pattern: '\\S', description: 'The file the thread is about (a world, a 3D document, a study …): an address, an absolute path, or a path relative to the folder. Absent: a thread about nothing in particular, in the folder.' } }, required: [] },
    note: 'The run is recorded beside the file (or in the folder when that folder is read-only here) and is open on this host: you join it as its first member, thread_say speaks in it, thread_read reads it, and close_run ends it. Say reality to write it from birth; otherwise it has no reality until a channel joins it. Needs your principal credential; recorded with your principal before the run is written. Starting a thread gives nobody control of a device: grants are made by an account.',
};

/** This module as the shell's index lists it (./declared.js): both operations are tools of the local host (`host: 'run'`). */
export const RUN = {
    root: RUN_ROOT, messages: RUN_MESSAGES, operations: [forkOperation, startThreadOperation],
    agents: [{ op: forkOperation, agent: FORK_AGENT, host: 'run' }, { op: startThreadOperation, agent: THREAD_AGENT, host: 'run' }],
};
