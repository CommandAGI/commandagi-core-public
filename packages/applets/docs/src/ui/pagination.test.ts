import assert from "node:assert/strict";
import { test } from "node:test";
import { paginate } from "./pagination";

const M = { content: 100, margin: 10, between: 5, gap: 4 };
const lineTops = (h: number, line = 10) => Array.from({ length: Math.floor(h / line) }, (_, k) => k * line);

test("a block taller than a page splits between its lines, and every fragment fits its page", () => {
  // A paragraph, then a code block of 25 lines (250 px), then a paragraph.
  const heights = [30, 250, 20];
  const l = paginate(heights, M, [undefined, lineTops(250), undefined]);
  assert.equal(l.page[1], 0, "it begins where its first line fits");
  const splits = l.splits[1]!;
  assert.ok(splits.length >= 2);
  // Fragment by fragment: the first starts after the paragraph; each ends inside its page.
  let top = 30 + 4, from = 0;
  for (const s of splits) {
    assert.ok(top + (s.at - from) <= M.content, "a fragment fits its page");
    assert.ok(top + (s.at - from) + 10 > M.content, "a fragment takes every line that fits");
    assert.equal(top + (s.at - from) + s.gap, M.content + 2 * M.margin + M.between, "the next fragment starts at the next page's top");
    top = 0;
    from = s.at;
  }
  assert.equal(l.endPage[1], l.page[1]! + splits.length);
  assert.equal(l.pages, l.endPage[2]! + 1);
  assert.deepEqual(l.firstBlock.slice(1, 1 + splits.length), splits.map(() => 1), "the block is the first on the pages it continues on");
});

test("a block that fits on a page is never cut", () => {
  const l = paginate([60, 60, 60], M, [lineTops(60), lineTops(60), lineTops(60)]);
  assert.deepEqual(l.splits, {});
  assert.deepEqual(l.page, [0, 1, 2]);
  assert.equal(l.pages, 3);
});

test("a tall block whose first line does not fit begins on the next page", () => {
  const l = paginate([95, 250], M, [undefined, lineTops(250, 20)]);
  assert.equal(l.page[1], 1);
  assert.equal(l.marginTop[1], 100 - 95 + 2 * 10 + 5);
});
