/**
 * The home of a thread on this host (docs/sync.md § rule 3): the one replica that runs the thread's effects (its model
 * turns, its triggers' firings, its messages to third parties). The home is a fold over the records of the run's
 * `effects` stream (sync.js `homeOf`); this host writes only its own strand of it, `streams/effects@<hostId>/`.
 *
 *   open(runDir)                     the run was begun here: this host is its home
 *   effect(runDir, effect, what, by) may this host run the effect? The intent is recorded (once), the pure rule
 *                                    decides (`effectDecision`), and with `run` the command is in the file before this
 *                                    returns, so the effect is recorded before it is sent
 *   done(runDir, command, result)    what became of it (`ok`, or not, with why)
 *   move(runDir, event, opts)        handoff { to } (only the home), accept (only the replica a handoff named), seize
 *                                    { by: person:<id> } (a person's act: the route takes the page's token only)
 *
 * A trigger fires at the home only: where the home is another replica, a firing here writes nothing. Nothing here
 * retries an effect: a command with no outcome reads `unknown`, and nothing sends it again.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { streamPaths } from '../../domain/world/streams.js';
import { EFFECTS, commandRecord, effectDecision, homeEvent, homeOf, intentFor, intentRecord, outcomeRecord, strandOf, HOME_EVENTS } from '../../domain/world/sync.js';
import { appendStrand, readStream } from './strands.mjs';
import { withFileLock } from './versions.mjs';

const refuse = (message, status = 409) => Object.assign(Error(message), { status });

/** The home of the run in `runDir` (its folder on this disk), and the effects stream's order. */
export async function homeState(runDir) {
    const { order } = await readStream(runDir, EFFECTS.id);
    return { order, ...homeOf(order) };
}

/** Whether a replica other than `hostId` wrote any strand of the run (`runDir`). */
async function othersWrote(runDir, hostId) {
    for (const e of await readdir(path.join(runDir, 'streams'), { withFileTypes: true }).catch(() => []))
        if (e.isDirectory() && strandOf(e.name) && strandOf(e.name).replica !== hostId)
            return true;
    return false;
}

/** This host's effects home: one serialized writer per run, so two calls of one host never ask the same thing twice. */
export function createHome({ hostId, seal = null, now = () => Date.now() }) {
    const file = runDir => path.join(runDir, '..', '..', streamPaths(path.basename(runDir), null, EFFECTS.id, hostId).records);
    const append = (runDir, record) => appendStrand(file(runDir), record, { now, seal });
    const ref = r => `${hostId}#${r.seq}`;
    const serial = (runDir, fn) => withFileLock(path.join(runDir, '.effects'), fn);
    return {
        hostId,
        /** The run in `runDir` was begun on this host: its first effects record opens it here. */
        open: runDir => serial(runDir, async () => {
            const { order } = await homeState(runDir);
            if (!order.some(e => e.record.kind === 'event' && HOME_EVENTS.includes(e.record.event)))
                await append(runDir, homeEvent('open'));
        }),
        effect: (runDir, effect, what, by) => serial(runDir, async () => {
            let { order, home } = await homeState(runDir);
            // A run this host wrote alone, with no home event, was begun here before home events were recorded.
            if (!order.some(e => e.record.kind === 'event' && HOME_EVENTS.includes(e.record.event)) && !(await othersWrote(runDir, hostId))) {
                await append(runDir, homeEvent('open'));
                ({ order, home } = await homeState(runDir));
            }
            let intent = intentFor(order, effect, what);
            if (!intent && effect === 'trigger' && home !== hostId)
                return { decision: 'elsewhere', at: home, why: 'a trigger fires at its thread\'s home' };
            if (!intent) {
                await append(runDir, intentRecord(effect, what));
                ({ order } = await homeState(runDir));
                intent = intentFor(order, effect, what);
            }
            const d = effectDecision(order, { self: hostId }, intent.ref);
            if (d.decision !== 'run')
                return { ...d, intent: intent.ref };
            const command = await append(runDir, commandRecord(intent.ref, { by }));
            return { decision: 'run', intent: intent.ref, command: ref(command) };
        }),
        done: (runDir, command, result) => serial(runDir, () => append(runDir, outcomeRecord(command, result)).then(() => undefined)),
        move: (runDir, event, opts = {}) => serial(runDir, async () => {
            const before = await homeState(runDir);
            if (event === 'handoff' && before.home !== hostId)
                throw refuse(`only the home gives the home away; the home is ${before.home ?? 'nobody'}`);
            if (event === 'handoff' && opts.to === hostId)
                throw refuse('the home is here already');
            if (event === 'accept' && before.pending?.to !== hostId)
                throw refuse('no handoff names this host');
            let record;
            try {
                record = homeEvent(event, opts);
            }
            catch (e) {
                throw refuse(e.message, 422);
            }
            await append(runDir, record);
            const after = await homeState(runDir);
            return { home: after.home, pending: after.pending, seized: after.seized, problems: after.problems };
        }),
    };
}
