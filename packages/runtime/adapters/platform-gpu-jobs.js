/**
 * A GPU PLACE THE PLATFORM LAUNCHES (docs/compute.md § GPU jobs, "from the platform"): the launcher's calls (gpu-jobs.js
 * `start`, `finish`, `outputs`, `cancel`) over the api's doors, so a caller with no place's lines (a page's session, a
 * host, an agent) starts a job the platform holds, bills and follows:
 *
 *   POST /v1/compute/jobs/launch, POST /v1/compute/jobs/<hold>/progress, POST /v1/compute/jobs/<hold>/cancel
 *
 * `api`: the platform's origin; `key`: the caller's key (a person's or an agent's). `place`: the pool's place
 * (e.g. `gcp/gpu-jobs`). The handle is the platform's, signed; it is plain JSON a Durable Object keeps.
 */
const b64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const ENDED = ['succeeded', 'failed', 'cancelled'];

export function platformGpuPlace({ api, key, place, fetchImpl = fetch, pollMs = 5000, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    const call = async (path, body) => {
        const r = await fetchImpl(`${api}/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const answer = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Object.assign(Error(`the platform refused ${path.replace(/\/[^/]+\/(progress|cancel)$/, '/…/$1')}: ${r.status} ${answer.error ?? ''} ${answer.detail ?? ''}`.trim()), { status: r.status, notStarted: path === '/compute/jobs/launch' });
        return answer;
    };
    const last = new Map();
    return {
        async start({ id = crypto.randomUUID(), offer, maxUsd, inputs = [], program, outputs = [] }) {
            const a = await call('/compute/jobs/launch', { place, offer, maxUsd, ref: id, program, outputs, inputs: inputs.map(i => ({ path: i.path, base64: b64(i.bytes) })) });
            return a.handle;
        },
        async status(handle) {
            const s = await call(`/compute/jobs/${handle.hold}/progress`, { handle });
            last.set(handle.hold, s);
            return s;
        },
        async cancel(handle) { return call(`/compute/jobs/${handle.hold}/cancel`, { handle }); },
        /** Until it ends (`signal` cancels it): its state, seconds, cost as billed and the container's result. */
        async finish(handle, { signal } = {}) {
            let cancelled = false;
            for (;;) {
                const s = await this.status(handle);
                if (ENDED.includes(s.state))
                    return s;
                if (signal?.aborted && !cancelled) {
                    cancelled = true;
                    await this.cancel(handle);
                }
                await sleep(pollMs);
            }
        },
        async outputs(handle) {
            const s = last.get(handle.hold) ?? await this.status(handle);
            return new Map(Object.entries(s.outputs ?? {}).map(([k, v]) => [k, unb64(v)]));
        }
    };
}
