// The radial lens as a scene. Node positions are asserted against the RING'S OWN definition — node i of
// n sits at −π/2 + i/n turns, on a radius of half the short side less the 44px label gutter — restated
// here rather than read off the compiler.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import { compileRadialScene, parseRadial, radialAngle, radialRadius, DEFAULT_THRESHOLD } from "./radial.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const EXTENT = { width: 400, height: 400 };
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: EXTENT,
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

/** Four regions: 0↔1 strong positive, 0↔2 strong NEGATIVE, 0↔3 below any sane threshold. */
const C4 = [
  [1, 0.8, -0.7, 0.05],
  [0.8, 1, 0.0, 0.0],
  [-0.7, 0.0, 1, 0.0],
  [0.05, 0.0, 0.0, 1],
];

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);

test("every alias a saved document may use is still read", () => {
  for (const key of ["matrix", "values", "correlation"]) {
    assert.deepEqual(parseRadial({ [key]: [[1]] })!.matrix, [[1]]);
  }
  for (const key of ["labels", "nodes", "regions", "names"]) {
    assert.deepEqual(parseRadial({ matrix: [[1]], [key]: ["r"] })!.labels, ["r"]);
  }
  assert.deepEqual(parseRadial({ matrix: [[1], [1]] })!.labels, ["1", "2"]);
  assert.deepEqual(parseRadial({ matrix: [[1]], labels: [{ label: "L" }] })!.labels, ["L"]);

  // The SIGN is kept — this is the one difference from the chord lens's parse, and it is load-bearing:
  // a correlation of −0.8 is drawn in the status colour, not as a strong positive.
  assert.deepEqual(parseRadial({ matrix: [[-0.8, 1], [1, 1]] })!.matrix, [[-0.8, 1], [1, 1]]);
  // A non-number is not a correlation; it becomes zero, which is below every threshold.
  assert.deepEqual(parseRadial({ matrix: [["x"]] })!.matrix, [[0]]);

  assert.equal(parseRadial({}), null);
  assert.equal(parseRadial({ matrix: [] }), null);
  assert.equal(parseRadial({ matrix: ["nope"] }), null);
});

test("a node sits where the ring's own arithmetic puts it", () => {
  const scene = compileRadialScene(input({ matrix: C4 }))!;
  const R = radialRadius(EXTENT.width, EXTENT.height);
  assert.equal(R, Math.min(EXTENT.width, EXTENT.height) / 2 - 44);
  const ring = childrenOf(find(scene.nodes, "ring"));
  for (let i = 0; i < 4; i++) {
    const n = ring.find((x) => x.id === `node-${i}`)!;
    assert.equal(n.kind, "path");
    if (n.kind !== "path") continue;
    // The ellipse path's own centre: the middle of its extremes (its on-path points are the four
    // quadrant extremes, with the start repeated by the closing segment).
    const sp = n.path.subpaths[0]!;
    const pts = [sp.start, ...sp.segments.map((s) => s.to)];
    const cx = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
    const cy = (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2;
    const a = -Math.PI / 2 + (i / 4) * Math.PI * 2;
    assert.ok(Math.abs(cx - (200 + Math.cos(a) * R)) < 1e-6, `x${i}`);
    assert.ok(Math.abs(cy - (200 + Math.sin(a) * R)) < 1e-6, `y${i}`);
    assert.equal(radialAngle(i, 4), a);
  }
  // Node 0 is at twelve o'clock, which is the assertion that catches a rotated ring.
  assert.equal(radialAngle(0, 4), -Math.PI / 2);
});

test("a chord below the threshold is not drawn, and the threshold is the caller's to set", () => {
  const scene = compileRadialScene(input({ matrix: C4 }))!;
  const chords = childrenOf(find(scene.nodes, "chords")).map((n) => n.id);
  // 0.05 (0↔3) is below the 0.15 default; the zeros are below everything.
  assert.equal(DEFAULT_THRESHOLD, 0.15);
  assert.deepEqual(chords, ["chord-0-1", "chord-0-2"]);

  const loose = compileRadialScene(input({ matrix: C4 }, { spec: { threshold: 0.01 } }))!;
  assert.deepEqual(childrenOf(find(loose.nodes, "chords")).map((n) => n.id), [
    "chord-0-1",
    "chord-0-2",
    "chord-0-3",
  ]);
  const strict = compileRadialScene(input({ matrix: C4 }, { spec: { threshold: 0.75 } }))!;
  assert.deepEqual(childrenOf(find(strict.nodes, "chords")).map((n) => n.id), ["chord-0-1"]);
});

test("a negative correlation is drawn in the status colour and a positive one is not", () => {
  const chords = childrenOf(find(compileRadialScene(input({ matrix: C4 }))!.nodes, "chords"));
  const strokeOf = (id: string) => {
    const n = chords.find((c) => c.id === id)!;
    return n.kind === "path" && n.stroke?.paint.kind === "solid" ? n.stroke.paint.color : null;
  };
  const pos = strokeOf("chord-0-1")!;
  const neg = strokeOf("chord-0-2")!;
  assert.ok(neg[0] > neg[1] && neg[0] > neg[2], "a negative chord is the red status token");
  assert.ok(pos[0] < neg[0], "and a positive one is not");

  // Thickness is the magnitude, by the lens's own rule: 0.5 + min(3, |v| * 3).
  const widthOf = (id: string) => {
    const n = chords.find((c) => c.id === id)!;
    return n.kind === "path" ? n.stroke?.width : undefined;
  };
  assert.ok(Math.abs(widthOf("chord-0-1")! - (0.5 + 0.8 * 3)) < 1e-9);
  assert.ok(widthOf("chord-0-1")! > widthOf("chord-0-2")!, "0.8 is a thicker chord than 0.7");
});

test("a chord bows through the centre — which is what makes the ring readable at all", () => {
  const scene = compileRadialScene(input({ matrix: C4 }))!;
  const c = childrenOf(find(scene.nodes, "chords")).find((n) => n.id === "chord-0-1")!;
  assert.equal(c.kind, "path");
  if (c.kind !== "path") return;
  const sp = c.path.subpaths[0]!;
  const seg = sp.segments[0]!;
  // A quadratic through the centre, elevated exactly: each cubic control sits 2/3 of the way from its
  // endpoint to the middle of the circle.
  assert.ok(Math.abs(seg.c1!.x - (sp.start.x + (2 / 3) * (200 - sp.start.x))) < 1e-9);
  assert.ok(Math.abs(seg.c2!.y - (seg.to.y + (2 / 3) * (200 - seg.to.y))) < 1e-9);
});

test("the hub is a PURE FUNCTION of the phase — which is what makes a headless frame possible", () => {
  const at = (phase: number) => {
    const hub = childrenOf(find(compileRadialScene(input({ matrix: C4 }, { interaction: { phase } }))!.nodes, "hub"));
    return hub.map((n) => (n.kind === "path" ? JSON.stringify(n.path) : n.id));
  };
  assert.deepEqual(at(0.4), at(0.4), "the same phase is the same picture, every time");
  assert.notDeepEqual(at(0), at(Math.PI / 2), "and a different phase turns it");
  // No phase at all is the phase-0 frame — a thumbnail, not a special case.
  assert.deepEqual(
    childrenOf(find(compileRadialScene(input({ matrix: C4 }))!.nodes, "hub")).map((n) =>
      n.kind === "path" ? JSON.stringify(n.path) : n.id,
    ),
    at(0),
  );
});

test("the hub's depth cue actually renders — the defect the canvas version could not express", () => {
  // The renderer mutated `ctx.globalAlpha` per SAMPLE inside one path and stroked it once, so the
  // "front brighter" fade never happened: a canvas applies the alpha in force at stroke() to the whole
  // path. Depth is per SEGMENT here, so a meridian's near half really is brighter than its far half.
  const hub = childrenOf(find(compileRadialScene(input({ matrix: C4 }, { interaction: { phase: 0.7 } }))!.nodes, "hub"));
  const meridian = hub.filter((n) => n.id.startsWith("hub-mer-0-"));
  assert.equal(meridian.length, 24, "24 samples, 24 segments");
  const alphas = meridian.map((n) => n.opacity!);
  assert.ok(Math.max(...alphas) - Math.min(...alphas) > 0.05, `the fade is visible: ${Math.min(...alphas)}..${Math.max(...alphas)}`);
  // And it stays inside the 0.15..0.59 band the encoding defines, so nothing is invisible or opaque.
  for (const a of alphas) assert.ok(a >= 0.15 - 1e-9 && a <= 0.15 + 2 * 0.22 + 1e-9, `${a}`);
});

test("hover and highlight are INPUTS: the same nodes, different values", () => {
  const plain = compileRadialScene(input({ matrix: C4 }))!;
  const hovered = compileRadialScene(input({ matrix: C4 }, { interaction: { hover: 1 } }))!;
  const chordOpacity = (s: typeof plain, id: string) =>
    childrenOf(find(s.nodes, "chords")).find((n) => n.id === id)?.opacity;
  // 0↔1 involves the hovered node and stays lit; 0↔2 does not and recedes.
  assert.ok(chordOpacity(hovered, "chord-0-1")! > chordOpacity(hovered, "chord-0-2")!);
  assert.equal(chordOpacity(hovered, "chord-0-2"), 0.05);
  // With nothing hovered every chord shows at its own magnitude: 0.2 + min(0.5, |v| * 0.5).
  assert.ok(Math.abs(chordOpacity(plain, "chord-0-1")! - (0.2 + 0.8 * 0.5)) < 1e-9);
  assert.ok(Math.abs(chordOpacity(plain, "chord-0-2")! - (0.2 + 0.7 * 0.5)) < 1e-9);
  assert.deepEqual(
    childrenOf(find(plain.nodes, "chords")).map((n) => n.id),
    childrenOf(find(hovered.nodes, "chords")).map((n) => n.id),
    "hover adds no nodes and removes none",
  );

  // A hovered node is bigger, which is the affordance the ring's hit test relies on.
  const radiusOf = (s: typeof plain, i: number) => {
    const n = childrenOf(find(s.nodes, "ring")).find((x) => x.id === `node-${i}`)!;
    if (n.kind !== "path") return 0;
    const xs = [n.path.subpaths[0]!.start.x, ...n.path.subpaths[0]!.segments.map((sg) => sg.to.x)];
    return (Math.max(...xs) - Math.min(...xs)) / 2;
  };
  assert.equal(radiusOf(plain, 1), 4.5);
  assert.equal(radiusOf(hovered, 1), 6);
  assert.equal(radiusOf(compileRadialScene(input({ matrix: C4 }, { interaction: { highlighted: [1] } }))!, 1), 6);
});

test("degenerate rings: one node has no chords, and a box with no area is not a ring", () => {
  const one = compileRadialScene(input({ matrix: [[1]] }))!;
  assert.equal(find(one.nodes, "chords"), undefined, "a single node correlates with nothing");
  assert.equal(childrenOf(find(one.nodes, "ring")).length, 2, "one dot and its name");
  assert.equal(compileRadialScene(input({ matrix: C4 }, { extent: { width: 0, height: 400 } })), null);
  assert.equal(compileRadialScene(input({ matrix: C4 }, { extent: { width: 400, height: 0 } })), null);
});

test("names are dropped past the point where a ring can hold them", () => {
  const big = Array.from({ length: 49 }, () => new Array(49).fill(0));
  const scene = compileRadialScene(input({ matrix: big }))!;
  assert.equal(childrenOf(find(scene.nodes, "ring")).filter((n) => n.kind === "text").length, 0);
  const ok = Array.from({ length: 48 }, () => new Array(48).fill(0));
  assert.equal(
    childrenOf(find(compileRadialScene(input({ matrix: ok }))!.nodes, "ring")).filter((n) => n.kind === "text").length,
    48,
  );
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileRadialScene(input({ matrix: C4 }, { palette: { ...DEFAULT_LENS_PALETTE, bad: "" } })),
    /bad/,
  );
});
