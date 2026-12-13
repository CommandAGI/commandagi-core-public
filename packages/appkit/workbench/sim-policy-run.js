/**
 * What a page runs of a simulation's policies. The scene's own policies run in the session's host beside the engine
 * (runtime/adapters/sim-policy-step.js), and each frame says their phases and their ghost (`m.policies`). What only the
 * page has stays here: a world's follow policies, whose leader is a feed the page reads (docs/follow.md § scene). Each
 * decision's commands go through the session together (`session.commands`), recorded with the policy as its principal
 * (`agent:policy-<id>`) before the engine gets them, like a person's drag. The world view and the simulation editor
 * share it.
 *
 *   const run = policyRunner({ session, scene, layout: () => session.layout, robots, follows })
 *   run.frame(m) → { predict, phases } on each frame message; run.reset() when the simulation starts again.
 */
import { createPolicy, policyFileRefs } from '../../domain/world/sim-policies.js';
import { resolveRef } from '../../domain/world/addresses.js';
import { l10n } from './i18n.js';
/**
 * `scene`: the resolved scene (resolveSim); `robots`: { <id>: { model, place } } of its robots; `layout()`: the
 * engine's layout now. `onError(policy, e)`: a follow policy that threw stops acting (it says why); a scene policy the
 * host stopped is said once too.
 * `follows`: the world's follow policies with a simulated follower, each { spec, leader, now? }: `spec.robot` already
 * the scene's robot that is the follower unit, `leader()` → { t, angles } | null (the runner's feed of the leader's
 * newest state; null holds the follower), and `now()`: the clock (ms) the leader's `t` is on.
 */
export function policyRunner({ session, scene, layout, robots, follows = [], onError = () => { } }) {
    let list = [], said = new Set();
    const api = {
        get policies() { return list.map(x => x.p); },
        reset() {
            said = new Set();
            list = follows.map(({ spec, leader, now }) => ({ p: createPolicy(spec, { scene, layout: layout(), robots, ...(leader ? { leader } : {}), ...(now ? { now } : {}) }), next: 0, last: null, dead: false }));
        },
        /** One frame message: the host's policies as it says them, and each follow whose time has come acts. Returns the predictions merged, and each policy's phase. */
        frame(m) {
            const host = m.policies, predict = { robots: { ...host?.predict?.robots }, bodies: { ...host?.predict?.bodies } }, phases = { ...host?.phases };
            for (const [id, why] of Object.entries(host?.stopped ?? {}))
                if (!said.has(id)) {
                    said.add(id);
                    onError({ id }, Error(why));
                }
            for (const x of list) {
                if (!x.dead && m.t >= x.next - 1e-9) {
                    // Catch up on one decision, not on every missed one: a policy acts on the newest frame only.
                    x.next = Math.max(x.next + 1 / x.p.hz, m.t);
                    try {
                        x.last = x.p.act({ t: m.t, frame: m.frame, sensors: m.sensors ?? [] });
                        if (x.last.commands.length)
                            void session.commands(x.last.commands, { by: x.p.by });
                    }
                    catch (e) {
                        x.dead = true;
                        onError(x.p, e);
                    }
                }
                if (x.last) {
                    Object.assign(predict.robots, x.last.predict?.robots);
                    Object.assign(predict.bodies, x.last.predict?.bodies);
                    phases[x.p.id] = x.last.phase;
                }
            }
            return { predict, phases };
        }
    };
    api.reset();
    return api;
}
/**
 * The files a scene's policies read besides definitions (a G1's walking policy: `model`), by their refs from `from`:
 * { <ref as the scene writes it>: bytes }. One that does not read stops the world with its reason.
 */
export async function policyFiles(scene, from, readBytes) {
    const out = {};
    for (const ref of policyFileRefs(scene)) {
        const bytes = await readBytes(resolveRef(from, ref));
        if (!bytes)
            throw Error(l10n('workbench.ui.policy-file-unread', 'Policy {id}: {file} does not read', { id: scene.policies.find(p => p.model === ref).id, file: ref }));
        out[ref] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    }
    return out;
}
