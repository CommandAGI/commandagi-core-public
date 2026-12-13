/** Read-only 3D geometry (.glb .stl .obj) in the shared SceneView: orbit, fit, reset view, realistic/fast shading. */
import { h, button, tool, notice } from '../dom.js';
import { parseSTL, parseOBJ, parseGLB } from '../../../domain/world/geometry.js';
import { SceneView } from '../scene.js';
import { fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
function meshesOf(file) {
    const n = file.name.toLowerCase();
    if (n.endsWith('.stl'))
        return [parseSTL(file.bytes)];
    if (n.endsWith('.obj'))
        return [parseOBJ(new TextDecoder().decode(file.bytes))];
    if (n.endsWith('.glb'))
        try {
            return parseGLB(file.bytes);
        }
        catch (e) {
            // The plain viewer reads only uncompressed, static meshes. The 3D apps decode Draco and meshopt (three's
            // loaders; the host serves /draco/), and "open with" offers them.
            throw /unsupported compression/.test(e.message) ? Error(l10n('workbench.ui.message-open-it-with-3d-design', '{message}: open it with 3D design or 3D studio (the editor menu ▾ above)', { message: e.message })) : e;
        }
    throw Error(l10n('workbench.ui.external-gltf-companions-are-not-supported', 'External .gltf companions are not supported yet; export a self-contained .glb'));
}
/**
 * A `.gltf` with one buffer (a data URI, or a file named relative to it, which `read` gives) as the GLB it is
 * equivalent to, so the one GLB reader reads it.
 */
async function glbOfGltf(bytes, read) {
    const doc = JSON.parse(new TextDecoder().decode(bytes));
    if ((doc.buffers?.length ?? 0) !== 1)
        throw Error(l10n('workbench.ui.a-gltf-preview-reads-one-buffer', 'A .gltf preview reads exactly one buffer'));
    const uri = doc.buffers[0].uri ?? '', data = uri.startsWith('data:') ? await (await fetch(uri)).arrayBuffer() : (await read(decodeURIComponent(uri)))?.bytes;
    if (!data)
        throw Error(l10n('workbench.ui.the-buffer-uri-is-missing', 'The buffer {uri} is missing', { uri }));
    doc.buffers = [{ byteLength: data.byteLength }];
    const pad = (b, fill) => { const out = new Uint8Array(Math.ceil(b.byteLength / 4) * 4).fill(fill); out.set(new Uint8Array(b)); return out; };
    const json = pad(new TextEncoder().encode(JSON.stringify(doc)).buffer, 0x20), bin = pad(data, 0), out = new Uint8Array(12 + 8 + json.length + 8 + bin.length), v = new DataView(out.buffer);
    v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true);
    v.setUint32(12, json.length, true); v.setUint32(16, 0x4e4f534a, true); out.set(json, 20);
    v.setUint32(20 + json.length, bin.length, true); v.setUint32(24 + json.length, 0x004e4942, true); out.set(bin, 28 + json.length);
    return out.buffer;
}
export default {
    id: 'model', name: '3d viewer', extensions: ['.glb', '.stl', '.obj', '.gltf'], defaults: true, capabilities: { edit: false },
    /** The model standing on the shared view's floor (shoot's `stand`), from its canonical angle, fitted. */
    async preview(file, ctx) {
        const glb = /\.gltf$/i.test(file.name) ? await glbOfGltf(file.bytes, ctx.read) : null;
        return ctx.shoot(glb ? parseGLB(glb) : meshesOf(file), { stand: true });
    },
    mount(container, file, ctx) {
        const meshes = meshesOf(file);
        const triangles = meshes.reduce((a, m) => a + m.positions.length / 9, 0); // flat, unindexed triangles
        const canvas = h('canvas', { class: 'scene', 'aria-label': l10n('workbench.ui.name-3d-view', '{name} 3d view', { name: file.name }) });
        const wrap = h('div', { class: 'ev-scene' }, canvas);
        const scene = new SceneView(canvas, { state: ctx.state, onState: ctx.onState });
        scene.setMeshes(meshes, { fit: !ctx.state });
        const quality = button(scene.quality, () => { scene.setQuality(scene.quality === 'fast' ? 'realistic' : 'fast'); quality.textContent = scene.quality; quality.setAttribute('aria-pressed', String(scene.quality === 'realistic')); }, { 'aria-pressed': String(scene.quality === 'realistic'), title: l10n('workbench.ui.toggle-realistic-fast-shading', 'Toggle realistic / fast shading') });
        container.append(fileBar(file, ctx, tool('fit', l10n('workbench.ui.fit', 'Fit'), () => scene.fit(), { title: l10n('workbench.ui.fit-the-model-in-view', 'Fit the model in view') }), tool('undo', l10n('workbench.ui.reset-view', 'Reset view'), () => { Object.assign(scene.state, { yaw: -1.3, pitch: .3 }); scene.fit(); }, { title: l10n('workbench.ui.default-angle-fitted', 'Default angle, fitted') }), quality, h('span', { class: 'ed-ro' }, l10n('workbench.ui.meshes-triangles', '{meshes, plural, one {# mesh} other {# meshes}} · {triangles} triangles', { meshes: meshes.length, triangles: Math.round(triangles).toLocaleString() }))), wrap, h('div', { class: 'ev-foot' }, notice(l10n('workbench.ui.read-only-geometry-millimetres-orbit-drag', 'Read-only geometry · millimetres · orbit: drag · pan: shift-drag or two fingers · zoom: scroll or pinch'))));
        return () => scene.dispose();
    }
};
