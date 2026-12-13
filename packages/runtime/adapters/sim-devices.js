/**
 * The definitions a simulation's robots and aircraft name (world/sim-robots.js, world/sim-flight.js): each one's
 * `device` is a ref, read against the world's own address (docs/addresses.md § refs), and the engine is given them
 * before it starts (it reads no files). `read(address)` → the definition that definition.tsx declares (a reader that
 * runs it, and may fetch). → { <ref as the scene writes it>: definition }. A ref that does not read stops the
 * simulation with the reason; nothing stands in for it.
 */
import { resolveRef } from '../../domain/world/addresses.js';
import { splitDeviceKey } from '../../domain/world/factory.js';
export async function sceneDevices(scene, { from, read }) {
    const out = {};
    // A robot of bodies already placed names its definition on its root body (sim-bodies.js `robot`).
    const placed = (scene.bodies ?? []).filter(b => b.robot?.device).map(b => ({ id: b.unit, device: b.robot.device }));
    for (const [kind, r] of [...(scene.robots ?? []).map(r => ['robot', r]), ...placed.map(r => ['robot', r]), ...(scene.aircraft ?? []).map(a => ['aircraft', a])]) {
        if (out[r.device])
            continue;
        // A unit run at its own values (`inputs`, factory.js deviceKey) reads its definition at them.
        const { ref, inputs } = splitDeviceKey(r.device);
        let at;
        try {
            at = resolveRef(from, ref);
        }
        catch (e) {
            throw Error(`${kind} ${r.id}: ${ref} does not read from ${from}: ${e.message}`);
        }
        const def = inputs ? await read(at, inputs) : await read(at);
        if (!def)
            throw Error(`${kind} ${r.id}: no device definition at ${at}`);
        out[r.device] = def;
    }
    return out;
}
/**
 * How each robot of a scene is drawn (sim-mesh.js robotLook): its definition's model, read by `readModel(definition)`
 * (→ the meshes parseGLB reads, or null), each node on the joint its machine binds it to (`models`: robotModel's, whose
 * `nodes` come from the definition's `links`). → { <ref>: look | null }. A machine with no link tree, or whose model
 * does not read, gets null and is drawn by its collision hulls.
 */
export async function robotLooks(devices, models, { readModel, forward, robotLook }) {
    const out = {};
    for (const [ref, def] of Object.entries(devices)) {
        const model = models[ref];
        if (!model?.nodes || !readModel) {
            out[ref] = null;
            continue;
        }
        const meshes = await Promise.resolve(readModel(def)).catch(() => null);
        out[ref] = meshes ? robotLook(model, meshes, { forward }) : null;
    }
    return out;
}
