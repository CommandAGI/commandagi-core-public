#!/usr/bin/env node
// Register finished EAS builds with our release API so /install can surface them.
//
// Given one or more EAS build IDs (argv, or whitespace-separated in $EAS_BUILD_IDS), this polls each
// to completion, then POSTs its metadata (platform, build page, artifact URL, distribution) to
//   POST {API_ORIGIN}/mobile/releases/{VERSION}/builds?channel={CHANNEL}
// and finally publishes the release. Writes are gated on the shared service secret, exactly like the
// desktop upload-release.mjs. Pure Node; uses `npx eas-cli@latest build:view --json` to read builds.
//
// Env: API_ORIGIN (default https://api.commandagi.com), API_SERVICE_SECRET (required),
//      VERSION (required), CHANNEL (default development), GIT_TAG (optional), EXPO_TOKEN (for eas).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

const API_ORIGIN = (process.env.API_ORIGIN ?? "https://api.commandagi.com").replace(/\/$/, "");
const SECRET = process.env.API_SERVICE_SECRET;
const VERSION = process.env.VERSION;
const CHANNEL = process.env.CHANNEL ?? "development";
const GIT_TAG = process.env.GIT_TAG ?? "";
if (!SECRET) throw new Error("API_SERVICE_SECRET is required");
if (!VERSION) throw new Error("VERSION is required");

const ids = [...process.argv.slice(2), ...(process.env.EAS_BUILD_IDS ?? "").split(/\s+/)].filter(Boolean);
if (!ids.length) throw new Error("no EAS build ids given (argv or $EAS_BUILD_IDS)");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function buildView(id) {
  const { stdout } = await exec("npx", ["eas-cli@latest", "build:view", id, "--json"], {
    maxBuffer: 64 * 1024 * 1024,
  });
  // eas prints spinner text around the JSON object — decode just the first {...}.
  const start = stdout.indexOf("{");
  return JSON.parse(stdout.slice(start, stdout.lastIndexOf("}") + 1));
}

async function waitFor(id, timeoutMs = 40 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let d;
    try {
      d = await buildView(id);
    } catch {
      /* transient — retry */
    }
    const st = d?.status;
    if (st === "FINISHED") return d;
    if (st === "ERRORED" || st === "CANCELED") throw new Error(`build ${id} ${st}`);
    if (Date.now() > deadline) throw new Error(`build ${id} timed out`);
    await sleep(60_000);
  }
}

function shape(d) {
  const platform = String(d.platform || "").toLowerCase() === "ios" ? "ios" : "android";
  const acct = d.project?.ownerAccount?.name;
  const slug = d.project?.slug;
  const buildUrl =
    acct && slug ? `https://expo.dev/accounts/${acct}/projects/${slug}/builds/${d.id}` : `https://expo.dev/builds/${d.id}`;
  const artifactUrl = d.artifacts?.applicationArchiveUrl || d.artifacts?.buildUrl || null;
  const sizeBytes = Number(d.artifacts?.applicationArchiveSize || 0) || 0;
  // Simulator builds ship a .tar.gz; otherwise honor EAS distribution (INTERNAL/STORE).
  const distribution = artifactUrl && artifactUrl.endsWith(".tar.gz")
    ? "simulator"
    : String(d.distribution || "internal").toLowerCase();
  return { platform, easBuildId: d.id, buildUrl, artifactUrl, distribution, sizeBytes };
}

async function post(path, body) {
  const res = await fetch(`${API_ORIGIN}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${res.status} ${await res.text()}`);
  return res.json();
}

const enc = (s) => encodeURIComponent(s);
let registered = 0;
for (const id of ids) {
  console.log(`waiting for build ${id}…`);
  const d = await waitFor(id);
  const b = shape(d);
  await post(`/mobile/releases/${enc(VERSION)}/builds?channel=${enc(CHANNEL)}`, { ...b, gitTag: GIT_TAG });
  console.log(`registered ${b.platform} (${b.distribution}) → ${b.buildUrl}`);
  registered++;
}
if (registered) {
  await post(`/mobile/releases/${enc(VERSION)}/publish?channel=${enc(CHANNEL)}`, {});
  console.log(`published ${CHANNEL} v${VERSION} (${registered} build(s))`);
}
