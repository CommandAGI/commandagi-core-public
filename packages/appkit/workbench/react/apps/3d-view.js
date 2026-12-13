/**
 * The 3D app's first view of a 3D document in code: its meshes in the shell's own view (scene.js `SceneView`: orbit,
 * pan, zoom), drawn before the editor's code has arrived. A cold link to a shipped design waited for the whole editor
 * (3.4 MB on the line: its toolbars, sketcher, feature tree, physics and modes) before it drew anything; this view needs
 * only the mesh pipeline (3d-meshes.js), and the editor is fetched once it has drawn (3d.jsx). It reads and writes
 * nothing but the file and what the file names; it is read-only, and it gives way to the editor when the editor is ready.
 *
 * What it draws is what the editor's store rebuilds: a model that ships draws its kept build (kept-builds.js), its
 * meshes kernel-free, and its solids from the 3D service the editor would use. A document it cannot draw (an empty
 * file, a failed rebuild) is the editor's to show: the view says so (`onDone(false)`) and the editor is shown at once.
 */
import { createElement as h, useEffect, useRef, useState } from 'react';
import { SceneView } from '../../scene.js';
import { staged } from '../../picture.js';
import { declared, rebuilt } from './3d-meshes.js';

/** A shell token (`bg-1`) as RGB 0..1, in the page's theme (style.css: H S% L%). */
function tokenRGB(name) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
    const [H, S, L] = (v.match(/-?[\d.]+/g) ?? ['0', '0', '50']).map(Number), s = S / 100, l = L / 100;
    const k = n => (n + H / 30) % 12, a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map(n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}

/**
 * The meshes of the document `file` ({ name, address, bytes }), read beside it by `readSibling(rel)`: what the 3D app's
 * picture of it draws (3d-preview.js), standing on the floor. `early(meshes)`: each build before the last (the document's
 * own bodies before the files it places are read).
 */
export async function firstMeshes(file, readSibling, early, signal) {
    const text = new TextDecoder().decode(file.bytes);
    if (!text.trim())
        return [];
    const ctx = { read: async ref => { const b = await readSibling(ref); return b ? { bytes: new Uint8Array(b) } : null; } };
    const doc = await declared(file, text, ctx);
    signal?.throwIfAborted();
    const { meshes } = await rebuilt(doc, file, ctx, { ...(early ? { early: ({ meshes }) => early(staged(meshes)) } : {}), signal });
    return staged(meshes);
}

/**
 * The view: `file` drawn in a canvas that fills its parent, hidden until its meshes are on it. `onDone(drawn)` is called once: true when its meshes are on
 * screen, false when it has none to draw.
 */
export function FirstView({ file, readSibling, onDone }) {
    const canvasRef = useRef(null), done = useRef(onDone), [drawn, setDrawn] = useState(false);
    done.current = onDone;
    useEffect(() => {
        // Aborted when the view goes (the editor took its place): the build it started stops, and nothing holds its meshes.
        let alive = true, view = null;
        const asked = new AbortController();
        const finish = drawn => { if (alive) done.current?.(drawn); };
        try {
            view = new SceneView(canvasRef.current, { quality: 'realistic', backdrop: 'studio', caption: false });
            const back = tokenRGB('bg-0'), ink = tokenRGB('text-3');
            view.setTone({ back, floor: back.map((b, i) => b + (ink[i] - b) * .22) });
            Object.assign(view.state, { yaw: -1.0, pitch: .38 });
        }
        catch {
            finish(false);
            return () => { alive = false; };
        }
        // Each build is drawn as it lands, the camera fitted to it until the person takes the camera (a press on the view).
        let shown = false, held = false;
        canvasRef.current.addEventListener('pointerdown', () => { held = true; }, { once: true });
        const show = meshes => {
            if (!alive || !meshes.length)
                return;
            view.setMeshes(meshes, held ? {} : { fit: { fill: .78 } });
            if (shown)
                return;
            shown = true;
            // The pixels are on the canvas after the frame that draws them.
            requestAnimationFrame(() => { if (alive) setDrawn(true); finish(true); });
        };
        firstMeshes(file, readSibling, show, asked.signal).then(meshes => {
            if (!meshes.length && !shown)
                return finish(false);
            show(meshes);
        }, e => {
            if (asked.signal.aborted)
                return;
            console.info(`3d: the first view of ${file.name} is the editor's: ${e?.message ?? e}`); // i18n-ignore: a console line, never shown to a person
            if (!shown)
                finish(false);
        });
        return () => { alive = false; asked.abort(); view?.dispose(); view = null; };
    }, [file, readSibling]);
    return h('canvas', { ref: canvasRef, style: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', touchAction: 'none', visibility: drawn ? 'visible' : 'hidden' } });
}
