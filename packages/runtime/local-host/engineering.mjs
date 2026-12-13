/**
 * THE ENGINEERING JOB (docs/maker.md § the engineering job; docs/next/serverless.md § B). One implementation, two
 * edges (./engineering-edge.mjs): on a computer (the computer's edge, as its tests run it) and in the
 * engineering worker's `EngineeringJob` Workflow, which runs this same `runJob` with the Workflow's edge. It reads the
 * job's input at the job's door with the job's token, runs the steps in the job's folder, reports each change to the
 * door, sends its files at the end, and ends:
 *
 *   electronics   the electronics engineer (./electronics-agent.mjs): the circuit, the board, KiCad, the fabrication set
 *   wiring        instead of a board, for a design of modules (./wiring.mjs): the dev board's pin map, the cables
 *   mechanical    the designer harness's body around its board: the mechanical engineer (./mech-agent.mjs `mechanicalJobStep`)
 *   body          a design of modules: a catalogue pattern sized to them, exported by our 3D kernel (./mechanical.mjs)
 *   enclosure     a custom board's body: the mechanical engineer (./mech-agent.mjs `mechanicalJobStep`)
 *   firmware      the firmware engineer (./firmware-agent.mjs): MicroPython against the board's or the wiring's pin map
 *   verdict       every step's verdict together
 *
 * Which steps run is the job's `plan`, which the API sends and this checks again (`planOf`): the designer harness's
 * [electronics, mechanical, firmware]; a modular design's [wiring, body, firmware] with its parts as `modular`, or
 * [electronics, enclosure, firmware] past the PCB gate (docs/mech-engineer.md § the modular body).
 *
 * Who decides the order: with `input.lead`, the lead agent (`leadJob`: a model with the plan's steps as its tools,
 * which reads each subagent's result and decides what runs next, recorded in engineering.json's `lead`); without
 * it, the plan's order, once, and once more from the board when a later step finds a fault only the board can fix.
 * Each step is a subagent (./engineering-agents.mjs) the edge runs: in this process, or a child Workflow.
 *
 * Each step's agent is a model with tools (./model-agent.mjs), on the platform's model accounts through the job's door
 * (`jobChat`); a part the price book lacks is priced through the door too (`/quotes`). The job holds no credential but
 * the job's token. The token is in memory only: a task that stops loses it, and the API marks a job whose reports
 * stopped as unknown, never started again.
 */
import path from 'node:path';
import { zipFilesCompressed } from '../../domain/world/zip.js';
import { jobChat } from './model-agent.mjs';
import { runAgent } from '../../domain/world/agent-loop.js';

/** A computer's modules, named by variables so the Workflow's bundle leaves them out: it never runs them. */
const COMPUTER_EDGE = './engineering-edge.mjs', MECH_AGENT = './mech-agent.mjs';

export const STEPS = ['electronics', 'mechanical', 'firmware', 'verdict'];
/** The plans a job may run: a pin map first (a board or the wiring), the body that goes with it, the firmware last. */
const BODY_OF = { electronics: ['mechanical', 'enclosure'], wiring: ['body'] };
/**
 * Each model step's limits: dollars of model calls, turns, and minutes on the clock. A step that has not passed when
 * one is reached ends failed, naming the limit; the job's own limit at the door (MODEL_USD_MAX) still holds. The
 * minutes are about one and a half times the longest passing step measured (the desk fan's body: 162 min, 2026-11-11).
 * The lead's: its own turns only (each subagent's step has its limit); Sonnet at low effort. The board's: on dev
 * (ej_85f1da9b3b714f9e9768, 2026-11-13) a custom board passed in 94 turns for $12.10, about 40 of them reading again
 * what the conversation had dropped (docs/verification.md); `boardFix` is the board's second round, a change request
 * from a later step against a board that passed.
 */
export const STEP_LIMITS = { electronics: { usd: 10, turns: 70, minutes: 90 }, boardFix: { usd: 4, turns: 30, minutes: 45 }, mechanical: { usd: 25, turns: 80, minutes: 240 }, firmware: { usd: 10, minutes: 30 }, lead: { usd: 2, turns: 12 } };
/** A job's plan, as the API sent it, checked again (maker-process.ts `cleanPlan` is the same rule). */
export function planOf(plan) {
    const shape = `a job's plan is [electronics, mechanical | enclosure, firmware] or [wiring, body, firmware] (${JSON.stringify(plan)})`;
    if (!Array.isArray(plan) || !plan.length || !BODY_OF[plan[0]])
        throw Error(shape);
    const rest = plan.slice(1).filter(s => s !== 'firmware');
    if (rest.length > 1 || rest.some(s => !BODY_OF[plan[0]].includes(s)) || new Set(plan).size !== plan.length || (plan.includes('firmware') && plan.at(-1) !== 'firmware'))
        throw Error(shape);
    return [...plan];
}
const BEAT_MS = 60_000;
/** What leaves the job's folder for the creation's Drive folder: everything a step wrote but caches and run folders. */
const KEEP_OUT = new Set(['runs', 'node_modules', '__pycache__']);
const MAX_FILE = 60 << 20;

/**
 * The mechanical step: the mechanical engineer (docs/mech-engineer.md) writes `<Stem>.3d.tsx` and its parts around the
 * board in `folder`, and answers `{ verdict, design, record, summary }`. A design that passes is named on the creation.
 */
export async function mechanicalStep(args) {
    const { mechanicalJobStep } = await import(MECH_AGENT);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(args.folder, { recursive: true });
    return mechanicalJobStep(args);
}

/** The type a job's file is sent as: what its name says, bytes for anything else (a STEP, a GLB, Gerbers). */
export function typeOfFile(name) {
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    return { json: 'application/json', csv: 'text/csv', png: 'image/png', svg: 'image/svg+xml', py: 'text/x-python', tsx: 'text/plain', ts: 'text/plain', zip: 'application/zip', glb: 'model/gltf-binary', stl: 'model/stl', '3mf': 'model/3mf', step: 'model/step' }[ext] ?? 'application/octet-stream';
}

/** Every file a step wrote, by its path in the job's folder. */
async function filesOf(fs, dir) {
    const out = [];
    for (const f of await fs.list(dir)) {
        const names = f.split('/');
        if (names.some(n => KEEP_OUT.has(n) || n.startsWith('.')) || f === 'job.json' || f.endsWith('.tmp'))
            continue;
        if ((await fs.size(path.join(dir, f))) <= MAX_FILE)
            out.push(f);
    }
    return out;
}

/**
 * ONE JOB, TO ITS END. `door`: the job's address at the maker API (`…/maker/engineering/<job>`); `token`: its bearer;
 * `root`: the folder it runs in; `place`: where this runs, as the steps record it; `edge`: where it runs (this computer
 * when none is given). `steps` and `chat` stand in for a step or the model in a test. → the job as it ended.
 */
export async function runJob({ door, token, root, place = null, steps = {}, chat = null, fetchImpl = fetch, log = () => { }, now = null, beatMs = BEAT_MS, retryMs = 30_000, control = {}, edge = null }) {
    edge ??= (await import(COMPUTER_EDGE)).computerEdge({ root });
    place ??= edge.where === 'computer' ? `task:${(await import('node:os')).default.hostname()}` : edge.where;
    now ??= edge.now;
    const fs = edge.folder;
    door = door.replace(/\/$/, '');
    const auth = { authorization: `Bearer ${token}` };
    const { input: a, modelUsdMax = 60 } = await edge.step('input', async () => {
        const got = await fetchImpl(`${door}/input`, { headers: auth });
        if (!got.ok)
            throw Error(`the job's door did not give its input: HTTP ${got.status} ${(await got.text().catch(() => '')).slice(0, 300)}`);
        return got.json();
    });
    const plan = planOf(a.plan);
    if (!a.proposal || !Array.isArray(a.proposal.parts))
        throw Error('an engineering job carries the proposal (its parts)');
    if ((plan.includes('wiring') || plan.includes('body')) && (!a.modular || !Array.isArray(a.modular.modules)))
        throw Error('a job that wires and sizes modules carries them (`modular.modules`)');
    const stem = String(a.stem ?? 'Board').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'Board';
    const dir = path.join(root, a.job), board = path.join(dir, 'electronics'), wired = path.join(dir, 'wiring');
    await fs.write(path.join(dir, 'proposal.json'), JSON.stringify(a.proposal, null, 2) + '\n');
    if (a.modular)
        await fs.write(path.join(dir, 'modular.json'), JSON.stringify(a.modular, null, 2) + '\n');
    const talk = chat ?? jobChat({ door, token, fetchImpl });
    const quote = async needs => {
        const r = await fetchImpl(`${door}/quotes`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ needs }) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Error(`the job's door answered the quotes ${r.status}: ${b.detail ?? b.error ?? ''}`);
        return b;
    };
    // A step stood in for by a test runs here; every other step is the subagent the edge runs (in this process, or a
    // child Workflow). A subagent gets the door and the token, and here also the functions it would make from them.
    const run = (name, args) => steps[name]
        ? steps[name]({ ...args, chat: talk, quote, say })
        : edge.agent(name, { ...args, door, token, chat: talk, quote, say }, { say, report: () => report() });
    // Who runs a step: the model the platform runs it on (the input names each step's), for the platform's program
    // (data/maker-engineering.ts JOB_PRINCIPAL).
    const byOf = name => { const m = a.models?.[name] ?? a.model; return m ? `model:${m} (program:maker-engineering)` : 'program:maker-engineering'; };
    const by = 'program:maker-engineering';
    const job = { id: a.job, creation: a.creation ?? null, revision: a.revision ?? null, place, by, state: 'running', plan, steps: [...plan, 'verdict'].map(name => ({ name, state: 'queued' })), progress: [], startedAt: now(), updatedAt: now() };
    const lead = a.lead ? { model: a.models?.lead ?? null, decisions: [], usd: 0 } : null;
    const view = () => ({ id: job.id, state: job.state, verdict: job.verdict ?? null, place, by, steps: job.steps, progress: job.progress.slice(-40), startedAt: job.startedAt, updatedAt: job.updatedAt, endedAt: job.endedAt ?? null, ...(lead ? { lead: { decisions: lead.decisions.slice(-20), usd: lead.usd } } : {}), ...(job.error ? { error: job.error } : {}) });
    /** One report to the API: the job as it is now. A failed report is said, not retried: the next one carries it. */
    const report = (extra = {}) => edge.step('report', async () => {
        try {
            const r = await fetchImpl(door, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ job: view(), ...extra }) });
            if (!r.ok)
                log(`[engineering] ${job.id}: the API answered the report ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`);
            return r.ok;
        }
        catch (e) {
            log(`[engineering] ${job.id}: the report did not reach the API (${e.message})`);
            return false;
        }
    });
    const change = async fn => { fn(); job.updatedAt = now(); await report(); };
    function say(line) {
        log(`[engineering] ${line}`);
        job.progress.push({ at: now(), line: String(line).slice(0, 400) });
        if (job.progress.length > 400)
            job.progress.splice(0, job.progress.length - 400);
    }
    const step = name => job.steps.find(x => x.name === name);
    const begin = name => change(() => Object.assign(step(name), { state: 'running', startedAt: now(), by: byOf(name), place }));
    const end = (name, patch) => change(() => Object.assign(step(name), { endedAt: now(), ...patch }));
    // A process reports once a minute while a step runs; a Workflow reports at each change, and the API reads its
    // instance's own status for whether it still runs.
    const beat = edge.where === 'computer' && beatMs ? setInterval(() => void report(), beatMs) : null;
    // Each step's share of the job's model limit: what is left of it, as the door counts it.
    let spent = 0;
    const left = () => Math.max(1, modelUsdMax - spent);
    // The rows this job adds to the studio's price book for its creation (docs/maker.md § the price book an engineering
    // job writes); the API files them in the studio's Drive.
    const priceRows = path.join(dir, 'price-book', 'parts.csv');
    let pins = null, boardPart = null;

    const limits = l => ({ capUsd: Math.min(left(), l.usd), turns: l.turns, minutes: l.minutes });
    /** The board: the electronics engineer, with the faults a later step sent back. → its verdict. */
    async function electronics(boardFix = null) {
        await begin('electronics');
        const e = await run('electronics', { proposal: a.proposal, envelope: a.envelope ?? null, folder: board, stem, rounds: a.rounds ?? 4, finishOptions: { budgetMinutes: 4 }, ...limits(boardFix ? STEP_LIMITS.boardFix : STEP_LIMITS.electronics), ...(boardFix ? { findings: boardFix } : {}) });
        spent += e.usd ?? 0;
        const er = e.result ?? null;
        await end('electronics', { state: e.error && !er ? 'failed' : 'done', verdict: er?.verdict ?? 'fail', round: e.round ?? e.rounds ?? null, usd: e.usd ?? null, error: e.error ?? null, summary: er ? electronicsSummary(er) : null });
        if (er?.verdict !== 'pass')
            return { verdict: er?.verdict ?? 'fail', errors: er ? electronicsSummary(er).errors.slice(0, 20) : [e.error ?? 'no board'] };
        pins = board;
        // The board's row of the price book, from its own record (./price-rows.mjs): the creation's builds are
        // priced with it, and the mechanical engineer's price gate reads it.
        const row = await edge.host('price.boardRow', { result: er, creation: a.creation ?? null, name: `${stem} board, assembled`, board: `electronics/${er.stem ?? stem}.pcb.tsx`, by: `program: the engineering job ${job.id} at ${place} (price-rows.mjs boardRow)`, priceRows });
        if (row.refused)
            say(`the board has no price row: ${row.refused}`);
        else
            boardPart = row;
        return { verdict: 'pass' };
    }

    /** The wiring of the modules onto the dev board. → its verdict. */
    async function wiring() {
        await begin('wiring');
        const w = await run('wiring', { modular: a.modular, folder: wired, stem, proposal: a.proposal });
        await end('wiring', { state: w.state ?? (w.error ? 'failed' : 'done'), verdict: w.verdict ?? null, why: w.why ?? null, error: w.error ?? null, summary: w.summary ?? null, by: 'program:wiring' });
        if (w.verdict === 'pass')
            pins = wired;
        return { verdict: w.verdict ?? 'fail', why: w.why ?? w.error ?? null };
    }

    /** The body: the plan names which of the three makes it. → its verdict, and the faults only the board can fix. */
    async function body() {
        const made = plan.find(x => x === 'mechanical' || x === 'body' || x === 'enclosure');
        await begin(made);
        const folder = path.join(dir, 'mechanical');
        // A body that cannot be made is that step's failure, never the firmware's: the pin map's firmware is still written.
        const m = await (made === 'body'
            ? run('body', { modular: a.modular, folder, stem, proposal: a.proposal })
            : run(made, { proposal: a.proposal, board, folder, stem, boardPart, priceRows, cap: Math.min(left(), STEP_LIMITS.mechanical.usd), maxTurns: STEP_LIMITS.mechanical.turns, minutes: STEP_LIMITS.mechanical.minutes }))
            .catch(e => ({ state: 'failed', error: e.message }));
        spent += m.usd ?? 0;
        await end(made, { state: m.state ?? (m.error ? 'failed' : 'done'), verdict: m.verdict ?? null, why: m.why ?? null, error: m.error ?? null, design: m.design ? `mechanical/${m.design}` : null, summary: m.summary ?? null, ...(m.styling ? { styling: m.styling } : {}), ...(m.boardFindings ? { boardFindings: m.boardFindings } : {}) });
        return { verdict: m.verdict ?? (m.state === 'not_available' ? 'not_available' : 'fail'), why: m.why ?? m.error ?? null, boardFindings: m.boardFindings?.length ? m.boardFindings : null };
    }

    /** The firmware, against the pin map, whatever the body's step said. → its verdict, and faults the board must fix. */
    async function firmware() {
        await begin('firmware');
        const f = await run('firmware', { folder: pins, rounds: a.rounds ?? 4, capUsd: Math.min(left(), STEP_LIMITS.firmware.usd), minutes: STEP_LIMITS.firmware.minutes });
        spent += f.usd ?? 0;
        const fr = f.result ?? null;
        if (fr?.verdict === 'pass') {
            const fw = path.join(pins, 'firmware');
            const names = (await filesOf(fs, fw)).filter(n => n.endsWith('.py'));
            const zip = await zipFilesCompressed(Object.fromEntries(await Promise.all(names.map(async n => [n, await fs.readBytes(path.join(fw, n))]))));
            await fs.write(path.join(dir, 'firmware.zip'), zip);
        }
        // A gate whose tool is not installed has no verdict: the step is not_available, named by the tool and its install command.
        const missing = fr?.verdict === 'not_available' ? fr.findings.filter(x => x.severity === 'unavailable').map(x => x.message).join('; ') : null;
        await end('firmware', { state: f.error && !fr ? 'failed' : missing ? 'not_available' : 'done', verdict: missing ? null : fr?.verdict ?? 'fail', why: missing, round: f.round ?? f.rounds ?? null, usd: f.usd ?? null, error: f.error ?? null, summary: fr ? { target: fr.target, files: fr.files, pins: fr.pins, verdicts: fr.verdicts, errors: fr.findings.filter(x => x.severity === 'error').map(x => `${x.check}: ${x.message}`) } : null });
        // A wake source on a pin the chip cannot wake on is the board's to move (firmware-writer.js wakeFindings).
        const boards = (fr?.findings ?? []).filter(x => x.board && x.severity === 'error');
        return { verdict: missing ? 'not_available' : fr?.verdict ?? 'fail', why: missing ?? f.error ?? null, boardFindings: fr?.verdict !== 'pass' && boards.length ? boards.map(x => ({ finding: x.message, evidence: `electronics/firmware: ${x.rule}`, fixes: 'board' })) : null };
    }

    const pinMap = boardFix => (plan[0] === 'electronics' ? electronics(boardFix) : wiring());
    const hasBody = plan.some(x => x === 'mechanical' || x === 'body' || x === 'enclosure');

    /**
     * The plan's order, once; and once more from the board when a fault only the board can fix is found later (the
     * body's review says so, or the firmware's wake check finds a wake source on a pin the chip cannot wake on): the
     * board's step runs again with those findings, then the body and the firmware against the new board. Once, so a job
     * ends.
     */
    async function inOrder() {
        let boardFix = null;
        for (let pass = 1; pass <= 2; pass++) {
            const back = await onePass(boardFix);
            if (!back || pass === 2 || !plan.includes('electronics'))
                return;
            boardFix = back;
            say(`${back.length} fault(s) only the board can fix go back to the board: ${back.map(f => f.finding ?? f.message).join(' | ').slice(0, 300)}`);
        }
    }
    /** One pass of the plan. → the faults only the board can fix that a later step found, or null. */
    async function onePass(boardFix) {
        if ((await pinMap(boardFix)).verdict !== 'pass')
            return null;
        if (hasBody) {
            const m = await body();
            if (m.boardFindings)
                return m.boardFindings;
        }
        if (plan.includes('firmware') && pins)
            return (await firmware()).boardFindings;
        return null;
    }

    /**
     * THE LEAD AGENT (docs/next/serverless.md § B, item 2): a model whose tools are the plan's steps. It reads each
     * subagent's result and decides what runs next; it edits no file. The tools hold the order's rules (a body and the
     * firmware need a pin map; the pin map's step runs at most twice, the second time with the faults only the board
     * can fix); every call is one of `lead.decisions`.
     */
    async function leadJob() {
        const runs = {};
        const once = (name, fn, max = 1) => async args => {
            if ((runs[name] = (runs[name] ?? 0) + 1) > max)
                return { refused: `${name} has run ${max} time(s): the job's rule` };
            const out = await fn(args ?? {});
            lead.decisions.push({ at: now(), tool: name, note: String(args?.why ?? '').slice(0, 300), verdict: out.verdict ?? null });
            return out;
        };
        const tools = {
            [LEAD_TOOL[plan[0]]]: { description: plan[0] === 'electronics' ? 'The custom board: the electronics engineer designs the circuit, the board is laid out and KiCad referees it. With findings, it fixes the faults a later step said only the board can fix.' : 'The wiring of the modules onto the dev board, by rule (no model): the pin map the body and the firmware are made against.', parameters: { type: 'object', properties: { why: { type: 'string' }, findings: { type: 'array', items: { type: 'object' }, description: 'the faults only the board can fix, as a later step gave them' } }, required: ['why'] }, run: once(LEAD_TOOL[plan[0]], x => pinMap(Array.isArray(x.findings) && x.findings.length ? x.findings : null), plan[0] === 'electronics' ? 2 : 1) },
            ...(hasBody ? { body: { description: 'The body around the pin map\'s parts (needs a passed pin map).', parameters: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] }, run: once('body', () => (pins ? body() : { refused: 'the pin map has not passed' }), 2) } } : {}),
            ...(plan.includes('firmware') ? { firmware: { description: 'The firmware against the pin map (needs a passed pin map).', parameters: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] }, run: once('firmware', () => (pins ? firmware() : { refused: 'the pin map has not passed' }), 2) } } : {}),
        };
        const task = `The job: ${a.proposal.title ?? a.proposal.name ?? stem}. Its plan is [${plan.join(', ')}]. Run each of the plan's steps by its tool, in the plan's order, each once: ${LEAD_TOOL[plan[0]]} first (the pin map), then ${hasBody ? 'body, then ' : ''}firmware. A step that fails does not stop the others that do not need it: the firmware is written whenever the pin map passed. When a later step answers boardFindings (faults only the board can fix), call ${LEAD_TOOL[plan[0]]} again with those findings, then the steps after it again. Answer with no tool call when the plan is done or nothing more can pass; your words are not the verdict (each step's own gates are).`;
        const turn = await runAgent({ chat: talk, system: LEAD_SYSTEM, task, tools, step: 'lead', maxTurns: STEP_LIMITS.lead.turns, capUsd: STEP_LIMITS.lead.usd, maxTokens: 4000, log: say, edge, stepTools: false });
        lead.usd = turn.usd;
        spent += turn.usd;
        lead.stopped = turn.stopped;
    }

    // The job's end, once: its verdict, its record, every file it wrote, the last report. A cancel (the task's SIGTERM,
    // `control.cancel`) ends it here too, with the files written so far.
    let finishing = null, cancelled = false;
    const finishUp = () => (finishing ??= (async () => {
        const v = cancelled ? 'cancelled' : jobVerdict(job.steps);
        // The lead's decisions ride the verdict's record: what the API keeps of a step is what a page reads.
        await change(() => Object.assign(step('verdict'), { state: 'done', verdict: v, endedAt: now(), by: 'program:engineering', place, ...(lead ? { lead: { decisions: lead.decisions.slice(-20), usd: lead.usd, stopped: lead.stopped ?? null } } : {}) }));
        await fs.write(path.join(dir, 'engineering.json'), JSON.stringify({ job: job.id, creation: job.creation, revision: job.revision, verdict: v, place, steps: job.steps, ...(lead ? { lead } : {}), at: new Date(now()).toISOString() }, null, 2) + '\n');
        const files = await filesOf(fs, dir);
        const sent = await edge.step('send files', () => sendFiles({ fs, dir, files, door, auth, fetchImpl, retryMs }));
        Object.assign(job, { state: cancelled ? 'cancelled' : sent.failed.length ? 'failed' : 'done', verdict: v, endedAt: now(), ...(sent.failed.length ? { error: `${sent.failed.length} of ${files.length} files did not reach the API: ${sent.failed.slice(0, 5).join('; ')}` } : {}) });
        for (const line of sent.lines)
            say(line);
        if (beat)
            clearInterval(beat);
        await report({ final: true, files });
    })());
    control.cancel = async () => {
        cancelled = true;
        say('the job was cancelled: the files written so far are sent');
        for (const s of job.steps)
            if (s.state === 'running' || s.state === 'queued')
                Object.assign(s, { state: 'cancelled', endedAt: now() });
        await finishUp();
    };
    await report();
    say(`started at ${place} (${a.creation ?? 'no creation'})${lead ? ', with the lead agent' : ''}`);
    try {
        await (lead ? leadJob() : inOrder());
    }
    catch (e) {
        const s = job.steps.find(x => x.state === 'running');
        say(`${s?.name ?? 'the job'}: ${e.message}`);
        if (s)
            Object.assign(s, { state: 'failed', verdict: 'fail', error: e.message, endedAt: now() });
    }
    await finishUp();
    return view();
}

/** The lead's standing instructions. */
/** The lead's tool for the plan's pin map: a custom board is a tool call the lead makes (docs/next/serverless.md § B). */
const LEAD_TOOL = { electronics: 'custom_board', wiring: 'wiring' };
const LEAD_SYSTEM = 'You are the lead engineer of a product\'s engineering job. You run the job\'s steps through your tools, each a subagent with its own gates, and decide from their answers what runs next. You never write a file. Keep each tool call\'s why to one sentence.';

/**
 * Each file to the door, as what it is, bytes (the door keeps it by its name's type); a refused or broken send is asked
 * once more, half a minute later, then named in the job's error. → { failed, lines }.
 */
async function sendFiles({ fs, dir, files, door, auth, fetchImpl, retryMs }) {
    const failed = [], lines = [];
    let sent = 0;
    const send = async f => {
        const body = await fs.readBytes(path.join(dir, f));
        const r = await fetchImpl(`${door}/files/${f.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { ...auth, 'content-type': typeOfFile(f), 'content-length': String(body.length) }, body });
        if (!r.ok)
            throw Error(`HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 160)}`);
    };
    for (const f of files) {
        try {
            await send(f).catch(async e => { lines.push(`${f}: ${e.message}; sent again in 30 s`); await new Promise(res => setTimeout(res, retryMs)); return send(f); });
            sent++;
        }
        catch (e) {
            failed.push(`${f}: ${e.message}`);
        }
    }
    lines.push(`${sent} of ${files.length} files sent`);
    return { failed, lines };
}

/** Each step's outcome → the job's verdict: pass only when every step ran and passed. */
export function jobVerdict(steps) {
    const by = Object.fromEntries(steps.map(s => [s.name, s]));
    const ran = steps.filter(s => s.name !== 'verdict').map(s => by[s.name]);
    if (ran.some(s => s?.state === 'failed' || s?.verdict === 'fail'))
        return 'fail';
    if (ran.some(s => s?.state === 'unknown'))
        return 'unknown';
    return ran.every(s => s?.verdict === 'pass') ? 'pass' : 'incomplete';
}

/** What the API and the page show of the board's record. */
export function electronicsSummary(r) {
    return {
        verdict: r.verdict, verdicts: r.verdicts, mcu: r.mcu, outline: r.outline, power: r.power, cost: r.cost,
        pins: r.pins, coverage: r.coverage, refusals: r.refusals, openQuestions: r.openQuestions,
        errors: (r.findings ?? []).filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`),
        warnings: (r.findings ?? []).filter(f => f.severity === 'warning').length,
        layout: r.layout ? { kicad: r.layout.kicad ?? null } : null,
        renders: r.renders ?? null, fabrication: r.fabrication ?? null, model3d: r.model3d ?? null,
        ...(r.candidates ? { candidates: r.candidates } : {}),
    };
}
