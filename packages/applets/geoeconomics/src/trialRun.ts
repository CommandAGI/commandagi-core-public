/**
 * **A trial, recorded as a run beside its design** — the second thing a saved trial needs from the rest of the
 * workbench.
 *
 * The saved design (`./trialDesign`) says what the trial computes; a RUN says what it did: the frames the one engine
 * stepped, in `runs/<id>/` beside that design (`docs/worlds-and-runs.md` § a simulated run of a scene). This module
 * steps the same `GeoTrialSimulation` the studio's cohort steps, for the trial's own horizon, and writes what the
 * engine recorded through `runtime/adapters/sim-run.js` — the adapter the simulation editor uses, so a run recorded
 * here is the run that editor would record.
 *
 * A run records the principal that started it and the replica that wrote it, and neither is this applet's to invent:
 * the pane says both (`GeoeconomicsHostAdapter.principal`/`replica`), and a pane that says neither records nothing.
 *
 * Pure apart from the files door it is given: no React, no store, no clock of its own.
 */
import { startSimRun } from "@commandagi/adapters/sim-run.js";
import { parseMemberRef } from "@commandagi/world/runs.js";
import { GeoTrialSimulation, type GeoTrialSimulationInput } from "./simulation";

/** The bytes doors a run needs: create or replace a file, and read one back. */
export interface TrialRunFiles {
  /** Write a file at a path from the project folder. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Read one back, or null when it is not there. */
  read?(path: string): Promise<Uint8Array | null>;
}

export interface TrialRunOptions {
  /** The design's folder from the project folder (`<name>`): the run is in `runs/` there. */
  folder: string;
  /** The design's file name in that folder (`<name>.3d.tsx`). */
  file: string;
  /** The design's name: the run's title says what it is, and the scene is the design's. */
  name: string;
  /** Who starts the run (`person:<id>` or `agent:<id>`, docs/worlds-and-runs.md § members). */
  principal: string;
  /** This page as a replica: the strand the run's records are written in (`docs/sync.md` § rule 2). */
  replica: string;
  /** The trial's own horizon in rate periods: the run covers it and stops. */
  steps: number;
  /** The files it writes (the pane's). */
  files: TrialRunFiles;
  now?: () => string;
}

export interface TrialRunResult {
  runId: string;
  /** `runs/<id>/run.json` from the project folder. */
  runFile: string;
  /** The frames recorded; each holds the scene's whole layout. */
  frames: number;
}

/**
 * Record the trial's run beside the design it was saved as: step the trial for `steps` rate periods on the same
 * engine the studio steps, and write the frames, the stream files and `run.json` in `runs/` under `folder`.
 *
 * Throws when the run cannot be written (a read-only project, a principal the format does not accept): a run that is
 * half written is a file the replay would read as a shorter run.
 */
export async function recordTrialRun(
  input: GeoTrialSimulationInput,
  o: TrialRunOptions,
): Promise<TrialRunResult> {
  const who = parseMemberRef(o.principal);
  const trial = new GeoTrialSimulation(input);
  // The run's own paths are relative to its root (`runs/<id>/…`), as a run's sink takes them; the project sees them
  // from its own folder, under the design's.
  const at = (path: string) => (o.folder ? `${o.folder}/${path}` : path);
  const sink = {
    id: o.folder,
    write: async (path: string, bytes: Uint8Array) => {
      await o.files.write(at(path), bytes);
      return { version: null };
    },
    ...(o.files.read ? { read: (path: string) => o.files.read!(at(path)) } : {}),
  };
  // The run is OF the saved design: its own ref, from the run's folder, is `../../<the design's file>`.
  const rec = await startSimRun(sink, {
    of: { name: o.name },
    ofRef: `../../${o.file}`,
    scene: trial.scene,
    principal: o.principal,
    title: `${o.name} (simulation)`,
    replica: o.replica,
    ...(o.now ? { now: o.now } : {}),
  });
  try {
    // Who started it, in the run's own members: a run whose principal lives only in a call is a run whose file does
    // not say who ran it (`docs/worlds-and-runs.md` § members). The close records their leave with the same reason.
    rec.run.join({ [who.kind]: who.id });
    await rec.frames(trial.record(o.steps).map((frame) => Array.from(frame)));
    return {
      runId: rec.run.id,
      runFile: rec.run.runFile ?? `${o.folder}/runs/${rec.run.id}/run.json`,
      frames: rec.frameCount,
    };
  } finally {
    await rec.close({ reason: "the trial ran its horizon" });
  }
}
