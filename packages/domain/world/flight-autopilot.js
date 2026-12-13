/**
 * The simulated autopilots (docs/devices.md § a MAVLink drone in a simulation): each flies a scene's aircraft
 * (sim-flight.js) and speaks MAVLink 2 frames (protocols/mavlink.js) as ArduPilot does on its link, so the host's own
 * MAVLink drivers (mavlink-udp, mavlink-command-udp) fly it unchanged. They are ours, not ArduPilot: ArduCopter's and
 * ArduPlane's mode numbers, their message shapes and their mission protocol (MISSION_REQUEST for each item, item 0 is
 * home), and control laws of their own. Pure: frames in (`receive`), frames out (`send`), one control step per scene
 * step (`step`). `createAutopilot` takes the airframe's kind: one link, telemetry and mission shell, two vehicles.
 *
 *   copter   position → velocity (P, limited) → acceleration (PI, tilt limited) → thrust vector → attitude (geometric,
 *            Lee 2010) → body rates (P) → torques → the airframe's rotors (its own mixer: each rotor's place, spin and
 *            moment constant) → rotor speeds. Modes: GUIDED, AUTO, LOITER, BRAKE (hold where it is), RTL (climb to
 *            15 m, fly home, land) and LAND.
 *   plane    Beard and McLain, Small Unmanned Aircraft (2nd ed.): the autopilot of ch. 6 by successive loop closure
 *            (roll from the ailerons, course from the roll, a yaw damper on the rudder, pitch from the elevator, altitude
 *            from the pitch, airspeed from the throttle or from the pitch, in the take-off, climb, altitude-hold and
 *            descend zones), its gains from the airframe's own coefficients at the present airspeed; the vector-field
 *            path follower of ch. 10 (a line and an orbit); the fillet path manager of ch. 11 between waypoints. On it,
 *            ArduPlane's take-off from a runway (a roll at full throttle on the heading it started on, a rotation at
 *            TKOFF_ROTATE_SPD, a climb at the item's pitch) and its landing (down the line from the item before LAND to
 *            the LAND point, a flare at LAND_FLARE_ALT to a sink of TECS_LAND_SINK, wings level, then the roll-out).
 *            Modes: AUTO, TAKEOFF (take off and circle there), RTL (fly home and circle it), LOITER and GUIDED (circle
 *            where it is). It disarms once it rests on the ground after a landing.
 *
 * Both read the aircraft's true state: there are no sensors and no estimator, so nothing they report has a sensor's
 * error. Neither has a battery: BATTERY_STATUS is answered unsupported, SYS_STATUS carries no battery. A mode the
 * vehicle does not fly is refused (MAV_RESULT_UNSUPPORTED).
 */
import { encode, decode, CMD, COPTER_MODES, PLANE_MODES, MESSAGE_IDS, ARMED_FLAG, CUSTOM_MODE_FLAG, AUTOPILOT_ARDUPILOT, AUTOPILOT_COMPONENT } from './protocols/mavlink.js';
import { rotOf, eulerOf, geoOf, localOf, propellerOf } from './sim-flight.js';
/** The copter's own numbers (not ArduCopter's parameters, though several have ArduCopter's defaults' values). */
export const COPTER_TUNING = Object.freeze({
    speed_h_ms: 5, speed_up_ms: 2.5, speed_down_ms: 1.5, land_speed_ms: 0.5, land_slow_below_m: 10, rtl_alt_m: 15,
    angle_max_deg: 30, accel_h_ms2: 2.5, wp_radius_m: 2, pos_p: 1, vel_p_h: 2.5, vel_i_h: 0.6, vel_p_z: 4, vel_i_z: 1.5, att_p: 7, att_p_yaw: 3,
    rate_p: 18, rate_p_yaw: 8, rate_max_rad_s: 3, idle_fraction: 0.2, landed_s: 1
});
/**
 * The plane's own numbers. Where ArduPlane has a parameter of that meaning its name is beside the value; the value is
 * this airframe's, not ArduPlane's default. The loops' natural frequencies and damping are the design choices of
 * Beard and McLain's ch. 6 (bandwidth separation W between an inner and an outer loop).
 */
export const PLANE_TUNING = Object.freeze({
    cruise_ms: 25, // AIRSPEED_CRUISE
    approach_ms: 20, // TECS_LAND_ARSPD: about 1.2 times the stall in the anchor's air
    rotate_ms: 15, // TKOFF_ROTATE_SPD
    takeoff_pitch_deg: 10, // the NAV_TAKEOFF item's param1 when it gives none (ArduPlane's minimum take-off pitch)
    takeoff_zone_m: 10, // Beard and McLain's take-off zone: full throttle at the take-off pitch below it
    altitude_zone_m: 10, // Beard and McLain's altitude-hold zone: within it the pitch holds the altitude
    roll_max_deg: 30, // ROLL_LIMIT_DEG
    level_roll_max_deg: 5, // LEVEL_ROLL_LIMIT: in the take-off and in the flare
    pitch_max_deg: 15, pitch_min_deg: -15, // PTCH_LIM_MAX_DEG, PTCH_LIM_MIN_DEG
    flare_alt_m: 4, // LAND_FLARE_ALT
    flare_sink_ms: 0.3, // TECS_LAND_SINK
    flare_pitch_max_deg: 10, // LAND_PITCH_DEG
    loiter_radius_m: 120, // WP_LOITER_RAD: above the 110 m this airframe turns in at 25 m/s and 30 degrees
    turn_radius_m: 120, // the fillets' radius between legs
    rtl_alt_m: 50, // RTL_ALTITUDE
    chi_inf_deg: 50, k_path: 0.05, k_orbit: 10, // ch. 10's vector fields (mavsim_public's chap10/path_follower.py at f1c051d: chi_inf 50 deg, 0.05, 10)
    roll_e_max_deg: 20, zeta_roll: 1, // ch. 6.1: the aileron's travel at this roll error; damping
    roll_rate_deg_s: 45, // how fast the bank asked for may change (ArduPlane: ROLL_RATE_MAX)
    w_course: 15, zeta_course: 1, // ch. 6.1: course bandwidth below the roll's
    yaw_damper_kr: 0.2, heading_ground_k: 1, // the rudder: a yaw damper in the air, the runway heading on the ground
    pitch_e_max_deg: 10, zeta_pitch: 0.7, // ch. 6.2
    w_altitude: 20, zeta_altitude: 0.9, // ch. 6.2: altitude from pitch
    w_airspeed_pitch: 10, zeta_airspeed_pitch: 1, // ch. 6.2: airspeed from pitch (climb and descend zones)
    wn_airspeed_throttle: 0.6, zeta_airspeed_throttle: 1, // ch. 6.2: airspeed from throttle
    flare_k: 0.3, flare_ki: 0.5, // pitch (rad) per m/s of sink error in the flare, and its integral
    landed_s: 1
});
const LANDED_STATE = { ground: 1, air: 2, takeoff: 3, landing: 4 };
const sub = (a, b) => a.map((x, i) => x - b[i]);
const norm = v => Math.hypot(...v);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clampLen = (v, m) => { const n = norm(v); return n > m ? v.map(x => x * m / n) : v; };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const DEG = Math.PI / 180;
/** The inverse of a 4 × 4 matrix (row-major arrays), by Gauss-Jordan. */
function inv4(A) {
    const M = A.map((r, i) => [...r, ...[0, 1, 2, 3].map(j => (i === j ? 1 : 0))]);
    for (let c = 0; c < 4; c++) {
        let p = c;
        for (let r = c + 1; r < 4; r++)
            if (Math.abs(M[r][c]) > Math.abs(M[p][c]))
                p = r;
        [M[c], M[p]] = [M[p], M[c]];
        const d = M[c][c];
        for (let j = 0; j < 8; j++)
            M[c][j] /= d;
        for (let r = 0; r < 4; r++)
            if (r !== c) {
                const f = M[r][c];
                for (let j = 0; j < 8; j++)
                    M[r][j] -= f * M[c][j];
            }
    }
    return M.map(r => r.slice(4));
}
/** The rotors' thrusts (N) that give a collective thrust and three torques: the least-squares solve over the airframe's layout. */
export function mixerOf(model) {
    const k = model.rotor.moment_m, A = [model.rotors.map(() => 1), model.rotors.map(r => -r.at[1]), model.rotors.map(r => r.at[0]), model.rotors.map(r => r.s * k)];
    const AAt = A.map(ri => A.map(rj => ri.reduce((s, x, i) => s + x * rj[i], 0))), I = inv4(AAt);
    // pinv = A^T (A A^T)^-1: N rows of 4.
    return model.rotors.map((_, n) => [0, 1, 2, 3].map(j => A.reduce((s, row, i) => s + row[n] * I[i][j], 0)));
}
/**
 * The autopilot of aircraft `model` whose state is `s` (sim-flight.js flightState): a copter's for a multirotor, a
 * plane's for a fixed-wing. `home` is the scene origin on the Earth ({ lat, lon, alt_m }); `send(bytes)` carries each
 * frame it sends to the ground station; `rho` is the air's density where it flies (a plane's gains read it).
 */
export function createAutopilot({ model, s, home, g = 9.80665, rho = 1.225, send, sysid = 1, tuning }) {
    const ap = {
        model, s, home, g, rho, t: 0, armed: false, landed: true, mode: '',
        // Home is where the aircraft is armed (ArduPilot's choice); before the first arming, where it starts.
        homeLocal: [...s.p],
        mission: { items: [], current: 0, upload: null, loiterUntil: null },
        vNed() { const R = rotOf(s.q), v = s.v; return [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]]; },
        /** Where a mission item is (metres north and east of the scene's origin); an item at 0, 0 is where the aircraft is. */
        itemAt(item) { if (item.x === 0 && item.y === 0)
            return [s.p[0], s.p[1]]; const l = localOf({ lat: home.lat, lon: home.lon }, item.x / 1e7, item.y / 1e7); return [l.north, l.east]; },
        out: (name, fields) => send(encode(name, fields, { sysid, compid: AUTOPILOT_COMPONENT, seq: seq++ & 0xff })),
        text: (severity, words) => ap.out('STATUSTEXT', { severity, text: words.slice(0, 50) }),
        disarm(why) {
            ap.armed = false;
            vehicle.disarmed();
            ap.text(6, why);
        },
        startItem(i) {
            const m = ap.mission;
            m.current = i;
            m.loiterUntil = null;
            const item = m.items[i];
            ap.out('MISSION_CURRENT', { seq: i, total: Math.max(0, m.items.length - 1), mission_state: item ? 3 : 5, mission_mode: 1 });
            if (!item)
                return vehicle.missionDone();
            if (!vehicle.startItem(item, i)) {
                ap.text(4, `Mission: item ${i} not flown here`);
                ap.startItem(i + 1);
            }
        },
        reachedItem() {
            ap.out('MISSION_ITEM_REACHED', { seq: ap.mission.current });
            ap.text(6, `Reached command #${ap.mission.current}`);
            ap.startItem(ap.mission.current + 1);
        }
    };
    let seq = 0, restS = 0, airS = 0;
    const vehicle = model.kind === 'multirotor' ? copter(ap, tuning ?? COPTER_TUNING) : model.kind === 'fixed-wing' ? plane(ap, tuning ?? PLANE_TUNING) : null;
    if (!vehicle)
        throw Error(`no autopilot flies a ${model.kind}`);
    const MODE_NAMES = Object.fromEntries(Object.entries(vehicle.modes).map(([k, v]) => [v, k]));
    ap.mode = vehicle.startMode;
    const geoHome = () => { const g0 = geoOf({ lat: home.lat, lon: home.lon }, ap.homeLocal[0], ap.homeLocal[1]); return { ...g0, alt: home.alt_m - ap.homeLocal[2] }; };
    // Each message's period (s of the scene's time): the heartbeat at 1 Hz, the rest when the ground station asks.
    const intervals = new Map([['HEARTBEAT', 1]]), next = new Map();
    const ack = (msg, result) => ap.out('COMMAND_ACK', { command: msg.command, result, target_system: msg.sysid, target_component: msg.compid });
    const hdg = () => ((eulerOf(s.q)[2] * 180 / Math.PI) + 360) % 360;
    const ms = () => Math.round(ap.t * 1000);
    const telemetry = {
        HEARTBEAT: () => ({ type: vehicle.type, autopilot: AUTOPILOT_ARDUPILOT, base_mode: (ap.armed ? ARMED_FLAG : 0) | CUSTOM_MODE_FLAG, custom_mode: vehicle.modes[ap.mode], system_status: ap.armed ? 4 : 3, mavlink_version: 3 }),
        ATTITUDE: () => { const [roll, pitch, yaw] = eulerOf(s.q); return { time_boot_ms: ms(), roll, pitch, yaw, rollspeed: s.w[0], pitchspeed: s.w[1], yawspeed: s.w[2] }; },
        ATTITUDE_QUATERNION: () => ({ time_boot_ms: ms(), q1: s.q[0], q2: s.q[1], q3: s.q[2], q4: s.q[3], rollspeed: s.w[0], pitchspeed: s.w[1], yawspeed: s.w[2] }),
        LOCAL_POSITION_NED: () => { const v = ap.vNed(), h = ap.homeLocal; return { time_boot_ms: ms(), x: s.p[0] - h[0], y: s.p[1] - h[1], z: s.p[2] - h[2], vx: v[0], vy: v[1], vz: v[2] }; },
        GLOBAL_POSITION_INT: () => { const at = geoOf({ lat: home.lat, lon: home.lon }, s.p[0], s.p[1]), v = ap.vNed(); return { time_boot_ms: ms(), lat: Math.round(at.lat * 1e7), lon: Math.round(at.lon * 1e7), alt: Math.round((home.alt_m - s.p[2]) * 1000), relative_alt: Math.round((ap.homeLocal[2] - s.p[2]) * 1000), vx: Math.round(v[0] * 100), vy: Math.round(v[1] * 100), vz: Math.round(v[2] * 100), hdg: Math.round(hdg() * 100) }; },
        VFR_HUD: () => { const v = ap.vNed(); return { airspeed: s.out.Va ?? 0, groundspeed: Math.hypot(v[0], v[1]), alt: home.alt_m - s.p[2], climb: -v[2], heading: Math.round(hdg()), throttle: Math.round(100 * vehicle.throttle()) }; },
        SYS_STATUS: () => ({ voltage_battery: 65535, current_battery: -1, battery_remaining: -1 }),
        GPS_RAW_INT: () => { const at = geoOf({ lat: home.lat, lon: home.lon }, s.p[0], s.p[1]); return { lat: Math.round(at.lat * 1e7), lon: Math.round(at.lon * 1e7), alt: Math.round((home.alt_m - s.p[2]) * 1000), eph: 65535, epv: 65535, vel: 65535, cog: 65535, fix_type: 3, satellites_visible: 255 }; },
        EXTENDED_SYS_STATE: () => ({ vtol_state: 0, landed_state: ap.landed ? LANDED_STATE.ground : LANDED_STATE[vehicle.phase()] }),
        MISSION_CURRENT: () => ({ seq: ap.mission.current, total: Math.max(0, ap.mission.items.length - 1), mission_state: ap.mode === 'AUTO' ? 3 : 1, mission_mode: ap.mode === 'AUTO' ? 1 : 0 }),
        HOME_POSITION: () => { const h = geoHome(); return { latitude: Math.round(h.lat * 1e7), longitude: Math.round(h.lon * 1e7), altitude: Math.round(h.alt * 1000) }; },
        // The outputs as PWM, 1000 to 2000 µs (the vehicle says which output is what).
        SERVO_OUTPUT_RAW: () => Object.fromEntries([['time_usec', Math.round(ap.t * 1e6) >>> 0], ...vehicle.servos().map((x, i) => [`servo${i + 1}_raw`, Math.round(1500 + 500 * clamp(x, -1, 1))])])
    };
    function onCommand(msg) {
        const c = msg.command, p = n => msg[`param${n}`];
        switch (c) {
            case CMD.SET_MESSAGE_INTERVAL: {
                const name = Object.keys(MESSAGE_IDS).find(k => MESSAGE_IDS[k] === p(1));
                // A message this vehicle does not model (a battery's) is unsupported, never accepted and then not sent.
                if (!name || !telemetry[name])
                    return ack(msg, 3);
                if (p(2) < 0)
                    intervals.delete(name);
                else
                    intervals.set(name, p(2) > 0 ? p(2) / 1e6 : 1);
                return ack(msg, 0);
            }
            case CMD.REQUEST_MESSAGE: {
                const name = Object.keys(MESSAGE_IDS).find(k => MESSAGE_IDS[k] === p(1));
                if (name === 'AUTOPILOT_VERSION') {
                    ack(msg, 0);
                    return ap.out('AUTOPILOT_VERSION', { flight_sw_version: 0, flight_custom_version: Array.from('sim', ch => ch.charCodeAt(0)) });
                }
                if (name && telemetry[name]) {
                    ack(msg, 0);
                    return ap.out(name, telemetry[name]());
                }
                return ack(msg, 3);
            }
            case CMD.COMPONENT_ARM_DISARM: {
                if (p(1) === 1) {
                    if (ap.armed)
                        return ack(msg, 0);
                    if (!ap.landed)
                        return ack(msg, 4);
                    ap.armed = true;
                    ap.homeLocal = [...s.p];
                    vehicle.armed();
                    ap.text(6, 'Arming motors');
                    return ack(msg, 0);
                }
                // ArduPilot refuses a disarm in flight unless it is forced (param2 21196); a forced one is not taken here.
                if (!ap.landed)
                    return ack(msg, 4);
                ap.disarm('Disarming motors');
                return ack(msg, 0);
            }
            case CMD.DO_SET_MODE: {
                const name = MODE_NAMES[p(2)];
                if (!name || !vehicle.flown.has(name))
                    return ack(msg, 3);
                ap.mode = name;
                ap.mission.loiterUntil = null;
                vehicle.setMode(name);
                return ack(msg, 0);
            }
            case CMD.NAV_TAKEOFF:
                return ack(msg, vehicle.takeoff(p(7)));
            case CMD.MISSION_START: {
                if (ap.mission.items.length < 2)
                    return ack(msg, 4);
                ap.mission.current = 1;
                ap.mode = 'AUTO';
                vehicle.setMode('AUTO');
                return ack(msg, 0);
            }
            default:
                return ack(msg, 3);
        }
    }
    /** One frame (or several) from the ground station. */
    function receive(bytes) {
        const m = ap.mission;
        for (const msg of decode(bytes).messages) {
            if (msg.target_system !== undefined && msg.target_system !== 0 && msg.target_system !== sysid)
                continue;
            switch (msg.name) {
                case 'COMMAND_LONG':
                    onCommand(msg);
                    break;
                case 'MISSION_COUNT':
                    m.upload = { from: { sysid: msg.sysid, compid: msg.compid }, count: msg.count, items: [] };
                    ap.out('MISSION_REQUEST', { seq: 0, target_system: msg.sysid, target_component: msg.compid, mission_type: 0 });
                    break;
                case 'MISSION_ITEM_INT': {
                    const u = m.upload;
                    if (!u || msg.seq !== u.items.length)
                        break;
                    u.items.push(msg);
                    if (u.items.length < u.count)
                        ap.out('MISSION_REQUEST', { seq: u.items.length, target_system: msg.sysid, target_component: msg.compid, mission_type: 0 });
                    else {
                        m.items = u.items;
                        m.current = 0;
                        m.upload = null;
                        ap.out('MISSION_ACK', { target_system: msg.sysid, target_component: msg.compid, type: 0, mission_type: 0 });
                    }
                    break;
                }
                case 'MISSION_CLEAR_ALL':
                    m.items = [];
                    m.current = 0;
                    ap.out('MISSION_ACK', { target_system: msg.sysid, target_component: msg.compid, type: 0, mission_type: 0 });
                    break;
            }
        }
    }
    /** The scene's step: the control, the landed check and the telemetry due at the scene's time `now` (s). */
    function step(dt, now) {
        ap.t = now;
        vehicle.control(dt);
        const v = ap.vNed(), still = s.ground && norm(v) < 0.3;
        restS = still ? restS + dt : 0;
        if (!ap.landed && restS >= vehicle.landedS) {
            ap.landed = true;
            vehicle.rested();
        }
        // In the air once no gear has touched for a quarter second: a bounce, or the first step, is not a take-off.
        airS = s.ground ? 0 : airS + dt;
        if (ap.landed && airS > 0.25)
            ap.landed = false;
        for (const [name, every] of intervals) {
            const due = next.get(name) ?? 0;
            if (now + 1e-9 >= due) {
                next.set(name, Math.max(due + every, now));
                ap.out(name, telemetry[name]());
            }
        }
    }
    return {
        receive, step,
        get armed() { return ap.armed; },
        get mode() { return ap.mode; },
        get landed() { return ap.landed; },
        get home() { return geoHome(); },
        /** What the vehicle's own loops hold now (a plane's phase, its commands), for a test or a log. */
        get state() { return vehicle.state?.() ?? null; }
    };
}
/** The copter: ArduCopter's modes over the cascade in this file's header. */
function copter(ap, T) {
    const { model, s, g } = ap, pinv = mixerOf(model), kF = model.rotor.thrust_n_per_rad2_s2, wMax = model.rotor.max_rad_s, tMax = kF * wMax * wMax;
    let target = [...s.p], landing = false, takingOff = false, iv = [0, 0, 0], vcPrev = [0, 0, 0];
    const yawTarget = eulerOf(s.q)[2];
    const holdHere = () => { target = [...s.p]; landing = false; };
    function setMode(name) {
        if (name === 'LOITER' || name === 'BRAKE' || name === 'GUIDED')
            holdHere();
        if (name === 'LAND') {
            holdHere();
            landing = true;
        }
        if (name === 'RTL') {
            landing = false;
            target = [s.p[0], s.p[1], Math.min(s.p[2], ap.homeLocal[2] - T.rtl_alt_m)];
            ap.mission.rtl = 'climb';
        }
        if (name === 'AUTO')
            ap.startItem(Math.max(1, ap.mission.current));
    }
    function startItem(item) {
        const up = item.z;
        landing = false;
        if (item.command === CMD.NAV_TAKEOFF) {
            target = [s.p[0], s.p[1], ap.homeLocal[2] - up];
            takingOff = true;
        }
        else if (item.command === CMD.NAV_WAYPOINT || item.command === CMD.NAV_LOITER_TIME || item.command === CMD.NAV_LOITER_UNLIM) {
            const [n, e] = ap.itemAt(item);
            target = [n, e, ap.homeLocal[2] - up];
        }
        else if (item.command === CMD.NAV_LAND) {
            const [n, e] = ap.itemAt(item);
            // Fly over the landing place at the height it is at, then come down.
            target = [n, e, s.p[2]];
        }
        else if (item.command === CMD.NAV_RETURN_TO_LAUNCH) {
            ap.mode = 'RTL';
            setMode('RTL');
        }
        else
            return false;
        return true;
    }
    function reached() {
        const m = ap.mission, item = m.items[m.current];
        const close = norm(sub(target, s.p)) < T.wp_radius_m;
        if (!item || !close)
            return;
        if (item.command === CMD.NAV_LAND && !landing) {
            landing = true;
            return;
        }
        if (item.command === CMD.NAV_LAND)
            return;
        if (item.command === CMD.NAV_LOITER_TIME) {
            m.loiterUntil ??= ap.t + item.param1;
            if (ap.t < m.loiterUntil)
                return;
        }
        if (item.command === CMD.NAV_LOITER_UNLIM)
            return;
        takingOff = false;
        ap.reachedItem();
    }
    function control(dt) {
        if (!ap.armed) {
            s.cmd.fill(0);
            return;
        }
        const mode = ap.mode;
        if (mode === 'AUTO')
            reached();
        if (mode === 'RTL') {
            const e = sub(target, s.p);
            if (ap.mission.rtl === 'climb' && Math.abs(e[2]) < 1) {
                ap.mission.rtl = 'home';
                target = [ap.homeLocal[0], ap.homeLocal[1], target[2]];
            }
            else if (ap.mission.rtl === 'home' && Math.hypot(e[0], e[1]) < T.wp_radius_m) {
                ap.mission.rtl = 'land';
                landing = true;
            }
        }
        if ((mode === 'AUTO' || mode === 'GUIDED') && takingOff && Math.abs(target[2] - s.p[2]) < 1)
            takingOff = false;
        const v = ap.vNed(), above = ap.homeLocal[2] - s.p[2];
        let vc = sub(target, s.p).map(x => x * T.pos_p);
        const h = clampLen([vc[0], vc[1]], T.speed_h_ms);
        vc = [h[0], h[1], Math.max(-T.speed_up_ms, Math.min(T.speed_down_ms, vc[2]))];
        if (landing)
            vc[2] = above > T.land_slow_below_m ? T.speed_down_ms : T.land_speed_ms;
        // The velocity asked for changes by at most accel_h_ms2 a second across the ground: a new waypoint ramps it.
        const dvh = clampLen([vc[0] - vcPrev[0], vc[1] - vcPrev[1]], T.accel_h_ms2 * dt);
        vc = [vcPrev[0] + dvh[0], vcPrev[1] + dvh[1], vc[2]];
        vcPrev = vc;
        const ev = sub(vc, v);
        const flying = !ap.landed || takingOff || vc[2] < -0.2;
        if (flying)
            iv = iv.map((x, i) => Math.max(-4, Math.min(4, x + ev[i] * dt)));
        const tilt = g * Math.tan(T.angle_max_deg * Math.PI / 180);
        const ah = clampLen([T.vel_p_h * ev[0] + T.vel_i_h * iv[0], T.vel_p_h * ev[1] + T.vel_i_h * iv[1]], tilt);
        const a = [ah[0], ah[1], T.vel_p_z * ev[2] + T.vel_i_z * iv[2]];
        // The thrust the body must give: m (a - g), g pointing down.
        const f = [model.m * a[0], model.m * a[1], model.m * (a[2] - g)];
        if (f[2] > -0.1 * model.m * g)
            f[2] = -0.1 * model.m * g;
        const R = rotOf(s.q), zb = [R[2], R[5], R[8]], fn = norm(f), zd = f.map(x => -x / fn);
        const xc = [Math.cos(yawTarget), Math.sin(yawTarget), 0], yd0 = cross(zd, xc), yd = yd0.map(x => x / norm(yd0)), xd = cross(yd, zd);
        const Rd = [xd[0], yd[0], zd[0], xd[1], yd[1], zd[1], xd[2], yd[2], zd[2]];
        // e_R = 1/2 vee(Rd^T R - R^T Rd).
        const m3 = (A, B, tA) => Array.from({ length: 9 }, (_, k) => { const i = Math.floor(k / 3), j = k % 3; let sum = 0; for (let l = 0; l < 3; l++)
            sum += (tA ? A[l * 3 + i] : A[i * 3 + l]) * B[l * 3 + j]; return sum; });
        const E1 = m3(Rd, R, true), E2 = m3(R, Rd, true), E = E1.map((x, i) => x - E2[i]), eR = [0.5 * E[7], 0.5 * E[2], 0.5 * E[3]];
        const wc = [-T.att_p * eR[0], -T.att_p * eR[1], -T.att_p_yaw * eR[2]].map(x => Math.max(-T.rate_max_rad_s, Math.min(T.rate_max_rad_s, x)));
        const J = model.J, ew = sub(wc, s.w), Jw = [J.xx * s.w[0] - J.xz * s.w[2], J.yy * s.w[1], J.zz * s.w[2] - J.xz * s.w[0]], gyro = cross(s.w, Jw);
        const tau = [J.xx * T.rate_p * ew[0] + gyro[0], J.yy * T.rate_p * ew[1] + gyro[1], J.zz * T.rate_p_yaw * ew[2] + gyro[2]];
        let thrust = -(f[0] * zb[0] + f[1] * zb[1] + f[2] * zb[2]);
        // On the ground with nothing asked of it, the motors idle (armed, spinning).
        if (ap.landed && !takingOff && !(vc[2] < -0.2))
            thrust = 0;
        const want = [thrust, ...tau], idle = T.idle_fraction * wMax;
        pinv.forEach((row, i) => {
            const Ti = Math.max(0, Math.min(tMax, row.reduce((sum, k, j) => sum + k * want[j], 0)));
            s.cmd[i] = Math.max(idle, Math.sqrt(Ti / kF));
        });
        s.throttle = Math.min(1, thrust / (tMax * model.rotors.length));
    }
    return {
        type: 2, modes: COPTER_MODES, startMode: 'GUIDED', flown: new Set(['GUIDED', 'AUTO', 'LOITER', 'BRAKE', 'RTL', 'LAND']), landedS: T.landed_s,
        setMode, startItem, control,
        missionDone: holdHere,
        armed() { holdHere(); iv = [0, 0, 0]; },
        disarmed() { landing = false; takingOff = false; s.cmd.fill(0); },
        takeoff(alt) {
            if (!ap.armed || ap.mode !== 'GUIDED' || !ap.landed)
                return 4;
            target = [s.p[0], s.p[1], ap.homeLocal[2] - alt];
            takingOff = true;
            return 0;
        },
        rested() {
            iv = [0, 0, 0];
            if (ap.armed && (landing || ap.mode === 'LAND')) {
                ap.text(6, 'Land complete');
                ap.disarm('Disarming motors');
                if (ap.mode === 'AUTO')
                    ap.startItem(ap.mission.current + 1);
            }
        },
        phase: () => (takingOff ? 'takeoff' : landing ? 'landing' : 'air'),
        throttle: () => Math.sqrt(s.cmd.reduce((a, w) => a + (w / wMax) ** 2, 0) / s.cmd.length),
        // The motors' outputs, linear in each rotor's commanded share of its maximum speed (1000 to 2000 µs).
        servos: () => Array.from(s.cmd, w => 2 * w / wMax - 1)
    };
}
/**
 * The plane: Beard and McLain's loops, path follower and path manager under ArduPlane's modes, take-off and landing
 * (this file's header). Its ground is the scene's plane z = 0; its altitudes are above home.
 */
function plane(ap, T) {
    const { model, s, g } = ap, a = model.a, k = a.aero, { area_m2: S, span_m: b, chord_m: c } = a.wing, J = model.J, m = model.m, travel = a.surfaces;
    // ch. 3: the Gammas of the lateral equations, for the roll's coefficients.
    const Gam = J.xx * J.zz - J.xz * J.xz, G3 = J.zz / Gam, G4 = J.xz / Gam;
    const Cpp = G3 * k.Clp + G4 * k.Cnp, Cpda = G3 * k.Clda + G4 * k.Cnda;
    const sgnDr = Math.sign(k.Cndr) || -1;
    /** The drag at airspeed V in level flight (lift = weight), from the airframe's polar: for the airspeed loop's model. */
    const dragAt = V => { const q = 0.5 * ap.rho * V * V, CL = m * g / (q * S), alpha = (CL - k.CL0) / k.CLalpha, lin = k.CL0 + k.CLalpha * alpha; return q * S * (k.CDp + lin * lin / (Math.PI * a.wing.oswald * b * b / S)); };
    /** The throttle whose thrust is the drag at V: the airspeed loop's trim (found by bisection on the airframe's propeller). */
    const trimThrottle = V => { let lo = 0, hi = 1; const D = dragAt(V); for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (propellerOf(a, ap.rho, V, mid).T < D)
            lo = mid;
        else
            hi = mid;
    } return (lo + hi) / 2; };
    /** The loops' gains at airspeed V (ch. 6, eqs. of §6.1 and §6.2; the transfer functions' a coefficients of ch. 5). */
    function gains(V) {
        V = clamp(V, 12, 35);
        const q = 0.5 * ap.rho * V * V;
        const aphi1 = -q * S * b * Cpp * b / (2 * V), aphi2 = q * S * b * Cpda;
        const kpPhi = travel.aileron_rad / (T.roll_e_max_deg * DEG) * Math.sign(aphi2), wnPhi = Math.sqrt(Math.abs(aphi2) * Math.abs(kpPhi));
        const kdPhi = Math.max(0, (2 * T.zeta_roll * wnPhi - aphi1) / aphi2);
        const wnChi = wnPhi / T.w_course, kpChi = 2 * T.zeta_course * wnChi * V / g, kiChi = wnChi * wnChi * V / g;
        const qc = q * c * S / J.yy, ath1 = -qc * k.Cmq * c / (2 * V), ath2 = -qc * k.Cmalpha, ath3 = qc * k.Cmde;
        const kpTh = travel.elevator_rad / (T.pitch_e_max_deg * DEG) * Math.sign(ath3), wnTh = Math.sqrt(ath2 + kpTh * ath3);
        const kdTh = (2 * T.zeta_pitch * wnTh - ath1) / ath3, KthDC = kpTh * ath3 / (ath2 + kpTh * ath3);
        const wnH = wnTh / T.w_altitude, kpH = 2 * T.zeta_altitude * wnH / (KthDC * V), kiH = wnH * wnH / (KthDC * V);
        // Airspeed: dV/dt = -aV1 V + aV2 throttle - g sin(gamma), linearised about the trim at V on this airframe's propeller.
        const t0 = trimThrottle(V), dT = (propellerOf(a, ap.rho, V, Math.min(1, t0 + 0.05)).T - propellerOf(a, ap.rho, V, Math.max(0, t0 - 0.05)).T) / (Math.min(1, t0 + 0.05) - Math.max(0, t0 - 0.05));
        const dTdV = (propellerOf(a, ap.rho, V + 0.5, t0).T - propellerOf(a, ap.rho, V - 0.5, t0).T);
        const aV1 = (2 * dragAt(V) / V - dTdV) / m, aV2 = dT / m;
        const wnV = T.wn_airspeed_throttle, kpV = (2 * T.zeta_airspeed_throttle * wnV - aV1) / aV2, kiV = wnV * wnV / aV2;
        const wnV2 = wnTh / T.w_airspeed_pitch, kpV2 = (aV1 - 2 * T.zeta_airspeed_pitch * wnV2) / (KthDC * g), kiV2 = -wnV2 * wnV2 / (KthDC * g);
        return { kpPhi, kdPhi, kpChi, kiChi, kpTh, kdTh, KthDC, kpH, kiH, kpV, kiV, kpV2, kiV2, trim: t0 };
    }
    // The path: a line (from r along unit q) or an orbit (centre, radius, direction +1 cw seen from above); its altitude.
    let path = null, phase = 'ground', runway = null, legFrom = null, fillet = null, flareSink = null;
    // The loops' integrators, reset when the zone they serve changes.
    const I = { chi: 0, h: 0, V: 0, V2: 0, flare: 0 };
    let zone = null, throttleCmd = 0;
    const local = () => [s.p[0], s.p[1]];
    const altitude = () => ap.homeLocal[2] - s.p[2];
    const course = () => { const v = ap.vNed(); return Math.hypot(v[0], v[1]) > 1 ? Math.atan2(v[1], v[0]) : eulerOf(s.q)[2]; };
    const unit = v => { const n = Math.hypot(v[0], v[1]); return [v[0] / n, v[1] / n]; };
    function orbitHere(center = local(), alt = Math.max(altitude(), 30)) {
        path = { kind: 'orbit', c: center, R: T.loiter_radius_m, dir: 1, alt: () => alt };
        phase = 'air';
    }
    /** ch. 11's fillet manager: legs w0 → w1 → w2 turn on an arc of radius R; → the line, then the arc and where they end. */
    function legTo(from, to, then, alt0, alt1, done) {
        const q0 = unit(sub(to, from)), len = Math.hypot(to[0] - from[0], to[1] - from[1]);
        // The altitude goes from alt0 to alt1 along the leg (ArduPlane interpolates a leg's altitude as it flies it).
        const along = () => clamp(((s.p[0] - from[0]) * q0[0] + (s.p[1] - from[1]) * q0[1]) / len, 0, 1);
        path = { kind: 'line', r: from, q: q0, alt: () => alt0 + (alt1 - alt0) * along() };
        fillet = null;
        if (then) {
            const q1 = unit(sub(then, to)), rho = Math.acos(clamp(-(q0[0] * q1[0] + q0[1] * q1[1]), -1, 1));
            if (rho < Math.PI - 1e-3) {
                const R = T.turn_radius_m, d = R / Math.tan(rho / 2), bis = unit([q0[0] - q1[0], q0[1] - q1[1]]);
                fillet = { start: [to[0] - d * q0[0], to[1] - d * q0[1]], n0: q0, c: [to[0] - R / Math.sin(rho / 2) * bis[0], to[1] - R / Math.sin(rho / 2) * bis[1]], R, dir: Math.sign(q0[0] * q1[1] - q0[1] * q1[0]) || 1, end: [to[0] + d * q1[0], to[1] + d * q1[1]], n1: q1, alt1, done };
            }
        }
        if (!fillet)
            path.end = { at: to, n: q0, done };
    }
    const crossed = (z, n) => (s.p[0] - z[0]) * n[0] + (s.p[1] - z[1]) * n[1] >= 0;
    function manage() {
        if (fillet && path.kind === 'line' && crossed(fillet.start, fillet.n0)) {
            const f = fillet;
            path = { kind: 'orbit', c: f.c, R: f.R, dir: f.dir, alt: () => f.alt1, exit: f };
        }
        else if (path?.kind === 'orbit' && path.exit && crossed(path.exit.end, path.exit.n1))
            path.exit.done();
        else if (path?.kind === 'line' && path.end && crossed(path.end.at, path.end.n))
            path.end.done();
    }
    /** Where the mission goes after item i: the next item's place, if it is one this autopilot flies to. */
    function nextPlace(i) {
        const it = ap.mission.items[i + 1];
        return it && (it.command === CMD.NAV_WAYPOINT || it.command === CMD.NAV_LAND) ? ap.itemAt(it) : null;
    }
    function startItem(item, i) {
        const here = local();
        if (item.command === CMD.NAV_TAKEOFF) {
            // ArduPlane's take-off from a runway: along the heading it started the roll on, to the item's altitude.
            const yaw = eulerOf(s.q)[2];
            runway = { r: here, q: [Math.cos(yaw), Math.sin(yaw)], yaw };
            path = { kind: 'line', r: here, q: runway.q, alt: () => item.z };
            phase = ap.landed ? 'roll' : 'climb';
            ap.takeoffPitch = (item.param1 > 0 ? item.param1 : T.takeoff_pitch_deg) * DEG;
            ap.takeoffAlt = item.z;
            legFrom = { at: null, alt: item.z };
            return true;
        }
        if (item.command === CMD.NAV_WAYPOINT) {
            const to = ap.itemAt(item), from = legFrom?.at ?? here, alt0 = legFrom?.alt ?? altitude();
            phase = 'air';
            legTo(from, to, nextPlace(i), alt0, item.z, () => { legFrom = { at: to, alt: item.z }; ap.reachedItem(); });
            return true;
        }
        if (item.command === CMD.NAV_LAND) {
            // Down the line from the item before to the LAND point, to its altitude (the ground), and on along it.
            const to = ap.itemAt(item), from = legFrom?.at ?? here, alt0 = legFrom?.alt ?? altitude();
            legTo(from, to, null, alt0, item.z, () => { });
            path.end = null;
            runway = { r: to, q: path.q, yaw: Math.atan2(path.q[1], path.q[0]) };
            phase = 'approach';
            return true;
        }
        if (item.command === CMD.NAV_LOITER_UNLIM || item.command === CMD.NAV_LOITER_TIME) {
            orbitHere(ap.itemAt(item), item.z);
            return true;
        }
        if (item.command === CMD.NAV_RETURN_TO_LAUNCH) {
            ap.mode = 'RTL';
            setMode('RTL');
            return true;
        }
        return false;
    }
    function setMode(name) {
        if (name === 'AUTO')
            return ap.startItem(Math.max(1, ap.mission.current));
        if (name === 'TAKEOFF') {
            const yaw = eulerOf(s.q)[2];
            runway = { r: local(), q: [Math.cos(yaw), Math.sin(yaw)], yaw };
            path = { kind: 'line', r: runway.r, q: runway.q, alt: () => T.rtl_alt_m };
            ap.takeoffPitch = T.takeoff_pitch_deg * DEG;
            ap.takeoffAlt = T.rtl_alt_m;
            phase = ap.landed ? 'roll' : 'climb';
            return;
        }
        if (name === 'RTL')
            return orbitHere([ap.homeLocal[0], ap.homeLocal[1]], T.rtl_alt_m);
        if (!ap.landed)
            orbitHere();
    }
    /** ch. 10: the course to fly on the path, and a roll feed-forward on an orbit. */
    function follow() {
        const p = local();
        if (path.kind === 'line') {
            const chiQ = Math.atan2(path.q[1], path.q[0]), chi = course();
            const chiQw = chiQ + 2 * Math.PI * Math.round((chi - chiQ) / (2 * Math.PI));
            const epy = -Math.sin(chiQ) * (p[0] - path.r[0]) + Math.cos(chiQ) * (p[1] - path.r[1]);
            return { chi: chiQw - T.chi_inf_deg * DEG * (2 / Math.PI) * Math.atan(T.k_path * epy), ff: 0 };
        }
        const d = Math.hypot(p[0] - path.c[0], p[1] - path.c[1]), chi = course();
        let phi = Math.atan2(p[1] - path.c[1], p[0] - path.c[0]);
        phi += 2 * Math.PI * Math.round((chi - phi) / (2 * Math.PI));
        const Va = Math.max(s.out.Va ?? 0, 10), err = (d - path.R) / path.R;
        return { chi: phi + path.dir * (Math.PI / 2 + Math.atan(T.k_orbit * err)), ff: err < 10 ? path.dir * Math.atan(Va * Va / (g * path.R)) : 0 };
    }
    let surf = [0, 0, 0], thetaPrev = 0, phiPrev = 0;
    function control(dt) {
        if (!ap.armed) {
            s.throttle = 0;
            throttleCmd = 0;
            return;
        }
        const Va = s.out.Va ?? 0, G = gains(Va), [roll, pitch, yaw] = eulerOf(s.q), h = altitude(), v = ap.vNed(), climb = -v[2];
        const onGround = s.ground;
        let phiC = 0, thetaC = 0, throttle = 0, heading = null, rollMax = T.roll_max_deg * DEG;
        if (!path || phase === 'ground') {
            // Armed on the ground with nothing to fly: throttle closed, surfaces centred.
            s.throttle = 0;
            throttleCmd = 0;
            surf = [0, 0, 0];
            s.inputs[0] = 0; s.inputs[1] = 0; s.inputs[2] = 0;
            return;
        }
        if (phase === 'roll' && !onGround && h > 1)
            phase = 'climb';
        if (phase === 'climb' && h >= ap.takeoffAlt - 1) {
            // The take-off is done at its altitude: the mission goes on from here, TAKEOFF mode circles here.
            phase = 'air';
            legFrom = { at: local(), alt: ap.takeoffAlt };
            if (ap.mode === 'AUTO')
                ap.reachedItem();
            else
                orbitHere(local(), ap.takeoffAlt);
        }
        if (phase !== 'roll')
            manage();
        if (phase === 'roll' || (phase === 'climb' && h < T.takeoff_zone_m)) {
            // ArduPlane's take-off and Beard and McLain's take-off zone: full throttle, wings level on the runway
            // heading; at the rotate speed, the take-off pitch.
            throttle = 1;
            heading = runway.yaw;
            thetaC = phase === 'roll' && Va < T.rotate_ms ? 0 : ap.takeoffPitch;
            zone = null;
        }
        else if (phase === 'air' || phase === 'approach' || phase === 'climb') {
            const f = follow(), e = wrap(f.chi - course());
            const raw = G.kpChi * e + G.kiChi * I.chi + f.ff;
            phiC = clamp(raw, -rollMax, rollMax);
            if (raw === phiC && Va > 10)
                I.chi = clamp(I.chi + e * dt, -0.3, 0.3);
            const hc = path.alt(), eh = hc - h;
            // ch. 6.2's zones: climb (full throttle, airspeed on pitch), descend (throttle closed, airspeed on pitch), hold.
            // On the approach the pitch holds the glide's altitude whatever the error: a landing never dives to it.
            const z = phase === 'approach' || Math.abs(eh) <= T.altitude_zone_m ? 'hold' : eh > 0 ? 'climb' : 'descend';
            const Vc = phase === 'approach' ? T.approach_ms : T.cruise_ms, eV = Vc - Va;
            if (z !== zone) {
                // A bumpless change: the new zone's integrators start where the pitch and the throttle are.
                I.h = G.kiH ? (pitch - G.kpH * eh) / G.kiH : 0;
                I.V2 = G.kiV2 ? (pitch - G.kpV2 * eV) / G.kiV2 : 0;
                I.V = G.kiV ? (throttleCmd - G.trim - G.kpV * eV) / G.kiV : 0;
                zone = z;
            }
            if (z === 'hold') {
                const th = G.kpH * eh + G.kiH * I.h;
                thetaC = clamp(th, T.pitch_min_deg * DEG, T.pitch_max_deg * DEG);
                if (th === thetaC)
                    I.h += eh * dt;
                const tr = G.trim + G.kpV * eV + G.kiV * I.V;
                throttle = clamp(tr, 0, 1);
                if (tr === throttle)
                    I.V += eV * dt;
            }
            else {
                throttle = z === 'climb' ? 1 : 0;
                const th = G.kpV2 * eV + G.kiV2 * I.V2;
                thetaC = clamp(th, z === 'climb' ? 0 : T.pitch_min_deg * DEG, z === 'climb' ? T.pitch_max_deg * DEG : 0);
                if (th === thetaC)
                    I.V2 += eV * dt;
            }
            if (phase === 'approach' && h < T.flare_alt_m) {
                phase = 'flare';
                flareSink = Math.max(-climb, T.flare_sink_ms);
                I.flare = thetaPrev;
                ap.text(6, `Flare ${h.toFixed(1)}m sink=${(-climb).toFixed(2)}`);
            }
        }
        if (phase === 'flare') {
            // The flare: wings level on the runway line, the sink asked for falling with the height to TECS_LAND_SINK,
            // the pitch from the sink's error (PI, from the pitch asked for when it began), the throttle holding the
            // approach speed: ArduPlane closes it, but at 0 this airframe's windmilling propeller stalls it in the flare.
            const f = follow();
            heading = null;
            rollMax = T.level_roll_max_deg * DEG;
            phiC = clamp(G.kpChi * wrap(f.chi - course()), -rollMax, rollMax);
            const sinkC = T.flare_sink_ms + (flareSink - T.flare_sink_ms) * clamp(h / T.flare_alt_m, 0, 1), e = (-climb) - sinkC;
            // The bound is on the pitch asked for: at the pitch loop's DC gain (ch. 6.2, K_theta_DC) it gives LAND_PITCH_DEG.
            const most = T.flare_pitch_max_deg * DEG / G.KthDC;
            I.flare = clamp(I.flare + T.flare_ki * e * dt, 0, most);
            thetaC = clamp(I.flare + T.flare_k * e, 0, most);
            const tr = G.trim + G.kpV * (T.approach_ms - Va) + G.kiV * I.V;
            throttle = clamp(tr, 0, 1);
            if (tr === throttle)
                I.V += (T.approach_ms - Va) * dt;
            if (onGround) {
                phase = 'rollout';
                ap.text(6, `Touchdown ${(-climb).toFixed(2)} m/s sink`);
            }
        }
        if (phase === 'rollout') {
            // On the ground: throttle closed, nose down onto its wheel, wings level, on the runway heading.
            throttle = 0;
            thetaC = 0;
            phiC = 0;
            heading = runway.yaw;
        }
        // ch. 6.1: roll from the ailerons; ch. 6.2: pitch from the elevator. The rudder: a yaw damper in the air, the
        // heading on the ground (it steers by the rudder's yaw moment; the wheels hold across). The bank asked for moves
        // at most roll_rate_deg_s, so a new leg or a turn's end does not overshoot the roll limit.
        const dPhi = T.roll_rate_deg_s * DEG * dt;
        phiC = clamp(phiC, phiPrev - dPhi, phiPrev + dPhi);
        phiPrev = phiC;
        thetaPrev = thetaC;
        const da = clamp(G.kpPhi * (phiC - roll) - G.kdPhi * s.w[0], -travel.aileron_rad, travel.aileron_rad);
        const de = clamp(G.kpTh * (thetaC - pitch) - G.kdTh * s.w[1], -travel.elevator_rad, travel.elevator_rad);
        let dr = -sgnDr * T.yaw_damper_kr * s.w[2];
        if (heading !== null && (onGround || phase === 'roll'))
            dr += sgnDr * T.heading_ground_k * wrap(heading - yaw);
        dr = clamp(dr, -travel.rudder_rad, travel.rudder_rad);
        s.inputs[0] = da; s.inputs[1] = de; s.inputs[2] = dr;
        surf = [da / travel.aileron_rad, de / travel.elevator_rad, dr / travel.rudder_rad];
        throttleCmd = throttle;
        s.throttle = throttle;
    }
    return {
        type: 1, modes: PLANE_MODES, startMode: 'AUTO', flown: new Set(['AUTO', 'TAKEOFF', 'RTL', 'LOITER', 'GUIDED']), landedS: T.landed_s,
        setMode, startItem, control,
        missionDone() { if (!ap.landed)
            orbitHere(); },
        armed() { phase = 'ground'; path = null; zone = null; Object.keys(I).forEach(k2 => { I[k2] = 0; }); },
        disarmed() { s.throttle = 0; throttleCmd = 0; phase = 'ground'; path = null; },
        // ArduPlane takes NAV_TAKEOFF as a command only on a QuadPlane: a plane takes off by a mission or TAKEOFF mode.
        takeoff: () => 3,
        rested() {
            if (ap.armed && (phase === 'rollout' || phase === 'flare')) {
                ap.text(6, 'Land complete');
                phase = 'ground';
                ap.disarm('Disarming motors');
            }
        },
        phase: () => (phase === 'roll' || phase === 'climb' ? 'takeoff' : phase === 'approach' || phase === 'flare' || phase === 'rollout' ? 'landing' : 'air'),
        throttle: () => s.throttle,
        // ArduPlane's default outputs: 1 aileron, 2 elevator, 3 throttle, 4 rudder.
        servos: () => [surf[0], surf[1], 2 * s.throttle - 1, surf[2]],
        state: () => ({ phase, zone, path: path?.kind ?? null })
    };
}
