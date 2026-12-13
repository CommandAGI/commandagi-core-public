/**
 * Rental standby loop — the monetization path. A TS port of `deployments/workloads/machines/desktop-vm-runtime/agent/standby.py`.
 *
 * A embodiment listed for rent stays online by **polling** the edge (keyless pull — we never reach
 * inbound into the seller's machine). When a buyer rents it, the edge enqueues a "connect to buyer
 * session" command; this loop claims it and spins up a {@link HostClient} bound to that thread, so
 * the buyer (or their agent) drives the real hardware over the same control plane a cloud VM uses.
 * The poll doubles as the online heartbeat.
 */
import type {
  AudioSink,
  AudioSource,
  CaptureAdapter,
  FileProvider,
  InputAdapter,
  OutputProvider,
  PointCloudSource,
  ProcessProvider,
  ShellProvider,
  StructureProvider,
  WindowProvider,
} from "./adapters.js";
import type { TabProvider } from "./cdp.js";
import { HostClient } from "./client.js";
import type { TerminalProvider } from "./terminals.js";

/** A connect command as returned by GET /rental-embodiments/:id/poll. */
export interface ConnectCommand {
  kind?: string;
  controlUrl: string;
  token: string;
  threadId?: string;
  containerId?: string;
  embodimentId?: string;
  model?: string;
}

export interface StandbyOptions {
  /** Full https URL of this embodiment's poll endpoint (…/rental-embodiments/:id/poll). */
  pollUrl: string;
  /** Long-lived runtime token scoped to this rental embodiment. */
  token: string;
  /**
   * THE EPOCH OF THE MACHINE BEING RENTED — required, and required is the point.
   *
   * This loop builds one {@link HostClient} per rented thread, on a computer or phone that is
   * emphatically still running: the seller listed it, it polled, a buyer arrived. `HostClient` mints
   * an epoch per instance, so every rental used to announce a fresh one — which reads downstream as
   * "this machine restarted", discards the hub's measured clock correspondence, and (since
   * 2026-09-11) ends the machine's ComputerSession and opens another
   * (`packages/domain/core/src/machine-recording.ts`). Two rentals in an afternoon were two reboots that
   * never happened.
   *
   * NOT optional, so the type checker reaches every caller. An optional epoch on a builder is the
   * same hole one level up — `scripts/checks/check-clock-epoch.mjs` fails on one for exactly that reason.
   * Callers hand in {@link processClockEpoch} (a realm that IS the machine's lifetime — the daemon
   * process, the phone app) or whatever token they persist.
   */
  clockEpoch: string;
  pollIntervalMs?: number;
  /**
   * Builds fresh adapters for each rented thread. Return a `computer` to give renters/agents full
   * computer-use parity (the DO drives it via pushed `control` messages); or just capture/input for a
   * read-only or human-driven embodiment.
   */
  makeAdapters: () => {
    capture?: CaptureAdapter;
    input?: InputAdapter;
    /** Optional window capability — enumerate/capture OS windows for `stream_window`. */
    windows?: WindowProvider;
    /** Optional filesystem capability — first-class fs_read/fs_write/fs_list + stream_file. */
    files?: FileProvider;
    /** Optional shell capability — one-shot exec. */
    shell?: ShellProvider;
    /** Optional process capability — spawn one argv (+stdin) with no shell in the path. */
    processes?: ProcessProvider;
    /** Optional capability-gated sensor sources — announced only if `available()`. */
    audio?: AudioSource;
    lidar?: PointCloudSource;
    /** Optional terminal capability (list/attach/spawn) + extension tab bridge. */
    terminals?: TerminalProvider;
    tabBridge?: TabProvider;
    /** Optional native a11y structure source (DOM-eyes for non-tab channels). */
    structure?: StructureProvider;
  };
  scale?: number;
  frameIntervalMs?: number;
  fetchImpl?: typeof fetch;
  onState?: (state: "online" | "renting" | "ended" | "error", detail?: string) => void;
  onError?: (err: unknown) => void;
  /** Paint an agent's screen-overlay program on the real display (a renter/agent drawing on the
   *  rented machine). Forwarded to each rental thread's HostClient. */
  onOverlay?: (program: Record<string, unknown>) => void;
  /** Presence output hooks (present/say/etc.) forwarded to each rental thread's HostClient — a
   *  renter's agent can present + speak on the rented machine exactly like on a directly-shared one. */
  outputs?: OutputProvider;
  audioSink?: AudioSink;
  onPresent?: (program: Record<string, unknown>) => void;
  onPresentStop?: (payload: Record<string, unknown>) => void;
  onSay?: (payload: Record<string, unknown>) => void;
  onPlayAudio?: (payload: Record<string, unknown>) => void;
  onWhiteboard?: (payload: Record<string, unknown>) => void;
  onSpeaking?: (active: boolean) => void;
}

export class StandbyLoop {
  private opts: StandbyOptions;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private active = new Map<string, HostClient>();
  private fetchImpl: typeof fetch;

  constructor(opts: StandbyOptions) {
    this.opts = opts;
    const f = opts.fetchImpl ?? globalThis.fetch;
    if (!f) throw new Error("StandbyLoop: no fetch implementation available");
    this.fetchImpl = f;
  }

  start(): void {
    this.stopped = false;
    this.opts.onState?.("online");
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const client of this.active.values()) client.stop();
    this.active.clear();
  }

  get activeCount(): number {
    return this.active.size;
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      const commands = await this.poll();
      for (const cmd of commands) {
        if (cmd.controlUrl) this.startRental(cmd);
      }
    } catch (err) {
      this.opts.onError?.(err);
      this.opts.onState?.("error", String(err));
    }
    if (!this.stopped) {
      this.timer = setTimeout(() => void this.tick(), this.opts.pollIntervalMs ?? 5000);
    }
  }

  private async poll(): Promise<ConnectCommand[]> {
    const res = await this.fetchImpl(this.opts.pollUrl, {
      headers: { authorization: `Bearer ${this.opts.token}` },
    });
    if (!res.ok) throw new Error(`poll → ${res.status}`);
    const data = (await res.json()) as { commands?: ConnectCommand[] };
    return data.commands ?? [];
  }

  private startRental(cmd: ConnectCommand): void {
    const key = cmd.embodimentId || cmd.threadId || cmd.controlUrl;
    if (this.active.has(key)) return; // already serving this thread
    const {
      capture,
      input,
      windows,
      files,
      shell,
      processes,
      audio,
      lidar,
      terminals,
      tabBridge,
      structure,
    } = this.opts.makeAdapters();
    const client = new HostClient({
      connect: {
        controlUrl: cmd.controlUrl,
        token: cmd.token,
        embodimentId: cmd.embodimentId,
        containerId: cmd.containerId,
        model: cmd.model,
      },
      clockEpoch: this.opts.clockEpoch,
      capture,
      input,
      windows,
      files,
      shell,
      processes,
      audio,
      lidar,
      terminals,
      structure,
      tabBridge,
      reconnect: false, // embodiment release closes the socket — back to standby, don't reconnect
      scale: this.opts.scale,
      frameIntervalMs: this.opts.frameIntervalMs,
      fetchImpl: this.fetchImpl,
      onClosed: () => {
        this.active.delete(key);
        this.opts.onState?.(this.active.size ? "renting" : "online", "released");
      },
      onError: this.opts.onError,
      onOverlay: this.opts.onOverlay,
      outputs: this.opts.outputs,
      audioSink: this.opts.audioSink,
      onPresent: this.opts.onPresent,
      onPresentStop: this.opts.onPresentStop,
      onSay: this.opts.onSay,
      onPlayAudio: this.opts.onPlayAudio,
      onWhiteboard: this.opts.onWhiteboard,
      onSpeaking: this.opts.onSpeaking,
    });
    this.active.set(key, client);
    this.opts.onState?.("renting", cmd.threadId);
    void client.start();
  }
}
