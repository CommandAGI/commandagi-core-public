/**
 * Test plans on this host (docs/testplans.md): run a `.testplan.tsx` on one serial-numbered unit of a world, and read a
 * serial's history. What the MCP tools (`testplan_check`, `testplan_run`, `testplan_history`), the command line
 * (`commandagi testplan …`) and the page's `/testplans/*` routes share.
 *
 * A run of a plan is a recipe run of the unit's world (`control.begin`: run.json `testplan` names the plan), of the
 * reality the caller says: physical (its hardware, under the caller's grants) or simulation (its simulators). A unit
 * joins it only as the world's kind allows, so simulated and physical results never mix. Every command a step sends goes
 * through `control.send`: checked against the caller's grants and recorded with the principal before it is sent. Each
 * result is a record of the run's own `results` stream, which this host seals (docs/integrity.md): a signed record of
 * that serial. Nothing retries: a step whose command fails stops the plan, and every step after it is unknown.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readOntology } from './ontology.mjs';
import { channelsOf, parseRecords } from '../../domain/world/streams.js';
import { mergeStrands, strandOf } from '../../domain/world/sync.js';
import { resolveRef, nameOf, folderOf } from '../../domain/world/addresses.js';
import { TESTPLAN_RESULTS, ASSUMED_TIMEOUT_MS, testplanProblems, verifiesLinks, judge, conditionResult, unitVerdict, serialHistory, requirementResults, resultsOf } from '../../domain/world/testplans.js';
import { runCodeHeadless } from './code.mjs';
import { readMeta } from './strands.mjs';
import { runRecordReader } from './agent-writes.mjs';
import { codeFile } from '../../domain/world/catalogs.js';

const refuse = (message, status = 422, extra = {}) => Object.assign(Error(message), { status, ...extra });
const PLAN = codeFile('\\.testplan', 'i');
const REQUIREMENTS = codeFile('\\.req', 'i');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * `control` (./control.mjs), `files` (./catalog.mjs), `here` (./here.mjs). `wait(ms)` is the clock a step settles and
 * polls by (a test may pass its own). `readRunRecord` (./agent-writes.mjs `runRecordReader`) reads each run's run.json.
 */
export function createTestPlans({ control, files, here, wait = sleep, readRunRecord = runRecordReader() }) {
    const addressOf = ref => files.addressFor(ref, here.folder());
    async function planAt(ref) {
        const a = addressOf(ref);
        if (!PLAN.test(nameOf(a)))
            throw refuse(`${a} is not a test plan (<name>.testplan.tsx, .py or .rs)`, 400);
        const text = await readFile(here.pathOf(a), 'utf8').catch(() => null);
        if (text === null)
            throw refuse(`no file ${a}`, 404);
        try {
            return { address: a, doc: await readOntology(a, text, to => files.importText(a, to)) };
        }
        catch (e) {
            throw refuse(`${a}: ${e.message}`, 422);
        }
    }
    /** Each requirement a step verifies, read back: does it name the step (testplans.js verifiesLinks)? */
    async function verifiesChecks(plan) {
        const files = new Map();
        for (const s of plan.doc.steps ?? [])
            for (const ref of s.verifies ?? []) {
                let at;
                try {
                    at = resolveRef(plan.address, String(ref).split('#')[0]);
                }
                catch {
                    continue;
                }
                if (files.has(at))
                    continue;
                const text = REQUIREMENTS.test(nameOf(at)) ? await Promise.resolve().then(() => readFile(here.pathOf(at), 'utf8')).catch(() => null) : null;
                const out = text?.trim() ? await runCodeHeadless({ path: nameOf(at), source: text }).catch(() => null) : null;
                files.set(at, out?.document?.format === 'requirements' ? out.document.document : null);
            }
        return verifiesLinks(plan.doc, plan.address, { resolve: resolveRef, files });
    }
    /** The plan, the world, the unit under test, its channels and each fixture's unit, read now, and what the plan lacks. */
    async function prepare({ plan: planRef, world: worldRef, unit: uid }) {
        const plan = await planAt(planRef);
        const world = await files.world(addressOf(worldRef));
        const unit = world.units.find(u => u.uid === uid);
        if (!unit)
            throw refuse(`world ${world.address} has no unit ${uid}`, 404);
        const channelsOfUnit = async u => channelsOf(await files.device(u.deviceAddress, u.inputs), u);
        const channels = await channelsOfUnit(unit);
        const fixtures = {};
        for (const f of plan.doc.fixtures ?? [])
            if (f.unit !== undefined) {
                const fu = world.units.find(u => u.uid === f.unit);
                fixtures[f.id] = fu ? { unit: fu, channels: await channelsOfUnit(fu) } : null;
            }
        const planDevice = plan.doc.device ? resolveRef(plan.address, plan.doc.device) : null;
        const checks = [...testplanProblems(plan.doc, { unit, channels, fixtures, planDevice }), ...await verifiesChecks(plan)];
        return { plan, world, unit, channels, fixtures, checks };
    }
    return {
        /**
         * What each step says it verifies, read back (a plan alone: no world, no unit): { plan, checks }, one
         * `verifies:<step>:<ref>` record each. The test plan view shows them beside the steps.
         */
        async claims({ plan: planRef }) {
            const plan = await planAt(planRef);
            return { plan: plan.address, checks: await verifiesChecks(plan) };
        },
        /** What the plan lacks before it can run on the unit, without running it: { status, checks }. */
        async check(args) {
            const { plan, world, unit, checks } = await prepare(args);
            return { plan: plan.address, world: world.address, unit: unit.uid, status: checks.some(c => c.status === 'fail') ? 'fail' : 'pass', checks };
        },
        /**
         * Run the plan on the unit, as `who`, in a run of the world of `reality`. → { run, plan, unit, serial, reality,
         * verdict, steps, conditions }. Refused before anything is recorded when the plan cannot run as written.
         */
        async run(who, { plan: planRef, world: worldRef, unit: uid, reality }) {
            const p = await prepare({ plan: planRef, world: worldRef, unit: uid });
            const failed = p.checks.filter(c => c.status === 'fail');
            if (failed.length)
                throw refuse(`${p.plan.address} cannot run on ${uid} as written: ${failed.map(c => c.detail).join('; ')}`, 422, { checks: p.checks });
            const { plan, world, unit } = p, doc = plan.doc;
            const begun = await control.begin(who, { world: world.address, reality, title: `${doc.title ?? nameOf(plan.address)} on ${unit.uid}${unit.serial ? ` (${unit.serial})` : ''}`, testplan: plan.address });
            const held = control.heldAt(begun.run), out = await held.writer.open(null, TESTPLAN_RESULTS);
            const record = async r => { out.append({ src: 'operator', kind: 'evidence', ...r }); await out.flush(); };
            const sessions = new Map();
            const steps = [];
            let stopped = null;
            try {
                await record({ what: 'test-unit', plan: plan.address, world: world.address, uid: unit.uid, ...(unit.serial ? { serial: unit.serial } : {}), ...(unit.revision ? { revision: unit.revision } : {}), device: unit.deviceAddress, reality: begun.reality, by: who.principal ?? who });
                for (const f of doc.fixtures ?? [])
                    await record({ what: 'test-fixture', id: f.id, type: f.kind, ...(f.unit ? { unit: f.unit, channel: f.channel } : {}), status: f.unit ? 'named' : 'declared', detail: f.unit ? `instrument ${f.unit}${f.channel ? `.${f.channel}` : ''}` : `declared (${f.kind}): nothing reads whether it is in place` });
                const sessionFor = async (target, channel) => {
                    const key = `${target}.${channel}`;
                    if (!sessions.has(key))
                        sessions.set(key, (await control.open(who, { world: world.address, unit: target, channel, reality: begun.reality })).session);
                    return sessions.get(key);
                };
                for (const s of doc.steps ?? []) {
                    const f = s.fixture ? (doc.fixtures ?? []).find(x => x.id === s.fixture) : null;
                    const target = f ? f.unit : unit.uid, channel = f ? f.channel : s.channel;
                    // A reading with no timeoutMs waits what the runner assumes, and the record says it was assumed.
                    const base = { what: 'test-step', step: s.id, ...(s.read ? { read: s.read, timeoutMs: s.timeoutMs ?? ASSUMED_TIMEOUT_MS, ...(s.timeoutMs === undefined ? { timeoutMsAssumed: true } : {}) } : {}), ...pick(s, ['min', 'max', 'equals', 'unit', 'condition', 'verifies']), stream: `${target}.${channel}` };
                    if (stopped) {
                        const r = { ...base, status: 'unknown', detail: `not run: ${stopped}` };
                        steps.push(r);
                        await record(r);
                        continue;
                    }
                    let session;
                    try {
                        session = await sessionFor(target, channel);
                    }
                    catch (e) {
                        stopped = `${target}.${channel} did not open (${e.message}); the steps after it did not run`;
                        const r = { ...base, status: 'unknown', detail: stopped };
                        steps.push(r);
                        await record(r);
                        continue;
                    }
                    const after = (await control.read(who, { session, after: 0, limit: 1 })).records?.at(-1)?.seq ?? 0;
                    if (s.command !== undefined)
                        try {
                            // A safing command whose link failed answers unknown; it does not throw.
                            const answered = await control.send(who, { session, record: s.command });
                            if (answered?.sent === 'unknown')
                                throw Error(answered.error);
                        }
                        catch (e) {
                            // What the device did is unknown; nothing retries it, and no later step runs on that state.
                            stopped = `step ${s.id}'s command was not carried out as asked (${e.message}); the device's state is unknown`;
                            const r = { ...base, command: s.command, status: 'unknown', detail: stopped };
                            steps.push(r);
                            await record(r);
                            continue;
                        }
                    if (s.settleMs)
                        await wait(s.settleMs);
                    let reading = null, from = null;
                    if (s.read) {
                        const limit = s.timeoutMs ?? ASSUMED_TIMEOUT_MS;
                        // With no command, nothing has to arrive: the newest state the channel has now is the reading.
                        const since = s.command === undefined ? Math.max(0, after - 1) : after;
                        const end = Date.now() + limit;
                        for (;;) {
                            const r = await control.read(who, { session, after: since, limit: 1000 });
                            const st = [...(r.records ?? [])].reverse().find(x => x.kind === 'state' && x.values && x.values[s.read] !== undefined);
                            if (st) {
                                reading = { value: st.values[s.read] };
                                from = st.seq;
                                break;
                            }
                            if (Date.now() >= end) {
                                reading = { missing: `${target}.${channel} reported no ${s.read} within ${limit} ms${s.timeoutMs === undefined ? ' (assumed: the step states no timeoutMs)' : ''}` };
                                break;
                            }
                            await wait(Math.min(50, Math.max(1, end - Date.now())));
                        }
                    }
                    const j = judge(s, reading);
                    const r = { ...base, ...(s.command !== undefined ? { command: s.command } : {}), status: j.status, ...(j.value !== undefined ? { value: j.value } : {}), ...(from ? { readingSeq: from } : {}), detail: j.detail };
                    steps.push(r);
                    await record(r);
                }
                const conditions = (doc.conditions ?? []).map(c => conditionResult(c, steps));
                for (const c of conditions)
                    await record({ what: 'test-condition', ...c });
                const verdict = unitVerdict(steps, conditions);
                await record({ what: 'test-verdict', ...verdict, ...(stopped ? { stopped } : {}) });
                held.writer.run = { ...held.writer.run, result: { summary: `${verdict.status}: ${verdict.passed} passed, ${verdict.failed} failed, ${verdict.unknown} unknown`, status: stopped ? 'error' : 'ok', t: new Date().toISOString() } };
                return { run: begun.run, plan: plan.address, world: world.address, unit: unit.uid, serial: unit.serial, reality: begun.reality, verdict, steps, conditions };
            }
            finally {
                for (const session of sessions.values())
                    await control.close(who, { session }).catch(() => { });
                await control.closeRun(who, { run: begun.run }).catch(() => { });
            }
        },
        /**
         * The history of results in a folder and below it (`folder`: an address; default the call's), by serial: every
         * run that carried out a test plan, with its verdict and steps; physical and simulated apart. `serial` narrows it.
         * A run an agent's process made is no result: it is named in `unrecorded` with why (./agent-writes.mjs).
         * → { history: { '<reality>:<serial>': [...] }, requirements, unrecorded?: [{ run, why }] }.
         */
        async history({ folder, serial } = {}) {
            const root = folder ? addressOf(folder) : here.need();
            const runs = [], unrecorded = [];
            for (const runDir of await runFolders(here.pathOf(root))) {
                const run = await readRunRecord(path.join(runDir, 'run.json')).then(JSON.parse).catch(e => { if (e.code === 'unrecorded') unrecorded.push({ run: here.addressOf(runDir), why: e.reason }); return null; });
                if (!run?.testplan)
                    continue;
                const records = await resultsRecords(runDir);
                runs.push({ address: here.addressOf(runDir), run, records });
            }
            let history = serialHistory(runs);
            if (serial)
                history = Object.fromEntries(Object.entries(history).filter(([k]) => k.slice(k.indexOf(':') + 1) === serial));
            return { folder: root, history, requirements: requirementResults(history), ...(unrecorded.length ? { unrecorded } : {}) };
        },
        /** One run's results (`run`: its folder), folded: { unit, fixtures, steps, conditions, verdict }. */
        async results({ run: runRef }) {
            const a = addressOf(runRef), dir = here.pathOf(nameOf(a) === 'run.json' ? folderOf(a) : a);
            await readRunRecord(path.join(dir, 'run.json')).catch(e => { throw e.code === 'unrecorded' ? refuse(`${a}: ${e.reason}`, 409) : e; });
            return resultsOf(await resultsRecords(dir));
        },
    };
}

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

/** Every `runs/<id>` folder under `dir` (hidden folders and node_modules left out), at most 12 levels down. */
async function runFolders(dir, depth = 0) {
    const out = [];
    if (depth > 12)
        return out;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules')
            continue;
        const sub = path.join(dir, e.name);
        if (e.name === 'runs') {
            for (const r of await readdir(sub, { withFileTypes: true }).catch(() => []))
                if (r.isDirectory())
                    out.push(path.join(sub, r.name));
        }
        else
            out.push(...await runFolders(sub, depth + 1));
    }
    return out;
}

/** The records of a run's `results` stream: every replica's strand, merged into the one order. */
async function resultsRecords(runDir) {
    const strands = [];
    for (const e of await readdir(path.join(runDir, 'streams'), { withFileTypes: true }).catch(() => [])) {
        if (!e.isDirectory() || strandOf(e.name)?.stream !== TESTPLAN_RESULTS.id)
            continue;
        const meta = await readMeta(path.join(runDir, 'streams', e.name, 'stream.json'));
        const { records, erased } = parseRecords(await readFile(path.join(runDir, 'streams', e.name, 'records.jsonl'), 'utf8').catch(() => ''));
        strands.push({ dir: e.name, meta, records, erased });
    }
    return mergeStrands(strands).flatMap(s => s.records);
}
