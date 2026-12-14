/**
 * Grounded factory video event schema (`factory-event/v1`), truthfulness rules,
 * dual-camera / telemetry evidence promotion, versioned review transitions,
 * `annotations.js` (`frame` + `3d` anchor) round-trip, and reviewed dataset export.
 *
 * Pure ESM: no DOM, no filesystem I/O.
 */
import {
    annotationId,
    annotationRecord,
    annotationsOf,
    anchorOf,
    anchorSummary,
    replyRecord,
    editRecord,
    withdrawRecord,
    reassignRecord,
} from './annotations.js';

export const FACTORY_EVENT_SCHEMA = 'factory-event/v1';

export const REALITIES = Object.freeze(['simulation', 'real', 'replay']);
export const OUTCOMES = Object.freeze(['succeeded', 'failed', 'unknown']);
export const EVIDENCE_MODES = Object.freeze(['video_only', 'adaptive_video_only', 'telemetry_assisted']);
export const REVIEW_STATUSES = Object.freeze(['pending', 'accepted', 'corrected', 'rejected']);
export const REVIEW_OPS = Object.freeze(['accept', 'correct', 'reject', 'reopen']);

export const VOCABULARY = Object.freeze({
    actors: Object.freeze(['g1', 'franka', 'operator', 'mill', 'vise', 'conveyor', 'amr', 'unknown']),
    actions: Object.freeze([
        'approach',
        'grasp',
        'lift',
        'transfer',
        'lower',
        'place',
        'release',
        'seat',
        'clamp',
        'unclamp',
        'door_open',
        'door_close',
        'machine_cycle',
        'inspect',
        'hold',
    ]),
    objects: Object.freeze(['blank', 'part', 'housing', 'fixture', 'vise', 'nest', 'rack', 'door', 'tray']),
    tools: Object.freeze(['gripper', 'parallel_jaw', 'suction', 'spindle', 'probe', 'none']),
    sources: Object.freeze(['infeed_nest', 'buffer_rack', 'fixture', 'vise', 'outfeed_tray', 'conveyor', 'dock', 'unknown']),
    destinations: Object.freeze(['infeed_nest', 'buffer_rack', 'fixture', 'vise', 'outfeed_tray', 'conveyor', 'chip_tray', 'pack_station', 'unknown']),
    stateChanges: Object.freeze([
        'blank_picked',
        'blank_released',
        'blank_seated',
        'blank_dropped',
        'blank_slipped',
        'grasp_lingering',
        'door_opened',
        'door_closed',
        'vise_clamped',
        'vise_unclamped',
        'cycle_started',
        'cycle_finished',
        'outcome_obscured',
        'none',
    ]),
    attempts: Object.freeze([
        'pick_attempt',
        'place_attempt',
        'release_attempt',
        'clamp_attempt',
        'door_actuation',
        'cycle_execution',
        'observation',
    ]),
    reasons: Object.freeze([
        'visible_confirmation',
        'multi_view_confirmed',
        'machine_io_confirmed',
        'occluded',
        'drop_out',
        'contact_slip',
        'lingering_grasp',
        'misaligned_pose',
        'no_blank_present',
        'missing_signal',
        'human_verified',
        'human_rejected',
        'unsupported_claim',
        'unknown',
    ]),
});

/** Evidence sources that can physically or multi-view justify a seating success assertion. */
export const PHYSICAL_SEATING_EVIDENCE_SOURCES = Object.freeze([
    'machine_io',
    'contact_sensor',
    'clamp_signal',
    'fixture_pose',
    'unobscured_fixture_view',
    'fixture_view',
    'multi_view',
    'multi_view_confirmed',
    'human_verified_fixture_view',
]);

/** Patterns that assert a blank/part physically seated. */
export const SEATING_CLAIM_PATTERNS = Object.freeze([
    /\b(?:the\s+)?(?:blank|part|workpiece|housing)\s+(?:is\s+|was\s+|has\s+)?seated\b/i,
    /\bseated\s+(?:in|on|inside|flush|securely|properly)\b/i,
    /\bsuccessfully\s+seated\b/i,
    /\bconfirmed\s+seated\b/i,
]);

export const OCCLUDED_SEATING_CAPTION = 'Placement attempted; final seating position is obscured in this view.';

/** Grounded verb lexicon used to highlight clickable evidence verbs in review UIs. */
export const GROUNDED_VERBS = Object.freeze([
    { verb: 'lowers', action: 'lower', evidenceKind: 'motion' },
    { verb: 'lowered', action: 'lower', evidenceKind: 'motion' },
    { verb: 'releases', action: 'release', evidenceKind: 'motion' },
    { verb: 'released', action: 'release', evidenceKind: 'motion' },
    { verb: 'places', action: 'place', evidenceKind: 'motion' },
    { verb: 'placed', action: 'place', evidenceKind: 'motion' },
    { verb: 'attempted', action: 'place', evidenceKind: 'attempt' },
    { verb: 'seated', action: 'seat', evidenceKind: 'seating' },
    { verb: 'obscured', action: 'place', evidenceKind: 'occlusion' },
    { verb: 'hidden', action: 'place', evidenceKind: 'occlusion' },
    { verb: 'clamped', action: 'clamp', evidenceKind: 'machine_io' },
    { verb: 'clamps', action: 'clamp', evidenceKind: 'machine_io' },
    { verb: 'opened', action: 'door_open', evidenceKind: 'motion' },
    { verb: 'closed', action: 'door_close', evidenceKind: 'motion' },
    { verb: 'slipped', action: 'place', evidenceKind: 'failure' },
    { verb: 'dropped', action: 'place', evidenceKind: 'failure' },
    { verb: 'grasped', action: 'grasp', evidenceKind: 'motion' },
    { verb: 'withdrew', action: 'release', evidenceKind: 'motion' },
    { verb: 'held', action: 'hold', evidenceKind: 'failure' },
]);

const clone = value => (value === undefined ? undefined : structuredClone(value));

const isFinitePos = n => Number.isFinite(n) && n > 0;
const isFiniteNonNeg = n => Number.isFinite(n) && n >= 0;

/** Validate a rational time base `[num, den]` with positive integers. */
export function isValidTimeBase(tb) {
    return Array.isArray(tb) && tb.length === 2 && Number.isInteger(tb[0]) && tb[0] > 0 && Number.isInteger(tb[1]) && tb[1] > 0;
}

/** Convert integer/numeric PTS in a rational `time_base = [num, den]` to seconds. */
export function ptsToSeconds(pts, timeBase = [1, 1000]) {
    if (!Number.isFinite(pts))
        throw Error('pts must be finite');
    if (!isValidTimeBase(timeBase))
        throw Error('time_base must be [positiveInt, positiveInt]');
    return (pts * timeBase[0]) / timeBase[1];
}

/** Convert seconds to rounded integer PTS in a rational `time_base = [num, den]`. */
export function secondsToPts(seconds, timeBase = [1, 1000]) {
    if (!Number.isFinite(seconds))
        throw Error('seconds must be finite');
    if (!isValidTimeBase(timeBase))
        throw Error('time_base must be [positiveInt, positiveInt]');
    return Math.round((seconds * timeBase[1]) / timeBase[0]);
}

/**
 * Align a source PTS to a common timeline using rational time base, clock offset, drift (ppm),
 * and playback rate. Never mutates the original recording authority; returns explicit alignment metadata.
 */
export function alignTimestamp(sourcePts, {
    timeBase = [1, 1000],
    offsetS = 0,
    driftPpm = 0,
    playbackRate = 1,
    sourceFps = 30,
    droppedFrames = 0,
} = {}) {
    if (!isFinitePos(playbackRate))
        throw Error('playbackRate must be positive');
    if (!isFinitePos(sourceFps))
        throw Error('sourceFps must be positive');
    const rawS = ptsToSeconds(sourcePts, timeBase);
    const driftFactor = 1 + (Number.isFinite(driftPpm) ? driftPpm : 0) * 1e-6;
    const alignedSeconds = (rawS * driftFactor) / playbackRate + (Number.isFinite(offsetS) ? offsetS : 0);
    const frameIndex = Math.max(0, Math.round(rawS * sourceFps));
    const baseUncertaintyMs = (1000 / sourceFps) * 0.5;
    const driftUncertaintyMs = Math.abs(rawS * (driftPpm * 1e-6)) * 1000;
    const dropUncertaintyMs = Math.max(0, droppedFrames) * (1000 / sourceFps);
    return {
        rawSeconds: rawS,
        alignedSeconds,
        frameIndex,
        uncertaintyMs: Number((baseUncertaintyMs + driftUncertaintyMs + dropUncertaintyMs).toFixed(3)),
    };
}

/** Format seconds into WebVTT timestamp `HH:MM:SS.mmm`. */
export function formatVttTime(seconds) {
    const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const totalMs = Math.round(clamped * 1000);
    const ms = totalMs % 1000;
    const totalS = Math.floor(totalMs / 1000);
    const s = totalS % 60;
    const totalM = Math.floor(totalS / 60);
    const m = totalM % 60;
    const h = Math.floor(totalM / 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

/** Format seconds into SubRip (SRT) timestamp `HH:MM:SS,mmm`. */
export function formatSrtTime(seconds) {
    return formatVttTime(seconds).replace('.', ',');
}

/** Whether a caption asserts that the blank/part physically seated. */
export function assertsBlankSeated(caption) {
    if (typeof caption !== 'string' || !caption.trim())
        return false;
    // Negated or uncertain phrasing (e.g. "not seated", "cannot confirm seated", "obscured") is not a success assertion.
    if (/\b(?:not|never|unconfirmed|cannot\s+confirm|unclear\s+whether|obscured|hidden|unknown)\b/i.test(caption))
        return false;
    return SEATING_CLAIM_PATTERNS.some(re => re.test(caption));
}

/** Normalize a bounding box `[x, y, w, h]` or `{ x, y, w, h }` into fractional `{ x, y, w, h }` or null. */
export function normalizeBbox(bbox) {
    if (!bbox)
        return null;
    const raw = Array.isArray(bbox) && bbox.length === 4
        ? { x: bbox[0], y: bbox[1], w: bbox[2], h: bbox[3] }
        : typeof bbox === 'object' ? { x: bbox.x, y: bbox.y, w: bbox.w, h: bbox.h } : null;
    if (!raw)
        return null;
    const { x, y, w, h } = raw;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 + 1e-6 || y + h > 1 + 1e-6)
        return null;
    return {
        x: Math.min(1, Math.max(0, x)),
        y: Math.min(1, Math.max(0, y)),
        w: Math.min(1 - Math.max(0, x), w),
        h: Math.min(1 - Math.max(0, y), h),
    };
}

/** Normalize an evidence item `{ stream, pts, source, bbox?, signal?, value?, supports_seating?, occluded? }`. */
export function normalizeEvidenceItem(item) {
    if (!item || typeof item !== 'object')
        throw Error('evidence item must be an object');
    if (typeof item.stream !== 'string' || !item.stream.trim())
        throw Error('evidence.stream is required');
    if (!Number.isFinite(item.pts))
        throw Error('evidence.pts must be finite');
    if (typeof item.source !== 'string' || !item.source.trim())
        throw Error('evidence.source is required');
    const bbox = item.bbox !== undefined && item.bbox !== null ? normalizeBbox(item.bbox) : null;
    if (item.bbox !== undefined && item.bbox !== null && !bbox)
        throw Error('evidence.bbox must be fractional {x,y,w,h} within [0,1]');
    return {
        stream: item.stream.trim(),
        pts: item.pts,
        source: item.source.trim(),
        ...(bbox ? { bbox } : {}),
        ...(item.signal !== undefined ? { signal: String(item.signal) } : {}),
        ...(item.value !== undefined ? { value: item.value } : {}),
        ...(item.supports_seating === true ? { supports_seating: true } : {}),
        ...(item.occluded === true ? { occluded: true } : {}),
        ...(typeof item.camera_id === 'string' && item.camera_id.trim() ? { camera_id: item.camera_id.trim() } : {}),
        ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
    };
}

/**
 * Determine whether an event has legitimate physical or unobscured multi-view evidence
 * supporting a `"the blank seated"` assertion.
 */
export function hasSupportingSeatingEvidence(event) {
    if (!event || typeof event !== 'object')
        return false;
    if (event.outcome !== 'succeeded')
        return false;
    if (event.reason === 'occluded' || event.occluded === true)
        return false;
    const evList = Array.isArray(event.evidence) ? event.evidence : [];
    if (!evList.length)
        return false;
    // Any physical sensor / machine_io / explicit unobscured fixture view evidence supports seating.
    const hasPhysicalOrFixture = evList.some(e =>
        e && !e.occluded && (
            e.supports_seating === true ||
            PHYSICAL_SEATING_EVIDENCE_SOURCES.includes(e.source)
        )
    );
    if (hasPhysicalOrFixture)
        return true;
    // Or multiple distinct unobscured camera streams confirming visibility.
    const distinctUnobscuredStreams = new Set(
        evList.filter(e => e && !e.occluded && e.stream).map(e => e.stream)
    );
    return distinctUnobscuredStreams.size >= 2;
}

/**
 * Validate a `factory-event/v1` record against schema and truthfulness invariants.
 * Returns `{ ok: boolean, issues: string[] }`.
 */
export function validateFactoryEvent(event) {
    const issues = [];
    if (!event || typeof event !== 'object')
        return { ok: false, issues: ['event must be an object'] };
    if (event.schema !== FACTORY_EVENT_SCHEMA)
        issues.push(`schema must be "${FACTORY_EVENT_SCHEMA}"`);
    for (const field of ['run_id', 'design_revision', 'station_id', 'part_instance', 'camera_id', 'actor', 'action', 'target']) {
        if (typeof event[field] !== 'string' || !event[field].trim())
            issues.push(`${field} must be a non-empty string`);
    }
    if (!REALITIES.includes(event.reality))
        issues.push(`reality must be one of: ${REALITIES.join(', ')}`);
    const iv = event.interval;
    if (!iv || typeof iv !== 'object' || !Number.isFinite(iv.start_pts) || !Number.isFinite(iv.end_pts_exclusive) || !isValidTimeBase(iv.time_base)) {
        issues.push('interval must have finite start_pts, end_pts_exclusive, and rational time_base [num, den]');
    } else if (iv.end_pts_exclusive <= iv.start_pts) {
        issues.push('interval.end_pts_exclusive must be strictly greater than start_pts');
    }
    if (!OUTCOMES.includes(event.outcome))
        issues.push(`outcome must be one of: ${OUTCOMES.join(', ')}`);
    if (!EVIDENCE_MODES.includes(event.evidence_mode))
        issues.push(`evidence_mode must be one of: ${EVIDENCE_MODES.join(', ')}`);
    if (!Array.isArray(event.evidence))
        issues.push('evidence must be an array');
    if (typeof event.caption !== 'string' || !event.caption.trim())
        issues.push('caption must be a non-empty string');
    if (!event.review || typeof event.review !== 'object' || !REVIEW_STATUSES.includes(event.review.status) || !Number.isInteger(event.review.version) || event.review.version < 1) {
        issues.push('review must have valid status and integer version >= 1');
    }

    // Core truthfulness rule 1: occluded video-only views must remain unknown/occluded.
    const isVideoOnly = event.evidence_mode === 'video_only' || event.evidence_mode === 'adaptive_video_only';
    const isOccluded = event.reason === 'occluded' || event.occluded === true ||
        (Array.isArray(event.evidence) && event.evidence.length > 0 && event.evidence.every(e => e?.occluded === true));
    if (isVideoOnly && isOccluded) {
        if (event.outcome !== 'unknown')
            issues.push('occluded video_only event must have outcome "unknown"');
        if (event.reason !== 'occluded')
            issues.push('occluded video_only event must have reason "occluded"');
        if (assertsBlankSeated(event.caption))
            issues.push('occluded video_only caption cannot claim "the blank seated"');
    }

    // Core truthfulness rule 2: "the blank seated" is ONLY allowed when outcome === "succeeded" AND supported by physical/multi-view evidence.
    if (assertsBlankSeated(event.caption)) {
        if (event.outcome !== 'succeeded')
            issues.push('caption asserting "the blank seated" requires outcome "succeeded"');
        if (!hasSupportingSeatingEvidence(event))
            issues.push('caption asserting "the blank seated" requires supporting physical or unobscured multi-view evidence');
    }

    return { ok: issues.length === 0, issues };
}

/**
 * Build a grounded `factory-event/v1` record enforcing truthfulness rules and separating
 * `proposal`, `privileged_reference`, `human_correction`, and `review`.
 */
export function createFactoryEvent(input, { strict = false } = {}) {
    if (!input || typeof input !== 'object')
        throw Error('createFactoryEvent requires an input object');
    const timeBase = input.interval?.time_base ?? [1, 1000];
    if (!isValidTimeBase(timeBase))
        throw Error('interval.time_base must be [positiveInt, positiveInt]');
    const startPts = input.interval?.start_pts;
    const endPts = input.interval?.end_pts_exclusive;
    if (!Number.isFinite(startPts) || !Number.isFinite(endPts) || endPts <= startPts)
        throw Error('interval requires start_pts < end_pts_exclusive');

    const evidenceMode = input.evidence_mode ?? 'video_only';
    if (!EVIDENCE_MODES.includes(evidenceMode))
        throw Error(`invalid evidence_mode: ${evidenceMode}`);

    const evidence = (input.evidence ?? []).map(normalizeEvidenceItem);
    const isVideoOnly = evidenceMode === 'video_only' || evidenceMode === 'adaptive_video_only';
    const isOccluded = input.occluded === true || input.reason === 'occluded' ||
        (evidence.length > 0 && evidence.every(e => e.occluded === true));

    let outcome = input.outcome ?? 'unknown';
    let reason = input.reason ?? (isOccluded ? 'occluded' : 'unknown');
    let caption = typeof input.caption === 'string' && input.caption.trim()
        ? input.caption.trim()
        : (isOccluded ? OCCLUDED_SEATING_CAPTION : `${input.actor ?? 'robot'} ${input.action ?? 'place'} ${input.part_instance ?? 'blank'}.`);
    let stateChange = input.state_change ?? (isOccluded ? 'outcome_obscured' : 'none');
    const truthfulGuardsApplied = [];

    // Enforce occluded video-only truthfulness invariant.
    if (isVideoOnly && isOccluded) {
        if (strict && (outcome !== 'unknown' || assertsBlankSeated(caption)))
            throw Error('truthfulness violation: occluded video_only event cannot assert seating or succeeded outcome');
        if (outcome !== 'unknown') {
            truthfulGuardsApplied.push(`downgraded outcome "${outcome}" -> "unknown" (occluded video_only)`);
            outcome = 'unknown';
        }
        reason = 'occluded';
        stateChange = 'outcome_obscured';
        if (assertsBlankSeated(caption) || !/\b(obscured|hidden|occluded|unknown)\b/i.test(caption)) {
            truthfulGuardsApplied.push('rewrote unsupported occluded caption to grounded abstention');
            caption = OCCLUDED_SEATING_CAPTION;
        }
    }

    // Enforce physical/multi-view evidence rule for "the blank seated".
    const probeEvent = { outcome, reason, evidence, occluded: isOccluded };
    if (assertsBlankSeated(caption) && !hasSupportingSeatingEvidence(probeEvent)) {
        if (strict)
            throw Error('truthfulness violation: "the blank seated" requires outcome === "succeeded" and physical or multi-view seating evidence');
        truthfulGuardsApplied.push('downgraded unsupported seating claim to release/attempt without seating assertion');
        if (outcome === 'succeeded')
            outcome = 'unknown';
        if (reason === 'visible_confirmation' || reason === 'unknown')
            reason = isOccluded ? 'occluded' : 'unsupported_claim';
        caption = isOccluded
            ? OCCLUDED_SEATING_CAPTION
            : 'The gripper released the blank over the fixture; final seating is unverified in this view.';
    }

    const nowIso = input.generated_at ?? new Date().toISOString();
    const id = input.id ?? `evt-${input.run_id ?? 'run'}-${input.camera_id ?? 'cam'}-${startPts}-${endPts}`;

    const proposal = input.proposal ? clone(input.proposal) : {
        model: input.model ?? 'local-visual-tracker/v1',
        version: input.model_version ?? '1.0.0',
        evidence_mode: evidenceMode,
        outcome,
        reason,
        caption,
        ...(Number.isFinite(input.confidence) ? { confidence: Number(input.confidence) } : {}),
        generated_at: nowIso,
        evidence: clone(evidence),
        ...(truthfulGuardsApplied.length ? { truthfulness_guards: truthfulGuardsApplied } : {}),
    };

    const feature3d = input.feature_3d ? {
        bodyId: input.feature_3d.bodyId ?? input.target ?? 'vise',
        partName: input.feature_3d.partName ?? input.part_instance ?? 'blank',
        position: Array.isArray(input.feature_3d.position) && input.feature_3d.position.length === 3
            ? [...input.feature_3d.position]
            : [0, 0, 0],
        ...(Array.isArray(input.feature_3d.normal) && input.feature_3d.normal.length === 3 ? { normal: [...input.feature_3d.normal] } : {}),
        ...(input.feature_3d.camera ? { camera: clone(input.feature_3d.camera) } : {}),
    } : null;

    const event = {
        id,
        schema: FACTORY_EVENT_SCHEMA,
        run_id: String(input.run_id ?? 'example-run'),
        design_revision: String(input.design_revision ?? 'rev-1'),
        reality: REALITIES.includes(input.reality) ? input.reality : 'simulation',
        station_id: String(input.station_id ?? 'mill'),
        part_instance: String(input.part_instance ?? 'blank'),
        camera_id: String(input.camera_id ?? 'overview'),
        interval: {
            start_pts: startPts,
            end_pts_exclusive: endPts,
            time_base: [timeBase[0], timeBase[1]],
        },
        actor: String(input.actor ?? 'g1'),
        action: String(input.action ?? 'place'),
        target: String(input.target ?? 'vise'),
        source: String(input.source ?? 'infeed_nest'),
        destination: String(input.destination ?? input.target ?? 'vise'),
        state_change: String(stateChange),
        attempt: String(input.attempt ?? `${input.action ?? 'place'}_attempt`),
        outcome,
        reason,
        evidence_mode: evidenceMode,
        evidence,
        caption,
        ...(feature3d ? { feature_3d: feature3d } : {}),
        proposal,
        privileged_reference: input.privileged_reference ? clone(input.privileged_reference) : null,
        human_correction: input.human_correction ? clone(input.human_correction) : null,
        review: input.review ? clone(input.review) : {
            status: 'pending',
            version: 1,
            history: [
                {
                    version: 1,
                    op: 'propose',
                    actor: proposal.model,
                    at: nowIso,
                    prev_status: null,
                    next_status: 'pending',
                    changes: { outcome, reason, caption },
                },
            ],
        },
    };

    const check = validateFactoryEvent(event);
    if (!check.ok)
        throw Error(`invalid factory-event/v1: ${check.issues.join('; ')}`);
    return event;
}

/**
 * Promote or update an event's conclusion when a second unobscured camera view (e.g. fixture camera)
 * or synchronized `machine_io` signal becomes available.
 * Preserves the original `event.proposal` verbatim for full provenance!
 */
export function applyDualCameraEvidence(event, secondViewEvidence, {
    actor = 'system:dual-camera-fusion',
    at = new Date().toISOString(),
} = {}) {
    if (!event || event.schema !== FACTORY_EVENT_SCHEMA)
        throw Error('applyDualCameraEvidence requires a valid factory-event/v1 event');
    if (!secondViewEvidence || typeof secondViewEvidence !== 'object')
        throw Error('secondViewEvidence object is required');

    const normalized = normalizeEvidenceItem({
        stream: secondViewEvidence.stream ?? 'fixture',
        pts: secondViewEvidence.pts ?? event.interval.start_pts,
        source: secondViewEvidence.source ?? 'unobscured_fixture_view',
        bbox: secondViewEvidence.bbox,
        signal: secondViewEvidence.signal,
        value: secondViewEvidence.value,
        supports_seating: secondViewEvidence.supports_seating,
        occluded: secondViewEvidence.occluded,
        camera_id: secondViewEvidence.camera_id,
        note: secondViewEvidence.note,
    });

    const next = clone(event);
    next.evidence = [...next.evidence, normalized];

    const isMachineIo = normalized.source === 'machine_io' || normalized.source === 'contact_sensor' || normalized.source === 'clamp_signal';
    if (isMachineIo) {
        next.evidence_mode = 'telemetry_assisted';
    }

    const prevOutcome = next.outcome;
    const prevReason = next.reason;
    const prevCaption = next.caption;

    // If second view is itself occluded or inconclusive, refuse to promote to succeeded.
    if (normalized.occluded === true || secondViewEvidence.observed_outcome === 'unknown') {
        next.outcome = 'unknown';
        next.reason = normalized.occluded ? 'occluded' : (secondViewEvidence.reason ?? 'unknown');
        next.caption = OCCLUDED_SEATING_CAPTION;
    } else if (secondViewEvidence.observed_outcome === 'failed') {
        next.outcome = 'failed';
        next.reason = secondViewEvidence.reason ?? 'misaligned_pose';
        next.state_change = secondViewEvidence.state_change ?? 'blank_dropped';
        next.caption = secondViewEvidence.caption ??
            `Second-view evidence (${normalized.stream}) shows placement failed: the blank did not seat in the ${next.target}.`;
    } else {
        const supports = normalized.supports_seating === true || PHYSICAL_SEATING_EVIDENCE_SOURCES.includes(normalized.source);
        if (!supports) {
            throw Error('secondViewEvidence does not provide physical or unobscured fixture seating support');
        }
        next.outcome = 'succeeded';
        next.reason = secondViewEvidence.reason ?? (isMachineIo ? 'machine_io_confirmed' : 'multi_view_confirmed');
        next.state_change = 'blank_seated';
        next.caption = secondViewEvidence.caption ?? (
            isMachineIo
                ? `The gripper released the blank; synchronized ${normalized.stream} (${normalized.signal ?? normalized.source}) confirms the blank seated in the ${next.target}.`
                : `The gripper released the blank; unobscured ${normalized.stream} view confirms the blank seated flush in the ${next.target}.`
        );
    }

    // Preserve original proposal untouched; append provenance step to review.history.
    next.review.version += 1;
    next.review.history = [
        ...(next.review.history ?? []),
        {
            version: next.review.version,
            op: 'dual_camera_evidence',
            actor,
            at,
            prev_status: next.review.status,
            next_status: next.review.status,
            changes: {
                added_evidence: normalized,
                outcome: [prevOutcome, next.outcome],
                reason: [prevReason, next.reason],
                caption: [prevCaption, next.caption],
            },
        },
    ];

    const check = validateFactoryEvent(next);
    if (!check.ok)
        throw Error(`dual-camera promotion failed truthfulness validation: ${check.issues.join('; ')}`);
    return next;
}

/**
 * Apply an immutable, versioned review transition:
 * `op`: `'accept' | 'correct' | 'reject' | 'reopen'`
 */
export function reviewTransition(event, {
    op,
    actor = 'person:operator',
    caption,
    outcome,
    interval,
    reason,
    note,
    evidence,
    at = new Date().toISOString(),
} = {}) {
    if (!event || event.schema !== FACTORY_EVENT_SCHEMA)
        throw Error('reviewTransition requires a valid factory-event/v1 event');
    if (!REVIEW_OPS.includes(op))
        throw Error(`invalid review op "${op}"; expected one of ${REVIEW_OPS.join(', ')}`);

    const next = clone(event);
    const prevStatus = next.review.status;
    const changes = {};

    if (op === 'accept') {
        const check = validateFactoryEvent(next);
        if (!check.ok)
            throw Error(`cannot accept invalid/untruthful event: ${check.issues.join('; ')}`);
        if (assertsBlankSeated(next.caption) && !hasSupportingSeatingEvidence(next))
            throw Error('cannot accept unsupported seating assertion');
        next.review.status = 'accepted';
    } else if (op === 'correct') {
        if (Array.isArray(evidence) && evidence.length) {
            const added = evidence.map(normalizeEvidenceItem);
            next.evidence = [...next.evidence, ...added];
            changes.added_evidence = added;
        }
        if (interval) {
            const tb = interval.time_base ?? next.interval.time_base;
            if (!isValidTimeBase(tb) || !Number.isFinite(interval.start_pts) || !Number.isFinite(interval.end_pts_exclusive) || interval.end_pts_exclusive <= interval.start_pts)
                throw Error('invalid correction interval');
            changes.interval = [clone(next.interval), { start_pts: interval.start_pts, end_pts_exclusive: interval.end_pts_exclusive, time_base: [tb[0], tb[1]] }];
            next.interval = { start_pts: interval.start_pts, end_pts_exclusive: interval.end_pts_exclusive, time_base: [tb[0], tb[1]] };
        }
        if (outcome !== undefined) {
            if (!OUTCOMES.includes(outcome))
                throw Error(`invalid outcome: ${outcome}`);
            changes.outcome = [next.outcome, outcome];
            next.outcome = outcome;
        }
        if (reason !== undefined) {
            changes.reason = [next.reason, reason];
            next.reason = String(reason);
        }
        if (caption !== undefined) {
            if (typeof caption !== 'string' || !caption.trim())
                throw Error('correction caption must be a non-empty string');
            changes.caption = [next.caption, caption.trim()];
            next.caption = caption.trim();
        }
        if (next.outcome === 'succeeded' && assertsBlankSeated(next.caption) && !hasSupportingSeatingEvidence(next)) {
            throw Error('human correction asserting "the blank seated" still requires supporting physical or multi-view evidence');
        }
        const check = validateFactoryEvent(next);
        if (!check.ok)
            throw Error(`invalid human correction: ${check.issues.join('; ')}`);
        next.human_correction = {
            actor,
            at,
            caption: next.caption,
            outcome: next.outcome,
            reason: next.reason,
            interval: clone(next.interval),
            ...(note ? { note } : {}),
        };
        next.review.status = 'corrected';
    } else if (op === 'reject') {
        next.review.status = 'rejected';
        const rejectionReason = reason ?? note ?? 'unsupported_claim';
        changes.rejection_reason = rejectionReason;
        next.review.rejection_reason = rejectionReason;
    } else if (op === 'reopen') {
        if (prevStatus === 'pending')
            return next;
        next.review.status = 'pending';
        changes.reopened_from = prevStatus;
    }

    next.review.version += 1;
    next.review.history = [
        ...(next.review.history ?? []),
        {
            version: next.review.version,
            op,
            actor,
            at,
            prev_status: prevStatus,
            next_status: next.review.status,
            changes,
            ...(note ? { note } : {}),
        },
    ];
    return next;
}

/** Retime an event's start and/or end PTS (used by `[` / `]` keyboard shortcuts). */
export function retimeEvent(event, {
    start_pts = event.interval.start_pts,
    end_pts_exclusive = event.interval.end_pts_exclusive,
    actor = 'person:operator',
    at = new Date().toISOString(),
} = {}) {
    if (!Number.isFinite(start_pts) || !Number.isFinite(end_pts_exclusive) || end_pts_exclusive <= start_pts)
        throw Error('retimeEvent requires start_pts < end_pts_exclusive');
    const next = clone(event);
    const prev = clone(next.interval);
    next.interval = {
        start_pts: Math.round(start_pts),
        end_pts_exclusive: Math.round(end_pts_exclusive),
        time_base: [...next.interval.time_base],
    };
    next.review.version += 1;
    next.review.history = [
        ...(next.review.history ?? []),
        {
            version: next.review.version,
            op: 'retime',
            actor,
            at,
            prev_status: next.review.status,
            next_status: next.review.status,
            changes: { interval: [prev, clone(next.interval)] },
        },
    ];
    return next;
}

/**
 * Parse a grounded caption into clickable text/verb segments linked to evidence items and 3D features.
 */
export function parseCaptionVerbs(event) {
    const caption = event?.caption ?? '';
    const evidence = Array.isArray(event?.evidence) ? event.evidence : [];
    const tokens = [];
    const pattern = new RegExp(`\\b(${GROUNDED_VERBS.map(v => v.verb).join('|')})\\b`, 'gi');
    let last = 0;
    let m;
    while ((m = pattern.exec(caption)) !== null) {
        if (m.index > last)
            tokens.push({ kind: 'text', text: caption.slice(last, m.index), start: last, end: m.index });
        const word = m[0];
        const lower = word.toLowerCase();
        const def = GROUNDED_VERBS.find(v => v.verb === lower);
        let evIdx = 0;
        if (def?.evidenceKind === 'seating' || def?.evidenceKind === 'machine_io') {
            const idx = evidence.findIndex(e => e.supports_seating || PHYSICAL_SEATING_EVIDENCE_SOURCES.includes(e.source));
            if (idx >= 0) evIdx = idx;
        } else if (def?.evidenceKind === 'occlusion') {
            const idx = evidence.findIndex(e => e.occluded);
            if (idx >= 0) evIdx = idx;
        }
        tokens.push({
            kind: 'verb',
            text: word,
            verb: lower,
            action: def?.action ?? event.action,
            evidenceKind: def?.evidenceKind ?? 'motion',
            start: m.index,
            end: m.index + word.length,
            evidenceIndex: evidence.length ? evIdx : -1,
            evidence: evidence[evIdx] ?? null,
            feature3d: event.feature_3d ?? null,
        });
        last = m.index + word.length;
    }
    if (last < caption.length)
        tokens.push({ kind: 'text', text: caption.slice(last), start: last, end: caption.length });
    return tokens;
}

/**
 * Build validated `frame` and optional `3d` typed anchors (`core/packages/domain/world/annotations.js`)
 * from a `factory-event/v1` record.
 */
export function toAnnotationAnchor(event, { fps = 30, clipName } = {}) {
    if (!event || event.schema !== FACTORY_EVENT_SCHEMA)
        throw Error('toAnnotationAnchor requires a valid factory-event/v1 event');
    const startS = ptsToSeconds(event.interval.start_pts, event.interval.time_base);
    const endS = ptsToSeconds(event.interval.end_pts_exclusive, event.interval.time_base);
    const firstBbox = event.evidence.find(e => e.bbox)?.bbox ?? null;

    const frameAnchor = anchorOf({
        kind: 'frame',
        time: Number(startS.toFixed(6)),
        endTime: Number(endS.toFixed(6)),
        frameIndex: Math.max(0, Math.round(startS * fps)),
        fps,
        ...(firstBbox ? { region: firstBbox } : {}),
        trackId: event.camera_id,
        trackName: `${event.station_id}:${event.camera_id}`,
        clipId: event.id,
        clipName: clipName ?? `${event.run_id}/${event.camera_id}`,
    });
    if (!frameAnchor)
        throw Error('failed to construct valid annotations.js frame anchor');

    let anchor3d = null;
    if (event.feature_3d) {
        anchor3d = anchorOf({
            kind: '3d',
            position: event.feature_3d.position,
            ...(event.feature_3d.normal ? { normal: event.feature_3d.normal } : {}),
            bodyId: event.feature_3d.bodyId,
            partName: event.feature_3d.partName,
            ...(event.feature_3d.camera ? { camera: event.feature_3d.camera } : {}),
        });
        if (!anchor3d)
            throw Error('failed to construct valid annotations.js 3d anchor');
    }

    return {
        frame: frameAnchor,
        feature3d: anchor3d,
        summary: anchorSummary(frameAnchor),
        summary3d: anchor3d ? anchorSummary(anchor3d) : '',
    };
}

/**
 * Encode a `factory-event/v1` record (and its current review state) into append-only
 * `annotations.js` JSONL records (`annotationRecord` + optional `editRecord` / `replyRecord` / `withdrawRecord` / `reassignRecord`),
 * carrying both its `frame` anchor and (when present) a linked `3d` anchor record.
 */
export async function toAnnotationRecords(event, {
    from = 'agent:factory-captioner',
    reviewer = 'person:operator',
    moment = '2026-12-14T08:00:00.000Z',
    fps = 30,
} = {}) {
    const anchors = toAnnotationAnchor(event, { fps });
    const baseMs = Date.parse(moment);
    const startS = anchors.frame.time;
    const eventMoment = new Date(baseMs + Math.round(startS * 1000)).toISOString();
    const scope = `${event.run_id}:${event.camera_id}:${event.id}`;
    const id = await annotationId(scope, event.proposal?.caption ?? event.caption);

    const metaTag = `[fv1:${event.id}|${event.outcome}|${event.reason}|${event.evidence_mode}|tb=${event.interval.time_base[0]}/${event.interval.time_base[1]}|pts=${event.interval.start_pts}:${event.interval.end_pts_exclusive}]`;
    const initialText = `${event.proposal?.caption ?? event.caption} ${metaTag}`;

    const records = [
        annotationRecord({
            id,
            from,
            text: initialText,
            moment: eventMoment,
            t: eventMoment,
            options: [
                { label: 'accept', meaning: 'Caption matches physical evidence' },
                { label: 'correct', meaning: 'Replace caption, outcome or interval' },
                { label: 'reject', meaning: 'Reject unsupported or wrong span' },
            ],
            answer: true,
            anchor: anchors.frame,
            ...(anchors.frame.region ? { region: anchors.frame.region } : {}),
            project: event.run_id,
            task: event.station_id,
            file: event.camera_id,
            element: event.feature_3d?.bodyId ?? event.target,
        }),
    ];

    // If caption/interval/outcome were modified by correction or dual-camera evidence, record an editRecord.
    const currentTag = `[fv1:${event.id}|${event.outcome}|${event.reason}|${event.evidence_mode}|tb=${event.interval.time_base[0]}/${event.interval.time_base[1]}|pts=${event.interval.start_pts}:${event.interval.end_pts_exclusive}]`;
    const currentText = `${event.caption} ${currentTag}`;
    let stepOffsetMs = 1000;
    const nextIso = () => new Date(baseMs + Math.round(startS * 1000) + (stepOffsetMs += 1000)).toISOString();

    if (currentText !== initialText) {
        records.push(editRecord({
            re: id,
            from: reviewer,
            text: currentText,
            t: nextIso(),
        }));
    }

    if (event.review.status === 'accepted') {
        records.push(replyRecord({
            re: id,
            from: reviewer,
            option: 'accept',
            text: `accepted v${event.review.version}`,
            t: nextIso(),
        }));
    } else if (event.review.status === 'corrected') {
        records.push(replyRecord({
            re: id,
            from: reviewer,
            option: 'correct',
            text: event.human_correction?.note ?? `corrected v${event.review.version}`,
            t: nextIso(),
        }));
    } else if (event.review.status === 'rejected') {
        records.push(withdrawRecord({
            re: id,
            from: reviewer,
            text: event.review.rejection_reason ?? 'rejected unsupported proposal',
            t: nextIso(),
        }));
    } else if ((event.review.history ?? []).some(h => h.op === 'reopen')) {
        records.push(reassignRecord({
            re: id,
            from: reviewer,
            to: [reviewer],
            text: `reopened v${event.review.version}`,
            t: nextIso(),
        }));
    }

    // Companion 3D anchor record if event links to a 3D feature.
    if (anchors.feature3d) {
        const id3d = await annotationId(`${scope}:3d`, `${event.feature_3d.bodyId}:${event.feature_3d.partName}`);
        records.push(annotationRecord({
            id: id3d,
            from,
            text: `3D feature link for ${event.id}: ${anchors.summary3d}`,
            moment: eventMoment,
            t: eventMoment,
            anchor: anchors.feature3d,
            project: event.run_id,
            task: event.station_id,
            file: event.camera_id,
            element: event.id,
        }));
    }

    return { id, anchors, records };
}

const FV1_TAG_RE = /\s*\[fv1:([^|\]]+)\|([^|\]]+)\|([^|\]]+)\|([^|\]]+)\|tb=(\d+)\/(\d+)\|pts=(-?\d+):(-?\d+)\]\s*$/;

/**
 * Reconstruct factory-event review fields, interval, region, and 3D feature link from
 * an `annotationsOf(...)` annotation object (and optional companion 3D annotation).
 */
export function fromAnnotationAnchor(ann, companion3dAnn = null) {
    if (!ann || typeof ann !== 'object')
        throw Error('fromAnnotationAnchor requires an annotation object');
    const frameAnchor = ann.anchor?.kind === 'frame' ? anchorOf(ann.anchor) : null;
    const direct3d = ann.anchor?.kind === '3d' ? anchorOf(ann.anchor) : null;
    const linked3d = companion3dAnn?.anchor?.kind === '3d' ? anchorOf(companion3dAnn.anchor) : direct3d;

    const rawText = String(ann.text ?? '');
    const m = FV1_TAG_RE.exec(rawText);
    const caption = m ? rawText.slice(0, m.index).trim() : rawText.trim();

    let timeBase = [1, 1000];
    let startPts = frameAnchor ? secondsToPts(frameAnchor.time, timeBase) : 0;
    let endPts = frameAnchor ? secondsToPts(frameAnchor.endTime ?? (frameAnchor.time + 1), timeBase) : 1000;
    let eventId = frameAnchor?.clipId ?? ann.id;
    let outcome = 'unknown';
    let reason = 'unknown';
    let evidenceMode = 'video_only';

    if (m) {
        eventId = m[1];
        outcome = m[2];
        reason = m[3];
        evidenceMode = m[4];
        timeBase = [Number(m[5]), Number(m[6])];
        startPts = Number(m[7]);
        endPts = Number(m[8]);
    }

    let reviewStatus = 'pending';
    if (ann.state === 'withdrawn' || ann.withdrawn) {
        reviewStatus = 'rejected';
    } else if (ann.state === 'answered' && ann.answer) {
        reviewStatus = ann.answer.option === 'correct' ? 'corrected'
            : ann.answer.option === 'reject' ? 'rejected'
                : 'accepted';
    }

    return {
        annotation_id: ann.id,
        event_id: eventId,
        run_id: ann.project ?? 'unknown',
        station_id: ann.task ?? 'unknown',
        camera_id: ann.file ?? frameAnchor?.trackId ?? 'unknown',
        caption,
        outcome,
        reason,
        evidence_mode: evidenceMode,
        interval: {
            start_pts: startPts,
            end_pts_exclusive: endPts,
            time_base: timeBase,
        },
        review_status: reviewStatus,
        ...(frameAnchor?.region ? { region: frameAnchor.region } : {}),
        ...(frameAnchor ? { frame_anchor: frameAnchor } : {}),
        ...(linked3d ? {
            feature_3d: {
                bodyId: linked3d.bodyId ?? ann.element ?? 'vise',
                partName: linked3d.partName ?? 'blank',
                position: [...linked3d.position],
                ...(linked3d.normal ? { normal: [...linked3d.normal] } : {}),
                ...(linked3d.camera ? { camera: clone(linked3d.camera) } : {}),
            },
        } : {}),
    };
}

/**
 * Convenience round-trip: read all factory event overlays back from an `annotations.js` JSONL record array.
 */
export function factoryOverlaysFromRecords(records) {
    const anns = annotationsOf(records);
    const by3dEvent = new Map();
    for (const a of anns) {
        if (a.anchor?.kind === '3d' && a.element)
            by3dEvent.set(a.element, a);
    }
    const out = [];
    for (const a of anns) {
        if (a.anchor?.kind !== 'frame')
            continue;
        const parsed = fromAnnotationAnchor(a, by3dEvent.get(a.anchor.clipId ?? ''));
        out.push(parsed);
    }
    return out;
}

/**
 * Convert reviewed `factory-event/v1` events into `CaptionLine[]` compatible with
 * `core/packages/applets/video/src/captions.ts` (`{ text, start, end }`).
 * Excludes rejected events and never includes raw privileged labels.
 */
export function toCaptionLines(events, { includePending = true } = {}) {
    return (events ?? [])
        .filter(e => e && e.review?.status !== 'rejected' && (includePending || e.review?.status === 'accepted' || e.review?.status === 'corrected'))
        .map(e => ({
            text: e.caption,
            start: ptsToSeconds(e.interval.start_pts, e.interval.time_base),
            end: ptsToSeconds(e.interval.end_pts_exclusive, e.interval.time_base),
        }))
        .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Export a reviewed factory video dataset package:
 * - `eventsJsonl`: clean `factory-event/v1` JSONL (with `privileged_reference` stripped into `privilegedJsonl` by default)
 * - `captionsVtt`: human-readable WebVTT subtitles (strictly zero privileged labels, zero rejected spans)
 * - `captionsSrt`: human-readable SRT subtitles (strictly zero privileged labels, zero rejected spans)
 * - `datasetCardMd`: Markdown dataset card with provenance, time base, coordinate transform, license, review breakdown, and transfer caveat
 * - `privilegedJsonl`: separated privileged references (kept out of visible subtitles and public event lines)
 */
export function exportReviewedDataset({
    events = [],
    clipMeta = {},
    coordinateTransform = { frame: 'world_z_up_meters', units: 'm', handedness: 'right_handed', matrix4x4: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    license = 'CC-BY-4.0 (synthetic/simulation benchmark sample; no customer footage)',
    includePendingInSubtitles = true,
    stationMapping = null,
} = {}) {
    const sorted = [...events].sort((a, b) =>
        ptsToSeconds(a.interval.start_pts, a.interval.time_base) - ptsToSeconds(b.interval.start_pts, b.interval.time_base) ||
        String(a.id).localeCompare(String(b.id))
    );

    const publicLines = [];
    const privilegedLines = [];
    for (const ev of sorted) {
        const check = validateFactoryEvent(ev);
        if (!check.ok)
            throw Error(`cannot export invalid event ${ev.id}: ${check.issues.join('; ')}`);
        const { privileged_reference, ...publicEvent } = ev;
        publicLines.push(JSON.stringify(publicEvent));
        if (privileged_reference) {
            privilegedLines.push(JSON.stringify({
                event_id: ev.id,
                run_id: ev.run_id,
                camera_id: ev.camera_id,
                interval: ev.interval,
                privileged_reference,
            }));
        }
    }

    const subtitleEvents = sorted.filter(e =>
        e.review.status !== 'rejected' &&
        (includePendingInSubtitles || e.review.status === 'accepted' || e.review.status === 'corrected')
    );

    const vttBlocks = ['WEBVTT', ''];
    const srtBlocks = [];
    subtitleEvents.forEach((ev, idx) => {
        const startS = ptsToSeconds(ev.interval.start_pts, ev.interval.time_base);
        const endS = ptsToSeconds(ev.interval.end_pts_exclusive, ev.interval.time_base);
        // Strip any accidental bracketed metadata so visible subtitles stay clean and grounded.
        const cleanCaption = ev.caption.replace(/\s*\[fv1:[^\]]+\]\s*/g, '').trim();
        vttBlocks.push(`${idx + 1}`);
        vttBlocks.push(`${formatVttTime(startS)} --> ${formatVttTime(endS)}`);
        vttBlocks.push(cleanCaption);
        vttBlocks.push('');

        srtBlocks.push(`${idx + 1}`);
        srtBlocks.push(`${formatSrtTime(startS)} --> ${formatSrtTime(endS)}`);
        srtBlocks.push(cleanCaption);
        srtBlocks.push('');
    });

    const counts = {
        total: sorted.length,
        accepted: sorted.filter(e => e.review.status === 'accepted').length,
        corrected: sorted.filter(e => e.review.status === 'corrected').length,
        rejected: sorted.filter(e => e.review.status === 'rejected').length,
        pending: sorted.filter(e => e.review.status === 'pending').length,
        succeeded: sorted.filter(e => e.outcome === 'succeeded').length,
        failed: sorted.filter(e => e.outcome === 'failed').length,
        unknown_occluded: sorted.filter(e => e.outcome === 'unknown' && e.reason === 'occluded').length,
    };

    const reality = clipMeta.reality ?? sorted[0]?.reality ?? 'simulation';
    const origin = clipMeta.origin ?? (reality === 'simulation' ? 'CommandAGI local simulation / synthetic benchmark render' : 'Authorized local recording');
    const transferNote = reality === 'real'
        ? 'Derived from authorized real footage; verify calibration and site mapping before cross-plant reuse.'
        : 'Derived from synthetic/simulation footage only. No customer footage or real-factory validation is claimed; sim-to-real transfer remains an open validation step.';

    const datasetCardMd = [
        `# Factory Video Reviewed Dataset Card`,
        ``,
        `- **Schema**: \`${FACTORY_EVENT_SCHEMA}\``,
        `- **Run ID**: \`${clipMeta.run_id ?? sorted[0]?.run_id ?? 'unknown'}\``,
        `- **Design Revision**: \`${clipMeta.design_revision ?? sorted[0]?.design_revision ?? 'unknown'}\``,
        `- **Reality**: \`${reality}\``,
        `- **Origin**: ${origin}`,
        `- **Clip**: \`${clipMeta.filename ?? 'clean_clip.mp4'}\` (${clipMeta.width ?? '?'}×${clipMeta.height ?? '?'} @ ${clipMeta.fps ?? '?'} fps, duration ${clipMeta.duration_s ?? '?'} s)`,
        `- **Time Base**: \`${JSON.stringify(clipMeta.time_base ?? sorted[0]?.interval?.time_base ?? [1, 1000])}\``,
        `- **License**: ${license}`,
        ``,
        `## Review & Grounding Summary`,
        ``,
        `| Metric | Count |`,
        `|---|---:|`,
        `| Total events | ${counts.total} |`,
        `| Accepted | ${counts.accepted} |`,
        `| Corrected | ${counts.corrected} |`,
        `| Rejected (excluded from VTT/SRT) | ${counts.rejected} |`,
        `| Pending | ${counts.pending} |`,
        `| Outcome: succeeded | ${counts.succeeded} |`,
        `| Outcome: failed | ${counts.failed} |`,
        `| Outcome: unknown (occluded abstention) | ${counts.unknown_occluded} |`,
        ``,
        `## Truthfulness & Separation Guarantees`,
        ``,
        `- Visible subtitles (\`captions.vtt\`, \`captions.srt\`) contain ONLY grounded captions for non-rejected events and zero raw simulator/privileged references.`,
        `- Privileged simulation state (if recorded) is exported separately from visible captions and public event rows.`,
        `- Seating success ("the blank seated") is permitted only when \`outcome === "succeeded"\` and physical sensor or unobscured multi-view evidence is attached.`,
        ``,
        `## Coordinate Transform`,
        ``,
        '```json',
        JSON.stringify(coordinateTransform, null, 2),
        '```',
        ...(stationMapping ? [``, `## Station Mapping`, ``, '```json', JSON.stringify(stationMapping, null, 2), '```'] : []),
        ``,
        `## Scope & Limitations`,
        ``,
        `- ${transferNote}`,
        ``,
    ].join('\n');

    return {
        eventsJsonl: publicLines.length ? publicLines.join('\n') + '\n' : '',
        privilegedJsonl: privilegedLines.length ? privilegedLines.join('\n') + '\n' : '',
        captionsVtt: vttBlocks.join('\n'),
        captionsSrt: srtBlocks.join('\n'),
        datasetCardMd,
        manifest: {
            schema: FACTORY_EVENT_SCHEMA,
            counts,
            clipMeta,
            coordinateTransform,
            license,
            subtitle_count: subtitleEvents.length,
            privileged_separated: true,
        },
    };
}
