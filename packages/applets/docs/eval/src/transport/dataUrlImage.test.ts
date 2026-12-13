import assert from "node:assert/strict";
import test from "node:test";
import { parseDataUrlImage } from "./dataUrlImage.js";

test("data URL image codec preserves PNG bytes and dimensions for DOCX", () => {
  const bytes = Buffer.alloc(24);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes.writeUInt32BE(64, 16);
  bytes.writeUInt32BE(32, 20);
  const image = parseDataUrlImage(`data:image/png;base64,${bytes.toString("base64")}`);
  assert.equal(image?.type, "png");
  assert.equal(image?.width, 64);
  assert.equal(image?.height, 32);
  assert.deepEqual(image?.data, bytes);
});
test("remote image URLs are not embedded data", () => {
  assert.equal(parseDataUrlImage("https://example.com/image.png"), null);
});
