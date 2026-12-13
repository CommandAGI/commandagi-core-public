/**
 * Circuit editor: old commandagi's EDA engine and editor (packages/applets/eda), bundled by scripts/workbench/bundle.mjs
 * as the `eda` app (apps.json) and mounted in the pane through the bundled-app host (bundled.js + react/host.jsx), like
 * every other React editor. This built-in is its shell. It claims the files by name, so resolution works (and a
 * `.sch.tsx` is not just TSX) whether or not the bundle is built. When the bundle is not built, it shows the source.
 *
 * It opens a circuit in code, a schematic `<name>.sch.tsx` (`.sch.jsx`, `.sch.py`, `.sch.rs`) or a board
 * `<name>.pcb.tsx` (`.pcb.jsx`) with the schematic it names (docs/formats.md). It reads and writes those files and the
 * libraries they name by relative path (`readSibling`/`writeSibling`, bundled.js siblingAccess). It imports KiCad
 * members (.kicad_sch/.kicad_pcb/.kicad_pro); their first save writes the circuit in code beside them. A board opens on
 * the board view, a schematic on the schematic view (apps.json `mode`).
 */
import { h, notice } from '../dom.js';
import { listApps } from '../apps.js';
import { mountBundledEditor, bundledPreview } from '../bundled.js';
import { flow, fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';

export { resolveRelative } from '../apps.js';

const CIRCUIT = codeFile('\\.(sch|pcb)', 'i');
const LIMIT = 2000000;

function sourceView(container, file, ctx, why) {
    const text = new TextDecoder().decode(file.bytes), body = flow();
    body.append(notice(why, 'warn'), h('pre', { class: 'source-code' }, text.slice(0, LIMIT)), text.length > LIMIT ? notice(l10n('workbench.ui.preview-truncated-download-retains-the-complete', 'Preview truncated; download retains the complete file.'), 'warn') : null);
    container.append(fileBar(file, ctx), body);
}

export default {
    id: 'eda', app: 'eda', settings: { app: 'eda' }, name: 'Circuit editor', extensions: ['.kicad_sch', '.kicad_pcb', '.kicad_pro'], defaults: true,
    match: path => CIRCUIT.test(String(path ?? '')), capabilities: { edit: true }, keepAlive: true, untitled: '.sch.tsx', icon: 'circuit',
    /** The sheet or the board, drawn by the bundled editor's own renderers (react/apps/eda-preview.js). */
    preview: (file, ctx) => bundledPreview('eda', file, ctx),
    async mount(container, file, ctx) {
        const bundled = (await listApps()).some(a => a.name === 'eda');
        if (!bundled)
            return void sourceView(container, file, ctx, l10n('workbench.ui.the-circuit-editor-is-not-bundled', 'The circuit editor is not bundled in this build (run pnpm workbench:bundle). This is the file as text.'));
        return mountBundledEditor('eda', container, file, ctx);
    }
};
