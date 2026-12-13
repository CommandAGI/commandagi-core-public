/**
 * CLASSICAL VISION (docs/computer-use.md § skills and frozen chains): what a skill's `<step see="…">` reads from an image without a
 * model. Each operation is a fixed computation over pixels: the same image gives the same answer, and the answer
 * says what was measured, not what it means.
 *
 *   size      { width, height }
 *   mean      the mean colour of the image or of a region { r, g, b, luma }
 *   blobs     connected regions darker (or lighter) than a threshold, 4-connected, largest first:
 *             [{ area, x, y, width, height, cx, cy }] and the threshold used (a number, or Otsu's)
 *   locate    where a template image matches best (normalised cross-correlation on luma): { x, y, score, found }
 *   changed   the box where two images of one size differ, and the fraction of pixels that do
 *
 * These find marks on plain backgrounds and exact template matches. They do not segment a cluttered scene: region
 * proposal by thresholds is the weak part of any classical pipeline (docs/computer-use.md § skills and frozen chains).
 * An image is { width, height, data } with `data` RGBA bytes (protocols/screen-frames.js `decodePng`). Pure.
 */

export const VISION_LIMITS = Object.freeze({ maxPixels: 4_200_000, maxBlobs: 5000, maxLocateWork: 60_000_000 });

function checked(img, what = 'the image') {
    if (!img || !Number.isInteger(img.width) || !Number.isInteger(img.height) || !(img.data instanceof Uint8Array) || img.data.length !== img.width * img.height * 4)
        throw Error(`${what} is not an image (width, height, RGBA bytes)`);
    if (img.width * img.height > VISION_LIMITS.maxPixels) throw Error(`${what} has more than ${VISION_LIMITS.maxPixels} pixels`);
    return img;
}
/** Rec. 601 luma of every pixel. */
export function luma(img) {
    const { width, height, data } = checked(img), out = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114 + 500) / 1000;
    return out;
}
/** Otsu's threshold of a luma plane: the level that best splits its histogram in two. */
export function otsu(plane) {
    const hist = new Float64Array(256);
    for (const v of plane) hist[v]++;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let below = 0, sumBelow = 0, best = 0, at = 127;
    for (let t = 0; t < 256; t++) {
        below += hist[t];
        if (!below) continue;
        const above = plane.length - below;
        if (!above) break;
        sumBelow += t * hist[t];
        const between = below * above * (sumBelow / below - (sum - sumBelow) / above) ** 2;
        if (between > best) { best = between; at = t; }
    }
    return at;
}

const region = (img, r) => {
    const x = Math.max(0, Math.floor(r?.x ?? 0)), y = Math.max(0, Math.floor(r?.y ?? 0));
    const w = Math.min(img.width - x, Math.floor(r?.width ?? img.width)), h = Math.min(img.height - y, Math.floor(r?.height ?? img.height));
    if (w <= 0 || h <= 0) throw Error('the region is outside the image');
    return { x, y, w, h };
};

export function size(img) { checked(img); return { width: img.width, height: img.height }; }

export function mean(img, { region: r } = {}) {
    const { x, y, w, h } = region(checked(img), r);
    let R = 0, G = 0, B = 0;
    for (let j = y; j < y + h; j++) for (let i = x, p = (j * img.width + x) * 4; i < x + w; i++, p += 4) { R += img.data[p]; G += img.data[p + 1]; B += img.data[p + 2]; }
    const n = w * h, round = v => Math.round(v / n);
    return { r: round(R), g: round(G), b: round(B), luma: Math.round((R * 299 + G * 587 + B * 114) / 1000 / n) };
}

/** Connected regions on one side of a threshold. `threshold`: 0–255 or "otsu"; `dark`: the regions are the darker side (default true). */
export function blobs(img, { threshold = 'otsu', dark = true, minArea = 4 } = {}) {
    const plane = luma(img), { width, height } = img;
    const level = threshold === 'otsu' ? otsu(plane) : Number(threshold);
    if (!Number.isFinite(level) || level < 0 || level > 255) throw Error('threshold is 0 to 255, or "otsu"');
    const on = i => dark ? plane[i] <= level : plane[i] > level;
    const seen = new Uint8Array(plane.length), stack = new Int32Array(plane.length), found = [];
    for (let start = 0; start < plane.length; start++) {
        if (seen[start] || !on(start)) continue;
        let top = 0, area = 0, x0 = width, y0 = height, x1 = 0, y1 = 0, sx = 0, sy = 0;
        stack[top++] = start;
        seen[start] = 1;
        while (top) {
            const i = stack[--top], x = i % width, y = (i - x) / width;
            area++; sx += x; sy += y;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            for (const n of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1])
                if (n >= 0 && !seen[n] && on(n)) { seen[n] = 1; stack[top++] = n; }
        }
        if (area < minArea) continue;
        found.push({ area, x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, cx: Math.round(sx / area * 10) / 10, cy: Math.round(sy / area * 10) / 10 });
        if (found.length > VISION_LIMITS.maxBlobs) throw Error(`more than ${VISION_LIMITS.maxBlobs} regions: raise minArea or set the threshold`);
    }
    found.sort((a, b) => b.area - a.area || a.y - b.y || a.x - b.x);
    return { threshold: level, dark, count: found.length, blobs: found };
}

/** Where `template` matches `img` best, by normalised cross-correlation of luma (1 is an exact match up to brightness and contrast). */
export function locate(img, template, { minScore = 0.9 } = {}) {
    const a = luma(img), t = luma(checked(template, 'the template'));
    const W = img.width, H = img.height, w = template.width, h = template.height;
    if (w > W || h > H) throw Error('the template is larger than the image');
    const positions = (W - w + 1) * (H - h + 1);
    if (positions * w * h > VISION_LIMITS.maxLocateWork) throw Error(`locating a ${w}×${h} template in a ${W}×${H} image is more than ${VISION_LIMITS.maxLocateWork} comparisons: crop the image or the template`);
    const n = w * h;
    let tMean = 0;
    for (const v of t) tMean += v;
    tMean /= n;
    let tVar = 0;
    for (const v of t) tVar += (v - tMean) ** 2;
    if (!tVar) throw Error('the template is one flat colour: it matches everywhere');
    let best = { x: 0, y: 0, score: -1 };
    for (let y = 0; y <= H - h; y++) for (let x = 0; x <= W - w; x++) {
        let sum = 0, sq = 0, cross = 0;
        for (let j = 0; j < h; j++) for (let i = 0, p = (y + j) * W + x, q = j * w; i < w; i++, p++, q++) { const v = a[p]; sum += v; sq += v * v; cross += v * t[q]; }
        const variance = sq - sum * sum / n;
        if (variance <= 0) continue;
        const score = (cross - sum * tMean) / Math.sqrt(variance * tVar);
        if (score > best.score) best = { x, y, score };
    }
    const score = Math.round(best.score * 10000) / 10000;
    return { x: best.x, y: best.y, width: w, height: h, score, found: score >= minScore };
}

/** Where two images of one size differ: the box around the pixels whose luma differs by more than `level`, and their fraction. */
export function changed(a, b, { level = 16 } = {}) {
    const p = luma(a), q = luma(checked(b, 'the second image'));
    if (a.width !== b.width || a.height !== b.height) throw Error(`the images differ in size (${a.width}×${a.height} and ${b.width}×${b.height})`);
    let n = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
    for (let i = 0; i < p.length; i++) {
        if (Math.abs(p[i] - q[i]) <= level) continue;
        n++;
        const x = i % a.width, y = (i - x) / a.width;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
    }
    return n ? { changed: true, fraction: Math.round(n / p.length * 1e6) / 1e6, x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } : { changed: false, fraction: 0 };
}

/** The operations a `<step see="…">` may name, each (image, args, second image?) → plain data. */
export const SEE = Object.freeze({
    size: img => size(img),
    mean: (img, args) => mean(img, args),
    blobs: (img, args) => blobs(img, args),
    locate: (img, args, other) => { if (!other) throw Error('locate needs a template image (template="…")'); return locate(img, other, args); },
    changed: (img, args, other) => { if (!other) throw Error('changed needs a second image (against="…")'); return changed(img, other, args); },
});
