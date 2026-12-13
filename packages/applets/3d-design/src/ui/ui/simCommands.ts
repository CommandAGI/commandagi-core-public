// What a person sets for the design's simulation: how long it runs and the commands it is given. Both are settings
// (apps.json → 3d.simulationSeconds, 3d.simulationCommands), the one settings model; this file reads them (pure).

export const SIM_SECONDS_KEY = "3d.simulationSeconds";
export const SIM_COMMANDS_KEY = "3d.simulationCommands";
/** The least and most scene seconds one launch steps (the setting's own bounds, apps.json). */
export const SIM_SECONDS_MIN = 0.1;
export const SIM_SECONDS_MAX = 120;

/** A command for the engine (`SimEngine.apply`) with the scene second it is given at. */
export type SimCommand = { at: number; verb: string } & Record<string, unknown>;

/** What happened to one command of a launch: the step and scene second it took effect at, or why the engine refused it. */
export type SimCommandOutcome = { at: number; command: Record<string, unknown> } & ({ step: number; t: number } | { rejected: string });

/**
 * Where a launch writes while it steps. `command` records the command (with its principal and its scene second) and
 * only then calls `send`, then records what came of it; a refusal is recorded and rethrown. The run exists before the
 * page steps, so nothing the engine does is recorded after the fact.
 */
export interface SimRecorder {
  /** The scene the engine steps: names the run's simulator and lays out the frames. Before any frame. */
  begin(scene: unknown): Promise<void>;
  frames(rows: number[][]): Promise<void>;
  command(command: { at: number } & Record<string, unknown>, send: () => { step: number; t: number }): Promise<{ step: number; t: number }>;
}

/** What a launch's page-side step answers once it has recorded everything: the scene, its frames and what became of each command. */
export type SimRecord = { scene: unknown; frames: number[][]; commands: SimCommandOutcome[] };

/** The length of the simulation, clamped to the setting's bounds; `fallback` when the value is not a number. */
export function simSeconds(value: unknown, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(SIM_SECONDS_MAX, Math.max(SIM_SECONDS_MIN, n));
}

/**
 * The commands setting: a list of one-line JSON objects, `{"at": 1.5, "verb": "motor", "constraint": "hinge", "target": 0.4}`.
 * A line that is not one is a problem, named by its number; the others still count. Ordered by `at`, equal times
 * in the order they were written.
 */
export function parseSimCommands(lines: unknown): { commands: SimCommand[]; problems: string[] } {
  const commands: SimCommand[] = [];
  const problems: string[] = [];
  const list = Array.isArray(lines) ? lines : [];
  list.forEach((raw, i) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
      const c = v as Record<string, unknown>;
      if (typeof c.verb !== "string" || !c.verb) throw new Error("no verb");
      if (typeof c.at !== "number" || !Number.isFinite(c.at) || c.at < 0) throw new Error("at is not a time in seconds");
      commands.push(c as SimCommand);
    } catch (e) {
      problems.push(`${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  return {
    commands: commands
      .map((c, i) => ({ c, i }))
      .sort((a, b) => a.c.at - b.c.at || a.i - b.i)
      .map((x) => x.c),
    problems,
  };
}
