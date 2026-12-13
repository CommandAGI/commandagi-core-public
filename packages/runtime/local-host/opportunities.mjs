/**
 * The market manager on this host (docs/market-manager.md): the board of a folder, an opportunity's history, and its
 * channels' reads and publishes. MCP tools `opportunity_board`, `opportunity_record`, `opportunity_observe`,
 * `opportunity_discover` and `opportunity_publish` (mcp.mjs).
 *
 *   board({ today })              every opportunity of the call's folder from its homes (a .opportunity.tsx, an
 *                                 application folder, a capital round, a .company.tsx's <Deal>s), each history read
 *   record(who, { path, event })  one record of an opportunity's history, under a files grant on its run
 *   observe(who, { path })        a listing's channel read now with its source adapter, its numbers one observation
 *   discover({ channel, text })   a channel's discovery read now; nothing is written
 *   publish(who, { path, draft }) an approved draft sent to its channel, under an outreach grant naming the channel:
 *                                 its command recorded first, then what became of it; never retried
 *
 * Reads go through the sources catalog (planSource, readSource): a held term or a missing account stops a read before
 * any request, and the accounts are this host's service accounts (secrets.mjs), never a person's connected account.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readGrants, grantsPath, authorizeWrite, authorizeOutreach } from './grants.mjs';
import { withFileLock } from './versions.mjs';
import { appendStrand, readStream } from './strands.mjs';
import { readOntology } from './ontology.mjs';
import { runCodeHeadless } from './code.mjs';
import { pipeline, stagesOf } from '../../domain/world/company-deals.js';
import { secretsPath, accountsHeld } from './secrets.mjs';
import { chooseAccount, fieldsFor, memoryMarks, servicesOf } from '../../domain/world/services.js';
import { sourceById } from '../../domain/world/sources.js';
import { planSource, readSource } from '../../domain/world/source-read.js';
import { openStream, rejoinStream, closeStream, validateStream, parseRecords } from '../../domain/world/streams.js';
import { applicationBoard, applicationFields } from '../../domain/world/capital.js';
import { csvObjects } from '../../domain/world/statistics.js';
import { CHANNELS, channelOf, publishRefusal } from '../../domain/world/channels.js';
import {
    HISTORY, HISTORY_STREAM, EXTERNAL_EVENTS, fromApplication, fromDeal, fromFile, marketBoard, marketRecord, openCalls, opportunityRun, opportunityRunDir,
} from '../../domain/world/opportunities.js';

const OPPORTUNITY = /\.opportunity\.(?:[jt]sx|py|rs)$/i;
/** A capital round file (docs/capital.md § cycles): its program records are the board's open calls. */
const ROUND = /(^|\/)capital\/[^/]+\/\d{4}-(?:WINTER|SPRING|SUMMER|FALL)\.json$/;
const COMPANY = /\.company\.(?:[jt]sx)$/i;
const COMPANIES_MAX = 40;
const TASK = /\.task\.(?:[jt]sx|py|rs)$/i;
const SKIP = new Set(['runs', 'node_modules', '.git', '.commandagi', 'dist', 'target']);
const DEPTH = 8, FILES = 2000;
const refuse = (message, status = 400) => Object.assign(Error(message), { status });

export function createOpportunities({ dirs, here, now = () => Date.now(), seal = null, fetchImpl = (...a) => fetch(...a), env = process.env, channels = CHANNELS }) {
    const iso = () => new Date(now()).toISOString();
    const marks = memoryMarks();
    /** The call's folder: its address and its path here. A read needs no write; a write needs a folder of your own. */
    const folder = ({ write = false } = {}) => {
        const at = here.need();
        if (write && !here.writable(at)) throw refuse(`${at} is read-only on this host: an opportunity's history is written in a folder of your own`, 403);
        return { at, dir: path.resolve(here.pathOf(at)) };
    };
    const abs = (rel, opts) => {
        const root = folder(opts).dir, target = path.resolve(root, rel);
        if (target !== root && !target.startsWith(root + path.sep)) throw refuse('path outside the folder');
        return target;
    };
    const readText = async (rel, opts) => readFile(abs(rel, opts), 'utf8').catch(e => { if (e.code === 'ENOENT' || e.code === 'EISDIR') return null; throw e; });
    const channel = id => (channels[id] ? channels[id] : channelOf(id));

    /** The files of the folder at most DEPTH deep, runs and build folders left out, in name order. */
    async function walk() {
        const out = [];
        const go = async (rel, depth) => {
            if (depth > DEPTH || out.length >= FILES) return;
            const entries = await readdir(abs(rel || '.'), { withFileTypes: true }).catch(() => []);
            for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                if (e.name.startsWith('.') && e.name !== '.') continue;
                const p = rel ? `${rel}/${e.name}` : e.name;
                if (e.isDirectory()) { if (!SKIP.has(e.name)) await go(p, depth + 1); }
                else if (e.isFile()) out.push(p);
            }
        };
        await go('', 0);
        return out;
    }
    /** The opportunity a file declares, read here. Throws with the reason a file does not read. */
    async function opportunityAt(rel) {
        if (!OPPORTUNITY.test(rel)) throw refuse(`${rel} is not an opportunity in code (<name>.opportunity.tsx, .py or .rs)`);
        const text = await readText(rel);
        if (text === null) throw refuse(`no ${rel} in ${folder().at}`, 404);
        return { text, doc: await readOntology(rel, text) };
    }
    /**
     * The company files by convention (docs/organization.md): in the folder, one folder down, or in `companies/<name>/`,
     * never deeper, and at most COMPANIES_MAX of them run. The folder of a call is the search path's bound.
     */
    const companyFilesOf = files => files.filter(f => COMPANY.test(f) && /^(?:[^/]+\/)?[^/]+$|^companies\/[^/]+\/[^/]+$/.test(f)).slice(0, COMPANIES_MAX);
    /** The company a file declares, run in the code sandbox: its document and its pipeline's stages. Throws with the reason it does not run. */
    async function companyAt(rel) {
        const text = await readText(rel);
        if (text === null) throw refuse(`no ${rel} in ${folder().at}`, 404);
        const out = await runCodeHeadless({ path: path.posix.basename(rel), source: text }, { folder: path.dirname(abs(rel)) });
        const document = out.document?.format === 'company' ? out.document.document : null;
        if (!document) throw refuse(`declares no company: ${out.runs?.[0]?.error ?? out.error ?? 'its default export is not a <Company>'}`, 422);
        return { document, stages: stagesOf(document) };
    }
    const historyDir = rel => path.posix.join(path.posix.dirname(rel), opportunityRunDir(rel));
    const historyFile = rel => `${historyDir(rel)}/streams/${HISTORY_STREAM}@${here.hostId}/records.jsonl`;
    /** The merged history of an opportunity: every replica's strand in one order. */
    const historyOf = async rel => (await readStream(abs(historyDir(rel)), HISTORY_STREAM)).records ?? [];

    /**
     * Append one record to an opportunity's history: run.json the first time, then a span of the history stream around
     * the record (a stream left open would read as interrupted). The grant is checked by the caller.
     */
    async function append(rel, title, record) {
        const run = path.posix.join(historyDir(rel), 'run.json'), meta = path.posix.join(historyDir(rel), `streams/${HISTORY_STREAM}@${here.hostId}/stream.json`);
        const opts = { write: true };
        return withFileLock(abs(run, opts), async () => {
            let r = JSON.parse(await readText(run, opts) ?? 'null');
            if (!r) {
                r = opportunityRun({ path: rel, started: iso(), title });
                await mkdir(path.dirname(abs(run, opts)), { recursive: true });
                await writeFile(abs(run, opts), `${JSON.stringify(r, null, 2)}\n`);
            }
            const held = await readText(meta, opts);
            let m;
            if (held === null) m = openStream(r, null, HISTORY, iso());
            else {
                const last = parseRecords(await readText(historyFile(rel), opts) ?? '').records.at(-1)?.t;
                m = rejoinStream(validateStream(JSON.parse(held), r), iso(), { knownUntil: last });
            }
            await mkdir(path.dirname(abs(meta, opts)), { recursive: true });
            await writeFile(abs(meta, opts), `${JSON.stringify(m, null, 2)}\n`);
            const written = await appendStrand(abs(historyFile(rel), opts), record, { now, seal });
            await writeFile(abs(meta, opts), `${JSON.stringify(closeStream(m, iso()), null, 2)}\n`);
            return written;
        });
    }
    /** The files grant that lets `who` write an opportunity's history. */
    async function mayWrite(who, rel) {
        if (!who?.principal) throw refuse('a principal credential is required to record anything', 401);
        return authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: `${folder({ write: true }).at}/${historyFile(rel)}`, now: now() });
    }
    /** One account's fields for an adapter, from this host's service accounts (never a person's connection). */
    async function secretsFor(adapter) {
        const held = await accountsHeld(secretsPath(dirs.user), env), all = [...adapter.needs, ...(adapter.optional ?? [])], secrets = {};
        let account = null;
        for (const service of servicesOf(all)) {
            const list = held[service] ?? [];
            const pick = chooseAccount({ service, accounts: list, marks: await marks.get(list.map(a => a.id)), purpose: 'source', needs: adapter.needs, now: now() });
            if (!pick.account) continue;
            Object.assign(secrets, fieldsFor(pick.account, all));
            account ??= pick.account.id;
        }
        return { secrets, account };
    }
    /** A channel's read through its source adapter: { records, url, fetchedAt, account } or a refusal that says why. */
    async function readChannel(ch, which, arg) {
        const cap = ch[which];
        if (!cap) throw refuse(`${ch.name} has no ${which} read${ch.publish?.why ? `: ${ch.publish.why}` : ''}`, 409);
        const adapter = sourceById(cap.source), params = cap.params(arg);
        const { secrets, account } = await secretsFor(adapter);
        const plan = planSource(adapter, params, { secrets, now: now() });
        if (plan.kind === 'blocked') throw refuse(plan.needs.startsWith('consent:')
            ? `${ch.name}'s reads are held by its terms (${plan.needs}): nothing reads it by automated means until its holder answers`
            : `${ch.name}'s read needs ${plan.needs} (a service account of this host: commandagi secret set)`, 409);
        if (plan.kind !== 'requests') throw refuse(`${ch.name}'s read did not plan: ${plan.error}`, 502);
        const out = await readSource(adapter, params, plan.requests, { fetch: fetchImpl, now, secrets });
        if (out.kind === 'failed') throw refuse(`${ch.name}'s read failed: ${out.error}`, 502);
        return { adapter, params, records: out.records ?? [], url: out.url, fetchedAt: out.fetchedAt, account };
    }

    return {
        /** The board of the call's folder (docs/market-manager.md § the board). */
        async board({ today, horizonDays } = {}) {
            const files = await walk(), problems = [], opportunities = [], histories = new Map();
            for (const rel of files.filter(f => OPPORTUNITY.test(f))) {
                try {
                    const o = fromFile({ path: rel, doc: (await opportunityAt(rel)).doc });
                    opportunities.push(o);
                    histories.set(o.id, await historyOf(rel));
                }
                catch (e) { problems.push(`${rel}: ${e.message}`); }
            }
            const day = today ?? iso().slice(0, 10);
            for (const rel of companyFilesOf(files)) {
                try {
                    const { document, stages } = await companyAt(rel);
                    for (const row of pipeline(document, { on: day }).deals) opportunities.push(fromDeal(row, { file: rel, stages }));
                }
                catch (e) { problems.push(`${rel}: ${e.message}`); }
            }
            const readmes = files.filter(f => /(^|\/)applications\/[^/]+\/README\.md$/.test(f));
            const folders = [];
            for (const readme of readmes) {
                const dir = readme.slice(0, -'/README.md'.length), steps = [];
                for (const t of files.filter(f => f.startsWith(`${dir}/owner-steps`) && TASK.test(f))) {
                    try { const d = await readOntology(t, await readText(t) ?? ''); steps.push({ path: t, title: d.title, status: d.status, dueAt: d.dueAt }); }
                    catch (e) { problems.push(`${t}: ${e.message}`); }
                }
                folders.push({ folder: dir, readme: await readText(readme) ?? '', outcome: csvObjects(await readText(`${dir}/outcome.csv`) ?? ''), steps });
            }
            for (const row of applicationBoard(folders, day)) opportunities.push(fromApplication(row));
            // An open call a folder names (any outcome) is that folder's: it is not shown twice.
            const claimed = new Set(folders.map(f => applicationFields(f.readme).about).filter(Boolean));
            const rounds = [];
            for (const rel of files.filter(f => ROUND.test(f))) {
                try { rounds.push({ file: rel, round: JSON.parse(await readText(rel) ?? 'null') }); }
                catch (e) { problems.push(`${rel}: ${e.message}`); }
            }
            opportunities.push(...openCalls(rounds, { today: day, claimed }));
            const board = marketBoard(opportunities, { today: day, horizonDays, histories });
            return { folder: folder().at, ...board, opportunities: opportunities.map(o => ({ id: o.id, home: o.home, kind: o.kind, title: o.title, stage: o.stage, status: o.status, deadline: o.deadline, owner: o.owner, channel: o.channel ?? null, path: o.path })), problems };
        },

        /** One record of an opportunity's history; an act outside the account is publish's to record. */
        async record(who, { path: rel, event, t, ...fields } = {}) {
            if (EXTERNAL_EVENTS.includes(event)) throw refuse(`a ${event} is an act outside the account: opportunity_publish records it, before and after it acts`, 409);
            const { doc } = await opportunityAt(rel);
            const grant = await mayWrite(who, rel);
            const when = t ?? iso();
            if (!Number.isFinite(Date.parse(when)) || Date.parse(when) > now()) throw refuse('t is when it happened: an ISO 8601 time, not later than now');
            let record;
            try { record = marketRecord({ ...fields, t: when, event, by: who.principal }); }
            catch (e) { throw refuse(e.message, 422); }
            const written = await append(rel, doc.title, record);
            return { path: rel, history: historyFile(rel), grant: grant.id, record: written };
        },

        /** A listing's channel read now; its numbers recorded as one observation with their provenance. */
        async observe(who, { path: rel } = {}) {
            const { doc } = await opportunityAt(rel);
            if (doc.kind !== 'listing' || !doc.channel || !doc.handle) throw refuse(`${rel} is not a listing with a channel and a handle: only a listing is observed on its channel`, 409);
            const ch = channel(doc.channel);
            const grant = await mayWrite(who, rel);
            const read = await readChannel(ch, 'metrics', doc.handle);
            const values = ch.metrics.values(read.records, doc.handle);
            if (!values || !Object.keys(values).length) throw refuse(`${ch.name}'s read holds no ${doc.handle}: ${read.records.length} records, none of it`, 404);
            const record = marketRecord({
                t: iso(), event: 'observation', by: who.principal, values, channel: ch.id, handle: doc.handle,
                provenance: { source: read.adapter.id, way: `${ch.name}'s ${read.adapter.id} read from this host${read.account ? ` as service account ${read.account}` : ', keyless'}`, reader: `adapter:${read.adapter.id}`, at: read.fetchedAt, url: read.url },
            });
            const written = await append(rel, doc.title, record);
            return { path: rel, history: historyFile(rel), grant: grant.id, values, record: written };
        },

        /** A channel's discovery read now: what it lists for a text (an org, a search); nothing is written. */
        async discover({ channel: id, text } = {}) {
            if (!text || typeof text !== 'string') throw refuse('text is what to look for on the channel (an org, a search text)');
            const ch = channel(id);
            const read = await readChannel(ch, 'discover', text);
            return { channel: ch.id, source: read.adapter.id, url: read.url, fetchedAt: read.fetchedAt, records: read.records.map(r => ({ key: r.key, class: r.class, at: r.at, title: r.title, about: r.about, data: r.data })) };
        },

        /**
         * An approved draft sent to its channel: refused unless a principal approved it in the file, the channel can
         * publish from this host, and `who` holds an outreach grant that names the channel in this folder. The
         * command is recorded before the channel is called; then what became of it. Nothing is retried.
         */
        async publish(who, { path: rel, draft: draftId } = {}) {
            if (!who?.principal) throw refuse('a principal credential is required to publish', 401);
            const { doc } = await opportunityAt(rel);
            const draft = (doc.drafts ?? []).find(d => d.id === draftId);
            if (!draft) throw refuse(`${rel} has no <draft id="${draftId}">`, 404);
            if (!draft.approvedBy) throw refuse(`no principal approved <draft id="${draftId}">: a draft is all that exists until a principal approves it (approvedBy, approvedAt in the file)`, 409);
            const ch = channel(draft.channel ?? doc.channel);
            const why = publishRefusal(ch);
            if (why) throw refuse(`${ch.name} cannot publish from this host: ${why}`, 409);
            const at = folder({ write: true }).at;
            const grant = authorizeOutreach(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, at, app: ch.id, now: now() });
            const event = draft.to ? 'message-sent' : doc.kind === 'listing' ? 'listing' : 'campaign';
            const ref = `${path.posix.basename(rel)}#draft:${draft.id}`;
            const { secrets, account } = await secretsFor({ needs: ch.publish.needs ?? [], optional: [] });
            const missing = (ch.publish.needs ?? []).filter(n => !Object.hasOwn(secrets, n));
            if (missing.length) throw refuse(`${ch.name}'s publish needs ${missing.join(', ')} (a service account of CommandAGI's on this host)`, 409);
            await append(rel, doc.title, marketRecord({ t: iso(), event, kind: 'command', by: who.principal, draft: draft.id, ref, grant: grant.id, channel: ch.id, ...(account ? { account } : {}), approvedBy: draft.approvedBy }));
            let state, receipt = null, error = null;
            try {
                const request = ch.publish.request({ draft, opportunity: doc, secrets });
                const res = await fetchImpl(request.url, { method: request.method ?? 'POST', headers: request.headers, body: request.body });
                const text = await res.text();
                if (res.ok) { state = 'sent'; receipt = ch.publish.receipt?.(text) ?? null; }
                else if (res.status >= 500) { state = 'unknown'; error = `HTTP ${res.status}`; }
                else { state = 'failed'; error = `HTTP ${res.status}`; }
            }
            catch (e) {
                // A timeout or a reset after the request went out: it may have reached the channel.
                state = 'unknown'; error = String(e?.message ?? e).slice(0, 300);
            }
            const outcome = await append(rel, doc.title, marketRecord({ t: iso(), event, kind: 'event', state, by: who.principal, draft: draft.id, ref: receipt ?? ref, channel: ch.id, ...(error ? { note: error } : {}) }));
            return { path: rel, history: historyFile(rel), grant: grant.id, state, receipt, record: outcome };
        },
    };
}
