/**
 * A workflow's chain step (docs/workflows.md § the app): play a frozen skill's learned trajectory on a computer
 * channel of a physical world, through the host's control door. The run's principal is the one that acts: every
 * action is admitted by its standing grant, recorded with that principal before it is sent, and never retried. The
 * chain's own player checks each transition against the screen it learned; a surprise stops it and hands up.
 *
 * The step names its computer as `<world ref>#<unit>/<channel>` (a ref relative to the flow file) and its skill by
 * `ref`; a param is an arg of the chain (`<param name="word" value="elephant" />`). A chain step in a
 * simulated run does nothing: a computer is hardware, so the run must say physical.
 */
import path from 'node:path';
import { readSkill } from '../../../domain/world/symbolic/skills.js';
import { observationHolds, placeholders, substitute } from '../../../domain/world/flows.js';
import { itemsOf } from './computer.mjs';
import { playChain, validateChain } from './frozen.mjs';

/** `<world>#<unit>/<channel>` → its three names. */
export function parseChainChannel(ref) {
    const text = String(ref ?? '').trim();
    const hash = text.indexOf('#'), slash = text.lastIndexOf('/');
    if (hash < 1 || slash < hash + 2 || slash === text.length - 1)
        throw Error(`a chain step names its computer as <world ref>#<unit>/<channel>, not ${JSON.stringify(ref)}`);
    return { world: text.slice(0, hash), unit: text.slice(hash + 1, slash), channel: text.slice(slash + 1) };
}

/** A ref of the flow's folder that stays in it: no absolute path, no climb out. */
function inFlowFolder(rel, ref, what) {
    const at = path.posix.normalize(path.posix.join(path.posix.dirname(rel), String(ref ?? '')));
    if (!ref || path.posix.isAbsolute(String(ref)) || at === '..' || at.startsWith('../'))
        throw Error(`${what} ${JSON.stringify(ref)} is not a file in this folder`);
    return at;
}

/**
 * The values a chain step's slots take: `${input:name}` the run bound and `${env:NAME}` the host's secret store. A
 * name with no value is refused before anything acts: a half-bound slot must not be typed.
 */
function slotValues(step, ctx) {
    const values = new Map(ctx.values ?? []);
    for (const p of step.params ?? [])
        for (const hole of placeholders(String(p.value ?? '')))
            if (hole.kind === 'env' && typeof ctx.secrets?.[hole.name] === 'string')
                values.set(`env:${hole.name}`, ctx.secrets[hole.name]);
    const slots = {};
    for (const p of step.params ?? []) {
        const { text, missing } = substitute(String(p.value ?? ''), values);
        if (missing.length)
            throw Error(`the chain's ${p.name} names ${missing.join(', ')}, which this run binds no value for`);
        slots[p.name] = text;
    }
    return slots;
}

/** A state (or the list of alternatives) as one line a person reads: the focused window, then each control. */
export function summaryOf(state) {
    if (state == null)
        return null;
    if (Array.isArray(state))
        return state.map(summaryOf).filter(Boolean).join(' | ') || null;
    if (typeof state !== 'object')
        return String(state);
    // A transition expectation holds its state under `state`; a state holds its rows under `items`.
    if (!Array.isArray(state.items) && state.state && typeof state.state === 'object')
        return summaryOf(state.state);
    const items = state.items;
    if (!Array.isArray(items))
        return typeof state.focused === 'string' ? state.focused : null;
    const rows = items.map(i => `${i.role ?? '?'} ${JSON.stringify(i.name ?? '')}${i.value !== undefined && i.value !== '' ? ` = ${JSON.stringify(i.value)}` : ''}`);
    return `${state.focused ?? state.window ?? '?'}: ${rows.slice(0, 16).join('; ')}${rows.length > 16 ? `; and ${rows.length - 16} more` : ''}`;
}

/** The seen side of a surprise: the screen now, what the driver attested, and the surprise score. */
function seenOf(seen) {
    if (!seen || typeof seen !== 'object')
        return summaryOf(seen);
    // A surprise at a state (before any action) carries the observed state itself; a transition surprise carries the
    // observation, the driver's reply and the score.
    const screen = summaryOf(seen.observation ?? seen);
    const reply = seen.reply ? `changed ${seen.reply.changed === true ? 'yes' : seen.reply.changed === false ? 'no' : 'unknown'}${Number.isFinite(seen.reply.settle?.ms) ? `, settled in ${Math.round(seen.reply.settle.ms)} ms` : ''}` : null;
    return [screen, reply, Number.isFinite(seen.score) ? `surprise ${seen.score.toFixed(1)}` : null].filter(Boolean).join(' · ') || null;
}

/**
 * → `async (step, ctx) → { status, observations, detail?, chain? }` for the runner's chain executor. `control` is the
 * host's (`control.mjs`): opening the channel, arming and every action cross the same grant check as the MCP tools.
 */
export function createFlowChains({ control, log = () => { } }) {
    return async function playChainStep(step, ctx) {
        const fail = detail => ({ status: 'unknown', detail, observations: { done: false } });
        if (ctx.reality !== 'physical')
            return fail('a chain drives a computer, which is hardware: the run must be physical');
        let where;
        try { where = parseChainChannel(step.channel); }
        catch (e) { return fail(e.message); }
        let world, chain;
        try {
            // The call that opens the channel has no folder of its own: an absolute path in this host's drives names
            // the world without depending on the page's focused folder.
            world = path.join(ctx.root, inFlowFolder(ctx.rel, where.world, 'the chain\'s world'));
            const skillFile = inFlowFolder(ctx.rel, step.ref, 'the chain\'s skill');
            const loaded = await ctx.io.run(skillFile);
            const doc = loaded?.document?.document;
            if (!doc)
                return fail(`${step.ref} declares nothing: a chain step calls a frozen skill`);
            const skill = readSkill(doc, { address: skillFile });
            const step0 = skill.steps.find(s => s.tool === 'computer_act');
            if (!step0?.args?.trajectory)
                return fail(`${step.ref} is not a frozen chain: its computer_act step carries no trajectory`);
            chain = step0.args.trajectory;
            validateChain(chain);
        }
        catch (e) { return fail(e.message); }
        let slots;
        try { slots = slotValues(step, ctx); }
        catch (e) { return fail(e.message); }
        if (chain.drift?.disabled)
            return fail(`${step.ref} is switched off after ${chain.drift.runs} invocations and ${chain.drift.surprises} surprises`);
        let session;
        try {
            const opened = await control.open(ctx.principal, { world, unit: where.unit, channel: where.channel, reality: ctx.reality });
            session = opened.session;
            if (!session)
                return fail(`the computer ${where.unit}.${where.channel} did not open a session here`);
            await control.arm(ctx.principal, { session });
            let last = null, seen = 0;
            const computer = {
                async observe() {
                    // The tree read the eval trains on (`computer-eval.mjs` reads `elements` too): the same rows in the
                    // same order, and the focused window from the frame row. A chain learned there must read the same
                    // state here, and a different read would surprise every replay.
                    const a = await control.send(ctx.principal, { session, record: { verb: 'elements' } });
                    const elements = a?.elements ?? [];
                    last = a;
                    return {
                        window: elements.find(e => ['frame', 'window', 'dialog'].includes(e.role))?.name ?? null,
                        url: '',
                        items: itemsOf(elements),
                        ...(a?.truncated === true ? { truncated: true } : {}),
                    };
                },
                async act(action) {
                    seen++;
                    return control.send(ctx.principal, { session, record: action });
                },
            };
            const observations = done => ({ done, steps: seen, window: (last?.elements ?? []).find(e => ['frame', 'window', 'dialog'].includes(e.role))?.name ?? null, ...(last?.text ? { text: String(last.text).slice(0, 8000) } : {}) });
            // The document's expectations are the verdict the player asks for at its terminal: a chain does not decide
            // its own success; what the flow says must be observed after it does. `done` also means the terminal
            // transition's learned after-state was read on the screen, never a claim the player made.
            const verifyTarget = async () => (step.expects ?? []).length > 0 && (step.expects ?? []).every(e => observationHolds(e, observations(true)).status === 'pass');
            const result = await playChain({ chain, slots, computer, verifyTarget, log, limits: { steps: Math.max(1, ctx.limits?.steps ?? 64), seconds: ctx.limits?.seconds ?? 60 } });
            const observed = { ...observations(result.done === true), steps: result.steps ?? seen };
            if (result.done)
                return { status: 'ran', observations: observed, detail: `the chain reached its recorded end in ${observed.steps} step(s)` };
            const handoff = result.handoff ?? {};
            return {
                status: 'unknown',
                observations: { ...observed, surprise: handoff.why ?? 'the chain stopped' },
                detail: `the chain stopped after ${observed.steps} step(s): ${handoff.why ?? 'surprise'}`,
                chain: { why: handoff.why ?? null, level: handoff.level ?? null, expected: summaryOf(handoff.expected), seen: seenOf(handoff.seen) },
            };
        }
        catch (e) {
            return { status: 'unknown', detail: `the chain did not run: ${e.message}`, observations: { done: false } };
        }
        finally {
            if (session)
                await control.close(ctx.principal, { session }).catch(e => log({ event: 'chain-close', error: e.message }));
        }
    };
}
