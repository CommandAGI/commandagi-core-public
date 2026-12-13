/**
 * A workflow's robot step (docs/workflows.md § what is built): one command on a unit's channel of a world, through the
 * host's control door (./control.mjs), the path an agent's commands take. Control checks the grant (a physical run), the
 * driver holds the channel's declared bounds and interlocks, every command is recorded with its principal before it is
 * sent, a safing verb is always allowed, and a lost link records `state: unknown`. This door adds nothing to that path
 * and retries nothing.
 *
 * The step names its unit's channel as `<world>#<unit>/<channel>`: the world is a ref relative to the flow file, or an
 * address (`cloud://home/user-commandagi/global/simulations/labrat/labrat.3d.tsx`). Its `command` is one JSON record (`{"verb":"goal","joints":{…}}`),
 * sent as a single command, or a program in the channel's language (G-code lines), run to its end. The run's reality is
 * the channel's: a simulated run drives the world's simulator, and only a physical run of a physical world reaches
 * hardware. The principal is the run's, or, when the run names a thread, the principal of a grant that names the thread
 * and covers the unit (`ref` narrows it to one member).
 *
 * Steps of one channel share one session, so the second step finds the machine where the first left it; the run's end
 * closes them. The step's bound (its longest `within`, else the run's step bound) and the run's stop each send the
 * channel's safing verb through control: what the command did then is unknown, and it is never sent again.
 */
import path from 'node:path';
import { isAddress } from '../../domain/world/addresses.js';
import { placeholders, substitute } from '../../domain/world/flows.js';
import { readGrants } from './grants.mjs';

/** How long a step waits for its interrupted command to settle after the safing verb was sent. */
const SETTLE_MS = 5000;

/** `<world>#<unit>/<channel>` → its three names. */
export function parseRobotChannel(ref) {
    const text = String(ref ?? '').trim();
    const hash = text.lastIndexOf('#'), slash = text.lastIndexOf('/');
    if (hash < 1 || slash < hash + 2 || slash === text.length - 1)
        throw Error(`a robot step names its unit's channel as <world>#<unit>/<channel>, not ${JSON.stringify(ref)}`);
    return { world: text.slice(0, hash), unit: text.slice(hash + 1, slash), channel: text.slice(slash + 1) };
}

/** The step's command with the run's public values in → { record } | { program } | { detail }. */
function commandOf(step, ctx) {
    const { text, missing } = substitute(String(step.command ?? ''), ctx.values);
    const unbound = [...missing, ...placeholders(text).map(p => `${p.kind}:${p.name}`)];
    // A command is written into the channel's stream before it is sent, so a secret or a private value never goes in one.
    if (unbound.length)
        return { detail: `the command names ${[...new Set(unbound)].join(', ')}: a robot command is recorded before it is sent, so it takes no secret, and this run binds no such input` };
    if (ctx.hidden.some(v => String(v) && text.includes(String(v))))
        return { detail: 'the command carries a private value: a robot command is recorded before it is sent, so it is not sent' };
    const trimmed = text.trim();
    if (!trimmed)
        return { detail: 'a robot step states its command' };
    if (!trimmed.startsWith('{'))
        return { program: trimmed };
    let record;
    try {
        record = JSON.parse(trimmed);
    }
    catch (e) {
        return { detail: `the command is not one JSON record: ${e.message}` };
    }
    if (!record || typeof record !== 'object' || Array.isArray(record))
        return { detail: 'the command is one JSON record (an object)' };
    // A goal's verdict is where the joints read back, so the step waits for them as an agent's goal does.
    return { record: record.verb === 'goal' && record.await === undefined ? { ...record, await: true } : record };
}

/** The world a step names: an address as it is, a ref as an absolute path in the flow's drive (no climb out of it). */
function worldOf(ref, ctx) {
    if (isAddress(ref))
        return ref;
    const at = path.posix.normalize(path.posix.join(path.posix.dirname(ctx.rel), ref));
    if (path.posix.isAbsolute(ref) || at === '..' || at.startsWith('../'))
        throw Error(`the robot step's world ${JSON.stringify(ref)} is not a file of this drive`);
    return path.join(ctx.root, ...at.split('/'));
}

/** A state record's fields as observations: its status and each of its scalar values. */
function observed(state) {
    if (!state)
        return {};
    const values = Object.fromEntries(Object.entries(state.values ?? {}).filter(([, v]) => ['number', 'string', 'boolean'].includes(typeof v)));
    return { ...values, status: state.status };
}

/**
 * → { step(step, ctx), close(ctx) } for the runner's robot executor. `control` is the host's; `here` scopes the open to
 * the flow's folder, so a world this host cannot write beside (cloud://home/user-commandagi/global) records its run there.
 */
export function createFlowRobots({ control, here, grantsFile, log = () => { } }) {
    /** The principal that acts for this step: a grant that names the run's thread and covers the unit, else the run's. */
    async function actor(step, ctx, world, unit) {
        if (!ctx.thread || !grantsFile)
            return ctx.principal;
        const address = isAddress(world) ? world : here.addressOf(world);
        const ref = step.ref ? String(step.ref) : null;
        const named = (await readGrants(grantsFile)).find(g => g.thread === ctx.thread && g.world === address && (!g.units || g.units.includes(unit)) && (!ref || g.principal === ref || g.principal.startsWith(`agent:${ref}@`)));
        return named?.principal ?? ctx.principal;
    }
    async function step(step, ctx) {
        const fail = (detail, status = 'unknown') => ({ status, detail });
        let where, world;
        try {
            where = parseRobotChannel(step.channel);
            world = worldOf(where.world, ctx);
        }
        catch (e) {
            return fail(e.message);
        }
        const command = commandOf(step, ctx);
        if (command.detail)
            return fail(command.detail);
        const principal = await actor(step, ctx, world, where.unit);
        const key = `${where.world}#${where.unit}/${where.channel}`;
        ctx.robotSessions ??= new Map();
        let held = ctx.robotSessions.get(key);
        if (!held) {
            try {
                const folder = here.addressOf(ctx.dir) ?? null;
                const opened = await here.run(folder, () => control.open(principal, { world, unit: where.unit, channel: where.channel, reality: ctx.reality }));
                held = { session: opened.session, principal, run: opened.run ?? null };
                ctx.robotSessions.set(key, held);
            }
            catch (e) {
                // A refusal (no grant, no such unit, a reality the world does not have) opened nothing.
                return fail(`${where.unit}.${where.channel} did not open: ${e.message}`, e.status && e.status < 500 ? 'refused' : 'unknown');
            }
        }
        const robot = { world: where.world, unit: where.unit, channel: where.channel, principal: held.principal, session: held.session, ...(held.run ? { run: held.run } : {}) };
        const after = (await control.read(held.principal, { session: held.session, limit: 1 }).catch(() => null))?.records?.at(-1)?.seq ?? 0;
        const sentSince = async () => {
            const read = await control.read(held.principal, { session: held.session, after, limit: 1000 }).catch(() => null);
            return (read?.records ?? []).some(r => r.kind === 'command');
        };
        const within = (step.expects ?? []).reduce((most, e) => (e.within > (most ?? 0) ? e.within : most), null);
        const ms = within === null ? ctx.limits.stepMs : within * 1000;
        const call = command.record
            ? control.send(held.principal, { session: held.session, record: command.record })
            : control.run(held.principal, { session: held.session, program: command.program, wait: true });
        let timer, onAbort;
        const cut = new Promise(resolve => {
            timer = setTimeout(() => resolve(`its bound of ${ms / 1000} s passed`), ms);
            onAbort = () => resolve(ctx.signal.reason?.message ?? 'its run was stopped');
            if (ctx.signal?.aborted)
                onAbort();
            else
                ctx.signal?.addEventListener('abort', onAbort, { once: true });
        });
        const first = await Promise.race([call.then(answer => ({ answer }), error => ({ error })), cut.then(why => ({ why }))]);
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
        if (first.why) {
            // The command may have moved the machine: the safing verb goes through control, recorded first, and the
            // command is never sent again.
            const safed = await control.stop(held.principal, { session: held.session }).catch(e => ({ sent: false, said: e.message }));
            await Promise.race([call.catch(() => { }), new Promise(r => setTimeout(r, SETTLE_MS).unref?.())]);
            log({ event: 'robot-step-stopped', step: step.id, session: held.session, why: first.why });
            return {
                status: 'unknown', robot: { ...robot, safed: { verb: safed.verb ?? 'stop', sent: safed.sent ?? false } },
                observations: observed(control.latestState(held.session)),
                detail: `stopped during the step (${first.why}): ${safed.said ?? `${safed.verb ?? 'stop'} sent`}; what the command did is unknown, and it is not sent again`,
            };
        }
        const state = control.latestState(held.session);
        if (first.error) {
            // Refused before anything reached the channel (a bound, an interlock, a verb the channel has not): the
            // driver's word. Anything after a command went out is unknown, never a refusal.
            const refused = first.error.status && first.error.status < 500 && !(await sentSince());
            return { status: refused ? 'refused' : 'unknown', robot, observations: observed(state), detail: first.error.message };
        }
        if (state?.status === 'unknown')
            return { status: 'unknown', robot, observations: observed(state), detail: `${where.unit}.${where.channel} says its state is unknown${state.reason ? `: ${state.reason}` : ''}` };
        return { status: 'ran', robot, observations: { ...observed(state), sent: true } };
    }
    /** Close every channel this run opened: the run's end, whatever that end was. */
    async function close(ctx) {
        for (const held of ctx.robotSessions?.values() ?? [])
            await control.close(held.principal, { session: held.session }).catch(e => log({ event: 'robot-close', session: held.session, error: e.message }));
        ctx.robotSessions?.clear();
    }
    return { step, close };
}
