import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { serializeSourceMaterial, sourceMaterialToThree } from "./sourceMaterialRuntime";

test("serializable source materials round-trip PBR values and raw texture bytes", async () => {
  const texture = new THREE.DataTexture(
    new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]),
    2,
    1,
    THREE.RGBAFormat,
  );
  texture.name = "albedo";
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.offset.set(0.25, 0.5);
  texture.needsUpdate = true;

  const material = new THREE.MeshPhysicalMaterial({
    color: 0x336699,
    metalness: 0.4,
    roughness: 0.2,
    clearcoat: 0.7,
    map: texture,
  });
  const encoded = await serializeSourceMaterial(material);
  const restored = sourceMaterialToThree(encoded, 1) as THREE.MeshPhysicalMaterial;

  assert.equal(encoded.kind, "physical");
  assert.equal(encoded.color, "#336699");
  assert.equal(restored.metalness, 0.4);
  assert.equal(restored.roughness, 0.2);
  assert.equal(restored.clearcoat, 0.7);
  assert.ok(restored.map instanceof THREE.DataTexture);
  assert.deepEqual(
    Array.from((restored.map.image as { data: Uint8Array }).data),
    Array.from(texture.image.data!),
  );
  assert.equal(restored.map.channel, 1);
  assert.equal(restored.map.wrapS, THREE.RepeatWrapping);
  assert.deepEqual(restored.map.offset.toArray(), [0.25, 0.5]);
});

test("compressed source texture mip payloads remain reconstructable", async () => {
  const texture = new THREE.CompressedTexture(
    [{ data: new Uint8Array([1, 2, 3, 4]), width: 4, height: 4 }],
    4,
    4,
    THREE.RGBA_S3TC_DXT1_Format,
  );
  texture.needsUpdate = true;
  const material = new THREE.MeshStandardMaterial({ map: texture });

  const encoded = await serializeSourceMaterial(material);
  const restored = sourceMaterialToThree(encoded) as THREE.MeshStandardMaterial;

  assert.equal(encoded.textures?.map?.kind, "compressed");
  assert.ok(restored.map instanceof THREE.CompressedTexture);
  assert.deepEqual(Array.from(restored.map.mipmaps[0]!.data), [1, 2, 3, 4]);
});
