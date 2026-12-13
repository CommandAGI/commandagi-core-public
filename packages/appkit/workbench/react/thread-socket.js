/**
 * The socket for old commandagi's thread UI when the thread is a run of this folder.
 *
 * A thread is a run with a conversation (docs/worlds-and-runs.md): members in runs/<run>/members.jsonl, chat in the
 * run's stream streams/chat/. Old `useAgentThread` (web-app-worker hooks/useAgentThread.ts, bundled verbatim) speaks
 * the AgentThread Durable Object's protocol. The bundler swaps only its socket constructor for {@link ThreadSocket}: a
 * `commandagi-run:<run id>` URL opens a {@link RunSocket}; any other URL is a real WebSocket (a cloud thread, through
 * the local host's /platform/v1/rt proxy).
 *
 * A RunSocket sends the DO's messages: `thread.meta`, `state` (people as participants, agents as members; units are
 * not drawn here, the world view shows them), `message` per note, `error`. It accepts only `chat`, when the run is
 * open here. It refuses control, interaction, prompts and pause out loud: devices are driven from the devices view,
 * which records every command before it is sent. A run not open here is read-only. A run with no end reads as its
 * streams say (domain/world/runs.js runStanding): open while every stream is closed or only its conversation is
 * there, interrupted (state unknown) when a stream may have lost its link.
 */
import { membersAt, membershipsOf, messages, runStanding } from '../../../domain/world/runs.js';
import { annotationsOf, replyRecord, supervisorsOf } from '../../../domain/world/annotations.js';
import { l10n } from '../i18n.js';
import { questionAbout } from '../questions.js';

export const RUN_SCHEME = 'commandagi-run:';
/** The socket URL of a run of this folder. */
export const runSocketUrl = runId => RUN_SCHEME + encodeURIComponent(runId);
/** null when not a run socket URL. */
export function runIdOf(url) {
    const s = String(url ?? '');
    return s.startsWith(RUN_SCHEME) ? decodeURIComponent(s.slice(RUN_SCHEME.length)) || null : null;
}
const idOf = ref => ref.split(':').slice(1).join(':');
const safeMemberships = records => { try { return membershipsOf(records ?? []); } catch { return []; } };

/** Who a question waits for, or who answered it, in the person's words (pure). */
const whoWords = refs => refs.map(r => r === 'role:supervisor' ? l10n('workbench.ui.question-the-supervisor', 'the asker\'s supervisor') : r === 'role:owner' ? l10n('workbench.ui.question-the-owner', 'the owner') : r === 'role:account' ? l10n('workbench.ui.question-the-account', 'the account') : r.replace(/^(person|agent):/, '')).join(', ');
/**
 * A question of the conversation as the thread's widget (core ChatUi; docs/questions.md): its options as buttons with
 * their meanings, words of the person's own, and once answered or withdrawn, what became of it (pure).
 */
export function questionUi(q, { me = null } = {}) {
    // An agent's answer stays open to change: the person sees who answered and can answer over it.
    const byAgent = q.answer?.from.startsWith('agent:');
    const who = byAgent ? l10n('workbench.ui.question-answered-by-agent', 'Answered by {who}: {answer} — you can change it', { who: whoWords([q.answer.from]), answer: q.answer.option && q.answer.text !== q.answer.option ? `${q.answer.option} (${q.answer.text})` : q.answer.text })
        : q.assignees.length ? l10n('workbench.ui.question-for-who', 'For {who}', { who: whoWords(q.assignees) }) : '';
    // Under the question, which task and project it is about (the Questions tab says the same).
    const prompt = [who, questionAbout(q)].filter(Boolean).join(' · ');
    // The page's own person's answer is their choice, as they made it; another's names who answered.
    const answer = q.answer ? (q.answer.from === me ? q.answer.option ?? q.answer.text : l10n('workbench.ui.question-answer-by', '{answer} ({who})', { answer: q.answer.option ?? q.answer.text, who: whoWords([q.answer.from]) })) : q.withdrawn ? l10n('workbench.ui.question-withdrawn-by', 'Withdrawn by {who}', { who: whoWords([q.withdrawn.from]) }) : undefined;
    return {
        kind: q.options.length ? 'select' : 'text',
        ...(prompt ? { prompt } : {}),
        ...(q.options.length ? { options: q.options.map(label => ({ label, ...(q.meanings[label] ? { description: q.meanings[label] } : {}) })), freeText: true } : {}),
        ...(q.state === 'open' || byAgent ? {} : { answered: true, answer }),
    };
}

/** The questions of a conversation (annotations that wait for an answer), its role:supervisor resolved by `members` (pure). */
export function questionsIn(chatRecords, members = []) {
    return annotationsOf(chatRecords ?? [], { supervisorOf: supervisorsOf(safeMemberships(members)) }).filter(q => q.expectsAnswer && !q.pin);
}

/** The agent-turns streams of a run, as a snapshot gives them: [{ id, records }] or plain record lists. */
const turnStreams = agents => (agents ?? []).map((s, k) => Array.isArray(s) ? { id: `agent-${k}`, records: s } : { id: String(s?.id ?? `agent-${k}`), records: Array.isArray(s?.records) ? s.records : [] });
const OUTCOMES = new Set(['done', 'failed', 'stopped', 'unknown']);
const at = r => Date.parse(r?.t ?? '');
/** A member's short name (`a1` of `a1@workstation-1`): what a fan-out row says. */
const shortName = id => String(id ?? '').split('@')[0] || String(id ?? '');
/**
 * The turns of every agent stream (pure): Map turn → { turn, stream, agent (member id), by, at, started (the first
 * event after the prompt), end (its outcome record, or null) }.
 */
export function turnsOf(agents) {
    const turns = new Map();
    for (const s of turnStreams(agents))
        for (const r of s.records) {
            if (r?.kind === 'command' && r.verb === 'prompt' && typeof r.turn === 'string')
                turns.set(r.turn, { turn: r.turn, stream: s.id, agent: typeof r.agent === 'string' ? idOf(r.agent) : s.id.replace(/^agent-/, ''), by: r.by ?? null, at: at(r), prompt: r, started: null, end: null });
            const t = r?.kind === 'event' ? turns.get(r.turn) : null;
            if (!t)
                continue;
            if (!t.started && r.event !== 'policy')
                t.started = r;
            if (OUTCOMES.has(r.event) && !t.end)
                t.end = r;
        }
    return turns;
}
/** A fan-out line's kind: a value of the wire (`ChatMessage.fanout.kind`) the fold reads, never words. */
const FANOUT = Object.freeze({ sent: 'sent', started: 'started', finished: 'finished', failed: 'failed' });
const fanoutWords = (kind, name, end) => kind === 'sent' ? l10n('workbench.ui.thread-fanout-sent', 'Sent a message to {name}', { name })
    : kind === 'started' ? l10n('workbench.ui.thread-fanout-started', '{name} started working', { name })
        : kind === 'finished' ? l10n('workbench.ui.thread-fanout-finished', '{name} finished', { name })
            : end === 'stopped' ? l10n('workbench.ui.thread-fanout-stopped', '{name} was stopped', { name })
                : end === 'unknown' ? l10n('workbench.ui.thread-fanout-unknown', '{name} ended: state unknown', { name })
                    : l10n('workbench.ui.thread-fanout-failed', '{name} failed', { name });

/**
 * A run's conversation and its agents' work as the thread's messages, in time order (pure; docs/agent-clis.md § what a
 * thread shows). People are the user side; agents speak as themselves. A question (an annotation that waits for an
 * answer: annotations.js) carries its widget, `ui`, and its id, `question`; `members` (members.jsonl) resolve a
 * question's role:supervisor.
 *
 * `agents`: the run's agent-turns streams ([{ id: 'agent-<id>', records }]). Each `tool` event is a system line with
 * `tool { id, name, input, ok, output, running, unit }`, `turn` and `senderAgentId`: `ok` and `output` once its
 * `tool-result` is on file, `running` only while its turn is open and `live` (the host holds the thread) — a tool with
 * no answer in an ended or unheld turn has neither `ok` nor `running`: its state is unknown, never done. A turn one
 * agent gave another (a `prompt` whose `by` is another agent) is fan-out: `fanout { kind, agent, agentName, text? }`
 * lines — `sent` at the prompt (its text the dispatcher's note, which is then not a message of its own: the note whose
 * `turn` is that turn, which the host writes with each prompt, else the dispatcher's post that names the agent in
 * `to`), `started` at the turn's
 * first event, `finished` or `failed` at its outcome (`stopped` and `unknown` outcomes are `failed`, and say which).
 * A CLI's own subagents (`agent` events) are fan-out the same way: `sent` and `started` when it is working, `finished`
 * or `failed` when the CLI says so. Prose (notes) carries the `turn` it belongs to: an agent's, its last turn begun by
 * then; a person's, the turn its words began.
 */
export function chatMessages(runId, chatRecords, members = [], { agents = [], live = false, me = null } = {}) {
    const notes = (chatRecords ?? []).filter(r => r.kind === 'note' && typeof r.text === 'string');
    const questions = new Map(questionsIn(notes, members).map(q => [q.id, q]));
    const turns = turnsOf(agents), turnList = [...turns.values()].sort((a, b) => a.at - b.at);
    const out = [];
    const push = (m, t) => out.push({ m, t: Number.isFinite(t) ? t : 0, k: out.length });
    // The dispatcher's notes that carry a turn it gave another agent: they become that fan-out's `sent` line.
    const carried = new Map(); // note index → turn
    const said = messages(notes);
    for (const t of turnList) {
        if (!String(t.by ?? '').startsWith('agent:') || idOf(t.by) === t.agent)
            continue;
        const fromBy = n => n.from === t.by || n.by === t.by;
        let pick = notes.findIndex((n, k) => !carried.has(k) && n.turn === t.turn);
        if (pick < 0)
            pick = notes.findIndex((n, k) => !carried.has(k) && fromBy(n) && Array.isArray(n.to) && n.to.includes(`agent:${t.agent}`));
        if (pick >= 0)
            carried.set(pick, t);
    }
    const noteTurn = (n, m) => {
        const time = at(n);
        if (m.kind === 'agent') {
            const who = idOf(m.by ?? m.from);
            return turnList.filter(t => t.agent === who && t.at <= time).at(-1)?.turn;
        }
        // A person's words that began a turn name it (`turn`).
        return turns.has(n.turn) ? n.turn : undefined;
    };
    // What each agent said between its steps (its turns' `text` events): the turn's last words are also its reply
    // note, and a message already shown keeps its place on the page, so those words are shown once, as the event.
    const spoken = new Set();
    for (const s of turnStreams(agents))
        for (const r of s.records)
            if (r?.kind === 'event' && r.event === 'text' && typeof r.text === 'string' && !r.parent)
                spoken.add(`${turns.get(r.turn)?.agent ?? s.id.replace(/^agent-/, '')}\u0000${r.text.trim()}`);
    said.forEach((m, k) => {
        const t = carried.get(k);
        if (t) {
            push({ t: 'message', id: `${runId}:${t.stream}:${t.turn}:sent`, role: 'system', text: fanoutWords('sent', shortName(t.agent)), at: Date.parse(m.t), turn: t.turn, senderAgentId: idOf(t.by), fanout: { kind: 'sent', agent: t.agent, agentName: shortName(t.agent), text: m.text } }, at(notes[k]));
            return;
        }
        if (m.kind === 'agent' && !notes[k].annotation && spoken.has(`${idOf(m.by ?? m.from)}\u0000${String(m.text ?? '').trim()}`))
            return;
        const q = notes[k].annotation ? questions.get(notes[k].annotation.id) : null, turn = noteTurn(notes[k], m);
        push({
            t: 'message',
            id: `${runId}:${m.seq}`,
            role: m.kind === 'agent' ? 'agent' : m.kind === 'person' ? 'user' : 'system',
            text: m.text,
            at: Date.parse(m.t),
            ...(turn ? { turn } : {}),
            ...(m.kind === 'agent' || m.kind === 'person' ? { senderName: m.by ? l10n('workbench.ui.writer-for-person', '{writer} for {person}', { writer: idOf(m.by), person: idOf(m.from) }) : idOf(m.from) } : {}),
            ...(m.kind === 'agent' ? { senderAgentId: idOf(m.by ?? m.from) } : {}),
            ...(q ? { ui: questionUi(q, { me }), question: q.id } : {})
        }, at(notes[k]));
    });
    for (const s of turnStreams(agents)) {
        const tools = new Map(), subagents = new Map();
        // The calls that dispatched a subagent: the subagent's fan-out rows are that work, so the call is not a step
        // of its own (it read as "sent 1 message" beside "2 agents finished"); its prompt is the `sent` row's words.
        const dispatches = new Map(s.records.filter(r => r?.kind === 'event' && r.event === 'agent' && typeof r.id === 'string').map(r => [r.id, undefined]));
        // A question asked is shown as the question (its note, with its answers): the call that asked it, when it
        // worked, is not a step too ("sent 1 message" under the question). A refused one stays, as a failed step.
        const asked = new Set(s.records.filter(r => r?.kind === 'event' && r.event === 'tool-result' && r.ok && typeof r.id === 'string').map(r => r.id));
        const isAsk = r => r.event === 'tool' && /(^|__)ask_question$/.test(String(r.name ?? '')) && typeof r.id === 'string' && asked.has(r.id);
        for (const r of s.records) {
            if (r?.kind !== 'event')
                continue;
            const t = turns.get(r.turn);
            const agent = t?.agent ?? s.id.replace(/^agent-/, ''), base = { t: 'message', role: 'system', at: at(r), ...(r.turn ? { turn: r.turn } : {}), senderAgentId: agent, senderName: agent };
            // A CLI subagent's own work (`parent`: the subagent, agent-clis.js claudeEvents): its steps are the
            // subagent's lines (`tool.within` its dispatcher), opened from its fan-out row, never the parent's activity.
            // Its words between them are its own conversation, not the thread's.
            if (typeof r.parent === 'string' && r.parent) {
                if (r.event === 'text')
                    continue;
                if (r.event === 'tool') {
                    const name = subagents.get(r.parent)?.name ?? r.parent;
                    const m = { ...base, senderAgentId: r.parent, senderName: name, id: `${runId}:${s.id}:${r.id ?? `#${r.seq}`}`, text: String(r.name ?? ''), tool: { ...(r.id ? { id: r.id } : {}), name: String(r.name ?? ''), ...(r.input !== undefined ? { input: typeof r.input === 'string' ? r.input : JSON.stringify(r.input) } : {}), within: agent } };
                    tools.set(r.id ?? `#${r.seq}`, m);
                    push(m, at(r));
                    continue;
                }
            }
            if (r.event === 'tool' && typeof r.id === 'string' && dispatches.has(r.id)) {
                let input = r.input;
                if (typeof input === 'string') try { input = JSON.parse(input); } catch { input = null; }
                dispatches.set(r.id, typeof input?.prompt === 'string' ? input.prompt : undefined);
                continue;
            }
            if (r.event === 'tool-result' && typeof r.id === 'string' && dispatches.has(r.id))
                continue;
            if (isAsk(r))
                continue;
            if (r.event === 'text') {
                // The agent's words between its steps, and its last words (its reply note is then not shown again).
                if (typeof r.text === 'string')
                    push({ ...base, id: `${runId}:${s.id}:text:${r.seq ?? out.length}`, role: 'agent', text: r.text }, at(r));
                continue;
            }
            if (r.event === 'tool') {
                const m = { ...base, id: `${runId}:${s.id}:${r.id ?? `#${r.seq}`}`, text: String(r.name ?? ''), tool: { ...(r.id ? { id: r.id } : {}), name: String(r.name ?? ''), ...(r.input !== undefined ? { input: typeof r.input === 'string' ? r.input : JSON.stringify(r.input) } : {}), ...(r.unit ? { unit: r.unit, ...(r.unitName ? { unitName: r.unitName } : {}), ...(r.tab ? { tab: r.tab } : {}) } : {}) } };
                tools.set(r.id ?? `#${r.seq}`, m);
                push(m, at(r));
            }
            else if (r.event === 'tool-result') {
                // A result names its call; one with no id answers the turn's last call still open.
                const m = r.id ? tools.get(r.id) : [...tools.values()].reverse().find(x => x.turn === r.turn && x.tool.ok === undefined && (x.tool.within ? x.senderAgentId === r.parent : !r.parent));
                if (m) {
                    Object.assign(m.tool, { ok: !!r.ok, ...(r.output !== undefined ? { output: typeof r.output === 'string' ? r.output : JSON.stringify(r.output) } : {}) });
                    // The answer settled the machine the call acted on (docs/agent-clis.md § tools on a unit): a paired host's
                    // session's unit, the title of a tab open_tab opened. It adds to what the call said, never against it.
                    if (r.unit && (!m.tool.unit || m.tool.unit === r.unit))
                        Object.assign(m.tool, { unit: r.unit, ...(r.unitName ? { unitName: r.unitName } : {}), ...(r.tab ? { tab: { ...m.tool.tab, ...r.tab } } : {}) });
                }
            }
            else if (r.event === 'agent' && typeof r.id === 'string') {
                // A CLI's own subagent (agent-clis.js subagentStart): its rows read as a member's fan-out.
                const was = subagents.get(r.id), name = r.name ?? was?.name ?? r.id, fan = (kind, end) => push({ ...base, id: `${runId}:${s.id}:agent:${r.id}:${kind}`, text: fanoutWords(kind, name, end), fanout: { kind, agent: r.id, agentName: name, ...(kind === 'sent' && dispatches.get(r.id) !== undefined ? { text: dispatches.get(r.id) } : {}) } }, at(r));
                if (!was) {
                    subagents.set(r.id, { name, ended: false });
                    fan('sent');
                    fan('started');
                }
                // Stopped and unknown read as a member's turn that ended so: never finished.
                if (r.state !== 'working') {
                    if (subagents.get(r.id).ended)
                        continue;
                    subagents.get(r.id).ended = true;
                    fan(r.state === 'done' ? 'finished' : 'failed', r.state);
                }
            }
        }
        // A call with no answer runs only while its turn is open and held here; else its state is unknown.
        for (const m of tools.values())
            if (m.tool.ok === undefined && live && !turns.get(m.turn)?.end && m.turn && turns.has(m.turn))
                m.tool.running = true;
    }
    for (const t of turnList) {
        // A turn a person gave that did not end done says so at its end (the browser journey saw a turn whose CLI
        // died after its first words leave the column silent): failed with the CLI's words, stopped, or state unknown.
        if (!String(t.by ?? '').startsWith('agent:') || idOf(t.by) === t.agent) {
            const failed = t.end && (t.end.event !== 'done' || (t.end.exit !== undefined && t.end.exit !== 0));
            if (failed)
                push({ t: 'message', id: `${runId}:${t.stream}:${t.turn}:end`, role: 'system', text: fanoutWords(FANOUT.failed, shortName(t.agent), t.end.event) + (t.end.event === 'failed' && t.end.error ? `: ${String(t.end.error).slice(0, 300)}` : ''), at: at(t.end), turn: t.turn, senderAgentId: t.agent }, at(t.end));
            continue;
        }
        const name = shortName(t.agent), row = (kind, r, end) => push({ t: 'message', id: `${runId}:${t.stream}:${t.turn}:${kind}`, role: 'system', text: fanoutWords(kind, name, end), at: at(r), turn: t.turn, senderAgentId: idOf(t.by), fanout: { kind, agent: t.agent, agentName: name } }, at(r));
        if (![...carried.values()].includes(t))
            row(FANOUT.sent, t.prompt);
        if (t.started)
            row(FANOUT.started, t.started);
        if (t.end)
            row(t.end.event === 'done' && (t.end.exit === undefined || t.end.exit === 0) ? FANOUT.finished : FANOUT.failed, t.end, t.end.event);
    }
    return out.sort((a, b) => a.t - b.t || a.k - b.k).map(x => x.m);
}

/**
 * Each agent member's state from its turns (pure): `working` while its last turn is open on a host that holds the
 * thread (`live`); `interrupted` when that turn is open and nobody holds the thread (its state after its last record
 * is unknown); `waiting` when it asked a question nobody has answered; else `idle` while the thread is open here and
 * `done` when it is not. A member with no turn on file is `idle`. Nothing claims working without an open turn.
 */
export function memberStates(agentIds, agents, { live = false, questions = [] } = {}) {
    const turns = [...turnsOf(agents).values()].sort((a, b) => a.at - b.at);
    return Object.fromEntries(agentIds.map(id => {
        const last = turns.filter(t => t.agent === id).at(-1);
        if (last && !last.end)
            return [id, live ? 'working' : 'interrupted'];
        if (questions.some(q => q.from === `agent:${id}` && q.state === 'open'))
            return [id, 'waiting'];
        return [id, live ? 'idle' : 'done'];
    }));
}

/** A widget's answer as a reply record (pure): one of the question's options, else the person's words. */
export function answerRecord(q, value, from, t = new Date().toISOString()) {
    const v = String(value ?? '').trim();
    return q.options.includes(v) ? replyRecord({ re: q.id, from, option: v, t }) : replyRecord({ re: q.id, from, text: v, t });
}

/**
 * The DO's ThreadState for a run (pure). Members are those in the run now (a closed run: at its end), each with its
 * state from its turns (`memberStates`: `agents` are the run's agent-turns streams, `chat` its conversation for the
 * questions a member waits on). The thread's own state is the members' rollup: `active` while one works, `waiting`
 * while one waits on a question, else `idle`.
 */
export function runThreadState(run, memberRecords, { live = false, streams = null, agents = [], chat = [] } = {}) {
    const m = membersAt(memberRecords ?? []);
    const open = runStanding(run, { live, streams }) === 'live';
    const states = memberStates(m.agents, agents, { live, questions: questionsIn(chat ?? [], memberRecords ?? []) });
    const all = Object.values(states);
    return {
        threadId: run.id,
        status: open ? 'live' : 'stopped',
        runState: 'running',
        execState: all.includes('working') ? 'active' : all.includes('waiting') ? 'waiting' : 'idle',
        members: m.agents.map(id => ({ principal: { type: 'agent', id }, execState: states[id] })),
        participants: m.people.map(id => ({ id: `person:${id}`, role: 'editor', displayName: id, privileges: [], canListen: true, canSpeak: open, canControl: false })),
        viewerCount: 0,
        voiceMode: 'off',
        embodiments: [],
        displays: []
    };
}

/** → the replies, and whether to say `text` (pure). */
export function answerFor(msg, { standing }) {
    switch (msg?.t) {
        case 'chat':
            if (standing !== 'live')
                return { say: null, reply: [{ t: 'error', code: 'RUN_NOT_OPEN', message: standing === 'ended' ? l10n('workbench.ui.this-run-has-ended-its-conversation', 'This run has ended: its conversation is read-only') : l10n('workbench.ui.this-run-is-not-open-here-2', 'This run is not open here (interrupted: state unknown): its conversation is read-only') }] };
            return typeof msg.text === 'string' && msg.text.trim() ? { say: msg.text, reply: [] } : { say: null, reply: [] };
        case 'widget.respond':
        case 'clock.pong':
        case 'presence':
        case 'remote.request':
        case 'output.request':
            return { say: null, reply: [] };
        case 'control':
            return { say: null, reply: msg.requestId ? [{ t: 'action_result', requestId: msg.requestId, result: { ok: false, error: l10n('workbench.ui.a-local-run-is-driven-from-2', 'A local run is driven from the devices view (every command recorded before it is sent); this conversation carries messages only') } }] : [{ t: 'error', code: 'LOCAL_RUN_CONTROL', message: l10n('workbench.ui.a-local-run-is-driven-from', 'A local run is driven from the devices view; this conversation carries messages only') }] };
        default:
            return { say: null, reply: [{ t: 'error', code: 'UNSUPPORTED', message: l10n('workbench.ui.a-local-run-s-conversation-does', 'A local run\'s conversation does not do "{t}"', { t: msg?.t }) }] };
    }
}

// ── the shell's runs, set by react/host.jsx from the pane context (app.js runServices) ─────────────────────────────
let service = null;
/** runs: { snapshot(runId) → { run, members, chat, live }, say(runId, text), onChange(fn) → off } */
export function bindRuns(runs) { if (runs)
    service = runs; }
/** The shell's runs this page has, or null (react/live-session.js starts a live session through them). */
export const boundRuns = () => service;
/** The open run sockets, by run id: a live session's lines and notices reach the thread's conversation at once. */
const opened = new Map();
/** Whether a thread id is a run of this folder open on this page (else it is a cloud thread). */
export const isRunOpen = id => opened.has(id);
/** Read a run again now in every socket that shows it (a live session wrote a line). */
export function refreshRun(runId) { for (const s of opened.get(runId) ?? []) void s.refresh(false); }
/** Tell every socket of a run something went wrong (shown as the thread's error). */
export function runNotice(runId, code, message) { for (const s of opened.get(runId) ?? []) s.emit({ t: 'error', code, message }); }

const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
/** A WebSocket-shaped view of one run's conversation. */
export class RunSocket {
    constructor(url, runs = service) {
        this.url = String(url);
        this.readyState = CONNECTING;
        this.binaryType = 'arraybuffer';
        this.protocol = '';
        this.extensions = '';
        this.bufferedAmount = 0;
        this.onopen = this.onclose = this.onmessage = this.onerror = null;
        this.runId = runIdOf(url);
        this.runs = runs;
        this.standing = null;
        this.agent = null;
        this.address = null;
        this.exec = null;
        this.off = null;
        this.unwatch = null;
        queueMicrotask(() => void this.start());
    }
    emit(msg) { if (this.readyState === OPEN)
        this.onmessage?.({ data: JSON.stringify(msg) }); }
    async start() {
        if (this.readyState !== CONNECTING)
            return;
        if (!this.runs || !this.runId) {
            this.readyState = CLOSED;
            this.onclose?.({ code: 1011, reason: this.runs ? 'not a run' : l10n('workbench.ui.no-project-runs-in-this-page', 'No project runs in this page'), wasClean: false });
            return;
        }
        this.readyState = OPEN;
        (opened.get(this.runId) ?? opened.set(this.runId, new Set()).get(this.runId)).add(this);
        this.onopen?.({});
        await this.refresh(true);
        this.off = this.runs.onChange(() => void this.refresh(false));
        // The local host writes an agent CLI's thread: its drive's watch of the run's own folder says when a turn's
        // records, a member or a mount changed there, and the run is read again then (the host pushes; no timer).
        if (this.agent)
            this.unwatch = this.runs.watch?.(this.address, () => void this.refresh(false));
    }
    async refresh(first) {
        if (this.readyState !== OPEN)
            return;
        let snap;
        try {
            snap = await this.runs.snapshot(this.runId);
        }
        catch (e) {
            this.emit({ t: 'error', code: 'RUN_UNREADABLE', message: l10n('workbench.ui.run-runid-could-not-be-read', 'Run {runId} could not be read: {message}', { runId: this.runId, message: e.message }) });
            return;
        }
        const standing = runStanding(snap.run, { live: snap.live, streams: snap.streams });
        // The title too when it changes: a thread is named by the first words its person says in it.
        const title = snap.run.title ?? snap.of?.name ?? `${snap.run.kind} ${snap.run.id}`;
        if (title !== this.title) {
            this.title = title;
            if (!first && standing === this.standing)
                this.emit({ t: 'thread.meta', title });
        }
        if (first || standing !== this.standing) {
            this.emit({ t: 'thread.meta', title });
            if (standing === 'interrupted')
                this.emit({ t: 'error', code: 'RUN_INTERRUPTED', message: l10n('workbench.ui.this-run-was-interrupted-it-has', 'This run was interrupted: it has no end and nobody holds it, so its state after its last record is unknown') });
        }
        this.standing = standing;
        this.agent = snap.agent ?? null;
        this.address = snap.run.address ?? null;
        const state = runThreadState(snap.run, snap.members, { live: snap.live, streams: snap.streams, agents: snap.agents ?? [], chat: snap.chat });
        // A turn this page asked for is under way before its prompt is on file: the thread is active meanwhile.
        if (this.exec)
            state.execState = 'active';
        this.emit({ t: 'state', state });
        const questions = new Map(questionsIn(snap.chat, snap.members).map(q => [q.id, q]));
        this.questions = new Map();
        this.shown ??= new Map();
        const all = chatMessages(this.runId, snap.chat, snap.members, { agents: snap.agents ?? [], live: snap.live, me: this.runs.me?.() ?? null });
        // A dispatcher's note shown before its prompt was on file is that prompt's `sent` line now: the note goes.
        const ids = new Set(all.map(m => m.id));
        for (const id of this.emitted ?? [])
            if (!ids.has(id))
                this.emit({ t: 'message.delete', id });
        this.emitted = ids;
        for (const m of all) {
            this.emit(m);
            // A message already shown keeps its first form (useAgentThread push): a question answered since shows it,
            // and a tool call answered since (or no longer running) shows its answer.
            if (m.question) {
                this.questions.set(m.id, questions.get(m.question));
                this.emit({ t: 'message.update', id: m.id, text: m.text, ui: m.ui });
            }
            const was = this.shown.get(m.id), now = m.tool ? JSON.stringify(m.tool) : null;
            if (m.tool && was !== undefined && was !== now)
                this.emit({ t: 'message.update', id: m.id, text: m.text, tool: m.tool });
            if (m.tool)
                this.shown.set(m.id, now);
        }
    }
    send(data) {
        if (this.readyState !== OPEN)
            throw Error(l10n('workbench.ui.the-run-socket-is-not-open', 'The run socket is not open'));
        let msg;
        try {
            msg = JSON.parse(String(data));
        }
        catch {
            return;
        }
        const { say, reply } = answerFor(msg, { standing: this.standing });
        for (const r of reply)
            this.emit(r);
        if (msg?.t === 'widget.respond')
            return void this.respond(msg.id, msg.value);
        if (say !== null && this.agent && this.runs.agents)
            void this.agentTurn(say);
        else if (say !== null)
            void this.runs.say(this.runId, say).catch(e => this.emit({ t: 'error', code: 'NOT_RECORDED', message: l10n('workbench.ui.not-said-message', 'Not said: {message}', { message: e.message }) }));
    }
    /**
     * An answer to a question of this conversation, from its widget: a reply record of this page's person (the run's
     * writer when it is open here, else this browser's strand through the drive). In a thread of an agent of this
     * computer, the host then gives the asking agent its turn with the answer (POST /agents/answered).
     */
    async respond(id, value) {
        const q = this.questions?.get(id);
        if (!q)
            return this.emit({ t: 'error', code: 'NOT_A_QUESTION', message: l10n('workbench.ui.this-message-asks-nothing', 'This message asks nothing to answer') });
        try {
            await this.runs.note(this.runId, answerRecord(q, value, this.runs.me?.() ?? 'person:local'));
            if (this.agent && this.runs.agents?.answered)
                await this.runs.agents.answered(this.address ?? this.runId, q.id);
        }
        catch (e) {
            this.emit({ t: 'error', code: 'NOT_RECORDED', message: l10n('workbench.ui.not-said-message', 'Not said: {message}', { message: e.message }) });
        }
        void this.refresh(false);
    }
    /** For an agent CLI on this computer: the local host says it and runs the agent's turn. */
    async agentTurn(text) {
        this.exec = 'thinking';
        void this.refresh(false);
        try {
            // The host names a thread by its run's address (docs/addresses.md § worlds and runs).
            await this.runs.agents.turn(this.address ?? this.runId, text, e => {
                const next = e.type === 'tool' ? 'running' : e.type === 'text' || e.type === 'tool-result' ? 'thinking' : null;
                if (next && next !== this.exec) {
                    this.exec = next;
                    void this.refresh(false);
                }
                else if (e.type === 'turn')
                    void this.refresh(false);
            });
        }
        catch (e) {
            this.emit({ t: 'error', code: 'AGENT_TURN', message: l10n('workbench.ui.the-agent-did-not-take-the', 'The agent did not take the turn: {message}', { message: e.message }) });
        }
        finally {
            this.exec = null;
            void this.refresh(false);
        }
    }
    close(code = 1000, reason = '') {
        if (this.readyState === CLOSED)
            return;
        this.readyState = CLOSED;
        opened.get(this.runId)?.delete(this);
        this.off?.();
        this.unwatch?.();
        this.onclose?.({ code, reason, wasClean: true });
    }
    addEventListener(type, fn) { const prev = this[`on${type}`]; this[`on${type}`] = e => { prev?.(e); fn(e); }; }
    removeEventListener() { }
}
Object.assign(RunSocket, { CONNECTING, OPEN, CLOSING, CLOSED });

/**
 * The page talks only to its own origin (pure): a platform realtime URL (`wss://api…/v1/rt/…?token=…`, from
 * `POST /threads/:id/ws-token`) goes through the host's `/platform/v1/rt/…` proxy, which dials with the account
 * credential it holds. The URL's token is dropped, never forwarded. A same-origin URL is unchanged.
 */
export function hostSocketUrl(url, pageOrigin) {
    let u, page;
    try {
        u = new URL(String(url));
        page = new URL(pageOrigin);
    }
    catch {
        return String(url);
    }
    const i = u.pathname.indexOf('/v1/rt/');
    if (u.host === page.host || i < 0)
        return String(url);
    u.searchParams.delete('token');
    const q = u.searchParams.toString();
    return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}/platform${u.pathname.slice(i)}${q ? `?${q}` : ''}`;
}
/**
 * What useAgentThread's `new WebSocket(url)` becomes after the bundler's swap: a RunSocket for this folder's run,
 * else a real WebSocket through this page's host.
 */
export function ThreadSocket(url, protocols) {
    if (runIdOf(url) !== null)
        return new RunSocket(url);
    const to = typeof location === 'undefined' ? String(url) : hostSocketUrl(url, location.origin);
    return protocols === undefined ? new WebSocket(to) : new WebSocket(to, protocols);
}
Object.assign(ThreadSocket, { CONNECTING, OPEN, CLOSING, CLOSED });
