import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalFileBroker } from "./fsbroker.js";
import { kernelFileBroker } from "./kernel-file-broker.js";

test("desktop embedded broker executes byte operations through the shared kernel and retains allowlist checks", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "cagi-fs-kernel-"));
  try {
    const broker = kernelFileBroker(
      new LocalFileBroker([{ name: "files", path: root, writable: true }]),
      "desktop",
    );
    await broker.write("files/frame.jsonl", Buffer.from("é😀\n").toString("base64"));
    assert.equal((await broker.stat("files/frame.jsonl")).size, 7);
    assert.deepEqual(
      Buffer.from(
        (await broker.read("files/frame.jsonl", { offset: 1, length: 3 })).base64,
        "base64",
      ),
      Buffer.from([0xa9, 0xf0, 0x9f]),
    );
    const tail = await broker.tail("files/frame.jsonl", { after: 2 });
    assert.equal(Buffer.from(tail.base64, "base64").toString(), "😀\n");
    assert.equal(tail.next, 7);
    await assert.rejects(broker.read("outside/file"), /not_exported/);
    await assert.rejects(
      broker.filesystem.write("files/table.txt", new Uint8Array([1]), { type: "csv" }),
      { code: "unsupported" },
    );
    assert.equal((await broker.stat("files/table.txt")).exists, false);
    await assert.rejects(broker.filesystem.mkdir("files/camera", { type: "camera" }), {
      code: "unsupported",
    });
    await assert.rejects(
      broker.filesystem.append("files/frame.jsonl", new Uint8Array()),
      /cannot append/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
