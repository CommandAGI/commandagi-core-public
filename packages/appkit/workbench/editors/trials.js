/**
 * Trials editor: a `<name>.trials.json` (docs/formats.md § trials) — a robot experiment in simulation. It shows the
 * settings the experiment tries and its criterion, runs every trial in this page (the one engine, runtime/adapters/
 * sim-trials.js) as its own simulation run, and draws the outcomes as they land: the table of trials and each setting's
 * success rate. The experiment names the file its trials are of by ref (`world`): a design (a `.3d.tsx` with a
 * scene, read as its code declares it: design-file.js) or a simulation world; the editor writes the runs beside that
 * file (its folder's runs/) when that folder can be written. Otherwise the runs stay in memory, and the editor says so.
 * A world named by an address is read through the shell (`services.readAddress`). A simulated outcome is never physical
 * evidence.
 */
import { h, button, tool, retool, notice } from '../dom.js';
import { fileBar } from './chrome.js';
import { sceneOf } from '../../../domain/world/sim.js';
import { readWorld } from '../../../domain/world/worlds.js';
import { address, isAddress, resolveRef } from '../../../domain/world/addresses.js';
import { readTables } from '../../../domain/world/sim-entities.js';
import { resolvePath } from '../../../domain/world/graphs.js';
import { ScopedSource } from '../../../runtime/adapters/files.js';
import { validateTrials, trialSettings, planTrials, summarise } from '../../../domain/world/sim-trials.js';
import { runTrials } from '../../../runtime/adapters/sim-trials.js';
import { replicaId } from '../replica.js';
import { SIM_RAPIER } from '../sim-page.js';
import { l10n } from '../i18n.js';
import { declaredDocument } from './declared.js';
import { isDesign } from '../../../domain/world/catalogs.js';
import { openDesign } from '../design-file.js';
import { viewPicture } from './view-picture.js';
/** The experiment view's rules (editors.css `.ev-sim-…`, `.ev-trials…`). */
const RULES = /^\.ev-(sim-head|sim-cap|trials)/;
const decode = b => new TextDecoder().decode(b);
const dirOf = p => String(p ?? '').split('/').slice(0, -1).join('/');
export default {
    id: 'trials', name: 'Trials', extensions: [], match: path => /\.trials\.json$/i.test(String(path ?? '')), defaults: true, capabilities: { edit: false }, icon: 'orbit',
    /**
     * The top of the experiment's page as the view lays it out before a run (docs/suggestions.md § previews): its name
     * and description, the trials per setting, the length and the criterion, a bar per setting (empty: nothing has run),
     * and the table of its settings, a column per parameter. Its outcomes are runs, which have pictures of their own.
     * The settings are the file's own (its sweep, or its sheet's rows); a picture does not read the world to check them.
     */
    async preview(file, ctx) {
        const x = JSON.parse(decode(file.bytes));
        let settings = [];
        if (x.sweep)
            settings = trialSettings(x, { parameters: Object.fromEntries(Object.keys(x.sweep).map(k => [k, 0])) });
        else if (x.sheet) {
            const sheetText = await ctx.read(x.sheet).then(f => f ? decode(f.bytes) : '');
            const head = sheetText.split(/\r?\n/, 1)[0].split(/\.tsv$/i.test(x.sheet) ? '\t' : ',').map(c => c.trim()).filter(c => c && c !== 'trial' && c !== 'id');
            settings = trialSettings(x, { sheetText, parameters: Object.fromEntries(head.map(k => [k, 0])) });
        }
        const keys = Object.keys(settings[0]?.params ?? {});
        const cap = [`× ${x.repeats ?? 1}`, x.duration ? `${x.duration} s` : null, x.success, x.when].filter(Boolean).join(' · ');
        const page = h('div', { class: 'ev-trials' },
            h('div', { class: 'ev-sim-head' }, h('strong', {}, x.name ?? file.name), x.description ? h('p', { class: 'muted' }, x.description) : null),
            h('div', { class: 'ev-sim-cap' }, cap),
            h('div', { class: 'ev-trials-bars' }, settings.slice(0, 12).map(s => h('div', { class: 'ev-trials-bar' }, h('span', { class: 'ev-trials-label' }, s.label), h('span', { class: 'ev-trials-track' }), h('span', { class: 'ev-trials-num' }, '—')))),
            h('table', { class: 'ev-trials-table' }, h('thead', {}, h('tr', {}, keys.map(k => h('th', {}, k)))), h('tbody', {}, settings.slice(0, 24).map(s => h('tr', {}, keys.map(k => h('td', {}, String(s.params[k]))))))));
        return viewPicture(page, ctx, { rules: RULES });
    },
    async mount(container, file, ctx) {
        /** The file the trials are of, read at `at`: a design (a `.3d.tsx`, design-file.js) or a simulation world. */
        const simulatedFile = async (name, bytes, at) => {
            if (!isDesign({ address: at }))
                return readWorld(await declaredDocument(name, bytes), at);
            const o = await openDesign(name, bytes, at);
            if (!o)
                throw Error(l10n('workbench.ui.design-declares-nothing-yet', '{file} declares nothing yet', { file: name }));
            return o.design;
        };
        let experiment, scene, settings, plan, sheetText, world, worldPath = null;
        try {
            experiment = validateTrials(JSON.parse(decode(file.bytes)));
            // The design it runs in: a path in this file's source (a relative ref), or an address the shell reads.
            if (isAddress(experiment.of)) {
                if (!ctx.services?.readAddress)
                    throw Error(l10n('workbench.ui.world-address-cannot-be-read-here', '{address} cannot be read here', { address: experiment.of }));
                world = await simulatedFile(experiment.of, await ctx.services.readAddress(experiment.of), experiment.of);
            }
            else {
                worldPath = resolvePath(dirOf(ctx.path), experiment.of);
                if (worldPath === null)
                    throw Error(l10n('workbench.ui.ref-climbs-out-of-the-drive', '{ref} climbs out of the drive', { ref: experiment.of }));
                let at = `picked://0/${worldPath}`;
                try {
                    at = address(ctx.source.id, worldPath);
                }
                catch { /* a source without an address: the world is read, its runs stay in memory */ }
                world = await simulatedFile(worldPath, (await ctx.source.read(worldPath)).bytes, at);
            }
            // A system's tables are files its world names by ref: read here, before the engine (which reads no files).
            scene = (await readTables(sceneOf(world), async ref => ctx.services?.readAddress?.(resolveRef(world.address, ref)) ?? null)).scene;
            if (experiment.sheet)
                sheetText = decode((await ctx.source.read(resolvePath(dirOf(ctx.path), experiment.sheet))).bytes);
            settings = trialSettings(experiment, { sheetText, parameters: scene.parameters ?? {} });
            plan = planTrials(experiment, settings, scene.parameters ?? {});
        }
        catch (e) {
            container.append(fileBar(file, ctx), h('div', { class: 'ev-flow' }, notice(l10n('workbench.ui.this-is-not-a-valid-experiment', 'This is not a valid experiment: {message}', { message: e.message }), 'error'), h('pre', { class: 'source-code' }, decode(file.bytes).slice(0, 4000))));
            return () => { };
        }
        // Runs go beside the world: its folder, written through this file's source.
        const writable = worldPath !== null && !!(ctx.writable && ctx.source?.write), runRoot = writable ? new ScopedSource(ctx.source, dirOf(worldPath)) : null;
        const root = h('div', { class: 'ev-flow ev-trials', 'data-trials': 'ready' }), status = h('span', { class: 'ed-ro', 'aria-live': 'polite' }, l10n('workbench.ui.count-trials-planned', '{count} trials planned', { count: plan.length }));
        const bars = h('div', { class: 'ev-trials-bars', 'aria-label': l10n('workbench.ui.success-rate-by-setting', 'Success rate by setting') }), rows = h('tbody');
        const table = h('table', { class: 'ev-trials-table' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.trial', 'Trial'), l10n('workbench.ui.setting', 'Setting'), ...Object.keys(plan[0]?.params ?? {}), l10n('workbench.ui.success', 'Success'), l10n('workbench.ui.score', 'Score'), l10n('workbench.ui.run', 'Run')].map(c => h('th', {}, c)))), rows);
        let outcomes = [], stop = false, running = false;
        function drawBars() {
            const sum = summarise(settings, outcomes);
            bars.replaceChildren(...sum.map(s => h('div', { class: 'ev-trials-bar', 'data-setting': s.setting, 'data-rate': s.trials ? s.success_rate.toFixed(3) : '' }, h('span', { class: 'ev-trials-label' }, s.label), h('span', { class: 'ev-trials-track' }, h('span', { class: 'ev-trials-fill', style: { width: `${(s.success_rate * 100).toFixed(1)}%` } })), h('span', { class: 'ev-trials-num' }, s.trials ? l10n('workbench.ui.successes-of-trials', '{successes} of {trials}', { successes: s.successes, trials: s.trials }) : '—'))));
        }
        const runBtn = tool('play', l10n('workbench.ui.run-trials', 'Run trials'), async () => {
            if (running) {
                stop = true;
                return;
            }
            running = true;
            stop = false;
            outcomes = [];
            rows.replaceChildren();
            drawBars();
            retool(runBtn, 'stop-square', l10n('workbench.ui.stop', 'Stop'));
            root.dataset.trials = 'running';
            try {
                let rapier = null;
                if ((scene.bodies ?? []).length) {
                    const mod = await import(SIM_RAPIER);
                    rapier = mod.default ?? mod;
                    await rapier.init();
                }
                const r = await runTrials(runRoot, {
                    experiment, sheetText, rapier, principal: ctx.services?.me?.() ?? 'person:local', replica: replicaId(),
                    world, scene, worldRef: `../../${worldPath.split('/').pop()}`,
                    shouldStop: () => stop,
                    between: () => new Promise(res => setTimeout(res, 0)),
                    onTrial: o => {
                        outcomes.push(o);
                        rows.append(h('tr', { 'data-success': String(o.success) }, h('td', {}, String(o.trial)), h('td', {}, o.label), ...Object.values(o.params).map(v => h('td', {}, Number(v).toPrecision(4))), h('td', {}, o.success ? l10n('workbench.ui.yes', 'Yes') : l10n('workbench.ui.no', 'No')), h('td', {}, o.score === null ? '—' : o.score.toPrecision(4)), h('td', { class: 'ed-ro' }, o.run)));
                        drawBars();
                        status.textContent = l10n('workbench.ui.trial-of-count', 'Trial {trial} of {count}', { trial: o.trial, count: plan.length });
                        root.dataset.done = String(outcomes.length);
                    }
                });
                root.dataset.sweep = r.sweep;
                status.textContent = writable ? l10n('workbench.ui.trials-recorded-beside-world', '{count} trials recorded; the outcomes table is {path}', { count: r.outcomes.length, path: `${dirOf(worldPath) ? dirOf(worldPath) + '/' : ''}runs/${r.sweep}/streams/outcomes@${replicaId()}/records.jsonl` }) : l10n('workbench.ui.trials-run-in-memory', '{count} trials run in memory: nothing can be written beside {world}', { count: r.outcomes.length, world: world.name });
                root.dataset.trials = r.stopped ? 'stopped' : 'done';
            }
            catch (e) {
                root.dataset.trials = 'failed';
                ctx.toast(e, true);
                status.textContent = e.message;
            }
            finally {
                running = false;
                retool(runBtn, 'play', l10n('workbench.ui.run-trials', 'Run trials'));
            }
        }, { title: l10n('workbench.ui.run-every-trial-of-this-experiment', 'Run every trial of this experiment in its simulation, each recorded as a run') });
        container.append(fileBar(file, ctx, runBtn, status), root);
        root.append(...[h('div', { class: 'ev-sim-head' }, h('strong', {}, experiment.name), experiment.description ? h('p', { class: 'muted' }, experiment.description) : null), h('div', { class: 'ev-sim-cap' }, l10n('workbench.ui.experiment-summary', '{settings} settings × {repeats} trials of {sim} · {duration} s each · success when {success} (judged at the {when})', { settings: settings.length, repeats: experiment.repeats ?? 1, sim: world.name, duration: experiment.duration, success: experiment.success, when: experiment.when ?? 'end' })), experiment.jitter ? h('div', { class: 'ev-sim-cap' }, l10n('workbench.ui.jitter-summary', 'Jitter: {jitter} (seed {seed})', { jitter: Object.entries(experiment.jitter).map(([k, v]) => `${k} ± ${v}`).join(', '), seed: experiment.seed ?? 0 })) : null, writable ? null : notice(l10n('workbench.ui.trials-will-run-in-memory', 'Nothing can be written beside {world} from here: the trials run in memory. Copy the world and its experiment to a folder you can write to record them.', { world: world.name }), 'warn'), bars, table].filter(Boolean));
        drawBars();
        return () => { stop = true; };
    }
};
