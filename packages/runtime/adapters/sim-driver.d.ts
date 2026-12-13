/** Types for the unified simulation-driver (packages/runtime/adapters/sim-driver.js). */
import type { SimScene } from '../../domain/world/sim.js';
import type { SimRunCheckpoint, SimRunRecorder, SimRunResumeState } from './sim-run.js';

export interface SimDriverBinding {
  status: string;
  send?(record: Record<string, unknown>): Promise<unknown>;
  stop?(): Promise<unknown>;
  pause?(): void;
  readState?(): Record<string, unknown>;
  frameRequest?(): { captured: string } | { refused: string };
  close(): void;
}

export interface SimDriver {
  readonly engine: unknown;
  readonly policies: unknown;
  readonly run: SimRunRecorder | null;
  readonly resumed: { by: 'fresh' | 'snapshot' | 'replay'; step: number; replayed: number };
  readonly stepCount: number;
  readonly t: number;
  readonly hz: number;
  readonly running: boolean;
  readonly closed: boolean;
  frame(): Float64Array;
  sensors(): Array<Record<string, unknown>>;
  command(cmd: Record<string, unknown>, opts?: { by?: string }): Promise<{ step: number; t: number; effective?: Record<string, unknown> }>;
  commands(cmds: Record<string, unknown>[], opts?: { by?: string }): Promise<Array<{ step: number; t: number; effective?: Record<string, unknown> } | { error: string }>>;
  step(n?: number): Promise<{ step: number; t: number; frames: number }>;
  stepSeconds(seconds: number): Promise<{ step: number; t: number; frames: number }>;
  checkpoint(): Promise<SimRunCheckpoint>;
  start(): void;
  pause(): void;
  speed(x: number): void;
  bindChannel(
    unit: { uid?: string; id?: string; position?: number[]; rotation?: number },
    channel: { id: string; format: string; joints?: unknown[]; poll?: number; view?: Record<string, unknown>; simulated?: Record<string, unknown> },
    opts?: {
      onRecord?: (record: Record<string, unknown>) => void;
      onFrame?: (frame: Record<string, unknown>) => void;
      calibration?: Record<string, unknown> | null;
      actor?: () => string;
    },
  ): SimDriverBinding;
  close(reason?: string): Promise<void>;
}

export declare function openSimDriver(options: {
  scene: SimScene;
  devices?: Record<string, Record<string, unknown>>;
  files?: Record<string, Uint8Array>;
  rapier: unknown;
  values?: Record<string, number>;
  run?: SimRunRecorder | Record<string, unknown> | null;
  principal?: string;
  admit?: (scene: SimScene, by: string, cmd: Record<string, unknown>) => string | null;
  resume?: boolean | SimRunResumeState;
  checkpointEveryS?: number | null;
  checkpointOnClose?: boolean;
  looks?: Record<string, unknown>;
  onFrame?: (frame: Float64Array, info: { t: number; step: number }) => void;
  onDecision?: (decision: Record<string, unknown>) => void;
  sensors?: (t: number) => Array<Record<string, unknown>>;
}): Promise<SimDriver>;
