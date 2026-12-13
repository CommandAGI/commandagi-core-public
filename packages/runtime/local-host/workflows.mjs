/**
 * Workflows on this computer (docs/workflows.md): run a `.flow.*` document as a run of it. The document is the process
 * flow's, extended (`packages/domain/world/flows.js`); the run is recorded beside it (`runs/<id>/run.json`, `of` the
 * flow) and its `steps` stream holds one record per step: what the step did, what its `<expect>`s observed, and a
 * surprise when a step did not do what the document says.
 *
 * What runs here, and what does not yet:
 *
 *   command   a command in this host's shell, in the flow's folder, its text bound at the edge (`${input:name}` the
 *             run's value, `${env:NAME}` a secret of the host's store). A command acts on this host, so its run says
 *             physical: a simulated run commands nothing.
 *   workflow  the workflow its `ref` names, as a child run whose `parent` names this run and the step: the tree of runs
 *             a reader counts (docs/research/workflows.md). It runs in this run's reality, and the run's bound inputs
 *             go to it by name.
 *   message   a post in the run's thread, or to a person in it, through the host's thread door and the outbound guard;
 *             the first reply within the step's `<expect within>` is its observation. A command line reaches that door
 *             through the running host's routes (hostThreads below).
 *   agent     a task handed to the thread's member its `ref` names, worked by the host's task loop; the task's outcome
 *             within the step's bound is its observation. A task unfinished at the bound stays open, and the step is
 *             unknown.
 *   computer  a goal handed to the computer-use agent on a private screen of this host, as the principal of the grant
 *             that names the run's thread (./cua/flow-computer.mjs); no such grant, and the step is refused. Steps of
 *             one channel share a screen, and the run's end removes it.
 *   robot     one command on a unit's channel of a world, through the host's control door in the run's reality
 *             (./flow-robot.mjs): control checks the grant, the driver holds the bounds, every command is recorded
 *             with its principal before it is sent, and a stop or the step's bound sends the safing verb.
 *   other     decision has no executor here yet, and a work step is a person's time on a tool: the
 *             step is recorded unknown with the reason, and the run stops there. A note step is context and passes.
 *             Nothing is retried and nothing is inferred.
 *
 * A step's longest `<expect within>` bounds it, whatever its kind: a command and a called workflow are stopped there, a
 * chain's player and a computer step's agent stop there, a message and an agent step stop waiting. What was not done by
 * then is `unknown`.
 *
 * The records hold the document's text, never a bound value: a secret appears in no run file, and what a command
 * printed is scrubbed of every value the run bound before it is written.
 */
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { folderSink } from './control.mjs';
import { evaluateCodePart } from './code.mjs';
import { RunWriter } from '../adapters/streams.js';
import { parseRecords } from '../../domain/world/streams.js';
import { approversOf, checkFlow, eligibleApprover, observationHolds, placeholders, scrub, substitute, workflowOrder, WORKFLOW_STEPS } from '../../domain/world/flows.js';
import { madeFor } from './grants.mjs';

/**
 * The bounds of one run: how long a command or an agent step with no `within` may take, how much of what a step's
 * channel said is kept in the record, and how often a step that waits on a thread reads it.
 */
export const WORKFLOW_LIMITS = Object.freeze({ stepMs: 120_000, outputBytes: 8 * 1024, pollMs: 250 });

const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const nameOf = rel => path.posix.basename(rel);
/** The ref a run's run.json writes for the file it is of (`../../Ship.flow.tsx`), or for another file beside it. */
const refFromRun = (rel, other = rel) => path.posix.relative(`${path.posix.dirname(rel)}/runs/r`, other);
/** The ref from this run's run.json (`rel`, `id`) to the run.json of the run whose step called it. */
const refToParent = (rel, id, parent) => path.posix.relative(
    path.posix.dirname(path.posix.join(path.posix.dirname(rel), 'runs', id, 'run.json')),
    path.posix.join(path.posix.dirname(parent.rel), 'runs', parent.runId, 'run.json'));
/** The absolute folder of a root-relative path. */
const folderOf = (root, rel) => path.join(root, ...path.posix.dirname(rel).split('/').filter(d => d && d !== '.'));

/**
 * The flow a `.flow.*` declares, through the sandbox that reads every document in code (`io`: read and run, as the
 * check has them). A file that declares something else, or nothing, is refused by name.
 */
export async function declaredFlow(rel, io) {
    const result = await evaluateCodePart({ rel, read: p => io.read(p) });
    const run = result.runs[0];
    if (run?.error)
        throw refuse(`${rel}: ${run.error}`);
    if (run?.document?.format !== 'flow')
        throw refuse(`${rel} declares ${run?.document?.format ?? 'no document'}, not a flow (<flow>)`);
    return run.document.document;
}

/** The principal that runs (`person:<id>` | `agent:<id>`) → ['person' | 'agent', id]; a refusal otherwise. */
function principalOf(principal) {
    const at = typeof principal === 'string' ? principal.indexOf(':') : -1;
    if (at < 1 || !principal.slice(at + 1))
        throw refuse('a workflow run names the principal that runs it (person:<id> or agent:<id>)');
    return [principal.slice(0, at), principal.slice(at + 1)];
}

/**
 * The values a run binds, by their reference: `input:<name>` for each declared input the caller gives (else its
 * default; a required input with neither is refused) → Map. A value is held here and at the edge that acts; the
 * document and the records keep the name.
 */
function boundInputs(flow, inputs, inherited) {
    const declared = flow.inputs ?? [];
    for (const name of Object.keys(inputs ?? {}))
        // A called workflow takes the values it declares and ignores the ones a caller happened to hold.
        if (!inherited && !declared.some(i => i.name === name))
            throw refuse(`the workflow declares no input ${name} (its inputs: ${declared.map(i => i.name).join(', ') || 'none'})`);
    const values = new Map(), hidden = [], secret = new Set();
    for (const input of declared) {
        let value = Object.hasOwn(inputs ?? {}, input.name) ? inputs[input.name] : input.default;
        if (value === undefined) {
            if (input.required === false)
                continue;
            throw refuse(`the workflow requires the input ${input.name}, and the run gives it no value (--input ${input.name}=…)`);
        }
        if (input.type === 'number') {
            value = typeof value === 'number' ? value : Number(value);
            if (!Number.isFinite(value))
                throw refuse(`the input ${input.name} is a number, not ${JSON.stringify(value)}`);
        }
        else if (input.type === 'boolean') {
            if (value !== true && value !== false && value !== 'true' && value !== 'false')
                throw refuse(`the input ${input.name} is true or false, not ${JSON.stringify(value)}`);
            value = value === true || value === 'true';
        }
        else
            value = String(value);
        values.set(`input:${input.name}`, value);
        // Only a private input's value is held out of what the run writes: a person's own value is the run's to show.
        if (input.private === true) {
            hidden.push(value);
            secret.add(input.name);
        }
    }
    return { values, hidden, secret };
}

/**
 * The values one text needs, from the run and the host's secret store: `${env:NAME}` is read here, where it acts, and
 * never written. → { values (the run's, extended), missing: ['env:NAME', …] }. A name the store does not hold is
 * missing, never empty: a half-bound command would act on a wrong text.
 */
function valuesFor(text, values, secrets) {
    const extended = new Map(values);
    const missing = [];
    for (const p of placeholders(text)) {
        if (p.kind !== 'env')
            continue;
        const key = `env:${p.name}`;
        if (extended.has(key))
            continue;
        if (typeof secrets?.[p.name] === 'string' && secrets[p.name])
            extended.set(key, secrets[p.name]);
        else
            missing.push(key);
    }
    return { values: extended, missing };
}

/**
 * One command in this host's shell → { exit, output, detail? }: a command that did not finish has no exit code. It runs
 * in a process group of its own, because the bound must end what it started too: a child left alive would hold the
 * command's pipes open, and the answer would wait for that child and not for the bound.
 */
function runShell(text, { cwd, timeoutMs, outputBytes, signal }) {
    return new Promise(resolve => {
        const held = { stdout: '', stderr: '' }, most = outputBytes * 8;
        const child = spawn('bash', ['-c', text], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stopped = null, printed = 0;
        const stop = how => {
            stopped ??= how;
            try {
                process.kill(-child.pid, 'SIGKILL');
            }
            catch { /* the command has just ended */ }
            child.stdout.destroy();
            child.stderr.destroy();
        };
        const onAbort = () => stop(`(${signal.reason?.message ?? 'its run was stopped'})`);
        const timer = setTimeout(() => stop(`after ${timeoutMs} ms`), timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        for (const name of ['stdout', 'stderr'])
            child[name].setEncoding('utf8').on('data', chunk => {
                held[name] = (held[name] + chunk).slice(-outputBytes);
                if ((printed += chunk.length) > most)
                    stop(`when it printed more than ${most} bytes`);
            });
        const end = answer => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve({ ...answer, output: `${held.stdout}${held.stderr}`.slice(-outputBytes) });
        };
        // A shell that did not start never closes.
        child.once('error', e => end({ exit: stopped ? null : 1, detail: e.message }));
        child.once('close', code => end(stopped ? { exit: null, detail: `the command was stopped ${stopped}: what it did is unknown` } : { exit: code ?? 1 }));
    });
}

/**
 * A step's text as it goes into a thread: a thread's files outlive the run and other readers see them, so a text that
 * would carry a private value or a secret is refused, not scrubbed. → { text } or { detail }.
 */
function threadText(text, ctx, into = 'a thread', because = 'a thread\'s files hold what is said in them') {
    const { text: filled, missing } = substitute(text, ctx.values);
    const unbound = [...missing, ...placeholders(filled).map(p => `${p.kind}:${p.name}`)];
    if (unbound.length)
        return { detail: `the instruction names ${[...new Set(unbound)].join(', ')}: a secret never goes into ${into}, and this run binds no such input` };
    if (ctx.hidden.some(v => String(v) && filled.includes(String(v))))
        return { detail: `the instruction carries a private value: ${because}, so it is not said` };
    return { text: filled };
}

/** Why a step that acts in a thread does not start in this run, or null. A simulated run reaches no real thread. */
function noThread(kind, ctx) {
    if (ctx.reality !== 'physical')
        return `a ${kind} step reaches the people and agents of a real thread: its run says physical, and this one is simulated`;
    if (!ctx.threads || !ctx.thread)
        return `a ${kind} step acts in a thread: this run names no thread (--thread on the command line, the Workflows app's thread field)`;
    return null;
}

/**
 * A step's command with every value bound, at the edge that runs it: { text, env: [the secrets it took] } or { detail }.
 * An input's value may itself be an environment reference (a private input a person bound as `${env:NAME}`): it is read
 * here, after the run's own values are filled in.
 */
function boundCommand(command, ctx) {
    const run = valuesFor(command, ctx.values, ctx.secrets);
    if (run.missing.length)
        return { detail: `the command names ${run.missing.join(', ')}, which the secret store does not hold` };
    const first = substitute(command, run.values);
    const edge = valuesFor(first.text, run.values, ctx.secrets);
    if (edge.missing.length)
        return { detail: `the command names ${edge.missing.join(', ')}, which the secret store does not hold` };
    if (ctx.reality !== 'physical')
        return { detail: 'a command runs in this host\'s shell: its run says physical, and this one is simulated' };
    const bound = substitute(first.text, edge.values);
    if (bound.missing.length)
        return { detail: `the command names ${bound.missing.join(', ')}, which this run binds no value for` };
    return { text: bound.text, env: [...edge.values].filter(([k]) => k.startsWith('env:')).map(([, v]) => v) };
}

/**
 * A computer step's values at its edge (docs/workflows.md § what is built, a private value at the computer's edge): a
 * public value is filled in, and a private input or a secret the step names stays as its reference, `${input:name}` or
 * `${env:NAME}`, which is all the agent, its model and every record see. → { values (for its instruction and params), privates: Map
 * reference → value (for control, which types it) } or { detail }.
 */
function computerEdge(step, ctx) {
    const values = new Map([...ctx.values].filter(([k]) => !(k.startsWith('input:') && ctx.secret.has(k.slice('input:'.length)))));
    const privates = new Map();
    const fromStore = (key, name) => {
        const value = ctx.secrets?.[name];
        if (typeof value !== 'string' || !value)
            return false;
        values.set(key, `\${env:${name}}`);
        privates.set(`\${env:${name}}`, value);
        return true;
    };
    for (const p of [step.instruction, ...(step.params ?? []).map(q => q.value)].flatMap(t => placeholders(String(t ?? '')))) {
        const key = `${p.kind}:${p.name}`;
        if (p.kind === 'input' && ctx.secret.has(p.name) && ctx.values.has(key)) {
            const value = String(ctx.values.get(key));
            // A private input a person bound as a secret's reference is that secret, typed under the grant that names it.
            const ref = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
            if (ref && !fromStore(key, ref[1]))
                return { detail: `the input ${p.name} names ${ref[0]}, which the secret store does not hold` };
            if (!ref) {
                values.set(key, `\${${key}}`);
                privates.set(`\${${key}}`, value);
            }
        }
        else if (p.kind === 'env' && !fromStore(key, p.name))
            return { detail: `the step names ${key}, which the secret store does not hold` };
    }
    // The accessibility tree clips a control's text (protocols/accessibility.js), and a clipped value would not be found
    // to be replaced by its reference: a value it would clip is not typed.
    const long = [...privates].find(([, v]) => v.length >= PRIVATE_MOST);
    if (long)
        return { detail: `${long[0]} is ${long[1].length} characters: a computer step types a private value of fewer than ${PRIVATE_MOST}` };
    return { values, privates };
}
const PRIVATE_MOST = 199;

/** The longest `within` of a step's expects, in seconds, or null. */
const longestWithin = step => (step.expects ?? []).reduce((most, e) => (e.within > (most ?? 0) ? e.within : most), null);

/** Why this run's signal ended a wait, as a clause: the host stopped, or the step that called this workflow ran out. */
const cutShort = ctx => (ctx.signal?.aborted ? `: ${ctx.signal.reason?.message ?? 'its run was stopped'}` : '');

/** `read()` until it answers, the time is out or the host stops. → its answer, or null. */
async function awaited(read, ms, ctx) {
    for (const end = Date.now() + ms; ;) {
        const got = await read();
        const left = end - Date.now();
        if (got || left <= 0 || ctx.signal?.aborted)
            return got ?? null;
        await sleep(Math.min(ctx.limits.pollMs, left), undefined, ctx.signal ? { signal: ctx.signal } : {}).catch(() => { });
    }
}

/** A task's statuses that end the wait: nobody works it now. A blocked task waits for what no bound of this run can give. */
const SETTLED = new Set(['done', 'blocked', 'cancelled', 'declined']);
const CHANNEL_THREAD = 'thread';

/**
 * The executors this host has, by action kind: each answers { status: 'ran' | 'unknown', observations, detail?, run? }.
 * A step's verdict is its `<expect>`s against what its executor observed, never the executor's own say-so.
 */
const EXECUTORS = {
    async command(step, ctx) {
        const bound = boundCommand(step.command, ctx);
        if (bound.detail)
            return { status: 'unknown', detail: bound.detail };
        const within = longestWithin(step);
        const r = await runShell(bound.text, { cwd: ctx.dir, timeoutMs: within === null ? ctx.limits.stepMs : within * 1000, outputBytes: ctx.limits.outputBytes, signal: ctx.signal });
        // A command's answer is compared as it came, and the values the run must hold out are scrubbed where it is
        // written (the record, the answer): an observation is evidence, and a secret in it would be a leak.
        const observations = { ...(r.exit === null ? {} : { exit: r.exit }), output: r.output };
        const held = [...ctx.hidden, ...bound.env];
        return r.exit === null ? { status: 'unknown', observations, held, detail: r.detail } : { status: 'ran', observations, held };
    },
    async message(step, ctx) {
        const refused = noThread('message', ctx);
        if (refused)
            return { status: 'unknown', detail: refused };
        const channel = String(step.channel ?? '');
        if (channel !== CHANNEL_THREAD && !channel.startsWith('person:'))
            return { status: 'unknown', detail: `the channel ${channel} is neither ${CHANNEL_THREAD} (the run's thread) nor person:<id> (a person in it)` };
        const said = threadText(step.instruction, ctx);
        if (said.detail)
            return { status: 'unknown', detail: said.detail };
        const person = channel === CHANNEL_THREAD ? null : channel;
        const posted = await ctx.threads.post({ run: ctx.thread, person, text: said.text, by: ctx.principal });
        const thread = { address: posted.address, post: posted.post };
        const within = longestWithin(step);
        if (within === null)
            return { status: 'ran', thread, observations: { posted: true } };
        // A wait the door ends (the host stopped under it) is a wait nobody finished: the post stands in the record.
        const reply = await awaited(() => ctx.threads.reply({ run: ctx.thread, seq: posted.seq, by: ctx.principal, from: person }), within * 1000, ctx).catch(e => e);
        if (reply instanceof Error)
            return { status: 'unknown', thread, observations: { posted: true }, detail: `posted, and the reply is unknown: ${reply.message}` };
        if (!reply)
            return { status: 'unknown', thread, observations: { posted: true }, detail: `posted, and no reply came within ${within} s${cutShort(ctx)}` };
        return { status: 'ran', thread, observations: { posted: true, reply: reply.text.slice(-ctx.limits.outputBytes), from: reply.from } };
    },
    async agent(step, ctx) {
        const refused = noThread('agent', ctx);
        if (refused)
            return { status: 'unknown', detail: refused };
        const said = threadText(step.instruction, ctx);
        if (said.detail)
            return { status: 'unknown', detail: said.detail };
        const handed = await ctx.threads.hand({
            run: ctx.thread, member: String(step.ref ?? ''), name: `${ctx.runId}-${step.id}`.replace(/[^A-Za-z0-9_-]/g, '-'),
            title: `${step.id}: ${said.text.split('\n')[0].slice(0, 120)}`, text: said.text, by: ctx.principal,
        });
        const thread = { address: handed.address, task: handed.task, member: handed.member };
        const seconds = longestWithin(step) ?? ctx.limits.stepMs / 1000;
        const settled = await awaited(async () => {
            const o = await ctx.threads.outcome({ task: handed.task });
            return SETTLED.has(o.status) ? o : null;
        }, seconds * 1000, ctx).catch(e => e);
        if (settled instanceof Error)
            return { status: 'unknown', thread, detail: `the task's outcome is unknown: ${settled.message}` };
        if (!settled)
            return { status: 'unknown', thread, detail: `the task is not finished within ${seconds} s${cutShort(ctx)}: it stays with ${handed.member}, and what it has done is unknown` };
        return { status: 'ran', thread, observations: { status: settled.status, done: settled.status === 'done', result: settled.text.slice(-ctx.limits.outputBytes) } };
    },
    async chain(step, ctx) {
        // A frozen chain is played on a computer channel by the host's chain door (./cua/flow-chain.mjs), which is
        // given to the run by whoever runs it: the page's sessions have one, the command line does not yet.
        if (typeof ctx.chains !== 'function')
            return { status: 'unknown', detail: 'a chain step plays a frozen skill on a computer: this run has no computer door (the Workflows app has one)' };
        const within = longestWithin(step);
        return ctx.chains(step, within === null ? ctx : { ...ctx, limits: { ...ctx.limits, seconds: within } });
    },
    async computer(step, ctx) {
        // The door is given to the run by whoever runs it, as a chain's: the page's sessions have one, the command line does not yet.
        if (!ctx.computers)
            return { status: 'unknown', detail: 'a computer step opens a private screen of this host: this run has no computer door (the Workflows app has one)' };
        if (ctx.reality !== 'physical')
            return { status: 'unknown', detail: 'a computer step acts on a real screen: its run says physical, and this one is simulated' };
        if (!ctx.thread)
            return { status: 'refused', detail: 'a computer step acts under the grant its thread holds: this run names no thread (the Workflows app\'s thread field)' };
        // A goal outlives the step in what the agent logs and learns, so a private value is in it only as its reference;
        // control types the value where the agent types the reference.
        const edge = computerEdge(step, ctx);
        if (edge.detail)
            return { status: 'unknown', detail: edge.detail };
        const { text: goal, missing } = substitute(step.instruction, edge.values);
        if (missing.length)
            return { status: 'unknown', detail: `the instruction names ${missing.join(', ')}, which this run binds no value for` };
        const held = [...ctx.hidden, ...edge.privates.values()];
        if (held.some(v => String(v) && goal.includes(String(v))))
            return { status: 'unknown', detail: 'the instruction carries a private value written out: a skill the agent learns would keep it, so name it by its reference (${input:name})' };
        const command = step.command === undefined ? null : boundCommand(step.command, ctx);
        if (command?.detail)
            return { status: 'unknown', detail: command.detail };
        const result = await ctx.computers.step(step, ctx, { goal, command: command?.text ?? null, seconds: longestWithin(step) ?? ctx.limits.stepMs / 1000, values: edge.values, privates: edge.privates });
        return { ...result, held: [...held, ...(command?.env ?? [])] };
    },
    async robot(step, ctx) {
        // The control door is given to the run by whoever runs it, as a computer's: the page's sessions have one.
        if (!ctx.robots)
            return { status: 'unknown', detail: 'a robot step acts through this host\'s control door: this run has no control door (the Workflows app has one)' };
        return ctx.robots.step(step, ctx);
    },
    async workflow(step, ctx) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(ctx.rel), String(step.ref ?? '')));
        if (target.startsWith('../') || path.posix.isAbsolute(target))
            return { status: 'unknown', detail: `${step.ref} is not a workflow in this drive` };
        // The bound reaches inside the child: its running step stops and no later step starts, so the child's own run
        // says where it was cut off.
        const within = longestWithin(step), bound = new AbortController();
        const timer = within === null ? null : setTimeout(() => bound.abort(Error(`the step that called this workflow had ${within} s`)), within * 1000);
        let child;
        try {
            child = await runWorkflow({
                rel: target, io: ctx.io, root: ctx.root, reality: ctx.reality, principal: ctx.principal, replica: ctx.replica, now: ctx.now,
                inputs: Object.fromEntries([...ctx.values].filter(([k]) => k.startsWith('input:')).map(([k, v]) => [k.slice('input:'.length), v])),
                secrets: ctx.secrets, limits: ctx.limits, inherited: true, thread: ctx.thread, threads: ctx.threads, computers: ctx.computers, robots: ctx.robots,
                signal: ctx.signal ? AbortSignal.any([ctx.signal, bound.signal]) : bound.signal,
                parent: { stream: ctx.stream, rel: ctx.rel, runId: ctx.runId, step: step.id },
                onStep: ctx.onStep,
            });
        }
        finally {
            clearTimeout(timer);
        }
        const observations = { done: child.status === 'pass', status: child.status, steps: child.steps.length };
        if (bound.signal.aborted && child.status !== 'pass')
            return { status: 'unknown', run: child.run, observations, detail: `${target} (${child.run}) is not finished within ${within} s: ${child.status}` };
        return { status: 'ran', run: child.run, detail: `ran ${target} (${child.run}): ${child.status}`, observations };
    },
};

/** The verdict of one step: its expectations against what its executor observed. */
function statusOf(expects) {
    return expects.some(e => e.status === 'fail') ? 'fail' : expects.some(e => e.status === 'unknown') ? 'unknown' : 'pass';
}

/**
 * Run the workflow `rel` (read through `io` — read and run, from `root`: the folder its refs are relative to) → { run,
 * of, reality, status, steps, surprise }. `reality` says what the run is, never inferred. `inputs` is the caller's
 * values by input name, `secrets` the host's secret store (a plain object of name → value, never written). `parent` is
 * the run whose step called this one ({ stream, ref, step }), when another workflow called it: a surprise that goes to
 * the parent is recorded there too. Throws before anything is written when the document cannot run as written (a check
 * finding of severity error, an input the run does not give).
 *
 * `onRun` is told the run as soon as it is open ({ run, of, reality, rel, stream }) and `gate` is awaited before each
 * acting step — the door a supervisor holds ({ docs/workflows.md § the app }); a gate that throws stops the run there,
 * and the run says `stopped`. A gate answers `{ approval }` for a step that waited for one (its `approval`): who decided,
 * as which approver, when, and whether it was approved; a rejected step does not act and is `refused`. A run with no
 * gate stops before a step that waits for an approval: nobody holds it. Both are absent from a run that goes straight
 * through. `thread` is the address of the
 * run's thread and `threads` the host's door into it (./agent-clis.mjs stepDoor, or hostThreads from a command line);
 * `computers` is the host's door to a private screen (./cua/flow-computer.mjs);
 * `signal` ends what a step is doing and starts no later one, and its reason says why.
 *
 * A gate that throws an error with `suspended: true` (the host stops while the run waits between steps) leaves the run
 * open: nothing is closed but its channels, and the answer's status is `suspended`. `resume` goes on with such a run, or
 * with one whose host died ({ writer: RunWriter.resume's, steps: the steps its records hold, inFlight: the id of a step
 * that was dispatched and has no record, surprise: the surprise its records hold }): the steps done are not run again,
 * and a step in flight is recorded `unknown`, never sent again, and its `surprise` decides as for any step that is not a
 * pass. The caller has read all of this from the run's files.
 */
export async function runWorkflow({ rel, io, root, reality, principal, replica, now, inputs = {}, secrets = {}, limits = {}, parent = null, inherited = Boolean(parent), onStep = () => { }, onRun = null, gate = null, chains = null, computers = null, robots = null, thread = null, threads = null, signal = null, resume = null }) {
    if (!['physical', 'simulation'].includes(reality))
        throw refuse(`${rel}: a workflow run says what it is (reality: physical or simulation), and this one says ${JSON.stringify(reality)}`);
    const [who, id] = principalOf(principal);
    const flow = await declaredFlow(rel, io);
    const verdict = await checkFlow(rel, io);
    const failed = verdict.findings.filter(f => f.severity === 'error');
    if (failed.length)
        throw refuse(`${rel} cannot run: ${failed.map(f => f.message).join('; ')}`, 422, { findings: verdict.findings });
    const order = workflowOrder(flow);
    if (order.cycle)
        throw refuse(`${rel} cannot run: the steps ${order.cycle.join(' follows ')} follow each other`, 422);
    const { values, hidden, secret } = boundInputs(flow, inputs, inherited);
    const bounds = { ...WORKFLOW_LIMITS, ...limits };
    const dir = folderOf(root, rel), ofRef = refFromRun(rel);
    let writer = resume?.writer;
    if (!writer) {
        writer = await RunWriter.start(folderSink(dir), { ofRef, reality, kind: 'recipe', title: (flow.name ?? nameOf(rel)).slice(0, 300), replica, ...(now ? { now } : {}) });
        // The link to the run that called this one names that run's run.json, which a run knows only once it has its id.
        if (parent) {
            writer.run = { ...writer.run, parent: { run: refToParent(rel, writer.id, parent), step: parent.step } };
            await writer.save();
        }
        writer.join({ [who]: id, reason: 'ran the workflow' });
        await writer.memberChain;
    }
    // A resumed run's steps stream was cut when its host stopped: opening it again starts a new span of the same file.
    const stream = await writer.open(null, WORKFLOW_STEPS);
    const ctx = { rel, io, root, dir, reality, principal, replica, now, values, hidden, secret, secrets, limits: bounds, stream, runId: writer.id, onStep, chains, computers, robots, screens: new Map(), thread, threads, signal };
    const steps = [...(resume?.steps ?? [])], done = new Set(steps.map(s => s.id));
    const run = `runs/${writer.id}`;
    let surprise = resume?.surprise ?? null, halt = null;
    onRun?.({ run, of: ofRef, reality, rel, stream, flow, order: order.order });
    // A run whose records hold a step that is not a pass had stopped there, whether or not its surprise was written.
    const before = steps.find(s => s.status !== 'pass');
    if (before && !surprise) {
        const step = (flow.steps ?? []).find(s => s.id === before.id) ?? {};
        surprise = { step: before.id, status: before.status, where: step.surprise ?? 'parent', ...(step.surpriseTo ? { to: step.surpriseTo } : {}), ...(before.detail ? { detail: before.detail } : {}) };
        stream.append({ src: 'operator', kind: 'event', event: 'surprise', data: surprise });
        await stream.flush();
    }
    try {
        for (const stepId of before ? [] : order.order) {
            if (done.has(stepId))
                continue;
            const step = (flow.steps ?? []).find(s => s.id === stepId);
            // A note is context: nothing acts, and it is the document's, not the run's.
            if (!step.kind || step.kind === 'note') {
                steps.push({ id: step.id, ...(step.kind ? { kind: step.kind } : {}), status: 'pass', expects: [] });
                continue;
            }
            const interrupted = resume?.inFlight === step.id;
            if (signal?.aborted && !interrupted) {
                halt = signal.reason ?? Error('the run was stopped');
                break;
            }
            // The approval a step waits for, as the gate decided it ({ decision, by, as, t }): an act of its principal,
            // recorded before the step goes on. A run with no gate has nobody to wait for, so it stops before the step.
            let decided = null;
            if (gate && !interrupted) {
                try {
                    decided = (await gate(step))?.approval ?? null;
                }
                catch (e) {
                    halt = e;
                    break;
                }
            }
            else if (!interrupted && approversOf(step).length) {
                stream.append({ src: 'operator', kind: 'event', event: 'approval', data: { op: 'wait', step: step.id, approval: step.approval } });
                await stream.flush();
                halt = Error(`the step ${step.id} waits for an approval (${step.approval}), and a run that no session holds cannot wait: start it from the pane or the host's workflow sessions`);
                break;
            }
            const executor = EXECUTORS[step.kind];
            let result;
            try {
                // A step its host was running when it stopped may have acted: what it did is unknown, and it is not sent again.
                result = interrupted
                    ? { status: 'unknown', detail: 'the host stopped during this step: whether it acted is unknown, and it is not sent again' }
                    : decided?.decision === 'reject'
                        ? { status: 'refused', detail: `${decided.by} rejected the step: it did not act` }
                    : executor
                        ? await executor(step, ctx)
                        : { status: 'unknown', detail: step.kind === 'work' ? 'a work step is a person\'s time on a tool: no executor here' : `a ${step.kind} step has no executor on this host yet` };
            }
            catch (e) {
                result = { status: 'unknown', detail: e.message };
            }
            // Compared as observed, written with every value the run must hold out taken back out.
            const keep = result.held ?? hidden;
            const expects = (step.expects ?? []).map(e => ({ name: e.name, equals: e.equals, ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}), ...(e.within !== undefined ? { within: e.within } : {}), ...observationHolds(e, result.observations ?? {}) }));
            const status = result.status === 'ran' ? statusOf(expects) : result.status === 'refused' ? 'refused' : 'unknown';
            const detail = result.detail ?? (expects.filter(e => e.status !== 'pass').map(e => e.detail).join('; ') || undefined);
            const written = expects.map(({ name, equals, status, detail }) => ({ name, equals, status, detail: typeof detail === 'string' ? scrub(detail, keep) : detail }));
            // A chain step also says what it expected and what it saw at the moment its surprise stopped it: the run
            // view shows both, not only the step's failure.
            const seen = { step: step.id, kind: step.kind, status, expects: written, ...(result.run ? { run: result.run } : {}), ...(result.chain ? { chain: result.chain } : {}), ...(result.thread ? { thread: result.thread } : {}), ...(result.computer ? { computer: result.computer } : {}), ...(result.robot ? { robot: result.robot } : {}), ...(detail ? { detail: scrub(detail, keep) } : {}), ...(decided ? { approval: decided } : {}) };
            stream.append({ src: 'operator', kind: 'event', event: 'step', data: seen });
            await stream.flush();
            steps.push({ id: step.id, kind: step.kind, status, expects: written, ...(result.run ? { run: result.run } : {}), ...(result.chain ? { chain: result.chain } : {}), ...(result.thread ? { thread: result.thread } : {}), ...(result.computer ? { computer: result.computer } : {}), ...(result.robot ? { robot: result.robot } : {}), ...(seen.detail ? { detail: seen.detail } : {}), ...(decided ? { approval: decided } : {}) });
            onStep(steps.at(-1));
            if (status === 'pass')
                continue;
            // A step that did not do what the document says: the surprise goes where the document says it goes, and the
            // run stops there. Nothing later runs on a state this run does not know.
            surprise = { step: step.id, status, where: step.surprise ?? 'parent', ...(step.surpriseTo ? { to: step.surpriseTo } : {}), ...(seen.detail ? { detail: seen.detail } : {}) };
            stream.append({ src: 'operator', kind: 'event', event: 'surprise', data: surprise });
            await stream.flush();
            if (surprise.where === 'parent' && parent?.stream)
                parent.stream.append({ src: 'operator', kind: 'event', event: 'surprise', data: { ...surprise, from: `runs/${writer.id}` } });
            break;
        }
    }
    finally {
        await computers?.close(ctx);
        await robots?.close(ctx);
        if (halt?.suspended)
            await stream.close({ reason: 'the host stopped while the workflow waited for its next step' });
        else {
            const status = halt ? 'stopped' : surprise ? (surprise.where === 'parent' ? surprise.status : 'surprised') : 'pass';
            writer.run = { ...writer.run, result: { summary: `${status}: ${steps.map(s => `${s.id} ${s.status}`).join(', ') || 'no step'}`, status: status === 'pass' ? 'ok' : 'error', t: writer.now() } };
            await writer.close({ reason: halt ? `the workflow was stopped before its next step: ${halt.message}` : `the workflow ${status}` });
        }
    }
    if (halt?.suspended)
        return { run, of: ofRef, reality, status: 'suspended', steps, surprise: null, stopped: halt.message };
    const status = halt ? 'stopped' : surprise ? (surprise.where === 'parent' ? surprise.status : 'surprised') : 'pass';
    return { run, of: ofRef, reality, status, steps, surprise, ...(halt ? { stopped: halt.message } : {}) };
}

/**
 * Supervised runs (docs/workflows.md § the app): the runner above, held before each acting step until a person in the
 * pane allows it. `step` allows one step, `run` runs on, `pause` and `takeover` hold dispatch, `resume` allows it again,
 * `stop` ends the run, and `state` reads where the run is. The runner waits between steps, so a hold never re-runs a
 * step, and a hold never cancels a step already sent; a stop cuts it (a robot step sends its channel's safing verb).
 *
 * Each supervision act is written into the run's `steps` stream before it takes effect (`event: 'supervision'`), with
 * the person who did it: who held a run, who took it over, who let it go on.
 *
 * A session outlives its host (docs/workflows.md § what is built, a session after a restart). Its state is the run's own records: a
 * `session` event at its start (the principal, the thread and the inputs it may write), a `dispatch` event at each step
 * boundary, flushed before the step acts, then the step's record. `stateFile` (the user level's
 * `workflow-sessions.json`) lists only where each live session's run is, so a host that starts again finds them;
 * `restore` reads each run and goes on with it. A host that stops while a session waits between steps leaves its run
 * open; one that dies does too. A step dispatched and not recorded was in flight: it is recorded `unknown`, never sent
 * again, and its `surprise` decides what follows, as for any step that is not a pass.
 *
 * A step whose document names an `approval` waits for it (docs/workflows.md § what is built, a step that waits for an approval): the
 * session says `waiting`, and the step is neither done nor failed until a principal the approval names approves or
 * rejects it (`approve`, `reject`). Any principal may try; authority is only its identity, the roles `approvers.roles`
 * gives it, and the grants in force of `approvers.grants` that count for its credential: the same for a person and an
 * agent, and the run's own principal is no exception. Each decision is written (`event: 'approval'`, who, as which
 * approver, when) before the step goes on, and a refused try is written too. An approval that never comes keeps the step
 * waiting; a host that stops then leaves the run open, and the decisions already written still count after a restart.
 */
export function createWorkflowSessions({ replica = 'page', now = null, secrets = async () => ({}), ioFor = null, maxSessions = 32, chains = null, computers = null, robots = null, threads = null, stateFile = null, approvers = {}, log = () => { } } = {}) {
    const sessions = new Map();
    const ENDED = ['completed', 'stopped', 'failed'];
    const authority = { grants: async () => [], roles: async () => [], ...approvers };
    const snapshot = s => ({
        id: s.id, run: s.run ?? null, status: s.status, current: s.current ?? null, steps: s.steps,
        reality: s.reality, of: s.of ?? null, result: s.result ?? null,
        ...(s.error ? { error: s.error.message } : {}), ...(s.waitingFor ? { waitingFor: s.waitingFor } : {}),
        ...(s.awaiting ? { approval: s.awaiting } : {}),
    });
    /** Tells everybody waiting on this session that it moved (single-threaded: nothing runs between check and wait). */
    const moved = s => { for (const wake of s.waiters.splice(0)) wake(); };
    const wake = s => new Promise(resolve => s.waiters.push(resolve));
    async function record(s, data, event = 'supervision') {
        if (!s.stream)
            return;
        const written = s.stream.append({ src: 'operator', kind: 'event', event, data });
        await s.stream.flush();
        return written;
    }
    const ioOf = async root => (ioFor ? ioFor(root) : (await import('./systems.mjs')).folderIo(root));
    /** The live sessions' runs, as the state file lists them: [{ root, run }]. Changed one at a time, written whole. */
    let listed = Promise.resolve();
    const list = change => (listed = listed.then(async () => {
        if (!stateFile)
            return;
        let entries = [];
        try {
            entries = JSON.parse(await readFile(stateFile, 'utf8')).sessions ?? [];
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                log({ event: 'workflow-sessions', error: `${stateFile} does not read: ${e.message}` });
        }
        entries = change(entries.filter(e => typeof e?.root === 'string' && typeof e?.run === 'string'));
        await mkdir(path.dirname(stateFile), { recursive: true });
        await writeFile(`${stateFile}.part`, JSON.stringify({ sessions: entries }, null, 2) + '\n', { mode: 0o600 });
        await rename(`${stateFile}.part`, stateFile);
    }).catch(e => log({ event: 'workflow-sessions', error: e.message })));
    const runOf = s => path.posix.join(path.posix.dirname(s.rel), s.run);
    const unlist = (root, run) => list(entries => entries.filter(e => !(e.root === root && e.run === run)));
    /**
     * The door the runner waits at: a paused or taken-over run holds, a step whose approval has not come waits for it, a
     * run with no permit holds, otherwise one steps. → { approval } for a step that waited for one.
     */
    async function gate(s, step) {
        s.current = step.id;
        s.waitingFor = step.id;
        while (true) {
            if (s.stopping)
                throw Object.assign(Error(s.stopping), s.suspending ? { suspended: true } : { stopped: true });
            if (s.held) {
                s.status = s.held;
                moved(s);
                await wake(s);
                continue;
            }
            if (approversOf(step).length && !s.approvals.has(step.id)) {
                if (s.awaiting?.step !== step.id) {
                    s.awaiting = { step: step.id, approval: step.approval };
                    await record(s, { op: 'wait', ...s.awaiting }, 'approval');
                }
                s.status = 'waiting';
                moved(s);
                await wake(s);
                continue;
            }
            if (s.permits > 0) {
                if (s.permits !== Infinity)
                    s.permits -= 1;
                s.status = 'running';
                s.waitingFor = null;
                const decided = s.approvals.get(step.id) ?? null;
                // A rejected step does not act, so it is never in flight.
                if (decided?.decision === 'reject') {
                    moved(s);
                    return { approval: decided };
                }
                // The step boundary, on disk before the step acts: a host that dies from here on left this step in flight.
                await record(s, { step: step.id, kind: step.kind }, 'dispatch');
                s.inFlight = step.id;
                moved(s);
                return decided ? { approval: decided } : undefined;
            }
            s.status = 'held';
            moved(s);
            await wake(s);
        }
    }
    const session = ({ reality, principal, rel, root }) => ({ id: null, run: null, stream: null, status: 'starting', current: null, steps: [], reality, principal, rel, root, held: null, permits: 0, stopping: null, suspending: false, inFlight: null, waiters: [], error: null, result: null, waitingFor: null, dispatching: false, approvals: new Map(), awaiting: null, abort: new AbortController() });
    /** Run (or go on with) `s`'s workflow; → its snapshot once the run is open and `opened(s)` (its first records) is done. */
    async function launch(s, { inputs, limits = {}, thread, resume = null, opened = async () => { } }) {
        const { root, rel, reality, principal } = s;
        s.done = runWorkflow({
            rel, io: await ioOf(root), root, reality, principal, replica, now, inputs, secrets: await secrets(), limits, chains, computers, robots, thread, threads: threads?.() ?? null, signal: s.abort.signal, resume,
            gate: step => gate(s, step),
            onRun: run => {
                s.id = run.run.split('/').pop();
                s.run = run.run;
                s.of = run.of;
                s.stream = run.stream;
                s.opened = opened(s);
                moved(s);
            },
            onStep: step => { s.steps = [...s.steps, step]; s.inFlight = null; moved(s); },
        }).then(async answer => {
            await s.opened;
            if (answer.status === 'suspended') {
                s.status = 'suspended';
                return;
            }
            s.result = { status: answer.status, run: answer.run, ...(answer.surprise ? { surprise: answer.surprise } : {}) };
            s.status = answer.status === 'pass' ? 'completed' : 'stopped';
            await unlist(root, runOf(s));
        }, async error => {
            s.error = error;
            s.status = 'failed';
            if (s.run)
                await unlist(root, runOf(s));
        }).finally(() => moved(s));
        await waitFor(s, () => s.id || s.error);
        if (s.error && !s.id)
            throw s.error;
        await s.opened;
        sessions.set(s.id, s);
        return snapshot(s);
    }
    async function start({ root, rel, reality, principal, inputs = {}, limits = {}, thread = null }) {
        if (!['physical', 'simulation'].includes(reality))
            throw refuse('a workflow run says what it is (reality: physical or simulation)');
        // A run that has ended keeps its place until room is needed; then the oldest ended one goes.
        if (sessions.size >= maxSessions)
            for (const [gone, old] of sessions)
                if (sessions.size >= maxSessions && ENDED.includes(old.status))
                    sessions.delete(gone);
        if (sessions.size >= maxSessions)
            throw refuse(`this host holds ${maxSessions} workflow sessions; close a pane's run before starting another`, 429);
        const s = session({ reality, principal, rel, root });
        return launch(s, {
            inputs, limits, thread,
            opened: async () => {
                // What a host needs to go on with this run, in the run. A private input's value is written only when it
                // is a secret's reference (`${env:NAME}`); one given as a value is named, and no restart goes on without it.
                const flow = await declaredFlow(rel, await ioOf(root)).catch(() => ({}));
                const privateNames = new Set((flow.inputs ?? []).filter(i => i.private === true).map(i => i.name));
                const kept = {}, withheld = [];
                for (const [name, value] of Object.entries(inputs ?? {}))
                    if (!privateNames.has(name) || SECRET_REF.test(String(value)))
                        kept[name] = value;
                    else
                        withheld.push(name);
                await record(s, { op: 'start', by: principal, inputs: kept, ...(withheld.length ? { withheld } : {}), ...(thread ? { thread } : {}), ...(Object.keys(limits).length ? { limits } : {}) }, 'session');
                await list(entries => [...entries.filter(e => !(e.root === root && e.run === runOf(s))), { root, run: runOf(s) }]);
            },
        });
    }
    /**
     * Go on with each session the state file lists, from its run's files (a host that starts again). A run that ended,
     * or that does not read, leaves the list, and the log says why. → the sessions restored, as snapshots.
     */
    async function restore() {
        if (!stateFile)
            return [];
        let entries = [];
        try {
            entries = JSON.parse(await readFile(stateFile, 'utf8')).sessions ?? [];
        }
        catch {
            return [];
        }
        const out = [];
        for (const { root, run: at } of entries) {
            const drop = why => {
                log({ event: 'workflow-session-not-restored', root, run: at, why });
                return unlist(root, at);
            };
            try {
                const dir = path.join(root, ...at.split('/'));
                const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'));
                if (run.ended) {
                    await drop('its run has ended');
                    continue;
                }
                const rel = path.posix.normalize(path.posix.join(at, run.of));
                const strands = [];
                for (const name of await readdir(path.join(dir, 'streams')).catch(() => []))
                    if (name.endsWith(`@${replica}`))
                        strands.push({ meta: JSON.parse(await readFile(path.join(dir, 'streams', name, 'stream.json'), 'utf8')) });
                const records = parseRecords(await readFile(path.join(dir, 'streams', `${WORKFLOW_STEPS.id}@${replica}`, 'records.jsonl'), 'utf8').catch(() => '')).records.filter(r => r.kind === 'event');
                const begun = records.find(r => r.event === 'session' && r.data?.op === 'start')?.data;
                if (!begun) {
                    await drop('its run holds no session start');
                    continue;
                }
                const recorded = records.filter(r => r.event === 'step').map(r => r.data);
                const steps = recorded.map(({ step, ...rest }) => ({ id: step, ...rest }));
                const inFlight = records.filter(r => r.event === 'dispatch').map(r => r.data.step).findLast(id => !recorded.some(r => r.step === id)) ?? null;
                const surprise = records.findLast(r => r.event === 'surprise')?.data ?? null;
                const writer = await RunWriter.resume(folderSink(folderOf(root, rel)), { run, strands, replica, ...(now ? { now } : {}) });
                if (begun.withheld?.length) {
                    // A private value no file holds: the run cannot go on without it, so it ends here and says why.
                    const why = `the host stopped, and the private input ${begun.withheld.join(', ')} was given as a value, which no file holds`;
                    writer.run = { ...writer.run, result: { summary: `stopped: ${why}`, status: 'error', t: writer.now() } };
                    await writer.close({ reason: why });
                    await drop(why);
                    continue;
                }
                const s = session({ reality: run.reality, principal: begun.by, rel, root });
                // A hold a person made before the stop still holds.
                const hold = records.filter(r => r.event === 'supervision' && ['pause', 'takeover', 'resume'].includes(r.data?.op)).at(-1)?.data;
                s.held = hold && hold.op !== 'resume' ? hold.status : null;
                s.steps = steps;
                // A decision written before the stop still counts for its step, once.
                for (const r of records)
                    if (r.event === 'approval' && ['approve', 'reject'].includes(r.data?.op) && !recorded.some(x => x.step === r.data.step))
                        s.approvals.set(r.data.step, { decision: r.data.op, by: r.data.by, as: r.data.as, t: r.t });
                out.push(await launch(s, {
                    inputs: begun.inputs ?? {}, limits: begun.limits ?? {}, thread: begun.thread ?? null,
                    resume: { writer, steps, inFlight, surprise },
                    opened: () => record(s, { op: 'resume', ...(inFlight ? { interrupted: inFlight } : {}) }, 'session'),
                }));
            }
            catch (e) {
                await drop(e.message);
            }
        }
        return out;
    }
    async function waitFor(s, holds) {
        while (!holds()) {
            if (s.error && !s.id)
                return;
            await wake(s);
        }
    }
    /**
     * `principal` approves or rejects the step `s` waits for (`op`: approve | reject). `account` is the account its
     * credential acts for (null: a host credential): only the grants that account made count, as for every act here.
     */
    async function decide(s, principal, op, account) {
        if ([...ENDED, 'suspended'].includes(s.status))
            throw refuse('the workflow has ended', 409);
        const waiting = s.awaiting;
        if (!waiting)
            throw refuse('the workflow waits for no approval now', 409);
        const [roles, grants] = await Promise.all([authority.roles(principal, account), authority.grants()]);
        const as = eligibleApprover(waiting, { principal, roles: roles ?? [], grants: (grants ?? []).filter(g => madeFor(g, account)) });
        if (!as) {
            const why = `${principal} is none of the approvers the step ${waiting.step} names (${waiting.approval}), and holds no role or grant in force that they name`;
            await record(s, { op: 'refused', step: waiting.step, by: principal, why }, 'approval');
            throw refuse(why, 403);
        }
        // The decision is on disk before the step goes on (or, rejected, is recorded refused).
        const written = await record(s, { op, step: waiting.step, by: principal, as }, 'approval');
        s.approvals.set(waiting.step, { decision: op, by: principal, as, t: written?.t ?? new Date().toISOString() });
        s.awaiting = null;
        if (s.status === 'waiting')
            s.status = s.permits > 0 ? 'running' : 'held';
        moved(s);
        return snapshot(s);
    }
    async function operate(principal, id, op, { account = null } = {}) {
        const s = sessions.get(id);
        if (!s)
            throw refuse('no such workflow session', 404);
        // An approval is the approver's act, whoever started the run.
        if (op === 'approve' || op === 'reject')
            return decide(s, principal, op, account);
        if (s.principal !== principal)
            throw refuse('this workflow run belongs to another principal', 403);
        if (op === 'state')
            return snapshot(s);
        if ([...ENDED, 'suspended'].includes(s.status))
            throw refuse('the workflow has ended', 409);
        if (['step', 'run'].includes(op) && s.held)
            throw refuse(`the workflow is ${s.held}: resume it before running another step`, 409);
        if (op === 'step' && s.permits === Infinity)
            throw refuse('the workflow is running on its own: pause it before stepping', 409);
        if (op === 'step') {
            // One dispatch at a time: two clicks are one step and one refusal, never two steps.
            if (s.dispatching)
                throw refuse('the workflow is already dispatching a step', 409);
            s.dispatching = true;
            s.permits = 1;
            s.held = null;
            moved(s);
            try {
                await waitFor(s, () => s.status !== 'held');
                await waitFor(s, () => ['held', 'waiting', ...ENDED].includes(s.status));
            }
            finally { s.dispatching = false; }
            return snapshot(s);
        }
        if (op === 'run') {
            s.permits = Infinity;
            s.held = null;
            // The run is under way when this answers: a pane that reads `held` here would stop asking, and the runner
            // goes on without it.
            s.status = s.awaiting ? 'waiting' : 'running';
            moved(s);
            return snapshot(s);
        }
        if (op === 'pause' || op === 'takeover') {
            s.permits = 0;
            s.held = op === 'pause' ? 'paused' : 'taken-over';
            if (s.status !== 'running')
                s.status = s.held;
            await record(s, { op, by: principal, step: s.current, status: s.held });
            moved(s);
            return snapshot(s);
        }
        if (op === 'stop') {
            await record(s, { op, by: principal, step: s.current, status: 'stopping' });
            s.stopping = `stopped by ${principal}`;
            s.permits = 0;
            s.held = null;
            s.abort.abort(Error(s.stopping));
            moved(s);
            await s.done;
            return snapshot(s);
        }
        if (op === 'resume') {
            s.permits = 0;
            s.held = null;
            if (s.status !== 'running')
                s.status = 'held';
            await record(s, { op, by: principal, step: s.current, status: 'held' });
            moved(s);
            return snapshot(s);
        }
        throw refuse(`a workflow session has no operation ${op}`, 404);
    }
    /**
     * The host stops. A session that waits between steps is suspended: its run stays open, and the next start goes on
     * with it. A step under way is cut (what it did is unknown), and its surprise decides, as for any step that is not a
     * pass.
     */
    async function close() {
        for (const s of sessions.values()) {
            if (ENDED.includes(s.status))
                continue;
            s.stopping = 'this host stopped; what the step had done is unknown';
            s.suspending = true;
            s.permits = 0;
            // A step under way is cut; a run that is between steps when its step ends is suspended, not ended.
            if (s.inFlight)
                s.abort.abort(Object.assign(Error(s.stopping), { suspended: true }));
            moved(s);
        }
        await Promise.all([...sessions.values()].map(s => s.done));
        await listed;
        sessions.clear();
    }
    return { start, operate, close, restore, get: id => (sessions.has(id) ? snapshot(sessions.get(id)) : null) };
}
/** A private input bound as a secret's reference: the reference is no secret, so a run may write it. */
const SECRET_REF = /^\$\{env:[A-Za-z_][A-Za-z0-9_]*\}$/;

const USAGE = 'commandagi workflow run <file.flow.tsx> --reality physical|simulation [--input name=value]… [--folder F] [--thread <thread address>] [--principal person:<id>] [--timeout S]';
const NO_HOST = 'nothing is hosting this machine — run `commandagi daemon start` (or open the desktop app): a thread is reached through the host that holds it';

/**
 * The host's thread door from another process (./agent-clis.mjs stepDoor, through `POST /agents/step/<verb>`), for a
 * host's record ({ port, token }). The host says who calls, so the runner's `by` is not sent.
 */
export function hostThreads({ port, token }) {
    const call = async (verb, body) => {
        const answer = await fetch(`http://127.0.0.1:${port}/agents/step/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw Error(NO_HOST); });
        const said = await answer.json().catch(() => ({}));
        if (!answer.ok)
            throw refuse(said.error ?? `HTTP ${answer.status}`, answer.status);
        return said;
    };
    const asHost = verb => ({ by, ...body }) => call(verb, body);
    return { open: asHost('open'), post: asHost('post'), reply: async asked => (await call('reply', { ...asked, by: undefined })).reply, hand: asHost('hand'), outcome: asHost('outcome') };
}

/**
 * `commandagi workflow run <file>`: the runner above, from the command line. The document is checked first (the same
 * check as `commandagi check`); a step that does not pass is printed and the exit code is 1. `--input` binds a declared
 * input; `${env:NAME}` reads the host's secret store (never printed). Nothing is deployed and nothing is retried.
 * `--thread` names the run's thread, reached through the running host: the host says who calls, so a run in a thread is
 * that person's, and a run that cannot reach it says so before anything acts.
 */
export async function workflowCli(argv, { userDir = null, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), say = line => process.stderr.write(`${line}\n`), secrets = null, env = process.env } = {}) {
    const [cmd, target, ...rest] = argv;
    const flag = name => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
    if (cmd !== 'run' || !target)
        throw Error(USAGE);
    const { namedFile } = await import('./paths.mjs');
    const { folderIo } = await import('./systems.mjs');
    const { base, rel } = namedFile(target, flag('folder'));
    const inputs = {};
    rest.forEach((a, i) => {
        if (a !== '--input' || rest[i + 1] === undefined)
            return;
        const at = rest[i + 1].indexOf('=');
        if (at < 1)
            throw Error(`--input is a name=value pair, not ${rest[i + 1]}`);
        inputs[rest[i + 1].slice(0, at)] = rest[i + 1].slice(at + 1);
    });
    const store = secrets ?? await hostSecrets(userDir);
    const timeout = flag('timeout');
    let principal = flag('principal') ?? 'person:local', thread = null, threads = null;
    if (flag('thread')) {
        const { agentShell } = await import('./task-cli.mjs');
        const { probeHost } = await import('./service.mjs');
        // The host takes this machine's host token for the person here, so an agent's shell is refused before a call.
        const shell = agentShell(env);
        if (shell)
            throw Error(`a workflow run in a thread uses this computer's person's token, so it would be recorded as theirs: this terminal is ${shell[0]}'s (${shell[1]}); start it as yourself with run_start_thread`);
        const found = await probeHost(...(userDir ? [userDir] : []));
        if (!found)
            throw Error(NO_HOST);
        threads = hostThreads(found.record);
        const opened = await threads.open({ run: flag('thread') });
        if (flag('principal') && flag('principal') !== opened.by)
            throw Error(`--principal ${flag('principal')}: this host says the caller is ${opened.by}, and a run in a thread is the caller's`);
        thread = opened.address;
        principal = opened.by;
    }
    // A command runs in a group of its own, so a terminal's interrupt reaches it through the run.
    const stop = new AbortController(), interrupted = () => stop.abort(Error('the run was interrupted on the command line'));
    process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
    const answer = await runWorkflow({
        rel, io: folderIo(base), root: base, reality: flag('reality'), principal, replica: 'cli', thread, threads, signal: stop.signal,
        // A thread is read over this host's call log, so a waiting step reads it once a second and not four times.
        inputs, secrets: store, limits: { pollMs: 1000, ...(timeout ? { stepMs: Number(timeout) * 1000 } : {}) },
        onStep: s => say(`${s.id}${s.kind ? ` (${s.kind})` : ''}: ${s.status}${s.detail ? `: ${s.detail}` : ''}`),
    }).finally(() => process.off('SIGINT', interrupted).off('SIGTERM', interrupted));
    write(answer);
    if (answer.status !== 'pass')
        process.exitCode = 1;
    return answer;
}

/** The host's secret store (a person's own, never printed): { NAME: value }, empty when this host has none. */
export async function hostSecrets(userDir) {
    if (!userDir)
        return {};
    const { secretsPath } = await import('./secrets.mjs');
    try {
        const doc = JSON.parse(await readFile(secretsPath(userDir), 'utf8'));
        return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return {};
        throw e;
    }
}
