// What an edit may change (`editReach`): the edited features and every ready group that reads theirs, in the document
// before and after the edit; everything when the edit changed what every feature may read.
import assert from "node:assert/strict";
import test from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { emptySketch } from "@commandagi/2d-core/sketch";
import { editReach } from "./ready-groups";

function part(bDepth = 10, extra: (d: ThreeDDocument) => ThreeDDocument = (d) => d): ThreeDDocument {
  let d = { ...newDocument("Reach"), id: "doc_reach" };
  d = addFeature(d, { id: "a", name: "a", type: "box", center: [0, 0, 0], size: [10, 10, 10], operation: "new" } as never);
  d = addFeature(d, { id: "aCut", name: "aCut", type: "box", center: [0, 0, 5], size: [2, 20, 2], operation: "cut", consumes: ["a"] } as never);
  d = addFeature(d, { id: "b", name: "b", type: "box", center: [50, 0, 0], size: [10, 10, bDepth], operation: "new" } as never);
  d = addFeature(d, { id: "c", name: "c", type: "box", center: [90, 0, 0], size: [10, 10, 10], operation: "new" } as never);
  d = addFeature(d, { id: "join", name: "join", type: "combine", operation: "union", consumes: ["b", "c"] } as never);
  return extra(d);
}
const sorted = (s: Set<string> | undefined) => (s ? [...s].sort() : s);

test("an edit of one branch reaches that branch and what joins it, not the other branch", () => {
  assert.deepEqual(sorted(editReach(part(), part(12))), ["b", "join"]);
  assert.deepEqual(sorted(editReach(part(), part())), [], "the same document, written again, reaches nothing");
});

test("a feature that reads every body joins every branch before it", () => {
  const all = (d: ThreeDDocument) => addFeature(d, { id: "slot", name: "slot", type: "box", center: [0, 0, 0], size: [200, 2, 2], operation: "cut" } as never);
  assert.deepEqual(sorted(editReach(part(10, all), part(12, all))), ["b", "join", "slot"]);
  assert.deepEqual(sorted(editReach(part(), part(10, all))), ["slot"], "an added feature reaches itself");
});

test("a removed feature reaches its branch as it was; a body row reaches the feature that made the body", () => {
  const without = part();
  delete (without.features as Record<string, unknown>).aCut;
  assert.deepEqual(sorted(editReach(part(), without)), ["a", "aCut"], "the body the cut changed changes back");
  const moved = { ...part(), bodyMeta: { "c": { transform: { position: [0, 5, 0] } } } } as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(part(), moved)), ["c", "join"]);
});

test("a parameter reaches the fields it binds, through its expression too; one that binds nothing reaches nothing", () => {
  const withParams = (width: number, extra: Record<string, unknown> = {}) =>
    ({
      ...part(),
      parameters: {
        width: { name: "width", value: width },
        depth: { name: "depth", value: 0, expression: "width * 2", bindings: [{ target: "b", field: "size.2" }] },
        loose: { name: "loose", value: 1 },
        ...extra,
      },
    }) as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(withParams(3), withParams(4))), ["b", "join"], "width moves depth, which drives b");
  assert.deepEqual(sorted(editReach(withParams(3), withParams(3, { loose: { name: "loose", value: 2 } }))), [], "an unbound parameter is read by no build");
  const bound = (v: number) => ({ ...part(), parameters: { cut: { name: "cut", value: v, bindings: [{ target: "aCut", field: "size.0" }] } } }) as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(bound(2), bound(3))), ["a", "aCut"]);
});

test("a parameter that binds a code part's inputs reaches what that part declared", () => {
  const coded = (v: number) => {
    const d = part();
    const by = { id: "gear", type: "code", source: "gear.3d.tsx" } as never;
    return {
      ...d,
      features: { ...d.features, gear: { id: "gear", name: "gear", type: "box", center: [0, 50, 0], size: [5, 5, 5], operation: "new", declaredBy: by } as never, tooth: { id: "tooth", name: "tooth", type: "box", center: [0, 60, 0], size: [1, 1, 1], operation: "new", declaredBy: by } as never },
      parameters: { teeth: { name: "teeth", value: v, bindings: [{ target: "gear", field: "inputs.teeth" }] } },
    } as unknown as ThreeDDocument;
  };
  assert.deepEqual(sorted(editReach(coded(12), coded(14))), ["gear", "tooth"]);
});

const stack = (over: Record<string, unknown> = {}) => ({ id: "s1", part: "iso-4762-m6", length: 20, at: [0, 0, 5], clamped: ["a"], ...over });
const fastened = (stacks: unknown[], extra: Record<string, unknown> = {}) => ({ ...part(), fasteners: stacks, ...extra }) as unknown as ThreeDDocument;

test("a fastener stack's edit reaches its pieces and the bodies it bears on; a library reaches every piece", () => {
  const other = stack({ id: "s2", clamped: ["c"] });
  assert.deepEqual(sorted(editReach(fastened([stack(), other]), fastened([stack({ length: 25 }), other]))), ["a", "s1", "s1.nut", "s1.washer"]);
  assert.deepEqual(sorted(editReach(fastened([stack()]), fastened([stack(), other]))), ["c", "s2", "s2.nut", "s2.washer"], "an added stack");
  assert.deepEqual(
    sorted(editReach(fastened([stack(), other]), fastened([stack(), other], { library: [{ id: "lib", match: "ISO 4762*", engineering: { material: "A2-70" } }] }))),
    ["s1", "s1.nut", "s1.washer", "s2", "s2.nut", "s2.washer"],
  );
  // A body named by its row's name: renaming a body may move what a stack bears on, so every piece is reached.
  const named = (name: string) => fastened([stack({ clamped: ["Plate"] })], { bodyMeta: { a: { name } } });
  assert.deepEqual(sorted(editReach(named("Plate"), named("Base"))), ["a", "aCut", "s1", "s1.nut", "s1.washer"]);
  assert.deepEqual(sorted(editReach(fastened([stack({ clamped: ["Plate"] })], { bodyMeta: { a: { name: "Plate" } } }), fastened([stack({ clamped: ["Plate"], length: 30 })], { bodyMeta: { a: { name: "Plate" } } }))), ["a", "s1", "s1.nut", "s1.washer"], "a name the rows hold names its body");
});

test("what no build reads reaches nothing; anything else the build reads reaches every body", () => {
  const checked = (max: number) => ({ ...part(), checks: [{ id: "mass", kind: "mass", max }], drawings: [{ id: "sheet", views: [] }] }) as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(checked(1), checked(2))), []);
  const scened = (g: number) => ({ ...part(), scene: { gravity: [0, 0, g] } }) as unknown as ThreeDDocument;
  assert.equal(editReach(scened(-9.81), scened(-1.62)), undefined, "a field whose readers are not stated reaches every body");
});

/** `part()` with a plane of its own, a sketch on it extruded, and a datum plane offset from it with a box on that. */
function planed(z: number): ThreeDDocument {
  const d = part();
  const extra = { id: "extra", name: "extra", origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const sketch = { id: "sk", name: "sk", type: "sketch", plane: { type: "datum", plane: "extra" }, sketch: emptySketch() };
  const pad = { id: "pad", name: "pad", type: "extrude", profile: { sketch: "sk", regions: [] }, distance: 5, operation: "new" };
  const off = { id: "off", name: "off", type: "datumPlane", method: "offset", base: "extra", offset: 3 };
  const sk2 = { id: "sk2", name: "sk2", type: "sketch", plane: { type: "datum", plane: "off" }, sketch: emptySketch() };
  return { ...d, planes: { ...d.planes, extra }, features: { ...d.features, sk: sketch, pad, off, sk2 } } as unknown as ThreeDDocument;
}

test("an edit of a plane reaches the features on it and what reads them, not the other branches", () => {
  assert.deepEqual(sorted(editReach(planed(5), planed(7))), ["off", "pad", "sk", "sk2"]);
  const added = { ...part(), planes: { ...part().planes, spare: { id: "spare", name: "spare", origin: [0, 0, 9], normal: [0, 0, 1], xAxis: [1, 0, 0] } } } as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(part(), added)), [], "a plane nothing reads reaches nothing");
});

/**
 * Four placed parts after `part()`'s branches: `r`, `pcb` (held on the plane `board`), then `p` and `q`, mated. A placed
 * document's reads are not stated, so each part reads what stands before it (`readyGroups`): an edit of one reaches the
 * parts after it, never the branches before.
 */
function assembled(offset: number, u = 0, boardZ = 0): ThreeDDocument {
  const d = part();
  const placed = (id: string, x: number) => ({ id, name: id, type: "externalPart", source: `${id}.3d.tsx`, placement: { position: [x, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 } });
  const board = { id: "board", name: "board", origin: [0, 0, boardZ], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  return {
    ...d,
    planes: { ...d.planes, board },
    features: { ...d.features, r: placed("r", 40), pcb: placed("pcb", 60), p: placed("p", 0), q: placed("q", 20) },
    assembly: {
      mates: [{ id: "m1", kind: "offset", a: "p", b: "q", axis: "Z", offset }],
      planar: [{ id: "pm", component: "pcb", plane: "board", u, v: 0, rotationDeg: 0, side: 1 }],
    },
  } as unknown as ThreeDDocument;
}

test("an edit of a mate reaches the parts it holds; a planar mate its part; a plane what is held on it", () => {
  assert.deepEqual(sorted(editReach(assembled(1), assembled(2))), ["p", "q"]);
  assert.deepEqual(sorted(editReach(assembled(1), assembled(1, 5))), ["p", "pcb", "q"]);
  assert.deepEqual(sorted(editReach(assembled(1), assembled(1, 0, 2))), ["p", "pcb", "q"]);
  // A mate chained to another: the solve may move each part the chain holds.
  const chained = (o: number) => {
    const d = assembled(o);
    return { ...d, assembly: { ...d.assembly!, mates: [...d.assembly!.mates, { id: "m2", kind: "offset", a: "q", b: "r", axis: "Z", offset: 0 }] } } as ThreeDDocument;
  };
  assert.deepEqual(sorted(editReach(chained(1), chained(2))), ["p", "pcb", "q", "r"]);
});

test("an edit of a placed unit reaches no body: a unit is drawn from its definition, no build reads it", () => {
  const units = (x: number) => ({ ...part(), placements: [{ id: "arm", name: "arm", device: "devices/arm/definition.tsx", position: [x, 0, 0], rotation: 0 }] }) as unknown as ThreeDDocument;
  assert.deepEqual(sorted(editReach(units(0), units(100))), []);
});

test("a stack that names what it bears on by a glob or a part number reaches the bodies those match", () => {
  const rows = { a: { name: "Plate-left" }, c: { name: "Bracket", engineering: { partNumber: "BRK-7" } } };
  const globbed = (length: number) => fastened([stack({ clamped: ["Plate-*"], receiver: "BRK-7", length })], { bodyMeta: rows });
  assert.deepEqual(sorted(editReach(globbed(20), globbed(25))), ["a", "c", "s1", "s1.nut", "s1.washer"]);
  // A name no body of this document holds may be a placed file's body: every placement is reached, nothing else.
  const placed = (length: number) => {
    const d = fastened([stack({ clamped: ["Lid"], length })]);
    return { ...d, features: { ...d.features, lidPart: { id: "lidPart", name: "Cover", type: "externalPart", source: "lid.3d.tsx", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 } } } } as unknown as ThreeDDocument;
  };
  assert.deepEqual(sorted(editReach(placed(20), placed(25))), ["lidPart", "s1", "s1.nut", "s1.washer"]);
});
