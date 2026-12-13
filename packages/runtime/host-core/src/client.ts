/**
 * `HostClient` — the cross-platform heart of "make this embodiment available on CommandAGI".
 *
 * It does exactly what `deployments/workloads/machines/desktop-vm-runtime/agent/main.py` and the Swift/Kotlin phone bridges do, but in
 * dependency-free TypeScript so the same code runs in a Node daemon, an Electron main process, or a
 * React Native app:
 *
 *   1. (optional) register a fresh agentless embodiment thread:  POST /embodiment-threads → POST /threads/:id/connect-embodiment
 *   2. open the AgentThread WebSocket as the runtime  (…/rt/run/:id?runtime=1&role=agent&token=…)
 *   3. announce its stream channels and go "live"
 *   4. stream frames up (from a CaptureAdapter, or pushed manually for camera hosts)
 *   5. execute inbound control actions on the embodiment (via an InputAdapter + per-capability providers)
 *
 * A DUMB EXECUTOR: it never thinks. The DO owns the agent loop and pushes `control` messages down;
 * whoever drives — a human viewer or the agent-in-the-DO — sends the same messages, so the host
 * doesn't care. Reconnects with backoff; never reaches inbound into the embodiment.
 */
import type {
  AudioSink,
  AudioSource,
  CaptureAdapter,
  EdgeIntegrationEvent,
  EdgeIntegrationProvider,
  FileBroker,
  FileProvider,
  ForceSource,
  InputAdapter,
  OutputProvider,
  PointCloudSource,
  PortProvider,
  FabCapability,
  PrinterControl,
  PrinterResult,
  PrinterStatus,
  ProcessProvider,
  RobotControlDescriptor,
  RobotDriver,
  RobotDriverDescription,
  RobotFrameReference,
  RobotJointObservation,
  ShellProvider,
  StructureProvider,
  StructureSource,
  VisualSource,
  WindowProvider,
} from "./adapters.js";
import { fabSupports } from "./adapters.js";
import type { ControlSpec, OutputSpecLite } from "./protocol.js";
import {
  KEYBOARD_PAYLOAD_SCHEMAS,
  POINTER_PAYLOAD_SCHEMAS,
  WAIT_PAYLOAD_SCHEMAS,
} from "./protocol.js";
import { mergeControlSpecs, validateControlPayload } from "./control-contract.js";
import { channelOfControl, channelOfStream } from "../../../domain/world/embodiments.js";
import { encodePush, pushJson, FRAME_MAX as HOST_FRAME_MAX } from "../../../domain/world/relay-frames.js";
import type { DeviceChannel } from "./protocol.js";

/** Attach to each announced spec the device channel it is, unless its producer already said. */
function withDeviceChannels<T extends { channel?: DeviceChannel }>(
  specs: T[],
  channelOf: (spec: T) => DeviceChannel,
): T[] {
  return specs.map((s) => (s.channel ? s : { ...s, channel: channelOf(s) }));
}
import { DEFAULT_HOME_MOUNT_ID } from "@commandagi/primitives";
import {
  edgeIntegrationById,
  edgeIntegrationOperation,
  type EdgeIntegrationBinding,
  type EdgeEgressMode,
} from "@commandagi/primitives/edge-integrations";
import { runtimeControlUrl } from "./control-url.mjs";
import { activeTabs, listTabs, TabSession, type TabProvider, type TabSurface } from "./cdp.js";

/** A tab as `list_tabs` answers it. */
type TabListingOut = { id: string; title: string; url: string; active?: boolean; channelId?: string };

/** How long an `askHuman` prompt waits for a response before resolving to "" (a embodiment raises these for
 *  human-in-the-loop confirmations; the DO owns the agent loop, not the host). */
const AGENT_PROMPT_TIMEOUT_MS = 15 * 60 * 1000;
/** How long a socket stays up before it counts as a working link and the reconnect backoff starts again from its floor. */
const STEADY_SOCKET_MS = 30_000;

/** How a runtime socket ended, in words for `lastError` (pure). */
function socketEndWords(opened: boolean, failed: string, closed?: { code?: number; reason?: string }): string {
  const how = closed?.code === 1006
    ? "1006, dropped with no close frame"
    : closed?.code !== undefined
      ? `${closed.code}${closed.reason ? ` ${closed.reason}` : ""}`
      : "";
  return `the platform's socket ${opened ? "dropped" : "did not open"}${how ? ` (${how})` : ""}${failed ? `: ${failed}` : ""}`;
}
import { activeTerminals, type TerminalProvider, type TerminalSurface } from "./terminals.js";
import { FrameGate } from "./triggers.js";
import { ROBOT_STATE_SCHEMA, RobotActionGate, robotFrameReference } from "./robot-control.js";
import {
  type ChannelSpec,
  type HostInbound,
  type HostOutbound,
  type OriginArtifact,
  type PromptKind,
  type SendableOutbound,
  type Stamp,
  dataUrl,
  parseInbound,
  toRuntimeWsUrl,
} from "./protocol.js";
import { createHostStampSource, rekeyStampSource } from "./clock.js";
import { answerClockPing, type StampSource } from "@commandagi/primitives/clock";
import { rescale } from "@commandagi/time";

/** Connection details for an already-provisioned embodiment binding (e.g. a rental connect command). */
export interface ConnectTarget {
  controlUrl: string;
  token: string;
  embodimentId?: string;
  containerId?: string;
  model?: string;
}

/** Response shape of POST /threads/:id/connect-embodiment (the fields the host needs). */
export interface ConnectEmbodimentResult extends ConnectTarget {
  embodimentId: string;
  containerId: string;
}

type SensorChannelSpec = Pick<ChannelSpec, "channelId" | "label" | "modality" | "capabilities">;
type KindedSensorChannelSpec = SensorChannelSpec & { kind: string };

/** One folder a device offers its account: the `homeDriveBrokers` entry that answers it, and its folder's name. */
export interface OfferedFolder {
  mountId: string;
  name: string;
}

export interface HostClientOptions {
  /** API base, e.g. "https://api.commandagi.com". Required when registering a fresh machine. */
  baseUrl?: string;
  /** A `cagi_…` key or OAuth access token, used to register + auth the machine. */
  apiKey?: string;
  /** Skip registration and bind to an existing thread/embodiment (rental standby path). */
  connect?: ConnectTarget;

  /** Title for the auto-created world thread. */
  title?: string;
  /** Embodiment preset to register as: "computer" (default), "phone" (a teleoperated human host),
   *  "robot" (physical robot), "simulation", "camera" (a read-only frame source — e.g. a laptop
   *  webcam or phone camera put online via the local-camera portal; it pushes frames and takes no
   *  input), or one of the three FABRICATORS ("printer" / "laser" / "cnc").
   *
   *  The fabricator kinds were missing here and the omission was not cosmetic: `connect-embodiment`
   *  has accepted all three since the fleets shipped, but a host could not ASK for one, so a daemon
   *  with a machine bolted to it registered as a `desktop` — landing on /app/computers with a
   *  `byo.desktop` resource class, while the Printers page it belonged on stayed empty. The union is
   *  the CONNECT vocabulary the route speaks, so a value here is a value there with no translation
   *  step (`simulation`→`sim` happens server-side, in `byoEmbodimentMapping`). */
  embodimentKind?:
    | "desktop"
    | "robot"
    | "phone"
    | "simulation"
    | "camera"
    | "printer"
    | "laser"
    | "cnc";
  embodimentName?: string;
  /** This host's OS, reported to the server so a surface can pick a platform-appropriate default (e.g.
   *  the terminal's default shell). The platform layer sets it from `process.platform`; absent ⇒ the
   *  server treats the embodiment as Linux. */
  platform?: "linux" | "macos" | "windows";
  /**
   * THE CLOCK EPOCH THIS MACHINE'S STATE HAS LIVED UNDER — supply it when this `HostClient` is NOT
   * the machine's lifetime.
   *
   * Absent, one is minted here, and for a host whose process IS the machine (the cloud VM runtime, a
   * phone's robot-mode screen) that is exactly right. It is wrong wherever a `HostClient` is rebuilt
   * while the thing it represents keeps running, and there are two such hosts in this repo:
   *
   *  - `deployments/clients/chrome-extension` — the MV3 service worker is restarted CONSTANTLY ("on wake is the normal
   *    path, not a special case", its own docstring) while the TAB that is the machine's screen
   *    survives untouched. The extension already persists that tab's id in `chrome.storage.local`;
   *    the epoch belongs beside it.
   *  - `deployments/clients/computer-host-daemon` — a new `HostClient` on every Available toggle and on every
   *    bind/unbind, on a computer that never went anywhere.
   *
   * A fresh epoch there is not a harmless renaming. It reads downstream as "this machine restarted",
   * which discards every clock correspondence the hub had measured AND, since 2026-09-11, ends the
   * machine's ComputerSession and starts another — so an idle browser would shatter its session into
   * dozens per hour. Hand in a token that tracks what actually survives.
   */
  clockEpoch?: string;
  /**
   * A stable hardware/install id for this embodiment. When present it's sent to
   * POST /threads/:id/connect-embodiment as `hwid`, so the server can link/reuse a persistent embodiment
   * registry row keyed by it (the daemon model — docs/architecture/economy/WORKER_MODE.md §8) rather than minting a fresh
   * thread-scoped embodiment each run. Forward-compatible: the current API ignores it for keys it
   * doesn't yet reuse, so it's always safe to send. */
  hwid?: string;
  /**
   * A commandagi workbench host's own id (~/.commandagi/host.json `hostId`). Sent to POST /embodiment-threads and
   * /connect-embodiment, so a host registering again lands on the machine it already is (one platform identity per
   * machine) and its account's other hosts find its relay route by it.
   */
  hostId?: string;
  /**
   * The device-network relay's calls (docs/commandagi.md §3): when present this host declares the one control
   * `host_call` on channel `host` and answers each with the provider's answer — so a linked workbench host serves its
   * paired hosts on this one socket. Changed at run time with {@link HostClient.setHostCalls}.
   */
  hostCalls?: HostCallProvider;

  /** The primary stream this host exposes. Defaults to a full-screen channel. */
  channel?: ChannelSpec;
  /** When provided, the client runs a capture→stream loop on `channel`. */
  capture?: CaptureAdapter;
  /** When provided, inbound control actions are executed/surfaced here. */
  input?: InputAdapter;
  /** Channel used for an encoder-capable RobotDriver's structured state (default `joints`). */
  robotStateChannel?: SensorChannelSpec;
  /** Encoder poll/publish cadence for a capable RobotDriver. Default 100 ms (10 Hz). */
  robotStateIntervalMs?: number;
  /** WINDOW capability — enumerate/capture OS windows, so a `stream_window` control can pin one window as
   *  its own live channel. A embodiment that can see its windows passes it; one that can't omits it. */
  windows?: WindowProvider;
  /** FILE capability — first-class read/write/list of the host's disk, powering the `fs_read` /
   *  `fs_write` / `fs_list` controls and `stream_file` (a live-updating file channel). A host that
   *  exposes its filesystem passes it; a phone/camera omits it. */
  files?: FileProvider;
  /** FILE BROKER capability (docs/architecture/platform/NETWORK_FS.md §4b) — the EXPORTS-SCOPED, on-demand file broker
   *  behind a `remote-host` Drive mount: structured stat/list + ranged read/tail over the host's declared
   *  `exports` allowlist, powering the `fs_stat` / `fs_ls` / `fs_read_range` / `fs_write_bytes` / `fs_tail`
   *  controls. Distinct from `files` (broad home-dir whole-file access) — a different consent boundary. */
  fileBroker?: FileBroker;
  /** NAMED-MOUNT BROKERS (docs/architecture/platform/SERVERLESS_OS.md §2j, the multi-drive model) — the on-demand
   *  brokers behind this embodiment's "<user>'s <computer>" Drive mounts: the SAME `FileBroker` shape as
   *  `fileBroker`, one entry per configured named mount (each independently rooted — the default entry at
   *  the whole OS home directory, additional ones at any folder the owner picked — and gated by that
   *  mount's own LIVE, default-deny, per-folder visibility toggle, set only from the desktop app's Drives
   *  settings tab), keyed by mount id. Powers `home_stat` / `home_ls` / `home_read_range` /
   *  `home_write_bytes` / `home_tail` — a distinct action namespace so these never collide with
   *  `fileBroker`'s `fs_*` — with a `mountId` field in the control payload selecting WHICH named mount's
   *  broker answers (absent ⇒ the default mount, so an older control payload with no `mountId` still
   *  resolves correctly). */
  homeDriveBrokers?: Map<string, FileBroker>;
  /**
   * The folders this device offers its account (docs/addresses.md § mounts and clones): each a `homeDriveBrokers`
   * entry, by its mount id, and the name its folder has in the account's home (`<device>/<name>`). Given (even
   * empty), the client sends the list to the platform each time its socket goes live and each time
   * {@link HostClient.setHomeDriveBrokers} changes it, so the platform's mounts are what the device offers now: an
   * offer withdrawn loses its mount. Sent only by a client that registered with an account key (`apiKey`).
   */
  offeredFolders?: OfferedFolder[];
  /** SHELL capability — run one-shot commands on the host, powering the `exec` control. A host that
   *  exposes its shell passes it; a phone/camera omits it. (Long/interactive commands → `terminals`.) */
  shell?: ShellProvider;
  /** PROCESS capability — spawn one program from an argv vector (+ optional stdin) with NO shell in the
   *  path, powering the `spawn` control. Strictly weaker than `shell`: a sandbox that can start a process
   *  but has no `/bin/sh` offers this and omits `shell`, and cell/code execution still works there. */
  processes?: ProcessProvider;

  /**
   * Edge-backed integration shims compiled into this host target. A browser, extension, React Native
   * app, Electron shell, Node daemon, or embedded host registers only the shims it supports. Calls
   * execute under that edge's local permission store; no credential is copied to the API Worker.
   */
  edgeIntegrations?: EdgeIntegrationProvider[];

  /** Platform terminal capability (list/attach/spawn) — powers the `stream_terminal` /
   *  `stream_terminal_attach` controls (a live terminal surface) plus human input routing. */
  terminals?: TerminalProvider;
  /** Fallback browser-tab transport (companion extension); stream_tab tries CDP first. */
  tabBridge?: TabProvider;

  /**
   * Capability-gated microphone/audio source. Announced as an `audio` channel + streamed via `data`
   * **only if** `available()` resolves truthy. Absent or unavailable ⇒ no audio channel.
   */
  audio?: AudioSource;
  /** Channel id/label for the audio stream (defaults below). */
  audioChannel?: SensorChannelSpec;
  /** Pull-and-publish interval for audio, ms. Defaults to ~1s clips. */
  audioIntervalMs?: number;

  /**
   * Capability-gated point-cloud / lidar source. Announced as a `lidar` channel + streamed via
   * `data` **only if** `available()` resolves truthy. Absent or unavailable ⇒ no lidar channel.
   */
  lidar?: PointCloudSource;
  /** Channel id/label + exact announced kind for the lidar stream. */
  lidarChannel?: KindedSensorChannelSpec;
  /** Pull-and-publish interval for lidar frames, ms. */
  lidarIntervalMs?: number;

  /**
   * Capability-gated force/tactile source (gloves, F/T sensors). Announced as a `force` channel +
   * streamed as `force-v1` JSON via `data` **only if** `available()` resolves truthy.
   */
  force?: ForceSource;
  /** Channel id/label for the force stream (defaults below). */
  forceChannel?: SensorChannelSpec;
  /** Pull-and-publish interval for force frames, ms. Defaults faster than visual (sparse + cheap). */
  forceIntervalMs?: number;

  /**
   * Capability-gated **additional visual streams** beyond the primary `channel` — e.g. a phone that
   * drives a robot publishing its screen and its other camera. Each entry is announced as its own
   * channel + streamed via `frame` **only if** its `source.available()` resolves truthy. Its open
   * `kind` is explicit, just like the primary channel. Independent of (and additive to)
   * `capture`/`pushFrame` on the primary
   * channel.
   */
  visuals?: {
    source: VisualSource;
    channel: KindedSensorChannelSpec;
  }[];
  /** Pull-and-publish interval for the extra visual sources, ms. Defaults to the primary frame rate. */
  visualIntervalMs?: number;

  /**
   * Capability-gated **compositional structure** source — the OS accessibility tree (macOS AX,
   * Windows UIA, Linux AT-SPI). Powers the on-demand `capture_structure` answering control (DOM-eyes)
   * for native desktops, the analogue of the watched-tab CDP path. Absent/unavailable ⇒ structure
   * requests for non-tab channels answer `{ ok: false }`.
   */
  structure?: StructureProvider;

  /**
   * Capability-gated **local-port broker** (docs/architecture/platform/SERVERLESS_OS.md §2c) — the transport behind the
   * embodiment's `dev/` tree. Answers `dev_ports_list`/`dev_port_open`/`dev_port_read`/`dev_port_write`
   * control actions with an `action_result`. Absent/unavailable ⇒ port requests answer `{ ok: false }`.
   */
  ports?: PortProvider;

  /**
   * Capability-gated **3D-printer control** (docs/architecture/economy/ORG_ACTUATORS.md §5) — an actuated FDM/resin
   * machine the host drives. When present and `available()` is truthy the client announces the embodiment's
   * `status` structured stream, polls {@link PrinterControl.status} onto it, and dispatches the printer
   * lifecycle verbs (`printer_start`/`printer_pause`/`printer_resume`/`printer_cancel`/`printer_home`/
   * `printer_set_temp`/`printer_status`) as answering `control` actions. The build-plate `camera` stays a
   * normal visual channel (`visuals`/`pushFrame`). Absent/unavailable ⇒ no status channel, printer verbs
   * answer `{ ok:false }`. Like `ports`, wire it only into a DIRECT (own-account) client.
   */
  printer?: PrinterControl;
  /** Channel id/label for the printer `status` stream (defaults to the ontology's `status` channel). */
  printerStatusChannel?: SensorChannelSpec;
  /** Poll-and-publish interval for printer status frames, ms. Default 2000. */
  printerStatusIntervalMs?: number;

  /**
   * Capability-gated **continuous structure streams** — each publishes its {@link StructureSource}'s
   * UI-tree snapshots as `data` (kind `"structure"`, format `structure-v1`) on `channelId`, the id of
   * the visual channel the tree describes (e.g. the phone's `"screen"`). This is the streaming dual of
   * `structure` above: the a11y tree rides alongside the frames of the same surface so consumers get
   * pixels AND structure at once. Published only while the source's `available()` is truthy and the
   * channel isn't remotely turned off. `intervalMs` defaults to {@link visualIntervalMs}/frame rate.
   */
  structureSources?: { source: StructureSource; channelId: string; intervalMs?: number }[];

  frameIntervalMs?: number;
  /** Downsample factor for captured frames, (0,1]. */
  scale?: number;
  /** Image mime for captured frames; defaults to image/jpeg. */
  frameMime?: string;
  /** Greeting posted to the thread once live. */
  greeting?: string;
  /** Reconnect on socket close. Default true; rental threads set false (close == thread over). */
  reconnect?: boolean;
  /** The first reconnect's wait in ms (doubling to 30 s). Default 1000. */
  reconnectBackoffMs?: number;

  fetchImpl?: typeof fetch;

  /**
   * Capability-gated provider of this host's physical OUTPUTS (monitors, external screens, speakers).
   * Provider rows are announced only when both the device and its corresponding renderer/audio executor
   * are live. The platform calls {@link HostClient.refreshOutputs} on hotplug. Callback-backed default
   * outputs are announced even without a provider; absent executors mean no advertised output.
   */
  outputs?: OutputProvider;
  /**
   * Capability-gated audio sink — plays `say`/`play_audio` out of a embodiment speaker. When present the
   * client drives it (and ducks the mic + signals speaking for exactly the clip duration). When absent,
   * `say`/`play_audio` fall through to the opaque {@link onSay}/{@link onPlayAudio} callbacks.
   */
  audioSink?: AudioSink;

  onStatus?: (status: HostStatus, detail?: string) => void;
  onControl?: (action: string, payload: Record<string, unknown>) => void;
  /** Fired on a `control` action of `"overlay"` — an agent painting a transparent canvas over the
   *  screen. `program` is a `@commandagi/core` OverlayProgram (typed loosely here to keep host-core
   *  dependency-free). A native host renders it on the real display; absent a renderer it's a no-op
   *  (the web viewer still composites it). */
  /** Paints an overlay program; resolves once it shows (its answer rides the action_result), throws why not. */
  onOverlay?: (program: Record<string, unknown>) => unknown;
  /** Fired on a `present` control — an agent PRESENTING a scene onto a display (opaque
   *  `@commandagi/core` PresentProgram: `{ scene, outputId?, ttlMs? }`). The native host renders it on
   *  the real display (an opaque fullscreen window); absent a renderer it's a no-op. */
  onPresent?: (program: Record<string, unknown>) => void;
  /** Fired on a `present_stop` control — hand a presented display back. `{ outputId? }`. */
  onPresentStop?: (payload: Record<string, unknown>) => void;
  /** Fired on a `say` control when no {@link audioSink} is provided — the platform speaks the text
   *  (`{ text, voice?, outputId? }`) with embodiment-local TTS. */
  onSay?: (payload: Record<string, unknown>) => void;
  /** Fired on a `play_audio` control when no {@link audioSink} is provided — the platform plays the
   *  clip (`{ url?|base64, mime?, format?, outputId? }`). */
  onPlayAudio?: (payload: Record<string, unknown>) => void;
  /** Fired on a `whiteboard` control — a live op (or full replay) for a whiteboard the host is
   *  presenting on a display (`{ boardChannelId, op?, full? }`), so a physical board updates
   *  per-stroke. The separately injected `channelId` is the declared control transport address. */
  onWhiteboard?: (payload: Record<string, unknown>) => void;
  /** Fired around speaker playback (say/play_audio): `true` when audio starts, `false` when it ends.
   *  Lets a `face` scene animate its mouth (feed `window.__faceLevel`) while the embodiment is talking. */
  onSpeaking?: (active: boolean) => void;
  /** Fired when an operator remotely turns a sensor channel on/off, so the platform UI can reflect it
   *  (e.g. stop the phone's camera preview when its `cam-head` channel is turned off). */
  onSensorState?: (channelId: string, enabled: boolean) => void;
  onUserMessage?: (text: string) => void;
  onPromptResponse?: (id: string, value: string) => void;
  /** Fired when the socket closes for good (reconnect disabled). */
  onClosed?: () => void;
  onError?: (err: unknown) => void;
}

export type HostStatus =
  | "idle"
  | "registering"
  | "connecting"
  | "live"
  | "reconnecting"
  | "stopped"
  | "error";

const DEFAULT_CHANNEL: ChannelSpec = {
  channelId: "screen",
  label: "Screen",
  kind: "screen",
  modality: "visual",
  capabilities: ["visual"],
};
const DEFAULT_AUDIO_CHANNEL = {
  channelId: "audio",
  label: "Audio",
  modality: "audio",
  capabilities: ["audio"],
};
const DEFAULT_LIDAR_CHANNEL = {
  channelId: "lidar",
  label: "LiDAR",
  kind: "lidar",
  modality: "spatial",
  capabilities: ["structured", "spatial"],
};
const DEFAULT_FORCE_CHANNEL = {
  channelId: "force",
  label: "Force",
  modality: "force",
  capabilities: ["structured"],
};
const DEFAULT_ROBOT_STATE_CHANNEL = {
  channelId: "joints",
  label: "Joints",
  modality: "state",
  capabilities: ["structured", "state"],
};
/** The printer `status` structured stream (ontology `defaultPrinterChannels` sensor id "status"). */
const DEFAULT_PRINTER_STATUS_CHANNEL = {
  channelId: "status",
  label: "Printer status",
  modality: "state",
  capabilities: ["structured", "state"],
};

// These schemas are both cognition hints and the hub's final pre-dispatch contract. Bound the fields
// whose size/range the generic action surface can safely expose; environment maps remain open because
// their keys are deliberately runtime-defined and secrets are injected by the hub, not model-authored.
const EXEC_PAYLOAD_SCHEMA = {
  exec: {
    type: "object",
    properties: {
      command: { type: "string", minLength: 1, maxLength: 131_072 },
      code: { type: "string", minLength: 1, maxLength: 131_072 },
      language: { type: "string", maxLength: 64 },
      cwd: { type: "string", maxLength: 4_096 },
      timeoutSec: { type: "number", minimum: 1, maximum: 600 },
      env: { type: "object", additionalProperties: true },
    },
    additionalProperties: false,
  },
};
const SPAWN_PAYLOAD_SCHEMA = {
  spawn: {
    type: "object",
    properties: {
      argv: {
        type: "array",
        minItems: 1,
        maxItems: 256,
        items: { type: "string", minLength: 1, maxLength: 8_192 },
      },
      stdin: { type: "string", maxLength: 1_048_576 },
      cwd: { type: "string", maxLength: 4_096 },
      timeoutSec: { type: "number", minimum: 1, maximum: 600 },
      env: { type: "object", additionalProperties: true },
    },
    required: ["argv"],
    additionalProperties: false,
  },
};
const TERMINAL_PAYLOAD_SCHEMAS = {
  stream_terminal: {
    type: "object",
    properties: {
      command: { type: "string", maxLength: 131_072 },
      script: { type: "string", maxLength: 1_048_576 },
      filename: { type: "string", maxLength: 1_024 },
      input: { type: "string", maxLength: 131_072 },
      cwd: { type: "string", maxLength: 4_096 },
      env: { type: "object", additionalProperties: true },
    },
    additionalProperties: false,
  },
  stream_terminal_attach: {
    type: "object",
    properties: { target: { type: "string", minLength: 1, maxLength: 1_024 } },
    required: ["target"],
    additionalProperties: false,
  },
};
/** An overlay is a drawing (packages/domain/core/src/overlay.ts): its op graph and the SVG the api worker rendered
 *  from it. No canvas code and no pixels; an empty payload clears. */
const OVERLAY_PAYLOAD_SCHEMAS = {
  overlay: {
    type: "object",
    properties: {
      drawing: { type: "object", additionalProperties: true },
      svg: { type: "string", maxLength: 2_000_000 },
      ttlMs: { type: "number", minimum: 0, maximum: 600_000 },
    },
    additionalProperties: false,
  },
};
const PRESENCE_PAYLOAD_SCHEMAS = {
  present: {
    type: "object",
    properties: {
      scene: { type: "object", additionalProperties: true },
      outputId: { type: "string", maxLength: 256 },
      ttlMs: { type: "number", minimum: 0, maximum: 86_400_000 },
    },
    required: ["scene"],
    additionalProperties: false,
  },
  present_stop: {
    type: "object",
    properties: { outputId: { type: "string", maxLength: 256 } },
    additionalProperties: false,
  },
  whiteboard: {
    type: "object",
    properties: {
      /** Semantic board identity. The control transport's `channelId` remains the exact declared route. */
      boardChannelId: { type: "string", minLength: 1, maxLength: 256 },
      op: { type: "object", additionalProperties: true },
      full: {
        type: "array",
        maxItems: 4_096,
        items: { type: "object", additionalProperties: true },
      },
    },
    required: ["boardChannelId"],
    additionalProperties: false,
  },
  say: {
    type: "object",
    properties: {
      text: { type: "string", minLength: 1, maxLength: 16_384 },
      voice: { type: "string", maxLength: 256 },
      outputId: { type: "string", maxLength: 256 },
      interrupt: { type: "boolean" },
    },
    required: ["text"],
    additionalProperties: false,
  },
  play_audio: {
    type: "object",
    properties: {
      url: { type: "string", maxLength: 2_097_152 },
      base64: { type: "string", maxLength: 16_777_216 },
      mime: { type: "string", maxLength: 256 },
      format: { type: "string", maxLength: 256 },
      outputId: { type: "string", maxLength: 256 },
      loop: { type: "boolean" },
      interrupt: { type: "boolean" },
    },
    additionalProperties: false,
  },
};
const ROBOT_PAYLOAD_SCHEMAS = {
  robot_action: {
    type: "object",
    properties: {
      schema: { const: "commandagi/robot-action@1" },
      robotId: { type: "string", minLength: 1, maxLength: 256 },
      actionSequence: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 },
      kind: { type: "string", enum: ["joint_pose", "joint_vector"] },
      valueSpace: { type: "string", enum: ["native", "normalized"] },
      values: {},
      basedOn: { type: "object", additionalProperties: true },
    },
    required: ["schema", "robotId", "actionSequence", "kind", "values", "basedOn"],
    additionalProperties: false,
  },
};
const DESCRIBE_PAYLOAD_SCHEMAS = {
  describe: { type: "object", additionalProperties: false },
};
const EMPTY_CONTROL_PAYLOAD = { type: "object", additionalProperties: false };
const STRUCTURE_PAYLOAD_SCHEMAS = { capture_structure: EMPTY_CONTROL_PAYLOAD };
const WINDOW_PAYLOAD_SCHEMAS = {
  stream_window: {
    type: "object",
    properties: {
      windowId: { type: "string", maxLength: 1_024 },
      match: { type: "string", maxLength: 1_024 },
    },
    additionalProperties: false,
  },
};
const FILE_PAYLOAD_SCHEMAS = {
  fs_read: {
    type: "object",
    properties: { path: { type: "string", minLength: 1, maxLength: 8_192 } },
    required: ["path"],
    additionalProperties: false,
  },
  fs_write: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, maxLength: 8_192 },
      text: { type: "string", maxLength: 1_048_576 },
    },
    required: ["path", "text"],
    additionalProperties: false,
  },
  fs_list: {
    type: "object",
    properties: { path: { type: "string", maxLength: 8_192 } },
    additionalProperties: false,
  },
  stream_file: {
    type: "object",
    properties: { path: { type: "string", minLength: 1, maxLength: 8_192 } },
    required: ["path"],
    additionalProperties: false,
  },
};
const brokerPayloadSchemas = (home: boolean) => {
  const prefix = home ? "home" : "fs";
  const mount = home ? { mountId: { type: "string", maxLength: 256 } } : {};
  const path = { type: "string", maxLength: 8_192 };
  return {
    [`${prefix}_stat`]: {
      type: "object",
      properties: { ...mount, path },
      required: ["path"],
      additionalProperties: false,
    },
    [`${prefix}_ls`]: {
      type: "object",
      properties: { ...mount, path },
      required: ["path"],
      additionalProperties: false,
    },
    [`${prefix}_read_range`]: {
      type: "object",
      properties: {
        ...mount,
        path,
        offset: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 },
        length: { type: "integer", minimum: 1, maximum: 1_048_576 },
      },
      required: ["path"],
      additionalProperties: false,
    },
    [`${prefix}_write_bytes`]: {
      type: "object",
      properties: {
        ...mount,
        path,
        base64: { type: "string", maxLength: 1_398_104 },
      },
      required: ["path", "base64"],
      additionalProperties: false,
    },
    [`${prefix}_tail`]: {
      type: "object",
      properties: {
        ...mount,
        path,
        after: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 },
        maxBytes: { type: "integer", minimum: 1, maximum: 1_048_576 },
      },
      required: ["path"],
      additionalProperties: false,
    },
  };
};
const FILE_BROKER_PAYLOAD_SCHEMAS = brokerPayloadSchemas(false);
const HOME_DRIVE_PAYLOAD_SCHEMAS = brokerPayloadSchemas(true);
const PORT_PAYLOAD_SCHEMAS = {
  dev_ports_list: EMPTY_CONTROL_PAYLOAD,
  dev_port_open: {
    type: "object",
    properties: {
      portId: { type: "string", minLength: 1, maxLength: 1_024 },
      baud: { type: "integer", minimum: 1, maximum: 100_000_000 },
    },
    required: ["portId"],
    additionalProperties: false,
  },
  dev_port_read: {
    type: "object",
    properties: {
      portId: { type: "string", minLength: 1, maxLength: 1_024 },
      maxBytes: { type: "integer", minimum: 1, maximum: 1_048_576 },
    },
    required: ["portId"],
    additionalProperties: false,
  },
  dev_port_write: {
    type: "object",
    properties: {
      portId: { type: "string", minLength: 1, maxLength: 1_024 },
      base64: { type: "string", maxLength: 1_398_104 },
      data: { type: "string", maxLength: 1_398_104 },
    },
    required: ["portId"],
    additionalProperties: false,
  },
  dev_port_close: {
    type: "object",
    properties: { portId: { type: "string", minLength: 1, maxLength: 1_024 } },
    required: ["portId"],
    additionalProperties: false,
  },
};
const EDGE_INTEGRATION_PAYLOAD_SCHEMAS = {
  edge_integrations_list: EMPTY_CONTROL_PAYLOAD,
  edge_integration_call: {
    type: "object",
    properties: {
      integration: { type: "string", minLength: 1, maxLength: 256 },
      operation: { type: "string", minLength: 1, maxLength: 256 },
      bindingId: { type: "string", maxLength: 256 },
      args: { type: "object", additionalProperties: true },
    },
    required: ["integration", "operation"],
    additionalProperties: false,
  },
};
const PRINTER_PAYLOAD_SCHEMAS = {
  printer_start: {
    type: "object",
    properties: {
      job: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 256 },
          jobId: { type: "string", minLength: 1, maxLength: 256 },
          gcode: { type: "string", maxLength: 4_194_304 },
          gcodeUrl: { type: "string", maxLength: 8_192 },
          filename: { type: "string", maxLength: 1_024 },
          bountyId: { type: "string", maxLength: 256 },
        },
        additionalProperties: false,
      },
      id: { type: "string", minLength: 1, maxLength: 256 },
      jobId: { type: "string", minLength: 1, maxLength: 256 },
      gcode: { type: "string", maxLength: 4_194_304 },
      gcodeUrl: { type: "string", maxLength: 8_192 },
      filename: { type: "string", maxLength: 1_024 },
      bountyId: { type: "string", maxLength: 256 },
    },
    additionalProperties: false,
  },
  printer_pause: { type: "object", additionalProperties: false },
  printer_resume: { type: "object", additionalProperties: false },
  printer_cancel: { type: "object", additionalProperties: false },
  printer_home: { type: "object", additionalProperties: false },
  printer_set_temp: {
    type: "object",
    properties: {
      nozzle: { type: "number", minimum: 0, maximum: 500 },
      bed: { type: "number", minimum: 0, maximum: 250 },
    },
    additionalProperties: false,
  },
  printer_set_spindle: {
    type: "object",
    properties: { rpm: { type: "number", minimum: 0, maximum: 1_000_000 } },
    required: ["rpm"],
    additionalProperties: false,
  },
  printer_set_laser: {
    type: "object",
    properties: { powerPct: { type: "number", minimum: 0, maximum: 100 } },
    required: ["powerPct"],
    additionalProperties: false,
  },
  printer_set_feed: {
    type: "object",
    properties: { percent: { type: "number", minimum: 1, maximum: 1_000 } },
    required: ["percent"],
    additionalProperties: false,
  },
  printer_status: { type: "object", additionalProperties: false },
};
/** Control verbs the DO relays to a {@link PrinterControl} (answering controls — request/response). */
const PRINTER_ACTIONS = new Set([
  "printer_start",
  "printer_pause",
  "printer_resume",
  "printer_cancel",
  "printer_home",
  "printer_set_temp",
  "printer_set_spindle",
  "printer_set_laser",
  "printer_set_feed",
  "printer_status",
]);

function uid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function numeric(v: unknown): number | undefined {
  return typeof v === "number" && isFinite(v) ? v : undefined;
}

/**
 * The `env` block of a control payload — the caller's resolved drive cascade (org ‹ user ‹ project,
 * secrets already decrypted server-side), destined to be merged OVER the host process environment by
 * whichever provider runs the work. Undefined when absent, so a provider can tell "no env supplied" from
 * "an empty env", and non-string values are dropped rather than stringified into a surprising `"[object
 * Object]"` a command would then act on.
 */
function envOf(payload: Record<string, unknown>): Record<string, string> | undefined {
  const raw = payload.env;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function monotonicMs(): number {
  return typeof globalThis.performance?.now === "function"
    ? globalThis.performance.now()
    : Date.now();
}

type ObservableRobotDriver = RobotDriver &
  Required<Pick<RobotDriver, "readJointState" | "describeRobot">>;

function observableRobot(input?: InputAdapter): ObservableRobotDriver | undefined {
  const candidate = input as Partial<RobotDriver> | undefined;
  return candidate &&
    typeof candidate.robotType === "string" &&
    typeof candidate.available === "function" &&
    typeof candidate.readJointState === "function" &&
    typeof candidate.describeRobot === "function"
    ? (candidate as ObservableRobotDriver)
    : undefined;
}

/** Estimate how long speaking `text` takes when the sink didn't report a real duration — used to duck
 *  the mic + hold the "speaking" signal. ~14 chars/sec, floored at 800ms. */
function estimateSpeakMs(text: string, known?: number): number {
  if (known && known > 0) return known;
  return Math.max(800, Math.round((text.length / 14) * 1000));
}

/** Base64-encode a UTF-8 string — works in Node/Electron (Buffer) and React Native (TextEncoder/btoa). */
function toBase64(s: string): string {
  const g = globalThis as {
    Buffer?: { from(s: string, e: string): { toString(e: string): string } };
    btoa?: (b: string) => string;
  };
  if (g.Buffer) return g.Buffer.from(s, "utf8").toString("base64");
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  if (typeof g.btoa === "function") return g.btoa(bin);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bin.length; i += 3) {
    const a = bin.charCodeAt(i);
    const b = i + 1 < bin.length ? bin.charCodeAt(i + 1) : NaN;
    const c2 = i + 2 < bin.length ? bin.charCodeAt(i + 2) : NaN;
    const n = (a << 16) | ((isNaN(b) ? 0 : b) << 8) | (isNaN(c2) ? 0 : c2);
    out +=
      chars.charAt((n >> 18) & 63) +
      chars.charAt((n >> 12) & 63) +
      (isNaN(b) ? "=" : chars.charAt((n >> 6) & 63)) +
      (isNaN(c2) ? "=" : chars.charAt(n & 63));
  }
  return out;
}

const MAX_EDGE_INTEGRATION_RESULT_BYTES = 1024 * 1024;
const MAX_EDGE_INTEGRATION_ARGS_BYTES = 64 * 1024;

/**
 * Cross the provider boundary through JSON once, both to enforce the provider contract and to strip
 * prototypes/runtime-only values before the result reaches the socket. A native shim returning a
 * cycle, bigint, or unbounded blob becomes an ordinary integration error rather than breaking the
 * host's control connection.
 */
function boundedEdgeIntegrationResult(value: unknown): unknown {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("edge_integration_result_not_serializable");
  }
  if (serialized === undefined) throw new Error("edge_integration_result_not_serializable");
  if (new TextEncoder().encode(serialized).byteLength > MAX_EDGE_INTEGRATION_RESULT_BYTES) {
    throw new Error("edge_integration_result_too_large");
  }
  return JSON.parse(serialized) as unknown;
}

/** One entry in the control SINK REGISTRY ({@link HostClient.controlSinks}) — a matcher (by action verb
 *  and/or addressed tab/terminal channel) + the hardware dispatch it drives. */
type ControlSink = {
  match: (action: string, cid: string) => boolean;
  handle: (
    msg: { action: string; requestId?: string },
    payload: Record<string, unknown>,
    cid: string,
  ) => void | Promise<void>;
};

/**
 * The device-network relay's calls, served on this host's socket (the workbench host's relay.mjs `serve`).
 *   call(payload, push)  one host_call's payload → its answer (throw to refuse; `status` on the error is kept). `push`
 *                        sends `{ type: 'host_push', stream, data }` for a stream the answer opened (`{ stream }`); a
 *                        push that carries bytes gives them apart (`bytes`), and goes as a binary frame when the
 *                        thread takes them (it answers the probe this client sends on open), else as JSON with the
 *                        bytes as base64 (relay-frames.js).
 *   closed(stream)       the platform said nobody follows that stream any more: stop pushing on it.
 */
export interface HostCallProvider {
  call(
    payload: Record<string, unknown>,
    push: (stream: string, data: unknown, bytes?: Uint8Array) => void,
  ): Promise<unknown>;
  closed?(stream: string): void;
}
/** The one control a workbench host declares for the relay (world/network.js HOST_CONTROL). */
export const HOST_CALL_CONTROL: ControlSpec = {
  channelId: "host",
  kind: "host",
  label: "this host: files and channels, for the account's paired hosts",
  actions: ["host_call"],
};

/** An executor's answer as action_result fields: a plain object's own fields (never `ok`/`error`), else none. */
function resultFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const { ok: _ok, error: _error, ...rest } = value as Record<string, unknown>;
  return rest;
}

export class HostClient {
  private opts: HostClientOptions;
  private channel: ChannelSpec;
  private ws: WebSocket | null = null;
  private target: ConnectTarget | null = null;
  private frameIntervalMs: number;
  private captureTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The polling loops run only while the socket is open, and each runs one pull at a time: a capture that hangs
   * (an `xwd` blocked on its X server, a microphone that never ends a clip) holds its loop until it settles,
   * and a tick that finds it still running starts no second one. A reconnect, a cadence change or a pull
   * outliving its socket must never start a parallel chain (docs/computer-use.md § captures).
   */
  private live = false;
  /**
   * Whether anything watches this source, as the platform link last said (`watch`). A producer captures until told
   * otherwise, so a link that never says keeps every source it has; a link that says nobody watches stops the pulls
   * instead of capturing a screen into a stream no one reads (docs/computer-use.md § captures).
   */
  private watched = true;
  private captureBusy = false;
  private readonly sensorBusy = new Set<string>();
  private stopped = false;
  private paused = false;
  private status: HostStatus = "idle";
  private backoffMs = 1000;
  /** Sockets in a row that closed without ever opening (the platform refusing this binding, or no network). */
  private unopenedCloses = 0;
  private fetchImpl: typeof fetch;

  private captureSource?: CaptureAdapter;
  private inputAdapter?: InputAdapter;
  private inputAvailable = false;
  private robotDriver?: ObservableRobotDriver;
  private robotAvailable = false;
  private robotStateTimer: ReturnType<typeof setTimeout> | null = null;
  private robotStateInFlight: Promise<boolean> | null = null;
  private latestRobotState: {
    observation: RobotJointObservation;
    reference: RobotFrameReference;
    description: RobotDriverDescription;
    receivedAtMs: number;
  } | null = null;
  private readonly robotActionGate = new RobotActionGate();
  private windows?: WindowProvider;
  private files?: FileProvider;
  private fileBroker?: FileBroker;
  private homeDriveBrokers?: Map<string, FileBroker>;
  /** The folders this device offers (options.offeredFolders, or {@link setHomeDriveBrokers}); absent: it offers none. */
  private offered?: OfferedFolder[];
  private shell?: ShellProvider;
  private processes?: ProcessProvider;
  /** Integration id → one or more target-specific shims compiled into this edge. */
  private edgeIntegrations = new Map<string, EdgeIntegrationProvider[]>();
  /** Provider teardown is terminal and must run at most once even when stop() is repeated. */
  private edgeIntegrationsDisposed = false;

  /** Every available declared event shim while the current socket is live, keyed by integration + shim. */
  private edgeIntegrationEventSources = new Map<
    string,
    {
      integration: string;
      label: string;
      shim: string;
      bindingId: string;
      events: readonly string[];
    }
  >();
  private edgeIntegrationUnsubscribers: Array<() => void> = [];
  private audioSource?: AudioSource;
  private lidarSource?: PointCloudSource;
  private forceSource?: ForceSource;
  private outputProvider?: OutputProvider;
  private audioSink?: AudioSink;
  /** Live result of the sink's availability probe; declarations never infer capability from presence. */
  private audioSinkAvailable = false;
  /** Outputs advertised on the last announce (for hotplug diffing / idempotent re-announce). */
  private announcedOutputs: OutputSpecLite[] = [];
  /** While true the audio (mic) pull is suppressed — ducked during our own speaker playback so the
   *  embodiment (and the STT service) never transcribes the agent talking to itself. */
  private micDucked = false;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;
  /** Resolved availability, computed once per connection during the channel announce. */
  private audioAvailable = false;
  private lidarAvailable = false;
  private forceAvailable = false;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;
  private lidarTimer: ReturnType<typeof setTimeout> | null = null;
  private forceTimer: ReturnType<typeof setTimeout> | null = null;
  private printerControl?: PrinterControl;
  private printerAvailable = false;
  private structureAvailable = false;
  private portsAvailable = false;
  private fileBrokerAvailable = false;
  private homeDriveAvailable = false;
  private edgeIntegrationAvailable = false;
  private printerStatusTimer: ReturnType<typeof setTimeout> | null = null;
  /** Extra visual sources (screen, secondary cameras), each with its own availability + publish timer. */
  private visualSources: {
    source: VisualSource;
    channel: { channelId: string; label: string; kind: string };
    available: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }[] = [];
  /** Continuous structure streams (a11y/UI tree), each riding a visual channel with its own timer. */
  private structureSources: {
    source: StructureSource;
    channelId: string;
    intervalMs?: number;
    available: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }[] = [];
  /** Channel ids an operator has remotely turned OFF (absent = on). Gates every outbound stream. */
  private sensorDisabled = new Set<string>();

  /** Window-scoped streams opened via a `stream_window` control: channelId → window id. Captured each
   *  tick by {@link captureWindowStreams} through the `windows` provider — a control-driven capability,
   *  independent of any agent brain. */
  private windowStreams = new Map<string, string>();
  /** Runtime-side trigger gate for every frame/data channel (docs/architecture/agents/TRIGGERS.md). */
  private frameGate = new FrameGate();
  /** Watched-file surfaces opened via a `control` stream request: channelId → path (announced as tiles). */
  private fileStreams = new Map<string, { path: string; last: string }>();
  /** Watched browser-tab surfaces (stream_tab): channelId → tab title. */
  private tabStreams = new Map<string, string>();
  /** Last full-page DOM snapshot emitted for each watched tab; pixels remain independently sampled. */
  private tabLastDom = new Map<string, string>();
  /** Live terminal surfaces opened via `stream_terminal` (spawn) / `stream_terminal_attach` (tap an
   *  existing tmux/screen session): channelId → the surface + its last-published tail + label. Polled
   *  each tick by {@link pollTerminalStreams}; a control-driven capability, no agent loop involved. */
  private terminalStreams = new Map<
    string,
    { surface: TerminalSurface; last: string; label: string }
  >();
  private terminalSpawnSeq = 0;
  /** Outstanding human prompts awaiting a response. */
  private pendingPrompts = new Map<
    string,
    { resolve: (v: string) => void; timer: ReturnType<typeof setTimeout> }
  >();
  /** The relay's calls this host answers now (options.hostCalls, or {@link setHostCalls}). */
  private hostCalls?: HostCallProvider;

  constructor(opts: HostClientOptions) {
    this.opts = opts;
    this.hostCalls = opts.hostCalls;
    // Adopt the caller's epoch, if it gave one. A field initializer cannot: `this.opts` is assigned
    // HERE, and class fields run before the constructor body. Reassigned before anything has stamped,
    // so this is still "one clock, one epoch, for the life of this client".
    if (opts.clockEpoch) this.stamps = createHostStampSource("", opts.clockEpoch);
    this.channel = opts.channel ?? DEFAULT_CHANNEL;
    this.frameIntervalMs = opts.frameIntervalMs ?? 1000;
    this.target = opts.connect ?? null;
    this.windows = opts.windows;
    this.files = opts.files;
    this.fileBroker = opts.fileBroker;
    this.homeDriveBrokers = opts.homeDriveBrokers;
    this.offered = opts.offeredFolders;
    this.shell = opts.shell;
    this.processes = opts.processes;
    for (const provider of opts.edgeIntegrations ?? []) {
      const providers = this.edgeIntegrations.get(provider.id) ?? [];
      providers.push(provider);
      this.edgeIntegrations.set(provider.id, providers);
    }
    this.captureSource = opts.capture;
    this.inputAdapter = opts.input;
    this.robotDriver = observableRobot(opts.input);
    this.audioSource = opts.audio;
    this.lidarSource = opts.lidar;
    this.forceSource = opts.force;
    this.printerControl = opts.printer;
    this.outputProvider = opts.outputs;
    this.audioSink = opts.audioSink;
    this.visualSources = (opts.visuals ?? []).map((v) => ({
      source: v.source,
      channel: v.channel,
      available: false,
      timer: null,
    }));
    this.structureSources = (opts.structureSources ?? []).map((s) => ({
      source: s.source,
      channelId: s.channelId,
      intervalMs: s.intervalMs,
      available: false,
      timer: null,
    }));
    const f = opts.fetchImpl ?? globalThis.fetch;
    if (!f) throw new Error("HostClient: no fetch implementation available");
    this.fetchImpl = f;
    this.backoffMs = opts.reconnectBackoffMs ?? 1000;
  }

  getStatus(): HostStatus {
    return this.status;
  }

  /**
   * Start or stop answering the relay's host calls on this socket (the person turned the workbench host's relay on
   * or off). The declared controls are sent again at once, so the platform routes host_call here only while it is on.
   */
  setHostCalls(provider: HostCallProvider | undefined): void {
    if (this.hostCalls === provider) return;
    this.hostCalls = provider;
    if (this.ws && this.ws.readyState === 1)
      this.send({ type: "controls", controls: withDeviceChannels(this.declaredControls(), channelOfControl) });
  }

  /** The thread this machine's socket terminates in (once registered or bound). */
  getThreadId(): string | undefined {
    const url = this.target?.controlUrl;
    const m = url ? /\/rt\/run\/([^/?#]+)/.exec(url) : null;
    return m ? decodeURIComponent(m[1]!) : undefined;
  }

  /** One push on a relay stream (to the caller that opened it; the platform answers host_stream_closed when none). */
  pushHost(stream: string, data: unknown, bytes?: Uint8Array): void {
    if (!bytes) return void this.send({ type: "host_push", stream, data });
    const meta = data as Record<string, unknown>;
    if (this.ws && this.ws.readyState === 1 && bytes.length + 512 <= HOST_FRAME_MAX)
      return void this.ws.send(encodePush(stream, meta, bytes));
    this.send({ type: "host_push", stream, data: pushJson(meta, bytes) });
  }

  getEmbodimentId(): string | undefined {
    return this.target?.embodimentId;
  }

  /**
   * The person changed which folders this device offers: the brokers that answer `home_*` and the offered list. The
   * controls are declared again and the list goes to the platform at once while the socket is live (else at the next
   * connect), so a withdrawn folder stops answering here and loses its mount there.
   */
  async setHomeDriveBrokers(brokers: Map<string, FileBroker> | undefined, offered: OfferedFolder[]): Promise<void> {
    this.homeDriveBrokers = brokers;
    this.offered = offered;
    const availability = await Promise.all([...(brokers?.values() ?? [])].map((broker) => this.probe(broker)));
    this.homeDriveAvailable = availability.some(Boolean);
    if (!this.ws || this.ws.readyState !== 1) return;
    this.send({ type: "controls", controls: withDeviceChannels(this.declaredControls(), channelOfControl) });
    await this.publishOffers();
  }

  /** Send the offered folders to the platform (`PUT /v1/drive/device-folders`). Only a client that offers folders
   *  and registered with an account key does: a bound client's key is its embodiment's, not a principal's. */
  private async publishOffers(): Promise<void> {
    const embodimentId = this.target?.embodimentId;
    if (!this.offered || !embodimentId || !this.opts.apiKey || !this.opts.baseUrl) return;
    const res = await this.fetchImpl(`${this.opts.baseUrl.replace(/\/$/, "")}/v1/drive/device-folders`, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ embodimentId, folders: this.offered }),
    });
    if (!res.ok) throw new Error(`PUT /drive/device-folders → ${res.status} ${await res.text().catch(() => "")}`);
  }

  /**
   * THIS HOST'S ONE CLOCK (docs/architecture/platform/TIME.md).
   *
   * Every channel stamps from it, which is what makes a microphone and the camera beside it directly
   * comparable — same clock id ⇒ no correspondence, no error bar. It is re-keyed (never reset) when
   * registration assigns a embodiment id: the clock did not restart, only its name changed, so stamps from
   * before and after registration remain one timeline.
   */
  private stamps = createHostStampSource("");

  /** The clock this host stamps with — surfaced so an embedder can stamp its own captures consistently. */
  getStampSource(): StampSource {
    this.syncStampIdentity();
    return this.stamps;
  }

  /** Adopt the registered embodiment id into the clock's name, keeping its epoch. Idempotent + cheap. */
  private syncStampIdentity(): void {
    const id = this.target?.embodimentId;
    if (id && this.stamps.clock.id !== `embodiment:${id}`)
      this.stamps = rekeyStampSource(this.stamps, id);
  }

  getWorldId(): string | undefined {
    return this.target?.containerId;
  }

  /** Register (if needed), connect, and begin streaming. Resolves once the socket is opening. */
  async start(): Promise<void> {
    this.stopped = false;
    if (!this.target) {
      this.setStatus("registering");
      this.target = await this.register();
    }
    this.openSocket();
  }

  /** Tear down the socket, capture loop, and agent loop. Idempotent. */
  stop(): void {
    this.stopped = true;
    this.clearCaptureTimer();
    this.clearSensorTimers();
    if (this.duckTimer) {
      clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
    for (const p of this.pendingPrompts.values()) {
      clearTimeout(p.timer);
      p.resolve("");
    }
    this.pendingPrompts.clear();
    if (this.ws) {
      // Say so before going: the platform marks the machine offline now rather than when its last frame ages out.
      if (this.ws.readyState === 1)
        try {
          this.ws.send(JSON.stringify({ type: "status", status: "offline" }));
        } catch {
          /* closing anyway */
        }
      try {
        this.ws.close();
      } catch {
        /* already closing */
      }
      this.ws = null;
    }
    void this.captureSource?.dispose?.();
    void this.inputAdapter?.dispose?.();
    void this.audioSource?.dispose?.();
    void this.lidarSource?.dispose?.();
    void this.forceSource?.dispose?.();
    void this.printerControl?.dispose?.();
    void this.outputProvider?.dispose?.();
    void this.audioSink?.dispose?.();
    for (const v of this.visualSources) void v.source.dispose?.();
    for (const s of this.structureSources) void s.source.dispose?.();
    // `stream_tab` owns an attached CDP/native-messaging transport. A stopped host must release it,
    // not leave a debugger session in the process-global routing table.
    for (const channelId of this.tabStreams.keys()) {
      const tab = activeTabs.get(channelId);
      try {
        tab?.close();
      } catch {
        /* best-effort transport teardown */
      }
      activeTabs.delete(channelId);
    }
    this.tabStreams.clear();
    this.tabLastDom.clear();
    this.disposeEdgeIntegrations();
    this.setStatus("stopped");
  }

  private disposeEdgeIntegrations(): void {
    if (this.edgeIntegrationsDisposed) return;
    this.edgeIntegrationsDisposed = true;
    const disposed = new Set<EdgeIntegrationProvider>();
    for (const providers of this.edgeIntegrations.values()) {
      for (const provider of providers) {
        if (disposed.has(provider)) continue;
        disposed.add(provider);
        try {
          const result = provider.dispose?.();
          if (result && typeof result.then === "function") {
            void result.catch((err: unknown) => this.opts.onError?.(err));
          }
        } catch (err) {
          this.opts.onError?.(err);
        }
      }
    }
  }

  /** Manually push a visual frame (camera hosts that have no CaptureAdapter). Dropped while the
   *  channel is remotely turned off, so an operator "stop camera" actually halts the phone stream. */
  pushFrame(channelId: string, url: string, w?: number, h?: number): void {
    if (!this.channelEnabled(channelId)) return;
    const kind = this.frameKind(channelId);
    if (!kind) return;
    this.send({ type: "frame", channelId, kind, url, w, h });
  }

  /** Resolve only kinds the host itself declared for this exact visual source. */
  private frameKind(channelId: string): string | null {
    if (channelId === this.channel.channelId) return this.channel.kind;
    if (this.windowStreams.has(channelId)) return "window";
    if (this.tabStreams.has(channelId)) return "tab";
    const visual = this.visualSources.find((entry) => entry.channel.channelId === channelId);
    return visual?.channel.kind ?? null;
  }

  /** Push a non-visual artifact (point cloud / splat / sensor blob). */
  pushData(channelId: string, kind: string, url: string, format?: string): void {
    this.send({ type: "data", channelId, kind, url, format });
  }

  /**
   * Publish a non-visual sensor sample on a channel. Accepts either a ready-made `url` or raw
   * `base64` bytes (inlined as a `data:` URL with `mime`). A small convenience over {@link pushData}
   * used by the sensor loops and available to callers pushing audio/lidar manually.
   */
  publishData(
    channelId: string,
    kind: string,
    sample: {
      url?: string;
      base64?: string;
      mime?: string;
      format?: string;
      stamp?: Stamp;
      summary?: string;
      origins?: Array<{
        source: { embodimentId: string; channelId: string };
        ref: string;
        seq?: number;
        at?: number;
      }>;
      /** Exact causal evidence for hub-only bounded admission; never part of the public value. */
      originArtifacts?: OriginArtifact[];
    },
  ): void {
    const url =
      sample.url ??
      (sample.base64 != null
        ? dataUrl(sample.base64, sample.mime ?? "application/octet-stream")
        : undefined);
    if (!url) return;
    this.send({
      type: "data",
      channelId,
      kind,
      url,
      format: sample.format,
      ...(sample.summary ? { summary: sample.summary } : {}),
      ...(sample.origins?.length ? { origins: sample.origins } : {}),
      ...(sample.originArtifacts?.length ? { originArtifacts: sample.originArtifacts } : {}),
      ...(sample.stamp ? { stamp: sample.stamp } : {}),
    });
  }

  /**
   * The stamp for a clip on a DENSE channel: it begins exactly where the previous clip on this channel
   * ended, counted in the signal's own samples.
   *
   * This is what makes a dropped microphone packet detectable. Stamped this way, a train of clips tiles
   * by construction, so a hole in it is a hole the source actually dropped rather than one the stamping
   * introduced — and `checkDense` reports its exact size in samples. Stamped as point samples (the
   * fallback when a source cannot say how many frames it produced), the same train is silently short and
   * every later clip sits early, until the audio visibly leads the video with nothing reporting a fault.
   */
  private denseAudioStamp(channelId: string, sampleRate: number, frames: number): Stamp {
    this.syncStampIdentity();
    // The first clip on a channel anchors to the current reading, converted into the audio timebase;
    // every later one continues from where the last ended. Anchoring each clip to a fresh reading would
    // re-introduce jitter as a fake gap.
    // Through the EXACT rescale, not `now * rate / 1e6`. That product overflows the safe-integer range
    // once a host has been up ~2 days at 48 kHz, at which point the anchor silently lands on the wrong
    // sample and every clip after it is misplaced. `rescale` carries the intermediate in a bigint and
    // throws rather than rounding.
    const startIfFirst = rescale(
      this.stamps.now(),
      { num: 1, den: 1_000_000 },
      { num: 1, den: sampleRate },
      "floor",
    );
    return this.stamps.stampContinuing(
      channelId,
      { num: 1, den: sampleRate },
      frames,
      startIfFirst,
    );
  }

  // ─── host output helpers (narration, prompts, stream registration) ─────────

  send(msg: SendableOutbound): void {
    // SOURCE SCHEDULING HAPPENS ONCE, HERE. Every visual and non-visual publisher funnels through
    // `send`, including manual phone frames, robot state, audio/lidar/force, watched files, terminals,
    // tabs, and capture loops. Keeping the gate at this boundary prevents a new modality from silently
    // bypassing periodic/on-change trigger transport just because its publisher forgot special code.
    let routed = msg;
    const now = Date.now();
    if (msg.type === "frame") {
      const decision = this.frameGate.gate(msg.channelId, msg.url, now);
      if (!decision.emit) return;
      const clean = { ...msg };
      delete clean.firedTriggerIds;
      const firedTriggerIds = [...new Set(decision.firedTriggerIds)];
      routed = {
        ...clean,
        changeScore: msg.changeScore ?? decision.score,
        ...(firedTriggerIds.length ? { firedTriggerIds } : {}),
      };
    } else if (msg.type === "data") {
      const decision = this.frameGate.gateData(msg.channelId, now, msg.url);
      if (!decision.emit) return;
      const clean = { ...msg };
      delete clean.firedTriggerIds;
      delete clean.evaluatedTriggerIds;
      const firedTriggerIds = [...new Set(decision.firedTriggerIds)];
      const evaluatedTriggerIds = [...new Set(decision.evaluatedTriggerIds)];
      routed = {
        ...clean,
        ...(firedTriggerIds.length ? { firedTriggerIds } : {}),
        ...(evaluatedTriggerIds.length
          ? {
              evaluatedTriggerIds,
            }
          : {}),
      };
    }

    // STAMP HERE, ONCE. Every `frame`/`data` leaves through this method, so minting the capture stamp in
    // one place is what guarantees the whole host shares one clock and that no call site can forget —
    // the two properties intra-embodiment alignment rests on. A publisher that knows better (an audio path
    // holding real sample counts and a real sample rate) passes its own stamp and this leaves it alone.
    const stamped: HostOutbound =
      (routed.type === "frame" || routed.type === "data") && !routed.stamp
        ? ({ ...routed, stamp: this.mintStamp(routed.channelId) } as HostOutbound)
        : (routed as HostOutbound);
    if (this.ws && this.ws.readyState === 1 /* OPEN */) {
      this.ws.send(JSON.stringify(stamped));
    }
  }

  /**
   * The default stamp for a channel that did not supply one: a POINT SAMPLE at the current reading, in
   * microseconds.
   *
   * Zero duration is the honest answer here and not a placeholder. A screen grabber knows exactly when
   * it captured and does NOT know how long that pixel state stood — the next capture might be 1 s or
   * 30 ms later, and whether the frame is taken to hold until then is a consumer's declared policy
   * (a `hold` node), never a producer's silent claim. A capture path that genuinely knows its frame
   * interval should stamp `duration` itself rather than let this default speak for it.
   */
  private mintStamp(channelId: string): Stamp {
    this.syncStampIdentity();
    return this.stamps.stampNow(channelId);
  }

  askHuman(kind: PromptKind, question: string, options: string[]): Promise<string> {
    const id = uid();
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPrompts.delete(id);
        resolve("");
      }, AGENT_PROMPT_TIMEOUT_MS);
      this.pendingPrompts.set(id, { resolve, timer });
      this.send({ type: "prompt", id, kind, question, options });
    });
  }

  setFrameIntervalMs(ms: number): void {
    // Floor at 16ms (≈60fps) so a watched/driven screen can be pushed to true video rates; ceiling 10s.
    this.frameIntervalMs = Math.max(16, Math.min(10_000, ms));
    // The capability promise is immediate: do not leave a previously scheduled slow tick pending after
    // the coordinator asks this host for a faster cadence. Sources with an explicit visualIntervalMs are
    // intentionally fixed-rate and therefore never advertise `adjustable-cadence`.
    if (this.captureTimer) this.scheduleCapture(this.frameIntervalMs);
    if (this.opts.visualIntervalMs == null) {
      this.visualSources.forEach((v, i) => {
        if (!v.available || !v.timer) return;
        clearTimeout(v.timer);
        this.scheduleVisual(i, this.frameIntervalMs);
      });
    }
  }

  /**
   * Start or stop capturing on the platform link's word that something watches this source. Stopping clears the
   * pending tick and lets a capture already in flight finish (it holds the screen's one turn) without scheduling the
   * next; starting captures at once, not one interval later, because the new watcher is looking now. The loops keep
   * their timers either way: a tick that finds nothing watched makes no capture, and the window, tab, terminal and
   * file surfaces a control opened still publish.
   */
  setWatched(watched: boolean): void {
    if (this.watched === watched) return;
    this.watched = watched;
    if (!watched) {
      this.clearCaptureTimer();
      return;
    }
    if (!this.stopped && this.live) this.scheduleCapture(0);
  }

  // ─── window + terminal streaming (control-driven capabilities) ─────────────
  // A `stream_window` / `stream_terminal` / `stream_terminal_attach` control pins ONE window or terminal
  // as its own live channel; `stream_remove` drops it. These are CAPABILITY features (they need a
  // `windows` / `terminals` provider), NOT agent-brain features — whoever sends the control (a human in
  // the preview pane, or the DO) triggers them the same way. The publishers run on the capture tick.

  /** stream_window — pin a window (by id or title match) as a `win:<id>` channel; captureWindowStreams publishes it. */
  private async handleStreamWindow(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; channelId?: string; error?: string }> {
    if (!this.windows) return { ok: false, error: "no window capability on this host" };
    const wid = String(payload.windowId ?? "");
    let win = null;
    if (wid) win = (await this.windows.listWindows()).find((w) => String(w.id) === wid) ?? null;
    if (!win) win = await this.windows.findWindow(String(payload.match ?? ""));
    if (!win) return { ok: false, error: "no_match" };
    const channelId = `win:${win.id}`;
    this.windowStreams.set(channelId, win.id);
    this.announceChannels();
    return { ok: true, channelId };
  }

  /**
   * stream_terminal (spawn) / stream_terminal_attach (tap an existing session) — register a live terminal surface.
   *
   * This is the SUPERVISOR-KERNEL entrypoint (interactive-cli + scripted agents), so it must accept the
   * same payload the Python runtime does or a native host silently becomes a weaker machine than a cloud
   * VM: `env` (the drive cascade — how a supervised CLI finds the user's own keys), `script`+`filename`
   * (a scripted kernel's Drive program, materialized to disk here), and `input` (the opening goal, typed
   * into the new terminal). See `deployments/workloads/machines/desktop-vm-runtime/agent/main.py` `stream_terminal` / `_materialize_script`.
   */
  private async handleStreamTerminal(
    spawn: boolean,
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; channelId?: string; error?: string }> {
    if (!this.opts.terminals) return { ok: false, error: "no terminal capability on this host" };
    try {
      let surface: TerminalSurface;
      let channelId: string;
      let label: string;
      if (spawn) {
        let command = String(payload.command ?? "").trim();
        // A scripted kernel sends the program CONTENT, not a command line: write it out and build the
        // command that runs it. The materialized command supersedes any `command`, exactly as on the VM.
        const script = typeof payload.script === "string" ? payload.script : "";
        if (script) {
          const materialized = await this.materializeScript(
            script,
            String(payload.filename ?? "") || "script",
          );
          if ("error" in materialized)
            return { ok: false, error: `stream_terminal: ${materialized.error}` };
          command = materialized.command;
        }
        if (!command) return { ok: false, error: "stream_terminal: no command" };
        surface = await this.opts.terminals.spawn(command, { env: envOf(payload) });
        channelId = `term:spawn:${++this.terminalSpawnSeq}`;
        label = `$ ${command}`;
        const input = typeof payload.input === "string" ? payload.input : "";
        if (input) await surface.sendText(input + "\n");
      } else {
        const target = String(payload.target ?? "").trim();
        if (!target)
          return {
            ok: false,
            error: "stream_terminal_attach: no target (list_terminals first)",
          };
        surface = await this.opts.terminals.attach(target);
        channelId = `term:${target}`;
        label = surface.info.title || target;
      }
      this.terminalStreams.set(channelId, { surface, last: "", label });
      activeTerminals.set(channelId, surface); // lets the control-router route human input to this terminal
      this.announceChannels();
      return { ok: true, channelId };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  /**
   * SCRIPTED kernel: write a Drive program to disk under the host home and return the command that runs
   * it. The interpreter is chosen by extension (.py→python3, .js/.mjs/.cjs→node, .sh/.bash/.zsh→bash),
   * else a `#!` shebang runs the file directly, else bash — the SAME table as the VM runtime's
   * `_materialize_script`, so a scripted agent behaves identically on a cloud VM and a native host.
   *
   * Materialization needs the FILE capability. A host without it says so plainly instead of falling
   * through to running the program's SOURCE as a shell command line, which would "work" just often
   * enough (a one-line `.sh`) to hide that every real program is being mangled.
   */
  private async materializeScript(
    content: string,
    filename: string,
  ): Promise<{ command: string } | { error: string }> {
    if (!this.files)
      return {
        error:
          "no file capability on this host — a scripted agent needs one to materialize its program",
      };
    const base = (filename.split(/[/\\]/).pop() || "script").replace(/[^\w.\-]/g, "_");
    const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : "";
    // Relative to the host home dir, which is what FileProvider paths are rooted at.
    const path = `.commandagi/kernel/${Date.now().toString(36)}-${base}`;
    try {
      await this.files.fsWrite(path, content);
    } catch (err) {
      return { error: `could not materialize script: ${String(err)}` };
    }
    const interp = {
      py: "python3",
      js: "node",
      mjs: "node",
      cjs: "node",
      sh: "bash",
      bash: "bash",
      zsh: "bash",
    }[ext];
    // Single-quote for POSIX; the sanitized basename above cannot contain a quote.
    const quoted = `'${path}'`;
    if (interp) return { command: `${interp} ${quoted}` };
    // No known extension: a shebang means the file knows its own interpreter, so run it directly.
    if (content.startsWith("#!")) return { command: `chmod +x ${quoted} && ${quoted}` };
    return { command: `bash ${quoted}` };
  }

  /**
   * stream_tab — pin ONE browser tab as its own live `tab:<id>` channel.
   *
   * CDP FIRST, then the provider. That order is the whole design: a Chrome already started with
   * `--remote-debugging-port` needs nothing installed, and the companion extension is the answer for
   * the browsers that were not. Both produce a {@link TabSurface}, so everything downstream — control
   * routing, `capture_structure`, the capture tick — is identical and neither transport is privileged
   * anywhere but here.
   *
   * Registering in `activeTabs` is the load-bearing line. That map is what routes a control payload
   * carrying this channelId to the TAB instead of the desktop, and what lets `capture_structure` read a
   * DOM instead of an accessibility tree. Until this handler existed nothing ever wrote to it, so the
   * whole tab plane — `tabBridge`, `tabStreams`, the `stream_tab` verb three docstrings describe as
   * live — was unreachable: a capability declared, announced, and impossible to turn on.
   */
  private async handleStreamTab(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; channelId?: string; transport?: string; title?: string; url?: string; error?: string }> {
    const wanted = String(payload.tabId ?? "");
    const match = String(payload.match ?? "").toLowerCase();
    const pick = <T extends { id: string; title: string; url: string }>(tabs: T[]): T | null => {
      if (wanted) return tabs.find((t) => t.id === wanted) ?? null;
      if (match) {
        return (
          tabs.find(
            (t) =>
              t.title.toLowerCase().includes(match) || (t.url ?? "").toLowerCase().includes(match),
          ) ?? null
        );
      }
      return tabs[0] ?? null;
    };

    // CDP.
    try {
      const targets = await listTabs();
      const target = pick(targets);
      if (target) {
        const session = new TabSession(target);
        await session.connect();
        const channelId = `tab:${target.id}`;
        activeTabs.set(channelId, session);
        this.tabStreams.set(channelId, target.title || target.url);
        this.announceChannels();
        // The tab's title and url as the browser says them: a thread names the tab its agent acted on by them.
        return { ok: true, channelId, transport: "cdp", title: target.title, url: target.url };
      }
    } catch {
      // A closed debug port is the ordinary case, not an error — fall through to the provider.
    }

    // The companion extension.
    const bridge = this.opts.tabBridge;
    if (!bridge) {
      return {
        ok: false,
        error:
          "no tab transport — start the browser with --remote-debugging-port, or install the CommandAGI extension",
      };
    }
    if (!(await bridge.available())) {
      return { ok: false, error: `tab transport "${bridge.transport}" is not connected` };
    }
    try {
      const listing = pick(await bridge.listTabs());
      if (!listing) return { ok: false, error: "no_match" };
      const surface = await bridge.attach(listing.id);
      const channelId = `tab:${listing.id}`;
      activeTabs.set(channelId, surface);
      this.tabStreams.set(channelId, listing.title || listing.url);
      this.announceChannels();
      return { ok: true, channelId, transport: bridge.transport, title: listing.title, url: listing.url };
    } catch (err) {
      return { ok: false, error: `attach failed: ${String(err)}` };
    }
  }

  /**
   * list_tabs — the browser's tabs, from the debug port when one answers, else the tab provider (the extension). Each
   * says whether the person is looking at it (`active`) and the `tab:<id>` channel it already streams on, if any.
   */
  private async listBrowserTabs(): Promise<{ ok: boolean; answer?: { tabs: TabListingOut[] }; error?: string }> {
    const shape = (t: { id: string; title: string; url: string; active?: boolean }): TabListingOut => {
      const channelId = `tab:${t.id}`;
      return { id: t.id, title: t.title, url: t.url, ...(t.active !== undefined ? { active: t.active } : {}), ...(this.tabStreams.has(channelId) ? { channelId } : {}) };
    };
    const cdp = await listTabs();
    if (cdp.length) return { ok: true, answer: { tabs: cdp.map(shape) } };
    const bridge = this.opts.tabBridge;
    if (!bridge || !(await bridge.available())) return { ok: false, error: "no tab transport is connected" };
    try {
      return { ok: true, answer: { tabs: (await bridge.listTabs()).map(shape) } };
    } catch (err) {
      return { ok: false, error: `listing tabs failed: ${String(err)}` };
    }
  }

  /** open_tab — a new background tab in the browser's own profile, streamed at once as its `tab:<id>` channel. */
  private async openBrowserTab(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; channelId?: string; transport?: string; answer?: { channelId?: string; transport?: string; title?: string; url?: string }; error?: string }> {
    const url = String(payload.url ?? "");
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: "open_tab takes an http or https url" };
    const bridge = this.opts.tabBridge;
    if (!bridge?.open) return { ok: false, error: "this host cannot open tabs" };
    try {
      const opened = await bridge.open(url);
      // The provider answers once the page has loaded (the extension's ExtensionTabs.open), so its title is the page's.
      const r = await this.handleStreamTab({ tabId: opened.id });
      return r.ok ? { ...r, answer: { channelId: r.channelId, transport: r.transport, title: r.title || opened.title, url: r.url || opened.url } } : r;
    } catch (err) {
      return { ok: false, error: `opening the tab failed: ${String(err)}` };
    }
  }

  /** stream_remove — stop a window, tab or terminal stream and re-announce. */
  private stopStream(channelId: string): boolean {
    let removed = this.windowStreams.delete(channelId);
    if (this.fileStreams.delete(channelId)) removed = true;
    const tab = activeTabs.get(channelId);
    if (tab) {
      // Close the transport as well as forgetting it: a CDP socket or a native-messaging attachment
      // left open is a debugger banner the user cannot dismiss and a tab that stays claimed.
      tab.close();
      activeTabs.delete(channelId);
      this.tabStreams.delete(channelId);
      this.tabLastDom.delete(channelId);
      removed = true;
    }
    const term = this.terminalStreams.get(channelId);
    if (term) {
      term.surface.close();
      this.terminalStreams.delete(channelId);
      activeTerminals.delete(channelId);
      removed = true;
    }
    if (removed) this.announceChannels();
    return removed;
  }

  /** stream_file — pin ONE host file as a live `file:<path>` channel; pollFileStreams republishes on change. */
  private async handleStreamFile(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; channelId?: string; error?: string }> {
    if (!this.files) return { ok: false, error: "no file capability on this host" };
    const path = String(payload.path ?? "");
    if (!path) return { ok: false, error: "stream_file: no path" };
    try {
      const content = await this.files.fsRead(path);
      const channelId = `file:${path}`;
      this.fileStreams.set(channelId, { path, last: "" });
      this.announceChannels();
      this.publishFile(channelId, path, content);
      return { ok: true, channelId };
    } catch (err) {
      return { ok: false, error: `stream_file: cannot read '${path}': ${String(err)}` };
    }
  }

  /** Re-read every watched file each tick and republish the ones that changed. */
  private async pollFileStreams(): Promise<void> {
    if (!this.files) return;
    for (const [channelId, f] of this.fileStreams) {
      try {
        const content = await this.files.fsRead(f.path);
        this.publishFile(channelId, f.path, content);
      } catch {
        // Unreadable right now (mid-write, deleted) — keep watching; next tick may recover.
      }
    }
  }

  private publishFile(channelId: string, path: string, content: string): void {
    const capped = content.length > 16_384 ? content.slice(-16_384) : content; // tail — logs grow at the end
    const fingerprint = `${content.length}:${capped.slice(0, 64)}:${capped.slice(-64)}`;
    const f = this.fileStreams.get(channelId);
    if (!f || f.last === fingerprint) return;
    f.last = fingerprint;
    const doc = {
      path,
      size: content.length,
      truncated: content.length > capped.length,
      content: capped,
      t: Date.now(),
    };
    const url =
      "data:application/json;base64," + Buffer.from(JSON.stringify(doc), "utf8").toString("base64");
    this.send({ type: "data", channelId, kind: "file", format: "file-v1", url });
  }

  /** Read every live terminal each tick; republish `term-v1` on change; drop closed ones. */
  private async pollTerminalStreams(): Promise<void> {
    for (const [channelId, t] of [...this.terminalStreams.entries()]) {
      if (t.surface.closed) {
        const finalContent = (await t.surface.read().catch(() => null)) ?? t.last;
        this.publishTerminal(channelId, t.label, finalContent, true);
        this.terminalStreams.delete(channelId);
        activeTerminals.delete(channelId);
        this.announceChannels();
        continue;
      }
      const content = await t.surface.read().catch(() => null);
      if (content == null || content === t.last) continue;
      t.last = content;
      this.publishTerminal(channelId, t.label, content, false);
    }
  }

  private publishTerminal(channelId: string, label: string, content: string, done: boolean): void {
    const doc = { command: label, content, done, t: Date.now() };
    const url =
      "data:application/json;base64," + Buffer.from(JSON.stringify(doc), "utf8").toString("base64");
    this.send({ type: "data", channelId, kind: "terminal", format: "term-v1", url });
  }

  announceChannels(): void {
    const channels: ChannelSpec[] = [
      this.captureSource
        ? {
            ...this.channel,
            capabilities: [
              ...new Set([...(this.channel.capabilities ?? []), "visual", "adjustable-cadence"]),
            ],
          }
        : this.channel,
    ];
    for (const cid of this.windowStreams.keys()) {
      channels.push({
        channelId: cid,
        label: cid.replace("win:", "Window "),
        kind: "window",
        modality: "visual",
        capabilities: ["visual", "adjustable-cadence"],
      });
    }
    for (const [cid, f] of this.fileStreams) {
      const base = f.path.split(/[\\/]/).pop() || f.path;
      channels.push({ channelId: cid, label: `File · ${base}`, kind: "file" });
    }
    for (const [cid, label] of this.tabStreams) {
      channels.push({
        channelId: cid,
        label: `Tab · ${label.slice(0, 40)}`,
        kind: "tab",
        modality: "visual",
        capabilities: ["visual", "adjustable-cadence"],
      });
    }
    for (const [cid, t] of this.terminalStreams) {
      channels.push({ channelId: cid, label: `Term · ${t.label.slice(0, 40)}`, kind: "terminal" });
    }
    const announcedIntegrationEvents = new Set<string>();
    for (const source of this.edgeIntegrationEventSources.values()) {
      if (announcedIntegrationEvents.has(source.integration)) continue;
      announcedIntegrationEvents.add(source.integration);
      channels.push({
        channelId: `integration:${source.integration}`,
        label: source.label,
        kind: "integration-event",
      });
    }
    // Capability-gated non-visual channels: announced only when the source reported available
    // (resolved in {@link resolveSensorAvailability} just before this announce on socket open).
    if (this.audioAvailable) {
      const c = this.opts.audioChannel ?? DEFAULT_AUDIO_CHANNEL;
      channels.push({
        channelId: c.channelId,
        label: c.label,
        kind: "audio",
        modality: c.modality ?? "audio",
        capabilities: c.capabilities ?? ["audio"],
      });
    }
    if (this.lidarAvailable) {
      const c = this.opts.lidarChannel ?? DEFAULT_LIDAR_CHANNEL;
      channels.push({
        channelId: c.channelId,
        label: c.label,
        kind: c.kind,
        modality: c.modality ?? "spatial",
        capabilities: c.capabilities ?? ["structured", "spatial"],
      });
    }
    if (this.forceAvailable) {
      const c = this.opts.forceChannel ?? DEFAULT_FORCE_CHANNEL;
      channels.push({
        channelId: c.channelId,
        label: c.label,
        kind: "force",
        modality: c.modality ?? "force",
        capabilities: c.capabilities ?? ["structured"],
      });
    }
    if (this.robotAvailable && this.robotDriver) {
      const c = this.opts.robotStateChannel ?? DEFAULT_ROBOT_STATE_CHANNEL;
      channels.push({
        channelId: c.channelId,
        label: c.label,
        kind: "joints",
        modality: c.modality ?? "state",
        capabilities: c.capabilities ?? ["structured", "state"],
      });
    }
    // Printer `status` structured stream (nozzle/bed temp, progress %, phase) — announced only when a
    // real printer is attached (docs/architecture/economy/ORG_ACTUATORS.md §5). The build-plate camera is a separate
    // visual channel; this is the machine-state readout the ontology's `defaultPrinterChannels` declares.
    if (this.printerAvailable) {
      const c = this.opts.printerStatusChannel ?? DEFAULT_PRINTER_STATUS_CHANNEL;
      channels.push({
        channelId: c.channelId,
        label: c.label,
        kind: "status",
        modality: c.modality ?? "state",
        capabilities: c.capabilities ?? ["structured", "state"],
      });
    }
    // Extra visual sources (screen, secondary cameras) — announced only when the source reported available.
    for (const v of this.visualSources) {
      if (v.available)
        channels.push({
          channelId: v.channel.channelId,
          label: v.channel.label,
          kind: v.channel.kind,
          modality: "visual",
          capabilities:
            this.opts.visualIntervalMs == null ? ["visual", "adjustable-cadence"] : ["visual"],
        });
    }
    // Each stream and control also names the channel of the one ontology it is (docs/devices.md § from old
    // commandagi), so a run records it without knowing this wire's kinds.
    this.send({ type: "channels", channels: withDeviceChannels(channels, channelOfStream) });
    this.send({ type: "controls", controls: withDeviceChannels(this.declaredControls(), channelOfControl) });
  }

  /**
   * Writable surfaces are runtime facts, not defaults inferred from `embodimentKind`. Only installed
   * executors and currently addressed tab/terminal surfaces appear here. The exact same address/action
   * pairs are checked by agent cognition immediately before dispatch at the hub.
   */
  private declaredControls(): ControlSpec[] {
    const controls: ControlSpec[] = [];
    const add = (spec: ControlSpec) => {
      const actions = [...new Set(spec.actions.filter((action) => action && action !== "*"))];
      if (!spec.channelId || !actions.length) return;
      controls.push({ ...spec, actions });
    };

    if (this.inputAvailable) for (const spec of this.inputAdapter?.controls ?? []) add(spec);
    if (this.hostCalls) add(HOST_CALL_CONTROL);
    if (this.shell)
      add({
        channelId: "shell",
        kind: "shell",
        label: "One-shot shell",
        actions: ["exec"],
        payloadSchema: EXEC_PAYLOAD_SCHEMA,
      });
    if (this.processes)
      add({
        channelId: "process",
        kind: "process",
        label: "Direct process",
        actions: ["spawn"],
        payloadSchema: SPAWN_PAYLOAD_SCHEMA,
      });
    if (this.opts.terminals)
      add({
        channelId: "terminal",
        kind: "terminal",
        label: "Terminal sessions",
        actions: ["stream_terminal", "stream_terminal_attach"],
        payloadSchema: TERMINAL_PAYLOAD_SCHEMAS,
      });
    if (this.opts.tabBridge)
      add({
        channelId: "tabs",
        kind: "ctrl",
        label: "Browser tab manager",
        actions: ["list_tabs", "stream_tab", ...(this.opts.tabBridge.open ? ["open_tab"] : [])],
        payloadSchema: {
          list_tabs: { type: "object", properties: {}, additionalProperties: false },
          open_tab: {
            type: "object",
            properties: { url: { type: "string", maxLength: 8_192 } },
            required: ["url"],
            additionalProperties: false,
          },
          stream_tab: {
            type: "object",
            properties: {
              tabId: { type: "string", maxLength: 1_024 },
              match: { type: "string", maxLength: 1_024 },
            },
            additionalProperties: false,
          },
        },
      });
    if (this.windows)
      add({
        channelId: "windows",
        kind: "ctrl",
        label: "Window manager",
        actions: ["stream_window"],
        payloadSchema: WINDOW_PAYLOAD_SCHEMAS,
      });
    if (this.files)
      add({
        channelId: "files",
        kind: "file",
        label: "Host files",
        actions: ["fs_read", "fs_write", "fs_list", "stream_file"],
        payloadSchema: FILE_PAYLOAD_SCHEMAS,
      });
    if (this.fileBrokerAvailable)
      add({
        channelId: "file-broker",
        kind: "file",
        label: "Exported files",
        actions: ["fs_stat", "fs_ls", "fs_read_range", "fs_write_bytes", "fs_tail"],
        payloadSchema: FILE_BROKER_PAYLOAD_SCHEMAS,
      });
    if (this.homeDriveAvailable)
      add({
        channelId: "home-drive",
        kind: "file",
        label: "Named home drives",
        actions: ["home_stat", "home_ls", "home_read_range", "home_write_bytes", "home_tail"],
        payloadSchema: HOME_DRIVE_PAYLOAD_SCHEMAS,
      });
    if (this.structureAvailable)
      add({
        channelId: this.channel.channelId,
        kind: "display",
        label: "Compositional structure",
        actions: ["capture_structure"],
        payloadSchema: STRUCTURE_PAYLOAD_SCHEMAS,
      });
    if (this.portsAvailable)
      add({
        channelId: "ports",
        kind: "ctrl",
        label: "Local ports",
        actions: [
          "dev_ports_list",
          "dev_port_open",
          "dev_port_read",
          "dev_port_write",
          "dev_port_close",
        ],
        payloadSchema: PORT_PAYLOAD_SCHEMAS,
      });
    if (this.edgeIntegrationAvailable)
      add({
        channelId: "edge",
        kind: "ctrl",
        label: "Edge integrations",
        actions: ["edge_integrations_list", "edge_integration_call"],
        payloadSchema: EDGE_INTEGRATION_PAYLOAD_SCHEMAS,
      });
    if (this.opts.onOverlay)
      add({
        channelId: "ctrl",
        kind: "ctrl",
        label: "Overlay",
        actions: ["overlay"],
        payloadSchema: OVERLAY_PAYLOAD_SCHEMAS,
      });
    const presence: string[] = [];
    if (this.opts.onPresent) presence.push("present");
    if (this.opts.onPresentStop || (this.audioSinkAvailable && this.audioSink?.stop))
      presence.push("present_stop");
    if (this.opts.onWhiteboard) presence.push("whiteboard");
    if (this.opts.onSay || this.audioSinkAvailable) presence.push("say");
    if (this.opts.onPlayAudio || this.audioSinkAvailable) presence.push("play_audio");
    if (presence.length)
      add({
        channelId: "ctrl",
        kind: "ctrl",
        label: "Presence",
        actions: presence,
        payloadSchema: Object.fromEntries(
          presence.map((action) => [
            action,
            PRESENCE_PAYLOAD_SCHEMAS[action as keyof typeof PRESENCE_PAYLOAD_SCHEMAS],
          ]),
        ),
      });
    if (this.robotAvailable && this.robotDriver)
      add({
        channelId: "ctrl",
        kind: "ctrl",
        label: "Frame-referenced robot control",
        actions: ["robot_action"],
        payloadSchema: ROBOT_PAYLOAD_SCHEMAS,
      });
    if (this.robotAvailable && this.robotDriver)
      add({
        channelId: "morphology",
        kind: "ctrl",
        label: "Live morphology",
        actions: ["describe"],
        payloadSchema: DESCRIBE_PAYLOAD_SCHEMAS,
      });
    if (this.printerAvailable && this.printerControl) {
      const actions = [
        "printer_start",
        "printer_pause",
        "printer_resume",
        "printer_cancel",
        "printer_home",
        "printer_status",
      ];
      if (fabSupports(this.printerControl, "temp") && this.printerControl.setTemp)
        actions.push("printer_set_temp");
      if (fabSupports(this.printerControl, "spindle") && this.printerControl.setSpindle)
        actions.push("printer_set_spindle");
      if (fabSupports(this.printerControl, "laser") && this.printerControl.setLaserPower)
        actions.push("printer_set_laser");
      if (fabSupports(this.printerControl, "feed_override") && this.printerControl.setFeedOverride)
        actions.push("printer_set_feed");
      add({
        channelId: "printer",
        kind: "ctrl",
        label: "Fabricator control",
        actions,
        payloadSchema: Object.fromEntries(
          actions.map((action) => [
            action,
            PRINTER_PAYLOAD_SCHEMAS[action as keyof typeof PRINTER_PAYLOAD_SCHEMAS],
          ]),
        ),
      });
    }
    for (const [channelId, tab] of activeTabs)
      add({
        channelId,
        kind: "tab",
        label: "Browser tab",
        actions: [
          "click",
          "type",
          "key",
          "scroll",
          ...(tab.captureStructure ? ["capture_structure"] : []),
          "stream_remove",
        ],
        payloadSchema: {
          click: POINTER_PAYLOAD_SCHEMAS.click,
          type: KEYBOARD_PAYLOAD_SCHEMAS.type,
          key: KEYBOARD_PAYLOAD_SCHEMAS.key,
          scroll: POINTER_PAYLOAD_SCHEMAS.scroll,
          ...(tab.captureStructure ? STRUCTURE_PAYLOAD_SCHEMAS : {}),
          stream_remove: { type: "object", additionalProperties: false },
        },
      });
    for (const channelId of this.windowStreams.keys())
      add({
        channelId,
        kind: "window",
        label: "Desktop window",
        actions: [...(this.structureAvailable ? ["capture_structure"] : []), "stream_remove"],
        payloadSchema: {
          ...(this.structureAvailable ? STRUCTURE_PAYLOAD_SCHEMAS : {}),
          stream_remove: EMPTY_CONTROL_PAYLOAD,
        },
      });
    for (const channelId of this.fileStreams.keys())
      add({
        channelId,
        kind: "file",
        label: "Watched file",
        actions: ["stream_remove"],
        payloadSchema: { stream_remove: EMPTY_CONTROL_PAYLOAD },
      });
    for (const channelId of activeTerminals.keys())
      add({
        channelId,
        kind: "terminal",
        label: "Terminal input",
        actions: ["type", "key", "stream_remove"],
        payloadSchema: {
          ...KEYBOARD_PAYLOAD_SCHEMAS,
          stream_remove: { type: "object", additionalProperties: false },
        },
      });
    const merged = mergeControlSpecs(controls);
    for (const conflict of merged.conflicts)
      this.opts.onError?.(new Error(`conflicting control schemas at '${conflict}'`));
    return merged.controls;
  }

  /**
   * Probe each capability-gated sensor source once and cache whether it's available, so the
   * subsequent {@link announceChannels} includes only sources that actually exist. Never throws —
   * a source that errors on probe is treated as unavailable.
   */
  private async resolveSensorAvailability(): Promise<void> {
    this.inputAvailable = this.inputAdapter
      ? typeof this.inputAdapter.available === "function"
        ? await this.probe(this.inputAdapter as { available(): boolean | Promise<boolean> })
        : true
      : false;
    this.audioAvailable = await this.probe(this.audioSource);
    this.audioSinkAvailable = await this.probe(this.audioSink);
    this.lidarAvailable = await this.probe(this.lidarSource);
    this.forceAvailable = await this.probe(this.forceSource);
    this.robotAvailable = await this.probe(this.robotDriver);
    this.printerAvailable = await this.probe(this.printerControl);
    this.structureAvailable = await this.probe(this.opts.structure);
    this.portsAvailable = await this.probe(this.opts.ports);
    this.fileBrokerAvailable = await this.probe(this.fileBroker);
    const homeAvailability = await Promise.all(
      [...(this.homeDriveBrokers?.values() ?? [])].map((broker) => this.probe(broker)),
    );
    this.homeDriveAvailable = homeAvailability.some(Boolean);
    const edgeAvailability = await Promise.all(
      [...this.edgeIntegrations.values()].flat().map((provider) => this.probe(provider)),
    );
    this.edgeIntegrationAvailable = edgeAvailability.some(Boolean);
    for (const v of this.visualSources) v.available = await this.probe(v.source);
    for (const s of this.structureSources) s.available = await this.probe(s.source);
  }

  private async probe(src?: { available(): boolean | Promise<boolean> }): Promise<boolean> {
    if (!src) return false;
    try {
      return !!(await src.available());
    } catch (err) {
      this.opts.onError?.(err);
      return false;
    }
  }

  // ─── registration ───────────────────────────────────────────────────────

  private async register(): Promise<ConnectEmbodimentResult> {
    const { baseUrl, apiKey } = this.opts;
    if (!baseUrl || !apiKey) {
      throw new Error(
        "HostClient: baseUrl + apiKey required to register a embodiment thread (or pass `connect`)",
      );
    }
    const thread = await this.post<{ threadId: string }>("/embodiment-threads", {
      title: this.opts.title ?? this.opts.embodimentName ?? "My computer",
      // A workbench host registering again lands on the thread its machine already lives in.
      ...(this.opts.hostId ? { hostId: this.opts.hostId } : {}),
    });
    if (!thread.threadId) throw new Error("register: no threadId returned");
    const dev = await this.post<ConnectEmbodimentResult>(
      `/threads/${thread.threadId}/connect-embodiment`,
      {
        kind: this.opts.embodimentKind ?? "desktop",
        name: this.opts.embodimentName ?? "This computer",
        // Stable per-install id so the server can reuse a persistent embodiment row (daemon model). Omitted
        // when not provided so the existing per-thread behavior is unchanged.
        ...(this.opts.hwid ? { hwid: this.opts.hwid } : {}),
        // The host OS, so a surface can pick a platform-appropriate default (the terminal's default shell).
        ...(this.opts.platform ? { platform: this.opts.platform } : {}),
        // Which workbench host this machine is: its paired hosts find its relay route by it.
        ...(this.opts.hostId ? { hostId: this.opts.hostId } : {}),
      },
    );
    if (!dev.controlUrl || !dev.token)
      throw new Error("connect-embodiment: missing controlUrl/token");
    return dev;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    // All host REST goes through the versioned API surface (/v1). `baseUrl` stays the bare worker
    // origin (callers pass e.g. https://api.commandagi.com); the realtime controlUrl is handed back
    // by connect-embodiment already versioned, so it is not built from baseUrl here.
    const res = await this.fetchImpl(`${(this.opts.baseUrl ?? "").replace(/\/$/, "")}/v1${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`POST ${path} → ${res.status} ${await res.text().catch(() => "")}`);
    }
    return (await res.json()) as T;
  }

  // ─── socket lifecycle ───────────────────────────────────────────────────

  private openSocket(): void {
    if (!this.target) throw new Error("openSocket: no connect target");
    const WS = globalThis.WebSocket;
    if (!WS) throw new Error("HostClient: no WebSocket implementation available");
    this.setStatus("connecting");
    const url = toRuntimeWsUrl(this.target.controlUrl, this.target.token);
    const ws = new WS(url);
    this.ws = ws;
    let opened = false;
    // An open is not yet a working link: a platform that accepts the socket and fails at once (its object for this
    // machine out of storage, 2026-11-03) opens and drops every socket. The backoff is reset only by a socket that
    // stayed up, so such a platform is dialled ever more slowly, not every second.
    let steady: ReturnType<typeof setTimeout> | null = null;

    ws.addEventListener("open", () => {
      opened = true;
      this.live = true;
      this.unopenedCloses = 0;
      steady = setTimeout(() => {
        if (this.ws === ws) this.backoffMs = this.opts.reconnectBackoffMs ?? 1000;
      }, STEADY_SOCKET_MS);
      (steady as { unref?: () => void }).unref?.();
      this.send({ type: "status", status: "live" });
      this.setStatus("live");
      // The platform's mounts of this device's folders follow what it offers now (an offer withdrawn while away too).
      void this.publishOffers().catch((e) => this.opts.onError?.(e));
      if (this.opts.greeting) this.send({ type: "agent_message", text: this.opts.greeting });
      // A new socket has said nothing about who watches yet: capture until this link says otherwise, and let the
      // platform say it again (it reasserts presence on a runtime connect).
      this.watched = true;
      // One substrate-neutral polling clock drives every pull-based surface: a primary camera/screen,
      // pinned windows and tabs, files, and terminals. Hosts without a desktop capture source still
      // need their other declared streams to remain live.
      this.scheduleCapture(0);
      // Probe capability-gated sensors, then announce channels (incl. audio/lidar iff available) and
      // start their publish loops. Done async so a slow probe never blocks the visual stream.
      void this.startSensors(ws);
    });

    ws.addEventListener("message", (ev: MessageEvent) => {
      const data = typeof ev.data === "string" ? ev.data : "";
      const msg = data ? parseInbound(data) : null;
      if (msg) void this.handleInbound(msg);
    });

    // A socket ends at `close` — or at `error` alone: Node 22's WebSocket reports a dial the network refuses with
    // `error` and never `close` (the ready state stays CONNECTING), so a reopen scheduled only from `close` never comes
    // and an unattended host stays offline for good after a network loss. Either event ends this socket once, and an
    // ended socket that a newer one replaced speaks for neither.
    let ended = false;
    let failed = "";
    const end = (closedByItself: boolean, closed?: { code?: number; reason?: string }) => {
      if (ended) return;
      ended = true;
      if (steady) clearTimeout(steady);
      // Say how the socket ended, in words: an ErrorEvent is no Error (String() of it is "[object ErrorEvent]"), and
      // Node's for a socket dropped with no close frame carries none, so the close code is what tells.
      if (!this.stopped && (failed || (closed?.code !== undefined && closed.code !== 1000)))
        this.opts.onError?.(new Error(socketEndWords(opened, failed, closed)));
      if (!closedByItself) {
        try {
          ws.close();
        } catch {
          /* it never opened */
        }
      }
      if (this.ws !== ws) return;
      this.ws = null;
      this.live = false;
      this.clearCaptureTimer();
      this.clearSensorTimers();
      if (this.stopped) return;
      if (this.opts.reconnect === false) {
        this.stopped = true;
        this.setStatus("stopped");
        this.opts.onClosed?.();
        return;
      }
      if (!opened) this.unopenedCloses += 1;
      this.setStatus("reconnecting");
      this.scheduleReopen();
    };
    ws.addEventListener("close", (ev: CloseEvent) => end(true, { code: ev?.code, reason: ev?.reason }));

    ws.addEventListener("error", (ev: Event) => {
      const e = ev as Event & { message?: string; error?: unknown };
      failed = e.message || (e.error instanceof Error ? e.error.message : "") || "";
      // Node fires `close` right after `error` when it has one (with the code); Node 22's refused dial has none.
      queueMicrotask(() => end(false));
    });
  }

  private scheduleReopen(): void {
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
    setTimeout(() => {
      if (!this.stopped) void this.reopen();
    }, wait);
  }

  /**
   * Open the socket again. A socket refused twice in a row may be bound to a machine the platform retired (removed,
   * or replaced by a newer registration): its token is then refused for good, and reconnecting to it would go on
   * forever. So the binding is asked about once over plain HTTP — the runtime door answers 401/403 to a refused
   * token (rt.ts decideRtRole) — and a machine this client registered registers again (a workbench host's `hostId`
   * lands it on the machine it already is, when that still exists). A binding handed in (`connect`) cannot be
   * re-registered here; it keeps reconnecting and says why. No network is not a refusal: the probe fails and the
   * socket is simply tried again.
   */
  private async reopen(): Promise<void> {
    if (this.unopenedCloses >= 2 && this.target) {
      const refused = await this.bindingRefused(this.target);
      if (this.stopped) return;
      if (refused && !this.opts.connect && this.opts.apiKey) {
        this.target = null;
        this.unopenedCloses = 0;
        try {
          this.setStatus("registering");
          this.target = await this.register();
          this.syncStampIdentity();
        } catch (e) {
          if (this.stopped) return;
          this.opts.onError?.(e);
          this.setStatus("reconnecting");
          return this.scheduleReopen();
        }
      } else if (refused) {
        this.opts.onError?.(new Error("the platform refuses this machine's binding (retired?)"));
      }
    }
    if (this.stopped) return;
    if (!this.target) return this.scheduleReopen();
    this.openSocket();
  }

  /** Whether the platform refuses this binding's token (401/403 at the runtime door, asked without upgrading). */
  private async bindingRefused(target: ConnectTarget): Promise<boolean> {
    try {
      const res = await this.fetchImpl(runtimeControlUrl(target.controlUrl, target.token), { method: "GET" });
      return res.status === 401 || res.status === 403;
    } catch {
      return false;
    }
  }

  /** Probe the shims compiled into THIS edge. Platform declarations narrow builds; probes tell truth. */
  private async listEdgeIntegrations(): Promise<{
    ok: true;
    integrations: Array<{
      id: string;
      label: string;
      available: boolean;
      shims: Array<{
        shim: string;
        bindingId: string;
        available: boolean;
        operations: readonly string[];
        events: readonly string[];
        consent?: EdgeIntegrationBinding["consent"];
        execution?: EdgeIntegrationBinding["execution"];
        runtime?: EdgeIntegrationBinding["runtime"];
      }>;
      operations: Array<{
        id: string;
        access: string;
        userInitiated: boolean;
        userPresence: boolean;
        sensitive: boolean;
        egress?: EdgeEgressMode;
      }>;
      events: string[];
    }>;
  }> {
    const integrations = [];
    for (const [id, providers] of this.edgeIntegrations) {
      const spec = edgeIntegrationById(id);
      if (!spec) continue; // A shim without a manifest is not remotely callable.
      const shims = await Promise.all(
        providers.map(async (provider) => {
          const binding = spec.bindings.find((candidate) => candidate.shim === provider.shim);
          if (!binding) {
            return {
              shim: provider.shim,
              bindingId: "",
              available: false,
              operations: [] as string[],
              events: [] as string[],
            };
          }
          try {
            return {
              shim: provider.shim,
              bindingId: binding.id,
              available: await provider.available(),
              operations: binding.operationIds,
              events: (provider.events ?? []).filter((id) => binding.eventIds.includes(id)),
              consent: binding.consent,
              execution: binding.execution,
              runtime: binding.runtime,
            };
          } catch {
            return {
              shim: provider.shim,
              bindingId: binding.id,
              available: false,
              operations: binding.operationIds,
              events: (provider.events ?? []).filter((id) => binding.eventIds.includes(id)),
              consent: binding.consent,
              execution: binding.execution,
              runtime: binding.runtime,
            };
          }
        }),
      );
      const operationIds = new Set(shims.flatMap((shim) => shim.operations));
      integrations.push({
        id,
        label: spec.label,
        available: shims.some((shim) => shim.available),
        shims,
        events: [...new Set(shims.flatMap((shim) => shim.events))],
        operations: spec.operations
          .filter((operation) => operationIds.has(operation.id))
          .map((operation) => ({
            id: operation.id,
            access: operation.access,
            userInitiated: operation.userInitiated === true,
            userPresence: operation.userPresence === true,
            sensitive: operation.sensitive === true,
            ...(operation.egress ? { egress: operation.egress } : {}),
          })),
      });
    }
    return { ok: true, integrations };
  }

  /**
   * Execute through an exact manifest binding, or infer the binding only when one available provider
   * can satisfy the operation. Multiple available shims are never resolved by registration order.
   */
  private async callEdgeIntegration(payload: Record<string, unknown>): Promise<unknown> {
    const id = typeof payload.integration === "string" ? payload.integration : "";
    const operationId = typeof payload.operation === "string" ? payload.operation : "";
    const bindingWasProvided = Object.prototype.hasOwnProperty.call(payload, "bindingId");
    const requestedBindingId =
      typeof payload.bindingId === "string" ? payload.bindingId : undefined;
    const args =
      payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
        ? (payload.args as Record<string, unknown>)
        : {};
    const spec = edgeIntegrationById(id);
    if (!spec) return { ok: false, error: "unknown_edge_integration", integration: id };
    const operation = edgeIntegrationOperation(id, operationId);
    if (!operation) {
      return {
        ok: false,
        error: "unknown_edge_integration_operation",
        integration: id,
        operation: operationId,
        supported: spec.operations.map((candidate) => candidate.id),
      };
    }

    const registeredProviders = this.edgeIntegrations.get(id) ?? [];
    const requestedBinding = bindingWasProvided
      ? spec.bindings.find((binding) => binding.id === requestedBindingId)
      : undefined;
    if (bindingWasProvided && !requestedBinding) {
      return {
        ok: false,
        error: "unknown_edge_integration_binding",
        integration: id,
        operation: operationId,
        bindingId: requestedBindingId ?? "",
      };
    }
    if (requestedBinding && !requestedBinding.operationIds.includes(operationId)) {
      return {
        ok: false,
        error: "edge_integration_operation_not_compiled",
        integration: id,
        operation: operationId,
        bindingId: requestedBinding.id,
        shim: requestedBinding.shim,
      };
    }
    const requestedProviders = requestedBinding
      ? registeredProviders.filter((provider) => provider.shim === requestedBinding.shim)
      : [];
    if (requestedBinding && requestedProviders.length === 0) {
      return {
        ok: false,
        error: "edge_integration_binding_not_compiled",
        integration: id,
        operation: operationId,
        bindingId: requestedBinding.id,
        shim: requestedBinding.shim,
      };
    }

    const requestedTarget = requestedBinding
      ? { bindingId: requestedBinding.id, shim: requestedBinding.shim }
      : {};
    // A remote agent/control call must never manufacture the foreground gesture required for an OS
    // permission sheet. The native connection UI calls its shim directly for these operations.
    if (operation.userInitiated) {
      return {
        ok: false,
        error: "user_initiated_operation_required",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }
    // Presence means a human must be verifiably at the owning edge for this action. The generic
    // remote transport has no authority to mint that proof; a local UI/provider flow may invoke the
    // native shim after satisfying its platform-specific presence check.
    if (operation.userPresence) {
      return {
        ok: false,
        error: "user_presence_required",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }
    // An operation may narrow a generally egress-capable binding. This is load-bearing for local
    // system-sheet actions such as dialing or updating an on-embodiment call directory.
    if (operation.egress === "none") {
      return {
        ok: false,
        error: "edge_integration_egress_forbidden",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }
    try {
      const serializedArgs = JSON.stringify(args);
      if (new TextEncoder().encode(serializedArgs).byteLength > MAX_EDGE_INTEGRATION_ARGS_BYTES) {
        return {
          ok: false,
          error: "edge_integration_args_too_large",
          integration: id,
          operation: operationId,
          ...requestedTarget,
        };
      }
    } catch {
      return {
        ok: false,
        error: "edge_integration_args_not_serializable",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }

    const compiledCandidates = requestedBinding
      ? requestedProviders.map((provider) => ({ provider, binding: requestedBinding }))
      : registeredProviders.flatMap((provider) => {
          const binding = spec.bindings.find((candidate) => candidate.shim === provider.shim);
          return binding?.operationIds.includes(operationId) ? [{ provider, binding }] : [];
        });
    const egressCandidates = compiledCandidates.filter(
      ({ binding }) => binding.execution.egress !== "none",
    );
    if (compiledCandidates.length > 0 && egressCandidates.length === 0) {
      return {
        ok: false,
        error: "edge_integration_egress_forbidden",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }

    const availability = await Promise.all(
      egressCandidates.map(async (candidate) => {
        try {
          return (await candidate.provider.available()) ? candidate : null;
        } catch {
          return null;
        }
      }),
    );
    const availableCandidates = availability.filter(
      (
        candidate,
      ): candidate is {
        provider: EdgeIntegrationProvider;
        binding: EdgeIntegrationBinding;
      } => candidate !== null,
    );
    const availableBindingIds = [
      ...new Set(availableCandidates.map(({ binding }) => binding.id)),
    ].sort();
    if (!requestedBinding && availableBindingIds.length > 1) {
      return {
        ok: false,
        error: "edge_integration_binding_required",
        integration: id,
        operation: operationId,
        availableBindingIds,
      };
    }

    const selected = availableCandidates[0];
    if (!selected) {
      return {
        ok: false,
        error: egressCandidates.length
          ? "edge_integration_unavailable"
          : "edge_integration_operation_not_compiled",
        integration: id,
        operation: operationId,
        ...requestedTarget,
      };
    }
    const { provider, binding } = selected;
    try {
      const result = boundedEdgeIntegrationResult(await provider.call(operationId, args));
      return {
        ok: true,
        integration: id,
        operation: operationId,
        bindingId: binding.id,
        shim: provider.shim,
        egress: operation.egress ?? binding.execution.egress,
        result,
      };
    } catch (error) {
      return {
        ok: false,
        error: "edge_integration_failed",
        integration: id,
        operation: operationId,
        bindingId: binding.id,
        shim: provider.shim,
        detail: String(error instanceof Error ? error.message : error),
      };
    }
  }

  /**
   * The control SINK REGISTRY (docs/architecture/platform/MEMBERSHIP.md §0.5) — the ordered hardware sinks a control op
   * dispatches to. Each names WHAT it matches (an action verb, or the addressed tab/terminal channel) and
   * drives ONE real surface; first match wins, else the default InputAdapter. This IS the driver boundary,
   * expressed as data — adding a peripheral registers a sink, there is no per-modality switch. (Bodies are
   * verbatim from the former control switch, so behavior is unchanged.)
   */
  private controlSinks(): ControlSink[] {
    return [
      // The device-network relay: one host_call answered by the workbench host (never the InputAdapter).
      {
        match: (a, cid) => a === "host_call" && (!cid || cid === "host") && !!this.hostCalls,
        handle: async (msg, payload) => {
          const { channelId: _address, ...call } = payload;
          const provider = this.hostCalls;
          let result: Record<string, unknown>;
          try {
            if (!provider) throw new Error("this host no longer answers host calls");
            result = {
              ok: true,
              answer: (await provider.call(call, (stream, data, bytes) => this.pushHost(stream, data, bytes))) ?? null,
            };
          } catch (err) {
            const e = err as { message?: unknown; status?: unknown };
            result = {
              ok: false,
              error: String(e?.message ?? err).slice(0, 1000),
              ...(typeof e?.status === "number" ? { status: e.status } : {}),
            };
          }
          if (msg.requestId)
            this.send({ type: "action_result", requestId: msg.requestId, action: msg.action, result });
        },
      },
      // Screen overlay → the native overlay renderer (NOT the InputAdapter, which would choke on the verb).
      {
        match: (a) => a === "overlay" && !!this.opts.onOverlay,
        handle: async (msg, payload) => {
          try {
            // The renderer answers once the overlay shows the program (or throws why it does not).
            const shown = await this.opts.onOverlay!(payload);
            this.send({ type: "actuator", action: msg.action, payload });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: true, ...resultFields(shown) },
              });
          } catch (err) {
            this.opts.onError?.(err);
            this.send({ type: "agent_message", text: `[control error] ${String(err)}` });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: false, error: String(err) },
              });
          }
        },
      },
      // Edge integrations (HealthKit, browser-local APIs, desktop SDKs, …). The API Worker knows only
      // this generic answering envelope; platform selection and permission checks stay in each shim.
      {
        match: (a) => a === "edge_integrations_list" || a === "edge_integration_call",
        handle: async (msg, payload) => {
          const result =
            msg.action === "edge_integrations_list"
              ? await this.listEdgeIntegrations()
              : await this.callEdgeIntegration(payload);
          if (msg.requestId) {
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result,
            });
          }
        },
      },
      // Presence output (present/say/play_audio/whiteboard) → the native renderer / audio sink.
      {
        match: (a) =>
          (a === "present" && !!this.opts.onPresent) ||
          (a === "present_stop" &&
            (!!this.opts.onPresentStop || (this.audioSinkAvailable && !!this.audioSink?.stop))) ||
          (a === "say" && (!!this.opts.onSay || this.audioSinkAvailable)) ||
          (a === "play_audio" && (!!this.opts.onPlayAudio || this.audioSinkAvailable)) ||
          (a === "whiteboard" && !!this.opts.onWhiteboard),
        handle: async (msg, payload) => {
          try {
            await this.handlePresence(msg.action, payload);
            this.send({ type: "actuator", action: msg.action, payload });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: true },
              });
          } catch (err) {
            this.opts.onError?.(err);
            this.send({ type: "agent_message", text: `[control error] ${String(err)}` });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: false, error: String(err) },
              });
          }
        },
      },
      // Common frame-referenced robot token → validate exact observation/freshness/replay, then use
      // the driver's existing pose seam. Never let an unvalidated token fall through as an opaque verb.
      {
        match: (a) => a === "robot_action",
        handle: (msg, payload) => {
          if (String(payload.channelId ?? "") === "ctrl")
            return this.handleRobotAction(payload, msg.requestId);
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error: "robot_action requires channelId 'ctrl'" },
            });
        },
      },
      // A descriptor is separately declared from robot actuation. The ordinary `describe` envelope and
      // this generic control form return the same live world through their respective reply envelopes.
      {
        match: (a) => a === "describe",
        handle: (msg, payload) => {
          if (String(payload.channelId ?? "") === "morphology")
            return this.answerRobotDescribe(msg.requestId, true);
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error: "describe requires channelId 'morphology'" },
            });
        },
      },
      // DOM-eyes structure request → CDP (watched tab) / native a11y provider. Answering (awaits requestId).
      {
        match: (a) => a === "capture_structure",
        handle: (msg, _payload, cid) => this.captureStructure(cid, msg.requestId),
      },
      // Pin ONE window as its own live channel (control-driven; needs the `windows` provider). Answering.
      {
        match: (a) => a === "stream_tab",
        handle: async (msg, payload) => {
          const result = await this.handleStreamTab(payload);
          if (msg.requestId) {
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: "stream_tab",
              result,
            });
          }
        },
      },
      // Every tab of the browser, which one the person looks at, and which are already channels. Answering.
      {
        match: (a) => a === "list_tabs" || a === "open_tab",
        handle: async (msg, payload) => {
          const result = msg.action === "list_tabs" ? await this.listBrowserTabs() : await this.openBrowserTab(payload);
          if (msg.requestId)
            this.send({ type: "action_result", requestId: msg.requestId, action: msg.action, result });
        },
      },
      {
        match: (a) => a === "stream_window",
        handle: async (msg, payload) => {
          const result = await this.handleStreamWindow(payload);
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: "stream_window",
              result,
            });
        },
      },
      // Spawn / attach a live terminal surface (control-driven; needs the `terminals` provider). Answering.
      {
        match: (a) => a === "stream_terminal" || a === "stream_terminal_attach",
        handle: async (msg, payload) => {
          const result =
            String(payload.channelId ?? "") === "terminal"
              ? await this.handleStreamTerminal(msg.action === "stream_terminal", payload)
              : { ok: false, error: "terminal control requires channelId 'terminal'" };
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result,
            });
        },
      },
      // First-class filesystem access (needs the `files` provider). Answering.
      {
        match: (a) => a === "fs_read" || a === "fs_write" || a === "fs_list",
        handle: async (msg, payload) => {
          let result: unknown;
          if (!this.files) {
            result = { ok: false, error: "no file capability on this host" };
          } else {
            try {
              const path = String(payload.path ?? "");
              if (msg.action === "fs_read")
                result = { ok: true, path, content: await this.files.fsRead(path) };
              else if (msg.action === "fs_write")
                result = {
                  ok: true,
                  path,
                  status: await this.files.fsWrite(path, String(payload.text ?? "")),
                };
              else result = { ok: true, path, listing: await this.files.fsList(path) };
            } catch (err) {
              result = { ok: false, error: `${msg.action} failed: ${String(err)}` };
            }
          }
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result,
            });
        },
      },
      // Exports-scoped file BROKER (docs/architecture/platform/NETWORK_FS.md §4b) — the on-demand stat/list/read/write/
      // tail behind a `remote-host` Drive mount (needs the `fileBroker` provider). Distinct consent
      // boundary from the whole-home `fs_read/fs_write/fs_list` above: a path outside the host's declared
      // `exports` answers `not_exported`. Bytes ride as base64. Answering when a requestId is present.
      {
        match: (a) =>
          a === "fs_stat" ||
          a === "fs_ls" ||
          a === "fs_read_range" ||
          a === "fs_write_bytes" ||
          a === "fs_tail",
        handle: async (msg, payload) => {
          let result: unknown;
          if (!this.fileBroker) {
            result = { ok: false, error: "no file-broker capability on this host" };
          } else {
            const path = String(payload.path ?? "");
            try {
              switch (msg.action) {
                case "fs_stat":
                  result = { ok: true, ...(await this.fileBroker.stat(path)) };
                  break;
                case "fs_ls":
                  result = { ok: true, entries: await this.fileBroker.list(path) };
                  break;
                case "fs_read_range":
                  result = {
                    ok: true,
                    ...(await this.fileBroker.read(path, {
                      offset: typeof payload.offset === "number" ? payload.offset : undefined,
                      length: typeof payload.length === "number" ? payload.length : undefined,
                    })),
                  };
                  break;
                case "fs_write_bytes": {
                  const w = await this.fileBroker.write(path, String(payload.base64 ?? ""));
                  result = { ok: true, bytes: w.bytes };
                  break;
                }
                default: // fs_tail
                  result = {
                    ok: true,
                    ...(await this.fileBroker.tail(path, {
                      after: typeof payload.after === "number" ? payload.after : undefined,
                      maxBytes: typeof payload.maxBytes === "number" ? payload.maxBytes : undefined,
                    })),
                  };
              }
            } catch (err) {
              // A broker throw carries a machine reason (not_exported / not_found / not_writable / …).
              result = { ok: false, error: String(err instanceof Error ? err.message : err) };
            }
          }
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result,
            });
        },
      },
      // NAMED-MOUNT (home-drive) brokers (docs/architecture/platform/SERVERLESS_OS.md §2j) — the SAME stat/list/ranged-
      // read/write/tail shape as the exports broker above, but each rooted at one configured mount's own
      // directory and gated by that mount's own live, default-deny, per-folder visibility toggle instead
      // of a named `exports` allowlist (needs the `homeDriveBrokers` map). A distinct action namespace so
      // these never collide with the exports broker's `fs_*`. `payload.mountId` selects WHICH configured
      // mount answers — absent ⇒ the default mount (`DEFAULT_MOUNT_ID` in config.ts), so a payload sent
      // before per-mount addressing existed still resolves correctly. Answering when a requestId is present.
      {
        match: (a) =>
          a === "home_stat" ||
          a === "home_ls" ||
          a === "home_read_range" ||
          a === "home_write_bytes" ||
          a === "home_tail",
        handle: async (msg, payload) => {
          let result: unknown;
          const mountId = String(payload.mountId ?? DEFAULT_HOME_MOUNT_ID);
          const broker = this.homeDriveBrokers?.get(mountId);
          if (!this.homeDriveBrokers || this.homeDriveBrokers.size === 0) {
            result = { ok: false, error: "no home-drive capability on this host" };
          } else if (!broker) {
            result = { ok: false, error: "unknown_mount" };
          } else {
            const path = String(payload.path ?? "");
            try {
              switch (msg.action) {
                case "home_stat":
                  result = { ok: true, ...(await broker.stat(path)) };
                  break;
                case "home_ls":
                  result = { ok: true, entries: await broker.list(path) };
                  break;
                case "home_read_range":
                  result = {
                    ok: true,
                    ...(await broker.read(path, {
                      offset: typeof payload.offset === "number" ? payload.offset : undefined,
                      length: typeof payload.length === "number" ? payload.length : undefined,
                    })),
                  };
                  break;
                case "home_write_bytes": {
                  const w = await broker.write(path, String(payload.base64 ?? ""));
                  result = { ok: true, bytes: w.bytes };
                  break;
                }
                default: // home_tail
                  result = {
                    ok: true,
                    ...(await broker.tail(path, {
                      after: typeof payload.after === "number" ? payload.after : undefined,
                      maxBytes: typeof payload.maxBytes === "number" ? payload.maxBytes : undefined,
                    })),
                  };
              }
            } catch (err) {
              result = { ok: false, error: String(err instanceof Error ? err.message : err) };
            }
          }
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result,
            });
        },
      },
      // Pin a host file as a live channel (needs the `files` provider). Answering.
      {
        match: (a) => a === "stream_file",
        handle: async (msg, payload) => {
          const result = await this.handleStreamFile(payload);
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: "stream_file",
              result,
            });
        },
      },
      // Run a one-shot shell command on the host (needs the `shell` provider). Answering when a
      // requestId is present; the DO's fire-and-forget `exec` just runs. `command` or `code` in payload.
      {
        match: (a) => a === "exec",
        handle: async (msg, payload) => {
          let result: unknown;
          if (String(payload.channelId ?? "") !== "shell") {
            result = { ok: false, error: "exec requires channelId 'shell'" };
          } else if (!this.shell) {
            result = {
              ok: false,
              error: "no shell capability on this host — use a terminal surface",
            };
          } else {
            const command = String(payload.command ?? payload.code ?? "");
            try {
              result = {
                ok: true,
                output: await this.shell.exec(command, { env: envOf(payload) }),
              };
            } catch (err) {
              result = { ok: false, error: `exec failed: ${String(err)}` };
            }
          }
          if (msg.requestId)
            this.send({ type: "action_result", requestId: msg.requestId, action: "exec", result });
        },
      },
      // Spawn ONE program from an argv vector with optional stdin — no shell (needs the `process`
      // provider). This is the shell-free path for running code: the source rides on stdin instead of
      // being embedded in shell grammar, so quoting never bites and a host with no `/bin/sh` still runs
      // it. An empty argv is the CAPABILITY PROBE: it answers immediately with ok:false rather than
      // leaving the caller to distinguish "unsupported" from "slow" by timing out. Answering.
      {
        match: (a) => a === "spawn",
        handle: async (msg, payload) => {
          let result: unknown;
          const argv = Array.isArray(payload.argv)
            ? (payload.argv as unknown[]).map(String).filter(Boolean)
            : [];
          if (String(payload.channelId ?? "") !== "process") {
            result = { ok: false, error: "spawn requires channelId 'process'" };
          } else if (!this.processes) {
            result = {
              ok: false,
              error: "no process capability on this host — use a terminal surface",
            };
          } else if (!argv.length) {
            result = { ok: false, error: "spawn needs a non-empty argv", supported: true };
          } else {
            try {
              const r = await this.processes.spawn(argv, {
                stdin: typeof payload.stdin === "string" ? payload.stdin : undefined,
                cwd: typeof payload.cwd === "string" ? payload.cwd : undefined,
                timeoutSec: typeof payload.timeoutSec === "number" ? payload.timeoutSec : undefined,
                env: envOf(payload),
              });
              result = { ok: true, output: r.output, exitCode: r.exitCode, supported: true };
            } catch (err) {
              result = {
                ok: false,
                error: `spawn failed: ${String(err instanceof Error ? err.message : err)}`,
                supported: true,
              };
            }
          }
          if (msg.requestId)
            this.send({ type: "action_result", requestId: msg.requestId, action: "spawn", result });
        },
      },
      // Stop a window/terminal/file stream. Answering.
      {
        match: (a) => a === "stream_remove",
        handle: (msg, payload, cid) => {
          const ok = this.stopStream(cid || String(payload.channelId ?? ""));
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: "stream_remove",
              result: { ok },
            });
        },
      },
      // Local dev/ port broker (SERVERLESS_OS §2c). Answering.
      {
        match: (a) =>
          a === "dev_ports_list" ||
          a === "dev_port_open" ||
          a === "dev_port_read" ||
          a === "dev_port_write" ||
          a === "dev_port_close",
        handle: (msg, payload) => this.handlePortAction(msg.action, payload, msg.requestId),
      },
      // 3D-printer lifecycle (ORG_ACTUATORS §5). Answering.
      {
        match: (a) => PRINTER_ACTIONS.has(a),
        handle: (msg, payload) => this.handlePrinterAction(msg.action, payload, msg.requestId),
      },
      // A payload addressed to a daemon-watched browser TAB → that tab over CDP.
      {
        match: (a, cid) => activeTabs.has(cid) && ["click", "type", "key", "scroll"].includes(a),
        handle: async (msg, payload, cid) => {
          try {
            await this.controlTab(activeTabs.get(cid)!, msg.action, payload);
            this.send({ type: "actuator", action: msg.action, payload });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: true },
              });
          } catch (err) {
            this.opts.onError?.(err);
            this.send({ type: "agent_message", text: `[control error] ${String(err)}` });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: false, error: String(err) },
              });
          }
        },
      },
      // Input addressed to a live TERMINAL surface → its send mechanism (tmux send-keys / screen / stdin).
      {
        match: (a, cid) => activeTerminals.has(cid) && (a === "type" || a === "key"),
        handle: async (msg, payload, cid) => {
          try {
            await this.controlTerminal(activeTerminals.get(cid)!, msg.action, payload);
            this.send({ type: "actuator", action: msg.action, payload });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: true },
              });
          } catch (err) {
            this.opts.onError?.(err);
            this.send({ type: "agent_message", text: `[control error] ${String(err)}` });
            if (msg.requestId)
              this.send({
                type: "action_result",
                requestId: msg.requestId,
                action: msg.action,
                result: { ok: false, error: String(err) },
              });
          }
        },
      },
    ];
  }

  private async handleInbound(msg: HostInbound): Promise<void> {
    switch (msg.type) {
      case "control": {
        // A control the driver session declared; this host dispatches it to hardware. The dispatch is a
        // data-driven SINK REGISTRY ({@link controlSinks}), NOT a hardcoded
        // display/say/control/actuator taxonomy (that abstraction is deleted upstream): each sink names WHAT
        // it matches (an action verb, or the addressed tab/terminal channel) and drives ONE real hardware
        // surface. The registry is the honest driver boundary — a robot joint command and a TTS clip differ
        // at the SINK, not in the file model — and the default sink is the InputAdapter (pointer/keyboard/
        // robot joints). Adding a peripheral = registering a sink; there is no per-modality switch.
        const rawPayload = (msg.payload ?? {}) as Record<string, unknown>;
        const payloadChannelId = String(rawPayload.channelId ?? "");
        const cid = String(msg.channelId ?? payloadChannelId);
        if (msg.channelId && payloadChannelId && msg.channelId !== payloadChannelId) {
          const error = `control address mismatch ('${msg.channelId}' != '${payloadChannelId}')`;
          this.opts.onError?.(new Error(error));
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error },
            });
          break;
        }
        const payload = { ...rawPayload, channelId: cid };
        const declared = this.declaredControls().find(
          (spec) => spec.channelId === cid && spec.actions.includes(msg.action),
        );
        if (!declared || !validateControlPayload(declared, msg.action, payload)) {
          const error = !declared
            ? `control '${msg.action}' is not declared at '${cid || "(unaddressed)"}'`
            : `invalid payload for control '${msg.action}' at '${cid}'`;
          this.opts.onError?.(new Error(error));
          this.send({ type: "agent_message", text: `[control error] ${error}` });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error },
            });
          break;
        }
        this.opts.onControl?.(msg.action, payload);
        // A member's call starts here: the thread's line of it runs until the action_result below answers it.
        if (msg.call && msg.requestId) this.send({ type: "actuator", action: msg.action, call: msg.call, running: true });
        const sink = this.controlSinks().find((s) => s.match(msg.action, cid));
        if (sink) {
          await sink.handle(msg, payload, cid);
          break;
        }
        // Default sink: the InputAdapter — pointer/keyboard on a computer, joints/gripper/base on a robot.
        // A missing adapter is not an executor. In particular, never manufacture an `actuator` success
        // from optional chaining: success is evidence that a concrete sink was actually invoked.
        if (!this.inputAdapter) {
          const error = `no control executor for '${msg.action}' at '${cid || "(unaddressed)"}'`;
          this.opts.onError?.(new Error(error));
          this.send({ type: "agent_message", text: `[control error] ${error}` });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error },
            });
          break;
        }
        if (
          typeof this.inputAdapter.available === "function" &&
          !(await this.probe(this.inputAdapter as { available(): boolean | Promise<boolean> }))
        ) {
          const error = `control executor unavailable for '${msg.action}' at '${cid || "(unaddressed)"}'`;
          this.opts.onError?.(new Error(error));
          this.send({ type: "agent_message", text: `[control error] ${error}` });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error },
            });
          break;
        }
        // An adapter that declares address/action pairs is reached only through them; one that declares
        // none serves explicit human traffic.
        if (
          this.inputAdapter.controls?.length &&
          !this.inputAdapter.controls.some(
            (spec) =>
              spec.actions.includes(msg.action) &&
              (spec.channelId === cid || (!cid && msg.action === "stop")),
          )
        ) {
          const error = `control '${msg.action}' is not declared at '${cid || "(unaddressed)"}'`;
          this.opts.onError?.(new Error(error));
          this.send({ type: "agent_message", text: `[control error] ${error}` });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error },
            });
          break;
        }
        try {
          // What the executor says the action did (a computer: what changed and the frame after) rides the result.
          const done = await this.inputAdapter.execute({ type: msg.action, ...payload });
          this.send({ type: "actuator", action: msg.action, payload });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: true, ...resultFields(done) },
            });
        } catch (err) {
          this.opts.onError?.(err);
          this.send({ type: "agent_message", text: `[control error] ${String(err)}` });
          if (msg.requestId)
            this.send({
              type: "action_result",
              requestId: msg.requestId,
              action: msg.action,
              result: { ok: false, error: String(err) },
            });
        }
        break;
      }
      case "host_stream_closed":
        this.hostCalls?.closed?.(String(msg.stream ?? ""));
        break;
      case "user_message":
        // The DO owns the agent loop now; a host that wants the text (a custom embedder) gets the callback.
        this.opts.onUserMessage?.(msg.text);
        break;
      case "describe":
        await this.answerRobotDescribe(msg.requestId);
        break;
      case "clock_ping": {
        // Answer IMMEDIATELY and with nothing between the two readings but the reply itself. The round
        // trip is the measurement: every millisecond this host spends here is a millisecond of
        // uncertainty charged against every stamp it will ever send (docs/architecture/platform/TIME.md).
        this.syncStampIdentity();
        const pong = answerClockPing({ id: msg.id, t1: msg.t1 }, this.stamps);
        this.send({
          type: "clock_pong",
          id: pong.id,
          t1: pong.t1,
          t2: pong.t2,
          t3: pong.t3,
          clock: pong.clock,
        });
        break;
      }
      case "watch":
        // Who watches is the platform's answer, never inferred here: this host sees its own screen, not the room.
        this.setWatched(msg.watched === true);
        break;
      case "config":
        if (typeof msg.frameIntervalMs === "number") this.setFrameIntervalMs(msg.frameIntervalMs);
        if (msg.sensors)
          for (const [channelId, on] of Object.entries(msg.sensors))
            this.applySensorState(channelId, on);
        // A config envelope is an atomic authority replacement. Presence of a malformed/null value
        // revokes the former declaration; truthiness must never preserve stale source-side rules.
        if (Object.prototype.hasOwnProperty.call(msg, "triggers")) {
          const embodimentId = this.target?.embodimentId;
          this.frameGate.setTriggers(
            embodimentId && Array.isArray(msg.triggers) ? msg.triggers : [],
            embodimentId,
          );
        }
        break;
      case "prompt_response": {
        const p = this.pendingPrompts.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pendingPrompts.delete(msg.id);
          p.resolve(msg.value);
        }
        this.opts.onPromptResponse?.(msg.id, msg.value);
        break;
      }
      case "pause":
        // Gate outbound streams — the host stops publishing until resumed (the DO paused the loop upstream).
        this.paused = true;
        this.send({ type: "status", status: "paused" });
        break;
      case "resume":
        this.paused = false;
        this.send({ type: "status", status: "live" });
        break;
    }
  }

  /**
   * Dispatch a human control action to a watched browser tab. The wire carries canonical
   * 1280×800 embodiment coordinates (the same space desktop input uses — see the web's
   * viewers/input.ts); CDP wants tab-viewport CSS pixels, so pointer actions rescale against
   * the tab's innerWidth/innerHeight.
   */
  /** Dispatch a human control action to a live terminal surface. Text + key only — a terminal
   *  has no pointer; anything else is better dropped than mis-aimed at the desktop. */
  private async controlTerminal(
    surface: TerminalSurface,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    switch (action) {
      case "type":
        await surface.sendText(String(payload.text ?? ""));
        break;
      case "key":
        await surface.sendKey(String(payload.key ?? ""));
        break;
      default:
        break;
    }
  }

  /**
   * Answer a `capture_structure` request (DOM-eyes): the compositional structure of one channel. A
   * watched browser tab answers via CDP; any other channel ("screen" / "win:<id>") via the injected
   * native a11y {@link StructureProvider}. Replies with an `action_result` carrying the requestId so
   * the DO's round-trip resolves. Never throws — a failure becomes `{ ok: false, error }`.
   */
  private async captureStructure(channelId: string, requestId?: string): Promise<void> {
    let result: unknown;
    try {
      if (!channelId) throw new Error("capture_structure requires an exact channelId");
      const tab = activeTabs.get(channelId);
      if (tab?.captureStructure) {
        result = { ok: true, channelId, ...(await tab.captureStructure()) };
      } else if (this.opts.structure && (await this.opts.structure.available())) {
        const cap = await this.opts.structure.capture(channelId);
        result = { ok: true, channelId, ...cap };
      } else {
        result = {
          ok: false,
          elements: [],
          error: tab ? "tab_structure_unsupported" : "structure_unsupported_on_host",
        };
      }
    } catch (err) {
      result = { ok: false, elements: [], error: `capture_structure failed: ${String(err)}` };
    }
    if (requestId)
      this.send({ type: "action_result", requestId, action: "capture_structure", result });
  }

  /**
   * Answer a local-port control action (docs/architecture/platform/SERVERLESS_OS.md §2c) via the injected {@link PortProvider}
   * and reply with the requestId-keyed `action_result` the DO awaits. Never throws — a failure becomes
   * `{ ok: false, error }`. When no broker is present/available, every action answers unsupported.
   */
  private async handlePortAction(
    action: string,
    payload: Record<string, unknown>,
    requestId?: string,
  ): Promise<void> {
    let result: unknown;
    const p = this.opts.ports;
    try {
      if (!p || !(await p.available())) {
        result = { ok: false, error: "ports_unsupported_on_host" };
      } else if (action === "dev_ports_list") {
        result = { ok: true, ports: await p.list() };
      } else {
        const portId = String(payload.portId ?? "");
        if (!portId) result = { ok: false, error: "missing_port_id" };
        else if (action === "dev_port_open") result = await p.open(portId, payload);
        else if (action === "dev_port_read")
          result = await p.read(
            portId,
            typeof payload.maxBytes === "number" ? payload.maxBytes : undefined,
          );
        else if (action === "dev_port_write")
          result = await p.write(portId, String(payload.base64 ?? payload.data ?? ""));
        else if (action === "dev_port_close")
          result = p.close ? await p.close(portId) : { ok: true };
        else result = { ok: false, error: "unknown_port_action" };
      }
    } catch (err) {
      result = { ok: false, error: `port action failed: ${String(err)}` };
    }
    if (requestId) this.send({ type: "action_result", requestId, action, result });
  }

  private async controlTab(
    session: TabSurface,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const toTab = async () => {
      const { w, h } = await session.viewport();
      return { x: (Number(payload.x ?? 0) * w) / 1280, y: (Number(payload.y ?? 0) * h) / 800 };
    };
    switch (action) {
      case "click": {
        const { x, y } = await toTab();
        await session.click(x, y);
        break;
      }
      case "type":
        await session.type(String(payload.text ?? ""));
        break;
      case "key":
        await session.key(String(payload.key ?? ""));
        break;
      case "scroll": {
        const { x, y } = await toTab();
        await session.scroll(x, y, Number(payload.dy ?? 0));
        break;
      }
      default:
        break; // no tab analogue (drag, move, …) — better dropped than mis-aimed at the desktop
    }
  }

  // ─── capture loop ───────────────────────────────────────────────────────

  private scheduleCapture(delay: number): void {
    this.clearCaptureTimer();
    this.captureTimer = setTimeout(() => {
      this.captureTimer = null;
      void this.captureOnce();
    }, delay);
  }

  private async captureOnce(): Promise<void> {
    if (this.stopped || this.captureBusy) return;
    this.captureBusy = true;
    try {
      await this.captureTick();
    } finally {
      this.captureBusy = false;
    }
    if (!this.stopped && this.live) this.scheduleCapture(this.frameIntervalMs);
  }

  private async captureTick(): Promise<void> {
    if (!this.paused) {
      try {
        if (this.watched && this.captureSource && this.channelEnabled(this.channel.channelId)) {
          const frame = await this.captureSource.screenshot(this.opts.scale ?? 0.75);
          this.send({
            type: "frame",
            channelId: this.channel.channelId,
            kind: this.channel.kind,
            url: dataUrl(frame.base64, frame.mime || this.opts.frameMime || "image/jpeg"),
            // A downscaled preview the DO routes to feed walls (full `url` stays for the session view).
            low: frame.low ? dataUrl(frame.low.base64, frame.low.mime) : undefined,
            w: frame.width,
            h: frame.height,
          });
        }
        await this.captureWindowStreams();
        await this.captureTabStreams();
        await this.pollTerminalStreams();
        await this.pollFileStreams();
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
  }

  /** Capture each open window stream; drop + re-announce any window that has closed. */
  private async captureWindowStreams(): Promise<void> {
    if (!this.windows || this.windowStreams.size === 0) return;
    for (const [channelId, windowId] of [...this.windowStreams.entries()]) {
      if (!this.channelEnabled(channelId)) continue;
      const cap = await this.windows.captureWindow(windowId, 0.9);
      if (!cap) {
        this.windowStreams.delete(channelId);
        this.announceChannels();
        continue;
      }
      this.send({
        type: "frame",
        channelId,
        kind: "window",
        url: dataUrl(cap.base64, cap.mime || "image/jpeg"),
        w: cap.width,
        h: cap.height,
      });
    }
  }

  /** Pull every attached browser-tab surface on the same adjustable clock as the other watched
   *  streams. A tab is not a privileged computer-use concept here: it is an exact visual/data channel
   *  with a source adapter, just like a camera or a structured sensor. */
  private async captureTabStreams(): Promise<void> {
    for (const channelId of [...this.tabStreams.keys()]) {
      const tab = activeTabs.get(channelId);
      if (!tab || tab.closed) {
        activeTabs.delete(channelId);
        this.tabStreams.delete(channelId);
        this.tabLastDom.delete(channelId);
        this.announceChannels();
        continue;
      }
      if (!this.channelEnabled(channelId)) continue;
      const shot = await tab.screenshot();
      if (shot) {
        const viewport = await tab.viewport().catch(() => null);
        this.pushFrame(channelId, dataUrl(shot, "image/jpeg"), viewport?.w, viewport?.h);
      }
      const dom = await tab.domText().catch(() => null);
      if (dom && dom !== this.tabLastDom.get(channelId)) {
        this.tabLastDom.set(channelId, dom);
        this.publishData(channelId, "tab", {
          base64: toBase64(dom),
          mime: "application/json",
          format: "dom-v1",
        });
      }
    }
  }

  private clearCaptureTimer(): void {
    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
      this.captureTimer = null;
    }
  }

  // ─── physical robot state + frame-referenced actions ──────────────────────

  private robotId(): string | null {
    const id = String(this.target?.embodimentId ?? "").trim();
    return id || null;
  }

  /**
   * Read one authoritative encoder sample and bind the driver's structural description to that exact
   * frame. A malformed/partial sample is rejected rather than backfilled from commanded goals.
   */
  private async refreshRobotState(publish = true): Promise<boolean> {
    if (!this.robotStateInFlight) {
      const read = this.captureRobotState();
      this.robotStateInFlight = read;
      const clear = () => {
        if (this.robotStateInFlight === read) this.robotStateInFlight = null;
      };
      void read.then(clear, clear);
    }
    const updated = await this.robotStateInFlight;
    if (updated && publish) this.publishLatestRobotState();
    return updated;
  }

  /** The serialized hardware read underlying {@link refreshRobotState}. */
  private async captureRobotState(): Promise<boolean> {
    const driver = this.robotDriver;
    const robotId = this.robotId();
    if (!driver || !robotId) return false;
    const observation = await driver.readJointState();
    if (!observation) return false;
    const reference = robotFrameReference(robotId, observation);
    const description = driver.describeRobot({ robotId, reference });
    const descriptor = description.actionSpace;
    if (
      description.id !== robotId ||
      descriptor.schema !== "commandagi/robot-action@1" ||
      descriptor.robotId !== robotId ||
      descriptor.reference.sourceDomain !== reference.sourceDomain ||
      descriptor.reference.streamPath !== reference.streamPath ||
      descriptor.reference.epoch !== reference.epoch ||
      descriptor.reference.monotonicTime !== reference.monotonicTime ||
      descriptor.reference.frameSequence !== reference.frameSequence
    ) {
      throw new Error("robot driver returned a descriptor that does not match its encoder frame");
    }
    const values = descriptor.actuators.map((actuator) => observation.joints[actuator.name]);
    if (
      values.some((value) => typeof value !== "number" || !Number.isFinite(value)) ||
      Object.values(observation.joints).some((value) => !Number.isFinite(value))
    ) {
      throw new Error("robot driver returned an incomplete or non-finite encoder frame");
    }
    this.latestRobotState = {
      observation,
      reference,
      description,
      receivedAtMs: monotonicMs(),
    };
    return true;
  }

  private publishLatestRobotState(): void {
    const latest = this.latestRobotState;
    if (!latest || this.paused) return;
    const c = this.opts.robotStateChannel ?? DEFAULT_ROBOT_STATE_CHANNEL;
    if (!this.channelEnabled(c.channelId)) return;
    const actionSpace = latest.description.actionSpace;
    const values = actionSpace.actuators.map(
      (actuator) => latest.observation.joints[actuator.name]!,
    );
    const document = {
      schema: ROBOT_STATE_SCHEMA,
      semantics: "authoritative-embodiment-state",
      reference: latest.reference,
      robots: [
        {
          ...latest.description,
          valueLayout: "actuator[position]",
          values,
          joints: { ...latest.observation.joints },
        },
      ],
    };
    this.publishData(c.channelId, "joints", {
      base64: toBase64(JSON.stringify(document)),
      mime: "application/json",
      format: ROBOT_STATE_SCHEMA,
    });
  }

  private scheduleRobotState(interval: number): void {
    this.robotStateTimer = setTimeout(() => void this.pullRobotStateOnce(interval), interval);
  }

  private async pullRobotStateOnce(interval: number): Promise<void> {
    if (this.stopped) return;
    const c = this.opts.robotStateChannel ?? DEFAULT_ROBOT_STATE_CHANNEL;
    if (!this.paused && this.channelEnabled(c.channelId)) {
      try {
        await this.refreshRobotState(true);
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    if (!this.stopped) this.scheduleRobotState(interval);
  }

  private robotWorld(): { robots: unknown[]; objects: unknown[] } {
    const latest = this.latestRobotState;
    if (!latest) return { robots: [], objects: [] };
    const values = latest.description.actionSpace.actuators.map(
      (actuator) => latest.observation.joints[actuator.name]!,
    );
    return {
      robots: [
        {
          ...latest.description,
          valueLayout: "actuator[position]",
          values,
          joints: { ...latest.observation.joints },
        },
      ],
      objects: [],
    };
  }

  private async answerRobotDescribe(requestId?: string, asControl = false): Promise<void> {
    const latest = this.latestRobotState;
    const stale =
      !!latest &&
      (monotonicMs() - latest.receivedAtMs) / 1000 >
        latest.description.actionSpace.maxObservationLagSec;
    if ((!latest || stale) && this.robotAvailable && this.robotDriver) {
      try {
        await this.refreshRobotState(true);
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    if (!requestId) return;
    const world = this.robotWorld();
    if (asControl)
      this.send({
        type: "action_result",
        requestId,
        action: "describe",
        result: { ...world, ok: true },
      });
    else this.send({ type: "world_description", requestId, world });
  }

  private async handleRobotAction(
    token: Record<string, unknown>,
    requestId?: string,
  ): Promise<void> {
    let result: Record<string, unknown>;
    const driver = this.robotDriver;
    const latest = this.latestRobotState;
    if (!this.robotAvailable || !driver || !latest) {
      result = { ok: false, error: "robot_unsupported_on_host" };
    } else {
      const observationAgeSec = (monotonicMs() - latest.receivedAtMs) / 1000;
      if (observationAgeSec > latest.description.actionSpace.maxObservationLagSec) {
        result = {
          ok: false,
          error: `authoritative robot observation is stale (${observationAgeSec.toFixed(3)}s old)`,
        };
      } else {
        try {
          const dispatched = await this.robotActionGate.dispatch(
            token,
            latest.description.actionSpace,
            async (action) => {
              await driver.execute(action);
            },
          );
          if (dispatched.ok) {
            result = {
              ok: true,
              action: "pose",
              actionSequence: dispatched.value.actionSequence,
              basedOn: dispatched.value.basedOn,
              clamped: dispatched.value.clamped,
            };
            this.send({ type: "actuator", action: "robot_action", payload: token });
          } else {
            result = dispatched;
          }
        } catch (err) {
          this.opts.onError?.(err);
          result = { ok: false, error: String(err) };
        }
      }
    }
    if (!result.ok) {
      this.send({ type: "agent_message", text: `[robot action rejected] ${String(result.error)}` });
    }
    if (requestId) {
      this.send({
        type: "action_result",
        requestId,
        action: "robot_action",
        result,
      });
    }
  }

  // ─── sensor (audio / lidar) loops ─────────────────────────────────────────

  /** Probe availability, (re)announce channels, and kick off the publish loops for live sources. */
  private async startSensors(ws: WebSocket): Promise<void> {
    await this.resolveSensorAvailability();
    if (this.stopped || this.ws !== ws) return; // socket changed/closed while probing
    await this.startEdgeIntegrationEvents(ws);
    if (this.stopped || this.ws !== ws) return;
    if (this.robotAvailable && this.robotDriver) {
      try {
        await this.robotDriver.connect?.();
        await this.refreshRobotState(false);
      } catch (err) {
        // A driver that cannot be claimed/read is not an honest live robot capability. Keep the
        // camera/phone host online, but do not advertise a state/action surface that cannot work.
        this.robotAvailable = false;
        this.latestRobotState = null;
        this.opts.onError?.(err);
      }
    }
    // Announce now that availability is known so audio/lidar channels appear iff present.
    this.announceChannels();
    // Announce the host's physical outputs (monitors/speakers) so the DO can offer present/say targets.
    void this.refreshOutputs();
    if (this.audioAvailable && this.audioSource) {
      this.scheduleSensor("audio", this.opts.audioIntervalMs ?? 1000);
    }
    if (this.lidarAvailable && this.lidarSource) {
      this.scheduleSensor("lidar", this.opts.lidarIntervalMs ?? 1000);
    }
    if (this.forceAvailable && this.forceSource) {
      this.scheduleSensor("force", this.opts.forceIntervalMs ?? 200);
    }
    if (this.robotAvailable && this.robotDriver) {
      this.publishLatestRobotState();
      this.scheduleRobotState(this.opts.robotStateIntervalMs ?? 100);
    }
    if (this.printerAvailable && this.printerControl) {
      try {
        await this.printerControl.connect?.();
      } catch (err) {
        this.opts.onError?.(err);
      }
      this.schedulePrinterStatus(this.opts.printerStatusIntervalMs ?? 2000);
    }
    const visualInterval = this.opts.visualIntervalMs ?? this.frameIntervalMs;
    this.visualSources.forEach((v, i) => {
      if (v.available) this.scheduleVisual(i, visualInterval);
    });
    this.structureSources.forEach((s, i) => {
      if (s.available) this.scheduleStructure(i, s.intervalMs ?? visualInterval);
    });
  }

  private scheduleStructure(i: number, interval: number): void {
    const s = this.structureSources[i];
    if (!s) return;
    s.timer = setTimeout(() => void this.pullStructureOnce(i, interval), interval);
  }

  /** Pull one UI-tree snapshot and publish it as `data` (kind `"structure"`, format `structure-v1`) on
   *  the visual channel it describes. Mirrors the sensor/visual loops: skipped while paused or the
   *  channel is remotely off; the timer keeps ticking either way. A null pull (no change) just skips. */
  private async pullStructureOnce(i: number, interval: number): Promise<void> {
    if (this.stopped) return;
    const s = this.structureSources[i];
    if (!s) return;
    if (!this.paused && this.channelEnabled(s.channelId)) {
      try {
        const cap = await s.source.pull();
        if (cap) {
          this.publishData(s.channelId, "structure", {
            base64: toBase64(JSON.stringify(cap)),
            mime: "application/json",
            format: "structure-v1",
          });
        }
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    if (!this.stopped) this.scheduleStructure(i, interval);
  }

  private scheduleVisual(i: number, interval: number): void {
    const v = this.visualSources[i];
    if (!v) return;
    // A config message can replace this timer while the preceding async pull is still running. Clear
    // that replacement before installing the completion schedule, otherwise both loops survive and
    // multiply the source's advertised cadence.
    if (v.timer) clearTimeout(v.timer);
    v.timer = setTimeout(() => void this.pullVisualOnce(i, interval), interval);
  }

  /** Pull one frame from an extra visual source and publish it on its own channel. Mirrors the sensor
   *  loop: skipped while paused or the channel is remotely off; the timer keeps ticking either way. */
  private async pullVisualOnce(i: number, interval: number): Promise<void> {
    if (this.stopped) return;
    const v = this.visualSources[i];
    if (!v) return;
    // An explicit visualIntervalMs is a fixed-rate source: it never advertises `adjustable-cadence`, so the platform
    // never speaks for it and only the screen's own watching gates it.
    const adjustable = this.opts.visualIntervalMs == null;
    if ((this.watched || !adjustable) && !this.paused && this.channelEnabled(v.channel.channelId)) {
      try {
        const frame = await v.source.pull();
        if (frame) {
          this.pushFrame(
            v.channel.channelId,
            dataUrl(frame.base64, frame.mime),
            frame.width,
            frame.height,
          );
        }
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    if (!this.stopped)
      this.scheduleVisual(i, this.opts.visualIntervalMs ?? this.frameIntervalMs ?? interval);
  }

  private scheduleSensor(
    which: "audio" | "lidar" | "force",
    interval: number,
    delay = interval,
  ): void {
    const current = which === "audio" ? this.audioTimer : which === "lidar" ? this.lidarTimer : this.forceTimer;
    if (current) clearTimeout(current);
    const timer = setTimeout(() => void this.pullSensorOnce(which, interval), delay);
    if (which === "audio") this.audioTimer = timer;
    else if (which === "lidar") this.lidarTimer = timer;
    else this.forceTimer = timer;
  }

  private async pullSensorOnce(
    which: "audio" | "lidar" | "force",
    interval: number,
  ): Promise<void> {
    if (this.stopped || this.sensorBusy.has(which)) return;
    this.sensorBusy.add(which);
    const startedAt = Date.now();
    try {
      await this.pullSensorTick(which);
    } finally {
      this.sensorBusy.delete(which);
    }
    if (!this.stopped && this.live) {
      // Pulls such as one-second microphone clips already consume most or all of their cadence.
      // Schedule against start-to-start time instead of adding a second full interval after the
      // pull. Paused, disabled, ducked, missing, and instant sources consume ~0 ms and therefore
      // still wait the full interval; an overrun yields to the timer queue with a zero-ms delay.
      const elapsed = Math.max(0, Date.now() - startedAt);
      this.scheduleSensor(which, interval, Math.max(0, interval - elapsed));
    }
  }

  private async pullSensorTick(which: "audio" | "lidar" | "force"): Promise<void> {
    const channelId = (
      which === "audio"
        ? (this.opts.audioChannel ?? DEFAULT_AUDIO_CHANNEL)
        : which === "lidar"
          ? (this.opts.lidarChannel ?? DEFAULT_LIDAR_CHANNEL)
          : (this.opts.forceChannel ?? DEFAULT_FORCE_CHANNEL)
    ).channelId;
    // Skip the pull entirely while this channel is remotely off (no capture, no publish) — the timer
    // keeps ticking so it resumes the instant the operator turns it back on.
    if (!this.paused && this.channelEnabled(channelId)) {
      try {
        if (which === "audio" && this.audioSource && !this.micDucked) {
          const sample = await this.audioSource.pull();
          if (sample) {
            const c = this.opts.audioChannel ?? DEFAULT_AUDIO_CHANNEL;
            // A source that knows its own extent gets a DENSE, tiling stamp; one that does not falls
            // through to the central point-sample stamp in `send`. Both are honest; only the first
            // makes a dropped packet visible (docs/architecture/platform/TIME.md).
            const dense =
              sample.sampleRate && sample.frames
                ? this.denseAudioStamp(c.channelId, sample.sampleRate, sample.frames)
                : undefined;
            this.publishData(c.channelId, "audio", {
              base64: sample.base64,
              mime: sample.mime,
              format: sample.format,
              ...(dense ? { stamp: dense } : {}),
            });
          }
        } else if (which === "lidar" && this.lidarSource) {
          const sample = await this.lidarSource.pull();
          if (sample) {
            const c = this.opts.lidarChannel ?? DEFAULT_LIDAR_CHANNEL;
            this.publishData(c.channelId, c.kind, {
              url: sample.url,
              base64: sample.base64,
              mime: sample.mime,
              format: sample.format,
            });
          }
        } else if (which === "force" && this.forceSource) {
          const sample = await this.forceSource.pull();
          if (sample) {
            const c = this.opts.forceChannel ?? DEFAULT_FORCE_CHANNEL;
            // Sparse readings → small JSON inlined as a base64 data: URL, format "force-v1"
            // (the @commandagi/core ForceFrame wire format; kept inline to stay dependency-free).
            this.publishData(c.channelId, "force", {
              base64: toBase64(
                JSON.stringify({ readings: sample.readings, t: sample.t, frame: sample.frame }),
              ),
              mime: "application/json",
              format: "force-v1",
            });
          }
        }
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
  }

  // ─── printer status loop + control verbs (docs/architecture/economy/ORG_ACTUATORS.md §5) ────

  private schedulePrinterStatus(interval: number): void {
    this.printerStatusTimer = setTimeout(() => void this.pullPrinterStatusOnce(interval), interval);
  }

  /** Poll the printer's last-known status and publish it as `data` (kind `"status"`, format
   *  `"printer-status-v1"`) on the embodiment's status channel. Skipped while paused or the channel is
   *  remotely off; the timer keeps ticking. Never throws into the loop. */
  private async pullPrinterStatusOnce(interval: number): Promise<void> {
    if (this.stopped) return;
    const c = this.opts.printerStatusChannel ?? DEFAULT_PRINTER_STATUS_CHANNEL;
    if (!this.paused && this.channelEnabled(c.channelId) && this.printerControl) {
      try {
        this.publishPrinterStatus(this.printerControl.status());
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    if (!this.stopped) this.schedulePrinterStatus(interval);
  }

  /** Emit one {@link PrinterStatus} frame on the status channel (structured JSON, `printer-status-v1`). */
  private publishPrinterStatus(st: PrinterStatus): void {
    const c = this.opts.printerStatusChannel ?? DEFAULT_PRINTER_STATUS_CHANNEL;
    this.publishData(c.channelId, "status", {
      base64: toBase64(JSON.stringify(st)),
      mime: "application/json",
      format: "printer-status-v1",
    });
  }

  /**
   * Dispatch a printer lifecycle verb to the injected {@link PrinterControl} and reply with the
   * requestId-keyed `action_result` the DO awaits (mirrors {@link handlePortAction}). Every reply
   * carries the resulting {@link PrinterStatus} so the caller sees the machine's new state, and a
   * fresh status frame is also pushed on the status channel so viewers update immediately. Never
   * throws — a failure becomes `{ ok: false, error }`.
   */
  /** Run one capability-gated setpoint verb. Refuses with `unsupported:<cap>` when the driver did not
   *  declare it, and with `undeclared_capability:<cap>` when it declared one it does not implement —
   *  a driver bug, and worth its own reason so it is not mistaken for a laser being asked about heat. */
  private async fabSetpoint(
    p: PrinterControl,
    cap: FabCapability,
    run: (f: PrinterControl) => Promise<PrinterResult>,
  ): Promise<PrinterResult> {
    if (!fabSupports(p, cap)) return { ok: false, error: `unsupported:${cap}` };
    try {
      return await run(p);
    } catch (err) {
      if (err instanceof TypeError) return { ok: false, error: `undeclared_capability:${cap}` };
      throw err;
    }
  }

  private async handlePrinterAction(
    action: string,
    payload: Record<string, unknown>,
    requestId?: string,
  ): Promise<void> {
    let result: { ok: boolean; error?: string; status?: PrinterStatus };
    const p = this.printerControl;
    try {
      if (!p) {
        result = { ok: false, error: "printer_unsupported_on_host" };
      } else {
        switch (action) {
          case "printer_start": {
            const job = (payload.job ?? payload) as Record<string, unknown>;
            const id = String(job.id ?? job.jobId ?? uid());
            const gcode = typeof job.gcode === "string" ? job.gcode : undefined;
            const gcodeUrl = typeof job.gcodeUrl === "string" ? job.gcodeUrl : undefined;
            const filename = typeof job.filename === "string" ? job.filename : undefined;
            const bountyId = typeof job.bountyId === "string" ? job.bountyId : undefined;
            const r = await p.start({ id, gcode, gcodeUrl, filename, bountyId });
            result = { ...r };
            break;
          }
          case "printer_pause":
            result = { ...(await p.pause()) };
            break;
          case "printer_resume":
            result = { ...(await p.resume()) };
            break;
          case "printer_cancel":
            result = { ...(await p.cancel()) };
            break;
          case "printer_home":
            result = { ...(await p.home()) };
            break;
          // The machine-specific setpoints. Each is gated on the DRIVER'S DECLARATION rather than on
          // the method being present, and a machine without the capability REFUSES — a laser told to
          // set a bed temperature must not answer ok, or the caller learns nothing from the reply.
          case "printer_set_temp":
            result = await this.fabSetpoint(p, "temp", (f) =>
              f.setTemp!({ nozzle: numeric(payload.nozzle), bed: numeric(payload.bed) }),
            );
            break;
          case "printer_set_spindle":
            result = await this.fabSetpoint(p, "spindle", (f) =>
              f.setSpindle!(numeric(payload.rpm) ?? 0),
            );
            break;
          case "printer_set_laser":
            result = await this.fabSetpoint(p, "laser", (f) =>
              f.setLaserPower!(numeric(payload.powerPct) ?? 0),
            );
            break;
          case "printer_set_feed":
            result = await this.fabSetpoint(p, "feed_override", (f) =>
              f.setFeedOverride!(numeric(payload.percent) ?? 100),
            );
            break;
          case "printer_status":
            result = { ok: true };
            break;
          default:
            result = { ok: false, error: `unknown_printer_action:${action}` };
        }
        // Attach the fresh snapshot + push it on the status channel so the reply AND the stream agree.
        try {
          const st = p.status();
          result.status = st;
          this.publishPrinterStatus(st);
        } catch (err) {
          this.opts.onError?.(err);
        }
      }
    } catch (err) {
      this.opts.onError?.(err);
      result = { ok: false, error: String(err) };
    }
    if (requestId) this.send({ type: "action_result", requestId, action, result });
  }

  /**
   * Subscribe to every available event-capable shim and bridge its observations into the ordinary
   * structured-stream plane. This is what turns notification/message
   * integrations into realtime modalities rather than poll-only RPCs.
   */
  private async startEdgeIntegrationEvents(ws: WebSocket): Promise<void> {
    this.clearEdgeIntegrationSubscriptions();
    for (const [id, providers] of this.edgeIntegrations) {
      const spec = edgeIntegrationById(id);
      if (!spec) continue;
      for (const provider of providers) {
        const binding = spec.bindings.find((candidate) => candidate.shim === provider.shim);
        const declaredEvents = (provider.events ?? []).filter((eventId) =>
          binding?.eventIds.includes(eventId),
        );
        if (
          !binding ||
          binding.execution.egress === "none" ||
          !provider.subscribe ||
          !declaredEvents.length
        )
          continue;
        let available = false;
        try {
          available = await provider.available();
        } catch (err) {
          this.opts.onError?.(err);
        }
        if (!available || this.stopped || this.ws !== ws) continue;
        const sourceKey = `${id}\0${provider.shim}`;
        this.edgeIntegrationEventSources.set(sourceKey, {
          integration: id,
          label: spec.label,
          shim: provider.shim,
          bindingId: binding.id,
          events: declaredEvents,
        });
        try {
          const unsubscribe = await provider.subscribe((event) =>
            this.publishEdgeIntegrationEvent(id, provider, event, ws),
          );
          if (typeof unsubscribe !== "function") {
            throw new Error(
              `edge integration '${id}' subscribe() did not return an unsubscribe function`,
            );
          }
          this.edgeIntegrationUnsubscribers.push(unsubscribe);
        } catch (err) {
          this.edgeIntegrationEventSources.delete(sourceKey);
          this.opts.onError?.(err);
        }
      }
    }
  }

  private publishEdgeIntegrationEvent(
    integration: string,
    provider: EdgeIntegrationProvider,
    event: EdgeIntegrationEvent,
    ws: WebSocket,
  ): void {
    if (this.stopped || this.paused || this.ws !== ws || ws.readyState !== 1) return;
    const source = this.edgeIntegrationEventSources.get(`${integration}\0${provider.shim}`);
    if (
      !event ||
      typeof event !== "object" ||
      Array.isArray(event) ||
      typeof event.event !== "string" ||
      source?.shim !== provider.shim ||
      !source.events.includes(event.event)
    ) {
      this.opts.onError?.(
        new Error(`edge integration '${integration}' emitted an invalid or undeclared event`),
      );
      return;
    }
    if (!event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
      this.opts.onError?.(
        new Error(`edge integration '${integration}' emitted a non-object payload`),
      );
      return;
    }
    if (event.id !== undefined && typeof event.id !== "string") {
      this.opts.onError?.(
        new Error(`edge integration '${integration}' emitted a non-string event id`),
      );
      return;
    }
    const observedAt =
      typeof event.observedAt === "number" && Number.isFinite(event.observedAt)
        ? event.observedAt
        : Date.now();
    const document = {
      integration,
      event: event.event,
      payload: event.payload,
      observedAt,
      ...(event.id ? { id: event.id.slice(0, 512) } : {}),
      bindingId: source.bindingId,
      shim: provider.shim,
    };
    let serialized = "";
    try {
      serialized = JSON.stringify(document);
    } catch {
      this.opts.onError?.(
        new Error(`edge integration '${integration}' emitted a non-serializable event`),
      );
      return;
    }
    // Events carry bounded metadata. Attachments and long bodies must be fetched through an
    // operation by id so one notification cannot bypass stream backpressure or consent review.
    if (new TextEncoder().encode(serialized).byteLength > 64 * 1024) {
      this.opts.onError?.(new Error(`edge integration '${integration}' event exceeded 64 KiB`));
      return;
    }
    this.publishData(`integration:${integration}`, "integration-event", {
      base64: toBase64(serialized),
      mime: "application/json",
      format: "edge-event-v1",
    });
  }

  private clearEdgeIntegrationSubscriptions(): void {
    for (const unsubscribe of this.edgeIntegrationUnsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    this.edgeIntegrationEventSources.clear();
  }

  private clearSensorTimers(): void {
    this.clearEdgeIntegrationSubscriptions();
    if (this.audioTimer) {
      clearTimeout(this.audioTimer);
      this.audioTimer = null;
    }
    if (this.lidarTimer) {
      clearTimeout(this.lidarTimer);
      this.lidarTimer = null;
    }
    if (this.forceTimer) {
      clearTimeout(this.forceTimer);
      this.forceTimer = null;
    }
    if (this.robotStateTimer) {
      clearTimeout(this.robotStateTimer);
      this.robotStateTimer = null;
    }
    if (this.printerStatusTimer) {
      clearTimeout(this.printerStatusTimer);
      this.printerStatusTimer = null;
    }
    for (const v of this.visualSources) {
      if (v.timer) {
        clearTimeout(v.timer);
        v.timer = null;
      }
    }
    for (const s of this.structureSources) {
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
    }
  }

  // ─── presence outputs (present / say / play_audio) ────────────────────────

  /** Probe and announce only outputs that have a concrete executor. Provider enumeration supplies
   * physical ids; callbacks/sinks supply actuation. Callback-only hosts get stable default ids. */
  async refreshOutputs(): Promise<void> {
    const priorAudioSinkAvailable = this.audioSinkAvailable;
    this.audioSinkAvailable = await this.probe(this.audioSink);
    let physical: OutputSpecLite[] = [];
    if (this.outputProvider) {
      try {
        if (await this.outputProvider.available())
          physical = (await this.outputProvider.list()) ?? [];
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    const canDisplay = !!this.opts.onPresent;
    const canSpeaker = !!this.opts.onSay || !!this.opts.onPlayAudio || this.audioSinkAvailable;
    const outs = physical.filter(
      (output) =>
        (output.kind === "display" && canDisplay) || (output.kind === "speaker" && canSpeaker),
    );
    if (canDisplay && !outs.some((output) => output.kind === "display"))
      outs.push({ outputId: "display", kind: "display", label: "Display", primary: true });
    if (canSpeaker && !outs.some((output) => output.kind === "speaker"))
      outs.push({ outputId: "speaker", kind: "speaker", label: "Speaker", primary: true });
    this.announcedOutputs = outs;
    this.send({ type: "outputs", outputs: outs });
    if (priorAudioSinkAvailable !== this.audioSinkAvailable)
      this.send({ type: "controls", controls: withDeviceChannels(this.declaredControls(), channelOfControl) });
  }

  /** Route a presence output action (present/present_stop/say/play_audio) to the renderer / audio sink,
   *  ducking the mic + signaling "speaking" for the clip duration so the embodiment never hears itself. */
  private async handlePresence(action: string, payload: Record<string, unknown>): Promise<void> {
    switch (action) {
      case "present":
        if (!this.opts.onPresent) throw new Error("present executor is unavailable");
        this.opts.onPresent(payload);
        return;
      case "whiteboard":
        this.opts.onWhiteboard?.(payload);
        return;
      case "present_stop":
        if (!this.opts.onPresentStop && !(this.audioSinkAvailable && this.audioSink?.stop))
          throw new Error("present_stop executor is unavailable");
        this.opts.onPresentStop?.(payload);
        if (this.audioSinkAvailable) void this.audioSink?.stop?.();
        this.endSpeaking();
        return;
      case "say": {
        const text = String(payload.text ?? "");
        if (!text) return;
        if (payload.interrupt !== false) void this.audioSink?.stop?.();
        let known: number | undefined;
        if (this.audioSink && (await this.probe(this.audioSink))) {
          const r = this.audioSink.say
            ? await this.audioSink.say(text, {
                voice: payload.voice ? String(payload.voice) : undefined,
              })
            : await this.audioSink.play(payload);
          known = r && typeof r === "object" ? r.durationMs : undefined;
        } else {
          if (!this.opts.onSay) throw new Error("say executor is unavailable");
          this.opts.onSay(payload);
        }
        this.beginSpeaking(estimateSpeakMs(text, known ?? numeric(payload.durationMs)));
        return;
      }
      case "play_audio": {
        if (payload.interrupt !== false) void this.audioSink?.stop?.();
        let known: number | undefined;
        if (this.audioSink && (await this.probe(this.audioSink))) {
          const r = await this.audioSink.play(payload);
          known = r && typeof r === "object" ? r.durationMs : undefined;
        } else {
          if (!this.opts.onPlayAudio) throw new Error("play_audio executor is unavailable");
          this.opts.onPlayAudio(payload);
        }
        this.beginSpeaking(known ?? numeric(payload.durationMs) ?? 5000);
        return;
      }
    }
  }

  /** Duck the mic + fire onSpeaking(true) now, and schedule the release after `ms`. */
  private beginSpeaking(ms: number): void {
    const dur = Math.max(300, Math.min(60_000, ms || 4000));
    this.micDucked = true;
    this.setSpeaking(true);
    if (this.duckTimer) clearTimeout(this.duckTimer);
    this.duckTimer = setTimeout(() => this.endSpeaking(), dur);
  }

  private endSpeaking(): void {
    if (this.duckTimer) {
      clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
    if (!this.micDucked) return;
    this.micDucked = false;
    this.setSpeaking(false);
  }

  private setSpeaking(active: boolean): void {
    try {
      this.opts.onSpeaking?.(active);
    } catch (err) {
      this.opts.onError?.(err);
    }
  }

  // ─── remote sensor on/off ─────────────────────────────────────────────────

  /** Resolve a channel id → its capability-gated source (for hardware start/stop), or undefined. */
  private sourceForChannel(
    channelId: string,
  ): { setEnabled?(on: boolean): void | Promise<void> } | undefined {
    if (channelId === (this.opts.audioChannel ?? DEFAULT_AUDIO_CHANNEL).channelId)
      return this.audioSource;
    if (channelId === (this.opts.lidarChannel ?? DEFAULT_LIDAR_CHANNEL).channelId)
      return this.lidarSource;
    if (channelId === (this.opts.forceChannel ?? DEFAULT_FORCE_CHANNEL).channelId)
      return this.forceSource;
    const v = this.visualSources.find((vs) => vs.channel.channelId === channelId);
    if (v) return v.source;
    return undefined;
  }

  /** True unless an operator has remotely turned this channel off. */
  private channelEnabled(channelId: string): boolean {
    return !this.sensorDisabled.has(channelId);
  }

  /** Apply a remote on/off for one channel: gate its stream, toggle the hardware, and notify the UI. */
  private applySensorState(channelId: string, on: boolean): void {
    if (on === this.channelEnabled(channelId)) {
      // already in the target state — still surface it so a late-joining UI can sync
      this.opts.onSensorState?.(channelId, on);
      return;
    }
    if (on) this.sensorDisabled.delete(channelId);
    else this.sensorDisabled.add(channelId);
    void this.sourceForChannel(channelId)?.setEnabled?.(on);
    this.opts.onSensorState?.(channelId, on);
  }

  private setStatus(status: HostStatus, detail?: string): void {
    this.status = status;
    this.opts.onStatus?.(status, detail);
  }
}

export type { PromptKind };
