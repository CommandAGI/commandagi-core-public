/**
 * What the previews draw with (docs/suggestions.md § previews): a surface of the tile's size, the theme's colours, a
 * box fit, a bounded image decode, a cell grid, a waveform, a vector drawing fitted as SVG and a model staged for the 3D
 * view. Each editor's `preview` draws its own documents with these; nothing here knows a file kind. The
 * bundled editors' previews (dist-apps/previews/*.js) import this file too.
 *
 * A picture is deterministic: the same bytes, size and theme give the same pixels. So nothing here reads the page's
 * styles, the clock or the device's pixel ratio.
 */

/** The shell's tokens (style.css `:root` and `[data-theme=light]`) as colours a canvas or an SVG file can use. */
const TOKENS = {
    dark: { bg: 'hsl(0 0% 2%)', surface: 'hsl(0 0% 6%)', line: 'hsl(0 0% 16%)', faint: 'hsl(0 0% 10%)', text: 'hsl(0 0% 93%)', muted: 'hsl(0 0% 66%)', dim: 'hsl(0 0% 42%)', accent: 'hsl(45 86% 69%)' },
    light: { bg: 'hsl(240 5% 97%)', surface: 'hsl(0 0% 100%)', line: 'hsl(240 5% 84%)', faint: 'hsl(240 5% 90%)', text: 'hsl(240 6% 10%)', muted: 'hsl(240 5% 26%)', dim: 'hsl(240 4% 46%)', accent: 'hsl(42 89% 40%)' },
};
/**
 * The hues of the old editors' parts (a track, a tool), per theme, as HSL components: the one table. The apps'
 * stylesheet makes them `--hue-<name>` (scripts/workbench/app-styles.mjs), and a picture draws with them here.
 */
export const HUES = {
    dark: { red: '0 78% 68%', orange: '28 85% 62%', green: '140 45% 58%', teal: '178 50% 52%', blue: '214 80% 68%', violet: '262 70% 74%', pink: '326 70% 70%' },
    light: { red: '0 66% 46%', orange: '24 80% 42%', green: '145 55% 32%', teal: '180 70% 30%', blue: '216 70% 46%', violet: '262 52% 52%', pink: '326 60% 46%' },
};
/**
 * Series are told apart by texture, not by colour (docs/regions.md § charts): series 0 is the accent, solid; series k
 * is ink with the dash DASHES[k % 8]. The chart view (editors/charts.js) and every picture use this one list.
 */
export const DASHES = [null, '6 3', '2 3', '8 3 2 3', '1 3', '10 4', '4 2 1 2', '12 3'];
export const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';
// i18n-ignore: a font stack, not words
export const MONO = '"JetBrains Mono", "SF Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace';

/** The colours of `theme` ('dark' | 'light'); paper and ink are a printed page's, the same in both themes. */
export function palette(theme = 'dark') {
    const t = TOKENS[theme] ? theme : 'dark';
    return { ...TOKENS[t], paper: '#ffffff', ink: '#111111', hues: HUES[t], theme: t };
}

/** Pixels per CSS pixel of every picture: twice the tile, so a tile is sharp on a dense screen. */
export const DENSITY = 2;

/**
 * A canvas of `width` × `height` CSS pixels (DENSITY times as many device pixels) and its 2D context, scaled so that
 * drawing is in CSS pixels. An OffscreenCanvas where the page has one.
 */
export function surface(width, height) {
    const w = Math.max(1, Math.round(width)), hgt = Math.max(1, Math.round(height));
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w * DENSITY, hgt * DENSITY) : Object.assign(document.createElement('canvas'), { width: w * DENSITY, height: hgt * DENSITY });
    const g = canvas.getContext('2d');
    g.scale(DENSITY, DENSITY);
    return { canvas, g, width: w, height: hgt };
}

const n2 = v => +(+v).toFixed(2);
/** The size, weight and family of a canvas font (`600 11px Inter, …`). */
function fontOf(font) {
    const m = /^\s*(?:(\d{3}|bold)\s+)?(\d+(?:\.\d+)?)px\s+(.+)$/.exec(String(font ?? ''));
    return m ? { weight: m[1] ?? null, size: Number(m[2]), family: m[3] } : { weight: null, size: 10, family: 'sans-serif' };
}
/**
 * A surface like `surface`, with no canvas: its 2D context records what the drawing functions here use (fillRect,
 * paths of lines, setLineDash, fillText, measureText) as SVG markup, so the Drive draws the same picture in a worker, where there
 * is no canvas (api worker plain-pictures). `svg()` is the picture. Text is measured from the font size (a mono
 * glyph is 0.6 em, a sans one about 0.55 em): the viewer's browser lays the words out in the real font.
 */
export function svgSurface(width, height) {
    const w = Math.max(1, Math.round(width)), hgt = Math.max(1, Math.round(height)), parts = [];
    let path = [];
    const g = {
        fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineJoin: 'miter', font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', imageSmoothingQuality: 'low', dash: [],
        scale() { },
        setLineDash(d) { g.dash = [...d]; },
        fillRect(x, y, rw, rh) { parts.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(rw)}" height="${n2(rh)}" fill="${xml(g.fillStyle)}"/>`); },
        beginPath() { path = []; },
        moveTo(x, y) { path.push(`M${n2(x)} ${n2(y)}`); },
        lineTo(x, y) { path.push(`L${n2(x)} ${n2(y)}`); },
        stroke() {
            if (path.length)
                parts.push(`<path d="${path.join('')}" fill="none" stroke="${xml(g.strokeStyle)}" stroke-width="${n2(g.lineWidth)}" stroke-linejoin="${xml(g.lineJoin)}"${g.dash.length ? ` stroke-dasharray="${g.dash.map(n2).join(' ')}"` : ''}/>`);
        },
        measureText(text) { const f = fontOf(g.font); return { width: String(text ?? '').length * f.size * (/mono/i.test(f.family) ? .6 : .55) }; },
        fillText(text, x, y) {
            const f = fontOf(g.font), anchor = { center: 'middle', right: 'end', end: 'end' }[g.textAlign] ?? 'start';
            const baseline = { middle: 'central', top: 'hanging', hanging: 'hanging' }[g.textBaseline];
            parts.push(`<text x="${n2(x)}" y="${n2(y)}" font-family="${xml(f.family)}" font-size="${f.size}"${f.weight ? ` font-weight="${f.weight}"` : ''} fill="${xml(g.fillStyle)}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${baseline ? ` dominant-baseline="${baseline}"` : ''}>${xml(text)}</text>`);
        },
    };
    return { g, width: w, height: hgt, svg: () => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">${parts.join('')}</svg>` };
}

/** The rectangle a `sw` × `sh` picture takes in a `dw` × `dh` box, with `pad` around it. `cover` fills and crops. */
export function fit(sw, sh, dw, dh, { mode = 'contain', pad = 0 } = {}) {
    const bw = Math.max(1, dw - 2 * pad), bh = Math.max(1, dh - 2 * pad);
    const k = mode === 'cover' ? Math.max(bw / sw, bh / sh) : Math.min(bw / sw, bh / sh);
    const w = sw * k, h = sh * k;
    return { x: (dw - w) / 2, y: (dh - h) / 2, w, h, scale: k };
}

/**
 * An image file decoded no larger than the tile needs (`width` × `height` CSS pixels at DENSITY): an ImageBitmap.
 * The browser decodes the original once, and that decode is closed as soon as the small copy exists.
 */
export async function decodeImage(bytes, type, { width, height }) {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: type ?? '' });
    if (/svg/.test(blob.type))
        return await svgBitmap(blob, { width, height });
    const full = await createImageBitmap(blob);
    const r = fit(full.width, full.height, width * DENSITY, height * DENSITY);
    if (r.scale >= 1)
        return full;
    try {
        return await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(r.w)), resizeHeight: Math.max(1, Math.round(r.h)), resizeQuality: 'high' });
    }
    finally {
        full.close();
    }
}
/**
 * An SVG drawn as vectors at the size it takes in the box (an <img> decodes it: its scripts never run, it loads
 * nothing). Its shape is its width and height, else its viewBox: an <img> of an SVG with only a viewBox has no size.
 */
async function svgBitmap(blob, { width, height }) {
    const head = (await blob.slice(0, 4096).text()).replace(/<!--[\s\S]*?-->/g, '');
    const tag = /<svg\b[^>]*>/i.exec(head)?.[0] ?? '', attr = name => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];
    const box = (attr('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const px = v => /^\s*[\d.]+\s*(px)?\s*$/.test(v ?? '') ? parseFloat(v) : NaN;
    let sw = px(attr('width')), sh = px(attr('height'));
    if (!(sw > 0 && sh > 0) && box.length === 4 && box[2] > 0 && box[3] > 0)
        [sw, sh] = [box[2], box[3]];
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!(sw > 0 && sh > 0))
            [sw, sh] = [img.naturalWidth || width, img.naturalHeight || height];
        const r = fit(sw, sh, width * DENSITY, height * DENSITY), w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
        const c = new OffscreenCanvas(w, h);
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        return c.transferToImageBitmap();
    }
    finally {
        URL.revokeObjectURL(url);
    }
}

/** Draw `source` (an image, a bitmap, a canvas, a video frame) fit into the whole surface on its background. */
export function drawFitted(s, source, sw, sh, { background, mode = 'contain', pad = 0 } = {}) {
    if (background) {
        s.g.fillStyle = background;
        s.g.fillRect(0, 0, s.width, s.height);
    }
    const r = fit(sw, sh, s.width, s.height, { mode, pad });
    s.g.imageSmoothingQuality = 'high';
    s.g.drawImage(source, r.x, r.y, r.w, r.h);
    return r;
}

/** `text` cut to fit `max` CSS pixels in the context's font, with an ellipsis. */
export function clip(g, text, max) {
    const s = String(text ?? '');
    if (g.measureText(s).width <= max)
        return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (g.measureText(s.slice(0, mid) + '…').width <= max)
            lo = mid;
        else
            hi = mid - 1;
    }
    return lo ? s.slice(0, lo) + '…' : '';
}

/** The spreadsheet name of column `c` (0 → A, 26 → AA). */
export const columnLetter = c => { let s = '', n = c + 1; while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
} return s; };

/**
 * The first cells of a table as a sheet shows them: column letters, row numbers and the cells, as many as fit.
 * `rows`: [[cell]], a cell `{ text, bold?, align?: 'left' | 'right' | 'center' }` or a plain value (numbers align
 * right). `widths`: CSS pixels per column (default: from the first rows' text). `header`: the first row is a header.
 */
export function drawGrid(s, rows, { colors, widths = null, header = false, frozenRows = 0, font = 11, title = null } = {}) {
    const { g, width, height } = s, c = colors;
    g.fillStyle = c.surface;
    g.fillRect(0, 0, width, height);
    const rowH = Math.round(font * 1.9), gutter = Math.round(font * 2.6), top = title ? rowH : 0;
    if (title) {
        g.fillStyle = c.bg;
        g.fillRect(0, 0, width, rowH);
        g.font = `600 ${font}px ${SANS}`;
        g.fillStyle = c.muted;
        g.textBaseline = 'middle';
        g.fillText(clip(g, title, width - 12), 6, rowH / 2);
    }
    const cellOf = v => v && typeof v === 'object' ? v : { text: v === null || v === undefined ? '' : String(v), align: typeof v === 'number' ? 'right' : 'left' };
    const cells = rows.map(r => r.map(cellOf));
    const cols = Math.max(1, ...cells.map(r => r.length));
    g.font = `${font}px ${SANS}`;
    const auto = Array.from({ length: cols }, (_, i) => Math.min(160, Math.max(44, ...cells.slice(0, 30).map(r => g.measureText(r[i]?.text ?? '').width + 12))));
    const w = Array.from({ length: cols }, (_, i) => widths?.[i] ?? auto[i]);
    // The header strip: column letters, then a row number per row.
    g.fillStyle = c.bg;
    g.fillRect(0, top, width, rowH);
    g.fillRect(0, top, gutter, height - top);
    g.strokeStyle = c.line;
    g.lineWidth = 0.5;
    g.textBaseline = 'middle';
    let x = gutter;
    for (let i = 0; i < cols && x < width; i++) {
        g.fillStyle = c.dim;
        g.font = `${font - 1}px ${SANS}`;
        g.textAlign = 'center';
        g.fillText(columnLetter(i), x + w[i] / 2, top + rowH / 2);
        x += w[i];
        g.beginPath();
        g.moveTo(x + .25, top);
        g.lineTo(x + .25, height);
        g.stroke();
    }
    for (let r = 0, y = top + rowH; y < height; r++, y += rowH) {
        g.beginPath();
        g.moveTo(0, y + .25);
        g.lineTo(width, y + .25);
        g.stroke();
        g.fillStyle = c.dim;
        g.font = `${font - 1}px ${SANS}`;
        g.textAlign = 'center';
        g.fillText(String(r + 1), gutter / 2, y + rowH / 2);
        const row = cells[r];
        if (!row)
            continue;
        const head = (header && r === 0) || r < frozenRows;
        if (head) {
            g.fillStyle = c.faint;
            g.fillRect(gutter, y + .5, width - gutter, rowH - .5);
        }
        let cx = gutter;
        for (let i = 0; i < cols && cx < width; i++) {
            const cell = row[i];
            if (cell?.text) {
                g.font = `${cell.bold || head ? '600 ' : ''}${font}px ${SANS}`;
                g.fillStyle = c.text;
                const align = cell.align ?? 'left', t = clip(g, cell.text, w[i] - 8);
                g.textAlign = align;
                g.fillText(t, align === 'right' ? cx + w[i] - 4 : align === 'center' ? cx + w[i] / 2 : cx + 4, y + rowH / 2);
            }
            cx += w[i];
        }
    }
    g.beginPath();
    g.moveTo(gutter + .25, top);
    g.lineTo(gutter + .25, height);
    g.stroke();
    g.textAlign = 'left';
    return s;
}

/** The min and max of each of `columns` slices of `samples` (one channel, -1..1). */
export function peaksOf(samples, columns) {
    const out = new Float32Array(columns * 2), per = samples.length / columns;
    for (let c = 0; c < columns; c++) {
        let lo = 0, hi = 0;
        for (let i = Math.floor(c * per), end = Math.min(samples.length, Math.floor((c + 1) * per)); i < end; i++) {
            const v = samples[i];
            if (v < lo)
                lo = v;
            if (v > hi)
                hi = v;
        }
        out[c * 2] = lo;
        out[c * 2 + 1] = hi;
    }
    return out;
}
/**
 * A sound's waveform, one lane per channel: `channels` are Float32Arrays of -1..1. A silent stretch is a line, never
 * a gap the eye takes for the end of the file. `label`: a line under the lanes (the length).
 */
export function drawWaveform(s, channels, { colors, label = null } = {}) {
    const { g, width, height } = s, c = colors;
    g.fillStyle = c.bg;
    g.fillRect(0, 0, width, height);
    const foot = label ? 18 : 0, lanes = Math.max(1, channels.length), lane = (height - foot) / lanes, cols = Math.round(width * DENSITY);
    for (let ch = 0; ch < channels.length; ch++) {
        const p = peaksOf(channels[ch], cols), mid = lane * ch + lane / 2, amp = lane / 2 - 4;
        // The audio view's colours (editors/audio.js): the zero line, then the peaks.
        g.fillStyle = c.faint;
        g.fillRect(0, Math.round(mid), width, 1);
        g.fillStyle = c.muted;
        for (let i = 0; i < cols; i++) {
            const top = mid - p[i * 2 + 1] * amp, bottom = mid - p[i * 2] * amp;
            g.fillRect(i / DENSITY, top, 1 / DENSITY, Math.max(1 / DENSITY, bottom - top));
        }
        if (ch) {
            g.fillStyle = c.line;
            g.fillRect(0, lane * ch, width, .5);
        }
    }
    if (label) {
        g.font = `10px ${MONO}`;
        g.fillStyle = c.dim;
        g.textBaseline = 'middle';
        g.fillText(clip(g, label, width - 12), 6, height - foot / 2);
    }
    return s;
}

/**
 * Lines over a numeric x (charts.js `lines`' model: { series: [{ label, points: [[x, y]] }] }), with a faint grid and
 * no labels: at a tile's size the shape is what reads. Series 0 is the accent; each other is the muted ink with its
 * dash (DASHES), so a series is told apart without colour. `each`: every series on a scale of its own (values in
 * different units, a stream's channels), else one scale for all (a chart's one y axis).
 */
export function drawLines(s, series, { colors, pad = 10, each = false } = {}) {
    const { g, width, height } = s, c = colors;
    g.fillStyle = c.bg;
    g.fillRect(0, 0, width, height);
    const all = series.flatMap(x => x.points).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!all.length)
        return null;
    let x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0])), y0 = Math.min(...all.map(p => p[1])), y1 = Math.max(...all.map(p => p[1]));
    if (x0 === x1)
        [x0, x1] = [x0 - 1, x1 + 1];
    if (y0 === y1)
        [y0, y1] = [y0 - 1, y1 + 1];
    const px = v => pad + (v - x0) / (x1 - x0) * (width - 2 * pad), scale = (lo, hi) => v => height - pad - (v - lo) / (hi - lo) * (height - 2 * pad);
    const own = pts => { const ys = pts.filter(p => Number.isFinite(p[1])).map(p => p[1]), lo = Math.min(...ys), hi = Math.max(...ys); return lo === hi ? scale(lo - 1, hi + 1) : scale(lo, hi); };
    g.strokeStyle = c.faint;
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = pad + i * (height - 2 * pad) / 4;
        g.beginPath();
        g.moveTo(pad, y);
        g.lineTo(width - pad, y);
        g.stroke();
    }
    g.lineWidth = 1.6;
    g.lineJoin = 'round';
    series.forEach((x, i) => {
        const py = each ? own(x.points) : scale(y0, y1);
        const k = i % DASHES.length;
        g.strokeStyle = k ? c.muted : c.accent;
        g.setLineDash(k ? DASHES[k].split(' ').map(Number) : []);
        g.beginPath();
        let open = false;
        for (const [a, b] of x.points) {
            if (!Number.isFinite(a) || !Number.isFinite(b)) {
                open = false;
                continue;
            }
            if (open)
                g.lineTo(px(a), py(b));
            else
                g.moveTo(px(a), py(b));
            open = true;
        }
        g.stroke();
    });
    g.setLineDash([]);
    return s;
}

/** XML-escaped text for SVG markup. */
export const xml = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);

/**
 * A page of HTML as SVG markup (a picture): `html` (with its own `<style>`) laid out `pageWidth` CSS pixels wide in a
 * <foreignObject>, scaled to the tile. `crop: 'top'` shows the top of the page across the tile's width (a long page
 * reads as a page); else the whole `pageHeight` fits. `pad`: the backdrop around the sheet (the theme's colour; the
 * paper stays the paper's). The markup carries everything it shows (an image is a data: URL): an <img> of it loads
 * nothing.
 */
export function htmlPage(html, { width, height, pageWidth, pageHeight, background = '#ffffff', crop = 'top', backdrop = null, pad = 0 }) {
    const k = crop === 'top' ? (width - 2 * pad) / pageWidth : Math.min((width - 2 * pad) / pageWidth, (height - 2 * pad) / pageHeight);
    const w = pageWidth * k, h = crop === 'top' ? height - pad : pageHeight * k, x = (width - w) / 2, y = crop === 'top' ? pad : (height - h) / 2;
    const shown = crop === 'top' ? (height - pad) / k : pageHeight;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
        + (backdrop ? `<rect width="100%" height="100%" fill="${xml(backdrop)}"/>` : '')
        + `<g transform="translate(${x} ${y}) scale(${k})"><rect width="${pageWidth}" height="${shown}" fill="${xml(background)}"/>`
        + `<foreignObject width="${pageWidth}" height="${shown}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${pageWidth}px;height:${shown}px;overflow:hidden">${html}</div></foreignObject></g></svg>`;
}

const sheets = new Map();
/**
 * The rules of the stylesheet at `url` whose every selector matches `test`, as CSS text: a view's own rules, so a
 * picture of the view lays it out as the view does. Read once per URL and test.
 */
export function sheetRules(url, test) {
    const key = `${url}\n${test.source}\n${test.flags}`;
    if (!sheets.has(key))
        sheets.set(key, fetch(url).then(r => r.text()).then(text => {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(text);
            return [...sheet.cssRules].filter(r => r.selectorText?.split(',').every(s => test.test(s.trim()))).map(r => r.cssText).join('\n');
        }).catch(e => { sheets.delete(key); throw e; }));
    return sheets.get(key);
}
/**
 * A view's markup as a page in the theme (a picture of what the view shows): `html` laid out `pageWidth` CSS pixels
 * wide with the view's `css`, on `background`, its top across the tile on `backdrop`. `vars` are the declarations of
 * the shell tokens the css names (`ctx.tokens(css)`): a picture is an image, so the page's CSS variables do not reach it.
 */
export function viewPage(html, { css = '', vars = '', width, height, pageWidth, background, backdrop = null, pad = 10, padding = '14px 18px', font = 12 }) {
    const style = `.pv-page{${vars};box-sizing:border-box;width:${pageWidth}px;min-height:100%;padding:${padding};background:${background};font:${font}px/1.5 ${SANS};overflow:hidden}\n.pv-page *{box-sizing:border-box}\n${css}`;
    return htmlPage(`<style>${style.replace(/</g, '\\3c ')}</style><div class="pv-page">${html}</div>`, { width, height, pageWidth, pageHeight: pageWidth * height / width, background, crop: 'top', backdrop, pad });
}

/**
 * A website's page as SVG markup (a site's front page in its tile): `html` parsed as a browser parses it, with its
 * scripts, links and metadata dropped, its stylesheets' text (`css`) inside it, and each `<img>` whose `src` `images`
 * maps to a data: URL drawn (any other is dropped: an <img> of the picture loads nothing). Its `html` and `body` rules
 * style the page's own box, since a picture has neither element. The page is laid out `pageWidth` CSS pixels wide, its
 * top across the tile, and written as XHTML: a <foreignObject> takes XML only.
 */
export function sitePage(html, { css = '', images = new Map(), width, height, pageWidth = 1280, background = '#ffffff' }) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, link, meta, title, base, iframe, object, embed, noscript, video, audio').forEach(n => n.remove());
    for (const img of doc.querySelectorAll('img')) {
        const url = images.get(img.getAttribute('src') ?? '');
        if (url)
            img.setAttribute('src', url);
        else
            img.remove();
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    const root = rules => [...rules].map(r => r.selectorText !== undefined ? `${r.selectorText.replace(/(^|[\s,>+~(])(html|body)(?![\w-])/g, '$1.pv-site')} { ${r.style.cssText} }`
        : r.cssRules ? `${r.cssText.slice(0, r.cssText.indexOf('{'))}{ ${root(r.cssRules)} }` : r.cssText).join('\n');
    const body = new XMLSerializer().serializeToString(doc.body).replace(/^<body\b/, '<div').replace(/<\/body>$/, '</div>');
    const markup = `<style>${xml(root(sheet.cssRules))}</style><div class="pv-site" style="width:${pageWidth}px;min-height:100%;background:${xml(background)}">${body}</div>`;
    return htmlPage(markup, { width, height, pageWidth, pageHeight: pageWidth * height / width, background, crop: 'top' });
}

/** Bytes as a data: URL (for an image inside SVG markup, which may load nothing else). */
export async function dataUrl(bytes, type) {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return `data:${type || blob.type};base64,${btoa(bin)}`;
}

/** The first `lines` non-empty lines of `text`, each at most `width` characters: a `{ text }` picture's words. */
export function firstLines(text, { lines = 12, width = 120 } = {}) {
    return String(text ?? '').split(/\r?\n/).map(l => l.replace(/\s+$/, '')).filter((l, i, all) => l || (i && all[i - 1])).slice(0, lines).map(l => l.length > width ? l.slice(0, width - 1) + '…' : l).join('\n').trim();
}

const num = v => Number.isFinite(v) ? +v.toFixed(4) : 0;
/**
 * SVG markup of `width` × `height`: `body` (markup in drawing units) fitted into the picture, centred, on `ground` (a
 * CSS colour: the tile's plate is `ctx.color('bg-1')`). `box` is the drawing's extent { x, y, w, h }; `margin` (a share
 * of its longer side) is added so a stroke on the edge is not cut.
 */
export function svgPicture({ width, height, box, body, ground, margin = .06 }) {
    const pad = Math.max(box.w, box.h, 1e-6) * margin, vb = [box.x - pad, box.y - pad, box.w + pad * 2, box.h + pad * 2].map(num).join(' ');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
        + `<rect width="${width}" height="${height}" fill="${ground}"/>`
        + `<svg x="0" y="0" width="${width}" height="${height}" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" overflow="hidden">${body}</svg></svg>`;
}
/**
 * A whole SVG document (a renderer's own output, with its viewBox) fitted into a picture, centred on `ground`, a 4%
 * margin round it. Null when it is not SVG or has no extent.
 */
export function svgDocumentPicture(markup, { width, height, ground, margin = .04 }) {
    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml'), root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.localName !== 'svg')
        return null;
    const vb = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
    const [x, y, w, h] = vb.length === 4 && vb.every(Number.isFinite) ? vb : [0, 0, parseFloat(root.getAttribute('width')), parseFloat(root.getAttribute('height'))];
    if (!(w > 0 && h > 0))
        return null;
    for (const [k, v] of Object.entries({ x, y, width: w, height: h, viewBox: `${x} ${y} ${w} ${h}`, preserveAspectRatio: 'xMidYMid meet' }))
        root.setAttribute(k, String(v));
    return svgPicture({ width, height, ground, margin, box: { x, y, w, h }, body: new XMLSerializer().serializeToString(root) });
}
// The shared 3D view stands at least 30 mm from what it looks at (scene.js `fit`): a model with a diagonal under
// this many millimetres would be a speck in its picture.
const SMALLEST = 60;
/**
 * One model's meshes as its picture shows them. A model smaller than the shared view frames is scaled up to the
 * smallest it frames (a picture shows a shape, not a size: a molecule is in ångströms, a mesh file may be in metres).
 * Then the model is moved along z so its lowest point is at z = 0: it stands on the view's floor wherever its file
 * puts its origin. `shoot` does this when a preview asks it to `stand` its meshes; without that it only raises what
 * reaches below the floor (a world's unit above it stays in the air).
 */
export function staged(meshes) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const m of meshes)
        for (let i = 0; i < m.positions.length; i++) {
            const a = i % 3, v = m.positions[i];
            if (v < lo[a])
                lo[a] = v;
            if (v > hi[a])
                hi[a] = v;
        }
    if (!lo.every(Number.isFinite))
        return meshes;
    const span = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), k = span > 0 && span < SMALLEST ? SMALLEST / span : 1, low = lo[2] * k;
    if (k === 1 && low === 0)
        return meshes;
    // A Float32Array, as the meshes come: a plain array of the same numbers is twice their bytes and on the page's heap
    // (Factory D's first view held 620 MB of them, and the page ran out of memory when the factory was played).
    return meshes.map(m => ({ ...m, positions: Float32Array.from(m.positions, (v, i) => i % 3 === 2 ? v * k - low : v * k) }));
}

/**
 * A hue (0–359) that is always the same for the same words: the colour of a profile's banner (a store's, a company's)
 * while its file names no picture (editors.css `.profile-banner` reads it as --ds-hue).
 */
export function hueOf(words) {
    let x = 0x811c9dc5;
    for (const c of String(words ?? '')) {
        x ^= c.codePointAt(0);
        x = Math.imul(x, 0x01000193) >>> 0;
    }
    return x % 360;
}

/** A banner that is a colour: `#1f6feb` or `#abc`. Anything else a file names as its banner is a ref to a picture. */
const BANNER_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** The colour a banner names, or null when it names a picture (or nothing). */
export const bannerColour = banner => (typeof banner === 'string' && BANNER_COLOUR.test(banner.trim()) ? banner.trim() : null);
/** The picture a banner names (a ref), or null when it names a colour (or nothing). */
export const bannerPicture = banner => (typeof banner === 'string' && banner.trim() && !bannerColour(banner) ? banner.trim() : null);
/** The media type of a picture a page can show as a banner, by its name; null for any other file. */
export const bannerType = path => (/\.svg$/i.test(path) ? 'image/svg+xml' : /\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : /\.webp$/i.test(path) ? 'image/webp' : /\.avif$/i.test(path) ? 'image/avif' : null);
/** The inline style of a banner: its colour, its picture (a URL the page made), or the hue its words give. */
export function bannerStyle({ words, colour = null, url = null }) {
    const picture = 'background: center / cover no-repeat url(' + JSON.stringify(url) + ')'; // i18n-ignore: CSS
    return url ? picture : colour ? `background: ${colour}` : `--ds-hue:${hueOf(words)}`;
}

