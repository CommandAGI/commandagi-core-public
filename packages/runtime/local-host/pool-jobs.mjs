/**
 * POOL JOBS (docs/compute.md § pool jobs): one program run on a place of the compute pool, billed to the caller.
 *
 *   place    compute.js `place` over the places a job can run on (a kind with a job launcher), the cheapest first
 *   bill     the platform holds the place's first minute and the cap before anything starts (routes/compute-jobs.ts:
 *            the catalog's price, never this host's figure; a cap the purse does not cover is refused)
 *   run      the kind's launcher sends the job folder, runs the program on it there, and brings back what it wrote;
 *            a job past its cap's time is stopped
 *   settle   the seconds it ran × the place's rate; a place that refused before the job ran releases the hold
 *
 * A job is started once. A launch that fails is not moved to another place (a machine may have run, and been paid):
 * the error goes back with what it cost, and the caller decides. AGENTS.md § autonomy.
 *
 * The launcher of `ssh` (an owned machine, its SSH config name in HOST): HOST `localhost` or this computer's own name
 * runs the job here, in a child process, with no SSH. Any other HOST gets the folder as a tar stream over `ssh`, runs
 * the program in a temporary folder there and sends back the outputs as one. PYTHON is the interpreter there (default
 * python3).
 *
 * The launcher of `gcp` (adapters/gpu-jobs.js, docs/compute.md § GPU jobs): the folder goes to the job store, one
 * container job runs the program there, the outputs come back. It is the only launcher that reports the seconds the
 * provider ran the job; the others are timed here. Only an account that holds the job fields is a place for it.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computePool, declaredCompute, place } from '../../domain/world/compute.js';
import { csvRow } from '../../domain/world/spend.js';
import { gpuJobPlace, runsGpuJobs } from '../adapters/gpu-jobs.js';

const refusal = (message, status, extra = {}) => Object.assign(Error(message), { status, ...extra });
/** The longest a job runs at a place that costs nothing. */
export const MAX_JOB_SECONDS = 6 * 3600;

/** The compute pool of this host: compute.csv's rows (its text) joined to the service accounts this host holds. */
export function hostPool({ services, csv }) {
    const { declared, problems } = declaredCompute(String(csv ?? '').trim().split('\n').filter(Boolean).map(csvRow));
    if (problems.length)
        throw Error(`compute.csv: ${problems.join('; ')}`);
    return computePool({ services, declared }).pool;
}

const here = host => ['localhost', '127.0.0.1', os.hostname()].includes(host);
const quoted = s => `'${String(s).replaceAll("'", `'\\''`)}'`;

/** A child process; `input` its stdin. Stopped (SIGKILL) past `timeoutMs`. → { stdout: Buffer } or throws. */
function run(cmd, args, { input, timeoutMs, cwd } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
        const out = [], err = [];
        let stopped = false;
        const timer = Number.isFinite(timeoutMs) ? setTimeout(() => { stopped = true; child.kill('SIGKILL'); }, timeoutMs) : null;
        child.stdout.on('data', d => out.push(d));
        child.stderr.on('data', d => err.push(d));
        child.on('error', e => { clearTimeout(timer); reject(e); });
        child.on('exit', code => {
            clearTimeout(timer);
            const said = Buffer.concat(err).toString().slice(-800);
            if (stopped)
                return reject(refusal(`${cmd} was stopped at the job's cap of ${Math.round(timeoutMs / 1000)} s`, 504, { capped: true }));
            code === 0 ? resolve({ stdout: Buffer.concat(out), stderr: said }) : reject(Error(`${path.basename(cmd)} exited ${code}: ${said}`));
        });
        if (input)
            child.stdin.end(input);
    });
}

/** A job on a rented GPU, from a folder of this computer: every file goes up, the outputs come back into the folder. */
async function gpuJob(entry, job, { offer, maxUsd, rateMicrosPerHour, signal, log = () => { }, place = gpuJobPlace(entry) }) {
    const names = (await readdir(job.dir, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => path.relative(job.dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
    const inputs = [{ path: 'program.py', bytes: await readFile(job.program) }];
    for (const name of names)
        inputs.push({ path: name, bytes: await readFile(path.join(job.dir, name)) });
    const handle = await place.start({ offer: offer.name, maxUsd, usdPerHour: rateMicrosPerHour / 1e6, inputs, outputs: job.outputs });
    log(`[pool] ${entry.id}: execution ${handle.execution.split('/').pop()}, limit ${handle.taskSeconds} s`);
    const end = await place.finish(handle, { signal, onState: state => log(`[pool] ${entry.id}: ${state}`) });
    const facts = { seconds: end.seconds, job: { id: handle.id, execution: handle.execution, state: end.state, coldStartSeconds: end.coldStartSeconds, taskSeconds: handle.taskSeconds, phases: end.result?.phases ?? null, gpu: end.result?.gpu ?? null } };
    if (end.state !== 'succeeded' || end.result?.exit !== 0)
        throw Object.assign(refusal(`the job ${end.state === 'succeeded' ? `exited ${end.result?.exit}` : end.state}${end.message ? `: ${end.message}` : ''}`, end.state === 'cancelled' ? 499 : 502), facts);
    for (const [name, bytes] of await place.outputs(handle)) {
        const file = path.resolve(job.dir, name);
        if (!file.startsWith(path.resolve(job.dir) + path.sep))
            throw refusal(`an output outside the job folder: ${name}`, 502);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, bytes);
    }
    return { where: `${entry.id} (${offer.name})`, ...facts };
}

/**
 * The job launchers, by provider kind: `(entry, job, { timeoutMs, offer, maxUsd, rateMicrosPerHour, signal, log }) →
 * { where, seconds?, job? }`. `job` is { dir, program, outputs }: `program` (a Python file) runs as `<PYTHON> <program>
 * <dir>` with what `dir` holds, and leaves `outputs` in it. `seconds` is the provider's own count, when it gives one.
 * `accepts(entry)`, when a launcher has it, says which accounts of its kind are places for it.
 */
export const JOB_LAUNCHERS = Object.freeze({
    async ssh(entry, job, { timeoutMs }) {
        const host = entry.fields.HOST, python = entry.fields.PYTHON || 'python3';
        if (here(host)) {
            await run(python, [job.program, job.dir], { timeoutMs });
            return { where: `${entry.id} (this computer)` };
        }
        await copyFile(job.program, path.join(job.dir, 'program.py'));
        const { stdout: sent } = await run('tar', ['-C', job.dir, '-cf', '-', '.']);
        const remote = `d=$(mktemp -d) && tar -C "$d" -xf - && ${quoted(python)} "$d/program.py" "$d" >&2 && tar -C "$d" -cf - ${job.outputs.map(quoted).join(' ')}; rc=$?; rm -rf "$d"; exit $rc`;
        const { stdout: back } = await run('ssh', ['-o', 'BatchMode=yes', host, remote], { input: sent, timeoutMs });
        await run('tar', ['-C', job.dir, '-xf', '-'], { input: back });
        return { where: `${entry.id} (${host})` };
    },
    gcp: Object.assign(gpuJob, { accepts: runsGpuJobs })
});

/**
 * The platform's side of a job's bill, for a host signed in to an account (`credential()` → { api, apiKey }):
 * hold({ place, maxUsd, ref }) → the hold (routes/compute-jobs.ts), settle(hold, { seconds, done }).
 */
export function platformBilling(credential, fetchImpl = fetch) {
    async function post(p, body) {
        const { api, apiKey } = await credential();
        if (!apiKey)
            throw refusal('a pool job is billed to the caller\'s account, and this host is signed in to none: sign it in (commandagi login), then ask again', 401);
        const r = await fetchImpl(`${api}${p}`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok)
            throw refusal(`the platform refused the job's bill (${r.status} ${j.error ?? ''}): ${j.detail ?? ''}`.trim(), r.status, { code: j.error });
        return j;
    }
    return {
        hold: ({ place, offer, maxUsd, ref }) => post('/v1/compute/jobs', { place, ...(offer ? { offer } : {}), maxUsd, ref }),
        settle: (hold, { seconds, done }) => post(`/v1/compute/jobs/${encodeURIComponent(hold)}/settle`, done ? { seconds, done } : { done: false })
    };
}

/**
 * One job on the pool. `want` is compute.js's (`{ kind: 'gpu', name?, count? }`); `place` (an account id) asks for
 * that place only; `signal` cancels it at a launcher that can. → { place: { id, offer, price, rateMicrosPerHour, where },
 * seconds, cost: { micros, usd, hold, maxUsd }, job?, left } where `left` says why each other place was not chosen and
 * `job` is what the launcher reports of the run.
 */
export async function runPoolJob({ pool, want, job, maxUsd, billing, place: only = null, launchers = JOB_LAUNCHERS, signal, now = Date.now, log = () => { } }) {
    const why = [];
    const able = pool.filter(e => {
        if (only && e.id !== only)
            return why.push({ id: e.id, reason: `not the place asked for (${only})` }), false;
        if (!launchers[e.kind])
            return why.push({ id: e.id, reason: `no job launcher for ${e.kind}` }), false;
        if (launchers[e.kind].accepts && !launchers[e.kind].accepts(e))
            return why.push({ id: e.id, reason: `this ${e.kind} account holds no job fields` }), false;
        return true;
    });
    const placed = place({ pool: able, want, now: now() });
    why.push(...placed.why);
    const pick = placed.candidates[0];
    if (!pick)
        throw refusal(`no place of the compute pool runs a ${want.kind}${want.name ? `:${want.name}` : ''} job now: ${why.map(w => `${w.id} ${w.reason}`).join('; ') || 'this host holds no place'}`, 503, { left: why });
    const named = launchers[pick.kind].accepts ? pick.offer.name : null;
    const bill = await billing.hold({ place: pick.id, offer: named, maxUsd, ref: randomUUID() });
    const seconds = Math.min(bill.maxSeconds ?? MAX_JOB_SECONDS, MAX_JOB_SECONDS);
    const offer = `${pick.offer.kind}:${pick.offer.name}*${pick.offer.count}`;
    log(`[pool] ${pick.id} ${offer}: held ${bill.quotedMicros} micro-USD at ${bill.rateMicrosPerHour} an hour, cap ${maxUsd} USD (${seconds} s)`);
    const t0 = now();
    let done;
    try {
        done = await launchers[pick.kind](pick, job, { timeoutMs: seconds * 1000, offer: pick.offer, maxUsd, rateMicrosPerHour: bill.rateMicrosPerHour, signal, log });
    }
    catch (e) {
        // A launch the place refused before anything ran releases the hold.
        if (e.notStarted) {
            await billing.settle(bill.hold, { done: false });
            throw Object.assign(e, { place: pick.id, seconds: 0, cost: { micros: 0, usd: 0, hold: bill.hold } });
        }
        // The job may have run: its seconds are charged, and the error says what it cost.
        const ran = e.seconds ?? (now() - t0) / 1000, settled = await billing.settle(bill.hold, { seconds: ran, done: true });
        throw Object.assign(e, { place: pick.id, seconds: ran, cost: { micros: settled.chargedMicros, usd: settled.chargedMicros / 1e6, hold: bill.hold } });
    }
    const ran = done.seconds ?? (now() - t0) / 1000, settled = await billing.settle(bill.hold, { seconds: ran, done: true });
    log(`[pool] ${pick.id}: ran ${ran.toFixed(1)} s, charged ${settled.chargedMicros} micro-USD`);
    return {
        place: { id: pick.id, offer, price: bill.price, rateMicrosPerHour: bill.rateMicrosPerHour, where: done.where },
        seconds: Math.round(ran * 1000) / 1000,
        cost: { micros: settled.chargedMicros, usd: settled.chargedMicros / 1e6, hold: bill.hold, maxUsd },
        ...(done.job ? { job: done.job } : {}),
        left: why
    };
}

/** compute.csv beside this checkout, or null. */
export const checkoutComputeCsv = root => readFile(path.join(root, 'working/home+user-commandagi+infra/services/compute.csv'), 'utf8').catch(() => null);
