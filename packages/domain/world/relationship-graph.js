/**
 * FIRST-CLASS CONTACT/ACTOR & EVENT GRAPH + INSTITUTIONAL SITUATION POSTURE Q-FUNCTION
 * & OPTIMAL TRAJECTORY PLANNER (docs/relationship-graph-q-trajectories.md).
 *
 * Unifies CommandAGI's existing relationship, stakeholder, research-profile, and capability-graph
 * primitives (`relationships.js`, `institutional-ops.js`, `institutional-capability-graph.js`,
 * `research-profiles.js`, `seals.js`) into one pure, verifiable institutional situation graph:
 *
 *   1. First-class Contact / Institutional Actor entities with categorical data scopes
 *      (`org_private`, `public_and_platform`, `benchmark_opt_in` — NEVER ordinal).
 *   2. Append-only SHA-256 hash-chained Event Ledger recording both direct interactions
 *      and observed external actor events.
 *   3. Empirical Institutional Situation Graph with Beta-Binomial posteriors, recency-weighted
 *      trust, cost/latency statistics, warm-intro & affiliation bridges, and observed momentum.
 *   3b. Per-(actor, channel) friction posteriors from the same events, and `selectNextChannel`,
 *      the escalation selector (quiet hours, caps, demotion, do-not-contact).
 *   4. Bellman Q-Function `Q(s, a)` and bounded multi-hop optimal trajectory planner over
 *      Institutional Situation Posture `(currentCapabilities, reachedActors, budget, leadTime)`.
 *
 * Pure: no DOM, no network, no wall-clock reads (pass `asOf` / `t` / `now` explicitly).
 */
import { sha256, canonical, hex } from './seals.js';
import { CAPABILITY_NODES } from './institutional-capability-graph.js';

// ── CATEGORICAL DATA SCOPES (STRICTLY NON-ORDINAL) ───────────────────────────────────────────────────────────────

/**
 * Strictly categorical (non-ordinal) data scopes. Scopes have no numeric rank and never imply
 * implicit inclusion of one another; every query or graph build specifies explicit set membership.
 */
export const DATA_SCOPES = Object.freeze([
    'org_private',
    'public_and_platform',
    'benchmark_opt_in',
]);

const DATA_SCOPE_SET = new Set(DATA_SCOPES);

export function isValidDataScope(scope) {
    return typeof scope === 'string' && DATA_SCOPE_SET.has(scope);
}

/** Normalize and validate an explicit categorical allowedScopes set. Throws on unknown scope values. */
export function normalizeAllowedScopes(allowedScopes) {
    if (allowedScopes === undefined || allowedScopes === null) {
        return [...DATA_SCOPES];
    }
    const list = Array.isArray(allowedScopes)
        ? allowedScopes
        : (allowedScopes instanceof Set ? [...allowedScopes] : [allowedScopes]);
    const unique = [];
    const seen = new Set();
    for (const s of list) {
        if (!isValidDataScope(s)) {
            throw new Error(`Invalid categorical dataScope "${String(s)}". Expected one of: ${DATA_SCOPES.join(', ')}.`);
        }
        if (!seen.has(s)) {
            seen.add(s);
            unique.push(s);
        }
    }
    return unique;
}

/** Strict categorical membership check (never ordinal comparison). */
export function isScopeAllowed(scope, allowedScopes) {
    if (!isValidDataScope(scope)) return false;
    const allowed = allowedScopes instanceof Set ? allowedScopes : new Set(normalizeAllowedScopes(allowedScopes));
    return allowed.has(scope);
}

// ── VOCABULARIES ─────────────────────────────────────────────────────────────────────────────────────────────────

export const ACTOR_KINDS = Object.freeze([
    'person',
    'organization',
    'institution',
    'regulator',
    'intermediary',
]);

export const ACTOR_STATUSES = Object.freeze([
    'active',
    'prospect',
    'dormant',
    'ended',
    'do-not-contact',
]);

export const DIRECT_EVENT_KINDS = Object.freeze([
    'email_sent',
    'email_received',
    'call_completed',
    'meeting_held',
    'intro_made',
    'rfq_sent',
    'quote_received',
    'contract_proposed',
    'contract_signed',
    'filing_submitted',
    'decision_issued',
    'payment_settled',
    'shipment_delivered',
    'escalation_resolved',
]);

export const OBSERVED_EVENT_KINDS = Object.freeze([
    'job_change',
    'funding_round',
    'filing_published',
    'product_launched',
    'price_changed',
    'license_granted',
    'public_statement',
    'partnership_announced',
    'regulatory_action',
]);

export const ACTOR_EVENT_KINDS = Object.freeze([
    ...DIRECT_EVENT_KINDS,
    ...OBSERVED_EVENT_KINDS,
]);

export const EVENT_DIRECTIONS = Object.freeze([
    'outbound',
    'inbound',
    'mutual',
    'observed',
]);

export const EVENT_OUTCOMES = Object.freeze([
    'succeeded',
    'partial',
    'failed',
    'blocked',
    'observed',
]);

/** The channels an outreach can go by. The order is the default escalation ladder. */
export const CONTACT_CHANNELS = Object.freeze([
    'voice_call',
    'sms',
    'in_app',
    'slack',
    'x_dm',
    'email',
    'postal',
]);

/**
 * What an attempt on a channel met. Each kind has one `outcome`, so one event feeds the actor's
 * posterior and its channel's posterior by the same rule.
 */
export const CHANNEL_OUTCOME_KINDS = Object.freeze({
    answered: 'succeeded',
    replied_fast: 'succeeded',
    voicemail: 'partial',
    snoozed: 'partial',
    no_answer: 'failed',
    ignored: 'failed',
    opted_out: 'blocked',
    // The person's own recorded act that takes an opt-out back (a START after a STOP): it is no attempt of
    // ours, so it counts as no trial.
    opted_in: 'observed',
});

/** The most outbound attempts on a channel in a trailing window, when the caller names no cap. */
export const DEFAULT_CHANNEL_CAPS = Object.freeze({
    voice_call: Object.freeze({ max: 2, perHours: 24 }),
    sms: Object.freeze({ max: 3, perHours: 24 }),
    in_app: Object.freeze({ max: 6, perHours: 24 }),
    slack: Object.freeze({ max: 4, perHours: 24 }),
    x_dm: Object.freeze({ max: 2, perHours: 24 }),
    email: Object.freeze({ max: 3, perHours: 24 }),
    postal: Object.freeze({ max: 1, perHours: 168 }),
});

/** The channels that interrupt a person: quiet hours hold these unless the caller names others. */
export const INTERRUPTING_CHANNELS = Object.freeze(['voice_call', 'sms', 'slack', 'x_dm']);

export const URGENCIES = Object.freeze(['low', 'normal', 'high']);

export const GENESIS_HASH = '0'.repeat(64);

const ACTOR_KIND_SET = new Set(ACTOR_KINDS);
const ACTOR_STATUS_SET = new Set(ACTOR_STATUSES);
const DIRECT_EVENT_SET = new Set(DIRECT_EVENT_KINDS);
const OBSERVED_EVENT_SET = new Set(OBSERVED_EVENT_KINDS);
const EVENT_KIND_SET = new Set(ACTOR_EVENT_KINDS);
const DIRECTION_SET = new Set(EVENT_DIRECTIONS);
const OUTCOME_SET = new Set(EVENT_OUTCOMES);
const CHANNEL_SET = new Set(CONTACT_CHANNELS);
const hasOutcomeKind = ev => ev.outcomeKind !== undefined && ev.outcomeKind !== null;

// How soon a channel reaches a person, in [0, 1]: a high urgency favours the top, a low urgency the bottom.
const CHANNEL_IMMEDIACY = Object.freeze({
    voice_call: 1.0,
    sms: 0.85,
    slack: 0.7,
    in_app: 0.6,
    x_dm: 0.5,
    email: 0.4,
    postal: 0.1,
});

const ACTOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const sha256Hex = async value => hex(await sha256(typeof value === 'string' ? value : canonical(value)));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round4 = x => Math.round((Number(x) || 0) * 10000) / 10000;
const nonEmptyStr = s => typeof s === 'string' && s.trim().length > 0;
const isValidIso = s => typeof s === 'string' && ISO_TS_RE.test(s) && Number.isFinite(Date.parse(s));

const OBSERVED_MOMENTUM_WEIGHTS = Object.freeze({
    funding_round: 0.22,
    license_granted: 0.25,
    partnership_announced: 0.16,
    product_launched: 0.12,
    filing_published: 0.08,
    public_statement: 0.05,
    price_changed: -0.05,
    job_change: -0.08,
    regulatory_action: -0.24,
});

const OUTCOME_TRUST_SIGNAL = Object.freeze({
    succeeded: 0.18,
    partial: 0.03,
    failed: -0.20,
    blocked: -0.14,
    observed: 0.0,
});

const KIND_TRUST_BONUS = Object.freeze({
    intro_made: 0.12,
    contract_signed: 0.20,
    payment_settled: 0.15,
    decision_issued: 0.10,
    shipment_delivered: 0.12,
    escalation_resolved: 0.10,
});

// ── 1. FIRST-CLASS CONTACT / INSTITUTIONAL ACTOR ENTITY ──────────────────────────────────────────────────────────

function normalizeStringArray(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    const seen = new Set();
    for (const item of arr) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

function normalizeIdentifiers(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    if (Array.isArray(raw.emails)) out.emails = normalizeStringArray(raw.emails).map(e => e.toLowerCase());
    if (Array.isArray(raw.domains)) out.domains = normalizeStringArray(raw.domains).map(d => d.toLowerCase());
    if (Array.isArray(raw.phones)) out.phones = normalizeStringArray(raw.phones);
    if (Array.isArray(raw.handles)) {
        out.handles = normalizeStringArray(raw.handles);
    } else if (raw.handles && typeof raw.handles === 'object') {
        const clean = {};
        for (const [k, v] of Object.entries(raw.handles)) {
            if (nonEmptyStr(k) && nonEmptyStr(v)) clean[k.trim()] = v.trim();
        }
        if (Object.keys(clean).length) out.handles = clean;
    }
    if (nonEmptyStr(raw.lei)) out.lei = raw.lei.trim();
    if (nonEmptyStr(raw.cik)) out.cik = raw.cik.trim();
    if (nonEmptyStr(raw.vcardRef)) out.vcardRef = raw.vcardRef.trim();
    return out;
}

function normalizeAffiliations(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter(a => a && typeof a === 'object' && !Array.isArray(a))
        .map(a => ({
            orgId: typeof a.orgId === 'string' ? a.orgId.trim() : '',
            role: typeof a.role === 'string' ? a.role.trim() : '',
            ...(nonEmptyStr(a.authority) ? { authority: a.authority.trim() } : {}),
            active: a.active !== undefined ? Boolean(a.active) : true,
        }));
}

function normalizeProvenance(raw) {
    if (typeof raw === 'string' && raw.trim()) {
        return { source: raw.trim(), observedAt: null, recordedBy: null, method: null };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return {
        source: typeof raw.source === 'string' ? raw.source.trim() : '',
        observedAt: nonEmptyStr(raw.observedAt) ? raw.observedAt.trim() : null,
        recordedBy: nonEmptyStr(raw.recordedBy) ? raw.recordedBy.trim() : null,
        method: nonEmptyStr(raw.method) ? raw.method.trim() : null,
    };
}

/**
 * When and how often an actor takes our outreach, as the actor's own record says it:
 * `{ timeZone, quietHours?: { from: "HH:MM", to: "HH:MM", channels? }, caps?: { <channel>: { max, perHours } } }`.
 * `selectNextChannel` reads it unless its caller passes quiet hours or caps of its own.
 */
function contactPolicyErrors(policy) {
    const errors = [];
    if (typeof policy !== 'object' || Array.isArray(policy)) return ['contactPolicy must be { timeZone, quietHours?, caps? }.'];
    if (!nonEmptyStr(policy.timeZone)) {
        errors.push('contactPolicy.timeZone must be an IANA time zone.');
    } else {
        try { new Intl.DateTimeFormat('en-US', { timeZone: policy.timeZone.trim() }); } catch { errors.push(`contactPolicy.timeZone "${policy.timeZone}" is not an IANA time zone.`); }
    }
    if (policy.quietHours !== undefined && policy.quietHours !== null) {
        const q = policy.quietHours;
        if (typeof q !== 'object' || Array.isArray(q) || !HHMM_RE.test(String(q.from ?? '')) || !HHMM_RE.test(String(q.to ?? ''))) {
            errors.push('contactPolicy.quietHours must be { from: "HH:MM", to: "HH:MM", channels? }.');
        } else if (q.channels !== undefined && !(Array.isArray(q.channels) && q.channels.every(ch => CHANNEL_SET.has(ch)))) {
            errors.push(`contactPolicy.quietHours.channels must be channels (${CONTACT_CHANNELS.join(', ')}).`);
        }
    }
    if (policy.caps !== undefined && policy.caps !== null) {
        if (typeof policy.caps !== 'object' || Array.isArray(policy.caps)) {
            errors.push('contactPolicy.caps must be { <channel>: { max, perHours } }.');
        } else {
            for (const [channel, cap] of Object.entries(policy.caps)) {
                const ok = CHANNEL_SET.has(channel) && cap && Number.isInteger(cap.max) && cap.max >= 0 && typeof cap.perHours === 'number' && Number.isFinite(cap.perHours) && cap.perHours > 0;
                if (!ok) errors.push(`contactPolicy.caps.${channel} must be a channel's { max: a whole number, perHours: a positive number }.`);
            }
        }
    }
    return errors;
}

function normalizeContactPolicy(policy) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) || contactPolicyErrors(policy).length) return policy;
    const q = policy.quietHours;
    return {
        timeZone: policy.timeZone.trim(),
        ...(q ? { quietHours: { from: q.from, to: q.to, ...(q.channels ? { channels: [...new Set(q.channels)] } : {}) } } : {}),
        ...(policy.caps ? { caps: Object.fromEntries(Object.entries(policy.caps).map(([ch, cap]) => [ch, { max: cap.max, perHours: cap.perHours }])) } : {}),
    };
}

/** Validate a first-class Contact / Institutional Actor record. Returns `{ valid, errors }`. */
export function validateContactActor(actor) {
    const errors = [];
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) {
        return { valid: false, errors: ['Contact actor must be a plain object.'] };
    }
    if (!nonEmptyStr(actor.id) || !ACTOR_ID_RE.test(actor.id.trim())) {
        errors.push('id must be a non-empty identifier (letters, digits, ., _, :, /, -).');
    }
    if (!ACTOR_KIND_SET.has(actor.kind)) {
        errors.push(`kind must be one of: ${ACTOR_KINDS.join(', ')}.`);
    }
    if (!nonEmptyStr(actor.displayName)) {
        errors.push('displayName must be a non-empty string.');
    }
    if (!isValidDataScope(actor.dataScope)) {
        errors.push(`dataScope must be a categorical scope (${DATA_SCOPES.join(', ')}), got "${String(actor.dataScope)}".`);
    }
    if (actor.identifiers !== undefined && (typeof actor.identifiers !== 'object' || actor.identifiers === null || Array.isArray(actor.identifiers))) {
        errors.push('identifiers must be an object when provided.');
    }
    if (actor.affiliations !== undefined) {
        if (!Array.isArray(actor.affiliations)) {
            errors.push('affiliations must be an array.');
        } else {
            actor.affiliations.forEach((aff, idx) => {
                if (!aff || typeof aff !== 'object' || Array.isArray(aff)) {
                    errors.push(`affiliations[${idx}] must be an object.`);
                    return;
                }
                if (!nonEmptyStr(aff.orgId)) errors.push(`affiliations[${idx}].orgId is required.`);
                if (!nonEmptyStr(aff.role)) errors.push(`affiliations[${idx}].role is required.`);
            });
        }
    }
    if (actor.capabilitiesGranted !== undefined && !Array.isArray(actor.capabilitiesGranted)) {
        errors.push('capabilitiesGranted must be an array of capability IDs.');
    }
    if (actor.tags !== undefined && !Array.isArray(actor.tags)) {
        errors.push('tags must be an array of strings.');
    }
    if (actor.status !== undefined && !ACTOR_STATUS_SET.has(actor.status)) {
        errors.push(`status must be one of: ${ACTOR_STATUSES.join(', ')}.`);
    }
    if (actor.defaultCostUsd !== undefined && actor.defaultCostUsd !== null && !(typeof actor.defaultCostUsd === 'number' && Number.isFinite(actor.defaultCostUsd) && actor.defaultCostUsd >= 0)) {
        errors.push('defaultCostUsd must be a non-negative number or null.');
    }
    if (actor.defaultLeadTimeHours !== undefined && actor.defaultLeadTimeHours !== null && !(typeof actor.defaultLeadTimeHours === 'number' && Number.isFinite(actor.defaultLeadTimeHours) && actor.defaultLeadTimeHours >= 0)) {
        errors.push('defaultLeadTimeHours must be a non-negative number or null.');
    }
    if (actor.contactPolicy !== undefined && actor.contactPolicy !== null) errors.push(...contactPolicyErrors(actor.contactPolicy));
    const prov = normalizeProvenance(actor.provenance);
    if (!prov || !nonEmptyStr(prov.source)) {
        errors.push('provenance.source is required (every contact/actor must declare its source).');
    } else if (prov.observedAt !== null && !isValidIso(prov.observedAt)) {
        errors.push('provenance.observedAt must be a valid ISO 8601 timestamp when provided.');
    }
    return { valid: errors.length === 0, errors };
}

/**
 * Create and validate a canonical First-Class Contact / Institutional Actor entity.
 * Defaults `dataScope` fail-closed to `'org_private'` unless explicitly set.
 */
export function createContactActor(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('createContactActor requires an input object.');
    }
    const candidate = {
        id: typeof input.id === 'string' ? input.id.trim() : '',
        kind: input.kind,
        displayName: typeof input.displayName === 'string' ? input.displayName.trim() : '',
        identifiers: normalizeIdentifiers(input.identifiers),
        affiliations: normalizeAffiliations(input.affiliations),
        capabilitiesGranted: normalizeStringArray(input.capabilitiesGranted),
        tags: normalizeStringArray(input.tags),
        dataScope: input.dataScope ?? 'org_private',
        provenance: normalizeProvenance(input.provenance),
        status: input.status ?? 'active',
        ...(Array.isArray(input.jurisdictions) ? { jurisdictions: normalizeStringArray(input.jurisdictions) } : {}),
        ...(input.humanGateRequired !== undefined ? { humanGateRequired: Boolean(input.humanGateRequired) } : {}),
        ...(input.defaultCostUsd !== undefined ? { defaultCostUsd: input.defaultCostUsd } : {}),
        ...(input.defaultLeadTimeHours !== undefined ? { defaultLeadTimeHours: input.defaultLeadTimeHours } : {}),
        ...(input.contactPolicy !== undefined && input.contactPolicy !== null ? { contactPolicy: normalizeContactPolicy(input.contactPolicy) } : {}),
    };
    const check = validateContactActor(candidate);
    if (!check.valid) {
        throw new Error(`Invalid contact actor "${candidate.id || '(unnamed)'}": ${check.errors.join(' ')}`);
    }
    return candidate;
}

// ── BRIDGES FROM EXISTING COMMANDAGI MODULES (ZERO DUPLICATION) ──────────────────────────────────────────────────

/** Convert a row from `packages/domain/world/relationships.js` (`readRelationships`) into a ContactActor. */
export function actorFromRelationshipRow(row, { dataScope = 'org_private', capabilitiesGranted = [] } = {}) {
    if (!row || typeof row !== 'object') throw new Error('actorFromRelationshipRow requires a relationship row.');
    const kind = row.kind === 'person' ? 'person' : 'organization';
    const lastProv = Array.isArray(row.provenance) && row.provenance.length ? row.provenance[row.provenance.length - 1] : null;
    const identifiers = {};
    if (nonEmptyStr(row.email)) identifiers.emails = [row.email.trim().toLowerCase()];
    if (nonEmptyStr(row.card)) identifiers.vcardRef = row.card.trim();
    if (nonEmptyStr(row.publicPage)) {
        try {
            const host = new URL(row.publicPage).hostname.replace(/^www\./, '');
            if (host) identifiers.domains = [host];
        } catch {
            // ignore non-URL publicPage
        }
    }
    return createContactActor({
        id: `relationship:${row.id}`,
        kind,
        displayName: row.name ?? row.id,
        identifiers,
        affiliations: [],
        capabilitiesGranted,
        tags: normalizeStringArray(row.roles ?? []),
        dataScope,
        status: ACTOR_STATUS_SET.has(row.status) ? row.status : 'active',
        ...(nonEmptyStr(row.country) ? { jurisdictions: [row.country.trim().toUpperCase()] } : {}),
        provenance: {
            source: lastProv?.source ?? 'relationships/relationships.csv',
            observedAt: lastProv?.observedAt ?? null,
            recordedBy: lastProv?.readBy ?? null,
            method: lastProv?.way ?? 'relationships.csv',
        },
    });
}

/** Convert a stakeholder record from `packages/domain/world/institutional-ops.js` into a ContactActor. */
export function actorFromStakeholder(stakeholder, { dataScope = 'org_private', capabilitiesGranted = [] } = {}) {
    if (!stakeholder || typeof stakeholder !== 'object') throw new Error('actorFromStakeholder requires a stakeholder.');
    const roleKindMap = {
        regulator: 'regulator',
        counsel: 'intermediary',
        auditor: 'intermediary',
        vendor: 'organization',
        partner: 'organization',
        customer: 'organization',
        investor: 'institution',
    };
    return createContactActor({
        id: `stakeholder:${stakeholder.id}`,
        kind: roleKindMap[stakeholder.role] ?? 'organization',
        displayName: stakeholder.legalName ?? stakeholder.name ?? stakeholder.id,
        identifiers: normalizeIdentifiers(stakeholder.identifiers),
        affiliations: normalizeAffiliations(stakeholder.affiliations),
        capabilitiesGranted,
        tags: normalizeStringArray([stakeholder.role, ...(stakeholder.tags ?? [])]),
        dataScope,
        status: stakeholder.sanctionsStatus === 'flagged' ? 'do-not-contact' : 'active',
        humanGateRequired: ['regulator', 'counsel', 'auditor'].includes(stakeholder.role),
        provenance: {
            source: stakeholder.source ?? 'institutional-ops/stakeholders',
            observedAt: stakeholder.observedAt ?? null,
            recordedBy: stakeholder.recordedBy ?? null,
            method: 'stakeholder_registry',
        },
    });
}

/** Convert an internal research profile from `packages/domain/world/research-profiles.js` into a ContactActor. */
export function actorFromResearchProfile(profile, { id = null, dataScope = 'org_private', capabilitiesGranted = [] } = {}) {
    if (!profile || typeof profile !== 'object') throw new Error('actorFromResearchProfile requires a research profile.');
    const kind = profile.kind === 'person' ? 'person' : (profile.kind === 'community' ? 'institution' : 'organization');
    const slug = id ?? `profile:${String(profile.name ?? 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
    const emails = (profile.contacts ?? []).filter(c => c.key === 'email' && nonEmptyStr(c.value)).map(c => c.value);
    const domains = (profile.identity ?? []).filter(c => c.key === 'domain' && nonEmptyStr(c.value)).map(c => c.value);
    const affiliations = (profile.affiliations ?? [])
        .filter(c => c.value && typeof c.value === 'object' && nonEmptyStr(c.value.orgId))
        .map(c => ({ orgId: c.value.orgId, role: c.value.role ?? 'member', active: c.value.active !== false }));
    return createContactActor({
        id: slug,
        kind,
        displayName: profile.name,
        identifiers: { emails, domains },
        affiliations,
        capabilitiesGranted,
        tags: normalizeStringArray(profile.collections ?? []),
        dataScope,
        provenance: {
            source: profile.origin?.source_ref ?? 'research/profile.json',
            observedAt: profile.origin?.recorded_at ?? null,
            recordedBy: profile.origin?.recorded_by ?? null,
            method: profile.origin?.source_kind ?? 'research_profile',
        },
    });
}

/** Convert a touch line from `relationships/touches.jsonl` into an actor event input for `recordActorEvent`. */
export function eventFromTouch(touch, { dataScope = 'org_private', id = null } = {}) {
    if (!touch || typeof touch !== 'object') throw new Error('eventFromTouch requires a touch object.');
    const wayKindMap = {
        mail: 'email_sent',
        message: 'email_sent',
        call: 'call_completed',
        meeting: 'meeting_held',
        met: 'meeting_held',
        event: 'meeting_held',
    };
    return {
        id: id ?? `touch-${touch.relationship}-${touch.t}`,
        t: touch.t,
        actorIds: [`relationship:${touch.relationship}`],
        direction: touch.way === 'mail' || touch.way === 'message' ? 'outbound' : 'mutual',
        kind: wayKindMap[touch.way] ?? 'meeting_held',
        channel: { mail: 'email', call: 'voice_call' }[touch.way] ?? touch.way,
        summary: touch.note ?? `Recorded ${touch.way} touch with ${touch.relationship}`,
        outcome: 'succeeded',
        dataScope,
        evidenceRef: touch.ref ?? null,
    };
}

/**
 * Convert one outcome of a contact's file, as a brand's site keeps it (`{ channel, result, at }`: the
 * VibeStartup site's `public/lib/counterparty.js`), into an actor event input for `recordActorEvent`.
 * The site's channel words are `email`, `app`, `call` and `text`; a `CONTACT_CHANNELS` word passes as it is.
 */
export function eventFromContactOutcome(outcome, { actorId, dataScope = 'org_private', id = null } = {}) {
    if (!outcome || typeof outcome !== 'object') throw new Error('eventFromContactOutcome requires an outcome object.');
    if (!nonEmptyStr(actorId)) throw new Error('eventFromContactOutcome requires the actorId the outcome is of.');
    const channel = { app: 'in_app', call: 'voice_call', text: 'sms' }[outcome.channel] ?? outcome.channel;
    if (!CHANNEL_SET.has(channel)) throw new Error(`Outcome channel "${String(outcome.channel)}" is not a channel.`);
    if (!Object.hasOwn(CHANNEL_OUTCOME_KINDS, outcome.result)) throw new Error(`Outcome result "${String(outcome.result)}" is not an outcome kind.`);
    const ms = typeof outcome.at === 'number' ? outcome.at : Date.parse(outcome.at);
    if (!Number.isFinite(ms)) throw new Error('Outcome at must be a time (ISO 8601 or epoch milliseconds).');
    const t = new Date(ms).toISOString();
    // An opt-in is the person's own act; every other outcome is what an attempt of ours met.
    const inbound = outcome.result === 'opted_in';
    return {
        id: id ?? `outcome-${actorId}-${channel}-${t}`,
        t,
        actorIds: [actorId],
        direction: inbound ? 'inbound' : 'outbound',
        kind: channel === 'voice_call' ? 'call_completed' : (inbound ? 'email_received' : 'email_sent'),
        channel,
        summary: `${channel} ${outcome.result}`,
        outcomeKind: outcome.result,
        dataScope,
    };
}

// ── 2. FIRST-CLASS HASH-CHAINED EVENT LEDGER ─────────────────────────────────────────────────────────────────────

function validateActorEventInput(input) {
    const errors = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return ['Event must be a plain object.'];
    }
    if (!nonEmptyStr(input.id)) errors.push('Event id is required.');
    if (!isValidIso(input.t)) errors.push('Event t must be a valid ISO 8601 timestamp.');
    if (!Array.isArray(input.actorIds) || input.actorIds.length === 0 || !input.actorIds.every(nonEmptyStr)) {
        errors.push('Event actorIds must be a non-empty array of actor IDs.');
    }
    if (input.targetActorId !== undefined && input.targetActorId !== null && !nonEmptyStr(input.targetActorId)) {
        errors.push('Event targetActorId must be a non-empty string or null.');
    }
    if (!DIRECTION_SET.has(input.direction)) {
        errors.push(`Event direction must be one of: ${EVENT_DIRECTIONS.join(', ')}.`);
    }
    if (!EVENT_KIND_SET.has(input.kind)) {
        errors.push(`Event kind "${String(input.kind)}" is not a supported direct or observed event kind.`);
    }
    if (!nonEmptyStr(input.summary)) {
        errors.push('Event summary must be a non-empty string.');
    }
    if (input.outcome !== undefined && input.outcome !== null && !OUTCOME_SET.has(input.outcome)) {
        errors.push(`Event outcome must be one of: ${EVENT_OUTCOMES.join(', ')}.`);
    }
    if (input.costUsd !== undefined && input.costUsd !== null && !(typeof input.costUsd === 'number' && Number.isFinite(input.costUsd) && input.costUsd >= 0)) {
        errors.push('Event costUsd must be a non-negative finite number or null.');
    }
    if (input.latencyHours !== undefined && input.latencyHours !== null && !(typeof input.latencyHours === 'number' && Number.isFinite(input.latencyHours) && input.latencyHours >= 0)) {
        errors.push('Event latencyHours must be a non-negative finite number or null.');
    }
    if (input.trustDelta !== undefined && input.trustDelta !== null && !(typeof input.trustDelta === 'number' && Number.isFinite(input.trustDelta) && input.trustDelta >= -1 && input.trustDelta <= 1)) {
        errors.push('Event trustDelta must be a finite number in [-1, 1] or null.');
    }
    if (!isValidDataScope(input.dataScope ?? 'org_private')) {
        errors.push(`Event dataScope must be a categorical scope (${DATA_SCOPES.join(', ')}).`);
    }
    if (input.channel !== undefined && input.channel !== null && typeof input.channel !== 'string') {
        errors.push('Event channel must be a string or null.');
    }
    const observed = OBSERVED_EVENT_SET.has(input.kind) || input.direction === 'observed';
    if (input.ask !== undefined && input.ask !== null) {
        const ask = input.ask;
        if (typeof ask !== 'object' || Array.isArray(ask)) {
            errors.push('Event ask must be { role, id?, dueAt?, objectiveId? }.');
        } else {
            // Only a message of ours asks: an inbound or an observed event owes us nothing.
            if (input.direction !== 'outbound' || observed) errors.push('Event ask belongs to an outbound direct event.');
            if (!nonEmptyStr(ask.role)) errors.push('Event ask.role must be a non-empty string (the counterparty role that owes the answer).');
            if (ask.id !== undefined && ask.id !== null && !nonEmptyStr(ask.id)) errors.push('Event ask.id must be a non-empty string or null.');
            if (ask.objectiveId !== undefined && ask.objectiveId !== null && !nonEmptyStr(ask.objectiveId)) errors.push('Event ask.objectiveId must be a non-empty string or null.');
            if (ask.dueAt !== undefined && ask.dueAt !== null && !(isValidIso(ask.dueAt) || ISO_DAY_RE.test(String(ask.dueAt)))) {
                errors.push('Event ask.dueAt must be an ISO 8601 day or time, or null.');
            }
        }
    }
    if (input.of !== undefined && input.of !== null) {
        if (!nonEmptyStr(input.of)) errors.push('Event of must be the id of the attempt this event is the outcome of, or null.');
        else if (observed) errors.push('Event of belongs to a direct interaction, not an observed event.');
        else if (input.of.trim() === String(input.id ?? '').trim()) errors.push('Event of names another event: the attempt, not itself.');
    }
    if (input.answers !== undefined && input.answers !== null) {
        if (!nonEmptyStr(input.answers)) errors.push('Event answers must be the id of an ask, or null.');
        else if (input.direction !== 'inbound' && input.direction !== 'mutual') errors.push('Event answers belongs to an inbound or a mutual event: the counterparty answers.');
    }
    if (hasOutcomeKind(input)) {
        const mapped = Object.hasOwn(CHANNEL_OUTCOME_KINDS, input.outcomeKind) ? CHANNEL_OUTCOME_KINDS[input.outcomeKind] : null;
        const channel = typeof input.channel === 'string' ? input.channel.trim() : '';
        if (!mapped) {
            errors.push(`Event outcomeKind must be one of: ${Object.keys(CHANNEL_OUTCOME_KINDS).join(', ')}.`);
        } else if (OBSERVED_EVENT_SET.has(input.kind) || input.direction === 'observed') {
            errors.push('Event outcomeKind belongs to a direct interaction, not an observed event.');
        } else {
            // An opt-out or an opt-in with no channel covers every channel; any other kind is what one channel met.
            if (!(CHANNEL_SET.has(channel) || ((input.outcomeKind === 'opted_out' || input.outcomeKind === 'opted_in') && channel === ''))) {
                errors.push(`Event outcomeKind needs a channel, one of: ${CONTACT_CHANNELS.join(', ')}.`);
            }
            // Only the person opts in: an event of ours (`outbound`) or a meeting (`mutual`) never opens a channel.
            if (input.outcomeKind === 'opted_in' && input.direction !== 'inbound') {
                errors.push('Event outcomeKind "opted_in" is the person\'s own act: its direction is inbound.');
            }
            if (input.outcome !== undefined && input.outcome !== null && input.outcome !== mapped) {
                errors.push(`Event outcome "${String(input.outcome)}" disagrees with outcomeKind "${input.outcomeKind}" (${mapped}).`);
            }
        }
    }
    return errors;
}

function canonicalEventBody(ev, prevHash) {
    const isObserved = OBSERVED_EVENT_SET.has(ev.kind) || ev.direction === 'observed';
    const kindOutcome = hasOutcomeKind(ev) ? CHANNEL_OUTCOME_KINDS[ev.outcomeKind] : null;
    return {
        id: ev.id.trim(),
        t: ev.t.trim(),
        actorIds: normalizeStringArray(ev.actorIds),
        targetActorId: nonEmptyStr(ev.targetActorId) ? ev.targetActorId.trim() : null,
        direction: ev.direction,
        kind: ev.kind,
        channel: nonEmptyStr(ev.channel) ? ev.channel.trim() : null,
        summary: ev.summary.trim(),
        processSlug: nonEmptyStr(ev.processSlug) ? ev.processSlug.trim() : null,
        capabilityRef: nonEmptyStr(ev.capabilityRef) ? ev.capabilityRef.trim() : null,
        runRef: nonEmptyStr(ev.runRef) ? ev.runRef.trim() : null,
        outcome: ev.outcome ?? kindOutcome ?? (isObserved ? 'observed' : null),
        // Present only when the event says it, so the hash of an event without one does not depend on this field.
        ...(kindOutcome ? { outcomeKind: ev.outcomeKind } : {}),
        // An ask and an answer are in the hashed body only when the event says them, as `outcomeKind` is.
        ...(ev.ask ? {
            ask: {
                id: nonEmptyStr(ev.ask.id) ? ev.ask.id.trim() : ev.id.trim(),
                role: ev.ask.role.trim(),
                dueAt: ev.ask.dueAt ?? null,
                objectiveId: nonEmptyStr(ev.ask.objectiveId) ? ev.ask.objectiveId.trim() : null,
            },
        } : {}),
        ...(nonEmptyStr(ev.answers) ? { answers: ev.answers.trim() } : {}),
        // The attempt this event is the outcome of (a reply to it, or the record that nobody replied): in the
        // hashed body only when the event says it. Such an event is no attempt of its own.
        ...(nonEmptyStr(ev.of) ? { of: ev.of.trim() } : {}),
        costUsd: ev.costUsd ?? null,
        latencyHours: ev.latencyHours ?? null,
        trustDelta: ev.trustDelta ?? null,
        unlocksCapability: nonEmptyStr(ev.unlocksCapability) ? ev.unlocksCapability.trim() : null,
        dataScope: ev.dataScope ?? 'org_private',
        evidenceRef: nonEmptyStr(ev.evidenceRef) ? ev.evidenceRef.trim() : null,
        prevHash,
    };
}

/**
 * Append a direct interaction or observed external event onto the SHA-256 hash-chained Event Ledger.
 * Accepts an existing events array (or `{ events }`) and returns `{ event, events, headHash }`.
 */
export async function recordActorEvent(ledgerOrEvents, eventInput) {
    const prevEvents = Array.isArray(ledgerOrEvents)
        ? ledgerOrEvents
        : (Array.isArray(ledgerOrEvents?.events) ? ledgerOrEvents.events : []);
    const errors = validateActorEventInput(eventInput);
    if (errors.length > 0) {
        throw new Error(`Invalid actor event: ${errors.join(' ')}`);
    }
    const prevHash = prevEvents.length > 0
        ? prevEvents[prevEvents.length - 1].hash
        : GENESIS_HASH;
    if (!HEX64_RE.test(String(prevHash ?? ''))) {
        throw new Error('Previous ledger event lacks a valid 64-hex SHA-256 hash.');
    }
    const body = canonicalEventBody(eventInput, prevHash);
    const hash = await sha256Hex(body);
    const event = { ...body, hash };
    return {
        event,
        events: [...prevEvents, event],
        headHash: hash,
    };
}

/**
 * Cryptographically verify an append-only SHA-256 hash-chained Actor Event Ledger.
 * Detects payload tampering, scope mutation, deleted/reordered events, or broken prevHash links.
 */
export async function verifyActorEventLedger(ledgerOrEvents) {
    const events = Array.isArray(ledgerOrEvents)
        ? ledgerOrEvents
        : (Array.isArray(ledgerOrEvents?.events) ? ledgerOrEvents.events : null);
    if (!Array.isArray(events)) {
        return { valid: false, errors: ['Ledger must be an array of events.'], eventCount: 0, headHash: null };
    }
    const errors = [];
    const seenIds = new Set();
    let expectedPrev = GENESIS_HASH;

    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const prefix = `Event #${i + 1} (${ev?.id ?? 'unknown'})`;
        const fieldErrors = validateActorEventInput(ev);
        for (const err of fieldErrors) errors.push(`${prefix}: ${err}`);
        if (nonEmptyStr(ev?.id)) {
            if (seenIds.has(ev.id)) errors.push(`${prefix}: duplicate event id "${ev.id}".`);
            seenIds.add(ev.id);
        }
        if (ev?.prevHash !== expectedPrev) {
            errors.push(`${prefix}: broken hash chain link (expected prevHash ${expectedPrev.slice(0, 12)}…, got ${String(ev?.prevHash ?? '').slice(0, 12)}…).`);
        }
        if (!HEX64_RE.test(String(ev?.hash ?? ''))) {
            errors.push(`${prefix}: missing or malformed SHA-256 hash.`);
        } else if (fieldErrors.length === 0) {
            const body = canonicalEventBody(ev, ev.prevHash);
            const recomputed = await sha256Hex(body);
            if (recomputed !== ev.hash) {
                errors.push(`${prefix}: SHA-256 hash mismatch — event payload was tampered with.`);
            }
        }
        expectedPrev = typeof ev?.hash === 'string' ? ev.hash : expectedPrev;
    }

    return {
        valid: errors.length === 0,
        errors,
        eventCount: events.length,
        headHash: events.length > 0 ? (events[events.length - 1].hash ?? null) : null,
    };
}

/** Serialize one event or an array of events into canonical JSONL. */
export function serializeActorEventJsonl(eventsOrEvent) {
    const list = Array.isArray(eventsOrEvent) ? eventsOrEvent : (eventsOrEvent ? [eventsOrEvent] : []);
    if (list.length === 0) return '';
    return `${list.map(ev => canonical(ev)).join('\n')}\n`;
}

/** Parse a JSONL actor-event ledger. Returns `{ events, problems }`. */
export function parseActorEventsJsonl(text) {
    const events = [];
    const problems = [];
    const lines = String(text ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        let parsed;
        try {
            parsed = JSON.parse(line);
        } catch (err) {
            problems.push({ line: i + 1, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
            continue;
        }
        const errs = validateActorEventInput(parsed);
        if (!HEX64_RE.test(String(parsed?.prevHash ?? ''))) errs.push('prevHash must be a 64-hex SHA-256 string.');
        if (!HEX64_RE.test(String(parsed?.hash ?? ''))) errs.push('hash must be a 64-hex SHA-256 string.');
        if (errs.length > 0) {
            problems.push({ line: i + 1, error: errs.join(' ') });
        } else {
            events.push(parsed);
        }
    }
    return { events, problems };
}

// ── 3. EMPIRICAL INSTITUTIONAL SITUATION GRAPH BUILDER ───────────────────────────────────────────────────────────

/**
 * An actor's opt-out as its opt events leave it, read in time order (the ledger's order for equal times).
 *
 * - An `opted_out` closes every channel. The standing opt-out is the first one not taken back.
 * - An `opted_in` is the person's own inbound event. Later than the standing opt-out, and naming the
 *   opt-out's channel or no channel, it takes the opt-out back: every channel is open again.
 * - An `opted_in` that names another channel opens that channel only (a STOP by mail, then a START by
 *   text: text is open, mail stays closed). A later `opted_out` closes it again.
 *
 * → `{ optedOut, optedIn, reopenedChannels }`: the standing opt-out or null, the last opt-in that changed
 * anything or null, and the channels open while an opt-out stands.
 */
function optStateOf(optEvents) {
    let optedOut = null;
    let optedIn = null;
    let reopened = [];
    const ordered = optEvents.map((ev, i) => ({ ev, i })).sort((a, b) => Date.parse(a.ev.t) - Date.parse(b.ev.t) || a.i - b.i);
    for (const { ev } of ordered) {
        const channel = nonEmptyStr(ev.channel) ? ev.channel : null;
        if (ev.outcomeKind === 'opted_out') {
            if (!optedOut) optedOut = { at: ev.t, channel, eventId: ev.id };
            reopened = [];
            continue;
        }
        if (ev.direction !== 'inbound' || !optedOut) continue;
        optedIn = { at: ev.t, channel, eventId: ev.id };
        if (channel === null || channel === optedOut.channel) {
            optedOut = null;
            reopened = [];
        } else if (!reopened.includes(channel)) {
            reopened.push(channel);
        }
    }
    return { optedOut, optedIn, reopenedChannels: reopened };
}

function computeStats(values, fallback) {
    const nums = values.filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    if (nums.length === 0) {
        return { count: 0, mean: fallback, median: fallback };
    }
    const sorted = nums.slice().sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return {
        count: sorted.length,
        mean: round4(sum / sorted.length),
        median: round4(median),
    };
}

function makeEvidenceAccumulator() {
    return {
        successes: 0,
        failures: 0,
        trials: 0,
        trustWeightedSum: 0,
        costs: [],
        latencies: [],
        eventIds: [],
        lastEventAt: null,
    };
}

function addTrialToAccumulator(acc, ev, recencyWeight) {
    acc.eventIds.push(ev.id);
    if (!acc.lastEventAt || ev.t > acc.lastEventAt) acc.lastEventAt = ev.t;
    if (typeof ev.costUsd === 'number' && Number.isFinite(ev.costUsd)) acc.costs.push(ev.costUsd);
    if (typeof ev.latencyHours === 'number' && Number.isFinite(ev.latencyHours)) acc.latencies.push(ev.latencyHours);

    const outcome = ev.outcome;
    if (outcome === 'succeeded') {
        acc.successes += 1;
        acc.trials += 1;
    } else if (outcome === 'partial') {
        acc.successes += 0.5;
        acc.failures += 0.5;
        acc.trials += 1;
    } else if (outcome === 'failed' || outcome === 'blocked') {
        acc.failures += 1;
        acc.trials += 1;
    }

    const explicitDelta = typeof ev.trustDelta === 'number' && Number.isFinite(ev.trustDelta) ? ev.trustDelta : null;
    const implicitDelta = (OUTCOME_TRUST_SIGNAL[outcome] ?? 0)
        + (outcome === 'succeeded' ? (KIND_TRUST_BONUS[ev.kind] ?? 0) : 0);
    const delta = explicitDelta !== null ? explicitDelta : implicitDelta;
    acc.trustWeightedSum += recencyWeight * delta;
}

function finalizePosterior(acc, { priorAlpha, priorBeta, priorStrength, defaultCostUsd, defaultLeadTimeHours }) {
    const alpha = round4(priorAlpha + acc.successes);
    const beta = round4(priorBeta + acc.failures);
    const pSuccess = round4(alpha / (alpha + beta));
    const sampleCount = acc.trials;
    const confidence = round4(sampleCount / (sampleCount + priorStrength));
    const trustScore = round4(clamp(0.5 + 0.5 * Math.tanh(acc.trustWeightedSum), 0.01, 0.99));
    const costStats = computeStats(acc.costs, defaultCostUsd);
    const latencyStats = computeStats(acc.latencies, defaultLeadTimeHours);
    return {
        alpha,
        beta,
        pSuccess,
        sampleCount,
        confidence,
        trustScore,
        costUsd: costStats,
        latencyHours: latencyStats,
        expectedCostUsd: costStats.count >= 2 ? costStats.median : costStats.mean,
        expectedLeadTimeHours: latencyStats.count >= 2 ? latencyStats.median : latencyStats.mean,
        eventIds: acc.eventIds,
        lastEventAt: acc.lastEventAt,
    };
}

function deriveHumanGates(actor, capNode) {
    const gates = [];
    const seen = new Set();
    const push = g => {
        if (nonEmptyStr(g) && !seen.has(g)) {
            seen.add(g);
            gates.push(g);
        }
    };
    if (actor?.humanGateRequired) push(`human_approval:${actor.id}`);
    if (actor?.kind === 'regulator') push(`regulatory_submission:${actor.displayName}`);
    if (capNode) {
        for (const intervention of capNode.requiredInterventions ?? []) {
            if (intervention === 'human') push(`human_signoff:${capNode.id}`);
            else if (intervention === 'professional') push(`licensed_professional:${capNode.id}`);
            else if (intervention === 'physical') push(`physical_execution:${capNode.id}`);
            else if (intervention === 'financial') push(`financial_authorization:${capNode.id}`);
        }
    }
    return gates;
}

/**
 * Construct the unified directed Institutional Situation Graph from ContactActors and ActorEvents.
 *
 * Strictly enforces categorical `allowedScopes` filtering: any actor or event whose `dataScope` is
 * outside `allowedScopes` (or any event touching an excluded actor) is dropped so `org_private` data
 * can NEVER leak into `public_and_platform` or `benchmark_opt_in` graphs.
 */
export function buildInstitutionalSituationGraph(actors = [], events = [], {
    capabilityGraph = CAPABILITY_NODES,
    allowedScopes = DATA_SCOPES,
    asOf = null,
    priorAlpha = 1.5,
    priorBeta = 1.5,
    coldPriorAlpha = 1.0,
    coldPriorBeta = 3.0,
    warmPriorAlpha = 2.0,
    warmPriorBeta = 1.0,
    priorStrength = 4,
    recencyHalfLifeDays = 90,
} = {}) {
    const normalizedScopes = normalizeAllowedScopes(allowedScopes);
    const allowedSet = new Set(normalizedScopes);

    // 1. Strictly filter actors by categorical dataScope
    const actorNodes = new Map();
    const excludedActorIds = new Set();
    const actorCountsByScope = Object.fromEntries(DATA_SCOPES.map(s => [s, 0]));
    const eventCountsByScope = Object.fromEntries(DATA_SCOPES.map(s => [s, 0]));

    for (const raw of actors ?? []) {
        const actor = createContactActor(raw);
        if (!allowedSet.has(actor.dataScope)) {
            excludedActorIds.add(actor.id);
            continue;
        }
        actorCountsByScope[actor.dataScope] += 1;
        actorNodes.set(actor.id, {
            ...actor,
            directAcc: makeEvidenceAccumulator(),
            channelEvents: new Map(),
            optedOut: null,
            optEvents: [],
            observedEvents: [],
            momentumWeightedSum: 0,
            unlockedCapabilities: new Set(actor.capabilitiesGranted),
        });
    }

    // 2. Strictly filter events by categorical dataScope AND disallow any reference to excluded actors
    const allowedEvents = [];
    let excludedEventCount = 0;
    for (const ev of events ?? []) {
        if (!ev || !isValidDataScope(ev.dataScope) || !allowedSet.has(ev.dataScope)) {
            excludedEventCount += 1;
            continue;
        }
        const refs = [...(ev.actorIds ?? []), ...(ev.targetActorId ? [ev.targetActorId] : [])];
        if (refs.some(id => excludedActorIds.has(id))) {
            excludedEventCount += 1;
            continue;
        }
        eventCountsByScope[ev.dataScope] += 1;
        allowedEvents.push(ev);
    }

    // 3. Determine pure deterministic reference timestamp `asOfMs` (never reads Date.now())
    let asOfMs = isValidIso(asOf) ? Date.parse(asOf) : null;
    if (asOfMs === null) {
        let maxTs = null;
        for (const ev of allowedEvents) {
            const ms = Date.parse(ev.t);
            if (Number.isFinite(ms) && (maxTs === null || ms > maxTs)) maxTs = ms;
        }
        asOfMs = maxTs ?? Date.parse('2026-12-01T00:00:00Z');
    }
    const recencyWeight = ts => {
        const ms = Date.parse(ts);
        if (!Number.isFinite(ms)) return 0.5;
        const ageDays = Math.max(0, (asOfMs - ms) / DAY_MS);
        return clamp(Math.pow(0.5, ageDays / Math.max(1, recencyHalfLifeDays)), 0.05, 1.0);
    };

    // 4. Accumulate empirical evidence across actors, warm-intro edges, and capability-unlock edges
    const warmIntroAccs = new Map(); // key: `${fromId}=>${toId}` -> { fromActorId, toActorId, acc, source, dataScope }
    const capUnlockAccs = new Map(); // key: `${actorId}=>${capId}` -> { actorId, capabilityId, acc, dataScope }

    for (const ev of allowedEvents) {
        const w = recencyWeight(ev.t);
        const isObserved = OBSERVED_EVENT_SET.has(ev.kind) || ev.direction === 'observed';
        const participants = normalizeStringArray([...(ev.actorIds ?? []), ...(ev.targetActorId ? [ev.targetActorId] : [])]);

        // Observed external events update momentum signals on participating actors
        if (isObserved) {
            let baseDelta = OBSERVED_MOMENTUM_WEIGHTS[ev.kind] ?? 0;
            if (ev.kind === 'regulatory_action' && ev.outcome === 'succeeded') baseDelta = 0.10;
            if (typeof ev.trustDelta === 'number' && Number.isFinite(ev.trustDelta)) {
                baseDelta = ev.trustDelta;
            }
            for (const aid of participants) {
                const node = actorNodes.get(aid);
                if (!node) continue;
                node.observedEvents.push({
                    id: ev.id,
                    t: ev.t,
                    kind: ev.kind,
                    summary: ev.summary,
                    weight: round4(w),
                    momentumContribution: round4(w * baseDelta),
                    dataScope: ev.dataScope,
                });
                node.momentumWeightedSum += w * baseDelta;
                if (ev.unlocksCapability) node.unlockedCapabilities.add(ev.unlocksCapability);
            }
            continue;
        }

        // Direct interaction events update actor direct posterior & trust
        for (const aid of participants) {
            const node = actorNodes.get(aid);
            if (!node) continue;
            addTrialToAccumulator(node.directAcc, ev, w);
            if (ev.unlocksCapability) node.unlockedCapabilities.add(ev.unlocksCapability);
            if (CHANNEL_SET.has(ev.channel)) {
                if (!node.channelEvents.has(ev.channel)) node.channelEvents.set(ev.channel, []);
                node.channelEvents.get(ev.channel).push({ ev, w });
            }
            if (ev.outcomeKind === 'opted_out' || ev.outcomeKind === 'opted_in') node.optEvents.push(ev);
        }

        // Warm-intro edge evidence (`intro_made`)
        if (ev.kind === 'intro_made') {
            const fromId = ev.actorIds[0];
            const toId = ev.targetActorId ?? ev.actorIds[1] ?? null;
            if (fromId && toId && fromId !== toId && actorNodes.has(fromId) && actorNodes.has(toId)) {
                const key = `${fromId}=>${toId}`;
                if (!warmIntroAccs.has(key)) {
                    warmIntroAccs.set(key, {
                        fromActorId: fromId,
                        toActorId: toId,
                        acc: makeEvidenceAccumulator(),
                        source: 'intro_made',
                        dataScope: ev.dataScope,
                    });
                }
                addTrialToAccumulator(warmIntroAccs.get(key).acc, ev, w);
            }
        }

        // Capability-unlock evidence (explicit `unlocksCapability` or `capabilityRef` on direct events)
        const capId = ev.unlocksCapability ?? ev.capabilityRef ?? null;
        if (capId) {
            const grantingActors = participants.filter(id => actorNodes.has(id));
            // Prefer targetActorId if it grants the capability, else all participating actors that grant it (or first participant)
            const matched = grantingActors.filter(id => actorNodes.get(id).unlockedCapabilities.has(capId));
            const targets = matched.length ? matched : (ev.targetActorId && actorNodes.has(ev.targetActorId) ? [ev.targetActorId] : grantingActors.slice(0, 1));
            for (const aid of targets) {
                const node = actorNodes.get(aid);
                node.unlockedCapabilities.add(capId);
                const key = `${aid}=>${capId}`;
                if (!capUnlockAccs.has(key)) {
                    capUnlockAccs.set(key, {
                        actorId: aid,
                        capabilityId: capId,
                        acc: makeEvidenceAccumulator(),
                        dataScope: ev.dataScope,
                    });
                }
                addTrialToAccumulator(capUnlockAccs.get(key).acc, ev, w);
            }
        }
    }

    // 5. Finalize actor nodes, and each actor's channels from the same events by the same accumulator
    const finalizedActors = new Map();
    const channelPosteriors = {};
    for (const [id, node] of actorNodes.entries()) {
        Object.assign(node, optStateOf(node.optEvents));
        channelPosteriors[id] = {};
        for (const channel of CONTACT_CHANNELS) {
            const entries = node.channelEvents.get(channel);
            if (!entries) continue;
            const acc = makeEvidenceAccumulator();
            let consecutiveFailures = 0;
            let lastOutcomeKind = null;
            // In time order (the ledger's order for equal times): a streak is the newest run of failures.
            const ordered = entries.map((e, i) => ({ ...e, i })).sort((a, b) => Date.parse(a.ev.t) - Date.parse(b.ev.t) || a.i - b.i);
            for (const { ev, w } of ordered) {
                addTrialToAccumulator(acc, ev, w);
                if (ev.outcome === 'failed' || ev.outcome === 'blocked') consecutiveFailures += 1;
                else if (ev.outcome === 'succeeded') consecutiveFailures = 0;
                if (ev.outcomeKind) lastOutcomeKind = ev.outcomeKind;
            }
            channelPosteriors[id][channel] = {
                channel,
                ...finalizePosterior(acc, { priorAlpha, priorBeta, priorStrength, defaultCostUsd: 0, defaultLeadTimeHours: 24 }),
                consecutiveFailures,
                lastOutcomeKind,
            };
        }
        const directStats = finalizePosterior(node.directAcc, {
            priorAlpha: node.directAcc.trials > 0 ? priorAlpha : coldPriorAlpha,
            priorBeta: node.directAcc.trials > 0 ? priorBeta : coldPriorBeta,
            priorStrength,
            defaultCostUsd: node.defaultCostUsd ?? 0,
            defaultLeadTimeHours: node.defaultLeadTimeHours ?? 24,
        });
        const momentumScore = round4(clamp(node.momentumWeightedSum, -1, 1));
        finalizedActors.set(id, {
            id: node.id,
            kind: node.kind,
            displayName: node.displayName,
            identifiers: node.identifiers,
            affiliations: node.affiliations,
            capabilitiesGranted: [...node.unlockedCapabilities],
            tags: node.tags,
            dataScope: node.dataScope,
            provenance: node.provenance,
            status: node.status,
            ...(node.jurisdictions ? { jurisdictions: node.jurisdictions } : {}),
            ...(node.humanGateRequired !== undefined ? { humanGateRequired: node.humanGateRequired } : {}),
            ...(node.contactPolicy ? { contactPolicy: node.contactPolicy } : {}),
            ...(node.defaultCostUsd !== undefined ? { defaultCostUsd: node.defaultCostUsd } : {}),
            ...(node.defaultLeadTimeHours !== undefined ? { defaultLeadTimeHours: node.defaultLeadTimeHours } : {}),
            blocked: node.status === 'do-not-contact' || (node.optedOut !== null && node.reopenedChannels.length === 0),
            optedOut: node.optedOut,
            optedIn: node.optedIn,
            reopenedChannels: node.reopenedChannels,
            stats: directStats,
            momentum: {
                score: momentumScore,
                eventCount: node.observedEvents.length,
                recentEvents: node.observedEvents.slice(-5),
            },
        });
    }

    // 6. Build directed edges: warm intros (explicit `intro_made` + shared active `affiliations`) & capability unlocks
    const warmIntroEdges = [];
    const warmIntroKeys = new Set();

    for (const [key, entry] of warmIntroAccs.entries()) {
        warmIntroKeys.add(key);
        const fromActor = finalizedActors.get(entry.fromActorId);
        const toActor = finalizedActors.get(entry.toActorId);
        const stats = finalizePosterior(entry.acc, {
            priorAlpha: warmPriorAlpha,
            priorBeta: warmPriorBeta,
            priorStrength,
            defaultCostUsd: 0,
            defaultLeadTimeHours: 12,
        });
        warmIntroEdges.push({
            id: `warm_intro:${entry.fromActorId}=>${entry.toActorId}`,
            kind: 'warm_intro',
            fromActorId: entry.fromActorId,
            toActorId: entry.toActorId,
            source: entry.source,
            sharedOrgId: null,
            dataScope: entry.dataScope,
            stats,
            introducerTrust: fromActor?.stats.trustScore ?? 0.5,
            targetBlocked: Boolean(toActor?.blocked),
        });
    }

    // Shared active affiliation bridges (person/intermediary <-> org or two actors sharing an active orgId)
    const orgMembers = new Map(); // orgId -> actorId[]
    for (const actor of finalizedActors.values()) {
        for (const aff of actor.affiliations) {
            if (aff.active === false) continue;
            if (!orgMembers.has(aff.orgId)) orgMembers.set(aff.orgId, []);
            orgMembers.get(aff.orgId).push(actor.id);
            // Direct bridge between member and the org actor itself if present in graph
            if (finalizedActors.has(aff.orgId) && aff.orgId !== actor.id) {
                for (const [fromId, toId] of [[actor.id, aff.orgId], [aff.orgId, actor.id]]) {
                    const key = `${fromId}=>${toId}`;
                    if (warmIntroKeys.has(key)) continue;
                    warmIntroKeys.add(key);
                    const fromActor = finalizedActors.get(fromId);
                    const toActor = finalizedActors.get(toId);
                    const acc = makeEvidenceAccumulator();
                    const stats = finalizePosterior(acc, {
                        priorAlpha: warmPriorAlpha,
                        priorBeta: warmPriorBeta,
                        priorStrength,
                        defaultCostUsd: 0,
                        defaultLeadTimeHours: 16,
                    });
                    warmIntroEdges.push({
                        id: `warm_intro:${fromId}=>${toId}`,
                        kind: 'warm_intro',
                        fromActorId: fromId,
                        toActorId: toId,
                        source: 'shared_affiliation',
                        sharedOrgId: aff.orgId,
                        dataScope: fromActor.dataScope === toActor.dataScope ? fromActor.dataScope : toActor.dataScope,
                        stats,
                        introducerTrust: fromActor.stats.trustScore,
                        targetBlocked: Boolean(toActor.blocked),
                    });
                }
            }
        }
    }
    for (const [orgId, members] of orgMembers.entries()) {
        for (let i = 0; i < members.length; i++) {
            for (let j = 0; j < members.length; j++) {
                if (i === j) continue;
                const fromId = members[i];
                const toId = members[j];
                const key = `${fromId}=>${toId}`;
                if (warmIntroKeys.has(key)) continue;
                warmIntroKeys.add(key);
                const fromActor = finalizedActors.get(fromId);
                const toActor = finalizedActors.get(toId);
                const stats = finalizePosterior(makeEvidenceAccumulator(), {
                    priorAlpha: warmPriorAlpha,
                    priorBeta: warmPriorBeta,
                    priorStrength,
                    defaultCostUsd: 0,
                    defaultLeadTimeHours: 16,
                });
                warmIntroEdges.push({
                    id: `warm_intro:${fromId}=>${toId}`,
                    kind: 'warm_intro',
                    fromActorId: fromId,
                    toActorId: toId,
                    source: 'shared_affiliation',
                    sharedOrgId: orgId,
                    dataScope: fromActor.dataScope === toActor.dataScope ? fromActor.dataScope : toActor.dataScope,
                    stats,
                    introducerTrust: fromActor.stats.trustScore,
                    targetBlocked: Boolean(toActor.blocked),
                });
            }
        }
    }

    // Capability-unlock edges: every (actor, capabilityId) from capabilitiesGranted or event unlocks
    const capabilityUnlockEdges = [];
    const capEdgeSeen = new Set();
    const allCapIds = new Set();

    for (const actor of finalizedActors.values()) {
        for (const capId of actor.capabilitiesGranted) {
            allCapIds.add(capId);
            const key = `${actor.id}=>${capId}`;
            capEdgeSeen.add(key);
            const existing = capUnlockAccs.get(key);
            const capNode = capabilityGraph?.[capId] ?? null;
            const stats = existing
                ? finalizePosterior(existing.acc, {
                    priorAlpha,
                    priorBeta,
                    priorStrength,
                    defaultCostUsd: actor.defaultCostUsd ?? 0,
                    defaultLeadTimeHours: actor.defaultLeadTimeHours ?? 48,
                })
                : finalizePosterior(makeEvidenceAccumulator(), {
                    priorAlpha: priorAlpha + (actor.stats.sampleCount > 0 ? actor.stats.pSuccess * 1.0 : 0),
                    priorBeta: priorBeta + (actor.stats.sampleCount > 0 ? (1 - actor.stats.pSuccess) * 1.0 : 0),
                    priorStrength,
                    defaultCostUsd: actor.defaultCostUsd ?? 0,
                    defaultLeadTimeHours: actor.defaultLeadTimeHours ?? 48,
                });
            capabilityUnlockEdges.push({
                id: `capability_unlock:${actor.id}=>${capId}`,
                kind: 'capability_unlock',
                actorId: actor.id,
                capabilityId: capId,
                capabilityName: capNode?.name ?? capId,
                prerequisites: [...(capNode?.prerequisites ?? [])],
                humanGates: deriveHumanGates(actor, capNode),
                dataScope: existing?.dataScope ?? actor.dataScope,
                stats,
                actorBlocked: actor.blocked,
            });
        }
    }
    for (const [key, entry] of capUnlockAccs.entries()) {
        if (capEdgeSeen.has(key)) continue;
        const actor = finalizedActors.get(entry.actorId);
        if (!actor) continue;
        allCapIds.add(entry.capabilityId);
        const capNode = capabilityGraph?.[entry.capabilityId] ?? null;
        const stats = finalizePosterior(entry.acc, {
            priorAlpha,
            priorBeta,
            priorStrength,
            defaultCostUsd: actor.defaultCostUsd ?? 0,
            defaultLeadTimeHours: actor.defaultLeadTimeHours ?? 48,
        });
        capabilityUnlockEdges.push({
            id: `capability_unlock:${actor.id}=>${entry.capabilityId}`,
            kind: 'capability_unlock',
            actorId: actor.id,
            capabilityId: entry.capabilityId,
            capabilityName: capNode?.name ?? entry.capabilityId,
            prerequisites: [...(capNode?.prerequisites ?? [])],
            humanGates: deriveHumanGates(actor, capNode),
            dataScope: entry.dataScope,
            stats,
            actorBlocked: actor.blocked,
        });
    }

    // Build adjacency indices for fast Q-evaluation and trajectory planning
    const warmIntrosFrom = new Map();
    const warmIntrosTo = new Map();
    for (const edge of warmIntroEdges) {
        if (!warmIntrosFrom.has(edge.fromActorId)) warmIntrosFrom.set(edge.fromActorId, []);
        warmIntrosFrom.get(edge.fromActorId).push(edge);
        if (!warmIntrosTo.has(edge.toActorId)) warmIntrosTo.set(edge.toActorId, []);
        warmIntrosTo.get(edge.toActorId).push(edge);
    }

    const capEdgesByCapability = new Map();
    for (const edge of capabilityUnlockEdges) {
        if (!capEdgesByCapability.has(edge.capabilityId)) capEdgesByCapability.set(edge.capabilityId, []);
        capEdgesByCapability.get(edge.capabilityId).push(edge);
    }

    return {
        asOf: new Date(asOfMs).toISOString(),
        capabilityGraph: capabilityGraph ?? {},
        actors: finalizedActors,
        actorList: [...finalizedActors.values()],
        events: allowedEvents,
        channelPosteriors,
        warmIntroEdges,
        capabilityUnlockEdges,
        capabilities: [...allCapIds],
        indices: {
            warmIntrosFrom,
            warmIntrosTo,
            capEdgesByCapability,
        },
        params: {
            priorAlpha,
            priorBeta,
            coldPriorAlpha,
            coldPriorBeta,
            warmPriorAlpha,
            warmPriorBeta,
            priorStrength,
            recencyHalfLifeDays,
        },
        scopeAudit: {
            allowedScopes: normalizedScopes,
            excludedActorCount: excludedActorIds.size,
            excludedEventCount,
            actorCountsByScope,
            eventCountsByScope,
        },
    };
}

// ── 3b. CHANNEL ESCALATION SELECTOR ──────────────────────────────────────────────────────────────────────────────

function instantMs(value, name) {
    const ms = typeof value === 'number' ? value : (isValidIso(value) ? Date.parse(value) : NaN);
    if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO 8601 time or epoch milliseconds (this module reads no clock).`);
    return ms;
}

function minutesOf(hhmm, name) {
    const m = HHMM_RE.exec(String(hhmm ?? ''));
    if (!m) throw new Error(`quietHours.${name} must be "HH:MM" (24-hour).`);
    return Number(m[1]) * 60 + Number(m[2]);
}

/** The wall clock at `ms` in an IANA time zone, as the UTC milliseconds that read the same on a clock. */
function wallClockMs(ms, timeZone) {
    let parts;
    try {
        parts = new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(new Date(ms));
    } catch {
        throw new Error(`quietHours.timeZone "${String(timeZone)}" is not an IANA time zone.`);
    }
    const part = type => Number(parts.find(p => p.type === type)?.value);
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
}

/**
 * The first instant after `nowMs` at which a clock in `timeZone` reads `minuteOfDay`. The zone's offset is
 * read at the answer, not at `nowMs`, so a window that holds a clock change ends when the clock says so:
 * an hour later in real time on the night the clocks go back, an hour sooner on the night they go forward.
 * A time the clock skips (02:30 on the night it goes forward) is taken as that long past the skip (03:30).
 */
function nextLocalTime(nowMs, timeZone, minuteOfDay) {
    const wallNow = wallClockMs(nowMs, timeZone);
    let wall = wallNow - (wallNow % DAY_MS) + minuteOfDay * MINUTE_MS;
    if (wall <= wallNow) wall += DAY_MS;
    // Two rounds settle it: the first guess uses the offset at `nowMs`, the second the offset at the guess.
    let at = wall - (wallNow - nowMs);
    for (let round = 0; round < 2; round++) at = wall - (wallClockMs(at, timeZone) - at);
    return at;
}

/**
 * Whether `nowMs` is inside the quiet window, and when the window ends. `from` may be later in the day
 * than `to`: the window then crosses midnight. A window of no length holds nothing.
 */
function quietWindowAt(nowMs, quietHours) {
    if (quietHours === undefined || quietHours === null) return null;
    if (typeof quietHours !== 'object' || !nonEmptyStr(quietHours.timeZone)) {
        throw new Error('quietHours must be { timeZone, from: "HH:MM", to: "HH:MM" }.');
    }
    const from = minutesOf(quietHours.from, 'from');
    const to = minutesOf(quietHours.to, 'to');
    const channels = quietHours.channels === undefined ? [...INTERRUPTING_CHANNELS] : normalizeChannelList(quietHours.channels, 'quietHours.channels');
    const timeZone = quietHours.timeZone.trim();
    const minute = Math.floor((wallClockMs(nowMs, timeZone) % DAY_MS) / MINUTE_MS);
    const quiet = from === to ? false : (from < to ? minute >= from && minute < to : minute >= from || minute < to);
    if (!quiet) return { quiet: false, channels, until: null };
    return { quiet: true, channels, until: new Date(nextLocalTime(nowMs, timeZone, to)).toISOString() };
}

function normalizeChannelList(list, name) {
    if (!Array.isArray(list)) throw new Error(`${name} must be an array of channels.`);
    const out = [];
    for (const channel of list) {
        if (!CHANNEL_SET.has(channel)) throw new Error(`${name}: "${String(channel)}" is not a channel (${CONTACT_CHANNELS.join(', ')}).`);
        if (!out.includes(channel)) out.push(channel);
    }
    return out;
}

function capOf(caps, channel) {
    const cap = caps?.[channel] ?? DEFAULT_CHANNEL_CAPS[channel];
    const ok = cap && Number.isInteger(cap.max) && cap.max >= 0 && typeof cap.perHours === 'number' && Number.isFinite(cap.perHours) && cap.perHours > 0;
    if (!ok) throw new Error(`caps.${channel} must be { max: a whole number, perHours: a positive number }.`);
    return { max: cap.max, perHours: cap.perHours };
}

/**
 * Choose the channel of the next outreach to an actor, with the reasons as data.
 *
 * `allowedChannels` is the ladder: its order settles equal scores (absent: `CONTACT_CHANNELS`). A channel's
 * score is its posterior `pSuccess` (the neutral prior when it has no attempt), weighted by `urgency`, and
 * halved for each consecutive failure from the `demoteAfter`-th. A channel in its quiet hours or at its cap
 * is not eligible and says when it is again. An actor that is `do-not-contact` or opted out gets no channel.
 */
export function selectNextChannel(graph, actorId, {
    urgency = 'normal',
    now,
    allowedChannels = CONTACT_CHANNELS,
    quietHours,
    caps,
    demoteAfter = 2,
} = {}) {
    const nowMs = instantMs(now, 'now');
    if (!URGENCIES.includes(urgency)) throw new Error(`urgency must be one of: ${URGENCIES.join(', ')}.`);
    if (!Number.isInteger(demoteAfter) || demoteAfter < 1) throw new Error('demoteAfter must be a whole number of at least 1.');
    const ladder = normalizeChannelList(allowedChannels, 'allowedChannels');
    // Absent: the actor's own `contactPolicy`. `null`: none, whatever the actor's record says.
    const policy = graph?.actors?.get(actorId)?.contactPolicy ?? null;
    if (quietHours === undefined) quietHours = policy?.quietHours ? { timeZone: policy.timeZone, ...policy.quietHours } : null;
    if (caps === undefined) caps = policy?.caps ?? null;
    const window = quietWindowAt(nowMs, quietHours);
    const result = {
        actorId,
        now: new Date(nowMs).toISOString(),
        urgency,
        channel: null,
        suppressed: false,
        nextEligibleAt: null,
        reasons: [],
        candidates: [],
    };

    const actor = graph?.actors?.get(actorId);
    if (!actor) {
        result.reasons.push({ code: 'unknown_actor' });
        return result;
    }
    // `do-not-contact` is the file's word and is final; an opt-out stands until the person's own opt-in.
    const reopened = actor.reopenedChannels ?? [];
    const optedOutReason = actor.optedOut
        ? { code: 'opted_out', at: actor.optedOut.at, channel: actor.optedOut.channel, eventId: actor.optedOut.eventId }
        : null;
    if (actor.status === 'do-not-contact' || (optedOutReason && !ladder.some(channel => reopened.includes(channel)))) {
        result.suppressed = true;
        result.reasons.push(actor.status === 'do-not-contact' ? { code: 'do_not_contact' } : optedOutReason);
        return result;
    }

    const params = graph.params;
    const untried = finalizePosterior(makeEvidenceAccumulator(), {
        priorAlpha: params.priorAlpha,
        priorBeta: params.priorBeta,
        priorStrength: params.priorStrength,
        defaultCostUsd: 0,
        defaultLeadTimeHours: 24,
    });

    result.candidates = ladder.map(channel => {
        const stats = graph.channelPosteriors?.[actorId]?.[channel] ?? null;
        const pSuccess = stats?.pSuccess ?? untried.pSuccess;
        const consecutiveFailures = stats?.consecutiveFailures ?? 0;
        const immediacy = CHANNEL_IMMEDIACY[channel];
        const urgencyWeight = urgency === 'high' ? 0.6 + 0.4 * immediacy : (urgency === 'low' ? 0.6 + 0.4 * (1 - immediacy) : 1);
        const demoted = consecutiveFailures >= demoteAfter;
        const demotion = demoted ? Math.pow(0.5, consecutiveFailures - demoteAfter + 1) : 1;
        const reasons = [];
        let availableAt = null;
        const later = at => { if (availableAt === null || at > availableAt) availableAt = at; };

        // An opt-out stands and the person opened other channels only: this one stays closed, with no time.
        const closed = Boolean(optedOutReason) && !reopened.includes(channel);
        if (closed) reasons.push({ ...optedOutReason, closes: channel });
        if (demoted) reasons.push({ code: 'demoted', channel, consecutiveFailures, factor: round4(demotion) });
        if (window?.quiet && window.channels.includes(channel)) {
            reasons.push({ code: 'quiet_hours', channel, until: window.until, timeZone: quietHours.timeZone.trim() });
            later(window.until);
        }
        const cap = capOf(caps, channel);
        const windowStart = nowMs - cap.perHours * HOUR_MS;
        const attempts = (graph.events ?? [])
            // An event that says what an earlier attempt met (`of`) is not one more attempt.
            .filter(ev => ev.direction === 'outbound' && ev.channel === channel && !ev.of
                && (ev.actorIds?.includes(actorId) || ev.targetActorId === actorId))
            .map(ev => Date.parse(ev.t))
            .filter(ms => ms > windowStart && ms <= nowMs)
            .sort((a, b) => a - b);
        if (attempts.length >= cap.max) {
            // The attempt that must leave the window before one more fits.
            const frees = cap.max > 0 ? new Date(attempts[attempts.length - cap.max] + cap.perHours * HOUR_MS).toISOString() : null;
            reasons.push({ code: 'cap_reached', channel, attempts: attempts.length, max: cap.max, perHours: cap.perHours, until: frees });
            if (frees) later(frees);
        }
        const eligible = !reasons.some(r => r.code === 'quiet_hours' || r.code === 'cap_reached' || r.code === 'opted_out');
        return {
            channel,
            eligible,
            score: round4(pSuccess * urgencyWeight * demotion),
            pSuccess,
            sampleCount: stats?.sampleCount ?? 0,
            consecutiveFailures,
            lastOutcomeKind: stats?.lastOutcomeKind ?? null,
            attemptsInWindow: attempts.length,
            cap,
            availableAt: eligible || closed ? null : availableAt,
            reasons,
        };
    });

    for (const candidate of result.candidates) result.reasons.push(...candidate.reasons);
    // A stable sort: the ladder's order settles equal scores.
    const best = result.candidates.filter(c => c.eligible).sort((a, b) => b.score - a.score)[0] ?? null;
    if (best) {
        result.channel = best.channel;
        result.reasons.push({ code: 'selected', channel: best.channel, score: best.score, pSuccess: best.pSuccess });
    } else {
        const times = result.candidates.map(c => c.availableAt).filter(Boolean).sort();
        result.nextEligibleAt = times[0] ?? null;
        result.reasons.push({ code: 'no_eligible_channel', nextEligibleAt: result.nextEligibleAt });
    }
    return result;
}

// ── 3c. THE REPLY WINDOW: WHAT A MESSAGE MET ─────────────────────────────────────────────────────────────────────

/**
 * How long a message on a channel waits for its reply, in hours. A reply inside the window after an attempt is
 * `replied_fast`; an attempt whose window passed with no reply is `ignored`. A call has no window: its end says
 * what it met (`answered`, `voicemail`, `no_answer`).
 */
export const REPLY_WINDOW_HOURS = Object.freeze({ sms: 4, in_app: 24, slack: 24, x_dm: 24, email: 48 });

const namesActor = (ev, actorId) => Boolean(ev.actorIds?.includes(actorId) || ev.targetActorId === actorId);
/** An attempt of ours that waits for a reply: an outbound message on a channel with a window, that is no outcome itself. */
const isOpenAttempt = ev => ev.direction === 'outbound' && !ev.of && !ev.outcomeKind && Object.hasOwn(REPLY_WINDOW_HOURS, ev.channel ?? '');

/**
 * What an inbound message from `actorId` on `channel` at `at` is a reply to: the newest attempt of ours on that
 * channel whose window holds `at` and that no earlier inbound message already answered.
 * → `{ outcomeKind: 'replied_fast', of, latencyHours }`, or `null` (a message nobody was waiting on, or a late one).
 */
export function replyOutcomeOf(events, { actorId, channel, at } = {}) {
    const atMs = instantMs(at, 'at');
    if (!Object.hasOwn(REPLY_WINDOW_HOURS, channel ?? '')) return null;
    const windowMs = REPLY_WINDOW_HOURS[channel] * HOUR_MS;
    const mine = (events ?? []).filter(ev => ev && ev.channel === channel && namesActor(ev, actorId));
    const answered = new Set(mine.filter(ev => ev.direction === 'inbound' && ev.of).map(ev => ev.of));
    const attempt = mine
        .filter(ev => isOpenAttempt(ev) && !answered.has(ev.id))
        .map(ev => ({ ev, ms: Date.parse(ev.t) }))
        .filter(({ ms }) => ms <= atMs && atMs - ms <= windowMs)
        .sort((a, b) => b.ms - a.ms)[0];
    if (!attempt) return null;
    return { outcomeKind: 'replied_fast', of: attempt.ev.id, latencyHours: round4((atMs - attempt.ms) / HOUR_MS) };
}

/**
 * The attempts whose reply window passed by `now` with no reply, as the events that record it
 * (`recordActorEvent` inputs, oldest first). An event's id is `<attempt id>:ignored`, so writing it twice is
 * refused by its id; an attempt a ledger already holds the outcome of is not listed.
 * A reply inside the window answers every attempt of ours on the channel that was still waiting.
 */
export function ignoredAttemptsOf(events, now) {
    const nowMs = instantMs(now, 'now');
    const list = (events ?? []).filter(Boolean);
    const settled = new Set(list.filter(ev => ev.of).map(ev => ev.of));
    const out = [];
    for (const ev of list) {
        if (!isOpenAttempt(ev) || settled.has(ev.id)) continue;
        const sentMs = Date.parse(ev.t);
        const endMs = sentMs + REPLY_WINDOW_HOURS[ev.channel] * HOUR_MS;
        if (!Number.isFinite(sentMs) || endMs > nowMs) continue;
        const actorId = ev.targetActorId ?? ev.actorIds?.[0];
        const replied = list.some(other => other.direction === 'inbound' && other.channel === ev.channel && namesActor(other, actorId)
            && Date.parse(other.t) >= sentMs && Date.parse(other.t) <= endMs);
        if (replied) continue;
        out.push({
            id: `${ev.id}:ignored`,
            t: new Date(endMs).toISOString(),
            actorIds: [...ev.actorIds],
            ...(ev.targetActorId ? { targetActorId: ev.targetActorId } : {}),
            direction: 'outbound',
            kind: ev.kind,
            channel: ev.channel,
            summary: `${ev.channel} ignored`,
            outcomeKind: 'ignored',
            of: ev.id,
            dataScope: ev.dataScope ?? 'org_private',
        });
    }
    return out.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

// ── 3d. WHO AN IDENTIFIER IS ─────────────────────────────────────────────────────────────────────────────────────

const plainMail = part => [...new TextEncoder().encode(part)]
    .map(b => (/[a-z0-9._-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `:${b.toString(16).padStart(2, '0')}`)).join('');

/**
 * The id of the actor a phone number or a mail address is, when no actor's record holds it. Plain and reversible
 * (`identifierOfActorId`): `phone:15551234567` for +15551234567; `mail:<local>/<domain>` for a lower-cased
 * address, where a byte outside `a-z 0-9 . _ -` is `:<two hex digits>` (`+` is `:2b`).
 * An address whose id would pass 128 characters has no derived id: `null`.
 */
export function actorIdOfIdentifier({ phone, email } = {}) {
    if (nonEmptyStr(phone)) {
        const digits = phone.trim().replace(/^\+/, '');
        return /^\d{4,15}$/.test(digits) ? `phone:${digits}` : null;
    }
    if (nonEmptyStr(email)) {
        const address = email.trim().toLowerCase();
        const at = address.lastIndexOf('@');
        if (at <= 0 || at === address.length - 1) return null;
        const id = `mail:${plainMail(address.slice(0, at))}/${plainMail(address.slice(at + 1))}`;
        return ACTOR_ID_RE.test(id) ? id : null;
    }
    return null;
}

/** The identifier a derived actor id says: `{ phone }`, `{ email }`, or `null` for any other id. */
export function identifierOfActorId(id) {
    if (typeof id !== 'string') return null;
    if (/^phone:\d{4,15}$/.test(id)) return { phone: `+${id.slice(6)}` };
    const m = /^mail:([^/]+)\/([^/]+)$/.exec(id);
    if (!m) return null;
    const plain = part => new TextDecoder().decode(Uint8Array.from(part.match(/:[0-9a-f]{2}|[^:]/g) ?? [], t => (t.length === 3 ? parseInt(t.slice(1), 16) : t.charCodeAt(0))));
    return { email: `${plain(m[1])}@${plain(m[2])}` };
}

const digitsOf = phone => String(phone ?? '').replace(/\D/g, '');

/**
 * The actor a send is to. `actor` names one by id; else the actor whose `identifiers` hold the phone number or the
 * mail address; else a minimal actor under the identifier's derived id, so a person no record names still has a
 * ledger of what reached them. → `{ actor, known }` (`known`: a record of `actors`), or `null` when nothing names anyone.
 */
export function resolveContactActor(actors, { actor: actorId, phone, email } = {}) {
    const list = actors ?? [];
    if (nonEmptyStr(actorId)) {
        const found = list.find(a => a.id === actorId.trim());
        if (found) return { actor: found, known: true };
        const identifier = identifierOfActorId(actorId.trim());
        return identifier ? resolveContactActor(list, identifier) : null;
    }
    const mail = nonEmptyStr(email) ? email.trim().toLowerCase() : null;
    const digits = nonEmptyStr(phone) ? digitsOf(phone) : null;
    const found = list.find(a => (mail && a.identifiers?.emails?.includes(mail))
        || (digits && a.identifiers?.phones?.some(p => digitsOf(p) === digits)));
    if (found) return { actor: found, known: true };
    const id = actorIdOfIdentifier(digits ? { phone } : { email: mail });
    if (!id) return null;
    return {
        known: false,
        actor: createContactActor({
            id,
            kind: 'person',
            displayName: digits ? phone.trim() : mail,
            identifiers: digits ? { phones: [phone.trim()] } : { emails: [mail] },
            dataScope: 'org_private',
            provenance: { source: 'contact-ledger', method: 'derived from the identifier a send named' },
        }),
    };
}

// ── 4. INSTITUTIONAL SITUATION POSTURE, Q-FUNCTION & OPTIMAL TRAJECTORY PLANNER ──────────────────────────────────

function normalizePosture(posture = {}) {
    return {
        currentCapabilities: normalizeStringArray(posture.currentCapabilities ?? []),
        reachedActors: normalizeStringArray(posture.reachedActors ?? []),
        targetCapability: nonEmptyStr(posture.targetCapability) ? posture.targetCapability.trim() : null,
        targetActorId: nonEmptyStr(posture.targetActorId) ? posture.targetActorId.trim() : null,
        budgetUsd: typeof posture.budgetUsd === 'number' && Number.isFinite(posture.budgetUsd) ? posture.budgetUsd : Infinity,
        maxLeadTimeHours: typeof posture.maxLeadTimeHours === 'number' && Number.isFinite(posture.maxLeadTimeHours) ? posture.maxLeadTimeHours : Infinity,
        gamma: typeof posture.gamma === 'number' && posture.gamma > 0 && posture.gamma <= 1 ? posture.gamma : 0.9,
        costWeight: typeof posture.costWeight === 'number' && Number.isFinite(posture.costWeight) ? posture.costWeight : 0.01,
        timeWeight: typeof posture.timeWeight === 'number' && Number.isFinite(posture.timeWeight) ? posture.timeWeight : 0.005,
        rewardGoal: typeof posture.rewardGoal === 'number' && Number.isFinite(posture.rewardGoal) ? posture.rewardGoal : 100,
        failPenalty: typeof posture.failPenalty === 'number' && Number.isFinite(posture.failPenalty) ? posture.failPenalty : -5,
    };
}

function isGoalAchieved(posture) {
    const hasCapGoal = Boolean(posture.targetCapability);
    const hasActorGoal = Boolean(posture.targetActorId);
    if (!hasCapGoal && !hasActorGoal) return false;
    const capMet = !hasCapGoal || posture.currentCapabilities.includes(posture.targetCapability);
    const actorMet = !hasActorGoal || posture.reachedActors.includes(posture.targetActorId);
    return capMet && actorMet;
}

/** Transitive prerequisite capabilities needed for `targetCapability` that are not yet held. */
function neededCapabilitiesFor(graph, targetCapability, heldSet) {
    if (!targetCapability) return new Set();
    const needed = new Set();
    const stack = [targetCapability];
    while (stack.length > 0) {
        const capId = stack.pop();
        if (!capId || needed.has(capId) || heldSet.has(capId)) continue;
        needed.add(capId);
        const node = graph.capabilityGraph?.[capId];
        for (const pre of node?.prerequisites ?? []) {
            if (!heldSet.has(pre)) stack.push(pre);
        }
    }
    return needed;
}

/**
 * Default admissible Bellman value estimate `V(s)` for an institutional situation posture.
 * Evaluates shortest effective distance in actor-reach and capability-prerequisite space so
 * hops that unlock a needed prerequisite or reach a trusted intermediary/target strictly raise V(s).
 */
export function defaultPostureValueFn(graph, posture) {
    const p = normalizePosture(posture);
    if (isGoalAchieved(p)) return 0; // Terminal reward already realized when transitioning into the goal state
    if (p.budgetUsd < 0 || p.maxLeadTimeHours < 0) return 0;

    const heldCaps = new Set(p.currentCapabilities);
    const reached = new Set(p.reachedActors);

    // Distance to reach a target actor via warm intro graph (BFS from reachedActors)
    const minWarmHopsToActor = targetId => {
        if (!targetId) return 0;
        if (reached.has(targetId)) return 0;
        const dist = new Map();
        const queue = [];
        for (const rid of reached) {
            dist.set(rid, 0);
            queue.push(rid);
        }
        while (queue.length > 0) {
            const cur = queue.shift();
            const d = dist.get(cur);
            if (d >= 4) continue;
            for (const edge of graph.indices.warmIntrosFrom.get(cur) ?? []) {
                if (edge.targetBlocked) continue;
                if (!dist.has(edge.toActorId)) {
                    dist.set(edge.toActorId, d + 1);
                    if (edge.toActorId === targetId) return d + 1;
                    queue.push(edge.toActorId);
                }
            }
        }
        // Cold outreach is 1 hop away, discounted heavily for low cold probability
        return graph.actors.has(targetId) && !graph.actors.get(targetId).blocked ? 2.5 : Infinity;
    };

    let estimatedHops = Infinity;
    let bestTerminalProb = 0.5;

    if (p.targetCapability && !heldCaps.has(p.targetCapability)) {
        const needed = neededCapabilitiesFor(graph, p.targetCapability, heldCaps);
        const prereqCount = Math.max(0, needed.size - 1);
        const granters = (graph.indices.capEdgesByCapability.get(p.targetCapability) ?? []).filter(e => !e.actorBlocked);
        if (granters.length === 0) return 0;
        let bestGranterDist = Infinity;
        for (const edge of granters) {
            const actorDist = minWarmHopsToActor(edge.actorId);
            const totalDist = prereqCount + actorDist + 1;
            if (totalDist < bestGranterDist) {
                bestGranterDist = totalDist;
                bestTerminalProb = edge.stats.pSuccess;
            }
        }
        estimatedHops = bestGranterDist;
    } else if (p.targetActorId && !reached.has(p.targetActorId)) {
        const target = graph.actors.get(p.targetActorId);
        if (!target || target.blocked) return 0;
        const warmDist = minWarmHopsToActor(p.targetActorId);
        estimatedHops = warmDist;
        // Best inbound edge probability from currently reached actors if 1 warm hop away
        if (warmDist === 1) {
            let bestP = 0;
            for (const edge of graph.indices.warmIntrosTo.get(p.targetActorId) ?? []) {
                if (reached.has(edge.fromActorId) && edge.stats.pSuccess > bestP) {
                    bestP = edge.stats.pSuccess;
                }
            }
            bestTerminalProb = Math.max(0.5, bestP);
        } else {
            bestTerminalProb = Math.max(0.25, target.stats.pSuccess);
        }
    }

    if (!Number.isFinite(estimatedHops) || estimatedHops <= 0) return 0;
    return round4(p.rewardGoal * Math.pow(p.gamma, estimatedHops) * clamp(bestTerminalProb, 0.15, 0.95));
}

function applySuccessState(posture, hopEval) {
    const nextCaps = new Set(posture.currentCapabilities);
    const nextReached = new Set(posture.reachedActors);
    if (hopEval.toActorId) nextReached.add(hopEval.toActorId);
    if (hopEval.capabilityId) nextCaps.add(hopEval.capabilityId);
    return {
        ...posture,
        currentCapabilities: [...nextCaps],
        reachedActors: [...nextReached],
        budgetUsd: posture.budgetUsd - hopEval.expectedCostUsd,
        maxLeadTimeHours: posture.maxLeadTimeHours - hopEval.expectedLeadTimeHours,
    };
}

function applyFailState(posture, hopEval) {
    return {
        ...posture,
        budgetUsd: posture.budgetUsd - hopEval.expectedCostUsd,
        maxLeadTimeHours: posture.maxLeadTimeHours - hopEval.expectedLeadTimeHours,
    };
}

function resolveHopMetrics(graph, posture, hop) {
    const rationale = [];
    const humanGates = [];
    const addGate = g => { if (nonEmptyStr(g) && !humanGates.includes(g)) humanGates.push(g); };

    if (hop.kind === 'direct_outreach') {
        const actor = graph.actors.get(hop.toActorId);
        if (!actor) throw new Error(`Unknown target actor "${hop.toActorId}" in direct_outreach hop.`);
        const stats = actor.stats;
        const momentumAdj = clamp(1 + 0.12 * actor.momentum.score, 0.85, 1.15);
        const pSuccess = round4(clamp(stats.pSuccess * momentumAdj, 0.01, 0.99));
        const expectedCostUsd = hop.costUsd ?? stats.expectedCostUsd;
        const expectedLeadTimeHours = hop.leadTimeHours ?? stats.expectedLeadTimeHours;
        if (actor.humanGateRequired) addGate(`human_approval:${actor.id}`);
        if (actor.kind === 'regulator') addGate(`regulatory_outreach:${actor.displayName}`);

        rationale.push(
            stats.sampleCount > 0
                ? `Empirical direct posterior P(success)=${stats.pSuccess} from ${stats.sampleCount} trial(s) (alpha=${stats.alpha}, beta=${stats.beta}, confidence=${stats.confidence}).`
                : `Cold direct outreach prior P(success)=${stats.pSuccess} (0 prior trials, confidence=0).`,
        );
        if (actor.momentum.eventCount > 0) {
            rationale.push(`Observed external momentum=${actor.momentum.score} across ${actor.momentum.eventCount} event(s) (multiplier ${round4(momentumAdj)}x).`);
        }
        return {
            hopId: hop.hopId ?? `direct:${actor.id}`,
            kind: 'direct_outreach',
            fromActorId: null,
            fromActorName: null,
            toActorId: actor.id,
            actorName: actor.displayName,
            capabilityId: null,
            label: `Direct outreach to ${actor.displayName}`,
            pSuccess,
            confidence: stats.confidence,
            sampleCount: stats.sampleCount,
            expectedCostUsd: round4(expectedCostUsd),
            expectedLeadTimeHours: round4(expectedLeadTimeHours),
            trustScore: stats.trustScore,
            rationale,
            humanGates,
            dataScope: actor.dataScope,
            prerequisitesMet: true,
            missingPrerequisites: [],
        };
    }

    if (hop.kind === 'warm_intro') {
        const fromActor = graph.actors.get(hop.fromActorId);
        const toActor = graph.actors.get(hop.toActorId);
        if (!fromActor || !toActor) {
            throw new Error(`Unknown actor(s) in warm_intro hop (${hop.fromActorId} -> ${hop.toActorId}).`);
        }
        const edge = (graph.indices.warmIntrosFrom.get(hop.fromActorId) ?? []).find(e => e.toActorId === hop.toActorId);
        if (!edge) {
            throw new Error(`No warm_intro edge exists from "${hop.fromActorId}" to "${hop.toActorId}".`);
        }
        const trustBoost = clamp(0.85 + 0.30 * fromActor.stats.trustScore, 0.80, 1.15);
        const momentumAdj = clamp(1 + 0.10 * toActor.momentum.score, 0.88, 1.12);
        const pSuccess = round4(clamp(edge.stats.pSuccess * trustBoost * momentumAdj, 0.01, 0.99));
        const trustScore = round4((fromActor.stats.trustScore + edge.stats.trustScore) / 2);
        const expectedCostUsd = hop.costUsd ?? edge.stats.expectedCostUsd;
        const expectedLeadTimeHours = hop.leadTimeHours ?? edge.stats.expectedLeadTimeHours;
        if (fromActor.humanGateRequired) addGate(`human_intro_request:${fromActor.id}`);
        if (toActor.humanGateRequired) addGate(`human_approval:${toActor.id}`);

        rationale.push(
            edge.stats.sampleCount > 0
                ? `Warm intro via ${fromActor.displayName} (${edge.source}): empirical P=${edge.stats.pSuccess} (${edge.stats.sampleCount} trial(s), confidence=${edge.stats.confidence}).`
                : `Warm intro via ${fromActor.displayName} (${edge.source}${edge.sharedOrgId ? ` @ ${edge.sharedOrgId}` : ''}): warm prior P=${edge.stats.pSuccess}.`,
        );
        rationale.push(`Intermediary trust=${fromActor.stats.trustScore} (boost ${round4(trustBoost)}x).`);
        if (toActor.momentum.eventCount > 0) {
            rationale.push(`Target external momentum=${toActor.momentum.score} (${toActor.momentum.eventCount} observed event(s)).`);
        }
        return {
            hopId: hop.hopId ?? `warm:${fromActor.id}=>${toActor.id}`,
            kind: 'warm_intro',
            fromActorId: fromActor.id,
            fromActorName: fromActor.displayName,
            toActorId: toActor.id,
            actorName: toActor.displayName,
            capabilityId: null,
            label: `Warm intro: ${fromActor.displayName} -> ${toActor.displayName}`,
            pSuccess,
            confidence: edge.stats.confidence,
            sampleCount: edge.stats.sampleCount,
            expectedCostUsd: round4(expectedCostUsd),
            expectedLeadTimeHours: round4(expectedLeadTimeHours),
            trustScore,
            rationale,
            humanGates,
            dataScope: edge.dataScope,
            prerequisitesMet: true,
            missingPrerequisites: [],
        };
    }

    if (hop.kind === 'capability_unlock') {
        const actorId = hop.actorId ?? hop.toActorId;
        const actor = graph.actors.get(actorId);
        if (!actor) throw new Error(`Unknown actor "${actorId}" in capability_unlock hop.`);
        const edge = (graph.indices.capEdgesByCapability.get(hop.capabilityId) ?? []).find(e => e.actorId === actorId);
        if (!edge) {
            throw new Error(`Actor "${actorId}" has no capability_unlock edge for "${hop.capabilityId}".`);
        }
        const heldCaps = new Set(posture.currentCapabilities);
        const missingPrerequisites = edge.prerequisites.filter(pre => !heldCaps.has(pre));
        const prerequisitesMet = missingPrerequisites.length === 0;
        const actorReached = posture.reachedActors.includes(actor.id);

        // If actor is not yet reached, cold-access penalty applies unless they are reached first (e.g., via warm intro)
        const accessFactor = actorReached ? 1.0 : clamp(actor.stats.pSuccess, 0.25, 0.85);
        const prereqFactor = prerequisitesMet ? 1.0 : 0.15;
        const momentumAdj = clamp(1 + 0.10 * actor.momentum.score, 0.85, 1.15);
        const pSuccess = round4(clamp(edge.stats.pSuccess * accessFactor * prereqFactor * momentumAdj, 0.01, 0.99));
        const expectedCostUsd = hop.costUsd ?? edge.stats.expectedCostUsd;
        const expectedLeadTimeHours = hop.leadTimeHours ?? edge.stats.expectedLeadTimeHours;
        for (const g of edge.humanGates) addGate(g);

        rationale.push(
            edge.stats.sampleCount > 0
                ? `Capability "${edge.capabilityName}" via ${actor.displayName}: empirical P=${edge.stats.pSuccess} from ${edge.stats.sampleCount} trial(s) (confidence=${edge.stats.confidence}).`
                : `Capability "${edge.capabilityName}" via ${actor.displayName}: prior P=${edge.stats.pSuccess} (0 direct capability trials).`,
        );
        if (!actorReached) {
            rationale.push(`Actor not yet reached — cold access multiplier ${round4(accessFactor)}x applied (reach actor first for full success probability).`);
        } else {
            rationale.push(`Actor already reached (trust=${actor.stats.trustScore}) — full warm access.`);
        }
        if (!prerequisitesMet) {
            rationale.push(`Missing prerequisite capabilities: ${missingPrerequisites.join(', ')} (penalty applied).`);
        }
        return {
            hopId: hop.hopId ?? `cap:${actor.id}=>${edge.capabilityId}`,
            kind: 'capability_unlock',
            fromActorId: actor.id,
            fromActorName: actor.displayName,
            toActorId: actor.id,
            actorName: actor.displayName,
            capabilityId: edge.capabilityId,
            capabilityName: edge.capabilityName,
            label: `Unlock ${edge.capabilityName} via ${actor.displayName}`,
            pSuccess,
            confidence: edge.stats.confidence,
            sampleCount: edge.stats.sampleCount,
            expectedCostUsd: round4(expectedCostUsd),
            expectedLeadTimeHours: round4(expectedLeadTimeHours),
            trustScore: round4((actor.stats.trustScore + edge.stats.trustScore) / 2),
            rationale,
            humanGates,
            dataScope: edge.dataScope,
            prerequisitesMet,
            missingPrerequisites,
        };
    }

    throw new Error(`Unsupported hop kind "${String(hop?.kind)}". Expected direct_outreach, warm_intro, or capability_unlock.`);
}

/**
 * Compute the explicit Bellman Q-value `Q(s, a)` for a single candidate hop `a` from institutional
 * situation posture `s`:
 *
 *   Q(s, a) = pSuccess * (immediateReward + gamma * V(s_success))
 *           + (1 - pSuccess) * (failPenalty + gamma * V(s_fail))
 *           - costWeight * expectedCostUsd
 *           - timeWeight * expectedLeadTimeHours
 */
export function estimateHopQValue(graph, posture, hop, valueFn = defaultPostureValueFn) {
    const p = normalizePosture(posture);
    const metrics = resolveHopMetrics(graph, p, hop);
    const alreadyAchieved = isGoalAchieved(p);
    const sSuccess = applySuccessState(p, metrics);
    const sFail = applyFailState(p, metrics);
    const achievesGoalNow = !alreadyAchieved && isGoalAchieved(sSuccess);
    const immediateReward = achievesGoalNow ? p.rewardGoal : 0;

    const vSuccess = typeof valueFn === 'function' ? Number(valueFn(graph, sSuccess)) || 0 : 0;
    const vFail = typeof valueFn === 'function' ? Number(valueFn(graph, sFail)) || 0 : 0;

    const qValue = round4(
        metrics.pSuccess * (immediateReward + p.gamma * vSuccess)
        + (1 - metrics.pSuccess) * (p.failPenalty + p.gamma * vFail)
        - p.costWeight * metrics.expectedCostUsd
        - p.timeWeight * metrics.expectedLeadTimeHours,
    );

    const rationale = [
        ...metrics.rationale,
        `Q(s,a) = ${metrics.pSuccess}*(${immediateReward} + ${p.gamma}*${round4(vSuccess)}) + ${round4(1 - metrics.pSuccess)}*(${p.failPenalty} + ${p.gamma}*${round4(vFail)}) - ${p.costWeight}*$${metrics.expectedCostUsd} - ${p.timeWeight}*${metrics.expectedLeadTimeHours}h = ${qValue}.`,
    ];

    return {
        ...metrics,
        qValue,
        immediateReward,
        vSuccess: round4(vSuccess),
        vFail: round4(vFail),
        achievesGoal: achievesGoalNow,
        rationale,
    };
}

/** Enumerate all legal next hops from the current institutional posture within budget & lead-time constraints. */
function enumerateLegalHops(graph, posture) {
    const p = normalizePosture(posture);
    const reached = new Set(p.reachedActors);
    const heldCaps = new Set(p.currentCapabilities);
    const hops = [];

    // 1. Direct outreach hops to unreached, non-blocked actors
    for (const actor of graph.actorList) {
        if (actor.blocked || reached.has(actor.id)) continue;
        hops.push({ kind: 'direct_outreach', toActorId: actor.id });
    }

    // 2. Warm intro hops from already-reached actors to unreached, non-blocked actors
    for (const fromId of reached) {
        for (const edge of graph.indices.warmIntrosFrom.get(fromId) ?? []) {
            if (edge.targetBlocked || reached.has(edge.toActorId)) continue;
            hops.push({ kind: 'warm_intro', fromActorId: edge.fromActorId, toActorId: edge.toActorId });
        }
    }

    // 3. Capability-unlock hops for unheld capabilities (requiring prerequisites met if strictly gated or scored with penalty)
    for (const edge of graph.capabilityUnlockEdges) {
        if (edge.actorBlocked || heldCaps.has(edge.capabilityId)) continue;
        // Only propose capability unlock when prerequisites are met (so trajectories unlock prerequisites first!)
        const prereqsMet = edge.prerequisites.every(pre => heldCaps.has(pre));
        if (!prereqsMet) continue;
        hops.push({ kind: 'capability_unlock', actorId: edge.actorId, capabilityId: edge.capabilityId });
    }

    return hops;
}

/**
 * Enumerate every legal next hop from `posture`, score each with `estimateHopQValue`, filter by
 * remaining `budgetUsd` and `maxLeadTimeHours`, and return ranked hops descending by `qValue`.
 */
export function rankNextHops(graph, posture, { limit = 20, valueFn = defaultPostureValueFn } = {}) {
    const p = normalizePosture(posture);
    const candidates = enumerateLegalHops(graph, p);
    const scored = [];

    for (const hop of candidates) {
        const evaluated = estimateHopQValue(graph, p, hop, valueFn);
        if (evaluated.expectedCostUsd > p.budgetUsd) continue;
        if (evaluated.expectedLeadTimeHours > p.maxLeadTimeHours) continue;
        scored.push(evaluated);
    }

    scored.sort((a, b) =>
        b.qValue - a.qValue
        || b.pSuccess - a.pSuccess
        || b.confidence - a.confidence
        || a.hopId.localeCompare(b.hopId),
    );
    return typeof limit === 'number' && limit > 0 ? scored.slice(0, limit) : scored;
}

/**
 * Exact backward-inducted Bellman return `totalQ` along a concrete multi-hop trajectory:
 *   V_k = 0
 *   V_i = p_i * (imm_i + gamma * V_{i+1}) + (1 - p_i) * failPenalty - costWeight * cost_i - timeWeight * time_i
 */
function scoreTrajectoryBackward(hops, posture, goalReached) {
    let nextV = 0;
    for (let i = hops.length - 1; i >= 0; i--) {
        const h = hops[i];
        const imm = (i === hops.length - 1 && goalReached) ? posture.rewardGoal : 0;
        nextV = h.pSuccess * (imm + posture.gamma * nextV)
            + (1 - h.pSuccess) * posture.failPenalty
            - posture.costWeight * h.expectedCostUsd
            - posture.timeWeight * h.expectedLeadTimeHours;
    }
    return round4(nextV);
}

function summarizeTrajectory(hops, basePosture, goalReached) {
    const totalQ = scoreTrajectoryBackward(hops, basePosture, goalReached);
    const cumulativeSuccessProb = hops.length
        ? round4(hops.reduce((acc, h) => acc * h.pSuccess, 1))
        : (goalReached ? 1 : 0);
    const totalExpectedCostUsd = round4(hops.reduce((acc, h) => acc + h.expectedCostUsd, 0));
    const totalExpectedLeadTimeHours = round4(hops.reduce((acc, h) => acc + h.expectedLeadTimeHours, 0));
    const minConfidence = hops.length ? round4(Math.min(...hops.map(h => h.confidence))) : 1;
    const humanGates = [];
    const seenGates = new Set();
    const dataScopes = [];
    const seenScopes = new Set();
    for (const h of hops) {
        for (const g of h.humanGates ?? []) {
            if (!seenGates.has(g)) { seenGates.add(g); humanGates.push(g); }
        }
        if (h.dataScope && !seenScopes.has(h.dataScope)) {
            seenScopes.add(h.dataScope);
            dataScopes.push(h.dataScope);
        }
    }
    return {
        signature: hops.map(h => h.hopId).join(' -> '),
        goalReached,
        hopCount: hops.length,
        hops,
        totalQ,
        cumulativeSuccessProb,
        totalExpectedCostUsd,
        totalExpectedLeadTimeHours,
        minConfidence,
        humanGates,
        dataScopes,
    };
}

/**
 * Plan the top-K optimal multi-hop trajectories from an Institutional Situation Posture using
 * bounded Bellman beam search with cycle avoidance and strict budget & lead-time constraints.
 */
export function planOptimalTrajectory(graph, posture, {
    maxHops = 5,
    beamWidth = 8,
    topK = 3,
    valueFn = defaultPostureValueFn,
} = {}) {
    const base = normalizePosture(posture);
    const safeMaxHops = Math.max(1, Math.min(10, Math.floor(maxHops)));
    const safeBeamWidth = Math.max(1, Math.min(64, Math.floor(beamWidth)));
    const safeTopK = Math.max(1, Math.min(20, Math.floor(topK)));

    if (isGoalAchieved(base)) {
        return {
            posture: base,
            goalAlreadyAchieved: true,
            trajectories: [summarizeTrajectory([], base, true)],
            scopeAudit: graph.scopeAudit,
        };
    }

    const stateKeyOf = st => `${st.reachedActors.slice().sort().join(',')}|${st.currentCapabilities.slice().sort().join(',')}`;

    let beam = [{
        posture: base,
        hops: [],
        visitedStates: new Set([stateKeyOf(base)]),
        visitedTargets: new Set(),
        heuristicScore: defaultPostureValueFn(graph, base),
    }];

    const completed = new Map(); // signature -> trajectory summary
    const partialBest = new Map();

    for (let depth = 0; depth < safeMaxHops; depth++) {
        const nextBeam = [];
        for (const branch of beam) {
            const ranked = rankNextHops(graph, branch.posture, {
                limit: safeBeamWidth * 3,
                valueFn,
            });
            for (const hopEval of ranked) {
                const targetKey = hopEval.capabilityId
                    ? `cap:${hopEval.capabilityId}`
                    : `actor:${hopEval.toActorId}`;
                if (branch.visitedTargets.has(targetKey)) continue;

                const nextPosture = applySuccessState(branch.posture, hopEval);
                if (nextPosture.budgetUsd < -1e-9 || nextPosture.maxLeadTimeHours < -1e-9) continue;

                const nextKey = stateKeyOf(nextPosture);
                if (branch.visitedStates.has(nextKey)) continue;

                const nextHops = [...branch.hops, hopEval];
                const achieved = isGoalAchieved(nextPosture);

                if (achieved) {
                    const summary = summarizeTrajectory(nextHops, base, true);
                    const prev = completed.get(summary.signature);
                    if (!prev || summary.totalQ > prev.totalQ) {
                        completed.set(summary.signature, summary);
                    }
                    continue;
                }

                const nextVisitedStates = new Set(branch.visitedStates);
                nextVisitedStates.add(nextKey);
                const nextVisitedTargets = new Set(branch.visitedTargets);
                nextVisitedTargets.add(targetKey);

                // Beam ranking heuristic: backward expected value if we add V(nextPosture) as continuation value
                const remV = typeof valueFn === 'function' ? (Number(valueFn(graph, nextPosture)) || 0) : 0;
                let estReturn = remV;
                for (let i = nextHops.length - 1; i >= 0; i--) {
                    const h = nextHops[i];
                    estReturn = h.pSuccess * (base.gamma * estReturn)
                        + (1 - h.pSuccess) * base.failPenalty
                        - base.costWeight * h.expectedCostUsd
                        - base.timeWeight * h.expectedLeadTimeHours;
                }

                const candidateBranch = {
                    posture: nextPosture,
                    hops: nextHops,
                    visitedStates: nextVisitedStates,
                    visitedTargets: nextVisitedTargets,
                    heuristicScore: round4(estReturn),
                };
                nextBeam.push(candidateBranch);

                const partialSummary = summarizeTrajectory(nextHops, base, false);
                partialBest.set(partialSummary.signature, partialSummary);
            }
        }

        if (nextBeam.length === 0) break;
        nextBeam.sort((a, b) => b.heuristicScore - a.heuristicScore || a.hops.length - b.hops.length);
        // Keep diverse frontier states within beamWidth
        const pruned = [];
        const seenStateAtDepth = new Set();
        for (const item of nextBeam) {
            const sig = item.hops.map(h => h.hopId).join(' -> ');
            if (seenStateAtDepth.has(sig)) continue;
            seenStateAtDepth.add(sig);
            pruned.push(item);
            if (pruned.length >= safeBeamWidth) break;
        }
        beam = pruned;
    }

    const completeList = [...completed.values()].sort((a, b) =>
        b.totalQ - a.totalQ
        || b.cumulativeSuccessProb - a.cumulativeSuccessProb
        || a.hopCount - b.hopCount
        || a.signature.localeCompare(b.signature),
    );

    const results = completeList.length > 0
        ? completeList.slice(0, safeTopK)
        : [...partialBest.values()]
            .sort((a, b) => b.totalQ - a.totalQ || b.cumulativeSuccessProb - a.cumulativeSuccessProb)
            .slice(0, safeTopK);

    return {
        posture: base,
        goalAlreadyAchieved: false,
        trajectories: results,
        scopeAudit: graph.scopeAudit,
    };
}

// ── 5. WORKSPACE PARSER FOR .contacts.json / .relationships.json / .actors.json ──────────────────────────────────

export function parseRelationshipWorkspace(raw) {
    const doc = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {});
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        throw new Error('Relationship graph workspace must be a JSON object.');
    }
    const actors = Array.isArray(doc.actors) ? doc.actors.map(createContactActor) : [];
    const events = Array.isArray(doc.events) ? doc.events : [];
    const allowedScopes = doc.allowedScopes !== undefined
        ? normalizeAllowedScopes(doc.allowedScopes)
        : [...DATA_SCOPES];
    const defaultPosture = doc.defaultPosture && typeof doc.defaultPosture === 'object'
        ? {
            currentCapabilities: normalizeStringArray(doc.defaultPosture.currentCapabilities ?? []),
            reachedActors: normalizeStringArray(doc.defaultPosture.reachedActors ?? []),
            targetCapability: nonEmptyStr(doc.defaultPosture.targetCapability) ? doc.defaultPosture.targetCapability.trim() : null,
            targetActorId: nonEmptyStr(doc.defaultPosture.targetActorId) ? doc.defaultPosture.targetActorId.trim() : null,
            budgetUsd: typeof doc.defaultPosture.budgetUsd === 'number' ? doc.defaultPosture.budgetUsd : null,
            maxLeadTimeHours: typeof doc.defaultPosture.maxLeadTimeHours === 'number' ? doc.defaultPosture.maxLeadTimeHours : null,
            gamma: typeof doc.defaultPosture.gamma === 'number' ? doc.defaultPosture.gamma : 0.9,
            costWeight: typeof doc.defaultPosture.costWeight === 'number' ? doc.defaultPosture.costWeight : 0.01,
            timeWeight: typeof doc.defaultPosture.timeWeight === 'number' ? doc.defaultPosture.timeWeight : 0.005,
            rewardGoal: typeof doc.defaultPosture.rewardGoal === 'number' ? doc.defaultPosture.rewardGoal : 100,
        }
        : {
            currentCapabilities: [],
            reachedActors: [],
            targetCapability: null,
            targetActorId: null,
            budgetUsd: null,
            maxLeadTimeHours: null,
            gamma: 0.9,
            costWeight: 0.01,
            timeWeight: 0.005,
            rewardGoal: 100,
        };
    return {
        kind: doc.kind ?? 'relationship-graph',
        name: nonEmptyStr(doc.name) ? doc.name.trim() : 'Institutional relationship graph',
        organization: nonEmptyStr(doc.organization) ? doc.organization.trim() : null,
        asOf: isValidIso(doc.asOf) ? doc.asOf : null,
        allowedScopes,
        actors,
        events,
        defaultPosture,
    };
}
