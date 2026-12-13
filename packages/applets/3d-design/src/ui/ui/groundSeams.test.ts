import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_GAIN, cornerGains, seamGains, type SeamTile, type Side } from "./groundSeams";

/** A row of tiles west to east, each with the colour of its west and east strips. */
function row(spec: Array<{ flight: string; w: number; e: number }>): { tiles: SeamTile[]; across: (k: string, s: Side) => string | undefined } {
  const tiles = spec.map((t, i) => ({ key: `t${i}`, flight: t.flight, strips: { w: { rgb: [t.w, t.w, t.w] as [number, number, number], land: 16 }, e: { rgb: [t.e, t.e, t.e] as [number, number, number], land: 16 } } }));
  const across = (k: string, s: Side) => {
    const i = Number(k.slice(1)) + (s === "e" ? 1 : s === "w" ? -1 : NaN);
    return Number.isInteger(i) && i >= 0 && i < spec.length ? `t${i}` : undefined;
  };
  return { tiles, across };
}

test("a flight seam is matched: a flight shot 30 % brighter meets its neighbour without a step", () => {
  // Two tiles of flight A, then two of flight B whose photos are 1.3× brighter over the same ground.
  const { tiles, across } = row([
    { flight: "A", w: 0.1, e: 0.1 },
    { flight: "A", w: 0.1, e: 0.2 },
    { flight: "B", w: 0.26, e: 0.26 },
    { flight: "B", w: 0.26, e: 0.26 },
  ]);
  const g = seamGains(tiles, across);
  const left = 0.2 * g.get("t1")![0], right = 0.26 * g.get("t2")![0];
  assert.ok(Math.abs(left / right - 1) < 0.03, `the seam's two sides agree: ${left.toFixed(3)} and ${right.toFixed(3)}`);
  // One flight keeps one gain: what differs inside it is the ground.
  assert.ok(Math.abs(g.get("t0")![0] / g.get("t1")![0] - 1) < 0.05);
});

test("one flight's tiles over different ground are left as they are", () => {
  const { tiles, across } = row([
    { flight: "A", w: 0.05, e: 0.05 },
    { flight: "A", w: 0.4, e: 0.4 },
  ]);
  for (const v of seamGains(tiles, across).values()) assert.deepEqual(v.map((c) => Math.round(c * 1000) / 1000), [1, 1, 1]);
});

test("no gain passes its bound, whatever the strips say", () => {
  const { tiles, across } = row([
    { flight: "A", w: 0.01, e: 0.01 },
    { flight: "B", w: 0.9, e: 0.9 },
  ]);
  for (const v of seamGains(tiles, across).values()) for (const c of v) assert.ok(c <= MAX_GAIN + 1e-9 && c >= 1 / MAX_GAIN - 1e-9);
});

test("two tiles that share a corner give it one gain", () => {
  const gains = new Map<string, [number, number, number]>([["a", [1.2, 1.2, 1.2]], ["b", [0.9, 0.9, 0.9]]]);
  const round = () => ["a", "b"];
  assert.deepEqual(cornerGains("a", gains, round)[0], cornerGains("b", gains, round)[0]);
});
