/** Source-preserving text segments for captions, native documents, OCR and ASR. Pure: no fetch, media download or I/O.
 * The caller supplies the observed time and source. Text retention never implies retention or redistribution of media.
 * Each result is an ordinary `text.extracted` record for an existing run's records stream. */
import { sha256Parts } from './sha256.js';
import { isDataSourceEvidenceRef } from './data-sources.js';

export const TEXT_EXTRACTION_LIMITS = Object.freeze({ inputBytes: 8 * 1024 * 1024, outputBytes: 24 * 1024 * 1024, segments: 100000, segmentBytes: 12000 });
const encoder = new TextEncoder();
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const nonempty = v => typeof v === 'string' && v.trim().length > 0;
const date = v => {
    if (typeof v !== 'string') return false;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(v);
    return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1
        && Number(m[3]) <= new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
        && Number(m[4]) < 24 && Number(m[5]) < 60 && Number(m[6]) < 60 && Number.isFinite(Date.parse(v));
};
const hash = v => { const h = sha256Parts(); h.update(encoder.encode(v)); return h.hex(); };
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const keys = (v, allowed, name) => { for (const k of Object.keys(v)) assert(allowed.includes(k), `${name}: unknown field ${k}`); };

/** A public resource URL or a file ref. Credentials, javascript/data URLs and signed download URLs are not source identities. */
export function isTextSourceRef(value) {
    return typeof value === 'string' && value.length <= 2041 && isDataSourceEvidenceRef(value);
}

/** Validated extraction context; null remains null when the source does not say. No clock or guessed confidence. */
export function textExtraction(input) {
    assert(object(input), 'text extraction context is an object');
    keys(input, ['input_ref', 'content_ref', 'input_fingerprint', 'observed_at', 'method', 'language', 'extractor', 'rights', 'retention', 'coverage', 'terms'], 'text extraction');
    for (const name of ['rights', 'retention', 'coverage']) if (input[name] !== undefined) assert(object(input[name]), `${name} is an object`);
    const c = {
        input_ref: input.input_ref, content_ref: input.content_ref ?? null, input_fingerprint: input.input_fingerprint ?? null, observed_at: input.observed_at,
        method: input.method, language: input.language ?? null, extractor: input.extractor ?? null,
        rights: { license: null, redistribution: 'unknown', source_ref: null, ...(input.rights ?? {}) },
        retention: { text: 'retained', source_media: 'unknown', ...(input.retention ?? {}) },
        coverage: { state: 'partial', scope: 'supplied input only', omissions: [], ...(input.coverage ?? {}) },
        terms: input.terms ?? [],
    };
    assert(isTextSourceRef(c.input_ref), 'input_ref is a credential-free HTTPS URL or file reference');
    assert(c.content_ref === null || isTextSourceRef(c.content_ref), 'content_ref is null or a credential-free resource reference');
    assert(c.input_fingerprint === null || (nonempty(c.input_fingerprint) && c.input_fingerprint.length <= 1024), 'input_fingerprint is null or the supplied source fingerprint');
    assert(date(c.observed_at), 'observed_at is an explicit ISO timestamp');
    assert(typeof c.method === 'string' && /^[a-z][a-z\d._-]{0,79}$/.test(c.method), 'method is an extraction method, not an inferred platform');
    assert(c.language === null || (typeof c.language === 'string' && /^[a-z]{2,8}(?:-[a-z\d]{1,8})*$/i.test(c.language)), 'language is null or a language tag');
    if (c.extractor !== null) {
        assert(object(c.extractor), 'extractor is null or an object'); keys(c.extractor, ['name', 'model'], 'extractor');
        assert(nonempty(c.extractor.name) && c.extractor.name.length <= 200, 'extractor.name is supplied');
        assert(c.extractor.model === null || (nonempty(c.extractor.model) && c.extractor.model.length <= 200), 'extractor.model is null or supplied');
    }
    assert(object(c.rights), 'rights is an object'); keys(c.rights, ['license', 'redistribution', 'source_ref'], 'rights');
    assert(c.rights.license === null || (nonempty(c.rights.license) && c.rights.license.length <= 500), 'rights.license is null or supplied');
    assert(['unknown', 'permitted', 'restricted'].includes(c.rights.redistribution), 'redistribution is unknown, permitted or restricted');
    assert(c.rights.source_ref === null || isTextSourceRef(c.rights.source_ref), 'rights.source_ref is null or a credential-free evidence reference');
    assert(c.rights.redistribution !== 'permitted' || (nonempty(c.rights.license) && isTextSourceRef(c.rights.source_ref)), 'permitted redistribution needs a license and evidence');
    assert(object(c.retention), 'retention is an object'); keys(c.retention, ['text', 'source_media'], 'retention');
    assert(c.retention.text === 'retained' && ['not-retained', 'retained', 'unknown'].includes(c.retention.source_media), 'text and source-media retention are separate');
    assert(object(c.coverage), 'coverage is an object'); keys(c.coverage, ['state', 'scope', 'omissions'], 'coverage');
    assert(['partial', 'complete'].includes(c.coverage.state) && nonempty(c.coverage.scope) && c.coverage.scope.length <= 500, 'coverage names its state and actual scope');
    assert(Array.isArray(c.coverage.omissions) && c.coverage.omissions.length <= 100 && c.coverage.omissions.every(v => nonempty(v) && v.length <= 500), 'omissions are explicit bounded descriptions');
    assert(c.coverage.state !== 'complete' || !c.coverage.omissions.length, 'complete extraction cannot have omissions');
    assert(Array.isArray(c.terms) && c.terms.length <= 16 && c.terms.every(v => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v)), 'terms are source terms ids');
    return structuredClone(c);
}

const EMPTY_LOCATOR = Object.freeze({ start_ms: null, end_ms: null, page: null, region: null, char_start: null, char_end: null });
function locatorOf(input = {}) {
    assert(object(input), 'locator is an object'); keys(input, Object.keys(EMPTY_LOCATOR), 'locator');
    const l = { ...EMPTY_LOCATOR, ...input };
    for (const [a, b] of [['start_ms', 'end_ms'], ['char_start', 'char_end']]) {
        assert((l[a] === null && l[b] === null) || (finite(l[a]) && finite(l[b]) && l[a] >= 0 && l[b] >= l[a]), `${a} and ${b} are a nonnegative ordered pair or both unknown`);
        if (a === 'char_start') assert(l[a] === null || (Number.isInteger(l[a]) && Number.isInteger(l[b])), 'character offsets are UTF-16 integer offsets');
    }
    assert(l.page === null || (Number.isInteger(l.page) && l.page >= 1), 'page is null or a 1-based page number');
    if (l.region !== null) {
        assert(object(l.region), 'region is null or a rectangle'); keys(l.region, ['x', 'y', 'width', 'height', 'unit'], 'region');
        assert(['normalized', 'pixel'].includes(l.region.unit) && ['x', 'y', 'width', 'height'].every(k => finite(l.region[k]) && l.region[k] >= 0), 'region has explicit coordinates and units');
        if (l.region.unit === 'normalized') assert(l.region.x + l.region.width <= 1 && l.region.y + l.region.height <= 1, 'normalized region fits the source page or image');
    }
    return structuredClone(l);
}


/** Deep checks used by the ordinary record ingest, not only callers of the normalizers. */
export function textExtractionDataProblems(data) {
    try {
        assert(object(data), 'text.extracted data is an object');
        const { text, input_ref, content_ref, input_fingerprint, observed_at, method, language, extractor, locator, confidence, rights, retention, coverage, segment, ...rest } = data;
        keys(rest, [], 'text.extracted');
        for (const key of ['text', 'input_ref', 'content_ref', 'input_fingerprint', 'observed_at', 'method', 'language', 'extractor', 'locator', 'confidence', 'rights', 'retention', 'coverage', 'segment']) assert(Object.hasOwn(data, key), `text.extracted.${key} is required (null when unknown)`);
        textExtraction({ input_ref, content_ref, input_fingerprint, observed_at, method, language, extractor, rights, retention, coverage });
        assert(typeof text === 'string' && encoder.encode(text).length <= TEXT_EXTRACTION_LIMITS.segmentBytes, 'segment text exceeds its byte bound');
        locatorOf(locator);
        for (const [name, fields] of [['locator', Object.keys(EMPTY_LOCATOR)], ['rights', ['license', 'redistribution', 'source_ref']], ['retention', ['text', 'source_media']], ['coverage', ['state', 'scope', 'omissions']], ...(extractor === null ? [] : [['extractor', ['name', 'model']]])])
            for (const field of fields) assert(Object.hasOwn(data[name], field), `${name}.${field} is required (null when unknown)`);
        assert(encoder.encode(JSON.stringify(data)).length <= 32768, 'extraction data exceeds the record byte bound');
        assert(confidence === null || (finite(confidence) && confidence >= 0 && confidence <= 1), 'confidence is null or an extractor-supplied probability');
        assert(Number.isInteger(segment) && segment >= 0 && segment < TEXT_EXTRACTION_LIMITS.segments, 'segment is a bounded nonnegative integer');
        return [];
    } catch (e) { return [String(e.message)]; }
}

/** Normalize supplied text/OCR/ASR spans into source-backed records, without changing or guessing their text. */
export function extractText(context, segments) {
    const c = textExtraction(context);
    assert(Array.isArray(segments) && segments.length <= TEXT_EXTRACTION_LIMITS.segments, 'text segments exceed their count bound');
    let inputBytes = 0;
    for (const segment of segments) {
        assert(object(segment) && typeof segment.text === 'string', 'text segment is an object with text');
        inputBytes += encoder.encode(segment.text).length;
        assert(inputBytes <= TEXT_EXTRACTION_LIMITS.inputBytes, 'aggregate text input exceeds its byte bound');
    }
    let outputBytes = 0;
    return segments.map((segment, index) => {
        assert(object(segment), 'text segment is an object'); keys(segment, ['text', 'locator', 'confidence'], 'text segment');
        assert(typeof segment.text === 'string' && encoder.encode(segment.text).length <= TEXT_EXTRACTION_LIMITS.segmentBytes, 'segment text exceeds its byte bound');
        const locator = locatorOf(segment.locator), confidence = segment.confidence ?? null;
        assert(confidence === null || (finite(confidence) && confidence >= 0 && confidence <= 1), 'confidence is null or an extractor-supplied probability');
        const data = { text: segment.text, input_ref: c.input_ref, content_ref: c.content_ref, input_fingerprint: c.input_fingerprint, observed_at: c.observed_at,
            method: c.method, language: c.language, extractor: c.extractor, locator, confidence,
            rights: c.rights, retention: c.retention, coverage: c.coverage, segment: index };
        assert(encoder.encode(JSON.stringify(data)).length <= 32768, 'extraction data exceeds the record byte bound');
        // These are observation ids, not source-event ids: later reads retain separate provenance even when the words agree.
        // An edited caption or another model also never replaces an earlier observation.
        const key = `text:${hash(JSON.stringify([c.input_ref, c.input_fingerprint, c.observed_at, c.method, c.extractor, c.language, data]))}`;
        const record = { key, class: 'text.extracted', at: c.observed_at, about: `source:${c.input_ref}`, title: segment.text.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Extracted text', data,
            terms: [...c.terms], quality: { assertion: 'reported', ...(confidence === null ? {} : { confidence }) },
            provenance: { source: 'text-extraction', url: c.input_ref, via: 'text-extraction', reader: c.extractor?.name ?? 'program:text-extractions', fetchedAt: c.observed_at } };
        outputBytes += encoder.encode(JSON.stringify(record)).length + 1; // ordinary JSONL bytes, including its newline
        assert(outputBytes <= TEXT_EXTRACTION_LIMITS.outputBytes, 'aggregate extracted record output exceeds its byte bound');
        return record;
    });
}

function boundedText(text) {
    assert(typeof text === 'string' && encoder.encode(text).length <= TEXT_EXTRACTION_LIMITS.inputBytes, 'text input exceeds its byte bound');
    return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}
function timestamp(value, format) {
    const re = format === 'srt' ? /^(\d{2,}):(\d{2}):(\d{2}),(\d{3})$/ : /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})$/;
    const m = re.exec(value);
    assert(m && Number(m[2]) < 60 && Number(m[3]) < 60, `invalid ${format} timestamp`);
    const valueMs = ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
    assert(Number.isSafeInteger(valueMs), 'caption timestamp exceeds its integer bound');
    return valueMs;
}
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f' };
/** Caption cue markup is never HTML. Known presentation/voice/timestamp tags are removed; text stays plain text. */
function cueText(value) {
    const plain = value.replace(/<\/?(?:b|i|u|ruby|rt|c(?:\.[\w-]+)*|v(?:\s[^<>]*)?|lang(?:\s[^<>]*)?)\s*>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/gi, '');
    return plain.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|lrm|rlm);/gi, (all, name) => {
        if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
        const n = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all;
    });
}

/** VTT/SRT to the same extraction records. Invalid cue blocks are refused, not silently omitted or assigned guessed times. */
export function extractCaptions(text, format, context) {
    assert(['vtt', 'srt'].includes(format), 'caption format is vtt or srt');
    const content = boundedText(text), blocks = content.split(/\n[\t ]*\n+/), segments = [];
    if (format === 'vtt') {
        const head = blocks.shift();
        assert(/^WEBVTT(?:[\t ]|\n|$)/.test(head ?? ''), 'VTT needs its WEBVTT header');
        assert(!head.includes('-->'), 'VTT header must be separated from cues');
    }
    for (const block of blocks) {
        if (!block.trim()) continue;
        if (format === 'vtt' && /^(?:NOTE(?:[\t ]|\n|$)|STYLE(?:\n|$)|REGION(?:\n|$))/.test(block)) continue;
        const lines = block.split('\n');
        while (lines.length && lines.at(-1) === '') lines.pop();
        if (!lines[0].includes('-->')) {
            assert(lines.length > 1 && (format === 'vtt' || /^\d+$/.test(lines[0].trim())), 'caption block has no timing');
            lines.shift(); // cue identifier, not a person or speaker
        }
        const timing = /^(\S+)[\t ]+-->[\t ]+(\S+)(?:[\t ].*)?$/.exec(lines.shift() ?? '');
        assert(timing && lines.length > 0, 'caption cue needs timing and text');
        const start_ms = timestamp(timing[1], format), end_ms = timestamp(timing[2], format);
        assert(end_ms >= start_ms, 'caption cue ends before it starts');
        segments.push({ text: cueText(lines.join('\n')), locator: { start_ms, end_ms } });
        assert(segments.length <= TEXT_EXTRACTION_LIMITS.segments, 'caption count exceeds its bound');
    }
    return extractText(context, segments);
}

/** Native/page/OCR text to bounded segments; offsets preserve the exact supplied text's UTF-16 character positions. */
export function extractPlainText(text, context, { page = null, region = null } = {}) {
    assert(typeof text === 'string' && encoder.encode(text).length <= TEXT_EXTRACTION_LIMITS.inputBytes, 'text input exceeds its byte bound');
    const segments = [];
    let chunk = '', bytes = 0, offset = 0, start = 0;
    for (const point of text) {
        const size = encoder.encode(point).length;
        if (bytes + size > TEXT_EXTRACTION_LIMITS.segmentBytes) {
            segments.push({ text: chunk, locator: { page, region, char_start: start, char_end: offset } });
            start = offset; chunk = ''; bytes = 0;
        }
        chunk += point; bytes += size; offset += point.length;
    }
    if (chunk.length) segments.push({ text: chunk, locator: { page, region, char_start: start, char_end: offset } });
    return extractText(context, segments);
}
