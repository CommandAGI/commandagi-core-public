import { test } from "node:test";
import assert from "node:assert/strict";
import { unsignedPointers } from "./unsignedPointers";

test("a pointer past 2 GiB that the binding answers signed is read unsigned, once per class", () => {
  class OcctKernel {
    allocBytes(_n: number) {
      return -53005336; // 4241961960 as embind's int
    }
    count() {
      return -1;
    }
  }
  class MeshData {
    getPositionsPtr() {
      return -2;
    }
  }
  const module = { OcctKernel, MeshData, HEAPU8: new Uint8Array(1) } as unknown as Record<string, unknown>;
  assert.equal(unsignedPointers(module), 2);
  assert.equal(unsignedPointers(module), 0);
  assert.equal(new OcctKernel().allocBytes(8), 2 ** 32 - 53005336);
  assert.equal(new MeshData().getPositionsPtr(), 0xfffffffe);
  // What answers a number that is not a pointer is left alone.
  assert.equal(new OcctKernel().count(), -1);
});
