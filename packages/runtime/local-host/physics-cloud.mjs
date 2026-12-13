/**
 * A MuJoCo job stepped by the platform (docs/engineering.md § a design stepped by MuJoCo, in the cloud): the job goes to
 * `POST /v1/physics/runs`, one `Physics` container of the engineering worker steps it, and the run folder comes back
 * file by file into `runDir`. No MuJoCo, Python or GPU on this computer.
 *
 * `credential()` → { api, apiKey } (createAccount's: a person's, an agent's or a program's key that names its principal).
 * The run is a simulated run of the job's `of`, recorded with the caller's principal, which the platform writes.
 */
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const refusal = (message, extra = {}) => Object.assign(Error(message), extra);

/** The most a model's files may be (the platform's bound, api-worker data/physics.ts MODEL_MAX_BYTES). */
export const MODEL_MAX_BYTES = 32 * 1024 * 1024;

/**
 * A unit's MJCF as the platform names it. Its maker's, fetched into the CAD cache (`conversion.base` a URL): its path in
 * that cache, which the container's image ships (`<cache_dir>/<mjcf>`). → that path, or null for an MJCF that is a
 * file of its definition's folder, which goes up as a model first (`putModel`).
 */
export function cloudMjcf(conversion) {
    return /^https?:/.test(conversion?.base ?? '') ? path.posix.join(conversion.cache_dir, conversion.mjcf) : null;
}

/**
 * Put an MJCF's folder (`dir`: every file under it, its meshes and textures with it) as a model of the caller's
 * (`PUT /v1/physics/models`). → `model:<id>/<mjcf's path in dir>`, the unit's `mjcf` in a job.
 */
export async function putModel({ credential, dir, mjcf, fetchImpl = fetch }) {
    const { api, apiKey } = await credential();
    if (!apiKey)
        throw refusal('a model goes up with your account, and this computer is signed in to none: sign in (commandagi login), then run it again', { status: 401 });
    const files = {};
    let bytes = 0;
    for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (!e.isFile()) continue;
        const abs = path.join(e.parentPath, e.name), rel = path.relative(dir, abs).split(path.sep).join('/');
        bytes += (await stat(abs)).size;
        if (bytes > MODEL_MAX_BYTES)
            throw refusal(`${dir}: the model's folder is over ${MODEL_MAX_BYTES} bytes, the platform's bound; step it here with --place local`, { status: 413 });
        files[rel] = (await readFile(abs)).toString('base64');
    }
    const r = await fetchImpl(`${String(api).replace(/\/+$/, '')}/v1/physics/models`, { method: 'PUT', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ files }) });
    const body = await r.json().catch(() => ({}));
    if (r.status !== 200 || !body.model)
        throw refusal(`the platform refused the model: ${r.status} ${body.error ?? ''} ${body.detail ?? ''}`.trim(), { status: r.status });
    return `model:${body.model}/${path.relative(dir, mjcf).split(path.sep).join('/')}`;
}

/**
 * Step `job` in the cloud and write the run's files into `runDir` (and its pictures into `<runDir>/shots/` when
 * `shots`). Polls every `pollMs` until the call ends. → { exit, run, files: [paths written], shots: [paths], seconds }
 */
export async function stepInCloud({ credential, job, runDir, shots = false, video, fetchImpl = fetch, pollMs = 5000, sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => { } }) {
    const { api, apiKey } = await credential();
    if (!apiKey)
        throw refusal('a job steps on the platform with your account, and this computer is signed in to none: sign in (commandagi login), then run it again', { status: 401 });
    const base = `${String(api).replace(/\/+$/, '')}/v1/physics/runs`;
    const ask = async (url, init = {}) => {
        const r = await fetchImpl(url, { ...init, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
        const body = await r.json().catch(() => ({}));
        return { status: r.status, body };
    };
    const started = await ask(base, { method: 'POST', body: JSON.stringify({ job, run: path.basename(runDir), ...(shots ? { shots: true } : {}), ...(shots && video ? { video } : {}) }) });
    if (started.status !== 202 || !started.body.id)
        throw refusal(`the platform refused the job: ${started.status} ${started.body.error ?? ''} ${started.body.detail ?? ''}`.trim(), { status: started.status });
    log(`[physics] job ${started.body.id} stepping on the platform`);
    for (;;) {
        await sleep(pollMs);
        const s = await ask(`${base}/${encodeURIComponent(started.body.id)}`);
        if (s.status !== 200)
            throw refusal(`the platform's job ${started.body.id}: ${s.status} ${s.body.error ?? ''}`.trim(), { status: s.status });
        if (s.body.state === 'failed')
            throw refusal(`the job failed on the platform: ${s.body.error}`, { status: 502, seconds: s.body.seconds });
        if (s.body.state !== 'done')
            continue;
        const written = await writeTree(runDir, s.body.files ?? {});
        const pictures = shots ? await writeTree(path.join(runDir, 'shots'), s.body.shots ?? {}) : [];
        if (s.body.exit !== 0)
            throw refusal(`physics_run.py exited ${s.body.exit} on the platform: ${String(s.body.stderr ?? '').slice(-800)}`, { status: 502, files: written });
        return { exit: s.body.exit, run: s.body.run, files: written, shots: pictures, seconds: s.body.seconds };
    }
}

/** Files by their paths (base64) under `dir`; a path that leaves `dir` is refused. → the paths written */
async function writeTree(dir, files) {
    const root = path.resolve(dir), out = [];
    for (const [rel, b64] of Object.entries(files)) {
        const file = path.resolve(root, rel);
        if (!file.startsWith(root + path.sep))
            throw refusal(`an answer's file outside the run folder: ${rel}`, { status: 502 });
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, Buffer.from(b64, 'base64'));
        out.push(rel);
    }
    return out;
}
