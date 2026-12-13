/**
 * The host wire's device model (from old commandagi), expressed in this one (docs/devices.md § from old commandagi). Pure data and pure
 * functions: no DOM, network or native devices.
 *
 * The host wire describes a machine as an *embodiment* of a kind (`desktop | phone | camera | robot | sim | printer |
 * laser | cnc | drive | service`, packages/domain/core/src/ontology.ts EMBODIMENT_KINDS) with sensor and actuator
 * lists, a per-family hardware registry (robotHardware.ts; a printer's numbers are its definition's), a machine-driver catalog
 * (machine-drivers.ts) and a host wire that announces `channels` (ChannelSpec: channelId + open stream kind) and
 * `controls` (ControlSpec: channelId + action allowlist) (packages/runtime/host-core/src/protocol.ts). Here there is one
 * ontology: a device definition with channels `{ id, dir, medium, format, dialect?, transport? }`, units placed in
 * worlds, streams recorded in runs, and one driver catalog (drivers.js). A kind is never a behaviour switch: what a
 * machine can do is the formats of its channels.
 *
 * The host wire stays: the ESP32 firmware, the phone bridges, the desktop daemon and the Python runtimes speak it to
 * the thread's Durable Object (docs/commandagi.md §8.7). So this module reads a stream or control announced on that
 * wire as a channel, and turns a host-wire control action into a command record in the channel's format.
 */
import { DRIVERS } from './drivers.js';
const rec = (dir, format) => ({ dir, medium: 'records', format });
const video = format => ({ dir: 'out', medium: 'video', format });
/**
 * Host-wire stream kinds (ChannelSpec.kind; ontology.ts KNOWN_STREAM_KINDS and channelPayload) → the channel they are.
 * dir is from the device's side: a sensor is `out`. The wire's "binary" payloads (point clouds, splats, lidar) are `bytes`.
 */
export const STREAM_KINDS = Object.freeze({
    screen: video('video'), window: video('video'), tab: video('video'), camera: video('video'), freecam: video('video'),
    depth: video('depth'),
    audio: { dir: 'out', medium: 'audio', format: 'audio' },
    lidar: { dir: 'out', medium: 'bytes', format: 'lidar' },
    pointcloud: { dir: 'out', medium: 'bytes', format: 'pointcloud' },
    splat: { dir: 'out', medium: 'bytes', format: 'splat' },
    // A machine's own readout is a state record stream (the wire's `status` carries printer-status-v1 frames, `joints` the
    // servo positions); everything else structured keeps its kind as its format.
    status: rec('out', 'state'), joints: rec('out', 'state'),
    force: rec('out', 'force'), location: rec('out', 'location'), transcript: rec('out', 'transcript'),
    objects: rec('out', 'objects'), events: rec('out', 'events'), scenegraph: rec('out', 'scenegraph'), segments: rec('out', 'segments'),
    pose: rec('out', 'pose'), policy: rec('out', 'policy'), structure: rec('out', 'structure'),
    // An input channel observes what a person pointed at over a surface; a display is a channel to draw into.
    interaction: rec('in', 'input-events'), display: rec('in', 'display-ops'), whiteboard: rec('duplex', 'whiteboard')
});
/** Channel ids are lower-case words here; host-wire ids may carry `:` or `.` (`win:12`, `pty.control`). */
export const channelId = id => String(id ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'channel';
/** A host-wire ChannelSpec ({ channelId, kind, label? }) as a channel. Keeps an unknown kind as its own format. */
export function channelOfStream(spec) {
    const shape = STREAM_KINDS[spec?.kind] ?? { dir: 'out', medium: 'bytes', format: String(spec?.kind || 'bytes') };
    return { id: channelId(spec?.channelId), ...shape };
}
const PRINTER_ACTIONS = /^printer_/;
const ROBOT_ACTIONS = new Set(['joint', 'pose', 'gripper', 'home', 'stop', 'move', 'back', 'turn', 'reset', 'robot_action']);
const INPUT_ACTIONS = new Set(['click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'move', 'scroll', 'type', 'key', 'drag', 'mouse_down', 'mouse_up']);
/** A browser tab's navigation (the Chrome extension's `ctrl` control): the computer's `cdp` channel, not a robot. */
const NAV_ACTIONS = new Set(['navigate', 'goto', 'open_url', 'back', 'forward', 'reload']);
const isNavigation = spec => {
    const actions = spec?.actions ?? [];
    // `back` alone is also a robot verb (the ESP32 arm's); it is navigation only beside another tab verb or on a tab.
    return actions.length > 0 && actions.every(a => NAV_ACTIONS.has(a) || a === 'wait') && (actions.some(a => NAV_ACTIONS.has(a) && a !== 'back') || spec?.kind === 'tab');
};
/**
 * A host-wire ControlSpec ({ channelId, kind?, actions }) as a channel. The format comes from what the actions are,
 * never from the embodiment's kind: printer_* verbs are a print job, joint/pose/gripper a normalized robot control,
 * pointer and keyboard actions input events; anything else keeps its declared kind (`shell`, `file`, `ctrl`).
 */
export function channelOfControl(spec) {
    const actions = spec?.actions ?? [];
    const format = actions.some(a => PRINTER_ACTIONS.test(a)) ? 'print-job'
        : spec?.kind === 'computer' ? 'computer-use'
        : isNavigation(spec) ? 'cdp'
        : actions.some(a => ROBOT_ACTIONS.has(a)) && !actions.some(a => INPUT_ACTIONS.has(a) && a !== 'move') ? 'robot-ctrl'
            : actions.length && actions.every(a => INPUT_ACTIONS.has(a) || a === 'wait') ? 'input-events'
                : spec?.kind === 'tab' ? 'cdp' : String(spec?.kind || 'control');
    return { id: channelId(spec?.channelId), dir: format === 'shell' || format === 'cdp' || format === 'computer-use' ? 'duplex' : 'in', medium: 'records', format };
}
/** Verbs two kinds of channel share, and what each is on a unit that has one: a tab's history vs a robot driving back; a pointer vs a robot. Preference order, first channel format the unit has. */
const SHARED_VERBS = Object.freeze({ back: ['cdp', 'robot-ctrl'], move: ['computer-use', 'input-events', 'robot-ctrl'] });
/**
 * The channel of a command on a channel the host never declared (a thread's first command there): its one action
 * says what it is, except a verb two kinds of channel share (`back`, `move`), which the unit's own channels decide —
 * a unit with a `cdp` channel (a tab) goes back in its history, one with only `robot-ctrl` drives the base; a pointer
 * `move` needs `computer-use` or `input-events`, else `robot-ctrl`. `channels` are the unit's (Channel[] or formats). When a unit's
 * channels decide nothing, such a verb reads as nothing in particular (`control`), never guessed. The kind of machine
 * never decides it.
 */
export function channelOfCommand(wireId, action, channels = []) {
    const shared = SHARED_VERBS[action];
    if (!shared)
        return channelOfControl({ channelId: wireId, actions: [action] });
    const formats = new Set(channels.map(c => typeof c === 'string' ? c : c?.format));
    const format = shared.find(f => formats.has(f)) ?? 'control';
    return { id: channelId(wireId), dir: format === 'cdp' || format === 'computer-use' ? 'duplex' : 'in', medium: 'records', format };
}
/** The whole host-wire announcement (channels + controls) as one channel list; a control on a stream's id stays apart. */
export function channelsOfAnnouncement({ channels = [], controls = [] } = {}) {
    const out = channels.map(channelOfStream), ids = new Set(out.map(c => c.id));
    for (const spec of controls) {
        const c = channelOfControl(spec);
        if (ids.has(c.id))
            c.id = `${c.id}-${c.format}`;
        if (ids.has(c.id))
            continue;
        ids.add(c.id);
        out.push(c);
    }
    return out;
}
const COMPUTER = [
    { id: 'computer', ...rec('duplex', 'computer-use'), transport: 'computer' },
    { id: 'screen', ...video('video'), transport: 'display-capture' },
    { id: 'mic', dir: 'out', medium: 'audio', format: 'audio', transport: 'microphone' },
    { id: 'speaker', dir: 'in', medium: 'audio', format: 'audio', transport: 'audio-out' }
];
/** A computer's terminal (drivers.js pty-shell): raw terminal bytes, their timing and the input as records. */
export const SHELL = Object.freeze({ id: 'shell', dir: 'duplex', medium: 'bytes', format: 'shell', encoding: Object.freeze({ type: 'raw' }), transport: 'pty' });
/** A computer's notebook kernel (drivers.js python-kernel, protocols/kernel.js): cells in, outputs back, as records. */
export const KERNEL = Object.freeze({ id: 'python', dir: 'duplex', medium: 'records', format: 'kernel', dialect: 'python', transport: 'process' });
const FABRICATOR = [{ id: 'cam', ...video('video'), transport: 'usb-video' }];
/**
 * The host wire's embodiment kinds → what they are here. `device` is the address of the shipped definition a unit of the kind starts
 * as (a computer has its own channels; anything else is the generic placeholder `proxy` until a known hardware id is
 * given);
 * `channels` are the kind's default sensors and actuators as channels; the machine's own channels (its driver's
 * format and dialect) come from its declaration (machineOfDeclaration, deviceOfRobotHardware) or its definition. Nothing
 * here says what family a device is. `reality` is the label a host-wire kind offers for its unit's runs, and only a derived
 * label: the kind of the world the unit is placed in says its reality (`thread-run.ts` `unitOf`). A kind this table does
 * not know states none (`null`): a hole in the wire must never label bytes physical. A Drive document is not a device at
 * all: it is a file, opened in its editor.
 */
/** The address of a definition that ships with CommandAGI (global/devices/<name>/), docs/addresses.md. */
export const shippedDevice = name => `cloud://home/user-commandagi/global/devices/${name}/definition.tsx`;
const COMPUTER_DEVICE = shippedDevice('generic-computer'), PROXY_DEVICE = shippedDevice('proxy');
export const EMBODIMENT_KINDS = Object.freeze({
    // A computer's terminal is its `shell` channel: the pty's bytes in data.bin, what went in as records (protocols/shell.js).
    desktop: { device: COMPUTER_DEVICE, reality: 'physical', channels: [...COMPUTER, { id: 'browser', dir: 'duplex', medium: 'records', format: 'cdp', transport: 'cdp' }, SHELL, KERNEL] },
    phone: { device: COMPUTER_DEVICE, reality: 'physical', channels: [...COMPUTER, { id: 'camera', ...video('video'), transport: 'usb-video' }] },
    // A simulated computer (docs/providers/computaco.md): a ComputerWorld desktop or phone on computaco. Its streams are
    // the simulator's, so its runs are simulated; it has no shell (the backend offers its GUI only).
    'simulated-computer': { device: COMPUTER_DEVICE, reality: 'simulation', channels: COMPUTER },
    camera: { device: PROXY_DEVICE, reality: 'physical', channels: [{ id: 'cam', ...video('video'), transport: 'host-wire', seals: 'device' }, { id: 'cam-at', ...rec('out', 'byte-ranges'), transport: 'host-wire', seals: 'device' }, { id: 'firmware', ...rec('duplex', 'firmware'), transport: 'host-wire' }] },
    robot: { device: PROXY_DEVICE, reality: 'physical', channels: [{ id: 'cam-head', ...video('video') }, { id: 'depth', ...video('depth') }, { id: 'joints', ...rec('out', 'state') }, { id: 'ctrl', ...rec('in', 'robot-ctrl'), transport: 'relay' }] },
    sim: { device: PROXY_DEVICE, reality: 'simulation', channels: [{ id: 'cam-head', ...video('video') }, { id: 'joints', ...rec('out', 'state') }, { id: 'ctrl', ...rec('in', 'robot-ctrl') }] },
    printer: { device: PROXY_DEVICE, reality: 'physical', channels: FABRICATOR },
    laser: { device: PROXY_DEVICE, reality: 'physical', channels: FABRICATOR },
    cnc: { device: PROXY_DEVICE, reality: 'physical', channels: FABRICATOR },
    service: { device: COMPUTER_DEVICE, reality: 'physical', channels: [] },
    drive: null
});
/** An embodiment kind's mapping; unknown kinds are watch-only streams, as they were (UNKNOWN_EMBODIMENT_KIND), and state
 * no reality: only a world file the unit is placed in can say one. */
export const embodimentKind = kind => kind in EMBODIMENT_KINDS ? EMBODIMENT_KINDS[kind] : { device: COMPUTER_DEVICE, reality: null, channels: [] };
const serialGcode = (driver, dialect) => ({ driver, channel: { id: 'gcode', ...rec('duplex', 'gcode-chat'), dialect, transport: 'serial' } });
const printServer = (driver, dialect) => ({ driver, channel: { id: 'job', ...rec('duplex', 'print-job'), dialect, transport: 'http' } });
/**
 * The wire's machine-driver ids (machine-drivers.ts MACHINE_DRIVERS, the daemon's HostPrinterDecl.driver) → the one driver
 * catalog. `mock` has no physical driver: a machine that is not there belongs in a design.
 */
export const MACHINE_DRIVERS = Object.freeze({
    'fdm-serial': serialGcode('marlin-serial', 'marlin'),
    grbl: serialGcode('grbl-serial', 'grbl'),
    smoothie: serialGcode('smoothie-serial', 'smoothie'),
    'grbl-network': { driver: 'grbl-tcp', channel: { id: 'gcode', ...rec('duplex', 'gcode-chat'), dialect: 'grbl', transport: 'tcp' } },
    octoprint: printServer('octoprint-http', 'octoprint'),
    moonraker: printServer('moonraker-http', 'moonraker'),
    prusalink: printServer('prusalink-http', 'prusalink'),
    repetier: printServer('repetier-http', 'repetier'),
    rrf: printServer('duet-http', 'rrf'),
    linuxcnc: { driver: 'linuxcnc-rsh', channel: { id: 'rsh', ...rec('duplex', 'linuxcnc-rsh'), transport: 'tcp' } },
    mock: null
});
/** Connection settings a machine declaration carries, by the key our drivers read. `url` is the address. */
const CONFIG_KEYS = ['host', 'port', 'apiKey', 'username', 'password', 'enablePassword', 'storage', 'line', 'mode', 'slug', 'tool', 'laserMaxS', 'programDir', 'path', 'baud'];
/**
 * A machine declaration (`{ driver: 'octoprint', url, apiKey, … }`, COMMANDAGI_PRINTER / host.json `printer`) →
 * { driver, channel, config }. Throws for an unknown driver and for `mock`, which is a simulation, not a machine.
 * Credentials stay in `config` (memory only); they never enter a channel.
 */
export function machineOfDeclaration(decl) {
    const m = MACHINE_DRIVERS[decl?.driver ?? (decl?.path ? 'fdm-serial' : '')];
    if (m === null)
        throw Error('the mock machine is a simulation: place the unit in a design (a .3d.tsx)');
    if (!m)
        throw Error(`no driver for machine declaration ${JSON.stringify(decl?.driver ?? null)}`);
    const config = {};
    for (const k of CONFIG_KEYS)
        if (decl[k] !== undefined && decl[k] !== null && decl[k] !== '')
            config[k] = decl[k];
    if (decl.url && !config.host)
        config.host = decl.url;
    // PrusaLink's two servers differ in storage name: usb on the Buddy line (MK4 / XL / MINI), local on an MK3 + Pi.
    if (decl.driver === 'prusalink' && decl.line === 'prusalink-python' && !config.storage)
        config.storage = 'local';
    const channel = { ...m.channel };
    if (decl.baud)
        channel.baud = Number(decl.baud);
    return { driver: m.driver, channel, config };
}
/** The setpoints a machine channel can take (host-core FabCapability): what its format and dialect accept, not its family. */
export function setpointsOf(channel, config = {}) {
    if (channel.format === 'print-job')
        return channel.dialect === 'rrf' ? ['feed_override'] : ['temp', 'feed_override'];
    if (channel.format === 'linuxcnc-rsh')
        return ['feed_override'];
    if (channel.format !== 'gcode-chat')
        return [];
    if (channel.dialect === 'marlin')
        return ['temp', 'feed_override'];
    if (channel.dialect === 'smoothie')
        return config.tool === 'fdm' ? ['temp', 'feed_override'] : config.tool === 'spindle' ? ['spindle', 'feed_override'] : ['laser', 'feed_override'];
    return config.tool === 'spindle' ? ['spindle', 'feed_override'] : ['laser', 'feed_override'];
}
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
/**
 * A fabricator control action on the host wire (`printer_pause`, `printer_set_temp {nozzle, bed}` …, host-core client.ts) → the
 * command records it is on this channel, in order. `printer_start` is not a record: it is `run(program)`. On a line
 * controller `printer_cancel` is no record either: it is the session's `stop()` (the safing action). After it the
 * physical state is unknown until someone reconciles the machine. Throws for an action that the channel's format has no
 * command for; it never sends something near it.
 */
export function machineCommands(channel, action, payload = {}) {
    const job = channel.format === 'print-job', rsh = channel.format === 'linuxcnc-rsh';
    const set = (target, value) => job ? { verb: 'set', target, value } : null;
    switch (action) {
        case 'printer_pause': return [job ? { verb: 'pause' } : { verb: 'hold' }];
        case 'printer_resume': return [{ verb: 'resume' }];
        case 'printer_home': return [{ verb: 'home' }];
        case 'printer_cancel': return job ? [{ verb: 'cancel' }] : [];
        case 'printer_set_temp': {
            if (rsh)
                break;
            const out = [];
            for (const target of ['nozzle', 'bed'])
                if (num(payload[target]) !== undefined)
                    out.push(set(target, payload[target]) ?? { verb: 'temp', target, value: payload[target] });
            return out;
        }
        case 'printer_set_spindle': return num(payload.rpm) === undefined ? [] : [set('spindle', payload.rpm) ?? { verb: 'spindle', value: payload.rpm }];
        case 'printer_set_laser': return num(payload.powerPct) === undefined ? [] : [set('laser', payload.powerPct / 100) ?? { verb: 'laser', value: payload.powerPct }];
        case 'printer_set_feed': return num(payload.percent) === undefined ? [] : [set('feedOverride', payload.percent) ?? { verb: 'feedOverride', value: payload.percent }];
    }
    throw Error(`${channel.format} has no command for ${action}`);
}
/**
 * The wire's printer-status-v1 frame (host-core PrinterStatus) folded from a machine channel's state records. The fold
 * never reports unknown as a phase that it is not: a lost or unread machine is `error` with the reason `state unknown`.
 * Temperatures are present only when measured.
 */
export function printerStatusOf(state, { busy = false, paused = false, progress, jobId, error } = {}) {
    const s = String(state?.status ?? 'unknown'), v = state?.values ?? {};
    const phase = error ? 'error' : paused || /^(paused|hold)/i.test(s) ? 'paused' : busy || /^(printing|running|run|jog|home)/i.test(s) ? 'printing'
        : /^(idle|ready|standby|operational|connected)/i.test(s) ? 'idle' : 'error';
    const st = { phase, progressPct: Math.round(100 * (num(progress) ?? num(state?.progress) ?? 0)) };
    if (phase === 'error')
        st.error = error ?? (s === 'unknown' ? 'state unknown' : s);
    if (jobId)
        st.jobId = jobId;
    const copy = (to, from) => { if (num(v[from]) !== undefined)
        st[to] = v[from]; };
    copy('nozzleTempC', 'nozzle');
    copy('nozzleTargetC', 'nozzleTarget');
    copy('bedTempC', 'bed');
    copy('bedTargetC', 'bedTarget');
    copy('spindleRpm', 'spindle');
    copy('feedOverridePct', 'feedOverride');
    if (['x', 'y', 'z'].every(k => num(v[k]) !== undefined))
        st.position = { x: v.x, y: v.y, z: v.z };
    return st;
}
/** Robot hardware protocol names (robotHardware.ts RobotProtocol) → servo-bus dialects. */
const SERVO_DIALECTS = { 'feetech-sts': 'feetech-sts', dynamixel: 'dynamixel-2' };
/**
 * A RobotHardware row ({ id, protocol, transport, baud, moveSpeed, joints: [{ name, servoId, min, max, home,
 * gripper? }] }) → the servo-bus channel of its device definition. Robots on a protocol with no servo-bus dialect
 * (xArm's network SDK) have no channel from this; their definition declares their own.
 */
export function servoChannelOf(hw) {
    const dialect = SERVO_DIALECTS[hw?.protocol];
    if (!dialect || hw.transport !== 'usb-serial')
        return null;
    return {
        id: 'servos', ...rec('duplex', 'servo-bus'), dialect, transport: 'serial', baud: hw.baud ?? 1000000,
        units: dialect === 'feetech-sts' ? 'sts-steps' : 'dxl-steps', speed: hw.moveSpeed ?? 0,
        joints: hw.joints.map(j => ({ name: j.name, id: j.servoId, min: j.min, max: j.max, home: j.home, ...(j.gripper ? { gripper: true } : {}) }))
    };
}
/** A normalized joint target (the wire's -1..1, a gripper 0..1) in a joint's raw units, clamped (as robotHardware.ts jointToServo). */
export function servoUnits(joint, n) {
    const lo = joint.gripper ? 0 : -1, c = Math.max(lo, Math.min(1, Number(n)));
    const t = (c - lo) / (1 - lo);
    return Math.max(joint.min, Math.min(joint.max, Math.round(joint.min + t * (joint.max - joint.min))));
}
/**
 * A robot control action on the `ctrl` address (`joint {name, value}`, `pose {pose}`, `gripper {value}`, `home`,
 * `stop`) → a servo-bus command record for this channel's joints. Refuses unknown joints and never guesses them; base
 * motion (`move`, `turn`, `back`) has no servo-bus command.
 */
export function servoCommandOf(channel, action, payload = {}) {
    const byName = new Map(channel.joints.map(j => [j.name, j]));
    const goal = targets => {
        const joints = {};
        for (const [name, n] of Object.entries(targets)) {
            const j = byName.get(name);
            if (!j)
                throw Error(`no joint ${name} on channel ${channel.id}`);
            if (num(n) === undefined)
                throw Error(`joint ${name}: target must be a finite number`);
            joints[name] = servoUnits(j, n);
        }
        return { verb: 'goal', joints };
    };
    switch (action) {
        case 'joint': return goal({ [payload.name]: payload.value });
        case 'pose': return goal(payload.pose ?? {});
        case 'gripper': {
            const g = channel.joints.find(j => j.gripper);
            if (!g)
                throw Error(`channel ${channel.id} has no gripper joint`);
            return goal({ [g.name]: payload.value });
        }
        case 'home': return { verb: 'home' };
        case 'stop': return { verb: 'stop' };
    }
    throw Error(`servo-bus has no command for ${action}`);
}
/** A HidControl intent ({ t: 'click', … }, embodimentProvisioning.ts) → a hid-control command record. */
export function hidCommandOf(intent) {
    const { t, ...rest } = intent ?? {};
    if (typeof t !== 'string')
        throw Error('a HID intent names its verb in t');
    return { verb: t, ...rest };
}
/**
 * The platform's hardware ids (robotHardware.ts ROBOT_HARDWARE / ROBOT_CATALOG, the printer ids a host connects by,
 * embodimentProvisioning.ts BLE kinds) → the names of device definitions in global/devices (`shippedDevice(name)` is
 * the address). A printer's id is its definition's row the same way, and the definition is where its volume and name come
 * from (`printerHardwareOfId`, deployments/platform/cloudflare/api-worker/src/routes/printers.ts).
 */
export const DEVICE_IDS = Object.freeze({
    'commandagi-arm': 'commandagi-arm', 'so-101': 'so101-follower-arm', 'so-100': 'so100-follower-arm', 'moss-v1': 'moss-v1',
    lekiwi: 'sigrobotics-lekiwi', 'koch-v1.1': 'koch-v1-1', 'widowx-250': 'trossen-widowx-250', 'viperx-300': 'trossen-viperx-300',
    aloha: 'aloha-bimanual', xarm6: 'ufactory-xarm6', 'ender3-v3-se': 'creality-ender3-v3-se',
    camera: 'esp32-cam-ov3660', arm: 'commandagi-arm', relay: 'commandagi-ble-hid-relay'
});
const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/**
 * A platform embodiment row ({ id, name, kind, spec }) → the unit it is, and the reality label its kind offers for its runs:
 * `{ reality: physical | simulation | null, unit: { uid, name, device: <the definition's address> } }` (`null`: a kind the
 * table does not know, so only the world it is placed in can say its reality, never this). `spec` is the hardware id where there was one (a robot's robotType, a
 * printer's catalog id); without a known one the unit is the generic `proxy` (a computer: `generic-computer`), never a
 * guessed product. A Drive document has no unit (null): it is a file. With `devices` (definitions by address), a known
 * definition that is not among them is the placeholder too. This function invents no position: the caller places the unit.
 */
export function unitOfEmbodiment(e, devices) {
    const kind = embodimentKind(e?.kind);
    if (!kind)
        return null;
    const known = DEVICE_IDS[e.spec];
    return { reality: kind.reality, unit: { uid: slug(e.name) || slug(e.id) || 'unit', name: String(e.name ?? e.id ?? ''), device: known && (!devices || devices[shippedDevice(known)]) ? shippedDevice(known) : kind.device } };
}
/** The driver rows a mapping names must exist in the one catalog (checked by tests; used by the picker). */
export const driverRow = id => DRIVERS.find(d => d.id === id) ?? null;
