/**
 * A folder of recorded test runs (docs/testing.md § test review): a batch is `<batch>/runs/<run>/`, one run per
 * recorded case, and nothing else. Opening `<batch>/` or its `runs/` lists the runs in the order they were recorded,
 * each with a pill of the annotations that wait for an answer and its verdict from run.json `test.status`; a click opens
 * one in this pane, and "review all" plays every run in turn, this batch's and then every batch recorded after it
 * (editors/run.js queueReview). Read-only. The list is the
 * host's listing of the folder (listRuns), not a file.
 */
import { h, button, notice, markLoading } from '../dom.js';
import { listRuns, platformWord, reviewQueueFrom } from './run-review.js';
import { queueReview } from './run.js';
import { verdictOf } from '../review.js';
import { l10n } from '../i18n.js';
const when = t => Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleString() : '–';
const join = (a, b) => a ? `${a}/${b}` : b;

/**
 * The `runs/` folder a pane at a folder shows as recorded test runs, or null: the folder itself when it is a `runs/`, else
 * its `runs/` entry; either only when its newest run is a recorded case (run.json `test`), so a world's runs stay a
 * plain folder. One listing and one read.
 */
export async function testRunsFolder(source, folder, entries) {
    const name = folder.split('/').pop();
    const runs = name === 'runs' ? folder : entries.some(e => e.kind === 'directory' && e.name === 'runs') ? join(folder, 'runs') : null;
    if (!runs)
        return null;
    const dirs = (await source.list(runs).catch(() => [])).filter(e => e.kind === 'directory').map(e => e.name).sort();
    if (!dirs.length)
        return null;
    try {
        const run = JSON.parse(new TextDecoder().decode((await source.read(join(runs, dirs.at(-1)) + '/run.json')).bytes));
        return run?.test ? runs : null;
    }
    catch {
        return null;
    }
}

/** Draw the runs of `runs` (a `runs/` folder) into `body`. `onOpenPath(path)` opens a run.json in this pane. → dispose. */
export function mountRunsFolder(body, { source, runs, onOpenPath }) {
    let live = true;
    body.classList.add('ev-flow', 'rv');
    body.replaceChildren(markLoading(null, { ariaLabel: l10n('workbench.ui.reading-the-runs', 'Reading the runs…') }));
    void fill().catch(e => { if (live)
        body.replaceChildren(notice(e.message, 'error')); });
    return () => { live = false; };
    async function fill() {
        const list = await listRuns(source, runs);
        if (!live)
            return;
        // The batch's own words are its runs': the id, commit and start the e2e runner wrote into each run.json `test`.
        const batchDir = runs.split('/').slice(0, -1).join('/'), first = list[0]?.test ?? {};
        const open = list.reduce((n, r) => n + r.open, 0), verdicts = list.map(r => verdictOf(r.test));
        const status = verdicts.includes('recording') ? l10n('workbench.ui.recording', 'Recording') : verdicts.every(v => v === 'passed') ? l10n('workbench.ui.passed', 'Passed') : l10n('workbench.ui.failed', 'Failed');
        // From this batch's first run on, through every later batch of its results folder (run-review.js reviewQueueFrom).
        const reviewAll = button(l10n('workbench.ui.review-all', 'Review all'), async () => { const queue = await reviewQueueFrom(source, batchDir, list[0]?.path); queueReview(queue); if (queue.length)
            onOpenPath?.(queue[0].path); }, { class: 'primary', disabled: !list.length, title: l10n('workbench.ui.review-every-run-from-this-batch-on', 'Review every run of this batch, then of each batch recorded after it, in order') });
        const pill = n => n ? h('span', { class: 'rv-pill', title: l10n('workbench.ui.annotations-wait-for-your-answer', '{count, plural, one {# annotation waits} other {# annotations wait}} for your answer', { count: n }) }, String(n)) : null;
        const rows = list.map((r, i) => h('li', {}, h('button', { type: 'button', class: 'rv-run-row', 'data-run': r.id, onClick: () => onOpenPath?.(r.path) },
            r.test?.platform ? h('span', { class: 'badge rv-platform', 'data-platform': r.test.platform, title: l10n('workbench.ui.the-device-this-journey-drove', 'The device this journey drove') }, platformWord(r.test.platform)) : null, h('span', { class: 'rv-run-case' }, r.test?.case ?? r.title ?? r.id), h('span', { class: 'sv-note' }, [r.test?.harness, r.test?.engine].filter(Boolean).join(' · ')), h('span', { class: 'ed-grow' }),
            verdicts[i] === 'failed' ? h('span', { class: 'badge danger' }, l10n('workbench.ui.failed', 'Failed')) : null, pill(r.open))));
        // i18n-ignore: '±' marks a commit with local changes, a sign, not words
        body.replaceChildren(h('div', { class: 'sv-head' }, h('div', { class: 'sv-title' }, h('strong', {}, first.batch ?? batchDir.split('/').pop() ?? runs), h('span', { class: 'sv-dot' }, '·'), list.length ? status : '?', pill(open), h('span', { class: 'ed-grow' }), reviewAll),
            h('div', { class: 'sv-meta' }, h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.started', 'Started')), h('span', { class: 'sv-v' }, when(list[0]?.started))), first.commit ? h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.commit', 'Commit')), h('span', { class: 'sv-v selectable' }, `${String(first.commit).slice(0, 10)}${first.dirty ? ' ±' : ''}`)) : null, h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.runs', 'Runs')), h('span', { class: 'sv-v' }, String(list.length))))),
            list.length ? h('ol', { class: 'rv-runs' }, rows) : notice(l10n('workbench.ui.this-batch-recorded-no-runs', 'This batch recorded no runs (no video, or nothing recorded yet)'), 'muted'));
    }
}
