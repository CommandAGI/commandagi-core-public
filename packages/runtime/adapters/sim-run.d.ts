/** The simulation run runner (docs/worlds-and-runs.md § a simulated run of a scene): types for sim-run.js. */
import type { SimScene } from "../../domain/world/sim.js";

/** Where the run is written: the file of the scene it is of, and the run writer's own files. */
export interface SimRunSink {
  /** The run's root folder, when the sink names one (`runs/<id>/…` paths are relative to it). */
  id?: string;
  write(path: string, bytes: Uint8Array, opts?: { expect?: string | null }): Promise<{ version?: string | null } | null>;
  append?(path: string, bytes: Uint8Array, opts?: { expectSize?: number | null }): Promise<{ size: number } | null>;
  appendNow?(path: string, bytes: Uint8Array, opts?: { expectSize?: number | null }): Promise<unknown> | void;
  writeNow?(path: string, bytes: Uint8Array, opts?: { expect?: string | null }): Promise<unknown> | void;
  read?(path: string): Promise<Uint8Array | { bytes: Uint8Array } | null>;
}

/** The run as the writer has it: its id, its folder's `run.json`, and the commands recorded with their principals. */
export interface SimRunWriter {
  readonly id: string;
  /** `<sink.id>/runs/<id>/run.json`, or null when the sink names no folder. */
  readonly runFile: string | null;
  readonly reality: string | null;
  readonly recorded: boolean;
  /** Record a join or leave in the run's `members.jsonl` (`{ person: id }`, `{ agent: id }`, a unit's uid + device). */
  member(event: string, who: Record<string, unknown>): Record<string, unknown>;
  join(who: Record<string, unknown>): Record<string, unknown>;
  leave(who: Record<string, unknown>): Record<string, unknown>;
  /** Say something in the run's conversation (`streams/chat@<replica>/`); the speaker joins first if absent. */
  say(m: { from: string; text: string }): Promise<Record<string, unknown>>;
}

/** One running simulation's recording: frames into `data.bin`, commands into `sim-input`, checkpoints into `sim-checkpoint`. */
export interface SimRunCheckpoint {
  step: number;
  t: number;
  state: Record<string, unknown>;
  policies?: Record<string, unknown> | null;
}

export interface SimRunResumeState {
  checkpoint: SimRunCheckpoint | null;
  tail: Array<{ step: number; t: number | null; cmd: Record<string, unknown>; by: string | null }>;
  lastStep: number;
}

export interface SimRunRecorder {
  run: SimRunWriter;
  /** Read the latest checkpoint and any subsequent applied commands from this run's streams. */
  resumeState(): Promise<SimRunResumeState>;
  /** Write a resumable state checkpoint (`saveSim(engine)` + policy states) into `sim-checkpoint`. */
  checkpoint(cp: SimRunCheckpoint): Promise<void>;
  /** Append frames (the bytes of whole f64 frames, or rows in the layout's field order). */
  frames(bytesOrRows: Uint8Array | number[][]): Promise<void>;
  /** Append tactile skin readings. */
  taxels(readings: Array<{ robot: string; channel: string; t: number; kpa: ArrayLike<number> }>): Promise<void>;
  /** Append operations events grouped by system id. */
  ops(bySystem: Record<string, Array<Record<string, unknown>>>): Promise<void>;
  /** Record a command with its principal, then send it; records the answer, and a refusal, and never retries. */
  command(
    cmd: Record<string, unknown>,
    send: (cmd: Record<string, unknown>) => Promise<{ step: number; t: number; effective?: Record<string, number> }>,
    opts?: { by?: string },
  ): Promise<{ step: number; t: number; effective?: Record<string, number> }>;
  /** Record several commands of one principal (one decision), then send them together; records each one's answer. */
  commands(
    cmds: Record<string, unknown>[],
    send: (cmds: Record<string, unknown>[]) => Promise<({ step: number; t: number; effective?: Record<string, number> } | { error: string })[]>,
    opts?: { by?: string },
  ): Promise<({ step: number; t: number; effective?: Record<string, number> } | { error: string })[]>;
  readonly frameCount: number;
  close(opts?: { reason?: string }): Promise<void>;
}

export declare function resumeRunState(
  checkpointRecords?: Array<Record<string, unknown>>,
  inputRecords?: Array<Record<string, unknown>>,
): SimRunResumeState;

export declare function attachSimRun(
  run: SimRunWriter,
  options: {
    scene: SimScene;
    principal: string;
    tactile?: Array<{ robot: string; device: string; channel: Record<string, unknown> }>;
  },
): Promise<SimRunRecorder>;

export declare function startSimRun(
  sink: SimRunSink | null,
  options: {
    /** The file the run is of, as read (`{ address, kind }`); null for a conversation about nothing. */
    of?: { address?: string; kind?: string; name?: string } | null;
    /** The ref `run.json` writes for that file (from the run's own folder). */
    ofRef?: string;
    scene: SimScene;
    values?: Record<string, number>;
    /** Who starts it: `person:<id>` or `agent:<id>`. A run records every command with it. */
    principal: string;
    title?: string;
    now?: () => string;
    /** This recorder as one replica: its streams are `<stream>@<replica>`. */
    replica: string;
    kind?: string;
    settings?: Record<string, unknown>;
    from?: { run: string; t: number } | null;
    /** The ids of the scene's agents (world/sim-agents.js): members of the run from its start. */
    agents?: string[];
    /** The recorder's key and block feed (RunWriter's `seal`): a host seals what it records. */
    seal?: unknown;
  },
): Promise<SimRunRecorder>;
