// The layer set a SimReady asset ships: a root stage that references a payload layer, which references
// the geometry layer with a <Prim/Path>, whose materials name PNGs in another folder, plus a subLayer
// and an MDL shader. These fixtures carry the real structure (composition arcs, `../` texture paths,
// OmniPBR-style MDL) with two triangles instead of the asset's meshes, so the test needs no download.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { MeshBodyFeature } from "@commandagi/3d-core/types";
import { crateStatements, importUsdFile, importUsdLayer, parseUsda, showArc, showPath, showToken } from "./usd";
import { type CrateListOp, readCrate } from "./usdCrate";

const ROOT = new URL("./usd-fixtures/simready/", import.meta.url);

function fixture(path: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(path, ROOT))));
}

/** The Drive reader the 3D editor supplies for a file's siblings, over the fixture folder. */
function reader(overrides: Record<string, Uint8Array | null> = {}) {
  const asked: string[] = [];
  const read = async (path: string): Promise<Uint8Array | null> => {
    asked.push(path);
    if (path in overrides) return overrides[path]!;
    try {
      return fixture(path);
    } catch {
      return null;
    }
  };
  return { read, asked };
}

function text(path: string): string {
  return new TextDecoder().decode(fixture(path));
}

function body(feature: unknown): MeshBodyFeature {
  assert.ok(feature && typeof feature === "object", "the import should produce a mesh body");
  const mesh = feature as MeshBodyFeature;
  assert.equal(mesh.type, "meshBody");
  return mesh;
}

test("a stage composes the layers it references, payloads and sublayers", async () => {
  const { read, asked } = reader();
  const imported = await importUsdLayer("root.usda", text("root.usda"), {
    fileName: "root.usda",
    readAsset: read,
  });
  const mesh = body(imported.feature);

  // The root names ./payloads/physics.usda as a subLayer and ./payloads/assembly.usda as a reference;
  // assembly references ./mesh.usda with a prim path, and mesh's material references ./materials.usda.
  assert.deepEqual(asked, [
    "payloads/physics.usda",
    "payloads/assembly.usda",
    "payloads/mesh.usda",
    "payloads/materials.usda",
    "Textures/panel_alb.png",
    "Textures/panel_nor.png",
    "Textures/panel_orm.png",
  ]);

  // The panel (2 triangles, split to 6 vertices by its face-corner UVs) and the collider from the
  // subLayer (3 vertices, 1 triangle). Neither layer is readable without composition: root.usda itself
  // holds no mesh.
  assert.equal(mesh.positions.length / 3, 9);
  assert.equal(mesh.indices.length / 3, 3);

  // The referencing prim's transform is the stronger opinion: the root's +0.01 m replaces the assembly's
  // +0.005 m, it does not add to it. OpenUSD 26.11 composes this stage with the panel at 10 mm.
  const xs = mesh.positions.filter((_, index) => index % 3 === 0);
  assert.ok(Math.abs(Math.min(...xs) - 10) < 1e-6, `panel starts at 10 mm, got ${Math.min(...xs)}`);
  assert.ok(Math.abs(Math.max(...xs) - 300) < 1e-6, `the collider reaches 300 mm, got ${Math.max(...xs)}`);
  assert.deepEqual(imported.warnings, []);
});

test("the panel's face-corner UVs become one UV pair per vertex", async () => {
  const { read } = reader();
  const imported = await importUsdLayer("root.usda", text("root.usda"), { readAsset: read });
  const mesh = body(imported.feature);
  // The panel is split at its seams (6 corners), the collider keeps its three vertices: 9 UV pairs.
  assert.equal(mesh.sourceUv?.length, 18);
  assert.deepEqual(mesh.sourceUv?.slice(0, 12), [0, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 0]);
});

test("an unresolved reference fails the import with the file it looked for", async () => {
  // The panel's reference is gone, and so is the subLayer's collider: nothing is left to draw.
  const { read } = reader({ "payloads/mesh.usda": null, "payloads/physics.usda": null });
  await assert.rejects(
    () => importUsdLayer("root.usda", text("root.usda"), { readAsset: read }),
    (error: Error) => {
      assert.match(error.message, /no Mesh prims/);
      assert.match(error.message, /payloads\/mesh\.usda was not found/);
      return true;
    },
  );
});

test("without a reader the stage is read as the one layer it is, and holds no geometry", () => {
  // The pure single-layer entry point: root.usda has no mesh of its own.
  assert.throws(() => parseUsda(text("root.usda")), /no Mesh prims/);
  assert.throws(() => importUsdFile("root.usda", text("root.usda")), /no Mesh prims/);
});

test("a UsdPreviewSurface material carries its albedo, normal and packed ORM textures", async () => {
  const { read } = reader();
  const imported = await importUsdLayer("root.usda", text("root.usda"), { readAsset: read });
  const mesh = body(imported.feature);
  const material = mesh.sourceMaterials?.[0];
  assert.ok(material, "the bound material should be carried onto the body");
  assert.equal(material.name, "panel_mat");
  assert.equal(material.color, "#cc331a");
  assert.equal(material.metalness, 1);
  assert.equal(material.roughness, 0.4);

  const albedo = material.textures?.map;
  assert.equal(albedo?.kind, "image");
  const expected = Buffer.from(fixture("Textures/panel_alb.png")).toString("base64");
  assert.equal(albedo?.kind === "image" ? albedo.data : "", `data:image/png;base64,${expected}`);
  assert.equal(albedo?.kind === "image" ? albedo.colorSpace : undefined, "srgb");

  const normal = material.textures?.normalMap;
  assert.equal(normal?.kind, "image");
  // One packed ORM image serves three slots, each taking its own channel (R = AO, G = roughness, B = metal).
  assert.equal(material.textures?.roughnessMap?.channel, 1);
  assert.equal(material.textures?.metalnessMap?.channel, 2);
  assert.equal(
    material.textures?.roughnessMap?.kind === "image" ? material.textures.roughnessMap.data : "",
    material.textures?.metalnessMap?.kind === "image" ? material.textures.metalnessMap.data : "",
  );
  // The panel keeps its one material; the collider from the subLayer binds none.
  assert.equal(mesh.sourceMaterials?.length, 1);
  assert.deepEqual(mesh.materialGroups, [{ start: 0, count: 6, materialIndex: 0 }]);
});

/** A released SimReady asset in `usd-fixtures/simready/nvidia/<folder>`, read by its paths. Its textures are not
 *  in the fixture (they are 0.5 to 33 MB each): every PNG is answered with the panel's small PNG. */
function simreadyAsset(folder: string, rootName: string, overrides: Record<string, Uint8Array | null> = {}) {
  const asset = new URL(`./usd-fixtures/simready/nvidia/${folder}`, import.meta.url);
  const png = fixture("Textures/panel_alb.png");
  const asked: string[] = [];
  const read = async (path: string): Promise<Uint8Array | null> => {
    asked.push(path);
    if (path in overrides) return overrides[path]!;
    if (path.endsWith(".png")) return png;
    try {
      return new Uint8Array(readFileSync(fileURLToPath(new URL(path, asset))));
    } catch {
      return null;
    }
  };
  const bytes = (path: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(path, asset))));
  return { read, asked, bytes, root: bytes(rootName) };
}

/** NVIDIA's accessory_eyeglasses_a01 as released: a binary root crate, text payload layers and a binary
 *  geometry crate (usd-fixtures/simready/nvidia/README.md). */
function eyeglasses(overrides: Record<string, Uint8Array | null> = {}) {
  return simreadyAsset("", "sm_accessory_eyeglasses_a01_01.usd", overrides);
}

/** NVIDIA's office chair chair_office_amf_black_a01 as released (usd-fixtures/simready/nvidia/
 *  chair_office_amf_black_a01/README.md): the same layer set, its root crate's path table holding one index
 *  more than the paths it encodes. */
function chair() {
  return simreadyAsset("chair_office_amf_black_a01/", "sm_chair_office_amf_black_a01_01.usd");
}

function bounds(positions: ArrayLike<number>): { lo: number[]; hi: number[] } {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    lo[index % 3] = Math.min(lo[index % 3]!, positions[index]!);
    hi[index % 3] = Math.max(hi[index % 3]!, positions[index]!);
  }
  return { lo, hi };
}

test("a real SimReady asset's binary root and geometry crates compose into its meshes and materials", async () => {
  const { read, asked, root } = eyeglasses();
  const imported = await importUsdLayer("sm_accessory_eyeglasses_a01_01.usd", root, {
    fileName: "sm_accessory_eyeglasses_a01_01.usd",
    readAsset: read,
  });
  const mesh = body(imported.feature);

  // The root selects MuJoCo = Disabled, Newton = Disabled, PhysX = Enabled: each selected variant's payload is
  // read, the variants before the root's reference to base.usda (V before R). PhysX's payload references
  // instances_physx.usda, whose prims reference the geometry crate's meshes by prim path; base.usda brings its
  // sublayer Physics/physics.usda and instances.usda. Every layer is read by its path, once.
  assert.deepEqual(
    asked.filter((path) => !path.endsWith(".png")),
    [
      "payloads/MuJoCo/disabled.usda",
      "payloads/Newton/disabled.usda",
      "payloads/PhysX/enabled.usda",
      "payloads/instances_physx.usda",
      "payloads/materials.usda",
      "payloads/geometries.usd",
      "payloads/base.usda",
      "payloads/Physics/physics.usda",
      "payloads/instances.usda",
    ],
  );

  // OpenUSD 26.11 composes this asset to 4 meshes and 42,168 triangles, within these bounds (mm).
  assert.equal(mesh.indices.length / 3, 42168);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((value, index) => {
    lo[index % 3] = Math.min(lo[index % 3]!, value);
    hi[index % 3] = Math.max(hi[index % 3]!, value);
  });
  const expectedLo = [-96.072, -87.161, 0.106];
  const expectedHi = [48.508, 87.16, 57.03];
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(lo[axis]! - expectedLo[axis]!) < 1e-3, `min ${axis}: ${lo[axis]} vs ${expectedLo[axis]}`);
    assert.ok(Math.abs(hi[axis]! - expectedHi[axis]!) < 1e-3, `max ${axis}: ${hi[axis]} vs ${expectedHi[axis]}`);
  }
  assert.equal(mesh.sourceUv?.length, (mesh.positions.length / 3) * 2);

  assert.deepEqual(imported.warnings, []);

  // The material bindings are instance-local paths (`</Instances/base_01_mesh_00/VisualMaterials/…>`);
  // they resolve to the three materials NVIDIA authored, by name.
  const names = [...new Set(mesh.sourceMaterials?.map((material) => material.name))];
  assert.deepEqual(names.sort(), [
    "m_opaque__metal__accessory_eyeglasses_a01",
    "m_opaque__plastic__accessory_eyeglasses_a01",
    "m_trans__glass__accessory_eyeglasses_a",
  ]);

  // The shader networks name their PNGs relative to the material layer (`../Textures/…`), and the packed
  // ORM map feeds roughness and metalness from its G and B channels.
  assert.ok(asked.includes("Textures/t_accessory_eyeglasses_frame_alb.png"), asked.join(", "));
  const metal = mesh.sourceMaterials?.find((material) => material.name?.includes("metal"));
  assert.equal(metal?.textures?.map?.kind, "image");
  assert.equal(metal?.textures?.roughnessMap?.channel, 1);
  assert.equal(metal?.textures?.metalnessMap?.channel, 2);
});

// OpenUSD 26.11 (usd-core) composes the released asset, PhysX = Enabled, to these authored values (the root's
// selection; the PhysX payload references instances_physx.usda, base.usda's sublayer Physics/physics.usda holds
// the rigid bodies and the physics materials). Lengths in mm, mass in kg, inertia in kg·mm².
test("SimReady's PhysX variant composes: the part carries its rigid bodies, SDF colliders and physics materials", async () => {
  const { read, root } = eyeglasses();
  const { feature, physics } = await importUsdLayer("sm_accessory_eyeglasses_a01_01.usd", root, { readAsset: read });
  const mesh = body(feature);

  assert.deepEqual(
    physics.bodies.map((rigid) => [rigid.path, rigid.mass]),
    [
      ["/RootNode/Geometry/base_01_obj_00", 0.012804377],
      ["/RootNode/Geometry/glass_01_obj_00", 0.15072262],
      ["/RootNode/Geometry/arm_02_obj_00", 0.0057755406],
      ["/RootNode/Geometry/arm_01_obj_00", 0.005775589],
    ],
  );
  const base = physics.bodies[0]!;
  assert.deepEqual(base.centerOfMass?.map((v) => +v.toFixed(5)), [43.6097, -0.08147, 29.2707]);
  assert.deepEqual(base.diagonalInertia?.map((v) => +v.toFixed(4)), [28.3461, 3.1398, 25.407]);
  assert.deepEqual(base.material, {
    path: "/RootNode/PhysicsMaterials/physics_mat_m_opaque__metal__accessory_eyeglasses_a01",
    density: 2700,
    staticFriction: 0.61,
    dynamicFriction: 0.47,
    restitution: 0.1,
  });

  // Only the PhysX variant authors the colliders' approximation (and PhysX's own collision schemas).
  const colliders = physics.bodies.flatMap((rigid) => rigid.colliders);
  assert.equal(colliders.length, 4);
  for (const collider of colliders) {
    assert.equal(collider.approximation, "sdf", collider.path);
    assert.ok(collider.schemas.includes("PhysxSDFMeshCollisionAPI"), collider.path);
  }
  const glass = colliders.find((collider) => collider.path.endsWith("glass_01_mesh_00"))!;
  assert.equal(glass.mass, 0.15072262);
  assert.equal(glass.material?.density, 2500);
  assert.deepEqual(glass.principalAxes, [0.7071068, 0, 0, 0.70710677]);
  // Each collider names its own triangles in the imported body, and together they are all of them.
  assert.equal(colliders.reduce((total, collider) => total + (collider.triangles?.count ?? 0), 0), mesh.indices.length);
  assert.deepEqual(
    physics.materials.map((material) => [material.path.split("/").pop(), material.density]),
    [
      ["physics_mat_m_opaque__metal__accessory_eyeglasses_a01", 2700],
      ["physics_mat_m_trans__glass__accessory_eyeglasses_a", 2500],
      ["physics_mat_m_opaque__plastic__accessory_eyeglasses_a01", 950],
    ],
  );
});

// OpenUSD 26.11 (usd-core) composes NVIDIA's office chair to one mesh of 32,253 triangles within the bounds below
// (mm; the asset's own `asset_extents` is 0.540 × 0.572 × 0.810 m), its faces bound to four materials by
// GeomSubsets, and one rigid body of 7.449253 kg. Before the crate reader decoded the PATHS section by its
// encoded count, the root's prims sat at wrong paths, no payload was requested and the import said
// "no Mesh prims".
test("a SimReady office chair imports: its payload layers are requested and compose to OpenUSD's mesh", async () => {
  const { read, asked, root } = chair();
  const imported = await importUsdLayer("sm_chair_office_amf_black_a01_01.usd", root, {
    fileName: "sm_chair_office_amf_black_a01_01.usd",
    readAsset: read,
  });
  const mesh = body(imported.feature);

  // The three selected variants' payloads, the PhysX payload's instances, the materials and the geometry crate
  // they reference, then the root's reference to base.usda with its sublayer: every layer, once, by its path.
  assert.deepEqual(
    asked.filter((path) => path.endsWith(".usd") || path.endsWith(".usda")),
    [
      "payloads/MuJoCo/disabled.usda",
      "payloads/Newton/disabled.usda",
      "payloads/PhysX/enabled.usda",
      "payloads/instances_physx.usda",
      "payloads/materials.usda",
      "payloads/geometries.usd",
      "payloads/base.usda",
      "payloads/Physics/physics.usda",
      "payloads/instances.usda",
    ],
  );

  assert.equal(mesh.indices.length / 3, 32253);
  const { lo, hi } = bounds(mesh.positions);
  const expectedLo = [-269.859, -286.141, 0];
  const expectedHi = [269.859, 286.142, 809.605];
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(lo[axis]! - expectedLo[axis]!) < 1e-3, `min ${axis}: ${lo[axis]} vs ${expectedLo[axis]}`);
    assert.ok(Math.abs(hi[axis]! - expectedHi[axis]!) < 1e-3, `max ${axis}: ${hi[axis]} vs ${expectedHi[axis]}`);
  }
  // An office chair stands about 0.6 to 1.2 m tall, Z up.
  assert.ok(hi[2]! - lo[2]! > 600 && hi[2]! - lo[2]! < 1200, `height ${hi[2]! - lo[2]!} mm`);

  // Four materialBind subsets; OpenUSD gives each its faces' triangles (indices: three per triangle).
  assert.deepEqual(
    mesh.materialGroups?.map((group) => [mesh.sourceMaterials?.[group.materialIndex]?.name, group.count]),
    [
      ["opaque__metal__painted_black_a", 36864],
      ["opaque__plastic__rough_black_a", 15168],
      ["opaque__fabric__black_a", 15753],
      ["opaque__plastic__grainy_black_a", 28974],
    ],
  );

  const [rigid] = imported.physics.bodies;
  assert.equal(imported.physics.bodies.length, 1);
  assert.equal(rigid?.path, "/RootNode/Geometry/sm_chair_office_amf_a01_obj_00");
  assert.equal(rigid?.colliders[0]?.mass, 7.449253);
  assert.equal(rigid?.colliders[0]?.approximation, "sdf");

  // The fixture leaves out the MDL modules; only their absence is said.
  assert.deepEqual(
    [...new Set(imported.warnings)],
    ["USD: MDL source_assets/OmniPBR.mdl was not found, so its PNG textures were not carried."],
  );
});

test("a crate whose path table holds more indices than it encodes reads every prim at its path", () => {
  const { root } = chair();
  const { specsByPath } = readCrate(root);
  // 29 indices in the table, 28 paths encoded: the variants' payloads sit on /RootNode, as OpenUSD reads them.
  assert.ok(specsByPath["/RootNode"], Object.keys(specsByPath).join(", "));
  assert.deepEqual(specsByPath["/RootNode/{PhysX=Enabled}"]?.fields.payload, {
    isExplicit: false,
    explicit: [],
    added: [],
    prepended: [{ assetPath: "./payloads/PhysX/enabled.usda", primPath: "" }],
    appended: [],
    deleted: [],
    ordered: [],
  });
});

test("payloads compose in each form: a list op, a prim path, a path without ./, under a referenced prim", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const triangle = (name: string, x: number) => `def Mesh "${name}"
{
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
    point3f[] points = [(${x}, 0, 0), (${x + 1}, 0, 0), (${x}, 1, 0)]
}
`;
  const head = `#usda 1.0
(
    metersPerUnit = 0.001
    upAxis = "Z"
)
`;
  const layers: Record<string, Uint8Array> = {
    // A prim path, and no ./ before the folder.
    "parts/a.usda": encode(`${head}def Xform "Holder"
{
    ${triangle("A", 0)}
}
`),
    // A layer that a reference brings in, whose prim appends a payload of its own, relative to its own folder.
    "parts/b.usda": encode(`${head}def Xform "B" (
    append payload = @./c.usda@
)
{
}
`),
    "parts/c.usda": encode(`${head}def Xform "C"
{
    ${triangle("C", 20)}
}
`),
    "d.usda": encode(`${head}def Xform "D"
{
    ${triangle("D", 40)}
}
`),
  };
  const asked: string[] = [];
  const read = async (path: string) => {
    asked.push(path);
    return layers[path] ?? null;
  };
  const root = `${head}def Xform "Root" (
    prepend payload = @parts/a.usda@</Holder>
    append payload = [@./d.usda@]
)
{
    def Xform "Child" (
        references = @./parts/b.usda@
    )
    {
    }
}
`;
  const imported = await importUsdLayer("root.usda", root, { readAsset: read });
  const mesh = body(imported.feature);
  assert.deepEqual(asked.sort(), ["d.usda", "parts/a.usda", "parts/b.usda", "parts/c.usda"]);
  assert.equal(mesh.indices.length / 3, 3);
  const xs = [...new Set(mesh.positions.filter((_, index) => index % 3 === 0))].sort((a, b) => a - b);
  assert.deepEqual(xs, [0, 1, 20, 21, 40, 41]);
  assert.deepEqual(imported.warnings, []);
});

test("a GeomSubset binds its faces' material; the faces no subset names keep the mesh's own", async () => {
  // Three quads: the mesh binds Red, a materialBind subset gives face 1 Blue, and a subset of another family
  // (not a material binding) names face 2, which stays Red.
  const layer = `#usda 1.0
(
    metersPerUnit = 0.001
    upAxis = "Z"
)
def Xform "Root"
{
    def Mesh "Panel" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {
        int[] faceVertexCounts = [4, 4, 4]
        int[] faceVertexIndices = [0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6]
        point3f[] points = [(0, 0, 0), (1, 0, 0), (2, 0, 0), (3, 0, 0), (0, 1, 0), (1, 1, 0), (2, 1, 0), (3, 1, 0)]
        rel material:binding = </Root/Looks/Red>

        def GeomSubset "blue" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        )
        {
            uniform token elementType = "face"
            uniform token familyName = "materialBind"
            int[] indices = [1]
            rel material:binding = </Root/Looks/Blue>
        }

        def GeomSubset "seam"
        {
            uniform token elementType = "face"
            uniform token familyName = "uvSeams"
            int[] indices = [2]
            rel material:binding = </Root/Looks/Blue>
        }
    }

    def Scope "Looks"
    {
        def Material "Red"
        {
        }

        def Material "Blue"
        {
        }
    }
}
`;
  const imported = await importUsdLayer("panel.usda", layer, { readAsset: async () => null });
  const mesh = body(imported.feature);
  assert.deepEqual(
    mesh.materialGroups?.map((group) => [mesh.sourceMaterials?.[group.materialIndex]?.name, group.start, group.count]),
    [
      ["Red", 0, 12],
      ["Blue", 12, 6],
    ],
  );
  // Blue's two triangles are face 1's: the points at x = 1 and x = 2.
  const blue = mesh.indices.slice(12, 18).map((point) => mesh.positions[point * 3]);
  assert.deepEqual([...new Set(blue)].sort(), [1, 2]);
});

test("a stronger layer's variant selection wins: placed with PhysX = Disabled, the colliders have no SDF", async () => {
  const { read, asked } = eyeglasses();
  const placed = `#usda 1.0
(
    defaultPrim = "Placed"
    metersPerUnit = 1
    upAxis = "Z"
)

def Xform "Placed" (
    references = @./sm_accessory_eyeglasses_a01_01.usd@
    variants = {
        string PhysX = "Disabled"
    }
)
{
}
`;
  const { feature, physics, warnings } = await importUsdLayer("placed.usda", placed, { readAsset: read });
  // OpenUSD composes this stage with PhysX = Disabled: the same 42,168 triangles and rigid bodies, colliders
  // with no approximation authored.
  assert.equal(body(feature).indices.length / 3, 42168);
  assert.ok(asked.includes("payloads/PhysX/disabled.usda"));
  assert.ok(!asked.includes("payloads/PhysX/enabled.usda"));
  assert.equal(physics.bodies.length, 4);
  assert.equal(physics.bodies[0]!.path, "/Placed/Geometry/base_01_obj_00");
  for (const rigid of physics.bodies)
    for (const collider of rigid.colliders) assert.equal(collider.approximation, undefined, collider.path);
  // The joints the asset's layer names by its own paths (`</RootNode/Geometry/…>`) reach the bodies the reference
  // put under /Placed, as OpenUSD maps a referenced layer's paths, and so do the physics materials.
  assert.deepEqual(
    physics.joints.map((joint) => [joint.path, joint.kind, joint.body0, joint.body1]),
    [
      ["/Placed/Joints/joint_arm_02_joint_00", "revolute", "/Placed/Geometry/base_01_obj_00", "/Placed/Geometry/arm_02_obj_00"],
      ["/Placed/Joints/joint_arm_01_joint_00", "revolute", "/Placed/Geometry/base_01_obj_00", "/Placed/Geometry/arm_01_obj_00"],
      ["/Placed/Joints/joint_glass_01_joint_00", "fixed", "/Placed/Geometry/base_01_obj_00", "/Placed/Geometry/glass_01_obj_00"],
    ],
  );
  assert.equal(physics.bodies[0]!.material?.density, 2700);
  assert.deepEqual(warnings, []);
});

/** A PNG of `width` × `height` RGBA pixels, (x, y) → (x, y, x + y, 255) mod 256, stored without compression,
 *  so its file is as large as its pixels. */
function storedPng(width: number, height: number): Uint8Array {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 4] = x & 255;
      raw[row + 2 + x * 4] = y & 255;
      raw[row + 3 + x * 4] = (x + y) & 255;
      raw[row + 4 + x * 4] = 255;
    }
  }
  const chunkOf = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const named = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunkOf("IHDR", ihdr),
      chunkOf("IDAT", deflateSync(raw, { level: 0 })),
      chunkOf("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** The pixels of an unfiltered 8-bit PNG (what the importer writes). */
function pngPixels(png: Buffer): { width: number; height: number; channels: number; pixel: (x: number, y: number) => number[] } {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[png[25]!]!;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels + 1;
  return {
    width,
    height,
    channels,
    pixel: (x, y) => {
      assert.equal(raw[y * stride], 0, "the importer writes rows unfiltered");
      return [...raw.subarray(y * stride + 1 + x * channels, y * stride + 1 + (x + 1) * channels)];
    },
  };
}

test("a texture over the cap is read at a smaller size, said in the warnings; a 33 MB PNG is not carried whole", async () => {
  const big = storedPng(2880, 2880);
  assert.ok(big.length > 33_000_000, `the generated PNG is ${big.length} bytes`);
  const { read } = reader({ "Textures/panel_alb.png": big });
  const imported = await importUsdLayer("root.usda", text("root.usda"), { readAsset: read });
  const albedo = body(imported.feature).sourceMaterials?.[0]?.textures?.map;
  assert.equal(albedo?.kind, "image");
  const data = albedo?.kind === "image" ? albedo.data : "";
  assert.match(data, /^data:image\/png;base64,/);
  const carried = Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
  // The default cap is 4 MiB; the smallest whole factor that fits 2880² RGBA under it is 3.
  assert.ok(carried.length <= 4 * 1024 * 1024, `the carried texture is ${carried.length} bytes`);
  const image = pngPixels(carried);
  assert.deepEqual([image.width, image.height, image.channels], [960, 960, 4]);
  // Each pixel is the mean of its 3 × 3 block: x, y in 0..2 give R 1, G 1, B (x + y) 2.
  assert.deepEqual(image.pixel(0, 0), [1, 1, 2, 255]);
  assert.deepEqual(image.pixel(100, 7), [(300 + 1) & 255, 22, (300 + 1 + 22) & 255, 255]);
  assert.ok(
    imported.warnings.some((warning) =>
      warning.startsWith("USD: texture Textures/panel_alb.png is 31.6 MiB, over the 4.0 MiB texture cap (the 3d.textureCapMiB setting); it was read at 1/3 of its size (2880×2880 → 960×960"),
    ),
    JSON.stringify(imported.warnings),
  );

  // A higher cap (the setting raised) carries the same file whole.
  const { read: readAgain } = reader({ "Textures/panel_alb.png": big });
  const whole = await importUsdLayer("root.usda", text("root.usda"), { readAsset: readAgain, maxTextureBytes: 64 * 1024 * 1024 });
  const wholeMap = body(whole.feature).sourceMaterials?.[0]?.textures?.map;
  assert.equal(wholeMap?.kind === "image" ? Buffer.from(wholeMap.data.split(",")[1]!, "base64").length : 0, big.length);
});

test("a geometry crate that cannot be read is refused by name; nothing is drawn in its place", async () => {
  const { root, bytes } = eyeglasses();
  // The first 64 KiB of the real geometry crate: the header survives, the table of contents does not.
  const cut = bytes("payloads/geometries.usd").slice(0, 64 * 1024);
  const { read: readCut } = eyeglasses({ "payloads/geometries.usd": cut });
  await assert.rejects(
    () => importUsdLayer("sm_accessory_eyeglasses_a01_01.usd", root, { readAsset: readCut }),
    (error: Error) => {
      assert.match(error.message, /no Mesh prims/);
      assert.match(error.message, /payloads\/geometries\.usd is a binary crate this reader could not read/);
      return true;
    },
  );
});

test("an MDL-only material falls back to the PNGs its shader and module name", async () => {
  const { read, asked } = reader();
  const imported = await importUsdLayer("mdl-root.usda", text("mdl-root.usda"), { readAsset: read });
  const mesh = body(imported.feature);
  const material = mesh.sourceMaterials?.[0];
  assert.ok(material, "the MDL material should still reach the body");
  assert.equal(material.name, "mdl_mat");

  assert.ok(asked.includes("source_assets/OmniPBR.mdl"), "the .mdl module should be read for its names");
  const albedo = material.textures?.map;
  assert.equal(albedo?.kind, "image");
  const expected = Buffer.from(fixture("Textures/panel_alb.png")).toString("base64");
  assert.equal(albedo?.kind === "image" ? albedo.data : "", `data:image/png;base64,${expected}`);
  assert.ok(material.textures?.normalMap, "the module's normal map should stand in");
  assert.ok(material.textures?.roughnessMap, "the module's roughness map should stand in");

  // The import never claims to have evaluated the MDL.
  assert.ok(
    imported.warnings.some((warning) => /MDL .*OmniPBR\.mdl was not evaluated/.test(warning)),
    `expected the MDL limitation in ${JSON.stringify(imported.warnings)}`,
  );
});

// ---------------------------------------------------------------------------------------------------------
// Inherits, specializes and list ops. Each fixture in usd-fixtures/arcs/ isolates one arc on a one-triangle
// part; the part's x offset (mm) tells which opinion won. The expected numbers are USD's composition rules
// worked by hand (LIVRPS: local, inherits, variants, references, payloads, specializes; a list op applies
// layer by layer, weakest first). OpenUSD itself is not run here.
// ---------------------------------------------------------------------------------------------------------

const ARCS = new URL("./usd-fixtures/arcs/", import.meta.url);

async function arcImport(name: string) {
  const asked: string[] = [];
  const read = async (path: string): Promise<Uint8Array | null> => {
    asked.push(path);
    try {
      return new Uint8Array(readFileSync(fileURLToPath(new URL(path, ARCS))));
    } catch {
      return null;
    }
  };
  const text = readFileSync(fileURLToPath(new URL(name, ARCS)), "utf8");
  return { ...(await importUsdLayer(name, text, { fileName: name, readAsset: read })), asked };
}

function minX(feature: unknown): number {
  return Math.min(...body(feature).positions.filter((_, index) => index % 3 === 0));
}

/** The part's x offset, and how many triangles the stage draws. */
async function arcOffset(name: string): Promise<{ x: number; triangles: number; warnings: string[] }> {
  const imported = await arcImport(name);
  return { x: minX(imported.feature), triangles: body(imported.feature).indices.length / 3, warnings: imported.warnings };
}

test("a prim inherits its class's opinions; the abstract class itself is not drawn", async () => {
  const part = await arcOffset("inherits.usda");
  assert.equal(part.x, 7);
  assert.equal(part.triangles, 1, "the class prim is abstract, so only the inheriting part is drawn");
  assert.deepEqual(part.warnings, []);
});

test("a prim's own opinion is stronger than its class's", async () => {
  assert.equal((await arcOffset("inherits-local.usda")).x, 2);
});

test("an inherited class brings its children, which sit under the inheriting prim", async () => {
  const part = await arcOffset("inherits-children.usda");
  assert.equal(part.x, 6);
  assert.equal(part.triangles, 1);
});

test("LIVRPS: inherits are stronger than references and variants", async () => {
  assert.equal((await arcOffset("inherits-over-references.usda")).x, 7);
  assert.equal((await arcOffset("inherits-over-variants.usda")).x, 7);
});

test("a class inside a referenced layer composes there; the stage's class of that path wins (the implied inherit)", async () => {
  // body-ref.usda's Body inherits its own _class_Body (x = 3).
  assert.equal((await arcOffset("referenced-class.usda")).x, 3);
  // The stage also defines /_class_Body (x = 9): the referencing prim inherits it too, and it is stronger.
  const implied = await arcOffset("implied-inherit.usda");
  assert.equal(implied.x, 9);
  assert.deepEqual(implied.warnings, []);
});

test("specializes are weaker than references: they fill in what nothing else says", async () => {
  assert.equal((await arcOffset("specializes.usda")).x, 7);
  assert.equal((await arcOffset("specializes-under-reference.usda")).x, 3);
});

test("a specializes inside the stronger reference stays weaker than a weaker payload", async () => {
  // The reference's Body specializes a class at x = 7 and says nothing else; the payload says x = 3.
  // Reference and payload both outrank every specialize, wherever it is authored.
  assert.equal((await arcOffset("specializes-under-payload.usda")).x, 3);
});

test("list ops apply layer by layer: an append adds under the weaker layer's reference", async () => {
  // weak-stack prepends body-plain (x = 3); the stronger layer appends body-b (x = 5) after it.
  assert.equal((await arcOffset("keep-references.usda")).x, 3);
});

test("a list-op delete removes the weaker layer's reference, and only that one", async () => {
  const deleted = await arcImport("delete-references.usda");
  assert.equal(minX(deleted.feature), 5);
  assert.ok(!deleted.asked.includes("body-plain.usda"), "a deleted reference is never read");
  assert.deepEqual(deleted.warnings, []);
});

test("an explicit list in the stronger layer replaces the weaker layer's", async () => {
  const replaced = await arcImport("explicit-references.usda");
  assert.equal(minX(replaced.feature), 5);
  assert.ok(!replaced.asked.includes("body-plain.usda"));
});

test("a list-op delete removes an inherit of the weaker layer", async () => {
  const part = await arcOffset("delete-inherits.usda");
  assert.equal(part.x, 0, "without its class the part has no offset");
  assert.deepEqual(part.warnings, []);
});

test("a list-op delete of an applied API schema takes the physics with it", async () => {
  const kept = await arcImport("keep-schemas.usda");
  assert.deepEqual(
    kept.physics.bodies.map((rigid) => [rigid.path, rigid.mass]),
    [["/Part", 2]],
  );
  const deleted = await arcImport("delete-schemas.usda");
  assert.equal(deleted.physics.bodies.length, 0, "PhysicsRigidBodyAPI was deleted by the stronger layer");
});

test("a reorder is refused by name and the prim's references are left out, not guessed", async () => {
  // Both references are left out, so the stage holds no geometry and the import says so.
  await assert.rejects(arcImport("reorder-references.usda"), /geometry|mesh/i);
});

test("an internal reference, an undefined class, a delete of another field and a class cycle are named", async () => {
  const internal = await arcImport("internal-reference.usda");
  assert.ok(internal.warnings.some((w) => /Part has an internal reference to <\/Other>/.test(w)), internal.warnings.join("\n"));

  const missing = await arcImport("missing-class.usda");
  assert.ok(missing.warnings.some((w) => /Part inherits <\/_class_Nobody>, which no layer defines/.test(w)));

  const other = await arcImport("delete-variantsets.usda");
  assert.ok(other.warnings.some((w) => /Part deletes from variantSets/.test(w)), other.warnings.join("\n"));
  assert.ok(!other.asked.includes("body-b.usda"), "a word inside a doc string is no reference");

  const cycle = await arcImport("class-cycle.usda");
  assert.ok(cycle.warnings.some((w) => /leads back here; the cycle was cut/.test(w)), cycle.warnings.join("\n"));
  assert.equal(minX(cycle.feature), 1);
});

test("a crate's list ops become the statements a text layer authors: deletes and prepends alike", () => {
  const op = (parts: Partial<CrateListOp<unknown>>): CrateListOp<unknown> => ({
    isExplicit: false,
    explicit: [],
    added: [],
    prepended: [],
    appended: [],
    deleted: [],
    ordered: [],
    ...parts,
  });
  const references = op({ prepended: [{ assetPath: "a.usd", primPath: "/A" }], deleted: [{ assetPath: "b.usd", primPath: "" }] });
  assert.deepEqual(crateStatements("references", references, showArc), [
    "prepend references = [@a.usd@</A>]",
    "delete references = [@b.usd@]",
  ]);
  assert.deepEqual(crateStatements("inherits", op({ isExplicit: true, explicit: ["/_class_X"] }), showPath), [
    "inherits = [</_class_X>]",
  ]);
  assert.deepEqual(crateStatements("payload", { assetPath: "p.usd", primPath: "" }, showArc), ["payload = [@p.usd@]"]);
  assert.deepEqual(crateStatements("apiSchemas", op({ deleted: ["PhysicsRigidBodyAPI"] }), showToken), [
    'delete apiSchemas = ["PhysicsRigidBodyAPI"]',
  ]);
});
