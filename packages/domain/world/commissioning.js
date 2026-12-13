/**
 * Commissioning (docs/commissioning.md): what has to be done, on the real device, before a driver's `verified` may say
 * `bench` or `hardware` (docs/devices.md, drivers.js). One checklist per family of drivers, as data, with the code that runs
 * each automatable step through the driver's own session. The bench runner (packages/runtime/local-host/commission.mjs,
 * scripts/commission/bench.mjs) walks it on the owner's hardware. `validateReport` says whether the report it wrote
 * earns a level. Pure: no DOM, no network, no device. Everything a step touches is on `ctx`.
 *
 * Levels (drivers.js): `bench` is a real device with no load (no workpiece, no material, no liquid, no flight, no
 * heating past what the step names); `hardware` is a real device doing real work, after bench. A step is `auto` when the
 * runner does and measures it through the session, `attest` when only a person at the machine can say (a hand on the
 * emergency stop, an LED that lit). The runner records an attestation as one, with the principal that gave it. It is
 * evidence of what the owner said, not of what the runner saw, and the report says which is which.
 *
 * ctx (what a step's `run` gets): { driver, channel, unit, config, options, session, records, principal,
 *   identified() → the firmware/version line the driver logged when it opened, or null
 *   state() → the latest state record { status, values?, ... } | null
 *   waitState(predicate, ms, what) → the first state record (now or later) the predicate accepts; throws on timeout
 *   send(record) → the session's answer; run(program, opts?) → the session's run (confirmed for this unit)
 *   arm() / stop(); refused(promise) → the refusal message (throws when it was not refused)
 *   reopen() → close the session and open a fresh one (after an alarm the driver will not speak over)
 *   ask(question) → text; attest(question) → { ok, note }; note(text); measure(name, value, unit?); record(fields); recorded()
 *   sleep(ms), option(name, default) }
 */
import { centaurLimits, CENTAUR_JOINTS } from './protocols/centaur-link.js';
import { nearestBreak, breaksAt, ruleJoints, ruleChannels, jointKey } from './protocols/servo.js';
import { RATINGS } from './protocols/scpi.js';
const idle = s => /^idle$|^idle\b/i.test(String(s?.status ?? ''));
const num = v => typeof v === 'number' && Number.isFinite(v);
const axisOf = ctx => String(ctx.option('axis', 'x')).toLowerCase();
const at = (s, axis) => s?.values?.[axis];
const sameWithin = (a, b, tol) => num(a) && num(b) && Math.abs(a - b) <= tol;
const fail = message => { throw Error(message); };

/** A step every family carries: the ones the owner's rules ask for by name (docs/commandagi.md §8, AGENTS.md). */
const PHYSICAL = [
    { id: 'estop', level: 'bench', kind: 'attest', title: 'emergency stop within reach', do: 'Put a hand on the machine\'s own emergency stop (or its power switch). Press it once with nothing running, then release and reset it.', pass: 'it cuts motion and power as the machine\'s manual says, and you can reach it while operating the machine from this computer' },
    { id: 'no-load', level: 'bench', kind: 'attest', title: 'no load', do: 'Nothing that can be damaged or hurt is in the machine: no workpiece, no material, no liquid, no tool that cuts (a spindle without a bit, a laser with the beam blocked, a printer with a cold, empty nozzle, an arm clear of people and objects).', pass: 'you have looked, and say so' }
];
/**
 * The interruption test every family shares. `cable` says what to pull. `probe` is a command that goes to the device and
 * that arming does not gate, so its refusal after the loss can only come from the lost link (absent: the test checks
 * only the state).
 */
const LINK_LOST = /unknown|disconnected|lost|closed|not connected|no answer|link down/i;
const loss = ({ cable, probe, armFirst = false, probeFirst = false }) => ({
    id: 'interruption', level: 'bench', kind: 'auto', title: 'a lost link is unknown state, and nothing retries', do: `When asked, ${cable}, then wait. Restore it only when told.`,
    pass: 'a `state: unknown` (or disconnected) record appears; a command sent afterwards fails on the link, not queued; nothing reconnects or resends by itself while it is down; after it is restored, only opening a new session speaks to the device again',
    async run(ctx) {
        // Test a machine that arms while it is armed: a lost link while armed is the case that matters, and arming does not refuse the probe.
        if (armFirst)
            await ctx.arm();
        const ok = await ctx.attest(`${cable[0].toUpperCase()}${cable.slice(1)} NOW. Say yes once it is done.`);
        if (!ok.ok)
            fail('the link was not cut: this check cannot be made');
        // A device that speaks only when asked (a SCPI instrument) never reports the loss by itself: a pulled LAN cable
        // closes no socket. Its own question is what makes the unknown state appear, so it is asked first.
        let early = null;
        if (probeFirst && probe) {
            early = await ctx.send(probe).then(() => null, e => e.message);
            if (early === null)
                fail('the link was not cut: the device still answers the probe');
        }
        const lost = await ctx.waitState(s => LINK_LOST.test(String(s.status ?? '')), 60000, 'a lost link reported as unknown state');
        let note = `state ${lost.status}`;
        const p = early ? null : ctx.option('probe', probe);
        if (early) {
            if (!LINK_LOST.test(early))
                fail(`the probe was refused, but not for the link: ${early}`);
            note += `; a command failed on the link: ${early}`;
        }
        else if (p) {
            const message = await ctx.refused(ctx.send(p));
            // The loss disarms a session that was armed before it (the driver's own safety): that refusal also comes from the lost link.
            if (!LINK_LOST.test(message) && !(armFirst && /disarmed/i.test(message)))
                fail(`the probe was refused, but not for the link: ${message}`);
            note += `; a command failed on the link: ${message}`;
        }
        const before = ctx.records.length;
        await ctx.sleep(ctx.option('quietMs', 8000));
        const unbidden = ctx.records.slice(before).filter(r => r.src === 'operator' && r.kind === 'command');
        if (unbidden.length)
            fail('a command was sent by itself while the link was down');
        if (ctx.state() && !LINK_LOST.test(String(ctx.state().status ?? '')))
            fail(`the state came back to ${ctx.state().status} without anyone reconnecting`);
        ctx.record({ interruption: `${note}; nothing was sent or retried by itself for ${Math.round(ctx.option('quietMs', 8000) / 1000)} s` });
        return { note };
    }
});
const STOP_IDLE = {
    id: 'stop-idle', level: 'bench', kind: 'auto', title: 'stop with nothing running is harmless', do: 'The runner calls stop while the machine is idle.', pass: 'stop answers and leaves the machine in a safe, ordinary state (idle, stopped or disarmed), never an error or an unknown state',
    async run(ctx) {
        const before = ctx.state()?.status;
        await ctx.stop();
        await ctx.sleep(500);
        const after = ctx.state()?.status;
        if (/error|alarm|unknown|disconnected|lost/i.test(String(after ?? '')))
            fail(`stop left the machine in ${after}`);
        return { note: `state ${before} -> ${after}` };
    }
};
const REAL_JOB = (what, extra = []) => ({
    id: 'real-job', level: 'hardware', kind: 'attest', title: `real work: ${what}`, do: `Run the real ${what}, with the real workholding or media, supervised, from this computer through this driver. Note what was run (file, program or protocol), and check the result against its intent.`, pass: 'the result is what the job was for, within the tolerance you set beforehand; you record the file, the settings and the measurement',
    async run(ctx) {
        const what_ = await ctx.ask(`what was run (file name or description)`);
        const answer = await ctx.attest(`Did it come out as intended, within the tolerance you set beforehand? ${extra.join(' ')}`);
        if (!answer.ok)
            fail(`the owner says it did not: ${answer.note ?? 'no note'}`);
        return { note: `${what_}: ${answer.note ?? 'ok'}` };
    }
});

/** G-code line controllers: GRBL (USB serial), FluidNC / grblHAL (TCP), Marlin, Smoothieware, LinuxCNC's linuxcncrsh. */
const GCODE = {
    id: 'gcode-lines', label: 'G-code controllers (GRBL, FluidNC and grblHAL, Marlin, Smoothieware, LinuxCNC)',
    drivers: ['grbl-serial', 'grbl-tcp', 'marlin-serial', 'smoothie-serial', 'linuxcnc-rsh'],
    record: ['firmware', 'bounds', 'units', 'homing', 'offsets', 'idleBehaviour', 'interruption'],
    hardwareRecord: ['workholding'],
    danger: 'This moves the machine: the runner jogs an axis by 1 mm and back and by 10 mm under a hold, and (when you allow it) drives it into its soft limit. Have the tool off or removed, the work area clear, and your hand on the emergency stop.',
    options: 'axis (x|y|z, default x), distance (mm, default 1), travel (mm of travel on that axis, for the soft-limit check)',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'exact firmware and version', do: 'The runner opens the session and reads what the controller says it is.', pass: 'a firmware / version line, recorded in the report',
            async run(ctx) { const fw = ctx.identified() ?? await ctx.ask('The controller\'s exact firmware / version line (from its own report)'); if (!fw)
                fail('no firmware line'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'idle', level: 'bench', kind: 'auto', title: 'idle, and still while idle', do: 'The runner waits for an idle state and watches the position for 6 s.', pass: 'status idle with numeric x, y, z; the position does not change while idle',
            async run(ctx) {
                const first = await ctx.waitState(s => idle(s) && num(s.values?.x) && num(s.values?.y) && num(s.values?.z), 30000, 'an idle state with a position');
                const p0 = ['x', 'y', 'z'].map(a => first.values[a]);
                await ctx.sleep(ctx.option('stillMs', 6000));
                const now = ctx.state();
                if (!idle(now) || !['x', 'y', 'z'].every((a, i) => sameWithin(now.values?.[a], p0[i], 0.002)))
                    fail(`the machine moved or left idle by itself: ${JSON.stringify(now)}`);
                ctx.record({ idleBehaviour: `idle and still for ${ctx.option('stillMs', 6000) / 1000} s at ${p0.map(v => v.toFixed(3)).join(', ')} with nothing commanded` });
                ctx.measure('rest position', p0.join(', '), 'mm');
                return { note: `still at ${p0.join(', ')}` };
            } },
        { id: 'bounds', level: 'bench', kind: 'auto', title: 'declared bounds and units', do: 'The runner reads the controller\'s settings ($$ on GRBL and its kin). Where it cannot, you type the travel and units the machine has.', pass: 'soft limits are on and the travel of each axis is recorded (mm)',
            async run(ctx) {
                if (ctx.channel.dialect === 'grbl') {
                    const out = await ctx.send({ line: '$$' }), lines = (out?.replies ?? []).flat().map(String), get = n => Number((lines.find(l => l.startsWith(`$${n}=`)) ?? '').split('=')[1]);
                    const bounds = { softLimits: get(20) === 1, hardLimits: get(21) === 1, x: get(130), y: get(131), z: get(132) };
                    if (!bounds.softLimits)
                        fail('soft limits ($20) are off: turn them on and home (a controller that cannot stop itself at the edge cannot be commissioned)');
                    if (![bounds.x, bounds.y, bounds.z].every(v => num(v) && v > 0))
                        fail('the travel ($130-$132) is not set');
                    ctx.record({ bounds, units: 'mm' });
                    return { note: `soft limits on; travel ${bounds.x} x ${bounds.y} x ${bounds.z} mm` };
                }
                const travel = await ctx.ask('Travel of X, Y and Z in mm, as the controller enforces it (for example "300 x 180 x 45")'), units = await ctx.ask('Units the controller works in (mm or inch)');
                const soft = await ctx.attest('Are the controller\'s soft limits (or endstops as limits) enabled, so it refuses a move past that travel?');
                if (!soft.ok || !travel)
                    fail('no enforced travel is declared');
                ctx.record({ bounds: { travel, softLimits: true }, units });
                return { note: `travel ${travel} (${units}); soft limits attested` };
            } },
        { id: 'homing', level: 'bench', kind: 'auto', title: 'homing and offsets', do: 'Clear the work area. The runner homes the machine and reads where it stands.', pass: 'the home cycle ends idle at a position you can name; work offsets are what you expect',
            async run(ctx) {
                const ok = await ctx.attest('The work area is clear and the machine may home now (its axes will move to their end stops).');
                if (!ok.ok)
                    fail('the owner did not allow homing');
                await ctx.send({ verb: 'home' });
                const s = await ctx.waitState(idle, 180000, 'idle after homing');
                const offsets = await ctx.ask('Work offsets and where the machine stands after homing (for example "G54 0,0,0; machine 0,0,0 at the corner")');
                ctx.record({ homing: `homed with the driver's home verb; idle at ${JSON.stringify(s.values)}`, offsets });
                return { note: `idle at ${JSON.stringify(s.values)}` };
            } },
        { id: 'jog', level: 'bench', kind: 'auto', title: 'a small move out and back, read back', do: 'The runner moves one axis by a small distance and back, in relative mode.', pass: 'the reported position moves by the distance (within 0.05 mm) and returns to where it started',
            async run(ctx) {
                const a = axisOf(ctx), d = ctx.option('distance', 1), feed = ctx.option('feed', 300), start = ctx.state()?.values?.[a];
                if (!num(start))
                    fail('no position to compare with');
                await ctx.run(`G21\nG91\nG1 ${a.toUpperCase()}${d} F${feed}\nG90`);
                const mid = await ctx.waitState(s => idle(s) && sameWithin(at(s, a), start + d, 0.05), 30000, `${a.toUpperCase()} at ${start + d}`);
                await ctx.run(`G21\nG91\nG1 ${a.toUpperCase()}${-d} F${feed}\nG90`);
                const end = await ctx.waitState(s => idle(s) && sameWithin(at(s, a), start, 0.05), 30000, `${a.toUpperCase()} back at ${start}`);
                ctx.measure(`${a} out`, at(mid, a), 'mm');
                ctx.measure(`${a} back`, at(end, a), 'mm');
                return { note: `${a.toUpperCase()}: ${start} -> ${at(mid, a)} -> ${at(end, a)}` };
            } },
        { id: 'hold', level: 'bench', kind: 'auto', title: 'feed hold stops motion mid-move and resume finishes it', do: 'The runner starts a slow 10 mm move, holds it half way, checks that it stands still, and resumes.', pass: 'the position stops changing under hold (two reads 0.4 s apart agree within 0.01 mm), stays short of the target, and resume reaches the target',
            async run(ctx) {
                const a = axisOf(ctx), d = ctx.option('holdDistance', 10), start = ctx.state()?.values?.[a];
                if (!num(start))
                    fail('no position to compare with');
                const running = ctx.run(`G21\nG91\nG1 ${a.toUpperCase()}${d} F${ctx.option('holdFeed', 120)}\nG90`).then(r => ({ r }), error => ({ error }));
                await ctx.waitState(s => /^run/i.test(String(s.status ?? '')) && at(s, a) > start + 0.3, 30000, 'motion under way');
                await ctx.send({ verb: 'hold' });
                // The state records are the controller's own reports, at the driver's poll interval (a second for a page
                // driver): compare the position twice only after a report the hold produced. Two records read before the
                // next report may straddle the hold, and a still machine would look like one that is still moving. A
                // controller that ignores the hold reports no Hold at all, and the two reads below show it moving.
                await ctx.waitState(s => /^hold/i.test(String(s.status ?? '')), 10000, 'the controller reporting its hold').catch(() => { });
                await ctx.sleep(400);
                const p1 = at(ctx.state(), a);
                await ctx.sleep(400);
                const p2 = at(ctx.state(), a);
                if (!sameWithin(p1, p2, 0.01))
                    fail(`still moving under hold: ${p1} then ${p2}`);
                if (!(p2 < start + d - 0.5))
                    fail(`the move had already finished (${p2} of ${start + d}) before the hold`);
                await ctx.send({ verb: 'resume' });
                const done = await running;
                if (done.error)
                    fail(`the move failed after resume: ${done.error.message}`);
                const end = await ctx.waitState(s => idle(s) && sameWithin(at(s, a), start + d, 0.05), 60000, 'the move finished');
                await ctx.run(`G21\nG91\nG1 ${a.toUpperCase()}${-d} F300\nG90`);
                await ctx.waitState(s => idle(s) && sameWithin(at(s, a), start, 0.05), 60000, 'back at the start');
                return { note: `held at ${p2}; finished at ${at(end, a)}` };
            } },
        { id: 'soft-limit', level: 'bench', kind: 'auto', title: 'the controller refuses a move past its travel', do: 'With your permission, the runner commands a move beyond the declared travel of one axis. The controller alarms; you clear it, and the runner reopens the session and homes again.', pass: 'the controller refuses the move (an alarm or an error), the axis does not move past its travel, and after you clear the alarm the machine homes and reports idle',
            async run(ctx) {
                const a = axisOf(ctx), travel = Number(ctx.option('travel', ctx.recorded().bounds?.[a] ?? 0));
                if (!(travel > 0))
                    fail('give the travel of the axis (--option travel=<mm>) to test its soft limit');
                const ok = await ctx.attest(`Allow the runner to command ${a.toUpperCase()} to ${travel + 20} mm, past its ${travel} mm of travel, expecting the controller to refuse it and raise an alarm (you will clear it)?`);
                if (!ok.ok)
                    fail('the owner did not allow the soft-limit check');
                const refused = await ctx.refused(ctx.run(`G21\nG90\nG1 ${a.toUpperCase()}${travel + 20} F300`));
                // A refused program leaves the link in a state that the driver will not speak over. Open a new session after a person clears the alarm.
                await ctx.reopen();
                const safe = await ctx.attest('The controller is in an alarm. Is the machine safe to clear it ($X) and home again?');
                if (!safe.ok)
                    fail('the owner did not clear the alarm');
                await ctx.send({ verb: 'unlock' });
                await ctx.send({ verb: 'home' });
                const s = await ctx.waitState(idle, 180000, 'idle after clearing the alarm and homing');
                if (!(s.values?.[a] <= travel + 0.5))
                    fail(`${a.toUpperCase()} is at ${s.values?.[a]}, past its ${travel} mm of travel`);
                return { note: `refused: ${refused}; alarm cleared, homed, idle` };
            } },
        STOP_IDLE, loss({ cable: 'unplug the controller\'s USB or network cable (or switch off its network adapter)', probe: { line: 'G4 P0' } }),
        REAL_JOB('job (a cut, a burn, a print)', ['Record the workholding you used.']),
        { id: 'workholding', level: 'hardware', kind: 'attest', title: 'workholding', do: 'Describe how work is held and where the workholding sits relative to the machine\'s origin.', pass: 'a sentence the next person can act on', async run(ctx) { const w = await ctx.ask('Workholding (clamps, vacuum table, bed, jig) and its position'); if (!w)
            fail('no workholding recorded'); ctx.record({ workholding: w }); return { note: w }; } }
    ]
};

/** Print servers: OctoPrint, Klipper via Moonraker, PrusaLink, Repetier-Server, RepRapFirmware (Duet). */
const PRINT = {
    id: 'print-servers', label: 'Print servers (OctoPrint, Moonraker, PrusaLink, Repetier-Server, Duet)',
    drivers: ['octoprint-http', 'moonraker-http', 'prusalink-http', 'repetier-http', 'duet-http'],
    record: ['firmware', 'bounds', 'units', 'homing', 'idleBehaviour', 'interruption'],
    danger: 'The runner heats the bed to 40 C and back and homes the printer. The nozzle stays cold. Nothing is printed at bench level.',
    options: 'bedC (target, default 40)',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'server and firmware versions', do: 'The runner opens the session; you read the versions from the server\'s own page.', pass: 'exact server and firmware version strings recorded',
            async run(ctx) { const fw = await ctx.ask(`${ctx.driver.label}: the exact server and printer firmware versions the server shows`); if (!fw)
                fail('no version recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'idle', level: 'bench', kind: 'auto', title: 'idle and cold', do: 'The runner reads the state and temperatures.', pass: 'status idle; nozzle and bed readings are numbers below 50 C; nothing is heating',
            async run(ctx) {
                const s = await ctx.waitState(x => idle(x) && num(x.values?.nozzle) && num(x.values?.bed), 60000, 'idle with temperatures');
                if (s.values.nozzle > 50 || s.values.bed > 50)
                    fail(`the printer is not cold (nozzle ${s.values.nozzle}, bed ${s.values.bed}): let it cool first`);
                if ((s.values.nozzleTarget ?? 0) > 0 || (s.values.bedTarget ?? 0) > 0)
                    fail('a heater target is set at connect');
                ctx.record({ idleBehaviour: `idle, cold and with no heater target at connect (nozzle ${s.values.nozzle}, bed ${s.values.bed} C)` });
                return { note: `nozzle ${s.values.nozzle}, bed ${s.values.bed}` };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a session opens disarmed', do: 'The runner asks for a motion before arming.', pass: 'home and heater commands are refused until the session is armed', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'home' })) }; } },
        { id: 'home', level: 'bench', kind: 'auto', title: 'arm, home', do: 'Clear the bed and the gantry. The runner arms the session for this unit and homes.', pass: 'the printer ends idle after homing',
            async run(ctx) {
                const ok = await ctx.attest('The bed and gantry are clear and the printer may home.');
                if (!ok.ok)
                    fail('the owner did not allow homing');
                await ctx.arm();
                await ctx.send({ verb: 'home' });
                const s = await ctx.waitState(idle, 240000, 'idle after homing');
                ctx.record({ homing: `homed by the server\'s home command; idle at ${JSON.stringify(s.values)}`, bounds: await ctx.ask('Build volume the firmware enforces (for example "220 x 220 x 250 mm")'), units: 'mm' });
                return { note: `idle ${JSON.stringify(s.values)}` };
            } },
        { id: 'bed-heat', level: 'bench', kind: 'auto', title: 'bed to a low target and off', do: 'The runner sets the bed target and watches the temperature follow, then sets it to zero.', pass: 'the bed temperature rises toward the target, the target reads back, and after 0 the target reads back 0 and the bed cools',
            async run(ctx) {
                const target = ctx.option('bedC', 40);
                await ctx.send({ verb: 'set', target: 'bed', value: target });
                const hot = await ctx.waitState(s => num(s.values?.bedTarget) && s.values.bedTarget === target && s.values.bed > (ctx.state()?.values?.bed ?? 0) - 1 && s.values.bed >= 25, 90000, `the bed target reading back ${target}`);
                await ctx.send({ verb: 'set', target: 'bed', value: 0 });
                const off = await ctx.waitState(s => num(s.values?.bedTarget) && s.values.bedTarget === 0, 60000, 'the bed target reading back 0');
                return { note: `bed ${hot.values.bed} C with target ${target}; target back to ${off.values.bedTarget}` };
            } },
        { id: 'job-start-stop', level: 'bench', kind: 'auto', title: 'a program is accepted and cancelled', do: 'The runner uploads a program that only reports temperature and starts it, then cancels.', pass: 'the server accepts, reports it running or done, and the printer is idle after cancel; no heater target is set by it',
            async run(ctx) {
                const ok = await ctx.attest('Nothing is on the bed. Let the runner start and cancel a program that only reports temperature (M105)?');
                if (!ok.ok)
                    fail('the owner did not allow it');
                const r = await ctx.run('M105\nM105\nM105', { name: 'commandagi-bench' });
                await ctx.send({ verb: 'cancel' }).catch(() => { });
                const s = await ctx.waitState(idle, 60000, 'idle after the program');
                return { note: `program answered ${JSON.stringify(r).slice(0, 120)}; idle after` };
            } },
        { id: 'pause-safing', level: 'bench', kind: 'auto', title: 'pause is never gated', do: 'The runner sends pause while idle.', pass: 'the server answers (accepts it, or says nothing is printing); the arming gate does not refuse it',
            async run(ctx) {
                try {
                    await ctx.send({ verb: 'pause' });
                    return { note: 'pause accepted' };
                }
                catch (e) {
                    if (/not armed|disarmed|arm (it|this)|arming|confirm/i.test(e.message))
                        fail(`pause was gated: ${e.message}`);
                    return { note: `the server answered: ${e.message}` };
                }
            } },
        loss({ cable: 'unplug the print server\'s network cable (or stop the server) so the host cannot reach it', probe: { verb: 'pause' } }),
        REAL_JOB('print', ['Record filament, temperatures and the bed surface.'])
    ]
};

/** Resin printers over SDCP (the ELEGOO Saturn 4 Ultra). No axis, heater or laser command exists: the runner reads the
 *  printer, pauses and cancels, and starts only a file already on it. */
const RESIN = {
    id: 'resin-printers', label: 'Resin printers (SDCP over Wi-Fi)',
    drivers: ['sdcp-websocket'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'The runner reads the printer and pauses it; at hardware level it starts a file already on the printer. Uncured resin is a skin sensitiser and its vapour irritates: wear nitrile gloves and safety glasses, keep the carbon filter on, and run the bench with the vat covered and the plate off.',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'model, firmware and mainboard', do: 'The runner reads the attributes the printer reports; you read the version on its own screen.', pass: 'the printer\'s model, firmware version and MainboardID are recorded',
            async run(ctx) { const fw = ctx.identified() ?? await ctx.ask('The printer\'s firmware version, from its own screen'); if (!fw)
                fail('no firmware recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'idle', level: 'bench', kind: 'auto', title: 'idle, with no job', do: 'The runner reads the printer\'s state and the temperatures it reports.', pass: 'status idle; nothing is being printed or checked; the vat and the UV LED, where the printer reports them, read 50 C or less, and the vat heater has no target',
            async run(ctx) {
                const s = await ctx.waitState(x => idle(x), 60000, 'an idle state'), v = s.values ?? {};
                for (const [name, value] of [['vat', v.vat], ['UV LED', v.uvLed]])
                    if (num(value) && value > 50)
                        fail(`the ${name} reads ${value} C: let it cool before the bench`);
                if (num(v.vatTarget) && v.vatTarget > 0)
                    fail(`the vat heater has a target (${v.vatTarget} C) at connect`);
                ctx.record({ idleBehaviour: `idle at connect, with no job (PrintInfo.Status 0 and no file)${num(v.vat) ? `, vat ${v.vat} C` : ''}${num(v.uvLed) ? `, UV LED ${v.uvLed} C` : ''}` });
                return { note: `idle (${JSON.stringify(s)})` };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a session opens disarmed', do: 'The runner asks to resume a print before arming.', pass: 'start and resume are refused until the session is armed', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'resume' })) }; } },
        { id: 'pause-safing', level: 'bench', kind: 'auto', title: 'pause is never gated', do: 'The runner sends pause while idle.', pass: 'the printer answers (accepts it, or says nothing is printing); the arming gate does not refuse it',
            async run(ctx) {
                try {
                    await ctx.send({ verb: 'pause' });
                    return { note: 'pause accepted' };
                }
                catch (e) {
                    if (/not armed|disarmed|arm (it|this)|arming|confirm/i.test(e.message))
                        fail(`pause was gated: ${e.message}`);
                    return { note: `the printer answered: ${e.message}` };
                }
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the resin printer\'s network cable (or turn off its Wi-Fi) so the host cannot reach it', probe: { verb: 'pause' } }),
        REAL_JOB('print', ['A person removes the plate, washes the part and cures it. Record the file, the resin, the exposure settings and the measurement.'])
    ]
};

/** Servo buses: Feetech STS/SCS (SO-100/101) and Dynamixel Protocol 2.0. */
const SERVO = {
    id: 'servo-buses', label: 'Servo buses (Feetech STS/SCS, Dynamixel 2.0)',
    drivers: ['feetech-sts-serial', 'dynamixel2-serial'],
    record: ['firmware', 'bounds', 'units', 'homing', 'idleBehaviour', 'interruption'],
    danger: 'This moves one joint of the arm by a small step and back. Keep hands and objects out of its reach. Torque is on while armed.',
    options: 'joint (the joint to move, default the first declared), step (raw units, default 3% of its range), settleMs (ms the runner waits after arming or a refused goal, watching that nothing moved, default 1500)',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'servo models and firmware', do: 'The runner reads every declared joint; you type the servo model and firmware from its label or the vendor tool.', pass: 'every declared joint answers; model and firmware are recorded',
            async run(ctx) {
                const joints = (ctx.channel.joints ?? []).map(j => j.name), s = await ctx.waitState(x => x.values && joints.every(n => num(x.values[n])), 20000, 'a reading for every joint');
                const fw = await ctx.ask('Servo model(s) and firmware version(s)');
                if (!fw)
                    fail('no model recorded');
                ctx.record({ firmware: fw });
                return { note: `${joints.length} joints answered: ${JSON.stringify(s.values)}` };
            } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared joint map, limits and units', do: 'The runner checks the channel declares each joint with id, min, max and home inside the servo range.', pass: 'every joint has min < home < max in raw units; units are recorded',
            async run(ctx) {
                const joints = ctx.channel.joints ?? [];
                if (!joints.length)
                    fail('the channel declares no joints');
                for (const j of joints)
                    if (!(num(j.min) && num(j.max) && num(j.home) && j.min < j.max && j.home >= j.min && j.home <= j.max))
                        fail(`${j.name}: min, home and max must be numbers with min <= home <= max`);
                ctx.record({ bounds: Object.fromEntries(joints.map(j => [j.name, [j.min, j.max]])), units: ctx.channel.units ?? ctx.driver.units ?? 'raw servo units', homing: `the declared home of each joint (${joints.map(j => `${j.name} ${j.home}`).join(', ')}), reached by the home verb; the servos keep no homing of their own` });
                return { note: joints.map(j => `${j.name} ${j.min}..${j.max}`).join(', ') };
            } },
        { id: 'torque-off', level: 'bench', kind: 'auto', title: 'torque is off until armed (held, on a release: hold channel)', do: 'The runner reads the state, then you move a joint by hand. On a release: hold channel the runner first checks that the session held, then you support the arms and head, and the runner sends torque off.', pass: 'the state says torque off (release: hold: the session recorded that it held, and an explicit torque off then released), a motion before arming is refused, and the joint moves freely by hand',
            async run(ctx) {
                const hold = ctx.channel.release === 'hold';
                if (hold) {
                    // A held bus keeps the arms up at connect; the step proves the hold was recorded, then that torque off still releases.
                    await ctx.waitState(s => /torque unknown/i.test(String(s.status ?? '')), 20000, 'torque unknown at connect (release: hold)');
                    if (!ctx.records.some(r => r.kind === 'note' && r.text === 'release hold: torque not changed at open'))
                        fail('release: hold, but the session recorded no hold at open');
                }
                else
                    await ctx.waitState(s => /torque off/i.test(String(s.status ?? '')), 20000, 'torque off at connect');
                const joint = ctx.option('joint', ctx.channel.joints[0].name), m = await ctx.refused(ctx.send({ verb: 'goal', joints: { [joint]: ctx.channel.joints[0].home } }));
                if (hold) {
                    const ready = await ctx.attest('Support the arms and the head by hand: the runner sends torque off next and they will fall. Ready?');
                    if (!ready.ok)
                        fail('the owner did not allow torque off');
                    await ctx.send({ verb: 'torque', on: false });
                    await ctx.waitState(s => /torque off/i.test(String(s.status ?? '')), 20000, 'torque off after an explicit torque off');
                }
                const free = await ctx.attest('Move a joint gently by hand. Does it move freely (no torque)?');
                if (!free.ok)
                    fail(hold ? 'the joint resisted: torque off did not release it' : 'the joint resisted: torque is not off at connect');
                ctx.record({ idleBehaviour: hold ? 'release hold: torque not changed at connect (recorded as a note), so the joints stay where the servos hold them; no motion is accepted until armed; an explicit torque off releases them' : 'torque off and silent at connect: the joints move freely by hand and no motion is accepted until armed' });
                return { note: `refused before arming: ${m}` };
            } },
        { id: 'arm-holds', level: 'bench', kind: 'auto', title: 'arming holds the present pose', do: 'Hold the arm steady. The runner arms; arming reads every joint and holds where it stands.', pass: 'no joint moves by more than 1% of its range when armed',
            async run(ctx) {
                const before = ctx.state().values, ok = await ctx.attest('The arm is held or resting somewhere safe. Arm now (torque on)?');
                if (!ok.ok)
                    fail('the owner did not allow arming');
                await ctx.arm();
                await ctx.sleep(ctx.option('settleMs', 1500));
                const after = ctx.state().values;
                for (const j of ctx.channel.joints)
                    if (Math.abs(after[j.name] - before[j.name]) > (j.max - j.min) * 0.01)
                        fail(`${j.name} moved on arming: ${before[j.name]} -> ${after[j.name]}`);
                return { note: 'no joint moved on arming' };
            } },
        { id: 'step', level: 'bench', kind: 'auto', title: 'one small step out and back, read back', do: 'The runner moves one joint by a small step and back.', pass: 'the read-back position reaches the goal within 2% of the joint\'s range and returns to its start',
            async run(ctx) {
                const j = ctx.channel.joints.find(x => x.name === ctx.option('joint', ctx.channel.joints[0].name)), range = j.max - j.min, step = ctx.option('step', Math.round(range * 0.03)), start = ctx.state().values[j.name];
                const goal = Math.min(j.max, start + step), tol = range * 0.02;
                await ctx.send({ verb: 'goal', joints: { [j.name]: goal } });
                await ctx.waitState(s => sameWithin(s.values?.[j.name], goal, tol), 15000, `${j.name} at ${goal}`);
                await ctx.send({ verb: 'goal', joints: { [j.name]: start } });
                const back = await ctx.waitState(s => sameWithin(s.values?.[j.name], start, tol), 15000, `${j.name} back at ${start}`);
                ctx.measure(`${j.name} goal`, goal, 'raw');
                return { note: `${j.name}: ${start} -> ${goal} -> ${back.values[j.name]}` };
            } },
        { id: 'clamp', level: 'bench', kind: 'auto', title: 'a goal past the limit is clamped and recorded', do: 'The runner asks a joint for a position beyond its declared maximum.', pass: 'the command record names the requested value and the clamped one; the joint does not go past its maximum',
            async run(ctx) {
                const j = ctx.channel.joints[0], before = ctx.records.length;
                await ctx.send({ verb: 'goal', joints: { [j.name]: j.max + (j.max - j.min) } });
                const cmd = ctx.records.slice(before).find(r => r.kind === 'command' && r.requested);
                if (!cmd)
                    fail('the command was not recorded as clamped');
                await ctx.sleep(ctx.option('settleMs', 1500));
                if (ctx.state().values[j.name] > j.max + (j.max - j.min) * 0.02)
                    fail('the joint went past its declared maximum');
                await ctx.send({ verb: 'goal', joints: { [j.name]: j.home } });
                return { note: `requested ${JSON.stringify(cmd.requested)}, sent ${JSON.stringify(cmd.joints)}` };
            } },
        { id: 'coupled', level: 'bench', kind: 'auto', title: 'a goal that breaks a coupled limit is refused, not sent', do: 'For each coupled limit the channel declares, the runner asks for the pose nearest the present one that breaks it (one raw unit past its boundary, inside the joint ranges). A driver that sent it would move the arm to just past the limit.', pass: 'each goal is refused with the name of a limit it breaks, a note records the refusal, no goal command is recorded and no joint moves; a channel with no coupled limits passes with that note',
            async run(ctx) {
                const rules = ctx.channel.coupled ?? [], done = [];
                for (const rule of rules) {
                    const before = ctx.state()?.values ?? {}, from = ctx.records.length;
                    const goal = nearestBreak(rule, ctx.channel.joints, before);
                    if (!goal)
                        fail(`${rule.name}: no pose inside the joint ranges near the present one breaks it`);
                    // The probe may break other limits too (they can share a term); the refusal names one it breaks.
                    const broken = breaksAt(rules, { ...before, ...goal }).map(r => r.name);
                    const m = await ctx.refused(ctx.send({ verb: 'goal', joints: goal }));
                    if (!broken.some(n => m.includes(n)))
                        fail(`${rule.name}: refused for another reason: ${m}`);
                    const after = ctx.records.slice(from);
                    if (after.some(r => r.kind === 'command' && r.verb === 'goal'))
                        fail(`${rule.name}: a goal command was recorded, so it was sent`);
                    if (!after.some(r => r.kind === 'note' && r.refused === m))
                        fail(`${rule.name}: the refusal was not recorded`);
                    await ctx.sleep(ctx.option('settleMs', 1500));
                    const now = ctx.state()?.values ?? {};
                    for (const j of ctx.channel.joints)
                        if (!sameWithin(now[j.name], before[j.name], (j.max - j.min) * 0.01))
                            fail(`${rule.name}: ${j.name} moved from ${before[j.name]} to ${now[j.name]}`);
                    done.push(`${rule.name}: ${JSON.stringify(goal)} refused`);
                }
                return { note: done.length ? done.join('; ') : 'the channel declares no coupled limits' };
            } },
        { id: 'coupled-across', level: 'bench', kind: 'auto', title: 'a goal that a limit across buses depends on is refused while the other bus is not open', do: 'For each limit across the unit\'s buses that names a joint of this channel (the definition\'s coupled limits: the arm against the head), the runner opens this bus alone and asks one of those joints for one raw unit of motion inside its range. The other bus is not open in this session, so where its joints are is unknown.', pass: 'each goal is refused as state unknown with the name of a limit across buses on that joint, a note records the refusal, no goal command is recorded and no joint moves; a channel that no limit across buses names passes with that note',
            async run(ctx) {
                // A unit rule that names only this channel's joints (a clearance between this arm and the fixed body) is known on
                // this bus alone; the step asks the rules that name another bus too.
                const rules = (ctx.unit?.coupled ?? []).filter(r => ruleChannels(r).length > 1 && ruleJoints(r).some(k => ctx.channel.joints.some(j => jointKey(ctx.channel.id, j.name) === k))), done = [];
                for (const rule of rules) {
                    const before = ctx.state()?.values ?? {}, from = ctx.records.length;
                    const j = ctx.channel.joints.find(x => ruleJoints(rule).includes(jointKey(ctx.channel.id, x.name)));
                    if (!num(before[j.name]))
                        fail(`${rule.name}: no position read from ${j.name}`);
                    const goal = { [j.name]: before[j.name] < j.max ? before[j.name] + 1 : before[j.name] - 1 };
                    const m = await ctx.refused(ctx.send({ verb: 'goal', joints: goal }));
                    // Another limit across buses that names the same joint may be the one the refusal names.
                    if (!m.startsWith('state unknown') || !rules.some(r => ruleJoints(r).includes(jointKey(ctx.channel.id, j.name)) && m.includes(r.name)))
                        fail(`${rule.name}: refused for another reason: ${m}`);
                    const after = ctx.records.slice(from);
                    if (after.some(r => r.kind === 'command' && r.verb === 'goal'))
                        fail(`${rule.name}: a goal command was recorded, so it was sent`);
                    if (!after.some(r => r.kind === 'note' && r.refused === m))
                        fail(`${rule.name}: the refusal was not recorded`);
                    await ctx.sleep(ctx.option('settleMs', 1500));
                    const now = ctx.state()?.values ?? {};
                    if (!sameWithin(now[j.name], before[j.name], (j.max - j.min) * 0.01))
                        fail(`${rule.name}: ${j.name} moved from ${before[j.name]} to ${now[j.name]}`);
                    done.push(`${rule.name}: ${JSON.stringify(goal)} refused (state unknown)`);
                }
                return { note: done.length ? done.join('; ') : 'no limit across buses names this channel' };
            } },
        { id: 'stop-torque-off', level: 'bench', kind: 'auto', title: 'stop releases torque', do: 'The runner calls stop.', pass: 'the state says torque off and you can move the joint by hand',
            async run(ctx) {
                await ctx.stop();
                await ctx.waitState(s => /torque off/i.test(String(s.status ?? '')), 10000, 'torque off after stop');
                const free = await ctx.attest('Move the joint by hand. Is the torque released?');
                if (!free.ok)
                    fail('the arm still holds after stop');
                return { note: 'torque off after stop' };
            } },
        loss({ cable: 'unplug the servo bus\'s USB cable', probe: { verb: 'torque', on: false } }),
        REAL_JOB('task (a teleoperated pick, a replayed trajectory)', ['Record the load and the speed.'])
    ]
};

/** Networked arms: the UFACTORY xArm controller over its TCP protocol, and the ESP32 arm polling this host. */
const ARM = {
    id: 'arms', label: 'Networked arms (UFACTORY xArm, the CommandAGI ESP32 arm)',
    drivers: ['xarm-tcp', 'host-relay'],
    record: ['firmware', 'bounds', 'units', 'homing', 'idleBehaviour', 'interruption'],
    danger: 'This moves the arm: a one-degree joint step and back at low speed. Clear its whole reach and keep a hand on the emergency stop.',
    options: 'joint (index, default 1), degrees (default 1)',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'controller and firmware', do: 'The runner connects; you read the controller / firmware versions from the arm\'s own UI.', pass: 'versions recorded', async run(ctx) { const fw = await ctx.ask('Arm model, controller and firmware versions'); if (!fw)
                fail('no version recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'state', level: 'bench', kind: 'auto', title: 'a read-back state with no error', do: 'The runner waits for a state.', pass: 'the state has a status, joint readings (or polling for the relay) and no error',
            async run(ctx) { const s = await ctx.waitState(x => x.status && !/error|unknown/i.test(String(x.status)), 30000, 'a healthy state'); ctx.record({ idleBehaviour: `state ${s.status} at connect with nothing commanded` }); return { note: `${s.status} ${JSON.stringify(s.values ?? {})}` }; } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared limits', do: 'The runner checks the channel declares joint limits and speed caps.', pass: 'limits.joints and a speed cap are declared (the driver refuses beyond them)',
            async run(ctx) {
                const l = ctx.channel.limits ?? {};
                if (!Array.isArray(l.joints) || !l.joints.length)
                    fail('the channel declares no joint limits (channel.limits.joints)');
                ctx.record({ bounds: { joints: l.joints, speed: l.speed ?? 30, lineSpeed: l.lineSpeed ?? 100 }, units: 'degrees and mm', homing: 'the arm\'s own home (its controller\'s home command), read back by the driver' });
                return { note: `joint limits ${JSON.stringify(l.joints)}` };
            } },
        { id: 'refused-disarmed', level: 'bench', kind: 'auto', title: 'disarmed refuses motion', do: 'The runner commands a joint move before arming.', pass: 'refused', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: ctx.driver.id === 'xarm-tcp' ? 'joints' : 'pose', joints: [0, 0, 0, 0, 0, 0], pose: {} })) }; } },
        { id: 'arm-step', level: 'bench', kind: 'auto', title: 'a one-degree step out and back', do: 'Clear the arm\'s reach. The runner arms and moves one joint by a degree at a low speed and back.', pass: 'the read-back joint moves by the step (within 0.3 degree) and returns',
            async run(ctx) {
                if (ctx.driver.id !== 'xarm-tcp')
                    fail('this step is written for the xArm controller; the ESP32 arm reports no pose: attest its motion under the real-job step');
                const ok = await ctx.attest('The whole reach of the arm is clear. Arm and move joint 1 by one degree?');
                if (!ok.ok)
                    fail('the owner did not allow it');
                await ctx.arm();
                const i = ctx.option('joint', 1) - 1, d = ctx.option('degrees', 1), before = ctx.state().values[`j${i + 1}`];
                if (!num(before))
                    fail('no joint reading');
                const go = deg => { const joints = Array.from({ length: ctx.channel.axes ?? 6 }, (_, k) => ctx.state().values[`j${k + 1}`]); joints[i] = deg; return ctx.send({ verb: 'joints', joints, speed: 5 }); };
                await go(before + d);
                await ctx.waitState(s => sameWithin(s.values?.[`j${i + 1}`], before + d, 0.3) && /idle|stopped/i.test(String(s.status)), 30000, 'joint at the goal');
                await go(before);
                const back = await ctx.waitState(s => sameWithin(s.values?.[`j${i + 1}`], before, 0.3) && /idle|stopped/i.test(String(s.status)), 30000, 'joint back');
                return { note: `j${i + 1}: ${before} -> ${before + d} -> ${back.values[`j${i + 1}`]}` };
            } },
        STOP_IDLE, loss({ cable: 'unplug the arm controller\'s network cable', probe: { verb: 'clear' }, armFirst: true }),
        REAL_JOB('task (a pick and place, a trajectory)', ['Record payload and speed.'])
    ]
};

/**
 * Robots on their makers' own controllers (docs/devices.md § robots on their makers' protocols): Universal Robots over
 * RTDE and URScript, Franka over FCI, Unitree's SDK2 low level and a ROS 2 base through rosbridge. A command that
 * holds every joint at its declared home (or drives at zero) is what the runner sends where a step needs one.
 */
const stillCommand = ctx => {
    const joints = ctx.channel.joints ?? [];
    if (ctx.driver.id === 'ros2-rosbridge')
        return { verb: 'drive', linear: 0, angular: 0, durationMs: 100 };
    if (ctx.driver.id === 'unitree-sdk2-rosbridge')
        return { verb: 'targets', targets: Object.fromEntries(joints.map(j => [j.name, { q: j.home ?? 0, dq: 0, kp: 0, kd: 0, tau: 0 }])) };
    return { verb: 'joints', joints: Object.fromEntries(joints.map(j => [j.name, j.home ?? 0])) };
};
const ROBOT = {
    id: 'robot-controllers', label: 'Robot controllers (Universal Robots RTDE, Franka FCI, Unitree SDK2, a ROS 2 base through rosbridge)',
    drivers: ['ur-rtde', 'franka-fci', 'unitree-sdk2-rosbridge', 'ros2-rosbridge'],
    record: ['firmware', 'bounds', 'units', 'idleBehaviour', 'interruption'],
    danger: 'This connects to a robot that can move with force. Its own emergency stop is in your hand for every step. A legged robot hangs in its gantry or lies on the ground; a mobile base stands on blocks with its wheels clear.',
    options: 'none',
    steps: [
        PHYSICAL[0], PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'controller and firmware', do: 'The runner connects; you read the controller and firmware versions from the robot\'s own screen or app.', pass: 'the version the driver read and the one you read are recorded',
            async run(ctx) { const fw = await ctx.ask(`Robot model, controller and firmware versions (the driver read: ${ctx.identified() ?? 'nothing'})`); if (!fw)
                fail('no version recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'state', level: 'bench', kind: 'auto', title: 'a read-back state with no error', do: 'The runner waits for a state.', pass: 'the state has a status and joint readings, and no error; a declared joint the driver does not read (the G1-Dex3\'s hands) is named in the note',
            async run(ctx) {
                const names = (ctx.channel.joints ?? []).map(j => j.name);
                const s = await ctx.waitState(x => x.status && !/error|unknown/i.test(String(x.status)) && names.some(n => num(x.values?.[n])), 30000, 'a state with joint readings');
                const read = names.filter(n => num(s.values?.[n])), unread = names.filter(n => !read.includes(n));
                ctx.record({ idleBehaviour: `state ${s.status} at connect with nothing commanded` });
                return { note: `${s.status}: ${read.map(n => `${n} ${s.values[n]}`).join(', ')}${unread.length ? `; not read: ${unread.join(', ')}` : ''}` };
            } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared joints and limits', do: 'The runner checks that the channel declares a range for every joint that is not continuous, and its limits.', pass: 'every joint has min < max (or is continuous), and channel.limits is declared (the driver refuses beyond them, never clamps)',
            async run(ctx) {
                const joints = ctx.channel.joints ?? [], limits = ctx.channel.limits ?? {};
                const open = joints.filter(j => !j.continuous && !(num(j.min) && num(j.max) && j.min < j.max));
                if (!joints.length || open.length)
                    fail(`joints without a declared range: ${open.map(j => j.name).join(', ') || 'none declared'}`);
                if (!Object.keys(limits).length)
                    fail('the channel declares no limits (channel.limits)');
                ctx.record({ bounds: { joints: joints.map(j => [j.name, j.min ?? null, j.max ?? null]), limits }, units: ctx.channel.units ?? 'rad' });
                return { note: `limits ${JSON.stringify(limits)}` };
            } },
        { id: 'refused-disarmed', level: 'bench', kind: 'auto', title: 'disarmed refuses motion', do: 'The runner sends a command that holds the home pose (a base: drive at zero) before arming.', pass: 'refused', async run(ctx) { return { note: await ctx.refused(ctx.send(stillCommand(ctx))) }; } },
        { id: 'protective-stop', level: 'bench', kind: 'auto', title: 'a protective stop answers unarmed', do: 'The runner sends the protective stop with the session disarmed.', pass: 'the driver answers and says what it sent; the robot holds or stops as its manual says for that act',
            async run(ctx) { const r = await ctx.send({ verb: 'protective-stop' }); return { note: JSON.stringify(r ?? {}) }; } },
        STOP_IDLE, loss({ cable: 'unplug the robot\'s network cable (or the cable of the computer that runs its bridge)', probe: { verb: 'joints', joints: {} }, armFirst: true }),
        REAL_JOB('task (a supervised move, a short drive, a stand)', ['Record the payload, the speeds and the place.'])
    ]
};

/** Toy drones through an ESP32 serial link. Bench only ever means props off; hardware means a supervised tethered hover. */
const DRONE = {
    id: 'drones', label: 'Drones (WIFI_8K / E99 through the ESP32 link)',
    drivers: ['wifi8k-drone'],
    record: ['firmware', 'bounds', 'units', 'idleBehaviour', 'interruption'],
    danger: 'PROPELLERS OFF. At bench level the drone never flies: motors may spin up when takeoff is pulsed. Remove the propellers before running this.',
    options: 'ssid, password (in the driver config)',
    steps: [
        PHYSICAL[0],
        { id: 'props-off', level: 'bench', kind: 'attest', title: 'propellers removed', do: 'Take the propellers off the drone and put it on a table.', pass: 'you say so', async run(ctx) { const ok = await ctx.attest('The propellers are OFF the drone.'); if (!ok.ok)
                fail('propellers are on: this check cannot be made'); return { note: 'propellers off (attested)' }; } },
        { id: 'identify', level: 'bench', kind: 'auto', title: 'link firmware and the drone', do: 'You type the ESP32 link firmware and the drone model.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('ESP32 link firmware (esp32_drone_link version) and the drone model'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'join', level: 'bench', kind: 'auto', title: 'the link joins the drone\'s network', do: 'The runner opens the session.', pass: 'the link reports READY (joined), never a position', async run(ctx) { const s = await ctx.waitState(x => /ready|joined/i.test(String(x.status ?? '')) || /READY/.test(JSON.stringify(ctx.records.slice(-20))), 30000, 'the link ready'); return { note: String(s.status) }; } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'no control packet before arming', do: 'The runner sends sticks before arming.', pass: 'refused', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'sticks', sticks: { roll: 0, pitch: 0, throttle: 0.2, yaw: 0 } })) }; } },
        { id: 'stop-emergency', level: 'bench', kind: 'auto', title: 'emergency and stop never throw and cut throttle', do: 'The runner arms, sends sticks, then emergency, then stop.', pass: 'both answer; after them sticks are refused until re-armed',
            async run(ctx) {
                await ctx.arm();
                await ctx.send({ verb: 'sticks', sticks: { roll: 0, pitch: 0, throttle: 0, yaw: 0 } });
                await ctx.send({ verb: 'emergency' });
                await ctx.stop();
                const m = await ctx.refused(ctx.send({ verb: 'sticks', sticks: { roll: 0, pitch: 0, throttle: 0.2, yaw: 0 } }));
                return { note: `after emergency and stop: ${m}` };
            } },
        { id: 'deadman', level: 'bench', kind: 'attest', title: 'sticks decay to centre when commands stop', do: 'Arm, send a stick command once, then send nothing. Watch the remote/link indicator or the motors\' commanded state (props still off).', pass: 'within the deadman time (default 0.5 s) the commanded sticks return to centre', async run(ctx) { const ok = await ctx.attest('After one stick command and then silence, did the sticks return to centre within about half a second?'); if (!ok.ok)
                fail(ok.note ?? 'the deadman did not act'); ctx.record({ bounds: 'sticks -1..1 clamped by the driver; deadman 500 ms', units: 'normalized sticks', idleBehaviour: 'no packets before arming; sticks decay to centre without commands' }); return { note: ok.note ?? 'decayed' }; } },
        loss({ cable: 'unplug the ESP32 link\'s USB cable', probe: null }),
        { id: 'tethered-hover', level: 'hardware', kind: 'attest', title: 'a supervised tethered hover', do: 'Outdoors or in a cleared room, propellers on, on a tether, with a person ready to cut power: arm, take off, hold a hover for ten seconds, land.', pass: 'it lifts, holds, lands, and emergency cuts the motors; you record the room, the tether and the battery', async run(ctx) { const a = await ctx.attest('Did the tethered hover, landing and emergency cut all behave as expected?'); if (!a.ok)
                fail(a.note ?? 'not as expected'); return { note: a.note ?? 'ok' }; } }
    ]
};

/** Phones through the BLE HID relay (an ESP32 that is a mouse and keyboard the phone trusts). */
const HID = {
    id: 'hid-relay', label: 'BLE HID relay (ESP32) for phones',
    drivers: ['ble-hid-relay'],
    record: ['firmware', 'bounds', 'units', 'idleBehaviour', 'interruption'],
    danger: 'The relay clicks and types on the phone it is paired with. Use a phone with nothing on it that matters, on a harmless screen.',
    options: '',
    steps: [
        PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'relay firmware and the phone', do: 'You type the relay firmware and the phone model and OS.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Relay firmware version, phone model and OS version'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw, units: 'pixels of the paired screen', bounds: 'the phone\'s screen; the relay moves relative to the pointer it reports' }); return { note: fw }; } },
        { id: 'paired', level: 'bench', kind: 'auto', title: 'paired', do: 'Pair the phone with the relay.', pass: 'the state says paired', async run(ctx) { const s = await ctx.waitState(x => /^paired/i.test(String(x.status ?? '')), 90000, 'paired'); ctx.record({ idleBehaviour: 'paired and silent: no input until commanded' }); return { note: s.status }; } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'input refused before arming', do: 'The runner sends a click before arming.', pass: 'refused', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'click' })) }; } },
        { id: 'input', level: 'bench', kind: 'auto', title: 'pointer and text reach the phone', do: 'Open a notes app on the phone. The runner arms, moves the pointer, taps and types a word.', pass: 'you see the pointer move, the tap land and the word typed',
            async run(ctx) {
                await ctx.arm();
                await ctx.send({ verb: 'move', dx: 40, dy: 40 });
                await ctx.send({ verb: 'click' });
                await ctx.send({ verb: 'type', text: 'commissioning' });
                const seen = await ctx.attest('Did the pointer move, the tap land and the word "commissioning" get typed on the phone?');
                if (!seen.ok)
                    fail(seen.note ?? 'not seen on the phone');
                return { note: seen.note ?? 'seen' };
            } },
        { id: 'stop-release', level: 'bench', kind: 'auto', title: 'stop releases buttons', do: 'The runner presses a button down, then stops.', pass: 'no button stays pressed', async run(ctx) { await ctx.send({ verb: 'down' }); await ctx.stop(); const ok = await ctx.attest('After stop, is no button held down on the phone?'); if (!ok.ok)
                fail('a button stayed down'); return { note: 'released' }; } },
        loss({ cable: 'switch off the relay (or move it out of range of the phone)', probe: null }),
        REAL_JOB('phone task (an app flow, a test run)', ['Record the phone, the app and what was tapped.'])
    ]
};

/** A computer driven from here: its screen and input (computer use), a browser tab over CDP, a terminal, a notebook kernel. */
const COMPUTER = {
    id: 'computers', label: 'Computers (screen and input, browser tab over CDP, terminal, notebook kernel)',
    drivers: ['computer', 'cdp-tab', 'pty-shell', 'cloud-shell', 'python-kernel', 'computaco'],
    record: ['firmware', 'idleBehaviour'],
    danger: 'This types and clicks on, and runs commands on, the computer it is pointed at. Use a computer or account where that is harmless.',
    options: 'tab (for cdp-tab: a title part or id), text',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the computer and its software', do: 'You type the computer\'s OS and version, and the browser or shell version the driver talks to.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Computer, OS version, and the shell / browser / interpreter version this driver talks to'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'idle', level: 'bench', kind: 'auto', title: 'open, and nothing happens by itself', do: 'The runner opens the session.', pass: 'the state is open / connected and no input or output arrives unbidden for 5 s',
            async run(ctx) { const before = ctx.records.filter(r => r.src === 'device' && r.kind !== 'state').length; await ctx.sleep(ctx.option('stillMs', 5000)); const after = ctx.records.filter(r => r.src === 'device' && r.kind !== 'state').length; if (after - before > 0 && ctx.driver.id !== 'pty-shell' && ctx.driver.id !== 'cloud-shell')
                fail(`${after - before} records arrived unbidden`); ctx.record({ idleBehaviour: 'open and silent: nothing sent or received without a command (a shell prints only its prompt)' }); return { note: `${after - before} unbidden records` }; } },
        { id: 'works', level: 'bench', kind: 'auto', title: 'a command does what it says', do: 'The runner does the driver\'s smallest real action and reads it back.', pass: 'shell: an echoed marker comes back; kernel: 6 * 7 is 42; cdp: the tab\'s title reads back; computer: a frame comes back and you see the pointer move',
            async run(ctx) {
                if (ctx.driver.id === 'pty-shell' || ctx.driver.id === 'cloud-shell') {
                    const marker = `commissioning-${Date.now()}`;
                    // A leading space: a shell that ignores space-led lines (bash's HISTCONTROL=ignorespace, zsh's
                    // HIST_IGNORE_SPACE) keeps the marker out of the person's history.
                    await ctx.send({ verb: 'input', data: ` echo ${marker}\n` });
                    await ctx.waitOutput?.(marker, 10000);
                    return { note: 'the marker came back' };
                }
                if (ctx.driver.id === 'python-kernel') {
                    const r = await ctx.send({ verb: 'execute', code: '6 * 7' });
                    if (!r.outputs?.some(o => o.kind === 'result' && o.value === '42'))
                        fail(`6 * 7 gave ${JSON.stringify(r.outputs)}`);
                    return { note: '6 * 7 = 42' };
                }
                if (ctx.driver.id === 'cdp-tab') {
                    await ctx.arm();
                    const s = await ctx.waitState(x => x.title !== undefined || x.url, 15000, 'the tab\'s url');
                    return { note: `tab ${s.url ?? ''} ${s.title ?? ''}` };
                }
                const shot = await ctx.send({ verb: 'screenshot' });
                if (!shot?.frame?.width)
                    fail('no frame came back');
                await ctx.arm();
                await ctx.send({ verb: 'move', x: Math.round(shot.frame.width / 2), y: Math.round(shot.frame.height / 2) });
                const ok = await ctx.attest('Did the pointer move to the middle of the screen?');
                if (!ok.ok)
                    fail('no pointer motion seen');
                return { note: 'pointer moved (attested)' };
            } },
        STOP_IDLE,
        REAL_JOB('task on the computer (a session, a notebook, a page flow)', ['Record what was run and where.'])
    ]
};

/** An iPhone or iPad over WebDriverAgent (docs/ios-control.md): the computer-use vocabulary on a touch screen. */
const IOS = {
    id: 'ios-wda', label: 'iPhone or iPad (WebDriverAgent over USB)',
    drivers: ['ios-wda'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'This taps and types on the phone WebDriverAgent runs on. Use a phone with nothing on it that matters, on a harmless screen.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the phone and WebDriverAgent', do: 'You type the phone model, the iOS version, the WebDriverAgent version and the go-ios version.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Phone model, iOS version, WebDriverAgent version, go-ios version'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw, idleBehaviour: 'open and silent: nothing sent without a command' }); return { note: fw }; } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'input refused before arming', do: 'The runner takes a frame, then sends a tap before arming.', pass: 'the frame comes back; the tap is refused', async run(ctx) { const shot = await ctx.send({ verb: 'screenshot' }); if (!shot?.frame?.width)
                fail('no frame came back'); return { note: await ctx.refused(ctx.send({ verb: 'click', x: 1, y: 1 })) }; } },
        { id: 'input', level: 'bench', kind: 'auto', title: 'the home button reaches the phone', do: 'Open any app on the phone. The runner arms and presses home.', pass: 'you see the home screen',
            async run(ctx) {
                await ctx.arm();
                await ctx.send({ verb: 'key', key: 'home' });
                const seen = await ctx.attest('Does the phone show its home screen?');
                if (!seen.ok)
                    fail(seen.note ?? 'not seen on the phone');
                return { note: seen.note ?? 'seen' };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the phone\'s USB cable (or stop go-ios forwarding)', probe: null }),
        REAL_JOB('phone task (an app flow, a test run)', ['Record the phone, the app and what was tapped.'])
    ]
};

/** An Android phone, tablet or emulator over adb (docs/android-control.md): the computer-use vocabulary on a touch screen. */
const ANDROID = {
    id: 'android-adb', label: 'Android phone or emulator (adb)',
    drivers: ['android-adb'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'This taps and types on the phone adb reaches. Use a phone or an emulator with nothing on it that matters, on a harmless screen.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the phone and adb', do: 'You type the phone model (or the emulator and its system image), the Android version and the adb version.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Phone model or emulator image, Android version, adb version'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw, idleBehaviour: 'open and silent: nothing sent without a command' }); return { note: fw }; } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'input refused before arming', do: 'The runner takes a frame, then sends a tap before arming.', pass: 'the frame comes back; the tap is refused', async run(ctx) { const shot = await ctx.send({ verb: 'screenshot' }); if (!shot?.frame?.width)
                fail('no frame came back'); return { note: await ctx.refused(ctx.send({ verb: 'click', x: 1, y: 1 })) }; } },
        { id: 'input', level: 'bench', kind: 'auto', title: 'the home button reaches the phone', do: 'Open any app on the phone. The runner arms and presses home.', pass: 'you see the home screen',
            async run(ctx) {
                await ctx.arm();
                await ctx.send({ verb: 'key', key: 'home' });
                const seen = await ctx.attest('Does the phone show its home screen?');
                if (!seen.ok)
                    fail(seen.note ?? 'not seen on the phone');
                return { note: seen.note ?? 'seen' };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the phone\'s USB cable (or stop the emulator\'s adb link: adb disconnect)', probe: null }),
        REAL_JOB('phone task (an app flow, a test run)', ['Record the phone, the app and what was tapped.'])
    ]
};

/** SCPI bench instruments over a LAN socket (RIGOL DP832 supply and DS1054Z scope, Siglent SDG1032X generator). */
const SCPI = {
    id: 'scpi-instruments', label: 'SCPI bench instruments over LAN (supplies, scopes, generators)',
    drivers: ['scpi-tcp'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'A supply output can power what is wired to it. Disconnect every load from the outputs before you start; the runner reads only, then sends one OUTP OFF.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the instrument says who it is', do: 'The runner asks *IDN? and shows the reply.', pass: 'you confirm the maker, model, serial and firmware are the instrument on the bench',
            async run(ctx) {
                const out = await ctx.send({ text: '*IDN?' });
                const idn = String((out?.replies ?? [out?.reply ?? '']).flat().join(' ')).trim();
                if (!idn)
                    fail('no identity came back');
                const seen = await ctx.attest(`Is "${idn}" the instrument on the bench?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this instrument');
                ctx.record({ firmware: idn, idleBehaviour: 'nothing changes on the instrument until a command that is not a query is sent while armed' });
                return { note: idn };
            } },
        STOP_IDLE,
        // The rating is the driver's first line and the instrument's own protection the second (protocols/scpi.js).
        { id: 'bounds', level: 'bench', kind: 'auto', title: 'a set point above the output rating is refused, unsent', do: 'With no load on the outputs, the runner asks the supply for one volt above the first output\'s rating.', pass: 'the driver refuses it and names the rating; an instrument with no output rating has nothing to hold',
            async run(ctx) {
                const outputs = ctx.channel?.limits?.outputs ?? RATINGS[ctx.session?.identity?.model];
                if (!outputs)
                    return { note: 'this instrument declares no output rating, so no set point can be held to one' };
                const [output, rating] = Object.entries(outputs)[0];
                const line = `APPL ${output},${rating.volt + 1},0`, message = await ctx.refused(ctx.send({ text: line }));
                if (!/rating|not sent/i.test(message))
                    fail(`it was refused, but not for the rating: ${message}`);
                ctx.record({ bounds: `${line} refused: ${message}` });
                return { note: `${output} is rated 0..${rating.volt} V; one volt more is refused` };
            } },
        // A written line is an ack from the socket, not from the instrument: its own queue says whether it took the line.
        { id: 'errors', level: 'bench', kind: 'auto', title: 'the instrument reports no error', do: 'The runner reads the instrument\'s own error queue (`SYST:ERR?`).', pass: 'the queue holds no error (code 0)',
            async run(ctx) {
                const out = await ctx.send({ text: 'SYST:ERR?' });
                const reply = String(out?.reply ?? '').trim();
                if (!/^[+-]?0\b/.test(reply))
                    fail(`the instrument holds an error: ${reply || 'no reply'}`);
                return { note: reply };
            } },
        loss({ cable: 'unplug the instrument\'s LAN cable', probe: { text: '*IDN?' }, probeFirst: true }),
        REAL_JOB('bench measurement (a supply set point, a scope capture or a generator waveform)', ['Record the instrument, the settings and what was measured.'])
    ]
};

/**
 * Lab shakers on QInstruments' RS-232 command set (the BioShake 3000-T and Q1): the device's own version, a shake with
 * no plate that its own speed reading confirms, a speed past its range refused unsent, and its stop.
 */
const SHAKERS = {
    id: 'lab-shakers', label: 'Lab plate shakers (QInstruments BioShake, RS-232 command set)',
    drivers: ['bioshake-serial'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'The shaker moves its plate holder in an orbit and can heat (the Q1 also cools). Start with no plate, no adapter load and no liquid on it, keep fingers clear of the plate lock, and keep its power switch in reach.',
    options: 'rpm (the speed of the empty shake; default 300)',
    steps: [
        { ...PHYSICAL[0], do: 'Put a hand on the shaker\'s power switch (or its supply\'s plug). Switch it off once with nothing running, then on again and wait for its boot (about 30 s on a 3000-T, 5 s on a Q1).', pass: 'it stops and goes dark as its manual says, and you can reach it while operating the shaker from this computer' },
        PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the shaker says what it is', do: 'The runner shows what `version` and `getSerial` answered when the session opened.', pass: 'you confirm the model, firmware and serial are the shaker on the bench',
            async run(ctx) {
                const id = ctx.identified();
                if (!id)
                    fail('the session logged no identity');
                const seen = await ctx.attest(`Is "${id}" the shaker on the bench (its label names the serial)?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this shaker');
                ctx.record({ firmware: id });
                return { note: id };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a new session shakes nothing until someone arms it', do: 'The runner asks for a shake before arming.', pass: 'the shake is refused until the session is armed', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'shake', rpm: ctx.option('rpm', 300) })) }; } },
        { id: 'bounds', level: 'bench', kind: 'auto', title: 'a speed past the range is refused, unsent', do: 'The runner arms and asks for 100 rpm more than the device\'s range allows.', pass: 'the driver refuses it and names the range; the shaker does not move',
            async run(ctx) {
                const top = ctx.records.find(r => r.status === 'connected')?.ranges?.rpm?.[1];
                if (!num(top))
                    fail('the session read no speed range from the shaker');
                await ctx.arm();
                const message = await ctx.refused(ctx.send({ verb: 'shake', rpm: top + 100 }));
                if (!/outside/.test(message))
                    fail(`it was refused, but not for the range: ${message}`);
                return { note: message };
            } },
        { id: 'shake', level: 'bench', kind: 'auto', title: 'an empty shake that its own speed reading confirms, then stop', do: 'With nothing on the shaker, the runner arms, shakes at the option rpm, reads the speed back, then stops.', pass: 'the shaker reports running near the target speed, and after stop it reports stopped at home (state 3)',
            async run(ctx) {
                const ok = await ctx.attest('Nothing is on the shaker and hands are clear. Shake it empty now?');
                if (!ok.ok)
                    fail('the owner did not allow the shake');
                const rpm = ctx.option('rpm', 300);
                await ctx.arm();
                await ctx.send({ verb: 'shake', rpm });
                await ctx.sleep(ctx.option('spinUpMs', 8000));
                const read = await ctx.send({ verb: 'read' });
                const actual = read?.state?.shake?.actualRpm;
                if (!num(actual) || Math.abs(actual - rpm) > rpm * 0.1)
                    fail(`the shaker reports ${actual} rpm, not near ${rpm}`);
                ctx.measure('actualRpm', actual, 'rpm');
                await ctx.stop();
                const after = await ctx.waitState(x => x.status === 'stopped', 15000, 'the shaker stopped at home');
                ctx.record({ idleBehaviour: `disarmed at connect; after stop: ${after.status}${after.lock ? `, plate lock ${after.lock}` : ''}` });
                return { note: `${actual} rpm at a ${rpm} rpm target; stopped` };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the shaker\'s USB-serial adapter (or its RS-232 cable)', probe: { verb: 'read' }, probeFirst: true }),
        REAL_JOB('plate shake (a sealed plate at the speed, time and temperature your protocol names)', ['Look at the seal and the wells: no spill, no cross-well splash.'])
    ]
};

/** Plate readers on PyLabRobot's Byonoy HID reports (the Absorbance 96): identity, the reference, one plate read. */
const READERS = {
    id: 'plate-readers', label: 'Plate readers (Byonoy Absorbance 96, USB HID)',
    drivers: ['byonoy-hid'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'The reader moves nothing and heats nothing: it shines light through a plate. Take the reference with the plate slot empty, then read a plate whose absorbance you know (a calibration plate, or water).',
    options: 'wavelength (nm, one the reader lists; default the first)',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the reader says what it is', do: 'The runner shows the identity fields the reader answered when the session opened.', pass: 'you confirm the maker, name and serial are the reader on the bench',
            async run(ctx) {
                const id = ctx.identified();
                if (!id)
                    fail('the session logged no identity');
                const seen = await ctx.attest(`Is "${id}" the reader on the bench?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this reader');
                ctx.record({ firmware: id, idleBehaviour: 'nothing is read until a reference or read-plate is sent; a reading moves nothing' });
                return { note: id };
            } },
        { id: 'reference', level: 'bench', kind: 'auto', title: 'the reference reading, with the slot empty', do: 'Leave the plate slot empty. The runner takes the reference reading at 660 nm.', pass: 'the reading answers 96 values and the reader reports no error',
            async run(ctx) {
                const ok = await ctx.attest('Is the plate slot empty?');
                if (!ok.ok)
                    fail('the slot is not empty');
                const out = await ctx.send({ verb: 'reference' });
                if (out?.status !== 'read')
                    fail(out?.note ?? `the reference answered ${out?.status}`);
                return { note: 'reference read, no firmware error' };
            } },
        { id: 'read', level: 'bench', kind: 'auto', title: 'a plate of known absorbance reads as known', do: 'Put the known plate in. The runner reads it at the option wavelength.', pass: '96 finite values come back, and the wells you know read within the tolerance you set',
            async run(ctx) {
                const ok = await ctx.attest('Is the known plate in the slot, A1 at its mark?');
                if (!ok.ok)
                    fail('no plate in the slot');
                const nm = ctx.option('wavelength', ctx.records.find(r => r.status === 'connected')?.wavelengths?.[0]);
                const out = await ctx.send({ verb: 'read-plate', wavelength: nm });
                const values = (out?.values ?? []).flat();
                if (out?.status !== 'read' || values.length !== 96 || !values.every(num))
                    fail(out?.note ?? 'the reading did not answer 96 values');
                const seen = await ctx.attest(`A1 reads ${values[0].toFixed(3)} and H12 ${values[95].toFixed(3)} at ${nm} nm. Are those the plate's values, within your tolerance?`);
                if (!seen.ok)
                    fail(seen.note ?? 'the values are not the plate\'s');
                return { note: `${nm} nm: A1 ${values[0].toFixed(3)}, H12 ${values[95].toFixed(3)}` };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the reader\'s USB cable', probe: { verb: 'status' } }),
        REAL_JOB('plate reading (your assay\'s plate at its wavelength)', ['Compare the blanks and the controls with what the assay expects.'])
    ]
};

/** Liquid-handling robots on the Opentrons HTTP API (the Flex): a run that only homes and waits, paused and stopped. */
const LIQUID_HANDLERS = {
    id: 'liquid-handlers', label: 'Liquid-handling robots (Opentrons Flex, robot-server HTTP API)',
    drivers: ['opentrons-http'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'The Flex moves its gantry, its pipettes and its gripper fast. Close its window, keep hands out of the deck, and keep its emergency stop pendant in reach. Water only; no biological material.',
    options: '',
    steps: [
        { ...PHYSICAL[0], do: 'Put a hand on the Flex\'s emergency stop pendant. Press it once with nothing running, then release it and clear the stop on the touchscreen.', pass: 'it stops the robot as its manual says, and you can reach it while operating the robot from this computer' },
        { ...PHYSICAL[1], do: 'The deck is empty: no labware, no tip racks, no liquid, nothing on the gantry\'s path.' },
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the robot says what it is', do: 'The runner shows what /health answered when the session opened.', pass: 'you confirm the name, robot model and serial are the Flex on the bench',
            async run(ctx) {
                const id = ctx.identified();
                if (!id)
                    fail('the session logged no identity');
                const seen = await ctx.attest(`Is "${id}" the Flex on the bench?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this robot');
                ctx.record({ firmware: id });
                return { note: id };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a new session runs nothing until someone arms it', do: 'The runner starts a protocol before arming.', pass: 'the run is refused until the session is armed', async run(ctx) { return { note: await ctx.refused(ctx.run(HOME_AND_WAIT, { name: 'commissioning home and wait' })) }; } },
        { id: 'run-pause-stop', level: 'bench', kind: 'auto', title: 'a run that only homes and waits: played, paused, stopped', do: 'With the deck empty and the window closed, the runner arms and runs a protocol that homes and waits 30 s; it pauses it, then stops it.', pass: 'the robot reports running, then paused, then stopped, each from its own run status',
            async run(ctx) {
                const ok = await ctx.attest('The deck is empty and the window closed. Home the Flex now?');
                if (!ok.ok)
                    fail('the owner did not allow the run');
                await ctx.arm();
                await ctx.run(HOME_AND_WAIT, { name: 'commissioning home and wait' });
                await ctx.waitState(x => x.status === 'running', 30000, 'the run running');
                await ctx.send({ verb: 'pause' });
                await ctx.waitState(x => x.status === 'paused', 30000, 'the run paused');
                await ctx.send({ verb: 'stop' });
                const after = await ctx.waitState(x => x.status === 'stopped', 60000, 'the run stopped');
                ctx.record({ idleBehaviour: `disarmed at connect; a run plays only when armed and confirmed; after stop the run is ${after.status}` });
                return { note: 'running → paused → stopped' };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the Flex\'s Ethernet cable (or switch off its Wi-Fi network)', probe: { verb: 'status' } }),
        REAL_JOB('liquid transfer (the water transfer the bio exporter writes for the Flex)', ['Weigh the destination plate, or read it, against the volumes the protocol moved.'])
    ]
};
/** The commissioning protocol: what Opentrons' own integration test runs (wait_for_resume_stop_papi.py), without the lights. */
const HOME_AND_WAIT = 'from opentrons.protocol_api import ProtocolContext\n\nmetadata = {"protocolName": "commandagi commissioning: home and wait"}\nrequirements = {"robotType": "Flex", "apiLevel": "2.15"}\n\n\ndef run(ctx: ProtocolContext) -> None:\n    ctx.home()\n    ctx.delay(seconds=30)\n';

/**
 * MTConnect agents (ANSI/MTC1.4, docs/devices.md § MTConnect): a machine's agent over HTTP. Read only: the session has no
 * send, so nothing here reaches the machine; the checks are that what the agent says is the machine on the floor.
 */
const MTCONNECT = {
    id: 'mtconnect-agents', label: 'MTConnect agents (a machine tool\'s agent over HTTP, read only)',
    drivers: ['mtconnect-http'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'This driver only reads the agent: it sends nothing to the machine. Stay out of the machine\'s work area while it runs, as its own guarding requires.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the agent names this machine', do: 'The runner shows the device and the agent the session read; you compare them with the machine\'s plate and its controller.', pass: 'you confirm the device\'s uuid names the machine on the floor',
            async run(ctx) {
                const s = await ctx.waitState(x => x.status === 'connected' && x.device, 30000, 'the connected state naming the device');
                const seen = await ctx.attest(`Is device "${s.device}" (agent ${s.agent ?? '?'}, MTConnect ${s.version ?? '?'}) the machine on the floor?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this machine');
                ctx.record({ firmware: `${s.device} · MTConnect agent ${s.version ?? '?'} (${s.agent ?? '?'})`, idleBehaviour: 'read-only: no command reaches the machine; the session reads current, then samples in sequence' });
                return { note: s.device };
            } },
        { id: 'read-only', level: 'bench', kind: 'auto', title: 'the session takes no command', do: 'The runner asks the session to send a command.', pass: 'it is refused, and nothing is sent', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'start' })) }; } },
        { id: 'sequences', level: 'bench', kind: 'auto', title: 'observations arrive in the agent\'s order, with its own times', do: 'The runner waits for two observations and shows their sequences and timestamps; you compare one value with the controller\'s screen.', pass: 'the second sequence is above the first, each has the agent\'s timestamp, and the value is the one the controller shows',
            async run(ctx) {
                const a = await ctx.waitState(x => Number.isInteger(x.sequence), 60000, 'a first observation');
                const b = await ctx.waitState(x => Number.isInteger(x.sequence) && x.sequence > a.sequence, 120000, 'a later observation');
                if (!b.timestamp)
                    fail('an observation came with no timestamp');
                const seen = await ctx.attest(`Does the controller show ${b.name ?? b.item} = ${JSON.stringify(b.value)} (at ${b.timestamp})?`);
                if (!seen.ok)
                    fail(seen.note ?? 'the value is not the controller\'s');
                return { note: `${a.sequence} → ${b.sequence}` };
            } },
        loss({ cable: 'unplug the agent\'s network cable (or stop the agent)', probe: null }),
        REAL_JOB('monitored job (a program the machine runs while the session reads it)', ['Compare the run\'s execution and part count with the controller\'s own.'])
    ]
};

/**
 * OPC UA servers (IEC 62541, docs/devices.md § OPC UA): a machine's controller. Writes and method calls change the
 * machine, so the session opens disarmed and the safing methods the channel declares are what stop calls.
 */
const OPCUA = {
    id: 'opcua-servers', label: 'OPC UA servers (a machine\'s controller over opc.tcp)',
    drivers: ['opcua-tcp'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'A write or a method call can start the machine. Clear its work area, keep its emergency stop in reach, and declare the method that stops it as safing on the channel before you arm.',
    options: 'node (the key of a node whose value the controller shows), write (a node key and value the machine takes safely with no load, as {"key": value})',
    steps: [
        PHYSICAL[0],
        PHYSICAL[1],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the server says what it is', do: 'The runner shows the server\'s BuildInfo; you compare it with the controller\'s own.', pass: 'you confirm the product and version are the controller on the bench',
            async run(ctx) {
                const s = await ctx.waitState(x => x.status === 'connected' && x.server !== undefined, 30000, 'the connected state naming the server');
                const seen = await ctx.attest(`Is "${s.server}" the controller on the bench?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this controller');
                ctx.record({ firmware: s.server, idleBehaviour: 'disarmed at connect: a write or a call is refused until armed; reads and the subscription go on' });
                return { note: s.server };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a new session writes nothing until someone arms it', do: 'The runner asks to write before arming.', pass: 'the write is refused and nothing is sent',
            async run(ctx) {
                const write = ctx.option('write', null);
                return { note: await ctx.refused(ctx.send({ verb: 'write', values: write ?? { [ctx.channel?.nodes?.find(n => n.write)?.key ?? 'node']: 0 } })) };
            } },
        { id: 'values', level: 'bench', kind: 'auto', title: 'the subscription reads the controller\'s own values', do: 'The runner waits for a value and shows it; you compare it with the controller\'s panel.', pass: 'the quality is Good and the value is the one the panel shows',
            async run(ctx) {
                const key = ctx.option('node', null);
                const s = await ctx.waitState(x => x.node && (!key || x.node === key) && x.quality === 'Good', 60000, 'a Good value');
                const seen = await ctx.attest(`Does the controller show ${s.node} = ${JSON.stringify(s.value)}?`);
                if (!seen.ok)
                    fail(seen.note ?? 'the value is not the controller\'s');
                return { note: `${s.node} = ${JSON.stringify(s.value)}` };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the controller\'s network cable', probe: { verb: 'read' }, armFirst: true }),
        REAL_JOB('machine cycle started by a method call and watched through the subscription', ['Record the method, its inputs and what the controller showed.'])
    ]
};

/**
 * Label printers that take Brother's QL raster commands over TCP (the QL-820NWB): the printer's own status names the
 * model and the loaded roll, one bin label is printed from lines of text, and the printer's status frame, not a reply,
 * says the label is done.
 */
const LABEL = {
    id: 'label-printers', label: 'Label printers (Brother QL raster over TCP)',
    drivers: ['brother-ql-tcp'],
    record: ['firmware', 'media', 'idleBehaviour', 'interruption'],
    danger: 'The printer feeds and cuts a label, and its cutter is sharp: keep fingers and cables out of the slot while it prints. Nothing here heats. Load the roll before you start, and catch the first label as it comes out.',
    options: 'lines (the label\'s text, one per line; default "A01"), scale (dots a font pixel is drawn at, 1..32)',
    steps: [
        PHYSICAL[0],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the model and the roll it holds', do: 'The runner asks the printer for its status; you read the model on its own display and the roll\'s name on its box.', pass: 'the status\'s model code is the printer on the bench, and the media it reports (type, width) is the roll you loaded',
            async run(ctx) {
                const status = ctx.identified() ?? await ctx.ask('The model the printer shows on its display (for example QL-820NWB)');
                if (!status)
                    fail('no model recorded');
                const s = ctx.state();
                const seen = await ctx.attest(`Is this the printer on the bench (${status}), and the roll you loaded (${JSON.stringify(s?.media ?? 'as its status reports')})?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this printer or roll');
                ctx.record({ firmware: status, media: `the roll the printer's own status reports: ${JSON.stringify(s?.media ?? null)}` });
                return { note: status };
            } },
        { id: 'media', level: 'bench', kind: 'auto', title: 'the media the printer reports is the roll that is in it', do: 'The runner reads the media type, width and length from the printer\'s status. Look at the roll in the printer.', pass: 'no "no media" error, and the width and type match the roll you see',
            async run(ctx) {
                const s = await ctx.waitState(x => x.media && x.status !== 'unknown', 30000, 'a state record naming the media');
                if (s.media.type === 'none')
                    fail('the printer reports no media: load the roll and run this again');
                if (s.errors?.length)
                    fail(`the printer reports ${s.errors.join(', ')}`);
                ctx.record({ media: `${s.media.widthMm} mm ${s.media.type}${s.media.lengthMm ? ` of ${s.media.lengthMm} mm` : ''}` });
                return { note: `${s.media.widthMm} mm ${s.media.type}` };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'a new session prints nothing until someone arms it', do: 'The runner asks to print a label before arming.', pass: 'the job is refused until the session is armed', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'print', lines: [ctx.option('lines', 'A01')] })) }; } },
        { id: 'print', level: 'bench', kind: 'auto', title: 'one label prints, and the printer says it is done', do: 'With a person watching the slot, the runner arms and prints one label.', pass: 'the runner records the job before it sends a byte, the printer\'s own printing-completed status is recorded, and the label comes out of the slot',
            async run(ctx) {
                const ok = await ctx.attest('A person is at the printer, clear of the cutter. Arm and print one label now?');
                if (!ok.ok)
                    fail('the owner did not allow a label to print');
                await ctx.arm();
                const sent = await ctx.send({ verb: 'print', lines: [ctx.option('lines', 'A01')], ...(ctx.option('scale', null) ? { scale: ctx.option('scale', null) } : {}) });
                const done = ctx.records.find(r => r.src === 'device' && r.kind === 'reply' && /printing completed/.test(String(r.text ?? '')));
                if (!done)
                    fail('the printer never reported printing completed: whether the label printed is unknown');
                const seen = await ctx.attest('Did one label come out of the slot?');
                if (!seen.ok)
                    fail(seen.note ?? 'no label came out');
                ctx.record({ idleBehaviour: 'disarmed at connect: a job is refused until armed; the printer reports printing, then printing completed, in its own status frames' });
                return { note: String(sent?.text ?? done.text) };
            } },
        STOP_IDLE,
        loss({ cable: 'unplug the printer\'s network cable', probe: { verb: 'status' }, probeFirst: true }),
        REAL_JOB('bin label (one for the component drawers, bin A01)', ['Read the label: the bin code and its contents are what you typed, and it is legible at arm\'s length.'])
    ]
};

/**
 * Soldering irons that speak IronOS over Bluetooth LE (the PINE64 Pinecil V2). Read-only: the driver has no send and no
 * arm, so nothing here heats an iron; a person holds it.
 */
const IRON = {
    id: 'soldering-irons', label: 'Soldering irons (IronOS over Bluetooth LE)',
    drivers: ['ironos-ble'],
    record: ['firmware', 'bounds', 'idleBehaviour', 'interruption'],
    danger: 'The iron is hot and a person holds it. This driver only reads: nothing here heats it or changes a setting. Keep the tip in its stand, away from cables, and its cord out of the walkway.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the iron says which build it runs', do: 'The runner reads the build string the iron reports over Bluetooth, and you compare it with the one the iron shows in its own info menu.', pass: 'you confirm the build is the iron on the bench',
            async run(ctx) {
                const s = await ctx.waitState(x => x.identity, 30000, 'a state record naming the iron\'s build');
                const seen = await ctx.attest(`Is "${s.identity}"${s.serial ? ` (serial ${s.serial})` : ''} the build the iron on the bench shows in its own info menu?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not this iron');
                ctx.record({ firmware: `${s.identity}${s.serial ? ` · serial ${s.serial}` : ''}`, idleBehaviour: 'read-only: no command reaches the iron. It heats only from its own button, in a person\'s hand, and this session cannot change its temperature' });
                return { note: s.identity };
            } },
        { id: 'read-only', level: 'bench', kind: 'auto', title: 'the session takes no command', do: 'The runner asks the session to send a command to the iron.', pass: 'it is refused, and nothing is sent', async run(ctx) { return { note: await ctx.refused(ctx.send({ verb: 'setTemperature', c: 400 })) }; } },
        { id: 'readings', level: 'bench', kind: 'auto', title: 'the readings are the iron\'s own', do: 'The runner reads the iron twice, after its clock has advanced, and shows its tip temperature, set point, input voltage and operating mode.', pass: 'the tip temperature is above zero and no higher than the iron\'s own maximum; the set point is within that maximum; the iron\'s uptime advances between the two reads',
            async run(ctx) {
                const a = await ctx.waitState(x => x.values?.uptime_s > 0, 60000, 'a first state with the iron\'s uptime');
                const b = await ctx.waitState(x => x.values?.uptime_s > a.values.uptime_s, 60000, 'a second state, after the iron\'s clock advanced');
                const v = b.values;
                if (!(v.tip_c >= 0 && v.tip_c <= v.max_c))
                    fail(`the tip reads ${v.tip_c} °C and the iron\'s own maximum is ${v.max_c} °C`);
                if (!(v.setpoint_c > 0 && v.setpoint_c <= v.max_c))
                    fail(`the set point reads ${v.setpoint_c} °C, outside the iron\'s own maximum of ${v.max_c} °C`);
                ctx.record({ bounds: `the iron\'s own maximum is ${v.max_c} °C, set by its firmware; this driver changes nothing` });
                ctx.measure('tip temperature', v.tip_c, '°C');
                ctx.measure('set point', v.setpoint_c, '°C');
                ctx.measure('input voltage', v.input_v, 'V');
                return { note: `${b.status} · tip ${v.tip_c} °C of ${v.setpoint_c} °C · ${v.input_v} V · uptime ${a.values.uptime_s} s → ${v.uptime_s} s` };
            } },
        loss({ cable: 'switch the iron off (or move it out of Bluetooth range)', probe: null }),
        REAL_JOB('soldered joint (the iron\'s own readings while a person solders)', ['Record the joint, the wire and the tip temperature the run shows.'])
    ]
};

/** A phone's network as a path out (docs/sources.md § fetch paths): requests bound to its USB tether's interface. */
const TETHER = {
    id: 'usb-tether', label: 'Phone network through USB tethering',
    drivers: ['usb-tether'],
    record: ['firmware', 'idleBehaviour', 'interruption'],
    danger: 'Nothing moves. The runner fetches two small pages through the phone\'s mobile data, which the carrier may bill.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the phone, the carrier and the interface', do: 'You type the phone model, its OS version, the carrier and the interface name this computer gave the tether.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Phone model, OS version, carrier, tether interface'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw, idleBehaviour: 'nothing is sent until a fetch is asked for' }); return { note: fw }; } },
        { id: 'exit', level: 'bench', kind: 'auto', title: 'a fetch leaves from the carrier\'s address', do: 'The runner fetches the echo service through the tether and shows the address it saw.', pass: 'you confirm the address is the carrier\'s, not this computer\'s own network',
            async run(ctx) {
                const reply = await ctx.send({ url: 'https://api.ipify.org' });
                if (!reply?.exit || reply.exit === 'unknown')
                    fail('the echo service gave no address through the tether');
                const seen = await ctx.attest(`Is ${reply.exit} the carrier's address (not this computer's own network)?`);
                if (!seen.ok)
                    fail(seen.note ?? 'not the carrier\'s address');
                return { note: reply.exit };
            } },
        { id: 'interruption', level: 'bench', kind: 'auto', title: 'a lost tether sends nothing another way', do: 'When asked, unplug the phone\'s USB cable. The runner then asks for a fetch.', pass: 'the fetch is refused because the tether is down; nothing leaves by this computer\'s own route',
            async run(ctx) {
                const ok = await ctx.attest('Unplug the phone\'s USB cable NOW. Say yes once it is done.');
                if (!ok.ok)
                    fail('the tether was not cut: this check cannot be made');
                const message = await ctx.refused(ctx.send({ url: 'https://api.ipify.org' }));
                ctx.record({ interruption: `refused: ${message}` });
                return { note: message };
            } },
        REAL_JOB('monitor read through the phone (a source with via="phone" under the monitor grant)', ['Record the monitor, the records it appended and the exit their provenance names.'])
    ]
};

/** Cameras and microphones. */
const MEDIA = {
    id: 'media', label: 'Cameras and microphones (UVC, screen capture, microphone, browser tab)',
    drivers: ['uvc-camera', 'display-capture', 'microphone', 'cdp-screencast', 'lan-audio-push'],
    record: ['firmware', 'idleBehaviour'],
    danger: 'Nothing moves. The runner records for a few seconds.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the device', do: 'You type the camera or microphone model and its firmware or driver version.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Device model and firmware / driver version'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'frames', level: 'bench', kind: 'attest', title: 'frames arrive at the rate the channel declares', do: 'Open the stream for ten seconds in the workbench and read its frame count and rate in the stream viewer.', pass: 'frames arrive continuously, at the declared rate within 20%, with no gaps over a second', async run(ctx) { const a = await ctx.ask('Frames received and the rate over ten seconds (for example "148 frames, 14.8 fps")'); if (!a)
                fail('nothing recorded'); return { note: a }; } },
        { id: 'image', level: 'bench', kind: 'attest', title: 'the picture is right', do: 'Look at the live view.', pass: 'in focus, right way up, not black, colours plausible (or for a microphone: a clap shows as a peak)', async run(ctx) { const a = await ctx.attest('Is the picture (or sound) right?'); if (!a.ok)
                fail(a.note ?? 'no'); ctx.record({ idleBehaviour: 'streams only while opened; nothing is captured until a recording is started' }); return { note: a.note ?? 'ok' }; } },
        loss({ cable: 'unplug the camera or microphone\'s cable (or stop the stream at its source)', probe: null }),
        { id: 'recording', level: 'hardware', kind: 'attest', title: 'a real recording is kept and replays', do: 'Record a real stream into a run for a minute, then replay it in the run viewer.', pass: 'the recording plays back, complete, at the rate it was made; you record where it is and what it showed', async run(ctx) { const a = await ctx.attest('Did a real recording of a minute play back complete?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};

/**
 * The Centaur's leg bridge over USB, from the Jetson: four legs and their wheels on four CAN buses. Bench means the robot
 * on its stand, every wheel off the floor; hardware is a supervised gait or drive on the floor.
 */
const STEP_JOINT = 'FL_hip_pitch';
/** Every joint at rest for a step: damping only (kp 0; q inside its range, which kp 0 does not act on), but `joint` at `q` with a low gain. */
function stepTargets(ctx, joint, q) {
    const { joints } = centaurLimits(ctx.channel);
    return Object.fromEntries(CENTAUR_JOINTS.map(n => {
        const b = joints[n.slice(3)], read = ctx.state()?.values?.[n];
        // 1e-4 inside the range: the link carries f32, and a bound's own f32 may lie outside it.
        const rest = num(read) ? Math.min(b.q[1] - 1e-4, Math.max(b.q[0] + 1e-4, read)) : (b.q[0] + b.q[1]) / 2;
        return [n, n === joint ? { q, dq: 0, kp: Math.min(10, b.kp), kd: Math.min(1, b.kd), tau: 0 } : { q: rest, dq: 0, kp: 0, kd: Math.min(1, b.kd), tau: 0 }];
    }));
}
/** The bridge holds with damping 50 ms after its last target: a pose lasts only while targets keep coming. */
async function holdTargets(ctx, joint, q, ms) {
    const end = Date.now() + ms, every = Math.max(20, centaurLimits(ctx.channel).minIntervalMs);
    while (Date.now() < end) {
        await ctx.send({ verb: 'targets', joints: stepTargets(ctx, joint, q) });
        await ctx.sleep(every);
    }
}
const LEG_BRIDGE = {
    id: 'leg-bridges', label: 'Leg bridges (the CommandAGI Centaur leg bridge over USB)',
    drivers: ['centaur-link-serial'],
    record: ['firmware', 'bounds', 'units', 'homing', 'idleBehaviour', 'interruption'],
    danger: 'This arms the legs, moves one hip by a small step and back, and stops the robot. Put the robot on its stand with every wheel off the floor, and keep everybody out of reach of the legs. Keep a hand on the robot\'s emergency stop.',
    options: `joint (the joint to step, default ${STEP_JOINT}), step (rad, default 0.05)`,
    steps: [
        PHYSICAL[0],
        { id: 'on-stand', level: 'bench', kind: 'attest', title: 'on its stand, nobody near', do: 'Put the robot on its stand. No wheel touches the floor, and the legs can move freely. Nobody is within reach of the legs.', pass: 'you have looked, and say so' },
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the bridge and its firmware', do: 'The runner opens the session and reads the bridge\'s STATE. You type the bridge firmware\'s commit and the motors\' firmware (the CubeMars tool).', pass: 'a STATE frame arrives; the firmware is recorded',
            async run(ctx) {
                const s = await ctx.waitState(x => ['disarmed', 'holding', 'following', 'stopped'].includes(x.status), 10000, 'a STATE from the bridge');
                const fw = await ctx.ask('Bridge firmware commit (git describe of hardware/CommandAGI-Centaur-001/firmware) and the motors\' firmware versions');
                if (!fw)
                    fail('no firmware recorded');
                ctx.record({ firmware: fw });
                return { note: `${ctx.identified() ?? ''} · ${s.status}, power ${s.power}` };
            } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared bounds, interval, verbs and units', do: 'The runner checks that the channel declares a range and caps for every joint role, the knee\'s coupled limit, a minimum interval and its verbs.', pass: 'every role has q [min, max], dq, kp, kd and tau caps; minIntervalMs and verbs are declared',
            async run(ctx) {
                const l = centaurLimits(ctx.channel);
                ctx.record({ bounds: { ...l.joints, minIntervalMs: l.minIntervalMs, verbs: l.verbs }, units: 'joint space: rad, rad/s, N·m/rad, N·m·s/rad, N·m (the knee after its belt)', homing: 'no homing cycle: each motor keeps the zero that ZERO set at the CAD zero pose (legs straight down)' });
                return { note: Object.entries(l.joints).map(([r, b]) => `${r} ${b.q[0]}..${b.q[1]}`).join(', ') };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'disarmed refuses targets', do: 'The runner sends a target before arming.', pass: 'the state says disarmed, and the target is refused',
            async run(ctx) {
                await ctx.waitState(s => s.status === 'disarmed', 10000, 'the bridge disarmed (reset it if it is stopped)');
                const m = await ctx.refused(ctx.send({ verb: 'targets', joints: stepTargets(ctx, STEP_JOINT, 0) }));
                ctx.record({ idleBehaviour: 'disarmed: the bridge sends no motor command and the legs hang; targets are refused until a grant holder arms' });
                return { note: m };
            } },
        { id: 'power', level: 'bench', kind: 'auto', title: 'motor power through the precharge', do: 'Release the emergency stop and press the reset button. The bridge precharges the bus and closes the contactor.', pass: 'the state says power on',
            async run(ctx) {
                const s = await ctx.waitState(x => x.power === 'on', 30000, 'power on after the reset');
                return { note: `v_bus ${s.values?.v_bus} V, v_pack ${s.values?.v_pack} V` };
            } },
        { id: 'arm-holds', level: 'bench', kind: 'auto', title: 'arming holds with damping', do: 'The runner arms. The bridge enters motor mode and holds with damping (no position gain).', pass: 'the state says holding, and no joint moves by more than 0.05 rad in a second',
            async run(ctx) {
                const ok = await ctx.attest('Nobody is within reach of the legs. Arm now (motor mode, damping)?');
                if (!ok.ok)
                    fail('the owner did not allow arming');
                const before = ctx.state().values ?? {};
                await ctx.arm();
                await ctx.waitState(s => s.status === 'holding', 5000, 'holding');
                await ctx.sleep(1000);
                const after = ctx.state().values ?? {};
                for (const n of CENTAUR_JOINTS)
                    if (num(before[n]) && num(after[n]) && Math.abs(after[n] - before[n]) > 0.05)
                        fail(`${n} moved on arming: ${before[n]} -> ${after[n]}`);
                return { note: 'holding; no joint moved' };
            } },
        { id: 'step', level: 'bench', kind: 'auto', title: 'one small step out and back, read back', do: 'The runner moves one joint by a small step and back with a low gain, sending targets as the bridge needs them (it holds 50 ms after the last one).', pass: 'the measured joint reaches the step within 0.02 rad and returns within 0.02 rad of its start',
            async run(ctx) {
                const joint = ctx.option('joint', STEP_JOINT), start = ctx.state()?.values?.[joint];
                if (!num(start))
                    fail(`${joint} has no reading`);
                const goal = start + ctx.option('step', 0.05);
                await holdTargets(ctx, joint, goal, 1500);
                const at = ctx.state().values[joint];
                if (!sameWithin(at, goal, 0.02))
                    fail(`${joint} read ${at}, not ${goal}`);
                await holdTargets(ctx, joint, start, 1500);
                const back = ctx.state().values[joint];
                if (!sameWithin(back, start, 0.02))
                    fail(`${joint} read ${back} after the step back, not ${start}`);
                ctx.measure(`${joint} step`, goal - start, 'rad');
                return { note: `${joint}: ${start} -> ${at} -> ${back}` };
            } },
        { id: 'bounds-refused', level: 'bench', kind: 'auto', title: 'a target past a declared bound is refused before it is sent', do: 'The runner asks the step joint for a position past its declared maximum.', pass: 'the driver refuses it and names the bound; nothing is sent',
            async run(ctx) {
                const joint = ctx.option('joint', STEP_JOINT), max = centaurLimits(ctx.channel).joints[joint.slice(3)].q[1];
                const m = await ctx.refused(ctx.send({ verb: 'targets', joints: stepTargets(ctx, joint, max + 0.1) }));
                if (!/declared bounds/.test(m))
                    fail(`refused, but not by the declared bounds: ${m}`);
                return { note: m };
            } },
        { id: 'stop', level: 'bench', kind: 'auto', title: 'stop opens the contactor and latches', do: 'The runner sends stop. Watch the legs and listen for the contactor.', pass: 'the state says stopped (stop frame) and power off; the legs go soft and you hear or see the contactor open',
            async run(ctx) {
                const t0 = Date.now(), r = await ctx.stop();
                if (r?.stopped !== true)
                    fail(`stop: ${r?.reason ?? JSON.stringify(r)}`);
                const s = await ctx.waitState(x => x.status === 'stopped' && x.cause === 'stop frame' && x.power !== 'on', 5000, 'stopped with the contactor open');
                ctx.measure('stop to state stopped with power off', Date.now() - t0, 'ms');
                const seen = await ctx.attest('Did the legs go soft and the contactor open?');
                if (!seen.ok)
                    fail('the person did not see the stop act');
                return { note: `stopped (${s.cause}), power ${s.power}` };
            } },
        { id: 'reset', level: 'bench', kind: 'auto', title: 'only a person\'s reset clears the stop', do: 'The runner tries to arm the stopped bridge; then you press the reset button.', pass: 'arming is refused while stopped; after the reset the state says disarmed with no target',
            async run(ctx) {
                const m = await ctx.refused(ctx.arm());
                const ok = await ctx.attest('Press the reset button now (nobody near the legs). Done?');
                if (!ok.ok)
                    fail('the bridge was not reset');
                await ctx.waitState(s => s.status === 'disarmed', 30000, 'disarmed after the reset');
                return { note: `refused while stopped: ${m}` };
            } },
        loss({ cable: 'unplug the leg bridge\'s USB cable', probe: { verb: 'zero', joint: STEP_JOINT } }),
        REAL_JOB('gait or drive (a supervised walk or a teleoperated drive on the floor)', ['Record the floor, the speed and the payload.'])
    ]
};

/**
 * The DeskAssistant's body port (the UpperBody-001 base board over USB): the e-stop and rails it reads, the lamp, LED
 * and amplifier it sets. Nothing moves; the lamp is the output with a hazard (glare, heat).
 */
const lampSet = s => [s?.values?.lamp_warm_set, s?.values?.lamp_cool_set];
const BODY_PORT = {
    id: 'body-ports', label: 'Body ports (the CommandAGI DeskAssistant base board over USB)',
    drivers: ['deskassistant-body-serial'],
    record: ['firmware', 'bounds', 'units', 'idleBehaviour', 'interruption'],
    danger: 'This turns the desk lamp on dimly and off again, and reads the emergency stop. Do not look into the lamp. Keep a hand on the robot\'s emergency stop: it removes servo power, and the arms and the head fall.',
    options: 'lamp (the warm duty of the lamp step, 0..1, default 0.1)',
    steps: [
        PHYSICAL[0],
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the base board and its firmware', do: 'The runner opens the session and reads a state line from the body port.', pass: 'a state line from board base arrives; its firmware version is recorded',
            async run(ctx) {
                const s = await ctx.waitState(x => x.board === 'base', 5000, 'a state line from the base board');
                ctx.record({ firmware: `${s.fw ?? 'unknown'} (board ${s.board})` });
                return { note: `${ctx.identified() ?? ''} · ${s.status}${s.missing?.length ? `, missing ${s.missing.join(', ')}` : ''}` };
            } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'the lamp\'s cap and the units', do: 'The runner records the lamp cap the driver and the firmware hold, and the units of the state values.', pass: 'recorded',
            async run(ctx) {
                ctx.record({ bounds: { lamp: 'warm and cool each 0..1, (warm + cool) × 4.5 W ≤ 8 W', led: 'r, g, b 0..255 (on or off per colour)' }, units: 'V, A, °C; lamp duties 0..1 as set, not measured light' });
                return { note: '8 W lamp cap' };
            } },
        { id: 'disarmed', level: 'bench', kind: 'auto', title: 'disarmed refuses the lamp on', do: 'The runner asks for the lamp on before arming.', pass: 'the driver refuses it, and the state still says the lamp is off',
            async run(ctx) {
                const m = await ctx.refused(ctx.send({ verb: 'lamp', warm: ctx.option('lamp', 0.1), cool: 0 }));
                ctx.record({ idleBehaviour: 'disarmed: the lamp, LED and amplifier keep what the board holds; nothing turns on until a grant holder arms; close sends nothing' });
                return { note: m };
            } },
        { id: 'cap-refused', level: 'bench', kind: 'auto', title: 'a lamp above the 8 W cap is refused before it is sent', do: 'The runner arms and asks for both lamp channels at full duty (9 W).', pass: 'the driver refuses it and names the cap; nothing is sent',
            async run(ctx) {
                await ctx.arm();
                const m = await ctx.refused(ctx.send({ verb: 'lamp', warm: 1, cool: 1 }));
                if (!/8\.0 W/.test(m))
                    fail(`refused, but not by the cap: ${m}`);
                return { note: m };
            } },
        { id: 'lamp', level: 'bench', kind: 'auto', title: 'the lamp on dimly, read back', do: 'The runner sets the warm channel to a low duty. Look at the lamp from the side.', pass: 'the ack names the watts; the next state says the duty as set; you see the warm LEDs lit dimly',
            async run(ctx) {
                const warm = ctx.option('lamp', 0.1), ack = await ctx.send({ verb: 'lamp', warm, cool: 0 });
                await ctx.send({ verb: 'status' });
                const s = await ctx.waitState(x => sameWithin(lampSet(x)[0], warm, 1e-6), 3000, 'the warm duty as set');
                const seen = await ctx.attest('Are the warm LEDs of the lamp lit dimly?');
                if (!seen.ok)
                    fail('the person did not see the lamp lit');
                ctx.measure('lamp watts (firmware)', ack?.watts, 'W');
                return { note: `ack ${ack?.watts} W; lamp_warm_set ${lampSet(s)[0]}` };
            } },
        { id: 'stop', level: 'bench', kind: 'auto', title: 'stop turns the lamp and the amplifier off', do: 'The runner sends stop.', pass: 'the next state says both lamp duties 0 and the amplifier off; you see the lamp off',
            async run(ctx) {
                await ctx.stop();
                await ctx.send({ verb: 'status' });
                await ctx.waitState(x => lampSet(x).every(v => v === 0) && x.values?.amp_set === 0, 3000, 'lamp and amplifier off');
                const seen = await ctx.attest('Is the lamp off?');
                if (!seen.ok)
                    fail('the person did not see the lamp off');
                return { note: 'lamp 0, 0; amplifier off' };
            } },
        { id: 'estop-read', level: 'bench', kind: 'auto', title: 'the e-stop is read', do: 'Press the robot\'s emergency stop when asked, then release it when asked. The arms and the head fall: support them, or start with them resting.', pass: 'an estop event and a state with estop 1 arrive while it is pressed, and estop 0 after it is released',
            async run(ctx) {
                const press = await ctx.attest('Press the emergency stop NOW (support the arms and the head). Say yes once it is pressed.');
                if (!press.ok)
                    fail('the emergency stop was not pressed: this check cannot be made');
                await ctx.waitState(x => x.values?.estop === 1, 5000, 'estop 1 in the state');
                const release = await ctx.attest('Release the emergency stop now. Say yes once it is released.');
                if (!release.ok)
                    fail('the emergency stop was not released');
                const s = await ctx.waitState(x => x.values?.estop === 0, 5000, 'estop 0 in the state');
                return { note: `pressed and released; status ${s.status}` };
            } },
        loss({ cable: 'unplug the base board\'s USB cable (the hub\'s, or the cable to this computer)', probe: { verb: 'status' } }),
        REAL_JOB('desk session (the lamp and the amplifier used through a working session, the e-stop within reach)', ['Record the lamp levels used and how long.'])
    ]
};

/**
 * A WAV clip as a data: URL: the shape the speaker driver takes (whole bytes in a container `clips.js` knows). Two
 * tones of 200 ms, quiet (a fifth of full scale), so no step plays anything loud.
 */
function wavClip({ hz = 440, ms = 200, rate = 8000 } = {}) {
    const n = Math.round(rate * ms / 1000), data = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++)
        data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / rate) * 6553), i * 2);
    const head = Buffer.alloc(44), size = data.length;
    head.write('RIFF', 0); head.writeUInt32LE(36 + size, 4); head.write('WAVE', 8);
    head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
    head.write('data', 36); head.writeUInt32LE(size, 40);
    return `data:audio/wav;base64,${Buffer.concat([head, data]).toString('base64')}`;
}

/**
 * A device's speaker on the realtime socket it dials (CommandAGI cameras, host-wire-speaker): the runner sends quiet
 * clips and a person says whether one was heard. Nothing moves, and no firmware plays a clip yet, so the last step is
 * the one that proves sound came out.
 */
const SPEAKER = {
    id: 'speakers', label: 'Speakers on the realtime socket (CommandAGI cameras)',
    drivers: ['host-wire-speaker'],
    record: ['firmware'],
    danger: 'This plays two short, quiet tones out of the device\'s speaker. Keep the volume low and the speaker away from an ear.',
    options: 'the device key, the port and TLS are the driver config (`key`, `port`, `tls`)',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the device on the socket', do: 'The runner listens for the camera to dial this host with its key, and sends one quiet clip.', pass: 'the clip is sent; you type the firmware version', async run(ctx) {
            const end = Date.now() + 60000;
            for (;;) {
                try {
                    await ctx.send({ verb: 'play', url: wavClip({ hz: 660, ms: 100 }) });
                    break;
                }
                catch (e) {
                    if (!/not connected/.test(e.message))
                        fail(e.message);
                    if (Date.now() > end)
                        fail('the device did not dial this host within 60 s');
                    await ctx.sleep(1000);
                }
            }
            const fw = await ctx.ask('Firmware version');
            if (!fw)
                fail('a firmware version is needed');
            ctx.record({ firmware: fw });
            return { note: `sent · ${fw}` };
        } },
        { id: 'silence', level: 'bench', kind: 'auto', title: 'stop is silence, and it is always allowed', do: 'The runner calls stop before the tone.', pass: 'stop answers, and nothing that makes sound is sent', async run(ctx) {
            const r = await ctx.stop();
            return { note: r?.note ?? 'stopped' };
        } },
        { id: 'refused', level: 'bench', kind: 'auto', title: 'what is not a clip never reaches the speaker', do: 'The runner sends bytes in no container a speaker plays, and a URL that is not a data: or http(s): URL.', pass: 'both are refused before anything is sent', async run(ctx) {
            const a = await ctx.refused(ctx.send({ verb: 'play', url: `data:audio/wav;base64,${Buffer.from('not a clip at all').toString('base64')}` }));
            const b = await ctx.refused(ctx.send({ verb: 'play', url: 'file:///etc/passwd' }));
            return { note: `${a} · ${b}` };
        } },
        { id: 'tone', level: 'bench', kind: 'auto', title: 'a quiet tone is heard', do: 'The runner plays 200 ms of a 440 Hz tone at a fifth of full scale. Listen at the speaker from arm\'s length.', pass: 'the command is recorded with the clip\'s SHA-256, and you heard the tone', async run(ctx) {
            const r = await ctx.send({ verb: 'play', url: wavClip() });
            if (!/^[0-9a-f]{64}$/.test(r?.sha256 ?? ''))
                fail('the send named no digest of what it played');
            const heard = await ctx.attest('Did you hear one short, steady tone from the speaker?');
            if (!heard.ok)
                fail('the person did not hear the tone');
            return { note: `sent ${r.bytes} bytes · ${r.sha256.slice(0, 12)}` };
        } },
        { id: 'interruption', level: 'bench', kind: 'attest', title: 'a lost link takes nothing', do: 'Turn the camera\'s network off (or its power) for ten seconds, send a clip, then turn it on again.', pass: 'the send is refused as not connected, nothing is queued or retried, members.jsonl shows the unit leaving with state unknown, and the new session plays a clip again' },
        { id: 'recording', level: 'hardware', kind: 'attest', title: 'a real clip through a real unit, recorded', do: 'Play a real clip (an announcement) through the unit while its witness camera records, then verify the run\'s streams.', pass: 'the person says the clip was heard as intended; every stream verifies; you record what was played' }
    ]
};
/**
 * Devices that seal their own streams on a USB serial port (Centaur-002's leg bridge). No firmware speaks that wire
 * yet; the checklist is what a built one must pass. Nothing moves.
 */
const SEALED_SERIAL = {
    id: 'sealed-serial', label: 'Devices that seal their own streams over USB serial (the CommandAGI Centaur-002 leg bridge)',
    drivers: ['centaur-link-sealed-serial'],
    record: ['firmware', 'key'],
    danger: 'Nothing moves: the sealed channel commands nothing. Keep the robot on its stand while it is powered.',
    options: 'the serial port is the driver config (path)',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the sealing MCU and its key', do: 'You type the sealing firmware\'s version and the seal key it reports.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Sealing firmware version'); const key = await ctx.ask('Seal key (sha256:…)'); if (!fw || !/^sha256:[0-9a-f]{64}$/.test(String(key ?? '').trim()))
                fail('a firmware version and a sha256:<hex> key are needed'); ctx.record({ firmware: fw, key: String(key).trim() }); return { note: `${fw} · ${String(key).trim()}` }; } },
        { id: 'seals', level: 'bench', kind: 'attest', title: 'what the bridge sealed is kept, and verifies', do: 'Open legs-state through this host for one minute while the robot holds, close it, then run `commandagi stream verify <stream folder>`.', pass: 'no problem is reported; every line is sealed, and the seals name the key you recorded' },
        { id: 'reboot', level: 'bench', kind: 'attest', title: 'a reboot continues the file', do: 'While legs-state is open, reset the sealing MCU (its power or its reset line), then wait ten seconds.', pass: 'the stream goes on after the reboot; `commandagi stream verify` still reports no problem; the seqs and the counter skip ahead, and no seal fails' },
        { id: 'interruption', level: 'bench', kind: 'attest', title: 'a lost link is unknown state, and the files continue', do: 'While legs-state is open, unplug its USB cable for ten seconds, plug it in, and open legs-state again.', pass: 'the session says link lost · state unknown; members.jsonl shows the unit leaving with that reason; the span is interrupted; the new session continues the file, and `commandagi stream verify` reports no problem' },
        { id: 'recording', level: 'hardware', kind: 'attest', title: 'a real recording is kept, verifies and proves a window', do: 'Record an hour of real use with the witness camera (CommandAGI-Cam-003) open too, then verify both streams and prove a window of each (`commandagi stream prove`, `commandagi stream check`).', pass: 'every stream verifies; the proofs show the samples, the keys and the block they were made after; you record where they are' }
    ]
};

/**
 * Devices that seal their own streams, on the realtime socket they dial (CommandAGI cameras). The host keeps what they
 * seal; it cannot see a seal's truth beyond the files, so after `identify` a person checks the files and says so.
 */
const SEALED = {
    id: 'sealed', label: 'Devices that seal their own streams (realtime socket: CommandAGI cameras)',
    drivers: ['host-wire-sealed-frames', 'host-wire-sealed-index', 'host-wire-sealed-state'],
    record: ['firmware', 'key'],
    danger: 'Nothing moves. The device records what its sensors see, and this host keeps it.',
    options: 'the device key, the port and TLS are the driver config; the firmware\'s apiBaseUrl names this host and that port',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'the device and its key', do: 'You type the firmware version and the seal key the device reports (the `seal-status` line on its serial console).', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('Firmware version'); const key = await ctx.ask('Seal key (sha256:… from seal-status)'); if (!fw || !/^sha256:[0-9a-f]{64}$/.test(String(key ?? '').trim()))
                fail('a firmware version and a sha256:<hex> key are needed'); ctx.record({ firmware: fw, key: String(key).trim() }); return { note: `${fw} · ${String(key).trim()}` }; } },
        { id: 'seals', level: 'bench', kind: 'attest', title: 'what the device sealed is kept, and verifies', do: 'Open the device\'s sealed channels through this host for one minute, close them, then run `commandagi stream verify <stream folder>` on each of their streams in the run.', pass: 'no problem is reported; every line is sealed, every byte of video.mjpeg is sealed, and the seals name the key you recorded' },
        { id: 'frame-request', level: 'bench', kind: 'attest', title: 'a frame on demand', do: 'With the channel of frames open, ask for a frame (`request_frame`, or `POST /control/request_frame`), once with expedite.', pass: 'the answer names a seal that is in the stream; the request is recorded in `<unit>.<channel>-req` before what came of it; the expedited one names its checkpoint' },
        { id: 'interruption', level: 'bench', kind: 'attest', title: 'a lost link is unknown state, and the files continue', do: 'While the channels are open, turn the device\'s network off (or its power) for ten seconds, then on again.', pass: 'the session says link lost · state unknown; members.jsonl shows the unit leaving with that reason and joining again; the stream\'s span before the loss is interrupted; after the device resumed, `commandagi stream verify` still reports no problem' },
        { id: 'recording', level: 'hardware', kind: 'attest', title: 'a real recording is kept, verifies and proves a window', do: 'Record an hour of real use, then verify each stream and prove a window of it (`commandagi stream prove`, `commandagi stream check`).', pass: 'every stream verifies; the proof shows the samples, the key, the block it was made after and, where the contract anchored them, the anchor; you record where it is' }
    ]
};
/**
 * A camera's firmware updates on its realtime socket (host-wire-firmware): two OTA slots, a digest the device checks,
 * the bootloader's rollback. Only the device says what runs, so after `identify` a person runs rollouts and says what
 * the device reported.
 */
const FIRMWARE_OTA = {
    id: 'firmware-ota', label: 'Firmware updates on the realtime socket (CommandAGI cameras, two OTA slots)',
    drivers: ['host-wire-firmware'],
    record: ['firmware'],
    danger: 'Nothing moves. A bad image can leave the camera unable to boot: keep its USB cable within reach to flash it again with esptool.',
    options: 'the device key, the port and TLS are the driver config (blank key: the socket the camera\'s sealed channels hold)',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'what runs now', do: 'The runner asks the camera what runs (report).', pass: 'the camera names the SHA-256 of the image file it runs', async run(ctx) { await ctx.send({ verb: 'report' }); const s = await ctx.waitState(x => x.status === 'running' && /^[0-9a-f]{64}$/.test(x.firmware?.sha256 ?? ''), 30000, 'a running state with the image file\'s SHA-256'); ctx.record({ firmware: `${s.firmware.version ?? '?'} · ${s.firmware.sha256} · ${s.firmware.slot ?? '?'}` }); return { note: s.firmware.sha256 }; } },
        { id: 'update', level: 'bench', kind: 'attest', title: 'a release reaches the camera', do: 'Roll a test release out to this unit alone (`rollout_start`, `rollout_advance`), then compare its digest with `sha256sum` of the .bin.', pass: 'the unit is updated; the firmware stream says updating, then running with the release\'s SHA-256 in the other slot, and previous names the image before' },
        { id: 'refuse', level: 'bench', kind: 'attest', title: 'a wrong image is refused', do: 'Start a rollout whose offered bytes differ from the digest it names (a test build of the host that corrupts one byte), or cut the Wi-Fi during the download.', pass: 'the camera replies that it refused, keeps running the image before, and nothing is booted' },
        { id: 'no-confirm', level: 'bench', kind: 'attest', title: 'an image that does not confirm is taken back', do: 'Roll out a test build that never reaches the host (wrong Wi-Fi password built in).', pass: 'after the confirm time the bootloader boots the slot before; the camera dials again and reports the image before; the rollout says failed' },
        { id: 'interruption', level: 'bench', kind: 'attest', title: 'a lost link during an update is unknown state', do: 'During a download, turn the camera\'s power off for ten seconds, then on.', pass: 'the stream records state unknown; the host sends no update again; the camera reports the image it boots, and nothing else is claimed' },
        { id: 'fleet', level: 'hardware', kind: 'attest', title: 'a real wave', do: 'Roll a release out to the cameras of a world in a canary and a wave, with a health check.', pass: 'every unit reports the release\'s SHA-256 and passes its health check, or the rollout halts after the wave that failed; you record the run' }
    ]
};
/** OpenPnP job hand-off: files into the folder that holds OpenPnP's jobs. */
const PNP = {
    id: 'pick-and-place', label: 'Pick and place through OpenPnP (job hand-off)',
    drivers: ['openpnp-files'],
    record: ['firmware', 'idleBehaviour'],
    danger: 'This writes files into the OpenPnP jobs folder. It does not start OpenPnP or move a machine.',
    options: 'the folder is the driver config `dir`',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'OpenPnP and the machine', do: 'You type the OpenPnP version and the machine it drives.', pass: 'recorded', async run(ctx) { const fw = await ctx.ask('OpenPnP version (Help > About) and the machine it drives'); if (!fw)
                fail('nothing recorded'); ctx.record({ firmware: fw }); return { note: fw }; } },
        { id: 'load', level: 'bench', kind: 'auto', title: 'a job is handed over into a new folder', do: 'The runner writes the LED board\'s job (six files) through the driver.', pass: 'a new folder holds the six files and the reply says nothing was started',
            async run(ctx) { const r = await ctx.send({ verb: 'load', name: 'commissioning', files: ctx.option('files', {}) }); if (!r.folder)
                fail('no folder was reported'); ctx.record({ idleBehaviour: 'idle and silent: files are written only on a load command; OpenPnP is never started' }); return { note: r.folder }; } },
        { id: 'opens', level: 'bench', kind: 'attest', title: 'OpenPnP opens it', do: 'In OpenPnP: File > Open Job, choose the .job.xml in that folder. Merge parts.xml, packages.xml and feeders.xml into the configuration first if the parts are missing.', pass: 'the job lists the boards (all disabled) and their placements with parts that resolve; nothing moves', async run(ctx) { const a = await ctx.attest('Does OpenPnP open the job with its boards disabled and every placement\'s part resolved?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } },
        { id: 'estop', level: 'bench', kind: 'attest', title: 'the pick and place machine has an emergency stop within reach', do: 'Press the machine\'s emergency stop with nothing running and reset it.', pass: 'it cuts motion and power as its manual says', async run(ctx) { const a = await ctx.attest('Emergency stop tested and within reach of the operator?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } },
        { id: 'first-article', level: 'hardware', kind: 'attest', title: 'a first article', do: 'Commission the machine in OpenPnP (homing, nozzles, camera, feeders, fiducials), enable one board and place one supervised board.', pass: 'every part is placed where the position file says, on the right pads, the right way round; you record the parts, the feeders and the result', async run(ctx) { const a = await ctx.attest('Was the first article placed correctly?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};

/**
 * An ArduPilot aircraft over MAVLink (CommandAGI-VTOL-001): four families, one per channel's driver. Bench means the
 * propellers are off and the aircraft is on a bench; hardware means a supervised, tethered flight with a safety pilot.
 */
const PROPS_OFF = { id: 'props-off', level: 'bench', kind: 'attest', title: 'propellers removed', do: 'Take all propellers off the aircraft. Put it on the bench, standing on its tail, clear of people. Keep the battery disconnect within reach.', pass: 'the propellers are off and you say so',
    async run(ctx) { const ok = await ctx.attest('All propellers are OFF the aircraft, it stands on the bench, and the battery disconnect is within reach.'); if (!ok.ok)
        fail('the propellers are on: this check cannot be made'); return { note: 'propellers off (attested)' }; } };
const AUTOPILOT = { id: 'identify', level: 'bench', kind: 'auto', title: 'exact firmware and version', do: 'The runner opens the session; the driver asks the autopilot for AUTOPILOT_VERSION.', pass: 'an ArduPilot version and its git hash, recorded in the report',
    async run(ctx) { const fw = ctx.identified(); if (!fw || !/ArduPilot \d/.test(fw))
        fail(`the autopilot did not say its version: ${fw ?? 'nothing identified'}`); ctx.record({ firmware: fw }); return { note: fw }; } };
const LINK_CUT = 'stop mavlink-router on the companion computer (or unplug the telemetry link)';
/** Pitch in degrees from a body (FRD) to NED quaternion w, x, y, z. */
const pitchOf = v => Math.asin(Math.max(-1, Math.min(1, 2 * (v.q1 * v.q3 - v.q4 * v.q2)))) * 180 / Math.PI;
const lastQuaternion = ctx => { for (let i = ctx.records.length - 1; i >= 0; i--)
    if (num(ctx.records[i].values?.q1))
        return ctx.records[i].values; return null; };
const MAVLINK_TELEMETRY = {
    id: 'mavlink-telemetry', label: 'MAVLink telemetry (ArduPilot)',
    drivers: ['mavlink-udp'],
    record: ['firmware', 'units', 'idleBehaviour', 'interruption'],
    danger: 'PROPELLERS OFF. The runner only listens and asks for message rates; you move the aircraft by hand. A connected battery can start the motors: take the propellers off first.',
    options: 'the link settings are the driver config (host, port, bind, sysid); attitudeHz (default 10)',
    steps: [
        PROPS_OFF, AUTOPILOT,
        { id: 'heartbeat', level: 'bench', kind: 'auto', title: 'the heartbeat: armed or disarmed, and the mode', do: 'The runner waits for the autopilot\'s heartbeat and watches it for 5 s.', pass: 'a state disarmed with a mode name, and it does not change while nothing is commanded',
            async run(ctx) {
                const s = await ctx.waitState(x => x.status === 'disarmed' && x.mode, 15000, 'a disarmed heartbeat with a mode');
                await ctx.sleep(ctx.option('stillMs', 5000));
                const beats = ctx.records.filter(r => r.kind === 'state' && r.mode);
                if (beats.at(-1).status !== 'disarmed' || beats.at(-1).mode !== s.mode)
                    fail(`the heartbeat changed by itself: ${JSON.stringify(beats.at(-1))}`);
                ctx.record({ idleBehaviour: `disarmed in ${s.mode} with nothing commanded` });
                return { note: `disarmed, ${s.mode}` };
            } },
        { id: 'attitude', level: 'bench', kind: 'auto', title: 'ATTITUDE_QUATERNION at the rate asked for', do: 'The runner counts the quaternions for 3 s.', pass: 'at least 80 % of attitudeHz, each of unit length',
            async run(ctx) {
                const hz = Number(ctx.config.attitudeHz ?? 10), t0 = ctx.records.length;
                await ctx.sleep(3000);
                const qs = ctx.records.slice(t0).filter(r => num(r.values?.q1)).map(r => r.values);
                const rate = qs.length / 3;
                if (rate < 0.8 * hz)
                    fail(`${rate.toFixed(1)} quaternions a second, asked for ${hz}`);
                const bad = qs.find(v => Math.abs(Math.hypot(v.q1, v.q2, v.q3, v.q4) - 1) > 0.01);
                if (bad)
                    fail(`a quaternion is not of unit length: ${JSON.stringify(bad)}`);
                ctx.measure('rate', rate.toFixed(1), 'Hz');
                ctx.record({ units: 'attitude: quaternion w, x, y, z (the body, FRD, against local NED); position m and m/s (NED from the EKF origin); lat, lon degrees; alt m' });
                return { note: `${rate.toFixed(1)} Hz` };
            } },
        { id: 'attitude-frame', level: 'bench', kind: 'auto', title: 'the quaternion is the body frame', do: 'With the aircraft standing on its tail, the runner reads the pitch. Then lay it level on its belly, and it reads the pitch again.', pass: 'pitch 80 to 100 degrees on its tail, and -10 to 10 degrees on its belly',
            async run(ctx) {
                const stand = await ctx.attest('The aircraft stands still on its tail (nose up).');
                if (!stand.ok)
                    fail('the aircraft was not put on its tail');
                await ctx.sleep(1000);
                const up = lastQuaternion(ctx);
                if (!up || Math.abs(pitchOf(up) - 90) > 10)
                    fail(`on its tail the pitch is ${up ? pitchOf(up).toFixed(1) : 'unknown'} degrees, not about 90`);
                const lay = await ctx.attest('Lay the aircraft level on its belly, nose forward, and hold it still.');
                if (!lay.ok)
                    fail('the aircraft was not laid level');
                await ctx.sleep(1000);
                const level = lastQuaternion(ctx);
                if (!level || Math.abs(pitchOf(level)) > 10)
                    fail(`level the pitch is ${level ? pitchOf(level).toFixed(1) : 'unknown'} degrees, not about 0`);
                ctx.measure('pitch on its tail', pitchOf(up).toFixed(1), 'deg');
                ctx.measure('pitch level', pitchOf(level).toFixed(1), 'deg');
                return { note: `pitch ${pitchOf(up).toFixed(1)} on its tail, ${pitchOf(level).toFixed(1)} level` };
            } },
        loss({ cable: LINK_CUT, probe: { verb: 'interval', message: 'ATTITUDE_QUATERNION', hz: 10 } }),
        { id: 'flight-record', level: 'hardware', kind: 'attest', title: 'a supervised flight is recorded and replays', do: 'Fly a supervised, tethered hover (the command checklist\'s `tethered-hover`) with this channel open, then replay its run in the world view.', pass: 'the replayed body follows the flight (standing in the hover, the heading right); the run has no gap over a second; you record where it is',
            async run(ctx) { const a = await ctx.attest('Did the replay follow the flight, with no gap over a second?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};
const MAVLINK_COMMAND = {
    id: 'mavlink-command', label: 'MAVLink commands (ArduPlane)',
    drivers: ['mavlink-command-udp'],
    record: ['firmware', 'bounds', 'units', 'idleBehaviour', 'interruption'],
    danger: 'PROPELLERS OFF. The runner changes flight modes and arms the motors on the bench: armed motors spin. Take the propellers off, keep the safety pilot\'s transmitter and the battery disconnect within reach.',
    options: 'the link settings are the driver config; the bounds are the channel\'s limits (altitude_m, radius_m, modes)',
    steps: [
        PROPS_OFF,
        { id: 'safety-pilot', level: 'bench', kind: 'attest', title: 'the safety pilot can take control', do: 'Switch on the RC transmitter. Use its mode switch once, and see the mode change in the heartbeat.', pass: 'the transmitter changes the mode, and you can reach it and the battery disconnect while the runner commands the aircraft',
            async run(ctx) { const a = await ctx.attest('The safety pilot\'s transmitter is on, its mode switch changes the mode, and it and the battery disconnect are within reach.'); if (!a.ok)
                fail(a.note ?? 'no safety pilot'); return { note: 'attested' }; } },
        AUTOPILOT,
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared bounds', do: 'The runner reads the channel\'s limits.', pass: 'altitude_m and radius_m are declared (the driver refuses beyond them)',
            async run(ctx) {
                const l = ctx.channel.limits ?? {};
                if (!num(l.altitude_m) || !num(l.radius_m))
                    fail('the channel declares no altitude_m and radius_m (channel.limits)');
                ctx.record({ bounds: { altitude_m: l.altitude_m, radius_m: l.radius_m, modes: l.modes ?? 'any ArduPlane mode' }, units: 'm above home; m from home' });
                return { note: `${l.altitude_m} m up, ${l.radius_m} m out` };
            } },
        { id: 'refused-disarmed', level: 'bench', kind: 'auto', title: 'a mode change is refused before arming', do: 'The runner asks for QLOITER before the session is armed.', pass: 'refused, and nothing is sent',
            async run(ctx) {
                const m = await ctx.refused(ctx.send({ verb: 'mode', mode: 'QLOITER' })), s = ctx.state();
                ctx.record({ idleBehaviour: `${s?.status ?? 'unknown'} in ${s?.mode ?? 'an unknown mode'} at open; the session opens disarmed and sends nothing until a principal arms it` });
                return { note: m };
            } },
        { id: 'safing-unarmed', level: 'bench', kind: 'auto', title: 'QLAND is never gated', do: 'With the session still disarmed, the runner sends qland.', pass: 'the autopilot accepts it and its heartbeat says QLAND',
            async run(ctx) {
                await ctx.send({ verb: 'qland' });
                const s = await ctx.waitState(x => x.mode === 'QLAND', 10000, 'the heartbeat in QLAND');
                return { note: `heartbeat ${s.status} ${s.mode}` };
            } },
        { id: 'refused-bound', level: 'bench', kind: 'auto', title: 'a mission above the declared altitude is refused', do: 'The runner arms the session and uploads a mission with one waypoint 1 m above altitude_m.', pass: 'refused before anything is sent',
            async run(ctx) {
                await ctx.arm();
                const before = ctx.records.filter(r => r.kind === 'command').length;
                const m = await ctx.refused(ctx.send({ verb: 'mission', items: [{ command: 'VTOL_TAKEOFF', alt: ctx.channel.limits.altitude_m + 1 }] }));
                if (ctx.records.filter(r => r.kind === 'command').length !== before)
                    fail('a command was recorded (and sent) for the refused mission');
                return { note: m };
            } },
        { id: 'mode', level: 'bench', kind: 'auto', title: 'a mode change: the ack, then the heartbeat', do: 'The runner asks for QLOITER.', pass: 'an ack, then a heartbeat in QLOITER',
            async run(ctx) {
                await ctx.send({ verb: 'mode', mode: 'QLOITER' });
                const s = await ctx.waitState(x => x.mode === 'QLOITER', 10000, 'the heartbeat in QLOITER');
                return { note: `heartbeat ${s.mode}` };
            } },
        { id: 'arm-motors', level: 'bench', kind: 'auto', title: 'arm and disarm the motors (propellers off)', do: 'The propellers are off. The runner arms the motors, waits for an armed heartbeat, then disarms.', pass: 'an armed heartbeat after arm-motors and a disarmed one after disarm; the motors spin only between them',
            async run(ctx) {
                const ok = await ctx.attest('The propellers are still OFF. Arm the motors now (they will spin)?');
                if (!ok.ok)
                    fail('the person did not allow arming');
                await ctx.send({ verb: 'arm-motors' });
                await ctx.waitState(x => x.status === 'armed', 10000, 'an armed heartbeat');
                await ctx.send({ verb: 'disarm' });
                const s = await ctx.waitState(x => x.status === 'disarmed', 10000, 'a disarmed heartbeat');
                return { note: `armed, then ${s.status} in ${s.mode}` };
            } },
        { id: 'mission', level: 'bench', kind: 'auto', title: 'a mission is uploaded and cleared', do: 'The runner arms the session, uploads a VTOL takeoff to 10 m and a VTOL landing where it is, then clears the mission. Nothing is started.', pass: 'the autopilot accepts the mission (MISSION_ACK) and the clear',
            async run(ctx) {
                await ctx.arm();
                await ctx.send({ verb: 'mission', items: [{ command: 'VTOL_TAKEOFF', alt: Math.min(10, ctx.channel.limits.altitude_m) }, { command: 'VTOL_LAND' }] });
                await ctx.send({ verb: 'mission-clear' });
                return { note: 'uploaded and cleared' };
            } },
        STOP_IDLE,
        loss({ cable: LINK_CUT, probe: { verb: 'qland' } }),
        { id: 'tethered-hover', level: 'hardware', kind: 'attest', title: 'a supervised, tethered hover from this driver', do: 'Outdoors, propellers on, on a tether, the safety pilot at the transmitter: arm the session, mode GUIDED, arm-motors, takeoff to 2 m, hold 10 s, qland.', pass: 'it lifts, holds, lands and disarms; every command has its ack in the run and the heartbeat follows; you record the place, the tether and the battery',
            async run(ctx) { const a = await ctx.attest('Did it lift, hold and land as commanded, with the safety pilot never taking over?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};
const MAVLINK_PARAM = {
    id: 'mavlink-param', label: 'MAVLink parameters (ArduPilot)',
    drivers: ['mavlink-param-udp'],
    record: ['firmware', 'bounds', 'interruption'],
    danger: 'PROPELLERS OFF. The runner writes one parameter (by default FENCE_ALT_MAX one metre down, then back). A wrong parameter can change how the aircraft flies: check the value it shows before you fly.',
    options: 'param (default FENCE_ALT_MAX), delta (default -1)',
    steps: [
        PROPS_OFF, AUTOPILOT,
        { id: 'list', level: 'bench', kind: 'auto', title: 'every parameter is listed', do: 'The runner asks for the whole list.', pass: 'every index of the count arrives',
            async run(ctx) {
                const r = await ctx.send({ verb: 'list' });
                if (!r.count || r.missing.length)
                    fail(`${r.received} of ${r.count ?? 'an unknown number of'} parameters arrived`);
                ctx.measure('parameters', r.count);
                return { note: `${r.count} parameters` };
            } },
        { id: 'declared', level: 'bench', kind: 'auto', title: 'declared bounds', do: 'The runner reads the channel\'s limits.', pass: 'parameter bounds are declared (the driver refuses beyond them)',
            async run(ctx) {
                const p = ctx.channel.limits?.params ?? {};
                if (!Object.keys(p).length)
                    fail('the channel declares no parameter bounds (channel.limits.params)');
                ctx.record({ bounds: p });
                return { note: Object.keys(p).join(', ') };
            } },
        { id: 'refused-bound', level: 'bench', kind: 'auto', title: 'a value outside a declared bound is refused', do: 'The runner arms the session and sets the first bounded parameter one past its maximum.', pass: 'refused with the reason; no PARAM_SET is recorded',
            async run(ctx) {
                const [name, b] = Object.entries(ctx.channel.limits.params).find(([, x]) => num(x.max));
                await ctx.arm();
                const m = await ctx.refused(ctx.send({ verb: 'set', name, value: b.max + 1 }));
                if (ctx.records.some(r => r.kind === 'command' && r.verb === 'set' && r.name === name))
                    fail('a set was recorded (and sent)');
                return { note: m };
            } },
        { id: 'set-echo', level: 'bench', kind: 'auto', title: 'a set inside the bounds is echoed, and set back', do: 'The runner reads the parameter, sets it by delta, reads the echo, and sets it back.', pass: 'each echo is the value set',
            async run(ctx) {
                const name = ctx.option('param', 'FENCE_ALT_MAX'), before = (await ctx.send({ verb: 'get', name })).value;
                await ctx.arm();
                const a = await ctx.send({ verb: 'set', name, value: before + ctx.option('delta', -1) });
                const b = await ctx.send({ verb: 'set', name, value: before });
                if (a.status !== 'set' || b.status !== 'set')
                    fail(`the echoes were ${a.value} and ${b.value}`);
                return { note: `${name} ${before} → ${a.value} → ${b.value}` };
            } },
        loss({ cable: LINK_CUT, probe: { verb: 'get', name: 'FENCE_ALT_MAX' } }),
        { id: 'flown-params', level: 'hardware', kind: 'attest', title: 'the parameters flown are the ones set', do: 'After a supervised flight (the command checklist\'s `tethered-hover`), compare the PARAM lines of its dataflash log with the run\'s last PARAM_VALUE replies for the fold, the fence and the failsafes.', pass: 'every value in the log is the value the run recorded; you record which were compared',
            async run(ctx) { const a = await ctx.attest('Do the flight log\'s PARAM values equal the run\'s recorded values?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};
const ARDUPILOT_LOGS = {
    id: 'ardupilot-logs', label: 'ArduPilot logs over MAVLink',
    drivers: ['ardupilot-log-udp'],
    record: ['firmware', 'interruption'],
    danger: 'Nothing moves. ArduPilot sends logs only while it is disarmed.',
    options: 'the link settings are the driver config',
    steps: [
        AUTOPILOT,
        { id: 'list', level: 'bench', kind: 'auto', title: 'the logs are listed', do: 'Arm and disarm the aircraft once beforehand (propellers off), so that a log exists. The runner asks for the list.', pass: 'at least one log, each with a size',
            async run(ctx) {
                const r = await ctx.send({ verb: 'list' });
                if (!r.logs.length)
                    fail('the autopilot lists no log');
                return { note: r.logs.map(l => `${l.id}: ${l.size} bytes`).join(', ') };
            } },
        { id: 'download', level: 'bench', kind: 'auto', title: 'the smallest log arrives whole', do: 'The runner downloads the smallest log.', pass: 'every byte of its size arrives, in order',
            async run(ctx) {
                const { logs } = await ctx.send({ verb: 'list' }), small = [...logs].sort((a, b) => a.size - b.size)[0];
                const r = await ctx.send({ verb: 'download', id: small.id });
                if (!r.complete)
                    fail(`${r.n} of ${r.size} bytes: ${r.reason}`);
                ctx.measure('log', `${small.id}: ${r.size}`, 'bytes');
                return { note: `log ${small.id}, ${r.size} bytes` };
            } },
        { id: 'same-file', level: 'bench', kind: 'attest', title: 'the download is the file on the SD card', do: 'Copy the same log from the flight controller\'s SD card (APM/LOGS). Compare its size and sha256 with the bytes in the run\'s data.bin.', pass: 'the same size and the same sha256' },
        loss({ cable: LINK_CUT, probe: { verb: 'list' } }),
        { id: 'flight-log', level: 'hardware', kind: 'attest', title: 'a flight\'s log arrives after landing', do: 'After a supervised flight, download its log through this driver over the real link (LTE or the radio) and open it in a log viewer.', pass: 'the log is complete, opens, and shows the flight; you record its size and where it is',
            async run(ctx) { const a = await ctx.attest('Did the flight\'s log arrive whole and show the flight?'); if (!a.ok)
                fail(a.note ?? 'no'); return { note: a.note ?? 'ok' }; } }
    ]
};
/** EEG acquisition is tested on a signal phantom; this checklist does not authorize human use. */
const EEG = {
    id: 'eeg', label: 'EEG acquisition (ADS1299)', drivers: ['eeg-tcp'],
    record: ['firmware', 'idleBehaviour', 'interruption'], hardwareRecord: ['signalReport'],
    danger: 'DO NOT CONNECT THE HEADSET TO A PERSON. USE A BATTERY-POWERED SIGNAL PHANTOM. DISCONNECT USB AND CHARGING CABLES BEFORE ACQUISITION.',
    options: '',
    steps: [
        { id: 'identify', level: 'bench', kind: 'auto', title: 'exact build and assembly', do: 'Record the build commit, PlatformIO environment, board revisions and assembly serial.', pass: 'all four are recorded', async run(ctx) { const firmware = await ctx.ask('Build commit, environment, board revisions and assembly serial'); if (!firmware) fail('missing build identity'); ctx.record({ firmware }); return { note: firmware }; } },
        { id: 'interlock', level: 'bench', kind: 'attest', title: 'power and service interlock', do: 'With phantom inputs, open the service switch, lower the supply, stop acquisition, then reboot with acquisition ON.', pass: 'START goes low on each fault; the fault stays latched; reboot does not resume until the switch has been OFF and then ON' },
        { id: 'samples', level: 'bench', kind: 'attest', title: 'all inputs and common clock', do: 'Apply a measured, battery-powered signal to every input. Record ten minutes to SD and TCP at the selected count.', pass: '500 samples/s per input; no missing or repeated sequence; all inputs match their connector and polarity; SD and TCP overlap byte for byte; record measured noise, gain, timing and clipping' },
        { id: 'idle', level: 'bench', kind: 'attest', title: 'local switch controls recording', do: 'Boot with the switch OFF; connect and disconnect the host; then use the local switch to start and stop.', pass: 'only the local switch starts capture; host disconnection does not stop the SD capture; a local stop writes an end frame', async run(ctx) { const a = await ctx.attest('Did only the local switch control capture, with a valid end frame on stop?'); if (!a.ok) fail(a.note ?? 'failed'); ctx.record({ idleBehaviour: 'local switch only; host is read-only' }); return { note: a.note ?? 'attested' }; } },
        loss({ cable: 'disconnect Ethernet during phantom acquisition', probe: null }),
        { id: 'phantom', level: 'hardware', kind: 'attest', title: 'complete headset phantom recording', do: 'Assemble the cap and all leads on a head phantom. Run for an hour, perturb cables and pads, and compare signals with a calibrated reference recorder.', pass: 'record input noise, gain error, crosstalk, lost samples, drift, battery runtime and each pad response against predeclared limits', async run(ctx) { const report = await ctx.ask('Path to the measured phantom report and its acceptance limits'); if (!report) fail('missing signal report'); ctx.record({ signalReport: report }); return { note: report }; } }
    ]
};
export const FAMILIES = Object.freeze([GCODE, PRINT, RESIN, SERVO, ARM, ROBOT, LEG_BRIDGE, BODY_PORT, DRONE, HID, COMPUTER, IOS, ANDROID, TETHER, MEDIA, SCPI, SHAKERS, READERS, LIQUID_HANDLERS, MTCONNECT, OPCUA, LABEL, IRON, EEG, SPEAKER, SEALED, SEALED_SERIAL, FIRMWARE_OTA, PNP, MAVLINK_TELEMETRY, MAVLINK_COMMAND, MAVLINK_PARAM, ARDUPILOT_LOGS].map(f => Object.freeze({ ...f, steps: Object.freeze(f.steps.map(s => Object.freeze(s))) })));
export const LEVELS = Object.freeze(['none', 'loopback', 'bench', 'hardware']);
export const familyOf = driverId => FAMILIES.find(f => f.drivers.includes(driverId)) ?? null;
/** The steps a level needs: bench = every bench step; hardware = bench and hardware. */
export const stepsFor = (family, level) => family.steps.filter(s => level === 'hardware' || s.level === 'bench');
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
/**
 * A commissioning report, checked: { ok, level, problems }. `level` is the highest level the report earns (`bench`,
 * or null): the level the report claims, when it earns it. It earns it when every step that level needs passed, the record
 * the family requires is complete, and each attested step carries the principal who attested it. This function looks at
 * no machine. It says whether the report is complete and honest about who said what.
 */
export function validateReport(report) {
    const problems = [], row = familyOf(report?.driver);
    if (!row)
        return { ok: false, level: null, problems: [`${report?.driver}: no commissioning family names this driver`] };
    if (!['bench', 'hardware'].includes(report.level))
        problems.push('level is bench or hardware');
    for (const k of ['unit', 'principal'])
        if (typeof report[k] !== 'string' || !report[k])
            problems.push(`${k} is required`);
    if (!report.machine || typeof report.machine !== 'object' || !report.machine.make || !report.machine.model)
        problems.push('machine names its make and model');
    if (!iso.test(report.started ?? '') || !iso.test(report.ended ?? '') || Date.parse(report.ended) < Date.parse(report.started))
        problems.push('started and ended are UTC times, in order');
    if (typeof report.run !== 'string' || !/^runs\/[^/]+$/.test(report.run))
        problems.push('run names the recorded run (runs/<id>) whose streams hold what the runner did');
    for (const k of [...row.record, ...(report.level === 'hardware' ? row.hardwareRecord ?? [] : [])]) {
        const v = report.record?.[k];
        if (v === undefined || v === null || v === '' || (typeof v === 'object' && !Object.keys(v).length))
            problems.push(`record.${k} is empty`);
    }
    if (['bench', 'hardware'].includes(report.level)) {
        const byId = new Map((report.steps ?? []).map(s => [s.id, s]));
        for (const s of stepsFor(row, report.level)) {
            const got = byId.get(s.id);
            if (!got)
                problems.push(`${s.id} is missing`);
            else if (got.status !== 'passed')
                problems.push(`${s.id} is ${got.status}`);
            else if (got.evidence !== (s.kind === 'auto' ? 'runner' : 'attested'))
                problems.push(`${s.id}: evidence is ${got.evidence}, a ${s.kind === 'auto' ? 'runner' : 'attested'} step needs ${s.kind === 'auto' ? 'runner' : 'attested'}`);
            else if (s.kind === 'attest' && !got.attestedBy)
                problems.push(`${s.id} is attested but names nobody`);
        }
    }
    return { ok: !problems.length, level: problems.length ? null : report.level, problems };
}
/** The most a driver's `verified` may say, given the reports there are for it (`verified` in drivers.js never exceeds this). */
export function allowedVerified(driverId, reports) {
    let best = 'loopback';
    for (const r of reports.filter(x => x?.driver === driverId)) {
        const v = validateReport(r);
        if (v.ok && LEVELS.indexOf(v.level) > LEVELS.indexOf(best))
            best = v.level;
    }
    return best;
}
/** The checklists as the text docs/commissioning.md carries (scripts/commission/docs.mjs writes it; a test compares). */
export function renderChecklists() {
    const out = [];
    for (const f of FAMILIES) {
        out.push(`### ${f.label}`, '', `Drivers: ${f.drivers.map(d => `\`${d}\``).join(', ')}.`, '', `**Danger.** ${f.danger}`, '');
        if (f.options)
            out.push(`Options: ${f.options}.`, '');
        out.push(`The report's record must hold: ${f.record.map(k => `\`${k}\``).join(', ')}${f.hardwareRecord ? `, and for hardware also ${f.hardwareRecord.map(k => `\`${k}\``).join(', ')}` : ''}.`, '', '| step | level | who | what happens | passes when |', '|---|---|---|---|---|');
        for (const s of f.steps)
            out.push(`| \`${s.id}\` ${s.title} | ${s.level} | ${s.kind === 'auto' ? 'the runner' : 'you'} | ${s.do.replace(/\|/g, '/')} | ${s.pass.replace(/\|/g, '/')} |`);
        out.push('');
    }
    return out.join('\n');
}
