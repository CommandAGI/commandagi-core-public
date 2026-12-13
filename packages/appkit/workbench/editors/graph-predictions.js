/* The graph explorer's Predictions tab (docs/formats.md § graphs, "predictions"): for one prediction problem the graph
   declares, a recorded run (an episode of its `runs` source) and the surrogate's run from the same start, drawn side by
   side on one chart. The engine's run is what the run recorded; the surrogate's run is the recorded surrogate fed its
   own predictions from that run's first observations (surrogates.js rolloutFrom), and it is marked "surrogate" with
   its model id and its error on held-out runs. The tab reads the surrogate a host trained and recorded in runs/ beside
   the graph; it trains nothing and records nothing. A surrogate's run drawn here is never a simulator run's evidence.
   A set problem (a scene's splats, `model.kind: "set"`) draws three renders of one observation of the run instead: the
   splats then (persistence's prediction), the surrogate's splats `horizon` observations on, marked "surrogate", and
   the recorded splats there, with the Chamfer distance and the SSIM of each prediction against the recorded one
   (surrogates.js setMetrics, the card's camera). */
import { h, tool, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { problemDataOf, cachedSurrogates, surrogateModel, servingSurrogate, rolloutFrom, cardError, setWindowFrames, setPredict, movedSplats, setMetrics } from '../../../domain/world/surrogates.js';
import { renderSplats } from '../../../domain/world/splats.js';

/** A folder of a files source as the surrogates' reader: paths relative to `dir`. */
export function sourceReader(source, dir) {
    const at = p => [dir, p].filter(Boolean).join('/');
    const bytes = async p => { try { return new Uint8Array((await source.read(at(p))).bytes); } catch { return null; } };
    return {
        dirs: async p => (await source.list(at(p)).catch(() => [])).filter(e => e.kind === 'directory').map(e => e.name),
        text: async p => { const b = await bytes(p); return b ? new TextDecoder().decode(b) : null; },
        bytes
    };
}

/**
 * The tab: `def` the graph definition, `io` the reader of its folder, `colors()` the chart's { bg, line, text, dim, accent }. → { element,
 * update(graph) } (update with each resolved graph).
 */
export function predictionsPanel({ def, io, colors }) {
    const problems = def.predictions ?? [];
    const problemSel = h('select', { 'aria-label': l10n('workbench.ui.prediction-problem', 'Prediction problem'), 'data-problem': '', onChange: () => choose() }, problems.map(p => h('option', { value: p.id }, p.label ? `${p.id} · ${p.label}` : p.id)));
    const runSel = h('select', { 'aria-label': l10n('workbench.ui.recorded-run', 'Recorded run'), 'data-episode': '', onChange: () => clear() });
    const seriesSel = h('select', { 'aria-label': l10n('workbench.ui.series', 'Series'), 'data-series-pick': '', onChange: () => drawn && paint() });
    const go = tool('play', l10n('workbench.ui.predict-this-run-from-its-start', 'Predict this run from its start'), () => run(), { 'data-predict': '' });
    const note = h('div', { class: 'gx-predict-note' });
    const legend = h('div', { class: 'gx-predict-legend' });
    const chart = h('canvas', { class: 'gx-predict-chart', role: 'img', 'aria-label': l10n('workbench.ui.the-recorded-run-and-the-surrogate', 'The recorded run and the surrogate\'s run from the same start') });
    // A set problem: which observation of the run the prediction starts at, and the three renders.
    const indexIn = h('input', { type: 'range', min: '0', max: '0', value: '0', class: 'gx-predict-index', 'aria-label': l10n('workbench.ui.observation-of-the-run', 'Observation of the run'), 'data-index': '', onInput: () => drawn && run() });
    // i18n-ignore: the three views' data keys, which no one reads
    const viewKeys = ['now', 'surrogate', 'recorded'];
    const views = viewKeys.map(k => h('canvas', { class: 'gx-predict-splats', 'data-view': k, role: 'img', width: '256', height: '192' }));
    const captions = viewKeys.map(k => h('div', { class: 'gx-predict-caption', 'data-caption': k }));
    const splatRow = h('div', { class: 'gx-predict-splat-row', hidden: true }, ...views.map((v, i) => h('figure', { class: 'gx-predict-figure' }, v, captions[i])));
    const element = h('div', { class: 'gx-predict', 'data-predictions': '' }, h('div', { class: 'ed-bar gx-predict-bar' }, problemSel, runSel, seriesSel, indexIn, go), note, legend, chart, splatRow);
    let graph = null, data = null, served = null, drawn = null;

    function clear() { drawn = null; legend.replaceChildren(); chart.getContext('2d')?.clearRect(0, 0, chart.width, chart.height); delete element.dataset.drawn; }
    async function choose() {
        clear();
        data = null; served = null;
        const id = problemSel.value;
        element.dataset.problem = id;
        if (!graph || !id) return;
        note.replaceChildren(notice(l10n('workbench.ui.reading-the-runs', 'Reading the runs…'), 'muted'));
        try {
            data = await problemDataOf(def, id, graph);
            const decided = await servingSurrogate(data, await cachedSurrogates(io, id), c => surrogateModel(io, c));
            served = decided.serve ?? (decided.check && !decided.retrain ? { model: decided.model, card: decided.latest.card, run: `runs/${decided.latest.id}`, trained: false, unrecordedCheck: decided.check } : null);
            if (!served) {
                note.replaceChildren(notice(l10n('workbench.ui.no-recorded-surrogate-serves-these', 'No recorded surrogate serves these runs ({reason}). A host trains one beside the graph: the predict tool of its MCP, or node scripts/surrogates/surrogate.mjs train.', { reason: decided.check?.reason ?? decided.reason }), 'warn'));
                return;
            }
        }
        catch (e) {
            note.replaceChildren(notice(e.message, 'error'));
            return;
        }
        const c = served.card, err = cardError(c), isSet = !!data.set;
        element.dataset.model = c.model;
        element.dataset.kind = isSet ? 'set' : 'mlp';
        chart.hidden = isSet;
        seriesSel.hidden = isSet;
        indexIn.hidden = !isSet;
        splatRow.hidden = !isSet;
        note.replaceChildren(h('span', { class: 'gx-predict-badge', 'data-surrogate': c.model }, l10n('workbench.ui.surrogate', 'Surrogate')), ' ',
            isSet
                ? l10n('workbench.ui.model-held-out-chamfer-ssim', '{model} · held-out Chamfer {chamfer} mm (persistence {pChamfer} mm) · rendered SSIM {ssim} (persistence {pSsim}) · {ahead} observations ahead · trained on {episodes} runs', { model: c.model, chamfer: (c.error.test_chamfer_m * 1000).toFixed(2), pChamfer: (c.error.persistence_test_chamfer_m * 1000).toFixed(2), ssim: c.error.test_ssim.toFixed(4), pSsim: c.error.persistence_test_ssim.toFixed(4), ahead: c.horizon, episodes: c.data.episodes.length })
                : l10n('workbench.ui.model-held-out-error-persistence', '{model} · held-out error {error} (persistence {persistence}) · trained on {episodes} runs', { model: c.model, error: err.error.toFixed(3), persistence: err.persistence == null ? 'n/a' : err.persistence.toFixed(3), episodes: c.data.episodes.length }),
            served.unrecordedCheck ? h('span', { class: 'gx-predict-check' }, ' · ', l10n('workbench.ui.checked-on-the-changed-runs-here', 'Checked on the changed runs here, not recorded: {reason}', { reason: served.unrecordedCheck.reason })) : '');
        const held = new Set(c.data.held_out);
        runSel.replaceChildren(...[...data.episodes].sort((a, b) => Number(held.has(b.key)) - Number(held.has(a.key)) || a.key.localeCompare(b.key)).map(e => h('option', { value: e.key }, held.has(e.key) ? l10n('workbench.ui.key-held-out', '{key} (held out)', { key: e.key }) : e.key)));
        seriesSel.replaceChildren(...data.targets.map(t => h('option', { value: t }, t)));
    }
    function run() {
        if (!served || !data) return;
        const episode = data.episodes.find(e => e.key === runSel.value);
        if (!episode) return;
        if (data.set) return runSet(episode);
        const m = served.model, start = m.context - 1, jumps = Math.floor((episode.rows.length - 1 - start) / m.horizon);
        drawn = { episode, steps: rolloutFrom(served, data, episode, start, jumps), start };
        paint();
    }
    function paint() {
        const { episode, steps, start } = drawn, col = seriesSel.value, ci = data.columns.indexOf(col), m = served.model;
        const engine = episode.rows.map((r, i) => [i, r[ci]]);
        const surrogate = [[start, episode.rows[start][ci]], ...steps.map(s => [s.index, s.values[col]])];
        const all = [...engine, ...surrogate].map(p => p[1]).filter(Number.isFinite);
        const lo = Math.min(...all), hi = Math.max(...all), w = chart.clientWidth || 480, ht = chart.clientHeight || 200, dpr = globalThis.devicePixelRatio || 1;
        chart.width = w * dpr; chart.height = ht * dpr;
        const g = chart.getContext('2d'), c = colors(), pad = 28;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = c.bg; g.fillRect(0, 0, w, ht);
        const x = i => pad + (w - 2 * pad) * i / Math.max(1, episode.rows.length - 1), y = v => ht - pad - (ht - 2 * pad) * (hi > lo ? (v - lo) / (hi - lo) : 0.5);
        const line = (pts, stroke, dash) => { g.beginPath(); g.setLineDash(dash); g.strokeStyle = stroke; g.lineWidth = 1.8; pts.forEach(([i, v], k) => (k ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)))); g.stroke(); g.setLineDash([]); };
        g.strokeStyle = c.line; g.lineWidth = 1; g.strokeRect(pad, pad, w - 2 * pad, ht - 2 * pad);
        line(engine, c.text, []);
        line(surrogate, c.accent, [6, 4]);
        g.fillStyle = c.dim; g.font = '10px ui-monospace, monospace';
        g.fillText(hi.toPrecision(4), 2, pad + 4); g.fillText(lo.toPrecision(4), 2, ht - pad);
        // The error of this rollout against this run, at the observations the surrogate predicted.
        const err = Math.sqrt(steps.filter(s => s.recorded).reduce((a, s) => a + (s.values[col] - s.recorded[col]) ** 2, 0) / Math.max(1, steps.filter(s => s.recorded).length));
        legend.replaceChildren(
            h('span', { class: 'gx-predict-key', 'data-series': 'engine' }, h('i', { class: 'gx-swatch gx-swatch-engine' }), l10n('workbench.ui.the-recorded-run-observations', 'The recorded run ({count} observations)', { count: episode.rows.length })),
            h('span', { class: 'gx-predict-key', 'data-series': 'surrogate' }, h('i', { class: 'gx-swatch gx-swatch-surrogate' }), l10n('workbench.ui.surrogate-model-from-the-same-start', 'Surrogate {model}: from the same start, {jumps} steps of {horizon}', { model: served.card.model, jumps: steps.length, horizon: m.horizon })),
            h('span', { class: 'gx-predict-key' }, l10n('workbench.ui.rmse-of-this-series-over-the-run', 'RMSE of this series over the run: {rmse}', { rmse: err.toPrecision(3) })));
        element.dataset.drawn = String(steps.length);
    }
    /** A set problem: the splats at the chosen observation, the surrogate's `horizon` on, and the recorded ones there. */
    function runSet(episode) {
        const m = served.model, cam = served.card.render.camera, last = episode.rows.length - 1 - m.horizon;
        indexIn.min = String(m.context - 1);
        indexIn.max = String(Math.max(m.context - 1, last));
        const t = Math.min(Math.max(Number(indexIn.value) || m.context - 1, m.context - 1), last);
        indexIn.value = String(t);
        const { frames, truth } = setWindowFrames(m, episode, t), now = frames.at(-1), predicted = movedSplats(now, setPredict(m, frames));
        const scores = setMetrics(predicted, now, truth, cam), c = colors();
        [now, predicted, truth].forEach((cloud, i) => paintSplats(views[i], renderSplats(cloud, cam), cam, i === 1 ? c.accent : null));
        captions[0].replaceChildren(l10n('workbench.ui.splats-at-observation', 'Observation {index}: the splats then (persistence)', { index: t }));
        captions[1].replaceChildren(h('span', { class: 'gx-predict-badge', 'data-surrogate': served.card.model }, l10n('workbench.ui.surrogate', 'Surrogate')), ' ', l10n('workbench.ui.splats-predicted-ahead', '{ahead} observations on, predicted', { ahead: m.horizon }));
        captions[2].replaceChildren(l10n('workbench.ui.splats-recorded-at', 'Observation {index}: as the run recorded it', { index: t + m.horizon }));
        legend.replaceChildren(
            h('span', { class: 'gx-predict-key', 'data-series': 'surrogate' }, l10n('workbench.ui.surrogate-chamfer-ssim', 'Surrogate: Chamfer {chamfer} mm, SSIM {ssim}', { chamfer: (scores.chamfer_m * 1000).toFixed(2), ssim: scores.ssim.toFixed(4) })),
            h('span', { class: 'gx-predict-key', 'data-series': 'persistence' }, l10n('workbench.ui.persistence-chamfer-ssim', 'Persistence: Chamfer {chamfer} mm, SSIM {ssim}', { chamfer: (scores.persistence_chamfer_m * 1000).toFixed(2), ssim: scores.persistence_ssim.toFixed(4) })));
        drawn = { episode, set: t };
        element.dataset.drawn = String(t);
    }
    /** A grey render (renderSplats) on a canvas, the surrogate's framed in the accent colour. */
    function paintSplats(canvas, img, cam, frame) {
        const W = cam.width, H = cam.height, g = canvas.getContext('2d');
        if (!g) return;
        canvas.width = W; canvas.height = H;
        const px = g.createImageData(W, H);
        for (let p = 0; p < W * H; p++) {
            const v = Math.round(255 * Math.min(1, Math.max(0, img[p])));
            px.data.set([v, v, v, 255], p * 4);
        }
        g.putImageData(px, 0, 0);
        if (frame) { g.strokeStyle = frame; g.lineWidth = 2; g.strokeRect(1, 1, W - 2, H - 2); }
    }
    return {
        element,
        async update(g) { graph = g; await choose(); }
    };
}
