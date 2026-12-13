/**
 * THE SERVER PLACE A SESSION MOVES TO (docs/formats.md § where a session runs, "a page that falls behind"): the planner's
 * choice for the scene with the page passed over (a Durable Object, or a container for a larger scene), its socket opened
 * with a ticket the platform signs for the person's account (api-worker routes/sim-sessions.ts), through the page's host
 * (`/platform/v1/…`). The `away` of `openSimSession`.
 *
 * `scene`: the scene, or a function that gives it when the session moves (a document's, compiled as it is edited).
 * `fetchImpl` and `connect` for a test; `door` the ticket's door (a caller with no host: the platform's own `/v1/…`).
 */
import { socketPort } from './sim-wire.js';
import { placeSim, sceneNeeds } from '../../domain/world/sim-needs.js';

export const simTicketDoor = name => `/platform/v1/sim/sessions/${encodeURIComponent(name)}/ticket`;

export function serverPlace({ scene, devices = async () => ({}), name = `page-${Math.random().toString(36).slice(2, 12)}`, door = simTicketDoor, fetchImpl = (...a) => fetch(...a), headers = {}, connect }) {
    const place = { kind: 'serverless', why: null,
        async port() {
            const now = typeof scene === 'function' ? scene() : scene;
            const plan = placeSim(sceneNeeds(now, { devices: await devices() }), { page: { present: true, keeps: false } });
            if (!plan.place || plan.place.kind === 'gpu')
                throw Error(plan.why);
            place.kind = plan.place.kind;
            place.why = plan.why;
            const r = await fetchImpl(door(name), { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ place: plan.place.kind }) });
            const out = await r.json().catch(() => ({}));
            if (!r.ok)
                throw Error(out.detail ?? out.error ?? `the ticket door answered ${r.status}`);
            return socketPort(out.url, connect ? { connect } : {});
        } };
    return place;
}
