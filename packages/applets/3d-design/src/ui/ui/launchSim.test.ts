import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "@commandagi/3d-core/document";
import { deserializeDocument } from "@commandagi/3d-core/io";
import * as Launch from "./launchSim";

test("launch freezes the document before the save yields, and launches what was frozen", async () => {
  const doc = newDocument("Unsaved edit");
  let release!: () => void;
  const saved = new Promise<void>((r) => {
    release = r;
  });
  let waited = false;
  let launchBytes: Uint8Array | undefined;
  const result = Launch.launchDesignSnapshot(doc, "Design", {
    canEdit: true,
    onSave: async () => {
      await saved;
      waited = true;
    },
    onLaunchSimulation: async (artifact) => {
      assert.ok(waited, "the edits are written into the code before the launch");
      launchBytes = artifact.source;
      return { threadId: "run" };
    },
  });
  doc.name = "A later concurrent edit";
  release();
  assert.deepEqual(await result, { threadId: "run" });
  assert.equal(deserializeDocument(launchBytes!).name, "Unsaved edit");
});

test("a viewer launches their captured source without writing over the shared original", async () => {
  const doc = newDocument("Shared source");
  let saved = false;
  await Launch.launchDesignSnapshot(doc, "Shared", {
    canEdit: false,
    onSave: async () => {
      saved = true;
    },
    onLaunchSimulation: async (artifact) => {
      assert.equal(deserializeDocument(artifact.source).name, doc.name);
      return { threadId: "run" };
    },
  });
  assert.equal(saved, false);
});
