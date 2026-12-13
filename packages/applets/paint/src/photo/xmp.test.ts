/**
 * A rating is written into the photo's own XMP and every other byte stays: golden on real files (the seed PNG, a
 * JPEG fixture), checked by the format's own rules (each PNG chunk's CRC, the JPEG segment chain up to the scan).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readPick, readRating, writePick, writeRating } from "./xmp";

const at = (p: string) => readFileSync(fileURLToPath(new URL(`../../../../../${p}`, import.meta.url)));
const PNG = new Uint8Array(at("tests/workbench/fixtures/drives/user-mock-ada/Photos/Harbour at dusk.png"));
const JPEG = new Uint8Array(at("packages/domain/2d-core/image/codec/fixtures/quadrants-q90.jpg"));
const WEBP = new Uint8Array(at("packages/domain/2d-core/image/codec/fixtures/photo.webp"));
const EXTENDED = new Uint8Array(at("packages/domain/2d-core/image/codec/fixtures/extended.webp"));

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A RIFF (WebP) file's chunk types, in order. */
function riffChunks(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let i = 12; i + 8 <= bytes.length; ) {
    const size = view.getUint32(i + 4, true);
    out.push(String.fromCharCode(...bytes.subarray(i, i + 4)));
    i += 8 + size + (size & 1);
  }
  return out;
}

/** Every chunk's type, each CRC checked. */
function pngChunkTypes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  for (let i = 8; i < bytes.length; ) {
    const len = view.getUint32(i);
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    assert.equal(view.getUint32(i + 8 + len), crc32(bytes.subarray(i + 4, i + 8 + len)), `${type} CRC`);
    types.push(type);
    i += 12 + len;
  }
  return types;
}

test("a PNG's rating goes into its XMP; the image's own chunks are kept byte for byte", () => {
  assert.equal(readRating(PNG, "a.png"), null);
  const rated = writeRating(PNG, "a.png", 4);
  assert.equal(readRating(rated, "a.png"), 4);
  const types = pngChunkTypes(rated);
  assert.deepEqual(types.filter((t) => t !== "iTXt"), pngChunkTypes(PNG));
  assert.equal(types[1], "iTXt", "the packet is read before the pixels");
  // Rated again: the packet is replaced, not added to; rejected is -1.
  const rejected = writeRating(rated, "a.png", -1);
  assert.equal(readRating(rejected, "a.png"), -1);
  assert.equal(pngChunkTypes(rejected).filter((t) => t === "iTXt").length, 1);
  assert.equal(rejected.length, rated.length + 1);
});

test("a JPEG's rating is an APP1 XMP segment; the scan is untouched", () => {
  const rated = writeRating(JPEG, "a.jpg", 2);
  assert.equal(readRating(rated, "a.jpg"), 2);
  const sos = (b: Uint8Array) => {
    for (let i = 2; ; ) {
      if (b[i + 1] === 0xda) return b.subarray(i);
      i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    }
  };
  assert.deepEqual(sos(rated), sos(JPEG));
  assert.equal(readRating(writeRating(rated, "a.jpg", 5), "a.jpg"), 5);
});

test("a WebP's rating is an `XMP ` chunk after its extended header, which the rating adds to a simple file", () => {
  // The fixture is the simple format: a `VP8X` header comes first and the packet after it.
  const rated = writeRating(WEBP, "a.webp", 3);
  assert.equal(readRating(rated, "a.webp"), 3);
  assert.equal(readRating(WEBP, "a.webp"), null);
  const types = riffChunks(rated);
  assert.deepEqual(types.slice(0, 3), ["VP8X", "XMP ", "VP8L"]);
  assert.equal(types.filter((t) => t === "XMP ").length, 1);
  assert.equal(rated[20]! & 0x04, 0x04, "the header's XMP flag is set");
  // An extended file keeps its header and gains the packet beside it.
  const extended = writeRating(EXTENDED, "b.webp", 5);
  assert.equal(readRating(extended, "b.webp"), 5);
  assert.deepEqual(riffChunks(extended), ["VP8X", "XMP ", "VP8L", "EXIF"]);
  // Rated again: the chunk is replaced, not added to.
  assert.equal(readRating(writeRating(rated, "a.webp", 2), "a.webp"), 2);
  assert.deepEqual(riffChunks(writeRating(rated, "a.webp", 2)), riffChunks(rated));
  // The RIFF's own size is the file's length less its first 8 bytes.
  assert.equal(new DataView(rated.buffer, rated.byteOffset).getUint32(4, true), rated.length - 8);
});

test("only a rating XMP can say is written, only where a format has XMP", () => {
  assert.throws(() => writeRating(PNG, "a.png", 6), /0\.\.5/);
  assert.throws(() => writeRating(PNG, "a.gif", 2), /PNG, a JPEG or a WebP/);
});

test("a pick is the photo's own `xmp:Label \"Pick\"`, kept beside the stars and cleared without taking them", () => {
  assert.equal(readPick(PNG, "a.png"), false);
  const picked = writePick(PNG, "a.png", true);
  assert.equal(readPick(picked, "a.png"), true);
  assert.equal(readRating(picked, "a.png"), null);
  assert.deepEqual(pngChunkTypes(picked).filter((t) => t !== "iTXt"), pngChunkTypes(PNG));
  assert.ok(new TextDecoder().decode(picked).includes('xmp:Label="Pick"'));
  // A rating and a pick are separate fields, each written into the packet the other made.
  const both = writeRating(picked, "a.png", 4);
  assert.equal(readPick(both, "a.png"), true, "the stars keep the pick");
  assert.equal(readRating(both, "a.png"), 4);
  const rePicked = writePick(both, "a.png", true);
  assert.equal(readRating(rePicked, "a.png"), 4, "the pick keeps the stars");
  // Clearing removes the Pick word and nothing else.
  const cleared = writePick(rePicked, "a.png", false);
  assert.equal(readPick(cleared, "a.png"), false);
  assert.equal(readRating(cleared, "a.png"), 4);
  assert.equal(pngChunkTypes(cleared).filter((t) => t === "iTXt").length, 1);
  assert.deepEqual(pngChunkTypes(cleared).filter((t) => t !== "iTXt"), pngChunkTypes(PNG));
  // Clearing a photo that has no packet changes no byte.
  assert.deepEqual(Array.from(writePick(PNG, "a.png", false)), Array.from(PNG));
});

test("a JPEG and a WebP carry the pick, and a format with no XMP place refuses one", () => {
  const jpeg = writePick(JPEG, "a.jpg", true);
  assert.equal(readPick(jpeg, "a.jpg"), true);
  assert.equal(readPick(writeRating(writePick(JPEG, "a.jpg", true), "a.jpg", 2), "a.jpg"), true);
  const webp = writePick(WEBP, "a.webp", true);
  assert.equal(readPick(webp, "a.webp"), true);
  assert.deepEqual(riffChunks(webp).slice(0, 3), ["VP8X", "XMP ", "VP8L"]);
  assert.throws(() => writePick(PNG, "a.gif", true), /PNG, a JPEG or a WebP/);
});
