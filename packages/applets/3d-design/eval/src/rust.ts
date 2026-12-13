// RUST IN THE 3D SERVICE (docs/code-sandbox.md § Rust in the 3D service). `/code/run` compiles a `.rs` file with the
// local host's own compile (local-host/rust.mjs, through runCodeHeadless) and runs its module in the local host's code
// child, with no imports. What this file adds is the service's setting of that compile:
//   - cargo starts through rust/launch.py: `nobody` when the service is root, Landlock (the toolchain and the scratch
//     folder only), seccomp (no socket, no kill, no ptrace …). A machine where that cannot be installed compiles nothing.
//   - the scratch folder starts as the image's seed (rust-seed/, the SDK crate built when the image was made), so a
//     compile builds only the file.
//   - its bounds fit beside the 3D kernel on a host of 8 GB.
// The platform's 3D service runs in Cloudflare's containers, which have no Landlock (measured 2026-11-13: "Landlock ABI
// 3 or newer is required"). There a compile runs in a container of its own (THREED_SANDBOX=instance: the engineering
// worker's ThreeDSandbox, one call, no network, destroyed after its answer), and the launcher's `--instance` leaves out
// Landlock only; a shared container refuses the compile (503).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LAUNCH = fileURLToPath(new URL("../rust/launch.py", import.meta.url));
/** This process runs in a container that holds one call (the engineering worker's ThreeDSandbox): the container is the files' boundary. */
export const INSTANCE_SANDBOX = process.env.THREED_SANDBOX === "instance";
const LAUNCHER = ["/usr/bin/python3", "-I", LAUNCH, ...(INSTANCE_SANDBOX ? ["--instance"] : [])];
/** The scratch folder the image ships built (scripts/rust-seed.mjs writes it while the image is made). */
export const RUST_SEED = fileURLToPath(new URL("../rust-seed/", import.meta.url));
/** The SDK crate, vendored by scripts/prepare.mjs (a checkout's own sdk/rust otherwise, rust.mjs's default). */
export const RUST_SDK = fileURLToPath(new URL("../vendor/sdk/rust/", import.meta.url));

/** The compile's bounds here: the 3D kernel shares the host's memory. */
export const RUST_BOUNDS = { compileTimeoutMs: 60_000, memoryMb: 2048 } as const;

/** The options `/code/run` gives the local host's compile (runCodeHeadless's `rust`). */
export function rustOptions() {
  return {
    ...RUST_BOUNDS,
    launcher: LAUNCHER,
    cache: process.env.COMMANDAGI_RUST_CACHE || join(tmpdir(), "commandagi-rust"),
    ...(existsSync(join(RUST_SEED, "Cargo.toml")) ? { seed: RUST_SEED } : {}),
    ...(existsSync(join(RUST_SDK, "Cargo.toml")) ? { sdk: RUST_SDK } : {}),
  };
}

/** What the probe tries from inside the sandbox; each is true when it was refused. */
const PROBE = `
import json, os, socket, sys
checks = {}
def attempt(label, action):
    try:
        action(); checks[label] = False
    except (PermissionError, OSError) as e:
        checks[label] = isinstance(e, PermissionError) or getattr(e, 'errno', 0) in (1, 13)
attempt('network', lambda: socket.socket(socket.AF_INET, socket.SOCK_STREAM))
attempt('proc', lambda: open('/proc/1/environ', 'rb').read())
attempt('outside', lambda: open(sys.argv[1]).read())
attempt('signal', lambda: os.kill(os.getppid(), 0))
with open(os.path.join(sys.argv[2], 'written'), 'w') as f: f.write('ok')
checks['scratch'] = True
print(json.dumps(checks))
`;

export type RustSandbox = { available: true } | { available: false; reason: string };
let probed: Promise<RustSandbox> | undefined;

/**
 * Whether the launcher's sandbox holds on this machine, checked once by running a probe through the same launcher:
 * a socket, /proc, a file outside the scratch folder and a signal to this service must each be refused, and the
 * scratch folder written. A failed check never enables a weaker compile.
 */
export function rustSandbox(): Promise<RustSandbox> {
  return (probed ??= (async (): Promise<RustSandbox> => {
    const dir = await mkdtemp(join(tmpdir(), "commandagi-rust-probe-"));
    const scratch = join(dir, "scratch");
    try {
      const outside = join(dir, "outside.sentinel");
      await writeFile(outside, "outside the scratch folder");
      await mkdir(scratch);
      // As root the launcher becomes `nobody`, which must pass through this folder to reach its own.
      await chmod(dir, 0o711);
      const { code, text } = await new Promise<{ code: number | null; text: string }>((resolve) => {
        const child = spawn(LAUNCHER[0]!, [...LAUNCHER.slice(1), scratch, "python3", "-I", "-c", PROBE, outside, scratch], {
          env: { PATH: "/usr/bin:/bin" },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let text = "";
        child.stdout.on("data", (b) => (text += b));
        child.stderr.on("data", (b) => (text += b));
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        child.on("error", (e) => resolve({ code: null, text: e.message }));
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code, text });
        });
      }).catch((e) => ({ code: null, text: String(e) }));
      if (code !== 0) return { available: false, reason: text.split("\n").find((l) => l.startsWith("RUST_SANDBOX_UNAVAILABLE")) ?? `the probe exited ${code}` };
      const checks = JSON.parse(text.trim().split("\n").pop() ?? "{}") as Record<string, boolean>;
      // In a container of its own no other request's file is there to read, and Landlock (which refuses `outside`) is not asked.
      const open = ["network", "proc", ...(INSTANCE_SANDBOX ? [] : ["outside"]), "signal", "scratch"].filter((k) => checks[k] !== true);
      return open.length ? { available: false, reason: `the sandbox let through: ${open.join(", ")}` } : { available: true };
    } catch (e) {
      return { available: false, reason: (e as Error).message };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })());
}
