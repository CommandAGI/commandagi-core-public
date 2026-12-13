import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import type { LoadedPart } from "../model/rebuild";
import { transform } from "@commandagi/world/geometry.js";
import { designUnits, withWorldUnits, type Mat4 } from "./designUnits";
import { unitNodeMatrices, type UnitLink } from "./unitLayer";

const apply = (m: Mat4, [x, y, z]: number[]) => [0, 1, 2].map((r) => Math.round(m[r]! * x! + m[4 + r]! * y! + m[8 + r]! * z! + m[12 + r]!));

// A robot of two nodes: a base, and an arm turned about z at 100 mm out (the drawn pose is the home, 0 rad).
const links: UnitLink[] = [
  { node: "base" },
  { node: "arm", parent: "base", joint: { channel: "joints", name: "arm_joint", type: "revolute", axis: [0, 0, 1], origin_mm: [100, 0, 0], home: 0, units: "rad" } },
];

test("a placed scene's unit stands where the scene's placement and its own place put it, turned by radians as the physics turns it (TalOS's aisle in the warehouse, 2026-11-07)", () => {
  const aisle: ThreeDDocument = { ...newDocument(), placements: [{ id: "g1", name: "G1", device: "../../devices/g1/definition.tsx", position: [1000, 0, 0], rotation: Math.PI / 2 }] };
  const ref: ExternalPartRef = { id: "aisle", name: "aisle", type: "externalPart", path: "../demos/aisle/aisle.3d.tsx", fileName: "aisle.3d.tsx", operation: "new", placement: { position: [0, 5000, 0], quaternion: [0, 0, 0, 1], scale: 1 } };
  const warehouse = addFeature(newDocument(), ref);
  const parts = new Map<string, LoadedPart>([[linkedModelCacheKey(ref), { kind: "document", doc: aisle }]]);
  const [g1] = designUnits(warehouse, parts);
  assert.equal(g1!.key, "aisle/g1");
  assert.equal(g1!.scene, "../demos/aisle/aisle.3d.tsx", "a placed scene's unit names its scene: the warehouse's own runs do not move it");
  assert.equal(g1!.device, "../devices/g1/definition.tsx", "its ref read from the scene's folder");
  // Its front (+x of its model) turned 90° to +y, at the scene's 5 m and its own 1 m.
  assert.deepEqual(apply(g1!.matrix, [100, 0, 0]), [1000, 5100, 0]);
  // The 3D service built the scene alone: the page holds its triangles, and the document beside them (the warehouse's
  // first frames drew no unit, 2026-11-07).
  const built: LoadedPart = { kind: "mesh", positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), document: aisle };
  assert.deepEqual(designUnits(warehouse, new Map([[linkedModelCacheKey(ref), built]])).map((u) => u.key), ["aisle/g1"]);
});

test("a run's frame poses the design's own unit: its root from the placement and its joints' angles (the columns physics-run writes)", () => {
  const doc: ThreeDDocument = { ...newDocument(), placements: [{ id: "g1", name: "G1", device: "cloud://home/user-commandagi/global/devices/g1/definition.tsx", position: [0, 0, 0], rotation: 0 }] };
  const [g1] = designUnits(doc, new Map());
  const def = { links, channels: [{ id: "joints", units: "rad" }] };
  const still = unitNodeMatrices(g1!, def, null);
  assert.deepEqual(apply(still.get("arm")!, [200, 0, 0]), [200, 0, 0], "no run: as drawn");
  const fields = ["t", "robot.g1.root.x", "robot.g1.root.y", "robot.g1.root.z", "robot.g1.root.qx", "robot.g1.root.qy", "robot.g1.root.qz", "robot.g1.root.qw", "robot.g1.arm_joint.q"];
  const row = [0.5, 0, 0, 0.75, 0, 0, 0, 1, Math.PI / 2];
  const sim = { fields, row, reality: "simulation" };
  const moved = unitNodeMatrices(g1!, def, sim);
  assert.deepEqual(apply(moved.get("arm")!, [200, 0, 0]), [100, 100, 750], "the arm turned a quarter about its joint, the base raised 0.75 m");
  assert.deepEqual(apply(moved.get("base")!, [0, 0, 0]), [0, 0, 750]);
  const placed = { ...g1!, scene: "../demos/aisle/aisle.3d.tsx" };
  const other = unitNodeMatrices(placed, def, sim);
  assert.deepEqual(apply(other.get("arm")!, [200, 0, 0]), [200, 0, 0], "a placed scene's unit is not moved by this design's run");
  const ofScene = unitNodeMatrices(placed, def, { ...sim, scene: placed.scene });
  assert.deepEqual(apply(ofScene.get("arm")!, [200, 0, 0]), [100, 100, 750], "a run of the scene poses the scene's unit, as it poses its own");
  const ofOther = unitNodeMatrices(placed, def, { ...sim, scene: "../demos/other/other.3d.tsx" });
  assert.deepEqual(apply(ofOther.get("arm")!, [200, 0, 0]), [200, 0, 0], "a run of another scene does not pose it");
  const own = unitNodeMatrices(g1!, def, { ...sim, scene: placed.scene });
  assert.deepEqual(apply(own.get("arm")!, [200, 0, 0]), [200, 0, 0], "a run of a placed scene does not pose the design's own unit of the same id");
});

test("a unit's joint-state stream poses its links with no root in the frame; a simulation's angles do not pose it in a physical run", () => {
  const doc: ThreeDDocument = { ...newDocument(), placements: [{ id: "arm", name: "arm", device: "cloud://home/user-commandagi/global/devices/x/definition.tsx", position: [0, 0, 0], rotation: 0 }] };
  const [arm] = designUnits(doc, new Map());
  const def = { links, channels: [{ id: "joints", units: "rad" }] };
  const started = "2026-11-08T12:00:00.000Z";
  const units = { arm: { joints: [{ t: "2026-11-08T12:00:01.000Z", src: "device", kind: "state", status: "Running", values: { arm_joint: Math.PI / 2 } }, { t: "2026-11-08T12:00:02.000Z", src: "device", kind: "state", status: "unknown" }] } };
  const at = (s: number) => unitNodeMatrices(arm!, def, { fields: ["t"], row: [s], reality: "physical", started, units });
  assert.deepEqual(apply(at(0.5).get("arm")!, [200, 0, 0]), [200, 0, 0], "before its first state: as drawn");
  assert.deepEqual(apply(at(1.5).get("arm")!, [200, 0, 0]), [100, 100, 0], "the recorded quarter turn");
  assert.deepEqual(apply(at(2.5).get("arm")!, [200, 0, 0]), [200, 0, 0], "a lost link's unknown state: as drawn, not the last angle");
  const simulated = unitNodeMatrices(arm!, def, { fields: ["t", "robot.arm.arm_joint.q"], row: [0, Math.PI / 2], reality: "physical" });
  assert.deepEqual(apply(simulated.get("arm")!, [200, 0, 0]), [200, 0, 0], "a physical run takes no simulated angle");
});

test("a world's model draws the world's units where the world places them, tilted as drawn, and a run of the world poses them", () => {
  // The model places its own arm too: the world's unit of that id is the one drawn.
  const model: ThreeDDocument = { ...newDocument(), placements: [{ id: "arm", name: "arm", device: "cloud://home/user-commandagi/global/devices/x/definition.tsx", position: [9000, 0, 0], rotation: 0 }] };
  const where = { position: [1000, 0, 0] as [number, number, number], rotation: Math.PI / 2, tilt_deg: 30 };
  const world = { ref: "world.tsx", units: [{ id: "arm", device: "cloud://home/user-commandagi/global/devices/x/definition.tsx", ...where }] };
  const units = withWorldUnits(designUnits(model, new Map()), world);
  assert.deepEqual(units.map((u) => [u.key, u.scene]), [["world/arm", "world.tsx"]], "one arm: the world's, named by the world's ref");
  const [arm] = units;
  // Where the rule a unit's model is drawn by (world/geometry.js transform: tilt about its x, then heading) puts a
  // point of the model frame: the expected side of each check.
  const drawn = (p: number[]) => Array.from(transform({ positions: [...p, 0, 0, 0, 0, 0, 0], normals: Array(9).fill(0), color: [0, 0, 0] }, where.position, where.rotation, where.tilt_deg).positions.slice(0, 3), (v) => Math.round(v as number));
  for (const p of [[0, 0, 100], [100, 0, 0], [0, 100, 0]]) assert.deepEqual(apply(arm!.matrix, p), drawn(p), `model point ${p}`);
  const def = { links, channels: [{ id: "joints", units: "rad" }] };
  const started = "2026-11-08T13:00:00.000Z";
  const units1 = { arm: { joints: [{ t: "2026-11-08T13:00:01.000Z", src: "device", kind: "state", status: "Running", values: { arm_joint: Math.PI / 2 } }] } };
  const ofWorld = unitNodeMatrices(arm!, def, { fields: ["t"], row: [1.5], reality: "physical", started, units: units1, scene: "world.tsx" });
  assert.deepEqual(apply(ofWorld.get("arm")!, [200, 0, 0]), drawn([100, 100, 0]), "the world's physical run turns the arm a quarter about its joint, in the tilted frame");
  const ofModel = unitNodeMatrices(arm!, def, { fields: ["t"], row: [1.5], reality: "physical", started, units: units1 });
  assert.deepEqual(apply(ofModel.get("arm")!, [200, 0, 0]), drawn([200, 0, 0]), "a run of the model itself does not pose the world's unit");
});

test("a factory's units share one material for each look, and each look's maps are read once, after a model that wears it is drawn", async () => {
  const THREE = await import("three");
  const { UnitLayer } = await import("./unitLayer");
  const host = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  // Two machines in one kit powder coat with its relief map, the second read later than the first.
  const coat = { color: "#27292b", maps: { normal: "cloud://home/user-commandagi/global/factories/kit/maps/relief.png", size: [400, 400] as [number, number] } };
  const panel = { positions: Float32Array.of(0, 0, 0, 100, 0, 0, 0, 100, 0), color: [0.15, 0.16, 0.17], material: coat };
  let release = () => {};
  const later = new Promise<void>((r) => (release = r));
  const reads: string[] = [];
  let reading = () => {};
  const read = new Promise<void>((r) => (reading = r));
  const source = {
    model: async (device: string) => {
      if (device === "b") await later;
      return { meshes: [panel] };
    },
    read: async (ref: string) => {
      reads.push(ref);
      await read;
      return null;
    },
  };
  const layer = new UnitLayer(host, source);
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;
  layer.setUnits([{ key: "a1", id: "a1", device: "a", matrix: [...I] }, { key: "a2", id: "a2", device: "a", matrix: [...I] }, { key: "b1", id: "b1", device: "b", matrix: [...I] }]);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(reads, ["cloud://home/user-commandagi/global/factories/kit/maps/relief.png"], "the first machine drawn has its look's map read, in its colour meanwhile");
  assert.equal(JSON.parse(host.dataset.units!).maps, 1, "one look waits for its maps");
  release();
  reading();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(reads, ["cloud://home/user-commandagi/global/factories/kit/maps/relief.png"], "the second machine in the same coat reads nothing again");
  const materials = new Set<unknown>();
  layer.group.traverse((o) => {
    if ((o as InstanceType<typeof THREE.Mesh>).isMesh) materials.add((o as InstanceType<typeof THREE.Mesh>).material);
  });
  assert.equal(materials.size, 1, "the two machines' meshes are drawn with one material");
  assert.equal(JSON.parse(host.dataset.units!).maps, 0);
  layer.dispose();
});

test("a unit of a person's definition is told to the viewport as a person to draw dressed, a machine's and a placed scene's are not (Factory D's pickers stood as bare white bodies, 2026-11-23)", async () => {
  const { UnitLayer } = await import("./unitLayer");
  const mesh = { name: "body", node: "", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const person = { meshes: [mesh], links: [{ node: "" }], channels: [{ id: "goal", dynamics: { floating: true, look: { bodies: ["masculine"] } } }] };
  const machine = { meshes: [mesh], links: [{ node: "" }], channels: [] };
  const source = { model: async (device: string) => (device.includes("human") ? person : machine) as never };
  const layer = new UnitLayer({ dataset: {} } as unknown as HTMLElement, source);
  const at: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1000, 2000, 0, 1];
  layer.setUnits([
    { key: "pk-1", id: "pk-1", device: "../../devices/human-avatar/definition.tsx", matrix: at },
    { key: "mill", id: "mill", device: "../../devices/mill/definition.tsx", matrix: at },
    { key: "cell/pk-2", id: "pk-2", device: "../../devices/human-avatar/definition.tsx", scene: "cell.3d.tsx", matrix: at },
  ]);
  assert.deepEqual(layer.personUnits().map((u) => u.id), [], "nothing is known to be a person before its definition reads");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(layer.personUnits().map((u) => u.id), ["pk-1"]);
  layer.dispose();
});

test("a printer's replay lays its G-code down on the link the work lies on: beads come with the frame's time, go as it is scrubbed back, ride the bed, and are one draw", async () => {
  const { UnitLayer } = await import("./unitLayer");
  const THREE = await import("three");
  const tri = (name: string) => ({ name, positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0) });
  // A bed-slinger: the bed carries the work toward −y as Y grows, the head goes +x on a gantry that lifts +z.
  const printer = {
    meshes: [{ ...tri("base"), material: { color: "#10243a", emissive: "#3f8fe0", emissiveIntensity: 3 } }, tri("bed"), tri("gantry"), tri("head")],
    links: [
      { node: "base" },
      { node: "bed", parent: "base", joint: { channel: "gcode", name: "y", type: "prismatic", axis: [0, -1, 0], origin_mm: [0, 0, 50], home: 0, units: "mm" } },
      { node: "gantry", parent: "base", joint: { channel: "gcode", name: "z", type: "prismatic", axis: [0, 0, 1], origin_mm: [0, 0, 100], home: 0, units: "mm" } },
      { node: "head", parent: "gantry", joint: { channel: "gcode", name: "x", type: "prismatic", axis: [1, 0, 0], origin_mm: [-100, 0, 50], home: 0, units: "mm" } },
    ],
    channels: [{ id: "gcode", format: "gcode-chat", dir: "duplex", medium: "records" }],
    dynamics: { tool: { node: "head", at_mm: [-100, 0, 50] } },
    process: { print: { filament_mm: 1.75, filament_grade: "PLA", filament_colour: "#e2622b" } },
  };
  const host = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const layer = new UnitLayer(host, { model: async () => printer as never });
  layer.setUnits([{ key: "p", id: "p", device: "printer", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1000, 0, 0, 1] }]);
  await new Promise((r) => setTimeout(r, 0));
  const started = "2026-11-24T00:00:00.000Z", at = (ms: number) => new Date(Date.parse(started) + ms).toISOString();
  // Two beads of 10 mm at Z0.2, a second apart; the state records say where the axes were.
  const line = (ms: number, text: string) => ({ t: at(ms), src: "sim", kind: "command", line: text });
  const state = (ms: number, x: number, y: number, z: number) => ({ t: at(ms), src: "sim", kind: "state", status: "run", values: { x, y, z } });
  const records = [line(0, "G92 E0"), line(0, "G1 X0 Y20 Z0.2 F600"), state(999, 0, 20, 0.2), line(1000, "G1 X10 Y20 E0.4"), state(1999, 10, 20, 0.2), line(2000, "G1 X10 Y30 E0.8"), state(3000, 10, 30, 0.2)];
  const frame = (s: number) => ({ fields: ["t"], row: [s], reality: "simulation", started, units: { p: { gcode: records } } });
  const beads = () => {
    const found: InstanceType<typeof THREE.InstancedMesh>[] = [];
    layer.group.traverse((o) => { if ((o as InstanceType<typeof THREE.InstancedMesh>).isInstancedMesh) found.push(o as InstanceType<typeof THREE.InstancedMesh>); });
    return found;
  };
  assert.equal(beads().length, 0, "no run replayed: nothing is laid");
  // A surface that gives off light is drawn lit (the printer's screen read dark: a unit's `emissive` was not read).
  let lit = 0;
  layer.group.traverse((o) => {
    const m = (o as InstanceType<typeof THREE.Mesh>).material as InstanceType<typeof THREE.MeshStandardMaterial> | undefined;
    if (o.name === "base" && m) lit = m.emissiveIntensity * m.emissive.b;
  });
  assert.ok(lit > 1, "the lit surface gives off its light");
  layer.setFrame(frame(3));
  assert.deepEqual(JSON.parse(host.dataset.deposit!), { units: 1, beads: 2, laid: 2, batches: 1, far: 0, triangles: 56 });
  const [mesh] = beads();
  assert.equal(mesh!.count, 2);
  // The bead's start in the design's frame: the unit at x 1000, the tool's tip at (−100, 0, 50), the bed carried 30 mm
  // toward −y, and the bead 20 mm up the bed from the tip's Y0.
  const m = new THREE.Matrix4(), p = new THREE.Vector3();
  mesh!.getMatrixAt(0, m);
  p.setFromMatrixPosition(m).applyMatrix4(mesh!.parent!.matrix);
  assert.deepEqual(p.toArray().map((v) => Math.round(v * 10) / 10), [900, -10, 50.2], "under the nozzle's path, on the bed where the bed is now");
  layer.setFrame(frame(1.5));
  assert.equal(mesh!.count, 1, "half way along the first bead it is the one drawn");
  mesh!.getMatrixAt(0, m);
  assert.ok(Math.abs(Math.hypot(m.elements[0]!, m.elements[1]!, m.elements[2]!) - 5) < 1e-3, "and it is 5 mm long so far");
  layer.setFrame(frame(0.5));
  assert.equal(mesh!.visible, false, "scrubbed back before the first bead: nothing is laid");
  layer.setFrame(frame(3));
  mesh!.getMatrixAt(0, m);
  assert.ok(Math.abs(Math.hypot(m.elements[0]!, m.elements[1]!, m.elements[2]!) - 10) < 1e-3, "forward again the first bead is whole");
  layer.setFrame(null);
  assert.equal(beads().length, 0, "leaving the replay takes the beads away");
  // A program played with no run: its beads as far as its time, and its axes where the program has them then.
  const program = "G90\nM83\nG1 Z0.2 F600\nG1 X0 Y20 F600\nG1 X10 Y20 E0.4 F600\nG1 X10 Y30 E0.4";
  assert.deepEqual(layer.layProgram("p", program), { beads: 2, laid: 2 });
  const whole = beads()[0]!;
  assert.deepEqual(layer.layProgram("p", undefined, 2.02 + 1.5), { beads: 2, laid: 2 }, "1.5 s into the second bead (after 0.02 s of lift and 2 s of travel and 1 s of the first)");
  assert.equal(whole.count, 2);
  whole.getMatrixAt(1, m);
  assert.ok(Math.abs(Math.hypot(m.elements[0]!, m.elements[1]!, m.elements[2]!) - 5) < 0.2, "the second bead is half laid");
  // the bed has carried the work to Y25, so the deposit's frame is 25 mm toward −y; the head is at X10
  assert.ok(Math.abs(whole.parent!.matrix.elements[13]! + 25) < 0.2 && Math.abs(whole.parent!.matrix.elements[12]! - 1000) < 1e-6, `the bed is where the program has it: ${whole.parent!.matrix.elements[13]}`);
  layer.layProgram("p", null);
  assert.equal(beads().length, 0, "taking the program away takes its beads");
  layer.dispose();
});

test("a printer's dynamic filament bends from the spool tangent to the moving extruder, and its spool rotates as plastic is laid", async () => {
  const { UnitLayer } = await import("./unitLayer");
  const THREE = await import("three");
  const tri = (name: string, matName?: string) => ({ name, positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0), ...(matName ? { material: { name: matName, color: "#e2551f", roughness: 0.3, metalness: 0 } } : {}) });
  const printer = {
    meshes: [tri("base", "pla-orange-spool"), tri("bed"), tri("gantry"), tri("head")],
    links: [
      { node: "base" },
      { node: "bed", parent: "base", joint: { channel: "job", name: "y", type: "prismatic", axis: [0, -1, 0], origin_mm: [0, 0, 0], home: 111, units: "mm" } },
      { node: "gantry", parent: "base", joint: { channel: "job", name: "z", type: "prismatic", axis: [0, 0, 1], origin_mm: [0, 0, 0], home: 40, units: "mm" } },
      { node: "head", parent: "gantry", joint: { channel: "job", name: "x", type: "prismatic", axis: [1, 0, 0], origin_mm: [0, 0, 0], home: 111, units: "mm" } },
    ],
    channels: [{ id: "job", format: "print-job", dir: "duplex", medium: "records" }],
    dynamics: {
      tool: { node: "head", at_mm: [0, 0, 134] },
      spoolSpin: { node: "base", materials: ["pla-orange-spool"], center_mm: [-100, 110, 560], axis: [1, 0, 0], radius_mm: 81 },
      cables: [{
        id: "filament",
        diameter_mm: 1.78,
        spool: { node: "base", center_mm: [-100, 110, 560], axis: [1, 0, 0], radius_mm: 81, side: 1 },
        guide: { node: "base", at_mm: [-60, 40, 465], slide_axis: [1, 0, 0], slide_range_mm: [-60, 80], follow: 0.5 },
        end: { node: "head", at_mm: [8, 4, 226], tangent: [0, 0, -1], stiffness_mm: 95 },
        rest_length_mm: 460,
        sag_mm: [0, -14, 10],
        segments: 24,
        radial: 8,
      }],
    },
    process: { print: { filament_mm: 1.75, filament_grade: "PLA", filament_colour: "#e2551f" } },
  };
  const host = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const layer = new UnitLayer(host, { model: async () => printer as never });
  layer.setUnits([{ key: "p", id: "p", device: "printer", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }]);
  await new Promise((r) => setTimeout(r, 0));
  const findFlex = () => {
    let found: InstanceType<typeof THREE.Mesh> | null = null;
    layer.group.traverse((o) => { if (o.name === "flex:filament") found = o as InstanceType<typeof THREE.Mesh>; });
    return found as InstanceType<typeof THREE.Mesh> | null;
  };
  const flex = findFlex();
  assert.ok(flex, "flex:filament mesh is created");
  const posAt = () => Array.from((flex!.geometry.attributes.position as InstanceType<typeof THREE.BufferAttribute>).array);
  const program = "G90\nM83\nG1 Z0.24 F600\nG1 X40 Y111 F3000\nG1 X180 Y111 E12.0 F1200";
  assert.deepEqual(layer.layProgram("p", program, 2.6), { beads: 1, laid: 1 });
  const leftVerts = posAt();
  assert.deepEqual(layer.layProgram("p", undefined, 9.2), { beads: 1, laid: 1 });
  const rightVerts = posAt();
  // End ring of the filament follows X carriage across X (from X~40 to X~180), and mid-curve bends dynamically!
  const endIdx = leftVerts.length - 3;
  assert.ok(rightVerts[endIdx]! - leftVerts[endIdx]! > 80, `filament end moved across X: ${leftVerts[endIdx]} -> ${rightVerts[endIdx]}`);
  const midIdx = Math.floor(leftVerts.length / 2 / 3) * 3;
  assert.ok(Math.abs(rightVerts[midIdx]! - leftVerts[midIdx]!) > 15, `filament mid-curve bowed across X: ${leftVerts[midIdx]} -> ${rightVerts[midIdx]}`);
  // Spool mesh rotates smoothly around its axis as filament is fed!
  let spoolMesh: InstanceType<typeof THREE.Mesh> | null = null;
  layer.group.traverse((o) => { if (o.userData?.materialName === "pla-orange-spool") spoolMesh = o as InstanceType<typeof THREE.Mesh>; });
  assert.ok(spoolMesh, "spool mesh found");
  assert.ok(Math.abs((spoolMesh as InstanceType<typeof THREE.Mesh>).matrix.elements[5]! - 1) > 0.001, "spool rotated around X axis as filament extruded");
  layer.dispose();
});

test("CommandAGI-Printer-001 filament unwinds tangentially, stays C2-smooth (< 7 deg/seg, zero crossbar kink/jump) and clears the top crossbar across all X/Z carriage poses", async () => {
  const { FlexGroup } = await import("./flexLayer");
  const THREE = await import("three");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  // Match the shipped CommandAGI-Printer-001 definition.tsx filament + PTFE configuration verbatim
  const defPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../../working/home+user-commandagi+global/devices/commandagi-printer-001/definition.tsx",
  );
  const defSrc = readFileSync(defPath, "utf8");
  assert.ok(defSrc.includes("filament_strand") && defSrc.includes("ptfe_sleeve"), "printer definition defines filament_strand and ptfe_sleeve");

  const spoolCenter: [number, number, number] = [-100.25, 106.965, 562];
  const spoolRadius = 81.8;
  const cables = [
    {
      id: "filament_strand",
      diameter_mm: 1.82,
      spool: { node: "base", center_mm: spoolCenter, axis: [1, 0, 0] as [number, number, number], radius_mm: spoolRadius, axial_mm: 8, axial_wander_mm: 10, side: -1 as const },
      guide: { node: "base", at_mm: [-92, 54.3, 456] as [number, number, number], slide_axis: [1, 0, 0] as [number, number, number], slide_range_mm: [-16, 14] as [number, number], follow: 0.22 },
      end: { node: "X carriage", at_mm: [4.75, 0.5, 226] as [number, number, number], tangent: [0, 0, -1] as [number, number, number] },
      rest_length_mm: 425,
      sag_mm: [0, -10, 6] as [number, number, number],
      segments: 64,
      radial: 12,
    },
    {
      id: "ptfe_sleeve",
      diameter_mm: 4.1,
      spool: { node: "base", center_mm: spoolCenter, axis: [1, 0, 0] as [number, number, number], radius_mm: spoolRadius, axial_mm: 8, axial_wander_mm: 10, side: -1 as const },
      guide: { node: "base", at_mm: [-92, 54.3, 456] as [number, number, number], slide_axis: [1, 0, 0] as [number, number, number], slide_range_mm: [-16, 14] as [number, number], follow: 0.22 },
      end: { node: "X carriage", at_mm: [4.75, 0.5, 226] as [number, number, number], tangent: [0, 0, -1] as [number, number, number] },
      rest_length_mm: 425,
      sag_mm: [0, -10, 6] as [number, number, number],
      span: [0.42, 0.995] as [number, number],
      segments: 48,
      radial: 12,
    },
  ];
  const flexGroup = new FlexGroup(cables);
  const filamentMesh = flexGroup.group.getObjectByName("flex:filament_strand") as InstanceType<typeof THREE.Mesh>;
  const ptfeMesh = flexGroup.group.getObjectByName("flex:ptfe_sleeve") as InstanceType<typeof THREE.Mesh>;
  assert.ok(filamentMesh && ptfeMesh, "both filament and PTFE meshes created");

  const ringCenters = (mesh: InstanceType<typeof THREE.Mesh>, segs: number, radial: number): [number, number, number][] => {
    const pos = mesh.geometry.attributes.position as InstanceType<typeof THREE.BufferAttribute>;
    const ringVerts = radial + 1;
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= segs; i++) {
      let sx = 0, sy = 0, sz = 0;
      for (let j = 0; j < radial; j++) {
        const idx = i * ringVerts + j;
        sx += pos.getX(idx);
        sy += pos.getY(idx);
        sz += pos.getZ(idx);
      }
      pts.push([sx / radial, sy / radial, sz / radial]);
    }
    return pts;
  };

  // Top 2040 aluminum crossbar bounds in model coords (from model.3d.tsx)
  const barX: [number, number] = [-204.25, 195.75];
  const barY: [number, number] = [86.965, 126.965];
  const barZ: [number, number] = [440, 460];
  const distToBar = (p: [number, number, number]) => Math.hypot(
    Math.max(barX[0] - p[0], 0, p[0] - barX[1]),
    Math.max(barY[0] - p[1], 0, p[1] - barY[1]),
    Math.max(barZ[0] - p[2], 0, p[2] - barZ[1]),
  );

  const I: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const trans = (dx: number, dy: number, dz: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1];

  for (const x of [10, 60, 111, 165, 210]) {
    for (const z of [0.2, 20, 40, 80, 140]) {
      const mats = new Map<string, Mat4>([
        ["base", I],
        ["X carriage", trans(x - 111, 0, z - 40)],
      ]);
      flexGroup.update(mats, I, (x + z) * 0.8);
      const pts = ringCenters(filamentMesh, 64, 12);

      // 1. Strict C2 smoothness: max turn angle between consecutive centerline segments < 7 deg (zero kink/jump!)
      let maxTurnDeg = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        const a = [pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1], pts[i]![2] - pts[i - 1]![2]];
        const b = [pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1], pts[i + 1]![2] - pts[i]![2]];
        const la = Math.hypot(a[0]!, a[1]!, a[2]!);
        const lb = Math.hypot(b[0]!, b[1]!, b[2]!);
        const cos = Math.max(-1, Math.min(1, (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / (la * lb)));
        maxTurnDeg = Math.max(maxTurnDeg, (Math.acos(cos) * 180) / Math.PI);
      }
      assert.ok(maxTurnDeg < 7, `pose X=${x},Z=${z} had sharp turn ${maxTurnDeg.toFixed(2)} deg (>= 7 deg)`);

      // 2. Tangential spool departure: dot(startDir, radialVec) ≈ 0
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const startLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const startDir = [(p1[0] - p0[0]) / startLen, (p1[1] - p0[1]) / startLen, (p1[2] - p0[2]) / startLen];
      // Spool axis is X, so radial vector in YZ plane is [0, p0.y - cy, p0.z - cz]
      const ry = p0[1] - spoolCenter[1];
      const rz = p0[2] - spoolCenter[2];
      const rLen = Math.hypot(ry, rz);
      assert.ok(Math.abs(rLen - spoolRadius) < 0.25, `pose X=${x},Z=${z} start on spool perimeter: r=${rLen.toFixed(2)}`);
      const radDot = Math.abs((startDir[1]! * ry + startDir[2]! * rz) / rLen);
      assert.ok(radDot < 0.03, `pose X=${x},Z=${z} non-tangential spool exit: |dot|=${radDot.toFixed(4)}`);

      // 3. Clean vertical entry into direct-drive extruder fitting
      const pn = pts[pts.length - 1]!;
      const pn1 = pts[pts.length - 2]!;
      const endLen = Math.hypot(pn[0] - pn1[0], pn[1] - pn1[1], pn[2] - pn1[2]);
      const endZ = (pn[2] - pn1[2]) / endLen;
      assert.ok(endZ < -0.99, `pose X=${x},Z=${z} extruder entry not vertical: endZ=${endZ.toFixed(4)}`);

      // 4. Strict clearance from top 2040 aluminum crossbar (and both stainless guide rollers)
      let minBarClr = Infinity;
      for (const p of pts) {
        minBarClr = Math.min(minBarClr, distToBar(p));
        if (p[0] >= -124.25 && p[0] <= 15.75) {
          const frontRlr = Math.hypot(p[1] - 48, p[2] - 456) - 3.2 - 0.91;
          const rearRlr = Math.hypot(p[1] - 60, p[2] - 456) - 2.5 - 0.91;
          assert.ok(frontRlr > 1.0 && rearRlr > 1.0, `pose X=${x},Z=${z} clipped guide roller: front=${frontRlr.toFixed(2)}, rear=${rearRlr.toFixed(2)}`);
        }
      }
      assert.ok(minBarClr > 25, `pose X=${x},Z=${z} too close to top crossbar: ${minBarClr.toFixed(1)} mm`);

      // 5. PTFE sleeve starts cleanly below guide roller and stays coaxial with filament
      const ptfePts = ringCenters(ptfeMesh, 48, 12);
      assert.ok(ptfePts[0]![2] < 450, `pose X=${x},Z=${z} PTFE starts cleanly below roller: z=${ptfePts[0]![2].toFixed(1)}`);
      const ptfeEnd = ptfePts[ptfePts.length - 1]!;
      assert.ok(Math.hypot(ptfeEnd[0] - pn[0], ptfeEnd[1] - pn[1], ptfeEnd[2] - pn[2]) < 3, `pose X=${x},Z=${z} PTFE end coaxial with filament`);
    }
  }
  flexGroup.dispose();
});

test("CommandAGI-Printer-001 wrapped helical filament strand satisfies strict non-protrusion (r >= R_outer - 1e-4) and zero flange/pack intersection across all poses and unwind states", async () => {
  const { FlexGroup } = await import("./flexLayer");
  const spoolCenter: [number, number, number] = [-100.25, 106.965, 562];
  const rOuter = 82.68;
  const packOuter = 81.76;
  const flangeHalfW = 27.4;

  const flexGroup = new FlexGroup([
    {
      id: "filament_strand",
      diameter_mm: 1.78,
      spool: {
        node: "base",
        center_mm: spoolCenter,
        axis: [1, 0, 0],
        radius_mm: rOuter,
        axial_mm: 4,
        axial_wander_mm: 8,
        side: -1,
        wrap_turns: 1.85,
        wrap_pitch_mm: 1.76,
        flange_half_width_mm: flangeHalfW,
        pack_outer_radius_mm: packOuter,
      },
      guide: { node: "base", at_mm: [-92, 54.3, 456], slide_axis: [1, 0, 0], slide_range_mm: [-16, 14], follow: 0.22 },
      end: { node: "X carriage", at_mm: [4.75, 0.5, 226], tangent: [0, 0, -1] },
      rest_length_mm: 425,
      sag_mm: [0, -10, 6],
      segments: 72,
      radial: 14,
    },
  ]);

  const I: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const trans = (dx: number, dy: number, dz: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1];

  for (const fedMm of [0, 180, 520, 1150, 2400]) {
    for (const x of [10, 111, 210]) {
      for (const z of [0.2, 40, 140]) {
        const mats = new Map<string, Mat4>([
          ["base", I],
          ["X carriage", trans(x - 111, 0, z - 40)],
        ]);
        flexGroup.update(mats, I, fedMm);
        const rep = flexGroup.verifySpoolClearance("filament_strand", {
          flangeRadiusMm: 98.0,
          flangeInnerHalfWidthMm: flangeHalfW,
          packOuterRadiusMm: packOuter,
        });
        assert.ok(rep.ok, `fed=${fedMm} X=${x} Z=${z} violations: ${rep.violations.join("; ")}`);
        assert.ok(rep.wrapSegs >= 100, `expected smooth helical wrap-on segments, got ${rep.wrapSegs}`);
        assert.ok(rep.minFreeRadiusMm >= rOuter - 0.0001, `free strand dipped inside R_outer: ${rep.minFreeRadiusMm}`);
        assert.ok(rep.minPackSurfaceClearanceMm >= -0.0001, `free strand penetrated coil pack: ${rep.minPackSurfaceClearanceMm}`);
        assert.ok(rep.minFlangeClearanceMm >= 0.5, `strand too close to spool flange: ${rep.minFlangeClearanceMm}`);
        assert.ok(rep.maxTurnDeg < 6.5, `strand kink detected: ${rep.maxTurnDeg.toFixed(2)} deg`);
        assert.ok(rep.tangentDot < 0.025, `non-tangential spool departure: |dot|=${rep.tangentDot.toFixed(4)}`);
      }
    }
  }
  flexGroup.dispose();
});
