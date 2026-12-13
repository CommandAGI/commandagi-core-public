// THE 3D SERVICE STARTED AGAIN CONTINUES FROM THE FRONTIER ON DISK (src/frontier-disk.ts, src/rebuilds.ts). The
// service kept no frontier: a host restart, an update or a kernel that trapped built every step of the next document
// again. Here the bracket of 40 features is built, its frontier written to a folder, the kernel replaced (as a trap
// replaces it, its feature cache and kept rebuilds gone) and the store opened again from the folder (as a new process
// opens it): the next build reads its steps from the disk and makes the same bodies. Real kernels; nothing mocked.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serializeDocument } from "@commandagi/3d-core/io";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { getKernel, resetKernel } from "../src/kernel.js";
import { frontierCounts, rebuildDocument, useFrontierDir } from "../src/rebuilds.js";
import { diskFrontierStore } from "../src/frontier-disk.js";
import { bracket40 } from "./bracket40.js";

const volumes = async (text: string) => {
  const { result, kernel } = await rebuildDocument(text);
  return result.bodies.map((b) => Math.round(kernel.occ.getVolume(b.shape) * 1e6) / 1e6);
};
const until = async (what: string, ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("a service whose kernel started again continues each document from its frontier on disk", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "threed-frontier-"));
  try {
    const text = serializeDocument(documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(1), inputs: {} }).graph));
    useFrontierDir(dir);
    await getKernel();
    const first = await volumes(text);
    await until("the frontier written", () => readdirSync(dir).some((f) => f.endsWith(".frontier")));
    assert.ok(frontierCounts.written >= 30, `the build's steps were written (${frontierCounts.written})`);
    // Started again: a fresh kernel, no feature cache, no kept rebuild, the store opened from the folder.
    resetKernel("the test starts the service again");
    useFrontierDir(dir);
    const read = frontierCounts.read;
    const again = await volumes(text);
    assert.ok(frontierCounts.read - read >= 30, `the build read its steps from the disk (${frontierCounts.read - read} of 40)`);
    assert.deepEqual(again, first, "and made the same bodies");
    // Without a folder the service keeps no frontier.
    resetKernel("the test starts the service again");
    useFrontierDir(null);
    const none = frontierCounts.read;
    await volumes(text);
    assert.equal(frontierCounts.read, none);
  } finally {
    useFrontierDir(null);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the disk store keeps the most recently used frontiers under its total, and a file that does not read is none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threed-frontier-"));
  try {
    const store = diskFrontierStore(dir, 3000);
    const blob = (n: number) => ({ entries: [[`k${n}`, { kind: "frontier", out: [{ pass: "x".repeat(1000) }] }]] }) as never;
    await store.put("a", blob(1));
    await new Promise((r) => setTimeout(r, 20));
    await store.put("b", blob(2));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(await store.get("a"), "a, read now, is the most recent");
    await new Promise((r) => setTimeout(r, 20));
    await store.put("c", blob(3));
    assert.ok(await store.get("a"));
    assert.equal(await store.get("b"), undefined, "the least recently used went first");
    assert.ok(await store.get("c"));
    for (const f of readdirSync(dir)) writeFileSync(join(dir, f), "not a frontier");
    assert.equal(await store.get("c"), undefined);
    assert.equal(readdirSync(dir).length, 1, "the file that did not read was removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
