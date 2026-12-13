/**
 * A workflow's computer step (docs/workflows.md § what is built): a goal handed to the computer-use agent on a private
 * screen of this host. Authority is the grant that names the run's thread, on the sandbox world, for open, arm and send on
 * every screen: a new screen has a unit nobody could name in advance. Its principal is the one that acts, and every action
 * crosses `control`, so it is admitted by that grant and recorded with that principal before it is sent.
 *
 * Steps of one channel share a screen, so the second step finds what the first left. The screen opens at the first such
 * step and the run's end removes it. The verdict is the step's `<expect>`s against what the screen shows; the agent's
 * claim counts for nothing. The host lends the agent no model yet, so it replays the skills in the flow's `skills/`
 * folder and spends nothing.
 */
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { authorize, readGrants } from '../grants.mjs';
import { decodePng, encodePng, toBase64 } from '../../../domain/world/protocols/screen-frames.js';
import { observationHolds, substitute } from '../../../domain/world/flows.js';
import { openComputer } from './computer.mjs';

const CHANNEL = 'computer', VERBS = ['open', 'arm', 'send'];
/** A unit no grant names: only a grant on every screen of the world covers a screen that does not exist yet. */
const NEW_SCREEN = 'screen-not-yet-made';
const STEP_ACTIONS = 30, WINDOW_WAIT_MS = 10_000, WINDOW_POLL_MS = 100;
const PARAMS = new Set(['size', 'browser', 'desktop']);
const pause = ms => new Promise(r => setTimeout(r, ms));

/**
 * The principal that acts for `thread` on a new screen of `world` → { principal, grant } or null. `ref` narrows it to one
 * member of the thread, by its principal or its id. Only a grant that names the thread counts, so the thread's close ends it.
 */
export async function threadGrant(file, { thread, world, ref = null, now = Date.now() }) {
    const named = (await readGrants(file)).filter(g => g.thread === thread && (!ref || g.principal === ref || g.principal.startsWith(`agent:${ref}@`)));
    for (const principal of new Set(named.map(g => g.principal))) {
        try {
            const [opens] = VERBS.map(verb => authorize(named, { principal, world, unit: NEW_SCREEN, channel: CHANNEL, verb, now }));
            return { principal, grant: opens.id };
        }
        catch { /* this principal's grants do not reach a new screen */ }
    }
    return null;
}

/**
 * The step's `<param>`s with the run's values in: the screen's (size, browser, desktop) and, on a step that names a
 * skill, every other one as the skill's args. Any other name is refused: a typo must not widen anything.
 */
function paramsOf(step, values) {
    const said = {}, args = {};
    for (const p of step.params ?? []) {
        if (!PARAMS.has(p.name) && !step.skill)
            throw Error(`a computer step takes the params ${[...PARAMS].join(', ')}, not ${p.name} (a step with skill= takes its skill's args)`);
        const { text, missing } = substitute(String(p.value ?? ''), values);
        if (missing.length)
            throw Error(`the param ${p.name} names ${missing.join(', ')}, which this run binds no value for`);
        (PARAMS.has(p.name) ? said : args)[p.name] = text;
    }
    return { screen: { ...(said.size ? { size: said.size } : {}), browser: said.browser === 'true', desktop: said.desktop === 'true' }, args };
}

/** The private references typed on one screen of a run, which outlive the step: the next step of its channel sees that screen. */
const typedOn = (ctx, unit) => {
    ctx.typedPrivate ??= new Map();
    if (!ctx.typedPrivate.has(unit))
        ctx.typedPrivate.set(unit, new Set());
    return ctx.typedPrivate.get(unit);
};

/** Roles of a control that holds typed text: once a private value was typed on a screen, each one's box is covered. */
const TEXT_ROLES = /^(text|entry|password text|editable text|terminal|document text|paragraph)$/;

/**
 * The edge where a private value meets a screen (docs/workflows.md § what is built, a private value at the computer's
 * edge), between the agent's computer and control: `privates` is reference → value, `send` is control's (which types the value where the
 * reference is typed alone, and records the reference). Every answer comes back with each value replaced by its
 * reference, so the agent, its model, the step's observations and the host's log hold only the reference. A frame is
 * sent with the box of every control that holds a private value painted over (and, once one was typed on this screen,
 * every text control); a frame the accessibility tree cannot place, or that was taken while the tree said nothing, is
 * not sent. A private value goes into nothing but a `type` of its reference alone.
 */
export function privateEdge({ privates, typed = new Set(), send }) {
    const pairs = [...privates].filter(([, v]) => typeof v === 'string' && v);
    if (!pairs.length)
        return send;
    // The tree collapses whitespace, so a value is also looked for as the tree would show it.
    const forms = pairs.flatMap(([ref, v]) => [...new Set([v, v.replace(/\s+/g, ' ').trim()])].filter(Boolean).map(f => [ref, f]));
    const holds = text => typeof text === 'string' && forms.some(([, f]) => text.includes(f));
    const mask = x => {
        if (typeof x === 'string')
            return forms.reduce((out, [ref, f]) => out.split(f).join(ref), x);
        if (Array.isArray(x))
            return x.map(mask);
        if (x && typeof x === 'object')
            return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'png' ? v : mask(v)]));
        return x;
    };
    async function covered(reply) {
        const tree = await send({ verb: 'elements' }).catch(e => ({ problem: e.message }));
        const placed = Array.isArray(tree.elements) && tree.elements.length > 0 && tree.truncated !== true && tree.frame?.id === reply.frame?.id;
        if (!placed)
            throw Error(`a private value of this run may be on this screen, and the accessibility tree does not say where${tree.problem ? ` (${mask(tree.problem)})` : ''}: the frame is not sent`);
        const boxes = tree.elements.filter(e => e.rect && (holds(e.name) || holds(e.value) || (typed.size && TEXT_ROLES.test(e.role)))).map(e => e.rect);
        const img = decodePng(Buffer.from(reply.png, 'base64'), inflateSync);
        for (const { x, y, width, height } of boxes)
            for (let row = Math.max(0, y); row < Math.min(img.height, y + height); row++)
                for (let col = Math.max(0, x); col < Math.min(img.width, x + width); col++)
                    img.data.set([0, 0, 0, 255], (row * img.width + col) * 4);
        return { ...reply, png: toBase64(encodePng(img, deflateSync)), covered: boxes.map(b => [b.x, b.y, b.width, b.height]) };
    }
    return async function edge(record) {
        const said = JSON.stringify(record ?? {});
        const named = pairs.filter(([ref]) => said.includes(ref));
        if (named.length && !(record.verb === 'type' && privates.has(record.text)))
            throw Error(`${named.map(([ref]) => ref).join(', ')} is typed with type, as the whole text of one action: ${record.verb} does not carry it`);
        if (holds(said))
            throw Error('this action carries a private value written out: type its reference instead');
        if (named.length)
            typed.add(record.text);
        let reply;
        try {
            reply = mask(await send(record));
        }
        catch (e) {
            e.message = mask(String(e.message));
            throw e;
        }
        return typeof reply?.png === 'string' ? covered(reply) : reply;
    };
}

/**
 * → { step(step, ctx, { goal, command, seconds, values, privates }), close(ctx) } for the runner. `control` and `screens` are the host's,
 * `runGoal` is `createComputerHost(...).runGoal`, and `grantsFile` the host's standing grants. A step that names a
 * recorded skill (`skill="press-next"`, its `<param>`s as the skill's args) plays it with no model call; a step that
 * names none leaves the choice to a model agent.
 */
export function createFlowComputers({ control, screens, runGoal, grantsFile, log = () => { } }) {
    /** A line of the run's own stream: which screen, under which grant, as whom. */
    async function note(ctx, data) {
        ctx.stream.append({ src: 'operator', kind: 'event', event: 'screen', data });
        await ctx.stream.flush();
    }
    async function screenOf(step, ctx, screen, acting) {
        const channel = String(step.channel);
        if (!ctx.screens.has(channel)) {
            // The agent reads a table; a plain screen has no accessibility bus to publish one.
            const made = await screens().add({ ...screen, accessible: true });
            ctx.screens.set(channel, made.unit);
            await note(ctx, { op: 'open', step: step.id, channel, world: screens().world, unit: made.unit, principal: acting.principal, grant: acting.grant });
        }
        return ctx.screens.get(channel);
    }
    return {
        async step(step, ctx, { goal, command, seconds, values = ctx.values, privates = new Map() }) {
            let said, skillArgs;
            try { ({ screen: said, args: skillArgs } = paramsOf(step, values)); }
            catch (e) { return { status: 'unknown', detail: e.message }; }
            const world = screens().world;
            const acting = await threadGrant(grantsFile, { thread: ctx.thread, world, ref: step.ref ?? null });
            if (!acting)
                return { status: 'refused', detail: `the thread ${ctx.thread} holds no grant to ${VERBS.join(', ')} on every screen of ${world}${step.ref ? ` for ${step.ref}` : ''}; a person grants it with \`commandagi grant add --principal <member> --world ${world} --channel ${CHANNEL} --verb open --verb arm --verb send --thread ${ctx.thread}\`` };
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(Error(`it was not finished within ${seconds} s`)), seconds * 1000);
            const bound = ctx.signal ? AbortSignal.any([ctx.signal, stop.signal]) : stop.signal;
            const stopped = new Promise(resolve => bound.addEventListener('abort', () => resolve(null), { once: true }));
            const why = () => bound.reason?.message ?? 'its run was stopped';
            let session = null, unit = null, ended = false, computer = null;
            const held = () => (unit ? { computer: { world, unit, channel: CHANNEL, principal: acting.principal, grant: acting.grant, ...(session ? { session: session.run ?? null } : {}), actions: computer?.counts.actions ?? 0 } } : {});
            try {
                unit = await screenOf(step, ctx, said, acting);
                if (command)
                    screens().launch({ unit, command, cwd: ctx.dir });
                const opened = await control.open(acting.principal, { world, unit, channel: CHANNEL, reality: ctx.reality });
                session = opened;
                await control.arm(acting.principal, { session: opened.session });
                // The harness's computer over the control door. Past the bound its calls end here, so an agent that outlives
                // its step reaches nothing.
                const edge = privateEdge({ privates, typed: typedOn(ctx, unit), send: record => control.send(acting.principal, { session: opened.session, record }, { privates }) });
                computer = await openComputer({
                    by: acting.principal, unitKey: `${world}#${unit}`, log,
                    session: {
                        async send(record) {
                            if (ended || bound.aborted)
                                throw Error(`the step stopped: ${why()}`);
                            return record.verb === 'arm' ? { armed: true } : edge(record);
                        },
                    },
                });
                const seen = async () => {
                    const o = await computer.observe();
                    // The tree's first window, as a chain reads it: the top of the window system's stack may be the
                    // window manager's own.
                    return { window: o.items.find(i => ['frame', 'window', 'dialog'].includes(i.role))?.name ?? null, text: String(o.text ?? '').slice(-ctx.limits.outputBytes) };
                };
                // A command's window is what the goal is about: the agent does not start on an empty screen.
                for (const end = Date.now() + WINDOW_WAIT_MS; command && !bound.aborted && !(await seen()).window && Date.now() < end;)
                    await pause(WINDOW_POLL_MS);
                const verifyTarget = async () => {
                    const now = await seen();
                    return (step.expects ?? []).length > 0 && (step.expects ?? []).every(e => observationHolds(e, now).status === 'pass');
                };
                const agent = await Promise.race([
                    runGoal({ goal, computer, models: {}, ...(step.skill ? { chosen: { name: String(step.skill), args: skillArgs } } : {}), verifyTarget, log, limits: { steps: ctx.limits.steps ?? STEP_ACTIONS, seconds, skillsDir: path.join(ctx.dir, 'skills') } }),
                    stopped,
                ]);
                if (!agent) {
                    ended = true;
                    return { status: 'unknown', ...held(), detail: `the computer step stopped: ${why()}; what the agent had done by then is unknown` };
                }
                return { status: 'ran', ...held(), observations: { ...await seen(), actions: computer.counts.actions, steps: agent.steps ?? 0 } };
            }
            catch (e) {
                return { status: 'unknown', ...held(), detail: `the computer step did not finish: ${e.message}` };
            }
            finally {
                ended = true;
                clearTimeout(timer);
                if (session)
                    await control.close(acting.principal, { session: session.session }).catch(e => log({ event: 'computer-close', error: e.message }));
            }
        },
        /** The run's end, however it ended: every screen it opened goes, and what could not go is said in the run's stream. */
        async close(ctx) {
            for (const [channel, unit] of ctx.screens) {
                try {
                    await screens().remove({ unit });
                    await note(ctx, { op: 'close', channel, unit });
                }
                catch (e) {
                    await note(ctx, { op: 'close', channel, unit, state: 'unknown', detail: e.message });
                }
            }
            ctx.screens.clear();
        },
    };
}
