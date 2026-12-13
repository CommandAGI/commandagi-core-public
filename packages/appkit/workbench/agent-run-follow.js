// A pane follows the run its unit card's agent acts in (docs/worlds-and-runs.md § the pane follows the agent's run).
// The agent's turn opens its channels in the thread the host started: a simulated run with one home, the host. The page
// does not write into it (a run has one home), so the pane shows it, re-read while the turn runs. A run the person
// picked in the pane stays; a physical run is never swapped for it (a simulated run never stands in for hardware).
import { pickedRun, pickRun, liveRunOf } from './runs.js';

/**
 * Show run `runId` (the agent's, of the file `of`) in pane `paneId` when the pane has no run picked, and re-read it
 * every `every` ms until `stop()`. `load(runId)` re-reads the run's files; `render()` draws the pane again.
 * → { stop, following }: `following` says whether the pane shows the agent's run.
 */
export function followAgentRun({ paneId, of, runId, reality, load, render, every = 400, timers = { set: setInterval, clear: clearInterval } }) {
    const following = reality === 'simulation' && !pickedRun(paneId, of) && !liveRunOf(paneId, of);
    if (!following)
        return { following, stop: async () => { } };
    pickRun(paneId, of, runId);
    const again = () => load(runId).then(() => { if (pickedRun(paneId, of) === runId) render(); }, () => { });
    const timer = timers.set(again, every);
    again();
    return { following, stop: async () => { timers.clear(timer); await again(); } };
}
