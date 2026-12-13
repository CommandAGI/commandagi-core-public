/**
 * Phone speaker → CommandAGI `say` / `play_audio` output. A capability-gated {@link AudioSink} for
 * `@commandagi/host-core`: the dual of {@link import("./phoneAudio").PhoneAudioSource}.
 *
 *  - `play(req)` plays a ready-made clip (`PlayAudioRequest` — https/data `url` or inline `base64`)
 *    out of the phone speaker via `expo-av`, and reports `{ durationMs }` when known so host-core ducks
 *    the mic + drives a presented `face` for exactly the clip length.
 *  - `say(text)` is the embodiment-local TTS fallback via `expo-speech` (host-core prefers this over the
 *    opaque `onSay` callback when a sink is present — it gets the mic-duck + face-mouth for free).
 *  - `stop()` is barge-in: cut current playback + speech (used on `present_stop` and interrupting say).
 *
 * host-core already handles echo-ducking (it pauses the mic `AudioSource` for the reported/estimated
 * duration) and the `onSpeaking` face-mouth signal — this sink only produces sound. The native pieces
 * are lazy-loaded so importing the module never hard-requires native code (keeps it Expo-Go-safe and
 * the pure logic testable): if `expo-av` can't load, `available()` is false ⇒ host-core falls back to
 * the opaque `onSay`/`onPlayAudio` callbacks.
 */
import type { AudioSink } from "@commandagi/host-core";

/** Minimal shapes of the expo-av surface we touch (avoids a hard type dependency on the native module). */
interface ExpoAvSound {
  playAsync(): Promise<unknown>;
  stopAsync(): Promise<unknown>;
  unloadAsync(): Promise<unknown>;
  setOnPlaybackStatusUpdate(
    cb: (status: { isLoaded?: boolean; didJustFinish?: boolean }) => void,
  ): void;
}

interface AudioSinkBackend {
  /** True when native playback is usable on this embodiment/build. */
  canPlay(): boolean;
  /** Load + start a clip from a local/remote uri. Returns the sound handle + its duration (ms). */
  playUri(uri: string, loop: boolean): Promise<{ sound: ExpoAvSound; durationMs?: number } | null>;
  /** Persist base64 bytes to a temp file the player can read; returns the file uri (or null). */
  writeTemp(base64: string, ext: string): Promise<string | null>;
  /** Speak text with embodiment TTS; resolves when speech is dispatched. */
  speak(text: string, voice?: string): void;
  /** Stop any current embodiment TTS. */
  stopSpeech(): void;
}

/** Map a codec/container hint or mime to a temp-file extension the OS player recognizes. */
function extFor(req: { format?: unknown; mime?: unknown }): string {
  const fmt = typeof req.format === "string" ? req.format.toLowerCase() : "";
  const mime = typeof req.mime === "string" ? req.mime.toLowerCase() : "";
  if (fmt.includes("mp3") || mime.includes("mpeg")) return "mp3";
  if (fmt.includes("wav") || mime.includes("wav")) return "wav";
  if (fmt.includes("aac") || mime.includes("mp4") || mime.includes("m4a")) return "m4a";
  if (fmt.includes("opus") || fmt.includes("ogg") || mime.includes("ogg")) return "ogg";
  if (fmt.includes("caf")) return "caf";
  return "mp3";
}

export interface PhoneAudioSinkOptions {
  backend?: AudioSinkBackend;
}

export class PhoneAudioSink implements AudioSink {
  private readonly backend: AudioSinkBackend;
  private current: ExpoAvSound | null = null;

  constructor(opts: PhoneAudioSinkOptions = {}) {
    this.backend = opts.backend ?? makeExpoAudioSinkBackend();
  }

  available(): boolean {
    return this.backend.canPlay();
  }

  /** Play a PlayAudioRequest (url or base64) out of the speaker. */
  async play(req: Record<string, unknown>): Promise<{ durationMs?: number } | void> {
    await this.stop();
    const loop = req.loop === true;
    let uri: string | null = null;
    if (typeof req.url === "string" && req.url) {
      uri = req.url;
    } else if (typeof req.base64 === "string" && req.base64) {
      uri = await this.backend.writeTemp(req.base64, extFor(req));
    }
    if (!uri) return;
    const res = await this.backend.playUri(uri, loop);
    if (!res) return;
    this.current = res.sound;
    res.sound.setOnPlaybackStatusUpdate((status) => {
      if (status?.didJustFinish && !loop) void this.unload(res.sound);
    });
    return { durationMs: res.durationMs };
  }

  /** Embodiment-local TTS fallback (expo-speech). Duration is unknown → host-core estimates from length. */
  say(text: string, opts?: { voice?: string }): void {
    this.backend.speak(text, opts?.voice);
  }

  /** Barge-in: stop current clip + any TTS. */
  async stop(): Promise<void> {
    this.backend.stopSpeech();
    const s = this.current;
    this.current = null;
    if (s) await this.unload(s);
  }

  async dispose(): Promise<void> {
    await this.stop();
  }

  private async unload(sound: ExpoAvSound): Promise<void> {
    try {
      await sound.stopAsync();
    } catch {
      /* already stopped */
    }
    try {
      await sound.unloadAsync();
    } catch {
      /* already unloaded */
    }
    if (this.current === sound) this.current = null;
  }
}

/**
 * Real backend wired on `expo-av` + `expo-file-system` + `expo-speech`, lazy-loaded so importing this
 * module never hard-requires native code. If a module can't load, `canPlay()` is false ⇒ the sink is
 * absent and host-core uses the opaque callbacks instead.
 */
export function makeExpoAudioSinkBackend(): AudioSinkBackend {
  let av: typeof import("expo-av") | null = null;
  let fs: typeof import("expo-file-system") | null = null;
  let speech: typeof import("expo-speech") | null = null;
  let audioModeSet = false;

  function loadAv(): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      av ??= require("expo-av") as typeof import("expo-av");
      return true;
    } catch {
      return false;
    }
  }
  function loadFs(): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      fs ??= require("expo-file-system") as typeof import("expo-file-system");
      return true;
    } catch {
      return false;
    }
  }
  function loadSpeech(): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      speech ??= require("expo-speech") as typeof import("expo-speech");
      return true;
    } catch {
      return false;
    }
  }

  return {
    canPlay() {
      return loadAv() || loadSpeech();
    },
    async playUri(uri, loop) {
      if (!loadAv() || !av) return null;
      try {
        if (!audioModeSet) {
          // Play through the speaker even when the ringer is silenced (kiosk/greeter expectation).
          await av.Audio.setAudioModeAsync({ playsInSilentModeIOS: true });
          audioModeSet = true;
        }
        const { sound, status } = await av.Audio.Sound.createAsync(
          { uri },
          { shouldPlay: true, isLooping: loop },
        );
        const durationMs =
          status && "isLoaded" in status && status.isLoaded
            ? (status as { durationMillis?: number }).durationMillis
            : undefined;
        return { sound: sound as unknown as ExpoAvSound, durationMs };
      } catch {
        return null;
      }
    },
    async writeTemp(base64, ext) {
      if (!loadFs() || !fs) return null;
      try {
        const dir = fs.cacheDirectory ?? fs.documentDirectory;
        if (!dir) return null;
        const uri = `${dir}cagi-say-${Date.now()}.${ext}`;
        await fs.writeAsStringAsync(uri, base64, { encoding: fs.EncodingType.Base64 });
        return uri;
      } catch {
        return null;
      }
    },
    speak(text, voice) {
      if (!loadSpeech() || !speech) return;
      try {
        speech.stop();
        speech.speak(text, voice ? { voice } : undefined);
      } catch {
        /* ignore */
      }
    },
    stopSpeech() {
      if (!loadSpeech() || !speech) return;
      try {
        speech.stop();
      } catch {
        /* ignore */
      }
    },
  };
}
