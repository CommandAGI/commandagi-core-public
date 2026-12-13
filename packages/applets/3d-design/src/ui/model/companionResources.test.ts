import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import * as THREE from "three";

import {
  CompanionResourceSession,
  mtlTextureUris,
  objMaterialLibraries,
  resolveCompanionUri,
  rewriteMtlTextureUris,
  vrmlNodeRanges,
  vrmlUrls,
} from "./companionResources";

test("nested model resources normalize against the file that declared them", () => {
  assert.equal(
    resolveCompanionUri("../textures/board%20top.ktx2?rev=4", "models/package/body.mtl"),
    "models/textures/board%20top.ktx2?rev=4",
  );
  assert.equal(resolveCompanionUri("./child.wrl", "models/root.wrl"), "models/child.wrl");
  assert.equal(
    resolveCompanionUri("https://cdn.example/x.bin", "models/root.gltf"),
    "https://cdn.example/x.bin",
  );
});

test("OBJ and MTL resource scanners preserve quoted libraries, options, and paths with spaces", () => {
  assert.deepEqual(objMaterialLibraries('mtllib "finish red.mtl"\nmtllib metals.mtl'), [
    "finish red.mtl",
    "metals.mtl",
  ]);
  const mtl = [
    "newmtl board",
    "map_Kd -s 1 1 1 textures/board top.ktx2",
    "map_Bump -bm 0.4 normals/board.png",
  ].join("\n");
  assert.deepEqual(mtlTextureUris(mtl), ["textures/board top.ktx2", "normals/board.png"]);
  assert.match(
    rewriteMtlTextureUris(
      mtl,
      new Map([["textures/board top.ktx2", "models/textures/board top.ktx2"]]),
    ),
    /map_Kd -s 1 1 1 models\/textures\/board top\.ktx2/,
  );
});

test("VRML resource ranges handle URL fallback arrays and nested braces", () => {
  const source = `
    # Inline { url "commented-out.wrl" }
    Transform {
      children [
        Inline { url [ "missing.wrl" "parts/body.wrl" ] }
        Shape { appearance Appearance {
          texture ImageTexture { url [ "albedo.ktx2" "albedo.png" ] repeatS FALSE }
        } }
        WorldInfo { title "ImageTexture { url \\"not-a-texture.png\\" }" }
      ]
    }`;
  const inline = vrmlNodeRanges(source, "Inline");
  const texture = vrmlNodeRanges(source, "ImageTexture");
  assert.equal(inline.length, 1);
  assert.deepEqual(vrmlUrls(inline[0]!.block), ["missing.wrl", "parts/body.wrl"]);
  assert.equal(texture.length, 1);
  assert.deepEqual(vrmlUrls(texture[0]!.block), ["albedo.ktx2", "albedo.png"]);
});

test("the resource session routes declared companions to blob URLs and blocks undeclared fetches", async () => {
  const requested: string[] = [];
  const session = new CompanionResourceSession("OBJ", async (uri) => {
    requested.push(uri);
    return new Uint8Array([1, 2, 3]).buffer;
  });
  await session.preload("../textures/a.png", "models/materials/body.mtl");
  const manager = new THREE.LoadingManager();
  session.install(manager);
  assert.deepEqual(requested, ["models/textures/a.png"]);
  assert.match(manager.resolveURL("models/textures/a.png"), /^blob:/);
  assert.throws(
    () => manager.resolveURL("https://example.com/not-declared.png"),
    /undeclared external resource/i,
  );
  session.dispose();
});

test("the deployed Basis transcoder matches the decoder contract", async () => {
  const js = await readFile(
    new URL("../../../../../../deployments/platform/cloudflare/web-app-worker/public/basis/basis_transcoder.js", import.meta.url),
    "utf8",
  );
  const wasm = await readFile(
    new URL("../../../../../../deployments/platform/cloudflare/web-app-worker/public/basis/basis_transcoder.wasm", import.meta.url),
  );
  assert.match(js, /\bBASIS\b/);
  assert.ok(wasm.byteLength > 100_000);
  assert.equal(wasm[0], 0x00);
  assert.equal(wasm[1], 0x61);
  assert.equal(wasm[2], 0x73);
  assert.equal(wasm[3], 0x6d);
});
