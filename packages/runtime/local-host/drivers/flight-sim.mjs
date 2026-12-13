/**
 * The flight simulator (drivers.js SIMULATORS `flight-sim`; docs/devices.md § aircraft in a simulation): the channels of
 * a unit that is one of its world scene's aircraft, in a simulated run only. Nothing reaches hardware.
 *
 *   flight-input   throttle, surfaces or rotor speeds into the scene's 6-DOF airframe (sim-engine.js flightCommand),
 *                  between steps; each command recorded with its principal before the scene takes it, then a note of what
 *                  the airframe took (held to its travel). Not while its autopilot is armed: then the autopilot holds them.
 *   flight-state   what the channel `reports` of the aircraft (sim-flight.js AIRCRAFT_FIELDS), every 1 / `rate_hz` of
 *                  the scene's time, with that time (`time_s`), status `in air` or `on ground`: the truth of the
 *                  simulation, not a sensor's reading.
 *   mavlink, mavlink-command
 *                  the host's own MAVLink drivers (mavlink-udp.mjs, mavlink-command-udp.mjs), unchanged, over a
 *                  transport to the scene's simulated autopilot (domain/world/flight-autopilot.js) in place of UDP:
 *                  the link, the arming gate, the mission protocol and the records are theirs. What they record as the
 *                  vehicle's (`src: device`) is the simulator's here (`src: sim`).
 *
 * Every channel of the aircraft keeps the scene flying while it is open (scene-servo.js `fly`); `config.speed` is its
 * time scale, simulated seconds per wall second (1 by default). A record's `t` is when it was written; `time_s` is the
 * scene's.
 */
const refuse = (message, extra = {}) => Object.assign(Error(message), extra);
const MAVLINK = { mavlink: () => import('./mavlink-udp.mjs'), 'mavlink-command': () => import('./mavlink-command-udp.mjs') };
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, scene = null, services = {} }) {
    const name = `${unit.uid}.${channel.id}`;
    if (!scene?.shared || !scene.aircraft)
        throw refuse(`${name}: a simulated aircraft flies in its world's scene, and this world's scene places no aircraft ${unit.uid}`, { status: 422 });
    const speed = config.speed === undefined || config.speed === '' ? 1 : Number(config.speed);
    const flying = scene.shared.fly({ aircraft: scene.aircraft, speed }), { craft } = flying, engine = scene.shared.engine;
    if (speed !== 1)
        onRecord({ src: 'sim', kind: 'note', text: `${name}: the scene flies ${speed} times faster than real time (the channel's speed): a record's t is when it was written, its time_s the scene's`, values: { speed } });
    try {
        if (MAVLINK[channel.format]) {
            // The autopilot a channel names is the one its airframe flies: a copter's for a multirotor, a plane's for a fixed-wing.
            const flies = { multirotor: 'copter', 'fixed-wing': 'plane' }[craft.model.kind];
            if (channel.simulated?.autopilot !== flies)
                throw refuse(`${name}: ${channel.simulated?.autopilot ? `the channel names a ${channel.simulated.autopilot} autopilot, and its airframe is a ${craft.model.kind}` : 'the channel names no simulated autopilot'} (simulated: { autopilot: "${flies}" })`, { status: 422 });
            const mod = await MAVLINK[channel.format]();
            const sim = record => onRecord(record?.src === 'device' ? { ...record, src: 'sim' } : record);
            const session = await mod.open({ channel, unit, config: { sysid: 1, ...(config.attitudeHz ? { attitudeHz: config.attitudeHz } : {}) }, onRecord: sim, onLog, onStatus, services: { ...services, mavlinkTransport: flying.autopilot() } });
            return {
                get status() { return `simulated · ${session.status}`; },
                get busy() { return session.busy; },
                ...(session.armed !== undefined ? { get armed() { return session.armed; } } : {}),
                send: record => session.send(record),
                stop: () => session.stop(),
                async close() { try {
                    await session.close();
                }
                finally {
                    flying.leave();
                } }
            };
        }
        if (channel.format === 'flight-state')
            return reporter({ channel, name, flying, engine, onRecord });
        if (channel.format === 'flight-input')
            return inputs({ channel, name, flying, engine, craft, onRecord });
        throw refuse(`${name}: the flight simulator takes flight-input, flight-state, mavlink and mavlink-command channels, not ${channel.format}`, { status: 422 });
    }
    catch (e) {
        flying.leave();
        throw e;
    }
}
function reporter({ channel, name, flying, engine, onRecord }) {
    const reports = channel.reports ?? [], every = 1 / (channel.rate_hz ?? 5);
    if (!reports.length)
        throw refuse(`${name}: a flight-state channel names what it reports (reports: [...])`, { status: 422 });
    const id = flying.craft.id;
    const sample = () => { const v = engine.aircraftValues(id), values = { time_s: Math.round(engine.t * 1000) / 1000 }; for (const k of reports) {
        if (!(k in v))
            throw refuse(`${name}: ${k} is not a value of an aircraft (${Object.keys(v).join(', ')})`, { status: 422 });
        values[k] = v[k];
    } return { src: 'sim', kind: 'state', status: v.on_ground ? 'on ground' : 'in air', values }; };
    onRecord(sample());
    let next = engine.t + every;
    const off = flying.onStep(t => { if (t + 1e-9 < next)
        return; next += every * Math.max(1, Math.floor((t - next) / every) + 1); onRecord(sample()); });
    return {
        status: `simulated ${channel.id} at ${channel.rate_hz ?? 5} Hz of the scene's time`,
        busy: false,
        async send() { throw refuse(`${name} only reports: it takes no command`, { status: 422 }); },
        async stop() { return { stopped: true, note: 'a reporting channel sends nothing' }; },
        close() { off(); flying.leave(); }
    };
}
function inputs({ channel, name, flying, engine, craft, onRecord }) {
    const takes = new Set(channel.inputs ?? []);
    let armed = false;
    const fields = record => { const { t: _t, seq: _s, kind: _k, src: _src, confirmed: _c, confirmedUnitKey: _u, unitKey: _uk, verb: _v, ...rest } = record; return rest; };
    async function set(record, safing = false) {
        const asked = fields(record), extra = Object.keys(asked).filter(k => k !== 'by' && !takes.has(k));
        if (extra.length)
            throw refuse(`${name} takes ${[...takes].join(', ')}; not ${extra.join(', ')}`, { status: 422 });
        if (craft.pilot?.armed && !safing)
            throw refuse(`${name}: the autopilot is armed and holds the ${channel.id}; disarm it, or fly through its command channel`, { status: 409 });
        onRecord({ src: 'operator', kind: 'command', verb: record.verb ?? 'set', ...asked });
        const { step, took } = engine.flightCommand({ aircraftId: craft.id, ...Object.fromEntries(Object.entries(asked).filter(([k]) => k !== 'by')) });
        // An in channel carries no ack: what the airframe took (held to its travel) is the simulator's note.
        onRecord({ src: 'sim', kind: 'note', text: `${name}: the airframe took it at step ${step}`, verb: record.verb ?? 'set', step, values: Object.fromEntries(Object.entries(took).filter(([, v]) => typeof v === 'number')), ...(took.rotors ? { rotors: took.rotors } : {}) });
        return { status: 'taken', step, took };
    }
    const zero = () => (takes.has('rotors') ? { rotors: craft.model.rotors.map(() => 0) } : takes.has('throttle') ? { throttle: 0 } : null);
    return {
        get status() { return armed ? `simulated ${channel.id} · armed` : `simulated ${channel.id} · disarmed`; },
        busy: false,
        get armed() { return armed; },
        async send(record) {
            if (record?.verb === 'arm') {
                armed = true;
                onRecord({ src: 'operator', kind: 'command', verb: 'arm', ...(record.by ? { by: record.by } : {}) });
                return { armed: true };
            }
            if (record?.verb === 'stop')
                return this.stop(record);
            if (record?.verb !== undefined && record.verb !== 'set')
                throw refuse(`${name} takes { verb: "set", ${[...takes].join(', ')} } and stop`, { status: 422 });
            if (!armed)
                throw refuse(`${name} is not armed: arm it first (its inputs move the airframe's motors or surfaces)`, { status: 409 });
            return set(record);
        },
        /** The safing action: the motors stopped (throttle or every rotor to 0); a surface channel holds where it is. */
        async stop(record = {}) {
            armed = false;
            const z = zero();
            if (!z)
                return { stopped: true, note: `${name} moves no motor: its surfaces stay where they are` };
            return { stopped: true, ...(await set({ verb: 'stop', ...z, ...(record.by ? { by: record.by } : {}) }, true)) };
        },
        close() { flying.leave(); }
    };
}
