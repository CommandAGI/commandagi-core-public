/**
 * Test plans (docs/testplans.md): what a `.testplan.tsx` declares is checked against the unit it runs on, each step's
 * reading is judged against its limits, and a run's `results` stream is folded into the unit's verdict and into a
 * serial's history. Pure: no files, no network, no devices.
 *
 * A result is a record of the run's own `results` stream (`TESTPLAN_RESULTS`), `kind: 'evidence'`, its `what` one of
 * `test-unit` (the unit under test: world, uid, serial, revision, device, plan), `test-fixture`, `test-step`,
 * `test-condition` and `test-verdict`. The host seals the stream, so each result is signed (docs/integrity.md). A step's
 * status is pass, fail or unknown: a step that did not run, or whose reading did not come, is unknown, never pass.
 */
import { checkRecord } from './studies.js';
import { isAddress } from './addresses.js';

/** The run's own stream of results (no unit): one record per declared fixture, step and condition, then the verdict. */
export const TESTPLAN_RESULTS = Object.freeze({ id: 'results', dir: 'out', medium: 'records', format: 'test-result' });
/** How long a step waits for its reading when it says no `timeoutMs`: what the runner assumes, and says so. */
export const ASSUMED_TIMEOUT_MS = 5000;
export const STATUSES = Object.freeze(['pass', 'fail', 'unknown']);

const finite = x => typeof x === 'number' && Number.isFinite(x);
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The limits a step or a health check states, in words: "3.2 ≤ v3v3 ≤ 3.4 V". */
export function limitText(s) {
    const u = s.unit ? ` ${s.unit}` : '';
    if (s.equals !== undefined)
        return `${s.read} = ${s.equals}${u}`;
    if (finite(s.min) && finite(s.max))
        return `${s.min} ≤ ${s.read} ≤ ${s.max}${u}`;
    if (finite(s.min))
        return `${s.read} ≥ ${s.min}${u}`;
    if (finite(s.max))
        return `${s.read} ≤ ${s.max}${u}`;
    return `${s.read}: no limit`;
}

/** Whether a check (a step or a health check) states a limit its reading is held to. */
export const hasLimit = s => finite(s.min) || finite(s.max) || s.equals !== undefined;

/**
 * Judge one reading against a step's (or a health check's) limits. `reading`: { value } when the channel reported the
 * value, else { missing: why }. → { status, value?, detail }. A value with no limit is recorded and is unknown: a
 * check that holds nothing never passes.
 */
export function judge(s, reading) {
    if (!s.read)
        return { status: reading?.missing ? 'unknown' : 'pass', detail: reading?.missing ?? 'no reading asked: the command was sent' };
    if (reading?.missing !== undefined || reading?.value === undefined)
        return { status: 'unknown', detail: reading?.missing ?? `${s.read} was not reported` };
    const v = reading.value;
    if (s.equals !== undefined) {
        const ok = v === s.equals;
        return { status: ok ? 'pass' : 'fail', value: v, detail: `${s.read} ${JSON.stringify(v)} ${ok ? '=' : '≠'} ${JSON.stringify(s.equals)}` };
    }
    if (!finite(v))
        return { status: 'unknown', value: v, detail: `${s.read} is ${JSON.stringify(v)}, not a number` };
    if (!hasLimit(s))
        return { status: 'unknown', value: v, detail: `${s.read} = ${v}${s.unit ? ` ${s.unit}` : ''}; the step states no limit` };
    const low = finite(s.min) && v < s.min, high = finite(s.max) && v > s.max;
    return { status: low || high ? 'fail' : 'pass', value: v, detail: `${s.read} = ${v}${s.unit ? ` ${s.unit}` : ''} (${limitText(s)})${low ? ': below the minimum' : high ? ': above the maximum' : ''}` };
}

/**
 * What a test plan lacks before it can run on a unit, without running it: one check record each (`status` pass or
 * fail). `unit`: the world's unit (uid, serial?, revision?, deviceAddress); `channels`: its channels; `fixtures`: for
 * each fixture that names a unit, `{ [fixture id]: { unit, channels } | null }` (null: the world has no such unit);
 * `planDevice`: the address the plan's `device` names, or null.
 */
export function testplanProblems(plan, { unit, channels = [], fixtures = {}, planDevice = null } = {}) {
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    const steps = plan?.steps ?? [];
    add('steps', steps.length > 0, steps.length ? `${steps.length} step(s)` : 'the plan has no <step>: it tests nothing');
    if (planDevice)
        add('device', planDevice === unit?.deviceAddress, planDevice === unit?.deviceAddress ? `${unit.uid} is a ${planDevice}` : `the plan tests ${planDevice}; ${unit?.uid} is a ${unit?.deviceAddress}`);
    add('serial', typeof unit?.serial === 'string', unit?.serial ? `serial ${unit.serial}` : `${unit?.uid} states no serial (<unit serial="…">): its results would belong to no physical thing`);
    const conditionIds = new Set((plan?.conditions ?? []).map(c => c.id));
    const fixtureById = new Map((plan?.fixtures ?? []).map(f => [f.id, f]));
    for (const c of plan?.conditions ?? []) {
        if (!ID.test(String(c.id ?? '')))
            add(`condition:${c.id}`, false, `condition ${c.id}: id is letters, digits, dot, dash or underscore`);
        if (finite(c.min) && finite(c.max) && c.min > c.max)
            add(`condition:${c.id}`, false, `condition ${c.id}: min ${c.min} is above max ${c.max}`);
    }
    for (const f of plan?.fixtures ?? []) {
        if (!ID.test(String(f.id ?? '')))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: id is letters, digits, dot, dash or underscore`);
        if (f.unit === undefined)
            continue;
        const at = fixtures[f.id];
        if (!at)
            add(`fixture:${f.id}`, false, `fixture ${f.id} names unit ${f.unit}, which the world does not have`);
        else if (f.channel !== undefined && !at.channels.some(ch => ch.id === f.channel))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: unit ${f.unit} has no channel ${f.channel}`);
    }
    const ids = new Set();
    for (const s of steps) {
        const where = `step ${s.id}`;
        if (!ID.test(String(s.id ?? '')))
            add(`step:${s.id}`, false, `${where}: id is letters, digits, dot, dash or underscore`);
        if (ids.has(s.id))
            add(`step:${s.id}`, false, `${where}: two steps have this id`);
        ids.add(s.id);
        if ((s.channel === undefined) === (s.fixture === undefined)) {
            add(`step:${s.id}`, false, `${where}: names the unit's channel or a fixture, one of them`);
            continue;
        }
        if (s.channel !== undefined && !channels.some(ch => ch.id === s.channel))
            add(`step:${s.id}`, false, `${where}: ${unit?.uid} has no channel ${s.channel}`);
        if (s.fixture !== undefined) {
            const f = fixtureById.get(s.fixture);
            if (!f)
                add(`step:${s.id}`, false, `${where}: no fixture ${s.fixture}`);
            else if (f.unit === undefined || f.channel === undefined)
                add(`step:${s.id}`, false, `${where}: fixture ${s.fixture} is read only when it names a unit and a channel`);
        }
        if (s.command === undefined && s.read === undefined)
            add(`step:${s.id}`, false, `${where}: neither a command nor a reading`);
        if (finite(s.min) && finite(s.max) && s.min > s.max)
            add(`step:${s.id}`, false, `${where}: min ${s.min} is above max ${s.max}`);
        if (s.read === undefined && hasLimit(s))
            add(`step:${s.id}`, false, `${where}: limits without read (the value to hold to them)`);
        if (s.condition !== undefined && !conditionIds.has(s.condition))
            add(`step:${s.id}`, false, `${where}: no condition ${s.condition}`);
        if (s.condition !== undefined && s.read === undefined)
            add(`step:${s.id}`, false, `${where}: measures condition ${s.condition}, so it reads a value`);
        for (const n of ['settleMs', 'timeoutMs'])
            if (s[n] !== undefined && !(finite(s[n]) && s[n] >= 0 && s[n] <= 3600000))
                add(`step:${s.id}`, false, `${where}: ${n} is 0 to 3600000 ms`);
        for (const r of s.verifies ?? [])
            if (!(typeof r === 'string' && (isAddress(r) || !r.startsWith('/'))))
                add(`step:${s.id}`, false, `${where}: verifies ${JSON.stringify(r)} is not a ref`);
    }
    return out;
}

const splitFragment = ref => { const i = ref.indexOf('#'); return i < 0 ? [ref, ''] : [ref.slice(0, i), ref.slice(i + 1)]; };
/** The ref from the file at `from` to the file at `to` (two addresses of one drive): a relative path. */
function relativeRef(from, to) {
    const a = from.split('/').slice(0, -1), b = to.split('/');
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i])
        i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/**
 * Each ref a step `verifies`, read back: the requirement it names must exist and name the plan or that step in its
 * `verifiedBy` (docs/formats.md § requirements), or the link goes one way and the trace never reads this step's runs.
 * One check record per ref: `pass` when both sides name each other, else `unknown` (a run is never refused for it).
 * `planAddress`: the plan's address; `resolve(from, ref)` → an address (addresses.js resolveRef); `files`: a Map of
 * each requirements file's address → its declared document, or null when it does not exist or does not declare one.
 */
export function verifiesLinks(plan, planAddress, { resolve, files }) {
    const out = [];
    for (const s of plan?.steps ?? [])
        for (const ref of s.verifies ?? []) {
            const id = `verifies:${s.id}:${ref}`;
            if (typeof ref !== 'string')
                continue;
            const [file, fragment] = splitFragment(ref);
            let at;
            try {
                at = resolve(planAddress, file);
            }
            catch (e) {
                out.push(checkRecord(id, 'unknown', `step ${s.id} verifies ${ref}: ${e.message}`));
                continue;
            }
            const doc = files.get(at);
            if (!doc) {
                out.push(checkRecord(id, 'unknown', `step ${s.id} verifies ${ref}: ${at} is no requirements file here, so nothing reads this step as evidence`));
                continue;
            }
            const req = fragment ? (doc.requirements ?? []).find(r => r.id === fragment) : null;
            if (!req) {
                out.push(checkRecord(id, 'unknown', fragment ? `step ${s.id} verifies ${ref}: ${at} has no requirement ${fragment}` : `step ${s.id} verifies ${ref}: the ref names no requirement (#<id>)`));
                continue;
            }
            const back = (Array.isArray(req.verifiedBy) ? req.verifiedBy : req.verifiedBy === undefined ? [] : [req.verifiedBy]).some(v => {
                if (typeof v !== 'string')
                    return false;
                const [vf, vfrag] = splitFragment(v);
                try {
                    return resolve(at, vf) === planAddress && (!vfrag || vfrag === s.id);
                }
                catch {
                    return false;
                }
            });
            out.push(checkRecord(id, back ? 'pass' : 'unknown', back
                ? `step ${s.id} verifies ${ref}, and the requirement names it in verifiedBy`
                : `step ${s.id} verifies ${ref}, but the requirement does not name this plan or step in verifiedBy: the trace does not read these runs as its evidence (add "${relativeRef(at, planAddress)}#${s.id}" there)`));
        }
    return out;
}

/**
 * A condition's result: its declared bounds against what the step that measures it read. A condition no step measured
 * is unknown: the plan said it matters, and nothing showed it held.
 */
export function conditionResult(c, stepResults) {
    const measured = stepResults.find(r => r.condition === c.id && r.status !== 'unknown');
    if (!measured)
        return { id: c.id, quantity: c.quantity, status: 'unknown', detail: `no step measured ${c.quantity}${c.id !== c.quantity ? ` (${c.id})` : ''}` };
    const j = judge({ read: c.quantity, min: c.min, max: c.max, equals: c.value, unit: c.unit }, { value: measured.value });
    return { id: c.id, quantity: c.quantity, status: j.status, value: measured.value, step: measured.step, detail: j.detail };
}

/** The unit's verdict over its step and condition results: pass only when every step and every condition passed. */
export function unitVerdict(stepResults, conditionResults = []) {
    const all = [...stepResults, ...conditionResults];
    const count = s => all.filter(r => r.status === s).length;
    const status = !stepResults.length ? 'unknown' : count('fail') ? 'fail' : count('unknown') ? 'unknown' : 'pass';
    return { status, passed: count('pass'), failed: count('fail'), unknown: count('unknown') };
}

/**
 * One run's results, folded from its `results` stream records: { unit, steps, conditions, fixtures, verdict } (the
 * verdict as recorded; null when the run ended before it, which a reader shows as interrupted, state unknown).
 */
export function resultsOf(records) {
    const ev = what => records.filter(r => r.kind === 'evidence' && r.what === what);
    return {
        unit: ev('test-unit')[0] ?? null,
        fixtures: ev('test-fixture'),
        steps: ev('test-step'),
        conditions: ev('test-condition'),
        verdict: ev('test-verdict').at(-1) ?? null,
    };
}

/**
 * A serial's history: every run of a test plan on it, oldest first, from `runs` ([{ address, run, records }]: each
 * run's folder address, run.json and its results records). Physical and simulated results never mix: each entry says
 * its run's reality, and `bySerial` keys them as `<reality>:<serial>`. → { [key]: [{ run, plan, reality, started,
 * ended?, unit, verdict, steps }] }.
 */
export function serialHistory(runs) {
    const out = {};
    for (const { address, run, records } of runs) {
        if (!run?.testplan || !run.reality)
            continue;
        const r = resultsOf(records);
        if (!r.unit?.serial)
            continue;
        const key = `${run.reality}:${r.unit.serial}`;
        (out[key] ??= []).push({
            run: address, plan: r.unit.plan, reality: run.reality, started: run.started, ...(run.ended ? { ended: run.ended } : {}),
            unit: { world: r.unit.world, uid: r.unit.uid, serial: r.unit.serial, ...(r.unit.revision ? { revision: r.unit.revision } : {}) },
            verdict: r.verdict ? r.verdict.status : run.ended ? 'unknown' : 'running',
            steps: r.steps.map(s => ({ step: s.step, status: s.status, ...(s.value !== undefined ? { value: s.value } : {}), ...(s.verifies ? { verifies: s.verifies } : {}) })),
        });
    }
    for (const list of Object.values(out))
        list.sort((a, b) => String(a.started).localeCompare(String(b.started)));
    return out;
}

/**
 * What the runs say of each requirement a step verifies (`ref` as the plan wrote it): the newest result for each serial
 * and reality. A simulated pass never verifies a requirement of a physical thing: each entry says its reality.
 * → { [ref]: [{ serial, reality, status, run, step, started }] }.
 */
export function requirementResults(history) {
    const out = {};
    for (const entries of Object.values(history)) {
        const newest = new Map();
        for (const e of entries)
            for (const s of e.steps)
                for (const ref of s.verifies ?? [])
                    newest.set(ref, { serial: e.unit.serial, reality: e.reality, status: s.status, run: e.run, step: s.step, started: e.started });
        for (const [ref, r] of newest)
            (out[ref] ??= []).push(r);
    }
    return out;
}
