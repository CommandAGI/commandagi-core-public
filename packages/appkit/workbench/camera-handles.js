/**
 * A world's cameras moved and aimed by pointer in a 3D view (docs/realtime-agents.md § robots, a camera moved by
 * pointer): the view draws each camera's mark (domain/world/scene-cameras.js), and this makes those marks handles of
 * its SceneView (scene.js setHandles). A press on a camera's frustum moves the camera; a press on its aim cross turns
 * and tips it. Ctrl (Cmd) moves the camera up and down, Alt snaps in fine steps, and Shift keeps the press for the
 * view's own pan, as it does in force drag. While the pointer moves, `preview(uid, patch)` redraws the mark where the
 * drag puts it; on release `commit(uid, patch)` writes the unit's fields into the world's code (world.tsx), and each
 * view does that through its own code session. Nothing is written when the drag changed nothing or was cancelled.
 *
 *   cameraHandles({ scene, cameras() → [{ unit, channel, camera }] (unitCameras), preview, commit }) → the handler
 */
import { cameraMarkOf, cameraDragPlane, cameraDrag } from '../../domain/world/scene-cameras.js';

export function cameraHandles({ scene, cameras, preview, commit }) {
    let drag = null;
    const cameraOf = uid => cameras().find(c => c.unit.uid === uid) ?? null;
    return {
        takes: id => { const m = cameraMarkOf(id); return !!m && !!cameraOf(m.uid); },
        grab(hit, e) {
            const m = cameraMarkOf(hit.id), c = m && cameraOf(m.uid);
            if (!c)
                return false;
            const vertical = m.part === 'view' && (e.ctrlKey || e.metaKey), plane = cameraDragPlane(m.part, c.camera, scene.eyePoint(), { vertical });
            drag = { c, part: m.part, vertical, plane, start: scene.rayPlane(e, plane.point, plane.normal) ?? hit.point, patch: null };
            return true;
        },
        move(e) {
            if (!drag)
                return;
            const target = scene.rayPlane(e, drag.plane.point, drag.plane.normal);
            if (!target)
                return;
            const patch = cameraDrag({ unit: drag.c.unit, channel: drag.c.channel, part: drag.part, start: drag.start, target, vertical: drag.vertical, fine: e.altKey });
            if (JSON.stringify(patch) === JSON.stringify(drag.patch))
                return;
            drag.patch = patch;
            preview(drag.c.unit.uid, patch);
        },
        release(_e, cancelled) {
            const d = drag;
            drag = null;
            if (!d)
                return;
            if (cancelled || !d.patch)
                return void preview(d.c.unit.uid, null);
            commit(d.c.unit.uid, d.patch);
        },
    };
}
/** The units with one unit's fields patched (a drag's preview): `patch` null leaves them as they are. */
export const patchedUnits = (units, uid, patch) => patch ? units.map(u => u.uid === uid ? { ...u, ...patch } : u) : units;
