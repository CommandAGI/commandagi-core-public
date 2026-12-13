/** Structured observations and inputs use an already-open channel of this unit, under its own grants. */
import { validateAction, computerExpectationMisses, matchesComputerText, parseCombo } from '../../domain/world/protocols/computer-use.js';

const refuse = message => Object.assign(Error(message), { status: 409 });
const browserWindow = w => /chrom(e|ium)|brave|edge|firefox/i.test(w?.class ?? '');
const titleMatches = (window, title) => title && (window.title === title || window.title.startsWith(title + ' - ') || window.title.startsWith(title + ' — '));
const textOf = output => (output?.text ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(-8000);
const keyData = key => {
    const c = parseCombo(key), name = [...c.mods, c.key].join('+');
    const keys = { enter: '\r', tab: '\t', backspace: '\x7f', escape: '\x1b', 'ctrl+c': '\x03', 'ctrl+d': '\x04', 'ctrl+a': '\x01', 'ctrl+e': '\x05', 'ctrl+u': '\x15', 'ctrl+l': '\x0c', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D' };
    if (!Object.hasOwn(keys, name)) throw refuse('this terminal route takes text, enter, tab, arrows and standard control keys; use its shell channel for other input');
    return keys[name];
};

export function createComputerRouting(control) {
    const routes = new Map();
    const key = (who, session) => `${who.principal}:${session}`;
    function candidates(who, session, via) {
        const sessions = control.sessions(), home = sessions.find(s => s.session === session);
        if (!home) throw refuse('computer session is not open');
        const eligible = sessions.filter(s => s.world === home.world && s.unit === home.unit && s.openedBy === who.principal && ['cdp-tab', 'pty-shell'].includes(s.driver));
        if (via && !eligible.some(s => s.session === via)) throw refuse('the preferred channel must be your open browser or terminal session on this same unit');
        return eligible.filter(s => via ? s.session === via : s.driver === 'cdp-tab');
    }
    async function shellSeen(who, target, focused) {
        await control.send(who, { session: target.session, record: { verb: 'observe' } });
        const read = await control.read(who, { session: target.session });
        const text = textOf(read.output);
        return { status: 'observed', focused: focused.focused, window: focused.window, url: null, elements: [], text, outputTo: read.output?.to ?? 0, outline: `Focused: ${focused.focused ?? 'unknown'}\nTerminal ${target.session}:\n${text}` };
    }
    async function observe(who, { session, via }) {
        const local = await control.send(who, { session, record: { verb: 'observe' } });
        const options = candidates(who, session, via);
        const hits = [];
        if (local.window && (via || browserWindow(local.window))) {
            for (const candidate of options) {
                try {
                    const seen = candidate.driver === 'pty-shell' ? await shellSeen(who, candidate, local) : await control.send(who, { session: candidate.session, record: { verb: 'observe' } });
                    if (candidate.driver === 'pty-shell' || (seen.active && titleMatches(local.window, seen.title))) hits.push({ target: candidate, seen });
                } catch (e) { if (via) throw e; }
            }
        }
        if (via && hits.length !== 1) throw refuse('the preferred browser tab does not match the focused window, or focus is unknown');
        if (hits.length !== 1) { routes.delete(key(who, session)); return local; }
        const { target, seen } = hits[0];
        const route = { session: target.session, channel: target.channel, driver: target.driver };
        const result = { ...seen, focused: local.focused, window: local.window, route, outline: `Focused: ${local.focused}\nChannel: ${target.channel} (${target.session})\n${seen.outline}` };
        routes.set(key(who, session), { route, window: local.window, title: seen.title, basis: seen.basis, outputTo: seen.outputTo });
        return result;
    }
    return {
        async send(who, { session, record, via }) {
            if (record?.verb === 'observe') return observe(who, { session, via });
            if (via && routes.get(key(who, session))?.route.session !== via) await observe(who, { session, via });
            const remembered = routes.get(key(who, session));
            if (!remembered || ['wait', 'screenshot', 'elements', 'annotate'].includes(record?.verb)) return control.send(who, { session, record });
            candidates(who, session, remembered.route.session);
            const action = validateAction(record);
            const local = await control.send(who, { session, record: { verb: 'observe' } });
            if (local.pausedBy) throw refuse(`paused_by_person: ${local.pausedBy} has taken over this computer; nothing sent`);
            const matches = action.window ? local.window && (matchesComputerText(action.window, local.window.title) || matchesComputerText(action.window, local.window.class)) : local.window?.id === remembered.window.id;
            if (!matches || (remembered.route.driver === 'cdp-tab' && !titleMatches(local.window, remembered.title))) throw refuse('focus_mismatch: the observed target window is no longer focused; nothing sent');
            let result, seen;
            if (remembered.route.driver === 'pty-shell') {
                if (!['key', 'type'].includes(action.verb) || action.textRef || /\$\{env:/.test(action.text ?? '')) throw refuse('the terminal route takes plain type/key input; use the shell channel for other commands');
                result = await control.send(who, { session: remembered.route.session, record: { verb: 'input', data: action.verb === 'type' ? action.text : keyData(action.key) } });
                await new Promise(r => setTimeout(r, 60));
                const after = await control.send(who, { session, record: { verb: 'observe' } });
                seen = await shellSeen(who, remembered.route, after);
                result = { ...result, changed: seen.outputTo !== remembered.outputTo };
                remembered.outputTo = seen.outputTo;
            } else {
                if (!['press', 'set_text', 'click'].includes(action.verb) || !action.element) throw refuse('a browser route takes observed element ids; use the browser channel for other inputs');
                const currentTab = await control.send(who, { session: remembered.route.session, record: { verb: 'observe' } });
                if (!currentTab.active || !titleMatches(local.window, currentTab.title)) throw refuse('focus_mismatch: the routed tab is not the focused page; nothing sent');
                if (action.basis && action.basis !== remembered.basis) throw refuse('stale browser observation; nothing sent');
                const { expect: _expect, window: _window, image: _image, ...input } = record;
                result = await control.send(who, { session: remembered.route.session, record: { ...input, basis: remembered.basis } });
                if (result.ok === false) return result;
                const after = await control.send(who, { session, record: { verb: 'observe' } });
                seen = { ...result.seen, focused: after.focused, window: after.window };
                remembered.basis = result.basis;
                remembered.title = seen.title;
            }
            const missed = action.expect ? computerExpectationMisses(action.expect, seen, result.changed) : [];
            const frame = record.image === true ? await control.send(who, { session, record: { verb: 'screenshot' } }) : null;
            return { ...result, ...(frame ? { png: frame.png, frame: frame.frame } : {}), ok: missed.length === 0, route: remembered.route, seen, ...(action.expect ? { expectation: { ok: missed.length === 0, missed } } : {}) };
        },
        async stop(who, args) {
            const route = routes.get(key(who, args.session));
            const stopped = await control.stop(who, args);
            if (!route) return stopped;
            try { return { ...stopped, routed: await control.stop(who, { session: route.route.session }) }; }
            catch { return { ...stopped, routed: { state: 'unknown', error: 'routed stop failed' } }; }
        },
        async close(who, args) {
            const result = await control.close(who, args);
            for (const [k, value] of routes) if (k === key(who, args.session) || value.route.session === args.session) routes.delete(k);
            return result;
        }
    };
}
