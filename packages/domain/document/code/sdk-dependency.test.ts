import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules" ? [] : e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

// The SDK is a declared dependency (`commandagi/src/*`), so an evaluation that loads the registry resolves it the
// same way everywhere, and a missing submodule fails at install.
test("the document package reaches the SDK through its declared dependency, never by a relative path", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.commandagi, "workspace:*");
  const relative = sources(root).filter((f) => /["'](?:\.\.\/)+sdk\//.test(readFileSync(f, "utf8")));
  assert.deepEqual(relative, []);
});

// Every package that imports the SDK declares it, and none reaches it by a relative path.
test("no package reaches sdk/typescript by a relative path, and each importer declares the dependency", () => {
  const packages = join(root, "..", "..");
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" || e.name === "dist" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|jsx?|mjs)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  const owner = (file: string): string => {
    let dir = dirname(file);
    while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
    return join(dir, "package.json");
  };
  const relative: string[] = [];
  const undeclared = new Set<string>();
  for (const f of walk(packages)) {
    const text = readFileSync(f, "utf8");
    if (/["'](?:\.\.\/)+sdk\/typescript\//.test(text)) relative.push(f);
    if (/from\s+["']commandagi\/src\//.test(text)) {
      const pj = owner(f);
      if (JSON.parse(readFileSync(pj, "utf8")).dependencies?.commandagi !== "workspace:*") undeclared.add(pj);
    }
  }
  assert.deepEqual(relative, []);
  assert.deepEqual([...undeclared], []);
});
