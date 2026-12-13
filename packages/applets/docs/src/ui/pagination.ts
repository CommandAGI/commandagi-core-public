// Where the editor's pages break, and where the PDF export's break (one pagination). A block that fits on a page is
// never cut (print's `break-inside: avoid`): when it does not fit on what is left, it starts the next page. A block
// taller than a page (a long code block, a long paragraph) cannot fit on any page, so it splits between its lines: it
// begins on the current page when its first line fits there. Pure: block heights and line tops in, places out.

/** A place where a block continues on the next page: before its line at `at` (px from the block's top), after a gap of `gap` px. */
export interface Split {
  at: number;
  gap: number;
}

export interface PageLayout {
  /** Each block's top margin in CSS px: the gap after the block before it, plus the rest of a page when it starts one. */
  marginTop: number[];
  /** Each block's first page, from 0. */
  page: number[];
  /** Each block's last page (a split block runs over several). */
  endPage: number[];
  /** Each page's first block (a split block is the first block of the pages it continues on). */
  firstBlock: number[];
  /** Per block, its splits in order (absent: the block is whole on its page). */
  splits: Record<number, Split[]>;
  pages: number;
}

export interface PageMetrics {
  /** A page's height inside its margins. */
  content: number;
  /** The page's top and bottom margin. */
  margin: number;
  /** The ground between two sheets. */
  between: number;
  /** The space between two blocks on a page. */
  gap: number;
}

/**
 * `heights`: each block's height; `lines`: for a block taller than a page, the tops of its lines (px from its top,
 * ascending), where it may split. A block taller than a page with no line tops keeps its own page and runs past its
 * foot; so does a single line taller than a page.
 */
export function paginate(heights: readonly number[], { content, margin, between, gap }: PageMetrics, lines: readonly (readonly number[] | undefined)[] = []): PageLayout {
  const marginTop: number[] = [], page: number[] = [], endPage: number[] = [], firstBlock: number[] = [0];
  const splits: Record<number, Split[]> = {};
  const nextPage = 2 * margin + between;
  let y = 0, p = 0;
  heights.forEach((h, i) => {
    const before = i === 0 ? 0 : gap;
    const breaks = (lines[i] ?? []).filter((t) => t > 0 && t < h);
    if (h > content && breaks.length) {
      // Its first line must fit where it begins; else it begins on the next page.
      let room = content - (y + before);
      if (y > 0 && breaks[0]! > room) {
        marginTop.push(content - y + nextPage);
        p += 1;
        firstBlock.push(i);
        room = content;
      } else marginTop.push(before);
      page.push(p);
      const own: Split[] = [];
      let from = 0;
      while (h - from > room) {
        // The last line top that fits on this page; a line taller than the page goes whole.
        const fits = breaks.filter((t) => t > from && t - from <= room);
        const at = fits.at(-1) ?? breaks.find((t) => t > from);
        if (at === undefined) break;
        own.push({ at, gap: room - (at - from) + nextPage });
        p += 1;
        firstBlock.push(i);
        from = at;
        room = content;
      }
      if (own.length) splits[i] = own;
      y = content - room + (h - from);
      endPage.push(p);
      return;
    }
    if (i > 0 && y + before + h > content && y > 0) {
      marginTop.push(content - y + nextPage);
      p += 1;
      firstBlock.push(i);
      y = h;
    } else {
      marginTop.push(before);
      y += before + h;
    }
    page.push(p);
    endPage.push(p);
  });
  return { marginTop, page, endPage, firstBlock, splits, pages: p + 1 };
}
