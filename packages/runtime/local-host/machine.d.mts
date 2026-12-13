/** Types for machine.mjs: one machine channel opened in Node through the one driver catalog. */
import type { Channel } from '../../domain/world/embodiments.js';
export interface StreamRecord { src: 'device' | 'sim' | 'operator'; kind: string; [key: string]: unknown }
export interface RunOptions { confirmed: boolean; unitKey: string; confirmedUnitKey: string; signal?: AbortSignal; onProgress?: (fraction: number) => void }
export interface MachineSession {
  readonly status: string;
  readonly busy: boolean;
  readonly armed?: boolean;
  arm?(options: { confirmed: boolean; unitKey: string; confirmedUnitKey: string; by?: string }): Promise<unknown> | unknown;
  run?(program: string, options: RunOptions): Promise<{ status?: string; [key: string]: unknown }>;
  send?(record: Record<string, unknown>): Promise<unknown>;
  stop?(): Promise<{ stopped?: boolean; status?: string; action?: string }>;
  close(): Promise<void>;
}
export interface LineTransport {
  write(text: string): unknown;
  onLine(fn: (line: string) => void): () => void;
  onClose(fn: (reason: string) => void): () => void;
  close(): unknown;
}
export declare const NODE_DRIVERS: readonly string[];
export declare function openMachine(args: {
  driver: string;
  channel: Channel;
  unit?: { uid?: string; key?: string };
  config?: Record<string, unknown>;
  onRecord: (record: StreamRecord) => void;
  onLog?: (line: string) => void;
  onStatus?: (status: string, busy?: boolean) => void;
  onBytes?: (chunk: Uint8Array) => void;
  onFrame?: (frame: Record<string, unknown>) => void;
  host?: { project?: string };
  serial?: (args: { path: unknown; baud: unknown }) => Promise<LineTransport>;
  /**
   * A Web Serial-shaped `serial` for the byte-framed drivers (servo buses, the drone link). Default: the serialport
   * package on config.path.
   */
  serialWeb?: { requestPort(options?: unknown): Promise<unknown> };
}): Promise<MachineSession>;
