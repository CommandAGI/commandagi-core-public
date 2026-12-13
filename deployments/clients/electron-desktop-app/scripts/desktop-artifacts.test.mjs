import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(
  new URL("../../../../.github/workflows/desktop-build.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");
// Execute the actual workflow program: no second manifest implementation for the test to agree with.
const program = workflow
  .match(/node <<'NODE'\n([\s\S]*?)\n          NODE/)[1]
  .split("\n")
  .map((line) => line.slice(10))
  .join("\n");
const sha = "1".repeat(40);
function run(runner, files, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "desktop-artifact-test-"));
  try {
    const out = join(dir, "deployments/clients/electron-desktop-app/out");
    mkdirSync(out, { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(out, name), content);
    const result = spawnSync(process.execPath, ["-e", program], {
      cwd: dir,
      env: {
        ...process.env,
        SOURCE_SHA: sha,
        TARGET_RUNNER: runner,
        VERSION: "0.3.300",
        BUILD_RUN_ID: "123",
        BUILD_RUN_ATTEMPT: "2",
        ...overrides,
      },
      encoding: "utf8",
    });
    return {
      status: result.status,
      error: result.stderr,
      manifest:
        result.status === 0
          ? JSON.parse(readFileSync(join(out, "installer-build.json"), "utf8"))
          : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const cases = [
  ["macos-latest", "mac", "universal", [".dmg", ".zip"]],
  ["windows-latest", "win", "x64", [".exe", ".zip"]],
  ["windows-11-arm", "win", "arm64", [".exe", ".zip"]],
  ["ubuntu-latest", "linux", "x64", [".AppImage"]],
  ["ubuntu-24.04-arm", "linux", "arm64", [".AppImage"]],
];
for (const [runner, platform, arch, endings] of cases) {
  test(`retains exact ${platform}/${arch} payload identity from ${runner}`, () => {
    const names = endings.map(
      (ending) =>
        `commandagi-0.3.300-${platform}-${platform === "linux" && arch === "x64" ? "x86_64" : arch}${ending}`,
    );
    const result = run(runner, Object.fromEntries(names.map((name) => [name, "fixture bytes"])));
    assert.equal(result.status, 0, result.error);
    assert.equal(result.manifest.sourceSha, sha);
    assert.equal(result.manifest.targetArchitecture, arch);
    assert.equal(result.manifest.targetPlatform, platform);
    assert.equal(result.manifest.runAttempt, "2");
    assert.equal(result.manifest.assets.length, names.length);
    for (const asset of result.manifest.assets) {
      assert.equal(asset.bytes, 13);
      assert.equal(asset.sha256, createHash("sha256").update("fixture bytes").digest("hex"));
    }
  });
}
test("missing installers, incomplete Mac payloads, wrong CPU, empty files and stale versions fail loudly", () => {
  for (const [runner, files] of [
    ["ubuntu-24.04-arm", {}],
    ["macos-latest", { "commandagi-0.3.300-mac-universal.dmg": "fixture" }],
    ["ubuntu-24.04-arm", { "commandagi-0.3.300-linux-x86_64.AppImage": "fixture" }],
    ["windows-11-arm", { "commandagi-0.3.300-win-arm64.exe": "" }],
    ["windows-latest", { "commandagi-0.3.300-win-x64.exe": "fixture" }],
    ["ubuntu-latest", { "commandagi-0.3.299-linux-x86_64.AppImage": "fixture" }],
  ])
    assert.notEqual(run(runner, files).status, 0, `${runner} must reject ${Object.keys(files)}`);
});
test("source identity must be a commit and unknown runner targets cannot acquire a false label", () => {
  assert.notEqual(run("ubuntu-latest", {}, { SOURCE_SHA: "main" }).status, 0);
  assert.notEqual(run("unknown", {}).status, 0);
});
test("manual builds retain bounded installer-only artifacts independently from publication", () => {
  const block = workflow
    .split("      - name: Retain installers for verification\n")[1]
    .split("\n      - name:")[0];
  assert.match(block, /uses: actions\/upload-artifact@v4/);
  assert.match(
    block,
    /name: desktop-\$\{\{ matrix\.os \}\}-\$\{\{ github\.sha \}\}-attempt-\$\{\{ github\.run_attempt \}\}/,
  );
  assert.match(block, /retention-days: 14/);
  assert.match(block, /if-no-files-found: error/);
  assert.doesNotMatch(block, /\n\s+if:|continue-on-error/);
  const paths = block
    .split("path: |\n")[1]
    .trim()
    .split("\n")
    .map((line) => line.trim());
  assert.deepEqual(paths, [
    "deployments/clients/electron-desktop-app/out/installer-build.json",
    "deployments/clients/electron-desktop-app/out/*.dmg",
    "deployments/clients/electron-desktop-app/out/*.zip",
    "deployments/clients/electron-desktop-app/out/*.exe",
    "deployments/clients/electron-desktop-app/out/*.AppImage",
  ]);
  assert.match(
    workflow,
    /name: Test installer artifact contract\n\s+run: node --test deployments\/clients\/electron-desktop-app\/scripts\/desktop-artifacts\.test\.mjs/,
  );
});

// Re-run the retained contract suite from real checkout-shaped LF and CRLF fixtures. The name
// filter excludes this wrapper, so both children execute all eight actual checks without recursion.
test("checkout line endings preserve the complete installer contract", () => {
  for (const ending of ["\n", "\r\n"]) {
    const dir = mkdtempSync(join(tmpdir(), "desktop-checkout-test-"));
    try {
      mkdirSync(join(dir, "deployments/clients/electron-desktop-app/scripts"), { recursive: true });
      mkdirSync(join(dir, ".github/workflows"), { recursive: true });
      const file = join(dir, "deployments/clients/electron-desktop-app/scripts/desktop-artifacts.test.mjs");
      writeFileSync(
        file,
        readFileSync(new URL(import.meta.url), "utf8")
          .replace(/\r\n/g, "\n")
          .replace(/\n/g, ending),
      );
      writeFileSync(
        join(dir, ".github/workflows/desktop-build.yml"),
        workflow.replace(/\n/g, ending),
      );
      const env = { ...process.env };
      // A nested Node test runner must not inherit its parent's IPC worker context.
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(
        process.execPath,
        [
          "--test",
      "--test-reporter=tap",
          "--test-name-pattern=^(retains exact|missing installers|source identity|manual builds)",
          file,
        ],
        { encoding: "utf8", env },
      );
      assert.equal(
        result.status,
        0,
        `${ending === "\n" ? "LF" : "CRLF"} checkout: ${result.stdout} ${result.stderr}`,
      );
      assert.match(result.stdout, /# pass 8\b/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("desktop memory budget respects machine and positive container limits", async () => {
  const { desktopBuildBudget } = await import("./desktop-build-memory.mjs");
  const gib = 1024 ** 3;
  assert.equal(desktopBuildBudget(8 * gib).heapMiB, 5120);
  assert.equal(desktopBuildBudget(7 * gib).heapMiB, 4096);
  assert.equal(desktopBuildBudget(16 * gib).heapMiB, 10240);
  assert.equal(desktopBuildBudget(128 * gib, 8 * gib).heapMiB, 5120);
  assert.equal(desktopBuildBudget(8 * gib, 0).heapMiB, 5120);
  assert.equal(desktopBuildBudget(8 * gib, -1).heapMiB, 5120);
  assert.equal(desktopBuildBudget(8 * gib, 16 * gib).heapMiB, 5120);
  assert.throws(() => desktopBuildBudget(6 * gib), /Insufficient/);
  assert.throws(() => desktopBuildBudget(16 * gib, 6 * gib), /Insufficient/);
  for (const invalid of [0, -1, Infinity, NaN])
    assert.throws(() => desktopBuildBudget(invalid), /Invalid/);
  for (let ram = 7; ram <= 128; ram++) {
    const b = desktopBuildBudget(ram * gib);
    assert.ok(b.heapMiB * 1024 ** 2 + b.reserveBytes <= b.memoryBytes);
    assert.ok(b.reserveBytes >= 3 * gib);
    assert.ok(b.heapMiB <= 10240);
  }
});

test("desktop workflow applies the measured heap only to the workbench build", () => {
  const build = workflow
    .split("      - name: Build and stage the workbench\n")[1]
    .split("\n      - name:")[0];
  assert.match(workflow, /id: desktop-memory\n\s+run: node deployments\/clients\/electron-desktop-app\/scripts\/desktop-build-memory\.mjs/);
  assert.match(build, /NODE_OPTIONS: \$\{\{ steps\.desktop-memory\.outputs\.node_options \}\}/);
  assert.equal(workflow.match(/NODE_OPTIONS:/g)?.length, 1);
});

test("desktop memory preflight emits the actual measured Node setting for its workflow consumer", () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-memory-test-"));
  try {
    const output = join(dir, "output");
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./desktop-build-memory.mjs", import.meta.url))],
      {
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: output },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const budget = JSON.parse(result.stdout);
    assert.ok(budget.totalBytes > 0);
    assert.ok(budget.cpus > 0);
    assert.equal(budget.compilerWorkers, 1);
    assert.equal(
      readFileSync(output, "utf8"),
      `node_options=--max-old-space-size=${budget.heapMiB}\n`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function requiredWorkspaceSteps(text, job) {
  const block = text.split(`\n  ${job}:\n`)[1]?.split(/\n  [a-z][a-z0-9-]*:\n/)[0];
  assert.ok(block, `missing ${job} consumer`);
  const steps = block.split(/\n      - /).slice(1);
  const install = steps.findIndex((step) => /run: pnpm install\b/.test(step));
  const checkout = steps.findIndex((step) => /uses: actions\/checkout@/.test(step));
  const fetch = steps.findIndex((step) => /uses: \.\/\.github\/actions\/submodules\s/.test(step));
  assert.ok(
    checkout >= 0 && fetch > checkout && install > fetch,
    `${job} must check out and pin its workspace before pnpm install`,
  );
  assert.match(steps[fetch], /select: required(?:\s|$)/);
  assert.match(steps[fetch], /submodule-token: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(steps[fetch], /\bif:|continue-on-error:|best-effort:/);
  return steps;
}

test("every desktop workspace installer consumes the required pinned submodule action first", () => {
  for (const job of ["build", "sync-r2", "recover-r2"]) requiredWorkspaceSteps(workflow, job);
  const start = workflow.indexOf("\n  sync-r2:\n");
  const before = workflow.slice(0, start);
  const consumer = workflow.slice(start);
  const action =
    /      - uses: \.\/\.github\/actions\/submodules\n        with:\n          submodule-token: [^\n]+\n          select: required\n/;
  assert.ok(action.test(consumer));
  assert.throws(() => requiredWorkspaceSteps(before + consumer.replace(action, ""), "sync-r2"));
  assert.throws(() =>
    requiredWorkspaceSteps(
      before + consumer.replace("select: required", "select: optional"),
      "sync-r2",
    ),
  );
  const moved = consumer
    .replace(action, "")
    .replace(
      "      - name: Download release installers",
      `${consumer.match(action)[0]}      - name: Download release installers`,
    );
  assert.throws(() => requiredWorkspaceSteps(before + moved, "sync-r2"));
});

test("sync-r2 action materializes missing workspace packages at the parent gitlink, not the remote tip", () => {
  requiredWorkspaceSteps(workflow, "sync-r2");
  const action = readFileSync(
    new URL("../../../../.github/actions/submodules/action.yml", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const programs = action
    .split("      run: |\n")
    .slice(1)
    .map((part) => {
      const lines = [];
      for (const line of part.split("\n")) {
        if (line && !line.startsWith("        ")) break;
        lines.push(line.slice(8));
      }
      return lines.join("\n");
    });
  assert.equal(programs.length, 2, "execute both the actual fetch and pin assertion");
  const dir = mkdtempSync(join(tmpdir(), "desktop-workspace-test-"));
  const env = {
    ...process.env,
    // The action writes `git config --global`: a git before 2.32 ignores GIT_CONFIG_GLOBAL and writes ~/.gitconfig,
    // so HOME is this test's folder too (on 2026-10-31 a git 2.15 put the fixture token into a person's real config).
    HOME: dir,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    SUBMODULE_TOKEN: "local-fixture-only",
    SELECT: "required",
    BEST_EFFORT: "false",
  };
  const command = (cwd, bin, args) => {
    const result = spawnSync(bin, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, `${bin}: ${result.stdout} ${result.stderr}`);
    return result.stdout.trim();
  };
  const git = (cwd, ...args) => command(cwd, "git", args);
  const initialize = (path) => {
    mkdirSync(path, { recursive: true });
    git(path, "init", "-q");
    git(path, "config", "user.name", "Local fixture");
    git(path, "config", "user.email", "fixture@example.invalid");
  };
  try {
    const remote = join(dir, "remote");
    const checkout = join(dir, "checkout");
    initialize(remote);
    writeFileSync(
      join(remote, "package.json"),
      JSON.stringify({ name: "commandagi", version: "1.0.0" }),
    );
    git(remote, "add", "package.json");
    git(remote, "commit", "-qm", "pinned package");
    const pinned = git(remote, "rev-parse", "HEAD");
    initialize(checkout);
    git(checkout, "submodule", "add", "--", remote, "sdk/typescript");
    git(checkout, "commit", "-qam", "pin workspace");
    writeFileSync(
      join(remote, "package.json"),
      JSON.stringify({ name: "commandagi", version: "2.0.0" }),
    );
    git(remote, "commit", "-qam", "move remote tip");
    git(checkout, "submodule", "deinit", "-f", "--all");
    assert.throws(() => readFileSync(join(checkout, "sdk/typescript/package.json")));
    for (const [category, name] of [["release", "required-submodule-paths.mjs"], ["checks", "check-submodule-pins.mjs"]]) {
      mkdirSync(join(checkout, "scripts", category), { recursive: true });
      writeFileSync(
        join(checkout, "scripts", category, name),
        readFileSync(new URL(`../../../../scripts/${category}/${name}`, import.meta.url)),
      );
    }
    for (const program of programs) command(checkout, "bash", ["-e", "-c", program]);
    assert.equal(git(join(checkout, "sdk/typescript"), "rev-parse", "HEAD"), pinned);
    assert.equal(
      JSON.parse(readFileSync(join(checkout, "sdk/typescript/package.json"))).version,
      "1.0.0",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recovery dispatch cannot build or write GitHub assets and verifies before distribution", () => {
  const recovery = workflow.split("\n  recover-r2:\n")[1];
  const rejectBuild = workflow.match(/run: node -e "(if \(\['RECOVERY_TAG'[^\n]+)"/)[1];
  for (const key of ["RECOVERY_TAG", "RECOVERY_RUN_ID", "RECOVERY_SOURCE_SHA"]) {
    const result = spawnSync(process.execPath, ["-e", rejectBuild], {
      env: { ...process.env, [key]: "recovery-only" },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0, "recovery fields must never fall through to a build");
    assert.match(result.stderr, /Recovery inputs require recover-distribution mode/);
  }

  assert.match(workflow, /meta:\n\s+if: \$\{\{ inputs.mode != 'recover-distribution' \}\}/);
  assert.match(workflow, /build:\n\s+needs: meta/);
  assert.match(workflow, /sync-r2:\n\s+needs: \[meta, build\]/);
  assert.match(workflow, /feed:\n\s+needs: \[meta, build\]\n\s+if: \$\{\{ inputs.publish && inputs.release_tag != '' \}\}/);
  assert.match(workflow, /publish:\n\s+needs: \[meta, sync-r2, feed\]/);
  assert.match(
    recovery,
    /if: \$\{\{ github.event_name == 'workflow_dispatch' && inputs.mode == 'recover-distribution' \}\}/,
  );
  assert.match(recovery, /permissions:\n\s+contents: read\n\s+actions: read/);
  assert.doesNotMatch(
    recovery,
    /electron-builder|action-gh-release|gh release upload|continue-on-error|always\(\)/,
  );
  assert.ok(
    recovery.indexOf("run: node deployments/clients/electron-desktop-app/scripts/recover-release.mjs") <
      recovery.indexOf("run: node deployments/clients/electron-desktop-app/scripts/upload-release.mjs"),
  );
  assert.ok(
    recovery.indexOf("run: node deployments/clients/electron-desktop-app/scripts/upload-release.mjs") <
      recovery.indexOf("curl -fsS"),
  );
  assert.match(recovery, /VERSION: \$\{\{ steps.recovery.outputs.version \}\}/);
  assert.doesNotMatch(recovery, /run:.*\$\{\{ inputs\./);
});

test("desktop recovery retains its complete fail-closed payload validation suite", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=tap",
      fileURLToPath(new URL("./recover-release.test.mjs", import.meta.url)),
    ],
    { env, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `${result.stdout} ${result.stderr}`);
  assert.match(result.stdout, /# pass 4\b/);
});

test("signing is opt-in by the owner's secrets: never printed, never required, recorded in the manifest, verified when claimed", () => {
  const signing = workflow.split("      - name: Signing\n")[1].split("\n      # Package native installers")[0];
  for (const secret of ["CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"])
    assert.match(signing, new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`));
  assert.doesNotMatch(signing, /echo[^\n]*\$(CSC_|WIN_CSC_|APPLE_)/, "no secret value is echoed");
  assert.doesNotMatch(signing, /exit 1/, "a missing secret builds unsigned, it does not fail");
  assert.match(signing, /state=signed-notarized/);
  assert.match(workflow, /-c\.mac\.notarize=true/);
  assert.match(workflow, /signing: process\.env\.SIGNING \|\| 'disabled'/);
  for (const check of ["codesign --verify --deep --strict", "xcrun stapler validate", "spctl --assess", "Get-AuthenticodeSignature"])
    assert.ok(workflow.includes(check), check);
});
test("the feed job merges every runner's folder into the one feed", () => {
  const feed = workflow.split("\n  feed:\n")[1].split("\n  # Everything in R2")[0];
  assert.match(feed, /actions\/download-artifact@v4/);
  assert.match(feed, /publish-update\.mjs --upload --version="\$VERSION" "\$\{dirs\[@\]\}"/);
  assert.doesNotMatch(feed, /continue-on-error/);
});
