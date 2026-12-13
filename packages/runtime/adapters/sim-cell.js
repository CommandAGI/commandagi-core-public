/**
 * An op's cell, measured (docs/formats.md § factories, an op's cell): the design the op
 * names runs in an engine of its own, a level below the plant, for the seconds the cell says, and what it gives back
 * is the op's cycle time and energy and its station's failures. Each comes from an equation of the cell's scene
 * that keeps a running total (`cycles`, `energy_j`, `faults`, `down_s`): what is measured is how much each grew. A result of this engine is a
 * simulation's, and it says so (`reality: "simulation"`): it never stands for a measurement of the real cell.
 */
import { SimEngine } from './sim-engine.js';

/**
 * Steps `engine` (a cell's scene, at its step 0) for `cell.seconds` and reads its totals. `of` is the ref the result names
 * as its source. `frames`: an array that takes every recorded frame (the first, then one each `recordEvery` steps), so
 * the measurement and the cell's run are one stepping of one engine. → measured: { cycle_s, mtbf_s?, mttr_s?,
 * energy_j?, cycles, faults?, seconds, reality, of }.
 */
export function measureCellEngine(engine, cell, of, frames = null) {
    const fns = {};
    for (const k of ['cycles', 'energy_j', 'faults', 'down_s'])
        if (cell[k] !== undefined)
            try {
                fns[cell[k]] = engine.expr(cell[k]);
            }
            catch (e) {
                throw Error(`the cell ${of}: ${k} ${e.message}`);
            }
    const total = src => src === undefined ? undefined : fns[src]();
    const start = { cycles: total(cell.cycles), energy: total(cell.energy_j), faults: total(cell.faults), down: total(cell.down_s) }, steps = Math.round(cell.seconds * engine.hz);
    frames?.push(engine.frame());
    for (let i = 0; i < steps; i++) {
        engine.step();
        if (frames && engine.steps % engine.recordEvery === 0)
            frames.push(engine.frame());
    }
    const seconds = steps / engine.hz, cycles = total(cell.cycles) - start.cycles;
    if (!(cycles >= 1))
        throw Error(`the cell ${of} finished no cycle in ${seconds} s (${cell.cycles} grew by ${cycles}): run it longer, or check what counts its cycles`);
    const down = cell.down_s === undefined ? 0 : total(cell.down_s) - start.down;
    // The cycle time is of the time it worked: its time down is what the failures say, and is not counted twice.
    const out = { cycle_s: round((seconds - down) / cycles), cycles: round(cycles), seconds, reality: 'simulation', of };
    if (cell.energy_j !== undefined)
        out.energy_j = round((total(cell.energy_j) - start.energy) / cycles);
    if (cell.faults !== undefined) {
        const faults = Math.round(total(cell.faults) - start.faults);
        out.faults = faults;
        // With no failure in the run, the run says nothing about how often it fails: the station keeps its own figure.
        if (faults > 0) {
            out.mtbf_s = round((seconds - down) / faults);
            out.mttr_s = round(down / faults);
        }
    }
    return out;
}
/** Six significant figures: a measured value is written into the code, and its last digits are noise. */
const round = v => +v.toPrecision(6);
/**
 * A cell's scene (`scene`, validated) measured in an engine of its own. `rapier` when it has bodies or robots. `frames`:
 * an array that takes the recorded frames (measureCellEngine).
 */
export function measureCell({ scene, cell, of, rapier, devices = {}, overrides = {}, frames = null }) {
    const engine = new SimEngine(scene, { rapier, devices, overrides });
    try {
        return measureCellEngine(engine, cell, of, frames);
    }
    finally {
        engine.dispose();
    }
}
