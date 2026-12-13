/**
 * First-Class Process Intelligence & Operational Outcome Ledger (docs/process-intelligence.md).
 *
 * Models real-world repeatable operational processes (`process.tsx`), hash-chained append-only outcome
 * ledgers (`outcomes.jsonl`), strict categorical data-rights scopes (never ordinal tiers), quantified
 * execution priors (cost drift, lead-time slippage, failure modes, institutional blockers), and
 * empirical counterparty / integration reliability scoring.
 *
 * Pure: WebCrypto via seals.js only (no DOM, no Node builtins, pure ASCII for Workers/browsers/Node).
 */
import { sha256, hex, canonical } from './seals.js';

export const OUTCOME_HASH_DOMAIN = 'commandagi.process-outcome\n';

/**
 * Categorical data-rights and intelligence scopes (strictly categorical, never ordinal).
 */
export const DATA_SCOPES = Object.freeze({
    org_private: Object.freeze({
        id: 'org_private',
        label: 'Org-Private Operational Intelligence',
        shortLabel: 'Org-Private',
        description: 'Private operational intelligence owned exclusively by the originating organization. Never shared across tenants or exposed to public, platform, or benchmark queries.',
    }),
    public_and_platform: Object.freeze({
        id: 'public_and_platform',
        label: 'Public & Platform Corpus',
        shortLabel: 'Public & Platform',
        description: 'Publicly verifiable facts, open datasets, and platform-owned operational telemetry cleared for platform-wide use.',
    }),
    benchmark_opt_in: Object.freeze({
        id: 'benchmark_opt_in',
        label: 'Opt-In Anonymized Benchmarks',
        shortLabel: 'Opt-In Benchmarks',
        description: 'Explicitly opted-in, de-identified operational outcome metrics aggregated for cross-organization reliability, cost, and lead-time benchmarks.',
    }),
});

export const DATA_SCOPE_IDS = Object.freeze(['org_private', 'public_and_platform', 'benchmark_opt_in']);

export const PROCESS_OUTCOMES = Object.freeze(['succeeded', 'partial', 'failed', 'blocked']);

export const PROCESS_FOLDER_ANATOMY = Object.freeze({
    definition: 'process.tsx',
    runsDir: 'runs/',
    notesDir: 'notes/',
    outcomesLedger: 'outcomes.jsonl',
    dataDir: 'data/',
});

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ORDINAL_TIER_RE = /\btier[\s_-]*[1-9]\b/i;

const isFiniteNonNeg = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v);
const nonEmptyString = v => typeof v === 'string' && v.trim().length > 0;
const round4 = v => Math.round(v * 10000) / 10000;

function quantile(sorted, p) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return round4(sorted[0]);
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return round4(sorted[lo]);
    return round4(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

function sortedNums(values) {
    return values.filter(isFiniteNum).sort((a, b) => a - b);
}

export function isValidDataScope(scope) {
    return typeof scope === 'string' && Object.hasOwn(DATA_SCOPES, scope);
}

function assertValidDataScope(scope, context = 'dataScope') {
    if (typeof scope === 'string' && ORDINAL_TIER_RE.test(scope))
        throw Error(`${context}: ordinal tier labels (${JSON.stringify(scope)}) are forbidden; use categorical scopes (${DATA_SCOPE_IDS.join(', ')})`);
    if (!isValidDataScope(scope))
        throw Error(`${context}: must be one of ${DATA_SCOPE_IDS.join(', ')} (got ${JSON.stringify(scope)})`);
    return scope;
}

function normalizeStep(step, index) {
    if (typeof step === 'string') {
        const title = step.trim();
        return Object.freeze({
            id: `step-${index + 1}`,
            title,
            actor: 'agent_or_human',
            humanGate: false,
            externalSystem: null,
            notes: null,
        });
    }
    const s = step && typeof step === 'object' ? step : {};
    return Object.freeze({
        id: nonEmptyString(s.id) ? s.id.trim() : `step-${index + 1}`,
        title: nonEmptyString(s.title) ? s.title.trim() : '',
        actor: nonEmptyString(s.actor) ? s.actor.trim() : 'agent_or_human',
        humanGate: Boolean(s.humanGate),
        externalSystem: nonEmptyString(s.externalSystem) ? s.externalSystem.trim() : null,
        notes: nonEmptyString(s.notes) ? s.notes.trim() : null,
    });
}

function normalizeStringList(list) {
    if (!Array.isArray(list)) return Object.freeze([]);
    return Object.freeze(list.filter(nonEmptyString).map(v => v.trim()));
}

/**
 * Validate a canonical `process.tsx` declaration without throwing.
 * Returns `{ ok, errors, warnings, process }`.
 */
export function validateProcess(input) {
    const errors = [];
    const warnings = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, errors: ['Process definition must be an object.'], warnings, process: null };
    }

    const slug = nonEmptyString(input.slug) ? input.slug.trim() : '';
    const id = nonEmptyString(input.id) ? input.id.trim() : (slug ? `process:${slug}` : '');
    const title = nonEmptyString(input.title) ? input.title.trim() : '';
    const domain = nonEmptyString(input.domain) ? input.domain.trim() : '';
    const capabilityRef = nonEmptyString(input.capabilityRef) ? input.capabilityRef.trim() : null;
    const rawScope = input.dataScope ?? 'org_private';

    if (!slug) errors.push('slug is required.');
    else if (!SLUG_RE.test(slug)) errors.push(`slug "${slug}" must be lowercase kebab-case (a-z, 0-9, hyphens).`);
    if (!id) errors.push('id is required.');
    if (!title) errors.push('title is required.');
    if (!domain) errors.push('domain is required.');

    if (typeof rawScope === 'string' && ORDINAL_TIER_RE.test(rawScope)) {
        errors.push(`dataScope "${rawScope}" uses forbidden ordinal tier numbering; use categorical scopes (${DATA_SCOPE_IDS.join(', ')}).`);
    } else if (!isValidDataScope(rawScope)) {
        errors.push(`dataScope must be one of ${DATA_SCOPE_IDS.join(', ')} (got ${JSON.stringify(rawScope)}).`);
    }

    if (!Array.isArray(input.steps) || input.steps.length === 0) {
        errors.push('steps must be a non-empty array.');
    }
    const steps = Array.isArray(input.steps) ? input.steps.map(normalizeStep) : [];
    const seenStepIds = new Set();
    for (const [idx, s] of steps.entries()) {
        if (!s.title) errors.push(`steps[${idx}].title is required.`);
        if (seenStepIds.has(s.id)) errors.push(`steps[${idx}].id "${s.id}" is duplicated.`);
        seenStepIds.add(s.id);
    }

    if (input.expectedCostUsd !== undefined && input.expectedCostUsd !== null && !isFiniteNonNeg(input.expectedCostUsd)) {
        errors.push('expectedCostUsd must be a non-negative finite number when provided.');
    }
    if (input.expectedLeadTimeHours !== undefined && input.expectedLeadTimeHours !== null && !isFiniteNonNeg(input.expectedLeadTimeHours)) {
        errors.push('expectedLeadTimeHours must be a non-negative finite number when provided.');
    }

    const externalSystems = normalizeStringList(input.externalSystems);
    const successCriteria = normalizeStringList(input.successCriteria);
    const humanGates = normalizeStringList(input.humanGates);

    if (!successCriteria.length) warnings.push('successCriteria is empty; declare explicit verification criteria for completed runs.');
    if (!humanGates.length && steps.every(s => !s.humanGate)) {
        warnings.push('No humanGates declared; verify whether external commitments require explicit human approval.');
    }

    const provenance = input.provenance && typeof input.provenance === 'object' && !Array.isArray(input.provenance)
        ? Object.freeze({ ...input.provenance })
        : Object.freeze({ owner: 'org-commandagi', source: 'process.tsx' });

    const normalized = Object.freeze({
        kind: 'commandagi.process',
        id,
        slug,
        title,
        domain,
        capabilityRef,
        dataScope: isValidDataScope(rawScope) ? rawScope : 'org_private',
        externalSystems,
        steps: Object.freeze(steps),
        expectedCostUsd: isFiniteNonNeg(input.expectedCostUsd) ? input.expectedCostUsd : null,
        expectedLeadTimeHours: isFiniteNonNeg(input.expectedLeadTimeHours) ? input.expectedLeadTimeHours : null,
        successCriteria,
        humanGates,
        provenance,
    });

    return { ok: errors.length === 0, errors, warnings, process: errors.length === 0 ? normalized : null };
}

/**
 * Define and freeze a canonical `process.tsx` declaration. Throws on validation errors.
 */
export function defineProcess(input) {
    const res = validateProcess(input);
    if (!res.ok) throw Error(`Invalid process definition: ${res.errors.join(' ')}`);
    return res.process;
}

/**
 * Strip comments and extract a balanced object literal from `defineProcess({ ... })` without eval.
 */
function stripJsComments(src) {
    let out = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
        const ch = src[i], next = src[i + 1];
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < n && src[i] !== '\n') i++;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
            i += 2;
            out += ' ';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const q = ch;
            out += ch;
            i++;
            while (i < n) {
                const c = src[i++];
                out += c;
                if (c === '\\' && i < n) { out += src[i++]; continue; }
                if (c === q) break;
            }
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

/**
 * Minimal CSP-safe recursive-descent parser for JS object/array/primitive literals (no eval/Function).
 */
function parseJsLiteral(source) {
    const s = stripJsComments(source);
    let i = 0;
    const n = s.length;
    const ws = () => { while (i < n && /\s/.test(s[i])) i++; };
    const parseString = () => {
        const q = s[i++];
        let out = '';
        while (i < n) {
            const c = s[i++];
            if (c === '\\' && i < n) {
                const e = s[i++];
                if (e === 'n') out += '\n';
                else if (e === 'r') out += '\r';
                else if (e === 't') out += '\t';
                else out += e;
                continue;
            }
            if (c === q) return out;
            out += c;
        }
        throw Error('Unterminated string literal');
    };
    const parseValue = () => {
        ws();
        if (i >= n) throw Error('Unexpected end of input');
        const c = s[i];
        if (c === '{') return parseObject();
        if (c === '[') return parseArray();
        if (c === '"' || c === "'" || c === '`') return parseString();
        if (c === '-' || (c >= '0' && c <= '9')) {
            const m = /^-?\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?(?:[eE][+-]?\d+)?/.exec(s.slice(i));
            if (!m) throw Error(`Invalid number at offset ${i}`);
            i += m[0].length;
            return Number(m[0].replace(/_/g, ''));
        }
        const ident = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(s.slice(i));
        if (ident) {
            i += ident[0].length;
            if (ident[0] === 'true') return true;
            if (ident[0] === 'false') return false;
            if (ident[0] === 'null') return null;
            if (ident[0] === 'undefined') return undefined;
            if (ident[0].startsWith('DATA_SCOPES.')) {
                const key = ident[0].slice('DATA_SCOPES.'.length).split('.')[0];
                if (isValidDataScope(key)) return key;
            }
            return ident[0];
        }
        throw Error(`Unexpected token "${c}" at offset ${i}`);
    };
    const parseArray = () => {
        i++; // '['
        const arr = [];
        ws();
        while (i < n && s[i] !== ']') {
            arr.push(parseValue());
            ws();
            if (s[i] === ',') { i++; ws(); }
        }
        if (s[i] !== ']') throw Error('Expected "]"');
        i++;
        return arr;
    };
    const parseObject = () => {
        i++; // '{'
        const obj = {};
        ws();
        while (i < n && s[i] !== '}') {
            let key;
            if (s[i] === '"' || s[i] === "'" || s[i] === '`') key = parseString();
            else {
                const m = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(s.slice(i));
                if (!m) throw Error(`Expected property key at offset ${i}`);
                key = m[0];
                i += m[0].length;
            }
            ws();
            if (s[i] !== ':') throw Error(`Expected ":" after key "${key}"`);
            i++;
            obj[key] = parseValue();
            ws();
            if (s[i] === ',') { i++; ws(); }
        }
        if (s[i] !== '}') throw Error('Expected "}"');
        i++;
        return obj;
    };
    return parseValue();
}

/**
 * Static CSP-safe extractor for `process.tsx`, `*.process.json`, or `<process ...>` source text.
 * Returns `{ ok, process, outcomes?, playbook?, errors, warnings }`.
 */
export function parseProcessSource(source, filePath = '') {
    const text = String(source ?? '').trim();
    if (!text) return { ok: false, process: null, errors: ['Empty process file.'], warnings: [] };

    if (/\.json$/i.test(String(filePath)) || text.startsWith('{')) {
        try {
            const raw = JSON.parse(text);
            const procInput = raw.process && typeof raw.process === 'object' ? raw.process : raw;
            const res = validateProcess(procInput);
            return {
                ...res,
                outcomes: Array.isArray(raw.outcomes) ? raw.outcomes : null,
                playbook: typeof raw.playbook === 'string' ? raw.playbook : (typeof raw.notes === 'string' ? raw.notes : null),
            };
        } catch (err) {
            return { ok: false, process: null, errors: [err instanceof Error ? err.message : String(err)], warnings: [] };
        }
    }

    const stripped = stripJsComments(text);
    const callMatch = /\bdefineProcess\s*\(\s*(\{)/.exec(stripped);
    if (callMatch) {
        const start = callMatch.index + callMatch[0].length - 1;
        let depth = 0, end = -1;
        for (let i = start; i < stripped.length; i++) {
            const c = stripped[i];
            if (c === '"' || c === "'" || c === '`') {
                const q = c;
                i++;
                while (i < stripped.length) {
                    if (stripped[i] === '\\') { i += 2; continue; }
                    if (stripped[i] === q) break;
                    i++;
                }
                continue;
            }
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) { end = i + 1; break; }
            }
        }
        if (end > start) {
            try {
                const obj = parseJsLiteral(stripped.slice(start, end));
                return { ...validateProcess(obj), outcomes: null, playbook: null };
            } catch (err) {
                return { ok: false, process: null, errors: [`Could not parse defineProcess object: ${err instanceof Error ? err.message : String(err)}`], warnings: [] };
            }
        }
    }

    // Fallback: JSX `<process slug="..." title="..." domain="..." dataScope="..." />`
    const jsxTag = /<process\b([^>]*)>/i.exec(stripped);
    if (jsxTag) {
        const attrs = {};
        const attrRe = /\b([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^{}]+)\})/g;
        for (let m; (m = attrRe.exec(jsxTag[1]));) {
            const rawVal = m[2] ?? m[3] ?? m[4];
            if (m[4] !== undefined) {
                const num = Number(rawVal.trim());
                attrs[m[1]] = Number.isFinite(num) ? num : rawVal.trim().replace(/^['"]|['"]$/g, '');
            } else {
                attrs[m[1]] = rawVal;
            }
        }
        const steps = [];
        const stepRe = /<step\b([^>]*)\/?>/gi;
        for (let m; (m = stepRe.exec(stripped));) {
            const titleM = /\btitle\s*=\s*["']([^"']+)["']/.exec(m[1]);
            const idM = /\bid\s*=\s*["']([^"']+)["']/.exec(m[1]);
            const gateM = /\bhumanGate\b/.exec(m[1]);
            if (titleM) steps.push({ id: idM?.[1], title: titleM[1], humanGate: Boolean(gateM) });
        }
        if (!steps.length) steps.push({ id: 'step-1', title: 'Execute declared process' });
        return { ...validateProcess({ ...attrs, steps }), outcomes: null, playbook: null };
    }

    return { ok: false, process: null, errors: ['No defineProcess({...}), JSON process object, or <process> declaration found.'], warnings: [] };
}

function outcomePayloadForHash(entry) {
    const out = {};
    const fields = [
        'id',
        'processSlug',
        'runRef',
        'recordedAt',
        'relationshipId',
        'capabilityId',
        'integrationId',
        'quotedCostUsd',
        'actualCostUsd',
        'quotedLeadTimeHours',
        'actualLeadTimeHours',
        'outcome',
        'failureMode',
        'blockerSource',
        'notesRef',
        'dataScope',
        'evidenceRef',
        'prevHash',
    ];
    for (const k of fields) {
        if (entry[k] !== undefined) out[k] = entry[k];
    }
    return out;
}

/**
 * Compute deterministic SHA-256 hash for an outcome entry (excluding `hash`) via seals.js canonical JSON.
 */
export async function computeOutcomeHash(entryWithoutHash) {
    const payload = outcomePayloadForHash(entryWithoutHash);
    return hex(await sha256(OUTCOME_HASH_DOMAIN + canonical(payload)));
}

function extractEntries(ledger) {
    if (!ledger) return [];
    if (Array.isArray(ledger)) return ledger;
    if (typeof ledger === 'string') return parseOutcomesJsonl(ledger).entries;
    if (Array.isArray(ledger.entries)) return ledger.entries;
    throw Error('ledger must be an array of entries, a { entries } object, or a JSONL string');
}

function validateOutcomeInput(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw Error('Outcome entry must be an object');
    }
    if (!nonEmptyString(entry.id)) throw Error('Outcome entry requires non-empty id');
    if (!nonEmptyString(entry.processSlug) || !SLUG_RE.test(entry.processSlug.trim())) {
        throw Error(`Outcome entry requires valid kebab-case processSlug (got ${JSON.stringify(entry.processSlug)})`);
    }
    if (!nonEmptyString(entry.runRef)) throw Error('Outcome entry requires non-empty runRef');
    if (!nonEmptyString(entry.recordedAt)) throw Error('Outcome entry requires non-empty recordedAt ISO timestamp');
    if (!PROCESS_OUTCOMES.includes(entry.outcome)) {
        throw Error(`Outcome entry outcome must be one of ${PROCESS_OUTCOMES.join(', ')} (got ${JSON.stringify(entry.outcome)})`);
    }
    assertValidDataScope(entry.dataScope, 'Outcome entry dataScope');
    for (const f of ['quotedCostUsd', 'actualCostUsd', 'quotedLeadTimeHours', 'actualLeadTimeHours']) {
        if (entry[f] !== undefined && entry[f] !== null && !isFiniteNonNeg(entry[f])) {
            throw Error(`Outcome entry ${f} must be a non-negative finite number when provided`);
        }
    }
}

/**
 * Append a new SHA-256 hash-chained OperationalOutcome entry to `ledger`.
 * Returns `{ entry, entries, line }`.
 */
export async function recordOperationalOutcome(ledger, entry) {
    const existing = extractEntries(ledger);
    validateOutcomeInput(entry);
    if (existing.some(e => e.id === entry.id.trim())) {
        throw Error(`Duplicate outcome entry id "${entry.id.trim()}"`);
    }
    const prevHash = existing.length ? existing[existing.length - 1].hash ?? null : null;
    if (existing.length && !SHA256_HEX_RE.test(prevHash ?? '')) {
        throw Error('Cannot append to ledger whose previous tail entry lacks a valid SHA-256 hash');
    }

    const normalized = {
        id: entry.id.trim(),
        processSlug: entry.processSlug.trim(),
        runRef: entry.runRef.trim(),
        recordedAt: entry.recordedAt.trim(),
        ...(nonEmptyString(entry.relationshipId) ? { relationshipId: entry.relationshipId.trim() } : {}),
        ...(nonEmptyString(entry.capabilityId) ? { capabilityId: entry.capabilityId.trim() } : {}),
        ...(nonEmptyString(entry.integrationId) ? { integrationId: entry.integrationId.trim() } : {}),
        ...(isFiniteNonNeg(entry.quotedCostUsd) ? { quotedCostUsd: entry.quotedCostUsd } : {}),
        ...(isFiniteNonNeg(entry.actualCostUsd) ? { actualCostUsd: entry.actualCostUsd } : {}),
        ...(isFiniteNonNeg(entry.quotedLeadTimeHours) ? { quotedLeadTimeHours: entry.quotedLeadTimeHours } : {}),
        ...(isFiniteNonNeg(entry.actualLeadTimeHours) ? { actualLeadTimeHours: entry.actualLeadTimeHours } : {}),
        outcome: entry.outcome,
        ...(nonEmptyString(entry.failureMode) ? { failureMode: entry.failureMode.trim() } : {}),
        ...(nonEmptyString(entry.blockerSource) ? { blockerSource: entry.blockerSource.trim() } : {}),
        ...(nonEmptyString(entry.notesRef) ? { notesRef: entry.notesRef.trim() } : {}),
        dataScope: entry.dataScope,
        ...(nonEmptyString(entry.evidenceRef) ? { evidenceRef: entry.evidenceRef.trim() } : {}),
        prevHash,
    };
    const hash = await computeOutcomeHash(normalized);
    const chained = Object.freeze({ ...normalized, hash });
    const entries = Object.freeze([...existing, chained]);
    const line = serializeOutcomeJsonl(chained);
    return { entry: chained, entries, line };
}

/**
 * Serialize a single outcome entry (no trailing newline) or an array of entries (JSONL with trailing newline).
 */
export function serializeOutcomeJsonl(entriesOrEntry) {
    if (Array.isArray(entriesOrEntry)) {
        if (!entriesOrEntry.length) return '';
        return entriesOrEntry.map(e => canonical(e)).join('\n') + '\n';
    }
    return canonical(entriesOrEntry);
}

/**
 * Parse `outcomes.jsonl` text into `{ entries, errors }`.
 */
export function parseOutcomesJsonl(text) {
    const raw = String(text ?? '');
    const entries = [];
    const errors = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        try {
            const parsed = JSON.parse(trimmed);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                errors.push({ line: i + 1, message: 'Line is not a JSON object.' });
                continue;
            }
            entries.push(parsed);
        } catch (err) {
            errors.push({ line: i + 1, message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
        }
    }
    return { entries, errors };
}

/**
 * Verify an append-only OperationalOutcomeLedger for schema integrity, chain continuity, and SHA-256 tamper detection.
 */
export async function verifyOutcomeLedger(entriesOrText) {
    let entries;
    const problems = [];
    if (typeof entriesOrText === 'string') {
        const parsed = parseOutcomesJsonl(entriesOrText);
        entries = parsed.entries;
        for (const err of parsed.errors) {
            problems.push({ index: -1, id: null, code: 'PARSE_ERROR', message: `Line ${err.line}: ${err.message}` });
        }
    } else {
        entries = extractEntries(entriesOrText);
    }

    let expectedPrev = null;
    const seenIds = new Set();
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const id = typeof e?.id === 'string' ? e.id : null;
        if (!id || !e.id.trim()) {
            problems.push({ index: i, id, code: 'INVALID_ENTRY', message: `Entry ${i} missing id.` });
        } else if (seenIds.has(id)) {
            problems.push({ index: i, id, code: 'DUPLICATE_ID', message: `Entry ${i} repeats id "${id}".` });
        } else {
            seenIds.add(id);
        }

        if (!PROCESS_OUTCOMES.includes(e?.outcome)) {
            problems.push({ index: i, id, code: 'INVALID_OUTCOME', message: `Entry ${i} has invalid outcome ${JSON.stringify(e?.outcome)}.` });
        }
        if (!isValidDataScope(e?.dataScope)) {
            problems.push({ index: i, id, code: 'INVALID_DATA_SCOPE', message: `Entry ${i} has invalid categorical dataScope ${JSON.stringify(e?.dataScope)}.` });
        }
        if ((e?.prevHash ?? null) !== expectedPrev) {
            problems.push({
                index: i,
                id,
                code: 'BROKEN_CHAIN',
                message: `Entry ${i} prevHash (${JSON.stringify(e?.prevHash ?? null)}) does not match previous hash (${JSON.stringify(expectedPrev)}).`,
            });
        }
        if (!SHA256_HEX_RE.test(e?.hash ?? '')) {
            problems.push({ index: i, id, code: 'INVALID_HASH', message: `Entry ${i} hash is not a valid 64-char SHA-256 hex digest.` });
        } else {
            const computed = await computeOutcomeHash(e);
            if (computed !== e.hash) {
                problems.push({
                    index: i,
                    id,
                    code: 'TAMPERED_ENTRY',
                    message: `Entry ${i} (${id ?? 'unknown'}) hash mismatch: payload was modified after sealing.`,
                });
            }
        }
        expectedPrev = typeof e?.hash === 'string' ? e.hash : null;
    }

    return {
        valid: problems.length === 0,
        entryCount: entries.length,
        headHash: entries.length ? (entries[entries.length - 1]?.hash ?? null) : null,
        problems,
    };
}

function resolveAllowedScopes(allowedScopes, fallbackScope = 'public_and_platform') {
    if (allowedScopes === undefined || allowedScopes === null) {
        return [assertValidDataScope(fallbackScope, 'defaultScope')];
    }
    const list = typeof allowedScopes === 'string'
        ? [allowedScopes]
        : (allowedScopes instanceof Set ? [...allowedScopes] : (Array.isArray(allowedScopes) ? allowedScopes : null));
    if (!list) throw Error('allowedScopes must be an array, Set, or categorical scope string');
    const unique = [];
    for (const s of list) {
        const valid = assertValidDataScope(s, 'allowedScopes');
        if (!unique.includes(valid)) unique.push(valid);
    }
    return unique;
}

/**
 * Strictly enforce categorical `dataScope` filtering on outcome entries.
 * Fails closed: entries with unknown or disallowed scopes (e.g. `org_private` when querying
 * `public_and_platform` or `benchmark_opt_in`) are always excluded.
 */
export function filterOutcomesByScope(outcomes, { allowedScopes, defaultScope = 'public_and_platform' } = {}) {
    const entries = extractEntries(outcomes);
    const scopes = resolveAllowedScopes(allowedScopes, defaultScope);
    const allowSet = new Set(scopes);
    const included = [];
    const excluded = [];
    const scopeBreakdown = { org_private: 0, public_and_platform: 0, benchmark_opt_in: 0, unknown: 0 };

    for (const entry of entries) {
        const scope = entry?.dataScope;
        if (isValidDataScope(scope)) scopeBreakdown[scope]++;
        else scopeBreakdown.unknown++;
        if (isValidDataScope(scope) && allowSet.has(scope)) included.push(entry);
        else excluded.push(entry);
    }
    return { included, excluded, allowedScopes: scopes, scopeBreakdown };
}

function tallyCounts(entries, field) {
    const map = new Map();
    for (const e of entries) {
        const val = nonEmptyString(e?.[field]) ? e[field].trim() : null;
        if (!val) continue;
        map.set(val, (map.get(val) ?? 0) + 1);
    }
    const denom = entries.length || 1;
    return [...map.entries()]
        .map(([key, count]) => ({ key, count, share: round4(count / denom) }))
        .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

function computeCostAndLeadStats(entries, process) {
    const quotedCosts = [];
    const actualCosts = [];
    const costVars = [];
    const costVarPcts = [];
    const quotedLeads = [];
    const actualLeads = [];
    const leadSlips = [];
    const leadSlipPcts = [];

    const fallbackCost = isFiniteNonNeg(process?.expectedCostUsd) ? process.expectedCostUsd : null;
    const fallbackLead = isFiniteNonNeg(process?.expectedLeadTimeHours) ? process.expectedLeadTimeHours : null;

    for (const e of entries) {
        if (isFiniteNonNeg(e.actualCostUsd)) {
            actualCosts.push(e.actualCostUsd);
            const q = isFiniteNonNeg(e.quotedCostUsd) ? e.quotedCostUsd : fallbackCost;
            if (q !== null) {
                quotedCosts.push(q);
                costVars.push(e.actualCostUsd - q);
                if (q > 0) costVarPcts.push(((e.actualCostUsd - q) / q) * 100);
            }
        }
        if (isFiniteNonNeg(e.actualLeadTimeHours)) {
            actualLeads.push(e.actualLeadTimeHours);
            const q = isFiniteNonNeg(e.quotedLeadTimeHours) ? e.quotedLeadTimeHours : fallbackLead;
            if (q !== null) {
                quotedLeads.push(q);
                leadSlips.push(e.actualLeadTimeHours - q);
                if (q > 0) leadSlipPcts.push(((e.actualLeadTimeHours - q) / q) * 100);
            }
        }
    }

    const sActualCost = sortedNums(actualCosts);
    const sQuotedCost = sortedNums(quotedCosts);
    const sCostVar = sortedNums(costVars);
    const sCostVarPct = sortedNums(costVarPcts);
    const sActualLead = sortedNums(actualLeads);
    const sQuotedLead = sortedNums(quotedLeads);
    const sLeadSlip = sortedNums(leadSlips);
    const sLeadSlipPct = sortedNums(leadSlipPcts);

    return {
        cost: {
            sampleCount: sCostVar.length,
            medianQuotedUsd: quantile(sQuotedCost, 0.5),
            medianActualUsd: quantile(sActualCost, 0.5),
            p90ActualUsd: quantile(sActualCost, 0.9),
            medianVarianceUsd: quantile(sCostVar, 0.5),
            p90VarianceUsd: quantile(sCostVar, 0.9),
            medianVariancePct: quantile(sCostVarPct, 0.5),
            p90VariancePct: quantile(sCostVarPct, 0.9),
        },
        leadTime: {
            sampleCount: sLeadSlip.length,
            medianQuotedHours: quantile(sQuotedLead, 0.5),
            medianActualHours: quantile(sActualLead, 0.5),
            p90ActualHours: quantile(sActualLead, 0.9),
            medianSlippageHours: quantile(sLeadSlip, 0.5),
            p90SlippageHours: quantile(sLeadSlip, 0.9),
            medianSlippagePct: quantile(sLeadSlipPct, 0.5),
            p90SlippagePct: quantile(sLeadSlipPct, 0.9),
        },
    };
}

/**
 * Compute updated execution priors by combining a process's declared expectations with observed outcomes.
 */
export function synthesizeProcessPriors(process, outcomesOrStats, opts = {}) {
    let includedCount;
    let completionRate;
    let cost;
    let leadTime;
    let topFailureModes;
    let institutionalBlockers;

    if (outcomesOrStats && !Array.isArray(outcomesOrStats) && typeof outcomesOrStats === 'object' && 'cost' in outcomesOrStats && 'leadTime' in outcomesOrStats) {
        includedCount = outcomesOrStats.includedCount ?? 0;
        completionRate = outcomesOrStats.completionRate ?? null;
        cost = outcomesOrStats.cost;
        leadTime = outcomesOrStats.leadTime;
        topFailureModes = outcomesOrStats.topFailureModes ?? [];
        institutionalBlockers = outcomesOrStats.institutionalBlockers ?? [];
    } else {
        const filtered = filterOutcomesByScope(outcomesOrStats ?? [], {
            allowedScopes: opts.allowedScopes,
            defaultScope: process?.dataScope ?? 'public_and_platform',
        });
        const matched = process?.slug
            ? filtered.included.filter(e => e.processSlug === process.slug)
            : filtered.included;
        includedCount = matched.length;
        const succeeded = matched.filter(e => e.outcome === 'succeeded').length;
        completionRate = includedCount ? round4(succeeded / includedCount) : null;
        const stats = computeCostAndLeadStats(matched, process);
        cost = stats.cost;
        leadTime = stats.leadTime;
        topFailureModes = tallyCounts(matched, 'failureMode').map(x => ({ mode: x.key, count: x.count, share: x.share }));
        institutionalBlockers = tallyCounts(matched, 'blockerSource').map(x => ({ source: x.key, count: x.count, share: x.share }));
    }

    const baseCost = isFiniteNonNeg(process?.expectedCostUsd) ? process.expectedCostUsd : null;
    const baseLead = isFiniteNonNeg(process?.expectedLeadTimeHours) ? process.expectedLeadTimeHours : null;

    // Empirical Bayes shrinkage weight: 0 at 0 runs, approaches 1 as run count grows.
    const weight = includedCount > 0 ? includedCount / (includedCount + 3) : 0;
    const updatedExpectedCostUsd = cost.medianActualUsd !== null
        ? (baseCost !== null ? round4(baseCost * (1 - weight) + cost.medianActualUsd * weight) : cost.medianActualUsd)
        : baseCost;
    const updatedExpectedLeadTimeHours = leadTime.medianActualHours !== null
        ? (baseLead !== null ? round4(baseLead * (1 - weight) + leadTime.medianActualHours * weight) : leadTime.medianActualHours)
        : baseLead;

    const costMultiplier = cost.medianVariancePct !== null ? round4(1 + cost.medianVariancePct / 100) : 1;
    const leadTimeMultiplier = leadTime.medianSlippagePct !== null ? round4(1 + leadTime.medianSlippagePct / 100) : 1;

    const confidence = includedCount === 0
        ? 'unobserved'
        : includedCount < 3
            ? 'low'
            : includedCount < 10
                ? 'moderate'
                : 'high';

    const focusAreas = [];
    if (topFailureModes[0]) focusAreas.push(`Mitigate top failure mode: ${topFailureModes[0].mode}`);
    if (institutionalBlockers[0]) focusAreas.push(`Pre-clear institutional blocker: ${institutionalBlockers[0].source}`);
    if (cost.medianVariancePct !== null && cost.medianVariancePct > 10) {
        focusAreas.push(`Budget buffer needed: median cost ran +${cost.medianVariancePct}% over quote`);
    }
    if (leadTime.medianSlippageHours !== null && leadTime.medianSlippageHours > 0) {
        focusAreas.push(`Schedule buffer needed: median lead time slipped +${leadTime.medianSlippageHours}h`);
    }

    return Object.freeze({
        sampleSize: includedCount,
        confidence,
        expectedCompletionProbability: completionRate,
        baselineCostUsd: baseCost,
        updatedExpectedCostUsd,
        p90ExpectedCostUsd: cost.p90ActualUsd ?? baseCost,
        costMultiplier,
        baselineLeadTimeHours: baseLead,
        updatedExpectedLeadTimeHours,
        p90ExpectedLeadTimeHours: leadTime.p90ActualHours ?? baseLead,
        leadTimeMultiplier,
        topFailureMode: topFailureModes[0]?.mode ?? null,
        topBlockerSource: institutionalBlockers[0]?.source ?? null,
        recommendedFocus: Object.freeze(focusAreas),
    });
}

/**
 * Quantify empirical reliability of a commercial counterparty / relationship over time.
 * Strictly enforces categorical `allowedScopes`.
 */
export function computeCounterpartyReliability(outcomes, relationshipId, { allowedScopes } = {}) {
    if (!nonEmptyString(relationshipId)) throw Error('relationshipId is required');
    const target = relationshipId.trim();
    const { included, excluded, allowedScopes: scopes } = filterOutcomesByScope(outcomes, {
        allowedScopes,
        defaultScope: 'public_and_platform',
    });

    const excludedForTarget = excluded.filter(e => e?.relationshipId === target).length;
    const rows = included.filter(e => e?.relationshipId === target);
    const runCount = rows.length;

    if (!runCount) {
        return {
            relationshipId: target,
            allowedScopes: scopes,
            runCount: 0,
            excludedByScopeCount: excludedForTarget,
            completionRate: null,
            onTimeRate: null,
            onBudgetRate: null,
            medianCostVariancePct: null,
            medianLeadTimeSlippageHours: null,
            reliabilityScore: null,
            status: 'unobserved',
            topFailureModes: [],
            blockerSources: [],
        };
    }

    const succeeded = rows.filter(e => e.outcome === 'succeeded').length;
    const partial = rows.filter(e => e.outcome === 'partial').length;
    const completionRate = round4(succeeded / runCount);
    const effectiveRate = (succeeded + 0.5 * partial) / runCount;

    const leadMeasured = rows.filter(e => isFiniteNonNeg(e.quotedLeadTimeHours) && isFiniteNonNeg(e.actualLeadTimeHours));
    const onTimeCount = leadMeasured.filter(e => e.actualLeadTimeHours <= e.quotedLeadTimeHours).length;
    const onTimeRate = leadMeasured.length ? round4(onTimeCount / leadMeasured.length) : null;

    const costMeasured = rows.filter(e => isFiniteNonNeg(e.quotedCostUsd) && isFiniteNonNeg(e.actualCostUsd));
    const onBudgetCount = costMeasured.filter(e => e.actualCostUsd <= e.quotedCostUsd * 1.05).length;
    const onBudgetRate = costMeasured.length ? round4(onBudgetCount / costMeasured.length) : null;

    const stats = computeCostAndLeadStats(rows, null);
    const score = Math.round(
        100 * (
            0.5 * effectiveRate
            + 0.25 * (onTimeRate ?? effectiveRate)
            + 0.25 * (onBudgetRate ?? effectiveRate)
        ),
    );
    const status = score >= 80 ? 'reliable' : score >= 55 ? 'watch' : 'unreliable';

    return {
        relationshipId: target,
        allowedScopes: scopes,
        runCount,
        excludedByScopeCount: excludedForTarget,
        completionRate,
        onTimeRate,
        onBudgetRate,
        medianCostVariancePct: stats.cost.medianVariancePct,
        medianLeadTimeSlippageHours: stats.leadTime.medianSlippageHours,
        reliabilityScore: score,
        status,
        topFailureModes: tallyCounts(rows, 'failureMode').map(x => ({ mode: x.key, count: x.count, share: x.share })),
        blockerSources: tallyCounts(rows, 'blockerSource').map(x => ({ source: x.key, count: x.count, share: x.share })),
    };
}

/**
 * Quantify empirical reliability of an operational integration / adapter over time.
 * Strictly enforces categorical `allowedScopes`.
 */
export function computeIntegrationReliability(outcomes, integrationId, { allowedScopes } = {}) {
    if (!nonEmptyString(integrationId)) throw Error('integrationId is required');
    const target = integrationId.trim();
    const { included, excluded, allowedScopes: scopes } = filterOutcomesByScope(outcomes, {
        allowedScopes,
        defaultScope: 'public_and_platform',
    });

    const excludedForTarget = excluded.filter(e => e?.integrationId === target).length;
    const rows = included.filter(e => e?.integrationId === target);
    const runCount = rows.length;

    if (!runCount) {
        return {
            integrationId: target,
            allowedScopes: scopes,
            runCount: 0,
            excludedByScopeCount: excludedForTarget,
            completionRate: null,
            failureRate: null,
            blockedRate: null,
            medianLeadTimeSlippageHours: null,
            reliabilityScore: null,
            status: 'unobserved',
            topFailureModes: [],
            blockerSources: [],
        };
    }

    const succeeded = rows.filter(e => e.outcome === 'succeeded').length;
    const partial = rows.filter(e => e.outcome === 'partial').length;
    const failed = rows.filter(e => e.outcome === 'failed').length;
    const blocked = rows.filter(e => e.outcome === 'blocked').length;

    const completionRate = round4(succeeded / runCount);
    const failureRate = round4(failed / runCount);
    const blockedRate = round4(blocked / runCount);
    const effectiveRate = (succeeded + 0.5 * partial) / runCount;

    const leadMeasured = rows.filter(e => isFiniteNonNeg(e.quotedLeadTimeHours) && isFiniteNonNeg(e.actualLeadTimeHours));
    const onTimeRate = leadMeasured.length
        ? leadMeasured.filter(e => e.actualLeadTimeHours <= e.quotedLeadTimeHours).length / leadMeasured.length
        : effectiveRate;

    const stats = computeCostAndLeadStats(rows, null);
    const score = Math.round(100 * (0.65 * effectiveRate + 0.2 * onTimeRate + 0.15 * (1 - failureRate)));
    const status = score >= 80 ? 'reliable' : score >= 55 ? 'watch' : 'unreliable';

    return {
        integrationId: target,
        allowedScopes: scopes,
        runCount,
        excludedByScopeCount: excludedForTarget,
        completionRate,
        failureRate,
        blockedRate,
        medianLeadTimeSlippageHours: stats.leadTime.medianSlippageHours,
        reliabilityScore: score,
        status,
        topFailureModes: tallyCounts(rows, 'failureMode').map(x => ({ mode: x.key, count: x.count, share: x.share })),
        blockerSources: tallyCounts(rows, 'blockerSource').map(x => ({ source: x.key, count: x.count, share: x.share })),
    };
}

/**
 * Summarize a process's empirical intelligence over its outcome ledger while strictly enforcing
 * categorical `dataScope` boundaries.
 */
export function summarizeProcessIntelligence(process, outcomes, { allowedScopes } = {}) {
    const allEntries = extractEntries(outcomes);
    const slugEntries = process?.slug
        ? allEntries.filter(e => e?.processSlug === process.slug)
        : allEntries;

    const { included, excluded, allowedScopes: scopes, scopeBreakdown } = filterOutcomesByScope(slugEntries, {
        allowedScopes,
        defaultScope: process?.dataScope ?? 'public_and_platform',
    });

    const outcomeCounts = { succeeded: 0, partial: 0, failed: 0, blocked: 0 };
    for (const e of included) {
        if (Object.hasOwn(outcomeCounts, e.outcome)) outcomeCounts[e.outcome]++;
    }
    const includedCount = included.length;
    const completionRate = includedCount ? round4(outcomeCounts.succeeded / includedCount) : null;
    const effectiveSuccessRate = includedCount ? round4((outcomeCounts.succeeded + 0.5 * outcomeCounts.partial) / includedCount) : null;

    const { cost, leadTime } = computeCostAndLeadStats(included, process);
    const topFailureModes = tallyCounts(included, 'failureMode').map(x => ({ mode: x.key, count: x.count, share: x.share }));
    const institutionalBlockers = tallyCounts(included, 'blockerSource').map(x => ({ source: x.key, count: x.count, share: x.share }));

    const relationshipIds = [...new Set(included.map(e => e.relationshipId).filter(nonEmptyString))].sort();
    const integrationIds = [...new Set(included.map(e => e.integrationId).filter(nonEmptyString))].sort();

    const counterparties = relationshipIds.map(id => computeCounterpartyReliability(included, id, { allowedScopes: scopes }));
    const integrations = integrationIds.map(id => computeIntegrationReliability(included, id, { allowedScopes: scopes }));

    const priors = synthesizeProcessPriors(process, {
        includedCount,
        completionRate,
        cost,
        leadTime,
        topFailureModes,
        institutionalBlockers,
    });

    return {
        processSlug: process?.slug ?? null,
        processTitle: process?.title ?? null,
        processDataScope: process?.dataScope ?? null,
        allowedScopes: scopes,
        totalEntries: slugEntries.length,
        includedCount,
        excludedByScopeCount: excluded.length,
        scopeBreakdown,
        outcomeCounts,
        completionRate,
        effectiveSuccessRate,
        cost,
        leadTime,
        topFailureModes,
        institutionalBlockers,
        counterparties,
        integrations,
        priors,
    };
}
