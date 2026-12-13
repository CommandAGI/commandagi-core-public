/**
 * A computer-use task on a simulated computer (docs/providers/computaco.md): the computer is placed on the compute pool
 * like a VM (`want: { kind: 'device', name: 'computerworld-<platform>' }`), started on a computaco account, opened with
 * the host driver `computaco`, and handed to a harness as the same `computer` (openComputer) a desktop gives it. The
 * verdict is the simulated computer's own state, read by the owner after the run, never the harness's claim.
 *
 *   const out = await runSimulatedTask({ name, task, harness, placement, models? })   (placement: createComputacoPlacement)
 */
import { createComputaco } from '../drivers/computaco.mjs';
import { createComputacoPlacement } from '../computaco-placement.mjs';
import { openComputer } from './computer.mjs';

export const SIM_PLATFORM = 'ubuntu';
const noMarks = { get: async () => ({}), put: async () => { } };

/**
 * Place one simulated computer on the pool and open it, through the host's placement (../computaco-placement.mjs): an
 * account's capacity is the smaller of its compute row's and what its plan has left. Pass one `placement` for every
 * task of a run; without one, `pool` makes one for this computer. -> { device, account, records }
 */
export async function placeDevice({ pool, placement, marks = noMarks, now = Date.now, seed, unitKey = 'sim#desk', platform = SIM_PLATFORM }) {
    const records = [];
    placement ??= createComputacoPlacement({ pool: async () => pool, marks, now });
    const device = await createComputaco({ now }).open({ unit: { key: unitKey, uid: 'desk' }, config: { seed, platform }, services: { computaco: placement }, onRecord: (r) => records.push(r) });
    return { device, account: device.account, records };
}

/**
 * One task under one harness on a placed simulated computer. `harness` is a cua harness (`meta`, `run`) or the eval's
 * own `scripted` (its `meta.name`), which sends the task's `scripted(computer)` plan. → the eval's result row.
 */
export async function runSimulatedTask({ name, task, harness, pool, placement, marks, models = null, limits = { steps: 15, seconds: 120, usd: 0.5 }, log = () => { }, by = `eval:${harness.meta.name}` }) {
    const t0 = Date.now();
    const { device, account, records } = await placeDevice({ pool, placement, marks, seed: task.seed ?? 1, platform: task.platform ?? SIM_PLATFORM });
    let computer = null;
    try {
        await task.setup(device);
        computer = await openComputer({ session: device, unitKey: 'sim#desk', log, by });
        await computer.screenshot();
        const tRun = Date.now();
        let out;
        if (harness.meta.name === 'scripted') {
            const plan = await task.scripted(computer);
            for (const a of plan ?? []) {
                const r = await computer.act(a);
                if (r.status === 'error') throw Error(r.error);
            }
            out = { done: true, steps: computer.counts.actions };
        }
        else
            out = await harness.run({ goal: task.prompt, taskName: name, taskClass: task.class, computer, models, limits, log, verifyTarget: () => task.check(device) });
        const runMs = Date.now() - tRun;
        const ok = await task.check(device);
        return { task: name, harness: harness.meta.name, class: task.class, reality: 'simulation', account, ok, claimed: !!out?.done, steps: out?.steps ?? 0, wallMs: runMs, setupMs: tRun - t0, counts: computer.counts, records };
    }
    finally {
        await computer?.close().catch(() => { });
        await device.close().catch(() => { });
    }
}
