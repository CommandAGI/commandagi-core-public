/**
 * The page's door to the agent CLIs on this computer (docs/agent-clis.md; the host's side: local-host/agent-clis.mjs):
 * the person's own Claude Code, Codex and Gemini CLI subscriptions as agents. Every call acts as the page's person, by
 * the page's window token. Without the local host there are no such agents (the hosted site has only cloud agents).
 */
import { attachTopUp } from './top-up.js';
const token = () => (typeof document !== 'undefined' ? document.querySelector('meta[name="commandagi-window"]')?.content : null) ?? '';

/** Read JSON lines from a streamed response and call onEvent for each. Resolves with the last `end` (or `error`) event. */
export async function readEvents(body, onEvent = () => { }) {
    const decoder = new TextDecoder();
    let buf = '', last = null;
    const take = line => { if (!line.trim()) return; const e = JSON.parse(line); onEvent(e); if (e.type === 'end' || e.type === 'error') last = e; };
    for await (const chunk of body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    take(buf);
    return last;
}

/**
 * What a stop that failed on its way to or from this computer's host says. Only an answer from the host shows that
 * nothing was sent: with no answer the stop can have reached the device. Physical-safety text: word for word, in
 * ASD-STE100 English (docs/regions.md § labels).
 */
export const stopFailedWords = e => e.lost
    // i18n-ignore: a physical-safety message, word for word in English (docs/regions.md § labels)
    ? `this computer's host: no answer to the stop (${e.message}). The stop possibly reached the device. The state of the device is unknown. Do a check of the device before you continue.`
    // i18n-ignore: a physical-safety message, word for word in English (docs/regions.md § labels)
    : `this computer's host: the stop was NOT sent (${e.message}).`;

/**
 * `folder()` → the header naming the folder a call is about (app.js folderHeaderOf: the pane's folder; a thread's run
 * is written beside the file it is of, local-host/here.mjs), or {} for the one the page has focused.
 */
export function agentsClient({ fetchImpl = (...a) => fetch(...a), windowToken = token, folder = () => ({}) } = {}) {
    const headers = () => ({ 'x-commandagi-window': windowToken(), 'content-type': 'application/json', ...folder() });
    // i18n-ignore: the host's own error, or the HTTP status when it said none
    const json = async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw attachTopUp(Object.assign(Error(b.error ?? `HTTP ${r.status}`), b.code ? { code: b.code } : {}), b); return b; };
    const post = (route, body) => fetchImpl(route, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
    return {
        available: () => !!windowToken(),
        /** { host, route, strategy, approvals, clis: [{ id, label, installed, signedIn, method?, plan?, principal, mode, limit, version? }] } */
        list: ({ fresh = false } = {}) => fetchImpl(`/agents${fresh ? '?fresh=1' : ''}`, { headers: headers() }).then(json),
        /** A new agent from `parent` (a base's id): its file in the folder and, signed in, its fork in the account, or neither. -> { agent, path, account }. */
        newAgent: (parent, name) => post('/agents/new', { parent, name }).then(json),
        /**
         * Start a thread of the file `of` (a world, a 3D document …; its address) with `agent` (claude | codex | gemini | qwen |
         * auto, or a program harness's id), in `reality` when one is said (physical: a physical world's units, granted to
         * its agent) → { run, address, grants }. `address` names the run in turn, stop and close.
         */
        start: (of, agent, title, reality, mount) => post('/agents/threads', { of, agent, ...(title ? { title } : {}), ...(reality ? { reality } : {}), ...(mount ? { mount } : {}) }).then(json),
        /**
         * Mount tasks to a thread of this computer, with the platform's fields (docs/agents.md § a thread's mounted tasks):
         * one of `task` (an id, a path or a `local://` address), `folder`, `project`, or a query (`assignee`: "me" or a
         * principal, `labels`, `status`); `label` is at most 200 characters. → { mount, … }.
         */
        mount: (run, fields) => post('/agents/mount', { run, ...fields }).then(json),
        /** One turn; its events arrive as they come. → the end event ({ state, text, cli, … }). */
        async turn(run, text, onEvent, agent) {
            const r = await post('/agents/turn', { run, text, ...(agent ? { agent } : {}) });
            if (!r.ok) await json(r);
            const end = await readEvents(r.body, onEvent);
            if (end?.type === 'error') throw attachTopUp(Error(end.message), end);
            return end;
        },
        /**
         * A live session of a thread whose agent is a realtime model (docs/realtime-agents.md): `media` [{ source: mic |
         * camera | screen }] → { session, socket, plan }; the page opens `socket` (a path of this host) once.
         */
        realtime: (run, media, options = {}) => post('/agents/realtime', { run, media, ...options }).then(json),
        realtimeStop: session => post('/agents/realtime/stop', { session }).then(json),
        /** One model call of a scene's agent, on the person's own account (`model`: openrouter/<id>) → OpenAI's chat answer. */
        model: body => post('/agents/model', body).then(json),
        /**
         * Stop unit `unit` of `world` (its address) on this host (docs/devices.md § stop a unit): every channel of it the
         * host holds gets its safing verb, then the agents' sessions on it end → { channels, ended, said }. A throw with
         * `lost`: the host gave no answer, and it can have taken the stop (stopFailedWords).
         */
        async stopUnit(world, unit) {
            let r;
            try {
                r = await post('/units/stop', { world, unit });
                if (r.ok)
                    return await r.json();
            }
            catch (e) {
                throw Object.assign(e, { lost: true });
            }
            return json(r).catch(e => { throw Object.assign(e, { lost: r.status >= 500 }); });
        },
        /** The units of the thread's world a person may give its realtime agent: { units: [{ ref, unit, name, channel, format }] }. */
        realtimeUnits: run => post('/agents/realtime/units', { run }).then(json),
        /**
         * A question of the thread was answered (docs/questions.md): the host gives the agent that asked it a turn with
         * the answer → { woke: agent | null }.
         */
        answered: (run, id) => post('/agents/answered', { run, id }).then(json),
        /** Name the supervisor of an agent in a thread: who answers the questions it assigns to role:supervisor. */
        supervise: (run, member, supervisor) => post('/agents/supervise', { run, member, supervisor }).then(json),
        /**
         * An agent's action constraints on this computer (docs/agent-bootstrap.md § device-action state machines):
         * `agent` is its principal (`agent:<instance>@<host>`) → { machines: [{ machine, state }], pending, reconciled? }.
         * The page's person reads it for the tab that asks what a lost dispatch did; the state is kept per agent
         * principal, not per thread.
         */
        agentConstraints: agent => fetchImpl(`/agents/constraints?agent=${encodeURIComponent(agent)}`, { headers: headers() }).then(json),
        /**
         * The person's statement about a dispatch whose outcome the transport lost → the settled state. Only the page's
         * person may make it: an agent cannot clear its own reservation.
         */
        reconcileAgentConstraint: ({ agent, token, outcome, evidence }) => post('/agents/constraints/reconcile', { agent, token, outcome, evidence }).then(json),
        stop: run => post('/agents/stop', { run }).then(json),
        close: run => post('/agents/close', { run }).then(json),
        /**
         * What a thread's agent members are doing on its mounted tasks (docs/agent-clis.md § a thread's agent members):
         * { running, members: [{ id, label, signIn, state, task, taskTitle, limit, until }], tasks: [{ address, title, status, assignees }] }.
         */
        tasks: run => fetchImpl(`/agents/tasks?run=${encodeURIComponent(run)}`, { headers: headers() }).then(json),
        /** A post in the thread to whoever holds `task` (its address), a member, or every member (`members`), as the page's person; `now` interrupts its turn. */
        say: (run, { task = null, member = null, members = false, text, now = false }) => post('/agents/say', { run, task, member, members, text, now }).then(json),
        /**
         * What each CLI agent costs and did (docs/agents.md § an agent's cost and work): `run` (one thread), else the
         * threads of the page's folder over `days` → { from, to, members: [{ member, plan, shared, spendUsd, … }] }.
         */
        cost: ({ run = null, agent = null, days = null } = {}) => fetchImpl(`/agents/cost?${new URLSearchParams(Object.entries({ run, agent, days }).filter(([, v]) => v !== null && v !== undefined))}`, { headers: headers() }).then(json),
        /** An agent becomes a member of a thread / stops being one (members.jsonl). */
        join: (run, member) => post('/agents/join', { run, member }).then(json),
        leave: (run, member) => post('/agents/leave', { run, member }).then(json),
        /**
         * The command line that starts `agent` in a terminal with CommandAGI's MCP server, as its principal. `run`: the
         * run the terminal is in (its shell's), whose `agent-turns` stream the session's turns are recorded in.
         */
        terminal: (agent, run = null) => post('/agents/terminal', { agent, ...(run ? { run } : {}) }).then(json),
    };
}

/** How a plan's limits read, in a few words (pure): "five_hour 39% · seven_day 37%". */
export const limitWords = limit => (limit?.windows ?? []).filter(w => Number.isFinite(w.used)).map(w => `${w.window.replace(/_/g, ' ')} ${Math.round(w.used * 100)}%`).join(' · ');
