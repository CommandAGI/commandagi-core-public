/**
 * File / command / pull backends — the "configured source" half of the {@link SensorBackend} family,
 * symmetric with the native-helper backend. These cover the non-native paths every sensor adapter
 * shares: a file/FIFO read once per pull, an argv that writes one blob to stdout per run, or a custom
 * async pull hook. They emit *raw bytes* (depth/lidar) or are specialized per sensor by the caller.
 *
 * Only `node:` builtins; nothing here throws into the capture loop (errors resolve to false/null).
 */
import { spawn } from "node:child_process";
import { existsSync, readFile } from "node:fs";

/** Read a file/FIFO once, resolving null on any error. */
export function readFileSafe(path: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    readFile(path, (err, data) => resolve(err ? null : data));
  });
}

/** Run an argv, collecting stdout. Resolves the bytes (or null on failure/empty). Hard-killed at `timeoutMs`. */
export function runCommand(argv: string[], timeoutMs = 5000): Promise<Buffer | null> {
  const [bin, ...args] = argv;
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolve(null);
      return;
    }
    const guard = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* gone */
      }
    }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => chunks.push(b));
    child.on("error", () => {
      clearTimeout(guard);
      resolve(null);
    });
    child.on("close", () => {
      clearTimeout(guard);
      const buf = Buffer.concat(chunks);
      resolve(buf.length > 0 ? buf : null);
    });
  });
}

/** Capability check for a file/command source: command ⇒ always; file ⇒ must exist. */
export function sourcePresent(file?: string, command?: string[]): boolean {
  if (command && command.length > 0) return true;
  if (file) return existsSync(file);
  return false;
}
