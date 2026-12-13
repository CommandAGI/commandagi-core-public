/**
 * GPU JOBS (docs/compute.md § GPU jobs): one container job on a rented GPU, started and followed with `fetch` and Web
 * Crypto only, so a Worker, a Workflow, a Durable Object, a container or a host can launch it. No machine of ours is
 * in the path, and a launcher that dies leaves a job the provider still stops at its time limit.
 *
 *   gpuJobPlace(entry)                 the launcher of a pool place (compute.js's entry), or null when it runs no jobs
 *     .start(spec)   → handle          inputs and manifest to the job store, then one execution. The handle is plain JSON
 *     .status(handle) → status         { state: queued|running|succeeded|failed|cancelled, seconds, usd, … }
 *     .wait(handle, { signal, … })     until it ends; `signal` cancels it
 *     .cancel(handle)                  stops it; the seconds it ran are still its cost
 *     .finish(handle) → status+result  the end, with what the container reported (result.json)
 *     .outputs(handle) → Map           path → bytes, from the outputs' tar
 *
 * The job's spend is bounded where it cannot be forgotten: `maxUsd` becomes the task's timeout at the provider, with
 * no retry. The container gets one signed URL and no credential (deployments/workloads/gpu-job/entry.py).
 */
const encoder = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const base64url = b => btoa(String.fromCharCode(...(typeof b === 'string' ? encoder.encode(b) : new Uint8Array(b)))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const refusal = (message, status, extra = {}) => Object.assign(Error(message), { status, ...extra });

/**
 * What each GPU offer of a job place is: the smallest machine the provider allows with it, which its price is for, and
 * the regions that have it. A job goes to the first of the place's regions (compute.csv, in order) that has its GPU.
 */
export const GPU_SHAPES = Object.freeze({
    l4: Object.freeze({ accelerator: 'nvidia-l4', cpu: 4, memoryGiB: 16, gpuMemoryGB: 24, regions: ['us-central1', 'us-east4', 'europe-west1', 'europe-west4', 'asia-southeast1'] }),
    'rtx-pro-6000': Object.freeze({ accelerator: 'nvidia-rtx-pro-6000', cpu: 20, memoryGiB: 80, gpuMemoryGB: 96, regions: ['us-central1', 'europe-west4', 'asia-southeast1', 'asia-south2'] })
});
/** The region a place runs an offer in, or null. */
export const regionFor = (entry, offer) => (entry.regions?.length ? entry.regions : ['us-central1']).find(r => GPU_SHAPES[offer]?.regions.includes(r)) ?? null;
/** The time an instance is billed before the task's clock starts (image pull, boot): kept out of the task's limit. */
export const STARTUP_ALLOWANCE_SECONDS = 180;
/** The longest a GPU task runs at the provider's general availability; up to 12 h is a preview (docs/next/one-simulation-surface.md). */
export const MAX_TASK_SECONDS = 3600;
const STORE_FIELDS = ['STORE_ENDPOINT', 'STORE_BUCKET', 'STORE_ACCESS_KEY_ID', 'STORE_SECRET_ACCESS_KEY'];

/** The cheapest GPU offer with at least `gb` of GPU memory, or null. */
export const gpuForMemory = gb => Object.entries(GPU_SHAPES).sort((a, b) => a[1].gpuMemoryGB - b[1].gpuMemoryGB).find(([, s]) => s.gpuMemoryGB >= gb)?.[0] ?? null;

/** The task's time limit that keeps a job inside `maxUsd` at `usdPerHour`, startup included. → seconds, or 0 when none fits. */
export function taskSeconds({ usdPerHour, maxUsd }) {
    if (!(usdPerHour > 0) || !(maxUsd > 0)) return 0;
    return Math.max(0, Math.min(MAX_TASK_SECONDS, Math.floor(maxUsd / usdPerHour * 3600) - STARTUP_ALLOWANCE_SECONDS));
}

/** Whether a pool entry can run GPU jobs: its kind has a launcher here and the account holds the job fields. */
export const runsGpuJobs = entry => !!LAUNCHERS[entry?.kind] && ['JOB_IMAGE', 'RUNNER_SERVICE_ACCOUNT', ...STORE_FIELDS].every(f => entry.fields?.[f]);

async function hmac(key, text) {
    const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return crypto.subtle.sign('HMAC', k, encoder.encode(text));
}
const s3Encode = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A SigV4 presigned URL (S3's query form, unsigned payload). `at`: a Date. */
export async function presignS3({ method, host, path, accessKeyId, secretAccessKey, region = 'auto', expires, at }) {
    const stamp = at.toISOString().replace(/[-:]|\.\d+/g, ''), day = stamp.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`;
    const query = Object.entries({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${accessKeyId}/${scope}`, 'X-Amz-Date': stamp, 'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': 'host' })
        .map(([k, v]) => [s3Encode(k), s3Encode(v)]).sort(([a], [b]) => (a < b ? -1 : 1)).map(p => p.join('=')).join('&');
    const canonicalPath = path.split('/').map(s3Encode).join('/');
    const request = [method, canonicalPath, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const digest = hex(await crypto.subtle.digest('SHA-256', encoder.encode(request)));
    let key = await hmac(`AWS4${secretAccessKey}`, day);
    for (const part of [region, 's3', 'aws4_request']) key = await hmac(key, part);
    const signature = hex(await hmac(key, `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${digest}`));
    return `https://${host}${canonicalPath}?${query}&X-Amz-Signature=${signature}`;
}

/** `go` again when the network broke (no HTTP status), up to `tries` times: only for a call that changes nothing when made twice. */
const retrying = sleep => async (go, tries = 4) => {
    for (let i = 1; ; i++) {
        try { return await go(); }
        catch (e) { if (e.status !== undefined || i >= tries) throw e; await sleep(1000 * 2 ** i); }
    }
};

/**
 * The job store: an S3-compatible bucket (R2), reached only through signed URLs. A put or get the network broke is made
 * again (each writes or reads one whole object, so a second one changes nothing): on 2026-11-19 a read of a finished
 * job's result timed out once from a host.
 */
export function jobStore(fields, { fetchImpl = fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    const host = new URL(fields.STORE_ENDPOINT).host, bucket = fields.STORE_BUCKET, again = retrying(sleep);
    const url = (method, key, expires = 3600) => presignS3({ method, host, path: `/${bucket}/${key}`, accessKeyId: fields.STORE_ACCESS_KEY_ID, secretAccessKey: fields.STORE_SECRET_ACCESS_KEY, expires: Math.min(expires, 604800), at: new Date(now()) });
    return {
        url,
        put: (key, bytes) => again(async () => {
            const r = await fetchImpl(await url('PUT', key), { method: 'PUT', body: bytes });
            if (!r.ok) throw refusal(`the job store refused ${key}: ${r.status}`, r.status);
        }),
        get: key => again(async () => {
            const r = await fetchImpl(await url('GET', key));
            if (r.status === 404) return null;
            if (!r.ok) throw refusal(`the job store refused ${key}: ${r.status}`, r.status);
            return new Uint8Array(await r.arrayBuffer());
        })
    };
}

/** The files of a ustar archive: path → bytes. */
export function readTar(bytes) {
    const files = new Map(), text = (at, n) => new TextDecoder().decode(bytes.subarray(at, at + n)).replace(/\0.*$/s, '');
    for (let at = 0; at + 512 <= bytes.length && bytes[at];) {
        const size = parseInt(text(at + 124, 12).trim(), 8) || 0, type = text(at + 156, 1), prefix = text(at + 345, 155), name = text(at, 100);
        if (type === '0' || type === '')
            files.set(prefix ? `${prefix}/${name}` : name, bytes.slice(at + 512, at + 512 + size));
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return files;
}

function pem(text) {
    const raw = atob(text.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
}

/** The key as the account holds it (its JSON, or that JSON in base64). */
function serviceKey(value) {
    const text = value.trim().startsWith('{') ? value : new TextDecoder().decode(Uint8Array.from(atob(value.trim()), c => c.charCodeAt(0)));
    return JSON.parse(text);
}

/** Cloud Run Jobs: the launcher of a `gcp` place. */
function cloudRunJobs(entry, { fetchImpl = fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    const f = entry.fields, store = jobStore(f, { fetchImpl, now, sleep }), api = `https://run.googleapis.com/v2`;
    const parentOf = offer => `projects/${f.PROJECT_ID}/locations/${regionFor(entry, offer)}`;
    let cached = null;
    async function token() {
        if (cached && cached.until > now() + 60_000) return cached.token;
        const key = serviceKey(f.SERVICE_ACCOUNT_JSON), iat = Math.floor(now() / 1000);
        const body = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }))}`;
        const signer = await crypto.subtle.importKey('pkcs8', pem(key.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
        const assertion = `${body}.${base64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, encoder.encode(body)))}`;
        const r = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() });
        if (!r.ok) throw refusal(`the place's sign-in failed: ${r.status}`, r.status);
        const d = await r.json();
        cached = { token: d.access_token, until: now() + d.expires_in * 1000 };
        return cached.token;
    }
    const again = retrying(sleep);
    // A read is made again when the network broke; a launch or a cancel is not (on 2026-11-19 a host's poll timed out once).
    const call = (path, options = {}) => ((options.method ?? 'GET') === 'GET' ? again(() => callOnce(path, options)) : callOnce(path, options));
    async function callOnce(path, { method = 'GET', body, allow = [] } = {}) {
        const r = await fetchImpl(`${api}/${path}`, { method, headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const text = await r.text();
        if (!r.ok && !allow.includes(r.status))
            throw refusal(`Cloud Run ${method} ${path.split('?')[0]}: ${r.status} ${text.slice(0, 400)}`, r.status, { headers: r.headers, body: text });
        return r.ok ? JSON.parse(text || '{}') : null;
    }
    /** One job definition per image and shape: its executions differ only by what they are given. */
    async function ensureJob(offer) {
        const shape = GPU_SHAPES[offer], tag = hex(await crypto.subtle.digest('SHA-256', encoder.encode(`${f.JOB_IMAGE}|${f.RUNNER_SERVICE_ACCOUNT}|${offer}`))).slice(0, 10);
        const id = `gpu-job-${offer}-${tag}`, parent = parentOf(offer);
        if (await call(`${parent}/jobs/${id}`, { allow: [404] })) return `${parent}/jobs/${id}`;
        await call(`${parent}/jobs?jobId=${id}`, {
            method: 'POST', allow: [409], body: {
                labels: { app: 'commandagi', use: 'gpu-job' },
                template: {
                    taskCount: 1, parallelism: 1, template: {
                        maxRetries: 0, timeout: `${MAX_TASK_SECONDS}s`, serviceAccount: f.RUNNER_SERVICE_ACCOUNT, executionEnvironment: 'EXECUTION_ENVIRONMENT_GEN2',
                        nodeSelector: { accelerator: shape.accelerator }, gpuZonalRedundancyDisabled: true,
                        containers: [{ image: f.JOB_IMAGE, resources: { limits: { cpu: String(shape.cpu), memory: `${shape.memoryGiB}Gi`, 'nvidia.com/gpu': '1' } } }]
                    }
                }
            }
        });
        return `${parent}/jobs/${id}`;
    }
    const ms = t => (t ? Date.parse(t) : null);
    function stateOf(e) {
        const done = (e.conditions ?? []).find(c => c.type === 'Completed');
        if (e.cancelledCount > 0 || /cancel/i.test(`${done?.reason ?? ''}${done?.executionReason ?? ''}`)) return 'cancelled';
        if (e.succeededCount > 0 && e.completionTime) return 'succeeded';
        if (e.failedCount > 0 || done?.state === 'CONDITION_FAILED') return 'failed';
        return e.startTime ? 'running' : 'queued';
    }
    const ended = s => ['succeeded', 'failed', 'cancelled'].includes(s);
    const api_ = {
        async start({ id = crypto.randomUUID(), offer = 'l4', maxUsd, usdPerHour, inputs = [], program = 'program.py', outputs = [] }) {
            if (!GPU_SHAPES[offer] || !regionFor(entry, offer)) throw refusal(`${entry.id} has no GPU offer ${offer} in its regions`, 400, { notStarted: true });
            const seconds = taskSeconds({ usdPerHour, maxUsd });
            if (seconds < 30) throw refusal(`a cap of ${maxUsd} USD at ${usdPerHour} USD an hour leaves ${seconds} s after startup: nothing was launched`, 400, { notStarted: true });
            const at = `jobs/${id}`, life = seconds + STARTUP_ALLOWANCE_SECONDS + 3600;
            try {
                const listed = [];
                for (const item of inputs) {
                    const key = item.key ?? `${at}/in/${item.path}`;
                    if (item.bytes) await store.put(key, item.bytes);
                    listed.push({ path: item.path, url: item.url ?? await store.url('GET', key, life) });
                }
                const manifest = { inputs: listed, program, outputs, output_url: await store.url('PUT', `${at}/outputs.tar`, life), result_url: await store.url('PUT', `${at}/result.json`, life) };
                await store.put(`${at}/manifest.json`, encoder.encode(JSON.stringify(manifest)));
                const job = await ensureJob(offer);
                const op = await call(`${job}:run`, { method: 'POST', body: { overrides: { taskCount: 1, timeout: `${seconds}s`, containerOverrides: [{ env: [{ name: 'JOB_MANIFEST_URL', value: await store.url('GET', `${at}/manifest.json`, life) }, { name: 'JOB_IMAGE', value: f.JOB_IMAGE }] }] } } });
                const execution = op.metadata?.name;
                if (!execution) throw refusal('the provider named no execution', 502);
                return { id, place: entry.id, offer, execution, usdPerHour, maxUsd, taskSeconds: seconds, launchedAt: now() };
            }
            catch (e) { throw Object.assign(e, { notStarted: true }); }
        },
        async status(handle) {
            const e = await call(handle.execution), state = stateOf(e), startedAt = ms(e.startTime), createdAt = ms(e.createTime);
            const endedAt = ms(e.completionTime) ?? (ended(state) ? now() : null);
            const seconds = startedAt ? Math.max(0, ((endedAt ?? now()) - startedAt) / 1000) : 0;
            return { state, createdAt, startedAt, endedAt, seconds, usd: seconds * handle.usdPerHour / 3600, logUri: e.logUri ?? null, message: (e.conditions ?? []).find(c => c.state === 'CONDITION_FAILED')?.message ?? null };
        },
        async cancel(handle) {
            await call(`${handle.execution}:cancel`, { method: 'POST', body: {}, allow: [400, 404, 409] });
            return api_.status(handle);
        },
        async wait(handle, { signal, pollMs = 5000, startWithinSeconds = 900, onState = () => { } } = {}) {
            let last = null, cancelled = false;
            for (;;) {
                const s = await api_.status(handle);
                if (s.state !== last) onState(last = s.state, s);
                if (ended(s.state)) return s;
                const overdue = s.state === 'queued' ? now() - handle.launchedAt > startWithinSeconds * 1000 : s.seconds > handle.taskSeconds + STARTUP_ALLOWANCE_SECONDS;
                if (!cancelled && (signal?.aborted || overdue)) {
                    cancelled = true;
                    await api_.cancel(handle);
                }
                await sleep(pollMs);
            }
        },
        async finish(handle, options) {
            const s = await api_.wait(handle, options), bytes = await store.get(`jobs/${handle.id}/result.json`);
            const result = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
            return { ...s, result, coldStartSeconds: result?.started_at && s.createdAt ? result.started_at - s.createdAt / 1000 : null };
        },
        async outputs(handle) {
            const tar = await store.get(`jobs/${handle.id}/outputs.tar`);
            return tar ? readTar(tar) : new Map();
        }
    };
    return api_;
}

const LAUNCHERS = { gcp: cloudRunJobs };

/** The GPU job launcher of a pool entry, or null. `options`: { fetchImpl, now, sleep } at the edge. */
export const gpuJobPlace = (entry, options) => (runsGpuJobs(entry) ? LAUNCHERS[entry.kind](entry, options) : null);
