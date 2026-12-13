import { test } from "node:test";
import assert from "node:assert/strict";
import { registerResolver, resolveProject, type RefFileMeta, type RefScope } from "./references.js";

test("owner-wide references do not collapse to the referrer's folder", async () => {
  registerResolver({
    kinds: ["dataset"],
    references: () => [
      { role: "lookup", locator: { by: "name", name: "global.csv", scope: "owner" } },
      { role: "exact", locator: { by: "path", path: "library/nested", name: "exact.csv" } },
    ],
  });
  const primary: RefFileMeta = {
    id: "primary",
    type: "dataset",
    name: "source.parquet",
    path: "projects/current",
    ownerType: "user",
    ownerId: "user-1",
  };
  const calls: Array<[RefScope, string | undefined]> = [];
  const global: RefFileMeta = {
    ...primary,
    id: "global",
    type: "csv",
    name: "global.csv",
    path: "other/folder",
  };
  const exact: RefFileMeta = {
    ...primary,
    id: "exact",
    type: "csv",
    name: "exact.csv",
    path: "library/nested",
  };
  const bundle = await resolveProject(primary, {
    list: async (scope, path) => {
      calls.push([scope, path]);
      if (scope === "owner") return [global];
      if (scope === "folder" && path === "library/nested") return [exact];
      return [];
    },
    readText: async () => "",
  });

  assert.ok(calls.some(([scope, path]) => scope === "owner" && path === undefined));
  assert.ok(calls.some(([scope, path]) => scope === "folder" && path === "library/nested"));
  assert.deepEqual(
    bundle.files.map((file) => file.meta.id),
    ["primary", "global", "exact"],
  );
});
