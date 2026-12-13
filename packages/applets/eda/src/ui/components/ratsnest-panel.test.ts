// (c) — THE SIX DIFF LISTS REACH A PIXEL. Rendered, not scanned.
//
// `RatsnestPanel` exists for exactly one reason, stated in its own header: `ratsnestDiff` computes six
// named lists and, until that file, every one of them was thrown away. MEASURED afterwards: replacing
// `for (const pin of diff.unrealised)` with `diff.unrealised.slice(0, 0)` — the list stops reaching any
// pixel again, which is finding 8's own wording — survived the package's whole 682-test suite. The only
// assertion anywhere about this file was W7's `unheld` line.
//
// The component is pure — props in, markup out — so `react-dom/server` renders it here with no DOM and
// no host. Each list is given a DISTINCTIVE value, so a line that renders proves that list reached the
// output rather than that some other line happens to contain the same digit.

import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { createRequire } from "node:module";

// `@types/react-dom` is not a dependency of this package and adding one to render four lines of markup
// would be a dependency edit for a test. `createRequire` keeps the import honest instead: the shape
// this file uses is STATED here rather than imported, so a react-dom that stopped providing it fails
// loudly at the first render rather than silently typing as `any`.
const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server") as {
  renderToStaticMarkup: (node: unknown) => string;
};

import type { RatsnestDiff } from "../../model/ratsnest";
import RatsnestPanel from "./RatsnestPanel";

const EMPTY: RatsnestDiff = {
  airwires: [],
  shorts: [],
  unrealised: [],
  undeclared: [],
  unbound: [],
  unclaimed: [],
  routedNets: [],
};

function render(props: {
  diff?: RatsnestDiff | null;
  refusal?: string | null;
  padRefusals?: readonly { footprint: string; reason: string }[];
  unheld?: readonly { component: string; reason: string }[];
}): string {
  return renderToStaticMarkup(
    React.createElement(RatsnestPanel, {
      diff: props.diff ?? null,
      refusal: props.refusal ?? null,
      padRefusals: props.padRefusals ?? [],
      unheld: props.unheld ?? [],
    }),
  );
}

test("EVERY ONE OF THE SIX DIFF LISTS RENDERS — including the three no crosshair can be drawn at", () => {
  const diff: RatsnestDiff = {
    ...EMPTY,
    airwires: [
      { net: "SIG", from: "a", to: "b", lengthMm: 1 },
      { net: "SIG", from: "b", to: "c", lengthMm: 1 },
      { net: "SIG", from: "c", to: "d", lengthMm: 1 },
    ] as RatsnestDiff["airwires"],
    shorts: [
      { pads: ["p1", "p2"], nets: ["NET_ALPHA", "NET_BETA"] },
    ] as unknown as RatsnestDiff["shorts"],
    unrealised: [
      { part: "part_R42", ref: "R42", pin: "9", net: "NET_GAMMA", reason: "no placement realises it" },
    ] as unknown as RatsnestDiff["unrealised"],
    undeclared: ["PLACEMENT_ZETA"],
    unbound: ["cu1", "cu2", "cu3", "cu4", "cu5", "cu6", "cu7"],
    unclaimed: Array.from({ length: 11 }, (_, i) => `pad${i}`),
    routedNets: ["N1", "N2", "N3", "N4", "N5"],
  };
  const html = render({ diff });

  // ① airwires — the crosshair count, in words.
  assert.match(html, /3 connections still to route/);
  // ② shorts — BOTH net names, because a short that names one net is not a short.
  assert.match(html, /NET_ALPHA, NET_BETA/);
  // ③ unrealised — intent with nowhere to put a mark: the pin AND the reason.
  assert.match(html, /R42\.9 on NET_GAMMA/);
  assert.match(html, /no placement realises it/);
  // ④ undeclared — a placement naming no schematic part, BY ID.
  assert.match(html, /PLACEMENT_ZETA/);
  assert.match(html, /1 placement declares no schematic part/);
  // ⑤ unbound — why an IMPORTED board reads entirely unrouted.
  assert.match(html, /7 pieces of copper declare no binding/);
  // ⑥ unclaimed — copper on no schematic net.
  assert.match(html, /11 pads are on no schematic net/);
  // …and the routed count, which is the only good news the panel carries.
  assert.match(html, /5 nets fully routed/);
});

test("A CLEAN BOARD SAYS SO — an empty overlay must not read as 'nothing to warn about' by silence", () => {
  const html = render({ diff: EMPTY });
  assert.match(html, /Every net the schematic declares is realised in copper/);
});

test("A REFUSAL AND THE TWO PROJECTION ABSENCES RENDER WITH NO DIFF AT ALL", () => {
  // The state the FIRST render is in: nothing has ever been published, so there is no diff and no
  // producer row — and these three sentences are the loudest failures the surface has.
  const html = render({
    diff: null,
    refusal: "placements X and Y both declare that they realise schematic part Z",
    padRefusals: [{ footprint: "U7", reason: "this board states no cross-section" }],
    unheld: [{ component: "J3", reason: "F.Cu earns no plane" }],
  });
  assert.match(html, /The ratsnest could not be derived:/);
  assert.match(html, /placements X and Y both declare/);
  assert.match(html, /U7 contributes no pads:/);
  assert.match(html, /this board states no cross-section/);
  assert.match(html, /J3 is not held on any layer plane:/);
  assert.match(html, /F\.Cu earns no plane/);
});

test("MUST-FAIL CONTROL — with nothing to say the panel renders NOTHING, not an empty box", () => {
  // The control that keeps every assertion above meaningful: if the panel rendered its chrome
  // unconditionally, "the list reached a pixel" and "the panel exists" would be the same observation.
  assert.equal(render({}), "");
});
