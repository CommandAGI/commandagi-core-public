/**
 * The **runtime-facing** wire protocol — the JSON envelope a host (the thing that *is* a embodiment:
 * a cloud VM runtime, a phone, a registered laptop) exchanges with its thread's AgentThread
 * Durable Object over WebSocket.
 *
 * This is deliberately the `type`-keyed envelope used by `deployments/workloads/machines/desktop-vm-runtime/agent/main.py` and the native
 * Swift/Kotlin phone bridges — NOT the `t`-keyed browser-facing `ClientMessage`/`ServerMessage` in
 * `@commandagi/core`. The DO bridges between the two. Keep this file dependency-free so it can be
 * bundled into Node, Electron, and React Native alike.
 */

// `control-url.mjs` is itself zero-dependency (see its header), so importing it here does not break
// the dependency-free property above.
import { runtimeControlUrl } from "./control-url.mjs";
// The one ontology's channel shape (docs/devices.md). Type-only: this file stays free of runtime dependencies.
import type { Channel as DeviceChannel } from "../../../domain/world/embodiments.js";

export type { DeviceChannel };

/**
 * The capture-time stamp every media message carries — structurally identical to `@commandagi/core`'s
 * `Stamp`, mirrored here (like {@link OutputSpecLite}) so this file keeps its zero-runtime-dependency
 * property for the React Native and Electron bundles.
 *
 * Before this existed, `frame` and `data` carried no time at all: the AgentThread DO stamped
 * `Date.now()` on arrival, so a stream's recorded timeline described the network rather than the
 * capture, and two channels sampled in the same instant landed at different times whenever they arrived
 * in different messages. Aligning a microphone to the camera beside it was not merely unimplemented —
 * the information required to do it never left the host.
 *
 * The rules a producer must honour (docs/architecture/platform/TIME.md):
 *  • ONE {@link StampClock} per host, shared by every channel. That is what makes intra-embodiment alignment
 *    exact — same clock id ⇒ directly comparable ⇒ no correspondence and no error bar. A per-channel
 *    clock would route the tightest alignment in the system through its loosest mechanism.
 *  • `timebase` is the channel's OWN unit — `{1,48000}` for 48 kHz audio, `{1001,30000}` for NTSC video,
 *    `{1,1000000}` for a screen grabber that has nothing finer. Never a normalized one: counting in the
 *    signal's own units is what cannot drift.
 *  • `duration` is honest. 48 audio samples is `48`. A still whose frame interval the producer does not
 *    know is `0` — a point sample. An invented duration is a claim about coverage a consumer will act on.
 *  • `epoch` names the CLOCK's origin, not the socket's. It changes when the monotonic clock
 *    RESTARTS — a new host process, a reloaded document, a forked sim — and a reconnect that
 *    resumes the same process KEEPS it, because that clock never restarted and its old stamps
 *    are still comparable to its new ones. `seq` restarts with the epoch.
 */
export interface StampClock {
  /** Stable owner name, e.g. `embodiment:<id>`. */
  id: string;
  /** `monotonic` for a capture host; see `@commandagi/core`'s `ClockDomain` for the full set. */
  domain: "wall" | "monotonic" | "media" | "sim" | "musical";
  /**
   * Opaque origin token for the clock's ORIGIN. A new epoch is a new, incomparable clock.
   *
   * It changes when the clock RESTARTS, never merely because the transport did. This doc asserted
   * the opposite until 2026-09-11 — that a reconnect minted a new epoch, the two causes written
   * as one — and so contradicted its own producer:
   * `clock.ts`'s `newClockEpoch()` is called once per host, `createHostStampSource` is a field
   * initializer on `HostClient`, and the one reassignment (`rekeyStampSource`) explicitly
   * KEEPS the epoch across registration. `clock.ts` was right and this was wrong: a socket
   * that drops and comes back on a process whose `performance.now()` never restarted is ONE
   * timeline, and calling it two would throw away every correspondence the hub had measured
   * for a clock that is still running.
   *
   * The distinction is load-bearing beyond alignment: a gap on the SAME epoch means the
   * machine kept its state (same desktop, same processes, same shell history), which is a
   * PAUSE; a new epoch means the state this timeline was about is gone, which is an END.
   * See `docs/architecture/platform/RECORDING.md` — a ComputerSession's lifecycle is exactly this field.
   */
  epoch: string;
}

/** See {@link StampClock}. `start`/`duration` are integer tick counts in `timebase`, on `clock`. */
export interface Stamp {
  clock: StampClock;
  timebase: { num: number; den: number };
  start: number;
  duration: number;
  /** Monotone per-channel counter from 0 — the loss detector no timestamp can be. */
  seq: number;
}

/** Exact ephemeral evidence carried beside a derived observation.
 *
 * The receiving hub validates this against the observation's declared `origins`, retains it only in a
 * bounded causal cache, and strips it before any viewer/model event. Kept dependency-free like the rest
 * of this runtime protocol so native and browser hosts can implement the same transducer contract.
 */
export interface OriginArtifact {
  origin: {
    source: { embodimentId: string; channelId: string };
    ref: string;
    seq?: number;
    at: number;
  };
  url: string;
  kind: string;
  format?: string;
}

/** A stream a embodiment exposes (full screen, a window, a camera, depth, …). */
export interface ChannelSpec {
  channelId: string;
  label: string;
  /** Conventional stream kind: "screen" | "window" | "camera" | "depth" | "pointcloud" | … (open). */
  kind: string;
  /** Open semantic modality label supplied by the producer, when known. */
  modality?: string;
  /** Operations this channel can truthfully serve; `visual` enables exact frame readback. */
  capabilities?: string[];
  /**
   * The same stream as a channel of the device definition (`{ id, dir, medium, format, dialect?, transport? }`,
   * docs/devices.md): what a run records it as. Hosts fill it from `kind` (world/embodiments.js channelOfStream);
   * a receiver that does not know it ignores it.
   */
  channel?: DeviceChannel;
}

/**
 * A live, writable control surface exposed by a runtime.
 *
 * This is deliberately separate from {@link ChannelSpec}: a camera may be readable but not writable,
 * while a headless arm may expose controls without a visual stream. `channelId` is the exact address a
 * caller must put in the control payload; `actions` is an explicit allowlist, never an embodiment-kind
 * inference. Action names are open so a new actuator does not require a protocol release.
 */
export interface ControlSpec {
  channelId: string;
  /** Open projection hint for VFS/UI grouping; never used as action authority. */
  kind?: string;
  /** Exact action names accepted at this address. Wildcards are not part of the contract. */
  actions: readonly string[];
  label?: string;
  /** Optional JSON Schema describing the action payload (or an action-keyed schema map). */
  payloadSchema?: unknown;
  /** The same address as a channel of the device definition, its format read from `actions` (channelOfControl). */
  channel?: DeviceChannel;
}

/** One exact artifact representation accepted by a declared sample sink. `null` means no format. */
export interface SampleSinkAcceptanceLite {
  artifactKind: string;
  artifactFormat: string | null;
}

/**
 * A live, modality-neutral sampled-artifact destination. The authenticated session plus exact
 * embodiment/sink address is the authority; friendly names and embodiment kinds are not addresses.
 */
export interface SampleSinkSpecLite {
  sinkId: string;
  label?: string;
  accepts: SampleSinkAcceptanceLite[];
  maxArtifactBytes?: number;
  maxInFlight?: number;
}

/** Exact immutable source artifact carried by a sample request. */
export interface SampleSinkArtifactLite {
  source: { embodimentId: string; channelId: string };
  ref: string;
  url: string;
  artifactKind: string;
  artifactFormat: string | null;
  capturedAt: number;
  seq?: number;
  sizeBytes?: number;
}

export type SampleSinkReceiptLite =
  | { ok: true }
  | {
      ok: false;
      code: "backpressure" | "refused";
      detail?: string;
      retryAfterMs?: number;
    };

const XY = {
  type: "object",
  properties: {
    x: { type: "number", minimum: -100_000, maximum: 100_000 },
    y: { type: "number", minimum: -100_000, maximum: 100_000 },
  },
  required: ["x", "y"],
  additionalProperties: false,
};

/** Shared bounded schemas for the first-party pointer/keyboard/control vocabulary. */
export const POINTER_PAYLOAD_SCHEMAS = {
  click: XY,
  double_click: XY,
  right_click: XY,
  middle_click: XY,
  move: XY,
  scroll: {
    type: "object",
    properties: {
      x: { type: "number", minimum: -100_000, maximum: 100_000 },
      y: { type: "number", minimum: -100_000, maximum: 100_000 },
      dx: { type: "number", minimum: -100_000, maximum: 100_000 },
      dy: { type: "number", minimum: -100_000, maximum: 100_000 },
    },
    required: ["dy"],
    additionalProperties: false,
  },
} as const;
export const KEYBOARD_PAYLOAD_SCHEMAS = {
  type: {
    type: "object",
    properties: { text: { type: "string", maxLength: 131_072 } },
    required: ["text"],
    additionalProperties: false,
  },
  key: {
    type: "object",
    properties: { key: { type: "string", minLength: 1, maxLength: 256 } },
    required: ["key"],
    additionalProperties: false,
  },
} as const;
export const WAIT_PAYLOAD_SCHEMAS = {
  wait: {
    type: "object",
    properties: { ms: { type: "number", minimum: 0, maximum: 600_000 } },
    additionalProperties: false,
  },
} as const;
export const ROBOT_DRIVER_PAYLOAD_SCHEMAS = {
  joint: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 256 },
      value: { type: "number", minimum: -1, maximum: 1 },
    },
    required: ["name", "value"],
    additionalProperties: false,
  },
  pose: {
    type: "object",
    properties: { pose: { type: "object", additionalProperties: true } },
    required: ["pose"],
    additionalProperties: false,
  },
  gripper: {
    type: "object",
    properties: { value: { type: "number", minimum: -1, maximum: 1 } },
    required: ["value"],
    additionalProperties: false,
  },
  home: { type: "object", additionalProperties: false },
  reset: { type: "object", additionalProperties: false },
  stop: { type: "object", additionalProperties: false },
  move: {
    type: "object",
    properties: { value: { type: "number", minimum: -1, maximum: 1 } },
    additionalProperties: false,
  },
  back: {
    type: "object",
    properties: { value: { type: "number", minimum: -1, maximum: 1 } },
    additionalProperties: false,
  },
  turn: {
    type: "object",
    properties: { value: { type: "number", minimum: -1, maximum: 1 } },
    additionalProperties: false,
  },
} as const;

/** A physical OUTPUT a embodiment advertises (a monitor, an external screen, a speaker) — the dual of a
 *  {@link ChannelSpec}. Mirrors @commandagi/core `OutputSpec`; kept structural so host-core stays
 *  dependency-free. The platform enumerates these; the DO targets present/say + gates them per output. */
export interface OutputSpecLite {
  outputId: string;
  kind: "display" | "speaker";
  label: string;
  width?: number;
  height?: number;
  scale?: number;
  external?: boolean;
  primary?: boolean;
}

/** A control/actuator action targeted at this embodiment (mouse, keyboard, robot joints, …). */
export interface ControlAction {
  /** e.g. "click" | "double_click" | "move" | "type" | "key" | "scroll" | "move"/"turn" (robot). */
  type: string;
  [key: string]: unknown;
}

/** The kinds of help a host can ask a human for, mid-task (mirrors core's PromptKind). */
export type PromptKind = "ask" | "confirm" | "takeover" | "connection";

// ─── Host → DO (outbound) ────────────────────────────────────────────────────

export type HostOutbound =
  | { type: "status"; status: "live" | "paused" | "offline" }
  | {
      type: "channels";
      /** Optional container-resident child served by this same authenticated runtime session. */
      embodimentId?: string;
      channels: ChannelSpec[];
    }
  /** Live writable affordances. Re-announced whenever an addressed surface appears/disappears. */
  | {
      type: "controls";
      /** Optional container-resident child served by this same authenticated runtime session. */
      embodimentId?: string;
      controls: ControlSpec[];
    }
  /** Exact sampled-artifact destinations served by this live session. */
  | {
      type: "sample_sinks";
      /** Optional container-resident child served by this same authenticated runtime session. */
      embodimentId?: string;
      sinks: SampleSinkSpecLite[];
    }
  /** The physical OUTPUTS this embodiment can drive (monitors, external screens, speakers). Announced on
   *  connect + re-announced on hotplug; the DO stores them on the embodiment + surfaces them to viewers for
   *  present/say targeting and per-output owner gating. */
  | { type: "outputs"; outputs: OutputSpecLite[] }
  /** A visual frame. `url` is the FULL-res frame (data: URL with image bytes inlined, or an https
   *  artifact ref) — what the interactive session view + control path want. `low`, when present, is a
   *  cheap downscaled preview of the same frame the DO routes to decorative feed walls instead of `url`
   *  (downscaled once at the source — see docs/architecture/platform/STREAMS.md §6). Absent ⇒ the feed reuses `url`. */
  | {
      type: "frame";
      channelId: string;
      /** Exact open producer-declared stream kind; the receiver never infers this from the channel. */
      kind: string;
      url: string;
      low?: string;
      w?: number;
      h?: number;
      /** Producer-computed 0..1 delta against the last emitted frame. Lets the hub evaluate the
       * exact same change without decoding or re-sampling a wrapped data URL. */
      changeScore?: number;
      /** Locally due periodic or matching-predicate receipts. Match receipts are diagnostic; only a
       * periodic id can become a firing candidate, after durable hub revalidation. */
      firedTriggerIds?: string[];
      /** Structured predicates evaluated beside the source, including nonmatches; diagnostic only. */
      evaluatedTriggerIds?: string[];
      stamp: Stamp;
    }
  /** A non-visual artifact (point cloud, splat, sensor blob) — `url` references the bytes. */
  | {
      type: "data";
      channelId: string;
      kind: string;
      url: string;
      format?: string;
      /** Optional bounded human description of a structured observation. */
      summary?: string;
      /** Causal source references used by a transducer to produce this artifact. */
      origins?: Array<{
        source: { embodimentId: string; channelId: string };
        ref: string;
        seq?: number;
        at?: number;
      }>;
      /** Runtime-only exact evidence for origin-correlated effects. Never broadcast or persisted. */
      originArtifacts?: OriginArtifact[];
      /** Locally due periodic or matching-predicate receipts. Match receipts are diagnostic; only a
       * periodic id can become a firing candidate, after durable hub revalidation. */
      firedTriggerIds?: string[];
      /** Structured predicates evaluated beside the source, including nonmatches; diagnostic only. */
      evaluatedTriggerIds?: string[];
      stamp: Stamp;
    }
  /** This host's answer to a {@link HostInbound} `clock_ping`: the two readings taken on ITS clock, plus
   *  the ping's `t1` echoed back so the hub needs no per-exchange state, plus its clock identity (which
   *  is how the hub learns the host RESTARTED: a new `epoch` discards every prior measurement, while a
   *  host that merely reconnected answers with the epoch it already had). µs. */
  | { type: "clock_pong"; id: string; t1: number; t2: number; t3: number; clock: StampClock }
  | { type: "agent_message"; text: string }
  /** Reply to a runtime `describe` request with the embodiment's physical/sim world contract. */
  | { type: "world_description"; requestId: string; world: unknown }
  /** Echo of an executed action, for the activity log / viewers. With `call` and `running`: a member's call this
   *  host was sent (the control's `call`, said back) has started; its `action_result` is the call's answer. */
  | { type: "actuator"; action: string; payload?: unknown; call?: ControlCall; running?: true }
  /** Reply to an "answering" control (one the DO sent with a `requestId` and awaits): structure
   *  capture, window/port enumeration, etc. The DO matches it to the pending round-trip by requestId
   *  (the same machinery the cloud runtime + editor use). `result` is non-sensitive read-only data. */
  | { type: "action_result"; requestId: string; action: string; result: unknown }
  /** The device-network relay: one push on a stream a caller opened with `host_call` `follow` (to that caller only). */
  | { type: "host_push"; stream: string; data: unknown }
  /** Correlated completion for one exact sample-sink request. Success is never inferred from delivery. */
  | {
      type: "sample_result";
      requestId: string;
      embodimentId: string;
      sinkId: string;
      result: SampleSinkReceiptLite;
    }
  | { type: "prompt"; id: string; kind: PromptKind; question: string; options?: string[] }
  | { type: "configure"; keepaliveSec: number };

/** A member's call a control carries: the call's id, the member (an agent's id) and the turn it is a step of. */
export interface ControlCall {
  id: string;
  turn?: string;
  agentId: string;
}

// ─── DO → Host (inbound) ─────────────────────────────────────────────────────

export type HostInbound =
  | { type: "user_message"; text: string }
  /** Request the host's live physical world/robot descriptor. */
  | { type: "describe"; requestId: string }
  /** `sensors` is an operator-set per-channel on/off map ({ "<channelId>": boolean }); a missing key
   *  means ON. The host stops/starts publishing the matching stream (and toggles the hardware via
   *  the source's setEnabled when present). */
  | {
      type: "config";
      frameIntervalMs?: number;
      keepaliveSec?: number;
      sensors?: Record<string, boolean>;
      /** Modality-agnostic rules for exact source addresses, pushed from the DO. The host may gate
       * scored snapshots and report local predicate receipts, but only periodic due ids are candidates
       * for durable hub reauthorization. */
      triggers?: import("./triggers.js").SourceGateTrigger[];
    }
  /** `requestId`, when present, marks an "answering" control: after performing the action the host
   *  must reply with an {@link HostOutbound} `action_result` carrying the same id (e.g. capture_structure). */
  | {
      type: "control";
      /** Canonical target identity/address; payload mirrors channelId during rolling upgrades. */
      embodimentId?: string;
      channelId?: string;
      action: string;
      payload?: Record<string, unknown>;
      requestId?: string;
      /** The member's call this command is (docs/agent-clis.md § what a thread shows). The host says it back as it
       *  starts the command (`actuator` with `call` and `running`); the command's `action_result` is its answer. */
      call?: ControlCall;
    }
  /** Deliver one exact source artifact to one live, explicitly declared sample sink. */
  | {
      type: "sample";
      requestId: string;
      embodimentId: string;
      sinkId: string;
      artifact: SampleSinkArtifactLite;
    }
  /** "What does your clock say?" — `t1` is the THREAD clock's reading at send, in µs. Answer promptly
   *  with a `clock_pong`: the round trip is the measurement, so any delay the host adds inflates the
   *  uncertainty every one of its stamps will carry. */
  | { type: "clock_ping"; id: string; t1: number }
  | { type: "prompt_response"; id: string; value: string }
  /** The relay: nobody follows this stream any more (its caller went away, or it was never opened). Stop pushing. */
  | { type: "host_stream_closed"; stream: string }
  /** Whether anything on the thread watches this source now: a viewer's or an agent's connection, a driver, or an
   *  open recording. The producer keeps capturing until told otherwise (docs/computer-use.md § captures). */
  | { type: "watch"; embodimentId?: string; watched: boolean }
  | { type: "pause" }
  | { type: "resume" };

/**
 * What a CALL SITE hands {@link import("./client.js").HostClient.send} — the same union, with the media
 * stamp optional.
 *
 * The stamp is minted centrally, in `send`, from the host's one clock; requiring every publisher to
 * build one would put the "same clock everywhere" invariant back in the hands of a dozen call sites,
 * which is exactly where it goes wrong. A publisher that genuinely knows its extent (an audio buffer
 * with a real sample count and a real rate) still supplies its own, and `send` leaves it alone.
 */
export type Unstamped<T> = T extends { stamp: Stamp } ? Omit<T, "stamp"> & { stamp?: Stamp } : T;
export type SendableOutbound = Unstamped<HostOutbound>;

/** Parse a raw WS text frame into a typed inbound message, or null if it isn't one we understand. */
export function parseInbound(raw: string): HostInbound | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || !("type" in msg)) return null;
  const t = (msg as { type?: unknown }).type;
  if (
    t === "user_message" ||
    t === "describe" ||
    t === "config" ||
    t === "control" ||
    t === "sample" ||
    t === "clock_ping" ||
    t === "prompt_response" ||
    t === "watch" ||
    t === "pause" ||
    t === "resume" ||
    t === "host_stream_closed"
  ) {
    return msg as HostInbound;
  }
  return null;
}

/**
 * Convert an `https://…`/`http://…` control URL into the `wss://…?runtime=1&role=agent&token=…`
 * form used by `client.ts` for the native host / Electron desktop / Expo mobile connection.
 *
 * Found live here — a TENTH, previously unnamed copy of the runtime control-URL contract — while
 * consolidating the eight/nine hand-built copies across services/* onto
 * `@commandagi/host-core/control-url` (docs/records/findings/2026-09-09-runtime-control-url-eight-hand-
 * spellings-one-owner.md). This file keeps its own scheme conversion (`https:`→`wss:`) — that part is
 * genuinely specific to this consumer, since the Python runtimes receive
 * `COMMANDAGI_CONTROL_URL` and do their OWN conversion before calling the shared producer — but the
 * query-string tail now comes from the one producer instead of a third independent spelling of it.
 */
export function toRuntimeWsUrl(controlUrl: string, token: string): string {
  const base = controlUrl.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
  return runtimeControlUrl(base, token);
}

/** Build a `data:` URL from base64 image bytes. */
export function dataUrl(base64: string, mime = "image/jpeg"): string {
  return `data:${mime};base64,${base64}`;
}
