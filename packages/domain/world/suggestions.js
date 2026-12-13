/**
 * Recommended actions grounded in a world or a run (pure): the clickable openers old commandagi's thread chat and agent
 * panel show over an empty conversation (web-app-worker `components/ActionSuggestions.tsx`, `hooks/useActionSuggestions`).
 * The platform grounds its openers in an account, a file or a folder with a model call. A pane of the workbench
 * grounds them here in what the files of its folder say: the world's units and kind, its runs, a run's members,
 * conversation and standing. Every line is a task that a person can give to an agent (or do), and each names its
 * subject. No line claims a state that the records do not show (an interrupted run is "state unknown").
 */
import { colourWord } from './robot-tasks.js';
import { simulatedOnly } from './catalogs.js';
const MAX = 4;
const quote = s => `"${String(s).replace(/"/g, "'")}"`;

/**
 * The one line a world leads with on a new tab's tile: what a robot of its scene can be asked first (picking a cube up),
 * else what the world says it is for (its description), else null.
 */
export function leadLine(world) {
    const robot = simulatedOnly(world) ? world.scene?.robots?.[0] : null;
    return (robot ? worldSuggestions(world).find(s => s.startsWith('Simulate ')) : null) ?? world?.description ?? null;
}
/**
 * Openers for a world. `world`: its world.tsx; `runs`: its runs (run.json objects, newest first); `open`: the id of
 * the run held open for it here, or null.
 */
export function worldSuggestions(world, { runs = [], open = null } = {}) {
    const out = [], units = world?.units ?? [], name = quote(world?.name ?? world?.id ?? 'this world');
    if (!world)
        return out;
    const sim = simulatedOnly(world);
    // A robot of a simulation's scene leads: what a robot simulation is for (docs/devices.md § what you do with a device).
    const robot = sim ? world.scene?.robots?.[0] : null;
    if (robot) {
        const unit = units.find(u => u.uid === robot.id), arm = unit?.name ?? robot.id, cube = (world.scene.bodies ?? []).find(b => /^cube/.test(b.id) && b.type !== 'fixed');
        const tray = (world.scene.bodies ?? []).find(b => /^tray/.test(b.id));
        if (cube)
            out.push(`Simulate the ${arm} picking up the ${colourWord(cube.color) ?? ''} cube in ${name}`.replace('  ', ' '));
        if (cube && tray)
            out.push(`Pick up the ${colourWord(cube.color) ?? ''} cube and put it on the tray in ${name}`.replace('  ', ' '));
        out.push(`Teleoperate the ${arm} in ${name}: move each joint and report what it reads back`);
    }
    if (!units.length)
        out.push(`Place the devices this work needs in ${name}`);
    if (open)
        out.push(`Summarize what has happened so far in the open run of ${name}`);
    else if (units.length)
        out.push(sim ? `Start a simulation run in ${name} and report every unit's state at step 0` : `Start a session in ${name} and bind each unit's channels`);
    const interrupted = runs.find(r => !r.ended && r.id !== open);
    if (interrupted)
        out.push(`Run ${interrupted.id} in ${name} was interrupted: find its last known records and say what is unknown after them`);
    const last = runs.find(r => r.ended);
    if (last)
        out.push(sim ? `Compare run ${last.id} with the one before it in ${name}` : `Fork a simulation from the end of run ${last.id} in ${name}`);
    if (units.length)
        out.push(`List the units in ${name} with the channels each one declares`);
    if (!sim && units.length)
        out.push(`Check which units in ${name} have a tool origin measured, and which still need one`);
    return [...new Set(out)].slice(0, MAX);
}

/**
 * Openers for a run. `run`: its run.json; `members`: the members at its end (runs.js membersAt); `messages`: its
 * conversation (runs.js messages); `live`: held open here.
 */
export function runSuggestions(run, { members = { units: [], people: [], agents: [] }, messages = [], live = false } = {}) {
    const out = [];
    if (!run)
        return out;
    const id = run.id, standing = live && !run.ended ? 'live' : run.ended ? 'ended' : 'interrupted';
    if (standing === 'interrupted')
        out.push(`Run ${id} has no end and nobody holds it: say what its streams last recorded and what is unknown after that`);
    if (members.units?.length)
        out.push(`Summarize what ${members.units.map(u => u.uid).slice(0, 3).join(', ')}${members.units.length > 3 ? ' and the others' : ''} did in run ${id}`);
    else
        out.push(`Summarize run ${id}`);
    if (!messages.length && standing === 'live')
        out.push(`Watch run ${id} and tell me when any unit reports an error`);
    if (messages.length)
        out.push(`List the open questions in the conversation of run ${id}`);
    if (run.simulator)
        out.push(`Re-simulate run ${id} with the same settings and compare the results`);
    else if (standing !== 'live')
        out.push(`Fork a simulation from the last known moment of run ${id}`);
    if (run.from)
        out.push(`Compare run ${id} with the run it forked from (${run.from.run.split('/').filter(x => x && x !== 'run.json' && x !== '..').pop() ?? run.from.run})`);
    return [...new Set(out)].slice(0, MAX);
}
