import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

test("the real Blender process and its later threads cannot read adjacent requests, /proc, network or execute", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blender-boundary-"));
  try {
    const runtime = join(dir, "trusted");
    await cp(new URL("../blender/", import.meta.url), runtime, { recursive: true });
    const secret = join(dir, "outside");
    await writeFile(secret, "PRIVATE_SENTINEL");
    const request = await mkdtemp(join(dir, "request-"));
    await writeFile(
      join(runtime, "decode.py"),
      `
import os, sys, socket, json, threading, ctypes
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from sandbox import lock_execution
lock_execution()
checks = {}
def queued_signal():
 libc = ctypes.CDLL(None,use_errno=True)
 if libc.sigqueue(os.getppid(),0,ctypes.c_int(0)) != 0:
  code=ctypes.get_errno();raise OSError(code,os.strerror(code))
def probe():
 for label, action in [
  ('outside', lambda: open(${JSON.stringify(secret)}).read()),
  ('proc', lambda: open('/proc/self/environ').read()),
  ('network', lambda: socket.socket()),
  ('exec', lambda: os.execv('/usr/bin/blender', ['blender', '--version'])),
  ('fork', lambda: os.fork()),
  ('signal', lambda: os.kill(os.getppid(), 0)),
  ('queuedSignal', queued_signal),
 ]:
  try: action(); checks[label] = False
  except PermissionError: checks[label] = True
thread = threading.Thread(target=probe)
thread.start(); thread.join()
with open(${JSON.stringify(join(request, "result.json"))}, 'w') as f: json.dump(checks, f)
`,
    );
    const out = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
      const child = spawn("/usr/bin/python3", [join(runtime, "launch.py"), request], {
        env: { PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let text = "";
      child.stdout.on("data", (b) => {
        text += b;
      });
      child.stderr.on("data", (b) => {
        text += b;
      });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 30_000);
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timeout);
        resolve({ code, text });
      });
    });
    assert.equal(out.code, 0, out.text);
    assert.deepEqual(JSON.parse(await readFile(join(request, "result.json"), "utf8")), {
      outside: true,
      proc: true,
      network: true,
      exec: true,
      fork: true,
      signal: true,
      queuedSignal: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the production capability probe verifies the real inherited sandbox before accepting imports", async () => {
  const { blenderCapability } = await import("../src/blender");
  assert.deepEqual(await blenderCapability(), { available: true, version: "4.0.2" });
});
