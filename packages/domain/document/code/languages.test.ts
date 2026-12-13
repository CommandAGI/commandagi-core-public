// ONE DOCUMENT, THREE LANGUAGES — every shipped example in code (`examples/**/code/`) that is written in Python or
// Rust beside its TSX (`Poster.draw.tsx`, `Poster.draw.py`, `Poster.draw.rs`) declares the same graph or document in
// each: the SDKs declare exactly the same nodes (docs/formats.md § code as the source of truth: the general engine).
//
// Run:  cd packages/domain/document && node --import tsx --test code/languages.test.ts

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { closeLanguages, declaredMeaning, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";

after(closeLanguages);

/** Every `code/` folder under examples, its files by name. */
function codeFolders(dir = repo("working/home+user-commandagi+examples")): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (!statSync(p).isDirectory()) continue;
    if (e === "code") out.push(p);
    else out.push(...codeFolders(p));
  }
  return out;
}

const twins: { tsx: string; other: string }[] = [];
for (const folder of codeFolders())
  for (const name of readdirSync(folder)) {
    const m = /^(.*)\.(py|rs)$/.exec(name);
    if (!m) continue;
    const tsx = path.join(folder, `${m[1]}.tsx`);
    if (existsSync(tsx)) twins.push({ tsx, other: path.join(folder, name) });
  }

test("the examples have twins to compare", () => assert.ok(twins.length > 0));

for (const { tsx, other } of twins) {
  const rel = path.relative(repo("working/home+user-commandagi+examples"), other);
  const skip = other.endsWith(".py") ? skipPython : skipRust;
  test(`${rel} declares what ${path.basename(tsx)} declares`, { skip }, async () => {
    const want = declaredMeaning(await runCode(path.basename(tsx), readFileSync(tsx, "utf8")));
    const got = declaredMeaning(await runCode(path.basename(other), readFileSync(other, "utf8")));
    assert.equal(got, want);
  });
}
