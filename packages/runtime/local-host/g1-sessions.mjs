/**
 * The host's running G1 simulations, as MCP tools (docs/g1.md § the command path): open a design that places G1s, give
 * them commands, read what each senses, see through its head camera, open a ROS 2 bridge on it, and close it. Every
 * command is the caller's (its principal), recorded in the run before the engine has it. The run is written beside the
 * design under a files grant (mcp.mjs checks it before `open`).
 *
 * `createG1Sessions({ load, rapier, deflate })`: `load(path, who)` → { of, ofRef, scene, devices, models, sink,
 * replica } (mcp.mjs reads the design, its definitions and its policies' files); `deflate` is zlib's, for the camera's PNG.
 */
import { openG1Sim } from '../adapters/g1-sim.js';
import { serveG1Bridge } from './g1-bridge.mjs';
import { encodePng } from '../../domain/world/protocols/screen-frames.js';
import { OBSERVED } from '../../domain/world/g1.js';

const str = d => ({ type: 'string', description: d });
const obj = (properties, required = []) => ({ type: 'object', properties, required });
export const G1_TOOLS = Object.freeze([
    { name: 'g1_open', description: 'Open a simulation of a design (a .3d.tsx whose scene places Unitree G1s with locomotion policies, docs/g1.md) on this host and step it in real time. Its run (frames, and every command with its principal) is written beside the design and needs a files grant covering runs/ there. bridge: true also serves a ROS 2 rosbridge v2 WebSocket on it (/cmd_vel, /lowcmd, /arm_sdk, /dex3/*/cmd in; /lowstate, /imu, /joint_states, /odom, /scan, /battery and the head camera out), its commands yours. Simulated: never physical evidence.', inputSchema: obj({ path: str('the design: an address, or a path relative to the folder'), unit: str('the G1 the bridge drives (the first when none)'), bridge: { type: 'boolean' }, speed: { type: 'number', description: 'scene seconds per wall second (1 = real time)' } }, ['path']), principal: true },
    { name: 'g1_command', description: 'Give a G1 of an open simulation a command, as its principal, recorded before the engine has it: { verb: "loco", unit, mode?: zero_torque|damp|stand|walk|release, velocity?: [vx, vy, omega] (m/s, m/s, rad/s; at most 0.8, 0.5, 1.57), duration?, route?: [[x, y], …] (m, walked round what it senses), speed?, heading? }, { verb: "lowcmd", unit, msg: unitree_hg LowCmd } (after mode release), { verb: "arm_sdk", unit, msg }, { verb: "handcmd", unit, side, msg: Dex3-1 HandCmd }. A command past the definition\'s bounds is refused with the reason.', inputSchema: obj({ sim: str('the simulation, from g1_open'), command: { type: 'object' } }, ['sim', 'command']), principal: true },
    { name: 'g1_observe', description: 'What a G1 of an open simulation senses now, as the robot reports it (never the simulation\'s truth): its IMU, its joints\' encoders, its battery, its localizer\'s pose and velocity, its lidar\'s ranges (fields: ' + OBSERVED.join(', ') + '); lowstate: true answers the unitree_hg LowState instead.', inputSchema: obj({ sim: str('the simulation'), unit: str('the G1'), lowstate: { type: 'boolean' } }, ['sim', 'unit']) },
    { name: 'g1_camera', description: 'A frame of a G1\'s head camera (its RealSense D435i: head-color, or head-depth as a grey picture of 0 to 4 m), drawn from the simulation now, as a PNG.', inputSchema: obj({ sim: str('the simulation'), unit: str('the G1'), channel: { type: 'string', enum: ['head-color', 'head-depth'] } }, ['sim', 'unit']) },
    { name: 'g1_close', description: 'Stop and close an open G1 simulation (its bridge too): its run is complete.', inputSchema: obj({ sim: str('the simulation') }, ['sim']), principal: true },
]);

export function createG1Sessions({ load, rapier, deflate }) {
    const open = new Map();
    let seq = 0;
    const of = id => { const s = open.get(id); if (!s)
        throw Error(`no open G1 simulation ${id}`); return s; };
    return {
        tools: G1_TOOLS,
        has: name => G1_TOOLS.some(t => t.name === name),
        async call(name, args = {}, who) {
            if (name === 'g1_open') {
                const d = await load(args.path, who);
                const sim = await openG1Sim(d.sink, { of: d.of, ofRef: d.ofRef, scene: d.scene, devices: d.devices, models: d.models, principal: who.principal, replica: d.replica, rapier: await rapier() });
                const units = sim.engine.people.map(p => p.id);
                const unit = args.unit ?? units[0];
                const bridge = args.bridge ? await serveG1Bridge({ sim, unit, principal: who.principal }) : null;
                sim.start(Number.isFinite(args.speed) && args.speed > 0 ? Math.min(args.speed, 4) : 1);
                const id = `g1-${++seq}`;
                open.set(id, { sim, bridge });
                return { sim: id, run: sim.run.id ?? null, units, ...(bridge ? { rosbridge: bridge.url, unit } : {}) };
            }
            if (name === 'g1_command') {
                const r = await of(args.sim).sim.command(args.command, { by: who.principal });
                return { applied: true, step: r?.step, t: r?.t };
            }
            if (name === 'g1_observe') {
                const s = of(args.sim).sim;
                return args.lowstate ? s.lowState(args.unit) : s.observe(args.unit);
            }
            if (name === 'g1_camera') {
                const img = of(args.sim).sim.camera(args.unit, args.channel ?? 'head-color');
                if (img.channel === 'head-depth')
                    for (let i = 0; i < img.width * img.height; i++) {
                        const v = Number.isFinite(img.depth[i]) ? Math.max(0, 255 - Math.round(img.depth[i] / 4000 * 255)) : 0;
                        img.data[4 * i] = img.data[4 * i + 1] = img.data[4 * i + 2] = v;
                    }
                return { image: Buffer.from(encodePng(img, deflate)).toString('base64'), width: img.width, height: img.height, t: img.t, channel: img.channel };
            }
            if (name === 'g1_close') {
                const s = of(args.sim);
                open.delete(args.sim);
                await s.bridge?.close();
                await s.sim.close();
                return { closed: args.sim, t: s.sim.t };
            }
            throw Error(`unknown tool ${name}`);
        },
        async closeAll() { for (const id of [...open.keys()])
            await this.call('g1_close', { sim: id }); },
    };
}
