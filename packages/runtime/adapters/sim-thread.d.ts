/** A simulation on a thread (sim-thread.js; docs/formats.md § a simulation on a thread). */
import type { SimPort, SimSession } from "./sim-session.js";
export function base64(bytes: Uint8Array): string;
export interface ThreadSimOptions {
  simulation: { of: string; scene: unknown };
  values?: Record<string, unknown>;
  devices?: Record<string, unknown>;
  readDevice?: (address: string) => Promise<unknown>;
  port: () => SimPort;
  rapierUrl?: string;
  sink?: unknown;
  principal: string;
  ofRef?: string;
  recordsAs?: string | null;
  thread?: string | null;
  replica?: string;
  fps?: number;
  capture?: unknown;
  send(message: Record<string, unknown>): void;
  onFail?(e: Error): void;
}
export interface ThreadSim {
  readonly session: SimSession & { run: any };
  readonly running: boolean;
  start(): Promise<ThreadSim>;
  hello(): Promise<void>;
  handle(message: unknown): Promise<unknown>;
  describe(): Promise<Record<string, any>>;
  close(reason?: string): Promise<void>;
}
export function threadSim(options: ThreadSimOptions): ThreadSim;
