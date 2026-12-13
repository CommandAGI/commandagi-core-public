/** An ordinary, authored *.source.json describes evidence and coverage for any data source. It neither schedules
 * reads nor grants access to the account it describes. Scripts, inputs, runs and outputs stay separate files. */
import { isAddress, parseAddress } from './addresses.js';
export const DATA_SOURCE_ROLES = ['subject', 'script', 'input', 'manifest', 'run', 'output', 'account', 'transcript', 'connection'];
export const DATA_SOURCE_STATES = ['unknown', 'partial', 'complete', 'blocked'];
const STAGES = ['acquisition', 'processing', 'indexing'];
const SUBJECT_RELATIONS = ['account-of', 'controlled-by', 'about'];
const SUBJECT_STATES = ['reported', 'verified', 'disputed'];
const REDISTRIBUTION = ['unknown', 'restricted', 'permitted'];
const own = (o, k) => Object.hasOwn(o, k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(v);
const instant = v => {
    if (!text(v) || !/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(v) || !Number.isFinite(Date.parse(v))) return false;
    const [year, month, day] = v.slice(0, 10).split('-').map(Number);
    return day <= new Date(Date.UTC(year < 100 ? year + 400 : year, month, 0)).getUTCDate();
};
const SECRET_PATH = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.keys|\.ssh|\.aws|\.git)(?:\/|$)/i;
const PRIVATE_QUERY = /(?:^|[?&#])(?:[a-z0-9._-]*[_-])?(?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|key|secret|password|authorization|signature|sig|credential|cookie)s?=/i;
const PRIVATE_PARAMETER = /(?:^|[_-])(?:access[_-]?token|refresh[_-]?token|api[_-]?key|token|key|secret|password|authorization|signature|sig|credential|cookie)s?$/i;

/** Check bounded decoding layers too: a nested signed URL is still a credential, not public evidence. */
function safeLocator(value) {
    if (!text(value) || value.length > 8192) return false;
    let current = value;
    for (let i = 0; i < 6; i++) {
        if (SECRET_PATH.test(current) || PRIVATE_QUERY.test(current) || /[\u0000-\u001f\u007f]/.test(current)) return false;
        const decoded = current.replace(/(?:%[a-f0-9]{2})+/gi, part => {
            try { return decodeURIComponent(part); }
            catch { return part.replace(/%([0-7][a-f0-9])/gi, (_match, hex) => String.fromCharCode(Number.parseInt(hex, 16))); }
        });
        if (decoded === current) return true;
        current = decoded;
    }
    return false;
}

/** A file ref is an address or an ordinary relative/Drive-root path, never a web URL or a credential path. */
export function isDataSourceFileRef(value) {
    if (!safeLocator(value) || value !== value.trim() || /[\\?#]/.test(value) || value.endsWith('/')) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
        if (!isAddress(value)) return false;
        try { return !!parseAddress(value).path; } catch { return false; }
    }
    return !value.startsWith('//') && !value.includes(':') && !/^[^/\s@]+@[^/\s@]+$/.test(value) && value !== '.' && value !== '..';
}

/** Public evidence locators permit HTTPS, with no credentials or credential-shaped query parameters. */
export function isDataSourceEvidenceRef(value) {
    if (isDataSourceFileRef(value)) return true;
    if (!safeLocator(value) || value !== value.trim()) return false;
    try {
        const u = new URL(value);
        if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return false;
        // URLSearchParams decodes parameter names, so access%5Ftoken and signed download URLs cannot hide a key.
        return ![...u.searchParams.keys(), ...new URLSearchParams(u.hash.slice(1)).keys()].some(key => PRIVATE_PARAMETER.test(key));
    } catch { return false; }
}

const stage = () => ({ status: 'unknown', scope: null, as_of: null, count: null, unit: null, reason: null });

/** Unknowns stay explicit. Even a completed read is not a claim that processing or indexing completed. */
export function dataSource(source_kind, name, origin) {
    const source = { kind: 'data-source', source_kind, name, provider: null, identity: { id: null, handle: null, url: null },
        subjects: [], files: [], connection_ref: null, origin, provenance: [origin],
        rights: { license: null, redistribution: 'unknown', source_ref: null },
        coverage: Object.fromEntries(STAGES.map(k => [k, stage()])) };
    const problems = dataSourceProblems(source);
    if (problems.length) throw new Error(problems.join('; '));
    return source;
}

/** All objects are closed: an account's tokens or an execution/authority declaration cannot hide in metadata. */
export function dataSourceProblems(source) {
    const errors = [];
    const shape = (v, keys, where) => {
        if (!object(v)) { errors.push(`${where} must be an object`); return false; }
        for (const key of keys) if (!own(v, key)) errors.push(`${where}.${key} is required (null when unknown)`);
        for (const key of Object.keys(v)) if (!keys.includes(key)) errors.push(`${where}: unexpected field ${key}`);
        return true;
    };
    const nullableText = (v, where) => { if (v !== null && !text(v)) errors.push(`${where} is text or null`); };
    const nullableRef = (v, where) => { if (v !== null && !isDataSourceFileRef(v)) errors.push(`${where} must be a non-secret file reference or null`); };
    const evidence = (v, where) => { if (!isDataSourceEvidenceRef(v)) errors.push(`${where} needs a file or public HTTPS evidence reference`); };
    const origin = (v, where) => {
        if (!shape(v, ['source_ref', 'source_kind', 'recorded_by', 'recorded_at'], where)) return;
        evidence(v.source_ref, `${where}.source_ref`);
        for (const key of ['source_kind', 'recorded_by']) if (!text(v[key])) errors.push(`${where}.${key} must name its source kind/reader`);
        if (!instant(v.recorded_at)) errors.push(`${where}.recorded_at needs a timestamp with a time zone`);
    };
    if (!shape(source, ['kind', 'source_kind', 'name', 'provider', 'identity', 'subjects', 'files', 'connection_ref', 'origin', 'provenance', 'rights', 'coverage'], 'source')) return errors;
    if (source.kind !== 'data-source') errors.push('source.kind must be data-source');
    if (typeof source.source_kind !== 'string' || !/^[a-z][a-z0-9-]*$/.test(source.source_kind)) errors.push('source.source_kind must be a source type (an extensible lower-case name)');
    if (!text(source.name)) errors.push('source.name is required');
    nullableText(source.provider, 'source.provider');
    if (shape(source.identity, ['id', 'handle', 'url'], 'identity')) {
        nullableText(source.identity.id, 'identity.id'); nullableText(source.identity.handle, 'identity.handle');
        if (source.identity.url !== null && !isDataSourceEvidenceRef(source.identity.url)) errors.push('identity.url must be a public HTTPS URL or null');
        else if (source.identity.url !== null && !String(source.identity.url).startsWith('https://')) errors.push('identity.url must be a public HTTPS URL or null');
    }
    origin(source.origin, 'origin');
    if (!Array.isArray(source.provenance) || !source.provenance.length) errors.push('source.provenance needs its evidence history');
    else {
        source.provenance.forEach((v, i) => origin(v, `provenance[${i}]`));
        if (object(source.origin) && !source.provenance.some(v => object(v) && ['source_ref', 'source_kind', 'recorded_by', 'recorded_at'].every(k => v[k] === source.origin[k]))) errors.push('source.provenance must preserve its origin');
    }
    if (!Array.isArray(source.subjects)) errors.push('subjects must be an array');
    else source.subjects.forEach((s, i) => {
        const where = `subjects[${i}]`;
        if (!shape(s, ['ref', 'relationship', 'status', 'source_ref', 'observed_at'], where)) return;
        if (!isDataSourceFileRef(s.ref)) errors.push(`${where}.ref must name a non-secret subject file`);
        if (!SUBJECT_RELATIONS.includes(s.relationship)) errors.push(`${where}.relationship is not an evidenced subject relationship`);
        if (!SUBJECT_STATES.includes(s.status)) errors.push(`${where}.status is not an evidence state`);
        evidence(s.source_ref, `${where}.source_ref`);
        if (!instant(s.observed_at)) errors.push(`${where}.observed_at needs a timestamp with a time zone`);
    });
    if (!Array.isArray(source.files)) errors.push('files must be an array');
    else source.files.forEach((f, i) => {
        const where = `files[${i}]`;
        if (!shape(f, ['ref', 'role'], where)) return;
        if (!isDataSourceFileRef(f.ref)) errors.push(`${where}.ref must name a non-secret file`);
        if (!DATA_SOURCE_ROLES.includes(f.role)) errors.push(`${where}.role is not a source file role`);
    });
    nullableRef(source.connection_ref, 'connection_ref');
    if (shape(source.rights, ['license', 'redistribution', 'source_ref'], 'rights')) {
        nullableText(source.rights.license, 'rights.license');
        if (!REDISTRIBUTION.includes(source.rights.redistribution)) errors.push('rights.redistribution must be unknown, restricted or permitted');
        if (source.rights.source_ref !== null) evidence(source.rights.source_ref, 'rights.source_ref');
        if (source.rights.redistribution === 'permitted' && (!text(source.rights.license) || !isDataSourceEvidenceRef(source.rights.source_ref))) errors.push('permitted redistribution needs a license and evidence');
    }
    if (shape(source.coverage, STAGES, 'coverage')) for (const key of STAGES) {
        const c = source.coverage[key], where = `coverage.${key}`;
        if (!shape(c, ['status', 'scope', 'as_of', 'count', 'unit', 'reason'], where)) continue;
        if (!DATA_SOURCE_STATES.includes(c.status)) errors.push(`${where}.status is not a coverage state`);
        for (const field of ['scope', 'unit', 'reason']) nullableText(c[field], `${where}.${field}`);
        if (c.as_of !== null && !instant(c.as_of)) errors.push(`${where}.as_of needs a timestamp with a time zone or null`);
        if (c.count !== null && (!Number.isSafeInteger(c.count) || c.count < 0)) errors.push(`${where}.count must be a non-negative safe integer or null`);
        if (c.count !== null && !text(c.unit)) errors.push(`${where}.count needs its unit`);
        if (c.status === 'complete' && (!text(c.scope) || !instant(c.as_of))) errors.push(`${where}: complete coverage needs an explicit scope and as_of`);
        if (c.status === 'blocked' && !text(c.reason)) errors.push(`${where}: blocked coverage needs its reason`);
    }
    return errors;
}

/** Parse only the deliberate file format, never an arbitrary JSON object or malformed declaration. */
export function dataSourceOf(path, textValue) {
    if (!/\.source\.json$/i.test(String(path ?? '')) || typeof textValue !== 'string') return null;
    try { const source = JSON.parse(textValue); return dataSourceProblems(source).length ? null : source; } catch { return null; }
}

/** Explicit file links alone. Public web evidence and provider identifiers are not graph file references. */
export function dataSourceRefs(source) {
    if (dataSourceProblems(source).length) return [];
    const refs = [...source.files, ...source.subjects.map(s => ({ ref: s.ref, role: 'subject' })),
        ...(source.connection_ref ? [{ ref: source.connection_ref, role: 'connection' }] : [])];
    const seen = new Set();
    return refs.filter(r => { const key = JSON.stringify([r.role, r.ref]); if (seen.has(key)) return false; seen.add(key); return true; }).map(r => ({ ref: r.ref, role: r.role }));
}

const string = { type: 'string', minLength: 1, pattern: '\\S' };
const nullableString = { anyOf: [{ type: 'null' }, string] };
const dateTime = { type: 'string', format: 'date-time' };
const nullableTime = { anyOf: [{ type: 'null' }, dateTime] };
const fileRef = { type: 'string', minLength: 1, pattern: '^(?!.*[\\\\?#\\u0000-\\u001f\\u007f])(?!.*(?:^|/)(?:\\.env(?:\\.[^/]*)?|\\.keys|\\.ssh|\\.aws|\\.git)(?:/|$))(?!.*\\/$)(?:(?:cloud://home/[^/]+/.+|local://[^/]+/[^/]+/.+|browser://.+|(?:share|folder|picked)://[^/]+/.+)|(?!(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\.{1,2}$|[^/\\s@]+@[^/\\s@]+$))[^:]+)$' };
const webRef = { type: 'string', format: 'uri', pattern: '^https://(?![^/?#]*@)(?!.*[?&#](?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|key|secret|password|authorization|signature|sig|credential)=)[^/\\s?#]+(?:[/?#][^\\s]*)?$' };
const evidenceRef = { anyOf: [fileRef, webRef] };
const closed = properties => ({ type: 'object', required: Object.keys(properties), additionalProperties: false, properties });
const originSchema = closed({ source_ref: evidenceRef, source_kind: string, recorded_by: string, recorded_at: dateTime });
const coverageSchema = { ...closed({ status: { enum: DATA_SOURCE_STATES }, scope: nullableString, as_of: nullableTime,
    count: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, unit: nullableString, reason: nullableString }),
    allOf: [
        { if: { properties: { status: { const: 'complete' } } }, then: { properties: { scope: string, as_of: dateTime } } },
        { if: { properties: { status: { const: 'blocked' } } }, then: { properties: { reason: string } } },
        { if: { properties: { count: { type: 'integer' } } }, then: { properties: { unit: string } } },
    ] };

/** Portable validation of the declaration. Origin retention and decoded credential URL checks also run at runtime. */
export const DATA_SOURCE_SCHEMA = {
    $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Data source evidence declaration',
    ...closed({ kind: { const: 'data-source' }, source_kind: { type: 'string', pattern: '^[a-z][a-z0-9-]*$' }, name: string, provider: nullableString,
        identity: closed({ id: nullableString, handle: nullableString, url: { anyOf: [{ type: 'null' }, webRef] } }),
        subjects: { type: 'array', items: closed({ ref: fileRef, relationship: { enum: SUBJECT_RELATIONS }, status: { enum: SUBJECT_STATES }, source_ref: evidenceRef, observed_at: dateTime }) },
        files: { type: 'array', items: closed({ ref: fileRef, role: { enum: DATA_SOURCE_ROLES } }) },
        connection_ref: { anyOf: [{ type: 'null' }, fileRef] }, origin: originSchema, provenance: { type: 'array', minItems: 1, items: originSchema },
        rights: { ...closed({ license: nullableString, redistribution: { enum: REDISTRIBUTION }, source_ref: { anyOf: [{ type: 'null' }, evidenceRef] } }),
            allOf: [{ if: { properties: { redistribution: { const: 'permitted' } } }, then: { properties: { license: string, source_ref: evidenceRef } } }] },
        coverage: closed(Object.fromEntries(STAGES.map(k => [k, coverageSchema]))),
    }),
};
