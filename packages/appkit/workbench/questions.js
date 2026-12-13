/**
 * Questions waiting for you (docs/questions.md § waiting for you): the `questions` app in a pane (a dashboard's "open
 * questions" pane), and a run's own Questions tab in the right region. It lists the open questions of every
 * thread and run that wait for the person signed in (or for an agent, in that agent's view), newest first, filtered by
 * task and project; each one answers inline (its options as interactive choice cards, or words in a unified composer)
 * and opens its context.
 *
 * Where they come from: this computer's host (`GET /questions`: the runs of host.mounts, host.sync and
 * questions.folders) and the account's cloud (`GET /platform/v1/me/questions`: the index of the account's drives), each
 * when the page has it. Sources stream progressively as each resolves (never blocking fast local host questions behind
 * slow cloud fetches), backed by an SWR cache so revisiting Questions paints immediately while refreshing silently.
 * An answer is a reply record of this page's person, appended to this browser's own strand of the run's conversation
 * through the drive (conversation.js appendNote), as the run replay's answers are; in a thread of an agent of this
 * computer, the host then gives the asking agent its turn with it (POST /agents/answered).
 */
import { h, button, markLoading } from './dom.js';
import { markdownText } from './markdown-text.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { appendNote } from './conversation.js';
import { replyRecord, questionGroups, REPLY_MAX } from '../../domain/world/annotations.js';
import { folderOf, nameOf } from '../../domain/world/addresses.js';

export const POLL_MS = 10_000;
const decode = b => new TextDecoder().decode(b);
const SWR_STORAGE_PREFIX = 'cagi:questions:v1:';
const SWR_MAX_BYTES = 500_000;
// Window-scoped in-memory SWR cache (each browser session shares one Map; each DOM test window starts clean).
const swrByWindow = new WeakMap();
const fallbackSwr = new Map();
function swrStore() {
    const win = globalThis.window;
    if (!win || typeof win !== 'object')
        return fallbackSwr;
    let map = swrByWindow.get(win);
    if (!map) {
        map = new Map();
        swrByWindow.set(win, map);
    }
    return map;
}
function readSwr(key) {
    const mem = swrStore().get(key);
    if (Array.isArray(mem))
        return mem;
    try {
        const raw = globalThis.sessionStorage?.getItem(SWR_STORAGE_PREFIX + key);
        if (!raw)
            return null;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            swrStore().set(key, parsed);
            return parsed;
        }
    }
    catch { /* storage unavailable or malformed */ }
    return null;
}
function writeSwr(key, allRows) {
    swrStore().set(key, allRows);
    try {
        const raw = JSON.stringify(allRows);
        if (raw.length <= SWR_MAX_BYTES)
            globalThis.sessionStorage?.setItem(SWR_STORAGE_PREFIX + key, raw);
    }
    catch { /* private mode or quota exceeded */ }
}

/** The questions of this computer's host for `who` (null: every open one). */
export function hostQuestions(token) {
    return {
        id: 'host',
        async list({ who = null, state = 'open' } = {}) {
            const q = new URLSearchParams({ ...(who ? { for: who } : {}), state });
            const r = await fetch(`/questions?${q}`, { headers: { 'x-commandagi-window': token }, cache: 'no-store' });
            if (r.status === 404)
                return [];
            if (!r.ok)
                throw Error(l10n('workbench.ui.questions-answered-status', 'The questions answered {status}', { status: r.status }));
            return (await r.json()).questions ?? [];
        },
    };
}
/** The most pages of the cloud's questions one list reads (a page is at most 500 rows). */
export const CLOUD_PAGES = 20;
/**
 * The questions of the account's cloud drives for `who`, through the platform link (or on the site, the platform). It
 * follows the route's `next` page by page (at most CLOUD_PAGES of `limit` rows): a group whose answered copy is on a
 * later page than its open one must see both (questionGroups). Past the last page it reads, the rows say `more`.
 */
export function cloudQuestions(fetchImpl = (...a) => fetch(...a), headers = () => ({}), { limit = 500 } = {}) {
    return {
        id: 'cloud',
        async list({ who = null, state = 'open' } = {}) {
            const rows = [];
            let after = null;
            for (let page = 0; page < CLOUD_PAGES; page++) {
                const q = new URLSearchParams({ ...(who ? { for: who } : {}), state, limit: String(limit), ...(after ? { after } : {}) });
                const r = await fetchImpl(`/platform/v1/me/questions?${q}`, { headers: headers(), cache: 'no-store' });
                // Not signed in, or a platform with no questions route: nothing from the cloud.
                if ([401, 403, 404, 501, 502, 503].includes(r.status))
                    return rows;
                if (!r.ok)
                    throw Error(l10n('workbench.ui.questions-answered-status', 'The questions answered {status}', { status: r.status }));
                const got = await r.json();
                rows.push(...(got.questions ?? []));
                after = got.next ?? null;
                if (!after)
                    return rows;
            }
            return Object.assign(rows, { more: true });
        },
    };
}
/** A file's name without its kind's endings: what a task or project is called in a filter (pure). */
export const shortName = ref => String(ref ?? '').split('/').pop().replace(/\.(task|project)\.(tsx|jsx|py|rs)$/i, '');
/** The words for which task and project a question is about; '' when neither (pure). */
export const questionAbout = q => [q.task && l10n('workbench.ui.question-task', 'Task {name}', { name: shortName(q.task) }), q.project && l10n('workbench.ui.question-project', 'Project {name}', { name: shortName(q.project) })].filter(Boolean).join(' · ');
/** Who a ref is, in few words (pure). */
const whoWords = ref => ref === 'role:supervisor' ? l10n('workbench.ui.question-the-supervisor', 'the asker\'s supervisor') : ref === 'role:owner' ? l10n('workbench.ui.question-the-owner', 'the owner') : ref === 'role:account' ? l10n('workbench.ui.question-the-account', 'the account') : String(ref ?? '').replace(/^(person|agent):/, '');
/** Whether an open question waits for `who` (annotations.js waitsFor over a listed row; pure). */
export const waitsForRow = (q, who) => q.state === 'open' && (q.waitsFor?.length ? q.waitsFor.includes(who) : who.startsWith('person:'));
/** The rows of every source, each question once (by run and id), newest first (pure). */
export function mergeRows(lists) {
    const by = new Map();
    for (const q of lists.flat())
        by.set(`${q.run}#${q.id}`, by.get(`${q.run}#${q.id}`) ?? q);
    return [...by.values()].sort((a, b) => Date.parse(b.t) - Date.parse(a.t) || a.id.localeCompare(b.id));
}
/** A time as "n minutes ago" words (pure but for now). */
function ago(t) {
    const s = Math.max(0, (Date.now() - Date.parse(t)) / 1000);
    return s < 90 ? l10n('workbench.ui.just-now', 'Just now') : s < 5400 ? l10n('workbench.ui.minutes-ago', '{n} min ago', { n: Math.round(s / 60) }) : s < 129600 ? l10n('workbench.ui.hours-ago', '{n} h ago', { n: Math.round(s / 3600) }) : l10n('workbench.ui.days-ago', '{n} d ago', { n: Math.round(s / 86400) });
}

/**
 * The view: filter controls (dissolved into `header` when mounted in a pane, else inline at top for right-dock/standalone)
 * and the questions feed. → { el, refresh(), dispose(), count() }.
 *   sources    [hostQuestions(…), cloudQuestions(…)]: what the page has
 *   me         () → the person of this page (person:<id>)
 *   locate     address → { source, path } (places.locate): the run's folder in a drive this page writes
 *   open       (question) → opens its context (the run on its moment, or the file it points at)
 *   answered   (question) → after an answer: the host's wake of the asking agent (a thread of this computer's agent)
 *   only       (question) → whether to list it: a run's own view lists the questions asked in that run
 *   header     optional pane header slot (`surface.header`): dissolves the filter bar directly into the pane header
 *   onCount    (n, agents) → how many wait for the person now (the tab's dot), and how many an agent answered for
 *              them (still theirs to change)
 */
export function questionsView({ sources, me, locate, open, answered = async () => { }, onCount = () => { }, pollMs = POLL_MS, only = null, header = null }) {
    const inHeader = !!header;
    const el = h('div', { class: inHeader ? 'qs' : 'qs qs-dock', 'data-questions': '' });
    // `rows`: one per question asked (questionGroups: the same id in several runs, or near-identical words in one case);
    // `which`: 'waiting' (for the viewer) or 'agents' (answered by an agent, which the person can change).
    let rows = [], view = null, which = 'waiting', task = '', project = '', problem = null, timer = null, busy = new Set(), disposed = false, drawn = null, hasPainted = false, refreshSeq = 0, headEl = null;
    const viewer = () => view ?? me();
    const sourceKey = sources.map(s => s?.id ?? '').join(',');
    const cacheKey = () => `${globalThis.location?.origin ?? 'local'}::${sourceKey}::${viewer()}`;
    const pick = (attrs, values, chosen, label) => h('select', { class: 'qs-pick', ...attrs }, h('option', { value: '' }, label), ...values.map(([value, text]) => h('option', { value, ...(value === chosen ? { selected: true } : {}) }, text)));

    function notifyCount(list) {
        onCount(
            list.filter(q => waitsForRow(q, me())).length,
            list.filter(q => q.state === 'answered' && q.answer?.from.startsWith('agent:') && (q.waitsFor?.length ? q.waitsFor.includes(me()) : me().startsWith('person:'))).length
        );
    }

    async function refresh() {
        const seq = ++refreshSeq;
        const who = viewer();
        const keyForCache = cacheKey();
        if (!sources.length) {
            if (disposed || seq !== refreshSeq)
                return;
            rows = [];
            problem = null;
            notifyCount(rows);
            const key = JSON.stringify([rows, problem, view, which]);
            if (key !== drawn) {
                drawn = key;
                draw();
            }
            return;
        }
        const results = sources.map(() => ({ done: false, ok: false, value: [], error: null }));
        let remaining = sources.length;
        const apply = ({ final }) => {
            if (disposed || seq !== refreshSeq)
                return;
            const fulfilled = results.filter(r => r.done && r.ok).map(r => r.value);
            const allMerged = questionGroups(mergeRows(fulfilled));
            const filtered = allMerged.filter(q => !only || only(q));
            const more = results.find(r => r.done && r.ok && r.value?.more)?.value;
            const errMsg = results.find(r => r.done && !r.ok)?.error?.message ?? null;
            // While another source is still in flight and we have no rows painted yet, keep the centered loader
            // rather than flashing an empty state prematurely.
            if (!final && !hasPainted && filtered.length === 0 && !errMsg)
                return;
            problem = errMsg ?? (more ? l10n('workbench.ui.questions-more-than-shown', 'More than {n} questions in the cloud: only the newest {n} are read', { n: more.length }) : null);
            rows = filtered;
            if (final && fulfilled.length > 0)
                writeSwr(keyForCache, allMerged);
            if (final || filtered.length > 0)
                notifyCount(rows);
            // A poll that brings nothing new leaves the list as it is (a half-typed answer, an open choice).
            const key = JSON.stringify([rows, problem, view, which]);
            if (key !== drawn) {
                drawn = key;
                draw();
            }
        };
        // Stream each source as it resolves instead of blocking fast local host results behind slow cloud calls.
        await Promise.all(sources.map((s, i) => Promise.resolve()
            .then(() => s.list({ who: s.id === 'cloud' ? who : null, state: 'all' }))
            .then(
                value => {
                    results[i] = { done: true, ok: true, value: value ?? [], error: null };
                    remaining--;
                    apply({ final: remaining === 0 });
                },
                error => {
                    results[i] = { done: true, ok: false, value: [], error };
                    remaining--;
                    apply({ final: remaining === 0 });
                }
            )));
    }
    async function answer(q, { option, text }, status) {
        if (busy.has(q.id))
            return;
        busy.add(q.id);
        status.textContent = l10n('workbench.ui.saving', 'Saving…');
        try {
            const at = locate(`${q.run}/run.json`);
            if (!at?.source?.read)
                throw Error(l10n('workbench.ui.this-page-cannot-reach-run', 'This page cannot reach {run}', { run: q.run }));
            const run = JSON.parse(decode((await at.source.read(at.path)).bytes));
            await appendNote(at.source, at.path.replace(/\/?run\.json$/, ''), run, () => replyRecord({ re: q.id, from: me(), ...(option ? { option } : {}), text: text ?? '', t: new Date().toISOString() }));
            await answered(q).catch(() => { });
            status.textContent = '';
        }
        catch (e) {
            status.textContent = l10n('workbench.ui.not-saved-message', 'Not saved: {message}', { message: e.message });
        }
        finally {
            busy.delete(q.id);
        }
        await refresh();
    }
    function autoSize(ta) {
        ta.style.height = 'auto';
        if (ta.scrollHeight > 0)
            ta.style.height = `${Math.min(140, ta.scrollHeight)}px`;
    }
    function card(q) {
        const status = h('span', { class: 'qs-status' });
        const canReply = q.state === 'open' || q.answer?.from.startsWith('agent:');
        let composer = null;
        if (canReply) {
            const sendBtn = h('button', {
                type: 'button',
                class: 'qs-send',
                disabled: true,
                'data-question-send': '',
                title: l10n('workbench.ui.send', 'Send'),
                'aria-label': l10n('workbench.ui.send', 'Send'),
            }, icon('arrow-up', 14));
            const reply = h('textarea', {
                class: 'qs-reply',
                rows: 1,
                maxLength: REPLY_MAX,
                placeholder: l10n('workbench.ui.your-answer-enter-sends', 'Your answer (Enter sends)'),
                'aria-label': l10n('workbench.ui.your-answer-to-text', 'Your answer to: {text}', { text: q.text }),
                'data-question-reply': '',
            });
            const syncSend = () => {
                sendBtn.disabled = !reply.value.trim();
                autoSize(reply);
            };
            const submit = () => {
                const text = reply.value.trim();
                if (!text)
                    return;
                void answer(q, { text }, status);
            };
            reply.addEventListener('input', syncSend);
            reply.addEventListener('keydown', e => {
                if (e.key !== 'Enter' || e.shiftKey || !reply.value.trim())
                    return;
                e.preventDefault();
                submit();
            });
            sendBtn.addEventListener('click', submit);
            composer = h('div', { class: 'qs-composer' }, reply, sendBtn);
        }
        const about = questionAbout(q);
        const where = q.case ? l10n('workbench.ui.question-in-demo', 'Demo {name}', { name: q.case }) : q.title ?? nameOf(q.run);
        const openBtn = button(
            [h('span', {}, l10n('workbench.ui.open', 'Open')), icon('external', 13)],
            () => open(q),
            {
                class: 'qs-open',
                'data-question-open': '',
                title: l10n('workbench.ui.open-its-context', 'Open its context'),
                'aria-label': l10n('workbench.ui.open-its-context', 'Open its context'),
            }
        );
        const cardHead = h('div', { class: 'qs-card-head' },
            h('div', { class: 'qs-card-meta-col' },
                h('div', { class: 'qs-meta' },
                    h('span', { class: 'qs-dot', 'aria-hidden': 'true' }),
                    h('span', {}, l10n('workbench.ui.question-from-where-when', '{from} · {where} · {when}', { from: whoWords(q.from), where, when: ago(q.t) })),
                    q.assignees?.length ? h('span', { class: 'qs-for' }, ' · ', l10n('workbench.ui.question-for-who', 'For {who}', { who: q.assignees.map(whoWords).join(', ') })) : null),
                about ? h('div', { class: 'qs-about' }, about) : null,
                q.copies?.length > 1 ? h('div', { class: 'qs-copies', 'data-question-copies': String(q.copies.length) },
                    l10n('workbench.ui.question-asked-in-runs', 'Asked in {count} runs:', { count: q.copies.length }),
                    ...q.copies.map((c, i) => button(c.batch ? c.batch.slice(0, 16) : String(i + 1), () => open(c), { class: 'qs-copy', title: c.run }))) : null),
            openBtn);
        const optionsEl = q.options?.length ? h('div', { class: 'qs-options', role: 'group' }, ...q.options.map((o, idx) => {
            const meaning = q.meanings?.[o];
            return button(
                [
                    h('span', { class: 'qs-option-idx', 'aria-hidden': 'true' }, String(idx + 1)),
                    h('span', { class: 'qs-option-body' },
                        h('span', { class: 'qs-option-label' }, o),
                        meaning ? h('span', { class: 'qs-option-meaning' }, meaning) : null),
                ],
                () => void answer(q, { option: o }, status),
                { class: 'qs-option', 'data-question-option': o, title: meaning ?? o }
            );
        })) : null;
        return h('li', { class: `qs-item s-${q.state}`, 'data-question': q.id, 'data-run': q.run },
            cardHead,
            h('div', { class: 'qs-text' }, markdownText(q.text)),
            q.forOwner && q.reassigned ? h('div', { class: 'qs-owner', 'data-question-owner': '' }, l10n('workbench.ui.question-given-to-you', 'Your decision: {who} gave it to you: {why}', { who: whoWords(q.reassigned.from), why: q.reassigned.text })) : null,
            q.answer && q.answer.from.startsWith('agent:') ? h('div', { class: 'qs-agent-answer', 'data-question-agent-answer': q.answer.from }, l10n('workbench.ui.question-answered-by-agent', 'Answered by {who}: {answer} — you can change it', { who: whoWords(q.answer.from), answer: q.answer.option && q.answer.text !== q.answer.option ? `${q.answer.option} (${q.answer.text})` : q.answer.text })) : null,
            optionsEl,
            canReply ? composer : h('div', { class: 'qs-answer' }, q.answer ? l10n('workbench.ui.question-answer-by', '{answer} ({who})', { answer: q.answer.option ?? q.answer.text, who: whoWords(q.answer.from) }) : q.withdrawn ? l10n('workbench.ui.question-withdrawn-by', 'Withdrawn by {who}', { who: whoWords(q.withdrawn.from) }) : ''),
            status);
    }
    function draw() {
        if (disposed)
            return;
        hasPainted = true;
        const agents = [...new Set(rows.flatMap(q => q.waitsFor ?? []).filter(r => r.startsWith('agent:')))].sort();
        const forViewer = q => q.waitsFor?.length ? q.waitsFor.includes(viewer()) : viewer().startsWith('person:');
        const byAgents = rows.filter(q => q.state === 'answered' && q.answer?.from.startsWith('agent:') && forViewer(q));
        const mine = which === 'agents' ? byAgents : rows.filter(q => waitsForRow(q, viewer()));
        const tasks = [...new Set(mine.map(q => q.task).filter(Boolean))].sort(), projects = [...new Set(mine.map(q => q.project).filter(Boolean))].sort();
        if (task && !tasks.includes(task))
            task = '';
        if (project && !projects.includes(project))
            project = '';
        const shown = mine.filter(q => (!task || q.task === task) && (!project || q.project === project));
        const head = h('div', { class: inHeader ? 'qs-head qs-head-inline' : 'qs-head', 'data-questions-head': '' },
            h('span', { class: 'qs-title' }, l10n('workbench.ui.questions-waiting-for', 'Waiting for')),
            pick({ 'data-questions-for': '', 'aria-label': l10n('workbench.ui.whose-questions', 'Whose questions'), onChange: e => { view = e.target.value || null; void refresh(); } }, agents.map(a => [a, whoWords(a)]), view ?? '', l10n('workbench.ui.you', 'You')),
            pick({ 'data-questions-which': '', 'aria-label': l10n('workbench.ui.which-questions', 'Which questions'), onChange: e => { which = e.target.value || 'waiting'; draw(); } }, [['agents', l10n('workbench.ui.answered-by-agents-n', 'Answered by agents ({count})', { count: byAgents.length })]], which === 'agents' ? 'agents' : '', l10n('workbench.ui.waiting-for-an-answer', 'Waiting for an answer')),
            tasks.length ? pick({ 'data-questions-task': '', 'aria-label': l10n('workbench.ui.only-this-task', 'Only this task'), onChange: e => { task = e.target.value; draw(); } }, tasks.map(t => [t, shortName(t)]), task, l10n('workbench.ui.every-task', 'Every task')) : null,
            projects.length ? pick({ 'data-questions-project': '', 'aria-label': l10n('workbench.ui.only-this-project', 'Only this project'), onChange: e => { project = e.target.value; draw(); } }, projects.map(p => [p, shortName(p)]), project, l10n('workbench.ui.every-project', 'Every project')) : null,
            h('span', { class: 'qs-count', 'data-questions-count': String(shown.length) }, l10n('workbench.ui.questions-count', '{count, plural, one {# question} other {# questions}}', { count: shown.length })));
        const list = h('ul', { class: 'qs-list' }, ...(shown.length ? shown.map(card) : [h('li', { class: 'qs-empty' }, l10n('workbench.ui.nothing-waits-for-an-answer', 'Nothing waits for an answer'))]));
        // Keep what the person is typing: move the composer whole so focus, caret and Send wiring stay intact.
        const typing = [...el.querySelectorAll('[data-question]')].map(li => [li.dataset.question, li.querySelector('[data-question-reply]')]).filter(([, r]) => r?.value);
        for (const [id, old] of typing) {
            const now = list.querySelector(`[data-question="${id}"] [data-question-reply]`);
            const oldBox = old.closest('.qs-composer'), nowBox = now?.closest('.qs-composer');
            if (oldBox && nowBox)
                nowBox.replaceWith(oldBox);
            else if (now)
                now.replaceWith(old);
        }
        const feed = h('div', { class: 'qs-feed' }, ...[problem ? h('div', { class: 'notice warn qs-problem' }, problem) : null, list].filter(Boolean));
        if (inHeader) {
            headEl = head;
            header.replaceChildren(head);
            el.replaceChildren(feed);
        }
        else {
            headEl = head;
            el.replaceChildren(head, feed);
        }
    }
    // Paint immediately from SWR cache on revisit; otherwise show the centered looped-square path animation (zero text).
    const cached = readSwr(cacheKey());
    if (cached) {
        rows = cached.filter(q => !only || only(q));
        draw();
    }
    else {
        el.append(markLoading(null, { compact: !inHeader, ariaLabel: l10n('workbench.ui.reading-questions', 'Reading questions…') }));
    }
    const tick = () => { if (globalThis.document?.visibilityState !== 'hidden') void refresh().catch(() => { }); };
    timer = setInterval(tick, pollMs);
    void refresh().catch(() => { });
    return {
        el,
        refresh,
        count: () => rows.filter(q => waitsForRow(q, me())).length,
        dispose() {
            disposed = true;
            clearInterval(timer);
            if (inHeader && headEl?.parentNode === header)
                headEl.remove();
        },
    };
}

/** Whether a question was asked in the run with this id (pure). */
export const askedIn = runId => q => q.run?.split('/').pop() === runId || !!q.copies?.some(c => c.run?.split('/').pop() === runId);

/**
 * A run's Questions tab, contributed by the pane that has that run open (its run.json, or its thread page), never by
 * the shell: it lists the questions asked in that run, with a dot while one waits for the person of this page, and is
 * quiet (no tab) while the run has none. → stop().
 */
export function startQuestionsTab({ panels, owner, ...options }) {
    let count = 0, agents = 0;
    // The registry repaints on a change of label, order or dot only: a tab that turns quiet or speaks again is withdrawn
    // and contributed anew.
    const view = questionsView({ ...options, onCount: (n, a) => { if (n !== count || a !== agents) { const was = count === 0 && agents === 0; count = n; agents = a; if (was !== (count === 0 && agents === 0)) panels.withdraw(owner, 'questions'); contribute(); } } });
    const contribute = () => panels.contribute(owner, { id: 'questions', region: 'right', label: () => l10n('workbench.ui.questions-tab', 'Questions'), order: 90, dot: count > 0, quiet: () => count === 0 && agents === 0, render: el => { el.append(view.el); } });
    contribute();
    return () => { view.dispose(); panels.withdraw(owner, 'questions'); };
}

/** The address of a question's context to open: its run's run.json (pure). */
export const contextOf = q => `${q.run}/run.json`;
/** A question's run folder's parent (where its runs/ is): what a thread page is opened in (pure). */
export const runRootOf = q => folderOf(folderOf(q.run));
