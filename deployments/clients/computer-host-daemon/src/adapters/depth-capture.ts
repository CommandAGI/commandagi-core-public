/**
 * Capability-gated {@link PointCloudSource} backed by a real desktop **depth camera** (Intel
 * RealSense / Azure Kinect) via the native-helper bridge — or, when no native helper is present, by a
 * configured file/FIFO/command emitting the `cagipcd1` binary point-cloud format.
 *
 * It is the host's one point-cloud source. On the {@link SensorBackend} seam, the native path
 * (librealsense/k4a wrapped by a helper process) and the configured path are symmetric. Backends are
 * tried in priority order; the first that `probe()`s truthy wins.
 *
 * Configuration (any one; absent ⇒ `available()` false ⇒ no depth channel announced):
 *   - native helper — `COMMANDAGI_NATIVE_SENSOR_HELPER` (a helper wrapping librealsense/k4a; see
 *     `src/native/helper-reference.py` for the contract). Probed with `{op:"probe",sensor:"lidar"}`.
 *   - `COMMANDAGI_DEPTH_FILE` / `file` — a path (regular file or FIFO) read once per `pull()`.
 *   - `COMMANDAGI_DEPTH_CMD`  / `command` — argv that writes one `cagipcd1` blob to stdout per run.
 *
 * The `cagipcd1` bytes are passed through opaquely (base64) with `format: "cagipcd1"`, so this works
 * for any producer — a real RealSense, a Kinect, or a sim FIFO.
 *
 * librealsense helper contract (depth → cagipcd1), summarized (full sketch in helper-reference.py):
 *   probe(lidar) ⇒ ok:true iff `rs.context().query_embodiments()` is non-empty.
 *   pull(lidar)  ⇒ grab depth frame, deproject to xyz (optionally fuse aligned color), pack as
 *                  b"CAGIPCD1" + uint32 count + count*3 float32 xyz + count*3 uint8 rgb, base64.
 */
import type { PointCloudSample, PointCloudSource } from "@commandagi/host-core";
import {
  NativeSensorBackend,
  NativeSensorBridge,
  type BackendSample,
  type SensorBackend,
} from "../native/bridge.js";
import { readFileSafe, runCommand, sourcePresent } from "../native/command-backend.js";

export interface DepthCaptureOptions {
  /** A file or FIFO emitting a `cagipcd1` blob (read once per pull). */
  file?: string;
  /** An argv that writes one `cagipcd1` blob to stdout per run. */
  command?: string[];
  /** Format string forwarded on the wire. Default "cagipcd1". */
  format?: string;
  /** Share an existing native bridge (so audio/depth/force reuse one helper process). */
  bridge?: NativeSensorBridge;
}

/** A file/command depth backend producing raw `cagipcd1` bytes. */
class DepthSourceBackend implements SensorBackend {
  constructor(
    private readonly file?: string,
    private readonly command?: string[],
  ) {}

  get describe(): string {
    if (this.command && this.command.length > 0) return `depth-cmd:${this.command[0]}`;
    if (this.file) return `depth-file:${this.file}`;
    return "depth-none";
  }

  probe(): Promise<boolean> {
    return Promise.resolve(sourcePresent(this.file, this.command));
  }

  async pull(): Promise<BackendSample> {
    let buf: Buffer | null = null;
    if (this.command && this.command.length > 0) buf = await runCommand(this.command);
    else if (this.file) buf = await readFileSafe(this.file);
    if (!buf || buf.length === 0) return null;
    return { base64: buf.toString("base64") };
  }
}

function fromEnv(opts: DepthCaptureOptions): DepthCaptureOptions {
  const out = { ...opts };
  if (!out.file && !out.command) {
    if (process.env.COMMANDAGI_DEPTH_FILE) out.file = process.env.COMMANDAGI_DEPTH_FILE;
    else if (process.env.COMMANDAGI_DEPTH_CMD)
      out.command = process.env.COMMANDAGI_DEPTH_CMD.split(/\s+/).filter(Boolean);
  }
  return out;
}

export class DesktopDepthSource implements PointCloudSource {
  private readonly format: string;
  private readonly backends: SensorBackend[];
  private readonly bridge?: NativeSensorBridge;
  private active: SensorBackend | null = null;

  constructor(opts: DepthCaptureOptions = {}) {
    const cfg = fromEnv(opts);
    this.format = cfg.format ?? "cagipcd1";
    // Priority: real native depth camera first, then a configured file/command.
    this.bridge = cfg.bridge ?? new NativeSensorBridge();
    this.backends = [
      new NativeSensorBackend(this.bridge, "lidar"),
      new DepthSourceBackend(cfg.file, cfg.command),
    ];
  }

  /** What this source resolved to, for diagnostics. */
  get describe(): string | null {
    return this.active?.describe ?? null;
  }

  /** Available iff some backend probes truthy. Caches the winner so `pull()` uses the same one. */
  async available(): Promise<boolean> {
    for (const b of this.backends) {
      if (await b.probe("lidar")) {
        this.active = b;
        return true;
      }
    }
    this.active = null;
    return false;
  }

  async pull(): Promise<PointCloudSample | null> {
    const backend = this.active ?? (await this.resolveActive());
    if (!backend) return null;
    const raw = await backend.pull("lidar");
    if (!raw) return null;
    // The native helper may already supply a fully-formed lidar sample; pass through its fields,
    // defaulting format/mime. The file/command backend supplies just { base64 }.
    const base64 = typeof raw.base64 === "string" ? raw.base64 : undefined;
    const url = typeof raw.url === "string" ? raw.url : undefined;
    if (!base64 && !url) return null;
    return {
      ...(base64 ? { base64 } : {}),
      ...(url ? { url } : {}),
      format: typeof raw.format === "string" ? raw.format : this.format,
      mime: typeof raw.mime === "string" ? raw.mime : "application/octet-stream",
    };
  }

  private async resolveActive(): Promise<SensorBackend | null> {
    await this.available();
    return this.active;
  }

  async dispose(): Promise<void> {
    await this.bridge?.dispose();
  }
}
