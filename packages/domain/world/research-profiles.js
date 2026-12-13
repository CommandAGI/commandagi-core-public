/** Internal research profiles: one shape for people, companies and communities. Facts keep their evidence;
 * unknown is null or an empty collection, never a guessed zero. No accounts or outreach are created here. */
export const PROFILE_KINDS = ['person', 'company', 'community'];
export const CLAIM_STATES = ['unknown', 'user-provided', 'provider-reported', 'self-reported', 'verified', 'disputed'];
export const PROFILE_SECTIONS = ['identity', 'affiliations', 'theses', 'interests', 'investments', 'psychometrics', 'contacts', 'relationships', 'observations'];

/** An empty collection says no evidence has been collected, not that the subject has none. */
export function researchProfile(kind, name, origin = null) {
    if (!PROFILE_KINDS.includes(kind) || typeof name !== 'string' || !name.trim()) throw Error('a profile needs a kind and a name');
    return { kind, name, record: null, origin, provenance: origin ? [origin] : [], ...Object.fromEntries(PROFILE_SECTIONS.map(k => [k, []])),
        collections: [], tracking: { state: 'seeded', last_checked_at: null, next_review_at: null, gaps: [] } };
}

/** The same evidence envelope in every section. A confidence is a source's number, never our invented precision. */
export function researchClaim(key, value, { source, observed_at, status = 'provider-reported', ...rest }) {
    return { key, value, status, source, observed_at, valid_from: null, valid_to: null, confidence: null,
        visibility: 'internal', publishable: false, ...rest };
}

export function researchProfileProblems(p) {
    const errors = [];
    if (!p || !PROFILE_KINDS.includes(p.kind) || typeof p.name !== 'string' || !p.name.trim()) return ['a profile needs a kind and a name'];
    if (!Object.hasOwn(p, 'origin') || !Array.isArray(p.provenance)) errors.push('origin and provenance are required');
    if (PROFILE_SECTIONS.some(s => Array.isArray(p[s]) && p[s].length)) {
        if (!p.origin?.source_ref || !p.origin?.source_kind || !p.origin?.recorded_by || !Number.isFinite(Date.parse(p.origin?.recorded_at))) errors.push('a populated profile needs its origin source, kind, reader and time');
        if (!p.provenance?.length) errors.push('a populated profile needs provenance entries');
    }
    for (const e of p.provenance ?? []) if (!e.source_ref || !e.source_kind || !e.recorded_by || !Number.isFinite(Date.parse(e.recorded_at))) errors.push('invalid provenance entry');
    if (!Object.hasOwn(p, 'record') || (p.record !== null && typeof p.record !== 'string')) errors.push('record is a reference or null');
    for (const section of PROFILE_SECTIONS) {
        if (!Array.isArray(p[section])) { errors.push(`${section} is an array`); continue; }
        for (const c of p[section]) {
            if (!c || typeof c.key !== 'string' || !Object.hasOwn(c, 'value') || !CLAIM_STATES.includes(c.status)) { errors.push(`${section}: invalid claim`); continue; }
            if (!c.source?.ref || !c.source?.kind || !Number.isFinite(Date.parse(c.observed_at))) errors.push(`${section}.${c.key}: evidence needs a source, kind and observation time`);
            if (!['internal', 'public'].includes(c.visibility) || typeof c.publishable !== 'boolean') errors.push(`${section}.${c.key}: visibility and publication decision required`);
            for (const field of ['valid_from', 'valid_to', 'confidence']) if (!Object.hasOwn(c, field)) errors.push(`${section}.${c.key}: ${field} is required (null when unknown)`);
            if (c.confidence !== null && !(typeof c.confidence === 'number' && c.confidence >= 0 && c.confidence <= 1)) errors.push(`${section}.${c.key}: confidence is null or 0–1`);
            if (section === 'psychometrics' && (!['self-reported', 'verified'].includes(c.status) || !c.instrument || !c.method)) errors.push('psychometrics require a documented instrument, method and a self-reported or verified assessment');
            if (c.visibility === 'public' && (!c.publishable || c.status !== 'verified')) errors.push(`${section}.${c.key}: public claims need verification and redistribution clearance`);
        }
    }
    if (!Array.isArray(p.collections) || !p.tracking || !Object.hasOwn(p.tracking, 'last_checked_at') || !Object.hasOwn(p.tracking, 'next_review_at') || !Array.isArray(p.tracking.gaps)) errors.push('collections and tracking are required');
    return errors;
}

/** A deliberate export, never the internal file. No claim becomes public just because its source is public. */
export function publicResearchProfile(p) {
    const errors = researchProfileProblems(p);
    if (errors.length) throw Error(errors.join('; '));
    const name = p.identity.find(c => c.key === 'name' && c.visibility === 'public' && c.publishable && c.status === 'verified');
    if (!name || typeof name.value !== 'string') return null;
    const origin = { source_ref: name.source.ref, source_kind: name.source.kind, recorded_by: 'program:publicResearchProfile', recorded_at: name.observed_at, method: 'cleared public export' };
    const out = researchProfile(p.kind, name.value, origin);
    for (const section of PROFILE_SECTIONS) out[section] = p[section].filter(c => c.visibility === 'public' && c.publishable && c.status === 'verified');
    return out;
}

/** JSON Schema for tools outside this repository; generated from the same section vocabulary. */
export const RESEARCH_PROFILE_SCHEMA = {
    $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Internal research profile', type: 'object',
    required: ['kind', 'name', 'record', 'origin', 'provenance', ...PROFILE_SECTIONS, 'collections', 'tracking'],
    properties: {
        kind: { enum: PROFILE_KINDS }, name: { type: 'string', minLength: 1 }, record: { type: ['string', 'null'] },
        origin: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/origin' }] }, provenance: { type: 'array', items: { $ref: '#/$defs/origin' } },
        ...Object.fromEntries(PROFILE_SECTIONS.map(k => [k, { type: 'array', items: k === 'psychometrics' ? { allOf: [{ $ref: '#/$defs/claim' }, { required: ['instrument', 'method'], properties: { instrument: { type: 'string', minLength: 1 }, method: { type: 'string', minLength: 1 }, status: { enum: ['self-reported', 'verified'] } } }] } : { $ref: '#/$defs/claim' } }])),
        collections: { type: 'array', items: { type: 'string' } },
        tracking: { type: 'object', required: ['state', 'last_checked_at', 'next_review_at', 'gaps'], properties: {
            state: { type: 'string' }, last_checked_at: { type: ['string', 'null'], format: 'date-time' },
            next_review_at: { type: ['string', 'null'], format: 'date-time' }, gaps: { type: 'array', items: { type: 'string' } },
        } },
    },
    $defs: { origin: { type: 'object', required: ['source_ref', 'source_kind', 'recorded_by', 'recorded_at'], properties: { source_ref: { type: 'string', minLength: 1 }, source_kind: { type: 'string', minLength: 1 }, recorded_by: { type: 'string', minLength: 1 }, recorded_at: { type: 'string', format: 'date-time' } } }, claim: { type: 'object', allOf: [{ if: { properties: { visibility: { const: 'public' } }, required: ['visibility'] }, then: { properties: { publishable: { const: true }, status: { const: 'verified' } } } }], required: ['key', 'value', 'status', 'source', 'observed_at', 'valid_from', 'valid_to', 'confidence', 'visibility', 'publishable'], properties: {
        key: { type: 'string', minLength: 1 }, value: {}, status: { enum: CLAIM_STATES },
        source: { type: 'object', required: ['ref', 'kind'], properties: { ref: { type: 'string', minLength: 1 }, kind: { type: 'string', minLength: 1 } } },
        observed_at: { type: 'string', format: 'date-time' }, valid_from: { type: ['string', 'null'] }, valid_to: { type: ['string', 'null'] },
        confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 }, visibility: { enum: ['internal', 'public'] }, publishable: { type: 'boolean' },
    } } },
};
