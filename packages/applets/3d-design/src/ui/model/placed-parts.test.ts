// The page's half of a placed file sent by its address (docs/formats.md § a 3D document as it is built): the reader
// names each placed STEP file's address and the sha256 of its bytes, and the door to a cloud place sends only those.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { partsByAddress } from "../../../../../domain/world/kernel-parts.js";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { encodeMeshesOffThread, loadedMeshParts, meshesTheBuildReads, placedRequest, type PlacedFiles } from "./placed-parts";
import { encodeMeshHere } from "./mesh-encode";
import { filePlacements, loadPlacedFiles, rebasedPlacements } from "./nested-parts";
import { linkedPartSource } from "./linkedPartSource";
import type { LoadedPart } from "./rebuild";

const STEP = "ISO-10303-21;\n/* a block */\nEND-ISO-10303-21;\n";
const placement = (x: number) => ({ position: [x, 0, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: 1 });

test("a STEP file placed many times is one part, named by its address and sha256; a cloud door sends it without its text", async () => {
  let doc = newDocument("Rack");
  for (let i = 0; i < 25; i++) doc = addFeature(doc, { id: `s${i}`, name: `Stock ${i}`, type: "externalPart", fileName: "parts/stock.step", operation: "new", placement: placement(i * 200) } as never);
  doc = addFeature(doc, { id: "jig", name: "Jig", type: "externalPart", fileName: "../bench/jig.step", operation: "new", placement: placement(-200) } as never);
  const reads: string[] = [];
  // The open document is cloud://home/u1/cad/Rack.3d.tsx; the jig is on another drive's path that has no address here.
  const files: PlacedFiles = {
    read: async (path) => (reads.push(path), new TextEncoder().encode(STEP)),
    open: async () => {
      throw new Error("no 3D document is placed here");
    },
    addressOf: (path) => (path.startsWith("..") ? null : `cloud://home/u1/cad/${path}`),
  };
  const { parts } = await placedRequest(doc, files);
  assert.deepEqual(reads, ["parts/stock.step", "../bench/jig.step"], "each file read once");
  const sha256 = createHash("sha256").update(STEP).digest("hex");
  // The files are read together (f39279b), so the parts come in the order their reads end: compare them as a set.
  const bySet = (o: object) => Object.values(o).map((p) => JSON.stringify(p)).sort();
  assert.deepEqual(bySet(parts!), bySet([
    { format: "step", data: STEP, address: "cloud://home/u1/cad/parts/stock.step", sha256 },
    { format: "step", data: STEP },
  ]));
  // To the platform's door: the cloud file by its address alone; the file with no cloud address whole.
  assert.deepEqual(bySet(partsByAddress({ digest: "d", parts }).parts as object), bySet([
    { format: "step", address: "cloud://home/u1/cad/parts/stock.step", sha256 },
    { format: "step", data: STEP },
  ]));
  // A file of this computer's drive is never sent by its address to a cloud place, which cannot read it.
  const local = { k: { format: "step", data: STEP, address: "local://bench/home/jig.step", sha256 } };
  assert.deepEqual(partsByAddress({ parts: local }).parts, local);
  // A file a share link reaches is sent by its address too, within that share.
  const shared = { k: { format: "step", data: STEP, address: "share://tok/cad/a.step", sha256 } };
  assert.deepEqual(partsByAddress({ parts: shared }).parts, { k: { format: "step", address: "share://tok/cad/a.step", sha256 } });
});

test("a request of 78 placed STEP files stays small by address, and the page reads and hashes a file once per version", async () => {
  const BIG = "ISO-10303-21;\n" + "#1=CARTESIAN_POINT('',(0.,0.,0.));\n".repeat(2000) + "END-ISO-10303-21;\n";
  let doc = newDocument("Bench");
  for (let i = 0; i < 78; i++) doc = addFeature(doc, { id: `p${i}`, name: `Part ${i}`, type: "externalPart", fileName: `parts/p${i}.step`, operation: "new", placement: placement(i * 50) } as never);
  const reads: string[] = [];
  const versions = new Map<string, string>();
  const files: PlacedFiles = {
    read: async (path) => (reads.push(path), new TextEncoder().encode(BIG + path)),
    open: async () => {
      throw new Error("no 3D document is placed here");
    },
    addressOf: (path) => `cloud://home/versioned/cad/${path}`,
    versionOf: (path) => versions.get(path) ?? "v1",
  };
  const first = await placedRequest(doc, files);
  assert.equal(reads.length, 78);
  const size = JSON.stringify(partsByAddress({ parts: first.parts }).parts).length;
  assert.ok(size < 40_000, `78 files of ${BIG.length} characters each are ${size} characters by address`);
  assert.ok(JSON.stringify(first.parts).length > 78 * BIG.length, "the page still holds the text, for a door that sends it whole");
  const second = await placedRequest(doc, files);
  assert.equal(reads.length, 78, "the unchanged files are not read again");
  assert.deepEqual(second.parts, first.parts);
  versions.set("parts/p3.step", "v2");
  await placedRequest(doc, files);
  assert.deepEqual(reads.slice(78), ["parts/p3.step"], "only the file whose version changed is read again");
});

// A placed document's placed files are read from its own folder, at any depth; a cycle is refused by its chain, where
// the request's depth limit had refused a deep nest and let a cycle through to it.
test("a request gathers a nest's files from each holder's folder, and refuses a cycle by its chain", async () => {
  const { documentOfGraph } = await import("./code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const place = (id: string, fileName: string, importer = "3d") =>
    `<externalPart id="${id}" name="${id}" fileName="${fileName}" importer="${importer}" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`;
  const reader = (code: Record<string, string>): PlacedFiles & { reads: string[] } => {
    const reads: string[] = [];
    return {
      reads,
      read: async (path) => (reads.push(path), path in code ? new TextEncoder().encode(code[path]!) : path.endsWith(".step") ? new TextEncoder().encode(STEP) : null),
      open: async (path, bytes) => documentOfGraph(runCodeSource({ path, source: new TextDecoder().decode(bytes), inputs: {} }).graph),
    };
  };
  const doc = (...els: string[]) => documentOfGraph(runCodeSource({ path: "Top.3d.tsx", source: `export default () => (<assembly name="Top">${els.join("")}</assembly>);`, inputs: {} }).graph);
  const nest = reader({
    "a/A.3d.tsx": `export default () => (<assembly name="A">${place("b", "../b/B.3d.tsx")}</assembly>);`,
    "b/B.3d.tsx": `export default () => (<assembly name="B">${place("c", "c/C.3d.tsx")}</assembly>);`,
    "b/c/C.3d.tsx": `export default () => (<assembly name="C">${place("leaf", "../../models/leaf.step", "step")}</assembly>);`,
  });
  const { parts } = await placedRequest(doc(place("a", "a/A.3d.tsx")), nest);
  assert.deepEqual(nest.reads, ["a/A.3d.tsx", "b/B.3d.tsx", "b/c/C.3d.tsx", "models/leaf.step"]);
  assert.deepEqual(Object.keys(parts!).sort(), ["3d:name:../b/B.3d.tsx", "3d:name:a/A.3d.tsx", "3d:name:c/C.3d.tsx", "step:name:../../models/leaf.step"]);
  const cycle = reader({
    "a/A.3d.tsx": `export default () => (<assembly name="A">${place("b", "../b/B.3d.tsx")}</assembly>);`,
    "b/B.3d.tsx": `export default () => (<assembly name="B">${place("a", "../a/A.3d.tsx")}</assembly>);`,
  });
  await assert.rejects(placedRequest(doc(place("a", "a/A.3d.tsx")), cycle), /a places \.\.\/a\/A\.3d\.tsx: the placed files form a cycle: a\/A\.3d\.tsx → b\/B\.3d\.tsx → a\/A\.3d\.tsx/);
});

// TalOS's warehouse (2026-11-07) places a scene from another folder (`../../demos/aisle/aisle.3d.tsx`) that places its
// racks as GLB files by its own folder's name (`assets/rack/model.glb`). The page reads them from the open document's
// folder and keeps them by that path; the kernel knows them by the name the placed file gives them. They were never
// sent, and the scene's racks were not drawn.
test("a mesh a placed document places is sent by the name its file gives it, read where the open document finds it", async () => {
  const ext = (id: string, fileName: string, extra: object = {}) => ({ id, name: id, type: "externalPart", fileName, operation: "new", placement: placement(0), ...extra }) as never;
  const scene = addFeature(newDocument("Aisle"), ext("rack", "assets/rack/model.glb"));
  const hall = addFeature(newDocument("Hall"), ext("aisle", "aisle.3d.tsx", { path: "../../demos/aisle/aisle.3d.tsx", importer: "3d" }));
  const mesh = { kind: "mesh" as const, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  const sceneKey = linkedModelCacheKey(hall.features.aisle as never);
  // As nested-parts' loadPlacedFiles keeps it: the mesh by the path from the open document's folder.
  const loaded = new Map<string, LoadedPart>([[linkedModelCacheKey({ id: "rack", fileName: "../../demos/aisle/assets/rack/model.glb" }), mesh]]);
  const sent = await loadedMeshParts(hall, loaded, { [sceneKey]: scene });
  assert.deepEqual(Object.keys(sent), [linkedModelCacheKey({ id: "rack", fileName: "assets/rack/model.glb" })]);
});

// The 1970s office (owner, 2026-11-21) places 86 GLB and glTF models of its own and no rod. The page draws them itself
// and the kernel's observation has no mesh body, so the kernel reads none of them: its first edit encoded all 20 files
// on the page's thread (1.8 s of base64) and built them again in the kernel worker for nothing.
test("an assembly's own placed meshes are not sent to the kernel; one a placed document places is, and every one when a rod may hold on them", async () => {
  const ext = (id: string, fileName: string, extra: object = {}) => ({ id, name: id, type: "externalPart", fileName, operation: "new", placement: placement(0), ...extra }) as never;
  const mesh = { kind: "mesh" as const, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  let office = newDocument("Office");
  for (let i = 0; i < 4; i++) office = addFeature(office, ext(`desk-${i}`, "models/desk.glb"));
  office = addFeature(office, ext("chair-1", "models/chair.glb"));
  const loaded = new Map<string, LoadedPart>([
    [linkedModelCacheKey({ id: "desk-0", fileName: "models/desk.glb" }), mesh],
    [linkedModelCacheKey({ id: "chair-1", fileName: "models/chair.glb" }), mesh],
  ]);
  assert.deepEqual(Object.keys(await loadedMeshParts(office, loaded)), [], "the office's own models are the page's to draw");
  assert.deepEqual([...meshesTheBuildReads(office, loaded).keys()], []);
  // A placed scene that places a model of its own: the kernel builds the scene, and waits for the model without it.
  const scene = addFeature(newDocument("Aisle"), ext("rack", "rack.glb"));
  const withScene = addFeature(office, ext("aisle", "aisle.3d.tsx", { importer: "3d" }));
  const sceneKey = linkedModelCacheKey(withScene.features.aisle as never);
  const nested = new Map(loaded).set(linkedModelCacheKey({ id: "rack", fileName: "rack.glb" }), mesh);
  assert.deepEqual(Object.keys(await loadedMeshParts(withScene, nested, { [sceneKey]: scene })), [linkedModelCacheKey({ id: "rack", fileName: "rack.glb" })]);
  // A rod may be held on a body a model makes: every model goes.
  const withRod = addFeature(office, { id: "cable", name: "cable", type: "rod", ends: [], operation: "new" } as never);
  assert.deepEqual(Object.keys(await loadedMeshParts(withRod, loaded)).sort(), [...loaded.keys()].sort());
});

// Each placed 3D document's build is a page-kernel worker's memory: an assembly asks them a few at a time
// (docs/next/3d-viewer-memory-and-draws.md). A document waits for the files it places without holding a turn.
test("an assembly's placed documents build one at a time, nested ones too, and every one lands", async () => {
  const ext = (id: string, path: string) => ({ id, name: id, type: "externalPart", path, importer: "3d", operation: "new", placement: placement(0) }) as never;
  let unit = newDocument("Unit");
  for (let i = 0; i < 6; i++) unit = addFeature(unit, ext(`bay${i}`, `parts/bay${i}.3d.tsx`));
  // Each bay places a cartridge (a 3D document) and a bin (a mesh).
  const bay = addFeature(addFeature(newDocument("Bay"), ext("cartridge", "cartridge.3d.tsx")), ext("bin", "bin.glb"));
  const mesh = { kind: "mesh" as const, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const running = { opens: 0, finishes: 0 }, most = { opens: 0, finishes: 0 };
  const turn = async <T>(kind: keyof typeof running, value: T) => {
    most[kind] = Math.max(most[kind], ++running[kind]);
    await new Promise((r) => setTimeout(r, 2));
    running[kind]--;
    return value;
  };
  const landed: string[] = [];
  const { part } = await loadPlacedFiles(filePlacements(unit), {
    inFlight: { opens: 2, finishes: 1 },
    cached: () => undefined,
    open: (ref) => turn("opens", { geometry: ref.path!.endsWith(".glb") ? mesh : { kind: "document" as const, doc: ref.path!.includes("bay") ? bay : newDocument("Cartridge") }, warnings: [] }),
    finish: (_ref, doc) => turn("finishes", { kind: "document" as const, doc }),
    landed: (key) => landed.push(key),
  });
  assert.deepEqual([...part.values()].filter((p) => "error" in p), []);
  assert.equal(part.size, 6);
  assert.deepEqual(most, { opens: 2, finishes: 1 });
  // Six bays, and the cartridge and the bin they all place, each once.
  assert.equal(landed.length, 8);
});

// The 1970s office's first edit encoded its models on the page's thread (1.8 s of base64, 2026-11-21). Where the page's
// mesh worker runs, a model the kernel reads is encoded there, once per file however often the page asks.
test("a placed mesh the kernel reads is encoded off the page's thread, once per file", async () => {
  const ext = (id: string, fileName: string) => ({ id, name: id, type: "externalPart", fileName, operation: "new", placement: placement(0) }) as never;
  const mesh = { kind: "mesh" as const, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  let doc = addFeature(newDocument("Bench"), ext("scalp", "scalp.glb"));
  doc = addFeature(doc, { id: "hair", name: "hair", type: "rod", operation: "new" } as never);
  const loaded = new Map<string, LoadedPart>([[linkedModelCacheKey({ id: "scalp", fileName: "scalp.glb" }), mesh]]);
  const asked: string[] = [];
  encodeMeshesOffThread(async (key, arrays) => {
    asked.push(key);
    return encodeMeshHere(key, arrays);
  });
  try {
    const a = await loadedMeshParts(doc, loaded);
    const b = await loadedMeshParts(doc, loaded);
    assert.deepEqual(asked, [linkedModelCacheKey({ id: "scalp", fileName: "scalp.glb" })], "once, however often asked");
    assert.deepEqual(a, b);
    assert.deepEqual(Object.values(a)[0], { format: "mesh", ...(await encodeMeshHere(asked[0]!, mesh)) }, "as the page would have encoded it");
  } finally {
    encodeMeshesOffThread(null);
  }
});

test("a file placed by its address is read there, and the files it places are read beside it, on its drive", async () => {
  // A walk file in the home places a shipped factory by its address (docs/fpv-walker.md § decisions 4); the factory
  // places its hall by a path from its own folder.
  let walk = newDocument("Walk");
  walk = addFeature(walk, { id: "place", name: "Factory", type: "externalPart", fileName: "cloud://home/user-commandagi/global/factories/f/f.3d.tsx", importer: "3d", operation: "new", placement: placement(0) } as never);
  let factory = newDocument("Factory");
  factory = addFeature(factory, { id: "hall", name: "Hall", type: "externalPart", fileName: "hall.3d.tsx", importer: "3d", operation: "new", placement: placement(0) } as never);
  const hall = newDocument("Hall");
  const reads: string[] = [];
  const files: PlacedFiles = {
    read: async (path) => (reads.push(path), new TextEncoder().encode(path)),
    open: async (path) => (path.endsWith("/f.3d.tsx") ? factory : hall),
  };
  await placedRequest(walk, files);
  assert.deepEqual(reads, ["cloud://home/user-commandagi/global/factories/f/f.3d.tsx", "cloud://home/user-commandagi/global/factories/f/hall.3d.tsx"]);
});

// A board's footprint may name a model its library does not ship (KiCad 10's library has no model for the HRO USB-C
// receptacle or the XKB TS-1187A button that the Balancer board's footprints name): KiCad draws the board without
// it. The 3D app drew no board at all, so a quadcopter that places that board showed an empty space where it sits.
test("a board is drawn without a part model its library lacks, and says so; any other document with a missing file fails", async () => {
  const ext = (id: string, path: string, importer: string) => ({ id, name: id, type: "externalPart", path, importer, operation: "new", placement: placement(0) }) as never;
  const board = addFeature(addFeature(newDocument("Board"), ext("u1", "RF_Module.3dshapes/ESP32-S3-WROOM-1.step", "step")), ext("j1", "Connector_USB.3dshapes/USB_C.step", "step"));
  const mesh = { kind: "mesh" as const, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const reader = (placing: ThreeDDocumentLike) => ({
    cached: () => undefined,
    open: async (ref: { path?: string }) => {
      if (ref.path!.includes("USB_C")) throw new Error("Could not read linked model Connector_USB.3dshapes/USB_C.step.");
      return { geometry: ref.path!.endsWith(".step") ? mesh : { kind: "document" as const, doc: placing }, warnings: [] };
    },
  });
  const { part } = await loadPlacedFiles([ext("board", "Balancer.pcb.tsx", "pcb.tsx")], reader(board));
  const got = part.get("board") as { part: { kind: string; doc: { features: Record<string, { suppressed?: boolean }> } }; warnings: string[] };
  assert.equal(got.part.kind, "document", "the board is drawn");
  assert.equal(got.part.doc.features.j1!.suppressed, true, "without the model it lacks");
  assert.notEqual(got.part.doc.features.u1!.suppressed, true, "with the ones it has");
  assert.match(got.warnings.join("\n"), /j1: Could not read linked model .*USB_C\.step.*drawn without this model/);
  const { part: assembly } = await loadPlacedFiles([ext("bracket", "Bracket.3d.tsx", "3d")], reader(board));
  assert.match(String((assembly.get("bracket") as { error: Error }).error.message), /j1: Could not read linked model/);
});
type ThreeDDocumentLike = ReturnType<typeof newDocument>;

// A KiCad footprint names its model under KiCad's variable; the 3D app read no such path, so a placed board drew none of
// its parts' models. KiCad looks beside the board (the `.3dshapes` folder, as the `.pretty` one), then in its library.
test("a placed board's KiCad models are read beside the board, then from the shipped KiCad library", async () => {
  const board = addFeature(newDocument("Board"), { id: "u1", name: "U1", type: "externalPart", fileName: "${KICAD10_3DMODEL_DIR}/RF_Module.3dshapes/ESP32-S3-WROOM-1.step", importer: "step", operation: "new", placement: placement(0) } as never);
  const placed = rebasedPlacements(board, { path: "../eda/Balancer/Balancer.pcb.tsx" }).features.u1 as { path?: string; fileName?: string };
  assert.equal(placed.path, "../eda/Balancer/RF_Module.3dshapes/ESP32-S3-WROOM-1.step");
  assert.equal(placed.fileName, "cloud://home/user-commandagi/assets/kicad/3dmodels/RF_Module.3dshapes/ESP32-S3-WROOM-1.step");
  const read: string[] = [];
  const library = linkedPartSource({ readSibling: async (p) => (read.push(p), p.startsWith("cloud://") ? new ArrayBuffer(3) : null) }, []);
  assert.equal((await library.resolvePart(placed as never))?.byteLength, 3, "a board with no copy beside it takes the library's");
  assert.deepEqual(read, [placed.path, placed.fileName]);
});
