/**
 * Universal audio/video call presence model for CommandAGI fleet agents.
 *
 * Pure ESM, zero external dependencies. Generalizes call participation beyond
 * PSTN so an agent on any computer or phone in the fleet can join calls across
 * Google Meet, Zoom, Microsoft Teams, WhatsApp, Discord, FaceTime, generic
 * WebRTC rooms, or PSTN with virtual audio/camera devices and emit canonical
 * transcript records into a CommandAGI run.
 */

export const CALL_PLATFORMS = Object.freeze([
    'pstn',
    'webrtc',
    'meet',
    'zoom',
    'teams',
    'whatsapp',
    'discord',
    'facetime',
]);

const CALL_PLATFORM_SET = new Set(CALL_PLATFORMS);

const PLATFORM_LABELS = Object.freeze({
    pstn: 'PSTN',
    webrtc: 'WebRTC',
    meet: 'Google Meet',
    zoom: 'Zoom',
    teams: 'Microsoft Teams',
    whatsapp: 'WhatsApp',
    discord: 'Discord',
    facetime: 'FaceTime',
});

const E164_RE = /^\+[1-9]\d{6,14}$/;

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readRequiredString(value, field, { noWhitespace = false } = {}) {
    if (typeof value !== 'string')
        throw Error(`call session ${field} must be a non-empty string`);
    const trimmed = value.trim();
    if (!trimmed)
        throw Error(`call session ${field} cannot be empty`);
    if (noWhitespace && /\s/.test(trimmed))
        throw Error(`call session ${field} cannot contain whitespace`);
    return trimmed;
}

function readOptionalString(value, field) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string')
        throw Error(`call session ${field} must be a string`);
    const trimmed = value.trim();
    if (!trimmed)
        throw Error(`call session ${field} cannot be empty`);
    return trimmed;
}

function isE164Phone(raw) {
    const compact = raw.replace(/[\s().-]/g, '');
    return E164_RE.test(compact);
}

function matchesDomain(hostname, domain) {
    return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Deterministically classify a call URL, URI scheme, or E.164 phone number.
 * Returns one of `CALL_PLATFORMS` or `null` when unrecognized.
 */
export function detectCallPlatform(destination) {
    if (typeof destination !== 'string')
        return null;
    const raw = destination.trim();
    if (!raw)
        return null;

    const lower = raw.toLowerCase();

    if (lower.startsWith('facetime:') || lower.startsWith('facetime-audio:'))
        return 'facetime';
    if (lower.startsWith('zoommtg:'))
        return 'zoom';
    if (lower.startsWith('msteams:'))
        return 'teams';
    if (lower.startsWith('whatsapp:'))
        return 'whatsapp';
    if (lower.startsWith('discord:'))
        return 'discord';
    if (lower.startsWith('tel:')) {
        const number = raw.slice(4).trim();
        return isE164Phone(number) ? 'pstn' : null;
    }

    if (isE164Phone(raw))
        return 'pstn';

    if (/^https:\/\//i.test(raw)) {
        let parsed;
        try {
            parsed = new URL(raw);
        }
        catch {
            return null;
        }
        if (parsed.protocol !== 'https:')
            return null;
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (host === 'meet.google.com')
            return 'meet';
        if (matchesDomain(host, 'zoom.us') || matchesDomain(host, 'zoom.gov'))
            return 'zoom';
        if (matchesDomain(host, 'teams.microsoft.com') || matchesDomain(host, 'teams.live.com'))
            return 'teams';
        if (matchesDomain(host, 'whatsapp.com') || host === 'wa.me')
            return 'whatsapp';
        if (host === 'discord.gg' || matchesDomain(host, 'discord.com') || matchesDomain(host, 'discordapp.com'))
            return 'discord';
        if (host === 'facetime.apple.com')
            return 'facetime';
        return 'webrtc';
    }

    return null;
}

/**
 * Validate and normalize a call session specification.
 */
export function validateCallSession(spec) {
    if (!isPlainObject(spec))
        throw Error('call session spec must be an object');

    const target = readRequiredString(spec.target, 'target', { noWhitespace: true });
    const destination = readRequiredString(spec.destination, 'destination');

    let platform;
    if (spec.platform !== undefined && spec.platform !== null) {
        if (typeof spec.platform !== 'string')
            throw Error('call session platform must be a string');
        const normalized = spec.platform.trim().toLowerCase();
        if (!CALL_PLATFORM_SET.has(normalized)) {
            throw Error(`unsupported call platform "${spec.platform}" (expected one of: ${CALL_PLATFORMS.join(', ')})`);
        }
        platform = normalized;
    }
    else {
        platform = detectCallPlatform(destination);
        if (!platform) {
            throw Error(`cannot detect call platform for destination "${destination}"; pass platform explicitly (${CALL_PLATFORMS.join(', ')})`);
        }
    }

    let brief;
    if (spec.brief !== undefined && spec.brief !== null) {
        if (typeof spec.brief !== 'string')
            throw Error('call session brief must be a string');
        const trimmed = spec.brief.trim();
        if (trimmed)
            brief = trimmed;
    }

    const audioDevice = readOptionalString(spec.audioDevice, 'audioDevice');
    const videoDevice = readOptionalString(spec.videoDevice, 'videoDevice');

    let record = false;
    if (spec.record !== undefined && spec.record !== null) {
        if (typeof spec.record !== 'boolean')
            throw Error('call session record must be a boolean');
        record = spec.record;
    }

    let maxSeconds;
    if (spec.maxSeconds !== undefined && spec.maxSeconds !== null) {
        if (typeof spec.maxSeconds !== 'number' || !Number.isInteger(spec.maxSeconds) || spec.maxSeconds <= 0) {
            throw Error(`call session maxSeconds must be a positive integer, got ${JSON.stringify(spec.maxSeconds)}`);
        }
        maxSeconds = spec.maxSeconds;
    }

    const runId = readOptionalString(spec.runId, 'runId');
    const threadId = readOptionalString(spec.threadId, 'threadId');

    return {
        target,
        destination,
        platform,
        record,
        ...(brief !== undefined ? { brief } : {}),
        ...(audioDevice !== undefined ? { audioDevice } : {}),
        ...(videoDevice !== undefined ? { videoDevice } : {}),
        ...(maxSeconds !== undefined ? { maxSeconds } : {}),
        ...(runId !== undefined ? { runId } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
    };
}

/**
 * Build a crisp, deterministic operator prompt instructing the target
 * computer/phone agent to join the call via virtual audio/video devices,
 * disclose AI participation when required, follow the brief, and emit
 * canonical transcript and outcome notes.
 */
export function buildCallJoinPrompt(session) {
    const s = validateCallSession(session);
    const label = PLATFORM_LABELS[s.platform] ?? s.platform;

    const lines = [
        `Join the ${label} (${s.platform}) call at ${s.destination}.`,
        s.record
            ? 'Disclosure: Clearly disclose AI participation and that the call is being recorded and transcribed when joining and whenever required by policy or law.'
            : 'Disclosure: Clearly disclose AI participation when joining and whenever required by policy or law.',
        s.audioDevice
            ? `Audio device: Route microphone and speaker through virtual audio device "${s.audioDevice}".`
            : 'Audio device: Route microphone and speaker through the configured virtual audio input/output device.',
        s.videoDevice
            ? `Video device: Route camera through virtual video device "${s.videoDevice}".`
            : 'Video device: Use the configured virtual camera device if video is enabled; otherwise join audio-only.',
        `Recording: ${s.record ? 'enabled' : 'disabled'}.`,
    ];

    if (s.maxSeconds !== undefined) {
        lines.push(`Maximum duration: ${s.maxSeconds} seconds. Hang up and exit cleanly when reached.`);
    }
    if (s.runId !== undefined) {
        lines.push(`CommandAGI run: ${s.runId}.`);
    }
    if (s.threadId !== undefined) {
        lines.push(`CommandAGI thread: ${s.threadId}.`);
    }
    if (s.brief !== undefined) {
        lines.push(`Brief: ${s.brief}`);
    }

    lines.push('Output: Stream speaker turns as canonical call.transcript records (sessionId, speaker, text, at, confidence?) and emit a concise call.outcome note (summary, participants, decisions, follow-ups) when the call ends.');
    lines.push('Exit cleanly when dismissed, when the call ends, or when asked to leave.');

    return lines.join('\n');
}

/**
 * Construct a canonical CommandAGI stream record for a call transcript utterance.
 */
export function callTranscriptRecord({ sessionId, speaker, text, at, confidence } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim())
        throw Error('callTranscriptRecord requires a non-empty sessionId string');
    if (typeof speaker !== 'string' || !speaker.trim())
        throw Error('callTranscriptRecord requires a non-empty speaker string');
    if (typeof text !== 'string' || !text.trim())
        throw Error('callTranscriptRecord requires a non-empty text string');

    let normalizedAt;
    if (typeof at === 'number' && Number.isFinite(at) && at >= 0) {
        normalizedAt = at;
    }
    else if (typeof at === 'string' && at.trim() && Number.isFinite(Date.parse(at.trim()))) {
        normalizedAt = at.trim();
    }
    else {
        throw Error('callTranscriptRecord requires a valid timestamp `at` (non-negative epoch ms or ISO date string)');
    }

    let normalizedConfidence;
    if (confidence !== undefined) {
        if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
            throw Error(`callTranscriptRecord confidence must be a finite number in [0, 1], got ${JSON.stringify(confidence)}`);
        }
        normalizedConfidence = confidence;
    }

    return {
        kind: 'call.transcript',
        sessionId: sessionId.trim(),
        speaker: speaker.trim(),
        text: text.trim(),
        at: normalizedAt,
        ...(normalizedConfidence !== undefined ? { confidence: normalizedConfidence } : {}),
    };
}
