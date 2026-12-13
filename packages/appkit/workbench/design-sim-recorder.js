/**
 * What a launch writes into the run it opened while the 3D page steps the design's scene (docs/worlds-and-runs.md § the
 * 3D document). The run exists before the page steps, and every write is in the order the engine lived: the scene (the
 * run's simulator) first, the frames before a command's step, the command's record (with its principal and its scene
 * second) before the engine gets it, then its outcome as its own record. A refused command is recorded as refused.
 * The commands go to `streams/sim-input@<replica>/`, the frames to `streams/sim@<replica>/`, as sim-run.js records a live one.
 */
import { SIM_INPUT, SIM_STATE, simEncoding, simulatorOf, commandRecord } from '../../domain/world/sim.js';

export function designSimulationRecorder(run, by) {
    let state = null, input = null, seq = 0, frames = 0;
    return {
        async begin(scene) {
            await run.simulates(simulatorOf(scene));
            state = await run.open(null, SIM_STATE, { encoding: simEncoding(scene) });
        },
        async frames(rows) {
            if (!state)
                throw Error('the scene must begin before its frames'); // i18n-ignore: a programming error, never shown
            await state.appendFrames(rows);
            frames += rows.length;
        },
        async command(command, send) {
            input ??= await run.open(null, SIM_INPUT);
            const id = ++seq;
            input.append({ src: 'operator', kind: 'command', by, id, ...commandRecord(command) });
            await input.flush();
            try {
                const r = await send();
                input.append({ src: 'sim', kind: 'event', event: 'applied', command: id, step: r.step, at: r.t });
                return r;
            }
            catch (e) {
                input.append({ src: 'sim', kind: 'event', event: 'rejected', command: id, at: command.at, reason: e instanceof Error ? e.message : String(e) });
                throw e;
            }
        },
        /** Make everything written durable. → the number of frames written. */
        async finish() {
            await state?.flush();
            await input?.flush();
            return frames;
        }
    };
}
