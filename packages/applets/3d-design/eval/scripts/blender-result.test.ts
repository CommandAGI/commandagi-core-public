import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, symlink, link, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readBlenderResult } from "../src/blender-result";

test("untrusted decoder output cannot make its parent follow an external symlink or alias", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blender-result-"));
  try {
    const outside = join(dir, "outside.json"),
      result = join(dir, "output.json");
    await writeFile(outside, JSON.stringify({ private: "parent-only sentinel" }));
    await symlink(outside, result);
    await assert.rejects(readBlenderResult(result, 1024));
    await rm(result);
    await link(outside, result);
    await assert.rejects(readBlenderResult(result, 1024), /private regular file/);
    await rm(result);
    await writeFile(result, JSON.stringify({ schema: "decoded" }));
    assert.deepEqual(await readBlenderResult(result, 1024), { schema: "decoded" });
    await assert.rejects(readBlenderResult(result, 2), /bounded/);
    await assert.rejects(readBlenderResult(dir, 1024), /regular file/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
