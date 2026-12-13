/**
 * DesktopComputer — the capability surface a registered desktop gives the platform's agent loop (the DO pushes
 * `control` messages HostClient executes here, plus the filesystem / shell / window tools).
 *
 * Its screen and input are NOT implemented here: they are the local host's one computer driver
 * (packages/runtime/local-host/drivers/computer.mjs), handed in as a {@link ComputerLink} by the local host that embeds
 * this package (packages/runtime/local-host/computer-host.mjs platformLink, docs/computer-use.md). The link owns the
 * coordinate rule, the arming gate, pacing, recording and "what changed"; this class only encodes the link's PNG frames
 * as JPEG for the wire. Without a link there is no screen and no input here, and saying so is the answer.
 * Everything else (fs*, exec, windows) matches computer.py's semantics so model behaviour transfers between cloud VMs
 * and personal desktops.
 */
import { exec as cpExec, spawn as cpSpawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import {
  type InputAdapter,
  type CapturedFrame,
  type ControlAction,
  type ControlSpec,
  type FileProvider,
  type ProcessProvider,
  type ShellProvider,
  type WindowInfo,
  type WindowProvider,
  type CaptureAdapter,
} from "@commandagi/host-core";
import sharp from "sharp";

// `get-windows` is ESM-only (v9+). The desktop main process is bundled to CommonJS by esbuild, so a
// static `import`/`require` of it throws `ERR_REQUIRE_ESM` at startup. Load it via a cached dynamic
// `import()` — esbuild keeps dynamic imports of external modules as real ESM, which CJS can await.
type OpenWindows = (typeof import("get-windows"))["openWindows"];
let _openWindows: OpenWindows | undefined;
async function openWindows(
  ...args: Parameters<OpenWindows>
): Promise<Awaited<ReturnType<OpenWindows>>> {
  _openWindows ??= (await import("get-windows")).openWindows;
  return _openWindows(...args);
}
import { captureWindowNative, detectWindowCaptureMethods } from "./window-capture.js";

const execAsync = promisify(cpExec);

// Match computer.py's caps/timeouts exactly so the agent sees identical truncation behaviour.
const FS_MAX_BYTES = 100_000; // fsRead cap
const EXEC_MAX_BYTES = 8_000; // exec output cap
const EXEC_TIMEOUT_MS = 60_000; // exec wall-clock timeout
/** Target width + JPEG quality for the cheap `low` preview that feed tiles render. */
const LOW_WIDTH = 360;
const LOW_QUALITY = 45;

/**
 * This computer as the local host lends it (packages/runtime/local-host/computer-host.mjs platformLink): its declared
 * controls, one action ({ type: verb, ...payload } → what changed), a frame, the overlay and the safing stop.
 */
export interface ComputerLink {
  controls(): ControlSpec[];
  execute(action: ControlAction): Promise<unknown>;
  capture(): Promise<{ png: string; width: number; height: number; id: string }>;
  overlay(program: Record<string, unknown>): Promise<unknown>;
  stop(): Promise<unknown>;
  close?(): Promise<void>;
}

export interface DesktopComputerOptions {
  /** JPEG quality for frames on the wire (screenshot / captureWindow). */
  quality?: number;
  /** The local host's computer: screen and input. Absent → this desktop has neither here. */
  link?: ComputerLink;
  /**
   * Root for *relative* fs paths and the exec cwd. Defaults to the real home dir (parity with
   * computer.py's `~`); tests pass a temp dir so they never touch the user's home.
   */
  home?: string;
}

const NO_LINK = "this computer's screen and input are the local host's computer driver, and no local host lent it to this link";

export class DesktopComputer
  implements
    CaptureAdapter,
    InputAdapter,
    WindowProvider,
    FileProvider,
    ShellProvider,
    ProcessProvider
{
  private readonly quality: number;
  private readonly home: string;
  private readonly link?: ComputerLink;

  constructor(opts: DesktopComputerOptions = {}) {
    this.quality = opts.quality ?? 60;
    this.home = opts.home ?? homedir();
    this.link = opts.link;
    // Detect (and log) the native window-capture ladder once at startup — pure env/PATH
    // inspection, no spawns, cached per process; safe on headless CI.
    detectWindowCaptureMethods();
  }

  /** The link's controls, read when the host announces (bounded by the latest frame). None without a link. */
  get controls(): readonly ControlSpec[] {
    return this.link?.controls() ?? [];
  }

  available(): boolean {
    return !!this.link;
  }

  // ── Capture + input (the local host's computer driver) ─────────────────────────────────────

  /** A frame of this computer, as JPEG for the wire, plus the small `low` preview from the same pixels. */
  async screenshot(scale = 1): Promise<CapturedFrame> {
    if (!this.link) throw new Error(NO_LINK);
    const frame = await this.link.capture();
    const img = sharp(Buffer.from(frame.png, "base64"), { failOn: "none" });
    const width = Math.max(1, Math.round(frame.width * Math.min(1, Math.max(0.05, scale))));
    const [out, low] = await Promise.all([
      img.clone().resize({ width, withoutEnlargement: true }).jpeg({ quality: this.quality }).toBuffer({ resolveWithObject: true }),
      img.clone().resize({ width: Math.min(LOW_WIDTH, width), withoutEnlargement: true }).jpeg({ quality: LOW_QUALITY }).toBuffer(),
    ]);
    return {
      base64: out.data.toString("base64"),
      mime: "image/jpeg",
      width: out.info.width,
      height: out.info.height,
      low: { base64: low.toString("base64"), mime: "image/jpeg" },
    };
  }

  /** One control action through the local host's computer driver; answers what it changed. */
  async execute(action: ControlAction): Promise<unknown> {
    if (!this.link) throw new Error(NO_LINK);
    return this.link.execute(action);
  }

  // ── Filesystem (rooted at home for relative paths, parity with computer.py) ──────────────────

  /** Resolve a path; relative paths are rooted at the configured home dir. */
  private safePath(path: string): string {
    return isAbsolute(path) ? path : join(this.home, path);
  }

  async fsRead(path: string): Promise<string> {
    const p = this.safePath(path);
    // Read one byte past the cap so we can tell whether truncation actually happened.
    const buf = await readFile(p);
    const text = buf.toString("utf8");
    if (text.length > FS_MAX_BYTES) return text.slice(0, FS_MAX_BYTES) + "\n…(truncated)";
    return text;
  }

  async fsWrite(path: string, text: string): Promise<string> {
    const p = this.safePath(path);
    const dir = p.replace(/[\\/][^\\/]*$/, "") || ".";
    await mkdir(dir, { recursive: true });
    await writeFile(p, text, "utf8");
    // Match computer.py's status string (byte count of the written text).
    return `wrote ${Buffer.byteLength(text, "utf8")} bytes to ${p}`;
  }

  async fsList(path = "."): Promise<string> {
    const p = this.safePath(path);
    const names = (await readdir(p)).sort();
    const lines: string[] = [];
    for (const name of names) {
      let isDir = false;
      try {
        isDir = (await stat(join(p, name))).isDirectory();
      } catch {
        // Broken symlink / race — treat as a file (computer.py's os.path.isdir would also be false).
      }
      lines.push(`${isDir ? "d" : "-"} ${name}`);
    }
    return lines.join("\n") || "(empty)";
  }

  // ── Shell ───────────────────────────────────────────────────────────────────────────────────

  /** Run a shell command in the home dir; combined stdout+stderr, capped, `[exit N]`-prefixed. */
  async exec(command: string, opts: { env?: Record<string, string> } = {}): Promise<string> {
    let stdout = "";
    let stderr = "";
    let code = 0;
    try {
      const r = await execAsync(command, {
        cwd: this.home,
        // MERGED over the host environment, never replacing it — the caller's drive cascade adds the
        // user's own keys; PATH/HOME/etc. must survive or the command can't run at all.
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        timeout: EXEC_TIMEOUT_MS,
        // Generous buffer; we cap the *returned* string ourselves below.
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
      });
      stdout = r.stdout;
      stderr = r.stderr;
    } catch (e) {
      // execAsync rejects on non-zero exit / timeout but still carries the captured output + code.
      const err = e as { stdout?: string; stderr?: string; code?: number; killed?: boolean };
      stdout = err.stdout ?? "";
      stderr = err.stderr ?? "";
      // A killed (timed-out) process has no numeric exit code; report 124 like `timeout(1)`.
      code = typeof err.code === "number" ? err.code : err.killed ? 124 : 1;
    }
    let out = (stdout || "") + (stderr || "");
    if (out.length > EXEC_MAX_BYTES) out = out.slice(0, EXEC_MAX_BYTES) + "\n…(truncated)";
    return `[exit ${code}]\n${out}`.trim();
  }

  // ── Process (shell-free) ────────────────────────────────────────────────────────────────────

  /**
   * Spawn one program from an argv vector, no shell — `child_process.spawn` with `shell: false`, so
   * argv elements and the `stdin` blob are passed through verbatim and nothing is ever parsed as shell
   * grammar. This is how code runs (`python3 -u -` + the source on stdin): the interpreter is the only
   * dependency, which is the irreducible one.
   */
  async spawn(
    argv: string[],
    opts: { stdin?: string; cwd?: string; timeoutSec?: number; env?: Record<string, string> } = {},
  ): Promise<{ output: string; exitCode: number }> {
    if (!argv.length) throw new Error("spawn needs a non-empty argv");
    const [cmd = "", ...args] = argv; // `cmd` is non-empty — the guard above rules out an empty argv.
    const timeout = opts.timeoutSec ? opts.timeoutSec * 1000 : EXEC_TIMEOUT_MS;
    return await new Promise((resolve, reject) => {
      // Annotated: `spawn`'s overloads are selected by the stdio literal, and an un-annotated call with
      // `shell: false` collapses their intersection to `never`.
      const child: ChildProcess = cpSpawn(cmd, args, {
        cwd: this.safePath(opts.cwd ?? "."),
        shell: false,
        // Same merge rule as `exec`: the caller's cascade layers over the host environment.
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
      });
      let out = "";
      let settled = false;
      const push = (chunk: Buffer) => {
        if (out.length <= EXEC_MAX_BYTES) out += chunk.toString("utf8");
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done(124, "\n[command timed out]");
      }, timeout);
      const done = (code: number, suffix = "") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        let text = out + suffix;
        if (text.length > EXEC_MAX_BYTES) text = text.slice(0, EXEC_MAX_BYTES) + "\n…(truncated)";
        resolve({ output: text.trim(), exitCode: code });
      };
      child.stdout?.on("data", push);
      child.stderr?.on("data", push);
      // A program that cannot be started at all (ENOENT) is a real failure, not an exit code — the
      // caller needs to tell "no python3 here" from "your code raised".
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code: number | null) => done(typeof code === "number" ? code : 1));
      if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
      else child.stdin?.end();
    });
  }

  // ── Window-scoped capture ─────────────────────────────────────────────────────────────────────

  /**
   * Cross-platform window enumeration via get-windows (macOS Accessibility, Windows EnumWindows,
   * Linux X11). We key windows by their numeric native id stringified.
   */
  async listWindows(): Promise<WindowInfo[]> {
    try {
      const wins = await openWindows();
      return wins.filter((w) => w.title).map((w) => ({ id: String(w.id), title: w.title }));
    } catch {
      // No window server / missing OS permission — degrade to "no windows" rather than crash.
      return [];
    }
  }

  async findWindow(match: string): Promise<WindowInfo | null> {
    const m = match.toLowerCase();
    for (const w of await this.listWindows()) {
      if (w.title.toLowerCase().includes(m)) return w;
    }
    return null;
  }

  /**
   * Capture a single window, scaled + JPEG-encoded, through the per-OS occlusion-free ladder (window-capture.ts):
   * screencapture -l on macOS, PrintWindow on Windows, grim/gnome-screenshot/portal on Wayland, import/xwd on X11.
   * Returns null when that fails (window closed, or no window capture on this platform): the stream loop then drops
   * the channel. There is no second path: a crop of a full-screen grab would be another screen capture.
   */
  async captureWindow(windowId: string, scale = 0.9): Promise<CapturedFrame | null> {
    let win: Awaited<ReturnType<OpenWindows>>[number] | undefined;
    let frontmost = false;
    try {
      const wins = await openWindows();
      const idx = wins.findIndex((w) => String(w.id) === windowId);
      win = idx >= 0 ? wins[idx] : undefined;
      frontmost = idx === 0; // openWindows() returns front-to-back
    } catch {
      return null;
    }
    const bounds =
      win && win.bounds && win.bounds.width > 0 && win.bounds.height > 0 ? win.bounds : undefined;
    if (!win || !bounds) return null;
    const native = await captureWindowNative({
      id: windowId,
      title: win.title,
      pid: win.owner?.processId,
      bounds,
      frontmost,
    });
    if (!native) return null;
    try {
      const img = sharp(native);
      const meta = await img.metadata();
      const targetW = Math.max(1, Math.round((meta.width ?? bounds.width) * scale));
      const out = await img
        .resize({ width: targetW, withoutEnlargement: true })
        .jpeg({ quality: this.quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      return {
        base64: out.data.toString("base64"),
        mime: "image/jpeg",
        width: out.info.width,
        height: out.info.height,
      };
    } catch {
      return null;
    }
  }

  dispose(): void {
    // Nothing native is held here: the local host owns the screen and input session.
  }
}
