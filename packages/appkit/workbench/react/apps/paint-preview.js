/**
 * The bitmap app's picture of a file (docs/suggestions.md § previews): the document composed by its own compositor
 * (`renderDocument`, the editors' one), with the image files its layers name, without its React editor. A paint
 * document (`.paint.tsx`, `.py`, `.rs`) through the paint stack, a photo (`.img.tsx`, `.py`, `.rs`) through the photo
 * stack, each at the picture's size. The bundler builds it as dist-apps/previews/paint.js (apps.json `preview`).
 */
import { runInWorker } from '../../../../domain/document/code/index.ts';
import { literals } from '../../../../domain/document/graph/index.ts';
import { surfaceToBytes } from '../../../../domain/2d-core/image/surface.ts';
import { renderDocument as renderPaint } from '../../../../applets/paint/src/plan.ts';
import { docParams as paintSize } from '../../../../applets/paint/src/document.ts';
import { renderDocument as renderPhoto } from '../../../../applets/paint/src/photo/plan.ts';
import { docParams as photoSize } from '../../../../applets/paint/src/photo/document.ts';
import { decodeImageBytes } from '../../../../applets/paint/src/ui/loader.ts';
import { surface, drawFitted } from '../../picture.js';

const STACKS = [
    { test: /\.paint\.(tsx|jsx|py|rs)$/i, render: renderPaint, size: paintSize },
    { test: /\.img\.(tsx|jsx|py|rs)$/i, render: renderPhoto, size: photoSize }
];

export async function preview(file, ctx) {
    const stack = STACKS.find(s => s.test.test(file.name)), text = new TextDecoder().decode(file.bytes);
    if (!stack || !text.trim())
        return null;
    const graph = (await runInWorker({ path: file.name, source: text, inputs: {} })).graph;
    // A layer's pixels are the image file its code names (studio/useCodeDocument.ts loadPixels); a missing file is an
    // error there, so it is here.
    const rasters = {};
    for (const node of Object.values(graph.nodes)) {
        const asset = literals(node).__asset;
        if (asset?.kind !== 'file' || !asset.$file)
            continue;
        const f = await ctx.read(asset.$file);
        if (!f)
            throw Error(`${file.name}: ${asset.$file} is missing`); // i18n-ignore: a preview's failure is never shown to a person (previews.js draws no picture)
        rasters[node.id] = (await decodeImageBytes(new Uint8Array(f.bytes))).buffer;
    }
    const { width, height } = stack.size(graph);
    if (!(width > 0 && height > 0))
        return null;
    const composed = stack.render(graph, rasters, { scale: Math.min(1, 2 * ctx.width / width, 2 * ctx.height / height) });
    const { width: w, height: h } = composed.descriptor.extent, canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').putImageData(new ImageData(surfaceToBytes(composed), w, h), 0, 0);
    const tile = surface(ctx.width, ctx.height);
    drawFitted(tile, canvas, w, h, { background: ctx.color('bg-1'), pad: ctx.height * .04 });
    return tile.canvas;
}
