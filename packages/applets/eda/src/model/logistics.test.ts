// The board editor's DRC list carries the logistics findings its circuit declares, beside the design rules: the
// shipped Divider-defect.pcb.tsx (working/home+user-commandagi+examples/design-checks/logistics), opened as the editor opens it.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/logistics.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { openCodeDocument } from "./code-document";
import { logisticsViolations } from "./logistics";

const dir = fileURLToPath(new URL("../../../../../working/home+user-commandagi+examples/design-checks/logistics/", import.meta.url));
const read = async (p: string) => {
  try {
    return readFileSync(dir + p, "utf8");
  } catch {
    return null;
  }
};

test("the board's DRC list shows its logistics findings: each rule by its check kind, with the parts it names", async () => {
  const name = "Divider-defect.pcb.tsx";
  const doc = await openCodeDocument(name, (await read(name))!, { read, run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph });
  const found = logisticsViolations(doc.graph);
  assert.deepEqual(
    found.filter((v) => !v.suppressedBy).map((v) => [v.rule, v.severity, v.items]).sort(),
    [
      ["inspection: no-electrical-test", "error", ["board"]],
      ["process: finer-than-fab", "error", ["board"]],
      ["process: thickness-not-offered", "error", ["board"]],
    ],
  );
});
