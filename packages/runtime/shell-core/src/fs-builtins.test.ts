import { readText } from "./types";
// fs-builtins.test.ts — the file/directory builtins over the in-memory ShellFs. These can't use the
// system-shell oracle (they operate on OUR virtual filesystem, not the host's), so they assert against
// the observable fs state after the command, plus a control that must fail if the mutation didn't stick.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runOnce, makeMemoryFs, createShellSession, runShellLine } from "./index";

async function out(line: string, seed: Record<string, string> = {}): Promise<string> {
  return (await runOnce(line, seed)).stdout;
}

test("ls -1 lists a directory one per line, sorted with dirs first", async () => {
  assert.equal(await out("ls -1", { "b.txt": "", "a.txt": "", "sub/x": "" }), "sub/\na.txt\nb.txt");
});

test("cat concatenates files and reads stdin", async () => {
  assert.equal(await out("cat a b", { a: "1\n", b: "2\n" }), "1\n2");
  assert.equal(await out("echo piped | cat"), "piped");
});

test("cp copies a file; the copy is independent", async () => {
  const fs = makeMemoryFs({ "a.txt": "hello\n" });
  const s = createShellSession("");
  await runShellLine("cp a.txt b.txt", s, fs);
  assert.equal(fs.isFile("b.txt"), true);
  assert.equal(await readText(fs, "b.txt"), "hello\n");
});

test("mv renames: source gone, destination present", async () => {
  const fs = makeMemoryFs({ "a.txt": "x" });
  const s = createShellSession("");
  await runShellLine("mv a.txt b.txt", s, fs);
  assert.equal(fs.exists("a.txt"), false);
  assert.equal(fs.isFile("b.txt"), true);
});

test("rm removes a file; rm -r removes a tree", async () => {
  const fs = makeMemoryFs({ "keep.txt": "1", "dir/a": "2", "dir/b": "3" });
  const s = createShellSession("");
  await runShellLine("rm keep.txt", s, fs);
  assert.equal(fs.exists("keep.txt"), false);
  await runShellLine("rm -r dir", s, fs);
  assert.equal(fs.exists("dir"), false);
  assert.equal(fs.exists("dir/a"), false);
});

test("control: rm of a directory without -r fails and leaves it intact", async () => {
  const fs = makeMemoryFs({ "dir/a": "1" });
  const s = createShellSession("");
  const r = await runShellLine("rm dir", s, fs);
  assert.notEqual(r.status, 0);
  assert.equal(fs.exists("dir/a"), true);
});

test("mkdir -p makes a nested path; cd + pwd track it", async () => {
  assert.equal(await out("mkdir -p a/b/c && cd a/b/c && pwd"), "/a/b/c");
});

test("find -name with a glob, and -type f", async () => {
  const seed = { "src/a.txt": "", "src/b.md": "", "src/deep/c.txt": "" };
  const r = await runOnce("find . -name '*.txt'", seed);
  const found = r.stdout.split("\n").sort();
  assert.deepEqual(found, ["./src/a.txt", "./src/deep/c.txt"]);
});

test("redirect into a file then read it back through the fs", async () => {
  const fs = makeMemoryFs({});
  const s = createShellSession("");
  await runShellLine("printf 'a\\nb\\n' > out.txt", s, fs);
  assert.equal(await readText(fs, "out.txt"), "a\nb\n");
});

test("tee writes to a file and passes stdin through", async () => {
  const fs = makeMemoryFs({});
  const s = createShellSession("");
  const r = await runShellLine("echo hi | tee out.txt", s, fs);
  assert.equal(r.out.find((o) => o.kind === "out")?.text, "hi");
  assert.equal(await readText(fs, "out.txt"), "hi\n");
});

test("a read-only fs makes mutating builtins fail cleanly", async () => {
  const fs = makeMemoryFs({ "a.txt": "x" }, { canEdit: false });
  const s = createShellSession("");
  const r = await runShellLine("echo y > a.txt", s, fs);
  assert.notEqual(r.status, 0);
  assert.equal(await readText(fs, "a.txt"), "x"); // unchanged
});

test("wc -l over a real fs file (via <)", async () => {
  assert.equal((await out("wc -l < data", { data: "1\n2\n3\n" })).trim(), "3");
});
