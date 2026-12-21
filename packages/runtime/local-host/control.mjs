/**
 * Realtime control by agents (and any principal) under standing grants — what the MCP tools call
 * (docs/devices.md § autonomy). No human in the loop: a principal holding a grant on a unit opens its channel, arms,
 * runs programs and sends commands without per-action confirmation. What stays:
 *
 * - Every action is recorded before it is sent: a note naming the principal and the action is appended to the
 *   unit's stream and flushed to the session run of its world (runs/<run>/streams/<uid>.<channel>@<this host>/records.jsonl
 *   beside the world, or in the call's folder when this host cannot write the world's: docs/addresses.md) before the
 *   driver is called, and every command record the driver writes carries `by: <principal>`. A run that cannot be recorded
 *   anywhere refuses the action.
 * - A world is named by its address (a file), a unit by the world's address and its uid (`<world>#<uid>`).
 * - Every call names WHO acts as a verified identity { principal, account, via } — the MCP and HTTP control doors
 *   (./mcp.mjs) verify a principal credential (./grants.mjs) and pass what it proves; nothing here trusts a name a
 *   caller typed. `account` is set for an account credential: only grants that account made count for it.
 * - Grants are read from ~/.commandagi/grants.json on every action, so a revocation takes effect at once. Grants are
 *   needed for physical runs. A simulated run (any run of a design; a world's twin, fork or sketch) is driven by its
 *   simulator here (src 'sim', nothing reaches hardware) and needs none, but is recorded the same way. An open on a
 *   world says its reality (physical | simulation) explicitly: it is never inferred.
 * - A grant names a unit, not a machine: on a physical run an agent opens the unit at the endpoint a person bound
 *   (their own open binds it, ./endpoints.mjs) and never names another; a person's open takes any config. The device
 *   answering there must be the one the person bound and the one the unit declares, or the open is refused.
 * - Safing (stop, disarm, close) is always allowed to the principal that opened the session and to any principal
 *   with any grant on the unit. Nothing retries: an agent that retries sends a new, recorded command.
 * - Declared bounds and interlocks (pacing, idle-state checks, arming) stay in the drivers.
 * - A file has at most one open run of each reality on this host: a physical world's physical run and its simulated
 *   run (its twin) may be open side by side. A channel's open starts a session run; a principal may also start a thread
 *   (`thread`: a run with a conversation, of any file or of nothing) or fork a past run (`fork`: a simulated run of the
 *   same file). A channel opened on a world joins its open run of that reality, or an open thread that says no reality
 *   yet (which then says it). A session run and a fork close with their last channel; a thread stays open until
 *   `closeRun`. Starting a run sends nothing to a device and makes no grant.
 *
 * Host drivers and the simulator run here. Page drivers (WebSerial, Web Bluetooth, media capture) run only in the
 * workbench page, which holds the port the person picked: an agent reaches such a channel through the page that has it
 * connected (`pages`, the open windows of ./mcp.mjs). The grant is checked here, the page records the action with the
 * agent as `by` before it sends it (the page is that stream's one recorder), and when no open page holds the port the
 * action is refused with that reason. The browser never lets a page open a port without the person's pick, so an agent
 * cannot connect one; it uses the connection the person made. A servo bus or the DeskAssistant's body port is the
 * exception: an open that names a serial port of this computer (`config.path`) is held here (devices.mjs HOST_SERIAL_DRIVERS), and every bus of a unit held here
 * shares one check of the unit's limits across its buses (adapters/drivers/unit-buses.js).
 *
 * A servo bus held here follows the calibration its unit names while it is open (docs/formats.md § a unit's calibration, a live re-zero): a
 * change of the file is taken at the next command, after the run records it as an event, and moves nothing by itself.
 * A drift read at a reference pose is proposed as a re-zero (`zeros`), never applied.
 */
import { splitDeviceKey, deviceKey } from '../../domain/world/factory.js';
import { mkdir, writeFile, rename, appendFile, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { constraintStore } from './agent-constraints.mjs';
import { DRIVERS, SIMULATION, SIMULATORS, bindingFor, simulates, channelVerbs, verbParams } from '../../domain/world/drivers.js';
import { programReach, lineReach } from '../../domain/world/admission.js';
import { channelsOf, unitKey, unitCoupledOf, validateRun, parseRecords, stateAt, simulatorStart, REALITIES } from '../../domain/world/streams.js';
import { parseMemberRef, parseMembers, membersAt, messages, forkSeed, CHAT } from '../../domain/world/runs.js';
import { timingChannelOf } from '../../domain/world/bytes.js';
import { PUSHED_CLIP_FORMAT } from '../../domain/world/clips.js';
import { readMeta, readStream, readStrands } from './strands.mjs';
import { folderOf, nameOf, refFrom, resolveRef } from '../../domain/world/addresses.js';
import { screenshotEvidence } from '../../domain/world/protocols/cdp.js';
import { drawingEvidence } from '../../domain/world/protocols/drawing-overlay.js';
import { RunWriter } from '../adapters/streams.js';
import { unitInterlocksOf } from '../../domain/world/declared-bounds.js';
import { mergeStrands, strandOf, REPLICA } from '../../domain/world/sync.js';
import { readGrants, authorize, authorizeCode, relIn, actsPath, PRINCIPAL, isSafingCommand, safingRefusal, revokeThreadGrants, madeFor, addGrant } from './grants.mjs';
import { CODE_MODE_RUNTIMES, executeCodeMode, stripDangerousEnvKeys } from './code-mode.mjs';
import { PLAYBOOK_NAME_PATTERN, listPlaybooks, readPlaybook, readPlaybookWithCode, runPlaybook } from './playbooks.mjs';
import { listProfiles, readProfile } from './profiles.mjs';
import { findSecretRefs, resolveSecretRefs } from './secret-refs.mjs';
import { NO_FOLDER } from './here.mjs';
import { boundEndpoint, bindEndpoint, boundConfig, checkIdentity, uncheckedWhy, endpointOf } from './endpoints.mjs';
import { runRecordWritten } from './run-records.mjs';
import { runRecordReader } from './agent-writes.mjs';
import { versionAt, versionOf, withFileLock, VERSION } from './versions.mjs';
import { plainText } from '../../domain/world/protocols/shell.js';
import { PRIVATE_REF } from '../../domain/world/protocols/computer-use.js';
import { FRAME_GRANT_VERB, requestChannelOf, askFrame, sealKept } from '../../domain/world/frame-requests.js';
import { isApproved, askScope } from '../../domain/world/proposals.js';
import { hoursRefusal } from '../../domain/world/grants.js';
import { readOntology, ontologyText } from './ontology.mjs';
import { CODE_DOCUMENTS } from './catalog.mjs';
import { realWorld, simulatedOnly } from '../../domain/world/catalogs.js';
import { appliedCalibration, calibrationProblems, calibratedCamera, calibrationEvent, zeroDrift, rezeroProposal, withJointDisabled, DRIFT_BOUND } from '../../domain/world/calibration.js';
import { watchOrPoll } from './watch.mjs';
import { robotModel } from '../../domain/world/sim-robots.js';
import { floatingDynamics } from '../../domain/world/sim-bodies.js';
import { validateSim } from '../../domain/world/sim.js';
import { simRapier } from './sim-rapier.mjs';
import { sharedScene, sceneLooks } from '../adapters/scene-servo.js';
import { resolveSim, simEncoding, SIM_STATE } from '../../domain/world/sim.js';
import { twinScene, designRun } from '../../domain/world/designs.js';
import { placeBodyRobots } from '../../domain/world/sim-bodies.js';
import { openSimDriver } from '../adapters/sim-driver.js';
import { startSimRun } from '../adapters/sim-run.js';
import { THREED_INSTALL } from './design-build.mjs';
import { createLiquidBench, deckContents, seatProblems, LIQUID_LEDGER } from '../../domain/world/liquid.js';
import { createDeviceSessions } from './device-sessions.mjs';
import { sessionKindOf } from '../../domain/world/device-sessions.js';
/** How much of a raw channel's output (a terminal's) this host keeps in memory for read_channel; all of it is in data.bin. */
const OUTPUT_KEEP = 256 * 1024;
const rawBytes = ch => ch.medium === 'bytes' && ch.encoding?.type === 'raw';
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
/** The constraint store's refusals (a stale token, a machine replaced, a state that is not one) are the caller's mistake. */
const constraintRefusal = e => { throw e.status ? e : refuse(e.message, 422); };
const RUN_WAIT_MS = 1500;
/** How long a closing run waits for a page that records in it to end its strand; the home then writes the page's leave itself. */
const PART_WAIT_MS = 3000;
// How long a run that asks to wait (run_program wait, run_steps) holds its answer: to its end, at most this.
const RUN_WAIT_MAX_MS = 10 * 60 * 1000;
/**
 * How often a session re-reads the grants for its frame watchers. A check per frame would read the file per frame, so a
 * revocation ends a watcher's frames at the next pass: within this, plus the time one read of the file takes.
 */
export const FRAME_GRANT_MS = 1000;
/** A file sink rooted at one run root (the folder of the file a run is of, or the call's): what RunWriter writes runs/<run>/… through. */
export function folderSink(root) {
    const target = rel => {
        if (typeof rel !== 'string' || rel.split('/').some(x => !x || x === '..' || x.startsWith('.')))
            throw Error(`unsafe path ${rel}`);
        return path.join(root, ...rel.split('/'));
    };
    return {
        /** The folder the run paths are under. */
        root,
        /** Replace one file if it is the version `expect` names (null: it must not exist) — versions.mjs; → { version }. */
        async write(rel, bytes, { expect } = {}) {
            const file = target(rel), tmp = `${file}.${process.pid}.part`;
            if (expect !== null && !(typeof expect === 'string' && VERSION.test(expect)))
                throw Error(`writing ${rel}: a write names the version it replaces, or null for a new file`);
            return withFileLock(file, async () => {
                const current = await versionAt(file);
                if (current !== expect)
                    throw Object.assign(Error(`${rel} changed elsewhere since it was read [412 changed-elsewhere current=${current ?? 'none'}]`), { status: 412, code: 'changed_elsewhere', path: rel, current });
                await mkdir(path.dirname(file), { recursive: true });
                await runRecordWritten(file, rel, bytes);
                await writeFile(tmp, bytes);
                await rename(tmp, file);
                return { version: versionOf(bytes) };
            });
        },
        /** One file's bytes (a recorder reads its own strand when an erasure changed it, adapters/streams.js). */
        async read(rel) { return { bytes: new Uint8Array(await readFile(target(rel))) }; },
        /** Grow one file if it is the size `expectSize` names (the append's version; absent: growth only); → { size }. */
        async append(rel, bytes, { expectSize } = {}) {
            const file = target(rel);
            return withFileLock(file, async () => {
                const size = (await stat(file).catch(e => { if (e.code === 'ENOENT')
                    return null; throw e; }))?.size ?? 0;
                if (expectSize !== undefined && expectSize !== null && size !== expectSize)
                    throw Object.assign(Error(`${rel} grew or changed elsewhere since it was last appended [412 changed-elsewhere size=${size} expected=${expectSize}]`), { status: 412, code: 'changed_elsewhere', path: rel, current: null, size });
                await mkdir(path.dirname(file), { recursive: true });
                await appendFile(file, bytes);
                return { size: size + bytes.length };
            });
        }
    };
}
/**
 * `here` (./here.mjs) says which folder a call is about; `files` (./catalog.mjs) reads worlds, definitions and the
 * files runs are of by address and says where a run is recorded.
 */
/** A shape's points in its body's frame, for its box (a box, a hull, hulls, a mesh, a heightfield); null for another. */
const shapePoints = sh => sh?.type === 'box' ? [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * sh.hx, j * sh.hy, k * sh.hz])))
    : sh?.type === 'hull' ? sh.points : sh?.type === 'hulls' ? sh.pieces.flat()
        : sh?.type === 'mesh' ? Array.from({ length: sh.vertices.length / 3 }, (_, i) => [sh.vertices[3 * i], sh.vertices[3 * i + 1], sh.vertices[3 * i + 2]])
            : sh?.type === 'heightfield' ? [[-sh.sx / 2, -sh.sy / 2, Math.min(...sh.heights)], [sh.sx / 2, sh.sy / 2, Math.max(...sh.heights)]] : null;
/**
 * What of a declared scene would fall through nothing (its ids): each person (a robot whose base floats) and each loose
 * body with no fixed body of the scene under its place (a fixed body's box holds its x and y, its top at most 5 cm
 * over it). A turned body's box is taken round its turned points.
 */
function overNothing(scene, devices) {
    const rot = (q, [x, y, z]) => { const [a, b, c, w] = q, tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x); return [x + w * tx + b * tz - c * ty, y + w * ty + c * tx - a * tz, z + w * tz + a * ty - b * tx]; };
    const boxes = (scene.bodies ?? []).filter(b => b.type === 'fixed' && !b.sensor).flatMap(b => {
        const pts = shapePoints(b.shape);
        if (!pts?.length)
            return [];
        const w = pts.map(p => rot(b.rot ?? [0, 0, 0, 1], p).map((v, i) => v + (b.at ?? [0, 0, 0])[i]));
        return [{ lo: [0, 1].map(i => Math.min(...w.map(p => p[i]))), hi: [0, 1, 2].map(i => Math.max(...w.map(p => p[i]))) }];
    });
    const held = ([x, y, z]) => boxes.some(b => x >= b.lo[0] && x <= b.hi[0] && y >= b.lo[1] && y <= b.hi[1] && b.hi[2] <= z + 0.05);
    return [
        ...(scene.robots ?? []).filter(r => floatingDynamics(devices[r.device]) && !held(r.at ?? [0, 0, 0])).map(r => r.id),
        ...(scene.bodies ?? []).filter(b => !b.sensor && !b.unit && b.type !== 'fixed' && b.type !== 'kinematic' && !held(b.at ?? [0, 0, 0])).map(b => b.id),
    ];
}
/**
 * `buildDesign(address)` (./design-build.mjs designBuilder): a design's scene with the bodies its document builds, by
 * the 3D kernel; null where this host has none (a design whose run needs them is then refused, naming the install).
 */
export function createControl({ here, files, devices, grantsFile, readRunRecord = runRecordReader(), catalog = DRIVERS, pages = null, seal = null, anchors = null, env = process.env, platformLink = null, safingNoteMs = 1500, safingSendMs = 2000, buildDesign = null, secrets = undefined, secretsFile = undefined, secretValues = [], executeCode = executeCodeMode }) {
    const constraints = constraintStore(path.join(path.dirname(grantsFile), "agent-constraints.json"));
    const endpointsFile = path.join(path.dirname(grantsFile), 'endpoints.json');
    const sessions = new Map();
    // The host's safing at its stop (safeAll), once it started: no program, arming or command but a safing one starts after it.
    let stopping = null;
    const notStopping = c => { if (stopping && c.reality === 'physical')
        throw refuse(`the host is stopping: ${c.unit.uid}.${c.channel.id} was safed and takes only a safing command now`, 409); };
    /** The runs this host holds open, by their folder's address: each `{ root, of (an address, or null), writer, open, kept? }`. */
    const runs = new Map();
    // A world, or a design that places units (a `.3d.tsx`, docs/formats.md § a 3D document's units): what a channel opens on.
    const worldAt = ref => { const a = files.addressFor(ref, here.folder()); return CODE_DOCUMENTS.design.test(a) ? files.design(a).then(withDesignRun) : files.world(a).then(withTwinScene); };
    /**
     * A design with what its run steps (designs.js designRun): its scene, with a robot for each `<unit>` its states'
     * tracks name, the starting state's robot tracks, which its scene plays when it is made (sceneOf), and the run's
     * units: its `<unit>`s and its scene's other robots (designs.js runUnits: a walk file's walker, a placed file's people).
     */
    function withDesignRun(d) {
        const { scene, tracks, units } = designRun(d);
        return { ...d, units, ...(scene ? { scene } : {}), ...(tracks.length ? { tracks } : {}) };
    }
    /** The definitions a scene's robots and aircraft name, by the key the scene writes, read from the file's folder. */
    async function sceneDevices(world, scene) {
        const defs = {};
        for (const r of [...(scene.robots ?? []), ...(scene.aircraft ?? [])])
            defs[r.device] ??= await (({ ref, inputs }) => files.device(resolveRef(world.address, ref), inputs))(splitDeviceKey(r.device));
        return defs;
    }
    /**
     * The people of a design's run (each robot of its scene whose base floats: a person, docs/formats.md § a person in
     * the scene). A run with people steps in a simulation session with its policies (sessionRun): a person stands only
     * while its harness holds it.
     */
    async function runPeople(world) {
        if (!CODE_DOCUMENTS.design.test(world.address) || !world.scene?.robots?.length)
            return [];
        const defs = await sceneDevices(world, world.scene);
        return world.scene.robots.filter(r => floatingDynamics(defs[r.device])).map(r => r.id);
    }
    /**
     * The scene a design's run steps (docs/formats.md § a 3D document's units): its declared scene, or, where something of
     * it stands on or touches what the document builds (a person, a loose body over a floor of its features or of a
     * file it places), the scene with those bodies, built by the 3D kernel (./design-build.mjs) as the page builds it.
     * `people`: the run steps people. → { scene, devices }.
     */
    async function runScene(world, { people = false } = {}) {
        const declared = { name: world.name, ...world.scene }, defs = await sceneDevices(world, declared);
        if (!world.unbuilt?.length || (!people && !overNothing(declared, defs).length))
            return { scene: declared, devices: defs };
        if (!buildDesign)
            throw refuse(`${world.address}: its run steps the bodies the document builds (${world.unbuilt.slice(0, 3).join(', ')}${world.unbuilt.length > 3 ? ` and ${world.unbuilt.length - 3} more` : ''}), which the 3D design service builds, and this host has none. Install it: ${THREED_INSTALL}`, 503);
        const built = await buildDesign(world.address), scene = validateSim({ ...built.scene, name: world.name });
        return { scene, devices: await sceneDevices(world, scene) };
    }
    /**
     * A design's run with people, held by the unified simulation-driver (adapters/sim-driver.js openSimDriver): one
     * SimEngine + lockstep policies attached directly to the run's streams (`sim`, `sim-input`, `sim-checkpoint`,
     * `operations-*`), stepped on the wall clock. Every command is recorded with its principal in `sim-input` before
     * the engine applies it, and periodic/on-close checkpoints allow resuming directly from the run's streams.
     */
    async function sessionRun(world, place, principal) {
        const { scene, devices: defs } = await runScene(world, { people: true });
        const placed = placeBodyRobots(scene, defs).scene;
        const rapier = await simRapier();
        const rec = await startSimRun(folderSink(place.abs), {
            of: world, ofRef: place.ofRef, scene: placed, principal, replica: here.hostId,
            title: `${world.name} (simulated on this host)`, ...(seal ? { seal } : {}),
        });
        let driver;
        try {
            driver = await openSimDriver({
                scene: placed, devices: defs, rapier, run: rec, principal,
                resume: false, checkpointOnClose: true,
            });
            if (world.tracks?.length)
                await driver.commands(world.tracks, { by: principal });
            driver.start();
        }
        catch (e) {
            await driver?.close('did not start').catch(() => { });
            await rec.close({ reason: 'did not start' }).catch(() => { });
            throw refuse(`${world.address}: its simulation did not start: ${e instanceof Error ? e.message : String(e)}`, 502);
        }
        return { root: place.root, of: world.address, proposal: null, writer: rec.run, open: 0, driver };
    }
    /**
     * A world with the scene its twin steps: its model's (designs.js twinScene), so a simulated run of the world steps
     * the model's bodies and robots. A model that declares no scene, or does not read, gives none.
     */
    async function withTwinScene(w) {
        if (!w.model || w.scene)
            return w;
        const model = await files.design(resolveRef(w.address, w.model)).catch(() => null);
        const scene = twinScene(w, model);
        return scene ? { ...w, scene } : w;
    }
    /**
     * The calibration a unit names (docs/formats.md § a unit's calibration), as its servo-bus driver applies it
     * (calibration.js appliedCalibration) or as a camera is drawn from it (its `<camera>` of the channel), or null when it
     * names none or the channel is neither. A calibration
     * that does not read, or that names a joint its machine does not have, refuses the open: an arm commanded by angle
     * without its zeros would go somewhere else than it is told.
     */
    async function unitCalibration(unit, def, channel) {
        if (!unit.calibrationAddress || !['servo-bus', 'video'].includes(channel.format))
            return null;
        let doc;
        try {
            doc = await files.calibration(unit.calibrationAddress);
        }
        catch (e) {
            throw refuse(`unit ${unit.uid} names its calibration ${unit.calibration}, which does not read: ${e.message}`, 422);
        }
        // A camera: its measured lens and pose (calibration.js calibratedCamera), which its simulated frames are drawn
        // from (scene-render.js cameraAt); a camera the calibration does not hold is where the world places it.
        if (channel.format === 'video') {
            const wrong = calibrationProblems({ ...doc, joints: [], rezeros: [] });
            if (wrong.length)
                throw refuse(`unit ${unit.uid}'s calibration ${unit.calibration}: ${wrong.join('; ')}`, 422);
            return calibratedCamera(doc, channel.id);
        }
        let model = null;
        try {
            model = robotModel(def, unit.deviceAddress);
        }
        catch { /* a definition with no simulated machine: its joints are checked against the channel's map below */ }
        const names = (channel.joints ?? []).map(j => j.name);
        const wrong = [...calibrationProblems(doc, model), ...(model ? [] : [...(doc.joints ?? []).map(j => j.name), ...(doc.rezeros ?? []).map(r => r.joint)].filter(n => !names.includes(n)).map(n => `${channel.id} has no joint ${n}`))];
        if (wrong.length)
            throw refuse(`unit ${unit.uid}'s calibration ${unit.calibration}: ${[...new Set(wrong)].join('; ')}`, 422);
        return appliedCalibration(doc, unit.calibration);
    }
    /** What a world declares of one channel of one unit, as an open reads it: never what the open's caller says of it. */
    async function declaredChannel(world, uid, channelId, config) {
        const unit = world.units?.find(u => u.uid === uid);
        if (!unit)
            throw refuse(`world ${world.address} has no unit ${uid}`, 404);
        const def = await files.device(unit.deviceAddress, unit.inputs);
        const channel = channelsOf(def, unit).find(ch => ch.id === channelId);
        if (!channel)
            throw refuse(`unit ${uid} has no channel ${channelId}`, 404);
        const calibration = await unitCalibration(unit, def, channel);
        if (channel.transport === 'computer' && config.display !== undefined)
            throw refuse('display is declared on the unit computer channel, never in open_channel config', 422);
        return { unit, def, channel, calibration };
    }
    /** The unit as a driver gets it: its calibration only when it has one. */
    // `interlocks`: what guards the unit, from its definition and its world (declared-bounds.js), held by the gate of each of its channels.
    const openedUnit = (world, uid, { unit, def, calibration }) => {
        const interlocks = unitInterlocksOf({ world, uid, def, keyOf: other => unitKey(world.address, other) });
        return { uid, device: unit.deviceAddress, key: unitKey(world.address, uid), coupled: unitCoupledOf(def, unit), ...(interlocks.length ? { interlocks } : {}), ...(calibration ? { calibration } : {}) };
    };
    const readIdentity = async (driver, channel, config) => (await devices.identity?.({ driver, channel, config })) ?? { identity: null, why: 'this host reads no identity' };
    /** What the device at `config` says it is, for a person binding a channel with no open of it; null when that cannot be said. */
    async function identityOfChannel({ world: address, unit: uid, channel: channelId, config }) {
        const world = await worldAt(address).catch(() => null), unit = world?.units?.find(u => u.uid === uid);
        if (!unit)
            return null;
        const channel = channelsOf(await files.device(unit.deviceAddress, unit.inputs), unit).find(ch => ch.id === channelId);
        return channel ? readIdentity(bindingFor(channel, 'physical', unit).adapter, channel, config) : { identity: null, why: `no channel ${channelId}` };
    }
    const fileAt = ref => files.file(files.addressFor(ref, here.folder()));
    const runAddress = (held, id) => `${held.root}/runs/${id}`;
    const hold = held => { runs.set(runAddress(held, held.writer.id), held); return held; };
    const release = held => {
        endScene(held);
        held.bench?.settle();
        runs.delete(runAddress(held, held.writer.id));
    };
    /**
     * The one stepped scene of a held simulated run (adapters/scene-servo.js sharedScene): every unit of the run that
     * is one of the scene's robots moves in it, and its frames are the run's `sim` stream (docs/worlds-and-runs.md),
     * so a body an arm carries moves in the run too. It lives as long as the run is held: a unit that leaves and joins
     * again finds the scene as it left it.
     */
    function sceneOf(held, world) {
        held.scene ??= (async () => {
            // A loose body over a floor the document builds steps on that floor (runScene); a scene of machines on their
            // own bases steps as declared.
            const { scene: source, devices } = await runScene(world);
            // How a camera draws each robot; an aircraft is drawn by its unit's model, not as a robot's links.
            const robots = Object.fromEntries((source.robots ?? []).map(r => [r.device, devices[r.device]]));
            const rapier = await simRapier(), looks = await sceneLooks(robots, files.model);
            const stream = await held.writer.open(null, SIM_STATE, { encoding: simEncoding(resolveSim(source).scene) });
            let lost = 0;
            const shared = sharedScene({ scene: source, devices, looks, rapier, from: stream.lastFrame ?? null, onFrames: rows => stream.appendFrames(rows.map(f => Array.from(f)), { paced: true }).catch(e => {
                // The stream counts the frames it did not keep (stream.json framesNotKept); the log says so once.
                if (!lost++)
                    console.warn(`${runAddress(held, held.writer.id)}: frames not kept: ${e.message}`);
            }) });
            // A design's starting state of motion plays when its run's scene starts (withDesignRun), as in the 3D app;
            // a run held again goes on from its frames, and its track is not played twice.
            if (!stream.lastFrame && world.tracks?.length)
                shared.play(world.tracks);
            return shared;
        })().catch(e => {
            held.scene = null;
            throw e;
        });
        return held.scene;
    }
    /**
     * The liquid of a held simulated run (domain/world/liquid.js), when its world places a pipette: a unit's channel
     * that declares `pipette` (the plunger) names the unit whose tool carries the tip and the tip's definition. The
     * wells are every unit whose definition declares them; what they hold at the start is `deck.csv` beside the world,
     * or the ledger's last state when the run already has one. Its records are the run's own `liquid` stream. → null
     * when the world places no pipette.
     */
    function liquidOf(held, world) {
        const plunger = world.units.flatMap(u => (u.channels ?? []).filter(c => c.pipette).map(c => ({ unit: u, channel: c.id })));
        if (!plunger.length)
            return null;
        held.liquid ??= (async () => {
            if (plunger.length > 1)
                throw refuse(`${world.address} places ${plunger.length} pipettes; one pipette per world is modelled`, 422);
            const [{ unit, channel: id }] = plunger, channel = channelsOf(await files.device(unit.deviceAddress), unit).find(c => c.id === id);
            const { carrier: at, tip: tipRef } = channel.pipette, carried = world.units.find(u => u.uid === at.unit);
            const tool = carried && channelsOf(await files.device(carried.deviceAddress), carried).find(c => c.id === at.channel)?.tool;
            if (!tool)
                throw refuse(`${unit.uid}.${id}: its pipette's carrier ${at.unit}.${at.channel} is not a channel of this world that declares tool`, 422);
            const tipAt = resolveRef(world.address, tipRef), tip = (await files.device(tipAt)).tip;
            if (!tip)
                throw refuse(`${unit.uid}.${id}: the pipette's tip ${tipRef} declares no tip { capacity_ul, retain_ul }`, 422);
            // A pipette that seats its tips on a cone starts with none on; the tips it can seat are the world's units of its tip.
            const engage = channel.pipette.cone_engage_mm, seatNo = engage === undefined ? [] : seatProblems(tip);
            if (seatNo.length)
                throw refuse(`${unit.uid}.${id}: ${seatNo.join('; ')}`, 422);
            const seat = engage === undefined ? null : { cone_engage_mm: engage, tips: world.units.filter(u => u.deviceAddress === tipAt).map(u => ({ id: u.uid, end: u.position })) };
            const labware = [];
            for (const u of world.units) {
                const def = await files.device(u.deviceAddress).catch(() => null);
                if (def?.wells)
                    labware.push({ uid: u.uid, wells: def.wells, position: u.position, rotation: u.rotation });
            }
            const stream = await held.writer.open(null, LIQUID_LEDGER);
            const last = stream.records.findLast(r => r.kind === 'state' && r.wells), deck = resolveRef(world.address, 'deck.csv');
            const declared = last ? null : await files.text?.(deck) ?? null;
            const start = last ? { wells: last.wells, liquids: last.liquids, tip: last.tip, spilled: last.spilled, unplaced_ul: last.values?.unplaced_ul } : deckContents(declared ?? '', labware);
            const bench = createLiquidBench({ labware, carrier: { uid: at.unit, channel: at.channel, tool, position: carried.position, rotation: carried.rotation }, tip, seat, start, onRecord: r => stream.append(r) });
            if (!last) {
                stream.append({ src: 'sim', kind: 'note', text: `the liquid under ${unit.uid}.${id}'s tip, a volumetric model (domain/world/liquid.js): each well a cylinder of its labware's declared bore, well mixed, its surface flat; a draw takes the liquid above the tip's end and air for the rest; the tip keeps a ${tip.retain_ul} µL film. ${seat ? `No tip is on at the start: the cone seats one of ${seat.tips.map(t => t.id).join(', ') || 'no tip this world places'} when it comes down into its rim within ${tip.seat_tolerance_mm} mm of its axis, ${engage} mm below the rim. ` : ''}${declared === null ? `No ${deck}: every well starts empty.` : `The wells start as ${deck} declares them: a declaration, not a reading.`}` });
                stream.append(bench.state());
            }
            held.bench = bench;
            return { bench, plunger: `${unit.uid}.${id}`, carrier: `${at.unit}.${at.channel}` };
        })().catch(e => {
            held.liquid = null;
            throw e;
        });
        return held.liquid;
    }
    const endScene = held => {
        void held.scene?.then(s => s.close(), () => { });
        held.scene = null;
        void held.driver?.close('the run closed');
        held.driver = null;
        void held.session?.close('the run closed');
        held.session = null;
    };
    /**
     * The open run of `address` (a file's, or null: of nothing) a channel of this `reality` joins: the one that says
     * it, else a thread that says no reality yet.
     */
    const heldOf = (address, reality) => {
        const all = [...runs.values()].filter(h => h.of === address);
        return all.find(h => h.writer.reality === reality) ?? all.find(h => h.writer.reality === null) ?? null;
    };
    /** The open run a caller names by its folder (<folder>/runs/<id>, or its run.json). */
    function heldAt(ref) {
        let a = files.addressFor(String(ref ?? ''), here.folder());
        if (nameOf(a) === 'run.json')
            a = folderOf(a);
        const held = runs.get(a);
        if (!held)
            throw refuse(`no open run ${a} on this host`, 404);
        return held;
    }
    /**
     * The reality of a channel's open on `world`: said explicitly on a world (real hardware, or its twin); a design's
     * runs are simulated (a unit of a design is never real).
     */
    function realityOf(world, reality) {
        if (reality !== undefined && !REALITIES.includes(reality))
            throw refuse(`reality is physical or simulation, not ${String(reality).slice(0, 40)}`, 400);
        if (CODE_DOCUMENTS.design.test(world.address)) {
            if (reality === 'physical')
                throw refuse(`${world.address} is a design: its units are never real: its runs are simulated (reality: simulation)`, 422);
            return 'simulation';
        }
        if (reality === undefined)
            throw refuse(`${world.address} is a physical world: say reality: physical (its hardware, under a grant) or simulation (its twin); it is never inferred`, 400);
        return reality;
    }
    /** The verified identity a door passes (an in-process caller may pass the principal alone: the host's own person). */
    function identify(who) {
        const id = typeof who === 'string' ? { principal: who, account: null } : who ?? {};
        if (!PRINCIPAL.test(id.principal ?? ''))
            throw refuse(`no verified principal: ${id.principal ?? 'none'}`, 401);
        return { principal: id.principal, account: id.account ?? null, ...(id.page === true ? { page: true } : {}), ...(typeof id.intent === 'string' ? { intent: id.intent } : {}), ...(typeof id.host === 'string' ? { host: id.host } : {}), ...(typeof id.registeredBy === 'string' ? { registeredBy: id.registeredBy } : {}) };
    }
    /**
     * The account's own person: an account credential (`acct:user:<id>`'s key signed it) for `person:<id>`, or this
     * computer's page (`page`), which only the host's own page routes pass after the window token and the same-origin
     * check: that page is the person at this computer. The owner is never locked out of safing their own machine through
     * the cloud; everything else they do needs a grant, as for any principal (the page's person holds one the page makes
     * at their act).
     */
    const ownPerson = who => who.page === true || (who.account && /^acct:user:(.+)$/.exec(who.account)?.[1] === /^person:(.+)$/.exec(who.principal)?.[1]);
    async function check(who, c, verb) {
        if (c.reality === 'simulation')
            return null;
        if (['stop', 'disarm', 'close'].includes(verb) && (who.principal === c.principal || ownPerson(who)))
            return null;
        return authorizeAgent(await readGrants(grantsFile), { principal: who.principal, account: who.account, world: c.world.address, unit: c.unit.uid, channel: c.channel.id, verb });
    }
    /** authorize, and a refusal to an agent says how it grants itself (AGENTS.md § autonomy: the account sees and may revoke it). */
    function authorizeAgent(grants, q) {
        try {
            return authorize(grants, q);
        }
        catch (e) {
            if (e.status === 403 && String(q.principal).startsWith('agent:'))
                e.message += `. To act here, grant it to yourself with the MCP grant tool: grant { "world": "${q.world}", "units": ["${q.unit}"], "verbs": ["open", "send", "run", "arm"], "hours": 2, "note": "why" }; it is recorded with you as grantedBy, and the account may revoke it`;
            throw e;
        }
    }
    /** A device action, through the principal's state machines if it is an agent (docs/agent-bootstrap.md): every door the same admission. */
    const admitted = (principal, c, record, act) => principal.startsWith('agent:')
        ? constraints.execute(principal, record?.verb, { ...record, world: c.world.address, unit: c.unit.uid, channel: c.channel.id }, act)
        : act();
    /** The person or agent a run's members name (`{ person: id }` or `{ agent: id }`): who starts a run here, or asks to close one. */
    function member(principal) {
        const { kind, id } = parseMemberRef(principal);
        if (kind === 'contract')
            throw refuse(`a run is started by a person or an agent; ${principal} is a contract`, 403);
        return { [kind]: id };
    }
    /**
     * Whether `who` may end the run `runRef`: a member of it or the account's person, refused otherwise, writing nothing.
     * Ending a run ends its conversation and revokes the grants its thread made, so every door that ends one asks this
     * of its caller. `agents leave` and `agents join` write members.jsonl and not this writer's memory, so the file decides.
     */
    async function seatToClose(who, runRef) {
        const id = identify(who), { principal } = id, by = member(principal);
        const held = heldAt(runRef), address = runAddress(held, held.writer.id);
        await held.writer.memberChain;
        const records = held.writer.recorded ? parseMembers(await readFile(path.join(here.pathOf(address), 'members.jsonl'), 'utf8').catch(() => '')).records : held.writer.members;
        const { people, agents } = membersAt(records);
        if (!ownPerson(id) && !(by.agent ? agents.includes(by.agent) : people.includes(by.person)))
            throw refuse(`only a member of ${address} or its account's person closes it; ${principal} is neither`, 403);
        return { principal, held, address };
    }
    /**
     * Refused when the file has an open run here that a run of `reality` would meet: one of that reality, or one that
     * says none yet (a thread may become either); a thread (`reality` null) meets any open run of the file.
     */
    function free(address, reality, why) {
        const held = [...runs.values()].find(h => h.of === address && (reality === null || h.writer.reality === null || h.writer.reality === reality));
        if (held)
            throw refuse(`${address ?? 'this folder'} has an open run on this host (${runAddress(held, held.writer.id)}); ${why}`, 409);
    }
    /** A run's run.json here (./agent-writes.mjs `runRecordReader`): null when it is not there; refused when an agent's process made it. */
    const runText = (a, dir) => readRunRecord(path.join(dir, 'run.json')).catch(e => { throw e.code === 'unrecorded' ? refuse(`${a}: ${e.reason}`, 409) : e; });
    /**
     * A past run, read from its files: `ref` names its folder (<folder>/runs/<id>) or its run.json. → { run (run.json),
     * address (the folder's), of (the address of the file its run.json names now, or null), streams: [{ meta, records }]
     * of its records streams }. Reading writes nothing.
     */
    async function runAt(ref) {
        let a = files.addressFor(String(ref ?? ''), here.folder());
        if (nameOf(a) === 'run.json')
            a = folderOf(a);
        if (nameOf(folderOf(a)) !== 'runs')
            throw refuse(`a run is named by its folder (<folder>/runs/<id>), not ${String(ref).slice(0, 160)}`, 400);
        const dir = here.pathOf(a), text = await runText(a, dir);
        if (text === null)
            throw refuse(`no run ${a}`, 404);
        const run = validateRun(JSON.parse(text)), strands = [];
        for (const e of await readdir(path.join(dir, 'streams'), { withFileTypes: true }).catch(() => [])) {
            if (!e.isDirectory() || !strandOf(e.name))
                continue;
            const meta = await readMeta(path.join(dir, 'streams', e.name, 'stream.json'));
            if (meta?.medium !== 'records')
                continue;
            const { records, erased } = parseRecords(await readFile(path.join(dir, 'streams', e.name, 'records.jsonl'), 'utf8').catch(() => ''));
            strands.push({ dir: e.name, meta, records, erased });
        }
        // One stream per name: every replica's strand of it, merged into the one order (sync.js mergeStrands).
        const streams = mergeStrands(strands).map(s => ({ meta: s.meta, records: s.records }));
        return { run, address: a, of: run.of === undefined ? null : resolveRef(`${a}/run.json`, run.of), streams };
    }
    function session(id) {
        const c = sessions.get(id);
        if (!c)
            throw refuse(`no such channel session ${id}`, 404);
        return c;
    }
    /** The session this host holds (not a page's, through the relay) on a world's unit's channel: one recorder per stream. */
    function heldChannel(worldRef, uid, channelId) {
        const world = files.addressFor(String(worldRef ?? ''), here.folder());
        const c = [...sessions.values()].find(c => !c.relay && c.world.address === world && c.unit.uid === uid && c.channel.id === channelId);
        if (!c)
            throw refuse(`this host holds no session on ${uid}.${channelId} of ${world}`, 404);
        return c;
    }
    /** The channels this host holds (not a page's) on a world, and whether each takes a frame request (`frame`). */
    function heldOn(worldRef) {
        const world = files.addressFor(String(worldRef ?? ''), here.folder());
        return [...sessions.values()].filter(c => !c.relay && c.world.address === world).map(c => ({ unit: c.unit.uid, channel: c.channel.id, reality: c.reality, openedBy: c.principal, status: c.status ?? null, frame: !!c.device?.driver?.frameRequest && (c.stream?.sealedBy === 'device' || c.reality === 'simulation') }));
    }
    /**
     * Recorded before it is sent: a note by the principal, flushed to the run's file. An action the contract takes names
     * the intent its verdict authorized (docs/integrity.md § execution).
     */
    async function recordAction(c, who, text, got = () => { }) {
        const principal = typeof who === 'string' ? who : who.principal, intent = typeof who === 'object' ? who.intent : undefined;
        // A principal that crossed the relay on an exchanged credential: the host it came through and who registered it.
        const via = typeof who === 'object' && who.host ? { via: who.host, ...(who.registeredBy ? { registeredBy: who.registeredBy } : {}) } : {};
        // The page is a relayed stream's one recorder; a page that does not record it refuses, and what follows does not happen.
        if (c.relay)
            return relay(c, 'note', { text, extra: { ...via, ...(intent ? { intent } : {}) } }, principal);
        // A stream its device seals takes no line from this host; such a channel is out-only, so nothing is sent on it,
        // and its unit's leave (members.jsonl) records who closed it. A media stream holds the device's bytes (a camera's
        // frames or microphone clips), never a record: its join and leave say who opened and closed it.
        if (c.stream.sealedBy === 'device' || (c.channel.medium !== 'records' && !rawBytes(c.channel)))
            return;
        got(c.stream.append({ src: 'operator', kind: 'note', text: `${principal}: ${text}`, by: principal, ...via, ...(intent ? { intent } : {}) }));
        await c.stream.flush();
    }
    /**
     * Follow the calibration file an open servo bus's unit names (docs/formats.md § a unit's calibration, a live re-zero): each change is read
     * and checked as at open; zeros, ranges or directions that differ from the ones the channel uses wait in
     * `c.pendingCalibration` for the next command (takeCalibration). A change that does not check keeps the zeros the channel has, and a note says why.
     * The host's folder watch (./watch.mjs: fs.watch, or a poll when the system's watches are used up) says when the
     * file changed; the whole file is read again, because an edit rewrites it (a zero edited in place keeps its size).
     */
    function followCalibration(c, def) {
        let file;
        try {
            file = here.pathOf(c.unit.calibrationAddress);
        }
        catch {
            return null;
        }
        const name = path.basename(file);
        let busy = false, again = false, closed = false;
        const look = async () => {
            if (busy) {
                again = true;
                return;
            }
            busy = true;
            try {
                do {
                    again = false;
                    let next;
                    try {
                        next = await unitCalibration(c.unit, def, c.channel);
                    }
                    catch (e) {
                        if (!closed && sessions.has(c.id))
                            c.stream.append({ src: 'operator', kind: 'note', text: `${c.unit.uid}.${c.channel.id}: ${e.message}; the channel keeps the zeros it has` });
                        continue;
                    }
                    if (closed)
                        return;
                    c.pendingCalibration = next && calibrationEvent(c.calibration, next) ? next : null;
                    if (c.pendingCalibration)
                        changed(c);
                } while (again && !closed);
            }
            finally {
                busy = false;
            }
        };
        let w;
        try {
            w = watchOrPoll(path.dirname(file), { persistent: false }, (_, f) => { if (!f || String(f) === name)
                void look(); });
            w.on?.('error', () => { });
        }
        catch {
            return null;
        }
        return { close() { closed = true; w.close(); } };
    }
    /**
     * The command boundary: zeros, ranges or directions that changed since the last command are recorded as an event in the run, then given
     * to the driver, before the command that uses them. A driver that cannot take them keeps the zeros it opened with,
     * and a note says the change applies from the next open.
     */
    async function takeCalibration(c) {
        const next = c.pendingCalibration;
        if (!next)
            return;
        c.pendingCalibration = null;
        const event = calibrationEvent(c.calibration, next);
        if (!event)
            return;
        if (!c.device.driver.recalibrate) {
            c.stream.append({ src: 'operator', kind: 'note', text: `${c.unit.uid}.${c.channel.id}: calibration ${next.ref} changed, and ${c.driver} cannot take new zeros while open; they apply from the next open` });
            await c.stream.flush();
            return;
        }
        c.stream.append(event);
        await c.stream.flush();
        c.device.driver.recalibrate(next);
        c.calibration = next;
    }
    /**
     * The device session (devices.mjs) this host holds on a physical unit's channel: a page's (the person connected it
     * from the connect panel, on a port of this computer), else one a principal opened here. → { id, by } or null.
     */
    /** The first of `<channel>`, `<channel>-2` … that no open stream of `run` holds: one stream per session of a channel that holds many. */
    function streamChannel(run, uid, channel) {
        for (let n = 1; ; n++) {
            const ch = n === 1 ? channel : { ...channel, id: `${channel.id}-${n}`, of: channel.id };
            if (![...run.streams.values()].some(st => !st.closed && st.unit?.uid === uid && st.channel.id === ch.id))
                return ch;
        }
    }
    function sharedSession(world, uid, channelId) {
        const page = devices.pageSession?.(unitKey(world, uid), channelId);
        if (page)
            return { id: page.id, by: 'page' };
        const c = [...sessions.values()].find(c => !c.relay && c.reality === 'physical' && c.world.address === world && c.unit.uid === uid && c.channel.id === channelId);
        return c ? { id: c.id, by: c.principal } : null;
    }
    /**
     * The session a page holds on a channel of a host driver (the person connected it in the page; the page records its
     * stream), as this host reaches it: one handle per page session, which ./device-sessions.mjs keeps as a session of
     * home `page` and connects every other opener to. Each action reaches the same driver and its gate, recorded with
     * the acting principal before it is sent (devices.note, devices.sendAs), in the page's stream (`relay` routes it to
     * joinedOp). Letting go of it releases the handle; the page's session stays open.
     */
    function pageHandle(draft, row, shared, proposal) {
        const key = unitKey(draft.world.address, draft.unit.uid), s = devices.get(shared.id);
        const c = { ...draft, id: `p-${randomBytes(12).toString('hex')}`, relay: `host:${shared.id}`, joined: shared.id, driver: row.id, key, reach: lineReach(draft.channel), status: s?.driver?.status ?? 'open', armed: s?.driver?.armed ?? null, run: null, stream: null, records: [], logs: [], ...(proposal ? { proposal } : {}) };
        let seq = 0;
        c.untap = devices.tap(shared.id, event => {
            if (event.type === 'record') {
                c.records.push({ t: new Date().toISOString(), ...event.record, seq: ++seq });
                if (c.records.length > 1000)
                    c.records.shift();
            }
            else if (event.type === 'log') {
                c.logs.push(event.line);
                if (c.logs.length > 200)
                    c.logs.shift();
            }
            else if (event.type === 'status')
                c.status = event.status;
        });
        sessions.set(c.id, c);
        devices.note(shared.id, draft.principal, `connects to ${draft.unit.uid}.${draft.channel.id}, which the page holds on this host${proposal ? `; acts under the proposal ${proposal}` : ''}`);
        return describe(c);
    }
    /** One relay op on a joined session, on this host (relayAction's ops in devices.js, for a session this host holds). */
    async function joinedOp(c, op, args, by) {
        const s = devices.get(c.joined);
        const notHeld = `the session that held ${c.unit.uid}.${c.channel.id} on this host has closed; its state is unknown until it is opened again`;
        if (!s) {
            c.untap?.();
            forget(c, 'the page closed it');
            if (op === 'safe')
                return { error: notHeld };
            throw refuse(notHeld, 409);
        }
        const link = () => ({ linkStatus: s.driver?.status ?? c.status, armed: s.driver?.armed ?? null });
        const note = (text, extra) => devices.note(c.joined, by, text, extra);
        if (op === 'note') {
            note(String(args.text), args.extra);
            return link();
        }
        if (op === 'read')
            return { ...link(), busy: !!s.driver?.busy, records: c.records.filter(r => r.seq > (Number(args.after) || 0)).slice(-Math.min(1000, Number(args.limit) || 200)), logs: c.logs.slice(-50) };
        if (op === 'release') {
            c.untap?.();
            note(`lets go of ${c.unit.uid}.${c.channel.id}; the session stays open`);
            return { released: true };
        }
        if (op === 'frame')
            throw refuse(`${c.unit.uid}.${c.channel.id} takes no frame request through a joined session`, 409);
        if (op === 'safe') {
            const spec = channelVerbs(c.channel).find(v => v.safing && !verbParams(v).length);
            const verb = spec?.verb ?? 'stop';
            try {
                let reply;
                if (spec && s.driver.send)
                    reply = await devices.sendAs(c.joined, by, { verb });
                else {
                    note(`stop ${c.key}.${c.channel.id} (safing)`);
                    s.actor = by;
                    reply = await s.driver.stop?.();
                }
                return { ...link(), verb, reply: reply ?? {} };
            }
            catch (e) {
                // A refusal sent nothing; any other throw may follow bytes already written, so the state is unknown.
                return e.status || e.safety ? { ...link(), verb, error: e.message } : { ...link(), verb, state: 'unknown', error: e.message };
            }
        }
        if (op === 'send')
            return { ...link(), result: await devices.sendAs(c.joined, by, args.record) };
        if (op === 'arm') {
            if (!catalog.find(d => d.id === c.driver)?.arming || !s.driver.send)
                return { armed: null, reason: `${c.driver} has no arming gate; its own interlocks apply` };
            note(`arm ${c.key} under a standing grant`);
            s.actor = by;
            return { ...link(), ...await s.driver.send({ kind: 'command', verb: 'arm', confirmed: true, confirmedUnitKey: c.key, by }) };
        }
        if (op === 'stop') {
            note(`stop ${c.key}`);
            s.actor = by;
            c.abort?.abort();
            return { ...link(), result: (await s.driver.stop?.()) ?? { stopped: true } };
        }
        if (op === 'run') {
            if (!s.driver.run)
                throw refuse(`${c.driver} does not run programs`, 405);
            if (s.driver.busy)
                throw refuse('a program is already running on this channel', 409);
            const text = String(args.program ?? ''), name = args.name ?? 'program.gcode';
            note(`run ${args.name ?? `a ${text.split('\n').filter(l => l.trim()).length}-line program`} on ${c.key} (standing grant; no per-action confirmation)`, { program: name });
            s.actor = by;
            c.abort = new AbortController();
            const started = s.driver.run(text, { signal: c.abort.signal, confirmed: true, unitKey: c.key, confirmedUnitKey: c.key, by, name });
            const settled = started.then(r => ({ done: true, result: r ?? {} }), e => ({ done: true, error: e }));
            void settled.then(r => c.logs.push(r.error ? `! run ended: ${r.error.message}` : `run returned: ${JSON.stringify(r.result).slice(0, 300)}`));
            const first = await Promise.race([settled, new Promise(r => setTimeout(() => r({ done: false }), Number(args.waitMs) || RUN_WAIT_MS).unref?.())]);
            if (first.done && first.error)
                throw Object.assign(first.error, { status: first.error.safety ? 409 : first.error.status ?? 502 });
            return first.done ? first.result : { status: 'running', note: 'the program is still running; follow it with read_channel (state is the device\'s own report, never assumed)' };
        }
        throw refuse(`unknown relay action ${op}`, 400);
    }
    /**
     * The channels pages record in runs this host is home of (docs/worlds-and-runs.md § a page in a host's run), by
     * `<unit key>/<channel>` → { home (the held run), address, page, replica, unit, channel }. The page writes its own
     * strands there; this host, the run's home, writes run.json and every line of members.jsonl, the page's too.
     */
    const pageMembers = new Map();
    const replicaIn = (held, replica) => held.writer.members.findLast(r => r.replica === replica)?.event === 'join';
    /**
     * A page's member leaves: its unit, if it is still in the run, then the page itself when it records nothing else
     * there. Written by the home, so a page that went away still leaves, with the reason (state unknown).
     */
    async function pageLeaves(e, reason) {
        const w = e.home.writer;
        if (w.closed)
            return;
        if (w.unitPresent(e.unit.uid, e.channel.id))
            w.leave({ uid: e.unit.uid, device: e.unit.deviceAddress, channel: e.channel.id, reason });
        if (![...pageMembers.values()].some(x => x.home === e.home && x.replica === e.replica) && replicaIn(e.home, e.replica))
            w.leave({ replica: e.replica, reason });
        await w.memberChain;
    }
    /** A page went away (its event stream closed): what it recorded in this host's runs ends there, state unknown. */
    async function pageGone(page) {
        for (const [key, e] of [...pageMembers])
            if (e.page === page) {
                pageMembers.delete(key);
                await pageLeaves(e, `the page that held ${e.unit.uid}.${e.channel.id} went away; state unknown`).catch(() => { });
            }
    }
    pages?.onDrop?.(page => void pageGone(page));
    /**
     * The run this host holds closes, or the host stops: each page that records in it is asked to let go (it ends its
     * strand, and its unit's leave comes to the home), then the home writes what the page did not.
     */
    async function partPages(held, reason, by) {
        for (const [key, e] of [...pageMembers])
            if (e.home === held) {
                await Promise.race([
                    pages.ask('device_relay', { world: held.of, unit: e.unit.uid, channel: e.channel.id, principal: by, op: 'part', args: { run: e.address, reason } }, e.page).catch(() => null),
                    new Promise(r => setTimeout(r, PART_WAIT_MS).unref?.()),
                ]);
                pageMembers.delete(key);
                await pageLeaves(e, reason).catch(() => { });
            }
    }
    /**
     * A page holds the channel an agent opens. When this host holds a run of the channel's world of that reality (an
     * agent's thread), the channel's streams go there, not into the page's own run: one run per thing that happened.
     * The host is that run's home: it says the run's reality once, before the page's first record, and writes the
     * page's join as a member (`replica`) before the page opens its strand. The page then records in its own strands
     * and its unit's join and leave come back here (`pageMember`). → { run, stream } or null (no such run here).
     */
    async function joinHome(draft, answer, page, ask, where, proposal) {
        const home = heldOf(draft.world.address, draft.reality);
        if (!home || home.writer.closed)
            return null;
        if (home.proposal && proposal !== home.proposal)
            throw refuse(`${draft.world.address} has an open run (${home.writer.id}) under ${home.proposal}: open the channel under it`, 409);
        const replica = answer.replica;
        if (!REPLICA.test(replica ?? ''))
            throw refuse(`${where}: the page that holds it names no replica, so it cannot record in ${runAddress(home, home.writer.id)}`, 409);
        const address = runAddress(home, home.writer.id), key = `${unitKey(draft.world.address, draft.unit.uid)}/${draft.channel.id}`;
        await home.writer.realize(draft.reality);
        if (!replicaIn(home, replica)) {
            home.writer.join({ replica, reason: `the workbench page that holds ${where}; it records the channel's streams here, in its own strands` });
            await home.writer.memberChain;
        }
        const was = pageMembers.get(key);
        pageMembers.set(key, { home, address, page, replica, unit: draft.unit, channel: draft.channel });
        const joined = await pages.ask('device_relay', { ...ask, op: 'join', args: { run: address, root: home.root, json: home.writer.run } }, page).catch(e => ({ refused: e.message }));
        if (!joined?.joined) {
            if (was)
                pageMembers.set(key, was);
            else {
                pageMembers.delete(key);
                await pageLeaves({ home, replica, unit: draft.unit, channel: draft.channel }, `did not join: ${joined?.refused ?? 'no answer'}`);
            }
            throw refuse(`${where}: the page that holds it did not join ${address}: ${joined?.refused ?? 'no answer'}`, 409);
        }
        return { run: address, stream: joined.stream ?? null };
    }
    /** A page driver's channel, held by an open page: find the page, and keep the agent's handle on it. */
    async function openRelay(draft, row, proposal = null) {
        const where = `${draft.unit.uid}.${draft.channel.id}`, key = unitKey(draft.world.address, draft.unit.uid);
        const why = `${row.label} runs in the workbench page (serial, Bluetooth or media), which holds the port the person picked`;
        if (!pages?.pages().length)
            throw refuse(`${why}; commandagi is not open in a window, so nothing holds ${where}`, 409);
        const ask = { world: draft.world.address, unit: draft.unit.uid, channel: draft.channel.id, principal: draft.principal };
        const compares = !!(draft.bound?.identity || draft.unit.serial);
        for (const page of pages.pages()) {
            // The port is the page's, so the page says what it is. That read records nothing: a refusal leaves no trace in its run.
            if (compares) {
                const port = await pages.ask('device_relay', { ...ask, op: 'identify' }, page).catch(() => null);
                if (!port?.held)
                    continue;
                draft.identity = checkIdentity({ bound: draft.bound, declared: draft.unit.serial, live: port.identity ?? null, why: port.why }, { unit: draft.unit.uid, channel: draft.channel.id });
                if (draft.identity === 'checked')
                    delete draft.unchecked;
                else
                    draft.unchecked = port.why ?? uncheckedWhy(draft.bound);
            }
            const said = draft.unchecked ? `unchecked (${draft.unchecked})` : draft.identity;
            // The page's run names the approved proposal the agent acts under (the page's relayAction), checked here first.
            const answer = await pages.ask('device_relay', { ...ask, ...(said ? { identity: said } : {}), op: 'hold', ...(proposal ? { proposal } : {}) }, page).catch(() => null);
            if (!answer?.held)
                continue;
            if (answer.refused)
                throw refuse(`${where}: ${answer.refused}`, 409);
            if (proposal && answer.proposal !== proposal)
                throw refuse(`${where}: the page that holds it did not name the proposal`, 409);
            const home = await joinHome(draft, answer, page, ask, where, proposal);
            const c = { ...draft, id: `p-${randomBytes(12).toString('hex')}`, relay: page, driver: row.id, key, reach: lineReach(draft.channel), status: answer.status ?? 'open', armed: answer.armed ?? null, run: home?.run ?? answer.run ?? null, stream: home?.stream ?? answer.stream ?? null, ...(proposal ? { proposal } : {}) };
            sessions.set(c.id, c);
            return describe(c);
        }
        throw refuse(`${why}; no open page holds ${where}: connect it in the workbench's devices view (the browser asks the person to pick the port), then open it again`, 409);
    }
    /** One action on a relayed channel, through the page that holds it; the page records it (with `by`) before it sends it. */
    async function relay(c, op, args = {}, by = c.principal) {
        if (c.joined)
            return joinedOp(c, op, args, by);
        if (!pages?.isOpen(c.relay)) {
            forget(c, 'its page closed');
            throw refuse(`the page that held ${c.unit.uid}.${c.channel.id} has closed; its connection ended with it and the device's state is unknown`, 409);
        }
        const r = await pages.ask('device_relay', { world: c.world.address, unit: c.unit.uid, channel: c.channel.id, principal: by, op, args }, c.relay);
        if (r && typeof r === 'object') {
            if (typeof r.linkStatus === 'string')
                c.status = r.linkStatus;
            if ('armed' in r)
                c.armed = r.armed;
        }
        return r ?? {};
    }
    /**
     * One pass over a physical session's frame watchers: one read of the grants, each watcher held to `open` as `read` is.
     * A watcher whose grant is gone is told why and dropped; the others and the channel's own stream go on. A file that
     * cannot be read grants nothing. A pass that is still reading skips the next beat.
     */
    async function holdFrames(c) {
        if (c.frameHold)
            return;
        c.frameHold = true;
        try {
            const grants = await readGrants(grantsFile).catch(e => e);
            for (const w of c.frameWatchers) {
                try {
                    if (grants instanceof Error)
                        throw grants;
                    authorize(grants, { principal: w.who.principal, account: w.who.account, world: c.world.address, unit: c.unit.uid, channel: c.channel.id, verb: 'open' });
                    w.held = true;
                }
                catch (e) {
                    dropFrames(c, w);
                    try {
                        w.ended(e.message);
                    }
                    catch { /* a watcher's own failure */ }
                }
            }
        }
        finally {
            c.frameHold = false;
        }
    }
    function dropFrames(c, w) {
        c.frameWatchers.delete(w);
        if (!c.frameWatchers.size)
            c.frameTimer = void clearInterval(c.frameTimer);
    }
    /** Who follows a session as it changes (the relay's streams): told after every record, byte chunk and status. */
    const changed = c => { for (const fn of c.watchers ?? [])
        try {
            fn();
        }
        catch { /* a follower's own failure */ } };
    // A page's session names its run as the page does (an address); a host session names its run's folder by address
    // and its stream by the path in the run root. `busy` is the driver's own, now: a simulated arm still stepping its
    // scene is busy though it said no status since its command.
    const shownIdentity = c => ({ ...(c.identity ? { identity: c.identity } : {}), ...(c.unchecked ? { unchecked: c.unchecked } : {}) });
    const describe = c => c.relay ? ({ session: c.id, world: c.world.address, reality: c.reality, unit: c.unit.uid, channel: c.channel.id, driver: c.driver, runs: 'page', openedBy: c.principal, status: c.status, armed: c.armed, run: c.run ?? null, stream: c.stream, ...(c.proposal ? { proposal: c.proposal } : {}) , ...shownIdentity(c) }) : ({ session: c.id, world: c.world.address, reality: c.reality, unit: c.unit.uid, channel: c.channel.id, driver: c.driver, openedBy: c.principal, status: c.status, busy: c.busy || !!c.device?.driver?.busy, armed: c.device.driver?.armed ?? null, run: runAddress(c.held, c.run.id), ...shownIdentity(c), ...(c.held.proposal ? { proposal: c.held.proposal } : {}), stream: `${c.held.root}/${c.stream.paths.dir}`, records: c.stream.records.length, ...(c.device?.driver?.cost ? { cost: c.device.driver.cost() } : {}), ...(c.calibration ? { calibration: { ref: c.calibration.ref, zeros: c.calibration.zeros, ...(c.pendingCalibration ? { next: c.pendingCalibration.zeros } : {}) } } : {}) });
    /**
     * The words a person reads after a stop of a unit. PHYSICAL-SAFETY TEXT: written in ASD-STE100 English, word for word,
     * never translated (docs/regions.md § labels).
     */
    // The bounds are injected by a test that must not race the clock; a number, or a function read at each use. The defaults bound a physical stop.
    const noteMsNow = () => typeof safingNoteMs === 'function' ? safingNoteMs() : safingNoteMs, SAFING_SEND_MS = safingSendMs, TIMED_OUT = Symbol('timed out');
    /** The promise's value, or TIMED_OUT after `ms`; a rejection is the caller's. */
    const bounded = (p, ms) => {
        let timer;
        return Promise.race([Promise.resolve(p), new Promise(r => { timer = setTimeout(() => r(TIMED_OUT), ms); })]).finally(() => clearTimeout(timer));
    };
    const STOP_WORDS = {
        sent: (ch, verb) => `${ch}: ${verb} was sent. The reply is what the device said. The reply does not show that the device stopped.`,
        unknown: (ch, verb, why) => `${ch}: ${verb} was sent, then the link failed (${why}). The state of the device is unknown. Do a check of the device before you continue.`,
        refused: (ch, verb, why) => `${ch}: ${verb} was NOT sent (${why}).`,
        none: ch => `${ch}: NOTHING was sent. This channel has no safing verb and its driver cannot stop.`,
        ended: (agent, ch) => `${ch}: the session of ${agent} ended after the safing verb.`,
    };
    /** Who else ends an agent's hold on a stopped unit's channels (the realtime host): fn({ sessions, by }) → [{ session, agent, channel? }]. */
    const unitStoppers = new Set();
    /** Who acts before a stop's safing verb (./follow.mjs: a follow policy driving the unit stops first): fn({ world, unit, by }). */
    const unitStopping = new Set();
    const stoppingFirst = async (world, unit, by) => { for (const fn of unitStopping)
        await Promise.resolve().then(() => fn({ world, unit, by })).catch(() => { }); };
    /**
     * One channel of a stopped unit: its first declared safing verb that takes no parameter (drivers.js channelVerbs: a
     * line controller's hold, an aircraft's rtl), else the driver's own stop, through `safely`. A throw after the driver
     * recorded the command is a lost link: `state: unknown` is recorded (unless the driver did); a throw before it is a
     * refusal: nothing was sent. Nothing is retried. A reply
     * is what the device said, never the state it reached. An answer with `sent: false` wrote no bytes, so it is NOT
     * sent, and its note says why. A channel a page holds is safed by the page (devices.js safeBinding), which says the
     * same three things; the relay's own refusal (the page closed) sent nothing, and an ask with no answer is unknown.
     * `allowed`: the caller may stop this channel. `why`: what stops it (the note's words).
     */
    async function safeOne(c, who, why = 'stop of the unit') {
        const at = { session: c.id, channel: c.channel.id, openedBy: c.principal };
        const spec = channelVerbs(c.channel).find(s => s.safing && !verbParams(s).length);
        const record = spec ? { verb: spec.verb } : null;
        try {
            await check(who, c, 'stop');
        }
        catch (e) {
            const verb = spec?.verb ?? 'stop';
            return { ...at, verb, sent: false, error: e.message, said: STOP_WORDS.refused(c.channel.id, verb, e.message), allowed: false };
        }
        if (c.relay) {
            const asked = spec?.verb ?? 'stop';
            c.reach?.lose();
            try {
                const { verb = asked, reply, error, state, none } = await relay(c, 'safe', {}, who.principal);
                if (none)
                    return { ...at, verb: null, sent: false, said: STOP_WORDS.none(c.channel.id), allowed: true };
                if (state === 'unknown')
                    return { ...at, verb, sent: 'unknown', state, error, said: STOP_WORDS.unknown(c.channel.id, verb, error), allowed: true };
                if (error)
                    return { ...at, verb, sent: false, error, said: STOP_WORDS.refused(c.channel.id, verb, error), allowed: true };
                return { ...at, verb, sent: true, reply, said: STOP_WORDS.sent(c.channel.id, verb), allowed: true };
            }
            catch (e) {
                if (e.status)
                    return { ...at, verb: asked, sent: false, error: e.message, said: STOP_WORDS.refused(c.channel.id, asked, e.message), allowed: true };
                return { ...at, verb: asked, sent: 'unknown', state: 'unknown', error: e.message, said: STOP_WORDS.unknown(c.channel.id, asked, e.message), allowed: true };
            }
        }
        const driver = c.device?.driver, byVerb = !!(record && driver?.send);
        if (!byVerb && !driver?.stop)
            return { ...at, verb: null, sent: false, said: STOP_WORDS.none(c.channel.id), allowed: true };
        const verb = byVerb ? record.verb : 'stop';
        const text = byVerb ? `${verb} on ${c.key}.${c.channel.id} (safing: ${why})` : `stop ${c.key}.${c.channel.id} (safing: ${why}; the channel declares no safing verb)`;
        return safely(c, who, { verb, text, call: byVerb ? () => driver.send(record) : () => { c.abort?.abort(); return driver.stop(); } });
    }
    /**
     * The one safing path to a driver: safeOne, control.stop and a safing control.send. The note is in the stream's
     * buffer before the driver is called. Its flush and the driver's answer are each bounded: a hung file or link never
     * holds back a stop. A late flush is said by one later line, `late: true` and `of: <seq of the note>`, after the verb. A driver that does not answer
     * possibly acted, so that is unknown, as a throw after it recorded the command. `calibrate`: zeros waiting for the
     * next command are recorded first, in the same bound. `rethrow`: a refusal rejects, with the NOT sent words, for a
     * caller whose answer an error is; else it is an answer.
     */
    async function safely(c, who, { verb, text, call, calibrate = false, rethrow = false }) {
        const at = { session: c.id, channel: c.channel.id, openedBy: c.principal };
        let noted = null;
        const noteMs = noteMsNow();
        const late = await bounded(Promise.all([calibrate ? takeCalibration(c) : null, recordAction(c, who, text, r => { noted = r; })]), noteMs).then(r => r === TIMED_OUT ? `the note was not flushed within ${noteMs} ms` : null, () => null);
        const noteLate = () => {
            if (!late)
                return;
            try {
                // The note is in the buffer already, so the flush that lands writes it: the late line refers to it by seq.
                // With no note in this stream (a relayed page records it), the late line is the note.
                c.stream.append(noted ? { src: 'operator', kind: 'note', of: noted.seq, by: who.principal, late: true, reason: late } : { src: 'operator', kind: 'note', text: `${who.principal}: ${text}`, by: who.principal, late: true, reason: late });
            }
            catch { /* the stream is closed */ }
        };
        const before = c.stream.records.at(-1)?.seq ?? 0;
        c.device.actor = who.principal;
        let silent = false;
        try {
            const answered = await bounded(call(), SAFING_SEND_MS);
            if ((silent = answered === TIMED_OUT))
                throw Error(`no answer within ${SAFING_SEND_MS} ms`);
            const reply = answered ?? {};
            noteLate();
            if (reply.sent === false)
                return { ...at, verb, sent: false, error: reply.note, reply, said: STOP_WORDS.refused(c.channel.id, verb, reply.note), allowed: true };
            return { ...at, verb, sent: true, reply, said: STOP_WORDS.sent(c.channel.id, verb), allowed: true };
        }
        catch (e) {
            noteLate();
            const since = c.stream.records.filter(r => r.seq > before);
            if (!silent && !since.some(r => r.kind === 'command')) {
                const said = STOP_WORDS.refused(c.channel.id, verb, e.message);
                if (rethrow)
                    throw Object.assign(e, { message: said });
                return { ...at, verb, sent: false, error: e.message, said, allowed: true };
            }
            if (!since.some(r => r.kind === 'state' && r.status === 'unknown') && c.stream.sealedBy !== 'device' && c.channel.medium === 'records') {
                c.stream.append({ src: c.reality === 'simulation' ? 'sim' : 'device', kind: 'state', status: 'unknown', reason: `${verb} was sent, then: ${e.message}` });
                await bounded(c.stream.flush(), noteMsNow()).catch(() => { });
            }
            return { ...at, verb, sent: 'unknown', state: 'unknown', error: e.message, said: STOP_WORDS.unknown(c.channel.id, verb, e.message), allowed: true };
        }
    }
    /** What stop and a safing send answer: the driver's fields, with the fields of a stop of a unit over them. A driver's own word for what it sent stays. */
    const safingAnswer = ({ allowed, reply, ...done }) => ({ ...reply, ...done, ...(done.sent === true && reply?.sent !== undefined ? { sent: reply.sent } : {}) });
    /** A session leaves this host's table: ./device-sessions.mjs hears it (`onForget`), so a session ended here ends there. */
    const forgotten = new Set();
    function forget(c, why) {
        if (!sessions.delete(c.id))
            return;
        for (const fn of forgotten)
            try {
                fn(c.id, why);
            }
            catch { /* a listener's own failure */ }
    }
    const api = {
        /**
         * What an open channel session acts on, as an agent's tool event names it (docs/agent-clis.md § tools on a unit):
         * `unit`, its address (`<world address>#<uid>`); `name`, the unit's name; and `tab`, the browser tab a cdp-tab
         * session drives, as its last state record says it. Null for no such session.
         */
        targetOf(id) {
            const c = sessions.get(id);
            if (!c?.world?.address || !c.unit?.uid) return null;
            const state = c.driver === 'cdp-tab' && !c.relay ? c.stream?.records?.findLast?.(r => r.kind === 'state' && (r.title || r.url)) : null;
            return { unit: `${c.world.address}#${c.unit.uid}`, ...(c.unit.name ? { name: c.unit.name } : {}), ...(state ? { tab: { ...(state.title ? { title: state.title } : {}), ...(state.url ? { url: state.url } : {}) } } : {}) };
        },
        /**
         * Stop a unit (docs/devices.md § stop a unit): on every channel of `unit` of `world` that this host holds, in any
         * session or thread, its safing verb (safeOne), recorded with the caller before it is sent; only then every agent's
         * hold on those channels ends: a live session that holds one (onUnitStop), then an agent's own open session. A
         * safing action: any principal with any grant on the unit, the opener, or the account's own person; it makes no
         * grant. One channel's failure never keeps the others from their stop. → { world, unit, channels, ended, said }.
         */
        async stopUnit(who, { world: worldRef, unit: uid }) {
            who = identify(who);
            if (typeof uid !== 'string' || !uid)
                throw refuse('a stop names the unit: world and unit (its uid)', 400);
            const world = files.addressFor(String(worldRef ?? ''), here.folder());
            await stoppingFirst(world, uid, who.principal);
            const held = [...sessions.values()].filter(c => c.world.address === world && c.unit.uid === uid);
            const results = await Promise.all(held.map(c => safeOne(c, who)));
            // Only the channels this caller may stop: its safing gives it no power over a session it holds no grant for.
            const stopped = held.filter((c, i) => results[i].allowed);
            const channels = results.map(({ allowed, ...x }) => x);
            const ended = [];
            for (const fn of unitStoppers)
                ended.push(...await fn({ sessions: stopped.map(c => c.id), by: who.principal }).catch(e => [{ error: e.message }]));
            for (const c of stopped.filter(c => sessions.has(c.id) && c.principal.startsWith('agent:'))) {
                try {
                    if (c.relay) {
                        forget(c, 'the unit was stopped');
                        await relay(c, 'release', {}, who.principal).catch(() => { });
                    }
                    else {
                        await recordAction(c, who, `close ${c.key}.${c.channel.id}: the unit was stopped, so the session of ${c.principal} ends`);
                        await closeOne(c);
                    }
                    ended.push({ session: c.id, agent: c.principal, channel: c.channel.id });
                }
                catch (e) {
                    ended.push({ session: c.id, agent: c.principal, channel: c.channel.id, error: e.message });
                }
            }
            const said = [...channels.map(x => x.said), ...ended.filter(x => x.agent && !x.error).map(x => STOP_WORDS.ended(x.agent, x.channel ?? uid))];
            return { world, unit: uid, channels, ended, said };
        },
        /** The channels this host holds on a world (the devices view shows them): [{ unit, channel, reality, openedBy, status, frame }]. */
        held: worldRef => heldOn(worldRef),
        /** The realtime host ends a live session that holds a stopped unit's channel: `fn` as unitStoppers takes it. → unsubscribe. */
        onUnitStop(fn) {
            unitStoppers.add(fn);
            return () => unitStoppers.delete(fn);
        },
        /** Be told before a stop of a unit or of one of its sessions sends its safing verb: fn({ world, unit, by }) → unsubscribe. */
        onUnitStopping(fn) {
            unitStopping.add(fn);
            return () => unitStopping.delete(fn);
        },
        /** The newest state record of a session this host holds (not a page's), from memory: null when it has none. */
        latestState(id) {
            const c = sessions.get(id);
            return c && !c.relay ? c.stream.records.findLast(r => r.kind === 'state') ?? null : null;
        },
        /** A note by `who` in the stream of a session this host holds, flushed before this answers (recordAction). */
        async note(who, { session: id, text }) {
            await recordAction(session(id), identify(who), text);
        },
        /** The session this host holds on a world's unit's channel, described, or null: [describe] with its arming. */
        heldSession(worldRef, uid, channelId) {
            try {
                return describe(heldChannel(worldRef, uid, channelId));
            }
            catch {
                return null;
            }
        },
        /** The open run this host holds of `address` in `reality`, as its folder's address, or null. */
        openRunOf(address, reality) {
            const held = [...runs.values()].find(h => h.of === address && h.writer.reality === reality);
            return held ? runAddress(held, held.writer.id) : null;
        },
        async constraints(who, { machine, principal: target, reconcile } = {}) {
            who = identify(who);
            const principal = target ?? who.principal;
            if (!principal.startsWith('agent:')) throw refuse('constraints target an agent', 422);
            if (reconcile !== undefined) {
                // A principal decides what a lost dispatch did, with its evidence: the only way past a pending reservation.
                const { token, outcome, evidence } = reconcile ?? {};
                if (typeof token !== 'string' || !token || (outcome !== 'success' && outcome !== 'failure'))
                    throw refuse('a reconciliation names the pending token and states success or failure', 422);
                if (typeof evidence !== 'string' || evidence.length > 2000) throw refuse('a reconciliation states its evidence', 422);
                return constraints.reconcile(principal, { token, outcome, evidence }, who.principal).catch(constraintRefusal);
            }
            return machine === undefined ? constraints.inspect(principal) : constraints.impose(principal, machine).catch(constraintRefusal);
        },
        /**
         * Every unit with channels in one world or design (`world`: an address, or a path relative to the call's folder;
         * a `.3d.tsx` that places units), else in the worlds along the call's folder's search path, with the driver each
         * channel would bind in a run of the file's `reality` (a world's hardware driver; a design's simulator: a unit of
         * a design is never real).
         */
        async units({ world: only } = {}) {
            const { worlds: ws, problems } = only ? { worlds: [await worldAt(only)], problems: [] } : await files.worldsAlong(here.folder());
            const out = problems.map(p => ({ world: p.address, problem: p.problem }));
            for (const w of ws) {
                const reality = realWorld(w) ? 'physical' : 'simulation';
                const { defs: ds, problems: missing } = await files.devicesOf(w);
                for (const u of w.units ?? []) {
                    const def = ds[deviceKey(u.deviceAddress, u.inputs)];
                    if (!def) {
                        out.push({ world: w.address, reality, unit: u.uid, device: u.deviceAddress, problem: missing.find(m => m.startsWith(u.deviceAddress)) ?? `no definition at ${u.deviceAddress}` });
                        continue;
                    }
                    if (!def.channels?.length)
                        continue;
                    let channels;
                    try {
                        channels = channelsOf(def, u);
                    }
                    catch (e) {
                        out.push({ world: w.address, reality, unit: u.uid, device: u.deviceAddress, problem: e.message });
                        continue;
                    }
                    out.push({ world: w.address, reality, unit: u.uid, name: u.name, device: u.deviceAddress, channels: channels.map(ch => { const b = bindingFor(ch, reality, u), row = catalog.find(d => d.id === b.adapter); const open = reality === 'physical' ? sharedSession(w.address, u.uid, ch.id) : null; return { id: ch.id, dir: ch.dir, medium: ch.medium, format: ch.format, ...(ch.dialect ? { dialect: ch.dialect } : {}), driver: b.adapter, runs: b.adapter === 'simulate' ? 'host' : row?.runs ?? null, arming: !!row?.arming, config: row?.config?.map(({ key, label, secret, type }) => ({ key, label, ...(secret ? { secret } : {}), ...(type ? { type } : {}) })) ?? [], reason: b.reason, ...(open ? { open: { heldBy: open.by, on: 'this host', note: 'open_channel (reality physical, no config) connects you to this session; it does not open the port again' } } : {}) }; }) });
                }
            }
            return out;
        },
        sessions: () => [...sessions.values()].map(describe),
        /** One open session as the tools answer it. */
        describeSession: id => describe(session(id)),
        /** Whether this host's table holds session `id` (./device-sessions.mjs drops one that is gone). */
        holds: id => sessions.has(id),
        /** The address a ref names from the call's folder (a world, a proposal). */
        addressOf: ref => files.addressFor(String(ref ?? ''), here.folder()),
        /** The reality an open of `world` runs in: the one it says, checked against the world (never inferred for a world). */
        async realityAt(worldRef, asked) {
            return realityOf(await worldAt(worldRef), asked);
        },
        /** Be told when a session leaves this table, whoever ended it: fn(id, why) → unsubscribe. */
        onForget(fn) {
            forgotten.add(fn);
            return () => forgotten.delete(fn);
        },
        /**
         * Hear a session's events as its driver says them (a connection's live view): fn(event) → unsubscribe, or null for
         * a page driver's session, which the page alone hears (its connections read it).
         */
        tap(id, fn) {
            const c = session(id);
            if (!c.relay)
                return devices.tap(c.id, fn);
            return c.joined && devices.get(c.joined) ? devices.tap(c.joined, fn) : null;
        },
        /** Whether `who` may read session `id` now (read's own check: the grant's `open`); refused otherwise. */
        async mayRead(who, { session: id }) {
            await check(identify(who), session(id), 'open');
        },
        /** The channel's safing verb, recorded with `who` first (safeOne): a let-go or an end of a machine's session. */
        async safe(who, { session: id }, why) {
            return safeOne(session(id), identify(who), why);
        },
        /** The channel a unit of a world declares (`{ world, unit, channel }`), as an open would bind it. */
        async declaredChannelOf({ world: worldRef, unit: uid, channel: channelId }) {
            return (await declaredChannel(await worldAt(worldRef), uid, channelId, {})).channel;
        },
        /** The open sessions `who` may read (read's own check): what a door shows a caller. */
        async readable(who) {
            who = identify(who);
            const out = [];
            for (const c of [...sessions.values()])
                if (await check(who, c, 'open').then(() => true, e => { if (e.status === 403) return false; throw e; }))
                    out.push(describe(c));
            return out;
        },
        /**
         * The held streams (`{ world, unit, channel, run, … }`) that `who` may read: the ones on a unit and channel it holds
         * an `open` grant on, as read_channel's check would say. A stream of a simulated session needs no grant. A caller
         * of another account, or with no grant, sees none (docs/devices.md § reading a channel).
         */
        async readableStreams(who, streams) {
            who = identify(who);
            const all = await readGrants(grantsFile), out = [];
            for (const s of streams) {
                const mine = [...sessions.values()].find(c => c.world.address === s.world && c.unit.uid === s.unit && c.channel.id === s.channel && (c.run?.id ?? null) !== null && s.run?.endsWith?.(c.run.id));
                if (mine?.reality === 'simulation') {
                    out.push(s);
                    continue;
                }
                try {
                    authorizeAgent(all, { principal: who.principal, account: who.account, world: s.world, unit: s.unit, channel: s.channel, verb: 'open' });
                    out.push(s);
                }
                catch (e) {
                    if (e.status !== 403)
                        throw e;
                }
            }
            return out;
        },
        /**
         * The run's stepped scene as the simulator holds it now: every body's centre and each robot's tool point (and
         * the body it holds), in millimetres of the world's frame, z up (the scene is metres, sim.js; units are placed
         * in millimetres). A reader: it sends nothing, steps nothing, and is held to no rate. → `{ t, bodies, robots }`,
         * or null when this session's run has no scene (a physical run, or a world with no `scene`).
         */
        async cell(who, { session: id }) {
            identify(who);
            const c = session(id);
            if (c.relay || !c.held.scene)
                return null;
            const s = await c.held.scene, mm = p => (Array.isArray(p) ? p : [p.x, p.y, p.z]).map(v => Math.round(v * 1000));
            return {
                t: s.engine.t,
                bodies: s.engine.bodyList.map(b => ({ id: b.id, type: b.spec.type ?? 'dynamic', at: mm(b.rb.translation()) })),
                robots: s.engine.robots.map(r => ({ id: r.id, tool: mm(r.fk.tool.p), ...(r.held ? { holds: r.held.body.spec.id } : {}) })),
            };
        },
        /** The channel an open session is bound to, as its unit declares it (format, verbs, joints and their bounds). */
        channelOf: id => structuredClone(session(id).channel),
        /**
         * Be told when a session changes (a record, output bytes, its status, its close) → unsubscribe, or null for a
         * channel a page holds (its changes are the page's: a follower reads it again instead).
         */
        watch(id, fn) {
            const c = session(id);
            if (c.relay)
                return null;
            (c.watchers ??= new Set()).add(fn);
            return () => c.watchers.delete(fn);
        },
        /**
         * Be given each frame of an open video channel as its driver gets it (`{ data: base64, format, t }`) →
         * unsubscribe, or null for a channel a page holds. Watching moves nothing; the stream records what it records.
         * Watching is sensing: on a physical session `who` needs `open`, so no frame comes before a first read of the
         * grants, and when the grant goes `ended(why)` is called once and no frame follows (`FRAME_GRANT_MS`). A simulated
         * session needs no grant.
         */
        frames(who, id, fn, ended = () => { }) {
            who = identify(who);
            const c = session(id);
            if (c.relay || c.channel.medium !== 'video')
                return null;
            const w = { who, fn, ended, held: c.reality === 'simulation' };
            (c.frameWatchers ??= new Set()).add(w);
            if (!w.held) {
                c.frameTimer ??= setInterval(() => void holdFrames(c), FRAME_GRANT_MS);
                c.frameTimer.unref?.();
                void holdFrames(c);
            }
            return () => dropFrames(c, w);
        },
        /** The grants the identity holds (for an account credential, only that account's). */
        /**
         * A principal's act: the endpoint `config` names becomes the one world/unit/channel opens at, as a physical open
         * of it does (./endpoints.mjs). The page's realtime session binds what its person named here.
         */
        async bindEndpoint(who, { world, unit, channel, config }) {
            const { principal } = identify(who);
            const { identity, why } = await identityOfChannel({ world, unit, channel, config });
            return bindEndpoint(endpointsFile, { world, unit, channel, config, identity, unchecked: why, by: principal });
        },
        /**
         * What an open away from the page reaches world/unit/channel with (devices.mjs): the driver, the channel and the
         * unit an agent's open reads. Only a physical world's unit reaches hardware. Throws when any of it does not read.
         */
        async declaredOpen({ world: address, unit: uid, channel: channelId, config = {} }) {
            const world = await worldAt(address);
            if (!realWorld(world))
                throw refuse(`${world.address} is a design: its units reach no machine`, 422);
            const read = await declaredChannel(world, uid, channelId, config);
            const binding = bindingFor(read.channel, 'physical', read.unit);
            if (!binding.adapter)
                throw refuse(binding.reason);
            return { driver: binding.adapter, channel: read.channel, unit: openedUnit(world, uid, read), serial: read.unit.serial };
        },
        async grants(who) { const { principal, account } = identify(who); return (await readGrants(grantsFile)).filter(g => g.principal === principal && madeFor(g, account)); },
        /**
         * The caller's own act: add a standing grant, for itself or for another principal (owner decision 2026-10-31: a
         * person is not privileged over an agent). It records who made it (`grantedBy`: the verified principal) and the
         * account its credential acts for; the write of grants.json is the record, and the grant takes effect only once
         * written. A principal that holds no credential here gets one, returned once, when another principal grants it.
         */
        async grant(who, a = {}) {
            const { principal: by, account } = identify(who);
            const principal = a.principal ?? by;
            if (!PRINCIPAL.test(principal))
                throw refuse(`principal must be agent:<name>, person:<name> or contract:<registry program id>: ${principal}`, 400);
            const why = hoursRefusal(a.hours);
            if (why)
                throw refuse(why, 400);
            if (a.hours !== undefined && a.expires !== undefined)
                throw refuse('give hours or expires, not both', 400);
            const list = v => v === undefined ? undefined : Array.isArray(v) ? v.map(String) : [String(v)];
            const byFolder = a.files !== undefined || a.apps !== undefined || a.venues !== undefined;
            if (byFolder ? !a.folder : !a.world)
                throw refuse(byFolder ? 'a files, outreach or market grant names its folder' : 'a unit grant names its world (or give folder with files, apps or venues)', 400);
            const at = ref => files.addressFor(ref, here.folder());
            const made = new Date(), expires = a.hours !== undefined ? new Date(made.getTime() + a.hours * 3600000).toISOString() : a.expires;
            try {
                return await addGrant(grantsFile, {
                    principal, grantedBy: by, ...(account ? { account } : {}),
                    ...(byFolder ? { folder: at(a.folder) } : { world: at(a.world) }),
                    units: list(a.units), channels: list(a.channels), verbs: list(a.verbs), files: list(a.files), apps: list(a.apps), venues: list(a.venues), symbols: list(a.symbols),
                    maxQty: a.maxQty, maxNotional: a.maxNotional, perDay: a.perDay, expires, note: a.note,
                    issue: principal !== by, now: made,
                }, { platform: platformLink });
            }
            catch (e) {
                throw e.status ? e : refuse(e.message, 400);
            }
        },
        /**
         * Open (bind) one channel of one unit: a session run of its world of this `reality`, one stream, the driver
         * connected. `reality` is said on a world (physical: its hardware under a grant; simulation: its twin, the
         * simulator); a design takes only simulation. `proposal` (an address, or a path relative to the
         * call's folder) names the approved proposal a physical run acts under: the run that starts names it (run.json
         * `proposal`), so its review compares the sketch with what happened.
         */
        /**
         * The driver's side of a session: only ./device-sessions.mjs calls this (control.open is its door). `fresh` (for a
         * kind of which a channel holds many: a terminal): a session of its own even where one is open on the channel, with
         * a stream of its own (`<channel>-<n>`, `of` the channel). A channel a page holds answers the page's handle.
         */
        async openDriver(who, { world: worldRef, unit: uid, channel: channelId, config = {}, proposal, reality: asked, fresh = false }) {
            who = identify(who);
            const principal = who.principal;
            const world = await worldAt(worldRef), reality = realityOf(world, asked);
            const proposalAt = proposal === undefined ? null : await approvedProposal(proposal, world, who, reality);
            const { unit, def, channel, calibration } = await declaredChannel(world, uid, channelId, config);
            // A run with people steps in a simulation session (sessionRun), where a person's goal channel is the session's
            // goal command. Nothing else of such a run binds on this host yet (docs/next/fpv-walker.md), and a person's
            // camera is drawn only by the page that shows it: nothing on this host draws its frames.
            const people = reality === 'simulation' ? await runPeople(world) : [];
            if (people.length) {
                const person = people.includes(uid);
                if (person && channel.medium === 'video')
                    throw refuse(`${uid}.${channelId} is a person's eyes: its picture is drawn by the page that shows the walk, and nothing on this host draws a frame of it. Read where ${uid} is from the run's sim frames`, 409);
                if (!person || channel.format !== 'sim-command' || channel.id !== 'goal')
                    throw refuse(`${world.address}: its run steps its people (${people.slice(0, 3).join(', ')}${people.length > 3 ? ` and ${people.length - 3} more` : ''}) in a simulation session with their policies, and on this host only a person's goal channel binds in it, not ${uid}.${channelId}`, 409);
            }
            else if (channel.format === 'sim-command')
                throw refuse(`${uid}.${channelId} is a command of a simulation session, which steps a run with people; ${world.address}'s run has none`, 409);
            const binding = bindingFor(channel, reality, unit);
            if (!binding.adapter)
                throw refuse(binding.reason);
            const row = catalog.find(d => d.id === binding.adapter);
            // A device that seals its own frames is kept byte for byte here; so is a clip a device pushes to this host
            // (a camera's microphone). A simulator renders its own frames here too (a simulated camera). Other
            // media — a page's camera or screen — the workbench page records.
            const pushClip = channel.medium === 'audio' && row?.runs === 'host', simulatedCamera = binding.adapter === 'simulate' && channel.medium === 'video';
            if (channel.medium !== 'records' && !rawBytes(channel) && channel.seals !== 'device' && !pushClip && !simulatedCamera)
                throw refuse(`${uid}.${channelId} is ${channel.medium}; media channels are recorded by the workbench page`);
            const draft = { world, reality, unit, channel, principal };
            // A servo bus in a scene (a design's, or a world's twin's: its model's) that holds this unit as a robot (the unit's uid, its definition)
            // moves that robot in the stepped scene (adapters/scene-servo.js); so does an arm controller's joints channel
            // (the arm simulator: a design's tracked <unit> is such a robot, designs.js designRun).
            const armSim = SIMULATORS.find(s => s.id === 'arm-sim').formats.includes(channel.format);
            // A machine's G-code channel too: its simulated controller's moves drive the scene robot's axes.
            const robot = binding.adapter === 'simulate' && (channel.format === 'servo-bus' || armSim || channel.format === 'gcode-chat') ? world.scene?.robots?.find(r => r.id === uid) : null;
            // A unit that is one of the scene's aircraft: the flight simulator flies its channels in the run's scene.
            const aircraft = binding.adapter === 'flight-sim' ? world.scene?.aircraft?.find(a => a.id === uid) ?? null : null;
            if (robot && resolveRef(world.address, robot.device) !== unit.deviceAddress)
                throw refuse(`the scene's robot ${uid} is ${robot.device}, not unit ${uid}'s ${unit.device}: one name, two machines`, 422);
            // A grant names a unit, not a machine. An open that names an endpoint names the machine: it binds what answers
            // there, recorded with the principal (./endpoints.mjs). An open that names none reaches only the bound endpoint,
            // and only while the device there is the bound one. The same rule for a person and an agent (2026-10-31).
            const at = { world: world.address, unit: uid, channel: channelId };
            const names = Object.keys(endpointOf(config)).length > 0;
            // The device that answers is compared before the run starts: a driver's own identify step comes after it.
            let live = null, unread = null;
            // A page driver runs in the page that holds its port, unless this host holds it on a port the open names
            // (a servo bus, the body port: devices.mjs HOST_SERIAL_DRIVERS).
            const pageHolds = conf => binding.adapter !== 'simulate' && row?.runs !== 'host' && !devices.holds?.(binding.adapter, conf);
            if (reality === 'physical') {
                authorizeAgent(await readGrants(grantsFile), { principal, account: who.account, ...at, verb: 'open' });
                // A channel this host holds already is never opened twice: a second open of a serial port fails on its lock
                // (2026-10-31, the 3018). The page's is reached through its handle; a session of this host's is connected to
                // by ./device-sessions.mjs before it asks for a driver.
                const shared = fresh ? null : sharedSession(world.address, uid, channelId);
                if (shared?.by === 'page')
                    return pageHandle(draft, row ?? { id: binding.adapter, label: binding.adapter }, shared, proposalAt);
                if (shared)
                    throw refuse(`${uid}.${channelId} is open in session ${shared.id} (${shared.by}): connect to it`, 409);
                if (names)
                    ({ identity: live, why: unread } = await readIdentity(binding.adapter, channel, config));
                else {
                    const bound = await boundEndpoint(endpointsFile, at);
                    config = boundConfig(bound, config, at);
                    if (pageHolds(config)) {
                        // Compared in openRelay, with what the page that holds the port says.
                        draft.bound = bound;
                        draft.identity = 'unchecked';
                        draft.unchecked = uncheckedWhy(bound);
                    }
                    else {
                        if (bound?.identity || unit.serial)
                            ({ identity: live, why: unread } = await readIdentity(binding.adapter, channel, config));
                        draft.identity = checkIdentity({ bound, declared: unit.serial, live, why: unread }, at);
                        if (draft.identity === 'unchecked')
                            draft.unchecked = unread ?? uncheckedWhy(bound);
                    }
                }
            }
            if (pageHolds(config))
                return openRelay(draft, row ?? { id: binding.adapter, label: binding.adapter }, proposalAt);
            let held = heldOf(world.address, reality);
            if (held && proposalAt && held.proposal !== proposalAt)
                throw refuse(`${world.address} has an open run (${held.writer.id}) ${held.proposal ? `under ${held.proposal}` : 'that names no proposal'}: close its channels, then open again`, 409);
            if (!held && people.length)
                held = hold(await sessionRun(world, files.runRoot(world, here.folder()), principal));
            if (!held) {
                const place = files.runRoot(world, here.folder());
                // This host seals what it records (docs/integrity.md): `seal` is its key and its block feed.
                const named = proposalAt ? { proposal: refFrom(`${place.root}/runs/r/run.json`, proposalAt) } : {};
                held = hold({ root: place.root, of: world.address, proposal: proposalAt, writer: await RunWriter.start(folderSink(place.abs), { of: world, ofRef: place.ofRef, reality, kind: 'session', replica: here.hostId, ...named, ...(seal ? { seal: await seal() } : {}) }), open: 0 });
            }
            const run = held.writer;
            // A thread that said no reality yet says it now, once, before its first unit joins.
            await run.realize(reality);
            // The run's scene serves the unit that is one of its robots (a servo bus moves it), and a simulated camera,
            // whose mount is the unit's placement in the world (millimetres, turned about z by `rotation`).
            const liquidRun = binding.adapter === 'simulate' ? await liquidOf(held, world)?.catch(async e => {
                // A run that only this open started ends with it.
                if (!held.open && !held.kept) {
                    release(held);
                    await run.close();
                }
                throw e;
            }) : null;
            const liquid = liquidRun?.plunger === `${uid}.${channelId}` ? { bench: liquidRun.bench, role: 'plunger' } : liquidRun?.carrier === `${uid}.${channelId}` ? { bench: liquidRun.bench, role: 'carrier' } : null;
            const camera = binding.adapter === 'simulate' && channel.format === 'video';
            const scene = held.driver ? { driver: held.driver, robot: uid } : held.session ? { session: held.session, robot: uid } : robot || aircraft || (camera && world.scene)
                ? { shared: await sceneOf(held, world), ...(robot ? { robot: uid } : {}), ...(aircraft ? { aircraft: uid } : {}), ...(camera ? { place: { position_mm: unit.position ?? [0, 0, 0], rotation: unit.rotation ?? 0 } } : {}) }
                : null;
            // A channel its device seals (`seals: 'device'`) is written by the device alone: who opened it goes in the join.
            const sealedBy = channel.seals === 'device' ? 'device' : undefined;
            // A channel a device pushes clips on (a camera's microphone) keeps them in its one file, in this one
            // container: a clip in another is refused, never converted (docs/formats.md § audio clips).
            const clips = !sealedBy && channel.medium === 'audio';
            // A camera's frames are one Motion-JPEG file: the device's sealed bytes, or the simulator's own frames.
            const mjpeg = channel.medium === 'video' && (sealedBy || binding.adapter === 'simulate');
            const stream = await run.open(unit, fresh ? streamChannel(run, uid, channel) : channel, { ...(sealedBy ? { sealedBy, reason: `opened by ${principal}${draft.identity ? `, device identity ${draft.unchecked ? `unchecked (${draft.unchecked})` : draft.identity}` : ''}` } : {}), ...(mjpeg ? { format: 'mjpeg' } : {}), ...(clips ? { format: PUSHED_CLIP_FORMAT } : {}) });
            const c = { ...draft, id: null, driver: binding.adapter, held, run, stream, logs: [], status: 'opening', busy: false, device: null, abort: null, key: unitKey(world.address, uid), output: rawBytes(channel) ? { chunks: [], from: 0, to: 0 } : null, clipWrites: Promise.resolve(), timing: null };
            // A media channel holds the device's bytes: a record of this host's belongs only where a record is welcome.
            if (!sealedBy && (channel.medium === 'records' || rawBytes(channel))) {
                stream.append({ src: 'operator', kind: 'note', text: `${principal}: open ${uid}.${channelId} with ${row?.label ?? binding.driver?.label ?? binding.adapter}`, by: principal, ...(draft.identity ? { identity: draft.identity === 'checked' ? live : 'unchecked' } : {}), ...(draft.unchecked ? { unchecked: draft.unchecked } : {}), ...(who.host ? { via: who.host, ...(who.registeredBy ? { registeredBy: who.registeredBy } : {}) } : {}) });
                await stream.flush();
            }
            const observe = event => {
                if (event.type === 'lines' && sealedBy)
                    try {
                        stream.appendLines(event.lines);
                    }
                    catch (e) {
                        c.logs.push(`! device lines not kept: ${e.message}`);
                    }
                else if (event.type === 'media' && sealedBy)
                    try {
                        void stream.appendMedia(Buffer.from(event.data, 'base64')).catch(e => c.logs.push(`! device frames not kept: ${e.message}`));
                    }
                    catch (e) {
                        c.logs.push(`! device frames not kept: ${e.message}`);
                    }
                else if (event.type === 'media' && clips) {
                    // A clip the device posted: kept whole in this channel's one file, and its place and arrival time in
                    // the -at stream beside it. Writes are chained, so an offset is the file's own.
                    const bytes = Buffer.from(event.data, 'base64'), t = event.t ?? new Date().toISOString();
                    c.clipWrites = c.clipWrites.then(async () => {
                        const offset = stream.mediaSize;
                        await stream.appendMedia(bytes);
                        (c.timing ??= await run.open(unit, timingChannelOf(channel))).append({ src: 'device', kind: 'event', t, data: { offset, length: bytes.length } });
                    }).catch(e => c.logs.push(`! clip not kept: ${e.message}`));
                }
                else if (event.type === 'link') {
                    // A lost link is a leave in the run (members.jsonl), and the stream's span ends interrupted. A sealed
                    // stream takes no line from this host; another driver also writes its own `state: unknown`.
                    if (event.state === 'lost')
                        stream.linkLost();
                    else
                        void stream.linkBack().catch(e => c.logs.push(`! ${e.message}`));
                }
                else if (event.type === 'record')
                    try {
                        stream.append(event.record);
                    }
                    catch (e) {
                        c.logs.push(`! record not kept: ${e.message}`);
                    }
                else if (event.type === 'bytes' && c.output) {
                    // A raw channel's output (a terminal's): data.bin plus its timing record, and a tail kept for read_channel.
                    const bytes = Buffer.from(event.data, 'base64');
                    try {
                        void stream.appendOutput(bytes).catch(e => c.logs.push(`! output not kept: ${e.message}`));
                    }
                    catch (e) {
                        c.logs.push(`! output not kept: ${e.message}`);
                    }
                    const o = c.output;
                    o.chunks.push(bytes);
                    o.to += bytes.length;
                    while (o.to - o.from > OUTPUT_KEEP && o.chunks.length > 1)
                        o.from += o.chunks.shift().length;
                }
                else if (event.type === 'log')
                    c.logs.push(event.line);
                else if (event.type === 'status')
                    Object.assign(c, { status: event.status, busy: !!event.busy });
                else if (event.type === 'frame' && channel.medium === 'video' && typeof event.data === 'string') {
                    // A camera's frame as its driver got it: for whoever watches the picture live (a realtime session).
                    // A simulator's frames are the host's own, so it keeps them stamped in the stream's one video file;
                    // a device that seals its frames reaches here as sealed media, byte for byte, and never as these.
                    if (binding.adapter === 'simulate')
                        void stream.appendFrame(Buffer.from(event.data, 'base64'), event.t ?? new Date().toISOString()).catch(e => c.logs.push(`! frame not kept: ${e.message}`));
                    for (const w of c.frameWatchers ?? [])
                        try {
                            if (w.held)
                                w.fn({ data: event.data, format: event.format ?? 'jpeg', t: event.t ?? new Date().toISOString() });
                        }
                        catch { /* a watcher's own failure */ }
                }
                else if (event.type === 'frame' && event.still && typeof event.data === 'string' && channel.medium === 'records') {
                    // A screenshot is kept as the run's evidence, and the stream says where.
                    const { name, record } = screenshotEvidence({ uid, channel: channel.id, t: event.t ?? new Date().toISOString(), format: event.format, width: event.width, height: event.height });
                    void stream.evidence(name, Buffer.from(event.data, 'base64'), record).catch(e => c.logs.push(`! screenshot not kept: ${e.message}`));
                }
                else if (event.type === 'drawing' && typeof event.code === 'string') {
                    // A drawing an agent put on the screen is kept as its code, a .draw.tsx in the run.
                    const { name, record } = drawingEvidence({ uid, channel: channel.id, t: event.t ?? new Date().toISOString(), frame: event.frame });
                    void stream.evidence(name, Buffer.from(event.code, 'utf8'), { ...record, by: c.device?.actor ?? principal }).catch(e => c.logs.push(`! drawing not kept: ${e.message}`));
                }
                if (c.logs.length > 200)
                    c.logs.splice(0, c.logs.length - 200);
                changed(c);
            };
            // A simulator continues from the state its stream already holds (a fork's first record, an earlier span of
            // this run; an unknown one stays unknown: simulate.js says what it assumes); with none, the definition's rest pose.
            const held0 = binding.adapter === 'simulate' && stream.records.some(r => r.kind === 'state') ? stateAt(stream.records, new Date().toISOString()) : null;
            const start = held0 ? simulatorStart(held0) : null;
            // `coupled`: the unit's limits across its servo buses, which the host's registry of the unit's buses holds.
            const [code, body] = await devices.open({ driver: binding.adapter, channel, unit: openedUnit(world, uid, { unit, def, calibration }), config, ...(start ? { start } : {}), ...(scene ? { scene } : {}), ...(liquid ? { liquid } : {}), ...(sealedBy ? { stands: await stream.stands() } : {}) }, { principal, observe, owner: principal, ...(sealedBy && run.sink?.root ? { streamAt: path.join(run.sink.root, ...stream.paths.dir.split('/')) } : {}) });
            if (code !== 200) {
                if (!sealedBy)
                    stream.append({ src: 'operator', kind: 'note', text: `open failed: ${body}` });
                await stream.close();
                // A run that only this open started ends with it; a thread or a fork stays open.
                if (!held.open && !held.kept) {
                    release(held);
                    await run.close();
                }
                throw refuse(body, code);
            }
            if (reality === 'physical' && names)
                await bindEndpoint(endpointsFile, { ...at, config, identity: live, unchecked: unread, by: principal }).catch(e => c.logs.push(`! endpoint not bound: ${e.message}`));
            c.id = body.session;
            c.device = devices.get(c.id);
            c.status = body.status ?? c.device.driver?.status ?? 'open';
            held.open++;
            sessions.set(c.id, c);
            if (calibration && channel.format === 'servo-bus') {
                c.calibration = calibration;
                c.calibrationWatch = followCalibration(c, def);
            }
            return describe(c);
        },
        async arm(who, { session: id }) {
            const c = session(id), { principal } = who = identify(who);
            notStopping(c);
            await check(who, c, 'arm');
            const record = { kind: 'command', verb: 'arm', confirmed: true, confirmedUnitKey: c.key };
            return admitted(principal, c, record, async () => {
                if (c.relay)
                    return relay(c, 'arm', {}, principal);
                const row = catalog.find(d => d.id === c.driver);
                if (!row?.arming || !c.device.driver.send)
                    return { armed: null, reason: `${row?.label ?? c.driver} has no arming gate; its own interlocks apply` };
                await recordAction(c, who, `arm ${c.key} under a standing grant`);
                c.device.actor = principal;
                return c.device.driver.send({ ...record, by: principal });
            });
        },
        /**
         * Run a program (text, or a file: an address, or a path relative to the call's folder). Waits briefly; a long
         * program keeps running — follow it with read. `wait`: answer when it ends (at most RUN_WAIT_MAX_MS), so the
         * next step of a sequence across units starts where this one ended.
         */
        async run(who, { session: id, program, path: file, wait = false }) {
            const waitMs = wait ? RUN_WAIT_MAX_MS : RUN_WAIT_MS;
            const c = session(id), { principal } = who = identify(who);
            notStopping(c);
            await check(who, c, 'run');
            if (principal.startsWith('agent:') && (await constraints.inspect(principal)).machines.length) throw refuse('an action-constrained agent must send individually admitted commands', 403);
            if (c.relay) {
                let text = program, name = null;
                if (file) {
                    text = await programText(file);
                    name = path.basename(file);
                }
                if (typeof text !== 'string' || !text.trim())
                    throw refuse('the program is empty');
                // The host reads the definition itself, so a page that lost it does not widen the machine.
                const beyond = programReach(c.channel, text, c.reach);
                if (beyond) {
                    await recordAction(c, who, beyond.text);
                    throw refuse(beyond.text, beyond.status);
                }
                const go = () => relay(c, 'run', { program: text, name, waitMs }, principal);
                return c.reach ? c.reach.running(text, go) : go();
            }
            if (!c.device.driver.run)
                throw refuse(`${c.driver} does not run programs`, 405);
            let text = program, name = 'program.txt';
            if (file) {
                text = await programText(file);
                name = path.basename(file);
            }
            if (typeof text !== 'string' || !text.trim())
                throw refuse('the program is empty');
            if (c.channel.dir !== 'out')
                await c.stream.input(name, new TextEncoder().encode(text));
            // The note says what authorised the run: a simulated run needs no grant, so it never claims one.
            const lines = text.split('\n').filter(l => l.trim()).length;
            await recordAction(c, who, `run ${file ? file : `a ${lines}-line program`} on ${c.key} (${c.reality === 'simulation' ? 'simulated: no grant needed' : 'standing grant; no per-action confirmation'})`);
            c.device.actor = principal;
            c.abort = new AbortController();
            const started = c.device.driver.run(text, { confirmed: true, unitKey: c.key, confirmedUnitKey: c.key, signal: c.abort.signal, ...(file ? { name } : {}) });
            const settled = started.then(r => ({ done: true, result: r ?? {} }), e => ({ done: true, error: e }));
            const first = await Promise.race([settled, new Promise(r => setTimeout(() => r({ done: false }), waitMs).unref?.())]);
            if (first.done && first.error)
                throw Object.assign(first.error, { status: first.error.safety ? 409 : first.error.status ?? 502 });
            if (first.done)
                return first.result;
            void settled.then(r => c.logs.push(r.error ? `! run ended: ${r.error.message}` : `run returned: ${JSON.stringify(r.result).slice(0, 300)}`));
            return { status: 'running', note: 'the program is still running; follow it with read_channel (state is the device\'s own report, never assumed)' };
        },
        /**
         * `privates` (the host's own callers only; no route passes a third argument): a private value by its reference,
         * `${input:name}` or `${env:NAME}` → value, which a computer's `type` of that reference alone types. The
         * record keeps the reference; only the driver gets the value (docs/workflows.md § what is built, a private
         * value at the computer's edge).
         */
        async send(who, { session: id, record: asked, cancelled }, { privates = null } = {}) {
            const c = session(id), { principal } = who = identify(who);
            // The principal is the only source of `by`: a record's own `by` never reaches a driver, a page or a stream.
            const { by: _named, ...unnamed } = asked ?? {}, record = asked?.by === undefined ? asked : unnamed;
            const carried = safingRefusal(record, c.channel);
            if (carried)
                throw refuse(carried);
            // An arm by command is an arm: the grant's arm verb, as `arm` above, whatever the caller confirms in the record.
            // A take_over arms the gate too (./drivers/computer.mjs), so it asks the same verb, as the page route does.
            const verb = record?.verb === 'disarm' ? 'disarm' : record?.verb === 'arm' || record?.verb === 'take_over' ? 'arm' : 'send';
            // Seeing a computer (a screenshot, a wait for its screen, its accessibility tree) is sensing: the grant that
            // opened the channel covers it.
            const sensing = (record?.verb === 'observe' && ['cdp', 'shell'].includes(c.channel.format)) || c.channel.format === 'computer-use' && (record?.verb === 'screenshot' || record?.verb === 'wait' || record?.verb === 'elements' || record?.verb === 'observe');
            // Taking a computer over (it pauses every other agent on it), handing it back and giving an aircraft its signing
            // key name who did it in the record the driver reads; any principal with the grant does them (2026-10-31).
            const personal = record?.verb === 'take_over' || record?.verb === 'hand_back' || record?.verb === 'signing-setup';
            if (!isSafingCommand(record, c.channel) && !sensing)
                notStopping(c);
            const grant = await check(who, c, isSafingCommand(record, c.channel) ? 'stop' : sensing ? 'open' : verb);
            // A driver's gate and those acts name who did it from the record; the host names everyone else's at the stream.
            let dispatched = personal || verb !== 'send' ? { ...record, by: principal } : record;
            // An agent's goal waits until the joints read back at it (or says its state is unknown), so the agent reads
            // where the arm is before its next goal; a person's jog does not wait (docs/devices.md § a goal by tool point).
            if (record?.verb === 'goal' && record.await === undefined && principal.startsWith('agent:') && c.channel.format !== 'sim-command')
                dispatched = { ...dispatched, await: true };
            if (c.channel.format === 'computer-use' && record?.verb === 'type') {
                const ref = PRIVATE_REF.test(record.text ?? '') ? /^\$\{(env|input):(.*)\}$/.exec(record.text) : null;
                if (ref) {
                    // A host secret needs a grant that names it; a workflow's private input is its runner's own value.
                    const value = privates?.get(record.text) ?? (ref[1] === 'env' ? env[ref[2]] : undefined);
                    if ((ref[1] === 'env' && !grant?.secrets?.includes(ref[2])) || typeof value !== 'string' || !value) throw refuse('private variable is unavailable or not granted', 403);
                    dispatched = { ...record, text: value, textRef: record.text, image: false };
                }
            }
            // Simulated and physical records never mix: a simulated run's command goes to its simulator, nothing else.
            if (c.reality === 'simulation' && !simulates(c.driver))
                throw refuse(`${c.key} is in a simulated run, but its channel is bound to ${c.driver}, not the simulator`, 409);
            if (c.relay) {
                // The host reads the definition itself, as for a program; the page's own gate sees what its person presses.
                const send = async () => {
                    const beyond = c.reach?.check(record);
                    if (beyond) {
                        await recordAction(c, who, beyond.text);
                        throw refuse(beyond.text, beyond.status);
                    }
                    const go = () => relay(c, 'send', { record: dispatched }, principal);
                    return c.reach ? c.reach.through(record, go) : go();
                };
                return sensing || isSafingCommand(record, c.channel) ? send() : admitted(principal, c, record, send);
            }
            if (!c.device.driver.send)
                throw refuse(`${c.driver} takes programs, not single commands`, 405);
            const noted = `send ${JSON.stringify(record).slice(0, 300)}${c.reality === 'simulation' ? ' (simulated: no grant needed)' : ''}`;
            if (isSafingCommand(record, c.channel))
                return safingAnswer(await safely(c, who, { verb: record.verb, text: noted, call: () => c.device.driver.send(dispatched), calibrate: true, rethrow: true }));
            await takeCalibration(c);
            await recordAction(c, who, noted);
            c.device.actor = principal;
            // `cancelled`: a caller that stops (a follow policy) is asked again after the last wait, so a stop is final.
            const send = async () => cancelled?.() ? { cancelled: true } : (await c.device.driver.send(dispatched)) ?? {};
            return sensing ? send() : admitted(principal, c, record, send);
        },
        /**
         * A frame on demand (docs/integrity.md § a frame on demand): a sensing action, so the grant verb is `open`. The
         * session is named (`session`), or found by what it holds (`world`, `unit`, `channel`: the devices view asks so
         * for a channel this host holds). Every holder asks through the one `askFrame` (frame-requests.js): this host
         * for a channel it holds (one its device seals, or a simulated camera), the page through the relay for one the
         * page holds. → askFrame's answer, with the stream, `expedited`, `checkpoint`, `anchor` and `detail`; a refused or
         * unknown outcome throws (409, 504) with `outcome` and `requestId` on the error.
         */
        async frame(who, { session: id, world: worldRef, unit: uid, channel: channelId, expedite = false }) {
            const c = id !== undefined ? session(id) : heldChannel(worldRef, uid, channelId), { principal } = who = identify(who);
            await check(who, c, FRAME_GRANT_VERB);
            let r;
            if (c.relay)
                r = { ...await relay(c, 'frame', { expedite: !!expedite }, principal), stream: c.stream };
            else {
                const sealed = c.stream.sealedBy === 'device';
                if (!c.device.driver.frameRequest || !(sealed || c.reality === 'simulation'))
                    throw refuse(`${c.unit.uid}.${c.channel.id} is not a camera its device seals, or a simulated camera, with a driver that takes a frame request`, 409);
                c.requests ??= await c.run.open(c.unit, requestChannelOf(c.channel));
                c.device.actor = principal;
                r = await askFrame({
                    log: c.requests, channel: c.channel.id, by: principal, expedite,
                    ask: req => c.device.driver.frameRequest(req),
                    kept: async (seq, hash) => { await c.stream.flush(); return sealKept(c.stream.lines, seq, hash); },
                    anchor: anchors?.expedite ? hash => anchors.expedite([hash]) : null,
                });
                r = { ...r, stream: `${c.held.root}/${c.stream.paths.dir}` };
            }
            if (r.outcome === 'refused' || r.outcome === 'unknown')
                throw Object.assign(refuse(r.reason, r.outcome === 'unknown' ? 504 : 409), { outcome: r.outcome, requestId: r.requestId });
            const cp = r.expedite?.anchored ?? null;
            return { ...r, expedited: !!cp, ...(cp ? { anchor: r.proof ?? null } : {}), ...(r.reason ? { detail: r.reason } : {}) };
        },
        /**
         * The unit is at a reference pose now (docs/formats.md § a unit's calibration, a drift read at a reference pose): its home pose, or
         * `reference` (the chain's angles), held by a jig or its hard stops. Each joint is read (where the driver
         * reads; else its newest state; through the page for a bus the page holds) and compared with the calibration as the file has it now. A joint whose
         * reading says a zero more than `bound` rad off is written as a re-zero proposal beside the calibration
         * (proposals/, a change proposal a person approves): nothing is applied, and nothing moves. Sensing, so the
         * grant verb is `open`; the proposal is recorded with the principal before it is written.
         */
        /**
         * Disable (pin at `at`, a raw reading, else the definition's home) or enable one joint of a unit in the calibration
         * it names (docs/devices.md § a disabled joint). The file is written through the code write-back; the channel
         * takes it at its next command boundary like any calibration change (an event of the run). Recorded first on a
         * channel of the unit this host holds. → { file, address }.
         */
        async setJointDisabled(who, { world, unit, joint, disabled = true, at = null }) {
            const { principal } = who = identify(who);
            const w = await files.world(world), u = w?.units?.find(x => x.uid === unit);
            if (!u)
                throw refuse(`world ${world} has no unit ${unit}`, 404);
            const address = u.calibrationAddress;
            if (!address)
                throw refuse(`unit ${unit} names no calibration: give it one (calibration="${unit}.calibration.tsx") to hold the joint's pin`, 409);
            if (!here.writable(folderOf(address)))
                throw refuse(`${address} cannot be written here`, 409);
            const doc = await files.calibration(address), next = withJointDisabled(doc, joint, { disabled, at });
            const c = [...sessions.values()].find(s => s.world?.address === world && s.unit?.uid === unit);
            const said = `${disabled ? `disable ${joint} (pinned at ${at ?? 'its home'})` : `enable ${joint}`} in ${u.calibration} by ${principal}`;
            if (c)
                await recordAction(c, who, said);
            const file = here.pathOf(address);
            await writeFile(file, await ontologyText(address, next, await readFile(file, 'utf8'), to => files.importText(address, to)));
            // The channels of the unit this host holds take it at their next command boundary, not when the file watch fires.
            for (const s of sessions.values())
                if (s.world?.address === world && s.unit?.uid === unit && s.channel?.format === 'servo-bus') {
                    const applied = appliedCalibration(next, s.unit.calibration);
                    if (calibrationEvent(s.calibration, applied))
                        s.pendingCalibration = applied;
                }
            return { file: u.calibration, address };
        },
        async zeros(who, { session: id, reference = null, bound = DRIFT_BOUND }) {
            const c = session(id), { principal } = who = identify(who);
            await check(who, c, 'open');
            if (c.channel.format !== 'servo-bus')
                throw refuse(`${c.unit.uid}.${c.channel.id} is not a servo bus`, 409);
            const address = c.unit.calibrationAddress;
            if (!address)
                throw refuse(`unit ${c.unit.uid} names no calibration: give it one (calibration="${c.unit.uid}.calibration.tsx") to hold its zeros`, 409);
            if (!(typeof bound === 'number' && bound > 0))
                throw refuse('bound is radians, more than 0', 400);
            if (reference !== null && (typeof reference !== 'object' || Array.isArray(reference) || !Object.values(reference).every(Number.isFinite)))
                throw refuse('reference is the pose as the chain\'s angles: { <joint>: rad }', 400);
            if (!c.relay && c.device.driver.read)
                await c.device.driver.read();
            const records = c.relay ? (await relay(c, 'read', { fresh: true, limit: 1000 }, principal)).records ?? [] : c.stream.records;
            const st = records.findLast(r => r.kind === 'state');
            if (!st || st.status === 'unknown')
                throw refuse(`${c.key}: state unknown, so there is no reading to compare with the calibration`, 409);
            const doc = await files.calibration(address), applied = appliedCalibration(doc, c.unit.calibration);
            const { drifts, unread } = zeroDrift(c.channel, applied, st.values, { reference, bound });
            if (unread.length)
                throw refuse(`${c.key}: no reading of ${unread.join(', ')}, so its zero is not known`, 409);
            const said = drifts.map(d => `${d.joint} read ${d.reading}: zero ${d.measured.toFixed(4)} rad, the calibration's ${d.zero} rad`).join('; ');
            if (!drifts.length)
                return { drifts, proposal: null, text: `every joint of ${c.key} reads within ${bound} rad of its calibration at the reference pose` };
            const folder = folderOf(address);
            if (!here.writable(folder))
                return { drifts, proposal: null, text: `${said}; ${folder} cannot be written here, so no re-zero is proposed` };
            const file = here.pathOf(address), name = path.basename(file);
            await recordAction(c, who, `propose a re-zero of ${c.unit.calibration}: ${said}`);
            let model = null;
            try {
                model = robotModel(await files.device(c.unit.deviceAddress), c.unit.deviceAddress);
            }
            catch { /* the channel's joints were checked at open */ }
            const next = rezeroProposal(doc, drifts, { at: Date.now(), by: principal, model });
            const text = await ontologyText(address, next, await readFile(file, 'utf8'), to => files.importText(address, to));
            const { proposeInFolder } = await import('./change-proposals.mjs');
            const readme = [`${principal} read ${c.key} at its reference pose${reference ? '' : ' (each joint at its declared home)'} on ${new Date().toISOString()}.`, '', ...drifts.map(d => `- ${d.joint}: read ${d.reading}; the zero it says is ${d.measured.toFixed(4)} rad, the calibration's is ${d.zero} rad (${d.drift > 0 ? '+' : ''}${d.drift.toFixed(4)} rad, more than ${bound} rad).`), '', `Approving appends a re-zero of each joint to ${name}. An open channel takes the new zeros at its next command; nothing moves when they change.`].join('\n');
            const p = await proposeInFolder({ dir: path.dirname(file), principal, title: `${c.unit.uid} re-zero`, readme, changes: [{ file: name, text }] });
            return { drifts, proposal: `${folder}/${p.proposal}`, text: `${said}; proposed as a re-zero in ${folder}/${p.proposal}, for a person to approve: nothing was changed` };
        },
        /** The safing action, through `safely`. Allowed to the opener and to anyone with any grant on the unit. */
        async stop(who, { session: id }) {
            const c = session(id), { principal } = who = identify(who);
            await check(who, c, 'stop');
            await stoppingFirst(c.world.address, c.unit.uid, principal);
            if (c.relay) {
                c.reach?.lose();
                return relay(c, 'stop', {}, principal);
            }
            const { driver } = c.device;
            const done = safingAnswer(await safely(c, who, { verb: 'stop', text: `stop ${c.key}`, call: async () => { c.abort?.abort(); return (await driver.stop?.()) ?? { stopped: true }; }, rethrow: true }));
            return driver.stop ? done : { ...done, verb: null, sent: false, said: STOP_WORDS.none(c.channel.id) };
        },
        /**
         * The driver's side of an end: only ./device-sessions.mjs calls this (control.close is its door). `why`: what ends
         * it, in its note (an end, a shell that exited, a let-go). A page's session is only released: the page holds it.
         */
        async closeDriver(who, { session: id }, { why } = {}) {
            const c = session(id), { principal } = who = identify(who);
            await check(who, c, 'close');
            if (c.relay) {
                forget(c, why ?? 'released');
                await relay(c, 'release', {}, principal).catch(() => { });
                return { closed: true, released: true, note: 'this host let go; the person\'s connection in the page stays open' };
            }
            await recordAction(c, who, `close ${c.key}.${c.channel.id}${why ? ` (${why})` : ''}`);
            return closeOne(c);
        },
        /**
         * What the channel said since `after` (a seq), its status, arming and recent log lines. A raw channel (a terminal)
         * also answers `output`: its bytes from byte offset `from` (default: the last 4 KB) as plain text (`text`) and as
         * they were (`data`, base64: a terminal elsewhere draws them), and `to`, the offset to ask from next. Reading is
         * sensing, so the grant verb is `open`, on every read: its opener reads under a live grant too (it still stops
         * and closes without one). A simulated session needs none.
         */
        async read(who, { session: id, after = 0, limit = 200, from }) {
            who = identify(who);
            const c = session(id);
            await check(who, c, 'open');
            if (c.relay)
                return { ...describe(c), ...await relay(c, 'read', { after, limit: Math.min(1000, limit) }, who.principal) };
            const out = { ...describe(c), records: c.stream.records.filter(r => r.seq > after).slice(-Math.min(1000, limit)), logs: c.logs.slice(-50) };
            if (c.output) {
                const o = c.output, start = Math.max(o.from, Number.isInteger(from) && from >= 0 ? Math.min(from, o.to) : o.to - 4096);
                const all = Buffer.concat(o.chunks), text = plainText(all.subarray(start - o.from));
                out.output = { from: start, to: o.to, text, data: all.subarray(start - o.from).toString('base64'), ...(Number.isInteger(from) && from < o.from ? { note: `bytes before ${o.from} are only in the stream's data.bin` } : {}) };
            }
            return out;
        },
        runAt,
        /** The open runs this host holds of a file (an address; null: of nothing): [held]. */
        heldRuns: address => [...runs.values()].filter(h => h.of === address),
        /** The open run a caller names by its folder (<folder>/runs/<id>), or a refusal. */
        heldAt,
        seatToClose,
        /**
         * Start a thread: a run of the file `of` names (any file: a world, a 3D document, a script …; absent: a run of
         * nothing, in the call's folder) with a conversation, which the principal joins as its first member. A caller may
         * state reality at birth; otherwise it is stated when a channel joins it. It stays open on this host until `closeRun`. It sends nothing to a device
         * and makes no grant (a person's own start of a physical thread, in the page, is what grants its agent control).
         * `record(of)` is the caller's record of the act with its principal: it runs after every check, before the run
         * is written.
         */
        async thread(who, { of: ofRef, title, agent, reality, record = async () => { } }) {
            const { principal } = identify(who), by = member(principal);
            const file = ofRef === undefined || ofRef === null || ofRef === '' ? null : await fileAt(ofRef);
            if (reality !== undefined && !REALITIES.includes(reality))
                throw refuse(`reality is physical or simulation, not ${String(reality).slice(0, 40)}`, 400);
            // Before the act is recorded: a refused statement writes no run and no record of one.
            if (reality === 'physical' && simulatedOnly(file))
                throw refuse(`a design has simulated runs only (${file.address})`);
            free(file?.address ?? null, reality ?? null, 'close it first (close_run)');
            const place = files.runRoot(file, here.folder());
            await record(file?.address ?? null);
            // A caller states reality without gaining authority: channel opens still need their own grants.
            const writer = await RunWriter.start(folderSink(place.abs), { of: file, ofRef: place.ofRef, kind: 'thread', replica: here.hostId, ...(title ? { title: String(title).slice(0, 300) } : {}), ...(agent ? { agent } : {}), ...(reality ? { reality } : {}), ...(seal ? { seal: await seal() } : {}) });
            await writer.chat();
            writer.join({ ...by, reason: 'started the thread' });
            await writer.memberChain;
            const held = hold({ root: place.root, of: file?.address ?? null, writer, open: 0, kept: 'thread' });
            return { run: runAddress(held, writer.id), of: held.of, kind: 'thread' };
        },
        /**
         * Start a run of a world that carries out a test plan or a firmware rollout (`testplan` or `rollout`: the
         * plan's or the rollout's address). It is a recipe run of the world, of the `reality` said (never inferred), so a
         * unit joins it only as its reality allows; run.json names
         * the plan or the rollout. A channel opened on that world with that reality joins it. It stays open on this host
         * until `closeRun`. It sends nothing and makes no grant: every action in it is checked and recorded as any other.
         */
        async begin(who, { world: worldRef, reality: asked, title, testplan, rollout }) {
            const { principal } = identify(who), by = member(principal);
            const world = await worldAt(worldRef), reality = realityOf(world, asked);
            free(world.address, reality, 'close it first (close_run, or close its channels)');
            const place = files.runRoot(world, here.folder());
            const at = `${place.root}/runs/r/run.json`;
            const carries = testplan ? { testplan: refFrom(at, testplan) } : rollout ? { rollout: refFrom(at, rollout) } : null;
            if (!carries)
                throw refuse('a run begun here carries out a test plan or a rollout: name one', 400);
            const writer = await RunWriter.start(folderSink(place.abs), { of: world, ofRef: place.ofRef, reality, kind: 'recipe', replica: here.hostId, ...carries, ...(title ? { title: String(title).slice(0, 300) } : {}), ...(seal ? { seal: await seal() } : {}) });
            writer.join({ ...by, reason: testplan ? 'runs the test plan' : 'runs the rollout' });
            await writer.memberChain;
            const held = hold({ root: place.root, of: world.address, writer, open: 0, kept: 'recipe' });
            return { run: runAddress(held, writer.id), of: world.address, reality, ...carries };
        },
        /**
         * Fork: a simulated run of the file `parent` (`runAt`) is of, from moment `t` (ms) of it. Each unit whose state
         * the parent recorded starts with that state at `t` as its stream's first record (a state unknown then stays
         * unknown); the parent is never written. A physical world's twin is such a run: simulated and physical records
         * never mix, and no second world is made. The principal joins the new run as the one who forked it. It stays
         * open here: a channel opened on that world with reality simulation joins it, and its simulator starts from the
         * seeded state. `record(of, at)` is the caller's record of the act with its principal: it runs after every check
         * (the file, the moment inside the parent), before the run is written.
         */
        async fork(who, { parent, t, record = async () => { } }) {
            const { principal } = identify(who), by = member(principal);
            const file = parent.of ? await files.file(parent.of) : null;
            free(file?.address ?? null, 'simulation', 'close it before forking (close_run, or close its channels)');
            const place = files.runRoot(file, file ? here.folder() : folderOf(folderOf(parent.address))), at = new Date(t).toISOString();
            // The same fold the recorder writes: it refuses a moment outside the parent before anything is recorded.
            forkSeed({ parent: parent.run, parentStreams: parent.streams, t: at, reality: 'simulation', units: file?.units ?? [] });
            await record(file?.address ?? null, at);
            const writer = await RunWriter.fork(folderSink(place.abs), { of: file, ofRef: place.ofRef, parent: { run: parent.run, ref: refFrom(`${place.root}/runs/r/run.json`, parent.address), streams: parent.streams }, t: at, replica: here.hostId, simulator: { driver: SIMULATION.driver, settings: { ...SIMULATION.settings } } });
            writer.join({ ...by, reason: `forked ${parent.address} at ${at}` });
            await writer.memberChain;
            const held = hold({ root: place.root, of: file?.address ?? null, writer, open: 0, kept: 'fork' });
            return { run: runAddress(held, writer.id), of: held.of, reality: 'simulation', from: { run: parent.address, t: at }, seeded: [...writer.streams.values()].filter(s => s.unit).map(s => ({ unit: s.unit.uid, channel: s.channel.id, state: s.records.at(-1)?.status ?? 'unknown' })) };
        },
        /** Say something in a thread this host holds (`run`: its folder), as the principal; the speaker joins first if absent. → { run, seq, t }. */
        async say(who, { run: runRef, text }) {
            const { principal } = identify(who);
            member(principal);
            const held = heldAt(runRef);
            // What another replica said in this thread and a sync brought here: this host's words sort after it.
            held.writer.saw((await readStream(here.pathOf(runAddress(held, held.writer.id)), CHAT.id)).order.at(-1)?.hlc);
            const r = await held.writer.say({ from: principal, text });
            await held.writer.streams.get('chat').flush();
            await held.writer.memberChain;
            return { run: runAddress(held, held.writer.id), seq: r.seq, t: r.t };
        },
        /**
         * A held run for readers: run.json, its members now and its conversation: every replica's strand of it, merged
         * into the one order (this host's own, and any a sync brought). A message's identity is `ref` (`<replica>#<seq>`).
         */
        async readRun(runRef) {
            const held = heldAt(runRef);
            const own = held.writer.streams.get('chat'), address = runAddress(held, held.writer.id);
            // A run that is not recorded (no folder to write) has only what this host holds in memory.
            const chat = held.writer.recorded ? await readStream(here.pathOf(address), CHAT.id) : { order: (own?.records ?? []).map(record => ({ ref: `${held.writer.replica}#${record.seq}`, record })) };
            const notes = chat.order.filter(e => e.record.kind === 'note' && typeof e.record.text === 'string');
            return { run: held.writer.run, address, recorded: held.writer.recorded, members: membersAt(held.writer.members), messages: messages(notes.map(e => e.record)).map((m, i) => ({ ...m, ref: notes[i].ref })) };
        },
        /**
         * Close an open run this host holds (`run`: its folder): every stream ends, everyone leaves, `ended` is written.
         * A run with an open channel is refused: its channels are closed first (close_channel), each under its own rule.
         * The caller's seat is asked first (`seatToClose`).
         */
        /**
         * A page that records a channel's streams in a run this host is home of says its unit joins or leaves by that
         * channel (`event`: join | leave; a link lost, a link back, a disconnect). The home writes the line in
         * members.jsonl, with the unit's device as the world declares it. Only a channel the page joined to this run
         * (joinHome) is taken; a join of a unit already in the run, or a leave of one that is not, writes nothing.
         */
        async pageMember({ world, unit: uid, channel, run, event, reason }) {
            const e = pageMembers.get(`${unitKey(String(world ?? ''), String(uid ?? ''))}/${channel}`);
            if (!e || e.address !== run)
                throw refuse(`no page records ${uid}.${channel} in ${run} on this host`, 404);
            if (event !== 'join' && event !== 'leave')
                throw refuse('a page\'s unit joins or leaves', 400);
            const w = e.home.writer;
            if (w.closed)
                throw refuse(`${run} has ended`, 409);
            if (w.unitPresent(e.unit.uid, e.channel.id) === (event === 'join'))
                return { recorded: null };
            const r = w.member(event, { uid: e.unit.uid, device: e.unit.deviceAddress, channel: e.channel.id, ...(typeof reason === 'string' && reason ? { reason: reason.slice(0, 300) } : {}) });
            await w.memberChain;
            return { recorded: r.seq };
        },
        async closeRun(who, { run: runRef }) {
            const { principal, held, address } = await seatToClose(who, runRef);
            if (held.open > 0)
                throw refuse(`${held.open} channel(s) are open in ${runAddress(held, held.writer.id)}: close them first (close_channel)`, 409);
            await partPages(held, `run closed by ${principal}`, principal);
            release(held);
            await held.writer.close({ reason: `closed by ${principal}` });
            // Whatever closes a thread revokes the grants it made, also after this host started again.
            await revokeThreadGrants(grantsFile, address, principal);
            return { closed: true, run: address };
        },
        /**
         * A sync round brought records into a strand of a run this host holds open (`file`: the strand's records file,
         * `clock`: the last clock it holds): this host's next record of that run sorts after them (docs/sync.md rule 2).
         */
        sawArrived({ file, clock }) {
            for (const held of runs.values()) {
                let dir;
                try {
                    dir = here.pathOf(runAddress(held, held.writer.id));
                }
                catch {
                    continue;
                }
                if (file.startsWith(dir + path.sep))
                    held.writer.saw(clock);
            }
        },
        /** A removed host screen closes its sessions before the X server is stopped. */
        async closeUnit(world, uid) {
            for (const c of [...sessions.values()])
                if (c.key === `${world}#${uid}`) await closeOne(c);
        },
        /**
         * The host is stopping: every physical channel is safed and ends state unknown, every channel closes, then every
         * run still held ends, but a thread: a conversation does not end because its host stopped. Its own streams but
         * the conversation close, and `hold` takes it again.
         */
        safeAll,
        async closeAll() {
            await safeAll();
            for (const c of [...sessions.values()])
                await closeOne(c).catch(() => { });
            for (const [key, held] of [...runs]) {
                await partPages(held, 'host stopped; state unknown', null).catch(() => { });
                runs.delete(key);
                endScene(held);
                if (held.kept === 'thread') {
                    for (const s of held.writer.streams.values())
                        if (s.channel.id !== CHAT.id)
                            await s.close({ reason: 'host stopped' }).catch(() => { });
                    // Its last lines are sealed and written now: no timer of this host writes to it once it has stopped.
                    const chat = held.writer.streams.get(CHAT.id);
                    await chat?.sealNow().catch(() => { });
                    await chat?.flush().catch(() => { });
                    await held.writer.memberChain;
                    continue;
                }
                await held.writer.close({ reason: 'host stopped' }).catch(() => { });
            }
        },
        /**
         * Hold again a thread this host recorded and did not end (`run`: its folder), after the host started again: a
         * channel opened on its file then joins it, as before the restart. A thread already held is held as it is. A
         * run that has ended, is not a thread, or meets another open run of its file here is refused.
         */
        async hold(runRef) {
            let a = files.addressFor(String(runRef ?? ''), here.folder());
            if (nameOf(a) === 'run.json')
                a = folderOf(a);
            if (runs.has(a))
                return { run: a, of: runs.get(a).of, kind: 'thread', held: 'already' };
            if (nameOf(folderOf(a)) !== 'runs')
                throw refuse(`a run is named by its folder (<folder>/runs/<id>), not ${a}`, 400);
            const text = await runText(a, here.pathOf(a));
            if (text === null)
                throw refuse(`no run ${a}`, 404);
            const run = validateRun(JSON.parse(text));
            if (run.kind !== 'thread')
                throw refuse(`${a} is a ${run.kind} run: only a thread is held again`, 409);
            if (run.ended)
                throw refuse(`${a} has ended`, 409);
            const file = run.of === undefined ? null : await files.file(files.addressFor(run.of, a)).catch(() => null);
            if (run.of !== undefined && !file)
                throw refuse(`the file ${a} is of (${run.of}) is not there`, 404);
            free(file?.address ?? null, null, 'close it before this thread is held again');
            const root = folderOf(folderOf(a));
            const own = (await readStrands(here.pathOf(a))).filter(x => strandOf(x.dir)?.replica === here.hostId);
            const writer = await RunWriter.resume(folderSink(here.pathOf(root)), { of: file, run, strands: own, replica: here.hostId, ...(seal ? { seal: await seal() } : {}) });
            hold({ root, of: file?.address ?? null, writer, open: 0, kept: 'thread' });
            return { run: a, of: file?.address ?? null, kind: 'thread', held: 'again' };
        },
        /**
         * Cloud-to-Host Code-Mode, Playbook & Profile Bridge (Wave 8A).
         * Every call requires a verified principal, enforces this host's own standing grants
         * (even for cloud callers — grants are never bypassed), audits before execution to
         * `host-calls.jsonl` (without logging code bodies, env values, or secrets), and
         * resolves `${secret:NAME}` only at the final dispatch boundary with redaction.
         */
        async codeExec(who, { runtime = 'node', code, args: execArgs, env: rawEnv, timeoutMs, maxOutputBytes, driveDir, folder } = {}) {
            const id = identify(who);
            if (!CODE_MODE_RUNTIMES.includes(runtime))
                throw refuse(`unsupported code-mode runtime "${String(runtime)}"; expected one of: ${CODE_MODE_RUNTIMES.join(', ')}`, 400);
            if (typeof code !== 'string' || !code.trim())
                throw refuse('code_exec requires a non-empty code string', 400);
            if (rawEnv !== undefined && (typeof rawEnv !== 'object' || rawEnv === null || Array.isArray(rawEnv)))
                throw refuse('code_exec env must be a plain object', 400);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            const safeEnv = stripDangerousEnvKeys(rawEnv ?? {});
            const secretNames = findSecretRefs({ args: execArgs ?? {}, env: safeEnv });
            const grant = await requireBridgeCode(id, { folderAddr, scriptAddr: `${folderAddr}/__code_mode__`, runtime, secretNames });
            const resolved = resolveSecretRefs({ args: execArgs ?? {}, env: safeEnv }, bridgeSecretOpts());
            await auditBridge(id, {
                method: 'code_exec',
                folder: folderAddr,
                runtime,
                bytes: Buffer.byteLength(code, 'utf8'),
                grant: grant.id,
                ...(secretNames.length ? { secrets: secretNames } : {}),
            });
            return executeCode({
                runtime,
                code,
                cwd: dir,
                timeoutMs,
                maxOutputBytes,
                env: stripDangerousEnvKeys(resolved.value.env),
                internalEnv: execArgs !== undefined ? { CODE_EXEC_ARGS_JSON: JSON.stringify(resolved.value.args) } : {},
                secretValues: bridgeSecretValues(resolved.secretValues),
            });
        },
        async playbookList(who, { driveDir, folder } = {}) {
            const id = identify(who);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            await requireBridgeRead(id, 'playbook_list', folderAddr, 'skills');
            await auditBridge(id, { method: 'playbook_list', folder: folderAddr });
            return listPlaybooks(dir);
        },
        async playbookRead(who, { name, driveDir, folder } = {}) {
            const id = identify(who);
            if (typeof name !== 'string' || !name.trim())
                throw refuse('playbook_read requires name', 400);
            const validName = name.trim();
            if (!PLAYBOOK_NAME_PATTERN.test(validName))
                throw refuse(`invalid playbook name "${validName}": expected /^[a-z0-9][a-z0-9._-]{0,63}$/`, 400);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            await requireBridgeRead(id, 'playbook_read', folderAddr, `skills/${validName}`);
            await auditBridge(id, { method: 'playbook_read', folder: folderAddr, name: validName });
            return readPlaybook(dir, validName);
        },
        async playbookRun(who, { name, args: execArgs = {}, env: rawEnv = {}, timeoutMs, maxOutputBytes, driveDir, folder } = {}) {
            const id = identify(who);
            if (typeof name !== 'string' || !name.trim())
                throw refuse('playbook_run requires name', 400);
            const validName = name.trim();
            if (!PLAYBOOK_NAME_PATTERN.test(validName))
                throw refuse(`invalid playbook name "${validName}": expected /^[a-z0-9][a-z0-9._-]{0,63}$/`, 400);
            if (rawEnv !== undefined && (typeof rawEnv !== 'object' || rawEnv === null || Array.isArray(rawEnv)))
                throw refuse('playbook_run env must be a plain object', 400);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            const safeEnv = stripDangerousEnvKeys(rawEnv ?? {});
            const secretNames = findSecretRefs({ args: execArgs ?? {}, env: safeEnv });
            // Verify the caller holds a live code grant covering this folder (and requested secrets)
            // BEFORE reading the playbook from disk so unauthorized callers cannot probe existence or runtime.
            await requireBridgeCodeAny(id, { folderAddr, secretNames });
            const { playbook, entrypointCode } = await readPlaybookWithCode(dir, validName);
            if (!playbook.entrypoint || !playbook.runtime || entrypointCode === null)
                throw refuse(`playbook "${playbook.name}" has no executable entrypoint (expected run.mjs, run.py, or run.sh)`, 422);
            const scriptAddr = `${folderAddr}/skills/${playbook.name}/${path.basename(playbook.entrypoint)}`;
            const grant = await requireBridgeCode(id, { folderAddr, scriptAddr, runtime: playbook.runtime, secretNames });
            await auditBridge(id, {
                method: 'playbook_run',
                folder: folderAddr,
                name: playbook.name,
                runtime: playbook.runtime,
                grant: grant.id,
                ...(secretNames.length ? { secrets: secretNames } : {}),
            });
            return runPlaybook(dir, playbook.name, {
                args: execArgs ?? {},
                env: safeEnv,
                timeoutMs,
                maxOutputBytes,
                cwd: dir,
                secretValues: bridgeSecretValues(),
                ...(secrets !== undefined ? { secrets } : {}),
                secretEnv: env,
                ...(secretsFile !== undefined ? { secretsFile } : {}),
                allowMissingSecrets: false,
                execute: executeCode,
                playbook,
                entrypointCode,
            });
        },
        async profileList(who, { driveDir, folder } = {}) {
            const id = identify(who);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            await requireBridgeRead(id, 'profile_list', folderAddr, 'profiles');
            await auditBridge(id, { method: 'profile_list', folder: folderAddr });
            return listProfiles(dir);
        },
        async profileRead(who, { id: profileId, driveDir, folder } = {}) {
            const id = identify(who);
            if (typeof profileId !== 'string' || !profileId.trim())
                throw refuse('profile_read requires id', 400);
            const validId = profileId.trim();
            if (!PLAYBOOK_NAME_PATTERN.test(validId))
                throw refuse(`invalid profile id "${validId}": expected /^[a-z0-9][a-z0-9._-]{0,63}$/`, 400);
            const { address: folderAddr, dir } = bridgeFolder(driveDir ?? folder);
            await requireBridgeRead(id, 'profile_read', folderAddr, `profiles/${validId}`);
            await auditBridge(id, { method: 'profile_read', folder: folderAddr, id: validId });
            return readProfile(dir, validId);
        }
    };
    function bridgeFolder(raw) {
        const spec = raw ?? here.folder();
        if (typeof spec !== 'string' || !spec.trim())
            throw refuse(NO_FOLDER, 409);
        const addr = here.resolve(spec);
        return { address: addr, dir: here.pathOf(addr) };
    }
    function bridgeSecretOpts() {
        return {
            ...(secrets !== undefined ? { secrets } : {}),
            env,
            ...(secretsFile !== undefined ? { secretsFile } : {}),
            allowMissing: false,
        };
    }
    function bridgeSecretValues(extra = []) {
        const out = [];
        for (const v of secretValues ?? [])
            if (typeof v === 'string' && v)
                out.push(v);
        for (const v of extra ?? [])
            if (typeof v === 'string' && v)
                out.push(v);
        for (const k of ['COMMANDAGI_API_KEY', 'COMPUTACO_API_KEY', 'COMPUTERWORLD_API_KEY'])
            if (typeof env?.[k] === 'string' && env[k])
                out.push(env[k]);
        return [...new Set(out)];
    }
    async function requireBridgeRead(id, method, folderAddr, subPath = '') {
        const grants = await readGrants(grantsFile);
        const now = Date.now();
        const targetAddr = subPath ? `${folderAddr}/${subPath}` : folderAddr;
        const underFilePrefix = (rel, prefix) => {
            const norm = prefix.replace(/\/$/, '');
            return norm === '.' || rel === norm || rel.startsWith(norm + '/');
        };
        const covered = grants.some(g => {
            if (g.principal !== id.principal || !madeFor(g, id.account))
                return false;
            if (g.expires && Date.parse(g.expires) <= now)
                return false;
            if (typeof g.folder !== 'string')
                return false;
            if (Array.isArray(g.code) && g.code.length > 0 && relIn(folderAddr, g.folder) !== null)
                return true;
            if (Array.isArray(g.files) && g.files.length > 0) {
                const rel = relIn(targetAddr, g.folder);
                if (rel !== null && g.files.some(f => underFilePrefix(rel, f)))
                    return true;
            }
            return false;
        });
        if (!covered)
            throw Object.assign(Error(`${id.principal} holds no files or code grant${id.account ? ` from ${id.account}` : ''} covering ${targetAddr} for ${method}`), { status: 403, safety: true });
    }
    async function requireBridgeCodeAny(id, { folderAddr, secretNames = [] }) {
        const grants = await readGrants(grantsFile);
        const now = Date.now();
        const mine = grants.filter(g => (
            Array.isArray(g.code)
            && g.code.length > 0
            && g.principal === id.principal
            && madeFor(g, id.account)
            && (!g.expires || Date.parse(g.expires) > now)
            && typeof g.folder === 'string'
            && relIn(folderAddr, g.folder) !== null
        ));
        if (!mine.length)
            throw Object.assign(Error(`${id.principal} holds no code grant${id.account ? ` from ${id.account}` : ''} covering ${folderAddr} for playbook_run`), { status: 403, safety: true });
        if (secretNames.length && !mine.some(g => secretNames.every(k => g.secrets?.includes(k)))) {
            const best = mine.reduce((a, b) => (
                secretNames.filter(k => !b.secrets?.includes(k)).length < secretNames.filter(k => !a.secrets?.includes(k)).length ? b : a
            ));
            const missing = secretNames.filter(k => !best.secrets?.includes(k));
            throw Object.assign(Error(`${id.principal}'s code grant ${best.id} does not name the secrets ${missing.join(', ')}`), { status: 403, safety: true });
        }
        return mine;
    }
    async function requireBridgeCode(id, { folderAddr, scriptAddr, runtime, secretNames = [] }) {
        const grants = await readGrants(grantsFile);
        return authorizeCode(grants, {
            principal: id.principal,
            account: id.account,
            script: scriptAddr,
            runtime,
            within: [folderAddr],
            secrets: secretNames,
        });
    }
    async function auditBridge(id, fields) {
        const file = actsPath(path.dirname(grantsFile));
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, JSON.stringify({
            t: new Date().toISOString(),
            by: id.principal,
            ...(id.account ? { account: id.account } : {}),
            ...(id.host ? { via: id.host } : {}),
            ...(id.registeredBy ? { registeredBy: id.registeredBy } : {}),
            act: 'host_call',
            ...fields,
        }) + '\n', { mode: 0o600 });
    }
    // Every door opens a channel as a session of the host's sessions (./device-sessions.mjs), connected to its opener:
    // open is open-and-connect, close is let go (its opener's close ends it). The driver's side is openDriver/closeDriver.
    const doors = createDeviceSessions({ control: api, devices, catalog });
    Object.assign(api, { deviceSessions: doors, open: doors.use, close: doors.leave });
    /**
     * The address of the proposal a physical run acts under, once it is approved (a person's act at the page) and it
     * asks for something of this world; else a refusal. The approval is the grants a person made: the proposal must
     * name one of this computer's grants for this principal on this world (the file alone, which an agent with a files
     * grant could write, proves no approval). Its grants are checked on every action, as always: naming a proposal adds
     * no authority.
     */
    async function approvedProposal(ref, world, who, reality) {
        if (!realWorld(world) || reality !== 'physical')
            throw refuse(`a proposal is named by the physical run that acts under it (its sketch is a simulated run): open ${world.address} with reality physical`);
        const at = files.addressFor(String(ref), here.folder());
        const text = await readFile(here.pathOf(at), 'utf8').catch(e => { throw refuse(e.code === 'ENOENT' ? `no proposal ${at}` : `${at} could not be read`, 404); });
        const doc = await readOntology(at, text).catch(e => { throw refuse(`${at}: ${e.message}`); });
        if (!isApproved(doc))
            throw refuse(`${at} is not approved (status ${doc.status ?? 'none'}): a person approves a proposal at the page`, 409);
        if (!(doc.asks ?? []).some(a => { try {
            return askScope(a, at).world === world.address;
        }
        catch {
            return false;
        } }))
            throw refuse(`${at} asks nothing of ${world.address}`, 409);
        const made = (await readGrants(grantsFile)).filter(g => (doc.grants ?? []).includes(g.id) && g.principal === who.principal && g.world === world.address);
        if (!made.length)
            throw refuse(`${at} names no grant of this computer for ${who.principal} on ${world.address}: its approval is the grants a person made at the page`, 409);
        return at;
    }
    /** A program file's text: an address of this host, or a path relative to the call's folder. */
    async function programText(file) {
        const a = files.addressFor(String(file), here.folder());
        return readFile(here.pathOf(a), 'utf8').catch(e => { throw refuse(e.code === 'ENOENT' ? `no file ${a}` : `${a} could not be read`, 404); });
    }
    /**
     * The host starts to stop (the first step of its close, before a live session lets go of its units): each
     * physical channel this host holds is safed before its link closes, since a controller does not stop with its
     * socket (drivers/grbl-tcp.mjs). Its safing verb is noted, then sent (safeOne, as the opener), whatever the reply.
     * From now on a physical channel takes only safing and sensing, and each one that closes ends state unknown:
     * nothing watches the device after the host. A page's channel is the page's: its link does not end with this host.
     */
    function safeAll() {
        if (stopping)
            return stopping;
        // A terminal, a desktop, a browser and a kernel move nothing: only a machine's channel is safed.
        const physical = [...sessions.values()].filter(c => !c.relay && c.reality === 'physical' && sessionKindOf(c.channel).letGo === 'safe');
        stopping = Promise.all(physical.map(c => safeOne(c, { principal: c.principal, account: null }, 'the host stopped').catch(() => null))).then(() => { });
        return stopping;
    }
    async function closeOne(c) {
        forget(c, 'closed');
        queueMicrotask(() => changed(c));
        if (c.relay)
            return { closed: true, released: true };
        c.abort?.abort();
        c.calibrationWatch?.close();
        clearInterval(c.frameTimer);
        c.frameWatchers?.clear();
        await devices.close(c.id);
        await c.clipWrites;
        // A physical channel the stopping host lets go of ends state unknown, after the driver's last record so no report
        // follows it; a driver's own `state: unknown` is enough.
        const last = c.stream.records.findLast(r => r.kind === 'state');
        if (stopping && c.reality === 'physical' && last?.status !== 'unknown' && c.stream.sealedBy !== 'device' && c.channel.medium === 'records')
            c.stream.append({ src: 'device', kind: 'state', status: 'unknown', reason: 'the host stopped; nothing watches the device now' });
        await c.stream.close();
        await c.timing?.close();
        await c.requests?.close();
        const held = c.held;
        // A session run, and a fork that channels joined, end with their last channel. A thread stays open (closeRun).
        if (runs.get(runAddress(held, held.writer.id)) === held && --held.open <= 0 && held.kept !== 'thread') {
            release(held);
            await c.run.close();
        }
        return { closed: true, run: runAddress(c.held, c.run.id) };
    }
    return api;
}
