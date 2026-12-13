/**
 * The triggers of the threads this host is the home of (docs/sync.md § rule 3, § S4). A thread's triggers are its
 * run's `triggers.tsx` (packages/domain/document/code/triggers.ts); a trigger fires into its thread at the thread's
 * home only, so this host fires the triggers of the runs whose home it is, and a run whose home is elsewhere (the
 * cloud, another host) writes nothing here (./home.mjs).
 *
 *   tick({ folders, at })   for each run under each folder (`<folder>/runs/<run>/`), each enabled scheduled trigger of
 *                           its file whose slot (`firingDue`) has come: ask the home (an intent named by the trigger's
 *                           label and the slot), and with `run` hand the firing to `fire` and record what became of it
 *
 * A scheduled trigger here is `{ kind: "cron", everySeconds }`; the cloud's other kinds (a stream's change, a webhook,
 * an idle tick of a live session) fire where their source is. A firing whose intent is already recorded (here, or at a
 * replica sync brought) is the same firing and is not asked again; a command with no outcome is unknown and is never
 * sent again. The host's timer calls `tick` once a minute (server.mjs).
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { firingDue } from '../../domain/world/sync.js';
import { declaredIn, importTextOn } from './ontology.mjs';

/**
 * The triggers a run's file declares (`[]` with no file); throws with why a file does not read. What the file imports
 * is read from its drive at `runAddress`, through `here` (./ontology.mjs `importTextOn`).
 */
export async function triggersOf(runDir, runAddress, here) {
    const text = await readFile(path.join(runDir, 'triggers.tsx'), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (text === null || !text.trim())
        return [];
    const file = `${runAddress}/triggers.tsx`, importText = importTextOn(here);
    return (await declaredIn(file, text, to => importText(file, to))).doc?.triggers ?? [];
}

/** The folders of the runs under a folder (`<folder>/runs/<run>/` that hold a run.json). */
async function runDirs(folder) {
    const out = [];
    for (const e of await readdir(path.join(folder, 'runs'), { withFileTypes: true }).catch(() => []))
        if (e.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(e.name))
            out.push(path.join(folder, 'runs', e.name));
    return out;
}

/**
 * `home`: this host's home writer (./home.mjs createHome). `fire(runDir, trigger, due)`: send one firing (a wake of the
 * thread's agent); it resolves when it was handed over, and throws with why it was not. `here`: this computer's
 * addresses (./here.mjs), which name a run and read what its file imports. `log(line)`: what failed.
 */
export function createTriggers({ home, fire, here, log = () => { } }) {
    return {
        async tick({ folders, at = Date.now() }) {
            const fired = [];
            for (const folder of folders)
                for (const runDir of await runDirs(folder)) {
                    let triggers;
                    try {
                        triggers = await triggersOf(runDir, here.addressOf(runDir), here);
                    }
                    catch (e) {
                        log(`[triggers] ${runDir}/triggers.tsx does not read: ${e.message}`);
                        continue;
                    }
                    for (const t of triggers) {
                        if (t.enabled === false || t.when?.kind !== 'cron' || !(t.when.everySeconds > 0))
                            continue;
                        const due = firingDue(t.when.everySeconds * 1000, at);
                        const d = await home.effect(runDir, 'trigger', { trigger: t.label, due }, `trigger:${t.label}`);
                        if (d.decision !== 'run')
                            continue;
                        try {
                            await fire(runDir, t, due);
                            await home.done(runDir, d.command, { ok: true });
                        }
                        catch (e) {
                            await home.done(runDir, d.command, { ok: false, detail: e.message });
                            log(`[triggers] ${t.label} of ${runDir}, due ${due}: ${e.message}`);
                        }
                        fired.push({ run: runDir, trigger: t.label, due, command: d.command });
                    }
                }
            return fired;
        },
    };
}
