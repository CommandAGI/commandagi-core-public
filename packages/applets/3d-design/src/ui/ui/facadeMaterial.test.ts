import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { FACADE_LIGHT, facadeWalls } from "./facadeMaterial";

// The wall shader's code is added to three's chunks as text, so no compiler sees it until a GPU does: a name declared
// twice in the colour block (the balconies' `bandMean` beside the bands') failed the program, every wall of a ride over
// Hong Kong went undrawn, and the frame showed roofs alone (2026-11-08, r1). Compiled on a Linux arm64 GPU since.
test("the façade's added GLSL declares each name once in a scope, and reads every attribute it declares", () => {
  const m = facadeWalls(new THREE.MeshStandardMaterial({ vertexColors: true }));
  const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  const block = /#include <color_fragment>\n\{([\s\S]*?)\n\}/.exec(shader.fragmentShader)?.[1];
  assert.ok(block, "the colour block is there");
  const names = [...block.matchAll(/^\s*(?:float|vec[234]|int|bool)\s+(\w+)\s*=/gm)].map((x) => x[1]!);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  assert.deepEqual(twice, [], `declared twice: ${twice.join(", ")}`);
  for (const [a, type] of [["facade", "vec4"], ["facadeStyle", "vec4"], ["facadeTint", "vec4"], ["facadeWear", "vec4"], ["facadePodium", "vec4"], ["facadeShop", "vec4"], ["facadeTop", "float"], ["facadeSkyD", "vec4"], ["facadeSkyH", "vec4"], ["facadePhoto", "vec4"]] as const) {
    assert.match(shader.vertexShader, new RegExp(`attribute ${type} ${a};`));
    assert.match(shader.vertexShader, new RegExp(`v${a[0]!.toUpperCase()}${a.slice(1)} = ${a};`));
  }
  assert.match(shader.fragmentShader, /#include <normal_fragment_maps>\n\/\/[^\n]*\nnormal = normalize\(/, "the balconies and panes tilt the normal");
  // The panes' F0 and the neighbours' occlusion land where three has set the material and summed the indirect light.
  assert.match(shader.fragmentShader, /#include <lights_physical_fragment>\n[^\n]*\nmaterial\.specularColorBlended = mix\(/);
  assert.match(shader.fragmentShader, /#include <aomap_fragment>\n\{[\s\S]*reflectedLight\.indirectDiffuse \*= facadeSkyV \* facadeDiffuseK;/);
  for (const chunk of ["lights_physical_fragment", "aomap_fragment"]) assert.ok(THREE.ShaderChunk[chunk as keyof typeof THREE.ShaderChunk], chunk);
  // Every uniform the walls add is bound: one declared and not bound reads 0 (CITY_K 0 would black out every gap).
  const declared = [...shader.fragmentShader.matchAll(/^uniform \w+ (facade\w+);/gm)].map((x) => x[1]!);
  assert.deepEqual(declared.filter((u) => !(u in shader.uniforms)), [], "every façade uniform is bound");
  assert.deepEqual([...Object.keys(FACADE_LIGHT), "facadePhotoMap"].sort(), [...declared].sort(), "and every bound one is read");
});
