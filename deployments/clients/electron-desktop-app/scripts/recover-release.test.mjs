import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  targets,
  recoveryIdentity,
  validateOrigin,
  validateManifest,
  expectedNames,
  recoverRelease,
} from "./recover-release.mjs";

function fixture() {
  const input = {
    tag: "v0.3.241",
    runId: "123",
    sourceSha: "a".repeat(40),
    channel: "stable",
    repository: "CommandAGI/commandagi",
  };
  const id = recoveryIdentity(input);
  const bytes = Buffer.from("original shipped installer");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const manifests = targets.map((t) => ({
    sourceSha: id.sourceSha,
    runId: id.runId,
    runAttempt: "1",
    runner: t[0],
    version: id.version,
    targetPlatform: t[1],
    targetArchitecture: t[2],
    assets: expectedNames(id, t).map((name) => ({ name, bytes: bytes.length, sha256: digest })),
  }));
  const origin = {
    release: {
      id: 99,
      tag_name: id.tag,
      draft: false,
      prerelease: false,
      published_at: "2026-09-06T08:00:00Z",
    },
    run: {
      id: 123,
      repository: { full_name: id.repository },
      event: "release",
      path: ".github/workflows/deploy.yml",
      head_branch: id.tag,
      head_sha: id.sourceSha,
      status: "completed",
      run_attempt: 1,
      created_at: "2026-09-06T08:01:00Z",
      referenced_workflows: [
        {
          path: `${id.repository}/.github/workflows/desktop-build.yml@${id.sourceSha}`,
          sha: id.sourceSha,
          ref: `refs/tags/${id.tag}`,
        },
      ],
    },
    ref: { sha: id.sourceSha, type: "commit" },
    jobs: targets.map((t) => ({
      name: `desktop / build (${t[0]})`,
      status: "completed",
      conclusion: "success",
      run_id: 123,
      run_attempt: 1,
      head_sha: id.sourceSha,
    })),
    artifacts: targets.map((t) => ({
      name: `desktop-${t[0]}-${id.sourceSha}-attempt-1`,
      expired: false,
      workflow_run: { id: 123, head_sha: id.sourceSha },
    })),
  };
  const assets = manifests
    .flatMap((m) => m.assets)
    .map((a, index) => ({
      id: index + 1,
      name: a.name,
      size: a.bytes,
      digest: `sha256:${a.sha256}`,
      state: "uploaded",
    }));
  return { input, id, origin, manifests, bytes, assets };
}

test("recovery rejects ambiguous or noncanonical release/run/attempt identity", () => {
  const f = fixture();
  validateOrigin(f.id, f.origin);
  for (const mutate of [
    (o) => (o.release.draft = true),
    (o) => (o.release.prerelease = true),
    (o) => (o.release.tag_name = "v0.3.240"),
    (o) => (o.ref.sha = "b".repeat(40)),
    (o) => (o.run.event = "workflow_dispatch"),
    (o) => (o.run.path = ".github/workflows/desktop-build.yml"),
    (o) => (o.run.head_branch = "main"),
    (o) => (o.run.head_sha = "b".repeat(40)),
    (o) => (o.run.run_attempt = 2),
    (o) => (o.run.repository.full_name = "other/repo"),
    (o) => (o.run.referenced_workflows = []),
    (o) => (o.run.created_at = "2026-09-05T08:00:00Z"),
    (o) => o.jobs.pop(),
    (o) => o.jobs.push(o.jobs[0]),
    (o) => (o.jobs[0].conclusion = "failure"),
    (o) => (o.jobs[0].run_attempt = 2),
    (o) => (o.jobs[0].run_id = 456),
    (o) => o.artifacts.pop(),
    (o) => o.artifacts.push(o.artifacts[0]),
    (o) => (o.artifacts[0].expired = true),
    (o) => (o.artifacts[0].workflow_run.id = 456),
  ]) {
    const origin = structuredClone(f.origin);
    mutate(origin);
    assert.throws(() => validateOrigin(f.id, origin));
  }
  for (const change of [
    { tag: "v1; touch /tmp/bad" },
    { runId: "123/../../" },
    { sourceSha: "main" },
    { channel: "preview" },
    { version: "0.3.241" },
    { repository: "../repo" },
  ])
    assert.throws(() => recoveryIdentity({ ...f.input, ...change }));
});

test("each original manifest binds source, attempt, platform, exact filenames and valid digests", () => {
  const f = fixture();
  for (let i = 0; i < targets.length; i++) validateManifest(f.id, targets[i], f.manifests[i]);
  for (const mutate of [
    (m) => (m.sourceSha = "b".repeat(40)),
    (m) => (m.runAttempt = "2"),
    (m) => (m.runId = "456"),
    (m) => (m.version = "0.3.242"),
    (m) => (m.targetArchitecture = "x64"),
    (m) => (m.runner = "other"),
    (m) => m.assets.pop(),
    (m) => m.assets.push(m.assets[0]),
    (m) => (m.assets[0].name = "../payload.zip"),
    (m) => (m.assets[0].bytes = 0),
    (m) => (m.assets[0].sha256 = "invalid"),
  ]) {
    const manifest = structuredClone(f.manifests[0]);
    mutate(manifest);
    assert.throws(() => validateManifest(f.id, targets[0], manifest));
  }
});

function fakeGh(f, commands, corrupt = "") {
  return (args) => {
    commands.push(args);
    if (args[0] === "api") {
      const path = args[1].replace(`repos/${f.id.repository}/`, "").split("?")[0];
      const response = {
        [`releases/tags/${f.id.tag}`]: f.origin.release,
        [`actions/runs/${f.id.runId}/attempts/1`]: f.origin.run,
        [`git/ref/tags/${f.id.tag}`]: { object: f.origin.ref },
        [`actions/runs/${f.id.runId}/attempts/1/jobs`]: [{ jobs: f.origin.jobs }],
        [`actions/runs/${f.id.runId}/artifacts`]: [{ artifacts: f.origin.artifacts }],
        "releases/99/assets": [f.assets],
      }[path];
      assert.ok(response, path);
      return JSON.stringify(response);
    }
    const out = args[args.indexOf("--dir") + 1];
    mkdirSync(out, { recursive: true });
    if (args[0] === "run" && args[1] === "download") {
      const artifact = args[args.indexOf("--name") + 1];
      const index = f.origin.artifacts.findIndex((a) => a.name === artifact);
      const manifest = f.manifests[index];
      writeFileSync(join(out, "installer-build.json"), JSON.stringify(manifest));
      for (const asset of manifest.assets)
        writeFileSync(
          join(out, asset.name),
          corrupt === "retained" ? Buffer.from("wrong") : f.bytes,
        );
    } else {
      assert.deepEqual(args.slice(0, 2), ["release", "download"]);
      const name = args[args.indexOf("--pattern") + 1];
      writeFileSync(
        join(out, name),
        corrupt === "published" ? Buffer.alloc(f.bytes.length) : f.bytes,
      );
    }
    return "";
  };
}

test("recovery downloads and verifies all six existing bytes before exposing a clean uploader directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "desktop-recovery-test-"));
  try {
    const f = fixture();
    const commands = [];
    const output = join(dir, "out");
    const receipt = await recoverRelease(f.input, { gh: fakeGh(f, commands), output });
    assert.equal(receipt.assets.length, 6);
    assert.deepEqual((await readdir(output)).sort(), f.assets.map((a) => a.name).sort());
    for (const asset of f.assets)
      assert.deepEqual(await readFile(join(output, asset.name)), f.bytes);
    assert.ok(commands.every((a) => a[0] === "api" || a[1] === "download"));
    assert.equal(commands.filter((a) => a[0] === "run").length, 5);
    assert.equal(commands.filter((a) => a[0] === "release").length, 6);
    await assert.rejects(recoverRelease(f.input, { gh: fakeGh(f, []), output }), /overwrite/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("missing/extra assets, mismatched published digests and corrupt downloaded bytes never reach upload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "desktop-recovery-negative-"));
  try {
    for (const bad of [
      "missing",
      "extra",
      "extra-uppercase",
      "digest",
      "size",
      "retained",
      "published",
    ]) {
      const f = fixture();
      const commands = [];
      const output = join(dir, bad);
      if (bad === "missing") f.assets.pop();
      if (bad === "extra") f.assets.push({ ...f.assets[0], name: "unexpected.zip" });
      if (bad === "extra-uppercase") f.assets.push({ ...f.assets[0], name: "unexpected.EXE" });
      if (bad === "digest") f.assets[0].digest = `sha256:${"0".repeat(64)}`;
      if (bad === "size") f.assets[0].size++;
      await assert.rejects(recoverRelease(f.input, { gh: fakeGh(f, commands, bad), output }));
      await assert.rejects(readdir(output), { code: "ENOENT" });
      assert.ok(commands.every((a) => a[0] === "api" || a[1] === "download"));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
