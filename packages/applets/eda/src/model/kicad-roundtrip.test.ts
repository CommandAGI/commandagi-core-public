/**
 * LEGACY ROUND-TRIP FIDELITY, ON A REAL BOARD — the hard requirement W5 could most easily have broken.
 *
 * > "i think spice-specific and other trad shit shold be supported for legacy industry adoption
 * > convenience, but we should not build our DNA around it."
 *
 * `EdaCopper` is deleted and a net's copper is a set of CONDUCTOR NODES bound by an edge. That is a
 * change to the one thing standing between a KiCad user and this editor, so it is checked against a
 * board nobody here wrote: `__fixtures__/interf_u.kicad_pcb`, a KiCad demo, downloaded unmodified,
 * with 25 footprints, 174 nets, 731 segments, 84 vias and a zone. See that directory's README.
 *
 * ── WHY THE COUNTS ARE TALLIED FROM THE FILE'S OWN TEXT ──────────────────────────────────────────
 *
 * "A test written from current output locks the bug in." Asserting `731` because the importer said
 * `731` would certify whatever it does. So the expected counts are read out of the ORIGINAL file by
 * a regex over its raw s-expressions — a second derivation that shares no code with the importer —
 * and an INDEPENDENT third one was run once and recorded: `kiutils`, an MIT Python parser that models
 * the real KiCad schema, reads the original and the export as the same board. The note names the
 * script.
 *
 * ── AND WHY IDENTITY IS ASSERTED UP TO BINDING ORDER ─────────────────────────────────────────────
 *
 * `exportKicadPcb` writes footprints sorted by reference designator, so a net's `pins` fan-in comes
 * back in a different ORDER than it went out. That is a set, and it was true before this package
 * (measured on this same file at `7693a15`: 41 of 200 nodes differed, all of them nets, all of them
 * only in binding order). It is stated here rather than papered over, and the copper bindings are
 * compared in ORDER — because they are one, and because a reordering there is what this package's
 * own natural-sort fix exists to prevent.
 */

import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { importKicad } from "./kicad-import";
import { exportKicadPcb } from "./kicad-export";
import {
  COPPER_PORT,
  conductorNets,
  documentNetlist,
  readConductors,
  readNets,
  readParts,
} from "./circuit";

import { wiresInto, literals, setVariadicBindings } from "@commandagi/document/graph";
const BOARD = readFileSync(
  fileURLToPath(new URL("./__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);

/** How many top-level `(tag …)` forms the raw text carries. Shares no code with the importer. */
function countForms(text: string, tag: string): number {
  return text.split("\n").filter((line) => line.trim().startsWith(`(${tag} `) || line.trim() === `(${tag}`)
    .length;
}

const ORIGINAL = {
  segments: countForms(BOARD, "segment"),
  vias: countForms(BOARD, "via"),
  zones: countForms(BOARD, "zone"),
  footprints: countForms(BOARD, "footprint"),
};

test("the fixture really is the board the README describes — measured, not assumed", () => {
  // If this file is ever replaced, every count below moves with it and the tests stay honest.
  assert.equal(ORIGINAL.footprints, 25);
  assert.equal(ORIGINAL.segments, 731);
  assert.equal(ORIGINAL.vias, 84);
  assert.equal(ORIGINAL.zones, 1);
});

test("CLAUSE 2 — a real KiCad board imports, and its copper becomes CONDUCTORS", () => {
  const { graph, report } = importKicad({ pcbText: BOARD }, { id: "interf_u" });

  assert.equal(readParts(graph).length, 25, "every footprint became a part");
  const conductors = readConductors(graph);
  const byKind = (kind: string) => conductors.filter((c) => c.params.kind === kind).length;
  assert.equal(byKind("run"), ORIGINAL.segments, "every segment is a run");
  assert.equal(byKind("via"), ORIGINAL.vias, "every via is a barrel");
  assert.equal(byKind("pour"), ORIGINAL.zones, "every zone is a pour");
  assert.equal(byKind("arc"), 0, "this board has no arcs");
  assert.equal(conductors.length, ORIGINAL.segments + ORIGINAL.vias + ORIGINAL.zones);

  // THE POUR IS MODELLED, NOT CARRIED. Its outline, its layers and its net are fields; only the fill
  // settings the native model does not describe ride as `foreign`.
  const pour = conductors.find((c) => c.params.kind === "pour")!;
  assert.equal(pour.params.kind, "pour");
  if (pour.params.kind !== "pour") return;
  assert.ok(pour.params.points.length >= 3, "a pour has a boundary");
  assert.ok(pour.params.layers.length >= 1, "and the layers it fills");

  // Nothing is silently dropped: every unmodelled form is named in the report.
  assert.ok(report.carried.some((c) => c.where === "pour"), "the zone's leftovers are reported");
});

test("CLAUSE 2 — the net a conductor is on is an EDGE, and every conductor keeps one", () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const netOf = conductorNets(graph);
  const conductors = readConductors(graph);
  const unbound = conductors.filter((c) => !netOf.has(c.node.id));

  // This board routes everything, so nothing is on net 0 — and the MUST-FAIL half is that the map is
  // not simply empty: 816 conductors are on a named net.
  assert.equal(unbound.length, 0, "every conductor on this board is on a net");
  assert.equal(netOf.size, conductors.length);
  assert.ok(new Set(netOf.values()).size > 100, "and they are spread over the board's nets");
});

test("CLAUSE 2 — it exports back to a `.kicad_pcb`, with the same copper on the same nets", () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const out = exportKicadPcb(graph);
  assert.ok(out, "a board document exports a board");
  if (!out) return;

  assert.equal(countForms(out, "segment"), ORIGINAL.segments);
  assert.equal(countForms(out, "via"), ORIGINAL.vias);
  assert.equal(countForms(out, "zone"), ORIGINAL.zones);
  assert.equal(countForms(out, "footprint"), ORIGINAL.footprints);

  // THE NET CODE IS ON EVERY COPPER FORM. A conductor written with `(net 0)` is copper KiCad shows as
  // belonging to nothing, which is the exact failure mode "drop a zone's net" produces — and it is a
  // NET difference, invisible to any geometric comparison.
  const zeroNet = out.split("\n").filter((l) => /^\s*\(segment/.test(l)).length;
  void zeroNet;
  assert.equal((out.match(/\(net 0\)/g) ?? []).length, 0, "no conductor lost its net");
  assert.ok(out.includes("(net_name "), "the zone carries its net NAME as well as its code");
});

test("CLAUSE 2 — native → KiCad → native is IDENTITY for everything modelled", () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const out = exportKicadPcb(graph)!;
  const { graph: again } = importKicad({ pcbText: out }, { id: "interf_u" });

  assert.deepEqual(Object.keys(again.nodes).sort(), Object.keys(graph.nodes).sort(), "same nodes");

  // Every conductor node, whole: geometry, width, layer, uuid, and the kind.
  assert.deepEqual(
    readConductors(again).map((c) => [c.node.id, c.params]),
    readConductors(graph).map((c) => [c.node.id, c.params]),
    "every conductor survives the round trip byte-for-byte",
  );

  // Every net's COPPER binding list, IN ORDER.
  const copperOf = (g: typeof graph) =>
    readNets(g).map((n) => [n.name, wiresInto(n.node, COPPER_PORT).map((b) => b.node)]);
  assert.deepEqual(copperOf(again), copperOf(graph), "and each net owns the same conductors");

  // And the netlist itself, as a SET per net — the binding order is presentation (see the header).
  const wiring = (g: typeof graph) =>
    documentNetlist(g)
      .nets.map((n) => `${n.name}: ${n.nodes.map((x) => `${x.ref}.${x.pin}`).sort().join(",")}`)
      .sort();
  assert.deepEqual(wiring(again), wiring(graph));
});

test("MUST-FAIL CONTROL — the identity check can SEE a conductor whose net was dropped", () => {
  // Without this, "deepEqual of two things the same code produced" is a tautology. Take the real
  // board, cut ONE net's copper bindings, and the comparison above must fail — as a NET difference,
  // with the geometry untouched and every count still right.
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const victim = readNets(graph).find((n) => wiresInto(n.node, COPPER_PORT).length > 0)!;
  const cut = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [victim.node.id]: setVariadicBindings(graph, victim.node.id, COPPER_PORT, []).nodes[victim.node.id]!,
    },
  };

  const out = exportKicadPcb(cut)!;
  // THE GEOMETRY IS IDENTICAL — every count still matches, which is why a geometric diff is not a
  // test of this at all.
  assert.equal(countForms(out, "segment"), ORIGINAL.segments);
  assert.equal(countForms(out, "via"), ORIGINAL.vias);
  assert.equal(countForms(out, "zone"), ORIGINAL.zones);
  // …and the difference is a NET: that copper now belongs to nothing.
  assert.ok((out.match(/\(net 0\)/g) ?? []).length > 0, "the orphaned copper is written on net 0");

  const { graph: again } = importKicad({ pcbText: out }, { id: "interf_u" });
  assert.notDeepEqual(
    readNets(again).map((n) => [n.name, wiresInto(n.node, COPPER_PORT).length]),
    readNets(graph).map((n) => [n.name, wiresInto(n.node, COPPER_PORT).length]),
    "the round-trip comparison detects it",
  );
});

test("MUST-FAIL CONTROL — a POUR's net is carried in two places, and both must survive", () => {
  // A zone states its net as a CODE and as a NAME. KiCad reads the code; a human reads the name; a
  // renamed net that updated only one of them produces a board that looks right in the editor and
  // wrong in the file. The pour is the only conductor with this shape, which is why it gets its own
  // control.
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const out = exportKicadPcb(graph)!;
  const zone = out.slice(out.indexOf("(zone"));
  const code = /\(net (\d+)\)/.exec(zone);
  const name = /\(net_name "([^"]*)"\)/.exec(zone);
  assert.ok(code && Number(code[1]) > 0, "the pour keeps a real net code");
  assert.ok(name && name[1], "and the net's NAME");

  const netOf = conductorNets(graph);
  const pour = readConductors(graph).find((c) => c.params.kind === "pour")!;
  assert.equal(netOf.get(pour.node.id), name![1], "and both agree with the document's own binding");
});

/* ── CLAUSE 3: THE FILL RESULT IS NOT IN THE DOCUMENT ────────────────────────────────────────────── */

test("CLAUSE 3 — a zone's FILL RESULT does not enter the document, and the drop is REPORTED", () => {
  // MEASURED, not asserted from current output: the original file's own text says how many
  // `filled_polygon` forms this zone has, and the report has to name exactly that many. Reading the
  // count off the importer would certify whatever it did.
  const inFile = (BOARD.match(/\(filled_polygon\b/g) ?? []).length;
  assert.ok(inFile > 0, "the fixture zone really is filled — otherwise this test proves nothing");

  const { graph, report } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const pour = readConductors(graph).find((c) => c.params.kind === "pour")!;
  const foreign = (pour.params as { foreign?: unknown[] }).foreign ?? [];

  // The zone's SETTINGS still ride — `foreign` is not empty, so this is not passing by deleting it.
  assert.ok(foreign.length > 0, "a zone's unmodelled fill SETTINGS still ride verbatim");
  const tags = foreign.map((n) => {
    const first = (n as { items: { v?: string }[] }).items[0];
    return first?.v ?? "";
  });
  for (const derived of ["filled_polygon", "filled_segments", "fill_segments"]) {
    assert.ok(!tags.includes(derived), `the document must not carry \`${derived}\`; got ${tags}`);
  }
  assert.ok(tags.includes("hatch") && tags.includes("min_thickness"), "settings survive");

  // AND THE DROP IS NAMED. A drop that is not reported is a lossy round-trip pretending otherwise.
  const row = report.dropped.find((d) => d.tag === "filled_polygon");
  assert.ok(row, `the report names no filled_polygon drop; got ${JSON.stringify(report.dropped)}`);
  assert.equal(row.count, inFile, "and it names how many, tallied from the ORIGINAL file's text");
  assert.equal(row.where, "pour");
  assert.match(row.why, /stale/);
});

test("CLAUSE 3 — the exported zone is one a real KiCad opens and fills: outline, layers, net", () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const out = exportKicadPcb(graph)!;
  const zone = out.slice(out.indexOf("(zone"), out.indexOf("(zone") + 4000);

  // Everything KiCad needs to RE-fill it: the outline it was drawn with, the layer, and the net.
  assert.match(zone, /\(polygon/, "the author's outline");
  assert.match(zone, /\(pts/);
  assert.match(zone, /\(net \d+\)/);
  assert.match(zone, /\(net_name /);
  assert.match(zone, /\(hatch/, "and the fill settings it was authored with");
  // …and NOT the stale result. The size difference is the point: 1.4 MB of derived geometry.
  assert.ok(!out.includes("(filled_polygon"), "no stale fill result is re-emitted");
});

test("MUST-FAIL CONTROL — the drop check can SEE a fill result that got back in", () => {
  // Without this, "no filled_polygon in the output" is satisfied by an importer that read no zone at
  // all. Re-import the EXPORT: the zone is still there, still on its net, still with its outline —
  // so the absence above is a DROP and not an omission.
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const out = exportKicadPcb(graph)!;
  const { graph: again, report } = importKicad({ pcbText: out }, { id: "interf_u" });

  const pour = readConductors(again).find((c) => c.params.kind === "pour");
  assert.ok(pour, "the zone survived the round trip");
  assert.equal(pour.params.kind === "pour" && pour.params.points.length, 4, "with its outline");
  // Second pass has nothing left to drop, which is what makes the first pass's count meaningful.
  assert.equal(report.dropped.length, 0, "and there is nothing left to drop the second time");
});

/**
 * ── THE DOCUMENT BY VALUE, WHICH IS THE ONLY PLACE THE DROP CAN BE CHECKED ────────────────────────
 *
 * Every test above reads the POUR's own `foreign` list, and the guard's rule 6 greps
 * `app-eda/src/model` for the tag NAME. Both are blind to the failure that actually happens: a fill
 * result entering the document as part of some OTHER carried form, where nothing names it and it is
 * present only as bytes.
 *
 * Two measured demonstrations, both of ordinary KiCad, neither adversarial:
 *
 *   a) drop `"zone"` from `BOARD_MODELLED` and every zone rides whole as a board-level `foreign`
 *      form. All 23 `filled_polygon` come back — graph JSON 1,132,190 → 2,532,336 bytes — while
 *      `report.dropped` still announces 23 dropped. The document and its own account of itself
 *      disagree, and every static check scores `ok`.
 *   b) a KiCad FOOTPRINT may legally contain a `(zone …)`. `zone` is not in `FOOTPRINT_MODELLED` and
 *      `childrenOf(root, "zone")` walks the ROOT's children only, so that zone — fills and all —
 *      landed in `EdaPartParams.foreign`.
 *
 * So the assertion is on the SERIALISED DOCUMENT: not "the pour does not list the tag" but "the tag
 * does not occur". A rule about a value has to be checked against the value.
 */
const DERIVED_TAGS = ["filled_polygon", "filled_segments", "fill_segments"];

/**
 * Every derived-copper FORM reachable anywhere in the document, found by SHAPE.
 *
 * Not a substring search on the serialised graph: the import REPORT is stored in the document and
 * names `filled_polygon` in its `dropped` rows, which is the drop being reported rather than the
 * fill result being carried. A grep cannot tell those apart — it counted the report as a violation
 * and would equally have counted a comment. So the walk asks the question the rule actually asks:
 * is there an s-expression list whose HEAD is one of these tags?
 */
function derivedFormsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const v of value) derivedFormsIn(v, out);
    return out;
  }
  if (value === null || typeof value !== "object") return out;
  const items = (value as { items?: unknown }).items;
  if (Array.isArray(items)) {
    const first = items[0] as { v?: unknown } | undefined;
    if (typeof first?.v === "string" && DERIVED_TAGS.includes(first.v)) out.push(first.v);
  }
  for (const v of Object.values(value as Record<string, unknown>)) derivedFormsIn(v, out);
  return out;
}

test("CLAUSE 3 — no derived-copper FORM occurs anywhere in the document, by value", () => {
  const { graph, report } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  assert.deepEqual(
    derivedFormsIn(graph),
    [],
    "the document carries a fill result BY VALUE — a form nothing in it names",
  );
  // …and the report's total agrees with the FILE's own text, so "0 in the document" cannot be
  // satisfied by an importer that read no zone at all.
  const inFile = DERIVED_TAGS.reduce(
    (a, tag) => a + (BOARD.match(new RegExp(`\\(${tag}\\b`, "g")) ?? []).length,
    0,
  );
  const reported = report.dropped.reduce((a, d) => a + d.count, 0);
  assert.ok(inFile > 0, "the fixture really contains fill results");
  assert.equal(reported, inFile, "the report accounts for every one of them");
});

test("CLAUSE 3 — a fill result inside a FOOTPRINT is dropped too, and reported", () => {
  // A footprint-embedded zone is ordinary KiCad, and it takes the path `FOOTPRINT_MODELLED` does not
  // model — so before the drop was made recursive, this landed verbatim in `EdaPartParams.foreign`
  // while `report.dropped` named only the board-level pour.
  const at = BOARD.indexOf("(footprint ");
  assert.ok(at > 0, "the fixture has footprints");
  const eol = BOARD.indexOf("\n", at) + 1;
  const injected =
    BOARD.slice(0, eol) +
    `    (zone (net 0) (net_name "") (layer "F.Cu") (hatch edge 0.5)\n` +
    `      (polygon (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)))\n` +
    `      (filled_polygon (layer "F.Cu") (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)))\n` +
    `    )\n` +
    BOARD.slice(eol);

  const { graph, report } = importKicad({ pcbText: injected }, { id: "interf_u" });
  assert.deepEqual(derivedFormsIn(graph), [], "a fill result inside a footprint is still a fill result");
  const inFile = (injected.match(/\(filled_polygon\b/g) ?? []).length;
  const reported = report.dropped.reduce((a, d) => a + d.count, 0);
  assert.equal(reported, inFile, "and every one is accounted for, including the footprint's");
  // MUST-FAIL CONTROL — the injection really did reach the footprint's carried forms, so a silent
  // "0 occurrences" cannot be the parser having ignored it.
  const zoneRow = report.carried.find((c) => c.tag === "zone" && c.where.startsWith("part "));
  assert.ok(zoneRow, `the footprint's zone was carried; got ${JSON.stringify(report.carried)}`);
});

test("a pad's angle in a board file is its angle on the board: the part holds it in the footprint, the export adds the footprint's", async () => {
  // interf_u's DIP-20 footprints sit at 90°, and KiCad writes each of their pads `(at x y 90)`.
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const { projectBoard } = await import("../lib/model/board-view");
  const dip = readParts(graph).find((p) => p.params.footprint === "interf_u:DIP-20_W7.62mm" && p.params.placement?.rot === 90)!;
  assert.ok(dip, "a DIP-20 at 90° is on the board");
  assert.ok(dip.params.pins.every((p) => !p.pad!.at.rot), "in the footprint, the pads are not turned");
  const view = projectBoard(graph).footprints().find((f) => f.ref === dip.params.ref)!;
  assert.ok(view.pads.every((p) => p.rot === 90), "on the board, each pad is at 90°, as KiCad drew it");
  const { parse, childrenOf, child, serialize } = await import("../lib/core/sexpr");
  const fp = childrenOf(parse(exportKicadPcb(graph)!), "footprint").find((f) =>
    childrenOf(f, "property").some((p) => serialize(p).includes(`"Reference" "${dip.params.ref}"`)),
  )!;
  const pad2 = childrenOf(fp, "pad").find((p) => serialize(p).startsWith('(pad "2"'))!;
  assert.equal(serialize(child(pad2, "at")!).trim(), "(at 0 2.54 90)", "the export writes the pad's angle on the board");
});
