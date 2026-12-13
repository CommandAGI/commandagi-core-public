/**
 * Channel sessions, for the devices app (devices-app.js) and every other view of a unit. When a unit's device declares
 * channels, each channel is bound (one explicit click each) to the driver that core/drivers.js bindingFor allows for the
 * reality the person picks (a world's unit: its real hardware or its simulation; a design's: the simulator). A bind opens a stream in the world's open run of that reality, so what the
 * device said, and what was sent to it, is recorded under runs/<run>/streams/<uid>.<channel>@<this browser's replica id>/
 * (docs/devices.md; replica.js).
 *
 * Authority is a standing grant (docs/devices.md § standing grants), never a typed confirmation. To arm or run a unit
 * of a physical world, the page asks the local host whether the page's person holds a grant on it. With a grant, it
 * arms or runs at once; without one, the page offers to make one (the owner's explicit act). Every command and note
 * that a session writes carries `by`, the principal whose action it was. Agents reach the page drivers (serial,
 * Bluetooth, media) through this page when it holds the port (relayAction; the local host calls it for an agent that
 * holds a grant).
 */
import { agentsClient, stopFailedWords } from './agents.js';
import { h, button, notice, fileInput, tool, checkbox } from './dom.js';
import { openMenu } from './menu.js';
import { isSafingCommand } from '../../domain/world/safing.js';
import { realWorld, simulatedOnly } from '../../domain/world/catalogs.js';
import { deviceUnits, framesChannelOf, stateAt, lastReported, unitKey, parseUnitKey } from '../../domain/world/streams.js';
import { appliedCalibration, calibrationProblems, calibrationEvent, jointAngles } from '../../domain/world/calibration.js';
import { robotModel } from '../../domain/world/sim-robots.js';
import { address, refFrom, resolveRef } from '../../domain/world/addresses.js';
import { bindingFor, DRIVERS, SIMULATION, channelVerbs, verbParams, verbRecord, takesProgram } from '../../domain/world/drivers.js';
import { restState, membersAt, messages } from '../../domain/world/runs.js';
import { timingChannelOf } from '../../domain/world/bytes.js';
import { requestChannelOf, askFrame, sealKept } from '../../domain/world/frame-requests.js';
import { PUSHED_CLIP_FORMAT } from '../../domain/world/clips.js';
import { loadRun, forgetRuns, unpickRuns } from './runs.js';
import { replicaId } from './replica.js';
import { RunWriter, MemberWriter, recordMedia } from '../../runtime/adapters/streams.js';
import { driverModule, hostBridge } from '../../runtime/adapters/drivers/index.js';
import { unitBuses } from '../../runtime/adapters/drivers/unit-buses.js';
import { newestAngles } from '../../runtime/adapters/follow-run.js';
import { gatedSession, homeCures, programAdmission } from '../../domain/world/admission.js';
import { parseSetting } from '../../domain/world/protocols/grbl.js';
import { windowClock } from './clock.js';
import { frameSink } from '../../runtime/adapters/frames.js';
import { channelTerminals, readEvents } from './terminals.js';
import { sessionKindOf } from '../../domain/world/device-sessions.js';
import { plainText } from '../../domain/world/protocols/shell.js';
import { familyOf } from '../../domain/world/commissioning.js';
import { commissionIo, commissionInPage } from './commission-page.js';
/** The amount of a terminal's output that the page keeps to redraw it (the stream's data.bin has all of it). */
const OUTPUT_KEEP = 1024 * 1024;
import { screenshotEvidence } from '../../domain/world/protocols/cdp.js';
import { drawingEvidence } from '../../domain/world/protocols/drawing-overlay.js';
import { l10n } from './i18n.js';
/** key world/uid/channel -> { adapter, reality, run (the RunWriter it records into), writer, driver?, transport?, media?, stopRecording?, status, log } */
const bindings = new Map();
/** The last state this page heard on a unit's channel ({ record, at }), or null: what a gate's bounds and interlocks read (admission.js). */
const pageStateOf = (unit, channel) => bindings.get(`${unit}/${channel}`)?.heard ?? null;
/**
 * The runs this page holds open, by the address of the file each is of (a world, a 3D document …) → its open runs:
 * at most one per reality, and a thread that says no reality yet (docs/worlds-and-runs.md).
 */
const runs = new Map();
const openOf = of => runs.get(of) ?? [];
/**
 * The runs the local host is home of that this page records a channel in, by the run's address → its MemberWriter
 * (docs/worlds-and-runs.md § a page in a host's run): an agent's thread that a channel this page holds joined.
 */
const memberRuns = new Map();
/**
 * A run that a connect started and no channel has joined yet → the connects under way in it. The last of them to fail
 * ends the run (bind): a run nobody asked for does not stay open with nothing in it.
 */
const unjoined = new Map();
/** The open run of the file at `of` whose reality is exactly `reality` (null: a thread that says none yet). */
const heldRun = (of, reality) => openOf(of).find(r => (r.reality ?? null) === (reality ?? null)) ?? null;
/** The servo buses this page holds, by unit: a unit's limits across its buses are checked here (unit-buses.js). */
const buses = unitBuses();
/** key world/uid/channel -> the verb whose missing grant the page is offering to make */
const offers = new Map();
/** A principal credential that the host issued with a grant made here. Shown once, where the grant was made (memory only, never logged). */
const issued = new Map();
/** The principal of this page's person for the local host (person:<os user>), learned from /devices/grants. */
let pagePrincipal = null;
const principal = () => pagePrincipal ?? ctx?.me?.() ?? 'person:local';
let ctx = null;
/**
 * App services: token() (the local host page token, or null), worldSet() (the worlds of the pane drawn: its place's),
 * defs(), current(), render(), toast, act, actFiles, log, runSink(file) (where a run of a file is recorded: { source,
 * ofRef } — beside the file, else the pane's folder; null: not recorded), runRoots(world) (where its past runs are read),
 * cwd() (the pane's folder on this computer, where a kernel starts; null: home), folderHeader(), me()
 * (person:<id>), setting(key), account() (hosted: { signedIn, me } of the site's session, else null), cameras,
 * empty, header. A unit is keyed `<world address>#<uid>` (streams.js unitKey), a channel's
 * binding `<unit key>/<channel>`.
 */
export function configureDevices(services) { ctx = services; }
/** A setting's value (settings.json, merged), or the ontology default when the app gives no reader. */
const setting = key => ctx?.setting ? ctx.setting(key) : { 'threads.recordMedia': true, 'threads.agentControl': true, 'threads.agent': 'agent:mcp' }[key];
/** The hosted site's signed-in account ({ id, … }), or null (signed out, or served by a local host). */
const hostedAccount = () => { const a = ctx?.account?.(); return a?.signedIn && a.me?.id ? a.me : null; };
/** run id -> the grant that the start of that thread gave its agent ({ id, principal, where: 'host' | 'cloud' }), revoked at close. */
const threadGrants = new Map();
/** The bindings of a unit (`prefix` its key) or of every unit of a world (`prefix` its address). */
const bound = prefix => [...bindings.entries()].filter(([k]) => k.startsWith(prefix + '/') || k.startsWith(prefix + '#'));
/** A binding key → { world, uid, channel }. */
const bindingOf = key => { const i = key.lastIndexOf('/'), { world, uid } = parseUnitKey(key.slice(0, i)); return { world, uid, channel: key.slice(i + 1) }; };
/** A unit's status for badges elsewhere (world view): its channels' states, or offline. */
/**
 * What a bound channel's badge says: a lost link at once, whoever holds the bus (the driver's status may lag a host's
 * events, but the writer hears the loss first), else the session's own status.
 */
export function bindingStatus(b) {
    const status = b.media ? b.status : b.session?.status ?? b.status;
    if (linkLostOf(b))
        return l10n('workbench.ui.link-lost-state-unknown', 'Link lost · state unknown');
    return status;
}
const linkLostOf = b => !!b?.writer?.lost || /^disconnected/.test((b?.media ? b.status : b?.session?.status ?? b?.status) ?? '');
/** The reason of the last arm the driver refused, while the channel is not armed since; else null. As recorded: English. */
export function armRefusal(b) {
    const records = b?.writer?.records ?? [];
    for (let i = records.length - 1; i >= 0; i--) {
        const r = records[i];
        if (r.kind === 'command' && r.verb === 'torque' && r.on === true)
            return null;
        if (r.kind === 'note' && r.verb === 'arm' && typeof r.refused === 'string')
            return r.refused;
    }
    return null;
}
/**
 * The warning of the last arm in place (a joint outside its range: docs/devices.md § arming in place), while the channel
 * is still armed from that arm; else null. As recorded: English.
 */
export function armWarning(b) {
    const records = b?.writer?.records ?? [];
    for (let i = records.length - 1; i >= 0; i--) {
        const r = records[i];
        if (r.kind === 'note' && r.verb === 'arm' && typeof r.warning === 'string')
            return r.warning;
        if ((r.kind === 'command' && r.verb === 'torque') || (r.kind === 'note' && r.verb === 'arm' && typeof r.refused === 'string'))
            return null;
    }
    return null;
}
/** The arming warning of any channel of unit `key` this page holds, or null. */
export const unitArmWarning = key => bound(key).map(([, b]) => armWarning(b)).find(Boolean) ?? null;
/** The joints of unit `d` its calibration disables now ({ <joint>: pinned raw | null }), as the page reads the file. */
export function disabledJoints(d) {
    if (!d?.calibrationAddress || !ctx)
        return {};
    try {
        return calibrationRead(d).applied?.disabled ?? {};
    }
    catch {
        return {};
    }
}
/** The program box (load, run a program) is for G-code channels only. */
const PROGRAM_FORMATS = new Set(['gcode-chat', 'linuxcnc-rsh']);
const runsPrograms = (c, b) => !!b.session?.run && PROGRAM_FORMATS.has(c.format);
export function unitStatus(key) { const b = bound(key); return b.length ? b.map(([k, v]) => `${k.split('/').pop()} ${bindingStatus(v)}`).join(' · ') : l10n('workbench.ui.offline', 'Offline'); }
/** A unit's state in one word for an outliner row: its first bound channel's status, or null while none is bound. */
export function unitState(key) { const b = bound(key)[0]?.[1]; return b ? bindingStatus(b) ?? null : null; }
/**
 * The open run (a RunWriter) of the file at `of` in `reality` ('physical' | 'simulation'), or null. Without `reality`:
 * the one this page opened last.
 */
export function openRun(of, reality) { const list = openOf(of); return (reality ? list.find(r => r.reality === reality) : list.at(-1)) ?? null; }
export const openRunId = (of, reality) => openRun(of, reality)?.id ?? null;
/** Every run this page holds open of the file at `of` (at most one per reality, newest last): a pane may show any live. */
export const openRunsOf = of => [...openOf(of)];
/** An open run (its run.json) as a timeline span, or null. */
export const spanOf = run => run ? { start: Date.parse(run.started), end: run.ended ? Date.parse(run.ended) : null } : null;
/** The address of the file whose open run here has id `runId`, or null (a stream.json names its run, never a file). */
export const ofOpenRun = runId => [...runs].find(([, list]) => list.some(r => r.id === runId))?.[0] ?? null;
/** The open run here with id `runId`, or null. */
export const openRunById = runId => [...runs.values()].flat().find(r => r.id === runId) ?? null;
const runListeners = new Set();
/** Called with a file's address when one of its open runs starts or closes, or when its members or conversation change. */
export function onRun(fn) { runListeners.add(fn); return () => runListeners.delete(fn); }
const runChanged = worldId => { for (const fn of runListeners)
    fn(worldId); };
/**
 * The streams this page holds open now (`{ world, unit, channel, run: 'runs/<id>', stream: <dir>, root, medium }`), for
 * other pages, the host and a dashboard's live panes. `stream` is the stream's folder relative to `root`, the folder
 * whose `runs/` holds the run.
 */
export function heldStreams() {
    const out = [];
    for (const [key, b] of bindings) {
        const { world, uid: unit, channel } = bindingOf(key), run = b.run?.id;
        if (run && b.writer?.paths?.dir)
            out.push({ world, unit, channel, run: `runs/${run}`, stream: b.writer.paths.dir, root: b.writer.runWriter?.sink?.id ?? null, medium: b.writer.channel?.medium ?? 'records' });
    }
    return out;
}
/**
 * Everything being recorded now: this page's bindings and the streams the host's other pages and its agents hold open
 * (`GET /devices/streams`), one entry per stream. `file` is the stream's one file in its folder — its `records.jsonl`,
 * or the `stream.json` of a stream that records none (a camera's video, a sound) — which a pane opens it by.
 */
export async function liveStreams() {
    const file = s => (s.medium && s.medium !== 'records' ? 'stream.json' : 'records.jsonl'), mine = heldStreams().map(s => ({ ...s, file: file(s) }));
    let others = [];
    const token = ctx?.token?.();
    if (token)
        try {
            const r = await fetch('/devices/streams', { headers: { 'x-commandagi-window': token } });
            if (r.ok)
                others = (await r.json()).map(s => ({ ...s, file: file(s) }));
        }
        catch { /* a host that is not there holds nothing this page can show */ }
    const seen = new Set(mine.map(s => s.stream));
    return [...mine, ...others.filter(s => !seen.has(s.stream))];
}
export function unitStreams(worldId, uid) { return bound(unitKey(worldId, uid)).map(([key, b]) => ({ channel: key.split('/').pop(), writer: b.writer, media: b.media ?? null })); }
/**
 * What a pane's clock holds (`run`, null: nothing now) goes to the run the pane showed then. So it lets go of that same
 * run after the pane picks another, and a run stays held while any pane holds it. → the run this touched, and whether
 * it is held now.
 */
function paneHold(holds, paneId, run) {
    const touched = run ?? holds.get(paneId) ?? null;
    run ? holds.set(paneId, run) : holds.delete(paneId);
    return { run: touched, held: [...holds.values()].includes(touched) };
}
const panePauses = new Map(), paneStills = new Map();
/** A pane's clock paused on the open run `run`, or (null) moved again: that run's simulators pause or resume. A real device is never touched; only its views hold still. */
export function setPanePause(paneId, run) {
    const { run: touched, held } = paneHold(panePauses, paneId, run);
    for (const b of bindings.values())
        if (b.run === touched && b.adapter === 'simulate')
            held ? b.session.pause?.() : b.session.resume?.();
    ctx?.render();
}
/** While a pane's clock is not live, the live camera previews of the run it shows hold their last frame (they cannot show the past). */
export function setPaneHold(paneId, run) {
    const { run: touched, held } = paneHold(paneStills, paneId, run);
    for (const b of bindings.values())
        if (b.run === touched && b.media && b.adapter !== 'simulate')
            for (const el of document.querySelectorAll(`video[data-stream="${b.writer?.paths.dir}"], audio[data-stream="${b.writer?.paths.dir}"]`))
                held ? el.pause() : void el.play().catch(() => { });
}
/** The moment that a channel's views show: the time bar's pane's moment (docs/addresses.md § time), inside the span of the binding's own run; null = live, everything. */
const shownTime = b => { const sp = spanOf(b.run.run); if (!sp || ['live', 'none'].includes(windowClock.mode()))
    return null; return windowClock.at(sp)?.t ?? null; };
export const anyBusy = () => [...bindings.values()].some(b => b.session?.busy);
/**
 * The open run of `file` (a world, or any file `{ id: its address, address, name }`) in `reality`, or a new one (a
 * session for a hand connection; a thread to converse, which may say no reality yet). A thread that says none takes the
 * reality of the first unit that joins it (RunWriter realize), before the unit joins. `simulator: false` starts a
 * simulated run that names no simulator yet: the caller then steps the file's scene and records it
 * (design-sim-recorder.js), or records none.
 */
async function runFor(file, reality, { kind = 'session', title, simulator = true } = {}) {
    let run = heldRun(file.id, reality);
    if (run)
        return run;
    run = reality ? heldRun(file.id, null) : null;
    if (run) {
        await run.realize(reality);
        runChanged(file.id);
        return run;
    }
    // A simulated run records its simulator and settings in run.json, so it can be simulated again.
    // Beside the file (else in the pane's folder): runSink; where neither can be written, the run is not recorded.
    const sink = ctx.runSink?.(file) ?? null;
    run = await RunWriter.start(sink?.source ?? null, { of: file, ...(sink ? { ofRef: sink.ofRef } : {}), ...(reality ? { reality } : {}), kind, title, replica: replicaId(), ...(reality === 'simulation' && simulator ? { simulator: { driver: SIMULATION.driver, settings: { ...SIMULATION.settings } } } : {}) });
    adopt(file.id, run);
    ctx.log(l10n('workbench.ui.run-id-started-in-name-value', 'Run {id} started in {name}{value}', { id: run.id, name: file.name, value: run.recorded ? '' : l10n('workbench.ui.not-recorded-no-folder-here-can', ' · not recorded: neither the world\'s folder nor this one can be written') }));
    return run;
}
function adopt(of, run) {
    runs.set(of, [...openOf(of), run]);
    run.onMembers(() => runChanged(of));
    forgetRuns();
    unpickRuns(of);
    runChanged(of);
}
/**
 * Start a thread: a run of this file with a conversation, before (or without) any device joining. It says no reality
 * until a unit joins it, unless `reality` is given. Old commandagi made
 * a new thread's agent its operator. In the same way, to start a thread in a physical world (the account's own act)
 * also grants the thread's agent (`threads.agent`) standing control of the world's units until the thread closes,
 * unless `threads.agentControl` is off (docs/devices.md § threads). The grant is the host's (grants.json) or, on the
 * hosted site, the account's (the platform's standing grants). Where neither is possible, the thread starts without a
 * grant and says why.
 */
export async function startThread(world, title, reality = null, { simulator = true } = {}) {
    const held = heldRun(world.id, reality);
    if (held)
        throw Error(l10n('workbench.ui.name-already-has-an-open-run', '{name} already has an open run ({id}); close it first', { name: world.name, id: held.id }));
    const run = await runFor(world, reality, { kind: 'thread', title: title || undefined, simulator });
    await run.chat();
    if (realWorld(world) && reality !== 'simulation' && setting('threads.agentControl'))
        await grantThreadAgent(world, run).catch(e => ctx?.log(l10n('workbench.ui.thread-id-its-agent-was-not', 'Thread {id}: its agent was not granted control: {message}', { id: run.id, message: e.message })));
    runChanged(world.id);
    return run;
}
/**
 * A thread about nothing yet (a guest's prompt: docs/worlds-and-runs.md § a prompt makes a file): a run with no `of`,
 * recorded in `folder` (`{ address, source }`: a folder that holds runs/). It is held under the folder's address, as a
 * file's runs are under the file's, so the pages that read open runs show it live.
 */
export async function startConversation(folder, title) {
    const run = await RunWriter.start(folder.source, { of: null, kind: 'thread', title: title || undefined, replica: replicaId() });
    await run.chat();
    adopt(folder.address, run);
    return run;
}
/**
 * Start a session run of `file` in `reality` with no unit in it yet (a physical world's simulation: "simulate"), or
 * the one open already. Its units join as their channels connect in that reality.
 */
export async function startRun(file, reality, { title } = {}) {
    return heldRun(file.id, reality) ?? runFor(file, reality, { kind: 'session', title });
}
/** The duration of a thread's grant if the thread never closes here (the page went away). Close revokes it. */
const THREAD_GRANT_HOURS = 24;
/**
 * The agent that a hosted thread's grant names: the account's default agent, resolved as old commandagi resolved a new
 * thread's agent (the scope's default, created once when there is none): `POST /default-agents/resolve`. A local
 * host names `threads.agent` (the MCP relay's agent) instead.
 */
async function hostedThreadAgent() {
    const r = await fetch('/platform/v1/default-agents/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const body = await r.json().catch(() => null);
    if (!r.ok || typeof body?.agentId !== 'string')
        throw Error(body?.error ?? l10n('workbench.ui.the-platform-did-not-name-the', 'The platform did not name the account\'s agent ({status})', { status: r.status }));
    return `agent:${body.agentId}`;
}
async function grantThreadAgent(world, run) {
    const note = l10n('workbench.ui.thread-id-its-agent-until-the', 'Thread {id}: its agent, until the thread closes', { id: run.id });
    const token = ctx.token?.(), account = hostedAccount();
    const principal = !token && account ? await hostedThreadAgent() : setting('threads.agent');
    let grant, where;
    if (token) {
        const r = await fetch('/devices/grants', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': token }, body: JSON.stringify({ principal, world: world.id, hours: THREAD_GRANT_HOURS, note, ...(run.runFile ? { thread: run.runFile.replace(/\/run\.json$/, '') } : {}) }) });
        if (!r.ok)
            throw Error(await r.text());
        grant = await r.json();
        where = 'host';
    }
    else if (account) {
        const r = await fetch('/platform/v1/accounts/me/standing-grants', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ principal, world: world.id, expiresAt: Date.now() + THREAD_GRANT_HOURS * 3600000, note }) });
        if (!r.ok)
            throw Error((await r.json().catch(() => null))?.error ?? l10n('workbench.ui.the-platform-answered-status', 'The platform answered {status}', { status: r.status }));
        grant = (await r.json()).grant;
        where = 'cloud';
    }
    else
        throw Error(l10n('workbench.ui.grants-are-kept-by-the-local', 'Grants are kept by the local commandagi host or, on the hosted site, by your account: sign in, or open commandagi through the local host'));
    threadGrants.set(run.id, { id: grant.id, principal, where });
    ctx.log(l10n('workbench.ui.grant-id-principal-may-open-arm', 'Grant {id}: {principal} may open, arm, run and send on {id2} while thread {id3} is open (you started the thread)', { id: grant.id, principal, id2: world.id, id3: run.id }));
}
async function revokeThreadGrant(runId) {
    const g = threadGrants.get(runId);
    if (!g)
        return;
    threadGrants.delete(runId);
    const r = g.where === 'host'
        ? await fetch(`/devices/grants/${encodeURIComponent(g.id)}`, { method: 'DELETE', headers: { 'x-commandagi-window': ctx.token?.() ?? '' } }).catch(e => ({ ok: false, statusText: e.message }))
        : await fetch(`/platform/v1/standing-grants/${encodeURIComponent(g.id)}`, { method: 'DELETE' }).catch(e => ({ ok: false, statusText: e.message }));
    ctx?.log(r.ok ? l10n('workbench.ui.grant-id-principal-revoked-thread-runid', 'Grant {id} ({principal}) revoked: thread {runId} closed', { id: g.id, principal: g.principal, runId }) : l10n('workbench.ui.grant-id-principal-could-not-be', 'Grant {id} ({principal}) could not be revoked ({value} {value2}); it expires on its own', { id: g.id, principal: g.principal, value: r.status ?? '', value2: r.statusText ?? '' }), !r.ok);
}
/**
 * Say something as person:<id> or agent:<id> in the open run `runId` of the file, else in its latest open run (a
 * thread starts when none is open).
 */
export async function say(world, from, text, runId = null) {
    const run = (runId ? openOf(world.id).find(r => r.id === runId) : openRun(world.id)) ?? await startThread(world);
    const r = await run.say({ from, text });
    runChanged(world.id);
    return { run: run.id, seq: r.seq, t: r.t };
}
/** A note built elsewhere (a reply to a question, a withdrawal: annotations.js) in an open run of the file. */
export async function note(world, record, runId) {
    const run = openOf(world.id).find(r => r.id === runId);
    if (!run)
        throw Error(l10n('workbench.ui.run-runid-is-not-open-here', 'Run {runId} is not open here', { runId }));
    const r = await run.note(record);
    runChanged(world.id);
    return { run: run.id, seq: r.seq, t: r.t };
}
/** The file's open run (its latest) for readers (the MCP thread_read tool): id, members now, conversation. */
export function readRun(of) {
    const run = openRun(of);
    if (!run)
        return { run: null, note: l10n('workbench.ui.no-open-run-of-this-file', 'No open run of this file') };
    const chat = run.streams.get('chat');
    return { run: run.run, recorded: run.recorded, members: membersAt(run.members), messages: chat ? messages(chat.records) : [] };
}
/**
 * Close the file's open run `runId` (without one: every open run of the file): unbind every channel in it (each unit
 * leaves), everyone leaves, write `ended`. A run is named by its id, since a thread may say no reality yet.
 */
export async function closeRun(of, runId, reason) {
    const closing = runId ? openOf(of).filter(r => r.id === runId) : openOf(of);
    const inRun = run => [...bindings.entries()].filter(([, b]) => b.run === run);
    if (closing.some(run => inRun(run).some(([, b]) => b.session?.busy)))
        throw Error(l10n('workbench.ui.a-program-is-running-stop-it', 'A program is running: stop it before closing the run'));
    for (const run of closing) {
        for (const [key] of inRun(run))
            await unbind(key, l10n('workbench.ui.run-closed', 'Run closed'));
        const left = openOf(of).filter(r => r !== run);
        left.length ? runs.set(of, left) : runs.delete(of);
        await run.close(reason ? { reason } : {});
        await revokeThreadGrant(run.id);
        forgetRuns();
        ctx?.log(l10n('workbench.ui.run-id-closed', 'Run {id} closed', { id: run.id }));
        runChanged(of);
    }
}
/**
 * Fork past run `parentId` of `world` (read from `parentRoots`, the run roots of the file it is a run of) at moment t
 * (ms): a simulated run of the same file that starts with the parent's state folded at t (core/runs.js forkSeed), with
 * `from` as its lineage (a ref from the run.json to the parent's run folder). A fork never reaches hardware, and it
 * never writes its parent. Needs a folder that can be written (runSink).
 */
export async function forkRun(world, parentId, t, parentRoots = ctx.runRoots?.(world) ?? []) {
    const held = heldRun(world.id, 'simulation');
    if (held)
        throw Error(l10n('workbench.ui.name-has-an-open-simulated-run', '{name} has an open simulated run ({id}); close it before forking', { name: world.name, id: held.id }));
    const sink = ctx.runSink?.(world);
    if (!sink)
        throw Error(l10n('workbench.ui.no-folder-here-can-be-written-fork', 'Neither the world\'s folder nor this one can be written, so a fork cannot be recorded; open a folder you can write'));
    const parent = await loadRun(parentRoots, parentId);
    const ref = refFrom(address(sink.source.id, 'runs/run/run.json'), address(parent.root.id, `runs/${parentId}`));
    const run = await RunWriter.fork(sink.source, { of: world, ofRef: sink.ofRef, replica: replicaId(), parent: { run: parent.run, ref, streams: parent.streams.filter(s => s.meta?.medium === 'records') }, t: new Date(t).toISOString(), simulator: { driver: SIMULATION.driver, settings: { ...SIMULATION.settings } } });
    adopt(world.id, run);
    ctx.log(l10n('workbench.ui.run-id-forked-from-parentid-at', 'Run {id} forked from {parentId} at {toISOString} in {name}', { id: run.id, parentId, toISOString: new Date(t).toISOString(), name: world.name }));
    return run;
}
/**
 * The calibration a unit names, as the page reads it now (docs/formats.md § a unit's calibration): what a servo-bus driver
 * applies, or why it cannot.
 */
function calibrationRead(d) {
    const c = ctx.calibrations?.()[d.calibrationAddress];
    const model = (() => { try { return robotModel(ctx.defs()[d.deviceAddress], d.deviceAddress); } catch { return null; } })();
    const wrong = !c ? [l10n('workbench.ui.calibration-not-read-yet', 'It is not read yet')] : c.error ? [c.error] : calibrationProblems(c.doc, model);
    return { wrong, applied: wrong.length ? null : appliedCalibration(c.doc, d.calibration) };
}
/**
 * A live re-zero (docs/devices.md § calibration): a servo bus held here follows the calibration file its unit names, as the
 * host does (control.mjs followCalibration, takeCalibration). Zeros, ranges or directions that changed since the last command are recorded as
 * an event of the run, then given to the driver, before the command that uses them (send and run are the command
 * boundary: the person's buttons and an agent's relay both pass it). A change that does not check keeps the zeros the
 * channel has, and a note says why once. Nothing moves when a zero changes.
 */
function followCalibration(b, d, applied) {
    const s = b.session;
    if (!applied || typeof s?.recalibrate !== 'function')
        return;
    b.calibration = applied;
    b.calibrationOf = d;
    if (b.followsCalibration)
        return;
    b.followsCalibration = true;
    const take = async () => {
        const { wrong, applied: next } = calibrationRead(b.calibrationOf);
        if (wrong.length) {
            const why = wrong.join('; ');
            if (b.calibrationWhy !== why) {
                b.calibrationWhy = why;
                // i18n-ignore: a record of the run, word for word
                b.writer.append({ src: 'operator', kind: 'note', text: `${d.uid}.${b.channel.id}: ${why}; the channel keeps the zeros it has`, by: b.actor });
            }
            return;
        }
        b.calibrationWhy = null;
        const event = calibrationEvent(b.calibration, next);
        if (!event)
            return;
        b.writer.append(event);
        // A bus the host holds takes it over its bridge before the command goes the same way.
        await s.recalibrate(next);
        b.calibration = next;
    };
    for (const verb of ['send', 'run']) {
        const f = s[verb];
        if (typeof f === 'function')
            s[verb] = async function (...args) { await take(); return f.apply(this, args); };
    }
}
/**
 * The servo bus of a unit this page holds, for a guided calibration (calibrate-modal.js; docs/devices.md § calibration):
 * the bound channel, its fresh reads, torque off and the calibration it takes after a save. A bus the page opened over
 * Web Serial and one the host holds on a named port both read through their session (`read`). Null when the page holds
 * no servo-bus channel of the unit, or its session cannot read on request.
 * → { channel, held: 'page' | 'host', ids() → { <joint>: servo id }, read() → { values, missing }, torqueOff() → safing
 * result, adopt(d, applied) }. `ids()`: the servo each joint is read from now (its calibration's `id`, else its
 * definition's), so a guided calibration can tell which servo moved (calibrate-modal.js, identify by motion).
 */
export function calibrationBus(worldId, uid) {
    const key = unitKey(worldId, uid);
    const [, b] = [...bindings].find(([bk, x]) => bk.startsWith(`${key}/`) && x.channel?.format === 'servo-bus' && x.reality === 'physical' && typeof x.session?.read === 'function') ?? [];
    if (!b)
        return null;
    return {
        channel: b.channel,
        held: b.session.id ? 'host' : 'page',
        ids: () => Object.fromEntries((b.channel.joints ?? []).map(j => [j.name, b.calibration?.ids?.[j.name] ?? j.id])),
        read: () => b.session.read(),
        /** Safing, recorded with the person's name before it is sent (safeBinding): the joints go free for the hand. */
        torqueOff: () => safeBinding(b, l10n('workbench.ui.calibrate-torque-why', 'A guided calibration: the joints move by hand'), principal()),
        /**
         * One servo's position offset, the person's confirmed act (servo-bus.js setOffset: it records the config command
         * with the old and new offset before it writes, and refuses with torque on). Absent on a bus with no offset.
         */
        ...(typeof b.session.setOffset === 'function' ? { setOffset: (id, change) => b.session.setOffset(id, change, { confirmed: true }) } : {}),
        /**
         * The calibration the unit names now (`d`: the unit as the world reads it after the save), taken at once: the run
         * records the change, then the bus takes its zeros and ranges. Nothing moves. From now on the bus follows that file.
         */
        async adopt(d, applied) {
            const event = calibrationEvent(b.calibration ?? null, applied);
            if (event)
                b.writer.append(event);
            await b.session.recalibrate?.(applied);
            if (b.followsCalibration)
                Object.assign(b, { calibration: applied, calibrationOf: d });
            else
                followCalibration(b, d, applied);
            return !!event;
        },
    };
}
/**
 * The G-code line of a unit this page holds, for a guided calibration of a G-code machine (calibrate-modal.js; docs/devices.md
 * § a guided calibration of a G-code machine). Null when the page holds no physical `gcode-chat` channel of the unit.
 * Every line it sends is a person's act under a `send` grant, recorded as a note that names them before the bytes go
 * (the line card's way), and goes through the channel's admission gate: a jog `$J=` is held to the travel, a `$<n>=`
 * settings write moves nothing and makes the place unknown. → { channel, format: 'gcode-chat', held, settings() →
 * { <n>: value } (`$$` read now), status() → { status, at, mpos, wpos, offset } (the driver's newest `?` report),
 * send(line, why) → the controller's replies, declare(why) → a declared position (no homing switches), hold() → safing result }.
 */
export function gcodeCalibrationBus(worldId, uid, world) {
    const key = unitKey(worldId, uid);
    const [, b] = [...bindings].find(([bk, x]) => bk.startsWith(`${key}/`) && x.channel?.format === 'gcode-chat' && x.reality === 'physical' && typeof x.session?.send === 'function') ?? [];
    if (!b)
        return null;
    const send = async (record, why) => {
        const by = (await granted(b.unit, b.channel, world, 'send')).principal;
        b.actor = by;
        await noteAction(b, by, l10n('workbench.ui.calibrate-send-line', '{line} on {key} ({why})', { line: record.line ?? record.verb, key: b.unit.key, why }));
        const r = await b.session.send({ kind: 'command', ...record });
        return r?.result ?? r;
    };
    return {
        channel: b.channel, format: 'gcode-chat', held: b.session.id ? 'host' : 'page',
        async settings() {
            const r = await send({ verb: 'settings' }, l10n('workbench.ui.calibrate-why-settings', 'A guided calibration reads the settings'));
            return Object.fromEntries((r?.replies ?? []).map(l => parseSetting(l)).filter(Boolean).map(x => [x.key, x.value]));
        },
        status() {
            const st = b.writer?.records.findLast(r => r.kind === 'state' && r.values && Number.isFinite(r.values.x));
            if (!st)
                return null;
            // GRBL sends WCO in some reports only: the newest one stands until the next.
            const wco = b.writer.records.findLast(r => r.kind === 'state' && r.offset)?.offset;
            const m = ['x', 'y', 'z'].map(k => st.values[k]), off = wco ? ['x', 'y', 'z'].map(k => wco[k]) : null;
            const mpos = st.frame === 'work' ? (off ? m.map((v, i) => v + off[i]) : null) : m, wpos = st.frame === 'work' ? m : off ? m.map((v, i) => v - off[i]) : null;
            return { status: st.status, at: st.t ?? null, mpos, wpos, offset: off };
        },
        send: (line, why) => send({ line }, why).then(r => r?.replies ?? []),
        /** A person's statement, recorded first: the head is where the controller reports it (no homing switches). */
        declare: why => send({ verb: 'declare-position' }, why),
        /** Whether a send was refused for want of a standing grant on this channel (the modal offers one). */
        needsGrant: () => offers.has(`${b.unit.key}/${b.channel.id}`),
        /** A standing grant for this page's person on this channel, for `hours`: the person's own click in the modal. */
        grant: hours => makeGrant(b.unit, b.channel, world, { principal: principal(), world: world.id, units: [b.unit.uid], channels: [b.channel.id], hours }),
        /** Feed hold, safing: always allowed, recorded with the person's name before it is sent. */
        hold: () => safeBinding(b, l10n('workbench.ui.calibrate-hold-why', 'Stopped during a guided calibration'), principal()),
    };
}
/** A program the channel does not admit is refused before it starts: nothing was sent, so its state is not unknown. */
function admitProgram(b, program) {
    const no = programAdmission(b.channel, program, b.reaches?.get(b.channel?.id));
    if (!no)
        return;
    // i18n-ignore: a record of the run, word for word
    b.writer?.append({ src: 'operator', kind: 'note', text: no.text, by: b.actor });
    throw Object.assign(Error(no.text), { status: no.status });
}
/**
 * Connect one channel, in the world's open run of `reality` ('physical': its real hardware; 'simulation': the
 * simulator), with the driver that bindingFor allows. The caller supplies the explicit click and the reality the person
 * picked: there is no default.
 */
async function bind(d, channel, world, reality, config = {}) {
    if (reality !== 'physical' && reality !== 'simulation')
        throw Error(l10n('workbench.ui.id-say-real-hardware-or-simulation', '{id}: say real hardware or simulation', { id: channel.id }));
    if (sessionKindOf(channel).id === 'terminal')
        throw Error(l10n('workbench.ui.terminal-not-bound', '{id}: a terminal is a session the host holds: open one with new terminal', { id: channel.id }));
    const { adapter, driver } = bindingFor(channel, reality, d);
    if (!adapter)
        throw Error(l10n('workbench.ui.id-no-driver-may-bind-this', '{id}: no driver may bind this channel', { id: channel.id }));
    const key = `${d.key}/${channel.id}`;
    if (bindings.has(key))
        return;
    // The unit's calibration (docs/formats.md § a unit's calibration): a servo bus applies its zeros, and its stream
    // says which calibration made each angle. One the unit names that does not read refuses the binding.
    let calibrated = null;
    if (d.calibrationAddress && channel.format === 'servo-bus') {
        const read = calibrationRead(d);
        if (read.wrong.length)
            throw Error(l10n('workbench.ui.unit-calibration-refused', '{unit}: its calibration {ref} cannot be applied: {why}', { unit: d.uid, ref: d.calibration, why: read.wrong.join('; ') }));
        calibrated = read.applied;
    }
    // A kernel on this computer starts in the folder of the pane it is opened from, unless its channel says.
    if (adapter === 'python-kernel' && config.cwd === undefined && ctx.cwd?.())
        config = { ...config, cwd: ctx.cwd() };
    if (heldByHost(channel))
        return connectSession({ d, channel, world, reality, config, adapter, driver, key });
    const held = openOf(world.id), run = await runFor(world, reality);
    if (!held.includes(run) || unjoined.has(run))
        unjoined.set(run, (unjoined.get(run) ?? 0) + 1);
    try {
        await connectIn(run, { d, channel, world, reality, config, adapter, driver, key, calibrated });
        unjoined.delete(run);
    }
    catch (e) {
        await endUnjoined(world, run, d, channel, connectFailed(e));
        throw e;
    }
}
const connectFailed = e => l10n('workbench.ui.connect-failed-message', 'Connect failed: {message}', { message: e.message }).slice(0, 300);
/**
 * A desktop, a browser and a kernel are sessions the host holds (docs/devices.md § device, session, connection), as a
 * terminal is: this page's binding of one is a connection to it. The host records its stream (every action with its
 * principal, before it is sent); the page shows what the connection hears and acts through the session's routes.
 * Disconnect, and the page going away, let go: the session runs on, and a later connect (here, another page, an agent)
 * reaches the same one. Only an end ends it.
 */
const heldByHost = channel => { const kind = sessionKindOf(channel); return kind.letGo === 'keep' && !kind.many; };
async function sessionCall(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '', ...(ctx.folderHeader?.() ?? {}) }, body: JSON.stringify(body ?? {}) });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok)
        throw Object.assign(Error(answer.error ?? r.statusText), { status: r.status });
    return answer;
}
async function connectSession({ d, channel, world, reality, config, adapter, driver, key }) {
    // The host opens a physical session under the person's grant (`open`), as for an agent: without one, the channel
    // offers to make it.
    if (reality === 'physical')
        await granted(d, channel, world, 'open');
    const opened = await sessionCall('/sessions', { world: world.id, unit: d.uid, channel: channel.id, reality, config });
    const id = opened.session, at = op => `/sessions/${encodeURIComponent(id)}/${op}`, abort = new AbortController();
    const r = await fetch(at('connect'), { headers: { 'x-commandagi-window': ctx.token?.() ?? '' }, signal: abort.signal });
    if (!r.ok)
        throw Error((await r.json().catch(() => null))?.error ?? r.statusText);
    // What the connection heard of the session's stream: the records the cards read (the host's file has all of them).
    const heard = new Set();
    const writer = { records: [], stream: opened.stream, subscribe(fn) { heard.add(fn); return () => heard.delete(fn); } };
    const told = () => { for (const fn of heard)
        try {
            fn();
        }
        catch { /* a card's own failure */ } };
    const session = { id, status: opened.status, armed: opened.armed, busy: false, send: record => sessionCall(at('send'), { record }), stop: () => sessionCall(at('stop')), end: () => sessionCall(at('end')), close: async () => abort.abort() };
    const b = { adapter, driver, channel, unit: d, reality, run: null, writer, session, hostSession: id, status: opened.status, log: [] };
    b.actor = b.opener = principal();
    bindings.set(key, b);
    const take = e => {
        if (e.type === 'attached') {
            writer.records.push(...(e.recent ?? []));
            Object.assign(session, { status: e.status, armed: e.armed ?? null });
        }
        else if (e.type === 'record') {
            writer.records.push(e.record);
            if (writer.records.length > 2000)
                writer.records.splice(0, writer.records.length - 2000);
        }
        else if (e.type === 'status')
            Object.assign(session, { status: e.status, busy: !!e.busy, ...('armed' in e ? { armed: e.armed } : {}) });
        else if (e.type === 'log') {
            b.log.push(e.line);
            if (b.log.length > 1000)
                b.log.shift();
        }
        else if (e.type === 'frame' && typeof e.data === 'string') {
            if (!b.frames) {
                b.frames = frameSink();
                void b.frames.draw(e).then(() => ctx.render());
            }
            else
                void b.frames.draw(e);
            return;
        }
        else if (e.type === 'session' && e.state === 'ended')
            b.log.push(l10n('workbench.ui.session-ended-why', 'The session ended: {why}', { why: e.why ?? '' }));
        b.status = session.status;
        told();
        ctx.render?.();
    };
    void readEvents(r, take).catch(e => { if (!abort.signal.aborted)
        b.log.push(`! ${e.message}`); }).finally(() => {
        if (bindings.get(key) === b) {
            bindings.delete(key);
            ctx.render?.();
        }
    });
}
/**
 * One connect failed. A run it started ends with the reason unless another connect is under way in it or a conversation
 * began there. A channel with no stream of its own yet (a camera) joined nothing, so its attempt is written here: the
 * reason needs a member's leaving to go in (members.jsonl).
 */
async function endUnjoined(world, run, d, channel, reason) {
    if (!unjoined.has(run))
        return;
    const others = unjoined.get(run) - 1;
    if (others) {
        unjoined.set(run, others);
        return;
    }
    unjoined.delete(run);
    if (run.streams.has('chat'))
        return;
    try {
        if (!run.members.length) {
            const unit = { uid: d.uid, device: d.device, channel: channel.id };
            run.join(unit);
            run.leave({ ...unit, reason });
        }
        await closeRun(world.id, run.id, reason);
    }
    catch (e) {
        ctx?.log(l10n('workbench.ui.run-id-not-closed-message', 'Run {id} could not be closed: {message}', { id: run.id, message: e.message }), true);
    }
}
/** The channel's stream and session, in `run`. A failure closes what it opened and throws. */
async function connectIn(run, { d, channel, world, reality, config, adapter, driver, key, calibrated }) {
    // A records channel writes records.jsonl; a media channel writes one video/audio file, opened when the format is known.
    // A channel its device seals keeps the device's own lines and frames as sent (its frames: video.mjpeg).
    const media = channel.medium === 'video' || channel.medium === 'audio', sealed = channel.seals === 'device';
    // A channel a device pushes clips on (a camera's microphone): its one file keeps the clips whole, in this one
    // container, and the `-at` stream beside it says where each is and when it arrived (docs/formats.md § audio clips).
    const clips = channel.medium === 'audio' && !sealed;
    const b = { adapter, driver, channel, unit: d, reality, run, writer: media && !sealed && !clips ? null : await run.open(d, channel, sealed ? { sealedBy: 'device', ...(channel.medium === 'video' ? { format: 'mjpeg' } : {}) } : clips ? { format: PUSHED_CLIP_FORMAT } : {}), status: 'connecting', log: [], clipWrites: Promise.resolve(), timing: null };
    // Step 0: a simulated channel starts from the state that its stream already holds (a fork point, or an earlier span
    // of this run), else from the definition's rest pose. It writes that state as its first record, so replay needs no other source.
    let start = null;
    if (adapter === 'simulate' && b.writer) {
        if (!b.writer.records.some(r => r.kind === 'state')) {
            const rest = restState(channel);
            if (rest)
                b.writer.append(rest);
        }
        const st = stateAt(b.writer.records, new Date().toISOString());
        start = st.at ? { status: st.status, values: st.values } : null;
    }
    // Every command and note carries the principal whose action it was: the person here, or an agent through relayAction.
    // What a simulator says of itself (src sim: an assumed rate) is not theirs.
    b.actor = b.opener = principal();
    // What this binding's session has told its machine (admission.js lineReach): a page driver's gate holds it.
    const reaches = b.reaches = new Map();
    const onRecord = r => { reaches.get(channel.id)?.heard(r); if (r?.kind === 'state')
        b.heard = { record: r, at: performance.now() }; b.writer.append(!r.by && r.src !== 'sim' && (r.kind === 'command' || r.kind === 'note') ? { ...r, by: b.actor } : r); };
    const onLog = line => { b.log.push(line); if (b.log.length > 1000)
        b.log.shift(); };
    b.writer?.onError(e => onLog(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: e.message })));
    // A raw channel's output (a terminal's): data.bin plus its timing record, drawn into the terminal as it arrives.
    const onBytes = bytes => {
        try {
            void b.writer.appendOutput(bytes).catch(e => onLog(l10n('workbench.ui.output-not-recorded-message', '! output not recorded: {message}', { message: e.message })));
        }
        catch (e) {
            onLog(l10n('workbench.ui.output-not-recorded-message', '! output not recorded: {message}', { message: e.message }));
        }
        b.output ??= [];
        b.output.push(bytes);
        let kept = b.output.reduce((n, x) => n + x.length, 0);
        while (kept > OUTPUT_KEEP && b.output.length > 1)
            kept -= b.output.shift().length;
    };
    // A records channel shows the frames that a host driver yields (a tab's screenshots and screencast). The page also
    // keeps a screenshot (a still) as the run's evidence (runs/<run>/evidence/<uid>.<channel>-<time>.jpg) and records it
    // as such. Moving frames (a screencast) are recorded as their own video stream beside the records channel,
    // `<channel>-video` (streams.js framesChannelOf), from the canvas that they are drawn into. When threads.recordMedia
    // is off, they are only shown.
    const onFrame = f => { if (f.still && typeof f.data === 'string' && channel.medium === 'records' && b.writer) {
        const { name, record } = screenshotEvidence({ uid: d.uid, channel: channel.id, t: f.t ?? new Date().toISOString(), format: f.format, width: f.width, height: f.height });
        void b.writer.evidence(name, Uint8Array.from(atob(f.data), ch => ch.charCodeAt(0)), record).catch(e => onLog(l10n('workbench.ui.screenshot-not-kept-message', '! screenshot not kept: {message}', { message: e.message })));
    } if (!b.frames) {
        b.frames = frameSink();
        void b.frames.draw(f).then(() => ctx.render());
    }
    else
        void b.frames.draw(f);
    if (!f.still && channel.medium === 'records' && !b.frameRecording && run.recorded && setting('threads.recordMedia'))
        b.frameRecording = recordMedia(b.frames.stream(), run, d, framesChannelOf(channel)).catch(e => { onLog(l10n('workbench.ui.frames-not-recorded-message', '! frames not recorded: {message}', { message: e.message })); return null; }); };
    // What a device sealed: the host kept each group only when it extends this stream as it stands (`stands`). A lost
    // link is its unit leaving the run (members.jsonl), never a line of the host's in the device's stream.
    const onLines = lines => { try {
        b.writer.appendLines(lines);
    }
    catch (e) {
        onLog(l10n('workbench.ui.device-lines-not-kept-message', '! device lines not kept: {message}', { message: e.message }));
    } };
    const onMedia = (bytes, t) => { try {
        if (clips) {
            // A clip the device posted: kept whole in the channel's one file, and where it is and when it arrived in the
            // `-at` stream beside it. Writes are chained, so an offset is the file's own.
            b.clipWrites = b.clipWrites.then(async () => {
                const offset = b.writer.mediaSize;
                await b.writer.appendMedia(bytes);
                (b.timing ??= await run.open(d, timingChannelOf(channel))).append({ src: 'device', kind: 'event', t: t ?? new Date().toISOString(), data: { offset, length: bytes.length } });
            }).catch(e => onLog(l10n('workbench.ui.clip-not-kept-message', '! clip not kept: {message}', { message: e.message })));
            return;
        }
        void b.writer.appendMedia(bytes).catch(e => onLog(l10n('workbench.ui.device-frames-not-kept-message', '! device frames not kept: {message}', { message: e.message })));
    }
    catch (e) {
        onLog(l10n('workbench.ui.device-frames-not-kept-message', '! device frames not kept: {message}', { message: e.message }));
    } };
    const onLink = state => { if (state === 'lost') {
        reaches.get(channel.id)?.lose();
        b.heard = { record: { kind: 'state', status: 'unknown' }, at: performance.now() };
        b.writer.linkLost();
        ctx.render?.();
    } else
        void b.writer.linkBack().catch(e => onLog(e.message)); };
    // A drawing put on a computer's screen as code is kept as its .draw.tsx in the run (code is its source of truth).
    const onDrawing = ({ code, frame, t }) => { if (typeof code !== 'string' || !b.writer)
        return; const { name, record } = drawingEvidence({ uid: d.uid, channel: channel.id, t: t ?? new Date().toISOString(), frame }); void b.writer.evidence(name, new TextEncoder().encode(code), record).catch(e => onLog(l10n('workbench.ui.drawing-not-kept-message', '! drawing not kept: {message}', { message: e.message }))); };
    try {
        // A serial bus on a port the person named is held by the local host (its Node serial port, same driver code),
        // for a browser whose Web Serial cannot read the adapter; with no port named the browser asks for one.
        const onHost = DRIVERS.find(x => x.id === adapter)?.runs === 'host' || (channel.transport === 'serial' && typeof config.path === 'string' && !!config.path.trim());
        const mod = onHost ? await hostBridge() : await driverModule(adapter);
        b.session = await mod.open({ driver: adapter, channel, unit: calibrated ? { ...d, calibration: calibrated } : d, config, onRecord, onLog, onFrame, onBytes, onLink, onDrawing, ...(sealed ? { stands: await b.writer.stands(), onLines, onMedia } : clips ? { onMedia } : {}), start, settings: run.run.simulator?.settings ?? {}, services: { cameras: ctx.cameras, token: ctx.token?.(), buses } });
        b.status = b.session.status;
        // A driver in the local host is gated there (devices.mjs open); the rest run here, whoever presses or relays.
        if (!onHost)
            gatedSession(b.session, channel, { reaches, unit: d.key, interlocks: d.interlocks ?? [], stateOf: pageStateOf, note: (text, rule = {}) => b.writer?.append({ src: 'operator', kind: 'note', text, ...rule, by: b.actor }), unchecked: (text, unchecked) => b.writer?.append({ src: 'operator', kind: 'state', status: 'unknown', text, unchecked }) });
        followCalibration(b, d, calibrated);
        if (b.session.media && sealed) {
            // The frames drawn here are only the live view: the stream keeps the device's own bytes.
            b.media = b.session.media;
            b.status = run.recorded ? l10n('workbench.ui.live-keeping-what-the-device-sealed', 'Live · keeping what the device sealed') : l10n('workbench.ui.live-not-recorded', 'Live · not recorded');
        }
        else if (b.session.media) {
            b.media = b.session.media;
            // A stop of the share from the browser's own bar also ends the stream here.
            for (const t of b.media.getTracks())
                t.addEventListener('ended', () => { void unbind(key).then(() => ctx.render()); });
            // Recorded by default, as in old commandagi's threads (threads.recordMedia). When off, it is only shown live.
            if (setting('threads.recordMedia')) {
                const rec = await recordMedia(b.media, run, d, channel);
                b.writer = rec.writer;
                b.stopRecording = rec.stop;
                b.status = run.recorded ? 'live · recording' : l10n('workbench.ui.live-not-recorded', 'Live · not recorded');
            }
            else
                b.status = l10n('workbench.ui.live-not-recorded-threads-recordmedia-is', 'Live · not recorded (threads.recordMedia is off)');
        }
        bindings.set(key, b);
        await bindPort(b, d, channel, config, onLog);
        runChanged(world.id);
    }
    catch (e) {
        await b.session?.close?.().catch(() => { });
        await b.writer?.close({ reason: connectFailed(e) });
        throw e;
    }
}
/**
 * The person's connect of a physical port this page holds: the host cannot see that port, so the page says what it is,
 * and agents' opens through this page are compared with it (docs/devices.md § standing grants). A host driver's session
 * has no `identity`: the host read that device itself.
 */
async function bindPort(b, d, channel, config, onLog) {
    const identity = b.reality === 'physical' ? b.session.identity?.() : null, token = ctx.token?.();
    if (!identity || !token)
        return;
    const r = await fetch('/devices/bind', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': token }, body: JSON.stringify({ unit: { key: d.key }, channel: channel.id, config, identity }) }).catch(e => ({ ok: false, statusText: e.message }));
    if (!r.ok)
        onLog(l10n('workbench.ui.the-device-s-identity-is-not-bound-message', '! the device\'s identity is not bound: {message}', { message: r.statusText }));
}
/**
 * Unbind one channel: a physical channel is safed first (safeBinding), its stream ends state unknown, and its unit
 * leaves the run by that channel. The run stays open (an empty run can be joined again) until it closes: by the
 * person, or when the page goes away.
 */
async function unbind(key, reason = 'disconnected') {
    const b = bindings.get(key);
    if (!b)
        return;
    bindings.delete(key);
    // A session the host holds: this page lets go of its connection, and the session runs on.
    if (b.hostSession)
        return void await b.session.close();
    clearInterval(b.watching);
    // Before the abort: an aborted program marks its stream unknown, and the note must come first.
    if (b.reality === 'physical')
        await safeBinding(b, reason);
    b.abort?.abort();
    await b.stopRecording?.();
    // The frames' own video stream (a screencast beside a records channel) ends with the channel.
    const frames = await b.frameRecording;
    if (frames) {
        await frames.stop();
        await frames.writer.close({ reason });
    }
    await b.session?.close?.();
    await b.clipWrites;
    endUnknown(b, reason);
    await b.writer?.close({ reason });
    await b.timing?.close({ reason });
    runChanged(bindingOf(key).world);
}
const arrow = { in: '→', out: '←', duplex: '⇄' };
/** Readable chat lines from records: > sent, < said, = state. */
const chatLine = r => r.kind === 'command' ? `> ${r.line ?? [r.verb, r.file, r.target, r.value].filter(x => x !== undefined).join(' ')}` : r.kind === 'state' ? `= ${r.status}${r.values ? ' ' + Object.entries(r.values).map(([k, v]) => `${k}${v}`).join(' ') : ''}` : r.kind === 'reply' ? `< ${r.text}` : `· ${r.kind} ${r.text ?? ''}`;
/**
 * The grant that lets this page's person do `verb` on a unit's channel now, or null with the reason (and the channel
 * shows an offer to make one). Simulation worlds need none. Without the local host, there are no grants to read.
 */
async function grantFor(d, c, world, verb) {
    // A simulated binding (a design's, or a world's simulation) needs none; an unbound channel of a
    // physical world is asked about as its hardware (a kernel's cell, a terminal's first key).
    if ((bindings.get(`${d.key}/${c.id}`)?.reality ?? (simulatedOnly(world) ? 'simulation' : 'physical')) === 'simulation')
        return { grant: null, principal: principal(), simulation: true };
    const token = ctx.token?.();
    // Hosted and signed in: the person acts as their account on the units that this page drives (a person who manages
    // the account needs no grant, as the platform's authorizeActuation rules). Signed out, nobody is accountable.
    if (!token && hostedAccount())
        return { grant: null, principal: principal(), account: true };
    if (!token && ctx.account?.())
        throw Error(l10n('workbench.ui.arming-or-running-a-physical-unit', 'Arming or running a physical unit is done as an account: log in or create one (the left dock), then try again'));
    if (!token)
        throw Error(l10n('workbench.ui.arming-or-running-a-physical-unit-2', 'Arming or running a physical unit takes a standing grant, which the local commandagi host keeps (~/.commandagi/grants.json); open commandagi through the local host (commandagi daemon start, or the desktop app)'));
    const q = new URLSearchParams({ world: world.id, unit: d.uid, channel: c.id, verb });
    const r = await fetch(`/devices/grants?${q}`, { headers: { 'x-commandagi-window': token } });
    if (!r.ok)
        throw Error(await r.text());
    const answer = await r.json();
    pagePrincipal = answer.principal;
    return answer;
}
/** Check the grant. Without one, offer to make it (render shows the offer) and say why nothing was sent. */
async function granted(d, c, world, verb) {
    const key = `${d.key}/${c.id}`, a = await grantFor(d, c, world, verb);
    if (a.simulation || a.grant || a.account) {
        offers.delete(key);
        return a;
    }
    offers.set(key, verb);
    ctx.render();
    throw Error(l10n('workbench.ui.value-nothing-was-sent', '{value}. nothing was sent.', { value: a.reason ?? `${a.principal} holds no grant to ${verb} ${d.key}` }));
}
/** Recorded before it is sent: a note that names the principal and its next action, flushed to the run's file. */
async function noteAction(b, by, text, extra = {}) {
    // The host records a session it holds: each action is in its stream with its principal before it is sent.
    if (b.hostSession)
        return;
    b.writer.append({ src: 'operator', kind: 'note', text: `${by}: ${text}`, by, ...extra });
    await b.writer.flush?.();
}
/**
 * Move a held channel's recording into `run`: its stream opens there first (its unit joins), then its stream in the run
 * it was in ends with `reason` (its unit leaves). The driver's records go to `b.writer`, so nothing it says falls between.
 */
async function moveBinding(b, run, reason) {
    const was = b.writer;
    const writer = await run.open(b.unit, b.channel);
    writer.onError(e => b.log.push(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: e.message })));
    b.writer = writer;
    b.run = run;
    await was.close({ reason });
    return writer;
}
/** A unit's join or leave in a run the local host is home of: the home writes it in members.jsonl (control.mjs pageMember). */
async function homeCall(run, world, r, event) {
    const res = await fetch('/devices/run-member', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx?.token?.() ?? '' }, body: JSON.stringify({ world, unit: r.uid, channel: r.channel, run, event, ...(r.reason ? { reason: r.reason } : {}) }) });
    if (!res.ok) // i18n-ignore: a stream's error, read in the devices log and by agents
        throw Error(`the run's home did not record ${r.uid}.${r.channel}'s ${event}: ${(await res.text()).slice(0, 300)}`);
}
/**
 * Join the run the local host is home of (an agent's thread of this world, `run` its address, `json` its run.json,
 * `root` the folder that holds its runs/): this page records the channel there, in its own strand, and the host writes
 * every line of members.jsonl. A page that cannot write that folder does not join, and the host refuses the agent's open.
 */
async function joinRun(b, by, { run: address, root, json } = {}) {
    if (b.run instanceof MemberWriter && b.run.address === address)
        return { joined: true, stream: b.writer.paths.dir };
    if (b.media || b.writer?.sealedBy === 'device' || !b.writer?.paths?.records) // i18n-ignore: read by the host and its agents
        return { joined: false, refused: `${b.unit.uid}.${b.channel.id} is not a records channel this page records alone` };
    const world = b.run.of, sink = ctx?.runSink?.(world)?.source ?? null;
    if (!sink?.write || sink.id !== root) // i18n-ignore: read by the host and its agents
        return { joined: false, refused: `this page writes its runs of ${world?.address ?? 'the world'} in ${sink?.id ?? 'no folder'}, not in ${root}, which holds ${address}` };
    let member = memberRuns.get(address);
    if (!member || member.closed) {
        member = new MemberWriter(sink, { of: world, run: json, replica: replicaId(), home: (event, r) => homeCall(address, world.id, r, event) });
        member.address = address;
        memberRuns.set(address, member);
    }
    // i18n-ignore: a record of the run, word for word
    const writer = await moveBinding(b, member, `records in ${address} from now on`);
    // i18n-ignore: a record of the run, word for word
    await noteAction(b, by, `records ${b.unit.uid}.${b.channel.id} in this run; this page holds the channel, and the local host is the run's home`);
    runChanged(world.id);
    return { joined: true, stream: writer.paths.dir };
}
/** The host's run closes (or the host stops): the channel stays connected and goes back to this page's own run. */
async function partRun(b, reason) {
    const world = b.run.of, from = b.run.address;
    // i18n-ignore: a record of the run, word for word
    await moveBinding(b, await runFor(world, b.reality), reason || `${from} closed`);
    if (![...bindings.values()].some(x => x.run === memberRuns.get(from))) {
        await memberRuns.get(from)?.close();
        memberRuns.delete(from);
    }
    runChanged(world.id);
    return { parted: true };
}
/** A standing grant, made by the person's own click (the host writes grants.json and refuses an agent key) → the grant. */
async function makeGrant(d, c, world, body) {
    const key = `${d.key}/${c.id}`;
    const r = await fetch('/devices/grants', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '' }, body: JSON.stringify(body) });
    if (!r.ok)
        throw Error(await r.text());
    const g = await r.json();
    offers.delete(key);
    // The verbs this person may send are asked of the host again (verbControls).
    for (const [k, held] of bindings)
        if (k.startsWith(d.key + '/'))
            delete held.maySend;
    if (g.credential)
        issued.set(key, { principal: g.principal, credential: g.credential });
    ctx.log(l10n('workbench.ui.grant-made-open-arm-run-send', 'Grant {id}: {principal} may open, arm, run and send on {on} (made by {by}){until, select, yes { until {expires}} other {}}', { id: g.id, principal: g.principal, on: `${world.id}/${d.uid}${g.channels ? '.' + g.channels.join(',') : ''}`, by: g.grantedBy, until: g.expires ? 'yes' : 'no', expires: g.expires }));
    ctx.toast(l10n('workbench.ui.granted-id-to-principal', 'Granted {id} to {principal}', { id: g.id, principal: g.principal }));
    return g;
}
/**
 * The offer to make a standing grant where one was missing: for this page's person (or a named agent), on this unit
 * (one channel or all), for a time. To make it is the owner's explicit act; the local host writes grants.json.
 */
function grantCard(d, c, world) {
    const { render, act } = ctx, key = `${d.key}/${c.id}`, verb = offers.get(key);
    const who = h('input', { type: 'text', value: principal(), 'aria-label': l10n('workbench.ui.principal-person-name-or-agent-name', 'Principal (person:<name> or agent:<name>)'), spellcheck: false });
    const scope = h('select', { 'aria-label': l10n('workbench.ui.what-the-grant-covers', 'What the grant covers') }, h('option', { value: 'channel' }, l10n('workbench.ui.only-id', 'Only {id}', { id: c.id })), h('option', { value: 'unit' }, l10n('workbench.ui.every-channel-of-uid', 'Every channel of {uid}', { uid: d.uid })));
    const span = h('select', { 'aria-label': l10n('workbench.ui.how-long', 'How long') }, ...[['1', '1 hour'], ['8', '8 hours'], ['24', '24 hours'], ['168', '7 days'], ['', l10n('workbench.ui.until-revoked', 'Until revoked')]].map(([v, l]) => h('option', { value: v, selected: v === '8' }, l)));
    const make = act(async () => {
        await makeGrant(d, c, world, { principal: who.value.trim(), world: world.id, units: [d.uid], ...(scope.value === 'channel' ? { channels: [c.id] } : {}), ...(span.value ? { hours: Number(span.value) } : {}) });
        render();
    });
    return h('div', { class: 'card' }, h('h3', {}, l10n('workbench.ui.no-grant-to-verb-key-id', 'No grant to {verb} {key}.{id}', { verb, key: d.key, id: c.id })),
        notice(l10n('workbench.ui.name-is-physical-arming-and-running', '{name} is physical: arming and running take a standing grant, not a typed confirmation. A principal holding one arms, runs and sends at once, with no prompt — a person here, or an agent over MCP. Every action is still recorded with its principal before it is sent; stop is always allowed. Revoke with commandagi grant revoke <id>.', { name: world.name }), 'warn'),
        h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.principal', 'Principal')), who),
        h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.covers', 'Covers')), scope),
        h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.for', 'For')), span),
        h('div', { class: 'toolbar' }, button(l10n('workbench.ui.make-grant', 'Make grant'), make, { class: 'primary', title: l10n('workbench.ui.your-explicit-act-as-the-owner', 'Your explicit act as the owner of this computer: writes ~/.commandagi/grants.json') }), button(l10n('workbench.ui.cancel', 'Cancel'), () => { offers.delete(key); render(); })));
}
/** The credential that the host issued with a grant, shown once. The agent proves its identity with it (docs/devices.md § credentials). */
function credentialCard(key) {
    const { principal, credential } = issued.get(key);
    const field = h('input', { type: 'text', value: credential, readonly: true, 'aria-label': l10n('workbench.ui.credential-for-principal', 'Credential for {principal}', { principal }), spellcheck: false });
    return h('div', { class: 'card' }, h('h3', {}, l10n('workbench.ui.credential-for-principal', 'Credential for {principal}', { principal })),
        notice(l10n('workbench.ui.shown-once-the-host-keeps-only', 'Shown once: the host keeps only its hash. Give it to the agent as COMMANDAGI_CREDENTIAL (`commandagi mcp` sends it); a new one replaces it with commandagi grant token --principal {principal}.', { principal }), 'warn'),
        h('div', { class: 'field' }, field),
        h('div', { class: 'toolbar' }, button(l10n('workbench.ui.copy', 'Copy'), () => { void navigator.clipboard?.writeText(credential); ctx.toast(l10n('workbench.ui.copied', 'Copied')); }), button(l10n('workbench.ui.done', 'Done'), () => { issued.delete(key); ctx.render(); })));
}
/** Whether a stream is open on this page for one channel (world, unit, channel). */
/** How long ago, in words ("12 s ago"). */
export function ageWords(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? l10n('workbench.ui.age-seconds', '{n} s ago', { n: s }) : s < 3600 ? l10n('workbench.ui.age-minutes', '{n} min ago', { n: Math.floor(s / 60) }) : s < 86400 ? l10n('workbench.ui.age-hours', '{n} h ago', { n: Math.floor(s / 3600) }) : l10n('workbench.ui.age-days', '{n} d ago', { n: Math.floor(s / 86400) });
}
/**
 * The one line that says what a bound channel's stream last reported, and how long ago (docs/devices.md § last
 * reported state). Only a state record reports state: a command or an ack never stands for it. A lost link, an
 * interrupted stream or a report of `unknown` reads "state unknown". Null for a channel with no records to fold.
 */
export function channelStateLine(world, uid, channelId, now = Date.now()) {
    const b = bindings.get(`${unitKey(world, uid)}/${channelId}`);
    if (!b?.writer || b.media || b.adapter === 'pty-shell' || b.adapter === 'python-kernel')
        return null;
    const r = lastReported(b.writer.records, { open: !b.writer.lost && !b.interrupted, spans: b.writer.meta?.spans ?? null });
    const age = r.at ? ageWords(now - Date.parse(r.at)) : null;
    if (r.known)
        return l10n('workbench.ui.reported-state', 'Last reported: {status} · {age}', { status: r.status, age });
    return age ? l10n('workbench.ui.state-unknown-last-report', 'State unknown · last report {age}', { age }) : l10n('workbench.ui.state-unknown-no-report', 'State unknown · nothing reported yet');
}
export const channelLive = (world, uid, channel) => bindings.has(`${unitKey(world, uid)}/${channel}`);
/**
 * Connect one channel (the connect modal's last step) in `reality` ('physical' | 'simulation', the person's pick):
 * `config` is its driver's settings, kept in memory only.
 */
export const connectChannel = (d, c, world, reality, config = {}) => bind(d, c, world, reality, config);
/** The realities a unit's channel may connect in: a world's, its hardware or its simulation; a design's, the simulator. */
export const realitiesOf = world => realWorld(world) ? ['physical', 'simulation'] : ['simulation'];
export const disconnectChannel = (d, c) => unbind(`${d.key}/${c.id}`);
/**
 * Whether this page walks the channel's checklist on its own: a driver with no connection settings to type (a Web
 * Bluetooth relay, a camera, a microphone, a Web Serial port). A driver that asks for an address, a port or a key is the
 * bench runner's (`pnpm workbench:commission`), which reads them as `--config` and the environment.
 */
export const commissionableHere = (d, c) => {
    const adapter = d && c ? bindingFor(c, 'physical', d).adapter : null;
    const row = adapter ? DRIVERS.find(x => x.id === adapter) : null;
    return !!row && !row.config?.length && !!familyOf(adapter);
};
/**
 * The grants a channel's walk asks the host for before it opens anything: the verbs the driver's session takes. A
 * read-only driver's session sends nothing, arms nothing and runs nothing, so its checklist asks for no authority
 * nobody can use.
 */
export const commissionGrants = driverId => DRIVERS.find(x => x.id === driverId)?.readOnly ? [] : ['send', 'arm', 'run'];
/**
 * Walk a channel's commissioning checklist here, in the page (commission-page.js): the drivers the bench runner cannot
 * open (Web Bluetooth, a camera, a microphone, screen capture) have their session only in a browser. The walk asks the
 * host for the grants its session takes (send, arm, run; none for a read-only driver) before it opens anything, moves
 * nothing until the person at the machine confirms, records a session run of the world beside it, and writes the report
 * there. The driver's `verified` moves only when a person reads the report and changes it.
 */
export async function commissionChannel(d, c, world, { level = 'bench', config = {}, options = {}, machine = {}, only = null } = {}) {
    if (!realWorld(world))
        throw Error(l10n('workbench.ui.commissioning-is-for-the-real-hardware', 'Commissioning is for a world of real hardware: {name} is a plan', { name: world?.name ?? 'this world' }));
    if (channelLive(world.id, d.uid, c.id))
        throw Error(l10n('workbench.ui.disconnect-id-before-commissioning-it', 'Disconnect {id} first: commissioning opens its own session, and one port takes one session', { id: `${d.uid}.${c.id}` }));
    const { adapter } = bindingFor(c, 'physical', d);
    if (!adapter)
        throw Error(l10n('workbench.ui.id-no-driver-may-bind-this', '{id}: no driver may bind this channel', { id: c.id }));
    const family = familyOf(adapter), row = DRIVERS.find(x => x.id === adapter);
    if (!family)
        throw Error(l10n('workbench.ui.driver-has-no-commissioning-checklist', '{driver} has no commissioning checklist', { driver: adapter }));
    if (row?.config?.length)
        throw Error(l10n('workbench.ui.driver-takes-connection-settings-runner', '{driver} takes connection settings ({keys}): run its checklist with the bench runner (pnpm workbench:commission)', { driver: adapter, keys: row.config.map(f => f.key).join(', ') }));
    // The walk arms, sends and runs: the host's standing grants must cover what the session takes before anything opens.
    for (const verb of commissionGrants(adapter))
        await granted(d, c, world, verb);
    const sink = ctx.runSink?.(world);
    if (!sink?.source?.write)
        throw Error(l10n('workbench.ui.no-folder-here-can-be-written-report', 'Neither the world\'s folder nor this one can be written, so the report cannot be kept: open a folder you can write'));
    const ui = commissionIo({
        title: l10n('workbench.ui.commission-driver-unit', 'Commission {driver} · {unit}', { driver: adapter, unit: `${d.uid}.${c.id}` }),
        subhead: `${family.label} · ${world.name}`,
        danger: family.danger
    });
    const by = principal();
    try {
        const result = await commissionInPage({
            world, unit: d, channel: c, driver: adapter, level, source: sink.source, ofRef: sink.ofRef, io: ui.io, principal: by, config, options, machine, only, replica: replicaId(),
            open: async ({ onRecord, onLog, onBytes }) => {
                const mod = await driverModule(adapter);
                return mod.open({ driver: adapter, channel: c, unit: d, config, onRecord, onLog, onBytes, services: { cameras: ctx.cameras, token: ctx.token?.(), buses } });
            },
            write: (file, text) => sink.source.write(file, new TextEncoder().encode(text), { expect: null })
        });
        const said = result.file
            ? l10n('workbench.ui.commission-report-written-file', 'Report written: {file}{value}', { file: `${address(sink.source.id, result.file)}`, value: result.validation?.ok ? '' : l10n('workbench.ui.commission-report-not-complete-plain', ' (it does not earn {level}: {problems}; the driver stays as it is)', { level, problems: result.validation?.problems.join('; ') ?? '' }) })
            : l10n('workbench.ui.commission-not-run-value', 'Nothing was run: {value}', { value: result.aborted ?? '' });
        ctx.log(`${by}: ${said}`);
        await ui.done(result, said);
        return result;
    }
    finally {
        ui.dispose();
    }
}
/**
 * One channel of a unit in a devices pane of its own: what connecting it means (a physical world's unit connects to its
 * real hardware or to its simulation, as the person picks in the connect panel),
 * the grant offer where one was missing, and, while it is bound, its console (media, terminal, computer, program,
 * drive, simulate). Connecting is the connect panel's explicit click (`connect`), never this pane's render.
 */
export function renderChannel(body, d, c, world, { connect } = {}) {
    // A terminal is a session the host holds, never a channel this page binds: the channel lists its sessions.
    if (sessionKindOf(c).id === 'terminal')
        return void body.append(channelTerminals({ world: world.id, unit: d.uid, name: d.name, channel: c.id }));
    const { render, act } = ctx, key = `${d.key}/${c.id}`, b = bindings.get(key), run = b?.run ?? openRun(world.id);
    // Bound: what binds it in its reality. Not bound: the first reality a driver here can connect it in (else why none can).
    const choices = (b ? [b.reality] : realitiesOf(world)).map(r => bindingFor(c, r, d)), can = choices.find(x => x.adapter) ?? choices[0];
    const real = b ? b.reality === 'physical' : d.physical;
    body.append(notice(real && b ? l10n('workbench.ui.real-hardware-commands-move-it', 'Real hardware: what you send moves it.')
        : real ? l10n('workbench.ui.physical-world-choose-real-or-sim', 'Physical world: when you connect, you choose the real hardware or its simulation.')
            : d.physical ? l10n('workbench.ui.simulated-run-of-a-physical-world', 'A simulated run of a physical world: this channel runs in the simulator only. Nothing reaches hardware, and simulated results never count as physical evidence.')
                : l10n('workbench.ui.design-channels-run-in-the-simulator', 'Design: channels run in the simulator only. Nothing here reaches hardware, and simulated results never count as physical evidence.'), real ? 'warn' : 'muted'));
    if (run && !run.recorded)
        body.append(notice(l10n('workbench.ui.this-folder-cannot-be-written-an', 'This folder cannot be written (an example, or read-only here), so this run is not recorded. Open a folder to record runs.'), 'muted'));
    // A channel the local host holds (an agent's session, or a simulated camera, whose scene only the host draws).
    const host = b ? null : hostHolds(world).find(x => x.unit === d.uid && x.channel === c.id) ?? null;
    const state = b ? bindingStatus(b) : host ? l10n('workbench.ui.held-by-the-host', 'Held by this computer\'s host ({who})', { who: host.openedBy }) : can.adapter ? l10n('workbench.ui.not-connected', 'Not connected') : can.reason;
    const action = b ? button(l10n('workbench.ui.disconnect', 'Disconnect'), act(async () => { await unbind(key); render(); }), { disabled: !!b.session?.busy, title: l10n('workbench.ui.close-this-stream', 'Close this stream') })
        : host && !heldByHost(c) ? tool('stop-square', l10n('workbench.ui.stop', 'Stop'), act(async () => { try { await stopHostHeld(world, d.uid); } finally { hostHeld.delete(world.id); render(); } }), { class: 'danger safing', 'data-host-stop': '', title: l10n('workbench.ui.host-held-stop-title', 'Stop: send the safing verb of every channel of this unit that this computer\'s host holds, then end the agents\' sessions on it. A safing command: always allowed, recorded with your name before it is sent') })
            : (!host || heldByHost(c)) && can.adapter && connect ? button(l10n('workbench.ui.connect-2', 'Connect'), connect, { class: 'primary', title: can.reason }) : null;
    const stateLine = channelStateLine(world.id, d.uid, c.id);
    const now = [h('div', { class: 'devices-channel-head' }, h('div', { class: 'toolbar' }, h('strong', {}, c.id), h('span', { class: 'muted' }, [`${arrow[c.dir]} ${c.dir}`, c.format === c.medium ? c.medium : `${c.medium} · ${c.format}`, c.dialect, c.transport].filter(Boolean).join(' · ')), h('span', { class: 'badge ' + (linkLostOf(b) ? 'warn' : b || host ? 'ok' : 'neutral') }, state), action), stateLine ? h('small', { class: 'muted devices-channel-state' }, stateLine) : null,
        hostStops.get(`${world.id}#${d.uid}`) ? h('small', { class: 'selectable devices-host-stop', style: { whiteSpace: 'pre-line' } }, hostStops.get(`${world.id}#${d.uid}`)) : null)];
    if (offers.has(key) && real)
        now.push(grantCard(d, c, world));
    if (issued.has(key))
        now.push(credentialCard(key));
    if (!b) {
        if (host?.frame)
            now.push(frameControls(d, c, hostFrames.get(key) ?? hostFrames.set(key, { host: true }).get(key), world));
        return void body.append(section(key, 'now', l10n('workbench.ui.channel-section-now', 'Now'), true, now));
    }
    const where = h('small', { class: 'muted selectable' }, b.hostSession ? l10n('workbench.ui.session-recorded-by-host', 'Recorded by this computer’s host: {stream}', { stream: b.writer.stream }) : b.writer?.runWriter.recorded ? b.writer.paths.dir : l10n('workbench.ui.not-recorded', 'Not recorded'));
    now.push(jointTable(c, b, d));
    if (b.media) {
        const el = h(c.medium === 'audio' ? 'audio' : 'video', { autoplay: shownTime(b) === null, muted: true, playsInline: true, controls: c.medium === 'audio', class: 'ev-video', 'data-stream': b.writer?.paths.dir });
        el.srcObject = b.media;
        now.push(el);
    }
    if (b.session?.frameRequest)
        now.push(frameControls(d, c, b, world));
    now.push(where);
    body.append(section(key, 'now', l10n('workbench.ui.channel-section-now', 'Now'), true, now));
    // A terminal and a computer's live view are their own drive: what is typed or clicked is the command.
    if (c.format === 'computer-use' && b.session?.send)
        return void body.append(section(key, 'drive', l10n('workbench.ui.channel-section-drive', 'Drive'), true, [computerCard(d, c, b, where, world)]));
    const programs = runsPrograms(c, b), drive = [];
    // Stop is always one click while the channel is bound: a safing verb, recorded with the person's name first.
    if (b.session?.stop)
        drive.push(h('div', { class: 'toolbar' }, button(l10n('workbench.ui.stop', 'Stop'), act(async () => { b.actor = principal(); await noteAction(b, b.actor, l10n('workbench.ui.stop-key-id', 'Stop {key}.{id}', { key: d.key, id: c.id })); b.abort?.abort(); await b.session.stop(); render(); }), { class: 'danger safing', 'data-channel-stop': '', title: l10n('workbench.ui.channel-stop-title', 'Stop: the channel\'s safing verb, always allowed, recorded with your name before it is sent') })));
    const refusal = armRefusal(b);
    if (refusal)
        drive.push(h('div', { class: 'notice warn selectable', 'data-refusal': '' }, refusal));
    const warned = armWarning(b);
    if (warned)
        drive.push(h('div', { class: 'notice warn selectable', 'data-arm-warning': '' }, warned));
    if (b.driver?.arming && b.session?.send)
        drive.push(controlCard(d, c, b, null, world));
    else if (b.session?.send && !programs && channelVerbs(c).length)
        drive.push(verbCard(d, c, b, null, world));
    else if (b.adapter === 'simulate' && b.session?.send && !programs)
        drive.push(simCard(d, c, b, null));
    body.append(section(key, 'drive', l10n('workbench.ui.channel-section-drive', 'Drive'), true, drive));
    if (programs)
        body.append(section(key, 'program', l10n('workbench.ui.channel-section-program', 'Program'), true, [programCard(d, c, b, key, null, world)]));
    body.append(section(key, 'log', l10n('workbench.ui.channel-section-log', 'Log'), false, [logView(b, c)]));
}
/** Which sections of a channel's tab a person opened or closed (`<channel key>/<section>` → open), for this page. */
const sectionsOpen = new Map();
function section(key, id, label, open, children) {
    const at = `${key}/${id}`, el = h('details', { class: 'devices-section', 'data-section': id }, h('summary', {}, label), ...children.filter(Boolean));
    el.open = sectionsOpen.get(at) ?? open;
    el.addEventListener('toggle', () => sectionsOpen.set(at, el.open));
    return el;
}
/** The channel's records as lines, newest first; identical lines in a row are one line with their count (× 240). */
export function mergedLines(lines) {
    const out = [];
    for (const line of lines) {
        const last = out.at(-1);
        if (last && last.line === line)
            last.count++;
        else
            out.push({ line, count: 1 });
    }
    return out.reverse().map(x => x.count > 1 ? `${x.line}  × ${x.count}` : x.line);
}
/** The channel's log up to the moment the time bar's pane shows, inside the span of the binding's own run (shownTime). */
function logView(b, c) {
    const log = h('pre', { class: 'source-code selectable devices-log', style: { maxHeight: '260px', overflow: 'auto' } });
    const program = PROGRAM_FORMATS.has(c.format), line = program ? chatLine : driveLine;
    const none = !program ? l10n('workbench.ui.nothing-sent-yet', 'Nothing sent yet') : b.adapter === 'simulate' ? l10n('workbench.ui.no-messages-yet-the-simulator-never', 'No messages yet · the simulator never contacts hardware') : l10n('workbench.ui.no-serial-traffic-yet', 'No serial traffic yet');
    const show = () => { const at = shownTime(b), recs = at === null ? b.writer.records : b.writer.records.filter(r => Date.parse(r.t) <= at); log.textContent = mergedLines(recs.slice(-2000).map(line)).slice(0, 300).join('\n') || none; };
    show();
    const off = b.writer.subscribe(() => { if (!log.isConnected)
        return off(); if (shownTime(b) === null)
        show(); });
    const offClock = windowClock.subscribe(() => { if (!log.isConnected)
        return offClock(); show(); });
    return log;
}
/**
 * A servo bus's joints now, as the last state read them back: raw steps, the angle, a bar within the declared range,
 * and a toggle that disables the joint in the unit's calibration (docs/devices.md § a disabled joint), pinned at its
 * last good reading, or enables it again. The toggle is recorded with the person's name before the file is written; the
 * channel takes the change at its next command boundary. A disabled joint's row says where it is pinned, greyed.
 */
function jointTable(c, b, d = null) {
    if (!c.joints?.length)
        return null;
    const table = h('table', { class: 'devices-joints', 'data-joints': '' });
    // The newest reading of `name` the bus gave (not a pin): where a joint disabled now is pinned.
    const lastGood = name => {
        const records = b.writer.records;
        for (let i = records.length - 1; i >= 0; i--) {
            const r = records[i];
            if (r.kind === 'state' && Number.isInteger(r.values?.[name]) && !(r.disabled ?? []).includes(name))
                return r.values[name];
        }
        return null;
    };
    const toggle = (j, off) => ctx.act(async () => {
        if (!ctx.setJointDisabled)
            throw Error(l10n('workbench.ui.joint-disable-no-write', 'This page cannot write the unit\'s calibration'));
        const at = off ? null : lastGood(j.name), by = principal();
        // i18n-ignore: a record of the run, word for word
        await noteAction(b, by, off ? `enable ${j.name} in the calibration of ${d.uid}` : `disable ${j.name} in the calibration of ${d.uid} (pinned at ${at ?? 'its home'})`);
        await ctx.setJointDisabled(d, j.name, { disabled: !off, at });
        ctx.render();
    })();
    const show = () => {
        const st = b.writer.records.findLast(r => r.kind === 'state' && r.values), lost = linkLostOf(b), disabled = disabledJoints(d);
        let frames = null;
        try {
            frames = jointAngles(c, b.calibration ?? null);
        }
        catch { }
        table.replaceChildren(h('thead', {}, h('tr', {}, [l10n('workbench.ui.joint', 'Joint'), l10n('workbench.ui.joint-steps', 'Steps'), l10n('workbench.ui.joint-angle', 'Angle'), l10n('workbench.ui.joint-range', 'Range'), ''].map(t => h('th', {}, t)))),
            h('tbody', {}, c.joints.map(j => {
                const off = j.name in disabled;
                const act = d?.calibrationAddress ? tool(off ? 'play' : 'pause', off ? l10n('workbench.ui.joint-enable', 'Enable {joint}', { joint: j.name }) : l10n('workbench.ui.joint-disable', 'Disable {joint}', { joint: j.name }), () => void toggle(j, off), {
                    class: 'icon-act quiet', 'data-joint-toggle': off ? 'enable' : 'disable',
                    title: off ? l10n('workbench.ui.joint-enable-title', 'Enable {joint}: its servo is read, armed and commanded again (written into the unit\'s calibration, recorded with your name)', { joint: j.name })
                        : l10n('workbench.ui.joint-disable-title', 'Disable {joint}: pinned at its last good reading, its servo is never read, armed or commanded (written into the unit\'s calibration, recorded with your name)', { joint: j.name }),
                }) : null;
                if (off)
                    return h('tr', { 'data-joint': j.name, 'data-disabled': '', class: 'muted devices-joint-disabled' }, h('td', {}, j.name),
                        h('td', { colspan: 3 }, l10n('workbench.ui.joint-disabled-pinned', 'Disabled · pinned at {at}', { at: disabled[j.name] ?? l10n('workbench.ui.joint-its-home', 'Its home') })), h('td', {}, act));
                const raw = lost ? undefined : st?.values?.[j.name];
                let angle = null;
                try {
                    angle = raw === undefined || !frames ? null : frames.angleOf(j.name, raw);
                }
                catch { }
                const at = raw === undefined || !(j.max > j.min) ? null : Math.max(0, Math.min(1, (raw - j.min) / (j.max - j.min)));
                return h('tr', { 'data-joint': j.name }, h('td', {}, j.name), h('td', {}, raw === undefined ? '—' : String(raw)), h('td', {}, angle === null ? '—' : `${(angle * 180 / Math.PI).toFixed(1)}°`),
                    h('td', { title: `[${j.min}, ${j.max}]` }, h('div', { class: 'progress-track' }, h('div', { style: { width: at === null ? '0' : `${at * 100}%` } }))), h('td', {}, act));
            })));
    };
    show();
    const off = b.writer.subscribe(() => { if (!table.isConnected)
        return off(); show(); });
    return table;
}
const joinBytes = list => { const all = new Uint8Array(list.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of list) {
    all.set(x, at);
    at += x.length;
} return all; };
/** The host's agents (agents.js): what a unit's stop asks to end an agent's session held there. */
const hostAgents = agentsClient({ windowToken: () => ctx?.token?.() ?? '' });
/**
 * Notebook kernels (docs/devices.md § kernel): the `kernel` channels of the computers in this folder's physical worlds.
 * The notebook editor runs cells on them through the local host (drivers.js python-kernel). A cell is a command on
 * that channel. The channel is bound (and recorded as a run of its world) on first use. A cell runs under the page
 * person's standing grant (`send`; the host checks it on every cell) and is recorded with its principal before it is
 * written. Without the local host there are no kernels (the notebook's cloud kernel is the platform's REPL, app.js).
 */
function kernelUnits() {
    const set = ctx?.worldSet?.(), defs = ctx?.defs?.() ?? {};
    if (!set || !ctx.token?.())
        return [];
    return deviceUnits(set, defs).flatMap(d => d.channels.filter(c => c.format === 'kernel').map(c => ({ d, c, world: set.worlds.find(w => w.id === d.world) }))).filter(x => realWorld(x.world)).map(x => ({ ...x, key: `${x.d.key}/${x.c.id}` }));
}
export function kernelTargets() {
    return kernelUnits().map(({ d, c, world, key }) => { const can = bindingFor(c, 'physical', d); return { id: `local:${key}`, label: l10n('workbench.ui.value-on-name-name2', '{value} on {name} · {name2}', { value: c.dialect ?? c.id, name: d.name, name2: world.name }), kind: 'local', available: !!can.adapter, ...(can.adapter ? {} : { reason: can.reason }), open: bindings.has(key) }; });
}
const kernelUnit = id => { const x = kernelUnits().find(k => `local:${k.key}` === id); if (!x)
    throw Error(l10n('workbench.ui.no-kernel-id-in-this-folder', 'No kernel {id} in this folder\'s worlds', { id })); return x; };
/** Runs one cell → { n, status, outputs }. Without a grant, it says so (and the channel shows the grant offer). */
export async function kernelExecute(id, code, { cell } = {}) {
    const { d, c, world, key } = kernelUnit(id);
    const { principal: by } = await granted(d, c, world, 'send');
    if (!bindings.has(key)) {
        await bind(d, c, world, 'physical');
        ctx.render();
    }
    const b = bindings.get(key);
    b.actor = by;
    return b.session.send({ kind: 'command', verb: 'execute', code, ...(cell ? { cell } : {}) });
}
/** Safing: interrupt the running cell (always allowed). */
export async function kernelInterrupt(id) {
    const { key } = kernelUnit(id), b = bindings.get(key);
    if (!b)
        return;
    b.actor = principal();
    await b.session.stop();
}
/** A new kernel: the session (and its stream) ends; the next cell starts a new session with an empty namespace. */
export async function kernelRestart(id) {
    const { key } = kernelUnit(id), b = bindings.get(key);
    if (!b)
        return;
    await b.session.end();
    await unbind(key);
    ctx.render();
}
/** The owner's explicit act at this page: a standing grant for this page's person to run cells on the kernel. */
export async function kernelGrant(id, hours = 8) {
    const { d, c, world, key } = kernelUnit(id);
    const r = await fetch('/devices/grants', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '' }, body: JSON.stringify({ world: world.id, units: [d.uid], channels: [c.id], verbs: ['open', 'send'], ...(hours ? { hours } : {}), note: l10n('workbench.ui.to-run-notebook-cells', 'To run notebook cells') }) });
    if (!r.ok)
        throw Error(await r.text());
    const g = await r.json();
    offers.delete(key);
    ctx.log(l10n('workbench.ui.grant-id-principal-may-run-cells', 'Grant {id}: {principal} may run cells on {id2}/{uid}.{id3}{value} (made by {grantedBy})', { id: g.id, principal: g.principal, id2: world.id, uid: d.uid, id3: c.id, value: g.expires ? l10n('workbench.ui.until-expires', ' until {expires}', { expires: g.expires }) : '', grantedBy: g.grantedBy }));
    return g;
}
/** A simulated servo bus (or any simulator that takes one command at a time): nothing reaches hardware, so no arming. */
/**
 * A channel that takes declared verbs and neither arms nor takes programs (a speaker; any such channel in its
 * simulation): its one control row and what it said.
 */
function verbCard(d, c, b, where, world) {
    const log = h('pre', { class: 'source-code selectable', style: { maxHeight: '200px', overflow: 'auto' } });
    const show = () => { log.textContent = b.writer.records.slice(-200).map(driveLine).join('\n') || l10n('workbench.ui.nothing-sent-yet', 'Nothing sent yet'); log.scrollTop = log.scrollHeight; };
    show();
    const off = b.writer.subscribe(() => { if (!log.isConnected)
        return off(); show(); });
    return h('div', { class: 'card' }, h('h3', {}, b.reality === 'simulation' ? l10n('workbench.ui.id-simulated', '{id} · simulated', { id: c.id }) : c.id), verbControls(d, c, b, world));
}
function simCard(d, c, b, where) {
    const { toast } = ctx, s = b.session;
    const log = h('pre', { class: 'source-code selectable', style: { maxHeight: '200px', overflow: 'auto' } });
    const show = () => { log.textContent = b.writer.records.slice(-200).map(chatLine).join('\n') || l10n('workbench.ui.nothing-sent-yet', 'Nothing sent yet'); log.scrollTop = log.scrollHeight; };
    show();
    const off = b.writer.subscribe(() => { if (!log.isConnected)
        return off(); show(); });
    const send = async (record) => { try {
        await s.send(record);
    }
    catch (e) {
        toast(e, true);
    } show(); };
    const joints = c.joints ?? [];
    const example = JSON.stringify({ verb: 'goal', joints: Object.fromEntries(joints.slice(0, 2).map(j => [j.name, j.home])) });
    const action = h('input', { type: 'text', placeholder: example, spellcheck: false, 'aria-label': l10n('workbench.ui.id-command-json', '{id} command (JSON)', { id: c.id }), style: { fontFamily: 'monospace', flex: '1' } });
    const sliders = joints.map(j => h('div', { class: 'field' }, h('label', {}, j.name), h('input', { type: 'range', min: j.min, max: j.max, value: stateAt(b.writer.records, new Date().toISOString()).values[j.name] ?? j.home, 'aria-label': l10n('workbench.ui.name-goal', '{name} goal', { name: j.name }), onChange: e => void send({ verb: 'goal', joints: { [j.name]: Number(e.target.value) } }) })));
    return h('div', { class: 'card' }, h('h3', {}, l10n('workbench.ui.id-simulated', '{id} · simulated', { id: c.id })), notice(l10n('workbench.ui.simulation-goals-are-clamped-to-the', 'Simulation: goals are clamped to the declared limits and reached in one step. Nothing here reaches hardware.'), 'muted'),
        h('div', { class: 'toolbar' }, button(l10n('workbench.ui.home', 'Home'), () => void send({ verb: 'home' })), button(l10n('workbench.ui.torque-on', 'Torque on'), () => void send({ verb: 'torque', on: true })), button(l10n('workbench.ui.torque-off', 'Torque off'), () => void send({ verb: 'torque', on: false }))),
        ...sliders, h('div', { class: 'toolbar' }, action, button(l10n('workbench.ui.send', 'Send'), () => { let r; try {
            r = JSON.parse(action.value || example);
        }
        catch {
            return toast(l10n('workbench.ui.a-command-is-json-e-g', 'A command is JSON, e.g. {example}', { example }), true);
        } void send(r); })));
}
function programCard(d, c, b, key, where, world) {
    const { render, act, actFiles, toast } = ctx;
    const sim = b.adapter === 'simulate';
    let program = b.program ?? '; linear dry-run preview\nG21\nG90\nG0 X0 Y0\nG1 X20 Y0 F300\nG1 X20 Y20\nG1 X0 Y20\nG1 X0 Y0\nM2';
    const code = h('textarea', { 'aria-label': l10n('workbench.ui.id-program', '{id} program', { id: c.id }), value: program, spellcheck: false, style: { height: '150px', fontFamily: 'monospace' }, disabled: b.session.busy, onInput: e => { b.program = program = e.target.value; } });
    const progress = h('div', { class: 'progress-track' }, h('div', { style: { width: `${(b.progress ?? 0) * 100}%` } }));
    const runIt = act(async () => {
        if (!sim && !b.filename)
            throw Error(l10n('workbench.ui.load-and-review-an-actual-machine', 'Load and review an actual machine-specific file first'));
        // A physical run needs a standing grant for this page's person. With one, it runs at once; without one, the page
        // offers to make it. The driver still checks the exact unit, its idle state and its bounds.
        const { grant, principal: by } = await granted(d, c, world, 'run');
        b.actor = by;
        admitProgram(b, program);
        // Recorded before it is sent, with the program's name (`program`: a twin that follows this channel counts its lines from here).
        const programName = b.filename ?? 'program.gcode';
        await noteAction(b, by, sim ? l10n('workbench.ui.run-name-on-key', 'Run {name} on {key}', { name: programName, key: d.key }) : l10n('workbench.ui.run-filename-on-key-under-grant', 'Run {filename} on {key} under grant {id}', { filename: b.filename, key: d.key, id: grant.id }), { program: programName });
        b.abort = new AbortController();
        b.status = 'running';
        b.program = program;
        await b.writer.input(b.filename ?? 'program.gcode', new TextEncoder().encode(program));
        const opts = { signal: b.abort.signal, confirmed: !sim, unitKey: d.key, confirmedUnitKey: d.key, by, ...(b.filename ? { name: b.filename } : {}), onProgress: p => { b.progress = p; progress.firstChild.style.width = `${p * 100}%`; } };
        const running = b.session.run(program, opts);
        render();
        try {
            const result = await running;
            b.status = result.status;
            toast(`${d.name}: ${result.status}`);
        }
        catch (e) {
            b.status = l10n('workbench.ui.interrupted-state-unknown-2', 'Interrupted · state unknown'), b.interrupted = true;
            toast(e, true);
        }
        finally {
            render();
        }
    });
    return h('div', { class: 'card' }, h('h3', {}, l10n('workbench.ui.id-value-chat', '{id} · {value} chat', { id: c.id, value: sim ? l10n('workbench.ui.simulated', 'Simulated') : c.dialect })),
        code, notice(l10n('workbench.ui.the-bundled-square-is-a-preview', 'The bundled square is a preview / simulation fixture, not a qualified machine program.'), 'warn'),
        h('div', { class: 'toolbar' },
            button(l10n('workbench.ui.load-gcode', 'Load gcode'), () => fileInput('.gcode,.gco,.g,.nc,.ngc,.tap', actFiles(async (files) => { b.program = await files[0].text(); b.filename = files[0].name; render(); })), { disabled: b.session.busy }),
            button(sim ? l10n('workbench.ui.run-simulation', 'Run simulation') : l10n('workbench.ui.run', 'Run'), runIt, { class: 'primary', disabled: b.session.busy }),
            button(sim ? l10n('workbench.ui.cancel', 'Cancel') : { grbl: l10n('workbench.ui.stop-feed-hold', 'Stop · feed hold'), marlin: l10n('workbench.ui.stop-heaters-off-motors-off', 'Stop · heaters off, motors off'), smoothie: 'stop · halt' }[c.dialect] ?? l10n('workbench.ui.stop', 'Stop'), () => { b.abort?.abort(); if (!sim) {
                b.actor = principal();
                void noteAction(b, b.actor, l10n('workbench.ui.stop-key', 'Stop {key}', { key: d.key })).catch(() => { });
                void b.session.stop?.();
            } }, { disabled: !b.session.busy })),
        lineCard(d, c, b, world), verbControls(d, c, b, world), progress);
}
/**
 * One G-code line at a time (`{ line }`, as the driver's send takes it): to the simulator with no grant (nothing reaches
 * hardware), to a real controller under a `send` grant for this page's person. Recorded as a note naming the principal
 * before it is sent; the reply is what the controller (or the simulator) said, never proof of the state reached.
 */
function lineCard(d, c, b, world) {
    const { act, toast } = ctx, sim = b.adapter === 'simulate';
    if (!b.session.send)
        return null;
    const input = h('input', { type: 'text', placeholder: 'G1 X10 Y10 F600', spellcheck: false, 'aria-label': l10n('workbench.ui.id-single-command', '{id} single command', { id: c.id }), style: { fontFamily: 'monospace', flex: '1' } });
    const go = act(async () => {
        const line = input.value.trim();
        if (!line)
            throw Error(l10n('workbench.ui.type-one-g-code-line-first', 'Type one G-code line first'));
        const by = sim ? principal() : (await granted(d, c, world, 'send')).principal;
        b.actor = by;
        await noteAction(b, by, sim ? l10n('workbench.ui.send-line-on-key-simulated', 'Send {line} on {key} (simulated)', { line, key: d.key }) : l10n('workbench.ui.send-line-on-key', 'Send {line} on {key}', { line, key: d.key }));
        const r = await b.session.send({ kind: 'command', line });
        input.value = '';
        toast(l10n('workbench.ui.name-sent-line-replies', '{name}: {line} · {replies}', { name: d.name, line, replies: (r?.replies ?? []).join(' ') || l10n('workbench.ui.no-reply', 'No reply') }));
    });
    input.addEventListener('keydown', e => { if (e.key === 'Enter')
        go(); });
    return h('div', { class: 'toolbar devices-line' }, input, button(l10n('workbench.ui.send', 'Send'), go, { disabled: b.session.busy }));
}
/**
 * The words of the declared verbs (drivers.js LINE_VERBS and DRIVER_VERBS) as a person reads them, by the verb's
 * `words` (else its verb): its label, its tooltip (`<id>-title`), its parameters (`param-<key>`) and the words among
 * their choices (`choice-<value>`). A word not here is shown as declared.
 */
const verbWords = () => ({
    'hold': l10n('workbench.ui.channel-verb-hold', 'Hold'),
    'hold-title': l10n('workbench.ui.channel-verb-hold-title', 'Pause: feed hold where the controller has one, else no further lines'),
    'resume': l10n('workbench.ui.channel-verb-resume', 'Resume'),
    'resume-title': l10n('workbench.ui.channel-verb-resume-title', 'Continue after a hold'),
    'unlock-grbl': l10n('workbench.ui.channel-verb-unlock-grbl', 'Unlock $X'),
    'unlock-grbl-title': l10n('workbench.ui.channel-verb-unlock-grbl-title', 'Clear an alarm lock without homing: only once the machine is known safe'),
    'unlock-smoothie': l10n('workbench.ui.channel-verb-unlock-smoothie', 'Clear halt M999'),
    'unlock-smoothie-title': l10n('workbench.ui.channel-verb-unlock-smoothie-title', 'Clear a halt: only once the machine is known safe'),
    'home': l10n('workbench.ui.channel-verb-home', 'Home'),
    'home-title': l10n('workbench.ui.channel-verb-home-title', 'Run the homing cycle (idle only)'),
    'declare-position': l10n('workbench.ui.channel-verb-declare-position', 'Position is known here'),
    'declare-position-title': l10n('workbench.ui.channel-verb-declare-position-title', 'No homing switches: say the head is where the controller reports it (its MPos); jogs are then held to the travel from here; a reset, an alarm or a lost link makes it unknown again'),
    'reset': l10n('workbench.ui.channel-verb-reset', 'Soft reset'),
    'reset-title': l10n('workbench.ui.channel-verb-reset-title', 'Flush the planner; position may be lost (state unknown until reconnected)'),
    'estop': l10n('workbench.ui.channel-verb-estop', 'E-stop'),
    'estop-title': l10n('workbench.ui.channel-verb-estop-title', 'Set estop on'),
    'feedOverride': l10n('workbench.ui.channel-verb-feed', 'Feed'),
    'temp': l10n('workbench.ui.channel-verb-temperature', 'Temperature'),
    'spindle': l10n('workbench.ui.channel-verb-spindle', 'Spindle'),
    'laser': l10n('workbench.ui.channel-verb-laser', 'Laser'),
    'laser-scale': l10n('workbench.ui.channel-verb-laser-scale', 'Laser scale'),
    'param-target': l10n('workbench.ui.channel-verb-target', 'Target'),
    'choice-nozzle': l10n('workbench.ui.channel-verb-nozzle', 'Nozzle'),
    'choice-bed': l10n('workbench.ui.channel-verb-bed', 'Bed'),
    'rtl': l10n('workbench.ui.channel-verb-rtl', 'Return to launch'),
    'rtl-title': l10n('workbench.ui.channel-verb-rtl-title', 'Mode RTL: the autopilot flies home'),
    'qland': l10n('workbench.ui.channel-verb-qland', 'Land (QLAND)'),
    'qland-title': l10n('workbench.ui.channel-verb-qland-title', 'Mode QLAND: a VTOL landing where it is'),
    'disarm': l10n('workbench.ui.channel-verb-disarm', 'Disarm motors'),
    'disarm-title': l10n('workbench.ui.channel-verb-disarm-title', 'Disarm, not forced: ArduPlane refuses it in flight, so end a flight with return to launch or land'),
    'mode': l10n('workbench.ui.channel-verb-mode', 'Mode'),
    'mode-title': l10n('workbench.ui.channel-verb-mode-title', 'Set a flight mode the channel declares'),
    'param-mode': l10n('workbench.ui.channel-verb-mode', 'Mode'),
    'arm-motors': l10n('workbench.ui.channel-verb-arm-motors', 'Arm motors'),
    'arm-motors-title': l10n('workbench.ui.channel-verb-arm-motors-title', 'Arm the motors: the autopilot runs its own arming checks'),
    'takeoff': l10n('workbench.ui.channel-verb-takeoff', 'Take off'),
    'takeoff-title': l10n('workbench.ui.channel-verb-takeoff-title', 'Take off to an altitude above here (a QuadPlane, armed, in GUIDED)'),
    'param-alt': l10n('workbench.ui.channel-verb-altitude', 'Altitude'),
    'mission': l10n('workbench.ui.channel-verb-mission', 'Upload mission'),
    'mission-title': l10n('workbench.ui.channel-verb-mission-title', 'Upload a mission: the autopilot asks for each item; it flies them only after start mission or AUTO'),
    'param-items': l10n('workbench.ui.channel-verb-mission-items', 'Mission items (JSON)'),
    'mission-start': l10n('workbench.ui.channel-verb-mission-start', 'Start mission'),
    'mission-start-title': l10n('workbench.ui.channel-verb-mission-start-title', 'Fly the uploaded mission from its first item (AUTO)'),
    'mission-clear': l10n('workbench.ui.channel-verb-mission-clear', 'Clear mission'),
    'mission-clear-title': l10n('workbench.ui.channel-verb-mission-clear-title', 'Clear the mission the autopilot holds'),
    'stop-print': l10n('workbench.ui.channel-verb-stop', 'Stop'),
    'stop-print-title': l10n('workbench.ui.channel-verb-stop-print-title', 'Stop: no further lines, heaters off, steppers off; M112 during homing or a heat wait'),
    'stop-legs': l10n('workbench.ui.channel-verb-stop', 'Stop'),
    'stop-legs-title': l10n('workbench.ui.channel-verb-stop-legs-title', 'STOP: the bridge latches until a person resets the safety relay'),
    'targets': l10n('workbench.ui.channel-verb-targets', 'Joint targets'),
    'targets-title': l10n('workbench.ui.channel-verb-targets-title', 'One TARGETS frame: every joint of the link with q, dq, kp, kd and tau, inside the declared bounds'),
    'param-joints': l10n('workbench.ui.channel-verb-targets-json', 'Joint targets (JSON)'),
    'zero': l10n('workbench.ui.channel-verb-zero', 'Zero a joint'),
    'zero-title': l10n('workbench.ui.channel-verb-zero-title', 'Set a joint\'s zero where it is now (only while the bridge is disarmed)'),
    'param-joint': l10n('workbench.ui.channel-verb-joint', 'Joint'),
    'stop-speaker': l10n('workbench.ui.channel-verb-stop', 'Stop'),
    'stop-speaker-title': l10n('workbench.ui.channel-verb-stop-speaker-title', 'present_stop: silence; the device does not say whether the sound stopped'),
    'play': l10n('workbench.ui.channel-verb-play', 'Play a clip'),
    'play-title': l10n('workbench.ui.channel-verb-play-title', 'Play a WAV, OGG, WebM or MP4 clip on the device: recorded with its digest before it is sent'),
    'param-url': l10n('workbench.ui.channel-verb-clip', 'Clip')
});
/** A file the person picked, as a data: URL (a clip a speaker plays: the host reads no file of this computer). */
const dataUrl = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
/**
 * One control row from a channel's declared verbs (drivers.js channelVerbs): a line controller's dialect, an aircraft's
 * commands, a leg bridge's, a speaker's, all drawn the same way. A verb with no parameter is an icon button; a verb with
 * parameters is its fields and an icon button; a rare one is in the ⋯ menu. Safing verbs (safing.js) are always offered
 * and need no grant beyond the unit's. The rest are offered only when this page's person holds a standing `send` grant
 * on the unit (a simulation needs none), and on a driver that arms, only while it is armed. Each verb is recorded as a
 * note naming the principal before the session takes it; the reply is what the device or the simulator said, never
 * the state it reached.
 */
function verbControls(d, c, b, world) {
    const { act, actFiles, toast, render } = ctx, specs = channelVerbs(c), sim = b.reality === 'simulation';
    if (!specs.length || !b.session?.send)
        return null;
    // Asked of the host once per binding (and again after a grant is made here): a verb is not offered to a principal
    // who cannot send it.
    if (!sim && b.maySend === undefined) {
        b.maySend = null;
        grantFor(d, c, world, 'send').then(a => { b.maySend = !!(a.simulation || a.grant || a.account); }, () => { b.maySend = false; }).finally(() => render());
    }
    const may = sim || b.maySend === true, armed = !b.driver?.arming || (b.session.armed ?? /^armed/.test(b.session.status ?? ''));
    const words = verbWords(), word = (key, declared) => words[key] ?? declared;
    const fire = (spec, typed = {}) => act(async () => {
        const record = verbRecord(spec, typed);
        const by = isSafingCommand(record, c) || sim ? principal() : (await granted(d, c, world, 'send')).principal;
        const { said, reply: r } = await sendVerb(b, by, d.key, spec, record);
        toast(l10n('workbench.ui.name-said-value', '{name}: {said}{value}', { name: d.name, said, value: r?.note ? l10n('workbench.ui.note', ' · {note}', { note: r.note }) : '' }));
    })();
    const offered = specs.filter(s => s.safing || may).sort((x, y) => y.safing - x.safing), waiting = l10n('workbench.ui.channel-verb-arm-first', 'Arm first: this verb acts only while the session is armed');
    const tools = [], fields = [], rare = [];
    for (const spec of offered) {
        const id = spec.words ?? spec.verb, label = word(id, spec.label), title = spec.title ? word(`${id}-title`, spec.title) : undefined, params = verbParams(spec), off = !spec.safing && !armed;
        if (!params.length) {
            if (spec.rare)
                rare.push({ label, icon: spec.icon ?? 'dot', title, run: () => off ? toast(waiting, true) : fire(spec) });
            else
                tools.push(tool(spec.icon ?? 'dot', label, () => fire(spec), { title: off ? waiting : title, class: spec.safing ? 'safing' : '', disabled: off, 'data-verb': spec.verb }));
            continue;
        }
        // A clip is a file the person picks when they press: the clip's own icon opens the picker.
        if (params.some(p => p.type === 'clip')) {
            const key = params.find(p => p.type === 'clip').key;
            fields.push(h('div', { class: 'toolbar verb-field', 'data-verb': spec.verb }, h('label', {}, label), tool(spec.icon ?? 'dot', label, () => fileInput('audio/*,.wav,.ogg,.webm,.mp4,.m4a', actFiles(async (files) => { if (files[0])
                    fire(spec, { [key]: await dataUrl(files[0]) }); })), { title: off ? waiting : title, disabled: off })));
            continue;
        }
        const unit = params.find(p => p.type === 'number' && p.unit)?.unit;
        const inputs = params.map(p => {
            // A line verb's number is the verb itself (feed, in %): it reads as the verb's label.
            const name = (p.key === 'value' ? label : word(`param-${p.key}`, p.label)) + (p.unit ? ` (${p.unit})` : '');
            if (p.type === 'choice')
                return { p, el: h('select', { 'aria-label': name }, ...p.choices.map(v => h('option', { value: v }, word(`choice-${v}`, v)))) };
            if (p.type === 'number')
                return { p, el: h('input', { type: 'number', min: p.min, max: p.max, placeholder: p.placeholder ?? '', 'aria-label': name, style: { width: '6em' } }) };
            return { p, el: h('input', { type: 'text', placeholder: p.placeholder ?? '', spellcheck: false, 'aria-label': name, style: { fontFamily: 'monospace', flex: '1' } }) };
        });
        const go = () => fire(spec, Object.fromEntries(inputs.map(({ p, el }) => [p.key, el.value])));
        for (const { el } of inputs)
            if (el.tagName === 'INPUT')
                el.addEventListener('keydown', e => { if (e.key === 'Enter' && !off)
                    go(); });
        fields.push(h('div', { class: 'toolbar verb-field', 'data-verb': spec.verb }, h('label', {}, unit ? `${label} (${unit})` : label), ...inputs.map(x => x.el), tool(spec.icon ?? 'dot', label, go, { title: off ? waiting : title, disabled: off })));
    }
    if (rare.length)
        tools.push(tool('more', l10n('workbench.ui.channel-verb-more', 'More verbs'), e => openMenu(e.currentTarget, rare), { 'data-verb-more': '' }));
    const footnote = sim ? l10n('workbench.ui.channel-verbs-simulated', 'Simulation: the simulator takes each verb, and nothing reaches hardware. A reply is what the simulator said.')
        : b.maySend === null ? l10n('workbench.ui.channel-verbs-asking', 'Asking the host which verbs you may send…')
            : may ? l10n('workbench.ui.channel-verbs-granted', 'Safing verbs are always allowed; the rest act under your standing grant. A reply is what the device said, never proof that it reached the state.')
                : l10n('workbench.ui.channel-verbs-no-grant', 'You hold no standing grant to send on this unit: only its safing verbs are offered.');
    const ask = !sim && b.maySend === false && realWorld(world) ? tool('key', l10n('workbench.ui.channel-verbs-ask-grant', 'Make a standing grant'), () => { offers.set(`${d.key}/${c.id}`, 'send'); render(); }, { title: l10n('workbench.ui.channel-verbs-ask-grant-title', 'The owner\'s explicit act: a standing grant for a principal on this unit') }) : null;
    return h('div', { class: 'verb-controls', 'data-channel': c.id }, h('div', { class: 'toolbar' }, ...tools, ask), ...fields, h('small', { class: 'muted' }, footnote));
}
/** How long a page waits for a seal the host named to reach its file: the answer and the lines come on two connections. */
const SEAL_ARRIVAL_MS = 2000;
/** Whether the page's own file of a channel its device seals holds the seal named (frame-requests.js sealKept), once flushed. */
async function sealInFile(writer, seq, hash) {
    for (const end = Date.now() + SEAL_ARRIVAL_MS; writer;) {
        await writer.flush();
        if (await sealKept(writer.lines, seq, hash))
            return true;
        if (Date.now() >= end)
            return false;
        await new Promise(r => setTimeout(r, 100));
    }
    return false;
}
/**
 * A frame on demand from a camera this page holds (docs/devices.md § a frame on demand): the one `askFrame` of
 * frame-requests.js, which the host's `control.frame` runs too, with this page's edges. The request goes to the unit's
 * `<channel>-req` stream of the page's run; the session asks the device; a seal it names must be in the page's own file
 * of the channel; an expedite goes to the host session's anchors. An agent's `request_frame` on a channel the page
 * holds reaches this through the relay (relayAction `frame`). → askFrame's answer.
 */
export async function requestFrame(b, by, { expedite = false } = {}) {
    if (!b.session?.frameRequest)
        throw Error(l10n('workbench.ui.channel-takes-no-frame-request', '{id} takes no frame request', { id: b.channel.id }));
    b.requests ??= await b.run.open(b.unit, requestChannelOf(b.channel));
    return askFrame({
        log: b.requests, channel: b.channel.id, by, expedite,
        ask: req => b.session.frameRequest(req),
        kept: (seq, hash) => sealInFile(b.writer?.sealedBy === 'device' ? b.writer : null, seq, hash),
        anchor: b.session.anchor ?? null,
    });
}
/**
 * A frame on demand from a camera the local host holds (an agent's session, or a simulated camera, which only the host
 * can draw: its world's scene is the host's). The host runs the same askFrame (control.mjs frame) as this page's person.
 * → askFrame's answer; a refused or unknown outcome comes back as one, not as an error.
 */
async function hostFrame(world, uid, channel, expedite) {
    const r = await fetch('/units/frame', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '' }, body: JSON.stringify({ world, unit: uid, channel, expedite }) });
    const body = await r.json().catch(() => ({}));
    if (r.ok)
        return body;
    if (body.outcome)
        return { outcome: body.outcome, requestId: body.requestId, reason: body.error };
    throw Error(body.error ?? `${r.status}`);
}
/** What the stop of a unit the host holds said, by `<world id>#<unit>`: shown on the unit's host-held rows. */
const hostStops = new Map();
/**
 * Stop a unit on this computer's host (POST /units/stop: the host notes the person, sends each held channel its safing
 * verb, then ends the agents' sessions on it; docs/devices.md § stop a unit). → the host's words, one line per channel,
 * or null when the host held nothing. A refusal is shown as not sent; a call with no answer as state unknown.
 */
export async function stopHostHeld(world, uid, client = hostAgents) {
    const key = `${world.id}#${uid}`;
    try {
        const r = await client.stopUnit(world.address ?? world.id, uid);
        const said = r.said?.length ? r.said.join('\n') : null;
        hostStops.set(key, said);
        return said;
    }
    catch (e) {
        hostStops.set(key, stopFailedWords(e));
        throw e;
    }
}
/** The channels the local host holds on each world ({ unit, channel, openedBy, frame }), read again at most every 2 s. */
const hostHeld = new Map();
/** What became of the frames asked of host-held channels, by `<unit key>/<channel>`: { host: true, asking, lastFrame }. */
const hostFrames = new Map();
function hostHolds(world) {
    const e = hostHeld.get(world.id) ?? { list: [], at: 0 };
    hostHeld.set(world.id, e);
    if (!e.pending && Date.now() - e.at > 2000 && ctx.token?.()) {
        e.pending = fetch(`/units/frame?world=${encodeURIComponent(world.id)}`, { headers: { 'x-commandagi-window': ctx.token() } })
            .then(r => r.ok ? r.json() : [], () => [])
            .then(list => { const changed = JSON.stringify(list) !== JSON.stringify(e.list); e.list = list; e.at = Date.now(); e.pending = null; if (changed)
            ctx.render(); });
    }
    return e.list;
}
/**
 * The camera's frame-on-demand control, beside its verb row: an icon for a frame now and one that also anchors it on
 * chain at once (the platform pays; a few an hour per account). `holder` is who holds the channel: this page's binding,
 * or the host (`{ host: true }`, its state kept here). A physical camera needs the `open` grant; a simulated one needs
 * none. The frame appears in the channel's live view; the line under the buttons says what became of the request, and a
 * refused expedite is named (the limit, or why).
 */
function frameControls(d, c, holder, world) {
    const { act, toast, render } = ctx;
    const ask = holder.host ? (by, expedite) => hostFrame(world.id, d.uid, c.id, expedite) : (by, expedite) => requestFrame(holder, by, { expedite });
    const expediteWords = x => x.limit ? l10n('workbench.ui.expedite-limit-refused', 'Expedite limit: {why}', { why: x.refused }) : l10n('workbench.ui.expedite-refused', 'Not expedited: {why}', { why: x.refused });
    const press = expedite => act(async () => {
        if (holder.asking)
            return;
        // The host checks the grant of the channel it holds; the page checks its own.
        const by = holder.host ? null : (await granted(d, c, world, 'open')).principal;
        holder.asking = true;
        render();
        try {
            holder.lastFrame = await ask(by, expedite);
        }
        finally {
            holder.asking = false;
        }
        const r = holder.lastFrame;
        if (r.outcome === 'unknown')
            toast(l10n('workbench.ui.frame-request-unknown', 'State: unknown. The link was lost or the device did not answer; it may have captured a frame'), true);
        else if (r.outcome === 'refused')
            toast(l10n('workbench.ui.frame-request-refused', 'No frame: {why}', { why: r.reason }), true);
        else if (r.expedite?.refused)
            toast(expediteWords(r.expedite), true);
        render();
    })();
    const r = holder.lastFrame;
    const said = holder.asking ? l10n('workbench.ui.frame-asking', 'Asked for a frame; waiting for the device…')
        : !r ? ''
            : r.outcome === 'sealed' ? l10n('workbench.ui.frame-sealed', 'Frame sealed (seal {seq}){value}', { seq: r.seal.seq, value: r.expedite?.anchored ? l10n('workbench.ui.frame-expedited', ' · anchored at once') : '' })
                : r.outcome === 'captured' ? l10n('workbench.ui.frame-captured', 'Frame drawn at {t}; a simulation seals nothing', { t: r.captured })
                    : r.outcome === 'unknown' ? l10n('workbench.ui.frame-state-unknown', 'State: unknown ({why})', { why: r.reason })
                        : l10n('workbench.ui.frame-no-capture', 'Refused: {why}', { why: r.reason });
    const limit = r?.expedite?.refused ? h('small', { class: 'muted', 'data-expedite-refused': r.expedite.limit ?? 'other' }, expediteWords(r.expedite)) : null;
    return h('div', { class: 'frame-controls', 'data-channel': c.id, ...(holder.host ? { 'data-held': 'host' } : {}) }, h('div', { class: 'toolbar' },
        tool('camera', l10n('workbench.ui.frame-now', 'Frame now'), () => press(false), { title: l10n('workbench.ui.frame-now-title', 'Ask the camera for a frame now. The request is recorded in the run first.'), disabled: !!holder.asking, 'data-verb': 'frame' }),
        tool('zap', l10n('workbench.ui.frame-now-expedited', 'Frame now, anchored at once'), () => press(true), { title: l10n('workbench.ui.frame-now-expedited-title', 'Also anchor the frame\'s seal on chain now. The platform pays; each account has a few an hour.'), disabled: !!holder.asking, 'data-verb': 'frame-expedite' })), said ? h('small', { class: 'muted', 'data-frame-state': r?.outcome ?? 'asking' }, said) : null, limit);
}
/**
 * One declared verb on a bound channel: a press of its control, or the unit card's stop. The note that names the
 * principal is flushed before the session takes the command (AGENTS.md § autonomy). → { said, reply }: the reply is what
 * the device or the simulator said, never the state it reached.
 */
async function sendVerb(b, by, key, spec, record) {
    const said = [record.verb, ...verbParams(spec).map(p => p.type === 'json' || p.type === 'clip' ? p.key : record[p.key])].join(' ');
    b.actor = by;
    await noteAction(b, by, l10n('workbench.ui.said-on-key-id-value', '{said} on {key}.{id}{value}', { said, key, id: b.channel.id, value: isSafingCommand(record, b.channel) ? l10n('workbench.ui.safing', ' (safing)') : '' }));
    return { said, reply: await b.session.send({ kind: 'command', ...record }) };
}
/**
 * How a bound channel is safed: its first declared safing verb that takes no parameter (drivers.js channelVerbs: a line
 * controller's hold, the legs' or the speaker's stop, an aircraft's return to launch), sent as its control sends it, or
 * for a channel that declares none but can stop (a program's run, a terminal), the driver's stop as the twin's stop
 * does it. `why`: the page lets go of the channel, so the note says why, and a line controller writes what stops it with
 * nobody left to resume it (`letGo`, gcode-drivers.js). `send` writes to the transport before its first await.
 * → { verb, note, send } | null: the channel has neither.
 */
function safingOf(b, why) {
    const spec = channelVerbs(b.channel).find(s => s.safing && !verbParams(s).length), key = b.unit.key;
    if (spec && b.session?.send) {
        const said = why ? l10n('workbench.ui.safing-why', ' (safing: {why})', { why }) : l10n('workbench.ui.safing', ' (safing)');
        return { verb: spec.verb, note: l10n('workbench.ui.said-on-key-id-value', '{said} on {key}.{id}{value}', { said: spec.verb, key, id: b.channel.id, value: said }), send: () => b.session.send({ kind: 'command', ...verbRecord(spec), ...(why ? { letGo: true } : {}) }, { keepalive: true }) };
    }
    if (b.session?.stop) {
        const bk = `${key}/${b.channel.id}`;
        return { verb: 'stop', note: why ? l10n('workbench.ui.stop-key-safing-why', 'Stop {key} (safing: {why}; the channel declares no safing verb)', { key: bk, why }) : l10n('workbench.ui.stop-key', 'Stop {key}', { key: bk }), send: () => { b.abort?.abort(); return b.session.stop(); } };
    }
    return null;
}
/**
 * Safe one bound channel: the note that names `by` is flushed, then the verb goes to the session. A recorder that
 * fails holds no safing back: the note stays in the stream, and the log says so. A failed verb is the result, never a
 * throw, so one channel keeps no other from its stop. A throw after the driver recorded the command, or no answer at
 * all, is a lost link: `state: unknown` is recorded (unless the driver did); any other throw is a refusal: nothing was
 * sent. An answer with `sent: false` wrote no bytes: its note is the error, so it is never reported as sent. Nothing
 * is retried. → { verb, reply?, error?, state? } | null (safingOf).
 * Host's form of the same rule: control.mjs safeOne.
 */
async function safeBinding(b, why, by = b.opener) {
    const step = safingOf(b, why);
    if (!step)
        return null;
    b.actor = by;
    // The note is in the stream's buffer, in order; only its flush may hang. The verb waits for the flush no longer than
    // SAFING_NOTE_MS and the answer no longer than SAFING_SEND_MS: a hung sink or port never holds back a stop.
    let late = null, noted = null;
    try {
        noted = b.writer.append({ src: 'operator', kind: 'note', text: `${by}: ${step.note}`, by });
        const flushed = Promise.resolve(b.writer.flush?.());
        flushed.catch(() => { });
        late = await boundedBy(flushed.then(() => null), SAFING_NOTE_MS, l10n('workbench.ui.note-not-flushed-within-ms', 'The note was not flushed within {ms} ms', { ms: SAFING_NOTE_MS }));
    }
    catch (e) {
        b.log.push(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: e.message }));
    }
    const before = b.writer.records.at(-1)?.seq ?? 0, noAnswer = l10n('workbench.ui.no-answer-within-ms-state-unknown', 'No answer within {ms} ms; state unknown', { ms: SAFING_SEND_MS });
    try {
        const reply = await boundedBy(Promise.resolve(step.send()), SAFING_SEND_MS, noAnswer, true);
        return reply?.sent === false ? { verb: step.verb, error: reply.note } : { verb: step.verb, reply: reply ?? null };
    }
    catch (e) {
        const since = b.writer.records.filter(r => r.seq > before);
        if (e.message !== noAnswer && !since.some(r => r.kind === 'command'))
            return { verb: step.verb, error: e.message };
        if (!since.some(r => r.kind === 'state' && r.status === 'unknown') && b.writer.sealedBy !== 'device' && b.channel.medium === 'records')
            try {
                // i18n-ignore: a physical-safety record, word for word as the host writes it (control.mjs safeOne)
                b.writer.append({ src: b.reality === 'simulation' ? 'sim' : 'device', kind: 'state', status: 'unknown', reason: `${step.verb} was sent, then: ${e.message}` });
            }
            catch (w) {
                b.log.push(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: w.message }));
            }
        return { verb: step.verb, error: e.message, state: 'unknown' };
    }
    finally {
        // The note was in the buffer before the verb; this line says its flush was late.
        if (late)
            try {
                b.writer.append({ src: 'operator', kind: 'note', ...(noted?.seq ? { of: noted.seq } : { text: `${by}: ${step.note}` }), by, late: true, reason: late });
            }
            catch { /* the writer is closed */ }
    }
}
const SAFING_NOTE_MS = 500, SAFING_SEND_MS = 2000;
/** The promise's value; on the bound, the reason (a value, or an error when `reject`). */
function boundedBy(p, ms, reason, reject = false) {
    let timer;
    const bound = new Promise((res, rej) => { timer = setTimeout(() => reject ? rej(Error(reason)) : res(reason), ms); });
    return Promise.race([p, bound]).finally(() => clearTimeout(timer));
}
/**
 * safeBinding while the page unloads: nothing after pagehide is awaited. The note goes in a keepalive append, then
 * the verb in the same tick, so its bytes reach the transport's writer before pagehide returns.
 */
function safeBindingNow(b, why) {
    const step = safingOf(b, why);
    if (!step)
        return;
    b.actor = b.opener;
    try {
        b.writer.append({ src: 'operator', kind: 'note', text: `${b.opener}: ${step.note}`, by: b.opener });
        b.writer.flushNow();
    }
    catch { /* unloading: the verb still goes */ }
    try {
        void step.send()?.catch?.(() => { });
    }
    catch { /* unloading */ }
}
/**
 * A physical channel the page let go of ends state unknown, after the driver's last record so no report follows it: a
 * held machine is not a known state, since nothing watches it now. A driver's own `state: unknown` is enough.
 */
function endUnknown(b, why) {
    if (b.reality !== 'physical' || !b.writer || b.writer.sealedBy === 'device' || b.channel.medium !== 'records' || b.writer.records.findLast(r => r.kind === 'state')?.status === 'unknown')
        return;
    try {
        b.writer.append({ src: 'device', kind: 'state', status: 'unknown', reason: l10n('workbench.ui.why-nothing-watches-the-device', '{why}; nothing watches the device now', { why }) });
    }
    catch (e) {
        b.log.push(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: e.message }));
    }
}
/**
 * Stop a unit (the world view's unit card, docs/devices.md § what you do with a device): safingOf on each channel of
 * the unit this page holds. Safing needs no grant beyond the unit's own, so the principal is this page's person, never
 * asked for a send grant. → [{ channel, verb, reply? , error? }]; [] when the page holds no channel of the unit.
 */
export async function stopUnit(worldId, uid) {
    const key = unitKey(worldId, uid), out = [];
    for (const [bk, b] of [...bindings].filter(([bk]) => bk.startsWith(`${key}/`))) {
        const done = await safeBinding(b, null, principal());
        if (done)
            out.push({ channel: bk.slice(key.length + 1), ...done });
    }
    ctx?.render?.();
    return out;
}
/** Records of a driving channel, readable: > sent, < said, = state, · note. */
function driveLine(r) {
    if (r.kind === 'command')
        return `> ${r.method ? `${r.method} ${JSON.stringify(r.params ?? {})}` : Object.entries(r).filter(([k]) => !['t', 'seq', 'src', 'kind'].includes(k)).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`;
    // A computer's reply says what an action changed (computer-use), what the overlay shows, or what the tree read.
    if (r.kind === 'reply' && r.verb) {
        const what = r.verb === 'annotate' ? (r.svg ? l10n('workbench.ui.drawn-on-frame', 'Drawn on {frame}', { frame: r.frame }) : l10n('workbench.ui.overlay-cleared', 'Overlay cleared'))
            : r.verb === 'elements' ? l10n('workbench.ui.read-count-elements', 'Read {count} elements', { count: r.count ?? 0 })
                : r.changed ? l10n('workbench.ui.changed-width-height-at-x-y', 'Changed {width}×{height} at {x},{y}', { width: r.region?.width ?? 0, height: r.region?.height ?? 0, x: r.region?.x ?? 0, y: r.region?.y ?? 0 }) : l10n('workbench.ui.no-change', 'No change');
        return `< ${r.verb} ${what}${r.settleMs !== undefined ? ` · ${l10n('workbench.ui.settled-in-ms-ms', 'Settled in {ms} ms', { ms: r.settleMs })}` : ''}`;
    }
    if (r.kind === 'reply')
        return `< #${r.id ?? ''} ${r.error ? `error ${r.error.message}` : JSON.stringify(r.result ?? {})}`;
    if (r.kind === 'state')
        return `= ${r.status}${r.url ? ' ' + r.url : ''}`;
    if (r.kind === 'evidence' && r.file)
        return `· ${l10n('workbench.ui.kept-file', 'Kept {file}', { file: r.file })}`;
    return `· ${r.text ?? r.kind}`;
}
/**
 * Driving a browser tab (cdp-tab) or a machine that moves: the session opens disarmed. Arming needs a standing grant
 * for the page's person (offered when missing); disarm (the driver's stop) is always one click. Every action is
 * recorded before it is sent. This view shows the frames that the tab yields; a click on them while armed clicks the tab.
 */
function controlCard(d, c, b, where, world) {
    const { render, act, toast } = ctx, s = b.session, cdp = c.format === 'cdp';
    const armed = () => s.armed ?? /^armed/.test(s.status ?? '');
    const badge = h('span', { class: 'badge' });
    const log = h('pre', { class: 'source-code selectable', style: { maxHeight: '200px', overflow: 'auto' } });
    const show = () => {
        badge.textContent = armed() ? l10n('workbench.ui.armed-commands-reach-the-real-value', 'ARMED · commands reach the real {value}', { value: cdp ? l10n('workbench.ui.computer', 'Computer') : l10n('workbench.ui.device', 'Device') }) : 'disarmed';
        badge.className = 'badge ' + (armed() ? 'warn' : 'neutral');
        log.textContent = b.writer.records.slice(-200).map(driveLine).join('\n') || l10n('workbench.ui.nothing-sent-yet', 'Nothing sent yet');
        log.scrollTop = log.scrollHeight;
    };
    show();
    const off = b.writer.subscribe(() => { if (!log.isConnected)
        return off(); show(); });
    const send = async (record) => { try {
        b.actor = principal();
        await s.send({ kind: 'command', ...record });
    }
    catch (e) {
        toast(e, true);
    } show(); };
    const arm = act(async () => {
        const { grant, principal: by } = await granted(d, c, world, 'arm');
        b.actor = by;
        await noteAction(b, by, l10n('workbench.ui.arm-key-id-value', 'Arm {key}.{id}{value}', { key: d.key, id: c.id, value: grant ? l10n('workbench.ui.under-grant-id', ' under grant {id}', { id: grant.id }) : '' }));
        await s.arm({ confirmed: true, unitKey: d.key, confirmedUnitKey: d.key, by });
        render();
    });
    const disarm = act(async () => { b.actor = principal(); await noteAction(b, b.actor, l10n('workbench.ui.stop-key-id', 'Stop {key}.{id}', { key: d.key, id: c.id })); await s.stop(); render(); });
    const example = { cdp: '{"verb":"type","text":"hello"}', 'servo-bus': JSON.stringify({ verb: 'goal', joints: Object.fromEntries((c.joints ?? []).slice(0, 1).map(j => [j.name, j.home ?? 2048])) }), 'drone-rc': '{"verb":"sticks","sticks":{"roll":128,"pitch":128,"throttle":0,"yaw":128}}', 'hid-control': '{"verb":"moveTo","x":0.5,"y":0.5}' }[c.format] ?? '{"verb":"click","x":100,"y":200}';
    const action = h('input', { type: 'text', placeholder: example, spellcheck: false, 'aria-label': l10n('workbench.ui.id-action-input-events-json', '{id} action (input-events JSON)', { id: c.id }), style: { fontFamily: 'monospace', flex: '1' } });
    const sendAction = act(async () => {
        let record;
        try {
            record = JSON.parse(action.value || example);
        }
        catch {
            throw Error(l10n('workbench.ui.an-action-is-json-e-g', 'An action is JSON, e.g. {example}', { example }));
        }
        await send(record);
    });
    const parts = [h('h3', {}, l10n('workbench.ui.id-drive', '{id} · drive', { id: c.id }), ' ', badge),
        notice(cdp ? l10n('workbench.ui.observing-the-tab-screenshots-video-takes', 'Observing the tab (screenshots, video) takes the connect click; driving it takes arming.') : l10n('workbench.ui.this-moves-real-hardware-arm-only', 'This moves real hardware. Arm only while you watch it, with a way to cut power; stop disarms at once.'), armed() ? 'warn' : 'muted'),
        h('div', { class: 'toolbar' }, armed() ? button(l10n('workbench.ui.disarm', 'Disarm'), disarm, { class: 'primary', title: l10n('workbench.ui.stop-disarm-now-and-cut-short', 'Stop: disarm now and cut short an action in flight') }) : button(l10n('workbench.ui.arm', 'Arm'), arm, { class: 'primary', title: l10n('workbench.ui.arms-at-once-under-your-standing', 'Arms at once under your standing grant on this unit; offers to make one when you hold none') }))];
    if (cdp) {
        const url = h('input', { type: 'url', placeholder: 'https://…', 'aria-label': l10n('workbench.ui.address', 'Address'), style: { flex: '1' } });
        parts.push(h('div', { class: 'toolbar' }, button(l10n('workbench.ui.screenshot', 'Screenshot'), () => void send({ verb: 'screenshot' }), { title: l10n('workbench.ui.observe-capture-the-tab-once', 'Observe: capture the tab once') }), button(l10n('workbench.ui.video-on', 'Video on'), () => void send({ verb: 'screencast', on: true })), button(l10n('workbench.ui.video-off', 'Video off'), () => void send({ verb: 'screencast', on: false }))),
            h('div', { class: 'toolbar' }, url, button(l10n('workbench.ui.navigate', 'Navigate'), () => void send({ verb: 'navigate', url: url.value }), { disabled: !armed() })));
    }
    parts.push(runsPrograms(c, b) ? null : verbControls(d, c, b, world), h('div', { class: 'toolbar' }, action, button(l10n('workbench.ui.send', 'Send'), sendAction, { disabled: !armed() })));
    if (b.frames) {
        const canvas = b.frames.canvas;
        canvas.className = 'ev-video';
        canvas.style.cursor = armed() ? 'crosshair' : 'default';
        canvas.onclick = ev => { const at = armed() && b.frames.toSource(ev); if (at)
            void send({ verb: 'click', ...at }); };
        parts.push(canvas);
    }
    return h('div', { class: 'card' }, ...parts);
}
/** The keys a person's keystroke on the live view sends as a key combo (everything else printable is typed). */
const COMBO_KEYS = { Enter: 'enter', Tab: 'tab', Escape: 'escape', Backspace: 'backspace', Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', Insert: 'insert', ' ': 'space' };
for (let i = 1; i <= 12; i++)
    COMBO_KEYS[`F${i}`] = `f${i}`;
/** A keydown → one computer-use action ({ verb: 'type' | 'key' }), or null for a lone modifier. */
export function keyAction(ev) {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key))
        return null;
    const mods = [ev.ctrlKey && 'ctrl', ev.altKey && 'alt', ev.metaKey && 'super'].filter(Boolean);
    if (!mods.length && ev.key.length === 1 && ev.key !== ' ')
        return { verb: 'type', text: ev.key };
    const key = COMBO_KEYS[ev.key] ?? (ev.key.length === 1 ? ev.key.toLowerCase() : null);
    return key ? { verb: 'key', key: [...mods, ...(ev.shiftKey && ev.key.length !== 1 ? ['shift'] : []), key].join('+') } : null;
}
/** How often the live view asks for a frame while watched (2 a second; an unchanged screen sends nothing). */
const WATCH_MS = 500;
/** What a person can draw on the computer's screen from here: a `.draw.tsx` (the overlay is code, never pixels). */
const OVERLAY_EXAMPLE = 'export default () => (\n  <drawing width={1280} height={720}>\n    <layer name="hint">\n      <rect x={420} y={300} w={220} h={64} fill="none" strokeColor="#ff2d55" strokeWidth={4} />\n      <text x={420} y={262} text="look here" size={24} fill="#ff2d55" />\n    </layer>\n  </drawing>\n);';
/**
 * Watching and taking over a computer (format computer-use, the local host's computer driver; docs/computer-use.md).
 * The live view is the computer's frames (a screenshot is sensing: it needs the grant that connected the channel,
 * never arming). Watching asks for a frame twice a second and names the frame it shows; the host answers `unchanged`
 * with no pixels while the screen still shows it, so an unchanged frame is neither sent nor drawn again. Taking over
 * (`take_over`) arms under the person's standing grant and pauses every agent on this computer until the person hands
 * back: then a click, a double click, a right click, the wheel and keys on the live view become actions in the
 * frame's pixels, each recorded before it is sent. Stop disarms, releases what an action held and clears the overlay;
 * the agents stay paused until hand back. The live view shows the overlay as the screen
 * shows it; the overlay preview (off unless the person turns it on) draws the last drawing's own record over it, for
 * when the screen cannot show it.
 */
function computerCard(d, c, b, where, world) {
    const { render, act, toast } = ctx, s = b.session;
    const armed = () => s.armed ?? /^armed/.test(s.status ?? '');
    // Whether the computer is taken over: the host's status for this session says it (its driver holds the take-over).
    const takenOver = () => / · taken over by /.test(s.status ?? '');
    const badge = h('span', { class: 'badge' });
    const log = h('pre', { class: 'source-code selectable', style: { maxHeight: '160px', overflow: 'auto' } });
    const info = h('small', { class: 'muted', 'aria-live': 'polite' });
    const preview = h('img', { alt: '', 'aria-hidden': 'true', class: 'computer-overlay-preview', style: { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', display: 'none' } });
    const lastDrawing = () => [...b.writer.records].reverse().find(r => r.kind === 'reply' && r.verb === 'annotate');
    const show = () => {
        badge.textContent = armed() ? l10n('workbench.ui.armed-your-input-reaches-this-computer', 'ARMED · your input reaches this computer') : b.watching ? l10n('workbench.ui.watching', 'Watching') : l10n('workbench.ui.disarmed', 'Disarmed');
        badge.className = 'badge ' + (armed() ? 'warn' : 'neutral');
        log.textContent = b.writer.records.slice(-200).map(driveLine).join('\n') || l10n('workbench.ui.nothing-sent-yet', 'Nothing sent yet');
        log.scrollTop = log.scrollHeight;
        const drawn = lastDrawing();
        if (drawn?.svg) {
            preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn.svg)}`;
            preview.style.display = b.showOverlay === true ? 'block' : 'none';
        }
        else
            preview.style.display = 'none';
        const f = b.frames?.last;
        info.textContent = f ? l10n('workbench.ui.frame-width-height-coordinates-are-its', 'Frame {width}×{height} · coordinates are its pixels', { width: f.width, height: f.height }) : l10n('workbench.ui.no-frame-yet-watch-or-take', 'No frame yet: watch, or take a screenshot');
    };
    show();
    const off = b.writer.subscribe(() => { if (!log.isConnected)
        return off(); show(); });
    const send = async (record) => { try {
        b.actor = principal();
        await s.send({ kind: 'command', ...record });
    }
    catch (e) {
        toast(e, true);
    } show(); };
    // Watching: a frame twice a second while the channel stays connected (a re-render keeps it going). Each request names
    // the frame shown; the host sends pixels only when the screen changed.
    const watch = on => {
        clearInterval(b.watching);
        b.watching = null;
        if (on)
            b.watching = setInterval(() => { if (bindings.get(`${d.key}/${c.id}`) !== b) {
                clearInterval(b.watching);
                b.watching = null;
                return;
            } if (!s.busy)
                // One frame request at a time: the next waits for the one in flight (its own promise, never a flag).
                b.shot ??= s.send({ verb: 'screenshot', ...(b.shown ? { since: b.shown } : {}) }).then(r => { b.shown = r?.frame?.id ?? b.shown; }, e => b.log.push(`! ${e.message}`)).finally(() => { b.shot = null; });
            }, WATCH_MS);
        render();
    };
    const arm = act(async () => {
        const { grant, principal: by } = await granted(d, c, world, 'arm');
        b.actor = by;
        await noteAction(b, by, l10n('workbench.ui.take-over-key-id-value', 'Take over {key}.{id}{value}', { key: d.key, id: c.id, value: grant ? l10n('workbench.ui.under-grant-id', ' under grant {id}', { id: grant.id }) : '' }));
        await s.send({ kind: 'command', verb: 'take_over', confirmed: true, confirmedUnitKey: d.key, by });
        if (!b.watching)
            watch(true);
        render();
    });
    const handBack = act(async () => { b.actor = principal(); await noteAction(b, b.actor, l10n('workbench.ui.hand-back-key-id', 'Hand back {key}.{id}', { key: d.key, id: c.id })); await s.send({ kind: 'command', verb: 'hand_back' }); render(); });
    const stop = act(async () => { b.actor = principal(); await noteAction(b, b.actor, l10n('workbench.ui.stop-key-id', 'Stop {key}.{id}', { key: d.key, id: c.id })); await s.stop(); render(); });
    const code = h('textarea', { rows: 7, spellcheck: false, 'aria-label': l10n('workbench.ui.overlay-drawing-code-draw-tsx', 'Overlay drawing (code: a .draw.tsx)'), style: { fontFamily: 'monospace', width: '100%' } });
    code.value = b.overlayCode ?? OVERLAY_EXAMPLE;
    code.oninput = () => { b.overlayCode = code.value; };
    const parts = [h('h3', {}, l10n('workbench.ui.id-computer', '{id} · computer', { id: c.id }), ' ', badge),
        notice(l10n('workbench.ui.this-is-the-screen-of-the', 'This is the screen of the connected computer. Watching needs only the connection; taking over sends your clicks and keys to it. Take over only while you watch it.'), armed() ? 'warn' : 'muted'),
        takenOver() ? h('div', { class: 'notice warn computer-taken-over' }, l10n('workbench.ui.you-have-taken-over-this-computer', 'You have taken over this computer: the agents on it are paused until you hand back.')) : null,
        h('div', { class: 'toolbar' },
            b.watching ? button(l10n('workbench.ui.pause', 'Pause'), () => watch(false), { title: l10n('workbench.ui.stop-refreshing-the-live-view', 'Stop refreshing the live view') }) : button(l10n('workbench.ui.watch', 'Watch'), () => watch(true), { title: l10n('workbench.ui.refresh-the-live-view-twice-a', 'Refresh the live view twice a second, only when the screen changed (no arming)') }),
            button(l10n('workbench.ui.screenshot', 'Screenshot'), () => void send({ verb: 'screenshot' }), { title: l10n('workbench.ui.one-frame-now', 'One frame now') }),
            armed() ? button(l10n('workbench.ui.stop', 'Stop'), stop, { class: 'primary', title: l10n('workbench.ui.stop-disarm-release-held-keys-and', 'Stop: disarm, release held keys and buttons, clear the overlay') }) : button(l10n('workbench.ui.take-over', 'Take over'), arm, { class: 'primary', title: l10n('workbench.ui.arms-at-once-under-your-standing-pauses', 'Arms at once under your standing grant on this unit and pauses the agents on this computer; offers to make a grant when you hold none') }),
            takenOver() ? button(l10n('workbench.ui.hand-back', 'Hand back'), handBack, { title: l10n('workbench.ui.hand-back-disarm-and-let-the', 'Hand back: disarm, and let the agents on this computer act again') }) : null,
            h('label', { class: 'muted' }, checkbox({ checked: b.showOverlay === true, onchange: e => { b.showOverlay = e.target.checked; show(); } }), ' ', l10n('workbench.ui.show-the-overlay-preview', 'Show the overlay preview')),
            info)];
    if (b.frames) {
        const canvas = b.frames.canvas;
        canvas.className = 'ev-video';
        canvas.tabIndex = 0;
        canvas.setAttribute('aria-label', l10n('workbench.ui.live-view-of-the-computer-s', 'Live view of the computer\'s screen'));
        canvas.style.cursor = armed() ? 'crosshair' : 'default';
        const at = ev => armed() && b.frames.toSource(ev);
        canvas.onclick = ev => { const p = at(ev); if (p && ev.detail === 1)
            void send({ verb: 'click', ...p }); };
        canvas.ondblclick = ev => { const p = at(ev); if (p)
            void send({ verb: 'double_click', ...p }); };
        canvas.oncontextmenu = ev => { const p = at(ev); if (p) {
            ev.preventDefault();
            void send({ verb: 'right_click', ...p });
        } };
        canvas.onwheel = ev => { const p = at(ev); if (p) {
            ev.preventDefault();
            void send({ verb: 'scroll', ...p, dy: Math.sign(ev.deltaY) * Math.min(10, Math.max(1, Math.round(Math.abs(ev.deltaY) / 100))) });
        } };
        canvas.onkeydown = ev => { if (!armed())
            return; const a = keyAction(ev); if (a) {
            ev.preventDefault();
            void send(a);
        } };
        parts.push(h('div', { class: 'computer-live', style: { position: 'relative' } }, canvas, preview));
    }
    // Every render builds the card again; the overlay's section stays as the person left it.
    parts.push(h('details', { open: !!b.overlayOpen, onToggle: e => { b.overlayOpen = e.target.open; } }, h('summary', {}, l10n('workbench.ui.draw-on-the-screen-overlay', 'Draw on the screen (overlay)')),
        notice(l10n('workbench.ui.the-overlay-is-code-a-drawing', 'The overlay is code: a <drawing> in the frame\'s pixels, never an image. It is click-through and off unless this run or settings.json computer.overlay turns it on.'), 'muted'),
        code,
        h('div', { class: 'toolbar' }, button(l10n('workbench.ui.draw-on-the-screen', 'Draw on the screen'), () => void send({ verb: 'annotate', code: code.value, ttlMs: 15000 })), button(l10n('workbench.ui.clear', 'Clear'), () => void send({ verb: 'annotate' })))));
    // Learning a task from the person's own runs (local-host/computer-trajectory.mjs): five runs of what they do on the
    // live view are frozen into a chain in this folder's skills/. A chain replays only what it learned and stops on a
    // surprise; the person's own answer is the verdict on it, and the host never claims more than the chain's end.
    const learnt = b.learn ??= { runs: [], recording: null, chains: [], frozen: null, played: null };
    const task = h('input', { type: 'text', value: b.learnGoal ?? '', placeholder: l10n('workbench.ui.e-g-click-save', 'e.g. click Save'), 'aria-label': l10n('workbench.ui.the-task-you-are-showing', 'The task you are showing'), style: { flex: '1' } });
    task.oninput = () => { b.learnGoal = task.value; };
    // A run's args are structured values, one `name=value` per line: the chain takes them as its args and is played
    // with new values for the same names. The task's words above only label the run; nothing reads them.
    const runArgs = h('textarea', { rows: 2, value: b.learnArgs ?? '', placeholder: l10n('workbench.ui.args-one-name-value-per-line', 'Args, one name=value per line (word=cat)'), 'aria-label': l10n('workbench.ui.the-values-this-run-uses', 'The values this run uses'), style: { flex: '1' } });
    runArgs.oninput = () => { b.learnArgs = runArgs.value; };
    const argsOf = text => Object.fromEntries(String(text ?? '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const at = line.indexOf('=');
        return at > 0 ? [line.slice(0, at).trim(), line.slice(at + 1).trim()] : [line, ''];
    }));
    const chainName = h('input', { type: 'text', value: b.learnName ?? '', placeholder: l10n('workbench.ui.chain-name-e-g-save', 'Chain name, e.g. save'), 'aria-label': l10n('workbench.ui.the-chain-s-name', 'The chain’s name') });
    chainName.oninput = () => { b.learnName = chainName.value; };
    const playArgs = b.learnPlayArgs ??= {};
    const chainArgInputs = c => (c.args ?? []).map(k => {
        const input = h('input', { type: 'text', value: playArgs[c.name]?.[k] ?? '', placeholder: k, 'aria-label': l10n('workbench.ui.arg-of-chain', '{arg} of {name}', { arg: k, name: c.name }), 'data-chain-arg': `${c.name}.${k}` });
        input.oninput = () => { (playArgs[c.name] ??= {})[k] = input.value; };
        return input;
    });
    const learntLine = h('small', { class: 'muted', 'aria-live': 'polite' });
    const learntButtons = h('div', { class: 'toolbar' });
    const trajectory = (op, extra = {}) => fetch(`/devices/${s.id}/trajectory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '', ...(ctx.folderHeader?.() ?? {}) },
        body: JSON.stringify({ op, ...extra }),
    }).then(async r => { if (!r.ok)
        throw Error(await r.text()); return r.json(); });
    // `fields` is read when the person clicks, never when the button was drawn: the task is what the field says then.
    const asked = (op, fields = {}) => act(async () => {
        try {
            const out = await trajectory(op, typeof fields === 'function' ? fields() : fields);
            // A new run or a new recording is new evidence: what the last one froze or played no longer describes it.
            if (op === 'start' || op === 'finish')
                Object.assign(learnt, { frozen: null, played: null });
            Object.assign(learnt, out);
        }
        catch (e) {
            toast(e, true);
        }
        render();
    });
    const learnPaint = () => {
        const runs = learnt.runs?.length ?? 0;
        const played = learnt.played;
        learntLine.textContent = learnt.recording
            ? l10n('workbench.ui.recording-goal-steps', 'Recording “{goal}” · {steps} steps', { goal: learnt.recording.goal, steps: learnt.recording.steps })
            : played
                ? played.reachedTerminal
                    ? l10n('workbench.ui.the-chain-reached-its-end', 'The chain reached its end after {steps} steps: did it work?', { steps: played.steps })
                    : l10n('workbench.ui.the-chain-stopped-after', 'The chain stopped after {steps} steps: {why}', { steps: played.steps, why: played.handoff?.why ?? '' })
                : learnt.frozen
                    ? l10n('workbench.ui.frozen-as-file', 'Frozen as {file}', { file: learnt.frozen.file })
                    : runs >= 5
                        ? l10n('workbench.ui.five-runs-make-a-chain', 'Five runs make a chain')
                        : l10n('workbench.ui.runs-of-five', 'Runs: {count} of five', { count: runs });
        learntButtons.replaceChildren(...[
            learnt.recording ? button(l10n('workbench.ui.the-task-worked', 'The task worked'), asked('finish', { ok: true }), { class: 'primary', title: l10n('workbench.ui.keep-this-run-you-say-it-worked', 'Keep this run: you say it worked') }) : null,
            learnt.recording ? button(l10n('workbench.ui.it-did-not-work', 'It did not work'), asked('finish', { ok: false })) : null,
            !learnt.recording && runs >= 5 ? chainName : null,
            !learnt.recording && runs >= 5 ? button(l10n('workbench.ui.freeze-the-chain', 'Freeze the chain'), asked('freeze', () => ({ name: chainName.value.trim() })), { class: 'primary', title: l10n('workbench.ui.freeze-these-runs-into-a-chain', 'Freeze these runs into a chain in this folder’s skills/') }) : null,
            !learnt.recording ? button(l10n('workbench.ui.record-a-run', 'Record a run'), asked('start', () => ({ goal: task.value, args: argsOf(runArgs.value) })), { disabled: !armed(), ...(runs ? {} : { class: 'primary' }) }) : null,
            ...(learnt.chains ?? []).map(c => h('span', { class: 'toolbar', 'data-chain': c.name }, ...chainArgInputs(c), button(l10n('workbench.ui.play', 'Play'), asked('play', () => ({ name: c.name, args: Object.fromEntries((c.args ?? []).map(k => [k, String(playArgs[c.name]?.[k] ?? '').trim()])) })), { disabled: !armed(), title: l10n('workbench.ui.play-chain-name-args', 'Play {name}({args}) · {nodes} states', { name: c.name, args: (c.args ?? []).join(', '), nodes: c.nodes }) }))),
        ].filter(Boolean));
    };
    learnPaint();
    if (!b.learnRead) {
        b.learnRead = true;
        void trajectory('chains').then(out => { Object.assign(learnt, out); render(); }, () => null);
    }
    parts.push(h('details', { open: !!b.learnOpen, onToggle: e => { b.learnOpen = e.target.open; } },
        h('summary', {}, l10n('workbench.ui.learn-this-task', 'Learn this task')),
        notice(l10n('workbench.ui.show-this-task-five-times', 'Show this task five times: press record a run, do it on the live view, then say whether it worked. Five runs freeze into a chain in this folder’s skills/, and the chain replays with no model call. Take the computer over first: your actions are the run.'), 'muted'),
        h('div', { class: 'toolbar' }, task),
        h('div', { class: 'toolbar' }, runArgs),
        ...(learnt.rejected ?? []).slice(0, 3).map(r => notice(l10n('workbench.ui.a-skill-in-skills-did-not-read', 'A skill in this folder’s skills/ did not read: {name} ({why}), so it is not offered.', { name: r.name, why: r.reason }), 'warn')),
        learntButtons, learntLine));
    parts.push(log, where);
    return h('div', { class: 'card devices-computer' }, ...parts);
}
/**
 * An agent's action on a channel that this page holds (page drivers: serial, Bluetooth, media). The local host asks for
 * it after it checks the agent's grant (local-host/control.mjs). The page is the stream's one recorder: it records the
 * action with the agent as `by` before it is sent, and it retries nothing. `op`: identify | hold | join | part | arm | run | send | stop | safe | read | note | release.
 * `join` moves the channel's recording into a run the host is home of (an agent's thread), `part` back into this page's own run.
 * `identify` records nothing: the host compares what the port says before an agent's open leaves any record here.
 * `read` with `fresh` reads the device first, where its driver reads. `note` records what the host is about to do itself
 * (a re-zero proposal, control.mjs zeros): this page is the stream's recorder, so the note comes here first.
 * `safe` is a stop of the unit: safeBinding's answer comes back as a value, so the host tells a refusal (`error`) from
 * a lost link (`state: unknown`, or an ask that gets no answer).
 */
export async function relayAction({ world: worldId, unit: uid, channel: channelId, reality = null, principal: by, op, args = {}, proposal = null, identity = null }) {
    // The binding of the unit (its key is the world's address and its uid, streams.js unitKey) and channel. The page
    // relays only real hardware (a page driver): a binding in another reality than the one asked is not held.
    const key = `${unitKey(worldId, uid)}/${channelId}`, b = bindings.get(key);
    const held = !!b?.session && b.adapter !== 'simulate' && !!b.writer?.records && (!reality || b.reality === reality);
    const linkOf = () => ({ linkStatus: b?.session?.status ?? b?.status ?? null, armed: b?.session?.armed ?? null });
    if (op === 'identify') {
        if (!held)
            return { held: false };
        const said = b.session.identity?.();
        return said ? { held: true, identity: said } : { held: true, why: l10n('workbench.ui.this-port-does-not-say-what-it', 'This port does not say what it is') };
    }
    if (op === 'hold') {
        if (!held)
            return { held: false };
        if (identity)
            await noteAction(b, by, l10n('workbench.ui.opens-this-channel-device-identity', 'Opens this channel; device identity {identity}', { identity }));
        const run = b.run;
        // The approved proposal the agent acts under (the host checked it: approved, asks for this world, a person's
        // grant for this agent): the page's run names it from now on, and the stream says from when.
        if (proposal) {
            const file = run?.runFile;
            if (!file)
                return { held: true, refused: l10n('workbench.ui.this-page-s-run-of-the-world-is-not', 'This page\'s run of the world is not recorded, so it cannot name the proposal') };
            const named = run.run.proposal ? resolveRef(file, run.run.proposal) : null;
            if (named && named !== proposal)
                return { held: true, refused: l10n('workbench.ui.this-page-s-run-id-acts-under-named', 'This page\'s run {id} acts under {named}', { id: run.id, named }) };
            if (!named) {
                await run.amend({ proposal: refFrom(file, proposal) });
                await noteAction(b, by, l10n('workbench.ui.acts-under-the-proposal-proposal', 'Acts under the proposal {proposal}', { proposal }));
            }
        }
        return { held: true, status: b.session.status ?? b.status, armed: b.session.armed ?? null, driver: b.adapter, run: run?.id ?? null, stream: b.writer.paths.dir, replica: replicaId(), ...(proposal ? { proposal } : {}) };
    }
    // The host holds a run of this world (an agent's thread) and is its home: the channel's streams go there from now on.
    if (op === 'join') {
        if (!held)
            return { joined: false, refused: `this page does not hold ${uid}.${channelId}` }; // i18n-ignore: read by the host and its agents
        return joinRun(b, by, args);
    }
    // The run the page records in for the host closes, or the host stops: the channel goes back to the page's own run.
    if (op === 'part')
        return b?.run instanceof MemberWriter && b.run.address === args.run ? partRun(b, String(args.reason ?? '')) : { parted: false };
    // i18n-ignore: a physical-state message read by agents over the relay, word for word (domain/world/errors.js)
    const notHeld = `this page no longer holds ${uid}.${channelId}; the person disconnected it (its state is unknown until it is connected again)`;
    if (op === 'safe') {
        if (!held)
            return { error: notHeld };
        const done = await safeBinding(b, null, by);
        ctx?.render?.();
        return { ...linkOf(), ...(done ?? { none: true }) };
    }
    if (!held)
        throw Error(notHeld);
    const s = b.session, theUnit = unitKey(worldId, uid);
    const say = what => ctx?.toast?.(`${by}: ${what} ${uid}.${channelId}`);
    if (op === 'read') {
        if (args.fresh)
            await s.read?.();
        const after = Number(args.after) || 0, limit = Math.min(1000, Number(args.limit) || 200);
        const out = { ...linkOf(), busy: !!s.busy, records: b.writer.records.filter(r => r.seq > after).slice(-limit), logs: b.log.slice(-50) };
        if (b.output)
            out.output = { text: plainText(joinBytes(b.output).slice(-4096)) };
        return out;
    }
    if (op === 'note') {
        await noteAction(b, by, String(args.text), args.extra);
        return linkOf();
    }
    if (op === 'release') {
        ctx?.log?.(l10n('workbench.ui.by-let-go-of-uid-channelid', '{by} let go of {uid}.{channelId}; the connection stays open here', { by, uid, channelId }));
        return { released: true };
    }
    b.actor = by;
    try {
        if (op === 'arm') {
            if (!s.arm)
                return { armed: null, reason: l10n('workbench.ui.value-has-no-arming-gate-its', '{value} has no arming gate; its own interlocks apply', { value: b.driver?.label ?? b.adapter }) };
            await noteAction(b, by, l10n('workbench.ui.arm-unitkey-under-a-standing-grant', 'Arm {unitKey} under a standing grant', { unitKey: theUnit }));
            say(l10n('workbench.ui.armed', 'Armed'));
            const r = await s.arm({ confirmed: true, unitKey: theUnit, confirmedUnitKey: theUnit, by });
            return { ...linkOf(), ...r };
        }
        if (op === 'send') {
            if (!s.send)
                throw Error(l10n('workbench.ui.value-takes-programs-not-single-commands', '{value} takes programs, not single commands', { value: b.driver?.label ?? b.adapter }));
            await noteAction(b, by, l10n('workbench.ui.send-slice', 'Send {slice}', { slice: JSON.stringify(args.record).slice(0, 300) }));
            const r = await s.send(args.record?.kind ? args.record : { kind: 'command', ...args.record });
            return { ...linkOf(), result: r ?? {} };
        }
        // An agent's request_frame on a camera this page holds: the same askFrame a press here runs (requestFrame).
        if (op === 'frame')
            return { ...linkOf(), ...await requestFrame(b, by, { expedite: args.expedite === true }) };
        if (op === 'stop') {
            await noteAction(b, by, l10n('workbench.ui.stop-unitkey', 'Stop {unitKey}', { unitKey: theUnit }));
            say(l10n('workbench.ui.stopped', 'Stopped'));
            b.abort?.abort();
            return { ...linkOf(), result: (await s.stop?.()) ?? { stopped: true } };
        }
        if (op === 'run') {
            if (!s.run)
                throw Error(l10n('workbench.ui.value-does-not-run-programs', '{value} does not run programs', { value: b.driver?.label ?? b.adapter }));
            if (s.busy)
                throw Error(l10n('workbench.ui.a-program-is-already-running-on', 'A program is already running on this channel'));
            admitProgram(b, args.program);
            const text = String(args.program ?? ''), name = args.name ?? 'program.gcode';
            await b.writer.input(name, new TextEncoder().encode(text));
            // The note names the program (`program`): a twin that follows this channel counts the program's lines from it.
            await noteAction(b, by, l10n('workbench.ui.run-value-on-unitkey-standing-grant', 'Run {value} on {unitKey} (standing grant; no per-action confirmation)', { value: args.name ?? `a ${text.split('\n').length}-line program`, unitKey: theUnit }), { program: name });
            say(l10n('workbench.ui.is-running-a-program-on', 'is running a program on'));
            b.abort = new AbortController();
            b.status = 'running';
            b.program = text;
            b.filename = name;
            const started = s.run(text, { signal: b.abort.signal, confirmed: true, unitKey: theUnit, confirmedUnitKey: theUnit, by, onProgress: p => { b.progress = p; } });
            const settled = started.then(r => ({ done: true, result: r ?? {} }), e => ({ done: true, error: e }));
            void settled.then(r => { b.interrupted = !!r.error; b.status = r.error ? l10n('workbench.ui.interrupted-state-unknown-2', 'Interrupted · state unknown') : r.result.status ?? 'done'; ctx?.render?.(); });
            ctx?.render?.();
            const first = await Promise.race([settled, new Promise(r => setTimeout(() => r({ done: false }), Number(args.waitMs) || 1500))]);
            if (first.done && first.error)
                throw first.error;
            return first.done ? first.result : { status: 'running', note: l10n('workbench.ui.the-program-is-still-running-follow', 'The program is still running; follow it with read_channel (state is the device\'s own report, never assumed)') };
        }
        // i18n-ignore: read by agents over the relay
        throw Error(`unknown relay action ${op}`);
    }
    finally {
        ctx?.render?.();
    }
}
/**
 * The digital twin's door (docs/wave-g.md, owner decision 2): what the 3D app's CAM and slicing modes read and do on a
 * unit that runs programs. Units are listed by their channels (a channel that takes a program: `run` in its driver's
 * session, i.e. G-code and print-job formats), never by their kind of machine.
 *   see(key)                         a document names this unit: its design is shown as a world, so units() lists it
 *   units()                          [{ key, world, worldName, physical, uid, name, channels: [{ id, format, dialect, bound, busy, homed }] }]
 *   records(key, channel)            the open stream's records (live, in memory), or null when it is not open here
 *   subscribe(key, channel, fn)      fn() on every record; → unsubscribe (a no-op when the stream is not open)
 *   run({ key, channel, program, name })   runs a program: a simulated channel opens first (the simulator only);
 *                                    a physical one must be connected in the devices app and needs a standing grant
 *                                    for this page's person (granted: the offer to make one shows there). The note
 *                                    that names the program and its principal is written BEFORE its first line.
 *                                    A refusal that the unit's home cures says `home: true`.
 *   home(key, channel)               the unit's homing verb, whose answer reads the work offset: noted first, and on a
 *                                    physical unit under a standing grant. Only ever the person's own press.
 *   stop(key, channel)               the safing verb: always allowed, recorded first
 */
const TWIN_FORMATS = new Set(['gcode-chat', 'print-job', 'linuxcnc-rsh']);
/**
 * Whether a program on the channel can be held to its travel now (admission.js lineReach `placed`): true, false (it
 * needs the unit's home and read first), or null: the channel is not held to a place (no declared travel, no homing
 * verb, a print-job host), or its gate is on the local host, which says so only when it refuses a run.
 */
function homedOf(b, c) {
    if (!c.programLimits?.length || c.format === 'print-job' || !channelVerbs(c).some(v => v.verb === 'home'))
        return null;
    if (!b)
        return false;
    const reach = b.reaches?.get(c.id);
    return reach ? reach.placed() : null;
}
/** The channel a twin acts on: a simulated unit's opens here (the simulator only); a physical one must be connected. */
async function twinBinding(key, channel) {
    const { d, world } = twinUnit(key), c = d.channels.find(x => x.id === channel);
    if (!c)
        throw Error(l10n('workbench.ui.key-has-no-channel-channel', '{key} has no channel {channel}', { key, channel }));
    let b = bindings.get(`${key}/${channel}`);
    if (!b && !d.physical) {
        await bind(d, c, world, 'simulation');
        b = bindings.get(`${key}/${channel}`);
    }
    if (!b)
        throw Error(l10n('workbench.ui.key-channel-is-not-connected-connect-app', '{key}.{channel} is not connected: connect it in the devices app first (a physical channel is opened by one explicit click there)', { key, channel }));
    return { d, world, c, b };
}
function twinUnit(key) {
    const units = deviceUnits(ctx.worldSet(), ctx.defs());
    const d = units.find(u => u.key === key);
    if (!d)
        throw Error(l10n('workbench.ui.no-unit-key-in-this-folder', 'No unit {key} in this folder', { key }));
    return { d, world: ctx.worldSet().worlds.find(w => w.id === d.world) };
}
/**
 * The follower end of a digital twin (twin-follow.js, docs/follow.md § scene): a unit's servo bus in the world's
 * simulated run, opened here in the simulator when it is not bound yet. A channel bound to hardware here is refused:
 * the twin never reaches it. → { channel, calibration, latest() → { t, angles } | null, goal(angles, by), note(text, by) };
 * each goal is noted with its principal and flushed before the simulator gets it, as any verb.
 */
export async function twinFollower(worldId, uid, channelId) {
    const key = unitKey(worldId, uid), { d, world } = twinUnit(key);
    const c = channelId ? d.channels.find(x => x.id === channelId) : d.channels.filter(x => x.format === 'servo-bus').length === 1 ? d.channels.find(x => x.format === 'servo-bus') : null;
    if (!c)
        throw Error(l10n('workbench.ui.key-has-no-channel-channel', '{key} has no channel {channel}', { key, channel: channelId ?? 'servo-bus' }));
    let b = bindings.get(`${key}/${c.id}`);
    if (b && b.adapter !== 'simulate')
        throw Error(l10n('workbench.ui.twin-follow-bound-to-hardware', '{key}.{channel} is connected to its hardware in this page: the twin follows only in the simulator', { key, channel: c.id }));
    if (!b) {
        await bind(d, c, world, 'simulation');
        b = bindings.get(`${key}/${c.id}`);
    }
    const calibration = d.calibrationAddress && c.format === 'servo-bus' ? calibrationRead(d).applied ?? null : null, frames = jointAngles(c, calibration);
    return {
        channel: c, calibration, run: () => b.run?.id ?? null,
        latest: () => newestAngles(b.writer.records, frames),
        async goal(angles, by) {
            const { reply } = await sendVerb(b, by, key, { verb: 'goal' }, { verb: 'goal', angles });
            return reply;
        },
        note: (text, by) => noteAction(b, by, text, { policy: by })
    };
}
export const twin = {
    /**
     * A document names the unit `key` (a CAM setup's `runsOn`). A unit of a design is one of the units here once the
     * shell shows that design as a world: resolves when it is read, and `units()` lists it then.
     */
    async see(key) {
        const at = String(key ?? '').slice(0, String(key ?? '').lastIndexOf('#'));
        if (ctx?.showDesign && simulatedOnly({ address: at }) && !ctx.worldSet().worlds.some(w => w.id === at))
            await ctx.showDesign(at);
    },
    units() {
        if (!ctx)
            return [];
        const set = ctx.worldSet(), defs = ctx.defs();
        return deviceUnits(set, defs).map(d => ({ key: d.key, world: d.world, worldName: set.worlds.find(w => w.id === d.world)?.name ?? d.world, physical: d.physical, uid: d.uid, name: d.name, position: d.position ?? null,
            channels: d.channels.filter(c => TWIN_FORMATS.has(c.format) && takesProgram(bindingFor(c, d.physical ? 'physical' : 'simulation', d).adapter)).map(c => { const b = bindings.get(`${d.key}/${c.id}`); return { id: c.id, format: c.format, dialect: c.dialect ?? null, bound: !!b, busy: !!b?.session?.busy, simulated: b?.adapter === 'simulate' || !d.physical, homed: homedOf(b, c) }; }) }))
            .filter(u => u.channels.length);
    },
    records: (key, channel) => bindings.get(`${key}/${channel}`)?.writer?.records ?? null,
    subscribe(key, channel, fn) { const w = bindings.get(`${key}/${channel}`)?.writer; return w?.subscribe ? w.subscribe(fn) : () => { }; },
    onChange(fn) { return onRun(() => fn()); },
    async run({ key, channel, program, name = 'program.gcode' }) {
        const { d, world, c, b } = await twinBinding(key, channel);
        if (!b.session?.run)
            throw Error(l10n('workbench.ui.value-does-not-run-programs', '{value} does not run programs', { value: b.driver?.label ?? b.adapter }));
        if (b.session.busy)
            throw Error(l10n('workbench.ui.a-program-is-already-running-on', 'A program is already running on this channel'));
        const sim = b.adapter === 'simulate', { grant, principal: by } = await granted(d, c, world, 'run');
        b.actor = by;
        try {
            admitProgram(b, program);
        }
        catch (e) {
            throw Object.assign(e, { home: homeCures(e.message) });
        }
        // Recorded before it is sent: the note names the program (the twin counts its lines from here) and the principal.
        const what = grant ? l10n('workbench.ui.run-filename-on-key-under-grant', 'Run {filename} on {key} under grant {id}', { filename: name, key, id: grant.id }) : l10n('workbench.ui.run-name-on-key', 'Run {name} on {key}', { name, key });
        b.writer.append({ src: 'operator', kind: 'note', text: `${by}: ${what}`, by, program: name });
        await b.writer.flush?.();
        await b.writer.input(name, new TextEncoder().encode(program));
        const was = b.status;
        b.abort = new AbortController();
        b.status = 'running';
        b.program = program;
        b.filename = name;
        runChanged(world.id);
        const running = b.session.run(program, { signal: b.abort.signal, confirmed: !sim, unitKey: key, confirmedUnitKey: key, by, name, onProgress: p => { b.progress = p; } });
        // A gate refuses before the first line (4xx: nothing was sent), the local host's after its answer comes back; its
        // refusal says whether the unit's home cures it, as the page's does.
        const answerMs = DRIVERS.find(x => x.id === b.adapter)?.runs === 'host' ? 1500 : 0;
        const refused = await Promise.race([running.then(() => null, e => e), new Promise(r => setTimeout(r, answerMs, null))]);
        if (refused && refused.status >= 400 && refused.status < 500) {
            b.status = was;
            b.abort = null;
            runChanged(world.id);
            ctx.render();
            throw Object.assign(refused, { home: homeCures(refused.message) });
        }
        void running.then(r => { b.status = r?.status ?? 'done'; }, () => { b.status = l10n('workbench.ui.interrupted-state-unknown-2', 'Interrupted · state unknown'), b.interrupted = true; }).finally(() => { runChanged(world.id); ctx.render(); });
        ctx.render();
        return { run: b.run?.id ?? null, stream: b.writer.paths?.dir ?? null, simulated: sim };
    },
    /**
     * The unit's homing cycle, then the read of its work offset (a driver's answer to `home` says the place): a
     * program on a unit with a declared travel needs both. On a physical unit this is a real motion: the principal's
     * own press, under a standing grant, recorded before it is sent, as any verb. Never sent for them by a run.
     */
    async home(key, channel) {
        const { d, world, c, b } = await twinBinding(key, channel);
        const spec = channelVerbs(c).find(v => v.verb === 'home');
        if (!spec || !b.session?.send)
            throw Error(l10n('workbench.ui.key-channel-has-no-homing-cycle', '{key}.{channel} has no homing cycle', { key, channel }));
        if (b.session.busy)
            throw Error(l10n('workbench.ui.a-program-is-already-running-on', 'A program is already running on this channel'));
        const by = b.adapter === 'simulate' ? principal() : (await granted(d, c, world, 'send')).principal;
        const { reply } = await sendVerb(b, by, key, spec, verbRecord(spec));
        ctx.render();
        return { place: reply?.place ?? reply?.result?.place ?? null, homed: homedOf(b, c) };
    },
    async stop(key, channel) {
        const b = bindings.get(`${key}/${channel}`);
        if (!b)
            return;
        const by = principal();
        b.actor = by;
        await noteAction(b, by, l10n('workbench.ui.stop-key', 'Stop {key}', { key }));
        b.abort?.abort();
        await b.session?.stop?.();
    }
};
/** Close every binding and run (project switch). Streams end; units and people leave; runs close. */
export async function closeAll() { for (const of of [...runs.keys()])
    await closeRun(of).catch(e => console.warn('closing run', e)); }
/**
 * The page is going away: each physical channel is safed at once (safeBindingNow), sessions close (their links end with
 * the page), each physical stream ends state unknown, and every open run closes now, without waiting
 * (RunWriter.closeNow). If a stream's end does not reach the files, the stream stays interrupted: state unknown.
 */
export function closeAllNow() {
    const reason = l10n('workbench.ui.page-closed', 'Page closed');
    for (const [key, b] of [...bindings.entries()]) {
        bindings.delete(key);
        // A session the host holds moves nothing and runs on: the page only lets go of its connection.
        if (b.hostSession) {
            void b.session.close();
            continue;
        }
        if (b.reality === 'physical')
            safeBindingNow(b, reason);
        b.abort?.abort();
        try {
            void b.session?.close?.()?.catch?.(() => { });
        }
        catch { /* unloading */ }
        endUnknown(b, reason);
    }
    for (const [of, list] of [...runs.entries()]) {
        runs.delete(of);
        for (const run of list)
            run.closeNow({ reason });
    }
    // A host's run is the host's to end: only this page's strands in it get their end; the host writes the leaves.
    for (const [address, member] of [...memberRuns]) {
        memberRuns.delete(address);
        member.closeNow();
    }
}
