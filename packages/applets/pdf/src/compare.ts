/**
 * COMPARE TWO FILES. Text: both documents' words in reading order are diffed (Myers' O((N+M)·D), after the common
 * prefix and suffix are set aside) and the edit script is grouped into changes (inserted, deleted, replaced runs of
 * words), each with where it is on the old and the new pages. Visual: each pair of pages is drawn at a low
 * resolution and compared pixel by pixel; a page reports the share of pixels that differ and the regions where.
 */
import type { Pdf, Rect } from "./document.ts";
import { renderPage } from "./raster.ts";

export interface Word {
  text: string;
  page: number;
  rect: Rect;
}

export interface TextChange {
  kind: "inserted" | "deleted" | "replaced";
  /** The old words (deleted, replaced) and the new ones (inserted, replaced). */
  before: string;
  after: string;
  /** Where on the old document's pages, and on the new one's. */
  old: { page: number; rect: Rect }[];
  new: { page: number; rect: Rect }[];
}

export interface PageDifference {
  page: number;
  /** 0..1: the share of pixels that differ; null when one document has no such page. */
  changed: number | null;
  /** Where the pixels differ, in the old page's space. */
  regions: Rect[];
}

export interface Comparison {
  changes: TextChange[];
  pages: PageDifference[];
  /** Same text, word for word, and (when drawn) the same pixels. */
  identical: boolean;
}

/** A document's words, each with its page and rect (from pdf.js's text runs). */
export async function wordsOf(pdf: Pdf): Promise<Word[]> {
  const out: Word[] = [];
  for (let p = 0; p < pdf.pageCount; p++) {
    for (const item of await pdf.text(p)) {
      if (!item.str.trim()) continue;
      const per = item.str.length ? item.width / item.str.length : 0;
      const c = Math.cos(item.angle), s = Math.sin(item.angle);
      for (const m of item.str.matchAll(/\S+/g)) {
        const a = m.index ?? 0, b = a + m[0].length;
        const x0 = item.x + c * per * a, y0 = item.y + s * per * a, x1 = item.x + c * per * b, y1 = item.y + s * per * b;
        const hx = -s * item.height, hy = c * item.height;
        const xs = [x0, x1, x0 + hx, x1 + hx], ys = [y0 - 0.2 * hy, y1 - 0.2 * hy, y0 + hy, y1 + hy];
        out.push({ text: m[0], page: p, rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
      }
    }
  }
  return out;
}

/** Myers' diff: the edit script as runs of equal, deleted and inserted indices. */
export function diff<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): { op: "=" | "-" | "+"; a: number; b: number }[] {
  let start = 0;
  while (start < a.length && start < b.length && eq(a[start]!, b[start]!)) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && eq(a[endA - 1]!, b[endB - 1]!)) {
    endA--;
    endB--;
  }
  const n = endA - start, m = endB - start, max = n + m;
  const v = new Int32Array(2 * max + 2);
  // trace[d] holds v[-d..d] as it was before step d: memory grows with D², so D is capped.
  const trace: Int32Array[] = [];
  let found = -1;
  const cap = Math.min(max, 4000);
  for (let d = 0; d <= cap && found < 0; d++) {
    trace.push(v.slice(max - d, max + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[max + k - 1]! < v[max + k + 1]!) ? v[max + k + 1]! : v[max + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && eq(a[start + x]!, b[start + y]!)) {
        x++;
        y++;
      }
      v[max + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  const script: { op: "=" | "-" | "+"; a: number; b: number }[] = [];
  if (found < 0) {
    // Too different to align word by word: the middle is one replacement.
    for (let i = n - 1; i >= 0; i--) script.push({ op: "-", a: start + i, b: start });
    for (let j = m - 1; j >= 0; j--) script.push({ op: "+", a: endA, b: start + j });
  } else {
    let x = n, y = m;
    for (let d = found; d > 0; d--) {
      const vd = trace[d]!;
      const at = (k: number) => vd[k + d]!;
      const k = x - y;
      const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const px = at(prevK), py = px - prevK;
      while (x > px && y > py) script.push({ op: "=", a: start + --x, b: start + --y });
      if (x === px) script.push({ op: "+", a: start + x, b: start + --y });
      else script.push({ op: "-", a: start + --x, b: start + y });
    }
    while (x > 0 && y > 0) script.push({ op: "=", a: start + --x, b: start + --y });
  }
  script.reverse();
  const head = [...Array(start).keys()].map((i) => ({ op: "=" as const, a: i, b: i }));
  const tail = [...Array(a.length - endA).keys()].map((i) => ({ op: "=" as const, a: endA + i, b: endB + i }));
  return [...head, ...script, ...tail];
}

/** Rects of consecutive words on one page, merged per line. */
function places(words: Word[]): { page: number; rect: Rect }[] {
  const out: { page: number; rect: Rect }[] = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && last.page === w.page && Math.abs((last.rect[1] + last.rect[3]) / 2 - (w.rect[1] + w.rect[3]) / 2) < (w.rect[3] - w.rect[1]) / 2)
      last.rect = [Math.min(last.rect[0], w.rect[0]), Math.min(last.rect[1], w.rect[1]), Math.max(last.rect[2], w.rect[2]), Math.max(last.rect[3], w.rect[3])];
    else out.push({ page: w.page, rect: [...w.rect] as Rect });
  }
  return out;
}

export async function compareText(a: Pdf, b: Pdf): Promise<TextChange[]> {
  const wa = await wordsOf(a), wb = await wordsOf(b);
  const script = diff(wa, wb, (x, y) => x.text === y.text);
  const changes: TextChange[] = [];
  let del: Word[] = [], ins: Word[] = [];
  const flush = () => {
    if (!del.length && !ins.length) return;
    changes.push({ kind: del.length && ins.length ? "replaced" : del.length ? "deleted" : "inserted", before: del.map((w) => w.text).join(" "), after: ins.map((w) => w.text).join(" "), old: places(del), new: places(ins) });
    del = [];
    ins = [];
  };
  for (const s of script) {
    if (s.op === "=") flush();
    else if (s.op === "-") del.push(wa[s.a]!);
    else ins.push(wb[s.b]!);
  }
  flush();
  return changes;
}

/** Draw both pages at `dpi` and compare: the share of differing pixels and the regions (grid cells of 16 px, merged). */
export async function comparePages(a: Pdf, b: Pdf, page: number, dpi = 50, threshold = 48): Promise<PageDifference> {
  if (page >= a.pageCount || page >= b.pageCount) return { page, changed: null, regions: [] };
  const ra = await renderPage(a, page, { dpi }), rb = await renderPage(b, page, { dpi });
  const w = Math.min(ra.width, rb.width), h = Math.min(ra.height, rb.height);
  const cell = 16, cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const hot = new Uint8Array(cols * rows);
  let differ = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ia = (y * ra.width + x) * 4, ib = (y * rb.width + x) * 4;
      const d = Math.abs(ra.data[ia]! - rb.data[ib]!) + Math.abs(ra.data[ia + 1]! - rb.data[ib + 1]!) + Math.abs(ra.data[ia + 2]! - rb.data[ib + 2]!);
      if (d > threshold) {
        differ++;
        hot[Math.floor(y / cell) * cols + Math.floor(x / cell)] = 1;
      }
    }
  }
  differ += Math.abs(ra.width * ra.height - rb.width * rb.height);
  // Hot cells joined into rects row by row, then rows with the same span merged downwards.
  const pages = await a.pages();
  const info = pages[page]!;
  const k = 72 / dpi;
  const regions: Rect[] = [];
  const open = new Map<string, Rect>();
  for (let r = 0; r < rows; r++) {
    const spans: [number, number][] = [];
    for (let c = 0; c < cols; c++) if (hot[r * cols + c]) (spans.length && spans[spans.length - 1]![1] === c ? (spans[spans.length - 1]![1] = c + 1) : spans.push([c, c + 1]));
    const next = new Map<string, Rect>();
    for (const [c0, c1] of spans) {
      const key = `${c0}:${c1}`;
      const rect = open.get(key);
      // Pixel rows go down; page y goes up (an unrotated page).
      const y0 = info.origin[1] + info.height - (r + 1) * cell * k, y1 = info.origin[1] + info.height - r * cell * k;
      if (rect) {
        rect[1] = y0;
        next.set(key, rect);
      } else {
        const nr: Rect = [info.origin[0] + c0 * cell * k, y0, info.origin[0] + c1 * cell * k, y1];
        regions.push(nr);
        next.set(key, nr);
      }
    }
    open.clear();
    for (const [key, v] of next) open.set(key, v);
  }
  return { page, changed: differ / Math.max(1, ra.width * ra.height), regions };
}

export async function compare(a: Pdf, b: Pdf, opts: { visual?: boolean; dpi?: number } = {}): Promise<Comparison> {
  const changes = await compareText(a, b);
  const pages: PageDifference[] = [];
  if (opts.visual !== false) for (let p = 0; p < Math.max(a.pageCount, b.pageCount); p++) pages.push(await comparePages(a, b, p, opts.dpi ?? 50));
  return { changes, pages, identical: !changes.length && a.pageCount === b.pageCount && pages.every((p) => p.changed === 0) };
}
