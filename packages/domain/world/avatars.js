/**
 * Generated avatars for an account, an agent or a person with no photo (docs/regions.md § avatars,
 * docs/seed-people.md). Pure: the same id always gives the same picture, as SVG text, with no DOM.
 *
 *   ditherAvatar(id, { fg, bg })        the workbench's: two colours, a mirrored field cut by an ordered (Bayer) dither
 *   shapesAvatar(id, palette, { … })    the org sites' team pages: a few flat shapes in the site's own colours
 *
 * Colours are SVG paint values as given (a CSS `var(--token)` works where the SVG is inline in the page).
 */

/** FNV-1a, 32 bits, over the id's UTF-16 code units. */
export function idHash(id) {
    let h = 0x811c9dc5;
    const s = String(id ?? '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

/** mulberry32: a small seeded generator of numbers in [0, 1). */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * The id's cells, `n` × `n` row by row (true: foreground), mirrored left to right. A few soft blobs make a field,
 * stretched to [0, 1] so it is never blank or full, then each cell is kept where the field is above its Bayer threshold (the matrix
 * shifted by the id).
 */
export function ditherCells(id, n = 12) {
    const r = random(idHash(id)), half = Math.ceil(n / 2), ox = Math.floor(r() * 4), oy = Math.floor(r() * 4);
    const blobs = Array.from({ length: 4 + Math.floor(r() * 4) }, () => ({ x: r() * half, y: r() * n, s: n * (0.12 + r() * 0.22), w: r() < 0.3 ? -0.7 : 1 }));
    const field = [];
    for (let y = 0; y < n; y++)
        for (let x = 0; x < half; x++)
            field.push(blobs.reduce((v, b) => v + b.w * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s)), 0));
    const lo = Math.min(...field), span = Math.max(...field) - lo || 1;
    const cells = [];
    for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
            const m = Math.min(x, n - 1 - x);
            cells.push((field[y * half + m] - lo) / span > (BAYER4[((y + oy) % 4) * 4 + ((m + ox) % 4)] + 0.5) / 16);
        }
    return cells;
}

const attr = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The cells as one path: a rectangle per run of foreground cells in a row. */
function cellsPath(cells, n) {
    let d = '';
    for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
            if (!cells[y * n + x] || (x > 0 && cells[y * n + x - 1]))
                continue;
            let w = 1;
            while (x + w < n && cells[y * n + x + w])
                w++;
            d += `M${x} ${y}h${w}v1h-${w}z`;
        }
    return d;
}

/** The workbench's avatar: SVG text in exactly two colours, `fg` on `bg`. */
export function ditherAvatar(id, { fg = 'currentColor', bg = 'transparent', size = null, cells = 12 } = {}) {
    const n = cells, dims = size ? ` width="${size}" height="${size}"` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}"${dims} shape-rendering="crispEdges" aria-hidden="true" focusable="false"><rect width="${n}" height="${n}" fill="${attr(bg)}"/><path fill="${attr(fg)}" d="${cellsPath(ditherCells(id, n), n)}"/></svg>`;
}

/**
 * The org sites' avatar: a background and three flat shapes (a large disc, a turned square, a small disc), each in a
 * colour of `palette` other than the background's, placed and turned by the id. `label` names the picture for a
 * screen reader; without it the picture is hidden from one.
 */
export function shapesAvatar(id, palette, { width = 80, height = 100, label = null, attrs = '' } = {}) {
    if (palette.length < 2)
        throw new Error('shapesAvatar: a palette of at least two colours');
    const r = random(idHash(id)), pick = list => list[Math.floor(r() * list.length)];
    const bg = pick(palette), rest = palette.filter(c => c !== bg);
    const [a, b, c] = [pick(rest), pick(rest), pick(rest)];
    const W = width, H = height, k = Math.min(W, H), f = v => Math.round(v * 10) / 10;
    const disc = { cx: f(W * (0.2 + r() * 0.6)), cy: f(H * (0.25 + r() * 0.5)), r: f(k * (0.35 + r() * 0.25)) };
    const sq = { s: f(k * (0.3 + r() * 0.3)), x: f(W * (0.15 + r() * 0.7)), y: f(H * (0.15 + r() * 0.7)), turn: Math.round(r() * 90) };
    const dot = { cx: f(W * (0.15 + r() * 0.7)), cy: f(H * (0.15 + r() * 0.7)), r: f(k * (0.08 + r() * 0.1)) };
    const named = label ? ` role="img" aria-label="${attr(label)}"` : ' aria-hidden="true"';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"${named}${attrs ? ` ${attrs}` : ''}>`
        + `<rect width="${W}" height="${H}" fill="${attr(bg)}"/>`
        + `<circle cx="${disc.cx}" cy="${disc.cy}" r="${disc.r}" fill="${attr(a)}"/>`
        + `<rect x="${f(sq.x - sq.s / 2)}" y="${f(sq.y - sq.s / 2)}" width="${sq.s}" height="${sq.s}" rx="${f(sq.s * 0.08)}" transform="rotate(${sq.turn} ${sq.x} ${sq.y})" fill="${attr(b)}"/>`
        + `<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="${attr(c)}"/></svg>`;
}
