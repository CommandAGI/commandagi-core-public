/**
 * The vector app's picture of a file (docs/suggestions.md § previews), drawn by its own renderers without its React
 * editor. The bundler builds it as dist-apps/previews/draw.js (apps.json `preview`).
 *
 *   `.draw.tsx` (`.py`, `.rs`)  the first page, painted by the editor's one page painter (paintPageInto) with the
 *                               image files its code names
 *   `.nest.tsx` (`.py`, `.rs`)  the first sheet as the nester lays it out now: the sheet, its margin, each placed part
 *                               with its holes. The layout is computed from the file's inputs; it is never stored.
 */
import { runInWorker } from '../../../../domain/document/code/index.ts';
import { listPages } from '../../../../applets/draw/src/graph/document.ts';
import { paintPageInto } from '../../../../applets/draw/src/ui/render.ts';
import { hydrateRasters } from '../../../../applets/draw/src/ui/loader.ts';
import { normalizeLayers } from '../../../../applets/draw/src/ui/graphdoc.ts';
import { declaredNest } from '../../../../applets/draw/src/nest/code-source.ts';
import { runNest } from '../../../../domain/fab/src/nest/doc.ts';
import { placedOnSheet } from '../../../../domain/fab/src/nest/emit.ts';
import { surface, drawFitted, svgPicture } from '../../picture.js';

const NEST = /\.nest\.(tsx|jsx|py|rs)$/i, DRAW = /\.draw\.(tsx|jsx|py|rs)$/i;
const run = async (file, text) => (await runInWorker({ path: file.name, source: text, inputs: {} })).graph;
const bytesAt = ctx => async path => (await ctx.read(path))?.bytes ?? null;

async function drawing(file, text, ctx) {
    const graph = normalizeLayers(await run(file, text)), page = listPages(graph)[0];
    if (!page || !(page.width > 0 && page.height > 0))
        return null;
    const { rasters } = await hydrateRasters(graph, bytesAt(ctx));
    // Painted at the picture's own resolution (twice it for a sharp downscale), then fitted on the theme's paper.
    const scale = Math.min(2 * ctx.width / page.width, 2 * ctx.height / page.height);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(page.width * scale)), Math.max(1, Math.round(page.height * scale)));
    paintPageInto(canvas.getContext('2d'), graph, page.compositeId, rasters, undefined, { scale });
    const tile = surface(ctx.width, ctx.height);
    drawFitted(tile, canvas, canvas.width, canvas.height, { background: ctx.color('bg-1'), pad: ctx.height * .04 });
    return tile.canvas;
}

// The sheet a nest is cut from is one material colour in both themes, so the parts read on it.
const PART = '#3d6b8a', SHEET = '#e8dcc4';
const base64 = bytes => {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
};
async function nesting(file, text, ctx) {
    const { doc } = declaredNest(await run(file, text)), result = runNest(doc), { widthMm: w, heightMm: h, marginMm: m } = doc.sheet;
    if (!(w > 0 && h > 0))
        return null;
    const ground = ctx.color('bg-1'), ring = poly => poly.map(([x, y]) => `${+x.toFixed(3)},${+(h - y).toFixed(3)}`).join(' ');
    const parts = placedOnSheet(doc, result, 0).map(p => `<path d="${[p.outline, ...p.holes].map(r => `M${ring(r).replaceAll(' ', 'L')}Z`).join('')}" fill="${PART}" fill-rule="evenodd" stroke="${ground}" stroke-width="${Math.max(w, h) / 600}"/>`);
    const engraves = [];
    for (const e of doc.engraves ?? []) {
        const source = await ctx.read(e.src);
        if (!source) throw new Error(`nest: engrave ${e.id} needs its image ${e.src}, which was not read`); // i18n-ignore: the shared preview module has no locale resolver
        const bytes = new Uint8Array(source.bytes);
        const mime = /\.jpe?g$/i.test(e.src) ? 'image/jpeg' : /\.webp$/i.test(e.src) ? 'image/webp' : /\.gif$/i.test(e.src) ? 'image/gif' : 'image/png';
        // Keep the referenced image inside the picture; the tile does not load a sibling file of its own.
        engraves.push(`<image x="${e.xMm}" y="${h - e.yMm - e.heightMm}" width="${e.widthMm}" height="${e.heightMm}" href="data:${mime};base64,${base64(bytes)}"/>`);
    }
    const margin = m > 0 ? `<rect x="${m}" y="${m}" width="${w - 2 * m}" height="${h - 2 * m}" fill="none" stroke="#8a7a5c" stroke-width="${Math.max(w, h) / 400}" stroke-dasharray="${Math.max(w, h) / 80}"/>` : '';
    return svgPicture({ width: ctx.width, height: ctx.height, ground, margin: .04, box: { x: 0, y: 0, w, h }, body: `<rect width="${w}" height="${h}" fill="${SHEET}"/>${margin}${engraves.join('')}${parts.join('')}` }); // i18n-ignore: SVG markup, not words
}

export async function preview(file, ctx) {
    const text = new TextDecoder().decode(file.bytes);
    if (!text.trim())
        return null;
    return NEST.test(file.name) ? nesting(file, text, ctx) : DRAW.test(file.name) ? drawing(file, text, ctx) : null;
}
