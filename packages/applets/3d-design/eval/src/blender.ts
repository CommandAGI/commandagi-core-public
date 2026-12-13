import { readBlenderResult } from "./blender-result.js";
import { INSTANCE_SANDBOX } from "./rust.js";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLENDER_IMPORT_MAX_BYTES,
  BLENDER_IMPORT_MAX_RESULT_BYTES,
  importBlenderScene,
  type BlenderImportResult,
} from "@commandagi/app-3d-design/io/blender";

let importing = false;

/**
 * How long one Blender launch may take on the wall clock. The sandbox bounds Blender's WORK in CPU time
 * (`sandbox.py`: RLIMIT_CPU 30 s), so this cap only catches a process that never finishes; it is a multiple of that
 * budget because a loaded machine stretches wall time (2026-10-26: a 5 s decode took 44 s at a load of 200, and a
 * cap of 40 s then refused a picture that alone draws in 10 s, browser_drive_previews).
 */
const WALL_MS = 120_000;

/** Fixed trusted launcher, empty environment and no inherited descriptors beyond stdout/stderr.
 * Cleanup waits for the actual owned process exit, including timeout/output refusal. */
export async function importBlend(bytes: Uint8Array, name: string): Promise<BlenderImportResult> {
  if (!bytes.byteLength || bytes.byteLength > BLENDER_IMPORT_MAX_BYTES)
    throw new BlenderImportRefused("Blender input exceeds the 3 MiB import limit");
  if (importing) throw new BlenderNotReady("Blender importer is busy; retry shortly");
  importing = true;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "commandagi-blend-"));
    await writeFile(join(directory, "input.blend"), bytes, { mode: 0o600, flag: "wx" });
    await blenderEdges.launch(directory, "decode");
    const result = await readBlenderResult(
      join(directory, "output.json"),
      BLENDER_IMPORT_MAX_RESULT_BYTES,
    );
    try {
      return importBlenderScene(result, name);
    } catch (error) {
      throw new BlenderImportRefused(
        error instanceof Error ? error.message : "Decoded Blender geometry was refused",
      );
    }
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true });
    } finally {
      importing = false;
    }
  }
}

export class BlenderImportRefused extends Error {}

export class BlenderSandboxUnavailable extends Error {
  constructor(message = "Blender import requires a supported, verified sandbox runtime") {
    super(message);
  }
}

/**
 * The import could not run NOW: another import holds the sandbox, the machine had no process to start, or Blender did
 * not finish in WALL_MS. The next ask may work, so this is not the machine's verdict (`blenderCapability` probes again).
 * It is a `BlenderSandboxUnavailable` for the route, which answers 503 for both: "come back", never "this file is bad".
 */
export class BlenderNotReady extends BlenderSandboxUnavailable {}

/** The Blender launch, swappable by the tests (a launch that never finishes is a fault no test can wait for). */
export const blenderEdges = { launch: launchBlender };

async function launchBlender(directory: string, mode: "decode" | "probe"): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "/usr/bin/python3",
      [fileURLToPath(new URL("../blender/launch.py", import.meta.url)), directory, mode, ...(INSTANCE_SANDBOX ? ["--instance"] : [])],
      {
        env: { PATH: "/usr/bin:/bin" },
        cwd: directory,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "",
      size = 0,
      refused: Error | undefined;
    const stop = (error: Error) => {
      refused ??= error;
      child.kill("SIGKILL");
    };
    const timeout = setTimeout(() => stop(new BlenderNotReady("Blender import did not finish")), WALL_MS);
    const collect = (data: Buffer) => {
      size += data.length;
      if (size > 64 * 1024) stop(new BlenderNotReady("Blender wrote too much while it ran"));
      else output += data.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", () => {
      clearTimeout(timeout);
      // No process to start (a loaded machine out of memory or processes) says nothing about the sandbox.
      reject(new BlenderNotReady("Blender could not start"));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (refused) return reject(refused);
      if (code !== 0) {
        if (output.includes("BLENDER_SANDBOX_UNAVAILABLE"))
          return reject(new BlenderSandboxUnavailable());
        // Only the fixed decoder's bounded semantic refusal reaches a user, never native logs.
        const detail = output
          .split("\n")
          .find((line) => line.startsWith("BLENDER_IMPORT_REFUSED "))
          ?.slice("BLENDER_IMPORT_REFUSED ".length, 422);
        return reject(
          detail
            ? new BlenderImportRefused(detail.replaceAll(directory, "[import]"))
            : new Error("Blender import could not run"),
        );
      }
      resolve();
    });
  });
}

/** A probe's answer: the machine's verdict (available, or refused for good), or only what it found now. */
type Probe = { available: true; version: string } | { available: false; lasting: boolean };

let available: { available: true; version: string } | null = null;
let refused: { available: false } | null = null;
let probing: Promise<{ available: boolean; version?: string }> | null = null;

/**
 * Authenticated health consumer runs the same fixed launcher as import, with generated sentinel only.
 * A failed check never enables import or a weaker execution path. No runtime paths/logs are returned.
 *
 * What is cached is the machine's verdict: a pass, or the sandbox's own refusal (no Landlock ABI, no libseccomp, a
 * check that failed). A probe that did NOT finish — the launch timed out on a loaded machine, or no process could
 * start — is not a verdict: caching it refused every import of the process's life, and one loaded minute cost the
 * whole service its Blender (2026-10-26, browser_drive_previews). The next ask probes again.
 */
export function blenderCapability(): Promise<{ available: boolean; version?: string }> {
  if (available) return Promise.resolve(available);
  if (refused) return Promise.resolve(refused);
  probing ??= probe()
    .then((found) => {
      if (found.available) available = found;
      else if (found.lasting) refused = { available: false };
      return found.available ? found : { available: false };
    })
    .finally(() => void (probing = null));
  return probing;
}

async function probe(): Promise<Probe> {
  const directory = await mkdtemp(join(tmpdir(), "commandagi-blender-probe-"));
  try {
    await writeFile(directory + ".sentinel", "sandbox capability sentinel", {
      mode: 0o600,
      flag: "wx",
    });
    await blenderEdges.launch(directory, "probe");
    const result = (await readBlenderResult(join(directory, "output.json"), 2048)) as Record<
      string,
      any
    >;
    // In a container of its own (INSTANCE_SANDBOX) no other request's file is there, and Landlock, which refuses
    // `outside` and `proc`, is not asked; every syscall check stays.
    const names = [
      ...(INSTANCE_SANDBOX ? [] : ["outside", "proc"]),
      "network",
      "exec",
      "fork",
      "signal",
      "queuedSignal",
      "processLimits",
    ];
    if (
      result.schema !== "commandagi.blender-sandbox.v1" ||
      typeof result.version !== "string" ||
      !/^4\.0\.[0-9]+$/.test(result.version) ||
      !result.checks ||
      names.some((name) => result.checks[name] !== true)
    )
      return { available: false, lasting: true };
    return { available: true, version: result.version };
  } catch (e) {
    // A refusal of the sandbox itself is the machine's answer; anything else (a timeout, no process, no folder) is not.
    return { available: false, lasting: e instanceof BlenderSandboxUnavailable && !(e instanceof BlenderNotReady) };
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(directory + ".sentinel", { force: true });
  }
}
