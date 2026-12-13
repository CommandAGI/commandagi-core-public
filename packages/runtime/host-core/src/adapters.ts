/**
 * Platform adapters. `host-core` is platform-agnostic: it knows the wire protocol and the thread
 * lifecycle, but not *how* to grab a screen or move a mouse on any given OS. Callers inject these.
 *
 *  - `deployments/clients/computer-host-daemon` lends the local host's computer driver (packages/runtime/local-host/
 *    drivers/computer.mjs: capture and input on Linux, macOS and Windows; docs/computer-use.md).
 *  - `deployments/clients/expo-mobile-app` provides no CaptureAdapter (it pushes camera frames manually) and an InputAdapter
 *    that surfaces actions to the human instead of executing them ("be a phone-robot" mode).
 */

/** A captured still frame: base64-encoded image bytes plus dimensions. */
export interface CapturedFrame {
  base64: string;
  mime: string;
  width: number;
  height: number;
  /**
   * An optional cheap, heavily-downscaled preview of the SAME frame (small JPEG). Produced once at the
   * source so the platform can route low-res to decorative feed walls and full-res to the interactive
   * session view (docs/architecture/platform/STREAMS.md §6) — no transcoding downstream. Absent ⇒ the feed reuses the full
   * frame. Only worth producing for the primary "screen" channel (the only one that feeds a tile).
   */
  low?: { base64: string; mime: string };
}

/** Captures the local display. Optional — when absent, the host streams only pushed frames. */
export interface CaptureAdapter {
  /** Grab the (primary) screen. `scale` in (0,1] downsamples to save bandwidth. */
  screenshot(scale?: number): Promise<CapturedFrame>;
  /** Free any native handles. */
  dispose?(): Promise<void> | void;
}

import type { ControlAction, ControlSpec } from "./protocol.js";

/** Executes (or surfaces) control actions on the local embodiment. Optional — read-only hosts omit it. */
export interface InputAdapter {
  /**
   * Exact live actions this adapter can execute, grouped by their wire address. Hosts announce only
   * these controls to agent cognition. An adapter that declares none serves only explicitly sent human
   * controls and is never discovered as an agent actuator.
   */
  readonly controls?: readonly ControlSpec[];
  /** Optional live availability probe for detachable/session-scoped executors. */
  available?(): boolean | Promise<boolean>;
  /** Runs one action; may answer what it did (a computer: what changed and the frame after), which the host sends back. */
  execute(action: ControlAction): Promise<unknown> | unknown;
  dispose?(): Promise<void> | void;
}

/** Exact authoritative embodiment frame used by the common physical-robot action contract. */
export interface RobotFrameReference {
  sourceDomain: "embodiment";
  /** The structured channel's own log (`*.jsonl`), never its `.latest.json` current value. */
  streamPath: string;
  /** Changes whenever the hardware connection is re-established. */
  epoch: string;
  /** Seconds on the driver's monotonic clock, relative to this epoch. */
  monotonicTime: number;
  /** Strictly increasing encoder-sample sequence within this epoch. */
  frameSequence: number;
}

/** One native-unit actuator exposed to a policy. Physical host drivers currently use normalized positions. */
export interface RobotActionCapability {
  index: number;
  name: string;
  jointId: string;
  role: string;
  mode: "position";
  unit: "normalized";
  range: [number, number];
}

/** Structural mirror of the shared `commandagi/robot-action@1` descriptor (host-core stays package-agnostic). */
export interface RobotControlDescriptor {
  schema: "commandagi/robot-action@1";
  robotId: string;
  reference: RobotFrameReference;
  maxObservationLagSec: number;
  maxObservationLagFrames: number;
  actuators: RobotActionCapability[];
  ikPositionSites: [];
  tokenKinds: readonly ["joint_pose", "joint_vector"];
}

/** Robot entry returned by runtime `describe` and embedded in every structured state frame. */
export interface RobotDriverDescription {
  id: string;
  morphology: string;
  actuators: { name: string; ctrlrange: [number, number] }[];
  actionSpace: RobotControlDescriptor;
}

/**
 * One encoder-backed joint observation. Values are the measured positions in the exact native units
 * declared by `actionSpace`—never the last commanded goals.
 */
export interface RobotJointObservation {
  epoch: string;
  monotonicTime: number;
  frameSequence: number;
  joints: Record<string, number>;
}

/**
 * A physical **robot** the host can drive — an {@link InputAdapter} (it executes control verbs:
 * `joint` / `pose` / `gripper` / `home` / `stop` / `move` / `turn`, …) plus a small lifecycle so the
 * platform can connect to *many different robot types* through one seam. The host passes a driver as
 * its `input`; the driver maps the generic verbs onto whatever protocol the attached robot speaks
 * (USB-serial Feetech bus, BLE, CAN, …). One driver = one robot type (`robotType`); a registry of
 * them lets a single phone/host drive any robot it's plugged into.
 *
 * `available()` gates "is a robot of this type actually attached right now" — a phone with no arm
 * plugged in just reports false and the host stays a plain camera/worker. `connect()` claims the
 * hardware lazily before the first `execute()`.
 */
export interface RobotDriver extends InputAdapter {
  /** Stable id of the robot type this driver handles, e.g. "commandagi-arm". */
  readonly robotType: string;
  /** True once a physical robot of this type is attached + usable (e.g. its USB embodiment is present). */
  available(): boolean | Promise<boolean>;
  /** Open/claim the hardware. Called once before the first {@link InputAdapter.execute}. Idempotent. */
  connect?(): Promise<void> | void;
  /**
   * Optional structured-state capability. Drivers that implement both methods become policy-capable:
   * HostClient announces/publishes a `joints` stream, answers `describe`, and accepts common
   * frame-referenced robot actions. A write-only driver omits both.
   */
  readJointState?(): Promise<RobotJointObservation | null>;
  describeRobot?(input: {
    robotId: string;
    reference: RobotFrameReference;
  }): RobotDriverDescription;
}

// ─── 3D printers (an actuated machine the host drives — the FDM control seam) ────
//
// A printer is a sibling of {@link RobotDriver}: an actuated physical machine the host controls through
// one transport-agnostic seam. Unlike an arm it has no joints/pose — it accepts a *print job* (a gcode
// program) and a small set of lifecycle verbs, and it reports a structured status (temps/progress/phase)
// that the host publishes on the embodiment's `status` channel (ontology `defaultPrinterChannels`). The
// concrete driver (gcode over serial to a Marlin board, or an OctoPrint/Klipper HTTP API in front of a
// farm) lives in the platform layer (`deployments/clients/computer-host-daemon`), exactly as `RobotDriver` implementations do.

/**
 * WHAT A MACHINE CAN BE ASKED TO DO — declared by the driver, never inferred from its type.
 *
 * One seam serves a 3D printer, a laser cutter and a mill, because the LIFECYCLE is the same for all
 * three: load a toolpath, run it, pause, resume, cancel, home, report. What differs is the small set of
 * machine-specific setpoints — heaters on an FDM printer, beam power on a cutter, spindle speed on a
 * mill — and those are the only reason anyone was tempted to write three interfaces.
 *
 * So the driver DECLARES which of them it has, exactly as `EMBODIMENT_KINDS.out` declares what a machine
 * can be driven through. A caller asks the capability, not the class. The alternative — three interfaces,
 * or `setTemp` present-and-silently-ignored on a laser — makes "did that work?" unanswerable, and a
 * silently dropped setpoint on a machine holding a spinning cutter is the wrong kind of quiet.
 */
export const FAB_CAPABILITIES = ["temp", "spindle", "laser", "feed_override"] as const;
export type FabCapability = (typeof FAB_CAPABILITIES)[number];

/** The lifecycle phase a printer is in. `error` covers a fault (thermal runaway, disconnect, bad job). */
export type PrinterPhase = "idle" | "printing" | "paused" | "error";

/**
 * A structured operating snapshot of a printer — the frame published on the embodiment's `status` channel
 * (kind `"status"`, format `"printer-status-v1"`). Temps in °C, progress in [0,100]. `nozzleTargetC`/
 * `bedTargetC`/`error` are optional enrichers a UI can show but callers may ignore.
 */
export interface PrinterStatus {
  phase: PrinterPhase;
  /**
   * Current hot-end temperature, °C. **Absent means nobody measured it** — a laser cutter has no hot
   * end, and reporting 0 there would be a reading nobody took.
   *
   * This is NOT the same question as the `temp` CAPABILITY, and the original wording here said it was:
   * "present only on a machine with the `temp` capability". A Prusa on the Buddy firmware refutes that
   * — it measures both temperatures and can command neither, because PrusaLink's HTTP surface has no
   * temperature route at all. So it reports these fields with an EMPTY capability list, and it is
   * right to.
   *
   * Reading and writing are separate facts. A capability says what the machine will accept; a present
   * field says what it told you. Conflating them would either hide a real measurement or imply a
   * setpoint that will be refused.
   */
  nozzleTempC?: number;
  /** Current heated-bed temperature, °C. Same rule as {@link nozzleTempC} — measured, not commandable. */
  bedTempC?: number;
  /** Fraction of the current job completed, 0–100 (0 when idle). */
  progressPct: number;
  /** The job currently loaded/printing, if any. */
  jobId?: string;
  /** Commanded hot-end setpoint, °C (when a job/setTemp has set one). */
  nozzleTargetC?: number;
  /** Commanded bed setpoint, °C. */
  bedTargetC?: number;
  /** Human-readable fault detail when `phase === "error"`. */
  error?: string;
  /**
   * Machine position in work coordinates, mm. Present when the firmware streams it — GRBL reports
   * `MPos`/`WPos` on every status poll, Marlin does not — so absent means "not reported", never "0,0,0".
   */
  position?: { x: number; y: number; z: number };
  /** Spindle speed, rpm. Mills (`spindle` capability). */
  spindleRpm?: number;
  /** Beam power, 0-100. Cutters/engravers (`laser` capability). */
  laserPowerPct?: number;
  /** Feed-rate override as a percentage of the programmed feed; 100 = run the toolpath as written. */
  feedOverridePct?: number;
}

/**
 * A print job handed to {@link PrinterControl.start} — the CANONICAL print-job payload (the shape the
 * `printer_start` control carries and the OSS example bridge sends; resolves the example repo's
 * TODO(commandagi) #2 "print-job gcode field shape"). Carries a gcode program either INLINE (`gcode`)
 * or by reference (`gcodeUrl`, fetched by the driver) — exactly one. `filename` is a display label.
 *
 * `bountyId` binds the print to the deliverable it fulfills: a print is a bounty (docs/architecture/economy/ORG_ACTUATORS.md
 * §4/§5), so when the job completes the host camera-verifies the plate and submits that bounty on the
 * unified `/bounties/:id/submit` rail (see background-service `printjob.ts`). Absent ⇒ a bare print with no
 * settlement (a test/demo job).
 */
export interface PrintJob {
  /** Stable job id (echoed in {@link PrinterStatus.jobId} + the settlement/contract binding). */
  id: string;
  /** Inline Marlin gcode program (the lines to stream). Mutually exclusive with {@link gcodeUrl}. */
  gcode?: string;
  /** A URL the driver fetches the gcode program from. Mutually exclusive with {@link gcode}. */
  gcodeUrl?: string;
  /** Optional display filename, e.g. "bracket.gcode". */
  filename?: string;
  /** The bounty this print fulfills — settled via `/bounties/:id/submit` on completion. Optional. */
  bountyId?: string;
}

/** The result of a printer control verb — `ok:false` carries a machine-readable reason. */
export interface PrinterResult {
  ok: boolean;
  error?: string;
}

/**
 * A capability-gated **3D-printer control** provider — the transport-agnostic seam the host drives a
 * printer through, the actuated-machine analogue of {@link PortProvider}/{@link RobotDriver}. The
 * platform layer supplies a concrete driver (FDM gcode over serial, an OctoPrint/Klipper HTTP API, …);
 * host-core polls {@link status} to publish the embodiment's `status` channel and dispatches the lifecycle
 * verbs as answering `control` actions (`printer_start`/`printer_pause`/`printer_resume`/
 * `printer_cancel`/`printer_home`/`printer_set_temp`/`printer_status`, DO-relayed request/response).
 *
 * `available()` gates "is a real printer attached + reachable right now" — a host with no printer wired
 * (or `serialport` not installed) reports false and no `status` channel is announced. `connect()` claims
 * the hardware lazily before the first verb. `status()` returns the last-known snapshot SYNCHRONOUSLY
 * (the driver maintains it from its own temp-polling / job-runner), so publishing never blocks.
 */
export interface PrinterControl {
  /** Stable id of the printer/transport type, e.g. "fdm-marlin-serial". */
  readonly printerType: string;
  /**
   * The machine-specific setpoints this driver actually has. See {@link FAB_CAPABILITIES}: an FDM
   * printer declares `["temp"]`, a laser `["laser", "feed_override"]`, a mill
   * `["spindle", "feed_override"]`. A verb whose capability is not declared is REFUSED loudly rather
   * than accepted and dropped.
   */
  readonly capabilities: readonly FabCapability[];
  /** True once a real printer of this type is attached + usable (embodiment present, transport open-able). */
  available(): boolean | Promise<boolean>;
  /** Open/claim the hardware. Called once before the first verb. Idempotent. */
  connect?(): Promise<void> | void;
  /** Begin printing a job — loads + streams its gcode. Rejected (ok:false) if one is already printing. */
  start(job: PrintJob): Promise<PrinterResult>;
  /** Pause the running job (halt the feed / firmware pause). No-op result when not printing. */
  pause(): Promise<PrinterResult>;
  /** Resume a paused job. */
  resume(): Promise<PrinterResult>;
  /** Cancel the running/paused job, turn off heaters, and return to idle. */
  cancel(): Promise<PrinterResult>;
  /** Home all axes (Marlin `G28`, GRBL `$H`). */
  home(): Promise<PrinterResult>;
  /** Set hot-end and/or bed temperature setpoints (no wait). Requires the `temp` capability. */
  setTemp?(t: { nozzle?: number; bed?: number }): Promise<PrinterResult>;
  /** Set spindle speed in rpm; 0 stops it. Requires the `spindle` capability. */
  setSpindle?(rpm: number): Promise<PrinterResult>;
  /** Set beam power, 0-100; 0 disables the beam. Requires the `laser` capability. */
  setLaserPower?(pct: number): Promise<PrinterResult>;
  /** Scale the programmed feed rate, percent. 100 = as written. Requires the `feed_override` capability. */
  setFeedOverride?(pct: number): Promise<PrinterResult>;
  /** The last-known operating snapshot (maintained by the driver; returns synchronously). */
  status(): PrinterStatus;
  /** Release the transport / stop internal timers. Idempotent. */
  dispose?(): Promise<void> | void;
}

/**
 * Does this machine have that setpoint? The single question every caller should ask before reaching for
 * an optional verb, so "a laser has no bed" is answered from the DECLARATION rather than from a
 * `typeof f.setTemp === "function"` probe — the method being present is an implementation accident and
 * the capability list is the contract.
 */
export function fabSupports(f: PrinterControl, cap: FabCapability): boolean {
  return f.capabilities.includes(cap);
}

/** A visible window on the host (for window-scoped streaming + the agent's list_windows tool). */
export interface WindowInfo {
  id: string;
  title: string;
}

/** One element of compositional structure — mirrors @commandagi/core `StructureElement` (kept local so
 *  host-core stays dependency-free). Bbox is in the capture's coordinate space (see {@link StructureCapture}). */
export interface StructureElementLite {
  bbox: { x: number; y: number; width: number; height: number };
  tag?: string;
  class_name?: string;
  aria_role?: string;
  text?: string;
}
/** A captured accessibility/compositional structure — the flat shape the DO + MCP tools consume. */
export interface StructureCapture {
  /** Where it came from — "ax" (macOS), "uia" (Windows), "atspi" (Linux), "cdp" (a watched tab). */
  source: string;
  /** The coordinate space the bboxes live in (so callers can normalize against the frame). */
  viewport?: { width: number; height: number };
  elements: StructureElementLite[];
}
/**
 * A capability-gated **accessibility / compositional structure** source — the OS's own UI tree
 * (macOS AXUIElement, Windows UI Automation, Linux AT-SPI). Injected by the platform layer; when
 * `available()` is falsy the host answers structure requests as unsupported. `capture(channelId?)`
 * returns the current structure for the screen (default) or a window channel (`win:<id>`). This is the
 * native-desktop analogue of the watched-tab CDP path — same {@link StructureCapture} shape.
 */
export interface StructureProvider {
  available(): boolean | Promise<boolean>;
  capture(channelId?: string): Promise<StructureCapture>;
  dispose?(): Promise<void> | void;
}

/** One local port a host exposes under the embodiment's `dev/` tree (docs/architecture/platform/SERVERLESS_OS.md §2c). */
export interface LocalPortInfo {
  portId: string;
  kind: "serial" | "hid" | "usb" | "tcp";
  label: string;
  /** e.g. "/dev/ttyUSB0", "localhost:3000", a HID/USB path. */
  path?: string;
}

/**
 * A capability-gated **local-port broker** (docs/architecture/platform/SERVERLESS_OS.md §2c) — the transport behind a
 * embodiment's `dev/tty|hid|usb|net/*` files. The host exposes an ALLOWLIST of local ports (serial/HID/USB
 * or a forwarded TCP socket) and brokers reads/writes over the existing control channel: the DO relays
 * `dev_ports_list`/`dev_port_open`/`dev_port_read`/`dev_port_write` as `control` actions and awaits the
 * `action_result` (bounded, request/response). Bytes ride as base64. `available()` falsy → the host
 * answers port requests as unsupported. A port a host doesn't declare is never reachable — the host is
 * the consent boundary (a user opts a port in, like a browser's WebSerial prompt).
 */
export interface PortProvider {
  available(): boolean | Promise<boolean>;
  list(): Promise<LocalPortInfo[]>;
  open(portId: string, opts?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>;
  /** Read up to `maxBytes` buffered bytes (base64). Empty base64 = nothing buffered yet. */
  read(
    portId: string,
    maxBytes?: number,
  ): Promise<{ ok: boolean; base64?: string; error?: string }>;
  write(portId: string, base64: string): Promise<{ ok: boolean; error?: string }>;
  close?(portId: string): Promise<{ ok: boolean; error?: string }>;
  dispose?(): Promise<void> | void;
}

/**
 * A capability-gated **continuous** structure source — the pull-and-publish dual of
 * {@link StructureProvider}. Where a StructureProvider *answers* a one-shot `capture_structure`
 * request (DOM-eyes on demand), a StructureSource is polled on an interval and its snapshots are
 * PUBLISHED as `data` (kind `"structure"`, format `structure-v1`) on the channel it describes — so the
 * a11y/UI tree becomes a first-class *stream* riding alongside the visual frames of the same surface
 * (docs/architecture/platform/SERVERLESS_OS.md → `<channel>.structure.jsonl`). This is what makes "pixels AND structure,
 * simultaneously" the default: pixels are the general fallback, the tree is the convenient shortcut,
 * both feeding world state. A phone's Android AccessibilityService implements BOTH interfaces (answer +
 * stream); a source whose `available()` is falsy is simply never published. `pull()` returns the next
 * snapshot, or null when nothing changed / none is ready this tick.
 */
export interface StructureSource {
  available(): boolean | Promise<boolean>;
  pull(): Promise<StructureCapture | null>;
  /** Remotely turn the stream on/off (operator start/stop). See {@link AudioSource.setEnabled}. */
  setEnabled?(on: boolean): void | Promise<void>;
  dispose?(): Promise<void> | void;
}

// ─── Non-visual sensor sources (capability-gated "if available") ────────────────
//
// These mirror the injected-adapter style above: host-core stays platform-agnostic and just knows
// *when* and *how* to publish; the platform layer (background-service CLI tools, an Expo native module, …)
// decides whether a real source exists. A source whose `available()` resolves falsy is simply never
// announced — no channel, no data — so a embodiment that lacks a mic or a lidar just doesn't offer them.

/** A pulled audio clip: short encoded bytes (base64) + its mime, ready to inline as a `data:` URL. */
export interface AudioSample {
  /** Base64-encoded audio bytes (e.g. a ~1s Opus/WebM or WAV clip). */
  base64: string;
  /** Mime of the bytes, e.g. "audio/webm", "audio/ogg", "audio/wav". */
  mime: string;
  /** Optional codec/container hint forwarded as the `data` message `format` (e.g. "opus", "wav"). */
  format?: string;
  /**
   * The clip's EXTENT, when the source knows it: how many samples it holds, at what rate.
   *
   * Both or neither (docs/architecture/platform/TIME.md). Together they let the host stamp this clip as a DENSE
   * value that tiles exactly against the previous one, which is the only way a dropped microphone
   * packet is ever detectable: without them, a train of one-second clips with a 200 ms hole in the
   * middle is indistinguishable from a train with no hole, because every clip is individually valid and
   * the concatenation is simply short. Counted in SAMPLES rather than milliseconds because a sample
   * index cannot drift and a millisecond count of 48 kHz audio can.
   *
   * A source that genuinely does not know (a container it did not decode) omits both, and the clip is
   * stamped as a point sample — honest, and visibly sparse, rather than a duration it invented.
   */
  sampleRate?: number;
  /** Number of audio frames (samples per channel) in `base64`. Requires `sampleRate`. */
  frames?: number;
}

/**
 * A capability-gated microphone/audio source. Injected by the platform layer. When `available()` is
 * falsy the host never announces an audio channel. `pull()` returns the next short clip, or null if
 * nothing is ready this tick (the loop simply skips publishing).
 */
export interface AudioSource {
  available(): boolean | Promise<boolean>;
  pull(): Promise<AudioSample | null>;
  /** Remotely turn the sensor on/off (operator start/stop). Optional: when absent the host just gates
   *  publishing; when present, the platform should also release/re-acquire the underlying hardware
   *  (stop the recorder, power down the depth session) so "off" actually saves battery/privacy. */
  setEnabled?(on: boolean): void | Promise<void>;
  /** Free any native handles / stop the underlying recorder. */
  dispose?(): Promise<void> | void;
}

/** A pulled point-cloud / lidar frame: either inline bytes (base64) or a ready-made artifact URL. */
export interface PointCloudSample {
  /** Base64-encoded point-cloud bytes (e.g. the `cagipcd1` binary format). Mutually exclusive with `url`. */
  base64?: string;
  /** A ready-made artifact URL referencing the bytes. Mutually exclusive with `base64`. */
  url?: string;
  /** Binary layout hint forwarded as the `data` message `format` (e.g. "cagipcd1"). */
  format: string;
  /** Mime for the inline `data:` URL when `base64` is used; defaults to application/octet-stream. */
  mime?: string;
}

/**
 * A capability-gated point-cloud / lidar source (depth sensor, ARKit lidar, a FIFO emitting
 * `cagipcd1`, …). When `available()` is falsy the host never announces a lidar/pointcloud channel.
 * `pull()` returns the next frame, or null when none is ready.
 */
export interface PointCloudSource {
  available(): boolean | Promise<boolean>;
  pull(): Promise<PointCloudSample | null>;
  /** Remotely turn the sensor on/off — e.g. start/stop the ARKit depth session. See {@link AudioSource.setEnabled}. */
  setEnabled?(on: boolean): void | Promise<void>;
  dispose?(): Promise<void> | void;
}

/** One sparse force/tactile reading — mirrors @commandagi/core ForceReading (kept local so host-core stays dependency-free). */
export interface ForceReading {
  id: string;
  pos?: [number, number, number];
  f?: [number, number, number];
  n?: number;
  unit?: string;
}
/** A frame of sparse force readings in channel space (a glove's taxels, an F/T sensor) at one instant. */
export interface ForceSample {
  readings: ForceReading[];
  t?: number;
  frame?: string;
}
/**
 * A capability-gated **force/tactile** source — sparse readings, not a dense image. Announced as a
 * `force` channel and streamed as `force-v1` JSON over the `data` message **only if** `available()`
 * is truthy. E.g. force-sensitive gloves (BLE/HID), a robot F/T sensor, or a sim contact solver.
 */
export interface ForceSource {
  available(): boolean | Promise<boolean>;
  pull(): Promise<ForceSample | null>;
  /** Remotely turn the sensor on/off. See {@link AudioSource.setEnabled}. */
  setEnabled?(on: boolean): void | Promise<void>;
  dispose?(): Promise<void> | void;
}

/**
 * A native, embodiment-authoritative integration such as Apple Health, Android Health Connect, EventKit,
 * Photos, or HomeKit. Unlike a cloud OAuth integration, the provider and permission store live on the
 * host. The server only relays an explicitly targeted call to a reachable embodiment.
 *
 * `authorize`-style operations must reject remote invocation; the native connection UI invokes those
 * directly from a foreground user gesture. `HostClient` enforces this again from the core registry.
 */
export interface EdgeIntegrationProvider {
  /** Stable id from `@commandagi/core` edgeIntegrations(). */
  readonly id: string;
  /** Stable shim key declared by one manifest target (for diagnostics and duplicate detection). */
  readonly shim: string;
  /** Real runtime probe: API + hardware + permission + distribution approval, not a platform-name guess. */
  available(): Promise<boolean>;
  /** Execute one provider operation locally. Results must be JSON-serializable. */
  call(operation: string, args: Record<string, unknown>): Promise<unknown>;
  /**
   * Event types this shim can emit while connected (for example `notification.posted` or
   * `message.received`). Declaring events is not enough to publish them: `subscribe` must also be
   * implemented and the provider must pass its runtime availability probe.
   */
  readonly events?: readonly string[];
  /**
   * Subscribe to realtime observations owned by this edge. HostClient exposes the first available
   * event-capable shim for an integration as a structured `integration:<id>` stream, so the normal
   * stream trigger/wake machinery can react without adding provider branches to the Worker.
   *
   * Return an unsubscribe function. The host invokes it on disconnect/reconnect and stop.
   */
  subscribe?(emit: (event: EdgeIntegrationEvent) => void): (() => void) | Promise<() => void>;
  /**
   * Release provider-owned content, listeners, and native resources on terminal HostClient stop.
   * This is not called for a transient socket reconnect; subscription teardown handles that case.
   */
  dispose?(): Promise<void> | void;
}

export interface EdgeIntegrationEvent {
  /** Stable event id declared by the integration/binding. */
  event: string;
  /** JSON-serializable, provider-normalized body. */
  payload: Record<string, unknown>;
  /** Observation time at the owning edge. Defaults to the host clock. */
  observedAt?: number;
  /** Optional provider event id used for deduplication by downstream consumers. */
  id?: string;
}

/**
 * A capability-gated **visual** source — an *additional* image stream beyond the host's primary
 * `channel` (which is the screen capture loop, or manually-pushed camera frames). Announced as its
 * own channel and streamed via `frame` **only if** `available()` is truthy. This is how one host
 * exposes several visual modalities at once: e.g. a phone driving a robot publishes its rear camera
 * (the primary channel) *and* its screen (`kind: "screen"`) *and* its front camera (`kind: "camera"`)
 * — each a separate {@link VisualSource}. `pull()` returns the next frame, or null when none is ready.
 */
export interface VisualSource {
  available(): boolean | Promise<boolean>;
  pull(): Promise<CapturedFrame | null>;
  /** Remotely turn the stream on/off (operator start/stop). See {@link AudioSource.setEnabled}. */
  setEnabled?(on: boolean): void | Promise<void>;
  dispose?(): Promise<void> | void;
}

// ─── Output sources (the dual of sensors: things a host can DRIVE, not read) ────
//
// Presence (docs/architecture/platform/PRESENCE.md): beyond capturing a screen and acting on it, a host can present a scene
// onto a real display and speak out of a speaker. Like sensor sources these are capability-gated and
// injected by the platform layer — a host with no extra display/speaker just doesn't advertise them.

import type { OutputSpecLite } from "./protocol.js";

/**
 * A capability-gated provider of the host's physical OUTPUTS — monitors, external HDMI/AirPlay
 * screens, the embodiment's own screen, speakers. The dual of a sensor source: `list()` enumerates what
 * the platform can present/speak on, re-run on hotplug. When `available()` is falsy the host advertises
 * no outputs. Injected by the platform layer (Electron `screen.getAllDisplays`, RN native module, …).
 */
export interface OutputProvider {
  available(): boolean | Promise<boolean>;
  list(): Promise<OutputSpecLite[]> | OutputSpecLite[];
  dispose?(): Promise<void> | void;
}

/**
 * A capability-gated **audio sink** — plays a clip out of a embodiment speaker (the dual of
 * {@link AudioSource}). `play()` resolves when playback *starts* and reports the clip's duration when
 * known, so the host can duck the mic for exactly that long and (for a `face` scene) drive the mouth.
 * `req` is a `@commandagi/core` PlayAudioRequest (typed loosely to keep host-core dependency-free).
 */
export interface AudioSink {
  available(): boolean | Promise<boolean>;
  /** Begin playing. Returns `{ durationMs }` when known (so the host can duck the mic precisely). */
  play(
    req: Record<string, unknown>,
  ): Promise<{ durationMs?: number } | void> | { durationMs?: number } | void;
  /** Stop any current playback (barge-in / present_stop). */
  stop?(): void | Promise<void>;
  /** Speak text with embodiment-local TTS when no server-synth clip is available (fallback path). Returns
   *  `{ durationMs }` when known. Absent ⇒ the host can only play ready-made clips. */
  say?(
    text: string,
    opts?: { voice?: string },
  ): Promise<{ durationMs?: number } | void> | { durationMs?: number } | void;
  dispose?(): Promise<void> | void;
}

export type { OutputSpecLite };

/**
 * WINDOW capability (docs/architecture/platform/SURFACES.md §2d) — enumerate + capture individual OS windows, so a
 * `stream_window` control can pin ONE window as its own live channel. A pure CAPABILITY PROVIDER (like
 * {@link TerminalProvider} / audio / force): a embodiment that can see its windows offers it, one that can't
 * doesn't. NOT a "computer" — the harness never bundles capture+input+fs+shell+window into one fat
 * embodiment type; each rides its own channel/capability. Injected into HostClient as `windows`.
 */
export interface WindowProvider {
  /** Enumerate visible windows. */
  listWindows(): Promise<WindowInfo[]>;
  /** First visible window whose title contains `match` (case-insensitive), or null. */
  findWindow(match: string): Promise<WindowInfo | null>;
  /** Capture a single window scaled, or null if it has closed. */
  captureWindow(windowId: string, scale?: number): Promise<CapturedFrame | null>;
}

/**
 * FILE capability (docs/architecture/platform/SURFACES.md §2e) — first-class read/write/list of the host's own
 * filesystem, so `fs_read` / `fs_write` / `fs_list` controls answer against the real disk and a
 * `stream_file` control can pin ONE file as a live-updating channel (a log, build output, a config).
 * A pure CAPABILITY PROVIDER like {@link WindowProvider} / {@link TerminalProvider}: a host that exposes
 * its disk offers it, one that doesn't (a phone, a camera) omits it. Injected into HostClient as `files`.
 */
export interface FileProvider {
  /** Read a file (relative paths rooted at the host's home dir); capped (~100KB). */
  fsRead(path: string): Promise<string>;
  /** Write a file, creating parent dirs. Returns a short status string. */
  fsWrite(path: string, text: string): Promise<string>;
  /** List a directory (relative paths rooted at home). */
  fsList(path: string): Promise<string>;
}

/** One entry in a {@link FileBroker} directory listing. */
export interface FileBrokerEntry {
  name: string;
  isDir: boolean;
  /** Bytes (0 for a dir). */
  size: number;
  /** Last-modified, ms since epoch. */
  mtime: number;
}
/** A single-node stat from a {@link FileBroker}. `exists:false` ⇒ nothing at that path. */
export interface FileBrokerStat {
  exists: boolean;
  isDir: boolean;
  size: number;
  mtime: number;
}

/**
 * FILE BROKER (docs/architecture/platform/NETWORK_FS.md §4b, layer A) — the on-demand, EXPORTS-SCOPED counterpart of
 * {@link PortProvider}, for FILES. Where {@link FileProvider} gives the agent broad whole-file access to
 * the host's HOME dir, a FileBroker exposes ONLY an explicit host-declared allowlist of exported roots
 * (the consent boundary, exactly like {@link PortProvider}'s port allowlist — a path outside every export
 * answers `not_exported`), with structured `stat`/`list`, RANGED `read` (base64), and `tail` (a log-slice
 * pull) so the cloud can serve a `remote-host` Drive mount by reaching in for ONE file / one slice on
 * demand — the servo-motor log case — without the embodiment ever syncing the tree. Bounded: base64 chunks
 * under a per-op byte cap, request/response like `dev_port_read`, NOT the streaming spine. A host that
 * exports nothing reports `available() === false`. Injected into HostClient as `fileBroker`.
 */
export interface FileBroker {
  /** True once the host has declared ≥1 exported root. */
  available(): boolean | Promise<boolean>;
  /** Resolve one node under the exports (or `{exists:false}`); throws `not_exported` if outside them. */
  stat(path: string): Promise<FileBrokerStat>;
  /** List a directory under the exports; throws `not_exported` / `not_found`. */
  list(path: string): Promise<FileBrokerEntry[]>;
  /** Ranged read → base64, capped per op. `eof` marks the file's end within/after the window. */
  read(
    path: string,
    opts?: { offset?: number; length?: number },
  ): Promise<{ base64: string; size: number; eof: boolean }>;
  /** Write base64 bytes (only where the export is writable; else throws `not_writable`). */
  write(path: string, base64: string): Promise<{ ok: boolean; bytes: number }>;
  /** Tail bytes AFTER offset `after` (a log slice); returns the slice + the `next` offset to resume from. */
  tail(
    path: string,
    opts?: { after?: number; maxBytes?: number },
  ): Promise<{ base64: string; next: number; eof: boolean }>;
  dispose?(): void | Promise<void>;
}

/**
 * SHELL capability (docs/architecture/platform/SURFACES.md §2f) — run a one-shot command on the host and get its
 * combined output back, so an `exec` control answers against the real machine. A pure CAPABILITY
 * PROVIDER like {@link FileProvider} / {@link WindowProvider}: a host that exposes its shell offers it,
 * one that doesn't omits it. (For a LONG-running / interactive command, use {@link TerminalProvider} —
 * a live streamed terminal surface — instead.) Injected into HostClient as `shell`.
 */
export interface ShellProvider {
  /**
   * Run a shell command in the host's home dir (bounded timeout + output cap). Returns combined output.
   *
   * `env` is the caller's resolved drive-cascade environment (org ‹ user ‹ project, secrets decrypted —
   * `@commandagi/core` `env-vars.ts`), MERGED OVER the host process environment so the command finds the
   * same keys it would in a terminal on the same machine. An implementation must not replace the host
   * environment with it: dropping PATH/HOME would break the command it is meant to enable.
   */
  exec(command: string, opts?: { env?: Record<string, string> }): Promise<string>;
}

/**
 * PROCESS capability (docs/architecture/platform/SURFACES.md §2h) — spawn ONE program directly from an argv vector,
 * optionally feeding it stdin, with **no shell anywhere in the path**. Strictly weaker than
 * {@link ShellProvider}, and deliberately so: running a Python cell, a linter, or a compiler needs a
 * process, not a shell — the shell only ever showed up because callers embedded their payload in shell
 * grammar (a heredoc, a quoted `-c`, a pipeline) to get it there. Passing the payload on stdin removes
 * that accident, so a host that can start a process but has no `/bin/sh` (a sandbox, a locked-down
 * appliance, a non-POSIX runtime) can still run the work.
 *
 * A host that offers `shell` should normally offer `process` too (it is the easier of the two); a host
 * that offers only `process` is exactly the case this exists for. Injected into HostClient as `processes`
 * and reached by the `spawn` control. Quoting is never the caller's problem here: argv elements and the
 * stdin blob are passed through verbatim.
 */
export interface ProcessProvider {
  /**
   * Spawn `argv[0]` with `argv.slice(1)` as arguments — never through a shell. `stdin`, when given, is
   * written to the child's stdin which is then closed. Resolves with combined stdout+stderr (capped) and
   * the exit code; rejects only if the program could not be started at all.
   */
  spawn(
    argv: string[],
    opts?: { stdin?: string; cwd?: string; timeoutSec?: number; env?: Record<string, string> },
  ): Promise<{ output: string; exitCode: number }>;
}
