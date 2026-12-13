import test from "node:test";
import assert from "node:assert/strict";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { rebuildFromObservation } from "../model/rebuild-thin";
import { meshFromObservedBodies } from "../model/observedPart";
import type { MeshBodyData } from "../model/rebuild";
import * as THREE from "three";
import { MATERIAL_PRESETS, resolveMaterial } from "@commandagi/3d-core/materials";
import {
  CLASS_MOTTLE,
  CLASS_RELIEF,
  applyAperiodicMetal,
  applyFfcRelief,
  applyPcbLaminate,
  applySurfaceMottle,
  drawnMaterials,
  passesLight,
  surfaceClass,
} from "./drawnMaterials";
import { applyRelief, reliefRoughness } from "./surfaceRelief";

// bunker's care unit places documents of up to 131 bodies; each placed document is observed as one mesh with a material
// per body, then drawn as one mesh body per body. Before, each body made a material for every entry of the list.
test("the bodies of a placed document draw one material each, not one per body of the document", () => {
  const n = 120;
  const bodies: MeshBodyData[] = Array.from({ length: n }, (_, k) => ({
    id: `b${k}`,
    featureId: `b${k}`,
    positions: new Float32Array([k, 0, 0, k + 1, 0, 0, k, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    uv: new Float32Array(6),
    sourceMaterial: { preset: "custom", color: k % 2 ? "#ff0000" : "#00ff00", roughness: 0.5, metalness: 0, envIntensity: 1 },
  }));
  const placed = meshFromObservedBodies([], bodies)!;
  const feature: ExternalPartRef = { id: "rack", name: "rack", type: "externalPart", path: "parts/rack.3d.tsx", importer: "3d", operation: "new", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 } } as ExternalPartRef;
  const doc = addFeature(newDocument(), feature);
  const built = rebuildFromObservation(doc, { documentId: doc.id, digest: "", bodies: [], errors: {}, rebuildMs: 0 }, [], {} as never, new Map([[linkedModelCacheKey(feature), placed]]));
  assert.equal(built.meshBodies.length, n, "one mesh body per body of the placed document");
  let drawn = 0;
  for (const mb of built.meshBodies) {
    const { used, ranges } = drawnMaterials(mb.sourceMaterials?.length ?? 0, mb.materialGroups);
    drawn += used.length;
    assert.ok(ranges.every((r) => r.materialIndex < used.length), "each range names a material the body draws");
  }
  assert.equal(drawn, n, `materials drawn by the ${n} bodies (each carries a list of ${built.meshBodies[0]!.sourceMaterials?.length})`);
});

// A rooflight of glass put the hall under it in the dark: three.js draws a transmissive body's shadow as solid, and the
// viewport made every body cast one (TalOS's warehouse in the Matrix, 2026-11-07).
test("glass and clear bodies pass the light; an opaque or a tinted one casts a shadow", () => {
  const physical = (o: Partial<THREE.MeshPhysicalMaterial>) => Object.assign(new THREE.MeshPhysicalMaterial(), o);
  assert.equal(passesLight(physical({ transmission: 0.9 })), true, "a polycarbonate rooflight");
  assert.equal(passesLight(physical({ transparent: true, opacity: 0.3 })), true, "a body drawn mostly see-through");
  assert.equal(passesLight(physical({ transmission: 0.4, transparent: true, opacity: 0.6 })), false, "tinted office glazing");
  assert.equal(passesLight(new THREE.MeshStandardMaterial()), false, "a wall");
  assert.equal(passesLight([physical({ transmission: 1 }), new THREE.MeshStandardMaterial()]), false, "glass in an opaque frame");
});

test("surfaceClass classifies CAD presets and skips glass, mirrors, emitters, clearcoat lacquers and mapped materials", () => {
  assert.equal(surfaceClass(resolveMaterial({ preset: "steel" })), "machined");
  assert.equal(surfaceClass(resolveMaterial({ preset: "brass" })), "machined");
  assert.equal(surfaceClass(resolveMaterial({ preset: "copper" })), "machined");
  assert.equal(surfaceClass(resolveMaterial({ preset: "aluminum" })), "blasted");
  assert.equal(surfaceClass(resolveMaterial({ preset: "anodized-aluminum" })), "blasted");
  assert.equal(surfaceClass(resolveMaterial({ preset: "stainless-steel" })), "brushed");
  assert.equal(surfaceClass(resolveMaterial({ preset: "plastic" })), "satin");
  assert.equal(surfaceClass(resolveMaterial({ preset: "abs" })), "satin");
  assert.equal(surfaceClass(resolveMaterial({ preset: "rubber" })), "matte");

  assert.equal(surfaceClass(resolveMaterial({ preset: "chrome" })), null, "mirror chrome stays crisp");
  assert.equal(surfaceClass(resolveMaterial({ preset: "glass" })), null, "glass stays optically clear");
  assert.equal(surfaceClass(resolveMaterial({ preset: "pcb" })), null, "clearcoat solder mask stays smooth");
  assert.equal(surfaceClass({ ...resolveMaterial({ preset: "plastic" }), emissiveIntensity: 1.5 }), null, "emitters skipped");
  assert.equal(surfaceClass({ ...resolveMaterial({ preset: "plastic" }), opacity: 0.7 }), null, "translucent skipped");
  assert.equal(surfaceClass(resolveMaterial({ preset: "steel" }), true), null, "photographed maps skipped");

  // Every default class relief slope stays modest so reliefRoughness never muddies the preset's roughness.
  for (const [cls, tex] of Object.entries(CLASS_RELIEF)) {
    const slope = tex.depth / tex.scale;
    assert.ok(slope <= 0.1, `${cls} slope ${slope} <= 0.1`);
    const base = cls === "matte" ? 0.8 : 0.35;
    assert.ok(reliefRoughness(base, tex) - base <= 0.015, `${cls} roughness lift stays <= 0.015`);
  }
  for (const [cls, mottle] of Object.entries(CLASS_MOTTLE)) {
    assert.ok(mottle.rough > 0 && mottle.rough <= 0.15, `${cls} roughness wander in (0, 0.15]`);
    assert.ok(mottle.tone >= 0 && mottle.tone <= 0.05, `${cls} tone wander in [0, 0.05]`);
  }
});

test("applySurfaceMottle chains cleanly over applyRelief without colliding names or breaking roughness order", () => {
  const mat = new THREE.MeshPhysicalMaterial();
  const steel = resolveMaterial(MATERIAL_PRESETS.steel ? { preset: "steel" } : undefined);
  const cls = surfaceClass(steel);
  assert.equal(cls, "machined");
  applyRelief(mat, steel.roughness, CLASS_RELIEF[cls!], null);
  assert.equal(applySurfaceMottle(mat, cls), true);
  assert.equal(applySurfaceMottle(mat, null), false);

  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  assert.ok(shader.vertexShader.includes("vReliefPos = position;"), "relief hook preserved");
  assert.ok(shader.vertexShader.includes("vMottlePos = position;"), "mottle varying injected");
  assert.ok(shader.fragmentShader.includes("float mottleAt(vec3 p)"), "mottle noise uses own symbol names");
  const roughIdx = shader.fragmentShader.indexOf("roughnessFactor = mix(max(roughnessFactor, reliefRough)");
  const mottleIdx = shader.fragmentShader.indexOf("roughnessFactor = clamp(roughnessFactor * (1.0 + 0.120 * mottleVal)");
  const lightsIdx = shader.fragmentShader.indexOf("#include <lights_physical_fragment>");
  assert.ok(roughIdx > 0 && mottleIdx > roughIdx && mottleIdx < lightsIdx, "mottle runs after relief and before lights_physical_fragment");
  assert.ok(mat.customProgramCacheKey().includes("|mottle:machined"), "cache key distinguishes mottle class");
});

test("applyAperiodicMetal injects domain-warped 3D fBm, oil smudges, and micro-scratches without 2D tiling", () => {
  const mat = new THREE.MeshPhysicalMaterial({ color: "#b8c0ca", metalness: 0.88, roughness: 0.26 });
  assert.equal(applyAperiodicMetal(mat, { smudge: 0.15, scratches: 0.85, direction: [1, 0, 0] }), true);
  assert.ok(mat.customProgramCacheKey().includes("aperiodic-metal"));

  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  assert.ok(shader.fragmentShader.includes("RELIEF_ROT"), "non-axis-aligned octave rotation breaks Cartesian tiling");
  assert.ok(shader.fragmentShader.includes("reliefSmudgeField(vReliefPos)"), "oil/fingerprint smudge field injected");
  assert.ok(shader.fragmentShader.includes("reliefMicroScratches(vReliefPos)"), "sparse handling micro-scratches injected");
  assert.equal((shader.uniforms.reliefSmudge as { value: number }).value, 0.15);
  assert.equal((shader.uniforms.reliefScratches as { value: number }).value, 0.85);
});

test("applyPcbLaminate injects stacked FR4 edge strata, inner copper glints, and woven soldermask", () => {
  const mat = new THREE.MeshPhysicalMaterial({ color: "#11683b", metalness: 0.18, roughness: 0.34 });
  assert.equal(applyPcbLaminate(mat, { boardNormal: [0, 1, 0], thickness: 1.6 }), true);
  assert.ok(mat.clearcoat >= 0.6, "soldermask receives glossy clearcoat");
  assert.ok(mat.customProgramCacheKey().includes("fr4-pcb"));

  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  assert.ok(shader.vertexShader.includes("vReliefNormal = objectNormal;"), "object normal passed to distinguish cut edges");
  assert.ok(shader.fragmentShader.includes("pcbEdge"), "edge mask separates faces from stacked FR4 cut edge");
  assert.ok(shader.fragmentShader.includes("pcbWeave"), "woven fiberglass cloth under soldermask");
  assert.ok(shader.fragmentShader.includes("pcbCuGlint"), "inner copper-plane glints along FR4 edge strata");
  assert.ok(shader.fragmentShader.includes("material.clearcoat *="), "raw cut edge suppresses glossy soldermask clearcoat");
});

test("applyFfcRelief injects analytic raised parallel copper conductor ridges and Kapton clearcoat", () => {
  const mat = new THREE.MeshPhysicalMaterial({ color: "#d47c18", metalness: 0.42, roughness: 0.28 });
  assert.equal(applyFfcRelief(mat, { conductorPitch: 0.5, travelAxis: [1, 0, 0], acrossAxis: [0, 0, 1] }), true);
  assert.ok(mat.clearcoat >= 0.8, "polyimide film receives glossy amber clearcoat");
  assert.ok(mat.customProgramCacheKey().includes("ffc-kapton"));

  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  assert.ok(shader.fragmentShader.includes("ffcTrace"), "parallel copper conductor ridge mask present");
  assert.ok(shader.fragmentShader.includes("ffcSlope"), "analytic ridge derivative normal perturbation present");
  assert.ok(shader.fragmentShader.includes("kaptonCopper"), "translucent amber-over-copper color shift present");
});
