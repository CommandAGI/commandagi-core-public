/**
 * The bare-CLI **audio sink** — plays `say`/`play_audio` out of the machine's speaker (the presence
 * output dual of the mic capture source). When there's no Electron embedder to play audio in a hidden
 * window, we shell to whatever OS player/TTS is present:
 *   - play a clip: ffplay → mpv → afplay (mac) → paplay/aplay (linux) → powershell (win).
 *   - speak text : say (mac) → spd-say/espeak (linux) → PowerShell SAPI (win).
 * Capability-gated: `available()` is true only when at least a player OR a TTS backend resolves, so a
 * headless box with neither simply never advertises a working sink (host-core then falls back to the
 * opaque onSay/onPlayAudio hooks, and ultimately the DO's embodiment-local path is a no-op). Best-effort by
 * design — a missing player degrades to silence, never a crash.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function has(cmd: string): boolean {
  try {
    const which = process.platform === "win32" ? "where" : "which";
    return spawnSync(which, [cmd], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

/** Resolve a clip player: [cmd, argsBefore] where the file path is appended last. */
function resolvePlayer(): { cmd: string; args: (file: string) => string[] } | null {
  if (has("ffplay"))
    return { cmd: "ffplay", args: (f) => ["-nodisp", "-autoexit", "-loglevel", "quiet", f] };
  if (has("mpv")) return { cmd: "mpv", args: (f) => ["--no-video", "--really-quiet", f] };
  if (process.platform === "darwin" && has("afplay")) return { cmd: "afplay", args: (f) => [f] };
  if (has("paplay")) return { cmd: "paplay", args: (f) => [f] };
  if (has("aplay")) return { cmd: "aplay", args: (f) => ["-q", f] };
  if (process.platform === "win32")
    return {
      cmd: "powershell",
      args: (f) => ["-NoProfile", "-Command", `(New-Object Media.SoundPlayer '${f}').PlaySync()`],
    };
  return null;
}

/** Resolve a TTS backend: (text) => [cmd, args]. */
function resolveTts(): ((text: string, voice?: string) => { cmd: string; args: string[] }) | null {
  if (process.platform === "darwin" && has("say"))
    return (text, voice) => ({ cmd: "say", args: voice ? ["-v", voice, text] : [text] });
  if (has("spd-say")) return (text) => ({ cmd: "spd-say", args: ["-w", text] });
  if (has("espeak-ng")) return (text) => ({ cmd: "espeak-ng", args: [text] });
  if (has("espeak")) return (text) => ({ cmd: "espeak", args: [text] });
  if (process.platform === "win32")
    return (text) => ({
      cmd: "powershell",
      args: [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Speech;(New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${text.replace(/'/g, "''")}')`,
      ],
    });
  return null;
}

export class DesktopAudioSink {
  private player = resolvePlayer();
  private tts = resolveTts();
  private proc: ChildProcess | null = null;
  private dir: string | null = null;
  private fetchImpl: typeof fetch;

  constructor(opts: { fetchImpl?: typeof fetch } = {}) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as typeof fetch);
  }

  available(): boolean {
    return !!(this.player || this.tts);
  }

  stop(): void {
    try {
      this.proc?.kill();
    } catch {
      /* already gone */
    }
    this.proc = null;
  }

  /** Play a clip (`{ url?|base64, mime?, format? }`). Downloads/decodes to a temp file, then spawns the
   *  OS player. Returns nothing for duration (host-core estimates + ducks) — probing length would need
   *  ffprobe we don't require. */
  async play(req: Record<string, unknown>): Promise<void> {
    if (!this.player) return;
    const file = await this.materialize(req);
    if (!file) return;
    this.stop();
    try {
      this.proc = spawn(this.player.cmd, this.player.args(file), {
        stdio: "ignore",
        windowsHide: true,
      });
      this.proc.on("exit", () => (this.proc = null));
      this.proc.on("error", () => (this.proc = null));
    } catch {
      this.proc = null;
    }
  }

  /** Speak text with embodiment-local TTS (the fallback when no server-synth clip was produced). */
  async say(text: string, opts?: { voice?: string }): Promise<void> {
    if (!this.tts || !text) return;
    const { cmd, args } = this.tts(text, opts?.voice);
    this.stop();
    try {
      this.proc = spawn(cmd, args, { stdio: "ignore", windowsHide: true });
      this.proc.on("exit", () => (this.proc = null));
      this.proc.on("error", () => (this.proc = null));
    } catch {
      this.proc = null;
    }
  }

  dispose(): void {
    this.stop();
  }

  /** Turn a play request into a local file path (fetch an https url, decode a data:/base64 clip). */
  private async materialize(req: Record<string, unknown>): Promise<string | null> {
    const ext =
      String(
        req.format ?? (typeof req.mime === "string" ? req.mime.split("/")[1] : "") ?? "mp3",
      ).replace(/[^a-z0-9]/gi, "") || "mp3";
    let bytes: ArrayBuffer | null = null;
    try {
      if (typeof req.base64 === "string" && req.base64) {
        bytes = Uint8Array.from(Buffer.from(req.base64, "base64")).buffer;
      } else if (typeof req.url === "string" && req.url.startsWith("data:")) {
        const b64 = req.url.split(",", 2)[1] ?? "";
        bytes = Uint8Array.from(Buffer.from(b64, "base64")).buffer;
      } else if (typeof req.url === "string" && req.url) {
        const res = await this.fetchImpl(req.url);
        if (!res.ok) return null;
        bytes = await res.arrayBuffer();
      }
    } catch {
      return null;
    }
    if (!bytes) return null;
    try {
      this.dir ??= mkdtempSync(join(tmpdir(), "cagi-audio-"));
      const file = join(this.dir, `clip-${Date.now()}.${ext}`);
      writeFileSync(file, Buffer.from(bytes));
      return file;
    } catch {
      return null;
    }
  }
}
