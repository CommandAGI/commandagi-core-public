/**
 * Computaco's simulated computers (docs/providers/computaco.md): the one adapter from CommandAGI's computer channel
 * (packages/domain/world/protocols/computer-use.js) onto a computaco simulation. Computaco (https://computaco.ai) runs
 * ComputerWorld, a deterministic simulator of desktops and phones, as a hosted API (its /v1/simulations routes): a
 * simulation booted from a template, an external agent (a grant with its own `cwa_` actor token) in it, actions as
 * engine steps, the screen as a scene or a PNG.
 *
 * Words: a computaco "simulation" is the place a simulated computer's computer-use run executes, and a computaco
 * "agent" is the grant this adapter drives it through. Neither is CommandAGI's own word: a CommandAGI world names real
 * things and a CommandAGI run records what a file's devices did (AGENTS.md § what this is); the run that uses this
 * computer is a CommandAGI run of reality `simulation`, and the computaco simulation is only where it executes.
 *
 * Both callers use it: the host driver `computaco` (packages/runtime/local-host/drivers/computaco.mjs), which adds the
 * arming gate and the records, and the api worker's relay (deployments/platform/cloudflare/api-worker/src/
 * simulated-computer-bridge-do.ts). No imports and no Node API: it runs in Node and in a Worker alike.
 *
 *   const call = computacoCall({ url, key })
 *   const room = await capacityOf(call)                    → simulations the account may still start
 *   const pc = await openComputer(call, { platform: 'ubuntu' })
 *   await pc.act({ verb: 'click', x: 40, y: 180 }, { frame: true })
 *   await pc.readFile('/home/ada/notes.txt'); await pc.close()
 *
 * A call that gets no clean answer throws `{ unknown: true }`: whether it acted is not known, and it is never sent
 * again. A refusal throws `{ status, code, headers }` (a 429's `retry-after`, which compute.js placement reads).
 */

export const COMPUTACO_URL = 'https://computaco.ai';
/** The template every simulated computer is booted from: one workstation and its user (computaco's catalog). */
export const COMPUTACO_TEMPLATE = 'agent-desktop';
/** How long computaco keeps a simulation nobody asks about (seconds): a caller that vanishes leaves nothing running. */
export const IDLE_TTL_S = 900;
/** The platforms computaco draws, with the screen each starts on (scene, frame and pointer share these pixels). */
export const PLATFORMS = Object.freeze({
    macos: { width: 1280, height: 720 }, windows: { width: 1280, height: 720 }, ubuntu: { width: 1280, height: 720 },
    ios: { width: 390, height: 844 }, android: { width: 412, height: 915 },
});

/**
 * → (method, path, body?, { bearer? }) → the answer's JSON (null for 204). `path` is under `/v1`. `bearer` replaces the
 * account's key for one call (an agent's actor token).
 */
export function computacoCall({ url = COMPUTACO_URL, key, fetchImpl = fetch, timeoutMs = 30000 } = {}) {
    if (!key) throw Object.assign(Error('a computaco account needs its API_KEY'), { status: 503 });
    const base = `${String(url || COMPUTACO_URL).replace(/\/+$/, '')}/v1`;
    const send = async (method, path, body, bearer) => {
        try {
            return await fetchImpl(`${base}${path}`, {
                method,
                headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', 'user-agent': 'commandagi-computaco/1' },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(timeoutMs),
            });
        }
        catch (e) {
            throw Object.assign(Error(`computaco did not answer (${e?.message ?? e})`), { status: 502, unknown: true });
        }
    };
    const refusalOf = (res, value) => {
        const after = res.headers.get('retry-after');
        return Object.assign(Error(value?.error?.message ?? `computaco answered ${res.status}`), { status: res.status, code: value?.error?.code ?? null, headers: after ? { 'retry-after': after } : {} });
    };
    const json = async (method, path, body, { bearer = key } = {}) => {
        const res = await send(method, path, body, bearer);
        if (res.status === 204) return null;
        const text = await res.text().catch(() => null);
        if (text === null) throw Object.assign(Error(`computaco's answer ${res.status} was cut off`), { status: 502, unknown: res.ok });
        let value = {};
        try { value = text ? JSON.parse(text) : {}; }
        catch { if (res.ok) throw Object.assign(Error('computaco answered something that is not JSON'), { status: 502, unknown: true }); }
        if (!res.ok) throw refusalOf(res, value);
        return value;
    };
    /** The bytes of an answer that is not JSON (a PNG): → { bytes: Uint8Array, headers }. */
    json.raw = async (method, path, { bearer = key } = {}) => {
        const res = await send(method, path, undefined, bearer);
        if (!res.ok) throw refusalOf(res, await res.json().catch(() => ({})));
        let buf;
        try { buf = await res.arrayBuffer(); }
        catch (e) { throw Object.assign(Error(`computaco's answer was cut off (${e?.message ?? e})`), { status: 502, unknown: true }); }
        return { bytes: new Uint8Array(buf), headers: res.headers };
    };
    return json;
}

/**
 * How many more simulations the account may start now: its plan's `simulations_max` less the simulations it holds
 * (`GET /v1/me`).
 */
export async function capacityOf(call) {
    const me = await call('GET', '/me');
    const max = Number(me?.quotas?.simulations_max), held = Number(me?.usage?.simulations ?? 0);
    return Number.isFinite(max) ? Math.max(0, max - held) : null;
}

/** Our key names (computer-use.js parseCombo's canonical form) as the engine spells them. */
const KEY = { enter: 'Enter', tab: 'Tab', escape: 'Escape', backspace: 'Backspace', delete: 'Delete', space: 'Space', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert', back: 'Backspace' };
const MOD = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', super: 'Meta' };
export function engineKey(combo) {
    const parts = String(combo).split('+');
    const key = parts.pop();
    const name = KEY[key] ?? (/^f\d+$/.test(key) ? key.toUpperCase() : key);
    return [...parts.map((m) => MOD[m] ?? m), name].join('+');
}
const BUTTON = { left: 0, middle: 1, right: 2 };

/**
 * One canonical computer-use action (already checked by validateAction) as the engine's steps, in order. `center(id)`
 * is the centre of an element of the latest elements answer. → [{ family, op, payload }]
 */
export function stepsOf(a, { width, height, center }) {
    const at = (x, y, extra = {}) => ({ x, y, width, height, ...extra });
    const p = (op, x, y, extra) => ({ family: 'pointer.v1', op, payload: at(x, y, extra) });
    const mods = a.mods ? { modifiers: a.mods.split('+').map((m) => (m === 'super' ? 'meta' : m)) } : {};
    const midX = Math.floor(width / 2), midY = Math.floor(height / 2);
    switch (a.verb) {
        case 'click': {
            const [x, y] = a.element ? center(a.element) : [a.x, a.y];
            return [p('click', x, y, mods)];
        }
        case 'double_click': return [p('double_click', a.x, a.y, mods)];
        case 'triple_click': return [p('click', a.x, a.y, mods), p('double_click', a.x, a.y, mods)];
        case 'right_click': case 'middle_click': {
            const button = a.verb === 'right_click' ? BUTTON.right : BUTTON.middle;
            return [p('down', a.x, a.y, { button, ...mods }), p('up', a.x, a.y, { button, ...mods })];
        }
        case 'move': return [p('move', a.x, a.y)];
        case 'drag': return [p('down', a.x, a.y, mods), p('move', a.toX, a.toY, mods), p('up', a.toX, a.toY, mods)];
        case 'mouse_down': case 'mouse_up':
            return [p(a.verb === 'mouse_down' ? 'down' : 'up', a.x ?? midX, a.y ?? midY, { button: BUTTON[a.button ?? 'left'] })];
        case 'scroll': return [p('wheel', a.x ?? midX, a.y ?? midY, { delta_y: a.dy * 120, delta_x: a.dx * 120, ...mods })];
        case 'key': return [{ family: 'keyboard.v1', op: 'key', payload: { key: engineKey(a.key) } }];
        case 'type': return [{ family: 'keyboard.v1', op: 'type', payload: { text: a.text } }];
        case 'press': {
            const [x, y] = center(a.element);
            return [p('click', x, y)];
        }
        case 'set_text': {
            // A field takes its text as a person gives it: click it, select what it holds, type over it.
            const [x, y] = center(a.element);
            return [p('click', x, y), { family: 'keyboard.v1', op: 'key', payload: { key: 'Ctrl+a' } },
                a.text ? { family: 'keyboard.v1', op: 'type', payload: { text: a.text } } : { family: 'keyboard.v1', op: 'key', payload: { key: 'Backspace' } }];
        }
        default: throw Object.assign(Error(`${a.verb} is not an input of a simulated computer`), { status: 422 });
    }
}

/** The scene as the driver's `elements` answer: every control the scene names (with a role), front first. */
/**
 * A frame's id, `f-` and eight hex digits (computer-use.js FRAME_ID, the shape `basis` and `since` must have): FNV-1a
 * of the PNG's base64. The same picture has the same id, so a viewer that names the frame it shows (`since`) is told
 * `unchanged`, and an action's `basis` is refused only when the screen really moved.
 */
export function frameIdOf(png) {
    let h = 0x811c9dc5;
    for (let i = 0; i < png.length; i++) h = Math.imul(h ^ png.charCodeAt(i), 0x01000193);
    return `f-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function elementsOfScene(scene) {
    const elements = (scene.elements ?? []).filter((e) => e.role).map((e, k) => ({
        id: `e-${k + 1}`, role: e.role, name: e.label ?? '', ...(e.value != null ? { value: String(e.value) } : {}),
        actions: e.role === 'textbox' ? ['press', 'set_text'] : ['press'], rect: e.rect, target: e.interaction,
        ...(e.focused ? { focused: true } : {}), ...(e.disabled ? { disabled: true } : {}),
    }));
    const nodes = scene.nodes ?? [];
    const text = nodes.filter((n) => n.primitive?.kind === 'ui_text' || n.primitive?.kind === 'text').map((n) => n.primitive.text).filter(Boolean);
    const stacking = [...new Map(nodes.filter((n) => /^window:\d+:drag$/.test(n.interaction ?? '')).sort((p, q) => (q.z ?? 0) - (p.z ?? 0)).map((n) => [n.interaction, (n.semantic?.label ?? '').replace(/^Move /, '')])).values()];
    return { elements, text: [...new Set(text)].join('\n'), stacking, source: 'scene' };
}

const base64OfBytes = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
};

/** What the agent this adapter makes may do and see: the computer-use input families and the semantic channel. */
const AGENT_ACTIONS = Object.freeze(['pointer.v1', 'keyboard.v1', 'application.v1']);
const AGENT_OBSERVATIONS = Object.freeze(['semantic.v1']);

/**
 * Start one simulated computer on the account `call` speaks for: a simulation (`agent-desktop` drawn as `platform`),
 * one external agent on its workstation. → computer. `idleTtl` is how long computaco keeps it with no request; the
 * caller's own reads (`touch`) keep it while it is wanted.
 */
export async function openComputer(call, { platform = 'ubuntu', template = COMPUTACO_TEMPLATE, seed = 1, idleTtl = IDLE_TTL_S, name } = {}) {
    if (!PLATFORMS[platform]) throw Object.assign(Error(`no platform ${JSON.stringify(platform)}; one of ${Object.keys(PLATFORMS).join(', ')}`), { status: 422 });
    const sim = await call('POST', '/simulations', { template, platform, seed, idle_ttl: idleTtl, ...(name ? { name } : {}) });
    let agent;
    try {
        agent = await call('POST', `/simulations/${sim.id}/agents`, {
            label: 'commandagi', actions: AGENT_ACTIONS, observations: AGENT_OBSERVATIONS, ...(sim.machines?.[0] ? { machines: [sim.machines[0]] } : {}),
        });
    }
    catch (e) {
        await call('DELETE', `/simulations/${sim.id}`).catch(() => null);
        throw e;
    }
    return attachComputer(call, {
        id: sim.id, template, platform, agent: agent.id, token: agent.token, machine: agent.config?.machines?.[0] ?? sim.machines?.[0],
        user: agent.config?.actor ?? null, state: String(sim.state_hash ?? ''), engine: sim.engine?.wasm_sha256 ?? sim.engine?.version ?? null, build: sim.engine?.build ?? null,
    });
}

/**
 * A computer already started (what `computer.saved()` gave): an object evicted and started again keeps driving the
 * same simulation, never a second one.
 */
export function attachComputer(call, saved) {
    const { id, template, platform, agent, token, machine, user, engine = null, build = null } = saved;
    if (!PLATFORMS[platform]) throw Object.assign(Error(`no platform ${JSON.stringify(platform)}`), { status: 422 });
    const { width, height } = PLATFORMS[platform];
    const sim = `/simulations/${id}`;
    const at = `${sim}/agents/${agent}`;
    const actor = (method, path, body) => call(method, `${at}${path}`, body, { bearer: token });
    let state = String(saved.state ?? ''), elements = [];
    const frameOf = (f) => ({ id: frameIdOf(f.png), width: f.width, height: f.height, png: f.png, state: String(f.state_hash ?? state) });
    const center = (id) => {
        const e = elements.find((el) => el.id === id);
        if (!e) throw Object.assign(Error(`element ${id} is not in the latest elements answer; read the elements again`), { status: 409, stale: true });
        return [e.rect.x + Math.floor(e.rect.width / 2), e.rect.y + Math.floor(e.rect.height / 2)];
    };
    /** Steps once; a refused action is a 409 that names the engine's reason. */
    async function step(actions, render) {
        const r = await actor('POST', '/step', { actions: actions.map((a) => ({ ...a, machine })), ...(render ? { render } : {}) });
        const bad = (r.outcomes ?? []).find((o) => !o.success);
        const before = state;
        state = String(r.state_hash ?? state);
        if (bad) {
            const a = actions[(r.outcomes ?? []).indexOf(bad)];
            throw Object.assign(Error(`${a.family} ${a.op} refused: ${bad.error?.code ?? 'failed'}${bad.error?.reason ? ` (${bad.error.reason})` : ''}`), { status: 409, state });
        }
        return { r, before };
    }
    return {
        id, template, machine, user, platform, width, height, agent, engine, build,
        /** What `attachComputer` needs to drive this computer again (the actor token is a secret: keep it in storage only). */
        saved: () => ({ id, template, platform, agent, token, machine, user, state, engine, build }),
        /**
         * → { changed, effect, state, frame? }: `changed` is the engine's own effect, not a pixel diff. `frame: true` draws
         * the screen the action left in the same call (omitted when nothing changed).
         */
        async act(action, { frame = false } = {}) {
            const { r, before } = await step(stepsOf(action, { width, height, center }), frame ? { width, height, if_changed: true } : null);
            const effect = (r.outcomes ?? []).flatMap((o) => o.effect?.changed ?? []).map(String);
            // The screen may have moved: an element id names a control of the elements read before the action, so the
            // next element action needs a fresh read.
            elements = [];
            return { changed: state !== before || effect.length > 0, effect, state, ...(r.frame ? { frame: frameOf(r.frame) } : {}) };
        },
        async elements() {
            const scene = await actor('GET', `/scene?width=${width}&height=${height}&elements=1`);
            const out = elementsOfScene(scene);
            elements = out.elements;
            return out;
        },
        /** The screen now, as a PNG (base64): the render route's bytes. */
        async frame() {
            const { bytes, headers } = await call.raw('GET', `${at}/render?width=${width}&height=${height}`, { bearer: token });
            return frameOf({ width, height, png: base64OfBytes(bytes), state_hash: headers.get('x-state-hash') ?? state });
        },
        /** A task's setup: open an application (`kind`, and a file or URL as its `argument`) before the agent acts. */
        async launch(kind, argument) {
            const { r } = await step([{ family: 'application.v1', op: 'launch', payload: argument === undefined ? { kind } : { kind, argument } }]);
            return { value: r.outcomes?.[0]?.value ?? null };
        },
        /** The owner's read of a file on the simulated computer (a verdict's evidence); null when it is not there. */
        async readFile(path) {
            try {
                return (await call('GET', `${sim}/files?machine=${encodeURIComponent(machine)}&path=${encodeURIComponent(path)}`)).content ?? null;
            }
            catch (e) {
                // A 404 about the simulation is a lost machine; about the path, no such file.
                if (e.status === 404 && !/\bsimulation\b/i.test(e.message)) return null;
                throw e;
            }
        },
        /** Put a file on the simulated computer (text, or `{ bytes }`), as its owner. */
        async writeFile(path, content) {
            const body = content && typeof content === 'object' && content.bytes ? { base64: base64OfBytes(content.bytes) } : { content: String(content ?? '') };
            const r = await call('PUT', `${sim}/files?machine=${encodeURIComponent(machine)}&path=${encodeURIComponent(path)}`, body);
            state = String(r?.state_hash ?? state);
            return r;
        },
        /** A cheap read that keeps the simulation inside its idle time; a 404 means computaco no longer holds it. */
        touch: () => call('GET', `${sim}/state_hash`),
        stateHash: () => state,
        close: () => call('DELETE', sim).then(() => ({ closed: true }), (e) => (e.status === 404 ? { closed: true } : Promise.reject(e))),
    };
}
