/**
 * AGENTS OF A SCENE (docs/formats.md § simulations, agents in a scene): a model agent the design attaches to its robots,
 * or to some joints of one (its actuators). Each is a member of the scene's run and speaks in its conversation; it acts
 * only through the session's own commands, as `agent:<id>`, and only on the units its entry names.
 *
 *   scene.agents: [{ id, units: ["arm" | "arm.j1", …], model? (<route>/<model>), instructions?, label? }]
 *
 * `units` is the agent's grant in the simulation: a robot of the scene (every verb that drives it), or `<robot>.<joint>`
 * (targets of that joint only). It is simulation only and grants nothing on hardware. Several agents may share a scene;
 * a robot may be in more than one grant. `stop` (safing) is allowed to any agent with any grant on the robot.
 *
 * What an agent may never do, whatever its grant: place a robot (`pose` puts it there without moving it), add or remove
 * one, or hold a body (`grab`, `drag`, `release`, `track`, `motor`, `act`): those act on bodies and constraints, which
 * are no unit. A person's force drag uses them, so it keeps working while an agent drives.
 *
 * Pure: no DOM, no network, no engine. The loop that runs an agent is runtime/adapters/sim-agents.js.
 */
import { policyPrincipal } from './sim-policies.js';
import { bodyUnits, bodyId } from './sim-bodies.js';
import { bodyPose } from './sim.js';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** The robot verbs an agent's grant may cover (the engine's ROBOT_VERBS less `pose` and the layout verbs). */
export const AGENT_VERBS = Object.freeze(['ctrl', 'actuator', 'ik', 'trajectory', 'grip', 'stop']);
/**
 * The verbs a grant on a robot of bodies (a person: sim-bodies.js) covers: what to do next (`goal`, which its
 * controller does), its joints' motor targets (`motors`, `motor`) and its balance aid's heading (`assist`), each only on
 * its own bodies and constraints.
 */
export const BODY_UNIT_VERBS = Object.freeze(['goal', 'motors', 'motor', 'assist', 'face', 'mind', 'physiology', 'loco', 'lowcmd', 'handcmd', 'arm_sdk']);
/** Verbs that name joints: a grant of some joints covers them for those joints. */
const JOINT_VERBS = new Set(['ctrl', 'actuator', 'trajectory']);
/** The fields of an agent's entry. */
export const AGENT_FIELDS = Object.freeze({ needs: ['id', 'units'], may: ['model', 'instructions', 'label'] });

/**
 * The model an agent names (`<route>/<model>`, a route of agent-clis.js API_ROUTES, chosen as an instance's is), else the
 * scene agents' default: a model the owner's rule lets a route serve (no OpenAI or Anthropic model on a route).
 */
export const SCENE_AGENT_MODEL = 'deepseek/deepseek-flash';
export const agentModel = agent => agent.model ?? SCENE_AGENT_MODEL;
/** The principal an agent of the scene acts and speaks as. */
export const sceneAgentPrincipal = agent => `agent:${agent.id}`;

/** Check `scene.agents` against the scene's robots and policies. Repairs nothing. */
export function validateSceneAgents(s) {
    if (s.agents === undefined)
        return;
    if (!Array.isArray(s.agents))
        throw Error('simulation: agents is a list');
    // A robot of bodies is a unit too: a `robots` entry not yet placed, or the bodies that name it once it is.
    const robots = new Set([...(s.robots ?? []).map(r => r.id), ...(s.bodies ?? []).filter(b => b.unit && b.nodes).map(b => b.unit)]), policies = new Set((s.policies ?? []).map(p => policyPrincipal(p))), ids = new Set();
    for (const a of s.agents) {
        if (!a || typeof a !== 'object' || !ID.test(a.id ?? '') || ids.has(a.id))
            throw Error(`agent ${a?.id}: missing, malformed or duplicate id (lower case letters, digits and -)`);
        ids.add(a.id);
        const where = `agent ${a.id}`;
        for (const k of Object.keys(a))
            if (!AGENT_FIELDS.needs.includes(k) && !AGENT_FIELDS.may.includes(k))
                throw Error(`${where}: unknown field ${k} (it has ${[...AGENT_FIELDS.needs, ...AGENT_FIELDS.may].join(', ')})`);
        if (policies.has(sceneAgentPrincipal(a)))
            throw Error(`${where}: agent:${a.id} is the principal of a policy of this scene`);
        if (!Array.isArray(a.units) || !a.units.length)
            throw Error(`${where}: units is a list of the robots it drives ("arm") or their joints ("arm.j1")`);
        for (const u of a.units) {
            const robot = typeof u === 'string' ? u.split('.')[0] : null;
            if (!robot || !robots.has(robot) || (u.includes('.') && !u.split('.')[1]))
                throw Error(`${where}: unit ${JSON.stringify(u)} is not a robot of this scene or a joint of one`);
        }
        for (const k of ['model', 'instructions', 'label'])
            if (a[k] !== undefined && (typeof a[k] !== 'string' || !a[k]))
                throw Error(`${where}: ${k} is a text`);
    }
}

/** The scene's agents, each with its grant: { id, by, robots: { <robot>: true (all of it) | Set of joints } }. */
export function sceneAgents(scene) {
    return (scene?.agents ?? []).map(a => {
        const robots = {};
        for (const u of a.units) {
            const [robot, joint] = u.split('.');
            if (!joint)
                robots[robot] = true;
            else if (robots[robot] !== true)
                (robots[robot] ??= new Set()).add(joint);
        }
        return { ...a, by: sceneAgentPrincipal(a), robots };
    });
}

const unitOfConstraint = (units, id) => [...units].find(([, u]) => u.constraints.has(id))?.[0];
const unitOfBody = (units, id) => [...units].find(([, u]) => u.bodies.has(id))?.[0];
/** The robot a command names (`robotId`, `robot`), or the scene's one robot. */
const robotNamed = (cmd, scene) => cmd.robotId ?? cmd.robot ?? ((scene?.robots ?? []).length === 1 ? scene.robots[0].id : undefined);
/** The joints a joint verb sets. */
const jointsOf = cmd => cmd.verb === 'actuator' ? [cmd.name] : cmd.verb === 'ctrl' ? Object.keys(cmd.targets ?? {}) : (cmd.waypoints ?? []).flatMap(w => Object.keys(w?.targets ?? {}));

/**
 * Whether `by` may give `cmd` in this scene: null, or the refusal's words. An agent the scene attaches to its units
 * gives only what its grant covers. Any other principal (the person or agent at the page, a policy of the design) acts
 * with the session's own authority, whatever its kind: being an agent is never the reason for a refusal.
 */
export function admitCommand(scene, by, cmd) {
    const agent = sceneAgents(scene).find(a => a.by === by);
    if (!agent)
        return null;
    const units = bodyUnits(scene);
    if (BODY_UNIT_VERBS.includes(cmd.verb)) {
        // A robot of bodies: the unit the command acts on, by its goal's unit, its constraints or its body.
        const named = ['goal', 'face', 'mind', 'physiology', 'loco', 'lowcmd', 'handcmd', 'arm_sdk'].includes(cmd.verb) ? [cmd.unit] : cmd.verb === 'assist' ? [unitOfBody(units, cmd.body)] : (cmd.verb === 'motor' ? [cmd.constraint] : Object.keys(cmd.set ?? {})).map(c => unitOfConstraint(units, c));
        const unit = named.find(u => !u) === undefined ? named[0] : undefined;
        if (!unit || named.some(u => u !== unit))
            return `${by} may ${cmd.verb} only a robot of bodies it holds a grant on, one at a time`;
        const grant = agent.robots[unit];
        if (!grant)
            return `${by} holds no grant on ${unit}: it drives ${Object.keys(agent.robots).join(', ')}`;
        if (grant === true)
            return null;
        // A grant of some joints covers their motor targets only.
        if (['goal', 'assist', 'face', 'mind', 'physiology', 'loco', 'lowcmd', 'handcmd', 'arm_sdk'].includes(cmd.verb))
            return `${by} may not ${cmd.verb} ${unit}: its grant covers only ${[...grant].map(j => `${unit}.${j}`).join(', ')}`;
        const outside = (cmd.verb === 'motor' ? [cmd.constraint] : Object.keys(cmd.set ?? {})).filter(c => ![...grant].some(j => bodyId(unit, j) === c));
        return outside.length ? `${by} holds no grant on ${outside.join(', ')}` : null;
    }
    if (!AGENT_VERBS.includes(cmd.verb))
        return `${by} may not ${cmd.verb}: its grant covers ${AGENT_VERBS.join(', ')} of its robots and ${BODY_UNIT_VERBS.join(', ')} of its robots of bodies`;
    const robot = robotNamed(cmd, scene), grant = robot === undefined ? undefined : agent.robots[robot];
    if (!grant)
        return `${by} holds no grant on ${robot ?? 'an unnamed robot'}: it drives ${Object.keys(agent.robots).join(', ')}`;
    // Safing: any grant on the robot is enough.
    if (grant === true || cmd.verb === 'stop')
        return null;
    if (!JOINT_VERBS.has(cmd.verb))
        return `${by} may not ${cmd.verb} ${robot}: its grant covers only ${[...grant].map(j => `${robot}.${j}`).join(', ')}`;
    const outside = jointsOf(cmd).filter(j => !grant.has(j));
    return outside.length ? `${by} holds no grant on ${outside.map(j => `${robot}.${j}`).join(', ')}` : null;
}

/**
 * The tools of one agent (OpenAI's function shape, `{ <name>: { description, parameters } }`): each verb of
 * `capabilities().verbs` its grant covers, and the reads `read_state` (its robots now), `read_frame` (the scene now) and
 * `wait` (scene time). `robots`: { <id>: { joints: [{ name, lo, hi }] } } as the engine models them, for the words.
 */
export function agentToolSpecs(agent, verbs, robots = {}, people = {}) {
    const bodied = Object.keys(agent.robots).filter(r => r in people), mine = Object.keys(agent.robots).filter(r => !(r in people)), whole = mine.filter(r => agent.robots[r] === true);
    const robotParam = list => ({ type: 'string', enum: list, description: 'the robot' });
    const jointWords = mine.map(r => {
        const js = robots[r]?.joints ?? [], allowed = agent.robots[r] === true ? js : js.filter(j => agent.robots[r].has(j.name));
        return `${r}: ${allowed.map(j => `${j.name} [${+j.lo.toFixed(3)}, ${+j.hi.toFixed(3)}]`).join(', ') || 'its joints'}`;
    }).join('; ');
    const targets = { type: 'object', additionalProperties: { type: 'number' }, description: `joint targets in radians (metres for a slide), each within its range: ${jointWords}` };
    const all = {
        ctrl: { robots: mine, description: 'Set joint targets: the servos move there at the engine\'s rate. Returns the step it took effect at; the motion follows.', parameters: { type: 'object', properties: { robot: robotParam(mine), targets }, required: ['robot', 'targets'] } },
        actuator: { robots: mine, description: 'Set one joint\'s target (one actuator).', parameters: { type: 'object', properties: { robot: robotParam(mine), name: { type: 'string', description: 'the joint' }, value: { type: 'number', description: 'its target, radians (metres for a slide)' } }, required: ['robot', 'name', 'value'] } },
        trajectory: { robots: mine, description: 'Joint targets in time: each waypoint\'s targets `at` seconds from now. The engine follows them at its own rate.', parameters: { type: 'object', properties: { robot: robotParam(mine), waypoints: { type: 'array', items: { type: 'object', properties: { at: { type: 'number' }, targets }, required: ['at', 'targets'] } } }, required: ['robot', 'waypoints'] } },
        ik: { robots: whole, description: 'Bring the tool point to a point (metres, world frame, z up): the chain\'s targets from inverse kinematics; with `over` seconds on a smooth path. Out of reach is refused, never clamped.', parameters: { type: 'object', properties: { robot: robotParam(whole), target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, over: { type: 'number' }, tolerance: { type: 'number', description: 'metres, default 0.005' } }, required: ['robot', 'target'] } },
        grip: { robots: whole, description: 'Close (true) or open (false) the gripper.', parameters: { type: 'object', properties: { robot: robotParam(whole), close: { type: 'boolean' } }, required: ['robot', 'close'] } },
        stop: { robots: mine, description: 'Hold where it is now (safing: always allowed).', parameters: { type: 'object', properties: { robot: robotParam(mine) }, required: ['robot'] } },
    };
    const out = {};
    for (const v of AGENT_VERBS)
        if (verbs.includes(v) && all[v].robots.length)
            out[v] = { description: all[v].description, parameters: all[v].parameters };
    // A robot of bodies (a person): what to do next, which its controller does, or its joints' targets directly.
    const wholeBodied = bodied.filter(r => agent.robots[r] === true);
    if (verbs.includes('goal') && wholeBodied.length)
        out.goal = { description: 'Tell a person what to do next; its controller does it and its goal channel says it: walk a route of points (metres, z up, [x, y] each) and stop at the last; step to a point without turning (to, sideways or back; heading optional); turn to a heading (radians about z from +x); sit on a seat ([x, y, z] where it sits) facing a heading; stand up; idle (type at a desk, with at the keyboard [x, y, z]; look about, or at a point; keep still; or talk with someone, with naming them: it faces and looks at them), for some seconds or until the next goal; reach a point [x, y, z] with a hand (left, right or both). A goal has only its kind\'s fields. Your goal takes the person over from its routine.', parameters: { type: 'object', properties: { unit: { type: 'string', enum: wholeBodied, description: 'the person' }, do: { type: 'string', enum: ['walk', 'step', 'turn', 'sit', 'stand', 'idle', 'reach'] }, route: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, speed: { type: 'number', description: 'm/s, at most 1.6' }, to: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'step: where it steps' }, heading: { type: 'number' }, seat: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, facing: { type: 'number' }, activity: { type: 'string', enum: ['type', 'look', 'still', 'talk'] }, at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'idle: the keyboard it types at or the point it looks at; reach: the point its hand goes to' }, with: { type: 'string', description: 'talk: the person it talks with' }, hand: { type: 'string', enum: ['left', 'right', 'both'] }, seconds: { type: 'number' } }, required: ['unit', 'do'] } };
    if (verbs.includes('motors') && bodied.length) {
        const words = bodied.map(r => `${r}: ${(people[r]?.joints ?? []).filter(j => agent.robots[r] === true || agent.robots[r].has(j.name)).map(j => `${j.name} [${+j.lo.toFixed(3)}, ${+j.hi.toFixed(3)}]`).join(', ')}`).join('; ');
        out.motors = { description: 'Set joint targets of a person directly (radians from its standing rest pose), overriding its controller until it sets them again.', parameters: { type: 'object', properties: { unit: { type: 'string', enum: bodied }, targets: { type: 'object', additionalProperties: { type: 'number' }, description: words } }, required: ['unit', 'targets'] } };
    }
    if (verbs.includes('mind') && wholeBodied.length)
        out.mind = { description: 'Update a person\'s internal mind state (recorded in the run): record a thought, add or update a belief, shift emotions (joy, sadness, anger, fear, surprise, disgust, curiosity, warmth, calm, focus, stress, valence, arousal, dominance), or direct gaze.', parameters: { type: 'object', properties: { unit: { type: 'string', enum: wholeBodied }, think: { type: 'string', description: 'a thought to record in working memory' }, believe: { type: 'object', properties: { id: { type: 'string' }, statement: { type: 'string' }, confidence: { type: 'number' }, valence: { type: 'number' }, about: { type: 'string' } }, required: ['statement'] }, forget_belief: { type: 'string' }, emotions: { type: 'object', additionalProperties: { type: 'number' } }, gaze: { type: 'object', properties: { mode: { type: 'string', enum: ['auto', 'fixed', 'avoid'] }, at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, target: { type: 'string' } } } }, required: ['unit'] } };
    if (verbs.includes('physiology') && wholeBodied.length)
        out.physiology = { description: 'Apply a physiological event or update to a person (eat a meal, drink water, exert, or set body-state variables such as breath_rate, heart_rate, stomach, hunger, fatigue).', parameters: { type: 'object', properties: { unit: { type: 'string', enum: wholeBodied }, eat: { type: 'number', description: '0 to 1 meal size' }, drink: { type: 'number', description: '0 to 1 hydration intake' }, exert: { type: 'number', description: '0 to 1 exertion impulse' }, set: { type: 'object', additionalProperties: { type: 'number' } } }, required: ['unit'] } };
    // A G1 (a robot of joint actuators): its loco service's mode, a velocity or a route (g1.js locoProblem).
    if (verbs.includes('loco') && wholeBodied.length)
        out.loco = { description: 'Tell a Unitree G1 how to move; its locomotion controller does it on what it senses: a mode (stand, walk, damp, zero_torque, release), or a velocity [vx, vy, omega] (m/s, m/s, rad/s; at most 0.8, 0.5, 1.57) held for duration seconds, or a route of points [x, y] (metres) it walks round what it senses at speed m/s, ending facing heading (radians) when given.', parameters: { type: 'object', properties: { unit: { type: 'string', enum: wholeBodied }, mode: { type: 'string', enum: ['stand', 'walk', 'damp', 'zero_torque', 'release'] }, velocity: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, duration: { type: 'number' }, route: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, speed: { type: 'number' }, heading: { type: 'number' } }, required: ['unit'] } };
    out.read_state = { description: 'Your robots now: each joint\'s angle, speed and target, the tool point and what it holds; each person: where it stands, its heading, its joints and its goal; the scene time and step.', parameters: { type: 'object', properties: {} } };
    out.read_frame = { description: 'The scene now: every free body\'s place and speed, every robot\'s tool point; the scene time and step.', parameters: { type: 'object', properties: {} } };
    out.wait = { description: 'Wait while the scene runs (scene seconds, at most 10), then read your robots.', parameters: { type: 'object', properties: { seconds: { type: 'number' } }, required: ['seconds'] } };
    return out;
}

const round = x => Math.round(x * 1e4) / 1e4;
/** One robot in a frame, by the layout: its joints, its tool and what it holds (a body's id or null). */
export function robotInFrame(layout, frame, id) {
    const r = layout?.robots?.find(x => x.id === id);
    if (!r || !frame)
        return null;
    const joints = {};
    r.joints.forEach((name, k) => { joints[name] = { q: round(frame[r.at + 3 * k]), qd: round(frame[r.at + 3 * k + 1]), target: round(frame[r.at + 3 * k + 2]) }; });
    const o = r.at + 3 * r.joints.length, held = frame[o + 7];
    return { joints, tool: [frame[o], frame[o + 1], frame[o + 2]].map(round), held: held >= 0 ? layout.bodies[held]?.id ?? null : null };
}
/** The scene in a frame: each body's place and speed, each robot's tool point. */
export function sceneInFrame(layout, frame) {
    if (!layout || !frame)
        return null;
    const bodies = {};
    for (const b of layout.bodies ?? [])
        bodies[b.id] = { at: [frame[b.at], frame[b.at + 1], frame[b.at + 2]].map(round), speed: round(Math.hypot(frame[b.at + 7], frame[b.at + 8], frame[b.at + 9])) };
    const robots = Object.fromEntries((layout.robots ?? []).map(r => [r.id, robotInFrame(layout, frame, r.id).tool]));
    return { bodies, robots };
}

/** A robot of bodies in a frame: where its root body is, its heading, its joints' angles (by joint name) and its goal. */
export function bodyUnitInFrame(layout, frame, scene, unit, sensors = []) {
    const u = bodyUnits(scene).get(unit);
    if (!u || !frame || !layout)
        return null;
    const root = (scene.bodies ?? []).find(b => b.unit === unit && b.assist) ?? (scene.bodies ?? []).find(b => b.unit === unit), pose = bodyPose(layout, frame, root.id);
    const q = pose.q, fx = 1 - 2 * (q[1] * q[1] + q[2] * q[2]), fy = 2 * (q[0] * q[1] + q[2] * q[3]);
    const joints = {};
    for (const j of layout.joints ?? [])
        if (u.constraints.has(j.id))
            joints[j.id.slice(unit.length + 1).replace(/-/g, '_')] = round(frame[j.at]);
    const phys = sensors.find(r => r.robot === unit && r.channel === 'physiology')?.values ?? null;
    const mind = sensors.find(r => r.robot === unit && r.channel === 'mind')?.values ?? null;
    const muscles = sensors.find(r => r.robot === unit && r.channel === 'muscles')?.values ?? null;
    return {
        at: pose.p.map(round), heading: round(Math.atan2(fy, fx)), joints,
        goal: sensors.find(r => r.robot === unit && r.channel === 'goal')?.values ?? null,
        ...(phys ? { physiology: Object.fromEntries(Object.entries(phys).map(([k, v]) => [k, round(v)])) } : {}),
        ...(mind ? { mind } : {}),
        ...(muscles ? { muscles: { totalPower: muscles.totalPower, meanActivation: muscles.meanActivation, maxCapRatio: muscles.maxCapRatio } } : {}),
    };
}
/** The system prompt of one agent: what it is, what it drives, how its commands act. The person's words come as messages. */
export function agentSystem(agent, { scene, robots = {} }) {
    const units = Object.entries(agent.robots).map(([r, g]) => g === true ? `${r} (all of it: ${(robots[r]?.joints ?? []).map(j => j.name).join(', ') || 'its joints'})` : `${r}, joints ${[...g].join(', ')}`).join('; ');
    return [
        `You are ${agent.label ?? agent.id}, an agent attached to units of the simulated scene "${scene?.name ?? 'scene'}". You act as agent:${agent.id}.`,
        `You drive: ${units}. Your tools are the simulation's own commands; each is recorded in the run with your name before the engine receives it.`,
        'A command sets targets; the engine moves toward them at its own rate, so a command returns at once with the step it took effect at. Read the state or wait to see what happened.',
        'People and other agents act on the same scene at the same time: a person may pull a part by hand while you drive. Read before you assume.',
        'Lengths are metres and angles radians, z up. A refused command is not retried for you: decide what to do next.',
        'Answer the person briefly when you are done.',
        agent.instructions ? `Your instructions from the design: ${agent.instructions}` : null,
    ].filter(Boolean).join('\n');
}
