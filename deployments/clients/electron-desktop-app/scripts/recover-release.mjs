// Distribution-only recovery. Read GitHub metadata and existing bytes; never build or upload assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdtemp, mkdir, readFile, readdir, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const targets = [
  ["macos-latest", "mac", "universal", [".dmg", ".zip"]],
  ["windows-latest", "win", "x64", [".exe"]],
  ["windows-11-arm", "win", "arm64", [".exe"]],
  ["ubuntu-latest", "linux", "x64", [".AppImage"]],
  ["ubuntu-24.04-arm", "linux", "arm64", [".AppImage"]],
];
export function recoveryIdentity({ tag, runId, sourceSha, channel, repository, version = "" }) {
  assert.match(tag ?? "", /^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
  assert.match(runId ?? "", /^[1-9]\d*$/);
  assert.match(sourceSha ?? "", /^[a-f0-9]{40}$/);
  assert.match(repository ?? "", /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/);
  assert.ok(["stable", "beta"].includes(channel), "invalid release channel");
  assert.equal(version, "", "recovery derives version from the release tag");
  return { tag, runId, sourceSha, channel, repository, version: tag.slice(1), attempt: 1 };
}
export function validateOrigin(id, { release, run, ref, jobs, artifacts }) {
  assert.equal(release.tag_name, id.tag);
  assert.equal(release.draft, false, "release must already be published");
  assert.ok(release.published_at);
  assert.equal(
    release.prerelease,
    id.channel === "beta",
    "channel must match the published release",
  );
  assert.equal(ref.sha, id.sourceSha, "tag must resolve to the reviewed source commit");
  assert.equal(ref.type, "commit");
  assert.equal(String(run.id), id.runId);
  assert.equal(run.event, "release", "only the original release-event run is eligible");
  assert.equal(run.path, ".github/workflows/deploy.yml");
  assert.equal(run.head_branch, id.tag);
  assert.equal(run.head_sha, id.sourceSha);
  assert.equal(run.status, "completed");
  assert.equal(run.run_attempt, 1, "only original build-attempt evidence is accepted");
  assert.equal(run.repository.full_name, id.repository);
  assert.ok(
    run.referenced_workflows.some(
      (w) =>
        w.path === `${id.repository}/.github/workflows/desktop-build.yml@${id.sourceSha}` &&
        w.sha === id.sourceSha &&
        w.ref === `refs/tags/${id.tag}`,
    ),
  );
  assert.ok(
    Date.parse(run.created_at) >= Date.parse(release.published_at),
    "run predates publication",
  );
  for (const [runner] of targets) {
    const matches = jobs.filter((j) => j.name === `desktop / build (${runner})`);
    assert.equal(matches.length, 1, `missing or ambiguous build job: ${runner}`);
    const job = matches[0];
    assert.equal(job.status, "completed");
    assert.equal(job.conclusion, "success");
    assert.equal(job.head_sha, id.sourceSha);
    assert.equal(job.run_attempt, 1);
    assert.equal(String(job.run_id), id.runId);
    const name = `desktop-${runner}-${id.sourceSha}-attempt-1`;
    const found = artifacts.filter((a) => a.name === name);
    assert.equal(found.length, 1, `missing or ambiguous retained artifact: ${runner}`);
    assert.equal(found[0].expired, false);
    assert.equal(String(found[0].workflow_run.id), id.runId);
    assert.equal(found[0].workflow_run.head_sha, id.sourceSha);
  }
}
export function expectedNames(id, target) {
  const [, os, arch, endings] = target;
  return endings
    .map(
      (end) =>
        `commandagi-${id.version}-${os}-${os === "linux" && arch === "x64" ? "x86_64" : arch}${end}`,
    )
    .sort();
}
export function validateManifest(id, target, manifest) {
  const [runner, os, arch] = target;
  assert.equal(manifest.sourceSha, id.sourceSha);
  assert.equal(String(manifest.runId), id.runId);
  assert.equal(String(manifest.runAttempt), "1");
  assert.equal(manifest.runner, runner);
  assert.equal(manifest.version, id.version);
  assert.equal(manifest.targetPlatform, os);
  assert.equal(manifest.targetArchitecture, arch);
  assert.deepEqual(manifest.assets.map((a) => a.name).sort(), expectedNames(id, target));
  for (const asset of manifest.assets) {
    assert.ok(Number.isSafeInteger(asset.bytes) && asset.bytes > 0);
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
  }
  return manifest.assets;
}
async function verifyFile(path, asset) {
  const stat = await lstat(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink());
  assert.equal(stat.size, asset.bytes, `size mismatch: ${asset.name}`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest("hex"), asset.sha256, `digest mismatch: ${asset.name}`);
}
const realGh = (args) =>
  execFileSync("gh", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 300000 });
export async function recoverRelease(input, { gh = realGh, output = "deployments/clients/electron-desktop-app/out" } = {}) {
  const id = recoveryIdentity(input);
  const api = (path) => JSON.parse(gh(["api", `repos/${id.repository}/${path}`]));
  const pages = (path, key) =>
    JSON.parse(
      gh(["api", `repos/${id.repository}/${path}?per_page=100`, "--paginate", "--slurp"]),
    ).flatMap((p) => p[key]);
  const release = api(`releases/tags/${id.tag}`);
  const run = api(`actions/runs/${id.runId}/attempts/1`);
  let ref = api(`git/ref/tags/${id.tag}`).object;
  for (let depth = 0; ref.type === "tag" && depth < 5; depth++)
    ref = api(`git/tags/${ref.sha}`).object;
  const jobs = pages(`actions/runs/${id.runId}/attempts/1/jobs`, "jobs");
  const artifacts = pages(`actions/runs/${id.runId}/artifacts`, "artifacts");
  validateOrigin(id, { release, run, ref, jobs, artifacts });
  const names = targets.flatMap((t) => expectedNames(id, t)).sort();
  const releaseAssets = JSON.parse(
    gh([
      "api",
      `repos/${id.repository}/releases/${release.id}/assets?per_page=100`,
      "--paginate",
      "--slurp",
    ]),
  ).flat();
  const installers = releaseAssets.filter((a) => /\.(dmg|zip|exe|AppImage)$/i.test(a.name));
  assert.deepEqual(
    installers.map((a) => a.name).sort(),
    names,
    "release installer set differs from original build targets",
  );
  const destination = resolve(output);
  assert.equal(
    await lstat(destination).then(
      () => true,
      (e) => {
        if (e.code === "ENOENT") return false;
        throw e;
      },
    ),
    false,
    "refuse to overwrite an existing output directory",
  );
  const temporary = await mkdtemp(join(tmpdir(), "desktop-recovery-"));
  try {
    const verified = join(temporary, "verified");
    await mkdir(verified);
    const receipt = [];
    for (const target of targets) {
      const runner = target[0];
      const artifactName = `desktop-${runner}-${id.sourceSha}-attempt-1`;
      const retained = join(temporary, runner);
      gh([
        "run",
        "download",
        id.runId,
        "--repo",
        id.repository,
        "--name",
        artifactName,
        "--dir",
        retained,
      ]);
      const manifest = JSON.parse(await readFile(join(retained, "installer-build.json"), "utf8"));
      const assets = validateManifest(id, target, manifest);
      assert.deepEqual(
        (await readdir(retained)).sort(),
        [...expectedNames(id, target), "installer-build.json"].sort(),
      );
      for (const asset of assets) {
        const released = installers.find((a) => a.name === asset.name);
        assert.equal(released.size, asset.bytes, `published asset size differs: ${asset.name}`);
        assert.equal(released.state, "uploaded");
        assert.equal(
          released.digest,
          `sha256:${asset.sha256}`,
          `published digest differs: ${asset.name}`,
        );
        await verifyFile(join(retained, asset.name), asset);
        gh([
          "release",
          "download",
          id.tag,
          "--repo",
          id.repository,
          "--pattern",
          asset.name,
          "--dir",
          verified,
        ]);
        await verifyFile(join(verified, asset.name), asset);
        receipt.push({ ...asset, releaseAssetId: released.id, runner });
      }
    }
    assert.deepEqual((await readdir(verified)).sort(), names);
    await mkdir(resolve(destination, ".."), { recursive: true });
    // tmpdir may be a different filesystem; verified files are copied exclusively only after
    // every original and published payload has passed validation.
    await mkdir(destination);
    try {
      const { copyFile, constants } = await import("node:fs/promises");
      for (const name of names)
        await copyFile(join(verified, name), join(destination, name), constants.COPYFILE_EXCL);
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      throw error;
    }
    return { ...id, releaseId: release.id, assets: receipt };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  try {
    const receipt = await recoverRelease({
      tag: env.RECOVERY_TAG,
      runId: env.RECOVERY_RUN_ID,
      sourceSha: env.RECOVERY_SOURCE_SHA,
      channel: env.CHANNEL,
      repository: env.GITHUB_REPOSITORY,
      version: env.IN_VERSION ?? "",
    });
    if (env.GITHUB_OUTPUT)
      await appendFile(
        env.GITHUB_OUTPUT,
        `version=${receipt.version}\ntag=${receipt.tag}\nchannel=${receipt.channel}\n`,
      );
    console.log(JSON.stringify(receipt, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
