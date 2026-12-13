// The presets the viewport and the product renderer shade with are the golden the three SDKs hold, and a body's
// material is its preset's values under the fields it states.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MATERIAL_PRESETS, resolveMaterial, type BodyMaterial } from "./materials";

const golden = JSON.parse(readFileSync(new URL("./materials.golden.json", import.meta.resolve("commandagi/src/design/pdf")), "utf8")) as {
  presets: unknown;
  bodies: Record<string, { material: BodyMaterial }>;
};

test("the material presets are the SDKs' golden, and a body's material is its preset under what it states", () => {
  assert.deepEqual(MATERIAL_PRESETS, golden.presets);
  const board = resolveMaterial(golden.bodies.board!.material);
  assert.deepEqual(board, { preset: "pcb", ...MATERIAL_PRESETS.pcb, color: "#14161a" });
  // A colour alone is a plain dielectric, as a `<body material={{ color }}>` always drew.
  assert.deepEqual(resolveMaterial({ color: "#ece7dc" }), { preset: "custom", color: "#ece7dc", metalness: 0, roughness: 1, envIntensity: 1 });
});
