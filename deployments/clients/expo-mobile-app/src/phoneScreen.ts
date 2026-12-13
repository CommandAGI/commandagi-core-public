/**
 * Phone screen → CommandAGI `screen` stream.
 *
 * Screen capture is controlled by one foreground-owned session shared by the visible Robot toggle,
 * the host visual source, and the edge-integration status/stop/snapshot shim. The cloud may stop an
 * active session, but it cannot open MediaProjection/ReplayKit or reuse an earlier grant to restart
 * capture. A session becomes active only after the native backend yields its first real frame.
 */
import type { CapturedFrame, VisualSource } from "@commandagi/host-core";

/** The native surface implemented by Android MediaProjection and iOS/iPadOS ReplayKit. */
export interface ScreenBackend {
  isSupported(): Promise<boolean>;
  /** Open the system-owned consent/start UI and return once native capture setup has begun. */
  start(): Promise<boolean>;
  /** Stop CommandAGI capture. ReplayKit's system broadcast may still require an owner stop. */
  stop(): Promise<void>;
  /** Latest frame as canonical base64 JPEG without a data-URL prefix, or null. */
  pullFrame(): Promise<string | null>;
}

export interface PhoneScreenSessionStatus {
  platformSupported: boolean;
  supportChecked: boolean;
  startRequested: boolean;
  captureEnabled: boolean;
  frameReady: boolean;
  revision: number;
}

type PhoneScreenSessionListener = (status: PhoneScreenSessionStatus) => void;

export interface PhoneScreenSessionOptions {
  backend?: ScreenBackend;
  /** First-frame deadline after the native start surface opens. */
  firstFrameTimeoutMs?: number;
  /** First-frame polling interval. */
  firstFramePollMs?: number;
}

export const SCREEN_FIRST_FRAME_TIMEOUT_MS = 60_000;
export const SCREEN_FIRST_FRAME_POLL_MS = 250;

/**
 * Per-Robot-screen screen-capture authority.
 *
 * `startFromForeground` is intentionally the only start method. It is called only by the visible
 * Screen toggle. Remote sensor and edge controls share `stop`, while `pullFrame` never starts capture.
 */
export class PhoneScreenSessionController {
  private readonly backend?: ScreenBackend;
  private readonly firstFrameTimeoutMs: number;
  private readonly firstFramePollMs: number;
  private readonly listeners = new Set<PhoneScreenSessionListener>();
  private supportChecked = false;
  private platformSupported = false;
  private startRequested = false;
  private captureEnabled = false;
  private latestFrame: string | null = null;
  private revision = 0;
  private attempt = 0;
  private startPromise: Promise<boolean> | null = null;

  constructor(options: PhoneScreenSessionOptions = {}) {
    this.backend = options.backend;
    this.firstFrameTimeoutMs = boundedDuration(
      options.firstFrameTimeoutMs,
      SCREEN_FIRST_FRAME_TIMEOUT_MS,
    );
    this.firstFramePollMs = boundedDuration(options.firstFramePollMs, SCREEN_FIRST_FRAME_POLL_MS);
  }

  status(): PhoneScreenSessionStatus {
    return {
      platformSupported: this.platformSupported,
      supportChecked: this.supportChecked,
      startRequested: this.startRequested,
      captureEnabled: this.captureEnabled,
      frameReady: this.latestFrame !== null,
      revision: this.revision,
    };
  }

  async refreshSupport(): Promise<boolean> {
    let supported = false;
    try {
      supported = (await this.backend?.isSupported()) === true;
    } catch {
      supported = false;
    }
    if (!this.supportChecked || supported !== this.platformSupported) {
      this.supportChecked = true;
      this.platformSupported = supported;
      this.publish();
    }
    return supported;
  }

  /**
   * Open the OS-owned capture surface from a visible owner action and wait for a real first frame.
   * A second press shares the in-flight attempt; cancellation always wins over a late native result.
   */
  startFromForeground(): Promise<boolean> {
    if (this.captureEnabled) return Promise.resolve(true);
    if (this.startPromise) return this.startPromise;
    const token = ++this.attempt;
    this.startRequested = true;
    this.publish();
    const pending = this.startAttempt(token).finally(() => {
      if (this.startPromise === pending) this.startPromise = null;
    });
    this.startPromise = pending;
    return pending;
  }

  /** Disable CommandAGI egress before best-effort native teardown. Idempotent and remotely safe. */
  async stop(): Promise<void> {
    ++this.attempt;
    const changed = this.startRequested || this.captureEnabled || this.latestFrame !== null;
    this.startRequested = false;
    this.captureEnabled = false;
    this.latestFrame = null;
    if (changed) this.publish();
    try {
      await this.backend?.stop();
    } catch {
      // Egress is already disabled locally. Native teardown remains best effort.
    }
  }

  /** Pull from an already active owner-approved session. Never opens a permission surface. */
  async pullFrame(): Promise<string | null> {
    if (!this.captureEnabled || !this.backend) return null;
    try {
      const next = await this.backend.pullFrame();
      if (typeof next === "string" && next.length > 0) this.latestFrame = next;
      return this.latestFrame;
    } catch {
      return this.latestFrame;
    }
  }

  subscribe(listener: PhoneScreenSessionListener): () => void {
    if (this.listeners.size >= 8) throw new Error("phone_screen_session_listener_limit");
    this.listeners.add(listener);
    try {
      listener(this.status());
    } catch (error) {
      this.listeners.delete(listener);
      throw error;
    }
    return () => this.listeners.delete(listener);
  }

  private async startAttempt(token: number): Promise<boolean> {
    if (!(await this.refreshSupport()) || token !== this.attempt || !this.backend) {
      return this.failStart(token);
    }
    let started = false;
    try {
      started = await this.backend.start();
    } catch {
      started = false;
    }
    if (!started || token !== this.attempt) {
      if (started) await this.stopBackend();
      return this.failStart(token);
    }

    const deadline = Date.now() + this.firstFrameTimeoutMs;
    while (token === this.attempt && Date.now() <= deadline) {
      try {
        const frame = await this.backend.pullFrame();
        if (typeof frame === "string" && frame.length > 0) {
          this.latestFrame = frame;
          this.startRequested = false;
          this.captureEnabled = true;
          this.publish();
          return true;
        }
      } catch {
        // A transient frame-read failure may resolve while the system start UI is still visible.
      }
      await delay(this.firstFramePollMs);
    }
    if (token === this.attempt) {
      ++this.attempt;
      await this.stopBackend();
      this.startRequested = false;
      this.captureEnabled = false;
      this.latestFrame = null;
      this.publish();
    }
    return false;
  }

  private failStart(token: number): false {
    if (token === this.attempt) {
      this.startRequested = false;
      this.captureEnabled = false;
      this.latestFrame = null;
      this.publish();
    }
    return false;
  }

  private async stopBackend(): Promise<void> {
    try {
      await this.backend?.stop();
    } catch {
      // The local capture gate remains authoritative.
    }
  }

  private publish(): void {
    this.revision += 1;
    const status = this.status();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch {
        // One presentation subscriber cannot prevent privacy state from reaching the others.
      }
    }
  }
}

export interface PhoneScreenOptions {
  session: PhoneScreenSessionController;
}

/** Host visual source over an already owner-started session. */
export class PhoneScreenSource implements VisualSource {
  constructor(private readonly options: PhoneScreenOptions) {}

  async available(): Promise<boolean> {
    return this.options.session.status().captureEnabled;
  }

  async pull(): Promise<CapturedFrame | null> {
    const base64 = await this.options.session.pullFrame();
    return base64 ? { base64, mime: "image/jpeg", width: 0, height: 0 } : null;
  }

  /**
   * Host sensor control may stop capture. `on` is deliberately a no-op: only the foreground Screen
   * action can open or restart MediaProjection/ReplayKit.
   */
  async setEnabled(on: boolean): Promise<void> {
    if (!on) await this.options.session.stop();
  }

  async dispose(): Promise<void> {
    await this.options.session.stop();
  }
}

function boundedDuration(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : fallback;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
