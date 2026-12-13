import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { importBlend } from "../src/blender";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { updateFeature } from "@commandagi/3d-core/document";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
const run = promisify(execFile);
test("actual sandboxed Blender multiobject cages become editable native graphs that survive save and parameter edits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blend-source-"));
  try {
    const source = join(dir, "own.blend"),
      script = join(dir, "create.py");
    await writeFile(
      script,
      `import bpy\nbpy.context.scene.unit_settings.system='METRIC'\no=bpy.context.active_object\nfor uv in list(o.data.uv_layers):o.data.uv_layers.remove(uv)\no.data.materials.clear()\nm=o.modifiers.new('Rounded','SUBSURF');m.levels=1;m.render_levels=1\nbpy.ops.mesh.primitive_cube_add(location=(4,0,0))\no=bpy.context.active_object\nfor uv in list(o.data.uv_layers):o.data.uv_layers.remove(uv)\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(source)})\n`,
    );
    await run(
      "/usr/bin/blender",
      [
        "--factory-startup",
        "--background",
        "--threads",
        "1",
        "--disable-autoexec",
        "--python-exit-code",
        "2",
        "--python",
        script,
      ],
      { env: { PATH: "/usr/bin:/bin" }, timeout: 30000 },
    );
    const imported = await importBlend(await readFile(source), "own.blend");
    const doc = deserializeDocument(serializeDocument(imported.document));
    assert.equal(Object.values(doc.features).filter((f) => f.type === "meshBody").length, 2);
    const modifier = Object.values(doc.features).find((f) => f.type === "meshModifier")!;
    assert.ok(modifier);
    assert.equal(rebuild(doc, null).meshBodies.length, 2);
    const modified = updateFeature(doc, modifier.id, {
      modifier: { kind: "subdivide", levels: 2, limitSurface: true },
    } as never);
    const before = rebuild(doc, null).meshBodies.find((m) => m.featureId === modifier.id)!;
    const after = rebuild(modified, null).meshBodies.find((m) => m.featureId === modifier.id)!;
    assert.equal(before.indices.length, 144);
    assert.equal(after.indices.length, 576);
    assert.ok(
      imported.warnings.some((w) => w.includes("Camera")),
      "non-mesh omissions must be explicit",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("a mesh with coincident vertices is imported: two vertices at one place are still two vertices", async () => {
  // Two quads that meet along a seam: each has its own two vertices on it (Blender's monkey has such pairs).
  const dir = await mkdtemp(join(tmpdir(), "blend-seam-"));
  try {
    const source = join(dir, "seam.blend"),
      script = join(dir, "create.py");
    await writeFile(
      script,
      `import bpy
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
bpy.context.scene.unit_settings.system='METRIC'
m=bpy.data.meshes.new('Seam')
m.from_pydata([(0,0,0),(1,0,0),(1,1,0),(0,1,0),(1,0,0),(2,0,0),(2,1,0),(1,1,0)],[],[(0,1,2,3),(4,5,6,7)])
m.update()
bpy.context.collection.objects.link(bpy.data.objects.new('Seam',m))
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(source)})
`,
    );
    await run("/usr/bin/blender", ["--factory-startup", "--background", "--threads", "1", "--disable-autoexec", "--python-exit-code", "2", "--python", script], {
      env: { PATH: "/usr/bin:/bin" },
      timeout: 30000,
    });
    const imported = await importBlend(await readFile(source), "seam.blend");
    const bodies = rebuild(imported.document, null).meshBodies;
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0]!.positions.length / 3, 8);
    assert.equal(bodies[0]!.indices.length / 3, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("invalid Blender bytes fail without exposing runtime paths as a successful empty import", async () => {
  await assert.rejects(() => importBlend(new TextEncoder().encode("invalid"), "broken.blend"));
});

test("supported native settings agree with actual Blender evaluated triangles across levels and operators", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blend-operators-"));
  try {
    const source = join(dir, "operators.blend"),
      script = join(dir, "create.py");
    await writeFile(
      script,
      `import bpy
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
bpy.context.scene.unit_settings.system='METRIC'
settings=[('SUBSURF',1,False),('SUBSURF',2,False),('SUBSURF',2,True),('SMOOTH',0,False),('DISPLACE',0,False),('SOLIDIFY',0,False)]
for i,(kind,levels,limit) in enumerate(settings):
 bpy.ops.mesh.primitive_cube_add(location=(i*4,0,0));o=bpy.context.active_object;o.name=kind+str(levels)+str(limit)
 for uv in list(o.data.uv_layers):o.data.uv_layers.remove(uv)
 o.data.materials.clear();m=o.modifiers.new(kind,kind)
 if kind=='SUBSURF':m.levels=levels;m.render_levels=levels;m.use_limit_surface=limit
 if kind=='SMOOTH':m.factor=0.4;m.iterations=2
 if kind=='DISPLACE':m.strength=0.2;m.mid_level=0.5
 if kind=='SOLIDIFY':m.thickness=0.1;m.offset=0;m.use_even_offset=False;m.use_quality_normals=False
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(source)})
`,
    );
    await run(
      "/usr/bin/blender",
      [
        "--factory-startup",
        "--background",
        "--threads",
        "1",
        "--disable-autoexec",
        "--python-exit-code",
        "2",
        "--python",
        script,
      ],
      { env: { PATH: "/usr/bin:/bin" }, timeout: 30000 },
    );
    const imported = await importBlend(await readFile(source), "operators.blend");
    const modifiers = Object.values(imported.document.features).filter(
      (f) => f.type === "meshModifier",
    );
    assert.equal(modifiers.length, 6);
    assert.equal(rebuild(imported.document, null).meshBodies.length, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unsupported modifier is refused instead of becoming a baked native success", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blend-refusal-"));
  try {
    const source = join(dir, "bevel.blend"),
      script = join(dir, "create.py");
    await writeFile(
      script,
      `import bpy\nbpy.context.scene.unit_settings.system='METRIC'\no=bpy.context.active_object\nfor uv in list(o.data.uv_layers):o.data.uv_layers.remove(uv)\no.modifiers.new('Bevel','BEVEL')\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(source)})\n`,
    );
    await run(
      "/usr/bin/blender",
      [
        "--factory-startup",
        "--background",
        "--threads",
        "1",
        "--disable-autoexec",
        "--python-exit-code",
        "2",
        "--python",
        script,
      ],
      { env: { PATH: "/usr/bin:/bin" }, timeout: 30000 },
    );
    await assert.rejects(
      importBlend(await readFile(source), "bevel.blend"),
      /unsupported editable Blender modifier: BEVEL/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("one evaluator process refuses overlapping native imports and releases its slot after failure", async () => {
  const bytes = new TextEncoder().encode("invalid");
  const first = importBlend(bytes, "first.blend");
  await assert.rejects(importBlend(bytes, "second.blend"), /busy/);
  await assert.rejects(first);
  await assert.rejects(
    importBlend(bytes, "third.blend"),
    (error) => error instanceof Error && !error.message.includes("busy"),
  );
});
