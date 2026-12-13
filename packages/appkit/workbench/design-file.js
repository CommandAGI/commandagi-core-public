/**
 * A design in the shell (docs/formats.md § a 3D document's units): a `.3d.tsx` (`.3d.py`, `.3d.rs`) that places units
 * and may hold a scene. Its code runs in the page's sandbox (dist-apps/code/documents.js `runDesign`) and reads as a
 * design (domain/world/designs.js readDesign), with its address as its id, as a world is read. An edit of its units or
 * its scene is written back into the code as the smallest change (`writeDesign`); the 3D app writes the rest.
 */
import { codeDocuments } from './apps.js';
import { readDesign, placementsOf } from '../../domain/world/designs.js';
const decode = b => typeof b === 'string' ? b : new TextDecoder().decode(b);
/**
 * Run the design's code at `addr` (`path` names its language) → { run, design, features } (the number of features its
 * document makes), or null when the file is empty. Throws the run's error, or the reader's refusal. `read(path)` gives
 * the bytes of a file it imports (a path in the frame of `path`), or null; with none, an import is refused by name.
 */
export async function openDesign(path, bytes, addr, read = null) {
    const importText = read ? async (p) => { const b = await read(p).catch(() => null); return b == null ? null : decode(b); } : undefined;
    const m = await codeDocuments(), run = await m.runDesign(String(path), decode(bytes), undefined, importText);
    if (!run)
        return null;
    return { run, design: { ...readDesign(run.graph, addr), id: addr }, features: m.designFeatures(run.graph) };
}
/** The design's code with `next` (a read design, edited) written over what `run` declared → its text. Throws the refusal, `refusal: true`. */
export async function designText(run, next) {
    const w = (await codeDocuments()).writeDesign(run, { placements: placementsOf(next), ...(next.scene !== undefined ? { scene: next.scene } : {}) });
    if (w.kind !== 'ok')
        throw Object.assign(Error(w.reason), { refusal: true });
    return w.text;
}
