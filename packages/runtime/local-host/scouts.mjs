/**
 * The scouts' comparisons on this host's timer (docs/scouts.md § on a timer). `scouts.schedule`, at this computer's
 * levels, lists comparisons (`<name>.scout.tsx`, a path on this computer), how many hours apart each runs, and `only`
 * the configurations a run takes (none: all of them; so a CLI on a person's sign-in runs only when the schedule says). A
 * comparison is due when its newest run (the newest `results/<stem>/<run>.jsonl` beside it, the run id is its start)
 * is older than its hours, or when it has none. The run is the runner's (`scripts/workbench/scout.mjs run <file>`), a
 * child of this host, one at a time per file; its records, verdicts, regressions and proposal are the runner's files.
 * There is no state of the timer's own: the results folder says when a comparison last ran.
 *
 * A run spends: the file's `budget` bounds each run, and the schedule is a person's setting at this computer's levels
 * (never a folder's), so no file someone shares can start one.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { KERNEL_FILE, circuitMeasures, pickFace, runTime, solidMeasures } from '../../domain/world/scouts.js';

/**
 * What the kernel measures of an answer that is the file `as` (docs/scouts.md § scoring, a kernel check): a `.3d.tsx`
 * built whole by the local 3D design service (`threed observe`), a `.sch.tsx` read into its netlist (`sch_netlist`).
 * The file is written alone into a folder of its own, so it reads nothing beside it; its code runs in the code sandbox.
 * A solid of two bodies or more is also asked for its interference report, for the gap between its bodies. Throws
 * when the file does not build (a failed feature, a refusal): a wrong answer, never a measure. `root`: the checkout
 * whose 3D service runs; `service`: a started one to share between calls. `expect`: the check's spec; its `faces` are
 * picked in the observation (`pickFace`) and the distance of each pair is what `threed measure` answers for it.
 */
export async function kernelMeasures(as, source, { root, env = process.env, service, expect } = {}) {
    const kind = KERNEL_FILE.exec(as)?.[1]?.toLowerCase();
    if (!kind || as.includes('/')) throw Error(`${as}: a kernel check names a .3d.tsx or .sch.tsx file`);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'scout-kernel-'));
    try {
        await writeFile(path.join(dir, as), source);
        if (kind === '3d') {
            const { threeDQuery } = await import('./threed-cli.mjs');
            const answer = await threeDQuery({ root, query: 'observe', file: path.join(dir, as), env, ...(service ? { service } : {}) });
            const o = answer.result?.observation;
            if (answer.error || !o || o.failures?.length || Object.keys(o.errors ?? {}).length) throw Error(`${as} does not build: ${JSON.stringify(answer.result).slice(0, 500)}`);
            let gaps = null;
            if (o.bodies.length > 1) {
                // Every pair's distance: a clearance larger than any part asks for each pair that shares no volume.
                const report = await threeDQuery({ root, query: 'interference', file: path.join(dir, as), args: { clearance: 1e6 }, env, ...(service ? { service } : {}) });
                if (report.error || !report.result) throw Error(`${as}: the interference report failed: ${JSON.stringify(report).slice(0, 500)}`);
                gaps = report.result;
            }
            const measures = solidMeasures(o, gaps);
            if (expect?.faces?.length) measures.faces = await faceDistances(expect.faces, o, { root, env, service, file: path.join(dir, as) });
            return measures;
        }
        const { circuitTools } = await import('./circuit-tools.mjs');
        const netlist = await (await circuitTools({ base: dir, rel: as }))('sch_netlist', {});
        if (netlist?.error) throw Error(`${as} does not read: ${netlist.error}`);
        return circuitMeasures(netlist);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/**
 * The distance between each pair of named faces of a spec (`threed measure distance` on the faces `pickFace` finds): in
 * the order of `faces`, `{ distance }`, or `{ missing }` when a selector names no flat face of the part.
 */
async function faceDistances(faces, observation, { root, env, service, file }) {
    const picks = faces.map(f => f.between.map(sel => pickFace(observation, sel)));
    const asked = picks.flatMap((p, n) => (p[0] && p[1] ? [n] : []));
    const answered = new Map();
    if (asked.length) {
        const { threeDQuery } = await import('./threed-cli.mjs');
        const measures = asked.map(n => ({ quantity: 'distance', a: { ...picks[n][0], kind: 'face' }, b: { ...picks[n][1], kind: 'face' } }));
        const answer = await threeDQuery({ root, query: 'measure', file, args: { measures }, env, ...(service ? { service } : {}) });
        const results = answer.result?.results;
        if (answer.error || !Array.isArray(results) || results.length !== asked.length) throw Error(`the face distances failed: ${JSON.stringify(answer).slice(0, 500)}`);
        asked.forEach((n, i) => answered.set(n, results[i].value));
    }
    return faces.map((f, n) => (answered.has(n) && Number.isFinite(answered.get(n))
        ? { distance: answered.get(n) }
        : { missing: picks[n].every(Boolean) ? 'the kernel measured no distance' : `no flat face near ${JSON.stringify(f.between[picks[n][0] ? 1 : 0].at)} facing as the spec says` }));
}

/**
 * ISO 286 (and the other tolerance classes the 3D document knows) by name, for a spec's `{ nominal, class }` sizes: 3d-core's
 * `classDeviations`, which the pure world package does not import. Loaded once; needs the TypeScript loader (`--import tsx`).
 */
export async function toleranceClasses() {
    try {
        return (await import('../../domain/3d-core/tolerances.ts')).classDeviations;
    }
    catch (e) {
        // A spec with no class never asks; one that does is told why it cannot be read.
        return name => ({ error: `${name}: the class tables are TypeScript; run with node --import tsx (${e.message})` });
    }
}

/** When the comparison at `file` last started a run (ms since the epoch), or null when it never ran. */
export function lastRun(file) {
    const stem = path.basename(file).replace(/\.scout\.(?:[jt]sx|py|rs)$/i, '');
    let runs = [];
    try {
        runs = readdirSync(path.join(path.dirname(file), 'results', stem)).filter(f => f.endsWith('.jsonl')).map(f => runTime(f.slice(0, -6))).filter(t => t !== null);
    }
    catch {
        return null;
    }
    return runs.length ? Math.max(...runs) : null;
}

/**
 * `settings()`: this computer's merged settings ({ get }). `root`: the checkout whose runner runs (a host installed from
 * npm has none, and says so once). `env`: the runner's environment (the account key and the api it calls are the
 * runner's to read). → { tick({ at }) → [{ file, done }], running(), close() }.
 */
export function createScoutTimer({ settings, root, nodePath = process.execPath, env = process.env, spawnImpl = spawn, now = Date.now, log = () => { } }) {
    const runner = path.join(root, 'scripts', 'workbench', 'scout.mjs');
    const children = new Map();
    // When this host last started each file's run: a run that fails before its first record (no account key, a file
    // that does not read) leaves no results, and must not start again each minute.
    const tried = new Map();
    let saidNoRunner = false;
    return {
        async tick({ at = now() } = {}) {
            const schedule = (await settings()).get('scouts.schedule') ?? [];
            if (!schedule.length)
                return [];
            if (!existsSync(runner)) {
                if (!saidNoRunner)
                    log(`[scouts] scouts.schedule names ${schedule.length} comparisons, but this host has no scout runner (${runner}): a host run from a checkout runs them`);
                saidNoRunner = true;
                return [];
            }
            const started = [];
            for (const { file, everyHours, only } of schedule) {
                if (children.has(file))
                    continue;
                if (!existsSync(file)) {
                    log(`[scouts] ${file}: no such comparison`);
                    continue;
                }
                const last = lastRun(file);
                const since = Math.max(last ?? -Infinity, tried.get(file) ?? -Infinity);
                if (at - since < everyHours * 3600_000)
                    continue;
                tried.set(file, at);
                const child = spawnImpl(nodePath, ['--import', 'tsx', runner, 'run', file, ...(only ? ['--only', only.join(',')] : [])], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
                let tail = '';
                const keep = d => { tail = (tail + d).slice(-600); };
                child.stdout?.on('data', keep);
                child.stderr?.on('data', keep);
                const done = new Promise((resolve) => {
                    child.on('error', (e) => { children.delete(file); log(`[scouts] ${file}: ${e.message}`); resolve(null); });
                    child.on('close', (code) => {
                        children.delete(file);
                        log(`[scouts] ${file}: ${code === 0 ? 'ran' : `ended with ${code}`}: ${tail.trim().split('\n').slice(-3).join(' | ')}`);
                        resolve(code);
                    });
                });
                children.set(file, child);
                log(`[scouts] ${file}: due (${last === null ? 'never ran' : `last ran ${new Date(last).toISOString()}`}); running it`);
                started.push({ file, done });
            }
            return started;
        },
        running: () => [...children.keys()],
        close() {
            for (const child of children.values())
                child.kill('SIGTERM');
            children.clear();
        },
    };
}
