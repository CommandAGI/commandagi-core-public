/**
 * NativeSensorBridge — a clean, typed seam fronting platform-native sensor producers.
 *
 * The host needs sensor data (audio clips, depth/lidar point clouds, force/tactile readings) from
 * heterogeneous sources: shelling out to ubiquitous CLIs (ffmpeg/sox/arecord), reading a configured
 * file/FIFO/command, or — for *real* desktop sensors — talking to a small native helper process that
 * wraps a vendor SDK (librealsense, Azure Kinect k4a, a serial/HID force embodiment). Rather than each
 * adapter spawning its own subprocess ad hoc, every backend implements the same {@link SensorBackend}
 * interface and the adapters compose backends behind capability detection.
 *
 * ──────────────────────────────────────────────────────────────────────────────────────────────────
 * Native-helper transport: line-delimited JSON over stdio (the "JSON-over-stdio" protocol)
 * ──────────────────────────────────────────────────────────────────────────────────────────────────
 * The default native transport is a long-lived child process spawned from the path in
 * `COMMANDAGI_NATIVE_SENSOR_HELPER` (an executable, or `interpreter script…` argv). The host and the
 * helper exchange newline-delimited JSON objects ("NDJSON"): exactly one JSON object per line on each
 * side's stdin/stdout. stderr is for human logs only and is ignored by the protocol.
 *
 *   Host → helper request (one line):
 *     { "id": <number>, "op": "probe" | "pull", "sensor": "audio" | "lidar" | "force" }
 *
 *   Helper → host reply (one line, echoing the request `id`):
 *     { "id": <number>, "ok": true,  "sample"?: <Sample|null> }      // success
 *     { "id": <number>, "ok": false, "error"?: <string> }           // failure (host treats as null)
 *
 *   `op: "probe"` asks whether `sensor` is currently capturable on this machine (a camera is plugged
 *   in, the SDK loaded, a embodiment node exists). Reply `{ ok: true }` ⇒ available; anything else ⇒ not.
 *   `op: "pull"`  asks for the next sample for `sensor`. Reply carries `sample` (or `null` if nothing
 *   is ready this tick). The host never blocks the capture loop: every request has a timeout and a
 *   crashed/slow helper yields `null`, never throws.
 *
 *   Sample shapes (must match @commandagi/host-core):
 *     audio: { "base64": <string>, "mime": <string>, "format"?: <string> }
 *     lidar: { "base64"?: <string>, "url"?: <string>, "format": <string>, "mime"?: <string> }
 *            (use the `cagipcd1` binary format, base64-encoded, for inline depth frames)
 *     force: { "readings": [ { "id": <string>, "pos"?: [x,y,z], "f"?: [x,y,z], "n"?: <number>,
 *                             "unit"?: <string> } ], "t"?: <number>, "frame"?: <string> }
 *
 * Lifecycle: the helper is spawned lazily on first use and shared across sensors. If it crashes or
 * its stdio closes, the bridge tears it down and respawns on the next call (with a short backoff so a
 * crash-looping helper can't spin). In-flight requests are rejected (→ null) on crash. `dispose()`
 * kills the helper. A reference helper skeleton lives next to this file in `helper-reference.py`.
 *
 * This module uses only `node:` builtins (no native deps) so it compiles and tests anywhere.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface, type Interface } from "node:readline";

export type SensorKind = "audio" | "lidar" | "force";

/** A backend op result: the raw sample object (shape depends on sensor), or null for "nothing". */
export type BackendSample = Record<string, unknown> | null;

/**
 * A pluggable sensor producer. Audio (CLI), depth (helper/file/command) and force (helper/file/
 * command) all implement this, so the adapters stay symmetric and the native helper is just one more
 * backend. Implementations must never throw out of `probe`/`pull`; they resolve false/null instead.
 */
export interface SensorBackend {
  /** Whether this backend can currently produce a sample (embodiment present, SDK up, file exists, …). */
  probe(sensor: SensorKind): Promise<boolean>;
  /** Pull the next raw sample object for `sensor`, or null when none is ready. Never throws. */
  pull(sensor: SensorKind): Promise<BackendSample>;
  /** Release any handles (kill the helper, close fds). Idempotent. */
  dispose?(): Promise<void> | void;
  /** Human-readable description for diagnostics/logging. */
  readonly describe: string;
}

/** Parse a helper spec (`"/usr/bin/cagi-helper"` or `"python3 helper.py --depth"`) into argv. */
export function parseHelperSpec(spec: string | undefined): string[] | null {
  if (!spec) return null;
  const argv = spec.split(/\s+/).filter(Boolean);
  return argv.length > 0 ? argv : null;
}

interface Pending {
  resolve: (v: { ok: boolean; sample?: BackendSample }) => void;
  timer: NodeJS.Timeout;
}

export interface NativeBridgeOptions {
  /** Helper argv (executable + args). When absent the bridge is permanently unavailable. */
  helper?: string[];
  /** Per-request timeout in ms (probe + pull). Default 4000. */
  requestTimeoutMs?: number;
  /** Minimum gap between respawns after a crash, ms. Default 1000. */
  respawnBackoffMs?: number;
  /** Injectable spawn (tests). Defaults to node:child_process spawn. */
  spawnImpl?: typeof spawn;
}

/**
 * NativeSensorBridge — owns the optional native helper subprocess and speaks the JSON-over-stdio
 * protocol. It is the *transport*; {@link NativeSensorBackend} adapts it to the {@link SensorBackend}
 * interface for a single sensor kind. Spawns lazily, restarts on crash, never throws into the loop.
 */
export class NativeSensorBridge {
  private readonly helper: string[] | null;
  private readonly requestTimeoutMs: number;
  private readonly respawnBackoffMs: number;
  private readonly spawnImpl: typeof spawn;

  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: Interface | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private lastSpawnAt = 0;
  private disposed = false;

  constructor(opts: NativeBridgeOptions = {}) {
    this.helper = opts.helper ?? parseHelperSpec(process.env.COMMANDAGI_NATIVE_SENSOR_HELPER);
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 4000;
    this.respawnBackoffMs = opts.respawnBackoffMs ?? 1000;
    this.spawnImpl = opts.spawnImpl ?? spawn;
  }

  /** Whether a helper is even configured. (Liveness is decided per-request via `probe`.) */
  get configured(): boolean {
    return this.helper !== null;
  }

  get describe(): string {
    return this.helper ? `helper:${this.helper[0]}` : "helper:none";
  }

  /** Ask the helper whether `sensor` is currently capturable. Falsy on any error / no helper. */
  async probe(sensor: SensorKind): Promise<boolean> {
    if (!this.helper) return false;
    const r = await this.request("probe", sensor);
    return r.ok === true;
  }

  /** Pull the next sample for `sensor`, or null. Never throws. */
  async pull(sensor: SensorKind): Promise<BackendSample> {
    if (!this.helper) return null;
    const r = await this.request("pull", sensor);
    if (!r.ok) return null;
    return r.sample ?? null;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.teardown(new Error("disposed"));
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private request(
    op: "probe" | "pull",
    sensor: SensorKind,
  ): Promise<{ ok: boolean; sample?: BackendSample }> {
    if (this.disposed || !this.helper) return Promise.resolve({ ok: false });
    let proc: ChildProcessWithoutNullStreams | null;
    try {
      proc = this.ensureChild();
    } catch {
      return Promise.resolve({ ok: false });
    }
    if (!proc) return Promise.resolve({ ok: false });

    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false });
      }, this.requestTimeoutMs);
      // Don't let a pending request timer keep the process alive.
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, timer });
      try {
        proc!.stdin.write(`${JSON.stringify({ id, op, sensor })}\n`);
      } catch {
        // write failed — child is gone; tear down and fail this request.
        if (this.pending.delete(id)) {
          clearTimeout(timer);
          resolve({ ok: false });
        }
        this.teardown(new Error("write failed"));
      }
    });
  }

  /** Spawn the helper if needed (honoring backoff), wiring up line parsing + crash teardown. */
  private ensureChild(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child;
    if (this.disposed || !this.helper) return null;
    const now = Date.now();
    if (now - this.lastSpawnAt < this.respawnBackoffMs) return null; // backing off after a crash
    this.lastSpawnAt = now;

    const [bin, ...args] = this.helper;
    const child = this.spawnImpl(bin!, args, {
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.child = child;

    const rl = createInterface({ input: child.stdout });
    this.rl = rl;
    rl.on("line", (line) => this.onLine(line));

    child.on("error", () => this.teardown(new Error("helper error")));
    child.on("exit", () => this.teardown(new Error("helper exited")));
    // Drain stderr so a chatty helper can't fill its pipe buffer and stall.
    child.stderr.on("data", () => {
      /* helper logs — intentionally ignored by the protocol */
    });
    return child;
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: { id?: number; ok?: boolean; sample?: BackendSample; error?: string };
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return; // ignore malformed lines (could be stray helper output)
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve({ ok: msg.ok === true, sample: msg.sample ?? null });
  }

  /** Kill the helper and reject all in-flight requests (→ ok:false). Safe to call repeatedly. */
  private teardown(_reason: Error): void {
    const child = this.child;
    this.child = null;
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        /* noop */
      }
      this.rl = null;
    }
    if (child) {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
    const pend = this.pending;
    this.pending = new Map();
    for (const { resolve, timer } of pend.values()) {
      clearTimeout(timer);
      resolve({ ok: false });
    }
  }
}

/**
 * Adapts a {@link NativeSensorBridge} to the {@link SensorBackend} interface for one sensor kind, so
 * a depth/force/audio adapter can treat "native helper" identically to a CLI/file/command backend.
 */
export class NativeSensorBackend implements SensorBackend {
  constructor(
    private readonly bridge: NativeSensorBridge,
    private readonly sensor: SensorKind,
  ) {}

  get describe(): string {
    return `${this.bridge.describe}#${this.sensor}`;
  }

  /**
   * Configured-and-live: a helper is configured AND it answers `probe` truthy for this sensor. The
   * `sensor` arg is accepted to satisfy {@link SensorBackend} but ignored — the kind is bound at
   * construction so each adapter owns one backend per sensor.
   */
  probe(_sensor?: SensorKind): Promise<boolean> {
    if (!this.bridge.configured) return Promise.resolve(false);
    return this.bridge.probe(this.sensor);
  }

  pull(_sensor?: SensorKind): Promise<BackendSample> {
    return this.bridge.pull(this.sensor);
  }

  dispose(): Promise<void> | void {
    return this.bridge.dispose();
  }
}
