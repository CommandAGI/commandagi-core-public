/**
 * The ENV overrides that close "Add a machine".
 *
 * `loadConfig` reads a real file path, so every test here points `COMMANDAGI_CONFIG_DIR` at a fresh
 * temp dir — otherwise the developer's own host.json decides what these assert.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, loadConfig, saveConfig } from "./config.js";

const ENV_KEYS = [
  "COMMANDAGI_CONFIG_DIR",
  "COMMANDAGI_PRINTER",
  "COMMANDAGI_CONTROL_URL",
  "COMMANDAGI_TOKEN",
  "COMMANDAGI_EMBODIMENT_ID",
  "COMMANDAGI_CONTAINER_ID",
];

/** Run `fn` with exactly these env vars set, in an empty config dir, and restore afterwards. */
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.COMMANDAGI_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cagi-host-"));
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  const restore = () => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k]!;
    }
  };
  let out: T;
  try {
    out = fn();
  } catch (e) {
    restore();
    throw e;
  }
  if (out instanceof Promise) return out.finally(restore) as T;
  restore();
  return out;
}

test("COMMANDAGI_PRINTER configures the machine without touching host.json", () => {
  const cfg = withEnv(
    { COMMANDAGI_PRINTER: '{"driver":"grbl","path":"/dev/ttyUSB0","tool":"spindle"}' },
    loadConfig,
  );
  assert.deepEqual(cfg.printer, { driver: "grbl", path: "/dev/ttyUSB0", tool: "spindle" });
});

test("the whole `{printer: …}` block works too — it is the text the connect sheet shows", () => {
  const cfg = withEnv({ COMMANDAGI_PRINTER: '{"printer":{"driver":"mock"}}' }, loadConfig);
  assert.deepEqual(cfg.printer, { driver: "mock" });
});

test("a machine declaration that cannot be used THROWS — it is not dropped like a port", () => {
  // This is the whole point of the branch, and the thing a future "make it consistent with
  // COMMANDAGI_PORTS" edit would break: a swallowed declaration starts a daemon that looks healthy,
  // registers as an ordinary computer, and answers every fabrication verb with "no printer".
  assert.throws(() => withEnv({ COMMANDAGI_PRINTER: "{oops" }, loadConfig), /not valid JSON/);
  assert.throws(
    () => withEnv({ COMMANDAGI_PRINTER: '{"driver":"klipper"}' }, loadConfig),
    /unknown driver/,
  );
  assert.throws(
    () => withEnv({ COMMANDAGI_PRINTER: '{"driver":"grbl","tool":"laser"}' }, loadConfig),
    /path/,
  );
});

test("no COMMANDAGI_PRINTER leaves the machine absent, not defaulted to a mock", () => {
  assert.equal(withEnv({}, loadConfig).printer, undefined);
});

test("a control URL + token bind to the embodiment the platform already minted", () => {
  const cfg = withEnv(
    {
      COMMANDAGI_CONTROL_URL: "https://api.commandagi.com/v1/rt/run/t1?embodiment=d1",
      COMMANDAGI_TOKEN: "tok",
      COMMANDAGI_EMBODIMENT_ID: "d1",
    },
    loadConfig,
  );
  assert.deepEqual(cfg.connect, {
    controlUrl: "https://api.commandagi.com/v1/rt/run/t1?embodiment=d1",
    token: "tok",
    embodimentId: "d1",
    containerId: undefined,
  });
});

test("half a binding is refused rather than silently registering a SECOND embodiment", () => {
  // The failure this prevents: a machine that already has a fleet row acquiring another one on every
  // restart, because the daemon fell back to the register path when the token was missing.
  assert.throws(
    () => withEnv({ COMMANDAGI_CONTROL_URL: "https://x/v1/rt/run/t" }, loadConfig),
    /must be set together/,
  );
  assert.throws(() => withEnv({ COMMANDAGI_TOKEN: "tok" }, loadConfig), /must be set together/);
});

test("no binding env leaves `connect` absent — the ordinary register path is untouched", () => {
  assert.equal(withEnv({}, loadConfig).connect, undefined);
});

test("host.json holds the account key, so it is written owner-only (0600) every time, the key kept as a plain field", async () => {
  await withEnv({}, async () => {
    // A file someone made readable by others is narrowed on the next save.
    writeFileSync(configPath(), "{}", { mode: 0o644 });
    await saveConfig({ apiKey: "cagi_test_key_123456" });
    // Mode bits are not the permission model on Windows (a file reports 0666 whatever chmod asked for): the ACL test below.
    if (process.platform !== "win32") assert.equal(statSync(configPath()).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(configPath(), "utf8")).apiKey, "cagi_test_key_123456");
    assert.equal(loadConfig().apiKey, "cagi_test_key_123456", "a copied folder carries the sign-in");
  });
});

test("on Windows host.json's ACL has one entry, the signed-in user, no inherited ones", { skip: process.platform !== "win32" }, async () => {
  await withEnv({}, async () => {
    await saveConfig({ apiKey: "cagi_test_key_123456" });
    const acl = execFileSync("icacls", [configPath()], { encoding: "utf8" });
    const entries = acl.split(/\r?\n/).filter((l) => /:\(/.test(l));
    assert.equal(entries.length, 1, acl);
    assert.match(entries[0]!, new RegExp(`${process.env.USERNAME}:\\(F\\)`, "i"));
    assert.doesNotMatch(acl, /Everyone|BUILTIN\\Users|Authenticated Users/i);
  });
});

test("saving changes only the keys it names, on host.json as it is now: another writer's keys survive (the versioned writer)", async () => {
  await withEnv({ COMMANDAGI_API_KEY: "cagi_env_key_not_written" }, async () => {
    writeFileSync(configPath(), JSON.stringify({ hostId: "h-1", network: { relay: true } }), { mode: 0o600 });
    const before = loadConfig();
    // Between this process's read and its save, the account (another writer) signs in.
    writeFileSync(configPath(), JSON.stringify({ hostId: "h-1", network: { relay: true }, apiKey: "cagi_signed_in_key" }), { mode: 0o600 });
    await saveConfig({ available: !before.available, embodimentName: "bench" });
    const onDisk = JSON.parse(readFileSync(configPath(), "utf8"));
    assert.equal(onDisk.apiKey, "cagi_signed_in_key", "the sign-in is kept, not overwritten with what was read");
    assert.deepEqual(onDisk.network, { relay: true });
    assert.equal(onDisk.embodimentName, "bench");
    assert.equal(onDisk.baseUrl, undefined, "defaults and environment overrides are never written back");
  });
});
