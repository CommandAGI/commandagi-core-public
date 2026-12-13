"use client";
/**
 * A proposal's review (docs/suggestions.md § proposals): the tasks app's page for a task that asks to act. It plays the
 * sketch (the run's picture at a moment, when the shell draws one, and the sketched path with a playhead), says each ask
 * in words, and offers approve and decline. After a physical run names the proposal, it sets the sketch beside what
 * happened (compareRuns).
 *
 * Approve is the person's own act at this page. For each ask it makes one grant (POST /devices/grants: the page's own
 * Origin and window token; the host refuses an agent key and any request that is not this page's), then writes the
 * status, who approved, when and the grants' ids into the task's code (one compare-and-set on the version shown). The
 * grants are made from the asks as shown, never from a read after the click; if anything fails, the grants made are
 * revoked and nothing is written. A page with no host that keeps grants (the hosted site) says so: approve is not
 * offered there. Decline writes `declined` and makes no grant.
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '../../../ui/src/index.ts';
import { l10n } from '../../i18n.js';
import { preview, previewFor } from '../../previews.js';
import { folderHeader } from '../../../../runtime/adapters/files.js';
import { askGrantRequest, askScope, compareRuns, alignedPaths, granteeOf, grantMatchesAsk, grantPlace, accountGrantBody, isApproved, isExpired, validateProposal, PROPOSED, DECLINED } from '../../../../domain/world/proposals.js';
import { grantKind } from '../../../../domain/world/grants.js';
import { assumedRapids } from '../../../../domain/world/twin.js';
import { resolveRef, folderOf, parseAddress } from '../../../../domain/world/addresses.js';
import { signed } from '../../../../domain/world/design-diff.js';
import { versionOf } from '../../../../runtime/adapters/files.js';
import { diffHeadline, diffItems } from '../../design-diff-words.js';
import { applyChanges, changePaths, revertChanges } from './proposal-files.js';

const windowToken = () => (typeof document === 'undefined' ? '' : document.querySelector('meta[name="commandagi-window"]')?.content ?? '');
async function call(url, init = {}) {
    const r = await fetch(url, { ...init, cache: 'no-store', headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), 'x-commandagi-window': windowToken(), ...(init.headers ?? {}) } });
    const text = await r.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    }
    catch {
        body = text;
    }
    if (!r.ok)
        throw Object.assign(Error(typeof body === 'string' && body ? body : body?.error ?? `${r.status}`), { status: r.status });
    return { body, etag: r.headers.get('etag') };
}
const verbName = v => ({ open: l10n('workbench.ui.verb-open', 'Open'), arm: l10n('workbench.ui.verb-arm', 'Arm'), run: l10n('workbench.ui.verb-run', 'Run'), send: l10n('workbench.ui.verb-send', 'Send') })[v] ?? v;
const list = xs => xs.join(', ');
const shortName = a => String(a).split('/').filter(Boolean).slice(-2).join('/');
const when = ms => new Date(ms).toLocaleString();
/** Why the n-th ask's grant cannot be made from this page (grantPlace's reason), in words. */
function placeWhy(p, n) {
    if (p.why === 'files-in-cloud')
        return l10n('workbench.ui.ask-n-asks-for-a-files-grant-in-the', 'Ask {n} asks for a files grant in the account\'s drive: a files grant is kept by a host, and the account keeps none', { n });
    if (p.why === 'no-account')
        return l10n('workbench.ui.ask-n-is-kept-by-the-account-sign-in-to', 'Ask {n} is kept by the account: sign in to approve it', { n });
    if (p.why === 'host-unreachable')
        return l10n('workbench.ui.ask-n-is-kept-by-host-host-which-this', 'Ask {n} is kept by the host {host}, which this page reaches neither as its own host nor through the platform (it is not the account\'s, or it is not connected now)', { n, host: p.host });
    return l10n('workbench.ui.ask-n-is-kept-nowhere-this-page-reaches', 'Ask {n} is kept nowhere this page reaches', { n });
}
/** One ask as a person reads it: who may do what, where, with which bounds, for how long. */
export function askWords(ask, { task, who }) {
    let scope;
    try {
        scope = askScope(ask, task);
    }
    catch (e) {
        return l10n('workbench.ui.this-ask-does-not-read-message', 'This ask does not read: {message}', { message: e.message });
    }
    const lasting = ask.hours ? l10n('workbench.ui.for-hours-hours', 'for {hours} hours', { hours: ask.hours }) : l10n('workbench.ui.until-you-revoke-it', 'until you revoke it');
    const kind = grantKind(scope);
    if (kind === 'files')
        return l10n('workbench.ui.who-may-write-files-under-files-in', '{who} may write files under {files} in {folder}, {lasting}', { who, files: list(scope.files), folder: shortName(scope.folder), lasting });
    if (kind === 'market') {
        const bounds = [scope.symbols ? l10n('workbench.ui.only-symbols', 'Only {symbols}', { symbols: list(scope.symbols) }) : null, scope.maxQty ? l10n('workbench.ui.at-most-qty', 'At most {qty}', { qty: scope.maxQty }) : null, scope.maxNotional ? l10n('workbench.ui.notional-at-most-value', 'Notional at most {value}', { value: scope.maxNotional }) : null, scope.perDay ? l10n('workbench.ui.perday-orders-a-day', '{perDay} orders a day', { perDay: scope.perDay }) : null].filter(Boolean);
        return l10n('workbench.ui.who-may-place-orders-on-venues-from', '{who} may place orders on {venues} from the market files in {folder}{bounds}, {lasting}', { who, venues: list(scope.venues), folder: shortName(scope.folder), bounds: bounds.length ? ` (${list(bounds)})` : '', lasting });
    }
    return l10n('workbench.ui.who-may-verbs-channels-of-units-in', '{who} may {verbs} {channels} of {units} in {world}, without asking again, {lasting}', {
        who,
        verbs: scope.verbs ? list(scope.verbs.map(verbName)) : l10n('workbench.ui.open-arm-run-and-send', 'Open, arm, run and send'),
        channels: scope.channels ? list(scope.channels) : l10n('workbench.ui.every-channel', 'Every channel'),
        units: scope.units ? list(scope.units) : l10n('workbench.ui.every-unit', 'Every unit'),
        world: shortName(folderOf(scope.world)),
        lasting
    });
}
/** What an ask covers, by address (the words shorten them): its title. */
const scopeText = (ask, task) => { try {
    return Object.values(askScope(ask, task)).filter(v => typeof v === 'string').join(' · ');
}
catch {
    return undefined;
} };
const fixed = n => n === null || n === undefined ? '—' : Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(2);
const seconds = ms => ms === null || ms === undefined ? '—' : `${(ms / 1000).toFixed(2)} s`;
/** A value at t (ms) from samples: linear between the two around it, held after the last. */
function at(samples, name, t) {
    let before = null;
    for (const s of samples) {
        if (typeof s.values[name] !== 'number')
            continue;
        if (s.t <= t)
            before = s;
        else
            return before ? before.values[name] + (s.values[name] - before.values[name]) * (t - before.t) / (s.t - before.t || 1) : undefined;
    }
    return before?.values[name];
}
/**
 * The sketched path of each unit channel, drawn: a plan (x, y) when its states have them, else each value against
 * time. The sketch is dashed; what the physical run did is solid, only where its state is known.
 */
function PathChart({ paths, t, end }) {
    const W = 560, H = 260, pad = 16;
    const xy = paths.some(p => p.sketch.some(s => typeof s.values.x === 'number' && typeof s.values.y === 'number'));
    const pts = paths.flatMap(p => [...p.sketch, ...p.actual]);
    const names = [...new Set(pts.flatMap(s => Object.keys(s.values)))];
    let fx, fy, line;
    if (xy) {
        const xs = pts.map(s => s.values.x).filter(Number.isFinite), ys = pts.map(s => s.values.y).filter(Number.isFinite);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const k = Math.min((W - 2 * pad) / (x1 - x0 || 1), (H - 2 * pad) / (y1 - y0 || 1));
        fx = x => pad + (x - x0) * k;
        fy = y => H - pad - (y - y0) * k;
        line = ss => ss.filter(s => Number.isFinite(s.values.x) && Number.isFinite(s.values.y)).map(s => `${fx(s.values.x).toFixed(1)},${fy(s.values.y).toFixed(1)}`).join(' ');
    }
    else {
        const vs = pts.flatMap(s => Object.values(s.values)).filter(Number.isFinite), [v0, v1] = [Math.min(...vs), Math.max(...vs)];
        fx = ms => pad + (ms / (end || 1)) * (W - 2 * pad);
        fy = v => H - pad - ((v - v0) / (v1 - v0 || 1)) * (H - 2 * pad);
    }
    const marks = [];
    paths.forEach((p, i) => {
        const series = xy ? [['', null]] : names.map(n => [n, n]);
        for (const [label, name] of series) {
            const pl = ss => xy ? line(ss) : ss.filter(s => Number.isFinite(s.values[name])).map(s => `${fx(s.t).toFixed(1)},${fy(s.values[name]).toFixed(1)}`).join(' ');
            marks.push(h('polyline', { key: `s${i}${label}`, points: pl(p.sketch), fill: 'none', stroke: 'currentColor', 'stroke-opacity': 0.55, 'stroke-width': 1.5, 'stroke-dasharray': '5 4', 'data-path': 'sketch' }));
            for (const [j, st] of p.stretches.entries())
                marks.push(h('polyline', { key: `a${i}${label}${j}`, points: pl(p.actual.filter(s => s.t >= st.from && s.t <= st.to)), fill: 'none', stroke: 'var(--accent, #3b82f6)', 'stroke-width': 2, 'data-path': 'actual' }));
            const v = xy ? [at(p.sketch, 'x', t), at(p.sketch, 'y', t)] : [t, at(p.sketch, name, t)];
            if (v.every(Number.isFinite))
                marks.push(h('circle', { key: `m${i}${label}`, cx: xy ? fx(v[0]) : fx(t), cy: fy(v[1]), r: 4, fill: 'currentColor', 'data-playhead': '' }));
        }
    });
    return h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': xy ? l10n('workbench.ui.the-sketched-path-seen-from-above', 'The sketched path, seen from above') : l10n('workbench.ui.the-sketched-values-over-time', 'The sketched values over time'), className: 'w-full rounded-xl border border-line text-text', 'data-sketch-chart': xy ? 'plan' : 'time' }, ...marks);
}
/** The streams of a sketch timed at an assumed rapid rate: [{ stream, rate }] from the sketch's own notes. */
const sketchRapids = sketch => assumedRapids((sketch?.streams ?? []).map(s => ({ stream: `${s.meta.unit}.${s.meta.channel}`, records: s.records })));
/** The sketch, playable: the shell's picture of the run at `at` (when one is drawn), the path chart and a slider. */
function Sketch({ sketch, sketchAddress, actual, open }) {
    const paths = useMemo(() => sketch?.run ? alignedPaths(sketch, actual?.run ? actual : null) : [], [sketch, actual]);
    const end = useMemo(() => Math.max(0, ...paths.flatMap(p => [...p.sketch, ...p.actual].map(s => s.t))), [paths]);
    const [t, setT] = useState(0), [playing, setPlaying] = useState(false), [picture, setPicture] = useState(null);
    const now = useRef(0);
    now.current = t;
    useEffect(() => {
        if (!playing)
            return undefined;
        // From the start again when the playhead rests at the end.
        const started = performance.now() - (now.current >= end ? 0 : now.current);
        const id = setInterval(() => {
            const next = performance.now() - started;
            if (next >= end) {
                setT(end);
                setPlaying(false);
            }
            else
                setT(next);
        }, 40);
        return () => clearInterval(id);
    }, [playing]);
    // The run's picture comes from the shell's previews (docs/suggestions.md § previews), redrawn when the playhead rests.
    useEffect(() => {
        if (playing || !sketchAddress || !previewFor(sketchAddress))
            return undefined;
        let live = true;
        void Promise.resolve(preview(sketchAddress, { width: 560, height: 315, at: Math.round(t) })).then(p => { if (live)
            setPicture(p?.url ?? null); });
        return () => { live = false; };
    }, [t, playing, sketchAddress]);
    if (!sketch)
        return h('p', { className: 'text-sm text-muted' }, l10n('workbench.ui.this-proposal-names-no-sketch', 'This proposal names no sketch'));
    if (sketch.error)
        return h('p', { role: 'status', className: 'text-sm text-bad' }, l10n('workbench.ui.the-sketch-path-does-not-read-error', 'The sketch {path} does not read: {error}', { path: sketch.path, error: sketch.error }));
    return h('div', { className: 'flex flex-col gap-2', 'data-sketch': sketch.path },
        picture ? h('img', { src: picture, alt: l10n('workbench.ui.the-sketch-at-the-playhead', 'The sketch at the playhead'), className: 'w-full rounded-xl border border-line' }) : null,
        paths.length ? h(PathChart, { paths, t, end }) : null,
        h('div', { className: 'flex items-center gap-3' },
            h(Button, { size: 'sm', variant: 'secondary', onClick: () => { if (!playing && t >= end)
                    setT(0); setPlaying(!playing); } }, playing ? l10n('workbench.ui.pause', 'Pause') : l10n('workbench.ui.play-the-sketch', 'Play the sketch')),
            h('input', { type: 'range', min: 0, max: Math.max(1, Math.round(end)), value: Math.round(t), 'aria-label': l10n('workbench.ui.moment-of-the-sketch', 'Moment of the sketch'), className: 'min-w-0 flex-1', onChange: e => { setPlaying(false); setT(Number(e.target.value)); } }),
            h('span', { className: 'text-xs tabular-nums text-muted', 'data-sketch-time': '' }, `${seconds(t)} / ${seconds(end)}`),
            open ? h(Button, { size: 'sm', variant: 'ghost', onClick: () => open(sketch.path) }, l10n('workbench.ui.open-the-replay', 'Open the replay')) : null),
        h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.the-sketch-is-a-simulation-each-move', 'The sketch is a simulation ({simulator}: each move at its commanded feed, a G0 at the machine\'s rapid rate, a point every {stepMs} ms): a prediction, never physical evidence.', { simulator: sketch.run.simulator?.driver ?? '—', stepMs: sketch.run.simulator?.settings?.stepMs ?? '—' })),
        // A machine that declares no rapid rate was sketched at an assumed one: the sketch's note says which (simulate.js).
        ...sketchRapids(sketch).map(a => h('p', { key: a.stream, className: 'text-xs text-warn', 'data-rapid-assumed': a.stream }, l10n('workbench.ui.stream-declares-no-rapid-rate-the-sketch', '{stream} declares no rapid rate (rapidMmPerMin): the sketch times each G0 at {rate} mm/min, an assumption. The machine\'s own rapids can be faster or slower.', { stream: a.stream, rate: a.rate }))));
}
/** The sketch beside what the physical run did: per unit channel and value, the largest and the RMS deviation. */
function Comparison({ sketch, actual }) {
    const result = useMemo(() => compareRuns(sketch, actual), [sketch, actual]);
    return h('section', { 'aria-label': l10n('workbench.ui.the-sketch-and-what-happened', 'The sketch and what happened'), className: 'flex flex-col gap-2', 'data-comparison': '' },
        h('h3', { className: 'text-sm font-medium text-text-strong' }, l10n('workbench.ui.the-sketch-and-what-happened', 'The sketch and what happened')),
        h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.run-path-from-each-run-start-unknown', 'Run {path}, from each run\'s start. Where the machine\'s state is unknown, nothing is compared: unknown is never agreement.', { path: actual.path })),
        ...result.pairs.map(p => h('div', { key: `${p.unit}.${p.channel}`, className: 'rounded-xl border border-line px-3 py-2 text-sm', 'data-pair': `${p.unit}.${p.channel}` },
            h('div', { className: 'font-medium text-text-strong' }, `${p.unit}.${p.channel}`),
            p.missing === 'actual' ? h('p', { className: 'text-warn' }, l10n('workbench.ui.the-run-has-no-such-stream-unknown', 'The run has no such stream: all of it is unknown')) : null,
            p.missing === 'sketch' ? h('p', { className: 'text-muted' }, l10n('workbench.ui.the-sketch-has-no-such-stream', 'The sketch has no such stream')) : null,
            Object.keys(p.values).length ? h('table', { className: 'mt-1 w-full text-xs tabular-nums' },
                h('thead', null, h('tr', null, ...[l10n('workbench.ui.value', 'Value'), l10n('workbench.ui.largest-deviation', 'Largest deviation'), l10n('workbench.ui.rms', 'RMS'), l10n('workbench.ui.at', 'At'), l10n('workbench.ui.compared', 'Compared')].map(x => h('th', { key: x, className: 'text-left font-normal text-muted' }, x)))),
                h('tbody', null, ...Object.entries(p.values).map(([name, v]) => h('tr', { key: name, 'data-value': name }, h('td', null, name), h('td', null, fixed(v.max)), h('td', null, fixed(v.rms)), h('td', null, seconds(v.at)), h('td', null, v.samples))))) : null,
            p.unknownMs ? h('p', { className: 'mt-1 text-xs text-warn', 'data-unknown-ms': p.unknownMs }, l10n('workbench.ui.state-unknown-for-duration-not-compared', 'State unknown for {duration} (not compared)', { duration: seconds(p.unknownMs) })) : null)));
}
const verdictName = s => ({ passed: l10n('workbench.ui.verdict-passed', 'Passed'), failed: l10n('workbench.ui.verdict-failed', 'Failed'), skipped: l10n('workbench.ui.verdict-not-run', 'Not run'), accepted: l10n('workbench.ui.verdict-accepted', 'Accepted in the design') })[s] ?? s;
/** One check's verdicts before and after a change: [{ id, kind, before, after }] by the check's id. */
function checkRows(before = [], after = []) {
    const ids = [...new Set([...before, ...after].map(v => v.id))];
    return ids.map(id => ({ id, kind: (after.find(v => v.id === id) ?? before.find(v => v.id === id)).kind, before: before.find(v => v.id === id) ?? null, after: after.find(v => v.id === id) ?? null }));
}
/**
 * What a change proposal does (docs/suggestions.md § change proposals): for each file, what the change does in the
 * design's own terms (the semantic diff), its checks before and after, and the mass and cost it moves. Where the files
 * are builds both versions: the page's own host (GET /fs/change-review), or the platform for a folder of the account's
 * Drive (GET /accounts/<id>/change-review): the file now, and the folder as approval would leave it.
 */
function ChangeReview({ files, path, onReview }) {
    const [review, setReview] = useState(null);
    useEffect(() => {
        let live = true;
        void (async () => {
            const drive = (() => { try {
                return parseAddress(files.sourceId);
            }
            catch {
                return null;
            } })();
            // A folder of the account's Drive: the platform reviews it (GET /accounts/<id>/change-review).
            if (typeof files?.changeReview === 'function') {
                const r = await files.changeReview(path).catch(e => ({ error: e.message }));
                if (live) {
                    setReview(r);
                    onReview?.(r);
                }
                return;
            }
            const m = /^local:\/\/([^/]+)\/([^/]+)$/.exec(drive?.drive ?? '');
            const own = windowToken() ? await call('/host.json').then(r => r.body?.hostId ?? null, () => null) : null;
            if (!m || m[1] !== own) {
                const r = { unavailable: l10n('workbench.ui.the-review-of-a-change-runs-on-the', 'The review of a change runs on the host of the computer whose files it changes: open the proposal there') };
                if (live) {
                    setReview(r);
                    onReview?.(r);
                }
                return;
            }
            const taskPath = [drive.path, path].filter(Boolean).join('/');
            const r = await call(`/fs/change-review?${new URLSearchParams({ mount: m[2], path: taskPath })}`).then(x => x.body, e => ({ error: e.message }));
            if (live) {
                setReview(r);
                onReview?.(r);
            }
        })();
        return () => { live = false; };
    }, [files?.sourceId, path]);
    const title = h('h3', { className: 'mb-2 text-sm font-medium text-text-strong' }, l10n('workbench.ui.what-the-change-does', 'What the change does'));
    if (!review)
        return h('section', { 'aria-label': l10n('workbench.ui.what-the-change-does', 'What the change does') }, title, h('p', { className: 'text-sm text-muted', role: 'status' }, l10n('workbench.ui.building-both-versions-and-running', 'Building both versions and running their checks…')));
    if (review.unavailable || review.error)
        return h('section', { 'aria-label': l10n('workbench.ui.what-the-change-does', 'What the change does') }, title, h('p', { className: 'text-sm text-warn', role: 'status', 'data-change-review': 'unavailable' }, review.unavailable ?? l10n('workbench.ui.the-change-was-not-reviewed-error', 'The change was not reviewed: {error}', { error: review.error })));
    const massG = review.totals?.massG ?? 0;
    const cost = Object.entries(review.totals?.cost ?? {}).filter(([, d]) => d);
    return h('section', { 'aria-label': l10n('workbench.ui.what-the-change-does', 'What the change does'), className: 'flex flex-col gap-3', 'data-change-review': 'ready' },
        title,
        massG || cost.length ? h('p', { className: 'text-sm font-medium text-text-strong', 'data-change-totals': '' }, [
            massG ? l10n('workbench.ui.mass-delta-g', 'Mass {delta} g', { delta: signed(massG) }) : null,
            ...cost.map(([currency, d]) => l10n('workbench.ui.cost-delta-currency', 'Cost {delta} {currency}', { delta: signed(d), currency })),
        ].filter(Boolean).join(' · ')) : null,
        ...review.changes.map(c => h('div', { key: c.n, className: 'rounded-xl border border-line px-3 py-2 text-sm', 'data-change': c.file },
            h('div', { className: 'font-medium text-text-strong' }, c.file),
            c.stale ? h('p', { role: 'status', className: 'text-xs text-bad', 'data-stale': '' }, l10n('workbench.ui.this-file-changed-since-the-proposal', 'This file changed since the proposal was made: approval would write over an edit nobody reviewed, so it is refused')) : null,
            c.diff ? h('p', { className: 'mt-1 text-text-strong', 'data-change-headline': '' }, diffHeadline(c.diff)) : null,
            c.diff ? h('ul', { className: 'mt-1 list-disc pl-5 text-xs text-muted' }, ...diffItems(c.diff).map(i => h('li', { key: `${i.kind}:${i.key}:${i.text}`, 'data-kind': i.kind }, i.text))) : h('p', { className: 'mt-1 text-xs text-muted' }, (c.lines ?? []).join('; ')),
            checkRows(c.checks?.before, c.checks?.after).length ? h('table', { className: 'mt-2 w-full text-xs', 'data-change-checks': '' },
                h('thead', null, h('tr', null, ...[l10n('workbench.ui.check', 'Check'), l10n('workbench.ui.before', 'Before'), l10n('workbench.ui.after', 'After')].map(x => h('th', { key: x, className: 'text-left font-normal text-muted' }, x)))),
                h('tbody', null, ...checkRows(c.checks.before, c.checks.after).map(r => h('tr', { key: r.id, 'data-check': r.id },
                    h('td', null, `${r.id} (${r.kind})`),
                    h('td', { 'data-before': r.before?.status ?? '' }, r.before ? verdictName(r.before.status) : '—'),
                    h('td', { 'data-after': r.after?.status ?? '', className: r.after && (r.after.status === 'failed' || r.after.status === 'skipped') ? 'text-bad' : '' }, r.after ? verdictName(r.after.status) : '—'))))) : null)));
}
export function ProposalReview({ task, path, address, etag, sketch, actual, writable, open, files }) {
    const router = useRouter();
    const [busy, setBusy] = useState(null), [message, setMessage] = useState(null), [held, setHeld] = useState(null);
    const host = !!windowToken();
    const now = Date.now();
    // Where this page can make grants: its own host (its token, its id), the account's grants, the account's hosts on
    // the platform link now. Read once; each ask then has its place (grantPlace) or the reason it has none.
    const [where, setWhere] = useState(null);
    useEffect(() => {
        let live = true;
        void (async () => {
            const hostId = host ? await call('/host.json').then(r => r.body?.hostId ?? null, () => null) : null;
            const account = await call('/platform/v1/accounts/me/standing-grants').then(() => true, () => false);
            const linked = account ? await call('/platform/v1/accounts/me/hosts').then(r => (r.body?.hosts ?? []).filter(x => x.hostId && x.link === 'live').map(x => x.hostId), () => []) : [];
            if (live)
                setWhere({ token: host, hostId, account, linked });
        })();
        return () => { live = false; };
    }, [host]);
    const places = useMemo(() => where ? (task.asks ?? []).map(a => { try {
        return grantPlace(askScope(a, address), where);
    }
    catch {
        return { why: 'nowhere' };
    } }) : null, [where, task.asks, address]);
    const problem = useMemo(() => { try {
        validateProposal(task, { address });
        return null;
    }
    catch (e) {
        return e.message;
    } }, [task, address]);
    const sketchAddress = useMemo(() => { try {
        return task.sketch ? resolveRef(address, task.sketch) : null;
    }
    catch {
        return null;
    } }, [task.sketch, address]);
    const grantee = granteeOf(task) ?? l10n('workbench.ui.no-agent', 'no agent');
    const asks = task.asks ?? [];
    // A change proposal: the files it changes, and what its review found (ChangeReview).
    const changes = task.changes ?? [];
    const [changeReview, setChangeReview] = useState(null);
    const expired = isExpired(task, now), approved = isApproved(task), declined = task.status === DECLINED, proposed = task.status === PROPOSED;
    // The grants an approval made, as each place holds them now: this computer's (GET /devices/grants?all=1), the
    // account's (in the same shape: an account grant says expiresAt and createdAt in ms), and another host's, read
    // through the platform link as this host's account's person (relay `grants`). So a grant made on another host is
    // read back, and a drift between it and an edited ask shows there too.
    useEffect(() => {
        if (!where || !task.grants?.length)
            return;
        const iso = ms => typeof ms === 'number' ? new Date(ms).toISOString() : undefined;
        const linkHosts = [...new Set((task.asks ?? []).map(a => { try {
            return grantPlace(askScope(a, address), where);
        }
        catch {
            return null;
        } }).filter(p => p?.via === 'link').map(p => p.host))];
        const readLinked = host => call(`/platform/v1/hosts/${encodeURIComponent(host)}/call`, { method: 'POST', body: JSON.stringify({ method: 'grants', args: {} }) }).then(r => r.body?.answer?.grants ?? [], () => []);
        void Promise.all([
            where.token ? call('/devices/grants?all=1').then(r => r.body?.grants ?? [], () => []) : [],
            where.account ? call('/platform/v1/accounts/me/standing-grants').then(r => (r.body?.grants ?? []).map(g => ({ ...g, ...(g.market ?? {}), created: g.created ?? iso(g.createdAt), expires: g.expires ?? iso(g.expiresAt) })), () => []) : [],
            ...linkHosts.map(readLinked)
        ]).then(all => setHeld(all.flat()));
    }, [where, (task.grants ?? []).join(), (task.asks ?? []).join(), address]);
    const why = !proposed ? null : expired ? l10n('workbench.ui.this-proposal-expired-at-when-it-is', 'This proposal expired at {when}: it is not offered, and it cannot be approved', { when: when(task.expires) })
        : problem ? l10n('workbench.ui.this-proposal-cannot-be-approved-problem', 'This proposal cannot be approved: {problem}', { problem })
            : !writable ? l10n('workbench.ui.this-folder-is-read-only-here-copy-the', 'This folder is read-only here: copy the proposal into a folder of your own to decide it')
                : changes.length && typeof files?.replace !== 'function' ? l10n('workbench.ui.this-page-cannot-write-the-files-this', 'This page cannot write the files this proposal changes')
                    : changes.length && !changeReview ? l10n('workbench.ui.reviewing-the-change', 'Reviewing the change…')
                        : changeReview?.changes?.some(c => c.stale) ? l10n('workbench.ui.a-file-changed-since-the-proposal-was', 'A file changed since the proposal was made: the agent proposes again from the file as it is')
                            : !places ? l10n('workbench.ui.finding-where-the-grants-can-be-made', 'Finding where the grants can be made…')
                                : places.map((p, i) => p.why ? placeWhy(p, i + 1) : null).find(Boolean) ?? null;
    const route = `/platform/v1/me/tasks/${encodeURIComponent(task.id)}`;
    async function approve() {
        setBusy('approve');
        setMessage(null);
        const made = [];
        let issued = null;
        try {
            // What the person saw is what is approved: the file must still be the version this page shows.
            const fresh = await call(route);
            if (fresh.etag !== etag)
                throw Error(l10n('workbench.ui.the-proposal-changed-since-this-page', 'The proposal changed since this page showed it: read it again, then decide'));
            // Who approves: the page's person at its host, else the account's person.
            const me = places.some(p => p.via === 'host') || (host && !places.length) ? (await call('/devices/grants')).body?.principal : await call('/platform/v1/me').then(r => r.body?.id ? `person:${r.body.id}` : null, () => null);
            if (typeof me !== 'string' || !me.startsWith('person:'))
                throw Error(l10n('workbench.ui.this-page-has-no-person-to-approve-as', 'This page has no person to approve as'));
            for (const [i, ask] of asks.entries()) {
                const req = askGrantRequest(ask, { task: address, principal: granteeOf(task), n: i + 1 }), p = places[i];
                let g;
                if (p.via === 'host')
                    g = (await call('/devices/grants', { method: 'POST', headers: folderHeader(req.folder), body: JSON.stringify(req.body) })).body;
                else if (p.via === 'link')
                    g = (await call(`/platform/v1/hosts/${encodeURIComponent(p.host)}/call`, { method: 'POST', body: JSON.stringify({ method: 'grant', args: { ...req.body, ...(req.folder ? { folder: req.folder } : {}) } }) })).body?.answer;
                else
                    g = (await call('/platform/v1/accounts/me/standing-grants', { method: 'POST', body: JSON.stringify(accountGrantBody({ ...req.body, ...(req.folder ? { folder: req.folder } : {}) })) })).body?.grant;
                if (!g?.id)
                    throw Error(l10n('workbench.ui.no-grant-was-made-for-ask-n', 'No grant was made for ask {n}', { n: i + 1 }));
                made.push({ id: g.id, place: p });
                issued ??= g.credential ? { principal: g.principal, credential: g.credential } : null;
            }
            const ids = made.map(m => m.id);
            // A change proposal: each copy over its file, a compare-and-set on the version it was made from (all or none).
            const written = changes.length ? await applyChanges(files, changePaths(files, address, task), versionOf) : [];
            const at = Date.now();
            // A change is done once it is written; a proposal that asks is approved, and its work is to do.
            const closes = written.length && !asks.length;
            try {
                await call(route, { method: 'PATCH', headers: { 'if-match': etag }, body: JSON.stringify({ doc: { status: closes ? 'done' : 'todo', approvedBy: me, approvedAt: at, ...(closes ? { closedAt: at } : {}), ...(ids.length ? { grants: ids } : {}) } }) });
            }
            catch (e) {
                await revertChanges(files, written);
                throw e;
            }
            setMessage({ tone: 'ok', text: written.length ? l10n('workbench.ui.approved-count-files-changed', 'Approved: {count, plural, one {# file changed} other {# files changed}} ({files})', { count: written.length, files: list(written.map(w => w.file)) }) : made.length ? l10n('workbench.ui.approved-count-grants-made-ids', 'Approved: {count} grants made ({ids})', { count: made.length, ids: list(made.map(m => m.id)) }) : l10n('workbench.ui.approved-it-asked-for-no-grant', 'Approved: it asked for no grant'), issued });
            router.refresh();
        }
        catch (e) {
            // All or nothing: a grant made for an approval that was not written is taken back.
            for (const { id, place } of made)
                await (place.via === 'host' ? call(`/devices/grants/${encodeURIComponent(id)}`, { method: 'DELETE' })
                    : place.via === 'link' ? call(`/platform/v1/hosts/${encodeURIComponent(place.host)}/call`, { method: 'POST', body: JSON.stringify({ method: 'revoke', args: { id } }) })
                        : call(`/platform/v1/standing-grants/${encodeURIComponent(id)}`, { method: 'DELETE' })).catch(() => { });
            setMessage({ tone: 'bad', text: made.length ? l10n('workbench.ui.not-approved-message-the-grants-made', 'Not approved: {message} (the grants made were revoked)', { message: e.message }) : l10n('workbench.ui.not-approved-message', 'Not approved: {message}', { message: e.message }) });
        }
        finally {
            setBusy(null);
        }
    }
    async function decline() {
        setBusy('decline');
        setMessage(null);
        try {
            await call(route, { method: 'PATCH', headers: { 'if-match': etag }, body: JSON.stringify({ doc: { status: DECLINED } }) });
            router.refresh();
        }
        catch (e) {
            setMessage({ tone: 'bad', text: l10n('workbench.ui.not-declined-message', 'Not declined: {message}', { message: e.message }) });
        }
        finally {
            setBusy(null);
        }
    }
    const state = approved ? l10n('workbench.ui.approved-by-who-at-when', 'Approved by {who} at {when}', { who: task.approvedBy, when: when(task.approvedAt) })
        : declined ? l10n('workbench.ui.declined', 'Declined')
            : expired ? l10n('workbench.ui.expired-not-offered', 'Expired: not offered')
                : proposed ? (task.expires ? l10n('workbench.ui.proposed-offered-until-when', 'Proposed: offered until {when}', { when: when(task.expires) }) : l10n('workbench.ui.proposed-waiting-for-your-decision', 'Proposed: waiting for your decision'))
                    : task.status;
    const physical = asks.some(a => { try {
        return grantKind(askScope(a, address)) === 'unit';
    }
    catch {
        return false;
    } });
    return h('section', { 'aria-label': l10n('workbench.ui.review-the-proposal', 'Review the proposal'), className: 'mb-6 flex flex-col gap-4 rounded-2xl border border-line px-4 py-4', 'data-proposal-review': task.status, 'data-expired': expired ? '' : undefined },
        h('div', { className: 'flex flex-wrap items-baseline gap-2' },
            h('h2', { className: 'text-base font-medium text-text-strong' }, l10n('workbench.ui.proposal-by-who', 'A proposal by {who}', { who: grantee })),
            h('span', { className: 'text-sm text-muted', 'data-proposal-state': '' }, state)),
        physical && proposed && !expired
            // i18n-ignore: a physical-safety message is shown word for word in English (docs/regions.md § labels)
            ? h('p', { role: 'note', lang: 'en', className: 'rounded-xl border border-warn/40 bg-warn/5 px-3 py-2 text-sm', 'data-safety': '' }, 'Safety (shown in English): approving lets the agent move real hardware without asking again, within these bounds, until they end. The sketch is a simulation: the real machine can differ from it. Before you approve, make sure the work area is clear and the stock is held.')
            : null,
        changes.length ? h(ChangeReview, { files, path, onReview: setChangeReview }) : null,
        !changes.length || task.sketch ? h('section', { 'aria-label': l10n('workbench.ui.the-sketch', 'The sketch') },
            h('h3', { className: 'mb-2 text-sm font-medium text-text-strong' }, l10n('workbench.ui.the-sketch', 'The sketch')),
            h(Sketch, { sketch, sketchAddress, actual, open })) : null,
        h('section', { 'aria-label': l10n('workbench.ui.what-it-asks', 'What it asks') },
            h('h3', { className: 'mb-2 text-sm font-medium text-text-strong' }, l10n('workbench.ui.what-it-asks', 'What it asks')),
            asks.length ? h('ol', { className: 'flex flex-col gap-2' }, ...asks.map((a, i) => {
                const id = approved ? task.grants?.[i] : null, g = id && held ? held.find(x => x.id === id) : null;
                const drift = g && !grantMatchesAsk(g, a, { task: address, principal: granteeOf(task) });
                return h('li', { key: i, className: 'rounded-xl border border-line px-3 py-2 text-sm', 'data-ask': i + 1 },
                    h('p', { className: 'text-text-strong', title: scopeText(a, address) }, askWords(a, { task: address, who: grantee })),
                    a.note ? h('p', { className: 'text-xs text-muted' }, a.note) : null,
                    id ? h('p', { className: 'text-xs text-muted', 'data-grant': id }, held && !g ? l10n('workbench.ui.grant-id-is-not-among-the-grants-this', 'Grant {id} is not among the grants this page reads (it was revoked, or another host keeps it)', { id }) : l10n('workbench.ui.granted-as-id', 'Granted as {id}', { id })) : null,
                    drift ? h('p', { role: 'status', className: 'text-xs text-warn', 'data-drift': '' }, l10n('workbench.ui.this-ask-changed-after-approval-the', 'This ask changed after approval: the grant holds what was approved, not what the file says now')) : null);
            })) : h('p', { className: 'text-sm text-muted' }, l10n('workbench.ui.it-asks-for-no-authority', 'It asks for no authority'))),
        actual?.run && sketch?.run ? h(Comparison, { sketch, actual }) : actual?.error ? h('p', { role: 'status', className: 'text-sm text-bad' }, l10n('workbench.ui.the-run-path-does-not-read-error', 'The run {path} does not read: {error}', { path: actual.path, error: actual.error })) : null,
        message ? h('div', { role: 'status', className: `rounded-xl px-3 py-2 text-sm ${message.tone === 'bad' ? 'bg-bad/5 text-bad' : 'bg-good/5 text-text'}`, 'data-review-message': message.tone },
            message.text,
            message.issued ? h('p', { className: 'mt-1 text-xs' }, l10n('workbench.ui.a-credential-for-principal-was-issued', 'A credential for {principal} was issued; it is shown once:', { principal: message.issued.principal }), ' ', h('code', { className: 'select-all' }, message.issued.credential)) : null) : null,
        proposed ? h('div', { className: 'flex flex-wrap items-center gap-3' },
            h(Button, { size: 'sm', disabled: !!why || busy !== null, onClick: approve }, busy === 'approve' ? l10n('workbench.ui.approving', 'Approving…') : l10n('workbench.ui.approve', 'Approve')),
            h(Button, { size: 'sm', variant: 'secondary', disabled: !writable || busy !== null, onClick: decline }, busy === 'decline' ? l10n('workbench.ui.declining', 'Declining…') : l10n('workbench.ui.decline', 'Decline')),
            why ? h('p', { className: 'text-xs text-muted', 'data-approve-unavailable': '' }, why) : null) : null);
}
