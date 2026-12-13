// THE EXCHANGE OUTPUTS OF A BOARD'S LAYERS — what ODB++ and IPC-2581 hold, read back.
//
// The defect these hold: ODB++ was written for the copper layers only, so a fabricator got no silkscreen, no mask and
// no paste, and IPC-2581 carried the stackup and the parts with no layer features at all, so no copper. Each file is
// read back here and compared with the board the view states: every pad of a mask layer, every drawing and text of a
// silkscreen, every track of its net, in IPC-2581's Y-up frame (KiCad's Y negated, as KiCad's own exporter writes it).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/export/layer-outputs.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { importedBoard } from "../../model/kicad-raw.test-util";
import type { BoardView } from "../model/board-view";
import { exportOdbpp } from "./odbpp";
import { exportIpc2581 } from "./ipc2581";
import { textOmissions } from "./gerber";

/** A 40 x 20 mm board in code: two pads, one with a 0.1 mm solder mask margin, a track, an outline, a silk line and a
 *  silk text. */
const BOARD = `(kicad_pcb (version 20221018) (generator pcbnew)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user) (37 "F.SilkS" user) (39 "F.Mask" user) (35 "F.Paste" user))
  (net 0 "") (net 1 "SIG")
  (footprint "Test:Pad" (layer "F.Cu") (at 0 0)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste") (solder_mask_margin 0.1) (net 1 "SIG")))
  (footprint "Test:Pad2" (layer "F.Cu") (at 30 0)
    (pad "1" smd rect (at 0 0) (size 2 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "SIG")))
  (segment (start 0 0) (end 30 0) (width 0.25) (layer "F.Cu") (net 1))
  (gr_line (start 0 -10) (end 40 -10) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 40 -10) (end 40 10) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 40 10) (end 0 10) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 0 10) (end 0 -10) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 1 1) (end 5 1) (layer "F.SilkS") (width 0.15))
  (gr_text "PANEL A" (at 10 5) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
)`;

const board = (text = BOARD) => importedBoard(text);
const files = (doc: BoardView) => new Map(exportOdbpp(doc).map((f) => [f.name, f.content]));
const records = (text: string, kind: string) => text.split("\n").filter((l) => l.startsWith(`${kind} `));

/** A real KiCad demo board: 25 footprints, silk drawings and texts, mask and paste pads (unmodified). */
const realBoard = () =>
  importedBoard(readFileSync(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url), "utf8"));

// ── a reader of our own IPC-2581, so a test never trusts the writer's text with a regular expression ──────────────
interface El {
  tag: string;
  attrs: Record<string, string>;
  children: El[];
  parent?: El;
}
function parseXml(xml: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [] };
  const stack: El[] = [root];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z0-9_.:-]+)((?:\s+[A-Za-z0-9_.:-]+="[^"]*")*)\s*(\/?)>/g)) {
    const [, closing, tag, attrText, selfClose] = m;
    if (closing) {
      const open = stack.pop();
      assert.equal(open?.tag, tag, `</${tag}> closes <${open?.tag}>`);
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (attrText ?? "").matchAll(/([A-Za-z0-9_.:-]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    const el: El = { tag: tag!, attrs, children: [], parent: stack.at(-1)! };
    stack.at(-1)!.children.push(el);
    if (!selfClose) stack.push(el);
  }
  assert.equal(stack.length, 1, "every element is closed");
  return root;
}
const all = (el: El, tag: string): El[] => el.children.flatMap((c) => (c.tag === tag ? [c, ...all(c, tag)] : all(c, tag)));
const feature = (elf: El, layer: string) => all(elf, "LayerFeature").find((l) => l.attrs.layerRef === layer);

test("ODB++ writes the silkscreen, the mask and the paste, each with that layer's own items", () => {
  const doc = board();
  const odb = files(doc);
  for (const layer of ["f_silks", "b_silks", "f_mask", "b_mask", "f_paste", "b_paste"])
    assert.ok(odb.has(`steps/pcb/layers/${layer}/features`), `${layer} is a layer of the job`);
  const matrix = odb.get("matrix/matrix")!;
  assert.match(matrix, /NAME=f_silks\n\s+POLARITY=POSITIVE\n\s+SIDE=TOP/, "the silkscreen is declared, on its side");
  assert.match(matrix, /TYPE=SOLDERMASK/, "so is the mask");

  // The mask openings are the pads grown by the margin: 1 mm grows to 1.2, the plain 2 x 1 stays as it is.
  const mask = odb.get("steps/pcb/layers/f_mask/features")!;
  assert.deepEqual(records(mask, "P").length, 2, "one flash per pad on the mask");
  const symbols = [...mask.matchAll(/^\$(\d+) (\S+)$/gm)].map((m) => m[2]);
  // A grown opening is a rounded rectangle of the margin, as KiCad 10 grows one.
  assert.deepEqual(symbols, ["rrect1200x1200x100", "rect2000x1000"], "a grown opening keeps its shape and grows by the margin");

  // The silkscreen has the drawing, then the text's strokes in the stroke font, at the drawing's own width.
  const silk = odb.get("steps/pcb/layers/f_silks/features")!;
  assert.ok(silk.includes("L 1 -1 5 -1 0 P 0"), "the silk line is drawn, reflected to ODB++'s Y-up frame");
  assert.ok(records(silk, "L").length > 4, "the text's strokes are drawn too (one record per stroke segment)");
  assert.match(silk, /\$\d+ r150/, "the 0.15 mm width is one round symbol");

  // Nothing of the board's texts is left out of the job now that its layers are written.
  assert.deepEqual(textOmissions(doc, "odbpp"), []);
});

test("IPC-2581 carries each layer's features, a copper run in its net's set, in the Y-up frame", () => {
  const doc = board();
  const xml = exportIpc2581(doc);
  const root = parseXml(xml);
  for (const layer of ["F.Cu", "B.Cu", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Paste", "B.Paste", "Edge.Cuts"])
    assert.ok(feature(root, layer), `${layer} has its features`);

  // The track is in SIG's set, one line, at its own width, and Y is negated (KiCad's y = 0 is 0; the outline's
  // -10 is 10).
  const cu = feature(root, "F.Cu")!;
  const sig = all(cu, "Set").find((s) => s.attrs.net === "SIG");
  assert.ok(sig, "the copper is in the set of the net it belongs to");
  const line = all(sig!, "Line").find((l) => l.attrs.startX === "0" && l.attrs.endX === "30");
  assert.ok(line, "the track is a line from x = 0 to x = 30");
  assert.equal(all(line!, "LineDesc")[0]!.attrs.lineWidth, "0.25");
  const profile = all(root, "Profile")[0]!;
  const ys = all(profile, "PolyStepSegment").map((p) => Number(p.attrs.y));
  assert.ok(ys.includes(10), `the outline's y = -10 is written as 10 (got ${ys.join(",")})`);

  // The mask holds the pads, grown, through the standard primitive the dictionary defines.
  const mask = feature(root, "F.Mask")!;
  const maskPads = all(mask, "Pad");
  assert.equal(maskPads.length, 2, "one pad per opening");
  const primitive = (pad: El) => {
    const id = all(pad, "StandardPrimitiveRef")[0]!.attrs.id;
    return all(root, "EntryStandard").find((e) => e.attrs.id === id)!.children[0]!;
  };
  const grown = primitive(maskPads[0]!);
  assert.deepEqual([grown.tag, grown.attrs.width, grown.attrs.height, grown.attrs.radius], ["RectRound", "1.2", "1.2", "0.1"], "1 mm + 2 x 0.1 mm, its corners rounded by the margin");
  assert.deepEqual([primitive(maskPads[1]!).attrs.width, primitive(maskPads[1]!).attrs.height], ["2", "1"]);
  assert.equal(all(maskPads[0]!, "PinRef")[0]!.attrs.componentRef, "part", "a mask opening names its part's pin");

  // The silkscreen has the drawing, and the text as strokes that name the string they draw.
  const silk = feature(root, "F.SilkS")!;
  assert.ok(all(silk, "Line").some((l) => l.attrs.startX === "1" && l.attrs.startY === "-1"), "the silk line is drawn");
  const text = all(silk, "NonstandardAttribute").find((a) => a.attrs.name === "TEXT");
  assert.equal(text?.attrs.value, "PANEL A");
  const textSet = all(silk, "Set").find((s) => s.attrs.geometryUsage === "TEXT")!;
  assert.ok(all(textSet, "Polyline").length > 4, "the text is strokes, which a reader draws with no font");

  // The outline is drawn as its own layer too, so a viewer finds the board's edge.
  assert.ok(all(feature(root, "Edge.Cuts")!, "Line").length >= 4);
  assert.deepEqual(textOmissions(doc, "ipc2581"), []);
});

test("a real board's silkscreen, mask and paste are written whole, and nothing of its texts is left out", () => {
  const doc = realBoard();
  const odb = files(doc);
  const padsOn = (layer: string) =>
    doc.footprints().flatMap((f) => f.pads).filter((p) => p.size.w > 0 && p.size.h > 0 && p.layers.some((l) => l === layer || l === `*.${layer.split(".")[1]}`));

  let maskPads = 0;
  for (const [layer, file] of [
    ["F.Mask", "f_mask"],
    ["B.Mask", "b_mask"],
    ["F.Paste", "f_paste"],
  ] as const) {
    const expected = padsOn(layer).length;
    maskPads += expected;
    // This demo board carries no paste pads: a layer of the job is there and says what it holds, which may be nothing.
    assert.equal(records(odb.get(`steps/pcb/layers/${file}/features`)!, "P").length, expected, `${file} has every pad of ${layer}`);
  }
  assert.ok(maskPads > 0, "the board has pads on its mask layers to write");

  // The silkscreen: every drawing of it, and the texts, in the job.
  const silkGraphics = [...doc.graphics(), ...doc.footprintGraphics()].filter((g) => g.layer === "F.SilkS");
  const silkTexts = doc.texts().filter((t) => t.layer === "F.SilkS" && !t.hidden && t.text.trim());
  assert.ok(silkGraphics.length > 50 && silkTexts.length > 10, `this board has a silkscreen to write (${silkGraphics.length} drawings, ${silkTexts.length} texts)`);
  const silk = odb.get("steps/pcb/layers/f_silks/features")!;
  const first = silkGraphics.find((g) => g.kind === "line")!;
  const drawn = records(silk, "L").map((l) => l.split(" ").map(Number));
  const [p, q] = first.points;
  assert.ok(
    drawn.some(([, x1, y1, x2, y2]) => Math.abs(x1! - p.x) < 1e-6 && Math.abs(y1! + p.y) < 1e-6 && Math.abs(x2! - q.x) < 1e-6 && Math.abs(y2! + q.y) < 1e-6),
    "a silk drawing is drawn where the board puts it, reflected to ODB++'s Y-up frame",
  );
  assert.ok(records(silk, "L").length > silkGraphics.length, "the silk texts' strokes are drawn after the drawings");

  // The same board in IPC-2581: each layer's pads, and the texts named.
  const root = parseXml(exportIpc2581(doc));
  assert.equal(all(feature(root, "F.Mask")!, "Pad").length, padsOn("F.Mask").length);
  const named = all(feature(root, "F.SilkS")!, "NonstandardAttribute").filter((a) => a.attrs.name === "TEXT").map((a) => a.attrs.value);
  assert.deepEqual(named.sort(), silkTexts.map((t) => t.text).sort(), "each silk text is named by the set that draws it");

  assert.deepEqual(textOmissions(doc, "odbpp"), []);
  assert.deepEqual(textOmissions(doc, "ipc2581"), []);
});

test("a character the stroke font cannot draw is named for both exchange outputs, on the layer it is on", () => {
  const doc = board(BOARD.replace("PANEL A", "R = 10 Ω"));
  for (const output of ["odbpp", "ipc2581"] as const)
    assert.deepEqual(
      textOmissions(doc, output),
      [{ output, what: "text", layer: "F.SilkS", count: 1, texts: ["R = 10 Ω"], characters: ["Ω"] }],
      `${output} draws the text without the character it cannot draw, and says so`,
    );
});
