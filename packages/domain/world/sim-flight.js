/**
 * Aircraft in a simulation (docs/formats.md § simulation aircraft, docs/research/flight-dynamics.md): a 6-DOF rigid body
 * with lift, drag and thrust in the scene's air. A definition declares its `airframe` (published numbers, each with its
 * source); a scene places it (`aircraft`) and says what air it flies in (`air`: the wind, the temperature and the
 * pressure, the same solver input the Matrix's weather stream writes on a 3D document's `environment`). Pure: no DOM,
 * no files, no engine.
 *
 * Frames. The scene is ENU (x east, y north, z up). Inside, the body is integrated in NED with the body axes FRD
 * (forward, right, down), the convention of the sources (Beard and McLain; ArduPilot's ATTITUDE). The quaternion is
 * body to NED, [w, x, y, z]: MAVLink's q1..q4.
 *
 *   fixed-wing   Beard and McLain, Small Unmanned Aircraft (2nd ed.), ch. 4: lift and drag in the stability axes (a
 *                blend from the linear lift to a flat plate past alpha0), side force, the three moments with their
 *                rate and control derivatives, and the propeller of McLain's supplement: the motor's speed from its
 *                voltage, the propeller's thrust and torque from their fits in the advance ratio.
 *   multirotor   PX4's SITL motor model (gazebo_motor_model): thrust kF w^2 along -z, the yaw reaction kM per newton,
 *                each motor a first-order lag (up and down time constants), a rotor drag and a rolling moment
 *                proportional to |w| and the air's velocity across the disc. No body drag: the source has none.
 *
 * The ground is the plane z = 0 of the scene. An airframe's `gear` names the points that touch it: each is a spring
 * and a damper along the vertical and a Coulomb friction across it (regularised under 0.1 m/s). The first `wheels` of
 * them are wheels: along the body's heading they roll (`rolling`, the rolling resistance), across it they hold
 * (`friction`); the others are skids. Its numbers are not in the sources: they are the definition's, and it says so.
 *
 * The air. A scene's `air` is one steady state (wind, temperature, pressure) or a list of `samples` over the scene's
 * time, each a state at `t_s`: between two samples the air is their linear interpolation, before the first and after
 * the last it is that sample's. `airFromWeatherFrames` writes the samples from the weather stream's frames (the
 * worldview source noaa-metar-weather, the stream the Matrix's air is read from). The air is held over one step.
 *
 * Energy. `energy` is the craft's in the air's frame (1/2 m |v - wind|^2 + 1/2 w.Jw + m g h, plus what its gear
 * springs hold); `work` is what its thrust has put in, in that frame (the propeller's force and torque, the rotors'
 * thrust and yaw reaction), summed by the trapezoid rule. In flight, with no ground, lift does no work in the air's
 * frame and drag only takes, so energy - work does not grow: the end-to-end test holds that.
 */
const finite = x => typeof x === 'number' && Number.isFinite(x);
export const AIRFRAME_KINDS = Object.freeze(['fixed-wing', 'multirotor']);
/** Inputs a frame records for each aircraft: a fixed-wing's three surfaces (rad), a multirotor's rotor speeds (rad/s). */
export const MAX_INPUTS = 8;
/** What a frame records of each aircraft, after its id: ENU position and velocity, ENU/FLU quaternion for drawing, the attitude (NED/FRD), body rates, the air data, the throttle, the inputs, the thrust, the energy and the wind it flew in (ENU). */
export const AIRCRAFT_FIELDS = Object.freeze(['x', 'y', 'z', 'vx', 'vy', 'vz', 'qx', 'qy', 'qz', 'qw', 'roll', 'pitch', 'yaw', 'p', 'q', 'r', 'airspeed', 'alpha', 'beta', 'on_ground', 'throttle', ...Array.from({ length: MAX_INPUTS }, (_, i) => `in${i}`), 'thrust', 'energy', 'work', 'wind_x', 'wind_y', 'wind_z']);
/** The gas constant of dry air (J/(kg K)). The air's humidity is not in its density here. */
const R_DRY = 287.05;
const FW = ['CL0', 'CLalpha', 'CLq', 'CLde', 'CDp', 'CDq', 'CDde', 'Cm0', 'Cmalpha', 'Cmq', 'Cmde', 'M', 'alpha0', 'CY0', 'CYbeta', 'CYp', 'CYr', 'CYda', 'CYdr', 'Cl0', 'Clbeta', 'Clp', 'Clr', 'Clda', 'Cldr', 'Cn0', 'Cnbeta', 'Cnp', 'Cnr', 'Cnda', 'Cndr'];
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
/** Why an airframe cannot be flown, or [] (models.js validates a definition with it). Nothing is filled in. */
export function airframeProblems(a) {
    const out = [], need = (ok, what) => { if (!ok)
        out.push(what); };
    if (!a || typeof a !== 'object')
        return ['airframe is an object'];
    need(AIRFRAME_KINDS.includes(a.kind), `airframe kind is ${AIRFRAME_KINDS.join(' or ')}`);
    need(finite(a.mass_kg) && a.mass_kg > 0, 'airframe mass_kg is a positive number');
    const J = a.inertia_kg_m2;
    need(J && ['xx', 'yy', 'zz'].every(k => finite(J[k]) && J[k] > 0) && (J.xz === undefined || finite(J.xz)), 'airframe inertia_kg_m2 is { xx, yy, zz, xz? } about the body axes (FRD), kg m^2');
    need(a.source && typeof a.source.publisher === 'string' && typeof a.source.url === 'string', 'airframe source { publisher, url } names where its numbers were published');
    const g = a.gear;
    need(g && Array.isArray(g.points_m) && g.points_m.length >= 1 && g.points_m.every(vec3) && [g.stiffness_n_m, g.damping_n_s_m, g.friction].every(x => finite(x) && x >= 0), 'airframe gear is { points_m: [[x, y, z] FRD …], stiffness_n_m, damping_n_s_m, friction } (per point)');
    need(g?.wheels === undefined ? g?.rolling === undefined : Number.isInteger(g.wheels) && g.wheels >= 1 && g.wheels <= (g.points_m?.length ?? 0) && finite(g.rolling) && g.rolling >= 0, 'airframe gear wheels (how many of the first points roll) and rolling (their rolling resistance) come together');
    if (a.kind === 'fixed-wing') {
        const w = a.wing ?? {};
        need(['area_m2', 'span_m', 'chord_m', 'oswald'].every(k => finite(w[k]) && w[k] > 0), 'a fixed-wing\'s wing is { area_m2, span_m, chord_m, oswald }');
        need(a.aero && FW.every(k => finite(a.aero[k])), `a fixed-wing's aero declares ${FW.join(', ')}`);
        const p = a.propeller ?? {}, m = a.motor ?? {};
        need(finite(p.diameter_m) && p.diameter_m > 0 && [p.ct, p.cq].every(c => Array.isArray(c) && c.length === 3 && c.every(finite)), 'a fixed-wing\'s propeller is { diameter_m, ct: [CT0, CT1, CT2], cq: [CQ0, CQ1, CQ2] } in the advance ratio');
        need(['kv_rpm_per_v', 'resistance_ohm', 'no_load_current_a', 'max_voltage_v'].every(k => finite(m[k]) && m[k] > 0), 'a fixed-wing\'s motor is { kv_rpm_per_v, resistance_ohm, no_load_current_a, max_voltage_v }');
        const s = a.surfaces ?? {};
        need(['aileron_rad', 'elevator_rad', 'rudder_rad'].every(k => finite(s[k]) && s[k] > 0), 'a fixed-wing\'s surfaces are { aileron_rad, elevator_rad, rudder_rad }: each one\'s travel either way');
    }
    if (a.kind === 'multirotor') {
        need(Array.isArray(a.rotors) && a.rotors.length >= 3 && a.rotors.length <= MAX_INPUTS && a.rotors.every(r => vec3(r?.at_m) && ['cw', 'ccw'].includes(r.spin)), `a multirotor's rotors are 3 to ${MAX_INPUTS} of { at_m: [x, y, z] FRD, spin: cw | ccw (seen from above) }`);
        const r = a.rotor ?? {};
        need(['thrust_n_per_rad2_s2', 'moment_m', 'max_rad_s', 'tau_up_s', 'tau_down_s'].every(k => finite(r[k]) && r[k] > 0) && ['drag_coefficient', 'rolling_moment_coefficient'].every(k => finite(r[k]) && r[k] >= 0), 'a multirotor\'s rotor is { thrust_n_per_rad2_s2, moment_m, max_rad_s, tau_up_s, tau_down_s, drag_coefficient, rolling_moment_coefficient }');
    }
    return out;
}
/** A definition's airframe as the engine flies it, or a throw that says what is missing. */
export function airframeOf(definition, ref = 'the definition') {
    const a = definition?.airframe;
    if (!a)
        throw Error(`${ref} declares no airframe, so it does not fly`);
    const problems = airframeProblems(a);
    if (problems.length)
        throw Error(`${ref}: ${problems.join('; ')}`);
    const J = a.inertia_kg_m2, xz = J.xz ?? 0, det = J.xx * J.zz - xz * xz;
    const model = { kind: a.kind, a, m: a.mass_kg, J: { xx: J.xx, yy: J.yy, zz: J.zz, xz }, Jinv: { xx: J.zz / det, zz: J.xx / det, xz: xz / det, yy: 1 / J.yy }, gear: a.gear, inputs: a.kind === 'fixed-wing' ? 3 : a.rotors.length };
    if (a.kind === 'multirotor') {
        model.rotors = a.rotors.map(r => ({ at: r.at_m, s: r.spin === 'ccw' ? 1 : -1 }));
        model.rotor = a.rotor;
    }
    return model;
}
const stateOf = a => ({ rho: a.pressure_pa / (R_DRY * a.temperature_k), wind: [a.wind[1], a.wind[0], -a.wind[2]] });
/**
 * The scene's air as the integrator reads it: `at(t)` is the air at the scene's time t (s), its density from its
 * pressure and temperature (dry air) and its wind as NED. Samples are interpolated in wind, temperature and pressure.
 */
export function airOf(air) {
    if (!air)
        throw Error('aircraft fly in the scene\'s air: declare air { wind: [east, north, up] m/s, temperature_k, pressure_pa } or air { samples: [{ t_s, wind, temperature_k, pressure_pa } …] }');
    if (!air.samples) {
        const now = stateOf(air);
        return { scene: air, at: () => now };
    }
    const S = air.samples;
    return {
        scene: air,
        at(t) {
            if (t <= S[0].t_s)
                return stateOf(S[0]);
            const i = S.findIndex(x => x.t_s > t);
            if (i < 0)
                return stateOf(S.at(-1));
            const a = S[i - 1], b = S[i], f = (t - a.t_s) / (b.t_s - a.t_s), mix = (x, y) => x + (y - x) * f;
            return stateOf({ wind: a.wind.map((w, k) => mix(w, b.wind[k])), temperature_k: mix(a.temperature_k, b.temperature_k), pressure_pa: mix(a.pressure_pa, b.pressure_pa) });
        }
    };
}
/** A meteorological wind (speed, the direction it comes from, clockwise from north) as the vector it blows along, ENU. */
export const windToward = (speed, fromDeg) => { const to = (fromDeg + 180) * Math.PI / 180; return [speed * Math.sin(to), speed * Math.cos(to), 0]; };
/**
 * The weather stream's frames (lines of the worldview source noaa-metar-weather's integral: { sourceId, recordedAt,
 * observations: [{ occurredAt, entity, attributes: { windSpeedMs, windDirectionDeg, temperatureC, surfacePressureHpa } }] })
 * as a scene's air over time: one sample a time the stream observed, its `t_s` from `from` (an ISO time, the scene's
 * t = 0), from the last observation at or before `from` to `until` (an ISO time; default: the last). `entity` names the
 * sample point (worldview-anchor:matrix-anchor by default). An observation that lacks one of the four is refused, not
 * filled in; a time observed twice takes the frame recorded last. → { samples, source }, or a throw.
 */
export function airFromWeatherFrames(frames, { from, until = null, entity = 'worldview-anchor:matrix-anchor' } = {}) {
    const t0 = Date.parse(from), t1 = until === null ? Infinity : Date.parse(until);
    if (!Number.isFinite(t0))
        throw Error('from is the ISO time of the scene\'s t = 0');
    const byTime = new Map(), need = ['windSpeedMs', 'windDirectionDeg', 'temperatureC', 'surfacePressureHpa'];
    for (const f of frames) {
        if (f?.sourceId !== 'noaa-metar-weather')
            throw Error(`a weather frame is the noaa-metar-weather stream's, not ${f?.sourceId}`);
        for (const o of f.observations ?? []) {
            if (o.entity?.id !== entity)
                continue;
            const v = k => o.attributes?.[k]?.value, missing = need.filter(k => !finite(v(k)));
            if (missing.length)
                throw Error(`the observation at ${new Date(o.occurredAt).toISOString()} carries no ${missing.join(', ')}: half an observation is not the air`);
            const had = byTime.get(o.occurredAt);
            if (!had || had.recordedAt <= f.recordedAt)
                byTime.set(o.occurredAt, { recordedAt: f.recordedAt, wind: windToward(v('windSpeedMs'), v('windDirectionDeg')), temperature_k: v('temperatureC') + 273.15, pressure_pa: v('surfacePressureHpa') * 100 });
        }
    }
    const times = [...byTime.keys()].sort((a, b) => a - b), first = times.filter(t => t <= t0).at(-1) ?? times[0];
    const kept = times.filter(t => t >= first && t <= t1);
    if (!kept.length)
        throw Error(`the weather frames hold no observation of ${entity} from ${from}${until ? ` to ${until}` : ''}`);
    const samples = kept.map(t => { const x = byTime.get(t); return { t_s: (t - t0) / 1000, wind: x.wind.map(w => Math.round(w * 1e4) / 1e4), temperature_k: Math.round(x.temperature_k * 100) / 100, pressure_pa: Math.round(x.pressure_pa) }; });
    return { samples, source: `noaa-metar-weather frames of ${entity}, ${new Date(kept[0]).toISOString()} to ${new Date(kept.at(-1)).toISOString()}; t_s 0 at ${new Date(t0).toISOString()}` };
}
/**
 * A 3D document's `environment` (3d-core environment.ts; the Matrix's, which its weather stream writes) as a scene's
 * air: its bulk flow is the wind, its dry-bulb temperature and absolute pressure the air's. Its provenance goes with it.
 */
export function airFromEnvironment(env) {
    if (!env || !vec3(env.bulkFlowMps) || !finite(env.dryBulbTemperatureK) || !finite(env.absolutePressurePa))
        return null;
    const src = env.provenance?.source;
    return { wind: [...env.bulkFlowMps], temperature_k: env.dryBulbTemperatureK, pressure_pa: env.absolutePressurePa, ...(typeof src === 'string' && src ? { source: src } : {}) };
}
/** Why a scene's air or one aircraft entry is not valid, or [] (sim.js validateSim). */
export function airProblems(air) {
    if (air === undefined)
        return [];
    if (!air || typeof air !== 'object')
        return ['air is { wind, temperature_k, pressure_pa, source? } or { samples, source? }'];
    const out = [], steady = ['wind', 'temperature_k', 'pressure_pa'];
    for (const k of Object.keys(air))
        if (![...steady, 'samples', 'source'].includes(k))
            out.push(`air: unknown field ${k}`);
    if (air.source !== undefined && typeof air.source !== 'string')
        out.push('air source names where the air was read');
    if (air.samples === undefined)
        return [...out, ...stateProblems(air, 'air')];
    if (steady.some(k => air[k] !== undefined))
        out.push('air is steady (wind, temperature_k, pressure_pa) or over time (samples), not both');
    if (!Array.isArray(air.samples) || !air.samples.length)
        return [...out, 'air samples is a list of { t_s, wind, temperature_k, pressure_pa }'];
    air.samples.forEach((x, i) => {
        for (const k of Object.keys(x ?? {}))
            if (![...steady, 't_s'].includes(k))
                out.push(`air sample ${i + 1}: unknown field ${k}`);
        if (!finite(x?.t_s) || (i && !(x.t_s > air.samples[i - 1].t_s)))
            out.push(`air sample ${i + 1}: t_s is the scene's time in seconds, after the sample before it`);
        out.push(...stateProblems(x, `air sample ${i + 1}`));
    });
    return out;
}
function stateProblems(a, where) {
    const out = [];
    if (!vec3(a?.wind))
        out.push(`${where} wind is [east, north, up] in m/s (a 3D document's environment.bulkFlowMps)`);
    if (!(finite(a?.temperature_k) && a.temperature_k > 150 && a.temperature_k < 350))
        out.push(`${where} temperature_k is kelvin, 150 to 350`);
    if (!(finite(a?.pressure_pa) && a.pressure_pa > 1000 && a.pressure_pa < 120000))
        out.push(`${where} pressure_pa is pascals, 1000 to 120000`);
    return out;
}
export function aircraftEntryProblems(e) {
    const out = [];
    for (const k of Object.keys(e ?? {}))
        if (!['id', 'device', 'at', 'heading_deg', 'airspeed', 'home'].includes(k))
            out.push(`aircraft ${e.id}: unknown field ${k}`);
    if (typeof e?.device !== 'string' || !e.device)
        out.push(`aircraft ${e?.id}: device is the ref of its definition`);
    if (!vec3(e?.at))
        out.push(`aircraft ${e?.id}: at is [x, y, z] (east, north, up) in metres`);
    if (e?.heading_deg !== undefined && !finite(e.heading_deg))
        out.push(`aircraft ${e.id}: heading_deg is degrees from north, toward east`);
    if (e?.airspeed !== undefined && !(finite(e.airspeed) && e.airspeed >= 0))
        out.push(`aircraft ${e.id}: airspeed (m/s along its heading, a launch in the air) is a non-negative number`);
    const h = e?.home;
    if (h !== undefined && !(h && finite(h.lat) && finite(h.lon) && finite(h.alt_m) && Math.abs(h.lat) <= 90 && Math.abs(h.lon) <= 180))
        out.push(`aircraft ${e.id}: home is { lat, lon, alt_m }: where the scene's origin is on the Earth (its autopilot reports positions from it); alt_m is metres above the geoid (orthometric, NAVD 88 in the United States)`);
    return out;
}
// Small vector and quaternion helpers. Quaternions are [w, x, y, z], body to NED.
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The rotation matrix (row-major) of q: body to NED. */
export function rotOf(q) {
    const [w, x, y, z] = q;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
}
const mul = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const mulT = (R, v) => [R[0] * v[0] + R[3] * v[1] + R[6] * v[2], R[1] * v[0] + R[4] * v[1] + R[7] * v[2], R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];
/** Roll, pitch, yaw (rad; ZYX, yaw from north) of q. */
export function eulerOf(q) {
    const [w, x, y, z] = q;
    return [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)), Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))), Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))];
}
export function quatOfEuler(roll, pitch, yaw) {
    const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}
/** The ENU/FLU quaternion [x, y, z, w] of a body-to-NED quaternion, as the scene's bodies carry theirs. */
export function enuQuat(q) {
    // R_enu_flu = A R B, A swapping north and east and turning down to up, B turning FRD to FLU.
    const R = rotOf(q), M = [R[3], -R[4], -R[5], R[0], -R[1], -R[2], -R[6], R[7], R[8]];
    const t = M[0] + M[4] + M[8];
    let w, x, y, z;
    if (t > 0) {
        const s = Math.sqrt(t + 1) * 2;
        w = s / 4; x = (M[7] - M[5]) / s; y = (M[2] - M[6]) / s; z = (M[3] - M[1]) / s;
    }
    else if (M[0] > M[4] && M[0] > M[8]) {
        const s = Math.sqrt(1 + M[0] - M[4] - M[8]) * 2;
        w = (M[7] - M[5]) / s; x = s / 4; y = (M[1] + M[3]) / s; z = (M[2] + M[6]) / s;
    }
    else if (M[4] > M[8]) {
        const s = Math.sqrt(1 + M[4] - M[0] - M[8]) * 2;
        w = (M[2] - M[6]) / s; x = (M[1] + M[3]) / s; y = s / 4; z = (M[5] + M[7]) / s;
    }
    else {
        const s = Math.sqrt(1 + M[8] - M[0] - M[4]) * 2;
        w = (M[3] - M[1]) / s; x = (M[2] + M[6]) / s; y = (M[5] + M[7]) / s; z = s / 4;
    }
    return [x, y, z, w];
}
/**
 * An aircraft at its start: at its scene place, level, on its heading, moving at `airspeed` through the air along it
 * (a launch in the air), else at rest on the ground. Inputs: throttle 0, surfaces centred, rotors stopped.
 */
export function flightState(model, entry, air) {
    const yaw = (entry.heading_deg ?? 0) * Math.PI / 180, q = quatOfEuler(0, 0, yaw);
    const [e, n, u] = entry.at, Va = entry.airspeed ?? 0;
    // The body's velocity over the ground is the wind's plus its airspeed along its nose.
    const R = rotOf(q), wb = mulT(R, air.wind), v = [Va + wb[0], wb[1], wb[2]];
    if (!Va)
        v.fill(0);
    return { p: [n, e, -u], v, q, w: [0, 0, 0], throttle: 0, inputs: new Float64Array(model.inputs), omega: new Float64Array(model.kind === 'multirotor' ? model.inputs : 0), cmd: new Float64Array(model.kind === 'multirotor' ? model.inputs : 0), out: { Va: 0, alpha: 0, beta: 0, thrust: 0, ground: 0, power: 0 }, work: 0, ground: false };
}
/**
 * A fixed-wing's propeller at airspeed `Va` and `throttle` in air of density `rho`: McLain's model. The motor's speed
 * W solves a W^2 + b W + c = 0 at the voltage the throttle gives; then the thrust T (N) and torque Q (N m).
 */
export function propellerOf(a, rho, Va, throttle) {
    const pr = a.propeller, mo = a.motor, D = pr.diameter_m, KQ = 60 / (2 * Math.PI * mo.kv_rpm_per_v), Rm = mo.resistance_ohm, V = mo.max_voltage_v * throttle;
    const A = rho * D ** 5 * pr.cq[0] / (2 * Math.PI) ** 2, B = rho * D ** 4 * pr.cq[1] * Va / (2 * Math.PI) + KQ * KQ / Rm, C = rho * D ** 3 * pr.cq[2] * Va * Va - KQ * V / Rm + KQ * mo.no_load_current_a;
    const disc = B * B - 4 * A * C, W = disc > 0 ? Math.max(0, (-B + Math.sqrt(disc)) / (2 * A)) : 0;
    if (!(W > 0))
        return { T: 0, Q: 0, W: 0 };
    const J = 2 * Math.PI * Va / (W * D), n2 = (W / (2 * Math.PI)) ** 2;
    return { T: rho * n2 * D ** 4 * (pr.ct[0] + pr.ct[1] * J + pr.ct[2] * J * J), Q: rho * n2 * D ** 5 * (pr.cq[0] + pr.cq[1] * J + pr.cq[2] * J * J), W };
}
/** Fixed-wing forces and moments (body, FRD) and the thrust's power in the air's frame. Beard and McLain ch. 4. */
function fixedWing(model, s, air, va, out) {
    const a = model.a, { area_m2: S, span_m: b, chord_m: c, oswald: e } = a.wing, k = a.aero, [da, de, dr] = s.inputs;
    const [ur, vr, wr] = va, Va = Math.hypot(ur, vr, wr), [p, q, r] = s.w;
    const F = [0, 0, 0], M = [0, 0, 0];
    let alpha = 0, beta = 0;
    if (Va > 0.5) {
        alpha = Math.atan2(wr, ur);
        beta = Math.asin(vr / Va);
        const qbar = 0.5 * air.rho * Va * Va, AR = b * b / S;
        const em = Math.exp(-k.M * (alpha - k.alpha0)), ep = Math.exp(k.M * (alpha + k.alpha0)), sigma = (1 + em + ep) / ((1 + em) * (1 + ep));
        const lin = k.CL0 + k.CLalpha * alpha, sa = Math.sin(alpha), ca = Math.cos(alpha);
        const CL = (1 - sigma) * lin + sigma * 2 * Math.sign(alpha) * sa * sa * ca, CD = k.CDp + lin * lin / (Math.PI * e * AR);
        const lift = qbar * S * (CL + k.CLq * c * q / (2 * Va) + k.CLde * de), drag = qbar * S * (CD + k.CDq * c * q / (2 * Va) + k.CDde * de);
        F[0] = -ca * drag + sa * lift;
        F[2] = -sa * drag - ca * lift;
        F[1] = qbar * S * (k.CY0 + k.CYbeta * beta + k.CYp * b * p / (2 * Va) + k.CYr * b * r / (2 * Va) + k.CYda * da + k.CYdr * dr);
        M[0] = qbar * S * b * (k.Cl0 + k.Clbeta * beta + k.Clp * b * p / (2 * Va) + k.Clr * b * r / (2 * Va) + k.Clda * da + k.Cldr * dr);
        M[1] = qbar * S * c * (k.Cm0 + k.Cmalpha * alpha + k.Cmq * c * q / (2 * Va) + k.Cmde * de);
        M[2] = qbar * S * b * (k.Cn0 + k.Cnbeta * beta + k.Cnp * b * p / (2 * Va) + k.Cnr * b * r / (2 * Va) + k.Cnda * da + k.Cndr * dr);
    }
    const { T, Q } = propellerOf(a, air.rho, Va, s.throttle);
    F[0] += T;
    M[0] -= Q;
    Object.assign(out, { Va, alpha, beta, thrust: T, power: T * ur - Q * p });
    return [F, M];
}
/** Multirotor forces and moments (body, FRD): PX4's SITL motor model at each rotor's present speed. */
function multirotor(model, s, air, va, out) {
    const r = model.rotor, F = [0, 0, 0], M = [0, 0, 0];
    let thrust = 0, power = 0;
    model.rotors.forEach((rot, i) => {
        const w = s.omega[i], T = r.thrust_n_per_rad2_s2 * w * w, at = rot.at;
        // The air at the disc, across its axis (the body's z).
        const v = [va[0] + s.w[1] * at[2] - s.w[2] * at[1], va[1] + s.w[2] * at[0] - s.w[0] * at[2], va[2] + s.w[0] * at[1] - s.w[1] * at[0]], across = [v[0], v[1], 0];
        const f = [-Math.abs(w) * r.drag_coefficient * across[0], -Math.abs(w) * r.drag_coefficient * across[1], -T];
        const m = cross(at, f);
        F[0] += f[0]; F[1] += f[1]; F[2] += f[2];
        // A rotor turning ccw seen from above turns about -z (FRD): its reaction on the body is about +z.
        const yaw = rot.s * r.moment_m * T;
        M[0] += m[0] - Math.abs(w) * r.rolling_moment_coefficient * across[0];
        M[1] += m[1] - Math.abs(w) * r.rolling_moment_coefficient * across[1];
        M[2] += m[2] + yaw;
        thrust += T;
        power += -T * v[2] + yaw * s.w[2];
    });
    const Va = Math.hypot(...va);
    Object.assign(out, { Va, alpha: Va > 0.5 ? Math.atan2(va[2], va[0]) : 0, beta: Va > 0.5 ? Math.asin(va[1] / Va) : 0, thrust, power });
    return [F, M];
}
/**
 * The speed (m/s) under which a wheel's rolling resistance falls off linearly, so a parked aircraft is held, not pushed
 * along by the wind: it creeps at wind force / (rolling N / ROLL_EPS), here a few millimetres a second (0.1 gave 4 cm/s,
 * 100 m in a quarter of an hour of simulated time). Stable at the 400 Hz step for a wheel load of 500 N.
 */
const ROLL_EPS = 0.01;
/** The time derivative of [p, v, q, w] (NED position, body velocity over the ground, quaternion, body rates). */
function derivative(model, s, air, g, out) {
    const R = rotOf(s.q), wb = mulT(R, air.wind), va = [s.v[0] - wb[0], s.v[1] - wb[1], s.v[2] - wb[2]];
    const [F, M] = model.kind === 'fixed-wing' ? fixedWing(model, s, air, va, out) : multirotor(model, s, air, va, out);
    const gb = mulT(R, g);
    F[0] += model.m * gb[0]; F[1] += model.m * gb[1]; F[2] += model.m * gb[2];
    // The gear on the ground plane (d = 0): spring and damper along the vertical, friction across it.
    const gear = model.gear;
    let touching = 0, springE = 0;
    // A wheel rolls along the body's heading over the ground and holds across it.
    const hx = Math.hypot(R[0], R[3]) || 1, head = [R[0] / hx, R[3] / hx], wheels = gear.wheels ?? 0;
    gear.points_m.forEach((at, i) => {
        const pn = mul(R, at), d = s.p[2] + pn[2];
        if (d <= 0)
            return;
        const vb = [s.v[0] + s.w[1] * at[2] - s.w[2] * at[1], s.v[1] + s.w[2] * at[0] - s.w[0] * at[2], s.v[2] + s.w[0] * at[1] - s.w[1] * at[0]], vn = mul(R, vb);
        const N = Math.max(0, gear.stiffness_n_m * d + gear.damping_n_s_m * vn[2]);
        let f;
        if (i < wheels) {
            const along = vn[0] * head[0] + vn[1] * head[1], across = -vn[0] * head[1] + vn[1] * head[0];
            const fa = -gear.rolling * N * along / Math.max(Math.abs(along), ROLL_EPS), fc = -gear.friction * N * across / Math.max(Math.abs(across), 0.1);
            f = [fa * head[0] - fc * head[1], fa * head[1] + fc * head[0]];
        }
        else {
            const mu = gear.friction * N / Math.max(Math.hypot(vn[0], vn[1]), 0.1);
            f = [-mu * vn[0], -mu * vn[1]];
        }
        const fb = mulT(R, [f[0], f[1], -N]), m = cross(at, fb);
        F[0] += fb[0]; F[1] += fb[1]; F[2] += fb[2];
        M[0] += m[0]; M[1] += m[1]; M[2] += m[2];
        touching++;
        springE += 0.5 * gear.stiffness_n_m * d * d;
    });
    out.ground = touching;
    out.spring = springE;
    const [u, v, w] = s.v, [p, q, r] = s.w, J = model.J, Ji = model.Jinv;
    const dv = [F[0] / model.m + r * v - q * w, F[1] / model.m + p * w - r * u, F[2] / model.m + q * u - p * v];
    // J w' = M - w x J w, with the xz product of inertia.
    const Jw = [J.xx * p - J.xz * r, J.yy * q, J.zz * r - J.xz * p], g2 = cross(s.w, Jw), rhs = [M[0] - g2[0], M[1] - g2[1], M[2] - g2[2]];
    const dw = [Ji.xx * rhs[0] + Ji.xz * rhs[2], Ji.yy * rhs[1], Ji.xz * rhs[0] + Ji.zz * rhs[2]];
    const [qw, qx, qy, qz] = s.q;
    const dq = [0.5 * (-qx * p - qy * q - qz * r), 0.5 * (qw * p + qy * r - qz * q), 0.5 * (qw * q - qx * r + qz * p), 0.5 * (qw * r + qx * q - qy * p)];
    return { dp: mul(R, s.v), dv, dq, dw };
}
const add = (s, d, h) => ({ ...s, p: s.p.map((x, i) => x + d.dp[i] * h), v: s.v.map((x, i) => x + d.dv[i] * h), q: s.q.map((x, i) => x + d.dq[i] * h), w: s.w.map((x, i) => x + d.dw[i] * h) });
/**
 * One step of `dt` seconds (RK4; the inputs, the rotors' speeds and the air held over it). `air` is the air now
 * (`airOf(...).at(t)`), `g` gravity in NED. The rotors
 * first move toward their commanded speeds by their motors' first-order lag, exactly over the step.
 */
export function stepFlight(model, s, air, g, dt) {
    if (model.kind === 'multirotor') {
        const r = model.rotor;
        for (let i = 0; i < s.omega.length; i++) {
            const cmd = Math.max(0, Math.min(r.max_rad_s, s.cmd[i])), tau = cmd > s.omega[i] ? r.tau_up_s : r.tau_down_s;
            s.omega[i] += (cmd - s.omega[i]) * (1 - Math.exp(-dt / tau));
            s.inputs[i] = s.omega[i];
        }
    }
    const o = {}, k1 = derivative(model, s, air, g, o), p0 = o.power;
    const k2 = derivative(model, add(s, k1, dt / 2), air, g, {}), k3 = derivative(model, add(s, k2, dt / 2), air, g, {}), k4 = derivative(model, add(s, k3, dt), air, g, {});
    const comb = (key, i) => (k1[key][i] + 2 * k2[key][i] + 2 * k3[key][i] + k4[key][i]) / 6;
    for (let i = 0; i < 3; i++) {
        s.p[i] += comb('dp', i) * dt;
        s.v[i] += comb('dv', i) * dt;
        s.w[i] += comb('dw', i) * dt;
    }
    for (let i = 0; i < 4; i++)
        s.q[i] += comb('dq', i) * dt;
    const n = Math.hypot(...s.q);
    s.q = s.q.map(x => x / n);
    const end = {};
    derivative(model, s, air, g, end);
    s.work += (p0 + end.power) / 2 * dt;
    s.out = end;
    s.ground = end.ground > 0;
}
/** The craft's energy in the air's frame (J): kinetic, rotational, potential above z = 0 and what its gear springs hold. */
export function energyOf(model, s, air, g) {
    const R = rotOf(s.q), vn = mul(R, s.v), rel = [vn[0] - air.wind[0], vn[1] - air.wind[1], vn[2] - air.wind[2]], J = model.J, [p, q, r] = s.w;
    const rot = 0.5 * (J.xx * p * p + J.yy * q * q + J.zz * r * r - 2 * J.xz * p * r);
    return 0.5 * model.m * dot(rel, rel) + rot + model.m * Math.hypot(...g) * -s.p[2] + (s.out.spring ?? 0);
}
/** One aircraft's frame values, in AIRCRAFT_FIELDS order. */
export function flightValues(model, s, air, g) {
    const R = rotOf(s.q), vn = mul(R, s.v), [roll, pitch, yaw] = eulerOf(s.q), [qx, qy, qz, qw] = enuQuat(s.q);
    const ins = Array.from({ length: MAX_INPUTS }, (_, i) => (i < s.inputs.length ? s.inputs[i] : NaN));
    return [s.p[1], s.p[0], -s.p[2], vn[1], vn[0], -vn[2], qx, qy, qz, qw, roll, pitch, yaw, ...s.w, s.out.Va, s.out.alpha, s.out.beta, s.ground ? 1 : 0, s.throttle, ...ins, s.out.thrust, energyOf(model, s, air, g), s.work, air.wind[1], air.wind[0], -air.wind[2]];
}
/**
 * A command to an aircraft's inputs: `throttle` (0 to 1), a fixed-wing's `aileron`, `elevator`, `rudder` (rad, held
 * to the definition's travel), a multirotor's `rotors` (rad/s each, held to its maximum). A multirotor's throttle sets
 * every rotor to that share of its maximum speed. → the inputs as taken, or a throw for what the airframe has not.
 */
export function flightInputs(model, s, cmd) {
    const took = {};
    if (cmd.throttle !== undefined) {
        if (!finite(cmd.throttle))
            throw Error('throttle is a number from 0 to 1');
        s.throttle = Math.max(0, Math.min(1, cmd.throttle));
        took.throttle = s.throttle;
        if (model.kind === 'multirotor')
            s.cmd.fill(s.throttle * model.rotor.max_rad_s);
    }
    if (model.kind === 'fixed-wing') {
        const lim = model.a.surfaces;
        ['aileron', 'elevator', 'rudder'].forEach((k, i) => {
            if (cmd[k] === undefined)
                return;
            if (!finite(cmd[k]))
                throw Error(`${k} is an angle in radians`);
            const m = lim[`${k}_rad`];
            s.inputs[i] = Math.max(-m, Math.min(m, cmd[k]));
            took[k] = s.inputs[i];
        });
        if (cmd.rotors !== undefined)
            throw Error('a fixed-wing has no rotors: its inputs are throttle, aileron, elevator and rudder');
    }
    else {
        if (cmd.rotors !== undefined) {
            if (!Array.isArray(cmd.rotors) || cmd.rotors.length !== model.rotors.length || !cmd.rotors.every(finite))
                throw Error(`rotors is ${model.rotors.length} speeds in rad/s`);
            cmd.rotors.forEach((w, i) => { s.cmd[i] = Math.max(0, Math.min(model.rotor.max_rad_s, w)); });
            took.rotors = Array.from(s.cmd);
        }
        if (['aileron', 'elevator', 'rudder'].some(k => cmd[k] !== undefined))
            throw Error('a multirotor has no control surfaces: its inputs are throttle and rotors');
    }
    return took;
}
/** Metres north and east of `home` as latitude and longitude (a flat Earth near home; WGS-84's equatorial radius). */
const EARTH_M = 6378137;
export const geoOf = (home, north, east) => ({ lat: home.lat + north / EARTH_M * 180 / Math.PI, lon: home.lon + east / (EARTH_M * Math.cos(home.lat * Math.PI / 180)) * 180 / Math.PI });
export const localOf = (home, lat, lon) => ({ north: (lat - home.lat) * Math.PI / 180 * EARTH_M, east: (lon - home.lon) * Math.PI / 180 * EARTH_M * Math.cos(home.lat * Math.PI / 180) });
export { rotOf as rotationOf, mul as rotate, mulT as rotateBack };
