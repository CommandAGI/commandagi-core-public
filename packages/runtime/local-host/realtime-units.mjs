/**
 * A unit as a realtime session's source (docs/realtime-agents.md § robots): one channel of one unit, opened through
 * this host's control path (./control.mjs) as `principal`, gives the session its tools and the unit's state as text.
 *
 *   unitSource({ control, principal, run, world, unit, channel, reality, config })
 *     → { session, tools, state() → promise of the text, onState(fn) → unsubscribe, close() }
 *
 * Safety (AGENTS.md § autonomy) is the control path's, never this file's: the grant check on a physical run, the
 * note with the principal before the driver is called, the driver's bounds, intervals and verbs, safing for any
 * principal with a grant. This file adds no second gate and takes nothing away. What it owns is honesty in the answer:
 * - a refusal (grant, bound, verb, reality, a driver that refused before sending) is `{ ok: false, output: 'refused: …' }`;
 * - a command the driver recorded as sent but that then failed, or a link that went, is `unknown: …`, never done
 *   and never "not done"; a throw before the driver recorded a command is a refusal (drivers record before they write);
 * - nothing is retried: one tool call is at most one command;
 * - the state is what the unit read back (its state records), never the goal it was sent.
 */
import { lineVerbs, simulates } from '../../domain/world/drivers.js';
import { tipWays } from '../../domain/world/pose.js';
import { VERBS as COMPUTER_VERBS, coordinateRule, MAX_TEXT, MAX_NOTCHES, MAX_WAIT_MS } from '../../domain/world/protocols/computer-use.js';

const clip = (s, n = 600) => (s.length > n ? `${s.slice(0, n)}…` : s);
const short = v => (typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : JSON.stringify(v));
const valuesText = values => Object.entries(values ?? {}).map(([k, v]) => `${k}=${short(v)}`).join(', ');

/** The act tool's parameters for a channel's format: its verbs and, for a servo bus, each joint's declared bounds. */
function actOf(channel) {
    if (channel.format === 'servo-bus') {
        const joints = channel.joints ?? [];
        const units = channel.units ?? 'raw servo units';
        // The chain's joints may be given as angles: the driver sends each at the angle plus the unit's zero now.
        const chained = joints.filter(j => (channel.kinematics?.links ?? []).some(l => l.joint === j.name));
        return {
            description: `One command to the servo bus ${channel.id} (${units}). goal: move the named joints to positions within their bounds; ` +
                (joints.some(j => j.semantics) ? `which way is which, as the definition declares it: ${joints.filter(j => j.semantics).map(j => `${j.name} toward ${j.max} is ${j.semantics.max}, toward ${j.min} is ${j.semantics.min}`).join('; ')}. ` : '') +
                (channel.kinematics?.links?.length ? `A joint whose meaning depends on the pose has no word here: ask joints which way each one moves the tip at the pose now. ` : '') +
                (chained.length ? `A goal may give angles in place of joints: the chain's angle of ${chained.map(j => j.name).join(', ')} in radians, sent with the unit's calibrated zeros as they are at that command. ` : '') +
                `the driver clamps a goal outside a bound and says so. home: every joint to its home. torque with on false: torque off (safing). ` +
                `The answer is what the bus said; the state after it is read back from the servos, never assumed from the goal.`,
            parameters: {
                type: 'object',
                properties: {
                    verb: { type: 'string', enum: ['goal', 'home', 'torque'] },
                    joints: {
                        type: 'object', additionalProperties: false, description: `goal positions in ${units}: only the joints to move`,
                        properties: Object.fromEntries(joints.map(j => [j.name, { type: 'number', minimum: j.min, maximum: j.max, description: `${j.min}..${j.max}${j.semantics ? ` (${j.min} is ${j.semantics.min}, ${j.max} is ${j.semantics.max})` : ''}, home ${j.home}${j.gripper ? '; the gripper' : ''}` }])),
                    },
                    ...(chained.length ? { angles: { type: 'object', additionalProperties: false, description: 'goal by the chain\'s angles (rad), in place of joints', properties: Object.fromEntries(chained.map(j => [j.name, { type: 'number' }])) } } : {}),
                    on: { type: 'boolean', description: 'torque only: false switches torque off' },
                },
                required: ['verb'],
            },
            record: args => (args.verb === 'goal' ? { verb: 'goal', ...(args.angles === undefined || args.joints !== undefined ? { joints: args.joints ?? {} } : {}), ...(args.angles !== undefined ? { angles: args.angles } : {}) } : args.verb === 'torque' ? { verb: 'torque', on: !!args.on } : { verb: String(args.verb ?? '') }),
        };
    }
    if (channel.format === 'gcode-chat') {
        const verbs = lineVerbs(channel).filter(v => !v.safing);
        return {
            description: `One command to the ${channel.dialect ?? ''} G-code controller ${channel.id}: either one G-code line (line), or one of its verbs ` +
                `(${verbs.map(v => `${v.verb}${v.value ? ` value in ${v.unit}${v.min !== undefined ? ` ${v.min}..${v.max ?? '…'}` : ''}${v.targets ? `, target ${v.targets.join('|')}` : ''}` : ''}`).join('; ')}). ` +
                `The answer is the controller's reply; positions are read back from its reports.`,
            parameters: {
                type: 'object',
                properties: {
                    line: { type: 'string', description: 'one G-code line, e.g. G28 or G0 X50 F3000' },
                    verb: { type: 'string', enum: verbs.map(v => v.verb) },
                    value: { type: 'number' },
                    target: { type: 'string' },
                },
            },
            record: args => (typeof args.line === 'string' ? { line: args.line } : { verb: String(args.verb ?? ''), ...(args.value !== undefined ? { value: args.value } : {}), ...(args.target ? { target: args.target } : {}) }),
        };
    }
    if (channel.format === 'computer-use') {
        // A computer (docs/computer-use.md): the agent sees its screen by asking (screenshot), as a picture the session
        // gives the model, and acts in pixels of the latest frame. No picture streams by itself.
        const n = { type: 'number' };
        return {
            description: `One action on the computer ${channel.id}. screenshot shows you the screen now, as a picture; elements lists the applications' ` +
                `accessibility tree (each element's role, name, value, the actions it takes, whether it is disabled or not on the screen, a toggle's state and its place); ` +
                `${coordinateRule(null)} click, double_click, right_click, move, drag (to toX, toY), scroll (dx, dy notches), key (a key or combo: enter, ctrl+l), ` +
                `type (text), wait (ms), and on an element of the latest elements answer: press (element), set_text (element, text). ` +
                `basis: the id of the frame you planned on; the action is refused as stale when the screen changed. ` +
                `The answer says what changed; take a screenshot to see it.`,
            parameters: {
                type: 'object',
                properties: {
                    verb: { type: 'string', enum: COMPUTER_VERBS.filter(v => v !== 'annotate') },
                    x: n, y: n, toX: n, toY: n,
                    dx: { type: 'integer', minimum: -MAX_NOTCHES, maximum: MAX_NOTCHES }, dy: { type: 'integer', minimum: -MAX_NOTCHES, maximum: MAX_NOTCHES },
                    key: { type: 'string', maxLength: 64 }, text: { type: 'string', maxLength: MAX_TEXT }, ms: { type: 'integer', minimum: 0, maximum: MAX_WAIT_MS },
                    mods: { type: 'string', maxLength: 40 }, basis: { type: 'string', maxLength: 10 },
                    element: { type: 'string', maxLength: 12, description: 'an id from the latest elements answer (e-1, e-2 …)' },
                },
                required: ['verb'],
            },
            record: args => Object.fromEntries(Object.entries(args).filter(([k, v]) => v !== undefined && v !== null && ['verb', 'x', 'y', 'toX', 'toY', 'dx', 'dy', 'key', 'text', 'ms', 'mods', 'basis', 'element'].includes(k))),
        };
    }
    return {
        description: `One command record of the ${channel.format} channel ${channel.id} (docs/devices.md § record shapes).`,
        parameters: { type: 'object', properties: { record: { type: 'object' } }, required: ['record'] },
        record: args => args.record ?? {},
    };
}

/**
 * Open one channel through the control path, as the session's: in its run, of its reality, on a host-held driver.
 * `world` is the world's address, `unit` its uid, `channel` the channel's id; `reality` is said on a physical world
 * (control.mjs never infers it) and must be the run's; `run` (an address, optional) is the run the session records in:
 * the channel must join it (a thread of the world), or the source is not opened. `config` is the driver's (a serial
 * port of this computer for a host-held servo bus).
 */
async function openFor({ control, principal, run, world, unit, channel: channelId, reality, config }) {
    const opened = await control.open(principal, { world, unit, channel: channelId, config, ...(reality ? { reality } : {}) });
    const sid = opened.session;
    const fail = async why => { await control.close(principal, { session: sid }).catch(() => { }); throw Object.assign(Error(why), { status: 409 }); };
    // A channel the workbench page holds is a source when the page records it in the session's run (it joined the
    // thread's run as a member, control.mjs joinHome), never in a run of its own.
    if (opened.runs === 'page' && (!run || opened.run !== run))
        await fail(`${unit}.${channelId} is held by the workbench page, which records it in ${opened.run ?? 'its own run'}, not the session's run ${run ?? '(none)'}`);
    if (reality && opened.reality !== reality)
        await fail(`${unit}.${channelId} opened in a ${opened.reality} run, not ${reality}: simulated and physical records never mix`);
    if (opened.reality === 'simulation' && !simulates(opened.driver))
        await fail(`${unit}.${channelId} is in a simulated run but bound to ${opened.driver}, not the simulator`);
    if (run && opened.run !== run)
        await fail(`${unit}.${channelId} joined ${opened.run}, not the session's run ${run}: open the session in a thread of ${world}`);
    return { opened, sid, fail };
}

/**
 * A unit's camera as a realtime session's video (docs/realtime-agents.md § video): one video channel of one unit,
 * opened through the control path as `principal` (on a physical world, under its grant), whose frames go to the session
 * as its driver gets them; the engine holds them to the plan's fps. Watching moves nothing, so it gives no tools. The
 * channel's own stream records what it records (a camera that seals its frames: byte for byte), as for any principal.
 * When the grant goes, `ended(why)` is called once and no frame follows (control.frames holds it, within FRAME_GRANT_MS);
 * the stream and the session go on until the session closes.
 *
 *   unitVideoSource({ control, principal, run, world, unit, channel, reality, config })
 *     → { session, onFrame(fn, ended) → unsubscribe, close() }
 */
export async function unitVideoSource({ control, principal, run, world, unit, channel: channelId, reality, config = {} }) {
    const { opened, sid, fail } = await openFor({ control, principal, run, world, unit, channel: channelId, reality, config });
    const off = new Set();
    if (control.channelOf(sid).medium !== 'video') await fail(`${unit}.${channelId} is not a video channel`);
    return {
        session: sid, opened,
        onFrame(fn, ended = () => { }) {
            const stop = control.frames(principal, sid, fn, why => { off.delete(stop); ended(why); });
            if (!stop) return () => { };
            off.add(stop);
            return () => { stop(); off.delete(stop); };
        },
        async close() {
            for (const stop of off) stop();
            off.clear();
            return control.close(principal, { session: sid }).catch(e => ({ closed: false, error: e.message }));
        },
    };
}

/**
 * What the run's scene holds now, in words a person reads: every body's centre and each robot's tool point in the
 * world's frame (millimetres, z up), and each body's offset from the tool point. The numbers are the simulator's state,
 * never a goal, and the answer says the time they are as of.
 */
function cellText(cell) {
    const at = v => `(${v.join(', ')})`, signed = v => (v > 0 ? `+${v}` : String(v));
    const bodies = cell.bodies.map(b => `${b.id} (${b.type}) at ${at(b.at)}`);
    const parts = [`${cell.t.toFixed(1)} s into the scene the simulator holds now, in the world's frame (millimetres, z up): ${bodies.join('; ')}.`];
    if (cell.robots.length)
        parts.push(`The tool points: ${cell.robots.map(r => `${r.id} at ${at(r.tool)}${r.holds ? `, holding ${r.holds}` : ''}`).join('; ')}.`);
    const arm = cell.robots[0];
    if (arm)
        parts.push(`From the tool point of ${arm.id}: ${cell.bodies.map(b => `${b.id} at x ${signed(b.at[0] - arm.tool[0])}, y ${signed(b.at[1] - arm.tool[1])}, z ${signed(b.at[2] - arm.tool[2])} mm`).join('; ')}.`);
    return parts.join(' ');
}

export async function unitSource({ control, principal, run, world, unit, channel: channelId, reality, config = {} }) {
    const { opened, sid } = await openFor({ control, principal, run, world, unit, channel: channelId, reality, config });
    const channel = control.channelOf(sid), act = actOf(channel), key = `${world}#${unit}`;
    // The controller's own safing verbs (a G-code machine's feed hold, an E-stop): the act tool never offers them,
    // because an act is held to the plan's rate and safing never is. They go on the one tool that is never held.
    const safing = channel.format === 'gcode-chat' ? lineVerbs(channel).filter(v => v.safing) : [];
    // The run's scene, when the host holds one for it: the session may ask what is in it. A physical run or a world with
    // no scene gives the tool nothing.
    const inCell = await control.cell(principal, { session: sid }).catch(() => null);

    // The unit's state, folded from its stream as it grows: the newest read-back status and values.
    const fold = { seq: 0, status: 'unknown', values: {}, at: null, why: null, zeros: null };
    // A read refused (the grant is gone, the page that held the channel went away, its session with it) is state
    // unknown, never an error: the stop tool still goes out after it.
    const UNREAD = [403, 404, 409];
    async function pull() {
        let r;
        try {
            r = await control.read(principal, { session: sid, after: fold.seq, limit: 1000 });
        }
        catch (e) {
            if (!UNREAD.includes(e.status)) throw e;
            Object.assign(fold, { status: 'unknown', why: e.message });
            return { records: [], status: null };
        }
        for (const rec of r.records) {
            fold.seq = Math.max(fold.seq, rec.seq ?? 0);
            // The unit's zeros as its stream says them: a reading's, and a live re-zero's event from its command on.
            if ((rec.kind === 'state' || (rec.kind === 'event' && rec.event === 'calibration')) && rec.calibration?.zeros)
                fold.zeros = { ...(fold.zeros ?? {}), ...rec.calibration.zeros };
            if (rec.kind !== 'state') continue;
            fold.status = rec.status;
            fold.values = { ...fold.values, ...(rec.values ?? {}) };
            fold.at = rec.t;
            fold.why = rec.status === 'unknown' ? (rec.reason ?? 'the link reported no state') : null;
        }
        return r;
    }
    // One at a time: a slower read never folds an older state over a newer one.
    let reading = Promise.resolve();
    function refresh() {
        const r = reading.then(pull, pull);
        reading = r.catch(() => { });
        return r;
    }
    async function state() {
        const r = await refresh(), units = channel.units ? ` (${channel.units})` : '';
        const link = /disconnected|lost|closed/.test(r.status ?? '') ? `; link ${r.status}` : '';
        if (fold.status === 'unknown' || link)
            return `${key} ${channelId}: state unknown${fold.why ? ` (${fold.why})` : ''}${link}; ${fold.at ? `the last read was ${valuesText(fold.values)}${units} at ${fold.at}, which may no longer hold` : 'nothing was read yet'}`;
        const w = channel.kinematics ? tipWays(channel.kinematics, fold.values, channel.joints ?? [], { zeros: fold.zeros }) : null;
        return `${key} ${channelId}: ${fold.status}; read back at ${fold.at}: ${valuesText(fold.values)}${units}` +
            (w ? `; the tool point is (${w.tip.map(v => Math.round(v)).join(', ')}) mm in its base frame (from the definition's kinematics chain)` : '');
    }
    /**
     * Which way each joint moves the tip at the pose it last read back (docs/realtime-agents.md § robots): the words a
     * joint needs whose meaning depends on the pose. From the definition's chain at that pose, never measured.
     */
    async function jointWays() {
        await refresh();
        if (fold.status === 'unknown')
            return { ok: false, output: `unknown: ${await state()}, so there is no pose to tell the ways from` };
        const w = tipWays(channel.kinematics, fold.values, channel.joints ?? [], { zeros: fold.zeros });
        if (!w)
            return { ok: false, output: `unknown: ${await state()}: a chained joint has no value, so there is no pose to tell the ways from` };
        const units = channel.units ?? 'raw servo units', dx = w.tip[0] - w.base[0], dy = w.tip[1] - w.base[1];
        const along = dx * w.forward[0] + dy * w.forward[1], across = dx * w.left[0] + dy * w.left[1];
        const r = v => Math.round(v * 10) / 10;
        const way = x => x.atEnd ? 'already at that end' : x.words.length ? `${x.words.join(' and ')} (${r(x.mm)} mm in ${x.steps} ${units})` : `the tip goes nowhere measurable (${r(x.mm)} mm in ${x.steps} ${units})`;
        return {
            ok: true,
            output: `${key} ${channelId}: at the pose read back at ${fold.at}, the tool point is (${w.tip.map(v => Math.round(v)).join(', ')}) mm in its base frame, computed from the definition's kinematics chain (nothing here is measured), and the tip is ${r(w.tip[2] - w.base[2])} mm up, ${r(along)} mm forward and ${r(Math.abs(across))} mm ${across >= 0 ? 'left' : 'right'} of the base. ` +
                w.joints.map(j => {
                    const declared = (channel.joints ?? []).find(c => c.name === j.joint)?.semantics;
                    return `${j.joint} (now ${j.value}, ${j.low}..${j.high}): toward ${j.high} ${way(j.toward.max)}; toward ${j.low} ${way(j.toward.min)}` +
                        (declared ? ` (the definition declares ${j.low} ${declared.min}, ${j.high} ${declared.max})` : '');
                }).join('. '),
        };
    }
    /** What the stream says happened since `after`: the driver's command, a refusal it recorded, a state unknown. */
    async function since(after) {
        let recs;
        try {
            recs = (await control.read(principal, { session: sid, after, limit: 1000 })).records;
        }
        catch (e) {
            if (!UNREAD.includes(e.status)) throw e;
            return { sent: [], refused: null, unknown: false, unread: e.message };
        }
        return {
            sent: recs.filter(x => x.kind === 'command'),
            refused: recs.find(x => x.kind === 'note' && x.refused)?.refused ?? null,
            unknown: recs.some(x => x.kind === 'state' && x.status === 'unknown'),
        };
    }
    /** One action through the control path; its answer as the session's tool result. */
    async function through(what, fn) {
        await refresh();
        const before = fold.seq;
        try {
            // A picture in the answer (a computer's screenshot) goes to the model as a picture, not as text.
            const { png, ...answer } = (await fn()) ?? {};
            const image = typeof png === 'string' ? { b64: png, mime: 'image/png' } : null;
            const s = await since(before);
            const clamped = s.sent.find(x => x.requested);
            const said = [
                s.sent.length ? `sent ${s.sent.map(x => clip(JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => !['t', 'seq', 'hlc', 'src'].includes(k)))), 300)).join('; ')}` : `${what}: ${clip(JSON.stringify(answer ?? {}), 800)}`,
                clamped ? `the driver clamped ${valuesText(clamped.requested)} to its bounds` : null,
                // A goal that waited and did not read back at itself leaves the arm's state unknown (docs/devices.md § a goal by tool point).
                answer?.reached === false ? 'the goal was not reached in time: its state is unknown' : null,
                answer?.replies?.length ? `replies: ${answer.replies.join(' ')}` : null,
                `now: ${await state()}`,
            ].filter(Boolean);
            if (s.unknown || answer.sent === 'unknown') return { ok: false, output: `unknown: ${[...(answer.error ? [answer.error] : []), ...said].join('. ')}`, ...(image ? { image } : {}) };
            return { ok: true, output: said.join('. '), ...(image ? { image } : {}) };
        } catch (e) {
            const s = await since(before), msg = e?.message ?? String(e);
            if (s.unread && e?.status !== 403) return { ok: false, output: `unknown: ${msg}; this session may not read its stream (${s.unread}), so whether the command was sent is not known; nothing was retried. now: ${await state()}` };
            // Sent and then failed, or the link went: what the unit did is unknown. Refused before sending: nothing went.
            if (s.sent.length || s.unknown) return { ok: false, output: `unknown: ${msg}; the command was sent and its outcome is not known; nothing was retried. now: ${await state()}` };
            return { ok: false, output: `refused: ${s.refused ?? msg}; nothing was sent or retried. now: ${await state()}` };
        }
    }

    const tools = [
        {
            name: 'act', act: true, description: act.description, parameters: act.parameters,
            run: args => through('sent', () => control.send(principal, { session: sid, record: act.record(args ?? {}) })),
        },
        {
            name: 'stop', act: true, safing: true,
            description: `Stop ${unit} now (the channel's safing verb: torque off, feed hold, stop). Always allowed; never held to the rate.` +
                (safing.length ? ` Safing verbs this controller has: ${safing.map(v => `${v.verb} (${v.title})`).join('; ')}; without one, stop ends the line that runs.` : ''),
            parameters: { type: 'object', properties: safing.length ? { verb: { type: 'string', enum: safing.map(v => v.verb), description: `a safing verb of this controller; leave it out to stop` } } : {} },
            run: args => {
                const asked = args?.verb === undefined || args?.verb === null ? null : String(args.verb);
                // A verb this controller does not have is refused, never turned into the default: an agent that asked
                // for a hold must not get the line ended instead.
                return through('stopped', () => {
                    if (asked === null) return control.stop(principal, { session: sid });
                    if (!safing.some(v => v.verb === asked)) throw Error(`${channelId} has no safing verb ${asked}`);
                    return control.send(principal, { session: sid, record: { verb: asked } });
                });
            },
        },
        {
            name: 'perceive', description: `The newest state ${unit} read back, now.`, parameters: { type: 'object', properties: {} },
            run: async () => ({ ok: true, output: await state() }),
        },
        ...(channel.format === 'servo-bus' && channel.kinematics?.links?.length ? [{
            name: 'joints',
            description: `Which way each joint of ${unit} moves the tip (the gripper) at the pose it last read back: computed from the definition's kinematic chain at that pose, not measured on an arm. ` +
                `Up or down, forward or back along the arm's reach, left or right of it, and how far per a stated number of ${channel.units ?? 'steps'}. Moves nothing.`,
            parameters: { type: 'object', properties: {} },
            run: async () => jointWays(),
        }] : []),
        // A grasp needs where the cube is and where the hand is, in one frame: numbers, not only a picture.
        ...(inCell ? [{
            name: 'cell',
            description: `What is in the run's scene now: every body's centre and each robot's tool point, in millimetres of the world's frame (z up), with each body's offset from the tool point, so a grasp is planned in numbers. Reading sends nothing and moves nothing.`,
            parameters: { type: 'object', properties: {} },
            run: async () => {
                const now = await control.cell(principal, { session: sid }).catch(() => null);
                return now ? { ok: true, output: cellText(now) } : { ok: false, output: `refused: the run's scene is not held now, so nothing can be read from it; nothing was sent. ${await state()}` };
            },
        }] : []),
        ...(channel.format === 'servo-bus' && opened.calibration ? [{
            name: 'zeros',
            description: `Say that ${unit} is at its reference pose now (each joint at its declared home, held by a jig or its hard stops; or the pose given as the chain's angles). ` +
                `Each joint is read and compared with the unit's calibration (${opened.calibration.ref}); a joint off by more than the bound is written as a re-zero proposal for a person to approve. ` +
                `Moves nothing and changes no zero.`,
            parameters: { type: 'object', properties: { reference: { type: 'object', description: 'the pose as the chain\'s angles (rad), when it is not the home pose' }, bound: { type: 'number', description: 'radians; default 0.02' } } },
            run: async args => {
                try {
                    const r = await control.zeros(principal, { session: sid, ...(args?.reference ? { reference: args.reference } : {}), ...(args?.bound !== undefined ? { bound: args.bound } : {}) });
                    return { ok: true, output: r.text, ...(r.proposal ? { proposal: r.proposal } : {}) };
                } catch (e) {
                    return { ok: false, output: `refused: ${e?.message ?? e}; nothing was proposed` };
                }
            },
        }] : []),
        ...(opened.reality === 'physical' ? [{
            name: 'arm', act: true,
            description: `Arm ${unit} for motion under your standing grant (holds the present pose; moves nothing). Needed once before motion on hardware.`,
            parameters: { type: 'object', properties: {} },
            run: () => through('arm', () => control.arm(principal, { session: sid })),
        }] : []),
    ];

    const watchers = new Set();
    return {
        session: sid, opened, channel,
        tools,
        state,
        onState(fn) {
            let last = null, busy = false, again = false;
            // One pass at a time: each read holds the grant to the channel, and a change during it asks for one more.
            const pass = async () => {
                if (busy) { again = true; return; }
                busy = true;
                try {
                    do {
                        again = false;
                        const t = await state().catch(() => null); // null: the session closed
                        if (t !== null && t !== last) { last = t; fn(t); }
                    } while (again);
                }
                finally { busy = false; }
            };
            const off = control.watch(sid, () => void pass().catch(() => { }));
            watchers.add(off);
            return () => { off?.(); watchers.delete(off); };
        },
        async close() {
            for (const off of watchers) off?.();
            watchers.clear();
            return control.close(principal, { session: sid }).catch(e => ({ closed: false, error: e.message }));
        },
    };
}
