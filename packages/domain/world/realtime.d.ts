/** Types for realtime.js: the realtime session engine (docs/realtime-agents.md). */

export type AudioFormat = "g711-ulaw@8000" | "pcm16@8000" | "pcm16@16000" | "pcm16@24000";
export type MediaSource = "mic" | "phone" | "camera" | "screen" | "unit";

export declare const REALTIME_IN: readonly string[];
export declare const REALTIME_OUT: readonly string[];
export declare const AUDIO_FORMATS: readonly AudioFormat[];
export declare const MEDIA_SOURCES: readonly MediaSource[];
export declare const SOURCE_AUDIO: Readonly<Record<"phone" | "mic", AudioFormat>>;
export declare const DTMF_DIGITS: RegExp;
export declare const REALTIME_EVENTS: readonly string[];
export declare const END_STATES: readonly ["ended", "failed", "unknown"];

export declare class RealtimeError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export interface RealtimeCapability {
  in: readonly string[];
  out: readonly string[];
  audio: { in: readonly AudioFormat[]; out: readonly AudioFormat[] } | null;
  fps: number | null;
  hz: number | null;
  minutes: number | null;
  videoMinutes: number | null;
}
export declare function realtimeOf(harness: unknown): RealtimeCapability | null;

export interface RealtimeDetail {
  protocol: "openai-realtime" | "gemini-live";
  service: string;
  need: string;
  auth: "bearer" | "query";
  voice?: string;
  transcriber?: string;
  url(model: string): string;
}
export declare const REALTIME_DETAILS: Readonly<Record<string, RealtimeDetail>>;

/** One medium of a session; a unit's `medium` is its channel's (video: its frames go to the model). */
export interface SessionMedium {
  source: MediaSource;
  ref?: string;
  channel?: string;
  medium?: "records" | "video";
}
export declare const UNIT_MEDIA: readonly ["records", "video"];
export declare function isVideo(m: { source: string; medium?: string }): boolean;

export interface SessionPlan {
  harness: string;
  in: readonly string[];
  out: readonly string[];
  media: readonly SessionMedium[];
  reply: "audio" | "text";
  audio: { media: AudioFormat; modelIn: AudioFormat; modelOut: AudioFormat | null } | null;
  fps: number | null;
  hz: number | null;
  minutes: number;
  costMicros: number | null;
  /** The page's video sources the person may turn on and off in this session (a microphone session of a harness that sees). */
  shows: readonly ("camera" | "screen")[];
  /** The minute cap once video shows, when the harness declares a shorter one for video. */
  videoMinutes: number | null;
}
export declare function sessionPlan(
  harness: unknown,
  request?: {
    media?: SessionMedium[];
    budget?: { fps?: number; hz?: number; minutes?: number; costMicros?: number };
    reply?: "audio" | "text";
  },
): SessionPlan;

export declare function ulawToLinear(u: number): number;
export declare function linearToUlaw(s: number): number;
export declare function decodeAudio(bytes: Uint8Array, format: AudioFormat): Int16Array;
export declare function encodeAudio(pcm: Int16Array, format: AudioFormat): Uint8Array;
export declare function resample(pcm: Int16Array, from: number, to: number): Int16Array;
export declare function convertAudio(bytes: Uint8Array, from: AudioFormat, to: AudioFormat): Uint8Array;
export declare function audioSeconds(byteLength: number, format: AudioFormat): number;
export declare function dtmfTones(digits: string, rate?: number, opts?: { toneMs?: number; gapMs?: number; level?: number }): Int16Array;
export declare function createDtmfDetector(rate?: number): (pcm: Int16Array) => string;
export declare function detectDtmf(pcm: Int16Array, rate?: number): string;
export declare function toBase64(bytes: Uint8Array): string;
export declare function fromBase64(b64: string): Uint8Array;

export interface RealtimeWire {
  setup(plan: SessionPlan, opts: { model: string; instructions: string; tools: unknown[]; voice?: string; transcriber?: string }): unknown[];
  audio(b64: string, plan: SessionPlan): unknown[];
  frame(b64: string, mime?: string, id?: string): unknown[];
  /** Delete one item of the provider's conversation (a frame no longer needed); absent where the wire cannot. */
  forget?(id: string): unknown[];
  text(text: string): unknown[];
  respond(): unknown[];
  toolResult(call: string, name: string, output: unknown, after?: unknown[]): unknown[];
  decoder(plan: SessionPlan): (msg: unknown) => { type: string; [k: string]: unknown }[];
}
export declare const FRAMES_KEPT: number;
export declare const PROTOCOLS: Readonly<Record<"openai-realtime" | "gemini-live", RealtimeWire>>;

export interface RealtimeStream {
  id: string;
  dir: "duplex";
  medium: "records";
  format: "realtime";
}
export declare function realtimeStream(agent: string): RealtimeStream;

/** A record of a session's stream, before its host stamps `t`, `seq` and `hlc`. */
export type RealtimeRecord = Record<string, unknown> & { src: "operator"; kind: "event" | "command"; session: string; event?: string };
export declare function checkRealtimeRecord<R>(r: R): R;
export declare function foldSession(recs: readonly Record<string, unknown>[], session: string): Record<string, unknown>;

/** Micro-USD per million tokens; per started session minute and per text input for a provider priced by time. */
export interface RealtimePrices {
  audioIn?: number;
  audioOut?: number;
  textIn?: number;
  textOut?: number;
  imageIn?: number;
  cachedIn?: number;
  sessionMinute?: number;
  textMessage?: number;
}
export interface MeterValue {
  audioInS: number;
  audioOutS: number;
  frames: number;
  states: number;
  texts: number;
  seconds: number;
  tools: number;
  tokens: Record<string, number> | null;
  costMicros: number | null;
}

export interface RealtimeTool {
  name: string;
  description: string;
  parameters: unknown;
  /** `image`: a picture the answer carries (a computer's screenshot); the model gets it as a frame. */
  run(args: unknown, ctx: { session: string; by: string }): Promise<{ ok: boolean; output?: unknown; image?: { b64: string; mime?: string } }>;
  act?: true;
  safing?: true;
}

export type MediaOut =
  | { type: "audio"; format: AudioFormat; b64: string }
  | { type: "clear" }
  | { type: "dtmf"; digits: string }
  | { type: "end"; reason?: string };

export interface RealtimeSession {
  session: string;
  plan: SessionPlan;
  meter: { readonly value: MeterValue };
  readonly closed: boolean;
  /** The video sources showing now. */
  readonly showing: string[];
  readonly muted: boolean;
  start(): void;
  fromModel(msg: unknown): Promise<void>;
  input(e: { type: "audio"; format: AudioFormat; b64: string } | { type: "frame"; source: string; b64: string; mime?: string } | { type: "state"; source: string; text: string; decide?: boolean } | { type: "dtmf"; digits: string } | { type: "text"; text: string; from?: string; said?: boolean } | { type: "video"; source: "camera" | "screen"; on: boolean } | { type: "mute"; on: boolean }): boolean;
  respond(text?: string): void;
  note(text: string): void;
  tick(): void;
  close(status: "ended" | "failed" | "unknown", reason?: string): void;
}

export declare function createRealtimeSession(input: {
  session: string;
  plan: SessionPlan;
  protocol: string;
  model: string;
  agent?: string;
  by: string;
  instructions: string;
  voice?: string;
  transcriber?: string;
  tools?: RealtimeTool[];
  prices?: RealtimePrices | null;
  heardAs?: string;
  ports: {
    model: { send(message: unknown): void };
    media: { send(event: MediaOut): void };
    record(record: RealtimeRecord): void;
    say(line: { from: string; text: string }): void;
    sound?(sound: { direction: "heard" | "said"; rate: number; pcm: Uint8Array }): void;
    now(): number;
  };
}): RealtimeSession;
