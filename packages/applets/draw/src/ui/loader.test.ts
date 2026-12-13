// Draw's loader, over the inputs it accepts. A drawing is code; the loader imports images and reads the image files a
// drawing's pixels name. SVG and raster decoding need DOMParser / createImageBitmap: these DOM-free tests hold the
// refusal boundary and which files a drawing's pixels are read from.

import assert from "node:assert/strict";
import test from "node:test";
import { decodePng, surfaceToBytes } from "@commandagi/2d-core/image";
import { createDrawGraph, compositeId } from "@commandagi/app-draw/graph";
import { hydrateRasters, importDrawGraph, pixelFileOf, placeBitmapBesideCode } from "./loader.js";
import { drawTree } from "../code-source.js";
import { addLayer, addShape } from "./graphdoc.js";

const encode = (value: string) => new TextEncoder().encode(value);
const noBlob = async () => new Blob();

test("Draw imports only images; any other stored node type is refused rather than made an empty drawing", async () => {
  for (const fileType of ["paint", "text", "drawing"] as const) {
    await assert.rejects(importDrawGraph({ bytes: encode("not an image"), fileType, fileName: "x", fetchBlob: noBlob }), /cannot open node type/);
  }
});

test("a drawing's pixels are read from the image files its nodes name, and a missing file is named", async () => {
  let g = createDrawGraph({ width: 80, height: 60 });
  const layer = addLayer(g, compositeId(g), "Pictures");
  g = layer.graph;
  const named = addShape(g, layer.id, "raster-layer", { __asset: { kind: "file", $file: "scans/page.png" } }, { x: 60, y: 60 });
  g = named.graph;
  const unfiled = addShape(g, layer.id, "image", { x: 0, y: 0, w: 10, h: 10 }, { x: 60, y: 60 });
  g = unfiled.graph;
  assert.equal(pixelFileOf(g.nodes[named.id]!), "scans/page.png");
  assert.equal(pixelFileOf(g.nodes[unfiled.id]!), null);
  const asked: string[] = [];
  const out = await hydrateRasters(g, async (p) => {
    asked.push(p);
    return null;
  });
  assert.deepEqual(asked, ["scans/page.png"]);
  assert.deepEqual(out.missing, ["scans/page.png"]);
  assert.deepEqual(out.rasters, {});
  assert.deepEqual((await hydrateRasters(g, async () => null, new Set([named.id]))).missing, [], "held pixels are not read again");
});

test("a bitmap placed in a drawing in code is written beside it, and the layer names that file", () => {
  let g = createDrawGraph({ width: 3, height: 2 });
  const layer = addLayer(g, compositeId(g), "Pictures");
  g = layer.graph;
  const placed = addShape(g, layer.id, "raster-layer", {}, { x: 60, y: 60 });
  g = placed.graph;
  // What the editor holds for the picture: an RGBA raster of exactly the page's pixels.
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 255, 0]);
  const out = placeBitmapBesideCode(g, placed.id, "Sketch", { data, width: 2, height: 2 });
  assert.equal(out.file, `Sketch.assets/${placed.id}.png`);
  assert.deepEqual([...surfaceToBytes(decodePng(out.bytes))], [...data], "the file holds the pixels the editor showed");
  assert.equal(pixelFileOf(out.graph.nodes[placed.id]!), out.file, "the layer names the file, so a reload reads it back");
  const shape = drawTree(out.graph).children[0]!.children[0]!;
  assert.equal(shape.attrs.src, out.file);
  assert.equal(shape.unwritable, undefined, "the code writes the picture's src instead of refusing it");
  // The layer it replaced had pixels in no file, which is the refusal this closes.
  assert.match(drawTree(g).children[0]!.children[0]!.unwritable ?? "", /pixels that are in no file/);
});
