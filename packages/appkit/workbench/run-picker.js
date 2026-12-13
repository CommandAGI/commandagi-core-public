/**
 * The run picker (docs/regions.md § the run picker): which run of a file a view shows, in the view's own toolbar. One
 * icon button names the run shown (its reality as a data attribute, its id in `data-run-shown`); its menu lists the
 * file's open runs (each pane shows one live, docs/addresses.md § time) and its recorded runs, read when the level
 * opens, then what a run offers: fork from the playhead, open the run (its run view: members and conversation), say a
 * line in the open run, start a thread, close the open run. A run is a file in runs/ beside its file; nothing here is
 * kept but the pane's pick (runs.js).
 *
 *   sv: { label() → what it says (the run shown, or null), shown() → { id, reality } | null, liveRuns() → [{ id, label }],
 *         liveRun() → id | null (the open run shown), picked() → id | null (the past run shown), runs() → Promise of
 *         [{ id, label, reality }], onPick(id | null), onLivePick(id), fork?() (from the playhead; only with a past run
 *         picked), openRun?(id), say?(text) (the open run), startThread?(anchor), closeRun?(), prompt(options) → text,
 *         onChange(fn) → off (a run of the file opened, closed or was picked: the picker names the run shown again) }
 */
import { h, tool } from './dom.js';
import { openMenu } from './menu.js';
import { l10n } from './i18n.js';

/** A run's reality as a mark beside it: simulated runs and physical runs of one file share one list. */
export function realityMark(reality) {
    return h('span', { class: `reality reality-${reality}`, 'data-reality': reality }, reality === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : l10n('workbench.ui.reality-simulated', 'Simulated'));
}
const realityWord = r => r === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : r ? l10n('workbench.ui.reality-simulated', 'Simulated') : '';

export function runPicker(sv) {
    const b = tool('history', '', () => openMenu(b, items(b), { align: 'end' }), { class: 'run-picker', 'aria-haspopup': 'menu', 'data-run-picker': '' });
    const paint = () => {
        const shown = sv.shown(), name = l10n('workbench.ui.run-shown-label', 'Run: {label}', { label: sv.label() ?? l10n('workbench.ui.no-run-yet', 'No run yet') });
        b.setAttribute('aria-label', name);
        b.title = `${name}\n${l10n('workbench.ui.which-run-this-view-shows', 'which run of this file this view shows, and what it offers')}`;
        Object.assign(b.dataset, { runShown: shown?.id ?? '', reality: shown?.reality ?? '' });
    };
    paint();
    // The view is drawn again on a pick; a run that closes or opens elsewhere only says so: the picker follows it.
    const off = sv.onChange?.(() => { if (b.isConnected)
        paint();
    else
        off?.(); });
    return b;
    function items(anchor) {
        const live = sv.liveRuns(), liveId = sv.liveRun(), past = sv.picked(), openIds = new Set(live.map(r => r.id));
        const rows = [{ head: l10n('workbench.ui.open-runs', 'Open runs') }];
        if (live.length)
            for (const r of live)
                rows.push({ label: r.label, icon: 'play', current: !past && r.id === liveId, data: { run: `live:${r.id}` }, run: () => { sv.onPick(null); sv.onLivePick(r.id); } });
        else
            rows.push({ note: l10n('workbench.ui.no-open-run-connecting-a-device', 'No open run: connecting a device starts one') });
        rows.push({ label: l10n('workbench.ui.recorded-runs', 'Recorded runs'), icon: 'history', items: () => sv.runs().then(list => {
                const rest = list.filter(r => !openIds.has(r.id));
                return rest.length ? rest.map(r => ({ label: r.label, detail: realityWord(r.reality), current: r.id === past, data: { run: r.id }, run: () => sv.onPick(r.id) }))
                    : [{ note: l10n('workbench.ui.no-recorded-run-of-this-file', 'No recorded run of this file: runs/ beside it holds none') }];
            }) }, { sep: true });
        const id = past ?? liveId;
        if (sv.fork && past)
            rows.push({ label: l10n('workbench.ui.fork-from-the-playhead', 'Fork from the playhead'), icon: 'branch', title: l10n('workbench.ui.start-a-simulation-from-this-view-s-playhead', 'A simulated run of this file from the playhead of the run shown'), data: { runAct: 'fork' }, run: () => sv.fork() });
        if (sv.openRun && id)
            rows.push({ label: l10n('workbench.ui.open-the-run', 'Open the run'), icon: 'file', title: l10n('workbench.ui.its-members-and-conversation-beside', 'Its run view beside this one: its members and its conversation'), data: { runAct: 'open' }, run: () => sv.openRun(id) });
        if (sv.say && liveId && !past)
            rows.push({ label: l10n('workbench.ui.say-in-this-run', 'Say in this run…'), icon: 'comment', data: { runAct: 'say' }, run: async () => {
                    const said = await sv.prompt({ title: l10n('workbench.ui.say-in-run-id', 'Say in run {id}', { id: liveId }), confirmLabel: l10n('workbench.ui.say', 'Say'), dictate: true });
                    if (said?.trim())
                        await sv.say(said.trim());
                } });
        if (sv.startThread)
            rows.push({ label: l10n('workbench.ui.start-a-thread-ask', 'Start a thread…'), icon: 'plus', data: { runAct: 'thread' }, run: () => sv.startThread(anchor) });
        if (sv.closeRun && liveId && !past)
            rows.push({ label: l10n('workbench.ui.close-run', 'Close run'), icon: 'x', title: l10n('workbench.ui.unbind-every-channel-everyone-leaves-run', 'Unbind every channel, everyone leaves, run.json ended'), data: { runAct: 'close' }, run: () => sv.closeRun() });
        return rows;
    }
}
