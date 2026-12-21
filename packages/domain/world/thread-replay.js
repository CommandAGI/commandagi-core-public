/**
 * Pure, zero-dependency thread context replay (`inject-replay`) ontology.
 *
 * Curates an ordered slice of messages from a source thread and packages it
 * with provenance metadata so an operator can continue a conversation inside a
 * distinct operational thread without re-explaining prior context.
 */

export const REPLAY_KIND = 'thread_context_replay';

export const REPLAY_ROLES = Object.freeze(['user', 'assistant', 'system']);

export const MAX_REPLAY_MESSAGES = 100;

const ROLE_SET = new Set(REPLAY_ROLES);

function badRequest(message, code = 'invalid_replay_argument') {
    const err = new Error(message);
    err.status = 400;
    err.code = code;
    return err;
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRequiredId(value, fieldName, code) {
    if (typeof value !== 'string') {
        throw badRequest(`${fieldName} must be a non-empty string`, code);
    }
    const trimmed = value.trim();
    if (!trimmed) {
        throw badRequest(`${fieldName} must be a non-empty string`, code);
    }
    return trimmed;
}

function normalizeOptionalString(value, fieldName) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
        throw badRequest(`${fieldName} must be a string when provided`, `invalid_${fieldName}`);
    }
    const trimmed = value.trim();
    return trimmed || null;
}

function normalizeTimestamp(value, fieldName, { required = false } = {}) {
    if (value === undefined || value === null) {
        if (required) return new Date().toISOString();
        return null;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw badRequest(`${fieldName} must be a valid timestamp`, `invalid_${fieldName}`);
        }
        return new Date(value).toISOString();
    }
    if (value instanceof Date) {
        if (!Number.isFinite(value.getTime())) {
            throw badRequest(`${fieldName} must be a valid timestamp`, `invalid_${fieldName}`);
        }
        return value.toISOString();
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
            if (required) return new Date().toISOString();
            return null;
        }
        const parsed = Date.parse(trimmed);
        if (!Number.isFinite(parsed)) {
            throw badRequest(`${fieldName} must be a valid ISO timestamp`, `invalid_${fieldName}`);
        }
        return new Date(parsed).toISOString();
    }
    throw badRequest(`${fieldName} must be a valid timestamp`, `invalid_${fieldName}`);
}

function isValidIsoTimestamp(value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    return Number.isFinite(Date.parse(value));
}

function hashHex64(input) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= ch + i;
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
    const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
    return `${p1}${p2}`;
}

function quoteMarkdownLines(text) {
    return text.split(/\r?\n/).map(line => (line.length > 0 ? `> ${line}` : '>')).join('\n');
}

/**
 * Build a validated `thread_context_replay` packet from a curated message slice.
 */
export function buildReplayPacket(input) {
    if (!isPlainObject(input)) {
        throw badRequest('replay input must be an object', 'invalid_replay_input');
    }

    const sourceThreadId = normalizeRequiredId(input.sourceThreadId, 'sourceThreadId', 'missing_source_thread_id');
    const targetThreadId = normalizeRequiredId(input.targetThreadId, 'targetThreadId', 'missing_target_thread_id');

    if (sourceThreadId === targetThreadId) {
        throw badRequest(
            `cannot replay thread "${sourceThreadId}" into itself`,
            'self_replay_forbidden',
        );
    }

    if (!Array.isArray(input.messages)) {
        throw badRequest('messages must be an array', 'invalid_messages');
    }
    if (input.messages.length === 0) {
        throw badRequest('messages must contain at least one message', 'empty_messages');
    }
    if (input.messages.length > MAX_REPLAY_MESSAGES) {
        throw badRequest(
            `messages exceeds maximum replay size of ${MAX_REPLAY_MESSAGES} (got ${input.messages.length})`,
            'too_many_messages',
        );
    }

    const operator = normalizeOptionalString(input.operator, 'operator');
    const note = normalizeOptionalString(input.note, 'note');
    const createdAt = normalizeTimestamp(input.now, 'now', { required: true });

    const messages = input.messages.map((raw, index) => {
        if (!isPlainObject(raw)) {
            throw badRequest(`messages[${index}] must be an object`, 'invalid_message');
        }
        const role = typeof raw.role === 'string' ? raw.role.trim().toLowerCase() : '';
        if (!ROLE_SET.has(role)) {
            throw badRequest(
                `messages[${index}].role must be one of: ${REPLAY_ROLES.join(', ')}`,
                'invalid_message_role',
            );
        }
        if (typeof raw.text !== 'string' || !raw.text.trim()) {
            throw badRequest(`messages[${index}].text must be a non-empty string`, 'empty_message_text');
        }
        const originMessageId = normalizeOptionalString(raw.id, `messages[${index}].id`);
        const originTs = normalizeTimestamp(raw.ts, `messages[${index}].ts`, { required: false });

        return {
            index,
            role,
            text: raw.text,
            originMessageId,
            originTs,
            replayedFrom: sourceThreadId,
        };
    });

    const digestInput = JSON.stringify({
        kind: REPLAY_KIND,
        sourceThreadId,
        targetThreadId,
        operator,
        note,
        createdAt,
        messages,
    });
    const replayId = `replay-${hashHex64(digestInput)}`;

    return {
        kind: REPLAY_KIND,
        replayId,
        sourceThreadId,
        targetThreadId,
        operator,
        note,
        createdAt,
        count: messages.length,
        messages,
    };
}

/**
 * Strictly validate a `thread_context_replay` packet.
 */
export function validateReplayPacket(packet) {
    const errors = [];
    const push = (code, path, message) => {
        errors.push({ code, path, message });
    };

    if (!isPlainObject(packet)) {
        push('invalid_packet', '', 'replay packet must be an object');
        return { ok: false, valid: false, errors };
    }

    if (packet.kind !== REPLAY_KIND) {
        push('invalid_kind', 'kind', `kind must be "${REPLAY_KIND}"`);
    }

    if (typeof packet.replayId !== 'string' || !packet.replayId.trim()) {
        push('missing_replay_id', 'replayId', 'replayId must be a non-empty string');
    }

    const sourceValid = typeof packet.sourceThreadId === 'string' && packet.sourceThreadId.trim().length > 0;
    const targetValid = typeof packet.targetThreadId === 'string' && packet.targetThreadId.trim().length > 0;
    const sourceId = sourceValid ? packet.sourceThreadId.trim() : null;
    const targetId = targetValid ? packet.targetThreadId.trim() : null;

    if (!sourceValid) {
        push('missing_source_thread_id', 'sourceThreadId', 'sourceThreadId must be a non-empty string');
    }
    if (!targetValid) {
        push('missing_target_thread_id', 'targetThreadId', 'targetThreadId must be a non-empty string');
    }
    if (sourceId && targetId && sourceId === targetId) {
        push('self_replay_forbidden', 'targetThreadId', `cannot replay thread "${sourceId}" into itself`);
    }

    if (packet.operator !== null && (typeof packet.operator !== 'string' || !packet.operator.trim())) {
        push('invalid_operator', 'operator', 'operator must be null or a non-empty string');
    }

    if (packet.note !== null && (typeof packet.note !== 'string' || !packet.note.trim())) {
        push('invalid_note', 'note', 'note must be null or a non-empty string');
    }

    if (!isValidIsoTimestamp(packet.createdAt)) {
        push('invalid_created_at', 'createdAt', 'createdAt must be a valid ISO timestamp string');
    }

    if (!Array.isArray(packet.messages)) {
        push('invalid_messages', 'messages', 'messages must be an array');
        return { ok: false, valid: false, errors };
    }

    if (packet.messages.length === 0) {
        push('empty_messages', 'messages', 'messages must contain at least one message');
    } else if (packet.messages.length > MAX_REPLAY_MESSAGES) {
        push(
            'too_many_messages',
            'messages',
            `messages exceeds maximum replay size of ${MAX_REPLAY_MESSAGES} (got ${packet.messages.length})`,
        );
    }

    if (typeof packet.count !== 'number' || !Number.isInteger(packet.count) || packet.count !== packet.messages.length) {
        push('count_mismatch', 'count', `count (${packet.count}) must match messages.length (${packet.messages.length})`);
    }

    for (let i = 0; i < packet.messages.length; i++) {
        const msg = packet.messages[i];
        const path = `messages[${i}]`;
        if (!isPlainObject(msg)) {
            push('invalid_message', path, `${path} must be an object`);
            continue;
        }
        if (msg.index !== i) {
            push('invalid_message_index', `${path}.index`, `${path}.index must equal ${i}`);
        }
        if (typeof msg.role !== 'string' || !ROLE_SET.has(msg.role)) {
            push(
                'invalid_message_role',
                `${path}.role`,
                `${path}.role must be one of: ${REPLAY_ROLES.join(', ')}`,
            );
        }
        if (typeof msg.text !== 'string' || !msg.text.trim()) {
            push('empty_message_text', `${path}.text`, `${path}.text must be a non-empty string`);
        }
        if (msg.originMessageId !== null && (typeof msg.originMessageId !== 'string' || !msg.originMessageId.trim())) {
            push(
                'invalid_origin_message_id',
                `${path}.originMessageId`,
                `${path}.originMessageId must be null or a non-empty string`,
            );
        }
        if (msg.originTs !== null && !isValidIsoTimestamp(msg.originTs)) {
            push(
                'invalid_origin_ts',
                `${path}.originTs`,
                `${path}.originTs must be null or a valid ISO timestamp string`,
            );
        }
        if (typeof msg.replayedFrom !== 'string' || !msg.replayedFrom.trim()) {
            push('missing_replayed_from', `${path}.replayedFrom`, `${path}.replayedFrom must be a non-empty string`);
        } else if (sourceId && msg.replayedFrom !== sourceId) {
            push(
                'replayed_from_mismatch',
                `${path}.replayedFrom`,
                `${path}.replayedFrom ("${msg.replayedFrom}") must match sourceThreadId ("${sourceId}")`,
            );
        }
    }

    const ok = errors.length === 0;
    return { ok, valid: ok, errors };
}

/**
 * Render a validated replay packet as clean markdown with provenance metadata.
 */
export function renderReplayMarkdown(packet) {
    const check = validateReplayPacket(packet);
    if (!check.ok) {
        const first = check.errors[0];
        throw badRequest(
            `invalid replay packet: ${first ? first.message : 'schema validation failed'}`,
            first ? first.code : 'invalid_replay_packet',
        );
    }

    const lines = [
        `### Context Replay (\`${packet.replayId}\`)`,
        '',
        `- **Source thread:** \`${packet.sourceThreadId}\``,
        `- **Target thread:** \`${packet.targetThreadId}\``,
    ];
    if (packet.operator) {
        lines.push(`- **Operator:** \`${packet.operator}\``);
    }
    lines.push(`- **Created at:** \`${packet.createdAt}\``);
    lines.push(`- **Messages:** ${packet.count}`);
    if (packet.note) {
        lines.push(`- **Note:** ${packet.note}`);
    }

    for (const msg of packet.messages) {
        const provenance = [];
        if (msg.originMessageId) {
            provenance.push(`origin \`${msg.originMessageId}\``);
        }
        if (msg.originTs) {
            provenance.push(`\`${msg.originTs}\``);
        }
        provenance.push(`from \`${msg.replayedFrom}\``);

        lines.push('');
        lines.push(`**${msg.index + 1}. ${msg.role}** (${provenance.join(' · ')})`);
        lines.push(quoteMarkdownLines(msg.text));
    }

    return lines.join('\n');
}
