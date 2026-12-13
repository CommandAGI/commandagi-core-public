/**
 * Host driver `computaco`: a simulated computer on computaco (docs/providers/computaco.md), driven with the
 * computer-use vocabulary and coordinate rule of the `computer` driver through the one adapter
 * (packages/runtime/adapters/computaco.js). It binds only in a simulation run (drivers.js SIMULATORS `computer-sim`):
 * nothing it does reaches a real screen, and what it records is never physical evidence.
 *
 * Where it starts: the host's placement (`services.computaco`, ../computaco-placement.mjs) places it on the computaco
 * accounts this host holds, like a VM on the compute pool. A host that holds none refuses, and says how to hold one.
 * `platform` is the desktop it is drawn as (macos, windows, ubuntu, ios, android; ubuntu when left out) and `seed` its
 * seed: a run is a pure function of computaco's template, seed and actions, so it can be replayed. A unit's channel config in its
 * world (`channels={[{ id, config: { platform } }]}`) gives these too; what the open names wins.
 *
 * Safety is the computer driver's: the session opens disarmed, a grant holder arms it (./arming.mjs), every action is
 * recorded before it is sent and sent once. A request that gets no clean answer is recorded as unknown and not retried.
 */
import { inflateSync } from 'node:zlib';
import { validateAction, coordinateRule, actionSchemas, VERBS } from '../../../domain/world/protocols/computer-use.js';
import { decodePng, changedRegion } from '../../../domain/world/protocols/screen-frames.js';
import { createArming } from './arming.mjs';
import { openComputer, PLATFORMS } from '../../adapters/computaco.js';
import { NO_ACCOUNT } from '../computaco-placement.mjs';

export const SIM_VERBS = Object.freeze(VERBS.filter((v) => !['annotate', 'observe'].includes(v)));

export function createComputaco({ now = Date.now, idleMs } = {}) {
    // One simulated computer per unit on this host, as a real computer has one screen: a second session on the same
    // unit (an agent's beside the page's) drives and sees the same machine. It closes when its last session does.
    const shared = new Map();
    async function machineFor({ key, seed, platform, launch, services, onRecord }) {
        let held = key ? shared.get(key) : null;
        if (!held) {
            held = { refs: 0, ready: (async () => {
                if (!services.computaco) throw Object.assign(Error(NO_ACCOUNT), { status: 503 });
                const placed = await services.computaco.place({ platform, launch: ({ call }) => openComputer(call, { platform, seed, name: key ? `commandagi ${key}` : undefined }) });
                if (!placed) throw Object.assign(Error(NO_ACCOUNT), { status: 503 });
                const pc = placed.value;
                // An application it starts with (`<kind> [argument]`, the engine's launch): a task's window before the agent acts.
                if (launch) {
                    const [kind, ...rest] = launch.split(/\s+/);
                    await pc.launch(kind, rest.length ? rest.join(' ') : undefined).catch(async (e) => {
                        await pc.close().catch(() => { });
                        throw Object.assign(Error(`the simulated computer started, but its setup (${launch}) was refused: ${e.message}`), { status: e.status ?? 409 });
                    });
                    onRecord({ src: 'sim', kind: 'note', text: `started with ${launch}` });
                }
                return { pc, account: placed.account };
            })() };
            if (key) shared.set(key, held);
            held.ready.catch(() => { if (key) shared.delete(key); });
        }
        const got = await held.ready;
        held.refs++;
        return { ...got, shared: held.refs > 1, async release() {
            if (--held.refs > 0) return;
            if (key) shared.delete(key);
            await got.pc.close().catch(() => { });
        } };
    }
    return {
        async open({ unit, channel, config: given = {}, services = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onFrame = () => { } }) {
            const blank = (v) => v === undefined || v === null || String(v).trim() === '';
            const config = { ...(channel?.config ?? {}), ...Object.fromEntries(Object.entries(given).filter(([, v]) => !blank(v))) };
            const seed = Number(config.seed) || 1, platform = config.platform?.trim() || 'ubuntu', launch = config.launch?.trim() || null;
            if (!PLATFORMS[platform]) throw Object.assign(Error(`platform is one of ${Object.keys(PLATFORMS).join(', ')}`), { status: 422 });
            const key = unit?.key ? JSON.stringify([unit.key, seed, platform]) : null;
            const machine = await machineFor({ key, seed, platform, launch, services, onRecord });
            const { pc, account } = machine;
            // No gap and no per-minute cap: a simulated computer moves nothing, and its throughput is the point. One action
            // at a time, the arming and the record-before-send stay.
            const gate = createArming({ unitKey: unit?.key ?? unit?.uid, onRecord, onStatus, now, idleMs, minGapMs: 0, perMinute: Infinity, label: 'simulated computer input' });
            onLog(`computaco: ${pc.id} (${pc.template} as ${platform}, seed ${seed}, ${pc.machine} as ${pc.user}) on ${account}, ${pc.width}×${pc.height}${machine.shared ? ', shared with this unit\'s other session' : ''} · disarmed`);
            onRecord({ src: 'sim', kind: 'note', text: `simulated computer ${pc.id}: computaco simulation of ${pc.template}, platform ${platform}, seed ${seed}${pc.build ? `, engine ${pc.build}` : ''}${pc.engine ? ` ${pc.engine}` : ''} on ${account}${machine.shared ? ' (the unit\'s machine, already running)' : ''}`, machine: pc.id, account });
            let last = null, elements = null, lost = false;
            const meta = (f) => ({ id: f.id, width: f.width, height: f.height, region: { x: 0, y: 0, width: f.width, height: f.height }, captured: { width: f.width, height: f.height }, at: f.at });
            const seen = (f) => {
                last = { ...f, at: new Date(now()).toISOString(), image: null };
                onFrame({ data: f.png, format: 'png', width: f.width, height: f.height, frame: f.id, t: last.at, still: true });
                return last;
            };
            const shoot = async () => seen(await pc.frame());
            const image = (f) => f.image ??= decodePng(Buffer.from(f.png, 'base64'), inflateSync);
            async function drive(action) {
                const before = last;
                onRecord({ src: 'operator', kind: 'command', ...action, ...(before ? { frame: before.id } : {}) });
                let reply;
                try {
                    // A session that has never asked for a screenshot is driven through the scene (`elements`): nothing
                    // is drawn. Once it has a screen, the action and the screen it left are one call.
                    reply = await pc.act(action, { frame: !!before });
                }
                catch (e) {
                    if (e.unknown || e.status === 404) {
                        lost = true;
                        onStatus('link lost · state unknown', false);
                        onRecord({ src: 'sim', kind: 'state', status: 'unknown' });
                    }
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} ${e.unknown || e.status === 404 ? 'got no clean answer; what the simulated computer did is unknown,' : `was refused (${e.message}),`} not retried` });
                    throw Object.assign(Error(`${action.verb} failed: ${e.message}; not retried`), { status: e.status && e.status !== 404 ? e.status : 502, ...(e.stale ? { stale: true } : {}) });
                }
                elements = null;
                const after = reply.frame ? seen(reply.frame) : before;
                const region = reply.frame && before ? changedRegion(image(before), image(after)) : null;
                onRecord({ src: 'sim', kind: 'reply', verb: action.verb, changed: reply.changed, effect: reply.effect, state: reply.state, ...(after ? { frame: after.id } : {}), ...(region ? { region } : {}) });
                return { status: 'sent', changed: reply.changed, region, frame: after ? meta(after) : null };
            }
            return {
                machine: pc.id,
                get status() { return lost ? 'link lost · state unknown' : gate.status; },
                get busy() { return gate.busy; },
                get frame() { return last ? meta(last) : null; },
                controls() {
                    const f = last ? { width: last.width, height: last.height } : null, all = actionSchemas(f);
                    return { verbs: SIM_VERBS, schemas: Object.fromEntries(SIM_VERBS.filter((v) => all[v]).map((v) => [v, all[v]])), rule: coordinateRule(f), frame: last ? meta(last) : null };
                },
                async png({ fresh = false } = {}) {
                    const f = fresh || !last ? await shoot() : last;
                    return { frame: meta(f), png: f.png };
                },
                async send(record) {
                    if (record?.verb === 'arm') return gate.arm(record);
                    if (record?.verb === 'disarm') return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
                    const action = validateAction(record, { frame: last ? { width: last.width, height: last.height } : null, verbs: SIM_VERBS });
                    if (action.verb === 'screenshot') {
                        // A viewer that names the frame it shows gets no pixels while the screen still shows it.
                        const shown = last?.id;
                        const f = await shoot();
                        if (action.since && action.since === f.id && shown === f.id) return { status: 'unchanged', frame: meta(f), rule: coordinateRule(f) };
                        return { status: 'captured', frame: meta(f), png: f.png, rule: coordinateRule(f) };
                    }
                    // Reading the screen changes nothing, so it takes no arming (the computer driver's rule).
                    if (action.verb === 'elements') return elements = await pc.elements();
                    // The simulation moves only when it is acted on: a wait has nothing to wait for.
                    if (action.verb === 'wait') return { status: 'waited', frame: last ? meta(last) : null };
                    return gate.act(() => drive(action));
                },
                /** A task's setup, before the agent acts (the eval's, as it starts a target window on a real desktop). */
                setup: async (kind, argument) => {
                    const out = await pc.launch(kind, argument);
                    onRecord({ src: 'sim', kind: 'note', text: `setup launched ${kind}` });
                    return out;
                },
                /** The owner's read of a file on the simulated computer: the target's report a verdict is read from. */
                readFile: (file) => pc.readFile(file),
                /** The owner's write of a file onto the simulated computer (a task's input, a drive file put there). */
                writeFile: async (file, content) => {
                    const out = await pc.writeFile(file, content);
                    onRecord({ src: 'sim', kind: 'note', text: `wrote ${file} on the simulated computer` });
                    return out;
                },
                /** Safing: disarm now. The engine acts only inside a request, so nothing is left moving. */
                async stop() {
                    gate.disarm('stop');
                    return { stopped: true, armed: false };
                },
                /** The computaco account it was placed on. */
                account,
                async close() {
                    gate.close();
                    await machine.release();
                },
            };
        },
    };
}
export const { open } = createComputaco();
