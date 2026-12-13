/**
 * The LabRat servo hub simulator (drivers.js SIMULATORS `hub-sim`): the firmware's behaviour as its README says it
 * (protocols/labrat-servo-hub.js), with the syringe plunger LabRat wires to its continuous channel (the channel's
 * `syringe`). src 'sim'; nothing reaches hardware.
 *
 * What it models: per-channel motions that run at once on different channels and preempt on the same one; `servo`
 * eased over `ms` (a reply when it ends); `pulse` held for `ms`, then the channel back at rest_us, ended early when its
 * `until` input reads 1; a continuous channel's plunger moving at the speed its pulse sets, held to 0..stroke_mm, with
 * `syr_home` closed at the bottom stop; `stop`, `off`, `cfg`, `read`, `hello`. What it does not: the 2 s watchdog (a
 * host link pings, as labrat's bridge does) and the estop input (it reads 0). The hub cannot know what is under the
 * syringe's tip: the plunger opens barrel volume. When the world places a pipette on this channel (`pipette`), the
 * run's liquid bench (domain/world/liquid.js) gets each change of that volume and says whether liquid or air moved.
 *
 * A state record says each driven channel's pulse (`ch<n>_us`, and `ch<n>_deg` on a positional channel), and the
 * syringe's plunger height above its bottom stop (`plunger_mm`) and the barrel volume it holds (`syringe_ul`).
 */
import { request, parseLine, defaultCfg, degToUs, usToDeg, plungerSpeed, barrelUl, CHANNELS, INPUTS } from '../../domain/world/protocols/labrat-servo-hub.js';
import { assumedStartNote } from '../../domain/world/twin.js';

const timer = ms => new Promise(r => setTimeout(r, ms));
const smooth = f => f * f * (3 - 2 * f);
const round = (v, n = 3) => Math.round(v * 10 ** n) / 10 ** n;

export function openServoHub({ unit, channel, onRecord, start = null, stepMs = 100, wait = timer, liquid = null }) {
    const name = `${unit.uid}.${channel.id}`, syringe = channel.syringe ?? null;
    const cfg = Array.from({ length: CHANNELS }, (_, ch) => defaultCfg(ch));
    const us = Array(CHANNELS).fill(0), driven = new Set();
    const motions = new Map();
    const v = start?.values ?? {};
    let plunger = Number.isFinite(v.plunger_mm) ? v.plunger_mm : 0, id = 0, stopping = false;
    if (syringe && !Number.isFinite(v.plunger_mm))
        onRecord(assumedStartNote(name, 'the syringe plunger at its bottom stop (syr_home closed) and every channel off'));
    const inputs = () => ({ syr_home: syringe && plunger <= 1e-6 ? 1 : 0, estop: 0, in1: 0, in2: 0 });
    const state = () => {
        const values = {};
        for (const ch of [...driven].sort((a, b) => a - b)) {
            values[`ch${ch}_us`] = us[ch];
            if (cfg[ch].kind === 'pos' && us[ch])
                values[`ch${ch}_deg`] = round(usToDeg(us[ch], cfg[ch]), 1);
        }
        if (syringe)
            Object.assign(values, { plunger_mm: round(plunger), syringe_ul: round(barrelUl(plunger, syringe), 1), syr_home: inputs().syr_home });
        onRecord({ src: 'sim', kind: 'state', status: motions.size ? 'moving' : 'idle', values });
    };
    // One motion per channel: a newer command on the channel ends the one before it with the reason given.
    const end = (ch, err) => { const m = motions.get(ch); if (m) { m.ended = err; motions.delete(ch); } };
    /** Move the plunger for `dt` ms at the speed channel `ch`'s pulse sets; true when it reached a stop. */
    const drive = (ch, dt) => {
        if (!syringe || ch !== syringe.ch || cfg[ch].kind !== 'cont')
            return false;
        const before = plunger;
        plunger = Math.max(0, Math.min(syringe.stroke_mm, plunger + plungerSpeed(us[ch], syringe) * dt / 1000));
        if (plunger !== before)
            liquid?.draw(barrelUl(plunger, syringe) - barrelUl(before, syringe));
        if (before > 1e-6 && plunger <= 1e-6)
            onRecord({ src: 'sim', kind: 'event', ev: 'in', name: 'syr_home', v: 1 });
        if (before <= 1e-6 && plunger > 1e-6)
            onRecord({ src: 'sim', kind: 'event', ev: 'in', name: 'syr_home', v: 0 });
        return plunger === before && plungerSpeed(us[ch], syringe) !== 0;
    };
    async function motion(ch, ms, step, { until = null } = {}) {
        const m = { ended: null };
        motions.set(ch, m);
        let t = 0;
        // A timed command whose `until` already reads 1 does not drive at all.
        if (until && inputs()[until]) {
            motions.delete(ch);
            return { ms: 0, stopped_by: until };
        }
        while (t < ms && !m.ended) {
            const dt = Math.min(stepMs, ms - t);
            await wait(dt);
            if (m.ended)
                break;
            t += dt;
            step(t / ms, dt);
            state();
            if (until && inputs()[until])
                break;
        }
        liquid?.settle();
        if (m.ended)
            return { err: m.ended };
        motions.delete(ch);
        return { ms: Math.round(t), stopped_by: until && inputs()[until] ? until : null };
    }
    async function take(asked) {
        const rid = ++id;
        let q;
        try {
            q = request(asked, Number.isInteger(asked?.ch) && asked.ch >= 0 && asked.ch < CHANNELS ? cfg[asked.ch] : null);
        }
        catch (e) {
            onRecord({ src: 'operator', kind: 'command', ...asked });
            const reply = { id: rid, ok: false, err: e.err ?? 'args' };
            onRecord({ src: 'sim', kind: 'reply', ...reply, text: e.message });
            return reply;
        }
        const line = JSON.stringify(q.cmd === 'ping' ? q : { id: rid, ...q });
        onRecord({ src: 'operator', kind: 'command', verb: q.cmd, ...Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'cmd')), line });
        const answer = async () => {
            switch (q.cmd) {
                case 'ping': return null;
                case 'hello': return { ok: true, fw: 'servo-hub/1.0.0', board: 'simulated', channels: CHANNELS, inputs: [...INPUTS], adc: ['a0', 'a1'], pwm: true, estop: 0 };
                case 'read': return { ok: true, inputs: inputs(), adc: { a0: 0, a1: 0 }, ch: [...us] };
                case 'cfg': {
                    const c = cfg[q.ch];
                    if (q.reset)
                        cfg[q.ch] = defaultCfg(q.ch);
                    else {
                        const next = { ...c, ...Object.fromEntries(['kind', 'min_us', 'max_us', 'rest_us'].filter(k => q[k] !== undefined).map(k => [k, q[k]])) };
                        if (JSON.stringify(next) !== JSON.stringify(c))
                            end(q.ch, 'preempted');
                        cfg[q.ch] = next;
                    }
                    return { ok: true, cfg: cfg[q.ch] };
                }
                case 'off':
                case 'stop': {
                    const all = q.cmd === 'stop' || q.ch === undefined;
                    const chs = all ? [...Array(CHANNELS).keys()] : [q.ch];
                    for (const ch of chs)
                        end(ch, all ? 'stopped' : 'preempted');
                    // stop puts continuous channels at rest for 100 ms, then everything off; a continuous servo with no
                    // pulse stops too, so the plunger stays where it is.
                    for (const ch of chs) {
                        if (us[ch])
                            driven.add(ch);
                        us[ch] = 0;
                    }
                    liquid?.settle();
                    state();
                    return { ok: true };
                }
                case 'servo': {
                    const c = cfg[q.ch], to = degToUs(q.deg, c), from = us[q.ch] || null;
                    end(q.ch, 'preempted');
                    driven.add(q.ch);
                    // A servo never driven jumps to the target; the reply still comes after ms.
                    if (from === null || !q.ms) {
                        us[q.ch] = to;
                        state();
                    }
                    if (!q.ms)
                        return { ok: true, deg: q.deg };
                    const r = await motion(q.ch, q.ms, f => { if (from !== null) us[q.ch] = Math.round(from + (to - from) * smooth(f)); });
                    return r.err ? { ok: false, err: r.err } : { ok: true, deg: q.deg };
                }
                case 'pulse': {
                    end(q.ch, 'preempted');
                    driven.add(q.ch);
                    us[q.ch] = q.us;
                    state();
                    if (q.ms === undefined) {
                        // Held until another command on the channel: the plunger keeps moving to its stop meanwhile.
                        if (syringe?.ch === q.ch && plungerSpeed(q.us, syringe) !== 0)
                            void motion(q.ch, Infinity, (_, dt) => { if (drive(q.ch, dt)) end(q.ch, 'stall'); });
                        return { ok: true, us: q.us };
                    }
                    const r = await motion(q.ch, q.ms, (_, dt) => drive(q.ch, dt), { until: q.until ?? null });
                    if (r.err)
                        return { ok: false, err: r.err };
                    us[q.ch] = cfg[q.ch].rest_us;
                    state();
                    return { ok: true, us: q.us, ms: r.ms, stopped_by: r.stopped_by };
                }
            }
        };
        const a = await answer();
        if (!a)
            return { ok: true, note: 'ping: the hub answers nothing' };
        const reply = { id: rid, ...a };
        onRecord({ src: 'sim', ...parseLine(JSON.stringify(reply)) });
        return reply;
    }
    state();
    return {
        status: 'simulation ready',
        get busy() { return motions.size > 0 || stopping; },
        send: record => take(record),
        stop: async () => { stopping = true; try { return await take({ verb: 'stop' }); } finally { stopping = false; } },
        close() { for (const ch of [...motions.keys()]) end(ch, 'stopped'); liquid?.settle(); }
    };
}
