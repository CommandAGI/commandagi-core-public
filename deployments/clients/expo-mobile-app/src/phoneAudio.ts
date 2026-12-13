/**
 * Phone microphone → CommandAGI `audio` stream. A capability-gated {@link AudioSource} for
 * `@commandagi/host-core`: each `pull()` records a short clip with `expo-av`, reads it back as base64
 * (via `expo-file-system`), and hands host-core a {@link AudioSample} that it publishes as a
 * non-visual `data` message of kind `audio`. The same wire path the desktop host and scene-splat use.
 *
 * Capability gating is real: `available()` is true only once mic permission has been *granted*. With
 * no permission (or in an environment where `expo-av` can't load) the source reports unavailable and
 * host-core never announces an audio channel.
 *
 * The native pieces (record a clip → return {uri, mime, format}, and read a uri → base64) are behind
 * the injectable {@link AudioBackend} so this module's gating/assembly logic is unit-testable without
 * a embodiment. `makeExpoAudioBackend()` is the real wiring; it lazy-loads the native modules so the
 * pure logic (and tests) never depend on them being installed/linked.
 */
import type { AudioSample, AudioSource } from "@commandagi/host-core";

/** Result of recording one short clip. */
export interface RecordedClip {
  /** A local file uri (e.g. file:///…/rec.m4a) the backend can read as base64. */
  uri: string;
  mime: string;
  format: string;
}

interface ExpoRecordingHandle {
  stopAndUnloadAsync(): Promise<unknown>;
  getURI(): string | null;
}

/** The native surface this source needs — injected so the orchestration logic is testable. */
export interface AudioBackend {
  /** Has the user granted microphone permission? (No prompt here — gate only.) */
  hasPermission(): Promise<boolean>;
  /** Record ~`ms` of mic audio and return the clip, or null on failure. */
  recordClip(ms: number): Promise<RecordedClip | null>;
  /** Read a recorded clip's bytes as base64 (and clean it up). */
  readBase64(uri: string): Promise<string | null>;
  /** Best-effort cancellation for an in-flight clip when capture is turned off. */
  stopRecording?(): Promise<void> | void;
}

export interface PhoneAudioSessionStatus {
  captureEnabled: boolean;
  revision: number;
}

type PhoneAudioSessionListener = (status: PhoneAudioSessionStatus) => void;

/**
 * Small per-Robot-screen authority shared by the visible mic toggle, audio source, and edge shim.
 *
 * There is deliberately no remote start method. Only the foreground press handler calls
 * `startFromForeground`; remote integration/sensor controls can stop capture but cannot opt in.
 */
export class PhoneAudioSessionController {
  private captureEnabledValue = false;
  private revision = 0;
  private readonly listeners = new Set<PhoneAudioSessionListener>();

  status(): PhoneAudioSessionStatus {
    return { captureEnabled: this.captureEnabledValue, revision: this.revision };
  }

  startFromForeground(): void {
    this.setCaptureEnabled(true);
  }

  stop(): void {
    this.setCaptureEnabled(false);
  }

  subscribe(listener: PhoneAudioSessionListener): () => void {
    if (this.listeners.size >= 8) throw new Error("phone_audio_session_listener_limit");
    this.listeners.add(listener);
    try {
      listener(this.status());
    } catch (error) {
      this.listeners.delete(listener);
      throw error;
    }
    return () => this.listeners.delete(listener);
  }

  private setCaptureEnabled(enabled: boolean): void {
    if (enabled === this.captureEnabledValue) return;
    this.captureEnabledValue = enabled;
    this.revision += 1;
    const status = this.status();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch {
        // One presentation subscriber must not prevent the audio source from observing a privacy stop.
      }
    }
  }
}

export interface PhoneAudioOptions {
  backend: AudioBackend;
  /** Clip length per pull, ms. Default 1000. */
  clipMs?: number;
  /** Foreground-owned capture authority. Omit only for standalone/test sources. */
  session?: PhoneAudioSessionController;
}

export class PhoneAudioSource implements AudioSource {
  private readonly backend: AudioBackend;
  private readonly clipMs: number;
  private readonly session?: PhoneAudioSessionController;
  private readonly unsubscribeSession?: () => void;
  private busy = false;
  private enabled = true;

  constructor(opts: PhoneAudioOptions) {
    this.backend = opts.backend;
    this.clipMs = opts.clipMs ?? 1000;
    this.session = opts.session;
    this.unsubscribeSession = opts.session?.subscribe(({ captureEnabled }) => {
      this.enabled = captureEnabled;
      if (!captureEnabled) {
        void this.backend.stopRecording?.();
      }
    });
  }

  available(): Promise<boolean> {
    return this.backend.hasPermission();
  }

  /**
   * Host sensor control may stop capture. It may not opt the owner in: an `on` only takes effect when
   * the foreground controller is already enabled by the visible Mic toggle.
   */
  setEnabled(on: boolean): void {
    if (!on) {
      this.enabled = false;
      if (this.session) this.session.stop();
      else void this.backend.stopRecording?.();
      return;
    }
    this.enabled = this.session?.status().captureEnabled ?? true;
  }

  async pull(): Promise<AudioSample | null> {
    if (!this.captureAllowed()) return null;
    // Recording is a singleton on the embodiment — never overlap two clips.
    if (this.busy) return null;
    this.busy = true;
    try {
      const clip = await this.backend.recordClip(this.clipMs);
      if (!clip) return null;
      const base64 = await this.backend.readBase64(clip.uri);
      if (!base64 || !this.captureAllowed()) return null;
      return { base64, mime: clip.mime, format: clip.format };
    } catch {
      return null;
    } finally {
      this.busy = false;
    }
  }

  dispose(): void {
    this.enabled = false;
    this.unsubscribeSession?.();
    void this.backend.stopRecording?.();
  }

  private captureAllowed(): boolean {
    return this.enabled && (this.session?.status().captureEnabled ?? true);
  }
}

/**
 * Real backend wired on `expo-av` + `expo-file-system`, lazy-loaded so importing this module never
 * hard-requires the native modules (keeps the pure logic + tests dependency-free). If the modules
 * can't load, `hasPermission()` resolves false ⇒ the source is simply never announced.
 */
export function makeExpoAudioBackend(): AudioBackend {
  // Lazy require so jest-expo/node tests don't pull in native code.
  let av: typeof import("expo-av") | null = null;
  let fs: typeof import("expo-file-system") | null = null;
  let activeRecording: ExpoRecordingHandle | null = null;
  function load(): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      av ??= require("expo-av") as typeof import("expo-av");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      fs ??= require("expo-file-system") as typeof import("expo-file-system");
      return true;
    } catch {
      return false;
    }
  }

  return {
    async hasPermission() {
      if (!load() || !av) return false;
      try {
        const perm = await av.Audio.getPermissionsAsync();
        return !!perm.granted;
      } catch {
        return false;
      }
    },
    async recordClip(ms) {
      if (!load() || !av) return null;
      try {
        await av.Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
        const { recording } = await av.Audio.Recording.createAsync(
          av.Audio.RecordingOptionsPresets.LOW_QUALITY,
        );
        activeRecording = recording;
        await new Promise((r) => setTimeout(r, ms));
        if (activeRecording !== recording) return null;
        activeRecording = null;
        await recording.stopAndUnloadAsync();
        const uri = recording.getURI();
        if (!uri) return null;
        // LOW_QUALITY preset encodes m4a/aac on both platforms.
        return { uri, mime: "audio/mp4", format: "aac" };
      } catch {
        return null;
      } finally {
        activeRecording = null;
      }
    },
    async readBase64(uri) {
      if (!load() || !fs) return null;
      try {
        const b64 = await fs.readAsStringAsync(uri, { encoding: fs.EncodingType.Base64 });
        // Best-effort cleanup so clips don't accumulate.
        void fs.deleteAsync(uri, { idempotent: true }).catch(() => {});
        return b64 || null;
      } catch {
        return null;
      }
    },
    async stopRecording() {
      const recording = activeRecording;
      activeRecording = null;
      if (!recording) return;
      try {
        await recording.stopAndUnloadAsync();
      } catch {
        /* already stopped or unavailable */
      }
    },
  };
}
