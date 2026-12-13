/**
 * Where this host starts a simulated computer (docs/providers/computaco.md § placement): the `computaco` accounts it
 * holds (its secret store and its environment: `SVC__<PROVIDER>__<ACCOUNT>__API_KEY`, and `__URL` when the account is
 * not at https://computaco.ai) are its pool, placed on with compute.js `placeAndLaunch` like a VM. Each account's
 * capacity is the smaller of what a declaration says (compute.csv, when one is given) and what its plan has left now
 * (`GET /v1/me`: `simulations_max` less the simulations it holds). Computaco counts every simulation the account
 * holds, ours among them, so the host keeps no count of its own. A refusal (a 429 when the plan is full) marks the account and placement
 * goes to the next: a refused start started nothing. A start with no clean answer is not moved, because a simulation may
 * have started; computaco ends it after its idle time.
 *
 *   const placement = createComputacoPlacement({ accounts: () => accountsHeld(file) })
 *   const p = await placement.place({ platform: 'ubuntu', launch: ({ account, call }) => openComputer(call, …) })
 *        → { account, offer, call, value, moves } | null
 *
 * `pool`, in place of `accounts` and `declared`, gives the pool itself (compute.js `computePool`'s): the eval places
 * this way, from compute.csv and the cascade (cua/simulated.mjs). null: this host holds no computaco account.
 */
import { KINDS, computePool, placeAndLaunch } from '../../domain/world/compute.js';
import { memoryMarks } from '../../domain/world/services.js';
import { computacoCall, capacityOf } from '../adapters/computaco.js';

export const KIND = 'computaco';
/** What a host says when it holds no computaco account. */
export const NO_ACCOUNT = 'this host holds no computaco account: `commandagi secret set computaco.API_KEY --account <name>` holds one (docs/providers/computaco.md)';

/** `ubuntu` → `{ kind: 'device', name: 'computerworld-ubuntu' }`. */
export const wantOf = (platform) => ({ kind: 'device', name: `computerworld-${platform}` });

/** The client of one pool entry: its key and its door. */
export const callOf = (entry, fetchImpl = fetch) => computacoCall({ url: entry.fields.URL || undefined, key: entry.fields.API_KEY, fetchImpl });

export function createComputacoPlacement({ accounts, declared = async () => [], pool: given = null, marks = memoryMarks(), now = Date.now, fetchImpl = fetch } = {}) {
    async function pool() {
        let pool;
        if (given) pool = (await given()).filter((e) => e.kind === KIND).map((e) => ({ ...e }));
        else {
            const services = await accounts();
            const rows = new Map((await declared()).filter((d) => d.service === KIND).map((d) => [d.id, d]));
            const held = (services[KIND] ?? []).map((a) => rows.get(a.id) ?? { id: a.id, service: KIND, account: a.name, regions: [], capacity: null, offers: KINDS[KIND].offers, note: null });
            ({ pool } = computePool({ services, declared: held }));
        }
        // What each plan has left now; an account that does not answer is left to placement's refusal.
        await Promise.all(pool.filter((e) => e.enabled).map(async (entry) => {
            const left = await capacityOf(callOf(entry, fetchImpl)).catch(() => null);
            if (left !== null) entry.capacity = entry.capacity === null ? left : Math.min(entry.capacity, left);
        }));
        return pool;
    }
    return {
        async place({ platform, launch }) {
            const entries = await pool();
            if (!entries.length) return null;
            const placed = await placeAndLaunch({
                pool: entries, want: wantOf(platform), marks, now, repeatable: true,
                launch: async (c) => {
                    const call = callOf(c, fetchImpl);
                    try {
                        return { account: c.id, offer: c.offer, call, value: await launch({ account: c.id, call }) };
                    }
                    catch (e) {
                        // No clean answer: a simulation may have started, so the start is not moved to another account.
                        if (e?.unknown) throw Object.assign(Error(`${c.id}: ${e.message}`), { unknown: true });
                        throw e;
                    }
                },
            });
            if (placed.unavailable) throw Object.assign(Error(`no computaco account can start a ${wantOf(platform).name} now: ${placed.unavailable.map((w) => `${w.id} ${w.reason}`).join('; ')}`), { status: 503 });
            return { ...placed.value, moves: placed.moves };
        },
    };
}
