/**
 * The G1's ROS 2 bridge (docs/g1.md § the command path): a rosbridge v2 server (RobotWebTools' protocol, JSON over a
 * WebSocket, protocols/rosbridge.js) over a running G1 simulation (adapters/g1-sim.js), so a ROS 2 stack (roslibpy,
 * roslibjs, a rosbridge client node) drives the simulated robot with the topics the real one has. No ROS install is
 * needed: the bridge speaks the protocol itself.
 *
 * - `publish` on an in-topic (`ROS_TOPICS`: /lowcmd, /arm_sdk, /dex3/<side>/cmd, /cmd_vel) is a command of the
 *   connection's principal, recorded before the engine has it; a refusal comes back as a `status` error.
 * - `subscribe` to an out-topic (/lowstate, /imu, /joint_states, /odom, /scan, /battery, the head camera's
 *   /camera/color/image_raw and /camera/depth/image_rect_raw) publishes what the robot senses at the subscription's
 *   `throttle_rate` (ms; 20 Hz when none, 2 Hz for a camera).
 * - `principal`: who every command of this bridge is from (the host's caller that opened it; an agent or a person).
 *
 *   const bridge = await serveG1Bridge({ sim, unit: 'g1', principal: 'agent:planner', port: 9090 })
 *   bridge.url → ws://127.0.0.1:<port>; await bridge.close()
 */
import { createServer } from 'node:http';
import { acceptSocket } from './websocket.mjs';
import { parseIncoming } from '../../domain/world/protocols/rosbridge.js';
import { ROS_TOPICS, twistLoco } from '../../domain/world/g1.js';

const CAMERA_TOPICS = { '/camera/color/image_raw': 'head-color', '/camera/depth/image_rect_raw': 'head-depth' };
/** A camera frame as sensor_msgs/Image (rgb8, or 16UC1 depth in mm, as the RealSense driver publishes it). */
function imageMessage(img, { stamp, frame_id, depth }) {
    const { width, height } = img;
    if (depth) {
        const out = new Uint8Array(width * height * 2);
        for (let i = 0; i < width * height; i++) {
            const mm = Number.isFinite(img.depth[i]) ? Math.min(65535, Math.round(img.depth[i])) : 0;
            out[2 * i] = mm & 255;
            out[2 * i + 1] = mm >> 8;
        }
        return { header: { stamp, frame_id }, height, width, encoding: '16UC1', is_bigendian: 0, step: width * 2, data: Buffer.from(out).toString('base64') };
    }
    const out = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
        out[3 * i] = img.data[4 * i];
        out[3 * i + 1] = img.data[4 * i + 1];
        out[3 * i + 2] = img.data[4 * i + 2];
    }
    return { header: { stamp, frame_id }, height, width, encoding: 'rgb8', is_bigendian: 0, step: width * 3, data: Buffer.from(out).toString('base64') };
}
/** The message a topic carries now, for unit `unit` of `sim`. */
export function topicMessage(sim, unit, topic) {
    if (topic === '/lowstate')
        return sim.lowState(unit);
    const cam = CAMERA_TOPICS[topic];
    if (cam) {
        const t = sim.t;
        return imageMessage(sim.camera(unit, cam), { stamp: { sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) }, frame_id: `${unit}/d435`, depth: cam === 'head-depth' });
    }
    const m = sim.ros(unit)[topic];
    if (!m)
        throw Error(`${topic}: the robot publishes no such topic now`);
    return m;
}
/** A message published on an in-topic → the scene command it is. */
export function topicCommand(unit, topic, msg) {
    const t = ROS_TOPICS.find(x => x.topic === topic && x.dir === 'in');
    if (!t)
        throw Error(`${topic} is not a topic the robot reads (${ROS_TOPICS.filter(x => x.dir === 'in').map(x => x.topic).join(', ')})`);
    if (t.verb === 'loco')
        return twistLoco(unit, msg);
    if (t.verb === 'handcmd')
        return { verb: 'handcmd', unit, side: t.side, msg };
    return { verb: t.verb, unit, msg };
}

export async function serveG1Bridge({ sim, unit, principal, port = 0, host = '127.0.0.1' }) {
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('the bridge needs the principal its commands are from (person:<id> or agent:<id>)');
    const sockets = new Set();
    const server = createServer((_, res) => { res.writeHead(426, { 'content-type': 'text/plain' }); res.end('rosbridge v2: connect with a WebSocket'); });
    server.on('upgrade', (req, socket, head) => {
        const ws = acceptSocket(req, socket, head);
        if (!ws)
            return;
        const subs = new Map();
        sockets.add(ws);
        const status = (level, msg, id) => ws.send({ op: 'status', level, msg, ...(id ? { id } : {}) });
        ws.onText(async text => {
            let m;
            try {
                m = parseIncoming(text);
            }
            catch (e) {
                return status('error', e.message);
            }
            try {
                if (m.op === 'advertise' || m.op === 'unadvertise')
                    return;
                if (m.op === 'publish') {
                    await sim.command(topicCommand(unit, m.topic, m.msg), { by: principal });
                    return;
                }
                if (m.op === 'subscribe') {
                    const t = ROS_TOPICS.find(x => x.topic === m.topic && x.dir === 'out');
                    if (!t)
                        return status('error', `${m.topic} is not a topic the robot publishes`, m.id);
                    clearInterval(subs.get(m.topic));
                    const every = Math.max(10, m.throttle_rate || (CAMERA_TOPICS[m.topic] ? 500 : 50));
                    const send = () => { try {
                        ws.send({ op: 'publish', topic: m.topic, msg: topicMessage(sim, unit, m.topic) });
                    }
                    catch (e) {
                        status('warning', e.message, m.id);
                    } };
                    send();
                    subs.set(m.topic, setInterval(send, every));
                    return;
                }
                if (m.op === 'unsubscribe') {
                    clearInterval(subs.get(m.topic));
                    subs.delete(m.topic);
                    return;
                }
                status('warning', `op ${m.op} is not served by this bridge`, m.id);
            }
            catch (e) {
                status('error', e.message, m.id);
            }
        });
        ws.onClose(() => { for (const t of subs.values())
            clearInterval(t); sockets.delete(ws); });
    });
    await new Promise((ok, no) => { server.once('error', no); server.listen(port, host, ok); });
    const addr = server.address();
    return {
        url: `ws://${host}:${addr.port}`, port: addr.port,
        async close() {
            for (const ws of sockets)
                ws.close(1001);
            await new Promise(ok => server.close(() => ok()));
        },
    };
}
