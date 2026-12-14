/**
 * Keyboard-driven Operator Factory Video Review UI (`factory-video-review.js`).
 *
 * Mounts cleanly inside the CommandAGI Workbench review surface or a standalone local preview.
 * - Dual-camera viewer (overview + fixture view toggle, synced PTS ruler with rational time base)
 * - Clickable evidence verbs in captions highlighting frame region & linked 3D feature ID
 * - Keyboard review shortcuts:
 *     `n`   next uncertain/pending span
 *     `,`   step frame -1
 *     `.`   step frame +1
 *     `[`   retime active span start_pts to playhead
 *     `]`   retime active span end_pts_exclusive to playhead
 *     `a`   accept span
 *     `c`   correct span (opens inline caption/outcome composer)
 *     `r`   reject span
 *     `u`   reopen span
 * - Persists revisions via `core/packages/domain/world/annotations.js` JSONL records across reload
 * - One-click export of `events.jsonl`, `captions.vtt`, `captions.srt`, and `dataset_card.md`
 */
import { h, button, download } from '../dom.js';
import { parseAnnotationsJsonl, serializeAnnotationsJsonl } from '../annotations.js';
import {
    applyDualCameraEvidence,
    createFactoryEvent,
    exportReviewedDataset,
    factoryOverlaysFromRecords,
    parseCaptionVerbs,
    ptsToSeconds,
    retimeEvent,
    reviewTransition,
    secondsToPts,
    toAnnotationRecords,
} from '../../../domain/world/factory-video.js';

export const SHORTCUTS = Object.freeze({
    n: 'Next uncertain span',
    ',': 'Step frame -1',
    '.': 'Step frame +1',
    '[': 'Retime start to playhead',
    ']': 'Retime end to playhead',
    a: 'Accept span',
    c: 'Correct span',
    r: 'Reject span',
    u: 'Reopen span',
});

const STYLES = `
.fvr-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #e6e8ec;
  background: #121418;
  border: 1px solid #262b34;
  border-radius: 8px;
  padding: 12px;
  outline: none;
}
.fvr-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fvr-group { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.fvr-badge {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 4px;
  background: #1e232c;
  border: 1px solid #303744;
  color: #c7d0dd;
}
.fvr-badge.is-unknown { background: #362912; border-color: #8a641b; color: #f6c96c; }
.fvr-badge.is-failed { background: #3a171b; border-color: #9e2f3c; color: #ff8e99; }
.fvr-badge.is-succeeded { background: #143222; border-color: #2c7a4f; color: #7ae2a6; }
.fvr-badge.is-rejected { background: #2d1b2e; border-color: #79427d; color: #e2a4e8; }
.fvr-btn {
  font-size: 12px;
  padding: 5px 10px;
  border-radius: 5px;
  border: 1px solid #343c4a;
  background: #1b2028;
  color: #e6e8ec;
  cursor: pointer;
}
.fvr-btn:hover { background: #252c38; }
.fvr-btn.is-active { background: #264873; border-color: #4f87cc; color: #ffffff; }
.fvr-btn.is-primary { background: #225f3f; border-color: #369362; color: #ffffff; }
.fvr-btn.is-danger { background: #642129; border-color: #a63a47; color: #ffffff; }
.fvr-viewports {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px;
}
.fvr-cam {
  position: relative;
  background: #0b0d10;
  border: 1px solid #2a303b;
  border-radius: 6px;
  overflow: hidden;
  min-height: 180px;
}
.fvr-cam.is-hidden { display: none; }
.fvr-cam-head {
  display: flex;
  justify-content: space-between;
  padding: 5px 8px;
  font-size: 11px;
  background: rgba(18, 20, 24, 0.85);
  border-bottom: 1px solid #262b34;
}
.fvr-cam-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #0d1015;
}
.fvr-cam-stage video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.fvr-roi {
  position: absolute;
  border: 2px solid #f5b942;
  background: rgba(245, 185, 66, 0.16);
  pointer-events: none;
  box-sizing: border-box;
}
.fvr-caption-box {
  padding: 10px 12px;
  background: #171b22;
  border: 1px solid #2b323e;
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fvr-caption-line {
  font-size: 14px;
  line-height: 1.5;
}
.fvr-verb {
  display: inline;
  padding: 1px 4px;
  margin: 0 1px;
  border-radius: 3px;
  border: 1px solid #4c78b3;
  background: rgba(76, 120, 179, 0.18);
  color: #9dc5ff;
  cursor: pointer;
  font: inherit;
}
.fvr-verb.is-selected {
  background: #33639f;
  color: #ffffff;
}
.fvr-ruler {
  position: relative;
  height: 44px;
  background: #0e1116;
  border: 1px solid #2a303b;
  border-radius: 6px;
  overflow: hidden;
  cursor: pointer;
}
.fvr-span {
  position: absolute;
  top: 8px;
  height: 28px;
  border-radius: 4px;
  border: 1px solid #4c586b;
  background: rgba(93, 122, 166, 0.35);
  font-size: 11px;
  color: #e6e8ec;
  padding: 0 5px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
}
.fvr-span.is-active { outline: 2px solid #ffffff; }
.fvr-span.is-unknown { background: rgba(214, 151, 36, 0.38); border-color: #d69724; }
.fvr-span.is-failed { background: rgba(196, 55, 72, 0.42); border-color: #c43748; }
.fvr-span.is-succeeded { background: rgba(45, 148, 92, 0.38); border-color: #2d945c; }
.fvr-span.is-rejected { background: rgba(128, 72, 138, 0.3); border-style: dashed; opacity: 0.7; }
.fvr-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: #ff5b5b;
  pointer-events: none;
}
.fvr-composer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 5px;
  background: #101319;
  border: 1px solid #394457;
}
.fvr-composer input, .fvr-composer select, .fvr-composer textarea {
  background: #191e26;
  color: #e6e8ec;
  border: 1px solid #353e4e;
  border-radius: 4px;
  padding: 5px 7px;
  font: inherit;
  font-size: 12px;
}
.fvr-status {
  font-size: 12px;
  color: #9fb0c9;
  min-height: 18px;
}
.fvr-status.is-error { color: #ff8e99; }
.fvr-evidence {
  font-size: 12px;
  color: #b7c2d4;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.fvr-shortcuts {
  font-size: 11px;
  color: #7d899d;
}
`;

function ensureStyles() {
    if (typeof document === 'undefined' || !document.head)
        return;
    if (document.getElementById('fvr-styles'))
        return;
    const style = document.createElement('style');
    style.id = 'fvr-styles';
    style.textContent = STYLES;
    document.head.append(style);
}

function defaultStorage(storageKey) {
    return {
        load() {
            if (!storageKey || typeof localStorage === 'undefined')
                return '';
            try { return localStorage.getItem(storageKey) ?? ''; }
            catch { return ''; }
        },
        save(jsonl) {
            if (!storageKey || typeof localStorage === 'undefined')
                return;
            try { localStorage.setItem(storageKey, jsonl); }
            catch { /* storage unavailable */ }
        },
    };
}

function isEditableTarget(el) {
    if (!el || typeof el !== 'object')
        return false;
    const tag = String(el.tagName ?? '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/**
 * Mount the operator factory-video review surface inside `container`.
 */
export function mountFactoryVideoReview(container, options = {}) {
    if (!container)
        throw Error('mountFactoryVideoReview requires a container element');
    ensureStyles();

    const actor = options.actor ?? 'person:operator-1';
    const cameras = {
        overview: {
            id: options.cameras?.overview?.id ?? 'overview',
            label: options.cameras?.overview?.label ?? 'Overview Camera',
            src: options.cameras?.overview?.src ?? '',
            fps: options.cameras?.overview?.fps ?? 30,
            timeBase: options.cameras?.overview?.timeBase ?? [1, 1000],
        },
        fixture: {
            id: options.cameras?.fixture?.id ?? 'fixture',
            label: options.cameras?.fixture?.label ?? 'Fixture Close-up Camera',
            src: options.cameras?.fixture?.src ?? '',
            fps: options.cameras?.fixture?.fps ?? 30,
            timeBase: options.cameras?.fixture?.timeBase ?? [1, 1000],
        },
    };
    const fps = options.fps ?? cameras.overview.fps ?? 30;
    const timeBase = options.timeBase ?? cameras.overview.timeBase ?? [1, 1000];
    const storage = options.storage ?? defaultStorage(options.storageKey ?? null);
    const secondViewProvider = options.secondViewEvidenceByEventId ?? null;
    const onSelectFeature3d = options.onSelectFeature3d ?? null;
    const onExport = options.onExport ?? null;

    let events = (options.events ?? []).map(ev =>
        ev?.schema === 'factory-event/v1' ? structuredClone(ev) : createFactoryEvent(ev)
    );
    let annotationRecords = [];

    // Restore persisted annotation revisions from `annotations.js` JSONL on mount.
    const persistedRaw = storage?.load?.();
    if (typeof persistedRaw === 'string' && persistedRaw.trim()) {
        annotationRecords = parseAnnotationsJsonl(persistedRaw);
        const overlays = factoryOverlaysFromRecords(annotationRecords);
        const byEventId = new Map(overlays.map(o => [o.event_id, o]));
        events = events.map(ev => {
            const ov = byEventId.get(ev.id);
            if (!ov)
                return ev;
            const merged = structuredClone(ev);
            merged.caption = ov.caption;
            merged.outcome = ov.outcome;
            merged.reason = ov.reason;
            merged.evidence_mode = ov.evidence_mode;
            merged.interval = structuredClone(ov.interval);
            merged.review.status = ov.review_status;
            if (ov.feature_3d && !merged.feature_3d)
                merged.feature_3d = structuredClone(ov.feature_3d);
            return merged;
        });
    }

    const durationS = Math.max(
        options.durationS ?? 0,
        ...events.map(e => ptsToSeconds(e.interval.end_pts_exclusive, e.interval.time_base)),
        10,
    );

    const state = {
        cameraMode: options.initialCameraMode ?? 'dual', // 'overview' | 'fixture' | 'dual'
        activeEventId: events[0]?.id ?? null,
        playheadPts: events[0]?.interval.start_pts ?? 0,
        selectedVerbIndex: null,
        selectedEvidence: null,
        editing: false,
        statusMessage: '',
        statusError: false,
        lastExport: null,
    };

    const getActiveEvent = () => events.find(e => e.id === state.activeEventId) ?? events[0] ?? null;

    let persistQueue = Promise.resolve();
    function persistAllAnnotations() {
        persistQueue = persistQueue.then(async () => {
            const built = [];
            for (const ev of events) {
                const { records } = await toAnnotationRecords(ev, {
                    reviewer: actor,
                    fps,
                });
                built.push(...records);
            }
            annotationRecords = built;
            const jsonl = serializeAnnotationsJsonl(built);
            await storage?.save?.(jsonl);
            return built;
        });
        return persistQueue;
    }

    const root = h('section', {
        class: 'fvr-root',
        tabIndex: 0,
        'data-testid': 'factory-video-review',
        'aria-label': 'Factory Video Review',
    });

    const headerBar = h('div', { class: 'fvr-bar' });
    const viewportGrid = h('div', { class: 'fvr-viewports' });
    const captionBox = h('div', { class: 'fvr-caption-box' });
    const rulerBox = h('div', { class: 'fvr-ruler', 'data-testid': 'fvr-ruler' });
    const actionBar = h('div', { class: 'fvr-bar' });
    const composerHost = h('div');
    const statusLine = h('div', { class: 'fvr-status', role: 'status', 'data-testid': 'fvr-status' });
    const shortcutsLine = h('div', { class: 'fvr-shortcuts' },
        Object.entries(SHORTCUTS).map(([k, desc]) => `[${k}] ${desc}`).join(' · ')
    );

    // Camera elements kept stable so playback & seeks stay smooth.
    const camNodes = {};
    for (const key of ['overview', 'fixture']) {
        const cam = cameras[key];
        const videoEl = h('video', {
            src: cam.src || undefined,
            muted: true,
            playsInline: true,
            preload: 'metadata',
            'data-camera': key,
        });
        const roiEl = h('div', { class: 'fvr-roi', style: { display: 'none' }, 'data-roi': key });
        const metaEl = h('span', { 'data-cam-meta': key }, `${cam.fps} fps · tb ${cam.timeBase[0]}/${cam.timeBase[1]}`);
        const card = h('div', { class: 'fvr-cam', 'data-cam-pane': key },
            h('div', { class: 'fvr-cam-head' }, h('strong', {}, cam.label), metaEl),
            h('div', { class: 'fvr-cam-stage' }, videoEl, roiEl)
        );
        camNodes[key] = { card, videoEl, roiEl, metaEl };
        viewportGrid.append(card);
    }

    root.append(headerBar, viewportGrid, captionBox, rulerBox, actionBar, composerHost, statusLine, shortcutsLine);
    container.replaceChildren(root);

    function setStatus(msg, isError = false) {
        state.statusMessage = msg;
        state.statusError = isError;
        statusLine.textContent = msg;
        statusLine.classList.toggle('is-error', isError);
    }

    function syncVideosToPlayhead() {
        const sec = ptsToSeconds(state.playheadPts, timeBase);
        for (const key of ['overview', 'fixture']) {
            const v = camNodes[key].videoEl;
            try {
                if (typeof v.currentTime === 'number' && Math.abs((v.currentTime || 0) - sec) > 0.005)
                    v.currentTime = sec;
            } catch { /* jsdom media stub */ }
        }
    }

    function updateRoiOverlays() {
        const ev = getActiveEvent();
        const activeEvidence = state.selectedEvidence ?? ev?.evidence?.find(e => e.bbox) ?? null;
        for (const key of ['overview', 'fixture']) {
            const roiEl = camNodes[key].roiEl;
            const match = activeEvidence?.bbox && (!activeEvidence.stream || activeEvidence.stream === key || activeEvidence.stream === cameras[key].id || state.cameraMode !== 'dual');
            if (match && activeEvidence.bbox) {
                Object.assign(roiEl.style, {
                    display: 'block',
                    left: `${(activeEvidence.bbox.x * 100).toFixed(2)}%`,
                    top: `${(activeEvidence.bbox.y * 100).toFixed(2)}%`,
                    width: `${(activeEvidence.bbox.w * 100).toFixed(2)}%`,
                    height: `${(activeEvidence.bbox.h * 100).toFixed(2)}%`,
                });
                roiEl.dataset.source = activeEvidence.source;
            } else {
                roiEl.style.display = 'none';
            }
        }
    }

    function selectEvent(id) {
        const found = events.find(e => e.id === id);
        if (!found)
            return null;
        state.activeEventId = found.id;
        state.playheadPts = found.interval.start_pts;
        state.selectedVerbIndex = null;
        state.selectedEvidence = found.evidence.find(e => e.bbox) ?? found.evidence[0] ?? null;
        state.editing = false;
        syncVideosToPlayhead();
        render();
        return found;
    }

    function nextUncertain() {
        if (!events.length)
            return null;
        const idx = events.findIndex(e => e.id === state.activeEventId);
        const isUncertain = e => e.outcome === 'unknown' || e.review.status === 'pending';
        for (let step = 1; step <= events.length; step++) {
            const cand = events[(idx + step + events.length) % events.length];
            if (isUncertain(cand)) {
                selectEvent(cand.id);
                setStatus(`Jumped to uncertain/pending span: ${cand.id} (${cand.outcome}/${cand.reason})`);
                return cand;
            }
        }
        setStatus('No remaining uncertain or pending spans.');
        return null;
    }

    function stepFrame(delta) {
        const stepPts = Math.max(1, Math.round(secondsToPts(1 / fps, timeBase)));
        const maxPts = secondsToPts(durationS, timeBase);
        state.playheadPts = Math.max(0, Math.min(maxPts, state.playheadPts + delta * stepPts));
        syncVideosToPlayhead();
        setStatus(`Playhead: pts=${state.playheadPts} (${ptsToSeconds(state.playheadPts, timeBase).toFixed(3)}s, frame ${Math.round(ptsToSeconds(state.playheadPts, timeBase) * fps)})`);
        render();
        return state.playheadPts;
    }

    async function replaceEvent(updated, message) {
        events = events.map(e => (e.id === updated.id ? updated : e));
        await persistAllAnnotations();
        setStatus(message);
        render();
        return updated;
    }

    async function retimeStart() {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const nextStart = Math.min(state.playheadPts, ev.interval.end_pts_exclusive - 1);
            const updated = retimeEvent(ev, { start_pts: nextStart, actor });
            return await replaceEvent(updated, `Retimed start_pts -> ${updated.interval.start_pts}`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function retimeEnd() {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const nextEnd = Math.max(state.playheadPts, ev.interval.start_pts + 1);
            const updated = retimeEvent(ev, { end_pts_exclusive: nextEnd, actor });
            return await replaceEvent(updated, `Retimed end_pts_exclusive -> ${updated.interval.end_pts_exclusive}`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function accept() {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const updated = reviewTransition(ev, { op: 'accept', actor });
            return await replaceEvent(updated, `Accepted ${updated.id} (v${updated.review.version})`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function correct(patch) {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const updated = reviewTransition(ev, { op: 'correct', actor, ...patch });
            state.editing = false;
            return await replaceEvent(updated, `Corrected ${updated.id} (v${updated.review.version})`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function reject(reason = 'unsupported_claim') {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const updated = reviewTransition(ev, { op: 'reject', actor, reason });
            state.editing = false;
            return await replaceEvent(updated, `Rejected ${updated.id} (${reason}, v${updated.review.version})`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function reopen() {
        const ev = getActiveEvent();
        if (!ev) return null;
        try {
            const updated = reviewTransition(ev, { op: 'reopen', actor });
            return await replaceEvent(updated, `Reopened ${updated.id} (v${updated.review.version})`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    async function revealSecondView(eventId = state.activeEventId) {
        const ev = events.find(e => e.id === eventId) ?? getActiveEvent();
        if (!ev) return null;
        const secondEv = typeof secondViewProvider === 'function'
            ? await secondViewProvider(ev)
            : secondViewProvider?.[ev.id] ?? null;
        if (!secondEv) {
            setStatus(`No second-camera or machine-io evidence available for ${ev.id}.`, true);
            return null;
        }
        try {
            state.cameraMode = 'dual';
            const updated = applyDualCameraEvidence(ev, secondEv, { actor: 'system:dual-camera-reveal' });
            state.selectedEvidence = updated.evidence[updated.evidence.length - 1] ?? null;
            return await replaceEvent(updated, `Dual-camera/telemetry evidence applied to ${updated.id}: outcome=${updated.outcome} (${updated.reason})`);
        } catch (err) {
            setStatus(err.message, true);
            return null;
        }
    }

    function toggleCameraMode(mode) {
        if (!['overview', 'fixture', 'dual'].includes(mode))
            return;
        state.cameraMode = mode;
        render();
    }

    function exportDataset() {
        const exported = exportReviewedDataset({
            events,
            clipMeta: options.clipMeta ?? {
                run_id: events[0]?.run_id ?? 'example-run',
                design_revision: events[0]?.design_revision ?? 'rev-1',
                reality: events[0]?.reality ?? 'simulation',
                fps,
                time_base: timeBase,
                duration_s: Number(durationS.toFixed(3)),
            },
            coordinateTransform: options.coordinateTransform,
            license: options.license,
            stationMapping: options.stationMapping,
        });
        state.lastExport = exported;
        if (options.triggerBrowserDownload) {
            download('events.jsonl', exported.eventsJsonl, 'application/x-ndjson');
            download('captions.vtt', exported.captionsVtt, 'text/vtt');
            download('dataset_card.md', exported.datasetCardMd, 'text/markdown');
        }
        onExport?.(exported);
        setStatus(`Exported ${exported.manifest.counts.total} events (${exported.manifest.subtitle_count} visible subtitles, privileged labels separated).`);
        return exported;
    }

    function render() {
        const ev = getActiveEvent();
        const counts = {
            pending: events.filter(e => e.review.status === 'pending').length,
            uncertain: events.filter(e => e.outcome === 'unknown').length,
            accepted: events.filter(e => e.review.status === 'accepted').length,
            corrected: events.filter(e => e.review.status === 'corrected').length,
            rejected: events.filter(e => e.review.status === 'rejected').length,
        };

        headerBar.replaceChildren(
            h('div', { class: 'fvr-group' },
                h('span', { class: 'fvr-badge' }, `run: ${ev?.run_id ?? '—'}`),
                h('span', { class: 'fvr-badge' }, `design: ${ev?.design_revision ?? '—'}`),
                h('span', { class: 'fvr-badge' }, `station: ${ev?.station_id ?? '—'}`),
                h('span', { class: 'fvr-badge' }, `reality: ${ev?.reality ?? '—'}`),
                h('span', { class: 'fvr-badge', 'data-testid': 'fvr-counts' },
                    `pending ${counts.pending} · uncertain ${counts.uncertain} · accepted ${counts.accepted} · corrected ${counts.corrected} · rejected ${counts.rejected}`)
            ),
            h('div', { class: 'fvr-group' },
                button('Overview', () => toggleCameraMode('overview'), { class: `fvr-btn ${state.cameraMode === 'overview' ? 'is-active' : ''}`, 'data-cam-mode': 'overview' }),
                button('Fixture', () => toggleCameraMode('fixture'), { class: `fvr-btn ${state.cameraMode === 'fixture' ? 'is-active' : ''}`, 'data-cam-mode': 'fixture' }),
                button('Dual View', () => toggleCameraMode('dual'), { class: `fvr-btn ${state.cameraMode === 'dual' ? 'is-active' : ''}`, 'data-cam-mode': 'dual' }),
                button('Reveal Fixture / IO', () => void revealSecondView(), { class: 'fvr-btn', 'data-testid': 'fvr-reveal-second-view' }),
                button('Export Dataset', () => exportDataset(), { class: 'fvr-btn is-primary', 'data-testid': 'fvr-export' })
            )
        );

        camNodes.overview.card.classList.toggle('is-hidden', state.cameraMode === 'fixture');
        camNodes.fixture.card.classList.toggle('is-hidden', state.cameraMode === 'overview');

        // Caption & clickable evidence verbs
        captionBox.replaceChildren();
        if (ev) {
            const tokens = parseCaptionVerbs(ev);
            const captionLine = h('div', { class: 'fvr-caption-line', 'data-testid': 'fvr-caption' });
            tokens.forEach((tok, idx) => {
                if (tok.kind === 'verb') {
                    captionLine.append(h('button', {
                        type: 'button',
                        class: `fvr-verb ${state.selectedVerbIndex === idx ? 'is-selected' : ''}`,
                        'data-verb': tok.verb,
                        'data-evidence-index': String(tok.evidenceIndex),
                        onClick: () => {
                            state.selectedVerbIndex = idx;
                            state.selectedEvidence = tok.evidence ?? ev.evidence[0] ?? null;
                            if (state.selectedEvidence && Number.isFinite(state.selectedEvidence.pts)) {
                                state.playheadPts = state.selectedEvidence.pts;
                                syncVideosToPlayhead();
                            }
                            if (ev.feature_3d)
                                onSelectFeature3d?.(ev.feature_3d, ev);
                            setStatus(`Evidence for "${tok.text}": stream=${state.selectedEvidence?.stream ?? ev.camera_id}, source=${state.selectedEvidence?.source ?? 'n/a'}, 3D=${ev.feature_3d?.bodyId ?? ev.target}`);
                            render();
                        },
                    }, tok.text));
                } else {
                    captionLine.append(document.createTextNode(tok.text));
                }
            });

            const secStart = ptsToSeconds(ev.interval.start_pts, ev.interval.time_base);
            const secEnd = ptsToSeconds(ev.interval.end_pts_exclusive, ev.interval.time_base);
            const evBadges = h('div', { class: 'fvr-group' },
                h('span', { class: `fvr-badge is-${ev.outcome}`, 'data-testid': 'fvr-outcome' }, `outcome: ${ev.outcome}`),
                h('span', { class: 'fvr-badge', 'data-testid': 'fvr-reason' }, `reason: ${ev.reason}`),
                h('span', { class: 'fvr-badge', 'data-testid': 'fvr-mode' }, `mode: ${ev.evidence_mode}`),
                h('span', { class: `fvr-badge ${ev.review.status === 'rejected' ? 'is-rejected' : ''}`, 'data-testid': 'fvr-review-status' }, `review: ${ev.review.status} v${ev.review.version}`),
                h('span', { class: 'fvr-badge', 'data-testid': 'fvr-interval' }, `pts ${ev.interval.start_pts}..${ev.interval.end_pts_exclusive} (${secStart.toFixed(2)}s–${secEnd.toFixed(2)}s)`)
            );

            const evidenceSummary = h('div', { class: 'fvr-evidence', 'data-testid': 'fvr-evidence-summary' },
                state.selectedEvidence
                    ? `Active evidence: stream=${state.selectedEvidence.stream} · pts=${state.selectedEvidence.pts} · source=${state.selectedEvidence.source}${state.selectedEvidence.bbox ? ` · bbox=[${state.selectedEvidence.bbox.x.toFixed(2)},${state.selectedEvidence.bbox.y.toFixed(2)},${state.selectedEvidence.bbox.w.toFixed(2)},${state.selectedEvidence.bbox.h.toFixed(2)}]` : ''}`
                    : 'No frame evidence attached.',
                ev.feature_3d
                    ? button(`3D: ${ev.feature_3d.bodyId} (${ev.feature_3d.partName})`, () => onSelectFeature3d?.(ev.feature_3d, ev), { class: 'fvr-btn', 'data-testid': 'fvr-3d-link' })
                    : null
            );
            captionBox.append(evBadges, captionLine, evidenceSummary);
        }

        // PTS Ruler
        rulerBox.replaceChildren();
        for (const item of events) {
            const s = ptsToSeconds(item.interval.start_pts, item.interval.time_base);
            const e = ptsToSeconds(item.interval.end_pts_exclusive, item.interval.time_base);
            const leftPct = Math.max(0, Math.min(100, (s / durationS) * 100));
            const widthPct = Math.max(2, Math.min(100 - leftPct, ((e - s) / durationS) * 100));
            rulerBox.append(h('button', {
                type: 'button',
                class: `fvr-span is-${item.outcome} ${item.review.status === 'rejected' ? 'is-rejected' : ''} ${item.id === state.activeEventId ? 'is-active' : ''}`,
                style: { left: `${leftPct}%`, width: `${widthPct}%` },
                'data-event-id': item.id,
                onClick: () => selectEvent(item.id),
            }, `${item.action}:${item.outcome}`));
        }
        const playheadSec = ptsToSeconds(state.playheadPts, timeBase);
        rulerBox.append(h('div', {
            class: 'fvr-playhead',
            style: { left: `${Math.max(0, Math.min(100, (playheadSec / durationS) * 100))}%` },
            'data-testid': 'fvr-playhead',
        }));

        // Action Bar
        actionBar.replaceChildren(
            h('div', { class: 'fvr-group' },
                button('Next Uncertain (n)', () => nextUncertain(), { class: 'fvr-btn', 'data-action': 'next' }),
                button('-1f (,)', () => stepFrame(-1), { class: 'fvr-btn', 'data-action': 'step-back' }),
                button('+1f (.)', () => stepFrame(1), { class: 'fvr-btn', 'data-action': 'step-fwd' }),
                button('Set Start ([)', () => void retimeStart(), { class: 'fvr-btn', 'data-action': 'retime-start' }),
                button('Set End (])', () => void retimeEnd(), { class: 'fvr-btn', 'data-action': 'retime-end' })
            ),
            h('div', { class: 'fvr-group' },
                button('Accept (a)', () => void accept(), { class: 'fvr-btn is-primary', 'data-action': 'accept' }),
                button('Correct (c)', () => { state.editing = true; render(); }, { class: 'fvr-btn', 'data-action': 'correct' }),
                button('Reject (r)', () => void reject(), { class: 'fvr-btn is-danger', 'data-action': 'reject' }),
                button('Reopen (u)', () => void reopen(), { class: 'fvr-btn', 'data-action': 'reopen' })
            )
        );

        // Inline Correction Composer
        composerHost.replaceChildren();
        if (state.editing && ev) {
            const captionInput = h('textarea', {
                rows: 2,
                value: ev.caption,
                'data-testid': 'fvr-edit-caption',
                'aria-label': 'Corrected caption',
            });
            captionInput.value = ev.caption;
            const outcomeSelect = h('select', { 'data-testid': 'fvr-edit-outcome', 'aria-label': 'Outcome' },
                ['succeeded', 'failed', 'unknown'].map(o => h('option', { value: o, selected: o === ev.outcome }, o))
            );
            const reasonInput = h('input', {
                type: 'text',
                value: ev.reason,
                'data-testid': 'fvr-edit-reason',
                'aria-label': 'Reason',
            });
            const saveCorrection = () => void correct({
                caption: captionInput.value,
                outcome: outcomeSelect.value,
                reason: reasonInput.value,
            });
            captionInput.addEventListener('keydown', e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    saveCorrection();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    state.editing = false;
                    render();
                }
            });
            composerHost.append(h('div', { class: 'fvr-composer', 'data-testid': 'fvr-composer' },
                captionInput,
                h('div', { class: 'fvr-group' },
                    outcomeSelect,
                    reasonInput,
                    button('Save Correction', saveCorrection, { class: 'fvr-btn is-primary', 'data-testid': 'fvr-save-correction' }),
                    button('Cancel', () => { state.editing = false; render(); }, { class: 'fvr-btn' })
                )
            ));
        }

        updateRoiOverlays();
    }

    const onKeyDown = e => {
        if (e.metaKey || e.ctrlKey || e.altKey)
            return;
        if (isEditableTarget(e.target))
            return;
        switch (e.key) {
            case 'n':
                e.preventDefault();
                nextUncertain();
                break;
            case ',':
                e.preventDefault();
                stepFrame(-1);
                break;
            case '.':
                e.preventDefault();
                stepFrame(1);
                break;
            case '[':
                e.preventDefault();
                void retimeStart();
                break;
            case ']':
                e.preventDefault();
                void retimeEnd();
                break;
            case 'a':
                e.preventDefault();
                void accept();
                break;
            case 'c':
                e.preventDefault();
                state.editing = true;
                render();
                break;
            case 'r':
                e.preventDefault();
                void reject();
                break;
            case 'u':
                e.preventDefault();
                void reopen();
                break;
            default:
                break;
        }
    };

    root.addEventListener('keydown', onKeyDown);
    render();

    return {
        root,
        destroy() {
            root.removeEventListener('keydown', onKeyDown);
            container.replaceChildren();
        },
        getState: () => ({ ...state }),
        getEvents: () => events.map(e => structuredClone(e)),
        getAnnotationRecords: () => annotationRecords.map(r => structuredClone(r)),
        flushPersistence: () => persistQueue,
        selectEvent,
        nextUncertain,
        stepFrame,
        retimeStart,
        retimeEnd,
        accept,
        correct,
        reject,
        reopen,
        revealSecondView,
        toggleCameraMode,
        exportDataset,
    };
}
