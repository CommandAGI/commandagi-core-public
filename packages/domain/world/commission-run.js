/**
 * The commissioning walk (docs/commissioning.md): it walks a driver family's checklist (./commissioning.js) on a real
 * device through the driver's own session. It runs in the bench runner (`runtime/local-host/commission.mjs`, over the
 * drivers Node opens) and in the workbench (`appkit/workbench/commission-page.js`, over the page's session: Web
 * Bluetooth, a camera, a microphone, and the host's drivers through its bridge), so a page driver's checklist earns a
 * level the same way a serial one does. Pure: the caller supplies the session (`open`), the questions (`io`) and the
 * recorder.
 *
 *   commissionRun({ driver, channel, unit, config, level, options, principal, io, machine, recorder, open })
 *     → { report, validation, aborted? }
 *
 * Rules kept here, once, for every family:
 * - Nothing runs until the person at the machine has read the family's danger notice and said they are there (`io.attest`).
 * - Every action goes through the session, which records it first. Each operator record carries the runner's principal
 *   (`by`), as any principal's action does. The runner adds no command of its own that is not a step of the checklist.
 * - Nothing retries a physical command. A step that fails stops the run: the runner tells the session to stop (the
 *   safing action), and the steps after it are `not-run`. A step that throws is a failure with the message it threw.
 * - The runner keeps what was said apart from what was seen: an `auto` step is evidence `runner`; an `attest` step is
 *   evidence `attested`, with the principal who attested it. The report says which.
 * - The report earns nothing by itself: `validateReport` (and a person reading it) decides. The runner never edits
 *   drivers.js: moving a driver's `verified` is a change a person makes with the report in hand.
 */
import { DRIVERS } from './drivers.js';
import { familyOf, stepsFor, validateReport } from './commissioning.js';

/** A step that only a person can say: ask it as it is written, and record what they answered. */
const attestOnly = step => async ctx => {
    const a = await ctx.attest(`${step.title}: ${step.do} Is this true: ${step.pass}?`);
    if (!a.ok)
        throw Error(`the person at the machine says no${a.note ? `: ${a.note}` : ''}`);
    return { note: a.note ?? 'attested' };
};
const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function commissionRun({ driver, channel, unit = {}, config = {}, level = 'bench', options = {}, principal, io, machine = {}, recorder = null, open, now = () => new Date(), sleep = sleepFor, only = null, host } = {}) {
    if (typeof open !== 'function')
        throw Error('a commissioning run opens a session: pass open({ driver, channel, unit, config, onRecord, onLog, onBytes })');
    const row = familyOf(driver);
    if (!row)
        throw Error(`no commissioning checklist names ${driver}`);
    if (!['bench', 'hardware'].includes(level))
        throw Error('level is bench or hardware');
    if (!principal)
        throw Error('the runner acts as a named principal (person:… or agent:…)');
    const unitKey = unit.key ?? unit.uid;
    if (!unitKey)
        throw Error('the unit needs a key');
    const started = now().toISOString(), records = [], logs = [], recordFields = {}, measurements = {}, steps = [];
    let output = '';
    const decoder = new TextDecoder();
    const stamp = r => r.src === 'operator' && !r.by ? { ...r, by: principal } : r;
    const onRecord = r => { const rec = stamp(r); records.push(rec); recorder?.record?.(rec); };
    io.say(`\ncommissioning ${row.label}\ndriver ${driver} · unit ${unitKey} · level ${level}\n\n${row.danger}\n`);
    const go = await io.attest(`You are at the machine, have read the notice above, and want to run the ${level} checklist for ${driver} now.`);
    if (!go.ok)
        return { aborted: 'the person at the machine did not confirm', report: null, validation: null };
    const made = {
        make: machine.make ?? await io.ask('Machine make (the manufacturer)'),
        model: machine.model ?? await io.ask('Machine model (and revision)'),
        ...(machine.serial !== undefined ? { serial: machine.serial } : { serial: await io.ask('Serial number or label (blank if none)') })
    };
    const openSession = async () => { try {
        return await open({ driver, channel, unit, config, onRecord, onLog: line => { logs.push(String(line)); }, onBytes: chunk => { output += decoder.decode(chunk, { stream: true }); }, host });
    }
    catch (e) {
        throw Error(`the ${driver} session did not open: ${e.message}`);
    } };
    let session = await openSession();
    const latestState = () => { for (let i = records.length - 1; i >= 0; i--)
        if (records[i].kind === 'state')
            return records[i]; return null; };
    let attestations = [];
    const ctxFor = step => ({
        driver: DRIVERS.find(d => d.id === driver) ?? { id: driver }, channel, unit, config, options, get session() { return session; }, records, principal, get output() { return output; },
        identified: () => { const l = [...logs].reverse().find(x => /^identified: /.test(x)); return l ? l.slice('identified: '.length) : null; },
        state: latestState,
        async waitState(predicate, ms, what) {
            const end = Date.now() + ms;
            for (;;) {
                const s = latestState();
                if (s && predicate(s))
                    return s;
                if (Date.now() > end)
                    throw Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}; the last state was ${JSON.stringify(s)}`);
                await sleep(100);
            }
        },
        async waitOutput(text, ms) {
            const end = Date.now() + ms;
            while (!output.includes(text)) {
                if (Date.now() > end)
                    throw Error(`timed out waiting for "${text}" in the output`);
                await sleep(100);
            }
        },
        async send(record) { if (typeof session.send !== 'function')
            throw Error(`${driver} takes no single commands`); return session.send(record); },
        async run(program, opts = {}) { if (typeof session.run !== 'function')
            throw Error(`${driver} runs no programs`); return session.run(program, { confirmed: true, unitKey, confirmedUnitKey: unitKey, by: principal, ...opts }); },
        async arm() { const req = { confirmed: true, unitKey, confirmedUnitKey: unitKey, by: principal }; return typeof session.arm === 'function' ? session.arm(req) : session.send({ verb: 'arm', ...req }); },
        async stop() { return session.stop?.(); },
        async refused(promise) { try {
            await promise;
        }
        catch (e) {
            return e.message;
        } throw Error('it was accepted; it should have been refused'); },
        ask: q => io.ask(q),
        async attest(q) { const a = await io.attest(q); attestations.push({ question: q, ok: !!a.ok, ...(a.note ? { note: a.note } : {}), by: principal }); return a; },
        note: text => onRecord({ src: 'operator', kind: 'note', text }),
        measure(name, value, unitName) { measurements[`${step.id}: ${name}`] = unitName ? `${value} ${unitName}` : value; },
        record(fields) { Object.assign(recordFields, fields); },
        recorded: () => recordFields,
        async reopen() { await Promise.resolve(session.close?.()).catch(() => { }); session = await openSession(); return session; },
        sleep,
        option: (name, fallback) => options[name] ?? fallback
    });
    const wanted = stepsFor(row, level).filter(s => !only || only.includes(s.id));
    let failed = false;
    try {
        for (const step of wanted) {
            if (failed) {
                steps.push({ id: step.id, status: 'not-run', evidence: null, note: 'an earlier step failed' });
                continue;
            }
            io.say(`\n[${step.level}] ${step.id}: ${step.title}\n  ${step.do}\n  passes when: ${step.pass}`);
            attestations = [];
            const at = now().toISOString();
            let result;
            try {
                result = await (step.run ?? attestOnly(step))(ctxFor(step));
                steps.push({ id: step.id, status: 'passed', evidence: step.kind === 'auto' ? 'runner' : 'attested', at, note: result?.note ?? '', ...(step.kind === 'attest' ? { attestedBy: principal } : {}), ...(attestations.length ? { attestations } : {}) });
                io.say(`  passed${result?.note ? `: ${result.note}` : ''}`);
            }
            catch (e) {
                failed = true;
                steps.push({ id: step.id, status: 'failed', evidence: step.kind === 'auto' ? 'runner' : 'attested', at, note: e.message, ...(attestations.length ? { attestations } : {}) });
                io.say(`  FAILED: ${e.message}\n  stopping: the machine is told to stop and the rest of the checklist is not run`);
                await Promise.resolve(session.stop?.()).catch(() => { });
            }
        }
    }
    finally {
        await Promise.resolve(session.close?.()).catch(() => { });
    }
    const report = { driver, family: row.id, level, unit: `${unitKey}/${channel?.id ?? ''}`.replace(/\/$/, ''), machine: made, principal, started, ended: now().toISOString(), run: recorder?.run ? `runs/${recorder.run}` : null, record: recordFields, ...(Object.keys(measurements).length ? { measurements } : {}), steps };
    const validation = validateReport(report);
    io.say(`\n${validation.ok ? `the report is complete for ${level}` : `the report does not earn ${level}:\n  - ${validation.problems.join('\n  - ')}`}`);
    return { report, validation };
}
