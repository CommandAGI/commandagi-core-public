/**
 * A SELECTION — the region an operation on a painting may change (Photoshop's marquee, lasso and magic wand).
 *
 * A selection is the editor's session state while a person draws it. It is written into the code only where it
 * changes the picture: on the stroke, bucket, gradient, move or adjustment it bounds, as its `selection` attribute.
 * There it is data, never pixels: the parts in the order they were made, each a shape and how it combines with what
 * was selected before.
 *
 *   selection={[{ rect: [120, 80, 400, 300], feather: 12 }, { op: "subtract", polygon: [[200, 120], [260, 180], …] }]}
 *
 *   rect, ellipse  [x, y, w, h] in document pixels (an ellipse fills its box)
 *   polygon        [[x, y], …], closed, even-odd (both lassos make one)
 *   wand           [x, y] and `tolerance` (0–255, per channel) and `contiguous`: the pixels like the one at (x, y) in
 *                  the pixels the operation works on (its layer, or for an adjustment what is below it)
 *   all            the whole canvas;  { invert: true } turns what is selected so far inside out
 *   op             "add" (the default), "subtract" or "intersect";  feather  a blur of the part's edge, in pixels
 *   grow           the part's edge pushed out (positive: Select › Expand) or in (negative: Contract), in pixels
 *
 * PURE: data in, coverage (0..1 per pixel) out. The same function draws the marching ants and bounds the render, so
 * what the ants show is what the operation changes.
 */

import { createSurface, type Surface2D } from "@commandagi/2d-core/image";

export type SelectOp = "add" | "subtract" | "intersect";

export type SelectionPart =
  | { op?: SelectOp; feather?: number; grow?: number; rect: [number, number, number, number] }
  | { op?: SelectOp; feather?: number; grow?: number; ellipse: [number, number, number, number] }
  | { op?: SelectOp; feather?: number; grow?: number; polygon: [number, number][] }
  | { op?: SelectOp; feather?: number; grow?: number; wand: [number, number]; tolerance?: number; contiguous?: boolean }
  | { op?: SelectOp; all: true }
  | { invert: true };

export type Selection = SelectionPart[];

/** Where a coverage buffer sits: `origin` is the document point of its pixel (0, 0); `scale` device px per document px. */
export interface Window {
  width: number;
  height: number;
  origin?: { x: number; y: number };
  scale?: number;
}

export const DEFAULT_TOLERANCE = 32;

/** Does reading this selection need the operation's pixels (a magic wand)? */
export const readsPixels = (sel: Selection | undefined | null): boolean => !!sel?.some((p) => "wand" in p);

/** How far outside a pixel the selection reads, in document pixels: a feather's blur, or the whole input for a wand. */
export function selectionSupport(sel: Selection | undefined | null): number | "global" {
  if (!sel?.length) return 0;
  if (readsPixels(sel)) return "global";
  // A grown part is measured from the shape's edge and the canvas's edge, so a tile of it cannot stand alone.
  if (sel.some((p) => "grow" in p && p.grow)) return "global";
  return Math.ceil(Math.max(0, ...sel.map((p) => ("feather" in p && p.feather ? p.feather * 3 : 0))));
}

/**
 * The coverage of `sel` over a window: 1 selected, 0 not, between at an antialiased or feathered edge. `pixels` is
 * what a wand part reads, in the same window (the operation's input).
 */
export function selectionCoverage(sel: Selection, win: Window, pixels?: Surface2D): Float32Array {
  const { width, height } = win;
  let cov = new Float32Array(width * height);
  for (const part of sel) {
    if ("invert" in part) {
      for (let i = 0; i < cov.length; i++) cov[i] = 1 - cov[i]!;
      continue;
    }
    let p: Float32Array;
    if ("all" in part) p = new Float32Array(width * height).fill(1);
    else {
      const f = (part.feather ?? 0) * (win.scale ?? 1);
      p = f > 0.25 ? feathered(part, win, f, pixels) : partCoverage(part, win, pixels);
    }
    const op = part.op ?? "add";
    if (op === "add") for (let i = 0; i < cov.length; i++) cov[i] = Math.max(cov[i]!, p[i]!);
    else if (op === "subtract") for (let i = 0; i < cov.length; i++) cov[i] = cov[i]! * (1 - p[i]!);
    else for (let i = 0; i < cov.length; i++) cov[i] = Math.min(cov[i]!, p[i]!);
  }
  return cov;
}

/**
 * A part blurred by its feather. A shape is drawn on a window wider by the blur's reach, so the edge of the window is
 * not mistaken for the edge of the shape (a crop or a tile renders the same feather); a wand reads only the pixels it
 * has.
 */
function feathered(part: Exclude<SelectionPart, { invert: true } | { all: true }>, win: Window, sigma: number, pixels?: Surface2D): Float32Array {
  if ("wand" in part) return blurCoverage(partCoverage(part, win, pixels), win.width, win.height, sigma);
  const m = Math.ceil(sigma * 3) + 1, s = win.scale ?? 1;
  const wide: Window = { width: win.width + 2 * m, height: win.height + 2 * m, scale: s, origin: { x: (win.origin?.x ?? 0) - m / s, y: (win.origin?.y ?? 0) - m / s } };
  const blurred = blurCoverage(partCoverage(part, wide), wide.width, wide.height, sigma);
  const out = new Float32Array(win.width * win.height);
  for (let j = 0; j < win.height; j++) out.set(blurred.subarray((j + m) * wide.width + m, (j + m) * wide.width + m + win.width), j * win.width);
  return out;
}

/**
 * A part's coverage, grown (or shrunk) by its `grow` in document pixels. A grown part is the shape's edge pushed out
 * (or in): the distance from the edge decides the new coverage, so a marquee, a lasso and a wand grow the same way.
 * The canvas's own edge is an edge too (Select All › Contract shrinks from it, as Photoshop does).
 */
function partCoverage(part: Exclude<SelectionPart, { invert: true } | { all: true }>, win: Window, pixels?: Surface2D): Float32Array {
  const cov = shapeCoverage(part, win, pixels);
  const grow = ("grow" in part ? part.grow : undefined) ?? 0;
  if (!grow) return cov;
  return growCoverage(cov, win.width, win.height, grow * (win.scale ?? 1));
}

function shapeCoverage(part: Exclude<SelectionPart, { invert: true } | { all: true }>, win: Window, pixels?: Surface2D): Float32Array {
  const { width, height } = win;
  const s = win.scale ?? 1, ox = win.origin?.x ?? 0, oy = win.origin?.y ?? 0;
  const dx = (x: number) => (x - ox) * s, dy = (y: number) => (y - oy) * s;
  if ("rect" in part) {
    const [x, y, w, h] = part.rect;
    return rectCoverage(width, height, dx(Math.min(x, x + w)), dy(Math.min(y, y + h)), dx(Math.max(x, x + w)), dy(Math.max(y, y + h)));
  }
  if ("ellipse" in part) {
    const [x, y, w, h] = part.ellipse;
    return ellipseCoverage(width, height, dx(x + w / 2), dy(y + h / 2), Math.abs(w / 2) * s, Math.abs(h / 2) * s);
  }
  if ("polygon" in part) return polygonCoverage(width, height, part.polygon.map(([x, y]) => [dx(x), dy(y)] as [number, number]));
  const out = new Float32Array(width * height);
  if (!pixels) return out;
  const flood = floodMask(pixels, Math.floor(dx(part.wand[0])), Math.floor(dy(part.wand[1])), part.tolerance ?? DEFAULT_TOLERANCE, part.contiguous !== false);
  for (let i = 0; i < out.length; i++) out[i] = flood[i]!;
  return out;
}

function rectCoverage(width: number, height: number, x0: number, y0: number, x1: number, y1: number): Float32Array {
  const out = new Float32Array(width * height);
  const overlap = (a: number, b: number, i: number) => Math.max(0, Math.min(b, i + 1) - Math.max(a, i));
  const i0 = Math.max(0, Math.floor(x0)), i1 = Math.min(width, Math.ceil(x1));
  const j0 = Math.max(0, Math.floor(y0)), j1 = Math.min(height, Math.ceil(y1));
  for (let j = j0; j < j1; j++) {
    const cy = overlap(y0, y1, j);
    for (let i = i0; i < i1; i++) out[j * width + i] = cy * overlap(x0, x1, i);
  }
  return out;
}

function ellipseCoverage(width: number, height: number, cx: number, cy: number, rx: number, ry: number): Float32Array {
  const out = new Float32Array(width * height);
  if (rx <= 0 || ry <= 0) return out;
  const i0 = Math.max(0, Math.floor(cx - rx)), i1 = Math.min(width, Math.ceil(cx + rx));
  const j0 = Math.max(0, Math.floor(cy - ry)), j1 = Math.min(height, Math.ceil(cy + ry));
  // Within a pixel and a half of the edge (in normalised radius) a pixel is sampled 4 × 4; elsewhere it is in or out.
  const band = 1.5 / Math.min(rx, ry);
  const inside = (x: number, y: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  for (let j = j0; j < j1; j++)
    for (let i = i0; i < i1; i++) {
      const d = Math.sqrt(((i + 0.5 - cx) / rx) ** 2 + ((j + 0.5 - cy) / ry) ** 2);
      if (d < 1 - band) out[j * width + i] = 1;
      else if (d <= 1 + band) {
        let n = 0;
        for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(i + (sx + 0.5) / 4, j + (sy + 0.5) / 4)) n++;
        out[j * width + i] = n / 16;
      }
    }
  return out;
}

/** Even-odd, four sub-rows a pixel, each span's ends covered by the part of the pixel they cross. */
function polygonCoverage(width: number, height: number, pts: [number, number][]): Float32Array {
  const out = new Float32Array(width * height);
  if (pts.length < 3) return out;
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of pts) (minY = Math.min(minY, y)), (maxY = Math.max(maxY, y));
  const j0 = Math.max(0, Math.floor(minY)), j1 = Math.min(height, Math.ceil(maxY));
  const xs: number[] = [];
  for (let j = j0; j < j1; j++)
    for (let sub = 0; sub < 4; sub++) {
      const y = j + (sub + 0.5) / 4;
      xs.length = 0;
      for (let k = 0; k < pts.length; k++) {
        const [ax, ay] = pts[k]!, [bx, by] = pts[(k + 1) % pts.length]!;
        if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, xs[k]!), b = Math.min(width, xs[k + 1]!);
        if (b <= a) continue;
        for (let i = Math.floor(a); i < Math.ceil(b); i++) out[j * width + i]! += 0.25 * (Math.min(b, i + 1) - Math.max(a, i));
      }
    }
  return out;
}

/**
 * `cov` grown by `g` device pixels (a negative `g` shrinks it): the shape's edge moved out (or in), antialiased over one
 * pixel. A distance transform does it, so a marquee, a lasso and a wand grow alike. The buffer's own border counts as
 * outside, so the canvas's edge is an edge of the selection and Select All › Contract shrinks from it.
 */
export function growCoverage(cov: Float32Array, width: number, height: number, g: number): Float32Array {
  const pw = width + 2, ph = height + 2, n = pw * ph;
  const inside = new Uint8Array(n);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) inside[(j + 1) * pw + i + 1] = cov[j * width + i]! >= 0.5 ? 1 : 0;
  const INF = 1e9;
  const toOutside = new Float32Array(n), toInside = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    toOutside[i] = inside[i] ? INF : 0;
    toInside[i] = inside[i] ? 0 : INF;
  }
  chamfer(toOutside, pw, ph);
  chamfer(toInside, pw, ph);
  const out = new Float32Array(width * height);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const k = (j + 1) * pw + i + 1;
      // Positive inside the shape: a whole pixel in from the edge is 1, a whole pixel out is −1.
      const s = (inside[k] ? toOutside[k]! : -toInside[k]!) / 3;
      out[j * width + i] = Math.min(1, Math.max(0, 0.5 + s + g));
    }
  return out;
}

/** A 3–4 chamfer distance transform (3 across an edge, 4 across a corner), in thirds of a pixel. */
function chamfer(d: Float32Array, w: number, h: number): void {
  const O = 3, D = 4;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      let v = d[k]!;
      if (i > 0) v = Math.min(v, d[k - 1]! + O);
      if (j > 0) {
        v = Math.min(v, d[k - w]! + O);
        if (i > 0) v = Math.min(v, d[k - w - 1]! + D);
        if (i < w - 1) v = Math.min(v, d[k - w + 1]! + D);
      }
      d[k] = v;
    }
  for (let j = h - 1; j >= 0; j--)
    for (let i = w - 1; i >= 0; i--) {
      const k = j * w + i;
      let v = d[k]!;
      if (i < w - 1) v = Math.min(v, d[k + 1]! + O);
      if (j < h - 1) {
        v = Math.min(v, d[k + w]! + O);
        if (i < w - 1) v = Math.min(v, d[k + w + 1]! + D);
        if (i > 0) v = Math.min(v, d[k + w - 1]! + D);
      }
      d[k] = v;
    }
}

/** What Select › Modify asks: soften the edge, or grow (expand) / shrink (contract) the selection, in document pixels. */
export interface ModifySelection {
  feather?: number;
  expand?: number;
  contract?: number;
}

/**
 * A made selection changed by Select › Modify: its parts feathered and/or grown. `size` is the canvas, so a Select All
 * part becomes the rectangle it is (it needs an edge to grow from). An inverted part has no shape of its own, so the
 * whole selection is refused by name and left as it was.
 */
export function modifySelection(sel: Selection, how: ModifySelection, size?: { width: number; height: number }): { selection: Selection; refused?: "inverted" } {
  const feather = Math.max(0, Math.round((how.feather ?? 0) * 100) / 100);
  const grow = (how.expand ?? 0) - (how.contract ?? 0);
  if (!feather && !grow) return { selection: sel };
  if (sel.some((p) => "invert" in p)) return { selection: sel, refused: "inverted" };
  return {
    selection: sel.map((part): SelectionPart => {
      if ("all" in part) {
        if (!size) return part;
        return { ...(part.op ? { op: part.op } : {}), rect: [0, 0, size.width, size.height], ...(feather ? { feather } : {}), ...(grow ? { grow } : {}) };
      }
      const next = { ...part } as SelectionPart & { feather?: number; grow?: number };
      if (feather) next.feather = Math.max(feather, next.feather ?? 0);
      if (grow) next.grow = (next.grow ?? 0) + grow;
      return next;
    }),
  };
}

/**
 * The pixels like the one at (sx, sy): every channel within `tolerance` (0–255) of it, alpha included, so a click on
 * an empty area selects the empty area. Contiguous: only those joined to it (4-connected), as Photoshop's wand and
 * bucket do. 1 in, 0 out.
 */
export function floodMask(src: Surface2D, sx: number, sy: number, tolerance: number, contiguous: boolean): Uint8Array {
  const { width, height } = src.descriptor.extent;
  const out = new Uint8Array(width * height);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return out;
  const d = src.data as Float32Array;
  const t = Math.max(0, tolerance) / 255 + 1e-6;
  const s = (sy * width + sx) * 4;
  const r = d[s]!, g = d[s + 1]!, b = d[s + 2]!, a = d[s + 3]!;
  const like = (i: number) => {
    const o = i * 4, oa = d[o + 3]!;
    if (Math.abs(oa - a) > t) return false;
    // A transparent pixel's colour means nothing: two empty pixels are alike whatever colour they hold.
    if (oa < 1e-4 && a < 1e-4) return true;
    return Math.abs(d[o]! - r) <= t && Math.abs(d[o + 1]! - g) <= t && Math.abs(d[o + 2]! - b) <= t;
  };
  if (!contiguous) {
    for (let i = 0; i < width * height; i++) if (like(i)) out[i] = 1;
    return out;
  }
  const stack = new Int32Array(width * height);
  let top = 0;
  stack[top++] = sy * width + sx;
  out[sy * width + sx] = 1;
  while (top) {
    const i = stack[--top]!, x = i % width;
    const next = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
    for (const n of next) {
      if (n < 0 || n >= width * height || out[n]) continue;
      if (!like(n)) continue;
      out[n] = 1;
      stack[top++] = n;
    }
  }
  return out;
}

/** A coverage buffer blurred by a Gaussian of `sigma` device pixels (three box passes each way). */
export function blurCoverage(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    boxPass(a, b, width, height, r, true);
    boxPass(b, a, width, height, r, false);
  }
  return a;
}

function boxPass(src: Float32Array, dst: Float32Array, width: number, height: number, r: number, horizontal: boolean) {
  const n = horizontal ? width : height, lines = horizontal ? height : width;
  const at = (line: number, k: number) => (horizontal ? line * width + k : k * width + line);
  const w = 2 * r + 1;
  for (let line = 0; line < lines; line++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[at(line, Math.min(n - 1, Math.max(0, k)))]!;
    for (let k = 0; k < n; k++) {
      dst[at(line, k)] = sum / w;
      sum += src[at(line, Math.min(n - 1, k + r + 1))]! - src[at(line, Math.max(0, k - r))]!;
    }
  }
}

/**
 * `changed` kept only where `cov` selects it, `input` elsewhere: a lerp in premultiplied colour, so an operation at
 * half coverage deposits half its paint, exactly as if its own alpha were halved.
 */
export function withinSelection(input: Surface2D, changed: Surface2D, cov: Float32Array): Surface2D {
  const out = createSurface(input.descriptor);
  const a = input.data as Float32Array, b = changed.data as Float32Array, o = out.data as Float32Array;
  for (let i = 0; i < cov.length; i++) {
    const c = cov[i]!, k = i * 4;
    if (c <= 0) {
      o[k] = a[k]!; o[k + 1] = a[k + 1]!; o[k + 2] = a[k + 2]!; o[k + 3] = a[k + 3]!;
      continue;
    }
    if (c >= 1) {
      o[k] = b[k]!; o[k + 1] = b[k + 1]!; o[k + 2] = b[k + 2]!; o[k + 3] = b[k + 3]!;
      continue;
    }
    const aa = a[k + 3]!, ba = b[k + 3]!;
    const alpha = aa + c * (ba - aa);
    o[k + 3] = alpha;
    if (alpha <= 1e-7) continue;
    for (let ch = 0; ch < 3; ch++) o[k + ch] = (a[k + ch]! * aa + c * (b[k + ch]! * ba - a[k + ch]! * aa)) / alpha;
  }
  return out;
}

/** The selection moved by (dx, dy) document pixels (a crop moves every coordinate of a painting). */
export function shiftSelection(sel: Selection, dx: number, dy: number): Selection {
  return sel.map((p): SelectionPart => {
    if ("rect" in p) return { ...p, rect: [p.rect[0] + dx, p.rect[1] + dy, p.rect[2], p.rect[3]] };
    if ("ellipse" in p) return { ...p, ellipse: [p.ellipse[0] + dx, p.ellipse[1] + dy, p.ellipse[2], p.ellipse[3]] };
    if ("polygon" in p) return { ...p, polygon: p.polygon.map(([x, y]) => [x + dx, y + dy] as [number, number]) };
    if ("wand" in p) return { ...p, wand: [p.wand[0] + dx, p.wand[1] + dy] };
    return p;
  });
}

/**
 * The marching ants: the edge of `cov` (where it crosses ½) as an SVG path in the window's pixels, joined into runs
 * along rows and columns so a large selection is a short path.
 */
export function selectionOutline(cov: Float32Array, width: number, height: number): string {
  const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < width && j < height && cov[j * width + i]! >= 0.5;
  const parts: string[] = [];
  // Horizontal edges: between row j-1 and row j.
  for (let j = 0; j <= height; j++) {
    let start = -1;
    for (let i = 0; i <= width; i++) {
      const edge = i < width && inside(i, j - 1) !== inside(i, j);
      if (edge && start < 0) start = i;
      else if (!edge && start >= 0) {
        parts.push(`M${start} ${j}H${i}`);
        start = -1;
      }
    }
  }
  for (let i = 0; i <= width; i++) {
    let start = -1;
    for (let j = 0; j <= height; j++) {
      const edge = j < height && inside(i - 1, j) !== inside(i, j);
      if (edge && start < 0) start = j;
      else if (!edge && start >= 0) {
        parts.push(`M${i} ${start}V${j}`);
        start = -1;
      }
    }
  }
  return parts.join("");
}

/** Is anything selected at all (an empty selection bounds nothing, so an operation is refused, as Photoshop warns)? */
export function selectsAnything(cov: Float32Array): boolean {
  for (let i = 0; i < cov.length; i++) if (cov[i]! > 0.004) return true;
  return false;
}

/** Selection data read from code: an array of parts, or nothing (no selection). */
export function asSelection(v: unknown): Selection | undefined {
  return Array.isArray(v) && v.length ? (v as Selection) : undefined;
}
