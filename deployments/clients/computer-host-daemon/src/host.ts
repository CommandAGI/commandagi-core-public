import { kernelFileBroker } from "./kernel-file-broker.js";
/**
 * HostManager — the supervisor the CLI and the Electron app both drive. It owns the lifecycle of:
 *   - the "available to my own account" {@link HostClient} (direct screen share), and
 *   - the optional rental {@link StandbyLoop} (monetize: serve buyers who rent this computer).
 *
 * It builds fresh desktop adapters for each session (screen and input are the local host's computer driver, lent as
 * the `computer` hook) and reports a single coalesced status that the desktop tray renders.
 */
import {
  HostClient,
  resolveMachineKind,
  type AudioSource,
  type CaptureAdapter,
  type EdgeIntegrationProvider,
  type FileBroker,
  type FileProvider,
  type ForceSource,
  type HostCallProvider,
  type HostStatus,
  type InputAdapter,
  type OfferedFolder,
  type PointCloudSource,
  type ProcessProvider,
  type ShellProvider,
  type StructureProvider,
  type TabProvider,
  type TerminalProvider,
  type WindowProvider,
  processClockEpoch,
  StandbyLoop,
} from "@commandagi/host-core";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";
import { homedir } from "node:os";
import { DesktopComputer, type ComputerLink } from "./computer.js";
import { DesktopAudioSource } from "./adapters/audio-capture.js";
import { DesktopDepthSource } from "./adapters/depth-capture.js";
import { DesktopForceSource } from "./adapters/force-capture.js";
import { DesktopStructureProvider } from "./adapters/structure-capture.js";
import {
  ExtensionBridge,
  ExtensionBrowserClipboardProvider,
  ExtensionBrowserContextProvider,
  ExtensionTabProvider,
  ExtensionUserNotificationsProvider,
  ExtensionWhatsAppWebProvider,
} from "./extension/bridge.js";
import { registerNativeHost } from "./extension/install.js";
import { NativeSensorBridge, parseHelperSpec } from "./native/bridge.js";
import { SystemTerminals } from "./terminals.js";
import { PresentRenderer } from "./present.js";
import { DesktopAudioSink } from "./audio-sink.js";
import { DesktopOutputProvider } from "./outputs.js";
import type {
  AudioSink,
  OutputProvider,
  PortProvider,
  PrinterControl,
} from "@commandagi/host-core";
import type { HostConfig } from "./config.js";
import { LocalPortBroker } from "./ports.js";
import { LocalFileBroker, LocalHomeDriveBroker } from "./fsbroker.js";
import { buildPrinter } from "./printer.js";
import { makeDesktopEdgeIntegrations } from "./edge/embodiment-context.js";

/**
 * Locate the compiled native-messaging relay (`extension/native-host.js`) across the three ways
 * this module runs — tsc dist/, tsx on src/ (no compiled relay → registration is skipped
 * honestly), and the desktop's esbuild CJS bundle (relay is a sibling `dist/native-host.js`,
 * asar-unpacked). Mirrors window-capture.ts's helper resolution.
 */
function resolveNativeHostEntry(): string | null {
  const candidates: string[] = [];
  try {
    const url = import.meta.url;
    if (url) candidates.push(fileURLToPath(new URL("./extension/native-host.js", url)));
  } catch {
    // CJS bundle: esbuild compiles `import.meta` to {} — fall through to __dirname.
  }
  if (typeof __dirname === "string") {
    candidates.push(join(__dirname, "native-host.js"));
    candidates.push(join(__dirname, "extension", "native-host.js"));
  }
  for (const c of candidates) {
    const real = c.includes(`app.asar${sep}`)
      ? c.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
      : c;
    if (existsSync(real)) return real;
  }
  return null;
}

export interface HostState {
  available: boolean;
  monetize: boolean;
  direct: HostStatus | "off";
  rentalState: "online" | "renting" | "ended" | "error" | "off";
  activeRentals: number;
  lastError?: string;
  /** This machine's own registered embodiment id, once the direct client has connected — the id the
   *  "<user>'s <computer>" Drive mount (docs/architecture/platform/SERVERLESS_OS.md §2j) is provisioned against.
   *  Absent while `direct` isn't live. */
  embodimentId?: string;
}

type Listener = (state: HostState) => void;

/** Optional native-capability hooks an embedder (the Electron desktop app) wires in. When a hook is
 *  absent, HostManager falls back to its own cross-platform built-in (present/audio/outputs). */
export interface HostManagerHooks {
  /**
   * Render an agent's screen overlay program ({ drawing?, code?, ttlMs? }) on the real display: the local host's
   * overlay (packages/runtime/local-host/overlay.mjs). Resolves once it shows; throws why not.
   */
  onOverlay?: (program: Record<string, unknown>) => unknown;
  /** This computer's screen and input: the local host's computer driver (docs/computer-use.md). */
  computer?: ComputerLink;
  /** Present a scene on the real display (opaque). See deployments/clients/electron-desktop-app present-window. */
  onPresent?: (program: Record<string, unknown>) => void;
  onPresentStop?: (payload: Record<string, unknown>) => void;
  /** Live whiteboard op for a presented board. */
  onWhiteboard?: (payload: Record<string, unknown>) => void;
  /** Called around speaker playback (true=start, false=end) — drives a presented face's mouth. */
  onSpeaking?: (active: boolean) => void;
  /** Play audio / speak out of the machine speaker. */
  audioSink?: AudioSink;
  /** Enumerate the machine's physical outputs (displays/speakers). */
  outputs?: OutputProvider;
  /**
   * Embedder-owned edge shims, such as Electron main-process APIs. A supplied semantic integration
   * may coexist with built-in providers under the same id; binding-targeted Host routing prevents
   * grants from crossing shims. These are wired only into the owner's direct HostClient, never
   * rental standby.
   */
  edgeIntegrations?: EdgeIntegrationProvider[];
  /**
   * The commandagi workbench host this machine is (~/.commandagi/host.json `hostId`): named when the machine registers,
   * so a registration again lands on the same machine and its paired hosts find its relay route.
   */
  hostId?: string;
  /**
   * The device-network relay's calls (the workbench host's relay.mjs), served on the owner's direct (or bound) socket —
   * one platform identity and one socket per machine. Changed at run time with {@link HostManager.setHostCalls}.
   */
  hostCalls?: HostCallProvider;
}

/** This host's OS, mapped from Node's `process.platform` to the platform names the server understands.
 *  The daemon supports exactly Linux/macOS/Windows (docs/architecture/platform/HOSTS.md), so an unrecognized OS is a
 *  real error — fail loudly rather than silently claiming Linux and mis-picking the default shell. */
function hostPlatform(): "linux" | "macos" | "windows" {
  switch (process.platform) {
    case "linux":
      return "linux";
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    default:
      throw new Error(
        `CommandAGI host: unsupported OS '${process.platform}' (expected linux, darwin, or win32)`,
      );
  }
}

export class HostManager {
  private cfg: HostConfig;
  private hooks: HostManagerHooks;
  private direct: HostClient | null = null;
  /** The account key {@link direct} registered with: a sign-out (no key) or another account's key ends that share. */
  private directKey: string | undefined;
  /** A client bound to an embodiment the platform already minted (`cfg.connect`), rather than one this
   *  daemon registered. Exclusive with {@link direct}. */
  private bound: HostClient | null = null;
  /**
   * ONE CLOCK EPOCH FOR THE LIFE OF THIS DAEMON — the computer, not the client.
   *
   * `HostClient` mints an epoch per instance, and {@link reconcile} builds a NEW client on every
   * Available toggle and on every bind/unbind. The computer went nowhere across any of those, but a
   * fresh epoch says the opposite to everything downstream: the hub throws away the clock
   * correspondence it measured, and the machine's ComputerSession is declared over and another one
   * started (`packages/domain/core/src/machine-recording.ts`). The desktop, the processes and the shell
   * history are all exactly where they were, so that is a lie about the only thing the epoch means.
   *
   * A process-scoped token is the honest statement: this daemon's monotonic clock has not restarted,
   * and when it does — the daemon is restarted, or the machine reboots — the module is loaded again
   * and a genuinely new epoch is what the hub receives. `processClockEpoch()` IS that token — one per
   * JS realm — so the rental loop below shares it rather than holding a second one.
   */
  private readonly clockEpoch = processClockEpoch();
  private standby: StandbyLoop | null = null;
  private state: HostState = {
    available: false,
    monetize: false,
    direct: "off",
    rentalState: "off",
    activeRentals: 0,
  };
  private listeners = new Set<Listener>();
  /** One terminal capability + extension bridge per daemon (shared by direct + rental clients). */
  private terminals = new SystemTerminals();
  private extensionBridge: ExtensionBridge | null = null;
  private extensionUserNotifications: ExtensionUserNotificationsProvider | null = null;
  private tabBridge: TabProvider | undefined;
  private nativeHostRegistered = false;
  /** Built-in presence renderers/sinks for the bare CLI (no Electron embedder). Created on first use. */
  private presenter: PresentRenderer | null = null;
  private audioSink: DesktopAudioSink | null = null;
  private outputProvider: DesktopOutputProvider | null = null;

  constructor(cfg: HostConfig, hooks: HostManagerHooks = {}) {
    this.cfg = cfg;
    this.hooks = hooks;
  }

  /** The presence output hooks handed to each HostClient — the embedder's (Electron) when provided,
   *  else our cross-platform built-ins (native present window, shell audio, output enumeration). */
  private presence(): {
    onPresent: (p: Record<string, unknown>) => void;
    onPresentStop: (p: Record<string, unknown>) => void;
    onWhiteboard: (p: Record<string, unknown>) => void;
    onSpeaking: (active: boolean) => void;
    audioSink: AudioSink;
    outputs: OutputProvider;
  } {
    const presenter = () => (this.presenter ??= new PresentRenderer());
    return {
      onPresent: this.hooks.onPresent ?? ((program) => presenter().present(program)),
      onPresentStop: this.hooks.onPresentStop ?? (() => presenter().stop()),
      onWhiteboard: this.hooks.onWhiteboard ?? ((payload) => presenter().whiteboard(payload)),
      // While speaking, drive a presented face's mouth with a small oscillation (real amplitude would
      // need audio analysis we don't have on the shell path). The embedder can override for true visemes.
      onSpeaking: this.hooks.onSpeaking ?? ((active) => this.driveFaceMouth(active)),
      audioSink: this.hooks.audioSink ?? (this.audioSink ??= new DesktopAudioSink()),
      outputs: this.hooks.outputs ?? (this.outputProvider ??= new DesktopOutputProvider()),
    };
  }

  /** Oscillate a presented face's mouth while `active`, relax to closed when it stops. */
  private mouthTimer: ReturnType<typeof setInterval> | null = null;
  private driveFaceMouth(active: boolean): void {
    if (this.mouthTimer) {
      clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    if (!this.presenter) return;
    if (active) {
      let phase = 0;
      this.mouthTimer = setInterval(() => {
        phase += 0.6;
        this.presenter?.faceLevel(0.25 + 0.55 * Math.abs(Math.sin(phase)));
      }, 90);
    } else {
      this.presenter.faceLevel(0);
    }
  }

  getState(): HostState {
    return { ...this.state };
  }

  /**
   * Serve (or stop serving) the device-network relay's host_call on this machine's owner socket — the direct share, or
   * the bound client of an "Add a machine" binding. Never on a rental's client: a renter is not the account's host.
   */
  setHostCalls(provider: HostCallProvider | undefined): void {
    this.hooks = { ...this.hooks, hostCalls: provider };
    this.direct?.setHostCalls(provider);
    this.bound?.setHostCalls(provider);
  }

  /** The owner socket that carries the relay's calls now: live, its thread and embodiment — or null when none is live. */
  relayCarrier(): { thread: string | undefined; embodimentId: string | undefined } | null {
    const client = this.bound ?? this.direct;
    if (!client || client.getStatus() !== "live") return null;
    return { thread: client.getThreadId(), embodimentId: client.getEmbodimentId() };
  }

  /** Re-announce this machine's physical outputs to the live shared session (monitor hotplug). */
  async refreshOutputs(): Promise<void> {
    await this.direct?.refreshOutputs();
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.getState());
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<HostState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.getState());
  }

  /** Apply a config change (e.g. from the tray) and reconcile running services. A change of the named mounts reaches
   *  the live share at once: its brokers answer the new visibility, and the account's mounts follow the offers. */
  async apply(cfg: Partial<HostConfig>): Promise<void> {
    this.cfg = { ...this.cfg, ...cfg };
    await this.reconcile();
    if (cfg.namedMounts) await this.direct?.setHomeDriveBrokers(this.homeDriveBrokers(), this.offeredFolders());
  }

  /** One LocalHomeDriveBroker per configured `namedMounts` entry, keyed by mount id; undefined when there is none. */
  private homeDriveBrokers(): Map<string, FileBroker> | undefined {
    if (!this.cfg.namedMounts?.length) return undefined;
    const brokers = new Map<string, FileBroker>();
    for (const m of this.cfg.namedMounts)
      brokers.set(
        m.id,
        kernelFileBroker(new LocalHomeDriveBroker(m.visiblePaths, m.writablePaths, m.root || homedir()), m.id),
      );
    return brokers;
  }

  /**
   * The folders this device offers its account (docs/addresses.md § mounts and clones): each named mount that shows
   * something (a folder checked visible in it). It is a folder `<device>/<label>` in the account's home while it is
   * offered; a mount with nothing visible offers nothing and has no folder there.
   */
  offeredFolders(): OfferedFolder[] {
    return (this.cfg.namedMounts ?? [])
      .filter((m) => (m.visiblePaths ?? []).length > 0)
      .map((m) => ({ mountId: m.id, name: m.label }));
  }

  /**
   * Build the embodiment's capability adapters. A native {@link DesktopComputer} fills the `capture`,
   * `input`, and `windows` slots (it implements all three); the rest are per-capability providers
   * (terminals/structure/audio/…). Giving a registered desktop `input` + `windows` is what flips it
   * from "screen share" to "drivable with cloud-VM parity": the DO pushes `control` messages HostClient
   * executes here. Used for BOTH the direct share and rental sessions.
   */
  private buildAdapters(ownerDirect = false): {
    capture: CaptureAdapter;
    input: InputAdapter;
    windows: WindowProvider;
    files: FileProvider;
    fileBroker?: FileBroker;
    homeDriveBrokers?: Map<string, FileBroker>;
    shell: ShellProvider;
    processes: ProcessProvider;
    audio?: AudioSource;
    lidar?: PointCloudSource;
    force?: ForceSource;
    terminals?: TerminalProvider;
    tabBridge?: TabProvider;
    structure?: StructureProvider;
    ports?: PortProvider;
    printer?: PrinterControl;
    edgeIntegrations: EdgeIntegrationProvider[];
  } {
    const tabBridge = this.ensureExtensionBridge();
    const embeddedEdgeIntegrations = ownerDirect ? (this.hooks.edgeIntegrations ?? []) : [];
    const builtInEdgeIntegrations = [
      ...(ownerDirect ? makeDesktopEdgeIntegrations() : []),
      ...(ownerDirect && this.extensionBridge
        ? [
            new ExtensionBrowserClipboardProvider(this.extensionBridge),
            new ExtensionBrowserContextProvider(this.extensionBridge),
            new ExtensionWhatsAppWebProvider(this.extensionBridge),
            (this.extensionUserNotifications ??= new ExtensionUserNotificationsProvider(
              this.extensionBridge,
            )),
          ]
        : []),
    ];
    const adapters: {
      capture: CaptureAdapter;
      input: InputAdapter;
      windows: WindowProvider;
      files: FileProvider;
      fileBroker?: FileBroker;
      homeDriveBrokers?: Map<string, FileBroker>;
      shell: ShellProvider;
      processes: ProcessProvider;
      audio?: AudioSource;
      lidar?: PointCloudSource;
      force?: ForceSource;
      terminals?: TerminalProvider;
      tabBridge?: TabProvider;
      structure?: StructureProvider;
      ports?: PortProvider;
        printer?: PrinterControl;
      edgeIntegrations: EdgeIntegrationProvider[];
    } = ((dc: DesktopComputer) => ({
      // ONE native DesktopComputer instance fills the capture + input + window CAPABILITY slots (it
      // implements all three) — not a fat `computer` type the harness has to know about.
      capture: dc,
      input: dc,
      windows: dc,
      files: dc,
      shell: dc,
      processes: dc,
      terminals: this.terminals,
      tabBridge,
      edgeIntegrations: [...builtInEdgeIntegrations, ...embeddedEdgeIntegrations],
    }))(new DesktopComputer({ quality: this.cfg.jpegQuality, link: this.hooks.computer }));

    // Native a11y structure (DOM-eyes) for non-tab channels — capability-gated by platform; host-core
    // only calls it when answering a capture_structure request that isn't a watched tab.
    if (this.cfg.structure !== false) {
      const structure = new DesktopStructureProvider();
      if (structure.available()) adapters.structure = structure;
    }
    // Local-port broker (docs/architecture/platform/SERVERLESS_OS.md §2c): the embodiment's own dev/ ports, explicitly opted in
    // via cfg.ports. Only wired into the DIRECT (own-account) client below — never the rental standby,
    // so a marketplace renter can never reach your serial/USB hardware.
    if (this.cfg.ports?.length) adapters.ports = new LocalPortBroker(this.cfg.ports);
    // Remote-host file broker (docs/architecture/platform/NETWORK_FS.md §4b): the embodiment's own files under an explicit
    // `exports` allowlist, served on demand behind a `remote-host` Drive mount. Direct-only like `ports` —
    // a marketplace renter must never reach your disk (the StandbyLoop drops it at destructure below).
    if (this.cfg.exports?.length)
      adapters.fileBroker = kernelFileBroker(new LocalFileBroker(this.cfg.exports), "exports");
    // NAMED MOUNTS — the folders this device offers (docs/addresses.md § mounts and clones): one
    // LocalHomeDriveBroker per configured `namedMounts` entry, keyed by mount id, each default-deny until a
    // folder in it is checked visible; a mount that shows something is a folder `<device>/<label>` in the
    // account's home (`offeredFolders`, sent by the client). `apply()` reaches the live share at once.
    // Direct-only like `fileBroker`/`ports` — a marketplace renter must never reach any of them.
    const homeDriveBrokers = this.homeDriveBrokers();
    if (homeDriveBrokers) adapters.homeDriveBrokers = homeDriveBrokers;
    // 3D-printer control (docs/architecture/economy/ORG_ACTUATORS.md §5): an opted-in FDM/mock printer the host drives.
    // Direct-only, like ports — a marketplace renter must never reach your hardware. The fdm-serial
    // driver reports unavailable until serialport is installed + the printer is plugged in (host-core
    // only announces the status channel when available()), so an unconnected printer stays honest.
    if (this.cfg.printer) adapters.printer = buildPrinter(this.cfg.printer);
    // One shared native helper bridge for depth + force (spawned lazily; never blocks the loop).
    const helper = parseHelperSpec(this.cfg.nativeSensorHelper);
    const bridge = helper ? new NativeSensorBridge({ helper }) : undefined;

    // Capability-gated sensors: construct the source and attach it; host-core resolves each source's
    // `available()` (sync or async) once during the channel announce and only announces channels for
    // sources that are truly present — so a machine with no camera/mic/force embodiment offers none.
    if (this.cfg.audio === true) {
      const audio = new DesktopAudioSource({ clipMs: this.cfg.audioIntervalMs });
      if (audio.available()) adapters.audio = audio;
    }

    // Point cloud: a depth camera through the native helper, or a configured depth file/command.
    // host-core gates the announce on the source's `available()`.
    if (bridge || this.cfg.depthFile || this.cfg.depthCommand) {
      adapters.lidar = new DesktopDepthSource({
        file: this.cfg.depthFile,
        command: this.cfg.depthCommand
          ? this.cfg.depthCommand.split(/\s+/).filter(Boolean)
          : undefined,
        bridge,
      });
    }

    // Force/tactile: native helper OR a configured force file/command. host-core gates the announce
    // on `available()`, so this is only ever offered when a embodiment/source actually answers.
    if (bridge || this.cfg.forceFile || this.cfg.forceCommand) {
      adapters.force = new DesktopForceSource({
        file: this.cfg.forceFile,
        command: this.cfg.forceCommand
          ? this.cfg.forceCommand.split(/\s+/).filter(Boolean)
          : undefined,
        bridge,
      });
    }
    return adapters;
  }

  /**
   * Lazily start the companion-extension bridge (docs/architecture/platform/SURFACES.md §2b): a loopback socket the
   * native-messaging relay connects to, plus idempotent registration of the `com.commandagi.host`
   * manifest into installed browsers. Capability-gated — failures degrade to "no extension
   * transport" (stream_tab still has CDP) and surface in lastError, never crash the host.
   */
  private ensureExtensionBridge(): TabProvider | undefined {
    if (this.cfg.browserBridge === false) return undefined;
    if (!this.extensionBridge) {
      this.extensionBridge = new ExtensionBridge({
        onError: (e) => this.emit({ lastError: String(e) }),
      });
      this.extensionBridge.start();
      this.tabBridge = new ExtensionTabProvider(this.extensionBridge);
    }
    if (!this.nativeHostRegistered) {
      this.nativeHostRegistered = true; // once per process — re-registration is a restart away
      const entryPath = resolveNativeHostEntry();
      if (entryPath) {
        void registerNativeHost({
          extensionIds: this.cfg.extensionIds ?? [],
          entryPath,
        }).catch((e) => this.emit({ lastError: String(e) }));
      }
    }
    return this.tabBridge;
  }

  /**
   * The kind this host registers as.
   *
   * A daemon with a machine bolted to it is a PRINTER, a LASER or a MILL, and until the declaration
   * could say which, every one of them registered as `desktop` — landing on /app/computers with a
   * `byo.desktop` resource class while the fleet page it belonged on stayed empty. Derived from the
   * declaration rather than configured separately: `driver` + `tool` already answer it for ten of the
   * eleven controllers, and a second field would be a fact spelled twice and free to disagree.
   */
  private registerKind(): "desktop" | "printer" | "laser" | "cnc" {
    if (!this.cfg.printer?.driver) return "desktop";
    // `loadConfig` and the connect sheet both validate before this point; a hand-edited host.json has
    // not been through either, so an unresolvable declaration falls back to the machine's OWN identity
    // being unknown rather than throwing the whole daemon — the printer adapter still attaches and the
    // status channel still appears, on a row a person can see is filed wrong.
    const kind = resolveMachineKind(this.cfg.printer);
    if (!kind.ok) {
      this.emit({
        lastError: `Machine declaration does not say whether this is a printer, a laser or a mill (${this.cfg.printer.driver}) — add "machineKind" to host.json`,
      });
      return "desktop";
    }
    return kind.kind;
  }

  /** Start/stop direct sharing and the rental loop to match the current config. */
  async reconcile(): Promise<void> {
    // ── Bound run: an embodiment the platform already minted ────────────
    // The far end of "Add a machine". The sheet registered the machine and handed over its control URL
    // and embodiment-scoped token; this binds to THAT embodiment instead of registering a second one.
    // It is exclusive with the direct share on purpose — a machine that already has a row must not
    // acquire another one every time the daemon restarts.
    if (this.cfg.connect && !this.bound) {
      const { capture, input, printer, terminals, shell, processes, files, ...rest } =
        this.buildAdapters(true);
      void rest;
      this.bound = new HostClient({
        connect: this.cfg.connect,
        embodimentName: this.cfg.embodimentName,
        hostCalls: this.hooks.hostCalls,
        platform: hostPlatform(),
        clockEpoch: this.clockEpoch,
        capture,
        input,
        printer,
        terminals,
        shell,
        processes,
        files,
        frameIntervalMs: this.cfg.frameIntervalMs,
        scale: this.cfg.scale,
        onStatus: (s) => this.emit({ direct: s, embodimentId: this.cfg.connect?.embodimentId }),
        onError: (e) => this.emit({ lastError: String(e) }),
        // The local host's overlay; with none, no overlay control is declared at all.
        onOverlay: this.hooks.onOverlay,
        ...this.presence(),
      });
      this.emit({ available: true });
      await this.bound.start();
      return;
    }
    if (!this.cfg.connect && this.bound) {
      this.bound.stop();
      this.bound = null;
      this.emit({ available: false, direct: "off", embodimentId: undefined });
    }
    if (this.cfg.connect) return;

    // ── Direct "available on my account" share ──────────────────────────
    // A share belongs to the account that registered it: signed out (or signed in as another account), it stops —
    // its socket says `offline` as it closes — and a new one starts under the new key when there is one.
    if (this.direct && this.directKey !== this.cfg.apiKey) {
      this.direct.stop();
      this.direct = null;
      this.disconnectExtensionUserNotifications();
      this.emit({ available: false, direct: "off", embodimentId: undefined });
    }
    if (this.cfg.available && !this.direct) {
      if (!this.cfg.apiKey) {
        this.emit({ available: false, direct: "error", lastError: "Not signed in" });
      } else {
        const {
          capture,
          input,
          windows,
          files,
          fileBroker,
          homeDriveBrokers,
          shell,
          processes,
          audio,
          lidar,
          force,
          terminals,
          tabBridge,
          structure,
          ports,
          printer,
          edgeIntegrations,
        } = this.buildAdapters(true);
        this.directKey = this.cfg.apiKey;
        this.direct = new HostClient({
          baseUrl: this.cfg.baseUrl,
          apiKey: this.cfg.apiKey,
          clockEpoch: this.clockEpoch,
          embodimentKind: this.registerKind(),
          embodimentName: this.cfg.embodimentName,
          title: this.cfg.embodimentName,
          // One platform identity per machine: the workbench host's id, and its relay calls on this one socket.
          ...(this.hooks.hostId ? { hostId: this.hooks.hostId } : {}),
          hostCalls: this.hooks.hostCalls,
          // Report the host OS so a surface (the terminal's default shell) can pick a platform-
          // appropriate default.
          platform: hostPlatform(),
          capture,
          input,
          windows,
          files,
          fileBroker,
          homeDriveBrokers,
          offeredFolders: this.offeredFolders(),
          shell,
          processes,
          audio,
          lidar,
          force,
          terminals,
          tabBridge,
          structure,
          ports,
          printer,
          edgeIntegrations,
          audioIntervalMs: this.cfg.audioIntervalMs,
          frameIntervalMs: this.cfg.frameIntervalMs,
          scale: this.cfg.scale,
          greeting: "This computer is available on CommandAGI.",
          onStatus: (s) => this.emit({ direct: s, embodimentId: this.direct?.getEmbodimentId() }),
          onError: (e) => this.emit({ lastError: String(e) }),
          // The local host's overlay; with none, no overlay control is declared at all.
        onOverlay: this.hooks.onOverlay,
          ...this.presence(),
        });
        this.emit({ available: true });
        await this.direct.start();
      }
    } else if (!this.cfg.available && this.direct) {
      this.direct.stop();
      this.direct = null;
      this.disconnectExtensionUserNotifications();
      this.emit({ available: false, direct: "off", embodimentId: undefined });
    }

    // ── Rental standby (monetize) ───────────────────────────────────────
    if (this.cfg.monetize && this.cfg.pollUrl && this.cfg.pollToken && !this.standby) {
      this.standby = new StandbyLoop({
        pollUrl: this.cfg.pollUrl,
        token: this.cfg.pollToken,
        // The SAME epoch the direct/bound clients carry. A rental is a renter arriving on a computer
        // that was already running — not a machine coming up — so its client must not say otherwise.
        clockEpoch: this.clockEpoch,
        scale: this.cfg.scale,
        frameIntervalMs: this.cfg.frameIntervalMs,
        makeAdapters: () => this.buildAdapters(),
        onState: (rentalState) =>
          this.emit({ rentalState, activeRentals: this.standby?.activeCount ?? 0 }),
        onError: (e) => this.emit({ lastError: String(e) }),
        // The local host's overlay; with none, no overlay control is declared at all.
        onOverlay: this.hooks.onOverlay,
        ...this.presence(),
      });
      this.emit({ monetize: true });
      this.standby.start();
    } else if ((!this.cfg.monetize || !this.cfg.pollUrl) && this.standby) {
      this.standby.stop();
      this.standby = null;
      this.emit({ monetize: false, rentalState: "off", activeRentals: 0 });
    }
  }

  stop(): void {
    this.direct?.stop();
    this.bound?.stop();
    this.standby?.stop();
    this.disconnectExtensionUserNotifications();
    if (this.mouthTimer) {
      clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    this.presenter?.destroy();
    this.presenter = null;
    this.audioSink?.dispose();
    this.audioSink = null;
    this.direct = null;
    this.standby = null;
    this.extensionBridge?.stop();
    this.extensionBridge = null;
    this.extensionUserNotifications = null;
    this.tabBridge = undefined;
    this.emit({
      available: false,
      monetize: false,
      direct: "off",
      rentalState: "off",
      activeRentals: 0,
    });
  }

  /** Owner/direct-host teardown closes extension-owned notifications without leaking browser errors. */
  private disconnectExtensionUserNotifications(): void {
    const provider = this.extensionUserNotifications;
    this.extensionUserNotifications = null;
    if (provider) void provider.call("disconnect", {}).catch(() => {});
  }
}
