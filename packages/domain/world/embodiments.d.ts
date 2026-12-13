/** Types for embodiments.js (old commandagi's device model in this ontology; docs/devices.md § from old commandagi). */
export interface Channel {
  id: string;
  dir: 'in' | 'out' | 'duplex';
  medium: 'records' | 'video' | 'audio' | 'bytes';
  format: string;
  dialect?: string;
  transport?: string;
  /** A device that seals what it records itself writes the stream alone (an out channel; docs/integrity.md). */
  seals?: 'device';
  [tuning: string]: unknown;
}
export interface Joint { name: string; id: number; min: number; max: number; home: number; gripper?: boolean; semantics?: { min: string; max: string } }
export interface ServoChannel extends Channel { joints: Joint[]; baud: number; units: string; speed: number }
export type CommandRecord = { verb: string; [key: string]: unknown };
export interface KindMapping { device: string; reality: 'physical' | 'simulation' | null; channels: Channel[] }
export interface Machine { driver: string; channel: Channel; config: Record<string, unknown> }
export interface PrinterStatusFrame {
  phase: 'idle' | 'printing' | 'paused' | 'error';
  progressPct: number;
  error?: string;
  jobId?: string;
  nozzleTempC?: number;
  nozzleTargetC?: number;
  bedTempC?: number;
  bedTargetC?: number;
  spindleRpm?: number;
  feedOverridePct?: number;
  position?: { x: number; y: number; z: number };
}
export declare const STREAM_KINDS: Readonly<Record<string, Omit<Channel, 'id'>>>;
export declare function channelId(id: unknown): string;
export declare function channelOfStream(spec: { channelId: string; kind: string }): Channel;
export declare function channelOfControl(spec: { channelId: string; kind?: string; actions: readonly string[] }): Channel;
export declare function channelOfCommand(channelId: string, action: string, channels?: (Channel | string)[]): Channel;
export declare function channelsOfAnnouncement(a: { channels?: { channelId: string; kind: string }[]; controls?: { channelId: string; kind?: string; actions: readonly string[] }[] }): Channel[];
export declare const EMBODIMENT_KINDS: Readonly<Record<string, KindMapping | null>>;
export declare function embodimentKind(kind: string): KindMapping | null;
export declare const MACHINE_DRIVERS: Readonly<Record<string, { driver: string; channel: Channel } | null>>;
export declare function machineOfDeclaration(decl: { driver?: string; [key: string]: unknown }): Machine;
export declare function setpointsOf(channel: Channel, config?: Record<string, unknown>): Array<'temp' | 'spindle' | 'laser' | 'feed_override'>;
export declare function machineCommands(channel: Channel, action: string, payload?: Record<string, unknown>): CommandRecord[];
export declare function printerStatusOf(
  state: { status?: string; progress?: number; values?: Record<string, number> } | null | undefined,
  opts?: { busy?: boolean; paused?: boolean; progress?: number; jobId?: string; error?: string },
): PrinterStatusFrame;
export declare function servoChannelOf(hw: {
  protocol: string;
  transport: string;
  baud?: number;
  moveSpeed?: number;
  joints: { name: string; servoId: number; min: number; max: number; home: number; gripper?: boolean }[];
}): ServoChannel | null;
export declare function servoUnits(joint: Joint, n: number): number;
export declare function servoCommandOf(channel: ServoChannel, action: string, payload?: Record<string, unknown>): CommandRecord;
export declare function hidCommandOf(intent: { t: string; [key: string]: unknown }): CommandRecord;
export declare const DEVICE_IDS: Readonly<Record<string, string>>;
export declare function shippedDevice(name: string): string;
export declare function unitOfEmbodiment(
  e: { id?: string; name?: string; kind: string; spec?: string },
  devices?: Record<string, unknown>,
): { reality: 'physical' | 'simulation' | null; unit: { uid: string; name: string; device: string } } | null;
export declare function driverRow(id: string): { id: string; label: string; format: string; transport: string; runs: string; status: string; verified: string } | null;
