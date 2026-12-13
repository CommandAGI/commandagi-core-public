/**
 * The nest document — reading what its code declares, and the refusals.
 *
 * The refusals are the half worth writing. A reader that repairs a bad field rather than rejecting it
 * produces a document that nests at the WRONG kerf and looks perfect on screen; the parts come off the
 * bed undersized and nothing anywhere said so. So every assertion below that a bad value throws is an
 * assertion about material, not about tidiness.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  docKerfMm,
  docToNestParts,
  emptyNestDoc,
  nestableVoids,
  readNestDoc,
  partBounds,
  partPaths,
  resolveDocBeam,
  runNest,
  totalQuantity,
  uniquePartId,
  type NestDoc,
} from "./doc";
import { LaserMaterialRefused, laserMaterial } from "./materials";

const square = (side: number) =>
  [
    [0, 0],
    [side, 0],
    [side, side],
    [0, side],
  ] as const;

/** A document as plain data, as a nest in code declares it. */
const plain = (d: NestDoc): Record<string, any> => JSON.parse(JSON.stringify(d));

function docWith(parts: NestDoc["parts"]): NestDoc {
  return { ...emptyNestDoc(), parts };
}

test("reading a document gives it back unchanged", () => {
  const doc = docWith([
    {
      id: "plate",
      label: "Base plate",
      outline: square(40),
      holes: [
        [
          [10, 10],
          [20, 10],
          [20, 20],
          [10, 20],
        ],
      ],
      quantity: 3,
      rotations: [0],
      source: { file: "plate.svg", assumedUnit: "px96" },
    },
  ]);
  assert.deepEqual(readNestDoc(plain(doc)), doc);
});

test("the empty document is valid input to its own reader", () => {
  // The one that gets skipped and the one that breaks: an empty nest is the first thing every user
  // opens, and it goes through the same reader as a written one.
  assert.deepEqual(readNestDoc(plain(emptyNestDoc())), emptyNestDoc());
});

test("a duplicate part id is refused — placements are keyed by it", () => {
  const doc = docWith([
    { id: "a", label: "A", outline: square(10), quantity: 1 },
    { id: "a", label: "Also A", outline: square(20), quantity: 1 },
  ]);
  assert.throws(() => readNestDoc(plain(doc)), /used twice/);
});

test("a non-positive resolution is refused rather than defaulted", () => {
  const raw = plain(emptyNestDoc());
  raw.options.resolutionMm = 0;
  assert.throws(() => readNestDoc(raw), /options\.resolutionMm/);
});

test("a negative kerf override is refused — it would grow the part instead of shrinking it", () => {
  const raw = plain(emptyNestDoc());
  raw.options.kerfOverrideMm = -0.5;
  assert.throws(() => readNestDoc(raw), /options\.kerfOverrideMm/);
});

test("a stated `kerfMm` is refused outright — the kerf comes from the stock", () => {
  // A kerf stated as fact can disagree with the stated material, and cuts every part undersized when
  // it does. Better to say the field is not read than to guess what it meant.
  const raw = plain(emptyNestDoc());
  raw.options.kerfMm = 0.2;
  assert.throws(() => readNestDoc(raw), /options\.kerfMm is not read/);
});

test("an outline with fewer than three points is refused", () => {
  const raw = plain(emptyNestDoc());
  raw.parts = [
    {
      id: "a",
      label: "A",
      quantity: 1,
      outline: [
        [0, 0],
        [1, 1],
      ],
    },
  ];
  assert.throws(() => readNestDoc(raw), /at least 3 points/);
});

test("absent rotations stay absent — 'the document default' is not the same claim as [0,90,180,270]", () => {
  const doc = docWith([{ id: "a", label: "A", outline: square(10), quantity: 1 }]);
  const back = readNestDoc(plain(doc));
  assert.equal(back.parts[0]!.rotations, undefined);
  assert.equal(docToNestParts(back)[0]!.rotations, undefined);
});

test("docToNestParts hands the solver geometry and nothing else", () => {
  const doc = docWith([
    { id: "a", label: "Human-readable name", outline: square(10), quantity: 2 },
  ]);
  const parts = docToNestParts(doc);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]!.quantity, 2);
  assert.ok(!("label" in parts[0]!), "the solver has no business knowing what a part is called");
});

test("runNest places what fits and reports what does not", () => {
  // A 100×100 sheet, no margin, no kerf: four 50×50 squares fit exactly and a fifth cannot.
  const doc: NestDoc = {
    ...emptyNestDoc(),
    sheet: { widthMm: 100, heightMm: 100, marginMm: 0 },
    options: {
      ...emptyNestDoc().options,
      kerfOverrideMm: 0,
      spacingMm: 0,
      resolutionMm: 1,
      maxSheets: 1,
    },
    parts: [{ id: "tile", label: "Tile", outline: square(50), quantity: 5 }],
  };
  const r = runNest(doc);
  assert.equal(r.placements.length, 4);
  assert.deepEqual(r.unplaced, [{ partId: "tile", quantity: 1 }]);
  // Four 50×50 on a 100×100 sheet is the whole sheet, exactly. Arithmetic, not this nester's opinion.
  assert.ok(Math.abs(r.utilization[0]! - 1) < 1e-9, `utilization ${r.utilization[0]}`);
  assert.equal(totalQuantity(doc), 5);
});

test("partBounds measures the outline, since holes are interior by construction", () => {
  const b = partBounds({
    id: "a",
    label: "A",
    quantity: 1,
    outline: [
      [5, 7],
      [15, 7],
      [15, 27],
    ],
  });
  assert.deepEqual(b, { minX: 5, minY: 7, maxX: 15, maxY: 27 });
});

test("a derived part id only grows a suffix on an actual collision", () => {
  const doc = docWith([{ id: "bracket", label: "Bracket", outline: square(10), quantity: 1 }]);
  assert.equal(uniquePartId(doc, "plate"), "plate");
  assert.equal(uniquePartId(doc, "bracket"), "bracket-2");
  assert.equal(uniquePartId(doc, "left bracket.svg"), "left-bracket.svg");
});

// ─── Marks are not holes ────────────────────────────────────────────────────────────────────────────

/** A square hole/mark ring, offset so it sits inside a 40 mm part. */
const inner = (x: number, side: number) =>
  [
    [x, 5],
    [x + side, 5],
    [x + side, 5 + side],
    [x, 5 + side],
  ] as const;

test("a MARK never reaches the nester as a hole — and the control: a hole does", () => {
  // The single most expensive confusion this document model can make. A hole is removed material and
  // the nester may place another part inside it; a mark removes nothing. Nesting into a fold line puts
  // two parts on top of each other, and the layout reports a BETTER utilisation for having done it, so
  // nothing downstream flags it — it is found on the bed.
  const marked = docWith([
    { id: "p", label: "P", outline: square(40), marks: [inner(5, 10)], quantity: 1 },
  ]);
  const holed = docWith([
    { id: "p", label: "P", outline: square(40), holes: [inner(5, 10)], quantity: 1 },
  ]);

  // Identical geometry, in the two different fields. The ONLY difference is which field.
  assert.deepEqual(marked.parts[0]!.marks, holed.parts[0]!.holes);

  assert.equal(docToNestParts(marked)[0]!.holes, undefined, "a mark is not a void");
  assert.equal(nestableVoids(marked.parts[0]!).length, 0);

  // THE CONTROL: the same ring in `holes` DOES arrive, so the assertion above is about marks and not
  // about the projection dropping everything.
  assert.equal(docToNestParts(holed)[0]!.holes!.length, 1);
  assert.deepEqual(docToNestParts(holed)[0]!.holes![0], inner(5, 10));
});

test("a mark survives the round trip and stays out of `holes`", () => {
  const doc = docWith([
    {
      id: "p",
      label: "P",
      outline: square(40),
      holes: [inner(5, 8)],
      marks: [
        [
          [10, 0],
          [10, 40],
        ],
      ],
      quantity: 1,
    },
  ]);
  const back = readNestDoc(plain(doc));
  assert.deepEqual(back, doc);
  assert.equal(back.parts[0]!.marks!.length, 1);
  assert.equal(back.parts[0]!.holes!.length, 1);
  // A two-point mark is legal — a straight score line is exactly two points — where a two-point HOLE
  // is not, because two points enclose nothing.
  assert.equal(back.parts[0]!.marks![0]!.length, 2);
});

test("a two-point HOLE is refused, and the control: a two-point mark parses", () => {
  const raw = plain(
      docWith([
        {
          id: "p",
          label: "P",
          outline: square(40),
          marks: [
            [
              [1, 1],
              [2, 2],
            ],
          ],
          quantity: 1,
        },
      ]),
  );
  assert.equal(readNestDoc(raw).parts[0]!.marks!.length, 1);
  raw.parts[0].holes = [
    [
      [1, 1],
      [2, 2],
    ],
  ];
  assert.throws(() => readNestDoc(raw), /holes\[0\] must have at least 3 points/);
});

test("partPaths numbers the addresses the cascade is keyed by", () => {
  const paths = partPaths({
    id: "p",
    label: "P",
    outline: square(40),
    holes: [inner(5, 5), inner(20, 5)],
    marks: [inner(12, 3)],
    quantity: 1,
  });
  assert.deepEqual(
    paths.map((p) => p.address),
    ["outline", "hole:0", "hole:1", "mark:0"],
  );
});

// ─── The kerf is derived ────────────────────────────────────────────────────────────────────────────

test("the nesting kerf comes from the stock, not from a stored number", () => {
  // Closed form out of `./materials`: kerf = spot + kerfWiden x thickness. Plywood widens 0.012 mm per
  // mm and the default machine's spot is 0.1, so 3 mm plywood opens 0.136 and 6 mm opens 0.172. The
  // point is not the constants — it is that CHANGING THE STOCK CHANGES THE KERF, which a typed number
  // could never do.
  const widen = laserMaterial("plywood")!.kerfWidenPerMm;
  const doc = emptyNestDoc();
  assert.equal(docKerfMm(doc), Number((0.1 + widen * 3).toFixed(3)));

  const thicker: NestDoc = { ...doc, stock: { ...doc.stock, thicknessMm: 6 } };
  assert.equal(docKerfMm(thicker), Number((0.1 + widen * 6).toFixed(3)));
  assert.ok(docKerfMm(thicker) > docKerfMm(doc), "a thicker sheet opens a wider slot");

  // A different material at the same thickness is a different kerf, which is the other half of it.
  const acrylic: NestDoc = { ...doc, stock: { ...doc.stock, materialId: "acrylic" } };
  assert.equal(
    docKerfMm(acrylic),
    Number((0.1 + laserMaterial("acrylic")!.kerfWidenPerMm * 3).toFixed(3)),
  );
  assert.notEqual(docKerfMm(acrylic), docKerfMm(doc));
});

test("a measured kerf overrides the NUMBER and never the refusal", () => {
  const doc = emptyNestDoc();
  const measured: NestDoc = { ...doc, options: { ...doc.options, kerfOverrideMm: 0.25 } };
  assert.equal(docKerfMm(measured), 0.25);

  // PVC with a hand-typed kerf must still refuse. Ordering the override first would make
  // `kerfOverrideMm` a way to nest a sheet of PVC without the material model ever being consulted —
  // and the nest is the step immediately before the cut.
  const pvc: NestDoc = {
    ...measured,
    stock: { ...doc.stock, materialId: "pvc" },
  };
  assert.throws(() => docKerfMm(pvc), LaserMaterialRefused);
  assert.throws(() => runNest(pvc), /chlorine/);
});

test("an unknown material is refused at parse; a hazardous one is refused at the machine", () => {
  const raw = plain(emptyNestDoc());
  raw.stock.materialId = "plywod";
  assert.throws(() => readNestDoc(raw), /is not a material this build knows/);

  // A hazardous material PARSES on purpose. Refusing to open the file would leave the person holding a
  // document they cannot correct; the refusal belongs on the path to the machine, where it carries the
  // sentence about chlorine.
  raw.stock.materialId = "pvc";
  const parsed = readNestDoc(raw);
  assert.equal(parsed.stock.materialId, "pvc");
  assert.throws(() => docKerfMm(parsed), LaserMaterialRefused);
});

// ─── The override tables ────────────────────────────────────────────────────────────────────────────

const withOverrides = (overrides: unknown) => {
  const raw = plain(emptyNestDoc());
  raw.overrides = overrides;
  return () => readNestDoc(raw);
};

test("a malformed override patch is refused — and the control: a valid one parses", () => {
  // The control first, so a green test here cannot mean "the parser rejects everything".
  const valid = withOverrides({
    layers: { "#ff0000": { operation: "cut", powerPct: 60 } },
    parts: { plate: { passes: 2 } },
    paths: { "plate/hole:0": { feedMmMin: 400 }, "plate/mark:1": { dpi: 500 } },
  })();
  assert.equal(valid.overrides.layers!["#ff0000"]!.powerPct, 60);
  assert.equal(valid.overrides.paths!["plate/hole:0"]!.feedMmMin, 400);

  // Out of range: 250% of a tube's rating is not a number a machine can be handed.
  assert.throws(withOverrides({ layers: { "#ff0000": { powerPct: 250 } } }), /powerPct/);
  // Not an operation this vocabulary has.
  assert.throws(withOverrides({ layers: { "#ff0000": { operation: "vaporise" } } }), /operation/);
  // Half a pass is not a pass.
  assert.throws(withOverrides({ parts: { plate: { passes: 1.5 } } }), /whole number of passes/);
  // A feed that is not a number at all.
  assert.throws(withOverrides({ parts: { plate: { feedMmMin: "fast" } } }), /must be a number/);
  // A table that is not a table.
  assert.throws(withOverrides({ layers: [] }), /overrides\.layers must be an object/);
  assert.throws(withOverrides("none"), /overrides must be an object/);
});

test("a path override key must address a path", () => {
  assert.equal(
    withOverrides({ paths: { "plate/outline": { passes: 3 } } })().overrides.paths![
      "plate/outline"
    ]!.passes,
    3,
  );
  // `hole:x` names nothing, so its parameters would silently apply to nothing.
  assert.throws(withOverrides({ paths: { "plate/hole:x": { passes: 3 } } }), /must be "<partId>/);
  assert.throws(withOverrides({ paths: { plate: { passes: 3 } } }), /must be "<partId>/);
  assert.throws(withOverrides({ paths: { "/outline": { passes: 3 } } }), /must be "<partId>/);
});

test("a pathLayers key naming a path the part does not have is refused", () => {
  const raw = plain(
      docWith([{ id: "p", label: "P", outline: square(40), holes: [inner(5, 10)], quantity: 1 }]),
  );
  // hole:0 exists.
  raw.parts[0].pathLayers = { "hole:0": "#0000ff" };
  assert.equal(readNestDoc(raw).parts[0]!.pathLayers!["hole:0"], "#0000ff");
  // hole:1 does not, and its layer would colour nothing.
  raw.parts[0].pathLayers = { "hole:1": "#0000ff" };
  assert.throws(() => readNestDoc(raw), /the part has 1 holes/);
});

// ─── The cascade, reached from the document ─────────────────────────────────────────────────────────

test("resolveDocBeam looks a path up by the layer its part carried", () => {
  const doc: NestDoc = {
    ...docWith([
      {
        id: "plate",
        label: "Plate",
        outline: square(40),
        marks: [inner(5, 10)],
        quantity: 1,
        layer: "#ff0000",
        pathLayers: { "mark:0": "#0000ff" },
      },
    ]),
    overrides: {
      layers: { "#ff0000": { powerPct: 55 }, "#0000ff": { operation: "engrave", dpi: 500 } },
    },
  };

  const outline = resolveDocBeam(doc, "plate", "outline");
  assert.equal(outline.settings.operation, "cut", "an outline is what frees the part");
  assert.equal(outline.settings.powerPct, 55);
  assert.equal(outline.from.powerPct, "layer");

  // The mark is on its OWN layer, so it gets that layer's operation — not the part's.
  const mark = resolveDocBeam(doc, "plate", "mark:0");
  assert.equal(mark.settings.operation, "engrave");
  assert.equal(mark.dpi, 500);
  assert.notEqual(mark.settings.powerPct, 55);

  // The control: with the per-path layer removed, the same mark falls back to the part's layer — and
  // to `score`, which is what a mark defaults to. A mark defaulted to `cut` severs a fold line.
  const plain: NestDoc = {
    ...doc,
    parts: [{ ...doc.parts[0]!, pathLayers: undefined }],
  };
  const fallen = resolveDocBeam(plain, "plate", "mark:0");
  assert.equal(fallen.settings.operation, "score");
  assert.equal(fallen.settings.powerPct, 55);
  assert.equal(fallen.from.operation, "stock");
});

test("resolveDocBeam refuses a part id the document does not have", () => {
  assert.throws(() => resolveDocBeam(emptyNestDoc(), "ghost", "outline"), /no part "ghost"/);
});
