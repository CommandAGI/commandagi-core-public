/** Types for feetech-sts-serial.js: the Feetech STS servo-bus session (servo-bus.js) over Web Serial. */
import type { ServoChannel, CommandRecord } from '../../../domain/world/embodiments.js';
export interface ServoRecord { src: 'device' | 'sim' | 'operator'; kind: string; status?: string; values?: Record<string, number>; [key: string]: unknown }
export interface SerialPortChooser { requestPort(options?: unknown): Promise<unknown> }
export interface ServoSession {
  readonly status: string;
  readonly busy: boolean;
  readonly armed: boolean;
  arm(req: { confirmed: boolean; unitKey: string; confirmedUnitKey: string }): Promise<void>;
  send(record: CommandRecord): Promise<unknown>;
  stop(): Promise<void>;
  read(): Promise<{ values: Record<string, number>; missing: string[] }>;
  close(): Promise<void>;
}
export interface ServoOpenOptions {
  channel: ServoChannel & { poll?: number; timeoutMs?: number; order?: 'le' | 'be'; release?: 'torque-off' | 'hold' };
  /** key and coupled: the unit's limits across its buses (streams.js unitCoupledOf), checked through services.buses. */
  unit?: { uid?: string; key?: string; coupled?: unknown[] };
  onRecord?: (record: ServoRecord) => void;
  onLog?: (line: string) => void;
  services?: { serial?: SerialPortChooser; buses?: unknown };
}
export declare function open(opts: ServoOpenOptions): Promise<ServoSession>;
