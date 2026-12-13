// An assembly of assemblies of filleted sketch parts, at a scale like bunker's unit (`parts/unit.3d.tsx`): `groups`
// placed assemblies, each placing `parts` distinct boards. A board is a sketch of a rounded outline with a row of
// rounded slots (lines and arcs, constrained as hardware/cad/solids.tsx constrains a profile: radii, horizontals,
// verticals), extruded, its top edges rounded. Shared by the check's test (assembly-check-memory.test.ts) and the
// measurement (`UNIT_GROUPS=8 UNIT_PARTS=10 UNIT_SLOTS=14 tsx scripts/filleted-assembly.ts`).
import { addFeature, BASE_PLANE_IDS, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { emptySketch } from "@commandagi/2d-core/sketch";
import type { LinkedParts } from "../src/rebuilds.js";

type Sketch = ReturnType<typeof emptySketch>;

/** A rounded rectangle w × h (corner radius r) at the origin, and `slots` rounded slots inside it. */
function boardSketch(w: number, h: number, r: number, slots: number): Sketch {
  const s = emptySketch();
  const pt = (id: string, x: number, y: number) => ((s.points[id] = { id, x, y }), s.pointOrder.push(id), id);
  const line = (id: string, a: string, b: string) => ((s.segments[id] = { id, type: "line", a, b }), s.segmentOrder.push(id));
  const arc = (id: string, center: string, start: string, end: string, radius: number) => ((s.segments[id] = { id, type: "arc", center, start, end, radius }), s.segmentOrder.push(id));
  const con = (id: string, kind: string, entities: string[], value?: number) => {
    s.constraints[id] = { id, kind: kind as never, entities, ...(value !== undefined ? { value } : {}) };
    s.constraintOrder.push(id);
  };
  // The outline: four lines and four corner arcs, counter-clockwise.
  const [x0, x1, y0, y1] = [-w / 2, w / 2, -h / 2, h / 2];
  pt("o1", x0 + r, y0); pt("o2", x1 - r, y0); pt("o3", x1, y0 + r); pt("o4", x1, y1 - r);
  pt("o5", x1 - r, y1); pt("o6", x0 + r, y1); pt("o7", x0, y1 - r); pt("o8", x0, y0 + r);
  pt("c1", x1 - r, y0 + r); pt("c2", x1 - r, y1 - r); pt("c3", x0 + r, y1 - r); pt("c4", x0 + r, y0 + r);
  line("bottom", "o1", "o2"); arc("k1", "c1", "o2", "o3", r);
  line("right", "o3", "o4"); arc("k2", "c2", "o4", "o5", r);
  line("top", "o5", "o6"); arc("k3", "c3", "o6", "o7", r);
  line("left", "o7", "o8"); arc("k4", "c4", "o8", "o1", r);
  con("hb", "horizontal", ["bottom"]); con("ht", "horizontal", ["top"]);
  con("vr", "vertical", ["right"]); con("vl", "vertical", ["left"]);
  // As hardware/cad/solids.tsx states a profile: its radii, horizontals and verticals (the arcs meet their lines tangent by
  // construction).
  for (const k of ["k1", "k2", "k3", "k4"]) con(`r${k}`, "radius", [k], r);
  // The slots: a row across the board, each two lines and two half circles, 3 mm wide.
  const pitch = (w - 2 * r) / slots, len = h * 0.5;
  for (let i = 0; i < slots; i++) {
    const x = x0 + r + pitch * (i + 0.5), k = (p: string) => `slot${i}_${p}`;
    pt(k("a"), x + 1.5, -len / 2); pt(k("b"), x + 1.5, len / 2); pt(k("c"), x - 1.5, len / 2); pt(k("d"), x - 1.5, -len / 2);
    pt(k("u"), x, len / 2); pt(k("l"), x, -len / 2);
    line(k("sr"), k("a"), k("b")); arc(k("su"), k("u"), k("b"), k("c"), 1.5);
    line(k("sl"), k("c"), k("d")); arc(k("sd"), k("l"), k("d"), k("a"), 1.5);
    con(k("v"), "vertical", [k("sr")]);
    con(k("w"), "vertical", [k("sl")]);
    con(k("ru"), "radius", [k("su")], 1.5);
  }
  return s;
}

/** One board: its outline and slots extruded `t`, the top face's edges rounded `round`. */
export function boardDocument(name: string, w: number, h: number, { t = 4, round = 1.2, slots = 12 } = {}): string {
  let doc = newDocument(name);
  doc = addFeature(doc, { id: "profile", type: "sketch", name: "Profile", plane: { type: "datum", plane: BASE_PLANE_IDS.XY }, sketch: boardSketch(w, h, 6, slots) } as never);
  doc = addFeature(doc, { id: "plate", type: "extrude", name: "Plate", profile: { sketch: "profile" }, distance: t, operation: "new" } as never);
  doc = addFeature(doc, { id: "round", type: "fillet", name: "Round", radius: round, edges: [{ kind: "edge", select: { ofFace: { normal: [0, 0, 1], farthest: [0, 0, 1] } } }] } as never);
  return serializeDocument(doc);
}

const placement = (id: string, fileName: string, at: [number, number, number]) => ({
  id, name: id, type: "externalPart", fileName, importer: "3d", operation: "new",
  placement: { position: at, quaternion: [0, 0, 0, 1], scale: 1 },
});

/** An assembly placing each named file once, along x at `pitch`, rows `rise` apart in z. */
function assemblyDocument(name: string, files: string[], pitch: number, rise = 0): string {
  let doc = newDocument(name);
  files.forEach((f, i) => (doc = addFeature(doc, placement(`p${i}`, f, [i * pitch, 0, i * rise]) as never)));
  return serializeDocument(doc);
}

/**
 * The unit: `groups` placed assemblies stacked in z, each `parts` distinct boards side by side. → its text and the
 * files it places (`parts`, under the keys the placements resolve to).
 */
export function filletedAssembly({ groups = 6, parts = 8, slots = 12 } = {}): { docText: string; parts: LinkedParts; boards: number } {
  const files: LinkedParts = {};
  const groupFiles: string[] = [];
  for (let g = 0; g < groups; g++) {
    const boards: string[] = [];
    for (let p = 0; p < parts; p++) {
      const file = `boards/g${g}p${p}.3d.tsx`;
      files[`3d:name:${file}`] = { docText: boardDocument(`Board ${g}.${p}`, 120 + p, 60 + g, { slots }) };
      boards.push(file);
    }
    const file = `groups/g${g}.3d.tsx`;
    files[`3d:name:${file}`] = { docText: assemblyDocument(`Group ${g}`, boards, 140) };
    groupFiles.push(file);
  }
  return { docText: assemblyDocument("Unit", groupFiles, 0, 10), parts: files, boards: groups * parts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { designCheckReport } = await import("../src/kernel-ops.js");
  const { getKernel } = await import("../src/kernel.js");
  const groups = Number(process.env.UNIT_GROUPS ?? 6), parts = Number(process.env.UNIT_PARTS ?? 8), slots = Number(process.env.UNIT_SLOTS ?? 12);
  const a = filletedAssembly({ groups, parts, slots });
  const { occ } = await getKernel();
  const started = performance.now();
  let error = "";
  const report = await designCheckReport({ docText: a.docText, parts: a.parts }).catch((e) => ((error = String(e?.message ?? e).slice(0, 400)), null));
  const heap = occ.memoryBytes();
  console.log(JSON.stringify({ boards: a.boards, slots, ms: Math.round(performance.now() - started), occtHeapMB: Math.round(heap / 1048576), rssMB: Math.round(process.memoryUsage().rss / 1048576), buildMs: (report as { buildMs?: number })?.buildMs, checkMs: report?.checks?.map((c: { ms?: unknown }) => c.ms), checks: report?.checks?.map((c: { id: string; status: string }) => `${c.id}:${c.status}`), error }));
}
