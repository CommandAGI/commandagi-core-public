/**
 * The run model (docs/worlds-and-runs.md): who is in a run (members.jsonl), where it forked from (run.json `from`),
 * how a simulation begins (step 0), a run's conversation (a thread is a run with a conversation) and a file's past
 * runs on its timeline. Pure: no DOM, no files; the adapters write what these functions return.
 */
import { validateRecord, reportedAt, streamStatus } from './streams.js';
import { ACTOR_PRINCIPAL } from './grants.js';
const ID = /^[a-z0-9][a-z0-9-]*$/;
/** A run names people and agents by their account or agent id (no ontology: a string that an account system gave them). */
const PRINCIPAL = /^[A-Za-z0-9][A-Za-z0-9._@:+-]{0,127}$/;
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const ms = t => Date.parse(t);
export const MEMBER_EVENTS = ['join', 'leave', 'change'];
/**
 * What a person's or an agent's membership of a thread says (docs/sync.md § S4), carried on its `join` and `change`
 * records: `privileges` (what it may do there), `wake` (when its loop gets a turn), `contentWindow` (how many recent
 * messages it reads), `model` and `plumbing` (its own model settings), `credential` (the scopes and reach it acts with,
 * and the id of its key's row: never a secret), `bound` (the scopes and pins of the key that seated it: the widest it
 * acts with here), `spawn` (the thread and principal that made it) and `contractId` (the
 * agreement it exists under; not `contract`, which names a member: MEMBER_KINDS), and `supervisor` (who answers the
 * questions it assigns to role:supervisor: annotations.js). The platform's member rows are an index of them.
 */
/**
 * The roles a seat takes (the platform's `seat_agent`, a host's `agents join`): a participant acts when woken; an
 * observer reads only, its join carrying the privileges of core member.ts's `view` preset.
 */
export const SEAT_ROLES = Object.freeze(['participant', 'observer']);
export const OBSERVER_PRIVILEGES = Object.freeze(['observe', 'state.read', 'membership.view', 'config.view']);
/** `file`: an agent's own file (the address of its `agent.tsx`), so a run that it joined opens it (docs/agents.md § files). */
export const MEMBERSHIP_FIELDS = ['privileges', 'wake', 'contentWindow', 'model', 'plumbing', 'credential', 'bound', 'spawn', 'contractId', 'supervisor', 'file'];
const plainJson = v => v === null || ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) ? v.every(plainJson) : !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every(plainJson));
/**
 * `contract`: the coordination contract (contract:<registry program id>), when an intent it authorized speaks in a run.
 * `replica`: a recorder that is not the run's home and writes strands in it (a workbench page that holds a channel and
 * records its streams in a thread's run, docs/worlds-and-runs.md § a page in a host's run). The home writes its join and
 * leave; it never writes run.json or members.jsonl itself.
 */
export const MEMBER_KINDS = ['unit', 'person', 'agent', 'contract', 'replica'];
/** Which member a record is about: exactly one of uid (with its device), person, agent, contract or replica. */
export function memberOf(r) {
    const named = MEMBER_KINDS.filter(k => (k === 'unit' ? r?.uid : r?.[k]) !== undefined);
    if (named.length !== 1)
        throw Error('a member record names exactly one of uid, person, agent, contract or replica');
    if (named[0] === 'unit') {
        if (!ID.test(r.uid) || typeof r.device !== 'string' || !r.device)
            throw Error(`member unit ${r.uid}: uid and device required`);
        return { kind: 'unit', id: r.uid, key: `unit:${r.uid}` };
    }
    if (!PRINCIPAL.test(r[named[0]]))
        throw Error(`invalid ${named[0]} id ${r[named[0]]}`);
    return { kind: named[0], id: r[named[0]], key: `${named[0]}:${r[named[0]]}` };
}
/**
 * One line of runs/<run>/members.jsonl: { t, seq, hlc, src, kind: 'event', event: join | leave, uid + device | person |
 * agent, channel?, reason?, by?, turn? }. `by` (a principal) made a join or a change; `turn` is the agent turn that made it. `hlc` is the home's clock (sync.js tick), later than the conversation the home holds. A unit joins per channel (a channel bound) and leaves per channel (unbound).
 */
export function validateMember(r) {
    validateRecord(r);
    if (r.kind !== 'event')
        throw Error('member records are events');
    if (!MEMBER_EVENTS.includes(r.event))
        throw Error(`member event must be join or leave, not ${r.event}`);
    const m = memberOf(r);
    if (r.channel !== undefined && (m.kind !== 'unit' || !ID.test(r.channel)))
        throw Error('only a unit joins by channel');
    const fields = MEMBERSHIP_FIELDS.filter(k => r[k] !== undefined);
    if (fields.length && (r.event === 'leave' || (m.kind !== 'person' && m.kind !== 'agent')))
        throw Error('a membership\'s fields go on the join or change of a person or an agent');
    if (r.event === 'change' && (m.kind !== 'person' && m.kind !== 'agent'))
        throw Error('only a person\'s or an agent\'s membership changes');
    for (const k of fields)
        if (!plainJson(r[k]) || JSON.stringify(r[k]).length > 20000)
            throw Error(`a membership's ${k} is plain data of at most 20000 characters`);
    if (r.file !== undefined && (m.kind !== 'agent' || typeof r.file !== 'string' || !/^[a-z]+:\/\/\S+\/agent\.(tsx|jsx|py|rs)$/.test(r.file)))
        throw Error('a membership\'s file is an agent\'s agent.tsx, by its address');
    if (r.privileges !== undefined && !(Array.isArray(r.privileges) && r.privileges.every(p => typeof p === 'string')))
        throw Error('a membership\'s privileges are a list of names');
    if (r.reason !== undefined && (typeof r.reason !== 'string' || r.reason.length > 300))
        throw Error('a reason is a short text');
    // Who made a join or a change, and the agent turn that made it (an agent that added another in its turn).
    if ((r.by !== undefined || r.turn !== undefined) && r.event === 'leave')
        throw Error('by and turn go on a join or a change');
    if (r.by !== undefined && !(typeof r.by === 'string' && /^(person|agent|contract):[A-Za-z0-9._@:+-]{1,128}$/.test(r.by)))
        throw Error('a member line\'s by is person:<id>, agent:<id> or contract:<id>');
    if (r.turn !== undefined && !(typeof r.turn === 'string' && /^t-[a-z0-9]{6,32}$/.test(r.turn)))
        throw Error('a member line\'s turn is an agent turn\'s id (t-…)');
    return r;
}
/** Parse members.jsonl. Reports bad lines and seq problems by line and repairs nothing (like parseRecords). */
export function parseMembers(text) {
    const records = [], problems = [];
    let last = 0;
    String(text ?? '').split('\n').forEach((line, i) => {
        if (!line.trim())
            return;
        try {
            const r = validateMember(JSON.parse(line));
            if (r.seq <= last)
                problems.push({ line: i + 1, message: `seq ${r.seq} does not increase (after ${last})` });
            last = Math.max(last, r.seq);
            records.push(r);
        }
        catch (e) {
            problems.push({ line: i + 1, message: e.message });
        }
    });
    return { records, problems };
}
/** Append a member record: validated, seq strictly increasing. New array. */
export function appendMember(records, r) {
    validateMember(r);
    const last = records.at(-1)?.seq ?? 0;
    if (r.seq <= last)
        throw Error(`seq ${r.seq} must exceed ${last}`);
    return [...records, r];
}
/**
 * Every person's and agent's membership, folded from members.jsonl: { key: 'person:<id>' | 'agent:<id>', kind, id,
 * joined (t), joinClock (the join's hlc, when it carries one), left (t, or null while it is a member), and each
 * membership field as its last join or change set it }.
 * A join after a leave starts the membership again with only the fields it carries.
 */
export function membershipsOf(records) {
    const by = new Map();
    for (const r of records) {
        const m = memberOf(r);
        if (m.kind !== 'person' && m.kind !== 'agent')
            continue;
        const own = Object.fromEntries(MEMBERSHIP_FIELDS.filter(k => r[k] !== undefined).map(k => [k, r[k]]));
        const was = by.get(m.key);
        if (r.event === 'join') {
            const stays = was && was.left === null, joinClock = stays ? was.joinClock : r.hlc;
            by.set(m.key, { key: m.key, kind: m.kind, id: m.id, joined: stays ? was.joined : r.t, ...(joinClock ? { joinClock } : {}), left: null, ...(stays ? strip(was) : {}), ...own });
        }
        else if (r.event === 'change' && was)
            by.set(m.key, { ...was, ...own });
        else if (r.event === 'leave' && was && was.left === null)
            by.set(m.key, { ...was, left: r.t });
    }
    return [...by.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
/** The memberships of a run's members.jsonl records, or none when a record does not read (a view that only lists them). */
export function joinsOf(records) {
    try {
        return membershipsOf(records ?? []);
    }
    catch {
        return [];
    }
}
const strip = m => Object.fromEntries(MEMBERSHIP_FIELDS.filter(k => m[k] !== undefined).map(k => [k, m[k]]));
/** Who was in the run at time t (ms): units with the channels bound then, people, agents and replicas (pages that record in it). */
export function membersAt(records, t = Infinity) {
    const units = new Map(), people = new Set(), agents = new Set(), replicas = new Set();
    for (const r of records) {
        if (ms(r.t) > t)
            break;
        if (r.event === 'change')
            continue;
        const m = memberOf(r), join = r.event === 'join';
        if (m.kind === 'unit') {
            const u = units.get(r.uid) ?? { uid: r.uid, device: r.device, channels: new Set(), whole: false };
            if (r.channel)
                join ? u.channels.add(r.channel) : u.channels.delete(r.channel);
            else if (join)
                u.whole = true;
            else {
                u.whole = false;
                u.channels.clear();
            }
            u.device = r.device;
            if (u.whole || u.channels.size)
                units.set(r.uid, u);
            else
                units.delete(r.uid);
        }
        else
            (m.kind === 'person' ? people : m.kind === 'replica' ? replicas : agents)[join ? 'add' : 'delete'](m.id);
    }
    return { units: [...units.values()].map(u => ({ uid: u.uid, device: u.device, channels: [...u.channels].sort() })), people: [...people].sort(), agents: [...agents].sort(), replicas: [...replicas].sort() };
}
/**
 * Presence lanes for the timeline and replay: per member, the spans it was in the run. A span without a leave runs
 * to `end` (the run's end, when it closed) and is marked open. Past the run's known end it is unknown.
 * -> [{ key, kind, id, spans: [{ from, to, open, reason? }] }]
 */
export function presence(records, end = null) {
    const lanes = new Map(), channelsIn = new Map();
    for (const r of records) {
        if (r.event === 'change')
            continue;
        const m = memberOf(r), t = ms(r.t);
        const lane = lanes.get(m.key) ?? { key: m.key, kind: m.kind, id: m.id, spans: [] };
        lanes.set(m.key, lane);
        const open = lane.spans.at(-1)?.to === null ? lane.spans.at(-1) : null;
        if (m.kind === 'unit') {
            const set = channelsIn.get(m.key) ?? new Set();
            channelsIn.set(m.key, set);
            const before = set.size;
            if (r.event === 'join')
                set.add(r.channel ?? '*');
            else if (r.channel)
                set.delete(r.channel);
            else
                set.clear();
            if (!before && set.size)
                lane.spans.push({ from: t, to: null, open: true });
            else if (before && !set.size && open)
                Object.assign(open, { to: t, open: false, ...(r.reason ? { reason: r.reason } : {}) });
        }
        else if (r.event === 'join' && !open)
            lane.spans.push({ from: t, to: null, open: true });
        else if (r.event === 'leave' && open)
            Object.assign(open, { to: t, open: false, ...(r.reason ? { reason: r.reason } : {}) });
    }
    for (const lane of lanes.values())
        for (const s of lane.spans)
            if (s.to === null)
                s.to = end ?? s.from;
    return [...lanes.values()];
}
/**
 * Fork: the first records of a simulated run started `from: { run, t }` of another run, of the same file. For each
 * records stream of the parent whose unit is one of `units` (the world's, when the file is a world): the state the
 * stream knew at t (reportedAt, so its spans count), written as a `sim` state. An unknown state stays unknown, with no
 * values. A physical child gets nothing: nothing can restore reality, so `from` is lineage only. A parent with no end
 * reaches to `now` (or its last record, if a clock put that later).
 * This function never writes the parent. `parentStreams`: [{ meta (stream.json), records }], one for each stream, its
 * strands merged (sync.js mergeStrands).
 * -> [{ uid, device, channel, record: { src: 'sim', kind: 'state', status, values, fork: { run, t, seq? } } }]
 */
export function forkSeed({ parent, parentStreams, t, reality, units = [], now = () => new Date().toISOString() }) {
    if (!parent || !time(parent.started))
        throw Error('fork: the parent run is not readable');
    if (!time(t))
        throw Error('fork: t must be an ISO time');
    const reach = parent.ended ? ms(parent.ended) : Math.max(ms(now()), ...parentStreams.map(s => ms(s.records?.at(-1)?.t) || 0));
    if (ms(t) < ms(parent.started) || ms(t) > reach)
        throw Error(`fork: ${t} is outside run ${parent.id} (${parent.started} – ${parent.ended ?? 'no end'})`);
    if (reality !== 'simulation')
        return [];
    const uids = new Set(units.map(u => u.uid));
    const out = [];
    for (const s of parentStreams) {
        const m = s.meta;
        if (!m?.unit || m.medium !== 'records' || !uids.has(m.unit) || ms(m.started) > ms(t))
            continue;
        const records = s.records ?? [];
        if (!records.some(r => r.kind === 'state'))
            continue;
        const st = reportedAt(m, records, t);
        out.push({ uid: m.unit, device: m.device, channel: m.channel, record: { src: 'sim', kind: 'state', status: st.known ? st.status : 'unknown', ...(st.known && Object.keys(st.values).length ? { values: st.values } : {}), fork: { run: parent.id, t, ...(st.known ? { at: st.at } : {}) } } });
    }
    return out;
}
/**
 * Step 0 for a simulated channel without a fork: the complete initial state from the definition's rest pose, or
 * null when this format has no rest pose a simulator can honestly start from.
 *   gcode-chat: idle at the machine origin (the simulator's start, parseGcode's assumed start);
 *   servo-bus: every joint at its declared home, torque off.
 */
export function restState(channel) {
    if (channel.format === 'gcode-chat')
        return { src: 'sim', kind: 'state', status: 'idle', values: { x: 0, y: 0, z: 0 }, step: 0 };
    if (channel.format === 'servo-bus' && Array.isArray(channel.joints) && channel.joints.length)
        return { src: 'sim', kind: 'state', status: 'torque off', values: Object.fromEntries(channel.joints.filter(j => Number.isFinite(j.home)).map(j => [j.name, j.home])), ...(channel.units ? { units: channel.units } : {}), step: 0 };
    return null;
}
/** The conversation channel of a run (a thread is a run with one): the run's own stream streams/chat@<replica>/. */
export const CHAT = Object.freeze({ id: 'chat', dir: 'duplex', medium: 'records', format: 'messages' });
/** A member reference: person:<id>, agent:<id> or contract:<registry program id>. */
export function parseMemberRef(ref) {
    const m = /^(person|agent|contract):(.+)$/.exec(ref ?? '');
    if (!m || !PRINCIPAL.test(m[2]))
        throw Error(`a message is from person:<id>, agent:<id> or contract:<id>, not ${ref}`);
    return { kind: m[1], id: m[2] };
}
/** A members.jsonl line of a person or an agent (`who`: person:… / agent:…), checked. */
export function memberLine({ t, seq, hlc, event, who, reason, fields = {}, by, turn }) {
    const { kind, id } = parseMemberRef(who);
    return validateMember({ t, seq, hlc, src: 'operator', kind: 'event', event, [kind]: id, ...Object.fromEntries(Object.entries(fields ?? {}).filter(([k]) => MEMBERSHIP_FIELDS.includes(k))), ...(reason ? { reason: String(reason).slice(0, 300) } : {}), ...(by && event !== 'leave' ? { by } : {}), ...(turn && event !== 'leave' ? { turn } : {}) });
}
/**
 * One message in a run's conversation: a note by a person or an agent. `result`: the typed result the words stand for,
 * when a single-task model answered (docs/system-one.md § the record); its `quality` is the note's own (`confidence`:
 * the model's own number).
 */
export function message({ from, text, t, result, to, now, turn }) {
    parseMemberRef(from);
    // The agent turn this note is the prompt of (docs/agent-clis.md § what a thread shows): it joins the two exactly,
    // and it is no post (a post is a note with `to`).
    if (turn !== undefined && !(typeof turn === 'string' && /^t-[a-z0-9]{6,32}$/.test(turn)))
        throw Error('a message\'s turn is an agent turn\'s id (t-…)');
    // A post to a thread's members (docs/agent-clis.md § posts to a member): whom it is for, and whether it interrupts.
    if (to !== undefined && (!Array.isArray(to) || !to.length || to.length > 20 || !to.every(x => typeof x === 'string' && (x === 'members' || /^task:\S[^\n]{0,599}$/.test(x) || ACTOR_PRINCIPAL.test(x)))))
        throw Error('a post\'s to names task:<address or id>, agent:<id>, person:<id> or members (1 to 20 of them)');
    if (now !== undefined && typeof now !== 'boolean')
        throw Error('a post\'s now is true or false');
    if (typeof text !== 'string' || !text.trim() || text.length > 20000)
        throw Error('a message is text (at most 20000 characters)');
    if (result !== undefined && (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.task !== 'string' || JSON.stringify(result).length > 60000))
        throw Error('a message\'s result is an object that names its task (at most 60000 characters)');
    const { quality, ...typed } = result ?? {};
    return { ...(t ? { t } : {}), src: 'operator', kind: 'note', from, text, ...(to ? { to } : {}), ...(turn ? { turn } : {}), ...(now ? { now: true } : {}), ...(result ? { result: typed } : {}), ...(quality ? { quality } : {}) };
}
/**
 * Messages of a conversation, in order: [{ seq, t, from, by?, kind: person | agent, text }]. `records` are the conversation
 * as a reader holds it: every strand merged (sync.js mergeStrands), so `seq` is a place in its writer's strand, not
 * in the conversation. A line written for another names its writer in `by` (an agent for its owner,
 * docs/worlds-and-runs.md § who writes a run): `kind` is the writer's, since the words are the writer's.
 */
export function messages(records) {
    return records.filter(r => r.kind === 'note' && typeof r.text === 'string').map(r => {
        let who = null, by = null;
        try {
            who = parseMemberRef(r.from);
            if (r.by !== undefined)
                by = parseMemberRef(r.by);
        }
        catch { /* a note without a sender, or with a writer that does not read, shows as unknown; nothing attributes it */
            who = null;
        }
        return { seq: r.seq, t: r.t, ...(r.hlc ? { hlc: r.hlc } : {}), from: who ? r.from : 'unknown', ...(who && by ? { by: r.by } : {}), kind: (by ?? who)?.kind ?? 'unknown', text: r.text, ...(Array.isArray(r.to) ? { to: r.to } : {}), ...(r.now === true ? { now: true } : {}), ...(r.result ? { result: r.result } : {}), ...(r.quality ? { quality: r.quality } : {}) };
    });
}
/**
 * The runs of one file (a world, a 3D document, a study …; by its address), newest first. `runs`: parsed run.json
 * objects, each carrying `ofAddress`, its `of` resolved where its run.json is (workbench/runs.js listRuns).
 */
export function runsOf(runs, address) {
    return runs.filter(r => r?.ofAddress === address && time(r.started)).sort((a, b) => ms(b.started) - ms(a.started) || String(b.id).localeCompare(String(a.id)));
}
/**
 * A run's span on a timeline (ms): { start, end, live, known }. The run held open here is live (end null).
 * A closed run ends at `ended`. A run with no end that nobody holds was interrupted. It is known only as far as its
 * last record (`lastKnown`, ms), and `known` is false.
 */
export function runSpan(run, { live = false, lastKnown = null } = {}) {
    const start = ms(run.started);
    if (live && !run.ended)
        return { start, end: null, live: true, known: true };
    if (run.ended)
        return { start, end: ms(run.ended), live: false, known: true };
    return { start, end: Math.max(start, lastKnown ?? start), live: false, known: false };
}
/**
 * How a run stands: `ended`; `live` (held open here); `open`: no end, but nothing in it is in an unknown state (every
 * stream is closed or is the run's conversation: an outreach thread between messages, a thread whose devices all left
 * cleanly); or `interrupted`: a stream that lost its link or may have, so its state is unknown. A run with no end is
 * interrupted when a stream has no end or a cut last span. An ended physical run is interrupted when a stream's last
 * span was cut: the run ended, but that device's state is unknown. A simulated run has no state to lose and reads
 * ended. `streams`: the run's stream.json metas when the caller has them. Without them, a run with no end reads as
 * interrupted and an ended run as ended.
 */
export function runStanding(run, { live = false, streams = null } = {}) {
    if (run?.ended) return run.reality === 'physical' && streams?.some(s => s && streamStatus(s) === 'interrupted') ? 'interrupted' : 'ended';
    if (live) return 'live';
    if (streams?.length && streams.every(s => s && streamStatus(s) !== 'interrupted')) return 'open';
    return 'interrupted';
}
/**
 * How a run reads in a picker: "session · 2026-09-28 10:00 · 3 min · physical · interrupted: state unknown".
 * `standing`: runStanding's answer when the caller has it (a listed run carries it: workbench/runs.js listRuns).
 * Without it, a run with no end reads interrupted and an ended run reads ended.
 */
export function runLabel(run, { live = false, standing = run.standing ?? (run.ended ? 'ended' : 'interrupted') } = {}) {
    const start = new Date(run.started), status = live && !run.ended ? 'live' : standing === 'interrupted' ? 'interrupted: state unknown' : standing === 'open' ? 'open' : '';
    const dur = run.ended ? Math.max(0, Math.round((ms(run.ended) - ms(run.started)) / 60000)) : null;
    return [run.title ?? run.kind, start.toISOString().slice(0, 16).replace('T', ' '), dur !== null ? `${dur} min` : null, run.from ? `fork of ${run.from.run}` : null, run.reality === 'simulation' ? 'simulated' : run.reality === 'physical' ? 'physical' : null, status || null].filter(Boolean).join(' · ');
}