/**
 * The simulation session as the workbench's pages open it (runtime/adapters/sim-session.js): where the worker and the
 * engine's module are, this browser's replica, and force dragging, which turns a person's pointer into the session's
 * commands. The simulation editor (editors/sim.js) and a world view (world-sim.js) share it, so a grab in either is the
 * same command, recorded into the simulation's run with its principal before the engine gets it.
 */
import { openSimSession } from '../../runtime/adapters/sim-session.js';
import { serverPlace } from '../../runtime/adapters/sim-place.js';
export { serverPlace };
import { replicaId } from './replica.js';
import { l10n } from './i18n.js';
import { toLocal } from '../../domain/world/sim-mesh.js';
export const SIM_WORKER = new URL('../../runtime/adapters/sim-worker.js', import.meta.url).href;
export const SIM_RAPIER = new URL('./dist-apps/sim/rapier.js', import.meta.url).href;
export const fixedBody = b => b.type === 'fixed' || b.type === 'kinematic';
/**
 * `openSimSession` with this page's worker, engine and replica. `run` as there; a test gives its own URLs and Worker.
 * `away` (default: the platform's server place, `serverPlace`): where the session moves when this page falls behind its
 * clock, and from which it comes back; null keeps it here.
 */
export function pageSimSession({ run, away, ...options }) {
    const there = away === undefined ? serverPlace({ scene: options.scene, devices: options.devices }) : away;
    return openSimSession({ rapierUrl: SIM_RAPIER, workerUrl: SIM_WORKER, ...options, away: there, run: run ? { replica: replicaId(), ...run } : null });
}
/** What a page says of where its simulation runs (`onPlace`'s message), or null while it runs here. */
export function placeNote(m) {
    const why = m.why ?? '';
    if (m.moving === 'page')
        return l10n('workbench.ui.sim-moving-to-page', 'Moving the simulation back to this page: {why}', { why });
    if (m.moving === 'container')
        return l10n('workbench.ui.sim-moving-to-container', 'Moving the simulation to a server container: {why}', { why });
    if (m.moving)
        return l10n('workbench.ui.sim-moving-to-server', 'Moving the simulation to a server: {why}', { why });
    if (m.refused)
        return l10n('workbench.ui.sim-move-refused', 'The simulation stays where it runs: {reason}', { reason: m.refused });
    if (m.place === 'container')
        return l10n('workbench.ui.sim-runs-in-container', 'Running in a server container: {why}', { why });
    if (m.place !== 'here')
        return l10n('workbench.ui.sim-runs-on-server', 'Running on a server: {why}', { why });
    return null;
}
/**
 * The SceneView drag handler for force dragging (SceneView.setDrag): a press on a movable body grabs it at the hit point,
 * moves stream as drag commands (at most one every 33 ms), a release lets go. `bodyOf(id)` maps a picked mesh id to a scene
 * body, or to a robot's link ({ robot, link, local(point) }: sim-mesh.js robotLinkAt), or a cloth sheet or a rod set
 * ({ particles: <set id>, type }: `particleAt(setId, pointMm)` names the node that can be held nearest the press,
 * { index, at (metres) }), or null (not a body); `refuse({ id, type })` gets why a press grabbed nothing (a fixed or
 * kinematic body, or not a body). `session.grabbed` is the body's id, or `<robot>.<link>`.
 */
export function simDragHandler(session, { bodyOf, particleAt = () => null, refuse = () => { }, start = () => { }, notReady = () => { }, nothing = () => { } }) {
    let pending = null, timer = null;
    const flush = () => { clearTimeout(timer); timer = null; if (pending) {
        const target = pending;
        pending = null;
        session.command('drag', { target });
    } };
    return {
        /** The ids a press at `hit` would grab, as a prefix (a robot's link has several meshes), or null: nothing movable there. */
        hover(hit) {
            const b = hit && session.latest && session.layout ? bodyOf(hit.id) : null;
            if (!b || (!b.robot && fixedBody(b)))
                return null;
            return b.robot ? hit.id.replace(/[^:]*$/, '') : hit.id;
        },
        miss: () => nothing(),
        grab(hit) {
            if (!session.latest || !session.layout) {
                notReady();
                return false;
            }
            const b = bodyOf(hit.id);
            // A paused simulation does not move what is held: the first grab runs it, and says so (`start`).
            if (b && !(fixedBody(b) && !b.robot) && !session.running)
                start();
            // A cloth sheet or a rod: the particle nearest the press is held, and pulled from where it is.
            if (b?.particles) {
                const hold = particleAt(b.particles, hit.point);
                if (!hold) {
                    refuse({ id: b.particles, type: b.type });
                    return false;
                }
                session.grabbed = hit.id;
                session.command('grab', { particles: b.particles, index: hold.index, target: hold.at });
                return true;
            }
            if (b?.robot) {
                const point = hit.point.map(v => v / 1000);
                session.grabbed = `${b.robot}.${b.link}`;
                session.command('grab', { robot: b.robot, link: b.link, local: b.local(point), target: point });
                return true;
            }
            if (!b || fixedBody(b)) {
                refuse(b ? { id: b.id, type: b.type } : { id: hit.id, type: null });
                return false;
            }
            const f = session.latest.frame, o = session.layout.bodies.find(x => x.id === b.id).at, point = hit.point.map(v => v / 1000), local = toLocal(point, [f[o], f[o + 1], f[o + 2]], [f[o + 3], f[o + 4], f[o + 5], f[o + 6]]);
            session.grabbed = b.id;
            session.command('grab', { body: b.id, local, target: point });
            return true;
        },
        move(target) { pending = target.map(v => v / 1000); if (!timer)
            timer = setTimeout(flush, 33); },
        release() { flush(); session.grabbed = null; session.command('release'); }
    };
}
/**
 * The SceneView handler of Touch (docs/formats.md § simulations, **Touch**): the scene view resolves a press with the one
 * picker every surface uses (world/sim-touch.js resolvePress; SceneView.pressAt), offering the rod ends the frame names
 * (`connectors`, the engine's) as pins. A pin end is force dragged (a seated one two nodes up its rod, so the pull draws it
 * out by its retention); a kinematic body with no motion is moved by `move`; anything else is the force drag's. Let go,
 * each end aligned with a socket is seated by `seat { particles, node, socket }`: the held pin's, or the ends of the
 * strands whose other end is soldered or crimped to the held body. A cancel (a second finger) lets go and seats nothing.
 * `positionOf(set, node)` is a node's place (metres) in the newest frame; `scene` the scene's spec; `marks(list)` shows the
 * pressed pin and the sockets it is aligned with ([{ id, at (mm), state }]).
 */
export function simTouchHandler(session, { bodyOf, particleAt, positionOf, scene, socketAt = () => null, marks = () => { }, refuse, start, notReady, nothing }) {
    const drag = simDragHandler(session, { bodyOf, particleAt, refuse, start, notReady, nothing });
    const specs = new Map((scene?.particles ?? []).filter(p => p.kind === 'rod').map(p => [p.id, p]));
    const bodySpecs = new Map((scene?.bodies ?? []).map(b => [b.id, b]));
    let held = null, timer = null, pending = null;
    const connectors = () => session.latest?.connectors ?? [];
    /** The body a strand's other end is soldered or crimped to, for a strand end `node` of rod set `id`. */
    const strandBody = (id, node) => {
        const spec = specs.get(id);
        if (!spec)
            return null;
        let first = 0;
        for (const s of spec.rod.strands) {
            const last = first + s.length - 1;
            if (node === first || node === last) {
                const other = node === first ? last : first, a = (spec.rod.attach ?? []).find(h => h.node === other && (h.hold === 'solder' || h.hold === 'crimp'));
                return a?.body ?? null;
            }
            first += s.length;
        }
        return null;
    };
    const show = () => {
        const list = [];
        for (const c of connectors()) {
            const mine = held?.pin ? held.pin.particles === c.particles && held.pin.node === c.node : held?.body ? strandBody(c.particles, c.node) === held.body : false;
            if (!mine)
                continue;
            const p = positionOf(c.particles, c.node);
            if (p)
                list.push({ id: `pin:${c.particles}:${c.node}`, at: p.map(v => v * 1000), state: c.state });
            const s = c.state === 'aligned' && c.socket ? socketAt(c.particles, c.socket) : null;
            if (s)
                list.push({ id: `socket:${c.socket}`, at: s, state: 'aligned' });
        }
        marks(list);
    };
    const unsubscribe = session.subscribe?.(() => { if (held)
        show(); });
    const seatAligned = which => {
        for (const c of connectors())
            if (c.state === 'aligned' && c.socket && which(c))
                session.command('seat', { particles: c.particles, node: c.node, socket: c.socket });
    };
    return {
        /** The rod ends a press may take, where they are (mm): what SceneView.pressAt offers as pins. */
        pins() {
            return connectors().map(c => ({ id: `pin:${c.particles}:${c.node}`, point: positionOf(c.particles, c.node)?.map(v => v * 1000), connector: c })).filter(p => p.point);
        },
        hover: hit => hit?.pin ? hit.id : drag.hover(hit),
        miss: () => drag.miss(),
        grab(hit) {
            if (!session.latest || !session.layout) {
                notReady?.();
                return false;
            }
            if (hit.pin) {
                const c = hit.pin.connector, index = c.state === 'seated' ? c.inner + (c.inner > c.node ? 2 : -2) : c.node, at = positionOf(c.particles, index);
                if (!at)
                    return false;
                if (!session.running)
                    start?.();
                session.grabbed = hit.id;
                session.command('grab', { particles: c.particles, index, target: at, stiffness: 1000, max_force: 10 });
                held = { pin: c, kind: 'grab' };
                show();
                return true;
            }
            const b = bodyOf(hit.id), spec = b && bodySpecs.get(b.id);
            if (spec?.type === 'kinematic' && !spec.motion) {
                const L = session.layout.bodies.find(x => x.id === b.id), f = session.latest.frame, origin = L ? [f[L.at], f[L.at + 1], f[L.at + 2]] : spec.at;
                const point = hit.point.map(v => v / 1000);
                held = { body: b.id, kind: 'move', offset: origin.map((v, i) => v - point[i]) };
                session.grabbed = b.id;
                show();
                return true;
            }
            if (!drag.grab(hit))
                return false;
            held = { body: b?.id ?? null, kind: 'grab' };
            show();
            return true;
        },
        move(target) {
            if (held?.kind === 'move') {
                pending = target.map((v, i) => v / 1000 + held.offset[i]);
                if (!timer)
                    timer = setTimeout(() => { timer = null; if (pending && held?.kind === 'move')
                        session.command('move', { body: held.body, to: pending }); pending = null; }, 33);
                return;
            }
            drag.move(target);
        },
        release() {
            const h = held;
            held = null;
            marks([]);
            if (!h)
                return;
            if (h.kind === 'move') {
                clearTimeout(timer);
                timer = null;
                if (pending)
                    session.command('move', { body: h.body, to: pending });
                pending = null;
                session.grabbed = null;
            }
            else
                drag.release();
            seatAligned(c => h.pin ? c.particles === h.pin.particles && c.node === h.pin.node : !!h.body && strandBody(c.particles, c.node) === h.body);
        },
        /** A second finger: what one finger held is let go where it is, and nothing is seated. */
        cancel() {
            const h = held;
            held = null;
            marks([]);
            clearTimeout(timer);
            timer = null;
            pending = null;
            if (h?.kind === 'grab')
                drag.release();
            session.grabbed = null;
        },
        dispose() { unsubscribe?.(); }
    };
}
