// The DOM half of the pagination (pagination.ts is the pure half): a block row's natural height and line tops, and the
// gaps that show a split block's continuation on the next sheet. A gap is a span the editor's html never keeps
// (`data-page-gap`, not editable, stripped when a block's html is read), so the measures ignore it: no feedback loop.

import type { Split } from "./pagination";

const GAP = "[data-page-gap]";

/** The gaps a row holds now. */
const gapsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(GAP)];

/** How much the row is drawn scaled (the sheets are zoomed with a transform): client px per layout px. */
const scaleOf = (row: HTMLElement) => {
  const s = (row.offsetHeight ? row.getBoundingClientRect().height / row.offsetHeight : 1) || 1;
  // An unscaled row reads 1 exactly (offsetHeight is rounded, so its ratio is not).
  return Math.abs(s - 1) < 0.02 ? 1 : s;
};

/** A gap's height in layout px, fractional (offsetHeight rounds it). */
const gapHeight = (g: HTMLElement, scale: number) => g.getBoundingClientRect().height / scale;

/**
 * The row's height without its gaps, in layout px. Fractional heights: a gap's rounded height would leave the result
 * depending on the gaps, and a layout that depends on its own gaps can flip between two states for ever.
 */
export function naturalHeight(row: HTMLElement): number {
  const scale = scaleOf(row);
  return row.getBoundingClientRect().height / scale - gapsOf(row).reduce((n, g) => n + gapHeight(g, scale), 0);
}

/** The text nodes of a row, in order, outside its gaps. */
function textNodes(row: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent && !(n.parentElement?.closest(GAP))) out.push(n as Text);
  return out;
}

/** The tops of the row's lines (layout px from its top, without its gaps), ascending. */
export function lineTops(row: HTMLElement): number[] {
  const scale = scaleOf(row);
  const top = row.getBoundingClientRect().top;
  const gaps = gapsOf(row).map((g) => ({ top: g.getBoundingClientRect().top, h: gapHeight(g, scale) }));
  const natural = (clientTop: number) => (clientTop - top) / scale - gaps.filter((g) => g.top <= clientTop).reduce((n, g) => n + g.h, 0);
  const tops: number[] = [];
  const range = document.createRange();
  for (const node of textNodes(row)) {
    range.selectNodeContents(node);
    // A line's box begins half its leading above its text.
    const lh = parseFloat(getComputedStyle(node.parentElement!).lineHeight);
    for (const r of range.getClientRects()) if (r.height > 0) tops.push(natural(r.top - (lh > 0 ? Math.max(0, lh * scale - r.height) / 2 : 0)));
  }
  tops.sort((a, b) => a - b);
  return tops.filter((t, i) => i === 0 || t - tops[i - 1]! > 1);
}

/** Where (node and offset) the line that starts at the natural top `at` begins. */
function lineStart(row: HTMLElement, at: number): { node: Text; offset: number } | null {
  const scale = scaleOf(row);
  const top = row.getBoundingClientRect().top;
  const gaps = gapsOf(row).map((g) => ({ top: g.getBoundingClientRect().top, h: gapHeight(g, scale) }));
  const natural = (clientTop: number) => (clientTop - top) / scale - gaps.filter((g) => g.top <= clientTop).reduce((n, g) => n + g.h, 0);
  const range = document.createRange();
  const charTop = (node: Text, i: number) => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = [...range.getClientRects()].find((x) => x.height > 0) ?? range.getBoundingClientRect();
    return natural(r.top);
  };
  for (const node of textNodes(row)) {
    const len = node.data.length;
    if (!len || charTop(node, len - 1) < at - 1) continue;
    // The first character of this node at or below the line: a binary search over the node's characters.
    let lo = 0, hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (charTop(node, mid) >= at - 1) hi = mid;
      else lo = mid + 1;
    }
    // A newline drawn at the end of the line above belongs to that line.
    let i = lo;
    while (i < len && node.data[i] === "\n" && charTop(node, i) < at - 1) i++;
    return { node, offset: i };
  }
  return null;
}

/** The paint of a gap: the rest of a sheet and its bottom margin, the ground, the next sheet's top margin. */
function gapBackground(gap: number, margin: number, between: number): string {
  const ground = gap - margin;
  return `linear-gradient(to bottom, #fff 0 ${ground - between}px, var(--doc-ground, #e8e8e4) ${ground - between}px ${ground}px, #fff ${ground}px)`;
}

/**
 * Put the gaps `splits` says into a row (none: remove them). A row that already holds these gaps is left alone, so the
 * caret stays where it is while typing.
 */
export function applySplits(row: HTMLElement, splits: readonly Split[] | undefined, look: { margin: number; between: number; inset?: number }): void {
  const want = (splits ?? []).map((s) => `${Math.round(s.at)}:${Math.round(s.gap)}`).join(" ");
  const have = gapsOf(row).map((g) => g.dataset.pageGap).join(" ");
  if (want === have) return;
  for (const g of gapsOf(row)) g.remove();
  for (const s of splits ?? []) {
    const start = lineStart(row, s.at);
    if (!start) continue;
    const gap = document.createElement("span");
    gap.dataset.pageGap = `${Math.round(s.at)}:${Math.round(s.gap)}`;
    gap.contentEditable = "false";
    gap.setAttribute("aria-hidden", "true");
    // A code block's padding is inside its paint: the gap reaches over it.
    const inset = look.inset ?? 0;
    gap.style.cssText = `display:block;height:${s.gap}px;margin:0 -${inset}px;background:${gapBackground(s.gap, look.margin, look.between)};user-select:none;pointer-events:none`;
    const after = start.offset > 0 ? start.node.splitText(start.offset) : start.node;
    after.parentNode!.insertBefore(gap, after);
  }
}

/** A row's html without its gaps (what the model keeps). */
export function withoutGaps(el: HTMLElement): string {
  if (!el.querySelector(GAP)) return el.innerHTML;
  const copy = el.cloneNode(true) as HTMLElement;
  for (const g of copy.querySelectorAll(GAP)) g.remove();
  return copy.innerHTML;
}
