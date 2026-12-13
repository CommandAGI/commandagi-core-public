/* Goal-driven network outreach as plain files (docs/outreach.md). Pure: no DOM, no network, no fs — callers read and
   write the files these functions describe.

   The use case: "identify everyone in my network who might help with <goal>, open a thread with each person through a
   connected app, and move them toward the goal over weeks; later, show how we are doing". A campaign is a folder; each
   conversation is a run of its campaign.json (threads are runs, docs/worlds-and-runs.md). A connected app (a
   mailbox, Slack, X …) is not a device and not a unit: it is a connection file of its own format
   (connected-apps.js), named by id in the campaign and on every action:

     outreach/<campaign>/campaign.json       the goal, who runs it, the network graph it works over, the connected apps,
                                             the follow-up schedule and — when there is one — the incentive
     outreach/<campaign>/status.graph.json   `{ "sources": [{ "from": "outreach", "campaign": "<campaign>" }] }`: the
                                             "how are we doing" graph, resolved from the runs below (graphs.js)
     outreach/<campaign>/tasks/<id>.task.tsx   scheduled follow-ups: each a task in code (docs/formats.md § tasks and
                                             projects in code), so the tasks app lists it like any task
     outreach/<campaign>/runs/outreach-<campaign>-<who>/
                                             one thread per person, beside the campaign (docs/addresses.md), `of:
                                             ../../campaign.json`, `kind: thread`, `outreach: { campaign, person }`. Every
                                             record is an operator's (no unit, no device), so the run says no reality:
       run.json, members.jsonl               who took part (the principal, the person once they answer)
       streams/chat@<replica>/               the conversation: every message out and in (`note`), the incentive (an
                                             `incentive` event before the message it covers) and outcomes (`outcome`)
       streams/messages@<replica>/           every outbound message as an ACTION (the run's own stream, no unit): a
                                             `command` (verb send, with the principal, the grant, the app, the body's
                                             hash and the incentive) written BEFORE the host calls the app, then a
                                             `sent` / `failed` / `unknown` event for the same action; a refusal is an
                                             event too (`refused`). The host opens it for each send and closes it after,
                                             so a stream left without an end is an interrupted send

   The design discloses every incentive. An action with an incentive (a promo, a discount, a credit given to a contact
   who recommends the product) is a paid endorsement: its body must carry the disclosure text that `disclosureText`
   writes, and `checkDisclosure` refuses the send when it does not. The message template (`compose`) inserts it, so the
   honest path is also the easy one. Nothing here judges whether a request is an endorsement: a campaign that offers an
   incentive at all discloses it in every message it sends. */

import { NODE_STATUSES, resolveGraph, parseGraphDefinition } from './graphs.js';
import { validateRun, validateStream, openStream, closeStream, rejoinStream, streamPaths, membersPath, validateRecord } from './streams.js';
import { isErased } from './seals.js';
import { mergeStrands, strandOf } from './sync.js';
import { CHAT, parseMemberRef } from './runs.js';
import { ACTOR_PRINCIPAL, GRANT_ID } from './grants.js';

export const OUTREACH_DIR = 'outreach';
/** What became of an action: `recorded` (written, no answer from the app yet; alone it reads as unknown), then one of the rest. */
export const ACTION_STATES = ['recorded', 'sent', 'failed', 'unknown', 'refused'];
export const OUTCOMES = ['success', 'failure'];
/** A campaign id: short enough that its threads' run folders `outreach-<id>-<who>` are plain names. */
const ID = /^[a-z0-9][a-z0-9-]{0,38}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const time = (x) => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const DAY = 86400000;

export const campaignDir = (id) => `${OUTREACH_DIR}/${id}`;
export const campaignFile = (id) => `${campaignDir(id)}/campaign.json`;
export const taskFile = (id, task) => `${campaignDir(id)}/tasks/${task}.task.tsx`;
export const statusGraphFile = (id) => `${campaignDir(id)}/status.graph.json`;

/** A short stable hash (FNV-1a, 32 bit) for file names; not a security hash. */
export function shortHash(text) {
    let h = 0x811c9dc5;
    for (const c of String(text)) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0').slice(0, 6);
}
/** The thread file name of a person node id: readable, unique, no path characters. */
export const personSlug = (id) => `${String(id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'person'}-${shortHash(id)}`;

// ── the incentive and its disclosure ────────────────────────────────────────────────────────────────────────────

/** An incentive: { kind, description } — what the contact gets, in words a reader understands ("a free month of Pro"). */
export function validateIncentive(i) {
    if (!isObj(i)) throw Error('an incentive is { kind, description }');
    if (typeof i.kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(i.kind)) throw Error('incentive.kind is a short slug (promo, discount, credit, gift, payment …)');
    if (typeof i.description !== 'string' || i.description.trim().length < 3 || i.description.length > 200) throw Error('incentive.description says in words what the contact gets (3–200 characters)');
    return { kind: i.kind, description: i.description.trim() };
}

/**
 * The disclosure a message with an incentive must carry: it names the incentive, says it is a paid endorsement, and asks
 * the contact to disclose it in turn when they recommend (an FTC endorsement must be disclosed by whoever makes it).
 */
export const disclosureText = (incentive) =>
    `Disclosure: I am offering you ${validateIncentive(incentive).description} in connection with this request, so a recommendation you make in return is a paid endorsement. If you make one, please say so in it.`;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether a body carries the disclosure of `incentive` (whitespace and case do not matter; the words do). */
export const hasDisclosure = (body, incentive) => squash(body).includes(squash(disclosureText(incentive)));

/** Throws (status 422) when an incentivised body lacks its disclosure; nothing to check without an incentive. */
export function checkDisclosure(body, incentive) {
    if (!incentive) return;
    if (!hasDisclosure(body, incentive))
        throw Object.assign(Error(`this message carries an incentive (${validateIncentive(incentive).description}), so it must include its disclosure; use compose() or add exactly: "${disclosureText(incentive)}"`), { status: 422, disclosure: true });
}

/**
 * A message body from its parts: the greeting, the ask, and (when there is an incentive) its disclosure, always after
 * the ask and before the sign-off, so that a reader cannot miss it. `via` (an intermediary) makes it an introduction request.
 */
export function compose({ to, from, goal, ask, incentive, via, signature }) {
    const lines = [`Hi ${to || 'there'},`, ''];
    lines.push(ask || (via ? `${via.name || via.id} suggested you might be able to help with ${goal}.` : `I am working on ${goal} and thought you might be able to help.`));
    if (incentive) lines.push('', disclosureText(incentive));
    lines.push('', signature || from || '');
    return lines.join('\n').trimEnd() + '\n';
}

// ── campaign, one run per conversation ───────────────────────────────────────────────────────────────────────────

export function validateCampaign(c) {
    if (!isObj(c)) throw Error('a campaign is a JSON object');
    if (!ID.test(c.id ?? '')) throw Error(`campaign id must be a lowercase slug of at most 39 characters: ${c.id}`);
    if (typeof c.goal !== 'string' || c.goal.trim().length < 3) throw Error('a campaign has a goal (what the outreach is for)');
    if (!ACTOR_PRINCIPAL.test(c.principal ?? '')) throw Error('campaign.principal is agent:<name> or person:<name>');
    if (!time(c.created)) throw Error('campaign.created is an ISO time');
    if (typeof c.network !== 'string' || !c.network || c.network.startsWith('/')) throw Error('campaign.network is the path (in the campaign\'s folder) of the .graph.json the outreach works over');
    if (typeof c.me !== 'string' || !c.me) throw Error('campaign.me is the id of your own node in the network graph');
    if (!Array.isArray(c.apps) || !c.apps.length || !c.apps.every((a) => GRANT_ID.test(a)) || new Set(c.apps).size !== c.apps.length) throw Error('campaign.apps names the connected apps messages go through (connector ids; the first is the default)');
    if (c.followUpDays !== undefined && (!Array.isArray(c.followUpDays) || c.followUpDays.some((d) => !Number.isFinite(d) || d < 1 || d > 365))) throw Error('followUpDays are days (1–365) after a message');
    if (c.incentive !== undefined) validateIncentive(c.incentive);
    return c;
}

/** The campaign's threads are runs of its campaign.json, in `runs/` beside it. */
export const campaignRunsDir = (campaign) => `${campaignDir(campaign)}/runs`;
/** What a thread's run.json holds as what it is of: the campaign's file, two folders up. */
const CAMPAIGN_REF = '../../campaign.json';
/**
 * The run's own stream of outbound actions, `streams/messages@<replica>/` (no unit: a connected app is a connection file, not a
 * device): send commands and their outcomes (format `message-actions`; the words are in the run's conversation).
 */
export const MESSAGES = Object.freeze({ id: 'messages', dir: 'duplex', medium: 'records', format: 'message-actions' });

/** The run of one conversation: `outreach-<campaign>-<who>`, a thread of the campaign. */
export const threadRunId = (campaign, person) => `outreach-${campaign}-${personSlug(person)}`;
/**
 * Where a thread's files are (paths in the campaign's folder): its run, members, and the strands that `replica` (the
 * host that records) writes of its conversation and outbound actions. `streams` is the folder that holds every
 * replica's strands: a reader lists it and merges the strands of one stream (sync.js mergeStrands).
 */
export function threadPaths(campaign, person, replica) {
    const run = threadRunId(campaign, person), at = (p) => `${campaignDir(campaign)}/${p}`;
    const chat = streamPaths(run, null, CHAT.id, replica), messages = streamPaths(run, null, MESSAGES.id, replica);
    return { run, dir: at(`runs/${run}`), runFile: at(`runs/${run}/run.json`), members: at(membersPath(run)), streams: at(`runs/${run}/streams`), chat: { dir: at(chat.dir), meta: at(chat.meta), records: at(chat.records) }, messages: { dir: at(messages.dir), meta: at(messages.meta), records: at(messages.records) } };
}
/** run.json of a conversation: `kind: thread` of the campaign's file, titled by the person, naming campaign and person. */
export function threadRun({ campaign, person, label, started }) {
    return validateRun({ id: threadRunId(campaign, person), of: CAMPAIGN_REF, kind: 'thread', started, title: `${String(label || person).slice(0, 120)} · outreach ${campaign}`, outreach: { campaign, person } });
}
/** Whether a run.json is a conversation of a campaign: its { campaign, person }, or null. */
export const outreachOf = (run) => (isObj(run?.outreach) && typeof run.outreach.campaign === 'string' && typeof run.outreach.person === 'string' ? run.outreach : null);

/** How a contact is named as a member of the run and in its conversation: person:<their node id without "person:">. */
export function contactRef(nodeId) {
    const ref = `person:${String(nodeId).replace(/^person:/, '')}`;
    try { parseMemberRef(ref); return ref; } catch { return `person:${personSlug(nodeId)}`; }
}
/** stream.json of a thread's conversation (`chat`) or of its outbound actions (`messages`), opened at `t`. */
export const openThreadStream = (run, which, t) => { if (which !== 'chat' && which !== 'messages') throw Error('a thread has two streams: chat and messages'); return openStream(run, null, which === 'messages' ? MESSAGES : CHAT, t); };
/** The same stream bound again (a later send): a new span; an open span before it ends where it was last known. */
export const rejoinThreadStream = (meta, t, knownUntil) => rejoinStream(meta, t, { knownUntil });
export const closeThreadStream = (meta, t) => closeStream(meta, t);
export const checkThreadStream = (meta, run) => validateStream(meta, run);

// ── what is recorded: the outbound actions, the conversation ────────────────────────────────────────────

const ACTION_ID = /^a-[a-z0-9]{6,32}$/;
/**
 * The action, written to the thread's `messages` stream BEFORE the host calls the app: a `send` command by the principal
 * under its grant, with the recipient, the subject, the SHA-256 of the body (the body itself is in the conversation),
 * whether it carries and discloses an incentive, and (for an introduction) the person it is meant to reach.
 */
export function sendCommand({ action, by, account, grant, to, address, app, subject, bodySha256, purpose, incentive, target, via, attempt = 0 }) {
    return checkActionRecord({ src: 'operator', kind: 'command', verb: 'send', action, by, ...(account ? { account } : {}), grant, to: { id: to, ...(address ? { address } : {}) }, app, subject, bodySha256, purpose: purpose || 'message', disclosed: !!incentive, ...(incentive ? { incentive: validateIncentive(incentive) } : {}), ...(target ? { target } : {}), ...(via?.length ? { via } : {}), attempt });
}
/** What the app did with it: `sent` (with its reference), `failed` (nothing left) or `unknown` (it may have left). */
export const sendOutcome = ({ action, state, ref, error }) => checkActionRecord({ src: 'operator', kind: 'event', event: state, action, ...(ref ? { ref: String(ref).slice(0, 200) } : {}), ...(error ? { error: String(error).slice(0, 300) } : {}) });
/** A refusal: nothing was sent, and why (no address, no connector, a missing disclosure). */
export const refusal = ({ action, by, to, app, reason }) => checkActionRecord({ src: 'operator', kind: 'event', event: 'refused', action, by, to: { id: to }, app, reason: typeof reason === 'string' ? reason.slice(0, 500) : reason });

/** One record of a thread's messages stream (without t, seq and hlc: the writer adds them). */
export function checkActionRecord(r) {
    if (!isObj(r) || r.src !== 'operator') throw Error('an outreach action record is written by the host (src operator)');
    if (!ACTION_ID.test(r.action ?? '')) throw Error(`invalid action id ${r.action}`);
    if (r.kind === 'command') {
        if (r.verb !== 'send') throw Error('the one command on a messages stream is send');
        if (!ACTOR_PRINCIPAL.test(r.by ?? '')) throw Error('an action names the principal that sent it (by)');
        if (typeof r.grant !== 'string' || !r.grant) throw Error('an action names the grant it was sent under');
        if (!/^[0-9a-f]{64}$/.test(r.bodySha256 ?? '')) throw Error('an action carries the SHA-256 of its body');
        if (!GRANT_ID.test(r.app ?? '')) throw Error('an action names the connected app it goes through (app)');
        if (r.incentive !== undefined) validateIncentive(r.incentive);
        return r;
    }
    if (r.kind !== 'event' || !['sent', 'failed', 'unknown', 'refused'].includes(r.event)) throw Error('an action\'s outcome is an event: sent, failed, unknown or refused');
    if (r.event === 'refused' && (!ACTOR_PRINCIPAL.test(r.by ?? '') || typeof r.reason !== 'string')) throw Error('a refusal names the principal and says why');
    return r;
}

/** What was said: a message out (by the principal) or in (by the contact, recorded by whoever read it). */
export function said({ from, text, direction, subject, action, app, recordedBy, ref, receivedAt }) {
    parseMemberRef(from);
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw Error('a message is text (at most 20000 characters)');
    if (!['out', 'in'].includes(direction)) throw Error('a message is out or in');
    // `ref`: the mailbox's id of a message read from it, so the same message is recorded once however often it is read.
    return { src: 'operator', kind: 'note', from, text, direction, ...(subject ? { subject: String(subject).slice(0, 300) } : {}), ...(action ? { action } : {}), ...(app ? { app } : {}), ...(recordedBy ? { recordedBy } : {}), ...(ref ? { ref: String(ref).slice(0, 300) } : {}), ...(time(receivedAt) ? { receivedAt } : {}) };
}
/** The incentive, in the conversation before the message it covers. */
export const incentiveEvent = ({ action, incentive }) => ({ src: 'operator', kind: 'event', event: 'incentive', action, incentive: validateIncentive(incentive), disclosure: 'included in the message that follows' });
/** What came of the conversation (the last one wins). */
export function outcomeEvent({ outcome, by, note }) {
    if (!OUTCOMES.includes(outcome)) throw Error(`an outcome is one of ${OUTCOMES.join(', ')}`);
    return { src: 'operator', kind: 'event', event: 'outcome', outcome, by, ...(note ? { note: String(note).slice(0, 500) } : {}) };
}

/** A records.jsonl → { records, problems } (reports bad lines by number; repairs nothing). An erased record's marker is no record. */
export function parseJsonl(text, check = validateRecord) {
    const records = [], problems = [];
    String(text ?? '').split('\n').forEach((line, i) => {
        if (!line.trim()) return;
        try { const r = JSON.parse(line); if (!isErased(r)) records.push(check ? check(r) : r); } catch (e) { problems.push({ line: i + 1, message: e.message }); }
    });
    return { records, problems };
}
/**
 * One stream of a thread as a reader sees it: the records of every replica's strand (`<streams>/<stream>@<replica>/
 * records.jsonl`), merged in the thread's order (sync.js mergeStrands). `ctx.strands(dir)` gives the folder names under
 * `dir` when the caller can list them cheaply; else `ctx.list(dir + '/')` (paths under it). With neither, nothing is read.
 */
export async function threadStream(streams, stream, ctx) {
    const listed = ctx.strands ? await ctx.strands(streams) : ctx.list ? await ctx.list(`${streams}/`) : [];
    const names = new Set((listed ?? []).map((p) => (String(p).startsWith(`${streams}/`) ? String(p).slice(streams.length + 1) : String(p)).split('/')[0]).filter((n) => strandOf(n)?.stream === stream));
    const strands = [];
    for (const dir of [...names].sort()) strands.push({ dir, meta: null, records: parseJsonl(await ctx.read(`${streams}/${dir}/records.jsonl`) ?? '').records });
    return mergeStrands(strands)[0]?.records ?? [];
}

/**
 * Fold a messages stream's records by action: { id, state, … the command's fields, recordedAt, ref?, error?, sentAt? }. A
 * command with no outcome after it has `state: 'unknown'`. The fold never reports a message that may or may not have
 * left as sent or as not sent (the interrupted-record rule, AGENTS.md). `until` (a time, as stateAt takes one) folds
 * only what the stream holds at that moment: the replay's playhead.
 */
export function actionStates(records, until = null) {
    const by = new Map(), end = until === null ? Infinity : Date.parse(until);
    for (const r of records) {
        if (!ACTION_ID.test(r?.action ?? '')) continue;
        if (Date.parse(r.t) > end) continue;
        if (r.kind === 'command') { by.set(r.action, { ...r, id: r.action, state: 'recorded', recordedAt: r.t }); continue; }
        if (r.kind !== 'event') continue;
        if (r.event === 'refused') { by.set(r.action, { ...r, id: r.action, state: 'refused' }); continue; }
        const cur = by.get(r.action);
        if (!cur) continue; // an outcome whose command is not in the file says nothing on its own
        by.set(r.action, { ...cur, state: r.event, ...(r.ref ? { ref: r.ref } : {}), ...(r.error ? { error: r.error } : {}), ...(r.event === 'sent' ? { sentAt: r.t } : {}), lastAt: r.t });
    }
    for (const a of by.values()) if (a.state === 'recorded') a.state = 'unknown';
    return by;
}

/** How many of a thread's messages have left or may have left (`actionStates`): `sent` and `unknown`, never `failed` or `refused`. */
export const messagesLeft = (actions) => [...actions.values()].filter((a) => a.state === 'sent' || a.state === 'unknown').length;

/**
 * How one conversation stands: `success` / `failure` when an outcome was recorded (the last one wins), `failure`
 * when the only send failed, `pending` when a message went out and nothing decided it (or they answered), `unknown`
 * when a message may not have left, and undefined before any action.
 */
export function threadStatus(actions, chat = []) {
    const outcome = [...chat].reverse().find((r) => r.kind === 'event' && r.event === 'outcome');
    if (outcome) return outcome.outcome;
    const last = [...actions].filter((a) => a.state !== 'refused').sort((a, b) => String(a.t).localeCompare(String(b.t))).at(-1);
    if (!last) return undefined;
    if (chat.some((r) => r.kind === 'note' && r.direction === 'in')) return 'pending';
    return last.state === 'sent' ? 'pending' : last.state === 'failed' ? 'failure' : 'unknown';
}

/** The label that marks a task as a campaign's follow-up. */
const FOLLOW_UP = 'follow-up';
/** The statuses in which a follow-up is still to be sent; a person who sets it `blocked` holds it. */
const PENDING = ['todo', 'doing'];
/** The statuses in which a task is closed (packages/domain/core/src/task.ts CLOSED_TASK_STATUSES). */
const CLOSED = ['done', 'cancelled', 'declined'];
/**
 * A follow-up as a task document (`TaskDoc`): due `days` after `from` (ISO), in the thread's run (`threadId`: threads
 * are runs). It says no person and no attempt: the person is the run's (`run.json` `outreach.person`), and the attempt
 * is how many of the thread's follow-ups were sent, so neither can disagree with the records.
 */
export function followUpTask({ thread, label, after, attempt, from, days }) {
    const created = Date.parse(from);
    return { id: `f-${shortHash(`${thread}:${after}:${attempt}`)}${attempt}`, title: `Follow up with ${String(label).slice(0, 120)}`, status: 'todo', labels: [FOLLOW_UP], dueAt: created + days * DAY, threadId: thread, createdAt: created };
}
/** A task document that is a follow-up, or a throw saying why it is not. */
export function validateFollowUp(t) {
    if (!isObj(t) || !/^f-[a-z0-9]+$/.test(t.id ?? '')) throw Error('a follow-up has an id (f-…)');
    if (!t.labels?.includes(FOLLOW_UP)) throw Error(`a follow-up has the label ${FOLLOW_UP}`);
    if (!Number.isFinite(t.dueAt)) throw Error('a follow-up has a due time (dueAt)');
    if (typeof t.threadId !== 'string' || !t.threadId) throw Error('a follow-up names its thread (threadId, the run id)');
    return t;
}
/** A follow-up the person has not closed. */
export const isOpen = (t) => !CLOSED.includes(t.status ?? 'todo');
/** The follow-ups to send at `now` (ms), soonest first. */
export const dueTasks = (tasks, now = Date.now()) => tasks.filter((t) => PENDING.includes(t.status ?? 'todo') && t.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt);

// ── "how are we doing" ──────────────────────────────────────────────────────────────────────────────────────────


/**
 * The ids of a campaign's thread runs: from `ctx.runs(dir)` (the run folder names in `dir`, the campaign's runs folder)
 * when the caller can list them cheaply, else from `ctx.list(dir + '/')`, else by asking for each network node's run
 * (a thread's id is fixed by its person).
 */
async function threadRunIds(campaign, nodes, ctx) {
    const prefix = `outreach-${campaign}-`, dir = campaignRunsDir(campaign);
    if (ctx.runs) return (await ctx.runs(dir)).filter((id) => id.startsWith(prefix));
    if (ctx.list) {
        const ids = new Set();
        for (const p of await ctx.list(`${dir}/`)) { const m = /\/runs\/([^/]+)\/run\.json$/.exec(p); if (m && m[1].startsWith(prefix)) ids.add(m[1]); }
        return [...ids];
    }
    return nodes.map((n) => threadRunId(campaign, n.id));
}

/**
 * Every conversation of a campaign as it stands: [{ run, person, chat, actions (Map), status }]. `ctx`: { read, list?,
 * runs?, strands? }. `chat` and the actions are read from every replica's strand, merged (threadStream). Leaves out a
 * run folder that is not this campaign's conversation (of another file, no `outreach`).
 */
export async function campaignThreads(c, ctx, nodes = []) {
    const out = [];
    for (const id of await threadRunIds(c.id, nodes, ctx)) {
        const text = await ctx.read(`${campaignRunsDir(c.id)}/${id}/run.json`);
        if (text === null || text === undefined) continue;
        let run;
        try { run = validateRun(JSON.parse(text)); } catch { continue; }
        const o = outreachOf(run);
        if (!o || o.campaign !== c.id || run.of !== CAMPAIGN_REF) continue;
        const streams = `${campaignRunsDir(c.id)}/${id}/streams`;
        const chat = await threadStream(streams, CHAT.id, ctx);
        const actions = actionStates(await threadStream(streams, MESSAGES.id, ctx));
        out.push({ run, person: o.person, chat, actions, status: threadStatus([...actions.values()], chat) });
    }
    return out;
}

/**
 * The graph source `{ "from": "outreach", "campaign": "<id>" }`: the campaign's network graph (resolved as it is written),
 * with a `status` on every person a thread exists for — success / failure / pending / unknown from the thread runs — an
 * `outreach` datum on them (counts, last action, incentive, the run) and the campaign's goal on your own node.
 * `ctx`: { read(path) → text|null, list?, runs?, query?, extra? } (paths in the campaign's folder).
 */
export async function outreachSource(spec, ctx) {
    const id = String(spec?.campaign ?? '');
    if (!ID.test(id)) throw new Error('an outreach source names its campaign: { "from": "outreach", "campaign": "<id>" }');
    const raw = await ctx.read(campaignFile(id));
    if (raw === null || raw === undefined) throw new Error(`no campaign ${id} (${campaignFile(id)})`);
    const campaign = validateCampaign(JSON.parse(raw));
    const netText = await ctx.read(campaign.network);
    if (netText === null || netText === undefined) throw new Error(`the campaign's network graph ${campaign.network} does not exist`);
    const parsed = parseGraphDefinition(netText);
    if (!parsed.ok) throw new Error(`${campaign.network}: ${parsed.error}`);
    const net = await resolveGraph(parsed.graph, { graphPath: campaign.network, read: ctx.read, list: ctx.list, query: ctx.query, extra: ctx.extra });
    const threads = new Map((await campaignThreads(campaign, ctx, net.nodes)).map((t) => [t.person, t]));
    const allActions = [...threads.values()].flatMap((t) => [...t.actions.values()]);
    const nodes = [];
    for (const n of net.nodes) {
        if (n.id === campaign.me) { nodes.push({ ...n, data: { ...(n.data ?? {}), goal: campaign.goal, campaign: campaign.id } }); continue; }
        const t = threads.get(n.id);
        const mine = t ? [...t.actions.values()] : [];
        const targeted = allActions.filter((a) => a.target === n.id && a.to?.id !== n.id && a.state !== 'refused');
        if (!mine.some((a) => a.state !== 'refused') && !targeted.length && !(t?.chat.length)) { nodes.push(n); continue; }
        const status = t && (mine.some((a) => a.state !== 'refused') || t.chat.some((r) => r.event === 'outcome')) ? t.status : 'pending';
        const sent = mine.filter((a) => a.state !== 'refused');
        const last = sent.sort((a, b) => String(a.t).localeCompare(String(b.t))).at(-1);
        const incentive = sent.find((a) => a.incentive);
        nodes.push({ ...n, ...(status ? { status } : {}), data: { ...(n.data ?? {}), outreach: {
            actions: sent.length, sent: sent.filter((a) => a.state === 'sent').length, failed: sent.filter((a) => a.state === 'failed').length, unknown: sent.filter((a) => a.state === 'unknown').length,
            replies: t ? t.chat.filter((r) => r.kind === 'note' && r.direction === 'in').length : 0,
            ...(last ? { last: last.t } : {}), ...(incentive ? { incentive: incentive.incentive.description, disclosed: true } : {}),
            ...(targeted.length ? { introductionsAskedFor: targeted.length } : {}), ...(t ? { run: `${campaignRunsDir(campaign.id)}/${threadRunId(campaign.id, t.person)}/run.json` } : {}),
        } } });
    }
    for (const n of nodes) if (n.status && !NODE_STATUSES.includes(n.status)) delete n.status;
    return { nodes, edges: net.edges, problems: net.problems.map((p) => ({ path: p.source, error: p.error })) };
}
