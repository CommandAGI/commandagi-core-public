/**
 * Capability-gated {@link AudioSource} for desktop OSes — no heavy native deps. It captures short mic
 * clips by shelling out to whichever ubiquitous CLI is present, picked by availability:
 *
 *   - `ffmpeg`  → records ~`clipMs` of mic audio to a WebM/Opus blob (cross-platform, preferred).
 *   - `sox` / `rec` → records a WAV clip.
 *   - `arecord` (ALSA, Linux) → records a WAV clip.
 *
 * If none of these is on PATH (and no explicit source is configured), `available()` returns false and
 * the host simply never announces an audio channel. Recording failures are swallowed (a tick yields
 * null) so a flaky mic never crashes the host.
 *
 * This is deliberately pragmatic: one short clip per `pull()` (poll-style), base64'd by host-core into
 * a `data:` URL and published as a non-visual `data` message of kind `audio`.
 */
import { spawn, spawnSync } from "node:child_process";
import type { AudioSample, AudioSource } from "@commandagi/host-core";
import type { BackendSample, SensorBackend, SensorKind } from "../native/bridge.js";

type Tool = "ffmpeg" | "sox" | "rec" | "arecord";

interface ToolPlan {
  tool: Tool;
  /** Build argv that records `clipMs` of mic audio and writes the encoded blob to stdout. */
  args(clipMs: number): string[];
  mime: string;
  format: string;
}

/** Per-platform default capture embodiment strings for ffmpeg's `-f <fmt> -i <embodiment>`. */
function ffmpegInput(): string[] {
  switch (process.platform) {
    case "darwin":
      // avfoundation: ":0" = default audio input, no video.
      return ["-f", "avfoundation", "-i", ":0"];
    case "win32":
      return ["-f", "dshow", "-i", "audio=default"];
    default:
      // Linux: ALSA default. (PulseAudio users can override via COMMANDAGI_AUDIO_CMD.)
      return ["-f", "alsa", "-i", "default"];
  }
}

function planFor(tool: Tool): ToolPlan {
  switch (tool) {
    case "ffmpeg":
      return {
        tool,
        mime: "audio/webm",
        format: "opus",
        args: (clipMs) => [
          "-hide_banner",
          "-loglevel",
          "error",
          ...ffmpegInput(),
          "-t",
          (clipMs / 1000).toFixed(2),
          "-ac",
          "1",
          "-c:a",
          "libopus",
          "-f",
          "webm",
          "pipe:1",
        ],
      };
    case "sox":
    case "rec":
      // sox: `sox -d -t wav -` ; rec is sox's record front-end (`rec -t wav -`).
      return {
        tool,
        mime: "audio/wav",
        format: "wav",
        args: (clipMs) =>
          (tool === "sox" ? ["-d"] : []).concat([
            "-t",
            "wav",
            "-",
            "trim",
            "0",
            (clipMs / 1000).toFixed(2),
          ]),
      };
    case "arecord":
      return {
        tool,
        mime: "audio/wav",
        format: "wav",
        args: (clipMs) => [
          "-q",
          "-f",
          "cd",
          "-t",
          "wav",
          "-d",
          Math.max(1, Math.round(clipMs / 1000)).toString(),
        ],
      };
  }
}

function onPath(bin: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  try {
    return spawnSync(probe, [bin], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

export interface AudioCaptureOptions {
  /** Clip length per pull, ms. Default 1000. */
  clipMs?: number;
  /** Force a specific tool (skip auto-detect). */
  tool?: Tool;
  /**
   * Fully custom capture command (argv) writing an encoded blob to stdout — overrides tool detection.
   * Also settable via env `COMMANDAGI_AUDIO_CMD` (space-split). `mime`/`format` describe its output.
   */
  command?: string[];
  mime?: string;
  format?: string;
}

/** Pick the first available capture tool, honoring an explicit choice / custom command / env. */
function resolvePlan(
  opts: AudioCaptureOptions,
): { argv: string[]; mime: string; format: string } | null {
  const envCmd = process.env.COMMANDAGI_AUDIO_CMD;
  const command = opts.command ?? (envCmd ? envCmd.split(/\s+/).filter(Boolean) : undefined);
  if (command && command.length > 0) {
    return { argv: command, mime: opts.mime ?? "audio/wav", format: opts.format ?? "wav" };
  }
  const order: Tool[] = opts.tool ? [opts.tool] : ["ffmpeg", "sox", "rec", "arecord"];
  for (const tool of order) {
    if (onPath(tool)) {
      const plan = planFor(tool);
      return {
        argv: [tool, ...plan.args(opts.clipMs ?? 1000)],
        mime: plan.mime,
        format: plan.format,
      };
    }
  }
  return null;
}

export class DesktopAudioSource implements AudioSource {
  private readonly clipMs: number;
  private readonly resolved: { argv: string[]; mime: string; format: string } | null;

  constructor(private readonly opts: AudioCaptureOptions = {}) {
    this.clipMs = opts.clipMs ?? 1000;
    this.resolved = resolvePlan(opts);
  }

  available(): boolean {
    return this.resolved !== null;
  }

  /** The capture tool selected, or null — handy for logging/diagnostics. */
  get tool(): string | null {
    return this.resolved?.argv[0] ?? null;
  }

  pull(): Promise<AudioSample | null> {
    const r = this.resolved;
    if (!r) return Promise.resolve(null);
    const [bin, ...args] = r.argv;
    if (!bin) return Promise.resolve(null);
    return new Promise<AudioSample | null>((resolve) => {
      const chunks: Buffer[] = [];
      let settled = false;
      const done = (s: AudioSample | null) => {
        if (settled) return;
        settled = true;
        resolve(s);
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        done(null);
        return;
      }
      // Hard ceiling so a hung recorder can't wedge the loop (clip + 2s grace).
      const guard = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, this.clipMs + 2000);
      child.stdout?.on("data", (b: Buffer) => chunks.push(b));
      child.on("error", () => {
        clearTimeout(guard);
        done(null);
      });
      child.on("close", () => {
        clearTimeout(guard);
        if (chunks.length === 0) return done(null);
        const buf = Buffer.concat(chunks);
        if (buf.length === 0) return done(null);
        done({ base64: buf.toString("base64"), mime: r.mime, format: r.format });
      });
    });
  }

  /**
   * Expose this audio source through the unified {@link SensorBackend} seam so audio, depth and force
   * are symmetric (the native helper is just another backend). `probe`/`pull` for any non-"audio"
   * sensor resolve falsy/null.
   */
  get backend(): SensorBackend {
    return new AudioCliBackend(this);
  }
}

/**
 * Adapts the working ffmpeg/sox/arecord {@link DesktopAudioSource} to the {@link SensorBackend}
 * interface used by the native bridge — so the default audio path and a native audio helper plug in
 * the same way. (It is the *default audio backend*; behavior is unchanged from the source it wraps.)
 */
export class AudioCliBackend implements SensorBackend {
  constructor(private readonly source: DesktopAudioSource) {}

  get describe(): string {
    return `audio-cli:${this.source.tool ?? "none"}`;
  }

  probe(sensor: SensorKind): Promise<boolean> {
    return Promise.resolve(sensor === "audio" && this.source.available());
  }

  async pull(sensor: SensorKind): Promise<BackendSample> {
    if (sensor !== "audio") return null;
    const sample = await this.source.pull();
    return sample ? { ...sample } : null;
  }
}
