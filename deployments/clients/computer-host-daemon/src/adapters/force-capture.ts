/**
 * Capability-gated {@link ForceSource} — sparse force/tactile readings (a force-sensitive glove over
 * BLE/HID, a robot F/T sensor, a serial embodiment). Rebuilt on the unified {@link SensorBackend} seam so
 * the native-helper path and the configured file/command path are symmetric with audio + depth.
 *
 * Sources are tried in priority order; the first that `probe()`s truthy wins:
 *   - native helper — `COMMANDAGI_NATIVE_SENSOR_HELPER` (wraps the serial/HID embodiment; probed with
 *     `{op:"probe",sensor:"force"}`, pulled with `{op:"pull",sensor:"force"}` → a ForceSample object).
 *   - `COMMANDAGI_FORCE_FILE` / `file` — a path/FIFO whose contents are a `force-v1` JSON frame.
 *   - `COMMANDAGI_FORCE_CMD`  / `command` — argv that writes one `force-v1` JSON frame to stdout/run.
 *
 * The `force-v1` JSON frame is exactly the {@link ForceSample} shape:
 *   { "readings": [ { "id": "<taxel>", "pos"?: [x,y,z], "f"?: [x,y,z], "n"?: <number>,
 *                     "unit"?: "N" } ], "t"?: <ms>, "frame"?: "<frame-id>" }
 * host-core inlines this as a `force-v1` `data` message only when `available()` is truthy.
 *
 * Absent every source ⇒ `available()` is false ⇒ no force channel announced. Never throws into the loop.
 */
import type { ForceReading, ForceSample, ForceSource } from "@commandagi/host-core";
import {
  NativeSensorBackend,
  NativeSensorBridge,
  type BackendSample,
  type SensorBackend,
} from "../native/bridge.js";
import { readFileSafe, runCommand, sourcePresent } from "../native/command-backend.js";

export interface ForceCaptureOptions {
  /** A file/FIFO whose contents are a `force-v1` JSON frame. */
  file?: string;
  /** An argv that writes one `force-v1` JSON frame to stdout per run. */
  command?: string[];
  /** Share an existing native bridge (so audio/depth/force reuse one helper process). */
  bridge?: NativeSensorBridge;
}

/** Coerce arbitrary parsed JSON into a clean {@link ForceSample}, or null if it isn't one. */
export function coerceForceSample(raw: unknown): ForceSample | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.readings)) return null;
  const readings: ForceReading[] = [];
  for (const r of obj.readings) {
    if (!r || typeof r !== "object") continue;
    const rr = r as Record<string, unknown>;
    if (typeof rr.id !== "string") continue;
    const reading: ForceReading = { id: rr.id };
    if (isVec3(rr.pos)) reading.pos = rr.pos as [number, number, number];
    if (isVec3(rr.f)) reading.f = rr.f as [number, number, number];
    if (typeof rr.n === "number") reading.n = rr.n;
    if (typeof rr.unit === "string") reading.unit = rr.unit;
    readings.push(reading);
  }
  const sample: ForceSample = { readings };
  if (typeof obj.t === "number") sample.t = obj.t;
  if (typeof obj.frame === "string") sample.frame = obj.frame;
  return sample;
}

function isVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number");
}

/** A file/command force backend producing a parsed `force-v1` frame. */
class ForceSourceBackend implements SensorBackend {
  constructor(
    private readonly file?: string,
    private readonly command?: string[],
  ) {}

  get describe(): string {
    if (this.command && this.command.length > 0) return `force-cmd:${this.command[0]}`;
    if (this.file) return `force-file:${this.file}`;
    return "force-none";
  }

  probe(): Promise<boolean> {
    return Promise.resolve(sourcePresent(this.file, this.command));
  }

  async pull(): Promise<BackendSample> {
    let buf: Buffer | null = null;
    if (this.command && this.command.length > 0) buf = await runCommand(this.command);
    else if (this.file) buf = await readFileSafe(this.file);
    if (!buf || buf.length === 0) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(buf.toString("utf8"));
    } catch {
      return null;
    }
    const sample = coerceForceSample(parsed);
    return sample as unknown as BackendSample;
  }
}

export class DesktopForceSource implements ForceSource {
  private readonly backends: SensorBackend[];
  private readonly bridge?: NativeSensorBridge;
  private active: SensorBackend | null = null;

  constructor(opts: ForceCaptureOptions = {}) {
    const cfg = fromEnv(opts);
    this.bridge = cfg.bridge ?? new NativeSensorBridge();
    this.backends = [
      new NativeSensorBackend(this.bridge, "force"),
      new ForceSourceBackend(cfg.file, cfg.command),
    ];
  }

  get describe(): string | null {
    return this.active?.describe ?? null;
  }

  async available(): Promise<boolean> {
    for (const b of this.backends) {
      if (await b.probe("force")) {
        this.active = b;
        return true;
      }
    }
    this.active = null;
    return false;
  }

  async pull(): Promise<ForceSample | null> {
    const backend = this.active ?? (await this.resolveActive());
    if (!backend) return null;
    const raw = await backend.pull("force");
    if (!raw) return null;
    return coerceForceSample(raw);
  }

  private async resolveActive(): Promise<SensorBackend | null> {
    await this.available();
    return this.active;
  }

  async dispose(): Promise<void> {
    await this.bridge?.dispose();
  }
}

function fromEnv(opts: ForceCaptureOptions): ForceCaptureOptions {
  const out = { ...opts };
  if (!out.file && !out.command) {
    if (process.env.COMMANDAGI_FORCE_FILE) out.file = process.env.COMMANDAGI_FORCE_FILE;
    else if (process.env.COMMANDAGI_FORCE_CMD)
      out.command = process.env.COMMANDAGI_FORCE_CMD.split(/\s+/).filter(Boolean);
  }
  return out;
}
