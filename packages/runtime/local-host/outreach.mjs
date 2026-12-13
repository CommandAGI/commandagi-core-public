/**
 * Network outreach on this host (docs/outreach.md; the pure model is packages/domain/world/outreach.js).
 *
 * A campaign lives in a folder (the call's: ./here.mjs): its files in outreach/<campaign>/, and each conversation is a
 * run of its campaign.json beside it (`outreach/<campaign>/runs/outreach-<campaign>-<who>/`, kind thread): threads are
 * runs. A connected app is not a device: it is a connection
 * file (./connectors.mjs). Every outbound message is an ACTION under a standing outreach grant (./grants.mjs
 * authorizeOutreach): the principal is the one the connection's credential proves, the action is appended to the
 * thread's own `messages` stream as a `send` command naming the app BEFORE the connected app is called, and its outcome (`sent`, `failed`, or `unknown` when the call may have gone through) is
 * appended after. The words are in the run's conversation (`streams/chat@<host>/`). Nothing is retried here: a failed or
 * unknown action stays that way, and a retry is the caller's decision, recorded as its own action. A message with an
 * incentive that lacks its disclosure is refused (the refusal is recorded too). Follow-ups are tasks in code
 * (`outreach/<campaign>/tasks/<id>.task.tsx`, read and written as ./ontology.mjs reads and writes every task), so the
 * tasks app lists them; `advance` sends the ones that are due, as the caller, and closes each when its send has ended.
 *
 * A connected app is a connector: `{ id, kind, send({ to, subject, body, thread, actionId, principal }) → { ref? } }`. It
 * throws `Error` with `.definitive = true` when it knows nothing left (the app refused, or was never reached), else the
 * outcome is `unknown`. `./connectors.mjs` builds them from ~/.commandagi/connections/<id>.connection.json; a test passes its own.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { readGrants, grantsPath, authorizeOutreach, authorizeWrite } from './grants.mjs';
import { withFileLock } from './versions.mjs';
import { createGrantHolds } from './grant-holds.mjs';
import { appendStrand, appendMemberLine } from './strands.mjs';
import { queryGraph } from '../../domain/world/graphs.js';
import { membersAt, parseMembers } from '../../domain/world/runs.js';
import { addressFor, addressesOf, checkAddress, CONNECTOR_KINDS } from '../../domain/world/connected-apps.js';
import { mergeSettings, parseJsonc } from '../../domain/world/settings.js';
import { MODEL_FLOOR_KEY, floorVerdict, describeFloor, describeRan } from '../../domain/world/model-floor.js';
import { importTextAt, ontologyFormatOf, ontologyText, readOntology } from './ontology.mjs';
import { createGuard } from './outreach-guard.mjs';
import { objects } from '../../domain/world/outreach-compliance.js';
import { reportFiles, validateCoverage, distributionRows, distributionSheet, coveragePage } from '../../domain/world/outreach-reports.js';
import {
    campaignFile, taskFile, statusGraphFile, campaignDir, validateCampaign, validateIncentive, validateFollowUp, followUpTask, dueTasks, isOpen, compose,
    checkDisclosure, OUTCOMES, threadPaths, threadRun,
    openThreadStream, rejoinThreadStream, closeThreadStream, checkThreadStream, sendCommand, sendOutcome, refusal, said, incentiveEvent,
    outcomeEvent, parseJsonl, campaignThreads, threadStream, actionStates, messagesLeft, MESSAGES, contactRef, campaignRunsDir, outreachOf,
} from '../../domain/world/outreach.js';
import { RELATIONSHIPS_DIR, KEEP_IN_TOUCH, readRelationships, readTouches, touchLine, touchesFromThreads, calendarTouches, cadence } from '../../domain/world/relationships.js';
import { events as calendarEvents } from '../../domain/world/agenda.js';
import { vcardRows } from '../../domain/world/graph-formats.js';

/** How many conversations one `outreach_inbox` call reads through a messaging app (it has no listing, so each is a call). */
const READS_PER_CALL = 50;
/** The folder a calendar is kept in (`calendar/<name>/*.ics`, docs/formats.md), and how much of it one cadence reads. */
const CALENDAR_DIR = 'calendar';
const CALENDAR_FILES = 500;
const CALENDAR_DEPTH = 3;
/** Occurrences one repeating event gives (a touch needs the latest, so the cap is high; a standing meeting runs to now). */
const CALENDAR_OCCURRENCES = 1000;
/** The status of a follow-up whose send is running: not due, so no advance sends it, and still open, so a reply cancels it. */
const HELD = 'blocked';
const sha = text => createHash('sha256').update(text).digest('hex');
// A file that is not there sets nothing; one that does not parse throws, so a floor is never guessed past.
const readSettingsFile = async file => { let text; try { text = await readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } return parseJsonc(text); };
/** This computer's settings: the global and user levels, merged as the host merges them (./server.mjs). */
const computerSettings = async dirs => mergeSettings({ ...(dirs.global ? { global: await readSettingsFile(path.join(dirs.global, 'settings.json')) } : {}), user: await readSettingsFile(path.join(dirs.user, 'settings.json')) }, { folders: [] });
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const json = x => JSON.stringify(x, null, 2) + '\n';

/**
 * `dirs`: { user } (the user level: grants); `here` (./here.mjs): the folder the call is about, which holds the
 * campaigns (outreach/<campaign>/) and must be one this host writes; `graph(rel) → { def, graph }` reads a `.graph.json`
 * of that folder (mcp.mjs loadGraph); `connectors`: () → Map (or a promise of one) of connector id → connector; `now`:
 * () → ms (a test's clock); `settings`: () → this computer's merged settings (global and user levels), read at each act.
 */
export function createOutreach({ dirs, here, graph, connectors, now = () => Date.now(), seal = null, guard = createGuard({ dirs, now }), settings = () => computerSettings(dirs) }) {
    const iso = () => new Date(now()).toISOString();
    const holds = createGrantHolds(grantsPath(dirs.user));
    /** The call's folder: its address, and its path on this computer (a folder this host does not write holds no campaign). */
    const folder = () => {
        const at = here.need();
        if (!here.writable(at)) throw refuse(`${at} is read-only on this host: outreach keeps its campaigns in a folder of your own`, 403);
        return { at, dir: path.resolve(here.pathOf(at)) };
    };
    const abs = rel => {
        const root = folder().dir, target = path.resolve(root, rel);
        if (!target.startsWith(root + path.sep)) throw refuse('path outside the folder');
        return target;
    };

    /** What a follow-up imports: the one import reader, inside the call's folder (./ontology.mjs `importTextAt`). */
    const importText = rel => importTextAt(abs(rel), folder().dir);
    const readText = async rel => readFile(abs(rel), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    const writeText = async (rel, text) => { await mkdir(path.dirname(abs(rel)), { recursive: true }); await writeFile(abs(rel), text); };
    /**
     * Append one record of a stream, validated first, to this host's own strand with the next seq of that strand and a
     * clock later than every strand of the stream held here (./strands.mjs). Nothing is rewritten.
     */
    const append = (rel, record) => appendStrand(abs(rel), record, { now, seal });
    async function loadCampaign(campaign) {
        const text = await readText(campaignFile(campaign));
        if (text === null) throw refuse(`no campaign ${campaign} in ${folder().at} (${campaignFile(campaign)})`, 404);
        return validateCampaign(JSON.parse(text));
    }
    const runIds = async (dir) => (await readdir(abs(dir), { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name);
    const ctx = { read: readText, runs: runIds, strands: runIds };

    /**
     * Each address a thread of this folder sent to, { person, address, app }: `only`'s threads, or everyone's. A send
     * with an `address` argument names one the card may not hold. The command counts whatever its outcome.
     */
    async function sentAddresses(only) {
        const out = [];
        for (const c of await runIds('outreach')) {
            const runs = only ? [threadPaths(c, only, here.hostId).run] : (await runIds(campaignRunsDir(c))).filter(r => r.startsWith('outreach-'));
            for (const id of runs)
                for (const r of await threadStream(`${campaignRunsDir(c)}/${id}/streams`, MESSAGES.id, ctx))
                    if (r.kind === 'command' && r.to?.address) out.push({ person: r.to.id, address: r.to.address, app: r.app });
        }
        return out;
    }
    /** Every address of a person this host knows: the card's for each kind, and each one their threads sent to. */
    const everyAddress = async node => [...addressesOf(node), ...(await sentAddresses(node.id)).map(s => s.address)];
    /** Every `.ics` under `rel` (a file, or a folder of calendars and their subfolders), in name order, up to the cap. */
    async function icsFiles(rel) {
        const files = [];
        let left = 0;
        const walk = async (p, depth) => {
            if (depth > CALENDAR_DEPTH) return;
            const entries = await readdir(abs(p), { withFileTypes: true }).catch(e => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
            if (entries === null) { // a file named this way, not a folder; a path that is not there holds no calendar
                if (await readText(p) !== null) files.push(p);
                return;
            }
            for (const d of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                if (d.name.startsWith('.') || !d.isDirectory() && !(d.isFile() && /\.ics$/i.test(d.name))) continue;
                const child = `${p}/${d.name}`;
                if (d.isDirectory()) await walk(child, depth + 1);
                else if (files.length >= CALENDAR_FILES) left++;
                else files.push(child);
            }
        };
        await walk(String(rel).replace(/\/+$/, ''), 0);
        return { files, left };
    }
    /**
     * The meetings the folder's calendar holds with its relationships (`calendar`; `calendar/` when the caller names
     * none). Each relationship's addresses are its row's `email` and its card's; a cancelled event is no touch, and the
     * reader runs to `at` so a standing meeting counts as it continues. A calendar the caller names that is not there
     * is refused; a folder that has none is not a problem, it has no meetings to read.
     */
    async function calendarTouchesOf(rel, rows, when, { dir = RELATIONSHIPS_DIR, named = false } = {}) {
        const path = String(rel ?? CALENDAR_DIR).replace(/\/+$/, '');
        const { files, left } = await icsFiles(path);
        if (named && !files.length) throw refuse(`no .ics calendar at ${path} in ${folder().at}`, 404);
        if (!files.length) return { relationships: rows, touches: [], problems: [], calendar: null };
        const problems = [], items = [];
        let count = 0;
        for (const file of files) {
            const text = await readText(file);
            if (text === null) { problems.push({ file, error: 'no such file' }); continue; }
            const read = calendarEvents(text, { horizon: when, cap: CALENDAR_OCCURRENCES });
            count += read.events.length;
            for (const e of read.events) items.push({ ...e, path: file });
        }
        const relationships = [];
        for (const r of rows) {
            const addresses = new Set(r.email ? [String(r.email).toLowerCase()] : []);
            if (r.card && !String(r.card).includes(':'))
                for (const card of vcardRows((await readText(`${dir}/${r.card}`)) ?? '')) for (const a of card.emails) addresses.add(a.toLowerCase());
            relationships.push({ ...r, addresses: [...addresses] });
        }
        if (left) problems.push({ file: path, error: `${left} more .ics files were not read (the cap is ${CALENDAR_FILES})` });
        const touches = calendarTouches({ relationships, events: items, at: when });
        return {
            relationships, touches, problems,
            calendar: files.length ? { path, files: files.length, events: count, touches: touches.length, ...(left ? { left } : {}) } : null,
        };
    }
    const NO_PRINCIPAL = 'outreach acts as a principal: this connection has no principal credential';
    /**
     * The model floor of a connected app (docs/services.md § an account's model floor): the refusal, in words, of an
     * agent's act through `connector`, or null. A platform connector calls the platform with this host's own account
     * key, so the platform sees a person and its door does not hold: this host's door holds instead. It knows the
     * connector's integration (CONNECTOR_KINDS) and not the platform's connection id, so of `connections.modelFloor`
     * only the integration's key and "*" answer here. What the agent runs is what this host launched and what its CLI
     * reported (`who.ran`, ./agent-clis.mjs), never what the agent says; a credential with no run (one kept in
     * principals.json, or an account's) has no verifiable model. A person runs no model and is not held.
     */
    async function floorRefusal(who, connector) {
        if (!who?.principal?.startsWith('agent:')) return null;
        const integration = CONNECTOR_KINDS[connector.kind]?.integration ?? null;
        const ran = who.ran ?? { model: null, why: 'this host launched no run for its credential' };
        let entries;
        try { entries = (await settings()).get(MODEL_FLOOR_KEY); }
        catch (e) { return `${who.principal} may not use ${connector.id}: this computer's settings could not be read (${String(e.message ?? e).slice(0, 200)}), and a model floor is never guessed past.`; }
        const v = floorVerdict(entries, { integration }, ran);
        if (v.ok) return null;
        return `${who.principal} may not use ${connector.id}: connections.modelFloor["${v.key}"] asks ${describeFloor(v.floors)}, and it runs ${describeRan(ran)} (${v.why}). A principal who manages the account changes the floor, or the agent runs on a model that meets it.`;
    }
    /** Grant check for an outreach act of `who` through `app` that sends nothing, so the daily bound does not apply. */
    async function authorized(who, app) {
        if (!who) throw Object.assign(Error(NO_PRINCIPAL), { status: 401 });
        return authorizeOutreach(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, at: folder().at, app, now: now() });
    }
    /**
     * Grant check for a message: the daily bound counts the messages sent under the grant from any folder it covers. The
     * count is the grant's own places in the user level (./grant-holds.mjs `spentUnder`), not a walk of its folder: a
     * grant may name a whole drive, and a walk under the lock that skips a folder lets a send from there past the bound.
     * The place is held until the send command is recorded. → { grant, keep, spend, release }. A dry run holds nothing.
     */
    async function authorizedSend(who, app, { reserve }) {
        if (!who) throw Object.assign(Error(NO_PRINCIPAL), { status: 401 });
        const grants = await readGrants(grantsPath(dirs.user));
        return holds.take(grants.filter(g => g.apps && g.perDay && g.principal === who.principal), g => holds.spentUnder(g.id, now()), sentToday => authorizeOutreach(grants, { principal: who.principal, account: who.account, at: folder().at, app, now: now(), sentToday }), { reserve });
    }
    /** The person's node in the campaign's network. */
    async function person(campaign, nodeId) {
        const { graph: g } = await graph(campaign.network);
        const node = g.nodes.find(n => n.id === nodeId);
        if (!node) throw refuse(`${nodeId} is not in ${campaign.network}`);
        return node;
    }
    /** The conversation's run, started the first time someone in it is written to. */
    async function thread(c, node) {
        const p = threadPaths(c.id, node.id, here.hostId);
        return withFileLock(abs(p.runFile), async () => {
            const text = await readText(p.runFile);
            if (text !== null) return JSON.parse(text);
            const run = threadRun({ campaign: c.id, person: node.id, label: node.label, started: iso() });
            await writeText(p.runFile, json(run));
            return run;
        });
    }
    /**
     * Open (or open again) a stream of the run: `chat`, the conversation (it stays open: anyone may speak in it later),
     * or `messages`, the outbound actions (a span per send; a span left open by a crash ends where it was last known).
     */
    async function bind(c, run, person, which) {
        const p = threadPaths(c.id, person, here.hostId), s = p[which];
        return withFileLock(abs(s.meta), async () => {
            const text = await readText(s.meta);
            let meta;
            if (text === null) meta = openThreadStream(run, which, iso());
            else {
                meta = checkThreadStream(JSON.parse(text), run);
                if (meta.ended === undefined && which === 'chat') return meta; // the conversation stays open
                const last = parseJsonl(await readText(s.records) ?? '').records.at(-1)?.t;
                meta = rejoinThreadStream(meta, iso(), last);
            }
            await writeText(s.meta, json(meta));
            return meta;
        });
    }
    /** The messages stream is closed after each send: its span ends with the outcome. */
    async function unbind(c, run, person) {
        const p = threadPaths(c.id, person, here.hostId);
        await withFileLock(abs(p.messages.meta), async () => {
            const meta = checkThreadStream(JSON.parse(await readText(p.messages.meta)), run);
            await writeText(p.messages.meta, json(closeThreadStream(meta, iso())));
        });
    }
    /** A person or agent takes part in the conversation (members.jsonl) the first time they speak. */
    async function present(c, person, who) {
        const p = threadPaths(c.id, person, here.hostId);
        const { records } = parseMembers(await readText(p.members) ?? '');
        const m = membersAt(records), [kind, id] = [who.split(':')[0], who.slice(who.indexOf(':') + 1)];
        if (!(kind === 'agent' ? m.agents : m.people).includes(id)) await appendMemberLine(abs(p.members), { event: 'join', who }, { now });
    }
    async function say(c, run, personId, record) {
        await bind(c, run, personId, 'chat');
        await present(c, personId, record.from);
        return append(threadPaths(c.id, personId, here.hostId).chat.records, said(record));
    }

    /** The rest of a send, with a place of the day held: every refusal, the record, then the connected app. */
    async function sendHeld(who, args) {
        const domainHold = { release: async () => { } };
        try { return await sendChecked(who, args, domainHold); }
        finally { await domainHold.release(); }
    }

    /** `domainHold.release` is set once the sending domain's place is taken: it ends after the count, or when a refusal gives it back. */
    async function sendChecked(who, { c, through, hold, to, subject, body, ask, target, via, address, attempt, dryRun, recordedAs }, domainHold) {
        const { grant } = hold;
        const node = await person(c, to);
    const actionId = `a-${randomBytes(6).toString('hex')}`;
    const p = threadPaths(c.id, to, here.hostId);
    // A dry run records nothing: it says what would be sent, or which rule refuses it.
    const refused = async (reason, status) => {
        if (dryRun) throw refuse(reason, status);
        const run = await thread(c, node);
        await bind(c, run, to, 'messages');
        await append(p.messages.records, refusal({ action: actionId, by: who.principal, to, app: through, reason }));
        await unbind(c, run, to);
        throw refuse(reason, status);
    };
    const connector = (await connectors()).get(through);
    if (!connector) return refused(`no connected app ${through} on this host (~/.commandagi/connections/${through}.connection.json)`, 424);
    const below = await floorRefusal(who, connector);
    if (below) return refused(below, 403);
    let addr = address ?? addressFor(connector.kind, node);
    if (!addr) return refused(`${to} has no ${CONNECTOR_KINDS[connector.kind].address} address to send to through ${through}; give one (the contact's card, or an address argument)`);
    try { addr = checkAddress(connector.kind, addr); } catch (e) { return refused(e.message); }
    let text = body ?? compose({ to: node.label, from: c.me, goal: c.goal, ask, incentive: c.incentive, via: via?.length ? { id: via[0] } : undefined });
    let subj = subject ?? `${c.goal.slice(0, 60)}`;
    try { checkDisclosure(text, c.incentive); } catch (e) { return refused(e.message, 422); }
    // The outbound guard (docs/outreach.md § compliance): an objection from any address of the person stops every kind
    // of message (the node's id too: that is what an objection from a person with no address is listed under); a message
    // by email also keeps the sender, postal address, opt-out, jurisdiction, domain and warm-up rules.
    const email = CONNECTOR_KINDS[connector.kind].address === 'email';
    let checked = null;
    // The thread's records say how far it is: nothing a caller passes decides a compliance rule (docs/outreach.md § compliance).
    const left = messagesLeft(actionStates(await threadStream(p.streams, MESSAGES.id, ctx)));
    attempt ??= left;
    try {
        const addresses = [addr, ...await everyAddress(node), node.id];
        if (email) {
            checked = await guard.check({ from: connector.from, to: addr, addresses, data: node.data ?? {}, subject: subj, body: text, first: left === 0, reserve: !dryRun, writtenBy: who.principal.startsWith('agent:') ? `An AI agent (${who.principal}) wrote it, under a standing grant from a person` : '' });
            domainHold.release = checked.release;
            text = checked.body; subj = checked.subject;
        }
        else await guard.refuseObjected(addresses);
    } catch (e) { return refused(e.message, e.status ?? 422); }
    if (dryRun) return { dryRun: true, app: through, from: connector.from ?? null, to: addr, subject: subj, body: text, grant: grant.id, ...(checked ? { rule: checked.rule, domain: checked.domain, cap: checked.cap, sentToday: checked.sentToday, unsubscribe: checked.link } : {}) };
    const run = await thread(c, node);
    // 1. Record before sending: the action with its principal, grant and hash, and the conversation's copy of what will be said.
    await bind(c, run, to, 'messages');
    // The guard may have been slow (DNS, the opt-out page), and a place that lapsed may be someone else's by now. The
    // place is spent before the record: a host that dies between the two counts one send too many, never one too few.
    try { await hold.keep(); await hold.spend(now()); }
    catch (e) { await unbind(c, run, to); throw e; }
    const recorded = await append(p.messages.records, sendCommand({ action: actionId, by: who.principal, account: who.account, grant: grant.id, to, address: addr, app: through, subject: subj, bodySha256: sha(text), purpose: ask, incentive: c.incentive, target, via, attempt }));
    recordedAs(actionId);
    if (c.incentive) { await bind(c, run, to, 'chat'); await append(p.chat.records, incentiveEvent({ action: actionId, incentive: c.incentive })); }
    await say(c, run, to, { from: who.principal, text, direction: 'out', subject: subj, action: actionId, app: through });
    // 2. Send through the connected app; the outcome is recorded, never retried.
    let state, ref, error;
    try {
        const r = await connector.send({ to: addr, subject: subj, body: text, thread: run.id, actionId, principal: who.principal, ...(checked ? { unsubscribe: checked.link } : {}) });
        state = 'sent'; ref = r?.ref;
    } catch (e) {
        state = e.definitive ? 'failed' : 'unknown';
        error = String(e.message ?? e).slice(0, 300);
    }
    await append(p.messages.records, sendOutcome({ action: actionId, state, ref, error }));
    await unbind(c, run, to);
    // A failed send gives the place back (the release in sendHeld); sent and unknown count first, then it ends.
    if (checked && state !== 'failed') await guard.counted({ domain: checked.domain, action: actionId, folder: folder().at, state });
    // The message has left: a follow-up that cannot be written is said, never turned into an error of the send.
    let followUp = null;
    if (state === 'sent') try { await schedule(c, { thread: run.id, label: node.label || to, after: actionId, attempt, from: recorded.t }); }
    catch (e) { followUp = `not scheduled: ${String(e.message ?? e).slice(0, 200)}`; }
    return { id: actionId, state, run: threadPaths(c.id, to, here.hostId).runFile, app: through, ...(ref ? { ref } : {}), ...(error ? { error } : {}), ...(followUp ? { followUp } : {}), disclosed: !!c.incentive };
    }

    /** The gate of every send. `attempt` is advance's count of the thread's follow-ups; the tool has no way to pass it. */
    async function gated(who, { campaign, app, dryRun = false, ...message }, attempt) {
        const c = await loadCampaign(campaign);
        const through = app ?? c.apps[0];
        if (!c.apps.includes(through)) throw refuse(`campaign ${c.id} sends through ${c.apps.join(', ')}, not ${through}`);
        const hold = await authorizedSend(who, through, { reserve: !dryRun });
        let action = null;
        try { return await sendHeld(who, { c, through, hold, ...message, attempt, dryRun, recordedAs: id => { action = id; } }); }
        catch (e) { throw action ? Object.assign(e, { action }) : e; }
        finally { await hold.release(); }
    }

    const api = {
        /** The connected apps this host has (by id and kind), and the kinds it does not offer with why. */
        async apps() {
            const map = await connectors();
            return { connectors: [...map.values()].map(x => ({ id: x.id, kind: x.kind, label: x.label })), kinds: Object.entries(CONNECTOR_KINDS).map(([kind, k]) => ({ kind, label: k.label, address: k.address, platform: k.platform })) };
        },

        /** Create the campaign's files (an explicit act under the outreach grant for every app it names). */
        async start(who, { campaign, goal, network, me, app, apps, followUpDays = [7, 21, 60], incentive }) {
            const names = apps?.length ? apps : app ? [app] : [];
            const c = validateCampaign({ id: campaign, goal, principal: who?.principal ?? '', created: iso(), network, me, apps: names, followUpDays, ...(incentive ? { incentive: validateIncentive(incentive) } : {}) });
            for (const a of c.apps) await authorized(who, a);
            if (await readText(campaignFile(c.id)) !== null) throw refuse(`campaign ${c.id} already exists; pick another id (a campaign's files are never overwritten)`, 409);
            const { graph: g } = await graph(c.network);
            if (!g.nodes.some(n => n.id === c.me)) throw refuse(`${c.me} is not a node of ${c.network}`);
            await writeText(campaignFile(c.id), json(c));
            await writeText(statusGraphFile(c.id), json({ name: `${c.goal}: how we are doing`, sources: [{ from: 'outreach', campaign: c.id }], view: { node: c.me, depth: 3, maxNodes: 400 } }));
            return { campaign: c, files: [campaignFile(c.id), statusGraphFile(c.id)] };
        },

        /**
         * Send one message: the grant, the disclosure, the record, then the connected app. → the action's final state
         * ({ id, state, ref?, error?, run, disclosed }). A refusal throws (and is recorded in the thread's run). A throw
         * after the action was recorded names it (`.action`): that message may have left, so it is no refusal.
         */
        async send(who, { campaign, to, subject, body, ask, target, via, address, app, dryRun = false }) {
            return gated(who, { campaign, to, subject, body, ask, target, via, address, app, dryRun });
        },

        /** An objection recorded by a principal (a reply read elsewhere, a call, a note): every sender honours it. */
        async suppress(who, { address, note }) {
            if (!who) throw Object.assign(Error('recording an objection names who recorded it: this connection has no principal credential'), { status: 401 });
            return guard.suppress({ address, way: 'recorded', by: who.principal, note });
        },

        /** A reply that came back (the caller read it through the connected app): into the conversation; open follow-ups end. */
        async reply(who, { campaign, person: who2, text, subject }) {
            const c = await loadCampaign(campaign);
            await authorized(who, c.apps[0]);
            return heard(c, await person(c, who2), who, { text: String(text ?? ''), subject });
        },

        /**
         * Read the replies in one of the campaign's connected apps (its first, or `app`): each message from a person of
         * the campaign's network goes into that person's conversation once (by the app's id of it), as outreach_reply
         * records it: their follow-ups end, and words that object put them on the suppression list. A person is known by
         * the addresses of their card and those their threads sent to through this kind of app. A mailbox or an http
         * bridge lists what it received, so a message from anyone else is listed as unmatched; Slack, Microsoft Teams,
         * Discord and X have no such listing, so each of the network's people is read in their own conversation
         * (`person` narrows it to one), and a conversation that cannot be read is listed with why. Reading writes
         * nothing to anyone: no read mark and no receipt.
         */
        async inbox(who, { campaign, app, person: only, since }) {
            const c = await loadCampaign(campaign);
            const through = app ?? c.apps[0];
            if (!c.apps.includes(through)) throw refuse(`campaign ${c.id} reads ${c.apps.join(', ')}, not ${through}`);
            await authorized(who, through);
            const apps = await connectors(), connector = apps.get(through);
            if (!connector) throw refuse(`no connected app ${through} on this host`, 424);
            const below = await floorRefusal(who, connector);
            if (below) throw refuse(below, 403);
            const kind = CONNECTOR_KINDS[connector.kind];
            if (!connector.read) throw refuse(`${through} is a ${connector.kind} connection, and this host has no way to read its replies: record a reply you read with outreach_reply`, 424);
            const { graph: g } = await graph(c.network);
            const people = new Map();
            const met = (node, address) => { if (node && node.id !== c.me && !people.has(address.toLowerCase())) people.set(address.toLowerCase(), { node, address }); };
            for (const n of g.nodes) for (const address of addressesOf(n, connector.kind)) met(n, address);
            for (const s of await sentAddresses())
                if (s.app === through || CONNECTOR_KINDS[apps.get(s.app)?.kind]?.address === kind.address) met(g.nodes.find(n => n.id === s.person), s.address);
            const since_ = since ? Date.parse(since) : Date.parse(c.created);
            const start = Number.isFinite(since_) ? since_ - 1 : 0;
            const messages = [], unread = [];
            let left = 0;
            if (kind.address === 'email') {
                let listed;
                try { listed = await connector.read({ since: start }); }
                catch (e) { throw refuse(String(e.message ?? e), 502); }
                messages.push(...listed.map(m => ({ ...m, node: people.get(String(m.from).toLowerCase())?.node ?? null })));
            }
            // A messaging app has no listing: one conversation at a time, a bounded number per call (a big network pays
            // for every read), so a caller reads the rest with another call, or names one person.
            else {
                let asked = 0;
                for (const { node, address } of people.values()) {
                    if (only && node.id !== only) continue;
                    if (asked >= READS_PER_CALL) { left++; continue; }
                    asked++;
                    try { messages.push(...(await connector.read({ since: start, to: address })).map(m => ({ ...m, node }))); }
                    catch (e) { unread.push({ person: node.id, error: String(e.message ?? e).slice(0, 300) }); }
                }
            }
            const recorded = [], already = [], unmatched = [];
            for (const m of messages) {
                const node = m.node;
                if (!node) { unmatched.push({ from: m.from, subject: m.subject ?? '' }); continue; }
                const ref = m.messageId || m.id;
                const run = await thread(c, node);
                const chat = await threadStream(threadPaths(c.id, node.id, here.hostId).streams, 'chat', ctx);
                if (chat.some(r => r.kind === 'note' && r.ref === ref)) { already.push({ person: node.id, ref }); continue; }
                const subject = m.subject ?? '';
                const text = String(m.body ?? '').trim() || subject.trim() || '(an empty message)';
                const r = await heard(c, node, who, { text, subject, ref, app: through, address: m.from, receivedAt: m.createdAt ? new Date(m.createdAt).toISOString() : undefined });
                recorded.push({ person: node.id, ref, ...r });
            }
            return { app: through, read: messages.length, recorded, already: already.length, unmatched, ...(unread.length ? { unread } : {}), ...(left ? { left } : {}) };
        },

        /**
         * Record that a person asked for news by email: the EU and UK rules then let a message go to their own address.
         * The evidence is a message they wrote, already in their conversation (`ref` as outreach_inbox recorded it, or
         * the `seq` outreach_reply answered); without it nothing is recorded. An objection, earlier or later, still wins.
         */
        async consent(who, { campaign, person: who2, ref, seq, note }) {
            const c = await loadCampaign(campaign);
            await authorized(who, c.apps[0]);
            const node = await person(c, who2);
            const address = addressFor('mailbox', node);
            if (!address) throw refuse(`${who2} has no mail address in ${c.network}`);
            const tp = threadPaths(c.id, who2, here.hostId), runId = tp.run;
            const chat = await threadStream(tp.streams, 'chat', ctx);
            const from = contactRef(who2);
            const evidence = chat.find(r => r.kind === 'note' && r.direction === 'in' && r.from === from && (ref ? r.ref === ref : r.seq === Number(seq)));
            if (!evidence) throw refuse(`no message from ${who2} ${ref ? `with ref ${ref}` : `at seq ${seq}`} in their conversation: a consent rests on a message they wrote (read it with outreach_inbox or record it with outreach_reply first)`, 404);
            const hit = await guard.objected([address, ...await everyAddress(node), node.id], { pull: false });
            if (hit) throw refuse(`${hit} objected (the suppression list): an objection is never undone by a consent`, 409);
            const r = await guard.consent({ address, by: who.principal, campaign: c.id, run: runId, evidence: ref ? { ref } : { seq: Number(seq) }, note });
            return { consent: r };
        },

        /**
         * The campaign's reports for its customer, as documents in code, written once: the distribution report
         * (`reports/<customer>/<date>-<campaign>-distribution.sheet.tsx`, from the thread runs) and the coverage report
         * (`…-coverage.page.tsx`, from the articles the caller lists; a paid placement is listed apart).
         */
        async report(who, { campaign, customer, date, coverage = [] }) {
            const c = await loadCampaign(campaign);
            await authorized(who, c.apps[0]);
            const day = date ?? iso().slice(0, 10);
            const files = reportFiles({ customer, date: day, campaign: c.id });
            const articles = validateCoverage(coverage);
            for (const f of Object.values(files)) if (await readText(f) !== null) throw refuse(`${f} exists: a report is written once; give another date`, 409);
            const { graph: g } = await graph(c.network);
            const rows = distributionRows(await campaignThreads(c, ctx), g.nodes);
            await writeText(files.distribution, distributionSheet({ campaign: c, customer, date: day, rows }));
            await writeText(files.coverage, coveragePage({ campaign: c, customer, date: day, rows, coverage: articles }));
            return { files: [files.distribution, files.coverage], contacts: rows.length, earned: articles.filter(a => !a.paid).length, paid: articles.filter(a => a.paid).length };
        },

        /** What came of a conversation: success or failure, in words. Open follow-ups end. */
        async outcome(who, { campaign, person: who2, outcome, note }) {
            if (!OUTCOMES.includes(outcome)) throw refuse(`outcome is one of ${OUTCOMES.join(', ')}`);
            const c = await loadCampaign(campaign);
            await authorized(who, c.apps[0]);
            const node = await person(c, who2);
            const run = await thread(c, node);
            await bind(c, run, who2, 'chat');
            await present(c, who2, who.principal);
            const r = await append(threadPaths(c.id, who2, here.hostId).chat.records, outcomeEvent({ outcome, by: who.principal, note }));
            return { run: threadPaths(c.id, who2, here.hostId).runFile, seq: r.seq, closedTasks: await closeTasks(c.id, run.id) };
        },

        /** Follow-ups due now (or at `at`), all campaigns or one. */
        async due({ campaign, at } = {}) {
            const out = [];
            for (const id of campaign ? [campaign] : await campaigns()) out.push(...dueOf(await tasksOf(id), at ? Date.parse(at) : now()).map(f => ({ ...f.task, person: f.person, file: f.file })));
            return { at: new Date(at ? Date.parse(at) : now()).toISOString(), due: out };
        },

        /**
         * Send every follow-up that is due, as the caller, under an outreach grant asked for before any task is touched.
         * A task is held while its send runs, so a second advance passes over it. Its message is composed again (with its
         * disclosure when the campaign has an incentive) and sent through the same gate; the next one is scheduled by the
         * send itself. It closes (done) when the send ends sent, failed or unknown: a message that may have left is not
         * sent again. A refusal sends nothing, so the task opens again and the result says why. The attempt is one more
         * than the thread's follow-ups that are done. A conversation that has since been answered or decided has no open
         * task, so nothing goes to it.
         */
        async advance(who, { campaign, at }) {
            const c = await loadCampaign(campaign);
            await authorized(who, c.apps[0]);
            const when = at ? Date.parse(at) : now();
            const results = [];
            /** The message's result stands whatever happens to the task, so a task that cannot be written is said, and stays held. */
            const settled = async (edit, f) => {
                try { await edit(f); return {}; }
                catch (e) { return { held: `the task stays blocked: ${String(e.message ?? e).slice(0, 200)}` }; }
            };
            for (const f of dueOf(await tasksOf(c.id), when)) {
                if (!await holdTask(f, when)) continue;
                const named = { task: f.task.id, person: f.person };
                try {
                    const attempt = 1 + (await tasksOf(c.id)).filter(x => x.task.threadId === f.task.threadId && x.task.status === 'done').length;
                    const r = await gated(who, { campaign: c.id, to: f.person, ask: `Following up on my earlier note about ${c.goal}; no pressure, and thank you for considering it.`, subject: `Re: ${c.goal.slice(0, 60)}` }, attempt);
                    results.push({ ...named, ...r, ...await settled(sentTask, f) });
                } catch (e) {
                    if (e.action) results.push({ ...named, id: e.action, state: 'unknown', error: String(e.message ?? e).slice(0, 300), ...await settled(sentTask, f) });
                    else results.push({ ...named, state: 'refused', error: e.message, ...await settled(releaseTask, f) });
                }
            }
            return { results };
        },

        /**
         * Who is due a touch (docs/outreach.md § relationships): the rows and touches of the relationships folder `path`
         * (default `relationships`), every message the keep-in-touch campaign sent to a relationship's node, and every
         * meeting the calendar holds with a relationship (its `.ics` files, `calendar`). Reads only; the touch itself is
         * an `outreach_send` in that campaign under its grant, or a line of `touches.jsonl`, or the calendar's own event.
         */
        async cadence({ path: dir = RELATIONSHIPS_DIR, campaign = KEEP_IN_TOUCH, calendar, at } = {}) {
            dir = String(dir).replace(/\/+$/, '');
            const csv = await readText(`${dir}/relationships.csv`);
            if (csv === null) throw refuse(`no ${dir}/relationships.csv in ${folder().at}`, 404);
            const when = at === undefined ? now() : Date.parse(at);
            if (!Number.isFinite(when)) throw refuse('at is an ISO 8601 time');
            const rows = readRelationships(csv), own = readTouches(await readText(`${dir}/touches.jsonl`) ?? '');
            let sent = [];
            if (await readText(campaignFile(campaign)) !== null) {
                const c = await loadCampaign(campaign);
                sent = touchesFromThreads(await campaignThreads(c, ctx), t => threadPaths(c.id, t.person, here.hostId).runFile);
            }
            const cal = await calendarTouchesOf(calendar, rows.relationships, when, { dir, named: calendar !== undefined });
            const list = cadence({ relationships: cal.relationships, touches: [...own.touches, ...sent, ...cal.touches], at: when });
            return {
                at: new Date(when).toISOString(), campaign, due: list.filter(x => x.due), upcoming: list.filter(x => !x.due),
                calendar: cal.calendar,
                problems: [...rows.problems.map(p => ({ file: `${dir}/relationships.csv`, ...p })), ...own.problems.map(p => ({ file: `${dir}/touches.jsonl`, ...p })), ...cal.problems],
            };
        },

        /**
         * Record a touch of a relationship (docs/outreach.md § relationships): a meeting, a call, a message no run holds,
         * as one line of the relationships folder's `touches.jsonl`, naming who recorded it and the evidence's ref. A
         * touch is a fact of this folder, so a files grant on the file covers it: recording a meeting is no message, and
         * an outreach grant is not what writes one. `outreach_cadence` then dates the relationship from it.
         */
        async touch(who, { relationship, way, note, ref, t, path: dir = RELATIONSHIPS_DIR } = {}) {
            if (!who) throw Object.assign(Error('recording a touch names who recorded it: this connection has no principal credential'), { status: 401 });
            dir = String(dir).replace(/\/+$/, '');
            const csv = await readText(`${dir}/relationships.csv`);
            if (csv === null) throw refuse(`no ${dir}/relationships.csv in ${folder().at}`, 404);
            const rows = readRelationships(csv);
            const known = rows.relationships.find(r => r.id === relationship);
            if (!known) {
                const broken = rows.problems.find(p => String(p.error).startsWith(`${relationship}: `));
                throw refuse(broken ? `${dir}/relationships.csv line ${broken.line}: ${broken.error}` : `no relationship ${relationship} in ${dir}/relationships.csv`, 422);
            }
            const when = t ?? iso();
            if (!Number.isFinite(Date.parse(when))) throw refuse('t is an ISO 8601 time (when the touch happened)');
            if (Date.parse(when) > now()) throw refuse(`${when} is later than now: a touch is something that happened, not a time to come`);
            const line = touchLine({ t: when, relationship, way, by: who.principal, note, ref });
            const file = `${dir}/touches.jsonl`;
            const target = `${folder().at}/${file}`;
            const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target, now: now() });
            const touch = await withFileLock(abs(file), async () => {
                const text = await readText(file) ?? '';
                await writeText(file, (text && !text.endsWith('\n') ? `${text}\n` : text) + JSON.stringify(line) + '\n');
                return line;
            });
            const touches = readTouches(await readText(file) ?? '').touches;
            const due = cadence({ relationships: rows.relationships, touches, at: now() }).find(x => x.relationship === relationship) ?? null;
            return { file, grant: grant.id, touch, due };
        },

        /** How we are doing: counts, every person's state, and the 1st–3rd-order graph around you with statuses. */
        async status({ campaign }) {
            const c = await loadCampaign(campaign);
            const threads = await campaignThreads(c, ctx);
            const actions = threads.flatMap(t => [...t.actions.values()]);
            const g = await graph(statusGraphFile(c.id));
            const view = queryGraph(g.graph, { node: c.me, depth: 3, maxNodes: 400 });
            const people = view.nodes.filter(n => n.status).map(n => ({ id: n.id, label: n.label, status: n.status, ...(n.data?.outreach?.run ? { run: n.data.outreach.run } : {}) }));
            const counts = { actions: actions.length, sent: 0, failed: 0, unknown: 0, refused: 0 };
            for (const a of actions) counts[a.state] = (counts[a.state] ?? 0) + 1;
            const by = { success: 0, failure: 0, pending: 0, unknown: 0 };
            for (const p of people) by[p.status]++;
            return { campaign: c, threads: threads.map(t => threadPaths(c.id, t.person, here.hostId).runFile), counts, people: by, statuses: people, tasks: (await tasksOf(c.id)).filter(f => isOpen(f.task)).length, graph: { file: statusGraphFile(c.id), nodes: view.nodes.length, edges: view.edges.length }, problems: g.graph.problems };
        },
    };

    /**
     * A message from a person into their conversation (they join it); their follow-ups end; words that object suppress
     * every address of theirs the host knows: the one the message came from, the card's and those their threads sent
     * to, so the objection still holds when the next campaign reaches them another way. The addresses are read before
     * the message is recorded: a recorded message is not read again, so a failed read here must not lose an objection.
     */
    async function heard(c, node, who, { text, subject, ref, app, address, receivedAt }) {
        const run = await thread(c, node);
        const known = objects(text) ? [address, ...await everyAddress(node)].filter(Boolean) : null;
        const r = await say(c, run, node.id, { from: contactRef(node.id), text, direction: 'in', subject, recordedBy: who.principal, ref, app, receivedAt });
        let objected = null;
        if (known) {
            for (const a of new Set(known.length ? known.map(k => k.toLowerCase()) : [node.id])) {
                const s = await guard.suppress({ address: a, way: 'reply', by: who.principal, note: `reply in ${run.id}` });
                objected = objected ?? s;
            }
        }
        return { run: threadPaths(c.id, node.id, here.hostId).runFile, seq: r.seq, closedTasks: await closeTasks(c.id, run.id), ...(objected ? { suppressed: objected.address } : {}) };
    }

    async function campaigns() {
        const out = [];
        for (const d of await readdir(abs('outreach')).catch(() => [])) if (await readText(campaignFile(d)) !== null) out.push(d);
        return out;
    }
    /**
     * The campaign's follow-ups, each { task, person, file, text }: a task in code in its tasks/ folder, read by running it,
     * whose thread is a run of this campaign; the person is that run's. Any other file there is left alone.
     */
    async function tasksOf(campaign) {
        const out = [], dir = `${campaignDir(campaign)}/tasks`, runs = new Map();
        for (const name of await readdir(abs(dir)).catch(() => [])) {
            if (ontologyFormatOf(name) !== 'task') continue;
            const file = `${dir}/${name}`, text = await readText(file);
            try {
                const task = validateFollowUp(await readOntology(abs(file), text, importText(file)));
                if (!/^[a-z0-9-]+$/.test(task.threadId) || !task.threadId.startsWith(`outreach-${campaign}-`)) continue;
                if (!runs.has(task.threadId)) runs.set(task.threadId, outreachOf(JSON.parse(await readText(`${campaignRunsDir(campaign)}/${task.threadId}/run.json`) ?? 'null')));
                const of = runs.get(task.threadId);
                if (of?.campaign === campaign) out.push({ task, person: of.person, file, text });
            } catch { /* not a follow-up of this campaign */ }
        }
        return out;
    }
    const dueOf = (list, at) => dueTasks(list.map(f => f.task), at).map(t => list.find(f => f.task === t));
    /**
     * One edit of a follow-up's code, one writer at a time over every process of this computer (the host and each
     * `commandagi mcp`). `change(task)` → the fields to set, or null for no edit. → whether this edited it.
     */
    function editTask(f, change) {
        return holds.appending(abs(f.file), async () => {
            const text = await readText(f.file);
            if (text === null) return false;
            const task = text === f.text ? f.task : validateFollowUp(await readOntology(abs(f.file), text, importText(f.file)));
            const fields = change(task);
            if (!fields) return false;
            await writeText(f.file, await ontologyText(abs(f.file), { ...task, ...fields, updatedAt: now() }, text, importText(f.file)));
            return true;
        });
    }
    /** Close a follow-up (`done` or `cancelled`), unless someone closed it first. → whether this closed it. */
    const closeTask = (f, status) => editTask(f, task => isOpen(task) ? { status, closedAt: now() } : null);
    const sentTask = f => closeTask(f, 'done');
    /**
     * Hold a follow-up that is still due for its send. → whether this holds it. A host that dies in the send leaves the
     * task `blocked`: a message may have left, so nothing sends it until a person has read the thread and moved it.
     */
    const holdTask = (f, at) => editTask(f, task => dueTasks([task], at).length ? { status: HELD } : null);
    /** A send that was refused: the follow-up is as it was, unless someone moved it meanwhile. */
    const releaseTask = f => editTask(f, task => task.status === HELD ? { status: f.task.status ?? 'todo' } : null);
    /** A reply or an outcome cancels the thread's open follow-ups. → how many. */
    async function closeTasks(campaign, runId) {
        let n = 0;
        for (const f of (await tasksOf(campaign)).filter(f => isOpen(f.task) && f.task.threadId === runId)) if (await closeTask(f, 'cancelled')) n++;
        return n;
    }
    async function schedule(c, { thread: runId, label, after, attempt, from }) {
        const days = c.followUpDays ?? [];
        if (attempt >= days.length) return null;
        const task = followUpTask({ thread: runId, label, after, attempt, from, days: days[attempt] });
        await writeText(taskFile(c.id, task.id), await ontologyText(taskFile(c.id, task.id), task));
        return task;
    }
    return api;
}
