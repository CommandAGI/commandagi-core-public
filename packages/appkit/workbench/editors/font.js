/**
 * A font file (.ttf .otf .woff .woff2), set in itself: a line of sample text at a run of sizes, and its letters and
 * figures. The sample is the person's to type. Read-only: nothing here writes the file. The face is loaded from the
 * file's own bytes (FontFace) under a name of this view's own, and removed from the page when the view closes.
 */
import { h, notice } from '../dom.js';
import { fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { palette, surface } from '../picture.js';

const MIME = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const SIZES = [12, 16, 24, 36, 56, 80];
const GLYPHS = ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789 &?!@#%()[]{}'];
/** The picture's letters: capitals, small letters and figures, short enough to stay large in a tile. */
const SPECIMEN = ['ABCDEFGHIJ', 'abcdefghij', '0123456789'];
let faces = 0;
/** The face in `bytes`, added to the page's fonts under a new family name → { family, face }. Rejects when it is not a font. */
async function loadFace(bytes) {
    const family = `cagi-font-${++faces}`, face = new FontFace(family, bytes);
    await face.load();
    document.fonts.add(face);
    return { family, face };
}

export default {
    id: 'font', name: 'Font viewer', extensions: Object.keys(MIME), defaults: true, capabilities: { edit: false },
    async mount(container, file, ctx) {
        const sample = h('input', { class: 'fv-sample', value: ctx.state?.sample ?? l10n('workbench.ui.font-sample', 'The quick brown fox jumps over the lazy dog'), 'aria-label': l10n('workbench.ui.sample-text', 'Sample text') });
        const body = h('div', { class: 'fv' });
        container.append(fileBar(file, ctx, sample), body);
        let loaded = null;
        try {
            loaded = await loadFace(file.bytes);
        }
        catch {
            body.replaceChildren(notice(l10n('workbench.ui.this-browser-cannot-read-name-as-a-font', 'This browser cannot read {name} as a font.', { name: file.name }), 'warn'));
            return () => { };
        }
        const lines = SIZES.map(size => h('div', { class: 'fv-line', style: { fontFamily: loaded.family, fontSize: `${size}px` } }));
        const draw = () => lines.forEach(l => { l.textContent = sample.value; });
        sample.addEventListener('input', () => { draw(); ctx.onState?.({ ...(ctx.state ?? {}), sample: sample.value }); });
        body.replaceChildren(h('div', { class: 'fv-sizes' }, SIZES.map((size, i) => h('div', { class: 'fv-row' }, h('span', { class: 'fv-size' }, `${size}`), lines[i]))), h('div', { class: 'fv-glyphs', style: { fontFamily: loaded.family } }, GLYPHS.map(g => h('div', {}, g))));
        draw();
        return () => { document.fonts.delete(loaded.face); };
    },
    /**
     * A specimen of the face (docs/suggestions.md § previews): "Aa" large beside its letters and figures. Letters, not
     * words, so the picture reads the same in every language.
     */
    async preview(file, ctx) {
        const { family, face } = await loadFace(file.bytes);
        try {
            const s = surface(ctx.width, ctx.height), { g, width, height } = s, c = palette(ctx.theme);
            g.fillStyle = c.bg;
            g.fillRect(0, 0, width, height);
            g.fillStyle = c.text;
            g.textBaseline = 'alphabetic';
            const big = Math.round(height * 0.5);
            g.font = `${big}px "${family}"`;
            const aa = g.measureText('Aa').width;
            g.fillText('Aa', 16, height / 2 + big * 0.36);
            const x = Math.min(width * 0.55, 16 + aa + 18), room = width - x - 12;
            // As large as the widest line fits, at most a ninth of the tile's height.
            g.font = `100px "${family}"`;
            const line = Math.max(6, Math.min(Math.round(height / 9), Math.floor(100 * room / Math.max(...SPECIMEN.map(t => g.measureText(t).width)))));
            g.font = `${line}px "${family}"`;
            SPECIMEN.forEach((t, i) => g.fillText(t, x, height / 2 - line * 1.4 + i * line * 1.55 + line));
            g.fillStyle = c.line;
            g.fillRect(x - 10, height * 0.2, 1, height * 0.6);
            return s.canvas;
        }
        finally {
            document.fonts.delete(face);
        }
    },
};
