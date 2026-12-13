/**
 * A FABRICATION JOB IS A RUN — this is the recorder that makes that true in bytes.
 *
 * A job's recording is one plain JSON document: who made it (the machine), what it was made from (the design,
 * pinned by digest), when it started, and one record per status the machine reported — the instant in
 * milliseconds after the start, the tool position when the machine said where it was, and each named scalar it
 * reported. Its frames are OBSERVED: a machine's frames are evidence, a solver's are a prediction, and the
 * document says which it is (`frames: "observed"`). This replaced old commandagi's simulation-run overlay, which went
 * with sim-core (wave G finish, sim).
 *
 * ## Two things this deliberately refuses to invent
 *
 * **A position nobody reported.** GRBL streams `MPos` on every status poll; Marlin does not stream position at
 * all. So a record carries `tool` only when the machine said where it is; writing `0,0,0` for a machine that
 * never said would be a tool parked at the origin through an entire print — every number finite and false.
 *
 * **A design it was not made from.** The design is REQUIRED and comes from the caller, because the design a
 * toolpath was sliced from is a fact about the job, not something a status frame knows.
 */
/** Structural machine-status snapshot accepted by {@link FabJobRecorder.sample} (matches `@commandagi/host-core` `PrinterStatus`). */
export interface FabMachineStatus extends Partial<Record<FabProbe, number>> {
  phase?: string;
  position?: { x: number; y: number; z: number };
}

/** The name a machine's tool head is recorded under, when the machine reports where it is. */
export const TOOL_BODY = "tool";

/**
 * The named scalars a fabrication run records. A probe appears in a record only if the machine reported it in
 * that status — a mill has no nozzle and a printer has no spindle, and a reader learns which machine it is
 * looking at from WHICH probes are present.
 */
export const FAB_PROBES = [
  "progressPct",
  "nozzleTempC",
  "bedTempC",
  "nozzleTargetC",
  "bedTargetC",
  "spindleRpm",
  "laserPowerPct",
  "feedOverridePct",
] as const;
export type FabProbe = (typeof FAB_PROBES)[number];

/** The design a job was made from: a locator (`drive:<id>`) and the sha256 of its bytes when the job began. */
export interface FabDesignRef {
  url: string;
  digest: string;
}

/** One observation: `t` ms after the start, the tool position (mm) if reported, and the probes reported. */
export interface FabRecord {
  t: number;
  tool?: [number, number, number];
  probes: Partial<Record<FabProbe, number>>;
}

/** The finished run document. */
export interface FabRun {
  kind: "fabrication-run";
  frames: "observed";
  design: FabDesignRef;
  /** The driver that produced it, e.g. `grbl-laser-serial`. */
  machine: string;
  /** The embodiment that captured it — a reading with no reader named cannot be re-questioned. */
  capturedBy: string;
  /** Wall-clock ms of the job's start; every record's `t` counts from here. */
  startedAt: number;
  records: FabRecord[];
}

export interface FabJobRecorderOptions {
  design: FabDesignRef;
  startedAt: number;
  machineType: string;
  capturedBy: string;
}

/** Accumulates machine status into an observed run, one {@link sample} per observation. */
export class FabJobRecorder {
  private readonly opts: FabJobRecorderOptions;
  private readonly records: FabRecord[] = [];
  private lastT = -1;

  constructor(opts: FabJobRecorderOptions) {
    this.opts = opts;
  }

  /** How many records have been kept. */
  get frames(): number {
    return this.records.length;
  }

  /**
   * Record one observation. Returns false, without recording, for a sample that is not strictly after the
   * previous one (in whole milliseconds): two observations at the same millisecond are the same instant.
   */
  sample(atMs: number, st: FabMachineStatus): boolean {
    const t = Math.round(atMs - this.opts.startedAt);
    if (t < 0 || t <= this.lastT) return false;
    const probes: FabRecord["probes"] = {};
    for (const probe of FAB_PROBES) {
      const v = st[probe];
      if (typeof v === "number") probes[probe] = v;
    }
    this.records.push({ t, ...(st.position ? { tool: [st.position.x, st.position.y, st.position.z] } : {}), probes });
    this.lastT = t;
    return true;
  }

  /** The finished run. Throws on an empty recording: a job nobody watched is worth an error, not a file. */
  run(): FabRun {
    if (!this.records.length)
      throw new Error("fab run: no frames were recorded — a job that produced no observation is not a recording of anything");
    return {
      kind: "fabrication-run",
      frames: "observed",
      design: this.opts.design,
      machine: this.opts.machineType,
      capturedBy: this.opts.capturedBy,
      startedAt: this.opts.startedAt,
      records: this.records.map((r) => ({ ...r, probes: { ...r.probes } })),
    };
  }
}

/** A run as the bytes it is stored as. */
export function serializeFabRun(run: FabRun): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(run));
}

/** Read stored bytes back, refusing anything that is not an observed fabrication run. */
export function parseFabRun(bytes: Uint8Array): FabRun {
  const run = JSON.parse(new TextDecoder().decode(bytes)) as FabRun;
  if (run?.kind !== "fabrication-run" || run.frames !== "observed" || !Array.isArray(run.records) || !run.design?.url)
    throw new Error("not an observed fabrication run");
  return run;
}

/** One named scalar as a per-record series: NaN where it was not reported, null when the run never carried it —
 *  the difference between "the machine ran cold" and "the machine has no bed". */
export function fabProbeSeries(run: FabRun, probe: FabProbe): Float64Array | null {
  if (!run.records.some((r) => probe in r.probes)) return null;
  return Float64Array.from(run.records, (r) => r.probes[probe] ?? Number.NaN);
}
