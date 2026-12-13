/**
 * Device sessions and their connections (docs/devices.md § device, session, connection). Pure: the host and the
 * workbench read these tables; nothing here opens a link.
 *
 *   device      a unit with channels, in a world
 *   session     one live use of one channel of a unit, of one kind (a terminal, a desktop, a browser, a kernel, a
 *               machine's line). Its home (the local host) owns it: it outlives the page, the pane and the agent that
 *               opened it, and only an explicit end, or its own exit, ends it
 *   connection  a page's, a pane's or an agent's attachment to one session. Many connect to one session. A connection
 *               has no states: it exists from attach to detach. Detaching never ends the session, except under the
 *               let-go rule of a session kind with motion (`letGo: safe`)
 *
 * Every session moves through one lifecycle, declared below as a table. Code changes a session's state only through
 * `transition`, so no state lives in flags.
 */
/**
 * The kinds of session, by the format of the channel they use. `letGo` is what happens when the last connection
 * detaches: `keep` (the session runs on: a shell, a desktop, a browser, a kernel do not move anything) or `safe` (the
 * channel's safing verb, then the session ends: a machine stops with nobody watching it; the host does it for a session
 * it holds, local-host/device-sessions.mjs, and a page for a port it holds, devices.js safeBinding). `many`: a channel
 * of this kind holds several sessions at once (each its own shell, each its own stream); otherwise one, which a second
 * opener joins. `icon` and `label` name the kind in a menu (the label is English; the shell resolves it by its key).
 */
export const SESSION_KINDS = Object.freeze([
    Object.freeze({ id: 'terminal', formats: Object.freeze(['shell']), letGo: 'keep', many: true, icon: 'terminal', label: 'terminal' }),
    Object.freeze({ id: 'desktop', formats: Object.freeze(['computer-use']), letGo: 'keep', many: false, icon: 'monitor', label: 'desktop' }),
    Object.freeze({ id: 'browser', formats: Object.freeze(['cdp']), letGo: 'keep', many: false, icon: 'globe', label: 'browser' }),
    Object.freeze({ id: 'kernel', formats: Object.freeze(['kernel']), letGo: 'keep', many: false, icon: 'code', label: 'kernel' }),
    // Every other channel: a machine's line, a servo bus, a camera, a serial console. Safed when nobody holds it.
    Object.freeze({ id: 'channel', formats: null, letGo: 'safe', many: false, icon: 'plug', label: 'channel' })
]);
const CHANNEL_KIND = SESSION_KINDS.at(-1);
/** The kind of session a channel opens. */
export const sessionKindOf = channel => SESSION_KINDS.find(k => k.formats?.includes(channel?.format)) ?? CHANNEL_KIND;
/** A kind by its id, or null. */
export const sessionKind = id => SESSION_KINDS.find(k => k.id === id) ?? null;
/**
 * The sessions a device offers to Connect, one per channel that opens a named kind (a terminal, a desktop …), in the
 * order of SESSION_KINDS: `[{ kind, channel }]`. A machine's channels are connected one by one in its channel list.
 */
export function sessionOffers(channels = []) {
    const out = [];
    for (const kind of SESSION_KINDS.slice(0, -1))
        for (const channel of channels)
            if (kind.formats.includes(channel?.format))
                out.push({ kind, channel });
    return out;
}
/**
 * The one lifecycle of a session. `opening` (its driver starts) → `open` (it runs; connections attach) → `ending` (an
 * explicit end: safing where the kind says, then the driver closes) → `ended` (final). A session that fails to open,
 * or whose process exits on its own (a shell's `exit`), ends at once.
 */
export const SESSION_STATES = Object.freeze(['opening', 'open', 'ending', 'ended']);
export const SESSION_TRANSITIONS = Object.freeze([
    Object.freeze({ from: 'opening', on: 'opened', to: 'open' }),
    Object.freeze({ from: 'opening', on: 'failed', to: 'ended' }),
    Object.freeze({ from: 'open', on: 'end', to: 'ending' }),
    Object.freeze({ from: 'open', on: 'exited', to: 'ended' }),
    Object.freeze({ from: 'ending', on: 'exited', to: 'ending' }),
    Object.freeze({ from: 'ending', on: 'closed', to: 'ended' })
]);
/** The state after `event` in `state`. An event the table does not allow there throws: it names a bug, never a state. */
export function transition(state, event) {
    const t = SESSION_TRANSITIONS.find(t => t.from === state && t.on === event);
    if (!t)
        throw Object.assign(Error(`a session that is ${state} takes no ${event}`), { status: 409 });
    return t.to;
}
/** Whether a session in `state` takes `event` now (a door that refuses says so before it acts). */
export const takes = (state, event) => SESSION_TRANSITIONS.some(t => t.from === state && t.on === event);
