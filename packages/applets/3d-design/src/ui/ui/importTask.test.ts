import assert from "node:assert/strict";
import test from "node:test";
import { importTasks } from "./importTask";
import { importCadBuffer } from "./importFile";
import { newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";

test("two deferred same-document imports abort older host work and cannot publish its late result", async () => {
  let documentId = "same";
  const tasks = importTasks(() => documentId);
  const requests: {
    signal: AbortSignal | undefined;
    resolve: (value: { docText: string; warnings: string[] }) => void;
  }[] = [];
  const host = async (_bytes: Uint8Array, _name: string, signal?: AbortSignal) =>
    new Promise<{ docText: string; warnings: string[] }>((resolve) =>
      requests.push({ signal, resolve }),
    );
  const a = tasks.begin(),
    old = importCadBuffer(new Uint8Array([1]).buffer, "old.blend", {
      importThreeD: host,
      signal: a.signal,
    });
  const b = tasks.begin(),
    latest = importCadBuffer(new Uint8Array([2]).buffer, "latest.blend", {
      importThreeD: host,
      signal: b.signal,
    });
  assert.equal(requests[0]!.signal?.aborted, true);
  assert.equal(requests[1]!.signal?.aborted, false);
  requests[1]!.resolve({ docText: serializeDocument(newDocument("latest")), warnings: [] });
  assert.equal((await latest).kind, "document");
  assert.equal(b.current(), true);
  requests[0]!.resolve({ docText: serializeDocument(newDocument("old")), warnings: [] });
  assert.equal((await old).kind, "unsupported");
  assert.equal(a.current(), false, "late completion cannot become a current preview");
  documentId = "replacement";
  assert.equal(b.current(), false);
  tasks.cancel();
  assert.equal(requests[1]!.signal?.aborted, true);
});

test("an import cancelled during local file read cannot start remote compute afterward", async () => {
  const tasks = importTasks(() => "doc"),
    request = tasks.begin();
  let calls = 0;
  tasks.cancel();
  const result = await importCadBuffer(new Uint8Array([1]).buffer, "cancelled.blend", {
    signal: request.signal,
    importThreeD: async () => {
      calls++;
      return { docText: "", warnings: [] };
    },
  });
  assert.equal(result.kind, "unsupported");
  assert.equal(calls, 0);
});
