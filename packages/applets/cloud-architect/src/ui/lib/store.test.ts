// Two workbench panes, two stacks: each pane's Cloud Architect has its own store over its own pane's files (one
// module-level store made the pane that mounted last take over the other's stack).
import test from "node:test";
import assert from "node:assert/strict";
import { createCloudStore } from "./store";
import type { CloudSurface } from "./host";

const pane = (files: Record<string, string>): (() => CloudSurface) => () => ({
  listFiles: async () => Object.keys(files).map((id) => ({ id, name: id.split("/").pop()!, type: "code" }) as never),
  readFileById: async (id: string) => (id in files ? new TextEncoder().encode(files[id]!) : null) as never,
});

test("each pane's store opens its own stack over its own files", async () => {
  const a = createCloudStore({ surface: pane({ "infra/a/main.tf": 'resource "aws_s3_bucket" "logs" {}\n' }) });
  const b = createCloudStore({ surface: pane({ "infra/b/main.tf": 'resource "aws_sqs_queue" "jobs" {}\n' }) });
  await a.getState().open({ id: "stack:infra/a", name: "a", dir: "infra/a" });
  await b.getState().open({ id: "stack:infra/b", name: "b", dir: "infra/b" });
  assert.deepEqual(a.getState().files.map((f) => f.path), ["main.tf"]);
  assert.match(a.getState().files[0]!.text, /aws_s3_bucket/);
  assert.match(b.getState().files[0]!.text, /aws_sqs_queue/);
  assert.equal(a.getState().root?.dir, "infra/a");
  assert.equal(b.getState().root?.dir, "infra/b");
});
