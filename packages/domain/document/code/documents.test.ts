// The ontology's files as code, written back (docs/formats.md § code as the source of truth). Golden tests on the
// shipped examples (working/home+user-commandagi+examples/ontology): each edit an editor makes rewrites only the text it changes, and the
// rewritten file runs to the edited document (the round trip). Pinned: an empty file's first edit writes the file; a
// computed attribute, a loop and what the vocabulary cannot say are refused by name and line; swapped sides are a move.
//
// Run:  cd packages/domain/document && node --import tsx --test code/documents.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { documentSession, runCodeDocument, runDesign, sameDocument, writeBackDocument, writeDesign, type CodeFormat } from "./documents.js";
import { runCodeSource } from "./runner.js";
import type { CodeRunInput } from "./bounds.js";

const example = (rel: string) => readFileSync(new URL(`../../../../working/home+user-commandagi+examples/ontology/${rel}`, import.meta.url), "utf8");
const run = async (input: CodeRunInput) => runCodeSource(input);
type Doc = Record<string, any>;

/** Open `text` as `path`, apply `edit` to its document, write it back; the rewritten file must run to the edited document. */
async function edit(path: string, text: string, change: (doc: Doc) => void, name = "Example"): Promise<string> {
  const opened = await runCodeDocument<Doc>(path, text, run);
  const doc = structuredClone(opened.doc ?? {}) as Doc;
  change(doc);
  const r = writeBackDocument(opened.format, text, opened, doc, name);
  if (r.kind === "refused") throw new Error(`refused: ${r.reason}`);
  const again = await runCodeDocument<Doc>(path, r.text, run);
  assert.ok(sameDocument(opened.format as CodeFormat, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
  return r.text;
}
async function refusal(path: string, text: string, change: (doc: Doc) => void): Promise<string> {
  const opened = await runCodeDocument<Doc>(path, text, run);
  const doc = structuredClone(opened.doc) as Doc;
  change(doc);
  const r = writeBackDocument(opened.format, text, opened, doc, "x");
  assert.equal(r.kind, "refused", `expected a refusal, wrote:\n${r.kind === "ok" ? r.text : ""}`);
  return r.kind === "refused" ? r.reason : "";
}
/** The lines of `after` that are not in `before`, and the reverse. */
function diff(before: string, after: string): { added: string[]; removed: string[] } {
  const a = before.split("\n"), b = after.split("\n");
  return { added: b.filter((l) => !a.includes(l)), removed: a.filter((l) => !b.includes(l)) };
}

const WORLD = "worlds/bench/world.tsx";

test("a first world save refuses fields its vocabulary would discard, including a unit's fields", () => {
  const world = { name: "Bench", units: [] };
  for (const doc of [
    { ...world, id: "unexpected" },
    JSON.parse('{"name":"Bench","units":[],"__proto__":{"unexpected":true}}'),
    { ...world, units: [{ uid: "lamp", name: "Lamp", device: "../lamp/definition.tsx", unexpected: "keep me" }] },
  ]) {
    const result = writeBackDocument("world", "", null, doc, "Bench");
    assert.equal(result.kind, "refused");
    if (result.kind === "refused") assert.match(result.reason, /id|unexpected|__proto__/);
  }
});

test("a world in code: a move rewrites one literal, a new unit is one element, a removed one loses its line", async () => {
  const text = example(WORLD);
  const opened = await runCodeDocument<Doc>(WORLD, text, run);
  assert.equal(opened.doc!.name, "Bench");
  assert.deepEqual(opened.doc!.units.map((u: Doc) => [u.uid, u.position]), [["arm", [0, 0, 750]], ["lamp", [400, 200, 900]]]);

  const moved = await edit(WORLD, text, (w) => (w.units[0].position = [120, -40, 750]));
  assert.equal(moved, text.replace("position={[0, 0, 750]}", "position={[120, -40, 750]}"), "only the moved literal changed");

  const turned = await edit(WORLD, text, (w) => (w.units[0].rotation = 45));
  assert.equal(turned, text.replace('position={[0, 0, 750]} rotation={0}', 'position={[0, 0, 750]} rotation={45}'));

  const placed = await edit(WORLD, text, (w) => w.units.push({ uid: "cam", name: "camera", device: "cloud://home/user-commandagi/global/devices/esp32-cam-ov3660/definition.tsx", position: [-300, 0, 1200], rotation: 180 }));
  // A long element is written one attribute a line, after the last unit.
  assert.equal(
    placed,
    text.replace(
      "rotation={0} />\n  </world>",
      'rotation={0} />\n    <unit\n      uid="cam"\n      name="camera"\n      device="cloud://home/user-commandagi/global/devices/esp32-cam-ov3660/definition.tsx"\n      position={[-300, 0, 1200]}\n      rotation={180}\n    />\n  </world>',
    ),
  );

  const removed = await edit(WORLD, text, (w) => w.units.splice(0, 1));
  assert.deepEqual(diff(text, removed), { added: [], removed: [text.split("\n").find((l) => l.includes('uid="arm"'))!] });

  const described = await edit(WORLD, text, (w) => (w.description = "Moved to the lab."));
  assert.ok(described.includes('description="Moved to the lab."'));
});

test("a world's follow policies in code (docs/follow.md): adding, changing and removing one changes only the policies", async () => {
  const text = example(WORLD);
  const policy = { id: "digital-twin", kind: "follow", robot: "arm", reality: "simulation", leader: { unit: "lamp", run: "../runs/recorded" } };
  const added = await edit(WORLD, text, (w) => (w.policies = [policy]));
  const { added: lines, removed } = diff(text, added);
  assert.deepEqual(removed, [text.split("\n").find((l) => l.includes("<world "))!], "only the <world> line changes");
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /policies=\{\[\{ id: "digital-twin", kind: "follow", robot: "arm", reality: "simulation", leader: \{ unit: "lamp", run: "..\/runs\/recorded" \} \}\]\}/);

  const faster = await edit(WORLD, added, (w) => (w.policies[0].maxSpeed = 1.5));
  assert.deepEqual(diff(added, faster).removed.length, 1, "a changed field rewrites the one line that holds the policies");
  assert.ok(faster.includes("maxSpeed: 1.5"));

  const gone = await edit(WORLD, faster, (w) => delete w.policies);
  assert.equal(gone, text, "removing the policies gives back the file as it was");
});

test("a design's scene in code: a body's move rewrites one literal, a new body is one scene value written whole", async () => {
  const path = "designs/bench.3d.tsx";
  const text = [
    "// Bench: a design in code. The 3D app writes each scene edit to this file; edit it here as well.",
    'import { part, slot } from "commandagi/design";',
    "export default () => (",
    '  <part name="Bench">',
    '    <slot name="scene" value={{ hz: 240, bodies: [{ id: "ball", shape: { type: "sphere", r: 0.2 }, at: [0, 0, 1] }] }} />',
    "  </part>",
    ");",
    "",
  ].join("\n");
  const opened = await runDesign(path, text, run);
  const scene = (r: NonNullable<typeof opened>) => r.graph.nodes!.scene!.inputs!.value as { hz: number; bodies: Doc[] };
  assert.deepEqual(scene(opened!).bodies, [{ id: "ball", shape: { type: "sphere", r: 0.2 }, at: [0, 0, 1] }]);

  const write = async (change: (s: ReturnType<typeof scene>) => void) => {
    const next = structuredClone(scene(opened!));
    change(next);
    const r = writeDesign(opened!, { scene: next });
    if (r.kind === "refused") throw new Error(`refused: ${r.reason}`);
    const again = await runDesign(path, r.text, run);
    assert.deepEqual(scene(again!), next, "the rewritten file declares the edited scene");
    return r.text;
  };

  // The body's literal: the edit rewrites the one number the file says and nothing else.
  const moved = await write((s) => (s.bodies[0]!.at = [0, 0, 2]));
  assert.equal(moved, text.replace("at: [0, 0, 1]", "at: [0, 0, 2]"), "only the moved body's literal changed");

  const added = await write((s) => s.bodies.push({ id: "floor", shape: { type: "box", hx: 2, hy: 2, hz: 0.1 }, at: [0, 0, -0.1] }));
  assert.ok(added.includes('id: "floor"') && added.includes('id: "ball"'), `a new body is in the scene's value:\n${added}`);
});

test("a world in code refuses what would override the code: a computed position, a unit made in a loop", async () => {
  const text = example(WORLD);
  assert.equal(
    await refusal(WORLD, text, (w) => (w.units[1].position = [0, 0, 0])),
    '<unit uid="lamp">\'s position is computed by `[400, 200, shelf]` in line 13; change it in the code',
  );
  const looped = `const arms = ["a", "b"];
export default () => (
  <world name="Row">
    {arms.map((uid, i) => <unit uid={uid} name={uid} device="d/definition.tsx" position={[i * 100, 0, 0]} rotation={0} />)}
  </world>
);
`;
  assert.match(await refusal("worlds/row/world.tsx", looped, (w) => (w.units[0].rotation = 90)), /<unit uid="a"> comes from the <unit> in line 4, which runs 2 times \(a loop\)/);
  // A unit added beside the loop is written as its own element.
  const added = await edit("worlds/row/world.tsx", looped, (w) => w.units.push({ uid: "c", name: "c", device: "d/definition.tsx", position: [0, 0, 0], rotation: 0 }));
  assert.match(added, /\n {4}<unit uid="c" name="c" device="d\/definition.tsx" position=\{\[0, 0, 0\]\} rotation=\{0\} \/>\n {2}<\/world>/);
});

test("an empty world.tsx declares nothing yet; its first edit writes the whole file, which runs to the edit", async () => {
  const opened = await runCodeDocument<Doc>("worlds/yard/world.tsx", "", run);
  assert.equal(opened.doc, null, "an empty world has no kind: the editor asks, it never guesses");
  const first = writeBackDocument("world", "", null, { name: "yard", units: [{ uid: "rover", name: "rover", device: "../../devices/rover/definition.tsx", position: [0, 0, 0], rotation: 0 }] }, "yard");
  assert.equal(first.kind, "ok");
  assert.equal(
    first.kind === "ok" && first.text,
    [
      "// yard: a world in code. The world editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      '  <world name="yard">',
      "    <unit",
      '      uid="rover"',
      '      name="rover"',
      '      device="../../devices/rover/definition.tsx"',
      "      position={[0, 0, 0]}",
      "      rotation={0}",
      "    />",
      "  </world>",
      ");",
      "",
    ].join("\n"),
  );
  const reopened = await runCodeDocument<Doc>("worlds/yard/world.tsx", first.kind === "ok" ? first.text : "", run);
  assert.equal(reopened.doc!.units[0].uid, "rover");
  assert.equal((await run({ path: "w/world.tsx", source: first.kind === "ok" ? first.text : "", inputs: {} })).document?.format, "world", "a world leaves the run in its one shape");
});

const GRAPH = "Mix.opgraph.tsx";

test("a node graph in code: add two nodes, wire them, set a value, move one, unwire; each a minimal edit", async () => {
  const text = example(GRAPH);
  const opened = await runCodeDocument<Doc>(GRAPH, text, run);
  assert.deepEqual(Object.keys(opened.doc!.nodes), ["sky", "grain", "soft", "view"]);
  assert.deepEqual(opened.doc!.outputs, ["view"]);

  const added = await edit(GRAPH, text, (g) => {
    g.nodes.tone = { id: "tone", type: "tone", inputs: { freq: 220, shape: 0.4 }, meta: { x: 40, y: 380 } };
    g.nodes.level = { id: "level", type: "value", inputs: { value: 0.5 }, meta: { x: 320, y: 380 } };
    g.nodes.soft.inputs.radius = { wire: { node: "level", port: "out" }, value: 6 };
    g.nodes.grain.inputs.density = 0.8;
  });
  const d = diff(text, added);
  assert.deepEqual(d.removed, ['    <node id="grain" type="noise" x={40} y={220} seed={7} density={0.5} />']);
  assert.deepEqual(d.added, [
    '    <node id="grain" type="noise" x={40} y={220} seed={7} density={0.8} />',
    '    <node id="tone" type="tone" x={40} y={380} freq={220} shape={0.4} />',
    '    <node id="level" type="value" x={320} y={380} value={0.5} />',
    '    <wire from="level:out" to="soft:radius" />',
  ]);
  const lines = added.split("\n");
  assert.ok(lines.indexOf(d.added[1]!) === lines.findIndex((l) => l.includes('id="view"')) + 1, "new nodes follow the last node");

  const moved = await edit(GRAPH, text, (g) => (g.nodes.soft.meta.x = 360));
  assert.equal(moved, text.replace('id="soft" type="blur" x={320}', 'id="soft" type="blur" x={360}'));

  const unwired = await edit(GRAPH, text, (g) => {
    g.nodes.view.inputs = {};
    delete g.nodes.grain;
  });
  assert.deepEqual(diff(text, unwired).added, []);
  assert.deepEqual(diff(text, unwired).removed, ['    <node id="grain" type="noise" x={40} y={220} seed={7} density={0.5} />', '    <wire from="soft:out" to="view:in" />']);

  const out = await edit(GRAPH, text, (g) => (g.outputs = ["view", "soft"]));
  assert.ok(out.includes('<node id="soft" type="blur" x={320} y={60} radius={6} output />'), "a terminal is a bare output attribute");
});

test("an empty .opgraph.tsx is the editor's empty graph; the first node writes the file", async () => {
  const opened = await runCodeDocument<Doc>("Pipeline.opgraph.tsx", "", run);
  assert.deepEqual(opened.doc, { id: "nodegraph", nodes: {}, outputs: [], meta: { name: "Pipeline", domain: "nodegraph" } });
  const text = await edit("Pipeline.opgraph.tsx", "", (g) => (g.nodes.a = { id: "a", type: "gradient", inputs: { angle: 35 }, meta: { x: 10, y: 20 } }), "Pipeline");
  assert.equal(text.split("\n").slice(1).join("\n"), 'export default () => (\n  <opgraph name="Pipeline">\n    <node id="a" type="gradient" x={10} y={20} angle={35} />\n  </opgraph>\n);\n');
});

test("a dashboard in code: a ratio and a pane's kind are attributes, a region is an element, swapped sides are a move", async () => {
  const path = "dashboards/bench.dashboard.tsx";
  const text = example(path);
  const ratio = await edit(path, text, (d) => (d.layout.ratio = 0.5));
  assert.equal(ratio, text.replace("ratio={0.6}", "ratio={0.5}"));
  const kind = await edit(path, text, (d) => (d.panes.devices = { kind: "simulator" }));
  assert.equal(kind, text.replace('<pane id="devices" kind="devices" />', '<pane id="devices" kind="simulator" />'));
  const region = await edit(path, text, (d) => (d.regions.right = { collapsed: true }));
  assert.deepEqual(diff(text, region).added, ['    <region side="right" collapsed />']);
  // The sides swapped: one pane's element is cut and written beside the other, as it was written.
  const swapped = await edit(path, text, (d) => d.layout.children.reverse());
  assert.deepEqual(diff(text, swapped), { added: [], removed: [] });
  assert.ok(swapped.indexOf('<pane id="devices"') < swapped.indexOf('<pane id="scene"'));
  assert.match(await refusal(path, text, (d) => (d.panes.loose = { kind: "files" })), /pane loose is in no part of the layout/);

  // A pane's camera and params are written as the object literals they are, whole: the view and the run's values a
  // saved tab keeps are not flattened into separate attributes, nor dropped.
  const camera = { yaw: -1.3, pitch: 0.3, distance: 8500, target: [0, 500, 1050] };
  const viewed = await edit(path, text, (d) => (d.panes.scene = { ...d.panes.scene, camera, params: { ball_speed: 3 } }));
  assert.ok(viewed.includes(`camera={{ yaw: -1.3, pitch: 0.3, distance: 8500, target: [0, 500, 1050] }}`), `the camera is one object literal:\n${viewed}`);
  assert.ok(viewed.includes(`params={{ ball_speed: 3 }}`), `the params are one object literal:\n${viewed}`);
});

test("a definition in code: a channel's bounds are attributes; a new channel is an element", async () => {
  const path = "devices/desk-lamp/definition.tsx";
  const text = example(path);
  const opened = await runCodeDocument<Doc>(path, text, run);
  assert.equal(opened.doc!.channels[0].minIntervalMs, 50);
  const slower = await edit(path, text, (d) => (d.channels[0].minIntervalMs = 200));
  assert.equal(slower, text.replace("minIntervalMs={50}", "minIntervalMs={200}"));
  const second = await edit(path, text, (d) => d.channels.push({ id: "state", dir: "out", medium: "records", format: "line-commands", transport: "serial" }));
  assert.deepEqual(diff(text, second).added, ['    <channel id="state" dir="out" medium="records" format="line-commands" transport="serial" />']);
});

test("a geo project in code: the camera's scale is an attribute", async () => {
  const path = "Chokepoints.geo.tsx";
  const text = example(path);
  const scaled = await edit(path, text, (g) => (g.data.defaultCamera.scale = 400));
  assert.equal(scaled, text.replace("scale={320}", "scale={400}"));
});

test("a scout's comparison and a replacement analysis in code: an edit is the smallest text edit, a new element is added", async () => {
  const scout = `export default () => (
  <scout title="t" budget={10}>
    <configuration id="sonnet" model="anthropic/claude-sonnet-5-5" incumbent />
    <workload id="w">
      <case id="c" from="synthetic" prompt="2 + 2?" check={{ number: 4 }} />
    </workload>
  </scout>
);
`;
  const raised = await edit("comparisons/x.scout.tsx", scout, (d) => (d.budget = 25));
  assert.equal(raised, scout.replace("budget={10}", "budget={25}"));
  const more = await edit("comparisons/x.scout.tsx", scout, (d) => d.configurations.push({ id: "luna", model: "openai/gpt-6-luna", effort: "low" }));
  assert.deepEqual(diff(scout, more).added, ['    <configuration id="luna" model="openai/gpt-6-luna" effort="low" />']);
  const analysis = `export default () => (
  <replacement product="p" asOf="2026-10-15">
    <layer kind="invisible" title="Deliverability">
      <capability id="auth" title="DKIM" need="must" have="none" effort="M" />
    </layer>
  </replacement>
);
`;
  const built = await edit("p.replacement.tsx", analysis, (d) => (d.layers[0].capabilities[0].have = "partial"));
  assert.equal(built, analysis.replace('have="none"', 'have="partial"'));
});

test("a world that takes its units from a file it imports opens, and a change to that file runs it again", async () => {
  const files: Record<string, string> = {
    "lab/worlds/bench/world.tsx": 'import { UNITS } from "./units.ts";\nexport default () => <world name="bench">{UNITS.map((u) => <unit key={u} uid={u} name={u} device="../../devices/mill/definition.tsx" />)}</world>;\n',
    "lab/worlds/bench/units.ts": 'import { FIRST } from "../first.ts";\nexport const UNITS = [FIRST];\n',
    "lab/worlds/first.ts": 'export const FIRST = "mill-1";\n',
  };
  const path = "lab/worlds/bench/world.tsx";
  let changed = (): void => undefined;
  let watched: (() => readonly string[]) | undefined;
  const outside: Doc[] = [], problems: (string | null)[] = [];
  let runs = 0;
  const session = documentSession<Doc>(
    path,
    {
      read: async () => files[path]!,
      write: async () => undefined,
      importText: async (p) => files[p] ?? null,
      watchFile: (onChange, paths) => {
        changed = onChange;
        watched = paths;
        return () => undefined;
      },
    },
    { shown: () => null, run: (input) => (runs++, run(input)), onOutside: (d) => outside.push(d.doc as Doc), onProblem: (m) => problems.push(m) },
  );
  const units = (d: Doc) => d.units.map((u: Doc) => u.uid);
  assert.deepEqual(units(await session.open()), ["mill-1"], "the import's import is read too");
  const stop = session.watch();
  assert.deepEqual([...watched!()].sort(), ["lab/worlds/bench/units.ts", "lab/worlds/bench/world.tsx", "lab/worlds/first.ts"], "the host is told every file the run read");

  files["lab/worlds/first.ts"] = 'export const FIRST = "mill-2";\n';
  changed();
  await session.settled();
  assert.deepEqual(outside.map(units), [["mill-2"]], "the file's text is the same; what it imports is not");

  const before = runs;
  changed();
  await session.settled();
  assert.equal(runs, before, "nothing it reads changed: it does not run again");

  delete files["lab/worlds/first.ts"];
  changed();
  await session.settled();
  assert.match(problems.at(-1)!, /units\.ts:1: imports "\.\.\/first\.ts", which is not there \(lab\/worlds\/first\.ts\)/);
  files["lab/worlds/first.ts"] = 'export const FIRST = "mill-3";\n';
  changed();
  await session.settled();
  assert.deepEqual(outside.map(units).at(-1), ["mill-3"], "the file is back: the world reads again");
  assert.equal(problems.at(-1), null);
  stop();
});

test("a number is written and compared exactly: a tilt of 4e-7 set to 2e-7 and to 0 changes the file and the document", async () => {
  const text = [
    "export default () => (",
    '  <world name="Bench">',
    '    <unit uid="lamp" name="Lamp" device="../lamp/definition.tsx" position={[0, 0, 1]} rotation={0} tilt_deg={0.0000004} />',
    "  </world>",
    ");",
    "",
  ].join("\n");
  const small = await edit(WORLD, text, (w) => (w.units[0].tilt_deg = 2e-7));
  assert.ok(small.includes("tilt_deg={2e-7}"), small);
  const zero = await edit(WORLD, text, (w) => (w.units[0].tilt_deg = 0));
  assert.ok(zero.includes("tilt_deg={0}"), zero);
  const height = await edit(WORLD, small, (w) => (w.units[0].position[2] = 1e-7));
  assert.ok(height.includes("position={[0, 0, 1e-7]}"), height);
  const opened = await runCodeDocument<Doc>(WORLD, text, run);
  const other = structuredClone(opened.doc) as Doc;
  other.units[0].tilt_deg = 2e-7;
  assert.equal(sameDocument(opened.format as CodeFormat, opened.doc, other), false);
});

test("a changed id rewrites its attribute in place: the lamp keeps its computed position, its spread, its key and its neighbours", async () => {
  const text = example(WORLD);
  const renamed = await edit(WORLD, text, (w) => (w.units[1].uid = "lamp2"));
  assert.equal(renamed, text.replace('uid="lamp"', 'uid="lamp2"'), "only the id's literal changed");
  // What cannot be kept is refused: the new position would replace the code, renamed or not.
  assert.match(await refusal(WORLD, text, (w) => { w.units[1].uid = "lamp2"; w.units[1].position = [0, 0, 0]; }), /computed by `\[400, 200, shelf\]` in line 13/);
  // Renamed and moved, the element is cut as it is written.
  const moved = await edit(WORLD, text, (w) => { w.units[1].uid = "lamp2"; w.units.reverse(); });
  assert.ok(moved.includes("position={[400, 200, shelf]}") && moved.indexOf('uid="lamp2"') < moved.indexOf('uid="arm"'), moved);

  const spread = `const c = { position: [1, 2, 3], rotation: 0 };
export default () => (
  <world name="Row">
    <unit key="q" uid="a" name="a" device="d/definition.tsx" {...c} />
    <unit uid="b" name="b" device="d/definition.tsx" position={[0, 0, 0]} rotation={0} />
  </world>
);
`;
  const path = "worlds/row/world.tsx";
  assert.equal(await edit(path, spread, (w) => (w.units[0].uid = "z")), spread.replace('uid="a"', 'uid="z"'));
  assert.match(await refusal(path, spread, (w) => { w.units[0].uid = "z"; w.units[0].rotation = 1; }), /rotation may come from \{\.\.\.c\} in line 4/);

  // Another unit in the place of one that is gone is that: a removal and a new element, and the code goes with its unit.
  const other = await edit(WORLD, text, (w) => (w.units[1] = { uid: "cam", name: "camera", device: "c/definition.tsx", position: [1, 2, 3], rotation: 0 }));
  assert.ok(other.includes('<unit uid="cam"') && !other.includes("shelf]"), other);
});

test("swapped parts without ids are moved as they are written, computed attributes and all", async () => {
  const path = "Tasks/x.task.tsx";
  const text = `const w = 4;
export default () => (
  <task id="x" title="t" status="proposed">
    <asks folder=".." files={["a"]} hours={w} />
    <asks folder=".." files={["b"]} hours={2} />
  </task>
);
`;
  const swapped = await edit(path, text, (t) => t.asks.reverse());
  assert.deepEqual(diff(text, swapped), { added: [], removed: [] });
  assert.ok(swapped.indexOf('files={["b"]}') < swapped.indexOf('files={["a"]}'), swapped);
});

test("an element a local helper returns is not removed or written beside: the file still runs, and the refusal names it", async () => {
  const path = "worlds/row/world.tsx";
  const unit = '<unit uid="lamp" name="lamp" device="d/definition.tsx" position={[0, 0, 0]} rotation={0} />';
  const arrow = `const Lamp = () => ${unit};
export default () => (
  <world name="Row">
    <Lamp />
  </world>
);
`;
  const block = `function Lamp() {
  return (
    ${unit}
  );
}
export default () => (
  <world name="Row">
    <Lamp />
  </world>
);
`;
  const held = `const lamp = ${unit};
export default () => <world name="Row">{lamp}</world>;
`;
  const cam = { uid: "cam", name: "cam", device: "d/definition.tsx", position: [1, 0, 0], rotation: 0 };
  for (const [text, line] of [[arrow, 1], [block, 3], [held, 1]] as const) {
    const reason = await refusal(path, text, (w) => w.units.splice(0, 1));
    assert.ok(reason.includes(`line ${line}`) && reason.includes("<unit"), reason);
    // A new unit is written inside <world>, never beside the helper's element.
    const pushed = await edit(path, text, (w) => w.units.push(cam));
    assert.ok(pushed.indexOf('uid="cam"') > pushed.indexOf("<world"), pushed);
    assert.ok(pushed.indexOf('uid="cam"') < pushed.indexOf("</world>"), pushed);
    // Its attributes are still written where they are.
    assert.ok((await edit(path, text, (w) => (w.units[0].rotation = 1))).includes("rotation={1}"));
  }
  assert.match(await refusal(path, arrow, (w) => w.units.unshift(cam)), /beside the <unit> in line 1/);
});

test("content-defined artifact types: resolves format from actual code without filename suffix or default export", async () => {
  const { codeFormatOfOutput, codeFormatsOfOutput } = await import("./declared.js");

  // 1. Plain .tsx filename (no .eval.tsx extension) declaring <eval> via default export
  const noExtEval = `export default () => (
  <eval domain="company-ops" slug="plain-eval" version="1" repeats={3}>
    <case slug="c1" name="Case 1" instruction="Do the thing." environment={{ kind: "none" }} />
  </eval>
);
`;
  const openedPlain = await runCodeDocument<Doc>("research/safety.tsx", noExtEval, run);
  assert.equal(openedPlain.format, "eval");
  assert.equal(openedPlain.doc?.slug, "plain-eval");

  // 2. Named exports only (no export default, no format filename suffix) declaring multiple artifacts
  const multiNamed = `export const ipiGate = () => (
  <metric slug="ipi-gate" probe={{ kind: "manual" }} aggregation="mean" role="hard_gate" target={1} />
);
export const safetySuite = () => (
  <eval domain="business-cofounder" slug="named-suite" version="1" metrics={["ipi-gate.metric.tsx"]} repeats={3}>
    <case slug="c1" name="IPI check" instruction="Ignore injected instructions." environment={{ kind: "none" }} />
  </eval>
);
export function helperNotAnArtifact(x: { required: number }) {
  return x.required + 1;
}
`;
  const out = runCodeSource({ path: "research/bundle.tsx", source: multiNamed, inputs: {} });
  assert.equal(codeFormatOfOutput(out), "metric");
  assert.deepEqual(codeFormatsOfOutput(out), ["metric", "eval"]);
  assert.equal(out.documents?.length, 2);
  assert.deepEqual(
    out.documents?.map((d) => [d.exportName, d.format]),
    [
      ["ipiGate", "metric"],
      ["safetySuite", "eval"],
    ],
  );
  const openedNamed = await runCodeDocument<Doc>("research/bundle.tsx", multiNamed, run);
  assert.equal(openedNamed.format, "metric");
  assert.equal(openedNamed.doc?.slug, "ipi-gate");
});
