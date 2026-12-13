// THE BREADBOARD AND THE RESISTOR AS SHIPPED (assets/electronics/prototyping): the board has its
// 830 sockets where the BB830 has them, a resistor placed with its tips over two of them snaps its leads into the
// nearest free sockets it points into, and in the live world its leads bend into them and stay in.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/breadboard.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateSim } from "@commandagi/world/sim.js";
import { parseMaterialsCsv } from "@commandagi/3d-core/engineering";
import type { ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentToSimScene, type BodyGeom } from "./compile";
import { EngineWorld, ensureRapier } from "./engine-world";
import { bodiesById, documentPorts, documentRods, snapLeads, type PlacedDocument } from "../ui/model/rods";
import { openDeclared } from "../ui/model/data-files";

await ensureRapier();
const REPO = new URL("../../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, REPO), "utf8");
const tables = [...parseMaterialsCsv(read("working/home+user-commandagi+global/materials/rods.csv"), "rods.csv"), ...parseMaterialsCsv(read("working/home+user-commandagi+global/materials/engineering.csv"), "engineering.csv")];
const ASSETS = "assets/electronics/prototyping/";
async function file(name: string): Promise<ThreeDDocument> {
  return openDeclared(runCodeSource({ path: name, source: read(ASSETS + name), inputs: {}, files: {} }).graph);
}
const board = await file("Breadboard 830.3d.tsx"), resistor = await file("Resistor 1-4 W axial.3d.tsx");

/** An assembly that places the board at the origin and the resistor with its body at `at`. */
function assembly(at: Vec3, ends?: Record<string, { to: { port: string } }>): { doc: ThreeDDocument; placed: PlacedDocument[] } {
  const place = (id: string, fileName: string, position: Vec3) => ({ id, name: id, type: "externalPart", fileName, path: fileName, importer: "3d", placement: { position, quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" });
  const doc = {
    id: "bench", name: "Bench", units: "mm", planes: {}, parameters: {}, bodyMeta: {}, isAssembly: true,
    features: { bb: place("bb", "Breadboard 830.3d.tsx", [0, 0, 0]), r1: { ...place("r1", "Resistor 1-4 W axial.3d.tsx", at), ...(ends ? { ends } : {}) } },
    dynamics: { activation: { rod: "always" } },
  } as unknown as ThreeDDocument;
  const placed: PlacedDocument[] = [
    { id: "bb", doc: board, placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, bodyOf: { bb: "bb", board: "bb" } },
    { id: "r1", doc: resistor, placement: { position: at, quaternion: [0, 0, 0, 1], scale: 1 }, bodyOf: { r1: "r1", body: "r1" }, ...(ends ? { ends } : {}) },
  ];
  return { doc, placed };
}

test("the breadboard has 830 sockets: 630 in rows a–j of 63, 200 on four rails in groups of five, 2.54 mm apart", () => {
  const ports = documentPorts(board, []);
  assert.equal(ports.length, 830);
  assert.ok(ports.every((p) => p.hold === "insert" && p.depth === 6 && p.retention === 1 && p.body === "board"));
  const at = (ref: string) => ports.find((p) => p.ref === ref)!.at;
  assert.deepEqual(at("a1"), [-78.74, -13.97, 8.5]);
  assert.ok(Math.abs(at("a63")[0] - 78.74) < 1e-9, "column 63 is 62 pitches from column 1");
  assert.ok(Math.abs(at("f1")[1] - at("e1")[1] - 7.62) < 1e-9, "the halves are 0.3\" apart across the channel");
  // A rail's sixth socket is one pitch further than the run of five: the gap between groups.
  assert.ok(Math.abs(at("pb6")[0] - at("pb5")[0] - 2 * 2.54) < 1e-9 && Math.abs(at("pb5")[0] - at("pb4")[0] - 2.54) < 1e-9);
});

test("a resistor whose tips come near two free sockets puts its leads in them, and pulled away it lets them go", () => {
  // Its leads are 10.16 mm apart: over columns 10 and 14 of row e, the body high enough that the tips are 1.5 mm above.
  const x = (-78.74 + 2.54 * 11 + -78.74 + 2.54 * 13) / 2, at: Vec3 = [x, -3.81, 8.5 + 11 + 1.5];
  const { doc, placed } = assembly(at);
  const ports = documentPorts(doc, placed), { rods } = documentRods(doc, placed, ports, bodiesById(["bb", "r1"]));
  const ends = snapLeads(doc, "r1", rods, ports, resistor);
  assert.deepEqual(ends, { leg1: { to: { port: "bb/e11" } }, leg2: { to: { port: "bb/e15" } } });
  // Lifted 10 mm, the leads come out.
  const moved = assembly([at[0], at[1], at[2] + 10], ends as never);
  const ports2 = documentPorts(moved.doc, moved.placed), r2 = documentRods(moved.doc, moved.placed, ports2, bodiesById(["bb", "r1"])).rods;
  assert.equal(snapLeads(moved.doc, "r1", r2, ports2, resistor), undefined);
});

test("in the live world the resistor's leads bend into their sockets and stay in, soldered into its body", () => {
  // Pushed in: its tips 2 mm down sockets e11 and e15, and the body 1 mm off their middle, so the leads must bend.
  const x = -78.74 + 2.54 * 12 + 1, at: Vec3 = [x, -3.81, 8.5 + 11 - 2];
  const { doc, placed } = assembly(at, { leg1: { to: { port: "bb/e11" } }, leg2: { to: { port: "bb/e15" } } });
  const ports = documentPorts(doc, placed), { rods, errors } = documentRods(doc, placed, ports, bodiesById(["bb", "r1"]));
  assert.deepEqual(errors, {});
  const box = (id: string, c: Vec3, h: Vec3): BodyGeom => {
    const v: number[] = [];
    for (const sz of [-1, 1]) for (const sy of [-1, 1]) for (const sx of [-1, 1]) v.push(c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2]);
    const i = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    return { featureId: id, bodyId: id, center: c, radius: Math.hypot(...h), vertices: new Float32Array(v), indices: new Uint32Array(i), isMesh: false };
  };
  // The board fixed, the resistor held where it is placed (a hand holds it): the leads do the bending.
  const geoms = [box("bb", [0, 0, 4.25], [82.55, 27.3, 4.25]), box("r1", at, [3.15, 1.25, 1.25])];
  const withHeld = { ...doc, dynamics: { activation: { rod: "always" as const }, bindings: [{ feature: "bb", solver: "rigid" as const, fixed: true }, { feature: "r1", solver: "rigid" as const, fixed: true }] } };
  const c = documentToSimScene(withHeld, geoms, { phase: "edit", rods, materials: tables });
  validateSim(c.scene as never);
  const world = new EngineWorld(c);
  for (let i = 0; i < 480; i++) world.engine.step();
  const leads = world.frame().rods;
  for (const [lead, col] of [["r1/leg1", 11], ["r1/leg2", 15]] as const) {
    const s = leads[lead]!.strands[0]!, n = s.length / 3, tip: Vec3 = [s[3 * n - 3]!, s[3 * n - 2]!, s[3 * n - 1]!];
    const mouth: Vec3 = [-78.74 + 2.54 * (col - 1), -3.81, 8.5];
    assert.ok(Math.hypot(tip[0] - mouth[0], tip[1] - mouth[1]) < 1e-3, `${lead}'s tip is on socket e${col}'s axis`);
    assert.ok(tip[2] < 8.5 && tip[2] >= 8.5 - 6 - 1e-6, `${lead}'s tip is in the socket, no deeper than it: z ${tip[2]}`);
    assert.ok(Math.hypot(s[0]! - (at[0] + (lead.endsWith("1") ? -2.6 : 2.6)), s[1]! - at[1], s[2]! - at[2]) < 1e-3, `${lead} is still soldered into the body`);
    // It bent: its vertical run is no longer straight (its middle is off the line from its bend to its tip).
    const mid = Math.floor(n * 0.6), bend = 3, along = (s[3 * mid + 2]! - s[3 * bend + 2]!) / (tip[2] - s[3 * bend + 2]!);
    const off = Math.abs(s[3 * mid]! - (s[3 * bend]! + along * (tip[0] - s[3 * bend]!)));
    assert.ok(off > 0.02, `${lead} bends to its socket (${off} mm off straight)`);
  }
  const set = world.engine.particles.find((p) => p.spec.kind === "rod")!.set as unknown as { rod: { attach: { state: string }[] } };
  assert.ok(set.rod.attach.filter((a) => a.state === "inserted").length === 2, "both leads are held in their sockets");
});
