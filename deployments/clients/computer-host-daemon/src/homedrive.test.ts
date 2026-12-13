/**
 * Unit tests for {@link LocalHomeDriveBroker}'s visibility algorithm (docs/architecture/platform/SERVERLESS_OS.md §2j,
 * the multi-drive model) — the part of the "<user>'s <computer>" Drive that's actually risky: a path must
 * be exactly one of VISIBLE (itself or a descendant of a `visiblePaths` entry — full access), a STUB (an
 * ancestor of some visible entry — listable so the tree stays navigable, but its own other contents stay
 * hidden), or UNREACHABLE (`not_exported`). Exercised directly against the broker (not the wire protocol,
 * which is the SAME shape `fsbroker.test.ts` already proves for the sibling exports broker) against a
 * real temp directory tree, with `root` overridden so this never touches the actual OS home directory.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { LocalHomeDriveBroker } from "./fsbroker.js";

let root: string;

before(() => {
  root = mkdtempSync(join(tmpdir(), "homedrive-"));
  // root/
  //   Documents/
  //     Projects/
  //       secret-startup/plan.md
  //     resume.pdf
  //   Downloads/junk.tmp
  mkdirSync(join(root, "Documents", "Projects", "secret-startup"), { recursive: true });
  writeFileSync(join(root, "Documents", "Projects", "secret-startup", "plan.md"), "the plan");
  writeFileSync(join(root, "Documents", "resume.pdf"), "pdf bytes");
  mkdirSync(join(root, "Downloads"), { recursive: true });
  writeFileSync(join(root, "Downloads", "junk.tmp"), "junk");
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

test("default-deny: an empty config exposes nothing, but the root itself still lists (empty)", async () => {
  const broker = new LocalHomeDriveBroker([], [], root);
  assert.equal(await broker.available(), true);
  const entries = await broker.list("");
  assert.deepEqual(entries, []);
  await assert.rejects(() => broker.stat("Documents"), /not_exported/);
});

test("a visible folder exposes its full subtree; siblings stay invisible", async () => {
  const broker = new LocalHomeDriveBroker(["Documents/Projects"], [], root);
  // The visible subtree is fully listable/readable.
  const projects = await broker.list("Documents/Projects");
  assert.deepEqual(
    projects.map((e) => e.name),
    ["secret-startup"],
  );
  const plan = await broker.read("Documents/Projects/secret-startup/plan.md");
  assert.equal(Buffer.from(plan.base64, "base64").toString(), "the plan");

  // Its parent ("Documents") is a STUB: listable (to reach the visible child), but resume.pdf — an
  // unselected sibling of the visible subtree — must NOT appear.
  const docs = await broker.list("Documents");
  assert.deepEqual(
    docs.map((e) => e.name),
    ["Projects"],
  );

  // A directory with NO visible descendant and no visibility of its own is unreachable.
  await assert.rejects(() => broker.list("Downloads"), /not_exported/);
  await assert.rejects(() => broker.read("Downloads/junk.tmp"), /not_exported/);
});

test("writablePaths only grants write within an already-visible path", async () => {
  const broker = new LocalHomeDriveBroker(
    ["Documents/Projects"],
    ["Documents/Projects/secret-startup"],
    root,
  );
  const w = await broker.write(
    "Documents/Projects/secret-startup/plan.md",
    Buffer.from("revised plan").toString("base64"),
  );
  assert.equal(w.ok, true);
  const back = await broker.read("Documents/Projects/secret-startup/plan.md");
  assert.equal(Buffer.from(back.base64, "base64").toString(), "revised plan");

  // Visible-but-not-writable still refuses.
  await assert.rejects(() => broker.write("Documents/resume.pdf", "aGk="), /not_writable/);
});

test("the home root ('') is always at least a stub, even with nothing visible", async () => {
  const broker = new LocalHomeDriveBroker([], [], root);
  const s = await broker.stat("");
  assert.equal(s.exists, true);
  assert.equal(s.isDir, true);
});
