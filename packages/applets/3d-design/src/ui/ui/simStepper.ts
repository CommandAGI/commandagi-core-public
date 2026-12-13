// Steps a scene's engine for a launch and gives the person's commands between steps. Every write goes through the
// recorder first (AGENTS.md: every action is recorded before it is sent, with its principal): a command's record exists
// before the engine gets it, and the frames before its step are written before the command, so the run's streams tell
// the same order the engine lived.
import type { SimCommand, SimCommandOutcome, SimRecorder } from "./simCommands";

/** The part of `SimEngine` (runtime/adapters/sim-engine.js) a launch uses. */
export interface SteppedEngine {
  frame(): ArrayLike<number>;
  run(steps: number, opts: { record: true }): ArrayLike<number>[];
  apply(command: Record<string, unknown>): { step: number; t: number };
}

export async function stepSimulation(
  engine: SteppedEngine,
  { hz, seconds, commands, recorder }: { hz: number; seconds: number; commands: readonly SimCommand[]; recorder: SimRecorder },
): Promise<{ frames: number[][]; commands: SimCommandOutcome[] }> {
  const frames: number[][] = [];
  const give = async (rows: ArrayLike<number>[]) => {
    const copy = rows.map((f) => Array.from(f));
    frames.push(...copy);
    if (copy.length) await recorder.frames(copy);
  };
  await give([engine.frame()]);
  const total = Math.max(1, Math.round(seconds * hz));
  const outcomes: SimCommandOutcome[] = [];
  let done = 0;
  // Each command is given between two steps, at the step its second falls on; one past the end is refused, not clipped.
  for (const cmd of commands) {
    const { at, ...engineCmd } = cmd;
    const step = Math.round(at * hz);
    if (step > total) {
      const reason = "after the end of the simulation";
      await recorder
        .command({ at, ...engineCmd }, () => {
          throw new Error(reason);
        })
        .catch(() => undefined);
      outcomes.push({ at, command: engineCmd, rejected: reason });
      continue;
    }
    await give(engine.run(step - done, { record: true }));
    done = Math.max(done, step);
    try {
      const r = await recorder.command({ at, ...engineCmd }, () => engine.apply(engineCmd));
      outcomes.push({ at, command: engineCmd, step: r.step, t: r.t });
    } catch (e) {
      outcomes.push({ at, command: engineCmd, rejected: e instanceof Error ? e.message : String(e) });
    }
  }
  await give(engine.run(total - done, { record: true }));
  return { frames, commands: outcomes };
}
