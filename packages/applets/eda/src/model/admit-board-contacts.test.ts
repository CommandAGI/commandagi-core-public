/**
 * ADMISSION, ON A REAL BOARD — `EdaConductorTerminal` replacing the `eda.net` `copper` fan-in for a
 * genuinely fresh import (`importLooseEdaBytes`), while `importKicad` itself stays pure.
 *
 * See `docs/records/decisions/2026-09-03-a-conductor-declares-the-terminals-it-binds-so-an-authored-sheet-
 * can-carry-copper.md` and `admitBoardContacts`'s own comment (`conductor-bindings.ts`).
 */
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { importKicad } from "./kicad-import";
import { admitBoardContacts } from "./conductor-bindings";
import { importLooseEdaBytes } from "./package";
import { COPPER_PORT, conductorNets, readConductors, readNets } from "./circuit";

import { wiresInto, literals } from "@commandagi/document/graph";
const BOARD = readFileSync(
  fileURLToPath(new URL("./__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);

test("importKicad stays pure: a direct import carries no admitted terminals, only the fan-in", () => {
  const { graph } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const conductors = readConductors(graph);
  assert.ok(
    conductors.every((c) => !("terminals" in c.params) || !c.params.terminals?.length),
    "importKicad never admits — that is a separate, explicit step",
  );
  // The fan-in is exactly what the un-admitted graph relies on: every non-via, non-zero-net
  // conductor still resolves through it.
  const netOf = conductorNets(graph);
  const unbound = conductors.filter((c) => !netOf.has(c.node.id));
  assert.equal(unbound.length, 0);
});

test("admitBoardContacts gives every conductor on a real board its own declared terminals", () => {
  const { graph: fresh } = importKicad({ pcbText: BOARD }, { id: "interf_u" });
  const admitted = admitBoardContacts(fresh);
  const conductors = readConductors(admitted);

  const runsAndArcs = conductors.filter((c) => c.params.kind === "run" || c.params.kind === "arc");
  const undeclared = runsAndArcs.filter((c) => !(c.params as { terminals?: unknown[] }).terminals?.length);

  // A run/arc with NO admitted terminal of its own is legitimate only as a run-to-run cluster's
  // AUTHORITY (see admitBoardContacts's own comment) — the one member every OTHER member of a
  // coincident, via-less junction points at. Every such conductor must therefore be the TARGET of at
  // least one other conductor's own "run" terminal; anything else would be a genuinely orphaned
  // point admission silently failed to connect.
  const referencedAsRunTarget = new Set<string>();
  for (const c of runsAndArcs)
    for (const t of (c.params as { terminals?: { run?: string }[] }).terminals ?? [])
      if (t.run) referencedAsRunTarget.add(t.run);
  const orphaned = undeclared.filter((c) => !referencedAsRunTarget.has(c.node.id));
  assert.deepEqual(
    orphaned.map((c) => c.node.id),
    [],
    "every undeclared run/arc is a cluster authority something else points at",
  );
  assert.ok(undeclared.length > 0, "this board really does have via-less junctions to authority-select");

  // Pours are deliberately never admitted (see admitBoardContacts's own comment) — their net still
  // rides on the fan-in, unstripped.
  const pours = conductors.filter((c) => c.params.kind === "pour");
  assert.ok(pours.length > 0, "the fixture really does carry a zone");
  for (const pour of pours) assert.equal((pour.params as { terminals?: unknown[] }).terminals, undefined);

  // The fan-in is deleted for exactly the conductors admission resolved with their OWN declared
  // terminal, and survives for the rest (a cluster authority, the pour, and any via — a via never
  // carries its own terminal).
  const fanIn = new Set<string>();
  for (const net of readNets(admitted))
    for (const b of wiresInto(net.node, COPPER_PORT)) fanIn.add(b.node);
  const declared = runsAndArcs.filter((c) => (c.params as { terminals?: unknown[] }).terminals?.length);
  for (const c of declared) assert.ok(!fanIn.has(c.node.id), `${c.node.id} kept a redundant fan-in`);
  for (const c of undeclared) assert.ok(fanIn.has(c.node.id), `${c.node.id} lost its only remaining answer`);
  for (const pour of pours) assert.ok(fanIn.has(pour.node.id), "the pour's fan-in is the answer it rides on");

  // ADMISSION AGREES WITH THE FILE'S OWN NET NUMBER, ALWAYS — the whole point of net-matching rather
  // than net-deriving. Compare against the un-admitted (fan-in-only) resolution, conductor for
  // conductor.
  const beforeNets = conductorNets(fresh);
  const afterNets = conductorNets(admitted);
  for (const c of conductors)
    assert.equal(afterNets.get(c.node.id), beforeNets.get(c.node.id), `${c.node.id} net changed`);
  assert.equal(afterNets.size, beforeNets.size);
});

test("a fresh import through the real entry point (importLooseEdaBytes) is admitted", async () => {
  const doc = await importLooseEdaBytes(new TextEncoder().encode(BOARD), "interf_u.kicad_pcb");
  const conductors = readConductors(doc);
  const runsAndArcs = conductors.filter((c) => c.params.kind === "run" || c.params.kind === "arc");
  const declared = runsAndArcs.filter((c) => (c.params as { terminals?: unknown[] }).terminals?.length);
  assert.ok(
    declared.length > runsAndArcs.length / 2,
    "the entry point real users cross admits most of the board, unlike a bare importKicad call",
  );
  const netOf = conductorNets(doc);
  assert.equal(
    conductors.filter((c) => !netOf.has(c.node.id)).length,
    0,
    "and every conductor still resolves a net, admitted directly or through the fallback",
  );
});

test("a run-to-run junction with no via and no pad still admits, through the AUTHORITY convention", () => {
  // A single trace bent twice, drawn as three abutting KiCad `segment`s sharing coincident
  // endpoints — no via at either joint, exactly the case a real board's corner produces.
  const pcb = `(kicad_pcb (version 20221018) (generator pcbnew)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
  (net 0 "")
  (net 1 "SIG")
  (footprint "Test:Pad" (layer "F.Cu") (at 0 0)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "SIG")))
  (footprint "Test:Pad" (layer "F.Cu") (at 30 10)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "SIG")))
  (segment (start 0 0) (end 10 10) (width 0.2) (layer "F.Cu") (net 1))
  (segment (start 10 10) (end 20 0) (width 0.2) (layer "F.Cu") (net 1))
  (segment (start 20 0) (end 30 10) (width 0.2) (layer "F.Cu") (net 1))
)`;
  const { graph } = importKicad({ pcbText: pcb }, { id: "junction" });
  const admitted = admitBoardContacts(graph);
  const netOf = conductorNets(admitted);
  const conductors = readConductors(admitted);
  assert.equal(conductors.length, 3);
  for (const c of conductors) assert.equal(netOf.get(c.node.id), "SIG", `${c.node.id} did not resolve`);
});
