/**
 * REALTIME SESSIONS ON THIS HOST (docs/realtime-agents.md § where a session runs): a thread's agent that is a realtime
 * model, run by the one session engine (domain/world/realtime.js) over ports this host gives it.
 *
 *   agents      the realtime bases this host runs (REALTIME_AGENTS): the catalog's realtime bases (REALTIME_BASES, the
 *               files global/agents/<id>/agent.tsx) whose harness runs on `host`, each metered at its row of the
 *               price catalog (realtime-prices.js). Each acts as agent:<id>@<host>. A thread starts with one as any
 *               program harness does (POST /agents/threads { agent }).
 *   sessions    open({ run, media, budget, reply }) plans a session (sessionPlan: what the harness cannot do is refused
 *               with the engine's code), dials the provider with the person's own key (`<service>.API_KEY` in this
 *               host's secret store, ./secrets.mjs) and answers a socket for the page (`socket`: a path with a key good
 *               once). A thread has at most one session: a new one ends the one before.
 *   accounts    the provider's socket is dialled with the person's accounts of its service in turn (services.js
 *               runWithAccounts): an account whose socket the provider closes before it opens, or whose first message
 *               is an error about the account (a key not accepted, a quota used up, a rate limit), is held and the next
 *               one is tried. That is before the model was given anything; a session that opened never moves.
 *   the page    over that socket the page sends { audio, format: pcm16@24000, b64 }, { frame, source, b64, mime },
 *               { video, source, on } (the camera or the screen turned on or off in a voice session: the same session
 *               goes on), { text }, { stop }; this host sends { audio }, { clear }, { line, from, text } and { end, reason }.
 *   text turns  a typed message in such a thread is a text turn of its session: of the live one, else of a session
 *               with no medium that replies in text (kept open while the thread is used, closed after IDLE_MS).
 *   records     the session's stream streams/realtime-<agent>@<host>/ (the engine's records, written in order); what
 *               was heard and said is the thread's conversation. A session ends at its cap, at stop, at end_session,
 *               when the page's socket closes (ended), or when the provider's socket drops (unknown).
 *   tools       end_session (the engine's); read_file and list_worlds through this host's MCP door, as the agent's
 *               principal; for a unit medium, the unit's tools from ./realtime-units.mjs (through the control path).
 *               Each action on a unit is also a line of the agent's in the conversation, with its answer.
 *
 * Nothing is retried: a provider that refuses or drops ends the session, and a new one is the person's act.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { timingChannelOf } from '../../domain/world/bytes.js';
import { soundStreams, SOUND_FORMAT, wavClip, sessionPlan, createRealtimeSession, REALTIME_DETAILS, PROTOCOLS, realtimeStream, RealtimeError, isVideo } from '../../domain/world/realtime.js';
import { harnessOf, REALTIME_BASES } from '../../domain/world/harnesses.js';
import { realtimePriceOf, realtimeRates } from '../../domain/world/realtime-prices.js';
import { hostSlug } from '../../domain/world/agent-clis.js';
import { accountsHeld } from './secrets.mjs';
import { runWithAccounts, memoryMarks, unavailableText } from '../../domain/world/services.js';
import { acceptSocket } from './websocket.mjs';
import { unitSource, unitVideoSource } from './realtime-units.mjs';
import { LOOPBACK_HOST } from './paths.mjs';

const refuse = (message, status = 422, extra = {}) => Object.assign(Error(message), { status, ...extra });
/** A text session nobody used for this long is closed. */
const IDLE_MS = 10 * 60_000;
/** A typed turn that has no answer in this time ends unknown. */
const TURN_MS = 90_000;
/** The lines of the conversation a new session is told, so it goes on where the last one ended. */
const CONTEXT_LINES = 24;
/** How long a provider's socket that opened has to greet (its first message) before it counts as accepted. */
const GREET_MS = 3000;
/** What a provider's first error says of the account that dialled it: the states of services.js. */
const ACCOUNT_ERRORS = [[/invalid_api_key|unauthori[sz]ed|authentication|incorrect api key/i, 'refused'], [/insufficient_quota|quota|billing|credit/i, 'exhausted'], [/rate_limit|rate limit|too many/i, 'limited']];
const HOLD = { refused: 15 * 60_000, exhausted: 15 * 60_000, limited: 30_000 };

/** The base a new thread is offered first: the owner's answer (2026-10-15, `browser_realtime_voice`), a third of the price. */
export const FIRST_OFFERED = 'openai-gpt-realtime-2-1-mini';
/**
 * The realtime bases this host runs, in the order a thread offers them (`FIRST_OFFERED` first): each base of a realtime
 * harness that runs on `host` and has its runtime details,
 * with its provider's model id, its prices (a base with no price row is not run: its cost would be unknown), and the
 * voice and transcriber of its harness (OpenAI transcribes the person's speech with a second model).
 */
export const REALTIME_AGENTS = Object.freeze([...REALTIME_BASES].sort((a, b) => (b.id === FIRST_OFFERED) - (a.id === FIRST_OFFERED)).flatMap(b => {
    const h = harnessOf(b.harness), detail = REALTIME_DETAILS[b.harness];
    if (!h?.realtime || !h.runs.includes('host') || !detail) return [];
    const model = b.model.slice(b.model.indexOf('/') + 1), price = realtimePriceOf(h.provider, model);
    if (!price) return [];
    return [Object.freeze({ id: b.id, harness: b.harness, model, label: b.name, prices: realtimeRates(price), voice: detail.voice, transcriber: detail.transcriber, realtime: h.realtime })];
}));
const REALTIME_IDS = REALTIME_AGENTS.map(a => a.id);
const agentOf = id => REALTIME_AGENTS.find(a => a.id === id) ?? null;
const SESSION_PATH = /^\/agents\/realtime\/(rt-[a-z0-9]{6,40})\/socket$/;

/**
 * `voiceOf()`: the voice the person set for agents (`agent.voice` of the settings chain, when a level sets it), else null:
 * a session speaks with it, else with its harness's voice. `thread`: the thread door of ./agent-clis.mjs: { readRun(ref), say(run, from, text), bind(run, channel),
 * unbind(run, channel), record(run, channel, record), chatOf(run), workFolder(run) }. `tools(name, args, who)`: this
 * host's MCP door. `control`: this host's control path (for a unit's tools). `WebSocketImpl`: the provider's socket
 * (Node's global WebSocket; a test gives a stand-in at the provider's edge). `env`: where the scheme's names are read
 * too, beside the secret store.
 */
export function createRealtimeHost({ hostName, thread, voiceOf = async () => null, tools = null, control = null, secretsFile = null, env = process.env, WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), log = () => { } }) {
    const principal = id => { if (!agentOf(id)) throw Error(`unknown realtime agent ${id}; one of ${REALTIME_IDS.join(', ')}`); return `agent:${id}@${hostSlug(hostName)}`; };
    const sessions = new Map(); // session id → session
    const byRun = new Map(); // run address → session
    const closing = new Map(); // run address → the end of the session that is letting go of its units and its stream
    const marks = memoryMarks(); // accounts a provider refused, limited or found used up, held for a while
    // A stop of a unit (control.mjs stopUnit) sent its safing verbs first; then each live session that holds one of its
    // channels ends, and lets go of every unit it holds.
    control?.onUnitStop?.(async ({ sessions: held, by }) => {
        const out = [];
        for (const s of [...sessions.values()].filter(x => x.held?.some(h => held.includes(h.session)))) {
            if (!s.engine.closed) s.engine.close('ended', `the unit was stopped by ${by}`);
            await s.done;
            for (const h of s.held.filter(h => held.includes(h.session))) out.push({ session: h.session, agent: s.self, channel: h.channel, live: s.id });
        }
        return out;
    });

    /** The person's accounts of the provider's service that hold its key. */
    async function accountsFor(detail) {
        const [service, field] = detail.need.split('.');
        const held = secretsFile ? await accountsHeld(secretsFile, env) : {};
        return (held[service] ?? []).filter(a => a.enabled !== false && a.fields[field]);
    }
    const keyFor = async detail => (await accountsFor(detail)).length > 0;

    /**
     * The provider's socket with one account's key → { value: { ws, early, keep() } } when it opened and greeted (its
     * first message, or GREET_MS of quiet; Gemini's wire greets nobody, so it is accepted when it opens), else
     * { value: { why }, signal }: what the provider said of the account. A socket closed before it opened gives this
     * side no status, so it holds the account briefly (limited): a refused key and a lost route look the same here.
     * `early` keeps what the provider sent until `keep()` hands the socket to its session.
     */
    function connect(detail, model, key) {
        const url = detail.auth === 'query' ? `${detail.url(model)}?key=${encodeURIComponent(key)}` : detail.url(model);
        return new Promise(resolve => {
            let ws, timer = null, done = false;
            const early = [];
            const signal = (state, why) => ({ value: { why }, signal: { state, status: null, until: now() + HOLD[state] } });
            const onClose = ev => settle(signal('limited', `the socket closed before it was accepted (${ev?.code ?? '?'}${ev?.reason ? `: ${ev.reason}` : ''})`));
            const onMessage = e => {
                early.push(e);
                if (done) return;
                let msg = null;
                try { msg = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); } catch { }
                const err = msg?.type === 'error' ? msg.error : msg?.error;
                const state = err && ACCOUNT_ERRORS.find(([re]) => re.test(`${err.code ?? ''} ${err.type ?? ''} ${err.message ?? ''}`))?.[1];
                if (state) return settle(signal(state, err.message ?? err.code), true);
                accept();
            };
            function settle(out, close = false) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                ws.removeEventListener('close', onClose);
                if (close || out.signal) { ws.removeEventListener('message', onMessage); try { ws.close(); } catch { } }
                resolve(out);
            }
            const accept = () => settle({ value: { ws, early, keep: () => ws.removeEventListener('message', onMessage) } });
            try { ws = new WebSocketImpl(url, detail.auth === 'bearer' ? { headers: { Authorization: `Bearer ${key}` } } : undefined); }
            catch (e) { return resolve(signal('limited', e.message)); }
            ws.addEventListener('close', onClose);
            ws.addEventListener('message', onMessage);
            // Node 22's WebSocket answers a refused handshake (401) with `error` and no `close`; either one settles.
            ws.addEventListener('error', ev => settle(signal('limited', `the socket failed before it was accepted${ev?.message ? ` (${ev.message})` : ''}`)));
            ws.addEventListener('open', () => { if (detail.protocol === 'gemini-live') accept(); else timer = setTimeout(accept, GREET_MS); });
        });
    }

    /** Dial the provider with the person's accounts in turn → { ws, early, keep, account, moves }. */
    async function dial(detail, model) {
        const accounts = await accountsFor(detail), field = detail.need.split('.')[1];
        const moves = [];
        const r = await runWithAccounts({ service: detail.service, accounts, marks, needs: [detail.need], now, repeatable: true, call: a => connect(detail, model, a.fields[field]), onMove: m => moves.push(m) });
        if (r.unavailable) throw refuse(`no ${detail.service} account can open a realtime session now: ${unavailableText(r.unavailable)}`, 503, { code: 'provider' });
        if (r.signal) throw refuse(`the ${detail.service} realtime socket did not open with any of your accounts; the last, ${r.account.id}: ${r.value.why}`, 502, { code: 'provider' });
        return { ...r.value, account: r.account.id, moves };
    }
    const list = () => REALTIME_AGENTS.map(a => ({ id: a.id, label: a.label, family: 'realtime', experimental: true, principal: principal(a.id), model: a.model, harness: a.harness, realtime: { in: a.realtime.in, out: a.realtime.out } }));
    /** What `GET /agents` lists: each with `needs` when this computer holds no key for its provider. */
    const listed = () => Promise.all(list().map(async p => (await keyFor(REALTIME_DETAILS[p.harness])) ? p : { ...p, needs: [REALTIME_DETAILS[p.harness].need] }));

    function instructions(agent, plan, history) {
        const sees = plan.media.filter(isVideo).map(m => (m.source === 'camera' ? 'their camera' : m.source === 'screen' ? 'their screen' : `the camera of the unit ${m.ref.split('#').pop()} (channel ${m.channel})`));
        const lines = history.slice(-CONTEXT_LINES).map(m => `${m.from}: ${m.text}`);
        return [
            `You are ${agent.label}, an agent in a CommandAGI thread on the computer "${hostName}". You act as ${principal(agent.id)}.`,
            plan.audio ? 'A person talks with you live by voice. Speak briefly and plainly, as in a conversation.' : 'A person types to you. Answer briefly and plainly.',
            sees.length ? `They show you ${sees.join(' and ')} as still pictures, about one a second. Say only what you see in them; when you are not sure, say so.` : '',
            plan.shows?.length ? `They may turn on their ${plan.shows.join(' or their ')} during the conversation, or turn it off; you are told when, and while it is on you get still pictures of it, about one a second.` : '',
            'When the person says goodbye or asks you to stop, say goodbye and call end_session with a short summary.',
            lines.length ? `The conversation of this thread so far:\n${lines.join('\n')}` : '',
        ].filter(Boolean).join('\n');
    }

    /** The medium of a unit's channel (`<world>#<uid>`, `channel`) as its definition declares it: video or records. */
    async function channelMedium({ ref, channel }) {
        const [world, uid] = String(ref ?? '').split('#');
        if (!control || !world || !uid || !channel) return undefined;
        const listed = await control.units({ world }).catch(() => []);
        const medium = listed.find(u => u.unit === uid)?.channels?.find(c => c.id === channel)?.medium;
        return medium === 'video' ? 'video' : undefined;
    }

    /** The thread's tools this agent has (through this host's MCP door, as its principal). */
    function threadTools(self, folder) {
        if (!tools) return [];
        const who = { principal: self, account: null, via: 'host', folder };
        const door = name => async args => {
            const res = await tools(name, args, who);
            return { ok: !res?.isError, output: (res?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n').slice(0, 8000) };
        };
        return [
            { name: 'read_file', description: 'Read one file of the thread\'s folder: its text. path is a path relative to the folder, or an address.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, run: door('read_file') },
            { name: 'list_worlds', description: 'The worlds (physical or simulation) along the thread\'s folder\'s search path, by address.', parameters: { type: 'object', properties: {} }, run: door('list_worlds') },
        ];
    }

    /**
     * Open a session in the thread `run` (its address). `media`: [{ source: mic | camera | screen | unit, ref?, channel? }]
     * ([] with reply text: a typed conversation). A unit's medium is its channel's, as its definition declares it: a
     * video channel's frames go to the model, a channel of records gives its state and its tools. → { session, socket, plan }.
     */
    async function open({ run: runRef, media = [], budget, reply, by }) {
        const run = await thread.readRun(runRef);
        if (run.ended) throw refuse(`thread ${run.address} has ended`, 409);
        const agent = agentOf(run.agent?.route);
        if (!agent) throw refuse(`this thread's agent (${run.agent?.route}) is not a realtime agent; start a thread with one of ${REALTIME_IDS.join(', ')}`, 409, { code: 'not_realtime' });
        if (!Array.isArray(media)) throw refuse('media is a list of { source }', 400, { code: 'bad_request' });
        // A phone call's audio reaches the api worker, never a host (docs/realtime-agents.md § where a session runs).
        if (media.some(m => m?.source === 'phone')) throw refuse('a phone call is a session of the api worker, not of this computer', 422, { code: 'bad_request' });
        // A unit's driver config (a camera's device key, a bus's serial port) goes to the driver, never into the plan,
        // which the session's stream records.
        const configs = new Map();
        media = await Promise.all(media.map(async m => {
            if (m?.source !== 'unit') return m;
            const { config, ...rest } = m;
            if (config && typeof config === 'object') configs.set(`${m.ref}|${m.channel}`, config);
            return { ...rest, medium: await channelMedium(m) };
        }));
        let plan;
        try { plan = sessionPlan(harnessOf(agent.harness), { media, ...(budget ? { budget } : {}), ...(reply ? { reply } : {}) }); }
        catch (e) { if (e instanceof RealtimeError) throw refuse(e.message, 422, { code: e.code }); throw e; }
        const detail = REALTIME_DETAILS[agent.harness];
        if (!(await keyFor(detail))) throw refuse(`this computer holds no ${detail.need}: run \`commandagi secret set ${detail.need}\` (your own ${detail.service} key)`, 409, { code: 'no_key', needs: [detail.need] });
        const self = principal(agent.id), folder = thread.workFolder(run);
        // One session a thread: the one before ends first, and lets go of its units.
        const before = byRun.get(run.address);
        if (before) { before.engine.close('ended', 'a new live session replaced it'); await before.done; }
        await closing.get(run.address);
        // A unit medium: its tools and its state (./realtime-units.mjs), opened through the control path into this
        // thread's run (the control path holds a realtime agent's thread), as the agent's principal.
        const sources = [];
        try {
            for (const m of plan.media.filter(x => x.source === 'unit')) {
                const [world, unit] = String(m.ref ?? '').split('#');
                if (!world || !unit) throw refuse(`a unit medium names its unit as <world address>#<uid>, not ${m.ref}`, 400, { code: 'bad_request' });
                if (!m.channel) throw refuse(`a unit medium names the channel the agent acts on (${m.ref})`, 400, { code: 'bad_request' });
                if (!control) throw refuse('this host has no control path for units', 501, { code: 'bad_request' });
                const open = isVideo(m) ? unitVideoSource : unitSource;
                // The principal who starts the session names the unit's endpoint; the agent then opens it there.
                const config = configs.get(`${m.ref}|${m.channel}`);
                if (config && run.reality === 'physical' && by)
                    await control.bindEndpoint(by, { world, unit, channel: m.channel, config });
                sources.push({ medium: m, src: await open({ control, principal: self, run: run.address, world, unit, channel: m.channel, reality: run.reality ?? null, config: configs.get(`${m.ref}|${m.channel}`) ?? {} }) });
            }
            return await start({ run, agent, plan, detail, self, by, folder, sources });
        }
        catch (e) {
            for (const x of sources) await x.src.close?.().catch(() => { });
            throw e;
        }
    }

    async function start({ run, agent, plan, detail, self, by, folder, sources }) {
        const id = `rt-${randomBytes(8).toString('hex')}`, pageKey = randomBytes(24).toString('base64url');
        // The provider's socket first: a session opens only when one of the person's accounts was accepted.
        const { ws, early, keep, account, moves } = await dial(detail, agent.model);
        const stream = realtimeStream(agent.id);
        try { await thread.bind(run, stream); }
        catch (e) { try { ws.close(); } catch { } throw e; }
        const sounds = plan.audio && thread.sound ? soundStreams(agent.id) : null;
        if (sounds) {
            try { for (const c of [sounds.heard, sounds.said]) for (const x of [c, timingChannelOf(c)]) await thread.bind(run, x, x === c ? { format: SOUND_FORMAT } : {}); }
            catch (e) { try { ws.close(); } catch { } throw e; }
        }
        const history = await thread.chatOf(run).catch(() => []);
        const s = { id, run, agent, plan, by, self, pageKey, pageKeyUsed: false, page: null, provider: null, waiter: null, lastUsed: now(), done: null, held: sources.map(x => ({ session: x.src.session, channel: x.medium.channel })) };
        // Records and lines are written in the order the engine makes them; a tool runs only after its command is written.
        let writes = Promise.resolve();
        const write = f => { writes = writes.then(f).catch(e => log(`[realtime] ${id}: ${e.message}`)); return writes; };
        s.written = () => writes;
        const toPage = m => { if (s.page?.open) s.page.send(m); };
        let finished;
        s.done = new Promise(r => { finished = r; });
        const unitTools = sources.flatMap(x => x.src.tools ?? []);
        // What the agent did is in the conversation beside what it said: each action on a unit (act, stop, arm) is one
        // line of the agent's, with its answer, once the control path answered. The unit's stream holds the records.
        const did = (name, args, out) => `[${name}${args && Object.keys(args).length ? ` ${JSON.stringify(args)}` : ''}] ${String(out?.output ?? '').slice(0, 1200)}`;
        const all = [...threadTools(self, folder), ...unitTools].map(t => ({
            ...t, run: async (args, ctx) => {
                await writes;
                const out = await t.run(args, ctx);
                if (t.act) {
                    const text = did(t.name, args, out);
                    void write(() => thread.say(run, self, text));
                    toPage({ type: 'line', from: self, text });
                }
                return out;
            },
        }));
        s.provider = ws;
        // The sound is recorded as it passes (the owner, 2026-10-15): about a second of 16-bit PCM a clip, written in order.
        const pieces = { heard: { rate: 0, at: null, chunks: [], bytes: 0 }, said: { rate: 0, at: null, chunks: [], bytes: 0 } };
        const clip = direction => {
            const p = pieces[direction];
            if (!p.bytes) return;
            const pcm = new Uint8Array(p.bytes);
            let at = 0;
            for (const c of p.chunks) { pcm.set(c, at); at += c.length; }
            const t = p.at;
            Object.assign(p, { chunks: [], bytes: 0, at: null });
            void write(() => thread.sound(run, sounds[direction], wavClip(pcm, p.rate), t));
        };
        const sound = ({ direction, rate, pcm }) => {
            const p = pieces[direction];
            if (p.bytes && p.rate !== rate) clip(direction);
            p.rate = rate;
            p.at ??= new Date(now()).toISOString();
            p.chunks.push(pcm);
            p.bytes += pcm.length;
            if (p.bytes >= rate * 2) clip(direction);
        };
        const engine = createRealtimeSession({
            session: id, plan, protocol: detail.protocol, model: agent.model, agent: self, by: self, voice: (await voiceOf().catch(() => null)) || agent.voice, transcriber: plan.audio ? agent.transcriber : undefined,
            instructions: instructions(agent, plan, history), tools: all, prices: agent.prices, heardAs: by,
            ports: {
                model: { send: m => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); } },
                media: { send: e => { toPage(e); if (e.type === 'end') void finish(e.reason); } },
                record: r => void write(() => thread.record(run, stream, r)),
                say: ({ from, text }) => {
                    void write(() => thread.say(run, from, text));
                    toPage({ type: 'line', from, text });
                    if (from === self) s.waiter?.said.push(text);
                },
                ...(sounds ? { sound } : {}),
                now,
            },
        });
        s.engine = engine;
        // A second reading of the provider's messages, for the end of a typed turn: an answer with no tool call in it.
        const watch = PROTOCOLS[detail.protocol].decoder(plan);
        let toolInAnswer = false;
        let reading = Promise.resolve();
        const onMessage = e => {
            let msg;
            try { msg = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); }
            catch { return; }
            reading = reading.then(async () => {
                await engine.fromModel(msg);
                for (const ev of watch(msg)) {
                    if (ev.type === 'tool') toolInAnswer = true;
                    if (ev.type === 'turn-end') { if (!toolInAnswer) s.waiter?.resolve('done'); toolInAnswer = false; }
                    if (ev.type === 'error') s.waiter?.error.push(ev.message);
                }
            }).catch(err => log(`[realtime] ${id}: ${err.message}`));
        };
        ws.onclose = ev => { if (!engine.closed) engine.close('unknown', `the provider's socket closed (${ev?.code ?? '?'}): what it did after its last message is unknown`); };
        const units = [];
        const ticker = setInterval(() => {
            engine.tick();
            for (const offer of units) offer();
            if (sounds) for (const d of ['heard', 'said']) if (pieces[d].at && now() - Date.parse(pieces[d].at) >= 2000) clip(d);
            if (!s.page && !plan.media.length && !s.waiter && now() - s.lastUsed > IDLE_MS) engine.close('ended', 'the typed conversation was idle');
        }, 1000);
        ticker.unref?.();
        const offs = [];
        async function finish(reason) {
            if (s.finished) return;
            s.finished = true;
            // An ended session stops being the thread's at once: a turn typed while it lets go of its units and its
            // stream goes to a new session, never to this closed one (whose answer would never come).
            if (byRun.get(run.address) === s) byRun.delete(run.address);
            closing.set(run.address, s.done);
            clearInterval(ticker);
            s.waiter?.resolve('ended');
            for (const off of offs) try { off?.(); } catch { }
            for (const x of sources) try { await x.src.close?.(); } catch { }
            try { ws.close(); } catch { }
            if (s.page?.open) setTimeout(() => s.page?.close(1000), 50);
            if (sounds) { clip('heard'); clip('said'); await write(() => thread.unbind(run, sounds.heard)); await write(() => thread.unbind(run, sounds.said)); await write(() => thread.unbind(run, timingChannelOf(sounds.heard))); await write(() => thread.unbind(run, timingChannelOf(sounds.said))); }
            await write(() => thread.unbind(run, stream));
            sessions.delete(id);
            if (closing.get(run.address) === s.done) closing.delete(run.address);
            log(`[realtime] ${id} ended: ${reason ?? ''}`);
            finished();
        }
        sessions.set(id, s);
        byRun.set(run.address, s);
        engine.start();
        // The account the session runs on (its name, never its key), and each account it moved past.
        for (const m of moves) if (m.to) engine.note(`${m.from} was ${m.state} by ${detail.service}; dialled ${m.to}`);
        engine.note(`on the account ${account}`);
        // What the provider sent while the session was set up is read now, in order; then each message as it comes.
        keep();
        ws.onmessage = onMessage;
        for (const e of early.splice(0)) onMessage(e);
        if (ws.readyState > 1 && !engine.closed) engine.close('unknown', 'the provider\'s socket closed while the session was set up');
        // A unit's state reaches the model as it changes; with no voice the loop decides on each change.
        for (const { medium, src } of sources) {
            if (isVideo(medium)) {
                // A unit's camera: its newest frame goes to the model at the plan's fps. A frame the engine held back is
                // offered again each tick, so the model sees the newest picture, never one the camera has moved on from.
                const cam = { newest: null };
                const offer = () => { if (cam.newest && engine.input({ type: 'frame', source: medium.ref, b64: cam.newest.data, mime: cam.newest.format === 'png' ? 'image/png' : 'image/jpeg' })) cam.newest = null; };
                units.push(offer);
                offs.push(src.onFrame(f => { cam.newest = f; offer(); }, why => { cam.newest = null; engine.input({ type: 'unseen', source: medium.ref, why }); }));
                continue;
            }
            // The engine takes a unit's state at most hz a second: a change it held back is offered again each tick, so the
            // model always ends with the newest read-back, never one the arm has moved on from.
            const unit = { newest: null, given: null };
            const offer = () => { if (unit.newest && unit.newest !== unit.given && engine.input({ type: 'state', source: medium.ref, text: unit.newest, decide: plan.reply === 'text' && !plan.audio })) unit.given = unit.newest; };
            const feed = text => { if (text) { unit.newest = text; offer(); } };
            units.push(offer);
            feed(await src.state?.());
            offs.push(src.onState?.(feed));
        }
        return { session: id, socket: `/agents/realtime/${id}/socket?key=${pageKey}`, plan, principal: self };
    }

    /**
     * A typed message `text` (already said in the conversation by the caller) as a text turn of the thread's session:
     * the live one, else a typed conversation opened for it. → { state: done | ended | unknown | failed, said, error? }.
     */
    async function textTurn({ run: runRef, text, by }) {
        const run = await thread.readRun(runRef);
        let s = byRun.get(run.address);
        if (!s || s.engine.closed) { await open({ run: run.address, media: [], reply: 'text', by }); s = byRun.get(run.address); }
        if (s.waiter) throw refuse('the agent is still answering the last message; wait or stop it', 409);
        s.lastUsed = now();
        const waiter = { said: [], error: [] };
        const answered = new Promise(resolve => { waiter.resolve = resolve; });
        s.waiter = waiter;
        const timer = setTimeout(() => waiter.resolve('unknown'), TURN_MS);
        waiter.on = { session: s.id, closed: s.engine.closed, finished: !!s.finished, media: s.plan.media.map(m => m.source) };
        try {
            s.engine.respond(text);
            const how = await answered;
            await s.written();
            const state = how === 'done' ? 'done' : how === 'ended' ? (waiter.said.length ? 'done' : 'failed') : 'unknown';
            return { state, said: waiter.said, ...(waiter.error.length ? { error: waiter.error.join('; ') } : how === 'unknown' ? { error: `no answer in ${TURN_MS / 1000} s (session ${JSON.stringify(waiter.on)})` } : how === 'ended' && !waiter.said.length ? { error: 'the session ended before it answered' } : {}) };
        }
        finally { clearTimeout(timer); s.waiter = null; s.lastUsed = now(); }
    }

    /**
     * The units a person may give the thread's agent: of the world the thread is of, each channel of records this host
     * binds (a simulator, or a driver this host runs), and each camera channel when the agent sees. `config`: the fields
     * its driver asks for (a device key, a port), given with the unit. → [{ ref, unit, name, channel, medium, format,
     * driver, config }].
     */
    async function units({ run: runRef }) {
        const run = await thread.readRun(runRef);
        const of = thread.ofAddress(run);
        if (!of || !control) return [];
        const listed = await control.units({ world: of }).catch(() => []);
        // A camera channel is offered to an agent that sees: its frames go to the model as video.
        const sees = agentOf(run.agent?.route)?.realtime.in.includes('video');
        const offered = c => c.runs === 'host' && (c.medium === 'records' || (c.medium === 'video' && sees));
        return listed.filter(u => u.channels).flatMap(u => u.channels.filter(offered).map(c => ({ ref: `${u.world}#${u.unit}`, unit: u.unit, name: u.name ?? u.unit, channel: c.id, medium: c.medium, format: c.format, driver: c.driver, config: c.config ?? [] })));
    }

    /** Stop a session (safing; the person's act): by its id, or the one of a thread. */
    async function stop({ session, run, by }) {
        const s = session ? sessions.get(session) : byRun.get(run);
        if (!s) { if (run && closing.has(run)) await closing.get(run); return { stopped: false, reason: 'no live session' }; }
        s.engine.close('ended', `stopped by ${by}`);
        await s.done;
        return { stopped: true, session: s.id };
    }

    /** The page's socket of a session (`/agents/realtime/<session>/socket?key=…`): true when this was one. */
    function upgrade(req, socket, head) {
        const u = new URL(req.url ?? '/', 'http://x'), m = SESSION_PATH.exec(u.pathname);
        if (!m) return false;
        const no = (code, text) => { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return true; };
        if (!LOOPBACK_HOST.test(req.headers.host ?? '')) return no(403, 'Forbidden');
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return no(403, 'Forbidden');
        const s = sessions.get(m[1]), given = Buffer.from(u.searchParams.get('key') ?? ''), want = Buffer.from(s?.pageKey ?? '');
        if (!s || s.pageKeyUsed || given.length !== want.length || !timingSafeEqual(given, want)) return no(401, 'Unauthorized');
        s.pageKeyUsed = true;
        const page = acceptSocket(req, socket, head);
        if (!page) return true;
        s.page = page;
        page.onText(text => {
            let e;
            try { e = JSON.parse(text); } catch { return; }
            s.lastUsed = now();
            if (e.type === 'audio' && typeof e.b64 === 'string') s.engine.input({ type: 'audio', format: e.format ?? 'pcm16@24000', b64: e.b64 });
            // The engine takes a frame only from a source that shows now, at the plan's fps.
            else if (e.type === 'frame' && typeof e.b64 === 'string') s.engine.input({ type: 'frame', source: String(e.source), b64: e.b64, mime: e.mime === 'image/png' ? 'image/png' : 'image/jpeg' });
            else if (e.type === 'video' && typeof e.source === 'string') s.engine.input({ type: 'video', source: e.source, on: !!e.on });
            else if (e.type === 'mute') s.engine.input({ type: 'mute', on: !!e.on });
            else if (e.type === 'text' && typeof e.text === 'string' && e.text.trim()) s.engine.input({ type: 'text', text: e.text.slice(0, 4000), from: s.by });
            else if (e.type === 'stop') s.engine.close('ended', `stopped by ${s.by}`);
        });
        page.onClose(() => { if (!s.engine.closed) s.engine.close('ended', 'the page closed its socket'); });
        return true;
    }

    async function closeAll() {
        for (const s of [...sessions.values()]) { s.engine.close('ended', 'the host stopped'); await s.done; }
    }
    return {
        ids: REALTIME_IDS, has: id => REALTIME_IDS.includes(id), list, listed, principal, open, textTurn, stop, units, upgrade, closeAll,
        /** The live session of a thread (its run address), or null: { session, plan, page }. */
        of: address => { const s = byRun.get(address); return s ? { session: s.id, plan: s.plan, page: !!s.page } : closing.has(address) ? { closing: true } : null; },
    };
}
