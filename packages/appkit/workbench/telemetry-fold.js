/**
 * Pure detection and summary helpers for folding routine telemetry, heartbeat,
 * pulse check, and verbose status JSON dumps behind default-collapsed `<details>`
 * blocks in thread transcripts.
 *
 * Zero DOM, zero network, zero framework dependencies.
 */
import { l10n } from './i18n.js';

export const DEFAULT_MAX_INLINE_CHARS = 280;

const ROUTINE_KINDS = new Set(['telemetry', 'heartbeat', 'pulse', 'status']);
const HUMAN_ROLES = new Set(['user', 'human', 'person']);
const HUMAN_PREFIXES = ['user:', 'human:', 'person:'];

const ALERT_KINDS = new Set([
    'error',
    'alert',
    'halt',
    'escalate',
    'escalation',
    'incident',
    'exception',
    'warning',
    'warn',
]);

const ALERT_SEVERITIES = new Set([
    'error',
    'err',
    'fatal',
    'critical',
    'halt',
    'halted',
    'escalate',
    'escalated',
    'escalation',
    'high',
    'urgent',
    'warn',
    'warning',
    'bad',
    'p0',
    'p1',
]);

const ALERT_STATUSES = new Set([
    'error',
    'err',
    'failed',
    'fail',
    'fatal',
    'halt',
    'halted',
    'escalate',
    'escalated',
    'escalation',
    'blocked',
    'critical',
    'alert',
    'degraded',
    'down',
    'unhealthy',
    'warn',
    'warning',
    'bad',
]);

const ALERT_JSON_KEY_RE = /^(?:error|errors|err|fatal|halt|halted|escalate|escalated|escalation|critical|alert|alerts|failed|failure|failures|panic|oom|crash|crashed|breach|warning|warnings)$/i;
const BOOLEAN_HEALTH_JSON_KEY_RE = /^(?:ok|healthy|allClear|all_clear|passed)$/i;
const STATUS_JSON_KEY_RE = /^(?:status|state|level|severity|verdict|health)$/i;
const PROSE_JSON_KEY_RE = /^(?:message|detail|reason|title|summary|error)$/i;

const BENIGN_PAIR_RE = /\b(?:errors?|err|failures?|failed|halts?|halted|escalations?|escalated|alerts?|warnings?|critical|fatal|crashes?)\s*[:=]\s*(?:0|false|null|none|ok)\b/gi;
const BENIGN_COUNT_RE = /\b(?:0|no)\s+(?:errors?|failures?|alerts?|warnings?|halts?|escalations?|crashes?)\b/gi;
const ALERT_TEXT_RE = /\b(?:halt|halted|escalate|escalated|escalation|fatal|panic|oom|critical|outage|breach|crash|crashed|error|failed|failure|exception|unhealthy|degraded|blocked|p0|p1)\b/i;

const ROUTINE_TAG_RE = /^\[(telemetry|heartbeat|pulse|gpu[- ]telemetry|host[- ]telemetry|pulse[- ]check)\](?:[\s:]+|$)/i;
const FENCED_JSON_RE = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i;

const STRONG_TELEMETRY_KEYS = new Set([
    'telemetry',
    'heartbeat',
    'pulse',
    'metrics',
    'gpu',
    'gpus',
    'vram',
    'loadavg',
    'uptime',
]);

const TELEMETRY_KEYS = new Set([
    ...STRONG_TELEMETRY_KEYS,
    'ts',
    'timestamp',
    'time',
    'at',
    'cpu',
    'mem',
    'memory',
    'ram',
    'disk',
    'temp',
    'temperature',
    'util',
    'utilization',
    'load',
    'rss',
    'heap',
    'latency',
    'fps',
    'tps',
    'tokens',
    'throughput',
    'queue',
    'depth',
    'status',
    'health',
    'ok',
    'host',
    'node',
    'worker',
    'pid',
    'port',
    'leases',
    'lease',
    'jobs',
    'running',
    'idle',
    'active',
    'stats',
    'usage',
    'rate',
    'bytes',
    'pct',
    'percent',
    'power',
    'watts',
    'fan',
    'net',
    'io',
    'rx',
    'tx',
    'free',
    'used',
    'total',
    'available',
    'capacity',
    'check',
    'checks',
    'services',
    'targets',
    'summary',
    'allclear',
    'all_clear',
]);

const MAX_JSON_DEPTH = 6;
const MAX_SUMMARY_SNIPPET = 60;

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normLower(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function extractText(msg) {
    if (typeof msg.text === 'string') return msg.text;
    if (typeof msg.content === 'string') return msg.content;
    if (typeof msg.body === 'string') return msg.body;
    return '';
}

function extractMeta(msg) {
    return isPlainObject(msg.meta) ? msg.meta : {};
}

function parseJsonPayload(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    const fenced = FENCED_JSON_RE.exec(trimmed);
    const candidate = fenced ? fenced[1].trim() : trimmed;
    if (!candidate.startsWith('{') && !candidate.startsWith('['))
        return null;
    try {
        const parsed = JSON.parse(candidate);
        return (isPlainObject(parsed) || Array.isArray(parsed)) ? parsed : null;
    }
    catch {
        return null;
    }
}

function isBenignAlertValue(value) {
    if (value === null || value === undefined || value === false || value === 0)
        return true;
    if (typeof value === 'string') {
        const v = value.trim().toLowerCase();
        return v === '' || v === '0' || v === 'none' || v === 'ok' || v === 'clear' || v === 'false' || v === 'null';
    }
    if (Array.isArray(value))
        return value.length === 0;
    if (isPlainObject(value))
        return Object.keys(value).length === 0;
    return false;
}

function stringContainsAlert(value) {
    if (typeof value !== 'string' || !value)
        return false;
    const scrubbed = value
        .replace(BENIGN_PAIR_RE, ' ')
        .replace(BENIGN_COUNT_RE, ' ');
    return ALERT_TEXT_RE.test(scrubbed);
}

function jsonContainsAlert(node, depth = 0) {
    if (depth > MAX_JSON_DEPTH || node === null || typeof node !== 'object')
        return false;
    if (Array.isArray(node))
        return node.some(item => jsonContainsAlert(item, depth + 1));
    for (const [key, value] of Object.entries(node)) {
        if (ALERT_JSON_KEY_RE.test(key) && !isBenignAlertValue(value))
            return true;
        if (BOOLEAN_HEALTH_JSON_KEY_RE.test(key) && value === false)
            return true;
        if (STATUS_JSON_KEY_RE.test(key) && typeof value === 'string' && (ALERT_STATUSES.has(normLower(value)) || stringContainsAlert(value)))
            return true;
        if (PROSE_JSON_KEY_RE.test(key) && stringContainsAlert(value))
            return true;
        if (value !== null && typeof value === 'object' && jsonContainsAlert(value, depth + 1))
            return true;
    }
    return false;
}

function textContainsAlert(rawText, parsedJson) {
    if (!rawText)
        return false;
    if (parsedJson !== null)
        return jsonContainsAlert(parsedJson);
    return stringContainsAlert(rawText);
}

function collectTelemetryKeyHits(node, hits, depth = 0) {
    if (depth > 3 || node === null || typeof node !== 'object')
        return;
    if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 5); i++)
            collectTelemetryKeyHits(node[i], hits, depth + 1);
        return;
    }
    for (const [key, value] of Object.entries(node)) {
        const lk = key.toLowerCase();
        if (STRONG_TELEMETRY_KEYS.has(lk))
            hits.strong.add(lk);
        if (TELEMETRY_KEYS.has(lk))
            hits.all.add(lk);
        if (value !== null && typeof value === 'object')
            collectTelemetryKeyHits(value, hits, depth + 1);
    }
}

function looksLikeTelemetryJson(parsedJson) {
    if (parsedJson === null)
        return false;
    if (Array.isArray(parsedJson)) {
        if (parsedJson.length === 0 || !parsedJson.some(isPlainObject))
            return false;
    }
    const hits = { strong: new Set(), all: new Set() };
    collectTelemetryKeyHits(parsedJson, hits);
    return hits.strong.size >= 1 || hits.all.size >= 2;
}

function isHumanMessage(msg, meta) {
    const role = normLower(msg.role ?? msg.senderRole ?? meta.role);
    if (HUMAN_ROLES.has(role))
        return true;
    const from = normLower(msg.from ?? msg.author ?? msg.sender);
    if (HUMAN_ROLES.has(from) || HUMAN_PREFIXES.some(p => from.startsWith(p)))
        return true;
    if (normLower(msg.source) === 'human' || normLower(msg.kind) === 'human' || meta.human === true)
        return true;
    return false;
}

function hasAlertMetadata(msg, meta) {
    if (msg.isError === true || Boolean(msg.error) || Boolean(meta.error))
        return true;
    const kind = normLower(msg.kind ?? msg.type ?? meta.kind);
    if (ALERT_KINDS.has(kind))
        return true;
    const severity = normLower(msg.severity ?? msg.level ?? msg.attentionSeverity ?? meta.severity ?? meta.level);
    if (ALERT_SEVERITIES.has(severity))
        return true;
    const status = normLower(msg.status ?? meta.status);
    if (ALERT_STATUSES.has(status))
        return true;
    return false;
}

function detectCategory(msg, meta, text) {
    const kind = normLower(msg.kind ?? msg.type ?? meta.kind);
    if (kind === 'heartbeat') return 'heartbeat';
    if (kind === 'pulse') return 'pulse';
    if (kind === 'status') return 'status';
    if (kind === 'telemetry') return 'telemetry';
    const tag = ROUTINE_TAG_RE.exec(text.trim());
    if (tag) {
        const name = tag[1].toLowerCase();
        if (name.includes('heartbeat')) return 'heartbeat';
        if (name.includes('pulse')) return 'pulse';
        return 'telemetry';
    }
    return 'telemetry';
}

function labelForCategory(category) {
    if (category === 'heartbeat') return l10n('workbench.ui.heartbeat', 'Heartbeat');
    if (category === 'pulse') return l10n('workbench.ui.pulse-check', 'Pulse check');
    if (category === 'status') return l10n('workbench.ui.status-update', 'Status update');
    return l10n('workbench.ui.routine-telemetry', 'Routine telemetry');
}

function isAllClear(category, parsedJson, text) {
    if (isPlainObject(parsedJson)) {
        if (parsedJson.allClear === true || parsedJson.all_clear === true || parsedJson.healthy === true)
            return true;
        if (parsedJson.ok === true && (category === 'pulse' || category === 'heartbeat'))
            return true;
    }
    return /\ball\s+clear\b/i.test(text);
}

/**
 * Returns `true` when `msg` is a routine telemetry, heartbeat, pulse check, or
 * verbose status JSON message that should render collapsed by default.
 *
 * Never collapses human messages, errors, `halt`/`escalate` alerts, warnings,
 * or substantive prose replies.
 */
export function isRoutineTelemetryMessage(msg, options = {}) {
    if (!isPlainObject(msg))
        return false;
    const maxInlineChars = Number.isFinite(options.maxInlineChars) && options.maxInlineChars >= 0
        ? options.maxInlineChars
        : DEFAULT_MAX_INLINE_CHARS;
    const meta = extractMeta(msg);

    if (msg.routine === false || meta.routine === false)
        return false;
    if (isHumanMessage(msg, meta))
        return false;
    if (hasAlertMetadata(msg, meta))
        return false;

    const text = extractText(msg);
    const trimmed = text.trim();
    const parsedJson = parseJsonPayload(trimmed);

    if (textContainsAlert(trimmed, parsedJson))
        return false;

    if (msg.routine === true || meta.routine === true)
        return true;

    const kind = normLower(msg.kind ?? msg.type ?? meta.kind);
    if (ROUTINE_KINDS.has(kind))
        return true;

    if (ROUTINE_TAG_RE.test(trimmed))
        return true;

    if (trimmed.length > maxInlineChars && /\r?\n/.test(trimmed) && looksLikeTelemetryJson(parsedJson))
        return true;

    return false;
}

/**
 * Returns a crisp, single-line `<summary>` label for a folded telemetry message
 * (for example, `"Routine telemetry · 14 lines"` or `"Pulse check · All clear"`).
 */
export function summarizeTelemetryMessage(msg) {
    if (!isPlainObject(msg))
        return l10n('workbench.ui.routine-telemetry', 'Routine telemetry');
    const meta = extractMeta(msg);
    const text = extractText(msg);
    const trimmed = text.trim();
    const parsedJson = parseJsonPayload(trimmed);
    const category = detectCategory(msg, meta, trimmed);
    const label = labelForCategory(category);

    if (isAllClear(category, parsedJson, trimmed))
        return l10n('workbench.ui.label-all-clear', '{label} · All clear', { label });

    if (!trimmed)
        return label;

    const lines = trimmed.split(/\r?\n/).length;
    if (lines > 1)
        return `${label} · ${lines} lines`;

    if (isPlainObject(parsedJson) && parsedJson.ok === true)
        return `${label} · OK`;

    const body = trimmed
        .replace(ROUTINE_TAG_RE, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!body)
        return label;
    if (body.length <= MAX_SUMMARY_SNIPPET)
        return `${label} · ${body}`;
    return `${label} · ${body.slice(0, MAX_SUMMARY_SNIPPET - 1).trimEnd()}…`;
}
